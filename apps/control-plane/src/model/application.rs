//! What a prepared application declares: its inputs, its ports and its needs, as `closure.json` says. No
//! Node twin.

use std::collections::BTreeMap;

use serde::{Deserialize, Deserializer};
use serde_json::{Map, Value};

use super::rows::DeploymentRow;
use crate::error::Failure;

/// The module of the need types a telo host answers, as a needs report spells it.
const HOST_MODULE: &str = "Telo";

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct Inputs {
    pub variables: Vec<Input>,
    pub secrets: Vec<Input>,
    pub ports: Vec<Port>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Input {
    pub name: String,
    /// Empty where none is bound.
    #[serde(default)]
    pub env: String,
    #[serde(default)]
    pub required: bool,
    /// The configurations requiring it, where not every one does.
    pub required_when: Option<Value>,
    #[serde(default, deserialize_with = "stated")]
    pub default: Option<Value>,
    #[serde(default)]
    pub schema: Map<String, Value>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Port {
    pub name: String,
    #[serde(default)]
    pub env: String,
    #[serde(default, deserialize_with = "stated")]
    pub default: Option<Value>,
    /// What the port speaks (`http`, `dns`), never its transport.
    pub protocol: String,
    pub transport: Transport,
    pub exposure: Exposure,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Transport {
    Tcp,
    Udp,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Exposure {
    Network,
    Local,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct NeedsReport {
    pub needs: Vec<Need>,
    pub applications: Vec<ChildApplication>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Need {
    pub path: String,
    pub r#type: NeedType,
    #[serde(default)]
    pub parameters: Value,
    #[serde(default)]
    pub optional: bool,
    #[serde(default = "yes")]
    pub required: bool,
    pub required_when: Option<Value>,
    #[serde(default)]
    pub fields: BTreeMap<String, NeedField>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct NeedType {
    pub module: String,
    pub name: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct NeedField {
    pub env: String,
    #[serde(default)]
    pub required: bool,
    #[serde(default)]
    pub sensitive: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ChildApplication {
    pub path: String,
    #[serde(default)]
    pub needs: Vec<Need>,
    #[serde(default)]
    pub applications: Vec<ChildApplication>,
}

fn yes() -> bool {
    true
}

/// A member that is there, `null` included.
fn stated<'de, D: Deserializer<'de>>(source: D) -> Result<Option<Value>, D::Error> {
    Value::deserialize(source).map(Some)
}

/// What a need of a type the host answers itself is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HostNeed {
    Url,
    Pattern,
    Directory,
    Generated,
    /// A desktop host: the windows it opens are the machine's.
    Desktop,
}

impl Need {
    /// How the host answers it; `None` for a need whose values the environment sets.
    pub fn host_need(&self) -> Option<HostNeed> {
        if self.r#type.module != HOST_MODULE {
            return None;
        }
        match self.r#type.name.as_str() {
            "PublicUrl" => Some(HostNeed::Url),
            "PublicHostPattern" => Some(HostNeed::Pattern),
            "DurableDirectory" => Some(HostNeed::Directory),
            "GeneratedSecretKey" | "GeneratedPassword" => Some(HostNeed::Generated),
            "DesktopHost" => Some(HostNeed::Desktop),
            _ => None,
        }
    }

    pub fn parameter(&self, name: &str) -> Option<&str> {
        self.parameters.get(name)?.as_str()
    }

    pub fn flag(&self, name: &str) -> bool {
        self.parameters.get(name).and_then(Value::as_bool).unwrap_or(false)
    }
}

/// A public need of the application.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PublicNeed {
    pub need: String,
    pub pattern: bool,
    pub port: String,
    pub primary: bool,
    pub custom_domains: bool,
    /// The variable it is read from.
    pub env: String,
}

/// A durable directory of the application, or of one it runs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Directory {
    pub need: String,
    /// Where it is below the state directory.
    pub at: String,
    /// `single-writer` or `shared`.
    pub access: String,
    pub size_mib: i64,
}

#[derive(Debug, Clone, Default)]
pub struct Application {
    pub inputs: Inputs,
    pub report: NeedsReport,
}

impl Application {
    /// Reads the two documents; why one does not read, with nothing of it.
    pub fn read(inputs: Value, report: Value) -> Result<Self, String> {
        let refused = |what: &str, error: serde_json::Error| format!("{what} does not read: {error}");
        Ok(Self {
            inputs: serde_json::from_value(inputs).map_err(|error| refused("inputs", error))?,
            report: serde_json::from_value(report).map_err(|error| refused("needs", error))?,
        })
    }

    /// Of a deployment that was prepared.
    pub fn of(row: &DeploymentRow) -> Result<Option<Self>, Failure> {
        match (&row.inputs_json, &row.needs_json) {
            (Some(inputs), Some(needs)) => {
                let read = Self::read(serde_json::from_str(inputs)?, serde_json::from_str(needs)?);
                read.map(Some).map_err(Failure::internal)
            }
            _ => Ok(None),
        }
    }

    /// Its public needs, in the order they are declared; the main one alone is primary.
    pub fn public_needs(&self) -> Vec<PublicNeed> {
        let mut needs: Vec<PublicNeed> = Vec::new();
        for need in &self.report.needs {
            let pattern = match need.host_need() {
                Some(HostNeed::Url) => false,
                Some(HostNeed::Pattern) => true,
                _ => continue,
            };
            let field = if pattern { "pattern" } else { "url" };
            needs.push(PublicNeed {
                need: need.path.clone(),
                pattern,
                port: need.parameter("port").unwrap_or_default().to_owned(),
                primary: need.flag("primary") && !pattern,
                custom_domains: need.flag("customDomains"),
                env: need.fields.get(field).map(|field| field.env.clone()).unwrap_or_default(),
            });
        }
        if !needs.iter().any(|need| need.primary) {
            if let Some(first) = needs.iter_mut().find(|need| !need.pattern) {
                first.primary = true;
            }
        }
        needs
    }

    /// Whether it, or an application it runs, opens windows on its machine.
    pub fn is_desktop(&self) -> bool {
        fn any(needs: &[Need], children: &[ChildApplication]) -> bool {
            needs.iter().any(|need| need.host_need() == Some(HostNeed::Desktop))
                || children.iter().any(|child| any(&child.needs, &child.applications))
        }
        any(&self.report.needs, &self.report.applications)
    }

    pub fn directories(&self) -> Vec<Directory> {
        let mut found = Vec::new();
        directories(&self.report.needs, "", "", &mut found);
        children(&self.report.applications, "", "", &mut found);
        found
    }

    /// The port whose accepting connections is part of being healthy.
    pub fn main_port(&self) -> Option<String> {
        let needs = self.public_needs();
        let main = needs.iter().find(|need| need.primary).or_else(|| needs.first());
        let declared = |name: &String| self.inputs.ports.iter().any(|port| &port.name == name && port.is_exposed());
        let first = || self.inputs.ports.iter().find(|port| port.is_exposed()).map(|port| port.name.clone());
        main.map(|need| need.port.clone()).filter(declared).or_else(first)
    }
}

impl Port {
    pub fn is_tcp(&self) -> bool {
        self.transport == Transport::Tcp
    }

    /// A tcp port a network may reach; a `local` one is never exposed.
    pub fn is_exposed(&self) -> bool {
        self.is_tcp() && self.exposure == Exposure::Network
    }
}

fn directories(needs: &[Need], named: &str, below: &str, found: &mut Vec<Directory>) {
    for need in needs.iter().filter(|need| need.host_need() == Some(HostNeed::Directory)) {
        found.push(Directory {
            need: format!("{named}{}", need.path),
            at: format!("{below}needs/{}", need.path),
            access: need.parameter("access").unwrap_or("single-writer").to_owned(),
            size_mib: need.parameter("size").and_then(mib_of).unwrap_or(1024),
        });
    }
}

fn children(applications: &[ChildApplication], named: &str, below: &str, found: &mut Vec<Directory>) {
    for child in applications {
        let (named, below) = (format!("{named}{}.", child.path), format!("{below}apps/{}/", child.path));
        directories(&child.needs, &named, &below, found);
        children(&child.applications, &named, &below, found);
    }
}

/// `512Mi`, `5Gi` or `1Ti`.
fn mib_of(size: &str) -> Option<i64> {
    let (number, unit) = size.split_at_checked(size.len().checked_sub(2)?)?;
    let times = match unit {
        "Mi" => 1,
        "Gi" => 1024,
        "Ti" => 1024 * 1024,
        _ => return None,
    };
    number.parse::<i64>().ok()?.checked_mul(times)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn need(path: &str, kind: &str, parameters: Value) -> Value {
        json!({ "path": path, "type": { "module": "Telo", "name": kind }, "parameters": parameters, "fields": {} })
    }

    #[test]
    fn directories_are_found_wherever_an_application_has_them() {
        let directory = |path: &str, size: &str| need(path, "DurableDirectory", json!({ "size": size }));
        let report = json!({
            "needs": [directory("data", "2Gi"), directory("Orders.files", "512Mi"), need("site", "PublicUrl", json!({}))],
            "applications": [{
                "path": "Admin.web",
                "needs": [directory("uploads", "1Ti")],
                "applications": [{ "path": "jobs", "needs": [directory("queue", "1Gi")] }],
            }],
        });
        let application = Application::read(json!({}), report).unwrap();
        let found: Vec<_> = application.directories().into_iter().map(|one| (one.need, one.at, one.size_mib)).collect();
        let of = |need: &str, at: &str, size| (need.to_owned(), at.to_owned(), size);
        assert_eq!(
            found,
            [
                of("data", "needs/data", 2048),
                of("Orders.files", "needs/Orders.files", 512),
                of("Admin.web.uploads", "apps/Admin.web/needs/uploads", 1024 * 1024),
                of("Admin.web.jobs.queue", "apps/Admin.web/apps/jobs/needs/queue", 1024),
            ]
        );
    }

    #[test]
    fn a_udp_or_local_port_is_never_the_main_port() {
        let port = |name: &str, protocol: &str, transport: &str, exposure: &str| {
            json!({ "name": name, "env": name, "protocol": protocol, "transport": transport, "exposure": exposure })
        };
        let main = |ports: Vec<Value>| {
            Application::read(json!({ "ports": ports }), json!({})).unwrap().main_port()
        };
        let dns = port("dns", "dns", "udp", "network");
        assert_eq!(main(vec![dns.clone(), port("admin", "http", "tcp", "local"), port("web", "http", "tcp", "network")]), Some("web".into()));
        assert_eq!(main(vec![dns, port("admin", "http", "tcp", "local")]), None);
    }

    #[test]
    fn one_public_need_is_the_main_one() {
        let of = |needs: Vec<Value>| {
            let application = Application::read(json!({}), json!({ "needs": needs })).unwrap();
            application.public_needs().into_iter().filter(|need| need.primary).map(|need| need.need).collect::<Vec<_>>()
        };
        let url = |path: &str, primary| need(path, "PublicUrl", json!({ "port": "http", "primary": primary }));
        assert_eq!(of(vec![url("a", false), url("b", true)]), ["b"]);
        assert_eq!(of(vec![need("t", "PublicHostPattern", json!({})), url("a", false), url("b", false)]), ["a"]);
        assert!(of(vec![]).is_empty());
    }
}
