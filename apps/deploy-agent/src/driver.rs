//! **The driver port**: what runs what is asked for. The agent speaks the contract, keeps the ledger's
//! generations and reports; a driver makes instances of it, on a machine or in a cluster. Nothing here names
//! a container. No Node twin.

use std::cell::RefCell;
use std::path::{Path, PathBuf};
use std::rc::Rc;

use telo_deploy_agent_protocol::{
    ApplicationContract, CheckResult, Diagnostic, EnvironmentHealth, EnvironmentState, Facts, ForwardState, Grant,
    ImageArtifact, Instance, LogEndCode, LogGapReason, LogInstanceState, LogStream, ObservedCopy, ObservedDeployment,
    ObservedReplicas, ObservedRoute, Outcome, PreparationRefusal, PresentPreparation, Redactor, SealingKeyPair,
    Serving, StoredClosure, TargetSettings, VolumeState,
};
use telorun_deploy_protocol::OutcomeCode;
use tokio::sync::{mpsc, Notify};

use crate::config::Config;
use crate::control_plane::ControlPlane;
use crate::error::Refusal;
use crate::holdings::{Changed, Holdings};
use crate::ledger::Ledger;
use crate::Work;

/// What a driver is opened with: the machine, before it is anybody's agent.
pub struct Surroundings {
    /// Where the agent keeps what it has, by the same path for whatever runs instances.
    pub state: PathBuf,
    /// This installation, which everything it makes is told by.
    pub machine: String,
    pub config: Rc<Config>,
    pub replaced: Replaced,
}

/// What a test replaces.
#[derive(Clone, Default)]
pub struct Replaced {
    /// The socket the engine is asked over.
    pub engine: Option<PathBuf>,
    /// There is no packet filter: the test has no right to the machine's own network.
    pub open_network: bool,
    /// What the packet filter's table is called.
    pub table: Option<String>,
    /// Another agent's things on the same engine are left to it.
    pub shared_engine: bool,
    pub edge: Option<Rc<dyn crate::machine::edge::Edge>>,
    pub edge_options: crate::machine::caddy::configuration::EdgeOptions,
    pub faults: Faults,
    /// What it has, whatever the machine has.
    pub memory_mib: Option<u64>,
    pub healthy_for: Option<std::time::Duration>,
    /// What is run as the relay, for a test whose own program is another.
    pub relay: Option<PathBuf>,
    /// How long a successor has to reach the control plane.
    pub update_within: Option<std::time::Duration>,
    /// Where the program keeps its state.
    pub state: Option<PathBuf>,
}

type Reached = Rc<dyn Fn(&str) -> bool>;

/// Named points of the work, where a test stops the agent as a kill would.
#[derive(Clone, Default)]
pub struct Faults(Option<Reached>);

impl Faults {
    /// `dies` is asked at each point; the agent goes no further where it says so.
    pub fn at(dies: impl Fn(&str) -> bool + 'static) -> Self {
        Self(Some(Rc::new(dies)))
    }

    /// Never resolves where a test says the agent dies.
    pub async fn reached(&self, point: &str) {
        if self.0.as_ref().is_some_and(|dies| dies(point)) {
            std::future::pending::<()>().await;
        }
    }
}

/// Whose agent it is, for as long as it runs.
pub struct Session {
    pub control_plane: ControlPlane,
    pub keys: SealingKeyPair,
    pub target_id: String,
}

/// What a driver does its work with, once it is somebody's agent.
#[derive(Clone)]
pub struct Context {
    pub holdings: Rc<Holdings>,
    pub session: Rc<Session>,
    /// Notified of whatever a report would say otherwise than the last.
    pub changed: Rc<Notify>,
    /// The target's settings read last.
    pub settings: Rc<RefCell<Option<TargetSettings>>>,
}

impl Context {
    pub fn may_prepare(&self, config: &Config) -> bool {
        config.honours(&Grant::Prepare)
            && self.settings.borrow().as_ref().is_some_and(|settings| settings.grants.contains(&Grant::Prepare))
    }
}

/// An environment as its driver sees it.
#[derive(Debug, Clone, PartialEq)]
pub struct EnvironmentView {
    pub state: EnvironmentState,
    pub deployment: Option<ObservedDeployment>,
    pub serving: Option<Serving>,
    pub health: EnvironmentHealth,
    pub replicas: ObservedReplicas,
    pub scaling: Option<Outcome>,
    pub instances: Vec<Instance>,
    pub routes: Vec<ObservedRoute>,
}

impl Default for EnvironmentView {
    fn default() -> Self {
        Self {
            state: EnvironmentState::Running,
            deployment: None,
            serving: None,
            health: EnvironmentHealth::Unknown,
            replicas: ObservedReplicas { wanted: 0, ready: 0 },
            scaling: None,
            instances: Vec::new(),
            routes: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct VolumeView {
    pub state: VolumeState,
    pub capacity_mib: Option<u64>,
    pub used_mib: Option<u64>,
    pub directory: Option<String>,
    pub outcome: Option<Outcome>,
    /// How the copy its item names stands here.
    pub copy: Option<ObservedCopy>,
}

/// What output is wanted of an environment.
#[derive(Debug, Clone)]
pub struct OutputRequest {
    pub environment_id: String,
    pub follow: bool,
    pub since: Option<String>,
    pub until: Option<String>,
    pub tail: Option<u64>,
    pub instances: Option<Vec<String>>,
}

/// One thing of an environment's output, as its source has it: a line is whole, and its secrets are in it.
#[derive(Debug)]
pub enum Output {
    Line {
        time: String,
        instance: String,
        deployment_id: String,
        run: u64,
        stream: LogStream,
        bytes: Vec<u8>,
        /// It went on past what is read of one.
        cut: bool,
    },
    Instance {
        instance: String,
        deployment_id: String,
        state: LogInstanceState,
        run: u64,
    },
    Gap {
        instance: Option<String>,
        reason: LogGapReason,
        dropped: Option<u64>,
    },
    /// The backlog is over.
    Live,
    /// Nothing follows.
    End(LogEndCode, String),
}

/// How a forward stands.
#[derive(Debug, Clone, PartialEq)]
pub struct ForwardView {
    pub generation: u64,
    pub state: ForwardState,
    /// The address the edge it leads to saw this machine's requests come from.
    pub from: Vec<String>,
    pub message: Option<String>,
}

/// A preparation that came to nothing.
#[derive(Debug, Clone)]
pub struct PreparationFailure {
    pub outcome: Box<Outcome>,
    pub diagnostics: Vec<Diagnostic>,
    pub refusals: Vec<PreparationRefusal>,
    /// It may come to something another time: the control plane or the engine could not be reached.
    pub again: bool,
}

#[derive(Debug, Clone)]
pub struct Prepared {
    pub closure: StoredClosure,
    pub contract: ApplicationContract,
}

pub trait Driver {
    fn facts(&self) -> Facts;

    /// The settings of a target that this driver does not take, as a sentence each.
    fn check(&self) -> Work<'_, Vec<CheckResult>>;

    /// Begins the work, on tasks of its own that end with the agent.
    fn start(&self, context: Context) -> Work<'_, Result<(), Refusal>>;

    /// What was asked for changed, and is in the ledger.
    fn apply(&self, changed: &Changed);

    /// Everything is to be made true again.
    fn reconcile(&self);

    fn environment(&self, id: &str) -> Option<EnvironmentView>;

    fn volume(&self, id: &str) -> Option<VolumeView>;

    /// How a forward the ledger holds stands; `None` while that is not decided, and for a driver that forwards
    /// nothing.
    fn forward(&self, _id: &str) -> Option<ForwardView> {
        None
    }

    /// What somebody asked to see of an environment; its secrets are taken out by whoever sends it.
    fn output(&self, request: OutputRequest) -> Work<'_, mpsc::Receiver<Output>>;

    /// Takes a deployment's secrets out of its output; `None` where they are not known, and its output is
    /// shown to nobody.
    fn redactor(&self, environment_id: &str, deployment_id: &str) -> Work<'_, Option<Rc<Redactor>>>;

    /// Makes a closure and stores it, cut short when it is dropped.
    fn prepare<'a>(&'a self, item: &'a PresentPreparation) -> Work<'a, Result<Prepared, PreparationFailure>>;

    /// Removes everything it ever made on the machine; volumes only with `purge`.
    fn teardown(&self, purge: bool) -> Work<'_, Result<(), Refusal>>;
}

/// A driver, and where it keeps the ledger.
pub struct Opened {
    pub driver: Rc<dyn Driver>,
    pub ledger: Rc<dyn Ledger>,
    /// `None` where this program is run by nothing that could run another beside it.
    pub replacement: Option<Rc<dyn Replacement>>,
}

/// What runs an agent's next release beside it, and lets that one take its place. `id` names one of the two.
pub trait Replacement {
    /// Has the next release's program, verified by its digest, and starts it as this one's successor. It is
    /// not started again by itself until it says so.
    fn start_successor<'a>(
        &'a self,
        session: &'a Session,
        image: &'a ImageArtifact,
        version: &'a str,
    ) -> Work<'a, Result<(), String>>;

    /// The successor there is: whether it runs, and the end of what it said.
    fn successor(&self) -> Work<'_, Result<Option<(bool, String)>, String>>;

    fn remove_successor(&self) -> Work<'_, Result<(), String>>;

    /// Whether a predecessor runs; `None` where it is there no more.
    fn runs<'a>(&'a self, id: &'a str) -> Work<'a, Result<Option<bool>, String>>;

    /// Has this one started again by itself, as its predecessor is, or not.
    fn persist<'a>(&'a self, as_is: Option<&'a str>) -> Work<'a, Result<(), String>>;

    fn stop<'a>(&'a self, id: &'a str) -> Work<'a, Result<(), String>>;

    fn start<'a>(&'a self, id: &'a str) -> Work<'a, Result<(), String>>;

    /// Removes a predecessor, and takes the name it had.
    fn take_place<'a>(&'a self, id: &'a str, name: &'a str) -> Work<'a, Result<(), String>>;

    /// Is started again by nothing, and removes this agent's own container, this process with it: the end of a
    /// teardown. With `purge` the state directory goes too, empty by now: what holds it from outside the agent's
    /// container finishes, removing the container, then the directory, then itself.
    fn remove_itself<'a>(&'a self, state: &'a Path, purge: bool) -> Work<'a, Result<(), String>>;
}

/// One of the drivers the executable holds.
pub struct Registration {
    pub name: &'static str,
    pub open: fn(Surroundings) -> Work<'static, Result<Opened, Refusal>>,
}

/// An outcome, by its code, a sentence that names nothing of the machine, and what may.
pub fn outcome(code: OutcomeCode, message: impl Into<String>, detail: Option<String>) -> Outcome {
    const CHARACTERS: usize = telo_deploy_agent_protocol::bounds::MESSAGE_CHARACTERS;
    let cut = |text: String| text.chars().take(CHARACTERS).collect::<String>();
    Outcome { code: code.as_str().to_owned(), message: cut(message.into()), detail: detail.map(cut) }
}
