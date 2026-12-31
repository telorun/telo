use std::fmt;

use url::Url;

/// An address that is no service's. The message says why, and quotes no credential.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InvalidAddressError(&'static str);

impl InvalidAddressError {
    pub const CODE: &'static str = "address_invalid";
}

impl fmt::Display for InvalidAddressError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.0)
    }
}

impl std::error::Error for InvalidAddressError {}

fn is_loopback(host: &str) -> bool {
    if host == "localhost" || host == "[::1]" || host.strip_suffix(".localhost").is_some_and(|rest| !rest.is_empty()) {
        return true;
    }
    let octets: Vec<_> = host.split('.').collect();
    octets.len() == 4
        && octets[0] == "127"
        && octets.iter().all(|octet| (1..=3).contains(&octet.len()) && octet.bytes().all(|byte| byte.is_ascii_digit()))
}

/// The one spelling of a service's address: `https`, or `http` on a loopback host; the host
/// lowercase, no default port, no credentials, query, fragment, dot segment or trailing slash.
pub fn normalize_address(text: &str) -> Result<String, InvalidAddressError> {
    let refused = |why| Err(InvalidAddressError(why));
    let Ok(url) = Url::parse(text) else { return refused("the address is not a URL") };
    if !url.username().is_empty() || url.password().is_some_and(|password| !password.is_empty()) {
        return refused("the address carries credentials");
    }
    if url.scheme() != "https" && url.scheme() != "http" {
        return refused("the address is not an https URL");
    }
    let host = url.host_str().unwrap_or("");
    if url.scheme() == "http" && !is_loopback(host) {
        return refused("the address is http on a host that is not this machine; use https");
    }
    if text.contains(['?', '#']) {
        return refused("the address has a query or a fragment");
    }
    if host.ends_with('.') {
        return refused("the address's host ends in a dot");
    }
    let path = url.path();
    let lower = path.to_ascii_lowercase();
    if lower.contains("%2f") || lower.contains("%5c") || lower.contains("//") {
        return refused("the address's path has an empty or encoded segment separator");
    }
    Ok(url.origin().ascii_serialization() + path.strip_suffix('/').unwrap_or(path))
}

/// Whether two addresses are one service's. Text that is no address equals nothing.
pub fn same_address(left: &str, right: &str) -> bool {
    matches!((normalize_address(left), normalize_address(right)), (Ok(left), Ok(right)) if left == right)
}
