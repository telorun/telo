//! A session's hosts: one label under its target's default base domain, so the
//! target's one wildcard covers environments and sessions alike —
//! `<session id>.<base domain>` for its origin, `<port>-<session id>.<base domain>`
//! for each routed port — and the one rule every public address of a target is
//! written by: its edge's listener's scheme, and its port where it is not the
//! scheme's own (an origin as WHATWG serializes it), so two origins compare as
//! text. No Node twin — the directory is linked by the control plane, which is Rust.

/// The scheme a target's edge answers the public with.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Scheme {
    Https,
    Http,
}

impl Scheme {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Https => "https",
            Self::Http => "http",
        }
    }

    /// The port an origin of the scheme leaves unwritten.
    pub fn default_port(self) -> u16 {
        match self {
            Self::Https => 443,
            Self::Http => 80,
        }
    }
}

/// Where a target's edge answers the public: its agent's `facts.publicListener`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Listener {
    pub scheme: Scheme,
    pub port: u16,
}

impl Listener {
    /// What an agent that says nothing of its listener answers at.
    pub const HTTPS: Self = Self { scheme: Scheme::Https, port: 443 };

    /// The origin of `host` (a name, or an IP literal with IPv6 in brackets) at this listener.
    pub fn origin(&self, host: &str) -> String {
        self.origin_at(host, self.port)
    }

    /// The origin of `host` at another port of the machine, in this listener's scheme.
    pub fn origin_at(&self, host: &str, port: u16) -> String {
        let scheme = self.scheme.as_str();
        match port == self.scheme.default_port() {
            true => format!("{scheme}://{host}"),
            false => format!("{scheme}://{host}:{port}"),
        }
    }
}

/// The session origin's host.
pub fn session_host(session_id: &str, base_domain: &str) -> String {
    format!("{session_id}.{base_domain}")
}

/// `sessionUrl`.
pub fn session_url(session_id: &str, base_domain: &str, listener: &Listener) -> String {
    listener.origin(&session_host(session_id, base_domain))
}

/// The host a port of the session is routed at.
pub fn port_host(port: u16, session_id: &str, base_domain: &str) -> String {
    format!("{port}-{session_id}.{base_domain}")
}

/// The URL a port is reached at.
pub fn port_url(port: u16, session_id: &str, base_domain: &str, listener: &Listener) -> String {
    listener.origin(&port_host(port, session_id, base_domain))
}

/// The port of the session an origin is exactly one of its port addresses for, as `listener` writes it.
pub fn port_of_origin(origin: &str, session_id: &str, base_domain: &str, listener: &Listener) -> Option<u16> {
    let rest = origin.strip_prefix(listener.scheme.as_str())?.strip_prefix("://")?;
    let tail = session_url(session_id, base_domain, listener);
    let tail = tail.split_once("://")?.1;
    let port = rest.strip_suffix(tail)?.strip_suffix('-')?;
    if port.is_empty() || port.starts_with('0') || !port.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    port.parse().ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    const LOOPBACK: Listener = Listener { scheme: Scheme::Http, port: 7700 };

    #[test]
    fn an_origin_writes_its_port_unless_it_is_the_scheme_s_own() {
        let behind = Listener { scheme: Scheme::Https, port: 8443 };
        let plain = Listener { scheme: Scheme::Http, port: 80 };
        assert_eq!(session_url("k3x9q2", "apps.example.com", &Listener::HTTPS), "https://k3x9q2.apps.example.com");
        assert_eq!(session_url("k3x9q2", "apps.example.com", &behind), "https://k3x9q2.apps.example.com:8443");
        assert_eq!(session_url("k3x9q2", "localhost", &LOOPBACK), "http://k3x9q2.localhost:7700");
        assert_eq!(session_url("k3x9q2", "apps.example.com", &plain), "http://k3x9q2.apps.example.com");
        assert_eq!(Listener::HTTPS.origin_at("[2001:db8::7]", 20443), "https://[2001:db8::7]:20443");
    }

    #[test]
    fn a_port_is_read_back_from_its_origin_alone() {
        assert_eq!(
            port_url(8080, "k3x9q2", "apps.example.com", &Listener::HTTPS),
            "https://8080-k3x9q2.apps.example.com"
        );
        let https = |origin: &str| port_of_origin(origin, "k3x9q2", "apps.example.com", &Listener::HTTPS);
        assert_eq!(https("https://8080-k3x9q2.apps.example.com"), Some(8080));
        for other in [
            "http://8080-k3x9q2.apps.example.com",
            "https://8080-k3x9q2.apps.example.com:443",
            "https://8080-k3x9q2.apps.example.com:7700",
            "https://8080-m7p2w4.apps.example.com",
            "https://08080-k3x9q2.apps.example.com",
            "https://k3x9q2.apps.example.com",
        ] {
            assert_eq!(https(other), None, "{other}");
        }
        let loopback = |origin: &str| port_of_origin(origin, "k3x9q2", "localhost", &LOOPBACK);
        assert_eq!(loopback("http://8080-k3x9q2.localhost:7700"), Some(8080));
        for other in ["http://8080-k3x9q2.localhost", "https://8080-k3x9q2.localhost:7700", "http://8080-k3x9q2.localhost:8700"] {
            assert_eq!(loopback(other), None, "{other}");
        }
    }
}
