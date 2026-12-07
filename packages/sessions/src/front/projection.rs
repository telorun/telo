//! Run generations projected from the kernel debug stream, never parsed out of
//! a terminal: `Kernel.Starting` opens one, `Kernel.Stopped` completes it,
//! `Kernel.RunFailed` fails it, and a process that ends with one open closes it
//! from its ending. Also the two other host events the front passes on:
//! `Kernel.PortsResolved` (the declared ports) and `Kernel.OpenUrlRequested`
//! (raw, bounded). No Node twin — the crate runs where no runtime is.

use std::collections::HashSet;
use std::time::Instant;

use serde_json::{json, Map, Value};

/// The longest open-URL text passed on, in bytes.
pub const OPEN_URL_MAX_BYTES: usize = 8 * 1024;
/// Most distinct open-URL requests passed on per app generation.
pub const OPEN_URL_MAX_PER_GENERATION: usize = 16;

pub struct Projection {
    app: String,
    generation: u64,
    open: Option<Instant>,
    /// What the next generation is attributed to: `run`, `manual`, or `watch` at rest.
    trigger: &'static str,
    open_urls: HashSet<String>,
}

/// How a process ended, as the slot reported it.
pub enum ProcessEnding<'a> {
    Code(i32),
    Signal(&'a str),
    Failed(&'a str),
}

impl Projection {
    pub fn new(app: &str) -> Self {
        Projection { app: app.to_string(), generation: 0, open: None, trigger: "watch", open_urls: HashSet::new() }
    }

    pub fn expect(&mut self, trigger: &'static str) {
        self.trigger = trigger;
    }

    /// The events one debug frame yields.
    pub fn frame(&mut self, event: &str, payload: &Value, out: &mut Vec<Value>) {
        match event {
            "Kernel.Starting" => {
                let telo = payload.get("telo").and_then(Value::as_str).filter(|telo| !telo.is_empty());
                self.begin(telo, out);
            }
            "Kernel.Stopped" => {
                let code = payload.get("exitCode").and_then(Value::as_i64).unwrap_or(0);
                self.finish(json!({ "phase": "completed", "code": code }), out);
            }
            "Kernel.RunFailed" => {
                // A load failure never said `Kernel.Starting`: open the generation it ends.
                self.begin(None, out);
                let reason = ["code", "message"]
                    .iter()
                    .find_map(|name| payload.get(name).and_then(Value::as_str).filter(|text| !text.is_empty()))
                    .unwrap_or("run failed");
                self.finish(json!({ "phase": "failed", "reason": reason }), out);
            }
            "Kernel.PortsResolved" => {
                if let Some(ports) = ports_of(payload) {
                    out.push(json!({ "type": "ports", "app": self.app, "ports": ports }));
                }
            }
            "Kernel.OpenUrlRequested" => {
                let Some(url) = payload.get("url").and_then(Value::as_str) else { return };
                if url.len() > OPEN_URL_MAX_BYTES
                    || self.open_urls.contains(url)
                    || self.open_urls.len() >= OPEN_URL_MAX_PER_GENERATION
                {
                    return;
                }
                self.open_urls.insert(url.to_string());
                out.push(json!({ "type": "openUrl", "app": self.app, "generation": self.generation, "url": url }));
            }
            _ => {}
        }
    }

    /// The run's process ended: an open generation closes with its ending.
    pub fn process_ended(&mut self, ending: ProcessEnding<'_>, out: &mut Vec<Value>) {
        self.trigger = "watch";
        if self.open.is_none() {
            return;
        }
        let outcome = match ending {
            ProcessEnding::Code(code) => json!({ "phase": "completed", "code": code }),
            ProcessEnding::Signal(signal) => json!({ "phase": "failed", "reason": format!("terminated by {signal}") }),
            ProcessEnding::Failed(reason) => json!({ "phase": "failed", "reason": reason }),
        };
        self.finish(outcome, out);
    }

    fn begin(&mut self, telo: Option<&str>, out: &mut Vec<Value>) {
        if self.open.is_some() {
            return;
        }
        self.generation += 1;
        self.open = Some(Instant::now());
        self.open_urls.clear();
        let mut event = json!({ "type": "run", "app": self.app, "generation": self.generation, "phase": "started", "trigger": self.trigger });
        if let Some(telo) = telo {
            event["telo"] = json!(telo);
        }
        self.trigger = "watch";
        out.push(event);
    }

    fn finish(&mut self, outcome: Value, out: &mut Vec<Value>) {
        let Some(started) = self.open.take() else { return };
        let mut event = json!({ "type": "run", "app": self.app, "generation": self.generation });
        if let (Value::Object(target), Value::Object(fields)) = (&mut event, outcome) {
            target.extend(fields);
        }
        if event["phase"] == "completed" {
            event["durationMs"] = json!(started.elapsed().as_millis() as u64);
        }
        out.push(event);
    }
}

/// The declared ports of a `Kernel.PortsResolved` payload, read tolerantly: an
/// entry without an integer port is skipped.
fn ports_of(payload: &Value) -> Option<Vec<Value>> {
    let entries = payload.get("ports")?.as_array()?;
    let mut ports = Vec::new();
    for entry in entries {
        let Some(port) = entry.get("port").and_then(Value::as_u64).filter(|port| *port <= 65535) else { continue };
        let text = |name: &str| entry.get(name).and_then(Value::as_str);
        // A kernel from before the application protocol puts the transport in `protocol`.
        let (protocol, transport) = match (text("protocol"), text("transport")) {
            (Some(protocol), Some(transport @ ("tcp" | "udp"))) => (protocol, transport),
            (Some("udp"), _) => ("udp", "udp"),
            (Some("tcp") | None, _) => ("http", "tcp"),
            (Some(protocol), _) => (protocol, "tcp"),
        };
        let mut mapping = Map::new();
        mapping.insert("port".into(), json!(port));
        mapping.insert("protocol".into(), json!(protocol));
        mapping.insert("transport".into(), json!(transport));
        mapping.insert("exposure".into(), json!(if text("exposure") == Some("local") { "local" } else { "network" }));
        let mut hosts: Vec<&str> = Vec::new();
        for url in entry.get("publicUrls").and_then(Value::as_array).into_iter().flatten() {
            if let Some(host) = url.get("host").and_then(Value::as_str).filter(|host| !host.is_empty()) {
                if !hosts.contains(&host) {
                    hosts.push(host);
                }
            }
        }
        if !hosts.is_empty() {
            mapping.insert("publicHosts".into(), json!(hosts));
        }
        ports.push(Value::Object(mapping));
    }
    Some(ports)
}
