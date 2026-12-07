//! A front's remote slot drives an app container's supervisor — here the slot
//! role of the built executable on loopback — with the slot protocol: a `tty`
//! run on the container's pty with resize and stdin, `streams` kept apart, and,
//! through a front, a run asked in the burst of the desired state that adds its
//! app, its debug stream reached through the container's port forward and
//! projected into runs, ports and open requests, a reload, a stop, and a run
//! reported ended when its app's slot is replaced.
#![cfg(unix)]

mod common;

use std::collections::BTreeMap;
use std::io::{BufRead, BufReader};
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use common::{desired, ISSUER, TOKEN};
use serde_json::json;
use telo_sessions::front::protocol::SlotAddress;
use telo_sessions::front::remote_slot::RemoteSlot;
use telo_sessions::front::slot::{AppSlot, SlotEvent};
use telo_sessions::front::test_support::{start_front, FakeAgent, TestIssuer};
use telo_sessions::slot::protocol::{decode_output_frame, IoMode, OutputStream, RunRequest, SupervisorMessage};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::mpsc;

const SLOT_TOKEN: &str = "app-container-token";

/// The slot role of the executable, as an app container's main process runs it.
struct AppContainer {
    child: Child,
    slot: SlotAddress,
}

impl Drop for AppContainer {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn app_container(workspace: &Path) -> AppContainer {
    let mut child = Command::new(env!("CARGO_BIN_EXE_supervisor"))
        .args(["--workspace", workspace.to_str().unwrap()])
        .env("TELO_SUPERVISOR_LISTEN", "127.0.0.1:0")
        .env("TELO_SUPERVISOR_TOKEN", SLOT_TOKEN)
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let mut lines = BufReader::new(child.stderr.take().unwrap()).lines();
    let address = loop {
        let line = lines.next().expect("the supervisor logs its listener").unwrap();
        if let Some(address) = line.strip_prefix("supervisor info: listening on ") {
            break address.to_string();
        }
    };
    std::thread::spawn(move || lines.for_each(drop));
    AppContainer { child, slot: SlotAddress { address, token: SLOT_TOKEN.into() } }
}

fn request(run_id: &str, script: &str, io: IoMode, size: Option<(u16, u16)>) -> RunRequest {
    RunRequest { run_id: run_id.into(), argv: vec!["/bin/sh".into(), "-c".into(), script.into()], env: BTreeMap::new(), cwd: ".".into(), io, size }
}

async fn next(events: &mut mpsc::UnboundedReceiver<((), SlotEvent)>) -> SlotEvent {
    tokio::time::timeout(Duration::from_secs(10), events.recv()).await.expect("an event").expect("open").1
}

async fn wait_for(events: &mut mpsc::UnboundedReceiver<((), SlotEvent)>, text: &str) -> String {
    let mut seen = String::new();
    while !seen.contains(text) {
        if let SlotEvent::Output(frame) = next(events).await {
            seen.push_str(&String::from_utf8_lossy(decode_output_frame(&frame).unwrap().2));
        }
    }
    seen
}

/// Output per stream until the run ends, and its exit code.
async fn until_exit(events: &mut mpsc::UnboundedReceiver<((), SlotEvent)>, run_id: &str) -> (BTreeMap<u8, String>, i32) {
    let mut output: BTreeMap<u8, String> = BTreeMap::new();
    loop {
        match next(events).await {
            SlotEvent::Output(frame) => {
                let (_, stream, payload) = decode_output_frame(&frame).unwrap();
                output.entry(stream.code()).or_default().push_str(&String::from_utf8_lossy(payload));
            }
            SlotEvent::Message(SupervisorMessage::Exited { run_id: ended, code, .. }) if ended == run_id => return (output, code.expect("an exit code")),
            SlotEvent::Message(SupervisorMessage::Failed { reason, .. }) => panic!("the run failed: {reason}"),
            SlotEvent::Message(_) => {}
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn runs_on_the_containers_pty_and_keeps_streams_apart() {
    let workspace = tempfile::tempdir().unwrap();
    let container = app_container(workspace.path());
    let (sender, mut events) = mpsc::unbounded_channel();
    let slot = RemoteSlot::start((), container.slot.clone(), sender);

    let tty = "test -t 0 && test -t 1 && echo TTY; stty size; echo READY; read line; stty size";
    slot.run(request("r1", tty, IoMode::Tty, Some((100, 40))));
    let before = wait_for(&mut events, "READY").await;
    slot.resize(120, 50);
    slot.stdin(b"\n".to_vec());
    let (output, code) = until_exit(&mut events, "r1").await;
    assert_eq!(code, 0);
    assert_eq!(output.keys().copied().collect::<Vec<_>>(), vec![OutputStream::Tty.code()]);
    let text = before + &output[&OutputStream::Tty.code()];
    assert!(text.contains("TTY"), "{text:?}");
    assert!(text.contains("40 100"), "{text:?}");
    assert!(text.ends_with("50 120\r\n"), "{text:?}");

    let streams = "test -t 1 || printf out; printf err >&2; exit 4";
    slot.run(request("r2", streams, IoMode::Streams, None));
    let (output, code) = until_exit(&mut events, "r2").await;
    assert_eq!(code, 4);
    assert_eq!(output.get(&OutputStream::Stdout.code()).map(String::as_str), Some("out"));
    assert_eq!(output.get(&OutputStream::Stderr.code()).map(String::as_str), Some("err"));
}

fn frame(id: u64, event: &str, payload: serde_json::Value) -> String {
    let data = json!({ "kind": "event", "timestamp": "2026-12-07T10:00:00Z", "event": event, "payload": payload });
    format!("id: {id}\ndata: {data}\n\n")
}

/// A kernel's inspect endpoint on the container's loopback: its first stream
/// answers with `first`, then writes whatever the test sends it.
async fn inspect_endpoint(first: String) -> (u16, mpsc::UnboundedSender<String>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let (more, later) = mpsc::unbounded_channel::<String>();
    let later = Arc::new(Mutex::new(Some(later)));
    tokio::spawn(async move {
        loop {
            let (mut stream, _) = listener.accept().await.unwrap();
            let Some(mut later) = later.lock().unwrap().take() else { continue };
            let first = first.clone();
            tokio::spawn(async move {
                let mut request = vec![0u8; 4096];
                let _ = stream.read(&mut request).await;
                let answer = format!("HTTP/1.0 200 OK\r\nContent-Type: text/event-stream\r\n\r\n{first}");
                stream.write_all(answer.as_bytes()).await.unwrap();
                while let Some(frames) = later.recv().await {
                    stream.write_all(frames.as_bytes()).await.unwrap();
                }
            });
        }
    });
    (port, more)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_front_runs_projects_reloads_stops_and_replaces_an_app_in_its_container() {
    let workspace = tempfile::tempdir().unwrap();
    std::fs::write(workspace.path().join("telo.yaml"), "kind: Telo.Application\n").unwrap();
    let container = app_container(workspace.path());
    let first = [
        frame(1, "Kernel.Starting", json!({ "telo": "0.150.0" })),
        frame(2, "Kernel.PortsResolved", json!({ "ports": [{ "port": 8080, "protocol": "http", "transport": "tcp", "exposure": "network" }] })),
        frame(3, "Kernel.OpenUrlRequested", json!({ "url": "http://localhost:8080/" })),
    ]
    .concat();
    let (inspect_port, more) = inspect_endpoint(first).await;

    let (_front, address, control) = start_front(workspace.path().to_path_buf(), TOKEN, env!("CARGO_BIN_EXE_supervisor")).await;
    let mut agent = FakeAgent::connect(control, TOKEN).await;
    agent.attach(0).await;
    let issuer = TestIssuer::new(ISSUER);
    let slot = json!({ "address": container.slot.address, "token": SLOT_TOKEN });
    let apps = json!([{ "name": "shop", "entry": "telo.yaml", "command": ["/bin/sh", "-c", "sleep 30", "telo"], "inspectPort": inspect_port, "slot": slot }]);
    agent.send(desired(&format!("http://{address}"), &issuer, apps)).await;
    agent.send(json!({ "type": "run", "app": "shop", "runId": "r1", "env": {}, "io": "streams" })).await;

    let ready = agent.event(|event| event["type"] == "app").await;
    assert_eq!(ready["event"], json!({ "type": "app", "app": "shop", "state": "ready" }));
    let running = agent.event(|event| event["type"] == "app").await;
    assert_eq!(running["event"], json!({ "type": "app", "app": "shop", "state": "running", "runId": "r1" }));
    let started = agent.event(|event| event["type"] == "run").await;
    assert_eq!(started["event"], json!({ "type": "run", "app": "shop", "generation": 1, "phase": "started", "trigger": "run", "telo": "0.150.0" }));
    let ports = agent.event(|event| event["type"] == "ports").await;
    assert_eq!(ports["event"], json!({ "type": "ports", "app": "shop", "ports": [{ "port": 8080, "protocol": "http", "transport": "tcp", "exposure": "network" }] }));
    let open = agent.event(|event| event["type"] == "openUrl").await;
    assert_eq!(open["event"], json!({ "type": "openUrl", "app": "shop", "generation": 1, "url": "http://localhost:8080/" }));

    agent.send(json!({ "type": "reload", "app": "shop" })).await;
    // What the watcher's reload makes the kernel say.
    more.send([frame(4, "Kernel.Stopped", json!({ "exitCode": 0 })), frame(5, "Kernel.Starting", json!({ "telo": "0.150.0" }))].concat()).unwrap();
    let completed = agent.event(|event| event["type"] == "run").await;
    assert_eq!((completed["event"]["generation"].clone(), completed["event"]["phase"].clone()), (json!(1), json!("completed")));
    let reloaded = agent.event(|event| event["type"] == "run").await;
    assert_eq!(reloaded["event"], json!({ "type": "run", "app": "shop", "generation": 2, "phase": "started", "trigger": "manual", "telo": "0.150.0" }));

    agent.send(json!({ "type": "stop", "app": "shop", "runId": "r1", "graceMs": 1000 })).await;
    let ended = agent.event(|event| event["type"] == "app").await;
    assert_eq!(ended["event"], json!({ "type": "app", "app": "shop", "state": "ready", "ended": { "runId": "r1", "signal": "SIGTERM" } }));

    // Its slot replaced by one in the front's own process: the live run is not waited for.
    agent.send(json!({ "type": "run", "app": "shop", "runId": "r2", "env": {}, "io": "streams" })).await;
    agent.event(|event| event == &json!({ "type": "app", "app": "shop", "state": "running", "runId": "r2" })).await;
    let local = json!([{ "name": "shop", "entry": "telo.yaml", "command": ["/bin/sh", "-c", "sleep 30", "telo"], "inspectPort": inspect_port }]);
    agent.send(desired(&format!("http://{address}"), &issuer, local)).await;
    let replaced = agent.event(|event| event["type"] == "app").await;
    assert_eq!(replaced["event"], json!({ "type": "app", "app": "shop", "state": "ready", "ended": { "runId": "r2", "reason": "its slot was replaced" } }));
}
