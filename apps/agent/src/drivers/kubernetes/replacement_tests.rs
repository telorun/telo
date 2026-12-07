//! The kubernetes driver's replacement against `FakeCluster`: the agent's own pod, its ReplicaSet and the chart's
//! Deployment as the cluster has them. No Node twin.

use super::super::fake_cluster::FakeCluster;
use super::*;
use crate::config::Update;
use crate::update::Updates;

pub(crate) const OWN: &str = "telo-agent";
pub(crate) const IMAGE: &str = "registry.example.com/telo-agent@sha256:1111111111111111111111111111111111111111111111111111111111111111";
const INDEX: &str = "sha256:eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
const NEXT: &str = "registry.example.com/telo-agent@sha256:eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";

/// The chart's Deployment of the agent, running `image`, and the agent's pod of it.
pub(crate) fn installed(fake: &FakeCluster, image: &str) {
    let deployment = json!({
        "metadata": { "name": "telo-agent" },
        "spec": {
            "replicas": 1,
            "selector": { "matchLabels": { "app.kubernetes.io/instance": "telo-agent" } },
            "strategy": { "type": "RollingUpdate", "rollingUpdate": { "maxSurge": 1, "maxUnavailable": 0 } },
            "template": {
                "metadata": { "annotations": { IMAGE_ANNOTATION: image, RELEASE_ANNOTATION: crate::version() } },
                "spec": { "containers": [{ "name": CONTAINER, "image": image }] },
            },
        },
    });
    fake.put(&Resource::deployments(), Some(OWN), deployment);
    let replica_set = json!({ "metadata": { "name": "telo-agent-5d4f", "ownerReferences": [{ "kind": "Deployment", "name": "telo-agent" }] } });
    fake.put(&Resource::replica_sets(), Some(OWN), replica_set);
    let pod = json!({
        "metadata": {
            "name": "telo-agent-5d4f-x1",
            "labels": { "app.kubernetes.io/instance": "telo-agent" },
            "annotations": { IMAGE_ANNOTATION: image },
            "ownerReferences": [{ "kind": "ReplicaSet", "name": "telo-agent-5d4f" }],
        },
        "status": { "phase": "Running", "conditions": [{ "type": "Ready", "status": "True" }] },
    });
    fake.put(&Resource::pods(), Some(OWN), pod);
}

/// The Deployment as the API server merges what the agent applied into the chart's.
fn rolled_to(fake: &FakeCluster, image: &str) {
    fake.edit(&Resource::deployments(), Some(OWN), "telo-agent", |deployment| {
        deployment["spec"]["template"]["spec"]["containers"][0]["image"] = json!(image);
        deployment["spec"]["template"]["metadata"]["annotations"][IMAGE_ANNOTATION] = json!(image);
    });
}

fn next_pod(fake: &FakeCluster, status: Value) {
    let pod = json!({
        "metadata": { "name": "telo-agent-77aa-y2", "labels": { "app.kubernetes.io/instance": "telo-agent" }, "annotations": { IMAGE_ANNOTATION: NEXT } },
        "status": status,
    });
    fake.put(&Resource::pods(), Some(OWN), pod);
}

fn successor() -> Successor {
    Successor { version: "0.200.0".into(), index: Some(INDEX.into()), platforms: Vec::new(), executables: Vec::new() }
}

fn session(fake: &FakeCluster) -> Session {
    let http = telorun_http_transport::HttpClient::tcp(None, telorun_http_transport::EgressPolicy::open());
    Session {
        control_plane: crate::control_plane::ControlPlane::new(&fake.endpoint().base, "agt_1", "s", http),
        keys: telo_agent_protocol::SealingKeyPair::generate().unwrap(),
        target_id: "tgt_1".into(),
    }
}

#[test]
fn the_next_image_is_the_releases_index_in_the_repository_the_agent_is_pulled_from() {
    assert_eq!(next_image(IMAGE, INDEX).unwrap(), NEXT);
    assert_eq!(next_image("registry.example.com:5000/acme/telo-agent:0.150.0", INDEX).unwrap(), format!("registry.example.com:5000/acme/telo-agent@{INDEX}"));
    assert!(next_image(IMAGE, "sha256:abc").unwrap_err().contains("no sha256 digest"));
    // What is applied of the Deployment is its image and two annotations, and nothing else.
    assert_eq!(
        moved(OWN, "telo-agent", NEXT, "0.200.0"),
        json!({
            "apiVersion": "apps/v1", "kind": "Deployment",
            "metadata": { "name": "telo-agent", "namespace": OWN },
            "spec": { "template": {
                "metadata": { "annotations": { "deploy.telo.run/image": NEXT, "deploy.telo.run/release": "0.200.0" } },
                "spec": { "containers": [{ "name": "agent", "image": NEXT }] },
            } },
        })
    );
}

#[tokio::test]
async fn the_agent_moves_its_own_deployment_reads_how_the_next_release_stands_and_moves_it_back() {
    let fake = FakeCluster::start().await;
    installed(&fake, IMAGE);
    let replacement = ClusterReplacement::new(fake.cluster(), OWN, "telo-agent-5d4f-x1", IMAGE);
    assert_eq!(replacement.successor().await.unwrap(), None);
    fake.clear_writes();
    replacement.start_successor(&session(&fake), &successor()).await.unwrap();
    assert_eq!(fake.writes(), ["PATCH /apis/apps/v1/namespaces/telo-agent/deployments/telo-agent"]);
    let applied = fake.object(&Resource::deployments(), Some(OWN), "telo-agent").unwrap();
    assert_eq!(applied["spec"]["template"]["spec"]["containers"][0]["image"], NEXT);
    assert_eq!(applied["spec"]["template"]["metadata"]["annotations"][RELEASE_ANNOTATION], "0.200.0");
    // As the API server keeps it, the chart's fields beside what was applied.
    installed(&fake, IMAGE);
    rolled_to(&fake, NEXT);
    assert_eq!(replacement.successor().await.unwrap(), Some((true, "the next release's pod is not made yet".into())));
    let waiting = json!({ "phase": "Pending", "containerStatuses": [{ "name": "agent", "state": { "waiting": {
        "reason": "ImagePullBackOff", "message": "Back-off pulling image \"registry.example.com/telo-agent@sha256:eee\"",
    } } }] });
    next_pod(&fake, waiting);
    let said = "the next release's pod telo-agent-77aa-y2 waits: ImagePullBackOff (Back-off pulling image \
                \"registry.example.com/telo-agent@sha256:eee\")";
    assert_eq!(replacement.successor().await.unwrap(), Some((true, said.into())));
    // A rollout past its deadline goes on no more.
    fake.set_status(&Resource::deployments(), Some(OWN), "telo-agent", json!({ "conditions": [
        { "type": "Progressing", "status": "False", "reason": "ProgressDeadlineExceeded" },
    ] }));
    assert_eq!(replacement.successor().await.unwrap(), Some((false, said.into())));
    // Given up, the image and the annotations are put back.
    fake.clear_writes();
    replacement.remove_successor().await.unwrap();
    assert_eq!(fake.writes(), ["PATCH /apis/apps/v1/namespaces/telo-agent/deployments/telo-agent"]);
    let back = fake.object(&Resource::deployments(), Some(OWN), "telo-agent").unwrap();
    assert_eq!(back["spec"]["template"]["spec"]["containers"][0]["image"], IMAGE);
    assert_eq!(back["spec"]["template"]["metadata"]["annotations"][IMAGE_ANNOTATION], IMAGE);
    assert_eq!(back["spec"]["template"]["metadata"]["annotations"][RELEASE_ANNOTATION], crate::version());
    // Once the next release's pod is ready, the rollout ends this one.
    installed(&fake, IMAGE);
    rolled_to(&fake, NEXT);
    next_pod(&fake, json!({ "phase": "Running", "conditions": [{ "type": "Ready", "status": "True" }] }));
    let ready = replacement.successor().await.unwrap();
    assert_eq!(ready, Some((true, "the next release's pod telo-agent-77aa-y2 is ready".into())));
}

#[tokio::test]
async fn an_agent_updated_by_hand_holds_and_moves_nothing() {
    let fake = FakeCluster::start().await;
    installed(&fake, IMAGE);
    let replacement: Rc<dyn Replacement> = Rc::new(ClusterReplacement::new(fake.cluster(), OWN, "telo-agent-5d4f-x1", IMAGE));
    let directory = tempfile::tempdir().unwrap();
    let state = crate::agent_state::AgentState::directory(directory.path());
    let ledger: Rc<dyn crate::ledger::Ledger> = Rc::new(crate::ledger::MemoryLedger::default());
    let context = crate::driver::Context {
        holdings: Rc::new(crate::holdings::Holdings::load(ledger).await.unwrap()),
        session: Rc::new(session(&fake)),
        changed: Rc::default(),
        settings: Rc::default(),
        session_base_domain: Rc::default(),
        edge_host: Rc::default(),
        control_plane_hosts: Rc::default(),
    };
    let updates = Updates::load(&state, Update::Manual, Some(replacement), context).await.unwrap();
    let release = telo_agent_protocol::AgentRelease {
        version: "99.0.0".into(),
        reference: "oci://registry.example.com/telorun/releases/control-plane:99.0.0".into(),
        update: telo_agent_protocol::UpdatePolicy::Automatic,
    };
    updates.take(Some(&release));
    fake.clear_writes();
    let _ = tokio::time::timeout(std::time::Duration::from_millis(300), updates.run()).await;
    assert_eq!(updates.observed().map(|update| update.status), Some(telo_agent_protocol::UpdateStatus::Held));
    assert_eq!(fake.writes(), Vec::<String>::new());
}

#[test]
fn the_agent_s_own_image_by_digest_is_in_the_repository_it_was_installed_from() {
    let digest = "sha256:1111111111111111111111111111111111111111111111111111111111111111";
    let tag = "registry.example.com/telo-agent:0.150.0";
    assert_eq!(by_digest(tag, &format!("registry.example.com/telo-agent@{digest}")).unwrap(), IMAGE);
    assert_eq!(by_digest(tag, &format!("docker-pullable://registry.example.com/telo-agent@{digest}")).unwrap(), IMAGE);
    // Installed by digest, that digest is the one.
    assert_eq!(by_digest(IMAGE, "sha256:0000").unwrap(), IMAGE);
    // A runtime naming only the image's own id gives nothing to pull.
    assert!(by_digest(tag, "sha256:2222222222222222222222222222222222222222222222222222222222222222").is_err());
}

#[tokio::test]
async fn an_agent_installed_by_tag_is_put_back_by_the_digest_its_pod_runs() {
    let fake = FakeCluster::start().await;
    let tag = "registry.example.com/telo-agent:0.150.0";
    installed(&fake, tag);
    let replacement = ClusterReplacement::new(fake.cluster(), OWN, "telo-agent-5d4f-x1", tag);
    // A pod whose runtime names no digest: nothing moves, since nothing could be put back.
    fake.clear_writes();
    let refused = replacement.start_successor(&session(&fake), &successor()).await.unwrap_err();
    assert!(refused.contains("install the chart with image.digest set"), "{refused}");
    assert_eq!(fake.writes(), Vec::<String>::new());
    let image_id = "registry.example.com/telo-agent@sha256:1111111111111111111111111111111111111111111111111111111111111111";
    fake.edit(&Resource::pods(), Some(OWN), "telo-agent-5d4f-x1", |pod| {
        pod["status"]["containerStatuses"] = json!([{ "name": "agent", "imageID": image_id }]);
    });
    replacement.start_successor(&session(&fake), &successor()).await.unwrap();
    // As the API server keeps it, the chart's fields beside what was applied.
    installed(&fake, tag);
    rolled_to(&fake, NEXT);
    replacement.remove_successor().await.unwrap();
    // Put back by digest, which the confinement admits where the tag it was installed by is refused.
    let back = fake.object(&Resource::deployments(), Some(OWN), "telo-agent").unwrap();
    assert_eq!(back["spec"]["template"]["spec"]["containers"][0]["image"], IMAGE);
    assert_eq!(back["spec"]["template"]["metadata"]["annotations"][IMAGE_ANNOTATION], IMAGE);
    // And that is this agent's own image: no successor, and nothing more to put back.
    assert_eq!(replacement.successor().await.unwrap(), None);
    fake.clear_writes();
    replacement.remove_successor().await.unwrap();
    assert_eq!(fake.writes(), Vec::<String>::new());
}
