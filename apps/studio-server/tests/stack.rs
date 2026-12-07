//! The whole stack in this process, as `telo-studio-server` starts it: the control plane on loopback with the
//! local target, this computer's agent enrolled on the host driver, a sign-in code redeemed, a session made and
//! run through `/runner/v1` with its app answering at its port host, then a quit that leaves no process behind and
//! a start on the same root that brings the app back. This executable is run again as the session router
//! (`router`), as the telo release (`telo`), as a session's front (`supervisor`) and as the keeper
//! (`keep-children`), so no harness writes on the router's control stream. The edge is the native Caddy, copied
//! out of its pinned image, with `TELO_REQUIRE_DOCKER_TESTS=1`; otherwise the edge records its table and the port
//! host is asked of the router it leads to. Unix's: the router's control is.

#[cfg(unix)]
fn main() -> std::process::ExitCode {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    if let Some(status) = telo_studio_server::hidden(&arguments) {
        return status;
    }
    match arguments.first().map(String::as_str) {
        Some("router") => std::process::ExitCode::from(test::router(&arguments[1..])),
        Some("telo") => test::as_telo(),
        _ => {
            test::the_stack_serves_a_session_on_loopback_and_comes_back_after_a_quit();
            println!("stack: ok");
            std::process::ExitCode::SUCCESS
        }
    }
}

#[cfg(not(unix))]
fn main() {}

#[cfg(unix)]
mod test {
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::{SocketAddr, TcpListener, TcpStream};
    use std::path::{Path, PathBuf};
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};

    use aws_lc_rs::digest::{digest, SHA256};
    use aws_lc_rs::rand::SystemRandom;
    use aws_lc_rs::signature::{EcdsaKeyPair, Ed25519KeyPair, KeyPair, ECDSA_P256_SHA256_FIXED_SIGNING};
    use serde_json::{json, Value};
    use telo_agent::drivers::{HostProgram, HostRuntime};
    use telo_agent::machine::edge::{Edge, EdgeError, EdgeFacts, RouteStatus, RouteTable, RouterListener};
    use telo_agent::platform::containment::Keeper;
    use telo_agent::Work;
    use telo_agent_protocol::RouteAddress;
    use telo_control_plane::host::Host;
    use telo_control_plane::identity::access_tokens::{audience_admitted, issue_access_token, may_name, NewAccessToken};
    use telo_control_plane::identity::accounts::account_by_email;
    use telo_control_plane::identity::refresh_grants::create_grant;
    use telo_control_plane::model::rows::TargetRow;
    use telo_control_plane::model::telo_releases::ReleaseIndex;
    use telo_control_plane::sign_in_commands::{add_user, UserArguments};
    use telo_control_plane::start::Replaced;
    use telo_control_plane::store::records::select_one;
    use telo_control_plane::{in_read, in_write, values};
    use telo_studio_server::bundle::Bundle;
    use telo_studio_server::root::{Root, Started};
    use telo_studio_server::stack::{self, Running, Seams, Settings};
    use telorun_deploy_protocol::encode_base64url;
    use telorun_http_transport::http::{Method, Request};
    use telorun_http_transport::{Body, Deadlines, EgressPolicy, HttpClient};

    const TELO: &str = "0.150.0";
    const WITHIN: Duration = Duration::from_secs(90);
    /// The pinned Caddy the agent's own native-edge test runs.
    const CADDY_IMAGE: &str = "caddy@sha256:4851e54a46b206517c574821bb5cc67f170d2156041e9fbc4c9193b45e84a75b";

    pub fn router(given: &[String]) -> u8 {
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
        u8::from(ended.is_err())
    }

    /// Ignores SIGTERM, as an app that does not end when asked to; returns once the handler is in place.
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

    /// The stand-in telo release a session's app runs: it ignores SIGTERM, says the port it was given in its
    /// workspace, and answers every request there with `session app`.
    pub fn as_telo() -> std::process::ExitCode {
        ignore_terminate();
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
        std::process::ExitCode::SUCCESS
    }

    /// No release is published: the bundled one is all there is.
    struct NoReleases;

    impl ReleaseIndex for NoReleases {
        fn versions(&self) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<Vec<String>, String>> + Send + '_>> {
            Box::pin(async { Ok(Vec::new()) })
        }
    }

    /// The bundled release's document, signed by the test roots' release key.
    fn release() -> String {
        let image = |number: &str| format!("sha256:{}", hex(digest(&SHA256, format!("{TELO} {number}").as_bytes()).as_ref()));
        let payload = json!({
            "release": 1, "product": "telo", "version": TELO, "publishedAt": "2026-12-01T10:00:00Z",
            "images": [{
                "role": "runtime", "repository": "docker.io/telorun/node", "tag": format!("{TELO}-slim"), "digest": image("1"),
                "platforms": [{ "os": "linux", "arch": "amd64", "libc": "gnu", "abi": "node-24", "digest": image("2") }],
            }],
            "files": [], "contracts": { "deploy": [1] },
        })
        .to_string();
        use telorun_release_signature::{encode_base64_url, key_id_of, pae, RELEASE_PAYLOAD_TYPE};
        let seed = digest(&SHA256, b"telo-release-signature-test/release-key");
        let key = Ed25519KeyPair::from_seed_unchecked(seed.as_ref()).unwrap();
        let keyid = key_id_of(&encode_base64_url(key.public_key().as_ref())).unwrap();
        let signature = key.sign(&pae(RELEASE_PAYLOAD_TYPE, payload.as_bytes()));
        json!({
            "payloadType": RELEASE_PAYLOAD_TYPE,
            "payload": encode_base64_url(payload.as_bytes()),
            "signatures": [{ "keyid": keyid, "sig": encode_base64_url(signature.as_ref()) }],
        })
        .to_string()
    }

    fn hex(bytes: &[u8]) -> String {
        bytes.iter().map(|byte| format!("{byte:02x}")).collect()
    }

    /// The edge's table handed over last, for a run without the native Caddy.
    #[derive(Clone, Default)]
    struct Tables(Arc<Mutex<RouteTable>>);

    struct RecordingEdge(Tables);

    impl Edge for RecordingEdge {
        fn apply<'a>(&'a self, table: &'a RouteTable) -> Work<'a, Result<(), EdgeError>> {
            *self.0 .0.lock().unwrap() = table.clone();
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

    /// The native Caddy, copied out of its pinned image; `None` where the test is not to run one.
    fn caddy(directory: &Path) -> Option<PathBuf> {
        if !cfg!(target_os = "linux") || std::env::var("TELO_REQUIRE_DOCKER_TESTS").as_deref() != Ok("1") {
            eprintln!("the edge records its table: TELO_REQUIRE_DOCKER_TESTS=1 runs the native Caddy of its pinned image");
            return None;
        }
        let caddy = directory.join("caddy");
        let docker = |arguments: &[&str]| {
            let output = std::process::Command::new("docker").args(arguments).output().unwrap();
            assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
            String::from_utf8_lossy(&output.stdout).trim().to_owned()
        };
        docker(&["pull", "-q", CADDY_IMAGE]);
        let made = docker(&["create", CADDY_IMAGE]);
        docker(&["cp", &format!("{made}:/usr/bin/caddy"), caddy.to_str().unwrap()]);
        docker(&["rm", &made]);
        Some(caddy)
    }

    fn free_port() -> u16 {
        TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port()
    }

    /// One life of the server on `root`, as the program starts it.
    fn start(root: &Root, port: u16, edge_port: u16, caddy: Option<&Path>, tables: &Tables) -> Running {
        let me = std::env::current_exe().unwrap();
        let bundle = Bundle {
            telo: HostRuntime { program: me.clone(), arguments: vec!["telo".to_owned()], version: TELO.to_owned(), libc: None },
            release: release(),
            caddy: caddy.map_or_else(|| PathBuf::from("caddy-is-not-run"), Path::to_owned),
            router: HostProgram { program: me, arguments: vec!["router".to_owned()] },
        };
        let recording = caddy.is_none().then(|| tables.clone());
        let seams = Seams {
            control_plane: Box::new(|| Replaced {
                releases: Some(Arc::new(NoReleases)),
                // Nothing beyond this machine.
                mirror_egress: Some(EgressPolicy::admitting(|address| address.is_loopback())),
                ..Replaced::default()
            }),
            agent: Box::new(move || telo_agent::driver::Replaced {
                edge: recording.map(|tables| std::rc::Rc::new(RecordingEdge(tables)) as std::rc::Rc<dyn Edge>),
                graphical: Some(Ok("the test's session".to_owned())),
                ..telo_agent::driver::Replaced::default()
            }),
            keeper: Keeper::ThisExecutable,
        };
        let settings = Settings { root: root.clone(), listener: stack::bind(port).unwrap(), edge_port, allowed_origins: Vec::new() };
        let running = stack::start(settings, bundle, seams).unwrap_or_else(|refusal| panic!("{refusal}"));
        let announcement = &running.announcement;
        root.keep_started(&Started { address: announcement.address.clone(), edge: announcement.edge.clone(), version: announcement.version.clone() })
            .unwrap();
        running
    }

    struct Answered {
        status: u16,
        headers: telorun_http_transport::http::HeaderMap,
        body: Value,
    }

    async fn send(request: Request<Body>) -> Answered {
        let http = HttpClient::tcp(None, EgressPolicy::open());
        let response = http.send(request, Deadlines::default()).await.unwrap();
        let (head, body) = response.into_parts();
        let bytes = body.read_to_end(16 * 1024 * 1024).await.unwrap().to_vec();
        Answered { status: head.status.as_u16(), headers: head.headers, body: serde_json::from_slice(&bytes).unwrap_or(Value::Null) }
    }

    /// An account signed in, as Studio is: a DPoP key and an access token for the control plane.
    struct Holder {
        address: String,
        key: EcdsaKeyPair,
        access: String,
        nonce: Mutex<Option<String>>,
        account: String,
        grant: String,
        jkt: String,
    }

    impl Holder {
        async fn of(host: &Arc<Host>, email: &str) -> Self {
            let arguments = UserArguments { email: email.to_owned(), role: Some("viewer".to_owned()), ..Default::default() };
            add_user(&host.store, &host.tokens, &arguments).await.unwrap().unwrap();
            let key = EcdsaKeyPair::generate(&ECDSA_P256_SHA256_FIXED_SIGNING).unwrap();
            let point = key.public_key().as_ref();
            let thumbprint =
                json!({ "crv": "P-256", "kty": "EC", "x": encode_base64url(&point[1..33]), "y": encode_base64url(&point[33..]) });
            let jkt = encode_base64url(digest(&SHA256, thumbprint.to_string().as_bytes()).as_ref());
            let (access, account, grant) = in_write!(&host.store, tx => {
                let account = account_by_email(&tx, email).await?.unwrap();
                let (_, grant) = create_grant(&tx, &host.tokens, &account, "studio", &jkt, None).await?;
                let token = NewAccessToken {
                    issuer: &host.address, account_id: &account.id, resource: &host.address, client_id: "studio",
                    grant_id: &grant.id, jkt: &jkt,
                };
                Ok((issue_access_token(&tx, &host.keys, token).await?, account.id, grant.id))
            })
            .unwrap();
            Self { address: host.address.clone(), key, access, nonce: Mutex::new(None), account, grant, jkt }
        }

        /// A token for a session's origin, as the token endpoint issues one: only an audience it admits.
        async fn token_for(&self, host: &Arc<Host>, origin: &str) -> String {
            assert!(may_name(&host.address, origin), "{origin}");
            in_write!(&host.store, tx => {
                assert!(audience_admitted(&tx, &host.address, &self.account, origin).await?, "{origin}");
                let token = NewAccessToken {
                    issuer: &host.address, account_id: &self.account, resource: origin, client_id: "studio",
                    grant_id: &self.grant, jkt: &self.jkt,
                };
                issue_access_token(&tx, &host.keys, token).await
            })
            .unwrap()
        }

        fn proof(&self, method: &str, url: &str) -> String {
            self.proof_of(method, url, &self.access, self.nonce.lock().unwrap().clone())
        }

        fn proof_of(&self, method: &str, url: &str, access: &str, nonce: Option<String>) -> String {
            let point = self.key.public_key().as_ref();
            let jwk = json!({ "kty": "EC", "crv": "P-256", "x": encode_base64url(&point[1..33]), "y": encode_base64url(&point[33..]) });
            let now = telo_control_plane::instants::now() / 1000;
            let mut claims = json!({
                "htm": method, "htu": url, "iat": now, "jti": telo_control_plane::random::random_hex().unwrap(),
                "ath": encode_base64url(digest(&SHA256, access.as_bytes()).as_ref()),
            });
            if let Some(nonce) = nonce {
                claims["nonce"] = json!(nonce);
            }
            let part = |value: Value| encode_base64url(value.to_string().as_bytes());
            let signed = format!("{}.{}", part(json!({ "typ": "dpop+jwt", "alg": "ES256", "jwk": jwk })), part(claims));
            let signature = self.key.sign(&SystemRandom::new(), signed.as_bytes()).unwrap();
            format!("{signed}.{}", encode_base64url(signature.as_ref()))
        }

        /// A runner request, made again once with the nonce a refusal gives.
        async fn call(&self, method: Method, path: &str, body: Option<Value>) -> Answered {
            let url = format!("{}/runner/v1/{path}", self.address);
            for _ in 0..2 {
                let mut request = Request::builder()
                    .method(method.clone())
                    .uri(&url)
                    .header("authorization", format!("DPoP {}", self.access))
                    .header("dpop", self.proof(method.as_str(), &url));
                let body = match &body {
                    Some(body) => {
                        request = request.header("content-type", "application/json");
                        Body::from(body.to_string())
                    }
                    None => Body::empty(),
                };
                let answer = send(request.body(body).unwrap()).await;
                let nonce = answer.headers.get("dpop-nonce").and_then(|value| value.to_str().ok()).map(str::to_owned);
                if answer.status == 401 && nonce.is_some() && answer.body["code"] == "use_dpop_nonce" {
                    *self.nonce.lock().unwrap() = nonce;
                    continue;
                }
                return answer;
            }
            panic!("the nonce given was refused");
        }
    }

    async fn eventually<T>(what: &str, mut look: impl AsyncFnMut() -> Option<T>) -> T {
        let began = Instant::now();
        loop {
            if let Some(found) = look().await {
                return found;
            }
            assert!(began.elapsed() < WITHIN, "{what} did not come about");
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
    }

    fn asked(address: SocketAddr, host: &str) -> Option<String> {
        let mut stream = TcpStream::connect_timeout(&address, Duration::from_secs(2)).ok()?;
        stream.set_read_timeout(Some(Duration::from_secs(5))).ok()?;
        write!(stream, "GET / HTTP/1.1\r\nhost: {host}\r\nconnection: close\r\n\r\n").ok()?;
        let mut answer = String::new();
        stream.read_to_string(&mut answer).ok()?;
        answer.split("\r\n\r\n").nth(1).map(str::to_owned)
    }

    /// Where the port host is asked: the edge, or, with the edge recording, the router its wildcard route leads to.
    async fn answered_at_port_host(edge: SocketAddr, recorded: Option<&Tables>, host: &str) {
        eventually(&format!("{host} answering"), async || {
            let at = match recorded {
                None => edge,
                Some(tables) => match tables.0.lock().unwrap().sessions.as_ref().map(|route| route.upstream.clone()) {
                    Some(RouterListener::Loopback(at)) => at,
                    _ => return None,
                },
            };
            let host = host.to_owned();
            let answer = tokio::task::spawn_blocking(move || asked(at, &host)).await.unwrap();
            (answer.as_deref() == Some("session app")).then_some(())
        })
        .await;
    }

    /// One request to a session's front at `at` (the edge, or the router), as Studio sends it at `sessionUrl`: its
    /// DPoP proof's `htu` the origin and the path, sent again once with the nonce a refusal gives. Its status, and
    /// for an event stream only that.
    fn front_call(at: SocketAddr, host: &str, holder: &Holder, token: &str, method: &str, url: &str, body: Option<Value>) -> u16 {
        let path = url.splitn(4, '/').nth(3).map(|path| format!("/{path}")).unwrap();
        let mut nonce = None;
        for _ in 0..2 {
            let mut stream = TcpStream::connect_timeout(&at, Duration::from_secs(2)).unwrap();
            stream.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
            let body = body.as_ref().map(Value::to_string).unwrap_or_default();
            write!(
                stream,
                "{method} {path} HTTP/1.1\r\nhost: {host}\r\nconnection: close\r\nauthorization: DPoP {token}\r\n\
                 dpop: {}\r\ncontent-type: application/json\r\ncontent-length: {}\r\n\r\n{body}",
                holder.proof_of(method, url, token, nonce.clone()),
                body.len()
            )
            .unwrap();
            let mut head = Vec::new();
            let mut byte = [0u8];
            while !head.ends_with(b"\r\n\r\n") && stream.read(&mut byte).unwrap() == 1 {
                head.push(byte[0]);
            }
            let head = String::from_utf8(head).unwrap();
            let status: u16 = head.split(' ').nth(1).unwrap().parse().unwrap();
            let given = head.lines().find_map(|line| {
                let (name, value) = line.split_once(':')?;
                name.eq_ignore_ascii_case("dpop-nonce").then(|| value.trim().to_owned())
            });
            if status == 401 && nonce.is_none() && given.is_some() {
                nonce = given;
                continue;
            }
            return status;
        }
        panic!("the front refused the nonce it gave");
    }

    /// Every process descended from this one, by its id and its start time (Linux's `/proc`).
    fn descendants() -> Vec<(u32, String)> {
        let stats: Vec<(u32, u32, String)> = std::fs::read_dir("/proc")
            .unwrap()
            .flatten()
            .filter_map(|entry| entry.file_name().to_str()?.parse::<u32>().ok())
            .filter_map(|pid| {
                let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
                let after = stat.rsplit_once(") ")?.1.split(' ').collect::<Vec<_>>();
                Some((pid, after.get(1)?.parse().ok()?, after.get(19)?.to_string()))
            })
            .collect();
        let mut found = vec![(std::process::id(), String::new())];
        let mut at = 0;
        while at < found.len() {
            let parent = found[at].0;
            found.extend(stats.iter().filter(|(_, ppid, _)| *ppid == parent).map(|(pid, _, start)| (*pid, start.clone())));
            at += 1;
        }
        found.remove(0);
        found
    }

    /// Whether a process of [`descendants`] still runs: there, of the same start, and no zombie.
    fn lives((pid, start): &(u32, String)) -> bool {
        let Ok(stat) = std::fs::read_to_string(format!("/proc/{pid}/stat")) else { return false };
        let Some((_, after)) = stat.rsplit_once(") ") else { return false };
        let fields: Vec<&str> = after.split(' ').collect();
        fields.first() != Some(&"Z") && fields.get(19).copied() == Some(start.as_str())
    }

    fn on_thread<T>(work: impl std::future::Future<Output = T>) -> T {
        tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(work)
    }

    pub fn the_stack_serves_a_session_on_loopback_and_comes_back_after_a_quit() {
        // Short: the edge's administration socket is beneath it.
        let directory = tempfile::Builder::new().prefix("tss-").tempdir_in("/tmp").unwrap();
        let root = Root::at(directory.path().join("root"));
        root.make().unwrap();
        let lock = root.lock().unwrap().expect("the root is free");
        let caddy = caddy(directory.path());
        let tables = Tables::default();
        let recorded = caddy.is_none().then_some(&tables);
        let (port, edge_port) = (free_port(), free_port());
        let edge: SocketAddr = ([127, 0, 0, 1], edge_port).into();

        let running = start(&root, port, edge_port, caddy.as_deref(), &tables);
        let announcement = running.announcement.clone();
        assert_eq!(
            (announcement.studio(), announcement.edge.as_str()),
            (format!("http://127.0.0.1:{port}/"), format!("http://localhost:{edge_port}").as_str())
        );
        // One server holds a root, and the port is the control plane's.
        assert!(root.lock().unwrap().is_none());
        assert_eq!(stack::bind(port).unwrap_err().code, Some("port_in_use"));
        let host = Arc::clone(&running.host);
        let address = announcement.address.clone();

        let session = on_thread(async {
            // The local target: this computer's agent on the host driver, taking 8 sessions under localhost.
            let target = eventually("the local target's facts", async || {
                let target: TargetRow =
                    in_read!(&host.store, tx => select_one(&tx, "WHERE local = 1", values![]).await).unwrap()?;
                let facts: Value = serde_json::from_str(target.facts_json.as_deref()?).ok()?;
                (facts["capabilities"]["sessions"]["status"] == "available").then_some((target, facts))
            })
            .await;
            let (target, facts) = target;
            assert_eq!(
                (target.name.as_str(), target.driver.as_deref(), target.default_base_domain.as_deref(), target.sessions_max),
                ("local", Some("host"), Some("localhost"), 8)
            );
            assert_eq!(facts["capabilities"]["desktopHost"]["status"], "available", "{facts}");
            assert_eq!(facts["isolated"], false);

            // `sign-in`'s code, redeemed as the CLI's `telo auth login` does.
            let of = root.clone();
            let (started, code) = tokio::task::spawn_blocking(move || telo_studio_server::sign_in::code(&of)).await.unwrap().unwrap();
            assert_eq!(started.address, address);
            let redeemed = send(
                Request::post(format!("{address}/deploy/sign-in"))
                    .header("content-type", "application/json")
                    .body(Body::from(json!({ "code": code }).to_string()))
                    .unwrap(),
            )
            .await;
            assert_eq!(redeemed.status, 200, "{}", redeemed.body);
            assert!(redeemed.body["token"].as_str().is_some_and(|token| token.starts_with("tdt_")), "{}", redeemed.body);

            // A session through the runner protocol, its app run, its port host answering.
            let ana = Holder::of(&host, "ana@example.com").await;
            let apps = json!([{ "name": "shop", "entryRelativePath": "./telo.yaml",
                                "ports": [{ "port": 8080, "protocol": "http", "transport": "tcp", "exposure": "network", "env": "PORT" }] }]);
            let made = ana.call(Method::POST, "sessions", Some(json!({ "workspace": "shop", "apps": apps }))).await;
            assert!((200..300).contains(&made.status), "{} {}", made.status, made.body);
            let id = made.body["sessionId"].as_str().unwrap().to_owned();
            eventually("the session's app ready", async || {
                let document = ana.call(Method::GET, &format!("sessions/{id}"), None).await.body;
                (document["apps"][0]["state"] == "ready").then_some(())
            })
            .await;
            let run = ana
                .call(Method::POST, &format!("sessions/{id}/apps/shop/run"), Some(json!({ "env": {}, "io": "streams" })))
                .await;
            assert_eq!(run.status, 202, "{}", run.body);
            answered_at_port_host(edge, recorded, &format!("8080-{id}.localhost")).await;

            // The session's origin is the loopback edge's, plain HTTP on its port, and Studio's calls there succeed.
            let document = ana.call(Method::GET, &format!("sessions/{id}"), None).await.body;
            let origin = format!("http://{id}.localhost:{edge_port}");
            assert_eq!(document["status"]["sessionUrl"], origin, "{document}");
            let token = ana.token_for(&host, &origin).await;
            let front = match recorded {
                None => edge,
                Some(tables) => match tables.0.lock().unwrap().sessions.as_ref().map(|route| route.upstream.clone()) {
                    Some(RouterListener::Loopback(at)) => at,
                    other => panic!("no router: {other:?}"),
                },
            };
            let at = |route: &str| format!("{origin}/v1/sessions/{id}/{route}");
            let host_name = format!("{id}.localhost");
            let calls = [
                ("POST", at("workspace"), Some(json!({ "write": [{ "path": "hello.txt", "content": "hi" }] })), 200),
                ("POST", at("io-tickets"), Some(json!({ "app": "shop" })), 201),
                ("GET", at("apps/shop/debug"), None, 200),
            ];
            // The stack runs on threads of its own, so this thread may block.
            for (method, url, body, status) in calls {
                assert_eq!(front_call(front, &host_name, &ana, &token, method, &url, body), status, "{method} {url}");
            }
            id
        });

        // Once the edge answers, its port is held.
        if caddy.is_some() {
            assert_eq!(stack::edge_free(edge_port).unwrap_err().code, Some("port_in_use"));
        }
        let port_file = root.agent().join("sessions").join(&session).join("storage").join("workspace").join("port");
        let app_port: u16 = std::fs::read_to_string(&port_file).unwrap().trim().parse().unwrap();
        assert_ne!(app_port, 8080, "a session app's declared port is supplied through its variable");
        let children = descendants();
        assert!(!children.is_empty());
        drop(host);
        // The session's app ignores SIGTERM: the quit is over at its deadline, and ends it.
        let quit_began = Instant::now();
        running.quit(Instant::now() + stack::QUIT_WITHIN).unwrap();
        assert!(quit_began.elapsed() < stack::QUIT_WITHIN, "the quit took {:?}", quit_began.elapsed());
        none_outlives(&children, app_port);

        // Started again on the same root, the session's app is back on its port.
        std::fs::remove_file(&port_file).unwrap();
        let mut running = start(&root, port, edge_port, caddy.as_deref(), &tables);
        on_thread(answered_at_port_host(edge, recorded, &format!("8080-{session}.localhost")));
        assert_eq!(std::fs::read_to_string(&port_file).unwrap().trim(), app_port.to_string());

        // `--quit-on-stdin-close`: standard input reaching its end, after bytes nobody reads, quits as Ctrl-C does.
        let children = descendants();
        let (input, mut writer) = std::io::pipe().unwrap();
        writer.write_all(b"ignored\n").unwrap();
        let ended = on_thread(async {
            let asked = stack::quit_asked(Some(input)).unwrap();
            drop(writer);
            tokio::time::timeout(WITHIN, running.until(asked)).await
        });
        assert_eq!(ended, Ok(None), "the stack quits, and no part of it ended by itself");
        // While it quits, another start of the root is refused and tried again until it holds the root: within the
        // quit's own bound, and with the port and the edge free again.
        let retrying = Instant::now();
        let quitting = std::thread::spawn(move || {
            running.quit(Instant::now() + stack::QUIT_WITHIN).unwrap();
            drop(lock);
        });
        let lock = loop {
            if let Some(lock) = root.lock().unwrap() {
                break lock;
            }
            assert!(retrying.elapsed() < stack::QUIT_WITHIN, "the root was not free within the quit's bound");
            std::thread::sleep(Duration::from_millis(500));
        };
        quitting.join().unwrap();
        none_outlives(&children, app_port);
        let again = start(&root, port, edge_port, caddy.as_deref(), &tables);
        again.quit(Instant::now() + stack::QUIT_WITHIN).unwrap();
        drop(lock);
    }

    /// Nothing the stack started outlives its quit, the app's port included.
    fn none_outlives(children: &[(u32, String)], app_port: u16) {
        let began = Instant::now();
        while children.iter().any(lives) {
            let living: Vec<_> = children.iter().filter(|child| lives(child)).collect();
            assert!(began.elapsed() < Duration::from_secs(20), "outlived the quit: {living:?}");
            std::thread::sleep(Duration::from_millis(100));
        }
        assert!(TcpListener::bind(("127.0.0.1", app_port)).is_ok(), "the app outlived the quit");
    }
}
