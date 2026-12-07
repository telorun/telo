//! The runner protocol (`packages/runner-protocol/README.md`) at `/runner/v1/…`: editor sessions under the control
//! plane's own accounts. Every route takes an account's access token for the control plane, bound to a DPoP proof;
//! a deploy token holds no session. Refusals are the deploy protocol's Problem shape with the runner protocol's
//! codes. The routes a session's front serves at `sessionUrl` are never answered here. No Node twin.

mod events;
pub mod runtimes;
mod sessions;
mod shares;

use std::sync::Arc;

use serde_json::{json, Value};
use telo_sessions::directory::Refusal as SessionRefusal;
use telorun_http_transport::http::Method;
use telorun_http_transport::TransportFailure;

use crate::bounds::RUNNER_BODY_BYTES;
use crate::error::Failure;
use crate::host::Host;
use crate::identity::access_tokens::{account_caller, Presented};
use crate::identity::caller::Caller;
use crate::protocol::message::{header, Incoming, Outgoing};
use crate::protocol::refusal::Refusal;
use crate::VERSION;

/// A refusal of the runner protocol.
pub(crate) fn refused(status: u16, code: &'static str, message: impl Into<String>) -> Failure {
    Refusal::runner(SessionRefusal::new(status, code, message)).into()
}

impl From<SessionRefusal> for Failure {
    fn from(refusal: SessionRefusal) -> Self {
        Refusal::runner(refusal).into()
    }
}

fn not_found() -> Failure {
    refused(404, "not_found", "There is no such session.")
}

/// Answers one request below `/runner/v1`; `path` is what follows it.
pub async fn serve(host: &Arc<Host>, incoming: Incoming, path: &str) -> Result<Outgoing, Failure> {
    let method = incoming.head.method.clone();
    let segments: Vec<String> = path
        .trim_start_matches('/')
        .split('/')
        .map(str::to_owned)
        .collect();
    let segments: Vec<&str> = segments.iter().map(String::as_str).collect();
    match (&method, segments.as_slice()) {
        (&Method::GET, ["health"]) => {
            Outgoing::json(200, &json!({ "ok": true, "version": VERSION }))
        }
        (&Method::GET, ["capabilities"]) => Outgoing::json(200, &capabilities(host).await?),
        (&Method::POST, ["probe"]) => {
            authenticate(host, presented_of(host, &incoming)).await?;
            sessions::probe(host).await
        }
        (_, ["sessions", _, "io-tickets" | "io" | "workspace"])
        | (_, ["sessions", _, "workspace", "file"])
        | (_, ["sessions", _, "apps", _, "debug"]) => Err(refused(
            404,
            "not_found",
            "This route is served at the session's sessionUrl, by its front, never here.",
        )),
        (_, ["sessions", ..]) => {
            let caller = authenticate(host, presented_of(host, &incoming)).await?;
            Box::pin(sessions::route(
                host,
                incoming,
                caller,
                &method,
                &segments[1..],
            ))
            .await
        }
        (_, ["shares", ..]) => {
            let caller = authenticate(host, presented_of(host, &incoming)).await?;
            shares::route(host, incoming, caller, &method, &segments[1..]).await
        }
        _ => Err(refused(
            404,
            "not_found",
            "The runner protocol has no such route.",
        )),
    }
}

/// What a request presents to be judged as an account's, taken from it before anything is awaited.
struct Credentials {
    method: String,
    url: String,
    token: Option<String>,
    proof: Option<String>,
}

fn presented_of(host: &Host, incoming: &Incoming) -> Credentials {
    let headers = &incoming.head.headers;
    let token = header(headers, "authorization")
        .and_then(|value| value.split_once(' '))
        .filter(|(scheme, _)| scheme.eq_ignore_ascii_case("dpop"))
        .map(|(_, token)| token.trim().to_owned());
    Credentials {
        method: incoming.head.method.as_str().to_owned(),
        url: format!("{}{}", host.origins.own(), incoming.head.uri.path()),
        token,
        proof: header(headers, "dpop").map(str::to_owned),
    }
}

/// The account a request is, by its access token for the control plane and its proof.
async fn authenticate(host: &Host, credentials: Credentials) -> Result<Caller, Failure> {
    let Some(token) = &credentials.token else {
        return Err(refused(
            401,
            "session_auth_required",
            "Sign in: send an access token as DPoP, with its proof.",
        ));
    };
    let presented = Presented {
        method: &credentials.method,
        url: &credentials.url,
        token,
        proof: credentials.proof.as_deref(),
    };
    account_caller(&host.store, &host.address, &host.nonces, presented)
        .await
        .map_err(runner_coded)
}

/// A refused credential, as the runner protocol codes it: its challenge and nonce kept.
fn runner_coded(failure: Failure) -> Failure {
    let Failure::Refused(refusal) = &failure else {
        return failure;
    };
    if refusal.status_code() != 401 {
        return failure;
    }
    let challenge = refusal.challenge_given().unwrap_or_default().to_owned();
    let code = match () {
        () if challenge.contains("invalid_dpop_proof") => "invalid_dpop_proof",
        () if challenge.contains("use_dpop_nonce") => "use_dpop_nonce",
        () => "invalid_token",
    };
    let detail = refusal
        .document()
        .problem
        .detail
        .clone()
        .unwrap_or_default();
    let mut coded = Refusal::runner(SessionRefusal::new(401, code, detail));
    if !challenge.is_empty() {
        coded = coded.challenge(challenge);
    }
    for (name, value) in refusal.headers() {
        coded = coded.header(name, value.clone());
    }
    coded.into()
}

/// What this control plane serves of the runner protocol: shares only while one can be made.
async fn capabilities(host: &Host) -> Result<Value, Failure> {
    let mut features = json!({ "io": ["tty", "streams"], "ports": true, "teloVersions": true });
    if let Some(agent) = &host.sessions.agent {
        features["agents"] = json!([agent.name]);
    }
    if let Some(shares) = crate::in_read!(&host.store, tx => crate::model::shares::feature(&tx, host).await)? {
        features["shares"] = shares;
    }
    Ok(json!({
        "displayName": host.name,
        "description": "Editor sessions on this control plane's targets, under its accounts.",
        "config": { "schema": { "type": "object", "properties": {}, "additionalProperties": false } },
        "features": features,
        "identity": protected_resource(host),
    }))
}

/// Where the protected resource's metadata is read, the address's path after it (RFC 9728 § 3.1).
pub const RESOURCE_METADATA_PATH: &str = "/.well-known/oauth-protected-resource";

/// RFC 9728: the control plane is the resource, and its own authorization server.
pub fn protected_resource(host: &Host) -> Value {
    json!({
        "resource": host.address,
        "authorization_servers": [host.address],
        "dpop_bound_access_tokens_required": true,
        "dpop_signing_alg_values_supported": ["ES256"],
    })
}

/// A body of JSON; past its bound `413 payload_too_large`, not JSON `400 validation_failed`.
async fn body(incoming: Incoming) -> Result<Value, Failure> {
    let declared = incoming.body.size().unwrap_or(0);
    let too_large = || {
        refused(
            413,
            "payload_too_large",
            format!("The body is larger than {RUNNER_BODY_BYTES} bytes."),
        )
    };
    if declared > RUNNER_BODY_BYTES {
        return Err(too_large());
    }
    let bytes = match incoming.body.read_to_end(RUNNER_BODY_BYTES).await {
        Ok(bytes) => bytes,
        Err(error) if matches!(error.failure, TransportFailure::BodyTooLarge { .. }) => {
            return Err(too_large())
        }
        Err(_) => {
            return Err(SessionRefusal::validation_failed(vec![(
                "/body".into(),
                "was cut off".into(),
            )])
            .into())
        }
    };
    if bytes.is_empty() {
        return Ok(json!({}));
    }
    serde_json::from_slice(&bytes).map_err(|_| {
        SessionRefusal::validation_failed(vec![("/body".into(), "is not JSON".into())]).into()
    })
}
