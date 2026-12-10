//! The kubernetes driver against `FakeCluster`, with a kubelet of the test's own that makes each Deployment's
//! pods ready, claims each Ingress and plays the network check's pods, a closure store and a relay on loopback,
//! and a control plane of the test's own. No Node twin.

use std::cell::RefCell;
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;
use std::rc::Rc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};
use telo_agent_protocol::{
    CapabilityStatus, CertificatePolicy, ClosurePlatform, ClosureReference, DeployedApplication, Deployment, DeploymentProgress,
    Desired, DesiredEnvironment, DesiredForward, DesiredVolume, EdgeEndpoint, EnvironmentHealth, EnvironmentNames,
    HostAddress, HostValues, ImageArtifact, InstanceState, KeyCurve, KeyType, Listing, OciVersion, PortProtocol,
    PresentEnvironment, PresentForward, PresentVolume, PreparedVersion, Protocol, Resources, Route, RouteAddress,
    RouteUse, RoutingState, Runtime, RuntimeArtifact, SealingKey, SealingKeyPair, TargetSettings, Timeouts, Trigger,
    VolumeAccess, VolumeMount, VolumeState, content_digest, CopyRole, VolumeCopy,
};
use telorun_http_transport::http::{Method, StatusCode};
use telorun_http_transport::{
    serve as serve_http, Body, EgressPolicy, HttpClient, IncomingBody, Listener, Peer, Request, Response,
    ServerOptions,
};
use tokio::net::TcpListener;
use tokio::task::LocalSet;
use tokio::time::sleep;

use super::api::{Cluster, Resource};
use super::closure_store::tests::{closure, started};
use super::driver::{Kubernetes, Parts};
use super::fake_cluster::{FakeCluster, Ownership};
use super::lease::{Lost, Timing};
use super::preparation::tests::{kubelet as preparation_kubelet, item, preparing, Scenario, AGENT_IMAGE};
use super::settings::Settings;
use super::state::{self, ClusterState};
use super::{INSTALL_LABEL, MACHINE_LABEL};
use crate::agent_state::{AgentState, StateStore};
use crate::control_plane::ControlPlane;
use crate::driver::{Context, Driver, EnvironmentView, Output, OutputRequest, Session};
use crate::holdings::Holdings;
use crate::identity::Identity;
use crate::ledger::{contract_id, Kind, Ledger};
use crate::state_lock::StateLock;
use crate::teardown::{carry_out, Begun};

const OWN: &str = "telo-agent";
const STATE: &str = "telo-state";
const INSTALL: &str = "acme";
const ENVIRONMENT: &str = "env_aaaaaaaaaa";
const LABEL: &str = "shop-x7";
const APPLICATIONS: &str = "telo-app-shop-x7";
const RELAY: &str = "telo-agent-relay";
const NEXT_IMAGE: &str = "registry.example.com/telo-agent@sha256:2";
const AUTHORIZATION: &str = "Basic YWd0XzE6cw==";
const ROLE: &str = "telo-agent-namespace";
const EDGE: &str = "telo-edge";

#[derive(Default)]
struct Plane {
    /// The archive of each closure, by key.
    closures: Vec<(String, Vec<u8>)>,
    /// `(fencing token, digest)` of each closure stored.
    stored: Vec<(Option<String>, String)>,
    /// Each volume copy's chunks, by copy and number.
    chunks: BTreeMap<(String, u64), Vec<u8>>,
    /// Each chunk read, in order.
    reads: Vec<(String, u64)>,
    /// A chunk whose first read is held a while, then answered as not stored yet.
    held: Option<(String, u64)>,
}

/// Answers closures and stores them, as the agent's control plane.
async fn control_plane(plane: Arc<Mutex<Plane>>) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = format!("http://{}", listener.local_addr().unwrap());
    let handler = move |request: Request<IncomingBody>, _: Peer| {
        let plane = Arc::clone(&plane);
        async move {
            let (head, body) = request.into_parts();
            let header = |name: &str| head.headers.get(name).and_then(|value| value.to_str().ok()).map(str::to_owned);
            let answer = |status: u16, body: Vec<u8>| {
                let mut response = Response::new(Body::from(body));
                *response.status_mut() = StatusCode::from_u16(status).unwrap();
                response
            };
            if header("authorization").as_deref() != Some(AUTHORIZATION) {
                return answer(401, Vec::new());
            }
            let path = head.uri.path().to_owned();
            let key = path.rsplit('/').next().unwrap_or_default().replace("%3A", ":");
            if head.method == Method::GET && path.starts_with("/agent/v1/closures/") {
                let found = plane.lock().unwrap().closures.iter().find(|(of, _)| *of == key).map(|(_, bytes)| bytes.clone());
                return match found {
                    Some(bytes) => answer(200, bytes),
                    None => answer(404, Vec::new()),
                };
            }
            if let Some(rest) = path.strip_prefix("/agent/v1/volume-copies/") {
                let parts: Vec<&str> = rest.split('/').collect();
                let (copy, n) = (parts[0].to_owned(), parts[2].parse::<u64>().unwrap());
                let highest = |plane: &Plane| plane.chunks.keys().filter(|(of, _)| *of == copy).map(|(_, n)| *n).max().unwrap_or(0);
                if head.method == Method::PUT {
                    let bytes = body.read_to_end(u64::MAX).await.unwrap().to_vec();
                    let mut plane = plane.lock().unwrap();
                    let current = highest(&plane);
                    if n != current + 1 {
                        let problem = json!({ "code": "version_mismatch", "status": 412, "currentVersion": current });
                        let mut response = answer(412, problem.to_string().into_bytes());
                        response.headers_mut().insert("content-type", "application/problem+json".parse().unwrap());
                        return response;
                    }
                    plane.chunks.insert((copy, n), bytes);
                    return answer(201, Vec::new());
                }
                let held = {
                    let mut plane = plane.lock().unwrap();
                    plane.reads.push((copy.clone(), n));
                    plane.held.take_if(|held| *held == (copy.clone(), n)).is_some()
                };
                if held {
                    sleep(Duration::from_secs(3)).await;
                    return answer(204, Vec::new());
                }
                let found = plane.lock().unwrap().chunks.get(&(copy, n)).cloned();
                return match found {
                    Some(bytes) => {
                        let digest = aws_lc_rs::digest::digest(&aws_lc_rs::digest::SHA256, &bytes);
                        let mut sha = [0u8; 32];
                        sha.copy_from_slice(digest.as_ref());
                        let mut response = answer(200, bytes);
                        response.headers_mut().insert("content-digest", content_digest(&sha).parse().unwrap());
                        response
                    }
                    None => answer(204, Vec::new()),
                };
            }
            if head.method == Method::PUT && path.starts_with("/agent/v1/closures/") {
                drop(body.read_to_end(u64::MAX).await.unwrap());
                let digest = header("telo-closure-digest").unwrap_or_default();
                plane.lock().unwrap().stored.push((header("telo-fencing-token"), digest.clone()));
                return answer(200, json!({ "key": key, "digest": digest, "stored": true }).to_string().into_bytes());
            }
            answer(404, Vec::new())
        }
    };
    tokio::spawn(serve_http(Listener::Tcp(listener), ServerOptions::default(), handler, std::future::pending()));
    address
}

/// The cluster's part: the network check's pods end as an enforcing network (or one that is not) has them end,
/// each Deployment's pods of its template are made and ready and the others go, and each Ingress is claimed.
async fn kubelet(fake: Rc<FakeCluster>, enforced: Arc<AtomicBool>) {
    let pods = Resource::pods();
    loop {
        let ready = json!({ "phase": "Running", "conditions": [{ "type": "Ready", "status": "True" }] });
        let denied = if enforced.load(Ordering::SeqCst) { "Failed" } else { "Succeeded" };
        for (namespace, name, status) in [
            ("telo-check-a", "listener", ready),
            ("telo-check-b", "connect", json!({ "phase": denied })),
            ("telo-check-c", "connect", json!({ "phase": "Succeeded" })),
        ] {
            fake.set_status(&pods, Some(namespace), name, status);
        }
        let namespaces = fake.names(&Resource::namespaces(), None);
        for namespace in namespaces.iter().filter(|name| name.starts_with("telo-app-")) {
            if let Some(deployment) = fake.object(&Resource::deployments(), Some(namespace), "app") {
                run_workload(&fake, namespace, &Resource::deployments(), &deployment);
            }
            if let Some(set) = fake.object(&Resource::stateful_sets(), Some(namespace), "app") {
                run_workload(&fake, namespace, &Resource::stateful_sets(), &set);
            }
            for name in fake.names(&Resource::persistent_volume_claims(), Some(namespace)) {
                let claim = fake.object(&Resource::persistent_volume_claims(), Some(namespace), &name).unwrap();
                let size = claim["spec"]["resources"]["requests"]["storage"].clone();
                let bound = json!({ "phase": "Bound", "capacity": { "storage": size } });
                fake.set_status(&Resource::persistent_volume_claims(), Some(namespace), &name, bound);
            }
            for name in fake.names(&Resource::ingresses(), Some(namespace)) {
                let claimed = json!({ "loadBalancer": { "ingress": [{ "ip": "192.0.2.1" }] } });
                fake.set_status(&Resource::ingresses(), Some(namespace), &name, claimed);
            }
        }
        sleep(Duration::from_millis(20)).await;
    }
}

fn run_workload(fake: &FakeCluster, namespace: &str, resource: &Resource, deployment: &Value) {
    let template = &deployment["spec"]["template"];
    let digest = aws_lc_rs::digest::digest(&aws_lc_rs::digest::SHA256, template.to_string().as_bytes());
    let hash: String = digest.as_ref()[..5].iter().map(|byte| format!("{byte:02x}")).collect();
    let replicas = deployment["spec"]["replicas"].as_u64().unwrap_or(0);
    let wanted: Vec<String> = (0..replicas).map(|at| format!("app-{hash}-{at}")).collect();
    for name in fake.names(&Resource::pods(), Some(namespace)) {
        let of_workload = fake.object(&Resource::pods(), Some(namespace), &name)
            .is_some_and(|pod| pod["metadata"]["labels"]["deploy.telo.run/workload"] == "app");
        if of_workload && !wanted.contains(&name) {
            fake.remove(&Resource::pods(), Some(namespace), &name);
        }
    }
    for name in &wanted {
        if fake.object(&Resource::pods(), Some(namespace), name).is_some() {
            continue;
        }
        let pod = json!({
            "metadata": { "name": name, "labels": template["metadata"]["labels"], "annotations": template["metadata"]["annotations"] },
            "spec": template["spec"],
            "status": {
                "phase": "Running",
                "conditions": [{ "type": "Ready", "status": "True", "lastTransitionTime": "2026-12-07T10:00:12Z" }],
                "containerStatuses": [{ "name": "app", "restartCount": 0, "started": true, "state": { "running": { "startedAt": "2026-12-07T10:00:00Z" } } }],
            },
        });
        fake.put(&Resource::pods(), Some(namespace), pod);
    }
    let generation = deployment["metadata"]["generation"].clone();
    let status = json!({
        "observedGeneration": generation, "replicas": replicas, "updatedReplicas": replicas,
        "readyReplicas": replicas, "availableReplicas": replicas, "currentRevision": hash, "updateRevision": hash,
    });
    fake.set_status(resource, Some(namespace), "app", status);
}

/// A closure of `app/telo.yaml`, which `version` tells apart from another.
fn closure_of(version: &str) -> (Vec<u8>, ClosureReference) {
    let contract = json!({ "format": 1, "entry": "app/telo.yaml", "application": { "name": "Shop", "version": version }, "inputs": {}, "needs": {} });
    let (bytes, digest) = closure(&[("closure.json", &contract.to_string()), ("app/telo.yaml", "kind: Telo.Application\n")]);
    let reference = ClosureReference { key: digest.clone(), digest, bytes: bytes.len() as u64, missing: false };
    (bytes, reference)
}

fn deployment(id: &str, closure: &ClosureReference) -> Deployment {
    Deployment {
        id: id.into(),
        trigger: Trigger::Deploy,
        application: DeployedApplication { name: "Shop".into(), version: None },
        closure: closure.clone(),
        version: PreparedVersion::Oci(OciVersion {
            r#ref: "oci://registry.example.com/acme/shop".into(),
            digest: format!("sha256:{}", "b".repeat(64)),
            pin: format!("sha256-{}", "c".repeat(64)),
        }),
        provenance: None,
        origin: None,
        platform: ClosurePlatform { os: "linux".into(), arch: "amd64".into(), libc: Some("gnu".into()), abi: "node-24".into() },
        runtime: Runtime {
            telo: "0.150.0".into(),
            kernel: "node".into(),
            artifacts: vec![RuntimeArtifact::Image(ImageArtifact {
                reference: "ghcr.io/telorun/releases/telo:0.150.0".into(),
                digest: format!("sha256:{}", "d".repeat(64)),
            })],
        },
        entry: "app/telo.yaml".into(),
        ports: vec![telo_agent_protocol::ApplicationPort { name: "http".into(), port: 8080, protocol: PortProtocol::Tcp }],
        main_port: Some("http".into()),
        environment: Vec::new(),
        inputs: None,
        host_values: HostValues { public_url_template: None, public_url_secondary_template: None },
        mounts: Vec::new(),
        resources: Resources { cpu_millicores: 500, memory_mib: 512 },
        timeouts: Timeouts { start_seconds: 60, drain_seconds: 5, stop_seconds: 10 },
    }
}

pub(super) fn desired(generation: u64, deployment: Option<Deployment>, others: bool) -> Desired {
    let environment = PresentEnvironment {
        environment_id: ENVIRONMENT.into(),
        generation,
        names: EnvironmentNames { project: "acme".into(), stage: "production".into(), app: "shop".into(), label: LABEL.into() },
        deployment,
        retained: Vec::new(),
        replicas: 2,
        suspended: false,
        routes: vec![Route {
            need: "web".into(),
            port: "http".into(),
            at: RouteAddress::Host(HostAddress { host: "shop.example.com".into() }),
            r#use: RouteUse::Address,
            certificate: CertificatePolicy::Acme,
            forwarded_from: Vec::new(),
            certificate_attempt: 0,
        }],
        hold_seconds: 30,
    };
    let forward = DesiredForward::Present(PresentForward {
        environment_id: "env_bbbbbbbbbb".into(),
        generation: 1,
        edge: EdgeEndpoint { url: "https://192.0.2.9".into(), ca: None },
        routes: Vec::new(),
    });
    Desired {
        protocol: Protocol::TeloAgent,
        generation,
        cursor: generation.to_string(),
        more: false,
        listing: Some(Listing { complete: true }),
        removed: Vec::new(),
        features: Vec::new(),
        control_plane_ca: None,
        control_plane_sealing_key: SealingKey { kty: KeyType::Okp, crv: KeyCurve::X25519, x: "A".repeat(43) },
        release: None,
        settings: TargetSettings { generation: 1, values: serde_json::Map::new(), grants: Vec::new() },
        teardown: None,
        deployments: vec![DesiredEnvironment::Present(environment)],
        volumes: Vec::new(),
        preparations: Vec::new(),
        log_tails: Vec::new(),
        checks: Vec::new(),
        forwards: if others { vec![forward] } else { Vec::new() },
        session_base_domain: None,
        sessions: None,
        shares: None,
        edge_intermediate: None,
        edge_host: None,
        control_plane_hosts: None,
    }
}

/// A cluster with an agent that holds its Lease, and what the driver is opened with.
pub(super) struct World {
    pub(super) fake: Rc<FakeCluster>,
    state: AgentState,
    pub(super) lock: Option<StateLock>,
    ledger: Rc<dyn Ledger>,
    machine: String,
    plane: Arc<Mutex<Plane>>,
    address: String,
    keys: Rc<SealingKeyPair>,
    enforced: Arc<AtomicBool>,
    /// The closure store, on loopback, which every agent of the cluster reads at the same address.
    store: Rc<super::closure_store::ClosureStore>,
    _directory: tempfile::TempDir,
    program: tempfile::NamedTempFile,
    /// The relay's port, the same for every agent of the world, as the chart's Service names one.
    relay_port: std::cell::Cell<u16>,
    /// Every edge asked who the agent is to it, by its URL.
    asked: Rc<RefCell<Vec<String>>>,
    /// Whether the routing layer claims the routes of `telo-edge`.
    claim_edge: Rc<std::cell::Cell<bool>>,
}

pub(super) async fn world(enforced: bool) -> World {
    let fake = Rc::new(FakeCluster::start_apart());
    // The agent holds rights inside a namespace only where it bound its role; its own namespace's are the chart's.
    fake.enforce_bindings(ROLE, &[OWN]);
    fake.enforce_install("telo-agent-confinement", INSTALL, &Ownership::ALL);
    fake.put(&Resource::namespaces(), None, json!({ "metadata": { "name": OWN } }));
    let node = json!({
        "metadata": { "name": "node-1", "labels": { "kubernetes.io/os": "linux", "kubernetes.io/arch": "amd64" } },
        "status": { "allocatable": { "cpu": "8", "memory": "16Gi" } },
    });
    fake.put(&Resource::nodes(), None, node);
    let endpoint = fake.endpoint_as("agent");
    let (base, token) = (endpoint.base.clone(), endpoint.token.clone());
    let lost: Lost = Arc::new(|why: &str| panic!("the Lease was lost: {why}"));
    let cluster_state = ClusterState::new(
        Rc::new(Cluster::new(endpoint)),
        &Settings { install: INSTALL.into(), ..Settings::default() },
        Box::new(move || Ok(super::api::Endpoint { base: base.clone(), token: token.clone(), tls: None })),
        "agent_1".into(),
        Timing::default(),
        lost,
    )
    .bound_to(Ok(ROLE.to_owned()));
    let state = AgentState::in_store(Path::new("/nonexistent"), state::opened(Rc::new(cluster_state)));
    let lock = state.lock().await.unwrap();
    let identity = Identity::load_or_create(&state).await.unwrap();
    // The store the agent's own state is kept in, as the driver opens it.
    let held = state::held(STATE).expect("the state whose Lease is held");
    let ledger = held.ledger().await.unwrap();
    let plane = Arc::new(Mutex::new(Plane::default()));
    let address = control_plane(Arc::clone(&plane)).await;
    let directory = tempfile::tempdir().unwrap();
    let store = Rc::new(started(directory.path()).await);
    World {
        fake,
        state,
        lock: Some(lock),
        ledger,
        machine: identity.machine,
        plane,
        address,
        keys: Rc::new(SealingKeyPair::generate().unwrap()),
        enforced: Arc::new(AtomicBool::new(enforced)),
        store,
        _directory: directory,
        program: tempfile::NamedTempFile::new().unwrap(),
        relay_port: std::cell::Cell::new(0),
        asked: Rc::default(),
        claim_edge: Rc::new(std::cell::Cell::new(true)),
    }
}

/// Where the agent's requests come from, as every edge the tests' agents ask says.
const PEER_ADDRESS: &str = "203.0.113.5";

/// The routing layer's part in `telo-edge`: each route claimed while `claim` says so, and the proxy rolled out.
async fn edge_kubelet(fake: Rc<FakeCluster>, claim: Rc<std::cell::Cell<bool>>) {
    loop {
        if claim.get() {
            for name in fake.names(&Resource::ingresses(), Some(EDGE)) {
                let claimed = json!({ "loadBalancer": { "ingress": [{ "ip": "192.0.2.1" }] } });
                fake.set_status(&Resource::ingresses(), Some(EDGE), &name, claimed);
            }
        }
        if let Some(proxy) = fake.object(&Resource::deployments(), Some(EDGE), "proxy") {
            let generation = proxy["metadata"]["generation"].clone();
            let status = json!({ "observedGeneration": generation, "replicas": 1, "updatedReplicas": 1, "readyReplicas": 1, "availableReplicas": 1 });
            fake.set_status(&Resource::deployments(), Some(EDGE), "proxy", status);
        }
        sleep(Duration::from_millis(20)).await;
    }
}

/// What a driver of the agent image `image` is opened with.
async fn parts(world: &World, image: &str) -> Parts {
    parts_of(world, image, "{ http01Issuer: letsencrypt-http }").await
}

/// What a driver of the agent image `image` is opened with, its `certificates` setting `certificates`.
pub(super) async fn parts_of(world: &World, image: &str, certificates: &str) -> Parts {
    let relay = TcpListener::bind(("127.0.0.1", world.relay_port.get())).await.unwrap();
    let port = relay.local_addr().unwrap().port();
    world.relay_port.set(port);
    let service = json!({
        "metadata": { "name": RELAY },
        "spec": { "clusterIP": "127.0.0.1", "ports": [{ "port": port, "targetPort": port }] },
    });
    world.fake.put(&Resource::services(), Some(OWN), service);
    let text = format!(
        "kubernetes: {{ install: {INSTALL}, relayService: {RELAY}, namespaceRole: {ROLE}, routing: {{ ingressClassName: nginx }}, \
         certificates: {certificates}, instances: {{ architecture: amd64 }} }}"
    );
    let config = Rc::new(crate::config::Config::load(Some(&text)).unwrap());
    let settings = Settings { own_image: Some(image.to_owned()), ..Settings::of(&config).unwrap() };
    let cluster = world.fake.cluster();
    let mut parts = Parts::read(cluster, settings, &world.machine, OWN, Rc::clone(&world.ledger), config).await.unwrap();
    parts.key = super::closure_store::tests::KEY.to_vec();
    parts.store = Rc::clone(&world.store);
    parts.relay_listener = Some(relay);
    let asked = Rc::clone(&world.asked);
    parts.ask_edge = Rc::new(move |edge: EdgeEndpoint| {
        asked.borrow_mut().push(edge.url);
        Box::pin(std::future::ready(Ok(vec![PEER_ADDRESS.to_owned()])))
    });
    parts
}

/// A started driver of the agent image `image`, and its context.
pub(super) async fn agent(world: &World, image: &str) -> (Rc<Kubernetes>, Context) {
    agent_of(world, parts(world, image).await).await
}

/// A started driver opened with `parts`, and its context.
pub(super) async fn agent_of(world: &World, parts: Parts) -> (Rc<Kubernetes>, Context) {
    let driver = Kubernetes::new(parts);
    let session = Session {
        control_plane: ControlPlane::new(&world.address, "agt_1", "s", HttpClient::tcp(None, EgressPolicy::open())),
        keys: SealingKeyPair::from_private_key(&world.keys.private_key().unwrap()).unwrap(),
        target_id: "tgt_aaaaaaaaaa".into(),
    };
    let context = Context {
        holdings: Rc::new(Holdings::load(Rc::clone(&world.ledger)).await.unwrap()),
        session: Rc::new(session),
        changed: Rc::default(),
        settings: Rc::default(),
        session_base_domain: Rc::default(),
        edge_host: Rc::default(),
        control_plane_hosts: Rc::default(),
    };
    driver.start(context.clone()).await.unwrap();
    tokio::task::spawn_local(kubelet(Rc::clone(&world.fake), Arc::clone(&world.enforced)));
    tokio::task::spawn_local(edge_kubelet(Rc::clone(&world.fake), Rc::clone(&world.claim_edge)));
    (driver, context)
}

/// A teardown as the agent does it: by a driver opened anew, which runs nothing else.
pub(super) async fn tear_down(world: &World, lock: StateLock, purge: bool) {
    let local = LocalSet::new();
    local
        .run_until(async {
            let driver = Kubernetes::new(parts(world, AGENT_IMAGE).await);
            let begun = Begun { purge, tell: false, ends_agent: true };
            crate::teardown::begin(&*world.ledger, begun).await.unwrap();
            let remove = async |purge| driver.teardown(purge).await;
            carry_out(&world.state, &*world.ledger, begun, lock, remove, async |_| {}).await.unwrap();
        })
        .await;
}

pub(super) async fn take(driver: &Kubernetes, context: &Context, desired: &Desired) {
    let changed = context.holdings.take(desired).await.unwrap();
    driver.apply(&changed);
}

pub(super) async fn until(what: &str, done: impl Fn() -> bool) {
    for _ in 0..1500 {
        if done() {
            return;
        }
        sleep(Duration::from_millis(20)).await;
    }
    panic!("{what} did not come about within 30 seconds");
}

fn view(driver: &Kubernetes) -> EnvironmentView {
    driver.environment(ENVIRONMENT).unwrap_or_default()
}

fn healthy(driver: &Kubernetes, deployment: &str) -> bool {
    let view = view(driver);
    view.serving.is_some_and(|serving| serving.deployment_id == deployment)
        && view.deployment.is_some_and(|last| last.status == DeploymentProgress::Healthy)
}

/// What was written to the cluster but renewals of the Lease.
fn writes(fake: &FakeCluster) -> Vec<String> {
    fake.writes().into_iter().filter(|write| !write.contains("/leases/")).collect()
}

fn init_image(fake: &FakeCluster) -> Value {
    let deployment = fake.object(&Resource::deployments(), Some(APPLICATIONS), "app").unwrap();
    deployment["spec"]["template"]["spec"]["initContainers"][0]["image"].clone()
}

#[tokio::test]
async fn an_environment_is_applied_reported_rolled_and_torn_down_keeping_who_the_target_is() {
    let mut world = world(true).await;
    let (bytes, first) = closure_of("1.0.0");
    let (next_bytes, second) = closure_of("1.1.0");
    let (third_bytes, third) = closure_of("1.2.0");
    world.plane.lock().unwrap().closures =
        vec![(first.key.clone(), bytes), (second.key.clone(), next_bytes), (third.key.clone(), third_bytes)];
    let local = LocalSet::new();
    local
        .run_until(async {
            let (driver, context) = agent(&world, AGENT_IMAGE).await;
            take(&driver, &context, &desired(1, Some(deployment("dpl_aaaaaaaaaa", &first)), true)).await;
            until("the first version healthy", || healthy(&driver, "dpl_aaaaaaaaaa")).await;
            until("its route routed", || view(&driver).routes.first().is_some_and(|route| route.routing == RoutingState::Routed)).await;
            let view = view(&driver);
            assert_eq!((view.health, view.replicas.wanted, view.replicas.ready), (EnvironmentHealth::Healthy, 2, 2));
            assert!(view.instances.iter().all(|instance| instance.state == InstanceState::Ready && instance.deployment_id == "dpl_aaaaaaaaaa"));
            assert!(view.scaling.is_none());
            // Its namespace, its values, its pods with the `closure` init container and the token it reads with,
            // its Service, its policies and its route.
            let fake = &world.fake;
            let namespace = fake.object(&Resource::namespaces(), None, APPLICATIONS).unwrap();
            assert_eq!(namespace["metadata"]["labels"]["pod-security.kubernetes.io/enforce"], "restricted");
            // Each namespace it made holds its binding; nothing namespaced was ever watched across the cluster.
            for namespace in [APPLICATIONS, STATE, "telo-closures"] {
                let binding = fake.object(&Resource::role_bindings(), Some(namespace), "agent").unwrap();
                assert_eq!(binding["roleRef"]["name"], ROLE, "{namespace}");
            }
            for kind in [Resource::secrets(), Resource::services(), Resource::deployments(), Resource::pods(), Resource::ingresses()] {
                let everywhere = format!("GET {}", kind.collection(None));
                // codeql[rust/cleartext-logging] a collection path (`/api/v1/secrets`), not a secret.
                assert!(!fake.requests().contains(&everywhere), "{everywhere}");
            }
            let workload = fake.object(&Resource::deployments(), Some(APPLICATIONS), "app").unwrap();
            let pod = &workload["spec"]["template"]["spec"];
            assert_eq!(pod["containers"][0]["image"], format!("ghcr.io/telorun/releases/telo@sha256:{}", "d".repeat(64)));
            assert_eq!(pod["containers"][0]["args"], json!(["run", "--no-input", "/telo/app/telo.yaml"]));
            assert_eq!(pod["securityContext"]["runAsUser"], 1000);
            assert_eq!(init_image(fake), AGENT_IMAGE);
            let token = pod["initContainers"][0]["env"][0]["valueFrom"]["secretKeyRef"]["name"].as_str().unwrap();
            assert!(fake.object(&Resource::secrets(), Some(APPLICATIONS), token).is_some());
            assert!(fake.object(&Resource::services(), Some(APPLICATIONS), "app").is_some());
            let mut policies = fake.names(&Resource::network_policies(), Some(APPLICATIONS));
            policies.sort();
            assert_eq!(policies, ["copies", "deny-all", "egress", "routed"]);
            assert_eq!(fake.names(&Resource::ingresses(), Some(APPLICATIONS)).len(), 1);
            // The closure is in the store before any pod is, and its contract in the ledger.
            assert!(driver.closures.store.holds(&first.digest).await.unwrap());
            assert!(world.ledger.read(Kind::Contract, &contract_id(&first.digest).unwrap()).await.unwrap().is_some());
            // A forward of no routes is in force once its edge said who this agent is to it, and runs no proxy.
            until("the forward in force", || {
                driver.forward("env_bbbbbbbbbb").is_some_and(|view| view.state == telo_agent_protocol::ForwardState::Forwarding)
            })
            .await;
            assert!(fake.object(&Resource::namespaces(), None, EDGE).is_none());
            let facts = driver.facts();
            assert_eq!((facts.driver.name.as_str(), facts.driver.label.as_str()), ("kubernetes", "Kubernetes"));
            assert_eq!((facts.capacity.cpu_millicores, facts.capacity.memory_mib), (8000, 16 * 1024));
            assert_eq!(facts.allocated.instances, 2);
            assert_eq!(facts.isolated, Some(true));
            // A cluster answers hosts only.
            let ports = &facts.capabilities["machinePorts"];
            assert_eq!((&ports.status, ports.message.as_str()), (&CapabilityStatus::Unavailable, super::driver::MACHINE_PORTS_UNAVAILABLE));

            // An idle cluster is written to by nobody.
            fake.clear_writes();
            for _ in 0..3 {
                driver.reconcile();
                sleep(Duration::from_millis(150)).await;
            }
            assert_eq!(writes(fake), Vec::<String>::new());

            // What a pod wrote is read from the log API.
            let pod = view.instances[0].label.clone();
            fake.log(APPLICATIONS, &pod, "2026-12-07T10:00:01.000000001Z", "listening on 8080");
            let request = OutputRequest {
                environment_id: ENVIRONMENT.into(),
                follow: false,
                since: None,
                until: None,
                tail: None,
                instances: Some(vec![pod.clone()]),
            };
            let mut output = driver.output(request).await;
            let Some(Output::Line { bytes, instance, deployment_id, .. }) = output.recv().await else { panic!("no line") };
            assert_eq!((bytes.as_slice(), instance.as_str(), deployment_id.as_str()), (&b"listening on 8080"[..], pod.as_str(), "dpl_aaaaaaaaaa"));
            assert!(matches!(output.recv().await, Some(Output::End(telo_agent_protocol::LogEndCode::Complete, _))));

            // A version is prepared in a Job, its closure stored and sent to the control plane with its fencing token.
            let item = item(
                PreparedVersion::Oci(OciVersion {
                    r#ref: "registry.example.com/acme/shop".into(),
                    digest: format!("sha256:{}", "b".repeat(64)),
                    pin: format!("sha256-{}", "c".repeat(64)),
                }),
                "telo.yaml",
            );
            let scenario = Scenario { script: preparing("telo.yaml", ""), forged: None };
            let prepared = tokio::select! {
                prepared = driver.prepare(&item) => prepared,
                () = preparation_kubelet(Rc::clone(&world.fake), scenario, world.program.path().to_owned()) => unreachable!(),
            };
            let prepared = prepared.unwrap_or_else(|failure| panic!("{:?}", failure.outcome));
            assert_eq!(prepared.contract.unwrap().entry, "telo.yaml");
            let stored = world.plane.lock().unwrap().stored.clone();
            assert_eq!(stored, [(Some("7".to_owned()), prepared.closure.digest.clone())]);

            // A new version rolls out with the image of the agent that rolls it pinned for it.
            take(&driver, &context, &desired(2, Some(deployment("dpl_bbbbbbbbbb", &second)), true)).await;
            until("the second version healthy", || healthy(&driver, "dpl_bbbbbbbbbb")).await;
            let workload = fake.object(&Resource::deployments(), Some(APPLICATIONS), "app").unwrap();
            assert_eq!(workload["spec"]["strategy"]["rollingUpdate"], json!({ "maxUnavailable": 0, "maxSurge": 1 }));
            until("the first version's values gone", || fake.names(&Resource::secrets(), Some(APPLICATIONS)).len() == 2).await;
            // Settled before the handover, so the next agent has none of it left to write: the first version off
            // the run, and the contract of the version prepared but never deployed removed.
            let unused = contract_id(&prepared.closure.digest).unwrap();
            for at in 0.. {
                let run = world.ledger.read(Kind::Run, ENVIRONMENT).await.unwrap().unwrap();
                let run: Value = serde_json::from_slice(&run).unwrap();
                let contract = world.ledger.read(Kind::Contract, &unused).await.unwrap();
                if run["leaving"] == json!([]) && contract.is_none() {
                    break;
                }
                assert!(at < 1500, "the first version's run and the unused contract did not settle within 30 seconds");
                sleep(Duration::from_millis(20)).await;
            }
        })
        .await;
    // The agent ends; another release of it takes over the same cluster.
    drop(local);
    let lock = world.lock.take().unwrap();
    let local = LocalSet::new();
    local
        .run_until(async {
            let fake = Rc::clone(&world.fake);
            let (driver, context) = agent(&world, NEXT_IMAGE).await;
            until("the network check passed again", || matches!(driver.gate(), super::driver::Gate::Passed(_))).await;
            until("the environment seen", || healthy(&driver, "dpl_bbbbbbbbbb")).await;
            fake.clear_writes();
            for _ in 0..3 {
                driver.reconcile();
                sleep(Duration::from_millis(150)).await;
            }
            // No pod of what runs changes: its `closure` image is the one pinned when it rolled out.
            assert_eq!(writes(&fake), Vec::<String>::new());
            assert_eq!(init_image(&fake), AGENT_IMAGE);
            take(&driver, &context, &desired(3, Some(deployment("dpl_cccccccccc", &third)), true)).await;
            until("the third version healthy", || healthy(&driver, "dpl_cccccccccc")).await;
            assert_eq!(init_image(&fake), NEXT_IMAGE);
        })
        .await;
    // Torn down without purge, with nothing else of the agent running: everything goes but who the target is.
    drop(local);
    tear_down(&world, lock, false).await;
    let fake = &world.fake;
    let selector = |namespace: &Value| namespace["metadata"]["labels"][MACHINE_LABEL] == world.machine.as_str();
    let left: Vec<String> = fake
        .names(&Resource::namespaces(), None)
        .into_iter()
        .filter(|name| fake.object(&Resource::namespaces(), None, name).is_some_and(|namespace| selector(&namespace)))
        .collect();
    assert_eq!(left, [STATE]);
    let kept: Vec<String> = fake
        .names(&Resource::secrets(), Some(STATE))
        .iter()
        .filter_map(|name| fake.object(&Resource::secrets(), Some(STATE), name))
        .filter_map(|secret| secret["metadata"]["annotations"]["deploy.telo.run/id"].as_str().map(str::to_owned))
        .collect();
    assert_eq!(kept, ["identity.json"]);
}

#[tokio::test]
async fn an_environment_whose_namespace_another_install_owns_fails_its_rollout_naming_both() {
    let mut world = world(true).await;
    let lock = world.lock.take().unwrap();
    let (bytes, first) = closure_of("1.0.0");
    world.plane.lock().unwrap().closures = vec![(first.key.clone(), bytes)];
    let foreign = json!({ "metadata": { "name": APPLICATIONS, "labels": { INSTALL_LABEL: "acme-app" } } });
    world.fake.put(&Resource::namespaces(), None, foreign);
    let local = LocalSet::new();
    local
        .run_until(async {
            let (driver, context) = agent(&world, AGENT_IMAGE).await;
            take(&driver, &context, &desired(1, Some(deployment("dpl_aaaaaaaaaa", &first)), false)).await;
            until("the rollout refused", || {
                view(&driver).deployment.is_some_and(|last| last.status == DeploymentProgress::Failed)
            })
            .await;
            let outcome = view(&driver).deployment.unwrap().outcome.unwrap();
            assert_eq!(outcome.code, "apply_failed");
            let detail = outcome.detail.unwrap();
            for named in [APPLICATIONS, "acme-app", "namespacePrefix"] {
                assert!(detail.contains(named), "{named}: {detail}");
            }
            let kept = world.fake.object(&Resource::namespaces(), None, APPLICATIONS).unwrap();
            assert_eq!(kept["metadata"]["labels"][INSTALL_LABEL], "acme-app");
        })
        .await;
    drop(local);
    tear_down(&world, lock, true).await;
}

#[tokio::test]
async fn nothing_is_scheduled_while_the_network_does_not_enforce_policies_and_a_purge_leaves_nothing() {
    let mut world = world(false).await;
    let lock = world.lock.take().unwrap();
    let (bytes, first) = closure_of("1.0.0");
    world.plane.lock().unwrap().closures = vec![(first.key.clone(), bytes)];
    let local = LocalSet::new();
    local
        .run_until(async {
            let (driver, context) = agent(&world, AGENT_IMAGE).await;
            take(&driver, &context, &desired(1, Some(deployment("dpl_aaaaaaaaaa", &first)), false)).await;
            until("the rollout refused", || {
                view(&driver).deployment.is_some_and(|last| last.status == DeploymentProgress::Failed)
            })
            .await;
            let outcome = view(&driver).deployment.unwrap().outcome.unwrap();
            assert_eq!(outcome.code, "apply_failed");
            assert!(outcome.detail.unwrap().contains("does not enforce policies"));
            assert!(world.fake.object(&Resource::namespaces(), None, APPLICATIONS).is_none());
        })
        .await;
    drop(local);
    tear_down(&world, lock, true).await;
    let fake = &world.fake;
    let labelled = fake.names(&Resource::namespaces(), None).into_iter().filter(|name| {
        fake.object(&Resource::namespaces(), None, name)
            .is_some_and(|namespace| namespace["metadata"]["labels"][MACHINE_LABEL] == world.machine.as_str())
    });
    assert_eq!(labelled.collect::<Vec<_>>(), Vec::<String>::new());
}

const VOLUME: &str = "vol_aaaaaaaaaa";

fn volume(access: VolumeAccess) -> DesiredVolume {
    DesiredVolume::Present(PresentVolume {
        volume_id: VOLUME.into(),
        generation: 1,
        environment_id: ENVIRONMENT.into(),
        need: Some("data".into()),
        access,
        size_mib: 1024,
        offering: None,
        copy: None,
    })
}

/// The objects of the agent's in `namespace` of each of `kinds`.
fn agent_objects(world: &World, namespace: &str, kinds: &[Resource]) -> Vec<String> {
    let fake = &world.fake;
    let mine = |kind: &Resource, name: &String| {
        fake.object(kind, Some(namespace), name).is_some_and(|object| object["metadata"]["labels"][MACHINE_LABEL] == world.machine.as_str())
    };
    kinds.iter().flat_map(|kind| fake.names(kind, Some(namespace)).into_iter().filter(|name| mine(kind, name)).map(|name| format!("{} {name}", kind.kind))).collect()
}

#[tokio::test]
async fn a_kept_volume_whose_namespace_another_install_owns_fails_naming_both() {
    let mut world = world(true).await;
    let lock = world.lock.take().unwrap();
    let foreign = json!({ "metadata": { "name": APPLICATIONS, "labels": { INSTALL_LABEL: "acme-app" } } });
    world.fake.put(&Resource::namespaces(), None, foreign);
    let local = LocalSet::new();
    local
        .run_until(async {
            let (driver, context) = agent(&world, AGENT_IMAGE).await;
            // Nothing runs, so its task only keeps the volume's claim.
            let mut wanted = desired(1, None, false);
            wanted.volumes = vec![volume(VolumeAccess::SingleWriter)];
            take(&driver, &context, &wanted).await;
            until("the volume refused", || driver.volume(VOLUME).is_some_and(|view| view.state == VolumeState::Failing)).await;
            let outcome = driver.volume(VOLUME).unwrap().outcome.unwrap();
            assert_eq!(outcome.code, "storage_unavailable");
            let detail = outcome.detail.unwrap();
            for named in [APPLICATIONS, "acme-app", "namespacePrefix"] {
                assert!(detail.contains(named), "{named}: {detail}");
            }
            let kept = world.fake.object(&Resource::namespaces(), None, APPLICATIONS).unwrap();
            assert_eq!(kept["metadata"]["labels"][INSTALL_LABEL], "acme-app");
            assert!(world.fake.object(&Resource::persistent_volume_claims(), Some(APPLICATIONS), &super::objects::claim_name(VOLUME)).is_none());
        })
        .await;
    drop(local);
    tear_down(&world, lock, true).await;
}

#[tokio::test]
async fn a_volume_is_a_claim_that_outlives_its_environment_and_a_teardown_without_purge() {
    let mut world = world(true).await;
    let lock = world.lock.take().unwrap();
    let (bytes, first) = closure_of("1.0.0");
    world.plane.lock().unwrap().closures = vec![(first.key.clone(), bytes)];
    let claim = super::objects::claim_name(VOLUME);
    let claims = Resource::persistent_volume_claims();
    let workloads = [Resource::deployments(), Resource::stateful_sets(), Resource::services(), Resource::secrets(), Resource::ingresses(), Resource::network_policies()];
    let local = LocalSet::new();
    local
        .run_until(async {
            let (driver, context) = agent(&world, AGENT_IMAGE).await;
            let mut writing = deployment("dpl_aaaaaaaaaa", &first);
            writing.mounts = vec![VolumeMount { volume_id: VOLUME.into(), at: "needs/data".into(), access: VolumeAccess::SingleWriter }];
            let mut wanted = desired(1, Some(writing), false);
            wanted.volumes = vec![volume(VolumeAccess::SingleWriter)];
            take(&driver, &context, &wanted).await;
            until("the version healthy", || healthy(&driver, "dpl_aaaaaaaaaa")).await;
            until("the volume ready", || driver.volume(VOLUME).is_some_and(|view| view.state == VolumeState::Ready)).await;
            assert_eq!(driver.volume(VOLUME).unwrap().capacity_mib, Some(1024));
            // A claim the cluster provisions, one writer's, and a single writer is a StatefulSet of one.
            let fake = &world.fake;
            let made = fake.object(&claims, Some(APPLICATIONS), &claim).unwrap();
            assert_eq!(made["spec"]["accessModes"], json!(["ReadWriteOnce"]));
            assert!(made["spec"].get("volumeName").is_none());
            assert!(fake.object(&Resource::deployments(), Some(APPLICATIONS), "app").is_none());
            let set = fake.object(&Resource::stateful_sets(), Some(APPLICATIONS), "app").unwrap();
            assert_eq!(set["spec"]["replicas"], 1);
            let pod = &set["spec"]["template"]["spec"];
            assert_eq!(pod["volumes"][3], json!({ "name": "volume-0", "persistentVolumeClaim": { "claimName": claim } }));
            assert_eq!(pod["containers"][0]["volumeMounts"][3], json!({ "name": "volume-0", "mountPath": "/state/needs/data", "subPath": "files" }));
            assert_eq!(pod["initContainers"][1]["args"], json!(["directories", "/volumes/0/files", "/volumes/0/copy"]));
            assert_eq!(pod["initContainers"][1]["image"], AGENT_IMAGE);
            let offering = &driver.facts().storage_offerings[0];
            assert_eq!((offering.id.as_str(), offering.expandable), ("claim", false));

            // The environment goes and its volume stays: its namespace keeps the claim and nothing else.
            let mut gone = desired(2, None, false);
            gone.deployments = vec![DesiredEnvironment::Absent(telo_agent_protocol::AbsentEnvironment {
                environment_id: ENVIRONMENT.into(),
                generation: 2,
                purge: false,
                moved_to_target_id: None,
            })];
            gone.volumes = vec![volume(VolumeAccess::SingleWriter)];
            take(&driver, &context, &gone).await;
            // What a copy's Job of the volume would need stays: its policies.
            until("its workload gone", || agent_objects(&world, APPLICATIONS, &workloads[..5]).is_empty()).await;
            assert_eq!(agent_objects(&world, APPLICATIONS, std::slice::from_ref(&claims)), [format!("PersistentVolumeClaim {claim}")]);
            let mut policies = agent_objects(&world, APPLICATIONS, &[Resource::network_policies()]);
            policies.sort();
            assert_eq!(policies, ["NetworkPolicy copies", "NetworkPolicy deny-all"]);
            assert_eq!(driver.volume(VOLUME).unwrap().state, VolumeState::Ready);

            // Deployed again, it mounts the volume it had.
            let mut again = desired(3, Some(deployment("dpl_bbbbbbbbbb", &first)), false);
            again.volumes = vec![volume(VolumeAccess::SingleWriter)];
            take(&driver, &context, &again).await;
            until("deployed again", || healthy(&driver, "dpl_bbbbbbbbbb")).await;
        })
        .await;
    drop(local);
    // Torn down without purge: the application's namespace stays with its claim alone.
    tear_down(&world, lock, false).await;
    let fake = &world.fake;
    let mut left: Vec<String> = fake
        .names(&Resource::namespaces(), None)
        .into_iter()
        .filter(|name| fake.object(&Resource::namespaces(), None, name).is_some_and(|namespace| namespace["metadata"]["labels"][MACHINE_LABEL] == world.machine.as_str()))
        .collect();
    left.sort();
    assert_eq!(left, [APPLICATIONS, STATE]);
    assert_eq!(agent_objects(&world, APPLICATIONS, &workloads), Vec::<String>::new());
    assert_eq!(agent_objects(&world, APPLICATIONS, &[claims]), [format!("PersistentVolumeClaim {claim}")]);
}

/// The cluster's part for volume copies: each copy Job becomes a pod at 127.0.0.1 whose step runs here, over a
/// directory of `disks` standing for its claim. Where `kill` names a chunk, the first Job's pod is killed while its
/// read of that chunk is held. Each Job seen is kept in `jobs`.
async fn copy_kubelet(fake: Rc<FakeCluster>, disks: Rc<tempfile::TempDir>, plane: Arc<Mutex<Plane>>, kill: Option<(String, u64)>, jobs: Rc<RefCell<Vec<Value>>>) {
    let mut seen = BTreeSet::new();
    let kill = Rc::new(RefCell::new(kill));
    loop {
        let namespaces = fake.names(&Resource::namespaces(), None);
        for namespace in namespaces.into_iter().filter(|name| name.starts_with("telo-app-")) {
            for name in fake.names(&Resource::jobs(), Some(&namespace)) {
                let Some(job) = fake.object(&Resource::jobs(), Some(&namespace), &name) else { continue };
                if job["metadata"]["labels"]["deploy.telo.run/role"] != "copy" || !seen.insert(job["metadata"]["uid"].to_string()) {
                    continue;
                }
                jobs.borrow_mut().push(job.clone());
                let kill = kill.borrow_mut().take();
                tokio::task::spawn_local(run_copy_job(Rc::clone(&fake), namespace.clone(), job, Rc::clone(&disks), Arc::clone(&plane), kill));
            }
        }
        sleep(Duration::from_millis(20)).await;
    }
}

async fn run_copy_job(fake: Rc<FakeCluster>, namespace: String, job: Value, disks: Rc<tempfile::TempDir>, plane: Arc<Mutex<Plane>>, kill: Option<(String, u64)>) {
    let (name, template) = (job["metadata"]["name"].as_str().unwrap().to_owned(), &job["spec"]["template"]);
    let pod = format!("{name}-pod");
    let made = json!({
        "metadata": { "name": pod, "labels": template["metadata"]["labels"] },
        "spec": template["spec"],
        "status": { "phase": "Running", "podIP": "127.0.0.1" },
    });
    fake.put(&Resource::pods(), Some(&namespace), made);
    let arguments: Vec<String> = template["spec"]["containers"][0]["args"].as_array().unwrap().iter().map(|argument| argument.as_str().unwrap().to_owned()).collect();
    let after = |flag: &str| arguments.iter().position(|argument| argument == flag).map(|at| arguments[at + 1].clone());
    let claim = template["spec"]["volumes"][0]["persistentVolumeClaim"]["claimName"].as_str().unwrap();
    let volume = disks.path().join(claim);
    std::fs::create_dir_all(&volume).unwrap();
    // A pod the agent removed meanwhile is gone, as in a cluster.
    let set = |status: Value| {
        if fake.object(&Resource::pods(), Some(&namespace), &pod).is_some() {
            fake.edit(&Resource::pods(), Some(&namespace), &pod, |pod| pod["status"] = status);
        }
    };
    let ended = match after("--step") {
        None => super::copy_steps::forget(&volume).await,
        Some(step) => {
            // The pod starts once the Secret it mounts is there.
            let token = loop {
                let secret = fake.object(&Resource::secrets(), Some(&namespace), &name);
                match secret.and_then(|secret| secret["data"]["token"].as_str().map(str::to_owned)) {
                    Some(token) => break String::from_utf8(base64::Engine::decode(&base64::engine::general_purpose::STANDARD, token).unwrap()).unwrap(),
                    None => sleep(Duration::from_millis(20)).await,
                }
            };
            let step = serde_json::from_str(&step).unwrap();
            let relay = after("--relay").unwrap();
            let copied = super::copy_steps::copy(&volume, &relay, &token, step);
            match kill {
                None => copied.await,
                Some(chunk) => {
                    let asked = async {
                        while !plane.lock().unwrap().reads.contains(&chunk) {
                            sleep(Duration::from_millis(5)).await;
                        }
                    };
                    tokio::select! {
                        ended = copied => ended,
                        () = asked => {
                            set(json!({ "phase": "Failed", "reason": "Killed" }));
                            return;
                        }
                    }
                }
            }
        }
    };
    match ended {
        Ok(()) => set(json!({ "phase": "Succeeded" })),
        Err(error) => set(json!({ "phase": "Failed", "containerStatuses": [{ "name": "copy", "state": { "terminated": { "exitCode": error.status(), "message": error.to_string() } } }] })),
    }
}

/// The volume's item at `generation`, naming `copy`.
fn copied_volume(generation: u64, copy: Option<VolumeCopy>) -> DesiredVolume {
    let DesiredVolume::Present(volume) = volume(VolumeAccess::SingleWriter) else { unreachable!() };
    DesiredVolume::Present(PresentVolume { generation, copy, ..volume })
}

fn copy_of(id: &str, role: CopyRole, round: u64, r#final: bool) -> VolumeCopy {
    VolumeCopy { id: id.into(), role, round, r#final }
}

fn round_done(driver: &Kubernetes, round: u64) -> bool {
    driver.volume(VOLUME).and_then(|view| view.copy).is_some_and(|copy| copy.round == round && copy.complete)
}

/// Writes a tree of three files of several chunks' worth into `root`.
fn written_tree(root: &Path) {
    std::fs::create_dir_all(root.join("orders")).unwrap();
    for (at, name) in ["a.bin", "orders/b.bin", "orders/c.bin"].into_iter().enumerate() {
        let bytes: Vec<u8> = (0..150_000u32).map(|byte| (byte * 7 + at as u32) as u8).collect();
        std::fs::write(root.join(name), bytes).unwrap();
    }
}

fn same_tree(left: &Path, right: &Path) {
    for name in ["a.bin", "orders/b.bin", "orders/c.bin"] {
        assert_eq!(std::fs::read(left.join(name)).unwrap(), std::fs::read(right.join(name)).unwrap(), "{name}");
    }
}

#[tokio::test]
async fn a_volume_is_sent_by_a_job_per_round_its_final_round_once_nothing_mounts_it_and_forgotten_after() {
    let world = world(true).await;
    let (bytes, first) = closure_of("1.0.0");
    world.plane.lock().unwrap().closures = vec![(first.key.clone(), bytes)];
    let disks = Rc::new(tempfile::tempdir().unwrap());
    let claim = super::objects::claim_name(VOLUME);
    let local = LocalSet::new();
    local
        .run_until(async {
            let (driver, context) = agent(&world, AGENT_IMAGE).await;
            let jobs = Rc::new(RefCell::new(Vec::new()));
            tokio::task::spawn_local(copy_kubelet(Rc::clone(&world.fake), Rc::clone(&disks), Arc::clone(&world.plane), None, Rc::clone(&jobs)));
            let mut writing = deployment("dpl_aaaaaaaaaa", &first);
            writing.mounts = vec![VolumeMount { volume_id: VOLUME.into(), at: "needs/data".into(), access: VolumeAccess::SingleWriter }];
            let at = |generation: u64, copy: Option<VolumeCopy>, suspended: bool| {
                let mut wanted = desired(generation, Some(writing.clone()), false);
                wanted.volumes = vec![copied_volume(generation, copy)];
                if let DesiredEnvironment::Present(environment) = &mut wanted.deployments[0] {
                    environment.suspended = suspended;
                }
                wanted
            };
            take(&driver, &context, &at(1, None, false)).await;
            until("the version healthy", || healthy(&driver, "dpl_aaaaaaaaaa")).await;
            written_tree(&disks.path().join(&claim).join("files"));

            // A round while its instance runs: a Job of the agent's image on the instance's node, with no account
            // token and a token of its own, stores the chunks.
            take(&driver, &context, &at(2, Some(copy_of("vcp_aaaaaaaaaa", CopyRole::Send, 1, false)), false)).await;
            until("round 1 sent", || round_done(&driver, 1)).await;
            let first_job = jobs.borrow()[0].clone();
            let pod = &first_job["spec"]["template"]["spec"];
            assert_eq!(first_job["metadata"]["namespace"], APPLICATIONS);
            assert_eq!(pod["automountServiceAccountToken"], false);
            assert_eq!(pod["containers"][0]["image"], AGENT_IMAGE);
            assert_eq!(pod["volumes"][0]["persistentVolumeClaim"]["claimName"], claim);
            assert_eq!(pod["volumes"][2]["secret"]["secretName"], first_job["metadata"]["name"]);
            let affinity = &pod["affinity"]["podAffinity"]["requiredDuringSchedulingIgnoredDuringExecution"][0];
            assert_eq!(affinity["topologyKey"], "kubernetes.io/hostname");
            let stored = world.plane.lock().unwrap().chunks.keys().filter(|(copy, _)| copy == "vcp_aaaaaaaaaa").count() as u64;
            assert!(stored >= 1, "{stored} chunks");
            assert_eq!(driver.volume(VOLUME).unwrap().copy.unwrap().sent_chunk, Some(stored));

            // The final round waits while the instance mounts the volume.
            take(&driver, &context, &at(3, Some(copy_of("vcp_aaaaaaaaaa", CopyRole::Send, 2, true)), false)).await;
            sleep(Duration::from_millis(1500)).await;
            assert_eq!(jobs.borrow().len(), 1);
            assert!(!round_done(&driver, 2));

            // Suspended, nothing mounts it: the final round is sent by a Job that may run anywhere.
            take(&driver, &context, &at(4, Some(copy_of("vcp_aaaaaaaaaa", CopyRole::Send, 2, true)), true)).await;
            until("round 2 sent", || round_done(&driver, 2)).await;
            let last = jobs.borrow().last().cloned().unwrap();
            assert!(last["spec"]["template"]["spec"].get("affinity").is_none());

            // The copy ends: what it left on the claim goes, and its record.
            take(&driver, &context, &at(5, None, true)).await;
            until("the copy forgotten", || driver.volume(VOLUME).is_some_and(|view| view.copy.is_none())).await;
            assert!(world.ledger.read(Kind::Copy, VOLUME).await.unwrap().is_none());
            let left = std::fs::read_dir(disks.path().join(&claim).join("copy")).unwrap().count();
            assert_eq!(left, 0);
            let forgetting = jobs.borrow().last().cloned().unwrap();
            assert_eq!(forgetting["spec"]["template"]["spec"]["containers"][0]["args"], json!(["copy", "--volume", "/volume", "--forget"]));
        })
        .await;
}

#[tokio::test]
async fn a_volume_received_by_jobs_goes_on_from_what_a_killed_job_applied_and_its_instance_starts_once_verified() {
    let world = world(true).await;
    let (bytes, first) = closure_of("1.0.0");
    world.plane.lock().unwrap().closures = vec![(first.key.clone(), bytes)];
    // What a sender elsewhere sent of its volume: one final round in several chunks.
    let source = tempfile::tempdir().unwrap();
    let (root, records) = (source.path().join("files"), source.path().join("copy"));
    written_tree(&root);
    std::fs::create_dir_all(&records).unwrap();
    let limits = crate::machine::copy_send::CopyLimits { chunk_data_bytes: 64 * 1024, ..Default::default() };
    let files = crate::machine::copy_send::CopyFiles::new(&records, limits);
    let mut chunks = Vec::new();
    crate::machine::copy_send::send_round(&root, &files, 1, &mut |chunk: &Path| {
        chunks.push(std::fs::read(chunk)?);
        Ok(())
    })
    .unwrap();
    assert!(chunks.len() >= 4, "{} chunks", chunks.len());
    let copy = "vcp_bbbbbbbbbb".to_owned();
    {
        let mut plane = world.plane.lock().unwrap();
        plane.chunks = chunks.into_iter().enumerate().map(|(at, bytes)| ((copy.clone(), at as u64 + 1), bytes)).collect();
        plane.held = Some((copy.clone(), 3));
    }
    let disks = Rc::new(tempfile::tempdir().unwrap());
    let claim = super::objects::claim_name(VOLUME);
    let local = LocalSet::new();
    local
        .run_until(async {
            let (driver, context) = agent(&world, AGENT_IMAGE).await;
            let jobs = Rc::new(RefCell::new(Vec::new()));
            let kill = Some((copy.clone(), 3));
            tokio::task::spawn_local(copy_kubelet(Rc::clone(&world.fake), Rc::clone(&disks), Arc::clone(&world.plane), kill, Rc::clone(&jobs)));
            let mut writing = deployment("dpl_aaaaaaaaaa", &first);
            writing.mounts = vec![VolumeMount { volume_id: VOLUME.into(), at: "needs/data".into(), access: VolumeAccess::SingleWriter }];
            let mut wanted = desired(1, Some(writing), false);
            wanted.volumes = vec![copied_volume(1, Some(copy_of(&copy, CopyRole::Receive, 1, true)))];
            take(&driver, &context, &wanted).await;

            // The first Job is killed while it waits for chunk 3, having applied two: nothing mounts the volume yet.
            until("chunk 3 asked for", || world.plane.lock().unwrap().reads.contains(&(copy.clone(), 3))).await;
            assert!(world.fake.object(&Resource::stateful_sets(), Some(APPLICATIONS), "app").is_none());
            until("the round verified", || round_done(&driver, 1)).await;
            until("the version healthy", || healthy(&driver, "dpl_aaaaaaaaaa")).await;
            // The next Job went on from chunk 3: nothing applied before was read again.
            let reads = world.plane.lock().unwrap().reads.clone();
            for chunk in [1, 2] {
                assert_eq!(reads.iter().filter(|read| **read == (copy.clone(), chunk)).count(), 1, "{reads:?}");
            }
            assert!(jobs.borrow().len() >= 2);
            same_tree(&root, &disks.path().join(&claim).join("files"));
        })
        .await;
}

const PEER: &str = "198.51.100.7";

/// What the desired state says once the environment went to another target: its deployment where it runs here, and
/// the forward of its host.
fn moved(generation: u64, deployment: Option<Deployment>, forward: DesiredForward) -> Desired {
    let mut desired = desired(generation, deployment.clone(), false);
    match deployment {
        // Back here while the other target still forwards to it: what that target forwards is believed.
        Some(_) => {
            if let Some(DesiredEnvironment::Present(environment)) = desired.deployments.first_mut() {
                environment.routes[0].forwarded_from = vec![PEER.into()];
            }
        }
        None => desired.deployments.clear(),
    }
    desired.forwards = vec![forward];
    desired
}

fn forward_of(generation: u64) -> DesiredForward {
    let host = RouteAddress::Host(HostAddress { host: "shop.example.com".into() });
    DesiredForward::Present(PresentForward {
        environment_id: ENVIRONMENT.into(),
        generation,
        edge: EdgeEndpoint { url: format!("https://{PEER}"), ca: None },
        routes: vec![telo_agent_protocol::ForwardRoute { at: host.clone(), to: host, certificate: CertificatePolicy::Acme }],
    })
}

/// The configuration the proxy runs.
fn proxy_configuration(fake: &FakeCluster) -> Option<Value> {
    use base64::Engine;
    let secret = fake.object(&Resource::secrets(), Some(EDGE), "proxy")?;
    let text = base64::engine::general_purpose::STANDARD.decode(secret["data"]["caddy.json"].as_str()?).ok()?;
    serde_json::from_slice(&text).ok()
}

/// The route of the proxy's configuration at `host`.
fn proxy_route(fake: &FakeCluster, host: &str) -> Option<Value> {
    let configuration = proxy_configuration(fake)?;
    let routes = configuration["apps"]["http"]["servers"]["behind"]["routes"].as_array()?.clone();
    routes.into_iter().find(|route| route["match"][0]["host"][0] == host)
}

#[tokio::test]
async fn a_forward_is_answered_by_the_proxy_its_host_is_routed_to_and_a_move_back_answers_the_peer_here_until_the_own_route_is() {
    let world = world(true).await;
    let (bytes, first) = closure_of("1.0.0");
    world.plane.lock().unwrap().closures = vec![(first.key.clone(), bytes)];
    let local = LocalSet::new();
    local
        .run_until(async {
            let (driver, context) = agent(&world, AGENT_IMAGE).await;
            let fake = &world.fake;
            // Gone to another target: the proxy answers its host, handing each request to that target's edge.
            take(&driver, &context, &moved(1, None, forward_of(1))).await;
            until("the forward in force", || {
                driver.forward(ENVIRONMENT).is_some_and(|view| view.state == telo_agent_protocol::ForwardState::Forwarding)
            })
            .await;
            assert_eq!(driver.forward(ENVIRONMENT).unwrap().from, [PEER_ADDRESS]);
            assert!(world.asked.borrow().contains(&format!("https://{PEER}")));
            let namespace = fake.object(&Resource::namespaces(), None, EDGE).unwrap();
            assert_eq!(namespace["metadata"]["labels"]["pod-security.kubernetes.io/enforce"], "restricted");
            let proxy = fake.object(&Resource::deployments(), Some(EDGE), "proxy").unwrap();
            let pod = &proxy["spec"]["template"]["spec"];
            let pinned = crate::upstream_releases::upstream_releases().unwrap();
            let caddy = pinned.iter().find(|release| release.role == "deploy-proxy").unwrap();
            assert_eq!(pod["containers"][0]["image"], format!("{}@{}", caddy.repository, caddy.digest));
            assert_eq!(pod["automountServiceAccountToken"], false);
            assert_eq!(pod["containers"][0]["securityContext"]["capabilities"], json!({ "drop": ["ALL"], "add": ["NET_BIND_SERVICE"] }));
            let service = fake.object(&Resource::services(), Some(EDGE), "proxy").unwrap();
            assert_eq!(service["spec"]["ports"][0]["port"], 80);
            assert_eq!(service["spec"]["ports"][0]["targetPort"], 8080);
            let mut policies = fake.names(&Resource::network_policies(), Some(EDGE));
            policies.sort();
            assert_eq!(policies, ["deny-all", "proxy"]);
            let ingresses = fake.names(&Resource::ingresses(), Some(EDGE));
            let ingress = fake.object(&Resource::ingresses(), Some(EDGE), &ingresses[0]).unwrap();
            assert_eq!(ingress["spec"]["rules"][0]["host"], "shop.example.com");
            assert_eq!(ingress["spec"]["rules"][0]["http"]["paths"][0]["backend"]["service"], json!({ "name": "proxy", "port": { "number": 80 } }));
            let away = proxy_route(fake, "shop.example.com").unwrap();
            assert_eq!(away["handle"][0]["upstreams"], json!([{ "dial": format!("{PEER}:443") }]));

            // Back here while the other target still forwards to it: the routing layer still leads the host to the
            // proxy, which answers the peer it believes by the environment's own Service, never sending it back.
            take(&driver, &context, &moved(2, Some(deployment("dpl_aaaaaaaaaa", &first)), forward_of(1))).await;
            until("the version healthy", || healthy(&driver, "dpl_aaaaaaaaaa")).await;
            until("the peer answered here", || {
                proxy_route(fake, "shop.example.com").is_some_and(|route| route["handle"][0]["routes"][0]["match"][0]["client_ip"]["ranges"] == json!([PEER]))
            })
            .await;
            let address = fake.object(&Resource::services(), Some(APPLICATIONS), "app").unwrap()["spec"]["clusterIP"].clone();
            let both = proxy_route(fake, "shop.example.com").unwrap()["handle"][0]["routes"].clone();
            assert_eq!(both[0]["handle"][1]["upstreams"], json!([{ "dial": format!("{}:8080", address.as_str().unwrap()) }]));
            assert_eq!(both[1]["handle"][0]["upstreams"], json!([{ "dial": format!("{PEER}:443") }]));
            assert!(fake.names(&Resource::ingresses(), Some(APPLICATIONS)).is_empty());
            until("its route routed through the proxy", || view(&driver).routes.first().is_some_and(|route| route.routing == RoutingState::Routed)).await;

            // The forward goes: the environment's own route object is in force before the proxy's goes.
            fake.clear_writes();
            let absent = DesiredForward::Absent(telo_agent_protocol::AbsentForward { environment_id: ENVIRONMENT.into(), generation: 2 });
            take(&driver, &context, &moved(3, Some(deployment("dpl_aaaaaaaaaa", &first)), absent)).await;
            until("the proxy gone", || fake.object(&Resource::namespaces(), None, EDGE).is_none()).await;
            let written = writes(fake);
            let own = written.iter().position(|write| write.starts_with("PATCH") && write.contains(&format!("{APPLICATIONS}/ingresses/")));
            let gone = written.iter().position(|write| write.starts_with("DELETE") && write.contains(EDGE));
            assert!(own.is_some() && own < gone, "{written:#?}");
            until("its own route routed", || view(&driver).routes.first().is_some_and(|route| route.routing == RoutingState::Routed)).await;
            assert!(driver.forward(ENVIRONMENT).is_none());
        })
        .await;
}

#[tokio::test]
async fn the_cluster_says_where_another_target_reaches_it_once_its_edge_host_is_routed_to_the_proxy_and_answers_there() {
    let world = world(true).await;
    world.claim_edge.set(false);
    let local = LocalSet::new();
    local
        .run_until(async {
            let (driver, context) = agent(&world, AGENT_IMAGE).await;
            let fake = &world.fake;
            let host = "edge-k3.apps.example.com";
            let mut asked = desired(1, None, false);
            asked.deployments.clear();
            asked.edge_host = Some(host.into());
            take(&driver, &context, &asked).await;
            *context.edge_host.borrow_mut() = Some(host.into());
            driver.reconcile();
            // The route object, and the proxy's configuration (a Secret, applied after it).
            until("its route made", || fake.names(&Resource::ingresses(), Some(EDGE)).len() == 1 && proxy_route(fake, host).is_some()).await;
            let name = fake.names(&Resource::ingresses(), Some(EDGE)).remove(0);
            let ingress = fake.object(&Resource::ingresses(), Some(EDGE), &name).unwrap();
            assert_eq!(ingress["spec"]["rules"][0]["host"], host);
            assert_eq!(ingress["metadata"]["annotations"]["cert-manager.io/cluster-issuer"], "letsencrypt-http");
            let edge = proxy_route(fake, host).unwrap();
            assert_eq!(edge["handle"][0]["routes"][0]["handle"][0]["body"], "{http.vars.client_ip}");
            // Not said while the routing layer has not taken its route.
            sleep(Duration::from_millis(300)).await;
            assert_eq!(driver.facts().edge, None);
            assert!(!world.asked.borrow().contains(&format!("https://{host}")));
            world.claim_edge.set(true);
            let said = EdgeEndpoint { url: format!("https://{host}"), ca: None };
            until("the edge said", || driver.facts().edge.as_ref() == Some(&said)).await;
            assert!(world.asked.borrow().contains(&said.url));
            // No host minted for the target: nothing said, and nothing of the edge there.
            *context.edge_host.borrow_mut() = None;
            driver.reconcile();
            until("the edge forgotten", || driver.facts().edge.is_none() && fake.object(&Resource::namespaces(), None, EDGE).is_none()).await;
        })
        .await;
}

#[tokio::test]
async fn each_host_the_control_plane_is_answered_at_is_routed_to_its_service_in_the_agent_s_own_namespace() {
    let world = world(true).await;
    let local = LocalSet::new();
    local
        .run_until(async {
            let mut parts = parts(&world, AGENT_IMAGE).await;
            let mut config = (*parts.config).clone();
            let upstream = crate::config::Upstream::Http { host: format!("telo-control-plane.{OWN}.svc"), port: 8080 };
            config.control_plane = Some(crate::config::LocalControlPlane { upstream });
            parts.config = Rc::new(config);
            let (driver, context) = agent_of(&world, parts).await;
            let fake = &world.fake;
            let hosts = ["telo.apps.example.com", "studio.example.org"];
            *context.control_plane_hosts.borrow_mut() = Some(hosts.map(str::to_owned).to_vec());
            driver.reconcile();
            until("its route made", || fake.names(&Resource::ingresses(), Some(OWN)).len() == 1).await;
            let name = fake.names(&Resource::ingresses(), Some(OWN)).remove(0);
            assert!(name.starts_with("control-plane-"), "{name}");
            let ingress = fake.object(&Resource::ingresses(), Some(OWN), &name).unwrap();
            let rules = ingress["spec"]["rules"].as_array().unwrap();
            assert_eq!(rules.iter().map(|rule| rule["host"].as_str().unwrap()).collect::<Vec<_>>(), hosts);
            let backend = &rules[0]["http"]["paths"][0]["backend"]["service"];
            assert_eq!(backend, &json!({ "name": "telo-control-plane", "port": { "number": 8080 } }));
            assert_eq!(ingress["metadata"]["annotations"]["cert-manager.io/cluster-issuer"], "letsencrypt-http");
            until("each host's route told", || driver.facts().details.contains_key("controlPlaneRoutes")).await;
            let told = driver.facts().details["controlPlaneRoutes"].clone();
            assert!(hosts.iter().all(|host| told[*host]["routing"].is_string()), "{told}");
            // Told none, it routes none.
            *context.control_plane_hosts.borrow_mut() = Some(Vec::new());
            driver.reconcile();
            until("its route removed", || fake.names(&Resource::ingresses(), Some(OWN)).is_empty()).await;
            assert!(driver.facts().details.get("controlPlaneRoutes").is_none());
        })
        .await;
}

#[tokio::test]
async fn the_relay_leads_to_the_pod_of_the_agent_that_holds_the_lease_through_a_slice_it_owns_and_writes_only_where_it_differs() {
    let world = world(true).await;
    let local = LocalSet::new();
    local
        .run_until(async {
            let fake = &world.fake;
            let slices = Resource::endpoint_slices();
            let pod = json!({ "metadata": { "name": "telo-agent-5d4f-x1" }, "status": { "podIP": "10.244.0.7", "podIPs": [{ "ip": "10.244.0.7" }, { "ip": "fd00::7" }] } });
            fake.put(&Resource::pods(), Some(OWN), pod);
            let mut parts = parts(&world, AGENT_IMAGE).await;
            parts.pod = Some("telo-agent-5d4f-x1".into());
            let (driver, _context) = agent_of(&world, parts).await;
            let port = world.relay_port.get();
            let uid = fake.object(&Resource::services(), Some(OWN), RELAY).unwrap()["metadata"]["uid"].clone();
            let ipv4 = format!("{RELAY}-ipv4");
            // The relay Service's address is IPv4: that family's slice is made, to this pod alone, owned by the Service.
            until("the relay leads to this agent's pod", || {
                fake.object(&slices, Some(OWN), &ipv4).is_some_and(|slice| super::cluster_relay::leads_to(&slice, "10.244.0.7".parse().unwrap(), port))
            })
            .await;
            let slice = fake.object(&slices, Some(OWN), &ipv4).unwrap();
            assert_eq!(slice["metadata"]["labels"], json!({ "kubernetes.io/service-name": RELAY, "endpointslice.kubernetes.io/managed-by": "telo-agent" }));
            assert_eq!(slice["metadata"]["ownerReferences"], json!([{ "apiVersion": "v1", "kind": "Service", "name": RELAY, "uid": uid, "controller": true }]));
            assert_eq!(fake.names(&slices, Some(OWN)), [ipv4.clone()]);
            fake.clear_writes();
            driver.reconcile();
            sleep(Duration::from_millis(300)).await;
            let written: Vec<String> = fake.writes().into_iter().filter(|write| write.contains("/endpointslices")).collect();
            assert_eq!(written, Vec::<String>::new());
            // Led elsewhere, by an agent that held the Lease before: led back.
            fake.edit(&slices, Some(OWN), &ipv4, |slice| slice["endpoints"][0]["addresses"] = json!(["10.244.0.9"]));
            driver.reconcile();
            until("the relay led back", || {
                fake.object(&slices, Some(OWN), &ipv4).is_some_and(|slice| super::cluster_relay::leads_to(&slice, "10.244.0.7".parse().unwrap(), port))
            })
            .await;
            // Owned by a Service that is gone (the release was reinstalled): owned by the current one again.
            fake.edit(&slices, Some(OWN), &ipv4, |slice| slice["metadata"]["ownerReferences"][0]["uid"] = json!("uid-of-a-removed-service"));
            driver.reconcile();
            until("the slice owned by the Service", || {
                fake.object(&slices, Some(OWN), &ipv4).is_some_and(|slice| slice["metadata"]["ownerReferences"][0]["uid"] == uid)
            })
            .await;
        })
        .await;
}
