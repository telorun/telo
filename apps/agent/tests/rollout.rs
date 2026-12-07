//! Rollouts of a machine, over instances of the test's own that listen on loopback addresses.
//!
//! Not on macOS, which answers on `127.0.0.1` alone: these instances listen on `127.<pool>.x.y`.
#![cfg(any(target_os = "linux", target_os = "windows"))]

use std::cell::{Cell, RefCell};
use std::collections::{BTreeMap, BTreeSet};
use std::future::Future;
use std::net::{SocketAddr, SocketAddrV4};
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::time::{Duration, Instant};

use telo_agent::config::Config;
use telo_agent::control_plane::ControlPlane;
use telo_agent::driver::{Context, Driver, EnvironmentView, Faults, Session};
use telo_agent::holdings::Holdings;
use telo_agent::ledger::Ledger;
use telo_agent::machine::closures::MaterialError;
use telo_agent::machine::copy_send::CopyLimits;
use telo_agent::machine::edge::{
    Edge, EdgeContext, EdgeError, EdgeFacts, EdgeRoute, Holders, RouteStatus, RouteTable, Upstreams,
};
use telo_agent::machine::file_ledger::FileLedger;
use telo_agent::machine::instances::*;
use telo_agent::machine::packet_filter::{Filtered, PacketFilter, Service};
use telo_agent::machine::subnets::Subnet;
use telo_agent::machine::{Machine, MachineParts};
use telo_agent::Work;
use telo_agent_protocol::*;
use telorun_http_transport::{EgressPolicy, HttpClient};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::{mpsc, Notify};
use tokio::task::{spawn_local, JoinHandle, LocalSet};

const ENVIRONMENT: &str = "env_aaaaaaaaaaaaaaaaaaaaaa";
/// Within how long of an address beginning to accept the test's edge says a held request reaches it.
const RETRY_WINDOW: Duration = Duration::from_millis(400);

/// What an instance of a deployment does.
#[derive(Debug, Clone, Copy, PartialEq)]
enum Does {
    Serves,
    /// Ends by itself, with this status.
    Ends(i64),
    /// Runs, and is never ready.
    Nothing,
}

struct Made {
    environment: String,
    deployment: String,
    address: SocketAddr,
    state: SeenState,
    serving: Option<JoinHandle<()>>,
}

type Ended = Rc<dyn Fn(&str)>;

/// The instances of a test's machine, which outlive its agent as containers do.
#[derive(Default)]
struct World {
    does: RefCell<BTreeMap<String, Does>>,
    made: RefCell<BTreeMap<String, Made>>,
    networks: RefCell<BTreeMap<String, Subnet>>,
    /// What was done, in order.
    log: RefCell<Vec<String>>,
    /// The most instances that ran at once, and of those that write alone.
    most: RefCell<usize>,
    applied: RefCell<RouteTable>,
    /// What the packet filter holds, which outlives the agent as the kernel's does.
    filtered: RefCell<Filtered>,
    /// It takes nothing.
    filter_fails: Cell<bool>,
    edge_fails: RefCell<Option<EdgeError>>,
    /// Routes are left out of the table, and the rest is in force.
    edge_leaves_out: Cell<bool>,
    ended: RefCell<Option<Ended>>,
    /// Whom the edge asks who holds requests.
    holders: RefCell<Option<Rc<dyn Holders>>>,
    /// A volume watched, and what its group was at each start and stop of an instance, in order.
    volume: RefCell<Option<PathBuf>>,
    group_at: RefCell<Vec<String>>,
    /// The user each instance was made as, in order.
    users: RefCell<Vec<u32>>,
    /// What a preparation runs, a release's stand-in; none refuses it.
    prepares: RefCell<Option<Rc<dyn Fn(&PreparationSpec) -> PreparationEnd>>>,
}

impl World {
    fn say(&self, what: String) {
        self.log.borrow_mut().push(what);
    }

    fn running(&self) -> Vec<String> {
        let made = self.made.borrow();
        let running = made.values().filter(|made| made.state == SeenState::Running);
        running.map(|made| made.deployment.clone()).collect()
    }

    /// Notes whose group the watched volume is, as an instance starts or stops.
    fn note_group(&self, what: &str, deployment: &str) {
        let volume = self.volume.borrow().clone();
        if let Some(gid) = volume.and_then(|path| std::fs::metadata(path).ok()).map(|found| telo_agent::platform::owner_of(&found).1) {
            self.group_at.borrow_mut().push(format!("{what} {deployment} {gid}"));
        }
    }

    fn end(&self, id: &str, code: i64) {
        let mut made = self.made.borrow_mut();
        let Some(instance) = made.get_mut(id) else { return };
        if let Some(serving) = instance.serving.take() {
            serving.abort();
        }
        let reason = if code == 0 { ExitReason::Finished } else { ExitReason::Failed };
        let at = telo_agent::instants::now();
        instance.state = SeenState::Ended(End { at, code: Some(code), signal: None, reason });
        let environment = instance.environment.clone();
        drop(made);
        let ended = self.ended.borrow().clone();
        if let Some(ended) = ended {
            ended(&environment);
        }
    }
}

struct Engine(Rc<World>);

fn done<'a, T: 'a>(value: T) -> Done<'a, T> {
    Box::pin(std::future::ready(Ok(value)))
}

impl Instances for Engine {
    fn describe(&self) -> (&'static str, &'static str, Vec<String>) {
        ("fake", "Fake", Vec::new())
    }

    fn find(&self) -> Done<'_, Found> {
        done(found())
    }

    fn check(&self) -> Work<'_, Vec<CheckResult>> {
        Box::pin(std::future::ready(Vec::new()))
    }

    fn load_runtime<'a>(&'a self, _: &'a Session, runtime: &'a Runtime) -> Work<'a, Result<String, MaterialError>> {
        Box::pin(std::future::ready(Ok(self.runtime_name(runtime).unwrap())))
    }

    fn runtime_name(&self, runtime: &Runtime) -> Option<String> {
        Some(runtime.telo.clone())
    }

    fn retain_runtimes<'a>(&'a self, _: &'a BTreeSet<String>) -> Done<'a, ()> {
        done(())
    }

    fn ensure_network<'a>(&'a self, names: &'a Names, subnet: Subnet) -> Done<'a, ()> {
        self.0.networks.borrow_mut().insert(names.environment_id.clone(), subnet);
        done(())
    }

    fn remove_network<'a>(&'a self, environment_id: &'a str) -> Done<'a, ()> {
        let routed = self.0.applied.borrow().routes.iter().any(|route| route.environment_id == environment_id);
        assert!(!routed, "a network goes after its routes");
        assert!(!self.0.filtered.borrow().services.contains_key(environment_id), "and after its service");
        self.0.networks.borrow_mut().remove(environment_id);
        done(())
    }

    fn other_subnets(&self) -> Done<'_, Vec<Subnet>> {
        done(Vec::new())
    }

    fn control_plane_subnets(&self) -> Done<'_, Vec<Subnet>> {
        done(Vec::new())
    }

    fn create<'a>(&'a self, spec: &'a InstanceSpec) -> Done<'a, ()> {
        let port = spec.environment.iter().find(|(name, _)| name == "TELO_HOST_HEALTH_LISTEN").unwrap();
        let listen = if port.1.starts_with(':') { format!("0.0.0.0{}", port.1) } else { port.1.clone() };
        let port: SocketAddr = listen.parse().unwrap();
        let made = Made {
            environment: spec.names.environment_id.clone(),
            deployment: spec.deployment_id.clone(),
            address: SocketAddr::new(spec.address.into(), port.port()),
            state: SeenState::Made,
            serving: None,
        };
        let mut instances = self.0.made.borrow_mut();
        let taken = instances.values().any(|other| other.address == made.address);
        assert!(!taken, "an address is one instance's");
        for mount in spec.mounts.iter().filter(|mount| mount.writable) {
            assert!(mount.from.is_dir(), "{} is there", mount.from.display());
        }
        self.0.users.borrow_mut().push(spec.user);
        instances.entry(spec.id.clone()).or_insert(made);
        done(())
    }

    fn start<'a>(&'a self, id: &'a str) -> Done<'a, ()> {
        async fn bound(address: SocketAddr) -> TcpListener {
            let mut said = None;
            loop {
                match TcpListener::bind(address).await {
                    Ok(listener) => return listener,
                    Err(error) => {
                        let text = error.to_string();
                        if said.as_ref() != Some(&text) {
                            eprintln!("the stand-in cannot listen at {address} yet: {text}");
                            said = Some(text);
                        }
                        tokio::time::sleep(Duration::from_millis(5)).await;
                    }
                }
            }
        }
        let world = &self.0;
        let (deployment, address) = {
            let mut made = world.made.borrow_mut();
            let instance = made.get_mut(id).unwrap();
            if instance.state == SeenState::Running {
                return done(());
            }
            instance.state = SeenState::Running;
            (instance.deployment.clone(), instance.address)
        };
        world.say(format!("start {deployment}"));
        world.note_group("start", &deployment);
        let running = world.running().len();
        let mut most = world.most.borrow_mut();
        *most = running.max(*most);
        let does = world.does.borrow().get(&deployment).copied().unwrap_or(Does::Serves);
        match does {
            Does::Serves => {
                // Not the agent's, so it does not die with it.
                let serving = tokio::spawn(async move {
                    // The one before may have let go of it a moment ago; a failure that persists is said, since
                    // an instance that cannot listen is otherwise only never healthy.
                    let listener = bound(address).await;
                    let main = bound(SocketAddr::new(address.ip(), 8080)).await;
                    loop {
                        tokio::select! {
                            accepted = main.accept() => drop(accepted),
                            accepted = listener.accept() => {
                                let Ok((mut stream, _)) = accepted else { continue };
                                tokio::spawn(async move {
                                    let _ = stream.read(&mut [0; 1024]).await;
                                    let answer = "HTTP/1.1 200 OK\r\ncontent-length: 0\r\nconnection: close\r\n\r\n";
                                    let _ = stream.write_all(answer.as_bytes()).await;
                                });
                            }
                        }
                    }
                });
                world.made.borrow_mut().get_mut(id).unwrap().serving = Some(serving);
            }
            Does::Ends(code) => {
                let (world, id) = (Rc::clone(world), id.to_owned());
                spawn_local(async move {
                    tokio::time::sleep(Duration::from_millis(20)).await;
                    world.end(&id, code);
                });
            }
            Does::Nothing => {}
        }
        done(())
    }

    fn stop<'a>(&'a self, id: &'a str, _: u64) -> Done<'a, ()> {
        if let Some(made) = self.0.made.borrow_mut().get_mut(id) {
            if let Some(serving) = made.serving.take() {
                serving.abort();
            }
            made.state = SeenState::Made;
            self.0.log.borrow_mut().push(format!("stop {}", made.deployment));
            self.0.note_group("stop", &made.deployment.clone());
        }
        done(())
    }

    fn remove<'a>(&'a self, id: &'a str) -> Done<'a, ()> {
        self.0.made.borrow_mut().remove(id);
        done(())
    }

    fn seen<'a>(&'a self, environment_id: Option<&'a str>) -> Done<'a, Vec<Seen>> {
        let made = self.0.made.borrow();
        let seen = made.iter().filter(|(_, made)| environment_id.is_none_or(|id| id == made.environment));
        let seen = seen.map(|(id, made)| Seen {
            id: id.clone(),
            environment_id: made.environment.clone(),
            state: made.state.clone(),
        });
        done(seen.collect())
    }

    fn watch(&self, ended: Rc<dyn Fn(&str)>) -> Work<'_, ()> {
        *self.0.ended.borrow_mut() = Some(ended);
        Box::pin(std::future::pending())
    }

    fn output<'a>(&'a self, _: &'a str, _: &'a OutputRange) -> Done<'a, mpsc::Receiver<RawOutput>> {
        done(mpsc::channel(1).1)
    }

    fn prepare<'a>(&'a self, spec: &'a PreparationSpec) -> Done<'a, PreparationEnd> {
        let prepares = self.0.prepares.borrow().clone();
        Box::pin(std::future::ready(match prepares {
            Some(prepares) => Ok(prepares(spec)),
            None => Err(EngineError::Refused("none".into())),
        }))
    }

    fn clear_preparations(&self) -> Done<'_, ()> {
        done(())
    }

    fn teardown(&self) -> Done<'_, ()> {
        self.0.made.borrow_mut().clear();
        done(())
    }

    fn uids(&self) -> Option<telo_agent::machine::owners::UidRange> {
        None
    }
}

struct FakeEdge(Rc<World>);

impl Edge for FakeEdge {
    fn start(&self, context: EdgeContext) {
        *self.0.holders.borrow_mut() = Some(context.holders);
    }

    fn apply<'a>(&'a self, table: &'a RouteTable) -> Work<'a, Result<(), EdgeError>> {
        Box::pin(async {
            let fails = self.0.edge_fails.borrow().clone();
            if let Some(error) = fails {
                return Err(error);
            }
            let other = *self.0.applied.borrow() != *table;
            if other {
                let of = |route: &EdgeRoute| match &route.upstreams {
                    Upstreams::Service { address, hold } => format!("{address} for {}", hold.as_secs()),
                    Upstreams::Instances { endpoints, .. } => format!("{endpoints:?}"),
                    Upstreams::None => "nothing".to_owned(),
                    Upstreams::Suspended => "suspended".to_owned(),
                    Upstreams::Forward(forward) => format!("forwarded to {}", forward.edge.url),
                };
                let routes: Vec<_> = table.routes.iter().map(of).collect();
                self.0.say(format!("route {}", routes.join(",")));
                *self.0.applied.borrow_mut() = table.clone();
            }
            Ok(())
        })
    }

    fn retry_window(&self) -> Duration {
        RETRY_WINDOW
    }

    fn status(&self, _: &str, _: &str, _: &RouteAddress) -> Option<RouteStatus> {
        let refused = self.0.edge_leaves_out.get();
        Some(RouteStatus {
            routing: if refused { RoutingState::Refused } else { RoutingState::Routed },
            tls: TlsState::Ready,
            certificate: None,
            message: refused.then(|| "it has no certificate".to_owned()),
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

struct FakeFilter(Rc<World>);

impl FakeFilter {
    fn take(&self, filtered: Filtered) -> Result<(), String> {
        if self.0.filter_fails.get() {
            return Err("it takes nothing".to_owned());
        }
        let before = self.0.filtered.replace(filtered.clone());
        let of = |service: Option<&Service>| match service {
            None => "nowhere".to_owned(),
            Some(service) => {
                let leads = |to: &Vec<SocketAddrV4>| to.iter().map(ToString::to_string).collect::<Vec<_>>().join("+");
                let ports = service.ports.iter().map(|(port, to)| format!("{port} {}", leads(to)));
                ports.collect::<Vec<_>>().join(",").trim().to_owned()
            }
        };
        for id in before.services.keys().chain(filtered.services.keys()).collect::<BTreeSet<_>>() {
            let (before, after) = (before.services.get(id), filtered.services.get(id));
            if before != after {
                self.0.say(format!("lead {}", of(after)));
            }
        }
        Ok(())
    }
}

impl PacketFilter for FakeFilter {
    fn put<'a>(&'a self, filtered: &'a Filtered) -> Work<'a, Result<(), String>> {
        Box::pin(std::future::ready(self.take(filtered.clone())))
    }

    fn switch<'a>(&'a self, before: Option<&'a Service>, after: Option<&'a Service>) -> Work<'a, Result<(), String>> {
        let mut filtered = self.0.filtered.borrow().clone();
        assert_eq!(filtered.services.get(ENVIRONMENT), before);
        match after.cloned() {
            Some(service) => drop(filtered.services.insert(ENVIRONMENT.to_owned(), service)),
            None => drop(filtered.services.remove(ENVIRONMENT)),
        }
        Box::pin(std::future::ready(self.take(filtered)))
    }

    fn holds<'a>(&'a self, filtered: &'a Filtered) -> Work<'a, Result<bool, String>> {
        Box::pin(std::future::ready(Ok(*self.0.filtered.borrow() == *filtered)))
    }

    fn touched(&self) -> Work<'_, Result<(), String>> {
        Box::pin(std::future::pending())
    }

    fn remove(&self) -> Work<'_, Result<(), String>> {
        Box::pin(std::future::ready(self.take(Filtered::default())))
    }
}

fn found() -> Found {
    Found {
        engine: EngineFacts { name: "fake".into(), version: "1".into(), api_version: None },
        machine: MachineFacts { name: "fake".into(), system: "Linux".into(), kernel: "6".into() },
        platform: Platform { os: "linux".into(), arch: "amd64".into(), libc: Some("gnu".into()) },
        capacity: Capacity {
            cpu_millicores: 4000,
            memory_mib: 4096,
            instances: None,
            instance: InstanceCapacity { cpu_millicores: 4000, memory_mib: 4096 },
        },
    }
}

const CLOSURE: &str = "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

fn deployment(id: &str, alone: bool) -> Deployment {
    Deployment {
        id: format!("dpl_{id:a<22}"),
        trigger: Trigger::Deploy,
        application: DeployedApplication { name: "Shop".into(), version: None },
        closure: ClosureReference { key: CLOSURE.into(), digest: CLOSURE.into(), bytes: 1, missing: false },
        version: telo_agent_protocol::PreparedVersion::Archive(telo_agent_protocol::ArchiveVersion {
            digest: CLOSURE.into(),
        }),
        provenance: None,
        origin: None,
        platform: ClosurePlatform {
            os: "linux".into(),
            arch: "amd64".into(),
            libc: Some("gnu".into()),
            abi: "node-24".into(),
        },
        runtime: Runtime {
            telo: "0.150.0".into(),
            kernel: "node".into(),
            artifacts: vec![RuntimeArtifact::Image(ImageArtifact {
                reference: "a/b:c".into(),
                digest: CLOSURE.into(),
            })],
        },
        entry: "app/telo.yaml".into(),
        ports: vec![ApplicationPort { name: "http".into(), port: 8080, protocol: PortProtocol::Tcp }],
        main_port: Some("http".into()),
        environment: Vec::new(),
        inputs: None,
        host_values: HostValues { public_url_template: None, public_url_secondary_template: None },
        mounts: match alone {
            true => vec![VolumeMount {
                volume_id: "vol_aaaaaaaaaaaaaaaaaaaaaa".into(),
                at: "needs/data".into(),
                access: VolumeAccess::SingleWriter,
            }],
            false => Vec::new(),
        },
        resources: Resources { cpu_millicores: 1000, memory_mib: 512 },
        timeouts: Timeouts { start_seconds: 2, drain_seconds: 0, stop_seconds: 1 },
    }
}

/// What is asked of the one environment.
#[derive(Clone)]
struct Wanted {
    generation: u64,
    deployment: Option<Deployment>,
    replicas: u32,
    suspended: bool,
    /// Ports that are routed beside the one.
    more_routes: Vec<String>,
    /// The copy the volume's item names.
    copy: Option<VolumeCopy>,
}

impl Wanted {
    fn desired(&self) -> Desired {
        let environment = PresentEnvironment {
            environment_id: ENVIRONMENT.into(),
            generation: self.generation,
            names: EnvironmentNames {
                project: "acme".into(),
                stage: "production".into(),
                app: "shop".into(),
                label: "shop-production-a1b2c3".into(),
            },
            deployment: self.deployment.clone(),
            retained: Vec::new(),
            replicas: self.replicas,
            suspended: self.suspended,
            routes: std::iter::once("http".to_owned())
                .chain(self.more_routes.clone())
                .map(|port| Route {
                    need: "publicUrl".into(),
                    at: RouteAddress::Host(HostAddress { host: format!("{port}.example.com") }),
                    port,
                    r#use: RouteUse::Address,
                    certificate: CertificatePolicy::Acme,
                    forwarded_from: Vec::new(),
                    certificate_attempt: 0,
                })
                .collect(),
            hold_seconds: 45,
        };
        let mut desired = desired(vec![DesiredEnvironment::Present(environment)]);
        if let (Some(copy), Some(DesiredVolume::Present(volume))) = (&self.copy, desired.volumes.first_mut()) {
            (volume.copy, volume.generation) = (Some(copy.clone()), self.generation);
        }
        desired
    }
}

fn desired(deployments: Vec<DesiredEnvironment>) -> Desired {
    let volume = PresentVolume {
        volume_id: "vol_aaaaaaaaaaaaaaaaaaaaaa".into(),
        generation: 1,
        environment_id: ENVIRONMENT.into(),
        need: Some("data".into()),
        access: VolumeAccess::SingleWriter,
        size_mib: 1024,
        offering: None,
        copy: None,
    };
    Desired {
        protocol: Protocol::TeloAgent,
        generation: 1,
        // Every one is the whole of it: a listing in one answer.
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
        deployments,
        volumes: vec![DesiredVolume::Present(volume)],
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

/// A machine whose agent may die and come again.
struct Bench {
    world: Rc<World>,
    state: tempfile::TempDir,
    wanted: Wanted,
    pool: String,
    limits: String,
    settings: Option<serde_json::Value>,
    /// Where its control plane is asked.
    control_plane: String,
    copy_limits: CopyLimits,
}

struct Running {
    machine: Rc<Machine>,
    holdings: Rc<Holdings>,
    tasks: LocalSet,
}

impl Bench {
    fn new(pool: u8) -> Self {
        let state = tempfile::tempdir().unwrap();
        // It is there as if it had been fetched.
        let closure = state.path().join("closures").join(&CLOSURE[7..]);
        std::fs::create_dir_all(&closure).unwrap();
        let document = r#"{"format":1,"entry":"app/telo.yaml","application":{"name":"Shop"},"inputs":{},"needs":{}}"#;
        std::fs::write(closure.join("closure.json"), document).unwrap();
        let wanted = Wanted {
            generation: 0,
            deployment: None,
            replicas: 1,
            suspended: false,
            more_routes: Vec::new(),
            copy: None,
        };
        Self {
            world: Rc::default(),
            state,
            wanted,
            pool: format!("127.{pool}.0.0/16"),
            limits: String::new(),
            settings: None,
            control_plane: "http://localhost:9".into(),
            copy_limits: CopyLimits::default(),
        }
    }

    async fn start(&self, faults: Faults) -> Running {
        let config = Config::load(Some(&format!("network: {{ pool: {} }}\n{}", self.pool, self.limits))).unwrap();
        let ledger: Rc<dyn Ledger> = Rc::new(FileLedger::new(self.state.path()));
        let holdings = Rc::new(Holdings::load(ledger).await.unwrap());
        let http = HttpClient::tcp(None, EgressPolicy::open());
        let session = Session {
            control_plane: ControlPlane::new(&self.control_plane, "agt_a", "secret", http),
            keys: SealingKeyPair::generate().unwrap(),
            target_id: "tgt_aaaaaaaaaaaaaaaaaaaaaa".into(),
        };
        let machine = Machine::new(MachineParts {
            instances: Rc::new(Engine(Rc::clone(&self.world))),
            edge: Rc::new(FakeEdge(Rc::clone(&self.world))),
            state: PathBuf::from(self.state.path()),
            config: Rc::new(config),
            faults,
            found: found(),
            filter: Rc::new(FakeFilter(Rc::clone(&self.world))),
            memory_mib: None,
            healthy_for: Duration::from_millis(50),
            copy_limits: self.copy_limits,
            supervisor: None,
            router: None,
        });
        let context = Context {
            holdings: Rc::clone(&holdings),
            session: Rc::new(session),
            changed: Rc::new(Notify::new()),
            settings: Rc::new(RefCell::new(self.settings.as_ref().map(|values| TargetSettings {
                generation: 1,
                values: values.as_object().unwrap().clone(),
                grants: vec![Grant::Prepare],
            }))),
            session_base_domain: Rc::default(),
            edge_host: Rc::default(),
            control_plane_hosts: Rc::default(),
        };
        let tasks = LocalSet::new();
        tasks.run_until(machine.start(context)).await.unwrap();
        Running { machine, holdings, tasks }
    }

    /// Asks for something else.
    async fn ask(&mut self, running: &Running, change: impl FnOnce(&mut Wanted)) {
        self.wanted.generation += 1;
        change(&mut self.wanted);
        let changed = running.holdings.take(&self.wanted.desired()).await.unwrap();
        running.tasks.run_until(async { running.machine.apply(&changed) }).await;
    }

    async fn until(&self, running: &Running, what: &str, is_so: impl Fn(&EnvironmentView) -> bool) -> EnvironmentView {
        let until = Instant::now() + Duration::from_secs(15);
        running
            .tasks
            .run_until(async {
                loop {
                    let view = running.machine.environment(ENVIRONMENT).unwrap_or_default();
                    if is_so(&view) {
                        return view;
                    }
                    assert!(Instant::now() < until, "{what} never: {view:#?} {:#?}", self.world.log.borrow());
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
            })
            .await
    }

    /// Where the environment's one address leads.
    fn led(&self) -> Vec<String> {
        let filtered = self.world.filtered.borrow();
        let ports = filtered.services.get(ENVIRONMENT).map(|service| service.ports.clone()).unwrap_or_default();
        ports.values().flatten().map(ToString::to_string).collect()
    }

    /// Where the instances that run answer.
    fn addresses(&self) -> Vec<String> {
        let made = self.world.made.borrow();
        let running = made.values().filter(|made| made.state == SeenState::Running);
        let mut addresses: Vec<_> = running.map(|made| format!("{}:8080", made.address.ip())).collect();
        addresses.sort_unstable();
        addresses
    }

    fn log(&self) -> Vec<String> {
        let mut log = self.world.log.borrow_mut();
        let of = |line: String| line.replace(&format!("127.{}.", self.pool.split('.').nth(1).unwrap()), "");
        std::mem::take(&mut *log).into_iter().map(of).collect()
    }
}

fn serves(deployment: &Deployment, replicas: u64) -> impl Fn(&EnvironmentView) -> bool {
    let id = deployment.id.clone();
    move |view| {
        view.serving.as_ref().is_some_and(|serving| serving.deployment_id == id)
            && view.replicas.ready == replicas
            && view.instances.len() as u64 == replicas
    }
}

fn failed(code: &str) -> impl Fn(&EnvironmentView) -> bool + '_ {
    move |view| view.deployment.as_ref().and_then(|of| of.outcome.as_ref()).is_some_and(|of| of.code == code)
}

/// Runs a test's future on a thread of its own, as the agent's is.
fn on_thread<F: Future<Output = ()>>(work: impl FnOnce() -> F) {
    let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    // Instances are tasks of the test's, and outlive every agent.
    runtime.block_on(LocalSet::new().run_until(work()));
}

#[test]
fn one_instance_is_replaced_by_the_next_only_once_that_is_healthy() {
    on_thread(|| async {
        let mut bench = Bench::new(101);
        let running = bench.start(Faults::default()).await;
        let (first, second) = (deployment("1", false), deployment("2", false));
        bench.ask(&running, |wanted| wanted.deployment = Some(first.clone())).await;
        let view = bench.until(&running, "the first", serves(&first, 1)).await;
        assert_eq!(view.deployment.unwrap().status, DeploymentProgress::Healthy);
        assert_eq!(view.health, EnvironmentHealth::Healthy);
        assert_eq!(view.routes[0].routing, RoutingState::Routed);
        bench.ask(&running, |wanted| wanted.deployment = Some(second.clone())).await;
        bench.until(&running, "the second", serves(&second, 1)).await;
        assert_eq!(
            bench.log(),
            [
                // Its routes lead to its address from their first load, before anything answers there.
                "lead 8080".to_owned(),
                "route 0.30:8080 for 30".into(),
                format!("start {}", first.id),
                "lead 8080 0.2:8080".into(),
                // What is routed is as it was from here on.
                format!("start {}", second.id),
                "lead 8080 0.2:8080+0.3:8080".into(),
                "lead 8080 0.3:8080".into(),
                format!("stop {}", first.id),
            ]
        );
        assert_eq!(*bench.world.most.borrow(), 2);
    });
}

#[test]
fn several_instances_are_replaced_one_at_a_time_with_one_more_at_most() {
    on_thread(|| async {
        let mut bench = Bench::new(102);
        let running = bench.start(Faults::default()).await;
        let (first, second) = (deployment("1", false), deployment("2", false));
        bench.ask(&running, |wanted| (wanted.deployment, wanted.replicas) = (Some(first.clone()), 3)).await;
        bench.until(&running, "the first", serves(&first, 3)).await;
        bench.ask(&running, |wanted| wanted.deployment = Some(second.clone())).await;
        bench.until(&running, "the second", serves(&second, 3)).await;
        assert_eq!(*bench.world.most.borrow(), 4);
        // In place, up and down.
        bench.ask(&running, |wanted| wanted.replicas = 5).await;
        bench.until(&running, "five", serves(&second, 5)).await;
        bench.ask(&running, |wanted| wanted.replicas = 1).await;
        bench.until(&running, "one", serves(&second, 1)).await;
        // Past what there is room for, as many as fit.
        bench.ask(&running, |wanted| wanted.replicas = 20).await;
        let view = bench.until(&running, "a limit", |view| view.scaling.is_some() && view.replicas.ready == 7).await;
        assert_eq!(view.scaling.unwrap().code, "capacity_exceeded");
    });
}

#[test]
fn one_that_writes_alone_is_stopped_first_and_keeps_its_address() {
    on_thread(|| async {
        let mut bench = Bench::new(103);
        let running = bench.start(Faults::default()).await;
        let (first, second) = (deployment("1", true), deployment("2", true));
        bench.ask(&running, |wanted| (wanted.deployment, wanted.replicas) = (Some(first.clone()), 3)).await;
        let view = bench.until(&running, "the first", serves(&first, 1)).await;
        assert_eq!(view.scaling.unwrap().code, "storage_single_writer");
        bench.ask(&running, |wanted| wanted.replicas = 1).await;
        bench.ask(&running, |wanted| wanted.deployment = Some(second.clone())).await;
        bench.until(&running, "the second", serves(&second, 1)).await;
        // Its address leads to the one slot from the first version on, before anything listens there.
        assert_eq!(
            bench.log(),
            [
                "lead 8080 0.2:8080".to_owned(),
                "route 0.30:8080 for 45".into(),
                format!("start {}", first.id),
                format!("stop {}", first.id),
                format!("start {}", second.id),
            ]
        );
        // What could not be made to serve gives way to what did.
        let third = deployment("3", true);
        bench.world.does.borrow_mut().insert(third.id.clone(), Does::Ends(3));
        bench.ask(&running, |wanted| wanted.deployment = Some(third.clone())).await;
        bench.until(&running, "a failure", failed("rollout_failed")).await;
        bench.until(&running, "the second again", serves(&second, 1)).await;
        assert_eq!(*bench.world.most.borrow(), 1);
    });
}

#[test]
fn a_mount_of_a_volume_no_answer_named_yet_waits_for_one_that_does() {
    on_thread(|| async {
        let mut bench = Bench::new(112);
        let running = bench.start(Faults::default()).await;
        let first = deployment("1", true);
        bench.wanted.generation += 1;
        bench.wanted.deployment = Some(first.clone());
        let mut without = bench.wanted.desired();
        without.volumes.clear();
        let changed = running.holdings.take(&without).await.unwrap();
        running
            .tasks
            .run_until(async {
                running.machine.apply(&changed);
                tokio::time::sleep(Duration::from_millis(300)).await;
            })
            .await;
        let view = running.machine.environment(ENVIRONMENT).unwrap_or_default();
        assert!(bench.world.running().is_empty(), "{:?}", bench.world.log.borrow());
        assert!(view.deployment.and_then(|deployment| deployment.outcome).is_none());
        // The environment's item is as it was: the volume alone comes.
        let changed = running.holdings.take(&bench.wanted.desired()).await.unwrap();
        assert!(changed.environments.is_empty() && changed.volumes.len() == 1);
        running.tasks.run_until(async { running.machine.apply(&changed) }).await;
        bench.until(&running, "the first", serves(&first, 1)).await;
    });
}

#[test]
fn a_deployment_that_fails_changes_nothing_that_serves() {
    on_thread(|| async {
        let mut bench = Bench::new(104);
        let running = bench.start(Faults::default()).await;
        let first = deployment("1", false);
        bench.ask(&running, |wanted| wanted.deployment = Some(first.clone())).await;
        bench.until(&running, "the first", serves(&first, 1)).await;
        bench.log();
        for (at, (does, code, says)) in [
            (Does::Ends(0), "rollout_failed", "finished by itself"),
            (Does::Ends(7), "rollout_failed", "exit code 7"),
            (Does::Nothing, "rollout_timeout", "within 2 seconds"),
        ]
        .into_iter()
        .enumerate()
        {
            let next = deployment(&format!("f{at}"), false);
            bench.world.does.borrow_mut().insert(next.id.clone(), does);
            bench.ask(&running, |wanted| wanted.deployment = Some(next.clone())).await;
            let is = |view: &EnvironmentView| {
                failed(code)(view)
                    && view.deployment.as_ref().unwrap().deployment_id == next.id
                    && view.instances.len() == 1
            };
            let view = bench.until(&running, code, is).await;
            let outcome = view.deployment.unwrap().outcome.unwrap();
            assert!(outcome.message.contains(says), "{}", outcome.message);
            assert!(serves(&first, 1)(&bench.until(&running, "the first still", |_| true).await));
            // The item names what serves again, and there is nothing to roll out.
            bench.ask(&running, |wanted| wanted.deployment = Some(first.clone())).await;
        }
        // A route that is not put in force fails it, too.
        let next = deployment("r", false);
        *bench.world.edge_fails.borrow_mut() = Some(EdgeError::Refused("no such host".into()));
        bench
            .ask(&running, |wanted| {
                (wanted.deployment, wanted.more_routes) = (Some(next.clone()), vec!["admin".into()]);
            })
            .await;
        bench.until(&running, "no route", failed("routing_unavailable")).await;
        *bench.world.edge_fails.borrow_mut() = None;
        // As does one that is left out of a table that is.
        bench
            .ask(&running, |wanted| {
                (wanted.deployment, wanted.more_routes) = (Some(first.clone()), Vec::new());
            })
            .await;
        let next = deployment("o", false);
        bench.world.edge_leaves_out.set(true);
        bench.ask(&running, |wanted| wanted.deployment = Some(next.clone())).await;
        let left_out = |view: &EnvironmentView| {
            failed("routing_unavailable")(view) && view.deployment.as_ref().unwrap().deployment_id == next.id
        };
        let view = bench.until(&running, "left out", left_out).await;
        assert_eq!(view.deployment.unwrap().outcome.unwrap().detail.as_deref(), Some("it has no certificate"));
        assert_eq!(view.routes[0].routing, RoutingState::Refused);
        bench.world.edge_leaves_out.set(false);
        let stopped = format!("stop {}", first.id);
        assert!(!bench.log().contains(&stopped));
        // There is not room for everything.
        let mut large = deployment("l", false);
        large.resources.memory_mib = 4096;
        bench.ask(&running, |wanted| wanted.deployment = Some(large.clone())).await;
        bench.until(&running, "no room", failed("capacity_exceeded")).await;
        assert!(bench.world.running().contains(&first.id));
    });
}

#[test]
fn suspending_stops_everything_and_keeps_it_and_absence_removes_it() {
    on_thread(|| async {
        let mut bench = Bench::new(105);
        let running = bench.start(Faults::default()).await;
        let first = deployment("1", true);
        bench.ask(&running, |wanted| wanted.deployment = Some(first.clone())).await;
        bench.until(&running, "the first", serves(&first, 1)).await;
        bench.ask(&running, |wanted| wanted.suspended = true).await;
        bench
            .until(&running, "suspended", |view| view.state == EnvironmentState::Suspended && view.instances.is_empty())
            .await;
        assert_eq!(bench.log().last().unwrap(), &format!("stop {}", first.id));
        assert!(matches!(bench.world.applied.borrow().routes[0].upstreams, Upstreams::Suspended));
        bench.ask(&running, |wanted| wanted.suspended = false).await;
        bench.until(&running, "again", serves(&first, 1)).await;

        // Another start of the agent leaves everything as it is, and what is not named any more, too.
        drop(running);
        bench.log();
        let running = bench.start(Faults::default()).await;
        let changed = running.holdings.take(&desired(Vec::new())).await.unwrap();
        running.tasks.run_until(async { running.machine.apply(&changed) }).await;
        bench.until(&running, "the first", serves(&first, 1)).await;
        assert_eq!(bench.log(), Vec::<String>::new());

        let absent = AbsentEnvironment {
            environment_id: ENVIRONMENT.into(),
            generation: 99,
            purge: true,
            moved_to_target_id: None,
        };
        let volume = bench.state.path().join("volumes/vol_aaaaaaaaaaaaaaaaaaaaaa");
        assert!(volume.is_dir());
        let changed = running.holdings.take(&desired(vec![DesiredEnvironment::Absent(absent)])).await.unwrap();
        running.tasks.run_until(async { running.machine.apply(&changed) }).await;
        let until = Instant::now() + Duration::from_secs(10);
        while running.machine.environment(ENVIRONMENT).is_some() {
            assert!(Instant::now() < until);
            running.tasks.run_until(tokio::time::sleep(Duration::from_millis(10))).await;
        }
        assert!(bench.world.made.borrow().is_empty() && bench.world.networks.borrow().is_empty());
        assert!(!volume.exists());
    });
}

#[test]
fn what_ends_by_itself_is_started_again() {
    on_thread(|| async {
        let mut bench = Bench::new(106);
        let running = bench.start(Faults::default()).await;
        let first = deployment("1", false);
        bench.ask(&running, |wanted| wanted.deployment = Some(first.clone())).await;
        bench.until(&running, "the first", serves(&first, 1)).await;
        let id = bench.world.made.borrow().keys().next().unwrap().clone();
        bench.world.end(&id, 9);
        let view = bench
            .until(&running, "again", |view| view.instances.iter().any(|one| one.run == 1) && serves(&first, 1)(view))
            .await;
        let exit = view.instances[0].last_exit.clone().unwrap();
        assert_eq!((exit.code, exit.reason), (Some(9), ExitReason::Failed));
        assert_eq!(view.deployment.unwrap().status, DeploymentProgress::Healthy);
    });
}

#[test]
fn an_address_leads_to_what_is_ready_and_stays() {
    on_thread(|| async {
        let mut bench = Bench::new(109);
        let running = bench.start(Faults::default()).await;
        let first = deployment("1", false);
        bench.ask(&running, |wanted| (wanted.deployment, wanted.replicas) = (Some(first.clone()), 2)).await;
        bench.until(&running, "both", serves(&first, 2)).await;
        let both = bench.addresses();
        assert_eq!((bench.led(), both.len()), (both.clone(), 2));
        let routed = bench.world.applied.borrow().clone();
        // One that ends is left out at once, and is back once it is healthy again.
        let id = bench.world.made.borrow().keys().next().unwrap().clone();
        let gone = format!("{}:8080", bench.world.made.borrow()[&id].address.ip());
        bench.world.end(&id, 9);
        bench.until(&running, "left out", |_| bench.led().len() == 1).await;
        assert!(!bench.led().contains(&gone));
        bench.until(&running, "back", |_| bench.led() == both).await;
        let exits = bench.until(&running, "well", serves(&first, 2)).await;
        assert!(exits.instances.iter().any(|one| one.run == 1));
        // The last of all stays.
        bench.ask(&running, |wanted| wanted.replicas = 1).await;
        bench.until(&running, "one", serves(&first, 1)).await;
        let last = bench.led();
        let id = bench.world.made.borrow().keys().next().unwrap().clone();
        bench.log();
        bench.world.end(&id, 9);
        bench.until(&running, "again", |view| !bench.world.log.borrow().is_empty() && serves(&first, 1)(view)).await;
        assert_eq!((bench.led(), bench.log()), (last.clone(), vec![format!("start {}", first.id)]));

        // The machine starts again: nothing runs, and the packet filter holds nothing.
        drop(running);
        bench.world.end(&id, 137);
        bench.world.filtered.take();
        let running = bench.start(Faults::default()).await;
        bench.until(&running, "after a start", |view| !bench.addresses().is_empty() && serves(&first, 1)(view)).await;
        assert_eq!((bench.led(), bench.addresses()), (last.clone(), last));
        assert_eq!(*bench.world.applied.borrow(), routed);

        // A port that is another number is asked where it was, and one that takes a number somebody has is not.
        let mut second = deployment("2", false);
        second.ports[0].port = 8081;
        second.ports.push(ApplicationPort { name: "admin".into(), port: 8080, protocol: PortProtocol::Tcp });
        second.main_port = Some("admin".into());
        bench.ask(&running, |wanted| wanted.deployment = Some(second.clone())).await;
        bench.until(&running, "another", serves(&second, 1)).await;
        assert!(bench.led()[0].ends_with(":8081"), "{:?}", bench.led());
        assert_eq!(*bench.world.applied.borrow(), routed);
        bench.ask(&running, |wanted| wanted.more_routes = vec!["admin".into()]).await;
        bench
            .until(&running, "both ports", |_| bench.world.filtered.borrow().services[ENVIRONMENT].ports.len() == 2)
            .await;
        let ports = bench.world.filtered.borrow().services[ENVIRONMENT].ports.clone();
        let ports: Vec<_> = ports.iter().map(|(port, to)| (*port, to[0].port())).collect();
        assert_eq!(ports, [(8080, 8081), (8081, 8080)]);
    });
}

#[test]
fn what_leaves_is_drained_from_when_nothing_leads_to_it() {
    on_thread(|| async {
        let mut bench = Bench::new(110);
        let running = bench.start(Faults::default()).await;
        let mut first = deployment("1", false);
        first.timeouts.drain_seconds = 1;
        bench.ask(&running, |wanted| (wanted.deployment, wanted.replicas) = (Some(first.clone()), 2)).await;
        bench.until(&running, "both", serves(&first, 2)).await;
        bench.world.filter_fails.set(true);
        bench.ask(&running, |wanted| wanted.replicas = 1).await;
        running.tasks.run_until(tokio::time::sleep(Duration::from_millis(2500))).await;
        assert_eq!(bench.addresses().len(), 2);
        bench.world.filter_fails.set(false);
        bench.until(&running, "one left out", |_| bench.led().len() == 1).await;
        let began = Instant::now();
        bench.until(&running, "one", serves(&first, 1)).await;
        assert!(began.elapsed() > Duration::from_millis(800), "{:?}", began.elapsed());
    });
}

/// Every point the second rollout passes, by its first visit.
fn points(alone: bool, pool: u8) -> Vec<String> {
    let seen: Rc<RefCell<Vec<String>>> = Rc::default();
    let (noted, seen_before) = (Rc::clone(&seen), Rc::clone(&seen));
    on_thread(|| async move {
        let mut bench = Bench::new(pool);
        let faults = Faults::at(move |point| {
            let mut noted = noted.borrow_mut();
            if !noted.iter().any(|known| known == point) {
                noted.push(point.to_owned());
            }
            false
        });
        let running = bench.start(faults).await;
        let (first, second) = (deployment("1", alone), deployment("2", alone));
        bench.ask(&running, |wanted| wanted.deployment = Some(first.clone())).await;
        bench.until(&running, "the first", serves(&first, 1)).await;
        seen_before.borrow_mut().clear();
        bench.ask(&running, |wanted| wanted.deployment = Some(second.clone())).await;
        bench.until(&running, "the second", serves(&second, 1)).await;
    });
    seen.take()
}

/// Kills the agent at `point` of the second rollout, and starts another.
fn killed_at(point: &str, alone: bool, pool: u8) {
    on_thread(|| async {
        let mut bench = Bench::new(pool);
        let (first, second) = (deployment("1", alone), deployment("2", alone));
        let running = bench.start(Faults::default()).await;
        bench.ask(&running, |wanted| wanted.deployment = Some(first.clone())).await;
        bench.until(&running, "the first", serves(&first, 1)).await;
        drop(running);

        let died: Rc<Cell<bool>> = Rc::default();
        let (noted, at) = (Rc::clone(&died), point.to_owned());
        let dies = move |reached: &str| {
            noted.set(noted.get() || reached == at);
            // Killed, it reaches nothing further either.
            noted.get()
        };
        let running = bench.start(Faults::at(dies)).await;
        bench.ask(&running, |wanted| wanted.deployment = Some(second.clone())).await;
        let until = Instant::now() + Duration::from_secs(10);
        while !died.get() {
            assert!(Instant::now() < until, "{point} is not reached");
            running.tasks.run_until(tokio::time::sleep(Duration::from_millis(5))).await;
        }
        drop(running);

        let running = bench.start(Faults::default()).await;
        bench.until(&running, &format!("the second after {point}"), serves(&second, 1)).await;
        assert_eq!(bench.world.running(), std::slice::from_ref(&second.id), "{point}");
        assert_eq!(bench.led(), bench.addresses(), "{point}");
        assert_eq!(bench.world.made.borrow().len(), 1, "{point}");
        assert!(*bench.world.most.borrow() <= if alone { 1 } else { 2 }, "{point}");
        let left: Vec<_> = std::fs::read_dir(Path::new(bench.state.path()).join("instances")).unwrap().collect();
        assert_eq!(left.len(), 1, "{point}");
    });
}

#[test]
fn a_kill_at_any_step_of_a_rollout_leaves_one_effect() {
    for alone in [false, true] {
        let pool = if alone { 108 } else { 107 };
        let points = points(alone, pool);
        assert!(points.len() >= 12, "{points:?}");
        for point in points {
            killed_at(&point, alone, pool);
        }
    }
}

/// Owners are Unix's: what these tests give a volume is another group of the user's own.
#[cfg(unix)]
mod owners {
    use super::*;

/// The version that shares a volume with its other instances.
fn sharing(id: &str) -> Deployment {
    let mut shared = deployment(id, false);
    shared.mounts = vec![VolumeMount {
        volume_id: "vol_aaaaaaaaaaaaaaaaaaaaaa".into(),
        at: "needs/data".into(),
        access: VolumeAccess::Shared,
    }];
    shared
}

/// A group of this user's that is not its own, to stand for another owner of a volume; none where there is
/// none, or where its own is not the one a volume is given to.
fn other_group() -> Option<u32> {
    let status = std::fs::read_to_string("/proc/self/status").unwrap();
    let numbers = |name: &str| -> Vec<u32> {
        let line = status.lines().find(|line| line.starts_with(name)).unwrap_or_default();
        line.split_whitespace().skip(1).filter_map(|number| number.parse().ok()).collect()
    };
    let (user, group) = (numbers("Uid:")[1], numbers("Gid:")[1]);
    (user == group).then(|| numbers("Groups:").into_iter().find(|other| *other != group)).flatten()
}

/// Two instances of a version share a volume that is another owner's, and the next version is rolled out;
/// killed at `kill` where given. The points the rollout passes.
fn handed_over(group: u32, pool: u8, kill: Option<&str>) -> Vec<String> {
    use std::os::unix::fs::{chown, MetadataExt};
    let seen: Rc<RefCell<Vec<String>>> = Rc::default();
    let noted = Rc::clone(&seen);
    let kill = kill.map(str::to_owned);
    on_thread(|| async move {
        let mut bench = Bench::new(pool);
        let (first, second) = (sharing("1"), sharing("2"));
        let volume = bench.state.path().join("volumes/vol_aaaaaaaaaaaaaaaaaaaaaa");
        let running = bench.start(Faults::default()).await;
        bench.ask(&running, |wanted| (wanted.deployment, wanted.replicas) = (Some(first.clone()), 2)).await;
        bench.until(&running, "the first", serves(&first, 2)).await;
        drop(running);
        // As a version before the user of each environment was its own leaves it.
        let own = std::fs::metadata(&volume).unwrap().gid();
        chown(&volume, None, Some(group)).unwrap();
        *bench.world.volume.borrow_mut() = Some(volume.clone());

        let died: Rc<Cell<bool>> = Rc::default();
        let (told, at) = (Rc::clone(&died), kill.clone());
        let faults = Faults::at(move |reached| {
            let mut noted = noted.borrow_mut();
            if !noted.iter().any(|known| known == reached) {
                noted.push(reached.to_owned());
            }
            told.set(told.get() || at.as_deref() == Some(reached));
            // Killed, it reaches nothing further either.
            told.get()
        });
        let running = bench.start(faults).await;
        bench.ask(&running, |wanted| wanted.deployment = Some(second.clone())).await;
        if kill.is_some() {
            let until = Instant::now() + Duration::from_secs(10);
            while !died.get() {
                assert!(Instant::now() < until, "{kill:?} is not reached");
                running.tasks.run_until(tokio::time::sleep(Duration::from_millis(5))).await;
            }
            drop(running);
            let running = bench.start(Faults::default()).await;
            bench.until(&running, "the second after the kill", serves(&second, 2)).await;
        } else {
            bench.until(&running, "the second", serves(&second, 2)).await;
        }
        let at = bench.world.group_at.borrow().clone();
        let to = |what: &str, version: &Deployment| -> Vec<usize> {
            let prefix = format!("{what} {} ", version.id);
            at.iter().enumerate().filter(|(_, line)| line.starts_with(&prefix)).map(|(at, _)| at).collect()
        };
        let (stops, starts) = (to("stop", &first), to("start", &second));
        // A handover and no overlap: every one before ended before the first of the next began.
        assert!(stops.len() == 2 && starts.len() >= 2, "{kill:?} {at:?}");
        assert!(stops.iter().max() < starts.iter().min(), "{kill:?} {at:?}");
        // The volume was the other owner's while anything mounted it, and is the environment's from the next start.
        assert!(stops.iter().all(|at_stop| at[*at_stop].ends_with(&format!(" {group}"))), "{kill:?} {at:?}");
        assert!(starts.iter().all(|at_start| at[*at_start].ends_with(&format!(" {own}"))), "{kill:?} {at:?}");
        assert_eq!(std::fs::metadata(&volume).unwrap().gid(), own, "{kill:?}");
        assert_eq!(bench.world.running().len(), 2, "{kill:?}");
    });
    seen.take()
}

#[test]
fn a_volume_is_given_to_its_environment_only_while_nothing_mounts_it_so_that_rollout_is_a_handover() {
    let Some(group) = other_group() else {
        eprintln!("skipped: this user has no group beside its own to stand for another owner");
        return;
    };
    let points = handed_over(group, 160, None);
    let around = ["handover.begun", "volumes.reowning", "volumes.reowned"];
    assert!(around.iter().all(|point| points.iter().any(|seen| seen == point)), "{points:?}");
    // A kill at each of them is the same step again.
    for (at, point) in around.iter().enumerate() {
        handed_over(group, 161 + u8::try_from(at).unwrap(), Some(point));
    }
}

/// Two instances of a version share a volume that is another owner's (an upgrade left it so); then one of
/// them is gone and made again, a third is asked for, or every one is gone. Killed at `kill` where given.
/// The users of the instances made after, and the volume's group at the end.
fn made_again(group: u32, pool: u8, change: &str, kill: Option<&str>) -> (Vec<u32>, u32, u32, Vec<String>, Vec<String>) {
    use std::os::unix::fs::{chown, MetadataExt};
    let (change, kill) = (change.to_owned(), kill.map(str::to_owned));
    let out: Rc<RefCell<(Vec<u32>, u32, u32, Vec<String>, Vec<String>)>> = Rc::default();
    let result = Rc::clone(&out);
    on_thread(|| async move {
        let mut bench = Bench::new(pool);
        let first = sharing("1");
        let volume = bench.state.path().join("volumes/vol_aaaaaaaaaaaaaaaaaaaaaa");
        let running = bench.start(Faults::default()).await;
        bench.ask(&running, |wanted| (wanted.deployment, wanted.replicas) = (Some(first.clone()), 2)).await;
        bench.until(&running, "the first", serves(&first, 2)).await;
        drop(running);
        let own = std::fs::metadata(&volume).unwrap().gid();
        chown(&volume, None, Some(group)).unwrap();
        *bench.world.volume.borrow_mut() = Some(volume.clone());
        let gone = |count: usize| {
            let mut made = bench.world.made.borrow_mut();
            let ids: Vec<String> = made.keys().take(count).cloned().collect();
            for id in ids {
                if let Some(instance) = made.remove(&id) {
                    instance.serving.map(|serving| serving.abort());
                }
            }
        };
        let replicas = match change.as_str() {
            "one gone" => {
                gone(1);
                2
            }
            "scale up" => 3,
            _ => {
                gone(2);
                2
            }
        };
        bench.world.users.borrow_mut().clear();
        let died: Rc<Cell<bool>> = Rc::default();
        let (told, at) = (Rc::clone(&died), kill.clone());
        let noted: Rc<RefCell<Vec<String>>> = Rc::default();
        let seen = Rc::clone(&noted);
        let faults = Faults::at(move |reached| {
            seen.borrow_mut().push(reached.to_owned());
            told.set(told.get() || at.as_deref() == Some(reached));
            told.get()
        });
        let mut running = bench.start(faults).await;
        bench.ask(&running, |wanted| wanted.replicas = replicas).await;
        if kill.is_some() {
            let until = Instant::now() + Duration::from_secs(10);
            while !died.get() {
                assert!(Instant::now() < until, "{kill:?} is not reached");
                running.tasks.run_until(tokio::time::sleep(Duration::from_millis(5))).await;
            }
            drop(running);
            running = bench.start(Faults::default()).await;
        }
        bench.until(&running, "all of them", serves(&first, u64::from(replicas as u32))).await;
        let users = bench.world.users.borrow().clone();
        let points = noted.borrow().clone();
        *result.borrow_mut() = (users, std::fs::metadata(&volume).unwrap().gid(), own, points, bench.world.group_at.borrow().clone());
        assert_eq!(bench.world.running().len(), replicas as usize);
    });
    out.take()
}

/// This process's user, which is the owner of every volume the agent makes in these tests.
fn own_user() -> u32 {
    use std::os::unix::fs::MetadataExt;
    std::fs::metadata("/proc/self").unwrap().uid()
}

/// The group of the volume at each start of an instance, as `made_again` saw them.
fn at_starts(at: &[String]) -> Vec<String> {
    at.iter().filter(|line| line.starts_with("start ")).map(|line| line.rsplit(' ').next().unwrap().to_owned()).collect()
}

#[test]
fn an_instance_made_beside_one_that_mounts_a_volume_runs_as_the_volumes_owner_and_leaves_it_so() {
    let Some(group) = other_group() else {
        eprintln!("skipped: this user has no group beside its own to stand for another owner");
        return;
    };
    for (at, change) in ["one gone", "scale up"].into_iter().enumerate() {
        let pool = 170 + u8::try_from(at).unwrap() * 4;
        // A kill after the choice is recorded and before the instance exists makes the same one.
        for (more, kill) in [(0, None), (1, Some("instance.user"))] {
            let (users, now, _, points, at) = made_again(group, pool + more, change, kill);
            assert_eq!((users, now), (vec![own_user()], group), "{change} {kill:?}");
            assert!(!points.iter().any(|point| point == "volumes.reowning"), "{change} {kill:?} {points:?}");
            assert_eq!(at_starts(&at), vec![group.to_string()], "{change} {kill:?}");
        }
    }
}

#[test]
fn with_every_instance_gone_the_volume_is_given_to_the_environment_before_the_first_is_made() {
    let Some(group) = other_group() else {
        eprintln!("skipped: this user has no group beside its own to stand for another owner");
        return;
    };
    let (users, now, own, points, at) = made_again(group, 180, "all gone", None);
    let order = |point: &str| points.iter().position(|seen| seen == point).unwrap_or(usize::MAX);
    assert!(order("instance.user") < order("volumes.reowning"), "{points:?}");
    assert!(order("volumes.reowning") < order("volumes.reowned"), "{points:?}");
    assert_eq!((users, now), (vec![own_user(); 2], own));
    // Both began on a volume that was the environment's already.
    assert_eq!(at_starts(&at), vec![own.to_string(); 2]);
    for (at, point) in ["instance.user", "volumes.reowning", "volumes.reowned"].into_iter().enumerate() {
        let (users, now, own, _, at) = made_again(group, 181 + u8::try_from(at).unwrap(), "all gone", Some(point));
        assert_eq!((users, now), (vec![own_user(); 2], own), "{point}");
        assert_eq!(at_starts(&at), vec![own.to_string(); 2], "{point}");
    }
}

#[test]
fn the_next_version_is_no_handover_where_no_instance_of_another_owner_mounts_the_volume() {
    let Some(group) = other_group() else {
        eprintln!("skipped: this user has no group beside its own to stand for another owner");
        return;
    };
    use std::os::unix::fs::chown;
    on_thread(|| async move {
        let mut bench = Bench::new(185);
        let (first, second) = (sharing("1"), sharing("2"));
        let volume = bench.state.path().join("volumes/vol_aaaaaaaaaaaaaaaaaaaaaa");
        let running = bench.start(Faults::default()).await;
        bench.ask(&running, |wanted| (wanted.deployment, wanted.replicas) = (Some(first.clone()), 2)).await;
        bench.until(&running, "the first", serves(&first, 2)).await;
        drop(running);
        chown(&volume, None, Some(group)).unwrap();
        let ids: Vec<String> = bench.world.made.borrow().keys().cloned().collect();
        for id in ids {
            if let Some(instance) = bench.world.made.borrow_mut().remove(&id) {
                instance.serving.map(|serving| serving.abort());
            }
        }
        let noted: Rc<RefCell<Vec<String>>> = Rc::default();
        let seen = Rc::clone(&noted);
        let running = bench.start(Faults::at(move |reached| {
            seen.borrow_mut().push(reached.to_owned());
            false
        }))
        .await;
        bench.until(&running, "the first made again", serves(&first, 2)).await;
        *bench.world.volume.borrow_mut() = Some(volume.clone());
        noted.borrow_mut().clear();
        bench.ask(&running, |wanted| wanted.deployment = Some(second.clone())).await;
        bench.until(&running, "the second", serves(&second, 2)).await;
        assert!(!noted.borrow().iter().any(|point| point == "handover.begun"), "{:?}", noted.borrow());
        let at = bench.world.group_at.borrow().clone();
        let index = |prefix: &str| -> Vec<usize> {
            at.iter().enumerate().filter(|(_, line)| line.starts_with(prefix)).map(|(at, _)| at).collect()
        };
        // Both are there for a while: the next began before the last of the one before ended.
        assert!(index(&format!("start {} ", second.id)).iter().min() < index(&format!("stop {} ", first.id)).iter().max(), "{at:?}");
    });
}
}

#[test]
fn a_kill_at_any_step_of_a_removal_leaves_nothing() {
    on_thread(|| async {
        for point in ["absent.unrouted", "absent.unserved", "instance.stopped", "absent.ended", "network.removed"] {
            let mut bench = Bench::new(111);
            let first = deployment("1", false);
            let running = bench.start(Faults::default()).await;
            bench.ask(&running, |wanted| wanted.deployment = Some(first.clone())).await;
            bench.until(&running, "the first", serves(&first, 1)).await;
            drop(running);
            let died: Rc<Cell<bool>> = Rc::default();
            let noted = Rc::clone(&died);
            let dies = move |reached: &str| {
                noted.set(noted.get() || reached == point);
                noted.get()
            };
            let running = bench.start(Faults::at(dies)).await;
            bench.wanted.generation += 1;
            let absent = AbsentEnvironment {
                environment_id: ENVIRONMENT.into(),
                generation: bench.wanted.generation,
                purge: false,
                moved_to_target_id: None,
            };
            let changed = running.holdings.take(&desired(vec![DesiredEnvironment::Absent(absent)])).await.unwrap();
            running.tasks.run_until(async { running.machine.apply(&changed) }).await;
            let until = Instant::now() + Duration::from_secs(10);
            while !died.get() {
                assert!(Instant::now() < until, "{point} is not reached");
                running.tasks.run_until(tokio::time::sleep(Duration::from_millis(5))).await;
            }
            drop(running);
            let running = bench.start(Faults::default()).await;
            while running.machine.environment(ENVIRONMENT).is_some() {
                assert!(Instant::now() < until, "{point}");
                running.tasks.run_until(tokio::time::sleep(Duration::from_millis(5))).await;
            }
            assert!(bench.world.made.borrow().is_empty() && bench.world.networks.borrow().is_empty(), "{point}");
            assert!(bench.world.filtered.borrow().services.is_empty(), "{point}");
            assert!(bench.world.applied.borrow().routes.is_empty(), "{point}");
        }
    });
}

#[test]
fn what_the_machine_limits_wins_over_the_targets_settings() {
    on_thread(|| async {
        let mut bench = Bench::new(120);
        let settings = serde_json::json!({
            "memoryMiB": 3000, "instance": { "cpuMillicores": 3000 }, "preparation": { "memoryMiB": 2048, "timeoutSeconds": 60 },
        });
        bench.settings = Some(settings);
        let told = |running: &Running| {
            let facts = running.machine.facts();
            let of = facts.capacity;
            (of.cpu_millicores, of.memory_mib, of.instance.cpu_millicores, of.instance.memory_mib, facts.limits)
        };
        let running = bench.start(Faults::default()).await;
        assert_eq!(told(&running), (4000, 3000, 3000, 3000, None));
        assert_eq!(running.machine.preparation_bounds(), (Duration::from_secs(60), 2048, 2000));
        bench.limits = "limits: { memoryMiB: 2000, instance: { cpuMillicores: 1000 }, preparation: { memoryMiB: 1024, \
                        timeoutSeconds: 600, cpuMillicores: 1500 }, grants: [] }"
            .to_owned();
        let running = bench.start(Faults::default()).await;
        let (cpu, memory, instance_cpu, instance_memory, limits) = told(&running);
        assert_eq!((cpu, memory, instance_cpu, instance_memory), (4000, 2000, 1000, 2000));
        let limits = serde_json::to_value(limits.unwrap()).unwrap();
        let preparation = serde_json::json!({ "timeoutSeconds": 600, "memoryMiB": 1024, "cpuMillicores": 1500 });
        let of_instance = serde_json::json!({ "cpuMillicores": 1000 });
        let all = serde_json::json!({
            "memoryMiB": 2000, "instance": of_instance, "preparation": preparation, "grants": [],
        });
        assert_eq!(limits, all);
        assert_eq!(running.machine.preparation_bounds(), (Duration::from_secs(60), 1024, 1500));
        // What is asked for nothing more is asked for no more than the limits, either.
        bench.settings = None;
        let running = bench.start(Faults::default()).await;
        assert_eq!(running.machine.preparation_bounds(), (Duration::from_secs(600), 1024, 1500));
    });
}

/// An edge another machine would be sent to: it says who asks it, and answers nothing else.
async fn peer_edge() -> (EdgeEndpoint, JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let task = spawn_local(async move {
        loop {
            let Ok((mut stream, peer)) = listener.accept().await else { continue };
            spawn_local(async move {
                let mut head = [0; 1024];
                let read = stream.read(&mut head).await.unwrap_or(0);
                let asked = String::from_utf8_lossy(&head[..read]).starts_with("GET /.well-known/telo-peer-address ");
                let body = if asked { peer.ip().to_string() } else { String::new() };
                let status = if asked { "200 OK" } else { "404 Not Found" };
                let answer =
                    format!("HTTP/1.1 {status}\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
                drop(stream.write_all(answer.as_bytes()).await);
            });
        }
    });
    (EdgeEndpoint { url, ca: None }, task)
}

#[test]
fn a_forward_is_said_once_its_edge_answers_and_going_absent_leaves_with_the_load_that_carries_the_environment_s_own_route(
) {
    on_thread(|| async {
        let mut bench = Bench::new(119);
        let running = bench.start(Faults::default()).await;
        let first = deployment("1", false);
        bench.ask(&running, |wanted| wanted.deployment = Some(first.clone())).await;
        bench.until(&running, "the first", serves(&first, 1)).await;
        let (edge, _server) = peer_edge().await;
        let host = |name: &str| RouteAddress::Host(HostAddress { host: format!("{name}.example.com") });
        let (at, away) = (host("http"), host("away"));
        let forward = |generation, routes| {
            let present = PresentForward { environment_id: ENVIRONMENT.into(), generation, edge: edge.clone(), routes };
            DesiredForward::Present(present)
        };
        let routed = [&at, &away]
            .map(|at| ForwardRoute { at: at.clone(), to: at.clone(), certificate: CertificatePolicy::Acme })
            .to_vec();
        let take = |item: DesiredForward| {
            let mut desired = bench.wanted.desired();
            desired.forwards = vec![item];
            let holdings = Rc::clone(&running.holdings);
            let machine = Rc::clone(&running.machine);
            async move {
                let changed = holdings.take(&desired).await.unwrap();
                machine.apply(&changed);
            }
        };
        running.tasks.run_until(take(forward(1, routed))).await;
        let said = |running: &Running| running.machine.forward(ENVIRONMENT);
        let until = Instant::now() + Duration::from_secs(10);
        while said(&running).is_none_or(|view| view.state != ForwardState::Forwarding) {
            assert!(Instant::now() < until, "it never forwards: {:?}", said(&running));
            running.tasks.run_until(tokio::time::sleep(Duration::from_millis(20))).await;
        }
        let view = said(&running).unwrap();
        assert_eq!((view.generation, view.from), (1, vec!["127.0.0.1".to_owned()]));
        // Both are in the table at the address the environment has: the edge decides which answers whom.
        let table = bench.world.applied.borrow().clone();
        let forwarded = |table: &RouteTable, at: &RouteAddress| {
            table
                .routes
                .iter()
                .any(|route| &route.at == at && matches!(&route.upstreams, Upstreams::Forward(to) if to.edge == edge))
        };
        let own = |table: &RouteTable, at: &RouteAddress| {
            table.routes.iter().any(|route| &route.at == at && !matches!(route.upstreams, Upstreams::Forward(_)))
        };
        assert!(forwarded(&table, &at) && own(&table, &at) && forwarded(&table, &away), "{table:?}");
        // Absent, it stays while the environment has no route of its own at one of its addresses.
        let absent = DesiredForward::Absent(AbsentForward { environment_id: ENVIRONMENT.into(), generation: 2 });
        running.tasks.run_until(take(absent)).await;
        running.tasks.run_until(tokio::time::sleep(Duration::from_millis(500))).await;
        running.machine.reconcile();
        running.tasks.run_until(tokio::time::sleep(Duration::from_millis(200))).await;
        let table = bench.world.applied.borrow().clone();
        assert!(forwarded(&table, &away) && !own(&table, &away), "{table:?}");
        assert_eq!(running.machine.forward(ENVIRONMENT), None);
        // The load that first carries the environment's own route there carries the forward no more.
        bench.ask(&running, |wanted| wanted.more_routes = vec!["away".into()]).await;
        let until = Instant::now() + Duration::from_secs(10);
        loop {
            let table = bench.world.applied.borrow().clone();
            if own(&table, &away) {
                assert!(!forwarded(&table, &away) && !forwarded(&table, &at), "{table:?}");
                break;
            }
            assert!(forwarded(&table, &away), "nothing answers {away:?}: {table:?}");
            assert!(Instant::now() < until, "the environment never routes there: {table:?}");
            running.tasks.run_until(tokio::time::sleep(Duration::from_millis(5))).await;
        }
    });
}

/// The chunks of one volume copy, kept as a control plane keeps them.
#[derive(Default)]
struct Chunks {
    stored: BTreeMap<u64, (Vec<u8>, [u8; 32])>,
    highest: u64,
    /// After this many chunks stored, the next is answered as a restore would: every number moved here.
    restored_after: Option<(u64, u64)>,
    /// Every number put, in order, and every chunk stored, kept whatever is asked.
    puts: Vec<u64>,
    kept: BTreeMap<u64, Vec<u8>>,
}

type Store = std::sync::Arc<std::sync::Mutex<Chunks>>;

fn chunk_answer(
    status: u16,
    headers: &[(&str, String)],
    body: Vec<u8>,
) -> telorun_http_transport::http::Response<telorun_http_transport::Body> {
    let mut answer = telorun_http_transport::http::Response::builder().status(status);
    for (name, value) in headers {
        answer = answer.header(*name, value);
    }
    answer.body(telorun_http_transport::Body::from(body)).unwrap()
}

fn mismatch(current: u64) -> telorun_http_transport::http::Response<telorun_http_transport::Body> {
    let body = serde_json::json!({ "type": "about:blank", "title": "Version mismatch", "status": 412,
        "code": "version_mismatch", "currentVersion": current });
    chunk_answer(412, &[("content-type", "application/problem+json".into())], body.to_string().into_bytes())
}

/// A control plane that holds the chunks of volume copies and nothing else, answering a chunk not stored yet at
/// once.
async fn chunk_store() -> String {
    chunk_store_of(Chunks::default()).await.0
}

async fn chunk_store_of(chunks: Chunks) -> (String, Store) {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let address = format!("http://{}", listener.local_addr().unwrap());
    let listener = telorun_http_transport::Listener::Tcp(TcpListener::from_std(listener).unwrap());
    let chunks: Store = std::sync::Arc::new(std::sync::Mutex::new(chunks));
    let store = std::sync::Arc::clone(&chunks);
    let handler = move |request: telorun_http_transport::Request<telorun_http_transport::IncomingBody>, _| {
        let chunks = std::sync::Arc::clone(&chunks);
        async move {
            let (head, body) = request.into_parts();
            let Some(number) =
                head.uri.path().strip_prefix("/agent/v1/volume-copies/vcp_aaaaaaaaaaaaaaaaaaaaaa/chunks/")
            else {
                return chunk_answer(404, &[], format!("{} is not asked here", head.uri.path()).into_bytes());
            };
            let number: u64 = number.parse().unwrap();
            if head.method == "PUT" {
                let digest = parse_content_digest(head.headers.get("content-digest").and_then(|of| of.to_str().ok()));
                let bytes = body.read_to_end(1 << 27).await.unwrap().to_vec();
                let digest = digest.unwrap();
                assert_eq!(block_digest(&bytes), digest, "a chunk is what its digest says");
                let mut chunks = chunks.lock().unwrap();
                chunks.puts.push(number);
                if let Some((_, to)) = chunks.restored_after.filter(|(after, _)| chunks.kept.len() as u64 == *after) {
                    (chunks.restored_after, chunks.highest) = (None, to);
                    chunks.stored.clear();
                }
                if number == chunks.highest && chunks.stored.get(&number).is_some_and(|(_, of)| *of == digest) {
                    return chunk_answer(200, &[], Vec::new());
                }
                if number != chunks.highest + 1 {
                    return mismatch(chunks.highest);
                }
                chunks.kept.insert(number, bytes.clone());
                chunks.stored.insert(number, (bytes, digest));
                chunks.highest = number;
                return chunk_answer(201, &[], Vec::new());
            }
            let mut chunks = chunks.lock().unwrap();
            chunks.stored.retain(|stored, _| *stored >= number);
            if let Some((bytes, digest)) = chunks.stored.get(&number) {
                return chunk_answer(200, &[("content-digest", content_digest(digest))], bytes.clone());
            }
            if number > chunks.highest {
                return chunk_answer(204, &[], Vec::new());
            }
            let next = chunks.stored.keys().find(|stored| **stored > number).copied();
            mismatch(next.unwrap_or(chunks.highest + 1))
        }
    };
    tokio::spawn(telorun_http_transport::serve(listener, Default::default(), handler, std::future::pending()));
    (address, store)
}

/// The path of a chunk's first entry.
fn first_path(chunk: &[u8]) -> Vec<u8> {
    let mut reader = ChunkReader::new();
    let mut input = chunk;
    loop {
        match reader.next_event(&mut input).unwrap() {
            ChunkEvent::Entry(entry) => return entry.path,
            ChunkEvent::NeedInput => panic!("a chunk with no entry"),
            _ => {}
        }
    }
}

/// Every path below a directory, with what it is.
fn tree_of(root: &Path) -> BTreeMap<String, Vec<u8>> {
    let mut found = BTreeMap::new();
    let mut left = vec![root.to_owned()];
    while let Some(directory) = left.pop() {
        for entry in std::fs::read_dir(&directory).unwrap() {
            let path = entry.unwrap().path();
            let name = path.strip_prefix(root).unwrap().display().to_string();
            if path.is_dir() {
                found.insert(name, Vec::new());
                left.push(path);
            } else {
                found.insert(name, std::fs::read(&path).unwrap());
            }
        }
    }
    found
}

const VOLUME: &str = "vol_aaaaaaaaaaaaaaaaaaaaaa";

fn copy_of(role: CopyRole, round: u64, r#final: bool) -> VolumeCopy {
    VolumeCopy { id: "vcp_aaaaaaaaaaaaaaaaaaaaaa".into(), role, round, r#final }
}

/// Drives both, a little at a time, until the receiver says the round is done.
/// Until `round` is verified by the receiver and recorded as sent by the sender: the receiver may verify the last
/// chunk before the sender has written down that it sent it.
async fn until_verified(from: &Running, to: &Running, round: u64) {
    let until = Instant::now() + Duration::from_secs(20);
    let done = |of: &Running| {
        of.machine.volume(VOLUME).and_then(|view| view.copy).is_some_and(|copy| copy.round == round && copy.complete)
    };
    loop {
        if done(to) && done(from) {
            return;
        }
        let views = (from.machine.volume(VOLUME), to.machine.volume(VOLUME));
        assert!(Instant::now() < until, "round {round} never: {views:?}");
        from.tasks.run_until(tokio::time::sleep(Duration::from_millis(10))).await;
        to.tasks.run_until(tokio::time::sleep(Duration::from_millis(10))).await;
    }
}

/// Kills one side of a copy's first round at `point`, starts it again, and holds the trees to be equal.
fn copy_killed_at(point: &str, sender: bool, pools: (u8, u8)) {
    on_thread(|| async {
        let address = chunk_store().await;
        let (mut source, mut destination) = (Bench::new(pools.0), Bench::new(pools.1));
        (source.control_plane, destination.control_plane) = (address.clone(), address);
        let volume = source.state.path().join("volumes").join(VOLUME);
        std::fs::create_dir_all(volume.join("db")).unwrap();
        std::fs::write(volume.join("db/data"), (0..3_000_000u32).map(|at| at as u8).collect::<Vec<_>>()).unwrap();
        std::fs::write(volume.join("notes"), b"kept").unwrap();
        let died: Rc<Cell<bool>> = Rc::default();
        let (noted, at) = (Rc::clone(&died), point.to_owned());
        let dies = Faults::at(move |reached| {
            noted.set(noted.get() || reached == at);
            noted.get()
        });
        let (sending, taking) = match sender {
            true => (dies, Faults::default()),
            false => (Faults::default(), dies),
        };
        let (from, to) = (source.start(sending).await, destination.start(taking).await);
        source.ask(&from, |wanted| wanted.copy = Some(copy_of(CopyRole::Send, 1, false))).await;
        destination.ask(&to, |wanted| wanted.copy = Some(copy_of(CopyRole::Receive, 1, false))).await;
        let until = Instant::now() + Duration::from_secs(20);
        while !died.get() {
            assert!(Instant::now() < until, "{point} is not reached");
            from.tasks.run_until(tokio::time::sleep(Duration::from_millis(5))).await;
            to.tasks.run_until(tokio::time::sleep(Duration::from_millis(5))).await;
        }
        let (from, to) = match sender {
            true => {
                drop(from);
                // What its threads were doing ends as a kill would end it.
                tokio::time::sleep(Duration::from_millis(300)).await;
                (source.start(Faults::default()).await, to)
            }
            false => {
                drop(to);
                tokio::time::sleep(Duration::from_millis(300)).await;
                (from, destination.start(Faults::default()).await)
            }
        };
        until_verified(&from, &to, 1).await;
        let received = destination.state.path().join("volumes").join(VOLUME);
        assert_eq!(tree_of(&received), tree_of(&volume), "{point}");
    });
}

#[test]
fn a_kill_at_any_step_of_a_copy_leaves_the_trees_equal() {
    let sending = ["copy.recorded", "copy.measured", "copy.chunk_stored", "copy.round_sent"];
    let taking = ["copy.recorded", "copy.chunk_read", "copy.chunk_applied", "copy.verified"];
    let points = sending.iter().map(|point| (*point, true)).chain(taking.iter().map(|point| (*point, false)));
    for (at, (point, sender)) in points.enumerate() {
        let at = u8::try_from(at).unwrap() * 2;
        copy_killed_at(point, sender, (130 + at, 131 + at));
    }
}

#[test]
fn a_volume_is_copied_round_by_round_and_what_mounts_it_starts_once_the_final_round_is_verified() {
    on_thread(|| async {
        let address = chunk_store().await;
        let (mut source, mut destination) = (Bench::new(120), Bench::new(121));
        (source.control_plane, destination.control_plane) = (address.clone(), address);
        let (from, to) = (source.start(Faults::default()).await, destination.start(Faults::default()).await);
        // What writes alone runs on the source, and writes into its volume.
        let serving = deployment("1", true);
        source.ask(&from, |wanted| wanted.deployment = Some(serving.clone())).await;
        source.until(&from, "the source", serves(&serving, 1)).await;
        let volume = source.state.path().join("volumes").join(VOLUME);
        std::fs::create_dir_all(volume.join("db")).unwrap();
        std::fs::write(volume.join("db/data"), vec![7u8; 300 * 1024]).unwrap();
        std::fs::write(volume.join("notes"), b"first").unwrap();
        let copy = copy_of;
        let both = |sends: &Running, takes: &Running| {
            let (a, b) = (
                sends.machine.volume(VOLUME).and_then(|view| view.copy),
                takes.machine.volume(VOLUME).and_then(|view| view.copy),
            );
            (a, b)
        };
        // The destination is asked for what mounts the volume with it, which waits for the final round however long
        // that takes.
        let moving = deployment("2", true);
        source.ask(&from, |wanted| wanted.copy = Some(copy(CopyRole::Send, 1, false))).await;
        destination
            .ask(&to, |wanted| {
                (wanted.copy, wanted.deployment) = (Some(copy(CopyRole::Receive, 1, false)), Some(moving.clone()))
            })
            .await;
        until_verified(&from, &to, 1).await;
        let received = destination.state.path().join("volumes").join(VOLUME);
        assert_eq!(tree_of(&received), tree_of(&volume));
        let (sent, taken) = both(&from, &to);
        assert!(sent.unwrap().complete);
        assert_eq!(to.machine.volume(VOLUME).unwrap().used_mib, Some(1));
        let applied = taken.unwrap().applied_chunk.unwrap();
        // A second round carries what changed.
        std::fs::write(volume.join("notes"), b"second").unwrap();
        source.ask(&from, |wanted| wanted.copy = Some(copy(CopyRole::Send, 2, false))).await;
        destination.ask(&to, |wanted| wanted.copy = Some(copy(CopyRole::Receive, 2, false))).await;
        until_verified(&from, &to, 2).await;
        assert_eq!(tree_of(&received), tree_of(&volume));
        assert!(to.machine.volume(VOLUME).unwrap().copy.unwrap().applied_chunk.unwrap() > applied);
        let progressing = |view: &EnvironmentView| {
            view.deployment.as_ref().is_some_and(|of| of.status == DeploymentProgress::Progressing)
        };
        destination.until(&to, "the destination waiting", progressing).await;
        assert!(destination.world.running().is_empty(), "{:?}", destination.world.log.borrow());
        // Its routes lead to its address already, held for its hold.
        assert!(destination.log().contains(&"route 0.30:8080 for 45".to_owned()));
        // The final round is sent once nothing that mounts the volume runs on the source.
        source.ask(&from, |wanted| wanted.copy = Some(copy(CopyRole::Send, 3, true))).await;
        destination.ask(&to, |wanted| wanted.copy = Some(copy(CopyRole::Receive, 3, true))).await;
        for _ in 0..20 {
            from.tasks.run_until(tokio::time::sleep(Duration::from_millis(10))).await;
            to.tasks.run_until(tokio::time::sleep(Duration::from_millis(10))).await;
        }
        assert!(!both(&from, &to).1.unwrap().complete, "the final round waits for the source to stop");
        std::fs::write(volume.join("notes"), b"at the stop").unwrap();
        let absent = AbsentEnvironment {
            environment_id: ENVIRONMENT.into(),
            generation: source.wanted.generation + 1,
            purge: false,
            moved_to_target_id: None,
        };
        let mut stopped = desired(vec![DesiredEnvironment::Absent(absent)]);
        if let Some(DesiredVolume::Present(item)) = stopped.volumes.first_mut() {
            (item.copy, item.generation) = (Some(copy(CopyRole::Send, 3, true)), source.wanted.generation + 1);
        }
        let changed = from.holdings.take(&stopped).await.unwrap();
        from.tasks.run_until(async { from.machine.apply(&changed) }).await;
        until_verified(&from, &to, 3).await;
        assert_eq!(tree_of(&received), tree_of(&volume));
        destination.until(&to, "the destination", serves(&moving, 1)).await;
        // Copied back: the destination stops, and sends what it wrote since against the round both hold.
        std::fs::write(received.join("written-there"), b"after the start").unwrap();
        let stopped = AbsentEnvironment {
            environment_id: ENVIRONMENT.into(),
            generation: destination.wanted.generation + 1,
            purge: false,
            moved_to_target_id: None,
        };
        let mut back = desired(vec![DesiredEnvironment::Absent(stopped)]);
        if let Some(DesiredVolume::Present(item)) = back.volumes.first_mut() {
            (item.copy, item.generation) = (Some(copy(CopyRole::Send, 4, true)), destination.wanted.generation + 1);
        }
        let changed = to.holdings.take(&back).await.unwrap();
        to.tasks.run_until(async { to.machine.apply(&changed) }).await;
        if let Some(DesiredVolume::Present(item)) = back.volumes.first_mut() {
            (item.copy, item.generation) = (Some(copy(CopyRole::Receive, 4, true)), source.wanted.generation + 2);
        }
        let changed = from.holdings.take(&back).await.unwrap();
        from.tasks.run_until(async { from.machine.apply(&changed) }).await;
        until_verified(&to, &from, 4).await;
        assert_eq!(tree_of(&volume), tree_of(&received));
        assert_eq!(std::fs::read(volume.join("written-there")).unwrap(), b"after the start");
    });
}

#[test]
fn a_round_whose_chunks_a_restore_forgot_mid_attempt_is_sent_again_from_its_first_chunk() {
    on_thread(|| async {
        // After the attempt's second chunk, the control plane is restored: it holds none, and its numbers are far
        // ahead.
        let (address, store) =
            chunk_store_of(Chunks { restored_after: Some((2, 1_000_002)), ..Chunks::default() }).await;
        let (mut source, mut destination) = (Bench::new(150), Bench::new(151));
        let limits = CopyLimits { chunk_data_bytes: 64 * 1024, ..CopyLimits::default() };
        (source.copy_limits, destination.copy_limits) = (limits, limits);
        (source.control_plane, destination.control_plane) = (address.clone(), address);
        let volume = source.state.path().join("volumes").join(VOLUME);
        std::fs::create_dir_all(&volume).unwrap();
        for at in 0..5u8 {
            let bytes: Vec<u8> = (0..100_000u32).map(|of| (of.wrapping_mul(2_654_435_761) >> 13) as u8 ^ at).collect();
            std::fs::write(volume.join(format!("f{at}")), bytes).unwrap();
        }
        let (from, to) = (source.start(Faults::default()).await, destination.start(Faults::default()).await);
        source.ask(&from, |wanted| wanted.copy = Some(copy_of(CopyRole::Send, 1, false))).await;
        destination.ask(&to, |wanted| wanted.copy = Some(copy_of(CopyRole::Receive, 1, false))).await;
        until_verified(&from, &to, 1).await;
        let received = destination.state.path().join("volumes").join(VOLUME);
        assert_eq!(tree_of(&received), tree_of(&volume));
        let chunks = store.lock().unwrap();
        assert_eq!(chunks.puts[..4], [1, 2, 3, 1_000_003], "the attempt ends at the 412, and begins again above it");
        assert_eq!(first_path(&chunks.kept[&1]), b"f0");
        assert_eq!(first_path(&chunks.kept[&1_000_003]), b"f0", "the round's first chunk");
        assert!(chunks.kept.keys().any(|number| *number > 1_000_004), "the round is several chunks");
    });
}

/// What mounts the volume beside others: its instances are led to once they are ready.
fn mounting(id: &str) -> Deployment {
    let mut deployment = deployment(id, false);
    deployment.mounts =
        vec![VolumeMount { volume_id: VOLUME.into(), at: "needs/data".into(), access: VolumeAccess::Shared }];
    deployment
}

impl Bench {
    /// Whether the edge would be told that the environment's requests are held now.
    async fn holding(&self, running: &Running) -> bool {
        let holders = self.world.holders.borrow().clone().unwrap();
        let holding = running.tasks.run_until(async { holders.holding().await }).await;
        holding.iter().any(|holder| holder.environment_id == ENVIRONMENT)
    }
}

#[test]
fn a_receiver_holds_requests_until_its_address_has_led_to_its_first_instance_for_the_edge_s_window() {
    on_thread(|| async {
        let address = chunk_store().await;
        let (mut source, mut destination) = (Bench::new(152), Bench::new(153));
        (source.control_plane, destination.control_plane) = (address.clone(), address);
        let volume = source.state.path().join("volumes").join(VOLUME);
        std::fs::create_dir_all(&volume).unwrap();
        std::fs::write(volume.join("notes"), b"kept").unwrap();
        // Its first instance becomes healthy, and its agent dies before its address leads there.
        let ready: Rc<Cell<bool>> = Rc::default();
        let noted = Rc::clone(&ready);
        let dies = Faults::at(move |point| {
            noted.set(noted.get() || point == "instance.healthy");
            noted.get()
        });
        let (from, to) = (source.start(Faults::default()).await, destination.start(dies).await);
        let moving = mounting("2");
        source.ask(&from, |wanted| wanted.copy = Some(copy_of(CopyRole::Send, 1, true))).await;
        destination
            .ask(&to, |wanted| {
                (wanted.copy, wanted.deployment) = (Some(copy_of(CopyRole::Receive, 1, true)), Some(moving.clone()))
            })
            .await;
        let progressing = |view: &EnvironmentView| {
            view.deployment.as_ref().is_some_and(|of| of.status == DeploymentProgress::Progressing)
        };
        destination.until(&to, "the destination waiting", progressing).await;
        assert!(destination.holding(&to).await, "held from when its final round was named to it");
        let until = Instant::now() + Duration::from_secs(20);
        while !ready.get() {
            assert!(Instant::now() < until, "its instance is never healthy: {:?}", destination.world.log.borrow());
            from.tasks.run_until(tokio::time::sleep(Duration::from_millis(10))).await;
            to.tasks.run_until(tokio::time::sleep(Duration::from_millis(10))).await;
        }
        assert!(destination.led().is_empty(), "nothing leads to it yet");
        to.tasks.run_until(tokio::time::sleep(RETRY_WINDOW * 2)).await;
        assert!(destination.holding(&to).await, "ready, and not led to: held still");
        drop(to);
        tokio::time::sleep(Duration::from_millis(300)).await;
        // Started again, it leads there, and holds for the edge's window from when it found that in force.
        let to = destination.start(Faults::default()).await;
        let until = Instant::now() + Duration::from_secs(20);
        while destination.led().is_empty() || destination.led() != destination.addresses() {
            assert!(Instant::now() < until, "it never leads to its instance: {:?}", destination.world.log.borrow());
            to.tasks.run_until(tokio::time::sleep(Duration::from_millis(5))).await;
        }
        let led_at = Instant::now();
        assert!(destination.holding(&to).await, "held for the window after its address led there");
        to.tasks.run_until(tokio::time::sleep(RETRY_WINDOW + Duration::from_millis(200))).await;
        assert!(led_at.elapsed() > RETRY_WINDOW);
        assert!(!destination.holding(&to).await, "let go once the window passed");
        drop(from);
    });
}

// ---- a source built

#[cfg(unix)]
mod building {
    use std::sync::{Arc, Mutex};

    use telorun_application_archive::{
        pack_archive, to_hex, ArchiveApplication, ArchiveFile, ArchiveIndex, ArchiveInput, ArchiveModule,
        ArchiveModuleKind, Gzip, PackOptions, Sha2Sha256,
    };
    use telorun_http_transport::http::{Method, StatusCode};
    use telorun_http_transport::{serve, Body, IncomingBody, Listener, Peer, Request, Response, ServerOptions};

    use super::*;

    const ENTRY: &str = "src/apps/shop/telo.yaml";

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

    /// `(path, fencing token, archive digest, bytes)` of each build stored.
    type Stored = Arc<Mutex<Vec<(String, Option<String>, String, usize)>>>;

    /// A control plane that serves one archive and stores builds.
    async fn control_plane(archive: Vec<u8>, stored: Stored) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        let handler = move |request: Request<IncomingBody>, _: Peer| {
            let (archive, stored) = (archive.clone(), Arc::clone(&stored));
            async move {
                let (head, body) = request.into_parts();
                let header = |name: &str| head.headers.get(name).and_then(|value| value.to_str().ok()).map(str::to_owned);
                let answer = |status: u16, body: Vec<u8>| {
                    let mut response = Response::new(Body::from(body));
                    *response.status_mut() = StatusCode::from_u16(status).unwrap();
                    response
                };
                let path = head.uri.path().to_owned();
                if head.method == Method::GET && path.starts_with("/agent/v1/archives/") {
                    return answer(200, archive);
                }
                if head.method == Method::PUT && path.starts_with("/agent/v1/builds/") {
                    let bytes = body.read_to_end(u64::MAX).await.unwrap();
                    let digest = header("telo-archive-digest").unwrap_or_default();
                    let key = path.rsplit('/').next().unwrap_or_default().replace("%3A", ":");
                    let said = serde_json::json!({ "key": key, "digest": digest, "stored": true });
                    stored.lock().unwrap().push((path, header("telo-fencing-token"), digest, bytes.len()));
                    return answer(201, said.to_string().into_bytes());
                }
                answer(404, Vec::new())
            }
        };
        tokio::spawn(serve(Listener::Tcp(listener), ServerOptions::default(), handler, std::future::pending()));
        address
    }

    fn item(source_digest: &str) -> PresentPreparation {
        let digest = format!("sha256:{}", "a".repeat(64));
        PresentPreparation {
            id: format!("prp_{}", "1".repeat(22)),
            generation: 1,
            key: digest.clone(),
            fencing_token: 7,
            version: PreparedVersion::Source(SourceVersion { digest: source_digest.to_owned() }),
            runtime: Runtime {
                telo: "0.150.0".into(),
                kernel: "node".into(),
                artifacts: vec![RuntimeArtifact::Image(ImageArtifact { reference: "a/b:c".into(), digest })],
            },
            platform: ClosurePlatform { os: "linux".into(), arch: "amd64".into(), libc: Some("gnu".into()), abi: "node-24".into() },
            contract: 2,
            entry: ENTRY.into(),
        }
    }

    fn ended(code: i64, document: &str) -> PreparationEnd {
        PreparationEnd {
            code,
            out_of_memory: false,
            document: document.as_bytes().to_vec(),
            document_cut: false,
            progress: String::new(),
        }
    }

    /// A machine whose release is `telo`, a stand-in run in the preparation's place.
    async fn machine_with(
        telo: impl Fn(&PreparationSpec) -> PreparationEnd + 'static,
        control_plane: String,
    ) -> (Bench, Running) {
        let mut bench = Bench::new(33);
        bench.control_plane = control_plane;
        *bench.world.prepares.borrow_mut() = Some(Rc::new(telo));
        let running = bench.start(Faults::default()).await;
        (bench, running)
    }

    fn source() -> (String, Vec<u8>) {
        source_archive(&[(ENTRY, "kind: Telo.Application\n"), ("src/package.json", "{}\n")])
    }

    #[test]
    fn a_source_is_built_where_it_reaches_the_mirror_alone_and_its_archive_is_stored_under_the_fencing_token() {
        on_thread(|| async {
            let (source_digest, source_bytes) = source();
            let (built_digest, built_bytes) = built();
            let stored: Stored = Arc::default();
            let control_plane = control_plane(source_bytes, Arc::clone(&stored)).await;
            let seen = Arc::new(Mutex::new(None));
            let telo = {
                let (seen, digest, bytes) = (Arc::clone(&seen), built_digest.clone(), built_bytes.clone());
                move |spec: &PreparationSpec| {
                    let unpacked = spec.tree.join("source").join(ENTRY).exists();
                    *seen.lock().unwrap() = Some((spec.arguments.clone(), spec.environment.clone(), unpacked));
                    std::fs::create_dir(spec.tree.join("out")).unwrap();
                    std::fs::write(spec.tree.join("out/shop.tar.gz"), &bytes).unwrap();
                    let archive = serde_json::json!({ "file": "/telo/out/shop.tar.gz", "digest": digest });
                    ended(0, &serde_json::json!({ "contract": 2, "ok": true, "archive": archive }).to_string())
                }
            };
            let (_bench, running) = machine_with(telo, control_plane).await;
            let prepared = running.tasks.run_until(running.machine.prepare(&item(&source_digest))).await;
            let prepared = prepared.unwrap_or_else(|failure| panic!("{:?}", failure.outcome));
            assert_eq!((prepared.closure.digest.as_str(), prepared.contract.is_none()), (built_digest.as_str(), true));
            let (arguments, environment, unpacked) = seen.lock().unwrap().clone().unwrap();
            assert_eq!(
                arguments,
                [
                    "deploy", "build", "/telo/source/src/apps/shop/telo.yaml", "--contract", "2", "--root", "/telo/source/src",
                    "--output", "/telo/out"
                ]
            );
            assert!(unpacked);
            assert!(environment.contains(&("TELO_SOURCE_MIRROR".to_owned(), "http://mirror:5000/sources".to_owned())));
            let stored = stored.lock().unwrap().clone();
            assert_eq!(stored.len(), 1);
            assert_eq!(
                (&stored[0].1, &stored[0].2, stored[0].3),
                (&Some("7".to_owned()), &built_digest, built_bytes.len())
            );
            assert!(stored[0].0.starts_with("/agent/v1/builds/"));
        });
    }

    #[test]
    fn a_build_that_says_it_is_not_ok_fails_the_preparation_with_its_diagnostics() {
        on_thread(|| async {
            let (source_digest, source_bytes) = source();
            let stored: Stored = Arc::default();
            let control_plane = control_plane(source_bytes, Arc::clone(&stored)).await;
            let document = r#"{"contract":2,"ok":false,"archive":null,"diagnostics":[{"severity":"error","code":"SCHEMA_VIOLATION","message":"bad field"}],"refusals":[{"code":"ERR_DEPLOY_IMPORT_UNPINNED","message":"unpinned"}]}"#;
            let (_bench, running) = machine_with(move |_| ended(1, document), control_plane).await;
            let failed = running.tasks.run_until(running.machine.prepare(&item(&source_digest))).await.err().unwrap();
            assert_eq!(failed.outcome.code.as_str(), "preparation_failed");
            assert_eq!(failed.diagnostics.len(), 1);
            assert_eq!((failed.diagnostics[0].message.as_str(), failed.refusals[0].code.as_str()), ("bad field", "ERR_DEPLOY_IMPORT_UNPINNED"));
            assert!(!failed.again);
            assert!(stored.lock().unwrap().is_empty());
        });
    }

    #[test]
    fn a_build_that_names_an_archive_it_did_not_write_or_a_link_is_refused_and_nothing_is_stored() {
        on_thread(|| async {
            let (source_digest, source_bytes) = source();
            let (built_digest, built_bytes) = built();
            let stored: Stored = Arc::default();
            let control_plane = control_plane(source_bytes, Arc::clone(&stored)).await;
            let secret = tempfile::tempdir().unwrap();
            std::fs::write(secret.path().join("secret.tar.gz"), &built_bytes).unwrap();
            let target = secret.path().join("secret.tar.gz");
            let digest = built_digest.clone();
            let telo = move |spec: &PreparationSpec| {
                std::fs::create_dir(spec.tree.join("out")).unwrap();
                std::os::unix::fs::symlink(&target, spec.tree.join("out/shop.tar.gz")).unwrap();
                let archive = serde_json::json!({ "file": "/telo/out/shop.tar.gz", "digest": digest });
                ended(0, &serde_json::json!({ "contract": 2, "ok": true, "archive": archive }).to_string())
            };
            let (_bench, running) = machine_with(telo, control_plane).await;
            let refused = running.tasks.run_until(running.machine.prepare(&item(&source_digest))).await.err().unwrap();
            assert!(!refused.again);
            assert!(refused.outcome.detail.clone().unwrap_or_default().contains("cannot be read"), "{:?}", refused.outcome);
            assert!(stored.lock().unwrap().is_empty());
        });
    }

    #[test]
    fn an_archive_of_another_digest_than_the_document_says_is_refused() {
        on_thread(|| async {
            let (source_digest, source_bytes) = source();
            let (_, built_bytes) = built();
            let stored: Stored = Arc::default();
            let control_plane = control_plane(source_bytes, Arc::clone(&stored)).await;
            let wrong = format!("sha256:{}", "e".repeat(64));
            let telo = move |spec: &PreparationSpec| {
                std::fs::create_dir(spec.tree.join("out")).unwrap();
                std::fs::write(spec.tree.join("out/shop.tar.gz"), &built_bytes).unwrap();
                let archive = serde_json::json!({ "file": "/telo/out/shop.tar.gz", "digest": wrong });
                ended(0, &serde_json::json!({ "contract": 2, "ok": true, "archive": archive }).to_string())
            };
            let (_bench, running) = machine_with(telo, control_plane).await;
            let refused = running.tasks.run_until(running.machine.prepare(&item(&source_digest))).await.err().unwrap();
            assert!(!refused.again);
            assert!(stored.lock().unwrap().is_empty());
        });
    }
}
