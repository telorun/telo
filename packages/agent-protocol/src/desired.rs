//! What a target is wanted to run. No Node twin.

use crate::bounds::{
    CERTIFICATES_BYTES, CIPHERTEXT_CHARACTERS, CONTROL_PLANE_HOSTS, DESIRED_ITEMS, GRANTS, HOLD_SECONDS, MOUNTS, PORTS, REPLICAS, RETAINED,
    ROUTES, ROUTING_ADDRESSES, SETTINGS_BYTES, TAILED_INSTANCES, VALUE_CHARACTERS, VARIABLES,
};
use crate::common::{
    base64url, commit, digest, endpoint, environment_name, features, host_name, host_or_address, host_pattern, id, instance_label, ip_address,
    is_lowercase_hex, item_generation, mount_point, need_path, port_name, slug, timestamp, volume_access,
    ClosurePlatform, ClosureReference, EdgeEndpoint, EnvironmentNames, Resources, Runtime, Timeouts, Trigger,
    VolumeAccess,
};
use crate::edge_intermediate::EdgeIntermediate;
use crate::enroll::SealingKey;
use crate::sessions::DesiredSession;
use crate::shares::DesiredShare;
use crate::shape::{
    counted, integer, json, list, nullable, objects, of, optional, text, text_of, unions, word, words, Boolean, Text,
    MAX_SAFE_INTEGER,
};

/// The feature word of `controlPlaneHosts`: the control plane sends the member only to an agent whose features
/// hold it, and answers the word only to such an agent.
pub const CONTROL_PLANE_HOSTS_FEATURE: &str = "controlPlaneHosts";

words! {
    /// What says a document is this contract's.
    pub enum Protocol {
        TeloAgent = "telo-deploy-agent",
    }

    pub enum PortProtocol {
        Tcp = "tcp",
        Udp = "udp",
    }

    pub enum RouteUse {
        Address = "address",
        Extra = "extra",
        _ => Other
    }

    pub enum Grant {
        Prepare = "prepare",
        _ => Other
    }

    /// How an agent moves to another release.
    pub enum UpdatePolicy {
        Automatic = "automatic",
        Manual = "manual",
    }

    /// Which side of a volume copy a machine is.
    pub enum CopyRole {
        Send = "send",
        Receive = "receive",
    }

    /// What kind of item a removal names.
    pub enum DesiredKind {
        Environment = "environment",
        Volume = "volume",
        Preparation = "preparation",
        LogTail = "logTail",
        Check = "check",
        Forward = "forward",
        /// Feature `sessions`.
        Session = "session",
        /// Feature `shares`.
        Share = "share",
    }
}

fn removal_id() -> Text {
    text_of("an id, or a session's or share's", 69, |text| {
        telorun_deploy_protocol::is_id(text)
            || (text.len() <= 32 && !text.is_empty() && text.bytes().all(|byte| matches!(byte, b'a'..=b'z' | b'0'..=b'9')))
    })
}

fn reference() -> Text {
    text_of("an oci:// reference without @ and #", 1024, |text| {
        text.strip_prefix("oci://").is_some_and(|rest| {
            !rest.is_empty() && !rest.contains(|letter: char| letter.is_whitespace() || letter == '@' || letter == '#')
        })
    })
}

fn pin() -> Text {
    text_of("sha256- and 64 lowercase hex digits", 71, |text| {
        text.strip_prefix("sha256-").is_some_and(|hex| is_lowercase_hex(hex, 64))
    })
}

objects! {
    /// Values sealed to the agent's key (`seal_inputs`).
    pub struct SealedInputs {
        enc: String = "enc", base64url(64);
        ciphertext: String = "ciphertext", base64url(CIPHERTEXT_CHARACTERS);
    }

    pub struct ValueSource {
        value: String = "value", text(0, VALUE_CHARACTERS);
    }

    pub struct PortSource {
        port: String = "port", port_name();
    }

    /// One variable of an instance's environment, and where its value comes from.
    pub struct EnvironmentVariable {
        name: String = "name", environment_name();
        source: VariableSource = "source", of();
        /// The need it supplies a field of, null for a variable.
        need: Option<String> = "need", nullable(need_path());
    }

    /// A port the application declares; the number is what it listens on inside its instance.
    pub struct ApplicationPort {
        name: String = "name", port_name();
        port: u16 = "port", integer(1, 65_535);
        protocol: PortProtocol = "protocol", word();
    }

    /// Where a volume is in an instance: a directory below its state directory.
    pub struct VolumeMount {
        volume_id: String = "volumeId", id();
        /// `needs/<need path>`, or `apps/<application path>/needs/<need path>` of a child application.
        at: String = "at", mount_point();
        access: VolumeAccess = "access", volume_access();
    }

    pub struct DeployedApplication {
        name: String = "name", text(1, 256);
        version: Option<String> = "version", nullable(text(0, 256));
    }

    /// Values of the host's own, set where they are not null.
    pub struct HostValues {
        public_url_template: Option<String> = "publicUrlTemplate", nullable(text(0, 2048));
        public_url_secondary_template: Option<String> = "publicUrlSecondaryTemplate", nullable(text(0, 2048));
    }

    /// Where a version's source came from, as the deploy protocol's `Provenance` says it; null for what the
    /// client did not say.
    pub struct Provenance {
        /// With no credential.
        repository: Option<String> = "repository", nullable(text(0, 2048));
        commit: Option<String> = "commit", nullable(commit());
        /// The Application's workspace-relative path.
        path: Option<String> = "path", nullable(text(1, 1024));
        dirty: bool = "dirty", Boolean;
        /// Null exactly when `commit` is.
        git_ignored_files: Option<u64> = "gitIgnoredFiles", nullable(integer(0, MAX_SAFE_INTEGER));
    }

    /// The deployment at another host one copies, as the deploy protocol's `Origin` says it.
    pub struct Origin {
        address: String = "address", text(1, 2048);
        deployment_id: String = "deploymentId", id();
        stage: Option<String> = "stage", nullable(slug());
    }

    /// One deployment of an environment: everything needed to run it, fixed for its life.
    pub struct Deployment {
        id: String = "id", id();
        trigger: Trigger = "trigger", word();
        application: DeployedApplication = "application", of();
        closure: ClosureReference = "closure", of();
        /// What the closure is prepared from.
        version: PreparedVersion = "version", of();
        /// What the control plane recorded of the version's source, carried for a restored control plane and
        /// never read by the agent; null where it recorded none.
        provenance: Option<Provenance> = "provenance", nullable(of());
        /// What the control plane recorded of the deployment it copies, carried likewise; null for none.
        origin: Option<Origin> = "origin", nullable(of());
        platform: ClosurePlatform = "platform", of();
        runtime: Runtime = "runtime", of();
        /// What `telo run` is given: a path in the closure, or an `oci://` reference.
        entry: String = "entry", text(1, 2048);
        ports: Vec<ApplicationPort> = "ports", list(PORTS, of());
        /// The port whose accepting connections is part of being healthy; null for an application
        /// without one.
        main_port: Option<String> = "mainPort", nullable(port_name());
        environment: Vec<EnvironmentVariable> = "environment", list(VARIABLES, of());
        /// Null exactly when no variable comes from them.
        inputs: Option<SealedInputs> = "inputs", nullable(of());
        host_values: HostValues = "hostValues", of();
        mounts: Vec<VolumeMount> = "mounts", list(MOUNTS, of());
        resources: Resources = "resources", of();
        timeouts: Timeouts = "timeouts", of();
    }

    /// A version kept without running: an environment's previous healthy one.
    pub struct RetainedVersion {
        deployment_id: String = "deploymentId", id();
        closure: ClosureReference = "closure", of();
        runtime: Runtime = "runtime", of();
    }

    pub struct HostAddress {
        host: String = "host", host_pattern();
    }

    pub struct PortAddress {
        port: u16 = "port", integer(1, 65_535);
    }

    /// A public address and what answers it.
    pub struct Route {
        need: String = "need", need_path();
        port: String = "port", port_name();
        at: RouteAddress = "at", of();
        r#use: RouteUse = "use", word();
        certificate: CertificatePolicy = "certificate", of();
        /// The machines whose `X-Forwarded-For` is believed at this address, a forwarding one's own: empty
        /// normally.
        forwarded_from: Vec<String> = "forwardedFrom", list(ROUTING_ADDRESSES, ip_address());
        /// Raised to have the address's certificate tried again now; 0 normally.
        certificate_attempt: u64 = "certificateAttempt", integer(0, MAX_SAFE_INTEGER);
    }

    pub struct PresentEnvironment {
        environment_id: String = "environmentId", id();
        generation: u64 = "generation", item_generation();
        names: EnvironmentNames = "names", of();
        /// What serves, or is to; null before the first one is prepared.
        deployment: Option<Deployment> = "deployment", nullable(of());
        retained: Vec<RetainedVersion> = "retained", list(RETAINED, of());
        replicas: u32 = "replicas", integer(1, REPLICAS);
        /// Runs nothing and keeps everything.
        suspended: bool = "suspended", Boolean;
        routes: Vec<Route> = "routes", list(ROUTES, of());
        /// How long requests wait while a `single-writer` directory changes hands.
        hold_seconds: u64 = "holdSeconds", integer(0, HOLD_SECONDS);
    }

    pub struct AbsentEnvironment {
        environment_id: String = "environmentId", id();
        generation: u64 = "generation", item_generation();
        /// Destroy its volumes and records now; otherwise the volumes stay until each is absent itself.
        purge: bool = "purge", Boolean;
        /// The target it is bound to now where it is absent because it runs there; null where it stopped here.
        /// Carried back as it is, and never acted on.
        moved_to_target_id: Option<String> = "movedToTargetId", nullable(id());
    }

    /// An address one machine answers for an environment that runs on another, and where it is sent.
    pub struct ForwardRoute {
        /// What this machine answers, as its own route did.
        at: RouteAddress = "at", of();
        /// A host: sent to the edge with that host; a port: to the edge's host at that port.
        to: RouteAddress = "to", of();
        /// How this machine has the certificate of `at`.
        certificate: CertificatePolicy = "certificate", of();
    }

    /// An environment's addresses this machine answers by handing each request to another machine's edge.
    pub struct PresentForward {
        environment_id: String = "environmentId", id();
        generation: u64 = "generation", item_generation();
        edge: EdgeEndpoint = "edge", endpoint();
        /// None while the edge is only asked whether it is reached.
        routes: Vec<ForwardRoute> = "routes", list(ROUTES, of());
    }

    pub struct AbsentForward {
        environment_id: String = "environmentId", id();
        generation: u64 = "generation", item_generation();
    }

    /// A volume's files copied to or from another machine, round after round, through the control plane.
    pub struct VolumeCopy {
        id: String = "id", id();
        role: CopyRole = "role", word();
        /// The round asked for; a later one sends what changed since the base the receiver holds.
        round: u64 = "round", integer(1, MAX_SAFE_INTEGER);
        /// The last round: sent once nothing that mounts the volume runs, and started from once verified.
        r#final: bool = "final", Boolean;
    }

    pub struct PresentVolume {
        volume_id: String = "volumeId", id();
        generation: u64 = "generation", item_generation();
        environment_id: String = "environmentId", id();
        /// Null while detached.
        need: Option<String> = "need", nullable(need_path());
        access: VolumeAccess = "access", volume_access();
        size_mib: u64 = "sizeMiB", integer(1, MAX_SAFE_INTEGER);
        /// A storage offering the agent reported; null for its default.
        offering: Option<String> = "offering", nullable(text(1, 64));
        /// Null where nothing is copied.
        copy: Option<VolumeCopy> = "copy", nullable(of());
    }

    pub struct AbsentVolume {
        volume_id: String = "volumeId", id();
        generation: u64 = "generation", item_generation();
    }

    pub struct ArchiveVersion {
        digest: String = "digest", digest();
    }

    /// A source archive, built into an application archive by deploy contract generation 2.
    pub struct SourceVersion {
        digest: String = "digest", digest();
    }

    pub struct OciVersion {
        r#ref: String = "ref", reference();
        digest: String = "digest", digest();
        /// The pin of the published `telo.yaml`.
        pin: String = "pin", pin();
    }

    pub struct PresentPreparation {
        id: String = "id", id();
        generation: u64 = "generation", item_generation();
        /// The closure's key (`closure_key`).
        key: String = "key", digest();
        /// Grows with every agent the work is given to; the store refuses a lower one than it has seen.
        fencing_token: u64 = "fencingToken", integer(1, MAX_SAFE_INTEGER);
        version: PreparedVersion = "version", of();
        runtime: Runtime = "runtime", of();
        platform: ClosurePlatform = "platform", of();
        /// The deploy contract generation the runtime is asked by.
        contract: u64 = "contract", integer(1, MAX_SAFE_INTEGER);
        /// For an archive, its index's entry; for a source, its source index's entry.
        entry: String = "entry", text(1, 2048);
    }

    /// Not wanted any more.
    pub struct AbsentItem {
        id: String = "id", id();
        generation: u64 = "generation", item_generation();
    }

    pub struct PresentLogTail {
        id: String = "id", id();
        generation: u64 = "generation", item_generation();
        environment_id: String = "environmentId", id();
        follow: bool = "follow", Boolean;
        since: Option<String> = "since", nullable(timestamp());
        until: Option<String> = "until", nullable(timestamp());
        /// Lines of backlog per instance; null for every one the bounds admit.
        tail: Option<u64> = "tail", nullable(integer(0, 100_000));
        /// Labels; null for every instance.
        instances: Option<Vec<String>> = "instances", nullable(list(TAILED_INSTANCES, instance_label()));
        min_severity: Option<u8> = "minSeverity", nullable(integer(1, 24));
        /// Text a line must hold, compared without case.
        query: Option<String> = "query", nullable(text(1, 1024));
        expires_at: String = "expiresAt", timestamp();
    }

    /// A check of the machine or cluster somebody asked for.
    pub struct CheckRequest {
        id: String = "id", id();
        generation: u64 = "generation", item_generation();
        requested_at: String = "requestedAt", timestamp();
    }

    pub struct TargetSettings {
        generation: u64 = "generation", item_generation();
        /// What the agent's driver reported a schema of; a bound of the agent's own configuration wins.
        values: serde_json::Map<String, serde_json::Value> = "values", json(SETTINGS_BYTES);
        grants: Vec<Grant> = "grants", list(GRANTS, word());
    }

    /// The release an agent moves itself to: the control plane's own.
    pub struct AgentRelease {
        version: String = "version", text(1, 128);
        /// Read through the registry API with `ns` of its registry; its two envelopes are verified
        /// before anything else.
        reference: String = "reference", text(1, 512);
        update: UpdatePolicy = "update", word();
    }

    /// The scan from the start that an answer is part of, where it is one.
    pub struct Listing {
        /// The last answer of the scan: an item it did not name is unlisted.
        complete: bool = "complete", Boolean;
    }

    /// Everything the control plane put on a machine, removed: asked of an agent in the desired state, and said
    /// done in its report.
    pub struct Teardown {
        /// Its volumes and its identity go too.
        purge: bool = "purge", Boolean;
    }

    /// An item that is no longer listed.
    pub struct Removed {
        kind: DesiredKind = "kind", word();
        /// An id, or a session's for kind `session` and a share's for kind `share`.
        id: String = "id", removal_id();
    }

    /// One answer of what the control plane wants of a target: the items that changed after `after`, in the
    /// order they changed, each whole.
    pub struct Desired {
        protocol: Protocol = "protocol", word();
        generation: u64 = "generation", integer(1, MAX_SAFE_INTEGER);
        /// What the next `after` names; a revision where `more` is false.
        cursor: String = "cursor", text(1, 256);
        /// The next answer is to be asked for at once, from `cursor`.
        more: bool = "more", Boolean;
        /// Set where the answer is part of a scan from the start.
        listing: Option<Listing> = "listing", nullable(of());
        /// Items no longer listed.
        removed: Vec<Removed> = "removed", counted(DESIRED_ITEMS, of());
        /// What the control plane reads in a request beyond the generation.
        features: Vec<String> = "features", features();
        /// Certificates (PEM) the control plane's address is verified by; null where public authorities
        /// vouch for it. Read over a connection that was verified, they are trusted from then on.
        control_plane_ca: Option<String> = "controlPlaneCa", nullable(text(1, CERTIFICATES_BYTES));
        /// What an agent seals the inputs it holds to, for a control plane restored from a backup.
        control_plane_sealing_key: SealingKey = "controlPlaneSealingKey", of();
        release: Option<AgentRelease> = "release", nullable(of());
        settings: TargetSettings = "settings", of();
        /// Set where the agent is to remove everything the control plane put on its machine, itself included;
        /// nothing else of the answer is applied.
        teardown: Option<Teardown> = "teardown", nullable(of());
        deployments: Vec<DesiredEnvironment> = "deployments", counted(DESIRED_ITEMS, of());
        volumes: Vec<DesiredVolume> = "volumes", counted(DESIRED_ITEMS, of());
        preparations: Vec<Preparation> = "preparations", counted(DESIRED_ITEMS, of());
        log_tails: Vec<LogTail> = "logTails", counted(DESIRED_ITEMS, of());
        checks: Vec<CheckRequest> = "checks", counted(DESIRED_ITEMS, of());
        /// Applied after volumes and before environments: a forward's route outranks an environment's at the same
        /// address.
        forwards: Vec<DesiredForward> = "forwards", counted(DESIRED_ITEMS, of());
        /// The base domain session and share hosts are made under, the target's default: the agent judges its
        /// capabilities `sessions` and `shares` for it. Left out where the target has none, or the agent reads
        /// neither sessions nor shares.
        #[serde(skip_serializing_if = "Option::is_none")]
        session_base_domain: Option<String> = "sessionBaseDomain", optional(host_pattern());
        /// Editor sessions, sent only to an agent whose features hold `sessions`.
        #[serde(skip_serializing_if = "Option::is_none")]
        sessions: Option<Vec<DesiredSession>> = "sessions", optional(counted(DESIRED_ITEMS, of()));
        /// Shares, sent only to an agent whose features hold `shares`.
        #[serde(skip_serializing_if = "Option::is_none")]
        shares: Option<Vec<DesiredShare>> = "shares", optional(counted(DESIRED_ITEMS, of()));
        /// The intermediate of the authority tokens name that the agent's edge issues from for the target's base
        /// domains. Left out where there is none, or the agent did not ask for one (feature `edgeIntermediate`).
        #[serde(skip_serializing_if = "Option::is_none")]
        edge_intermediate: Option<EdgeIntermediate> = "edgeIntermediate", optional(of());
        /// `<label>.<default base domain>`, the label the target was given once for life: the host at which a
        /// driver whose edge is a routing layer answers another machine's edge (`facts.edge`). Left out where the
        /// target has no default base domain.
        #[serde(skip_serializing_if = "Option::is_none")]
        edge_host: Option<String> = "edgeHost", optional(host_name());
        /// The hosts the control plane itself is answered at — its own, and its Studio's where that is another —
        /// which the agent of the control plane's own target leads to the control plane. Sent only to that agent,
        /// and only where its features hold `controlPlaneHosts`.
        #[serde(skip_serializing_if = "Option::is_none")]
        control_plane_hosts: Option<Vec<String>> = "controlPlaneHosts", optional(list(CONTROL_PLANE_HOSTS, host_or_address()));
    }
}

impl OciVersion {
    /// The version as `telo` is given it, `<ref>@<digest>#sha256-<base64url>`: the pin written as a Telo
    /// reference writes one. `None` for a pin that is not `sha256-` and 64 hex digits.
    pub fn reference(&self) -> Option<String> {
        let hex = self.pin.strip_prefix("sha256-").filter(|hex| is_lowercase_hex(hex, 64))?;
        let bytes: Vec<u8> =
            (0..64).step_by(2).map(|at| u8::from_str_radix(&hex[at..at + 2], 16).ok()).collect::<Option<_>>()?;
        Some(format!("{}@{}#sha256-{}", self.r#ref, self.digest, telorun_deploy_protocol::encode_base64url(&bytes)))
    }
}

unions! {
    pub enum VariableSource by "from" {
        /// The sealed inputs, under the variable's name.
        Sealed = "sealed",
        /// Here: an address, a public value.
        Value(ValueSource) = "value",
        /// The number the agent gives that port.
        Port(PortSource) = "port",
    }

    /// How a host's certificate is had. The rest is the machine's own configuration: the challenge, a DNS
    /// provider, a certificate that covers the host.
    pub enum CertificatePolicy by "type" {
        Acme = "acme",
        /// The machine's own CA.
        Internal = "internal",
        /// The proxy the operator runs in front.
        External = "external",
        _ => Other
    }

    pub enum RouteAddress by "type" {
        Host(HostAddress) = "host",
        /// On a target without a domain, a port of the machine.
        Port(PortAddress) = "port",
        _ => Other
    }

    /// An environment of the target. One left out is left alone; only `absent` removes.
    pub enum DesiredEnvironment by "state" {
        Present(PresentEnvironment) = "present",
        Absent(AbsentEnvironment) = "absent",
    }

    /// A volume of the target. It outlives its environment, and a moved one keeps its id and its files.
    pub enum DesiredVolume by "state" {
        Present(PresentVolume) = "present",
        /// Deleted with its data.
        Absent(AbsentVolume) = "absent",
    }

    /// What is prepared, as a closure's key names it. A source is built, not prepared: its result is an
    /// application archive (`PUT /builds/{key}`), sent only to an agent whose features hold `sources`.
    pub enum PreparedVersion by "type" {
        Archive(ArchiveVersion) = "archive",
        Oci(OciVersion) = "oci",
        Source(SourceVersion) = "source",
    }

    /// A closure to make, for an agent holding the `prepare` grant.
    pub enum Preparation by "state" {
        Present(PresentPreparation) = "present",
        Absent(AbsentItem) = "absent",
    }

    /// Addresses of an environment that runs elsewhere, answered here and handed on. Strict: a guess is wrong.
    pub enum DesiredForward by "state" {
        Present(PresentForward) = "present",
        Absent(AbsentForward) = "absent",
    }

    /// Output to send, until it is absent or expires.
    pub enum LogTail by "state" {
        Present(PresentLogTail) = "present",
        Absent(AbsentItem) = "absent",
    }
}
