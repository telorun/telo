//! The cluster's API server, as this driver asks it: HTTPS with the pod's service-account token, under the
//! authority its account was given. Written here as the Docker engine's client is, no library. No Node twin.

use std::path::PathBuf;
use std::sync::{Mutex, PoisonError};
use std::time::Duration;

use serde_json::{json, Value};
use telorun_http_transport::http::header::{AUTHORIZATION, CONTENT_TYPE, RETRY_AFTER};
use telorun_http_transport::http::{Method, StatusCode};
use telorun_http_transport::{Body, ClientTls, Deadlines, EgressPolicy, HttpClient, IncomingBody, Request, Roots};
use tokio::time::Instant;

use super::FIELD_MANAGER;
use crate::bounds::{
    CLUSTER_ANSWER_BYTES, CLUSTER_EVENT_BYTES, CLUSTER_IDLE, CLUSTER_LIST_PAGE, CLUSTER_RETRY_AFTER_MOST,
    CLUSTER_TOKEN_REREAD, CLUSTER_WATCH_IDLE, CLUSTER_WATCH_SECONDS,
};

const ACCOUNT: &str = "/var/run/secrets/kubernetes.io/serviceaccount";
const METADATA_ONLY: &str = "application/json;as=PartialObjectMetadataList;g=meta.k8s.io;v=v1";

/// A kind of object, and where the API server keeps it.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Resource {
    /// `v1`, `apps/v1`.
    pub api_version: String,
    pub kind: String,
    pub plural: String,
    pub namespaced: bool,
}

impl Resource {
    pub fn new(api_version: &str, kind: &str, plural: &str, namespaced: bool) -> Self {
        Self { api_version: api_version.to_owned(), kind: kind.to_owned(), plural: plural.to_owned(), namespaced }
    }

    pub fn namespaces() -> Self {
        Self::new("v1", "Namespace", "namespaces", false)
    }

    pub fn secrets() -> Self {
        Self::new("v1", "Secret", "secrets", true)
    }

    pub fn services() -> Self {
        Self::new("v1", "Service", "services", true)
    }

    pub fn pods() -> Self {
        Self::new("v1", "Pod", "pods", true)
    }

    pub fn deployments() -> Self {
        Self::new("apps/v1", "Deployment", "deployments", true)
    }

    pub fn stateful_sets() -> Self {
        Self::new("apps/v1", "StatefulSet", "statefulsets", true)
    }

    pub fn network_policies() -> Self {
        Self::new("networking.k8s.io/v1", "NetworkPolicy", "networkpolicies", true)
    }

    pub fn ingresses() -> Self {
        Self::new("networking.k8s.io/v1", "Ingress", "ingresses", true)
    }

    pub fn ingress_classes() -> Self {
        Self::new("networking.k8s.io/v1", "IngressClass", "ingressclasses", false)
    }

    pub fn http_routes(version: &str) -> Self {
        Self::new(&format!("gateway.networking.k8s.io/{version}"), "HTTPRoute", "httproutes", true)
    }

    pub fn persistent_volume_claims() -> Self {
        Self::new("v1", "PersistentVolumeClaim", "persistentvolumeclaims", true)
    }

    pub fn jobs() -> Self {
        Self::new("batch/v1", "Job", "jobs", true)
    }

    pub fn storage_classes() -> Self {
        Self::new("storage.k8s.io/v1", "StorageClass", "storageclasses", false)
    }

    pub fn leases() -> Self {
        Self::new("coordination.k8s.io/v1", "Lease", "leases", true)
    }

    pub fn admission_policies() -> Self {
        Self::new("admissionregistration.k8s.io/v1", "ValidatingAdmissionPolicy", "validatingadmissionpolicies", false)
    }

    pub fn nodes() -> Self {
        Self::new("v1", "Node", "nodes", false)
    }

    pub fn role_bindings() -> Self {
        Self::new("rbac.authorization.k8s.io/v1", "RoleBinding", "rolebindings", true)
    }

    pub fn endpoint_slices() -> Self {
        Self::new("discovery.k8s.io/v1", "EndpointSlice", "endpointslices", true)
    }

    pub fn replica_sets() -> Self {
        Self::new("apps/v1", "ReplicaSet", "replicasets", true)
    }

    /// The collection: of a namespace, or of all of them where none is named.
    pub fn collection(&self, namespace: Option<&str>) -> String {
        let root = match self.api_version.contains('/') {
            true => format!("/apis/{}", self.api_version),
            false => format!("/api/{}", self.api_version),
        };
        match namespace.filter(|_| self.namespaced) {
            Some(namespace) => format!("{root}/namespaces/{namespace}/{}", self.plural),
            None => format!("{root}/{}", self.plural),
        }
    }

    pub fn object(&self, namespace: Option<&str>, name: &str) -> String {
        format!("{}/{name}", self.collection(namespace))
    }

    /// The resource an object of `apiVersion` and `kind` is, among `known`.
    pub fn of<'a>(object: &Value, known: &'a [Resource]) -> Option<&'a Resource> {
        let (api_version, kind) = (object["apiVersion"].as_str()?, object["kind"].as_str()?);
        known.iter().find(|resource| resource.api_version == api_version && resource.kind == kind)
    }
}

/// Why the API server did not do it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ApiError {
    /// It cannot be asked now.
    Unavailable(String),
    /// It answered that it will not: by which status, its reason (`AlreadyExists`, `Conflict`, …) and its words.
    Answered { status: u16, reason: String, message: String },
}

impl ApiError {
    pub fn status(&self) -> Option<u16> {
        match self {
            Self::Answered { status, .. } => Some(*status),
            Self::Unavailable(_) => None,
        }
    }

    pub fn is_not_found(&self) -> bool {
        self.status() == Some(404)
    }

    /// Another write came first: an object that exists, or a `resourceVersion` that is not the one there.
    pub fn is_conflict(&self) -> bool {
        self.status() == Some(409)
    }

    /// The account may not.
    pub fn is_forbidden(&self) -> bool {
        self.status() == Some(403)
    }

    /// What a watch was asked from is no longer kept.
    pub fn is_gone(&self) -> bool {
        self.status() == Some(410)
    }

    pub fn why(&self) -> String {
        match self {
            Self::Unavailable(why) => why.clone(),
            Self::Answered { status, message, .. } => format!("the API server answered {status}: {message}"),
        }
    }
}

impl std::fmt::Display for ApiError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.why())
    }
}

pub type Called<T> = Result<T, ApiError>;

/// What a request is authenticated by.
#[derive(Debug, Clone)]
pub enum Token {
    None,
    Fixed(String),
    /// A projected token, which the kubelet rotates: read again every so often.
    File(PathBuf),
}

/// Where the API server is, and how it is spoken to.
pub struct Endpoint {
    /// `https://10.96.0.1:443`, without a path.
    pub base: String,
    pub token: Token,
    pub tls: Option<ClientTls>,
}

impl Endpoint {
    /// The pod's own: the address the kubelet gives it, its account's token and the cluster's authority.
    pub fn in_cluster() -> Result<Self, String> {
        let host = std::env::var("KUBERNETES_SERVICE_HOST").ok().filter(|host| !host.is_empty());
        let host =
            host.ok_or("KUBERNETES_SERVICE_HOST is not set: the agent runs in a pod of the cluster it drives")?;
        let port = std::env::var("KUBERNETES_SERVICE_PORT").unwrap_or_else(|_| "443".to_owned());
        let host = if host.contains(':') { format!("[{host}]") } else { host };
        let ca = format!("{ACCOUNT}/ca.crt");
        let pem = std::fs::read(&ca).map_err(|error| format!("{ca} cannot be read: {error}"))?;
        let roots = Roots::pinned(&pem).map_err(|error| error.message)?;
        let tls = ClientTls::new(crate::outbound::provider(), roots).map_err(|error| error.message)?;
        Ok(Self {
            base: format!("https://{host}:{port}"),
            token: Token::File(format!("{ACCOUNT}/token").into()),
            tls: Some(tls),
        })
    }

    /// The namespace the pod runs in.
    pub fn own_namespace() -> Result<String, String> {
        let file = format!("{ACCOUNT}/namespace");
        let read = std::fs::read_to_string(&file).map_err(|error| format!("{file} cannot be read: {error}"))?;
        Ok(read.trim().to_owned())
    }
}

/// One page after another of a list, and the version of the collection it was read at.
#[derive(Debug, Clone, Default)]
pub struct Listed {
    pub items: Vec<Value>,
    pub resource_version: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EventKind {
    Added,
    Modified,
    Deleted,
    /// Nothing changed; the collection is at the object's `resourceVersion`.
    Bookmark,
}

#[derive(Debug, Clone)]
pub struct Event {
    pub kind: EventKind,
    pub object: Value,
}

pub struct Cluster {
    client: HttpClient,
    base: String,
    token: Token,
    tls: Option<ClientTls>,
    /// The token as it was read last, and when; behind a lock, so a session's engine asks from any thread.
    read: Mutex<Option<(String, Instant)>>,
}

impl Cluster {
    pub fn new(endpoint: Endpoint) -> Self {
        Self {
            client: HttpClient::tcp(endpoint.tls.clone(), EgressPolicy::open()),
            base: endpoint.base.trim_end_matches('/').to_owned(),
            token: endpoint.token,
            tls: endpoint.tls,
            read: Mutex::default(),
        }
    }

    /// The same API server, asked over connections of its own: where HTTP/2 is spoken, one connection more.
    pub fn sibling(&self) -> Self {
        Self::new(Endpoint { base: self.base.clone(), token: self.token.clone(), tls: self.tls.clone() })
    }

    async fn bearer(&self) -> Called<Option<String>> {
        match &self.token {
            Token::None => Ok(None),
            Token::Fixed(token) => Ok(Some(token.clone())),
            Token::File(file) => {
                let kept = self.read.lock().unwrap_or_else(PoisonError::into_inner).clone().filter(|(_, at)| at.elapsed() < CLUSTER_TOKEN_REREAD);
                if let Some((token, _)) = kept {
                    return Ok(Some(token));
                }
                let read = tokio::fs::read_to_string(file).await;
                let token = read.map_err(|error| {
                    ApiError::Unavailable(format!("the account's token at {} cannot be read: {error}", file.display()))
                })?;
                let token = token.trim().to_owned();
                *self.read.lock().unwrap_or_else(PoisonError::into_inner) = Some((token.clone(), Instant::now()));
                Ok(Some(token))
            }
        }
    }

    async fn send(
        &self,
        method: Method,
        path_and_query: &str,
        body: Option<(&str, Vec<u8>)>,
        idle: Duration,
    ) -> Called<IncomingBody> {
        self.send_accepting(method, path_and_query, body, idle, "application/json").await
    }

    async fn send_accepting(
        &self,
        method: Method,
        path_and_query: &str,
        body: Option<(&str, Vec<u8>)>,
        idle: Duration,
        accept: &str,
    ) -> Called<IncomingBody> {
        // A 429 is the API server's flow control: asked again once, after the pause it names.
        let mut throttled = false;
        loop {
            let mut request = Request::builder().method(method.clone()).uri(format!("{}{path_and_query}", self.base));
            if let Some(token) = self.bearer().await? {
                request = request.header(AUTHORIZATION, format!("Bearer {token}"));
            }
            request = request.header("Accept", accept);
            let sent = match &body {
                Some((media_type, bytes)) => {
                    request = request.header(CONTENT_TYPE, *media_type);
                    Body::from(bytes.clone())
                }
                None => Body::empty(),
            };
            let request = request.body(sent).map_err(|error| ApiError::Unavailable(error.to_string()))?;
            let answer = self.client.send(request, Deadlines { idle, ..Deadlines::default() }).await;
            let answer = answer.map_err(|error| ApiError::Unavailable(error.message))?;
            let status = answer.status();
            if status.is_success() {
                return Ok(answer.into_body());
            }
            if status == StatusCode::TOO_MANY_REQUESTS && !throttled {
                throttled = true;
                tokio::time::sleep(retry_after(answer.headers().get(RETRY_AFTER).and_then(|value| value.to_str().ok()))).await;
                continue;
            }
            let said = answer.into_body().read_to_end(CLUSTER_ANSWER_BYTES).await.unwrap_or_default();
            return Err(refusal(status, &said));
        }
    }

    async fn whole(&self, method: Method, path: &str, body: Option<(&str, Vec<u8>)>) -> Called<Value> {
        self.whole_accepting(method, path, body, "application/json").await
    }

    async fn whole_accepting(
        &self,
        method: Method,
        path: &str,
        body: Option<(&str, Vec<u8>)>,
        accept: &str,
    ) -> Called<Value> {
        let answer = self.send_accepting(method, path, body, CLUSTER_IDLE, accept).await?;
        let bytes = answer.read_to_end(CLUSTER_ANSWER_BYTES).await;
        let bytes = bytes.map_err(|error| ApiError::Unavailable(error.message))?;
        if bytes.is_empty() {
            return Ok(Value::Null);
        }
        serde_json::from_slice(&bytes)
            .map_err(|error| ApiError::Unavailable(format!("the API server's answer does not read: {error}")))
    }

    pub async fn get(&self, path: &str) -> Called<Value> {
        self.whole(Method::GET, path, None).await
    }

    /// An object, or `None` where there is none.
    pub async fn read(&self, resource: &Resource, namespace: Option<&str>, name: &str) -> Called<Option<Value>> {
        match self.get(&resource.object(namespace, name)).await {
            Ok(object) => Ok(Some(object)),
            Err(error) if error.is_not_found() => Ok(None),
            Err(error) => Err(error),
        }
    }

    pub async fn post(&self, path: &str, body: &Value) -> Called<Value> {
        self.whole(Method::POST, path, Some(("application/json", body.to_string().into_bytes()))).await
    }

    pub async fn create(&self, resource: &Resource, namespace: Option<&str>, object: &Value) -> Called<Value> {
        self.post(&resource.collection(namespace), object).await
    }

    /// Replaces an object; one whose `metadata.resourceVersion` is not the one there is a conflict.
    pub async fn replace(&self, resource: &Resource, namespace: Option<&str>, object: &Value) -> Called<Value> {
        let name = object["metadata"]["name"].as_str().unwrap_or_default();
        let body = Some(("application/json", object.to_string().into_bytes()));
        self.whole(Method::PUT, &resource.object(namespace, name), body).await
    }

    /// Applies an object server-side as [`FIELD_MANAGER`], taking over fields another manager holds.
    pub async fn apply(&self, resource: &Resource, object: &Value) -> Called<Value> {
        let metadata = &object["metadata"];
        let name = metadata["name"].as_str().unwrap_or_default();
        let path = resource.object(metadata["namespace"].as_str(), name);
        let query = format!("?fieldManager={FIELD_MANAGER}&force=true");
        let body = Some(("application/apply-patch+yaml", object.to_string().into_bytes()));
        self.whole(Method::PATCH, &format!("{path}{query}"), body).await
    }

    /// What applying an object would do, written nowhere: admission judges it as it would the write.
    pub async fn apply_dry_run(&self, resource: &Resource, object: &Value) -> Called<Value> {
        let metadata = &object["metadata"];
        let name = metadata["name"].as_str().unwrap_or_default();
        let path = resource.object(metadata["namespace"].as_str(), name);
        let query = format!("?fieldManager={FIELD_MANAGER}&force=true&dryRun=All");
        let body = Some(("application/apply-patch+yaml", object.to_string().into_bytes()));
        self.whole(Method::PATCH, &format!("{path}{query}"), body).await
    }

    /// Deletes an object, at `resource_version` alone where one is named; one that is gone already is as good.
    pub async fn delete(
        &self,
        resource: &Resource,
        namespace: Option<&str>,
        name: &str,
        resource_version: Option<&str>,
    ) -> Called<()> {
        let mut options = json!({ "kind": "DeleteOptions", "apiVersion": "v1", "propagationPolicy": "Background" });
        if let Some(version) = resource_version {
            options["preconditions"] = json!({ "resourceVersion": version });
        }
        let body = Some(("application/json", options.to_string().into_bytes()));
        match self.whole(Method::DELETE, &resource.object(namespace, name), body).await {
            Ok(_) => Ok(()),
            Err(error) if error.is_not_found() => Ok(()),
            Err(error) => Err(error),
        }
    }

    /// What deleting an object would do, deleting nothing: admission judges it as it would the delete.
    pub async fn delete_dry_run(&self, resource: &Resource, namespace: Option<&str>, name: &str) -> Called<()> {
        let options = json!({ "kind": "DeleteOptions", "apiVersion": "v1", "dryRun": ["All"] });
        let body = Some(("application/json", options.to_string().into_bytes()));
        self.whole(Method::DELETE, &format!("{}?dryRun=All", resource.object(namespace, name)), body).await.map(drop)
    }

    /// Every object of a collection whose labels `selector` selects, page by page.
    pub async fn list(&self, resource: &Resource, namespace: Option<&str>, selector: &str) -> Called<Listed> {
        self.list_accepting(resource, namespace, selector, "application/json").await
    }

    /// The same, of each object its `metadata` alone: what a list of Secrets is read as where their data is not
    /// wanted.
    pub async fn list_metadata(&self, resource: &Resource, namespace: Option<&str>, selector: &str) -> Called<Listed> {
        self.list_accepting(resource, namespace, selector, METADATA_ONLY).await
    }

    async fn list_accepting(
        &self,
        resource: &Resource,
        namespace: Option<&str>,
        selector: &str,
        accept: &str,
    ) -> Called<Listed> {
        let mut listed = Listed::default();
        let mut next: Option<String> = None;
        loop {
            // The serializer is gone before the await, so a request is sent from any thread.
            let path = {
                let mut query = url::form_urlencoded::Serializer::new(String::new());
                query.append_pair("limit", &CLUSTER_LIST_PAGE.to_string());
                if !selector.is_empty() {
                    query.append_pair("labelSelector", selector);
                }
                if let Some(next) = &next {
                    query.append_pair("continue", next);
                }
                format!("{}?{}", resource.collection(namespace), query.finish())
            };
            let page = self.whole_accepting(Method::GET, &path, None, accept).await?;
            if let Some(items) = page["items"].as_array() {
                listed.items.extend(items.iter().cloned());
            }
            listed.resource_version = page["metadata"]["resourceVersion"].as_str().unwrap_or_default().to_owned();
            next = page["metadata"]["continue"].as_str().filter(|next| !next.is_empty()).map(str::to_owned);
            if next.is_none() {
                return Ok(listed);
            }
        }
    }

    /// What changes in a collection from `resource_version` on: of one namespace where one is named, else of a
    /// cluster-scoped kind.
    pub async fn watch_in(
        &self,
        resource: &Resource,
        namespace: Option<&str>,
        selector: &str,
        resource_version: &str,
    ) -> Called<Watch> {
        let mut query = url::form_urlencoded::Serializer::new(String::new());
        query.append_pair("watch", "1");
        query.append_pair("allowWatchBookmarks", "true");
        query.append_pair("timeoutSeconds", &CLUSTER_WATCH_SECONDS.to_string());
        query.append_pair("resourceVersion", resource_version);
        if !selector.is_empty() {
            query.append_pair("labelSelector", selector);
        }
        let path = format!("{}?{}", resource.collection(namespace), query.finish());
        let body = self.send(Method::GET, &path, None, CLUSTER_WATCH_IDLE).await?;
        Ok(Watch { body, held: Vec::new() })
    }

    /// What a container of a pod wrote, each line after its RFC 3339 time, as the log API has it: stdout and
    /// stderr together. `follow` goes on until the container ends or the API server ends the stream.
    pub async fn pod_log(&self, namespace: &str, pod: &str, asked: &LogAsked<'_>) -> Called<IncomingBody> {
        let path = {
            let mut query = url::form_urlencoded::Serializer::new(String::new());
            query.append_pair("container", asked.container);
            query.append_pair("timestamps", "true");
            if asked.follow {
                query.append_pair("follow", "true");
            }
            if let Some(since) = asked.since {
                query.append_pair("sinceTime", since);
            }
            if let Some(tail) = asked.tail {
                query.append_pair("tailLines", &tail.to_string());
            }
            format!("{}/log?{}", Resource::pods().object(Some(namespace), pod), query.finish())
        };
        self.send_accepting(Method::GET, &path, None, CLUSTER_WATCH_IDLE, "text/plain").await
    }
}

/// What is asked of a container's log.
#[derive(Debug, Clone, Copy)]
pub struct LogAsked<'a> {
    pub container: &'a str,
    pub follow: bool,
    /// RFC 3339.
    pub since: Option<&'a str>,
    pub tail: Option<u64>,
}

/// How long a 429 asks to be waited: its `Retry-After` seconds, a second where it names none, and
/// `CLUSTER_RETRY_AFTER_MOST` at most.
fn retry_after(said: Option<&str>) -> Duration {
    let seconds = said.and_then(|said| said.trim().parse::<u64>().ok()).unwrap_or(1);
    Duration::from_secs(seconds).min(CLUSTER_RETRY_AFTER_MOST)
}

/// An API server's refusal, by its `Status`.
fn refusal(status: StatusCode, body: &[u8]) -> ApiError {
    let said: Value = serde_json::from_slice(body).unwrap_or_default();
    let message = said["message"].as_str().map_or_else(|| format!("{status}"), str::to_owned);
    ApiError::Answered {
        status: status.as_u16(),
        reason: said["reason"].as_str().unwrap_or_default().to_owned(),
        message,
    }
}

/// The events of one watch, each a line.
pub struct Watch {
    body: IncomingBody,
    held: Vec<u8>,
}

impl Watch {
    /// The next event; `None` once the API server ended the watch, `Err` for what it said instead of one (a
    /// version no longer kept is a 410).
    pub async fn next(&mut self) -> Option<Called<Event>> {
        loop {
            if let Some(end) = self.held.iter().position(|byte| *byte == b'\n') {
                let rest = self.held.split_off(end + 1);
                let line = std::mem::replace(&mut self.held, rest);
                if line.iter().all(u8::is_ascii_whitespace) {
                    continue;
                }
                return Some(event_of(&line));
            }
            if self.held.len() > CLUSTER_EVENT_BYTES {
                return Some(Err(ApiError::Unavailable("an event of a watch is longer than any of ours".to_owned())));
            }
            match self.body.chunk().await {
                Ok(Some(chunk)) => self.held.extend_from_slice(&chunk),
                Ok(None) => return None,
                Err(error) => return Some(Err(ApiError::Unavailable(error.message))),
            }
        }
    }
}

fn event_of(line: &[u8]) -> Called<Event> {
    let event: Value = serde_json::from_slice(line)
        .map_err(|error| ApiError::Unavailable(format!("an event of a watch does not read: {error}")))?;
    let kind = match event["type"].as_str() {
        Some("ADDED") => EventKind::Added,
        Some("MODIFIED") => EventKind::Modified,
        Some("DELETED") => EventKind::Deleted,
        Some("BOOKMARK") => EventKind::Bookmark,
        Some("ERROR") => {
            let status = &event["object"];
            return Err(ApiError::Answered {
                status: status["code"].as_u64().and_then(|code| u16::try_from(code).ok()).unwrap_or(500),
                reason: status["reason"].as_str().unwrap_or_default().to_owned(),
                message: status["message"].as_str().unwrap_or_default().to_owned(),
            });
        }
        other => return Err(ApiError::Unavailable(format!("a watch said {other:?}, which is no event"))),
    };
    let object = event.get("object").cloned().unwrap_or_default();
    Ok(Event { kind, object })
}

/// The `fieldsV1` of what [`FIELD_MANAGER`] last applied of an object, which another writer taking a field over
/// changes.
pub fn applied_fields(object: &Value) -> Option<Value> {
    let entries = object["metadata"]["managedFields"].as_array()?;
    let ours = entries.iter().find(|entry| {
        entry["manager"].as_str() == Some(FIELD_MANAGER)
            && entry["operation"].as_str() == Some("Apply")
            && entry["subresource"].as_str().unwrap_or_default().is_empty()
    })?;
    ours.get("fieldsV1").cloned()
}

#[cfg(test)]
mod tests {
    use super::super::fake_cluster::FakeCluster;
    use super::*;

    #[tokio::test]
    async fn a_request_the_api_server_throttles_is_asked_again_once_after_the_pause_it_names() {
        let fake = FakeCluster::start().await;
        let cluster = fake.cluster();
        fake.throttle(1);
        let started = Instant::now();
        assert_eq!(cluster.get("/version").await.unwrap()["gitVersion"], "v1.31.2");
        assert!(started.elapsed() >= Duration::from_secs(1));
        // Throttled again, it is the API server's answer.
        fake.throttle(2);
        assert_eq!(cluster.get("/version").await.unwrap_err().status(), Some(429));
        assert_eq!(retry_after(Some("120")), CLUSTER_RETRY_AFTER_MOST);
        assert_eq!(retry_after(None), Duration::from_secs(1));
    }
}
