//! The session agent: it is available once its port accepts a connection, with no
//! restart; an ending the front did not ask for restarts it after a pause that
//! doubles, the app's run going on; a changed member restarts it at once without
//! touching an app's run, and `null` stops it. One test, so this binary's one
//! reaper never takes another test's child.
#![cfg(unix)]

mod common;

use std::path::Path;
use std::process::Command;
use std::time::{Duration, Instant};

use common::{desired_with_agent, ISSUER, TOKEN};
use serde_json::{json, Value};
use telo_sessions::front::test_support::{start_front, FakeAgent, TestIssuer};

fn agent(mark: &str, port: u16) -> Value {
    json!({
        "name": "assistant",
        "source": "oci://ghcr.io/acme/assistant:1.0.0",
        "port": port,
        "command": ["/bin/sh", "-c", "echo $$ > agent.pid.tmp && mv agent.pid.tmp agent.pid; echo started $AGENT_MARK; exec sleep 30", "telo"],
        "env": { "AGENT_MARK": mark, "PATH": std::env::var("PATH").unwrap() },
    })
}

/// The pid the agent's process wrote, once it is another than `before`.
async fn pid(workspace: &Path, before: Option<&str>) -> String {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        if let Ok(pid) = std::fs::read_to_string(workspace.join("agent.pid")) {
            let pid = pid.trim().to_string();
            if !pid.is_empty() && Some(pid.as_str()) != before {
                return pid;
            }
        }
        assert!(Instant::now() < deadline, "the agent wrote no new pid");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

fn kill(pid: &str) {
    assert!(Command::new("kill").args(["-KILL", pid]).status().unwrap().success());
}

#[tokio::test]
async fn the_session_agent_is_available_once_its_port_answers_and_restarted_after_a_doubling_pause_and_on_a_change_of_its_member() {
    let workspace = tempfile::tempdir().unwrap();
    let (_front, address, control) = start_front(workspace.path().to_path_buf(), TOKEN, env!("CARGO_BIN_EXE_supervisor")).await;
    let mut fake = FakeAgent::connect(control, TOKEN).await;
    fake.attach(0).await;
    let issuer = TestIssuer::new(ISSUER);
    let origin = format!("http://{address}");
    let apps = json!([{ "name": "shop", "entry": "telo.yaml", "command": ["/bin/sh", "-c", "sleep 30", "telo"], "inspectPort": 9 }]);
    // A port nothing listens on yet: the agent's process does not listen itself.
    let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    fake.send(desired_with_agent(&origin, &issuer, apps.clone(), agent("one", port))).await;
    fake.send(json!({ "type": "run", "app": "shop", "runId": "r1", "env": {}, "io": "streams" })).await;
    // Two slots: their reports come in either order.
    let mut waiting = vec![json!({ "type": "agent", "state": "running" }), json!({ "type": "app", "app": "shop", "state": "running", "runId": "r1" })];
    while !waiting.is_empty() {
        let event = fake.receive().await["event"].clone();
        waiting.retain(|wanted| *wanted != event);
    }

    // Something starts listening at its port: available, its process the same.
    let first = pid(workspace.path(), None).await;
    let listener = std::net::TcpListener::bind(("127.0.0.1", port)).unwrap();
    let listening = Instant::now();
    fake.event(|event| event == &json!({ "type": "agent", "state": "available" })).await;
    assert!(listening.elapsed() < Duration::from_millis(1500), "available after {:?}", listening.elapsed());
    assert_eq!(pid(workspace.path(), None).await, first);
    drop(listener);

    let mut before = None;
    for pause in [Duration::from_secs(1), Duration::from_secs(2)] {
        let pid = pid(workspace.path(), before.as_deref()).await;
        kill(&pid);
        fake.event(|event| event == &json!({ "type": "agent", "state": "ended", "signal": "SIGKILL" })).await;
        let ended = Instant::now();
        fake.event(|event| event == &json!({ "type": "agent", "state": "running" })).await;
        let waited = ended.elapsed();
        assert!(waited >= pause - Duration::from_millis(100) && waited < pause + Duration::from_millis(900), "restarted after {waited:?}, not {pause:?}");
        before = Some(pid);
    }

    // A changed member: stopped under its grace and started again at once, the app's run untouched.
    pid(workspace.path(), before.as_deref()).await;
    fake.send(desired_with_agent(&origin, &issuer, apps.clone(), agent("two", port))).await;
    let ended = fake.receive().await;
    assert_eq!(ended["event"], json!({ "type": "agent", "state": "ended", "signal": "SIGTERM" }));
    let changed = Instant::now();
    let running = fake.receive().await;
    assert_eq!(running["event"], json!({ "type": "agent", "state": "running" }));
    assert!(changed.elapsed() < Duration::from_millis(500), "a changed member waited {:?}", changed.elapsed());

    fake.send(desired_with_agent(&origin, &issuer, apps, Value::Null)).await;
    let stopped = fake.receive().await;
    assert_eq!(stopped["event"], json!({ "type": "agent", "state": "ended", "signal": "SIGTERM" }));

    fake.send(json!({ "type": "stop", "app": "shop", "runId": "r1", "graceMs": 1000 })).await;
    let app = fake.receive().await;
    assert_eq!(app["event"], json!({ "type": "app", "app": "shop", "state": "ready", "ended": { "runId": "r1", "signal": "SIGTERM" } }));

    // What the agent printed, its environment among it, is in no event: replayed whole to an agent that attaches anew.
    let mut again = FakeAgent::connect(control, TOKEN).await;
    let last = again.hello["seq"].as_u64().unwrap();
    again.attach(0).await;
    for _ in 0..last {
        let event = again.receive().await.to_string();
        assert!(!event.contains("started one") && !event.contains("started two"), "{event}");
    }
}
