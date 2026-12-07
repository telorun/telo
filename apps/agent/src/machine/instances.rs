//! **The instances port** of drivers that run on a machine: what makes instances, networks and preparations
//! there. Nothing here names a container. No Node twin.

use std::collections::BTreeSet;
use std::net::Ipv4Addr;
use std::path::PathBuf;
use std::rc::Rc;

use telo_agent_protocol::{
    Capacity, CheckResult, EngineFacts, ExitReason, LogStream, MachineFacts, Platform, Runtime,
};
use tokio::sync::mpsc;

use super::closures::MaterialError;
use super::owners::{UidRange, Workload};
use super::subnets::Subnet;
use crate::driver::Session;
use crate::Work;

/// Why something was not done.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EngineError {
    /// What makes instances cannot be asked now.
    Unavailable(String),
    /// It will not do it.
    Refused(String),
}

impl EngineError {
    pub fn why(&self) -> &str {
        match self {
            Self::Unavailable(why) | Self::Refused(why) => why,
        }
    }
}

impl std::fmt::Display for EngineError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.why())
    }
}

pub type Done<'a, T> = Work<'a, Result<T, EngineError>>;

/// Whose instance it is, for a person who looks at the machine.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Names {
    pub environment_id: String,
    pub project: String,
    pub stage: String,
    pub app: String,
    /// Made once and never reused.
    pub label: String,
}

/// One directory of the machine an instance sees.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Mount {
    pub from: PathBuf,
    pub at: String,
    pub writable: bool,
}

/// What an instance is made of. Its environment holds secrets, so it is never shown.
pub struct InstanceSpec {
    pub id: String,
    pub deployment_id: String,
    pub names: Names,
    /// What [`Instances::load_runtime`] answered.
    pub runtime: String,
    pub arguments: Vec<String>,
    pub environment: Vec<(String, String)>,
    pub mounts: Vec<Mount>,
    /// The uid it runs as, and the gid of the same number: its environment's.
    pub user: u32,
    pub address: Ipv4Addr,
    pub memory_mib: u64,
    pub cpu_millicores: u64,
    pub stop_seconds: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SeenState {
    /// Made, and never started.
    Made,
    Running,
    Ended(End),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct End {
    /// Milliseconds since the epoch.
    pub at: i64,
    pub code: Option<i64>,
    pub signal: Option<String>,
    pub reason: ExitReason,
}

/// An instance as it is there.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Seen {
    pub id: String,
    pub environment_id: String,
    pub state: SeenState,
}

/// One line of an instance's output, its time first.
#[derive(Debug)]
pub enum RawOutput {
    Line {
        time: String,
        stream: LogStream,
        bytes: Vec<u8>,
        cut: bool,
    },
    /// Why there is no more of it, where that is not its end.
    Broken(String),
}

#[derive(Debug, Clone, Default)]
pub struct OutputRange {
    pub follow: bool,
    /// RFC 3339.
    pub since: Option<String>,
    pub until: Option<String>,
    pub tail: Option<u64>,
}

/// A preparation to run by itself, with one way out.
pub struct PreparationSpec {
    pub id: String,
    pub runtime: String,
    pub arguments: Vec<String>,
    pub environment: Vec<(String, String)>,
    /// What it may write.
    pub tree: PathBuf,
    /// The Unix socket of its one way out, in a directory of its own.
    pub way_out: PathBuf,
    /// What it reaches that way out as.
    pub way_out_host: &'static str,
    pub way_out_port: u16,
    pub subnet: Subnet,
    /// The uid it runs as, and the gid of the same number: its own.
    pub user: u32,
    pub memory_mib: u64,
    pub cpu_millicores: u64,
}

/// A preparation on the machine's own files and loopback (`Instances::host`): nothing is closed to it but by
/// what it is given, so its one way out is an address and a token in its environment, its tree is where its
/// arguments and environment already name it, and it runs as this program's user.
pub struct LoopbackPreparation {
    pub id: String,
    pub runtime: String,
    pub arguments: Vec<String>,
    pub environment: Vec<(String, String)>,
    /// What it may write, which it is run in.
    pub tree: PathBuf,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PreparationEnd {
    pub code: i64,
    pub out_of_memory: bool,
    /// What it wrote, within the bounds of it.
    pub document: Vec<u8>,
    pub document_cut: bool,
    /// The end of what it said of its progress.
    pub progress: String,
}

/// What makes instances, as it is.
#[derive(Debug, Clone, PartialEq)]
pub struct Found {
    pub engine: EngineFacts,
    pub machine: MachineFacts,
    pub platform: Platform,
    pub capacity: Capacity,
}

/// What of a machine nothing may be reached on from an instance.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Closed {
    /// From where.
    pub pool: Option<Subnet>,
    /// Beside link-local addresses.
    pub networks: Vec<Subnet>,
    /// The machine's own, whichever of its addresses they are asked at.
    pub ports: Vec<u16>,
    /// The users whose programs on the machine reach applications: root and the edge's.
    pub admitted: Vec<u32>,
    /// The machine forwards for the pool itself, where nothing else does.
    pub forwarding: Option<Forwarding>,
}

/// What a machine that forwards for its applications' networks tells them by.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Forwarding {
    /// What the name of each application's network begins with.
    pub networks: String,
    /// The interface of each network there is now, by which what passes within one is told from what passes
    /// between two.
    pub interfaces: Vec<String>,
}

/// What a session's workload is made of on a machine: its front, as the session's user, in a network of its own.
/// Its variables hold its front's token, so it is never shown.
pub struct SessionUnitSpec {
    pub id: String,
    pub user: u32,
    pub group: u32,
    pub subnet: Subnet,
    pub address: Ipv4Addr,
    /// The session's storage: `workspace` and `state` below it, its user's.
    pub storage: PathBuf,
    /// What runs the front: the agent's own executable, which is the session supervisor too.
    pub supervisor: PathBuf,
    /// The front's variables.
    pub environment: Vec<(String, String)>,
    pub memory_mib: u64,
    pub cpu_millicores: u64,
}

/// Where a session's workload sees what it is given.
pub const SESSION_WORKSPACE_AT: &str = "/workspace";
pub const SESSION_STATE_AT: &str = "/state";

/// Which of the machine's `sessions` settings a driver honours.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct SessionsHonoured {
    pub user: bool,
    pub resources: bool,
    pub containers: bool,
}

/// What runs sessions' workloads on a machine, one unit of the driver's each.
pub trait SessionUnits {
    /// Makes and starts a session's workload; one that runs already is left as it is.
    fn start<'a>(&'a self, spec: &'a SessionUnitSpec) -> Done<'a, ()>;

    /// How a session's front stands; `None` where nothing of its workload is there.
    fn seen<'a>(&'a self, id: &'a str) -> Done<'a, Option<SeenState>>;

    /// Ends a session's workload and removes what it was made of but its storage.
    fn stop<'a>(&'a self, id: &'a str) -> Done<'a, ()>;

    /// Every session workload there is, with the range its network has.
    fn all(&self) -> Done<'_, Vec<(String, Subnet)>>;

    /// Where a workload finds a runtime this machine holds at `runtime`, put where running workloads see it too.
    fn runtime_inside<'a>(&'a self, runtime: &'a str) -> Done<'a, String>;

    /// The words after `runtime` (as `load_runtime` named it) and before `run` (none but for a test's stand-in).
    fn runtime_arguments(&self, _: &str) -> Vec<String> {
        Vec::new()
    }

    /// What runs a session's apps and session agent apart from its front, one unit each; `None` where the front
    /// runs them in its own process.
    fn slots(&self) -> Option<&dyn SessionSlots> {
        None
    }
}

/// One unit of a session's workload apart from its front: a slot (the session supervisor's slot role) its front
/// drives an app's runs, or the session agent's, through. Its variables hold its token, so it is never shown.
pub struct SlotUnitSpec {
    pub session_id: String,
    /// What it is told by among the session's: `app-<name>` or `agent`.
    pub name: String,
    /// What [`Instances::load_runtime`] answered of the runtime its runs run on.
    pub runtime: String,
    pub user: u32,
    pub group: u32,
    /// Its address in the session's network, and the port its supervisor listens on there.
    pub address: Ipv4Addr,
    pub port: u16,
    pub token: String,
    /// The session's storage, as [`SessionUnitSpec::storage`].
    pub storage: PathBuf,
    pub memory_mib: u64,
    pub cpu_millicores: u64,
    /// Whether it is given where its session's container engine is reached (an app's slot).
    pub engine: bool,
}

/// A slot unit as it is there.
#[derive(Clone, PartialEq, Eq)]
pub struct SeenSlot {
    pub name: String,
    pub runtime: String,
    pub state: SeenState,
    pub user: u32,
    pub group: u32,
    pub address: Ipv4Addr,
    pub port: u16,
    pub token: String,
    pub memory_mib: u64,
    pub cpu_millicores: u64,
    /// Whether it was given where its session's container engine is reached.
    pub engine: bool,
}

/// How a session's containers are served: as many as it may hold (none: no engine is served), its range, the user
/// its app slots run as, who reaches the engine, and what each container is given.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ContainersWanted {
    pub max: u64,
    pub subnet: Subnet,
    pub user: u32,
    pub group: u32,
    pub memory_mib: u64,
    pub cpu_millicores: u64,
}

/// What runs the slot units of sessions' workloads, each beside its session's front in the session's network.
pub trait SessionSlots {
    /// Makes and starts a slot unit, with the supervisor its session's front was made with.
    fn start<'a>(&'a self, spec: &'a SlotUnitSpec) -> Done<'a, ()>;

    /// The slot units of a session there are.
    fn seen<'a>(&'a self, session_id: &'a str) -> Done<'a, Vec<SeenSlot>>;

    /// Gives a running slot unit other resources.
    fn resize<'a>(&'a self, session_id: &'a str, name: &'a str, memory_mib: u64, cpu_millicores: u64) -> Done<'a, ()>;

    /// Ends a slot unit, its run with it, and removes it.
    fn remove<'a>(&'a self, session_id: &'a str, name: &'a str) -> Done<'a, ()>;

    /// Serves a session's containers as `wanted` says, before any app slot is made with where the engine is
    /// reached: listening while `max` is above 0, its containers given what each is given where that changed.
    fn containers<'a>(&'a self, session_id: &'a str, wanted: &'a ContainersWanted) -> Done<'a, ()>;

    /// What an app's runs reach the session's container engine by, while it is served; nothing otherwise.
    fn container_values(&self, session_id: &str) -> Vec<(String, String)>;
}

pub trait Instances {
    /// The name and the label of the driver, and its settings (JSON Schema).
    fn describe(&self) -> (&'static str, &'static str, Vec<String>);

    fn find(&self) -> Done<'_, Found>;

    /// Everything it has to have, each as a check.
    fn check(&self) -> Work<'_, Vec<CheckResult>>;

    /// Has a runtime, verified by the digest it is named by, and answers its name here.
    fn load_runtime<'a>(
        &'a self,
        session: &'a Session,
        runtime: &'a Runtime,
    ) -> Work<'a, Result<String, MaterialError>>;

    /// The name a runtime would have here; `None` for one this does not run.
    fn runtime_name(&self, runtime: &Runtime) -> Option<String>;

    /// Removes every runtime but those named.
    fn retain_runtimes<'a>(&'a self, keep: &'a BTreeSet<String>) -> Done<'a, ()>;

    /// The network of an environment; one of another range is made anew, which needs nothing on it.
    fn ensure_network<'a>(&'a self, names: &'a Names, subnet: Subnet) -> Done<'a, ()>;

    fn remove_network<'a>(&'a self, environment_id: &'a str) -> Done<'a, ()>;

    /// The ranges in use here that are not this agent's environments'.
    fn other_subnets(&self) -> Done<'_, Vec<Subnet>>;

    /// What of this machine is the control plane's.
    fn control_plane_subnets(&self) -> Done<'_, Vec<Subnet>>;

    /// Makes an instance; one made already is left as it is.
    fn create<'a>(&'a self, spec: &'a InstanceSpec) -> Done<'a, ()>;

    fn start<'a>(&'a self, id: &'a str) -> Done<'a, ()>;

    /// Asks it to end, and ends it after `seconds`.
    fn stop<'a>(&'a self, id: &'a str, seconds: u64) -> Done<'a, ()>;

    /// Ends at once everything that still runs, a quit's deadline over; a driver whose workloads outlive the
    /// program has nothing to end.
    fn end_all(&self) -> Done<'_, ()> {
        Box::pin(std::future::ready(Ok(())))
    }

    /// Removes it and what it wrote.
    fn remove<'a>(&'a self, id: &'a str) -> Done<'a, ()>;

    /// The instances of an environment, or of all.
    fn seen<'a>(&'a self, environment_id: Option<&'a str>) -> Done<'a, Vec<Seen>>;

    /// Tells `ended` of an environment one of whose instances ended, or of a session (by its id) one of whose
    /// units ended, for as long as it is awaited.
    fn watch(&self, ended: Rc<dyn Fn(&str)>) -> Work<'_, ()>;

    fn output<'a>(&'a self, id: &'a str, range: &'a OutputRange) -> Done<'a, mpsc::Receiver<RawOutput>>;

    /// Runs a preparation to its end; dropping it ends it.
    fn prepare<'a>(&'a self, spec: &'a PreparationSpec) -> Done<'a, PreparationEnd>;

    /// Runs a preparation of a machine whose instances are `host` to its end; dropping it ends it.
    fn prepare_on_loopback<'a>(&'a self, _: &'a LoopbackPreparation) -> Done<'a, PreparationEnd> {
        Box::pin(std::future::ready(Err(EngineError::Refused("this machine prepares in a network of its own".to_owned()))))
    }

    /// Removes what an earlier run left of preparations.
    fn clear_preparations(&self) -> Done<'_, ()>;

    /// Removes everything it ever made.
    fn teardown(&self) -> Done<'_, ()>;

    /// The uids its workloads take, one each; `None` where they run as this program's own user.
    fn uids(&self) -> Option<UidRange>;

    /// Whether its instances run on the machine's own files and loopback, as this program's user: an instance is
    /// then given the machine's paths and no mounts, every port it listens on is the machine's allocator's
    /// (`machine/ports.rs`), and no range, network or service address is made for it.
    fn host(&self) -> bool {
        false
    }

    /// Whether this machine forwards for the pool itself, and by which networks.
    fn forwarding(&self) -> Option<Forwarding> {
        None
    }

    /// Where instances' output is read from, as the target's `logs` capability tells it.
    fn output_kept(&self) -> &'static str {
        "Output is read from the instances there are."
    }

    /// What one workload has of the machine beside its instances, in MiB.
    fn workload_overhead_mib(&self) -> u64 {
        0
    }

    /// What runs sessions here; `None` where the driver runs none.
    fn sessions(&self) -> Option<&dyn SessionUnits> {
        None
    }

    /// Which of the machine's `sessions` settings the driver honours, and so admits.
    fn sessions_honoured(&self) -> SessionsHonoured {
        SessionsHonoured::default()
    }

    /// Whether it runs desktop apps, whose windows open on the user's desktop: `None` where it runs none, else
    /// how this machine's graphical session was found (`Ok`) or why it has none (`Err`), as a sentence each.
    fn desktop_host(&self) -> Option<Result<String, String>> {
        None
    }

    /// A workload's uid was let go: what was kept for it beside its instances goes too.
    fn released<'a>(&'a self, workload: Workload, id: &'a str) -> Done<'a, ()> {
        let _ = (workload, id);
        Box::pin(std::future::ready(Ok(())))
    }
}
