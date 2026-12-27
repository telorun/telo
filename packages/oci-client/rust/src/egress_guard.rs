//! `TELO_EGRESS`, read from the process environment at every request. Twins
//! `../../nodejs/src/egress-guard.ts`: under `public-only` each connection, a redirect hop's
//! included, is judged by `telorun-egress-policy` on the addresses it is about to connect to, so a
//! name that resolves otherwise a moment later leads nowhere else. Anything else restricts nothing.

use telorun_egress_policy::EgressDeniedError;

/// A connection `TELO_EGRESS=public-only` refused.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{0} TELO_EGRESS=public-only allows connections to public addresses only.")]
pub struct EgressRefusal(pub EgressDeniedError);

pub(crate) fn policy_active() -> bool {
    std::env::var("TELO_EGRESS").is_ok_and(|value| value.eq_ignore_ascii_case("public-only"))
}

#[cfg(feature = "blocking")]
pub use blocking::EgressAgent;

#[cfg(feature = "blocking")]
mod blocking {
    use std::net::IpAddr;

    use telorun_egress_policy::DestinationList;
    use ureq::config::Config;
    use ureq::http::Uri;
    use ureq::typestate::WithoutBody;
    use ureq::unversioned::resolver::{ResolvedSocketAddrs, Resolver};
    use ureq::unversioned::transport::{DefaultConnector, NextTimeout};
    use ureq::{Agent, RequestBuilder};

    use super::{policy_active, EgressRefusal};
    use crate::localhost_names::LocalhostResolver;

    /// A blocking agent whose requests follow `TELO_EGRESS`: a refused one fails with a
    /// [`ureq::Error`] that [`EgressRefusal::of`] reads. Under `public-only` a connection is direct,
    /// whatever proxy the environment names. A localhost name is loopback without a resolver call.
    pub struct EgressAgent {
        agent: Agent,
        active: fn() -> bool,
    }

    impl EgressAgent {
        pub fn new(config: Config) -> Self {
            Self::judging(config, DestinationList::public(), policy_active)
        }

        /// One held to `list` while `active` answers so.
        pub(crate) fn judging(config: Config, list: DestinationList, active: fn() -> bool) -> Self {
            let resolver = JudgingResolver { resolver: LocalhostResolver::default(), list, active };
            Self { agent: Agent::with_parts(config, DefaultConnector::default(), resolver), active }
        }

        pub fn get(&self, url: &str) -> RequestBuilder<WithoutBody> {
            self.direct(self.agent.get(url))
        }

        pub fn head(&self, url: &str) -> RequestBuilder<WithoutBody> {
            self.direct(self.agent.head(url))
        }

        /// A proxy would connect to addresses nothing here has seen.
        fn direct(&self, request: RequestBuilder<WithoutBody>) -> RequestBuilder<WithoutBody> {
            if (self.active)() { request.config().proxy(None).build() } else { request }
        }
    }

    impl EgressRefusal {
        /// The refusal a request of an [`EgressAgent`] failed with.
        pub fn of(error: &ureq::Error) -> Option<&Self> {
            match error {
                ureq::Error::Other(cause) => cause.downcast_ref(),
                _ => None,
            }
        }
    }

    /// The addresses it answers are the ones connected to.
    #[derive(Debug)]
    struct JudgingResolver {
        resolver: LocalhostResolver,
        list: DestinationList,
        active: fn() -> bool,
    }

    impl Resolver for JudgingResolver {
        fn resolve(&self, uri: &Uri, config: &Config, timeout: NextTimeout) -> Result<ResolvedSocketAddrs, ureq::Error> {
            let resolved = self.resolver.resolve(uri, config, timeout)?;
            if let (true, Some(first)) = ((self.active)(), resolved.first()) {
                let addresses: Vec<IpAddr> = resolved.iter().map(|address| address.ip()).collect();
                self.list
                    .judge(uri.host().unwrap_or_default(), first.port(), &addresses)
                    .map_err(|refused| ureq::Error::Other(Box::new(EgressRefusal(refused))))?;
            }
            Ok(resolved)
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn refuses_a_private_address_in_every_spelling_naming_the_variable() {
            let agent = EgressAgent::judging(Agent::config_builder().build(), DestinationList::public(), || true);
            for host in [
                "[::ffff:169.254.169.254]", "[64:ff9b::a9fe:a9fe]", "[::7f00:1]", "2852039166", "app.localhost",
            ] {
                let failure = agent.get(&format!("http://{host}/")).call().unwrap_err();
                let refusal = EgressRefusal::of(&failure).unwrap_or_else(|| panic!("{host}: {failure}"));
                assert!(refusal.to_string().contains("TELO_EGRESS=public-only"), "{refusal}");
            }
        }
    }
}
