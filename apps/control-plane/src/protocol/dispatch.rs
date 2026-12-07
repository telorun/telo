//! The one order every request is judged in. No Node twin.

use std::collections::BTreeMap;
use std::sync::Arc;

use serde_json::{json, Value};
use telorun_deploy_protocol::{
    etag_of, match_request, missing_features, query_violations, version_of_etag, violations, Content, IfMatch,
    MatchedRequest, ProblemCode, RequestDefinition, TokenKind, Violation,
};
use telorun_http_transport::http::header::{CONTENT_TYPE, ETAG};
use telorun_http_transport::http::request;
use tokio::sync::{OwnedSemaphorePermit, Semaphore};

use super::discovery::GENERATION_PATH;
use super::features::advertised;
use super::handlers::{again, check, mode_of, read, stream, write, writes_first, Answer, Call, Mode};
use super::idempotency::{body_fingerprint, key_of, record_key, used_for, KeyUse};
use super::message::{body_failure, header, Incoming, Outgoing};
use super::pages::Page;
use super::refusal::Refusal;
use super::scope::{permit_in_scope, permit_on_host, resolve_scope, Scope};
use crate::bounds::JSON_BODY_BYTES;
use crate::error::Failure;
use crate::host::Host;
use crate::identity::access_tokens::{account_caller, Presented};
use crate::identity::caller::{still_works, Caller, Origin};
use crate::identity::tokens::{caller_of, hash_of_ours, record_use};
use crate::store::Tx;
use crate::{in_read, in_write};

pub fn unauthorized() -> Refusal {
    Refusal::new(ProblemCode::Unauthorized)
        .detail("Send a deploy token of this control plane, or an access token of its sign-in with a DPoP proof.")
}

/// A request below the generation's `url`: `path` is relative to it, as it was sent.
pub async fn dispatch(host: &Arc<Host>, incoming: Incoming, path: &str) -> Result<Outgoing, Failure> {
    let caller = authenticate(host, &incoming.head).await?;
    let method = incoming.head.method.as_str().to_owned();
    let not_found = || Failure::from(Refusal::new(ProblemCode::NotFound));
    let MatchedRequest { request: definition, parameters } = match_request(&method, path).ok_or_else(not_found)?;
    let features = advertised();
    let unsupported = |feature: Option<&str>| Refusal::new(ProblemCode::FeatureUnsupported).with("feature", feature);
    let served = definition.feature.is_none_or(|feature| features.contains(&feature.as_str()));
    let Some(mode) = mode_of(definition.id).filter(|_| served) else {
        return Err(unsupported(definition.feature.map(|feature| feature.as_str())).into());
    };
    let query = incoming.query();
    let if_match = incoming.header("if-match").map(str::to_owned);
    let key = incoming.header("idempotency-key").map(str::to_owned);
    let headers = matches!(mode, Mode::Stream).then(|| incoming.head.headers.clone()).unwrap_or_default();
    let origin = incoming.origin.clone();
    // Held for as long as the body is.
    let mut held = None;
    let (body, source) = match definition.request {
        Content::Json(shape) => {
            let (body, permit) = json_body(incoming, JSON_BODY_BYTES, &host.limits.json_bytes).await?;
            held = Some(permit);
            let mut found = query_violations(definition.id, &query);
            let of_body = violations(shape, &body).unwrap_or_default();
            found.extend(of_body.into_iter().map(|mut violation| {
                violation.pointer.insert_str(0, "/body");
                violation
            }));
            valid(found)?;
            (body, None)
        }
        _ => {
            valid(query_violations(definition.id, &query))?;
            (Value::Null, Some(incoming.body))
        }
    };
    let carried = matches!(definition.request, Content::Json(_)).then_some(&body);
    if let Some(missing) = missing_features(definition.id, carried, &query, &features).first() {
        return Err(unsupported(Some(missing.as_str())).into());
    }
    let page = Page::read(&format!("{} {}", definition.id, json!(parameters)), &query)?;
    let asked = Asked { host, definition, parameters, query, body: &body, caller, origin, page, if_match };
    let outgoing = match mode {
        Mode::Stream => {
            let scope = in_read!(&host.store, tx => asked.judged(&tx).await.map(|call| call.scope))?;
            let source = source.ok_or_else(|| Failure::internal("a stream has a body of JSON"))?;
            stream(definition.id, &asked.call(scope, None), source, &headers).await
        }
        Mode::Check if writes_first(definition.id) => {
            let request = format!("{method} {path}");
            let fingerprint = body_fingerprint(&body);
            let (answer, scope) = in_write!(&host.store, tx => {
                if !still_works(&tx, asked.caller.credential, &asked.caller.token_id).await? {
                    return Err(unauthorized().into());
                }
                let call = asked.judged(&tx).await?;
                let principal = &asked.caller.principal.id;
                let used = key_of(definition, key.as_deref())?
                    .map(|key| KeyUse { principal, request: &request, key, fingerprint: &fingerprint });
                let answer = decided(&tx, &call, used).await?;
                Ok((answer, call.scope))
            })?;
            check(definition.id, &asked.call(scope, None), Some(answer)).await
        }
        Mode::Check => {
            let scope = in_read!(&host.store, tx => asked.judged(&tx).await.map(|call| call.scope))?;
            check(definition.id, &asked.call(scope, None), None).await
        }
        Mode::Read => {
            let answer = in_read!(&host.store, tx => {
                let call = asked.judged(&tx).await?;
                read(definition.id, &tx, &call).await
            })?;
            Ok(outgoing(definition, answer))
        }
        Mode::Write => {
            let request = format!("{method} {path}");
            let fingerprint = body_fingerprint(&body);
            let answer = in_write!(&host.store, tx => {
                // What it is about to decide is decided by a credential that still works.
                if !still_works(&tx, asked.caller.credential, &asked.caller.token_id).await? {
                    return Err(unauthorized().into());
                }
                let call = asked.judged(&tx).await?;
                let principal = &asked.caller.principal.id;
                let used = key_of(definition, key.as_deref())?
                    .map(|key| KeyUse { principal, request: &request, key, fingerprint: &fingerprint });
                decided(&tx, &call, used).await
            })?;
            Ok(outgoing(definition, answer))
        }
    };
    drop(held);
    outgoing
}

async fn decided(tx: &Tx<'_>, call: &Call<'_>, key: Option<KeyUse<'_>>) -> Result<Answer, Failure> {
    let definition = call.definition;
    let Some(key) = key else { return write(definition.id, tx, call).await };
    if let Some((status, resource)) = used_for(tx, &key).await? {
        let Some(mut answer) = again(definition.id, tx, call, &resource).await? else {
            let gone = Refusal::new(ProblemCode::NotFound).detail("What the Idempotency-Key created is gone.");
            return Err(gone.into());
        };
        answer.status = Some(status);
        answer.created = Some(resource);
        return Ok(answer);
    }
    let answer = write(definition.id, tx, call).await?;
    let Some(created) = &answer.created else {
        return Err(Failure::internal(format!("{} does not say what it created", definition.id)));
    };
    record_key(tx, &key, answer.status.unwrap_or(first_status(definition)), created).await?;
    Ok(answer)
}

/// A request whose shape is right.
struct Asked<'a> {
    host: &'a Arc<Host>,
    definition: &'static RequestDefinition,
    parameters: BTreeMap<&'static str, String>,
    query: Vec<(String, String)>,
    body: &'a Value,
    caller: Caller,
    origin: Origin,
    page: Page,
    if_match: Option<String>,
}

impl Asked<'_> {
    /// Judged by what the store holds in the transaction.
    async fn judged(&self, tx: &Tx<'_>) -> Result<Call<'_>, Failure> {
        permit_on_host(self.definition, &self.caller)?;
        let scope = resolve_scope(tx, self.definition, &self.parameters, self.body, &self.caller).await?;
        permit_in_scope(self.definition, &self.query, &scope, &self.caller)?;
        let if_match = precondition(self.definition, self.if_match.as_deref())?;
        Ok(self.call(scope, if_match))
    }

    fn call(&self, scope: Scope, if_match: Option<i64>) -> Call<'_> {
        Call {
            host: self.host,
            definition: self.definition,
            parameters: &self.parameters,
            query: &self.query,
            body: self.body,
            caller: &self.caller,
            origin: &self.origin,
            page: &self.page,
            scope,
            if_match,
        }
    }
}

/// Whether a path below the address is below the generation's `url`.
pub fn below_generation(below: &str) -> bool {
    below.strip_prefix(GENERATION_PATH).is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
}

/// A deploy token as `Bearer`, or an account's access token as `DPoP` with its proof.
async fn authenticate(host: &Host, head: &request::Parts) -> Result<Caller, Failure> {
    let headers = &head.headers;
    let (scheme, token) =
        header(headers, "authorization").and_then(|value| value.split_once(' ')).ok_or_else(unauthorized)?;
    if scheme.eq_ignore_ascii_case("dpop") {
        let url = format!("{}{}", host.origins.own(), head.uri.path());
        let presented =
            Presented { method: head.method.as_str(), url: &url, token: token.trim(), proof: header(headers, "dpop") };
        return account_caller(&host.store, &host.address, &host.nonces, presented).await;
    }
    let hash = Some(token)
        .filter(|_| scheme.eq_ignore_ascii_case("bearer"))
        .and_then(|token| hash_of_ours(token.trim(), TokenKind::Deploy, &host.address))
        .ok_or_else(unauthorized)?;
    let found = in_read!(&host.store, tx => caller_of(&tx, &hash).await)?;
    let (caller, use_is_recorded) = found.ok_or_else(unauthorized)?;
    if use_is_recorded {
        in_write!(&host.store, tx => record_use(&tx, &caller.token_id).await)?;
    }
    Ok(caller)
}

fn valid(found: Vec<Violation>) -> Result<(), Refusal> {
    if found.is_empty() {
        Ok(())
    } else {
        Err(Refusal::violations(found, ""))
    }
}

/// The version `If-Match` names, where the request takes one.
fn precondition(definition: &RequestDefinition, header: Option<&str>) -> Result<Option<i64>, Refusal> {
    match (definition.if_match, header) {
        (IfMatch::None, _) | (IfMatch::Optional, None) => Ok(None),
        (IfMatch::Required, None) => {
            Err(Refusal::new(ProblemCode::PreconditionRequired).detail("Send the version read last as If-Match."))
        }
        (_, Some(tag)) => match version_of_etag(tag).and_then(|version| i64::try_from(version).ok()) {
            Some(version) => Ok(Some(version)),
            None => Err(Refusal::new(ProblemCode::VersionMismatch).with("currentVersion", Value::Null)),
        },
    }
}

/// A body of JSON, and the room it takes among those in flight.
pub async fn json_body(
    incoming: Incoming,
    limit: u64,
    in_flight: &Arc<Semaphore>,
) -> Result<(Value, OwnedSemaphorePermit), Failure> {
    let declared = incoming.body.size().unwrap_or(limit);
    if declared > limit {
        return Err(Refusal::malformed("/body", &format!("The body is larger than {limit} bytes.")).into());
    }
    let room = u32::try_from(declared.max(1)).unwrap_or(u32::MAX);
    let permit = Arc::clone(in_flight).try_acquire_many_owned(room).map_err(|_| Refusal::busy())?;
    let json = incoming
        .header("content-type")
        .is_some_and(|of| of.split(';').next().is_some_and(|of| of.trim().eq_ignore_ascii_case("application/json")));
    let bytes = incoming.body.read_to_end(limit).await.map_err(|error| body_failure(error.failure, limit))?;
    // `Empty` is also written as no body at all.
    if bytes.is_empty() {
        return Ok((json!({}), permit));
    }
    if !json {
        return Err(Refusal::malformed("/body", "The body is not application/json.").into());
    }
    let value = serde_json::from_slice(&bytes).map_err(|_| Refusal::malformed("/body", "The body is not JSON."))?;
    Ok((value, permit))
}

fn first_status(definition: &RequestDefinition) -> u16 {
    definition.responses.first().map_or(200, |(status, _)| *status)
}

fn outgoing(definition: &RequestDefinition, answer: Answer) -> Outgoing {
    let mut outgoing = Outgoing::empty(answer.status.unwrap_or(first_status(definition)));
    if let Some(version) = answer.version.filter(|_| definition.etag).and_then(|version| u64::try_from(version).ok()) {
        outgoing = outgoing.header(ETAG, etag_of(version));
    }
    match answer.body {
        Some(body) => outgoing.header(CONTENT_TYPE, "application/json").body(body),
        None => outgoing,
    }
}
