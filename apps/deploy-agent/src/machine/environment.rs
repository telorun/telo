//! One environment of a machine, made true a step at a time. A step is decided from the ledger and from what
//! is there, and what it decides is in the ledger before it is done, so a kill anywhere is the same step
//! again. No Node twin.

use std::cell::{Cell, RefCell};
use std::collections::{BTreeMap, VecDeque};
use std::net::SocketAddr;
use std::rc::Rc;
use std::time::Duration;

use telo_deploy_agent_protocol::{
    Deployment, DeploymentProgress, DesiredEnvironment, DesiredVolume, EnvironmentHealth, EnvironmentState, ExitReason,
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
use super::run::{alone, asked, fingerprint, health_port, released, replicas, InstanceRun, Run, Version};
use super::tree::give;
use super::{Machine, INSTANCE_USER};
use crate::bounds::{
    FETCH_WITHIN, FIRST_RESTART, LAST_CHARACTERS, LAST_LINES, LAST_WITHIN, LONGEST_RESTART, RECONCILE,
    RESTARTS_FORGOTTEN, ROUTE_PAUSE, ROUTE_WITHIN,
};
use crate::control_plane::Backoff;
use crate::driver::{outcome, EnvironmentView};
use crate::files::{blocking, private_directory, remove_tree};
use crate::instants::{instant, left, now};
use crate::ledger::{read_document, write_document, Kind, LedgerError};
use crate::random::random_hex;

/// Where a closure is read, whatever runs it.
pub const CLOSURE_ROOT: &str = "/telo";
/// Where an instance has its state directory.
const STATE_ROOT: &str = "/state";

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
        run.reached(since, |port, endpoint| self.machine.filtering.led_since(&self.id, port, endpoint))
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
        self.keep(run).await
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
        self.machine.allocator.borrow_mut().release(&self.id);
        self.machine.admission.borrow_mut().release(&self.id);
        if purge {
            self.machine.purge(&self.id).await?;
        }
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
        if self.choose(environment, run) | run.name_ports(environment) {
            self.keep(run).await?;
        }
        if environment.suspended {
            return self.suspend(environment, run).await;
        }
        if run.rolling.is_some() && run.subnet.is_none() {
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
                    self.tend(environment, run, seen, true).await
                }
            };
        }
        if let (true, Some(why)) = (rolling, self.machine.refused(&run.routes(environment))) {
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
        let service = run.service(environment, up);
        if !self.machine.filtering.leads(&self.id, service.as_ref()) {
            self.faults("service.switching").await;
            self.machine.filtering.lead(&self.id, service).await?;
            self.faults("service.switched").await;
        }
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
            Some(serving) => self.serve(environment, run, seen, &serving.deployment).await,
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
        let routes = run.routes(environment);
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
        let wanted = replicas(environment, deployment);
        if run.last.as_ref().is_some_and(|last| last.status == DeploymentProgress::Applying) {
            self.admit(run, deployment, wanted)?;
            self.materials(environment, run, deployment, rolling.since).await?;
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
            return self.become_healthy(run, deployment, instance, state).await;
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
        if alone(deployment) {
            // The one before lets go of its directories first; its address is the next one's.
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
        self.add(run, deployment).await?;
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
    ) -> Result<Next, Failure> {
        if state != Some(&SeenState::Running) {
            return self.start(run, deployment, &instance.id, state).await;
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

    /// Makes and starts an instance that is not there, or is not running.
    async fn start(
        &self,
        run: &mut Run,
        deployment: &Deployment,
        id: &str,
        state: Option<&SeenState>,
    ) -> Result<Next, Failure> {
        let not_started = |error: EngineError| match error {
            EngineError::Unavailable(why) => Failure::Stopped(Stopped(why)),
            EngineError::Refused(why) => {
                failed(OutcomeCode::InstanceStartFailed, "An instance of the app could not be started.", why)
            }
        };
        if state.is_none() {
            self.machine.close_addresses().await.map_err(not_started)?;
            let spec = self.spec(run, deployment, id).await?;
            self.machine.instances.create(&spec).await.map_err(not_started)?;
            self.faults("instance.made").await;
        }
        let again = matches!(state, Some(SeenState::Ended(_)));
        if let Some(instance) = run.instance(id) {
            instance.run += u64::from(again);
            instance.started_at = Some(now());
            instance.restart_at = None;
        }
        self.keep(run).await?;
        self.faults("instance.starting").await;
        self.machine.instances.start(id).await.map_err(not_started)?;
        self.faults("instance.started").await;
        Ok(Next::Now)
    }

    /// One more instance of a version, in the record before it is anywhere else.
    async fn add(&self, run: &mut Run, deployment: &Deployment) -> Result<(), Failure> {
        let slot = if alone(deployment) { Some(0) } else { run.free_slot() };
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
        });
        self.keep(run).await?;
        self.faults("instance.recorded").await;
        Ok(())
    }

    fn watch(&self, run: &Run, deployment: &Deployment, instance: &InstanceRun, starting: bool) {
        if let Some(address) = run.subnet.and_then(|subnet| subnet.slot(instance.slot)) {
            self.machine.health.watch(&instance.id, asked(deployment, address), starting, &self.wake);
        }
    }

    // ---- what a version is made of

    fn claim(&self, deployment: &Deployment, instances: u32) -> Claim {
        Claim {
            memory_mib: deployment.resources.memory_mib,
            cpu_millicores: deployment.resources.cpu_millicores,
            instances,
            surges: !alone(deployment),
        }
    }

    /// Room for all of a version's instances, or none of it.
    fn admit(&self, run: &mut Run, deployment: &Deployment, wanted: u32) -> Result<(), Failure> {
        let (room, mut claim) = (self.machine.room(), self.claim(deployment, wanted));
        if let Some(serving) = run.serving.as_ref().filter(|_| !alone(deployment)) {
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
            let made = self.machine.volumes.ensure(&mount.volume_id).await;
            made.map_err(|error| failed(OutcomeCode::StorageUnavailable, message, error.to_string()))?;
        }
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
    async fn spec(&self, run: &Run, deployment: &Deployment, id: &str) -> Result<InstanceSpec, Failure> {
        let machine = &self.machine;
        let session = machine.session()?;
        let holdings = machine.holdings()?;
        let Some(DesiredEnvironment::Present(environment)) = holdings.environment(&self.id).await? else {
            return Err(Failure::Interrupted);
        };
        let refused = |detail: &str| failed(OutcomeCode::ApplyFailed, PUT_IN_PLACE, detail);
        let instance = run.instances.iter().find(|instance| instance.id == id);
        let address = instance.and_then(|instance| run.subnet?.slot(instance.slot));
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
        let mut variables = BTreeMap::new();
        for variable in &deployment.environment {
            let value = match &variable.source {
                VariableSource::Value(of) => Some(of.value.clone()),
                VariableSource::Port(of) => super::run::port_of(deployment, &of.port).map(|port| port.to_string()),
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
        let host = &deployment.host_values;
        let listen = SocketAddr::from(([0, 0, 0, 0], health_port(&deployment.ports)));
        variables.insert("TELO_CACHE_DIR".to_owned(), format!("{CLOSURE_ROOT}/cache"));
        variables.insert("TELO_HOST_STATE_DIR".to_owned(), STATE_ROOT.to_owned());
        variables.insert("TELO_HOST_HEALTH_LISTEN".to_owned(), listen.to_string());
        let templates = [
            ("TELO_HOST_PUBLIC_URL_TEMPLATE", &host.public_url_template),
            ("TELO_HOST_PUBLIC_URL_SECONDARY_TEMPLATE", &host.public_url_secondary_template),
        ];
        for (name, value) in templates {
            if let Some(value) = value {
                variables.insert(name.to_owned(), value.clone());
            }
        }
        let runtime = machine.instances.runtime_name(&deployment.runtime);
        let closure = machine.closures.path(&deployment.closure.digest).map_err(|error| refused(error.why()))?;
        let mut mounts = vec![Mount { from: closure, at: CLOSURE_ROOT.to_owned(), writable: false }];
        mounts.push(Mount { from: self.state(deployment, id).await?, at: STATE_ROOT.to_owned(), writable: true });
        for mount in &deployment.mounts {
            let at = format!("{STATE_ROOT}/{}", mount.at);
            mounts.push(Mount { from: machine.volumes.path(&mount.volume_id), at, writable: true });
        }
        let entry = match deployment.entry.starts_with("oci://") {
            true => deployment.entry.clone(),
            false => format!("{CLOSURE_ROOT}/{}", deployment.entry),
        };
        Ok(InstanceSpec {
            id: id.to_owned(),
            deployment_id: deployment.id.clone(),
            names: names(&environment),
            runtime: runtime.ok_or_else(|| refused("its runtime is had in no form this target runs"))?,
            arguments: vec!["run".to_owned(), "--no-input".to_owned(), entry],
            environment: variables.into_iter().collect(),
            mounts,
            address,
            memory_mib: deployment.resources.memory_mib,
            cpu_millicores: deployment.resources.cpu_millicores,
            stop_seconds: deployment.timeouts.stop_seconds,
        })
    }

    /// An instance's state directory, new and its user's, with a directory for each volume below it. What is
    /// in it and in no volume goes with the instance.
    async fn state(&self, deployment: &Deployment, id: &str) -> Result<std::path::PathBuf, Failure> {
        let directory = self.machine.state.join("instances").join(id);
        let state = directory.join("state");
        let below: Vec<_> = deployment.mounts.iter().map(|mount| state.join(&mount.at)).collect();
        let made = state.clone();
        blocking(move || {
            remove_tree(&directory)?;
            private_directory(&made)?;
            below.iter().try_for_each(|path| private_directory(path))?;
            give(&made, INSTANCE_USER)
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
        deployment: &Deployment,
    ) -> Result<Next, Stopped> {
        let wanted = replicas(environment, deployment);
        let claim = self.claim(deployment, wanted);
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
            // One that was to go is taken back first.
            let back = run.instances.iter_mut().find(|of| of.deployment_id == deployment.id && of.leaves);
            if let Some(instance) = back {
                (instance.leaves, instance.draining) = (false, None);
                self.keep(run).await?;
                return Ok(Next::Now);
            }
            let alone_still = alone(deployment) && !run.instances.is_empty();
            if !alone_still && self.add(run, deployment).await.is_ok() {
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
                self.start(run, deployment, &instance.id, state).await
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
        let of_serving = |instance: &&Instance| {
            instance.state == InstanceState::Ready
                && serving.is_some_and(|version| version.deployment.id == instance.deployment_id)
        };
        let ready = instances.iter().filter(of_serving).count() as u64;
        let wanted = match serving {
            Some(version) if !environment.suspended => u64::from(replicas(environment, &version.deployment)),
            _ => 0,
        };
        let scaling = serving.filter(|_| !environment.suspended && run.rolling.is_none()).and_then(|version| {
            let deployment = &version.deployment;
            if alone(deployment) && environment.replicas > 1 {
                let message = "A directory only one instance may write to keeps this to one instance.";
                return Some(outcome(OutcomeCode::StorageSingleWriter, message, None));
            }
            let claim = self.claim(deployment, replicas(environment, deployment));
            (u64::from(run.admitted) < wanted).then(|| no_room(&claim))
        });
        let routes = environment.routes.iter().map(|route| ObservedRoute {
            need: route.need.clone(),
            port: route.port.clone(),
            at: route.at.clone(),
            r#use: route.r#use.clone(),
            routing: RoutingState::Pending,
            tls: TlsState::Unknown,
            certificate: None,
            message: None,
            checked_at: None,
        });
        let state = if environment.suspended { EnvironmentState::Suspended } else { EnvironmentState::Running };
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
