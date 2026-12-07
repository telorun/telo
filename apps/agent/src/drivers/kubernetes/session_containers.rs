//! A session's containers in a cluster: pods of its namespace (role `session-container`), bare, never restarted, on
//! no claim and with no affinity, made gated (`schedulingGates`) by a create and let go by a start, each its share of
//! the session's claim at its making (a pod's resources cannot change). Each runs under the namespace's `restricted`
//! standard: as the numeric user other than 0 its request names (`uid` or `uid:gid`), else `sessions.user`, else
//! 1000, with supplementary group 0, every capability dropped, no privilege escalation, the runtime's default
//! seccomp, a writable root and no account token; a `User` that is a name or root is refused (400). The node pulls
//! the image as the pod starts, so a start waits until its container runs or names why it cannot.
//!
//! The engine (`sessions/container_engine.rs`) is served on the agent's relay: each running slot pod of a session is
//! registered there by its address (`Admission::admit_session_slots`), an app's with its session's engine while one
//! may hold a container, the session agent's with none; its token is kept in the ledger (`Kind::SessionEngine`) until
//! the workload stops, so a successor admits the runs it did not start. A run reaches it at
//! `tcp://<the relay Service's ClusterIP>:<its port>`. No Node twin.

use std::cell::{OnceCell, RefCell};
use std::collections::BTreeMap;
use std::net::IpAddr;
use std::sync::{Arc, Mutex, PoisonError};

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use telorun_http_transport::Body;
use tokio::time::Instant;

use super::api::{ApiError, Cluster, LogAsked, Resource};
use super::driver::Kubernetes;
use super::pods;
use super::session_objects::{pod_spec, SessionPlace, Share, CONTAINER_ROLE, SESSION_LABEL, SLOT_LABEL, SLOT_ROLE};
use super::{MACHINE_LABEL, ROLE_LABEL};
use crate::bounds::{SESSION_CONTAINER_START_LOOK, SESSION_POD_PLACED_WITHIN};
use crate::ledger::{read_document, write_document, Kind};
use crate::machine::sessions::shares;
use crate::sessions::container_engine::{
    ContainerError, ContainerState, Sent, SessionContainer, SessionContainers, SessionEngine,
};
use crate::sessions::container_request::{ContainerSpec, SESSION_CONTAINER_LABEL};
use crate::sessions::{WorkloadError, AGENT_SLOT};

/// A session container pod's one container.
const CONTAINER: &str = "container";
/// What a pod is gated by until its container is started.
pub const STARTED_GATE: &str = "deploy.telo.run/started";
/// The session's own labels of a container, as JSON: a label value of a session's may be no label value of a cluster's.
const LABELS_ANNOTATION: &str = "deploy.telo.run/labels";
/// The ports a create asked a binding for, which inspect answers.
const BOUND_ANNOTATION: &str = "deploy.telo.run/bound-ports";
const URL_VARIABLE: &str = "TELO_HOST_CONTAINER_ENGINE_URL";
const TOKEN_VARIABLE: &str = "TELO_HOST_CONTAINER_ENGINE_TOKEN";
/// The longest time stamp a log line begins with.
const STAMP_BYTES: usize = 64;
/// Why a container that has not started never will, as its status says.
pub(super) const CANNOT_START: [&str; 7] = [
    "ErrImagePull",
    "ImagePullBackOff",
    "InvalidImageName",
    "ErrImageNeverPull",
    "CreateContainerConfigError",
    "CreateContainerError",
    "RunContainerError",
];

/// The user a session container runs as, `(uid, gid)`, the gid only where `User` names one; or why `User` is refused.
/// `fallback` is whom the session's processes run as.
pub fn container_user(user: Option<&str>, fallback: (u32, u32)) -> Result<(u32, Option<u32>), String> {
    let Some(user) = user else { return Ok((fallback.0, Some(fallback.1))) };
    let number = |text: &str| {
        let digits = !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit());
        digits.then(|| text.parse::<u32>().ok()).flatten()
    };
    let parsed = match user.split_once(':') {
        Some((uid, gid)) => number(uid).zip(number(gid)).map(|(uid, gid)| (uid, Some(gid))),
        None => number(user).map(|uid| (uid, None)),
    };
    match parsed {
        Some((uid, gid)) if uid != 0 => Ok((uid, gid)),
        _ => Err(format!(
            "User {user} is a name or root: a session container on this target runs as a numeric user other than 0, \
             such as \"999\" or \"999:999\"; leave User out to run as {}.",
            fallback.0
        )),
    }
}

/// A session container's pod.
pub struct ContainerPod<'a> {
    pub name: &'a str,
    pub namespace: &'a str,
    pub machine: &'a str,
    pub session_id: &'a str,
    pub user: (u32, Option<u32>),
    pub share: Share,
    /// What every pod of the session is (`pod_spec`), its pull Secrets and security context left out.
    pub template: &'a Value,
}

/// The pod of a container `spec` asks for, gated until it is started.
pub fn container_pod(spec: &ContainerSpec, pod: &ContainerPod) -> Value {
    let (uid, gid) = pod.user;
    let mut security = json!({
        "runAsNonRoot": true,
        "runAsUser": uid,
        "supplementalGroups": [0],
        "seccompProfile": { "type": "RuntimeDefault" },
    });
    if let Some(gid) = gid {
        security["runAsGroup"] = json!(gid);
    }
    let environment: Vec<Value> = spec
        .env
        .iter()
        .filter_map(|entry| entry.split_once('='))
        .map(|(name, value)| json!({ "name": name, "value": value }))
        .collect();
    let ports: Vec<Value> = spec.ports.iter().map(|port| json!({ "containerPort": port, "protocol": "TCP" })).collect();
    let quantities = json!({ "cpu": format!("{}m", pod.share.cpu_millicores), "memory": format!("{}Mi", pod.share.memory_mib) });
    let mut container = json!({
        "name": CONTAINER,
        "image": spec.image,
        "env": environment,
        "ports": ports,
        "resources": { "requests": quantities, "limits": quantities },
        "securityContext": {
            "allowPrivilegeEscalation": false,
            "runAsNonRoot": true,
            "readOnlyRootFilesystem": false,
            "capabilities": { "drop": ["ALL"] },
        },
    });
    if let Some(entrypoint) = &spec.entrypoint {
        container["command"] = json!(entrypoint);
    }
    if let Some(cmd) = &spec.cmd {
        container["args"] = json!(cmd);
    }
    let mut spec_of = pod.template.as_object().cloned().unwrap_or_default();
    spec_of.remove("imagePullSecrets");
    spec_of.insert("securityContext".to_owned(), security);
    spec_of.insert("containers".to_owned(), json!([container]));
    spec_of.insert("schedulingGates".to_owned(), json!([{ "name": STARTED_GATE }]));
    let own: Map<String, Value> =
        spec.labels.iter().filter(|(key, _)| *key != SESSION_CONTAINER_LABEL).map(|(key, value)| (key.clone(), json!(value))).collect();
    let mut annotations = Map::new();
    annotations.insert(LABELS_ANNOTATION.to_owned(), json!(Value::Object(own).to_string()));
    if !spec.bound.is_empty() {
        let bound: Vec<String> = spec.bound.iter().map(u16::to_string).collect();
        annotations.insert(BOUND_ANNOTATION.to_owned(), json!(bound.join(",")));
    }
    json!({
        "apiVersion": "v1", "kind": "Pod",
        "metadata": {
            "name": pod.name,
            "namespace": pod.namespace,
            "labels": { MACHINE_LABEL: pod.machine, SESSION_LABEL: pod.session_id, ROLE_LABEL: CONTAINER_ROLE },
            "annotations": annotations,
        },
        "spec": spec_of,
    })
}

fn gated(pod: &Value) -> bool {
    pod["spec"]["schedulingGates"].as_array().is_some_and(|gates| !gates.is_empty())
}

fn state_of(pod: &Value) -> ContainerState {
    let status = pods::container(pod, CONTAINER, false);
    if let Some(code) = status.and_then(|status| status["state"]["terminated"]["exitCode"].as_i64()) {
        return ContainerState::Exited(code);
    }
    if status.is_some_and(|status| status["state"]["running"].is_object()) {
        return ContainerState::Running;
    }
    match pod["status"]["phase"].as_str() {
        Some("Succeeded") => ContainerState::Exited(0),
        Some("Failed") => ContainerState::Exited(1),
        _ => ContainerState::Created,
    }
}

/// Why a started pod's container will not run, where its status says so.
fn cannot_start(pod: &Value) -> Option<String> {
    if let Some(why) = pods::unschedulable(pod) {
        return Some(format!("its pod cannot be placed: {why}"));
    }
    let waiting = &pods::container(pod, CONTAINER, false)?["state"]["waiting"];
    let reason = waiting["reason"].as_str().filter(|reason| CANNOT_START.contains(reason))?;
    Some(format!("its container cannot start: {reason}: {}", waiting["message"].as_str().unwrap_or_default()))
}

fn unavailable(error: ApiError) -> ContainerError {
    ContainerError::Unavailable(error.why())
}

/// Of a container's own: one that is gone is none.
fn of_container(error: ApiError) -> ContainerError {
    if error.is_not_found() { ContainerError::NotFound } else { unavailable(error) }
}

/// A container's output as the log API has it, each line after its time: the lines without it.
struct Untimed {
    /// Whether the bytes read are a line's time stamp yet, and what of it was read.
    in_stamp: bool,
    stamp: Vec<u8>,
}

impl Untimed {
    fn new() -> Self {
        Self { in_stamp: true, stamp: Vec::new() }
    }

    fn feed(&mut self, chunk: &[u8]) -> Vec<u8> {
        let mut out = Vec::with_capacity(chunk.len());
        for &byte in chunk {
            if self.in_stamp {
                if byte == b' ' {
                    self.in_stamp = false;
                    self.stamp.clear();
                } else if byte == b'\n' || self.stamp.len() >= STAMP_BYTES {
                    // No stamp after all: what was held is the line's.
                    out.append(&mut self.stamp);
                    out.push(byte);
                    self.in_stamp = byte == b'\n';
                } else {
                    self.stamp.push(byte);
                }
                continue;
            }
            out.push(byte);
            if byte == b'\n' {
                self.in_stamp = true;
            }
        }
        out
    }
}

/// `payload` as one stdout frame of the engine's multiplexed stream.
fn framed(payload: &[u8]) -> Vec<u8> {
    let length = u32::try_from(payload.len()).unwrap_or(u32::MAX).to_be_bytes();
    let mut frame = vec![1, 0, 0, 0];
    frame.extend_from_slice(&length);
    frame.extend_from_slice(payload);
    frame
}

/// The containers of one session, as pods of its namespace.
pub struct PodContainers {
    cluster: Arc<Cluster>,
    namespace: String,
    machine: String,
    session_id: String,
    template: Value,
    /// Whom the session's processes run as, which a container is when its request names nobody.
    fallback: Mutex<(u32, u32)>,
    /// What each new container is given.
    share: Mutex<Share>,
}

impl PodContainers {
    fn selector(&self) -> String {
        format!("{MACHINE_LABEL}={},{SESSION_LABEL}={},{ROLE_LABEL}={CONTAINER_ROLE}", self.machine, self.session_id)
    }

    /// The session a pod is of: one this agent made as a session's container.
    fn session_of(&self, pod: &Value) -> Option<String> {
        let labels = &pod["metadata"]["labels"];
        let ours = labels[MACHINE_LABEL].as_str() == Some(self.machine.as_str()) && labels[ROLE_LABEL] == CONTAINER_ROLE;
        ours.then(|| labels[SESSION_LABEL].as_str().map(str::to_owned)).flatten()
    }

    fn container(&self, pod: &Value) -> SessionContainer {
        let annotations = &pod["metadata"]["annotations"];
        let session = self.session_of(pod);
        let own: BTreeMap<String, String> = annotations[LABELS_ANNOTATION]
            .as_str()
            .and_then(|text| serde_json::from_str::<BTreeMap<String, String>>(text).ok())
            .unwrap_or_default();
        let mut labels = own;
        if let Some(session) = &session {
            labels.insert(SESSION_CONTAINER_LABEL.to_owned(), session.clone());
        }
        let container = pod["spec"]["containers"].as_array().and_then(|all| all.iter().find(|of| of["name"] == CONTAINER));
        let ports = container
            .and_then(|container| container["ports"].as_array())
            .into_iter()
            .flatten()
            .filter_map(|port| u16::try_from(port["containerPort"].as_u64()?).ok())
            .collect();
        let bound = annotations[BOUND_ANNOTATION].as_str().unwrap_or_default().split(',').filter_map(|port| port.parse().ok()).collect();
        SessionContainer {
            id: pods::name_of(pod).to_owned(),
            session,
            image: container.and_then(|container| container["image"].as_str()).unwrap_or_default().to_owned(),
            labels,
            ports,
            bound,
            state: state_of(pod),
            address: pod["status"]["podIP"].as_str().and_then(|address| address.parse::<IpAddr>().ok()),
        }
    }

    async fn read(&self, id: &str) -> Result<Option<Value>, ContainerError> {
        self.cluster.read(&Resource::pods(), Some(&self.namespace), id).await.map_err(unavailable)
    }

    /// Lets the pod's gate go, read again on a conflict.
    async fn ungate(&self, id: &str) -> Result<(), ContainerError> {
        loop {
            let pod = self.read(id).await?.ok_or(ContainerError::NotFound)?;
            if !gated(&pod) {
                return Ok(());
            }
            let mut started = pod;
            if let Some(spec) = started["spec"].as_object_mut() {
                spec.remove("schedulingGates");
            }
            match self.cluster.replace(&Resource::pods(), Some(&self.namespace), &started).await {
                Ok(_) => return Ok(()),
                Err(error) if error.is_conflict() => {}
                Err(error) => return Err(of_container(error)),
            }
        }
    }
}

impl SessionContainers for PodContainers {
    fn ping(&self) -> Sent<'_, ()> {
        Box::pin(async { self.cluster.get("/version").await.map(drop).map_err(unavailable) })
    }

    fn has_image<'a>(&'a self, _image: &'a str) -> Sent<'a, bool> {
        // The node pulls it as the pod starts.
        Box::pin(async { Ok(true) })
    }

    fn pull<'a>(&'a self, image: &'a str) -> Sent<'a, Body> {
        Box::pin(async move {
            let said = json!({ "status": format!("{image} is pulled by the node as its container starts") });
            Ok(Body::from(format!("{said}\n")))
        })
    }

    fn list(&self) -> Sent<'_, Vec<SessionContainer>> {
        Box::pin(async {
            let listed = self.cluster.list(&Resource::pods(), Some(&self.namespace), &self.selector()).await.map_err(unavailable)?;
            Ok(listed.items.iter().map(|pod| self.container(pod)).collect())
        })
    }

    fn inspect<'a>(&'a self, id: &'a str) -> Sent<'a, Option<SessionContainer>> {
        Box::pin(async move { Ok(self.read(id).await?.map(|pod| self.container(&pod))) })
    }

    fn create<'a>(&'a self, spec: &'a ContainerSpec) -> Sent<'a, String> {
        Box::pin(async move {
            let fallback = *self.fallback.lock().unwrap_or_else(PoisonError::into_inner);
            let user = container_user(spec.user.as_deref(), fallback).map_err(|why| ContainerError::Answered(400, why))?;
            let share = *self.share.lock().unwrap_or_else(PoisonError::into_inner);
            let suffix = crate::random::random_hex::<8>().map_err(|refusal| ContainerError::Unavailable(refusal.message))?;
            let name = format!("container-{suffix}");
            let pod = ContainerPod {
                name: &name,
                namespace: &self.namespace,
                machine: &self.machine,
                session_id: &self.session_id,
                user,
                share,
                template: &self.template,
            };
            match self.cluster.create(&Resource::pods(), Some(&self.namespace), &container_pod(spec, &pod)).await {
                Ok(_) => Ok(name),
                Err(ApiError::Answered { status: 422, message, .. }) => Err(ContainerError::Answered(400, message)),
                Err(error) => Err(unavailable(error)),
            }
        })
    }

    fn start<'a>(&'a self, id: &'a str) -> Sent<'a, ()> {
        Box::pin(async move {
            self.ungate(id).await?;
            let deadline = Instant::now() + SESSION_POD_PLACED_WITHIN;
            loop {
                let pod = self.read(id).await?.ok_or(ContainerError::NotFound)?;
                if !matches!(state_of(&pod), ContainerState::Created) {
                    return Ok(());
                }
                if let Some(why) = cannot_start(&pod) {
                    return Err(ContainerError::Answered(500, why));
                }
                if Instant::now() >= deadline {
                    let within = SESSION_POD_PLACED_WITHIN.as_secs();
                    return Err(ContainerError::Answered(500, format!("its container did not start within {within} seconds")));
                }
                tokio::time::sleep(SESSION_CONTAINER_START_LOOK).await;
            }
        })
    }

    fn logs<'a>(&'a self, id: &'a str, follow: bool, tail: Option<u64>) -> Sent<'a, Body> {
        Box::pin(async move {
            let pod = self.read(id).await?.ok_or(ContainerError::NotFound)?;
            if matches!(state_of(&pod), ContainerState::Created) {
                return Ok(Body::empty());
            }
            let asked = LogAsked { container: CONTAINER, follow, since: None, tail };
            let mut output = self.cluster.pod_log(&self.namespace, id, &asked).await.map_err(of_container)?;
            let (mut sender, body) = Body::channel(None);
            tokio::spawn(async move {
                let mut untimed = Untimed::new();
                loop {
                    match output.chunk().await {
                        Ok(Some(chunk)) => {
                            let text = untimed.feed(&chunk);
                            if !text.is_empty() && !sender.send(framed(&text)).await {
                                return;
                            }
                        }
                        Ok(None) => return sender.finish().await,
                        Err(error) => return sender.fail(error.message).await,
                    }
                }
            });
            Ok(body)
        })
    }

    fn remove<'a>(&'a self, id: &'a str) -> Sent<'a, ()> {
        Box::pin(async move { self.cluster.delete(&Resource::pods(), Some(&self.namespace), id, None).await.map_err(of_container) })
    }
}

/// A session's engine as it is served.
struct Served {
    engine: Arc<SessionEngine>,
    pods: Arc<PodContainers>,
}

/// The token a session's engine admits, as the ledger keeps it.
#[derive(Serialize, Deserialize)]
struct EngineRecord {
    token: String,
}

/// The engines of the cluster's sessions, by session id.
#[derive(Default)]
pub struct ClusterEngines {
    served: RefCell<BTreeMap<String, Served>>,
    /// What every session's containers are asked of the API server through, over connections of their own.
    cluster: OnceCell<Arc<Cluster>>,
}

impl ClusterEngines {
    fn engine(&self, id: &str) -> Option<Arc<SessionEngine>> {
        self.served.borrow().get(id).map(|served| Arc::clone(&served.engine))
    }
}

fn workload(error: impl std::fmt::Display) -> WorkloadError {
    WorkloadError::Unavailable(format!("its container engine: {error}"))
}

impl Kubernetes {
    /// The session's engine served while it may hold a container, its containers' share for `slots` slots beside
    /// them; its token read from the ledger, or made and kept there first.
    pub(super) async fn serve_containers(&self, id: &str, place: &SessionPlace<'_>, slots: usize) -> Result<(), WorkloadError> {
        let max = self.session_containers_max();
        if max == 0 {
            self.session_engines.served.borrow_mut().remove(id);
            return Ok(());
        }
        let count = slots.saturating_add(usize::try_from(max).unwrap_or(usize::MAX));
        let (_, each) = shares(&self.session_resources(), count);
        let share = Share { memory_mib: each.memory_mib, cpu_millicores: each.cpu_millicores };
        let fallback = place.user;
        let kept = |served: &Served| {
            served.engine.set_max(max);
            *served.pods.share.lock().unwrap_or_else(PoisonError::into_inner) = share;
            *served.pods.fallback.lock().unwrap_or_else(PoisonError::into_inner) = fallback;
        };
        if let Some(served) = self.session_engines.served.borrow().get(id) {
            kept(served);
            return Ok(());
        }
        let holdings = self.holdings().map_err(workload)?;
        let ledger = holdings.ledger();
        let held: Option<EngineRecord> = read_document(ledger, Kind::SessionEngine, id).await.map_err(workload)?;
        let token = match held.filter(|record| !record.token.is_empty()) {
            Some(record) => record.token,
            None => {
                let token = crate::random::random_hex::<32>().map_err(|refusal| workload(refusal.message))?;
                write_document(ledger, Kind::SessionEngine, id, &EngineRecord { token: token.clone() }).await.map_err(workload)?;
                token
            }
        };
        let mut template = pod_spec(place, Map::new());
        if let Some(spec) = template.as_object_mut() {
            spec.remove("securityContext");
        }
        let cluster = self.session_engines.cluster.get_or_init(|| Arc::new(self.cluster.sibling()));
        let pods = Arc::new(PodContainers {
            cluster: Arc::clone(cluster),
            namespace: place.namespace(),
            machine: self.machine.clone(),
            session_id: id.to_owned(),
            template,
            fallback: Mutex::new(fallback),
            share: Mutex::new(share),
        });
        let engine = SessionEngine::new(id, &token, max, Arc::clone(&pods) as Arc<dyn SessionContainers>);
        let mut served = self.session_engines.served.borrow_mut();
        match served.get(id) {
            Some(already) => kept(already),
            None => {
                served.insert(id.to_owned(), Served { engine, pods });
            }
        }
        Ok(())
    }

    /// Registers at the relay each running slot pod of the session, by its address: an app's with the session's
    /// engine where one is served, the session agent's with none; every other address of the session's goes.
    pub(super) fn admit_session_slots(&self, id: &str) {
        let watch = self.session_watches.borrow().get(id).cloned();
        let engine = self.session_engines.engine(id);
        let mut slots = BTreeMap::new();
        for pod in watch.iter().flat_map(|watch| watch.pods.all()) {
            let labels = &pod["metadata"]["labels"];
            let ended = matches!(pod["status"]["phase"].as_str(), Some("Succeeded" | "Failed"));
            if labels[ROLE_LABEL] != SLOT_ROLE || ended || pod["metadata"]["deletionTimestamp"].is_string() {
                continue;
            }
            let Some(address) = pod["status"]["podIP"].as_str().and_then(|address| address.parse::<IpAddr>().ok()) else { continue };
            let app = labels[SLOT_LABEL].as_str().is_some_and(|slot| slot != AGENT_SLOT);
            slots.insert(address, if app { engine.clone() } else { None });
        }
        self.relay_admission.admit_session_slots(id, slots);
    }

    /// What an app's runs reach the session's engine by, while it is served.
    pub(super) fn container_values(&self, id: &str) -> Vec<(String, String)> {
        let Some(engine) = self.session_engines.engine(id) else { return Vec::new() };
        vec![
            (URL_VARIABLE.to_owned(), format!("tcp://{}", self.relay.authority())),
            (TOKEN_VARIABLE.to_owned(), engine.token().to_owned()),
        ]
    }

    /// The session's workload stopped: its engine is served no more, no slot of it is admitted, its token is
    /// forgotten.
    pub(super) async fn end_containers(&self, id: &str) -> Result<(), WorkloadError> {
        self.session_engines.served.borrow_mut().remove(id);
        self.relay_admission.admit_session_slots(id, BTreeMap::new());
        let holdings = self.holdings().map_err(workload)?;
        holdings.ledger().remove(Kind::SessionEngine, id).await.map_err(workload)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spec(user: Option<&str>) -> ContainerSpec {
        ContainerSpec {
            image: "postgres:16".to_owned(),
            cmd: Some(vec!["postgres".to_owned(), "-c".to_owned(), "fsync=off".to_owned()]),
            entrypoint: None,
            env: vec!["POSTGRES_PASSWORD=a=b".to_owned()],
            user: user.map(str::to_owned),
            ports: vec![5432, 9187],
            labels: [("acme.role".to_owned(), "db".to_owned()), ("run.telo.session".to_owned(), "k3x9q2".to_owned())].into(),
            bound: vec![5432],
        }
    }

    #[test]
    fn a_container_runs_as_the_numeric_user_it_names_else_the_session_s_and_a_name_or_root_is_refused() {
        assert_eq!(container_user(None, (1000, 1000)), Ok((1000, Some(1000))));
        assert_eq!(container_user(Some("999"), (1000, 1000)), Ok((999, None)));
        assert_eq!(container_user(Some("999:998"), (1000, 1000)), Ok((999, Some(998))));
        assert_eq!(container_user(Some("999:0"), (1000, 1000)), Ok((999, Some(0))));
        for user in ["0", "root", "postgres", "0:999", "999:postgres", ":", ""] {
            let refused = container_user(Some(user), (1000, 1000)).unwrap_err();
            assert_eq!(
                refused,
                format!(
                    "User {user} is a name or root: a session container on this target runs as a numeric user other than 0, \
                     such as \"999\" or \"999:999\"; leave User out to run as 1000."
                )
            );
        }
        assert!(container_user(Some("root"), (2000, 2000)).unwrap_err().ends_with("leave User out to run as 2000."));
    }

    #[test]
    fn a_container_pod_is_gated_bare_restricted_and_its_share() {
        let template = json!({ "restartPolicy": "Never", "automountServiceAccountToken": false, "imagePullSecrets": [{ "name": "pull" }], "nodeSelector": { "kubernetes.io/os": "linux" } });
        let pod = ContainerPod {
            name: "container-0a1b",
            namespace: "telo-session-k3x9q2",
            machine: "m1",
            session_id: "k3x9q2",
            user: (999, None),
            share: Share { memory_mib: 256, cpu_millicores: 125 },
            template: &template,
        };
        let made = container_pod(&spec(Some("999")), &pod);
        assert_eq!(made["metadata"]["labels"], json!({ "deploy.telo.run/machine": "m1", "deploy.telo.run/session": "k3x9q2", "deploy.telo.run/role": "session-container" }));
        assert_eq!(made["metadata"]["annotations"], json!({ "deploy.telo.run/labels": "{\"acme.role\":\"db\"}", "deploy.telo.run/bound-ports": "5432" }));
        let spec_of = &made["spec"];
        assert_eq!(spec_of["schedulingGates"], json!([{ "name": "deploy.telo.run/started" }]));
        assert_eq!((spec_of.get("imagePullSecrets"), spec_of.get("affinity"), spec_of.get("volumes")), (None, None, None));
        assert_eq!((&spec_of["restartPolicy"], &spec_of["automountServiceAccountToken"]), (&json!("Never"), &json!(false)));
        assert_eq!(
            spec_of["securityContext"],
            json!({ "runAsNonRoot": true, "runAsUser": 999, "supplementalGroups": [0], "seccompProfile": { "type": "RuntimeDefault" } })
        );
        let container = &spec_of["containers"][0];
        assert_eq!(
            container["securityContext"],
            json!({ "allowPrivilegeEscalation": false, "runAsNonRoot": true, "readOnlyRootFilesystem": false, "capabilities": { "drop": ["ALL"] } })
        );
        assert_eq!((container.get("command"), &container["args"]), (None, &json!(["postgres", "-c", "fsync=off"])));
        assert_eq!(container["env"], json!([{ "name": "POSTGRES_PASSWORD", "value": "a=b" }]));
        assert_eq!(container["resources"]["limits"], json!({ "cpu": "125m", "memory": "256Mi" }));
        assert_eq!(container["ports"], json!([{ "containerPort": 5432, "protocol": "TCP" }, { "containerPort": 9187, "protocol": "TCP" }]));
    }

    #[test]
    fn a_log_line_is_its_text_without_its_time_framed_as_stdout() {
        let mut untimed = Untimed::new();
        let first = untimed.feed(b"2026-12-07T10:00:00.1Z rea");
        let second = untimed.feed(b"dy\n2026-12-07T10:00:01Z done\n");
        let unstamped = format!("{}\n", "x".repeat(70));
        let third = untimed.feed(unstamped.as_bytes());
        assert_eq!([first, second, third].concat(), [b"ready\ndone\n".to_vec(), unstamped.into_bytes()].concat());
        assert_eq!(framed(b"hi\n"), vec![1, 0, 0, 0, 0, 0, 0, 3, b'h', b'i', b'\n']);
    }
}
