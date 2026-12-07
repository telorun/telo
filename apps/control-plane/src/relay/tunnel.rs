//! One share tunnel the relay holds (`telo-share-2`), from its upgrade to its close: the credential, the fence, the
//! HTTP/2 connection the relay is the client of, the ports it routes, keepalive and re-authentication.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use bytes::Bytes;
use futures_util::stream::{SplitSink, SplitStream};
use futures_util::{SinkExt, StreamExt};
use telorun_http_transport::http::header::{HeaderValue, CONNECTION};
use telorun_http_transport::http::{HeaderMap, Request, Response};
use telorun_http_transport::{Body, IncomingBody, Upgrade, Upgraded};
use tokio::io::{AsyncReadExt, AsyncWriteExt, DuplexStream, ReadHalf, WriteHalf};
use tokio::sync::{mpsc, oneshot};
use tokio::time::Instant;
use tokio_tungstenite::tungstenite::error::{CapacityError, Error as WsError};
use tokio_tungstenite::tungstenite::handshake::derive_accept_key;
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
use tokio_tungstenite::tungstenite::protocol::{CloseFrame, Role, WebSocketConfig};
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::WebSocketStream;

use super::byte_rate::ByteRate;
use super::control::{read_client_message, relay_hello, relay_nonce, AnnouncedPort, ClientMessage};
use super::hosts::tunnel_host_share;
use super::visitors::{answer, no_share_here, Route};
use super::{Command, RelayHost};
use crate::bounds::{TUNNEL_BINARY_MESSAGE_BYTES, TUNNEL_TEXT_MESSAGE_BYTES, VISITOR_STREAMS_PER_TUNNEL};
use crate::error::Failure;
use crate::identity::access_tokens::{account_caller, Presented};
use crate::identity::dpop::Nonces;
use crate::model::addresses::listener_of_target;
use crate::model::shares::{
    connect, ports_problem, register_relay, share_by_id, take_ports, Connect, Connected, PortsTaken, SharedPort,
};
use crate::protocol::message::{header, Challenge, Outgoing};
use crate::{in_read, in_write};

/// The WebSocket subprotocol naming tunnel generation 2, the one this relay speaks.
pub const SUBPROTOCOL: &str = "telo-share-2";
/// What the in-memory pipe between the WebSocket and HTTP/2 holds each way, and what one binary message carries.
const PIPE_BYTES: usize = 64 * 1024;

const PROTOCOL_ERROR: u16 = 4400;
const CREDENTIAL_REFUSED: u16 = 4401;
const SHARE_GONE: u16 = 4404;
const TIMED_OUT: u16 = 4408;
const SUPERSEDED: u16 = 4409;
const OWNER_LIMIT: u16 = 4429;
const RELAY_CAPACITY: u16 = 4503;

const GONE: &str = "no such share for this credential";
const TAKEN_OVER: &str = "another run of this share took it over";

/// The tunnel's credential, as the upgrade proved it.
struct Admission {
    share_id: String,
    host: String,
    htu: String,
    account: String,
    expires_at: i64,
}

enum Verdict {
    Admitted(Admission),
    Close(u16, String),
}

/// Answers an upgrade at a tunnel's endpoint: `401` asking for a DPoP nonce before switching, otherwise `101` and
/// the tunnel, which closes at once with its code where the upgrade was refused.
pub async fn upgrade(relay: Arc<RelayHost>, mut request: Request<IncomingBody>, host: String, share: String) -> Response<Body> {
    let Some(upgrade) = Upgrade::requested(&mut request) else { return no_share_here() };
    let headers = request.headers();
    let is_websocket = header(headers, "upgrade").is_some_and(|value| value.eq_ignore_ascii_case("websocket"))
        && header(headers, "sec-websocket-version") == Some("13");
    let Some(key) = header(headers, "sec-websocket-key").filter(|_| is_websocket) else {
        return answer(400, "A share's tunnel is a WebSocket of version 13.", None);
    };
    let offered = headers
        .get_all("sec-websocket-protocol")
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(','))
        .any(|offered| offered.trim() == SUBPROTOCOL);
    let mut switched = HeaderMap::new();
    switched.insert("upgrade", HeaderValue::from_static("websocket"));
    switched.insert(CONNECTION, HeaderValue::from_static("Upgrade"));
    if let Ok(accept) = HeaderValue::from_str(&derive_accept_key(key.as_bytes())) {
        switched.insert("sec-websocket-accept", accept);
    }
    if offered {
        switched.insert("sec-websocket-protocol", HeaderValue::from_static(SUBPROTOCOL));
    }
    let verdict = if !offered {
        Verdict::Close(PROTOCOL_ERROR, format!("this relay speaks {SUBPROTOCOL} alone"))
    } else if tunnel_host_share(&host) != Some(share.as_str()) {
        Verdict::Close(SHARE_GONE, GONE.to_owned())
    } else {
        match authenticate(&relay, headers, host, share).await {
            Ok(verdict) => verdict,
            Err(refused) => return refused,
        }
    };
    upgrade.accept(switched, move |socket| run(relay, socket, verdict))
}

/// The upgrade's credential, judged by the control plane's one verifier: `Err` is the `401` a proof without a nonce
/// that holds is answered before switching.
async fn authenticate(relay: &RelayHost, headers: &HeaderMap, host: String, share_id: String) -> Result<Verdict, Response<Body>> {
    let token = header(headers, "authorization")
        .and_then(|value| value.split_once(' '))
        .filter(|(scheme, _)| scheme.eq_ignore_ascii_case("dpop"))
        .map(|(_, token)| token.trim().to_owned());
    let Some(token) = token else {
        return Ok(Verdict::Close(CREDENTIAL_REFUSED, "the upgrade carries no DPoP access token".to_owned()));
    };
    // The tunnel's URL as the share's target writes it: its listener's scheme and port, the form `tunnelUrl` has.
    let target = relay.target_id.clone();
    let listener = match in_read!(&relay.store, tx => listener_of_target(&tx, &target).await) {
        Ok(listener) => listener,
        Err(failure) => {
            tracing::error!(error = %failure, "a share tunnel's listener could not be read");
            return Ok(Verdict::Close(1011, "the relay could not verify the credential".to_owned()));
        }
    };
    let htu = format!("{}/v1/shares/{share_id}/tunnel", listener.origin(&host));
    let proof = header(headers, "dpop").map(str::to_owned);
    match judge(relay, &htu, &token, proof.as_deref()).await {
        Judged::Account { account, expires_at } => {
            Ok(Verdict::Admitted(Admission { share_id, host, htu, account, expires_at }))
        }
        Judged::NonceRequired(refused) => Err(refused),
        Judged::Refused(why) => Ok(Verdict::Close(CREDENTIAL_REFUSED, why)),
        Judged::Failed => Ok(Verdict::Close(1011, "the relay could not verify the credential".to_owned())),
    }
}

enum Judged {
    Account { account: String, expires_at: i64 },
    NonceRequired(Response<Body>),
    Refused(String),
    Failed,
}

/// A token and its proof for the tunnel at `htu`, judged as the control plane judges `/runner/v1`.
async fn judge(relay: &RelayHost, htu: &str, token: &str, proof: Option<&str>) -> Judged {
    let presented = Presented { method: "GET", url: htu, token, proof };
    match account_caller(&relay.store, &relay.address, &relay.nonces, presented).await {
        Ok(caller) => Judged::Account { account: caller.principal.id, expires_at: caller.expires_at.unwrap_or(0) },
        Err(Failure::Refused(refusal)) if refusal.challenge_given().is_some_and(|given| given.contains("use_dpop_nonce")) => {
            Judged::NonceRequired(Outgoing::refusal(&refusal, Challenge::Dpop).into_response())
        }
        Err(Failure::Refused(refusal)) => {
            Judged::Refused(refusal.document().problem.detail.clone().unwrap_or_else(|| "the credential was refused".to_owned()))
        }
        Err(failure) => {
            tracing::error!(error = %failure, "a share tunnel's credential could not be verified");
            Judged::Failed
        }
    }
}

type Sink = SplitSink<WebSocketStream<Upgraded>, Message>;
type Stream = SplitStream<WebSocketStream<Upgraded>>;

async fn run(relay: Arc<RelayHost>, socket: Upgraded, verdict: Verdict) {
    let config = WebSocketConfig::default()
        .max_frame_size(Some(TUNNEL_BINARY_MESSAGE_BYTES))
        .max_message_size(Some(TUNNEL_BINARY_MESSAGE_BYTES));
    let (sink, stream) = WebSocketStream::from_raw_socket(socket, Role::Server, Some(config)).await.split();
    let (heard_sender, heard) = mpsc::channel(1);
    let (opened_sender, opened) = oneshot::channel();
    let seen = Arc::new(Seen::new());
    let rate = ByteRate::of(relay.shares.max_bytes_per_second);
    let reading = tokio::spawn(read(stream, heard_sender, opened, Arc::clone(&seen), rate));
    let (commands_sender, commands) = mpsc::unbounded_channel();
    let mut tunnel = Tunnel {
        serial: relay.next_serial(),
        relay,
        sink,
        heard,
        seen,
        opened: Some(opened_sender),
        commands_sender,
        commands,
        admission: None,
        epoch: None,
        route: None,
        base_domain: None,
        tasks: Tasks::default(),
        held: false,
        clean: false,
        nonce_window: None,
    };
    match verdict {
        Verdict::Close(code, reason) => tunnel.close(code, &reason).await,
        Verdict::Admitted(admission) => {
            tunnel.admission = Some(admission);
            tunnel.serve().await;
        }
    }
    reading.abort();
    tunnel.ended().await;
}

/// When the client was last heard from, and whether the relay is holding its bytes back (the fence, the byte
/// rate, a slow run), which is not silence.
struct Seen {
    at: Mutex<Instant>,
    holding: AtomicBool,
}

impl Seen {
    fn new() -> Self {
        Self { at: Mutex::new(Instant::now()), holding: AtomicBool::new(false) }
    }

    fn now(&self) {
        *self.at.lock().unwrap_or_else(PoisonError::into_inner) = Instant::now();
    }

    fn last(&self) -> Instant {
        if self.holding.load(Ordering::SeqCst) {
            return Instant::now();
        }
        *self.at.lock().unwrap_or_else(PoisonError::into_inner)
    }

    async fn holding<T>(&self, work: impl std::future::Future<Output = T>) -> T {
        self.holding.store(true, Ordering::SeqCst);
        let done = work.await;
        self.holding.store(false, Ordering::SeqCst);
        self.now();
        done
    }
}

/// What the reader tells the tunnel.
enum Heard {
    Text(String),
    /// The client closed, with its code.
    Closed(Option<u16>),
    /// A protocol error: the tunnel closes `4400`.
    Broken(String),
}

/// Reads the client's messages: control messages to the tunnel, one at a time; bytes of HTTP/2 straight into the
/// connection once the tunnel is open, as fast as the byte rate and the run let them. Nothing is read while the
/// fence is written: what the client sends meanwhile waits in its socket.
async fn read(
    mut stream: Stream,
    heard: mpsc::Sender<Heard>,
    opened: oneshot::Receiver<WriteHalf<DuplexStream>>,
    seen: Arc<Seen>,
    mut rate: Option<ByteRate>,
) {
    let (mut opened, mut inbound, mut closing) = (Some(opened), None::<WriteHalf<DuplexStream>>, false);
    loop {
        let next = stream.next().await;
        seen.now();
        let message = match next {
            None => {
                let _ = heard.send(Heard::Closed(None)).await;
                return;
            }
            Some(Err(WsError::Capacity(CapacityError::MessageTooLong { size, .. }))) => {
                let why = format!("a message of {size} bytes, over {TUNNEL_BINARY_MESSAGE_BYTES}");
                let _ = heard.send(Heard::Broken(why)).await;
                return;
            }
            Some(Err(WsError::Protocol(error))) => {
                let _ = heard.send(Heard::Broken(format!("WebSocket: {error}"))).await;
                return;
            }
            Some(Err(_)) => {
                let _ = heard.send(Heard::Closed(None)).await;
                return;
            }
            Some(Ok(message)) => message,
        };
        match message {
            Message::Text(text) if !closing => {
                if text.len() > TUNNEL_TEXT_MESSAGE_BYTES {
                    let why = format!("a text message of {} bytes, over {TUNNEL_TEXT_MESSAGE_BYTES}", text.len());
                    let _ = heard.send(Heard::Broken(why)).await;
                    return;
                }
                if seen.holding(heard.send(Heard::Text(text.as_str().to_owned()))).await.is_err() {
                    return;
                }
                if let Some(waiting) = opened.take() {
                    match seen.holding(waiting).await {
                        Ok(writer) => inbound = Some(writer),
                        Err(_) => closing = true,
                    }
                }
            }
            Message::Binary(data) if !closing => match &mut inbound {
                Some(writer) => {
                    if let Some(rate) = &mut rate {
                        seen.holding(rate.take(data.len())).await;
                    }
                    if seen.holding(writer.write_all(&data)).await.is_err() {
                        closing = true;
                    }
                }
                None => {
                    let _ = heard.send(Heard::Broken("a binary message before hello".to_owned())).await;
                    return;
                }
            },
            Message::Close(frame) => {
                let _ = heard.send(Heard::Closed(frame.map(|frame| u16::from(frame.code)))).await;
                return;
            }
            _ => {}
        }
    }
}

struct Tunnel {
    relay: Arc<RelayHost>,
    serial: u64,
    sink: Sink,
    heard: mpsc::Receiver<Heard>,
    seen: Arc<Seen>,
    opened: Option<oneshot::Sender<WriteHalf<DuplexStream>>>,
    commands_sender: mpsc::UnboundedSender<Command>,
    commands: mpsc::UnboundedReceiver<Command>,
    admission: Option<Admission>,
    epoch: Option<i64>,
    route: Option<Arc<Route>>,
    base_domain: Option<String>,
    tasks: Tasks,
    /// The relay holds the share's lease for this tunnel.
    held: bool,
    /// The client closed it.
    clean: bool,
    /// The DPoP nonce window of the nonce last sent.
    nonce_window: Option<i64>,
}

/// What the HTTP/2 connection's tasks tell the tunnel.
struct Http2 {
    outbound: mpsc::Receiver<Bytes>,
    ended: oneshot::Receiver<Result<(), h2::Error>>,
    routable: oneshot::Receiver<()>,
}

/// Tasks that end with their owner.
#[derive(Default)]
struct Tasks(Vec<tokio::task::JoinHandle<()>>);

impl Tasks {
    fn clear(&mut self) {
        for task in self.0.drain(..) {
            task.abort();
        }
    }
}

impl Drop for Tasks {
    fn drop(&mut self) {
        self.clear();
    }
}

/// The next of a receiver that may not be there yet; never, where it is not.
async fn received<T>(slot: &mut Option<mpsc::Receiver<T>>) -> Option<T> {
    match slot {
        Some(receiver) => receiver.recv().await,
        None => std::future::pending().await,
    }
}

/// What a one-shot that may not be there yet settles with, once; never again after.
async fn settled<T>(slot: &mut Option<oneshot::Receiver<T>>) -> Option<T> {
    let Some(receiver) = slot else { return std::future::pending().await };
    let value = receiver.await.ok();
    *slot = None;
    value
}

fn far() -> Instant {
    Instant::now() + Duration::from_secs(365 * 24 * 60 * 60)
}

impl Tunnel {
    fn admission(&self) -> &Admission {
        self.admission.as_ref().unwrap_or_else(|| unreachable!("a served tunnel is admitted"))
    }

    async fn serve(&mut self) {
        let (code, why) = self.until_closed().await;
        if code != 0 {
            self.close(code, &why).await;
        }
        self.tasks.clear();
    }

    /// Runs the tunnel; what it closes with, `0` when the client closed it or its socket broke.
    async fn until_closed(&mut self) -> (u16, String) {
        let timings = self.relay.timings.clone();
        let hello_by = Instant::now() + timings.hello;
        let mut ping = tokio::time::interval_at(Instant::now() + timings.ping, timings.ping);
        let mut nonce_check = tokio::time::interval(timings.nonce_check);
        let (mut outbound, mut ended, mut routable) = (None, None, None);
        let mut goaway_by: Option<(Instant, u16, &'static str)> = None;
        loop {
            let open = self.route.is_some();
            let silent_at = self.seen.last() + timings.silence;
            let expires_in = self.relay.until(self.admission().expires_at);
            tokio::select! {
                heard = self.heard.recv() => match heard {
                    None | Some(Heard::Closed(_)) => {
                        self.clean = matches!(heard, Some(Heard::Closed(Some(1000 | 1001))));
                        let _ = self.sink.close().await;
                        return (0, String::new());
                    }
                    Some(Heard::Broken(why)) => return (PROTOCOL_ERROR, why),
                    Some(Heard::Text(text)) => {
                        let message = match read_client_message(&text) {
                            Ok(message) => message,
                            Err(why) => return (PROTOCOL_ERROR, why),
                        };
                        match (message, open) {
                            (ClientMessage::Hello { epoch }, false) => match self.hello(epoch).await {
                                Ok(started) => {
                                    outbound = Some(started.outbound);
                                    ended = Some(started.ended);
                                    routable = Some(started.routable);
                                }
                                Err(closing) => return closing,
                            },
                            (ClientMessage::Hello { .. }, true) => return (PROTOCOL_ERROR, "a second hello".to_owned()),
                            (other, false) => {
                                let kind = if matches!(other, ClientMessage::Ports { .. }) { "ports" } else { "auth" };
                                return (PROTOCOL_ERROR, format!("'{kind}' before hello"));
                            }
                            (ClientMessage::Ports { ports }, true) => {
                                if let Err(closing) = self.ports(ports).await {
                                    return closing;
                                }
                            }
                            (ClientMessage::Auth { access_token, proof }, true) => {
                                if let Err(closing) = self.reauthenticate(&access_token, &proof).await {
                                    return closing;
                                }
                            }
                        }
                    }
                },
                Some(bytes) = received(&mut outbound) => {
                    if self.sink.send(Message::Binary(bytes)).await.is_err() {
                        return (0, String::new());
                    }
                }
                Some(()) = settled(&mut routable) => {
                    if goaway_by.is_none() {
                        if let Some(route) = &self.route {
                            self.relay.routable(&self.admission().share_id, self.serial, Arc::clone(route));
                        }
                    }
                }
                done = settled(&mut ended) => {
                    self.unroutable();
                    match (done, goaway_by) {
                        (_, Some((_, SUPERSEDED, why))) => {
                            self.flush(&mut outbound).await;
                            return (SUPERSEDED, why.to_owned());
                        }
                        (Some(Err(error)), _) if !error.is_io() && !(error.is_go_away() && error.is_remote()) => {
                            return (PROTOCOL_ERROR, format!("HTTP/2: {error}"));
                        }
                        // The client ended the connection: it closes the tunnel, or the grace does.
                        _ => {
                            goaway_by.get_or_insert((Instant::now() + timings.goaway_grace, 1000, "the HTTP/2 connection ended"));
                        }
                    }
                }
                Some(command) = self.commands.recv() => match command {
                    Command::Supersede if goaway_by.is_some_and(|(_, code, _)| code == SUPERSEDED) => {}
                    Command::Supersede if open && ended.is_some() => {
                        // GOAWAY once no visitor holds the connection, then `4409`.
                        self.held = false;
                        self.relay.superseded(&self.admission().share_id, self.serial);
                        self.unroutable();
                        goaway_by = Some((Instant::now() + timings.goaway_grace, SUPERSEDED, TAKEN_OVER));
                    }
                    Command::Supersede => return (SUPERSEDED, TAKEN_OVER.to_owned()),
                    Command::Gone => return (SHARE_GONE, "the share was deleted".to_owned()),
                    Command::Replaced => return (1001, "the run reconnected".to_owned()),
                    Command::Shutdown => return (1001, "the relay is shutting down".to_owned()),
                },
                _ = tokio::time::sleep_until(hello_by), if !open => {
                    return (TIMED_OUT, format!("no hello within {} s", timings.hello.as_secs()));
                }
                _ = nonce_check.tick(), if open => {
                    if self.nonce_window != Some(Nonces::window(self.relay.store.now())) && self.send_nonce().await.is_err() {
                        return (0, String::new());
                    }
                }
                _ = ping.tick() => {
                    if self.sink.send(Message::Ping(Bytes::new())).await.is_err() {
                        return (0, String::new());
                    }
                }
                _ = tokio::time::sleep_until(silent_at) => {
                    if self.seen.last() + timings.silence <= Instant::now() {
                        return (TIMED_OUT, format!("nothing received for {} s", timings.silence.as_secs()));
                    }
                }
                _ = tokio::time::sleep(expires_in), if open => {
                    if self.relay.until(self.admission().expires_at).is_zero() {
                        return (CREDENTIAL_REFUSED, "the newest access token expired".to_owned());
                    }
                }
                _ = tokio::time::sleep_until(goaway_by.map_or_else(far, |(at, _, _)| at)), if goaway_by.is_some() => {
                    let (_, code, why) = goaway_by.unwrap_or((Instant::now(), 1000, ""));
                    return (code, why.to_owned());
                }
            }
        }
    }

    /// What HTTP/2 wrote before its connection ended — its GOAWAY — sent on, within the close grace.
    async fn flush(&mut self, outbound: &mut Option<mpsc::Receiver<Bytes>>) {
        let Some(outbound) = outbound else { return };
        let until = Instant::now() + self.relay.timings.close_grace;
        while let Ok(Some(bytes)) = tokio::time::timeout_at(until, outbound.recv()).await {
            if self.sink.send(Message::Binary(bytes)).await.is_err() {
                return;
            }
        }
    }

    /// The fence: the share as the credential holds it, then the connect in one write; then `hello` and HTTP/2.
    async fn hello(&mut self, presented: Option<i64>) -> Result<Http2, (u16, String)> {
        let relay = Arc::clone(&self.relay);
        let (share_id, host, account) = {
            let admission = self.admission();
            (admission.share_id.clone(), admission.host.clone(), admission.account.clone())
        };
        let failed = |failure: Failure| {
            tracing::error!(share = share_id, error = %failure, "a share tunnel could not be connected");
            (1011, "the relay could not reach its store".to_owned())
        };
        let row = in_read!(&relay.store, tx => share_by_id(&tx, &share_id).await).map_err(failed)?;
        let Some(row) = row.filter(|row| row.owner_id == account && row.tunnel_host() == host) else {
            return Err((SHARE_GONE, GONE.to_owned()));
        };
        let mut connected = Connected::RelayUnknown;
        for _ in 0..2 {
            let asked = Connect { share_id: &share_id, epoch: presented, relay_id: &relay.relay_id };
            connected = in_write!(&relay.store, tx => connect(&tx, &relay.shares, &asked).await).map_err(failed)?;
            if connected != Connected::RelayUnknown {
                break;
            }
            // The relay's own lease lapsed: it registers again.
            let (upstream, target) = (relay.upstream, relay.target_id.clone());
            in_write!(&relay.store, tx => register_relay(&tx, upstream, &target).await).map_err(failed)?;
        }
        let epoch = match connected {
            Connected::Connected { epoch } => epoch,
            Connected::Gone => return Err((SHARE_GONE, GONE.to_owned())),
            Connected::Superseded => return Err((SUPERSEDED, TAKEN_OVER.to_owned())),
            Connected::OwnerLimit => return Err((OWNER_LIMIT, "the owner is at its connected-share limit".to_owned())),
            Connected::Capacity => return Err((RELAY_CAPACITY, "the relay is at its connected-share capacity".to_owned())),
            Connected::RelayUnknown => return Err((1011, "the relay could not register itself".to_owned())),
        };
        self.epoch = Some(epoch);
        if !relay.connected(&share_id, self.serial, epoch, self.commands_sender.clone()) {
            return Err((SUPERSEDED, TAKEN_OVER.to_owned()));
        }
        self.held = true;
        tracing::info!(share = share_id, epoch, "a share tunnel connected");
        if self.sink.send(Message::Text(relay_hello(epoch).into())).await.is_err() {
            return Err((1011, "the tunnel broke".to_owned()));
        }
        // Before the HTTP/2 preface, so the client's first proof after it carries the newest nonce.
        if self.send_nonce().await.is_err() {
            return Err((1011, "the tunnel broke".to_owned()));
        }
        let started = self.start_http2(row.base_domain).await;
        started.map_err(|error| (1011, format!("HTTP/2 could not start: {error}")))
    }

    /// The current DPoP nonce, as a control message; the client keeps the newest it was given.
    async fn send_nonce(&mut self) -> Result<(), ()> {
        let now = self.relay.store.now();
        let nonce = self.relay.nonces.current(now);
        self.nonce_window = Some(Nonces::window(now));
        self.sink.send(Message::Text(relay_nonce(&nonce).into())).await.map_err(|_| ())
    }

    async fn start_http2(&mut self, base_domain: String) -> Result<Http2, h2::Error> {
        let (inside, outside) = tokio::io::duplex(PIPE_BYTES);
        let (pipe_read, pipe_write) = tokio::io::split(outside);
        let (sender, mut connection) =
            h2::client::Builder::new().enable_push(false).handshake::<_, Bytes>(inside).await?;
        let ping_pong = connection.ping_pong();
        let (ended_sender, ended) = oneshot::channel();
        let (routable_sender, routable) = oneshot::channel();
        let (outbound_sender, outbound) = mpsc::channel(1);
        let rate = ByteRate::of(self.relay.shares.max_bytes_per_second);
        let streams = usize::try_from(VISITOR_STREAMS_PER_TUNNEL).unwrap_or(usize::MAX);
        self.route = Some(Arc::new(Route::new(sender, streams)));
        self.base_domain = Some(base_domain);
        self.tasks.0 = vec![
            tokio::spawn(async move {
                let _ = ended_sender.send(connection.await);
            }),
            tokio::spawn(pump_out(pipe_read, outbound_sender, rate)),
            // A ping answered is a SETTINGS read: extended CONNECT is known to be enabled or not.
            tokio::spawn(async move {
                if let Some(mut ping_pong) = ping_pong {
                    if ping_pong.ping(h2::Ping::opaque()).await.is_ok() {
                        let _ = routable_sender.send(());
                    }
                }
            }),
        ];
        if let Some(opened) = self.opened.take() {
            let _ = opened.send(pipe_write);
        }
        Ok(Http2 { outbound, ended, routable })
    }

    /// The ports the run shares and the secondary hosts announced for them, routed here and recorded on the share.
    async fn ports(&mut self, announced: Vec<AnnouncedPort>) -> Result<(), (u16, String)> {
        let (share_id, base) = (self.admission().share_id.clone(), self.base_domain.clone().unwrap_or_default());
        let mut by_port: Vec<SharedPort> = Vec::new();
        for entry in announced {
            match by_port.iter_mut().find(|shared| shared.port == entry.port) {
                Some(shared) => shared.hosts.extend(entry.hosts),
                None => by_port.push(SharedPort { port: entry.port, hosts: entry.hosts }),
            }
        }
        if let Some(problem) = ports_problem(&share_id, &base, &by_port) {
            return Err((PROTOCOL_ERROR, problem));
        }
        let mut hosts = HashMap::new();
        for shared in &by_port {
            hosts.insert(format!("{}-{share_id}.{base}", shared.port), shared.port);
            for host in &shared.hosts {
                hosts.insert(host.clone(), shared.port);
            }
        }
        let epoch = self.epoch.unwrap_or_default();
        let relay = Arc::clone(&self.relay);
        match in_write!(&relay.store, tx => take_ports(&tx, &share_id, epoch, &by_port).await) {
            Ok(PortsTaken::Recorded) => {
                if let Some(route) = &self.route {
                    route.set_hosts(hosts);
                }
                Ok(())
            }
            Ok(PortsTaken::Gone) => Err((SHARE_GONE, "the share was deleted".to_owned())),
            Ok(PortsTaken::Superseded) => {
                let _ = self.commands_sender.send(Command::Supersede);
                Ok(())
            }
            Err(failure) => {
                tracing::error!(share = share_id, error = %failure, "a share's ports could not be recorded; its hosts are routed as they were");
                Ok(())
            }
        }
    }

    /// A renewed credential, judged as the upgrade's was; the newest is the one whose expiry closes the tunnel.
    async fn reauthenticate(&mut self, token: &str, proof: &str) -> Result<(), (u16, String)> {
        let relay = Arc::clone(&self.relay);
        let (htu, account) = (self.admission().htu.clone(), self.admission().account.clone());
        match judge(&relay, &htu, token, Some(proof)).await {
            Judged::Account { account: renewed, expires_at } if renewed == account => {
                if let Some(admission) = &mut self.admission {
                    admission.expires_at = expires_at;
                }
                Ok(())
            }
            Judged::Account { .. } => Err((CREDENTIAL_REFUSED, "the renewed credential is another owner's".to_owned())),
            Judged::NonceRequired(_) => Err((CREDENTIAL_REFUSED, "the renewed proof's DPoP nonce no longer holds; the newest nonce the relay sent is the one to use".to_owned())),
            Judged::Refused(why) => Err((CREDENTIAL_REFUSED, why)),
            Judged::Failed => {
                tracing::warn!("a share tunnel's renewed credential could not be verified; it keeps the token it holds");
                Ok(())
            }
        }
    }

    fn unroutable(&self) {
        if let Some(route) = &self.route {
            route.let_go();
        }
        if let Some(admission) = &self.admission {
            self.relay.unroutable(&admission.share_id, self.serial);
        }
    }

    /// Closes with `code`, then waits a moment for the client's close.
    async fn close(&mut self, code: u16, reason: &str) {
        self.unroutable();
        // A reader still held at the fence goes on to read the client's close.
        self.opened.take();
        let frame = CloseFrame { code: CloseCode::from(code), reason: fit_close_reason(reason).into() };
        if self.sink.send(Message::Close(Some(frame))).await.is_err() {
            return;
        }
        let grace = self.relay.timings.close_grace;
        let _ = tokio::time::timeout(grace, async {
            while let Some(heard) = self.heard.recv().await {
                if matches!(heard, Heard::Closed(_) | Heard::Broken(_)) {
                    return;
                }
            }
        })
        .await;
    }

    /// It ended: the relay forgets it, and a clean close by the client ends its lease now.
    async fn ended(&mut self) {
        self.unroutable();
        let Some(admission) = &self.admission else { return };
        let held = self.relay.ended(&admission.share_id, self.serial) && self.held;
        tracing::info!(share = admission.share_id, epoch = self.epoch, clean = self.clean, "a share tunnel ended");
        if let (true, true, Some(epoch)) = (held, self.clean, self.epoch) {
            self.relay.release(&admission.share_id, epoch).await;
        }
    }
}

/// The HTTP/2 connection's bytes to the client, as binary messages, as fast as the byte rate lets them.
async fn pump_out(mut pipe: ReadHalf<DuplexStream>, outbound: mpsc::Sender<Bytes>, mut rate: Option<ByteRate>) {
    let mut piece = vec![0; PIPE_BYTES];
    loop {
        match pipe.read(&mut piece).await {
            Ok(0) | Err(_) => return,
            Ok(read) => {
                if let Some(rate) = &mut rate {
                    rate.take(read).await;
                }
                if outbound.send(Bytes::copy_from_slice(&piece[..read])).await.is_err() {
                    return;
                }
            }
        }
    }
}

/// A close frame's reason holds at most 123 bytes.
fn fit_close_reason(text: &str) -> String {
    let mut end = text.len().min(123);
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    text[..end].to_owned()
}
