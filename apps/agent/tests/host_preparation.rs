//! A version prepared on This computer, as `telo-studio-server` does it: the host driver opened with a stand-in
//! telo release (this test executable run again, `stand-in`), a control plane of the test's own, and the loopback
//! relay the preparation reaches it through, which only that preparation may use. An archive version is prepared
//! and then deployed, a source is built and the archive it made is prepared, a request without the preparation's
//! token is refused, the relay is gone when the preparation is, and the time limit ends the child. Harness-less,
//! so the executable can be run again as the release.

use std::cell::RefCell;
use std::collections::BTreeMap;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use telo_agent::config::Config;
use telo_agent::control_plane::ControlPlane;
use telo_agent::driver::{Context, Driver, EnvironmentView, Replaced, Session, Surroundings};
use telo_agent::drivers::{open_host, HostRuntime, HostSeams};
use telo_agent::holdings::Holdings;
use telo_agent::machine::edge::{Edge, EdgeError, EdgeFacts, RouteStatus, RouteTable, Upstreams};
use telo_agent::platform::containment::{Keeper, Owner, Settings};
use telo_agent::Work;
use telo_agent_protocol::*;
use telorun_application_archive::{
    pack_archive, to_hex, ArchiveApplication, ArchiveFile, ArchiveIndex, ArchiveInput, ArchiveModule, ArchiveModuleKind,
    Gzip, PackOptions, Sha2Sha256,
};
use telorun_http_transport::http::{Method, StatusCode};
use telorun_http_transport::{
    serve, Body, EgressPolicy, HttpClient, IncomingBody, Listener, Peer, Request, Response, ServerOptions,
};
use tokio::sync::Notify;
use tokio::task::LocalSet;

const STAND_IN: &str = "stand-in";
const TELO: &str = "0.150.0";
const ENTRY: &str = "src/apps/shop/telo.yaml";
const APP_ENTRY: &str = "app/telo.yaml";
const TARGET: &str = "tgt_aaaaaaaaaaaaaaaaaaaaaa";
/// Where the stand-in says what it saw, and what it does besides.
const REPORT: &str = "STAND_IN_REPORT";
const DOES: &str = "STAND_IN_DOES";
const BUILT: &str = "STAND_IN_BUILT";
const BUILT_DIGEST: &str = "STAND_IN_BUILT_DIGEST";

fn main() {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    if arguments.first().map(String::as_str) == Some(STAND_IN) {
        stand_in(&arguments[1..]);
        return;
    }
    on_thread(|| async {
        an_archive_is_prepared_through_the_loopback_relay_and_deployed().await;
        a_source_is_built_stored_under_the_fencing_token_and_then_prepared().await;
        a_preparation_over_its_time_is_ended_with_its_relay().await;
    });
    println!("host_preparation: ok");
}

// ---- the stand-in telo release

/// What `telo deploy prepare` / `build` does with the mirror it is given, and what an instance does.
fn stand_in(arguments: &[String]) {
    match arguments.first().map(String::as_str) {
        Some("deploy") => deploy(&arguments[1..]),
        _ => instance(),
    }
}

fn flag(arguments: &[String], name: &str) -> String {
    let at = arguments.iter().position(|argument| argument == name).unwrap_or_else(|| panic!("no {name}"));
    arguments[at + 1].clone()
}

/// The status a request gets at a loopback port.
fn status_of(port: u16, path: &str) -> u16 {
    let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
    write!(stream, "GET {path} HTTP/1.1\r\nhost: mirror\r\nconnection: close\r\n\r\n").unwrap();
    let mut answer = String::new();
    stream.read_to_string(&mut answer).unwrap();
    answer.split(' ').nth(1).and_then(|status| status.parse().ok()).unwrap()
}

fn deploy(arguments: &[String]) {
    let environment = |name: &str| std::env::var(name).unwrap_or_else(|_| panic!("no {name}"));
    let mirrors = environment("TELO_OCI_MIRRORS");
    let source = environment("TELO_SOURCE_MIRROR");
    let base = mirrors.strip_prefix("*=http://127.0.0.1:").unwrap();
    let (port, token) = base.split_once('/').unwrap();
    let port: u16 = port.parse().unwrap();
    let sources = source.strip_prefix(&format!("http://127.0.0.1:{port}")).unwrap();
    let output = flag(arguments, "--output");
    let mut report = json!({
        "port": port,
        "pid": std::process::id(),
        "arguments": arguments,
        "cache": environment("TELO_CACHE_DIR"),
        "output": output,
        "cwd": std::env::current_dir().unwrap().display().to_string(),
        "withToken": status_of(port, &format!("/v2/{token}/acme/lib/manifests/1?ns=registry.example")),
        "sources": status_of(port, &format!("{sources}?url=https%3A%2F%2Fexample%2Fa.tar.gz")),
        "withoutToken": status_of(port, "/v2/acme/lib/manifests/1"),
        "wrongToken": status_of(port, &format!("/v2/{}/acme/lib/manifests/1", "0".repeat(token.len()))),
        "otherPath": status_of(port, &format!("/{token}/agent/v1/desired")),
    });
    std::fs::create_dir_all(environment("TELO_CACHE_DIR")).unwrap();
    std::fs::write(Path::new(&environment("TELO_CACHE_DIR")).join("fetched"), "x").unwrap();
    let document = match arguments[0].as_str() {
        "prepare" => {
            report["entryExists"] = Path::new(&flag(arguments, "--entry")).is_file().into();
            let closure = json!({
                "format": 1, "entry": APP_ENTRY, "application": { "name": "Shop" }, "inputs": {},
                "needs": { "needs": [] },
            });
            std::fs::write(Path::new(&output).join("closure.json"), closure.to_string()).unwrap();
            json!({ "contract": 1, "ok": true })
        }
        _ => {
            report["entryExists"] = Path::new(&arguments[1]).is_file().into();
            let file = Path::new(&output).join("shop.tar.gz");
            std::fs::create_dir_all(&output).unwrap();
            std::fs::copy(environment(BUILT), &file).unwrap();
            let archive = json!({ "file": file.display().to_string(), "digest": environment(BUILT_DIGEST) });
            json!({ "contract": 2, "ok": true, "archive": archive })
        }
    };
    std::fs::write(environment(REPORT), report.to_string()).unwrap();
    eprintln!("stand-in progress");
    if std::env::var(DOES).as_deref() == Ok("sleep") {
        std::thread::sleep(Duration::from_secs(120));
    }
    println!("{document}");
}

/// An instance of the prepared application: it says whether its closure holds the app.
fn instance() {
    let health = std::env::var("TELO_HOST_HEALTH_LISTEN").unwrap();
    let port: u16 = std::env::var("PORT").unwrap().parse().unwrap();
    let closure = Path::new(&std::env::var("TELO_CACHE_DIR").unwrap()).parent().unwrap().to_owned();
    let answer = format!("deployed:{}", closure.join(APP_ENTRY).is_file());
    let health = std::net::TcpListener::bind(health).unwrap();
    std::thread::spawn(move || serve_text(health, "ready".to_owned()));
    serve_text(std::net::TcpListener::bind(("127.0.0.1", port)).unwrap(), answer);
}

fn serve_text(listener: std::net::TcpListener, answer: String) {
    for mut stream in listener.incoming().flatten() {
        let mut head = [0u8; 1024];
        let _ = stream.read(&mut head);
        let head = format!("HTTP/1.1 200 OK\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{answer}", answer.len());
        let _ = stream.write_all(head.as_bytes());
    }
}

// ---- archives

/// A source archive of `files` below `src/`, entry first, as a packer writes one: its digest and bytes.
fn source_archive(files: &[(&str, &str)]) -> (String, Vec<u8>) {
    use aws_lc_rs::digest::{digest, SHA256};
    let hex = |bytes: &[u8]| to_hex(digest(&SHA256, bytes).as_ref());
    let index = format!("{{\n  \"format\": 1,\n  \"entry\": \"{}\"\n}}\n", files[0].0);
    let mut entries: Vec<(String, Vec<u8>)> =
        files.iter().map(|(path, content)| ((*path).to_owned(), content.as_bytes().to_vec())).collect();
    entries.sort();
    entries.insert(0, ("telo-source.json".to_owned(), index.into_bytes()));
    let mut listed: Vec<String> =
        entries.iter().map(|(path, content)| format!("644 {} {} {path}\n", content.len(), hex(content))).collect();
    listed.sort_by(|left, right| left.split(' ').nth(3).cmp(&right.split(' ').nth(3)));
    let listing = format!("telo-archive-1\n{}", listed.concat());
    let mut tar = Vec::new();
    for (path, content) in &entries {
        let mut block = [0u8; 512];
        let octal = |block: &mut [u8; 512], at: usize, width: usize, value: u64| {
            let digits = format!("{value:0>width$o}", width = width - 1);
            block[at..at + width - 1].copy_from_slice(digits.as_bytes());
        };
        block[..path.len()].copy_from_slice(path.as_bytes());
        block[257..265].copy_from_slice(b"ustar\x0000");
        block[156] = b'0';
        octal(&mut block, 100, 8, 0o644);
        octal(&mut block, 108, 8, 0);
        octal(&mut block, 116, 8, 0);
        octal(&mut block, 124, 12, content.len() as u64);
        octal(&mut block, 136, 12, 0);
        octal(&mut block, 329, 8, 0);
        octal(&mut block, 337, 8, 0);
        let sum: u64 = block[..148].iter().chain(&block[156..]).map(|byte| u64::from(*byte)).sum::<u64>() + 8 * 32;
        octal(&mut block, 148, 7, sum);
        block[155] = b' ';
        tar.extend_from_slice(&block);
        tar.extend_from_slice(content);
        tar.resize(tar.len().div_ceil(512) * 512, 0);
    }
    tar.resize(tar.len() + 1024, 0);
    let (mut gzip, mut bytes) = (Gzip::new(), Vec::new());
    gzip.write(&tar, &mut bytes);
    gzip.finish(&mut bytes);
    (format!("sha256:{}", hex(listing.as_bytes())), bytes)
}

/// The application archive a build writes.
fn built() -> (String, Vec<u8>) {
    let module =
        ArchiveModule { path: "app/telo.yaml".into(), name: "Shop".into(), kind: ArchiveModuleKind::Application };
    let index = ArchiveIndex {
        built_by: "0.150.0".into(),
        application: ArchiveApplication { name: "Shop".into(), version: None },
        entry: "app/telo.yaml".into(),
        modules: vec![module],
    };
    let content = "kind: Telo.Application\n";
    let file =
        ArchiveInput::File(ArchiveFile { path: "app/telo.yaml".into(), executable: false, size: content.len() as u64 });
    let options = PackOptions { files: vec![file], index: Some(index), links: false, bounds: None };
    let mut bytes = Vec::new();
    let packed = pack_archive::<Sha2Sha256, _>(options, |_: &ArchiveFile| Ok(content.as_bytes()), &mut bytes).unwrap();
    (packed.digest, bytes)
}

// ---- the control plane

#[derive(Default)]
struct Plane {
    archives: BTreeMap<String, Vec<u8>>,
    closures: BTreeMap<String, Vec<u8>>,
    /// `(path, authorization)` of each read of the mirror.
    mirror: Vec<(String, Option<String>)>,
    /// `(fencing token, digest)` of each closure and build stored.
    closures_stored: Vec<(Option<String>, String)>,
    builds_stored: Vec<(Option<String>, String)>,
}

async fn control_plane(plane: Arc<Mutex<Plane>>) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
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
            let path = head.uri.path().to_owned();
            let name = path.rsplit('/').next().unwrap_or_default().replace("%3A", ":");
            let stored = |digest: &str| json!({ "key": name, "digest": digest, "stored": true }).to_string().into_bytes();
            match (&head.method, path.as_str()) {
                (&Method::GET, path) if path.starts_with("/agent/v1/archives/") => {
                    match plane.lock().unwrap().archives.get(&name) {
                        Some(bytes) => answer(200, bytes.clone()),
                        None => answer(404, Vec::new()),
                    }
                }
                (&Method::GET, path) if path.starts_with("/agent/v1/closures/") => {
                    match plane.lock().unwrap().closures.get(&name) {
                        Some(bytes) => answer(200, bytes.clone()),
                        None => answer(404, Vec::new()),
                    }
                }
                (&Method::PUT, path) if path.starts_with("/agent/v1/closures/") => {
                    let bytes = body.read_to_end(u64::MAX).await.unwrap().to_vec();
                    let digest = header("telo-closure-digest").unwrap_or_default();
                    let mut plane = plane.lock().unwrap();
                    plane.closures_stored.push((header("telo-fencing-token"), digest.clone()));
                    plane.closures.insert(name.clone(), bytes);
                    answer(201, stored(&digest))
                }
                (&Method::PUT, path) if path.starts_with("/agent/v1/builds/") => {
                    let bytes = body.read_to_end(u64::MAX).await.unwrap().to_vec();
                    let digest = header("telo-archive-digest").unwrap_or_default();
                    let mut plane = plane.lock().unwrap();
                    plane.builds_stored.push((header("telo-fencing-token"), digest.clone()));
                    plane.archives.insert(digest.clone(), bytes);
                    answer(201, stored(&digest))
                }
                (&Method::GET, path) if path.starts_with("/v2/") || path == "/sources" => {
                    let target = head.uri.path_and_query().map(|target| target.to_string()).unwrap_or_default();
                    plane.lock().unwrap().mirror.push((target, header("authorization")));
                    answer(200, b"mirror".to_vec())
                }
                _ => answer(404, Vec::new()),
            }
        }
    };
    tokio::spawn(serve(Listener::Tcp(listener), ServerOptions::default(), handler, std::future::pending()));
    address
}

// ---- one computer

#[derive(Default)]
struct Tables(RefCell<RouteTable>);

struct RecordingEdge(Rc<Tables>);

impl Edge for RecordingEdge {
    fn apply<'a>(&'a self, table: &'a RouteTable) -> Work<'a, Result<(), EdgeError>> {
        *self.0 .0.borrow_mut() = table.clone();
        Box::pin(std::future::ready(Ok(())))
    }

    fn retry_window(&self) -> Duration {
        Duration::from_millis(400)
    }

    fn status(&self, _: &str, _: &str, _: &RouteAddress) -> Option<RouteStatus> {
        None
    }

    fn facts(&self) -> EdgeFacts {
        EdgeFacts::default()
    }

    fn teardown(&self) -> Work<'_, Result<(), EdgeError>> {
        Box::pin(std::future::ready(Ok(())))
    }
}

fn owner() -> Owner {
    Owner::new(Settings {
        stop_grace: Duration::from_secs(2),
        keeper: Keeper::Program(PathBuf::from(env!("CARGO_BIN_EXE_telo-agent"))),
        report: Arc::new(|said| eprintln!("{said}")),
    })
    .unwrap()
}

struct Computer {
    _state: tempfile::TempDir,
    driver: Rc<dyn Driver>,
    holdings: Rc<Holdings>,
    tables: Rc<Tables>,
}

/// This computer with `settings` of its configuration, its control plane at `address`.
async fn open(address: &str, settings: &str) -> Computer {
    let state = tempfile::tempdir().unwrap();
    let tables = Rc::new(Tables::default());
    let replaced = Replaced {
        edge: Some(Rc::new(RecordingEdge(Rc::clone(&tables))) as Rc<dyn Edge>),
        healthy_for: Some(Duration::from_millis(50)),
        graphical: Some(Err("no graphical session in a test".to_owned())),
        ..Replaced::default()
    };
    let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    let config = format!("proxy: {{ behind: {{ listen: 127.0.0.1:{port} }} }}\n{settings}");
    let surroundings = Surroundings {
        state: state.path().to_owned(),
        machine: "test".to_owned(),
        config: Rc::new(Config::load(Some(&config)).unwrap()),
        replaced,
    };
    let telo = HostRuntime {
        program: std::env::current_exe().unwrap(),
        arguments: vec![STAND_IN.to_owned()],
        version: TELO.to_owned(),
        libc: None,
    };
    let seams = HostSeams { telo, caddy: PathBuf::new(), router: None, owner: owner() };
    let opened = open_host(surroundings, seams).await.unwrap();
    let holdings = Rc::new(Holdings::load(opened.ledger).await.unwrap());
    let http = HttpClient::tcp(None, EgressPolicy::open());
    let session = Session {
        control_plane: ControlPlane::new(address, "agt_a", "secret", http),
        keys: SealingKeyPair::generate().unwrap(),
        target_id: TARGET.into(),
    };
    let context = Context {
        holdings: Rc::clone(&holdings),
        session: Rc::new(session),
        changed: Rc::new(Notify::new()),
        settings: Rc::default(),
        session_base_domain: Rc::new(RefCell::new(None)),
        edge_host: Rc::default(),
        control_plane_hosts: Rc::default(),
    };
    opened.driver.start(context).await.unwrap();
    Computer { _state: state, driver: opened.driver, holdings, tables }
}

fn runtime() -> Runtime {
    let digest = format!("sha256:{}", "a".repeat(64));
    Runtime {
        telo: TELO.into(),
        kernel: "node".into(),
        artifacts: vec![RuntimeArtifact::Image(ImageArtifact { reference: "a/b:c".into(), digest })],
    }
}

fn platform() -> ClosurePlatform {
    let os = match std::env::consts::OS {
        "macos" => "darwin",
        other => other,
    };
    let arch = match std::env::consts::ARCH {
        "x86_64" => "amd64",
        "aarch64" => "arm64",
        other => other,
    };
    ClosurePlatform { os: os.into(), arch: arch.into(), libc: None, abi: "node-24".into() }
}

fn item(id: char, version: PreparedVersion, entry: &str, contract: u64) -> PresentPreparation {
    PresentPreparation {
        id: format!("prp_{}", id.to_string().repeat(22)),
        generation: 1,
        key: format!("sha256:{}", "a".repeat(64)),
        fencing_token: 7,
        version,
        runtime: runtime(),
        platform: platform(),
        contract,
        entry: entry.into(),
    }
}

/// `path`, below the computer's state directory `state`, by its real path. Only `state` is resolved: a
/// preparation's tree is removed as its preparation ends, so nothing of it is read.
fn real(state: &Path, path: &Path) -> PathBuf {
    let root = std::fs::canonicalize(state).unwrap();
    let below = path.strip_prefix(state).or_else(|_| path.strip_prefix(&root));
    let below = below.unwrap_or_else(|_| panic!("{} is not below {}", path.display(), state.display()));
    root.join(below.components().collect::<PathBuf>())
}

fn on_thread<T, F: std::future::Future<Output = T>>(work: impl FnOnce() -> F) -> T {
    let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    // Dropped before the runtime: its tasks own the children, whose pipes Windows reads on blocking threads
    // that the runtime's drop waits for.
    let tasks = LocalSet::new();
    runtime.block_on(tasks.run_until(work()))
}

fn reported(path: &Path) -> Value {
    serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap()
}

async fn until(what: &str, mut is_so: impl AsyncFnMut() -> bool) {
    let until = Instant::now() + Duration::from_secs(30);
    while !is_so().await {
        assert!(Instant::now() < until, "{what} never");
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
}

/// Whether nothing listens at `port` of loopback any more.
async fn closed(port: u16) -> bool {
    tokio::task::spawn_blocking(move || TcpStream::connect(("127.0.0.1", port)).is_err()).await.unwrap()
}

/// What the stand-in saw of its way out: only its token's use was answered, and each of that was read with the
/// agent's credential and without the token.
fn assert_relay_held(report: &Value, plane: &Plane) {
    assert_eq!(report["withToken"], 200, "{report}");
    assert_eq!(report["sources"], 200, "{report}");
    for refused in ["withoutToken", "wrongToken", "otherPath"] {
        assert_eq!(report[refused], 403, "{refused}: {report}");
    }
    let paths: Vec<_> = plane.mirror.iter().map(|(path, _)| path.as_str()).collect();
    assert_eq!(paths.len(), 2, "{paths:?}");
    assert!(paths.contains(&"/v2/acme/lib/manifests/1?ns=registry.example"), "{paths:?}");
    assert!(paths.contains(&"/sources?url=https%3A%2F%2Fexample%2Fa.tar.gz"), "{paths:?}");
    assert!(plane.mirror.iter().all(|(_, authorization)| authorization.as_deref().is_some_and(|of| of.starts_with("Basic "))));
}

fn asked(address: SocketAddr) -> Option<String> {
    let mut stream = TcpStream::connect_timeout(&address, Duration::from_secs(2)).ok()?;
    stream.set_read_timeout(Some(Duration::from_secs(5))).ok()?;
    write!(stream, "GET / HTTP/1.1\r\nhost: shop.localhost\r\nconnection: close\r\n\r\n").ok()?;
    let mut answer = String::new();
    stream.read_to_string(&mut answer).ok()?;
    answer.split("\r\n\r\n").nth(1).map(str::to_owned)
}

fn desired(deployment: Deployment) -> Desired {
    let environment = DesiredEnvironment::Present(PresentEnvironment {
        environment_id: format!("env_{:a<22}", "shop"),
        generation: 1,
        names: EnvironmentNames { project: "acme".into(), stage: "production".into(), app: "shop".into(), label: "shop".into() },
        deployment: Some(deployment),
        retained: Vec::new(),
        replicas: 1,
        suspended: false,
        routes: vec![Route {
            need: "publicUrl".into(),
            at: RouteAddress::Host(HostAddress { host: "shop.localhost".into() }),
            port: "http".into(),
            r#use: RouteUse::Address,
            certificate: CertificatePolicy::Acme,
            forwarded_from: Vec::new(),
            certificate_attempt: 0,
        }],
        hold_seconds: 45,
    });
    Desired {
        protocol: Protocol::TeloAgent,
        generation: 1,
        cursor: "1".into(),
        more: false,
        listing: Some(Listing { complete: true }),
        removed: Vec::new(),
        features: Vec::new(),
        control_plane_ca: None,
        control_plane_sealing_key: SealingKeyPair::generate().unwrap().sealing_key(),
        release: None,
        settings: TargetSettings { generation: 1, values: serde_json::Map::new(), grants: Vec::new() },
        teardown: None,
        deployments: vec![environment],
        volumes: Vec::new(),
        preparations: Vec::new(),
        log_tails: Vec::new(),
        checks: Vec::new(),
        forwards: Vec::new(),
        session_base_domain: None,
        sessions: None,
        shares: None,
        edge_intermediate: None,
        edge_host: None,
        control_plane_hosts: None,
    }
}

fn deployment(version: PreparedVersion, closure: ClosureReference) -> Deployment {
    let variable = |name: &str, source| EnvironmentVariable { name: name.to_owned(), source, need: None };
    Deployment {
        id: format!("dpl_{:a<22}", "1"),
        trigger: Trigger::Deploy,
        application: DeployedApplication { name: "Shop".into(), version: None },
        closure,
        version,
        provenance: None,
        origin: None,
        platform: platform(),
        runtime: runtime(),
        entry: APP_ENTRY.into(),
        ports: vec![ApplicationPort { name: "http".into(), port: 8080, protocol: PortProtocol::Tcp }],
        main_port: Some("http".into()),
        environment: vec![variable("PORT", VariableSource::Port(PortSource { port: "http".into() }))],
        inputs: None,
        host_values: HostValues { public_url_template: None, public_url_secondary_template: None },
        mounts: Vec::new(),
        resources: Resources { cpu_millicores: 100, memory_mib: 64 },
        timeouts: Timeouts { start_seconds: 30, drain_seconds: 0, stop_seconds: 2 },
    }
}

// ---- the tests

async fn an_archive_is_prepared_through_the_loopback_relay_and_deployed() {
    let (digest, archive) = built();
    let plane = Arc::new(Mutex::new(Plane::default()));
    plane.lock().unwrap().archives.insert(digest.clone(), archive);
    let address = control_plane(Arc::clone(&plane)).await;
    let computer = open(&address, "").await;
    let report = tempfile::tempdir().unwrap();
    std::env::set_var(REPORT, report.path().join("report.json"));
    std::env::remove_var(DOES);
    let version = PreparedVersion::Archive(ArchiveVersion { digest: digest.clone() });
    let prepared = computer.driver.prepare(&item('1', version.clone(), APP_ENTRY, 1)).await;
    let prepared = prepared.unwrap_or_else(|failure| panic!("{:?}", failure.outcome));
    assert_eq!(prepared.contract.as_ref().map(|contract| contract.entry.as_str()), Some(APP_ENTRY));

    let saw = reported(&report.path().join("report.json"));
    let tree = Path::new(saw["output"].as_str().unwrap());
    assert_eq!(saw["entryExists"], true, "{saw}");
    // The OS reports the working directory by its real path (`/private/var/…` on macOS).
    let real = |value: &Value| real(computer._state.path(), Path::new(value.as_str().unwrap()));
    assert_eq!(real(&saw["cwd"]), real(&saw["output"]), "it runs in its tree");
    assert_eq!(Path::new(saw["cache"].as_str().unwrap()), tree.join("cache"));
    assert!(tree.starts_with(computer._state.path().join("preparations")));
    assert_relay_held(&saw, &plane.lock().unwrap());
    until("its relay gone", async || closed(saw["port"].as_u64().unwrap() as u16).await).await;
    assert_eq!(plane.lock().unwrap().closures_stored, [(Some("7".to_owned()), prepared.closure.digest.clone())]);

    // The closure it stored is what a deployment runs.
    let closure = ClosureReference {
        key: prepared.closure.key.clone(),
        digest: prepared.closure.digest.clone(),
        bytes: prepared.closure.bytes,
        missing: false,
    };
    let deployment = deployment(version, closure);
    let changed = computer.holdings.take(&desired(deployment.clone())).await.unwrap();
    computer.driver.apply(&changed);
    let environment = format!("env_{:a<22}", "shop");
    until("it serves", async || {
        let view: EnvironmentView = computer.driver.environment(&environment).unwrap_or_default();
        view.serving.as_ref().is_some_and(|serving| serving.deployment_id == deployment.id) && view.replicas.ready == 1
    })
    .await;
    let table = computer.tables.0.borrow().clone();
    let route = table.routes.iter().find(|route| route.environment_id == environment).unwrap();
    let Upstreams::Instances { endpoints, .. } = &route.upstreams else { panic!("{:?}", route.upstreams) };
    let answered = tokio::task::spawn_blocking({
        let at = endpoints[0];
        move || asked(at)
    })
    .await
    .unwrap();
    assert_eq!(answered.as_deref(), Some("deployed:true"));
    computer.driver.quit(None).await;
}

async fn a_source_is_built_stored_under_the_fencing_token_and_then_prepared() {
    let (source_digest, source) = source_archive(&[(ENTRY, "kind: Telo.Application\n"), ("src/package.json", "{}\n")]);
    let (built_digest, built_bytes) = built();
    let plane = Arc::new(Mutex::new(Plane::default()));
    plane.lock().unwrap().archives.insert(source_digest.clone(), source);
    let address = control_plane(Arc::clone(&plane)).await;
    let computer = open(&address, "").await;
    let directory = tempfile::tempdir().unwrap();
    std::fs::write(directory.path().join("built.tar.gz"), &built_bytes).unwrap();
    std::env::set_var(BUILT, directory.path().join("built.tar.gz"));
    std::env::set_var(BUILT_DIGEST, &built_digest);
    std::env::set_var(REPORT, directory.path().join("report.json"));
    std::env::remove_var(DOES);

    let built = computer.driver.prepare(&item('2', PreparedVersion::Source(SourceVersion { digest: source_digest }), ENTRY, 2)).await;
    let built = built.unwrap_or_else(|failure| panic!("{:?}", failure.outcome));
    assert_eq!((built.closure.digest.as_str(), built.contract.is_none()), (built_digest.as_str(), true));
    let saw = reported(&directory.path().join("report.json"));
    assert_eq!(saw["entryExists"], true, "{saw}");
    let tree = Path::new(saw["cwd"].as_str().unwrap());
    assert_eq!(saw["arguments"][0], "build");
    // Each by its real path: the OS reports the working directory as one (`/private/var/…` on macOS).
    let real = |path: &Path| real(computer._state.path(), path);
    assert_eq!(real(Path::new(saw["arguments"][1].as_str().unwrap())), real(&tree.join("source").join(ENTRY)));
    let root = saw["arguments"].as_array().unwrap().iter().position(|argument| argument == "--root").unwrap();
    assert_eq!(real(Path::new(saw["arguments"][root + 1].as_str().unwrap())), real(&tree.join("source/src")));
    let output = Path::new(saw["output"].as_str().unwrap());
    assert_eq!((real(output.parent().unwrap()), output.file_name()), (real(tree), Some("out".as_ref())));
    assert_relay_held(&saw, &plane.lock().unwrap());
    until("its relay gone", async || closed(saw["port"].as_u64().unwrap() as u16).await).await;
    assert_eq!(plane.lock().unwrap().builds_stored, [(Some("7".to_owned()), built_digest.clone())]);

    // The control plane prepares what was built as it would an uploaded archive.
    let version = PreparedVersion::Archive(ArchiveVersion { digest: built_digest });
    let prepared = computer.driver.prepare(&item('3', version, APP_ENTRY, 1)).await;
    let prepared = prepared.unwrap_or_else(|failure| panic!("{:?}", failure.outcome));
    assert!(prepared.contract.is_some());
    computer.driver.quit(None).await;
}

async fn a_preparation_over_its_time_is_ended_with_its_relay() {
    let (digest, archive) = built();
    let plane = Arc::new(Mutex::new(Plane::default()));
    plane.lock().unwrap().archives.insert(digest.clone(), archive);
    let address = control_plane(Arc::clone(&plane)).await;
    let computer = open(&address, "limits: { preparation: { timeoutSeconds: 2 } }").await;
    let directory = tempfile::tempdir().unwrap();
    std::env::set_var(REPORT, directory.path().join("report.json"));
    std::env::set_var(DOES, "sleep");
    let version = PreparedVersion::Archive(ArchiveVersion { digest });
    let started = Instant::now();
    let failed = computer.driver.prepare(&item('4', version, APP_ENTRY, 1)).await.err().unwrap();
    std::env::remove_var(DOES);
    assert!(started.elapsed() < Duration::from_secs(30));
    assert!(!failed.again);
    assert!(failed.outcome.detail.clone().unwrap_or_default().contains("longer than 2 seconds"), "{:?}", failed.outcome);
    let saw = reported(&directory.path().join("report.json"));
    until("its relay gone", async || closed(saw["port"].as_u64().unwrap() as u16).await).await;
    if cfg!(target_os = "linux") {
        let pid = saw["pid"].as_u64().unwrap();
        until("its child gone", async || !Path::new(&format!("/proc/{pid}")).exists()).await;
    }
    computer.driver.quit(None).await;
}
