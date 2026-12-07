//! The pure half of the byte transport (`control_plane_transport`): the credit
//! window, the URLs and headers that cross, the redirects a fetch follows, the
//! webview's own origin and how a refused certificate is recognized. No I/O.

use url::Url;

/// Bytes the shell may have read and handed on that the webview has not
/// acknowledged yet; also the byte budget of what the webview sends.
pub const CREDIT_WINDOW: usize = 1024 * 1024;
/// What fetch follows before it gives up (WHATWG Fetch §4.4).
pub const MAX_REDIRECTS: usize = 20;

/// The flow control of one response or socket: the shell reads its source only
/// while what it handed on and the webview has not acknowledged is under the
/// window.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CreditWindow {
    window: usize,
    outstanding: usize,
}

impl CreditWindow {
    pub fn new(window: usize) -> Self {
        Self { window, outstanding: 0 }
    }

    pub fn may_read(&self) -> bool {
        self.outstanding < self.window
    }

    pub fn room(&self) -> usize {
        self.window.saturating_sub(self.outstanding)
    }

    pub fn outstanding(&self) -> usize {
        self.outstanding
    }

    pub fn sent(&mut self, bytes: usize) {
        self.outstanding += bytes;
    }

    pub fn acknowledged(&mut self, bytes: usize) -> Result<(), String> {
        if bytes > self.outstanding {
            return Err(format!(
                "The editor acknowledged {bytes} bytes of an answer with {} unacknowledged.",
                self.outstanding
            ));
        }
        self.outstanding -= bytes;
        Ok(())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Scheme {
    /// A fetch: `https` only.
    Fetch,
    /// A WebSocket: `wss`, sent as its `https` handshake.
    Socket,
}

/// The URL the shell sends to for one the webview named: only TLS, which the
/// pinned CA verifies, no credentials in it, no fragment.
pub fn transport_url(text: &str, scheme: Scheme) -> Result<Url, String> {
    let mut url = Url::parse(text).map_err(|_| format!("{text} is not a URL."))?;
    let expected = match scheme {
        Scheme::Fetch => "https",
        Scheme::Socket => "wss",
    };
    if url.scheme() != expected {
        return Err(format!(
            "{text} is not {expected}: a server pinned to a private CA is reached only over TLS verified against that CA."
        ));
    }
    if !url.username().is_empty() || url.password().is_some() || url.host_str().is_none() {
        return Err(format!("{text} names credentials or no host."));
    }
    url.set_fragment(None);
    if scheme == Scheme::Socket {
        url.set_scheme("https").expect("wss and https are both special schemes");
    }
    Ok(url)
}

/// Request headers the webview never sets through the shell: the shell frames
/// the connection and the body itself, sets `Origin` itself, keeps no cookie,
/// and decodes no content encoding. As fetch forbids them, so does the shell.
const SHELL_OWNED_REQUEST_HEADERS: [&str; 13] = [
    "accept-encoding",
    "connection",
    "content-length",
    "cookie",
    "cookie2",
    "host",
    "keep-alive",
    "origin",
    "referer",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
];

/// The webview's request headers the shell sends on, its `Authorization` and
/// `DPoP` included: they are the webview's own, signed for this URL.
pub fn forwarded_request_headers(headers: &[(String, String)]) -> Result<Vec<(String, String)>, String> {
    let mut forwarded = Vec::new();
    for (name, value) in headers {
        let lower = name.to_ascii_lowercase();
        if lower.is_empty() || !lower.bytes().all(is_token_byte) {
            return Err(format!("'{name}' is not a valid header name."));
        }
        if value.bytes().any(|b| b == b'\r' || b == b'\n' || b == 0) {
            return Err(format!("The value of header '{name}' is not valid."));
        }
        if SHELL_OWNED_REQUEST_HEADERS.contains(&lower.as_str())
            || lower.starts_with("proxy-")
            || lower.starts_with("sec-")
        {
            continue;
        }
        forwarded.push((lower, value.clone()));
    }
    Ok(forwarded)
}

fn is_token_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(&b)
}

/// Whether the webview is shown a response header: never a cookie, which the
/// shell neither keeps nor hands over.
pub fn is_shown_response_header(name: &str) -> bool {
    !matches!(name.to_ascii_lowercase().as_str(), "set-cookie" | "set-cookie2")
}

/// The header names fetch drops when a redirect turns a request into a `GET`.
const BODY_HEADERS: [&str; 4] = ["content-encoding", "content-language", "content-location", "content-type"];

pub fn is_body_header(name: &str) -> bool {
    BODY_HEADERS.contains(&name)
}

/// A fetch's `redirect` mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RedirectMode {
    Follow,
    Error,
    Manual,
}

impl RedirectMode {
    pub fn parse(text: &str) -> Result<Self, String> {
        match text {
            "follow" => Ok(Self::Follow),
            "error" => Ok(Self::Error),
            "manual" => Ok(Self::Manual),
            other => Err(format!("'{other}' is not a redirect mode.")),
        }
    }
}

/// What an answer means for the request that got it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Hop {
    /// The answer is the response.
    Answer,
    /// Asked again at `url` with `method` and no body. `cross_origin` drops
    /// the `Authorization` header, as fetch does.
    Follow { url: Url, method: String, method_changed: bool, cross_origin: bool },
    /// A network error, as fetch reports one.
    Refuse(String),
}

/// Fetch's redirect steps (§4.4 HTTP-redirect fetch) for a body the webview
/// streamed, which cannot be sent twice: a redirect that keeps the body is a
/// network error, as fetch makes it for a body whose source is a stream.
pub fn next_hop(
    mode: RedirectMode,
    status: u16,
    location: Option<&str>,
    current: &Url,
    method: &str,
    has_body: bool,
    redirects: usize,
) -> Hop {
    if !matches!(status, 301 | 302 | 303 | 307 | 308) {
        return Hop::Answer;
    }
    let Some(location) = location else {
        return Hop::Answer;
    };
    let target = match current.join(location) {
        Ok(target) => target,
        Err(_) => return Hop::Refuse(format!("{current} redirected to {location}, which is not a URL.")),
    };
    match mode {
        RedirectMode::Manual => return Hop::Answer,
        RedirectMode::Error => {
            return Hop::Refuse(format!("{current} redirected to {target}, and the request follows no redirect."))
        }
        RedirectMode::Follow => {}
    }
    if redirects >= MAX_REDIRECTS {
        return Hop::Refuse(format!("{current} redirected more than {MAX_REDIRECTS} times."));
    }
    if target.scheme() != "https" {
        return Hop::Refuse(format!("{current} redirected to {target}, which is not https."));
    }
    let to_get = (matches!(status, 301 | 302) && method == "POST")
        || (status == 303 && method != "GET" && method != "HEAD");
    if has_body && !to_get {
        return Hop::Refuse(format!(
            "{current} redirected to {target} keeping the request's body, which was streamed and is not sent twice."
        ));
    }
    let mut target = target;
    target.set_fragment(None);
    Hop::Follow {
        cross_origin: target.origin() != current.origin(),
        url: target,
        method: if to_get { "GET".to_string() } else { method.to_string() },
        method_changed: to_get,
    }
}

/// The origin the webview's page is served from, as it would send it:
/// `tauri://localhost`, `http://tauri.localhost`, or the dev server's.
pub fn webview_origin(page: &Url) -> Option<String> {
    let host = page.host_str()?;
    let port = page.port().map(|port| format!(":{port}")).unwrap_or_default();
    Some(format!("{}://{host}{port}", page.scheme()))
}

/// Whether a transport failure is the TLS handshake refusing the peer's
/// certificate (it does not chain to the pinned CA, or is not for the host).
pub fn is_certificate_refusal(error: &(dyn std::error::Error + 'static)) -> bool {
    let mut current = Some(error);
    while let Some(error) = current {
        if let Some(rustls::Error::InvalidCertificate(_)) = error.downcast_ref::<rustls::Error>() {
            return true;
        }
        // An I/O error's `source` skips the error it wraps.
        if let Some(inner) = error.downcast_ref::<std::io::Error>().and_then(|io| io.get_ref()) {
            if is_certificate_refusal(inner) {
                return true;
            }
        }
        current = error.source();
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_only_while_the_unacknowledged_bytes_are_under_the_window() {
        let mut credit = CreditWindow::new(10);
        assert!(credit.may_read());
        credit.sent(7);
        assert_eq!(credit.room(), 3);
        credit.sent(4);
        assert!(!credit.may_read());
        assert_eq!(credit.room(), 0);
        credit.acknowledged(5).unwrap();
        assert!(credit.may_read());
        assert_eq!(credit.outstanding(), 6);
        assert!(credit.acknowledged(7).is_err());
    }

    #[test]
    fn sends_only_over_tls_without_credentials_or_a_fragment() {
        assert_eq!(
            transport_url("https://s1.apps.test/v1/x?y=1#f", Scheme::Fetch).unwrap().as_str(),
            "https://s1.apps.test/v1/x?y=1"
        );
        assert_eq!(
            transport_url("wss://s1.apps.test/v1/io?ticket=t", Scheme::Socket).unwrap().as_str(),
            "https://s1.apps.test/v1/io?ticket=t"
        );
        for (text, scheme) in [
            ("http://s1.apps.test/v1", Scheme::Fetch),
            ("ws://s1.apps.test/v1/io", Scheme::Socket),
            ("https://s1.apps.test/v1/io", Scheme::Socket),
            ("wss://s1.apps.test/v1", Scheme::Fetch),
            ("https://user:pw@s1.apps.test/", Scheme::Fetch),
            ("not a url", Scheme::Fetch),
        ] {
            assert!(transport_url(text, scheme).is_err(), "{text}");
        }
    }

    #[test]
    fn forwards_the_webviews_own_headers_and_none_the_shell_owns() {
        let headers = [
            ("Authorization", "DPoP at"),
            ("DPoP", "proof"),
            ("Origin", "https://evil.example"),
            ("Cookie", "a=b"),
            ("Host", "evil.example"),
            ("Content-Length", "3"),
            ("Accept-Encoding", "gzip"),
            ("Sec-WebSocket-Key", "k"),
            ("Proxy-Authorization", "x"),
            ("Content-Type", "application/json"),
        ]
        .map(|(n, v)| (n.to_string(), v.to_string()));
        assert_eq!(
            forwarded_request_headers(&headers).unwrap(),
            [("authorization", "DPoP at"), ("dpop", "proof"), ("content-type", "application/json")]
                .map(|(n, v)| (n.to_string(), v.to_string()))
        );
        for (name, value) in [("bad name", "x"), ("x-a", "line\nbreak")] {
            assert!(forwarded_request_headers(&[(name.to_string(), value.to_string())]).is_err());
        }
        assert!(!is_shown_response_header("Set-Cookie"));
        assert!(is_shown_response_header("etag"));
    }

    #[test]
    fn follows_redirects_as_fetch_does_for_a_streamed_body() {
        let here = Url::parse("https://cp.test/runner/v1/sessions").unwrap();
        let follow = |status, method, body| next_hop(RedirectMode::Follow, status, Some("/v2/x#f"), &here, method, body, 0);
        assert_eq!(
            follow(307, "GET", false),
            Hop::Follow {
                url: Url::parse("https://cp.test/v2/x").unwrap(),
                method: "GET".into(),
                method_changed: false,
                cross_origin: false
            }
        );
        assert!(matches!(follow(303, "PUT", true), Hop::Follow { method, method_changed: true, .. } if method == "GET"));
        assert!(matches!(follow(302, "POST", true), Hop::Follow { method, method_changed: true, .. } if method == "GET"));
        assert!(matches!(follow(307, "POST", true), Hop::Refuse(_)));
        assert!(matches!(follow(301, "PUT", true), Hop::Refuse(_)));
        assert_eq!(follow(200, "GET", false), Hop::Answer);
        assert_eq!(next_hop(RedirectMode::Follow, 302, None, &here, "GET", false, 0), Hop::Answer);
        assert!(matches!(
            next_hop(RedirectMode::Follow, 302, Some("https://other.test/"), &here, "GET", false, 0),
            Hop::Follow { cross_origin: true, .. }
        ));
        assert!(matches!(
            next_hop(RedirectMode::Follow, 302, Some("http://cp.test/"), &here, "GET", false, 0),
            Hop::Refuse(_)
        ));
        assert!(matches!(
            next_hop(RedirectMode::Follow, 302, Some("/x"), &here, "GET", false, MAX_REDIRECTS),
            Hop::Refuse(_)
        ));
        assert!(matches!(next_hop(RedirectMode::Error, 302, Some("/x"), &here, "GET", false, 0), Hop::Refuse(_)));
        assert_eq!(next_hop(RedirectMode::Manual, 302, Some("/x"), &here, "GET", false, 0), Hop::Answer);
        assert!(RedirectMode::parse("follow").is_ok() && RedirectMode::parse("bounce").is_err());
    }

    #[test]
    fn names_the_webviews_origin_from_its_page() {
        for (page, origin) in [
            ("tauri://localhost/index.html#add-control-plane", "tauri://localhost"),
            ("http://tauri.localhost/", "http://tauri.localhost"),
            ("http://localhost:5173/", "http://localhost:5173"),
        ] {
            assert_eq!(webview_origin(&Url::parse(page).unwrap()).as_deref(), Some(origin));
        }
        assert_eq!(webview_origin(&Url::parse("about:blank").unwrap()), None);
    }
}
