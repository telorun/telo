//! The share relay (`telo-control-plane relay`), each on its own store beside a control plane in this process on
//! one SQLite file: the relay rows of the share tunnel's vectors, then what they cannot see — an oversize frame
//! closed before its payload is read, visitors reaching a run through its tunnel at each host it routes, the fence
//! between two runs, a relay that went, the limits, and the store's schema awaited.

mod support;

use std::collections::VecDeque;
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use bytes::Bytes;
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use support::holder::Holder;
use support::{enrolled_agent, released, text, Client, Options, Running};
use telo_agent_protocol::fake_agent::{FakeAgent, FakeAgentOptions};
use telo_agent_protocol::{Capability, CapabilityStatus, DesiredShare, ListenerScheme, PublicListener};
use telo_control_plane::bounds::{DPOP_NONCE_WINDOW, SECOND, SHARE_LEASE};
use telo_control_plane::model::shares::tend;
use telo_control_plane::relay::control::read_client_message;
use telo_control_plane::relay::{open_relay, RelayOptions, RelayTimings, SUBPROTOCOL};
use telo_control_plane::start::store_settings;
use telo_control_plane::store::migrations::SCHEMA_VERSION;
use telo_control_plane::store::open::open_store_at_schema;
use telo_control_plane::store::Clock;
use telo_control_plane::{in_read, in_write, values};
use telorun_http_transport::http::{Method, Request, Response};
use telorun_http_transport::Body;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::{mpsc, oneshot};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
use tokio_tungstenite::tungstenite::protocol::CloseFrame;
use tokio_tungstenite::tungstenite::{Error as WsError, Message};
use tokio_tungstenite::WebSocketStream;

const BASE: &str = "eu-1.example.com";
const WAIT: Duration = Duration::from_secs(10);

fn sharing_agent() -> FakeAgentOptions {
    let mut options = FakeAgentOptions { features: vec!["shares".into()], ..FakeAgentOptions::default() };
    let available = Capability { status: CapabilityStatus::Available, code: None, message: "wildcard".into() };
    options.facts.capabilities.insert("shares".into(), available);
    options
}

async fn started(variables: Vec<(&'static str, String)>) -> (Running, FakeAgent) {
    let running = Running::start(Options { variables, ..Options::default() }).await.unwrap_or_else(|refusal| panic!("{refusal}"));
    released(&running.host.store, "0.150.0").await;
    let admin = running.admin().await;
    let agent = enrolled_agent(&admin, "eu-1", sharing_agent()).await;
    (running, agent)
}

/// A relay of `target` on a store of its own over the control plane's file, its clock the control plane's.
struct RelayUnderTest {
    upstream: SocketAddr,
    id: String,
    stop: Option<oneshot::Sender<()>>,
    serving: tokio::task::JoinHandle<()>,
}

impl RelayUnderTest {
    async fn start(running: &Running, target: &str) -> Self {
        let config = Options::default().config(&running.address, &running.state);
        let ahead = Arc::clone(&running.ahead);
        let clock: Clock = Arc::new(move || telo_control_plane::instants::now() + ahead.load(std::sync::atomic::Ordering::SeqCst));
        let settings = store_settings(&config, Some(clock)).unwrap();
        let store = open_store_at_schema(&settings, Duration::ZERO, Duration::from_millis(10)).await.unwrap();
        let timings = RelayTimings {
            close_grace: Duration::from_millis(300),
            goaway_grace: Duration::from_secs(2),
            renew_every: Duration::from_millis(100),
            // Long enough that a test moving the store's clock is done before a tunnel looks at it.
            nonce_check: Duration::from_secs(2),
            ..RelayTimings::default()
        };
        let options = RelayOptions { listen: "127.0.0.1:0".parse().unwrap(), target: Some(target.to_owned()), timings };
        let relay = open_relay(store, running.address.clone(), running.host.shares.clone(), options).await.unwrap();
        let (upstream, id) = (relay.upstream(), relay.id().to_owned());
        let (stop, stopped) = oneshot::channel::<()>();
        let serving = tokio::spawn(relay.serve(async move {
            let _ = stopped.await;
        }));
        Self { upstream, id, stop: Some(stop), serving }
    }

    /// As one that was killed: its tunnels dropped, no lease released.
    fn kill(mut self) {
        self.stop.take();
        self.serving.abort();
    }
}

impl Drop for RelayUnderTest {
    fn drop(&mut self) {
        if let Some(stop) = self.stop.take() {
            let _ = stop.send(());
        }
    }
}

async fn share(holder: &Holder, name: &str) -> String {
    let made = holder.call(Method::POST, "shares", Some(json!({ "name": name, "application": "Shop" }))).await;
    assert!(made.status == 201 || made.status == 200, "{}", made.body);
    text(&made.body, "id")
}

/// A share of `owner` at `epoch`, written as the routes would leave one, for the vector rows: one account keeps ten.
async fn stored_share(running: &Running, owner: &str, target: &str, epoch: i64) -> String {
    let id = telo_control_plane::random::random_hex().unwrap()[..12].to_owned();
    let sql = "INSERT INTO shares (id, owner_id, name, application, target_id, base_domain, epoch, connected_at, \
               lease_expires_at, relay_id, ports_json, routes_json, created_at) \
               VALUES (?, ?, ?, 'Vectors', ?, ?, ?, NULL, NULL, NULL, '[]', '[]', ?)";
    in_write!(&running.host.store, tx => tx.run(sql, values![&id, owner, &id, target, BASE, epoch, tx.now]).await).unwrap();
    id
}

/// A tunnel's upgrade at `host`, as a run makes it with what `holder` holds.
async fn upgrade(
    upstream: SocketAddr,
    share: &str,
    host: &str,
    holder: &Holder,
) -> Result<WebSocketStream<TcpStream>, Response<Option<Vec<u8>>>> {
    let mut request = format!("ws://{upstream}/v1/shares/{share}/tunnel").into_client_request().unwrap();
    let token = holder.access_token();
    let proof = holder.proof("GET", &format!("https://{host}/v1/shares/{share}/tunnel"), Some(&token));
    let headers = request.headers_mut();
    headers.insert("host", host.parse().unwrap());
    headers.insert("sec-websocket-protocol", SUBPROTOCOL.parse().unwrap());
    headers.insert("authorization", format!("DPoP {token}").parse().unwrap());
    headers.insert("dpop", proof.parse().unwrap());
    let socket = TcpStream::connect(upstream).await.unwrap();
    match tokio_tungstenite::client_async(request, socket).await {
        Ok((socket, _)) => Ok(socket),
        Err(WsError::Http(response)) => Err(*response),
        Err(other) => panic!("{other}"),
    }
}

/// A tunnel's upgrade whose proof names `htu`.
async fn upgrade_naming(upstream: SocketAddr, share: &str, htu: &str, holder: &Holder) -> Result<WebSocketStream<TcpStream>, Response<Option<Vec<u8>>>> {
    let mut request = format!("ws://{upstream}/v1/shares/{share}/tunnel").into_client_request().unwrap();
    let token = holder.access_token();
    let headers = request.headers_mut();
    headers.insert("host", format!("{share}.{BASE}").parse().unwrap());
    headers.insert("sec-websocket-protocol", SUBPROTOCOL.parse().unwrap());
    headers.insert("authorization", format!("DPoP {token}").parse().unwrap());
    headers.insert("dpop", holder.proof("GET", htu, Some(&token)).parse().unwrap());
    let socket = TcpStream::connect(upstream).await.unwrap();
    match tokio_tungstenite::client_async(request, socket).await {
        Ok((socket, _)) => Ok(socket),
        Err(WsError::Http(response)) => Err(*response),
        Err(other) => panic!("{other}"),
    }
}

#[tokio::test]
async fn a_tunnel_url_is_written_by_the_targets_listener_and_its_proof_names_it() {
    let running = Running::start(Options::default()).await.unwrap_or_else(|refusal| panic!("{refusal}"));
    released(&running.host.store, "0.150.0").await;
    let admin = running.admin().await;
    let mut options = sharing_agent();
    options.facts.public_listener = Some(PublicListener { scheme: ListenerScheme::Https, port: 8443 });
    let agent = enrolled_agent(&admin, "eu-1", options).await;
    let relay = RelayUnderTest::start(&running, agent.target_id()).await;
    let ana = Holder::of(&running, "ana@example.com").await;
    let made = ana.call(Method::POST, "shares", Some(json!({ "name": "shop", "application": "Shop" }))).await;
    let id = text(&made.body, "id");
    assert_eq!(text(&made.body, "tunnelUrl"), format!("wss://{id}.{BASE}:8443/v1/shares/{id}/tunnel"));
    assert_eq!(text(&made.body, "publicUrlTemplate"), format!("https://{{port}}-{id}.{BASE}:8443"));

    // The proof names the URL as written, over `https`, and the relay judges it by the same listener.
    let named = format!("https://{id}.{BASE}:8443/v1/shares/{id}/tunnel");
    let mut driver = Driver { socket: upgrade_naming(relay.upstream, &id, &named, &ana).await.unwrap(), queued: VecDeque::new() };
    driver.send(Message::Text(r#"{"type":"hello","epoch":null}"#.into())).await;
    assert_eq!(driver.next().await, Message::Text(r#"{"type":"hello","epoch":1}"#.into()));
    let mut refused = Driver { socket: upgrade_naming(relay.upstream, &id, &format!("https://{id}.{BASE}/v1/shares/{id}/tunnel"), &ana).await.unwrap(), queued: VecDeque::new() };
    refused.expect_close(4401).await;
}

/// The upgrade, made again once with the nonce a `401` gives.
async fn tunnel(upstream: SocketAddr, share: &str, holder: &Holder) -> WebSocketStream<TcpStream> {
    let host = format!("{share}.{BASE}");
    match upgrade(upstream, share, &host, holder).await {
        Ok(socket) => socket,
        Err(refused) => {
            holder.set_nonce(nonce_of(&refused));
            upgrade(upstream, share, &host, holder).await.unwrap_or_else(|refused| panic!("{refused:?}"))
        }
    }
}

fn nonce_of(refused: &Response<Option<Vec<u8>>>) -> Option<String> {
    assert_eq!(refused.status(), 401, "{refused:?}");
    let challenge = refused.headers()["www-authenticate"].to_str().unwrap();
    assert!(challenge.contains("error=\"use_dpop_nonce\""), "{challenge}");
    Some(refused.headers()["dpop-nonce"].to_str().unwrap().to_owned())
}

/// The replaying side of a vector row: a tunnel's client over a real WebSocket.
struct Driver {
    socket: WebSocketStream<TcpStream>,
    queued: VecDeque<Message>,
}

impl Driver {
    async fn next(&mut self) -> Message {
        if let Some(message) = self.queued.pop_front() {
            return message;
        }
        loop {
            match tokio::time::timeout(WAIT, self.socket.next()).await.expect("a message").expect("the tunnel open") {
                Ok(Message::Ping(_) | Message::Pong(_)) => continue,
                Ok(message) => return message,
                Err(error) => panic!("{error}"),
            }
        }
    }

    async fn send(&mut self, message: Message) {
        self.socket.send(message).await.unwrap();
    }

    /// Every binary message that came within a moment.
    async fn take_binaries(&mut self) {
        while let Ok(Some(Ok(message))) = tokio::time::timeout(Duration::from_millis(50), self.socket.next()).await {
            match message {
                Message::Binary(_) | Message::Ping(_) | Message::Pong(_) => {}
                other => self.queued.push_back(other),
            }
        }
    }

    async fn expect_close(&mut self, code: u16) {
        loop {
            match self.next().await {
                Message::Binary(_) => {}
                Message::Close(frame) => {
                    let got = frame.map(|frame| u16::from(frame.code));
                    assert_eq!(got, Some(code));
                    return;
                }
                other => panic!("{other:?} instead of a close {code}"),
            }
        }
    }

    async fn expect_open(&mut self) {
        self.send(Message::Ping(Bytes::from_static(b"open"))).await;
        loop {
            match tokio::time::timeout(WAIT, self.socket.next()).await.expect("a pong").expect("the tunnel open").unwrap() {
                Message::Pong(_) => break,
                Message::Binary(_) | Message::Ping(_) => {}
                other => panic!("{other:?} while the tunnel was to stay open"),
            }
        }
        self.take_binaries().await;
        assert!(self.queued.is_empty(), "{:?}", self.queued);
    }
}

fn substituted(value: &str, share: &str) -> String {
    value.replace("{share}", share).replace("{base}", BASE)
}

fn vectors(file: &str) -> Value {
    let path = format!("{}/../../packages/share-tunnel/specs/vectors/{file}", env!("CARGO_MANIFEST_DIR"));
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

#[tokio::test]
async fn the_relay_rows_of_the_tunnel_vectors_hold() {
    let (running, agent) = started(vec![("TELO_CONTROL_PLANE_MAX_CONNECTED_SHARES_PER_OWNER", "1000".into())]).await;
    let target = agent.target_id().to_owned();
    let relay = RelayUnderTest::start(&running, &target).await;
    let ana = Holder::of(&running, "ana@example.com").await;
    // A first call gives the nonce every upgrade below carries.
    share(&ana, "first").await;

    let messages = vectors("messages.json");
    assert_eq!(messages["generation"], 2);
    for row in messages["client"]["valid"].as_array().unwrap() {
        assert!(read_client_message(&row["message"].to_string()).is_ok(), "{}", row["name"]);
    }
    for row in messages["client"]["invalid"].as_array().unwrap() {
        let id = stored_share(&running, &ana.account, &target, 0).await;
        let mut driver = Driver { socket: tunnel(relay.upstream, &id, &ana).await, queued: VecDeque::new() };
        let text = row["text"].as_str().unwrap();
        if !text.contains("\"type\":\"hello\"") {
            driver.send(Message::Text(r#"{"type":"hello","epoch":null}"#.into())).await;
            assert_eq!(driver.next().await, Message::Text(r#"{"type":"hello","epoch":1}"#.into()), "{}", row["name"]);
            let Message::Text(nonce) = driver.next().await else { panic!("{}: no nonce", row["name"]) };
            assert_eq!(serde_json::from_str::<Value>(nonce.as_str()).unwrap()["type"], "nonce");
        }
        driver.send(Message::Text(text.into())).await;
        driver.expect_close(4400).await;
    }

    let channel = vectors("channel.json");
    assert_eq!(channel["subprotocol"], SUBPROTOCOL);
    for row in channel["exchanges"].as_array().unwrap().iter().filter(|row| row["judge"] == "relay") {
        let name = row["name"].as_str().unwrap();
        let id = match row["share"].get("epoch").and_then(Value::as_i64) {
            Some(epoch) => stored_share(&running, &ana.account, &target, epoch).await,
            None => telo_control_plane::random::random_hex().unwrap()[..12].to_owned(),
        };
        let host = match row.get("host").and_then(Value::as_str) {
            Some("another-share") => format!("{}.{BASE}", &telo_control_plane::random::random_hex().unwrap()[..12]),
            Some(other) => panic!("{name}: host {other}"),
            None => format!("{id}.{BASE}"),
        };
        let kept = ana.access_token();
        let upgrade_nonce = ana.nonce();
        let rotates = row["steps"].as_array().unwrap().iter().any(|step| step.get("rotateNonce").is_some());
        let mut nonces: Vec<String> = Vec::new();
        let (mut driver, mut refused) = (None, None);
        if row["nonce"] == false {
            ana.set_nonce(None);
            refused = match upgrade(relay.upstream, &id, &host, &ana).await {
                Ok(_) => panic!("{name}: switched"),
                Err(response) => Some(response),
            };
        } else {
            driver = Some(Driver { socket: upgrade(relay.upstream, &id, &host, &ana).await.unwrap(), queued: VecDeque::new() });
        }
        for step in row["steps"].as_array().unwrap() {
            let (verb, value) = step.as_object().unwrap().iter().find(|(key, _)| *key != "padTo").unwrap();
            if verb == "expectRefusal" {
                let response = refused.as_ref().expect(name);
                assert_eq!(u64::from(response.status().as_u16()), value["status"].as_u64().unwrap(), "{name}");
                let error = value["error"].as_str().unwrap();
                assert!(response.headers()["www-authenticate"].to_str().unwrap().contains(error), "{name}");
                continue;
            }
            if verb == "retryWithNonce" {
                ana.set_nonce(nonce_of(refused.as_ref().expect(name)));
                driver = Some(Driver { socket: upgrade(relay.upstream, &id, &host, &ana).await.unwrap(), queued: VecDeque::new() });
                continue;
            }
            let driver = driver.as_mut().expect(name);
            match verb.as_str() {
                "send" => driver.send(Message::Text(substituted(&value.to_string(), &id).into())).await,
                "sendText" => {
                    let mut text = value.as_str().unwrap().to_owned();
                    let to = step.get("padTo").and_then(Value::as_u64).unwrap_or(0) as usize;
                    while text.len() < to {
                        text.push(' ');
                    }
                    driver.send(Message::Text(text.into())).await;
                }
                "sendBinary" => driver.send(Message::Binary(vec![0; value.as_u64().unwrap() as usize].into())).await,
                "expect" => {
                    let Message::Text(got) = driver.next().await else { panic!("{name}: no text") };
                    assert_eq!(serde_json::from_str::<Value>(got.as_str()).unwrap(), *value, "{name}");
                }
                "expectBinary" => {
                    assert!(matches!(driver.next().await, Message::Binary(_)), "{name}");
                    driver.take_binaries().await;
                }
                "expectNonce" => {
                    let message = driver.next().await;
                    let Message::Text(got) = message else { panic!("{name}: {message:?} instead of a nonce") };
                    let got: Value = serde_json::from_str(got.as_str()).unwrap();
                    assert_eq!(got["type"], "nonce", "{name}");
                    nonces.push(got["nonce"].as_str().expect(name).to_owned());
                }
                "rotateNonce" => rotate_window(&running, &ana, driver, &host, &id).await,
                "sendAuth" => {
                    let chosen = match value["nonce"].as_str().unwrap() {
                        "newest" => nonces.last().cloned(),
                        "previous" => nonces.get(nonces.len().saturating_sub(2)).cloned(),
                        "upgrade" => upgrade_nonce.clone(),
                        other => panic!("{name}: nonce {other}"),
                    };
                    ana.set_nonce(chosen);
                    let (token, htu) = (ana.access_token(), format!("https://{host}/v1/shares/{id}/tunnel"));
                    let auth = json!({ "type": "auth", "accessToken": token, "proof": ana.proof("GET", &htu, Some(&token)) });
                    driver.send(Message::Text(auth.to_string().into())).await;
                }
                "expectOpen" => driver.expect_open().await,
                "expectClose" => driver.expect_close(value.as_u64().unwrap() as u16).await,
                "close" => {
                    let frame = CloseFrame { code: CloseCode::from(value.as_u64().unwrap() as u16), reason: "".into() };
                    driver.send(Message::Close(Some(frame))).await;
                }
                other => panic!("{name}: step {other}"),
            }
        }
        if rotates {
            // The clock moved: a token and a nonce of its windows.
            ana.renew().await;
            ana.call(Method::GET, "shares", None).await;
        } else {
            assert_eq!(ana.access_token(), kept);
        }
    }
}

/// The relay's nonce window turns: the clock moves past the next boundary, after a token minted for then was
/// presented, as a run renewing its credential holds a share across it.
async fn rotate_window(running: &Running, holder: &Holder, driver: &mut Driver, host: &str, id: &str) {
    let now = telo_control_plane::instants::now() + running.ahead.load(std::sync::atomic::Ordering::SeqCst);
    let step_ms = DPOP_NONCE_WINDOW - now.rem_euclid(DPOP_NONCE_WINDOW) + SECOND;
    let held = holder.nonce();
    running.forward(step_ms);
    holder.renew().await;
    running.forward(-step_ms);
    holder.set_nonce(held);
    let (token, htu) = (holder.access_token(), format!("https://{host}/v1/shares/{id}/tunnel"));
    let auth = json!({ "type": "auth", "accessToken": token, "proof": holder.proof("GET", &htu, Some(&token)) });
    driver.send(Message::Text(auth.to_string().into())).await;
    // A tunnel takes its messages in order, so once the store holds a port announced after the renewal, the
    // renewal was judged at the clock its proof was made at.
    static PORTS: std::sync::atomic::AtomicU16 = std::sync::atomic::AtomicU16::new(8080);
    let port = PORTS.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    let announced = json!({ "type": "ports", "ports": [{ "name": "http", "port": port, "hosts": [] }] });
    driver.send(Message::Text(announced.to_string().into())).await;
    let deadline = tokio::time::Instant::now() + WAIT;
    loop {
        let ports: String = in_read!(&running.host.store, tx => {
            tx.get("SELECT ports_json FROM shares WHERE id = ?", values![id]).await?.unwrap().take("ports_json")
        })
        .unwrap();
        if serde_json::from_str::<Value>(&ports).unwrap()[0]["port"] == port {
            break;
        }
        assert!(tokio::time::Instant::now() < deadline, "the relay took no ports after the renewal: {ports}");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    running.forward(step_ms);
}

#[tokio::test]
async fn a_share_held_across_nonce_windows_keeps_its_one_tunnel() {
    let (running, agent) = started(Vec::new()).await;
    let relay = RelayUnderTest::start(&running, agent.target_id()).await;
    let ana = Holder::of(&running, "ana@example.com").await;
    let id = share(&ana, "shop").await;
    let host = format!("{id}.{BASE}");
    let mut driver = Driver { socket: tunnel(relay.upstream, &id, &ana).await, queued: VecDeque::new() };
    driver.send(Message::Text(r#"{"type":"hello","epoch":null}"#.into())).await;
    assert_eq!(driver.next().await, Message::Text(r#"{"type":"hello","epoch":1}"#.into()));
    let mut sent = Vec::new();
    for _ in 0..4 {
        let message = driver.next().await;
        let Message::Text(text) = message else { panic!("{message:?} instead of a nonce") };
        let nonce = serde_json::from_str::<Value>(text.as_str()).unwrap();
        assert_eq!(nonce["type"], "nonce");
        sent.push(nonce["nonce"].as_str().unwrap().to_owned());
        if sent.len() == 4 {
            break;
        }
        driver.take_binaries().await;
        // A run presents the newest nonce it was given.
        ana.set_nonce(sent.last().cloned());
        rotate_window(&running, &ana, &mut driver, &host, &id).await;
    }
    sent.dedup();
    assert_eq!(sent.len(), 4, "one nonce per window");
    // The newest one is what a renewal presents, and the tunnel is the one it was, at its first epoch.
    ana.set_nonce(sent.last().cloned());
    let (token, htu) = (ana.access_token(), format!("https://{host}/v1/shares/{id}/tunnel"));
    let auth = json!({ "type": "auth", "accessToken": token, "proof": ana.proof("GET", &htu, Some(&token)) });
    driver.send(Message::Text(auth.to_string().into())).await;
    driver.expect_open().await;
}

#[tokio::test]
async fn a_frame_over_the_bound_closes_4400_from_its_header_alone() {
    let (running, agent) = started(Vec::new()).await;
    let relay = RelayUnderTest::start(&running, agent.target_id()).await;
    let ana = Holder::of(&running, "ana@example.com").await;
    let id = share(&ana, "shop").await;
    let mut driver = Driver { socket: tunnel(relay.upstream, &id, &ana).await, queued: VecDeque::new() };
    driver.send(Message::Text(r#"{"type":"hello","epoch":null}"#.into())).await;
    assert_eq!(driver.next().await, Message::Text(r#"{"type":"hello","epoch":1}"#.into()));
    let Message::Text(_) = driver.next().await else { panic!("no nonce") };
    // A masked binary frame announcing 1 GiB, and none of its payload: only its header is ever sent.
    let mut header = vec![0x82, 0x80 | 127];
    header.extend_from_slice(&(1u64 << 30).to_be_bytes());
    header.extend_from_slice(&[1, 2, 3, 4]);
    driver.socket.get_mut().write_all(&header).await.unwrap();
    driver.expect_close(4400).await;
}

/// A shared run: the client's half of a tunnel, its HTTP/2 server answering each stream with what it was asked.
struct SharedRun {
    control: mpsc::Sender<Message>,
    closed: oneshot::Receiver<Option<u16>>,
    epoch: i64,
}

impl SharedRun {
    async fn start(mut socket: WebSocketStream<TcpStream>, presented: Option<i64>) -> Result<Self, Option<u16>> {
        socket.send(Message::Text(json!({ "type": "hello", "epoch": presented }).to_string().into())).await.unwrap();
        let epoch = loop {
            match tokio::time::timeout(WAIT, socket.next()).await.expect("an answer").expect("the tunnel open").unwrap() {
                Message::Text(answer) => break serde_json::from_str::<Value>(answer.as_str()).unwrap()["epoch"].as_i64().unwrap(),
                Message::Close(frame) => return Err(frame.map(|frame| u16::from(frame.code))),
                _ => {}
            }
        };
        let (inside, outside) = tokio::io::duplex(64 * 1024);
        tokio::spawn(async move {
            let Ok(mut connection) = h2::server::Builder::new().enable_connect_protocol().handshake::<_, Bytes>(inside).await else {
                return;
            };
            while let Some(Ok((request, respond))) = connection.accept().await {
                tokio::spawn(answer_stream(request, respond));
            }
        });
        let (control, mut controls) = mpsc::channel::<Message>(4);
        let (closed_sender, closed) = oneshot::channel();
        tokio::spawn(async move {
            let (mut reading, mut writing) = tokio::io::split(outside);
            let mut piece = vec![0; 64 * 1024];
            loop {
                tokio::select! {
                    message = socket.next() => match message {
                        Some(Ok(Message::Binary(data))) => {
                            if writing.write_all(&data).await.is_err() {
                                return;
                            }
                        }
                        Some(Ok(Message::Close(frame))) => {
                            let _ = closed_sender.send(frame.map(|frame| u16::from(frame.code)));
                            return;
                        }
                        Some(Ok(_)) => {}
                        None | Some(Err(_)) => {
                            let _ = closed_sender.send(None);
                            return;
                        }
                    },
                    read = reading.read(&mut piece) => match read {
                        Ok(0) | Err(_) => {}
                        Ok(read) => {
                            let _ = socket.send(Message::Binary(Bytes::copy_from_slice(&piece[..read]))).await;
                        }
                    },
                    Some(message) = controls.recv() => {
                        let _ = socket.send(message).await;
                    }
                }
            }
        });
        Ok(Self { control, closed, epoch })
    }

    async fn ports(&self, ports: Value) {
        let message = json!({ "type": "ports", "ports": ports }).to_string();
        self.control.send(Message::Text(message.into())).await.unwrap();
    }

    async fn closed(self) -> Option<u16> {
        tokio::time::timeout(WAIT, self.closed).await.expect("a close").unwrap_or(None)
    }
}

/// A request is answered with its authority, port, method and path; a WebSocket is accepted and says `got` to
/// what it is sent.
async fn answer_stream(request: Request<h2::RecvStream>, mut respond: h2::server::SendResponse<Bytes>) {
    let (head, mut body) = request.into_parts();
    let port = head.headers.get("telo-share-port").map(|port| port.to_str().unwrap().to_owned()).unwrap_or_default();
    if head.method == Method::CONNECT {
        let Ok(mut sending) = respond.send_response(Response::new(()), false) else { return };
        while let Some(Ok(_)) = body.data().await {
            // An unmasked text frame: `got`.
            let _ = sending.send_data(Bytes::from_static(b"\x81\x03got"), false);
        }
        return;
    }
    let authority = head.uri.authority().map(|authority| authority.to_string()).unwrap_or_default();
    let path = head.uri.path_and_query().map(|path| path.to_string()).unwrap_or_default();
    let said = format!("{authority} {port} {} {path}", head.method);
    if let Ok(mut sending) = respond.send_response(Response::new(()), false) {
        let _ = sending.send_data(Bytes::from(said), true);
    }
}

/// A visitor's request at `host`, as the target's router hands it on.
async fn visit(upstream: SocketAddr, host: &str, path: &str) -> (u16, String) {
    let request = Request::get(format!("http://{upstream}{path}")).header("host", host).body(Body::empty()).unwrap();
    let answered = Client::of(&format!("http://{upstream}")).send(request).await;
    (answered.status, String::from_utf8(answered.bytes).unwrap())
}

/// Visits until the run answers, within the wait: its tunnel is routed once its HTTP/2 settings are read.
async fn visit_once_routed(upstream: SocketAddr, host: &str, path: &str) -> (u16, String) {
    let until = tokio::time::Instant::now() + WAIT;
    loop {
        let answered = visit(upstream, host, path).await;
        if answered.0 == 200 || tokio::time::Instant::now() > until {
            return answered;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

async fn step(agent: &mut FakeAgent) {
    tokio::time::timeout(WAIT, agent.poll()).await.expect("a poll").unwrap();
    agent.report().await.unwrap();
}

#[tokio::test]
async fn a_visitor_reaches_the_run_through_its_tunnel_at_each_host_it_routes() {
    let (running, mut agent) = started(Vec::new()).await;
    let relay = RelayUnderTest::start(&running, agent.target_id()).await;
    let ana = Holder::of(&running, "ana@example.com").await;
    let id = share(&ana, "shop").await;
    let (own, admin) = (format!("8080-{id}.{BASE}"), format!("admin--8080-{id}.{BASE}"));
    assert_eq!(visit(relay.upstream, &own, "/").await, (503, "This share is not connected.".to_owned()));

    // A proof with no nonce is answered before the switch, with the nonce to make it again.
    ana.set_nonce(None);
    let refused = upgrade(relay.upstream, &id, &format!("{id}.{BASE}"), &ana).await.unwrap_err();
    ana.set_nonce(nonce_of(&refused));
    let run = SharedRun::start(tunnel(relay.upstream, &id, &ana).await, None).await.unwrap();
    assert_eq!(run.epoch, 1);
    run.ports(json!([{ "name": "http", "port": 8080, "hosts": [admin] }])).await;

    let answered = visit_once_routed(relay.upstream, &own, "/orders?page=2").await;
    assert_eq!(answered, (200, format!("{own} 8080 GET /orders?page=2")));
    assert_eq!(visit(relay.upstream, &admin, "/").await, (200, format!("{admin} 8080 GET /")));
    assert_eq!(visit(relay.upstream, &format!("9090-{id}.{BASE}"), "/").await.0, 404);

    let mut request = format!("ws://{}/live", relay.upstream).into_client_request().unwrap();
    request.headers_mut().insert("host", admin.parse().unwrap());
    let (mut visitor, _) =
        tokio_tungstenite::client_async(request, TcpStream::connect(relay.upstream).await.unwrap()).await.unwrap();
    visitor.send(Message::Text("hi".into())).await.unwrap();
    let said = tokio::time::timeout(WAIT, visitor.next()).await.unwrap().unwrap().unwrap();
    assert_eq!(said, Message::Text("got".into()));

    // The target's agent leads every host the run announced to the relay.
    step(&mut agent).await;
    match agent.share(&id) {
        Some(DesiredShare::Present(present)) => {
            assert_eq!(present.upstream, relay.upstream.to_string());
            assert_eq!(present.hosts, [format!("{id}.{BASE}"), own, admin]);
        }
        other => panic!("{other:?}"),
    }
}

#[tokio::test]
async fn a_second_run_of_a_share_takes_it_over_and_the_first_cannot_come_back() {
    let (running, agent) = started(Vec::new()).await;
    let relay = RelayUnderTest::start(&running, agent.target_id()).await;
    let ana = Holder::of(&running, "ana@example.com").await;
    let id = share(&ana, "shop").await;
    let first = SharedRun::start(tunnel(relay.upstream, &id, &ana).await, None).await.unwrap();
    let second = SharedRun::start(tunnel(relay.upstream, &id, &ana).await, None).await.unwrap();
    assert_eq!((first.epoch, second.epoch), (1, 2));
    assert_eq!(first.closed().await, Some(4409));
    let again = SharedRun::start(tunnel(relay.upstream, &id, &ana).await, Some(1)).await;
    assert_eq!(again.err(), Some(Some(4409)));
}

/// The shares' round, once no other holder has its lease.
async fn tended(running: &Running) {
    for _ in 0..200 {
        let held = in_read!(&running.host.store, tx => {
            tx.exists("SELECT 1 AS found FROM leases WHERE name = 'shares' AND expires_at > ?", values![tx.now]).await
        })
        .unwrap();
        if !held {
            return tend(&running.host, "a test").await.unwrap();
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("the shares' lease stayed held");
}

#[tokio::test]
async fn a_share_on_a_relay_that_went_is_led_to_another_and_its_run_reconnects_there() {
    let (running, mut agent) = started(Vec::new()).await;
    let target = agent.target_id().to_owned();
    let gone = RelayUnderTest::start(&running, &target).await;
    let ana = Holder::of(&running, "ana@example.com").await;
    let id = share(&ana, "shop").await;
    let run = SharedRun::start(tunnel(gone.upstream, &id, &ana).await, None).await.unwrap();
    gone.kill();
    drop(run);
    let other = RelayUnderTest::start(&running, &target).await;
    running.forward(SHARE_LEASE + SECOND);
    // The other relay renews on the moved clock; the one that went does not.
    tokio::time::sleep(Duration::from_millis(400)).await;
    tended(&running).await;
    step(&mut agent).await;
    let Some(DesiredShare::Present(present)) = agent.share(&id) else { panic!("{:?}", agent.share(&id)) };
    assert_eq!(present.upstream, other.upstream.to_string());
    let back = SharedRun::start(tunnel(other.upstream, &id, &ana).await, Some(1)).await.unwrap();
    assert_eq!(back.epoch, 1);
}

#[tokio::test]
async fn an_owner_past_its_connected_shares_closes_4429_and_a_full_relay_4503() {
    let (running, agent) = started(vec![("TELO_CONTROL_PLANE_MAX_CONNECTED_SHARES_PER_OWNER", "1".into())]).await;
    let target = agent.target_id().to_owned();
    let relay = RelayUnderTest::start(&running, &target).await;
    let ana = Holder::of(&running, "ana@example.com").await;
    let (one, two) = (share(&ana, "one").await, share(&ana, "two").await);
    let _held = SharedRun::start(tunnel(relay.upstream, &one, &ana).await, None).await.unwrap();
    let refused = SharedRun::start(tunnel(relay.upstream, &two, &ana).await, None).await;
    assert_eq!(refused.err(), Some(Some(4429)));

    // Another account's share, on a relay holding as many tunnels as one may.
    let bo = Holder::of(&running, "bo@example.com").await;
    let three = share(&bo, "three").await;
    let fill = "INSERT INTO shares (id, owner_id, name, application, target_id, base_domain, epoch, connected_at, \
                lease_expires_at, relay_id, ports_json, routes_json, created_at) \
                VALUES (?, ?, ?, 'Full', ?, ?, 1, ?, ?, ?, '[]', '[]', ?)";
    in_write!(&running.host.store, tx => {
        for at in 0..telo_control_plane::bounds::TUNNELS_PER_RELAY {
            let id = format!("full{at:08}");
            let until = tx.now + 60 * SECOND;
            tx.run(fill, values![&id, &ana.account, &id, &target, BASE, tx.now, until, &relay.id, tx.now]).await?;
        }
        Ok(())
    })
    .unwrap();
    let full = SharedRun::start(tunnel(relay.upstream, &three, &bo).await, None).await;
    assert_eq!(full.err(), Some(Some(4503)));
}

#[tokio::test]
async fn a_relay_waits_for_serve_to_bring_the_store_to_its_schema_and_refuses_a_newer_one() {
    let running = Running::sqlite().await;
    let config = Options::default().config(&running.address, &running.state);
    let settings = store_settings(&config, None).unwrap();
    let schema = |version: i64, add: bool| {
        let store = &running.host.store;
        async move {
            match add {
                true => in_write!(store, tx => tx.run("INSERT INTO schema_migrations (version, applied_at) VALUES (?, 0)", values![version]).await),
                false => in_write!(store, tx => tx.run("DELETE FROM schema_migrations WHERE version = ?", values![version]).await),
            }
            .unwrap();
        }
    };
    schema(SCHEMA_VERSION + 1, true).await;
    let refused = open_store_at_schema(&settings, Duration::from_secs(5), Duration::from_millis(20)).await.err().unwrap();
    let shown = refused.to_string();
    assert!(shown.contains(&format!("schema {}", SCHEMA_VERSION + 1)) && shown.contains(&SCHEMA_VERSION.to_string()), "{shown}");
    schema(SCHEMA_VERSION + 1, false).await;

    // Behind: it waits, and opens once `serve` brought the store to its schema.
    let applied: i64 = in_read!(&running.host.store, tx => {
        tx.get("SELECT applied_at FROM schema_migrations WHERE version = ?", values![SCHEMA_VERSION]).await?.unwrap().take("applied_at")
    })
    .unwrap();
    schema(SCHEMA_VERSION, false).await;
    let waiting = tokio::spawn(async move { open_store_at_schema(&settings, Duration::from_secs(10), Duration::from_millis(20)).await });
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert!(!waiting.is_finished());
    in_write!(&running.host.store, tx => {
        tx.run("INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)", values![SCHEMA_VERSION, applied]).await
    })
    .unwrap();
    assert!(tokio::time::timeout(WAIT, waiting).await.unwrap().unwrap().is_ok());
}
