//! A run's debug stream: relayed from its inspect endpoint, projected into run
//! events for the agent, and replayed to a client from its cursor.
#![cfg(unix)]

mod common;

use common::{session, OWNER, STUDIO};
use serde_json::json;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

const FRAMES: &str = concat!(
    "id: 1\ndata: {\"kind\":\"event\",\"timestamp\":\"2026-12-06T10:15:00Z\",\"event\":\"Kernel.Starting\",\"payload\":{\"telo\":\"0.144.0\"}}\n\n",
    "id: 2\ndata: {\"kind\":\"event\",\"timestamp\":\"2026-12-06T10:15:01Z\",\"event\":\"Acme.Invoked\",\"payload\":{}}\n\n",
    "id: 3\ndata: {\"kind\":\"event\",\"timestamp\":\"2026-12-06T10:15:02Z\",\"event\":\"Kernel.Stopped\",\"payload\":{\"exitCode\":0}}\n\n",
);

/// A kernel's inspect endpoint answering `GET /events` with three frames, then holding the stream open.
async fn inspect_endpoint() -> u16 {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        loop {
            let (mut stream, _) = listener.accept().await.unwrap();
            tokio::spawn(async move {
                let mut request = vec![0u8; 4096];
                let _ = stream.read(&mut request).await;
                let answer = format!("HTTP/1.0 200 OK\r\nContent-Type: text/event-stream\r\n\r\n{FRAMES}");
                stream.write_all(answer.as_bytes()).await.unwrap();
                tokio::time::sleep(std::time::Duration::from_secs(60)).await;
            });
        }
    });
    port
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn projects_runs_and_replays_the_debug_stream_from_a_cursor() {
    let workspace = tempfile::tempdir().unwrap();
    let port = inspect_endpoint().await;
    let apps = json!([{ "name": "shop", "entry": "telo.yaml", "command": ["/bin/sh", "-c", "sleep 30", "telo"], "inspectPort": port }]);
    let mut session = session(workspace.path(), apps).await;
    session.agent.send(json!({ "type": "run", "app": "shop", "runId": "r1", "env": {}, "io": "streams" })).await;
    session.agent.event(|event| event == &json!({ "type": "app", "app": "shop", "state": "running", "runId": "r1" })).await;
    let started = session.agent.event(|event| event["type"] == "run").await;
    assert_eq!(started["event"], json!({ "type": "run", "app": "shop", "generation": 1, "phase": "started", "trigger": "run", "telo": "0.144.0" }));
    let completed = session.agent.event(|event| event["type"] == "run").await;
    assert_eq!(completed["event"]["phase"], "completed");
    assert_eq!(completed["event"]["code"], 0);

    // The route, resumed after the first frame.
    let path = "/v1/sessions/k3x9q2/apps/shop/debug";
    let token = session.issuer.access_token(OWNER, &session.origin, &session.holder.jkt(), json!({}));
    let htu = format!("{}{path}", session.origin);
    let nonce = session.call("GET", "/v1/sessions/k3x9q2/workspace", None).await.header("DPoP-Nonce").unwrap().to_string();
    let proof = session.holder.proof("GET", &htu, &token, Some(&nonce), json!({}), json!({}));
    let mut stream = TcpStream::connect(session.address).await.unwrap();
    let request = format!(
        "GET {path} HTTP/1.1\r\nHost: {}\r\nOrigin: {STUDIO}\r\nAuthorization: DPoP {token}\r\nDPoP: {proof}\r\nLast-Event-ID: 1\r\n\r\n",
        session.address
    );
    stream.write_all(request.as_bytes()).await.unwrap();
    let mut received = String::new();
    let mut chunk = vec![0u8; 8192];
    while !received.contains("Kernel.Stopped") {
        let read = tokio::time::timeout(std::time::Duration::from_secs(5), stream.read(&mut chunk)).await.unwrap().unwrap();
        assert!(read > 0, "the stream ended: {received}");
        received.push_str(&String::from_utf8_lossy(&chunk[..read]));
    }
    assert!(received.starts_with("HTTP/1.1 200"), "{received}");
    let ids: Vec<&str> = received.lines().filter_map(|line| line.strip_prefix("id: ")).collect();
    assert_eq!(ids, vec!["2", "3"]);
    assert!(!received.contains("Kernel.Starting"));

    session.agent.send(json!({ "type": "stop", "app": "shop", "runId": "r1", "graceMs": 1000 })).await;
    let ended = session.agent.event(|event| event["type"] == "app" && event["state"] == "ready").await;
    assert_eq!(ended["event"]["ended"], json!({ "runId": "r1", "signal": "SIGTERM" }));
}
