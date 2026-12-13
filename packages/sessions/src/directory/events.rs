//! A front's events as the directory takes them, and the runner protocol's events
//! they become on the session's stream. A front's event is read closed: one this
//! front generation does not define, or of the wrong shape, is dropped, since the
//! workload may forge anything. No Node twin — the directory is linked by the
//! control plane, which is Rust.

use serde_json::{json, Map, Value};

use super::apps::is_app_name;
use super::requests::{Exposure, Transport};

/// How a run ended.
#[derive(Debug, Clone, PartialEq)]
pub struct Ended {
    pub run_id: String,
    pub code: Option<i64>,
    pub signal: Option<String>,
    pub reason: Option<String>,
}

impl Ended {
    pub fn to_json(&self) -> Value {
        let mut ended = json!({ "runId": self.run_id });
        if let Some(code) = self.code {
            ended["code"] = json!(code);
        }
        if let Some(signal) = &self.signal {
            ended["signal"] = json!(signal);
        }
        if let Some(reason) = &self.reason {
            ended["reason"] = json!(reason);
        }
        ended
    }
}

/// A port an app announced on a load.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AnnouncedPort {
    pub port: u16,
    pub protocol: String,
    pub transport: Transport,
    pub exposure: Exposure,
    pub public_hosts: Vec<String>,
}

/// One event of a session's front (the front protocol's § 14.2).
#[derive(Debug, Clone, PartialEq)]
pub enum FrontEvent {
    /// The app's slot: `running` with its run, or `ready`, with how the run before ended.
    App {
        app: String,
        running: Option<String>,
        ended: Option<Ended>,
    },
    /// One generation of a run, already the runner protocol's `run` event.
    Run { app: String, event: Value },
    Ports {
        app: String,
        ports: Vec<AnnouncedPort>,
    },
    /// The URL as the application passed it.
    OpenUrl {
        app: String,
        generation: u64,
        url: String,
    },
    /// The session agent's state; it belongs to no app.
    Agent(AgentEvent),
}

fn text<'a>(event: &'a Map<String, Value>, name: &str) -> Option<&'a str> {
    event.get(name)?.as_str()
}

fn app_of(event: &Map<String, Value>) -> Option<String> {
    text(event, "app")
        .filter(|app| is_app_name(app))
        .map(str::to_owned)
}

fn only(event: &Map<String, Value>, members: &[&str]) -> bool {
    event.keys().all(|name| members.contains(&name.as_str()))
}

fn ended(value: &Value) -> Option<Ended> {
    let ended = value.as_object()?;
    if !only(ended, &["runId", "code", "signal", "reason"]) {
        return None;
    }
    let optional_text = |name: &str| match ended.get(name) {
        None => Some(None),
        Some(Value::String(text)) => Some(Some(text.clone())),
        Some(_) => None,
    };
    let code = match ended.get("code") {
        None => None,
        Some(code) => Some(code.as_i64()?),
    };
    Some(Ended {
        run_id: text(ended, "runId")?.to_owned(),
        code,
        signal: optional_text("signal")?,
        reason: optional_text("reason")?,
    })
}

fn announced(value: &Value) -> Option<AnnouncedPort> {
    let port = value.as_object()?;
    if !only(
        port,
        &["port", "protocol", "transport", "exposure", "publicHosts"],
    ) {
        return None;
    }
    let transport = match text(port, "transport")? {
        "tcp" => Transport::Tcp,
        "udp" => Transport::Udp,
        _ => return None,
    };
    let exposure = match text(port, "exposure")? {
        "network" => Exposure::Network,
        "local" => Exposure::Local,
        _ => return None,
    };
    let public_hosts = match port.get("publicHosts") {
        None => Vec::new(),
        Some(hosts) => hosts
            .as_array()?
            .iter()
            .map(|host| host.as_str().map(str::to_owned))
            .collect::<Option<_>>()?,
    };
    Some(AnnouncedPort {
        port: u16::try_from(port.get("port")?.as_u64()?)
            .ok()
            .filter(|port| *port > 0)?,
        protocol: text(port, "protocol")?.to_owned(),
        transport,
        exposure,
        public_hosts,
    })
}

/// A run event as the runner protocol writes it, or `None` for another shape.
fn run_event(event: &Map<String, Value>, app: &str) -> Option<Value> {
    let generation = event.get("generation")?.as_u64()?;
    let mut written = json!({ "type": "run", "app": app, "generation": generation });
    match text(event, "phase")? {
        "started" => {
            if !only(
                event,
                &["type", "app", "generation", "phase", "trigger", "telo"],
            ) {
                return None;
            }
            let trigger = text(event, "trigger")
                .filter(|trigger| ["run", "watch", "manual"].contains(trigger))?;
            written["phase"] = json!("started");
            written["trigger"] = json!(trigger);
            if let Some(telo) = event.get("telo") {
                written["telo"] = json!(telo.as_str()?);
            }
        }
        "completed" => {
            if !only(
                event,
                &["type", "app", "generation", "phase", "code", "durationMs"],
            ) {
                return None;
            }
            written["phase"] = json!("completed");
            written["code"] = json!(event.get("code")?.as_i64()?);
            if let Some(duration) = event.get("durationMs") {
                written["durationMs"] = json!(duration.as_f64()?);
            }
        }
        "failed" => {
            if !only(event, &["type", "app", "generation", "phase", "reason"]) {
                return None;
            }
            written["phase"] = json!("failed");
            written["reason"] = json!(text(event, "reason")?);
        }
        _ => return None,
    }
    Some(written)
}

/// A front's event, or `None` for one this front generation does not define as it is.
pub fn read_front_event(event: &Map<String, Value>) -> Option<FrontEvent> {
    if text(event, "type")? == "agent" {
        return read_agent_event(event).map(FrontEvent::Agent);
    }
    let app = app_of(event)?;
    match text(event, "type")? {
        "app" => {
            if !only(event, &["type", "app", "state", "runId", "ended"]) {
                return None;
            }
            match text(event, "state")? {
                "running" if event.get("ended").is_none() => Some(FrontEvent::App {
                    app,
                    running: Some(text(event, "runId")?.to_owned()),
                    ended: None,
                }),
                "ready" if event.get("runId").is_none() => {
                    let ended = match event.get("ended") {
                        None => None,
                        Some(value) => Some(ended(value)?),
                    };
                    Some(FrontEvent::App {
                        app,
                        running: None,
                        ended,
                    })
                }
                _ => None,
            }
        }
        "run" => run_event(event, &app).map(|event| FrontEvent::Run { app, event }),
        "ports" => {
            if !only(event, &["type", "app", "ports"]) {
                return None;
            }
            let ports = event
                .get("ports")?
                .as_array()?
                .iter()
                .map(announced)
                .collect::<Option<Vec<_>>>()?;
            Some(FrontEvent::Ports { app, ports })
        }
        "openUrl" => {
            if !only(event, &["type", "app", "generation", "url"]) {
                return None;
            }
            let generation = event.get("generation")?.as_u64()?;
            Some(FrontEvent::OpenUrl {
                app,
                generation,
                url: text(event, "url")?.to_owned(),
            })
        }
        _ => None,
    }
}

/// The session agent's state (the front protocol's § 14.2 `agent` event).
#[derive(Debug, Clone, PartialEq)]
pub enum AgentEvent {
    /// Its process started.
    Running,
    /// Its port accepted a connection since its process started.
    Available,
    /// Its port accepted no connection within a minute of its start; the front's sentence.
    Unavailable { reason: String },
    /// Exactly one of the three says how it ended: `reason` for a process that never ran.
    Ended {
        code: Option<i64>,
        signal: Option<String>,
        reason: Option<String>,
    },
}

/// What the front says when the agent's slot was replaced by a changed `slot`, a deliberate restart.
pub const AGENT_SLOT_REPLACED: &str = "its slot was replaced";
/// What the front says of a process that ended with neither a status nor a signal.
pub const AGENT_PROCESS_ENDED: &str = "the process ended";
/// What the front says of a process that never ran; the cause itself stays in the front's log.
pub const AGENT_NOT_STARTED: &str = "its process could not be started";

/// What an `ended` event's `reason` means. The front's own words are never served: the directory tells a
/// cause, and anything it does not know is a start that failed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AgentEnding {
    /// A changed slot replaced it; it is started again at once.
    Replaced,
    /// Its process ended, and the front could not say how.
    Exited,
    /// Its process never ran.
    NotStarted,
}

impl AgentEnding {
    pub fn of_reason(reason: Option<&str>) -> Self {
        match reason {
            Some(AGENT_SLOT_REPLACED) => Self::Replaced,
            Some(AGENT_PROCESS_ENDED) => Self::Exited,
            _ => Self::NotStarted,
        }
    }
}

/// A front's `agent` event, or `None` for another type or shape.
fn read_agent_event(event: &Map<String, Value>) -> Option<AgentEvent> {
    if text(event, "type")? != "agent" {
        return None;
    }
    match text(event, "state")? {
        "running" if only(event, &["type", "state"]) => Some(AgentEvent::Running),
        "available" if only(event, &["type", "state"]) => Some(AgentEvent::Available),
        "unavailable" if only(event, &["type", "state", "reason"]) => {
            Some(AgentEvent::Unavailable { reason: text(event, "reason")?.to_owned() })
        }
        "ended" if only(event, &["type", "state", "code", "signal", "reason"]) => {
            let code = match event.get("code") {
                None => None,
                Some(code) => Some(code.as_i64()?),
            };
            let optional_text = |name: &str| match event.get(name) {
                None => Some(None),
                Some(Value::String(text)) => Some(Some(text.clone())),
                Some(_) => None,
            };
            let (signal, reason) = (optional_text("signal")?, optional_text("reason")?);
            let told = usize::from(code.is_some()) + usize::from(signal.is_some()) + usize::from(reason.is_some());
            (told == 1).then_some(AgentEvent::Ended { code, signal, reason })
        }
        _ => None,
    }
}

/// The runner protocol's `app` event.
pub fn app_event(app: &str, running: Option<&str>, ended: Option<&Ended>) -> Value {
    let mut event = json!({ "type": "app", "app": app, "state": if running.is_some() { "running" } else { "ready" } });
    if let Some(run_id) = running {
        event["runId"] = json!(run_id);
    }
    if let Some(ended) = ended {
        event["ended"] = ended.to_json();
    }
    event
}

/// The runner protocol's `openUrl` event.
pub fn open_url_event(
    app: &str,
    generation: u64,
    url: &str,
    reach: super::open_url::Reach,
) -> Value {
    let mut event = json!({ "type": "openUrl", "app": app, "generation": generation, "url": url, "reach": reach.word() });
    if let Some(port) = reach.port() {
        event["port"] = json!(port);
    }
    event
}

/// The runner protocol's `route` event: `port` for an app port's host, none for the session origin.
pub fn route_event(
    app: Option<&str>,
    host: &str,
    port: Option<u16>,
    state: &str,
    reason: Option<&str>,
) -> Value {
    let mut event = json!({ "type": "route", "host": host, "state": state });
    if let Some(port) = port {
        event["port"] = json!(port);
    }
    if let Some(app) = app {
        event["app"] = json!(app);
    }
    if let Some(reason) = reason {
        event["reason"] = json!(reason);
    }
    event
}

/// A `RunnerEndpoint`.
pub fn endpoint(
    host: &str,
    port: u16,
    transport: Transport,
    url: Option<&str>,
    token: Option<&str>,
) -> Value {
    let mut endpoint = json!({ "host": host, "port": port, "protocol": transport.as_str() });
    if let Some(url) = url {
        endpoint["url"] = json!(url);
    }
    if let Some(token) = token {
        endpoint["token"] = json!(token);
    }
    endpoint
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(event: Value) -> Option<FrontEvent> {
        read_front_event(event.as_object().unwrap())
    }

    #[test]
    fn a_front_event_is_read_closed_and_a_run_is_written_as_the_runner_protocol_s() {
        let ended = read(
            json!({ "type": "app", "app": "shop", "state": "ready", "ended": { "runId": "r1", "code": 0 } }),
        );
        assert_eq!(
            ended,
            Some(FrontEvent::App {
                app: "shop".into(),
                running: None,
                ended: Some(Ended {
                    run_id: "r1".into(),
                    code: Some(0),
                    signal: None,
                    reason: None
                })
            })
        );
        let started = read(
            json!({ "type": "run", "app": "shop", "generation": 2, "phase": "started", "trigger": "watch", "telo": "0.150.0" }),
        );
        let Some(FrontEvent::Run { event, .. }) = started else {
            panic!()
        };
        assert_eq!(
            event,
            json!({ "type": "run", "app": "shop", "generation": 2, "phase": "started", "trigger": "watch", "telo": "0.150.0" })
        );
        for forged in [
            json!({ "type": "debug", "app": "shop" }),
            json!({ "type": "app", "app": "shop", "state": "running" }),
            json!({ "type": "app", "app": "Shop", "state": "ready" }),
            json!({ "type": "run", "app": "shop", "generation": 2, "phase": "started", "trigger": "boot" }),
            json!({ "type": "openUrl", "app": "shop", "generation": 1, "url": "x", "reach": "public" }),
            json!({ "type": "ports", "app": "shop", "ports": [{ "port": 0, "protocol": "http", "transport": "tcp", "exposure": "network" }] }),
        ] {
            assert_eq!(read(forged.clone()), None, "{forged}");
        }
    }

    #[test]
    fn an_ending_reason_is_a_cause_and_an_unknown_one_a_failed_start() {
        assert_eq!(AgentEnding::of_reason(Some(AGENT_SLOT_REPLACED)), AgentEnding::Replaced);
        assert_eq!(AgentEnding::of_reason(Some(AGENT_PROCESS_ENDED)), AgentEnding::Exited);
        assert_eq!(AgentEnding::of_reason(Some("its slot cannot be started: /var/x: denied")), AgentEnding::NotStarted);
        assert_eq!(AgentEnding::of_reason(None), AgentEnding::NotStarted);
    }

    #[test]
    fn an_agent_event_is_read_closed_with_one_ending() {
        let read = |event: Value| read_agent_event(event.as_object().unwrap());
        assert_eq!(read(json!({ "type": "agent", "state": "running" })), Some(AgentEvent::Running));
        assert_eq!(read(json!({ "type": "agent", "state": "available" })), Some(AgentEvent::Available));
        assert_eq!(
            read(json!({ "type": "agent", "state": "unavailable", "reason": "its port 8787 accepted no connection within 60 seconds" })),
            Some(AgentEvent::Unavailable { reason: "its port 8787 accepted no connection within 60 seconds".into() })
        );
        assert_eq!(
            read(json!({ "type": "agent", "state": "ended", "signal": "SIGKILL" })),
            Some(AgentEvent::Ended { code: None, signal: Some("SIGKILL".into()), reason: None })
        );
        for forged in [
            json!({ "type": "agent", "state": "running", "runId": "agent-1" }),
            json!({ "type": "agent", "state": "ended" }),
            json!({ "type": "agent", "state": "ended", "code": 1, "reason": "x" }),
            json!({ "type": "agent", "state": "ended", "code": "1" }),
            json!({ "type": "agent", "state": "ready" }),
            json!({ "type": "agent", "state": "available", "port": 8787 }),
            json!({ "type": "agent", "state": "unavailable" }),
            json!({ "type": "agent", "state": "unavailable", "reason": 60 }),
            json!({ "type": "app", "app": "shop", "state": "running", "runId": "r1" }),
        ] {
            assert_eq!(read(forged.clone()), None, "{forged}");
        }
    }
}
