//! A session's containers on this machine's engine: siblings of its slots on the session's network
//! `telo-<machine>-session-<id>`, each on an address of the range's last ones (`SESSION_CONTAINER_ADDRESSES`),
//! reserved by the one create at a time before the engine is asked, and held as the packet filter holds every
//! address of the pool. Each runs as its request or its image says, with the engine's default seccomp and AppArmor,
//! no privilege, the capabilities an ordinary image's entrypoint takes and no other, `no-new-privileges`, a
//! writable root, the slots' process limit, its own IPC, the session's bounded log, no mount, device, sysctl or
//! host port, and its share of the session's resources. They are found again only from the engine (the session's
//! label and role `session-container`), and go with the session's other containers.
//!
//! Each session that may hold any is served the engine (`sessions/container_engine.rs`) on a socket of its own,
//! `<state>/sessions/<id>/docker/container-engine/engine.sock`, whose directory every app slot binds at
//! `/runtime/container-engine` whether or not one is served, so a change of `sessions.containers.max` remakes no
//! slot. The directory (0700) and the socket (0600) are the slots' user's; the token beside them, root's alone,
//! outlives the agent, so a successor admits the runs it did not start. No Node twin.

use std::collections::{BTreeMap, BTreeSet};
use std::net::Ipv4Addr;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};

use serde_json::{json, Map, Value};
use telorun_http_transport::http::StatusCode;
use telorun_http_transport::{Body, Listener};
use tokio::task::JoinHandle;

use super::engine::{encoded, filters, CallError, Called, Engine};
use super::sessions::SESSION_LABEL;
use super::{Docker, MACHINE_LABEL, ROLE_LABEL};
use crate::bounds::{ENGINE_IDLE, ENGINE_STREAM_IDLE, INSTANCE_PROCESSES, SESSION_CONTAINER_ADDRESSES};
use crate::files::{blocking, private_directory, read_bounded, remove_file, write_private};
use crate::machine::instances::{ContainersWanted, EngineError};
use crate::machine::subnets::Subnet;
use crate::platform;
use crate::sessions::container_engine::{
    serve, ContainerError, ContainerState, Sent, SessionContainer, SessionContainers, SessionEngine,
};
use crate::sessions::container_request::ContainerSpec;

/// Of a container a session started.
pub const CONTAINER_ROLE: &str = "session-container";
/// The ports a create asked a binding for, which inspect answers.
const BOUND_LABEL: &str = "deploy.telo.run/bound-ports";
/// Labels of this prefix are the agent's own, never shown to the session.
const AGENT_LABELS: &str = "deploy.telo.run/";
/// Where an app slot has its session's engine directory, and what its runs are told of it.
pub const ENGINE_AT: &str = "/runtime/container-engine";
const ENGINE_DIRECTORY: &str = "container-engine";
const SOCKET: &str = "engine.sock";
const URL_VARIABLE: &str = "TELO_HOST_CONTAINER_ENGINE_URL";
const TOKEN_VARIABLE: &str = "TELO_HOST_CONTAINER_ENGINE_TOKEN";
/// What an ordinary image's entrypoint takes (a database's dropping to its own user, among them): Docker's default
/// set without `MKNOD`, `NET_RAW` and `AUDIT_WRITE`.
const CAPABILITIES: [&str; 11] = [
    "CHOWN",
    "DAC_OVERRIDE",
    "FOWNER",
    "FSETID",
    "KILL",
    "NET_BIND_SERVICE",
    "SETFCAP",
    "SETGID",
    "SETPCAP",
    "SETUID",
    "SYS_CHROOT",
];
const MIB: u64 = 1024 * 1024;
const TOKEN_BYTES: u64 = 256;

fn files(error: std::io::Error) -> EngineError {
    EngineError::Unavailable(format!("a session's container engine cannot be served: {error}"))
}

fn answered(error: CallError) -> ContainerError {
    match error {
        CallError::Answered(status, why) => ContainerError::Answered(status.as_u16(), why),
        CallError::Unavailable(why) => ContainerError::Unavailable(why),
    }
}

/// Of a container's own: one that is gone is none.
fn of_container(error: CallError) -> ContainerError {
    match error {
        error if error.is(StatusCode::NOT_FOUND) => ContainerError::NotFound,
        error => answered(error),
    }
}

/// A session's engine as it is served, ended when this is dropped.
pub(super) struct Served {
    task: JoinHandle<()>,
    engine: Arc<SessionEngine>,
    on: Arc<OnEngine>,
}

impl Drop for Served {
    fn drop(&mut self) {
        self.task.abort();
    }
}

/// The containers of one session, on the engine.
struct OnEngine {
    engine: Engine,
    machine: String,
    session_id: String,
    network: String,
    subnet: Subnet,
    output: Value,
    /// What each new container is given: memory in MiB, CPU in millicores.
    share: Mutex<(u64, u64)>,
}

impl OnEngine {
    fn of_session(&self) -> String {
        filters(&json!({ "label": [
            format!("{MACHINE_LABEL}={}", self.machine),
            format!("{SESSION_LABEL}={}", self.session_id),
            format!("{ROLE_LABEL}={CONTAINER_ROLE}"),
        ] }))
    }

    async fn listed(&self) -> Called<Vec<Value>> {
        self.engine.get(&format!("/containers/json?all=1&filters={}", self.of_session())).await
    }

    /// The session a container is of, by its labels: one this agent started for a session.
    fn session_of(&self, labels: &Value) -> Option<String> {
        let ours = labels[MACHINE_LABEL].as_str() == Some(self.machine.as_str())
            && labels[ROLE_LABEL].as_str() == Some(CONTAINER_ROLE);
        ours.then(|| labels[SESSION_LABEL].as_str().map(str::to_owned)).flatten()
    }

    fn shown(labels: &Value) -> BTreeMap<String, String> {
        let all = labels.as_object().into_iter().flatten();
        let shown = all.filter(|(key, _)| !key.starts_with(AGENT_LABELS));
        shown.filter_map(|(key, value)| Some((key.clone(), value.as_str()?.to_owned()))).collect()
    }

    fn container(&self, inspected: &Value) -> SessionContainer {
        let config = &inspected["Config"];
        let labels = &config["Labels"];
        let state = &inspected["State"];
        let state = match (state["Running"].as_bool(), state["Status"].as_str()) {
            (Some(true), _) => ContainerState::Running,
            (_, Some("created")) => ContainerState::Created,
            _ => ContainerState::Exited(state["ExitCode"].as_i64().unwrap_or_default()),
        };
        let exposed = config["ExposedPorts"].as_object().into_iter().flatten();
        let ports = exposed.filter_map(|(key, _)| key.strip_suffix("/tcp")?.parse().ok()).collect();
        let bound = labels[BOUND_LABEL].as_str().unwrap_or_default().split(',').filter_map(|port| port.parse().ok()).collect();
        let address = inspected["NetworkSettings"]["Networks"][&self.network]["IPAddress"].as_str();
        SessionContainer {
            id: inspected["Id"].as_str().unwrap_or_default().to_owned(),
            session: self.session_of(labels),
            image: config["Image"].as_str().unwrap_or_default().to_owned(),
            labels: Self::shown(labels),
            ports,
            bound,
            state,
            address: address.and_then(|address| address.parse().ok()),
        }
    }

    /// The addresses of the session's containers there are, made and running alike.
    async fn taken(&self) -> Result<BTreeSet<Ipv4Addr>, ContainerError> {
        let mut taken = BTreeSet::new();
        for listed in self.listed().await.map_err(answered)? {
            let Some(id) = listed["Id"].as_str() else { continue };
            let inspected: Value = match self.engine.get(&format!("/containers/{id}/json")).await {
                Ok(inspected) => inspected,
                Err(error) if error.is(StatusCode::NOT_FOUND) => continue,
                Err(error) => return Err(answered(error)),
            };
            let network = &inspected["NetworkSettings"]["Networks"][&self.network];
            let address = network["IPAMConfig"]["IPv4Address"].as_str().or(network["IPAddress"].as_str());
            taken.extend(address.and_then(|address| address.parse::<Ipv4Addr>().ok()));
        }
        Ok(taken)
    }

    fn create_body(&self, spec: &ContainerSpec, address: Ipv4Addr) -> Value {
        let (memory_mib, cpu_millicores) = *self.share.lock().unwrap_or_else(PoisonError::into_inner);
        let memory = memory_mib.saturating_mul(MIB);
        let mut labels: Map<String, Value> = spec.labels.iter().map(|(key, value)| (key.clone(), value.clone().into())).collect();
        labels.insert(MACHINE_LABEL.to_owned(), self.machine.clone().into());
        labels.insert(SESSION_LABEL.to_owned(), self.session_id.clone().into());
        labels.insert(ROLE_LABEL.to_owned(), CONTAINER_ROLE.into());
        if !spec.bound.is_empty() {
            let bound: Vec<String> = spec.bound.iter().map(u16::to_string).collect();
            labels.insert(BOUND_LABEL.to_owned(), bound.join(",").into());
        }
        let exposed: Map<String, Value> = spec.ports.iter().map(|port| (format!("{port}/tcp"), json!({}))).collect();
        let mut endpoints = Map::new();
        endpoints.insert(self.network.clone(), json!({ "IPAMConfig": { "IPv4Address": address.to_string() } }));
        let mut body = json!({
            "Image": spec.image,
            "Env": spec.env,
            "ExposedPorts": exposed,
            "Labels": labels,
            "HostConfig": {
                "NetworkMode": self.network,
                "Privileged": false,
                "CapDrop": ["ALL"],
                "CapAdd": CAPABILITIES,
                "SecurityOpt": ["no-new-privileges"],
                "PidsLimit": INSTANCE_PROCESSES,
                "IpcMode": "private",
                "RestartPolicy": { "Name": "no" },
                "LogConfig": self.output,
                "Memory": memory,
                "MemorySwap": memory,
                "NanoCpus": cpu_millicores.saturating_mul(1_000_000),
            },
            "NetworkingConfig": { "EndpointsConfig": endpoints },
        });
        if let Some(cmd) = &spec.cmd {
            body["Cmd"] = json!(cmd);
        }
        if let Some(entrypoint) = &spec.entrypoint {
            body["Entrypoint"] = json!(entrypoint);
        }
        if let Some(user) = &spec.user {
            body["User"] = json!(user);
        }
        body
    }
}

impl SessionContainers for OnEngine {
    fn ping(&self) -> Sent<'_, ()> {
        Box::pin(async { self.engine.stream("/_ping", ENGINE_IDLE).await.map(drop).map_err(answered) })
    }

    fn has_image<'a>(&'a self, image: &'a str) -> Sent<'a, bool> {
        Box::pin(async move {
            match self.engine.get::<Value>(&format!("/images/{image}/json")).await {
                Ok(_) => Ok(true),
                Err(error) if error.is(StatusCode::NOT_FOUND) => Ok(false),
                Err(error) => Err(answered(error)),
            }
        })
    }

    fn pull<'a>(&'a self, image: &'a str) -> Sent<'a, Body> {
        Box::pin(async move {
            let path = format!("/images/create?fromImage={}", encoded(image));
            let progress = self.engine.post_stream(&path, ENGINE_STREAM_IDLE).await.map_err(answered)?;
            Ok(Body::streamed(progress))
        })
    }

    fn list(&self) -> Sent<'_, Vec<SessionContainer>> {
        Box::pin(async {
            let listed = self.listed().await.map_err(answered)?;
            Ok(listed
                .iter()
                .map(|listed| SessionContainer {
                    id: listed["Id"].as_str().unwrap_or_default().to_owned(),
                    session: self.session_of(&listed["Labels"]),
                    image: listed["Image"].as_str().unwrap_or_default().to_owned(),
                    labels: Self::shown(&listed["Labels"]),
                    ports: Vec::new(),
                    bound: Vec::new(),
                    state: match listed["State"].as_str() {
                        Some("running") => ContainerState::Running,
                        Some("created") => ContainerState::Created,
                        _ => ContainerState::Exited(0),
                    },
                    address: None,
                })
                .collect())
        })
    }

    fn inspect<'a>(&'a self, id: &'a str) -> Sent<'a, Option<SessionContainer>> {
        Box::pin(async move {
            match self.engine.get::<Value>(&format!("/containers/{id}/json")).await {
                Ok(inspected) => Ok(Some(self.container(&inspected))),
                Err(error) if error.is(StatusCode::NOT_FOUND) => Ok(None),
                Err(error) => Err(answered(error)),
            }
        })
    }

    fn create<'a>(&'a self, spec: &'a ContainerSpec) -> Sent<'a, String> {
        Box::pin(async move {
            let taken = self.taken().await?;
            let free = SESSION_CONTAINER_ADDRESSES.filter_map(|slot| self.subnet.slot(slot)).find(|address| !taken.contains(address));
            let address = free.ok_or_else(|| {
                ContainerError::Unavailable("the session's range has no address left for another container".to_owned())
            })?;
            let created = self.engine.post("/containers/create", Some(&self.create_body(spec, address))).await;
            let created: Value = serde_json::from_slice(&created.map_err(answered)?).unwrap_or_default();
            let id = created["Id"].as_str().filter(|id| !id.is_empty());
            id.map(str::to_owned).ok_or_else(|| ContainerError::Unavailable("the engine answered no id".to_owned()))
        })
    }

    fn start<'a>(&'a self, id: &'a str) -> Sent<'a, ()> {
        Box::pin(async move { self.engine.post(&format!("/containers/{id}/start"), None).await.map(drop).map_err(of_container) })
    }

    fn logs<'a>(&'a self, id: &'a str, follow: bool, tail: Option<u64>) -> Sent<'a, Body> {
        Box::pin(async move {
            let tail = tail.map_or_else(|| "all".to_owned(), |lines| lines.to_string());
            let path = format!("/containers/{id}/logs?stdout=1&stderr=1&follow={}&tail={tail}", u8::from(follow));
            let idle = if follow { ENGINE_STREAM_IDLE } else { ENGINE_IDLE };
            let output = self.engine.stream(&path, idle).await.map_err(of_container)?;
            Ok(Body::streamed(output))
        })
    }

    fn remove<'a>(&'a self, id: &'a str) -> Sent<'a, ()> {
        Box::pin(async move { self.engine.remove_container(id).await.map_err(of_container) })
    }
}

/// Gives what is not `user:group`'s to them, following nothing.
fn own(path: &Path, user: u32, group: u32) -> std::io::Result<()> {
    let found = std::fs::symlink_metadata(path)?;
    if platform::owner_of(&found) != (user, group) {
        platform::chown(path, user, group)?;
    }
    Ok(())
}

impl Docker {
    /// What every app slot of a session binds at [`ENGINE_AT`].
    pub(super) fn engine_directory(&self, id: &str) -> PathBuf {
        self.session_files(id).join(ENGINE_DIRECTORY)
    }

    fn engine_token(&self, id: &str) -> PathBuf {
        self.session_files(id).join(format!("{ENGINE_DIRECTORY}.token"))
    }

    /// The session's engine directory, its user's; served while it may hold a container, its containers given
    /// their share where that changed.
    pub(super) async fn serve_containers(&self, id: &str, wanted: &ContainersWanted) -> Result<(), EngineError> {
        let (directory, files_of) = (self.engine_directory(id), self.session_files(id));
        let socket = directory.join(SOCKET);
        let (user, group) = (wanted.user, wanted.group);
        let (made, at) = (directory.clone(), socket.clone());
        blocking(move || {
            private_directory(&files_of)?;
            if !made.is_dir() {
                platform::make_directory(&made, 0o700)?;
            }
            own(&made, user, group)?;
            match std::fs::symlink_metadata(&at) {
                Ok(_) => own(&at, user, group),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
                Err(error) => Err(error),
            }
        })
        .await
        .map_err(files)?;
        if wanted.max == 0 {
            drop(self.engines.borrow_mut().remove(id));
            blocking(move || remove_file(&socket)).await.map_err(files)?;
        } else {
            let served = self.engines.borrow().get(id).map(|served| Arc::clone(&served.engine));
            match served {
                Some(engine) => engine.set_max(wanted.max),
                None => self.listen(id, wanted, &socket).await?,
            }
        }
        let share = (wanted.memory_mib, wanted.cpu_millicores);
        if let Some(served) = self.engines.borrow().get(id) {
            *served.on.share.lock().unwrap_or_else(PoisonError::into_inner) = share;
        }
        if self.container_shares.borrow().get(id) != Some(&share) {
            self.resize_containers(id, share).await?;
            self.container_shares.borrow_mut().insert(id.to_owned(), share);
        }
        Ok(())
    }

    /// Listens on the session's socket anew (one a predecessor left is unlinked first), as the slots' user's.
    async fn listen(&self, id: &str, wanted: &ContainersWanted, socket: &Path) -> Result<(), EngineError> {
        let token_file = self.engine_token(id);
        let token = blocking(move || {
            if let Some(held) = read_bounded(&token_file, TOKEN_BYTES)? {
                if let Some(token) = String::from_utf8(held).ok().filter(|token| !token.is_empty()) {
                    return Ok(token);
                }
            }
            let token = crate::random::random_hex::<32>().map_err(|refusal| std::io::Error::other(refusal.message))?;
            write_private(&token_file, token.as_bytes())?;
            Ok(token)
        })
        .await
        .map_err(files)?;
        self.faults.reached("session.engine_listening").await;
        remove_file(socket).map_err(files)?;
        let listener = tokio::net::UnixListener::bind(socket).map_err(files)?;
        platform::chown(socket, wanted.user, wanted.group).map_err(files)?;
        platform::set_mode(socket, 0o600).map_err(files)?;
        let on = Arc::new(OnEngine {
            engine: self.engine.clone(),
            machine: self.machine.clone(),
            session_id: id.to_owned(),
            network: self.session_name(id),
            subnet: wanted.subnet,
            output: self.output(),
            share: Mutex::new((wanted.memory_mib, wanted.cpu_millicores)),
        });
        let engine = SessionEngine::new(id, &token, wanted.max, Arc::clone(&on) as Arc<dyn SessionContainers>);
        let task = tokio::spawn(serve(Listener::Unix(listener), Arc::clone(&engine)));
        self.engines.borrow_mut().insert(id.to_owned(), Served { task, engine, on });
        Ok(())
    }

    /// Gives each container of the session `share` where it has another.
    async fn resize_containers(&self, id: &str, (memory_mib, cpu_millicores): (u64, u64)) -> Result<(), EngineError> {
        let of_session = filters(&json!({ "label": [
            format!("{MACHINE_LABEL}={}", self.machine),
            format!("{SESSION_LABEL}={id}"),
            format!("{ROLE_LABEL}={CONTAINER_ROLE}"),
        ] }));
        let listed: Vec<Value> = self.engine.get(&format!("/containers/json?all=1&filters={of_session}")).await?;
        let (memory, cpus) = (memory_mib.saturating_mul(MIB), cpu_millicores.saturating_mul(1_000_000));
        for container in listed.iter().filter_map(|listed| listed["Id"].as_str()) {
            let inspected: Value = match self.engine.get(&format!("/containers/{container}/json")).await {
                Ok(inspected) => inspected,
                Err(error) if error.is(StatusCode::NOT_FOUND) => continue,
                Err(error) => return Err(error.into()),
            };
            let host = &inspected["HostConfig"];
            if (host["Memory"].as_u64(), host["NanoCpus"].as_u64()) == (Some(memory), Some(cpus)) {
                continue;
            }
            let body = json!({ "Memory": memory, "MemorySwap": memory, "NanoCpus": cpus });
            match self.engine.post(&format!("/containers/{container}/update"), Some(&body)).await {
                Ok(_) => {}
                Err(error) if error.is(StatusCode::NOT_FOUND) => {}
                Err(error) => return Err(error.into()),
            }
        }
        Ok(())
    }

    /// What an app's runs reach the session's engine by, while it is served.
    pub(super) fn container_values(&self, id: &str) -> Vec<(String, String)> {
        let engines = self.engines.borrow();
        let Some(served) = engines.get(id) else { return Vec::new() };
        vec![
            (URL_VARIABLE.to_owned(), format!("unix://{ENGINE_AT}/{SOCKET}")),
            (TOKEN_VARIABLE.to_owned(), served.engine.token().to_owned()),
        ]
    }

    /// The session's engine is no longer served; its containers go with the session's others.
    pub(super) fn end_containers(&self, id: &str) {
        drop(self.engines.borrow_mut().remove(id));
        self.container_shares.borrow_mut().remove(id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn on_engine() -> OnEngine {
        OnEngine {
            engine: Engine::at(Path::new("/nowhere")),
            machine: "m_1".to_owned(),
            session_id: "k3x9q2".to_owned(),
            network: "telo-m_1-session-k3x9q2".to_owned(),
            subnet: "10.214.0.64/27".parse().unwrap(),
            output: json!({ "Type": "local", "Config": { "max-size": "10m", "max-file": "3" } }),
            share: Mutex::new((256, 125)),
        }
    }

    #[test]
    fn a_session_container_is_a_sibling_on_its_network_with_no_privilege_its_share_and_its_labels() {
        let spec = ContainerSpec {
            image: "postgres:16".to_owned(),
            cmd: None,
            entrypoint: None,
            env: vec!["POSTGRES_PASSWORD=secret".to_owned()],
            user: None,
            ports: vec![5432],
            labels: [("run.telo.session".to_owned(), "k3x9q2".to_owned())].into(),
            bound: vec![5432],
        };
        let body = on_engine().create_body(&spec, Ipv4Addr::new(10, 214, 0, 76));
        assert_eq!((&body["Image"], body.get("User"), body.get("Cmd")), (&json!("postgres:16"), None, None));
        assert_eq!(
            body["Labels"],
            json!({
                "run.telo.session": "k3x9q2",
                "deploy.telo.run/machine": "m_1",
                "deploy.telo.run/session": "k3x9q2",
                "deploy.telo.run/role": "session-container",
                "deploy.telo.run/bound-ports": "5432",
            })
        );
        assert_eq!(
            body["HostConfig"],
            json!({
                "NetworkMode": "telo-m_1-session-k3x9q2",
                "Privileged": false,
                "CapDrop": ["ALL"],
                "CapAdd": ["CHOWN", "DAC_OVERRIDE", "FOWNER", "FSETID", "KILL", "NET_BIND_SERVICE", "SETFCAP", "SETGID", "SETPCAP", "SETUID", "SYS_CHROOT"],
                "SecurityOpt": ["no-new-privileges"],
                "PidsLimit": 4096,
                "IpcMode": "private",
                "RestartPolicy": { "Name": "no" },
                "LogConfig": { "Type": "local", "Config": { "max-size": "10m", "max-file": "3" } },
                "Memory": 256 * MIB,
                "MemorySwap": 256 * MIB,
                "NanoCpus": 125_000_000,
            })
        );
        assert_eq!(body["NetworkingConfig"]["EndpointsConfig"]["telo-m_1-session-k3x9q2"]["IPAMConfig"]["IPv4Address"], "10.214.0.76");
    }

    #[test]
    fn a_container_is_the_session_s_only_by_the_agent_s_labels_and_shows_none_of_them() {
        let on = on_engine();
        let inspected = json!({
            "Id": "c0ffee",
            "Config": {
                "Image": "postgres:16",
                "ExposedPorts": { "5432/tcp": {}, "9187/tcp": {} },
                "Labels": {
                    "acme.role": "db", "run.telo.session": "k3x9q2", "deploy.telo.run/machine": "m_1",
                    "deploy.telo.run/session": "k3x9q2", "deploy.telo.run/role": "session-container",
                    "deploy.telo.run/bound-ports": "5432",
                },
            },
            "State": { "Running": true, "Status": "running", "ExitCode": 0 },
            "NetworkSettings": { "Networks": { "telo-m_1-session-k3x9q2": { "IPAddress": "10.214.0.76" } } },
        });
        let container = on.container(&inspected);
        assert_eq!(container.session.as_deref(), Some("k3x9q2"));
        assert_eq!(container.labels, [("acme.role".to_owned(), "db".to_owned()), ("run.telo.session".to_owned(), "k3x9q2".to_owned())].into());
        assert_eq!((container.ports, container.bound, container.state), (vec![5432, 9187], vec![5432], ContainerState::Running));
        assert_eq!(container.address, Some("10.214.0.76".parse().unwrap()));
        // The session's front carries its session label, and is no container of it.
        let mut front = inspected.clone();
        front["Config"]["Labels"]["deploy.telo.run/role"] = json!("session-front");
        assert_eq!(on.container(&front).session, None);
    }
}
