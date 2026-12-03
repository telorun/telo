//! Who a request is recorded as coming from, behind proxies an operator trusts. No Node twin.
//!
//! It decides nothing but what the audit log says.

use std::net::IpAddr;

/// Networks whose word of a client's address is believed.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct TrustedProxies(Vec<(IpAddr, u8)>);

impl TrustedProxies {
    /// Comma-separated addresses and CIDRs; `None` for text that does not read.
    pub fn read(text: &str) -> Option<Self> {
        text.split(',').map(|entry| network(entry.trim())).collect::<Option<_>>().map(Self)
    }

    fn hold(&self, address: IpAddr) -> bool {
        self.0.iter().any(|(network, prefix)| within(address, *network, *prefix))
    }
}

fn network(text: &str) -> Option<(IpAddr, u8)> {
    let (address, prefix) = match text.split_once('/') {
        None => (text.parse().ok()?, None),
        Some((address, prefix)) => {
            let digits = !prefix.is_empty() && prefix.bytes().all(|byte| byte.is_ascii_digit());
            (address.parse().ok()?, Some(prefix.parse::<u8>().ok().filter(|_| digits)?))
        }
    };
    let most = if matches!(address, IpAddr::V4(_)) { 32 } else { 128 };
    let prefix = prefix.unwrap_or(most);
    (prefix <= most).then_some((address, prefix))
}

fn within(address: IpAddr, network: IpAddr, prefix: u8) -> bool {
    let same = |left: u128, right: u128, bits: u32| {
        let apart = bits - u32::from(prefix);
        left.checked_shr(apart).unwrap_or(0) == right.checked_shr(apart).unwrap_or(0)
    };
    match (address, network) {
        (IpAddr::V4(address), IpAddr::V4(network)) => same(address.to_bits().into(), network.to_bits().into(), 32),
        (IpAddr::V6(address), IpAddr::V6(network)) => same(address.to_bits(), network.to_bits(), 128),
        _ => false,
    }
}

/// The client of a request. `peer` is who connected, `None` over the machine's own socket; `forwarded` is
/// every `X-Forwarded-For` value, in order.
pub fn client_address<'a>(
    trusted: &TrustedProxies,
    peer: Option<IpAddr>,
    forwarded: impl Iterator<Item = &'a str>,
) -> Option<IpAddr> {
    let peer = peer.map(|address| address.to_canonical());
    if peer.is_some_and(|peer| !trusted.hold(peer)) {
        return peer;
    }
    let mut client = peer;
    let entries: Vec<&str> = forwarded.flat_map(|value| value.split(',')).collect();
    for entry in entries.into_iter().rev() {
        let Ok(address) = entry.trim().parse::<IpAddr>().map(|address| address.to_canonical()) else { break };
        client = Some(address);
        if !trusted.hold(address) {
            break;
        }
    }
    client
}

#[cfg(test)]
mod tests {
    use super::*;

    fn client(trusted: &str, peer: Option<&str>, forwarded: &[&str]) -> Option<String> {
        let trusted =
            if trusted.is_empty() { TrustedProxies::default() } else { TrustedProxies::read(trusted).unwrap() };
        let peer = peer.map(|peer| peer.parse().unwrap());
        client_address(&trusted, peer, forwarded.iter().copied()).map(|address| address.to_string())
    }

    #[test]
    fn the_client_is_the_first_address_from_the_right_nobody_vouches_for() {
        let of = |expected: &str| Some(expected.to_owned());
        // Directly, and with a header nobody asked for.
        assert_eq!(client("", Some("203.0.113.9"), &["10.0.0.1"]), of("203.0.113.9"));
        assert_eq!(client("", Some("::ffff:203.0.113.9"), &[]), of("203.0.113.9"));
        // Over the socket, behind the machine's own proxy.
        assert_eq!(client("", None, &["198.51.100.1, 203.0.113.9"]), of("203.0.113.9"));
        assert_eq!(client("", None, &[]), None);
        // Behind the operator's proxy and then the machine's, which appends the operator's.
        let both = "127.0.0.0/8,::1/128,192.0.2.0/24";
        assert_eq!(client(both, None, &["198.51.100.1, 203.0.113.9, 192.0.2.7"]), of("203.0.113.9"));
        assert_eq!(client(both, None, &["198.51.100.1, 203.0.113.9", "192.0.2.7"]), of("203.0.113.9"));
        // Behind a balancer over TCP; an untrusted peer's header is ignored.
        assert_eq!(client("10.0.0.0/8", Some("10.1.2.3"), &["203.0.113.9"]), of("203.0.113.9"));
        assert_eq!(client("10.0.0.0/8", Some("11.1.2.3"), &["203.0.113.9"]), of("11.1.2.3"));
        // All trusted: the leftmost. No address: the last one read.
        assert_eq!(client("10.0.0.0/8", Some("10.0.0.1"), &["10.0.0.3, 10.0.0.2"]), of("10.0.0.3"));
        assert_eq!(client("10.0.0.0/8", Some("10.0.0.1"), &["203.0.113.9, unknown, 10.0.0.2"]), of("10.0.0.2"));
        assert_eq!(client("10.0.0.0/8", Some("10.0.0.1"), &["garbage"]), of("10.0.0.1"));
        assert_eq!(client("fd00::/8", Some("fd12::1"), &["2001:db8::9"]), of("2001:db8::9"));
    }

    #[test]
    fn a_list_that_does_not_read_is_none() {
        for text in
            ["", "10.0.0.0/33", "::/129", "10.0.0.0/", "10.0.0.0/+8", "host", "10.0.0.1,,10.0.0.2", "10.0.0.0/8/8"]
        {
            assert_eq!(TrustedProxies::read(text), None, "{text}");
        }
        assert!(TrustedProxies::read("0.0.0.0/0, ::/0 ,10.0.0.1").is_some());
    }
}
