//! One origin: the deploy protocol here, and what else is served beside it. No Node twin.

use std::sync::Arc;
use std::time::Instant;

use telorun_application_archive::CLOSURE_BOUNDS;
use telorun_deploy_protocol::{ProblemCode, CERTIFICATES_PATH};
use telorun_http_transport::http::header::CONTENT_TYPE;
use telorun_http_transport::http::{HeaderMap, Method};
use telorun_http_transport::{Body, IncomingBody, Peer, Request, Response, ServerOptions};

use crate::agents::{self, AGENTS_PATH};
use crate::bounds::{STOP_GRACE, USER_AGENT_CHARACTERS};
use crate::certificate_authority::certificates_in_effect;
use crate::error::Failure;
use crate::host::Host;
use crate::identity::caller::Origin;
use crate::identity::client_address::client_address;
use crate::mirror::registry::{self, REGISTRY_PATH};
use crate::mirror::sources::{self, SOURCES_PATH};
use crate::oauth::cors::{self, Class, DISCOVERY_PATH};
use crate::oauth::{self, endpoints::metadata, METADATA_PATH, SIGN_IN_PAGE_PATH};
use crate::protocol::discovery::{discovery, GENERATION_PATH, ID_TOKEN_PATH, RUNNER_PATH, SIGN_IN_PATH};
use crate::protocol::dispatch::below_generation;
use crate::protocol::dispatch::dispatch;
use crate::protocol::exchanges::{id_token, sign_in};
use crate::protocol::message::{header, Challenge, Incoming, Outgoing};
use crate::protocol::refusal::Refusal;
use crate::store::StoreErrorKind;
use crate::studio;
use crate::{in_read, values, VERSION};

const HEALTH_PATH: &str = "/healthz";

/// Each request narrows what its own body may hold.
pub fn options() -> ServerOptions {
    ServerOptions {
        body_bytes: CLOSURE_BOUNDS.max_compressed_bytes,
        shutdown_grace: STOP_GRACE,
        ..ServerOptions::default()
    }
}

/// Answers one request.
pub async fn answer(host: Arc<Host>, request: Request<IncomingBody>, peer: Peer) -> Response<Body> {
    let started = Instant::now();
    let (head, body) = request.into_parts();
    let origin = origin_of(&host, &head.headers, peer);
    let (method, path) = (head.method.clone(), head.uri.path().to_owned());
    let challenge = challenge_of(&host, method.as_str(), &path);
    let class = cors::class_of(&host, &path);
    let page = header(&head.headers, "origin").map(str::to_owned);
    // A page's origin is judged before anything else of the request.
    let outgoing = match cors::judge(&host, class, page.as_deref()).await {
        Err(failure) => Outgoing::refusal(&refusal_of(failure), challenge),
        Ok(sharing) if method == Method::OPTIONS && class != Class::Unshared && page.is_some() => {
            cors::preflight(&sharing)
        }
        Ok(sharing) => {
            let incoming = Incoming { head, body, origin };
            let outgoing = match routed(&host, incoming, &path).await {
                Ok(outgoing) => outgoing,
                Err(failure) => Outgoing::refusal(&refusal_of(failure), challenge),
            };
            cors::shared(outgoing, &sharing)
        }
    };
    if path != HEALTH_PATH {
        let took = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
        tracing::info!(method = %method, path, status = outgoing.status, milliseconds = took, "answered");
    }
    outgoing.into_response()
}

async fn routed(host: &Arc<Host>, incoming: Incoming, path: &str) -> Result<Outgoing, Failure> {
    let not_found = || Failure::from(Refusal::new(ProblemCode::NotFound));
    let method = &incoming.head.method;
    let reads = matches!(*method, Method::GET | Method::HEAD);
    // At Studio's own host only Studio is answered.
    if let Some(studio) = host.studio.url.as_deref().filter(|_| at_studio_host(host, &incoming.head)) {
        return match reads && studio::serves("", path) {
            true => Ok(studio::answer_at_own_host(host, studio, method, path)),
            false => Err(not_found()),
        };
    }
    if path == HEALTH_PATH && reads {
        in_read!(&host.store, tx => tx.all("SELECT 1 AS live", values![]).await)?;
        return Outgoing::json(200, &serde_json::json!({ "status": "ok", "version": VERSION }));
    }
    if reads && path.strip_prefix(DISCOVERY_PATH) == Some(&host.root) {
        return Outgoing::json(200, &discovery(&host.address, &host.name, VERSION));
    }
    if reads && path.strip_prefix(METADATA_PATH) == Some(&host.root) {
        return Outgoing::json(200, &metadata(host));
    }
    if reads && path.strip_prefix(crate::runner::RESOURCE_METADATA_PATH) == Some(&host.root) {
        return Outgoing::json(200, &crate::runner::protected_resource(host));
    }
    if reads && path == CERTIFICATES_PATH {
        return certificates(host).await;
    }
    // A registry's and a source's addresses are of the origin, whatever the path of the control plane's own.
    if path == REGISTRY_PATH || path.strip_prefix(REGISTRY_PATH).is_some_and(|rest| rest.starts_with('/')) {
        return Box::pin(registry::serve(host, incoming, path)).await;
    }
    if path == SOURCES_PATH {
        return Box::pin(sources::serve(host, incoming)).await;
    }
    if reads && studio::serves(&host.root, path) {
        return Ok(studio::answer(host, method, path, incoming.head.uri.query()));
    }
    let below = path.strip_prefix(host.root.as_str()).ok_or_else(not_found)?;
    if below == SIGN_IN_PAGE_PATH || below.starts_with("/oauth/") {
        return Box::pin(oauth::serve(host, incoming, below)).await?.ok_or_else(not_found);
    }
    match below {
        SIGN_IN_PATH if *method == Method::POST => Box::pin(sign_in(host, incoming)).await,
        ID_TOKEN_PATH if *method == Method::POST => Box::pin(id_token(host, incoming)).await,
        _ if is_runner(below) => {
            let rest = below[RUNNER_PATH.len()..].to_owned();
            Box::pin(crate::runner::serve(host, incoming, &rest)).await
        }
        _ if below.starts_with(AGENTS_PATH) => {
            let rest = below[AGENTS_PATH.len()..].to_owned();
            Box::pin(agents::serve(host, incoming, &rest)).await
        }
        _ => {
            let relative = below.strip_prefix(GENERATION_PATH).and_then(|rest| rest.strip_prefix('/'));
            let relative = relative.ok_or_else(not_found)?.to_owned();
            Box::pin(dispatch(host, incoming, &relative)).await
        }
    }
}

/// Whether a request names Studio's own host (`TELO_CONTROL_PLANE_STUDIO_URL`), by its `Host` or its target's
/// authority; any port is the proxy's in front.
fn at_studio_host(host: &Host, head: &telorun_http_transport::http::request::Parts) -> bool {
    let Some(studio) = host.studio.host() else { return false };
    let authority = head.uri.authority().map(|authority| authority.as_str()).or_else(|| header(&head.headers, "host"));
    let named = authority.and_then(|authority| url::Url::parse(&format!("http://{authority}/")).ok());
    named.and_then(|url| url.host_str().map(str::to_ascii_lowercase)).is_some_and(|named| named == studio)
}

/// The scheme a route takes its credential in: every registry client reads a `Bearer` challenge as the
/// address of a token service, so the registry, the sources and the agents' own requests ask for `Basic`.
fn challenge_of(host: &Host, method: &str, path: &str) -> Challenge {
    let registry = path == REGISTRY_PATH || path.strip_prefix(REGISTRY_PATH).is_some_and(|rest| rest.starts_with('/'));
    if registry || path == SOURCES_PATH {
        return Challenge::Basic;
    }
    let below = path.strip_prefix(host.root.as_str());
    if below.is_some_and(below_generation) {
        return Challenge::BearerOrDpop;
    }
    if below.is_some_and(is_runner) {
        return Challenge::Dpop;
    }
    match below.and_then(|below| below.strip_prefix(AGENTS_PATH)) {
        Some(rest) => agents::challenge(method, rest),
        None => Challenge::Bearer,
    }
}

/// Whether a path below the address is the runner protocol's.
pub fn is_runner(below: &str) -> bool {
    below.strip_prefix(RUNNER_PATH).is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
}

fn origin_of(host: &Host, headers: &HeaderMap, peer: Peer) -> Origin {
    let forwarded = headers.get_all("x-forwarded-for").into_iter().filter_map(|value| value.to_str().ok());
    let client = client_address(&host.trusted_proxies, peer.address.map(|address| address.ip()), forwarded);
    Origin {
        client_address: client.map(|address| address.to_string()),
        user_agent: header(headers, "user-agent").map(|text| text.chars().take(USER_AGENT_CHARACTERS).collect()),
    }
}

/// What a client verifies the address by, read before it has a credential to send.
async fn certificates(host: &Host) -> Result<Outgoing, Failure> {
    let pem = in_read!(&host.store, tx => certificates_in_effect(&tx, host.tokens.vouched).await)?;
    let pem = pem.ok_or_else(|| Refusal::new(ProblemCode::NotFound))?;
    Ok(Outgoing::empty(200).header(CONTENT_TYPE, "application/x-pem-file").body(pem))
}

/// Only a refusal is told as it is; everything else is the log's.
fn refusal_of(failure: Failure) -> Refusal {
    let store = |kind: StoreErrorKind| match kind {
        StoreErrorKind::Full => {
            Refusal::new(ProblemCode::StorageFull).detail("The control plane's store has no room left.")
        }
        StoreErrorKind::Busy => Refusal::busy(),
        StoreErrorKind::Unavailable | StoreErrorKind::Conflict => {
            Refusal::unavailable("The control plane's store is not available now.")
        }
        StoreErrorKind::Other => failed(),
    };
    let refusal = match &failure {
        Failure::Refused(refusal) => return refusal.clone(),
        Failure::Store(error) => store(error.kind),
        Failure::LeaseLost(_) | Failure::Internal(_) => failed(),
    };
    tracing::error!(error = %failure, "a request failed");
    refusal
}

fn failed() -> Refusal {
    Refusal::new(ProblemCode::InternalError).detail("The control plane failed.")
}
