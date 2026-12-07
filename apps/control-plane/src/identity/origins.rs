//! The page origins that may sign in and call the control plane: its own, those an operator lists, Studio
//! desktop's webview and those its host names. No Node twin.

use serde_json::json;
use url::Url;

use super::accounts::audited_host;
use super::refresh_grants::revoke_origin_grants;
use crate::bounds::ORIGINS;
use crate::error::Failure;
use crate::store::Tx;
use crate::values;

/// Studio desktop's webview: `tauri://localhost` on macOS and Linux, `http(s)://tauri.localhost` on Windows.
pub const DESKTOP_ORIGINS: [&str; 3] = ["tauri://localhost", "http://tauri.localhost", "https://tauri.localhost"];

/// The Studio desktop origin an operator's text names, if any (a trailing `/` and case are ignored).
pub fn desktop_origin(text: &str) -> Option<&'static str> {
    let text = text.trim().trim_end_matches('/').to_ascii_lowercase();
    DESKTOP_ORIGINS.into_iter().find(|origin| *origin == text)
}

/// The origin of a URL, as a browser's `Origin` writes it.
pub fn origin_of(url: &str) -> Option<String> {
    let url = Url::parse(url).ok()?;
    match url.origin() {
        origin @ url::Origin::Tuple(..) => Some(origin.ascii_serialization()),
        url::Origin::Opaque(_) => None,
    }
}

/// An origin an operator lists, normalized; `Err` naming why it is not one. `http` only where the host is this
/// machine, as for an address.
pub fn normalized_origin(text: &str) -> Result<String, String> {
    let refused = || format!("{text} is not an origin: write scheme, host and port, as https://studio.example.org");
    let url = Url::parse(text).map_err(|_| refused())?;
    if !matches!(url.path(), "" | "/")
        || url.query().is_some()
        || url.fragment().is_some()
        || !url.username().is_empty()
    {
        return Err(refused());
    }
    let origin = origin_of(text).ok_or_else(refused)?;
    match url.scheme() {
        "https" => Ok(origin),
        "http" if url.host_str().is_some_and(is_loopback_host) => Ok(origin),
        "http" => Err(format!("{text} is http on another machine; list its https origin")),
        _ => Err(refused()),
    }
}

/// A host of this machine: `localhost`, `*.localhost`, a loopback address.
pub fn is_loopback_host(host: &str) -> bool {
    host == "localhost"
        || host.ends_with(".localhost")
        || host.parse::<std::net::IpAddr>().is_ok_and(|address| address.is_loopback())
        || host
            .trim_start_matches('[')
            .trim_end_matches(']')
            .parse::<std::net::Ipv6Addr>()
            .is_ok_and(|a| a.is_loopback())
}

/// Whether a redirect is an RFC 8252 loopback one: `http` to `127.0.0.1` or `[::1]`, any port.
pub fn is_loopback_redirect(url: &Url) -> bool {
    let loopback = match url.host() {
        Some(url::Host::Ipv4(address)) => address.is_loopback(),
        Some(url::Host::Ipv6(address)) => address.is_loopback(),
        _ => false,
    };
    url.scheme() == "http" && loopback
}

/// The origins admitted without the store: the control plane's own, its Studio's where that is served at another
/// origin, Studio desktop's and those its host names.
pub struct FixedOrigins {
    own: String,
    studio: Option<String>,
    named: Vec<String>,
}

impl FixedOrigins {
    pub fn new(address: &str, studio: Option<String>, named: Vec<String>) -> Self {
        Self { own: origin_of(address).unwrap_or_default(), studio, named }
    }

    pub fn own(&self) -> &str {
        &self.own
    }

    /// The origin of this control plane's own Studio, where it is served at another than the control plane's.
    pub fn studio(&self) -> Option<&str> {
        self.studio.as_deref()
    }

    /// Every origin admitted without the store.
    pub fn listed(&self) -> Vec<String> {
        let desktop = DESKTOP_ORIGINS.iter().map(|origin| (*origin).to_owned());
        let own = std::iter::once(self.own.clone()).chain(self.studio.clone());
        own.chain(desktop).chain(self.named.iter().cloned()).collect()
    }

    pub fn admits(&self, origin: &str) -> bool {
        origin == self.own
            || self.studio.as_deref() == Some(origin)
            || DESKTOP_ORIGINS.contains(&origin)
            || self.named.iter().any(|named| named == origin)
    }
}

/// Whether a page at `origin` may sign in and call the control plane.
pub async fn admitted(tx: &Tx<'_>, fixed: &FixedOrigins, origin: &str) -> Result<bool, Failure> {
    if fixed.admits(origin) {
        return Ok(true);
    }
    tx.exists("SELECT 1 AS listed FROM origins WHERE origin = ?", values![origin]).await
}

pub async fn list_origins(tx: &Tx<'_>) -> Result<Vec<String>, Failure> {
    let rows = tx.all("SELECT origin FROM origins ORDER BY origin", values![]).await?;
    rows.into_iter().map(|mut row| row.take("origin")).collect()
}

/// Lists an origin; `Err` naming why it is not.
pub async fn add_origin(tx: &Tx<'_>, origin: &str) -> Result<Result<(), String>, Failure> {
    let count = tx.get("SELECT count(*) AS listed FROM origins", values![]).await?;
    let listed: i64 = match count {
        Some(mut row) => row.take("listed")?,
        None => 0,
    };
    if listed >= ORIGINS {
        return Ok(Err(format!("{ORIGINS} origins are listed, the most there may be; remove one first")));
    }
    let sql = "INSERT INTO origins (origin, created_at) VALUES (?, ?) ON CONFLICT (origin) DO NOTHING";
    tx.run(sql, values![origin, tx.now]).await?;
    audited_host(tx, "origin.added", json!({ "origin": origin })).await?;
    Ok(Ok(()))
}

/// Takes an origin off the list, and ends every sign-in given to it; whether it was listed.
pub async fn remove_origin(tx: &Tx<'_>, origin: &str) -> Result<bool, Failure> {
    if tx.run("DELETE FROM origins WHERE origin = ?", values![origin]).await? == 0 {
        return Ok(false);
    }
    let revoked = revoke_origin_grants(tx, origin).await?;
    audited_host(tx, "origin.removed", json!({ "origin": origin, "revoked": revoked })).await?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_origin_is_scheme_host_and_port_and_http_only_here() {
        assert_eq!(normalized_origin("https://Studio.Example.org/"), Ok("https://studio.example.org".to_owned()));
        assert_eq!(normalized_origin("https://studio.example.org:443"), Ok("https://studio.example.org".to_owned()));
        assert_eq!(normalized_origin("http://localhost:5173"), Ok("http://localhost:5173".to_owned()));
        for not in ["http://studio.example.org", "https://studio.example.org/app", "studio.example.org", "ftp://a.b"] {
            assert!(normalized_origin(not).is_err(), "{not}");
        }
        let loopback = |text: &str| is_loopback_redirect(&Url::parse(text).unwrap());
        assert!(loopback("http://127.0.0.1:49152/callback") && loopback("http://[::1]:8000/"));
        assert!(!loopback("http://localhost:8000/") && !loopback("https://127.0.0.1/"));
        assert_eq!(desktop_origin("tauri://localhost/"), Some("tauri://localhost"));
        assert_eq!(desktop_origin("HTTPS://tauri.localhost"), Some("https://tauri.localhost"));
        assert_eq!(desktop_origin("http://localhost:5173"), None);
        let studio = Some("https://studio.example.org".to_owned());
        let fixed = FixedOrigins::new("https://telo.example.com/acme", studio, vec!["http://localhost:5173".to_owned()]);
        assert!(fixed.admits("https://telo.example.com") && fixed.admits("https://studio.example.org"));
        assert!(DESKTOP_ORIGINS.iter().all(|origin| fixed.admits(origin)));
        assert!(fixed.admits("http://localhost:5173") && !fixed.admits("https://studio.attacker.example"));
        assert_eq!(fixed.listed()[..2], ["https://telo.example.com", "https://studio.example.org"]);
    }
}
