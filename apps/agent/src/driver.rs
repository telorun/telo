//! **The driver port**: what runs what is asked for. The agent speaks the contract, keeps the ledger's
//! generations and reports; a driver makes instances of it, on a machine or in a cluster. Nothing here names
//! a container. No Node twin.

use std::cell::RefCell;
use std::path::{Path, PathBuf};
use std::rc::Rc;

use telo_agent_protocol::{
    ApplicationContract, CheckResult, Diagnostic, EnvironmentHealth, EnvironmentState, Facts, ForwardState,
    FrontEvent, Grant, Instance, LogEndCode, LogGapReason, LogInstanceState, LogStream, ObservedCopy,
    ObservedDeployment, ObservedFront, ObservedReplicas, ObservedRoute, ObservedSessionAgent, ObservedSessionRoute, Outcome,
    PreparationRefusal, PresentPreparation, Redactor, SealingKeyPair, Serving, SessionState, StoredClosure,
    TargetSettings, VolumeState,
};
use telorun_deploy_protocol::OutcomeCode;
use telorun_release_signature::{ImageRole, ReleasePayload};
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
    /// What runs a session's front, for a test whose own program is another.
    pub supervisor: Option<PathBuf>,
    /// The image a docker session's front runs in, for a test whose supervisor needs files beside it.
    pub session_image: Option<String>,
    /// How long a successor has to reach the control plane.
    pub update_within: Option<std::time::Duration>,
    /// Where the program keeps its state.
    pub state: Option<PathBuf>,
    /// Where `enroll` writes the machine's `agent.env` and token (`/etc/telo-agent`).
    pub etc: Option<PathBuf>,
    /// Where the program runs, whatever the machine says.
    pub place: Option<crate::drivers::Place>,
    /// Workloads run as this program's own user: a test with no right to give files to another.
    pub own_user: bool,
    /// The session router it carries, in place of the one embedded in this executable.
    pub router: Option<crate::machine::router::RouterProgram>,
    /// The graphical session desktop apps open their windows in (`Ok`), or why there is none, whatever this
    /// process's is.
    pub graphical: Option<Result<String, String>>,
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
    /// The target's default base domain, which session hosts are made under, as the desired state read last says.
    pub session_base_domain: Rc<RefCell<Option<String>>>,
    /// The host the control plane minted for the target, as the desired state read last says: where a driver whose
    /// edge is a routing layer answers another machine's edge.
    pub edge_host: Rc<RefCell<Option<String>>>,
    /// The hosts the control plane itself is answered at, which the agent of its own target leads to it, as the
    /// desired state read last says; `None` until an answer was read.
    pub control_plane_hosts: Rc<RefCell<Option<Vec<String>>>>,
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

/// A session as its driver sees it.
#[derive(Debug, Clone, PartialEq)]
pub struct SessionView {
    /// Of the item it was observed under: the state, message, routes and agent are that generation's.
    pub generation: u64,
    pub state: SessionState,
    pub message: Option<String>,
    /// Its front's `hello`, while one is attached.
    pub front: Option<ObservedFront>,
    /// The front's events of `front.instance` no answered report carried yet, in order.
    pub events: Vec<FrontEvent>,
    pub routes: Vec<ObservedSessionRoute>,
    /// Why the agent the item names is not given to the front, while it is not.
    pub agent: Option<ObservedSessionAgent>,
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
    /// What the closure says it is; none for a source's build, which is prepared as an archive afterwards.
    pub contract: Option<ApplicationContract>,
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

    /// How a session the ledger holds stands; `None` for a driver that runs no sessions.
    fn session(&self, _id: &str) -> Option<SessionView> {
        None
    }

    /// A report carrying a session's events through `seq` of its front `instance` was answered: they are let go.
    fn session_events_answered(&self, _id: &str, _instance: &str, _seq: u64) {}

    /// How the hosts of a present share the ledger holds stand; `None` for a driver that routes no shares.
    fn share(&self, _id: &str) -> Option<telo_agent_protocol::ObservedShare> {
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

    /// The features the control plane's last answer holds.
    fn features(&self, features: &[String]) {
        let _ = features;
    }

    /// The program is stopped. What runs goes on running, and is adopted at the next start; but where what it
    /// runs ends with the program anyway (the host driver), it is stopped first, each within its grace, and
    /// started again from the ledger at the next start. `deadline` is the owner's: each is stopped within the
    /// smaller of its grace and the time left, and what still lives at the deadline is ended.
    fn quit(&self, deadline: Option<std::time::Instant>) -> Work<'_, ()> {
        let _ = deadline;
        Box::pin(std::future::ready(()))
    }
}

/// A driver, and where it keeps the ledger.
pub struct Opened {
    pub driver: Rc<dyn Driver>,
    pub ledger: Rc<dyn Ledger>,
    /// `None` where this program is run by nothing that could run another beside it.
    pub replacement: Option<Rc<dyn Replacement>>,
}

/// One executable of a release's signed files: what the control plane serves under `name`, to be held to `bytes`
/// and `sha256` while it is written.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SuccessorExecutable {
    pub name: String,
    pub arch: String,
    pub bytes: u64,
    /// Lowercase hex.
    pub sha256: String,
}

/// The agent's next release as its signature names it: the artifacts of each way to run it, and each driver's
/// replacement takes the one it runs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Successor {
    pub version: String,
    /// The digest of the image's index, every platform's, as the release signs it: what a cluster's nodes pull.
    pub index: Option<String>,
    /// The image's `(architecture, manifest digest)` of each platform.
    pub platforms: Vec<(String, String)>,
    /// The agent's executables, one for each architecture.
    pub executables: Vec<SuccessorExecutable>,
}

impl Successor {
    /// What a verified release names of the agent; none at all is a release that holds no agent.
    pub fn of(release: &ReleasePayload) -> Result<Self, String> {
        let image = release.images.iter().find(|image| image.role == ImageRole::DeployAgent);
        let platforms: Vec<(String, String)> = image
            .into_iter()
            .flat_map(|image| &image.platforms)
            .filter(|platform| platform.os == "linux")
            .map(|platform| (platform.arch.clone(), platform.digest.clone()))
            .collect();
        let executables: Vec<SuccessorExecutable> = release
            .files
            .iter()
            .filter(|file| file.role == "agent" && file.os.as_deref() == Some("linux"))
            .filter_map(|file| {
                Some(SuccessorExecutable {
                    name: file.name.clone(),
                    arch: file.arch.clone()?,
                    bytes: file.bytes,
                    sha256: file.sha256.clone(),
                })
            })
            .collect();
        if platforms.is_empty() && executables.is_empty() {
            return Err("it holds no agent".to_owned());
        }
        let index = image.map(|image| image.digest.clone());
        Ok(Self { version: release.version.clone(), index, platforms, executables })
    }

    /// The executable for an architecture.
    pub fn executable(&self, arch: &str) -> Option<&SuccessorExecutable> {
        self.executables.iter().find(|executable| executable.arch == arch)
    }
}

/// What runs an agent's next release beside it, and lets that one take its place. `id` names one of the two.
pub trait Replacement {
    /// Has the next release's program from the control plane's download route, verified against what its
    /// signature names, and starts it as this one's successor. It is not started again by itself until it says so.
    fn start_successor<'a>(&'a self, session: &'a Session, successor: &'a Successor) -> Work<'a, Result<(), String>>;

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

    /// Whether the successor goes on as the agent once it holds the ledger. Where it does not, its program is put
    /// in the predecessor's place ([`hand_over`](Self::hand_over)), the predecessor is started, and the successor
    /// ends as soon as that one holds the ledger.
    fn stays(&self) -> bool {
        true
    }

    /// Puts this program where the predecessor `id` is run from, keeping the predecessor's own until
    /// [`take_place`](Self::take_place). Only where the successor does not stay.
    fn hand_over<'a>(&'a self, id: &'a str) -> Work<'a, Result<(), String>> {
        let _ = id;
        Box::pin(std::future::ready(Ok(())))
    }

    /// Puts the predecessor's own program back where it was. Only where the successor does not stay.
    fn give_back<'a>(&'a self, id: &'a str) -> Work<'a, Result<(), String>> {
        let _ = id;
        Box::pin(std::future::ready(Ok(())))
    }

    /// Is started again by nothing, and removes this agent's own container, this process with it: the end of a
    /// teardown. With `purge` the state directory goes too, empty by now: what holds it from outside the agent's
    /// container finishes, removing the container, then the directory, then itself.
    fn remove_itself<'a>(&'a self, state: &'a Path, purge: bool) -> Work<'a, Result<(), String>>;
}

/// One of the drivers the executable holds.
pub struct Registration {
    pub name: &'static str,
    /// What this machine has for the driver, or why it has none: `enroll` lists it. Opens nothing.
    pub probe: fn(Replaced) -> Work<'static, Result<String, String>>,
    pub open: fn(Surroundings) -> Work<'static, Result<Opened, Refusal>>,
}

/// An outcome, by its code, a sentence that names nothing of the machine, and what may.
pub fn outcome(code: OutcomeCode, message: impl Into<String>, detail: Option<String>) -> Outcome {
    const CHARACTERS: usize = telo_agent_protocol::bounds::MESSAGE_CHARACTERS;
    let cut = |text: String| text.chars().take(CHARACTERS).collect::<String>();
    Outcome { code: code.as_str().to_owned(), message: cut(message.into()), detail: detail.map(cut) }
}

#[cfg(test)]
mod tests {
    use telorun_release_signature::{ReleaseFile, ReleaseImage, ReleaseImagePlatform, ReleaseProduct};

    use super::*;

    fn payload(images: Vec<ReleaseImage>, files: Vec<ReleaseFile>) -> ReleasePayload {
        ReleasePayload {
            product: ReleaseProduct::ControlPlane,
            version: "0.9.0".to_owned(),
            published_at: "2026-01-01T00:00:00Z".to_owned(),
            images,
            files,
            contracts: None,
            agent_generations: None,
        }
    }

    fn file(name: &str, role: &str, arch: Option<&str>) -> ReleaseFile {
        ReleaseFile {
            name: name.to_owned(),
            role: role.to_owned(),
            os: arch.map(|_| "linux".to_owned()),
            arch: arch.map(str::to_owned),
            libc: arch.map(|_| None),
            bytes: 7,
            sha256: "ab".repeat(32),
        }
    }

    #[test]
    fn a_successor_holds_the_image_platforms_and_the_executables_each_driver_takes_its_own_of() {
        let image = ReleaseImage {
            role: ImageRole::DeployAgent,
            repository: "r".to_owned(),
            tag: "0.9.0".to_owned(),
            digest: "sha256:aa".to_owned(),
            platforms: vec![ReleaseImagePlatform {
                os: "linux".to_owned(),
                arch: "arm64".to_owned(),
                libc: None,
                abi: None,
                digest: "sha256:bb".to_owned(),
            }],
        };
        let files = vec![
            file("telo-agent-0.9.0-linux-amd64", "agent", Some("amd64")),
            file("telo-agent-0.9.0-linux-arm64", "agent", Some("arm64")),
            file("install.sh", "agent-install", None),
            file("caddy_2.tar.gz", "deploy-proxy", Some("amd64")),
        ];
        let successor = Successor::of(&payload(vec![image], files)).unwrap();
        assert_eq!(successor.platforms, [("arm64".to_owned(), "sha256:bb".to_owned())]);
        assert_eq!(successor.index.as_deref(), Some("sha256:aa"));
        assert_eq!(successor.executables.len(), 2);
        assert_eq!(successor.executable("arm64").map(|file| file.name.as_str()), Some("telo-agent-0.9.0-linux-arm64"));
        assert!(successor.executable("riscv").is_none());
        assert!(Successor::of(&payload(Vec::new(), Vec::new())).is_err());
    }
}
