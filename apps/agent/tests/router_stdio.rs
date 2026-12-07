//! The session router as the host driver runs it: a child listening on loopback and controlled over its stdin
//! and stdout — this executable run again as one (`router`, the router's own library), so no harness writes on
//! its stdout — driven by `SessionRouting` through a host of the test's that hands over the child's pipes.

#[cfg(unix)]
fn main() {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    if arguments.first().map(String::as_str) == Some("router") {
        std::process::exit(test::router(&arguments[1..]));
    }
    test::a_router_controlled_over_its_stdio_routes_a_session_host_on_loopback();
    println!("router_stdio: ok");
}

#[cfg(not(unix))]
fn main() {}

#[cfg(unix)]
mod test {
    use std::borrow::Cow;
    use std::cell::RefCell;
    use std::net::SocketAddr;
    use std::rc::Rc;
    use std::time::{Duration, Instant};

    use telo_agent::driver::Faults;
    use telo_agent::machine::edge::RouterListener;
    use telo_agent::machine::instances::{Done, EngineError};
    use telo_agent::machine::router::{ControlStream, RouterHost, RouterProgram, RouterSpec, SeenRouter, SessionRouting};
    use telo_agent::sessions::routes::{SessionRoute, SessionRouter};
    use telo_agent_protocol::SessionRouteState;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;
    use tokio::process::{Child, Command};
    use tokio::task::LocalSet;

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

    struct Running {
        sha256: String,
        child: Child,
        control: Option<ControlStream>,
    }

    /// Runs the router as the host driver does: a child of this process, its pipes the control stream.
    struct StdioHost {
        listen: SocketAddr,
        running: RefCell<Option<Running>>,
    }

    impl RouterHost for StdioHost {
        fn seen(&self) -> Done<'_, Vec<SeenRouter>> {
            let mut running = self.running.borrow_mut();
            let seen = running.as_mut().map(|router| SeenRouter {
                id: router.sha256.clone(),
                sha256: router.sha256.clone(),
                running: router.child.try_wait().ok().flatten().is_none(),
                named: true,
            });
            Box::pin(std::future::ready(Ok(seen.into_iter().collect())))
        }

        fn start<'a>(&'a self, program: &'a RouterProgram, spec: &'a RouterSpec, _named: bool) -> Done<'a, ()> {
            let mut child = Command::new(std::env::current_exe().unwrap())
                .arg("router")
                .args(&spec.arguments)
                .stdin(std::process::Stdio::piped())
                .stdout(std::process::Stdio::piped())
                .kill_on_drop(true)
                .spawn()
                .unwrap();
            let control = ControlStream {
                reader: Box::new(child.stdout.take().unwrap()),
                writer: Box::new(child.stdin.take().unwrap()),
            };
            *self.running.borrow_mut() = Some(Running { sha256: program.sha256.clone(), child, control: Some(control) });
            Box::pin(std::future::ready(Ok(())))
        }

        fn said<'a>(&'a self, _: &'a str) -> Done<'a, String> {
            Box::pin(std::future::ready(Ok(String::new())))
        }

        fn retire<'a>(&'a self, _: &'a str) -> Done<'a, ()> {
            self.running.borrow_mut().take();
            Box::pin(std::future::ready(Ok(())))
        }

        fn remove<'a>(&'a self, _: &'a str) -> Done<'a, ()> {
            self.running.borrow_mut().take();
            Box::pin(std::future::ready(Ok(())))
        }

        fn name<'a>(&'a self, _: &'a str) -> Done<'a, ()> {
            Box::pin(std::future::ready(Ok(())))
        }

        fn remove_everything(&self) -> Done<'_, ()> {
            self.running.borrow_mut().take();
            Box::pin(std::future::ready(Ok(())))
        }

        fn loopback(&self) -> Option<SocketAddr> {
            Some(self.listen)
        }

        fn control<'a>(&'a self, _: &'a str) -> Done<'a, ControlStream> {
            let taken = self.running.borrow_mut().as_mut().and_then(|router| router.control.take());
            Box::pin(std::future::ready(taken.ok_or_else(|| EngineError::Unavailable("taken".to_owned()))))
        }
    }

    async fn asked(address: SocketAddr, host: &str) -> String {
        let mut stream = tokio::net::TcpStream::connect(address).await.unwrap();
        let request = format!("GET / HTTP/1.1\r\nhost: {host}\r\nconnection: close\r\n\r\n");
        stream.write_all(request.as_bytes()).await.unwrap();
        let mut answer = String::new();
        stream.read_to_string(&mut answer).await.unwrap();
        answer
    }

    pub fn a_router_controlled_over_its_stdio_routes_a_session_host_on_loopback() {
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        runtime.block_on(LocalSet::new().run_until(async {
            let state = tempfile::tempdir().unwrap();
            let upstream = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let at = upstream.local_addr().unwrap();
            tokio::spawn(async move {
                while let Ok((mut stream, _)) = upstream.accept().await {
                    let _ = stream.read(&mut [0; 1024]).await;
                    let _ = stream.write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 5\r\nconnection: close\r\n\r\nfront").await;
                }
            });
            let listen = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap();
            let host = Rc::new(StdioHost { listen, running: RefCell::default() });
            let program = RouterProgram::named(Cow::Borrowed(b"stand-in"), &"ab".repeat(32));
            let routing = SessionRouting::new(host as _, program, state.path(), Faults::default(), Duration::from_secs(1));
            // The edge's wildcard route leads to its loopback address, never a socket.
            assert_eq!(routing.listener(), RouterListener::Loopback(listen));
            routing.start(Rc::default());
            let route = SessionRoute { host: "s-1a2b.localhost".into(), upstream: at, session_id: "1a2b".into(), port: None };
            routing.apply(&[route]);
            let until = Instant::now() + Duration::from_secs(30);
            while routing.status("s-1a2b.localhost").0 != SessionRouteState::Programmed {
                assert!(Instant::now() < until, "never programmed: {:?}", routing.status("s-1a2b.localhost"));
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            assert!(asked(listen, "s-1a2b.localhost").await.ends_with("front"));
            assert!(asked(listen, "other.localhost").await.contains("host_unrouted"));
            routing.stop();
        }));
    }
}
