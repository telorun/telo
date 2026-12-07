//! An application's request to open a page, classified by what the session's
//! target routes and never by what the workload says: the URL is parsed and written
//! again here, and `public` is decided by the routed port origins alone. No Node
//! twin — the directory is linked by the control plane, which is Rust.

use url::Url;

use super::addresses::{port_of_origin, Listener};

/// The longest URL taken.
pub const OPEN_URL_MAX_BYTES: usize = 8 * 1024;
/// Distinct URLs taken of one app generation.
pub const OPEN_URL_MAX_PER_GENERATION: usize = 16;

/// How a client may open a URL.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Reach {
    /// The origin is exactly one of the session's routed port addresses.
    Public(u16),
    /// The app's own machine, at a routed tcp port of an app.
    Port(u16),
    /// The app's own machine, at a port nothing routes.
    Unrouted(u16),
    External,
}

impl Reach {
    pub fn word(self) -> &'static str {
        match self {
            Self::Public(_) => "public",
            Self::Port(_) => "port",
            Self::Unrouted(_) => "unrouted",
            Self::External => "external",
        }
    }

    pub fn port(self) -> Option<u16> {
        match self {
            Self::Public(port) | Self::Port(port) | Self::Unrouted(port) => Some(port),
            Self::External => None,
        }
    }
}

/// An absolute `http` or `https` URL without credentials, of at most 8 KiB as written again; `None` for anything
/// else, which is nothing to open.
pub fn parse_open_url(raw: &str) -> Option<Url> {
    if raw.len() > OPEN_URL_MAX_BYTES {
        return None;
    }
    let url = Url::parse(raw).ok()?;
    let fit = matches!(url.scheme(), "http" | "https")
        && url.username().is_empty()
        && url.password().is_none()
        && url.as_str().len() <= OPEN_URL_MAX_BYTES;
    fit.then_some(url)
}

/// The port of the app's own machine a URL names: its host is `localhost`, `*.localhost`, `127.0.0.0/8`, `[::1]`,
/// `0.0.0.0` or `[::]` (a trailing dot ignored), its port the explicit one or the scheme's.
pub fn own_machine_port(url: &Url) -> Option<u16> {
    let host = url.host_str()?;
    let host = host.strip_suffix('.').unwrap_or(host);
    let loopback_v4 = host.strip_prefix("127.").is_some_and(|rest| {
        let parts: Vec<&str> = rest.split('.').collect();
        parts.len() == 3
            && parts.iter().all(|part| {
                (1..=3).contains(&part.len()) && part.bytes().all(|b| b.is_ascii_digit())
            })
    });
    let own = host == "localhost"
        || host.ends_with(".localhost")
        || loopback_v4
        || matches!(host, "0.0.0.0" | "[::1]" | "[::]");
    own.then(|| url.port_or_known_default()).flatten()
}

/// How a client may open `url`, given the tcp ports of the session's apps the target routes now and the listener
/// its edge answers at.
pub fn classify(
    url: &Url,
    session_id: &str,
    base_domain: Option<&str>,
    listener: &Listener,
    routed: &[u16],
) -> Reach {
    let origin = url.origin().ascii_serialization();
    if let Some(port) = base_domain.and_then(|base| port_of_origin(&origin, session_id, base, listener)) {
        if routed.contains(&port) {
            return Reach::Public(port);
        }
    }
    match own_machine_port(url) {
        Some(port) if routed.contains(&port) => Reach::Port(port),
        Some(port) => Reach::Unrouted(port),
        None => Reach::External,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn reach(raw: &str) -> Reach {
        classify(
            &parse_open_url(raw).unwrap(),
            "k3x9q2",
            Some("apps.example.com"),
            &Listener::HTTPS,
            &[8080],
        )
    }

    #[test]
    fn a_url_is_classified_by_what_is_routed() {
        assert_eq!(
            reach("https://8080-k3x9q2.apps.example.com/cart"),
            Reach::Public(8080)
        );
        assert_eq!(
            reach("https://8080-k3x9q2.apps.example.com:443/"),
            Reach::Public(8080)
        );
        assert_eq!(
            reach("https://3000-k3x9q2.apps.example.com/"),
            Reach::External
        );
        assert_eq!(reach("http://localhost:8080/"), Reach::Port(8080));
        assert_eq!(reach("http://shop.localhost.:8080/"), Reach::Port(8080));
        assert_eq!(reach("http://127.0.0.1/"), Reach::Unrouted(80));
        assert_eq!(reach("https://[::1]/"), Reach::Unrouted(443));
        assert_eq!(
            reach("http://8080-k3x9q2.apps.example.com/"),
            Reach::External
        );
        assert_eq!(reach("https://example.org/"), Reach::External);
    }

    #[test]
    fn only_an_absolute_web_url_without_credentials_is_taken() {
        for refused in [
            "file:///etc/passwd",
            "/relative",
            "https://user:pass@example.org/",
            "javascript:alert(1)",
        ] {
            assert!(parse_open_url(refused).is_none(), "{refused}");
        }
        assert!(parse_open_url(&format!(
            "https://example.org/{}",
            "a".repeat(OPEN_URL_MAX_BYTES)
        ))
        .is_none());
    }
}
