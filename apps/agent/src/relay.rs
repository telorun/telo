//! The one way out of a preparation. In the preparation's network a **relay** listens, which holds no
//! credential and forwards `GET` and `HEAD` over a Unix socket; the agent answers at the other end, holds
//! each request to what it may be, and adds the credential. No Node twin.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use telorun_http_transport::http::header::{AUTHORIZATION, CONTENT_LENGTH, HOST, TRANSFER_ENCODING};
use telorun_http_transport::http::request::Parts;
use telorun_http_transport::http::{HeaderMap, HeaderName, Method, StatusCode, Uri};
use telorun_http_transport::{
    serve, Body, Deadlines, HttpClient, IncomingBody, Listener, Peer, Request, Response, ServerOptions, TransportError,
    TransportFailure,
};
use tokio::task::JoinHandle;
use tokio::time::{sleep, Instant};

use crate::bounds::{CONTROL_PLANE_HOLD, PROXY_PAUSE, RELAYED_BYTES, RELAYED_REQUESTS};
use crate::control_plane::ControlPlane;
use crate::error::Refusal;

/// What an answer may take to begin: the control plane fetches what it does not hold yet.
const ANSWER_WITHIN: Duration = Duration::from_secs(5 * 60);

/// What a relay says once it listens.
pub const LISTENING: &str = "listening";

fn options() -> ServerOptions {
    ServerOptions {
        connections: RELAYED_REQUESTS,
        body_bytes: 0,
        shutdown_grace: Duration::from_secs(1),
        ..ServerOptions::default()
    }
}

fn empty(status: StatusCode) -> Response<Body> {
    let mut response = Response::new(Body::empty());
    *response.status_mut() = status;
    response
}

/// What a preparation may ask for: the registries and the sources, and only to read them.
fn admitted(method: &Method, uri: &Uri) -> bool {
    let reads = matches!(*method, Method::GET | Method::HEAD);
    let path = uri.path();
    // A path that is not written plainly is none of those.
    let plain = path.split('/').skip(1).all(|segment| !matches!(segment, "." | "..") && !segment.contains('%'));
    reads && plain && (path == "/v2" || path.starts_with("/v2/") || path == "/sources")
}

/// Headers that are of one connection, or say who asks.
fn is_kept_back(name: &HeaderName) -> bool {
    const NAMES: [&str; 12] = [
        "connection",
        "keep-alive",
        "proxy-authenticate",
        "proxy-authorization",
        "te",
        "trailer",
        "upgrade",
        "cookie",
        "set-cookie",
        "forwarded",
        "x-forwarded-for",
        "www-authenticate",
    ];
    *name == HOST || *name == AUTHORIZATION || *name == TRANSFER_ENCODING || NAMES.contains(&name.as_str())
}

fn passed(headers: &HeaderMap) -> HeaderMap {
    let kept = headers.iter().filter(|(name, _)| !is_kept_back(name));
    kept.map(|(name, value)| (name.clone(), value.clone())).collect()
}

async fn forward(
    http: &HttpClient,
    origin: &str,
    head: &Parts,
    authorization: Option<&str>,
) -> Result<Response<IncomingBody>, TransportError> {
    let path = head.uri.path_and_query().map_or("/", |path| path.as_str());
    let mut sent = Request::builder().method(head.method.clone()).uri(format!("{origin}{path}"));
    if let Some(headers) = sent.headers_mut() {
        *headers = passed(&head.headers);
        headers.remove(CONTENT_LENGTH);
    }
    if let Some(authorization) = authorization {
        sent = sent.header(AUTHORIZATION, authorization);
    }
    let sent = sent
        .body(Body::empty())
        .map_err(|error| TransportError { failure: TransportFailure::InvalidRequest, message: error.to_string() })?;
    http.send(sent, Deadlines { idle: ANSWER_WITHIN, ..Deadlines::default() }).await
}

fn answer(forwarded: Result<Response<IncomingBody>, TransportError>) -> Response<Body> {
    let Ok(forwarded) = forwarded else { return empty(StatusCode::BAD_GATEWAY) };
    let (head, body) = forwarded.into_parts();
    let mut response = empty(head.status);
    *response.headers_mut() = passed(&head.headers);
    *response.body_mut() = Body::streamed(body);
    response
}

/// `telo-agent relay`: forwards what is asked on `listen` over the socket, for as long as it runs.
#[cfg(unix)]
pub async fn run(listen: &str, socket: PathBuf) -> Result<(), Refusal> {
    let listener = tokio::net::TcpListener::bind(listen).await;
    let listener = listener.map_err(|error| Refusal::other(format!("{listen} cannot be listened on: {error}")))?;
    println!("{LISTENING}");
    let http = HttpClient::unix(socket);
    let handler = move |request: Request<IncomingBody>, _: Peer| {
        let http = http.clone();
        async move {
            if !admitted(request.method(), request.uri()) {
                return empty(StatusCode::FORBIDDEN);
            }
            let (head, _) = request.into_parts();
            answer(forward(&http, "http://agent", &head, None).await)
        }
    };
    serve(Listener::Tcp(listener), options(), handler, std::future::pending()).await;
    Ok(())
}

/// The agent's end: where a relay's requests are sent on to, with whose credential.
pub struct Onward {
    pub http: HttpClient,
    pub origin: String,
    pub authorization: String,
}

impl Onward {
    /// To a control plane, as its agent.
    pub fn to(control_plane: &ControlPlane) -> Self {
        Self {
            http: control_plane.client(),
            origin: control_plane.origin(),
            authorization: control_plane.authorization(),
        }
    }
}

/// Serves [`serve_onward`] at a socket, or at a loopback port, for as long as this is kept.
pub struct Serving(JoinHandle<()>);

impl Serving {
    #[cfg(unix)]
    pub fn at(socket: &Path, onward: Onward) -> std::io::Result<Self> {
        let listener = onward_listener(socket)?;
        Ok(Self(tokio::spawn(serve_onward(Listener::Unix(listener), onward, None))))
    }

    /// Listens on a port of `127.0.0.1` the system gives, for a preparation that shares the machine's loopback
    /// and so is told apart from any other program there by `token` alone: a request is admitted only where its
    /// path begins with the token — `/v2/<token>/…` (a mirror's prefix) or `/<token>/sources` — and goes on without
    /// it. Where the token is not there, or is another, the answer is 403.
    pub async fn loopback(onward: Onward, token: String) -> std::io::Result<(Self, u16)> {
        let listener = tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0)).await?;
        let port = listener.local_addr()?.port();
        let serving = serve_onward(Listener::Tcp(listener), onward, Some(token));
        Ok((Self(tokio::spawn(serving)), port))
    }

    /// A relay is reached over a Unix socket, which a driver of this platform does not make.
    #[cfg(not(unix))]
    pub fn at(socket: &Path, _: Onward) -> std::io::Result<Self> {
        Err(std::io::Error::new(
            std::io::ErrorKind::Unsupported,
            format!("{}: a relay listens on a Unix socket, which this platform has none of", socket.display()),
        ))
    }
}

impl Drop for Serving {
    fn drop(&mut self) {
        self.0.abort();
    }
}

#[cfg(unix)]
fn onward_listener(socket: &Path) -> std::io::Result<tokio::net::UnixListener> {
    let listener = tokio::net::UnixListener::bind(socket)?;
    // The relay is another user. What it may ask is what is admitted here, whoever asks; the directory above
    // is this agent's alone, so nobody else on the machine reaches it.
    crate::platform::set_mode(socket, 0o666)?;
    Ok(listener)
}

/// The path of a request of a loopback relay without its token, where it holds it.
fn unlocked(token: &str, uri: &Uri) -> Option<Uri> {
    let same = |segment: &str| {
        segment.len() == token.len() && segment.bytes().zip(token.bytes()).fold(0, |all, (a, b)| all | (a ^ b)) == 0
    };
    let path = uri.path();
    let rest = if let Some(below) = path.strip_prefix("/v2/") {
        let (segment, rest) = below.split_once('/')?;
        same(segment).then(|| format!("/v2/{rest}"))?
    } else {
        let below = path.strip_prefix('/')?;
        let (segment, rest) = below.split_once('/')?;
        same(segment).then(|| format!("/{rest}"))?
    };
    match uri.query() {
        Some(query) => format!("{rest}?{query}").parse().ok(),
        None => rest.parse().ok(),
    }
}

/// Answers what is asked at `listener`, up to the bytes one preparation, or one image, may be; with a `token`
/// only what is asked under it.
async fn serve_onward(listener: Listener, onward: Onward, token: Option<String>) {
    let onward = Arc::new(onward);
    let relayed = Arc::new(AtomicU64::new(0));
    let token = Arc::new(token);
    let handler = move |request: Request<IncomingBody>, _: Peer| {
        let (onward, relayed, token) = (Arc::clone(&onward), Arc::clone(&relayed), Arc::clone(&token));
        async move {
            let (mut head, _) = request.into_parts();
            if let Some(token) = token.as_ref() {
                match unlocked(token, &head.uri) {
                    Some(uri) => head.uri = uri,
                    None => return empty(StatusCode::FORBIDDEN),
                }
            }
            if !admitted(&head.method, &head.uri) {
                return empty(StatusCode::FORBIDDEN);
            }
            if relayed.load(Ordering::Relaxed) >= RELAYED_BYTES {
                return empty(StatusCode::TOO_MANY_REQUESTS);
            }
            let forwarded = held(&onward, &head).await;
            if let Err(error) = &forwarded {
                tracing::info!(why = error.message, "what was asked through this agent was not answered");
            }
            counted(answer(forwarded), relayed)
        }
    };
    serve(listener, options(), handler, std::future::pending()).await;
}

/// Whether a preparation may ask this of the mirror: the registries and the sources, and only to read them.
pub fn mirror_admits(method: &Method, uri: &Uri) -> bool {
    admitted(method, uri)
}

/// What a cluster's relay sends on for a preparation it admitted: `head` at `path_and_query` of the control
/// plane where one is given (an archive's path), else as asked, with the credential, held while the control plane
/// accepts no connection and counted against what that preparation may fetch.
pub async fn relayed_read(
    onward: &Onward,
    mut head: Parts,
    path_and_query: Option<&str>,
    relayed: Arc<AtomicU64>,
) -> Response<Body> {
    if relayed.load(Ordering::Relaxed) >= RELAYED_BYTES {
        return empty(StatusCode::TOO_MANY_REQUESTS);
    }
    if let Some(path_and_query) = path_and_query {
        match path_and_query.parse() {
            Ok(uri) => head.uri = uri,
            Err(_) => return empty(StatusCode::BAD_GATEWAY),
        }
    }
    let forwarded = held(onward, &head).await;
    if let Err(error) = &forwarded {
        tracing::info!(why = error.message, "what was asked through this agent was not answered");
    }
    counted(answer(forwarded), relayed)
}

/// A read sent on, and sent again while the control plane accepts no connection, for as long as the machine's
/// proxy holds a request for it: on its own machine it is reached over its socket, where nothing holds a request
/// while it starts again.
async fn held(onward: &Onward, head: &Parts) -> Result<Response<IncomingBody>, TransportError> {
    let until = Instant::now() + CONTROL_PLANE_HOLD;
    loop {
        match forward(&onward.http, &onward.origin, head, Some(&onward.authorization)).await {
            Err(error) if error.failure == TransportFailure::Unreachable && Instant::now() < until => {
                sleep(PROXY_PAUSE).await;
            }
            forwarded => return forwarded,
        }
    }
}

/// An answer whose bytes are counted, and which breaks off past what a preparation may fetch.
fn counted(response: Response<Body>, relayed: Arc<AtomicU64>) -> Response<Body> {
    response.map(|body| Body::streamed(Counted { body, relayed }))
}

struct Counted {
    body: Body,
    relayed: Arc<AtomicU64>,
}

impl http_body::Body for Counted {
    type Data = bytes::Bytes;
    type Error = telorun_http_transport::BodyError;

    fn poll_frame(
        self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<Option<Result<http_body::Frame<Self::Data>, Self::Error>>> {
        let this = self.get_mut();
        let polled = std::pin::Pin::new(&mut this.body).poll_frame(cx);
        if let std::task::Poll::Ready(Some(Ok(frame))) = &polled {
            let length = frame.data_ref().map_or(0, |data| data.len() as u64);
            if this.relayed.fetch_add(length, Ordering::Relaxed).saturating_add(length) > RELAYED_BYTES {
                return std::task::Poll::Ready(Some(Err("more was fetched than may be".into())));
            }
        }
        polled
    }

    fn is_end_stream(&self) -> bool {
        self.body.is_end_stream()
    }

    fn size_hint(&self) -> http_body::SizeHint {
        self.body.size_hint()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn registries_and_sources_are_read_and_nothing_else_is_asked() {
        let is = |method: Method, uri: &str| admitted(&method, &uri.parse().unwrap());
        for uri in ["/v2/", "/v2/telorun/node/manifests/1?ns=docker.io", "/sources?url=https%3A%2F%2Fa%2Fb"] {
            assert!(is(Method::GET, uri) && is(Method::HEAD, uri), "{uri}");
            assert!(!is(Method::POST, uri) && !is(Method::PUT, uri), "{uri}");
        }
        for uri in [
            "/",
            "/healthz",
            "/deploy/v1/access",
            "/agent/v1/desired",
            "/v2/../agent/v1/desired",
            "/v2/%2e%2e/agent",
            "/sources/../agent/v1/desired",
            "/v2x",
        ] {
            assert!(!is(Method::GET, uri), "{uri}");
        }
    }

    #[test]
    fn a_loopback_relay_takes_only_what_is_asked_under_its_token_and_sends_it_on_without() {
        let token = "ab12";
        let opened = |uri: &str| unlocked(token, &uri.parse().unwrap()).map(|uri| uri.to_string());
        assert_eq!(opened("/v2/ab12/acme/lib/manifests/1?ns=x").as_deref(), Some("/v2/acme/lib/manifests/1?ns=x"));
        assert_eq!(opened("/ab12/sources?url=a").as_deref(), Some("/sources?url=a"));
        for refused in ["/v2/acme/lib/manifests/1", "/v2/ab13/acme", "/v2/ab12", "/sources", "/ab13/sources", "/ab12", "/"] {
            assert_eq!(opened(refused), None, "{refused}");
        }
        // What is under the token is held to what a preparation may ask as ever.
        let under = opened("/ab12/agent/v1/desired").unwrap();
        assert!(!admitted(&Method::GET, &under.parse().unwrap()));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_read_waits_for_a_control_plane_that_starts_again() {
        let directory = tempfile::tempdir().unwrap();
        let (agent, control_plane) = (directory.path().join("agent.sock"), directory.path().join("cp.sock"));
        let onward = Onward {
            http: HttpClient::unix(&control_plane),
            origin: "http://cp".into(),
            authorization: "Basic a".into(),
        };
        let _serving = Serving::at(&agent, onward).unwrap();
        let asked = tokio::spawn(async move {
            let request = Request::builder().uri("http://agent/v2/").body(Body::empty()).unwrap();
            HttpClient::unix(agent).send(request, Deadlines::default()).await.map(|answer| answer.status())
        });
        sleep(Duration::from_millis(500)).await;
        let listener = tokio::net::UnixListener::bind(&control_plane).unwrap();
        let handler = |_: Request<IncomingBody>, _: Peer| async { empty(StatusCode::OK) };
        tokio::spawn(serve(Listener::Unix(listener), options(), handler, std::future::pending()));
        assert_eq!(asked.await.unwrap().unwrap(), StatusCode::OK);
    }
}
