//! One environment of a machine, made true a step at a time. A step is decided from the ledger and from what
//! is there, and what it decides is in the ledger before it is done, so a kill anywhere is the same step
//! again. No Node twin.

use std::cell::{Cell, RefCell};
use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::net::SocketAddr;
use std::rc::Rc;
use std::time::Duration;

use telo_agent_protocol::{
    ApplicationContract, Deployment, DeploymentProgress, DesiredEnvironment, DesiredVolume, EnvironmentHealth, EnvironmentState, ExitReason,
    Instance, InstanceExit, InstanceHealth, InstanceState, ObservedDeployment, ObservedReplicas, ObservedRoute,
    Outcome, PresentEnvironment, RoutingState, RuntimeArtifact, SealedFor, Serving, TlsState, VariableSource,
};
use telorun_deploy_protocol::OutcomeCode;
use tokio::sync::Notify;
use tokio::time::{sleep, timeout};

use super::admission::Claim;
use super::closures::MaterialError;
use super::edge::EdgeError;
use super::instances::{End, EngineError, InstanceSpec, Mount, Names, OutputRange, RawOutput, Seen, SeenState};
use super::ports::LOOPBACK;
use super::run::{desktop, fingerprint, health_port, ports_key, released, Desktop, InstanceRun, Leads, Run, Version};
use super::tree::give;
use super::owners::Workload;
use super::Machine;
use crate::bounds::{
    FETCH_WITHIN, FIRST_RESTART, LAST_CHARACTERS, LAST_LINES, LAST_WITHIN, LONGEST_RESTART, RECONCILE,
    LOOPBACK_SLOTS, RESTARTS_FORGOTTEN, ROUTE_PAUSE, ROUTE_WITHIN,
};
use crate::control_plane::Backoff;
use crate::driver::{outcome, EnvironmentView};
use crate::files::{blocking, private_directory, remove_tree};
use crate::instants::{instant, left, now};
use crate::ledger::{contract_id, read_document, write_document, Kind, LedgerError};
use crate::random::random_hex;

/// Where a closure is read, whatever runs it.
pub const CLOSURE_ROOT: &str = "/telo";
/// Where an instance has its state directory.
const STATE_ROOT: &str = "/state";

/// What making an instance needs of the volumes it mounts.
struct Plan {
    user: u32,
    /// Volumes nothing mounts that are not the environment's.
    reown: Vec<String>,
    /// Instances that must end first.
    leaving: Vec<String>,
}

/// What comes after a step.
enum Next {
    Now,
    After(Duration),
    Idle,
    /// Nothing is left of it.
    Gone,
}

/// A step that was not done, and may be another time.
struct Stopped(String);

impl From<EngineError> for Stopped {
    fn from(error: EngineError) -> Self {
        Self(error.why().to_owned())
    }
}

impl From<LedgerError> for Stopped {
    fn from(error: LedgerError) -> Self {
        Self(error.to_string())
    }
}

impl From<std::io::Error> for Stopped {
    fn from(error: std::io::Error) -> Self {
        Self(error.to_string())
    }
}

/// Why a deployment is given up, or cannot go on yet.
enum Failure {
    Final(Outcome),
    Stopped(Stopped),
    /// Something else is wanted meanwhile.
    Interrupted,
}

impl<E: Into<Stopped>> From<E> for Failure {
    fn from(error: E) -> Self {
        Self::Stopped(error.into())
    }
}

fn failed(code: OutcomeCode, message: &str, detail: impl Into<String>) -> Failure {
    Failure::Final(outcome(code, message, Some(detail.into())))
}

const PUT_IN_PLACE: &str = "The version could not be put in place.";
/// Why a route to the port a desktop app's windows show is not answered.
pub const WINDOW_PORT_UNROUTED: &str = "The port a desktop app's windows show is its own, and is never routed.";

pub struct Environment {
    id: String,
    machine: Rc<Machine>,
    /// Whatever may make another step possible.
    wake: Rc<Notify>,
    /// Another thing is asked for.
    other: Notify,
    asked: Cell<u64>,
    /// When the next instance is drained.
    drained: Cell<Option<Duration>>,
    /// When what holds its requests lets go of them.
    released: Cell<Option<Duration>>,
    view: RefCell<EnvironmentView>,
    /// The instances that ran and answered for their health when it was last led: where its routes lead to the
    /// instances themselves, those they lead to.
    up: RefCell<BTreeSet<String>>,
}

impl Environment {
    pub fn new(id: &str, machine: Rc<Machine>) -> Rc<Self> {
        Rc::new(Self {
            id: id.to_owned(),
            machine,
            wake: Rc::default(),
            other: Notify::new(),
            asked: Cell::new(0),
            drained: Cell::new(None),
            released: Cell::new(None),
            view: RefCell::default(),
            up: RefCell::default(),
        })
    }

    /// What is asked of it is another.
    pub fn asked(&self) {
        self.asked.set(self.asked.get() + 1);
        self.other.notify_waiters();
        self.wake.notify_one();
    }

    pub fn woken(&self) {
        self.wake.notify_one();
    }

    pub fn view(&self) -> EnvironmentView {
        self.view.borrow().clone()
    }

    /// Makes it true, for as long as there is something of it.
    pub async fn run(self: Rc<Self>) {
        let mut backoff = Backoff::default();
        loop {
            if self.machine.quitting.get() {
                // What the program's quit stopped stays stopped: the next start goes on from the record.
                return std::future::pending().await;
            }
            let asked = self.asked.get();
            self.drained.set(None);
            self.released.set(None);
            let pause = match self.step().await {
                Ok(Next::Gone) if asked == self.asked.get() => {
                    self.machine.environments.borrow_mut().remove(&self.id);
                    self.machine.changed();
                    self.machine.versions.notify_one();
                    return;
                }
                Ok(Next::Now | Next::Gone) => {
                    backoff.reset();
                    tokio::task::yield_now().await;
                    continue;
                }
                Ok(next) => {
                    backoff.reset();
                    let after = match next {
                        Next::After(pause) => Some(pause),
                        _ => None,
                    };
                    [after, self.drained.get(), self.released.get()].into_iter().flatten().min()
                }
                Err(Stopped(why)) => {
                    tracing::warn!(environment = self.id, why, "a step is tried again");
                    Some(backoff.next(None))
                }
            };
            match pause {
                Some(pause) => tokio::select! {
                    () = sleep(pause) => {}
                    () = self.wake.notified() => {}
                },
                None => self.wake.notified().await,
            }
        }
    }

    async fn faults(&self, point: &str) {
        self.machine.faults.reached(point).await;
    }

    async fn keep(&self, run: &Run) -> Result<(), Stopped> {
        let holdings = self.machine.holdings()?;
        Ok(write_document(holdings.ledger(), Kind::Run, &self.id, run).await?)
    }

    async fn step(&self) -> Result<Next, Stopped> {
        let holdings = self.machine.holdings()?;
        let Some(item) = holdings.environment(&self.id).await? else { return Ok(Next::Gone) };
        let run: Option<Run> = read_document(holdings.ledger(), Kind::Run, &self.id).await?;
        let mut run = run.unwrap_or_default();
        let seen = self.machine.instances.seen(Some(&self.id)).await?;
        let mut seen: BTreeMap<String, Seen> = seen.into_iter().map(|seen| (seen.id.clone(), seen)).collect();
        // Made and not recorded: it is of no version.
        let unknown: Vec<_> = seen.keys().filter(|id| run.instance(id).is_none()).cloned().collect();
        for id in unknown {
            self.end(&id, 0).await?;
            seen.remove(&id);
        }
        let ended = self.note_ends(&mut run, &seen);
        let (at, window) = (now(), self.machine.edge.retry_window());
        let hold = match &item {
            DesiredEnvironment::Present(present) => run.hold(present),
            DesiredEnvironment::Absent(_) => Duration::ZERO,
        };
        let reached = self.reached(&run);
        let named = matches!(item, DesiredEnvironment::Present(_)) && self.machine.final_round_named(&run).await;
        let received = self.reached_any(&run);
        let noted = run.note_unanswered(ended.unwrap_or(at), at, reached, window, hold)
            | run.note_receiving(named, at, received, window);
        if noted | ended.is_some() {
            self.keep(&run).await?;
        }
        let next = match &item {
            DesiredEnvironment::Absent(absent) => self.absent(&mut run, absent.purge).await,
            DesiredEnvironment::Present(present) => self.present(present, &mut run, &seen).await,
        };
        if let DesiredEnvironment::Present(present) = &item {
            self.show(present, &run, &seen);
            // Woken when a request it holds has reached an instance for the edge's retry window.
            let unanswered = run.unanswered_since.and(released(self.reached(&run), window));
            let receiving = run.receiving.and(released(self.reached_any(&run), window));
            let at = now();
            let left =
                [unanswered, receiving].into_iter().flatten().map(|released| released - at).filter(|left| *left > 0);
            self.released.set(left.min().map(|left| Duration::from_millis(u64::try_from(left).unwrap_or(0))));
        }
        next
    }

    /// When a request held since its unanswered stretch began first reached an instance.
    fn reached(&self, run: &Run) -> Option<i64> {
        run.unanswered_since.and_then(|since| self.reached_since(run, since))
    }

    /// When a request held for it first reached any instance that listens.
    fn reached_any(&self, run: &Run) -> Option<i64> {
        self.reached_since(run, 0)
    }

    fn reached_since(&self, run: &Run, since: i64) -> Option<i64> {
        run.reached(since, |port, endpoint| self.machine.led_since(&self.id, port, endpoint))
    }

    // ---- what is there

    /// Notes what ended since it was looked at last, and when it is started again; the last end it noted.
    fn note_ends(&self, run: &mut Run, seen: &BTreeMap<String, Seen>) -> Option<i64> {
        let mut noted: Option<i64> = None;
        for instance in &mut run.instances {
            let Some(SeenState::Ended(end)) = seen.get(&instance.id).map(|seen| &seen.state) else { continue };
            let exit = exit_of(end);
            let known = instance.last_exit.as_ref() == Some(&exit) && instance.restart_at.is_some();
            if known {
                continue;
            }
            self.machine.health.forget(&instance.id);
            let lasted = instance.started_at.map_or(0, |at| end.at.saturating_sub(at));
            let forgotten = i64::try_from(RESTARTS_FORGOTTEN.as_millis()).unwrap_or(i64::MAX);
            instance.ends = if lasted >= forgotten { 1 } else { instance.ends.saturating_add(1) };
            let pause = FIRST_RESTART.saturating_mul(1 << (instance.ends - 1).min(10)).min(LONGEST_RESTART);
            instance.restart_at = Some(end.at.saturating_add(i64::try_from(pause.as_millis()).unwrap_or(0)));
            tracing::info!(
                environment = self.id,
                instance = instance.id,
                code = exit.code.unwrap_or(-1),
                reason = exit.reason.as_str(),
                "an instance ended"
            );
            instance.last_exit = Some(exit);
            noted = noted.max(Some(end.at));
        }
        noted
    }

    /// Stops an instance, and removes it with everything it wrote outside its volumes.
    async fn end(&self, id: &str, stop_seconds: u64) -> Result<(), Stopped> {
        self.machine.health.forget(id);
        self.machine.instances.stop(id, stop_seconds).await?;
        self.faults("instance.stopped").await;
        self.machine.instances.remove(id).await?;
        let directory = self.machine.state.join("instances").join(id);
        Ok(blocking(move || remove_tree(&directory)).await?)
    }

    /// Ends an instance, and then forgets it.
    async fn end_recorded(&self, run: &mut Run, id: &str) -> Result<(), Stopped> {
        let seconds = run.instances.iter().find(|instance| instance.id == id).and_then(|instance| {
            run.version(&instance.deployment_id).map(|version| version.deployment.timeouts.stop_seconds)
        });
        self.end(id, seconds.unwrap_or(0)).await?;
        run.instances.retain(|instance| instance.id != id);
        let Run { instances, leaving, .. } = run;
        leaving.retain(|version| instances.iter().any(|of| of.deployment_id == version.deployment.id));
        let given_up = run.prune_ports();
        self.keep(run).await?;
        let mut ports = self.machine.ports.borrow_mut();
        for key in given_up {
            ports.release(&self.holder(&key));
        }
        Ok(())
    }

    /// Who holds the loopback ports of a version's slot, to the machine's one allocator.
    fn holder(&self, key: &str) -> String {
        format!("environment:{}:{key}", self.id)
    }

    /// The slots an instance may have: one of each address of its range, or any on loopback.
    fn slots(&self, run: &Run) -> Option<u8> {
        match self.machine.host {
            true => Some(LOOPBACK_SLOTS),
            false => run.subnet.map(|subnet| subnet.slots()),
        }
    }

    /// Where its routes lead.
    fn leads<'a>(&self, up: &'a dyn Fn(&str) -> bool) -> Leads<'a> {
        if self.machine.host { Leads::Instances(up) } else { Leads::Service }
    }

    /// Its routes as they are now, led to the instances that were up when it was last led.
    fn routes_of(&self, environment: &PresentEnvironment, run: &Run) -> Vec<super::edge::EdgeRoute> {
        let up = self.up.borrow().clone();
        let up = move |id: &str| up.contains(id);
        run.routes(environment, self.leads(&up))
    }

    // ---- gone

    async fn absent(&self, run: &mut Run, purge: bool) -> Result<Next, Stopped> {
        self.machine.route(&self.id, Vec::new()).await.map_err(|error| Stopped(error.why().to_owned()))?;
        self.faults("absent.unrouted").await;
        self.machine.filtering.lead(&self.id, None).await.map_err(Stopped)?;
        self.faults("absent.unserved").await;
        let ids: Vec<_> = run.instances.iter().map(|instance| instance.id.clone()).collect();
        for id in ids {
            self.end_recorded(run, &id).await?;
        }
        self.faults("absent.ended").await;
        // A copy of a volume it mounted may be sent now.
        self.machine.wake_copies();
        self.machine.instances.remove_network(&self.id).await?;
        self.faults("network.removed").await;
        // Its network is no network of the machine's any more.
        self.machine.close_addresses().await?;
        self.machine.allocator.borrow_mut().release(&self.id);
        self.machine.admission.borrow_mut().release(&self.id);
        if purge {
            self.machine.purge(&self.id).await?;
        }
        let desktop = self.desktop_directory();
        blocking(move || remove_tree(&desktop)).await?;
        let holdings = self.machine.holdings()?;
        holdings.ledger().remove(Kind::Run, &self.id).await?;
        Ok(Next::Gone)
    }

    // ---- there

    async fn present(
        &self,
        environment: &PresentEnvironment,
        run: &mut Run,
        seen: &BTreeMap<String, Seen>,
    ) -> Result<Next, Stopped> {
        let other = environment.deployment.as_ref().map(|wanted| &wanted.id) != run.finished.as_ref();
        let opened = run.finished.is_some() && other;
        if opened {
            // Another deployment opens what its user closed.
            run.finished = None;
        }
        if opened | self.choose(environment, run) | run.name_ports(environment) {
            self.keep(run).await?;
        }
        if environment.suspended || run.finished.is_some() {
            return self.suspend(environment, run).await;
        }
        if run.rolling.is_some() && run.subnet.is_none() && !self.machine.host {
            // Its routes lead to its address from their first load; a range there is none of fails its rollout.
            if let Ok(subnet) = self.machine.subnet(&self.id).await {
                run.subnet = Some(subnet);
                self.keep(run).await?;
            }
        }
        let rolling = run.rolling.is_some();
        if !self.machine.filtering.knows_closed() {
            self.machine.close_addresses().await?;
        }
        // What is told of an address is in force before the address is.
        if let Err(why) = self.lead(environment, run, seen).await {
            if rolling {
                return self.unrouted(environment, run, EdgeError::Unreachable(why)).await;
            }
            tracing::warn!(environment = self.id, why, "where its address leads is as it was");
            return Ok(match self.tend(environment, run, seen, false).await? {
                Next::Idle => Next::After(ROUTE_PAUSE),
                Next::After(pause) => Next::After(pause.min(ROUTE_PAUSE)),
                next => next,
            });
        }
        if let Err(error) = self.routes(environment, run).await {
            return match (rolling, error) {
                // A rollout waits for its routes, and no longer than it is said.
                (true, error) => self.unrouted(environment, run, error).await,
                (false, error) => {
                    tracing::warn!(environment = self.id, why = error.why(), "its routes are not in force");
                    // Where its routes lead to the instances, one that leaves is still led to.
                    self.tend(environment, run, seen, !self.machine.host).await
                }
            };
        }
        if self.machine.host {
            // Its routes lead to the instances themselves: what leaves drains from the load that left it out.
            self.begin_drains(run).await.map_err(Stopped)?;
        }
        if let (true, Some(why)) = (rolling, self.machine.refused(&self.routes_of(environment, run))) {
            return self.unrouted(environment, run, EdgeError::Refused(why)).await;
        }
        self.tend(environment, run, seen, true).await
    }

    /// Has its address lead to the instances that take requests now, and begins the drain of those that take
    /// none any more.
    async fn lead(
        &self,
        environment: &PresentEnvironment,
        run: &mut Run,
        seen: &BTreeMap<String, Seen>,
    ) -> Result<(), String> {
        let up = |id: &str| {
            seen.get(id).is_some_and(|seen| seen.state == SeenState::Running)
                && self.machine.health.answered(id).is_none_or(|answered| answered.well())
        };
        let ids = run.instances.iter().map(|instance| instance.id.clone()).filter(|id| up(id)).collect();
        *self.up.borrow_mut() = ids;
        let service = run.service(environment, up);
        if !self.machine.filtering.leads(&self.id, service.as_ref()) {
            self.faults("service.switching").await;
            self.machine.filtering.lead(&self.id, service).await?;
            self.faults("service.switched").await;
        }
        if self.machine.host {
            return Ok(());
        }
        self.begin_drains(run).await
    }

    /// Begins the drain of what takes no new requests any more, once nothing leads to it.
    async fn begin_drains(&self, run: &mut Run) -> Result<(), String> {
        let mut begun = false;
        for instance in run.instances.iter_mut().filter(|instance| instance.leaves && instance.draining.is_none()) {
            instance.draining = Some(now());
            begun = true;
        }
        if begun {
            self.keep(run).await.map_err(|Stopped(why)| why)?;
            self.faults("drain.begun").await;
        }
        Ok(())
    }

    /// `led` is whether its address leads where it is to: nothing is ended while it may lead there still.
    async fn tend(
        &self,
        environment: &PresentEnvironment,
        run: &mut Run,
        seen: &BTreeMap<String, Seen>,
        led: bool,
    ) -> Result<Next, Stopped> {
        if led {
            if let Some(next) = self.leave(run).await? {
                return Ok(next);
            }
        }
        if run.rolling.is_some() {
            return match self.roll(environment, run, seen).await {
                Ok(next) => Ok(next),
                Err(Failure::Interrupted) => Ok(Next::Now),
                Err(Failure::Stopped(stopped)) => Err(stopped),
                Err(Failure::Final(outcome)) => self.fail(run, outcome).await,
            };
        }
        match run.serving.clone() {
            Some(serving) => self.serve(environment, run, seen, &serving).await,
            None => Ok(Next::Idle),
        }
    }

    /// Which version is wanted; whether that changed anything.
    fn choose(&self, environment: &PresentEnvironment, run: &mut Run) -> bool {
        let Some(wanted) = &environment.deployment else { return false };
        let is = |version: &Option<Version>| version.as_ref().is_some_and(|version| version.deployment.id == wanted.id);
        if is(&run.serving) {
            let mut changed = run.rolling.is_some();
            if changed {
                run.give_up();
                // What was given up for what serves is over with it.
                if run.last.as_ref().is_some_and(|last| last.finished_at.is_none()) {
                    run.last = None;
                }
            }
            if let Some(serving) = run.serving.as_mut().filter(|serving| serving.deployment != *wanted) {
                // Sealed anew, to another key.
                serving.deployment = wanted.clone();
                changed = true;
            }
            return changed;
        }
        if is(&run.rolling) {
            let rolling = run.rolling.as_mut().filter(|rolling| rolling.deployment != *wanted);
            let changed = rolling.is_some();
            if let Some(rolling) = rolling {
                rolling.deployment = wanted.clone();
            }
            return changed;
        }
        let over = run.last.as_ref().is_some_and(|last| last.deployment_id == wanted.id && last.finished_at.is_some());
        if over || environment.suspended {
            return false;
        }
        run.give_up();
        let at = now();
        run.rolling = Some(Version { deployment: wanted.clone(), since: at });
        run.last = Some(ObservedDeployment {
            deployment_id: wanted.id.clone(),
            status: DeploymentProgress::Applying,
            started_at: instant(at),
            finished_at: None,
            outcome: None,
        });
        true
    }

    async fn suspend(&self, environment: &PresentEnvironment, run: &mut Run) -> Result<Next, Stopped> {
        self.routes(environment, run).await.map_err(|error| Stopped(error.why().to_owned()))?;
        if run.rolling.is_some() {
            run.give_up();
            run.last = run.last.take().filter(|last| last.finished_at.is_some());
            self.keep(run).await?;
        }
        self.lead(environment, run, &BTreeMap::new()).await.map_err(Stopped)?;
        let ids: Vec<_> = run.instances.iter().map(|instance| instance.id.clone()).collect();
        for id in ids {
            self.end_recorded(run, &id).await?;
        }
        if run.admitted != 0 {
            run.admitted = 0;
            self.keep(run).await?;
        }
        self.machine.admission.borrow_mut().release(&self.id);
        Ok(Next::Idle)
    }

    /// Puts its routes in force, where they are not, and records that they are.
    async fn routes(&self, environment: &PresentEnvironment, run: &mut Run) -> Result<(), EdgeError> {
        let routes = self.routes_of(environment, run);
        if !self.machine.routed(&self.id, &routes, run.routed.as_deref()) {
            self.machine.route(&self.id, routes.clone()).await?;
            self.faults("routes.applied").await;
        }
        let routed = Some(fingerprint(&routes));
        if run.routed != routed {
            run.routed = routed;
            self.keep(run).await.map_err(|Stopped(why)| EdgeError::Unreachable(why))?;
        }
        Ok(())
    }

    async fn unrouted(
        &self,
        environment: &PresentEnvironment,
        run: &mut Run,
        error: EdgeError,
    ) -> Result<Next, Stopped> {
        let since = run.instances.iter().filter_map(|instance| instance.ready_at).max();
        let since = since.or(run.rolling.as_ref().map(|rolling| rolling.since)).unwrap_or_else(now);
        // A load that waited for another environment's requests took none of the time it has.
        let since = since.max(self.machine.load_waited.get().unwrap_or(0));
        if matches!(error, EdgeError::Unreachable(_)) && left(since, ROUTE_WITHIN).is_some() {
            return Ok(Next::After(ROUTE_PAUSE));
        }
        let message = "The addresses of this environment could not be routed.";
        let outcome = outcome(OutcomeCode::RoutingUnavailable, message, Some(error.why().to_owned()));
        run.give_up();
        // What serves is routed as before, if at all.
        if let Err(error) = self.routes(environment, run).await {
            tracing::warn!(environment = self.id, why = error.why(), "its routes are not in force");
        }
        self.fail(run, outcome).await
    }

    /// Ends what is to be gone: a version given up at once, and one replaced once it is drained.
    async fn leave(&self, run: &mut Run) -> Result<Option<Next>, Stopped> {
        let mut soonest: Option<Duration> = None;
        let leaving: Vec<InstanceRun> = run.instances.clone();
        for instance in leaving {
            let wanted = {
                let mut running = [&run.serving, &run.rolling].into_iter().flatten();
                running.any(|version| version.deployment.id == instance.deployment_id)
            };
            let Some(since) = instance.draining.or((!wanted && !instance.leaves).then_some(0)) else { continue };
            let drain = run.version(&instance.deployment_id).map_or(0, |of| of.deployment.timeouts.drain_seconds);
            match left(since, Duration::from_secs(drain)) {
                Some(left) => soonest = Some(soonest.map_or(left, |soonest| soonest.min(left))),
                None => {
                    self.faults("instance.leaving").await;
                    self.end_recorded(run, &instance.id).await?;
                    return Ok(Some(Next::Now));
                }
            }
        }
        self.drained.set(soonest);
        Ok(None)
    }

    async fn fail(&self, run: &mut Run, outcome: Outcome) -> Result<Next, Stopped> {
        tracing::warn!(
            environment = self.id,
            code = outcome.code,
            detail = outcome.detail.as_deref().unwrap_or_default(),
            "a deployment failed"
        );
        self.faults("deployment.failing").await;
        run.give_up();
        self.machine.admission.borrow_mut().settle(&self.id);
        if let Some(last) = &mut run.last {
            last.status = DeploymentProgress::Failed;
            last.finished_at = Some(instant(now()));
            last.outcome = Some(outcome);
        }
        self.keep(run).await?;
        Ok(Next::Now)
    }

    // ---- a rollout

    async fn roll(
        &self,
        environment: &PresentEnvironment,
        run: &mut Run,
        seen: &BTreeMap<String, Seen>,
    ) -> Result<Next, Failure> {
        let Some(rolling) = run.rolling.clone() else { return Ok(Next::Now) };
        let deployment = &rolling.deployment;
        let wanted = run.replicas(&rolling, environment);
        if run.last.as_ref().is_some_and(|last| last.status == DeploymentProgress::Applying) {
            self.admit(run, &rolling, wanted)?;
            self.materials(environment, run, deployment, rolling.since).await?;
            let desktop = self.desktop_of(deployment).await?;
            if let (Some(_), Some(why)) = (&desktop, self.machine.no_desktop()) {
                let message = "This app opens windows, and the place it would run shows none.";
                return Err(failed(OutcomeCode::DesktopHostUnavailable, message, why));
            }
            run.note_desktop(&deployment.id, desktop);
            if let Some(last) = &mut run.last {
                last.status = DeploymentProgress::Progressing;
            }
            self.keep(run).await?;
            self.faults("deployment.applied").await;
            return Ok(Next::Now);
        }
        let mine: Vec<InstanceRun> =
            run.instances.iter().filter(|of| of.deployment_id == deployment.id).cloned().collect();
        // What mounts a volume still being received starts once its final round is verified, and its time to be
        // healthy counts from then.
        if mine.is_empty() && self.machine.waits_for_copy(deployment).await.map_err(Stopped)? {
            return Ok(Next::After(RECONCILE));
        }
        for instance in &mine {
            let state = seen.get(&instance.id).map(|seen| &seen.state);
            if let Some(SeenState::Ended(end)) = state {
                let said = self.last_said(&instance.id, &deployment.id).await;
                return Err(Failure::Final(ended_early(end, said)));
            }
            if instance.ready_at.is_some() && state.is_some() {
                continue;
            }
            return self.become_healthy(run, deployment, instance, state, seen).await;
        }
        let mine = u32::try_from(mine.len()).unwrap_or(u32::MAX);
        let others: Vec<InstanceRun> =
            run.instances.iter().filter(|of| of.deployment_id != deployment.id).cloned().collect();
        if mine >= wanted {
            run.switch(now());
            if let Some(last) = &mut run.last {
                last.status = DeploymentProgress::Healthy;
                last.finished_at = Some(instant(now()));
            }
            self.machine.admission.borrow_mut().settle(&self.id);
            self.faults("deployment.switching").await;
            self.keep(run).await?;
            self.faults("deployment.switched").await;
            return Ok(Next::Now);
        }
        if mine == 0 && !run.alone(&rolling) {
            // The one that writes alone is ended first by its own step.
            let plan = self.plan(run, deployment, seen, None).await?;
            if !plan.leaving.is_empty() {
                return self.hand_over(run, plan.leaving).await;
            }
        }
        if run.alone(&rolling) {
            // The one before lets go of its directories, or a desktop app of its windows, first; its address is the
            // next one's.
            if let Some(other) = others.first() {
                // Its requests are held from now on, and it is not stopped under a load.
                if run.unanswered_since.is_none() {
                    run.unanswered_since = Some(now());
                    self.keep(run).await?;
                }
                self.machine.edge.between_loads().await;
                self.faults("alone.stopping").await;
                self.end_recorded(run, &other.id).await?;
                self.faults("alone.stopped").await;
                return Ok(Next::Now);
            }
        } else {
            let serving = others.iter().filter(|other| !other.leaves);
            let serving_now = u32::try_from(serving.clone().count()).unwrap_or(u32::MAX);
            if mine > 0 && serving_now.saturating_add(mine) > wanted {
                if let Some(other) = serving.max_by_key(|other| other.slot) {
                    if let Some(other) = run.instance(&other.id) {
                        other.leaves = true;
                    }
                    self.keep(run).await?;
                    return Ok(Next::Now);
                }
            }
            let all = u32::try_from(run.instances.len()).unwrap_or(u32::MAX);
            if all > wanted {
                // One more than wanted is all there is room for.
                return Ok(Next::After(Duration::from_secs(1)));
            }
            let room = self.machine.room();
            let memory = deployment.resources.memory_mib;
            if all == wanted && !self.machine.admission.borrow_mut().surge(&self.id, memory, room) {
                return Ok(Next::After(Duration::from_secs(1)));
            }
        }
        self.add(run, &rolling).await?;
        Ok(Next::Now)
    }

    /// The end of what an instance wrote, without its deployment's secrets; nothing where those are not
    /// known. The instance goes with the rollout, and its output with it.
    async fn last_said(&self, id: &str, deployment_id: &str) -> Option<String> {
        let redactor = self.machine.redactor_of(&self.id, deployment_id).await?;
        let range = OutputRange { tail: Some(LAST_LINES), ..OutputRange::default() };
        let mut lines = VecDeque::new();
        let read = async {
            let mut output = self.machine.instances.output(id, &range).await.ok()?;
            while let Some(line) = output.recv().await {
                let RawOutput::Line { bytes, .. } = line else { continue };
                let line = redactor.redact(&String::from_utf8_lossy(&bytes));
                lines.push_back(line.chars().take(LAST_CHARACTERS).collect::<String>());
            }
            Some(())
        };
        timeout(LAST_WITHIN, read).await.ok()??;
        while lines.iter().map(|line| line.chars().count() + 1).sum::<usize>() > LAST_CHARACTERS {
            lines.pop_front();
        }
        let said = Vec::from(lines).join("\n").trim().to_owned();
        (!said.is_empty()).then_some(said)
    }

    /// Waits for one instance to be healthy, and starts it where it is not.
    async fn become_healthy(
        &self,
        run: &mut Run,
        deployment: &Deployment,
        instance: &InstanceRun,
        state: Option<&SeenState>,
        seen: &BTreeMap<String, Seen>,
    ) -> Result<Next, Failure> {
        if state != Some(&SeenState::Running) {
            return self.start(run, deployment, &instance.id, state, seen).await;
        }
        self.watch(run, deployment, instance, true);
        if self.machine.health.healthy(&instance.id) {
            if let Some(instance) = run.instance(&instance.id) {
                instance.ready_at = Some(now());
            }
            self.keep(run).await?;
            self.watch(run, deployment, instance, false);
            self.faults("instance.healthy").await;
            return Ok(Next::Now);
        }
        let start = Duration::from_secs(deployment.timeouts.start_seconds);
        let Some(left) = left(instance.started_at.unwrap_or(0), start) else {
            let answered = self.machine.health.answered(&instance.id);
            let detail = match answered {
                None => "it did not answer for its health",
                Some(answered) if !answered.ready => "GET /readyz did not answer 200",
                Some(_) => "its main port accepts no connections; a server that listens on loopback alone is one",
            };
            let message = format!("The app was not healthy within {} seconds.", start.as_secs());
            return Err(failed(OutcomeCode::RolloutTimeout, &message, detail));
        };
        Ok(Next::After(left))
    }

    /// Makes and starts an instance that is not there, or is not running. The user it is made as is in the
    /// record before it exists, so a kill repeats the choice.
    async fn start(
        &self,
        run: &mut Run,
        deployment: &Deployment,
        id: &str,
        state: Option<&SeenState>,
        seen: &BTreeMap<String, Seen>,
    ) -> Result<Next, Failure> {
        let not_started = |error: EngineError| match error {
            EngineError::Unavailable(why) => Failure::Stopped(Stopped(why)),
            EngineError::Refused(why) => {
                failed(OutcomeCode::InstanceStartFailed, "An instance of the app could not be started.", why)
            }
        };
        let again = matches!(state, Some(SeenState::Ended(_)));
        let mut state = state;
        if self.machine.host && self.ports(run, deployment, id).await? && state.is_some() {
            // Made with ports another program holds now: it is made anew with the ones it has.
            self.machine.instances.remove(id).await.map_err(not_started)?;
            state = None;
        }
        if state.is_none() {
            self.machine.close_addresses().await.map_err(not_started)?;
            let recorded = run.instances.iter().find(|instance| instance.id == id).cloned();
            let user = match recorded.as_ref().and_then(|instance| instance.user) {
                Some(user) => user,
                None => {
                    let plan = self.plan(run, deployment, seen, recorded.as_ref()).await?;
                    if !plan.leaving.is_empty() {
                        return self.hand_over(run, plan.leaving).await;
                    }
                    if let Some(instance) = run.instance(id) {
                        instance.user = Some(plan.user);
                    }
                    run.reowning = plan.reown;
                    self.keep(run).await?;
                    plan.user
                }
            };
            self.faults("instance.user").await;
            self.give_volumes(run, user).await?;
            let spec = self.spec(run, deployment, id, user).await?;
            self.machine.instances.create(&spec).await.map_err(not_started)?;
            self.faults("instance.made").await;
        }
        if let Some(instance) = run.instance(id) {
            instance.run += u64::from(again);
            instance.started_at = Some(now());
            instance.restart_at = None;
            instance.user = None;
        }
        self.keep(run).await?;
        self.faults("instance.starting").await;
        self.machine.instances.start(id).await.map_err(not_started)?;
        self.faults("instance.started").await;
        Ok(Next::Now)
    }

    /// One more instance of a version, in the record before it is anywhere else.
    async fn add(&self, run: &mut Run, version: &Version) -> Result<(), Failure> {
        let deployment = &version.deployment;
        let slot = if run.alone(version) { Some(0) } else { run.free_slot(self.slots(run)) };
        let Some(slot) = slot else {
            let message = "There are no addresses for that many instances.";
            return Err(Failure::Final(outcome(OutcomeCode::CapacityExceeded, message, None)));
        };
        let id = random_hex::<6>().map_err(|refusal| Stopped(refusal.message))?;
        run.instances.push(InstanceRun {
            id,
            deployment_id: deployment.id.clone(),
            slot,
            run: 0,
            started_at: None,
            ready_at: None,
            last_exit: None,
            leaves: false,
            draining: None,
            ends: 0,
            restart_at: None,
            user: None,
        });
        self.keep(run).await?;
        self.faults("instance.recorded").await;
        Ok(())
    }

    fn watch(&self, run: &Run, deployment: &Deployment, instance: &InstanceRun, starting: bool) {
        if let Some(asked) = run.asked(deployment, instance.slot) {
            self.machine.health.watch(&instance.id, asked, starting, &self.wake);
        }
    }

    /// The loopback ports of an instance about to start, each looked at first: kept where nothing else listens,
    /// another for each that a program of somebody else's holds, kept in the record before it is used; whether
    /// any moved from what the instance was made with.
    async fn ports(&self, run: &mut Run, deployment: &Deployment, id: &str) -> Result<bool, Failure> {
        let Some(slot) = run.instances.iter().find(|instance| instance.id == id).map(|instance| instance.slot) else {
            return Err(Failure::Interrupted);
        };
        let key = ports_key(&deployment.id, slot);
        let had = run.ports.get(&key).cloned().unwrap_or_default();
        let shows = |port: &str| run.version(&deployment.id).is_some_and(|version| run.shows(version, port));
        let named = deployment.ports.iter().filter(|port| !shows(&port.name));
        let mut names: Vec<String> = named.map(|port| port.name.clone()).collect();
        names.push(String::new());
        let mut before = had.ports.clone();
        if had.health != 0 {
            before.insert(String::new(), had.health);
        }
        let holder = self.holder(&key);
        let start = super::ports::start();
        let kept = self.machine.ports.borrow_mut().keep(&holder, &before, &names, start, super::ports::free);
        let Some(mut kept) = kept else {
            let message = "The target has no port left for another instance.";
            return Err(failed(OutcomeCode::CapacityExceeded, message, "every loopback port it gives is held"));
        };
        let health = kept.remove("").unwrap_or_default();
        let now = super::run::InstancePorts { health, ports: kept };
        if now == had {
            return Ok(false);
        }
        let moved = had.health != 0;
        run.ports.insert(key, now);
        self.keep(run).await?;
        self.faults("ports.given").await;
        Ok(moved)
    }

    // ---- what a version is made of

    fn claim(&self, run: &Run, version: &Version, instances: u32) -> Claim {
        Claim {
            overhead_mib: self.machine.instances.workload_overhead_mib(),
            memory_mib: version.deployment.resources.memory_mib,
            cpu_millicores: version.deployment.resources.cpu_millicores,
            instances,
            surges: !run.alone(version),
        }
    }

    /// Room for all of a version's instances, or none of it.
    fn admit(&self, run: &mut Run, version: &Version, wanted: u32) -> Result<(), Failure> {
        let (room, mut claim) = (self.machine.room(), self.claim(run, version, wanted));
        if let Some(serving) = run.serving.as_ref().filter(|_| !run.alone(version)) {
            // Both are there for a while.
            claim.memory_mib = claim.memory_mib.max(serving.deployment.resources.memory_mib);
        }
        let fitting = self.machine.admission.borrow().fitting(&self.id, claim, room);
        if fitting < wanted {
            return Err(Failure::Final(no_room(&claim)));
        }
        run.admitted = wanted;
        self.machine.admission.borrow_mut().claim(&self.id, claim);
        Ok(())
    }

    /// Has everything a version is made of: its runtime, its closure, its volumes and its network.
    async fn materials(
        &self,
        environment: &PresentEnvironment,
        run: &mut Run,
        deployment: &Deployment,
        since: i64,
    ) -> Result<(), Failure> {
        let _fetching = self.machine.fetches();
        let session = self.machine.session()?;
        let image = deployment.runtime.artifacts.iter().any(|artifact| matches!(artifact, RuntimeArtifact::Image(_)));
        let platform = self.machine.found.borrow().platform.clone();
        if deployment.platform.os != platform.os || deployment.platform.arch != platform.arch {
            let detail = format!("the version is for {}/{}", deployment.platform.os, deployment.platform.arch);
            return Err(failed(OutcomeCode::AgentUnsupported, "The target does not run this version.", detail));
        }
        if !image && self.machine.instances.runtime_name(&deployment.runtime).is_none() {
            let detail = "its runtime is had in no form this target runs";
            return Err(failed(OutcomeCode::AgentUnsupported, "The target does not run this version.", detail));
        }
        let runtime = async {
            let loaded = self.machine.instances.load_runtime(&session, &deployment.runtime).await;
            self.tried(since, loaded.map(drop))
        };
        self.unless_other(runtime).await?;
        self.faults("runtime.loaded").await;
        let closure = async {
            let fetched = self.machine.held_closure(&session, &deployment.closure).await;
            self.tried(since, fetched.map(drop))
        };
        self.unless_other(closure).await?;
        self.faults("closure.fetched").await;
        self.volumes(deployment).await?;
        let of_engine = |error: EngineError| match error {
            EngineError::Unavailable(why) if left(since, FETCH_WITHIN).is_some() => Failure::Stopped(Stopped(why)),
            error => failed(OutcomeCode::ApplyFailed, PUT_IN_PLACE, error.why()),
        };
        if self.machine.host {
            // Its instances listen on loopback ports of their own: it has no range and no network.
            return Ok(());
        }
        let subnet = self.machine.subnet(&self.id).await.map_err(of_engine)?;
        if run.subnet != Some(subnet) {
            // Nothing that is there has an address in the new range.
            if run.subnet.is_some() {
                let ids: Vec<_> = run.instances.iter().map(|instance| instance.id.clone()).collect();
                for id in ids {
                    self.end_recorded(run, &id).await?;
                }
            }
            run.subnet = Some(subnet);
            self.keep(run).await?;
            // Nothing leads into the range that is given up, before it is.
            let routed = self.routes(environment, run).await;
            routed.map_err(|error| Failure::Stopped(Stopped(error.why().to_owned())))?;
            let led = self.lead(environment, run, &BTreeMap::new()).await;
            led.map_err(|why| Failure::Stopped(Stopped(why)))?;
        }
        self.faults("subnet.recorded").await;
        let network = self.machine.instances.ensure_network(&names(environment), subnet).await;
        network.map_err(of_engine)?;
        self.faults("network.made").await;
        // What passes within its network is told from what passes between networks before anything is in it.
        self.machine.close_addresses().await.map_err(of_engine)?;
        Ok(())
    }

    async fn volumes(&self, deployment: &Deployment) -> Result<(), Failure> {
        let holdings = self.machine.holdings()?;
        let message = "The storage of this environment's volumes is not available.";
        for mount in &deployment.mounts {
            match holdings.volume(&mount.volume_id).await? {
                Some(DesiredVolume::Present(_)) => {}
                // Named by an answer still to come: what mounts it waits.
                None => {
                    let why = format!("{} is not held yet", mount.volume_id);
                    return Err(Failure::Stopped(Stopped(why)));
                }
                Some(DesiredVolume::Absent(_)) => {
                    let detail = format!("{} is not a volume of this target", mount.volume_id);
                    return Err(failed(OutcomeCode::StorageUnavailable, message, detail));
                }
            }
            let owner = self.machine.volume_owner(&mount.volume_id).await.map_err(|error| match error {
                EngineError::Unavailable(why) => Failure::Stopped(Stopped(why)),
                EngineError::Refused(why) => failed(OutcomeCode::StorageUnavailable, message, why),
            })?;
            let made = self.machine.volumes.ensure(&mount.volume_id, owner).await;
            made.map_err(|error| failed(OutcomeCode::StorageUnavailable, message, error.to_string()))?;
        }
        Ok(())
    }

    /// What its contract says of a desktop app: none for one that opens no windows, or whose contract is not kept.
    async fn desktop_of(&self, deployment: &Deployment) -> Result<Option<Desktop>, Failure> {
        let holdings = self.machine.holdings()?;
        let Some(id) = contract_id(&deployment.closure.digest) else { return Ok(None) };
        let contract = read_document::<ApplicationContract>(holdings.ledger(), Kind::Contract, &id).await?;
        Ok(contract.and_then(|contract| desktop(&contract.needs)))
    }

    /// Where its desktop app keeps the desktop host's own files across its instances: gone with the environment.
    fn desktop_directory(&self) -> std::path::PathBuf {
        self.machine.state.join("desktop").join(&self.id)
    }

    /// The uid of the environment, which an instance runs as where nothing else mounts what it mounts.
    async fn environment_user(&self) -> Result<u32, Failure> {
        let owner = self.machine.owner(Workload::Environment, &self.id).await;
        owner.map_err(|error| match error {
            EngineError::Unavailable(why) => Failure::Stopped(Stopped(why)),
            EngineError::Refused(why) => {
                failed(OutcomeCode::CapacityExceeded, "The target has no user left for another application.", why)
            }
        })
    }

    /// The one rule for the user an instance is made as, by facts and never by a uid. Of each volume it
    /// mounts: where nothing else mounts it, it is given to the environment's user first and the instance runs
    /// as that user; where another instance of the same version mounts it, the instance runs as the volume's
    /// owner; where only another version's does, the volume is the environment's already or those instances
    /// leave first (a handover), except that an instance made before is never a handover. Volumes that call for
    /// different users are a handover of every instance mounting them, never a guess.
    async fn plan(
        &self,
        run: &Run,
        deployment: &Deployment,
        seen: &BTreeMap<String, Seen>,
        instance: Option<&InstanceRun>,
    ) -> Result<Plan, Failure> {
        let message = "The storage of this environment's volumes is not available.";
        let unavailable = |error: String| failed(OutcomeCode::StorageUnavailable, message, error);
        let environment = self.environment_user().await?;
        let (own, made_before) = (instance.map(|instance| instance.id.as_str()), instance.is_some_and(|of| of.started_at.is_some()));
        let mut volumes: Vec<&str> = deployment.mounts.iter().map(|mount| mount.volume_id.as_str()).collect();
        volumes.sort_unstable();
        volumes.dedup();
        let (mut wants, mut reown, mut leaving, mut mounting) = (Vec::new(), Vec::new(), Vec::new(), Vec::new());
        for volume in volumes {
            let current = self.machine.volumes.owner(volume).await.map_err(|error| unavailable(error.to_string()))?;
            let owned = self.machine.volumes.owned_by(volume, environment).await;
            let owned = owned.map_err(|error| unavailable(error.to_string()))?;
            let (mut siblings, mut others) = (false, Vec::new());
            for other in seen.keys().filter(|other| Some(other.as_str()) != own) {
                let recorded = run.instances.iter().find(|of| of.id == *other);
                let version = recorded.and_then(|of| run.version(&of.deployment_id));
                let mounts = version.is_none_or(|version| version.deployment.mounts.iter().any(|mount| mount.volume_id == volume));
                if !mounts {
                    continue;
                }
                mounting.push(other.clone());
                match recorded.is_some_and(|of| of.deployment_id == deployment.id) {
                    true => siblings = true,
                    false => others.push(other.clone()),
                }
            }
            wants.push(if siblings {
                current
            } else if others.is_empty() {
                if !owned {
                    reown.push(volume.to_owned());
                }
                environment
            } else if owned || made_before {
                current
            } else {
                leaving.extend(others);
                environment
            });
        }
        wants.dedup();
        if wants.len() > 1 && leaving.is_empty() {
            leaving = mounting;
        }
        Ok(Plan { user: wants.first().copied().unwrap_or(environment), reown, leaving })
    }

    /// Instances that mount what another's user is to have leave, and end by themselves once drained: no
    /// overlap, and requests wait at the edge meanwhile.
    async fn hand_over(&self, run: &mut Run, ids: Vec<String>) -> Result<Next, Failure> {
        let mut begun = false;
        for id in &ids {
            if let Some(instance) = run.instance(id).filter(|instance| !instance.leaves) {
                instance.leaves = true;
                begun = true;
            }
        }
        if !begun {
            return Ok(Next::Idle);
        }
        self.keep(run).await?;
        self.faults("handover.begun").await;
        Ok(Next::Now)
    }

    /// Gives what the record says is being given to `user`, whole, while nothing mounts it.
    async fn give_volumes(&self, run: &mut Run, user: u32) -> Result<(), Failure> {
        if run.reowning.is_empty() {
            return Ok(());
        }
        let message = "The storage of this environment's volumes is not available.";
        self.faults("volumes.reowning").await;
        for id in run.reowning.clone() {
            let given = self.machine.volumes.reown(&id, user).await;
            given.map_err(|error| failed(OutcomeCode::StorageUnavailable, message, error.to_string()))?;
        }
        self.faults("volumes.reowned").await;
        run.reowning.clear();
        self.keep(run).await?;
        Ok(())
    }

    /// What could not be had: for good, or until it has been tried long enough.
    fn tried(&self, since: i64, had: Result<(), MaterialError>) -> Result<(), Failure> {
        match had {
            Ok(()) => Ok(()),
            Err(MaterialError::Unavailable(why)) if left(since, FETCH_WITHIN).is_some() => {
                Err(Failure::Stopped(Stopped(why)))
            }
            Err(MaterialError::Unsupported(why)) => {
                Err(failed(OutcomeCode::AgentUnsupported, "The target does not run this version.", why))
            }
            Err(error) => Err(failed(OutcomeCode::ApplyFailed, PUT_IN_PLACE, error.why())),
        }
    }

    /// Goes no further with something another thing is asked for in place of.
    async fn unless_other<T>(&self, work: impl std::future::Future<Output = Result<T, Failure>>) -> Result<T, Failure> {
        tokio::select! {
            done = work => done,
            () = self.other.notified() => Err(Failure::Interrupted),
        }
    }

    /// An instance, with the values of its variables opened.
    async fn spec(&self, run: &Run, deployment: &Deployment, id: &str, user: u32) -> Result<InstanceSpec, Failure> {
        let machine = &self.machine;
        let session = machine.session()?;
        let holdings = machine.holdings()?;
        let Some(DesiredEnvironment::Present(environment)) = holdings.environment(&self.id).await? else {
            return Err(Failure::Interrupted);
        };
        let refused = |detail: &str| failed(OutcomeCode::ApplyFailed, PUT_IN_PLACE, detail);
        let host = machine.host;
        let instance = run.instances.iter().find(|instance| instance.id == id);
        // On loopback an instance is told apart by its ports alone.
        let ports = instance.and_then(|instance| run.ports.get(&ports_key(&deployment.id, instance.slot)));
        let address = match host {
            true => ports.map(|_| LOOPBACK),
            false => instance.and_then(|instance| run.subnet?.slot(instance.slot)),
        };
        let address = address.ok_or_else(|| refused("an instance has no address"))?;
        let inputs = match &deployment.inputs {
            None => None,
            Some(sealed) => {
                let sealed_for = SealedFor {
                    target_id: &session.target_id,
                    environment_id: &self.id,
                    deployment_id: &deployment.id,
                };
                let opened = session.keys.open_inputs(&sealed_for, sealed);
                Some(opened.map_err(|error| refused(&format!("its values cannot be opened: {error}")))?)
            }
        };
        let version = run.version(&deployment.id);
        let shows = |port: &str| version.is_some_and(|version| run.shows(version, port));
        let mut variables = BTreeMap::new();
        for variable in &deployment.environment {
            if matches!(&variable.source, VariableSource::Port(of) if shows(&of.port)) {
                // The desktop host supplies it itself.
                continue;
            }
            let value = match &variable.source {
                VariableSource::Value(of) => Some(of.value.clone()),
                VariableSource::Port(of) => match ports {
                    Some(ports) => ports.ports.get(&of.port).map(|port| port.to_string()),
                    None => super::run::port_of(deployment, &of.port).map(|port| port.to_string()),
                },
                VariableSource::Sealed => inputs
                    .as_ref()
                    .and_then(|inputs| inputs.values.get(&variable.name))
                    .map(|input| input.value.to_string()),
            };
            let value = value.ok_or_else(|| refused(&format!("{} has no value", variable.name)))?;
            if value.contains('\0') {
                return Err(refused(&format!("the value of {} holds a NUL", variable.name)));
            }
            variables.insert(variable.name.clone(), value);
        }
        let values = &deployment.host_values;
        let listen = match ports {
            Some(ports) => SocketAddr::from((LOOPBACK, ports.health)).to_string(),
            None => super::run::pod_health_listen(&deployment.runtime, health_port(&deployment.ports)),
        };
        let closure = machine.closures.path(&deployment.closure.digest).map_err(|error| refused(error.why()))?;
        let state = self.state(deployment, id, user).await?;
        // An instance on the machine's own files is given their paths; one in a root of its own, where they are.
        let (closure_root, state_root) = match host {
            true => (closure.display().to_string(), state.display().to_string()),
            false => (CLOSURE_ROOT.to_owned(), STATE_ROOT.to_owned()),
        };
        variables.insert("TELO_CACHE_DIR".to_owned(), format!("{closure_root}/cache"));
        variables.insert("TELO_HOST_STATE_DIR".to_owned(), state_root.clone());
        variables.insert("TELO_HOST_HEALTH_LISTEN".to_owned(), listen);
        let templates = [
            ("TELO_HOST_PUBLIC_URL_TEMPLATE", &values.public_url_template),
            ("TELO_HOST_PUBLIC_URL_SECONDARY_TEMPLATE", &values.public_url_secondary_template),
        ];
        for (name, value) in templates {
            if let Some(value) = value {
                variables.insert(name.to_owned(), value.clone());
            }
        }
        let runtime = machine.instances.runtime_name(&deployment.runtime);
        let mut mounts = Vec::new();
        if host && version.is_some_and(|version| run.desktop(version).is_some()) {
            // Its desktop host's lock, port, window state and seed are its own, never the installed app's.
            let desktop = self.desktop_directory();
            let made = desktop.clone();
            blocking(move || private_directory(&made)).await?;
            variables.insert("TELO_HOST_DESKTOP_STATE_DIR".to_owned(), desktop.display().to_string());
        }
        if host {
            // No link reaches a volume: each is its need's own directory, by the variable the needs report names.
            let contract = match contract_id(&deployment.closure.digest) {
                Some(of) => read_document::<ApplicationContract>(holdings.ledger(), Kind::Contract, &of).await?,
                None => None,
            };
            for mount in &deployment.mounts {
                let named = contract.as_ref().and_then(|contract| need_variable(&contract.needs, &mount.at));
                let name = named.ok_or_else(|| refused(&format!("the needs report names no variable for {}", mount.at)))?;
                variables.insert(name, machine.volumes.path(&mount.volume_id).display().to_string());
            }
        } else {
            mounts.push(Mount { from: closure, at: CLOSURE_ROOT.to_owned(), writable: false });
            mounts.push(Mount { from: state, at: STATE_ROOT.to_owned(), writable: true });
            for mount in &deployment.mounts {
                let at = format!("{STATE_ROOT}/{}", mount.at);
                mounts.push(Mount { from: machine.volumes.path(&mount.volume_id), at, writable: true });
            }
        }
        let entry = match deployment.entry.starts_with("oci://") {
            true => deployment.entry.clone(),
            false => format!("{closure_root}/{}", deployment.entry),
        };
        Ok(InstanceSpec {
            id: id.to_owned(),
            deployment_id: deployment.id.clone(),
            names: names(&environment),
            runtime: runtime.ok_or_else(|| refused("its runtime is had in no form this target runs"))?,
            arguments: vec!["run".to_owned(), "--no-input".to_owned(), entry],
            environment: variables.into_iter().collect(),
            mounts,
            user,
            address,
            memory_mib: deployment.resources.memory_mib,
            cpu_millicores: deployment.resources.cpu_millicores,
            stop_seconds: deployment.timeouts.stop_seconds,
        })
    }

    /// An instance's state directory, new and its user's, with a directory for each volume below it. What is
    /// in it and in no volume goes with the instance.
    async fn state(&self, deployment: &Deployment, id: &str, user: u32) -> Result<std::path::PathBuf, Failure> {
        let directory = self.machine.state.join("instances").join(id);
        let state = directory.join("state");
        let below: Vec<_> = deployment.mounts.iter().map(|mount| state.join(&mount.at)).collect();
        let made = state.clone();
        blocking(move || {
            remove_tree(&directory)?;
            private_directory(&made)?;
            below.iter().try_for_each(|path| private_directory(path))?;
            give(&made, user)
        })
        .await?;
        Ok(state)
    }

    // ---- what serves

    async fn serve(
        &self,
        environment: &PresentEnvironment,
        run: &mut Run,
        seen: &BTreeMap<String, Seen>,
        version: &Version,
    ) -> Result<Next, Stopped> {
        let deployment = &version.deployment;
        let wanted = run.replicas(version, environment);
        let claim = self.claim(run, version, wanted);
        let fitting = self.machine.admission.borrow().fitting(&self.id, claim, self.machine.room());
        // Nobody who runs is ended for there being less room than there was.
        let admitted = if wanted <= run.admitted { wanted } else { fitting.max(run.admitted) };
        if admitted != run.admitted {
            run.admitted = admitted;
            self.keep(run).await?;
        }
        self.machine.admission.borrow_mut().claim(&self.id, Claim { instances: admitted, ..claim });
        self.machine.admission.borrow_mut().settle(&self.id);
        let live = |run: &Run| -> Vec<InstanceRun> {
            let of = run.instances.iter().filter(|of| of.deployment_id == deployment.id && !of.leaves);
            of.cloned().collect()
        };
        let count = u32::try_from(live(run).len()).unwrap_or(u32::MAX);
        if count > admitted {
            let last = live(run).into_iter().max_by_key(|instance| instance.slot);
            if let Some(instance) = last.and_then(|last| run.instance(&last.id)) {
                instance.leaves = true;
            }
            self.keep(run).await?;
            return Ok(Next::Now);
        }
        if count < admitted {
            // One that was to go is taken back first, unless one waits to be made behind a handover.
            let waiting = live(run).iter().any(|of| !seen.contains_key(&of.id));
            let back = run.instances.iter_mut().find(|of| !waiting && of.deployment_id == deployment.id && of.leaves);
            if let Some(instance) = back {
                (instance.leaves, instance.draining) = (false, None);
                self.keep(run).await?;
                return Ok(Next::Now);
            }
            let alone_still = run.alone(version) && !run.instances.is_empty();
            if !alone_still && self.add(run, version).await.is_ok() {
                return Ok(Next::Now);
            }
        }
        let mut soonest: Option<Duration> = None;
        for instance in live(run) {
            let state = seen.get(&instance.id).map(|seen| &seen.state);
            match state {
                Some(SeenState::Running) => {
                    // Again, where it ended meanwhile.
                    let starting = instance.ready_at.is_none() || instance.started_at > instance.ready_at;
                    self.watch(run, deployment, &instance, starting);
                    if starting && self.machine.health.healthy(&instance.id) {
                        if let Some(instance) = run.instance(&instance.id) {
                            instance.ready_at = Some(now());
                        }
                        self.keep(run).await?;
                        self.watch(run, deployment, &instance, false);
                        return Ok(Next::Now);
                    }
                    continue;
                }
                Some(SeenState::Ended(end)) if self.closed(run, version, end) => {
                    // Its user closed it: nothing of this deployment starts again.
                    run.finished = Some(deployment.id.clone());
                    self.keep(run).await?;
                    self.faults("desktop.finished").await;
                    return Ok(Next::Now);
                }
                Some(SeenState::Ended(_)) => {
                    let at = instance.restart_at.unwrap_or(0);
                    if let Some(pause) = u64::try_from(at.saturating_sub(now())).ok().filter(|left| *left > 0) {
                        let pause = Duration::from_millis(pause);
                        soonest = Some(soonest.map_or(pause, |soonest: Duration| soonest.min(pause)));
                        continue;
                    }
                }
                Some(SeenState::Made) | None => {}
            }
            let again = async {
                if state.is_none() {
                    self.materials(environment, run, deployment, now()).await?;
                }
                // Gone with the range it had, it is made anew with the next step.
                if run.instance(&instance.id).is_none() {
                    return Ok(Next::Now);
                }
                self.start(run, deployment, &instance.id, state, seen).await
            };
            match again.await {
                Ok(next) => return Ok(next),
                Err(Failure::Interrupted) => return Ok(Next::Now),
                Err(Failure::Stopped(stopped)) => return Err(stopped),
                Err(Failure::Final(outcome)) => {
                    return Err(Stopped(outcome.detail.unwrap_or(outcome.message)));
                }
            }
        }
        Ok(soonest.map_or(Next::Idle, Next::After))
    }

    /// Whether an instance of a desktop app ended by itself with status 0 (its user closed its last window), where
    /// the control plane reads `finished`: otherwise it is started again as any other.
    fn closed(&self, run: &Run, version: &Version, end: &End) -> bool {
        run.desktop(version).is_some() && end.reason == ExitReason::Finished && self.machine.desktop_spoken.get()
    }

    // ---- what is shown

    fn show(&self, environment: &PresentEnvironment, run: &Run, seen: &BTreeMap<String, Seen>) {
        let health = &self.machine.health;
        let instances: Vec<Instance> = run
            .instances
            .iter()
            .map(|instance| {
                let answered = health.answered(&instance.id);
                let state = match (seen.get(&instance.id).map(|seen| &seen.state), instance.leaves) {
                    (None | Some(SeenState::Made), _) => InstanceState::Creating,
                    (Some(SeenState::Ended(_)), _) => InstanceState::Exited,
                    (Some(SeenState::Running), true) => InstanceState::Draining,
                    (Some(SeenState::Running), false) if run.version(&instance.deployment_id).is_none() => {
                        InstanceState::Stopping
                    }
                    (Some(SeenState::Running), false) if instance.ready_at.is_none() => InstanceState::Starting,
                    (Some(SeenState::Running), false) => match &answered {
                        Some(answered) if !answered.well() => InstanceState::Unready,
                        // Started again after it was healthy.
                        None if instance.started_at > instance.ready_at => InstanceState::Starting,
                        _ => InstanceState::Ready,
                    },
                };
                Instance {
                    label: instance.id.clone(),
                    deployment_id: instance.deployment_id.clone(),
                    state,
                    run: instance.run,
                    started_at: instance.started_at.map(instant),
                    ready_at: instance.ready_at.map(instant),
                    health: answered.map(|answered| InstanceHealth {
                        checked_at: answered.at,
                        ready: answered.ready,
                        accepting: answered.accepting,
                    }),
                    last_exit: instance.last_exit.clone(),
                }
            })
            .collect();
        let serving = run.serving.as_ref();
        let finished = serving.is_some_and(|version| run.finished.as_ref() == Some(&version.deployment.id));
        // What its user closed runs nothing, and is said so until another deployment opens it.
        let instances = if finished { Vec::new() } else { instances };
        let of_serving = |instance: &&Instance| {
            instance.state == InstanceState::Ready
                && serving.is_some_and(|version| version.deployment.id == instance.deployment_id)
        };
        let ready = instances.iter().filter(of_serving).count() as u64;
        let wanted = match serving {
            Some(version) if !environment.suspended && !finished => u64::from(run.replicas(version, environment)),
            _ => 0,
        };
        let scaled = serving.filter(|_| !environment.suspended && !finished && run.rolling.is_none());
        let scaling = scaled.and_then(|version| {
            if run.alone(version) && environment.replicas > 1 {
                let message = match run.desktop(version) {
                    Some(_) => "A desktop app opens its windows once, so this runs one instance.",
                    None => "A directory only one instance may write to keeps this to one instance.",
                };
                return Some(outcome(OutcomeCode::StorageSingleWriter, message, None));
            }
            let claim = self.claim(run, version, run.replicas(version, environment));
            (u64::from(run.admitted) < wanted).then(|| no_room(&claim))
        });
        let routes = environment.routes.iter().map(|route| {
            let window = run.window_port(&route.port);
            ObservedRoute {
                need: route.need.clone(),
                port: route.port.clone(),
                at: route.at.clone(),
                r#use: route.r#use.clone(),
                routing: if window { RoutingState::Refused } else { RoutingState::Pending },
                tls: TlsState::Unknown,
                certificate: None,
                message: window.then(|| WINDOW_PORT_UNROUTED.to_owned()),
                checked_at: None,
            }
        });
        let state = match (finished, environment.suspended) {
            (true, _) => EnvironmentState::Finished,
            (false, true) => EnvironmentState::Suspended,
            (false, false) => EnvironmentState::Running,
        };
        let view = EnvironmentView {
            state,
            deployment: run.last.clone(),
            serving: serving.map(|version| Serving {
                deployment_id: version.deployment.id.clone(),
                closure_digest: version.deployment.closure.digest.clone(),
                since: instant(version.since),
            }),
            health: match (serving, wanted, ready) {
                (None, ..) | (_, 0, _) => EnvironmentHealth::Unknown,
                (Some(_), wanted, ready) if ready >= wanted => EnvironmentHealth::Healthy,
                (Some(_), ..) if instances.iter().any(|one| one.state != InstanceState::Exited) => {
                    EnvironmentHealth::Degraded
                }
                _ => EnvironmentHealth::Missing,
            },
            replicas: ObservedReplicas { wanted, ready },
            scaling,
            instances,
            routes: routes.collect(),
        };
        if self.view.replace(view.clone()) != view {
            self.machine.changed();
            // What a version no longer needs may go.
            if run.rolling.is_none() && run.leaving.is_empty() {
                self.machine.versions.notify_one();
            }
        }
    }
}

/// The variable a durable directory mounted at `at` (`needs/<need path>`, or `apps/<application path>/` before it
/// for a child application) is read from, as the contract's needs report names it.
fn need_variable(report: &serde_json::Map<String, serde_json::Value>, at: &str) -> Option<String> {
    let (mut report, mut rest) = (report, at);
    loop {
        if let Some(path) = rest.strip_prefix("needs/") {
            let needs = report.get("needs")?.as_array()?;
            let need = needs.iter().find(|need| need.get("path").and_then(|of| of.as_str()) == Some(path))?;
            return need.pointer("/fields/path/env")?.as_str().map(str::to_owned);
        }
        let (application, below) = rest.strip_prefix("apps/")?.split_once('/')?;
        let applications = report.get("applications")?.as_array()?;
        let of = |child: &&serde_json::Value| child.get("path").and_then(|path| path.as_str()) == Some(application);
        report = applications.iter().find(of)?.as_object()?;
        rest = below;
    }
}

fn names(environment: &PresentEnvironment) -> Names {
    Names {
        environment_id: environment.environment_id.clone(),
        project: environment.names.project.clone(),
        stage: environment.names.stage.clone(),
        app: environment.names.app.clone(),
        label: environment.names.label.clone(),
    }
}

fn no_room(claim: &Claim) -> Outcome {
    let detail = format!(
        "{} instances of {} MiB and {} millicores, with room for one more while a version is replaced",
        claim.instances, claim.memory_mib, claim.cpu_millicores
    );
    outcome(OutcomeCode::CapacityExceeded, "There is no room for this where the environment runs.", Some(detail))
}

/// Why an instance that ended before it was healthy did.
fn ended_early(end: &End, said: Option<String>) -> Outcome {
    let message = match (end.reason.clone(), end.code) {
        (ExitReason::Finished, _) => {
            "The app finished by itself before it was healthy; a deployed app keeps running.".to_owned()
        }
        (ExitReason::OutOfMemory, _) => "The app's instances run out of the memory they are given.".to_owned(),
        (_, Some(code)) => format!("The app's instances keep exiting (exit code {code})."),
        _ => "The app's instances keep exiting.".to_owned(),
    };
    let signal = end.signal.as_ref().map(|signal| format!("ended by {signal}"));
    outcome(OutcomeCode::RolloutFailed, message, said.or(signal))
}

fn exit_of(end: &End) -> InstanceExit {
    InstanceExit { at: instant(end.at), code: end.code, signal: end.signal.clone(), reason: end.reason.clone() }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::need_variable;

    #[test]
    fn a_durable_directory_is_supplied_by_the_variable_the_needs_report_names_for_its_path() {
        let report = json!({
            "needs": [{ "path": "uploads", "fields": { "path": { "env": "TELO_NEED_UPLOADS__PATH" } } }],
            "applications": [{
                "path": "Admin.web",
                "needs": [{ "path": "data", "fields": { "path": { "env": "WEB_DATA" } } }],
                "applications": [{ "path": "seq.cache", "needs": [{ "path": "x", "fields": { "path": { "env": "X" } } }] }],
            }],
        });
        let report = report.as_object().unwrap();
        assert_eq!(need_variable(report, "needs/uploads").as_deref(), Some("TELO_NEED_UPLOADS__PATH"));
        assert_eq!(need_variable(report, "apps/Admin.web/needs/data").as_deref(), Some("WEB_DATA"));
        assert_eq!(need_variable(report, "apps/Admin.web/apps/seq.cache/needs/x").as_deref(), Some("X"));
        assert_eq!(need_variable(report, "needs/other"), None);
        assert_eq!(need_variable(report, "apps/web/needs/data"), None);
    }
}
