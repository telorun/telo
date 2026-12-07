//! A run sent in the same burst as the desired state that adds its app is
//! started and reported, though the app's slot did not exist a moment before.
//! One test, so this binary's one reaper never takes another test's child.
#![cfg(unix)]

mod common;

use common::{desired, ISSUER, TOKEN};
use serde_json::json;
use telo_sessions::front::test_support::{start_front, FakeAgent, TestIssuer};

#[tokio::test]
async fn a_run_sent_with_the_desired_state_that_adds_its_app_is_reported_running_and_ended() {
    let workspace = tempfile::tempdir().unwrap();
    let (_front, address, control) = start_front(workspace.path().to_path_buf(), TOKEN, env!("CARGO_BIN_EXE_supervisor")).await;
    let mut agent = FakeAgent::connect(control, TOKEN).await;
    agent.attach(0).await;
    let issuer = TestIssuer::new(ISSUER);
    let apps = json!([{ "name": "shop", "entry": "telo.yaml", "command": ["/bin/sh", "-c", "sleep 0.2; exit 3", "telo"], "inspectPort": 9 }]);
    agent.send(desired(&format!("http://{address}"), &issuer, apps)).await;
    agent.send(json!({ "type": "run", "app": "shop", "runId": "r1", "env": {}, "io": "streams" })).await;

    let ready = agent.event(|event| event["type"] == "app").await;
    assert_eq!(ready["event"], json!({ "type": "app", "app": "shop", "state": "ready" }));
    let running = agent.event(|event| event["type"] == "app").await;
    assert_eq!(running["event"], json!({ "type": "app", "app": "shop", "state": "running", "runId": "r1" }));
    let ended = agent.event(|event| event["type"] == "app").await;
    assert_eq!(ended["event"], json!({ "type": "app", "app": "shop", "state": "ready", "ended": { "runId": "r1", "code": 3 } }));
}
