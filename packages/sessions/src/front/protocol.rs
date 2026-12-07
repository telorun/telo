//! The front protocol, generation 2: what an agent sends a session's front over
//! its control connection, validated strictly, and what the front answers.
//! Normative text: `specs/supervisor-protocol.md` Part B. No Node twin — the
//! crate runs where no runtime is (see the crate README).

use std::collections::BTreeMap;

use serde_json::{Map, Value};

use crate::slot::protocol::{IoMode, MAX_DIMENSION, MAX_GRACE_MS};

pub const GENERATION: u64 = 2;
pub const PATH: &str = "/v1/front";
/// The route families the front serves at the session origin, announced in `hello`.
pub const FEATURES: [&str; 3] = ["workspace", "io", "debug"];
/// The most apps one front drives.
pub const MAX_APPS: usize = 8;
/// The largest event seq a message may carry: what a JSON number holds exactly.
pub const MAX_SEQ: u64 = (1 << 53) - 1;

pub mod close_code {
    pub const PROTOCOL_ERROR: u16 = 4400;
    pub const TOKEN_MISSING: u16 = 4401;
    pub const TOKEN_INVALID: u16 = 4403;
    pub const ATTACH_TIMEOUT: u16 = 4408;
    pub const SUPERSEDED: u16 = 4409;
    pub const GENERATION_MISMATCH: u16 = 4426;
    pub const BACKLOGGED: u16 = 4429;
    pub const SHUTTING_DOWN: u16 = 1001;
}

/// An app container's slot supervisor, reached over the slot protocol.
#[derive(Clone, PartialEq, Eq)]
pub struct SlotAddress {
    /// `host:port` of its listener, as the front reaches it.
    pub address: String,
    /// Its `TELO_SUPERVISOR_TOKEN`.
    pub token: String,
}

impl std::fmt::Debug for SlotAddress {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SlotAddress").field("address", &self.address).field("token", &"<redacted>").finish()
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AppSpec {
    pub name: String,
    /// The app's entry manifest, relative to the workspace.
    pub entry: String,
    /// The telo executable and the arguments before `run`.
    pub command: Vec<String>,
    /// The loopback port its kernel's debug stream listens on.
    pub inspect_port: u16,
    /// Where its runs go: an app container's slot, or `None` for a slot in the front's own process.
    pub slot: Option<SlotAddress>,
}

/// The session's agent: one supervised process the front restarts.
#[derive(Clone, PartialEq, Eq)]
pub struct AgentSpec {
    pub name: String,
    /// The module reference it runs.
    pub source: String,
    /// The port it listens on in its slot, which the front tries to learn it answers.
    pub port: u16,
    /// The telo executable of its runtime and the arguments before `run`.
    pub command: Vec<String>,
    /// Its whole environment.
    pub env: BTreeMap<String, String>,
    pub slot: Option<SlotAddress>,
}

impl std::fmt::Debug for AgentSpec {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let names: Vec<&String> = self.env.keys().collect();
        f.debug_struct("AgentSpec")
            .field("name", &self.name)
            .field("source", &self.source)
            .field("port", &self.port)
            .field("command", &self.command)
            .field("env", &names)
            .field("slot", &self.slot)
            .finish()
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct DesiredState {
    pub session_id: String,
    pub owner: String,
    /// The session origin (`sessionUrl`).
    pub origin: String,
    pub issuer: String,
    pub keys: Vec<Value>,
    pub origins: Vec<String>,
    pub reloads_per_minute: u32,
    pub apps: Vec<AppSpec>,
    pub agent: Option<AgentSpec>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct RunOrder {
    pub app: String,
    pub run_id: String,
    pub env: BTreeMap<String, String>,
    pub io: IoMode,
    pub size: Option<(u16, u16)>,
}

#[derive(Clone, Debug, PartialEq)]
pub enum AgentMessage {
    Attach { last_seq: u64 },
    Desired(DesiredState),
    Run(RunOrder),
    Stop { app: String, run_id: String, grace_ms: u64 },
    Reload { app: String },
}

#[derive(Debug, PartialEq, Eq)]
pub enum Refusal {
    GenerationMismatch(u64),
    Invalid(String),
}

impl Refusal {
    pub fn close_code(&self) -> u16 {
        match self {
            Refusal::GenerationMismatch(_) => close_code::GENERATION_MISMATCH,
            Refusal::Invalid(_) => close_code::PROTOCOL_ERROR,
        }
    }

    pub fn reason(&self) -> String {
        match self {
            Refusal::GenerationMismatch(theirs) => format!("agent speaks generation {theirs}, front speaks {GENERATION}"),
            Refusal::Invalid(message) => message.clone(),
        }
    }
}

fn invalid(message: impl Into<String>) -> Refusal {
    Refusal::Invalid(message.into())
}

pub fn parse_agent_message(text: &str) -> Result<AgentMessage, Refusal> {
    let Ok(Value::Object(object)) = serde_json::from_str::<Value>(text) else {
        return Err(invalid("a control message is a JSON object"));
    };
    let kind = match object.get("type") {
        Some(Value::String(kind)) => kind.clone(),
        _ => return Err(invalid("a control message carries a string 'type'")),
    };
    let mut fields = Fields { kind: kind.clone(), object };
    let message = match kind.as_str() {
        "attach" => {
            let generation = fields.integer("generation", u64::MAX)?;
            if generation != GENERATION {
                return Err(Refusal::GenerationMismatch(generation));
            }
            AgentMessage::Attach { last_seq: fields.integer("lastSeq", MAX_SEQ)? }
        }
        "desired" => AgentMessage::Desired(fields.desired()?),
        "run" => {
            let app = fields.name("app")?;
            let run_id = fields.non_empty("runId")?;
            let env = fields.env("env")?;
            let io = match fields.string("io")?.as_str() {
                "tty" => IoMode::Tty,
                "streams" => IoMode::Streams,
                other => return Err(invalid(format!("'run.io' must be \"tty\" or \"streams\", got {other:?}"))),
            };
            let cols = fields.optional_dimension("cols")?;
            let rows = fields.optional_dimension("rows")?;
            let size = match (cols, rows) {
                (Some(cols), Some(rows)) => Some((cols, rows)),
                (None, None) => None,
                _ => return Err(invalid("'run.cols' and 'run.rows' come together")),
            };
            AgentMessage::Run(RunOrder { app, run_id, env, io, size })
        }
        "stop" => AgentMessage::Stop {
            app: fields.name("app")?,
            run_id: fields.non_empty("runId")?,
            grace_ms: fields.integer("graceMs", MAX_GRACE_MS)?,
        },
        "reload" => AgentMessage::Reload { app: fields.name("app")? },
        other => return Err(invalid(format!("unknown message type {other:?}"))),
    };
    fields.finish()?;
    Ok(message)
}

struct Fields {
    kind: String,
    object: Map<String, Value>,
}

impl Fields {
    fn required(&mut self, name: &str) -> Result<Value, Refusal> {
        self.object.remove(name).ok_or_else(|| invalid(format!("'{}' carries '{name}'", self.kind)))
    }

    fn string(&mut self, name: &str) -> Result<String, Refusal> {
        match self.required(name)? {
            Value::String(text) if !text.contains('\0') => Ok(text),
            _ => Err(invalid(format!("'{}.{name}' must be a string without NUL", self.kind))),
        }
    }

    fn non_empty(&mut self, name: &str) -> Result<String, Refusal> {
        let text = self.string(name)?;
        if text.is_empty() {
            return Err(invalid(format!("'{}.{name}' must not be empty", self.kind)));
        }
        Ok(text)
    }

    /// An app name: a DNS label.
    fn name(&mut self, name: &str) -> Result<String, Refusal> {
        let text = self.string(name)?;
        is_label(&text)
            .then_some(text)
            .ok_or_else(|| invalid(format!("'{}.{name}' must be a DNS label of at most 63 characters", self.kind)))
    }

    fn integer(&mut self, name: &str, max: u64) -> Result<u64, Refusal> {
        self.required(name)?
            .as_u64()
            .filter(|n| *n <= max)
            .ok_or_else(|| invalid(format!("'{}.{name}' must be an integer from 0 to {max}", self.kind)))
    }

    fn optional_dimension(&mut self, name: &str) -> Result<Option<u16>, Refusal> {
        match self.object.remove(name) {
            None => Ok(None),
            Some(value) => value
                .as_u64()
                .filter(|n| (1..=MAX_DIMENSION).contains(n))
                .map(|n| Some(n as u16))
                .ok_or_else(|| invalid(format!("'{}.{name}' must be an integer from 1 to {MAX_DIMENSION}", self.kind))),
        }
    }

    fn env(&mut self, member: &str) -> Result<BTreeMap<String, String>, Refusal> {
        let Value::Object(entries) = self.required(member)? else {
            return Err(invalid(format!("'{}.{member}' must be an object of strings", self.kind)));
        };
        let mut env = BTreeMap::new();
        for (name, value) in entries {
            if name.is_empty() || name.contains('=') || name.contains('\0') {
                return Err(invalid(format!("'{}.{member}' holds an invalid variable name {name:?}", self.kind)));
            }
            match value {
                Value::String(text) if !text.contains('\0') => {
                    env.insert(name, text);
                }
                _ => return Err(invalid(format!("'{}.{member}.{name}' must be a string without NUL", self.kind))),
            }
        }
        Ok(env)
    }

    /// An optional `slot`: `{ address, token }`.
    fn slot(&mut self) -> Result<Option<SlotAddress>, Refusal> {
        let Some(raw) = self.object.remove("slot") else { return Ok(None) };
        let kind = format!("{}.slot", self.kind);
        let Value::Object(object) = raw else { return Err(invalid(format!("'{kind}' must be an object"))) };
        let mut slot = Fields { kind: kind.clone(), object };
        let address = slot.non_empty("address")?;
        let token = slot.non_empty("token")?;
        slot.finish()?;
        if !is_slot_address(&address) {
            return Err(invalid(format!("'{kind}.address' must be host:port, the port from 1 to 65535")));
        }
        if !token.bytes().all(|byte| byte.is_ascii_graphic()) {
            return Err(invalid(format!("'{kind}.token' must be visible ASCII")));
        }
        Ok(Some(SlotAddress { address, token }))
    }

    /// `agent`: `null` or the session agent.
    fn agent(&mut self) -> Result<Option<AgentSpec>, Refusal> {
        let raw = self.required("agent")?;
        let object = match raw {
            Value::Null => return Ok(None),
            Value::Object(object) => object,
            _ => return Err(invalid("'desired.agent' must be null or an object")),
        };
        let mut agent = Fields { kind: "desired.agent".into(), object };
        let spec = AgentSpec {
            name: agent.name("name")?,
            source: agent.non_empty("source")?,
            port: agent.integer("port", u64::from(u16::MAX))? as u16,
            command: agent.strings("command")?,
            env: agent.env("env")?,
            slot: agent.slot()?,
        };
        agent.finish()?;
        if spec.command.is_empty() {
            return Err(invalid("'desired.agent.command' names the executable"));
        }
        if spec.port == 0 {
            return Err(invalid("'desired.agent.port' must be a port from 1 to 65535"));
        }
        Ok(Some(spec))
    }

    fn strings(&mut self, name: &str) -> Result<Vec<String>, Refusal> {
        let Value::Array(items) = self.required(name)? else {
            return Err(invalid(format!("'{}.{name}' must be an array of strings", self.kind)));
        };
        items
            .into_iter()
            .map(|item| match item {
                Value::String(text) if !text.is_empty() && !text.contains('\0') => Ok(text),
                _ => Err(invalid(format!("'{}.{name}' must hold non-empty strings", self.kind))),
            })
            .collect()
    }

    fn desired(&mut self) -> Result<DesiredState, Refusal> {
        let session_id = self.name("sessionId")?;
        let owner = self.non_empty("owner")?;
        let origin = self.non_empty("origin")?;
        if crate::front::identity::origin_and_path(&origin).as_deref() != Some(&format!("{origin}/")) {
            return Err(invalid("'desired.origin' must be an http(s) origin, with no path"));
        }
        let issuer = self.non_empty("issuer")?;
        let Value::Array(keys) = self.required("keys")? else {
            return Err(invalid("'desired.keys' must be an array of JWKs"));
        };
        if let Err(error) = crate::front::identity::issuer_keys(&keys) {
            return Err(invalid(format!("'desired.keys': {error}")));
        }
        let origins = self.strings("origins")?;
        let reloads_per_minute = self.integer("reloadsPerMinute", u64::from(u32::MAX))? as u32;
        if reloads_per_minute == 0 {
            return Err(invalid("'desired.reloadsPerMinute' must be at least 1"));
        }
        let Value::Array(raw_apps) = self.required("apps")? else {
            return Err(invalid("'desired.apps' must be an array"));
        };
        if raw_apps.len() > MAX_APPS {
            return Err(invalid(format!("'desired.apps' holds at most {MAX_APPS} apps")));
        }
        let mut apps: Vec<AppSpec> = Vec::new();
        for raw in raw_apps {
            let Value::Object(object) = raw else { return Err(invalid("'desired.apps' holds objects")) };
            let mut app = Fields { kind: "desired.apps[]".into(), object };
            let spec = AppSpec {
                name: app.name("name")?,
                entry: app.non_empty("entry")?,
                command: app.strings("command")?,
                inspect_port: app.integer("inspectPort", u64::from(u16::MAX))? as u16,
                slot: app.slot()?,
            };
            app.finish()?;
            if crate::front::workspace::normalize(&spec.entry).is_err() {
                return Err(invalid(format!("app '{}': 'entry' must name a file of the workspace", spec.name)));
            }
            if spec.command.is_empty() || spec.inspect_port == 0 {
                return Err(invalid(format!("app '{}': 'command' names the executable and 'inspectPort' a port", spec.name)));
            }
            if apps.iter().any(|other| other.name == spec.name) {
                return Err(invalid(format!("app '{}' is named twice", spec.name)));
            }
            apps.push(spec);
        }
        let agent = self.agent()?;
        Ok(DesiredState { session_id, owner, origin, issuer, keys, origins, reloads_per_minute, apps, agent })
    }

    fn finish(self) -> Result<(), Refusal> {
        match self.object.keys().find(|key| *key != "type") {
            None => Ok(()),
            Some(key) => Err(invalid(format!("'{}' has no field '{key}' in generation {GENERATION}", self.kind))),
        }
    }
}

/// `host:port`: an IP address (IPv6 in brackets) or a DNS name, and a port from 1 to 65535.
pub fn is_slot_address(text: &str) -> bool {
    if let Ok(address) = text.parse::<std::net::SocketAddr>() {
        return address.port() != 0;
    }
    let Some((host, port)) = text.rsplit_once(':') else { return false };
    let port_ok = !port.is_empty() && !port.starts_with('0') && port.parse::<u16>().is_ok_and(|port| port != 0);
    let host_ok = !host.is_empty()
        && host.len() <= 253
        && host.split('.').all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && label.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
                && !label.starts_with('-')
                && !label.ends_with('-')
        });
    port_ok && host_ok
}

pub fn is_label(text: &str) -> bool {
    !text.is_empty()
        && text.len() <= 63
        && text.bytes().all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
        && !text.starts_with('-')
        && !text.ends_with('-')
}
