//! systemd: on a Linux machine without Docker, each instance is a transient unit, `telo-app-<instance>.service`,
//! in `telo-apps.slice`, with a root, a user and a network namespace of its own, on its environment's bridge
//! (`telo-net@<environment>.service`), confined by systemd's sandboxing, and run by the telo release's own
//! native executable; what it says is kept in its environment's journal namespace. Behind the machine's port
//! (`machine/instances.rs`); nothing here is known elsewhere. No Node twin.

mod commands;
mod edge;
mod journal;
mod network;
mod preparation;
mod probe;
mod programs;
mod replacement;
mod router;
mod sessions;
mod units;

use std::cell::RefCell;
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use telo_agent_protocol::{
    Capacity, CheckResult, EngineFacts, InstanceCapacity, MachineFacts, Platform, Runtime,
};
use tokio::sync::mpsc;

use self::commands::{output_of, run, Tools};
use self::edge::{SystemdProxy, ACME_PREFIX, EDGE_PREFIX};
use self::network::BRIDGE_PREFIX;
use self::preparation::PREP_PREFIX;
use self::replacement::OwnService;
use crate::machine::runtimes::Runtimes;
use self::units::{end_of, environment_file, instance_unit, namespace, Labels, Unit, UnitFiles, APP_PREFIX};
use crate::bounds::{ENGINE_IDLE, JOURNAL_NAMESPACE_MEMORY_MIB, UNIT_ENDS_EVERY};
use crate::driver::{Opened, Registration, Replaced, Replacement, Session, Surroundings};
use crate::error::Refusal;
use crate::files::{blocking, private_directory, read_bounded, remove_tree, write_private};
use crate::instants::now;
use crate::machine::closures::MaterialError;
use crate::machine::caddy::host::ProxyHost;
use crate::machine::caddy::CaddyEdge;
use crate::machine::edge::Edge;
use crate::machine::file_ledger::FileLedger;
use crate::machine::instances::{
    Done, EngineError, Forwarding, Found, InstanceSpec, Instances, Names, OutputRange, PreparationEnd,
    PreparationSpec, RawOutput, Seen, SeenState, SessionsHonoured,
};
use crate::machine::nf_table::{ForwardSwitch, NfTable, IP_FORWARD, TABLE};
use crate::machine::owners::{UidRange, Workload, TELO_UIDS};
use crate::machine::packet_filter::{PacketFilter, Unfiltered};
use crate::machine::subnets::Subnet;
use crate::machine::router::RouterProgram;
use crate::machine::{Machine, MachineParts, RouterParts};
use crate::Work;

pub const REGISTRATION: Registration = Registration {
    name: "systemd",
    probe: |replaced| Box::pin(probe(replaced)),
    open: |surroundings| Box::pin(open(surroundings)),
};

const REQUIREMENTS: [&str; 4] = [
    "Linux with systemd 252 or newer as its init, cgroup v2, glibc, amd64 or arm64.",
    "iproute2 (`ip`) and a kernel with nf_tables and its NAT.",
    "The agent runs as root on the machine itself, not in a container.",
    "/var/lib/telo-agent, whose path holds no space, `:`, `%`, `\"` or `\\`.",
];

/// What its output is kept in, as the target's `logs` capability tells it.
const OUTPUT_KEPT: &str = "Output is kept in a journal of each application's, 100 MiB for all its instances.";

struct Systemd {
    machine: String,
    state: PathBuf,
    tools: Tools,
    runtimes: Runtimes,
    uids: Option<UidRange>,
    architecture: String,
    found: probe::Found,
    /// The program run as a relay; this one, where it is not given.
    relay: Option<PathBuf>,
    /// What runs the edge's proxy and ACME client.
    proxy: Rc<SystemdProxy>,
    /// The instances whose end `watch` told.
    told: RefCell<BTreeSet<String>>,
}

/// What was recorded of an instance as it was made.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Record {
    environment_id: String,
    deployment_id: String,
    arguments: Vec<String>,
}

const RECORD_BYTES: u64 = 256 * 1024;

/// What this machine has for the driver, or why it has none: the line `enroll` shows.
async fn probe(replaced: Replaced) -> Result<String, String> {
    probe::look(&Tools::find(), &replaced).await.judged()
}

/// What runs the proxy here, for whoever tries the edge by itself.
pub async fn open_proxy_host(surroundings: Surroundings) -> Result<Rc<dyn ProxyHost>, Refusal> {
    let Surroundings { state, machine, replaced, .. } = surroundings;
    let tools = Tools::find();
    let found = probe::look(&tools, &replaced).await;
    found.judged().map_err(unavailable)?;
    let architecture = probe::architecture(&found.machine).unwrap_or_default();
    Ok(Rc::new(SystemdProxy::new(&machine, &state, tools, architecture, replaced.edge_options)))
}

fn unavailable(why: impl std::fmt::Display) -> Refusal {
    Refusal::new("driver_unavailable", format!("systemd is not usable here: {why}."))
}

async fn open(surroundings: Surroundings) -> Result<Opened, Refusal> {
    let Surroundings { state, machine, config, replaced } = surroundings;
    let tools = Tools::find();
    let found = probe::look(&tools, &replaced).await;
    found.judged().map_err(unavailable)?;
    let written = state.display().to_string();
    if written.chars().any(|character| character.is_whitespace() || ":%\"\\".contains(character)) {
        return Err(unavailable(format!("{written} holds a space, `:`, `%`, `\"` or `\\`, which no unit can name")));
    }
    let architecture = probe::architecture(&found.machine).unwrap_or_default().to_owned();
    let systemd_tools = tools.clone();
    let proxy = Rc::new(SystemdProxy::new(&machine, &state, tools.clone(), &architecture, replaced.edge_options.clone()));
    let edge: Rc<dyn Edge> = match &replaced.edge {
        Some(edge) => Rc::clone(edge),
        None => CaddyEdge::new(Rc::clone(&proxy) as _, &state, Rc::clone(&config), replaced.edge_options.clone(), replaced.faults.clone()),
    };
    let systemd = Rc::new(Systemd {
        runtimes: Runtimes::linux_gnu(&state, &architecture),
        machine: machine.clone(),
        state: state.clone(),
        tools,
        uids: (!replaced.own_user).then_some(TELO_UIDS),
        architecture: architecture.clone(),
        found,
        proxy,
        relay: replaced.relay.clone(),
        told: RefCell::default(),
    });
    systemd.refuse_another().await?;
    let facts = systemd.find().await.map_err(|error| Refusal::other(error.why()))?;
    let filter: Rc<dyn PacketFilter> = match replaced.open_network {
        true => Rc::new(Unfiltered),
        false => {
            let switch = ForwardSwitch { setting: IP_FORWARD.into(), record: state.join("ip-forward") };
            Rc::new(NfTable::named(replaced.table.as_deref().unwrap_or(TABLE)).switching(switch))
        }
    };
    let systemd_router = Rc::clone(&systemd);
    let parts = MachineParts {
        instances: systemd,
        edge,
        state: state.clone(),
        config: Rc::clone(&config),
        faults: replaced.faults.clone(),
        found: facts,
        filter,
        memory_mib: replaced.memory_mib,
        healthy_for: replaced.healthy_for.unwrap_or(crate::bounds::HEALTHY_FOR),
        copy_limits: Default::default(),
        supervisor: replaced.supervisor.clone(),
        router: Some(RouterParts {
            host: Rc::clone(&systemd_router) as _,
            program: replaced.router.clone().or_else(RouterProgram::embedded),
            grace: replaced.edge_options.grace,
        }),
    };
    // Run as a service of its own it has a successor; run by hand there is none.
    let replacement = OwnService::of(systemd_tools, &state, &architecture).map(|own| own as Rc<dyn Replacement>);
    Ok(Opened { driver: Machine::new(parts), ledger: Rc::new(FileLedger::new(&state)), replacement })
}

/// Whether what a program said is that the unit it was asked of is not there.
fn not_loaded(error: &EngineError) -> bool {
    ["not loaded", "not found", "No such"].iter().any(|said| error.why().contains(said))
}

fn running(active: &str) -> bool {
    matches!(active, "active" | "activating" | "deactivating" | "reloading")
}

impl Systemd {
    fn files(&self, id: &str) -> UnitFiles {
        UnitFiles(self.state.join("units").join(id))
    }

    fn record(&self, id: &str) -> Option<Record> {
        let bytes = read_bounded(&self.files(id).record(), RECORD_BYTES).ok()??;
        serde_json::from_slice(&bytes).ok()
    }

    /// The instances there are records of.
    fn recorded(&self) -> Vec<(String, Record)> {
        let entries = std::fs::read_dir(self.state.join("units")).into_iter().flatten().flatten();
        let ids = entries.filter_map(|entry| entry.file_name().to_str().map(str::to_owned));
        ids.filter_map(|id| Some((id.clone(), self.record(&id)?))).collect()
    }

    async fn listed(&self, pattern: &str) -> Result<Vec<String>, EngineError> {
        commands::listed(&self.tools, pattern).await
    }

    async fn shown(&self, units: &[String], properties: &[&str]) -> Result<BTreeMap<String, BTreeMap<String, String>>, EngineError> {
        commands::shown(&self.tools, units, properties).await
    }

    async fn active(&self, unit: &str) -> Result<bool, EngineError> {
        let shown = self.shown(&[unit.to_owned()], &["ActiveState"]).await?;
        Ok(shown.get(unit).and_then(|values| values.get("ActiveState")).is_some_and(|state| running(state)))
    }

    /// Two agents on one machine would each take the other's units for what nobody knows of.
    async fn refuse_another(&self) -> Result<(), Refusal> {
        let failed = |error: EngineError| Refusal::other(error.why().to_owned());
        let mut units = self.listed(&format!("{APP_PREFIX}*")).await.map_err(failed)?;
        units.extend(self.listed("telo-net@*").await.map_err(failed)?);
        units.extend(self.listed(&format!("{EDGE_PREFIX}*")).await.map_err(failed)?);
        units.extend(self.listed(&format!("{ACME_PREFIX}*")).await.map_err(failed)?);
        units.extend(self.listed(&format!("{PREP_PREFIX}*")).await.map_err(failed)?);
        units.extend(self.listed(&format!("{}*", sessions::SESSION_PREFIX)).await.map_err(failed)?);
        let shown = self.shown(&units, &["Description"]).await.map_err(failed)?;
        let another = shown.values().filter_map(|values| values.get("Description")).any(|description| {
            description.split_whitespace().any(|word| {
                word.strip_prefix("deploy.telo.run/machine=").is_some_and(|machine| machine != self.machine)
            })
        });
        match another {
            true => Err(Refusal::new(
                "machine_in_use",
                "another agent's instances run on this machine. `telo-agent teardown` of that one removes them.",
            )),
            false => Ok(()),
        }
    }

    /// This program, where a unit finds it: the agent's own file may be replaced while a preparation runs.
    async fn relay_program(&self) -> Result<PathBuf, EngineError> {
        if let Some(relay) = &self.relay {
            return Ok(relay.clone());
        }
        let directory = self.state.join("relay");
        let program = directory.join(crate::version());
        let placed = program.clone();
        let done = blocking(move || {
            use std::os::unix::fs::PermissionsExt;
            // An earlier version's.
            remove_tree(&directory)?;
            private_directory(&directory)?;
            let beside = placed.with_extension("new");
            std::fs::copy("/proc/self/exe", &beside)?;
            std::fs::set_permissions(&beside, std::fs::Permissions::from_mode(0o755))?;
            std::fs::rename(&beside, &placed)
        });
        done.await.map_err(|error| EngineError::Unavailable(format!("the relay cannot be placed: {error}")))?;
        Ok(program)
    }

    async fn find_facts(&self) -> Result<Found, EngineError> {
        let read = |path: &str| std::fs::read_to_string(path).unwrap_or_default();
        let release = read("/etc/os-release");
        let system = release
            .lines()
            .find_map(|line| line.strip_prefix("PRETTY_NAME="))
            .map(|name| name.trim_matches('"').to_owned())
            .unwrap_or_else(|| "Linux".to_owned());
        let memory_kib: u64 = read("/proc/meminfo")
            .lines()
            .find_map(|line| line.strip_prefix("MemTotal:"))
            .and_then(|rest| rest.split_whitespace().next()?.parse().ok())
            .unwrap_or(0);
        let cpus = std::thread::available_parallelism().map_or(1, |cpus| cpus.get() as u64);
        let named = rustix::system::uname();
        let capacity = InstanceCapacity { cpu_millicores: cpus * 1000, memory_mib: memory_kib / 1024 };
        Ok(Found {
            engine: EngineFacts {
                name: "systemd".to_owned(),
                version: self.found.systemd.unwrap_or_default().to_string(),
                api_version: None,
            },
            machine: MachineFacts {
                name: named.nodename().to_string_lossy().into_owned(),
                system,
                kernel: named.release().to_string_lossy().into_owned(),
            },
            platform: Platform { os: "linux".to_owned(), arch: self.architecture.clone(), libc: Some("gnu".to_owned()) },
            capacity: Capacity {
                cpu_millicores: capacity.cpu_millicores,
                memory_mib: capacity.memory_mib,
                instances: None,
                instance: capacity,
            },
        })
    }

    async fn make(&self, spec: &InstanceSpec) -> Result<(), EngineError> {
        let files = self.files(&spec.id);
        if files.record().is_file() {
            // Made by a try before this one.
            return Ok(());
        }
        let resolver = network::resolver(
            &std::fs::read_to_string("/etc/resolv.conf").unwrap_or_default(),
            std::fs::read_to_string("/run/systemd/resolve/resolv.conf").ok().as_deref(),
        );
        let hosts = format!("127.0.0.1 localhost\n::1 localhost\n{} {}\n", spec.address, spec.names.label);
        let (made, variables) = (files.clone(), environment_file(&spec.environment));
        let space = namespace(&spec.names.environment_id);
        let unavailable = |error: std::io::Error| EngineError::Unavailable(format!("an instance's files cannot be written: {error}"));
        blocking(move || {
            use std::os::unix::fs::PermissionsExt;
            remove_tree(&made.0)?;
            private_directory(&made.0)?;
            std::fs::create_dir(made.root())?;
            std::fs::set_permissions(made.root(), std::fs::Permissions::from_mode(0o755))?;
            write_private(&made.environment(), variables.as_bytes())?;
            std::fs::write(made.resolver(), resolver)?;
            std::fs::write(made.hosts(), hosts)?;
            std::fs::write(made.ending(), units::ending_script(&made.ended()))?;
            journal::configure(&space)
        })
        .await
        .map_err(unavailable)?;
        network::join(&self.tools, &spec.names.environment_id, &spec.id, spec.address).await?;
        let network = network::namespace_path(&spec.id);
        let unit = Unit {
            spec,
            machine: &self.machine,
            files: &files,
            runtime: Path::new(&spec.runtime),
            systemd_cat: &self.tools.systemd_cat,
            shell: &self.tools.shell,
            network: &network,
        };
        let record = Record {
            environment_id: spec.names.environment_id.clone(),
            deployment_id: spec.deployment_id.clone(),
            arguments: unit.arguments(),
        };
        let bytes = serde_json::to_vec(&record).map_err(|error| EngineError::Refused(error.to_string()))?;
        blocking(move || write_private(&files.record(), &bytes)).await.map_err(unavailable)
    }

    async fn begin(&self, id: &str) -> Result<(), EngineError> {
        let record = self.record(id).ok_or_else(|| EngineError::Refused(format!("{id} was never made")))?;
        if self.active(&instance_unit(id)).await? {
            return Ok(());
        }
        let files = self.files(id);
        blocking(move || {
            crate::files::remove_file(&files.ended())?;
            std::fs::write(files.started(), b"")
        })
        .await
        .map_err(|error| EngineError::Unavailable(error.to_string()))?;
        self.told.borrow_mut().remove(id);
        output_of(&self.tools.systemd_run, &record.arguments).await.map(drop)
    }

    /// Signals every process of a unit, and waits for it to end for `within`; whether it did.
    async fn end(&self, unit: &str, signal: &str, within: Duration) -> Result<bool, EngineError> {
        let signal = format!("--signal={signal}");
        match run(&self.tools.systemctl, &["kill", "--kill-who=all", &signal, unit]).await {
            Err(error) if not_loaded(&error) => return Ok(true),
            done => done.map(drop)?,
        }
        let until = Instant::now() + within;
        loop {
            if !self.active(unit).await? {
                return Ok(true);
            }
            if Instant::now() >= until {
                return Ok(false);
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    }

    async fn halt(&self, id: &str, seconds: u64) -> Result<(), EngineError> {
        let unit = instance_unit(id);
        if !self.active(&unit).await? {
            return Ok(());
        }
        if !self.end(&unit, "SIGTERM", Duration::from_secs(seconds)).await? && !self.end(&unit, "SIGKILL", ENGINE_IDLE).await? {
            return Err(EngineError::Unavailable(format!("{unit} did not end")));
        }
        Ok(())
    }

    async fn forget_unit(&self, id: &str) -> Result<(), EngineError> {
        let unit = instance_unit(id);
        if self.active(&unit).await? && !self.end(&unit, "SIGKILL", ENGINE_IDLE).await? {
            return Err(EngineError::Unavailable(format!("{unit} did not end")));
        }
        match run(&self.tools.systemctl, &["reset-failed", &unit]).await {
            Err(error) if !not_loaded(&error) => return Err(error),
            _ => {}
        }
        network::leave(&self.tools, id).await?;
        let directory = self.files(id).0;
        blocking(move || remove_tree(&directory)).await.map_err(|error| EngineError::Unavailable(error.to_string()))
    }

    async fn instances(&self, environment_id: Option<&str>) -> Result<Vec<Seen>, EngineError> {
        let mut of: BTreeMap<String, String> =
            self.recorded().into_iter().map(|(id, record)| (id, record.environment_id)).collect();
        let listed = self.listed(&format!("{APP_PREFIX}*")).await?;
        let shown = self.shown(&listed, &["ActiveState", "Description"]).await?;
        let mut active = BTreeSet::new();
        for values in shown.values() {
            let Some(labels) = values.get("Description").and_then(|description| Labels::of(description)) else { continue };
            if labels.machine != self.machine {
                continue;
            }
            if values.get("ActiveState").is_some_and(|state| running(state)) {
                active.insert(labels.instance.clone());
            }
            of.entry(labels.instance).or_insert(labels.environment);
        }
        let mut seen = Vec::new();
        for (id, environment) in of {
            if environment_id.is_some_and(|wanted| wanted != environment) {
                continue;
            }
            let files = self.files(&id);
            let state = match active.contains(&id) {
                true => SeenState::Running,
                false => match std::fs::read_to_string(files.ended()).ok().as_deref().and_then(end_of) {
                    Some(end) => SeenState::Ended(end),
                    None if !files.started().exists() && files.record().exists() => SeenState::Made,
                    None => SeenState::Ended(crate::machine::instances::End {
                        at: now(),
                        code: None,
                        signal: None,
                        reason: telo_agent_protocol::ExitReason::Unknown,
                    }),
                },
            };
            seen.push(Seen { id, environment_id: environment, state });
        }
        Ok(seen)
    }

    async fn remove_everything(&self) -> Result<(), EngineError> {
        self.proxy.remove_everything().await?;
        self.remove_sessions().await?;
        for seen in self.instances(None).await? {
            self.forget_unit(&seen.id).await?;
        }
        let networks = self.listed("telo-net@*").await?;
        let shown = self.shown(&networks, &["Description"]).await?;
        let ours = format!("deploy.telo.run/machine={}", self.machine);
        for (unit, values) in &shown {
            let described = values.get("Description").is_some_and(|description| description.split_whitespace().any(|word| word == ours));
            if let (true, Some(environment)) = (described, unit.strip_prefix("telo-net@").and_then(|rest| rest.strip_suffix(".service"))) {
                network::remove(&self.tools, environment).await?;
            }
        }
        for instance in network::namespaces() {
            network::leave(&self.tools, &instance).await?;
        }
        let settings = std::fs::read_dir("/etc/systemd").into_iter().flatten().flatten();
        let spaces: Vec<String> = settings
            .filter_map(|entry| entry.file_name().to_str().map(str::to_owned))
            .filter_map(|name| Some(name.strip_prefix("journald@")?.strip_suffix(".conf")?.to_owned()))
            .filter(|space| space.starts_with(APP_PREFIX) || space.starts_with(sessions::SESSION_PREFIX))
            .collect();
        for space in spaces {
            journal::forget(&self.tools, &space).await?;
        }
        preparation::clear(&self.tools, &self.machine, &self.state, None).await?;
        let relay = self.state.join("relay");
        blocking(move || remove_tree(&relay)).await.map_err(|error| EngineError::Unavailable(error.to_string()))?;
        let units = self.state.join("units");
        blocking(move || remove_tree(&units)).await.map_err(|error| EngineError::Unavailable(error.to_string()))?;
        self.runtimes.retain(&BTreeSet::new()).await
    }
}

impl Instances for Systemd {
    fn describe(&self) -> (&'static str, &'static str, Vec<String>) {
        ("systemd", "systemd", REQUIREMENTS.map(str::to_owned).to_vec())
    }

    fn find(&self) -> Done<'_, Found> {
        Box::pin(self.find_facts())
    }

    fn check(&self) -> Work<'_, Vec<CheckResult>> {
        Box::pin(async { probe::look(&self.tools, &Replaced::default()).await.checks() })
    }

    fn load_runtime<'a>(&'a self, session: &'a Session, runtime: &'a Runtime) -> Work<'a, Result<String, MaterialError>> {
        Box::pin(self.runtimes.load(session, runtime))
    }

    fn runtime_name(&self, runtime: &Runtime) -> Option<String> {
        self.runtimes.name(runtime)
    }

    fn retain_runtimes<'a>(&'a self, keep: &'a BTreeSet<String>) -> Done<'a, ()> {
        Box::pin(async move {
            self.retain_session_runtimes(keep).await?;
            self.runtimes.retain(keep).await
        })
    }

    fn ensure_network<'a>(&'a self, names: &'a Names, subnet: Subnet) -> Done<'a, ()> {
        Box::pin(network::ensure(&self.tools, &self.machine, &names.environment_id, subnet))
    }

    fn remove_network<'a>(&'a self, environment_id: &'a str) -> Done<'a, ()> {
        Box::pin(network::remove(&self.tools, environment_id))
    }

    fn other_subnets(&self) -> Done<'_, Vec<Subnet>> {
        // What the machine routes is read beside this by the machine itself.
        Box::pin(std::future::ready(Ok(Vec::new())))
    }

    fn control_plane_subnets(&self) -> Done<'_, Vec<Subnet>> {
        Box::pin(std::future::ready(Ok(Vec::new())))
    }

    fn create<'a>(&'a self, spec: &'a InstanceSpec) -> Done<'a, ()> {
        Box::pin(self.make(spec))
    }

    fn start<'a>(&'a self, id: &'a str) -> Done<'a, ()> {
        Box::pin(self.begin(id))
    }

    fn stop<'a>(&'a self, id: &'a str, seconds: u64) -> Done<'a, ()> {
        Box::pin(self.halt(id, seconds))
    }

    fn remove<'a>(&'a self, id: &'a str) -> Done<'a, ()> {
        Box::pin(self.forget_unit(id))
    }

    fn seen<'a>(&'a self, environment_id: Option<&'a str>) -> Done<'a, Vec<Seen>> {
        Box::pin(self.instances(environment_id))
    }

    fn watch(&self, ended: Rc<dyn Fn(&str)>) -> Work<'_, ()> {
        Box::pin(async move {
            loop {
                let recorded = self.recorded();
                let ids: BTreeSet<&String> = recorded.iter().map(|(id, _)| id).collect();
                self.told.borrow_mut().retain(|id| ids.contains(id));
                for (id, record) in &recorded {
                    if self.files(id).ended().exists() && self.told.borrow_mut().insert(id.clone()) {
                        ended(&record.environment_id);
                    }
                }
                tokio::time::sleep(UNIT_ENDS_EVERY).await;
            }
        })
    }

    fn output<'a>(&'a self, id: &'a str, range: &'a OutputRange) -> Done<'a, mpsc::Receiver<RawOutput>> {
        Box::pin(async move {
            let record = self.record(id).ok_or_else(|| EngineError::Refused(format!("there is no instance {id}")))?;
            journal::output(&self.tools, &namespace(&record.environment_id), id, range, self.files(id).ended())
        })
    }

    fn prepare<'a>(&'a self, spec: &'a PreparationSpec) -> Done<'a, PreparationEnd> {
        Box::pin(async move {
            let program = self.relay_program().await?;
            let (tools, machine) = (&self.tools, &self.machine);
            preparation::run_preparation(tools, machine, &self.state, &program, &spec.runtime, spec).await
        })
    }

    fn clear_preparations(&self) -> Done<'_, ()> {
        Box::pin(preparation::clear(&self.tools, &self.machine, &self.state, None))
    }

    fn teardown(&self) -> Done<'_, ()> {
        Box::pin(self.remove_everything())
    }

    fn uids(&self) -> Option<UidRange> {
        self.uids
    }

    fn forwarding(&self) -> Option<Forwarding> {
        Some(Forwarding { networks: BRIDGE_PREFIX.to_owned(), interfaces: network::bridges() })
    }

    fn output_kept(&self) -> &'static str {
        OUTPUT_KEPT
    }

    fn workload_overhead_mib(&self) -> u64 {
        JOURNAL_NAMESPACE_MEMORY_MIB
    }

    fn sessions(&self) -> Option<&dyn crate::machine::instances::SessionUnits> {
        Some(self)
    }

    fn sessions_honoured(&self) -> SessionsHonoured {
        // A session runs as a uid of its own, and runs no session containers.
        SessionsHonoured { user: false, resources: true, containers: false }
    }

    fn released<'a>(&'a self, workload: Workload, id: &'a str) -> Done<'a, ()> {
        Box::pin(async move {
            match workload {
                Workload::Environment => journal::forget(&self.tools, &namespace(id)).await,
                Workload::Session => journal::forget(&self.tools, &sessions::session_namespace(id)).await,
                Workload::Preparation => Ok(()),
            }
        })
    }
}

#[cfg(test)]
mod tests {
    use std::net::Ipv4Addr;

    use super::*;
    use crate::machine::instances::Mount;
    use crate::machine::subnets::Subnet;

    const REQUIRED: &str = "TELO_REQUIRE_SYSTEMD_TESTS";

    /// An instance on this machine's systemd, as root: it runs as its uid with nothing of root's, on its own
    /// network, says both streams apart, ends as it was stopped, and nothing of it is left after it.
    #[test]
    fn an_instance_unit_runs_confined_says_both_streams_and_leaves_nothing() {
        if std::env::var(REQUIRED).as_deref() != Ok("1") {
            eprintln!("skipped: {REQUIRED}=1 runs the tests that start units of this machine's systemd, as root");
            return;
        }
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        runtime.block_on(tokio::task::LocalSet::new().run_until(async {
            let state = tempfile::tempdir_in("/var/tmp").unwrap();
            let tools = Tools::find();
            let found = probe::look(&tools, &Replaced::default()).await;
            found.judged().unwrap();
            let machine = format!("test{}", crate::random::random_hex::<4>().unwrap());
            let systemd = Systemd {
                runtimes: Runtimes::linux_gnu(state.path(), "amd64"),
                machine: machine.clone(),
                state: state.path().to_owned(),
                tools: tools.clone(),
                uids: Some(TELO_UIDS),
                architecture: probe::architecture(&found.machine).unwrap().to_owned(),
                proxy: Rc::new(SystemdProxy::new(&machine, state.path(), tools.clone(), "amd64", Default::default())),
                found,
                relay: None,
                told: RefCell::default(),
            };
            let (environment, user) = (format!("env_{machine}"), TELO_UIDS.first + 7);
            let subnet: Subnet = "10.214.250.0/27".parse().unwrap();
            let names = Names {
                environment_id: environment.clone(),
                project: "p".into(),
                stage: "s".into(),
                app: "a".into(),
                label: "a-1".into(),
            };
            systemd.ensure_network(&names, subnet).await.unwrap();
            let program = state.path().join("program");
            std::fs::write(
                &program,
                "#!/bin/sh\nid -u\necho to-stderr >&2\ngrep -E '^(CapEff|NoNewPrivs)' /proc/self/status\n\
                 ls /sys/class/net | tr '\\n' ' '; echo\ntouch /usr/x 2>/dev/null || echo read-only\n\
                 touch /state/x && echo written\nexec sleep 60\n",
            )
            .unwrap();
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
            let own = state.path().join("own");
            std::fs::create_dir(&own).unwrap();
            crate::machine::tree::give(&own, user).unwrap();
            let spec = InstanceSpec {
                id: crate::random::random_hex::<6>().unwrap(),
                deployment_id: "dep_1".into(),
                names,
                runtime: program.display().to_string(),
                arguments: Vec::new(),
                environment: vec![("SHOP_KEY".into(), "a \"quoted\" value".into())],
                mounts: vec![Mount { from: own, at: "/state".into(), writable: true }],
                user,
                address: Ipv4Addr::new(10, 214, 250, 2),
                memory_mib: 128,
                cpu_millicores: 500,
                stop_seconds: 2,
            };
            systemd.create(&spec).await.unwrap();
            systemd.start(&spec.id).await.unwrap();
            let mut said = Vec::new();
            let range = OutputRange { follow: true, ..OutputRange::default() };
            let mut output = systemd.output(&spec.id, &range).await.unwrap();
            let until = Instant::now() + Duration::from_secs(20);
            while said.len() < 7 && Instant::now() < until {
                if let Ok(Some(RawOutput::Line { stream, bytes, .. })) =
                    tokio::time::timeout(Duration::from_secs(1), output.recv()).await
                {
                    said.push((stream, String::from_utf8_lossy(&bytes).trim().to_owned()));
                }
            }
            let line = |stream, text: &str| said.contains(&(stream, text.to_owned()));
            use telo_agent_protocol::LogStream::{Stderr, Stdout};
            assert!(line(Stdout, &user.to_string()) && line(Stderr, "to-stderr"), "{said:?}");
            assert!(line(Stdout, "CapEff:\t0000000000000000") && line(Stdout, "NoNewPrivs:\t1"), "{said:?}");
            assert!(line(Stdout, "eth0 lo") && line(Stdout, "read-only") && line(Stdout, "written"), "{said:?}");
            let running = systemd.seen(Some(&environment)).await.unwrap();
            assert_eq!(running[0].state, SeenState::Running);
            systemd.stop(&spec.id, 2).await.unwrap();
            let ended = systemd.seen(Some(&environment)).await.unwrap();
            let SeenState::Ended(end) = &ended[0].state else { panic!("{ended:?}") };
            assert_eq!(end.signal.as_deref(), Some("SIGTERM"));
            systemd.remove(&spec.id).await.unwrap();
            systemd.remove_network(&environment).await.unwrap();
            systemd.released(Workload::Environment, &environment).await.unwrap();
            assert!(systemd.seen(None).await.unwrap().is_empty());
            assert!(!network::namespaces().contains(&spec.id));
            assert!(!Path::new(&format!("/etc/systemd/journald@{}.conf", namespace(&environment))).exists());
            assert!(systemd.listed(&format!("telo-net@{environment}*")).await.unwrap().is_empty());
        }));
    }

    /// A preparation on this machine's systemd, as root: its own user, a network of loopback alone, the way out's
    /// name, its output back, and nothing of it left after it.
    #[test]
    fn a_preparation_runs_as_its_user_on_a_network_of_nothing_but_its_relay_and_leaves_nothing() {
        if std::env::var(REQUIRED).as_deref() != Ok("1") {
            eprintln!("skipped: {REQUIRED}=1 runs the tests that start units of this machine's systemd, as root");
            return;
        }
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        runtime.block_on(tokio::task::LocalSet::new().run_until(async {
            use std::os::unix::fs::PermissionsExt;
            let state = tempfile::tempdir_in("/var/tmp").unwrap();
            let tools = Tools::find();
            let found = probe::look(&tools, &Replaced::default()).await;
            found.judged().unwrap();
            let machine = format!("test{}", crate::random::random_hex::<4>().unwrap());
            let script = |name: &str, text: &str| {
                let file = state.path().join(name);
                std::fs::write(&file, text).unwrap();
                std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755)).unwrap();
                file
            };
            // Stands for the agent's relay: says it listens, and holds the namespace.
            let relay = script("relay", "#!/bin/sh\necho listening\nexec sleep 60\n");
            let runtime = script(
                "telo",
                "#!/bin/sh\nid -u >&2\nls /sys/class/net | tr '\\n' ' ' >&2\ngrep mirror /etc/hosts >&2\n\
                 touch /telo/written && echo '{\"contract\":1,\"ok\":true}'\n",
            );
            let systemd = Systemd {
                runtimes: Runtimes::linux_gnu(state.path(), "amd64"),
                machine: machine.clone(),
                state: state.path().to_owned(),
                tools: tools.clone(),
                uids: Some(TELO_UIDS),
                architecture: probe::architecture(&found.machine).unwrap().to_owned(),
                proxy: Rc::new(SystemdProxy::new(&machine, state.path(), tools.clone(), "amd64", Default::default())),
                found,
                relay: Some(relay),
                told: RefCell::default(),
            };
            let user = TELO_UIDS.first + 9;
            let tree = state.path().join("tree");
            std::fs::create_dir(&tree).unwrap();
            crate::machine::tree::give(&tree, user).unwrap();
            let way_out = state.path().join("way-out");
            std::fs::create_dir(&way_out).unwrap();
            std::fs::set_permissions(&way_out, std::fs::Permissions::from_mode(0o755)).unwrap();
            let spec = PreparationSpec {
                id: format!("prep_{machine}"),
                runtime: runtime.display().to_string(),
                arguments: Vec::new(),
                environment: Vec::new(),
                tree: tree.clone(),
                way_out: way_out.join("agent.sock"),
                way_out_host: "mirror",
                way_out_port: 5000,
                subnet: "10.214.251.0/30".parse().unwrap(),
                user,
                memory_mib: 128,
                cpu_millicores: 500,
            };
            let end = systemd.prepare(&spec).await.unwrap();
            let progress = end.progress.replace('\n', " ");
            assert_eq!(end.code, 0, "{progress}");
            assert!(String::from_utf8_lossy(&end.document).contains("\"ok\":true"));
            assert!(progress.contains(&user.to_string()) && progress.contains("lo ") && !progress.contains("eth0"), "{progress}");
            assert!(progress.contains("mirror"), "{progress}");
            assert!(tree.join("written").exists());
            systemd.clear_preparations().await.unwrap();
            assert!(systemd.listed(&format!("{PREP_PREFIX}*")).await.unwrap().is_empty());
            assert!(!state.path().join("prepare").exists());
        }));
    }
}
