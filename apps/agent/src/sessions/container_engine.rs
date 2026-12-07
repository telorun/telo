//! **A session's container engine**: the Docker Engine API 1.41 subset `Docker.Engine` sends — ping, image inspect
//! and pull, container create, start, inspect, logs, list by label and delete — answered to one session. The session
//! is decided by the connection — the listener that accepted it, or the registered pod it comes from — never by
//! anything the request says: a machine driver serves each session on a listener of its own, a cluster on the
//! agent's relay to the app slot pods it registered (`answers_path` is what the relay hands on). Everything common is
//! here: the bearer token (401 missing, 403 another), the create whitelist (`container_request.rs`), the ceiling (429
//! once the session holds `sessions.containers.max`), and scoping — another session's container is a 404 and a list
//! shows the session's own. A substrate only runs what it is handed ([`SessionContainers`]): sibling containers on
//! docker, pods in a cluster. No Node twin.

use std::collections::BTreeMap;
use std::future::Future;
use std::net::IpAddr;
use std::pin::Pin;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use serde_json::{json, Value};
use telorun_http_transport::http::header::{AUTHORIZATION, CONTENT_TYPE};
use telorun_http_transport::http::{HeaderMap, Method, StatusCode};
use telorun_http_transport::{Body, IncomingBody, Listener, Peer, Request, Response, ServerOptions, TransportFailure};

use super::container_request::{admit, ContainerSpec};
use crate::bounds::SESSION_ENGINE_BODY_BYTES;

/// The Engine API version this engine answers, and the only one.
const API_VERSION: &str = "/v1.41";
const MULTIPLEXED_STREAM: &str = "application/vnd.docker.multiplexed-stream";
/// What a request outside the subset is told.
const SUBSET: &str = "ping, image inspect and pull, container create, start, inspect, logs, list by label and delete";

/// What a substrate's work comes to.
pub type Sent<'a, T> = Pin<Box<dyn Future<Output = Result<T, ContainerError>> + Send + 'a>>;

/// Why a substrate did not do it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ContainerError {
    /// The container is gone.
    NotFound,
    /// The substrate refused, by which status and why: passed on as it is.
    Answered(u16, String),
    /// It could not be asked.
    Unavailable(String),
}

/// How a container stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ContainerState {
    Created,
    Running,
    Exited(i64),
}

/// A container as its substrate has it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionContainer {
    pub id: String,
    /// The session it was started for; `None` for anything that is no session's container.
    pub session: Option<String>,
    pub image: String,
    /// What a session sees of its labels: its own and the session label.
    pub labels: BTreeMap<String, String>,
    pub ports: Vec<u16>,
    /// The ports a binding was asked for at its creation.
    pub bound: Vec<u16>,
    pub state: ContainerState,
    /// Where the session reaches its ports, once it has one.
    pub address: Option<IpAddr>,
}

/// **The session containers port**: what runs a session's containers on a driver's substrate. Every call is of the
/// one session the substrate serves; scoping is decided here, by [`SessionContainer::session`].
pub trait SessionContainers: Send + Sync {
    /// Answers once the substrate does.
    fn ping(&self) -> Sent<'_, ()>;

    /// Whether `image` starts without a pull first.
    fn has_image<'a>(&'a self, image: &'a str) -> Sent<'a, bool>;

    /// Pulls `image`, its progress streamed as the substrate tells it.
    fn pull<'a>(&'a self, image: &'a str) -> Sent<'a, Body>;

    /// The session's containers; anything else among them is left out here.
    fn list(&self) -> Sent<'_, Vec<SessionContainer>>;

    /// A container by its id or name; `None` where there is none.
    fn inspect<'a>(&'a self, id: &'a str) -> Sent<'a, Option<SessionContainer>>;

    /// Creates the container without starting it, and answers its id.
    fn create<'a>(&'a self, spec: &'a ContainerSpec) -> Sent<'a, String>;

    fn start<'a>(&'a self, id: &'a str) -> Sent<'a, ()>;

    /// Its output, in the engine's multiplexed framing (per chunk an 8-byte header: the stream, 1 or 2, three zero
    /// bytes and the payload's length as a big-endian u32), ending when it stops (`follow`) or at once.
    fn logs<'a>(&'a self, id: &'a str, follow: bool, tail: Option<u64>) -> Sent<'a, Body>;

    /// Removes it with its volumes; one that is gone is removed.
    fn remove<'a>(&'a self, id: &'a str) -> Sent<'a, ()>;
}

/// The engine of one session, for as long as it is served.
pub struct SessionEngine {
    session_id: String,
    token: String,
    max: AtomicU64,
    containers: Arc<dyn SessionContainers>,
    /// One create at a time, so the ceiling counts every container there is.
    creating: tokio::sync::Mutex<()>,
}

impl SessionEngine {
    pub fn new(session_id: &str, token: &str, max: u64, containers: Arc<dyn SessionContainers>) -> Arc<Self> {
        Arc::new(Self {
            session_id: session_id.to_owned(),
            token: token.to_owned(),
            max: AtomicU64::new(max),
            containers,
            creating: tokio::sync::Mutex::new(()),
        })
    }

    pub fn token(&self) -> &str {
        &self.token
    }

    /// The machine's `sessions.containers.max` changed.
    pub fn set_max(&self, max: u64) {
        self.max.store(max, Ordering::Relaxed);
    }

    /// Answers one request.
    pub async fn answer(&self, request: Request<IncomingBody>) -> Response<Body> {
        let (head, body) = request.into_parts();
        if let Err(refused) = self.admitted(&head.headers) {
            return refused;
        }
        let shown = head.uri.path_and_query().map_or_else(|| head.uri.path().to_owned(), |path| path.as_str().to_owned());
        let query: Vec<(String, String)> = head
            .uri
            .query()
            .map(|query| url::form_urlencoded::parse(query.as_bytes()).into_owned().collect())
            .unwrap_or_default();
        let asked = |name: &str| query.iter().find(|(key, _)| key == name).map(|(_, value)| value.as_str());
        let Some(rest) = head.uri.path().strip_prefix(API_VERSION).and_then(|rest| rest.strip_prefix('/')) else {
            return outside(&head.method, &shown);
        };
        let segments: Vec<&str> = rest.split('/').collect();
        match (&head.method, segments.as_slice()) {
            (&Method::GET, ["_ping"]) => match self.containers.ping().await {
                Ok(()) => text(StatusCode::OK, "OK"),
                Err(error) => failed(error, None),
            },
            (&Method::GET, ["images", name @ .., "json"]) if !name.is_empty() => self.image(&name.join("/")).await,
            (&Method::POST, ["images", "create"]) => self.pull(asked("fromImage"), asked("tag")).await,
            (&Method::POST, ["containers", "create"]) => match query.first() {
                Some((key, _)) => message(StatusCode::BAD_REQUEST, &format!("{key}: is not accepted by this engine")),
                None => self.create(body).await,
            },
            (&Method::GET, ["containers", "json"]) => self.list(asked("all"), asked("filters")).await,
            (&Method::POST, ["containers", id, "start"]) => match self.owned(id).await {
                Ok(container) => match self.containers.start(&container.id).await {
                    Ok(()) => empty(StatusCode::NO_CONTENT),
                    Err(error) => failed(error, Some(id)),
                },
                Err(refused) => refused,
            },
            (&Method::GET, ["containers", id, "json"]) => match self.owned(id).await {
                Ok(container) => json_answer(StatusCode::OK, &inspected(&container)),
                Err(refused) => refused,
            },
            (&Method::GET, ["containers", id, "logs"]) => self.logs(id, asked("follow"), asked("tail")).await,
            (&Method::DELETE, ["containers", id]) => match self.owned(id).await {
                Ok(container) => match self.containers.remove(&container.id).await {
                    Ok(()) => empty(StatusCode::NO_CONTENT),
                    Err(error) => failed(error, Some(id)),
                },
                Err(refused) => refused,
            },
            _ => outside(&head.method, &shown),
        }
    }

    /// The session's bearer token, or the refusal.
    fn admitted(&self, headers: &HeaderMap) -> Result<(), Response<Body>> {
        let given = headers.get(AUTHORIZATION).and_then(|value| value.to_str().ok());
        let Some(token) = given.and_then(|value| value.strip_prefix("Bearer ")).filter(|token| !token.is_empty()) else {
            return Err(message(StatusCode::UNAUTHORIZED, "this engine needs the session's bearer token"));
        };
        let digest = |text: &str| aws_lc_rs::digest::digest(&aws_lc_rs::digest::SHA256, text.as_bytes());
        let (given, held) = (digest(token), digest(&self.token));
        match aws_lc_rs::constant_time::verify_slices_are_equal(given.as_ref(), held.as_ref()) {
            Ok(()) => Ok(()),
            Err(_) => Err(message(StatusCode::FORBIDDEN, "this token does not admit the session")),
        }
    }

    /// A container of THIS session, or the 404 a foreign or unknown one gets.
    async fn owned(&self, id: &str) -> Result<SessionContainer, Response<Body>> {
        let gone = || message(StatusCode::NOT_FOUND, &format!("No such container: {id}"));
        let plain = !id.is_empty() && id.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'.' | b'-'));
        if !plain {
            return Err(gone());
        }
        match self.containers.inspect(id).await {
            Ok(Some(container)) if container.session.as_deref() == Some(self.session_id.as_str()) => Ok(container),
            Ok(_) | Err(ContainerError::NotFound) => Err(gone()),
            Err(error) => Err(failed(error, Some(id))),
        }
    }

    async fn image(&self, image: &str) -> Response<Body> {
        if !is_reference(image) {
            return message(StatusCode::NOT_FOUND, &format!("No such image: {image}"));
        }
        match self.containers.has_image(image).await {
            Ok(true) => json_answer(StatusCode::OK, &json!({ "Id": image, "RepoTags": [image] })),
            Ok(false) => message(StatusCode::NOT_FOUND, &format!("No such image: {image}")),
            Err(error) => failed(error, None),
        }
    }

    async fn pull(&self, from: Option<&str>, tag: Option<&str>) -> Response<Body> {
        let Some(from) = from.filter(|from| !from.is_empty()) else {
            return message(StatusCode::BAD_REQUEST, "fromImage: is required");
        };
        let image = match tag.filter(|tag| !tag.is_empty()) {
            Some(tag) => format!("{from}:{tag}"),
            None => from.to_owned(),
        };
        if !is_reference(&image) {
            return message(StatusCode::BAD_REQUEST, "fromImage: is not an image reference");
        }
        match self.containers.pull(&image).await {
            Ok(progress) => streamed(StatusCode::OK, "application/json", progress),
            Err(error) => failed(error, None),
        }
    }

    async fn create(&self, body: IncomingBody) -> Response<Body> {
        let bytes = match body.read_to_end(SESSION_ENGINE_BODY_BYTES).await {
            Ok(bytes) => bytes,
            Err(error) => {
                return match error.failure {
                    TransportFailure::BodyTooLarge { limit } => {
                        message(StatusCode::PAYLOAD_TOO_LARGE, &format!("(body): must be at most {limit} bytes"))
                    }
                    _ => message(StatusCode::BAD_REQUEST, &format!("(body): {}", error.message)),
                };
            }
        };
        let Ok(body) = serde_json::from_slice::<Value>(&bytes) else {
            return message(StatusCode::BAD_REQUEST, "(body): must be a JSON object");
        };
        let spec = match admit(&body, &self.session_id) {
            Ok(spec) => spec,
            Err(refused) => return message(StatusCode::BAD_REQUEST, &format!("{}: {}", refused.field, refused.message)),
        };
        let _turn = self.creating.lock().await;
        let held = match self.containers.list().await {
            Ok(all) => all.iter().filter(|container| self.is_own(container)).count(),
            Err(error) => return failed(error, None),
        };
        let max = self.max.load(Ordering::Relaxed);
        if u64::try_from(held).unwrap_or(u64::MAX) >= max {
            let said = format!("this session may hold at most {max} containers at once; remove one first");
            return message(StatusCode::TOO_MANY_REQUESTS, &said);
        }
        match self.containers.create(&spec).await {
            Ok(id) => json_answer(StatusCode::CREATED, &json!({ "Id": id, "Warnings": [] })),
            Err(error) => failed(error, None),
        }
    }

    fn is_own(&self, container: &SessionContainer) -> bool {
        container.session.as_deref() == Some(self.session_id.as_str())
    }

    async fn list(&self, all: Option<&str>, filters: Option<&str>) -> Response<Body> {
        if !matches!(all, Some("true" | "1")) {
            let said = "all: this engine lists every container of the session, so send all=true";
            return message(StatusCode::BAD_REQUEST, said);
        }
        let labels = match label_filters(filters) {
            Ok(labels) => labels,
            Err(said) => return message(StatusCode::BAD_REQUEST, &said),
        };
        let containers = match self.containers.list().await {
            Ok(containers) => containers,
            Err(error) => return failed(error, None),
        };
        let listed: Vec<Value> = containers
            .iter()
            .filter(|container| self.is_own(container))
            .filter(|container| labels.iter().all(|filter| matches_label(container, filter)))
            .map(|container| json!({ "Id": container.id, "Image": container.image, "Labels": container.labels }))
            .collect();
        json_answer(StatusCode::OK, &Value::Array(listed))
    }

    async fn logs(&self, id: &str, follow: Option<&str>, tail: Option<&str>) -> Response<Body> {
        let tail = match tail {
            None | Some("all") => None,
            Some(lines) => match lines.parse::<u64>() {
                Ok(count) if lines.bytes().all(|byte| byte.is_ascii_digit()) => Some(count),
                _ => return message(StatusCode::BAD_REQUEST, "tail: must be a number of lines or all"),
            },
        };
        let container = match self.owned(id).await {
            Ok(container) => container,
            Err(refused) => return refused,
        };
        match self.containers.logs(&container.id, matches!(follow, Some("true" | "1")), tail).await {
            Ok(output) => streamed(StatusCode::OK, MULTIPLEXED_STREAM, output),
            Err(error) => failed(error, Some(id)),
        }
    }
}

/// Whether `path` is one this engine answers, rightly or with its refusal naming the subset: the API version's.
pub fn answers_path(path: &str) -> bool {
    path.strip_prefix(API_VERSION).is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
}

/// Serves a session's engine on its own listener (a Unix socket on a machine) until the future is dropped.
pub async fn serve(listener: Listener, engine: Arc<SessionEngine>) {
    let options = ServerOptions {
        connections: crate::bounds::SESSION_ENGINE_CONNECTIONS,
        body_bytes: SESSION_ENGINE_BODY_BYTES,
        ..ServerOptions::default()
    };
    let handler = move |request: Request<IncomingBody>, _: Peer| {
        let engine = Arc::clone(&engine);
        async move { engine.answer(request).await }
    };
    telorun_http_transport::serve(listener, options, handler, std::future::pending()).await;
}

/// Whether `image` reads as an image reference, and nothing a path could make more of.
fn is_reference(image: &str) -> bool {
    !image.is_empty()
        && image.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-' | b'/' | b':' | b'@'))
        && image.split('/').all(|segment| !segment.is_empty() && segment != "." && segment != "..")
}

/// What inspect answers of a container: the binding a create asked for answered with the address the session
/// reaches it at. Nothing is published on a host.
fn inspected(container: &SessionContainer) -> Value {
    let (status, running, code) = match container.state {
        ContainerState::Created => ("created", false, 0),
        ContainerState::Running => ("running", true, 0),
        ContainerState::Exited(code) => ("exited", false, code),
    };
    let reachable = running.then_some(container.address).flatten();
    let exposed: serde_json::Map<String, Value> = container.ports.iter().map(|port| (format!("{port}/tcp"), json!({}))).collect();
    let ports: serde_json::Map<String, Value> = container
        .ports
        .iter()
        .map(|port| {
            let binding = match reachable.filter(|_| container.bound.contains(port)) {
                Some(address) => json!([{ "HostIp": address.to_string(), "HostPort": port.to_string() }]),
                None => Value::Null,
            };
            (format!("{port}/tcp"), binding)
        })
        .collect();
    json!({
        "Id": container.id,
        "Image": container.image,
        "State": { "Status": status, "Running": running, "ExitCode": code },
        "Config": { "Image": container.image, "Labels": container.labels, "ExposedPorts": exposed },
        "NetworkSettings": { "Ports": ports },
    })
}

/// The `label` filters of a list, or why they are refused.
fn label_filters(raw: Option<&str>) -> Result<Vec<String>, String> {
    let Some(raw) = raw.filter(|raw| !raw.is_empty()) else { return Ok(Vec::new()) };
    let parsed: Value = serde_json::from_str(raw).map_err(|_| "filters: must be JSON".to_owned())?;
    let Some(parsed) = parsed.as_object() else { return Err("filters: must be a JSON object".to_owned()) };
    let mut labels = Vec::new();
    for (key, value) in parsed {
        if key != "label" {
            return Err(format!("filters.{key}: is not accepted by this engine"));
        }
        let listed = value.as_array().map(|items| items.iter().map(Value::as_str).collect::<Option<Vec<_>>>());
        let Some(Some(listed)) = listed else { return Err("filters.label: must be a list of strings".to_owned()) };
        labels.extend(listed.into_iter().map(str::to_owned));
    }
    Ok(labels)
}

fn matches_label(container: &SessionContainer, filter: &str) -> bool {
    match filter.split_once('=') {
        None => container.labels.contains_key(filter),
        Some((key, value)) => container.labels.get(key).is_some_and(|held| held == value),
    }
}

fn outside(method: &Method, shown: &str) -> Response<Body> {
    message(
        StatusCode::NOT_FOUND,
        &format!(
            "{method} {shown} is not served by this engine, which answers the Docker Engine API v1.41 subset: {SUBSET}"
        ),
    )
}

fn failed(error: ContainerError, id: Option<&str>) -> Response<Body> {
    match error {
        ContainerError::NotFound => message(StatusCode::NOT_FOUND, &format!("No such container: {}", id.unwrap_or_default())),
        ContainerError::Answered(status, why) => {
            message(StatusCode::from_u16(status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR), &why)
        }
        ContainerError::Unavailable(why) => {
            tracing::error!(why, "a session's container engine request failed");
            message(StatusCode::INTERNAL_SERVER_ERROR, &why)
        }
    }
}

fn answer_of(status: StatusCode, content_type: Option<&str>, body: Body) -> Response<Body> {
    let mut response = Response::new(body);
    *response.status_mut() = status;
    if let Some(content_type) = content_type.and_then(|value| value.parse().ok()) {
        response.headers_mut().insert(CONTENT_TYPE, content_type);
    }
    response
}

fn empty(status: StatusCode) -> Response<Body> {
    answer_of(status, None, Body::empty())
}

fn text(status: StatusCode, said: &str) -> Response<Body> {
    answer_of(status, Some("text/plain"), Body::from(said.to_owned()))
}

fn json_answer(status: StatusCode, value: &Value) -> Response<Body> {
    answer_of(status, Some("application/json"), Body::from(value.to_string()))
}

/// The engine's own `{ message }` shape.
fn message(status: StatusCode, said: &str) -> Response<Body> {
    json_answer(status, &json!({ "message": said }))
}

fn streamed(status: StatusCode, content_type: &str, body: Body) -> Response<Body> {
    answer_of(status, Some(content_type), body)
}

#[cfg(all(test, unix))]
mod tests {
    use std::sync::Mutex;

    use telorun_http_transport::{Deadlines, HttpClient};

    use super::*;

    /// Containers of two sessions on one substrate, and what was created.
    #[derive(Default)]
    struct Substrate {
        containers: Mutex<Vec<SessionContainer>>,
        created: Mutex<Vec<ContainerSpec>>,
    }

    fn container(id: &str, session: &str) -> SessionContainer {
        SessionContainer {
            id: id.to_owned(),
            session: Some(session.to_owned()),
            image: "postgres:16".to_owned(),
            labels: [("run.telo.session".to_owned(), session.to_owned())].into(),
            ports: vec![5432, 9187],
            bound: vec![5432],
            state: ContainerState::Running,
            address: Some("10.234.0.12".parse().unwrap()),
        }
    }

    impl SessionContainers for Substrate {
        fn ping(&self) -> Sent<'_, ()> {
            Box::pin(async { Ok(()) })
        }

        fn has_image<'a>(&'a self, image: &'a str) -> Sent<'a, bool> {
            Box::pin(async move { Ok(image == "postgres:16") })
        }

        fn pull<'a>(&'a self, image: &'a str) -> Sent<'a, Body> {
            Box::pin(async move { Ok(Body::from(format!("{{\"status\":\"Pulling {image}\"}}\n"))) })
        }

        fn list(&self) -> Sent<'_, Vec<SessionContainer>> {
            Box::pin(async { Ok(self.containers.lock().unwrap().clone()) })
        }

        fn inspect<'a>(&'a self, id: &'a str) -> Sent<'a, Option<SessionContainer>> {
            Box::pin(async move { Ok(self.containers.lock().unwrap().iter().find(|container| container.id == id).cloned()) })
        }

        fn create<'a>(&'a self, spec: &'a ContainerSpec) -> Sent<'a, String> {
            Box::pin(async move {
                let id = format!("c{}", self.containers.lock().unwrap().len());
                let mut made = container(&id, &spec.labels["run.telo.session"]);
                made.labels = spec.labels.clone();
                self.containers.lock().unwrap().push(made);
                self.created.lock().unwrap().push(spec.clone());
                Ok(id)
            })
        }

        fn start<'a>(&'a self, _: &'a str) -> Sent<'a, ()> {
            Box::pin(async { Ok(()) })
        }

        fn logs<'a>(&'a self, _: &'a str, _: bool, _: Option<u64>) -> Sent<'a, Body> {
            Box::pin(async { Ok(Body::from(vec![1, 0, 0, 0, 0, 0, 0, 3, b'h', b'i', b'\n'])) })
        }

        fn remove<'a>(&'a self, id: &'a str) -> Sent<'a, ()> {
            Box::pin(async move {
                self.containers.lock().unwrap().retain(|container| container.id != id);
                Ok(())
            })
        }
    }

    struct Served {
        _directory: tempfile::TempDir,
        http: HttpClient,
        substrate: Arc<Substrate>,
        task: tokio::task::JoinHandle<()>,
    }

    impl Drop for Served {
        fn drop(&mut self) {
            self.task.abort();
        }
    }

    /// Session `a`'s engine, holding at most `max`, on a substrate that holds `b`'s `b0` too.
    fn served(max: u64) -> Served {
        let directory = tempfile::tempdir().unwrap();
        let socket = directory.path().join("engine.sock");
        let listener = tokio::net::UnixListener::bind(&socket).unwrap();
        let substrate = Arc::new(Substrate::default());
        substrate.containers.lock().unwrap().push(container("b0", "b"));
        let engine = SessionEngine::new("a", "token-a", max, Arc::clone(&substrate) as _);
        let task = tokio::spawn(serve(Listener::Unix(listener), engine));
        Served { _directory: directory, http: HttpClient::unix(socket), substrate, task }
    }

    async fn ask(served: &Served, method: Method, path: &str, token: Option<&str>, body: Option<Value>) -> (u16, String) {
        let mut request = Request::builder().method(method).uri(format!("http://docker{path}"));
        if let Some(token) = token {
            request = request.header(AUTHORIZATION, format!("Bearer {token}"));
        }
        let body = body.map_or_else(Body::empty, |body| Body::from(body.to_string()));
        let answer = served.http.send(request.body(body).unwrap(), Deadlines::default()).await.unwrap();
        let status = answer.status().as_u16();
        let body = answer.into_body().read_to_end(1 << 20).await.unwrap();
        (status, String::from_utf8_lossy(&body).into_owned())
    }

    fn said(answer: &(u16, String)) -> (u16, Value) {
        (answer.0, serde_json::from_str(&answer.1).unwrap())
    }

    #[tokio::test]
    async fn the_session_s_token_admits_it_and_nothing_else_does() {
        let served = served(4);
        assert_eq!(said(&ask(&served, Method::GET, "/v1.41/_ping", None, None).await), (401, json!({ "message": "this engine needs the session's bearer token" })));
        assert_eq!(said(&ask(&served, Method::GET, "/v1.41/_ping", Some("token-b"), None).await), (403, json!({ "message": "this token does not admit the session" })));
        assert_eq!(ask(&served, Method::GET, "/v1.41/_ping", Some("token-a"), None).await, (200, "OK".to_owned()));
    }

    #[tokio::test]
    async fn a_request_outside_the_subset_is_refused_naming_the_subset() {
        let served = served(4);
        for (method, path) in [(Method::GET, "/v1.41/info"), (Method::POST, "/v1.41/containers/b0/exec"), (Method::GET, "/v1.45/_ping")] {
            let refusal = format!(
                "{method} {path} is not served by this engine, which answers the Docker Engine API v1.41 subset: ping, image inspect and pull, container create, start, inspect, logs, list by label and delete"
            );
            assert_eq!(said(&ask(&served, method, path, Some("token-a"), None).await), (404, json!({ "message": refusal })));
        }
    }

    #[tokio::test]
    async fn a_create_is_held_to_the_whitelist_and_the_ceiling_with_the_session_s_label_forced() {
        let served = served(1);
        let refused = ask(&served, Method::POST, "/v1.41/containers/create", Some("token-a"), Some(json!({ "Image": "postgres:16", "Privileged": true }))).await;
        assert_eq!(said(&refused), (400, json!({ "message": "Privileged: is not accepted by this engine" })));
        let named = ask(&served, Method::POST, "/v1.41/containers/create?name=db", Some("token-a"), Some(json!({ "Image": "postgres:16" }))).await;
        assert_eq!(said(&named), (400, json!({ "message": "name: is not accepted by this engine" })));

        let body = json!({ "Image": "postgres:16", "Labels": { "acme.role": "db" } });
        let created = ask(&served, Method::POST, "/v1.41/containers/create", Some("token-a"), Some(body.clone())).await;
        assert_eq!(said(&created), (201, json!({ "Id": "c1", "Warnings": [] })));
        let spec = served.substrate.created.lock().unwrap()[0].clone();
        assert_eq!(spec.labels, [("acme.role".to_owned(), "db".to_owned()), ("run.telo.session".to_owned(), "a".to_owned())].into());
        // Another session's container counts for nothing; this session's one is its ceiling.
        let refused = ask(&served, Method::POST, "/v1.41/containers/create", Some("token-a"), Some(body)).await;
        assert_eq!(said(&refused), (429, json!({ "message": "this session may hold at most 1 containers at once; remove one first" })));
    }

    #[tokio::test]
    async fn another_session_s_container_is_no_container_of_this_one() {
        let served = served(4);
        served.substrate.containers.lock().unwrap().push(container("a0", "a"));
        let gone = json!({ "message": "No such container: b0" });
        for (method, path) in [(Method::GET, "/v1.41/containers/b0/json"), (Method::POST, "/v1.41/containers/b0/start"), (Method::DELETE, "/v1.41/containers/b0")] {
            assert_eq!(said(&ask(&served, method, path, Some("token-a"), None).await), (404, gone.clone()));
        }
        assert_eq!(said(&ask(&served, Method::GET, "/v1.41/containers/b0/logs", Some("token-a"), None).await), (404, gone));
        assert_eq!(served.substrate.containers.lock().unwrap().len(), 2);

        let listed = ask(&served, Method::GET, "/v1.41/containers/json?all=1", Some("token-a"), None).await;
        assert_eq!(said(&listed), (200, json!([{ "Id": "a0", "Image": "postgres:16", "Labels": { "run.telo.session": "a" } }])));
        let filtered = ask(&served, Method::GET, "/v1.41/containers/json?all=true&filters=%7B%22label%22%3A%5B%22acme.role%22%5D%7D", Some("token-a"), None).await;
        assert_eq!(said(&filtered), (200, json!([])));

        // Its own: the binding asked for answered with the address the session reaches it at.
        let inspected = ask(&served, Method::GET, "/v1.41/containers/a0/json", Some("token-a"), None).await;
        let (status, inspected) = said(&inspected);
        assert_eq!((status, &inspected["State"]), (200, &json!({ "Status": "running", "Running": true, "ExitCode": 0 })));
        assert_eq!(inspected["NetworkSettings"]["Ports"], json!({ "5432/tcp": [{ "HostIp": "10.234.0.12", "HostPort": "5432" }], "9187/tcp": null }));
        let output = ask(&served, Method::GET, "/v1.41/containers/a0/logs?follow=1&tail=10", Some("token-a"), None).await;
        assert_eq!(output, (200, "\u{1}\0\0\0\0\0\0\u{3}hi\n".to_owned()));
        assert_eq!(ask(&served, Method::DELETE, "/v1.41/containers/a0?force=1&v=1", Some("token-a"), None).await.0, 204);
        assert_eq!(served.substrate.containers.lock().unwrap().iter().map(|container| container.id.as_str()).collect::<Vec<_>>(), ["b0"]);
    }
}
