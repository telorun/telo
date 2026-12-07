//! The deploy protocol's own runner against the built program: on SQLite at an address with a path, and on
//! PostgreSQL with two replicas behind a forwarder that alternates between them.
#![cfg(unix)]

mod support;

use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

use serde_json::{json, Value};
use support::{archive, enrolled_agent, free_port, postgres, released, skip, Client, Program, Working};
use telo_agent_protocol::fake_agent::FakeAgentOptions;
use telorun_http_transport::http::uri::{Authority, Scheme, Uri};
use telorun_http_transport::{
    serve, Body, Deadlines, EgressPolicy, HttpClient, Listener, Request, Response, ServerOptions,
};

const RUNNER: &str = "../../packages/deploy-protocol/nodejs";

/// The runner, where it is built and there is a Node to run it.
fn runner() -> Option<PathBuf> {
    let package = Path::new(env!("CARGO_MANIFEST_DIR")).join(RUNNER);
    if !package.join("dist/conformance/index.js").exists() {
        skip("@telorun/deploy-protocol is not built (pnpm --filter @telorun/deploy-protocol build)");
        return None;
    }
    if Command::new("node").arg("--version").output().is_err() {
        skip("there is no node");
        return None;
    }
    Some(package.join("bin/telo-deploy-conformance.mjs"))
}

/// Why a check may be skipped: it has nothing to look at.
const SKIPPED: &str = "the host deploys every type of version";
const TELO: &str = "0.150.0";

async fn conforms(program: &Program, address: &str) {
    let Some(runner) = runner() else { return };
    let store = program.store().await;
    let signed_in = program.command(&["sign-in"]);
    let code = signed_in.trim().rsplit(' ').next().unwrap();
    let client = Client::of(address);
    let issued = client.exchange("sign-in", json!({ "code": code })).await.ok();
    let token = issued["token"].as_str().unwrap();
    released(&store, TELO).await;
    let agent = enrolled_agent(&client.with_token(token), "machine", FakeAgentOptions::default()).await;
    agent.script().lock().unwrap().contract.application.name = "Hello".into();
    let _agent = Working::start(agent);
    let file = program.state.path().join("archive");
    let hello = archive("Hello", b"kind: Telo.Application\n");
    std::fs::write(&file, hello.bytes).unwrap();
    let run = {
        let (address, token) = (address.to_owned(), token.to_owned());
        move || {
            Command::new("node")
                .arg(runner)
                .arg(address)
                .args(["--archive", &hello.digest, "--archive-file", file.to_str().unwrap()])
                .args(["--application", "Hello", "--telo", TELO, "-o", "json"])
                .env("TELO_DEPLOY_TOKEN", token)
                .output()
                .unwrap()
        }
    };
    let output = tokio::task::spawn_blocking(run).await.unwrap();
    let report: Value = serde_json::from_slice(&output.stdout)
        .unwrap_or_else(|_| panic!("no report: {}", String::from_utf8_lossy(&output.stderr)));
    let mut problems = Vec::new();
    for check in report["checks"].as_array().unwrap() {
        let detail = check["detail"].as_str().unwrap_or("");
        match check["outcome"].as_str() {
            Some("passed") => {}
            Some("skipped") if detail == SKIPPED => {}
            _ => problems.push(format!("{}: {} {detail}", check["id"], check["outcome"])),
        }
    }
    assert!(problems.is_empty() && report["passed"] == true, "{}", problems.join("\n"));
    assert!(report["checks"].as_array().unwrap().len() > 100);
}

#[tokio::test]
async fn sqlite_at_an_address_with_a_path() {
    let port = free_port();
    let address = format!("http://localhost:{port}/acme/hosting");
    let mut program = Program::start(&address, port, Vec::new());
    program.ready().await;
    conforms(&program, &address).await;
    assert!(program.stop().success());
}

#[tokio::test]
async fn postgres_behind_an_alternating_forwarder() {
    let Some(database) = postgres().await else { return };
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = format!("http://localhost:{}", listener.local_addr().unwrap().port());
    let variables = || {
        vec![
            ("TELO_CONTROL_PLANE_DATABASE_URL", database.clone()),
            ("TELO_CONTROL_PLANE_ENCRYPTION_KEY", "q83vEjRWeJCrze8SNFZ4kKvN7xI0VniQq83vEjRWeJA".to_owned()),
        ]
    };
    let blobs = support::state_dir();
    let start = || {
        let mut variables = variables();
        variables.push(("TELO_CONTROL_PLANE_BLOB_URL", format!("file://{}", blobs.path().display())));
        Program::start(&address, free_port(), variables)
    };
    // At once: one of them makes the schema.
    let (mut one, mut two) = (start(), start());
    one.ready().await;
    two.ready().await;
    let ports = [one.port, two.port];
    let http = HttpClient::tcp(None, EgressPolicy::open());
    let turn = Arc::new(AtomicUsize::new(0));
    let handler = move |request, _| forwarded(http.clone(), request, ports[turn.fetch_add(1, Ordering::SeqCst) % 2]);
    let options = ServerOptions { body_bytes: 1 << 30, ..ServerOptions::default() };
    let forwarder = tokio::spawn(serve(Listener::Tcp(listener), options, handler, std::future::pending()));
    conforms(&one, &address).await;
    forwarder.abort();
    assert!(one.stop().success() && two.stop().success());
}

async fn forwarded(
    http: HttpClient,
    request: Request<telorun_http_transport::IncomingBody>,
    port: u16,
) -> Response<Body> {
    let (mut head, body) = request.into_parts();
    let mut uri = head.uri.into_parts();
    uri.scheme = Some(Scheme::HTTP);
    uri.authority = Some(format!("127.0.0.1:{port}").parse::<Authority>().unwrap());
    head.uri = Uri::from_parts(uri).unwrap();
    let body = if body.size() == Some(0) { Body::empty() } else { Body::streamed(body) };
    match http.send(Request::from_parts(head, body), Deadlines::default()).await {
        Ok(answer) => answer.map(Body::streamed),
        Err(error) => Response::builder().status(502).body(error.message.into()).unwrap(),
    }
}
