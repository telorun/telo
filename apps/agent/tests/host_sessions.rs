//! A session on This computer end to end, as `telo-studio-server` runs it: the host driver opened with a session
//! router, a session item taken through `Holdings`, its front the real `telo-agent supervisor front`, its app a
//! run of the stand-in telo release on the loopback port the driver gives it, and its port host answered through
//! the router the driver runs. Then the program quits and starts again: the front is made again and the app
//! runs again on the port the record kept. This executable is run again as the router (`router`) and as the telo
//! release (`telo`), so no harness writes on the router's control stream. Unix's: the router's control is.

#[cfg(unix)]
fn main() {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    match arguments.first().map(String::as_str) {
        Some("router") => std::process::exit(test::router(&arguments[1..])),
        Some("telo") => test::as_telo(),
        _ => {
            test::a_session_s_port_host_answers_through_the_router_and_comes_back_on_its_port_after_a_quit();
            println!("host_sessions: ok");
        }
    }
}

#[cfg(not(unix))]
fn main() {}

#[cfg(unix)]
mod test {
    use std::cell::RefCell;
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::{SocketAddr, TcpListener, TcpStream};
    use std::path::{Path, PathBuf};
    use std::rc::Rc;
    use std::sync::Arc;
    use std::time::{Duration, Instant};

    use serde_json::json;
    use telo_agent::config::Config;
    use telo_agent::control_plane::ControlPlane;
    use telo_agent::driver::{Context, Driver, Replaced, Session, Surroundings};
    use telo_agent::drivers::{open_host, HostProgram, HostRuntime, HostSeams};
    use telo_agent::holdings::Holdings;
    use telo_agent::machine::edge::{Edge, EdgeError, EdgeFacts, RouteStatus, RouteTable, RouterListener};
    use telo_agent::platform::containment::{Keeper, Owner, Settings};
    use telo_agent::Work;
    use telo_agent_protocol::*;
    use telo_sessions::front::test_support::TestIssuer;
    use telorun_http_transport::{EgressPolicy, HttpClient};
    use tokio::sync::Notify;
    use tokio::task::LocalSet;

    const TARGET: &str = "tgt_aaaaaaaaaaaaaaaaaaaaaa";
    const SESSION: &str = "k3x9q2";
    const TELO: &str = "0.150.0";
    const WITHIN: Duration = Duration::from_secs(60);

    pub fn router(given: &[String]) -> i32 {
        let value = |flag: &str| given.iter().position(|of| of == flag).map(|at| given[at + 1].clone());
        let options = telo_router::Options {
            listen: telo_router::Listen::parse(&value("--listen").unwrap()).unwrap(),
            control: telo_router::Control::Stdio,
            handover: None,
            take_over: None,
            grace: Duration::from_secs(value("--grace").unwrap().parse().unwrap()),
            threads: 2,
            faults: telo_router::Faults::default(),
        };
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        let ended = runtime.block_on(telo_router::run(options, async {
            let mut terminate = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()).unwrap();
            terminate.recv().await;
        }));
        runtime.shutdown_background();
        i32::from(ended.is_err())
    }

    /// The stand-in telo release a session's app runs: it says the port it was given in its workspace, and answers
    /// every request there with `session app`.
    pub fn as_telo() {
        let port: u16 = std::env::var("PORT").unwrap().parse().unwrap();
        std::fs::write("port", port.to_string()).unwrap();
        for stream in TcpListener::bind(("127.0.0.1", port)).unwrap().incoming().flatten() {
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut line = String::new();
            while reader.read_line(&mut line).is_ok_and(|read| read > 2) {
                line.clear();
            }
            let mut stream = stream;
            let _ = stream.write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 11\r\nconnection: close\r\n\r\nsession app");
        }
    }

    /// The table handed over last.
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

    /// One life of `telo-studio-server`'s agent on `state`.
    struct Life {
        driver: Rc<dyn Driver>,
        holdings: Rc<Holdings>,
        keys: SealingKeyPair,
        tables: Rc<Tables>,
    }

    async fn open(state: &Path, keys: &SealingKeyPair) -> Life {
        let tables = Rc::new(Tables::default());
        let replaced = Replaced {
            edge: Some(Rc::new(RecordingEdge(Rc::clone(&tables))) as Rc<dyn Edge>),
            supervisor: Some(PathBuf::from(env!("CARGO_BIN_EXE_telo-agent"))),
            graphical: Some(Err("none".to_owned())),
            ..Replaced::default()
        };
        let edge_port = TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        let config = format!("proxy: {{ behind: {{ listen: 127.0.0.1:{edge_port} }} }}");
        let surroundings = Surroundings {
            state: state.to_owned(),
            machine: "test".to_owned(),
            config: Rc::new(Config::load(Some(&config)).unwrap()),
            replaced,
        };
        let me = std::env::current_exe().unwrap();
        let seams = HostSeams {
            telo: HostRuntime { program: me.clone(), arguments: vec!["telo".to_owned()], version: TELO.to_owned(), libc: None },
            caddy: PathBuf::from("caddy-is-not-run"),
            router: Some(HostProgram { program: me, arguments: vec!["router".to_owned()] }),
            owner: owner(),
        };
        let opened = open_host(surroundings, seams).await.unwrap();
        let holdings = Rc::new(Holdings::load(opened.ledger).await.unwrap());
        let http = HttpClient::tcp(None, EgressPolicy::open());
        let session = Session {
            control_plane: ControlPlane::new("http://localhost:9", "agt_a", "secret", http),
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
        let keys = SealingKeyPair::from_private_key(&keys.private_key().unwrap()).unwrap();
        Life { driver: opened.driver, holdings, keys, tables }
    }

    impl Life {
        /// Takes an answer holding the session, its app asked to run, as the agent does.
        async fn take(&self, issuer: &TestIssuer) {
            let sealed_for = SessionSealedFor::run(TARGET, SESSION, "run_1");
            let inputs = Inputs { values: Default::default() };
            let sealed = seal_session_inputs(&self.keys.sealing_key(), &sealed_for, &inputs).unwrap();
            let item = json!({
                "state": "present", "sessionId": SESSION, "generation": 1, "owner": "acc_0000000001",
                "origin": format!("http://{SESSION}.localhost"), "host": format!("{SESSION}.localhost"),
                "createdAt": now(), "suspended": false,
                "authority": { "issuer": issuer.issuer, "keys": issuer.jwks(), "origins": ["http://127.0.0.1:7600"] },
                "reloadsPerMinute": 120,
                "apps": [{
                    "name": "shop", "entry": "telo.yaml",
                    "ports": [{ "port": 8080, "protocol": "http", "transport": "tcp", "exposure": "network", "env": "PORT",
                                "host": format!("8080-{SESSION}.localhost") }],
                    "run": { "runId": "run_1", "state": "running", "io": "streams", "cols": null, "rows": null, "env": sealed, "graceMs": 2000 },
                    "reloads": 0,
                    "runtime": { "telo": TELO, "kernel": "node", "artifacts": [{ "type": "binary",
                        "file": "telo-0.150.0-linux-amd64-gnu.tar.gz", "os": "linux", "arch": "amd64", "libc": "gnu",
                        "sha256": "d".repeat(64) }] },
                }],
                "agent": null,
            });
            let desired: Desired = serde_json::from_value(json!({
                "protocol": "telo-deploy-agent", "generation": 1, "cursor": "1", "more": false, "listing": null,
                "removed": [], "features": ["sessions"], "controlPlaneCa": null,
                "controlPlaneSealingKey": { "kty": "OKP", "crv": "X25519", "x": "A".repeat(43) },
                "release": null, "settings": { "generation": 1, "values": {}, "grants": [] }, "teardown": null,
                "deployments": [], "volumes": [], "preparations": [], "logTails": [], "checks": [], "forwards": [],
                "sessionBaseDomain": "localhost", "sessions": [item],
            }))
            .unwrap();
            let changed = self.holdings.take(&desired).await.unwrap();
            self.driver.apply(&changed);
        }

        /// The loopback ports the session's front listens on, as its record keeps them.
        async fn front_ports(&self) -> Vec<u16> {
            let recorded = telo_agent::sessions::recorded_ports(self.holdings.ledger()).await.unwrap();
            let [(_, front, _)] = &recorded[..] else { panic!("{recorded:?}") };
            assert_eq!(front.len(), 2, "{recorded:?}");
            front.clone()
        }

        /// Where the edge's wildcard route of session hosts leads: the router's loopback listener.
        async fn router(&self) -> SocketAddr {
            let began = Instant::now();
            loop {
                if let Some(RouterListener::Loopback(at)) = self.tables.0.borrow().sessions.as_ref().map(|route| route.upstream.clone()) {
                    return at;
                }
                assert!(began.elapsed() < WITHIN, "no session route in {:?}", self.tables.0.borrow());
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        }
    }

    fn now() -> String {
        time::OffsetDateTime::now_utc().format(&time::format_description::well_known::Rfc3339).unwrap()
    }

    fn asked(address: SocketAddr, host: &str) -> Option<String> {
        let mut stream = TcpStream::connect_timeout(&address, Duration::from_secs(2)).ok()?;
        stream.set_read_timeout(Some(Duration::from_secs(5))).ok()?;
        write!(stream, "GET / HTTP/1.1\r\nhost: {host}\r\nconnection: close\r\n\r\n").ok()?;
        let mut answer = String::new();
        stream.read_to_string(&mut answer).ok()?;
        answer.split("\r\n\r\n").nth(1).map(str::to_owned)
    }

    async fn until_answered(router: SocketAddr, host: &str, why: impl Fn() -> String) {
        let began = Instant::now();
        loop {
            let host = host.to_owned();
            let answer = tokio::task::spawn_blocking(move || asked(router, &host)).await.unwrap();
            if answer.as_deref() == Some("session app") {
                return;
            }
            assert!(began.elapsed() < WITHIN, "the port host answers {answer:?}: {}", why());
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    }

    fn life<T>(work: impl std::future::Future<Output = T>) -> T {
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        runtime.block_on(LocalSet::new().run_until(work))
    }

    pub fn a_session_s_port_host_answers_through_the_router_and_comes_back_on_its_port_after_a_quit() {
        let state = tempfile::tempdir().unwrap();
        let keys = SealingKeyPair::generate().unwrap();
        let issuer = TestIssuer::new("http://127.0.0.1:7600");
        let host = format!("8080-{SESSION}.localhost");
        let port_file = state.path().join("sessions").join(SESSION).join("storage").join("workspace").join("port");
        let read_port = || std::fs::read_to_string(&port_file).ok().and_then(|port| port.trim().parse::<u16>().ok());
        let first = life(async {
            let life = open(state.path(), &keys).await;
            assert_eq!(life.driver.facts().capabilities["sessions"].status, CapabilityStatus::Available);
            life.take(&issuer).await;
            let router = life.router().await;
            until_answered(router, &host, || format!("{:?}", life.driver.session(SESSION))).await;
            let port = read_port().unwrap();
            assert_ne!(port, 8080, "a session app's declared port is supplied through its variable");
            let front = life.front_ports().await;
            life.driver.quit(None).await;
            // Its front and its run ended with the quit.
            assert!(TcpListener::bind(("127.0.0.1", port)).is_ok(), "the app outlived the quit");
            (port, front)
        });
        std::fs::remove_file(&port_file).unwrap();
        life(async {
            let life = open(state.path(), &keys).await;
            let router = life.router().await;
            until_answered(router, &host, || format!("{:?}", life.driver.session(SESSION))).await;
            // The record kept its port, rebuilt into the allocator at the start, and its front's listeners.
            assert_eq!(read_port(), Some(first.0));
            assert_eq!(life.front_ports().await, first.1, "the front made again listens where it did");
            life.driver.quit(None).await;
        });
    }
}
