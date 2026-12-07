//! Answering a request: sent on to the upstream its host leads to, as it stands.

use std::net::SocketAddr;
use std::sync::Arc;

use telorun_http_transport::http::header::{self, HeaderMap, HeaderName, HeaderValue};
use telorun_http_transport::http::uri::Authority;
use telorun_http_transport::http::{Request, Response, StatusCode, Uri};
use telorun_http_transport::{Body, Deadlines, HttpClient, IncomingBody, Upgrade, Upgraded};
use tokio::io::copy_bidirectional;

use crate::bounds::{UPSTREAM_CONNECT_TIMEOUT, UPSTREAM_IDLE_TIMEOUT};
use crate::log::log;
use crate::routes::Routes;

/// Sends each request on by its `Host`. Its connections belong to the runtime it is used on.
#[derive(Clone)]
pub struct Proxy {
    routes: Arc<Routes>,
    client: HttpClient,
}

const DEADLINES: Deadlines = Deadlines { connect: UPSTREAM_CONNECT_TIMEOUT, idle: UPSTREAM_IDLE_TIMEOUT, overall: None };

/// What RFC 9110 §7.6.1 says holds for one connection only, besides what `Connection` names.
const HOP_BY_HOP: [HeaderName; 6] = [
    header::CONNECTION,
    HeaderName::from_static("keep-alive"),
    HeaderName::from_static("proxy-connection"),
    header::TE,
    header::TRANSFER_ENCODING,
    header::UPGRADE,
];

impl Proxy {
    pub fn new(routes: Arc<Routes>) -> Self {
        Self { routes, client: HttpClient::tcp(None, telorun_http_transport::EgressPolicy::open()) }
    }

    /// The answer to `request`.
    pub async fn answer(self, mut request: Request<IncomingBody>) -> Response<Body> {
        let Some(upstream) = host_of(&request).and_then(|host| self.routes.lookup(&host)) else {
            return problem(StatusCode::NOT_FOUND, "host_unrouted", "Nothing is routed at this host.");
        };
        let upgrade = Upgrade::requested(&mut request);
        let Some(sent) = onward(request, upstream, upgrade.is_some()) else {
            return problem(StatusCode::BAD_REQUEST, "target_invalid", "The request's target is not a path.");
        };
        let answer = match self.client.send(sent, DEADLINES).await {
            Ok(answer) => answer,
            Err(error) => {
                log(&format!("the upstream at {upstream} did not answer: {error}"));
                return problem(StatusCode::BAD_GATEWAY, "upstream_unreachable", "The upstream of this host did not answer.");
            }
        };
        match (answer.status(), upgrade) {
            (StatusCode::SWITCHING_PROTOCOLS, Some(upgrade)) => switched(answer, upgrade, upstream),
            (StatusCode::SWITCHING_PROTOCOLS, None) => {
                log(&format!("the upstream at {upstream} switched protocols it was not asked to"));
                problem(StatusCode::BAD_GATEWAY, "upstream_unreachable", "The upstream of this host did not answer.")
            }
            _ => {
                let (mut head, body) = answer.into_parts();
                end_to_end(&mut head.headers);
                Response::from_parts(head, Body::streamed(body))
            }
        }
    }
}

/// The host a request names, without its port: the target's authority, else `Host`.
fn host_of(request: &Request<IncomingBody>) -> Option<String> {
    if let Some(authority) = request.uri().authority() {
        return Some(authority.host().to_owned());
    }
    let host = request.headers().get(header::HOST)?.to_str().ok()?;
    host.parse::<Authority>().ok().map(|authority| authority.host().to_owned())
}

/// `request` as the upstream is sent it: the same method, target, headers and body, less what holds for
/// the client's connection alone. A switch asked for is asked for again.
fn onward(request: Request<IncomingBody>, upstream: SocketAddr, upgrading: bool) -> Option<Request<Body>> {
    let (mut head, body) = request.into_parts();
    let authority = head.uri.authority().cloned();
    let target = head.uri.path_and_query().map_or("/", |target| target.as_str());
    head.uri = format!("http://{upstream}{target}").parse::<Uri>().ok()?;
    if !head.headers.contains_key(header::HOST) {
        // HTTP/2 names its host in the target alone.
        if let Some(host) = authority.and_then(|authority| HeaderValue::from_str(authority.as_str()).ok()) {
            head.headers.insert(header::HOST, host);
        }
    }
    let protocol = head.headers.get(header::UPGRADE).cloned();
    end_to_end(&mut head.headers);
    match (upgrading, protocol) {
        (true, Some(protocol)) => {
            head.headers.insert(header::CONNECTION, HeaderValue::from_static("upgrade"));
            head.headers.insert(header::UPGRADE, protocol);
        }
        // A connection to an upstream is never kept: an address may lead elsewhere a moment later.
        _ => {
            head.headers.insert(header::CONNECTION, HeaderValue::from_static("close"));
        }
    }
    Some(Request::from_parts(head, Body::streamed(body)))
}

/// Removes what holds for one connection only: the hop-by-hop fields and every field `Connection` names.
fn end_to_end(headers: &mut HeaderMap) {
    let named: Vec<HeaderName> = headers
        .get_all(header::CONNECTION)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(','))
        .filter_map(|name| HeaderName::from_bytes(name.trim().as_bytes()).ok())
        .collect();
    for name in named.iter().chain(HOP_BY_HOP.iter()) {
        headers.remove(name);
    }
}

/// The client is switched too, and the two connections carry each other's bytes until either ends.
fn switched(answer: Response<IncomingBody>, upgrade: Upgrade, upstream: SocketAddr) -> Response<Body> {
    let mut headers = answer.headers().clone();
    let protocol = headers.get(header::UPGRADE).cloned();
    end_to_end(&mut headers);
    headers.insert(header::CONNECTION, HeaderValue::from_static("upgrade"));
    if let Some(protocol) = protocol {
        headers.insert(header::UPGRADE, protocol);
    }
    upgrade.accept(headers, move |mut client| async move {
        let mut upstream_side = match Upgraded::of(answer).await {
            Ok(upgraded) => upgraded,
            Err(error) => {
                log(&format!("the upstream at {upstream} switched and then failed: {error}"));
                return;
            }
        };
        // Either side ending ends both; how is no one's to be told.
        let _ = copy_bidirectional(&mut client, &mut upstream_side).await;
    })
}

/// A refusal as an RFC 9457 problem: `code` is what a client reads.
fn problem(status: StatusCode, code: &str, detail: &str) -> Response<Body> {
    let body = serde_json::json!({
        "type": "about:blank",
        "title": status.canonical_reason().unwrap_or("Error"),
        "status": status.as_u16(),
        "code": code,
        "detail": detail,
    });
    let mut response = Response::new(Body::from(body.to_string()));
    *response.status_mut() = status;
    response.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static("application/problem+json"));
    response
}
