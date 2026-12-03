//! The one way out of a preparation. In the preparation's network a **relay** listens, which holds no
//! credential and forwards `GET` and `HEAD` over a Unix socket; the agent answers at the other end, holds
//! each request to what it may be, and adds the credential. No Node twin.

use std::os::unix::fs::PermissionsExt;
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
use tokio::net::{TcpListener, UnixListener};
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

/// `telo-deploy-agent relay`: forwards what is asked on `listen` over the socket, for as long as it runs.
pub async fn run(listen: &str, socket: PathBuf) -> Result<(), Refusal> {
    let listener = TcpListener::bind(listen).await;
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

/// Serves [`serve_onward`] at a socket for as long as this is kept.
pub struct Serving(JoinHandle<()>);

impl Serving {
    pub fn at(socket: &Path, onward: Onward) -> std::io::Result<Self> {
        let listener = onward_listener(socket)?;
        Ok(Self(tokio::spawn(serve_onward(listener, onward))))
    }
}

impl Drop for Serving {
    fn drop(&mut self) {
        self.0.abort();
    }
}

fn onward_listener(socket: &Path) -> std::io::Result<UnixListener> {
    let listener = UnixListener::bind(socket)?;
    // The relay is another user. What it may ask is what is admitted here, whoever asks; the directory above
    // is this agent's alone, so nobody else on the machine reaches it.
    std::fs::set_permissions(socket, std::fs::Permissions::from_mode(0o666))?;
    Ok(listener)
}

/// Answers what is asked over the socket, up to the bytes one preparation, or one image, may be.
async fn serve_onward(listener: UnixListener, onward: Onward) {
    let onward = Arc::new(onward);
    let relayed = Arc::new(AtomicU64::new(0));
    let handler = move |request: Request<IncomingBody>, _: Peer| {
        let (onward, relayed) = (Arc::clone(&onward), Arc::clone(&relayed));
        async move {
            if !admitted(request.method(), request.uri()) {
                return empty(StatusCode::FORBIDDEN);
            }
            if relayed.load(Ordering::Relaxed) >= RELAYED_BYTES {
                return empty(StatusCode::TOO_MANY_REQUESTS);
            }
            let (head, _) = request.into_parts();
            let forwarded = held(&onward, &head).await;
            if let Err(error) = &forwarded {
                tracing::info!(why = error.message, "what was asked through this agent was not answered");
            }
            counted(answer(forwarded), relayed)
        }
    };
    serve(Listener::Unix(listener), options(), handler, std::future::pending()).await;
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
        let listener = UnixListener::bind(&control_plane).unwrap();
        let handler = |_: Request<IncomingBody>, _: Peer| async { empty(StatusCode::OK) };
        tokio::spawn(serve(Listener::Unix(listener), options(), handler, std::future::pending()));
        assert_eq!(asked.await.unwrap().unwrap(), StatusCode::OK);
    }
}
