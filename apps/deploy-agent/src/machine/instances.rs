//! **The instances port** of drivers that run on a machine: what makes instances, networks and preparations
//! there. Nothing here names a container. No Node twin.

use std::collections::BTreeSet;
use std::net::Ipv4Addr;
use std::path::PathBuf;
use std::rc::Rc;

use telo_deploy_agent_protocol::{
    Capacity, CheckResult, EngineFacts, ExitReason, LogStream, MachineFacts, Platform, Runtime,
};
use tokio::sync::mpsc;

use super::closures::MaterialError;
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
    pub memory_mib: u64,
    pub cpu_millicores: u64,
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

    /// Removes it and what it wrote.
    fn remove<'a>(&'a self, id: &'a str) -> Done<'a, ()>;

    /// The instances of an environment, or of all.
    fn seen<'a>(&'a self, environment_id: Option<&'a str>) -> Done<'a, Vec<Seen>>;

    /// Tells `ended` of an environment one of whose instances ended, for as long as it is awaited.
    fn watch(&self, ended: Rc<dyn Fn(&str)>) -> Work<'_, ()>;

    fn output<'a>(&'a self, id: &'a str, range: &'a OutputRange) -> Done<'a, mpsc::Receiver<RawOutput>>;

    /// Runs a preparation to its end; dropping it ends it.
    fn prepare<'a>(&'a self, spec: &'a PreparationSpec) -> Done<'a, PreparationEnd>;

    /// Removes what an earlier run left of preparations.
    fn clear_preparations(&self) -> Done<'_, ()>;

    /// Removes everything it ever made.
    fn teardown(&self) -> Done<'_, ()>;
}
