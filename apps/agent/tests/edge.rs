//! The edge by itself, with a real stock Caddy. Run with `TELO_REQUIRE_DOCKER_TESTS=1`.

#![cfg(target_os = "linux")]

mod support;

use std::cell::{Cell, RefCell};
use std::collections::{BTreeMap, BTreeSet};
use std::rc::Rc;
use std::time::{Duration, Instant};

use support::edge::*;
use support::{docker, docker_tests, eventually, on_thread};
use telo_agent::driver::Faults;
use telo_agent::machine::edge::{Edge, EdgeError, Upstreams};
use telo_agent_protocol::{CertificatePolicy, RoutingState, TlsState};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::task::spawn_local;
use tokio::time::{sleep, timeout};

const BEHIND: &str = "proxy: { behind: { listen: \"127.0.0.1:BEHIND\" } }";

/// What is open on a connection: a stream that is upgraded, or an answer that does not end.
async fn opened(port: u16, host: &str, request: &str) -> TcpStream {
    let mut stream = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    stream.write_all(request.replace("HOST", host).as_bytes()).await.unwrap();
    read_head(&mut stream).await.unwrap();
    stream
}

const UPGRADE: &str = "GET /ws HTTP/1.1\r\nhost: HOST\r\nconnection: Upgrade\r\nupgrade: websocket\r\n\
                       sec-websocket-key: dGhlIHNhbXBsZSBub25jZQ==\r\nsec-websocket-version: 13\r\n\r\n";
const ENDLESS: &str = "GET /endless HTTP/1.1\r\nhost: HOST\r\n\r\n";

/// Whether what is upgraded sends back what it is sent.
async fn echoes(stream: &mut TcpStream) -> bool {
    if stream.write_all(b"ping").await.is_err() {
        return false;
    }
    let mut back = [0; 4];
    matches!(timeout(Duration::from_secs(2), stream.read_exact(&mut back)).await, Ok(Ok(_))) && back == *b"ping"
}

/// Whether more of an answer comes now.
async fn goes_on(stream: &mut TcpStream) -> bool {
    let mut chunk = [0; 64 * 1024];
    // What came meanwhile is read first.
    while let Ok(Ok(read)) = timeout(Duration::from_millis(5), stream.read(&mut chunk)).await {
        if read == 0 {
            return false;
        }
    }
    matches!(timeout(Duration::from_secs(2), stream.read(&mut chunk)).await, Ok(Ok(read)) if read > 0)
}

#[test]
fn another_table_cuts_nothing_that_is_open() {
    if !docker_tests() {
        return;
    }
    on_thread(|| async {
        let mut of = TestEdge::new(BEHIND);
        // An old configuration's grace is over long before the test is.
        of.options.grace = Duration::from_secs(1);
        let edge = of.open(Faults::default()).await;
        let (a, b, c) = (Server::start("a").await, Server::start("b").await, Server::start("c").await);
        let first = route("env_a", "a.example.com", CertificatePolicy::External, service(a.address));
        let second = |to: &Server| route("env_b", "b.example.com", CertificatePolicy::External, service(to.address));
        edge.apply(&table(&[&first, &second(&b)])).await.unwrap();
        let mut websocket = opened(of.behind, "a.example.com", UPGRADE).await;
        let mut endless = opened(of.behind, "a.example.com", ENDLESS).await;
        for at in 0..50 {
            let to = if at % 2 == 0 { &c } else { &b };
            edge.apply(&table(&[&first, &second(to)])).await.unwrap();
            let name = if at % 2 == 0 { "c GET " } else { "b GET " };
            assert_eq!(plain(of.behind, &get("b.example.com", "/")).await.unwrap().body, name);
        }
        sleep(Duration::from_secs(4)).await;
        assert!(echoes(&mut websocket).await && goes_on(&mut endless).await);
        // The same table changes nothing, and neither does the next reconcile.
        edge.apply(&table(&[&first, &second(&b)])).await.unwrap();
        assert!(echoes(&mut websocket).await);

        // What ends a WebSocket is the delay alone, and no answer in progress with it.
        of.options.stream_close_delay = Duration::from_secs(3);
        let edge = of.open(Faults::default()).await;
        edge.apply(&table(&[&first, &second(&b)])).await.unwrap();
        let mut websocket = opened(of.behind, "a.example.com", UPGRADE).await;
        edge.apply(&table(&[&first, &second(&c)])).await.unwrap();
        sleep(Duration::from_secs(1)).await;
        assert!(echoes(&mut websocket).await && goes_on(&mut endless).await);
        // It is told to close, and closed.
        let mut rest = Vec::new();
        let closed = timeout(Duration::from_secs(10), websocket.read_to_end(&mut rest)).await;
        assert!(closed.is_ok(), "the delay is never over");
        assert!(goes_on(&mut endless).await);
    });
}

#[test]
fn requests_wait_for_the_instance_that_is_replaced() {
    if !docker_tests() {
        return;
    }
    on_thread(|| async {
        let of = TestEdge::new(BEHIND);
        let edge = of.open(Faults::default()).await;
        let server = Server::start("one").await;
        let address = server.address;
        let alone = route("env_a", "a.example.com", CertificatePolicy::External, service(address));
        edge.apply(&table(&[&alone])).await.unwrap();
        let done = Rc::new(Cell::new(false));
        let load = |request: String| {
            let (done, port) = (Rc::clone(&done), of.behind);
            spawn_local(async move {
                let mut answers = Vec::new();
                while !done.get() {
                    answers.push(plain(port, &request).await);
                }
                answers
            })
        };
        let body = "x".repeat(200_000);
        let post = format!(
            "POST / HTTP/1.1\r\nhost: a.example.com\r\nconnection: close\r\ncontent-length: {}\r\n\r\n{body}",
            body.len()
        );
        let gets: Vec<_> = (0..4).map(|_| load(get("a.example.com", "/"))).collect();
        sleep(Duration::from_millis(500)).await;
        server.stop().await;
        // Its whole body is held.
        let held = spawn_local({
            let port = of.behind;
            async move { plain(port, &post).await }
        });
        sleep(Duration::from_secs(4)).await;
        assert!(!held.is_finished());
        // At the same address, and with no table handed over for it.
        let _server = Server::at(address, "two").await;
        let answer = held.await.unwrap().unwrap();
        assert_eq!((answer.status, answer.body), (200, format!("two POST {body}")));
        sleep(Duration::from_millis(500)).await;
        done.set(true);
        let mut names = Vec::new();
        for answers in gets {
            for answer in answers.await.unwrap() {
                let answer = answer.unwrap();
                assert_eq!(answer.status, 200, "{}", answer.body);
                names.push(answer.body);
            }
        }
        assert!(names.iter().any(|name| name == "one GET ") && names.iter().any(|name| name == "two GET "));
        // What waits does not outlive the configuration it came by.
        let (nowhere, port) = (free_port(), of.behind);
        let address = std::net::SocketAddr::from(([127, 0, 0, 1], nowhere));
        let waits = route("env_b", "b.example.com", CertificatePolicy::External, service(address));
        edge.apply(&table(&[&alone, &waits])).await.unwrap();
        let held = spawn_local(async move { plain(port, &get("b.example.com", "/")).await });
        sleep(Duration::from_millis(500)).await;
        assert!(!held.is_finished());
        edge.apply(&table(&[&waits])).await.unwrap();
        assert_eq!(held.await.unwrap().unwrap().status, 502);
        // One suspended is answered at once.
        let suspended = route("env_a", "a.example.com", CertificatePolicy::External, Upstreams::Suspended);
        edge.apply(&table(&[&suspended])).await.unwrap();
        let asked = std::time::Instant::now();
        assert_eq!(plain(of.behind, &get("a.example.com", "/")).await.unwrap().status, 503);
        assert!(asked.elapsed() < Duration::from_secs(1), "{:?}", asked.elapsed());
        assert_eq!(plain(of.behind, &get("unknown.example.com", "/")).await.unwrap().status, 404);
    });
}

#[test]
fn it_goes_on_by_itself_and_is_configured_by_its_socket_alone() {
    if !docker_tests() {
        return;
    }
    on_thread(|| async {
        let of = TestEdge::new(BEHIND);
        let edge = of.open(Faults::default()).await;
        let server = Server::start("a").await;
        let routed = route("env_a", "a.example.com", CertificatePolicy::External, service(server.address));
        edge.apply(&table(&[&routed])).await.unwrap();

        let inspected: serde_json::Value = serde_json::from_str(&docker(&["inspect", &of.options.name])).unwrap();
        let host = &inspected[0]["HostConfig"];
        assert_eq!((&host["NetworkMode"], &host["ReadonlyRootfs"]), (&"host".into(), &true.into()));
        assert_eq!((&host["CapDrop"], &host["Memory"]), (&serde_json::json!(["ALL"]), &(256u64 << 20).into()));
        assert_eq!(host["CapAdd"], serde_json::json!(["NET_BIND_SERVICE"]));
        assert_eq!((&host["MemorySwap"], &host["PidsLimit"]), (&host["Memory"], &512.into()));
        assert_eq!(
            (&host["RestartPolicy"]["Name"], &host["SecurityOpt"]),
            (&"unless-stopped".into(), &serde_json::Value::Null)
        );
        assert_eq!(inspected[0]["Config"]["StopTimeout"], 60);
        assert!(inspected[0]["Config"]["Cmd"].as_array().unwrap().contains(&"--resume".into()));

        // One socket, for its user and its group, and nothing else it is configured by.
        let run = std::fs::read_dir(of.state.path().join("proxy/run")).unwrap().next().unwrap().unwrap().path();
        let mode = |path: &std::path::Path| {
            use std::os::unix::fs::PermissionsExt;
            std::fs::metadata(path).unwrap().permissions().mode() & 0o777
        };
        assert_eq!((mode(&run), mode(&run.join("admin.sock"))), (0o700, 0o220));
        let label = format!("deploy.telo.run/machine={}", of.machine);
        // As root, who alone sees whose a listener is.
        let as_root = |arguments: &[&str]| {
            let shared = ["run", "--rm", "--net", "host", "--pid", "host", "--user", "0", "--cap-add", "SYS_PTRACE"];
            docker(&[&shared[..], &["--label", &label, "busybox:1.37.0"], arguments].concat())
        };
        let listening = as_root(&["netstat", "-ltnp"]);
        let own = format!(" {}/caddy", of.process());
        let own: Vec<_> = listening.lines().filter(|line| line.contains(&own)).collect();
        assert!(own.len() == 1 && own[0].contains(&format!("127.0.0.1:{} ", of.behind)), "{own:?}");
        // An application of the machine has nothing to reach it by.
        let look = "ls /run/telo-deploy-proxy 2>/dev/null; wget -T 2 -qO- http://172.17.0.1:2019/config/ 2>/dev/null; echo none";
        let seen = docker(&["run", "--rm", "--user", "1000", "--label", &label, "busybox:1.37.0", "sh", "-c", look]);
        assert_eq!(seen, "none");

        // Killed, with the agent gone.
        drop(edge);
        as_root(&["kill", "-9", &of.process()]);
        eventually("it serves again", || async {
            plain(of.behind, &get("a.example.com", "/")).await.is_ok_and(|answer| answer.body == "a GET ")
        })
        .await;
        // Told to end and started with the machine.
        docker(&["restart", &of.options.name]);
        eventually("after a restart", || async { plain(of.behind, &get("a.example.com", "/")).await.is_ok() }).await;

        // What it kept is of no use: it is made anew.
        let autosave = of.state.path().join("proxy/config/caddy/autosave.json");
        std::fs::write(&autosave, "{").unwrap();
        docker(&["restart", &of.options.name]);
        let edge = of.open(Faults::default()).await;
        edge.apply(&table(&[&routed])).await.unwrap();
        assert_eq!(plain(of.behind, &get("a.example.com", "/")).await.unwrap().body, "a GET ");
        assert_eq!(of.proxies().len(), 1);

        // With nothing to answer it runs still, where another machine's edge reaches this one.
        edge.apply(&table(&[])).await.unwrap();
        assert_eq!(of.proxies().len(), 1);
        let asked = get("127.0.0.1", telo_agent::machine::edge::PEER_ADDRESS_PATH);
        assert_eq!(plain(of.behind, &asked).await.unwrap().body, "127.0.0.1");
        edge.apply(&table(&[&routed])).await.unwrap();
        edge.teardown().await.unwrap();
        assert!(of.proxies().is_empty() && !of.state.path().join("proxy").exists());
    });
}

#[test]
fn a_table_that_is_refused_leaves_the_one_before_it() {
    if !docker_tests() {
        return;
    }
    on_thread(|| async {
        let of = TestEdge::new("update: automatic");
        let edge = of.open(Faults::default()).await;
        let server = Server::start("a").await;
        let good = port_route("env_a", free_port(), service(server.address));
        edge.apply(&table(&[&good])).await.unwrap();
        // Somebody else has the port.
        let taken = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let bad = port_route("env_b", taken.local_addr().unwrap().port(), service(server.address));
        let refused = edge.apply(&table(&[&good, &bad])).await.unwrap_err();
        assert!(matches!(&refused, EdgeError::Refused(why) if why.contains("address already in use")), "{refused:?}");
        let told = status(&edge, &bad).unwrap();
        assert_eq!(told.routing, RoutingState::Refused);
        assert!(told.message.unwrap().contains("address already in use"));
        eventually("the one before", || async {
            status(&edge, &good).is_some_and(|of| of.routing == RoutingState::Routed && of.tls == TlsState::Ready)
        })
        .await;
        let root = pem_of(of.state.path().join("ca/root.crt"));
        let telo_agent_protocol::RouteAddress::Port(at) = &good.at else { panic!() };
        // Asked on loopback, which names no server: the certificate of the address it came to is shown, the edge's.
        assert_eq!(secure(at.port, "127.0.0.1", &root, &get("x", "/")).await.unwrap().body, "a GET ");
        edge.apply(&table(&[&good])).await.unwrap();
        assert_eq!(status(&edge, &bad), None);
    });
}

#[test]
fn the_machines_own_authority_vouches_for_applications_and_the_control_plane() {
    if !docker_tests() {
        return;
    }
    on_thread(|| async {
        // The control plane's directories, with the authority it made.
        let state = support::state_dir();
        let made = TestEdge::new("update: automatic");
        let source = made.open(Faults::default()).await;
        let server = Server::start("a").await;
        source.apply(&table(&[&port_route("env", free_port(), service(server.address))])).await.unwrap();
        let root_of = |of: &TestEdge| pem_of(of.state.path().join("ca/root.crt"));
        let copy = |of: &TestEdge| {
            std::fs::create_dir_all(state.path().join("ca")).unwrap();
            for name in ["root.crt", "root.key"] {
                std::fs::copy(of.state.path().join("ca").join(name), state.path().join("ca").join(name)).unwrap();
            }
        };
        copy(&made);
        std::fs::create_dir(state.path().join("run")).unwrap();
        let socket = state.path().join("run/control-plane.sock");
        let listener = tokio::net::UnixListener::bind(&socket).unwrap();
        // As the control plane leaves it: for its user and its group.
        std::fs::set_permissions(&socket, std::os::unix::fs::PermissionsExt::from_mode(0o660)).unwrap();
        spawn_local(async move {
            loop {
                let Ok((mut stream, _)) = listener.accept().await else { continue };
                spawn_local(async move {
                    let head = read_head(&mut stream).await?;
                    let text = format!("control plane {head}");
                    let answer = format!("HTTP/1.1 200 OK\r\ncontent-length: {}\r\n\r\n{text}", text.len());
                    stream.write_all(answer.as_bytes()).await.ok()
                });
            }
        });
        let of = TestEdge::new("");
        *of.config.borrow_mut() = format!("controlPlane: {{ upstream: \"{}\" }}", socket.display());
        let edge = of.open(Faults::default()).await;
        // It answers with no application there is, at the host the control plane says it is answered at.
        let answered = ["telo.internal"];
        edge.apply(&table_answering(&[], &answered)).await.unwrap();
        let root = root_of(&made);
        let (https, http) = (of.options.https, of.options.http);
        eventually("the control plane", || async { tls(https, "telo.internal", &root).await.is_ok() }).await;
        let request =
            "GET /v HTTP/1.1\r\nhost: telo.internal\r\nx-forwarded-for: 192.0.2.66\r\nconnection: close\r\n\r\n";
        let said = secure(https, "telo.internal", &root, request).await.unwrap().body;
        assert!(said.starts_with("control plane GET /v") && said.contains("X-Forwarded-For: 127.0.0.1\r\n"), "{said}");

        let app = route("env_a", "shop.internal", CertificatePolicy::Internal, service(server.address));
        let family = route("env_b", "*.many.internal", CertificatePolicy::Internal, service(server.address));
        edge.apply(&table_answering(&[&app, &family], &answered)).await.unwrap();
        eventually("both ready", || async {
            [&app, &family].iter().all(|route| status(&edge, route).is_some_and(|of| of.tls == TlsState::Ready))
        })
        .await;
        let told = status(&edge, &app).unwrap();
        assert!(told.certificate.unwrap().issuer.contains("Telo") && told.checked_at.is_some());
        let facts = edge.facts();
        assert!(facts.ca_sha256.is_some() && facts.unavailable.is_none() && facts.faults.is_empty());
        assert_eq!(facts.routing_addresses.unwrap().first(), Some(&machine_address().to_string()));
        for name in ["shop.internal", "x.many.internal"] {
            assert_eq!(secure(https, name, &root, &get(name, "/")).await.unwrap().body, "a GET ");
        }
        // The authority's certificate is the application hosts'; the control plane serves its own.
        let pem =
            secure(https, "shop.internal", &root, &get("shop.internal", "/.well-known/telo-ca.pem")).await.unwrap();
        assert_eq!(pem.body, root);
        let own =
            secure(https, "telo.internal", &root, &get("telo.internal", "/.well-known/telo-ca.pem")).await.unwrap();
        assert!(own.body.starts_with("control plane GET /.well-known"));
        // A name nobody has gets no certificate, and a host nobody has no application.
        assert!(tls(https, "unknown.internal", &root).await.is_err());
        assert_eq!(secure(https, "shop.internal", &root, &get("unknown.internal", "/")).await.unwrap().status, 404);
        let redirected = plain(http, &get("shop.internal", "/a?b=c")).await.unwrap();
        assert_eq!(redirected.status, 308);
        assert!(
            redirected.head.contains(&format!("Location: https://shop.internal:{https}/a?b=c\r\n")),
            "{}",
            redirected.head
        );
        assert_eq!(plain(http, &get("unknown.internal", "/")).await.unwrap().status, 404);

        // Another root is another authority.
        let other = TestEdge::new("update: automatic");
        let source = other.open(Faults::default()).await;
        source.apply(&table(&[&port_route("env", free_port(), service(server.address))])).await.unwrap();
        copy(&other);
        edge.apply(&table_answering(&[&app], &answered)).await.unwrap();
        let root = root_of(&other);
        eventually("the other authority", || async { tls(https, "shop.internal", &root).await.is_ok() }).await;
        eventually("and the control plane", || async { tls(https, "telo.internal", &root).await.is_ok() }).await;
        assert_ne!(edge.facts().ca_sha256, facts.ca_sha256);
    });
}

#[test]
fn another_proxy_takes_over_and_a_kill_at_any_step_leaves_one() {
    if !docker_tests() {
        return;
    }
    on_thread(|| async {
        let mut of = TestEdge::new(BEHIND);
        // The one before is stopped a grace after it stopped listening.
        of.options.grace = Duration::from_secs(2);
        let server = Server::start("a").await;
        let routed = route("env_a", "a.example.com", CertificatePolicy::External, service(server.address));
        let wanted = table(&[&routed]);
        let edge = of.open(Faults::default()).await;
        edge.apply(&wanted).await.unwrap();
        let before = of.process();

        // Under load: what can fail is a connection that is being opened at that instant.
        let done = Rc::new(Cell::new(false));
        let load: Vec<_> = (0..4)
            .map(|_| {
                let (done, port) = (Rc::clone(&done), of.behind);
                spawn_local(async move {
                    let (mut answered, mut failed) = (0u32, Vec::new());
                    while !done.get() {
                        match plain(port, &get("a.example.com", "/")).await {
                            Ok(answer) if answer.status == 200 => answered += 1,
                            Ok(answer) => failed.push(format!("{} {}", answer.status, answer.body)),
                            Err(why) => failed.push(why),
                        }
                    }
                    (answered, failed)
                })
            })
            .collect();
        let own = of.config.borrow().clone();
        let with_memory = |memory: u64| own.replace("behind:", &format!("memoryMiB: {memory}, behind:"));
        *of.config.borrow_mut() = with_memory(300);
        let edge = of.open(Faults::default()).await;
        edge.apply(&wanted).await.unwrap();
        eventually("one alone", || async { of.proxies().len() == 1 }).await;
        eventually("with the name", || async {
            docker(&["inspect", "-f", "{{.Name}}", &of.proxies()[0]]) == format!("/{}", of.options.name)
        })
        .await;
        sleep(Duration::from_millis(500)).await;
        done.set(true);
        let (mut answered, mut failed) = (0, Vec::new());
        for task in load {
            let (more, why) = task.await.unwrap();
            answered += more;
            failed.extend(why);
        }
        assert_ne!(of.process(), before);
        assert!(answered > 100 && failed.len() <= 4, "{answered} answered, and {failed:?}");

        // Killed anywhere, it is the same replacement again.
        let points = [
            "proxy.making",
            "proxy.started",
            "proxy.configuring",
            "proxy.configured",
            "proxy.retiring",
            "proxy.drained",
            "proxy.retired",
        ];
        for (at, point) in points.into_iter().enumerate() {
            *of.config.borrow_mut() = with_memory(400 + at as u64);
            let reached = Rc::new(Cell::new(false));
            let noted = Rc::clone(&reached);
            let dying = of
                .open(Faults::at(move |of| {
                    noted.set(noted.get() || of == point);
                    noted.get()
                }))
                .await;
            let (applying, asked) = (Rc::clone(&dying), wanted.clone());
            let applying = spawn_local(async move { applying.apply(&asked).await });
            eventually(point, || async { reached.get() }).await;
            applying.abort();
            drop(dying);
            let edge = of.open(Faults::default()).await;
            edge.apply(&wanted).await.unwrap();
            eventually(&format!("one after {point}"), || async { of.proxies().len() == 1 }).await;
            assert_eq!(plain(of.behind, &get("a.example.com", "/")).await.unwrap().body, "a GET ", "{point}");
            let memory = docker(&["inspect", "-f", "{{.HostConfig.Memory}}", &of.proxies()[0]]);
            assert_eq!(memory, ((400 + at as u64) << 20).to_string(), "{point}");
        }
        // One that cannot run leaves the one before.
        let mut broken = TestEdge {
            options: of.options.clone(),
            state: Rc::clone(&of.state),
            machine: of.machine.clone(),
            config: RefCell::new(of.config.borrow().clone()),
            behind: of.behind,
        };
        broken.options.image = Some("busybox:1.37.0".into());
        let edge = broken.open(Faults::default()).await;
        edge.apply(&wanted).await.unwrap();
        assert_eq!(plain(of.behind, &get("a.example.com", "/")).await.unwrap().body, "a GET ");
        assert_eq!(of.proxies().len(), 1);
        let began = Instant::now();
        edge.apply(&wanted).await.unwrap();
        assert!(began.elapsed() < Duration::from_secs(10), "it is not tried again at once");
        drop(broken);
    });
}

/// One machine's edge hands a host to another's: reached where that one reports itself, verified by its own
/// authority, with the host and the client's own address; the other believes the address from that edge alone,
/// at the route that names it.
#[test]
fn an_edge_hands_a_host_to_the_edge_another_machine_reports() {
    if !docker_tests() {
        return;
    }
    on_thread(|| async {
        use telo_agent::machine::edge::ForwardTo;
        use telo_agent::machine::forwards::probe;
        use telo_agent_protocol::{HostAddress, RouteAddress};

        let server = Server::start("app").await;
        let destination = TestEdge::new("");
        let there = destination.open(Faults::default()).await;
        let mut moved = route("env_a", "shop.internal", CertificatePolicy::Internal, service(server.address));
        let other = route("env_b", "other.internal", CertificatePolicy::Internal, service(server.address));
        there.apply(&table(&[&moved, &other])).await.unwrap();
        let endpoint = there.facts().edge.expect("an edge another machine is sent to");
        assert_eq!(endpoint.url, format!("https://127.0.0.1:{}", destination.options.https));
        // Who this machine is to the other.
        let from = probe(&endpoint).await.unwrap();
        assert_eq!(from, ["127.0.0.1"]);
        moved.forwarded_from = from;
        there.apply(&table(&[&moved, &other])).await.unwrap();

        let source = TestEdge::new("");
        let here = source.open(Faults::default()).await;
        let at = RouteAddress::Host(HostAddress { host: "shop.internal".into() });
        let forward = ForwardTo { edge: endpoint.clone(), to: at.clone() };
        let mut forwarding = route("env_a", "", CertificatePolicy::Internal, Upstreams::Forward(Box::new(forward)));
        forwarding.at = at;
        here.apply(&table(&[&forwarding])).await.unwrap();
        assert_eq!(status(&here, &forwarding).unwrap().routing, RoutingState::Routed);

        let request = |host: &str| {
            format!("GET /head HTTP/1.1\r\nhost: {host}\r\nx-forwarded-for: 192.0.2.66\r\nconnection: close\r\n\r\n")
        };
        let root = pem_of(source.state.path().join("ca/root.crt"));
        let https = source.options.https;
        eventually("the host through the other edge", || async {
            secure(https, "shop.internal", &root, &request("shop.internal")).await.is_ok_and(|of| of.status == 200)
        })
        .await;
        let head = secure(https, "shop.internal", &root, &request("shop.internal")).await.unwrap().body;
        assert!(head.starts_with("GET /head"), "{head}");
        assert!(head.contains("Host: shop.internal\r\n"), "{head}");
        // What the client said of itself is believed by nobody; what the edge that forwarded said is.
        assert!(!head.contains("192.0.2.66") && head.contains("X-Forwarded-For: 127.0.0.1"), "{head}");
        assert!(head.contains("X-Forwarded-Host: shop.internal"), "{head}");
        // At a route that does not name it, the forwarding edge is nobody to believe.
        let own = pem_of(destination.state.path().join("ca/root.crt"));
        let direct = destination.options.https;
        let head = secure(direct, "other.internal", &own, &request("other.internal")).await.unwrap().body;
        assert!(!head.contains("192.0.2.66"), "{head}");
    });
}

// ---- what a load does to connections

/// Of a request the instance below answered, the body.
fn body_of(id: &str) -> String {
    format!("{id} {}", ".".repeat(1000))
}

/// An instance that records the id of every request it reads, and answers `/fast/<id>` at once and `/slow/<id>`
/// 800 ms later, each with a body naming it.
struct Recorder {
    address: std::net::SocketAddr,
    received: Rc<RefCell<BTreeSet<String>>>,
    task: tokio::task::JoinHandle<()>,
}

impl Recorder {
    async fn start() -> Self {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let received = Rc::new(RefCell::new(BTreeSet::new()));
        let recording = Rc::clone(&received);
        let task = spawn_local(async move {
            loop {
                let Ok((stream, _)) = listener.accept().await else { continue };
                spawn_local(Self::serve(stream, Rc::clone(&recording)));
            }
        });
        Self { address, received, task }
    }

    async fn serve(mut stream: TcpStream, received: Rc<RefCell<BTreeSet<String>>>) -> Option<()> {
        loop {
            let head = read_head(&mut stream).await?;
            let path = head.split(' ').nth(1)?.to_owned();
            let (kind, id) = path.trim_start_matches('/').split_once('/')?;
            received.borrow_mut().insert(id.to_owned());
            if kind == "slow" {
                sleep(Duration::from_millis(800)).await;
            }
            let body = body_of(id);
            let answer = format!("HTTP/1.1 200 OK\r\ncontent-length: {}\r\n\r\n{body}", body.len());
            stream.write_all(answer.as_bytes()).await.ok()?;
        }
    }
}

impl Drop for Recorder {
    fn drop(&mut self) {
        self.task.abort();
    }
}

trait Duplex: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin {}
impl<T: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin> Duplex for T {}

/// An edge as its clients reach it: behind a proxy of the operator's, or over TLS under the machine's authority.
#[derive(Clone)]
enum Entry {
    Plain { port: u16, host: &'static str },
    Secure { port: u16, host: &'static str, root: Rc<str> },
}

impl Entry {
    fn host(&self) -> &'static str {
        match self {
            Self::Plain { host, .. } | Self::Secure { host, .. } => host,
        }
    }

    async fn connect(&self) -> Result<Box<dyn Duplex>, Unanswered> {
        Ok(match self {
            Self::Plain { port, .. } => Box::new(connected(*port).await?),
            Self::Secure { port, host, root } => Box::new(handshaken(*port, host, root).await?),
        })
    }

    fn request(&self, kind: &str, id: &str, close: bool) -> String {
        let connection = if close { "connection: close\r\n" } else { "" };
        format!("GET /{kind}/{id} HTTP/1.1\r\nhost: {}\r\n{connection}\r\n", self.host())
    }
}

#[derive(Clone, Copy, Debug)]
enum Way {
    /// A new connection per request, written as soon as it is open.
    New,
    /// One connection, request after request, opened again whenever it ends.
    Kept,
    /// A slow request per new connection.
    Slow,
}

struct Asked {
    id: String,
    kind: &'static str,
    outcome: Result<Answer, Unanswered>,
}

async fn client(entry: Entry, who: String, way: Way, stop: Rc<Cell<bool>>) -> Vec<Asked> {
    let mut asked = Vec::new();
    let mut kept: Option<Box<dyn Duplex>> = None;
    while !stop.get() {
        let id = format!("{who}-{}", asked.len());
        let kind = if matches!(way, Way::Slow) { "slow" } else { "fast" };
        let request = entry.request(kind, &id, !matches!(way, Way::Kept));
        let stream = match kept.take() {
            Some(stream) => Ok(stream),
            None => entry.connect().await,
        };
        let outcome = match stream {
            Ok(mut stream) => {
                let outcome = exchange(&mut stream, &request).await;
                if outcome.is_ok() && matches!(way, Way::Kept) {
                    kept = Some(stream);
                }
                outcome
            }
            Err(unanswered) => Err(unanswered),
        };
        asked.push(Asked { id, kind, outcome });
    }
    asked
}

/// Every client of every entry, asking without a pause until `stop`.
fn clients(
    entries: &[(&'static str, Entry)],
    run: &str,
    stop: &Rc<Cell<bool>>,
) -> Vec<tokio::task::JoinHandle<Vec<Asked>>> {
    let ways = [Way::New, Way::New, Way::New, Way::New, Way::Kept, Way::Slow];
    let mut tasks = Vec::new();
    for (name, entry) in entries {
        for (at, way) in ways.into_iter().enumerate() {
            let who = format!("{run}-{name}-{at}");
            tasks.push(spawn_local(client(entry.clone(), who, way, Rc::clone(stop))));
        }
    }
    tasks
}

async fn asked_of(tasks: Vec<tokio::task::JoinHandle<Vec<Asked>>>) -> Vec<Asked> {
    let mut all = Vec::new();
    for task in tasks {
        all.extend(task.await.unwrap());
    }
    all
}

/// What failed, as counts a person reads.
fn counted(run: &str, asked: &[Asked]) -> String {
    let mut counts: BTreeMap<String, usize> = BTreeMap::new();
    for of in asked {
        if let Err(unanswered) = &of.outcome {
            let entry = of.id.split('-').nth(1).unwrap_or_default();
            *counts.entry(format!("{entry} {:?} at {}", unanswered.ended, unanswered.during)).or_default() += 1;
        }
    }
    let failed: usize = counts.values().sum();
    format!("{run}: {failed} of {} requests unanswered {counts:?}", asked.len())
}

/// A configuration load closes some connections before their request is read, and nothing else: every request an
/// instance received is answered, every answer is whole, and what was closed or reset unanswered carried a request
/// no instance received, which is answered when sent again. With no load, nothing fails.
#[test]
fn a_load_answers_every_request_an_instance_received_and_what_it_closes_unanswered_reached_none() {
    if !docker_tests() {
        return;
    }
    on_thread(|| async {
        let instance = Recorder::start().await;
        let mut behind = TestEdge::new(BEHIND);
        let mut secure = TestEdge::new("");
        behind.options.grace = Duration::from_secs(5);
        secure.options.grace = Duration::from_secs(5);
        let (plain_edge, secure_edge) = (behind.open(Faults::default()).await, secure.open(Faults::default()).await);
        let to = service(instance.address);
        let shop = route("env_a", "shop.example.com", CertificatePolicy::External, to.clone());
        let blog = route("env_b", "blog.example.com", CertificatePolicy::External, to.clone());
        let internal = route("env_a", "shop.internal", CertificatePolicy::Internal, to.clone());
        let other = route("env_b", "blog.internal", CertificatePolicy::Internal, to.clone());
        plain_edge.apply(&table(&[&shop])).await.unwrap();
        secure_edge.apply(&table(&[&internal])).await.unwrap();
        let root: Rc<str> = pem_of(secure.state.path().join("ca/root.crt")).into();
        let https = secure.options.https;
        eventually("the certificate", || async { tls(https, "shop.internal", &root).await.is_ok() }).await;
        let entries = [
            ("behind", Entry::Plain { port: behind.behind, host: "shop.example.com" }),
            ("secure", Entry::Secure { port: https, host: "shop.internal", root: Rc::clone(&root) }),
        ];

        let stop = Rc::new(Cell::new(false));
        let tasks = clients(&entries, "control", &stop);
        sleep(Duration::from_secs(15)).await;
        stop.set(true);
        let control = asked_of(tasks).await;
        eprintln!("{}", counted("no loads", &control));

        let stop = Rc::new(Cell::new(false));
        let tasks = clients(&entries, "loads", &stop);
        for at in 0..200 {
            let (plain_table, secure_table) = match at % 2 {
                0 => (table(&[&shop, &blog]), table(&[&internal, &other])),
                _ => (table(&[&shop]), table(&[&internal])),
            };
            let (plain_loaded, secure_loaded) =
                tokio::join!(plain_edge.apply(&plain_table), secure_edge.apply(&secure_table));
            plain_loaded.unwrap();
            secure_loaded.unwrap();
        }
        stop.set(true);
        let loaded = asked_of(tasks).await;
        eprintln!("{}", counted("200 loads", &loaded));
        let received = instance.received.borrow().clone();

        // (6) Without a load, nothing fails.
        for of in &control {
            let answer = of.outcome.as_ref().unwrap_or_else(|unanswered| panic!("{}: {unanswered}", of.id));
            assert_eq!((answer.status, &answer.body), (200, &body_of(&of.id)), "{}", of.id);
        }
        let answered: BTreeSet<&str> = loaded
            .iter()
            .filter(|of| of.outcome.as_ref().is_ok_and(|answer| answer.status == 200))
            .map(|of| of.id.as_str())
            .collect();
        for of in &loaded {
            match &of.outcome {
                // (1) What arrived is a whole answer of the instance's.
                Ok(answer) => assert_eq!((answer.status, &answer.body), (200, &body_of(&of.id)), "{}", answer.head),
                Err(unanswered) => {
                    // (2) Closed or reset before any byte of an answer, (3) and no instance received it.
                    assert!(unanswered.before_any_byte(), "{}: {unanswered}", of.id);
                    assert!(!received.contains(&of.id), "{} reached the instance and was not answered", of.id);
                }
            }
        }
        // (4) What the instance received was answered, every slow request included.
        let lost: Vec<_> =
            received.iter().filter(|id| id.starts_with("loads-") && !answered.contains(id.as_str())).collect();
        assert_eq!(lost, Vec::<&String>::new());
        let slow = loaded.iter().filter(|of| of.kind == "slow").count();
        assert!(slow > 0 && loaded.len() > 2000, "{slow} slow of {}", loaded.len());
        // (5) What failed is answered when sent again, on a new connection.
        for of in loaded.iter().filter(|of| of.outcome.is_err()) {
            let entry = &entries[usize::from(of.id.starts_with("loads-secure"))].1;
            let mut stream = entry.connect().await.unwrap_or_else(|unanswered| panic!("{}: {unanswered}", of.id));
            let answer = exchange(&mut stream, &entry.request(of.kind, &of.id, true)).await;
            let answer = answer.unwrap_or_else(|unanswered| panic!("{} sent again: {unanswered}", of.id));
            assert_eq!((answer.status, answer.body), (200, body_of(&of.id)), "{} sent again", of.id);
        }
    });
}
