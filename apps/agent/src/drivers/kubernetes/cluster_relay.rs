//! The relay a cluster's preparations, volume copies and session slots reach the agent through: the Service
//! `<helm release>-relay` of the agent's namespace (`kubernetes.relayService`), the only egress their NetworkPolicies
//! allow, by address. The agent answers only an address it knows to be a running pod of one of its Jobs or an app
//! slot of a session, and only what that pod may make. A preparation: the mirror's reads as `relay.rs` admits them,
//! one read of its own application archive (the control plane's path of the digest its item names), and one upload
//! of its result. A copy: the control plane's chunk writes (a sender) or reads (a receiver) of its own copy alone, and
//! the records it keeps (`RECORD_PATH`), each handed to the agent, which writes it to its ledger before it answers.
//! Everything but the mirror's reads and `GET /admitted` also carries `Authorization: Bearer <token>`, the Job's own
//! token, so a pod that took over another's address is refused it (403). An app slot: its session's container engine
//! (`sessions/container_engine.rs`), the session decided by the slot's address and the bearer checked by that
//! session's engine; any other path, and anything from the session agent's slot, is 403. The credential is added
//! from `relay.rs`'s `Onward` alone. The Service selects no pod: the agent that holds the Lease leads it to its own pod
//! through its own EndpointSlice of the Service's address family (`relay_endpoint`), so a second agent waiting for
//! the Lease, ready as it is, is sent nothing of the relay. No Node twin.

use std::collections::BTreeMap;
use std::net::{IpAddr, SocketAddr};
use std::sync::atomic::AtomicU64;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use telo_agent_protocol::bounds::{CLOSURE_BYTES, VOLUME_COPY_HOLD};
use telo_agent_protocol::{agent_url, match_agent_request, AgentRequestId, AGENT_PATH, CONTENT_DIGEST_HEADER};
use telorun_http_transport::http::header::{AUTHORIZATION, CONTENT_TYPE, RETRY_AFTER};
use telorun_http_transport::http::request::Parts;
use telorun_http_transport::http::{HeaderName, Method, StatusCode, Uri};
use telorun_http_transport::{
    serve as serve_http, Body, Deadlines, IncomingBody, Listener, Peer, Request, Response, ServerOptions,
};
use tokio::net::TcpListener;
use tokio::sync::{mpsc, oneshot};

use super::copy_steps::KeptRecord;
use crate::bounds::{
    COPY_RECORD_BYTES, POLL_IDLE, PREPARATION_DOCUMENT_BYTES, PREPARATION_PROGRESS_BYTES, PREPARATION_RESULT_HEAD_BYTES,
    RELAYED_REQUESTS, UPLOAD_IDLE,
};
use crate::relay::{mirror_admits, relayed_read, Onward};
use crate::sessions::container_engine::{answers_path, SessionEngine};

/// Where a preparation's `pack` uploads its result.
pub const RESULT_PATH: &str = "/result";
/// What a Job's first step asks until the agent knows its pod, before anything of it reaches the relay.
pub const ADMITTED_PATH: &str = "/admitted";
/// Where a copy Job puts each record it keeps.
pub const RECORD_PATH: &str = "/copy/record";

/// A preparation's result as it arrives, and where its answer goes.
pub struct Delivered {
    pub body: IncomingBody,
    pub answer: oneshot::Sender<StatusCode>,
}

/// A record a copy Job keeps, and where the agent's answer goes: 204 once it is in the ledger.
pub struct Reported {
    pub kept: KeptRecord,
    pub answer: oneshot::Sender<StatusCode>,
}

/// The one archive a preparation may read: the path it asks, and the control plane's path it is sent on to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ArchiveRead {
    pub asked: String,
    pub onward: String,
}

/// What a Job's pod may ask beside its look and the mirror's reads.
enum Grant {
    Preparation { archive: Option<ArchiveRead>, archive_taken: bool, result: Option<oneshot::Sender<Delivered>> },
    /// The control plane's chunks of `copy`, written where it `sends`, otherwise read, at the control plane's own
    /// address, and its records.
    Copy { copy: String, sends: bool, control_plane: String, records: mpsc::UnboundedSender<Reported> },
    /// A slot of a session: an app's is answered by its session's engine while one is served, the session agent's
    /// never.
    SessionSlot { engine: Option<Arc<SessionEngine>> },
}

struct Slot {
    /// The preparation's id, the copy Job's name, or `session:<id>`.
    owner: String,
    /// What its steps present.
    token: String,
    grant: Grant,
    relayed: Arc<AtomicU64>,
}

/// The running pods of the agent's Jobs and of its sessions' slots, by address.
#[derive(Default)]
pub struct Admission(Mutex<BTreeMap<IpAddr, Slot>>);

/// What a request is.
pub enum Decision {
    /// From an address no running pod of the agent's Jobs has, or not yet: answered nothing.
    Unknown,
    Admitted,
    Refused,
    Mirror(Arc<AtomicU64>),
    Archive(String, Arc<AtomicU64>),
    Result(oneshot::Sender<Delivered>),
    /// A chunk of the Job's copy, sent on at the control plane's path.
    Chunk(String),
    Record(mpsc::UnboundedSender<Reported>),
    /// A request of an app slot to its session's engine.
    Engine(Arc<SessionEngine>),
}

impl Admission {
    fn slots(&self) -> std::sync::MutexGuard<'_, BTreeMap<IpAddr, Slot>> {
        self.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// The pod of `preparation`, whose token is `token`, runs at `address`: what it uploads arrives at the
    /// receiver.
    pub fn admit(
        &self,
        address: IpAddr,
        preparation: &str,
        token: &str,
        archive: Option<ArchiveRead>,
    ) -> oneshot::Receiver<Delivered> {
        let (result, delivered) = oneshot::channel();
        let grant = Grant::Preparation { archive, archive_taken: false, result: Some(result) };
        self.insert(address, preparation, token, grant);
        delivered
    }

    /// The pod of the copy Job `job`, whose token is `token`, runs at `address`, writing (`sends`) or reading the
    /// chunks of `copy` at the control plane at `control_plane`: each record it keeps arrives at the receiver.
    pub fn admit_copy(
        &self,
        address: IpAddr,
        job: &str,
        token: &str,
        copy: &str,
        sends: bool,
        control_plane: &str,
    ) -> mpsc::UnboundedReceiver<Reported> {
        let (records, reported) = mpsc::unbounded_channel();
        let grant = Grant::Copy { copy: copy.to_owned(), sends, control_plane: control_plane.to_owned(), records };
        self.insert(address, job, token, grant);
        reported
    }

    /// The running slots of session `session` are at these addresses, each app slot with its session's engine where
    /// one is served: every address registered for the session before is replaced.
    pub fn admit_session_slots(&self, session: &str, slots: BTreeMap<IpAddr, Option<Arc<SessionEngine>>>) {
        let owner = session_owner(session);
        let mut all = self.slots();
        all.retain(|_, slot| slot.owner != owner);
        for (address, engine) in slots {
            let slot = Slot { owner: owner.clone(), token: String::new(), grant: Grant::SessionSlot { engine }, relayed: Arc::default() };
            all.insert(address.to_canonical(), slot);
        }
    }

    fn insert(&self, address: IpAddr, owner: &str, token: &str, grant: Grant) {
        let slot = Slot { owner: owner.to_owned(), token: token.to_owned(), grant, relayed: Arc::default() };
        self.slots().insert(address.to_canonical(), slot);
    }

    /// Its pod runs no more: nothing from its address is answered.
    pub fn dismiss(&self, owner: &str) {
        self.slots().retain(|_, slot| slot.owner != owner);
    }

    /// What a request from `peer` is; `authorization` is its header, which everything but a look and the mirror's
    /// reads must carry as the slot's token.
    pub fn decide(&self, peer: Option<SocketAddr>, method: &Method, uri: &Uri, authorization: Option<&str>) -> Decision {
        let Some(address) = peer.map(|peer| peer.ip().to_canonical()) else { return Decision::Unknown };
        let mut slots = self.slots();
        let Some(slot) = slots.get_mut(&address) else { return Decision::Unknown };
        if let Grant::SessionSlot { engine } = &slot.grant {
            // Its engine checks the bearer: the address chose the session, the token admits it.
            return match engine {
                Some(engine) if answers_path(uri.path()) => Decision::Engine(Arc::clone(engine)),
                _ => Decision::Refused,
            };
        }
        if *method == Method::GET && uri.path() == ADMITTED_PATH {
            return Decision::Admitted;
        }
        if matches!(slot.grant, Grant::Preparation { .. }) && mirror_admits(method, uri) {
            return Decision::Mirror(Arc::clone(&slot.relayed));
        }
        let presented = authorization.and_then(|value| value.strip_prefix("Bearer ")).unwrap_or_default();
        if aws_lc_rs::constant_time::verify_slices_are_equal(presented.as_bytes(), slot.token.as_bytes()).is_err() {
            return Decision::Refused;
        }
        match &mut slot.grant {
            Grant::Preparation { archive, archive_taken, result } => {
                if *method == Method::GET && uri.query().is_none() && !*archive_taken {
                    if let Some(archive) = archive.as_ref().filter(|archive| archive.asked == uri.path()) {
                        *archive_taken = true;
                        return Decision::Archive(archive.onward.clone(), Arc::clone(&slot.relayed));
                    }
                }
                if *method == Method::PUT && uri.path() == RESULT_PATH {
                    if let Some(result) = result.take() {
                        return Decision::Result(result);
                    }
                }
                Decision::Refused
            }
            Grant::SessionSlot { .. } => Decision::Refused,
            Grant::Copy { copy, sends, control_plane, records } => {
                if *method == Method::PUT && uri.path() == RECORD_PATH {
                    return Decision::Record(records.clone());
                }
                let asked = uri.path().strip_prefix(AGENT_PATH).filter(|_| uri.query().is_none());
                let Some((request, parameters)) = asked.and_then(|path| match_agent_request(method.as_str(), path)) else {
                    return Decision::Refused;
                };
                let wanted = if *sends { AgentRequestId::PutVolumeCopyChunk } else { AgentRequestId::GetVolumeCopyChunk };
                let (Some(of), Some(number)) = (parameters.get("copy"), parameters.get("n")) else { return Decision::Refused };
                let numbered = !number.is_empty() && number.bytes().all(|byte| byte.is_ascii_digit());
                if request.id != wanted || of != copy || !numbered {
                    return Decision::Refused;
                }
                let whole = agent_url(control_plane, wanted, &[("copy", copy), ("n", number)], &[]).ok();
                match whole.and_then(|whole| url::Url::parse(&whole).ok()) {
                    Some(onward) => Decision::Chunk(onward.path().to_owned()),
                    None => Decision::Refused,
                }
            }
        }
    }
}

fn session_owner(session: &str) -> String {
    format!("session:{session}")
}

fn empty(status: StatusCode) -> Response<Body> {
    let mut response = Response::new(Body::empty());
    *response.status_mut() = status;
    response
}

/// What of a chunk's request and answer passes the relay.
const CHUNK_HEADERS: [&str; 3] = ["content-type", CONTENT_DIGEST_HEADER, "retry-after"];

/// A copy Job's chunk, sent on at `path` of the control plane with the agent's credential, its bytes streamed both
/// ways; a chunk read is held as long as the control plane holds it.
async fn relayed_chunk(onward: &Onward, head: Parts, body: IncomingBody, path: &str) -> Response<Body> {
    let mut sent = Request::builder()
        .method(head.method.clone())
        .uri(format!("{}{path}", onward.origin))
        .header(AUTHORIZATION, onward.authorization.as_str());
    for name in CHUNK_HEADERS.map(HeaderName::from_static) {
        if let Some(value) = head.headers.get(&name) {
            sent = sent.header(name, value);
        }
    }
    let body = if head.method == Method::PUT { Body::streamed(body) } else { Body::empty() };
    let Ok(request) = sent.body(body) else { return empty(StatusCode::BAD_GATEWAY) };
    let deadlines = Deadlines { idle: (VOLUME_COPY_HOLD + POLL_IDLE).max(UPLOAD_IDLE), ..Deadlines::default() };
    match onward.http.send(request, deadlines).await {
        Ok(answer) => {
            let (head, body) = answer.into_parts();
            let mut response = empty(head.status);
            for name in [CONTENT_TYPE, HeaderName::from_static(CONTENT_DIGEST_HEADER), RETRY_AFTER] {
                if let Some(value) = head.headers.get(&name) {
                    response.headers_mut().insert(name, value.clone());
                }
            }
            *response.body_mut() = Body::streamed(body);
            response
        }
        Err(error) => {
            tracing::info!(why = error.message, "a copy's chunk was not sent on");
            empty(StatusCode::BAD_GATEWAY)
        }
    }
}

/// A record a copy Job keeps, handed to the agent and answered as the agent answers it.
async fn relayed_record(body: IncomingBody, records: mpsc::UnboundedSender<Reported>) -> Response<Body> {
    let Ok(body) = body.read_to_end(COPY_RECORD_BYTES).await else { return empty(StatusCode::PAYLOAD_TOO_LARGE) };
    let Ok(kept) = serde_json::from_slice::<KeptRecord>(&body) else { return empty(StatusCode::BAD_REQUEST) };
    let (answer, answered) = oneshot::channel();
    if records.send(Reported { kept, answer }).is_err() {
        return empty(StatusCode::SERVICE_UNAVAILABLE);
    }
    empty(answered.await.unwrap_or(StatusCode::SERVICE_UNAVAILABLE))
}

/// The EndpointSlice of relay Service `service` for an address like `address` (the Service's own), named
/// `<service>-ipv4` or `-ipv6`.
pub fn relay_endpoint_name(service: &str, address: IpAddr) -> String {
    format!("{service}-{}", if address.is_ipv4() { "ipv4" } else { "ipv6" })
}

const SERVICE_NAME_LABEL: &str = "kubernetes.io/service-name";
const MANAGED_BY_LABEL: &str = "endpointslice.kubernetes.io/managed-by";
const MANAGER: &str = "telo-agent";

/// That EndpointSlice leading the relay to this agent's pod `pod` at `address`, on `port`, owned by the Service
/// `service` of uid `service_uid` alone: what is applied of it.
pub fn relay_endpoint(service: &str, service_uid: &str, namespace: &str, pod: &str, address: IpAddr, port: u16) -> serde_json::Value {
    serde_json::json!({
        "apiVersion": "discovery.k8s.io/v1", "kind": "EndpointSlice",
        "metadata": {
            "name": relay_endpoint_name(service, address), "namespace": namespace,
            "labels": { SERVICE_NAME_LABEL: service, MANAGED_BY_LABEL: MANAGER },
            "ownerReferences": [{ "apiVersion": "v1", "kind": "Service", "name": service, "uid": service_uid, "controller": true }],
        },
        "addressType": if address.is_ipv4() { "IPv4" } else { "IPv6" },
        "ports": [{ "name": "relay", "port": port, "protocol": "TCP" }],
        "endpoints": [{
            "addresses": [address.to_string()],
            "conditions": { "ready": true },
            "targetRef": { "kind": "Pod", "namespace": namespace, "name": pod },
        }],
    })
}

/// Whether an EndpointSlice as the API server has it leads the relay to `address` alone, on `port`.
pub fn leads_to(slice: &serde_json::Value, address: IpAddr, port: u16) -> bool {
    let endpoints = slice["endpoints"].as_array().map(Vec::as_slice).unwrap_or_default();
    let address = address.to_string();
    matches!(endpoints, [only] if only["addresses"] == serde_json::json!([address]) && only["conditions"]["ready"] != false)
        && slice["ports"][0]["port"].as_u64() == Some(u64::from(port))
}

/// Whether an EndpointSlice as the API server has it is as `wanted` says: led to its address alone, owned by the
/// Service of its uid and carrying its two labels.
pub fn is_kept(slice: &serde_json::Value, wanted: &serde_json::Value, address: IpAddr, port: u16) -> bool {
    let labelled = [SERVICE_NAME_LABEL, MANAGED_BY_LABEL]
        .iter()
        .all(|label| slice["metadata"]["labels"][label] == wanted["metadata"]["labels"][label]);
    leads_to(slice, address, port) && labelled && slice["metadata"]["ownerReferences"] == wanted["metadata"]["ownerReferences"]
}

/// Answers the Jobs' pods and the sessions' slots at `listener` for as long as it runs.
pub async fn serve(listener: TcpListener, admission: Arc<Admission>, onward: Arc<Onward>) {
    let most = CLOSURE_BYTES
        + (PREPARATION_DOCUMENT_BYTES + PREPARATION_PROGRESS_BYTES + PREPARATION_RESULT_HEAD_BYTES) as u64;
    let options = ServerOptions {
        connections: RELAYED_REQUESTS,
        body_bytes: most,
        body_idle_timeout: UPLOAD_IDLE,
        shutdown_grace: Duration::from_secs(1),
        ..ServerOptions::default()
    };
    let handler = move |request: Request<IncomingBody>, peer: Peer| {
        let (admission, onward) = (Arc::clone(&admission), Arc::clone(&onward));
        async move {
            let authorization = request.headers().get(AUTHORIZATION).and_then(|value| value.to_str().ok());
            let decision = admission.decide(peer.address, request.method(), request.uri(), authorization);
            let (head, body) = request.into_parts();
            match decision {
                Decision::Unknown => empty(StatusCode::SERVICE_UNAVAILABLE),
                Decision::Admitted => empty(StatusCode::NO_CONTENT),
                Decision::Refused => empty(StatusCode::FORBIDDEN),
                Decision::Mirror(relayed) => relayed_read(&onward, head, None, relayed).await,
                Decision::Archive(path, relayed) => relayed_read(&onward, head, Some(&path), relayed).await,
                Decision::Result(result) => {
                    let (answer, answered) = oneshot::channel();
                    if result.send(Delivered { body, answer }).is_err() {
                        return empty(StatusCode::SERVICE_UNAVAILABLE);
                    }
                    empty(answered.await.unwrap_or(StatusCode::SERVICE_UNAVAILABLE))
                }
                Decision::Chunk(path) => relayed_chunk(&onward, head, body, &path).await,
                Decision::Record(records) => relayed_record(body, records).await,
                Decision::Engine(engine) => engine.answer(Request::from_parts(head, body)).await,
            }
        }
    };
    serve_http(Listener::Tcp(listener), options, handler, std::future::pending()).await;
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(address: &str) -> Option<SocketAddr> {
        Some(SocketAddr::new(address.parse().unwrap(), 40000))
    }

    fn kind(decision: Decision) -> &'static str {
        match decision {
            Decision::Unknown => "unknown",
            Decision::Admitted => "admitted",
            Decision::Refused => "refused",
            Decision::Mirror(_) => "mirror",
            Decision::Archive(..) => "archive",
            Decision::Result(_) => "result",
            Decision::Chunk(_) => "chunk",
            Decision::Record(_) => "record",
            Decision::Engine(_) => "engine",
        }
    }

    #[test]
    fn a_preparation_pod_reads_its_own_archive_once_uploads_once_and_nobody_else_is_answered() {
        let admission = Admission::default();
        let as_with = |peer: &str, method: Method, path: &str, token: Option<&str>| {
            let bearer = token.map(|token| format!("Bearer {token}"));
            kind(admission.decide(at(peer), &method, &path.parse().unwrap(), bearer.as_deref()))
        };
        let ask = |peer: &str, method: Method, path: &str| {
            let token = if peer.ends_with(".6") { "t2" } else { "t1" };
            as_with(peer, method, path, Some(token))
        };
        let archive = ArchiveRead {
            asked: "/agent/v1/archives/sha256:aa".into(),
            onward: "/telo/agent/v1/archives/sha256:aa".into(),
        };
        let _first = admission.admit("10.0.0.5".parse().unwrap(), "prp_1", "t1", Some(archive.clone()));
        let _second = admission.admit("10.0.0.6".parse().unwrap(), "prp_2", "t2", None);
        // An address that is no running preparation pod's is answered nothing, a mirror read included.
        assert_eq!(ask("10.0.0.7", Method::GET, "/v2/"), "unknown");
        assert_eq!(ask("10.0.0.7", Method::PUT, RESULT_PATH), "unknown");
        assert_eq!(ask("10.0.0.7", Method::GET, ADMITTED_PATH), "unknown");
        // Its address alone admits a look and the mirror's reads.
        assert_eq!(as_with("10.0.0.5", Method::GET, ADMITTED_PATH, None), "admitted");
        assert_eq!(as_with("10.0.0.5", Method::GET, "/v2/telorun/node/manifests/1", None), "mirror");
        assert_eq!(ask("10.0.0.5", Method::HEAD, "/sources"), "mirror");
        assert_eq!(as_with("10.0.0.5", Method::GET, "/sources?url=https%3A%2F%2Fr.example%2Fa%2F-%2Fa-1.tgz", None), "mirror");
        // Without its token, or with another's, its archive and its result are refused.
        assert_eq!(as_with("10.0.0.5", Method::GET, "/agent/v1/archives/sha256:aa", None), "refused");
        assert_eq!(as_with("10.0.0.5", Method::GET, "/agent/v1/archives/sha256:aa", Some("t2")), "refused");
        assert_eq!(as_with("10.0.0.5", Method::PUT, RESULT_PATH, None), "refused");
        // Another item's digest, and the archive asked a second time from the same pod.
        assert_eq!(ask("10.0.0.5", Method::GET, "/agent/v1/archives/sha256:bb"), "refused");
        assert_eq!(ask("10.0.0.6", Method::GET, "/agent/v1/archives/sha256:aa"), "refused");
        assert_eq!(ask("10.0.0.5", Method::GET, "/agent/v1/archives/sha256:aa"), "archive");
        assert_eq!(ask("10.0.0.5", Method::GET, "/agent/v1/archives/sha256:aa"), "refused");
        assert_eq!(ask("10.0.0.5", Method::GET, "/agent/v1/desired"), "refused");
        // One result, and a write of no other kind.
        assert_eq!(ask("10.0.0.5", Method::POST, RESULT_PATH), "refused");
        assert_eq!(ask("::ffff:10.0.0.5", Method::PUT, RESULT_PATH), "result");
        assert_eq!(ask("10.0.0.5", Method::PUT, RESULT_PATH), "refused");
        admission.dismiss("prp_2");
        assert_eq!(ask("10.0.0.6", Method::GET, "/v2/"), "unknown");
        assert_eq!(kind(admission.decide(None, &Method::GET, &"/v2/".parse().unwrap(), None)), "unknown");
        // An address given to another preparation's pod: the token of the one before it is refused there.
        admission.dismiss("prp_1");
        let _third = admission.admit("10.0.0.5".parse().unwrap(), "prp_3", "t3", Some(archive));
        assert_eq!(as_with("10.0.0.5", Method::GET, "/agent/v1/archives/sha256:aa", Some("t1")), "refused");
        assert_eq!(as_with("10.0.0.5", Method::PUT, RESULT_PATH, Some("t1")), "refused");
        assert_eq!(as_with("10.0.0.5", Method::PUT, RESULT_PATH, Some("t3")), "result");
    }
    #[test]
    fn a_copy_job_writes_or_reads_its_own_copys_chunks_alone_and_keeps_its_records() {
        let admission = Admission::default();
        let ask = |peer: &str, method: Method, path: &str, token: Option<&str>| {
            let bearer = token.map(|token| format!("Bearer {token}"));
            let decided = admission.decide(at(peer), &method, &path.parse().unwrap(), bearer.as_deref());
            match decided {
                Decision::Chunk(onward) => format!("chunk {onward}"),
                other => kind(other).to_owned(),
            }
        };
        let control_plane = "https://cp.example.com/telo";
        let _sender = admission.admit_copy("10.0.1.5".parse().unwrap(), "copy-a", "t1", "vcp_1", true, control_plane);
        let _receiver = admission.admit_copy("10.0.1.6".parse().unwrap(), "copy-b", "t2", "vcp_2", false, control_plane);
        let chunk = |copy: &str, n: u64| format!("/agent/v1/volume-copies/{copy}/chunks/{n}");
        // Its address alone admits its look, and nothing of the mirror's.
        assert_eq!(ask("10.0.1.5", Method::GET, ADMITTED_PATH, None), "admitted");
        assert_eq!(ask("10.0.1.5", Method::GET, "/v2/", None), "refused");
        assert_eq!(ask("10.0.1.5", Method::GET, "/v2/", Some("t1")), "refused");
        // A sender writes its own copy's chunks, sent on below the control plane's path, and reads none.
        assert_eq!(ask("10.0.1.5", Method::PUT, &chunk("vcp_1", 7), Some("t1")), "chunk /telo/agent/v1/volume-copies/vcp_1/chunks/7");
        assert_eq!(ask("10.0.1.5", Method::GET, &chunk("vcp_1", 7), Some("t1")), "refused");
        assert_eq!(ask("10.0.1.5", Method::PUT, &chunk("vcp_1", 7), None), "refused");
        assert_eq!(ask("10.0.1.5", Method::PUT, &chunk("vcp_1", 7), Some("t2")), "refused");
        // Another copy's chunks, another route, a query, and a path not written plainly are refused.
        assert_eq!(ask("10.0.1.5", Method::PUT, &chunk("vcp_2", 7), Some("t1")), "refused");
        assert_eq!(ask("10.0.1.5", Method::GET, "/agent/v1/desired", Some("t1")), "refused");
        assert_eq!(ask("10.0.1.5", Method::PUT, &format!("{}?x=1", chunk("vcp_1", 7)), Some("t1")), "refused");
        assert_eq!(ask("10.0.1.5", Method::PUT, "/agent/v1/volume-copies/vcp_1/chunks/7/..", Some("t1")), "refused");
        assert_eq!(ask("10.0.1.5", Method::PUT, "/agent/v1/volume-copies/vcp_1/chunks/%2e%2e", Some("t1")), "refused");
        assert_eq!(ask("10.0.1.5", Method::PUT, RESULT_PATH, Some("t1")), "refused");
        // A receiver reads its own copy's chunks alone.
        assert_eq!(ask("10.0.1.6", Method::GET, &chunk("vcp_2", 1), Some("t2")), "chunk /telo/agent/v1/volume-copies/vcp_2/chunks/1");
        assert_eq!(ask("10.0.1.6", Method::PUT, &chunk("vcp_2", 1), Some("t2")), "refused");
        assert_eq!(ask("10.0.1.6", Method::GET, &chunk("vcp_1", 1), Some("t2")), "refused");
        // Each keeps its records with its token, as often as it keeps one.
        assert_eq!(ask("10.0.1.6", Method::PUT, RECORD_PATH, None), "refused");
        assert_eq!(ask("10.0.1.6", Method::PUT, RECORD_PATH, Some("t2")), "record");
        assert_eq!(ask("10.0.1.6", Method::PUT, RECORD_PATH, Some("t2")), "record");
        admission.dismiss("copy-b");
        assert_eq!(ask("10.0.1.6", Method::GET, &chunk("vcp_2", 1), Some("t2")), "unknown");
    }
}
