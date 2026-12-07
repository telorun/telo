//! Editor sessions, gated by the feature `sessions` both ways: what a target is wanted to run of each (the desired
//! item `session`), what it runs (`ObservedSession`), and what its machine honours for them (`SessionFacts`). No
//! Node twin.

use serde_json::{Map, Value};

use crate::bounds::{
    FRONT_EVENT_BYTES, PORTS, SESSION_AGENT_REASON_BYTES, SESSION_APPS, SESSION_EVENTS, SESSION_KEYS,
    SESSION_KEY_BYTES, SESSION_ORIGINS, SESSION_ROUTES, SETTINGS_BYTES,
};
use crate::common::{
    detail, environment_name, is_lowercase_hex, item_generation, timestamp, Resources, Runtime,
};
use crate::desired::{PortProtocol, SealedInputs};
use crate::shape::{
    count, integer, json, list, nullable, objects, of, optional, text, text_of, unions, word, words,
    Boolean, Text, MAX_SAFE_INTEGER,
};

/// The word of `features` both sides gate what this module adds by.
pub const SESSIONS_FEATURE: &str = "sessions";

/// How long a front lives at most, from its workload's creation as the store records it.
pub const FRONT_LIFETIME_SECONDS: u64 = 6 * 60 * 60;

words! {
    /// How a run's byte channel is made.
    pub enum IoMode {
        Tty = "tty",
        Streams = "streams",
    }

    /// Whether a run is to be live.
    pub enum RunState {
        Running = "running",
        Stopped = "stopped",
    }

    /// Whether a port is reached from outside its session.
    pub enum PortExposure {
        Network = "network",
        Local = "local",
    }

    /// How a session stands on the machine.
    pub enum SessionState {
        /// Its workload is being made or its front has not said hello yet.
        Starting = "starting",
        Running = "running",
        /// Runs nothing; its storage is kept.
        Suspended = "suspended",
        /// Its workload could not be made or ended by itself; its storage is kept.
        Failed = "failed",
        /// Removed with its storage: what an absent item asked.
        Absent = "absent",
    }

    /// Why the substrate does not give a session's agent to its front.
    pub enum SessionAgentProblem {
        /// No release it runs on can be had here.
        AgentRuntimeUnavailable = "agent_runtime_unavailable",
        /// Its slot cannot be made, its secrets do not open, or its front runs no agent.
        AgentStartFailed = "agent_start_failed",
    }

    /// How a session host stands in the machine's router.
    pub enum SessionRouteState {
        Pending = "pending",
        Programmed = "programmed",
        Unprogrammed = "unprogrammed",
    }
}

/// A session's id: a DNS label of letters and digits, the first label of its hosts.
pub(crate) fn session_id() -> Text {
    text_of("1 to 32 of a-z and 0-9", 32, |text| {
        !text.is_empty()
            && text
                .bytes()
                .all(|byte| matches!(byte, b'a'..=b'z' | b'0'..=b'9'))
    })
}

/// An application of a session: a DNS label.
fn app_name() -> Text {
    text_of(
        "1 to 63 of a-z, 0-9 and -, - neither first nor last",
        63,
        |text| {
            (1..=63).contains(&text.len())
                && !text.starts_with('-')
                && !text.ends_with('-')
                && text
                    .bytes()
                    .all(|byte| matches!(byte, b'a'..=b'z' | b'0'..=b'9' | b'-'))
        },
    )
}

fn run_id() -> Text {
    text_of("1 to 64 of A-Z, a-z, 0-9, _ and -", 64, |text| {
        !text.is_empty()
            && text
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
    })
}

/// A host name, never a wildcard.
fn host() -> Text {
    text_of("a lowercase host name", 255, |text| {
        text.split('.').all(|label| {
            (1..=63).contains(&label.len())
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|byte| matches!(byte, b'a'..=b'z' | b'0'..=b'9' | b'-'))
        })
    })
}

/// A scheme and an authority alone (`https://studio.example.com`, `tauri://localhost`).
fn origin() -> Text {
    text_of("a scheme, :// and an authority alone", 300, |text| {
        let Some((scheme, authority)) = text.split_once("://") else {
            return false;
        };
        scheme.starts_with(|letter: char| letter.is_ascii_lowercase())
            && scheme
                .bytes()
                .all(|byte| matches!(byte, b'a'..=b'z' | b'0'..=b'9' | b'+' | b'-' | b'.'))
            && !authority.is_empty()
            && !authority.contains(|letter: char| {
                letter.is_whitespace() || matches!(letter, '/' | '?' | '#' | '@')
            })
    })
}

fn application_protocol() -> Text {
    text_of("a-z first, then a-z, 0-9 and -", 64, |text| {
        text.starts_with(|letter: char| letter.is_ascii_lowercase())
            && text
                .bytes()
                .all(|byte| matches!(byte, b'a'..=b'z' | b'0'..=b'9' | b'-'))
    })
}

fn front_feature() -> Text {
    application_protocol()
}

objects! {
    /// A port an application of the session declares.
    pub struct SessionPort {
        port: u16 = "port", integer(1, 65_535);
        /// The application protocol: `http`, `https`, `grpc`, …
        protocol: String = "protocol", application_protocol();
        transport: PortProtocol = "transport", word();
        exposure: PortExposure = "exposure", word();
        /// The variable the port's number is supplied through.
        env: String = "env", environment_name();
        /// `<port>-<session id>.<base domain>`, where the router leads to it; null for a `local` port.
        host: Option<String> = "host", nullable(host());
    }

    /// The run an application is wanted to have, by its id.
    pub struct SessionRun {
        run_id: String = "runId", run_id();
        state: RunState = "state", word();
        io: IoMode = "io", word();
        /// The terminal's size under `tty`; both or neither.
        cols: Option<u16> = "cols", nullable(integer(1, 10_000));
        rows: Option<u16> = "rows", nullable(integer(1, 10_000));
        /// Its environment, sealed to the agent (`seal_session_inputs`, `SessionSealedFor::run`); null for none.
        env: Option<SealedInputs> = "env", nullable(of());
        /// How long a stop waits before it kills.
        grace_ms: u64 = "graceMs", integer(0, 3_600_000);
    }

    pub struct SessionApp {
        name: String = "name", app_name();
        /// The application's manifest, relative to the session directory.
        entry: String = "entry", text(1, 2048);
        ports: Vec<SessionPort> = "ports", list(PORTS, of());
        /// Null before its first run.
        run: Option<SessionRun> = "run", nullable(of());
        /// Grows by one for every reload asked; a rise is a reload now.
        reloads: u64 = "reloads", integer(0, MAX_SAFE_INTEGER);
        /// The telo it runs on, had through the control plane's mirror: the front's `command`.
        runtime: Runtime = "runtime", of();
    }

    /// The co-resident session agent: a Telo application run from a module reference beside the apps.
    pub struct SessionAgent {
        name: String = "name", app_name();
        port: u16 = "port", integer(1, 65_535);
        /// Where the router leads to it.
        host: String = "host", host();
        /// The variable its token is supplied through.
        token_env: String = "tokenEnv", environment_name();
        /// The variable the port it must listen on is supplied through.
        port_env: String = "portEnv", environment_name();
        /// What `telo run` is given.
        source: String = "source", text(1, 2048);
        /// Its environment in the clear, each value a string.
        env: Map<String, Value> = "env", json(SETTINGS_BYTES);
        /// Its secrets and its token, sealed to the agent (`SessionSealedFor::agent`).
        sealed: SealedInputs = "sealed", of();
        /// The telo it runs on.
        runtime: Runtime = "runtime", of();
    }

    /// What a front verifies access tokens and browser origins by.
    pub struct SessionAuthority {
        /// An access token's `iss`.
        issuer: String = "issuer", text(1, 2048);
        /// The control plane's public ES256 keys (JWK), republished on rotation.
        keys: Vec<Map<String, Value>> = "keys", list(SESSION_KEYS, json(SESSION_KEY_BYTES));
        /// Every admitted browser origin.
        origins: Vec<String> = "origins", list(SESSION_ORIGINS, origin());
    }

    pub struct PresentSession {
        session_id: String = "sessionId", session_id();
        generation: u64 = "generation", item_generation();
        /// The account an access token's `sub` must name.
        owner: String = "owner", text(1, 128);
        /// `sessionUrl`: the session origin, an access token's audience.
        origin: String = "origin", origin();
        /// The origin's host, where the router leads to the front.
        host: String = "host", host();
        /// When its workload was created, as the store records it: the front's lifetime counts from it.
        created_at: String = "createdAt", timestamp();
        /// Runs nothing, keeps its storage.
        suspended: bool = "suspended", Boolean;
        authority: SessionAuthority = "authority", of();
        /// The workspace-write budget of its front, per minute.
        reloads_per_minute: u32 = "reloadsPerMinute", integer(1, 100_000);
        apps: Vec<SessionApp> = "apps", list(SESSION_APPS, of());
        agent: Option<SessionAgent> = "agent", nullable(of());
    }

    /// Removed with its workload and storage.
    pub struct AbsentSession {
        session_id: String = "sessionId", session_id();
        generation: u64 = "generation", item_generation();
    }

    /// The front of a session, as it said hello.
    pub struct ObservedFront {
        generation: u64 = "generation", integer(1, MAX_SAFE_INTEGER);
        /// The route families it serves at the session origin; the `running` status's `sessionFeatures`.
        features: Vec<String> = "features", list(32, front_feature());
        /// Random per front process.
        instance: String = "instance", text_of("32 lowercase hex digits", 32, |text| is_lowercase_hex(text, 32));
        expires_at: String = "expiresAt", timestamp();
    }

    /// One event of the session's front, as the front protocol defines it (`app`, `run`, `ports`, `openUrl`).
    pub struct FrontEvent {
        seq: u64 = "seq", integer(1, MAX_SAFE_INTEGER);
        event: Map<String, Value> = "event", json(FRONT_EVENT_BYTES);
    }

    /// A host of the session in the machine's router.
    pub struct ObservedSessionRoute {
        host: String = "host", host();
        /// The port it leads to; null for the session origin.
        port: Option<u16> = "port", nullable(integer(1, 65_535));
        state: SessionRouteState = "state", word();
        /// Why it is not `programmed`; null otherwise.
        reason: Option<String> = "reason", nullable(detail());
    }

    /// Why the session's agent is not given to its front, while it is not.
    pub struct ObservedSessionAgent {
        code: SessionAgentProblem = "code", word();
        /// The agent's sentence, naming nothing of the machine.
        reason: String = "reason", text_of("1 to 1024 bytes", SESSION_AGENT_REASON_BYTES, |text| {
            !text.is_empty() && text.len() <= SESSION_AGENT_REASON_BYTES
        });
    }

    pub struct ObservedSession {
        session_id: String = "sessionId", session_id();
        /// Of the item it acted on last.
        generation: u64 = "generation", item_generation();
        state: SessionState = "state", word();
        /// Why it is `failed`; null otherwise.
        message: Option<String> = "message", nullable(detail());
        /// Null while no front said hello.
        front: Option<ObservedFront> = "front", nullable(of());
        /// The front's events of `front.instance` since the last report the control plane answered, in order.
        events: Vec<FrontEvent> = "events", list(SESSION_EVENTS, of());
        routes: Vec<ObservedSessionRoute> = "routes", list(SESSION_ROUTES, of());
        /// Present while the substrate does not give the agent the item names to the front; left out otherwise.
        #[serde(skip_serializing_if = "Option::is_none")]
        agent: Option<ObservedSessionAgent> = "agent", optional(of());
    }

    pub struct SessionUser {
        uid: u32 = "uid", integer(1, i64::from(u32::MAX));
        gid: u32 = "gid", integer(0, i64::from(u32::MAX));
    }

    pub struct SessionContainers {
        /// 0 for none.
        max: u64 = "max", count();
    }

    /// What the machine's `sessions` settings are, as far as its driver honours them; null for what it does not.
    pub struct SessionFacts {
        /// What each session is given, and what the control plane charges its admission for one.
        resources: Option<Resources> = "resources", nullable(of());
        containers: Option<SessionContainers> = "containers", nullable(of());
        user: Option<SessionUser> = "user", nullable(of());
    }
}

unions! {
    /// A session of the target. Strict: a guess is wrong.
    pub enum DesiredSession by "state" {
        Present(PresentSession) = "present",
        Absent(AbsentSession) = "absent",
    }
}

impl DesiredSession {
    pub fn id(&self) -> &str {
        match self {
            Self::Present(present) => &present.session_id,
            Self::Absent(absent) => &absent.session_id,
        }
    }

    pub fn generation(&self) -> u64 {
        match self {
            Self::Present(present) => present.generation,
            Self::Absent(absent) => absent.generation,
        }
    }
}
