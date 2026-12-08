//! The driver's parts against a real cluster, through `kubectl proxy`: run with `TELO_REQUIRE_KUBERNETES_TESTS=1`
//! (the proxy's address in `TELO_KUBERNETES_TEST_API`, `http://127.0.0.1:8001` without it), on kind or any cluster
//! of 1.30 or newer. Everything is made under a machine id and namespaces of the test's own, and removed. The
//! closure store's, the volume's and the session's tests also take the agent's image by digest in `TELO_KUBERNETES_TEST_AGENT_IMAGE`, which the
//! cluster can pull; the output test pulls `busybox`, the proxy's the pinned Caddy. The proxy's account binds a ClusterRole of the test's own, with
//! no rules, to the ServiceAccount `default` of `default` in each namespace the applier sets up. No Node twin.

use std::rc::Rc;
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};

use super::api::{Cluster, Endpoint, LogAsked, Resource, Token};
use super::apply::{Applier, Converged};
use super::bindings::{Bindings, Subject, BINDING};
use super::checks;
use super::closure_objects;
use super::nodes;
use super::settings::Settings;
use super::lease::{Lease, Lost, Timing};
use super::secret_store::SecretStore;
use super::watches::WatchConnections;
use crate::driver::Faults;

const REQUIRED: &str = "TELO_REQUIRE_KUBERNETES_TESTS";

fn cluster() -> Option<Rc<Cluster>> {
    if !std::env::var(REQUIRED).is_ok_and(|value| value == "1") {
        eprintln!("skipped: {REQUIRED}=1 runs the tests against a real cluster, through kubectl proxy");
        return None;
    }
    let base = std::env::var("TELO_KUBERNETES_TEST_API").unwrap_or_else(|_| "http://127.0.0.1:8001".to_owned());
    Some(Rc::new(Cluster::new(Endpoint { base, token: Token::None, tls: None })))
}

fn unique(prefix: &str) -> String {
    let mut bytes = [0u8; 4];
    aws_lc_rs::rand::fill(&mut bytes).unwrap();
    let hex: String = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
    format!("{prefix}{hex}")
}

async fn until(what: &str, done: impl AsyncFn() -> bool) {
    for _ in 0..600 {
        if done().await {
            return;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("{what} did not come about within a minute");
}

fn cluster_roles() -> Resource {
    Resource::new("rbac.authorization.k8s.io/v1", "ClusterRole", "clusterroles", false)
}

/// An applier of `machine`'s, binding a ClusterRole of its own in each namespace it sets up.
async fn applier(cluster: &Rc<Cluster>, machine: &str) -> Rc<Applier> {
    let role = format!("{machine}-namespace");
    let made = json!({ "apiVersion": "rbac.authorization.k8s.io/v1", "kind": "ClusterRole", "metadata": { "name": role }, "rules": [] });
    cluster.create(&cluster_roles(), None, &made).await.unwrap();
    let subject = Subject { namespace: "default".into(), name: "default".into() };
    let bindings = Bindings::new(Rc::clone(cluster), subject, &role, Some(machine), |_| true);
    Applier::new(Rc::clone(cluster), machine, WatchConnections::new(cluster), bindings, vec![Resource::namespaces()])
}

/// Another start's applier, of the role made before.
fn applier_again(cluster: &Rc<Cluster>, machine: &str) -> Rc<Applier> {
    let subject = Subject { namespace: "default".into(), name: "default".into() };
    let bindings = Bindings::new(Rc::clone(cluster), subject, &format!("{machine}-namespace"), Some(machine), |_| true);
    Applier::new(Rc::clone(cluster), machine, WatchConnections::new(cluster), bindings, vec![Resource::namespaces()])
}

async fn forget_role(cluster: &Cluster, machine: &str) {
    cluster.delete(&cluster_roles(), None, &format!("{machine}-namespace"), None).await.unwrap();
}

fn version_of(object: &Option<Value>) -> String {
    object.as_ref().unwrap()["metadata"]["resourceVersion"].as_str().unwrap().to_owned()
}

#[tokio::test]
async fn a_real_cluster_is_written_to_only_where_objects_drifted() {
    let Some(cluster) = cluster() else { return };
    tokio::task::LocalSet::new()
        .run_until(async {
            let machine = unique("e2e");
            let namespace = format!("{machine}-app");
            let kinds = vec![Resource::deployments(), Resource::services()];
            let applier = applier(&cluster, &machine).await;
            let _watching = applier.watch();
            let objects = vec![
                (Resource::namespaces(), json!({ "apiVersion": "v1", "kind": "Namespace", "metadata": { "name": namespace } })),
                (
                    Resource::deployments(),
                    json!({ "apiVersion": "apps/v1", "kind": "Deployment", "metadata": { "name": "app", "namespace": namespace }, "spec": {
                        "replicas": 0,
                        "selector": { "matchLabels": { "app": "a" } },
                        "template": { "metadata": { "labels": { "app": "a" } }, "spec": { "containers": [{ "name": "a", "image": "registry.k8s.io/pause:3.10" }] } },
                    } }),
                ),
                (
                    Resource::services(),
                    json!({ "apiVersion": "v1", "kind": "Service", "metadata": { "name": "app", "namespace": namespace }, "spec": { "selector": { "app": "a" }, "ports": [{ "port": 8080 }] } }),
                ),
            ];
            assert_eq!(applier.want("app", &kinds, objects.clone()).await.unwrap().applied, 3);
            // The namespace holds the agent's binding of its role, made before anything in it.
            let binding = cluster.read(&Resource::role_bindings(), Some(&namespace), BINDING).await.unwrap().unwrap();
            assert_eq!(binding["roleRef"]["name"], format!("{machine}-namespace"));
            let (deployments, services) = (Resource::deployments(), Resource::services());
            let deployment = || cluster.read(&deployments, Some(&namespace), "app");
            let service = || cluster.read(&services, Some(&namespace), "app");
            let before = (version_of(&deployment().await.unwrap()), version_of(&service().await.unwrap()));
            for _ in 0..3 {
                assert_eq!(applier.want("app", &kinds, objects.clone()).await.unwrap(), Converged::default());
            }
            tokio::time::sleep(Duration::from_secs(2)).await;
            let after = (version_of(&deployment().await.unwrap()), version_of(&service().await.unwrap()));
            assert_eq!(before, after, "an idle cluster was written to");
            cluster.delete(&Resource::services(), Some(&namespace), "app", None).await.unwrap();
            until("the Service applied again", async || service().await.unwrap().is_some()).await;
            let mut taken = deployment().await.unwrap().unwrap();
            taken["spec"]["replicas"] = json!(2);
            cluster.replace(&Resource::deployments(), Some(&namespace), &taken).await.unwrap();
            until("the Deployment applied again", async || deployment().await.unwrap().unwrap()["spec"]["replicas"] == 0).await;
            // The binding deleted is put back at the next refusal; here, at the next set-up of another start.
            cluster.delete(&Resource::role_bindings(), Some(&namespace), BINDING, None).await.unwrap();
            drop(_watching);
            let started = applier_again(&cluster, &machine);
            let _watching = started.watch();
            started.want("app", &kinds, objects.clone()).await.unwrap();
            assert!(cluster.read(&Resource::role_bindings(), Some(&namespace), BINDING).await.unwrap().is_some());
            started.forget("app").await.unwrap();
            forget_role(&cluster, &machine).await;
        })
        .await;
}

#[tokio::test]
async fn a_real_clusters_secrets_keep_documents_whole_and_refuse_a_stale_writer() {
    let Some(cluster) = cluster() else { return };
    let namespace = unique("e2e-state-");
    let machine = unique("e2e");
    let store = SecretStore::open(Rc::clone(&cluster), &namespace, &machine, "acme", Faults::default()).await.unwrap();
    let large: Vec<u8> = (0..5 * 1024 * 1024).map(|at: usize| (at.wrapping_mul(2_654_435_761) >> 13) as u8).collect();
    store.write("environments", "env_0000000000000001", &large).await.unwrap();
    assert_eq!(store.read("environments", "env_0000000000000001").await.unwrap().unwrap(), large);
    let holder = SecretStore::open(Rc::clone(&cluster), &namespace, &machine, "acme", Faults::default()).await.unwrap();
    holder.write("environments", "env_0000000000000001", b"{}").await.unwrap();
    assert!(store.write("environments", "env_0000000000000001", b"[]").await.is_err());
    assert_eq!(holder.ids("environments").await.unwrap(), vec!["env_0000000000000001".to_owned()]);
    holder.remove("environments", "env_0000000000000001").await.unwrap();
    cluster.delete(&Resource::namespaces(), None, &namespace, None).await.unwrap();
}

#[tokio::test]
async fn a_real_clusters_lease_is_held_by_one_agent_and_taken_once_let_go_of() {
    let Some(cluster) = cluster() else { return };
    let namespace = unique("e2e-lease-");
    let base = std::env::var("TELO_KUBERNETES_TEST_API").unwrap_or_else(|_| "http://127.0.0.1:8001".to_owned());
    let endpoint = || Endpoint { base: base.clone(), token: Token::None, tls: None };
    let made = json!({ "apiVersion": "v1", "kind": "Namespace", "metadata": { "name": namespace } });
    cluster.create(&Resource::namespaces(), None, &made).await.unwrap();
    let lost: Lost = Arc::new(|why: &str| panic!("the Lease was lost: {why}"));
    let timing = Timing { duration: Duration::from_secs(3), renew_deadline: Duration::from_secs(2), retry: Duration::from_millis(500) };
    let lease = |holder: &str| Lease {
        namespace: namespace.clone(),
        holder: holder.to_owned(),
        machine: None,
        timing,
        lost: Arc::clone(&lost),
    };
    let first = lease("a").take(endpoint(), true).await.unwrap().unwrap();
    tokio::time::sleep(timing.duration * 2).await;
    assert!(lease("b").take(endpoint(), false).await.unwrap().is_none(), "taken while it was renewed");
    drop(first);
    let second = tokio::time::timeout(timing.duration, lease("b").take(endpoint(), true)).await;
    drop(second.expect("taken once let go of").unwrap().unwrap());
    cluster.delete(&Resource::namespaces(), None, &namespace, None).await.unwrap();
}

#[tokio::test]
async fn a_real_clusters_closure_store_binds_its_claim_and_answers() {
    let Some(cluster) = cluster() else { return };
    let Ok(image) = std::env::var("TELO_KUBERNETES_TEST_AGENT_IMAGE") else {
        panic!("{REQUIRED}=1 runs the closure store with the agent's image named in TELO_KUBERNETES_TEST_AGENT_IMAGE");
    };
    tokio::task::LocalSet::new()
        .run_until(async {
            let machine = unique("e2e");
            let text = format!(
                "kubernetes: {{ namespacePrefix: {machine}, closures: {{ accessMode: ReadWriteOnce, size: 1Gi }} }}"
            );
            let settings = Settings::of(&crate::config::Config::load(Some(&text)).unwrap()).unwrap();
            let kinds = vec![
                Resource::persistent_volume_claims(),
                Resource::secrets(),
                Resource::deployments(),
                Resource::services(),
                Resource::network_policies(),
            ];
            let applier = applier(&cluster, &machine).await;
            let _watching = applier.watch();
            let key = closure_objects::store_key(&cluster, &settings).await.unwrap();
            let agent = closure_objects::AgentPlace { namespace: "default", relay_port: 8443, install: "acme" };
            let objects = closure_objects::closure_store_objects(&settings, &machine, &agent, &image, &key, &[]);
            applier.want(closure_objects::SCOPE, &kinds, objects).await.unwrap();
            let namespace = settings.closures_namespace();
            until("the claim bound", async || {
                closure_objects::claim_unbound(&cluster, &settings).await.unwrap().is_none()
            })
            .await;
            // Ready is the store answering its read port's /healthz.
            until("the store ready", async || {
                let deployment =
                    cluster.read(&Resource::deployments(), Some(&namespace), "closure-store").await.unwrap();
                deployment.is_some_and(|deployment| deployment["status"]["readyReplicas"].as_u64() >= Some(1))
            })
            .await;
            assert_eq!(closure_objects::store_key(&cluster, &settings).await.unwrap(), key, "the key is kept");
            closure_objects::remove_closure_store(&cluster, &settings).await.unwrap();
            forget_role(&cluster, &machine).await;
        })
        .await;
}

#[tokio::test]
async fn a_real_clusters_volume_claim_is_provisioned_and_its_files_written_by_the_instance_user_and_a_copy_step() {
    use super::objects::{claim_name, namespace, restricted_container, volume_claim, volumes_init_container, ClaimMount, VolumeClaim, INSTANCE_USER};
    let Some(cluster) = cluster() else { return };
    let Ok(image) = std::env::var("TELO_KUBERNETES_TEST_AGENT_IMAGE") else {
        panic!("{REQUIRED}=1 runs a volume's init container with the agent's image named in TELO_KUBERNETES_TEST_AGENT_IMAGE");
    };
    tokio::task::LocalSet::new()
        .run_until(async {
            let machine = unique("e2e");
            let text = format!("kubernetes: {{ namespacePrefix: {machine}, install: acme }}");
            let settings = Settings::of(&crate::config::Config::load(Some(&text)).unwrap()).unwrap();
            let within = settings.app_namespace("volumes");
            cluster.create(&Resource::namespaces(), None, &namespace(&settings, &within, &machine, "environment", None)).await.unwrap();
            let volume = VolumeClaim { volume_id: "vol_e2e".into(), access: telo_agent_protocol::VolumeAccess::SingleWriter, size_mib: 64 };
            let claim = volume_claim(&settings, &within, &volume);
            cluster.create(&Resource::persistent_volume_claims(), Some(&within), &claim).await.unwrap();
            // The instance's user writes below the claim's `files/`, which the init container made as that user.
            let mounts = [ClaimMount { claim: claim_name("vol_e2e"), at: "needs/data".into() }];
            let mut writer = restricted_container("app", &image, 32, 50, json!(["directories", "/state/needs/data/written"]));
            writer["volumeMounts"] = json!([{ "name": "volume-0", "mountPath": "/state/needs/data", "subPath": "files" }]);
            let pod = json!({
                "apiVersion": "v1", "kind": "Pod",
                "metadata": { "name": "writer", "namespace": within },
                "spec": {
                    "restartPolicy": "Never",
                    "automountServiceAccountToken": false,
                    "securityContext": {
                        "runAsNonRoot": true, "runAsUser": INSTANCE_USER, "runAsGroup": INSTANCE_USER, "fsGroup": INSTANCE_USER,
                        "seccompProfile": { "type": "RuntimeDefault" },
                    },
                    "initContainers": [volumes_init_container(&image, &mounts).unwrap()],
                    "containers": [writer],
                    "volumes": [{ "name": "volume-0", "persistentVolumeClaim": { "claimName": claim_name("vol_e2e") } }],
                },
            });
            cluster.create(&Resource::pods(), Some(&within), &pod).await.unwrap();
            until("the writer done", async || {
                let pod = cluster.read(&Resource::pods(), Some(&within), "writer").await.unwrap();
                let phase = pod.as_ref().and_then(|pod| pod["status"]["phase"].as_str().map(str::to_owned));
                assert_ne!(phase.as_deref(), Some("Failed"), "{pod:?}");
                phase.as_deref() == Some("Succeeded")
            })
            .await;
            let bound = cluster.read(&Resource::persistent_volume_claims(), Some(&within), &claim_name("vol_e2e")).await.unwrap();
            assert_eq!(bound.unwrap()["status"]["phase"], "Bound");
            // A copy's step runs as that user on the whole claim, as its Job's pod does: here the one that empties
            // what a copy left in `copy/`.
            let mut copier = restricted_container("copy", &image, 64, 100, json!(["copy", "--volume", "/volume", "--forget"]));
            copier["volumeMounts"] = json!([{ "name": "volume", "mountPath": "/volume" }]);
            let mut pod = pod.clone();
            pod["metadata"]["name"] = json!("copier");
            pod["spec"]["initContainers"] = json!([]);
            pod["spec"]["containers"] = json!([copier]);
            pod["spec"]["volumes"] = json!([{ "name": "volume", "persistentVolumeClaim": { "claimName": claim_name("vol_e2e") } }]);
            cluster.create(&Resource::pods(), Some(&within), &pod).await.unwrap();
            until("the copier done", async || {
                let pod = cluster.read(&Resource::pods(), Some(&within), "copier").await.unwrap();
                let phase = pod.as_ref().and_then(|pod| pod["status"]["phase"].as_str().map(str::to_owned));
                assert_ne!(phase.as_deref(), Some("Failed"), "{pod:?}");
                phase.as_deref() == Some("Succeeded")
            })
            .await;
            cluster.delete(&Resource::namespaces(), None, &within, None).await.unwrap();
        })
        .await;
}

#[tokio::test]
async fn a_real_clusters_proxy_runs_the_pinned_caddy_under_restricted_with_its_configuration() {
    let Some(cluster) = cluster() else { return };
    tokio::task::LocalSet::new()
        .run_until(async {
            use crate::machine::caddy::configuration::{plan, Asked, EdgeOptions, RoutingLayer};
            let machine = unique("e2e");
            let text = format!("kubernetes: {{ namespacePrefix: {machine}, install: acme }}");
            let settings = Settings::of(&crate::config::Config::load(Some(&text)).unwrap()).unwrap();
            let behind = crate::config::Behind { listen: "0.0.0.0:8080".parse().unwrap(), ..Default::default() };
            let config = crate::config::Config {
                proxy: crate::config::Proxy { behind: Some(behind), ..Default::default() },
                ..Default::default()
            };
            let options = EdgeOptions {
                routing_layer: Some(RoutingLayer { edge_host: Some("edge.example.com".to_owned()) }),
                ..EdgeOptions::default()
            };
            let table = crate::machine::edge::RouteTable::default();
            let asked = Asked {
                table: &table,
                config: &config,
                options: &options,
                provided: &[],
                authority: None,
                intermediate: None,
                ask: None,
                acme_authority: None,
                machine: None,
            };
            let mut configuration = plan(&asked).configuration;
            configuration["admin"] = json!({ "disabled": true, "config": { "persist": false } });
            configuration.as_object_mut().unwrap().remove("logging");
            let pinned = crate::upstream_releases::upstream_releases().unwrap();
            let caddy = pinned.iter().find(|release| release.role == "deploy-proxy").unwrap();
            let image = format!("{}@{}", caddy.repository, caddy.digest);
            let layer = super::routing::Layer::Ingress { class: None };
            let mut objects = super::edge_objects::edge_namespace_objects(&settings, &machine, &[]);
            objects.extend(super::edge_objects::proxy_objects(&settings, &layer, &image, &configuration));
            let kinds = vec![Resource::secrets(), Resource::deployments(), Resource::services(), Resource::network_policies()];
            let applier = applier(&cluster, &machine).await;
            let _watching = applier.watch();
            applier.want(super::edge_objects::SCOPE, &kinds, objects).await.unwrap();
            // Ready is Caddy listening, its configuration loaded, in a namespace that enforces `restricted`.
            let namespace = settings.edge_namespace();
            until("the proxy ready", async || {
                let deployment = cluster.read(&Resource::deployments(), Some(&namespace), "proxy").await.unwrap();
                deployment.is_some_and(|deployment| deployment["status"]["readyReplicas"].as_u64() >= Some(1))
            })
            .await;
            applier.forget(super::edge_objects::SCOPE).await.unwrap();
            forget_role(&cluster, &machine).await;
        })
        .await;
}

#[tokio::test]
async fn a_real_cluster_is_new_enough() {
    let Some(cluster) = cluster() else { return };
    let checked = checks::version(&cluster).await;
    assert_eq!(checked.status, telo_agent_protocol::CheckStatus::Pass, "{}", checked.message);
}

#[tokio::test]
async fn a_real_clusters_capacity_rollout_status_and_pod_output_are_read() {
    let Some(cluster) = cluster() else { return };
    tokio::task::LocalSet::new()
        .run_until(async {
            let nodes = nodes::read(&cluster, &Settings::default()).await.unwrap();
            assert!(nodes.cpu_millicores > 0 && nodes.memory_mib > 0, "{nodes:?}");
            let machine = unique("e2e");
            let namespace = format!("{machine}-app");
            let applier = applier(&cluster, &machine).await;
            let _watching = applier.watch();
            let objects = vec![
                (Resource::namespaces(), json!({ "apiVersion": "v1", "kind": "Namespace", "metadata": { "name": namespace } })),
                (
                    Resource::deployments(),
                    json!({ "apiVersion": "apps/v1", "kind": "Deployment", "metadata": { "name": "app", "namespace": namespace }, "spec": {
                        "replicas": 1,
                        "selector": { "matchLabels": { "app": "a" } },
                        "template": { "metadata": { "labels": { "app": "a" } }, "spec": { "containers": [{
                            "name": "a", "image": "busybox:1.36", "command": ["sh", "-c", "echo ready; sleep 3600"],
                        }] } },
                    } }),
                ),
            ];
            applier.want("app", &[Resource::deployments()], objects).await.unwrap();
            // The rollout is read from what the watch shows of the Deployment, as the driver reads it.
            until("the Deployment available", async || {
                applier.shown(&Resource::deployments(), Some(&namespace), "app").is_some_and(|shown| {
                    shown.status["availableReplicas"].as_u64() >= Some(1)
                        && shown.status["observedGeneration"].as_u64() >= shown.generation
                })
            })
            .await;
            let pods = cluster.list(&Resource::pods(), Some(&namespace), "app=a").await.unwrap();
            let pod = pods.items[0]["metadata"]["name"].as_str().unwrap().to_owned();
            let asked = LogAsked { container: "a", follow: false, since: None, tail: None };
            let log = cluster.pod_log(&namespace, &pod, &asked).await.unwrap().read_to_end(1024 * 1024).await.unwrap();
            let log = String::from_utf8(log.to_vec()).unwrap();
            assert!(log.trim_end().ends_with(" ready"), "{log}");
            applier.forget("app").await.unwrap();
            forget_role(&cluster, &machine).await;
        })
        .await;
}

#[tokio::test]
async fn a_real_clusters_session_runs_its_front_and_a_slot_on_the_claim_s_node_under_restricted() {
    use super::closure_objects::AgentPlace;
    use super::session_objects::{front_pod, scope, session_kinds, session_objects, slot_pod, FrontPod, SessionPlace, SessionPorts, Share, SlotPod, FRONT};
    let Some(cluster) = cluster() else { return };
    let Ok(image) = std::env::var("TELO_KUBERNETES_TEST_AGENT_IMAGE") else {
        panic!("{REQUIRED}=1 runs a session's front with the agent's image named in TELO_KUBERNETES_TEST_AGENT_IMAGE");
    };
    tokio::task::LocalSet::new()
        .run_until(async {
            let machine = unique("e2e");
            let text = format!("kubernetes: {{ namespacePrefix: {machine}, install: acme }}");
            let settings = Settings::of(&crate::config::Config::load(Some(&text)).unwrap()).unwrap();
            let place = SessionPlace {
                settings: &settings,
                machine: &machine,
                session_id: "e2e",
                user: (1000, 1000),
                pull_secrets: &[],
                storage_class: None,
                size: Some("64Mi"),
            };
            let agent = AgentPlace { namespace: "default", relay_port: 8095, install: "acme" };
            let applier = applier(&cluster, &machine).await;
            let _watching = applier.watch();
            applier.want(&scope("e2e"), &session_kinds(), session_objects(&place, &agent, &[], &SessionPorts { routed: vec![8080], probed: vec![] })).await.unwrap();
            let namespace = place.namespace();
            let share = Share { memory_mib: 128, cpu_millicores: 100 };
            let created_at = time::OffsetDateTime::now_utc().format(&time::format_description::well_known::Rfc3339).unwrap();
            let front = front_pod(&place, &FrontPod { image: &image, token: "front-token", created_at: &created_at, share });
            cluster.create(&Resource::pods(), Some(&namespace), &front).await.unwrap();
            // The slot runs the front's supervisor, placed by its init container, here in the agent's own image.
            let slot = SlotPod { name: "app-e2e", runtime_image: &image, supervisor_image: &image, port: 61_100, token: "slot-token", share };
            cluster.create(&Resource::pods(), Some(&namespace), &slot_pod(&place, &slot)).await.unwrap();
            let running = async |name: &str| {
                let pod = cluster.read(&Resource::pods(), Some(&namespace), name).await.unwrap();
                let phase = pod.as_ref().and_then(|pod| pod["status"]["phase"].as_str().map(str::to_owned));
                assert!(!matches!(phase.as_deref(), Some("Failed" | "Succeeded")), "{pod:?}");
                phase.as_deref() == Some("Running")
            };
            until("the front running", async || running(FRONT).await).await;
            until("the slot running", async || running("app-e2e").await).await;
            let node = async |name: &str| {
                let pod = cluster.read(&Resource::pods(), Some(&namespace), name).await.unwrap().unwrap();
                pod["spec"]["nodeName"].as_str().unwrap_or_default().to_owned()
            };
            assert_eq!(node(FRONT).await, node("app-e2e").await);
            applier.forget(&scope("e2e")).await.unwrap();
            forget_role(&cluster, &machine).await;
        })
        .await;
}
