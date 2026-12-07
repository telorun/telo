//! **Sessions, the second workload kind**: the agent's half of an editor session, its substrate. What the
//! control plane wants of each session (the desired item `session`) is made true here — the workload made,
//! suspended, adopted after a restart and removed, its front driven over one control connection, its events
//! relayed and its hosts put in the route table — over a port (`SessionWorkloads`) that a driver implements
//! and that names nothing of how a workload is run. Terminal, file and debug bytes never pass here: they go edge
//! → front. No Node twin.

pub mod capability;
pub mod container_engine;
pub mod container_request;
pub mod front;
pub mod routes;
mod substrate;

use std::collections::BTreeMap;
use std::net::{IpAddr, SocketAddr};
use std::ops::RangeInclusive;

use serde::{Deserialize, Serialize};
use telo_agent_protocol::{Runtime, SessionAgent, SessionApp};

pub use self::substrate::{recorded, recorded_ports, Sessions};
pub(crate) use self::substrate::{Record as WorkloadRecord, Why};
use crate::driver::Session;
use crate::Work;

/// Why something of a workload was not done.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WorkloadError {
    /// It may be done another time.
    Unavailable(String),
    /// It will not be done as asked.
    Refused(String),
}

impl WorkloadError {
    pub fn why(&self) -> &str {
        match self {
            Self::Unavailable(why) | Self::Refused(why) => why,
        }
    }
}

pub type Done<'a, T> = Work<'a, Result<T, WorkloadError>>;

/// What a session's workload is made with: its front is started with these.
pub struct WorkloadSpec<'a> {
    pub session_id: &'a str,
    /// When the workload was made, as the control plane's store records it: the front lives 6 h from it.
    pub created_at: &'a str,
    /// The bearer token the front's control connection takes.
    pub token: &'a str,
}

/// Where a session's front is reached, as its workload was made.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontAt {
    /// Its control listener, which the agent alone connects to.
    pub control: SocketAddr,
    /// Its session-origin listener, which the session's origin host leads to.
    pub session: SocketAddr,
    /// Where the session's apps' ports are reached.
    pub ports: IpAddr,
}

/// How a session's workload stands.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WorkloadSeen {
    Running,
    /// Its front ended, with its exit status where one is known.
    Ended(Option<i64>),
    /// There is none.
    Missing,
}

/// A slot a session's runs are wanted to go to apart from its front: an app's, or the session agent's.
pub struct SlotWanted<'a> {
    /// What it is told by among the session's: [`app_slot`] or [`AGENT_SLOT`].
    pub name: String,
    /// The telo its runs run on.
    pub runtime: &'a Runtime,
    /// The ports its runs listen on, which its own listener keeps off.
    pub ports: Vec<u16>,
    /// Whether its runs reach the session's container engine: an app's do, the session agent's do not.
    pub engine: bool,
}

/// The slot of the session agent.
pub const AGENT_SLOT: &str = "agent";

/// The slot of an app.
pub fn app_slot(app: &str) -> String {
    format!("app-{app}")
}

/// Where a slot's supervisor is reached by the front, and the token it takes: the front's `desired` `slot`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SlotAt {
    pub address: SocketAddr,
    pub token: String,
}

/// How one slot a session's runs are wanted to go to stands, answered apart from every other.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SlotMade {
    /// Made: where its supervisor is reached.
    At(SlotAt),
    /// Being made or placed: looked at again soon.
    Pending(String),
    /// It cannot be made now, as the error says.
    Failed(WorkloadError),
}

/// What a declared port of an app is named by among a session's shared ports.
pub fn app_port(app: &str, port: u16) -> String {
    format!("app:{app}:{port}")
}

/// What an app's debug stream is named by among a session's shared ports.
pub fn inspect_port(app: &str) -> String {
    format!("inspect:{app}")
}

/// What the session agent's port is named by among a session's shared ports.
pub const AGENT_PORT: &str = "agent";

/// The exit status of a front whose 6 h lifetime is over.
pub const LIFETIME_OVER: i64 = 3;

/// **The session workloads port**: what makes, stops and removes a session's workload where a driver runs it.
pub trait SessionWorkloads {
    /// Makes a session's workload and starts its front; one that runs already is left as it is.
    fn start<'a>(&'a self, spec: &'a WorkloadSpec<'a>) -> Done<'a, FrontAt>;

    fn seen<'a>(&'a self, session_id: &'a str) -> Done<'a, WorkloadSeen>;

    /// Ends a session's workload, its runs with it, and removes what it was made of; its storage is kept.
    fn stop<'a>(&'a self, session_id: &'a str) -> Done<'a, ()>;

    /// Removes a session's storage, once its workload is stopped.
    fn remove<'a>(&'a self, session_id: &'a str) -> Done<'a, ()>;

    /// The executable and arguments before `run` a front runs an app on `runtime` by, the runtime had where it is
    /// not yet.
    fn app_command<'a>(&'a self, session: &'a Session, runtime: &'a Runtime) -> Done<'a, Vec<String>>;

    /// What an app's runs get beside their own environment, which these override: the host values and the number
    /// of each declared port, by its `env`.
    fn host_values(&self, session_id: &str, app: &SessionApp) -> Vec<(String, String)>;

    /// What the session agent is given beside its own environment, which these override: the host values and
    /// its port, by its `portEnv`.
    fn agent_values(&self, session_id: &str, agent: &SessionAgent) -> Vec<(String, String)>;

    /// Where sessions share the machine's loopback with each other and everything else: the ports a session's runs
    /// listen on, by name ([`app_port`], [`inspect_port`], [`AGENT_PORT`]), those of `had` kept where nothing else
    /// listens there; `None` where each session has a network of its own, and a declared port is its own number.
    fn shared_ports(
        &self,
        session_id: &str,
        had: &BTreeMap<String, u16>,
        names: &[String],
    ) -> Option<Result<BTreeMap<String, u16>, WorkloadError>> {
        let _ = (session_id, had, names);
        None
    }

    /// The loopback ports inside the workload its apps' kernels' debug streams may be put on.
    fn inspect_ports(&self) -> RangeInclusive<u16>;

    /// The slots of a session's workload made as `wanted` says, every other one removed: how each stands, by its
    /// name, every one of `wanted` named and answered apart, so one that cannot be made holds no other back;
    /// `None` where the front runs every run in its own process. An error is the workload's as a whole. The front's
    /// workload is there.
    fn slots<'a>(
        &'a self,
        session: &'a Session,
        session_id: &'a str,
        wanted: &'a [SlotWanted<'a>],
    ) -> Done<'a, Option<BTreeMap<String, SlotMade>>>;
}
