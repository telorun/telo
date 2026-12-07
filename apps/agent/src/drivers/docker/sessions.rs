//! A session's workload as containers, on a network of its own with its session's range, isolated as an
//! environment's instances are (the same confinement, the engine keeping networks apart, the agent's packet
//! filter around the pool): the workspace container `telo-<machine>-session-<id>`, whose one process is the
//! session's front, and one slot container `telo-<machine>-session-<id>-<slot>` per app and for the session agent,
//! each the session supervisor's slot role in the image of the runtime its runs run on, which the front drives over
//! the slot protocol. Each binds the supervisor the session's front was made with (`<state>/sessions/<id>/docker/
//! supervisor`), so its slots speak what its front speaks for the front's whole life, and the session's storage;
//! an app's slot binds its session's container engine directory too (`session_containers.rs`). No Node twin.

use std::net::{Ipv4Addr, SocketAddr};
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::{json, Map, Value};
use telo_sessions::slot::supervisor_config::{LISTEN_VARIABLE, TOKEN_VARIABLE};
use telorun_http_transport::http::StatusCode;

use super::containers::end_of;
use super::engine::{encoded, filters, unless_gone, Called};
use super::session_containers::ENGINE_AT;
use super::{bind, confined, Docker, MACHINE_LABEL, ROLE_LABEL};
use crate::bounds::{ENGINE_IDLE, INSTANCE_PROCESSES, OUTPUT_FILES, OUTPUT_FILE_MIB, SESSION_STOP_SECONDS};
use crate::files::{blocking, private_directory, remove_file, remove_tree};
use crate::machine::instances::{
    ContainersWanted, Done, EngineError, SeenSlot, SeenState, SessionSlots, SessionUnitSpec, SessionUnits, SlotUnitSpec,
    SESSION_STATE_AT, SESSION_WORKSPACE_AT,
};
use crate::machine::subnets::Subnet;

/// What a session's containers and network are told by.
pub const SESSION_LABEL: &str = "deploy.telo.run/session";
pub const SLOT_LABEL: &str = "deploy.telo.run/slot";
pub const FRONT_ROLE: &str = "session-front";
pub const SLOT_ROLE: &str = "session-slot";
pub const SESSION_NETWORK_ROLE: &str = "session-network";
/// Where every container of a session has the supervisor.
const SUPERVISOR_AT: &str = "/runtime/supervisor";
const MIB: u64 = 1024 * 1024;

/// The image a session's front runs in where none is given: one empty layer, no time in it, so one architecture
/// is one image. Everything the front runs is bound into it.
fn empty_image(architecture: &str) -> (Vec<u8>, Vec<u8>, String) {
    let layer = vec![0; 1024];
    let digest = aws_lc_rs::digest::digest(&aws_lc_rs::digest::SHA256, &layer);
    let diff_id = format!("sha256:{}", crate::machine::caddy::proxy_files::hex(digest.as_ref()));
    let config = json!({
        "architecture": architecture,
        "os": "linux",
        "config": { "WorkingDir": "/" },
        "rootfs": { "type": "layers", "diff_ids": [diff_id] },
    });
    (config.to_string().into_bytes(), layer, diff_id)
}

fn variables(environment: &[(String, String)]) -> Vec<String> {
    environment.iter().map(|(name, value)| format!("{name}={value}")).collect()
}

fn engine(error: std::io::Error) -> EngineError {
    EngineError::Unavailable(format!("a session's files cannot be written: {error}"))
}

/// The value of a variable of a container's environment, as the engine shows it.
fn variable<'a>(config: &'a Value, name: &str) -> Option<&'a str> {
    let all = config["Env"].as_array()?;
    all.iter().filter_map(Value::as_str).find_map(|pair| pair.strip_prefix(name)?.strip_prefix('='))
}

impl Docker {
    pub(super) fn session_name(&self, id: &str) -> String {
        format!("telo-{}-session-{id}", self.machine)
    }

    fn slot_name(&self, id: &str, slot: &str) -> String {
        format!("{}-{slot}", self.session_name(id))
    }

    /// The files of a session's containers beside its storage: the supervisor its front was made with.
    pub(super) fn session_files(&self, id: &str) -> PathBuf {
        self.state.join("sessions").join(id).join("docker")
    }

    fn session_supervisor(&self, id: &str) -> PathBuf {
        self.session_files(id).join("supervisor")
    }

    pub(super) fn output(&self) -> Value {
        json!({ "Type": "local", "Config": { "max-size": format!("{OUTPUT_FILE_MIB}m"), "max-file": OUTPUT_FILES.to_string() } })
    }

    /// What confines one container of a session, on its network at `address`.
    fn session_host(&self, id: &str, memory_mib: u64, cpu_millicores: u64, mounts: Vec<Value>) -> Value {
        let mut host = confined(memory_mib, cpu_millicores, INSTANCE_PROCESSES);
        host["NetworkMode"] = self.session_name(id).into();
        host["Mounts"] = mounts.into();
        host["LogConfig"] = self.output();
        host
    }

    fn endpoint(&self, id: &str, address: Ipv4Addr) -> Value {
        let mut endpoints = Map::new();
        endpoints.insert(self.session_name(id), json!({ "IPAMConfig": { "IPv4Address": address.to_string() } }));
        json!({ "EndpointsConfig": endpoints })
    }

    /// The workspace container: the front, as the session's user, on its address.
    pub fn front_container(&self, image: &str, spec: &SessionUnitSpec, supervisor: &Path) -> Value {
        let workspace = spec.storage.join("workspace");
        let mounts = vec![bind(supervisor, SUPERVISOR_AT, false), bind(&workspace, SESSION_WORKSPACE_AT, true)];
        json!({
            "Image": image,
            "Entrypoint": [SUPERVISOR_AT],
            "Cmd": ["supervisor", "front", "--workspace", SESSION_WORKSPACE_AT],
            "Env": variables(&spec.environment),
            "User": format!("{}:{}", spec.user, spec.group),
            "WorkingDir": SESSION_WORKSPACE_AT,
            "Hostname": spec.id,
            "StopTimeout": SESSION_STOP_SECONDS,
            "Healthcheck": { "Test": ["NONE"] },
            "Labels": { MACHINE_LABEL: self.machine, ROLE_LABEL: FRONT_ROLE, SESSION_LABEL: spec.id },
            "HostConfig": self.session_host(&spec.id, spec.memory_mib, spec.cpu_millicores, mounts),
            "NetworkingConfig": self.endpoint(&spec.id, spec.address),
        })
    }

    /// A slot container: the supervisor's slot role in its runtime's image, listening on its address for the
    /// front alone, as the session's user, with the session's workspace and state, and an app's with where its
    /// session's container engine is reached.
    pub fn slot_container(&self, spec: &SlotUnitSpec, supervisor: &Path) -> Value {
        let mut mounts = vec![
            bind(supervisor, SUPERVISOR_AT, false),
            bind(&spec.storage.join("workspace"), SESSION_WORKSPACE_AT, true),
            bind(&spec.storage.join("state"), SESSION_STATE_AT, true),
        ];
        if spec.engine {
            mounts.push(bind(&self.engine_directory(&spec.session_id), ENGINE_AT, true));
        }
        let listen = SocketAddr::new(Ipv4Addr::UNSPECIFIED.into(), spec.port);
        let environment = [(LISTEN_VARIABLE.to_owned(), listen.to_string()), (TOKEN_VARIABLE.to_owned(), spec.token.clone())];
        json!({
            "Image": spec.runtime,
            "Entrypoint": [SUPERVISOR_AT],
            "Cmd": ["supervisor", "--workspace", SESSION_WORKSPACE_AT],
            "Env": variables(&environment),
            "User": format!("{}:{}", spec.user, spec.group),
            "WorkingDir": SESSION_WORKSPACE_AT,
            "Hostname": spec.name,
            "StopTimeout": SESSION_STOP_SECONDS,
            "Healthcheck": { "Test": ["NONE"] },
            "Labels": {
                MACHINE_LABEL: self.machine,
                ROLE_LABEL: SLOT_ROLE,
                SESSION_LABEL: spec.session_id,
                SLOT_LABEL: spec.name,
            },
            "HostConfig": self.session_host(&spec.session_id, spec.memory_mib, spec.cpu_millicores, mounts),
            "NetworkingConfig": self.endpoint(&spec.session_id, spec.address),
        })
    }

    async fn front_image(&self) -> Result<String, EngineError> {
        if let Some(given) = &self.session_image {
            return Ok(given.clone());
        }
        let (config, layer, diff_id) = empty_image(self.images.architecture());
        let image = self.images.hold_built(config, layer, diff_id).await.map_err(|error| EngineError::Unavailable(error.why().to_owned()))?;
        self.keep_image(&image);
        Ok(image)
    }

    async fn inspected(&self, name: &str) -> Called<Option<Value>> {
        match self.engine.get(&format!("/containers/{}/json", encoded(name))).await {
            Ok(inspected) => Ok(Some(inspected)),
            Err(error) if error.is(StatusCode::NOT_FOUND) => Ok(None),
            Err(error) => Err(error),
        }
    }

    /// The containers of a session there are, its front's and its slots', by their names.
    async fn session_containers(&self, id: &str) -> Called<Vec<String>> {
        let of_session = json!({ "label": [format!("{MACHINE_LABEL}={}", self.machine), format!("{SESSION_LABEL}={id}")] });
        let containers: Vec<Value> = self.engine.get(&format!("/containers/json?all=1&filters={}", filters(&of_session))).await?;
        let names = containers.iter().filter_map(|container| container["Names"][0].as_str());
        Ok(names.map(|name| name.trim_start_matches('/').to_owned()).collect())
    }

    /// Asks a container to end, the engine ending it after its grace, and removes it.
    async fn end_container(&self, name: &str) -> Called<()> {
        let within = ENGINE_IDLE + Duration::from_secs(SESSION_STOP_SECONDS);
        let path = format!("/containers/{}/stop?t={SESSION_STOP_SECONDS}", encoded(name));
        match self.engine.post_within(&path, None, within).await {
            Ok(_) => {}
            Err(error) if error.is(StatusCode::NOT_FOUND) || error.is(StatusCode::NOT_MODIFIED) => {}
            Err(error) => return Err(error),
        }
        self.engine.remove_container(name).await
    }

    async fn session_network(&self, id: &str, subnet: Subnet) -> Called<()> {
        let name = self.session_name(id);
        let found: Called<Value> = self.engine.get(&format!("/networks/{}", encoded(&name))).await;
        match found {
            Ok(network) => {
                let ranges: Vec<Subnet> = network["IPAM"]["Config"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|config| config["Subnet"].as_str()?.parse().ok())
                    .collect();
                if ranges == [subnet] {
                    return Ok(());
                }
                unless_gone(self.engine.delete(&format!("/networks/{}", encoded(&name))).await)?;
            }
            Err(error) if error.is(StatusCode::NOT_FOUND) => {}
            Err(error) => return Err(error),
        }
        self.make_network(&name, subnet, false, (SESSION_LABEL, id), SESSION_NETWORK_ROLE).await
    }

    /// Puts this release's supervisor where the session's containers bind it, for the life of its front.
    async fn place_supervisor(&self, id: &str, supervisor: &Path) -> Result<PathBuf, EngineError> {
        let (directory, placed, from) = (self.session_files(id), self.session_supervisor(id), supervisor.to_owned());
        let at = placed.clone();
        blocking(move || {
            private_directory(&directory)?;
            remove_file(&at)?;
            // A link where both are on one filesystem; a copy otherwise.
            if std::fs::hard_link(&from, &at).is_err() {
                use std::os::unix::fs::PermissionsExt;
                std::fs::copy(&from, &at)?;
                std::fs::set_permissions(&at, std::fs::Permissions::from_mode(0o755))?;
            }
            Ok(())
        })
        .await
        .map_err(engine)?;
        Ok(placed)
    }

    async fn start_front(&self, spec: &SessionUnitSpec) -> Result<(), EngineError> {
        let name = self.session_name(&spec.id);
        if self.inspected(&name).await?.is_some_and(|inspected| inspected["State"]["Running"] == true) {
            return Ok(());
        }
        // What an earlier workload of it left, its slots with it: they speak its front's supervisor.
        for container in self.session_containers(&spec.id).await? {
            self.engine.remove_container(&container).await?;
        }
        self.session_network(&spec.id, spec.subnet).await?;
        let supervisor = self.place_supervisor(&spec.id, &spec.supervisor).await?;
        let image = self.front_image().await?;
        let body = self.front_container(&image, spec, &supervisor);
        self.engine.post(&format!("/containers/create?name={}", encoded(&name)), Some(&body)).await?;
        if let Err(error) = self.engine.post(&format!("/containers/{}/start", encoded(&name)), None).await {
            // What does not start has no part in the next try.
            self.engine.remove_container(&name).await?;
            return Err(error.into());
        }
        Ok(())
    }

    fn state_of(inspected: &Value) -> SeenState {
        let state = &inspected["State"];
        match (state["Running"].as_bool(), state["Status"].as_str()) {
            (Some(true), _) => SeenState::Running,
            (_, Some("created")) => SeenState::Made,
            _ => SeenState::Ended(end_of(state)),
        }
    }

    async fn seen_front(&self, id: &str) -> Result<Option<SeenState>, EngineError> {
        Ok(self.inspected(&self.session_name(id)).await?.as_ref().map(Self::state_of))
    }

    /// Ends a session's front (which stops its runs, with their grace) and then its slots, removes them, its
    /// network and the files of its containers; its storage stays.
    async fn forget_session(&self, id: &str) -> Result<(), EngineError> {
        // Nothing more is created; what was is removed with the session's other containers.
        self.end_containers(id);
        let front = self.session_name(id);
        self.end_container(&front).await?;
        for container in self.session_containers(id).await? {
            self.end_container(&container).await?;
        }
        unless_gone(self.engine.delete(&format!("/networks/{}", encoded(&front))).await)?;
        let files = self.session_files(id);
        blocking(move || remove_tree(&files)).await.map_err(engine)
    }

    async fn sessions_there(&self) -> Result<Vec<(String, Subnet)>, EngineError> {
        let networks: Vec<Value> = self.engine.get(&format!("/networks?filters={}", filters(&self.of_ours(Some(SESSION_NETWORK_ROLE))))).await?;
        let mut there = Vec::new();
        for network in networks {
            // The list leaves out the ranges.
            let inspected: Called<Value> = self.engine.get(&format!("/networks/{}", network["Id"].as_str().unwrap_or_default())).await;
            let inspected = match inspected {
                Ok(inspected) => inspected,
                Err(error) if error.is(StatusCode::NOT_FOUND) => continue,
                Err(error) => return Err(error.into()),
            };
            let Some(id) = inspected["Labels"][SESSION_LABEL].as_str() else { continue };
            let configured = inspected["IPAM"]["Config"].as_array().into_iter().flatten();
            let subnet = configured.filter_map(|config| config["Subnet"].as_str()?.parse::<Subnet>().ok()).next();
            if let Some(subnet) = subnet {
                there.push((id.to_owned(), subnet));
            }
        }
        Ok(there)
    }

    /// A slot container as the engine has it; one made otherwise than this driver makes them is told as ended,
    /// so it is made anew.
    fn seen_slot(&self, id: &str, inspected: &Value) -> Option<SeenSlot> {
        let name = inspected["Config"]["Labels"][SLOT_LABEL].as_str()?.to_owned();
        let config = &inspected["Config"];
        let (user, group) = config["User"].as_str().and_then(|user| user.split_once(':')).unwrap_or_default();
        let network = &inspected["NetworkSettings"]["Networks"][self.session_name(id)];
        let address = network["IPAMConfig"]["IPv4Address"].as_str().or(network["IPAddress"].as_str());
        let listen = variable(config, LISTEN_VARIABLE).and_then(|listen| listen.parse::<SocketAddr>().ok());
        let host = &inspected["HostConfig"];
        let engine_directory = self.engine_directory(id).display().to_string();
        let mounts = host["Mounts"].as_array().into_iter().flatten();
        let engine = mounts.into_iter().any(|mount| {
            mount["Target"].as_str() == Some(ENGINE_AT) && mount["Source"].as_str() == Some(engine_directory.as_str())
        });
        let mut state = Self::state_of(inspected);
        let (Some(address), Some(listen), Some(token), Ok(user), Ok(group)) =
            (address.and_then(|address| address.parse().ok()), listen, variable(config, TOKEN_VARIABLE), user.parse(), group.parse())
        else {
            state = SeenState::Ended(end_of(&inspected["State"]));
            return Some(SeenSlot {
                name,
                runtime: String::new(),
                state,
                user: 0,
                group: 0,
                address: Ipv4Addr::UNSPECIFIED,
                port: 0,
                token: String::new(),
                memory_mib: 0,
                cpu_millicores: 0,
                engine,
            });
        };
        Some(SeenSlot {
            name,
            runtime: config["Image"].as_str().unwrap_or_default().to_owned(),
            state,
            user,
            group,
            address,
            port: listen.port(),
            token: token.to_owned(),
            memory_mib: host["Memory"].as_u64().unwrap_or_default() / MIB,
            cpu_millicores: host["NanoCpus"].as_u64().unwrap_or_default() / 1_000_000,
            engine,
        })
    }

    async fn slots_seen(&self, id: &str) -> Result<Vec<SeenSlot>, EngineError> {
        let mut seen = Vec::new();
        for container in self.session_containers(id).await? {
            let Some(inspected) = self.inspected(&container).await? else { continue };
            if inspected["Config"]["Labels"][ROLE_LABEL].as_str() != Some(SLOT_ROLE) {
                continue;
            }
            seen.extend(self.seen_slot(id, &inspected));
        }
        Ok(seen)
    }

    async fn start_slot(&self, spec: &SlotUnitSpec) -> Result<(), EngineError> {
        let supervisor = self.session_supervisor(&spec.session_id);
        if !supervisor.is_file() {
            return Err(EngineError::Refused("the supervisor its front was made with is gone".to_owned()));
        }
        let name = self.slot_name(&spec.session_id, &spec.name);
        // One a try before this one left.
        self.engine.remove_container(&name).await?;
        let body = self.slot_container(spec, &supervisor);
        self.engine.post(&format!("/containers/create?name={}", encoded(&name)), Some(&body)).await?;
        if let Err(error) = self.engine.post(&format!("/containers/{}/start", encoded(&name)), None).await {
            self.engine.remove_container(&name).await?;
            return Err(error.into());
        }
        Ok(())
    }

    async fn resize_slot(&self, id: &str, slot: &str, memory_mib: u64, cpu_millicores: u64) -> Result<(), EngineError> {
        let memory = memory_mib.saturating_mul(MIB);
        let body = json!({ "Memory": memory, "MemorySwap": memory, "NanoCpus": cpu_millicores.saturating_mul(1_000_000) });
        let path = format!("/containers/{}/update", encoded(&self.slot_name(id, slot)));
        Ok(self.engine.post(&path, Some(&body)).await.map(drop)?)
    }
}

impl SessionUnits for Docker {
    fn start<'a>(&'a self, spec: &'a SessionUnitSpec) -> Done<'a, ()> {
        Box::pin(self.start_front(spec))
    }

    fn seen<'a>(&'a self, id: &'a str) -> Done<'a, Option<SeenState>> {
        Box::pin(self.seen_front(id))
    }

    fn stop<'a>(&'a self, id: &'a str) -> Done<'a, ()> {
        Box::pin(self.forget_session(id))
    }

    fn all(&self) -> Done<'_, Vec<(String, Subnet)>> {
        Box::pin(self.sessions_there())
    }

    fn runtime_inside<'a>(&'a self, _: &'a str) -> Done<'a, String> {
        // A slot runs in its runtime's own image, which has telo on its path.
        Box::pin(std::future::ready(Ok("telo".to_owned())))
    }

    fn slots(&self) -> Option<&dyn SessionSlots> {
        Some(self)
    }
}

impl SessionSlots for Docker {
    fn start<'a>(&'a self, spec: &'a SlotUnitSpec) -> Done<'a, ()> {
        Box::pin(self.start_slot(spec))
    }

    fn seen<'a>(&'a self, session_id: &'a str) -> Done<'a, Vec<SeenSlot>> {
        Box::pin(self.slots_seen(session_id))
    }

    fn resize<'a>(&'a self, session_id: &'a str, name: &'a str, memory_mib: u64, cpu_millicores: u64) -> Done<'a, ()> {
        Box::pin(self.resize_slot(session_id, name, memory_mib, cpu_millicores))
    }

    fn remove<'a>(&'a self, session_id: &'a str, name: &'a str) -> Done<'a, ()> {
        Box::pin(async move { Ok(self.end_container(&self.slot_name(session_id, name)).await?) })
    }

    fn containers<'a>(&'a self, session_id: &'a str, wanted: &'a ContainersWanted) -> Done<'a, ()> {
        Box::pin(self.serve_containers(session_id, wanted))
    }

    fn container_values(&self, session_id: &str) -> Vec<(String, String)> {
        Docker::container_values(self, session_id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn docker() -> Docker {
        let engine = super::super::engine::Engine::at(Path::new("/nowhere"));
        let state = Path::new("/var/lib/telo-agent");
        Docker {
            images: super::super::images::Images::new(engine.clone(), "m_1", state, "amd64"),
            engine,
            socket: PathBuf::from("/nowhere"),
            machine: "m_1".to_owned(),
            state: state.to_owned(),
            relay: None,
            edge: Default::default(),
            uids: None,
            session_image: None,
            kept: Default::default(),
            swept: tokio::sync::mpsc::unbounded_channel().0,
            engines: Default::default(),
            container_shares: Default::default(),
            faults: Default::default(),
        }
    }

    fn mounts(container: &Value) -> Vec<(String, String, bool)> {
        let all = container["HostConfig"]["Mounts"].as_array().unwrap().iter();
        all.map(|mount| (mount["Source"].as_str().unwrap().to_owned(), mount["Target"].as_str().unwrap().to_owned(), mount["ReadOnly"] == true))
            .collect()
    }

    #[test]
    fn a_session_s_front_and_its_slots_are_confined_containers_on_its_network_with_its_storage() {
        let docker = docker();
        let storage = PathBuf::from("/var/lib/telo-agent/sessions/k3x9q2/storage");
        let supervisor = docker.session_supervisor("k3x9q2");
        assert_eq!(supervisor, Path::new("/var/lib/telo-agent/sessions/k3x9q2/docker/supervisor"));
        let front = SessionUnitSpec {
            id: "k3x9q2".to_owned(),
            user: 1_879_048_300,
            group: 1_879_048_300,
            subnet: "10.214.0.64/27".parse().unwrap(),
            address: Ipv4Addr::new(10, 214, 0, 66),
            storage: storage.clone(),
            supervisor: "/var/lib/telo-agent/supervisor/0.144.0".into(),
            environment: vec![("TELO_FRONT_TOKEN".to_owned(), "front-token".to_owned())],
            memory_mib: 128,
            cpu_millicores: 250,
        };
        let container = docker.front_container("telo-agent/m_1:e3b0", &front, &supervisor);
        assert_eq!(container["Image"], "telo-agent/m_1:e3b0");
        assert_eq!(container["Entrypoint"], json!(["/runtime/supervisor"]));
        assert_eq!(container["Cmd"], json!(["supervisor", "front", "--workspace", "/workspace"]));
        assert_eq!(container["Env"], json!(["TELO_FRONT_TOKEN=front-token"]));
        assert_eq!(container["User"], "1879048300:1879048300");
        assert_eq!(container["Labels"], json!({ "deploy.telo.run/machine": "m_1", "deploy.telo.run/role": "session-front", "deploy.telo.run/session": "k3x9q2" }));
        let host = &container["HostConfig"];
        assert_eq!((&host["ReadonlyRootfs"], &host["CapDrop"], &host["SecurityOpt"]), (&json!(true), &json!(["ALL"]), &json!(["no-new-privileges"])));
        assert_eq!((&host["Memory"], &host["MemorySwap"], &host["NanoCpus"]), (&json!(128 * MIB), &json!(128 * MIB), &json!(250_000_000)));
        assert_eq!((&host["NetworkMode"], &host["RestartPolicy"]["Name"]), (&json!("telo-m_1-session-k3x9q2"), &json!("no")));
        assert_eq!(
            container["NetworkingConfig"]["EndpointsConfig"]["telo-m_1-session-k3x9q2"]["IPAMConfig"]["IPv4Address"],
            "10.214.0.66"
        );
        assert_eq!(
            mounts(&container),
            [
                (supervisor.display().to_string(), "/runtime/supervisor".to_owned(), true),
                (storage.join("workspace").display().to_string(), "/workspace".to_owned(), false),
            ]
        );

        let slot = SlotUnitSpec {
            session_id: "k3x9q2".to_owned(),
            name: "app-shop".to_owned(),
            runtime: "telo-agent/m_1:5d41".to_owned(),
            user: 1000,
            group: 100,
            address: Ipv4Addr::new(10, 214, 0, 67),
            port: 61_100,
            token: "slot-token".to_owned(),
            storage: storage.clone(),
            memory_mib: 960,
            cpu_millicores: 375,
            engine: true,
        };
        let container = docker.slot_container(&slot, &supervisor);
        assert_eq!(container["Image"], "telo-agent/m_1:5d41");
        assert_eq!(container["Cmd"], json!(["supervisor", "--workspace", "/workspace"]));
        assert_eq!(container["Env"], json!(["TELO_SUPERVISOR_LISTEN=0.0.0.0:61100", "TELO_SUPERVISOR_TOKEN=slot-token"]));
        assert_eq!(container["User"], "1000:100");
        assert_eq!(container["Labels"]["deploy.telo.run/role"], "session-slot");
        assert_eq!(container["Labels"]["deploy.telo.run/slot"], "app-shop");
        let host = &container["HostConfig"];
        assert_eq!((&host["Memory"], &host["NanoCpus"], &host["ReadonlyRootfs"]), (&json!(960 * MIB), &json!(375_000_000), &json!(true)));
        assert_eq!(
            container["NetworkingConfig"]["EndpointsConfig"]["telo-m_1-session-k3x9q2"]["IPAMConfig"]["IPv4Address"],
            "10.214.0.67"
        );
        assert_eq!(
            mounts(&container),
            [
                (supervisor.display().to_string(), "/runtime/supervisor".to_owned(), true),
                (storage.join("workspace").display().to_string(), "/workspace".to_owned(), false),
                (storage.join("state").display().to_string(), "/state".to_owned(), false),
                ("/var/lib/telo-agent/sessions/k3x9q2/docker/container-engine".to_owned(), "/runtime/container-engine".to_owned(), false),
            ]
        );
        // The session agent's slot is given no engine.
        let agent = docker.slot_container(&SlotUnitSpec { name: "agent".to_owned(), engine: false, ..slot }, &supervisor);
        assert!(mounts(&agent).iter().all(|(_, target, _)| target != "/runtime/container-engine"));

        // What the engine shows of it is read back: where it is reached and with what.
        let mut inspected = container.clone();
        inspected["Config"] = container.clone();
        inspected["State"] = json!({ "Running": true, "Status": "running" });
        inspected["NetworkSettings"] = json!({ "Networks": { "telo-m_1-session-k3x9q2": { "IPAMConfig": { "IPv4Address": "10.214.0.67" } } } });
        let seen = docker.seen_slot("k3x9q2", &inspected).unwrap();
        let read = (seen.name.as_str(), seen.runtime.as_str(), seen.user, seen.group, seen.address, seen.port, seen.token.as_str());
        assert_eq!(read, ("app-shop", "telo-agent/m_1:5d41", 1000, 100, Ipv4Addr::new(10, 214, 0, 67), 61_100, "slot-token"));
        assert_eq!((seen.state, seen.memory_mib, seen.cpu_millicores, seen.engine), (SeenState::Running, 960, 375, true));
    }

    #[test]
    fn the_front_s_own_image_is_one_empty_layer_and_one_architecture_one_image() {
        let (config, layer, diff_id) = empty_image("amd64");
        assert_eq!(empty_image("amd64"), (config.clone(), layer.clone(), diff_id.clone()));
        assert_eq!((layer.len(), layer.iter().all(|byte| *byte == 0)), (1024, true));
        assert_eq!(diff_id, "sha256:5f70bf18a086007016e948b04aed3b82103a36bea41755b6cddfaf10ace3c6ef");
        assert_ne!(empty_image("arm64").0, config);
    }
}
