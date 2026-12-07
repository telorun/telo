//! Source versions: a workspace uploaded as it is edited, built once per release by an agent, deployed as the
//! archive built from it.

mod support;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use serde_json::json;
use support::{
    released_answering, source_archive, text, Archive, Deploying, Options, Running, Workspace,
};
use telo_agent_protocol::fake_agent::FakeAgentOptions;
use telo_control_plane::host::Faults;
use telo_control_plane::{in_read, values};
use telorun_http_transport::http::Method;

const SHOP: &str = "kind: Telo.Application\nmetadata:\n  name: Shop\n";

fn shop() -> Archive {
    source_archive(&[("src/apps/shop/telo.yaml", SHOP), ("src/package.json", "{\"private\":true}\n")])
}

/// One whose agent builds sources, on a release whose deploy contract builds them.
async fn building(running: &Running) -> Deploying {
    let options = FakeAgentOptions { features: vec!["sources".into()], ..FakeAgentOptions::default() };
    let of = Deploying::with(running, options).await;
    released_answering(&running.host.store, "0.150.0", &[1, 2]).await;
    of
}

fn deploy_source(digest: &str) -> serde_json::Value {
    json!({ "version": { "type": "source", "digest": digest }, "runtime": { "telo": "0.150.0" } })
}

#[tokio::test]
async fn a_source_archive_is_verified_and_kept_beside_archives() {
    let running = Running::sqlite().await;
    let of = building(&running).await;
    let Workspace { project, .. } = &of.of;
    let source = shop();
    assert_eq!(of.admin.put_source_archive(project, &source.digest, source.bytes.clone()).await.status, 201);
    assert_eq!(of.admin.put_source_archive(project, &source.digest, source.bytes.clone()).await.status, 200);
    let path = format!("projects/{project}/archives/{}", source.digest);
    let read = of.admin.get(&path).await;
    assert_eq!(
        (read.status, read.headers["content-type"].to_str().unwrap(), read.bytes == source.bytes),
        (200, "application/vnd.telo.source-archive.v1.tar+gzip", true)
    );
    // Read as an application archive, a source is no archive at all.
    let other = format!("sha256:{}", "0".repeat(64));
    let refused = of.admin.put_archive(project, &other, source.bytes.clone()).await;
    assert_eq!(refused.refused(), (422, "archive_digest_mismatch"));
    let refused = of.admin.put_source_archive(project, &other, source.bytes).await;
    assert_eq!(
        (refused.refused(), &refused.body["actualDigest"]),
        ((422, "archive_digest_mismatch"), &json!(source.digest))
    );
}

#[tokio::test]
async fn a_source_is_built_once_per_release_and_promoted_as_its_archive() {
    let running = Running::sqlite().await;
    let of = building(&running).await;
    let source = shop();
    of.admin.put_source_archive(&of.of.project, &source.digest, source.bytes).await.ok();
    let made = of.operation(&of.of.environment, "deployments", deploy_source(&source.digest)).await;
    assert_eq!(made["version"], json!({ "type": "source", "digest": source.digest, "archive": null }));
    let one = of.settled(&made).await;
    assert_eq!(text(&one, "status"), "healthy", "{one}");
    let archive = text(&one["version"], "archive");
    assert_eq!(text(&one["version"], "digest"), source.digest);
    // Kept as an archive of the project.
    let path = format!("projects/{}/archives/{archive}", of.of.project);
    let read = of.admin.get(&path).await;
    assert_eq!((read.status, read.headers["content-type"].to_str().unwrap()), (200, "application/vnd.telo.application-archive.v1.tar+gzip"));

    // Another environment of the same source on the same release, and a redeploy, build nothing.
    let stage = of.admin.post(&format!("projects/{}/stages", of.of.project), json!({ "name": "Live" })).await.ok();
    let found = of.admin.get(&format!("lookup?project=acme&app=shop&stage={}", text(&stage, "id"))).await.ok();
    let live = text(&found["environment"], "id");
    let two = of.settled(&of.operation(&live, "deployments", deploy_source(&source.digest)).await).await;
    assert_eq!((text(&two, "status"), &two["version"]), ("healthy".into(), &one["version"]));
    let again = of.settled(&of.operation(&of.of.environment, "redeploy", json!({})).await).await;
    assert_eq!((text(&again, "status"), &again["version"]), ("healthy".into(), &one["version"]));
    assert_eq!(*of.agent.built.lock().unwrap(), [source.digest.clone()]);

    // A promotion deploys the archive built.
    let body = json!({ "sourceEnvironmentId": of.of.environment, "sourceDeploymentId": again["id"] });
    let promoted = of.settled(&of.operation(&live, "promote", body).await).await;
    assert_eq!(
        (text(&promoted, "status"), &promoted["version"], &promoted["spec"]["closure"]),
        ("healthy".into(), &json!({ "type": "archive", "digest": archive }), &one["spec"]["closure"])
    );
    assert_eq!(of.agent.built.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn a_source_the_project_lacks_or_a_release_cannot_build_is_refused() {
    let running = Running::sqlite().await;
    let of = building(&running).await;
    let source = shop();
    let missing = of.operated(&of.of.environment, "deployments", deploy_source(&source.digest)).await;
    assert_eq!((missing.refused(), &missing.body["digest"]), ((409, "archive_missing"), &json!(source.digest)));
    of.admin.put_source_archive(&of.of.project, &source.digest, source.bytes).await.ok();
    released_answering(&running.host.store, "0.150.0", &[1]).await;
    let refused = of.operated(&of.of.environment, "deployments", deploy_source(&source.digest)).await;
    assert_eq!((refused.refused(), &refused.body["minimum"]), ((422, "telo_version_unsupported"), &json!(null)));
}

/// A release that stops answering generation 2 between the request that was accepted and the engine resolving it
/// is the outcome `telo_version_unsupported`, with nothing built or prepared.
#[tokio::test]
async fn a_release_that_cannot_build_a_source_when_it_is_resolved_ends_the_deployment_unsupported() {
    let claimed = Arc::new(AtomicBool::new(false));
    let reached = claimed.clone();
    // The engine is stopped once, where it has claimed the deployment and not yet asked for the release.
    let faults = Faults::stopping_where(move |at| at == "engine.claimed" && !reached.swap(true, Ordering::SeqCst));
    let running = Running::start(Options { faults, ..Options::default() }).await.unwrap();
    let of = building(&running).await;
    let source = shop();
    of.admin.put_source_archive(&of.of.project, &source.digest, source.bytes).await.ok();
    let made = of.operation(&of.of.environment, "deployments", deploy_source(&source.digest)).await;
    while !claimed.load(Ordering::SeqCst) {
        tokio::time::sleep(std::time::Duration::from_millis(5)).await;
    }
    released_answering(&running.host.store, "0.150.0", &[1]).await;
    // Past the claim the stopped engine left, so the next round takes the deployment again.
    running.forward(2 * telo_control_plane::bounds::MINUTE);
    let over = of.settled(&made).await;
    assert_eq!((text(&over, "status"), &over["error"]["code"]), ("failed".into(), &json!("telo_version_unsupported")), "{over}");
    let made: Result<i64, telo_control_plane::error::Failure> = in_read!(&running.host.store, tx => {
        let sql = "SELECT (SELECT CAST(count(*) AS bigint) FROM preparations) + (SELECT CAST(count(*) AS bigint) FROM source_builds) AS found";
        tx.get(sql, values![]).await?.unwrap().take("found")
    });
    assert_eq!(made.unwrap(), 0);
}

#[tokio::test]
async fn discovery_names_the_source_version_type() {
    let running = Running::sqlite().await;
    let client = support::Client::of(&running.address);
    let request = telorun_http_transport::Request::builder()
        .method(Method::GET)
        .uri(format!("{}/.well-known/telo-deploy", running.address))
        .body(telorun_http_transport::Body::empty())
        .unwrap();
    let discovery = client.send(request).await.ok();
    assert_eq!(discovery["versionTypes"], json!(["archive", "source", "oci"]));
}
