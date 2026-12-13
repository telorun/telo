//! What the agent says of what it sees: the items that changed since the last report the control plane
//! answered, at most `OBSERVED_ITEMS` at a time, one report at a time; a full pass at each start and whenever an
//! answer asks for one; and with nothing changed, a report of nothing every 30 seconds. Of each item it keeps
//! a fingerprint of what it said, never a copy. No Node twin.

use std::cell::{Cell, RefCell};
use std::collections::hash_map::DefaultHasher;
use std::collections::{BTreeMap, BTreeSet};
use std::hash::{Hash, Hasher};
use std::rc::Rc;
use std::time::Duration;

use serde::Serialize;
use telo_agent_protocol::bounds::OBSERVED_ITEMS;
use telo_agent_protocol::{
    seal_held_inputs, AgentSoftware, ApplicationContract, CheckRequest, Deployment, Diagnostic, Desired, DesiredEnvironment,
    DesiredKind, EnvironmentState, HeldDeployment, HeldEnvironment, HeldFor, Inputs, Observed, ObservedCheck,
    ObservedEnvironment, ObservedForward, ObservedResponse, ObservedSession, ObservedVolume, PresentEnvironment,
    Relation, SealedFor, SealingKey, SessionState, VolumeState, CONTROL_PLANE_HOSTS_FEATURE, DIAGNOSTIC_LOCATIONS_FEATURE, EDGE_INTERMEDIATE_FEATURE, GENERATION, PUBLIC_LISTENER_FEATURE, SESSIONS_FEATURE,
    SHARES_FEATURE, SOURCES_FEATURE,
};
use telo_agent_protocol::bounds::SESSION_EVENTS;
use tokio::task::spawn_local;
use tokio::time::{sleep, timeout, Instant};

use crate::agent_state::{AgentState, CURSOR};
use crate::bounds::{REPORT_INTERVAL, REPORT_SETTLE};
use crate::driver::{Context, Driver, EnvironmentView, Session, VolumeView};
use crate::holdings::Head;
use crate::instants::this_instant;
use crate::ledger::{contract_id, read_document, Kind, LedgerError};
use crate::preparations::Preparations;
use crate::update::Updates;
use crate::version;

pub fn software() -> AgentSoftware {
    let features = [
        SESSIONS_FEATURE,
        SHARES_FEATURE,
        SOURCES_FEATURE,
        EDGE_INTERMEDIATE_FEATURE,
        PUBLIC_LISTENER_FEATURE,
        DIAGNOSTIC_LOCATIONS_FEATURE,
        CONTROL_PLANE_HOSTS_FEATURE,
    ]
        .map(str::to_owned)
        .to_vec();
    AgentSoftware { version: version().to_owned(), generation: GENERATION, features }
}

/// Facts as they are sent before an answer of the control plane said its features: without those any feature
/// gates.
pub fn without_gated_facts(facts: &telo_agent_protocol::Facts) -> telo_agent_protocol::Facts {
    telo_agent_protocol::Facts {
        isolated: None,
        sessions: None,
        edge_intermediate_csr: None,
        public_listener: None,
        ..facts.clone()
    }
}

/// What a report says of an item, by its kind and id.
type ItemKey = (DesiredKind, String);

/// A report to send, and what each item it carries said.
pub struct Next {
    pub observed: Observed,
    carried: Vec<(ItemKey, u64)>,
    /// More is to be said at once: changed items that did not fit, or a pass not done.
    pub waiting: bool,
}

pub struct Reporting {
    driver: Rc<dyn Driver>,
    context: Context,
    preparations: Rc<Preparations>,
    updates: Rc<Updates>,
    /// Where the cursor of the last complete answer is kept.
    state: AgentState,
    /// One start of the agent.
    run: String,
    sequence: Cell<u64>,
    /// The cursor of the last answer with `more` false that was applied.
    revision: RefCell<Option<String>>,
    /// What each check asked for found; `None` while it is under way.
    checks: RefCell<BTreeMap<String, (u64, Option<ObservedCheck>)>>,
    /// The checks a listing under way named.
    named_checks: RefCell<Option<BTreeSet<String>>>,
    /// What the control plane has the agent seal what it holds to, as the desired state read last says.
    control_plane_key: RefCell<Option<SealingKey>>,
    /// Of each item, a fingerprint of what the last answered report that carried it said, but for `held`.
    reported: RefCell<BTreeMap<ItemKey, u64>>,
    /// Where the pass under way began, and where the last that was done did.
    pass_since: Cell<Option<u64>>,
    complete_since: Cell<Option<u64>>,
    /// Whether the control plane's features, as its last answer of either kind says, hold `sessions`, `shares`,
    /// `edgeIntermediate`, `publicListener` and `diagnosticLocations`.
    sessions_spoken: Cell<bool>,
    shares_spoken: Cell<bool>,
    intermediate_spoken: Cell<bool>,
    listener_spoken: Cell<bool>,
    locations_spoken: Cell<bool>,
}

const CURSOR_BYTES: u64 = 1024;

impl Reporting {
    pub async fn new(
        driver: Rc<dyn Driver>,
        context: Context,
        preparations: Rc<Preparations>,
        updates: Rc<Updates>,
        state: &AgentState,
        run: String,
    ) -> Self {
        let kept = state.read(CURSOR, CURSOR_BYTES).await.ok().flatten();
        let revision = kept.and_then(|bytes| String::from_utf8(bytes).ok()).filter(|text| !text.is_empty());
        Self {
            driver,
            context,
            preparations,
            updates,
            state: state.clone(),
            run,
            sequence: Cell::new(0),
            revision: RefCell::new(revision),
            checks: RefCell::default(),
            named_checks: RefCell::default(),
            control_plane_key: RefCell::default(),
            reported: RefCell::default(),
            // A start carries everything.
            pass_since: Cell::new(Some(1)),
            complete_since: Cell::new(None),
            sessions_spoken: Cell::new(false),
            shares_spoken: Cell::new(false),
            intermediate_spoken: Cell::new(false),
            listener_spoken: Cell::new(false),
            locations_spoken: Cell::new(false),
        }
    }

    /// Notes what was read, keeps the cursor of a complete answer, and begins the checks that are new in it.
    pub async fn take(self: &Rc<Self>, desired: &Desired) {
        if !desired.more && self.revision.borrow().as_deref() != Some(desired.cursor.as_str()) {
            if let Err(error) = self.state.write(CURSOR, desired.cursor.as_bytes()).await {
                tracing::warn!(why = %error, "where the desired state was read to cannot be kept");
            }
            *self.revision.borrow_mut() = Some(desired.cursor.clone());
        }
        *self.control_plane_key.borrow_mut() = Some(desired.control_plane_sealing_key.clone());
        self.spoken(&desired.features);
        let mut named = self.named_checks.borrow_mut();
        if desired.listing.is_some() && named.is_none() {
            *named = Some(BTreeSet::new());
        }
        let mut checks = self.checks.borrow_mut();
        for removed in desired.removed.iter().filter(|removed| removed.kind == DesiredKind::Check) {
            checks.remove(&removed.id);
        }
        for check in &desired.checks {
            if let Some(named) = named.as_mut() {
                named.insert(check.id.clone());
            }
            if checks.get(&check.id).is_some_and(|(generation, _)| *generation >= check.generation) {
                continue;
            }
            checks.insert(check.id.clone(), (check.generation, None));
            let (me, check) = (Rc::clone(self), check.clone());
            spawn_local(async move { me.check(check).await });
        }
        if desired.listing.as_ref().is_some_and(|listing| listing.complete) {
            let named = named.take().unwrap_or_default();
            checks.retain(|id, _| named.contains(id));
        }
    }

    async fn check(&self, check: CheckRequest) {
        let results = self.driver.check().await;
        let observed =
            ObservedCheck { id: check.id.clone(), generation: check.generation, finished_at: this_instant(), results };
        if let Some((generation, held)) = self.checks.borrow_mut().get_mut(&check.id) {
            if *generation == check.generation {
                *held = Some(observed);
            }
        }
        self.context.changed.notify_one();
    }

    /// The next report, under the next sequence of this run; `None` where it would say nothing and is not
    /// `due`.
    pub async fn next(&self, due: bool) -> Result<Option<Next>, LedgerError> {
        let mut observed = Observed {
            run: self.run.clone(),
            sequence: self.sequence.get() + 1,
            at: this_instant(),
            revision: self.revision.borrow().clone(),
            complete_since: None,
            agent: software(),
            facts: self.facts(),
            update: self.updates.observed(),
            teardown: None,
            environments: Vec::new(),
            volumes: Vec::new(),
            preparations: Vec::new(),
            checks: Vec::new(),
            forwards: Vec::new(),
            sessions: None,
            shares: None,
        };
        let mut carried = Vec::new();
        let mut more = false;
        // Each item is made, judged and let go of in turn, so what is held is one report.
        // `kept` is what is remembered once the report is answered: what it says less what is let go of then.
        let mut said = |key: ItemKey, hash: u64, kept: u64| -> Option<u64> {
            if self.reported.borrow().get(&key) == Some(&hash) {
                return None;
            }
            if carried.len() == OBSERVED_ITEMS {
                more = true;
                return None;
            }
            carried.push((key, kept));
            Some(hash)
        };
        let mut changed = |key: ItemKey, item: &dyn ErasedItem| -> Option<u64> {
            let hash = item.fingerprint();
            said(key, hash, hash)
        };
        let holdings = &self.context.holdings;
        for (id, head) in holdings.environments.all() {
            let Some(mut item) = self.environment(&id, &head) else { continue };
            if changed((DesiredKind::Environment, id.clone()), &item).is_none() {
                continue;
            }
            if head.relation != Relation::Current {
                item.held = match holdings.environment(&id).await? {
                    Some(DesiredEnvironment::Present(environment)) => self.held_environment(&environment).await?,
                    _ => None,
                };
            }
            observed.environments.push(item);
        }
        for (id, head) in holdings.volumes.all() {
            let Some(item) = self.volume(&id, &head) else { continue };
            if changed((DesiredKind::Volume, id), &item).is_some() {
                observed.volumes.push(item);
            }
        }
        for mut item in self.preparations.observed() {
            if !self.locations_spoken.get() {
                item.diagnostics = item.diagnostics.into_iter().map(Diagnostic::without_location).collect();
            }
            if changed((DesiredKind::Preparation, item.id.clone()), &item).is_some() {
                observed.preparations.push(item);
            }
        }
        for (id, head) in holdings.forwards.all() {
            let Some(item) = self.forward(&id, &head) else { continue };
            if changed((DesiredKind::Forward, id), &item).is_some() {
                observed.forwards.push(item);
            }
        }
        let checks: Vec<ObservedCheck> = self.checks.borrow().values().filter_map(|(_, check)| check.clone()).collect();
        for item in checks {
            if changed((DesiredKind::Check, item.id.clone()), &item).is_some() {
                observed.checks.push(item);
            }
        }
        if self.shares_spoken.get() {
            let mut shares = Vec::new();
            for (id, head) in holdings.shares.all().into_iter().filter(|(_, head)| head.present) {
                let Some(item) = self.driver.share(&id) else { continue };
                if item.generation == head.generation && changed((DesiredKind::Share, id), &item).is_some() {
                    shares.push(item);
                }
            }
            observed.shares = (!shares.is_empty()).then_some(shares);
        }
        if self.sessions_spoken.get() {
            let mut sessions = Vec::new();
            for (id, head) in holdings.sessions.all() {
                let Some(item) = self.session(&id, &head) else { continue };
                // Its events are let go of once a report carrying them is answered: what is remembered is without them.
                let kept = ObservedSession { events: Vec::new(), ..item.clone() }.fingerprint();
                if said((DesiredKind::Session, id), item.fingerprint(), kept).is_some() {
                    sessions.push(item);
                }
            }
            observed.sessions = (!sessions.is_empty()).then_some(sessions);
        }
        let pass = self.pass_since.get();
        observed.complete_since = match pass {
            Some(since) if !more => Some(since),
            _ => self.complete_since.get(),
        };
        if carried.is_empty() && pass.is_none() && !due {
            return Ok(None);
        }
        self.sequence.set(observed.sequence);
        Ok(Some(Next { observed, carried, waiting: more }))
    }

    /// The control plane answered a report: what it carried is said, a pass it finished is done, and another
    /// begins where the answer asks for one and none is under way.
    pub fn answered(&self, next: Next, answer: &ObservedResponse) {
        self.reported.borrow_mut().extend(next.carried);
        for session in next.observed.sessions.iter().flatten() {
            if let (Some(front), Some(last)) = (&session.front, session.events.last()) {
                self.driver.session_events_answered(&session.session_id, &front.instance, last.seq);
            }
        }
        self.spoken(&answer.features);
        if self.pass_since.get().is_some() && next.observed.complete_since == self.pass_since.get() {
            self.complete_since.set(self.pass_since.take());
        }
        if answer.resend_all && self.pass_since.get().is_none() {
            self.reported.borrow_mut().clear();
            self.pass_since.set(Some(self.sequence.get() + 1));
        }
    }

    /// Reports for as long as the agent runs, one at a time: the next only after the answer, at once while
    /// changed items wait or a pass is not done; with nothing changed, one of nothing every `REPORT_INTERVAL`.
    /// `send` answers `None` for a report that was not answered, once it waited as long as it should.
    pub async fn run(
        &self,
        mut send: impl AsyncFnMut(&Observed) -> Option<ObservedResponse>,
    ) -> Result<(), LedgerError> {
        let mut sent: Option<Instant> = None;
        loop {
            let due = sent.is_none_or(|at| at.elapsed() >= REPORT_INTERVAL);
            // Sent again it is another report: whatever it says is as it is then.
            let Some(next) = self.next(due).await? else {
                let left = sent.map_or(Duration::ZERO, |at| REPORT_INTERVAL.saturating_sub(at.elapsed()));
                if timeout(left, self.context.changed.notified()).await.is_ok() {
                    sleep(REPORT_SETTLE).await;
                }
                continue;
            };
            let waiting = next.waiting;
            let Some(answer) = send(&next.observed).await else { continue };
            sent = Some(Instant::now());
            self.answered(next, &answer);
            if waiting || self.pass_since.get().is_some() {
                continue;
            }
            // A change is a report; nothing for a while is one, too.
            if timeout(REPORT_INTERVAL, self.context.changed.notified()).await.is_ok() {
                sleep(REPORT_SETTLE).await;
            }
        }
    }

    /// An environment as a report says it, but for what it holds to be adopted; nothing of one it never knew the
    /// names of, and of one removed that nobody asks about.
    fn environment(&self, id: &str, head: &Head) -> Option<ObservedEnvironment> {
        let names = head.names.clone()?;
        let view = self.driver.environment(id);
        if !head.present && !head.listed && view.is_none() {
            return None;
        }
        let gone = || EnvironmentView { state: EnvironmentState::Absent, ..EnvironmentView::default() };
        let view = match view {
            Some(view) => view,
            None if head.present => EnvironmentView::default(),
            None => gone(),
        };
        Some(ObservedEnvironment {
            environment_id: id.to_owned(),
            generation: head.generation,
            relation: head.relation.clone(),
            names,
            state: view.state,
            deployment: view.deployment,
            serving: view.serving,
            health: view.health,
            replicas: view.replicas,
            scaling: view.scaling,
            instances: view.instances,
            routes: view.routes,
            held: None,
            moved_to_target_id: head.moved_to.clone(),
        })
    }

    fn spoken(&self, features: &[String]) {
        let speaks = |word: &str| features.iter().any(|feature| feature == word);
        self.sessions_spoken.set(speaks(SESSIONS_FEATURE));
        self.shares_spoken.set(speaks(SHARES_FEATURE));
        self.intermediate_spoken.set(speaks(EDGE_INTERMEDIATE_FEATURE));
        self.listener_spoken.set(speaks(PUBLIC_LISTENER_FEATURE));
        self.locations_spoken.set(speaks(DIAGNOSTIC_LOCATIONS_FEATURE));
    }

    /// The driver's facts; those a feature gates only to a control plane that speaks it.
    fn facts(&self) -> telo_agent_protocol::Facts {
        let facts = self.driver.facts();
        let mut said = match self.sessions_spoken.get() {
            true => facts.clone(),
            false => telo_agent_protocol::Facts { isolated: None, sessions: None, ..facts.clone() },
        };
        if !self.intermediate_spoken.get() {
            said.edge_intermediate_csr = None;
        }
        if !self.listener_spoken.get() {
            said.public_listener = None;
        }
        said
    }

    /// A session as a report says it: nothing of one removed that nobody asks about; one the driver has not taken
    /// up yet is starting, or absent once its absent item is the ledger's. A view is said under the generation it was
    /// observed at, never the one held: until the driver applied that, the control plane takes it as not current.
    fn session(&self, id: &str, head: &Head) -> Option<ObservedSession> {
        let view = self.driver.session(id);
        if !head.present && !head.listed {
            return None;
        }
        let mut observed = ObservedSession {
            session_id: id.to_owned(),
            generation: head.generation,
            state: if head.present { SessionState::Starting } else { SessionState::Absent },
            message: None,
            front: None,
            events: Vec::new(),
            routes: Vec::new(),
            agent: None,
        };
        if let Some(view) = view {
            observed.generation = view.generation;
            observed.state = view.state;
            observed.message = view.message;
            observed.front = view.front;
            observed.events = view.events.into_iter().take(SESSION_EVENTS).collect();
            observed.routes = view.routes;
            observed.agent = view.agent;
        }
        Some(observed)
    }

    /// A present forward as a report says it, once the driver decided how it stands at the generation held.
    fn forward(&self, id: &str, head: &Head) -> Option<ObservedForward> {
        if !head.present {
            return None;
        }
        let view = self.driver.forward(id).filter(|view| view.generation == head.generation)?;
        Some(ObservedForward {
            environment_id: id.to_owned(),
            generation: head.generation,
            relation: head.relation.clone(),
            state: view.state,
            from: view.from,
            message: view.message,
        })
    }

    fn volume(&self, id: &str, head: &Head) -> Option<ObservedVolume> {
        if !head.present && !head.listed {
            return None;
        }
        let unknown = VolumeView {
            state: if head.present { VolumeState::Pending } else { VolumeState::Deleting },
            capacity_mib: None,
            used_mib: None,
            directory: None,
            outcome: None,
            copy: None,
        };
        let view = self.driver.volume(id).unwrap_or(unknown);
        Some(ObservedVolume {
            volume_id: id.to_owned(),
            generation: head.generation,
            relation: head.relation.clone(),
            environment_id: head.environment_id.clone(),
            state: view.state,
            capacity_mib: view.capacity_mib,
            used_mib: view.used_mib,
            directory: view.directory,
            outcome: view.outcome,
            copy: view.copy,
        })
    }
}

/// What a fingerprint is taken of: an item as a report writes it.
trait ErasedItem {
    fn fingerprint(&self) -> u64;
}

impl<T: Serialize> ErasedItem for T {
    fn fingerprint(&self) -> u64 {
        let mut hasher = DefaultHasher::new();
        serde_json::to_vec(self).unwrap_or_default().hash(&mut hasher);
        hasher.finish()
    }
}

impl Reporting {
    /// What the ledger holds of an environment, for a control plane that does not know it: the deployment as
    /// it was received, its inputs sealed again to the control plane, and its closure's contract. `None` until
    /// the control plane's key and the contract are known, or where its inputs do not open here.
    async fn held_environment(&self, environment: &PresentEnvironment) -> Result<Option<HeldEnvironment>, LedgerError> {
        let Some(key) = self.control_plane_key.borrow().clone() else { return Ok(None) };
        let deployment = match &environment.deployment {
            None => None,
            Some(deployment) => match self.held_deployment(&key, environment, deployment).await? {
                Some(held) => Some(held),
                None => return Ok(None),
            },
        };
        let mounts = environment.deployment.iter().flat_map(|deployment| &deployment.mounts);
        Ok(Some(HeldEnvironment {
            deployment,
            replicas: environment.replicas,
            suspended: environment.suspended,
            volume_ids: mounts.map(|mount| mount.volume_id.clone()).collect(),
        }))
    }

    async fn held_deployment(
        &self,
        key: &SealingKey,
        environment: &PresentEnvironment,
        deployment: &Deployment,
    ) -> Result<Option<HeldDeployment>, LedgerError> {
        let Some(id) = contract_id(&deployment.closure.digest) else { return Ok(None) };
        let ledger = self.context.holdings.ledger();
        let Some(contract) = read_document::<ApplicationContract>(ledger, Kind::Contract, &id).await? else {
            return Ok(None);
        };
        Ok(held_deployment(&self.context.session, key, &environment.environment_id, deployment, contract))
    }
}

/// A deployment as it was received, its inputs opened with the agent's key and sealed again to the control
/// plane's, with its closure's contract; `None` where its inputs do not open here.
fn held_deployment(
    session: &Session,
    key: &SealingKey,
    environment_id: &str,
    deployment: &Deployment,
    contract: ApplicationContract,
) -> Option<HeldDeployment> {
    let (target_id, deployment_id) = (session.target_id.as_str(), deployment.id.as_str());
    let inputs = match &deployment.inputs {
        Some(sealed) => match session.keys.open_inputs(&SealedFor { target_id, environment_id, deployment_id }, sealed)
        {
            Ok(inputs) => inputs,
            Err(error) => {
                tracing::warn!(environment = environment_id, why = %error, "what a deployment holds of its values does not open here");
                return None;
            }
        },
        None => Inputs { values: BTreeMap::new() },
    };
    match seal_held_inputs(key, &HeldFor { target_id, environment_id, deployment_id }, &inputs) {
        Ok(sealed) => Some(HeldDeployment::new(deployment.clone(), sealed, contract)),
        Err(error) => {
            tracing::warn!(environment = environment_id, why = %error, "what a deployment holds cannot be sealed to the control plane");
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    #[test]
    fn the_agent_announces_that_it_builds_sources() {
        assert!(super::software().features.iter().any(|feature| feature == "sources"));
    }

    use serde_json::json;
    use telo_agent_protocol::{
        seal_inputs, Allocated, Capacity, CheckResult, ContractApplication, DesiredVolume, DriverFacts,
        EnvironmentNames, Facts, Input, InstanceCapacity, KeyCurve, KeyType, Listing, MachineFacts, PresentPreparation,
        PresentVolume, Protocol, Redactor, SealingKeyPair, TargetSettings, VolumeAccess,
    };
    use telorun_http_transport::{EgressPolicy, HttpClient};
    use tokio::sync::{mpsc, Notify};
    use tokio::time::{sleep, timeout, Instant};

    use super::*;
    use crate::config::{Config, Update};
    use crate::control_plane::ControlPlane;
    use crate::driver::{Output, OutputRequest, PreparationFailure, Prepared};
    use crate::error::Refusal;
    use crate::holdings::{Changed, Holdings};
    use crate::ledger::MemoryLedger;
    use crate::Work;

    const REQUEST: &str = "-----BEGIN CERTIFICATE REQUEST-----\nMIIB\n-----END CERTIFICATE REQUEST-----\n";

    /// A driver that runs nothing: each environment and session is what the test says it is, and what it is told
    /// of answered events is noted.
    #[derive(Default)]
    #[allow(clippy::type_complexity)]
    struct Stub(
        RefCell<BTreeMap<String, EnvironmentView>>,
        RefCell<BTreeMap<String, crate::driver::SessionView>>,
        RefCell<Vec<(String, String, u64)>>,
        RefCell<BTreeMap<String, telo_agent_protocol::ObservedShare>>,
    );

    impl Driver for Stub {
        fn facts(&self) -> Facts {
            Facts {
                driver: DriverFacts {
                    name: "stub".into(),
                    label: "Stub".into(),
                    settings_schema: None,
                    requirements: Vec::new(),
                },
                engine: None,
                machine: MachineFacts { name: "stub".into(), system: "Linux".into(), kernel: "6.1.0".into() },
                platform: None,
                capacity: Capacity {
                    cpu_millicores: 1000,
                    memory_mib: 1024,
                    instances: None,
                    instance: InstanceCapacity { cpu_millicores: 1000, memory_mib: 1024 },
                },
                allocated: Allocated { cpu_millicores: 0, memory_mib: 0, instances: 0 },
                disk: None,
                limits: None,
                routing_addresses: None,
                edge: None,
                ca_sha256: None,
                storage_offerings: Vec::new(),
                capabilities: BTreeMap::new(),
                certificate_hosts: Vec::new(),
                refused_hosts: Vec::new(),
                details: serde_json::Map::new(),
                isolated: Some(true),
                sessions: Some(telo_agent_protocol::SessionFacts { resources: None, containers: None, user: None }),
                edge_intermediate_csr: Some(REQUEST.to_owned()),
                public_listener: Some(telo_agent_protocol::PublicListener {
                    scheme: telo_agent_protocol::ListenerScheme::Http,
                    port: 7700,
                }),
            }
        }

        fn session(&self, id: &str) -> Option<crate::driver::SessionView> {
            self.1.borrow().get(id).cloned()
        }

        fn session_events_answered(&self, id: &str, instance: &str, seq: u64) {
            self.2.borrow_mut().push((id.to_owned(), instance.to_owned(), seq));
        }

        fn share(&self, id: &str) -> Option<telo_agent_protocol::ObservedShare> {
            self.3.borrow().get(id).cloned()
        }

        fn check(&self) -> Work<'_, Vec<CheckResult>> {
            Box::pin(std::future::ready(Vec::new()))
        }

        fn start(&self, _: Context) -> Work<'_, Result<(), Refusal>> {
            Box::pin(std::future::ready(Ok(())))
        }

        fn apply(&self, _: &Changed) {}

        fn reconcile(&self) {}

        fn environment(&self, id: &str) -> Option<EnvironmentView> {
            self.0.borrow().get(id).cloned()
        }

        fn volume(&self, _: &str) -> Option<VolumeView> {
            None
        }

        fn output(&self, _: OutputRequest) -> Work<'_, mpsc::Receiver<Output>> {
            Box::pin(std::future::ready(mpsc::channel(1).1))
        }

        fn redactor(&self, _: &str, _: &str) -> Work<'_, Option<Rc<Redactor>>> {
            Box::pin(std::future::ready(None))
        }

        fn prepare<'a>(&'a self, _: &'a PresentPreparation) -> Work<'a, Result<Prepared, PreparationFailure>> {
            Box::pin(std::future::pending())
        }

        fn teardown(&self, _: bool) -> Work<'_, Result<(), Refusal>> {
            Box::pin(std::future::ready(Ok(())))
        }
    }

    const ENVIRONMENT: &str = "env_aaaaaaaaaa";

    /// An answer that lists one environment and `volumes` volumes.
    fn listing(volumes: usize, cursor: &str, more: bool) -> Desired {
        let environment = PresentEnvironment {
            environment_id: ENVIRONMENT.into(),
            generation: 1,
            names: EnvironmentNames {
                project: "acme".into(),
                stage: "production".into(),
                app: "shop".into(),
                label: "shop-production-a1b2c3".into(),
            },
            deployment: None,
            retained: Vec::new(),
            replicas: 1,
            suspended: false,
            routes: Vec::new(),
            hold_seconds: 30,
        };
        let volume = |index: usize| {
            DesiredVolume::Present(PresentVolume {
                volume_id: format!("vol_{index:010}"),
                generation: 1,
                environment_id: ENVIRONMENT.into(),
                need: None,
                access: VolumeAccess::Shared,
                size_mib: 1,
                offering: None,
                copy: None,
            })
        };
        Desired {
            protocol: Protocol::TeloAgent,
            generation: 1,
            cursor: cursor.into(),
            more,
            listing: Some(Listing { complete: !more }),
            removed: Vec::new(),
            features: Vec::new(),
            control_plane_ca: None,
            control_plane_sealing_key: SealingKey { kty: KeyType::Okp, crv: KeyCurve::X25519, x: "A".repeat(43) },
            release: None,
            settings: TargetSettings { generation: 1, values: serde_json::Map::new(), grants: Vec::new() },
            teardown: None,
            deployments: vec![DesiredEnvironment::Present(environment)],
            volumes: (0..volumes).map(volume).collect(),
            preparations: Vec::new(),
            log_tails: Vec::new(),
            checks: Vec::new(),
            forwards: Vec::new(),
            session_base_domain: None,
            sessions: None,
            shares: None,
            edge_intermediate: None,
            edge_host: None,
            control_plane_hosts: None,
        }
    }

    struct Bench {
        state: tempfile::TempDir,
        driver: Rc<Stub>,
        context: Context,
    }

    impl Bench {
        /// A machine whose ledger holds one environment and `volumes` volumes.
        async fn new(volumes: usize) -> Self {
            let holdings = Holdings::load(Rc::new(MemoryLedger::default())).await.unwrap();
            holdings.take(&listing(volumes, "1", false)).await.unwrap();
            let http = HttpClient::tcp(None, EgressPolicy::open());
            let session = Session {
                control_plane: ControlPlane::new("http://localhost:9", "agt_aaaaaaaaaa", "secret", http),
                keys: SealingKeyPair::generate().unwrap(),
                target_id: "tgt_aaaaaaaaaa".into(),
            };
            let context = Context {
                holdings: Rc::new(holdings),
                session: Rc::new(session),
                changed: Rc::new(Notify::new()),
                settings: Rc::default(),
                session_base_domain: Rc::default(),
                edge_host: Rc::default(),
                control_plane_hosts: Rc::default(),
            };
            Self { state: tempfile::tempdir().unwrap(), driver: Rc::default(), context }
        }

        /// The agent, started.
        async fn start(&self) -> Rc<Reporting> {
            let driver: Rc<dyn Driver> = Rc::clone(&self.driver) as Rc<dyn Driver>;
            let config = Rc::new(Config::default());
            let preparations = Preparations::load(Rc::clone(&driver), self.context.clone(), config).await;
            let state = AgentState::directory(self.state.path());
            let updates = Updates::load(&state, Update::Manual, None, self.context.clone()).await.unwrap();
            let reporting = Reporting::new(
                driver,
                self.context.clone(),
                preparations.into(),
                updates.into(),
                &state,
                "r".repeat(32),
            );
            Rc::new(reporting.await)
        }

        /// What the environment is now said to be.
        fn becomes(&self, state: EnvironmentState) {
            let view = EnvironmentView { state, ..EnvironmentView::default() };
            self.driver.0.borrow_mut().insert(ENVIRONMENT.into(), view);
            self.context.changed.notify_one();
        }
    }

    fn answer(resend_all: bool) -> ObservedResponse {
        ObservedResponse { revision: "1".into(), features: Vec::new(), resend_all }
    }

    /// How many items a report carries, and the pass it names.
    fn said(next: &Next) -> (usize, Option<u64>) {
        let observed = &next.observed;
        let items = observed.environments.len() + observed.volumes.len() + observed.preparations.len();
        (items + observed.checks.len(), observed.complete_since)
    }

    #[tokio::test]
    async fn a_start_carries_everything_and_then_only_what_changed_since_an_answered_report() {
        let bench = Bench::new(2).await;
        let reporting = bench.start().await;
        let first = reporting.next(false).await.unwrap().unwrap();
        assert_eq!((said(&first), first.observed.sequence), ((3, Some(1)), 1));
        reporting.answered(first, &answer(false));
        // Nothing changed: nothing is said until one is due, and then nothing but the agent's own facts.
        assert!(reporting.next(false).await.unwrap().is_none());
        let due = reporting.next(true).await.unwrap().unwrap();
        assert_eq!(said(&due), (0, Some(1)));
        reporting.answered(due, &answer(false));
        bench.becomes(EnvironmentState::Suspended);
        let changed = reporting.next(false).await.unwrap().unwrap();
        assert_eq!(said(&changed), (1, Some(1)));
        assert_eq!(changed.observed.environments[0].state, EnvironmentState::Suspended);
        // Unanswered, it is said again, under the next sequence.
        let again = reporting.next(false).await.unwrap().unwrap();
        assert_eq!((said(&again), again.observed.sequence), ((1, Some(1)), 4));
        reporting.answered(again, &answer(false));
        assert!(reporting.next(false).await.unwrap().is_none());
    }

    #[tokio::test]
    async fn an_answer_begins_a_pass_only_where_none_is_under_way() {
        // One item more than a report carries: a pass is two reports.
        let bench = Bench::new(OBSERVED_ITEMS).await;
        let reporting = bench.start().await;
        let first = reporting.next(false).await.unwrap().unwrap();
        assert_eq!((said(&first), first.waiting), ((OBSERVED_ITEMS, None), true));
        reporting.answered(first, &answer(true));
        let rest = reporting.next(false).await.unwrap().unwrap();
        assert_eq!((said(&rest), rest.waiting), ((1, Some(1)), false));
        reporting.answered(rest, &answer(false));
        assert!(reporting.next(false).await.unwrap().is_none());
        // Asked for with none under way, a pass carries everything again and names where it began once done.
        let due = reporting.next(true).await.unwrap().unwrap();
        assert_eq!((said(&due), due.observed.sequence), ((0, Some(1)), 3));
        reporting.answered(due, &answer(true));
        let first = reporting.next(false).await.unwrap().unwrap();
        assert_eq!(said(&first), (OBSERVED_ITEMS, Some(1)));
        reporting.answered(first, &answer(false));
        let rest = reporting.next(false).await.unwrap().unwrap();
        assert_eq!(said(&rest), (1, Some(4)));
    }

    #[tokio::test]
    async fn only_the_cursor_of_a_complete_answer_is_kept_and_reported() {
        let bench = Bench::new(0).await;
        let reporting = bench.start().await;
        let revision = |reporting: &Reporting| reporting.revision.borrow().clone();
        reporting.take(&listing(0, "a", true)).await;
        assert_eq!(revision(&reporting), None);
        reporting.take(&listing(0, "b", false)).await;
        reporting.take(&listing(0, "c", true)).await;
        let next = reporting.next(true).await.unwrap().unwrap();
        assert_eq!(next.observed.revision.as_deref(), Some("b"));
        // A start reports what was kept.
        assert_eq!(revision(&*bench.start().await).as_deref(), Some("b"));
    }

    #[tokio::test(start_paused = true)]
    async fn reports_follow_at_once_while_a_pass_is_under_way_a_change_settles_and_nothing_is_said_every_30_seconds() {
        let bench = Bench::new(OBSERVED_ITEMS).await;
        let reporting = bench.start().await;
        let began = Instant::now();
        let sent = RefCell::new(Vec::new());
        let send = async |observed: &Observed| {
            let items = observed.environments.len() + observed.volumes.len();
            sent.borrow_mut().push((began.elapsed(), items, observed.complete_since));
            // The first report of nothing is answered with a pass asked for.
            Some(answer(sent.borrow().len() == 3))
        };
        let changing = async {
            sleep(Duration::from_secs(40)).await;
            bench.becomes(EnvironmentState::Suspended);
            std::future::pending::<()>().await
        };
        let reporting = async { reporting.run(send).await.unwrap() };
        assert!(timeout(Duration::from_secs(65), async { tokio::join!(reporting, changing) }).await.is_err());
        let at = |seconds: u64, millis: u64| Duration::from_secs(seconds) + Duration::from_millis(millis);
        assert_eq!(
            sent.into_inner(),
            [
                (at(0, 0), OBSERVED_ITEMS, None),
                (at(0, 0), 1, Some(1)),
                (at(30, 0), 0, Some(1)),
                (at(30, 0), OBSERVED_ITEMS, Some(1)),
                (at(30, 0), 1, Some(4)),
                (at(40, 200), 1, Some(4)),
            ]
        );
    }

    #[tokio::test]
    async fn sessions_are_said_only_to_a_control_plane_that_speaks_them_and_their_events_until_answered() {
        let bench = Bench::new(0).await;
        let item: telo_agent_protocol::DesiredSession = serde_json::from_value(json!({
            "state": "absent", "sessionId": "k3x9q2", "generation": 1,
        }))
        .unwrap();
        let mut desired = listing(0, "2", false);
        desired.sessions = Some(vec![item]);
        bench.context.holdings.take(&desired).await.unwrap();
        let reporting = bench.start().await;
        let view = crate::driver::SessionView {
            generation: 1,
            state: telo_agent_protocol::SessionState::Absent,
            message: None,
            front: Some(telo_agent_protocol::ObservedFront {
                generation: 1,
                features: vec!["workspace".into()],
                instance: "a".repeat(32),
                expires_at: "2026-12-06T16:00:00Z".into(),
            }),
            events: vec![telo_agent_protocol::FrontEvent { seq: 7, event: serde_json::Map::new() }],
            routes: Vec::new(),
            agent: None,
        };
        bench.driver.1.borrow_mut().insert("k3x9q2".into(), view.clone());
        let first = reporting.next(false).await.unwrap().unwrap();
        let facts = &first.observed.facts;
        assert_eq!((&first.observed.sessions, facts.isolated, facts.sessions.is_some()), (&None, None, false));
        reporting.answered(first, &answer(false));
        // Once its features hold `sessions`, every session is said with what the machine honours.
        desired.features = vec![SESSIONS_FEATURE.into()];
        reporting.take(&desired).await;
        let said = reporting.next(false).await.unwrap().unwrap();
        let sessions = said.observed.sessions.clone().unwrap();
        assert_eq!((sessions.len(), sessions[0].events.len(), said.observed.facts.isolated), (1, 1, Some(true)));
        reporting.answered(said, &ObservedResponse { revision: "2".into(), features: vec![SESSIONS_FEATURE.into()], resend_all: false });
        assert_eq!(*bench.driver.2.borrow(), [("k3x9q2".to_owned(), "a".repeat(32), 7)]);
        // Let go of, they are not said again.
        bench.driver.1.borrow_mut().insert("k3x9q2".into(), crate::driver::SessionView { events: Vec::new(), ..view });
        assert!(reporting.next(false).await.unwrap().is_none());
    }

    #[tokio::test]
    async fn a_session_s_view_is_said_under_the_generation_it_was_seen_at_never_a_later_one_held() {
        let bench = Bench::new(0).await;
        let item = |generation: u64, created_at: &str, suspended: bool| -> telo_agent_protocol::DesiredSession {
            serde_json::from_value(json!({
                "state": "present", "sessionId": "k3x9q2", "generation": generation, "owner": "acc_0000000001",
                "origin": "https://k3x9q2.apps.example.com", "host": "k3x9q2.apps.example.com",
                "createdAt": created_at, "suspended": suspended,
                "authority": { "issuer": "https://apps.example.com", "keys": [], "origins": [] },
                "reloadsPerMinute": 120, "apps": [], "agent": null,
            }))
            .unwrap()
        };
        let mut desired = listing(0, "2", false);
        desired.features = vec![SESSIONS_FEATURE.into()];
        // Running at generation 1; its suspend (2) is not taken up yet when its resume (3) arrives.
        for held in [item(1, "2026-12-06T10:00:00Z", false), item(2, "2026-12-06T10:00:00Z", true), item(3, "2026-12-06T10:05:00Z", false)] {
            desired.sessions = Some(vec![held]);
            bench.context.holdings.take(&desired).await.unwrap();
        }
        let reporting = bench.start().await;
        reporting.take(&desired).await;
        let origin = telo_agent_protocol::ObservedSessionRoute {
            host: "k3x9q2.apps.example.com".into(),
            port: None,
            state: telo_agent_protocol::SessionRouteState::Programmed,
            reason: None,
        };
        let seen = crate::driver::SessionView {
            generation: 1,
            state: telo_agent_protocol::SessionState::Running,
            message: None,
            front: Some(telo_agent_protocol::ObservedFront {
                generation: 2,
                features: vec!["workspace".into()],
                instance: "a".repeat(32),
                expires_at: "2026-12-06T16:00:00Z".into(),
            }),
            events: Vec::new(),
            routes: vec![origin],
            agent: None,
        };
        bench.driver.1.borrow_mut().insert("k3x9q2".into(), seen.clone());
        let session = |next: Option<Next>| next.unwrap().observed.sessions.unwrap().remove(0);
        let said = session(reporting.next(true).await.unwrap());
        assert_eq!((said.generation, said.state), (1, telo_agent_protocol::SessionState::Running));
        // Once the resume is taken up, its view is said under its generation.
        let starting = crate::driver::SessionView {
            generation: 3,
            state: telo_agent_protocol::SessionState::Starting,
            front: None,
            routes: Vec::new(),
            ..seen
        };
        bench.driver.1.borrow_mut().insert("k3x9q2".into(), starting);
        let said = session(reporting.next(true).await.unwrap());
        assert_eq!((said.generation, said.state), (3, telo_agent_protocol::SessionState::Starting));
    }

    #[tokio::test]
    async fn a_shares_hosts_are_said_only_to_a_control_plane_that_speaks_shares_and_for_its_item_held() {
        let bench = Bench::new(0).await;
        let item: telo_agent_protocol::DesiredShare = serde_json::from_value(json!({
            "state": "present", "shareId": "q7m2x9k4p1z8", "generation": 2,
            "hosts": ["q7m2x9k4p1z8.a.example"], "upstream": "10.0.3.7:8443",
        }))
        .unwrap();
        let mut desired = listing(0, "2", false);
        desired.shares = Some(vec![item]);
        bench.context.holdings.take(&desired).await.unwrap();
        let reporting = bench.start().await;
        let observed = |generation: u64| telo_agent_protocol::ObservedShare {
            share_id: "q7m2x9k4p1z8".into(),
            generation,
            routes: vec![telo_agent_protocol::ObservedShareRoute {
                host: "q7m2x9k4p1z8.a.example".into(),
                state: telo_agent_protocol::SessionRouteState::Unprogrammed,
                reason: Some("The session router refused it: invalid".into()),
            }],
        };
        bench.driver.3.borrow_mut().insert("q7m2x9k4p1z8".into(), observed(2));
        let first = reporting.next(false).await.unwrap().unwrap();
        assert_eq!(first.observed.shares, None);
        reporting.answered(first, &answer(false));
        desired.features = vec![SHARES_FEATURE.into()];
        reporting.take(&desired).await;
        // The router's view of a generation before the item held says nothing yet.
        bench.driver.3.borrow_mut().insert("q7m2x9k4p1z8".into(), observed(1));
        assert!(reporting.next(false).await.unwrap().is_none());
        bench.driver.3.borrow_mut().insert("q7m2x9k4p1z8".into(), observed(2));
        let said = reporting.next(false).await.unwrap().unwrap();
        assert_eq!(said.observed.shares, Some(vec![observed(2)]));
    }

    #[tokio::test]
    async fn the_edge_s_request_is_said_only_to_a_control_plane_that_signs_intermediates() {
        let bench = Bench::new(0).await;
        let mut desired = listing(0, "2", false);
        bench.context.holdings.take(&desired).await.unwrap();
        let reporting = bench.start().await;
        let said = |next: Option<Next>| next.unwrap().observed.facts.edge_intermediate_csr;
        assert_eq!(said(reporting.next(true).await.unwrap()), None);
        assert_eq!(without_gated_facts(&bench.driver.facts()).edge_intermediate_csr, None);
        desired.features = vec![EDGE_INTERMEDIATE_FEATURE.into()];
        reporting.take(&desired).await;
        assert_eq!(said(reporting.next(true).await.unwrap()).as_deref(), Some(REQUEST));
    }

    #[tokio::test]
    async fn the_public_listener_is_said_only_to_a_control_plane_that_speaks_it() {
        let bench = Bench::new(0).await;
        let mut desired = listing(0, "2", false);
        bench.context.holdings.take(&desired).await.unwrap();
        let reporting = bench.start().await;
        let said = |next: Option<Next>| next.unwrap().observed.facts.public_listener.map(|listener| listener.port);
        assert_eq!(said(reporting.next(true).await.unwrap()), None);
        assert_eq!(without_gated_facts(&bench.driver.facts()).public_listener, None);
        desired.features = vec![PUBLIC_LISTENER_FEATURE.into()];
        reporting.take(&desired).await;
        assert_eq!(said(reporting.next(true).await.unwrap()), Some(7700));
    }

    #[test]
    fn what_is_held_is_the_deployment_received_its_values_sealed_to_the_control_plane_alone() {
        let agent = SealingKeyPair::generate().unwrap();
        let control_plane = SealingKeyPair::generate().unwrap();
        let http = HttpClient::tcp(None, EgressPolicy::open());
        let session = Session {
            control_plane: ControlPlane::new("http://localhost:1", "agt_aaaaaaaaaa", "secret", http),
            keys: agent,
            target_id: "tgt_aaaaaaaaaa".into(),
        };
        let closure = format!("sha256:{}", "a".repeat(64));
        let mut deployment: Deployment = serde_json::from_value(json!({
            "id": "dpl_aaaaaaaaaa", "trigger": "deploy", "application": { "name": "Shop", "version": null },
            "closure": { "key": closure, "digest": closure, "bytes": 1, "missing": false },
            "version": { "type": "archive", "digest": closure },
            "provenance": { "repository": null, "commit": "c".repeat(40), "path": null, "dirty": false, "gitIgnoredFiles": 0 },
            "origin": { "address": "https://telo.example.com", "deploymentId": "dpl_bbbbbbbbbb", "stage": null },
            "platform": { "os": "linux", "arch": "amd64", "libc": "gnu", "abi": "node-24" },
            "runtime": { "telo": "0.150.0", "kernel": "node", "artifacts": [{ "type": "image", "reference": "a/b:c", "digest": closure }] },
            "entry": "app/telo.yaml", "ports": [], "mainPort": null,
            "environment": [{ "name": "LATER", "source": { "from": "sealed" }, "need": null }],
            "inputs": null, "hostValues": { "publicUrlTemplate": null, "publicUrlSecondaryTemplate": null },
            "mounts": [], "resources": { "cpuMillicores": 1000, "memoryMiB": 512 },
            "timeouts": { "startSeconds": 2, "drainSeconds": 0, "stopSeconds": 1 },
        }))
        .unwrap();
        let values = Inputs { values: [("LATER".to_owned(), Input { value: "later".into(), secret: true })].into() };
        let sealed_for = SealedFor {
            target_id: "tgt_aaaaaaaaaa",
            environment_id: "env_aaaaaaaaaa",
            deployment_id: "dpl_aaaaaaaaaa",
        };
        deployment.inputs = Some(seal_inputs(&session.keys.sealing_key(), &sealed_for, &values).unwrap());
        let contract = ApplicationContract {
            application: ContractApplication { name: "Shop".into(), version: None, description: None },
            entry: "app/telo.yaml".into(),
            inputs: serde_json::Map::new(),
            needs: serde_json::Map::new(),
        };
        let key = control_plane.sealing_key();
        let held = held_deployment(&session, &key, "env_aaaaaaaaaa", &deployment, contract.clone()).unwrap();
        assert_eq!((&held.contract, held.deployment()), (&contract, Deployment { inputs: None, ..deployment.clone() }));
        let held_for =
            HeldFor { target_id: "tgt_aaaaaaaaaa", environment_id: "env_aaaaaaaaaa", deployment_id: "dpl_aaaaaaaaaa" };
        assert_eq!(control_plane.open_held_inputs(&held_for, &held.inputs), Ok(values));
        assert!(session.keys.open_held_inputs(&held_for, &held.inputs).is_err());
        // Inputs sealed to another key are held by nobody here.
        let other = SealingKeyPair::generate().unwrap();
        let elsewhere = Inputs { values: BTreeMap::new() };
        deployment.inputs = Some(seal_inputs(&other.sealing_key(), &sealed_for, &elsewhere).unwrap());
        assert!(held_deployment(&session, &key, "env_aaaaaaaaaa", &deployment, contract).is_none());
    }
}
