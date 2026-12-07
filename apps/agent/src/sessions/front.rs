//! The agent's side of a session front's control connection (`packages/sessions/specs/supervisor-protocol.md`
//! Part B): one WebSocket at `/v1/front` under the front's bearer token, the front's `hello` judged by the
//! generations this agent speaks, then `attach`, and from then on what is wanted goes one way and the front's
//! events the other. No Node twin.

use std::net::SocketAddr;

use futures_util::stream::{SplitSink, SplitStream};
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Map, Value};
use tokio::net::TcpStream;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::WebSocketStream;

use super::SlotAt;
use crate::bounds::FRONT_CONNECT_WITHIN;

/// The front protocol generation of this agent's own release: the supervisor it is runs it.
pub const GENERATION: u64 = telo_sessions::front::protocol::GENERATION;
const PATH: &str = telo_sessions::front::protocol::PATH;

/// Whether this agent speaks a front's generation: its own release's and the one before.
pub fn speaks(front: u64, own: u64) -> bool {
    front == own || front.checked_add(1) == Some(own)
}

/// What a front says first.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Hello {
    pub generation: u64,
    pub features: Vec<String>,
    /// Random per front process.
    pub instance: String,
    pub expires_at: String,
    /// The last event seq it emitted.
    pub seq: u64,
    /// The apps it drives.
    pub apps: Vec<String>,
}

impl Hello {
    fn read(text: &str) -> Result<Self, String> {
        let value: Value = serde_json::from_str(text).map_err(|_| "its hello is no JSON".to_owned())?;
        let member = |name: &str| value.get(name).ok_or_else(|| format!("its hello has no {name}"));
        if value.get("type").and_then(Value::as_str) != Some("hello") {
            return Err("it said something other than hello first".to_owned());
        }
        let text = |name: &str| member(name)?.as_str().map(str::to_owned).ok_or_else(|| format!("its hello's {name} is no text"));
        let number = |name: &str| member(name)?.as_u64().ok_or_else(|| format!("its hello's {name} is no count"));
        let features = member("features")?
            .as_array()
            .map(|features| features.iter().filter_map(Value::as_str).map(str::to_owned).collect())
            .ok_or_else(|| "its hello's features are no list".to_owned())?;
        let instance = text("instance")?;
        if instance.len() != 32 || !instance.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f')) {
            return Err("its hello's instance is not 32 lowercase hex digits".to_owned());
        }
        let apps = member("apps")?
            .as_array()
            .map(|apps| apps.iter().filter_map(|app| app.get("app")?.as_str()).map(str::to_owned).collect())
            .ok_or_else(|| "its hello's apps are no list".to_owned())?;
        Ok(Self { generation: number("generation")?, features, instance, expires_at: text("expiresAt")?, seq: number("seq")?, apps })
    }
}

/// What a front sends after its `hello`.
#[derive(Debug, Clone, PartialEq)]
pub enum FromFront {
    Event { seq: u64, event: Map<String, Value> },
    /// An order it did not carry out; not an event, so neither kept nor replayed.
    Refused { app: String, run_id: Option<String>, code: String, message: String },
    /// The connection ended, with the close code where one came.
    Closed(Option<u16>),
}

fn read(text: &str) -> Result<FromFront, String> {
    let value: Value = serde_json::from_str(text).map_err(|_| "a message is no JSON".to_owned())?;
    let text_of = |name: &str| value.get(name).and_then(Value::as_str).map(str::to_owned);
    match value.get("type").and_then(Value::as_str) {
        Some("event") => {
            let seq = value.get("seq").and_then(Value::as_u64).ok_or("an event has no seq")?;
            let event = value.get("event").and_then(Value::as_object).cloned().ok_or("an event has no event")?;
            Ok(FromFront::Event { seq, event })
        }
        Some("refused") => Ok(FromFront::Refused {
            app: text_of("app").unwrap_or_default(),
            run_id: text_of("runId"),
            code: text_of("code").unwrap_or_default(),
            message: text_of("message").unwrap_or_default(),
        }),
        other => Err(format!("a message of type {other:?} is none a front sends")),
    }
}

type Socket = WebSocketStream<TcpStream>;

/// What is sent to a front.
pub struct Orders(SplitSink<Socket, Message>);

/// What a front sends.
pub struct Events(SplitStream<Socket>);

/// Connects with `token`, and reads the front's `hello`.
pub async fn connect(at: SocketAddr, token: &str) -> Result<(Hello, Orders, Events), String> {
    let connecting = async {
        let stream = TcpStream::connect(at).await.map_err(|error| format!("its control listener does not answer: {error}"))?;
        let mut request = format!("ws://{at}{PATH}").into_client_request().map_err(|error| error.to_string())?;
        let authorization = HeaderValue::from_str(&format!("Bearer {token}")).map_err(|error| error.to_string())?;
        request.headers_mut().insert("authorization", authorization);
        let (socket, _) =
            tokio_tungstenite::client_async(request, stream).await.map_err(|error| format!("it did not take the connection: {error}"))?;
        let (sink, mut source) = socket.split();
        let hello = loop {
            match source.next().await {
                Some(Ok(Message::Text(text))) => break Hello::read(&text)?,
                Some(Ok(Message::Close(frame))) => {
                    let code = frame.map(|frame| u16::from(frame.code));
                    return Err(format!("it closed the connection ({code:?}) before its hello"));
                }
                Some(Ok(_)) => continue,
                Some(Err(error)) => return Err(format!("its connection failed: {error}")),
                None => return Err("it ended the connection before its hello".to_owned()),
            }
        };
        Ok((hello, Orders(sink), Events(source)))
    };
    tokio::time::timeout(FRONT_CONNECT_WITHIN, connecting).await.map_err(|_| "it did not say hello in time".to_owned())?
}

impl Orders {
    async fn send(&mut self, message: Value) -> Result<(), String> {
        self.0.send(Message::Text(message.to_string().into())).await.map_err(|error| format!("the front's connection failed: {error}"))
    }

    pub async fn attach(&mut self, generation: u64, last_seq: u64) -> Result<(), String> {
        self.send(json!({ "type": "attach", "generation": generation, "lastSeq": last_seq })).await
    }

    /// The whole desired state, as [`desired`] writes it.
    pub async fn desired(&mut self, desired: &Value) -> Result<(), String> {
        self.send(desired.clone()).await
    }

    pub async fn run(&mut self, run: Value) -> Result<(), String> {
        self.send(run).await
    }

    pub async fn stop(&mut self, app: &str, run_id: &str, grace_ms: u64) -> Result<(), String> {
        self.send(json!({ "type": "stop", "app": app, "runId": run_id, "graceMs": grace_ms })).await
    }

    pub async fn reload(&mut self, app: &str) -> Result<(), String> {
        self.send(json!({ "type": "reload", "app": app })).await
    }

    pub async fn close(&mut self) {
        // A front whose connection drops stops nothing.
        drop(self.0.close().await);
    }
}

impl Events {
    /// The next thing the front says; `Closed` once the connection ended.
    pub async fn next(&mut self) -> Result<FromFront, String> {
        loop {
            match self.0.next().await {
                Some(Ok(Message::Text(text))) => return read(&text),
                Some(Ok(Message::Close(frame))) => return Ok(FromFront::Closed(frame.map(|frame| u16::from(frame.code)))),
                Some(Ok(Message::Binary(_))) => return Err("the front sent a binary frame".to_owned()),
                Some(Ok(_)) => continue,
                Some(Err(_)) | None => return Ok(FromFront::Closed(None)),
            }
        }
    }
}

/// An app of the desired state a front is sent.
pub struct DesiredApp<'a> {
    pub name: &'a str,
    pub entry: &'a str,
    pub command: Vec<String>,
    pub inspect_port: u16,
    /// Where its runs go when that is not the front's own process.
    pub slot: Option<SlotAt>,
}

/// The session agent of the desired state a front is sent: its whole environment in the clear.
pub struct DesiredAgent<'a> {
    pub name: &'a str,
    pub source: &'a str,
    /// The port it listens on in its slot, which the front tries.
    pub port: u16,
    pub command: Vec<String>,
    pub env: Map<String, Value>,
    pub slot: Option<SlotAt>,
}

/// The front's whole desired state.
pub struct DesiredFront<'a> {
    /// The generation the front speaks: one before the session agent says no `agent`.
    pub generation: u64,
    pub session_id: &'a str,
    pub owner: &'a str,
    pub origin: &'a str,
    pub issuer: &'a str,
    pub keys: &'a [Map<String, Value>],
    pub origins: &'a [String],
    pub reloads_per_minute: u32,
    pub apps: Vec<DesiredApp<'a>>,
    pub agent: Option<DesiredAgent<'a>>,
}

fn slot(slot: &SlotAt) -> Value {
    json!({ "address": slot.address.to_string(), "token": slot.token })
}

/// The desired state as the front's generation defines it: a generation-1 front is sent no slot and no agent.
pub fn desired(desired: &DesiredFront<'_>) -> Value {
    let later = desired.generation >= 2;
    let apps: Vec<Value> = desired
        .apps
        .iter()
        .map(|app| {
            let mut written = json!({ "name": app.name, "entry": app.entry, "command": app.command, "inspectPort": app.inspect_port });
            if let (true, Some(at)) = (later, &app.slot) {
                written["slot"] = slot(at);
            }
            written
        })
        .collect();
    let mut message = json!({
        "type": "desired",
        "sessionId": desired.session_id,
        "owner": desired.owner,
        "origin": desired.origin,
        "issuer": desired.issuer,
        "keys": desired.keys,
        "origins": desired.origins,
        "reloadsPerMinute": desired.reloads_per_minute,
        "apps": apps,
    });
    if later {
        message["agent"] = desired.agent.as_ref().map_or(Value::Null, |agent| {
            let mut written =
                json!({ "name": agent.name, "source": agent.source, "port": agent.port, "command": agent.command, "env": agent.env });
            if let Some(at) = &agent.slot {
                written["slot"] = slot(at);
            }
            written
        });
    }
    message
}

/// A run order: its environment in the clear, which the front alone is given.
pub fn run(app: &str, run_id: &str, env: &Map<String, Value>, tty: bool, size: Option<(u16, u16)>) -> Value {
    let mut run = json!({ "type": "run", "app": app, "runId": run_id, "env": env, "io": if tty { "tty" } else { "streams" } });
    if let Some((cols, rows)) = size {
        run["cols"] = json!(cols);
        run["rows"] = json!(rows);
    }
    run
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_front_of_this_release_or_the_one_before_is_spoken_to_and_one_two_behind_is_not() {
        assert!(speaks(3, 3) && speaks(2, 3));
        assert!(!speaks(1, 3) && !speaks(4, 3));
        assert!(speaks(GENERATION, GENERATION));
    }

    #[test]
    fn a_front_of_generation_one_is_sent_no_agent_and_no_slot_and_one_of_two_both() {
        let at = || Some(SlotAt { address: "10.214.0.3:61100".parse().unwrap(), token: "slot-token".to_owned() });
        let desired_of = |generation, agent: bool| {
            let app = DesiredApp { name: "shop", entry: "telo.yaml", command: vec!["telo".to_owned()], inspect_port: 61_010, slot: at() };
            let agent = agent.then(|| DesiredAgent {
                name: "assistant",
                source: "oci://ghcr.io/acme/assistant:1.0.0",
                port: 8790,
                command: vec!["telo".to_owned()],
                env: Map::from_iter([("PORT".to_owned(), json!("8790"))]),
                slot: at(),
            });
            desired(&DesiredFront {
                generation,
                session_id: "k3x9q2",
                owner: "u_7f2a",
                origin: "https://k3x9q2.apps.example.com",
                issuer: "https://telo.apps.example.com",
                keys: &[],
                origins: &[],
                reloads_per_minute: 60,
                apps: vec![app],
                agent,
            })
        };
        let first = desired_of(1, true);
        assert!(first.get("agent").is_none() && first["apps"][0].get("slot").is_none());
        assert_eq!(desired_of(2, false).get("agent"), Some(&Value::Null));
        let second = desired_of(2, true);
        let slot = json!({ "address": "10.214.0.3:61100", "token": "slot-token" });
        assert_eq!(second["apps"][0]["slot"], slot);
        assert_eq!(
            second["agent"],
            json!({ "name": "assistant", "source": "oci://ghcr.io/acme/assistant:1.0.0", "port": 8790, "command": ["telo"], "env": { "PORT": "8790" }, "slot": slot })
        );
    }
}
