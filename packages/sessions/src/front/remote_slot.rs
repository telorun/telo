//! A slot that is an app container's supervisor, driven over the slot protocol
//! (`specs/supervisor-protocol.md` Part A): one WebSocket at `/v1/supervisor`,
//! reconnected and resumed from the last output seq it holds, every request
//! settled across a reconnect by asking again, and a loopback port of the
//! container reached through `/v1/port-forward`. The container's supervisor owns
//! the run's process. No Node twin — the crate runs where no runtime is (see the
//! crate README).

use std::io;
use std::sync::Arc;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt, DuplexStream};
use tokio::net::TcpStream;
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::{header, HeaderValue};
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::WebSocketStream;

use crate::front::protocol::SlotAddress;
use crate::front::slot::{AppSlot, Ask, Connecting, InspectStream, Reconciliation, SlotEvent};
use crate::log;
use crate::platform::process::ExitOutcome;
use crate::front::control::close_message as close_frame;
use crate::slot::protocol::{close_code, decode_output_frame, RunRequest, SupervisorMessage, GENERATION, PATH, PORT_FORWARD_PATH};

/// How long opening a connection, its upgrade included, may take.
const OPEN_WITHIN: Duration = Duration::from_secs(10);
/// How long the supervisor may take to answer `hello`.
const HELLO_WITHIN: Duration = Duration::from_secs(10);
const RECONNECT_FIRST: Duration = Duration::from_millis(200);
const RECONNECT_MOST: Duration = Duration::from_secs(5);
/// What a port forward holds between the WebSocket and its reader, each way.
const FORWARD_BUFFER: usize = 64 * 1024;

type Socket = WebSocketStream<TcpStream>;

enum Command {
    Run(RunRequest),
    Stop(String, u64),
    Resize(u16, u16),
    Stdin(Vec<u8>),
}

/// An app container's supervisor as a slot. Dropping it sends what was asked
/// of it while connected, then ends its connection; the run goes on.
pub struct RemoteSlot {
    slot: SlotAddress,
    commands: mpsc::UnboundedSender<Command>,
}

impl RemoteSlot {
    /// Reports go to `events`, tagged with `key`.
    pub fn start<K: Clone + Send + 'static>(key: K, slot: SlotAddress, events: mpsc::UnboundedSender<(K, SlotEvent)>) -> Arc<RemoteSlot> {
        let (commands, received) = mpsc::unbounded_channel();
        let driver = Driver { slot: slot.clone(), key, events, reconciliation: Reconciliation::default(), last_seq: 0, base: 0, instance: None };
        tokio::spawn(driver.drive(received));
        Arc::new(RemoteSlot { slot, commands })
    }

    fn send(&self, command: Command) {
        // Refused only once the driver ended for good, which reported why.
        let _ = self.commands.send(command);
    }
}

impl AppSlot for RemoteSlot {
    fn run(&self, request: RunRequest) {
        self.send(Command::Run(request));
    }

    fn stop(&self, run_id: &str, grace_ms: u64) {
        self.send(Command::Stop(run_id.to_string(), grace_ms));
    }

    fn resize(&self, cols: u16, rows: u16) {
        self.send(Command::Resize(cols, rows));
    }

    fn stdin(&self, bytes: Vec<u8>) {
        self.send(Command::Stdin(bytes));
    }

    fn connect(&self, port: u16) -> Connecting {
        let slot = self.slot.clone();
        Box::pin(async move {
            let socket = open(&slot, &format!("{PORT_FORWARD_PATH}?port={port}")).await?;
            let (ours, theirs) = tokio::io::duplex(FORWARD_BUFFER);
            tokio::spawn(forward(socket, theirs));
            Ok(Box::new(ours) as Box<dyn InspectStream>)
        })
    }

    /// The container's supervisor reaps its own runs.
    fn child_exited(&self, pid: u32, outcome: &ExitOutcome) {
        let _ = (pid, outcome);
    }
}

/// How one connection ended.
enum End {
    /// The slot was dropped.
    Released,
    /// Reconnect after a pause; `true` when it had attached.
    Dropped(String, bool),
    /// Reconnect at once, from no seq: another supervisor process answered.
    Restarted,
    /// Never reconnect.
    Terminated(String),
}

struct Driver<K> {
    slot: SlotAddress,
    key: K,
    events: mpsc::UnboundedSender<(K, SlotEvent)>,
    reconciliation: Reconciliation,
    /// The last output seq held from the current supervisor process.
    last_seq: u32,
    /// Added to its seqs, so they grow across supervisor processes.
    base: u32,
    instance: Option<String>,
}

impl<K: Clone> Driver<K> {
    async fn drive(mut self, mut commands: mpsc::UnboundedReceiver<Command>) {
        let mut delay = RECONNECT_FIRST;
        loop {
            let end = match open(&self.slot, PATH).await {
                Ok(socket) => self.connection(socket, &mut commands).await,
                Err(error) => End::Dropped(format!("cannot connect: {error}"), false),
            };
            match end {
                End::Released => return,
                End::Restarted => delay = RECONNECT_FIRST,
                End::Dropped(why, attached) => {
                    if attached {
                        delay = RECONNECT_FIRST;
                    }
                    log::warn(&format!("the slot at {}: {why}; connecting again in {} ms", self.slot.address, delay.as_millis()));
                    if !self.wait(delay, &mut commands).await {
                        return;
                    }
                    delay = (delay * 2).min(RECONNECT_MOST);
                }
                End::Terminated(why) => return self.terminated(why, commands).await,
            }
        }
    }

    fn report(&self, message: SupervisorMessage) -> bool {
        self.events.send((self.key.clone(), SlotEvent::Message(message))).is_ok()
    }

    /// Keeps what is asked while there is no connection; `false` once the slot is dropped.
    async fn wait(&mut self, delay: Duration, commands: &mut mpsc::UnboundedReceiver<Command>) -> bool {
        let pause = tokio::time::sleep(delay);
        tokio::pin!(pause);
        loop {
            tokio::select! {
                _ = &mut pause => return true,
                command = commands.recv() => match command {
                    None => return false,
                    Some(Command::Run(request)) => self.reconciliation.asked(&request),
                    Some(Command::Stop(run_id, grace)) => self.reconciliation.stopping(&run_id, grace),
                    // A terminal's size and keystrokes are its live connection's.
                    Some(Command::Resize(..) | Command::Stdin(_)) => {}
                },
            }
        }
    }

    /// Ended for good: every run it held is reported failed, and so is every one asked after.
    async fn terminated(mut self, why: String, mut commands: mpsc::UnboundedReceiver<Command>) {
        log::error(&format!("the slot at {}: {why}; it is driven no more", self.slot.address));
        let reason = format!("the app's slot cannot be driven: {why}");
        for run_id in self.reconciliation.lost() {
            if !self.report(SupervisorMessage::Failed { run_id, reason: reason.clone() }) {
                return;
            }
        }
        while let Some(command) = commands.recv().await {
            let run_id = match command {
                Command::Run(request) => request.run_id,
                Command::Stop(run_id, _) => run_id,
                Command::Resize(..) | Command::Stdin(_) => continue,
            };
            if !self.report(SupervisorMessage::Failed { run_id, reason: reason.clone() }) {
                return;
            }
        }
    }

    async fn connection(&mut self, socket: Socket, commands: &mut mpsc::UnboundedReceiver<Command>) -> End {
        let (mut sink, mut source) = socket.split();
        let hello = json!({ "type": "hello", "generation": GENERATION, "lastSeq": self.last_seq }).to_string();
        if let Err(error) = sink.send(Message::Text(hello.into())).await {
            return End::Dropped(format!("its connection failed: {error}"), false);
        }
        let first = match tokio::time::timeout(HELLO_WITHIN, source.next()).await {
            Err(_) => return End::Dropped("no hello in time".into(), false),
            Ok(next) => next,
        };
        let (instance, state, run_id) = match first {
            Some(Ok(Message::Text(text))) => match read(&text) {
                Ok(SupervisorMessage::Hello { instance, state, run_id, .. }) => (instance, state, run_id),
                Ok(_) => return refuse(&mut sink, close_code::PROTOCOL_ERROR, "it spoke before its hello").await,
                Err((code, why)) => return refuse(&mut sink, code, &why).await,
            },
            Some(Ok(Message::Close(frame))) => return closed(frame.map(|frame| (u16::from(frame.code), frame.reason.to_string())), false),
            Some(Ok(_)) => return refuse(&mut sink, close_code::PROTOCOL_ERROR, "its first message is no hello").await,
            Some(Err(error)) => return End::Dropped(format!("its connection failed: {error}"), false),
            None => return End::Dropped("it ended the connection before its hello".into(), false),
        };
        if let Some(known) = self.instance.as_ref().filter(|known| **known != instance) {
            log::warn(&format!("the slot at {}: supervisor {instance} answered where {known} ran; its run is gone", self.slot.address));
            if let Some(run_id) = self.reconciliation.forget_live() {
                let reason = "the app container's supervisor restarted; its run is gone".to_string();
                if !self.report(SupervisorMessage::Failed { run_id, reason }) {
                    return End::Released;
                }
            }
            let Some(base) = self.base.checked_add(self.last_seq) else {
                return End::Terminated("its output seqs exhausted 32 bits across restarts".into());
            };
            (self.base, self.last_seq, self.instance) = (base, 0, Some(instance));
            let _ = sink.send(close_frame(1000, "attaching again from the new supervisor's first frame")).await;
            return End::Restarted;
        }
        self.instance = Some(instance);
        let (report, asks) = self.reconciliation.attached(state, run_id.as_deref());
        if let Some(report) = report {
            if !self.report(report) {
                return End::Released;
            }
        }
        for ask in asks {
            let message = match ask {
                Ask::Run(request) => run_message(&request),
                Ask::Stop(run_id, grace) => json!({ "type": "stop", "runId": run_id, "graceMs": grace }),
            };
            if let Err(error) = sink.send(Message::Text(message.to_string().into())).await {
                return End::Dropped(format!("its connection failed: {error}"), true);
            }
        }
        loop {
            tokio::select! {
                biased;
                command = commands.recv() => {
                    let Some(command) = command else {
                        let _ = sink.send(close_frame(1000, "the front let the slot go")).await;
                        return End::Released;
                    };
                    let message = match command {
                        Command::Run(request) => {
                            self.reconciliation.asked(&request);
                            Message::Text(run_message(&request).to_string().into())
                        }
                        Command::Stop(run_id, grace) => {
                            self.reconciliation.stopping(&run_id, grace);
                            Message::Text(json!({ "type": "stop", "runId": run_id, "graceMs": grace }).to_string().into())
                        }
                        Command::Resize(cols, rows) => Message::Text(json!({ "type": "resize", "cols": cols, "rows": rows }).to_string().into()),
                        Command::Stdin(bytes) => Message::Binary(bytes.into()),
                    };
                    if let Err(error) = sink.send(message).await {
                        return End::Dropped(format!("its connection failed: {error}"), true);
                    }
                }
                next = source.next() => match next {
                    Some(Ok(Message::Text(text))) => match read(&text) {
                        Ok(SupervisorMessage::Hello { .. }) => return refuse(&mut sink, close_code::PROTOCOL_ERROR, "it said hello twice").await,
                        Ok(message) => {
                            self.reconciliation.observed(&message);
                            if !self.report(message) {
                                return End::Released;
                            }
                        }
                        Err((code, why)) => return refuse(&mut sink, code, &why).await,
                    },
                    Some(Ok(Message::Binary(frame))) => match self.renumbered(frame.to_vec()) {
                        Ok(None) => {}
                        Ok(Some(frame)) => {
                            if self.events.send((self.key.clone(), SlotEvent::Output(frame))).is_err() {
                                return End::Released;
                            }
                        }
                        Err((code, why)) => return refuse(&mut sink, code, &why).await,
                    },
                    Some(Ok(Message::Close(frame))) => return closed(frame.map(|frame| (u16::from(frame.code), frame.reason.to_string())), true),
                    Some(Ok(_)) => {}
                    Some(Err(error)) => return End::Dropped(format!("its connection failed: {error}"), true),
                    None => return End::Dropped("it ended the connection".into(), true),
                },
            }
        }
    }

    /// The frame with its seq moved past every earlier supervisor process's, or
    /// `None` for one already held.
    fn renumbered(&mut self, mut frame: Vec<u8>) -> Result<Option<Vec<u8>>, (u16, String)> {
        let (seq, _, _) = decode_output_frame(&frame).map_err(|error| (close_code::PROTOCOL_ERROR, format!("a malformed output frame: {error}")))?;
        if seq <= self.last_seq {
            return Ok(None);
        }
        self.last_seq = seq;
        if self.base > 0 {
            let moved = self.base.checked_add(seq).ok_or((1000, "its output seqs exhausted 32 bits across restarts".to_string()))?;
            frame[..4].copy_from_slice(&moved.to_be_bytes());
        }
        Ok(Some(frame))
    }
}

/// A supervisor message read strictly: a `hello` of another generation is
/// judged before anything else (`4426`), anything malformed is `4400`.
fn read(text: &str) -> Result<SupervisorMessage, (u16, String)> {
    let value: Value = serde_json::from_str(text).map_err(|error| (close_code::PROTOCOL_ERROR, format!("it sent no JSON: {error}")))?;
    if value.get("type").and_then(Value::as_str) == Some("hello") && value.get("generation").and_then(Value::as_u64) != Some(GENERATION) {
        return Err((close_code::GENERATION_MISMATCH, format!("it speaks generation {}, the front {GENERATION}", value.get("generation").unwrap_or(&Value::Null))));
    }
    serde_json::from_value(value).map_err(|error| (close_code::PROTOCOL_ERROR, format!("it sent a malformed message: {error}")))
}

fn run_message(request: &RunRequest) -> Value {
    let mut message = json!({ "type": "run", "runId": request.run_id, "argv": request.argv, "env": request.env, "cwd": request.cwd, "io": request.io });
    if let Some((cols, rows)) = request.size {
        message["cols"] = json!(cols);
        message["rows"] = json!(rows);
    }
    message
}

/// Closes the connection with `code` and ends the driver for good.
async fn refuse(sink: &mut futures_util::stream::SplitSink<Socket, Message>, code: u16, why: &str) -> End {
    let _ = sink.send(close_frame(code, why)).await;
    End::Terminated(why.to_string())
}

/// What the supervisor's close means: a credential, generation, takeover or
/// protocol refusal ends the driver; anything else is reconnected.
fn closed(frame: Option<(u16, String)>, attached: bool) -> End {
    let Some((code, reason)) = frame else { return End::Dropped("it closed the connection".into(), attached) };
    match code {
        close_code::TOKEN_MISSING | close_code::TOKEN_INVALID => End::Terminated(format!("it refused the token ({code}): {reason}")),
        close_code::GENERATION_MISMATCH => End::Terminated(format!("it speaks another generation ({code}): {reason}")),
        close_code::SUPERSEDED => End::Terminated(format!("another connection took it over ({code})")),
        close_code::PROTOCOL_ERROR => End::Terminated(format!("it refused a message ({code}): {reason}")),
        _ => End::Dropped(format!("it closed the connection ({code}): {reason}"), attached),
    }
}

/// A WebSocket to the slot's listener at `path`, under its bearer token.
async fn open(slot: &SlotAddress, path: &str) -> io::Result<Socket> {
    let opening = async {
        let stream = TcpStream::connect(slot.address.as_str()).await?;
        let mut request = format!("ws://{}{path}", slot.address).into_client_request().map_err(io::Error::other)?;
        let authorization = HeaderValue::from_str(&format!("Bearer {}", slot.token)).map_err(|_| io::Error::other("the slot's token is no header value"))?;
        request.headers_mut().insert(header::AUTHORIZATION, authorization);
        let (socket, _) = tokio_tungstenite::client_async(request, stream).await.map_err(io::Error::other)?;
        Ok(socket)
    };
    tokio::time::timeout(OPEN_WITHIN, opening).await.map_err(|_| io::Error::new(io::ErrorKind::TimedOut, "the upgrade did not complete in time"))?
}

/// Relays a port forward's binary frames to and from `pipe`. A WebSocket has
/// no half-close, so either side ending ends both.
async fn forward(socket: Socket, pipe: DuplexStream) {
    let (mut sink, mut source) = socket.split();
    let (mut from_pipe, mut to_pipe) = tokio::io::split(pipe);
    let inbound = async {
        while let Some(message) = source.next().await {
            match message {
                Ok(Message::Binary(bytes)) => {
                    if to_pipe.write_all(&bytes).await.is_err() {
                        return;
                    }
                }
                Ok(Message::Close(frame)) => {
                    if let Some(frame) = frame.filter(|frame| u16::from(frame.code) != 1000) {
                        log::info(&format!("a port forward closed {}: {}", u16::from(frame.code), frame.reason));
                    }
                    break;
                }
                Ok(Message::Text(_)) => {
                    log::warn("a port forward carried a text frame; it is ended");
                    break;
                }
                Ok(_) => {}
                Err(_) => break,
            }
        }
        let _ = to_pipe.shutdown().await;
    };
    let outbound = async {
        let mut buffer = vec![0u8; FORWARD_BUFFER];
        loop {
            match from_pipe.read(&mut buffer).await {
                Ok(0) | Err(_) => {
                    let _ = sink.send(close_frame(1000, "the front ended the forward")).await;
                    return;
                }
                Ok(read) => {
                    if sink.send(Message::Binary(buffer[..read].to_vec().into())).await.is_err() {
                        return;
                    }
                }
            }
        }
    };
    tokio::select! {
        _ = inbound => {}
        _ = outbound => {}
    }
}
