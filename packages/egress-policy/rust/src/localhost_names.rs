use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

const SUFFIX: &str = ".localhost";

/// The loopback addresses `host` resolves to, in order of preference, or `None` when a resolver
/// answers it: `localhost`, or a name ending `.localhost` with a label before it, ASCII
/// case-insensitive, one trailing dot tolerated (RFC 6761 §6.3).
pub fn localhost_addresses(host: &str) -> Option<[IpAddr; 2]> {
    let name = host.strip_suffix('.').unwrap_or(host).to_ascii_lowercase();
    let loopback = name == "localhost" || (name.len() > SUFFIX.len() && name.ends_with(SUFFIX));
    loopback.then_some([IpAddr::V4(Ipv4Addr::LOCALHOST), IpAddr::V6(Ipv6Addr::LOCALHOST)])
}
