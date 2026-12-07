//! The session origin's routes, served by the front itself: the workspace,
//! `io-tickets`, the byte channel and each app's debug stream (the runner
//! protocol's *session origin* routes). Every route but the byte channel takes an
//! access token and its DPoP proof; a request whose `Origin` is not admitted is
//! refused whatever it carries. No Node twin — the crate runs where no runtime is
//! (see the crate README).

use std::convert::Infallible;
use std::sync::Arc;
use std::time::{Duration, Instant};

use bytes::Bytes;
use futures_util::{SinkExt, StreamExt};
use http_body_util::combinators::BoxBody;
use http_body_util::{BodyExt, Full, Limited, StreamBody};
use hyper::body::{Frame, Incoming};
use hyper::header::{self, HeaderMap, HeaderValue};
use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper::{Method, Request, Response, StatusCode};
use hyper_util::rt::TokioIo;
use serde_json::{json, Value};
use tokio::net::TcpListener;
use tokio::sync::{broadcast, mpsc};
use tokio_tungstenite::tungstenite::handshake::derive_accept_key;
use tokio_tungstenite::tungstenite::protocol::Role;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::WebSocketStream;

use crate::front::control::close_message;
use crate::front::identity::{self, Expectations, ProofRequest, Refusal};
use crate::front::workspace::{validation_failed, ChangeSet, Failure};
use crate::front::Front;
use crate::log;
use crate::slot::protocol::{IoMode, MAX_DIMENSION};

type Body = BoxBody<Bytes, std::io::Error>;

/// The largest request body: a change set of a whole workspace.
pub const MAX_BODY_BYTES: usize = 64 << 20;
const KEEPALIVE: Duration = Duration::from_secs(15);
const ALLOW_HEADERS: &str = "Authorization, DPoP, Content-Type, If-Match, Idempotency-Key, Last-Event-ID";
const EXPOSE_HEADERS: &str = "DPoP-Nonce, WWW-Authenticate, ETag, Retry-After";
const CHALLENGE: &str = "DPoP algs=\"ES256\"";

/// Byte-channel close codes (the runner protocol's `IO_CLOSE`).
pub mod io_close {
    pub const TICKET_REQUIRED: u16 = 4401;
    pub const FORBIDDEN: u16 = 4403;
    pub const NOT_FOUND: u16 = 4404;
}

pub async fn serve(front: Arc<Front>, listener: TcpListener) {
    loop {
        let stream = match listener.accept().await {
            Ok((stream, _)) => stream,
            Err(error) => {
                log::error(&format!("accepting a session-origin connection failed: {error}"));
                tokio::time::sleep(Duration::from_millis(100)).await;
                continue;
            }
        };
        let front = Arc::clone(&front);
        tokio::spawn(async move {
            let service = service_fn(move |request| {
                let front = Arc::clone(&front);
                async move { Ok::<_, Infallible>(handle(front, request).await) }
            });
            if let Err(error) = http1::Builder::new().serve_connection(TokioIo::new(stream), service).with_upgrades().await {
                log::info(&format!("a session-origin connection ended: {error}"));
            }
        });
    }
}

fn full(bytes: impl Into<Bytes>) -> Body {
    Full::new(bytes.into()).map_err(|never| match never {}).boxed()
}

fn json_response(status: StatusCode, value: Value) -> Response<Body> {
    let mut response = Response::new(full(value.to_string()));
    *response.status_mut() = status;
    response.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static("application/json"));
    response
}

/// A refusal as an RFC 9457 problem: `code` is what a client reads; `type` is `about:blank` and `title` the status's phrase.
fn problem(status: u16, code: &str, detail: &str, errors: &[Failure]) -> Response<Body> {
    let status = StatusCode::from_u16(status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
    let mut body = json!({
        "type": "about:blank",
        "title": status.canonical_reason().unwrap_or("Error"),
        "status": status.as_u16(),
        "code": code,
        "detail": detail,
    });
    if !errors.is_empty() {
        body["errors"] = errors.iter().map(|e| json!({ "pointer": e.pointer, "code": e.code, "message": e.message })).collect();
    }
    let mut response = json_response(status, body);
    response.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static("application/problem+json"));
    response
}

fn error(status: u16, code: &str, detail: &str) -> Response<Body> {
    problem(status, code, detail, &[])
}

fn header_text<'a>(headers: &'a HeaderMap, name: header::HeaderName) -> Option<&'a str> {
    headers.get(name).and_then(|value| value.to_str().ok())
}

fn query_value(query: Option<&str>, name: &str) -> Option<String> {
    url::form_urlencoded::parse(query.unwrap_or("").as_bytes()).find(|(key, _)| key == name).map(|(_, value)| value.into_owned())
}

fn now_unix() -> i64 {
    time::OffsetDateTime::now_utc().unix_timestamp()
}

async fn handle(front: Arc<Front>, request: Request<Incoming>) -> Response<Body> {
    let origin = header_text(request.headers(), header::ORIGIN).map(str::to_string);
    let path = request.uri().path().to_string();
    let segments: Vec<&str> = path.trim_start_matches('/').split('/').collect();
    let (admitted, session_id) = {
        let state = front.lock();
        match &state.configured {
            None => return error(409, "not_running", "the session's front has not received its configuration yet"),
            Some(configured) => (
                origin.as_ref().map(|origin| configured.desired.origins.contains(origin)),
                configured.desired.session_id.clone(),
            ),
        }
    };
    let is_io = segments.len() == 4 && segments[3] == "io" && request.method() == Method::GET;
    if is_io {
        return upgrade_io(front, request, origin, admitted == Some(true), &segments, &session_id);
    }
    if admitted == Some(false) {
        let origin = origin.unwrap_or_default();
        return error(403, "origin_not_allowed", &format!("{origin} is not an origin this session admits."));
    }
    let mut response = if request.method() == Method::OPTIONS {
        preflight()
    } else {
        route(&front, request, &segments, &session_id, &path).await
    };
    if let Some(origin) = origin.filter(|_| admitted == Some(true)) {
        let headers = response.headers_mut();
        if let Ok(value) = HeaderValue::from_str(&origin) {
            headers.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, value);
        }
        headers.insert(header::VARY, HeaderValue::from_static("Origin"));
        headers.insert(header::ACCESS_CONTROL_EXPOSE_HEADERS, HeaderValue::from_static(EXPOSE_HEADERS));
    }
    response
}

fn preflight() -> Response<Body> {
    let mut response = Response::new(full(Bytes::new()));
    *response.status_mut() = StatusCode::NO_CONTENT;
    let headers = response.headers_mut();
    headers.insert(header::ACCESS_CONTROL_ALLOW_METHODS, HeaderValue::from_static("GET, POST, OPTIONS"));
    headers.insert(header::ACCESS_CONTROL_ALLOW_HEADERS, HeaderValue::from_static(ALLOW_HEADERS));
    headers.insert(header::ACCESS_CONTROL_MAX_AGE, HeaderValue::from_static("600"));
    response
}

async fn route(front: &Arc<Front>, request: Request<Incoming>, segments: &[&str], session_id: &str, path: &str) -> Response<Body> {
    if segments.len() < 4 || segments[0] != "v1" || segments[1] != "sessions" {
        return error(404, "not_found", "no such route");
    }
    if segments[2] != session_id {
        return error(404, "not_found", "no such session");
    }
    let mut response = match authenticate(front, request.headers(), request.method().as_str(), path) {
        Err(refused) => refused,
        Ok(()) => {
            let method = request.method().clone();
            match (&method, &segments[3..]) {
                (&Method::POST, ["io-tickets"]) => io_ticket(front, request).await,
                (&Method::GET, ["apps", app, "debug"]) => debug_stream(front, &request, app),
                (&Method::GET, ["workspace"]) => workspace_tree(front).await,
                (&Method::POST, ["workspace"]) => workspace_apply(front, request).await,
                (&Method::GET, ["workspace", "file"]) => workspace_read(front, &request).await,
                _ => error(404, "not_found", "no such route"),
            }
        }
    };
    let nonce = front.lock().nonces.current(Instant::now());
    if let Ok(value) = HeaderValue::from_str(&nonce) {
        response.headers_mut().insert("DPoP-Nonce", value);
    }
    response
}

fn challenge(status: u16, code: &str, message: &str, rfc_error: Option<&str>) -> Response<Body> {
    let mut response = error(status, code, message);
    let value = match rfc_error {
        Some(rfc_error) => format!("{CHALLENGE}, error=\"{rfc_error}\""),
        None => CHALLENGE.to_string(),
    };
    if let Ok(value) = HeaderValue::from_str(&value) {
        response.headers_mut().insert(header::WWW_AUTHENTICATE, value);
    }
    response
}

/// The access token and its proof, for this origin, this route and the owner.
fn authenticate(front: &Front, headers: &HeaderMap, method: &str, path: &str) -> Result<(), Response<Body>> {
    let token = header_text(headers, header::AUTHORIZATION)
        .and_then(|value| value.split_once(' '))
        .filter(|(scheme, token)| scheme.eq_ignore_ascii_case("dpop") && !token.trim().is_empty())
        .map(|(_, token)| token.trim().to_string());
    let Some(token) = token else {
        return Err(challenge(401, "session_auth_required", "an access token for this session origin is required (Authorization: DPoP)", None));
    };
    let proofs: Vec<&str> = headers.get_all("dpop").iter().filter_map(|value| value.to_str().ok()).collect();
    let [proof] = proofs[..] else {
        return Err(challenge(401, "invalid_dpop_proof", "the request carries exactly one DPoP proof", Some("invalid_dpop_proof")));
    };
    let now = now_unix();
    let mut state = front.lock();
    let state = &mut *state;
    let Some(configured) = &state.configured else {
        return Err(error(409, "not_running", "the session's front has not received its configuration yet"));
    };
    let desired = &configured.desired;
    let expectations = Expectations { issuer: &desired.issuer, audience: &desired.origin, keys: &configured.keys, now };
    let htu = format!("{}{path}", desired.origin);
    let verified = identity::verify_access_token(&token, &expectations).and_then(|access| {
        let request = ProofRequest { method, htu: &htu, access_token: &token, jkt: &access.jkt, now };
        identity::verify_proof(proof, &request, &mut state.nonces, Instant::now()).map(|()| access)
    });
    match verified {
        Ok(access) if access.sub == desired.owner => Ok(()),
        // Another account's session answers as one that does not exist.
        Ok(_) => Err(error(404, "not_found", "no such session")),
        Err(Refusal::InvalidToken(message)) => Err(challenge(401, "invalid_token", &message, Some("invalid_token"))),
        Err(Refusal::InvalidProof(message)) => Err(challenge(401, "invalid_dpop_proof", &message, Some("invalid_dpop_proof"))),
        Err(Refusal::UseNonce) => Err(challenge(401, "use_dpop_nonce", "the DPoP proof must carry the nonce in DPoP-Nonce", Some("use_dpop_nonce"))),
    }
}

fn refuse_body(message: String) -> Response<Body> {
    refusal_response(validation_failed(vec![Failure { pointer: "/body".into(), code: "invalid_body", message }]))
}

async fn read_json(request: Request<Incoming>) -> Result<Value, Response<Body>> {
    let collected = Limited::new(request.into_body(), MAX_BODY_BYTES).collect().await.map_err(|error| {
        if error.downcast_ref::<http_body_util::LengthLimitError>().is_some() {
            self::error(413, "payload_too_large", &format!("the body passes {MAX_BODY_BYTES} bytes"))
        } else {
            refuse_body(format!("could not be read: {error}"))
        }
    })?;
    serde_json::from_slice(&collected.to_bytes()).map_err(|error| refuse_body(format!("is not JSON: {error}")))
}

async fn io_ticket(front: &Arc<Front>, request: Request<Incoming>) -> Response<Body> {
    let body = match read_json(request).await {
        Ok(body) => body,
        Err(response) => return response,
    };
    let mut failures: Vec<Failure> = Vec::new();
    let failure = |pointer: &str, code, message: &str| Failure { pointer: pointer.to_string(), code, message: message.to_string() };
    let app = match body.as_object() {
        None => {
            failures.push(failure("/body", "type", "must be an object"));
            None
        }
        Some(object) => {
            for key in object.keys().filter(|key| *key != "app") {
                failures.push(failure(&format!("/body/{key}"), "unknown_member", "is not a member of an io-ticket request"));
            }
            match object.get("app") {
                Some(Value::String(app)) if !app.is_empty() => Some(app.as_str()),
                Some(_) => {
                    failures.push(failure("/body/app", "type", "must be a non-empty string"));
                    None
                }
                None => {
                    failures.push(failure("/body/app", "required", "is required"));
                    None
                }
            }
        }
    };
    let (Some(app), true) = (app, failures.is_empty()) else {
        return refusal_response(validation_failed(failures));
    };
    let mut state = front.lock();
    if !state.apps.contains_key(app) {
        return error(404, "unknown_app", &format!("the session runs no app named '{app}'"));
    }
    let now_ms = (time::OffsetDateTime::now_utc().unix_timestamp_nanos() / 1_000_000) as i64;
    match state.tickets.mint(app, now_ms) {
        Ok((ticket, expires_ms)) => {
            let expires = time::OffsetDateTime::from_unix_timestamp_nanos(i128::from(expires_ms) * 1_000_000)
                .ok()
                .and_then(|at| at.format(&time::format_description::well_known::Rfc3339).ok())
                .unwrap_or_default();
            json_response(StatusCode::CREATED, json!({ "ticket": ticket, "expiresAt": expires }))
        }
        Err(cause) => error(500, "ticket_failed", &cause.to_string()),
    }
}

fn sse_event(cursor: u64, data: &str) -> Bytes {
    let mut text = format!("id: {cursor}\n");
    for line in data.split('\n') {
        text.push_str("data: ");
        text.push_str(line);
        text.push('\n');
    }
    text.push('\n');
    Bytes::from(text)
}

fn debug_stream(front: &Arc<Front>, request: &Request<Incoming>, app: &str) -> Response<Body> {
    let cursor = header_text(request.headers(), header::HeaderName::from_static("last-event-id"))
        .map(str::to_string)
        .or_else(|| query_value(request.uri().query(), "lastEventId"))
        .and_then(|text| text.trim().parse::<u64>().ok())
        .unwrap_or(0);
    let (replay, mut live) = {
        let state = front.lock();
        let Some(app) = state.apps.get(app) else {
            return error(404, "unknown_app", &format!("the session runs no app named '{app}'"));
        };
        (app.debug.after(cursor), app.debug_tx.subscribe())
    };
    let (sender, receiver) = mpsc::channel::<Result<Frame<Bytes>, std::io::Error>>(64);
    tokio::spawn(async move {
        let mut sent = cursor;
        for entry in replay {
            sent = entry.cursor;
            if sender.send(Ok(Frame::data(sse_event(entry.cursor, &entry.data)))).await.is_err() {
                return;
            }
        }
        loop {
            tokio::select! {
                next = live.recv() => match next {
                    Ok(entry) if entry.cursor > sent => {
                        sent = entry.cursor;
                        if sender.send(Ok(Frame::data(sse_event(entry.cursor, &entry.data)))).await.is_err() {
                            return;
                        }
                    }
                    Ok(_) => {}
                    // Fallen behind or the app is gone: the client resumes from its cursor.
                    Err(broadcast::error::RecvError::Lagged(_)) | Err(broadcast::error::RecvError::Closed) => return,
                },
                _ = tokio::time::sleep(KEEPALIVE) => {
                    if sender.send(Ok(Frame::data(Bytes::from_static(b": keepalive\n\n")))).await.is_err() {
                        return;
                    }
                }
            }
        }
    });
    let body = BodyExt::boxed(StreamBody::new(tokio_stream_from(receiver)));
    let mut response = Response::new(body);
    let headers = response.headers_mut();
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("text/event-stream"));
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    response
}

fn tokio_stream_from<T: Send + 'static>(mut receiver: mpsc::Receiver<T>) -> impl futures_util::Stream<Item = T> + Send {
    futures_util::stream::poll_fn(move |context| receiver.poll_recv(context))
}

fn refusal_response(refusal: crate::front::workspace::Refusal) -> Response<Body> {
    problem(refusal.status, refusal.code, &refusal.message, &refusal.errors)
}

async fn blocking<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> Result<T, Response<Body>> {
    tokio::task::spawn_blocking(work).await.map_err(|cause| error(500, "workspace_failed", &format!("the workspace task failed: {cause}")))
}

async fn workspace_tree(front: &Arc<Front>) -> Response<Body> {
    let front = Arc::clone(front);
    match blocking(move || front.workspace.tree()).await {
        Ok(Ok(tree)) => json_response(StatusCode::OK, tree),
        Ok(Err(refusal)) => refusal_response(refusal),
        Err(response) => response,
    }
}

async fn workspace_apply(front: &Arc<Front>, request: Request<Incoming>) -> Response<Body> {
    let body = match read_json(request).await {
        Ok(body) => body,
        Err(response) => return response,
    };
    let changes = match ChangeSet::from_body(&body) {
        Ok(changes) => changes,
        Err(refusal) => return refusal_response(refusal),
    };
    // One write per save, each reloading every watching kernel: the budget sits on the route that causes reloads.
    let admitted_at = Instant::now();
    {
        let mut state = front.lock();
        let limit = state.configured.as_ref().map_or(1, |configured| configured.desired.reloads_per_minute) as usize;
        state.reloads.retain(|at| admitted_at.duration_since(*at) < Duration::from_secs(60));
        if state.reloads.len() >= limit {
            return error(429, "reload_rate_limited", &format!("more than {limit} workspace writes in the last minute"));
        }
        state.reloads.push_back(admitted_at);
    }
    let worker = Arc::clone(front);
    match blocking(move || worker.workspace.apply(&changes)).await {
        Ok(Ok(result)) => json_response(StatusCode::OK, result),
        outcome => {
            // A refused change set wrote nothing and costs no budget.
            let mut state = front.lock();
            if let Some(at) = state.reloads.iter().position(|at| *at == admitted_at) {
                state.reloads.remove(at);
            }
            match outcome {
                Ok(Err(refusal)) => refusal_response(refusal),
                Err(response) => response,
                Ok(Ok(_)) => unreachable!("matched above"),
            }
        }
    }
}

async fn workspace_read(front: &Arc<Front>, request: &Request<Incoming>) -> Response<Body> {
    let query = request.uri().query();
    let Some(path) = query_value(query, "path") else {
        return refusal_response(validation_failed(vec![Failure { pointer: "/query/path".into(), code: "required", message: "names the file".into() }]));
    };
    let encoding = query_value(query, "encoding");
    let front = Arc::clone(front);
    match blocking(move || front.workspace.read(&path, encoding.as_deref())).await {
        Ok(Ok(content)) => json_response(StatusCode::OK, content),
        Ok(Err(refusal)) => refusal_response(refusal),
        Err(response) => response,
    }
}

/// Upgrades `/io` whatever it carries, so every refusal is a close code a
/// browser can read.
fn upgrade_io(front: Arc<Front>, mut request: Request<Incoming>, origin: Option<String>, admitted: bool, segments: &[&str], session_id: &str) -> Response<Body> {
    let Some(key) = request.headers().get(header::SEC_WEBSOCKET_KEY).cloned() else {
        return error(426, "upgrade_required", "the byte channel is a WebSocket");
    };
    let query = request.uri().query().map(str::to_string);
    let same_session = segments[2] == session_id;
    let upgrade = hyper::upgrade::on(&mut request);
    tokio::spawn(async move {
        let upgraded = match upgrade.await {
            Ok(upgraded) => upgraded,
            Err(cause) => return log::info(&format!("a byte-channel upgrade failed: {cause}")),
        };
        let socket = WebSocketStream::from_raw_socket(TokioIo::new(upgraded), Role::Server, None).await;
        byte_channel(front, socket, origin, admitted, same_session, query).await;
    });
    let mut response = Response::new(full(Bytes::new()));
    *response.status_mut() = StatusCode::SWITCHING_PROTOCOLS;
    let headers = response.headers_mut();
    headers.insert(header::CONNECTION, HeaderValue::from_static("Upgrade"));
    headers.insert(header::UPGRADE, HeaderValue::from_static("websocket"));
    if let Ok(accept) = HeaderValue::from_str(&derive_accept_key(key.as_bytes())) {
        headers.insert(header::SEC_WEBSOCKET_ACCEPT, accept);
    }
    response
}

type Socket = WebSocketStream<TokioIo<hyper::upgrade::Upgraded>>;

async fn byte_channel(front: Arc<Front>, mut socket: Socket, origin: Option<String>, admitted: bool, same_session: bool, query: Option<String>) {
    // A browser always sends an origin on an upgrade: a missing one is refused too.
    if origin.is_none() || !admitted {
        let _ = socket.send(close_message(io_close::FORBIDDEN, "origin_not_allowed")).await;
        return;
    }
    let Some(ticket) = query_value(query.as_deref(), "ticket").filter(|ticket| !ticket.trim().is_empty()) else {
        let _ = socket.send(close_message(io_close::TICKET_REQUIRED, "ticket required")).await;
        return;
    };
    let now_ms = (time::OffsetDateTime::now_utc().unix_timestamp_nanos() / 1_000_000) as i64;
    let redeemed = front.lock().tickets.redeem(ticket.trim(), now_ms);
    let Some(app) = redeemed.filter(|_| same_session) else {
        let _ = socket.send(close_message(io_close::FORBIDDEN, "ticket_invalid")).await;
        return;
    };
    let last_seq = query_value(query.as_deref(), "lastSeq").and_then(|text| text.parse::<u32>().ok()).unwrap_or(0);
    let attached = {
        let state = front.lock();
        state.apps.get(&app).map(|channel| {
            let (frames, gap) = channel.bytes.after(last_seq);
            (channel.bytes_tx.subscribe(), frames, gap, channel.live.as_ref().map(|live| live.io))
        })
    };
    let Some((mut live, frames, gap, io)) = attached else {
        let _ = socket.send(close_message(io_close::NOT_FOUND, "the session runs no such app")).await;
        return;
    };
    let mut hello = json!({ "type": "seq", "seq": last_seq, "app": app });
    if let Some(io) = io {
        hello["io"] = json!(if io == IoMode::Tty { "tty" } else { "streams" });
    }
    if socket.send(Message::Text(hello.to_string().into())).await.is_err() {
        return;
    }
    if gap && socket.send(Message::Text(json!({ "type": "gap", "reason": "buffer_evicted" }).to_string().into())).await.is_err() {
        return;
    }
    let mut sent = last_seq;
    for frame in frames {
        sent = frame_seq(&frame);
        if socket.send(Message::Binary(frame.as_ref().clone().into())).await.is_err() {
            return;
        }
    }
    loop {
        tokio::select! {
            next = live.recv() => match next {
                Ok(frame) => {
                    let seq = frame_seq(&frame);
                    if seq > sent {
                        sent = seq;
                        if socket.send(Message::Binary(frame.as_ref().clone().into())).await.is_err() {
                            return;
                        }
                    }
                }
                Err(broadcast::error::RecvError::Lagged(_)) => {
                    let _ = socket.send(close_message(1013, "fell behind the app's output; attach again from lastSeq")).await;
                    return;
                }
                Err(broadcast::error::RecvError::Closed) => {
                    let _ = socket.send(close_message(io_close::NOT_FOUND, "the app left the session")).await;
                    return;
                }
            },
            incoming = socket.next() => match incoming {
                Some(Ok(Message::Binary(bytes))) => {
                    let slot = front.lock().apps.get(&app).filter(|channel| channel.live.is_some()).map(|channel| Arc::clone(&channel.slot));
                    if let Some(slot) = slot {
                        slot.stdin(bytes.to_vec());
                    }
                }
                Some(Ok(Message::Text(text))) => {
                    let Ok(control) = serde_json::from_str::<Value>(&text) else { continue };
                    if control.get("type").and_then(Value::as_str) != Some("resize") {
                        continue;
                    }
                    let target = front.lock().apps.get(&app).and_then(|channel| channel.live.as_ref().map(|live| (live.io, Arc::clone(&channel.slot))));
                    match target {
                        Some((IoMode::Streams, _)) => {
                            let refusal = json!({ "type": "error", "code": "resize_unsupported", "io": "streams" });
                            if socket.send(Message::Text(refusal.to_string().into())).await.is_err() {
                                return;
                            }
                        }
                        Some((IoMode::Tty, slot)) => {
                            let dimension = |name: &str| control.get(name).and_then(Value::as_f64).filter(|n| n.is_finite() && *n >= 1.0).map(|n| (n.floor() as u64).min(MAX_DIMENSION) as u16);
                            if let (Some(cols), Some(rows)) = (dimension("cols"), dimension("rows")) {
                                slot.resize(cols, rows);
                            }
                        }
                        None => {}
                    }
                }
                Some(Ok(Message::Close(_))) | None | Some(Err(_)) => return,
                Some(Ok(_)) => {}
            },
        }
    }
}

fn frame_seq(frame: &[u8]) -> u32 {
    u32::from_be_bytes([frame[0], frame[1], frame[2], frame[3]])
}
