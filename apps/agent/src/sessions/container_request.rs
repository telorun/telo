//! What a session may ask its container engine to create: a `POST /containers/create` body admitted field by field,
//! or the first field it may not have, named by its full path. Only the documented keys are taken, and `HostConfig`
//! only as one loopback binding with an engine-chosen port per exposed port — the shape a client asks for its
//! address in; nothing is published on any host, and inspect answers that binding with the address the session
//! reaches the container at. The agent's own label namespace is reserved beside the session label. No Node twin.

use std::collections::BTreeMap;

use serde_json::{Map, Value};

/// The label every container a session starts carries, valued with the session's id.
pub const SESSION_CONTAINER_LABEL: &str = "run.telo.session";

/// Labels of this prefix are the agent's own.
const AGENT_LABELS: &str = "deploy.telo.run/";

const ACCEPTED_KEYS: [&str; 8] = ["Image", "Cmd", "Entrypoint", "Env", "User", "ExposedPorts", "Labels", "HostConfig"];
const LOOPBACK: &str = "127.0.0.1";

/// A container a session asked for and the engine admitted.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ContainerSpec {
    pub image: String,
    /// Over the image's command.
    pub cmd: Option<Vec<String>>,
    /// Over the image's entrypoint.
    pub entrypoint: Option<Vec<String>>,
    /// `NAME=value` entries.
    pub env: Vec<String>,
    pub user: Option<String>,
    /// The tcp ports it listens on.
    pub ports: Vec<u16>,
    /// The session's own labels, and [`SESSION_CONTAINER_LABEL`].
    pub labels: BTreeMap<String, String>,
    /// The ports the session asked a binding for, which inspect answers.
    pub bound: Vec<u16>,
}

/// Why a body is refused: the field by its full path, and what it must be.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Refused {
    pub field: String,
    pub message: String,
}

fn refuse<T>(field: impl Into<String>, message: &str) -> Result<T, Refused> {
    Err(Refused { field: field.into(), message: message.to_owned() })
}

fn strings(value: Option<&Value>, field: &str) -> Result<Option<Vec<String>>, Refused> {
    let Some(value) = value else { return Ok(None) };
    let Some(items) = value.as_array() else { return refuse(field, "must be a list of strings") };
    let mut all = Vec::with_capacity(items.len());
    for (at, item) in items.iter().enumerate() {
        let Some(item) = item.as_str() else { return refuse(format!("{field}[{at}]"), "must be a string") };
        all.push(item.to_owned());
    }
    Ok(Some(all))
}

/// The port of `<port>/tcp`.
fn tcp_port(key: &str) -> Option<u16> {
    let digits = key.strip_suffix("/tcp")?;
    if digits.is_empty() || digits.len() > 5 || !digits.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    digits.parse::<u16>().ok().filter(|port| *port >= 1)
}

fn object<'a>(value: &'a Value, field: &str) -> Result<&'a Map<String, Value>, Refused> {
    value.as_object().map_or_else(|| refuse(field, "must be an object"), Ok)
}

/// Admits a create body for session `session_id`, or names the first field this engine does not run.
pub fn admit(body: &Value, session_id: &str) -> Result<ContainerSpec, Refused> {
    let Some(body) = body.as_object() else { return refuse("(body)", "must be a JSON object") };
    if let Some(key) = body.keys().find(|key| !ACCEPTED_KEYS.contains(&key.as_str())) {
        return refuse(key.as_str(), "is not accepted by this engine");
    }
    let image = match body.get("Image").and_then(Value::as_str) {
        Some(image) if !image.trim().is_empty() => image.to_owned(),
        _ => return refuse("Image", "must be a non-empty string"),
    };
    let cmd = strings(body.get("Cmd"), "Cmd")?;
    let entrypoint = strings(body.get("Entrypoint"), "Entrypoint")?;
    let env = strings(body.get("Env"), "Env")?.unwrap_or_default();
    if let Some(at) = env.iter().position(|entry| entry.find('=').is_none_or(|equals| equals == 0)) {
        return refuse(format!("Env[{at}]"), "must be NAME=value");
    }
    let user = match body.get("User") {
        None => None,
        Some(Value::String(user)) => Some(user.clone()).filter(|user| !user.is_empty()),
        Some(_) => return refuse("User", "must be a string"),
    };

    let mut ports = Vec::new();
    if let Some(exposed) = body.get("ExposedPorts") {
        for (key, value) in object(exposed, "ExposedPorts")? {
            let Some(port) = tcp_port(key) else {
                return refuse(format!("ExposedPorts.{key}"), "must name a tcp port as <port>/tcp");
            };
            if !value.as_object().is_some_and(Map::is_empty) {
                return refuse(format!("ExposedPorts.{key}"), "must be {}");
            }
            ports.push(port);
        }
    }

    let mut labels = BTreeMap::new();
    if let Some(given) = body.get("Labels") {
        for (key, value) in object(given, "Labels")? {
            if key == SESSION_CONTAINER_LABEL || key.starts_with(AGENT_LABELS) {
                return refuse(format!("Labels.{key}"), "is set by the agent");
            }
            let Some(value) = value.as_str() else { return refuse(format!("Labels.{key}"), "must be a string") };
            labels.insert(key.clone(), value.to_owned());
        }
    }
    labels.insert(SESSION_CONTAINER_LABEL.to_owned(), session_id.to_owned());

    let mut bound = Vec::new();
    if let Some(host) = body.get("HostConfig") {
        let host = object(host, "HostConfig")?;
        if let Some(key) = host.keys().find(|key| *key != "PortBindings") {
            return refuse(format!("HostConfig.{key}"), "is not accepted by this engine");
        }
        if let Some(bindings) = host.get("PortBindings") {
            for (key, value) in object(bindings, "HostConfig.PortBindings")? {
                let field = format!("HostConfig.PortBindings.{key}");
                let Some(port) = tcp_port(key).filter(|port| ports.contains(port)) else {
                    return refuse(field, "must name a port listed in ExposedPorts");
                };
                let Some([binding]) = value.as_array().map(Vec::as_slice) else {
                    return refuse(field, "must hold exactly one binding");
                };
                let Some(binding) = binding.as_object() else { return refuse(format!("{field}[0]"), "must be an object") };
                if let Some(name) = binding.keys().find(|name| !matches!(name.as_str(), "HostIp" | "HostPort")) {
                    return refuse(format!("{field}[0].{name}"), "is not accepted by this engine");
                }
                if binding.get("HostIp").and_then(Value::as_str) != Some(LOOPBACK) {
                    return refuse(format!("{field}[0].HostIp"), &format!("must be {LOOPBACK}"));
                }
                if binding.get("HostPort").is_some_and(|port| port.as_str() != Some("")) {
                    return refuse(
                        format!("{field}[0].HostPort"),
                        "must be empty: this engine binds no host port and answers the address in inspect",
                    );
                }
                bound.push(port);
            }
        }
    }

    Ok(ContainerSpec { image, cmd, entrypoint, env, user, ports, labels, bound })
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn refused(body: Value) -> (String, String) {
        let refused = admit(&body, "k3x9q2").unwrap_err();
        (refused.field, refused.message)
    }

    #[test]
    fn a_body_of_the_documented_keys_is_admitted_with_the_session_s_label_forced() {
        let body = json!({
            "Image": "postgres:16",
            "Cmd": ["postgres", "-c", "fsync=off"],
            "Env": ["POSTGRES_PASSWORD=secret"],
            "User": "999:999",
            "ExposedPorts": { "5432/tcp": {}, "8080/tcp": {} },
            "Labels": { "acme.role": "db" },
            "HostConfig": { "PortBindings": { "5432/tcp": [{ "HostIp": "127.0.0.1", "HostPort": "" }] } },
        });
        let spec = admit(&body, "k3x9q2").unwrap();
        assert_eq!(spec.image, "postgres:16");
        assert_eq!(spec.cmd.as_deref(), Some(&["postgres".to_owned(), "-c".to_owned(), "fsync=off".to_owned()][..]));
        assert_eq!((spec.entrypoint, spec.user.as_deref()), (None, Some("999:999")));
        assert_eq!((spec.ports, spec.bound), (vec![5432, 8080], vec![5432]));
        let labels: Vec<(&str, &str)> = spec.labels.iter().map(|(key, value)| (key.as_str(), value.as_str())).collect();
        assert_eq!(labels, [("acme.role", "db"), ("run.telo.session", "k3x9q2")]);
    }

    #[test]
    fn a_field_outside_the_whitelist_is_refused_by_its_full_path() {
        let refusals = [
            (json!([]), ("(body)", "must be a JSON object")),
            (json!({ "Image": "a", "Privileged": true }), ("Privileged", "is not accepted by this engine")),
            (json!({ "Image": " " }), ("Image", "must be a non-empty string")),
            (json!({ "Image": "a", "Cmd": ["ok", 1] }), ("Cmd[1]", "must be a string")),
            (json!({ "Image": "a", "Env": ["=x"] }), ("Env[0]", "must be NAME=value")),
            (json!({ "Image": "a", "User": 7 }), ("User", "must be a string")),
            (json!({ "Image": "a", "ExposedPorts": { "53/udp": {} } }), ("ExposedPorts.53/udp", "must name a tcp port as <port>/tcp")),
            (json!({ "Image": "a", "HostConfig": { "Binds": ["/:/host"] } }), ("HostConfig.Binds", "is not accepted by this engine")),
            (
                json!({ "Image": "a", "HostConfig": { "PortBindings": { "80/tcp": [{ "HostIp": "127.0.0.1" }] } } }),
                ("HostConfig.PortBindings.80/tcp", "must name a port listed in ExposedPorts"),
            ),
            (
                json!({ "Image": "a", "ExposedPorts": { "80/tcp": {} }, "HostConfig": { "PortBindings": { "80/tcp": [{ "HostIp": "0.0.0.0" }] } } }),
                ("HostConfig.PortBindings.80/tcp[0].HostIp", "must be 127.0.0.1"),
            ),
            (
                json!({ "Image": "a", "ExposedPorts": { "80/tcp": {} }, "HostConfig": { "PortBindings": { "80/tcp": [{ "HostIp": "127.0.0.1", "HostPort": "80" }] } } }),
                ("HostConfig.PortBindings.80/tcp[0].HostPort", "must be empty: this engine binds no host port and answers the address in inspect"),
            ),
        ];
        for (body, (field, message)) in refusals {
            assert_eq!(refused(body), (field.to_owned(), message.to_owned()));
        }
    }

    #[test]
    fn a_label_of_the_session_s_or_the_agent_s_own_is_refused() {
        for key in ["run.telo.session", "deploy.telo.run/session", "deploy.telo.run/role"] {
            let body = json!({ "Image": "a", "Labels": { key: "other" } });
            assert_eq!(refused(body), (format!("Labels.{key}"), "is set by the agent".to_owned()));
        }
    }
}
