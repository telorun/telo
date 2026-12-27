//! `localhost` and every name beneath it are loopback, answered without a resolver
//! (RFC 6761 §6.3; `kernel/specs/localhost-names.md`), for [`EgressAgent`](crate::EgressAgent)
//! and any blocking agent built with [`localhost_agent`]. The rule is `telorun-egress-policy`'s.
//! No Node twin: the Node runtime answers these names in its process-wide lookup.

use std::net::SocketAddr;

use telorun_egress_policy::localhost_addresses;
use ureq::config::Config;
use ureq::http::Uri;
use ureq::unversioned::resolver::{DefaultResolver, ResolvedSocketAddrs, Resolver};
use ureq::unversioned::transport::{DefaultConnector, NextTimeout};
use ureq::Agent;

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
