//! An API server in the test's process, keeping what the driver's tests need of one: objects by collection (Jobs,
//! claims and pods among them, whose status a test writes as the cluster's controllers and kubelet would), labels
//! selected, lists in pages, `resourceVersion` preconditions, immutable Secrets, server-side apply with
//! its managed fields, namespaces whose deletion takes what is in them, watches of every namespace or of one
//! replayed from a version, and pods' logs as a test writes them. Its RBAC is what the driver's tests need of one:
//! access reviews refused as a test says, who the account is, a namespace refusing everything (403) while it holds
//! no RoleBinding `agent` of the namespace role once that is enforced, server-side dry runs, and an admission policy
//! refusing the binding outside the agent's namespaces and, as the ownership rules are enforced, what a namespace of
//! another install (or of none) is written, deleted or bound in. No Node
//! twin.

use std::collections::BTreeMap;
use std::rc::Rc;
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};
use telorun_http_transport::http::header::{ACCEPT, AUTHORIZATION, CONTENT_TYPE};
use telorun_http_transport::http::{Method, StatusCode};
use telorun_http_transport::{serve, Body, IncomingBody, Listener, Peer, Request, Response, ServerOptions};
use tokio::sync::mpsc;

use super::api::{Cluster, Endpoint, Resource, Token};
use super::{FIELD_MANAGER, INSTALL_LABEL};

type Key = (String, String, Option<String>, String);

struct Watcher {
    api_version: String,
    plural: String,
    namespace: Option<String>,
    selector: String,
    sender: mpsc::UnboundedSender<Vec<u8>>,
}

#[derive(Default)]
struct State {
    revision: u64,
    objects: BTreeMap<Key, Value>,
    log: Vec<(u64, Key, &'static str, Value)>,
    watchers: Vec<Watcher>,
    /// `<METHOD> <path>` of every write, in order.
    writes: Vec<String>,
    /// The query of every list, in order.
    lists: Vec<String>,
    /// `<METHOD> <path>` of every request, in order.
    requests: Vec<String>,
    version: String,
    groups: Vec<Value>,
    /// `(verb, resource, namespace)` an access review answers no for.
    denied: Vec<(String, String, Option<String>)>,
    /// `(verb, resource, namespace, name)` an access review asking exactly that answers no for.
    denied_exactly: Vec<(String, String, Option<String>, Option<String>)>,
    /// Who the account is.
    user: String,
    /// The ClusterRole a namespace's RoleBinding `agent` must name for anything in it to be answered, and the
    /// namespaces whose rights come from elsewhere (the chart's Role of the agent's own).
    bindings_role: Option<String>,
    unbound_namespaces: Vec<String>,
    /// `(policy, namespace)`: a RoleBinding written there is refused by that admission policy.
    confined: Vec<(String, String)>,
    route_confined: Vec<(String, String)>,
    /// `(policy, namespace, service)`: an EndpointSlice written there for any other Service is refused by that policy.
    slice_confined: Vec<(String, String, String)>,
    /// `(policy, install, rules)`: the ownership rules the policy holds, which compare namespaces' install label.
    owned: Option<(String, String, Vec<Ownership>)>,
    /// Tokens whose requests reach nothing: no answer comes.
    cut: Vec<String>,
    /// Requests still to be answered 429, `Retry-After: 1`, before any is answered.
    throttled: usize,
    /// Each pod's log, a line each after its time, by namespace and name.
    logs: BTreeMap<(String, String), Vec<String>>,
    log_followers: Vec<((String, String), mpsc::UnboundedSender<Vec<u8>>)>,
}

/// The four rules of the chart's policy that decide whose a namespace is.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Ownership {
    Create,
    Update,
    Delete,
    Binding,
}

impl Ownership {
    pub const ALL: [Self; 4] = [Self::Create, Self::Update, Self::Delete, Self::Binding];
}

pub struct FakeCluster {
    state: Arc<Mutex<State>>,
    address: String,
}

fn status(code: StatusCode, reason: &str, message: &str) -> (StatusCode, Value) {
    let body = json!({
        "kind": "Status", "apiVersion": "v1", "status": "Failure",
        "message": message, "reason": reason, "code": code.as_u16(),
    });
    (code, body)
}

fn selects(selector: &str, object: &Value) -> bool {
    let labels = &object["metadata"]["labels"];
    selector.split(',').filter(|term| !term.is_empty()).all(|term| match term.split_once("!=") {
        Some((key, value)) => labels[key].as_str() != Some(value),
        None => match term.split_once('=') {
            Some((key, value)) => labels[key].as_str() == Some(value),
            None => labels.get(term).is_some(),
        },
    })
}

/// What an object is apart from what the server keeps of it.
fn content(object: &Value) -> Value {
    let mut content = object.clone();
    if let Some(metadata) = content["metadata"].as_object_mut() {
        for kept in ["resourceVersion", "managedFields", "uid", "creationTimestamp", "generation"] {
            metadata.remove(kept);
        }
    }
    if let Some(object) = content.as_object_mut() {
        object.remove("status");
    }
    content
}

fn fingerprint(object: &Value) -> Value {
    let digest = aws_lc_rs::digest::digest(&aws_lc_rs::digest::SHA256, content(object).to_string().as_bytes());
    let hex: String = digest.as_ref().iter().map(|byte| format!("{byte:02x}")).collect();
    json!({ "f:fingerprint": hex })
}

impl State {
    fn next(&mut self) -> String {
        self.revision += 1;
        self.revision.to_string()
    }

    fn emit(&mut self, kind: &'static str, key: &Key, object: &Value) {
        self.log.push((self.revision, key.clone(), kind, object.clone()));
        let line = format!("{}\n", json!({ "type": kind, "object": object }));
        self.watchers.retain(|watcher| {
            let elsewhere = watcher.namespace.is_some() && watcher.namespace != key.2;
            if watcher.api_version != key.0 || watcher.plural != key.1 || elsewhere || !selects(&watcher.selector, object) {
                return !watcher.sender.is_closed();
            }
            watcher.sender.send(line.clone().into_bytes()).is_ok()
        });
    }

    fn namespace_exists(&self, namespace: &Option<String>) -> bool {
        match namespace {
            None => true,
            Some(namespace) => {
                self.objects.contains_key(&("v1".to_owned(), "namespaces".to_owned(), None, namespace.clone()))
            }
        }
    }

    fn store(&mut self, key: Key, mut object: Value, created: bool) -> Value {
        let revision = self.next();
        object["metadata"]["resourceVersion"] = json!(revision);
        object["metadata"]["name"] = json!(key.3);
        if let Some(namespace) = &key.2 {
            object["metadata"]["namespace"] = json!(namespace);
        }
        if created {
            object["metadata"]["uid"] = json!(format!("uid-{revision}"));
            object["metadata"]["generation"] = json!(1);
        }
        self.objects.insert(key.clone(), object.clone());
        self.emit(if created { "ADDED" } else { "MODIFIED" }, &key, &object);
        object
    }

    fn remove(&mut self, key: &Key) -> Option<Value> {
        let object = self.objects.remove(key)?;
        self.next();
        self.emit("DELETED", key, &object);
        if key.1 == "namespaces" && key.0 == "v1" {
            let inside: Vec<Key> =
                self.objects.keys().filter(|of| of.2.as_deref() == Some(key.3.as_str())).cloned().collect();
            for of in inside {
                self.remove(&of);
            }
        }
        Some(object)
    }

    fn answer(
        &mut self,
        method: &Method,
        path: &str,
        query: &BTreeMap<String, String>,
        body: &[u8],
        media: &str,
        metadata_only: bool,
    ) -> (StatusCode, Value) {
        if path == "/version" {
            return (StatusCode::OK, json!({ "gitVersion": self.version }));
        }
        if path == "/apis" {
            return (StatusCode::OK, json!({ "kind": "APIGroupList", "groups": self.groups }));
        }
        if let Some(group) = path.strip_prefix("/apis/").filter(|rest| !rest.contains('/')) {
            return match self.groups.iter().find(|of| of["name"] == group) {
                Some(group) => (StatusCode::OK, group.clone()),
                None => status(StatusCode::NOT_FOUND, "NotFound", "the server could not find the requested resource"),
            };
        }
        let (api_version, rest) = match path.strip_prefix("/api/") {
            Some(rest) => rest.split_once('/').map(|(version, rest)| (version.to_owned(), rest)),
            None => path.strip_prefix("/apis/").and_then(|rest| {
                let mut parts = rest.splitn(3, '/');
                let (group, version, rest) = (parts.next()?, parts.next()?, parts.next()?);
                Some((format!("{group}/{version}"), rest))
            }),
        }
        .unwrap_or_default();
        let rest: Vec<&str> = rest.split('/').filter(|part| !part.is_empty()).collect();
        let (namespace, plural, name) = match rest.as_slice() {
            ["namespaces", namespace, plural] => (Some((*namespace).to_owned()), *plural, None),
            ["namespaces", namespace, plural, name] => (Some((*namespace).to_owned()), *plural, Some(*name)),
            [plural] => (None, *plural, None),
            [plural, name] => (None, *plural, Some(*name)),
            _ => return status(StatusCode::NOT_FOUND, "NotFound", "no such path"),
        };
        let body: Value = serde_json::from_slice(body).unwrap_or_default();
        if plural == "selfsubjectaccessreviews" {
            let attributes = &body["spec"]["resourceAttributes"];
            let of = |name: &str| attributes[name].as_str().unwrap_or_default().to_owned();
            let namespace = attributes["namespace"].as_str().map(str::to_owned);
            let denied = self.denied.iter().any(|(verb, resource, within)| {
                *verb == of("verb") && *resource == of("resource") && (within.is_none() || *within == namespace)
            });
            let named = attributes["name"].as_str().map(str::to_owned);
            let exactly = self.denied_exactly.iter().any(|(verb, resource, within, name)| {
                *verb == of("verb") && *resource == of("resource") && *within == namespace && *name == named
            });
            return (StatusCode::CREATED, json!({ "status": { "allowed": !denied && !exactly } }));
        }
        if plural == "selfsubjectreviews" {
            return (StatusCode::CREATED, json!({ "status": { "userInfo": { "username": self.user } } }));
        }
        if let Some(refused) = self.unbound(namespace.as_deref(), plural) {
            return refused;
        }
        let writes = matches!(*method, Method::POST | Method::PUT | Method::PATCH);
        if let (true, "rolebindings", Some(within)) = (writes, plural, namespace.as_deref()) {
            if let Some((policy, _)) = self.confined.iter().find(|(_, refused)| refused == within) {
                let name = name.unwrap_or_default();
                let message = format!(
                    "rolebindings.rbac.authorization.k8s.io \"{name}\" is forbidden: ValidatingAdmissionPolicy '{policy}' with \
                     binding '{policy}' denied request: the agent binds its role only in namespaces it makes"
                );
                return status(StatusCode::FORBIDDEN, "Forbidden", &message);
            }
        }
        if let (true, "ingresses", Some(within)) = (writes, plural, namespace.as_deref()) {
            let foreign = !name.unwrap_or_default().starts_with("control-plane-");
            if let Some((policy, _)) = self.route_confined.iter().find(|(_, refused)| refused == within).filter(|_| foreign) {
                let message = format!(
                    "ingresses.networking.k8s.io \"{}\" is forbidden: ValidatingAdmissionPolicy '{policy}' with binding \
                     '{policy}' denied request: in the release namespace a route is named control-plane-…",
                    name.unwrap_or_default()
                );
                return status(StatusCode::FORBIDDEN, "Forbidden", &message);
            }
        }
        if let (true, "endpointslices", Some(within)) = (writes, plural, namespace.as_deref()) {
            let of = body["metadata"]["labels"]["kubernetes.io/service-name"].as_str();
            let found = self.slice_confined.iter().find(|(_, refused, service)| refused == within && of != Some(service.as_str()));
            if let Some((policy, ..)) = found {
                let message = format!(
                    "endpointslices.discovery.k8s.io \"{}\" is forbidden: ValidatingAdmissionPolicy '{policy}' with binding \
                     '{policy}' denied request: an EndpointSlice the agent writes is labelled kubernetes.io/service-name of the relay",
                    name.unwrap_or_default()
                );
                return status(StatusCode::FORBIDDEN, "Forbidden", &message);
            }
        }
        let dry_run = query.get("dryRun").map(String::as_str) == Some("All");
        if let Some(refused) = self.not_owned(method, plural, namespace.as_deref(), name, &body) {
            return refused;
        }
        let key = |name: &str| (api_version.clone(), plural.to_owned(), namespace.clone(), name.to_owned());
        match (method.clone(), name) {
            (Method::GET, Some(name)) => match self.objects.get(&key(name)) {
                Some(object) => (StatusCode::OK, object.clone()),
                None => status(StatusCode::NOT_FOUND, "NotFound", &format!("{plural} \"{name}\" not found")),
            },
            (Method::GET, None) => {
                let selector = query.get("labelSelector").cloned().unwrap_or_default();
                let all: Vec<Value> = self
                    .objects
                    .iter()
                    .filter(|(of, object)| {
                        of.0 == api_version
                            && of.1 == plural
                            && (namespace.is_none() || of.2 == namespace)
                            && selects(&selector, object)
                    })
                    .map(|(_, object)| object.clone())
                    .collect();
                let from: usize = query.get("continue").and_then(|from| from.parse().ok()).unwrap_or(0);
                let limit: usize = query.get("limit").and_then(|limit| limit.parse().ok()).unwrap_or(usize::MAX);
                self.lists.push(format!("{path} {query:?}"));
                let page = all.iter().skip(from).take(limit);
                let page: Vec<Value> = match metadata_only {
                    true => page.map(|object| json!({ "metadata": object["metadata"] })).collect(),
                    false => page.cloned().collect(),
                };
                let mut metadata = json!({ "resourceVersion": self.revision.to_string() });
                if from + page.len() < all.len() {
                    metadata["continue"] = json!((from + page.len()).to_string());
                }
                (StatusCode::OK, json!({ "items": page, "metadata": metadata }))
            }
            (Method::POST, None) => {
                let name = body["metadata"]["name"].as_str().unwrap_or_default().to_owned();
                self.writes.push(format!("POST {path}"));
                if self.objects.contains_key(&key(&name)) {
                    return status(
                        StatusCode::CONFLICT,
                        "AlreadyExists",
                        &format!("{plural} \"{name}\" already exists"),
                    );
                }
                if !self.namespace_exists(&namespace) {
                    return status(StatusCode::NOT_FOUND, "NotFound", "namespaces not found");
                }
                (StatusCode::CREATED, self.store(key(&name), body, true))
            }
            (Method::PUT, Some(name)) => {
                self.writes.push(format!("PUT {path}"));
                let Some(stored) = self.objects.get(&key(name)).cloned() else {
                    return status(StatusCode::NOT_FOUND, "NotFound", &format!("{plural} \"{name}\" not found"));
                };
                let given = body["metadata"]["resourceVersion"].as_str();
                if given.is_some_and(|given| Some(given) != stored["metadata"]["resourceVersion"].as_str()) {
                    return status(StatusCode::CONFLICT, "Conflict", "the object has been modified");
                }
                if stored["immutable"] == json!(true)
                    && (stored["data"] != body["data"] || body["immutable"] != json!(true))
                {
                    return status(
                        StatusCode::UNPROCESSABLE_ENTITY,
                        "Invalid",
                        "field is immutable when `immutable` is set",
                    );
                }
                let manager = query.get("fieldManager").cloned().unwrap_or_else(|| "kubectl-edit".to_owned());
                let mut object = body;
                object["metadata"]["managedFields"] = stored["metadata"]["managedFields"].clone();
                object["metadata"]["uid"] = stored["metadata"]["uid"].clone();
                let generation = stored["metadata"]["generation"].as_u64().unwrap_or(1);
                object["metadata"]["generation"] = json!(generation + 1);
                if manager != FIELD_MANAGER {
                    let revision = self.revision + 1;
                    if let Some(entries) = object["metadata"]["managedFields"].as_array_mut() {
                        for entry in entries.iter_mut().filter(|entry| entry["manager"] == FIELD_MANAGER) {
                            entry["fieldsV1"] = json!({ "f:taken": revision });
                        }
                    }
                }
                (StatusCode::OK, self.store(key(name), object, false))
            }
            (Method::PATCH, Some(name)) if dry_run => {
                let mut object = body;
                object["metadata"]["name"] = json!(name);
                (StatusCode::OK, object)
            }
            (Method::PATCH, Some(name)) => {
                self.writes.push(format!("PATCH {path}"));
                if media != "application/apply-patch+yaml"
                    || query.get("fieldManager").map(String::as_str) != Some(FIELD_MANAGER)
                {
                    return status(StatusCode::UNSUPPORTED_MEDIA_TYPE, "UnsupportedMediaType", "apply alone is kept");
                }
                // A Service is given its cluster address once, as the API server allocates it.
                let mut body = body;
                if plural == "services" && body["spec"]["clusterIP"].is_null() {
                    let kept = self.objects.get(&key(name)).map(|stored| stored["spec"]["clusterIP"].clone());
                    let allocated = json!(format!("10.96.0.{}", 10 + self.objects.len() % 200));
                    body["spec"]["clusterIP"] = kept.filter(|address| !address.is_null()).unwrap_or(allocated);
                }
                // A RoleBinding's role never changes.
                let stored_role = self.objects.get(&key(name)).map(|stored| stored["roleRef"].clone());
                if plural == "rolebindings" && stored_role.is_some_and(|role| !role.is_null() && role != body["roleRef"]) {
                    let message = format!(
                        "RoleBinding.rbac.authorization.k8s.io \"{name}\" is invalid: roleRef: Invalid value: {}: cannot change roleRef",
                        body["roleRef"]
                    );
                    return status(StatusCode::UNPROCESSABLE_ENTITY, "Invalid", &message);
                }
                let entry = json!([{ "manager": FIELD_MANAGER, "operation": "Apply", "fieldsV1": fingerprint(&body) }]);
                match self.objects.get(&key(name)).cloned() {
                    Some(stored)
                        if content(&stored) == content(&body) && stored["metadata"]["managedFields"] == entry =>
                    {
                        (StatusCode::OK, stored)
                    }
                    Some(stored) => {
                        let mut object = body;
                        object["metadata"]["managedFields"] = entry;
                        object["metadata"]["uid"] = stored["metadata"]["uid"].clone();
                        let generation = stored["metadata"]["generation"].as_u64().unwrap_or(1);
                        object["metadata"]["generation"] = json!(generation + 1);
                        if let Some(status) = stored.get("status") {
                            object["status"] = status.clone();
                        }
                        (StatusCode::OK, self.store(key(name), object, false))
                    }
                    None if !self.namespace_exists(&namespace) => {
                        status(StatusCode::NOT_FOUND, "NotFound", "namespaces not found")
                    }
                    None => {
                        let mut object = body;
                        object["metadata"]["managedFields"] = entry;
                        (StatusCode::CREATED, self.store(key(name), object, true))
                    }
                }
            }
            (Method::DELETE, Some(name)) if dry_run => match self.objects.get(&key(name)) {
                Some(stored) => (StatusCode::OK, stored.clone()),
                None => status(StatusCode::NOT_FOUND, "NotFound", &format!("{plural} \"{name}\" not found")),
            },
            (Method::DELETE, Some(name)) => {
                self.writes.push(format!("DELETE {path}"));
                let Some(stored) = self.objects.get(&key(name)) else {
                    return status(StatusCode::NOT_FOUND, "NotFound", &format!("{plural} \"{name}\" not found"));
                };
                let wanted = body["preconditions"]["resourceVersion"].as_str();
                if wanted.is_some_and(|wanted| Some(wanted) != stored["metadata"]["resourceVersion"].as_str()) {
                    return status(StatusCode::CONFLICT, "Conflict", "the precondition is not met");
                }
                let removed = self.remove(&key(name)).unwrap_or_default();
                (StatusCode::OK, removed)
            }
            _ => status(StatusCode::METHOD_NOT_ALLOWED, "MethodNotAllowed", "not kept"),
        }
    }
}

impl State {
    fn new() -> Self {
        Self {
            version: "v1.31.2".to_owned(),
            user: "system:serviceaccount:telo-agent:telo-agent".to_owned(),
            ..Self::default()
        }
    }

    /// What the policy's ownership rules refuse: a namespace written, or deleted, that does not carry the install
    /// they hold (a write also needs the stored one to), and a RoleBinding written in one that does not.
    fn not_owned(
        &self,
        method: &Method,
        plural: &str,
        namespace: Option<&str>,
        name: Option<&str>,
        body: &Value,
    ) -> Option<(StatusCode, Value)> {
        let (policy, install, rules) = self.owned.as_ref()?;
        let mine = |object: &Value| object["metadata"]["labels"][INSTALL_LABEL].as_str() == Some(install.as_str());
        let at = |namespace: &str| self.objects.get(&("v1".to_owned(), "namespaces".to_owned(), None, namespace.to_owned()));
        let writes = matches!(*method, Method::POST | Method::PUT | Method::PATCH);
        let (denied, what, about) = match (plural, namespace) {
            ("namespaces", None) => {
                let target = name.or_else(|| body["metadata"]["name"].as_str()).unwrap_or_default();
                let denied = match (method.clone(), at(target)) {
                    (Method::DELETE, stored) => rules.contains(&Ownership::Delete) && stored.is_some_and(|old| !mine(old)),
                    (Method::POST, _) | (_, None) if writes => rules.contains(&Ownership::Create) && !mine(body),
                    (_, Some(old)) if writes => rules.contains(&Ownership::Update) && (!mine(body) || !mine(old)),
                    _ => false,
                };
                (denied, format!("namespaces \"{target}\""), "a namespace the agent writes or deletes is this install's")
            }
            ("rolebindings", Some(within)) if writes => {
                let denied = rules.contains(&Ownership::Binding) && at(within).is_some_and(|stored| !mine(stored));
                (denied, format!("rolebindings.rbac.authorization.k8s.io \"{}\"", name.unwrap_or_default()), "the agent binds its role only in a namespace of this install")
            }
            _ => return None,
        };
        let message = format!(
            "{what} is forbidden: ValidatingAdmissionPolicy '{policy}' with binding '{policy}' denied request: {about} \
             (labelled {INSTALL_LABEL}: {install})"
        );
        denied.then(|| status(StatusCode::FORBIDDEN, "Forbidden", &message))
    }

    /// A refusal of what is asked in a namespace that holds no RoleBinding `agent` of the role enforced, where one
    /// is; the binding itself is the account's to write, as its cluster-wide role allows.
    fn unbound(&self, namespace: Option<&str>, plural: &str) -> Option<(StatusCode, Value)> {
        let (role, namespace) = (self.bindings_role.as_ref()?, namespace?);
        if plural == "rolebindings" || self.unbound_namespaces.iter().any(|exempt| exempt == namespace) {
            return None;
        }
        let key = ("rbac.authorization.k8s.io/v1".to_owned(), "rolebindings".to_owned(), Some(namespace.to_owned()), "agent".to_owned());
        let bound = self.objects.get(&key).is_some_and(|binding| binding["roleRef"]["name"] == role.as_str());
        let message = format!("User \"{}\" cannot get resource \"{plural}\" in the namespace \"{namespace}\"", self.user);
        (!bound).then(|| status(StatusCode::FORBIDDEN, "Forbidden", &message))
    }
}

impl FakeCluster {
    pub async fn start() -> Self {
        let state = Arc::new(Mutex::new(State::new()));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(Self::serving(listener, Arc::clone(&state)));
        Self { state, address }
    }

    /// The same, answering on a thread of its own: for a test whose own thread waits on what it answers.
    pub fn start_apart() -> Self {
        let state = Arc::new(Mutex::new(State::new()));
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        let shared = Arc::clone(&state);
        std::thread::spawn(move || {
            let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
            runtime.block_on(async move {
                let listener = tokio::net::TcpListener::from_std(listener).unwrap();
                Self::serving(listener, shared).await;
            });
        });
        Self { state, address }
    }

    async fn serving(listener: tokio::net::TcpListener, state: Arc<Mutex<State>>) {
        let handler = move |request: Request<IncomingBody>, _: Peer| {
            let state = Arc::clone(&state);
            async move { respond(&state, request).await }
        };
        let options = ServerOptions { body_bytes: 64 * 1024 * 1024, ..ServerOptions::default() };
        serve(Listener::Tcp(listener), options, handler, std::future::pending()).await;
    }

    pub fn endpoint(&self) -> Endpoint {
        Endpoint { base: self.address.clone(), token: Token::Fixed("test".to_owned()), tls: None }
    }

    pub fn cluster(&self) -> Rc<Cluster> {
        Rc::new(Cluster::new(self.endpoint()))
    }

    /// Asked with a token of its own, which [`Self::cut_off`] can tell apart.
    pub fn endpoint_as(&self, token: &str) -> Endpoint {
        Endpoint { base: self.address.clone(), token: Token::Fixed(token.to_owned()), tls: None }
    }

    /// What is asked with `token` from now on is never answered, as across a partition.
    pub fn cut_off(&self, token: &str) {
        self.state.lock().unwrap().cut.push(token.to_owned());
    }

    pub fn writes(&self) -> Vec<String> {
        self.state.lock().unwrap().writes.clone()
    }

    /// `<METHOD> <path>` of every request answered or not.
    pub fn requests(&self) -> Vec<String> {
        self.state.lock().unwrap().requests.clone()
    }

    /// How many pages of lists were read.
    pub fn pages_read(&self) -> usize {
        self.state.lock().unwrap().lists.len()
    }

    pub fn clear_writes(&self) {
        self.state.lock().unwrap().writes.clear();
    }

    fn key(resource: &Resource, namespace: Option<&str>, name: &str) -> Key {
        (resource.api_version.clone(), resource.plural.clone(), namespace.map(str::to_owned), name.to_owned())
    }

    pub fn object(&self, resource: &Resource, namespace: Option<&str>, name: &str) -> Option<Value> {
        self.state.lock().unwrap().objects.get(&Self::key(resource, namespace, name)).cloned()
    }

    /// The names of a collection's objects.
    pub fn names(&self, resource: &Resource, namespace: Option<&str>) -> Vec<String> {
        let state = self.state.lock().unwrap();
        let of = state
            .objects
            .keys()
            .filter(|key| key.0 == resource.api_version && key.1 == resource.plural && key.2.as_deref() == namespace);
        of.map(|key| key.3.clone()).collect()
    }

    /// Puts an object there as somebody else would.
    pub fn put(&self, resource: &Resource, namespace: Option<&str>, object: Value) {
        let name = object["metadata"]["name"].as_str().unwrap().to_owned();
        let mut state = self.state.lock().unwrap();
        let created = !state.objects.contains_key(&Self::key(resource, namespace, &name));
        state.store(Self::key(resource, namespace, &name), object, created);
    }

    /// Changes an object as another writer does, taking over what it changes.
    pub fn edit(&self, resource: &Resource, namespace: Option<&str>, name: &str, change: impl FnOnce(&mut Value)) {
        let mut state = self.state.lock().unwrap();
        let key = Self::key(resource, namespace, name);
        let mut object = state.objects.get(&key).cloned().unwrap();
        change(&mut object);
        let revision = state.revision + 1;
        if let Some(entries) = object["metadata"]["managedFields"].as_array_mut() {
            for entry in entries.iter_mut().filter(|entry| entry["manager"] == FIELD_MANAGER) {
                entry["fieldsV1"] = json!({ "f:taken": revision });
            }
        }
        state.store(key, object, false);
    }

    /// Writes an object's status as its controller does, which takes no field of a manager's.
    pub fn set_status(&self, resource: &Resource, namespace: Option<&str>, name: &str, status: Value) {
        let mut state = self.state.lock().unwrap();
        let key = Self::key(resource, namespace, name);
        let Some(mut object) = state.objects.get(&key).cloned() else { return };
        if object["status"] == status {
            return;
        }
        object["status"] = status;
        state.store(key, object, false);
    }

    pub fn remove(&self, resource: &Resource, namespace: Option<&str>, name: &str) {
        self.state.lock().unwrap().remove(&Self::key(resource, namespace, name));
    }

    pub fn set_version(&self, version: &str) {
        self.state.lock().unwrap().version = version.to_owned();
    }

    /// An API group the server serves, at these versions, the first preferred.
    pub fn serve_group(&self, group: &str, versions: &[&str]) {
        let versions: Vec<Value> = versions
            .iter()
            .map(|version| json!({ "groupVersion": format!("{group}/{version}"), "version": version }))
            .collect();
        let preferred = versions[0].clone();
        self.state
            .lock()
            .unwrap()
            .groups
            .push(json!({ "name": group, "versions": versions, "preferredVersion": preferred }));
    }

    pub fn deny(&self, verb: &str, resource: &str, namespace: Option<&str>) {
        self.state.lock().unwrap().denied.push((verb.to_owned(), resource.to_owned(), namespace.map(str::to_owned)));
    }

    /// An access review of exactly this answers no: `None` is a review that names no namespace (all of them) or no
    /// object, and nothing else.
    pub fn deny_exactly(&self, verb: &str, resource: &str, namespace: Option<&str>, name: Option<&str>) {
        let denied = (verb.to_owned(), resource.to_owned(), namespace.map(str::to_owned), name.map(str::to_owned));
        self.state.lock().unwrap().denied_exactly.push(denied);
    }

    /// Who the account is, as `system:serviceaccount:<namespace>:<name>` says a ServiceAccount.
    pub fn set_user(&self, user: &str) {
        self.state.lock().unwrap().user = user.to_owned();
    }

    /// From now on nothing in a namespace but those of `unless` is answered but 403 while it holds no RoleBinding
    /// `agent` naming `role`.
    pub fn enforce_bindings(&self, role: &str, unless: &[&str]) {
        let mut state = self.state.lock().unwrap();
        state.bindings_role = Some(role.to_owned());
        state.unbound_namespaces = unless.iter().map(|namespace| (*namespace).to_owned()).collect();
    }

    /// The next `requests` are answered 429, `Retry-After: 1`.
    pub fn throttle(&self, requests: usize) {
        self.state.lock().unwrap().throttled = requests;
    }

    /// A RoleBinding written in `namespace`, a dry run too, is refused by the admission policy `policy`.
    pub fn confine(&self, policy: &str, namespace: &str) {
        self.state.lock().unwrap().confined.push((policy.to_owned(), namespace.to_owned()));
    }

    /// The admission policy `policy` holds these ownership rules for `install`: a namespace is written only with its
    /// label `deploy.telo.run/install` (and, to update one, carrying it already), deleted only carrying it, and
    /// bound in only carrying it.
    pub fn enforce_install(&self, policy: &str, install: &str, rules: &[Ownership]) {
        self.state.lock().unwrap().owned = Some((policy.to_owned(), install.to_owned(), rules.to_vec()));
    }

    /// An Ingress written in `namespace` whose name does not begin `control-plane-`, a dry run too, is refused by the
    /// admission policy `policy`.
    pub fn confine_routes(&self, policy: &str, namespace: &str) {
        self.state.lock().unwrap().route_confined.push((policy.to_owned(), namespace.to_owned()));
    }

    /// An EndpointSlice written in `namespace`, a dry run too, that is not labelled for Service `service` is refused
    /// by the admission policy `policy`.
    pub fn confine_slices(&self, policy: &str, namespace: &str, service: &str) {
        self.state.lock().unwrap().slice_confined.push((policy.to_owned(), namespace.to_owned(), service.to_owned()));
    }

    /// A line a pod's container wrote at `time` (RFC 3339), as its log has it.
    pub fn log(&self, namespace: &str, pod: &str, time: &str, text: &str) {
        let mut state = self.state.lock().unwrap();
        let key = (namespace.to_owned(), pod.to_owned());
        let line = format!("{time} {text}\n");
        state.logs.entry(key.clone()).or_default().push(line.clone());
        state.log_followers.retain(|(of, sender)| *of != key || sender.send(line.clone().into_bytes()).is_ok());
    }
}

/// `GET …/pods/<name>/log`: what a test wrote, from `sinceTime`, its last `tailLines`, and with `follow` what it
/// writes after.
fn pod_log(state: &Arc<Mutex<State>>, path: &str, query: &BTreeMap<String, String>) -> Response<Body> {
    let parts: Vec<&str> = path.split('/').collect();
    let (namespace, pod) = match parts.as_slice() {
        ["", "api", "v1", "namespaces", namespace, "pods", pod, "log"] => ((*namespace).to_owned(), (*pod).to_owned()),
        _ => return Response::builder().status(StatusCode::NOT_FOUND).body(Body::empty()).unwrap(),
    };
    let key = (namespace.clone(), pod.clone());
    let mut state = state.lock().unwrap();
    let there = state.objects.contains_key(&("v1".to_owned(), "pods".to_owned(), Some(namespace), pod));
    if !there {
        return Response::builder().status(StatusCode::NOT_FOUND).body(Body::empty()).unwrap();
    }
    let since = query.get("sinceTime").cloned().unwrap_or_default();
    let mut lines: Vec<String> = state.logs.get(&key).cloned().unwrap_or_default();
    lines.retain(|line| line.split(' ').next().unwrap_or_default() >= since.as_str());
    if let Some(tail) = query.get("tailLines").and_then(|tail| tail.parse::<usize>().ok()) {
        lines = lines.split_off(lines.len().saturating_sub(tail));
    }
    if query.get("follow").map(String::as_str) != Some("true") {
        return Response::builder().status(StatusCode::OK).body(Body::from(lines.concat())).unwrap();
    }
    let (sender, mut written) = mpsc::unbounded_channel();
    drop(sender.send(lines.concat().into_bytes()));
    state.log_followers.push((key, sender));
    let (mut body, streamed) = Body::channel(None);
    tokio::spawn(async move {
        while let Some(bytes) = written.recv().await {
            if !body.send(bytes).await {
                break;
            }
        }
    });
    Response::builder().status(StatusCode::OK).body(streamed).unwrap()
}

async fn respond(state: &Arc<Mutex<State>>, request: Request<IncomingBody>) -> Response<Body> {
    let (head, body) = request.into_parts();
    let body = body.read_to_end(64 * 1024 * 1024).await.unwrap_or_default();
    let path = head.uri.path().to_owned();
    let query: BTreeMap<String, String> =
        url::form_urlencoded::parse(head.uri.query().unwrap_or_default().as_bytes()).into_owned().collect();
    let header =
        |name| head.headers.get(name).and_then(|value: &telorun_http_transport::http::HeaderValue| value.to_str().ok());
    let bearer = header(AUTHORIZATION).and_then(|value| value.strip_prefix("Bearer ")).unwrap_or_default().to_owned();
    if state.lock().unwrap().cut.contains(&bearer) {
        return std::future::pending().await;
    }
    state.lock().unwrap().requests.push(format!("{} {path}", head.method));
    {
        let mut state = state.lock().unwrap();
        if state.throttled > 0 {
            state.throttled -= 1;
            let (code, answer) = status(StatusCode::TOO_MANY_REQUESTS, "TooManyRequests", "too many requests, please try again later");
            return Response::builder()
                .status(code)
                .header("Retry-After", "1")
                .body(Body::from(answer.to_string()))
                .unwrap();
        }
    }
    let media = header(CONTENT_TYPE).unwrap_or_default().to_owned();
    let metadata_only = header(ACCEPT).is_some_and(|accept| accept.contains("as=PartialObjectMetadataList"));
    if head.method == Method::GET && query.get("watch").map(String::as_str) == Some("1") {
        let parts: Vec<&str> = path.split('/').collect();
        let namespaced = parts.iter().position(|part| *part == "namespaces").and_then(|at| Some((parts.get(at + 1)?, parts.get(at + 2)?)));
        if let Some((namespace, plural)) = namespaced {
            if let Some((code, answer)) = state.lock().unwrap().unbound(Some(namespace), plural) {
                return Response::builder().status(code).body(Body::from(answer.to_string())).unwrap();
            }
        }
        return watch(state, &path, &query);
    }
    if head.method == Method::GET && path.ends_with("/log") {
        return pod_log(state, &path, &query);
    }
    let (code, answer) = state.lock().unwrap().answer(&head.method, &path, &query, &body, &media, metadata_only);
    Response::builder()
        .status(code)
        .header(CONTENT_TYPE, "application/json")
        .body(Body::from(answer.to_string()))
        .unwrap()
}

fn watch(state: &Arc<Mutex<State>>, path: &str, query: &BTreeMap<String, String>) -> Response<Body> {
    let (api_version, rest) = match path.strip_prefix("/api/") {
        Some(rest) => rest.split_once('/').map(|(version, rest)| (version.to_owned(), rest.to_owned())),
        None => path.strip_prefix("/apis/").and_then(|rest| {
            let mut parts = rest.splitn(3, '/');
            let (group, version, rest) = (parts.next()?, parts.next()?, parts.next()?);
            Some((format!("{group}/{version}"), rest.to_owned()))
        }),
    }
    .unwrap_or_default();
    let (namespace, plural) = match rest.split('/').collect::<Vec<_>>().as_slice() {
        ["namespaces", namespace, plural] => (Some((*namespace).to_owned()), (*plural).to_owned()),
        _ => (None, rest.clone()),
    };
    let selector = query.get("labelSelector").cloned().unwrap_or_default();
    let from: u64 = query.get("resourceVersion").and_then(|from| from.parse().ok()).unwrap_or(0);
    let (sender, mut events) = mpsc::unbounded_channel();
    {
        let mut state = state.lock().unwrap();
        for (revision, key, kind, object) in &state.log {
            let elsewhere = namespace.is_some() && namespace != key.2;
            if *revision > from && key.0 == api_version && key.1 == plural && !elsewhere && selects(&selector, object) {
                drop(sender.send(format!("{}\n", json!({ "type": kind, "object": object })).into_bytes()));
            }
        }
        state.watchers.push(Watcher { api_version, plural, namespace, selector, sender });
    }
    let (mut body, streamed) = Body::channel(None);
    tokio::spawn(async move {
        while let Some(line) = events.recv().await {
            if !body.send(line).await {
                break;
            }
        }
    });
    Response::builder().status(StatusCode::OK).header(CONTENT_TYPE, "application/json").body(streamed).unwrap()
}
