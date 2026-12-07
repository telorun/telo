//! The edge alone: a real stock Caddy on the machine's own network, on ports of loopback that nobody has, in
//! front of servers in the test's process. Nothing below port 1024 and nothing outside loopback is listened on.

use std::cell::RefCell;
use std::collections::BTreeSet;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::path::PathBuf;
use std::rc::Rc;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use rustls::pki_types::pem::PemObject;
use rustls::pki_types::{CertificateDer, ServerName};
use telo_agent::config::Config;
use telo_agent::control_plane::ControlPlane;
use telo_agent::driver::{Faults, Replaced, Session, Surroundings};
use telo_agent::drivers::open_proxy_host;
use telo_agent::machine::caddy::configuration::EdgeOptions;
use telo_agent::machine::caddy::CaddyEdge;
use telo_agent::machine::edge::{
    Edge, EdgeContext, EdgeRoute, Holder, Holders, RouteStatus, RouteTable, Upstreams,
};
use telo_agent::random::random_hex;
use telo_agent::Work;
use telo_agent_protocol::{
    CertificatePolicy, HostAddress, PortAddress, RouteAddress, RouteUse, RoutingState, SealingKeyPair, TlsState,
};
use telorun_http_transport::{EgressPolicy, HttpClient};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::Notify;
use tokio::task::{spawn_local, JoinHandle};
use tokio::time::timeout;

use super::{docker, docker_lines, state_dir};

pub const CADDY: &str = "caddy@sha256:4851e54a46b206517c574821bb5cc67f170d2156041e9fbc4c9193b45e84a75b";
pub const LEGO: &str = "goacme/lego@sha256:35bc1a435059c2404229a97485668e74c1152dd0233fbe896bfc18c3961e6392";

/// Has an image of the engine's, by its digest.
pub fn pulled(image: &str) -> String {
    if docker_lines(&["image", "inspect", "-f", "{{.Id}}", image]).is_empty() {
        docker(&["pull", "-q", image]);
    }
    image.to_owned()
}

/// A port of loopback that nothing listens on, for another program to bind. A port the kernel chose would be
/// its to give the next socket that asks for one, so it is taken outside the range it hands out by itself
/// (`ip_local_port_range`), from 1024 up, and never twice in one test program.
pub fn free_port() -> u16 {
    static GIVEN: Mutex<BTreeSet<u16>> = Mutex::new(BTreeSet::new());
    let range = std::fs::read_to_string("/proc/sys/net/ipv4/ip_local_port_range").unwrap_or_default();
    let mut bounds = range.split_whitespace().filter_map(|bound| bound.parse::<u16>().ok());
    let (low, high) = (bounds.next().unwrap_or(32768), bounds.next().unwrap_or(60999));
    let outside: Vec<u16> = (1024..low).chain(high.saturating_add(1)..=u16::MAX).collect();
    assert!(!outside.is_empty(), "every port of 1024 and up is one the kernel hands out by itself");
    let mut given = GIVEN.lock().unwrap();
    for _ in 0..outside.len() {
        let drawn = u16::from_str_radix(&random_hex::<2>().unwrap(), 16).unwrap();
        let port = outside[usize::from(drawn) % outside.len()];
        if !given.contains(&port) && std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, port)).is_ok() {
            given.insert(port);
            return port;
        }
    }
    panic!("no port outside the kernel's own range is free")
}

pub struct TestEdge {
    pub state: Rc<tempfile::TempDir>,
    pub machine: String,
    pub options: EdgeOptions,
    pub config: RefCell<String>,
    pub behind: u16,
}

/// A real edge on ports of loopback, whose proxy has a name of its own, on the machine's own network.
pub fn edge_options(name: &str) -> EdgeOptions {
    EdgeOptions {
        bind: Some(Ipv4Addr::LOCALHOST.into()),
        http: free_port(),
        https: free_port(),
        name: format!("telo-deploy-proxy-test-{name}"),
        image: Some(pulled(CADDY)),
        ..EdgeOptions::default()
    }
}

impl TestEdge {
    /// `config` with `BEHIND` in place of the port it would listen on behind a proxy.
    pub fn new(config: &str) -> Self {
        let machine = random_hex::<8>().unwrap();
        let behind = free_port();
        Self {
            state: Rc::new(state_dir()),
            options: edge_options(&machine),
            config: RefCell::new(config.replace("BEHIND", &behind.to_string())),
            machine,
            behind,
        }
    }

    pub async fn open(&self, faults: Faults) -> Rc<CaddyEdge> {
        let config = Rc::new(Config::load(Some(&format!("{}\n#", self.config.borrow()))).unwrap());
        let host = open_proxy_host(Surroundings {
            state: self.state.path().to_owned(),
            machine: self.machine.clone(),
            config: Rc::clone(&config),
            replaced: Replaced { edge_options: self.options.clone(), ..Replaced::default() },
        });
        let host = host.await.unwrap_or_else(|refusal| panic!("{refusal}"));
        let edge = CaddyEdge::new(host, self.state.path(), config, self.options.clone(), faults);
        let http = HttpClient::tcp(None, EgressPolicy::open());
        let session = Session {
            control_plane: ControlPlane::new("http://localhost:9", "agt_a", "secret", http),
            keys: SealingKeyPair::generate().unwrap(),
            target_id: "tgt_aaaaaaaaaaaaaaaaaaaaaa".into(),
        };
        let holders = Rc::new(NobodyHolds);
        edge.start(EdgeContext { session: Rc::new(session), changed: Rc::new(Notify::new()), holders });
        edge
    }

    fn label(&self) -> String {
        format!("label=deploy.telo.run/machine={}", self.machine)
    }

    /// The proxies there are, running or not.
    pub fn proxies(&self) -> Vec<String> {
        docker_lines(&["ps", "-aq", "--no-trunc", "--filter", &self.label()])
    }

    pub fn process(&self) -> String {
        docker(&["inspect", "-f", "{{.State.Pid}}", &self.options.name])
    }
}

/// The edge alone: no environment's requests are held but by the proxy's own behaviour.
pub struct NobodyHolds;

impl Holders for NobodyHolds {
    fn holding(&self) -> Work<'_, Vec<Holder>> {
        Box::pin(std::future::ready(Vec::new()))
    }

    fn newest(&self) -> Option<RouteTable> {
        None
    }

    fn waited(&self) {}
}

impl Drop for TestEdge {
    fn drop(&mut self) {
        for container in self.proxies() {
            docker_lines(&["rm", "-f", "-v", &container]);
        }
    }
}

pub fn route(environment: &str, host: &str, certificate: CertificatePolicy, upstreams: Upstreams) -> EdgeRoute {
    EdgeRoute {
        environment_id: environment.to_owned(),
        need: "site".to_owned(),
        port: "http".to_owned(),
        at: RouteAddress::Host(HostAddress { host: host.to_owned() }),
        r#use: RouteUse::Address,
        certificate,
        upstreams,
        forwarded_from: Vec::new(),
        certificate_attempt: 0,
    }
}

pub fn port_route(environment: &str, port: u16, upstreams: Upstreams) -> EdgeRoute {
    let at = RouteAddress::Port(PortAddress { port });
    EdgeRoute { at, ..route(environment, "", CertificatePolicy::Internal, upstreams) }
}

/// What a service address would lead to, asked by itself.
pub fn service(address: SocketAddr) -> Upstreams {
    Upstreams::Service { address, hold: Duration::from_secs(20) }
}

pub fn table(routes: &[&EdgeRoute]) -> RouteTable {
    table_answering(routes, &[])
}

/// A table that also leads `hosts` to the machine's own control plane.
pub fn table_answering(routes: &[&EdgeRoute], hosts: &[&str]) -> RouteTable {
    let routes = routes.iter().map(|route| (*route).clone()).collect();
    RouteTable { routes, sessions: None, control_plane: hosts.iter().map(|host| (*host).to_owned()).collect() }
}

/// How a route is answered; where it is not, and never without a reason, that too.
pub fn status(edge: &CaddyEdge, route: &EdgeRoute) -> Option<RouteStatus> {
    let status = edge.status(&route.environment_id, &route.need, &route.at)?;
    let fails = status.routing == RoutingState::Refused || status.tls == TlsState::Failed;
    assert!(!fails || status.message.as_ref().is_some_and(|message| !message.is_empty()), "{status:?}");
    Some(status)
}

// ---- a server

/// Answers what it is, whatever it is sent; `/endless` for as long as it is listened to, and what is
/// upgraded is sent back.
pub struct Server {
    pub address: SocketAddr,
    task: JoinHandle<()>,
}

pub async fn read_head(stream: &mut (impl AsyncRead + Unpin)) -> Option<String> {
    let mut head = Vec::new();
    while !head.ends_with(b"\r\n\r\n") {
        let mut byte = [0];
        if stream.read(&mut byte).await.ok()? == 0 {
            return None;
        }
        head.push(byte[0]);
    }
    String::from_utf8(head).ok()
}

fn header<'a>(head: &'a str, name: &str) -> Option<&'a str> {
    head.lines().find_map(|line| {
        let (of, value) = line.split_once(':')?;
        of.eq_ignore_ascii_case(name).then(|| value.trim())
    })
}

async fn served(mut stream: TcpStream, name: String) -> Option<()> {
    loop {
        let head = read_head(&mut stream).await?;
        if header(&head, "upgrade").is_some() {
            // The answer to the one key the tests use, which is RFC 6455's example.
            let answer = "HTTP/1.1 101 Switching Protocols\r\nconnection: Upgrade\r\nupgrade: websocket\r\n\
                          sec-websocket-accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=\r\n\r\n";
            stream.write_all(answer.as_bytes()).await.ok()?;
            let mut chunk = [0; 1024];
            loop {
                let read = stream.read(&mut chunk).await.ok().filter(|read| *read > 0)?;
                stream.write_all(&chunk[..read]).await.ok()?;
            }
        }
        let mut body = vec![0; header(&head, "content-length").map_or(0, |length| length.parse().unwrap())];
        stream.read_exact(&mut body).await.ok()?;
        if head.starts_with("GET /endless") {
            stream.write_all(b"HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\n").await.ok()?;
            loop {
                stream.write_all(b"2\r\n.\n\r\n").await.ok()?;
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        }
        let text = match head.starts_with("GET /head") {
            true => head.clone(),
            false => format!("{name} {} {}", head.split(' ').next()?, String::from_utf8_lossy(&body)),
        };
        let answer = format!("HTTP/1.1 200 OK\r\ncontent-length: {}\r\n\r\n{text}", text.len());
        stream.write_all(answer.as_bytes()).await.ok()?;
    }
}

impl Server {
    pub async fn start(name: &str) -> Self {
        Self::at("127.0.0.1:0".parse().unwrap(), name).await
    }

    pub async fn at(address: SocketAddr, name: &str) -> Self {
        let socket = tokio::net::TcpSocket::new_v4().unwrap();
        socket.set_reuseaddr(true).unwrap();
        socket.bind(address).unwrap();
        let listener: TcpListener = socket.listen(64).unwrap();
        let address = listener.local_addr().unwrap();
        let name = name.to_owned();
        let task = spawn_local(async move {
            loop {
                let Ok((stream, _)) = listener.accept().await else { continue };
                let name = name.clone();
                spawn_local(async move { served(stream, name).await });
            }
        });
        Self { address, task }
    }

    /// Its listener is gone; what is open goes on.
    pub async fn stop(self) {
        self.task.abort();
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        self.task.abort();
    }
}

// ---- a client

pub struct Answer {
    pub status: u16,
    pub head: String,
    pub body: String,
}

/// How a connection ended without a whole answer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Ended {
    /// The peer reset it (or it was refused a write after a reset).
    Reset,
    /// The peer closed it.
    Closed,
    Other(String),
}

/// A request with no whole answer: how its connection ended, how many bytes of an answer had come, and at what
/// step (`connect`, `handshake`, `write`, `read`).
#[derive(Debug, Clone)]
pub struct Unanswered {
    pub ended: Ended,
    pub bytes: usize,
    pub during: &'static str,
}

impl Unanswered {
    pub fn of(error: &std::io::Error, bytes: usize, during: &'static str) -> Self {
        use std::io::ErrorKind;
        let ended = match error.kind() {
            ErrorKind::ConnectionReset | ErrorKind::ConnectionAborted | ErrorKind::BrokenPipe => Ended::Reset,
            ErrorKind::UnexpectedEof => Ended::Closed,
            _ => Ended::Other(error.to_string()),
        };
        Self { ended, bytes, during }
    }

    /// Closed or reset before any byte of an answer came.
    pub fn before_any_byte(&self) -> bool {
        matches!(self.ended, Ended::Reset | Ended::Closed) && self.bytes == 0
    }
}

impl std::fmt::Display for Unanswered {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let how = match &self.ended {
            Ended::Reset => "reset",
            Ended::Closed => "closed",
            Ended::Other(why) => return write!(f, "{why} (at {})", self.during),
        };
        match self.bytes {
            0 => write!(f, "it was {how} before an answer (at {})", self.during),
            bytes => write!(f, "it was {how} after {bytes} bytes of an answer"),
        }
    }
}

/// One request and its answer over `stream`, which stays open for the next where the answer says how long it is.
pub async fn exchange(stream: &mut (impl AsyncRead + AsyncWrite + Unpin), request: &str) -> Result<Answer, Unanswered> {
    let seen = std::cell::Cell::new(0);
    let exchange = async {
        stream.write_all(request.as_bytes()).await.map_err(|error| Unanswered::of(&error, 0, "write"))?;
        let mut got = Vec::new();
        let mut chunk = vec![0; 16 * 1024];
        let mut more = async |got: &mut Vec<u8>| match stream.read(&mut chunk).await {
            Ok(0) => Err(Unanswered { ended: Ended::Closed, bytes: got.len(), during: "read" }),
            Ok(read) => {
                got.extend_from_slice(&chunk[..read]);
                seen.set(got.len());
                Ok(())
            }
            Err(error) => Err(Unanswered::of(&error, got.len(), "read")),
        };
        let ends = loop {
            if let Some(at) = got.windows(4).position(|window| window == b"\r\n\r\n") {
                break at + 4;
            }
            more(&mut got).await?;
        };
        let head = String::from_utf8_lossy(&got[..ends]).into_owned();
        let other = |why: &str| Unanswered { ended: Ended::Other(why.to_owned()), bytes: ends, during: "read" };
        let status = head.split(' ').nth(1).and_then(|status| status.parse().ok()).ok_or_else(|| other("no status"))?;
        let body = match header(&head, "content-length") {
            Some(length) => {
                let length: usize = length.parse().map_err(|_| other("no length"))?;
                while got.len() < ends + length {
                    more(&mut got).await?;
                }
                got[ends..ends + length].to_vec()
            }
            None => {
                while more(&mut got).await.is_ok() {}
                got[ends..].to_vec()
            }
        };
        Ok(Answer { status, head, body: String::from_utf8_lossy(&body).into_owned() })
    };
    let late = || Unanswered { ended: Ended::Other("nothing in time".to_owned()), bytes: seen.get(), during: "read" };
    timeout(Duration::from_secs(60), exchange).await.unwrap_or_else(|_| Err(late()))
}

/// One request on a connection of its own.
pub async fn ask(mut stream: impl AsyncRead + AsyncWrite + Unpin, request: &str) -> Result<Answer, String> {
    exchange(&mut stream, request).await.map_err(|unanswered| unanswered.to_string())
}

pub fn get(host: &str, path: &str) -> String {
    format!("GET {path} HTTP/1.1\r\nhost: {host}\r\nconnection: close\r\n\r\n")
}

pub async fn plain(port: u16, request: &str) -> Result<Answer, String> {
    let stream = TcpStream::connect(("127.0.0.1", port)).await.map_err(|error| error.to_string())?;
    ask(stream, request).await
}

pub fn pem_of(path: PathBuf) -> String {
    std::fs::read_to_string(path).unwrap()
}

/// A connection of loopback's to `port`.
pub async fn connected(port: u16) -> Result<TcpStream, Unanswered> {
    TcpStream::connect(("127.0.0.1", port)).await.map_err(|error| Unanswered::of(&error, 0, "connect"))
}

/// A connection that is verified by `root` (PEM) alone, under `name`, offering HTTP/1.1 alone.
pub async fn handshaken(
    port: u16,
    name: &str,
    root: &str,
) -> Result<tokio_rustls::client::TlsStream<TcpStream>, Unanswered> {
    let mut roots = rustls::RootCertStore::empty();
    for certificate in CertificateDer::pem_slice_iter(root.as_bytes()) {
        roots.add(certificate.unwrap()).unwrap();
    }
    let mut config =
        rustls::ClientConfig::builder_with_provider(Arc::new(rustls::crypto::aws_lc_rs::default_provider()))
            .with_safe_default_protocol_versions()
            .unwrap()
            .with_root_certificates(roots)
            .with_no_client_auth();
    config.alpn_protocols = vec![b"http/1.1".to_vec()];
    let connector = tokio_rustls::TlsConnector::from(Arc::new(config));
    let stream = connected(port).await?;
    let name = ServerName::try_from(name.to_owned()).unwrap();
    connector.connect(name, stream).await.map_err(|error| Unanswered::of(&error, 0, "handshake"))
}

/// A connection that is verified by `root` (PEM) alone, under `name`.
pub async fn tls(port: u16, name: &str, root: &str) -> Result<tokio_rustls::client::TlsStream<TcpStream>, String> {
    handshaken(port, name, root).await.map_err(|unanswered| unanswered.to_string())
}

pub async fn secure(port: u16, name: &str, root: &str, request: &str) -> Result<Answer, String> {
    ask(tls(port, name, root).await?, request).await
}

/// The address the machine names itself by, as the edge finds it.
pub fn machine_address() -> IpAddr {
    let socket = std::net::UdpSocket::bind("0.0.0.0:0").unwrap();
    socket.connect("192.0.2.1:9").unwrap();
    socket.local_addr().unwrap().ip()
}
