//! The session router as the agent drives it (`machine/router`): real `telo-router`s — this test executable run
//! again as one, the router's own library — under a host of the test's that starts each again when it ends but by
//! exit 0, as `Restart=always` with `RestartPreventExitStatus=0` and `unless-stopped` do. Requests reach upstreams
//! of the test's through the listener the edge's wildcard route names.

#![cfg(unix)]

use std::borrow::Cow;
use std::cell::RefCell;
use std::collections::BTreeMap;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::time::{Duration, Instant};

use telo_agent::driver::Faults;
use telo_agent::machine::instances::Done;
use telo_agent::machine::router::{connect_tcp, control, RouterHost, RouterProgram, RouterSpec, SeenRouter, SessionRouting};
use telo_agent::sessions::routes::{SessionRoute, SessionRouter, WithShares};
use telo_agent_protocol::{PresentShare, SessionRouteState};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream, UnixStream};
use tokio::process::{Child, Command};
use tokio::task::{spawn_local, LocalSet};
use tokio::time::sleep;

const WITHIN: Duration = Duration::from_secs(30);
const ARGUMENTS: &str = "TELO_TEST_ROUTER_ARGUMENTS";
const TOKEN: &str = "TELO_ROUTER_CONTROL_TOKEN";

/// What this executable is when it is run again as a router: the router, with the arguments it was given.
#[test]
fn as_a_router() {
    let Ok(given) = std::env::var(ARGUMENTS) else { return };
    let given: Vec<String> = serde_json::from_str(&given).unwrap();
    let value = |flag: &str| given.iter().position(|of| of == flag).map(|at| given[at + 1].clone());
    let options = telo_router::Options {
        listen: telo_router::Listen::parse(&value("--listen").unwrap()).unwrap(),
        control: {
            let control = value("--control").unwrap();
            match control.parse::<SocketAddr>() {
                Ok(address) => telo_router::Control::Tcp { address, token: telo_router::Token::new(&std::env::var(TOKEN).unwrap()).unwrap() },
                Err(_) => telo_router::Control::Socket(control.into()),
            }
        },
        handover: value("--handover").map(PathBuf::from),
        take_over: value("--take-over").map(PathBuf::from),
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
    std::process::exit(match ended {
        Ok(_) => 0,
        Err(error) => {
            eprintln!("telo-router: {error}");
            1
        }
    });
}

/// One router the host runs: its build, how it was started, and whether it is to run.
struct Running {
    sha256: String,
    arguments: Vec<String>,
    child: Option<Child>,
    wanted: bool,
}

/// What runs routers here: children of the test, each started again when it ends but by exit 0.
#[derive(Default)]
struct Children {
    running: RefCell<BTreeMap<String, Running>>,
    starts: RefCell<usize>,
    /// Starts that run something that never answers, as a router stuck in its start would.
    stuck: RefCell<usize>,
}

fn spawned(arguments: &[String]) -> Child {
    Command::new(std::env::current_exe().unwrap())
        .args(["as_a_router", "--exact", "--nocapture", "--test-threads=1"])
        .env(ARGUMENTS, serde_json::to_string(arguments).unwrap())
        .stdout(std::process::Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .unwrap()
}

impl Children {
    /// Ends a router as a kill would; its supervisor starts it again.
    fn kill(&self, sha256: &str) {
        let mut running = self.running.borrow_mut();
        let router = running.values_mut().find(|router| router.sha256 == sha256).unwrap();
        router.child.as_mut().unwrap().start_kill().unwrap();
    }

    /// Looks after each child: one that ended but by exit 0 is started again.
    async fn supervise(self: Rc<Self>) {
        loop {
            sleep(Duration::from_millis(100)).await;
            let mut running = self.running.borrow_mut();
            for router in running.values_mut().filter(|router| router.wanted) {
                let Some(child) = router.child.as_mut() else { continue };
                match child.try_wait().unwrap() {
                    None => {}
                    Some(status) if status.success() => router.wanted = false,
                    Some(_) => {
                        router.child = Some(spawned(&router.arguments));
                        *self.starts.borrow_mut() += 1;
                    }
                }
            }
        }
    }

    fn signal(&self, id: &str, signal: rustix::process::Signal) {
        let running = self.running.borrow();
        let pid = running.get(id).and_then(|router| router.child.as_ref()?.id());
        if let Some(pid) = pid.and_then(|pid| rustix::process::Pid::from_raw(pid as i32)) {
            let _ = rustix::process::kill_process(pid, signal);
        }
    }
}

impl RouterHost for Children {
    fn seen(&self) -> Done<'_, Vec<SeenRouter>> {
        Box::pin(async {
            let mut running = self.running.borrow_mut();
            Ok(running
                .iter_mut()
                .map(|(id, router)| SeenRouter {
                    id: id.clone(),
                    sha256: router.sha256.clone(),
                    running: router.wanted,
                    named: true,
                })
                .collect())
        })
    }

    fn start<'a>(&'a self, _: &'a RouterProgram, spec: &'a RouterSpec, _: bool) -> Done<'a, ()> {
        Box::pin(async move {
            let id = format!("router-{}", spec.sha256);
            let stuck = {
                let mut stuck = self.stuck.borrow_mut();
                let was = *stuck > 0;
                *stuck = stuck.saturating_sub(1);
                was
            };
            let child = Some(match stuck {
                true => Command::new("sleep").arg("600").kill_on_drop(true).spawn().unwrap(),
                false => spawned(&spec.arguments),
            });
            let router = Running { sha256: spec.sha256.clone(), arguments: spec.arguments.clone(), child, wanted: true };
            self.running.borrow_mut().insert(id, router);
            *self.starts.borrow_mut() += 1;
            Ok(())
        })
    }

    fn said<'a>(&'a self, _: &'a str) -> Done<'a, String> {
        Box::pin(std::future::ready(Ok(String::new())))
    }

    fn retire<'a>(&'a self, id: &'a str) -> Done<'a, ()> {
        Box::pin(async move {
            self.signal(id, rustix::process::Signal::TERM);
            let child = self.running.borrow_mut().get_mut(id).and_then(|router| {
                router.wanted = false;
                router.child.take()
            });
            if let Some(mut child) = child {
                child.wait().await.unwrap();
            }
            self.running.borrow_mut().remove(id);
            Ok(())
        })
    }

    fn remove<'a>(&'a self, id: &'a str) -> Done<'a, ()> {
        Box::pin(async move {
            self.running.borrow_mut().remove(id);
            Ok(())
        })
    }

    fn name<'a>(&'a self, _: &'a str) -> Done<'a, ()> {
        Box::pin(std::future::ready(Ok(())))
    }

    fn remove_everything(&self) -> Done<'_, ()> {
        Box::pin(async {
            self.running.borrow_mut().clear();
            Ok(())
        })
    }
}

/// An upstream answering its name to every request.
async fn upstream(name: &'static str) -> SocketAddr {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    spawn_local(async move {
        loop {
            let Ok((mut stream, _)) = listener.accept().await else { continue };
            spawn_local(async move {
                let mut head = Vec::new();
                let mut byte = [0; 1];
                while !head.ends_with(b"\r\n\r\n") {
                    if stream.read(&mut byte).await.unwrap_or(0) == 0 {
                        return;
                    }
                    head.push(byte[0]);
                }
                let answer = format!("HTTP/1.1 200 OK\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{name}", name.len());
                let _ = stream.write_all(answer.as_bytes()).await;
            });
        }
    });
    address
}

/// One request through the router's listener, on a connection of its own: the answer's body, or why there is none.
async fn fetch(edge: &Path, host: &str) -> Result<String, String> {
    let mut stream = UnixStream::connect(edge).await.map_err(|error| format!("refused: {error}"))?;
    let request = format!("GET / HTTP/1.1\r\nhost: {host}\r\nconnection: close\r\n\r\n");
    stream.write_all(request.as_bytes()).await.map_err(|error| format!("cut: {error}"))?;
    let mut answer = String::new();
    stream.read_to_string(&mut answer).await.map_err(|error| format!("cut: {error}"))?;
    match answer.split_once("\r\n\r\n") {
        Some((head, body)) if head.starts_with("HTTP/1.1 200") => Ok(body.to_owned()),
        _ => Err(format!("answered {answer:?}")),
    }
}

async fn until(what: &str, mut done: impl FnMut() -> bool) {
    let deadline = Instant::now() + WITHIN;
    while !done() {
        assert!(Instant::now() < deadline, "{what} did not come about");
        sleep(Duration::from_millis(20)).await;
    }
}

async fn until_answered(edge: &Path, host: &str, body: &str) {
    let deadline = Instant::now() + WITHIN;
    loop {
        match fetch(edge, host).await {
            Ok(answer) if answer == body => return,
            other => assert!(Instant::now() < deadline, "{host} is not answered {body}: {other:?}"),
        }
        sleep(Duration::from_millis(20)).await;
    }
}

fn route(session: &str, host: String, upstream: SocketAddr, port: Option<u16>) -> SessionRoute {
    SessionRoute { host, upstream, session_id: session.to_owned(), port }
}

/// `count` sessions, each its origin and three ports, all to `upstream`.
fn sessions(range: std::ops::Range<usize>, upstream: SocketAddr) -> Vec<SessionRoute> {
    let mut table = Vec::new();
    for at in range {
        let session = format!("s{at:03}");
        table.push(route(&session, format!("{session}.apps.example.com"), upstream, None));
        for port in [3000, 5173, 8080] {
            table.push(route(&session, format!("{port}-{session}.apps.example.com"), upstream, Some(port)));
        }
    }
    table.sort();
    table
}

/// An agent of the build `sha256`, its routing started; `stop` ends it as a kill would.
fn agent(host: &Rc<Children>, state: &Path, sha256: &str, faults: Faults) -> Rc<SessionRouting> {
    let program = RouterProgram::named(Cow::Borrowed(b"telo-router"), sha256);
    let routing = SessionRouting::new(Rc::clone(host) as _, program, state, faults, Duration::from_secs(1));
    routing.start(Rc::new(tokio::sync::Notify::new()));
    routing
}

fn state(of: &Rc<SessionRouting>, host: &str) -> SessionRouteState {
    of.status(host).0
}

/// A host is `programmed` only once the router answered `applied` for the table that holds it; 200 sessions of
/// three ports each come and go through one listener, and an agent killed leaves the router answering.
#[test]
fn hosts_are_routed_once_applied_and_go_on_being_answered_without_the_agent() {
    let directory = tempfile::tempdir().unwrap();
    LocalSet::new().block_on(&tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap(), async {
        let host = Rc::new(Children::default());
        spawn_local(Rc::clone(&host).supervise());
        let (front, app) = (upstream("front").await, upstream("app").await);
        let edge = directory.path().join("router/edge.sock");

        // Sent and applied by the router, but not yet read as applied: still pending.
        let stalled = agent(&host, directory.path(), "a1", Faults::at(|point| point == "router.sent"));
        stalled.apply(&[route("k3", "k3.apps.example.com".into(), front, None)]);
        until_answered(&edge, "k3.apps.example.com", "front").await;
        assert_eq!(state(&stalled, "k3.apps.example.com"), SessionRouteState::Pending);
        stalled.stop();
        drop(stalled);

        let agent = agent(&host, directory.path(), "a1", Faults::default());
        let mut table = sessions(0..200, app);
        table.push(route("k3", "k3.apps.example.com".into(), front, None));
        agent.apply(&table);
        until("800 hosts programmed", || table.iter().all(|route| state(&agent, &route.host) == SessionRouteState::Programmed)).await;
        until_answered(&edge, "8080-s199.apps.example.com", "app").await;
        // Half go, and the rest move: each is a change of the table in place.
        let mut moved = sessions(100..200, front);
        moved.push(route("k3", "k3.apps.example.com".into(), app, None));
        agent.apply(&moved);
        until("the moved hosts programmed", || moved.iter().all(|route| state(&agent, &route.host) == SessionRouteState::Programmed)).await;
        until_answered(&edge, "3000-s150.apps.example.com", "front").await;
        assert!(fetch(&edge, "3000-s050.apps.example.com").await.unwrap_err().contains("404"));
        assert_eq!(*host.starts.borrow(), 1, "one router served every change");

        // The agent killed: the router goes on with the table it applied last.
        agent.stop();
        drop(agent);
        for _ in 0..20 {
            assert_eq!(fetch(&edge, "k3.apps.example.com").await.unwrap(), "app");
        }
    });
}

/// A share's hosts are routed to its relay beside the sessions' hosts, each share kept whole, and its item's hosts
/// are reported as the router has them.
#[test]
fn a_shares_hosts_lead_to_its_relay_beside_the_sessions() {
    let directory = tempfile::tempdir().unwrap();
    LocalSet::new().block_on(&tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap(), async {
        let host = Rc::new(Children::default());
        spawn_local(Rc::clone(&host).supervise());
        let (front, relay) = (upstream("front").await, upstream("relay").await);
        let edge = directory.path().join("router/edge.sock");
        let routing = agent(&host, directory.path(), "a1", Faults::default());
        let routes = WithShares::new(Rc::clone(&routing) as Rc<dyn SessionRouter>);
        routes.apply(&[route("k3", "k3.apps.example.com".into(), front, None)]);
        let hosts = vec!["q7m2x9k4p1z8.apps.example.com".to_owned(), "8080-q7m2x9k4p1z8.apps.example.com".to_owned()];
        let share = PresentShare {
            share_id: "q7m2x9k4p1z8".into(),
            generation: 4,
            hosts: hosts.clone(),
            upstream: relay.to_string(),
        };
        routes.hold(BTreeMap::from([("q7m2x9k4p1z8".to_owned(), share)]));
        until_answered(&edge, "8080-q7m2x9k4p1z8.apps.example.com", "relay").await;
        until_answered(&edge, "k3.apps.example.com", "front").await;
        let programmed = || {
            routes.share("q7m2x9k4p1z8").is_some_and(|observed| {
                observed.generation == 4 && observed.routes.iter().all(|route| route.state == SessionRouteState::Programmed)
            })
        };
        until("the share's hosts programmed", programmed).await;
        let observed = routes.share("q7m2x9k4p1z8").unwrap();
        assert_eq!(observed.routes.iter().map(|route| route.host.clone()).collect::<Vec<_>>(), hosts);
        // Its item gone, its hosts go; the session's stay.
        routes.hold(BTreeMap::new());
        assert_eq!(routes.share("q7m2x9k4p1z8"), None);
        // Pending as soon as it is left out of the table, so the router's 404 is what says it is gone there.
        let deadline = Instant::now() + WITHIN;
        loop {
            match fetch(&edge, "q7m2x9k4p1z8.apps.example.com").await {
                Err(answer) if answer.contains("404") => break,
                other => assert!(Instant::now() < deadline, "the share's host is still answered: {other:?}"),
            }
            sleep(Duration::from_millis(20)).await;
        }
        assert_eq!(fetch(&edge, "k3.apps.example.com").await.unwrap(), "front");
    });
}

/// A router of another build takes the listener with no connection refused; a router that is killed, the
/// successor too, is started again and given the table again.
#[test]
fn another_build_takes_over_refusing_nothing_and_a_killed_router_is_given_the_table_again() {
    let directory = tempfile::tempdir().unwrap();
    LocalSet::new().block_on(&tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap(), async {
        let host = Rc::new(Children::default());
        spawn_local(Rc::clone(&host).supervise());
        let front = upstream("front").await;
        let edge = directory.path().join("router/edge.sock");
        let table = vec![route("k3", "k3.apps.example.com".into(), front, None)];

        let before = agent(&host, directory.path(), "a1", Faults::default());
        before.apply(&table);
        until_answered(&edge, "k3.apps.example.com", "front").await;

        // Requests without pause, each a connection of its own, through the build's change.
        let (stop, mut stopped) = tokio::sync::watch::channel(false);
        let hammer = spawn_local({
            let edge = edge.clone();
            async move {
                let (mut answered, mut failed) = (0, Vec::new());
                while !*stopped.borrow_and_update() {
                    match fetch(&edge, "k3.apps.example.com").await {
                        Ok(_) => answered += 1,
                        Err(why) if failed.len() < 10 => failed.push(why),
                        Err(_) => {}
                    }
                    tokio::task::yield_now().await;
                }
                (answered, failed)
            }
        });
        sleep(Duration::from_millis(300)).await;
        before.stop();
        drop(before);
        let after = agent(&host, directory.path(), "b2", Faults::default());
        after.apply(&table);
        until("the build before retired", || host.running.borrow().values().all(|router| router.sha256 == "b2")).await;
        until("b2 programs the table", || state(&after, "k3.apps.example.com") == SessionRouteState::Programmed).await;
        sleep(Duration::from_millis(300)).await;
        stop.send(true).unwrap();
        let (answered, failed) = hammer.await.unwrap();
        assert!(failed.is_empty() && answered > 0, "{answered} answered, failed: {failed:?}");

        // Killed, the successor starts again with the handover socket of a router that is gone, listens itself,
        // and is given the table.
        let starts = *host.starts.borrow();
        host.kill("b2");
        until("the router started again", || *host.starts.borrow() > starts).await;
        until_answered(&edge, "k3.apps.example.com", "front").await;
        until("the table programmed again", || state(&after, "k3.apps.example.com") == SessionRouteState::Programmed).await;
    });
}

/// A router of the agent's own build that never answers, with no other build running, is removed and started
/// fresh.
#[test]
fn a_router_that_never_answers_is_started_fresh() {
    let directory = tempfile::tempdir().unwrap();
    LocalSet::new().block_on(&tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap(), async {
        let host = Rc::new(Children { stuck: RefCell::new(1), ..Children::default() });
        let front = upstream("front").await;
        let edge = directory.path().join("router/edge.sock");
        let agent = agent(&host, directory.path(), "a1", Faults::default());
        agent.apply(&[route("k3", "k3.apps.example.com".into(), front, None)]);
        until_answered(&edge, "k3.apps.example.com", "front").await;
        assert_eq!(*host.starts.borrow(), 2);
        assert_eq!(state(&agent, "k3.apps.example.com"), SessionRouteState::Programmed);
    });
}

/// A router on TCP addresses, controlled through `connect_tcp` with its token: it listens only once it holds a
/// table, and a connection with another token is closed before any `hello`.
#[test]
fn a_router_controlled_over_tcp_listens_once_it_holds_a_table() {
    LocalSet::new().block_on(&tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap(), async {
        let free = || std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap();
        let (listen, control_at, app) = (free(), free(), upstream("app").await);
        let arguments = ["--listen", &listen.to_string(), "--control", &control_at.to_string(), "--grace", "1"].map(str::to_owned);
        let _router = Command::new(std::env::current_exe().unwrap())
            .args(["as_a_router", "--exact", "--nocapture", "--test-threads=1"])
            .env(ARGUMENTS, serde_json::to_string(&arguments).unwrap())
            .env(TOKEN, "pod-token")
            .stdout(std::process::Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        let open = |token: &'static str| async move {
            let deadline = Instant::now() + WITHIN;
            loop {
                match connect_tcp(control_at, token).await {
                    Ok(stream) => return (BufReader::new(stream.reader), stream.writer),
                    Err(error) => assert!(Instant::now() < deadline, "the router's control did not answer: {error}"),
                }
                sleep(Duration::from_millis(20)).await;
            }
        };
        let (mut wrong, _wrong_writer) = open("another-token").await;
        let mut line = String::new();
        assert_eq!(wrong.read_line(&mut line).await.unwrap_or(0), 0, "no hello for a wrong token");
        assert!(TcpStream::connect(listen).await.is_err(), "nothing listens with no table");

        let (mut lines, mut writer) = open("pod-token").await;
        lines.read_line(&mut line).await.unwrap();
        assert_eq!(control::read(line.as_bytes()), Ok(control::Said::Hello { generation: control::GENERATION }));
        let table = control::table(1, &BTreeMap::from([("s.apps.example.com".to_owned(), app)]));
        writer.write_all(format!("{table}\n").as_bytes()).await.unwrap();
        line.clear();
        lines.read_line(&mut line).await.unwrap();
        assert_eq!(control::read(line.as_bytes()), Ok(control::Said::Applied { revision: 1 }));
        let until = Instant::now() + WITHIN;
        loop {
            if let Ok(mut stream) = TcpStream::connect(listen).await {
                stream.write_all(b"GET / HTTP/1.1\r\nhost: s.apps.example.com\r\nconnection: close\r\n\r\n").await.unwrap();
                let mut answer = String::new();
                stream.read_to_string(&mut answer).await.unwrap();
                assert!(answer.ends_with("app"), "{answer}");
                break;
            }
            assert!(Instant::now() < until, "the router never listened");
            sleep(Duration::from_millis(20)).await;
        }
    });
}
