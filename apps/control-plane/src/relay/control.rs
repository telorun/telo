//! The tunnel's control messages (`telo-share-2`, `packages/share-tunnel/specs/tunnel-protocol.md` § 3): one JSON
//! object per text message, closed, read as the relay judges what the client sends. The Node twin of the codec is
//! `@telorun/share-tunnel`'s `control-messages.ts`; this is the relay's half alone.

use std::collections::BTreeSet;

use serde_json::{Map, Value};

/// The largest integer a JSON number holds exactly.
const SAFE_INTEGER: u64 = (1 << 53) - 1;

/// One entry of `ports`: a `ports:` key, its number, and the secondary hosts announced for it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AnnouncedPort {
    pub name: String,
    pub port: u16,
    pub hosts: Vec<String>,
}

/// What the client sends.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ClientMessage {
    Hello { epoch: Option<i64> },
    Ports { ports: Vec<AnnouncedPort> },
    Auth { access_token: String, proof: String },
}

/// Reads a text message the client sent; the error says why it closes the tunnel `4400`.
pub fn read_client_message(text: &str) -> Result<ClientMessage, String> {
    let value: Value = serde_json::from_str(text).map_err(|error| format!("not JSON: {error}"))?;
    let Value::Object(object) = value else { return Err("not a JSON object".to_owned()) };
    let Some(kind) = object.get("type").and_then(Value::as_str).map(str::to_owned) else {
        return Err("no string 'type'".to_owned());
    };
    match kind.as_str() {
        "hello" => {
            exact_fields(&object, &kind, &["type", "epoch"])?;
            let epoch = match &object["epoch"] {
                Value::Null => None,
                value => Some(safe_integer(value).ok_or("hello.epoch must be a non-negative integer")?),
            };
            Ok(ClientMessage::Hello { epoch })
        }
        "ports" => {
            exact_fields(&object, &kind, &["type", "ports"])?;
            Ok(ClientMessage::Ports { ports: ports_field(&object["ports"])? })
        }
        "auth" => {
            exact_fields(&object, &kind, &["type", "accessToken", "proof"])?;
            Ok(ClientMessage::Auth {
                access_token: non_empty(&object["accessToken"], "auth.accessToken")?,
                proof: non_empty(&object["proof"], "auth.proof")?,
            })
        }
        other => Err(format!("'{other}' is not a message the client sends")),
    }
}

/// The relay's `hello`.
pub fn relay_hello(epoch: i64) -> String {
    format!(r#"{{"type":"hello","epoch":{epoch}}}"#)
}

/// The relay's `nonce`: the DPoP nonce the client's next proofs carry (`tunnel-protocol.md` § 3, `NQCHAR` only).
pub fn relay_nonce(nonce: &str) -> String {
    serde_json::json!({ "type": "nonce", "nonce": nonce }).to_string()
}

fn exact_fields(object: &Map<String, Value>, kind: &str, fields: &[&str]) -> Result<(), String> {
    if let Some(key) = object.keys().find(|key| !fields.contains(&key.as_str())) {
        return Err(format!("'{kind}' has no field '{key}'"));
    }
    match fields.iter().find(|field| !object.contains_key(**field)) {
        Some(field) => Err(format!("'{kind}' needs '{field}'")),
        None => Ok(()),
    }
}

/// A non-negative integer a JSON number holds exactly, as JSON reads it: `1.0` is `1`.
fn safe_integer(value: &Value) -> Option<i64> {
    if let Some(integer) = value.as_u64() {
        return (integer <= SAFE_INTEGER).then(|| i64::try_from(integer).ok()).flatten();
    }
    let float = value.as_f64()?;
    (float >= 0.0 && float.fract() == 0.0 && float <= SAFE_INTEGER as f64).then_some(float as i64)
}

fn non_empty(value: &Value, path: &str) -> Result<String, String> {
    match value.as_str() {
        Some(text) if !text.is_empty() => Ok(text.to_owned()),
        _ => Err(format!("{path} must be a non-empty string")),
    }
}

fn ports_field(value: &Value) -> Result<Vec<AnnouncedPort>, String> {
    let Some(entries) = value.as_array() else { return Err("ports.ports must be a list".to_owned()) };
    let (mut names, mut hosts_seen) = (BTreeSet::new(), BTreeSet::new());
    let mut ports = Vec::with_capacity(entries.len());
    for (index, entry) in entries.iter().enumerate() {
        let path = format!("ports.ports[{index}]");
        let Some(entry) = entry.as_object() else { return Err(format!("{path} must be an object")) };
        if let Some(key) = entry.keys().find(|key| !matches!(key.as_str(), "name" | "port" | "hosts")) {
            return Err(format!("{path} has no field '{key}'"));
        }
        let name = non_empty(entry.get("name").unwrap_or(&Value::Null), &format!("{path}.name"))?;
        let port = entry
            .get("port")
            .and_then(safe_integer)
            .and_then(|port| u16::try_from(port).ok())
            .filter(|port| *port >= 1)
            .ok_or_else(|| format!("{path}.port must be an integer from 1 to 65535"))?;
        let Some(listed) = entry.get("hosts").and_then(Value::as_array) else {
            return Err(format!("{path}.hosts must be a list"));
        };
        let mut hosts = Vec::with_capacity(listed.len());
        for (at, host) in listed.iter().enumerate() {
            let host = non_empty(host, &format!("{path}.hosts[{at}]"))?;
            if !hosts_seen.insert(host.clone()) {
                return Err(format!("{path}.hosts[{at}] '{host}' is listed twice"));
            }
            hosts.push(host);
        }
        if !names.insert(name.clone()) {
            return Err(format!("{path}.name '{name}' is listed twice"));
        }
        ports.push(AnnouncedPort { name, port, hosts });
    }
    Ok(ports)
}

