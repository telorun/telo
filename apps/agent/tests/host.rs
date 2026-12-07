//! The host driver, as `telo-studio-server` opens it: instances are real child processes of a stand-in telo
//! release — this test executable run again as `as_telo` — listening on loopback ports the driver gives them,
//! contained by `platform::containment`. The edge is the test's own, which records each table, but in the one
//! test that runs the native Caddy (`TELO_REQUIRE_DOCKER_TESTS=1`, Linux: the pinned image's executable).

use std::cell::RefCell;
use std::collections::BTreeSet;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::Arc;
use std::time::{Duration, Instant};

use telo_agent::config::Config;
use telo_agent::control_plane::ControlPlane;
use telo_agent::driver::{Context, Driver, EnvironmentView, Output, OutputRequest, Replaced, Session, Surroundings};
use telo_agent::drivers::{open_host, HostProgram, HostRuntime, HostSeams};
use telo_agent::holdings::Holdings;
use telo_agent::identity::{Enrolled, Identity};
use telo_agent::teardown::{self, Begun};
use telo_agent::machine::edge::{Edge, EdgeError, EdgeFacts, RouteStatus, RouteTable, Upstreams};
use telo_agent::platform::containment::{Keeper, Owner, Settings};
use telo_agent::Work;
use telo_agent_protocol::*;
use telorun_http_transport::{EgressPolicy, HttpClient};
use tokio::sync::Notify;
use tokio::task::LocalSet;

const CLOSURE: &str = "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
/// A desktop app's: its contract's needs report holds a `Telo.DesktopHost` need naming the port `window`.
const DESKTOP: &str = "sha256:dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd";
const TELO: &str = "0.150.0";
/// What the stand-in does, by the variable its deployment gives it.
const DOES: &str = "STAND_IN_DOES";
const MARK: &str = "STAND_IN_MARK";
const VOLUME: &str = "vol_aaaaaaaaaaaaaaaaaaaaaa";
/// The port a session's app is given, by the variable its item names.
const SESSION_APP_PORT: &str = "SESSION_APP_PORT";
const SESSION: &str = "k3x9q2";
const TARGET: &str = "tgt_aaaaaaaaaaaaaaaaaaaaaa";

/// The stand-in telo release: run with the instance's values, it answers `/readyz` at its health listener (503
/// where it is to be `unready`) and its mark at `PORT`; `/exit` ends it with status 1, `/close` with 0 (as a
/// desktop app whose user closed its last window). It writes its environment to `environment` in its state
/// directory. A session's app answers `session app` at `SESSION_APP_PORT`. Run as a test, with no such values, it
/// does nothing.
#[test]
fn as_telo() {
    if let Ok(port) = std::env::var(SESSION_APP_PORT) {
        serve(TcpListener::bind(("127.0.0.1", port.parse::<u16>().unwrap())).unwrap(), "200 OK", "session app".to_owned());
    }
    let Ok(health) = std::env::var("TELO_HOST_HEALTH_LISTEN") else { return };
    let mark = std::env::var(MARK).unwrap_or_default();
    if let Ok(directory) = std::env::var("TELO_NEED_DATA__PATH") {
        std::fs::write(Path::new(&directory).join("written"), &mark).unwrap();
    }
    let environment: Vec<String> = std::env::vars().map(|(name, value)| format!("{name}={value}")).collect();
    let state = std::env::var("TELO_HOST_STATE_DIR").unwrap();
    std::fs::write(Path::new(&state).join("environment"), environment.join("\n")).unwrap();
    println!("started {mark}");
    eprintln!("on stderr {mark}");
    if std::env::var(DOES).as_deref() == Ok("stubborn") {
        ignore_terminate();
    }
    let health = TcpListener::bind(&health).unwrap();
    let status = if std::env::var(DOES).as_deref() == Ok("unready") { "503 Service Unavailable" } else { "200 OK" };
    std::thread::spawn(move || serve(health, status, "ready".to_owned()));
    let port: u16 = std::env::var("PORT").unwrap().parse().unwrap();
    serve(TcpListener::bind(("127.0.0.1", port)).unwrap(), "200 OK", mark);
}

/// Ignores SIGTERM, as an app that does not end when asked to; returns once the handler is in place.
#[cfg(unix)]
fn ignore_terminate() {
    let (ready, registered) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        runtime.block_on(async {
            let mut terminate = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()).unwrap();
            ready.send(()).unwrap();
            loop {
                terminate.recv().await;
            }
        });
    });
    registered.recv().unwrap();
}

#[cfg(not(unix))]
fn ignore_terminate() {}

fn serve(listener: TcpListener, status: &str, answer: String) {
    for stream in listener.incoming().flatten() {
        let mut reader = BufReader::new(stream.try_clone().unwrap());
        let mut first = String::new();
        let _ = reader.read_line(&mut first);
        if first.contains("/exit") {
            std::process::exit(1);
        }
        if first.contains("/close") {
            std::process::exit(0);
        }
        let mut stream = stream;
        let body = answer.as_bytes();
        let head = format!("HTTP/1.1 {status}\r\ncontent-length: {}\r\nconnection: close\r\n\r\n", body.len());
        let _ = stream.write_all(head.as_bytes()).and_then(|()| stream.write_all(body));
    }
}

/// The stand-in's program and the words before telo's own.
fn stand_in() -> HostRuntime {
    HostRuntime {
        program: std::env::current_exe().unwrap(),
        arguments: ["as_telo", "--exact", "--nocapture", "--test-threads=1", "--"].map(str::to_owned).to_vec(),
        version: TELO.to_owned(),
        libc: (std::env::consts::OS == "linux").then(|| "gnu".to_owned()),
    }
}

/// The table the driver handed over last, which outlives the agent.
#[derive(Default)]
struct Tables {
    last: RefCell<RouteTable>,
    loads: RefCell<usize>,
}

struct RecordingEdge(Rc<Tables>);

impl Edge for RecordingEdge {
    fn apply<'a>(&'a self, table: &'a RouteTable) -> Work<'a, Result<(), EdgeError>> {
        if *self.0.last.borrow() != *table {
            *self.0.loads.borrow_mut() += 1;
            *self.0.last.borrow_mut() = table.clone();
        }
        Box::pin(std::future::ready(Ok(())))
    }

    fn retry_window(&self) -> Duration {
        Duration::from_millis(400)
    }

    fn status(&self, _: &str, _: &str, _: &RouteAddress) -> Option<RouteStatus> {
        Some(RouteStatus {
            routing: RoutingState::Routed,
            tls: TlsState::Unknown,
            certificate: None,
            message: None,
            checked_at: None,
        })
    }

    fn facts(&self) -> EdgeFacts {
        EdgeFacts::default()
    }

    fn teardown(&self) -> Work<'_, Result<(), EdgeError>> {
        Box::pin(std::future::ready(Ok(())))
    }
}

/// A desktop app's deployment: its windows show the port `window`, which its variable `WINDOW_PORT` names.
fn desktop(id: &str) -> Deployment {
    let mut deployment = deployment(id, "serve", false);
    deployment.closure = ClosureReference { key: DESKTOP.into(), digest: DESKTOP.into(), bytes: 1, missing: false };
    deployment.version = PreparedVersion::Archive(ArchiveVersion { digest: DESKTOP.into() });
    deployment.ports.push(ApplicationPort { name: "window".into(), port: 7000, protocol: PortProtocol::Tcp });
    let window = VariableSource::Port(PortSource { port: "window".into() });
    deployment.environment.push(EnvironmentVariable { name: "WINDOW_PORT".into(), source: window, need: None });
    deployment
}

fn deployment(id: &str, does: &str, single_writer: bool) -> Deployment {
    let variable = |name: &str, source| EnvironmentVariable { name: name.to_owned(), source, need: None };
    Deployment {
        id: format!("dpl_{id:a<22}"),
        trigger: Trigger::Deploy,
        application: DeployedApplication { name: "Shop".into(), version: None },
        closure: ClosureReference { key: CLOSURE.into(), digest: CLOSURE.into(), bytes: 1, missing: false },
        version: PreparedVersion::Archive(ArchiveVersion { digest: CLOSURE.into() }),
        provenance: None,
        origin: None,
        platform: ClosurePlatform {
            os: match std::env::consts::OS {
                "macos" => "darwin".into(),
                other => other.into(),
            },
            arch: match std::env::consts::ARCH {
                "x86_64" => "amd64".into(),
                "aarch64" => "arm64".into(),
                other => other.into(),
            },
            libc: None,
            abi: "node-24".into(),
        },
        runtime: Runtime {
            telo: TELO.into(),
            kernel: "node".into(),
            artifacts: vec![RuntimeArtifact::Image(ImageArtifact { reference: "a/b:c".into(), digest: CLOSURE.into() })],
        },
        entry: "app/telo.yaml".into(),
        // Every app of the test declares 8080: none listens there.
        ports: vec![ApplicationPort { name: "http".into(), port: 8080, protocol: PortProtocol::Tcp }],
        main_port: Some("http".into()),
        environment: vec![
            variable("PORT", VariableSource::Port(PortSource { port: "http".into() })),
            variable(MARK, VariableSource::Value(ValueSource { value: id.to_owned() })),
            variable(DOES, VariableSource::Value(ValueSource { value: does.to_owned() })),
        ],
        inputs: None,
        host_values: HostValues { public_url_template: None, public_url_secondary_template: None },
        mounts: match single_writer {
            true => vec![VolumeMount { volume_id: VOLUME.into(), at: "needs/data".into(), access: VolumeAccess::SingleWriter }],
            false => Vec::new(),
        },
        resources: Resources { cpu_millicores: 100, memory_mib: 64 },
        timeouts: Timeouts { start_seconds: 30, drain_seconds: 0, stop_seconds: 2 },
    }
}

/// An environment's id, by the name its host is made of.
fn id(name: &str) -> String {
    format!("env_{name:a<22}")
}

fn environment(name: &str, generation: u64, deployment: Deployment) -> DesiredEnvironment {
    DesiredEnvironment::Present(PresentEnvironment {
        environment_id: id(name),
        generation,
        names: EnvironmentNames { project: "acme".into(), stage: "production".into(), app: "shop".into(), label: name.into() },
        deployment: Some(deployment),
        retained: Vec::new(),
        replicas: 1,
        suspended: false,
        routes: vec![Route {
            need: "publicUrl".into(),
            at: RouteAddress::Host(HostAddress { host: format!("{name}.localhost") }),
            port: "http".into(),
            r#use: RouteUse::Address,
            certificate: CertificatePolicy::Acme,
            forwarded_from: Vec::new(),
            certificate_attempt: 0,
        }],
        hold_seconds: 45,
    })
}

fn desired(generation: u64, deployments: Vec<DesiredEnvironment>, features: Vec<String>) -> Desired {
    let volumes = deployments
        .iter()
        .filter_map(|of| match of {
            DesiredEnvironment::Present(present) => Some(present),
            DesiredEnvironment::Absent(_) => None,
        })
        .filter(|present| present.deployment.as_ref().is_some_and(|deployment| !deployment.mounts.is_empty()))
        .map(|present| {
            DesiredVolume::Present(PresentVolume {
                volume_id: VOLUME.into(),
                generation: 1,
                environment_id: present.environment_id.clone(),
                need: Some("data".into()),
                access: VolumeAccess::SingleWriter,
                size_mib: 64,
                offering: None,
                copy: None,
            })
        })
        .collect();
    Desired {
        protocol: Protocol::TeloAgent,
        generation,
        cursor: generation.to_string(),
        more: false,
        listing: Some(Listing { complete: true }),
        removed: Vec::new(),
        features,
        control_plane_ca: None,
        control_plane_sealing_key: SealingKeyPair::generate().unwrap().sealing_key(),
        release: None,
        settings: TargetSettings { generation: 1, values: serde_json::Map::new(), grants: Vec::new() },
        teardown: None,
        deployments,
        volumes,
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

/// One computer's driver, as `telo-studio-server` opens it.
struct Computer {
    state: tempfile::TempDir,
    driver: Rc<dyn Driver>,
    holdings: Rc<Holdings>,
    tables: Rc<Tables>,
    generation: RefCell<u64>,
    /// What every answer's features hold.
    features: RefCell<Vec<String>>,
    /// The key the control plane seals for this computer to.
    keys: SealingKeyPair,
}

fn owner() -> Owner {
    Owner::new(Settings {
        stop_grace: Duration::from_secs(2),
        keeper: Keeper::Program(PathBuf::from(env!("CARGO_BIN_EXE_telo-agent"))),
        report: Arc::new(|said| eprintln!("{said}")),
    })
    .unwrap()
}

impl Computer {
    /// With the test's edge, or, `native`, the driver's own: the native Caddy at `caddy`.
    async fn open(native: bool, caddy: PathBuf, edge_port: u16) -> Self {
        Self::open_at(tempfile::tempdir().unwrap(), native, caddy, edge_port).await
    }

    /// On the state of a computer before, in a graphical session of the test's.
    async fn open_at(state: tempfile::TempDir, native: bool, caddy: PathBuf, edge_port: u16) -> Self {
        Self::open_with(state, native, caddy, edge_port, Ok("the test's session".to_owned()), None, "http://localhost:9").await
    }

    /// In the graphical session `graphical` says, with the session router `router`, the base domain `localhost`
    /// and the control plane at `control_plane`.
    async fn open_with(
        state: tempfile::TempDir,
        native: bool,
        caddy: PathBuf,
        edge_port: u16,
        graphical: Result<String, String>,
        router: Option<HostProgram>,
        control_plane: &str,
    ) -> Self {
        Self::open_as(stand_in(), state, native, caddy, edge_port, graphical, router, control_plane).await
    }

    /// As [`Self::open_with`], the bundled release being `telo`.
    #[allow(clippy::too_many_arguments)]
    async fn open_as(
        telo: HostRuntime,
        state: tempfile::TempDir,
        native: bool,
        caddy: PathBuf,
        edge_port: u16,
        graphical: Result<String, String>,
        router: Option<HostProgram>,
        control_plane: &str,
    ) -> Self {
        let tables = Rc::new(Tables::default());
        let replaced = Replaced {
            edge: (!native).then(|| Rc::new(RecordingEdge(Rc::clone(&tables))) as Rc<dyn Edge>),
            healthy_for: Some(Duration::from_millis(50)),
            graphical: Some(graphical),
            supervisor: Some(PathBuf::from(env!("CARGO_BIN_EXE_telo-agent"))),
            ..Replaced::default()
        };
        let config = format!("proxy: {{ behind: {{ listen: 127.0.0.1:{edge_port} }} }}");
        let surroundings = Surroundings {
            state: state.path().to_owned(),
            machine: "test".to_owned(),
            config: Rc::new(Config::load(Some(&config)).unwrap()),
            replaced,
        };
        let seams = HostSeams { telo, caddy, router, owner: owner() };
        let opened = open_host(surroundings, seams).await.unwrap();
        let holdings = Rc::new(Holdings::load(opened.ledger).await.unwrap());
        let http = HttpClient::tcp(None, EgressPolicy::open());
        let keys = SealingKeyPair::generate().unwrap();
        let session = Session {
            control_plane: ControlPlane::new(control_plane, "agt_a", "secret", http),
            keys: SealingKeyPair::from_private_key(&keys.private_key().unwrap()).unwrap(),
            target_id: TARGET.into(),
        };
        let context = Context {
            holdings: Rc::clone(&holdings),
            session: Rc::new(session),
            changed: Rc::new(Notify::new()),
            settings: Rc::default(),
            session_base_domain: Rc::new(RefCell::new(Some("localhost".to_owned()))),
            edge_host: Rc::default(),
            control_plane_hosts: Rc::default(),
        };
        opened.driver.start(context).await.unwrap();
        Self { state, driver: opened.driver, holdings, tables, generation: RefCell::new(0), features: RefCell::default(), keys }
    }

    async fn ask(&self, environments: Vec<DesiredEnvironment>) {
        self.take(environments, None).await;
    }

    /// Takes an answer holding `environments`, and the session `session` where one is given.
    async fn take(&self, environments: Vec<DesiredEnvironment>, session: Option<serde_json::Value>) {
        *self.generation.borrow_mut() += 1;
        // Taken as the agent takes an answer.
        let features = self.features.borrow().clone();
        self.driver.features(&features);
        let mut desired = desired(*self.generation.borrow(), environments, features);
        if let Some(item) = session {
            desired.features.push("sessions".to_owned());
            desired.session_base_domain = Some("localhost".to_owned());
            desired.sessions = Some(vec![serde_json::from_value(item).unwrap()]);
        }
        let changed = self.holdings.take(&desired).await.unwrap();
        // It is there as if it had been fetched, once something names it (what nothing names is collected): what
        // its contract says of its needs is what supplies a volume, and what makes a desktop app.
        let data = serde_json::json!({ "path": "data", "type": { "module": "Telo", "name": "DurableDirectory" }, "fields": { "path": { "env": "TELO_NEED_DATA__PATH" } } });
        let window = serde_json::json!({ "path": "window", "type": { "module": "Telo", "name": "DesktopHost" }, "parameters": { "identifier": "run.telo.shop", "productName": "Shop", "port": "window" } });
        for (digest, needs) in [(CLOSURE, vec![data.clone()]), (DESKTOP, vec![data, window])] {
            let closure = self.state.path().join("closures").join(&digest[7..]);
            if !closure.is_dir() {
                std::fs::create_dir_all(&closure).unwrap();
                let contract = serde_json::json!({
                    "format": 1, "entry": "app/telo.yaml", "application": { "name": "Shop" }, "inputs": {},
                    "needs": { "needs": needs },
                });
                std::fs::write(closure.join("closure.json"), contract.to_string()).unwrap();
            }
        }
        self.driver.apply(&changed);
    }

    async fn until(&self, id: &str, what: &str, is_so: impl Fn(&EnvironmentView) -> bool) -> EnvironmentView {
        let until = Instant::now() + Duration::from_secs(30);
        loop {
            let view = self.driver.environment(id).unwrap_or_default();
            if is_so(&view) {
                return view;
            }
            assert!(Instant::now() < until, "{what} never: {view:#?}");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    /// Where the route of an environment leads now.
    fn led(&self, id: &str) -> Vec<SocketAddr> {
        let table = self.tables.last.borrow();
        let route = table.routes.iter().find(|route| route.environment_id == id);
        match route.map(|route| &route.upstreams) {
            Some(Upstreams::Instances { endpoints, .. }) => endpoints.clone(),
            other => panic!("the route leads to {other:?}"),
        }
    }
}

fn serves(deployment: &Deployment) -> impl Fn(&EnvironmentView) -> bool + '_ {
    move |view| {
        view.serving.as_ref().is_some_and(|serving| serving.deployment_id == deployment.id)
            && view.replicas.ready == 1
            && view.instances.len() == 1
    }
}

/// What answers at an address, by a request of its own.
fn asked(address: SocketAddr, host: &str, path: &str) -> Option<String> {
    let mut stream = TcpStream::connect_timeout(&address, Duration::from_secs(2)).ok()?;
    stream.set_read_timeout(Some(Duration::from_secs(5))).ok()?;
    write!(stream, "GET {path} HTTP/1.1\r\nhost: {host}\r\nconnection: close\r\n\r\n").ok()?;
    let mut answer = String::new();
    stream.read_to_string(&mut answer).ok()?;
    answer.split("\r\n\r\n").nth(1).map(str::to_owned)
}

async fn until_answered(address: SocketAddr, host: &str, wanted: &str) {
    let until = Instant::now() + Duration::from_secs(30);
    loop {
        let answer = tokio::task::spawn_blocking({
            let host = host.to_owned();
            move || asked(address, &host, "/")
        })
        .await
        .unwrap();
        if answer.as_deref() == Some(wanted) {
            return;
        }
        assert!(Instant::now() < until, "{address} answers {answer:?}, not {wanted}");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

/// One life of the program: everything it began ends with the runtime.
fn on_thread<T, F: std::future::Future<Output = T>>(work: impl FnOnce() -> F) -> T {
    if std::env::var("TELO_AGENT_TEST_LOG").is_ok() {
        telo_agent::log::start();
    }
    let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    // Dropped before the runtime: its tasks own the children, whose pipes Windows reads on blocking threads
    // that the runtime's drop waits for.
    let tasks = LocalSet::new();
    runtime.block_on(tasks.run_until(work()))
}

/// An environment item with something of it changed.
fn changed(item: DesiredEnvironment, change: impl FnOnce(&mut PresentEnvironment)) -> DesiredEnvironment {
    let DesiredEnvironment::Present(mut present) = item else { unreachable!() };
    change(&mut present);
    DesiredEnvironment::Present(present)
}

/// What an instance's process was given, as it wrote it.
fn environment_of(computer: &Computer, instance: &str) -> std::collections::BTreeMap<String, String> {
    let file = computer.state.path().join("instances").join(instance).join("state").join("environment");
    let text = std::fs::read_to_string(file).unwrap();
    text.lines().filter_map(|line| line.split_once('=')).map(|(name, value)| (name.to_owned(), value.to_owned())).collect()
}

fn nowhere() -> PathBuf {
    PathBuf::from("caddy-is-not-run")
}

#[test]
fn an_environment_deploys_rolls_out_and_rolls_back_as_child_processes_on_loopback_ports_of_their_own() {
    on_thread(|| async {
        let computer = Computer::open(false, nowhere(), 7701).await;
        let (first, second, back) = (deployment("1", "serve", false), deployment("2", "serve", false), deployment("3", "serve", false));
        computer.ask(vec![environment("shop", 1, first.clone())]).await;
        let view = computer.until(&id("shop"), "the first", serves(&first)).await;
        assert_eq!(view.health, EnvironmentHealth::Healthy);
        let [at_first] = computer.led(&id("shop"))[..] else { panic!("{:?}", computer.led(&id("shop"))) };
        assert_eq!(at_first.ip(), std::net::Ipv4Addr::LOCALHOST);
        assert_ne!(at_first.port(), 8080, "the declared port is supplied through its variable, never taken");
        until_answered(at_first, "shop.localhost", "1").await;
        // Its output is its own file's, both streams.
        let request = OutputRequest {
            environment_id: id("shop"),
            follow: false,
            since: None,
            until: None,
            tail: None,
            instances: None,
        };
        let mut output = computer.driver.output(request).await;
        let mut said = Vec::new();
        while let Ok(Some(line)) = tokio::time::timeout(Duration::from_secs(5), output.recv()).await {
            if let Output::Line { stream, bytes, .. } = line {
                said.push((stream, String::from_utf8_lossy(&bytes).into_owned()));
            }
        }
        // The stand-in's own harness says something of its own before it on the same line.
        assert!(said.iter().any(|(stream, line)| *stream == LogStream::Stdout && line.ends_with("started 1")), "{said:?}");
        assert!(said.contains(&(LogStream::Stderr, "on stderr 1".to_owned())), "{said:?}");
        let loads = *computer.tables.loads.borrow();
        computer.ask(vec![environment("shop", 2, second.clone())]).await;
        computer.until(&id("shop"), "the second", serves(&second)).await;
        let [at_second] = computer.led(&id("shop"))[..] else { panic!("{:?}", computer.led(&id("shop"))) };
        assert_ne!(at_second, at_first);
        until_answered(at_second, "shop.localhost", "2").await;
        // The route moved by loads of the edge, and the one before ended once nothing led to it.
        assert!(*computer.tables.loads.borrow() > loads);
        let gone = tokio::task::spawn_blocking(move || asked(at_first, "shop.localhost", "/")).await.unwrap();
        assert_eq!(gone, None, "the first version's process is gone");
        computer.ask(vec![environment("shop", 3, back.clone())]).await;
        computer.until(&id("shop"), "the way back", serves(&back)).await;
        let [at_back] = computer.led(&id("shop"))[..] else { panic!() };
        until_answered(at_back, "shop.localhost", "3").await;
        drop(computer.state);
    });
}

#[test]
fn apps_that_all_declare_8080_and_a_rollout_of_one_of_them_run_side_by_side() {
    on_thread(|| async {
        let computer = Computer::open(false, nowhere(), 7702).await;
        let (a, b) = (deployment("a", "serve", false), deployment("b", "serve", false));
        computer.ask(vec![environment("a", 1, a.clone()), environment("b", 1, b.clone())]).await;
        computer.until(&id("a"), "a", serves(&a)).await;
        computer.until(&id("b"), "b", serves(&b)).await;
        // A rollout of b whose next version never becomes ready: both of b's versions run beside a.
        let never = deployment("never", "unready", false);
        computer.ask(vec![environment("a", 2, a.clone()), environment("b", 2, never.clone())]).await;
        let running = |view: &EnvironmentView| {
            view.instances.len() == 2 && view.instances.iter().all(|instance| instance.state != InstanceState::Exited)
        };
        computer.until(&id("b"), "two of b", running).await;
        // Its next version listens on a port of its own beside the one it replaces: one that took another's
        // would have ended at once.
        tokio::time::sleep(Duration::from_secs(2)).await;
        computer.until(&id("b"), "two of b still", running).await;
        let mut ports = BTreeSet::new();
        for name in ["a", "b"] {
            for address in computer.led(&id(name)) {
                assert!(ports.insert(address.port()), "{address} is one instance's");
            }
        }
        until_answered(computer.led(&id("a"))[0], "a.localhost", "a").await;
        until_answered(computer.led(&id("b"))[0], "b.localhost", "b").await;
    });
}

#[test]
fn a_port_another_program_took_while_its_instance_was_down_is_given_up_and_the_route_follows() {
    on_thread(|| async {
        let computer = Computer::open(false, nowhere(), 7703).await;
        let first = deployment("1", "serve", false);
        computer.ask(vec![environment("shop", 1, first.clone())]).await;
        computer.until(&id("shop"), "the first", serves(&first)).await;
        let [before] = computer.led(&id("shop"))[..] else { panic!() };
        until_answered(before, "shop.localhost", "1").await;
        // It ends by itself, and another program listens where it did before it is started again.
        let _ = tokio::task::spawn_blocking(move || asked(before, "shop.localhost", "/exit")).await;
        let foreign = loop {
            match TcpListener::bind(before) {
                Ok(listener) => break listener,
                Err(_) => tokio::time::sleep(Duration::from_millis(5)).await,
            }
        };
        let until = Instant::now() + Duration::from_secs(30);
        let after = loop {
            let led = computer.led(&id("shop"));
            let view = computer.driver.environment(&id("shop")).unwrap_or_default();
            if led.len() == 1 && led[0] != before && serves(&first)(&view) {
                break led[0];
            }
            assert!(Instant::now() < until, "the route never followed: {led:?} {view:#?}");
            tokio::time::sleep(Duration::from_millis(20)).await;
        };
        until_answered(after, "shop.localhost", "1").await;
        drop(foreign);
    });
}

#[test]
fn a_durable_directory_is_its_volume_by_the_variable_its_contract_names() {
    on_thread(|| async {
        let computer = Computer::open(false, nowhere(), 7704).await;
        let first = deployment("1", "serve", true);
        computer.ask(vec![environment("shop", 1, first.clone())]).await;
        computer.until(&id("shop"), "the first", serves(&first)).await;
        let written = computer.state.path().join("volumes").join(VOLUME).join("written");
        assert_eq!(std::fs::read_to_string(written).unwrap(), "1");
    });
}

/// The edge of this computer is the native Caddy, a contained child on loopback in plain HTTP, its routes led
/// to the instances by graceful loads as they roll out.
#[cfg(target_os = "linux")]
#[test]
fn the_native_edge_answers_an_environment_on_loopback_across_a_rollout() {
    if std::env::var("TELO_REQUIRE_DOCKER_TESTS").as_deref() != Ok("1") {
        eprintln!("skipped: TELO_REQUIRE_DOCKER_TESTS=1 runs the test that takes Caddy from its pinned image");
        return;
    }
    let directory = tempfile::tempdir().unwrap();
    let caddy = directory.path().join("caddy");
    let docker = |arguments: &[&str]| {
        let output = std::process::Command::new("docker").args(arguments).output().unwrap();
        assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
        String::from_utf8_lossy(&output.stdout).trim().to_owned()
    };
    let image = "caddy@sha256:4851e54a46b206517c574821bb5cc67f170d2156041e9fbc4c9193b45e84a75b";
    docker(&["pull", "-q", image]);
    let made = docker(&["create", image]);
    docker(&["cp", &format!("{made}:/usr/bin/caddy"), caddy.to_str().unwrap()]);
    docker(&["rm", &made]);
    let edge_port = TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    on_thread(|| async move {
        let computer = Computer::open(true, caddy, edge_port).await;
        let edge: SocketAddr = ([127, 0, 0, 1], edge_port).into();
        let (first, second) = (deployment("1", "serve", false), deployment("2", "serve", false));
        computer.ask(vec![environment("shop", 1, first.clone())]).await;
        computer.until(&id("shop"), "the first", serves(&first)).await;
        until_answered(edge, "shop.localhost", "1").await;
        computer.ask(vec![environment("shop", 2, second.clone())]).await;
        computer.until(&id("shop"), "the second", serves(&second)).await;
        until_answered(edge, "shop.localhost", "2").await;
        // Nothing routed here answers so.
        let answer = tokio::task::spawn_blocking(move || asked(edge, "other.localhost", "/")).await.unwrap();
        assert_ne!(answer.as_deref(), Some("2"));
    });
}

#[test]
fn a_desktop_app_closed_by_its_user_is_finished_until_another_deployment_opens_it() {
    on_thread(|| async {
        let computer = Computer::open(false, nowhere(), 7705).await;
        let first = desktop("1");
        computer.ask(vec![environment("notes", 1, first.clone())]).await;
        computer.until(&id("notes"), "the first", serves(&first)).await;
        let close = async |computer: &Computer| {
            let [at] = computer.led(&id("notes"))[..] else { panic!("{:?}", computer.led(&id("notes"))) };
            until_answered(at, "notes.localhost", "1").await;
            let _ = tokio::task::spawn_blocking(move || asked(at, "notes.localhost", "/close")).await;
            at
        };
        // Where the control plane does not read `finished`, a closed app is started again as any other.
        close(&computer).await;
        let again = |view: &EnvironmentView| serves(&first)(view) && view.instances[0].run >= 1;
        computer.until(&id("notes"), "started again", again).await;
        *computer.features.borrow_mut() = vec![DESKTOP_HOST_FEATURE.to_owned()];
        computer.ask(vec![environment("notes", 2, first.clone())]).await;
        let at = close(&computer).await;
        let finished = |view: &EnvironmentView| view.state == EnvironmentState::Finished;
        let view = computer.until(&id("notes"), "finished", finished).await;
        assert_eq!(view.serving.map(|serving| serving.deployment_id), Some(first.id.clone()));
        assert_eq!((view.replicas.wanted, view.replicas.ready, view.instances.len()), (0, 0, 0));
        // Suspended, and resumed, at the same deployment: finished still, and nothing starts.
        computer.ask(vec![changed(environment("notes", 3, first.clone()), |present| present.suspended = true)]).await;
        computer.until(&id("notes"), "finished while suspended", finished).await;
        computer.ask(vec![environment("notes", 4, first.clone())]).await;
        tokio::time::sleep(Duration::from_secs(2)).await;
        let view = computer.until(&id("notes"), "finished once resumed", finished).await;
        assert!(view.instances.is_empty(), "{view:#?}");
        assert_eq!(tokio::task::spawn_blocking(move || asked(at, "notes.localhost", "/")).await.unwrap(), None);
        // Another deployment opens it.
        let second = desktop("2");
        computer.ask(vec![environment("notes", 5, second.clone())]).await;
        let view = computer.until(&id("notes"), "the second", serves(&second)).await;
        assert_eq!(view.state, EnvironmentState::Running);
    });
}

#[test]
fn a_desktop_app_runs_once_in_the_user_s_session_with_a_directory_of_its_own_and_its_window_port_unrouted() {
    on_thread(|| async {
        let computer = Computer::open(false, nowhere(), 7706).await;
        let app = desktop("1");
        let item = changed(environment("notes", 1, app.clone()), |present| {
            present.replicas = 3;
            let mut window = present.routes[0].clone();
            (window.need, window.port) = ("window".into(), "window".into());
            window.at = RouteAddress::Host(HostAddress { host: "window.localhost".into() });
            present.routes.push(window);
        });
        computer.ask(vec![item]).await;
        let view = computer.until(&id("notes"), "one instance", |view| serves(&app)(view) && view.scaling.is_some()).await;
        let scaling = view.scaling.clone().unwrap();
        assert_eq!(scaling.code, "storage_single_writer");
        assert!(scaling.message.contains("desktop app"), "{}", scaling.message);
        let window = view.routes.iter().find(|route| route.port == "window").unwrap();
        assert_eq!(window.routing, RoutingState::Refused);
        let ports: Vec<String> = computer.tables.last.borrow().routes.iter().map(|route| route.port.clone()).collect();
        assert_eq!(ports, ["http"]);
        let given = environment_of(&computer, &view.instances[0].label);
        // The port its windows show is the desktop host's own to supply.
        assert!(!given.contains_key("WINDOW_PORT"), "{given:?}");
        let desktop = computer.state.path().join("desktop").join(id("notes"));
        assert_eq!(given.get("TELO_HOST_DESKTOP_STATE_DIR").map(PathBuf::from), Some(desktop.clone()));
        assert!(desktop.is_dir());
        // Its windows open in the server's own graphical session, inherited whole.
        for name in ["DISPLAY", "WAYLAND_DISPLAY", "DBUS_SESSION_BUS_ADDRESS", "XDG_RUNTIME_DIR", "PATH", "HOME", "USERPROFILE"] {
            assert_eq!(given.get(name), std::env::var(name).ok().as_ref(), "{name}");
        }
    });
}

#[test]
fn quitting_stops_what_runs_and_the_next_start_runs_it_again() {
    let first = deployment("1", "serve", false);
    let state = on_thread(|| async {
        let computer = Computer::open(false, nowhere(), 7707).await;
        computer.ask(vec![environment("shop", 1, first.clone())]).await;
        computer.until(&id("shop"), "the first", serves(&first)).await;
        let [at] = computer.led(&id("shop"))[..] else { panic!() };
        until_answered(at, "shop.localhost", "1").await;
        computer.driver.quit(None).await;
        // Stopped within its grace, by the program: nothing of it outlives the quit.
        assert_eq!(tokio::task::spawn_blocking(move || asked(at, "shop.localhost", "/")).await.unwrap(), None);
        let view = computer.driver.environment(&id("shop")).unwrap();
        let ended = computer.state.path().join("host").join("instances").join(&view.instances[0].label).join("ended");
        assert!(std::fs::read_to_string(ended).unwrap().contains("\"stopped\""));
        computer.state
    });
    on_thread(|| async move {
        let computer = Computer::open_at(state, false, nowhere(), 7707).await;
        let again = |view: &EnvironmentView| serves(&first)(view) && view.instances[0].run >= 1;
        computer.until(&id("shop"), "the first again", again).await;
        let [at] = computer.led(&id("shop"))[..] else { panic!() };
        until_answered(at, "shop.localhost", "1").await;
        computer.driver.quit(None).await;
    });
}

/// An update lays the bundled release down at another path and removes the old one: what was recorded names the
/// release, so the instance starts from where it is now.
#[test]
fn an_instance_starts_from_the_bundled_release_where_it_is_now_after_the_one_it_was_made_with_is_gone() {
    let first = deployment("1", "serve", false);
    let programs = tempfile::tempdir().unwrap();
    let laid = |name: &str| {
        let directory = programs.path().join(name);
        std::fs::create_dir(&directory).unwrap();
        let program = directory.join(std::env::current_exe().unwrap().file_name().unwrap());
        std::fs::copy(std::env::current_exe().unwrap(), &program).unwrap();
        HostRuntime { program, ..stand_in() }
    };
    let (old, new) = (laid("old"), laid("new"));
    let state = on_thread(|| async {
        let ok = Ok("the test's session".to_owned());
        let computer =
            Computer::open_as(old.clone(), tempfile::tempdir().unwrap(), false, nowhere(), 7709, ok, None, "http://localhost:9").await;
        computer.ask(vec![environment("shop", 1, first.clone())]).await;
        computer.until(&id("shop"), "the first", serves(&first)).await;
        computer.driver.quit(None).await;
        computer.state
    });
    std::fs::remove_dir_all(old.program.parent().unwrap()).unwrap();
    on_thread(|| async move {
        let ok = Ok("the test's session".to_owned());
        let computer = Computer::open_as(new, state, false, nowhere(), 7709, ok, None, "http://localhost:9").await;
        let again = |view: &EnvironmentView| serves(&first)(view) && view.instances[0].run >= 1;
        computer.until(&id("shop"), "the first again", again).await;
        computer.driver.quit(None).await;
    });
}

/// What does not end when asked is ended by the owner's deadline, however long its own grace, and a rollout
/// of the same app still waits for its grace in full.
#[cfg(unix)]
#[test]
fn a_quit_under_a_deadline_ends_what_ignores_its_grace_while_a_rollout_waits_it_out() {
    let stubborn = |id: &str, grace: u64| {
        let mut deployment = deployment(id, "stubborn", false);
        deployment.timeouts.stop_seconds = grace;
        deployment
    };
    on_thread(|| async {
        let computer = Computer::open(false, nowhere(), 7709).await;
        // A rollout: the first version ignores SIGTERM and is given its three seconds, no sooner gone.
        let (first, second) = (stubborn("1", 3), deployment("2", "serve", false));
        computer.ask(vec![environment("shop", 1, first.clone())]).await;
        computer.until(&id("shop"), "the first", serves(&first)).await;
        let [at_first] = computer.led(&id("shop"))[..] else { panic!() };
        until_answered(at_first, "shop.localhost", "1").await;
        let rolled = Instant::now();
        computer.ask(vec![environment("shop", 2, second.clone())]).await;
        computer.until(&id("shop"), "the second", serves(&second)).await;
        assert!(rolled.elapsed() > Duration::from_millis(2_500), "rolled out in {:?}, within the first's grace", rolled.elapsed());

        // A quit: the grace is a day, the deadline four seconds, and nothing outlives it.
        let day = stubborn("3", 86_400);
        computer.ask(vec![environment("shop", 3, day.clone())]).await;
        computer.until(&id("shop"), "the day's", serves(&day)).await;
        let [at_day] = computer.led(&id("shop"))[..] else { panic!() };
        until_answered(at_day, "shop.localhost", "3").await;
        let began = Instant::now();
        computer.driver.quit(Some(began + Duration::from_secs(4))).await;
        assert!(began.elapsed() < Duration::from_secs(4), "the quit took {:?}", began.elapsed());
        assert_eq!(tokio::task::spawn_blocking(move || asked(at_day, "shop.localhost", "/")).await.unwrap(), None);
    });
}

/// A session whose one app runs the bundled release and listens on the port its item's variable names.
fn session_item(computer: &Computer) -> serde_json::Value {
    let issuer = telo_sessions::front::test_support::TestIssuer::new("http://127.0.0.1:7600");
    let sealed_for = SessionSealedFor::run(TARGET, SESSION, "run_1");
    let sealed = seal_session_inputs(&computer.keys.sealing_key(), &sealed_for, &Inputs { values: Default::default() }).unwrap();
    let created = time::OffsetDateTime::now_utc().format(&time::format_description::well_known::Rfc3339).unwrap();
    serde_json::json!({
        "state": "present", "sessionId": SESSION, "generation": 1, "owner": "acc_0000000001",
        "origin": format!("http://{SESSION}.localhost"), "host": format!("{SESSION}.localhost"),
        "createdAt": created, "suspended": false,
        "authority": { "issuer": issuer.issuer, "keys": issuer.jwks(), "origins": ["http://127.0.0.1:7600"] },
        "reloadsPerMinute": 120,
        "apps": [{
            "name": "shop", "entry": "telo.yaml",
            "ports": [{ "port": 8080, "protocol": "http", "transport": "tcp", "exposure": "network", "env": SESSION_APP_PORT,
                        "host": format!("8080-{SESSION}.localhost") }],
            "run": { "runId": "run_1", "state": "running", "io": "streams", "cols": null, "rows": null, "env": sealed, "graceMs": 2000 },
            "reloads": 0,
            "runtime": { "telo": TELO, "kernel": "node", "artifacts": [{ "type": "binary",
                "file": "telo-0.150.0-linux-amd64-gnu.tar.gz", "os": "linux", "arch": "amd64", "libc": "gnu",
                "sha256": "d".repeat(64) }] },
        }],
        "agent": null,
    })
}

/// Waits for `is_so`, asked again every 50 ms for 30 s.
async fn until_so(what: &str, is_so: impl Fn() -> bool) {
    let until = Instant::now() + Duration::from_secs(30);
    while !is_so() {
        assert!(Instant::now() < until, "{what} never came about");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

fn listened(port: u16) -> bool {
    TcpListener::bind(("127.0.0.1", port)).is_err()
}

#[test]
fn a_teardown_of_this_computer_ends_what_runs_and_opens_its_driver_with_what_the_server_bundles() {
    on_thread(|| async {
        let computer = Computer::open(false, nowhere(), 7708).await;
        let first = deployment("1", "serve", false);
        computer.take(vec![environment("shop", 1, first.clone())], Some(session_item(&computer))).await;
        computer.until(&id("shop"), "the first", serves(&first)).await;
        let [instance] = computer.led(&id("shop"))[..] else { panic!() };
        let ledger = computer.holdings.ledger();
        let recorded = async || telo_agent::sessions::recorded_ports(ledger).await.unwrap();
        let until = Instant::now() + Duration::from_secs(30);
        let (front, app) = loop {
            // Its runs' ports are the app's and its debug stream's.
            if let [(_, front, runs)] = &recorded().await[..] {
                let app = runs.iter().find(|port| asked(([127, 0, 0, 1], **port).into(), "x", "/").as_deref() == Some("session app"));
                if let (false, Some(app)) = (front.is_empty(), app) {
                    break (front.clone(), *app);
                }
            }
            assert!(Instant::now() < until, "the session's app never answered: {:?}", computer.driver.session(SESSION));
            tokio::time::sleep(Duration::from_millis(50)).await;
        };
        // What the agent does as a teardown begins: everything this driver runs ends, the session's front with
        // its run, before the teardown opens the driver anew and removes their files.
        computer.driver.quit(Some(Instant::now())).await;
        let ports: Vec<u16> = front.iter().copied().chain([app, instance.port()]).collect();
        until_so("the front, its run and the instance ended", || ports.iter().all(|port| !listened(*port))).await;
        let path = computer.state.path().to_owned();
        // A fetched release and a successor's download are caches a teardown removes with the rest.
        for cache in ["runtimes", "session-runtimes", "update"] {
            std::fs::create_dir_all(path.join(cache).join("x")).unwrap();
        }
        let enrolled = Enrolled {
            agent_id: "agt_a".into(),
            secret: "secret".into(),
            target_id: TARGET.into(),
            target_name: "local".into(),
            control_plane: "http://localhost:9".into(),
            certificates: None,
            sealing_key: SealingKeyPair::generate().unwrap().private_key().unwrap(),
            token: "ab".repeat(32),
            driver: Some("host".into()),
        };
        Identity { format: 1, machine: "test".into(), enrolled: Some(enrolled), enrolling: None }.keep(&path).unwrap();
        let begun = Begun { purge: true, tell: false, ends_agent: false };
        teardown::begin(computer.holdings.ledger(), begun).await.unwrap();
        let config = || Rc::new(Config::load(Some("proxy: { behind: { listen: 127.0.0.1:7708 } }")).unwrap());
        let replaced = || Replaced { graphical: Some(Ok(String::new())), ..Replaced::default() };
        // The program's own commands hold no host driver.
        let refused = teardown::finish(&path, config(), None, replaced(), None, None, None).await.unwrap_err();
        assert!(refused.message.contains("host is not usable here"), "{refused}");
        let seams = HostSeams { telo: stand_in(), caddy: nowhere(), router: None, owner: owner() };
        let ended = teardown::finish(&path, config(), None, replaced(), None, None, Some(&seams)).await.unwrap();
        assert_eq!(ended, teardown::Ended::Leaves);
        for gone in ["host", "closures", "instances", "sessions", "supervisor", "runtimes", "session-runtimes", "update"] {
            assert!(!path.join(gone).exists(), "{gone} is there still");
        }
    });
}

/// A release served by the fake mirror: what each blob is, which were asked for, and whether it answers at all.
#[derive(Default)]
struct Blobs {
    served: std::collections::BTreeMap<String, Vec<u8>>,
    asked: Vec<String>,
    offline: bool,
}

/// The control plane's mirror of the releases, as the agent's relay reaches it: blobs of
/// `ghcr.io/telorun/releases/telo` by digest, and 502 for all of them once offline.
fn mirror() -> (String, Arc<std::sync::Mutex<Blobs>>) {
    let blobs = Arc::new(std::sync::Mutex::new(Blobs::default()));
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let serving = Arc::clone(&blobs);
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut first = String::new();
            let _ = reader.read_line(&mut first);
            let mut line = String::new();
            while reader.read_line(&mut line).is_ok_and(|read| read > 2) {
                line.clear();
            }
            let path = first.split_whitespace().nth(1).unwrap_or_default().to_owned();
            let digest = path.split('?').next().and_then(|path| path.strip_prefix("/v2/telorun/releases/telo/blobs/sha256:"));
            let mut blobs = serving.lock().unwrap();
            let (status, body) = match digest {
                _ if blobs.offline => ("502 Bad Gateway", Vec::new()),
                Some(digest) => {
                    blobs.asked.push(digest.to_owned());
                    match blobs.served.get(digest) {
                        Some(body) => ("200 OK", body.clone()),
                        None => ("404 Not Found", Vec::new()),
                    }
                }
                None => ("404 Not Found", Vec::new()),
            };
            drop(blobs);
            let mut stream = stream;
            let head = format!("HTTP/1.1 {status}\r\ncontent-length: {}\r\nconnection: close\r\n\r\n", body.len());
            let _ = stream.write_all(head.as_bytes()).and_then(|()| stream.write_all(&body));
        }
    });
    (origin, blobs)
}

fn sha256(bytes: &[u8]) -> String {
    aws_lc_rs::digest::digest(&aws_lc_rs::digest::SHA256, bytes).as_ref().iter().map(|byte| format!("{byte:02x}")).collect()
}

/// A release's archive as it is published for Linux and macOS: `telo` in a directory, here a script running the
/// stand-in with the version it is of in `STAND_IN_TELO`.
fn release_archive(version: &str) -> Vec<u8> {
    let me = std::env::current_exe().unwrap();
    let script = format!(
        "#!/bin/sh\nSTAND_IN_TELO={version} exec '{}' as_telo --exact --nocapture --test-threads=1 -- \"$@\"\n",
        me.display()
    );
    let mut tar = Vec::new();
    let name = format!("telo-{version}/telo");
    let mut header = [0u8; 512];
    header[..name.len()].copy_from_slice(name.as_bytes());
    header[100..107].copy_from_slice(b"0000755");
    header[124..135].copy_from_slice(format!("{:011o}", script.len()).as_bytes());
    header[156] = b'0';
    tar.extend_from_slice(&header);
    tar.extend_from_slice(script.as_bytes());
    tar.resize(tar.len().next_multiple_of(512), 0);
    tar.extend_from_slice(&[0; 1024]);
    let mut encoder = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
    encoder.write_all(&tar).unwrap();
    encoder.finish().unwrap()
}

/// The runtime of telo `version` whose archive for this computer's platform has `sha256`, beside those of the
/// other two systems.
fn runtime_of(version: &str, sha256: &str, others: &[(&str, String)]) -> Runtime {
    let (os, arch) = (platform_os(), platform_arch());
    let binary = |os: &str, sha256: &str| {
        RuntimeArtifact::Binary(BinaryArtifact {
            file: format!("telo-{version}-{os}-{arch}.{}", if os == "windows" { "zip" } else { "tar.gz" }),
            os: os.to_owned(),
            arch: arch.to_owned(),
            libc: (os == "linux").then(|| "gnu".to_owned()),
            sha256: sha256.to_owned(),
        })
    };
    let mut artifacts = vec![binary(&os, sha256)];
    artifacts.extend(others.iter().map(|(os, sha256)| binary(os, sha256)));
    Runtime { telo: version.to_owned(), kernel: "node".to_owned(), artifacts }
}

fn platform_os() -> String {
    match std::env::consts::OS {
        "macos" => "darwin".into(),
        other => other.into(),
    }
}

fn platform_arch() -> String {
    match std::env::consts::ARCH {
        "x86_64" => "amd64".into(),
        "aarch64" => "arm64".into(),
        other => other.into(),
    }
}

/// A version of another telo than the bundled one runs the release it names, fetched once through the control
/// plane's mirror for this computer's own platform and held to its SHA-256; once fetched it runs offline, and a
/// blob that is not what the release says is refused with nothing run.
#[cfg(unix)]
#[test]
fn a_version_of_another_telo_runs_that_release_fetched_once_through_the_mirror_and_held_to_its_hash() {
    let (origin, blobs) = mirror();
    on_thread(|| async {
        let state = tempfile::tempdir().unwrap();
        let computer = Computer::open_with(state, false, nowhere(), 7712, Ok("the test's session".into()), None, &origin).await;
        let ours = release_archive("0.151.0");
        let ours_sha = sha256(&ours);
        let others: Vec<(&str, String)> = ["linux", "darwin", "windows"]
            .into_iter()
            .filter(|os| *os != platform_os())
            .map(|os| (os, sha256(os.as_bytes())))
            .collect();
        {
            let mut blobs = blobs.lock().unwrap();
            blobs.served.insert(ours_sha.clone(), ours);
            for (os, sha) in &others {
                blobs.served.insert(sha.clone(), os.as_bytes().to_vec());
            }
        }
        let other = |id: &str| {
            let mut deployment = deployment(id, "serve", false);
            deployment.runtime = runtime_of("0.151.0", &ours_sha, &others);
            deployment
        };
        let first = other("x1");
        computer.ask(vec![environment("shop", 1, first.clone())]).await;
        let view = computer.until(&id("shop"), "telo 0.151.0", serves(&first)).await;
        assert_eq!(environment_of(&computer, &view.instances[0].label).get("STAND_IN_TELO").map(String::as_str), Some("0.151.0"));
        assert_eq!(blobs.lock().unwrap().asked, [ours_sha.clone()], "only this computer's platform is fetched");
        let kept = computer.state.path().join("runtimes").join(&ours_sha).join("telo");
        assert!(kept.is_file(), "{} is not kept", kept.display());

        // Offline, the release fetched before runs another version as it is.
        blobs.lock().unwrap().offline = true;
        let second = other("x2");
        computer.ask(vec![environment("shop", 2, second.clone())]).await;
        let view = computer.until(&id("shop"), "telo 0.151.0 offline", serves(&second)).await;
        assert_eq!(environment_of(&computer, &view.instances[0].label).get("STAND_IN_TELO").map(String::as_str), Some("0.151.0"));
        assert_eq!(blobs.lock().unwrap().asked.len(), 1);

        // A blob that is not the release its hash names is refused, and nothing runs.
        blobs.lock().unwrap().offline = false;
        let tampered = release_archive("0.152.0");
        let named = sha256(&release_archive("0.152.0-named"));
        blobs.lock().unwrap().served.insert(named.clone(), tampered);
        let mut refused = deployment("t1", "serve", false);
        refused.runtime = runtime_of("0.152.0", &named, &[]);
        computer.ask(vec![environment("shop", 3, second.clone()), environment("cart", 1, refused.clone())]).await;
        let failed = |view: &EnvironmentView| view.deployment.as_ref().is_some_and(|deployment| deployment.outcome.is_some());
        let view = computer.until(&id("cart"), "the tampered release refused", failed).await;
        assert!(view.instances.is_empty(), "{view:#?}");
        let outcome = view.deployment.unwrap().outcome.unwrap();
        assert_eq!(outcome.code, "apply_failed", "{outcome:?}");
        assert!(!computer.state.path().join("runtimes").join(&named).exists());
        computer.until(&id("shop"), "the one before still", serves(&second)).await;
        computer.driver.quit(None).await;
    });
}

#[test]
fn this_computer_takes_sessions_on_localhost_and_runs_desktop_apps_only_in_a_graphical_session() {
    on_thread(|| async {
        // A router that is there, whatever it does: what is judged is that the target has one.
        let router = HostProgram { program: std::env::current_exe().unwrap(), arguments: vec!["--list".to_owned()] };
        let graphical = Computer::open_with(tempfile::tempdir().unwrap(), false, nowhere(), 7709, Ok("the test's session".into()), Some(router), "http://localhost:9").await;
        let facts = graphical.driver.facts();
        assert_eq!(facts.isolated, Some(false));
        let sessions = &facts.capabilities["sessions"];
        assert_eq!(sessions.status, CapabilityStatus::Available, "{sessions:?}");
        // A loopback edge gives a share no public address.
        let shares = &facts.capabilities["shares"];
        assert_eq!((shares.status.clone(), shares.code.as_deref()), (CapabilityStatus::Unavailable, Some("shares_unavailable")));
        let desktop = &facts.capabilities["desktopHost"];
        assert_eq!((desktop.status.clone(), desktop.message.as_str()), (CapabilityStatus::Available, "the test's session"));
        let headless = Computer::open_with(tempfile::tempdir().unwrap(), false, nowhere(), 7710, Err("no display".into()), None, "http://localhost:9").await;
        let facts = headless.driver.facts();
        let desktop = &facts.capabilities["desktopHost"];
        assert_eq!(desktop.status, CapabilityStatus::Unavailable);
        assert_eq!((desktop.code.as_deref(), desktop.message.as_str()), (Some("desktop_host_unavailable"), "no display"));
        // With no router it takes no sessions.
        assert_eq!(facts.capabilities["sessions"].status, CapabilityStatus::Unavailable);
    });
}
