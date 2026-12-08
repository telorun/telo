//! Sessions on the kubernetes driver against `FakeCluster`: the session workloads port of a started driver, with a
//! kubelet of the test's own that places each session pod on a node and gives it an address of its own on loopback
//! (`127.0.1.<n>`, so a test speaks to the relay from a slot's address), or leaves it unschedulable; a session
//! container's pod only once its gate is let go. No Node twin.

use std::cell::Cell;
use std::collections::BTreeSet;
use std::net::SocketAddr;
use std::rc::Rc;
use std::time::Duration;

use serde_json::{json, Value};
use telo_agent_protocol::{ImageArtifact, Runtime, RuntimeArtifact};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::task::LocalSet;
use tokio::time::sleep;

use super::api::Resource;
use super::driver_tests::{agent, tear_down, until, world};
use super::fake_cluster::FakeCluster;
use super::preparation::tests::AGENT_IMAGE;
use super::routing::{Layer, Listener};
use super::driver::Kubernetes;
use super::session_objects::{image_of, slot_port, variable, CONTAINER_ROLE, FRONT, SLOT};
use super::sessions::{wildcard_route, ClusterSessions, Judged};
use super::settings::Settings;
use crate::config::SessionSettings;
use crate::sessions::{SessionWorkloads, SlotMade, SlotWanted, WorkloadError, WorkloadSeen, WorkloadSpec};

const SESSION: &str = "k3x9q2";
const NAMESPACE: &str = "telo-session-k3x9q2";
const CREATED_AT: &str = "2026-12-07T10:00:00Z";

/// The cluster's part in sessions' namespaces: each pod placed on `node-1` with an address and running, or, while
/// `unschedulable` says so, each slot pod left unplaced.
async fn session_kubelet(fake: Rc<FakeCluster>, unschedulable: Rc<Cell<bool>>) {
    session_kubelet_pulling(fake, unschedulable, Rc::new(Cell::new(true))).await;
}

/// As `session_kubelet`, the session agent's slot pod placed but its image not pulled while `pulled` says not.
async fn session_kubelet_pulling(fake: Rc<FakeCluster>, unschedulable: Rc<Cell<bool>>, pulled: Rc<Cell<bool>>) {
    let pods = Resource::pods();
    loop {
        let namespaces: Vec<String> =
            fake.names(&Resource::namespaces(), None).into_iter().filter(|name| name.starts_with("telo-session-")).collect();
        let mut used: BTreeSet<String> = BTreeSet::new();
        for namespace in &namespaces {
            for name in fake.names(&pods, Some(namespace)) {
                let address = fake.object(&pods, Some(namespace), &name).and_then(|pod| pod["status"]["podIP"].as_str().map(str::to_owned));
                used.extend(address);
            }
        }
        for namespace in &namespaces {
            for name in fake.names(&pods, Some(namespace)) {
                let Some(pod) = fake.object(&pods, Some(namespace), &name) else { continue };
                let gated = pod["spec"]["schedulingGates"].as_array().is_some_and(|gates| !gates.is_empty());
                let pulling = pod["status"]["phase"] == "Pending" && pod["spec"]["nodeName"].is_string();
                if (pod["status"]["phase"].is_string() && !(pulling && pulled.get())) || gated {
                    continue;
                }
                if name != FRONT && unschedulable.get() {
                    let status = json!({ "phase": "Pending", "conditions": [{ "type": "PodScheduled", "status": "False",
                        "reason": "Unschedulable", "message": "0/1 nodes are available: 1 Insufficient memory." }] });
                    fake.set_status(&pods, Some(namespace), &name, status);
                    continue;
                }
                fake.edit(&pods, Some(namespace), &name, |pod| pod["spec"]["nodeName"] = json!("node-1"));
                let container = match pod["metadata"]["labels"]["deploy.telo.run/role"].as_str() {
                    Some(CONTAINER_ROLE) => "container",
                    _ if name == FRONT => FRONT,
                    _ => SLOT,
                };
                let address = match pod["status"]["podIP"].as_str() {
                    Some(address) => address.to_owned(),
                    None => (10..250).map(|n| format!("127.0.1.{n}")).find(|address| !used.contains(address)).unwrap(),
                };
                used.insert(address.clone());
                if name == "agent" && !pulled.get() {
                    let waiting = json!({ "reason": "ImagePullBackOff", "message": "Back-off pulling image \"ghcr.io/telorun/releases/telo\"" });
                    let status = json!({ "phase": "Pending", "podIP": address,
                        "containerStatuses": [{ "name": container, "state": { "waiting": waiting } }] });
                    fake.set_status(&pods, Some(namespace), &name, status);
                    continue;
                }
                let status = json!({
                    "phase": "Running",
                    "podIP": address,
                    "containerStatuses": [{ "name": container, "state": { "running": { "startedAt": CREATED_AT } } }],
                });
                fake.set_status(&pods, Some(namespace), &name, status);
            }
        }
        sleep(Duration::from_millis(20)).await;
    }
}

fn runtime() -> Runtime {
    Runtime {
        telo: "0.150.0".into(),
        kernel: "node".into(),
        artifacts: vec![RuntimeArtifact::Image(ImageArtifact {
            reference: "ghcr.io/telorun/releases/telo:0.150.0".into(),
            digest: format!("sha256:{}", "d".repeat(64)),
        })],
    }
}

/// The slots a session of one app with a port 8080 and a session agent on 4100 asks for.
fn wanted(runtime: &Runtime) -> Vec<SlotWanted<'_>> {
    vec![
        SlotWanted { name: "app-shop".into(), runtime, ports: vec![8080, 61_010], engine: true },
        SlotWanted { name: "agent".into(), runtime, ports: vec![4100], engine: false },
    ]
}

/// The slots, once every one of them is placed.
async fn placed(sessions: &ClusterSessions, session: &crate::driver::Session, runtime: &Runtime) -> std::collections::BTreeMap<String, crate::sessions::SlotAt> {
    placed_in(sessions, session, SESSION, runtime).await
}

async fn placed_in(
    sessions: &ClusterSessions,
    session: &crate::driver::Session,
    id: &str,
    runtime: &Runtime,
) -> std::collections::BTreeMap<String, crate::sessions::SlotAt> {
    let wanted = wanted(runtime);
    for _ in 0..500 {
        match sessions.slots(session, id, &wanted).await {
            Ok(Some(made)) => {
                let at: std::collections::BTreeMap<_, _> = made
                    .iter()
                    .filter_map(|(name, made)| match made {
                        SlotMade::At(at) => Some((name.clone(), at.clone())),
                        SlotMade::Pending(_) => None,
                        SlotMade::Failed(error) => panic!("slot {name} failed: {error:?}"),
                    })
                    .collect();
                if at.len() == wanted.len() {
                    return at;
                }
                sleep(Duration::from_millis(20)).await;
            }
            Ok(None) => panic!("a cluster runs every slot in a pod of its own"),
            Err(WorkloadError::Unavailable(_)) => sleep(Duration::from_millis(20)).await,
            Err(error) => panic!("the slots are refused: {error:?}"),
        }
    }
    panic!("the slots were not placed within 10 seconds");
}

fn pod(fake: &FakeCluster, name: &str) -> Value {
    fake.object(&Resource::pods(), Some(NAMESPACE), name).unwrap_or_else(|| panic!("pod {name} is there"))
}

#[tokio::test]
async fn a_session_whose_namespace_another_install_owns_fails_naming_both() {
    let world = world(true).await;
    let foreign = json!({ "metadata": { "name": NAMESPACE, "labels": { "deploy.telo.run/install": "acme-app" } } });
    world.fake.put(&Resource::namespaces(), None, foreign);
    LocalSet::new()
        .run_until(async {
            let (driver, _) = agent(&world, AGENT_IMAGE).await;
            until("the network check passed", || matches!(driver.gate(), super::driver::Gate::Passed(_))).await;
            let sessions = ClusterSessions(Rc::downgrade(&driver));
            let spec = WorkloadSpec { session_id: SESSION, created_at: CREATED_AT, token: "front-token" };
            let Err(WorkloadError::Refused(why)) = sessions.start(&spec).await else { panic!("the session is refused") };
            for named in [NAMESPACE, "acme-app", "namespacePrefix"] {
                assert!(why.contains(named), "{named}: {why}");
            }
            assert!(world.fake.names(&Resource::pods(), Some(NAMESPACE)).is_empty());
        })
        .await;
}

#[tokio::test]
async fn a_session_is_its_namespace_claim_front_and_slots_and_a_restarted_agent_adopts_it() {
    let world = world(true).await;
    let runtime = runtime();
    let local = LocalSet::new();
    let (at, session) = local
        .run_until(async {
            let (driver, context) = agent(&world, AGENT_IMAGE).await;
            tokio::task::spawn_local(session_kubelet(Rc::clone(&world.fake), Rc::new(Cell::new(false))));
            until("the network check passed", || matches!(driver.gate(), super::driver::Gate::Passed(_))).await;
            let sessions = ClusterSessions(Rc::downgrade(&driver));
            let spec = WorkloadSpec { session_id: SESSION, created_at: CREATED_AT, token: "front-token" };
            let front = sessions.start(&spec).await.unwrap();
            assert_eq!((front.session.to_string(), front.control.port()), ("127.0.1.10:61001".to_owned(), 61_002));
            let fake = &world.fake;
            let namespace = fake.object(&Resource::namespaces(), None, NAMESPACE).unwrap();
            let labels = &namespace["metadata"]["labels"];
            let pair = (labels["deploy.telo.run/role"].as_str(), labels["pod-security.kubernetes.io/enforce"].as_str());
            assert_eq!(pair, (Some("session"), Some("restricted")));
            assert_eq!(labels["deploy.telo.run/install"], "acme");
            let claim = fake.object(&Resource::persistent_volume_claims(), Some(NAMESPACE), "storage").unwrap();
            assert_eq!(claim["spec"]["accessModes"], json!(["ReadWriteOnce"]));
            assert_eq!(claim["spec"]["resources"]["requests"]["storage"], "10Gi");
            let mut policies = fake.names(&Resource::network_policies(), Some(NAMESPACE));
            policies.sort();
            assert_eq!(policies, ["containers", "deny-all", "engine", "front", "routed", "slots"]);
            // Once its agent's slot is wanted, the front reaches the agent's port there, and nothing else does.
            let front_pod = pod(fake, FRONT);
            assert_eq!(image_of(&front_pod, FRONT, false), Some(AGENT_IMAGE));
            assert_eq!(variable(&front_pod, FRONT, "TELO_FRONT_TOKEN"), Some("front-token"));
            assert_eq!(front_pod["spec"]["restartPolicy"], "Never");
            assert_eq!(front_pod["spec"]["securityContext"]["runAsUser"], 1000);
            assert_eq!(sessions.seen(SESSION).await.unwrap(), WorkloadSeen::Running);

            let at = placed(&sessions, &context.session, &runtime).await;
            let shop = pod(fake, "app-shop");
            let image = format!("ghcr.io/telorun/releases/telo@sha256:{}", "d".repeat(64));
            assert_eq!(image_of(&shop, SLOT, false), Some(image.as_str()));
            // Its supervisor is the front's, and it runs where the claim is.
            assert_eq!(image_of(&shop, "supervisor", true), Some(AGENT_IMAGE));
            let affinity = &shop["spec"]["affinity"]["podAffinity"]["requiredDuringSchedulingIgnoredDuringExecution"][0];
            assert_eq!(affinity["labelSelector"]["matchLabels"]["deploy.telo.run/role"], "session-front");
            assert_eq!(shop["metadata"]["labels"]["deploy.telo.run/slot"], "app-shop");
            assert_eq!(at["app-shop"].address.port(), slot_port(&shop).unwrap());
            assert_eq!(Some(at["app-shop"].token.as_str()), variable(&shop, SLOT, "TELO_SUPERVISOR_TOKEN"));
            assert!(at.contains_key("agent"));
            let tried = fake.object(&Resource::network_policies(), Some(NAMESPACE), "agent").unwrap();
            assert_eq!(tried["spec"]["podSelector"]["matchLabels"]["deploy.telo.run/slot"], "agent");
            assert_eq!(tried["spec"]["ingress"], json!([{ "from": [{ "podSelector": { "matchLabels": { "deploy.telo.run/role": "session-front" } } }],
                "ports": [{ "protocol": "TCP", "port": 4100 }] }]));
            let front_out = &fake.object(&Resource::network_policies(), Some(NAMESPACE), FRONT).unwrap()["spec"]["egress"][1];
            assert_eq!(front_out["ports"], json!([{ "protocol": "TCP", "port": 4100 }]));
            // The router reaches the front's session port and what runs listen on for a host, never a debug stream.
            let routed = fake.object(&Resource::network_policies(), Some(NAMESPACE), "routed").unwrap();
            let ports: Vec<u64> =
                routed["spec"]["ingress"][0]["ports"].as_array().unwrap().iter().map(|port| port["port"].as_u64().unwrap()).collect();
            assert_eq!(ports, [4100, 8080, 61_001]);
            (at, Rc::clone(&context.session))
        })
        .await;
    // The agent ends; another takes over the same cluster, finds the session as it runs and writes nothing of it.
    drop(local);
    let local = LocalSet::new();
    local
        .run_until(async {
            let (driver, _) = agent(&world, AGENT_IMAGE).await;
            tokio::task::spawn_local(session_kubelet(Rc::clone(&world.fake), Rc::new(Cell::new(false))));
            until("the network check passed again", || matches!(driver.gate(), super::driver::Gate::Passed(_))).await;
            world.fake.clear_writes();
            let sessions = ClusterSessions(Rc::downgrade(&driver));
            assert_eq!(sessions.seen(SESSION).await.unwrap(), WorkloadSeen::Running);
            assert_eq!(placed(&sessions, &session, &runtime).await, at);
            let written: Vec<String> = world.fake.writes().into_iter().filter(|write| write.contains(NAMESPACE)).collect();
            assert!(written.is_empty(), "an adopting agent wrote {written:?}");

            // The front's lifetime is over: it ended with status 3.
            let ended = json!({ "phase": "Failed", "containerStatuses": [{ "name": FRONT, "state": { "terminated": { "exitCode": 3 } } }] });
            world.fake.set_status(&Resource::pods(), Some(NAMESPACE), FRONT, ended);
            let mut seen = WorkloadSeen::Running;
            for _ in 0..250 {
                seen = sessions.seen(SESSION).await.unwrap();
                if seen != WorkloadSeen::Running {
                    break;
                }
                sleep(Duration::from_millis(20)).await;
            }
            assert_eq!(seen, WorkloadSeen::Ended(Some(3)));

            // Stopped, its pods go and its storage stays; removed, nothing of it is left.
            sessions.stop(SESSION).await.unwrap();
            assert!(world.fake.names(&Resource::pods(), Some(NAMESPACE)).is_empty());
            assert!(world.fake.object(&Resource::persistent_volume_claims(), Some(NAMESPACE), "storage").is_some());
            assert_eq!(sessions.seen(SESSION).await.unwrap(), WorkloadSeen::Missing);
            sessions.remove(SESSION).await.unwrap();
            assert!(world.fake.object(&Resource::namespaces(), None, NAMESPACE).is_none());
        })
        .await;
}

#[tokio::test]
async fn a_slot_that_cannot_be_placed_on_the_claim_s_node_is_told_with_the_node_and_what_it_asks() {
    let world = world(true).await;
    let local = LocalSet::new();
    local.run_until(async {
        let (driver, context) = agent(&world, AGENT_IMAGE).await;
        tokio::task::spawn_local(session_kubelet(Rc::clone(&world.fake), Rc::new(Cell::new(true))));
        until("the network check passed", || matches!(driver.gate(), super::driver::Gate::Passed(_))).await;
        let sessions = ClusterSessions(Rc::downgrade(&driver));
        let spec = WorkloadSpec { session_id: SESSION, created_at: CREATED_AT, token: "front-token" };
        sessions.start(&spec).await.unwrap();
        let runtime = runtime();
        let wanted = wanted(&runtime);
        let mut said = String::new();
        for _ in 0..500 {
            match sessions.slots(&context.session, SESSION, &wanted).await {
                Ok(Some(made)) => match made.get("app-shop") {
                    Some(SlotMade::Failed(WorkloadError::Unavailable(why))) if why.contains("cannot be placed") => {
                        said = why.clone();
                        break;
                    }
                    _ => sleep(Duration::from_millis(20)).await,
                },
                Err(WorkloadError::Unavailable(_)) => sleep(Duration::from_millis(20)).await,
                other => panic!("the slots are not unplaced: {other:?}"),
            }
        }
        assert_eq!(
            said,
            "Its app shop's pod app-shop cannot be placed on node node-1, where the session's storage is: 0/1 nodes are \
             available: 1 Insufficient memory. It asks 960 MiB and 375 millicores."
        );
    })
    .await;
}

#[tokio::test]
async fn an_agent_slot_whose_image_is_not_pulled_fails_alone_and_is_had_once_it_is_with_nobody_asking() {
    let world = world(true).await;
    let local = LocalSet::new();
    local
        .run_until(async {
            let (driver, context) = agent(&world, AGENT_IMAGE).await;
            let pulled = Rc::new(Cell::new(false));
            tokio::task::spawn_local(session_kubelet_pulling(Rc::clone(&world.fake), Rc::new(Cell::new(false)), Rc::clone(&pulled)));
            until("the network check passed", || matches!(driver.gate(), super::driver::Gate::Passed(_))).await;
            let sessions = ClusterSessions(Rc::downgrade(&driver));
            let spec = WorkloadSpec { session_id: SESSION, created_at: CREATED_AT, token: "front-token" };
            sessions.start(&spec).await.unwrap();
            let runtime = runtime();
            let wanted = wanted(&runtime);
            let look = async || sessions.slots(&context.session, SESSION, &wanted).await.unwrap().unwrap();
            // The app's slot is had; the agent's alone cannot start, and says why.
            let mut made = look().await;
            for _ in 0..500 {
                if matches!(made.get("agent"), Some(SlotMade::Failed(_))) && matches!(made.get("app-shop"), Some(SlotMade::At(_))) {
                    break;
                }
                sleep(Duration::from_millis(20)).await;
                made = look().await;
            }
            assert!(matches!(made.get("app-shop"), Some(SlotMade::At(_))), "{made:?}");
            assert_eq!(
                made.get("agent"),
                Some(&SlotMade::Failed(WorkloadError::Unavailable(
                    "Its session agent's pod agent cannot start: ImagePullBackOff (Back-off pulling image \"ghcr.io/telorun/releases/telo\")".into()
                )))
            );
            // The image is pulled: the same pod is had at the next look.
            pulled.set(true);
            for _ in 0..500 {
                made = look().await;
                if matches!(made.get("agent"), Some(SlotMade::At(_))) {
                    break;
                }
                sleep(Duration::from_millis(20)).await;
            }
            assert!(made.values().all(|made| matches!(made, SlotMade::At(_))), "{made:?}");
        })
        .await;
}

#[tokio::test]
async fn a_session_s_namespace_goes_with_a_teardown_its_claim_and_all() {
    let mut world = world(true).await;
    let local = LocalSet::new();
    local.run_until(async {
        let (driver, _) = agent(&world, AGENT_IMAGE).await;
        tokio::task::spawn_local(session_kubelet(Rc::clone(&world.fake), Rc::new(Cell::new(false))));
        until("the network check passed", || matches!(driver.gate(), super::driver::Gate::Passed(_))).await;
        let sessions = ClusterSessions(Rc::downgrade(&driver));
        let spec = WorkloadSpec { session_id: SESSION, created_at: CREATED_AT, token: "front-token" };
        sessions.start(&spec).await.unwrap();
    })
    .await;
    // A teardown without purge keeps environments' claims, never a session's.
    drop(local);
    let lock = world.lock.take().unwrap();
    tear_down(&world, lock, false).await;
    assert!(world.fake.object(&Resource::namespaces(), None, NAMESPACE).is_none());
}

/// What the relay answers a request from `from`, with `token` as its bearer: the status and the body.
async fn relayed(relay: SocketAddr, from: &str, method: &str, path: &str, token: Option<&str>, body: Option<&str>) -> (u16, String) {
    let socket = tokio::net::TcpSocket::new_v4().unwrap();
    socket.bind(SocketAddr::new(from.parse().unwrap(), 0)).unwrap();
    let mut stream = socket.connect(relay).await.unwrap();
    let mut request = format!("{method} {path} HTTP/1.1\r\nHost: relay\r\nConnection: close\r\n");
    if let Some(token) = token {
        request.push_str(&format!("Authorization: Bearer {token}\r\n"));
    }
    let body = body.unwrap_or_default();
    request.push_str(&format!("Content-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}", body.len()));
    stream.write_all(request.as_bytes()).await.unwrap();
    let mut answer = Vec::new();
    stream.read_to_end(&mut answer).await.unwrap();
    let answer = String::from_utf8_lossy(&answer).into_owned();
    let status = answer.split(' ').nth(1).and_then(|status| status.parse().ok()).unwrap_or(0);
    let body = answer.split_once("\r\n\r\n").map(|(_, body)| body.to_owned()).unwrap_or_default();
    (status, body)
}

/// A pod's address, as the kubelet gave it.
fn address(fake: &FakeCluster, namespace: &str, name: &str) -> String {
    let pod = fake.object(&Resource::pods(), Some(namespace), name).unwrap();
    pod["status"]["podIP"].as_str().unwrap().to_owned()
}

/// The engine's address and token the runs of `id` are given.
fn engine_values(driver: &Kubernetes, id: &str) -> (String, String) {
    let values: std::collections::BTreeMap<String, String> = driver.container_values(id).into_iter().collect();
    (values["TELO_HOST_CONTAINER_ENGINE_URL"].clone(), values["TELO_HOST_CONTAINER_ENGINE_TOKEN"].clone())
}

fn containers_on(driver: &Kubernetes) {
    let containers = Some(telo_agent_protocol::SessionContainers { max: 2 });
    *driver.session_settings.borrow_mut() = Some(SessionSettings { containers, ..SessionSettings::default() });
}

#[tokio::test]
async fn a_session_s_engine_is_answered_on_the_relay_to_its_app_slots_alone_and_again_after_a_restart() {
    const OTHER: &str = "b7m2p4";
    let world = world(true).await;
    let runtime = runtime();
    let local = LocalSet::new();
    let token = local
        .run_until(async {
            let (driver, context) = agent(&world, AGENT_IMAGE).await;
            containers_on(&driver);
            tokio::task::spawn_local(session_kubelet(Rc::clone(&world.fake), Rc::new(Cell::new(false))));
            until("the network check passed", || matches!(driver.gate(), super::driver::Gate::Passed(_))).await;
            let sessions = ClusterSessions(Rc::downgrade(&driver));
            for (id, token) in [(SESSION, "front-a"), (OTHER, "front-b")] {
                sessions.start(&WorkloadSpec { session_id: id, created_at: CREATED_AT, token }).await.unwrap();
                placed_in(&sessions, &context.session, id, &runtime).await;
            }
            let relay: SocketAddr = format!("127.0.0.1:{}", driver.relay.target_port).parse().unwrap();
            let (url, token) = engine_values(&driver, SESSION);
            assert_eq!(url, format!("tcp://{relay}"));
            let fake = &world.fake;
            let (shop, agent_slot) = (address(fake, NAMESPACE, "app-shop"), address(fake, NAMESPACE, "agent"));
            let other_shop = address(fake, "telo-session-b7m2p4", "app-shop");
            // The app's slot is its session's engine's; with no token, the engine's own refusal.
            assert_eq!(relayed(relay, &shop, "GET", "/v1.41/_ping", Some(&token), None).await, (200, "OK".to_owned()));
            assert_eq!(relayed(relay, &shop, "GET", "/v1.41/_ping", None, None).await.0, 401);
            assert_eq!(relayed(relay, &shop, "GET", "/admitted", Some(&token), None).await.0, 403);
            // The session agent's slot, and another session's app presenting this session's token.
            assert_eq!(relayed(relay, &agent_slot, "GET", "/v1.41/_ping", Some(&token), None).await.0, 403);
            assert_eq!(relayed(relay, &other_shop, "GET", "/v1.41/_ping", Some(&token), None).await.0, 403);
            assert_eq!(relayed(relay, "127.0.1.249", "GET", "/v1.41/_ping", Some(&token), None).await.0, 503);

            // A name or root is refused naming User; a numeric user's container is a gated pod, started.
            let root = r#"{"Image":"postgres:16","User":"postgres"}"#;
            let refused = relayed(relay, &shop, "POST", "/v1.41/containers/create", Some(&token), Some(root)).await;
            let said = "User postgres is a name or root: a session container on this target runs as a numeric user other than 0, such as \"999\" or \"999:999\"; leave User out to run as 1000.";
            assert_eq!((refused.0, serde_json::from_str::<Value>(&refused.1).unwrap()), (400, json!({ "message": said })));
            let body = r#"{"Image":"postgres:16","User":"999","ExposedPorts":{"5432/tcp":{}},"HostConfig":{"PortBindings":{"5432/tcp":[{"HostIp":"127.0.0.1"}]}}}"#;
            let created = relayed(relay, &shop, "POST", "/v1.41/containers/create", Some(&token), Some(body)).await;
            assert_eq!(created.0, 201, "{}", created.1);
            let id = serde_json::from_str::<Value>(&created.1).unwrap()["Id"].as_str().unwrap().to_owned();
            let made = pod(fake, &id);
            assert_eq!(made["spec"]["securityContext"]["runAsUser"], 999);
            assert_eq!(made["spec"]["schedulingGates"], json!([{ "name": "deploy.telo.run/started" }]));
            let started = relayed(relay, &shop, "POST", &format!("/v1.41/containers/{id}/start"), Some(&token), None).await;
            assert_eq!(started.0, 204, "{}", started.1);
            let inspected = relayed(relay, &shop, "GET", &format!("/v1.41/containers/{id}/json"), Some(&token), None).await;
            let inspected: Value = serde_json::from_str(&inspected.1).unwrap();
            let at = address(fake, NAMESPACE, &id);
            assert_eq!(inspected["NetworkSettings"]["Ports"]["5432/tcp"], json!([{ "HostIp": at, "HostPort": "5432" }]));
            token
        })
        .await;
    // Another agent answers the same token from the ledger, writing nothing of it.
    drop(local);
    let local = LocalSet::new();
    local
        .run_until(async {
            let (driver, context) = agent(&world, AGENT_IMAGE).await;
            containers_on(&driver);
            tokio::task::spawn_local(session_kubelet(Rc::clone(&world.fake), Rc::new(Cell::new(false))));
            until("the network check passed again", || matches!(driver.gate(), super::driver::Gate::Passed(_))).await;
            world.fake.clear_writes();
            let sessions = ClusterSessions(Rc::downgrade(&driver));
            placed(&sessions, &context.session, &runtime).await;
            assert_eq!(engine_values(&driver, SESSION).1, token);
            let relay: SocketAddr = format!("127.0.0.1:{}", driver.relay.target_port).parse().unwrap();
            let shop = address(&world.fake, NAMESPACE, "app-shop");
            assert_eq!(relayed(relay, &shop, "GET", "/v1.41/_ping", Some(&token), None).await, (200, "OK".to_owned()));
            let written: Vec<String> =
                world.fake.writes().into_iter().filter(|write| write.contains(NAMESPACE) || write.contains("/secrets")).collect();
            assert!(written.is_empty(), "an adopting agent wrote {written:?}");
        })
        .await;
}

fn settings(text: &str) -> Settings {
    Settings::of(&crate::config::Config::load(Some(text)).unwrap()).unwrap()
}

#[test]
fn session_hosts_are_taken_where_the_routing_layer_routes_their_wildcard_without_a_certificate_per_host() {
    let ingress = Layer::Ingress { class: Some("nginx".into()) };
    let judged = |text: &str, layer: &Layer, base: &str, pins: bool, covers: Option<bool>| {
        let judged = Judged { pins, tls_covers: covers, environment_routes: false, gateway_listeners: None };
        wildcard_route(&settings(text), layer, base, &judged)
    };
    // On a Gateway, by its listeners: one answering every host below the base over TLS.
    let gateway = Layer::Gateway { version: "v1".into(), name: "public".into(), namespace: "gateway-system".into() };
    let listener = |protocol: &str, hostname: Option<&str>| Listener { protocol: protocol.into(), hostname: hostname.map(str::to_owned) };
    let on_gateway = |listeners: Result<Vec<Listener>, String>| {
        let judged = Judged { pins: false, tls_covers: None, environment_routes: false, gateway_listeners: Some(&listeners) };
        wildcard_route(&settings("{}"), &gateway, "apps.example.com", &judged)
    };
    let held = "certificates held outside Telo (Gateway gateway-system/public)";
    for hostname in [None, Some("*.apps.example.com"), Some("*.example.com")] {
        assert_eq!(on_gateway(Ok(vec![listener("HTTP", None), listener("HTTPS", hostname)])).unwrap(), held);
    }
    // The Gateway the chart makes listens on HTTP alone; an HTTPS listener of another domain covers nothing here.
    for listeners in [vec![listener("HTTP", None)], vec![listener("HTTPS", Some("*.other.example.org"))], vec![listener("HTTPS", Some("www.apps.example.com"))]] {
        assert_eq!(
            on_gateway(Ok(listeners)).unwrap_err(),
            "Gateway gateway-system/public has no HTTPS listener for *.apps.example.com, so a session host would be answered \
             without TLS. Give it one whose hostname is *.apps.example.com or none, holding a certificate for \
             *.apps.example.com. The Gateway the telo-agent chart makes (gateway.create) listens on HTTP alone: make the \
             Gateway yourself and name it with gateway.name and gateway.namespace."
        );
    }
    assert_eq!(
        on_gateway(Err("Gateway gateway-system/public is not there".into())).unwrap_err(),
        "Gateway gateway-system/public is not there, so whether it answers *.apps.example.com over TLS is not known."
    );
    assert_eq!(judged("{}", &gateway, "apps.example.com", false, None).unwrap_err(), "Gateway gateway-system/public has not been read yet.");
    let external = "kubernetes: { certificates: { external: true }, routing: { ingressTlsSecret: telo-wildcard } }";
    assert_eq!(judged(external, &ingress, "apps.example.com", false, Some(true)).unwrap(), "certificates held outside Telo");
    assert_eq!(
        judged(external, &ingress, "apps.example.com", false, Some(false)).unwrap_err(),
        "routing.ingressTlsSecret telo-wildcard holds no certificate for *.apps.example.com. Put a wildcard certificate for \
         *.apps.example.com in it, or set certificates.dns01Issuer in the telo-agent chart's values."
    );
    let dns = "kubernetes: { certificates: { dns01Issuer: letsencrypt-dns } }";
    assert_eq!(judged(dns, &ingress, "apps.example.com", false, None).unwrap(), "wildcard *.apps.example.com");
    let http = "kubernetes: { certificates: { http01Issuer: letsencrypt-http } }";
    assert_eq!(
        judged(http, &ingress, "apps.example.com", false, None).unwrap_err(),
        "apps.example.com gets certificates per host (HTTP-01). Give *.apps.example.com a wildcard certificate: set \
         certificates.dns01Issuer in the telo-agent chart's values, or certificates.external with routing.ingressTlsSecret \
         naming a Secret that holds one."
    );
    let internal = "kubernetes: { certificates: { internalIssuer: telo-internal-ca } }";
    assert_eq!(judged(internal, &ingress, "lab.internal", false, None).unwrap(), "this cluster's issuer certificates.internalIssuer for lab.internal");
    assert!(judged(internal, &ingress, "lab.internal", true, None).unwrap_err().starts_with("The control plane's address is verified by an authority its clients pin"));
    assert_eq!(
        judged("{}", &ingress, "lab.internal", false, None).unwrap_err(),
        "No public authority vouches for lab.internal, and certificates.internalIssuer names no issuer. Set \
         certificates.internalIssuer in the telo-agent chart's values, or certificates.external with routing.ingressTlsSecret."
    );
    assert_eq!(
        judged(dns, &Layer::None, "apps.example.com", false, None).unwrap_err(),
        "routing.mode is none: nothing routes this cluster's hosts. Set routing.mode in the telo-agent chart's values."
    );
    let routed_here = Judged { pins: false, tls_covers: None, environment_routes: true, gateway_listeners: None };
    assert!(wildcard_route(&settings(dns), &ingress, "apps.example.com", &routed_here).unwrap_err().contains("routes *.apps.example.com itself"));
}
