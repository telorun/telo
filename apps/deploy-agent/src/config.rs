//! The machine's own configuration: what the control plane cannot change. Nothing of it is required. No
//! Node twin.

use std::collections::BTreeMap;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::path::{Path, PathBuf};

use serde::Deserialize;
use serde_json::{Map, Number, Value};
use telo_deploy_agent_protocol::{Grant, MachineLimits};
use telorun_deploy_protocol::SchemaNode;
use yaml_rust2::{Yaml, YamlLoader};

use crate::bounds::{CONFIG_BYTES, NETWORK_POOL, PROXY_MEMORY_MIB};
use crate::error::Refusal;
use crate::files::read_bounded;
use crate::machine::subnets::Subnet;

pub const CONFIG_FILE: &str = "/etc/telo-deploy-agent/config.yaml";
pub const CONFIG_VARIABLE: &str = "TELO_DEPLOY_AGENT_CONFIG";
pub const CONFIG_SCHEMA: &str = include_str!("../config-schema.json");

#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Config {
    pub control_plane: Option<LocalControlPlane>,
    /// What the target's settings cannot exceed, told as it is (`facts.limits`).
    pub limits: Option<MachineLimits>,
    pub network: Network,
    pub proxy: Proxy,
    pub update: Update,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct LocalControlPlane {
    pub host: String,
    pub upstream: PathBuf,
}

impl LocalControlPlane {
    /// Its host alone, and the port where its address names one.
    pub fn site(&self) -> (&str, Option<u16>) {
        match self.host.rsplit_once(':') {
            Some((host, port)) if !host.contains(':') || host.ends_with(']') => match port.parse() {
                Ok(port) => (unbracketed(host), Some(port)),
                Err(_) => (&self.host, None),
            },
            _ => (unbracketed(&self.host), None),
        }
    }

    /// Where it keeps its authority, beside the directory of its socket.
    pub fn authority(&self) -> Option<PathBuf> {
        Some(self.upstream.parent()?.parent()?.join("ca"))
    }
}

fn unbracketed(host: &str) -> &str {
    host.strip_prefix('[').and_then(|host| host.strip_suffix(']')).unwrap_or(host)
}

/// Whether the agent moves itself to the control plane's release.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Update {
    #[default]
    Automatic,
    Manual,
}

/// What answers the machine's public addresses.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Proxy {
    pub behind: Option<Behind>,
    #[serde(rename = "memoryMiB")]
    pub memory_mib: u64,
    pub acme: Acme,
    pub certificates: Vec<Certificate>,
}

impl Default for Proxy {
    fn default() -> Self {
        Self { behind: None, memory_mib: PROXY_MEMORY_MIB, acme: Acme::default(), certificates: Vec::new() }
    }
}

/// Behind a proxy of the operator's own: one plain listener, and no certificate.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Behind {
    pub listen: SocketAddr,
    /// Whose `X-Forwarded-*` is believed.
    pub trusted_proxies: Vec<IpRange>,
}

impl Default for Behind {
    fn default() -> Self {
        Self { listen: SocketAddr::new(Ipv4Addr::LOCALHOST.into(), BEHIND_PORT), trusted_proxies: Vec::new() }
    }
}

const BEHIND_PORT: u16 = 8080;
const LOOPBACK: [&str; 2] = ["127.0.0.0/8", "::1/128"];

impl Behind {
    /// Those named; on loopback, loopback's own where none is.
    pub fn trusted(&self) -> Vec<String> {
        match self.trusted_proxies.is_empty() {
            true => LOOPBACK.map(str::to_owned).to_vec(),
            false => self.trusted_proxies.iter().map(IpRange::to_string).collect(),
        }
    }
}

/// How certificates of the public authorities are had: another directory than Let's Encrypt's, whom it
/// writes to, and whom that directory is verified by.
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Acme {
    pub directory: Option<String>,
    pub email: Option<String>,
    pub ca_file: Option<PathBuf>,
}

/// A certificate of the operator's own for some hosts, from one of two places.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct Certificate {
    pub hosts: Vec<String>,
    pub files: Option<CertificateFiles>,
    pub dns: Option<DnsChallenge>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct CertificateFiles {
    pub certificate: PathBuf,
    pub key: PathBuf,
}

/// The DNS provider its records are kept at, and what the ACME client is told of it.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct DnsChallenge {
    pub provider: String,
    #[serde(default)]
    pub environment: BTreeMap<String, String>,
}

/// Addresses, as a CIDR range or one alone.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(try_from = "String")]
pub struct IpRange {
    address: IpAddr,
    bits: u8,
}

impl TryFrom<String> for IpRange {
    type Error = String;

    fn try_from(text: String) -> Result<Self, String> {
        let no_range = || format!("{text} is no address and no CIDR range");
        let (address, bits) = match text.split_once('/') {
            Some((address, bits)) => (address, Some(bits.parse::<u8>().map_err(|_| no_range())?)),
            None => (text.as_str(), None),
        };
        let address: IpAddr = address.parse().map_err(|_| no_range())?;
        let most = if address.is_ipv4() { 32 } else { 128 };
        match bits.unwrap_or(most) {
            bits if bits <= most => Ok(Self { address, bits }),
            _ => Err(no_range()),
        }
    }
}

impl std::fmt::Display for IpRange {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}/{}", self.address, self.bits)
    }
}

impl IpRange {
    /// Whether an address of `subnet` is in it.
    fn overlaps(&self, subnet: &Subnet) -> bool {
        let range = match self.address {
            IpAddr::V4(address) => Subnet::new(address, self.bits),
            // IPv4 addresses, as IPv6 writes them.
            IpAddr::V6(address) => match address.to_ipv4_mapped() {
                Some(address) => Subnet::new(address, self.bits.saturating_sub(96)),
                None if self.bits == 0 => return true,
                None => return false,
            },
        };
        range.is_ok_and(|range| range.overlaps(subnet))
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(default)]
pub struct Network {
    pub pool: String,
}

impl Default for Network {
    fn default() -> Self {
        Self { pool: NETWORK_POOL.to_owned() }
    }
}

impl Config {
    /// What `TELO_DEPLOY_AGENT_CONFIG` holds: a file's absolute path, or the configuration itself. Without it,
    /// [`CONFIG_FILE`] where it is there.
    pub fn load(given: Option<&str>) -> Result<Self, Refusal> {
        match given.map(str::trim).filter(|given| !given.is_empty()) {
            Some(path) if path.starts_with('/') && !path.contains('\n') => match Self::file(Path::new(path))? {
                Some(config) => Ok(config),
                None => Err(Refusal::other(format!("{CONFIG_VARIABLE} names {path}, which is not there"))),
            },
            Some(text) => Self::read(text, CONFIG_VARIABLE),
            None => Ok(Self::file(Path::new(CONFIG_FILE))?.unwrap_or_default()),
        }
    }

    fn file(path: &Path) -> Result<Option<Self>, Refusal> {
        let named = path.display().to_string();
        let bytes = read_bounded(path, CONFIG_BYTES).map_err(|error| Refusal::other(format!("{named}: {error}")))?;
        let Some(bytes) = bytes else { return Ok(None) };
        let text = String::from_utf8(bytes).map_err(|_| Refusal::other(format!("{named} is not UTF-8")))?;
        Self::read(&text, &named).map(Some)
    }

    fn read(text: &str, named: &str) -> Result<Self, Refusal> {
        let refused = |why: String| Refusal::other(format!("{named}: {why}"));
        let documents = YamlLoader::load_from_str(text).map_err(|error| refused(format!("is not YAML: {error}")))?;
        let document = match documents.as_slice() {
            [] => return Ok(Self::default()),
            [one] => one,
            _ => return Err(refused("holds several documents".to_owned())),
        };
        if matches!(document, Yaml::Null) {
            return Ok(Self::default());
        }
        let value = json_of(document, "").map_err(refused)?;
        let mut schema: Map<String, Value> =
            serde_json::from_str(CONFIG_SCHEMA).map_err(|error| refused(error.to_string()))?;
        // It says to editors what the file is written in.
        schema.remove("$schema");
        let schema =
            SchemaNode::read(&Value::Object(schema)).map_err(|error| refused(format!("the schema: {error:?}")))?;
        if let Some(violation) = schema.violations(&value).first() {
            let at = if violation.pointer.is_empty() { "/" } else { &violation.pointer };
            return Err(refused(format!("{at} {}", violation.message)));
        }
        let config: Self = serde_json::from_value(value).map_err(|error| refused(error.to_string()))?;
        let pool = config.pool().map_err(|why| refused(format!("/network/pool {why}")))?;
        config.proxy.check(&pool).map_err(refused)?;
        Ok(config)
    }

    /// Whether a grant of the target is honoured here.
    pub fn honours(&self, grant: &Grant) -> bool {
        self.limits.as_ref().and_then(|limits| limits.grants.as_ref()).is_none_or(|grants| grants.contains(grant))
    }

    /// The addresses applications are given.
    pub fn pool(&self) -> Result<Subnet, String> {
        let pool: Subnet = self.network.pool.parse()?;
        match pool.bits() {
            8..=24 => Ok(pool),
            _ => Err("is neither a /24 nor larger, up to a /8".to_owned()),
        }
    }
}

impl Proxy {
    fn check(&self, pool: &Subnet) -> Result<(), String> {
        if let Some(behind) = &self.behind {
            if !behind.listen.ip().is_loopback() && behind.trusted_proxies.is_empty() {
                return Err(format!(
                    "/proxy/behind/trustedProxies names nobody, and {} is not this machine's alone: name the addresses \
                     of the proxy in front",
                    behind.listen
                ));
            }
            if behind.listen.port() == 0 {
                return Err("/proxy/behind/listen names no port".to_owned());
            }
            if let Some(range) = behind.trusted_proxies.iter().find(|range| range.overlaps(pool)) {
                return Err(format!(
                    "/proxy/behind/trustedProxies names {range}, which holds addresses of applications ({pool}): what \
                     one of them forwards is never believed"
                ));
            }
        }
        for (at, certificate) in self.certificates.iter().enumerate() {
            if certificate.files.is_some() == certificate.dns.is_some() {
                return Err(format!("/proxy/certificates/{at} has either `files` or `dns`"));
            }
        }
        Ok(())
    }
}

fn json_of(yaml: &Yaml, at: &str) -> Result<Value, String> {
    Ok(match yaml {
        Yaml::Null => Value::Null,
        Yaml::Boolean(value) => Value::Bool(*value),
        Yaml::Integer(value) => Value::from(*value),
        Yaml::Real(text) => {
            let number = text.parse().ok().and_then(Number::from_f64);
            Value::Number(number.ok_or_else(|| format!("{at} is no finite number"))?)
        }
        Yaml::String(text) => Value::String(text.clone()),
        Yaml::Array(items) => {
            let items = items.iter().enumerate().map(|(index, item)| json_of(item, &format!("{at}/{index}")));
            Value::Array(items.collect::<Result<_, _>>()?)
        }
        Yaml::Hash(members) => {
            let mut object = Map::new();
            for (name, value) in members {
                let name = name.as_str().ok_or_else(|| format!("{at} has a member whose name is no string"))?;
                object.insert(name.to_owned(), json_of(value, &format!("{at}/{name}"))?);
            }
            Value::Object(object)
        }
        Yaml::Alias(_) | Yaml::BadValue => return Err(format!("{at} cannot be read")),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nothing_is_required_and_what_is_written_is_held_to_the_schema() {
        let read = |text: &str| Config::read(text, "config");
        for empty in ["", "# nothing\n", "{}"] {
            assert_eq!(read(empty).unwrap(), Config::default());
        }
        let config = read(
            "controlPlane: { host: telo.example.com, upstream: /run/cp.sock }\nlimits: { memoryMiB: 2048, instance: { cpuMillicores: 500 }, grants: [] }\nnetwork: { pool: 10.8.0.0/16 }\nupdate: manual",
        )
        .unwrap();
        let limits = config.limits.as_ref().unwrap();
        assert_eq!((limits.memory_mib, limits.instance.as_ref().unwrap().cpu_millicores), (Some(2048), Some(500)));
        assert!(!config.honours(&Grant::Prepare) && Config::default().honours(&Grant::Prepare));
        assert_eq!(config.update, Update::Manual);
        assert_eq!(config.pool().unwrap().to_string(), "10.8.0.0/16");
        for (text, why) in [
            ("limits: { memory: 1 }", "/limits/memory"),
            ("limits: { grants: [everything] }", "/limits/grants/0"),
            ("update: auto", "/update"),
            ("proxy: { behind: { listen: \"0.0.0.0:8080\" } }", "trustedProxies names nobody"),
            ("proxy: { behind: { trustedProxies: [10.214.3.0/24] } }", "addresses of applications"),
            ("proxy: { behind: { trustedProxies: [\"::ffff:10.214.3.0/120\"] } }", "addresses of applications"),
            ("proxy: { behind: { trustedProxies: [here] } }", "/proxy/behind/trustedProxies/0"),
            ("proxy: { certificates: [{ hosts: [a.example.com] }] }", "either `files` or `dns`"),
            (
                "proxy: { certificates: [{ hosts: [\"*.*.com\"], dns: { provider: x } }] }",
                "/proxy/certificates/0/hosts/0",
            ),
            ("controlPlane: { host: a, upstream: run }", "/controlPlane/upstream"),
            ("network: { pool: 10.0.0.0/30 }", "/network/pool"),
            ("network: { pool: 10.0.0.300/24 }", "/network/pool"),
            ("a: 1\n---\nb: 2", "several documents"),
            ("[", "is not YAML"),
        ] {
            let refused = read(text).unwrap_err().message;
            assert!(refused.contains(why), "{refused}");
        }
    }

    #[test]
    fn behind_a_proxy_loopback_is_believed_on_loopback_alone() {
        let behind = |text: &str| Config::read(text, "config").unwrap().proxy.behind.unwrap();
        let own = behind("proxy: { behind: {} }");
        assert_eq!(
            (own.listen.to_string(), own.trusted()),
            ("127.0.0.1:8080".into(), LOOPBACK.map(str::to_owned).into())
        );
        let named =
            behind("proxy: { behind: { listen: \"192.0.2.7:8080\", trustedProxies: [192.0.2.1, \"2001:db8::/32\"] } }");
        assert_eq!(named.trusted(), ["192.0.2.1/32", "2001:db8::/32"]);
    }

    #[test]
    fn the_control_planes_site_is_its_host_and_the_port_its_address_names() {
        for (host, site) in [
            ("telo.example.com", ("telo.example.com", None)),
            ("telo.example.com:8443", ("telo.example.com", Some(8443))),
            ("203.0.113.7", ("203.0.113.7", None)),
            ("[2001:db8::1]:8443", ("2001:db8::1", Some(8443))),
            ("[2001:db8::1]", ("2001:db8::1", None)),
        ] {
            let local = LocalControlPlane { host: host.to_owned(), upstream: "/var/lib/cp/run/cp.sock".into() };
            assert_eq!(local.site(), site);
            assert_eq!(local.authority().unwrap(), Path::new("/var/lib/cp/ca"));
        }
    }
}
