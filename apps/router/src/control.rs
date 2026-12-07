//! The control protocol: one JSON message a line, the agent's `table` and `change`, the router's
//! `hello`, `applied` and `refused`. `README.md` is the reference, `vectors/control.json` pins it.

use std::collections::HashSet;

use serde_json::{Map, Value};

use crate::bounds::{CONTROL_GENERATION, CONTROL_MESSAGE_BYTES};
use crate::routes::{route_host, upstream, Route, Routes};

/// What the router says first on every connection. Every line the router writes leads with `type`.
pub fn hello() -> String {
    format!(r#"{{"type":"hello","generation":{CONTROL_GENERATION}}}"#)
}

/// One connection's conversation: its first message must be a whole `table`.
#[derive(Debug)]
pub struct Conversation<'a> {
    routes: &'a Routes,
    tabled: bool,
}

/// Why a message is refused.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Refusal {
    pub revision: Option<u64>,
    pub code: &'static str,
    pub message: String,
    pub pointer: String,
}

impl Refusal {
    fn invalid(revision: Option<u64>, pointer: impl Into<String>, message: impl Into<String>) -> Self {
        Self { revision, code: "invalid", message: message.into(), pointer: pointer.into() }
    }

    fn line(&self) -> String {
        let revision = self.revision.map_or_else(|| "null".to_owned(), |revision| revision.to_string());
        format!(
            r#"{{"type":"refused","revision":{revision},"code":{},"message":{},"pointer":{}}}"#,
            Value::from(self.code),
            Value::from(self.message.as_str()),
            Value::from(self.pointer.as_str()),
        )
    }
}

enum Message {
    Table { revision: u64, routes: Vec<Route> },
    Change { revision: u64, set: Vec<Route>, remove: Vec<String> },
}

impl<'a> Conversation<'a> {
    pub fn new(routes: &'a Routes) -> Self {
        Self { routes, tabled: false }
    }

    /// Applies one line and answers `applied` or `refused`. A refused message changes nothing.
    pub fn answer(&mut self, line: &[u8]) -> String {
        match self.apply(line) {
            Ok(revision) => format!(r#"{{"type":"applied","revision":{revision}}}"#),
            Err(refusal) => refusal.line(),
        }
    }

    fn apply(&mut self, line: &[u8]) -> Result<u64, Refusal> {
        match parse(line)? {
            Message::Table { revision, routes } => {
                self.routes.replace(Some(revision), routes);
                self.tabled = true;
                Ok(revision)
            }
            Message::Change { revision, .. } if !self.tabled => Err(Refusal {
                revision: Some(revision),
                code: "table_required",
                message: "The first message on a connection is the whole table.".to_owned(),
                pointer: String::new(),
            }),
            Message::Change { revision, set, remove } => {
                self.routes.change(revision, set, remove);
                Ok(revision)
            }
        }
    }
}

/// The answer to a line longer than [`CONTROL_MESSAGE_BYTES`], which was skipped.
pub fn too_long() -> String {
    Refusal::invalid(None, "", format!("A message is longer than {CONTROL_MESSAGE_BYTES} bytes.")).line()
}

fn parse(line: &[u8]) -> Result<Message, Refusal> {
    let value: Value = serde_json::from_slice(line)
        .map_err(|error| Refusal::invalid(None, "", format!("A message is not JSON: {error}.")))?;
    let Value::Object(object) = value else {
        return Err(Refusal::invalid(None, "", "A message is a JSON object."));
    };
    let Some(revision) = object.get("revision").and_then(Value::as_u64) else {
        return Err(Refusal::invalid(None, "/revision", "`revision` is a non-negative integer."));
    };
    let fail = |pointer: &str, message: &str| Refusal::invalid(Some(revision), pointer, message);
    let kind = object.get("type").and_then(Value::as_str);
    let members: &[&str] = match kind {
        Some("table") => &["type", "revision", "routes"],
        Some("change") => &["type", "revision", "set", "remove"],
        _ => return Err(fail("/type", "`type` is `table` or `change`.")),
    };
    if let Some(unknown) = object.keys().find(|key| !members.contains(&key.as_str())) {
        return Err(fail(&pointer(&[unknown]), &format!("`{unknown}` is not a member of a `{}`.", kind.unwrap_or_default())));
    }
    if kind == Some("table") {
        let routes = routes(&object, "routes", revision)?;
        return Ok(Message::Table { revision, routes });
    }
    let set = routes(&object, "set", revision)?;
    let Some(Value::Array(removed)) = object.get("remove") else {
        return Err(fail("/remove", "`remove` is an array of hosts."));
    };
    let setting: HashSet<&str> = set.iter().map(|route| route.host.as_str()).collect();
    let mut remove = Vec::with_capacity(removed.len());
    let mut seen = HashSet::new();
    for (at, host) in removed.iter().enumerate() {
        let at = pointer(&["remove", &at.to_string()]);
        let Some(host) = host.as_str().and_then(route_host) else {
            return Err(fail(&at, "A host is a DNS name with no port."));
        };
        if setting.contains(host.as_str()) {
            return Err(fail(&at, "A host is both set and removed."));
        }
        if !seen.insert(host.clone()) {
            return Err(fail(&at, "A host is removed twice."));
        }
        remove.push(host);
    }
    Ok(Message::Change { revision, set, remove })
}

/// The table a predecessor hands over: `{ revision, routes }`, its revision `null` before any table.
#[cfg(unix)]
pub(crate) fn handed_routes(line: &[u8]) -> Result<(Option<u64>, Vec<Route>), String> {
    let value: Value = serde_json::from_slice(line).map_err(|error| error.to_string())?;
    let Value::Object(object) = value else { return Err("it is not an object".to_owned()) };
    let revision = match object.get("revision") {
        Some(Value::Null) => None,
        Some(revision) => Some(revision.as_u64().ok_or("its revision is not a non-negative integer")?),
        None => return Err("it has no revision".to_owned()),
    };
    let routes = routes(&object, "routes", revision.unwrap_or_default())
        .map_err(|refusal| format!("{} ({})", refusal.message, refusal.pointer))?;
    Ok((revision, routes))
}

/// The routes under `member`, each host once.
fn routes(object: &Map<String, Value>, member: &str, revision: u64) -> Result<Vec<Route>, Refusal> {
    let fail = |pointer: String, message: &str| Refusal::invalid(Some(revision), pointer, message);
    let Some(Value::Array(listed)) = object.get(member) else {
        return Err(fail(pointer(&[member]), &format!("`{member}` is an array of routes.")));
    };
    let mut routes = Vec::with_capacity(listed.len());
    let mut seen = HashSet::with_capacity(listed.len());
    for (at, route) in listed.iter().enumerate() {
        let at = at.to_string();
        let Value::Object(route) = route else {
            return Err(fail(pointer(&[member, &at]), "A route is an object of `host` and `upstream`."));
        };
        if let Some(unknown) = route.keys().find(|key| !matches!(key.as_str(), "host" | "upstream")) {
            return Err(fail(pointer(&[member, &at, unknown]), &format!("`{unknown}` is not a member of a route.")));
        }
        let Some(host) = route.get("host").and_then(Value::as_str).and_then(route_host) else {
            return Err(fail(pointer(&[member, &at, "host"]), "A host is a DNS name with no port."));
        };
        let Some(upstream) = route.get("upstream").and_then(Value::as_str).and_then(upstream) else {
            return Err(fail(
                pointer(&[member, &at, "upstream"]),
                "An upstream is an IP address and a port: `a.b.c.d:port` or `[v6]:port`.",
            ));
        };
        if !seen.insert(host.clone()) {
            return Err(fail(pointer(&[member, &at, "host"]), "A host is routed twice."));
        }
        routes.push(Route { host, upstream });
    }
    Ok(routes)
}

/// A JSON pointer (RFC 6901) to `tokens`.
fn pointer(tokens: &[&str]) -> String {
    tokens.iter().map(|token| format!("/{}", token.replace('~', "~0").replace('/', "~1"))).collect()
}
