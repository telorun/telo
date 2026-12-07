//! The runner protocol's request bodies a directory reads, held to their shapes in
//! `runner-protocol-schema.json` before anything they say is judged: every
//! failing member is named by its JSON pointer below `/body`. No Node twin — the
//! directory is linked by the control plane, which is Rust.

use std::collections::BTreeMap;

use serde_json::{Map, Value};

use super::Refusal;

/// `tcp` or `udp`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Transport {
    Tcp,
    Udp,
}

impl Transport {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Tcp => "tcp",
            Self::Udp => "udp",
        }
    }
}

/// Whether a port is reached from outside its session.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Exposure {
    Network,
    Local,
}

impl Exposure {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Network => "network",
            Self::Local => "local",
        }
    }
}

/// `tty` or `streams`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Io {
    Tty,
    Streams,
}

impl Io {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Tty => "tty",
            Self::Streams => "streams",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PortMapping {
    pub port: u16,
    /// The application protocol: an open token.
    pub protocol: String,
    pub transport: Transport,
    pub exposure: Exposure,
    /// The variable the port's number is supplied through.
    pub env: String,
    pub public_hosts: Option<Vec<String>>,
}

impl PortMapping {
    /// Routed beyond the session: a `network` `tcp` port.
    pub fn is_exposed_tcp(&self) -> bool {
        self.transport == Transport::Tcp && self.exposure == Exposure::Network
    }

    pub fn to_json(&self) -> Value {
        let mut port = serde_json::json!({
            "port": self.port, "protocol": self.protocol, "transport": self.transport.as_str(),
            "exposure": self.exposure.as_str(), "env": self.env,
        });
        if let Some(hosts) = &self.public_hosts {
            port["publicHosts"] = serde_json::json!(hosts);
        }
        port
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AppSpec {
    pub name: String,
    pub entry_relative_path: String,
    pub ports: Vec<PortMapping>,
    pub telo: Option<String>,
}

impl AppSpec {
    pub fn to_json(&self) -> Value {
        let mut app = serde_json::json!({
            "name": self.name, "entryRelativePath": self.entry_relative_path,
            "ports": self.ports.iter().map(PortMapping::to_json).collect::<Vec<_>>(),
        });
        if let Some(telo) = &self.telo {
            app["telo"] = Value::String(telo.clone());
        }
        app
    }

    /// An app as `to_json` wrote it, from a record.
    pub fn from_json(value: &Value) -> Option<Self> {
        let mut failures = Failures::default();
        let app = app_spec(value, "", &mut failures);
        failures.0.is_empty().then_some(app).flatten()
    }
}

/// `POST /v1/sessions`.
#[derive(Debug, Clone, PartialEq)]
pub struct CreateSession {
    pub workspace: String,
    pub agent: Option<String>,
    pub apps: Vec<AppSpec>,
    pub config: Map<String, Value>,
}

/// `PUT /v1/sessions/:id/agent`: a name, or null for none.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SetAgent {
    pub name: Option<String>,
}

/// `POST /v1/sessions/:id/apps/:app/run`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RunApp {
    pub env: BTreeMap<String, String>,
    pub io: Io,
    pub cols: Option<u16>,
    pub rows: Option<u16>,
}

/// What is wrong with a body, by pointer.
#[derive(Debug, Default)]
struct Failures(Vec<(String, String)>);

impl Failures {
    fn add(&mut self, pointer: &str, message: impl Into<String>) {
        self.0.push((pointer.to_owned(), message.into()));
    }

    fn done<T>(self, value: Option<T>) -> Result<T, Refusal> {
        match value {
            Some(value) if self.0.is_empty() => Ok(value),
            _ => Err(Refusal::validation_failed(self.0)),
        }
    }
}

fn pointer_token(name: &str) -> String {
    name.replace('~', "~0").replace('/', "~1")
}

/// An object holding `required`, and no member outside `allowed`.
fn object<'a>(
    value: &'a Value,
    at: &str,
    required: &[&str],
    allowed: &[&str],
    failures: &mut Failures,
) -> Option<&'a Map<String, Value>> {
    let Some(members) = value.as_object() else {
        failures.add(at, "must be an object");
        return None;
    };
    for name in required {
        if !members.contains_key(*name) {
            failures.add(&format!("{at}/{}", pointer_token(name)), "is required");
        }
    }
    for name in members.keys() {
        if !allowed.contains(&name.as_str()) {
            failures.add(
                &format!("{at}/{}", pointer_token(name)),
                "is not a member of this shape",
            );
        }
    }
    Some(members)
}

fn string(
    value: &Value,
    at: &str,
    least: usize,
    most: Option<usize>,
    failures: &mut Failures,
) -> Option<String> {
    let Some(text) = value.as_str() else {
        failures.add(at, "must be a string");
        return None;
    };
    let length = text.chars().count();
    if length < least {
        failures.add(at, format!("must hold at least {least} characters"));
        return None;
    }
    if most.is_some_and(|most| length > most) {
        failures.add(
            at,
            format!("must hold at most {} characters", most.unwrap_or_default()),
        );
        return None;
    }
    Some(text.to_owned())
}

fn integer(value: &Value, at: &str, least: i64, most: i64, failures: &mut Failures) -> Option<i64> {
    match value.as_i64() {
        Some(number) if (least..=most).contains(&number) => Some(number),
        Some(_) => {
            failures.add(at, format!("must be from {least} to {most}"));
            None
        }
        None => {
            failures.add(at, "must be an integer");
            None
        }
    }
}

fn one_of<T: Copy>(
    value: &Value,
    at: &str,
    words: &[(&str, T)],
    failures: &mut Failures,
) -> Option<T> {
    let found = value
        .as_str()
        .and_then(|text| words.iter().find(|(word, _)| *word == text));
    if found.is_none() {
        let names: Vec<&str> = words.iter().map(|(word, _)| *word).collect();
        failures.add(at, format!("must be one of {}", names.join(", ")));
    }
    found.map(|(_, read)| *read)
}

/// `^[A-Za-z_][A-Za-z0-9_]*$`, at most 255.
pub fn is_env_name(text: &str) -> bool {
    text.len() <= 255
        && text.starts_with(|letter: char| letter.is_ascii_alphabetic() || letter == '_')
        && text
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
}

fn is_protocol(text: &str) -> bool {
    text.starts_with(|letter: char| letter.is_ascii_lowercase())
        && text
            .bytes()
            .all(|byte| matches!(byte, b'a'..=b'z' | b'0'..=b'9' | b'-'))
}

fn port_mapping(value: &Value, at: &str, failures: &mut Failures) -> Option<PortMapping> {
    let allowed = [
        "port",
        "protocol",
        "transport",
        "exposure",
        "env",
        "publicHosts",
    ];
    let members = object(value, at, &allowed[..5], &allowed, failures)?;
    let member = |name: &str| members.get(name);
    let port =
        member("port").and_then(|value| integer(value, &format!("{at}/port"), 1, 65_535, failures));
    let protocol = member("protocol").and_then(|value| {
        let read = string(value, &format!("{at}/protocol"), 1, None, failures)?;
        if !is_protocol(&read) {
            failures.add(&format!("{at}/protocol"), "must match ^[a-z][a-z0-9-]*$");
            return None;
        }
        Some(read)
    });
    let transports = [("tcp", Transport::Tcp), ("udp", Transport::Udp)];
    let transport = member("transport")
        .and_then(|value| one_of(value, &format!("{at}/transport"), &transports, failures));
    let exposures = [("network", Exposure::Network), ("local", Exposure::Local)];
    let exposure = member("exposure")
        .and_then(|value| one_of(value, &format!("{at}/exposure"), &exposures, failures));
    let env = member("env").and_then(|value| {
        let read = string(value, &format!("{at}/env"), 1, Some(255), failures)?;
        if !is_env_name(&read) {
            failures.add(&format!("{at}/env"), "must match ^[A-Za-z_][A-Za-z0-9_]*$");
            return None;
        }
        Some(read)
    });
    let public_hosts = match member("publicHosts") {
        None => Some(None),
        Some(Value::Array(hosts)) => {
            let mut read = Vec::new();
            for (index, host) in hosts.iter().enumerate() {
                read.extend(string(
                    host,
                    &format!("{at}/publicHosts/{index}"),
                    0,
                    None,
                    failures,
                ));
            }
            Some(Some(read))
        }
        Some(_) => {
            failures.add(&format!("{at}/publicHosts"), "must be an array");
            None
        }
    };
    Some(PortMapping {
        port: u16::try_from(port?).ok()?,
        protocol: protocol?,
        transport: transport?,
        exposure: exposure?,
        env: env?,
        public_hosts: public_hosts?,
    })
}

fn app_spec(value: &Value, at: &str, failures: &mut Failures) -> Option<AppSpec> {
    let allowed = ["name", "entryRelativePath", "ports", "telo"];
    let members = object(value, at, &allowed[..2], &allowed, failures)?;
    let name = members
        .get("name")
        .and_then(|value| string(value, &format!("{at}/name"), 1, Some(63), failures));
    let entry = members
        .get("entryRelativePath")
        .and_then(|value| string(value, &format!("{at}/entryRelativePath"), 1, None, failures));
    let ports = match members.get("ports") {
        None => Some(Vec::new()),
        Some(Value::Array(ports)) => {
            let read: Vec<_> = ports
                .iter()
                .enumerate()
                .map(|(index, port)| port_mapping(port, &format!("{at}/ports/{index}"), failures))
                .collect();
            read.into_iter().collect()
        }
        Some(_) => {
            failures.add(&format!("{at}/ports"), "must be an array");
            None
        }
    };
    let telo = match members.get("telo") {
        None => Some(None),
        Some(value) => string(value, &format!("{at}/telo"), 1, None, failures).map(Some),
    };
    Some(AppSpec {
        name: name?,
        entry_relative_path: entry?,
        ports: ports?,
        telo: telo?,
    })
}

fn apps(value: Option<&Value>, at: &str, failures: &mut Failures) -> Option<Vec<AppSpec>> {
    match value? {
        Value::Array(apps) => {
            let read: Vec<_> = apps
                .iter()
                .enumerate()
                .map(|(index, app)| app_spec(app, &format!("{at}/{index}"), failures))
                .collect();
            read.into_iter().collect()
        }
        _ => {
            failures.add(at, "must be an array");
            None
        }
    }
}

pub fn read_create_session(body: &Value) -> Result<CreateSession, Refusal> {
    let mut failures = Failures::default();
    let allowed = ["workspace", "agent", "apps", "config"];
    let read = object(body, "/body", &allowed[..1], &allowed, &mut failures).and_then(|members| {
        if !members.contains_key("apps") {
            failures.add("/body/apps", "is required");
        }
        let workspace = members
            .get("workspace")
            .and_then(|value| string(value, "/body/workspace", 1, Some(512), &mut failures));
        let agent = match members.get("agent") {
            None => Some(None),
            Some(value) => string(value, "/body/agent", 1, None, &mut failures).map(Some),
        };
        let apps = apps(members.get("apps"), "/body/apps", &mut failures);
        let config = match members.get("config") {
            None => Some(Map::new()),
            Some(Value::Object(config)) => Some(config.clone()),
            Some(_) => {
                failures.add("/body/config", "must be an object");
                None
            }
        };
        Some(CreateSession {
            workspace: workspace?,
            agent: agent?,
            apps: apps?,
            config: config?,
        })
    });
    failures.done(read)
}

pub fn read_set_apps(body: &Value) -> Result<Vec<AppSpec>, Refusal> {
    let mut failures = Failures::default();
    let read = object(body, "/body", &["apps"], &["apps"], &mut failures)
        .and_then(|members| apps(members.get("apps"), "/body/apps", &mut failures));
    failures.done(read)
}

pub fn read_set_agent(body: &Value) -> Result<SetAgent, Refusal> {
    let mut failures = Failures::default();
    let read =
        object(body, "/body", &["name"], &["name"], &mut failures).and_then(
            |members| match members.get("name")? {
                Value::Null => Some(SetAgent { name: None }),
                value => string(value, "/body/name", 1, None, &mut failures)
                    .map(|name| SetAgent { name: Some(name) }),
            },
        );
    failures.done(read)
}

pub fn read_run_app(body: &Value) -> Result<RunApp, Refusal> {
    let mut failures = Failures::default();
    let allowed = ["env", "io", "cols", "rows"];
    let read = object(body, "/body", &allowed[..2], &allowed, &mut failures).and_then(|members| {
        let env = match members.get("env") {
            None => None,
            Some(Value::Object(env)) => {
                let mut read = BTreeMap::new();
                for (name, value) in env {
                    let at = format!("/body/env/{}", pointer_token(name));
                    read.extend(
                        string(value, &at, 0, None, &mut failures)
                            .map(|value| (name.clone(), value)),
                    );
                }
                Some(read)
            }
            Some(_) => {
                failures.add("/body/env", "must be an object");
                None
            }
        };
        let modes = [("tty", Io::Tty), ("streams", Io::Streams)];
        let io = members
            .get("io")
            .and_then(|value| one_of(value, "/body/io", &modes, &mut failures));
        let mut size = |name: &str| match members.get(name) {
            None => Some(None),
            Some(value) => integer(value, &format!("/body/{name}"), 1, 10_000, &mut failures)
                .and_then(|number| u16::try_from(number).ok())
                .map(Some),
        };
        let (cols, rows) = (size("cols"), size("rows"));
        Some(RunApp {
            env: env?,
            io: io?,
            cols: cols?,
            rows: rows?,
        })
    });
    failures.done(read)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn pointers(refusal: Refusal) -> Vec<String> {
        assert_eq!((refusal.status, refusal.code), (400, "validation_failed"));
        refusal
            .errors
            .into_iter()
            .map(|(pointer, _)| pointer)
            .collect()
    }

    #[test]
    fn every_failing_member_is_named_by_its_pointer_before_meaning_is_judged() {
        let body = json!({
            "workspace": "", "future": 1,
            "apps": [{ "name": "shop", "entryRelativePath": "telo.yaml",
                       "ports": [{ "port": 8080, "protocol": "http", "transport": "tcp", "exposure": "network" }] },
                     { "name": "BAD NAME", "entryRelativePath": "x.yaml", "ports": [{ "port": 0, "protocol": "Http",
                       "transport": "sctp", "exposure": "network", "env": "1X" }] }],
        });
        let mut found = pointers(read_create_session(&body).unwrap_err());
        found.sort();
        assert_eq!(
            found,
            [
                "/body/apps/0/ports/0/env",
                "/body/apps/1/ports/0/env",
                "/body/apps/1/ports/0/port",
                "/body/apps/1/ports/0/protocol",
                "/body/apps/1/ports/0/transport",
                "/body/future",
                "/body/workspace",
            ]
        );
        assert_eq!(
            pointers(read_create_session(&json!([])).unwrap_err()),
            ["/body"]
        );
    }

    #[test]
    fn a_well_shaped_body_reads_whole() {
        let body = json!({ "workspace": "shop", "apps": [{ "name": "shop", "entryRelativePath": "telo.yaml",
            "ports": [{ "port": 8080, "protocol": "http", "transport": "tcp", "exposure": "network", "env": "PORT" }] }] });
        let read = read_create_session(&body).unwrap();
        assert_eq!(read.apps[0].ports[0].env, "PORT");
        assert_eq!(
            AppSpec::from_json(&read.apps[0].to_json()),
            Some(read.apps[0].clone())
        );
        let run =
            read_run_app(&json!({ "env": { "A": "1" }, "io": "tty", "cols": 80, "rows": 24 }))
                .unwrap();
        assert_eq!((run.io, run.cols, run.rows), (Io::Tty, Some(80), Some(24)));
        assert_eq!(
            pointers(read_run_app(&json!({ "env": { "A": 1 }, "io": "pty" })).unwrap_err()),
            ["/body/env/A", "/body/io"]
        );
        assert_eq!(
            read_set_agent(&json!({ "name": null })).unwrap(),
            SetAgent { name: None }
        );
    }
}
