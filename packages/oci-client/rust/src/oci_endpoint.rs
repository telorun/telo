//! Twins `../../nodejs/src/oci-endpoint.ts`.
//!
//! A **loopback** registry (`localhost`, `*.localhost`, `127.0.0.0/8`, `::1`) is spoken to over
//! plain HTTP, the rule Docker applies to local registries. Every other registry is HTTPS only; a
//! mirror's scheme is the one its endpoint names. `../../vectors.json` holds the scheme and
//! redirect rows both languages answer.

use std::net::IpAddr;

use crate::localhost_names::localhost_addresses;
use crate::registry_exchange::resolve_location;

/// Where one registry's `/v2` API is asked: the registry itself, or a mirror of it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OciEndpoint {
    /// `<scheme>://<host>[:<port>]`, with no path.
    pub origin: String,
    /// Path a repository's name is placed under at this endpoint.
    pub prefix: Option<String>,
    /// The registry the endpoint answers for, sent as `ns` on every request.
    pub namespace: Option<String>,
}

impl OciEndpoint {
    /// The registry itself.
    pub fn direct(registry: &str) -> Self {
        let scheme = if is_loopback_host(registry) { "http" } else { "https" };
        Self { origin: format!("{scheme}://{registry}"), prefix: None, namespace: None }
    }

    /// Whether a redirect from a request to `registry` through this endpoint may lead to `next`
    /// (absolute): to HTTPS, or to plain HTTP on a loopback host or from a mirror named over plain HTTP.
    pub(crate) fn permits_redirect(&self, registry: &str, next: &str) -> bool {
        let (scheme, rest) = next.split_once("://").unwrap_or(("", next));
        if scheme.eq_ignore_ascii_case("https") {
            return true;
        }
        if !scheme.eq_ignore_ascii_case("http") {
            return false;
        }
        let host = rest.split(['/', '?', '#']).next().unwrap_or("");
        let host = host.rsplit_once('@').map_or(host, |(_, host)| host);
        let mirror_over_http = *self != OciEndpoint::direct(registry) && self.origin.starts_with("http://");
        mirror_over_http || is_loopback_host(host)
    }

    /// How failure text names the endpoint: its origin, with the prefix.
    pub fn address(&self) -> String {
        match &self.prefix {
            Some(prefix) => format!("{}/{prefix}", self.origin),
            None => self.origin.clone(),
        }
    }

    /// The `<host>[:<port>]` credentials for this endpoint are looked up under.
    pub fn authority(&self) -> &str {
        self.origin.split_once("://").map_or(self.origin.as_str(), |(_, authority)| authority)
    }

    /// The repository's name as this endpoint knows it.
    pub fn repository(&self, repository: &str) -> String {
        match &self.prefix {
            Some(prefix) => format!("{prefix}/{repository}"),
            None => repository.to_string(),
        }
    }

    /// `<origin>/v2/<repository>/<path>`, with the namespace.
    pub fn url(&self, repository: &str, path: &str) -> String {
        let url = format!("{}/v2/{}/{path}", self.origin, self.repository(repository));
        match &self.namespace {
            Some(namespace) => {
                let separator = if url.contains('?') { '&' } else { '?' };
                format!("{url}{separator}ns={}", percent_encode(namespace))
            }
            None => url,
        }
    }
}

impl OciEndpoint {
    /// The next page a `Link` header names. It is asked of this endpoint whatever host the link
    /// spells, so an authorization never leaves the host it was obtained for; at a mirror, with its
    /// namespace.
    pub(crate) fn next_page(&self, link: &str) -> Option<String> {
        let target = link.split(',').find_map(|part| {
            let (target, parameters) = part.trim_start().strip_prefix('<')?.split_once('>')?;
            let parameters = parameters.trim_start().strip_prefix(';')?.to_ascii_lowercase();
            let next = parameters.split(';').any(|parameter| {
                parameter.trim().strip_prefix("rel=").is_some_and(|rel| rel.trim_matches('"') == "next")
            });
            (next && !target.is_empty()).then_some(target)
        })?;
        let resolved = resolve_location(&self.origin, target);
        let (_, rest) = resolved.split_once("://")?;
        let rest = rest.split('#').next().unwrap_or("");
        let path = &rest[rest.find(['/', '?'])?..];
        let Some(namespace) = &self.namespace else { return Some(format!("{}{path}", self.origin)) };
        let (path, query) = path.split_once('?').unwrap_or((path, ""));
        let kept = query.split('&').filter(|part| !part.is_empty() && *part != "ns" && !part.starts_with("ns="));
        let query: Vec<String> =
            kept.map(str::to_string).chain([format!("ns={}", percent_encode(namespace))]).collect();
        Some(format!("{}{path}?{}", self.origin, query.join("&")))
    }
}

/// Percent-encode everything but RFC 3986's unreserved characters.
pub fn percent_encode(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for byte in text.bytes() {
        if byte.is_ascii_alphanumeric() || b"-._~".contains(&byte) {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

/// Whether `host` (with an optional port) names this machine.
pub(crate) fn is_loopback_host(host: &str) -> bool {
    let name = if let Some(bracketed) = host.strip_prefix('[') {
        bracketed.split(']').next().unwrap_or("")
    } else {
        host.rsplit_once(':').map_or(host, |(name, _)| name)
    };
    localhost_addresses(name).is_some() || name.parse::<IpAddr>().is_ok_and(|ip| ip.is_loopback())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    fn vectors() -> Value {
        let file = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../vectors.json");
        serde_json::from_str(&std::fs::read_to_string(file).unwrap()).unwrap()
    }

    fn text<'a>(row: &'a Value, key: &str) -> &'a str {
        row[key].as_str().unwrap()
    }

    #[test]
    fn selects_the_scheme_the_vectors_name() {
        for row in vectors()["schemes"].as_array().unwrap() {
            assert_eq!(OciEndpoint::direct(text(row, "registry")).origin, text(row, "origin"), "{row}");
        }
    }

    #[test]
    fn follows_the_redirects_the_vectors_name() {
        for row in vectors()["redirects"].as_array().unwrap() {
            let registry = text(row, "registry");
            let endpoint = match row["mirror"].as_str() {
                Some(origin) => OciEndpoint {
                    origin: origin.to_string(),
                    prefix: None,
                    namespace: Some(registry.to_string()),
                },
                None => OciEndpoint::direct(registry),
            };
            let followed = endpoint.permits_redirect(registry, text(row, "location"));
            assert_eq!(followed, row["followed"].as_bool().unwrap(), "{}", text(row, "id"));
        }
    }
}
