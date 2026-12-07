//! `localhost` and every name beneath it are loopback, answered without a resolver
//! (RFC 6761 §6.3; `kernel/specs/localhost-names.md`): for the egress guard, for
//! `OciClient`'s requests and for any blocking agent built with [`localhost_agent`]
//! — the Rust kernel's downloads among them. No Node twin: the Node runtime answers
//! these names in its process-wide lookup. `telorun-http-transport`, below this crate,
//! carries the same rule for the asynchronous client; both run
//! `kernel/localhost-resolution-conformance/vectors.json`.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

const SUFFIX: &str = ".localhost";

/// The loopback addresses `host` resolves to, in order of preference, or `None` when
/// a resolver answers it: `localhost`, or a name ending `.localhost` with a label
/// before it, ASCII case-insensitive, one trailing dot tolerated.
pub fn localhost_addresses(host: &str) -> Option<[IpAddr; 2]> {
    let name = host.strip_suffix('.').unwrap_or(host);
    let beneath = name.len() > SUFFIX.len()
        && name.is_char_boundary(name.len() - SUFFIX.len())
        && name[name.len() - SUFFIX.len()..].eq_ignore_ascii_case(SUFFIX);
    (name.eq_ignore_ascii_case("localhost") || beneath)
        .then_some([IpAddr::V4(Ipv4Addr::LOCALHOST), IpAddr::V6(Ipv6Addr::LOCALHOST)])
}

#[cfg(feature = "blocking")]
pub use blocking::{localhost_agent, LocalhostResolver};

#[cfg(feature = "blocking")]
mod blocking {
    use std::net::SocketAddr;

    use ureq::config::Config;
    use ureq::http::Uri;
    use ureq::unversioned::resolver::{DefaultResolver, ResolvedSocketAddrs, Resolver};
    use ureq::unversioned::transport::{DefaultConnector, NextTimeout};
    use ureq::Agent;

    use super::localhost_addresses;

    /// ureq's resolver, answering a localhost name itself and every other name as
    /// ureq's own does.
    #[derive(Debug, Default)]
    pub struct LocalhostResolver(DefaultResolver);

    impl Resolver for LocalhostResolver {
        fn resolve(&self, uri: &Uri, config: &Config, timeout: NextTimeout) -> Result<ResolvedSocketAddrs, ureq::Error> {
            let port = uri.port_u16().or(match uri.scheme_str() {
                Some(scheme) if scheme.eq_ignore_ascii_case("https") => Some(443),
                Some(scheme) if scheme.eq_ignore_ascii_case("http") => Some(80),
                _ => None,
            });
            let (Some(loopback), Some(port)) = (uri.host().and_then(localhost_addresses), port) else {
                return self.0.resolve(uri, config, timeout);
            };
            let mut addresses = self.empty();
            for address in config.ip_family().keep_wanted(loopback.into_iter().map(|ip| SocketAddr::new(ip, port))) {
                addresses.push(address);
            }
            Ok(addresses)
        }
    }

    /// A blocking agent of `config` resolving through [`LocalhostResolver`].
    pub fn localhost_agent(config: Config) -> Agent {
        Agent::with_parts(config, DefaultConnector::default(), LocalhostResolver::default())
    }
}
