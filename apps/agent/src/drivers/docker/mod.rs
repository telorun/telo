//! Docker: instances are containers of the engine at `/var/run/docker.sock`, on a network of their own per
//! environment, behind the machine's port (`machine/instances.rs`). Nothing here is known elsewhere. No Node
//! twin.

mod containers;
mod engine;
mod images;
mod networks;
mod output;
mod preparation;
mod proxy;
mod replacement;
mod router;
mod session_containers;
mod sessions;

use std::cell::RefCell;
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::rc::Rc;

use serde::Deserialize;
use serde_json::{json, Value};
use telo_agent_protocol::{
    Capacity, CheckResult, CheckStatus, EngineFacts, InstanceCapacity, MachineFacts, Platform, Runtime,
};
use tokio::sync::mpsc;
use tokio::time::sleep;

use self::engine::{filters, unless_gone, Engine, Lines, API};
use self::images::Images;
use crate::bounds::ENGINE_STREAM_IDLE;
use crate::control_plane::Backoff;
use crate::driver::{Opened, Registration, Replacement, Session, Surroundings};
use crate::error::Refusal;
use crate::machine::caddy::configuration::EdgeOptions;
use crate::machine::caddy::host::ProxyHost;
use crate::machine::caddy::CaddyEdge;
use crate::machine::closures::MaterialError;
use crate::machine::edge::Edge;
use crate::machine::file_ledger::FileLedger;
use crate::machine::instances::{
    Done, EngineError, Found, InstanceSpec, Instances, Names, OutputRange, PreparationEnd, PreparationSpec, RawOutput,
    Seen, SessionUnits, SessionsHonoured,
};
use crate::machine::nf_table::{NfTable, TABLE};
use crate::machine::owners::{UidRange, TELO_UIDS};
use crate::machine::packet_filter::{PacketFilter, Unfiltered};
use crate::machine::subnets::Subnet;
use crate::machine::router::RouterProgram;
use crate::machine::{Machine, MachineParts, RouterParts};
use crate::Work;

pub const REGISTRATION: Registration = Registration {
    name: "docker",
    probe: |replaced| Box::pin(probe(replaced)),
    open: |surroundings| Box::pin(open(surroundings)),
};

const SOCKET: &str = "/var/run/docker.sock";

/// What everything this driver makes is told by.
const MACHINE_LABEL: &str = "deploy.telo.run/machine";
const ROLE_LABEL: &str = "deploy.telo.run/role";
const ENVIRONMENT_LABEL: &str = "deploy.telo.run/environment";
const DEPLOYMENT_LABEL: &str = "deploy.telo.run/deployment";
const INSTANCE_LABEL: &str = "deploy.telo.run/instance";
const PREPARATION_LABEL: &str = "deploy.telo.run/preparation";
/// Of a network of the control plane's own, whoever made it.
const CONTROL_PLANE_ROLE: &str = "control-plane";

const REQUIREMENTS: [&str; 4] = [
    "Linux with cgroup v2 and nf_tables with NAT.",
    "Docker Engine with API 1.45 or newer (Docker 26), in its ordinary mode: neither rootless nor with remapped users.",
    "The agent holds the engine's socket, runs as root on the machine's own network, and has CAP_NET_ADMIN.",
    "/var/lib/telo-agent, at that same path in the agent's container.",
];

struct Docker {
    engine: Engine,
    /// Where the engine is asked.
    socket: PathBuf,
    images: Images,
    machine: String,
    state: PathBuf,
    /// The program run as a relay; this one, where it is not given.
    relay: Option<PathBuf>,
    edge: EdgeOptions,
    /// The uids its workloads take.
    uids: Option<UidRange>,
    /// The image sessions' fronts run in; one of nothing but what is bound into it, where it is not given.
    session_image: Option<String>,
    /// Images that are kept though no version is made of them.
    kept: RefCell<BTreeSet<String>>,
    /// What is to be removed.
    swept: mpsc::UnboundedSender<Sweep>,
    /// The container engine of each session it is served to, and the share its containers were last given.
    engines: RefCell<BTreeMap<String, session_containers::Served>>,
    container_shares: RefCell<BTreeMap<String, (u64, u64)>>,
    faults: crate::driver::Faults,
}

/// Something whose use ended.
enum Sweep {
    /// Everything of one preparation.
    Preparation(String),
    Container(String),
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Version {
    version: String,
    api_version: String,
    os: String,
    arch: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "PascalCase", default)]
#[derive(Default)]
struct Info {
    name: String,
    operating_system: String,
    kernel_version: String,
    #[serde(rename = "NCPU")]
    cpus: u64,
    mem_total: u64,
    memory_limit: bool,
    cpu_cfs_quota: bool,
    pids_limit: bool,
    cgroup_version: String,
    security_options: Vec<String>,
    plugins: Plugins,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "PascalCase", default)]
struct Plugins {
    log: Vec<String>,
    network: Vec<String>,
}

/// Whether an API version, `1.45`, is at least this driver's.
fn speaks(version: &str) -> bool {
    let number = |text: &str| {
        let (major, minor) = text.split_once('.')?;
        Some((major.parse::<u32>().ok()?, minor.parse::<u32>().ok()?))
    };
    number(version) >= number(API) && number(version).is_some()
}

/// The engine, where it is one this driver runs on.
async fn connect(surroundings: &Surroundings) -> Result<Rc<Docker>, Refusal> {
    let Surroundings { state, machine, replaced, .. } = surroundings;
    let socket = replaced.engine.clone().unwrap_or_else(|| PathBuf::from(SOCKET));
    let engine = Engine::at(&socket);
    let version: Version = engine.get_unversioned("/version").await.map_err(|error| {
        let why = EngineError::from(error);
        Refusal::other(format!("the Docker engine at {} cannot be asked: {why}", socket.display()))
    })?;
    if !speaks(&version.api_version) {
        return Err(Refusal::other(format!(
            "the engine speaks API {}; {API} is the least that is needed",
            version.api_version
        )));
    }
    if version.os != "linux" {
        return Err(Refusal::other(format!("the engine runs {} containers; linux ones are needed", version.os)));
    }
    let (swept, sweeps) = mpsc::unbounded_channel();
    let docker = Rc::new(Docker {
        images: Images::new(engine.clone(), machine, state, &version.arch),
        engine,
        socket,
        machine: machine.clone(),
        state: state.clone(),
        relay: replaced.relay.clone(),
        edge: replaced.edge_options.clone(),
        uids: (!replaced.own_user).then_some(TELO_UIDS),
        session_image: replaced.session_image.clone(),
        kept: RefCell::default(),
        swept,
        engines: RefCell::default(),
        container_shares: RefCell::default(),
        faults: replaced.faults.clone(),
    });
    tokio::task::spawn_local(preparation::sweep(Rc::downgrade(&docker), sweeps));
    Ok(docker)
}

/// What the engine here is, or why there is none: the line `enroll` shows.
async fn probe(replaced: crate::driver::Replaced) -> Result<String, String> {
    let socket = replaced.engine.unwrap_or_else(|| PathBuf::from(SOCKET));
    let version: Version = Engine::at(&socket)
        .get_unversioned("/version")
        .await
        .map_err(|_| format!("no Docker Engine at {}", socket.display()))?;
    if !speaks(&version.api_version) {
        return Err(format!("the engine speaks API {}, and {API} is the least that is needed", version.api_version));
    }
    if version.os != "linux" {
        return Err(format!("the engine runs {} containers; linux ones are needed", version.os));
    }
    Ok(format!("Docker {}, API {}", version.version, version.api_version))
}

pub async fn open_proxy_host(surroundings: Surroundings) -> Result<Rc<dyn ProxyHost>, Refusal> {
    Ok(connect(&surroundings).await?)
}

/// What finishes a purge from outside the agent's container: see `replacement::finish_teardown`.
pub async fn finish_teardown(after: &str, directory: &Path, replaced: &crate::driver::Replaced) -> Result<(), Refusal> {
    let socket = replaced.engine.clone().unwrap_or_else(|| PathBuf::from(SOCKET));
    replacement::finish_teardown(Engine::at(&socket), after, directory).await
}

async fn open(surroundings: Surroundings) -> Result<Opened, Refusal> {
    let docker = connect(&surroundings).await?;
    let Surroundings { state, config, replaced, .. } = surroundings;
    if !replaced.shared_engine {
        docker.refuse_another().await?;
    }
    let found = docker.find().await.map_err(|error| Refusal::other(error.why()))?;
    let edge: Rc<dyn Edge> = match &replaced.edge {
        Some(edge) => Rc::clone(edge),
        None => {
            let options = replaced.edge_options.clone();
            CaddyEdge::new(Rc::clone(&docker) as _, &state, Rc::clone(&config), options, replaced.faults.clone())
        }
    };
    let filter: Rc<dyn PacketFilter> = match replaced.open_network {
        true => Rc::new(Unfiltered),
        false => Rc::new(NfTable::named(replaced.table.as_deref().unwrap_or(TABLE))),
    };
    let docker_replacement = Rc::clone(&docker);
    let docker_router = Rc::clone(&docker);
    let parts = MachineParts {
        instances: docker,
        edge,
        state: state.clone(),
        config,
        faults: replaced.faults.clone(),
        found,
        filter,
        memory_mib: replaced.memory_mib,
        healthy_for: replaced.healthy_for.unwrap_or(crate::bounds::HEALTHY_FOR),
        copy_limits: Default::default(),
        supervisor: replaced.supervisor.clone(),
        router: Some(RouterParts {
            host: Rc::clone(&docker_router) as _,
            program: replaced.router.clone().or_else(RouterProgram::embedded),
            grace: replaced.edge_options.grace,
        }),
    };
    let replacement = docker_replacement.own().map(|own| Rc::new(own) as Rc<dyn Replacement>);
    Ok(Opened { driver: Machine::new(parts), ledger: Rc::new(FileLedger::new(&state)), replacement })
}

impl Docker {
    fn keep_image(&self, name: &str) {
        self.kept.borrow_mut().insert(name.to_owned());
    }

    fn of_ours(&self, role: Option<&str>) -> Value {
        let mut labels = vec![format!("{MACHINE_LABEL}={}", self.machine)];
        labels.extend(role.map(|role| format!("{ROLE_LABEL}={role}")));
        json!({ "label": labels })
    }

    /// Two agents on one engine would each take the other's for what nobody knows of.
    async fn refuse_another(&self) -> Result<(), Refusal> {
        let labelled = filters(&json!({ "label": [MACHINE_LABEL] }));
        let containers: Vec<Value> = self
            .engine
            .get(&format!("/containers/json?all=1&filters={labelled}"))
            .await
            .map_err(|error| Refusal::other(EngineError::from(error).why()))?;
        let another = containers.iter().any(|one| one["Labels"][MACHINE_LABEL].as_str() != Some(&self.machine));
        if another {
            return Err(Refusal::new(
                "machine_in_use",
                "another agent's instances run on this machine. `telo-agent teardown` of that one removes them.",
            ));
        }
        Ok(())
    }

    async fn info(&self) -> Result<Info, EngineError> {
        Ok(self.engine.get("/info").await?)
    }

    async fn watch_events(&self, ended: &dyn Fn(&str)) -> Result<(), EngineError> {
        let mut of_ours = self.of_ours(None);
        of_ours["type"] = json!(["container"]);
        of_ours["event"] = json!(["die"]);
        let path = format!("/events?filters={}", filters(&of_ours));
        let mut lines = Lines::of(self.engine.stream(&path, ENGINE_STREAM_IDLE).await?);
        while let Some(line) = lines.next().await {
            let event: Value = serde_json::from_slice(&line).unwrap_or_default();
            let attributes = &event["Actor"]["Attributes"];
            let of = match attributes[ROLE_LABEL].as_str() {
                Some("instance") => attributes[ENVIRONMENT_LABEL].as_str(),
                Some(sessions::FRONT_ROLE | sessions::SLOT_ROLE) => attributes[sessions::SESSION_LABEL].as_str(),
                _ => None,
            };
            if let Some(id) = of {
                ended(id);
            }
        }
        Ok(())
    }
}

/// The platform of an engine's architecture.
fn platform_of(architecture: &str) -> Platform {
    Platform { os: "linux".to_owned(), arch: architecture.to_owned(), libc: Some("gnu".to_owned()) }
}

impl Instances for Docker {
    fn describe(&self) -> (&'static str, &'static str, Vec<String>) {
        ("docker", "Docker", REQUIREMENTS.map(str::to_owned).to_vec())
    }

    fn find(&self) -> Done<'_, Found> {
        Box::pin(async {
            let version: Version = self.engine.get_unversioned("/version").await?;
            let info = self.info().await?;
            Ok(Found {
                engine: EngineFacts {
                    name: "Docker Engine".to_owned(),
                    version: version.version,
                    api_version: Some(version.api_version),
                },
                machine: MachineFacts { name: info.name, system: info.operating_system, kernel: info.kernel_version },
                platform: platform_of(&version.arch),
                capacity: Capacity {
                    cpu_millicores: info.cpus.saturating_mul(1000),
                    memory_mib: info.mem_total / (1024 * 1024),
                    instances: None,
                    instance: InstanceCapacity {
                        cpu_millicores: info.cpus.saturating_mul(1000),
                        memory_mib: info.mem_total / (1024 * 1024),
                    },
                },
            })
        })
    }

    fn check(&self) -> Work<'_, Vec<CheckResult>> {
        Box::pin(async {
            let result = |code: &str, passes: bool, has: &str, lacks: &str| CheckResult {
                code: code.to_owned(),
                status: if passes { CheckStatus::Pass } else { CheckStatus::Fail },
                message: if passes { has.to_owned() } else { lacks.to_owned() },
            };
            let version: Result<Version, _> = self.engine.get_unversioned("/version").await;
            let (version, info) = match (version, self.info().await) {
                (Ok(version), Ok(info)) => (version, info),
                (Err(error), _) => {
                    let why = EngineError::from(error);
                    return vec![result("engine_reachable", false, "", why.why())];
                }
                (_, Err(error)) => return vec![result("engine_reachable", false, "", error.why())],
            };
            let security = |name: &str| info.security_options.iter().any(|option| option.contains(name));
            vec![
                result("engine_reachable", true, "The engine answers.", ""),
                result(
                    "engine_api",
                    speaks(&version.api_version),
                    "The engine's API is new enough.",
                    &format!("The engine speaks API {}, and {API} is the least that is needed.", version.api_version),
                ),
                result(
                    "engine_linux",
                    version.os == "linux",
                    "The engine runs Linux containers.",
                    "The engine runs no Linux containers.",
                ),
                result(
                    "engine_cgroups",
                    info.cgroup_version == "2",
                    "The machine has cgroup v2.",
                    "The machine has no cgroup v2.",
                ),
                result(
                    "engine_limits",
                    info.memory_limit && info.cpu_cfs_quota && info.pids_limit,
                    "Memory, CPU and processes can be limited.",
                    "The kernel does not limit all of memory, CPU and processes.",
                ),
                result(
                    "engine_seccomp",
                    security("name=seccomp"),
                    "System calls are filtered.",
                    "The engine filters no system calls (seccomp).",
                ),
                result(
                    "engine_users",
                    !security("name=rootless") && !security("name=userns"),
                    "Containers have the machine's users.",
                    "The engine is rootless or remaps users, so volumes cannot be given to instances.",
                ),
                result(
                    "engine_output",
                    info.plugins.log.iter().any(|driver| driver == "local"),
                    "Output is kept by the engine's local log driver.",
                    "The engine has no local log driver.",
                ),
                result(
                    "engine_networks",
                    info.plugins.network.iter().any(|driver| driver == "bridge"),
                    "Networks of the machine's own can be made.",
                    "The engine has no bridge networks.",
                ),
            ]
        })
    }

    fn load_runtime<'a>(
        &'a self,
        session: &'a Session,
        runtime: &'a Runtime,
    ) -> Work<'a, Result<String, MaterialError>> {
        Box::pin(self.images.load(session, runtime))
    }

    fn runtime_name(&self, runtime: &Runtime) -> Option<String> {
        self.images.name(runtime)
    }

    fn retain_runtimes<'a>(&'a self, keep: &'a BTreeSet<String>) -> Done<'a, ()> {
        Box::pin(async move {
            let pinned = self.pinned_names();
            let keep = keep.iter().cloned().chain(pinned).chain(self.kept.borrow().clone()).collect();
            self.images.retain(&keep).await
        })
    }

    fn ensure_network<'a>(&'a self, names: &'a Names, subnet: Subnet) -> Done<'a, ()> {
        Box::pin(async move { Ok(self.network_of(names, subnet).await?) })
    }

    fn remove_network<'a>(&'a self, environment_id: &'a str) -> Done<'a, ()> {
        Box::pin(async move {
            let path = format!("/networks/{}", self.network_name(environment_id));
            Ok(unless_gone(self.engine.delete(&path).await)?)
        })
    }

    fn other_subnets(&self) -> Done<'_, Vec<Subnet>> {
        Box::pin(async { Ok(self.subnets(networks::Whose::Others).await?) })
    }

    fn control_plane_subnets(&self) -> Done<'_, Vec<Subnet>> {
        Box::pin(async { Ok(self.subnets(networks::Whose::ControlPlane).await?) })
    }

    fn create<'a>(&'a self, spec: &'a InstanceSpec) -> Done<'a, ()> {
        Box::pin(async move { Ok(self.create_instance(spec).await?) })
    }

    fn start<'a>(&'a self, id: &'a str) -> Done<'a, ()> {
        Box::pin(async move { Ok(self.start_instance(id).await?) })
    }

    fn stop<'a>(&'a self, id: &'a str, seconds: u64) -> Done<'a, ()> {
        Box::pin(async move { Ok(self.stop_instance(id, seconds).await?) })
    }

    fn remove<'a>(&'a self, id: &'a str) -> Done<'a, ()> {
        Box::pin(async move { Ok(self.remove_instance(id).await?) })
    }

    fn seen<'a>(&'a self, environment_id: Option<&'a str>) -> Done<'a, Vec<Seen>> {
        Box::pin(async move { Ok(self.instances_seen(environment_id).await?) })
    }

    fn watch(&self, ended: Rc<dyn Fn(&str)>) -> Work<'_, ()> {
        Box::pin(async move {
            let mut backoff = Backoff::default();
            loop {
                let began = tokio::time::Instant::now();
                let why = match self.watch_events(&*ended).await {
                    Ok(()) => "the engine ended its events".to_owned(),
                    Err(error) => error.why().to_owned(),
                };
                if began.elapsed() > crate::bounds::LONGEST_PAUSE {
                    backoff.reset();
                }
                tracing::warn!(why, "instances that end are noticed late for a moment");
                sleep(backoff.next(None)).await;
            }
        })
    }

    fn output<'a>(&'a self, id: &'a str, range: &'a OutputRange) -> Done<'a, mpsc::Receiver<RawOutput>> {
        Box::pin(async move { Ok(self.output_of(id, range).await?) })
    }

    fn prepare<'a>(&'a self, spec: &'a PreparationSpec) -> Done<'a, PreparationEnd> {
        Box::pin(self.run_preparation(spec))
    }

    fn clear_preparations(&self) -> Done<'_, ()> {
        Box::pin(async { Ok(self.clear(None).await?) })
    }

    fn teardown(&self) -> Done<'_, ()> {
        Box::pin(async {
            let of_ours = filters(&self.of_ours(None));
            let containers: Vec<Value> = self.engine.get(&format!("/containers/json?all=1&filters={of_ours}")).await?;
            for id in containers.iter().filter_map(|container| container["Id"].as_str()) {
                self.engine.remove_container(id).await?;
            }
            let networks: Vec<Value> = self.engine.get(&format!("/networks?filters={of_ours}")).await?;
            for id in networks.iter().filter_map(|network| network["Id"].as_str()) {
                unless_gone(self.engine.delete(&format!("/networks/{id}")).await)?;
            }
            self.images.retain(&BTreeSet::new()).await
        })
    }

    fn uids(&self) -> Option<UidRange> {
        self.uids
    }

    fn sessions(&self) -> Option<&dyn SessionUnits> {
        Some(self)
    }

    fn sessions_honoured(&self) -> SessionsHonoured {
        // Its sessions run as their own user, within their own resources, with session containers of their own.
        SessionsHonoured { user: true, resources: true, containers: true }
    }
}

/// What every container of ours is held to: nobody's rights, nothing to write but what it is given.
fn confined(memory_mib: u64, cpu_millicores: u64, processes: u64) -> Value {
    let memory = memory_mib.saturating_mul(1024 * 1024);
    json!({
        "ReadonlyRootfs": true,
        "CapDrop": ["ALL"],
        "SecurityOpt": ["no-new-privileges"],
        "Privileged": false,
        "Tmpfs": { "/tmp": "rw,exec,nosuid,nodev,mode=1777" },
        "Memory": memory,
        // No swap beside it.
        "MemorySwap": memory,
        "NanoCpus": cpu_millicores.saturating_mul(1_000_000),
        "PidsLimit": processes,
        "RestartPolicy": { "Name": "no" },
        "Init": false,
        "IpcMode": "private",
    })
}

fn bind(from: &Path, at: &str, writable: bool) -> Value {
    json!({
        "Type": "bind",
        "Source": from.display().to_string(),
        "Target": at,
        "ReadOnly": !writable,
        "BindOptions": { "Propagation": "rprivate" },
    })
}
