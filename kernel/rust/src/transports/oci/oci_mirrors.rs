//! `TELO_OCI_MIRRORS`: where each registry's `oci://` pulls are asked, in order. Mirrors
//! `../../../../nodejs/src/transports/oci/oci-mirrors.ts`; normative:
//! `kernel/specs/registry-mirrors.md`. This kernel reads no env file, so the process's
//! environment is the one it was started with.

use std::collections::HashMap;

use telorun_oci_client::OciEndpoint;

use crate::error::KernelError;
use crate::transports::mirror_address::host_and_port;

pub const OCI_MIRRORS_SETTING: &str = "TELO_OCI_MIRRORS";

#[derive(Debug, Clone)]
struct RegistryMirrors {
    mirrors: Vec<OciEndpoint>,
    direct: bool,
}

/// The mirrors each registry is pulled through.
#[derive(Debug, Clone, Default)]
pub struct OciMirrors {
    by_registry: HashMap<String, RegistryMirrors>,
}

fn invalid(reason: &str) -> KernelError {
    KernelError::new(
        "ERR_OCI_MIRRORS_INVALID",
        format!(
            "Environment variable {OCI_MIRRORS_SETTING} is not a list of registry mirrors: {reason}. \
             Write <registry>=<mirror>,<mirror>[,direct], several entries separated by whitespace, such as \
             \"ghcr.io=mirror.example.com,direct *=http://mirror:5000\"."
        ),
    )
}

fn is_prefix_component(text: &str) -> bool {
    let edge = |byte: Option<u8>| byte.is_some_and(|b| b.is_ascii_lowercase() || b.is_ascii_digit());
    edge(text.bytes().next())
        && edge(text.bytes().last())
        && text.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'.' | b'_' | b'-'))
}

fn mirror_endpoint(text: &str) -> Option<OciEndpoint> {
    let (scheme, rest) = ["http://", "https://"]
        .into_iter()
        .find_map(|scheme| Some((scheme, text.strip_prefix(scheme)?)))
        .unwrap_or(("https://", text));
    let rest = rest.strip_suffix('/').unwrap_or(rest);
    let (host, prefix) = match rest.split_once('/') {
        Some((host, prefix)) => (host, Some(prefix)),
        None => (rest, None),
    };
    let host = host_and_port(host)?;
    if !prefix.is_none_or(|prefix| prefix.split('/').all(is_prefix_component)) {
        return None;
    }
    Some(OciEndpoint { origin: format!("{scheme}{host}"), prefix: prefix.map(str::to_string), namespace: None })
}

impl OciMirrors {
    pub fn parse(value: Option<&str>) -> Result<Self, KernelError> {
        let mut by_registry = HashMap::new();
        let entries = value.unwrap_or("").split([' ', '\t', '\r', '\n']).filter(|entry| !entry.is_empty());
        for (index, entry) in entries.enumerate() {
            let at = format!("entry {}", index + 1);
            // Named by its position alone: what was written may hold a password.
            if entry.contains('@') {
                return Err(invalid(&format!(
                    "{at} holds a credential, and a mirror's credentials are read from the Docker configuration under its own host"
                )));
            }
            let Some((written, names)) = entry.split_once('=') else {
                return Err(invalid(&format!("{at} names no mirror")));
            };
            let registry = if written == "*" { Some("*".to_string()) } else { host_and_port(written) };
            let Some(registry) = registry else {
                return Err(invalid(&format!("the registry of {at} is neither a host nor \"*\"")));
            };
            if by_registry.contains_key(&registry) {
                return Err(invalid(&format!("{at} repeats a registry")));
            }
            let mut names: Vec<&str> = names.split(',').collect();
            let direct = names.last() == Some(&"direct");
            if direct {
                names.pop();
            }
            if names.is_empty() {
                return Err(invalid(&format!("{at} names no mirror")));
            }
            let mut mirrors = Vec::new();
            for (position, name) in names.into_iter().enumerate() {
                if name == "direct" {
                    return Err(invalid(&format!("{at} has \"direct\" before its end")));
                }
                mirrors.push(mirror_endpoint(name).ok_or_else(|| {
                    invalid(&format!("mirror {} of {at} is not [http://|https://]host[:port][/prefix]", position + 1))
                })?);
            }
            by_registry.insert(registry, RegistryMirrors { mirrors, direct });
        }
        Ok(Self { by_registry })
    }

    /// The mirrors the process was started with.
    pub fn of_process() -> Result<Self, KernelError> {
        match std::env::var_os(OCI_MIRRORS_SETTING) {
            // Text that is no UTF-8 names no host, and is refused as such.
            Some(value) => Self::parse(Some(&value.to_string_lossy())),
            None => Ok(Self::default()),
        }
    }

    /// The endpoints a pull of `registry` asks, in order; a mirror carries the registry
    /// as its namespace.
    pub fn endpoints_of(&self, registry: &str) -> Vec<OciEndpoint> {
        let namespace = registry.to_lowercase();
        let Some(entry) = self.by_registry.get(&namespace).or_else(|| self.by_registry.get("*")) else {
            return vec![OciEndpoint::direct(registry)];
        };
        let mut endpoints: Vec<OciEndpoint> = entry
            .mirrors
            .iter()
            .map(|mirror| OciEndpoint { namespace: Some(namespace.clone()), ..mirror.clone() })
            .collect();
        if entry.direct {
            endpoints.push(OciEndpoint::direct(registry));
        }
        endpoints
    }
}
