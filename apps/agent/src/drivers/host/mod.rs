//! The host driver, **This computer**: everything runs as the current user on the machine's own files and
//! loopback, in the user's graphical session, with no isolation of any kind — so it exists only inside
//! `telo-studio-server`, which binds loopback alone, and `enroll` never offers it. Each instance is a contained
//! child process of the telo release its version names — the bundled one, or one fetched through the control
//! plane's mirror (`machine/runtimes.rs`) — on loopback ports the machine's one allocator gives
//! (`machine/ports.rs`); the edge is the one `CaddyEdge` over a native Caddy child bound to loopback, its routes
//! leading to the instances themselves. Behind the machine's port (`machine/instances.rs`). Linux, macOS and
//! Windows alike. No Node twin.

mod children;
mod desktop;
mod preparation;
mod proxy;
mod router;
mod sessions;

use std::collections::BTreeSet;
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::rc::Rc;

use serde::{Deserialize, Serialize};
use telo_agent_protocol::{Capacity, CheckResult, CheckStatus, EngineFacts, InstanceCapacity, MachineFacts, Platform, Runtime};
use tokio::sync::mpsc;

use self::children::{end_of, Children, Started};
use self::proxy::NativeProxy;
use crate::driver::{Opened, Session, Surroundings};
use crate::error::Refusal;
use crate::files::{blocking, private_directory, read_bounded, remove_tree, write_private};
use crate::instants::now;
use crate::machine::caddy::configuration::{AdminAt, ProxyPaths};
use crate::machine::caddy::proxy_files::ProxyFiles;
use crate::machine::caddy::CaddyEdge;
use crate::machine::closures::MaterialError;
use crate::machine::edge::Edge;
use crate::machine::file_ledger::FileLedger;
use crate::machine::instances::{
    Done, End, EngineError, Found, InstanceSpec, Instances, LoopbackPreparation, Names, OutputRange, PreparationEnd,
    PreparationSpec,
    RawOutput, Seen, SeenState,
};
use crate::machine::owners::UidRange;
use crate::machine::packet_filter::Unfiltered;
use crate::machine::runtimes::Runtimes;
use crate::machine::subnets::Subnet;
use crate::machine::{Machine, MachineParts};
use crate::platform::containment::Owner;
use crate::Work;

/// The bundled telo release: the program, and the words before telo's own.
#[derive(Debug, Clone)]
pub struct HostRuntime {
    pub program: PathBuf,
    /// Before `run …` (none for the release itself).
    pub arguments: Vec<String>,
    /// The telo version it is: a runtime naming it runs it with no network, any other is fetched.
    pub version: String,
    /// The C library its platform states, as a closure's platform names it; `None` where it states none.
    pub libc: Option<String>,
}

impl HostRuntime {
    /// The words before telo's own for `program`: the bundled release's, none for one fetched.
    pub fn arguments_for(&self, program: &str) -> &[String] {
        match Path::new(program) == self.program {
            true => &self.arguments,
            false => &[],
        }
    }
}

/// A bundled program, and the words before its own (none but for a test's stand-in).
#[derive(Debug, Clone)]
pub struct HostProgram {
    pub program: PathBuf,
    pub arguments: Vec<String>,
}

/// What `telo-studio-server` hands the host driver: what it bundles, and what contains every child it starts.
#[derive(Clone)]
pub struct HostSeams {
    pub telo: HostRuntime,
    /// The bundled Caddy executable, the edge.
    pub caddy: PathBuf,
    /// The bundled `telo-router`, which session hosts are routed by; with none, sessions are unavailable.
    pub router: Option<HostProgram>,
    /// The one owner of every contained child of this process (`platform::containment`).
    pub owner: Owner,
}

pub const NAME: &str = "host";
const LABEL: &str = "This computer";

const REQUIREMENTS: [&str; 3] = [
    "Runs only inside telo-studio-server, which listens on loopback alone.",
    "Everything runs as the user who started it, with that user's access: nothing is isolated.",
    "The edge listens on a loopback port of proxy.behind.listen, plain HTTP: browsers and Telo resolve *.localhost to loopback themselves.",
];

const OUTPUT_KEPT: &str = "Output is kept in files of each instance's on this computer, 20 MiB and the 20 MiB before.";

struct Host {
    state: PathBuf,
    telo: HostRuntime,
    /// Contains every child of this process.
    owner: Owner,
    /// The releases fetched, under `<state>/runtimes`.
    runtimes: Runtimes,
    children: Children,
    /// Sessions' fronts.
    fronts: Children,
    found: Found,
    /// The graphical session desktop apps open their windows in, or why there is none.
    desktop: Result<String, String>,
}

/// What was recorded of an instance as it was made.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Record {
    environment_id: String,
    deployment_id: String,
    /// Which release it runs, never where its program is: that is found at each start.
    runtime: RecordedRuntime,
    /// After the release's own words.
    arguments: Vec<String>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum RecordedRuntime {
    /// The release this server bundles, wherever its program is laid down now.
    Bundled,
    /// A release fetched, by the SHA-256 it is kept under.
    #[serde(rename_all = "camelCase")]
    Fetched { sha256: String },
}

const RECORD_BYTES: u64 = 256 * 1024;
/// An instance's values: secrets among them, so a file of their own, its user's alone.
const VALUES_BYTES: u64 = 4 * 1024 * 1024;

fn unavailable(why: impl std::fmt::Display) -> Refusal {
    Refusal::new("driver_unavailable", format!("{NAME} is not usable here: {why}."))
}

/// Opens the host driver: the machine's own state directory, a native Caddy on a loopback port of
/// `proxy.behind.listen`, and instances run by the bundled release.
pub async fn open(surroundings: Surroundings, seams: HostSeams) -> Result<Opened, Refusal> {
    let Surroundings { state, config, replaced, .. } = surroundings;
    match &config.proxy.behind {
        Some(behind) if behind.listen.ip().is_loopback() => {}
        _ => {
            return Err(unavailable(
                "its edge listens on loopback alone: give proxy.behind.listen a loopback address and port",
            ))
        }
    }
    let found = find(&seams.owner, &seams.telo).await;
    let host = Rc::new(Host {
        state: state.clone(),
        runtimes: Runtimes::new(&state, found.platform.clone()),
        found,
        desktop: match &replaced.graphical {
            Some(said) => said.clone(),
            None => desktop::graphical(&seams.owner).await,
        },
        telo: seams.telo,
        owner: seams.owner.clone(),
        children: Children::new(seams.owner.clone()),
        fronts: Children::new(seams.owner.clone()),
    });
    let router_host = router::HostRouter::new(seams.owner.clone(), seams.router.clone().unwrap_or(HostProgram {
        program: PathBuf::new(),
        arguments: Vec::new(),
    }))
    .map_err(|error| unavailable(format!("a loopback port for the session router cannot be chosen: {error}")))?;
    let router_host = Rc::new(router_host);
    let router_program = match &seams.router {
        Some(program) => Some(router::HostRouter::program(program).map_err(|error| {
            unavailable(format!("the bundled session router {} cannot be read: {error}", program.program.display()))
        })?),
        None => None,
    };
    let files = ProxyFiles::new(&state);
    let paths = paths(&files, &config).map_err(|error| unavailable(format!("the edge's files: {error}")))?;
    let mut options = replaced.edge_options.clone();
    options.paths = paths;
    options.loopback_twin = config.proxy.behind.as_ref().is_some_and(|behind| loopback_twin(behind.listen));
    let proxy = Rc::new(NativeProxy::new(seams.owner, seams.caddy, &files));
    let edge: Rc<dyn Edge> = match &replaced.edge {
        Some(edge) => Rc::clone(edge),
        None => CaddyEdge::new(proxy as _, &state, Rc::clone(&config), options, replaced.faults.clone()),
    };
    let parts = MachineParts {
        found: host.found.clone(),
        instances: Rc::new(HostInstances { host, ended: std::cell::RefCell::default() }),
        edge,
        state: state.clone(),
        config,
        faults: replaced.faults.clone(),
        filter: Rc::new(Unfiltered),
        memory_mib: replaced.memory_mib,
        healthy_for: replaced.healthy_for.unwrap_or(crate::bounds::HEALTHY_FOR),
        copy_limits: Default::default(),
        supervisor: replaced.supervisor.clone(),
        router: Some(crate::machine::RouterParts {
            host: router_host as _,
            program: replaced.router.clone().or(router_program),
            grace: replaced.edge_options.grace,
        }),
    };
    // It moves with telo-studio-server, which its user updates: no successor of its own.
    Ok(Opened { driver: Machine::new(parts), ledger: Rc::new(FileLedger::new(&state)), replacement: None })
}

/// Where the native proxy finds what it is given: the machine's own paths, configured over a socket of the
/// machine's, or, where there are none, a loopback port kept across starts so that what it resumes names it.
fn paths(files: &ProxyFiles, config: &crate::config::Config) -> std::io::Result<ProxyPaths> {
    private_directory(files.root())?;
    let admin = if cfg!(unix) {
        let directory = files.root().join("admin");
        private_directory(&directory)?;
        AdminAt::Directory(directory)
    } else {
        AdminAt::Loopback(admin_port(&files.root().join("admin.port"))?)
    };
    let control_plane = config.control_plane.as_ref().and_then(|local| local.socket_directory()).map(Path::to_path_buf);
    Ok(ProxyPaths {
        admin,
        certificates: files.certificates().display().to_string(),
        authority: files.authority().display().to_string(),
        control_plane: control_plane.unwrap_or_default().display().to_string(),
        log: files.log().display().to_string(),
    })
}

/// Whether the other family's loopback is there, and its port of `listen` free, for the edge to listen at too: a
/// browser may resolve `localhost` to either.
fn loopback_twin(listen: std::net::SocketAddr) -> bool {
    let other: std::net::IpAddr = match listen.ip() {
        std::net::IpAddr::V4(_) => std::net::Ipv6Addr::LOCALHOST.into(),
        std::net::IpAddr::V6(_) => std::net::Ipv4Addr::LOCALHOST.into(),
    };
    TcpListener::bind((other, listen.port())).is_ok()
}

/// The port the proxy was configured from before where nothing else holds it, else another nothing holds.
fn admin_port(file: &Path) -> std::io::Result<u16> {
    let kept = read_bounded(file, 16)?.and_then(|text| String::from_utf8(text).ok()?.trim().parse::<u16>().ok());
    if let Some(port) = kept.filter(|port| crate::machine::ports::free(*port)) {
        return Ok(port);
    }
    let port = TcpListener::bind((crate::machine::ports::LOOPBACK, 0))?.local_addr()?.port();
    write_private(file, port.to_string().as_bytes())?;
    Ok(port)
}

/// What this computer is, read once.
async fn find(owner: &Owner, telo: &HostRuntime) -> Found {
    let os = match std::env::consts::OS {
        "macos" => "darwin",
        other => other,
    };
    let arch = match std::env::consts::ARCH {
        "x86_64" => "amd64",
        "aarch64" => "arm64",
        other => other,
    };
    let name = std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .ok()
        .or_else(|| std::fs::read_to_string("/proc/sys/kernel/hostname").ok().map(|name| name.trim().to_owned()))
        .unwrap_or_else(|| LABEL.to_owned());
    let system = match os {
        "darwin" => "macOS",
        "windows" => "Windows",
        _ => "Linux",
    };
    let memory_mib = memory_mib(owner).await;
    let cpus = std::thread::available_parallelism().map_or(1, |cpus| cpus.get() as u64);
    let instance = InstanceCapacity { cpu_millicores: cpus * 1000, memory_mib };
    Found {
        engine: EngineFacts { name: NAME.to_owned(), version: crate::version().to_owned(), api_version: None },
        machine: MachineFacts { name, system: system.to_owned(), kernel: String::new() },
        platform: Platform { os: os.to_owned(), arch: arch.to_owned(), libc: telo.libc.clone() },
        capacity: Capacity { cpu_millicores: instance.cpu_millicores, memory_mib, instances: None, instance },
    }
}

/// The memory this computer has, in MiB: what the system says, 0 where it says nothing.
async fn memory_mib(owner: &Owner) -> u64 {
    if let Ok(text) = std::fs::read_to_string("/proc/meminfo") {
        let kib = text.lines().find_map(|line| line.strip_prefix("MemTotal:"));
        return kib.and_then(|rest| rest.split_whitespace().next()?.parse::<u64>().ok()).map_or(0, |kib| kib / 1024);
    }
    let asked: &[&str] = match std::env::consts::OS {
        "macos" => &["sysctl", "-n", "hw.memsize"],
        "windows" => &["powershell", "-NoProfile", "-Command", "(Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory"],
        _ => return 0,
    };
    let mut command = std::process::Command::new(asked[0]);
    command.args(&asked[1..]).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::null());
    let Ok(mut child) = owner.spawn(command, crate::platform::containment::Input::Null) else { return 0 };
    let mut said = String::new();
    if let Some(mut out) = child.take_stdout() {
        use tokio::io::AsyncReadExt;
        if let Err(error) = out.read_to_string(&mut said).await {
            tracing::warn!(%error, "the memory this computer has cannot be read");
        }
    }
    if let Err(error) = child.wait().await {
        tracing::warn!(%error, "how the memory query ended is not known");
    }
    said.trim().parse::<u64>().map_or(0, |bytes| bytes / (1024 * 1024))
}

/// The names in a directory: none where it is not there, and what keeps it from being read told of.
pub(super) fn list_names(directory: &Path) -> Vec<String> {
    let entries = match std::fs::read_dir(directory) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Vec::new(),
        Err(error) => {
            tracing::warn!(%error, directory = %directory.display(), "a directory cannot be listed");
            return Vec::new();
        }
    };
    entries
        .filter_map(|entry| match entry {
            Ok(entry) => entry.file_name().to_str().map(str::to_owned),
            Err(error) => {
                tracing::warn!(%error, directory = %directory.display(), "an entry of a directory cannot be read");
                None
            }
        })
        .collect()
}

impl Host {
    fn directory(&self, id: &str) -> PathBuf {
        self.state.join("host").join("instances").join(id)
    }

    /// The record of an instance: `None` where there is none, an error where it cannot be read.
    fn record(&self, id: &str) -> Result<Option<Record>, EngineError> {
        let file = self.directory(id).join("record.json");
        let unreadable = |why: String| EngineError::Unavailable(format!("{} cannot be read: {why}", file.display()));
        match read_bounded(&file, RECORD_BYTES).map_err(|error| unreadable(error.to_string()))? {
            Some(bytes) => serde_json::from_slice(&bytes).map(Some).map_err(|error| unreadable(error.to_string())),
            None => Ok(None),
        }
    }

    /// The instances there are records of.
    fn recorded(&self) -> Vec<(String, Record)> {
        let ids = list_names(&self.state.join("host").join("instances"));
        ids.into_iter().filter_map(|id| match self.record(&id) {
            Ok(record) => Some((id, record?)),
            Err(error) => {
                tracing::warn!(%error, %id, "an instance's record is left out");
                None
            }
        })
        .collect()
    }

    async fn make(&self, spec: &InstanceSpec) -> Result<(), EngineError> {
        let directory = self.directory(&spec.id);
        if directory.join("record.json").is_file() {
            // Made by a try before this one.
            return Ok(());
        }
        let runtime = match Path::new(&spec.runtime) == self.telo.program {
            true => RecordedRuntime::Bundled,
            false => match self.runtimes.sha256_of(Path::new(&spec.runtime)) {
                Some(sha256) => RecordedRuntime::Fetched { sha256 },
                None => {
                    return Err(EngineError::Refused(format!("{} is no release this computer keeps", spec.runtime)));
                }
            },
        };
        let record = Record {
            environment_id: spec.names.environment_id.clone(),
            deployment_id: spec.deployment_id.clone(),
            runtime,
            arguments: spec.arguments.clone(),
        };
        let record = serde_json::to_vec(&record).map_err(|error| EngineError::Refused(error.to_string()))?;
        let values = serde_json::to_vec(&spec.environment).map_err(|error| EngineError::Refused(error.to_string()))?;
        blocking(move || {
            remove_tree(&directory)?;
            private_directory(&directory)?;
            write_private(&directory.join("values.json"), &values)?;
            write_private(&directory.join("record.json"), &record)
        })
        .await
        .map_err(|error| EngineError::Unavailable(format!("an instance's files cannot be written: {error}")))
    }

    async fn begin(&self, id: &str, ended: Rc<dyn Fn(&str)>) -> Result<(), EngineError> {
        let record = self.record(id)?.ok_or_else(|| EngineError::Refused(format!("{id} was never made")))?;
        let directory = self.directory(id);
        let file = directory.join("values.json");
        let unreadable = |why: String| EngineError::Unavailable(format!("{} cannot be read: {why}", file.display()));
        let bytes = read_bounded(&file, VALUES_BYTES)
            .map_err(|error| unreadable(error.to_string()))?
            .ok_or_else(|| unreadable("it is not there".to_owned()))?;
        let values: Vec<(String, String)> = serde_json::from_slice(&bytes).map_err(|error| unreadable(error.to_string()))?;
        std::fs::write(directory.join("started"), b"").map_err(|error| EngineError::Unavailable(error.to_string()))?;
        let (program, mut arguments) = match &record.runtime {
            RecordedRuntime::Bundled => (self.telo.program.clone(), self.telo.arguments.clone()),
            RecordedRuntime::Fetched { sha256 } => {
                let program = self.runtimes.at(sha256);
                if !program.is_file() {
                    return Err(EngineError::Refused(format!(
                        "the telo release {} is no longer on this computer",
                        program.display()
                    )));
                }
                (program, Vec::new())
            }
        };
        arguments.extend(record.arguments.iter().cloned());
        let started = Started {
            program: &program,
            arguments: &arguments,
            environment: &values,
            directory: &directory,
        };
        let environment = record.environment_id.clone();
        self.children.start(id, started, &directory, Rc::new(move || ended(&environment)))
    }

    fn instances(&self, environment_id: Option<&str>) -> Vec<Seen> {
        let mut seen = Vec::new();
        for (id, record) in self.recorded() {
            if environment_id.is_some_and(|wanted| wanted != record.environment_id) {
                continue;
            }
            let directory = self.directory(&id);
            let state = match self.children.runs(&id) {
                true => SeenState::Running,
                false => match end_of(&directory) {
                    Some(end) => SeenState::Ended(end),
                    None if !directory.join("started").exists() => SeenState::Made,
                    // It ran when this program last did, which ended it with itself.
                    None => SeenState::Ended(End {
                        at: now(),
                        code: None,
                        signal: None,
                        reason: telo_agent_protocol::ExitReason::Unknown,
                    }),
                },
            };
            seen.push(Seen { id, environment_id: record.environment_id, state });
        }
        seen
    }
}

/// The host as the machine asks it, with whom it tells of an instance that ended.
struct HostInstances {
    host: Rc<Host>,
    ended: std::cell::RefCell<Option<Rc<dyn Fn(&str)>>>,
}

impl Instances for HostInstances {
    fn describe(&self) -> (&'static str, &'static str, Vec<String>) {
        (NAME, LABEL, REQUIREMENTS.map(str::to_owned).to_vec())
    }

    fn find(&self) -> Done<'_, Found> {
        Box::pin(std::future::ready(Ok(self.host.found.clone())))
    }

    fn check(&self) -> Work<'_, Vec<CheckResult>> {
        let program = self.host.telo.program.clone();
        Box::pin(async move {
            let (status, message) = match program.is_file() {
                true => (CheckStatus::Pass, format!("The bundled telo release is at {}.", program.display())),
                false => (CheckStatus::Fail, format!("The bundled telo release is not at {}.", program.display())),
            };
            vec![CheckResult { code: "runtime".to_owned(), status, message }]
        })
    }

    fn load_runtime<'a>(&'a self, session: &'a Session, runtime: &'a Runtime) -> Work<'a, Result<String, MaterialError>> {
        Box::pin(async move {
            if runtime.telo == self.host.telo.version {
                return Ok(self.host.telo.program.display().to_string());
            }
            self.host.runtimes.load(session, runtime).await.map_err(|error| match error {
                MaterialError::Unavailable(why) => MaterialError::Unavailable(format!(
                    "telo {} is not on this computer and cannot be fetched now ({why}): it is fetched once, through the \
                     control plane, and runs offline after that",
                    runtime.telo
                )),
                other => other,
            })
        })
    }

    fn runtime_name(&self, runtime: &Runtime) -> Option<String> {
        match runtime.telo == self.host.telo.version {
            true => Some(self.host.telo.program.display().to_string()),
            false => self.host.runtimes.name(runtime),
        }
    }

    fn retain_runtimes<'a>(&'a self, keep: &'a BTreeSet<String>) -> Done<'a, ()> {
        // The bundled release is not among them, so it is never removed.
        Box::pin(self.host.runtimes.retain(keep))
    }

    fn ensure_network<'a>(&'a self, _: &'a Names, _: Subnet) -> Done<'a, ()> {
        Box::pin(std::future::ready(Ok(())))
    }

    fn remove_network<'a>(&'a self, _: &'a str) -> Done<'a, ()> {
        Box::pin(std::future::ready(Ok(())))
    }

    fn other_subnets(&self) -> Done<'_, Vec<Subnet>> {
        Box::pin(std::future::ready(Ok(Vec::new())))
    }

    fn control_plane_subnets(&self) -> Done<'_, Vec<Subnet>> {
        Box::pin(std::future::ready(Ok(Vec::new())))
    }

    fn create<'a>(&'a self, spec: &'a InstanceSpec) -> Done<'a, ()> {
        Box::pin(self.host.make(spec))
    }

    fn start<'a>(&'a self, id: &'a str) -> Done<'a, ()> {
        let ended = self.ended.borrow().clone().unwrap_or_else(|| Rc::new(|_: &str| {}));
        Box::pin(async move { self.host.begin(id, ended).await })
    }

    fn stop<'a>(&'a self, id: &'a str, seconds: u64) -> Done<'a, ()> {
        Box::pin(async move { self.host.children.stop(id, std::time::Duration::from_secs(seconds)).await.map(drop) })
    }

    fn end_all(&self) -> Done<'_, ()> {
        Box::pin(async move {
            // The fronts are ended in one go with the instances; each keeps its own children contained.
            tokio::join!(self.host.children.end_all(), self.host.fronts.end_all());
            Ok(())
        })
    }

    fn remove<'a>(&'a self, id: &'a str) -> Done<'a, ()> {
        Box::pin(async move {
            self.host.children.forget(id).await?;
            let directory = self.host.directory(id);
            blocking(move || remove_tree(&directory)).await.map_err(|error| EngineError::Unavailable(error.to_string()))
        })
    }

    fn seen<'a>(&'a self, environment_id: Option<&'a str>) -> Done<'a, Vec<Seen>> {
        Box::pin(std::future::ready(Ok(self.host.instances(environment_id))))
    }

    fn watch(&self, ended: Rc<dyn Fn(&str)>) -> Work<'_, ()> {
        *self.ended.borrow_mut() = Some(ended);
        Box::pin(std::future::pending())
    }

    fn output<'a>(&'a self, id: &'a str, range: &'a OutputRange) -> Done<'a, mpsc::Receiver<RawOutput>> {
        let output = match self.host.record(id) {
            Ok(Some(_)) => Ok(children::output(&self.host.directory(id), range)),
            Ok(None) => Err(EngineError::Refused(format!("there is no instance {id}"))),
            Err(error) => Err(error),
        };
        Box::pin(std::future::ready(output))
    }

    fn prepare<'a>(&'a self, _: &'a PreparationSpec) -> Done<'a, PreparationEnd> {
        let why = "This computer prepares on its own loopback, never in a network of its own.";
        Box::pin(std::future::ready(Err(EngineError::Refused(why.to_owned()))))
    }

    fn prepare_on_loopback<'a>(&'a self, spec: &'a LoopbackPreparation) -> Done<'a, PreparationEnd> {
        Box::pin(preparation::run(&self.host.owner, &self.host.telo, spec))
    }

    fn clear_preparations(&self) -> Done<'_, ()> {
        Box::pin(std::future::ready(Ok(())))
    }

    fn teardown(&self) -> Done<'_, ()> {
        Box::pin(async move {
            for (id, _) in self.host.recorded() {
                self.host.children.forget(&id).await?;
            }
            for id in self.host.children.known() {
                self.host.children.forget(&id).await?;
            }
            // A front ended ends its runs with it (it contains them).
            for id in self.recorded_sessions().into_iter().chain(self.host.fronts.known()) {
                self.host.fronts.forget(&id).await?;
            }
            let directory = self.host.state.join("host");
            blocking(move || remove_tree(&directory)).await.map_err(|error| EngineError::Unavailable(error.to_string()))
        })
    }

    fn uids(&self) -> Option<UidRange> {
        // Everything runs as this program's user.
        None
    }

    fn host(&self) -> bool {
        true
    }

    fn output_kept(&self) -> &'static str {
        OUTPUT_KEPT
    }

    fn sessions(&self) -> Option<&dyn crate::machine::instances::SessionUnits> {
        Some(self)
    }

    fn desktop_host(&self) -> Option<Result<String, String>> {
        Some(self.host.desktop.clone())
    }
}
