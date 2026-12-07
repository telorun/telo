//! Whether a target takes sessions (capability `sessions`), routes the hosts of shares (`shares`) and runs desktop
//! apps (`desktopHost`): judged from what serves the hosts below its base domain, never from a kind of driver.
//! Pure. No Node twin.

use telo_agent_protocol::{Capability, CapabilityStatus};

/// What answers a machine's public addresses, as far as session hosts care.
pub struct Edge<'a> {
    /// The operator's own proxy holds the certificates.
    pub behind: bool,
    /// Hosts, exact or `*.`, the machine's own configuration has a certificate for.
    pub certificate_hosts: &'a [String],
    /// The machine has an authority of its own.
    pub authority: bool,
    /// Where the control plane's tokens pin an authority, which a client that pins it alone verifies: the domains
    /// of the intermediate of it the edge issues from, none while it holds none.
    pub chained: Option<&'a [String]>,
}

/// Capability `sessions`: available where every host below `base` is served without a certificate per host.
/// `runs` is why the driver runs no sessions, where it runs none; `publicly_certifiable` the edge's rule of
/// which hosts a public authority vouches for.
pub fn sessions(
    base: Option<&str>,
    edge: &Edge<'_>,
    runs: Result<(), String>,
    publicly_certifiable: impl Fn(&str) -> bool,
) -> Capability {
    let judged = runs.and_then(|()| {
        let base = base.ok_or("This target has no base domain, which session hosts are made under.")?;
        if !edge.behind && (base == "localhost" || base.ends_with(".localhost")) {
            return Ok("loopback".to_owned());
        }
        hosts_below(base, edge, "session hosts", publicly_certifiable)
    });
    capability(judged, "sessions_unavailable")
}

/// Capability `shares`: available where every host below `base` is served without a certificate per host, and is
/// a public address — a loopback base domain is none. `runs` is why no share host is routed here, where none is.
pub fn shares(
    base: Option<&str>,
    edge: &Edge<'_>,
    runs: Result<(), String>,
    publicly_certifiable: impl Fn(&str) -> bool,
) -> Capability {
    let judged = runs.and_then(|()| {
        let base = base.ok_or("This target has no base domain, which share hosts are made under.")?;
        if base == "localhost" || base.ends_with(".localhost") {
            return Err(format!("{base} is answered on this machine's loopback alone: a share needs a public address."));
        }
        hosts_below(base, edge, "share hosts", publicly_certifiable)
    });
    capability(judged, "shares_unavailable")
}

fn capability(judged: Result<String, String>, code: &str) -> Capability {
    match judged {
        Ok(message) => Capability { status: CapabilityStatus::Available, code: None, message },
        Err(message) => Capability { status: CapabilityStatus::Unavailable, code: Some(code.to_owned()), message },
    }
}

/// Whether every host below `base` (`hosts`, as a person reads them) is served without a certificate of its own:
/// how it is, or what to configure.
fn hosts_below(
    base: &str,
    edge: &Edge<'_>,
    hosts: &str,
    publicly_certifiable: impl Fn(&str) -> bool,
) -> Result<String, String> {
    let wildcard = format!("*.{base}");
    if edge.behind {
        Ok("behind a proxy of yours".to_owned())
    } else if edge.certificate_hosts.iter().any(|host| *host == wildcard) {
        Ok(format!("wildcard {wildcard}"))
    } else if edge.authority && !publicly_certifiable(base) {
        let covered = |domain: &String| base == domain || base.strip_suffix(domain.as_str()).is_some_and(|rest| rest.ends_with('.'));
        match edge.chained {
            None => Ok(format!("this machine's own authority for {base}")),
            Some(domains) if domains.iter().any(covered) => {
                Ok(format!("an intermediate of the control plane's authority for {base}"))
            }
            Some(_) => Err(format!(
                "The control plane's address is verified by an authority its clients pin, and it signed this machine no \
                 intermediate of it for {base}, so they would not verify {hosts} there. The control plane signs \
                 one with its own authority for the target's base domains, and none with an authority named by `ca \
                 set`; or give {wildcard} a wildcard certificate (proxy.certificates in /etc/telo-agent/config.yaml)."
            )),
        }
    } else {
        Err(format!(
            "{base} gets certificates per host (HTTP-01). Give {wildcard} a wildcard certificate (proxy.certificates in \
             /etc/telo-agent/config.yaml) or run behind a proxy of yours."
        ))
    }
}

/// Capability `desktopHost`, where the driver runs no desktop apps.
pub fn no_desktop_host() -> Capability {
    Capability {
        status: CapabilityStatus::Unavailable,
        code: Some("desktop_host_unavailable".to_owned()),
        message: "Only This computer runs desktop apps.".to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sessions_are_taken_only_where_no_session_host_needs_a_certificate_of_its_own() {
        let public = |host: &str| !host.ends_with(".internal");
        let judged = |base: Option<&str>, behind: bool, hosts: &[&str], authority: bool, runs: Result<(), String>| {
            let hosts: Vec<String> = hosts.iter().map(|host| (*host).to_owned()).collect();
            let edge = Edge { behind, certificate_hosts: &hosts, authority, chained: None };
            let capability = sessions(base, &edge, runs, public);
            (capability.status == CapabilityStatus::Available, capability.code, capability.message)
        };
        let base = Some("apps.example.com");
        assert_eq!(judged(base, false, &["*.apps.example.com"], false, Ok(())), (true, None, "wildcard *.apps.example.com".into()));
        assert_eq!(judged(base, true, &[], false, Ok(())).2, "behind a proxy of yours");
        assert_eq!(judged(Some("localhost"), false, &[], false, Ok(())).2, "loopback");
        assert!(judged(Some("lab.internal"), false, &[], true, Ok(())).0);
        // Per-host certificates only, an exact certificate, or a public domain under the machine's own authority.
        for (hosts, authority) in [(&[][..], false), (&["shop.apps.example.com"][..], false), (&[][..], true)] {
            let (taken, code, message) = judged(base, false, hosts, authority, Ok(()));
            assert!(!taken && code.as_deref() == Some("sessions_unavailable"), "{message}");
            assert!(message.contains("Give *.apps.example.com a wildcard certificate"), "{message}");
        }
        assert!(judged(None, true, &[], true, Ok(())).2.contains("no base domain"));
        let refused = judged(base, true, &[], true, Err("It runs no sessions.".into()));
        assert_eq!((refused.0, refused.2.as_str()), (false, "It runs no sessions."));
    }

    #[test]
    fn shares_are_routed_where_sessions_would_be_taken_but_never_on_loopback() {
        let public = |host: &str| !host.ends_with(".internal");
        let wildcard = vec!["*.apps.example.com".to_owned()];
        let edge = Edge { behind: false, certificate_hosts: &wildcard, authority: true, chained: None };
        let routed = shares(Some("apps.example.com"), &edge, Ok(()), public);
        assert_eq!((routed.status, routed.message.as_str()), (CapabilityStatus::Available, "wildcard *.apps.example.com"));
        let loopback = shares(Some("localhost"), &edge, Ok(()), public);
        assert_eq!((loopback.status, loopback.code.as_deref()), (CapabilityStatus::Unavailable, Some("shares_unavailable")));
        assert!(loopback.message.contains("a share needs a public address"), "{}", loopback.message);
        let per_host = shares(Some("eu.example.com"), &edge, Ok(()), public);
        assert!(per_host.message.contains("Give *.eu.example.com a wildcard certificate"), "{}", per_host.message);
    }

    #[test]
    fn where_the_control_plane_pins_its_authority_only_an_intermediate_of_it_serves_session_hosts() {
        let public = |host: &str| !host.ends_with(".internal");
        let judged = |chained: &[&str]| {
            let chained: Vec<String> = chained.iter().map(|domain| (*domain).to_owned()).collect();
            let edge = Edge { behind: false, certificate_hosts: &[], authority: true, chained: Some(&chained) };
            sessions(Some("apps.lab.internal"), &edge, Ok(()), public)
        };
        let taken = judged(&["lab.internal"]);
        assert_eq!((taken.status, taken.message.as_str()), (CapabilityStatus::Available, "an intermediate of the control plane's authority for apps.lab.internal"));
        for chained in [&[][..], &["shop.internal"][..]] {
            let refused = judged(chained);
            assert_eq!((refused.status, refused.code.as_deref()), (CapabilityStatus::Unavailable, Some("sessions_unavailable")));
            assert!(refused.message.contains("signed this machine no intermediate"), "{}", refused.message);
        }
    }
}
