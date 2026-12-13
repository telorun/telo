//! An agent that runs nothing and speaks the whole wire, for a control plane's tests: it enrolls, reads the
//! desired state answer by answer, prepares closures and uploads them, brings deployments to the end its script
//! says, sends output and reports what changed, with a full pass at each start and whenever it is asked. Its
//! ledger follows the rules of the README's §2, so a restored control plane can be tested by it too. No Node
//! twin.

use std::collections::hash_map::DefaultHasher;
use std::collections::{BTreeMap, BTreeSet};
use std::fmt;
use std::future::Future;
use std::hash::{Hash, Hasher};
use std::pin::pin;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use aws_lc_rs::rand::{SecureRandom, SystemRandom};
use serde::Serialize;
use serde_json::{json, Map, Value};
use telorun_application_archive::{
    pack_archive, ArchiveApplication, ArchiveEvent, ArchiveFile, ArchiveIndex, ArchiveInput, ArchiveModule,
    ArchiveModuleKind, ArchiveReader, PackOptions, Sha2Sha256, SourceUnpackOptions, TransferError,
    APPLICATION_ARCHIVE_MEDIA_TYPE, APPLICATION_BOUNDS,
};
use telorun_deploy_protocol::{
    decode_token, encode_base64url, is_retryable, parse_problem, retry_after, ProblemDocument, TokenError, TokenKind,
};
use telorun_http_transport::http::header::{AUTHORIZATION, CONTENT_TYPE, RANGE, RETRY_AFTER};
use telorun_http_transport::http::{self, StatusCode};
use telorun_http_transport::{Body, Deadlines, HttpClient, IncomingBody, Request, Response, TransportError};
use tokio::time::{sleep, timeout};

use crate::bounds::{ANSWER_BYTES, CLOSURE_BYTES, DESIRED_BYTES, LOG_BATCH_ENTRIES, OBSERVED_ITEMS};
use crate::fake_copies::FakeTree;
use crate::{
    agent_authorization, agent_url, content_digest, parse_content_digest, read_build_stored, read_closure_stored,
    read_desired,
    read_enroll_response, read_log_batch_response, read_observed_response, seal_held_inputs, AbsentEnvironment,
    AgentRequestId, AgentSoftware, Allocated, ApplicationContract, BuildStored, Capacity, CheckRequest, CheckResult, CheckStatus,
    ClosureStored, ContractApplication, CopyRole, DeploymentProgress, Desired, DesiredEnvironment, DesiredForward,
    DesiredVolume, DriverFacts, EdgeEndpoint, EnrollRequest, EnrollResponse, EnvironmentHealth, EnvironmentNames,
    EnvironmentState, Facts, ForwardState, HeldDeployment, HeldEnvironment, HeldFor, Inputs, Instance,
    InstanceCapacity, InstanceHealth, InstanceState, LogContent, LogEnd, LogEndCode, LogEntry, LogLine, LogLive,
    LogStream, LogTail, LogText, MachineFacts, MissingParameter, Observed, ObservedCheck, ObservedCopy,
    ObservedDeployment, ObservedEnvironment, ObservedForward, ObservedPreparation, ObservedReplicas, ObservedResponse,
    ObservedRoute, ObservedVolume, Outcome, Platform, Preparation, PreparationStatus, PreparedVersion,
    PresentEnvironment, PresentLogTail, PresentPreparation, Redactor, Relation, RoutingState, SealedFor, SealingError,
    SealingKeyPair, Serving, ShapeError, SourceVersion, StoredClosure, Teardown, TlsState, VolumeCopy, VolumeState,
    ARCHIVE_DIGEST_HEADER, CLOSURE_DIGEST_HEADER, CLOSURE_MEDIA_TYPE, CONTENT_DIGEST_HEADER, FENCING_TOKEN_HEADER, GENERATION,
    VOLUME_COPY_MEDIA_TYPE,
};
use crate::{
    AbsentSession, DesiredSession, DesiredShare, FrontEvent, ObservedFront, ObservedSession, ObservedSessionAgent, ObservedSessionRoute,
    ObservedShare, ObservedShareRoute, RunState, SealedInputs, SessionRouteState, SessionSealedFor, SessionState,
    FRONT_LIFETIME_SECONDS,
};

/// Between tries of something that may be tried again, where the control plane does not say.
const RETRY_PAUSE: Duration = Duration::from_millis(50);
/// What a retry waits at most: a test is not kept for what `Retry-After` says.
const MAX_RETRY_PAUSE: Duration = Duration::from_secs(1);

/// How often a running agent looks at its script again while something is left in progress.
const SCRIPT_TICK: Duration = Duration::from_millis(100);

/// What becomes of something the agent is asked to do.
#[derive(Debug, Clone, PartialEq, Default)]
pub enum Scripted {
    #[default]
    Succeeds,
    Fails(Outcome),
    /// Stays in progress until the script says otherwise.
    Waits,
}

/// What a fake agent does of what it is asked.
#[derive(Debug, Clone)]
pub struct Script {
    /// Every preparation, but those named.
    pub preparations: Scripted,
    /// By the key of the closure.
    pub preparation: BTreeMap<String, Scripted>,
    /// Every deployment, but those of an environment named.
    pub deployments: Scripted,
    /// By the environment's id.
    pub deployment: BTreeMap<String, Scripted>,
    /// What every prepared application declares.
    pub contract: ApplicationContract,
    /// What every instance printed before anybody asked.
    pub output: Vec<String>,
    /// Every forward, but those of an environment named: `Succeeds` forwards, `Fails` refuses with the outcome's
    /// message, `Waits` says nothing of it.
    pub forwards: Scripted,
    /// By the environment's id.
    pub forward: BTreeMap<String, Scripted>,
    /// The address another machine's edge sees its requests come from.
    pub forwarded_from: Vec<String>,
    /// Whether a certificate a public authority issues is had; one is being issued otherwise.
    pub certificates_ready: bool,
    /// What a volume is reported to hold, in MiB, by its id, in place of what its tree holds.
    pub used_mib: BTreeMap<String, u64>,
    /// Every session's workload: `Succeeds` runs it, `Fails` reports it `failed` with the outcome's message,
    /// `Waits` leaves it `starting`.
    pub sessions: Scripted,
    /// How the router stands for every port host of a running session.
    pub session_routes: SessionRouteState,
    /// How the router stands for a running session's origin host, and why.
    pub session_origin: (SessionRouteState, Option<String>),
    /// How the router stands for every host of a present share.
    pub share_routes: SessionRouteState,
    /// Why a running session's agent is not given to its front; none gives it, and says nothing.
    pub session_agent: Option<ObservedSessionAgent>,
}

impl Default for Script {
    fn default() -> Self {
        let object = |value: Value| value.as_object().cloned().unwrap_or_default();
        Self {
            preparations: Scripted::Succeeds,
            preparation: BTreeMap::new(),
            deployments: Scripted::Succeeds,
            deployment: BTreeMap::new(),
            contract: ApplicationContract {
                application: ContractApplication { name: "Shop".into(), version: None, description: None },
                entry: "app/telo.yaml".into(),
                inputs: object(json!({ "variables": [], "secrets": [], "ports": [] })),
                needs: object(json!({ "needs": [], "applications": [] })),
            },
            output: vec!["started".into()],
            forwards: Scripted::Succeeds,
            forward: BTreeMap::new(),
            used_mib: BTreeMap::new(),
            forwarded_from: vec!["192.0.2.80".into()],
            certificates_ready: true,
            sessions: Scripted::Succeeds,
            session_routes: SessionRouteState::Programmed,
            session_origin: (SessionRouteState::Programmed, None),
            share_routes: SessionRouteState::Programmed,
            session_agent: None,
        }
    }
}

/// What a fake agent says of itself.
#[derive(Debug, Clone)]
pub struct FakeAgentOptions {
    pub version: String,
    pub features: Vec<String>,
    pub facts: Facts,
    pub previous_agent_id: Option<String>,
}

impl Default for FakeAgentOptions {
    /// A Docker machine of 8 GiB, on linux/amd64.
    fn default() -> Self {
        let facts = Facts {
            driver: DriverFacts {
                name: "docker".into(),
                label: "Docker".into(),
                settings_schema: None,
                requirements: Vec::new(),
            },
            engine: None,
            machine: MachineFacts { name: "fake".into(), system: "Linux".into(), kernel: "6.1.0".into() },
            platform: Some(Platform { os: "linux".into(), arch: "amd64".into(), libc: Some("gnu".into()) }),
            capacity: Capacity {
                cpu_millicores: 4000,
                memory_mib: 8192,
                instances: None,
                instance: InstanceCapacity { cpu_millicores: 4000, memory_mib: 8192 },
            },
            allocated: Allocated { cpu_millicores: 0, memory_mib: 0, instances: 0 },
            disk: None,
            limits: None,
            routing_addresses: Some(vec!["203.0.113.7".into()]),
            edge: Some(EdgeEndpoint {
                url: "https://203.0.113.7".into(),
                ca: Some("-----BEGIN CERTIFICATE-----\nAA==\n-----END CERTIFICATE-----\n".into()),
            }),
            ca_sha256: None,
            storage_offerings: Vec::new(),
            capabilities: BTreeMap::new(),
            certificate_hosts: Vec::new(),
            refused_hosts: Vec::new(),
            details: Map::new(),
            isolated: None,
            sessions: None,
            edge_intermediate_csr: None,
            public_listener: None,
        };
        Self { version: "0.1.0".into(), features: Vec::new(), facts, previous_agent_id: None }
    }
}

#[derive(Debug)]
pub enum FakeAgentError {
    Token(TokenError),
    Transport(TransportError),
    /// Answered with a problem, and how long it asks to be waited for.
    Refused {
        problem: Box<ProblemDocument>,
        retry_after: Option<Duration>,
    },
    /// Answered with a status that is neither the request's nor a problem's.
    Unexpected(StatusCode),
    Shape(ShapeError),
    Sealing(SealingError),
    Archive(TransferError),
    /// A request that cannot be written.
    Request(String),
}

impl fmt::Display for FakeAgentError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Token(error) => error.fmt(f),
            Self::Transport(error) => error.fmt(f),
            Self::Refused { problem, .. } => {
                let problem = &problem.problem;
                write!(
                    f,
                    "{} {}: {}",
                    problem.status,
                    problem.code,
                    problem.detail.as_deref().unwrap_or(&problem.title)
                )
            }
            Self::Unexpected(status) => write!(f, "answered with {status}"),
            Self::Shape(error) => error.fmt(f),
            Self::Sealing(error) => error.fmt(f),
            Self::Archive(error) => error.fmt(f),
            Self::Request(why) => f.write_str(why),
        }
    }
}

impl std::error::Error for FakeAgentError {}

impl FakeAgentError {
    /// The code of the problem it was answered, or `None`.
    pub fn code(&self) -> Option<&str> {
        match self {
            Self::Refused { problem, .. } => Some(&problem.problem.code),
            _ => None,
        }
    }

    /// Whether the request may be sent again, and after how long.
    fn again(&self) -> Option<Duration> {
        match self {
            Self::Transport(_) => Some(RETRY_PAUSE),
            Self::Refused { problem, retry_after } => {
                let status = u16::try_from(problem.problem.status).unwrap_or(0);
                is_retryable(status).then(|| retry_after.unwrap_or(RETRY_PAUSE).min(MAX_RETRY_PAUSE))
            }
            Self::Unexpected(status) => is_retryable(status.as_u16()).then_some(RETRY_PAUSE),
            _ => None,
        }
    }
}

macro_rules! caused {
    ($($cause:ty => $variant:ident),*) => {$(
        impl From<$cause> for FakeAgentError {
            fn from(cause: $cause) -> Self {
                Self::$variant(cause)
            }
        }
    )*};
}
caused!(TokenError => Token, TransportError => Transport, ShapeError => Shape, SealingError => Sealing, TransferError => Archive);

impl From<MissingParameter> for FakeAgentError {
    fn from(cause: MissingParameter) -> Self {
        Self::Request(cause.to_string())
    }
}

type Done<T> = Result<T, FakeAgentError>;

/// An item of a report.
enum Reported {
    Environment(Box<ObservedEnvironment>),
    Volume(ObservedVolume),
    Preparation(Box<ObservedPreparation>),
    Check(ObservedCheck),
    Forward(ObservedForward),
    Session(Box<ObservedSession>),
    Share(ObservedShare),
}

/// One session as the ledger holds it, with its front: a new front (another `instance`, its events from 1)
/// whenever it is made again after a suspension.
struct HeldSession {
    item: DesiredSession,
    instance: String,
    seq: u64,
    /// Events not carried by an answered report yet.
    events: Vec<FrontEvent>,
    /// Each app's last run as the front took it, by the app.
    runs: BTreeMap<String, (String, RunState)>,
}

/// One environment as the ledger holds it.
struct Held {
    item: DesiredEnvironment,
    /// What it was called while it was present.
    names: Option<EnvironmentNames>,
    relation: Relation,
    deployment: Option<ObservedDeployment>,
    serving: Option<Serving>,
    /// The deployment whose instance has started and is not ready yet, and since when.
    starting: Option<(String, String)>,
    /// The deployment its user closed: reported `finished` for as long as the item names it.
    closed: Option<String>,
}

struct HeldPreparation {
    item: PresentPreparation,
    /// The generation of the absent item that ended it, once it did.
    ended: Option<u64>,
    status: PreparationStatus,
    closure: Option<StoredClosure>,
    outcome: Option<Outcome>,
}

/// What its side of a volume's copy did.
struct HeldCopy {
    id: String,
    sends: bool,
    /// The newest round sent whole, or verified.
    done_round: u64,
    sent_chunk: u64,
    applied_chunk: u64,
    refusal: Option<String>,
    /// Every path a round of it sent: one gone since is sent as removed.
    sent_paths: BTreeSet<Vec<u8>>,
}

/// A closure it made itself, kept to send again where the control plane has lost it.
struct Kept {
    digest: String,
    bytes: Vec<u8>,
    contract: ApplicationContract,
}

struct Tail {
    item: PresentLogTail,
    sequence: u64,
    /// Not sent yet.
    entries: Vec<LogEntry>,
}

pub struct FakeAgent {
    client: HttpClient,
    address: String,
    software: AgentSoftware,
    pub facts: Facts,
    script: Arc<Mutex<Script>>,
    enrolled: EnrollResponse,
    keys: SealingKeyPair,
    run: String,
    sequence: u64,
    /// What the desired state names now: the head of the last answer, and every item listed.
    desired: Option<Desired>,
    /// What the next poll asks after, and the cursor of the last answer that was complete.
    cursor: Option<String>,
    complete: Option<String>,
    /// What a listing in progress has named so far.
    listing: Option<BTreeSet<(String, String)>>,
    /// Of each item, what the last report the control plane answered said of it, but for `held`.
    reported: BTreeMap<(&'static str, String), u64>,
    /// Where the pass under way began, and where the last that was done did.
    pass_since: Option<u64>,
    complete_since: Option<u64>,
    environments: BTreeMap<String, Held>,
    volumes: BTreeMap<String, (DesiredVolume, Relation)>,
    /// Each volume's files, by its id.
    trees: Arc<Mutex<BTreeMap<String, FakeTree>>>,
    copies: BTreeMap<String, HeldCopy>,
    /// By the environment's id; an absent one is remembered and never told.
    forwards: BTreeMap<String, (DesiredForward, Relation)>,
    preparations: BTreeMap<String, HeldPreparation>,
    tails: BTreeMap<String, Tail>,
    checks: BTreeMap<String, ObservedCheck>,
    /// By key.
    closures: BTreeMap<String, Kept>,
    /// The generation of the environment item each missing closure was sent for, by key.
    sent_missing: BTreeMap<String, u64>,
    /// By the session's id.
    sessions: BTreeMap<String, HeldSession>,
    /// By the share's id; an absent one is remembered and never told.
    shares: BTreeMap<String, DesiredShare>,
    /// The teardown the desired state asked for, once it read one: it applies nothing more of it.
    teardown: Option<Teardown>,
    /// Its identity forgotten after the teardown's report was answered, or refused as no agent's.
    gone: bool,
    /// The digest of each source it built, in the order it built them.
    built: Arc<Mutex<Vec<String>>>,
}

impl FakeAgent {
    /// Enrolls with an enrollment token, whose address is the control plane's. `client` is how it is
    /// reached: over TCP, or the Unix socket it listens on.
    pub async fn enroll(client: HttpClient, token: &str, options: FakeAgentOptions) -> Done<Self> {
        let content = decode_token(token)?;
        if content.kind != TokenKind::Enrollment {
            return Err(FakeAgentError::Request("the token enrolls nothing".into()));
        }
        let keys = SealingKeyPair::generate()?;
        let FakeAgentOptions { version, features, facts, previous_agent_id } = options;
        let software = AgentSoftware { version, generation: GENERATION, features };
        let request = EnrollRequest {
            agent: software.clone(),
            sealing_key: keys.sealing_key(),
            facts: facts.clone(),
            previous_agent_id,
        };
        let url = agent_url(&content.address, AgentRequestId::Enroll, &[], &[])?;
        let request = written(http::Request::post(url).header(AUTHORIZATION, format!("Bearer {token}")), &request)?;
        let body = answered(client.send(request, Deadlines::default()).await?, ANSWER_BYTES).await?.1;
        let enrolled = read_enroll_response(&body)?;
        Ok(Self {
            client,
            address: content.address,
            software,
            facts,
            script: Arc::default(),
            enrolled,
            keys,
            run: random()?,
            sequence: 0,
            desired: None,
            cursor: None,
            complete: None,
            listing: None,
            reported: BTreeMap::new(),
            pass_since: Some(1),
            complete_since: None,
            environments: BTreeMap::new(),
            volumes: BTreeMap::new(),
            trees: Arc::default(),
            copies: BTreeMap::new(),
            forwards: BTreeMap::new(),
            preparations: BTreeMap::new(),
            tails: BTreeMap::new(),
            checks: BTreeMap::new(),
            closures: BTreeMap::new(),
            sent_missing: BTreeMap::new(),
            sessions: BTreeMap::new(),
            shares: BTreeMap::new(),
            teardown: None,
            gone: false,
            built: Arc::default(),
        })
    }

    /// The digest of each source it built, in the order it built them, for a test to read while it runs.
    pub fn built(&self) -> Arc<Mutex<Vec<String>>> {
        Arc::clone(&self.built)
    }

    /// Its script, for a test to change while it runs. It is read at every step.
    pub fn script(&self) -> Arc<Mutex<Script>> {
        Arc::clone(&self.script)
    }

    fn scripted(&self) -> MutexGuard<'_, Script> {
        self.script.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn agent_id(&self) -> &str {
        &self.enrolled.agent_id
    }

    pub fn target_id(&self) -> &str {
        &self.enrolled.target.id
    }

    /// Of every request it makes, the registry read API and the source mirror included.
    pub fn authorization(&self) -> String {
        agent_authorization(&self.enrolled.agent_id, &self.enrolled.secret)
    }

    /// What the desired state names, as far as it was read: the head of the last answer and every item listed,
    /// its `cursor` the one asked after next.
    pub fn desired(&self) -> Option<&Desired> {
        self.desired.as_ref()
    }

    /// The teardown it was asked for, once it read one.
    pub fn teardown(&self) -> Option<&Teardown> {
        self.teardown.as_ref()
    }

    /// Whether it tore down and forgot who it is: its report of the teardown was answered, or refused as no
    /// agent's. It asks nothing more.
    pub fn gone(&self) -> bool {
        self.gone
    }

    /// What its next poll asks after: `None` before its first answer and after `restarted`.
    pub fn cursor(&self) -> Option<&str> {
        self.cursor.as_deref()
    }

    /// As after a restart: a new run, with the ledger kept. It lists what is wanted from the start, and carries
    /// everything it holds again.
    pub fn restarted(&mut self) -> Done<()> {
        self.run = random()?;
        self.sequence = 0;
        self.cursor = None;
        self.listing = None;
        self.begin_pass();
        Ok(())
    }

    fn begin_pass(&mut self) {
        self.reported.clear();
        self.pass_since = Some(self.sequence + 1);
    }

    /// What the deployment of an environment was sealed, opened; `None` where it has no sealed inputs.
    pub fn opened_inputs(&self, environment_id: &str) -> Done<Option<Inputs>> {
        let deployment =
            self.environments.get(environment_id).and_then(|held| present(&held.item)?.deployment.as_ref());
        let Some((deployment, sealed)) = deployment.and_then(|one| Some((one, one.inputs.as_ref()?))) else {
            return Ok(None);
        };
        let sealed_for = SealedFor { target_id: self.target_id(), environment_id, deployment_id: &deployment.id };
        Ok(Some(self.keys.open_inputs(&sealed_for, sealed)?))
    }

    /// An event of a session's front, as the front protocol defines it (`app`, `run`, `ports`, `openUrl`), carried
    /// by the next report.
    pub fn session_event(&mut self, session_id: &str, event: Value) -> Done<()> {
        let held = self.sessions.get_mut(session_id).ok_or_else(|| FakeAgentError::Request("no such session".into()))?;
        let event = event.as_object().cloned().ok_or_else(|| FakeAgentError::Request("an event is an object".into()))?;
        held.seq += 1;
        held.events.push(FrontEvent { seq: held.seq, event });
        Ok(())
    }

    /// The session's item as the ledger holds it.
    pub fn session(&self, session_id: &str) -> Option<&DesiredSession> {
        self.sessions.get(session_id).map(|held| &held.item)
    }

    /// The share's item as the ledger holds it.
    pub fn share(&self, share_id: &str) -> Option<&DesiredShare> {
        self.shares.get(share_id)
    }

    /// A session's values sealed to this agent: a run's environment, or the session agent's secrets and token.
    pub fn opened_session_inputs(&self, sealed_for: &SessionSealedFor<'_>, envelope: &SealedInputs) -> Done<Inputs> {
        Ok(self.keys.open_session_inputs(sealed_for, envelope)?)
    }

    /// Reads the desired state, held until it changes, then each further answer it is told to ask for at once;
    /// whether anything was read.
    pub async fn poll(&mut self) -> Done<bool> {
        let mut read = false;
        loop {
            if self.gone || self.teardown.is_some() {
                return Ok(read);
            }
            let after: Vec<_> = self.cursor.iter().map(|cursor| ("after", cursor.as_str())).collect();
            let request = self.request("GET", AgentRequestId::Desired, &[], &after)?;
            let (status, body) = answered(self.send(request, Body::empty()).await?, DESIRED_BYTES).await?;
            if status == StatusCode::NO_CONTENT {
                return Ok(read);
            }
            let answer = read_desired(&body)?;
            let more = answer.more;
            self.take(answer);
            read = true;
            if !more {
                return Ok(true);
            }
        }
    }

    /// Takes everything one step further: preparations to their end, a deployment from applied to
    /// progressing to where its script says, output to who asked for it. Then it reports.
    pub async fn step(&mut self) -> Done<ObservedResponse> {
        if self.teardown.is_some() {
            return self.report().await;
        }
        self.prepare().await?;
        self.send_missing().await?;
        self.copy_volumes().await?;
        self.advance();
        self.send_output().await?;
        self.report().await
    }

    /// Its volumes' files, by volume id, for a test to write and read while it runs.
    pub fn trees(&self) -> Arc<Mutex<BTreeMap<String, FakeTree>>> {
        Arc::clone(&self.trees)
    }

    fn files(&self) -> MutexGuard<'_, BTreeMap<String, FakeTree>> {
        self.trees.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Whether a step would go further than the script let the last one.
    fn in_progress(&self) -> bool {
        let deploying = |held: &Held| {
            let deployment = present(&held.item).and_then(|environment| environment.deployment.as_ref());
            deployment.is_some() && held.deployment.as_ref().is_none_or(|one| one.finished_at.is_none())
        };
        self.pass_since.is_some()
            || self.teardown.is_some()
            || self.environments.values().any(deploying)
            || self.preparations.values().any(|held| held.status == PreparationStatus::Running && held.ended.is_none())
    }

    /// Polls, steps and reports until `stopped`, trying again what may be.
    pub async fn run(&mut self, stopped: impl Future<Output = ()>) -> Done<()> {
        let mut stopped = pin!(stopped);
        loop {
            if self.gone {
                return Ok(());
            }
            let cycle = async {
                match self.in_progress() {
                    true => drop(timeout(SCRIPT_TICK, self.poll()).await.unwrap_or(Ok(false))?),
                    false => drop(self.poll().await?),
                }
                self.step().await.map(drop)
            };
            let done = tokio::select! {
                () = stopped.as_mut() => return Ok(()),
                done = cycle => done,
            };
            if let Err(error) = done {
                let Some(pause) = FakeAgentError::again(&error) else {
                    return Err(error);
                };
                sleep(pause).await;
            }
        }
    }

    /// As if what runs an environment were removed on the machine by hand: the ledger forgets it, and only a pass
    /// tells the control plane so.
    pub fn remove(&mut self, environment_id: &str) {
        self.environments.remove(environment_id);
    }

    /// As if the user closed the app of the environment's serving deployment: the next report says `finished`, for as
    /// long as the item names that deployment.
    pub fn close(&mut self, environment_id: &str) -> Done<()> {
        let held = self.environments.get_mut(environment_id);
        let serving = held.as_ref().and_then(|held| held.serving.as_ref()).map(|serving| serving.deployment_id.clone());
        match (held, serving) {
            (Some(held), Some(serving)) => {
                held.closed = Some(serving);
                Ok(())
            }
            _ => Err(FakeAgentError::Request(format!("{environment_id} serves nothing to close"))),
        }
    }

    /// An instance of the environment prints a line, sent with the next step.
    pub fn print(&mut self, environment_id: &str, text: &str) -> Done<()> {
        let entry = self.line(environment_id, text)?;
        for tail in self.tails.values_mut().filter(|tail| tail.item.environment_id == environment_id) {
            tail.entries.push(entry.clone());
        }
        Ok(())
    }

    /// The bytes of an archive a preparation of its own names, from `offset` on.
    pub async fn get_archive(&self, digest: &str, offset: u64) -> Done<Vec<u8>> {
        let bound = APPLICATION_BOUNDS.max_compressed_bytes;
        self.get_bytes(AgentRequestId::GetArchive, ("digest", digest), offset, bound).await
    }

    /// The bytes of a closure its desired state names, from `offset` on.
    pub async fn get_closure(&self, key: &str, offset: u64) -> Done<Vec<u8>> {
        self.get_bytes(AgentRequestId::GetClosure, ("key", key), offset, CLOSURE_BYTES).await
    }

    /// A closure of `files`, its listing digest and its bytes.
    pub fn pack(files: &[(&str, &[u8])]) -> Done<(String, Vec<u8>)> {
        let inputs = files.iter().map(|(path, content)| {
            ArchiveInput::File(ArchiveFile { path: (*path).to_owned(), executable: false, size: content.len() as u64 })
        });
        let options = PackOptions { files: inputs.collect(), links: true, ..PackOptions::default() };
        let content: BTreeMap<_, _> = files.iter().copied().collect();
        let mut packed = Vec::new();
        let open = |file: &ArchiveFile| Ok(content.get(file.path.as_str()).copied().unwrap_or_default());
        let result = pack_archive::<Sha2Sha256, _>(options, open, &mut packed)?;
        Ok((result.digest, packed))
    }

    /// Stores a closure under a key, as the agent the work was given to with `fencing_token`.
    pub async fn put_closure(
        &self,
        key: &str,
        fencing_token: u64,
        digest: &str,
        bytes: Vec<u8>,
    ) -> Done<ClosureStored> {
        self.stored(key, Some(fencing_token), digest, bytes).await
    }

    /// Stores a closure one of its deployments or retained versions names and the control plane lacks.
    pub async fn put_missing_closure(&self, key: &str, digest: &str, bytes: Vec<u8>) -> Done<ClosureStored> {
        self.stored(key, None, digest, bytes).await
    }

    /// Stores the application archive a source was built into, as the agent the build was given to with
    /// `fencing_token`.
    pub async fn put_build(&self, key: &str, fencing_token: u64, digest: &str, bytes: Vec<u8>) -> Done<BuildStored> {
        let request = self
            .request("PUT", AgentRequestId::PutBuild, &[("key", key)], &[])?
            .header(CONTENT_TYPE, APPLICATION_ARCHIVE_MEDIA_TYPE)
            .header(ARCHIVE_DIGEST_HEADER, digest)
            .header(FENCING_TOKEN_HEADER, fencing_token);
        let body = answered(self.send(request, Body::from(bytes)).await?, ANSWER_BYTES).await?.1;
        Ok(read_build_stored(&body)?)
    }

    async fn stored(&self, key: &str, fencing_token: Option<u64>, digest: &str, bytes: Vec<u8>) -> Done<ClosureStored> {
        let mut request = self
            .request("PUT", AgentRequestId::PutClosure, &[("key", key)], &[])?
            .header(CONTENT_TYPE, CLOSURE_MEDIA_TYPE)
            .header(CLOSURE_DIGEST_HEADER, digest);
        if let Some(token) = fencing_token {
            request = request.header(FENCING_TOKEN_HEADER, token);
        }
        let body = answered(self.send(request, Body::from(bytes)).await?, ANSWER_BYTES).await?.1;
        Ok(read_closure_stored(&body)?)
    }

    /// What changed since the last report the control plane answered, at most `OBSERVED_ITEMS`, the pass under
    /// way going on; another pass begins where the answer asks for one and none is under way.
    pub async fn report(&mut self) -> Done<ObservedResponse> {
        self.sequence += 1;
        if let Some(teardown) = &self.teardown {
            // Told once; then it forgets who it is, whether the answer came or the control plane let it go.
            let observed = Observed { teardown: Some(teardown.clone()), ..self.report_of(Vec::new())? };
            let request = self.request("POST", AgentRequestId::Observed, &[], &[])?;
            let answered = self.post(request, &observed).await;
            if answered.is_ok() || answered.as_ref().is_err_and(|error| error.code() == Some("unauthorized")) {
                self.gone = true;
            }
            return Ok(read_observed_response(&answered?)?);
        }
        let (observed, carried) = self.delta()?;
        let request = self.request("POST", AgentRequestId::Observed, &[], &[])?;
        let answer = read_observed_response(&self.post(request, &observed).await?)?;
        self.reported.extend(carried);
        for session in observed.sessions.iter().flatten() {
            let (Some(last), Some(held)) = (session.events.last(), self.sessions.get_mut(&session.session_id)) else {
                continue;
            };
            held.events.retain(|event| event.seq > last.seq);
        }
        if self.pass_since.is_some() && observed.complete_since == self.pass_since {
            (self.complete_since, self.pass_since) = (self.pass_since, None);
        }
        if answer.resend_all && self.pass_since.is_none() {
            self.begin_pass();
        }
        Ok(answer)
    }

    /// Whether a report would carry anything, or a pass is under way.
    pub fn has_changes(&self) -> Done<bool> {
        Ok(self.pass_since.is_some() || !self.delta()?.1.is_empty())
    }

    /// What a full pass says: every item it holds.
    pub fn observed(&self) -> Done<Observed> {
        let mut observed = self.report_of(self.items()?.into_iter().map(|(_, _, item)| item).collect())?;
        observed.complete_since = self.complete_since;
        Ok(observed)
    }

    /// The next report: the items that differ from what the last answered report said, and what it carries of
    /// each.
    fn delta(&self) -> Done<(Observed, Vec<((&'static str, String), u64)>)> {
        let changed: Vec<_> =
            self.items()?.into_iter().filter(|(key, hash, _)| self.reported.get(key) != Some(hash)).collect();
        let whole = changed.len() <= OBSERVED_ITEMS;
        let changed: Vec<_> = changed.into_iter().take(OBSERVED_ITEMS).collect();
        let carried = changed.iter().map(|(key, hash, _)| (key.clone(), *hash)).collect();
        let mut observed = self.report_of(changed.into_iter().map(|(_, _, item)| item).collect())?;
        observed.complete_since = match self.pass_since {
            Some(since) if whole => Some(since),
            _ => self.complete_since,
        };
        Ok((observed, carried))
    }

    fn report_of(&self, items: Vec<Reported>) -> Done<Observed> {
        let contract = self.scripted().contract.clone();
        let mut observed = Observed {
            run: self.run.clone(),
            sequence: self.sequence.max(1),
            at: now(),
            revision: self.complete.clone(),
            complete_since: None,
            agent: self.software.clone(),
            facts: self.facts.clone(),
            update: None,
            teardown: None,
            environments: Vec::new(),
            volumes: Vec::new(),
            preparations: Vec::new(),
            checks: Vec::new(),
            forwards: Vec::new(),
            sessions: None,
            shares: None,
        };
        for item in items {
            match item {
                Reported::Environment(mut environment) => {
                    if environment.relation != Relation::Current {
                        let held =
                            self.environments.get(&environment.environment_id).and_then(|held| present(&held.item));
                        environment.held =
                            held.map(|item| self.held_environment(item, &contract)).transpose()?.flatten();
                    }
                    observed.environments.push(*environment);
                }
                Reported::Volume(volume) => observed.volumes.push(volume),
                Reported::Preparation(preparation) => observed.preparations.push(*preparation),
                Reported::Check(check) => observed.checks.push(check),
                Reported::Forward(forward) => observed.forwards.push(forward),
                Reported::Session(session) => observed.sessions.get_or_insert_with(Vec::new).push(*session),
                Reported::Share(share) => observed.shares.get_or_insert_with(Vec::new).push(share),
            }
        }
        Ok(observed)
    }

    /// Every item it holds as a report says it, but for what it holds of an environment to adopt, by kind and
    /// id, with a fingerprint of what it says.
    fn items(&self) -> Done<Vec<((&'static str, String), u64, Reported)>> {
        let contract = self.scripted().contract.clone();
        let mut items = Vec::new();
        let mut add = |kind: &'static str, id: &str, item: Reported| -> Done<()> {
            let json = match &item {
                Reported::Environment(environment) => serde_json::to_vec(environment),
                Reported::Volume(volume) => serde_json::to_vec(volume),
                Reported::Preparation(preparation) => serde_json::to_vec(preparation),
                Reported::Check(check) => serde_json::to_vec(check),
                Reported::Forward(forward) => serde_json::to_vec(forward),
                Reported::Session(session) => serde_json::to_vec(session),
                Reported::Share(share) => serde_json::to_vec(share),
            };
            let json = json.map_err(|error| FakeAgentError::Request(error.to_string()))?;
            let mut hasher = DefaultHasher::new();
            json.hash(&mut hasher);
            items.push(((kind, id.to_owned()), hasher.finish(), item));
            Ok(())
        };
        for (id, held) in &self.environments {
            if let Some(observed) = held.observed(self.scripted().certificates_ready) {
                add("environment", id, Reported::Environment(Box::new(observed)))?;
            }
        }
        for (id, volume) in &self.volumes {
            let mut observed = observed_volume(volume);
            if let (Some(copy), DesiredVolume::Present(item)) = (self.copies.get(id), &volume.0) {
                if let Some(asked) = item.copy.as_ref().filter(|asked| asked.id == copy.id) {
                    let sends = asked.role == CopyRole::Send;
                    observed.copy = Some(ObservedCopy {
                        id: copy.id.clone(),
                        round: asked.round,
                        sent_chunk: sends.then_some(copy.sent_chunk),
                        applied_chunk: (!sends).then_some(copy.applied_chunk),
                        complete: copy.sends == sends && copy.done_round >= asked.round,
                    });
                    if let Some(why) = &copy.refusal {
                        let message = "The volume's copy cannot be taken here.";
                        observed.outcome = Some(Outcome {
                            code: telorun_deploy_protocol::OutcomeCode::StorageUnavailable.as_str().to_owned(),
                            message: message.to_owned(),
                            detail: Some(why.clone()),
                        });
                    }
                }
            }
            if observed.state != VolumeState::Absent {
                let bytes = self.files().get(id).map_or(0, FakeTree::bytes);
                let scripted = self.scripted().used_mib.get(id).copied();
                observed.used_mib = Some(scripted.unwrap_or(bytes.div_ceil(1024 * 1024)));
            }
            add("volume", id, Reported::Volume(observed))?;
        }
        for (id, held) in &self.preparations {
            add("preparation", id, Reported::Preparation(Box::new(held.observed(&contract))))?;
        }
        for (id, check) in &self.checks {
            add("check", id, Reported::Check(check.clone()))?;
        }
        for (id, held) in &self.forwards {
            if let Some(forward) = self.observed_forward(held) {
                add("forward", id, Reported::Forward(forward))?;
            }
        }
        let (scripted, routes, origin, share_routes, agent) = {
            let script = self.scripted();
            let origin = script.session_origin.clone();
            (script.sessions.clone(), script.session_routes.clone(), origin, script.share_routes.clone(), script.session_agent.clone())
        };
        for (id, held) in &self.sessions {
            let observed = observed_session(held, &scripted, &routes, &origin, agent.as_ref());
            add("session", id, Reported::Session(Box::new(observed)))?;
        }
        for (id, item) in &self.shares {
            let DesiredShare::Present(share) = item else { continue };
            let routes = share.hosts.iter().map(|host| ObservedShareRoute {
                host: host.clone(),
                state: share_routes.clone(),
                reason: (share_routes != SessionRouteState::Programmed).then(|| "The router has not applied it.".to_owned()),
            });
            let observed = ObservedShare { share_id: id.clone(), generation: share.generation, routes: routes.collect() };
            add("share", id, Reported::Share(observed))?;
        }
        Ok(items)
    }

    /// What a report says of a forward: a present one as its script says, an absent one nothing.
    fn observed_forward(&self, (item, relation): &(DesiredForward, Relation)) -> Option<ObservedForward> {
        let DesiredForward::Present(forward) = item else { return None };
        let script = self.scripted();
        let scripted = script.forward.get(&forward.environment_id).unwrap_or(&script.forwards);
        let (state, message) = match scripted {
            Scripted::Succeeds => (ForwardState::Forwarding, None),
            Scripted::Fails(outcome) => (ForwardState::Refused, Some(outcome.message.clone())),
            Scripted::Waits => return None,
        };
        let from = if state == ForwardState::Forwarding { script.forwarded_from.clone() } else { Vec::new() };
        Some(ObservedForward {
            environment_id: forward.environment_id.clone(),
            generation: forward.generation,
            relation: relation.clone(),
            state,
            from,
            message,
        })
    }

    /// What the ledger holds of an environment, its inputs sealed again to the control plane. Before it
    /// knows the control plane's key it holds nothing to tell.
    fn held_environment(
        &self,
        environment: &PresentEnvironment,
        scripted: &ApplicationContract,
    ) -> Done<Option<HeldEnvironment>> {
        let Some(key) = self.desired.as_ref().map(|desired| &desired.control_plane_sealing_key) else {
            return Ok(None);
        };
        let deployment = match &environment.deployment {
            None => None,
            Some(deployment) => {
                let inputs = match &deployment.inputs {
                    Some(sealed) => {
                        let sealed_for = SealedFor {
                            target_id: self.target_id(),
                            environment_id: &environment.environment_id,
                            deployment_id: &deployment.id,
                        };
                        self.keys.open_inputs(&sealed_for, sealed)?
                    }
                    None => Inputs { values: BTreeMap::new() },
                };
                let held_for = HeldFor {
                    target_id: self.target_id(),
                    environment_id: &environment.environment_id,
                    deployment_id: &deployment.id,
                };
                let sealed = seal_held_inputs(key, &held_for, &inputs)?;
                // A closure it did not make itself declares what its script says.
                let contract = match self.closures.get(&deployment.closure.key) {
                    Some(kept) => kept.contract.clone(),
                    None => ApplicationContract { entry: deployment.entry.clone(), ..scripted.clone() },
                };
                Some(HeldDeployment::new(deployment.clone(), sealed, contract))
            }
        };
        let mounts = environment.deployment.iter().flat_map(|deployment| &deployment.mounts);
        Ok(Some(HeldEnvironment {
            deployment,
            replicas: environment.replicas,
            suspended: environment.suspended,
            volume_ids: mounts.map(|mount| mount.volume_id.clone()).collect(),
        }))
    }

    // ---- the ledger

    /// Takes one answer: applies what it holds of a higher generation than the ledger's, volumes first, unlists
    /// what it removes, and once a listing is complete, what that did not name.
    fn take(&mut self, answer: Desired) {
        if let Some(teardown) = answer.teardown {
            self.tear_down(teardown);
            return;
        }
        let mut snapshot = self.desired.take().unwrap_or_else(|| Desired { removed: Vec::new(), ..answer.clone() });
        if answer.listing.is_some() && self.listing.is_none() {
            self.listing = Some(BTreeSet::new());
        }
        let mut named = |kind: &str, id: &str| {
            if let Some(listing) = &mut self.listing {
                listing.insert((kind.to_owned(), id.to_owned()));
            }
        };
        for item in &answer.volumes {
            named("volume", volume_id(item).0);
        }
        for item in &answer.deployments {
            named("environment", identity(item).0);
        }
        for item in &answer.preparations {
            named("preparation", preparation_id(item));
        }
        for item in &answer.log_tails {
            named("logTail", tail_id(item));
        }
        for item in &answer.checks {
            named("check", &item.id);
        }
        for item in &answer.forwards {
            named("forward", forward_id(item).0);
        }
        for item in answer.sessions.iter().flatten() {
            named("session", item.id());
        }
        for item in answer.shares.iter().flatten() {
            named("share", item.id());
        }
        for item in &answer.volumes {
            self.take_volume(item);
            listed(&mut snapshot.volumes, item.clone(), |one| volume_id(one).0);
        }
        // Before environments: a forward's route outranks an environment's.
        for item in &answer.forwards {
            self.take_forward(item);
            listed(&mut snapshot.forwards, item.clone(), |one| forward_id(one).0);
        }
        for item in &answer.deployments {
            self.take_environment(item);
            listed(&mut snapshot.deployments, item.clone(), |one| identity(one).0);
        }
        for item in &answer.preparations {
            self.take_preparation(item);
            listed(&mut snapshot.preparations, item.clone(), preparation_id);
        }
        for item in &answer.log_tails {
            if let LogTail::Present(item) = item {
                self.open_tail(item);
            } else {
                self.tails.remove(tail_id(item));
            }
            listed(&mut snapshot.log_tails, item.clone(), tail_id);
        }
        for check in &answer.checks {
            self.take_check(check);
            listed(&mut snapshot.checks, check.clone(), |one| &one.id);
        }
        for item in answer.sessions.iter().flatten() {
            self.take_session(item);
            listed(snapshot.sessions.get_or_insert_with(Vec::new), item.clone(), DesiredSession::id);
        }
        for item in answer.shares.iter().flatten() {
            if self.shares.get(item.id()).is_none_or(|held| held.generation() < item.generation()) {
                self.shares.insert(item.id().to_owned(), item.clone());
            }
            listed(snapshot.shares.get_or_insert_with(Vec::new), item.clone(), DesiredShare::id);
        }
        for removed in &answer.removed {
            self.unlist(&mut snapshot, removed.kind.as_str(), &removed.id);
        }
        if answer.listing.as_ref().is_some_and(|listing| listing.complete) {
            let named = self.listing.take().unwrap_or_default();
            let mut unnamed = Vec::new();
            let kinds = [
                ("environment", snapshot.deployments.iter().map(|one| identity(one).0).collect::<Vec<_>>()),
                ("volume", snapshot.volumes.iter().map(|one| volume_id(one).0).collect()),
                ("preparation", snapshot.preparations.iter().map(preparation_id).collect()),
                ("logTail", snapshot.log_tails.iter().map(tail_id).collect()),
                ("check", snapshot.checks.iter().map(|one| one.id.as_str()).collect()),
                ("forward", snapshot.forwards.iter().map(|one| forward_id(one).0).collect()),
                ("session", snapshot.sessions.iter().flatten().map(DesiredSession::id).collect()),
                ("share", snapshot.shares.iter().flatten().map(DesiredShare::id).collect()),
            ];
            for (kind, ids) in kinds {
                unnamed.extend(
                    ids.into_iter()
                        .filter(|id| !named.contains(&(kind.to_owned(), (*id).to_owned())))
                        .map(|id| (kind, id.to_owned())),
                );
            }
            let held: Vec<_> = self
                .environments
                .keys()
                .filter(|id| !named.contains(&("environment".to_owned(), (*id).clone())))
                .cloned()
                .collect();
            unnamed.extend(held.into_iter().map(|id| ("environment", id)));
            let held: Vec<_> = self
                .volumes
                .keys()
                .filter(|id| !named.contains(&("volume".to_owned(), (*id).clone())))
                .cloned()
                .collect();
            unnamed.extend(held.into_iter().map(|id| ("volume", id)));
            let held: Vec<_> = self
                .forwards
                .keys()
                .filter(|id| !named.contains(&("forward".to_owned(), (*id).clone())))
                .cloned()
                .collect();
            unnamed.extend(held.into_iter().map(|id| ("forward", id)));
            let held: Vec<_> = self
                .sessions
                .keys()
                .filter(|id| !named.contains(&("session".to_owned(), (*id).clone())))
                .cloned()
                .collect();
            unnamed.extend(held.into_iter().map(|id| ("session", id)));
            let held: Vec<_> = self
                .shares
                .keys()
                .filter(|id| !named.contains(&("share".to_owned(), (*id).clone())))
                .cloned()
                .collect();
            unnamed.extend(held.into_iter().map(|id| ("share", id)));
            for (kind, id) in unnamed {
                self.unlist(&mut snapshot, kind, &id);
            }
        }
        let Desired {
            protocol,
            generation,
            cursor,
            more,
            listing,
            features,
            control_plane_ca,
            control_plane_sealing_key,
            release,
            settings,
            teardown,
            session_base_domain,
            edge_intermediate,
            edge_host,
            control_plane_hosts,
            ..
        } = answer;
        self.cursor = Some(cursor.clone());
        if !more {
            self.complete = Some(cursor.clone());
        }
        self.desired = Some(Desired {
            protocol,
            generation,
            cursor,
            more,
            listing,
            features,
            control_plane_ca,
            control_plane_sealing_key,
            release,
            settings,
            teardown,
            session_base_domain,
            edge_intermediate,
            edge_host,
            control_plane_hosts,
            ..snapshot
        });
    }

    /// Stops and removes everything, volumes only with `purge`, and keeps only that it did so to report.
    fn tear_down(&mut self, teardown: Teardown) {
        self.environments.clear();
        self.preparations.clear();
        self.tails.clear();
        self.checks.clear();
        self.forwards.clear();
        self.sessions.clear();
        self.shares.clear();
        if teardown.purge {
            self.volumes.clear();
            self.files().clear();
            self.copies.clear();
            self.closures.clear();
        }
        self.teardown = Some(teardown);
    }

    /// What the desired state does not name any more.
    fn unlist(&mut self, snapshot: &mut Desired, kind: &str, id: &str) {
        match kind {
            "environment" => {
                if let Some(held) = self.environments.get_mut(id) {
                    held.relation = Relation::Unlisted;
                }
                snapshot.deployments.retain(|one| identity(one).0 != id);
            }
            "volume" => {
                if let Some((_, relation)) = self.volumes.get_mut(id) {
                    *relation = Relation::Unlisted;
                }
                snapshot.volumes.retain(|one| volume_id(one).0 != id);
            }
            "preparation" => {
                self.preparations.remove(id);
                snapshot.preparations.retain(|one| preparation_id(one) != id);
            }
            "logTail" => {
                self.tails.remove(id);
                snapshot.log_tails.retain(|one| tail_id(one) != id);
            }
            "forward" => {
                if let Some((_, relation)) = self.forwards.get_mut(id) {
                    *relation = Relation::Unlisted;
                }
                snapshot.forwards.retain(|one| forward_id(one).0 != id);
            }
            "session" => {
                self.sessions.remove(id);
                if let Some(sessions) = &mut snapshot.sessions {
                    sessions.retain(|one| one.id() != id);
                }
            }
            "share" => {
                self.shares.remove(id);
                if let Some(shares) = &mut snapshot.shares {
                    shares.retain(|one| one.id() != id);
                }
            }
            _ => {
                self.checks.remove(id);
                snapshot.checks.retain(|one| one.id != id);
            }
        }
    }

    fn take_environment(&mut self, item: &DesiredEnvironment) {
        let id = identity(item).0;
        match self.environments.get_mut(id) {
            Some(held) => held.take(item),
            None => {
                let names = present(item).map(|environment| environment.names.clone());
                let held = Held {
                    item: item.clone(),
                    names,
                    relation: Relation::Current,
                    deployment: None,
                    serving: None,
                    starting: None,
                    closed: None,
                };
                self.environments.insert(id.to_owned(), held);
            }
        }
    }

    /// A session of a higher generation: its front reports each app `ready` as it is added, and a run's start and
    /// end as its item asks; one made again after a suspension is a new front.
    fn take_session(&mut self, item: &DesiredSession) {
        let id = item.id().to_owned();
        let held = self.sessions.entry(id).or_insert_with(|| HeldSession {
            item: DesiredSession::Absent(AbsentSession { session_id: item.id().to_owned(), generation: 0 }),
            instance: String::new(),
            seq: 0,
            events: Vec::new(),
            runs: BTreeMap::new(),
        });
        if item.generation() <= held.item.generation() {
            return;
        }
        let was_running = matches!(&held.item, DesiredSession::Present(present) if !present.suspended);
        held.item = item.clone();
        let DesiredSession::Present(present) = item else {
            held.runs.clear();
            return;
        };
        if present.suspended {
            held.runs.clear();
            return;
        }
        let push = |held: &mut HeldSession, event: Value| {
            held.seq += 1;
            let event = event.as_object().cloned().unwrap_or_default();
            held.events.push(FrontEvent { seq: held.seq, event });
        };
        if !was_running {
            held.instance = hex_instance();
            held.seq = 0;
            held.events.clear();
            held.runs.clear();
        }
        for app in &present.apps {
            if !held.runs.contains_key(&app.name) {
                push(held, serde_json::json!({ "type": "app", "app": app.name, "state": "ready" }));
                held.runs.insert(app.name.clone(), (String::new(), RunState::Stopped));
            }
            let Some(run) = &app.run else { continue };
            let last = held.runs.get(&app.name).cloned().unwrap_or((String::new(), RunState::Stopped));
            match run.state {
                RunState::Running if last != (run.run_id.clone(), RunState::Running) => {
                    let event = serde_json::json!({ "type": "app", "app": app.name, "state": "running", "runId": run.run_id });
                    push(held, event);
                    held.runs.insert(app.name.clone(), (run.run_id.clone(), RunState::Running));
                }
                RunState::Stopped if last == (run.run_id.clone(), RunState::Running) => {
                    let ended = serde_json::json!({ "runId": run.run_id, "signal": "SIGTERM" });
                    push(held, serde_json::json!({ "type": "app", "app": app.name, "state": "ready", "ended": ended }));
                    held.runs.insert(app.name.clone(), (run.run_id.clone(), RunState::Stopped));
                }
                _ => {}
            }
        }
        held.runs.retain(|name, _| present.apps.iter().any(|app| app.name == *name));
    }

    fn take_forward(&mut self, item: &DesiredForward) {
        let held =
            self.forwards.entry(forward_id(item).0.to_owned()).or_insert_with(|| (item.clone(), Relation::Current));
        let (kept, given) = (forward_id(&held.0).1, forward_id(item).1);
        held.1 = relation(kept, given, held.0 == *item);
        if given > kept {
            held.0 = item.clone();
        }
    }

    fn take_volume(&mut self, item: &DesiredVolume) {
        let held =
            self.volumes.entry(volume_id(item).0.to_owned()).or_insert_with(|| (item.clone(), Relation::Current));
        let (kept, given) = (volume_id(&held.0).1, volume_id(item).1);
        held.1 = relation(kept, given, held.0 == *item);
        if given > kept {
            held.0 = item.clone();
            let id = volume_id(item).0.to_owned();
            match item {
                // Deleted with its data.
                DesiredVolume::Absent(_) => {
                    self.files().remove(&id);
                    self.copies.remove(&id);
                }
                DesiredVolume::Present(volume) if volume.copy.is_none() => drop(self.copies.remove(&id)),
                DesiredVolume::Present(_) => {}
            }
        }
    }

    fn take_preparation(&mut self, item: &Preparation) {
        match item {
            // One that was given up is said to be, once.
            Preparation::Absent(absent) => {
                if let Some(held) = self.preparations.get_mut(&absent.id) {
                    if held.status == PreparationStatus::Running {
                        held.status = PreparationStatus::Canceled;
                    }
                    held.ended = Some(absent.generation);
                }
            }
            Preparation::Present(item) => {
                let newer = self.preparations.get(&item.id).is_none_or(|held| held.item.generation < item.generation);
                if newer {
                    let held = HeldPreparation {
                        item: item.clone(),
                        ended: None,
                        status: PreparationStatus::Running,
                        closure: None,
                        outcome: None,
                    };
                    self.preparations.insert(item.id.clone(), held);
                }
            }
        }
    }

    fn take_check(&mut self, check: &CheckRequest) {
        self.checks.entry(check.id.clone()).or_insert_with(|| ObservedCheck {
            id: check.id.clone(),
            generation: check.generation,
            finished_at: now(),
            results: vec![CheckResult {
                code: "fake_agent".into(),
                status: CheckStatus::Pass,
                message: "It runs nothing.".into(),
            }],
        });
    }

    fn open_tail(&mut self, item: &PresentLogTail) {
        if self.tails.contains_key(&item.id) {
            return;
        }
        let output = self.scripted().output.clone();
        let mut entries: Vec<_> = output.iter().filter_map(|text| self.line(&item.environment_id, text).ok()).collect();
        entries.push(match item.follow {
            true => LogEntry::Live(LogLive { at: now() }),
            false => LogEntry::End(LogEnd { code: LogEndCode::Complete, message: String::new() }),
        });
        self.tails.insert(item.id.clone(), Tail { item: item.clone(), sequence: 0, entries });
    }

    fn line(&self, environment_id: &str, text: &str) -> Done<LogEntry> {
        let held = self.environments.get(environment_id).and_then(|held| present(&held.item));
        let entry = LogEntry::Line(LogLine {
            time: now(),
            instance: "a1".into(),
            deployment_id: held.and_then(|environment| environment.deployment.as_ref()).map(|one| one.id.clone()),
            run: 0,
            stream: Some(LogStream::Stdout),
            truncated: false,
            content: LogContent::Text(LogText { text: text.to_owned() }),
        });
        Ok(match self.opened_inputs(environment_id)? {
            Some(inputs) => Redactor::new(&inputs).redact_entry(entry),
            None => entry,
        })
    }

    // ---- the work

    async fn prepare(&mut self) -> Done<()> {
        let running = |held: &&HeldPreparation| held.status == PreparationStatus::Running && held.ended.is_none();
        let work: Vec<_> = self.preparations.values().filter(running).map(|held| held.item.clone()).collect();
        for item in work {
            let scripted = {
                let script = self.scripted();
                script.preparation.get(&item.key).unwrap_or(&script.preparations).clone()
            };
            let (status, closure, outcome) = match scripted {
                Scripted::Waits => continue,
                Scripted::Fails(outcome) => (PreparationStatus::Failed, None, Some(outcome)),
                Scripted::Succeeds => (PreparationStatus::Succeeded, Some(self.prepared(&item).await?), None),
            };
            if let Some(held) = self.preparations.get_mut(&item.id) {
                (held.status, held.closure, held.outcome) = (status, closure, outcome);
            }
        }
        Ok(())
    }

    /// Reads what is prepared and stores a closure that says so; a source, the application archive it is built
    /// into.
    async fn prepared(&mut self, item: &PresentPreparation) -> Done<StoredClosure> {
        match &item.version {
            PreparedVersion::Archive(archive) => drop(self.get_archive(&archive.digest, 0).await?),
            PreparedVersion::Source(source) => return self.build(item, source).await,
            PreparedVersion::Oci(_) => {}
        }
        let contract = self.scripted().contract.clone();
        let document = json!({
            "format": 1,
            "telo": item.runtime.telo,
            "kernel": item.runtime.kernel,
            "platform": item.platform,
            "entry": item.entry,
            "application": contract.application,
            "inputs": contract.inputs,
            "needs": contract.needs,
            "warnings": [],
        });
        let document = document.to_string();
        let (digest, packed) = Self::pack(&[("closure.json", document.as_bytes())])?;
        let stored = self.put_closure(&item.key, item.fencing_token, &digest, packed.clone()).await?;
        if stored.digest == digest {
            let contract = ApplicationContract { entry: item.entry.clone(), ..contract };
            self.closures.insert(item.key.clone(), Kept { digest: digest.clone(), bytes: packed.clone(), contract });
        }
        Ok(StoredClosure {
            key: stored.key,
            digest: stored.digest,
            bytes: packed.len() as u64,
            unpacked_bytes: document.len() as u64,
            files: 1,
        })
    }

    /// Reads a source archive as a source and stores an application archive of the script's application, built
    /// from it: its manifest names the source, so another source is another archive.
    async fn build(&mut self, item: &PresentPreparation, source: &SourceVersion) -> Done<StoredClosure> {
        let bytes = self.get_archive(&source.digest, 0).await?;
        let options = SourceUnpackOptions { expected_digest: source.digest.clone(), bounds: None };
        let mut reader = ArchiveReader::<Sha2Sha256>::new_source(options);
        let mut input = bytes.as_slice();
        while reader.next_event(&mut input).map_err(TransferError::from)? != ArchiveEvent::NeedInput {}
        let read = reader.finish().map_err(TransferError::from)?;
        if read.source.as_ref().map(|index| index.entry.as_str()) != Some(item.entry.as_str()) {
            return Err(FakeAgentError::Request("the source's entry is not the preparation's".into()));
        }
        let application = self.scripted().contract.application.clone();
        let manifest =
            format!("kind: Telo.Application\nmetadata:\n  name: {}\n# {}\n", application.name, source.digest);
        let index = ArchiveIndex {
            built_by: item.runtime.telo.clone(),
            application: ArchiveApplication { name: application.name.clone(), version: application.version },
            entry: "app/telo.yaml".into(),
            modules: vec![ArchiveModule {
                path: "app/telo.yaml".into(),
                name: application.name,
                kind: ArchiveModuleKind::Application,
            }],
        };
        let file = ArchiveFile { path: "app/telo.yaml".into(), executable: false, size: manifest.len() as u64 };
        let options = PackOptions { files: vec![ArchiveInput::File(file)], index: Some(index), ..PackOptions::default() };
        let mut packed = Vec::new();
        let result = pack_archive::<Sha2Sha256, _>(options, |_: &ArchiveFile| Ok(manifest.as_bytes()), &mut packed)?;
        let stored = self.put_build(&item.key, item.fencing_token, &result.digest, packed.clone()).await?;
        self.built.lock().unwrap_or_else(PoisonError::into_inner).push(source.digest.clone());
        Ok(StoredClosure {
            key: stored.key,
            digest: stored.digest,
            bytes: packed.len() as u64,
            unpacked_bytes: result.unpacked_bytes,
            files: result.entries,
        })
    }

    /// Sends each closure it holds that the control plane marks missing, once per generation of the item.
    async fn send_missing(&mut self) -> Done<()> {
        let mut wanted = Vec::new();
        for held in self.environments.values() {
            let Some(environment) = present(&held.item) else { continue };
            let deployed = environment.deployment.iter().map(|deployment| &deployment.closure);
            for closure in deployed.chain(environment.retained.iter().map(|retained| &retained.closure)) {
                let kept = self.closures.get(&closure.key).filter(|kept| kept.digest == closure.digest);
                let sent = self.sent_missing.get(&closure.key).is_some_and(|sent| *sent >= environment.generation);
                if closure.missing && kept.is_some() && !sent {
                    wanted.push((closure.key.clone(), environment.generation));
                }
            }
        }
        for (key, generation) in wanted {
            let Some(kept) = self.closures.get(&key) else { continue };
            self.put_missing_closure(&key, &kept.digest, kept.bytes.clone()).await?;
            self.sent_missing.insert(key, generation);
        }
        Ok(())
    }

    /// Takes each copy its volumes name one step further: a round sent where it is asked for and nothing that
    /// mounts the volume runs before a final one, and every chunk stored for a receiver applied.
    async fn copy_volumes(&mut self) -> Done<()> {
        let asked: Vec<(String, VolumeCopy)> = self
            .volumes
            .iter()
            .filter_map(|(id, (item, _))| match item {
                DesiredVolume::Present(volume) => volume.copy.clone().map(|copy| (id.clone(), copy)),
                DesiredVolume::Absent(_) => None,
            })
            .collect();
        for (volume, copy) in asked {
            let sends = copy.role == CopyRole::Send;
            let held = self.copies.entry(volume.clone()).or_insert_with(|| HeldCopy {
                id: String::new(),
                sends,
                done_round: 0,
                sent_chunk: 0,
                applied_chunk: 0,
                refusal: None,
                sent_paths: BTreeSet::new(),
            });
            if held.id != copy.id {
                *held = HeldCopy {
                    id: copy.id.clone(),
                    sends,
                    done_round: 0,
                    sent_chunk: 0,
                    applied_chunk: 0,
                    refusal: None,
                    sent_paths: BTreeSet::new(),
                };
                if !sends {
                    self.files().insert(volume.clone(), FakeTree::default());
                }
            }
            let held = self.copies.get_mut(&volume).ok_or_else(|| FakeAgentError::Request("no copy".into()))?;
            if held.sends != sends {
                // Back the other way: what was verified at its end is what both hold.
                if sends {
                    held.sent_chunk = held.applied_chunk;
                    let paths = self
                        .trees
                        .lock()
                        .unwrap_or_else(PoisonError::into_inner)
                        .get(&volume)
                        .map(|tree| tree.entries.keys().cloned().collect());
                    held.sent_paths = paths.unwrap_or_default();
                } else {
                    held.applied_chunk = held.sent_chunk;
                }
                held.sends = sends;
            }
            match sends {
                true => self.send_round(&volume, &copy).await?,
                false => self.receive_chunks(&volume, &copy).await?,
            }
        }
        Ok(())
    }

    async fn send_round(&mut self, volume: &str, copy: &VolumeCopy) -> Done<()> {
        let held = &self.copies[volume];
        let mounted = self.environments.values().any(|held| {
            let deployment =
                present(&held.item).filter(|environment| !environment.suspended).and_then(|of| of.deployment.as_ref());
            deployment.is_some_and(|deployment| deployment.mounts.iter().any(|mount| mount.volume_id == volume))
        });
        if held.done_round >= copy.round || (copy.r#final && mounted) {
            return Ok(());
        }
        let tree = self.files().get(volume).cloned().unwrap_or_default();
        let chunks = tree.chunks(&held.sent_paths, copy.round).map_err(|why| FakeAgentError::Request(why.into()))?;
        // A 412 after a chunk of this attempt was stored ends the attempt: the round begins again from its first
        // chunk, numbered after the highest stored, so a receiver that jumped there misses nothing of it.
        let (mut at, mut stored) = (0, false);
        let mut number = self.copies[volume].sent_chunk + 1;
        while let Some(chunk) = chunks.get(at) {
            let digest = crate::block_digest(chunk);
            let request = self
                .request(
                    "PUT",
                    AgentRequestId::PutVolumeCopyChunk,
                    &[("copy", &copy.id), ("n", &number.to_string())],
                    &[],
                )?
                .header(CONTENT_TYPE, VOLUME_COPY_MEDIA_TYPE)
                .header(CONTENT_DIGEST_HEADER, content_digest(&digest));
            match answered(self.send(request, Body::from(chunk.clone())).await?, ANSWER_BYTES).await {
                Ok(_) => {
                    self.copies.get_mut(volume).ok_or_else(|| FakeAgentError::Request("no copy".into()))?.sent_chunk =
                        number;
                    (at, stored, number) = (at + 1, true, number + 1);
                }
                Err(FakeAgentError::Refused { problem, .. }) if problem.problem.code == "version_mismatch" => {
                    let highest = problem.extensions.get("currentVersion").and_then(Value::as_u64).unwrap_or(0);
                    if highest + 1 == number {
                        return Err(FakeAgentError::Request(format!("chunk {number} is refused as not the next")));
                    }
                    number = highest + 1;
                    if stored {
                        (at, stored) = (0, false);
                    }
                }
                // Its receiver has not taken the chunks before it: the next step goes on.
                Err(FakeAgentError::Refused { problem, .. }) if problem.problem.code == "overloaded" => return Ok(()),
                // Not this agent's to send, or over: nothing is sent.
                Err(FakeAgentError::Refused { problem, .. }) if problem.problem.code == "not_found" => return Ok(()),
                Err(error) => return Err(error),
            }
        }
        let held = self.copies.get_mut(volume).ok_or_else(|| FakeAgentError::Request("no copy".into()))?;
        held.sent_paths.extend(tree.entries.keys().cloned());
        held.done_round = copy.round;
        Ok(())
    }

    async fn receive_chunks(&mut self, volume: &str, copy: &VolumeCopy) -> Done<()> {
        loop {
            let held = &self.copies[volume];
            if held.refusal.is_some() || held.done_round >= copy.round {
                return Ok(());
            }
            let number = held.applied_chunk + 1;
            let request = self.request(
                "GET",
                AgentRequestId::GetVolumeCopyChunk,
                &[("copy", &copy.id), ("n", &number.to_string())],
                &[],
            )?;
            // A chunk not stored yet is held for long: the next step asks again.
            let Ok(response) = timeout(SCRIPT_TICK, self.send(request, Body::empty())).await else { return Ok(()) };
            let response = response?;
            let digest = response
                .headers()
                .get(CONTENT_DIGEST_HEADER)
                .and_then(|value| value.to_str().ok())
                .and_then(|value| parse_content_digest(Some(value)));
            let answer = answered(response, crate::bounds::VOLUME_COPY_CHUNK_BYTES as usize).await;
            let chunk = match answer {
                Ok((StatusCode::NO_CONTENT, _)) => return Ok(()),
                Ok((_, chunk)) => chunk,
                Err(FakeAgentError::Refused { problem, .. }) if problem.problem.code == "version_mismatch" => {
                    let next = problem.extensions.get("currentVersion").and_then(Value::as_u64).unwrap_or(number);
                    let held = self.copies.get_mut(volume).ok_or_else(|| FakeAgentError::Request("no copy".into()))?;
                    held.applied_chunk = next.saturating_sub(1).max(held.applied_chunk);
                    continue;
                }
                Err(FakeAgentError::Refused { problem, .. }) if problem.problem.code == "not_found" => return Ok(()),
                Err(error) => return Err(error),
            };
            if digest != Some(crate::block_digest(&chunk)) {
                return Err(FakeAgentError::Request("a chunk is not what its digest says".into()));
            }
            let (applied, manifest) = {
                let mut trees = self.files();
                let tree = trees.entry(volume.to_owned()).or_default();
                (tree.apply(&chunk), tree.manifest())
            };
            let held = self.copies.get_mut(volume).ok_or_else(|| FakeAgentError::Request("no copy".into()))?;
            match applied {
                Err(why) => held.refusal = Some(why),
                Ok(end) => {
                    held.applied_chunk = number;
                    match end {
                        Some(end) if end.manifest == manifest => held.done_round = end.round,
                        Some(end) => {
                            held.refusal = Some(format!(
                                "after round {} the volume is not what its sender walked: its manifest is {manifest}, the sender's {}",
                                end.round, end.manifest
                            ));
                        }
                        None => {}
                    }
                }
            }
        }
    }

    fn advance(&mut self) {
        let waiting: BTreeSet<String> = self
            .environments
            .iter()
            .filter(|(_, held)| {
                let deployment = present(&held.item).and_then(|environment| environment.deployment.as_ref());
                deployment
                    .is_some_and(|deployment| deployment.mounts.iter().any(|mount| self.receiving(&mount.volume_id)))
            })
            .map(|(id, _)| id.clone())
            .collect();
        let script = self.script.lock().unwrap_or_else(PoisonError::into_inner);
        for (id, held) in &mut self.environments {
            let scripted = script.deployment.get(id).unwrap_or(&script.deployments);
            held.advance(scripted, waiting.contains(id));
        }
    }

    /// Whether a volume has a copy still to be received: what mounts it starts once its final round is verified.
    fn receiving(&self, volume: &str) -> bool {
        let Some((DesiredVolume::Present(item), _)) = self.volumes.get(volume) else { return false };
        let Some(copy) = item.copy.as_ref().filter(|copy| copy.role == CopyRole::Receive) else { return false };
        let done = self
            .copies
            .get(volume)
            .is_some_and(|held| held.id == copy.id && !held.sends && held.done_round >= copy.round);
        !(copy.r#final && done)
    }

    async fn send_output(&mut self) -> Done<()> {
        let ids: Vec<_> =
            self.tails.iter().filter(|(_, tail)| !tail.entries.is_empty()).map(|(id, _)| id.clone()).collect();
        for id in ids {
            loop {
                let Some(tail) = self.tails.get(&id).filter(|tail| !tail.entries.is_empty()) else {
                    break;
                };
                let entries = tail.entries.iter().take(LOG_BATCH_ENTRIES).cloned().collect::<Vec<_>>();
                let sent = entries.len();
                let batch = crate::LogBatch { tail_id: id.clone(), sequence: tail.sequence, entries };
                let request = self.request("POST", AgentRequestId::LogBatches, &[], &[])?;
                let answer = read_log_batch_response(&self.post(request, &batch).await?)?;
                match self.tails.get_mut(&id) {
                    Some(tail) if !answer.stop => {
                        tail.entries.drain(..sent);
                        tail.sequence = answer.next;
                    }
                    _ => drop(self.tails.remove(&id)),
                }
            }
        }
        Ok(())
    }

    // ---- the wire

    fn request(
        &self,
        method: &str,
        id: AgentRequestId,
        parameters: &[(&str, &str)],
        query: &[(&str, &str)],
    ) -> Done<http::request::Builder> {
        let url = agent_url(&self.address, id, parameters, query)?;
        Ok(http::Request::builder().method(method).uri(url).header(AUTHORIZATION, self.authorization()))
    }

    async fn send(&self, request: http::request::Builder, body: Body) -> Done<Response<IncomingBody>> {
        let request = request.body(body).map_err(|error| FakeAgentError::Request(error.to_string()))?;
        Ok(self.client.send(request, Deadlines::default()).await?)
    }

    async fn post(&self, request: http::request::Builder, body: &impl Serialize) -> Done<Vec<u8>> {
        let request = written(request, body)?;
        Ok(answered(self.client.send(request, Deadlines::default()).await?, ANSWER_BYTES).await?.1)
    }

    async fn get_bytes(&self, id: AgentRequestId, parameter: (&str, &str), offset: u64, bound: u64) -> Done<Vec<u8>> {
        let mut request = self.request("GET", id, &[parameter], &[])?;
        if offset > 0 {
            request = request.header(RANGE, format!("bytes={offset}-"));
        }
        let bound = usize::try_from(bound).unwrap_or(usize::MAX);
        let (status, body) = answered(self.send(request, Body::empty()).await?, bound).await?;
        let wanted = if offset > 0 { StatusCode::PARTIAL_CONTENT } else { StatusCode::OK };
        if status == wanted {
            Ok(body)
        } else {
            Err(FakeAgentError::Unexpected(status))
        }
    }
}

impl Held {
    fn take(&mut self, item: &DesiredEnvironment) {
        let (held, given) = (identity(&self.item).1, identity(item).1);
        self.relation = relation(held, given, self.item == *item);
        if given <= held {
            return;
        }
        let deployment = |item: &DesiredEnvironment| present(item)?.deployment.as_ref().map(|one| one.id.clone());
        if deployment(&self.item) != deployment(item) {
            self.deployment = None;
            self.starting = None;
            self.closed = None;
        }
        match present(item) {
            Some(environment) => self.names = Some(environment.names.clone()),
            None => (self.serving, self.starting) = (None, None),
        }
        self.item = item.clone();
    }

    fn advance(&mut self, scripted: &Scripted, waiting: bool) {
        let Some(deployment) = present(&self.item).and_then(|environment| environment.deployment.as_ref()) else {
            return;
        };
        let Some(observed) = &mut self.deployment else {
            self.deployment = Some(ObservedDeployment {
                deployment_id: deployment.id.clone(),
                status: DeploymentProgress::Applying,
                started_at: now(),
                finished_at: None,
                outcome: None,
            });
            return;
        };
        match (&observed.status, scripted) {
            (DeploymentProgress::Applying, _) => observed.status = DeploymentProgress::Progressing,
            (DeploymentProgress::Progressing, _) if waiting => {}
            (DeploymentProgress::Progressing, Scripted::Succeeds) => {
                observed.status = DeploymentProgress::Healthy;
                observed.finished_at = Some(now());
                self.starting = None;
                self.serving = Some(Serving {
                    deployment_id: deployment.id.clone(),
                    closure_digest: deployment.closure.digest.clone(),
                    since: now(),
                });
            }
            (DeploymentProgress::Progressing, Scripted::Fails(outcome)) => {
                observed.status = DeploymentProgress::Failed;
                observed.finished_at = Some(now());
                observed.outcome = Some(outcome.clone());
                // A rollout that failed ends what it started.
                self.starting = None;
            }
            // Nothing holds it back: its instance is started, and is not ready yet.
            (DeploymentProgress::Progressing, _) if self.starting.is_none() => {
                self.starting = Some((deployment.id.clone(), now()));
            }
            _ => {}
        }
    }

    /// What a report says of it; nothing for one it never knew the names of, which it never ran.
    fn observed(&self, certificates_ready: bool) -> Option<ObservedEnvironment> {
        let names = self.names.clone()?;
        let (id, generation) = identity(&self.item);
        let environment = present(&self.item);
        let replicas =
            environment.map_or(0, |environment| if environment.suspended { 0 } else { environment.replicas });
        let finished = self.closed.as_ref().filter(|closed| {
            environment.and_then(|environment| environment.deployment.as_ref()).is_some_and(|one| &one.id == *closed)
        });
        let replicas = if finished.is_some() { 0 } else { replicas };
        let serving = self.serving.as_ref().filter(|_| replicas > 0);
        let ready = if serving.is_some() { u64::from(replicas) } else { 0 };
        let instances = serving.into_iter().flat_map(|serving| {
            (1..=replicas).map(|number| Instance {
                label: format!("a{number}"),
                deployment_id: serving.deployment_id.clone(),
                state: InstanceState::Ready,
                run: 0,
                started_at: Some(serving.since.clone()),
                ready_at: Some(serving.since.clone()),
                health: Some(InstanceHealth { checked_at: serving.since.clone(), ready: true, accepting: Some(true) }),
                last_exit: None,
            })
        });
        let starting =
            self.starting.iter().filter(|_| serving.is_none() && replicas > 0).map(|(deployment, since)| Instance {
                label: "a1".to_owned(),
                deployment_id: deployment.clone(),
                state: InstanceState::Starting,
                run: 0,
                started_at: Some(since.clone()),
                ready_at: None,
                health: None,
                last_exit: None,
            });
        let instances = instances.chain(starting);
        // As an agent's edge does, its routes lead to it from the first version it is given, served or not yet.
        let led = serving.is_some() || environment.is_some_and(|environment| environment.deployment.is_some());
        let routes = environment.into_iter().flat_map(|environment| &environment.routes).map(|route| ObservedRoute {
            need: route.need.clone(),
            port: route.port.clone(),
            at: route.at.clone(),
            r#use: route.r#use.clone(),
            routing: if led { RoutingState::Routed } else { RoutingState::Pending },
            tls: match &route.certificate {
                crate::CertificatePolicy::External => TlsState::Unknown,
                crate::CertificatePolicy::Acme if !certificates_ready => TlsState::Issuing,
                _ => TlsState::Ready,
            },
            certificate: None,
            message: None,
            // As it was when it began to serve: a report says what changed.
            checked_at: serving.map(|serving| serving.since.clone()),
        });
        Some(ObservedEnvironment {
            environment_id: id.to_owned(),
            generation,
            relation: self.relation.clone(),
            names,
            state: match environment {
                None => EnvironmentState::Absent,
                Some(_) if finished.is_some() => EnvironmentState::Finished,
                Some(environment) if environment.suspended => EnvironmentState::Suspended,
                Some(_) => EnvironmentState::Running,
            },
            deployment: self.deployment.clone(),
            serving: self.serving.clone(),
            health: if ready > 0 { EnvironmentHealth::Healthy } else { EnvironmentHealth::Unknown },
            replicas: ObservedReplicas { wanted: replicas.into(), ready },
            scaling: None,
            instances: instances.collect(),
            routes: routes.collect(),
            held: None,
            moved_to_target_id: match &self.item {
                DesiredEnvironment::Absent(absent) => absent.moved_to_target_id.clone(),
                DesiredEnvironment::Present(_) => None,
            },
        })
    }
}

impl HeldPreparation {
    fn observed(&self, contract: &ApplicationContract) -> ObservedPreparation {
        ObservedPreparation {
            id: self.item.id.clone(),
            generation: self.ended.unwrap_or(self.item.generation),
            fencing_token: self.item.fencing_token,
            status: self.status.clone(),
            closure: self.closure.clone(),
            // A build stores an archive, which declares no contract.
            contract: self
                .closure
                .as_ref()
                .filter(|_| !matches!(self.item.version, PreparedVersion::Source(_)))
                .map(|_| ApplicationContract { entry: self.item.entry.clone(), ..contract.clone() }),
            outcome: self.outcome.clone(),
            diagnostics: Vec::new(),
            refusals: Vec::new(),
        }
    }
}

fn observed_volume((item, relation): &(DesiredVolume, Relation)) -> ObservedVolume {
    let (id, generation) = volume_id(item);
    let size = match item {
        DesiredVolume::Present(volume) => Some(volume.size_mib),
        DesiredVolume::Absent(_) => None,
    };
    ObservedVolume {
        volume_id: id.to_owned(),
        generation,
        relation: relation.clone(),
        environment_id: match item {
            DesiredVolume::Present(volume) => Some(volume.environment_id.clone()),
            DesiredVolume::Absent(_) => None,
        },
        state: if size.is_some() { VolumeState::Ready } else { VolumeState::Absent },
        capacity_mib: size,
        used_mib: size.map(|_| 0),
        directory: size.map(|_| format!("/var/lib/telo-agent/volumes/{id}")),
        outcome: None,
        copy: None,
    }
}

/// How the ledger's generation stands to the desired state's.
/// What a report says of a session: its state by the script, its front while it runs, every host as routed, and
/// `agent` of a running one naming an agent.
fn observed_session(
    held: &HeldSession,
    scripted: &Scripted,
    routes: &SessionRouteState,
    origin: &(SessionRouteState, Option<String>),
    agent: Option<&ObservedSessionAgent>,
) -> ObservedSession {
    let mut observed = ObservedSession {
        session_id: held.item.id().to_owned(),
        generation: held.item.generation(),
        state: SessionState::Absent,
        message: None,
        front: None,
        events: Vec::new(),
        routes: Vec::new(),
        agent: None,
    };
    let DesiredSession::Present(present) = &held.item else { return observed };
    if present.suspended {
        observed.state = SessionState::Suspended;
        return observed;
    }
    match scripted {
        Scripted::Waits => observed.state = SessionState::Starting,
        Scripted::Fails(outcome) => {
            observed.state = SessionState::Failed;
            observed.message = Some(outcome.message.clone());
        }
        Scripted::Succeeds => {
            observed.state = SessionState::Running;
            observed.front = Some(ObservedFront {
                generation: 1,
                features: vec!["workspace".into(), "io".into(), "debug".into()],
                instance: held.instance.clone(),
                expires_at: later(FRONT_LIFETIME_SECONDS),
            });
            observed.events = held.events.clone();
            let route = |host: &str, port: Option<u16>| ObservedSessionRoute {
                host: host.to_owned(),
                port,
                state: routes.clone(),
                reason: None,
            };
            observed.routes.push(ObservedSessionRoute {
                host: present.host.clone(),
                port: None,
                state: origin.0.clone(),
                reason: origin.1.clone(),
            });
            observed.agent = present.agent.as_ref().and(agent.cloned());
            for app in &present.apps {
                for port in &app.ports {
                    if let Some(host) = &port.host {
                        observed.routes.push(route(host, Some(port.port)));
                    }
                }
            }
        }
    }
    observed
}

/// A front's instance: 32 lowercase hex digits.
fn hex_instance() -> String {
    let mut bytes = [0; 16];
    let _ = SystemRandom::new().fill(&mut bytes);
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn relation(held: u64, given: u64, same: bool) -> Relation {
    if given > held || (given == held && same) {
        Relation::Current
    } else {
        Relation::Ahead
    }
}

fn present(item: &DesiredEnvironment) -> Option<&PresentEnvironment> {
    match item {
        DesiredEnvironment::Present(environment) => Some(environment),
        DesiredEnvironment::Absent(_) => None,
    }
}

fn identity(item: &DesiredEnvironment) -> (&str, u64) {
    match item {
        DesiredEnvironment::Present(environment) => (&environment.environment_id, environment.generation),
        DesiredEnvironment::Absent(AbsentEnvironment { environment_id, generation, .. }) => {
            (environment_id, *generation)
        }
    }
}

fn preparation_id(item: &Preparation) -> &str {
    match item {
        Preparation::Present(item) => &item.id,
        Preparation::Absent(item) => &item.id,
    }
}

fn tail_id(item: &LogTail) -> &str {
    match item {
        LogTail::Present(item) => &item.id,
        LogTail::Absent(item) => &item.id,
    }
}

/// Puts an item in a list of the snapshot, in the place of the one of its id.
fn listed<T>(list: &mut Vec<T>, item: T, id: impl Fn(&T) -> &str) {
    let at = list.iter().position(|one| id(one) == id(&item));
    match at {
        Some(at) => list[at] = item,
        None => list.push(item),
    }
}

fn forward_id(item: &DesiredForward) -> (&str, u64) {
    match item {
        DesiredForward::Present(forward) => (&forward.environment_id, forward.generation),
        DesiredForward::Absent(forward) => (&forward.environment_id, forward.generation),
    }
}

fn volume_id(item: &DesiredVolume) -> (&str, u64) {
    match item {
        DesiredVolume::Present(volume) => (&volume.volume_id, volume.generation),
        DesiredVolume::Absent(volume) => (&volume.volume_id, volume.generation),
    }
}

fn written(request: http::request::Builder, body: &impl Serialize) -> Done<Request<Body>> {
    let body = serde_json::to_vec(body).map_err(|error| FakeAgentError::Request(error.to_string()))?;
    let request = request.header(CONTENT_TYPE, "application/json").body(Body::from(body));
    request.map_err(|error| FakeAgentError::Request(error.to_string()))
}

/// An answer's status and body, or the problem it is.
async fn answered(response: Response<IncomingBody>, bound: usize) -> Done<(StatusCode, Vec<u8>)> {
    let (head, body) = response.into_parts();
    let status = head.status;
    let header = |name| head.headers.get(name).and_then(|value: &http::HeaderValue| value.to_str().ok());
    let content_type = header(CONTENT_TYPE).map(str::to_owned);
    let retry_after = retry_after(header(RETRY_AFTER), SystemTime::now());
    let body = body.read_to_end(bound as u64).await?;
    if status.is_success() {
        return Ok((status, body.to_vec()));
    }
    match parse_problem(status.as_u16(), content_type.as_deref(), &body) {
        Some(problem) => Err(FakeAgentError::Refused { problem: Box::new(problem), retry_after }),
        None => Err(FakeAgentError::Unexpected(status)),
    }
}

/// 16 random bytes, unpadded base64url.
fn random() -> Done<String> {
    let mut bytes = [0; 16];
    let filled = SystemRandom::new().fill(&mut bytes);
    filled.map_err(|_| FakeAgentError::Request("no random bytes were had".into()))?;
    Ok(encode_base64url(&bytes))
}

/// The current instant, RFC 3339 in UTC.
fn now() -> String {
    later(0)
}

/// `seconds` from now, RFC 3339 in UTC.
fn later(seconds: u64) -> String {
    let since = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or(Duration::ZERO) + Duration::from_secs(seconds);
    let seconds = since.as_secs();
    let (days, seconds) = (seconds / 86_400, seconds % 86_400);
    // Civil from days, by eras of 400 years beginning on 1 March 0000.
    let days = days + 719_468;
    let (era, day_of_era) = (days / 146_097, days % 146_097);
    let year_of_era = (day_of_era - day_of_era / 1460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let shifted = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * shifted + 2) / 5 + 1;
    let month = if shifted < 10 { shifted + 3 } else { shifted - 9 };
    let year = year_of_era + era * 400 + u64::from(month <= 2);
    let (hour, minute, second) = (seconds / 3600, seconds / 60 % 60, seconds % 60);
    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}.{:03}Z", since.subsec_millis())
}
