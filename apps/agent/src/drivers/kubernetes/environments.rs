//! One environment in the cluster, as a task of its own, level-triggered: each step decides from the ledger and
//! from what the watches show, writes what it decided to the environment's record, then applies the objects of
//! the version that is to run, so a kill anywhere is the same step again. The cluster does the rollout itself (a
//! Deployment that surges one pod and never has fewer ready than asked); a step reads how it went from the
//! workload's status and its pods. A version's `closure` init container runs the agent image pinned in the record
//! when the version first rolled out. No Node twin.

use std::cell::{Cell, RefCell};
use std::collections::BTreeMap;
use std::net::SocketAddr;
use std::rc::Rc;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use telo_agent_protocol::bounds::INSTANCES;
use telo_agent_protocol::{
    CertificatePolicy, Deployment, DeploymentProgress, DesiredEnvironment, EnvironmentHealth, EnvironmentState,
    DesiredVolume, Instance, InstanceState, ObservedDeployment, ObservedReplicas, ObservedRoute, Outcome,
    PresentEnvironment, PresentVolume, RouteAddress, RouteUse, RoutingState, SealedFor, Serving, TlsState,
    VariableSource, VolumeAccess,
};
use telorun_deploy_protocol::OutcomeCode;
use tokio::sync::Notify;
use tokio::time::{sleep, Instant};

use super::api::Resource;
use super::driver::VolumeStanding;
use super::closure_store::{closure_init_container, token_secret};
use super::driver::{Gate, Kubernetes};
use super::objects::{
    claim_name, copies, copy_policies, environment_objects, namespace as namespace_object, scope_of_label, values_secret, volume_claims,
    volumes_init_container, ClaimMount, EnvironmentWorkload, Rendered, VolumeClaim, APP, CLAIM_OFFERING, STATE_ROOT,
};
use super::pods::{container, deployment_of, instance_of, unschedulable, Pods};
use super::routing::{health, object_routing, verdict, CertificateSource, Protocol, RoutedPort};
use super::stored_closures::Supply;
use crate::bounds::{FETCH_WITHIN, HEALTHY_FOR, ROUTE_PROGRAMMED_WITHIN};
use crate::control_plane::Backoff;
use crate::driver::{outcome, EnvironmentView};
use crate::instants::{instant, now, this_instant};
use crate::ledger::{read_document, write_document, Kind};
use crate::machine::admission::Claim;
use crate::machine::environment::CLOSURE_ROOT;
use crate::machine::run::{health_port, pod_health_listen, port_of, Version};

const PUT_IN_PLACE: &str = "The version could not be put in place.";
/// What a container's waiting says where it will never start as it is.
const NEVER_STARTS: [&str; 4] = ["InvalidImageName", "CreateContainerConfigError", "CreateContainerError", "ErrImageNeverPull"];

/// What the driver did of an environment, as the ledger keeps it. `serving`, `rolling`, `last`, `leaving` and
/// `admitted` mean what a machine's record means by them, so `telo-agent status` reads either.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ClusterRun {
    pub serving: Option<Version>,
    pub rolling: Option<Version>,
    pub last: Option<ObservedDeployment>,
    /// Versions of which pods are still there.
    pub leaving: Vec<Version>,
    /// How many instances there is room for.
    pub admitted: u32,
    /// The image of each version's `closure` init container, by deployment id: the agent's own when the version
    /// first rolled out, so an agent of another release changes no pod.
    pub closure_images: BTreeMap<String, String>,
    /// The label its namespace and objects are named after, for life.
    pub label: Option<String>,
}

impl ClusterRun {
    pub fn version(&self, deployment_id: &str) -> Option<&Version> {
        let running = [&self.serving, &self.rolling].into_iter().flatten();
        running.chain(&self.leaving).find(|version| version.deployment.id == deployment_id)
    }

    fn give_up(&mut self) {
        self.leaving.extend(self.rolling.take());
    }

    fn switch(&mut self, at: i64) {
        self.leaving.extend(self.serving.take());
        self.serving = self.rolling.take().map(|version| Version { since: at, ..version });
    }
}

/// Why a volume cannot be had here, as its item asks for it.
pub fn volume_refusal(volume: &PresentVolume) -> Option<Outcome> {
    if let Some(offering) = volume.offering.as_deref().filter(|offering| *offering != CLAIM_OFFERING) {
        let detail = format!("it asks for the storage offering {offering}, and this cluster offers {CLAIM_OFFERING} alone");
        return Some(outcome(OutcomeCode::StorageUnavailable, "The volume's storage is not offered on this cluster.", Some(detail)));
    }
    None
}

/// Whether a deployment's instances write alone: one at a time, a replacement included.
fn alone(deployment: &Deployment) -> bool {
    deployment.mounts.iter().any(|mount| mount.access == VolumeAccess::SingleWriter)
}

enum Next {
    /// Again at once.
    Now,
    /// Once woken: by the ledger, the watches, the network check or a reconcile.
    Idle,
    After(Duration),
    Gone,
}

enum Failure {
    /// Tried again.
    Stopped(String),
    /// The rollout ends with it.
    Final(Outcome),
}

impl From<String> for Failure {
    fn from(why: String) -> Self {
        Self::Stopped(why)
    }
}

fn failed(code: OutcomeCode, message: &str, detail: impl Into<String>) -> Failure {
    Failure::Final(outcome(code, message, Some(detail.into())))
}

/// How a route is made: the object its host is routed by, the cluster's proxy where a forward holds the host, or why
/// none routes it.
#[derive(Debug, Clone, PartialEq)]
enum RouteSlot {
    Unmade,
    Object { resource: Resource, name: String },
    Forwarded,
    Refused(String),
}

/// How a version's rollout stands.
enum Progress {
    Pending,
    Healthy,
    Failed(Outcome),
}

pub struct ClusterEnvironment {
    id: String,
    driver: Rc<Kubernetes>,
    wake: Rc<Notify>,
    asked: Cell<u64>,
    view: RefCell<Option<EnvironmentView>>,
    pods: RefCell<Option<Rc<Pods>>>,
    /// Each route of the item's, by its index, with its host.
    routes: RefCell<Vec<(String, RouteSlot)>>,
    /// When each host's route was first wanted, which its layer has `ROUTE_PROGRAMMED_WITHIN` to take.
    routed_since: RefCell<BTreeMap<String, Instant>>,
}

impl ClusterEnvironment {
    pub fn new(id: &str, driver: Rc<Kubernetes>) -> Rc<Self> {
        Rc::new(Self {
            id: id.to_owned(),
            driver,
            wake: Rc::default(),
            asked: Cell::new(0),
            view: RefCell::default(),
            pods: RefCell::default(),
            routes: RefCell::default(),
            routed_since: RefCell::default(),
        })
    }

    /// What is asked of it is another.
    pub fn asked(&self) {
        self.asked.set(self.asked.get() + 1);
        self.wake.notify_one();
    }

    pub fn woken(&self) {
        self.wake.notify_one();
    }

    pub fn view(&self) -> Option<EnvironmentView> {
        self.view.borrow().clone()
    }

    /// The addresses of its routes whose own route object the routing layer programmed.
    pub fn own_routed(&self) -> Vec<RouteAddress> {
        let Some(namespace) = self.driver.namespace_of(&self.id) else { return Vec::new() };
        let layer = &self.driver.layer;
        let slots = self.routes.borrow();
        slots
            .iter()
            .filter_map(|(host, slot)| {
                let RouteSlot::Object { resource, name } = slot else { return None };
                let shown = self.driver.applier.shown(resource, Some(&namespace), name)?;
                let programmed = verdict(layer, &serde_json::json!({ "status": shown.status })) == super::routing::Verdict::Programmed;
                programmed.then(|| RouteAddress::Host(telo_agent_protocol::HostAddress { host: host.clone() }))
            })
            .collect()
    }

    /// Its pods, once they are watched.
    pub fn pods(&self) -> Vec<Value> {
        self.pods.borrow().as_ref().map(|pods| pods.all()).unwrap_or_default()
    }

    /// Makes it true, for as long as there is something of it.
    pub async fn run(self: Rc<Self>) {
        let mut backoff = Backoff::default();
        loop {
            let asked = self.asked.get();
            let pause = match self.step().await {
                Ok(Next::Gone) if asked == self.asked.get() => {
                    self.driver.gone(&self.id);
                    return;
                }
                Ok(Next::Now | Next::Gone) => {
                    backoff.reset();
                    tokio::task::yield_now().await;
                    continue;
                }
                Ok(Next::After(pause)) => {
                    backoff.reset();
                    Some(pause)
                }
                Ok(Next::Idle) => {
                    backoff.reset();
                    None
                }
                Err(why) => {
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

    async fn step(&self) -> Result<Next, String> {
        let holdings = self.driver.holdings()?;
        let unread = |error: crate::ledger::LedgerError| error.to_string();
        let Some(item) = holdings.environment(&self.id).await.map_err(unread)? else { return Ok(Next::Gone) };
        let run: Option<ClusterRun> = read_document(holdings.ledger(), Kind::Run, &self.id).await.map_err(unread)?;
        let mut run = run.unwrap_or_default();
        let before = run.clone();
        let present = match item {
            DesiredEnvironment::Absent(absent) => return self.absent(&run, absent.purge).await,
            DesiredEnvironment::Present(present) => present,
        };
        let next = self.present(&present, &mut run).await;
        if run != before {
            write_document(holdings.ledger(), Kind::Run, &self.id, &run).await.map_err(unread)?;
        }
        self.show(&present, &run);
        next
    }

    async fn keep(&self, run: &ClusterRun) -> Result<(), String> {
        let holdings = self.driver.holdings()?;
        write_document(holdings.ledger(), Kind::Run, &self.id, run).await.map_err(|error| error.to_string())
    }

    // ---- gone

    /// Gone: with `purge` its volumes too, now; otherwise each stays until its own item is absent.
    async fn absent(&self, run: &ClusterRun, purge: bool) -> Result<Next, String> {
        let holdings = self.driver.holdings()?;
        if purge {
            for volume in self.volumes().await? {
                holdings.forget_volume(&volume.volume_id).await.map_err(|error| error.to_string())?;
            }
        }
        let named = holdings.environments.get(&self.id).and_then(|head| head.names).map(|names| names.label);
        let label = run.label.clone().or(named);
        let kept = match &label {
            Some(label) => self.rest(label).await?,
            None => false,
        };
        self.driver.admission.borrow_mut().release(&self.id);
        self.pods.borrow_mut().take();
        *self.view.borrow_mut() = None;
        if kept {
            // Its volumes outlive it: the label their namespace is named after is kept with them.
            let left = ClusterRun { label, ..ClusterRun::default() };
            if *run != left {
                self.keep(&left).await?;
            }
            return Ok(Next::Idle);
        }
        holdings.ledger().remove(Kind::Run, &self.id).await.map_err(|error| error.to_string())?;
        Ok(Next::Gone)
    }

    /// The volumes of the environment whose items are present, each told to the driver as it stands.
    async fn volumes(&self) -> Result<Vec<PresentVolume>, String> {
        let holdings = self.driver.holdings()?;
        let mut volumes = Vec::new();
        for (id, head) in holdings.volumes.all() {
            if !head.present {
                continue;
            }
            let read = holdings.volume(&id).await.map_err(|error| error.to_string())?;
            if let Some(DesiredVolume::Present(volume)) = read.filter(|_| head.present) {
                if volume.environment_id == self.id {
                    volumes.push(volume);
                }
            }
        }
        Ok(volumes)
    }

    /// Tells the driver where each volume's claim is and why one cannot be had, and has each copy tended.
    fn stand(&self, label: &str, volumes: &[PresentVolume]) {
        let namespace = self.driver.settings.app_namespace(label);
        let standings = volumes.iter().map(|volume| {
            (volume.volume_id.clone(), VolumeStanding { namespace: namespace.clone(), refused: volume_refusal(volume) })
        });
        self.driver.stand(&self.id, standings.collect());
        self.driver.tend_copies(volumes);
    }

    /// Nothing of it runs: everything of it goes but its namespace and the claims of its volumes, which outlive
    /// every version, with what a copy's Job of them needs (the agent image's pull secrets, its policies). Whether
    /// anything is kept.
    async fn rest(&self, label: &str) -> Result<bool, String> {
        let volumes = self.volumes().await?;
        let claims: Vec<VolumeClaim> = volumes.iter().filter(|volume| claimable(volume)).map(claim_of).collect();
        self.routes.borrow_mut().clear();
        if claims.is_empty() {
            self.stand(label, &volumes);
            let forgotten = self.driver.applier.forget(&scope_of_label(label)).await;
            forgotten.map_err(|error| format!("its objects are not removed: {}", error.why()))?;
            return Ok(false);
        }
        let driver = &self.driver;
        let namespace = driver.settings.app_namespace(label);
        let owner = driver.another_installs(&namespace).await;
        if let Some(why) = owner.map_err(|error| format!("{namespace} cannot be read: {}", error.why()))? {
            let taken = outcome(OutcomeCode::StorageUnavailable, "The volume's namespace is not this agent's.", Some(why.clone()));
            let standings = volumes.iter().map(|volume| {
                let refused = volume_refusal(volume).unwrap_or_else(|| taken.clone());
                (volume.volume_id.clone(), VolumeStanding { namespace: namespace.clone(), refused: Some(refused) })
            });
            driver.stand(&self.id, standings.collect());
            return Err(why);
        }
        self.stand(label, &volumes);
        let mut objects = vec![(Resource::namespaces(), namespace_object(&driver.settings, &namespace, &driver.machine, "environment", Some(&self.id)))];
        objects.extend(volume_claims(&driver.settings, &namespace, &claims));
        objects.extend(copies(&namespace, &driver.copied_into_applications()));
        objects.extend(copy_policies(&namespace, &driver.agent_place()));
        let wanted = driver.applier.want(&scope_of_label(label), &driver.application_kinds(), objects).await;
        wanted.map_err(|error| format!("its volumes' claims are not applied: {}", error.why()))?;
        Ok(true)
    }

    // ---- there

    async fn present(&self, environment: &PresentEnvironment, run: &mut ClusterRun) -> Result<Next, String> {
        let label = run.label.get_or_insert_with(|| environment.names.label.clone()).clone();
        self.choose(environment, run);
        self.leave(run);
        if environment.suspended {
            return self.suspend(run, &label).await;
        }
        if run.rolling.is_some() {
            return match self.roll(environment, run).await {
                Ok(next) => Ok(next),
                Err(Failure::Stopped(why)) => Err(why),
                Err(Failure::Final(outcome)) => Ok(self.fail(run, outcome)),
            };
        }
        self.serve(environment, run, &label).await
    }

    /// Watches the pods of its namespace, once that is set up: made, then the agent's binding, then its watches.
    fn watch_pods(&self, namespace: &str) {
        let mut pods = self.pods.borrow_mut();
        if pods.as_ref().is_some_and(|pods| pods.namespace() == namespace) {
            return;
        }
        let driver = &self.driver;
        let (watches, bindings) = (&driver.watches, Rc::clone(&driver.bindings));
        *pods = Some(Pods::watch(Rc::clone(&driver.cluster), watches, bindings, namespace, &driver.machine, Rc::clone(&self.wake)));
    }

    /// Which version is wanted, as a machine decides it.
    fn choose(&self, environment: &PresentEnvironment, run: &mut ClusterRun) {
        let Some(wanted) = &environment.deployment else { return };
        let is = |version: &Option<Version>| version.as_ref().is_some_and(|version| version.deployment.id == wanted.id);
        if is(&run.serving) {
            if run.rolling.is_some() {
                run.give_up();
                // What was given up for what serves is over with it.
                run.last = run.last.take().filter(|last| last.finished_at.is_some());
            }
            if let Some(serving) = run.serving.as_mut().filter(|serving| serving.deployment != *wanted) {
                // Sealed anew, to another key.
                serving.deployment = wanted.clone();
            }
            return;
        }
        if is(&run.rolling) {
            if let Some(rolling) = run.rolling.as_mut().filter(|rolling| rolling.deployment != *wanted) {
                rolling.deployment = wanted.clone();
            }
            return;
        }
        let over = run.last.as_ref().is_some_and(|last| last.deployment_id == wanted.id && last.finished_at.is_some());
        if over || environment.suspended {
            return;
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
    }

    /// Versions none of whose pods is there any more are done with, and so is the image pinned for them.
    fn leave(&self, run: &mut ClusterRun) {
        let Some(pods) = self.pods.borrow().clone().filter(|pods| pods.synced()) else { return };
        let all = pods.all();
        run.leaving.retain(|version| all.iter().any(|pod| deployment_of(pod) == Some(version.deployment.id.as_str())));
        let running = [&run.serving, &run.rolling].into_iter().flatten().chain(&run.leaving);
        let ids: Vec<String> = running.map(|version| version.deployment.id.clone()).collect();
        run.closure_images.retain(|id, _| ids.contains(id));
    }

    fn fail(&self, run: &mut ClusterRun, outcome: Outcome) -> Next {
        tracing::warn!(
            environment = self.id,
            code = outcome.code,
            detail = outcome.detail.as_deref().unwrap_or_default(),
            "a deployment failed"
        );
        run.give_up();
        self.driver.admission.borrow_mut().settle(&self.id);
        if let Some(last) = &mut run.last {
            last.status = DeploymentProgress::Failed;
            last.finished_at = Some(this_instant());
            last.outcome = Some(outcome);
        }
        Next::Now
    }

    async fn suspend(&self, run: &mut ClusterRun, label: &str) -> Result<Next, String> {
        if run.rolling.is_some() {
            run.give_up();
            run.last = run.last.take().filter(|last| last.finished_at.is_some());
        }
        run.admitted = 0;
        self.driver.admission.borrow_mut().release(&self.id);
        // Nothing runs, and everything is kept.
        match run.serving.clone() {
            Some(serving) => self.want(run, &serving, 0, None).await.map_err(|failure| match failure {
                Failure::Stopped(why) => why,
                Failure::Final(outcome) => outcome.detail.unwrap_or(outcome.message),
            })?,
            None => drop(self.rest(label).await?),
        }
        Ok(Next::Idle)
    }

    async fn serve(&self, environment: &PresentEnvironment, run: &mut ClusterRun, label: &str) -> Result<Next, String> {
        let Some(serving) = run.serving.clone() else {
            // What a first rollout that failed left goes.
            self.rest(label).await?;
            return Ok(Next::Idle);
        };
        let wanted = self.replicas(environment, &serving.deployment);
        let claim = self.claim(&serving.deployment, None, wanted);
        // Nobody who runs is ended for there being less room than there was.
        let admitted = match self.driver.room() {
            _ if wanted <= run.admitted => wanted,
            Some(room) => self.driver.admission.borrow().fitting(&self.id, claim, room).max(run.admitted),
            None => run.admitted,
        };
        run.admitted = admitted;
        self.driver.admission.borrow_mut().claim(&self.id, Claim { instances: admitted, ..claim });
        match self.want(run, &serving, admitted, None).await {
            Ok(()) => Ok(Next::Idle),
            Err(Failure::Stopped(why)) => Err(why),
            Err(Failure::Final(outcome)) => {
                tracing::error!(environment = self.id, code = outcome.code, detail = outcome.detail, "what serves cannot be applied as it is");
                Ok(Next::Idle)
            }
        }
    }

    fn replicas(&self, environment: &PresentEnvironment, deployment: &Deployment) -> u32 {
        if alone(deployment) { 1 } else { environment.replicas }
    }

    fn claim(&self, deployment: &Deployment, beside: Option<&Deployment>, instances: u32) -> Claim {
        let surges = !alone(deployment);
        let beside = beside.filter(|_| surges).map_or(0, |beside| beside.resources.memory_mib);
        Claim {
            overhead_mib: 0,
            memory_mib: deployment.resources.memory_mib.max(beside),
            cpu_millicores: deployment.resources.cpu_millicores,
            instances,
            surges,
        }
    }

    // ---- a rollout

    async fn roll(&self, environment: &PresentEnvironment, run: &mut ClusterRun) -> Result<Next, Failure> {
        let Some(rolling) = run.rolling.clone() else { return Ok(Next::Now) };
        let wanted = self.replicas(environment, &rolling.deployment);
        if run.last.as_ref().is_some_and(|last| last.status == DeploymentProgress::Applying) {
            match self.driver.gate() {
                Gate::Unknown => return Ok(Next::Idle),
                Gate::Failed(why) => {
                    let message = "Nothing is scheduled on this cluster while its network does not enforce NetworkPolicy.";
                    return Err(failed(OutcomeCode::ApplyFailed, message, why));
                }
                Gate::Passed(_) => {}
            }
            let volumes = self.volumes().await?;
            self.admissible(environment, run, &rolling, wanted, &volumes)?;
            if self.driver.waits_for_copy(&rolling.deployment).await? {
                // Its volume is still being received: what runs goes on, and the copy wakes it once it verified.
                let label = run.label.clone().unwrap_or_default();
                match run.serving.clone() {
                    Some(serving) => self.want(run, &serving, run.admitted, None).await?,
                    None => drop(self.rest(&label).await?),
                }
                return Ok(Next::Idle);
            }
            self.materials(run, &rolling).await?;
            if let Some(last) = &mut run.last {
                last.status = DeploymentProgress::Progressing;
            }
            // In the record before any pod of it is asked for.
            self.keep(run).await?;
        }
        let serving = run.serving.clone();
        self.want(run, &rolling, wanted, serving.as_ref()).await?;
        match self.progress(run, &rolling, wanted) {
            Progress::Healthy => {
                run.switch(now());
                if let Some(last) = &mut run.last {
                    last.status = DeploymentProgress::Healthy;
                    last.finished_at = Some(this_instant());
                }
                self.driver.admission.borrow_mut().settle(&self.id);
                Ok(Next::Now)
            }
            Progress::Failed(outcome) => Err(Failure::Final(outcome)),
            Progress::Pending if alone(&rolling.deployment) => {
                // A StatefulSet has no deadline of its own.
                let within = Duration::from_secs(rolling.deployment.timeouts.start_seconds) + HEALTHY_FOR;
                let since = Duration::from_millis(u64::try_from(now().saturating_sub(rolling.since)).unwrap_or(0));
                match within.checked_sub(since) {
                    Some(left) => Ok(Next::After(left)),
                    None => Err(failed(OutcomeCode::RolloutTimeout, "No instance became healthy in time.", self.telling(&rolling))),
                }
            }
            Progress::Pending => Ok(Next::Idle),
        }
    }

    /// What a version may never run as, or there is no room for.
    fn admissible(
        &self,
        environment: &PresentEnvironment,
        run: &mut ClusterRun,
        rolling: &Version,
        wanted: u32,
        volumes: &[PresentVolume],
    ) -> Result<(), Failure> {
        let deployment = &rolling.deployment;
        for mount in &deployment.mounts {
            // A mount of a volume no answer named yet waits.
            let Some(volume) = volumes.iter().find(|volume| volume.volume_id == mount.volume_id) else {
                return Err(Failure::Stopped(format!("it mounts {}, which no answer named yet", mount.volume_id)));
            };
            if let Some(refused) = volume_refusal(volume) {
                return Err(Failure::Final(refused));
            }
        }
        let architecture = self.driver.architecture();
        if deployment.platform.os != "linux" || deployment.platform.arch != architecture {
            let detail = format!(
                "the version is for {}/{}, and instances run on linux/{architecture}",
                deployment.platform.os, deployment.platform.arch
            );
            return Err(failed(OutcomeCode::AgentUnsupported, "The target does not run this version.", detail));
        }
        if self.driver.runtime_image(&deployment.runtime).is_none() {
            let detail = "its runtime is had in no form this target runs";
            return Err(failed(OutcomeCode::AgentUnsupported, "The target does not run this version.", detail));
        }
        let (_, refused) = routed_ports(environment, deployment);
        if let Some((_, why)) = refused.iter().find(|(at, _)| environment.routes[*at].r#use == RouteUse::Address) {
            let message = "The addresses of this environment could not be routed.";
            return Err(failed(OutcomeCode::RoutingUnavailable, message, why.clone()));
        }
        let room = self.driver.room().ok_or_else(|| Failure::Stopped("the cluster's nodes are not known yet".to_owned()))?;
        let serving = run.serving.as_ref().map(|serving| &serving.deployment);
        let claim = self.claim(deployment, serving, wanted);
        if self.driver.admission.borrow().fitting(&self.id, claim, room) < wanted {
            let detail = format!(
                "{} instances of {} MiB and {} millicores, with room for one more while a version is replaced",
                claim.instances, claim.memory_mib, claim.cpu_millicores
            );
            return Err(failed(OutcomeCode::CapacityExceeded, "There is no room for this where the environment runs.", detail));
        }
        run.admitted = wanted;
        self.driver.admission.borrow_mut().claim(&self.id, claim);
        Ok(())
    }

    /// Has the version's closure in the store, and its `closure` image pinned.
    async fn materials(&self, run: &mut ClusterRun, rolling: &Version) -> Result<(), Failure> {
        let driver = &self.driver;
        let (session, holdings) = (driver.session()?, driver.holdings()?);
        let had = driver.closures.ensure(&session.control_plane, holdings.ledger(), &rolling.deployment.closure).await;
        match had {
            Ok(()) => {}
            Err(Supply::Unavailable(why)) if now().saturating_sub(rolling.since) < millis(FETCH_WITHIN) => {
                return Err(Failure::Stopped(why));
            }
            Err(error) => return Err(failed(OutcomeCode::ApplyFailed, PUT_IN_PLACE, error.why())),
        }
        run.closure_images.entry(rolling.deployment.id.clone()).or_insert_with(|| driver.agent_image().to_owned());
        Ok(())
    }

    /// Applies the objects of `version` with `replicas` instances, and the values of `beside`, which still runs
    /// while it is replaced. Nothing is applied while the network check has not passed.
    async fn want(&self, run: &ClusterRun, version: &Version, replicas: u32, beside: Option<&Version>) -> Result<(), Failure> {
        if !matches!(self.driver.gate(), Gate::Passed(_)) {
            return Ok(());
        }
        let label = run.label.clone().unwrap_or_default();
        let namespace = self.driver.settings.app_namespace(&label);
        let owner = self.driver.another_installs(&namespace).await;
        let owner = owner.map_err(|error| Failure::Stopped(format!("{namespace} cannot be read: {}", error.why())))?;
        if let Some(why) = owner {
            return Err(failed(OutcomeCode::ApplyFailed, PUT_IN_PLACE, why));
        }
        let (scope, objects, slots) = self.render(run, &label, version, replicas, beside).await?;
        let wanted = self.driver.applier.want(&scope, &self.driver.application_kinds(), objects).await;
        wanted.map_err(|error| Failure::Stopped(format!("its objects are not applied: {}", error.why())))?;
        self.watch_pods(&self.driver.settings.app_namespace(&label));
        let mut since = self.routed_since.borrow_mut();
        for host in slots.iter().filter_map(|(host, slot)| matches!(slot, RouteSlot::Object { .. }).then_some(host)) {
            since.entry(host.clone()).or_insert_with(Instant::now);
        }
        *self.routes.borrow_mut() = slots;
        Ok(())
    }

    /// Everything the environment is in the cluster while `version` runs, and how each of its routes is made.
    async fn render(
        &self,
        run: &ClusterRun,
        label: &str,
        version: &Version,
        replicas: u32,
        beside: Option<&Version>,
    ) -> Result<(String, Vec<(Resource, Value)>, Vec<(String, RouteSlot)>), Failure> {
        let driver = &self.driver;
        let holdings = driver.holdings()?;
        let Some(DesiredEnvironment::Present(environment)) = holdings.environment(&self.id).await.map_err(|error| error.to_string())? else {
            return Err(Failure::Stopped("it is asked for no more".to_owned()));
        };
        let deployment = &version.deployment;
        let namespace = driver.settings.app_namespace(label);
        let refused = |detail: String| failed(OutcomeCode::ApplyFailed, PUT_IN_PLACE, detail);
        let image = driver.runtime_image(&deployment.runtime).ok_or_else(|| refused("its runtime is had in no form this target runs".to_owned()))?;
        let values = self.values(deployment).map_err(refused)?;
        let closure_image = run.closure_images.get(&deployment.id).cloned().unwrap_or_else(|| driver.agent_image().to_owned());
        let digest = &deployment.closure.digest;
        let (token_name, token) = token_secret(&namespace, digest, &driver.closures.store.token(digest));
        let volumes = self.volumes().await?;
        self.stand(label, &volumes);
        let claims: Vec<ClaimMount> = deployment
            .mounts
            .iter()
            .map(|mount| ClaimMount { claim: claim_name(&mount.volume_id), at: mount.at.clone() })
            .collect();
        let kept: Vec<VolumeClaim> = volumes.iter().filter(|volume| claimable(volume)).map(claim_of).collect();
        let mut init = vec![closure_init_container(&closure_image, driver.closures.store.read_base(), digest, &token_name)];
        init.extend(volumes_init_container(&closure_image, &claims));
        let entry = match deployment.entry.starts_with("oci://") {
            true => deployment.entry.clone(),
            false => format!("{CLOSURE_ROOT}/{}", deployment.entry),
        };
        let arguments = ["run".to_owned(), "--no-input".to_owned(), entry];
        let (routes, mut refused_at) = routed_ports(&environment, deployment);
        let withheld = driver.edge.withheld();
        let copied = driver.copied_into_applications();
        let pull = driver.settings.pull_secrets(true, true);
        let rendered = environment_objects(
            &driver.settings,
            &driver.layer,
            &driver.machine,
            &EnvironmentWorkload {
                environment_id: &self.id,
                names: &environment.names,
                deployment_id: &deployment.id,
                image: &image,
                arguments: &arguments,
                values: &values,
                ports: &deployment.ports,
                health_port: health_port(&deployment.ports),
                resources: &deployment.resources,
                timeouts: &deployment.timeouts,
                replicas,
                single_writer: alone(deployment),
                claims: &claims,
                volumes: &kept,
                init_containers: &init,
                routes: &routes,
                copied: &copied,
                pull_secrets: &pull,
                agent: &driver.agent_place(),
                withheld: &withheld,
            },
        );
        let Rendered { namespace, scope, mut objects, refused: unrouted } = rendered;
        objects.push((Resource::secrets(), token));
        if let Some(beside) = beside.filter(|beside| beside.deployment.id != deployment.id) {
            // What a pod of it reads if it starts again before it is replaced.
            let values = self.values(&beside.deployment).map_err(refused)?;
            objects.push((Resource::secrets(), values_secret(&namespace, &beside.deployment.id, &values).1));
            let digest = &beside.deployment.closure.digest;
            objects.push((Resource::secrets(), token_secret(&namespace, digest, &driver.closures.store.token(digest)).1));
        }
        for (host, why) in unrouted {
            if let Some(at) = environment.routes.iter().position(|route| host_of(route) == Some(host.as_str())) {
                refused_at.push((at, why));
            }
        }
        let slots = environment
            .routes
            .iter()
            .enumerate()
            .map(|(at, route)| {
                let host = host_of(route).unwrap_or_default().to_owned();
                let slot = match refused_at.iter().find(|(index, _)| *index == at) {
                    Some((_, why)) => RouteSlot::Refused(why.clone()),
                    None if withheld.contains(&host) => RouteSlot::Forwarded,
                    None => object_routing(&objects, &host)
                        .map_or(RouteSlot::Unmade, |(resource, name)| RouteSlot::Object { resource, name }),
                };
                (host, slot)
            })
            .collect();
        Ok((scope, objects, slots))
    }

    /// An instance's whole environment, its sealed values opened.
    fn values(&self, deployment: &Deployment) -> Result<Vec<(String, String)>, String> {
        let session = self.driver.session()?;
        let inputs = match &deployment.inputs {
            None => None,
            Some(sealed) => {
                let sealed_for =
                    SealedFor { target_id: &session.target_id, environment_id: &self.id, deployment_id: &deployment.id };
                let opened = session.keys.open_inputs(&sealed_for, sealed);
                Some(opened.map_err(|error| format!("its values cannot be opened: {error}"))?)
            }
        };
        let mut variables = BTreeMap::new();
        for variable in &deployment.environment {
            let value = match &variable.source {
                VariableSource::Value(of) => Some(of.value.clone()),
                VariableSource::Port(of) => port_of(deployment, &of.port).map(|port| port.to_string()),
                VariableSource::Sealed => inputs
                    .as_ref()
                    .and_then(|inputs| inputs.values.get(&variable.name))
                    .map(|input| input.value.to_string()),
            };
            let value = value.ok_or_else(|| format!("{} has no value", variable.name))?;
            if value.contains('\0') {
                return Err(format!("the value of {} holds a NUL", variable.name));
            }
            variables.insert(variable.name.clone(), value);
        }
        let host = &deployment.host_values;
        let listen = pod_health_listen(&deployment.runtime, health_port(&deployment.ports));
        variables.insert("TELO_CACHE_DIR".to_owned(), format!("{CLOSURE_ROOT}/cache"));
        variables.insert("TELO_HOST_STATE_DIR".to_owned(), STATE_ROOT.to_owned());
        variables.insert("TELO_HOST_HEALTH_LISTEN".to_owned(), listen);
        let templates = [
            ("TELO_HOST_PUBLIC_URL_TEMPLATE", &host.public_url_template),
            ("TELO_HOST_PUBLIC_URL_SECONDARY_TEMPLATE", &host.public_url_secondary_template),
        ];
        for (name, value) in templates {
            if let Some(value) = value {
                variables.insert(name.to_owned(), value.clone());
            }
        }
        Ok(variables.into_iter().collect())
    }

    /// How the rollout of `version` stands, by its workload's status and its pods.
    fn progress(&self, run: &ClusterRun, version: &Version, wanted: u32) -> Progress {
        let deployment = &version.deployment;
        let namespace = self.driver.settings.app_namespace(run.label.as_deref().unwrap_or_default());
        let mine: Vec<Value> =
            self.pods().into_iter().filter(|pod| deployment_of(pod) == Some(deployment.id.as_str())).collect();
        for pod in &mine {
            if let Some(failed) = pod_failure(pod) {
                return Progress::Failed(failed);
            }
        }
        let resource = if alone(deployment) { Resource::stateful_sets() } else { Resource::deployments() };
        let Some(shown) = self.driver.applier.shown(&resource, Some(&namespace), APP) else { return Progress::Pending };
        let status = &shown.status;
        let count = |name: &str| status[name].as_u64().unwrap_or(0);
        let caught_up = shown.generation.is_some_and(|generation| count("observedGeneration") >= generation);
        let wanted = u64::from(wanted);
        let deadline = status["conditions"].as_array().into_iter().flatten().any(|condition| {
            condition["type"] == "Progressing" && condition["status"] == "False" && condition["reason"] == "ProgressDeadlineExceeded"
        });
        if deadline {
            return Progress::Failed(outcome(OutcomeCode::RolloutTimeout, "No instance became healthy in time.", Some(self.telling(version))));
        }
        let done = match alone(deployment) {
            false => count("updatedReplicas") == wanted && count("availableReplicas") >= wanted && count("replicas") == wanted,
            true => {
                status["updateRevision"] == status["currentRevision"]
                    && count("readyReplicas") >= wanted
                    && count("availableReplicas") >= wanted
            }
        };
        if caught_up && done { Progress::Healthy } else { Progress::Pending }
    }

    /// What its pods say of why a version is not healthy, for an outcome's detail.
    fn telling(&self, version: &Version) -> String {
        let pods = self.pods();
        let mine = pods.iter().filter(|pod| deployment_of(pod) == Some(version.deployment.id.as_str()));
        let said = mine.clone().find_map(unschedulable).or_else(|| {
            mine.clone().find_map(|pod| {
                let waiting = &container(pod, APP, false)?["state"]["waiting"];
                let reason = waiting["reason"].as_str()?;
                Some(format!("{reason}: {}", waiting["message"].as_str().unwrap_or_default()).trim_end_matches(": ").to_owned())
            })
        });
        said.unwrap_or_else(|| "no instance answered /readyz in time".to_owned())
    }

    // ---- what is said of it

    fn show(&self, environment: &PresentEnvironment, run: &ClusterRun) {
        let pods = self.pods();
        let mut instances: Vec<Instance> = pods.iter().map(instance_of).collect();
        instances.sort_by(|a, b| a.label.cmp(&b.label));
        instances.truncate(INSTANCES);
        let serving = run.serving.as_ref();
        let of_serving = |instance: &&Instance| {
            instance.state == InstanceState::Ready && serving.is_some_and(|version| version.deployment.id == instance.deployment_id)
        };
        let ready = instances.iter().filter(of_serving).count() as u64;
        let wanted = match serving {
            Some(version) if !environment.suspended => u64::from(self.replicas(environment, &version.deployment)),
            _ => 0,
        };
        let scaling = serving.filter(|_| !environment.suspended && run.rolling.is_none()).and_then(|version| {
            if u64::from(run.admitted) < wanted {
                let claim = self.claim(&version.deployment, None, self.replicas(environment, &version.deployment));
                let detail = format!(
                    "{} instances of {} MiB and {} millicores, with room for one more while a version is replaced",
                    claim.instances, claim.memory_mib, claim.cpu_millicores
                );
                return Some(outcome(OutcomeCode::CapacityExceeded, "There is no room for this where the environment runs.", Some(detail)));
            }
            let stuck = pods.iter().filter(|pod| deployment_of(pod) == Some(version.deployment.id.as_str()));
            stuck.into_iter().find_map(unschedulable).map(|why| {
                outcome(OutcomeCode::CapacityExceeded, "There is no room for this where the environment runs.", Some(why))
            })
        });
        let view = EnvironmentView {
            state: if environment.suspended { EnvironmentState::Suspended } else { EnvironmentState::Running },
            deployment: run.last.clone(),
            serving: serving.map(|version| Serving {
                deployment_id: version.deployment.id.clone(),
                closure_digest: version.deployment.closure.digest.clone(),
                since: instant(version.since),
            }),
            health: match (serving, wanted, ready) {
                (None, ..) | (_, 0, _) => EnvironmentHealth::Unknown,
                (Some(_), wanted, ready) if ready >= wanted => EnvironmentHealth::Healthy,
                (Some(_), ..) if instances.iter().any(|one| one.state != InstanceState::Exited) => EnvironmentHealth::Degraded,
                _ => EnvironmentHealth::Missing,
            },
            replicas: ObservedReplicas { wanted, ready },
            scaling,
            instances,
            routes: self.observed_routes(environment, run),
        };
        let changed = self.view.borrow().as_ref() != Some(&view);
        if changed {
            *self.view.borrow_mut() = Some(view);
            self.driver.changed();
        }
    }

    /// Each route as its layer took it: apart from whether the application answers.
    fn observed_routes(&self, environment: &PresentEnvironment, run: &ClusterRun) -> Vec<ObservedRoute> {
        let slots = self.routes.borrow();
        let namespace = run.label.as_ref().map(|label| self.driver.settings.app_namespace(label));
        let checked_at = this_instant();
        environment
            .routes
            .iter()
            .enumerate()
            .map(|(at, route)| {
                let slot = slots.get(at).map(|(_, slot)| slot.clone()).unwrap_or(RouteSlot::Unmade);
                let (routing, message) = match slot {
                    RouteSlot::Unmade => (RoutingState::Pending, None),
                    RouteSlot::Forwarded => {
                        let host = host_of(route).unwrap_or_default();
                        self.driver.proxy_route_state(host).unwrap_or((RoutingState::Pending, None))
                    }
                    RouteSlot::Refused(why) => (RoutingState::Refused, Some(why)),
                    RouteSlot::Object { resource, name } => {
                        let shown = self.driver.applier.shown(&resource, namespace.as_deref(), &name);
                        let object = serde_json::json!({ "status": shown.map(|shown| shown.status).unwrap_or(Value::Null) });
                        let host = host_of(route).unwrap_or_default();
                        let since = self.routed_since.borrow().get(host).copied();
                        let late = since.is_some_and(|since| since.elapsed() > ROUTE_PROGRAMMED_WITHIN);
                        let layer = &self.driver.layer;
                        health(layer, &verdict(layer, &object), late)
                    }
                };
                ObservedRoute {
                    need: route.need.clone(),
                    port: route.port.clone(),
                    at: route.at.clone(),
                    r#use: route.r#use.clone(),
                    routing,
                    tls: TlsState::Unknown,
                    certificate: None,
                    message: message.map(|message| message.chars().take(telo_agent_protocol::bounds::MESSAGE_CHARACTERS).collect()),
                    checked_at: Some(checked_at.clone()),
                }
            })
            .collect()
    }
}

/// Whether a volume is had as a claim here: one of another storage offering is refused and has none.
fn claimable(volume: &PresentVolume) -> bool {
    volume.offering.as_deref().is_none_or(|offering| offering == CLAIM_OFFERING)
}

/// The claim of a volume as its item asks for it.
fn claim_of(volume: &PresentVolume) -> VolumeClaim {
    VolumeClaim { volume_id: volume.volume_id.clone(), access: volume.access.clone(), size_mib: volume.size_mib }
}

fn millis(duration: Duration) -> i64 {
    i64::try_from(duration.as_millis()).unwrap_or(i64::MAX)
}

fn host_of(route: &telo_agent_protocol::Route) -> Option<&str> {
    match &route.at {
        RouteAddress::Host(host) => Some(&host.host),
        _ => None,
    }
}

/// The routed ports of an environment's routes, and the index of each route none can be made of, with why.
fn routed_ports(environment: &PresentEnvironment, deployment: &Deployment) -> (Vec<RoutedPort>, Vec<(usize, String)>) {
    let (mut routed, mut refused) = (Vec::new(), Vec::new());
    for (at, route) in environment.routes.iter().enumerate() {
        let Some(port) = deployment.ports.iter().find(|port| port.name == route.port) else {
            refused.push((at, format!("its port {} is none of the version's", route.port)));
            continue;
        };
        let host = match &route.at {
            RouteAddress::Host(host) => host.host.clone(),
            // A port of the machine is answered by an edge of the agent's own, which this driver does not run.
            RouteAddress::Port(_) => {
                refused.push((at, "a cluster routes hosts, and answers no port of its own".to_owned()));
                continue;
            }
            RouteAddress::Other(_) => {
                refused.push((at, "an address of a kind this agent does not know".to_owned()));
                continue;
            }
        };
        let certificate = match &route.certificate {
            CertificatePolicy::Acme => CertificateSource::Acme,
            CertificatePolicy::Internal => CertificateSource::Internal,
            CertificatePolicy::External => CertificateSource::External,
            CertificatePolicy::Other(_) => {
                refused.push((at, "a certificate of a kind this agent does not know".to_owned()));
                continue;
            }
        };
        routed.push(RoutedPort { host, port: port.port, protocol: Protocol::Http, certificate });
    }
    (routed, refused)
}

/// Why a pod of a version that rolls out ends the rollout, where it does.
fn pod_failure(pod: &Value) -> Option<Outcome> {
    if let Some(closure) = container(pod, "closure", true) {
        let ended = [&closure["state"]["terminated"], &closure["lastState"]["terminated"]];
        if let Some(ended) = ended.into_iter().find(|ended| ended["exitCode"].as_i64().is_some_and(|code| code != 0)) {
            let said = ended["message"].as_str().unwrap_or_default().trim();
            let detail = format!("its closure was not had (status {}): {said}", ended["exitCode"]);
            return Some(outcome(OutcomeCode::ApplyFailed, PUT_IN_PLACE, Some(detail.trim_end_matches(": ").to_owned())));
        }
    }
    let app = container(pod, APP, false)?;
    if let Some(reason) = app["state"]["waiting"]["reason"].as_str().filter(|reason| NEVER_STARTS.contains(reason)) {
        let detail = format!("{reason}: {}", app["state"]["waiting"]["message"].as_str().unwrap_or_default());
        return Some(outcome(OutcomeCode::InstanceStartFailed, "An instance could not be started.", Some(detail)));
    }
    let ended = [&app["state"]["terminated"], &app["lastState"]["terminated"]].into_iter().find(|ended| ended.is_object())?;
    let message = match (ended["reason"].as_str(), ended["exitCode"].as_i64()) {
        (Some("OOMKilled"), _) => "The app's instances run out of the memory they are given.".to_owned(),
        (_, Some(0)) => "The app finished by itself before it was healthy; a deployed app keeps running.".to_owned(),
        (_, Some(code)) => format!("The app's instances keep exiting (exit code {code})."),
        _ => "The app's instances keep exiting.".to_owned(),
    };
    let said = ended["message"].as_str().map(str::trim).filter(|said| !said.is_empty()).map(str::to_owned);
    Some(outcome(OutcomeCode::RolloutFailed, message, said))
}
