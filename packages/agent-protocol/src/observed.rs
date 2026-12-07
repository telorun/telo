//! What runs, as an agent sees it. No Node twin.

use serde_json::{Map, Value};

use crate::bounds::{
    CHECK_RESULTS, DIAGNOSTICS, DIAGNOSTIC_CHARACTERS, INPUTS_BYTES, INSTANCES, MOUNTS, NEEDS_BYTES, OBSERVED_ITEMS,
    PORTS, REPLICAS, ROUTES, ROUTING_ADDRESSES, VARIABLES,
};
use crate::common::{
    detail, digest, features, id, instance_label, ip_address, is_code, item_generation, need_path, port_name,
    timestamp, ClosurePlatform, ClosureReference, EnvironmentNames, Outcome, Resources, Runtime, Timeouts, Trigger,
};
use crate::desired::{
    ApplicationPort, DeployedApplication, Deployment, EnvironmentVariable, HostValues, Origin, PreparedVersion,
    Provenance, RouteAddress, RouteUse, SealedInputs, Teardown, VolumeMount,
};
use crate::enroll::AgentSoftware;
use crate::facts::Facts;
use crate::sessions::ObservedSession;
use crate::shares::ObservedShare;
use crate::shape::{
    count, counted, integer, json, list, nullable, objects, of, optional, text, text_of, word, words, Boolean, Reading,
    Shape, Text, MAX_SAFE_INTEGER,
};

/// The word of `features` an agent gates the state `finished` by: the control plane answers it once it reads that state.
pub const DESKTOP_HOST_FEATURE: &str = "desktopHost";

/// The word of `features` both sides announce (§9): an agent sends a diagnostic's `file`, `line` and `column` only
/// once an answer holds it, and a control plane answers it to an agent whose features hold it.
pub const DIAGNOSTIC_LOCATIONS_FEATURE: &str = "diagnosticLocations";

/// The longest `file` of a diagnostic.
pub const DIAGNOSTIC_FILE_BYTES: usize = 1024;

/// Whether `file` is a path inside a version's tree: `/`-separated segments, none empty, `.` or `..`, no
/// backslash, NUL or drive letter, not absolute.
pub fn is_tree_path(file: &str) -> bool {
    let drive = file.as_bytes().get(1) == Some(&b':') && file.as_bytes()[0].is_ascii_alphabetic();
    !file.is_empty()
        && !drive
        && !file.contains(['\\', '\0'])
        && file.split('/').all(|segment| !matches!(segment, "" | "." | ".."))
}

words! {
    pub enum ExitReason {
        /// By itself with status 0.
        Finished = "finished",
        Failed = "failed",
        /// Because it was asked to.
        Stopped = "stopped",
        Killed = "killed",
        OutOfMemory = "out_of_memory",
        Unknown = "unknown",
    }

    pub enum InstanceState {
        Creating = "creating",
        Starting = "starting",
        Ready = "ready",
        Unready = "unready",
        Draining = "draining",
        Stopping = "stopping",
        Exited = "exited",
        Unknown = "unknown",
    }

    pub enum DeploymentProgress {
        Applying = "applying",
        Progressing = "progressing",
        Healthy = "healthy",
        Failed = "failed",
    }

    pub enum RoutingState {
        Routed = "routed",
        Pending = "pending",
        Refused = "refused",
        Unknown = "unknown",
    }

    pub enum TlsState {
        Ready = "ready",
        Issuing = "issuing",
        Failed = "failed",
        Unknown = "unknown",
    }

    pub enum Relation {
        /// It follows the desired state.
        Current = "current",
        /// The ledger holds a later or another thing at that generation, and keeps it.
        Ahead = "ahead",
        /// The desired state does not name it.
        Unlisted = "unlisted",
    }

    pub enum EnvironmentState {
        Running = "running",
        Suspended = "suspended",
        /// Its deployment ended by itself with status 0 (its user closed it), and this target starts it again only
        /// as another deployment. Sent only once an answer's features hold `desktopHost`.
        Finished = "finished",
        Absent = "absent",
    }

    pub enum EnvironmentHealth {
        Unknown = "unknown",
        Healthy = "healthy",
        Degraded = "degraded",
        Missing = "missing",
    }

    pub enum VolumeState {
        Pending = "pending",
        Ready = "ready",
        Resizing = "resizing",
        Failing = "failing",
        Deleting = "deleting",
        Absent = "absent",
    }

    pub enum PreparationStatus {
        Running = "running",
        Succeeded = "succeeded",
        Failed = "failed",
        Canceled = "canceled",
    }

    pub enum CheckStatus {
        Pass = "pass",
        Fail = "fail",
    }

    /// How a forward stands.
    pub enum ForwardState {
        /// Every route of its generation is in force, and the edge it leads to answered.
        Forwarding = "forwarding",
        Refused = "refused",
    }

    pub enum UpdateStatus {
        Running = "running",
        Done = "done",
        Failed = "failed",
        Held = "held",
    }
}

fn run_id() -> Text {
    text_of("16 to 64 of A-Z, a-z, 0-9, _ and -", 64, |text| {
        text.len() >= 16 && text.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
    })
}

/// What made a deployment, as an agent echoes it in `held`: the deploy protocol's word, which the agent acts on
/// never, so a report carries any word of its grammar.
struct EchoedTrigger;

impl Shape for EchoedTrigger {
    type Value = Trigger;

    fn read<'de, D: serde::Deserializer<'de>>(&self, source: D, reading: &Reading) -> Result<Trigger, D::Error> {
        let word = text_of("a word of a-z, 0-9 and _, a-z first", 64, is_code).read(source, reading)?;
        Ok(Trigger::of(&word))
    }
}

objects! {
    /// How an instance last ended.
    pub struct InstanceExit {
        at: String = "at", timestamp();
        code: Option<i64> = "code", nullable(integer(i64::from(i32::MIN), i64::from(u32::MAX)));
        signal: Option<String> = "signal", nullable(text(0, 32));
        reason: ExitReason = "reason", word();
    }

    /// What an instance's readiness is made of.
    pub struct InstanceHealth {
        checked_at: String = "checkedAt", timestamp();
        /// `GET /readyz` answered 200.
        ready: bool = "ready", Boolean;
        /// The main port accepts connections; null without one.
        accepting: Option<bool> = "accepting", nullable(Boolean);
    }

    pub struct Instance {
        label: String = "label", instance_label();
        deployment_id: String = "deploymentId", id();
        state: InstanceState = "state", word();
        /// 0, then one more for each restart.
        run: u64 = "run", count();
        started_at: Option<String> = "startedAt", nullable(timestamp());
        /// When it last became healthy.
        ready_at: Option<String> = "readyAt", nullable(timestamp());
        /// Null before it was asked.
        health: Option<InstanceHealth> = "health", nullable(of());
        last_exit: Option<InstanceExit> = "lastExit", nullable(of());
    }

    /// A deployment as it goes.
    pub struct ObservedDeployment {
        deployment_id: String = "deploymentId", id();
        status: DeploymentProgress = "status", word();
        started_at: String = "startedAt", timestamp();
        finished_at: Option<String> = "finishedAt", nullable(timestamp());
        /// Set exactly when `failed`.
        outcome: Option<Outcome> = "outcome", nullable(of());
    }

    pub struct ObservedCertificate {
        issuer: String = "issuer", text(0, 255);
        not_after: String = "notAfter", timestamp();
    }

    pub struct ObservedRoute {
        need: String = "need", need_path();
        port: String = "port", port_name();
        at: RouteAddress = "at", of();
        r#use: RouteUse = "use", word();
        routing: RoutingState = "routing", word();
        tls: TlsState = "tls", word();
        /// Null without one, and where the policy is `external`.
        certificate: Option<ObservedCertificate> = "certificate", nullable(of());
        /// Why it is not routed or has no certificate.
        message: Option<String> = "message", nullable(detail());
        checked_at: Option<String> = "checkedAt", nullable(timestamp());
    }

    /// A deployment as its agent received it, for a control plane that does not know it: its inputs sealed
    /// to the control plane (`seal_held_inputs`), and the contract the agent read from its closure.
    pub struct HeldDeployment {
        id: String = "id", id();
        trigger: Trigger = "trigger", EchoedTrigger;
        application: DeployedApplication = "application", of();
        closure: ClosureReference = "closure", of();
        version: PreparedVersion = "version", of();
        provenance: Option<Provenance> = "provenance", nullable(of());
        origin: Option<Origin> = "origin", nullable(of());
        platform: ClosurePlatform = "platform", of();
        runtime: Runtime = "runtime", of();
        entry: String = "entry", text(1, 2048);
        ports: Vec<ApplicationPort> = "ports", list(PORTS, of());
        main_port: Option<String> = "mainPort", nullable(port_name());
        environment: Vec<EnvironmentVariable> = "environment", list(VARIABLES, of());
        inputs: SealedInputs = "inputs", of();
        host_values: HostValues = "hostValues", of();
        mounts: Vec<VolumeMount> = "mounts", list(MOUNTS, of());
        resources: Resources = "resources", of();
        timeouts: Timeouts = "timeouts", of();
        /// What its `closure.json` says, as a preparation's `contract` does.
        contract: ApplicationContract = "contract", of();
    }

    pub struct HeldEnvironment {
        deployment: Option<HeldDeployment> = "deployment", nullable(of());
        replicas: u32 = "replicas", integer(1, REPLICAS);
        suspended: bool = "suspended", Boolean;
        volume_ids: Vec<String> = "volumeIds", list(MOUNTS, id());
    }

    pub struct Serving {
        deployment_id: String = "deploymentId", id();
        closure_digest: String = "closureDigest", digest();
        since: String = "since", timestamp();
    }

    pub struct ObservedReplicas {
        wanted: u64 = "wanted", count();
        ready: u64 = "ready", count();
    }

    /// An environment as the agent's ledger holds it.
    pub struct ObservedEnvironment {
        environment_id: String = "environmentId", id();
        /// The generation applied last.
        generation: u64 = "generation", item_generation();
        relation: Relation = "relation", word();
        /// What the environment is called, as the ledger last had it.
        names: EnvironmentNames = "names", of();
        state: EnvironmentState = "state", word();
        /// The deployment being made to serve, or the last that could not be; null without one.
        deployment: Option<ObservedDeployment> = "deployment", nullable(of());
        /// What serves.
        serving: Option<Serving> = "serving", nullable(of());
        health: EnvironmentHealth = "health", word();
        replicas: ObservedReplicas = "replicas", of();
        /// Why what runs has not the instances asked for; null when it has.
        scaling: Option<Outcome> = "scaling", nullable(of());
        instances: Vec<Instance> = "instances", list(INSTANCES, of());
        routes: Vec<ObservedRoute> = "routes", list(ROUTES, of());
        /// For an `ahead` or `unlisted` one: what it takes to adopt it; null before the control plane's key is
        /// known, or where its inputs do not open.
        held: Option<HeldEnvironment> = "held", nullable(of());
        /// What its absent item named as where it runs now, carried back as it was; null otherwise.
        moved_to_target_id: Option<String> = "movedToTargetId", nullable(id());
    }

    /// A forward as the agent's ledger holds it.
    pub struct ObservedForward {
        environment_id: String = "environmentId", id();
        generation: u64 = "generation", item_generation();
        relation: Relation = "relation", word();
        state: ForwardState = "state", word();
        /// The address the edge it leads to saw this machine's requests come from; empty before it answered.
        from: Vec<String> = "from", list(ROUTING_ADDRESSES, ip_address());
        /// Why it is `refused`; null otherwise.
        message: Option<String> = "message", nullable(detail());
    }

    /// How a volume copy stands on this machine's side.
    pub struct ObservedCopy {
        id: String = "id", id();
        round: u64 = "round", integer(1, MAX_SAFE_INTEGER);
        /// The highest chunk the control plane stored of this sender's; null on a receiver.
        sent_chunk: Option<u64> = "sentChunk", nullable(count());
        /// The highest chunk this receiver applied; null on a sender.
        applied_chunk: Option<u64> = "appliedChunk", nullable(count());
        /// The round is done on this side: every chunk through its end stored, or applied and verified.
        complete: bool = "complete", Boolean;
    }

    pub struct ObservedVolume {
        volume_id: String = "volumeId", id();
        generation: u64 = "generation", item_generation();
        relation: Relation = "relation", word();
        environment_id: Option<String> = "environmentId", nullable(id());
        state: VolumeState = "state", word();
        capacity_mib: Option<u64> = "capacityMiB", nullable(count());
        used_mib: Option<u64> = "usedMiB", nullable(count());
        /// Where it is on the machine; null where that is not a path.
        directory: Option<String> = "directory", nullable(text(0, 4096));
        outcome: Option<Outcome> = "outcome", nullable(of());
        /// The copy its item names, as it stands here; null for none.
        copy: Option<ObservedCopy> = "copy", nullable(of());
    }

    pub struct ContractApplication {
        name: String = "name", text(1, 256);
        version: Option<String> = "version", nullable(text(0, 256));
        description: Option<String> = "description", nullable(text(0, 8192));
    }

    /// What a prepared application declares, from its `closure.json`.
    pub struct ApplicationContract {
        application: ContractApplication = "application", of();
        entry: String = "entry", text(1, 2048);
        /// `{ variables, secrets, ports }`.
        inputs: Map<String, Value> = "inputs", json(INPUTS_BYTES);
        /// The `telo needs report` document.
        needs: Map<String, Value> = "needs", json(NEEDS_BYTES);
    }

    pub struct Diagnostic {
        #[serde(skip_serializing_if = "Option::is_none")]
        severity: Option<String> = "severity", optional(text(0, 32));
        #[serde(skip_serializing_if = "Option::is_none")]
        code: Option<String> = "code", optional(text(0, 128));
        message: String = "message", text(0, DIAGNOSTIC_CHARACTERS);
        /// Where the diagnostic is, as `telo check -o json` says: `file` a path inside the version's tree, `line`
        /// and `column` 1-based. All three or none; only with the feature `diagnosticLocations`.
        #[serde(skip_serializing_if = "Option::is_none")]
        file: Option<String> = "file",
            optional(text_of("a relative path inside the version's tree", DIAGNOSTIC_FILE_BYTES, is_tree_path));
        #[serde(skip_serializing_if = "Option::is_none")]
        line: Option<u64> = "line", optional(integer(1, MAX_SAFE_INTEGER));
        #[serde(skip_serializing_if = "Option::is_none")]
        column: Option<u64> = "column", optional(integer(1, MAX_SAFE_INTEGER));
    }

    pub struct PreparationRefusal {
        code: String = "code", text(0, 128);
        message: String = "message", text(0, DIAGNOSTIC_CHARACTERS);
    }

    pub struct StoredClosure {
        key: String = "key", digest();
        digest: String = "digest", digest();
        bytes: u64 = "bytes", count();
        unpacked_bytes: u64 = "unpackedBytes", count();
        files: u64 = "files", count();
    }

    pub struct ObservedPreparation {
        id: String = "id", id();
        generation: u64 = "generation", item_generation();
        fencing_token: u64 = "fencingToken", integer(1, MAX_SAFE_INTEGER);
        status: PreparationStatus = "status", word();
        /// Set exactly when `succeeded`: what is stored under the key, whoever made it.
        closure: Option<StoredClosure> = "closure", nullable(of());
        contract: Option<ApplicationContract> = "contract", nullable(of());
        /// Set exactly when `failed`.
        outcome: Option<Outcome> = "outcome", nullable(of());
        /// Of the release's check, errors first.
        diagnostics: Vec<Diagnostic> = "diagnostics", list(DIAGNOSTICS, of());
        refusals: Vec<PreparationRefusal> = "refusals", list(DIAGNOSTICS, of());
    }

    pub struct CheckResult {
        code: String = "code", text(1, 64);
        status: CheckStatus = "status", word();
        message: String = "message", detail();
    }

    pub struct ObservedCheck {
        id: String = "id", id();
        generation: u64 = "generation", item_generation();
        finished_at: String = "finishedAt", timestamp();
        results: Vec<CheckResult> = "results", list(CHECK_RESULTS, of());
    }

    /// The agent's move to another release.
    pub struct ObservedUpdate {
        version: String = "version", text(1, 128);
        status: UpdateStatus = "status", word();
        outcome: Option<Outcome> = "outcome", nullable(of());
    }

    /// `POST /agent/v1/observed`: the agent's own facts, and the items that changed since the last report the
    /// control plane answered, each whole.
    pub struct Observed {
        /// One start of the agent.
        run: String = "run", run_id();
        /// Grows within a run.
        sequence: u64 = "sequence", integer(1, MAX_SAFE_INTEGER);
        at: String = "at", timestamp();
        /// The `cursor` of the last answer of the desired state with `more` false the agent applied; null before
        /// the first.
        revision: Option<String> = "revision", nullable(text(1, 128));
        /// Every item the ledger holds, the absent ones it still remembers included, was carried by a report of
        /// this run whose sequence is at least this; null until the run's first pass is done.
        complete_since: Option<u64> = "completeSince", nullable(integer(1, MAX_SAFE_INTEGER));
        agent: AgentSoftware = "agent", of();
        facts: Facts = "facts", of();
        update: Option<ObservedUpdate> = "update", nullable(of());
        /// The teardown the desired state asked for, done; null otherwise.
        teardown: Option<Teardown> = "teardown", nullable(of());
        environments: Vec<ObservedEnvironment> = "environments", counted(OBSERVED_ITEMS, of());
        volumes: Vec<ObservedVolume> = "volumes", counted(OBSERVED_ITEMS, of());
        preparations: Vec<ObservedPreparation> = "preparations", counted(OBSERVED_ITEMS, of());
        checks: Vec<ObservedCheck> = "checks", counted(OBSERVED_ITEMS, of());
        forwards: Vec<ObservedForward> = "forwards", counted(OBSERVED_ITEMS, of());
        /// Editor sessions, sent only once an answer's features hold `sessions`.
        #[serde(skip_serializing_if = "Option::is_none")]
        sessions: Option<Vec<ObservedSession>> = "sessions", optional(counted(OBSERVED_ITEMS, of()));
        /// Shares, sent only once an answer's features hold `shares`.
        #[serde(skip_serializing_if = "Option::is_none")]
        shares: Option<Vec<ObservedShare>> = "shares", optional(counted(OBSERVED_ITEMS, of()));
    }

    pub struct ObservedResponse {
        /// The desired revision now; another than the one read says there is something to read.
        revision: String = "revision", text(1, 128);
        features: Vec<String> = "features", features();
        /// Carry every item the ledger holds again, and mark that pass with `completeSince`.
        resend_all: bool = "resendAll", Boolean;
    }
}

impl HeldDeployment {
    /// What a ledger holds of a deployment, its inputs sealed again to the control plane.
    pub fn new(deployment: Deployment, inputs: SealedInputs, contract: ApplicationContract) -> Self {
        let Deployment {
            id,
            trigger,
            application,
            closure,
            version,
            provenance,
            origin,
            platform,
            runtime,
            entry,
            ports,
            main_port,
            environment,
            inputs: _,
            host_values,
            mounts,
            resources,
            timeouts,
        } = deployment;
        Self {
            id,
            trigger,
            application,
            closure,
            version,
            provenance,
            origin,
            platform,
            runtime,
            entry,
            ports,
            main_port,
            environment,
            inputs,
            host_values,
            mounts,
            resources,
            timeouts,
            contract,
        }
    }

    /// The deployment as it was received, but for its inputs.
    pub fn deployment(&self) -> Deployment {
        Deployment {
            id: self.id.clone(),
            trigger: self.trigger.clone(),
            application: self.application.clone(),
            closure: self.closure.clone(),
            version: self.version.clone(),
            provenance: self.provenance.clone(),
            origin: self.origin.clone(),
            platform: self.platform.clone(),
            runtime: self.runtime.clone(),
            entry: self.entry.clone(),
            ports: self.ports.clone(),
            main_port: self.main_port.clone(),
            environment: self.environment.clone(),
            inputs: None,
            host_values: self.host_values.clone(),
            mounts: self.mounts.clone(),
            resources: self.resources.clone(),
            timeouts: self.timeouts.clone(),
        }
    }
}

impl Diagnostic {
    /// Where it is, kept only whole and inside the tree: a `file` that is no such path, or a part missing, leaves
    /// the diagnostic with no location at all, so no path of the machine leaks.
    pub fn located(mut self, file: Option<String>, line: Option<u64>, column: Option<u64>) -> Self {
        let whole = match (file, line, column) {
            (Some(file), Some(line), Some(column))
                if is_tree_path(&file)
                    && file.len() <= DIAGNOSTIC_FILE_BYTES
                    && (1..=MAX_SAFE_INTEGER as u64).contains(&line)
                    && (1..=MAX_SAFE_INTEGER as u64).contains(&column) =>
            {
                Some((file, line, column))
            }
            _ => None,
        };
        (self.file, self.line, self.column) = match whole {
            Some((file, line, column)) => (Some(file), Some(line), Some(column)),
            None => (None, None, None),
        };
        self
    }

    /// The diagnostic as an agent says it to a control plane that has not answered `diagnosticLocations`.
    pub fn without_location(mut self) -> Self {
        (self.file, self.line, self.column) = (None, None, None);
        self
    }
}
