//! The session front: one per session, inside its workload. It serves the
//! session origin's routes (the workspace, byte-channel tickets and channels,
//! each app's debug stream) under access tokens it verifies itself, owns the
//! session's processes through its app slots, projects runs from the kernel
//! debug stream, and passes its agent only projected events and raw open-URL
//! requests over the front protocol (`specs/supervisor-protocol.md` Part B).
//! No Node twin — the crate runs where no runtime is (see the crate README).

pub mod config;
pub mod control;
pub mod debug;
pub mod http;
pub mod identity;
pub mod io_tickets;
pub mod projection;
pub mod protocol;
pub mod remote_slot;
pub mod serve;
mod session_agent;
pub mod slot;
#[cfg(feature = "test-support")]
pub mod test_support;
pub mod workspace;

use std::collections::{BTreeMap, HashMap, VecDeque};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use time::OffsetDateTime;
use tokio::sync::{broadcast, mpsc};
use tokio::task::JoinHandle;

use crate::front::debug::{DebugEntry, DebugRing};
use crate::front::identity::{IssuerKey, Nonces};
use crate::front::io_tickets::IoTickets;
use crate::front::projection::{ProcessEnding, Projection};
use crate::front::protocol::{close_code, AgentMessage, AppSpec, DesiredState, RunOrder, SlotAddress};
use crate::front::remote_slot::RemoteSlot;
use crate::front::session_agent::SessionAgent;
use crate::front::slot::{AppSlot, LocalSlot, SlotEvent};
use crate::front::workspace::Workspace;
use crate::log;
use crate::slot::protocol::{decode_output_frame, IoMode, RunRequest, SupervisorMessage};

/// The longest a front lives, counted from its workload's creation.
pub const LIFETIME: Duration = Duration::from_secs(6 * 60 * 60);
/// What one app's byte ring keeps: 1 MiB of output, and always the newest frame.
pub const BYTE_RING_BYTES: usize = 1 << 20;
/// Events kept for an agent that reconnects.
pub const EVENT_RING: usize = 4096;
/// What the agent's connection may have queued and unsent before it is dropped.
pub const MAX_AGENT_PENDING_BYTES: usize = 4 << 20;
const BROADCAST_CAPACITY: usize = 1024;

/// Whose slot reports an event.
#[derive(Clone, Debug)]
pub(crate) enum Owner {
    App(String),
    Agent,
}

/// A slot's reports are tagged with its owner and its own id, so a replaced slot's are told apart.
type SlotKey = (Owner, u64);

pub struct Front {
    pub(crate) workspace_dir: PathBuf,
    pub(crate) workspace: Workspace,
    instance: String,
    pub(crate) created_at: OffsetDateTime,
    pub(crate) expires_at: OffsetDateTime,
    state: Mutex<State>,
    slot_events: mpsc::UnboundedSender<(SlotKey, SlotEvent)>,
    /// What contains every run of the front's own slots.
    containment: telo_process_containment::Owner,
    next_slot: AtomicU64,
    shutting_down: AtomicBool,
}

pub(crate) struct State {
    pub(crate) configured: Option<Configured>,
    pub(crate) apps: BTreeMap<String, App>,
    pub(crate) tickets: IoTickets,
    pub(crate) nonces: Nonces,
    pub(crate) reloads: VecDeque<Instant>,
    events: VecDeque<(u64, String)>,
    next_seq: u64,
    agent: Option<AgentLink>,
    /// The session agent of the desired state.
    session_agent: Option<SessionAgent>,
}

pub(crate) struct Configured {
    pub(crate) desired: DesiredState,
    pub(crate) keys: Vec<IssuerKey>,
}

pub(crate) enum AgentOutgoing {
    Text(String),
    Close(u16, String),
}

pub(crate) struct AgentLink {
    id: u64,
    outgoing: mpsc::UnboundedSender<AgentOutgoing>,
    pending: Arc<AtomicUsize>,
}

impl AgentLink {
    fn offer(&self, text: String) -> bool {
        let len = text.len();
        if self.pending.load(Ordering::Acquire) + len > MAX_AGENT_PENDING_BYTES {
            return false;
        }
        self.pending.fetch_add(len, Ordering::AcqRel);
        self.outgoing.send(AgentOutgoing::Text(text)).is_ok()
    }

    fn close(&self, code: u16, reason: &str) {
        // Refused only once the writer ended, which closed the socket.
        let _ = self.outgoing.send(AgentOutgoing::Close(code, reason.to_string()));
    }
}

pub(crate) struct LiveRun {
    pub(crate) run_id: String,
    pub(crate) io: IoMode,
}

/// The output frames of one app, by the slot's seq.
#[derive(Default)]
pub(crate) struct ByteRing {
    frames: VecDeque<(u32, Arc<Vec<u8>>)>,
    payload: usize,
    latest: u32,
}

impl ByteRing {
    fn push(&mut self, seq: u32, frame: Arc<Vec<u8>>) {
        self.payload += frame.len().saturating_sub(5);
        self.frames.push_back((seq, frame));
        self.latest = seq;
        while self.payload > BYTE_RING_BYTES && self.frames.len() > 1 {
            if let Some((_, dropped)) = self.frames.pop_front() {
                self.payload -= dropped.len().saturating_sub(5);
            }
        }
    }

    /// The frames after `seq`, and whether some were evicted before the client read them.
    pub(crate) fn after(&self, seq: u32) -> (Vec<Arc<Vec<u8>>>, bool) {
        let oldest = self.frames.front().map(|(seq, _)| *seq).unwrap_or(self.latest + 1);
        let gap = u64::from(seq) + 1 < u64::from(oldest);
        (self.frames.iter().filter(|(frame_seq, _)| *frame_seq > seq).map(|(_, frame)| Arc::clone(frame)).collect(), gap)
    }
}

pub(crate) struct App {
    pub(crate) spec: AppSpec,
    pub(crate) slot: Arc<dyn AppSlot>,
    slot_id: u64,
    pub(crate) live: Option<LiveRun>,
    asked: HashMap<String, IoMode>,
    pub(crate) bytes: ByteRing,
    pub(crate) bytes_tx: broadcast::Sender<Arc<Vec<u8>>>,
    pub(crate) debug: DebugRing,
    pub(crate) debug_tx: broadcast::Sender<Arc<DebugEntry>>,
    projection: Projection,
    relay: Option<JoinHandle<()>>,
}

impl Drop for App {
    fn drop(&mut self) {
        if let Some(relay) = self.relay.take() {
            relay.abort();
        }
    }
}

fn rfc3339(at: OffsetDateTime) -> String {
    at.format(&time::format_description::well_known::Rfc3339).unwrap_or_default()
}

impl Front {
    /// A front over `workspace_dir` for a workload created at `created_at`.
    /// Called inside the runtime: slot events are handled on a task of its own.
    /// Its runs are contained by `containment`.
    pub fn new(
        workspace_dir: PathBuf,
        created_at: OffsetDateTime,
        containment: telo_process_containment::Owner,
    ) -> std::io::Result<Arc<Front>> {
        let workspace = Workspace::open(&workspace_dir)?;
        let (slot_events, mut events) = mpsc::unbounded_channel();
        let front = Arc::new(Front {
            workspace_dir,
            workspace,
            instance: crate::platform::random::hex_id()?,
            created_at,
            expires_at: created_at + LIFETIME,
            state: Mutex::new(State {
                configured: None,
                apps: BTreeMap::new(),
                tickets: IoTickets::new(),
                nonces: Nonces::new(Instant::now())?,
                reloads: VecDeque::new(),
                events: VecDeque::new(),
                next_seq: 1,
                agent: None,
                session_agent: None,
            }),
            slot_events,
            containment,
            next_slot: AtomicU64::new(1),
            shutting_down: AtomicBool::new(false),
        });
        let weak = Arc::downgrade(&front);
        tokio::spawn(async move {
            while let Some(((owner, slot_id), event)) = events.recv().await {
                let Some(front) = weak.upgrade() else { return };
                match owner {
                    Owner::App(app) => front.on_slot_event(&app, slot_id, event),
                    Owner::Agent => {
                        let mut state = front.lock();
                        front.on_agent_event(&mut state, slot_id, event);
                    }
                }
            }
        });
        Ok(front)
    }

    pub(crate) fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn expires_at(&self) -> OffsetDateTime {
        self.expires_at
    }

    pub(crate) fn is_shutting_down(&self) -> bool {
        self.shutting_down.load(Ordering::Acquire)
    }

    /// A number no slot or session agent of this front had before.
    pub(crate) fn next_slot_key(&self) -> u64 {
        self.next_slot.fetch_add(1, Ordering::Relaxed)
    }

    /// A new slot for `owner`: an app container's supervisor at `remote`, else one in this process.
    pub(crate) fn start_slot(&self, owner: Owner, remote: Option<&SlotAddress>) -> std::io::Result<(Arc<dyn AppSlot>, u64)> {
        let slot_id = self.next_slot_key();
        let key = (owner, slot_id);
        let slot: Arc<dyn AppSlot> = match remote {
            Some(remote) => RemoteSlot::start(key, remote.clone(), self.slot_events.clone()),
            None => LocalSlot::start(key, self.workspace_dir.clone(), self.slot_events.clone(), self.containment.clone())?,
        };
        Ok((slot, slot_id))
    }

    /// The front's first message on a control connection.
    pub(crate) fn hello(&self) -> String {
        let state = self.lock();
        let apps: Vec<Value> = state
            .apps
            .values()
            .map(|app| match &app.live {
                Some(live) => json!({ "app": app.spec.name, "state": "running", "runId": live.run_id }),
                None => json!({ "app": app.spec.name, "state": "ready" }),
            })
            .collect();
        json!({
            "type": "hello",
            "generation": protocol::GENERATION,
            "features": protocol::FEATURES,
            "instance": self.instance,
            "createdAt": rfc3339(self.created_at),
            "expiresAt": rfc3339(self.expires_at),
            "seq": state.next_seq - 1,
            "apps": apps,
        })
        .to_string()
    }

    /// Makes this the agent's connection: supersedes the one before, replays
    /// every kept event after `last_seq`, then streams live — in one step.
    pub(crate) fn attach_agent(&self, id: u64, outgoing: mpsc::UnboundedSender<AgentOutgoing>, pending: Arc<AtomicUsize>, last_seq: u64) {
        let mut state = self.lock();
        if let Some(previous) = state.agent.take() {
            log::info(&format!("agent connection {} superseded by {id}", previous.id));
            previous.close(close_code::SUPERSEDED, "another agent connection attached");
        }
        let link = AgentLink { id, outgoing, pending };
        let mut accepted = true;
        for (seq, text) in &state.events {
            if *seq > last_seq && accepted {
                accepted = link.offer(text.clone());
            }
        }
        if accepted {
            state.agent = Some(link);
        } else {
            link.close(close_code::BACKLOGGED, "the replay exceeded the connection's queue");
        }
    }

    pub(crate) fn detach_agent(&self, id: u64) {
        let mut state = self.lock();
        if state.agent.as_ref().is_some_and(|link| link.id == id) {
            state.agent = None;
        }
    }

    pub(crate) fn agent_sent(&self, id: u64, bytes: usize) {
        let state = self.lock();
        if let Some(link) = state.agent.as_ref().filter(|link| link.id == id) {
            link.pending.fetch_sub(bytes, Ordering::AcqRel);
        }
    }

    /// One message of the attached agent.
    pub(crate) fn handle_agent_message(self: &Arc<Self>, message: AgentMessage) {
        match message {
            AgentMessage::Attach { .. } => {}
            AgentMessage::Desired(desired) => self.apply_desired(desired),
            AgentMessage::Run(order) => self.run(order),
            AgentMessage::Stop { app, run_id, grace_ms } => {
                let slot = self.lock().apps.get(&app).map(|app| Arc::clone(&app.slot));
                match slot {
                    Some(slot) => slot.stop(&run_id, grace_ms),
                    None => self.refuse(&app, Some(&run_id), "unknown_app", "the session has no such app"),
                }
            }
            AgentMessage::Reload { app } => {
                let entry = self.lock().apps.get_mut(&app).map(|app| {
                    if app.live.is_some() {
                        app.projection.expect("manual");
                    }
                    app.spec.entry.clone()
                });
                match entry {
                    None => self.refuse(&app, None, "unknown_app", "the session has no such app"),
                    Some(entry) => {
                        if let Err(refusal) = self.workspace.touch(&entry) {
                            self.refuse(&app, None, "reload_failed", &refusal.message);
                        }
                    }
                }
            }
        }
    }

    fn refuse(&self, app: &str, run_id: Option<&str>, code: &str, message: &str) {
        let mut answer = json!({ "type": "refused", "app": app, "code": code, "message": message });
        if let Some(run_id) = run_id {
            answer["runId"] = json!(run_id);
        }
        let mut state = self.lock();
        send_to_agent(&mut state, answer.to_string());
    }

    pub fn apply_desired(self: &Arc<Self>, desired: DesiredState) {
        let keys = match identity::issuer_keys(&desired.keys) {
            Ok(keys) => keys,
            Err(error) => {
                log::error(&format!("the desired state's keys are refused: {error}"));
                return;
            }
        };
        let mut state = self.lock();
        let wanted: Vec<String> = desired.apps.iter().map(|app| app.name.clone()).collect();
        let removed: Vec<String> = state.apps.keys().filter(|name| !wanted.contains(name)).cloned().collect();
        for name in removed {
            if let Some(app) = state.apps.remove(&name) {
                if let Some(live) = &app.live {
                    app.slot.stop(&live.run_id, 0);
                }
            }
            state.tickets.forget(&name);
        }
        for spec in &desired.apps {
            if let Some(app) = state.apps.get_mut(&spec.name) {
                let replaced = app.spec.slot != spec.slot;
                app.spec = spec.clone();
                if replaced {
                    let mut events = Vec::new();
                    match self.start_slot(Owner::App(spec.name.clone()), spec.slot.as_ref()) {
                        Ok((slot, slot_id)) => replace_slot(app, slot, slot_id, &mut events),
                        Err(error) => log::error(&format!("app {}: cannot start its slot: {error}", spec.name)),
                    }
                    for event in events {
                        emit(&mut state, event);
                    }
                }
                continue;
            }
            let (slot, slot_id) = match self.start_slot(Owner::App(spec.name.clone()), spec.slot.as_ref()) {
                Ok(started) => started,
                Err(error) => {
                    log::error(&format!("app {}: cannot start its slot: {error}", spec.name));
                    continue;
                }
            };
            state.apps.insert(
                spec.name.clone(),
                App {
                    spec: spec.clone(),
                    slot,
                    slot_id,
                    live: None,
                    asked: HashMap::new(),
                    bytes: ByteRing::default(),
                    bytes_tx: broadcast::channel(BROADCAST_CAPACITY).0,
                    debug: DebugRing::default(),
                    debug_tx: broadcast::channel(BROADCAST_CAPACITY).0,
                    projection: Projection::new(&spec.name),
                    relay: None,
                },
            );
            emit(&mut state, json!({ "type": "app", "app": spec.name, "state": "ready" }));
        }
        self.apply_agent(&mut state, desired.agent.as_ref());
        state.configured = Some(Configured { desired, keys });
    }

    fn run(self: &Arc<Self>, order: RunOrder) {
        if self.shutting_down.load(Ordering::Acquire) {
            return self.refuse(&order.app, Some(&order.run_id), "shutting_down", "the front is shutting down");
        }
        let (slot, request) = {
            let mut state = self.lock();
            let Some(app) = state.apps.get_mut(&order.app) else {
                drop(state);
                return self.refuse(&order.app, Some(&order.run_id), "unknown_app", "the session has no such app");
            };
            app.asked.insert(order.run_id.clone(), order.io);
            if app.live.is_none() {
                app.projection.expect("run");
            }
            let mut argv = app.spec.command.clone();
            let inspect = format!("127.0.0.1:{}", app.spec.inspect_port);
            argv.extend(["run", "--watch", "--no-input", "--inspect", &inspect, "--no-open", &app.spec.entry].map(String::from));
            let mut env = order.env;
            if order.io == IoMode::Tty {
                env.insert("CLICOLOR_FORCE".into(), "1".into());
            }
            let request = RunRequest {
                run_id: order.run_id,
                argv,
                env,
                // The slot's workspace: the front's, or the app container's.
                cwd: ".".into(),
                io: order.io,
                size: order.size,
            };
            (Arc::clone(&app.slot), request)
        };
        slot.run(request);
    }

    fn on_slot_event(self: &Arc<Self>, name: &str, slot_id: u64, event: SlotEvent) {
        let mut state = self.lock();
        let Some(app) = state.apps.get_mut(name).filter(|app| app.slot_id == slot_id) else { return };
        let mut events = Vec::new();
        match event {
            SlotEvent::Output(frame) => {
                if let Ok((seq, _, _)) = decode_output_frame(&frame) {
                    let frame = Arc::new(frame);
                    app.bytes.push(seq, Arc::clone(&frame));
                    // No receiver is no client.
                    let _ = app.bytes_tx.send(frame);
                }
            }
            SlotEvent::Message(SupervisorMessage::Started { run_id }) => {
                if app.live.as_ref().is_some_and(|live| live.run_id == run_id) {
                    return;
                }
                let io = app.asked.remove(&run_id).unwrap_or(IoMode::Streams);
                app.live = Some(LiveRun { run_id: run_id.clone(), io });
                app.relay = Some(self.start_relay(name, &run_id, Arc::clone(&app.slot), app.spec.inspect_port));
                events.push(json!({ "type": "app", "app": name, "state": "running", "runId": run_id }));
            }
            SlotEvent::Message(SupervisorMessage::Exited { run_id, code, signal }) => {
                let ending = match (&code, &signal) {
                    (_, Some(signal)) => ProcessEnding::Signal(signal),
                    (Some(code), None) => ProcessEnding::Code(*code),
                    (None, None) => ProcessEnding::Failed("the process ended"),
                };
                let mut ended = json!({ "runId": run_id });
                if let Some(code) = code {
                    ended["code"] = json!(code);
                }
                if let Some(signal) = &signal {
                    ended["signal"] = json!(signal);
                }
                end_run(app, &run_id, ending, ended, name, &mut events);
            }
            SlotEvent::Message(SupervisorMessage::Failed { run_id, reason }) => {
                let ended = json!({ "runId": run_id, "reason": reason });
                end_run(app, &run_id, ProcessEnding::Failed(&reason), ended, name, &mut events);
            }
            SlotEvent::Message(SupervisorMessage::Refused { run_id, code }) => {
                app.asked.remove(&run_id);
                let code = serde_json::to_value(code).unwrap_or(Value::Null);
                let answer = json!({ "type": "refused", "app": name, "runId": run_id, "code": code, "message": "the app's slot refused it" });
                send_to_agent(&mut state, answer.to_string());
            }
            SlotEvent::Message(SupervisorMessage::Hello { .. }) => {}
        }
        for event in events {
            emit(&mut state, event);
        }
    }

    fn start_relay(self: &Arc<Self>, name: &str, run_id: &str, slot: Arc<dyn AppSlot>, port: u16) -> JoinHandle<()> {
        let front = Arc::downgrade(self);
        let (name, run_id) = (name.to_string(), run_id.to_string());
        tokio::spawn(debug::relay(slot, port, move |block| {
            let Some(front) = front.upgrade() else { return };
            let mut state = front.lock();
            let Some(app) = state.apps.get_mut(&name).filter(|app| app.live.as_ref().is_some_and(|live| live.run_id == run_id)) else {
                return;
            };
            let mut events = Vec::new();
            if let Some((event, payload)) = debug::event_of(&block.data) {
                app.projection.frame(&event, &payload, &mut events);
            }
            let entry = app.debug.push(block.data);
            let _ = app.debug_tx.send(entry);
            for event in events {
                emit(&mut state, event);
            }
        }))
    }

    /// Reaps every child that ended and tells each slot (Unix).
    pub fn reap(&self) {
        let ended = {
            let _reaping = crate::platform::process::spawn_lock();
            crate::platform::process::reap_all()
        };
        let ended = match ended {
            Ok(ended) => ended,
            Err(error) => return log::error(&format!("reaping children failed: {error}")),
        };
        if ended.is_empty() {
            return;
        }
        let slots: Vec<Arc<dyn AppSlot>> = {
            let state = self.lock();
            let agent = state.session_agent.as_ref().and_then(SessionAgent::slot);
            state.apps.values().map(|app| Arc::clone(&app.slot)).chain(agent).collect()
        };
        for (pid, outcome) in ended {
            for slot in &slots {
                slot.child_exited(pid, &outcome);
            }
        }
    }

    /// Stops every live run and the session agent, waits up to `grace` for them
    /// to end, then closes the agent's connection with `reason`.
    pub async fn shutdown(self: &Arc<Self>, grace: Duration, reason: &str) {
        self.shutting_down.store(true, Ordering::Release);
        let live: Vec<(Arc<dyn AppSlot>, String)> = {
            let mut state = self.lock();
            Front::release_agent(&mut state, grace);
            state.apps.values().filter_map(|app| app.live.as_ref().map(|live| (Arc::clone(&app.slot), live.run_id.clone()))).collect()
        };
        for (slot, run_id) in &live {
            slot.stop(run_id, grace.as_millis() as u64);
        }
        let deadline = Instant::now() + grace + Duration::from_secs(2);
        let alive = |state: &State| state.apps.values().any(|app| app.live.is_some()) || Front::agent_alive(state);
        while Instant::now() < deadline && alive(&self.lock()) {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        let mut state = self.lock();
        if let Some(link) = state.agent.take() {
            link.close(close_code::SHUTTING_DOWN, reason);
        }
    }
}

/// Puts `slot` in the app's slot's place. A live run is not waited for, since
/// the slot it ran on may be gone with its container: it is reported ended.
fn replace_slot(app: &mut App, slot: Arc<dyn AppSlot>, slot_id: u64, events: &mut Vec<Value>) {
    let replaced = std::mem::replace(&mut app.slot, slot);
    app.slot_id = slot_id;
    app.asked.clear();
    let name = app.spec.name.clone();
    match app.live.as_ref().map(|live| live.run_id.clone()) {
        Some(run_id) => {
            replaced.stop(&run_id, 0);
            let reason = "its slot was replaced";
            end_run(app, &run_id, ProcessEnding::Failed(reason), json!({ "runId": run_id, "reason": reason }), &name, events);
        }
        None => events.push(json!({ "type": "app", "app": name, "state": "ready" })),
    }
}

fn end_run(app: &mut App, run_id: &str, ending: ProcessEnding<'_>, ended: Value, name: &str, events: &mut Vec<Value>) {
    app.asked.remove(run_id);
    if app.live.as_ref().is_some_and(|live| live.run_id == run_id) {
        if let Some(relay) = app.relay.take() {
            relay.abort();
        }
        app.projection.process_ended(ending, events);
        app.live = None;
    }
    // An ending asked for again is told again.
    events.push(json!({ "type": "app", "app": name, "state": "ready", "ended": ended }));
}

/// Keeps the event for a reconnecting agent and sends it to the attached one.
fn emit(state: &mut State, event: Value) {
    let seq = state.next_seq;
    state.next_seq += 1;
    let text = json!({ "type": "event", "seq": seq, "event": event }).to_string();
    state.events.push_back((seq, text.clone()));
    while state.events.len() > EVENT_RING {
        state.events.pop_front();
    }
    send_to_agent(state, text);
}

/// A message with no agent to take it is not queued: a reconnecting agent learns
/// events from the replay and answers by asking again.
fn send_to_agent(state: &mut State, text: String) {
    let Some(link) = &state.agent else { return };
    if !link.offer(text) {
        if let Some(link) = state.agent.take() {
            log::warn(&format!("agent connection {} is backlogged; dropping it", link.id));
            link.close(close_code::BACKLOGGED, "the agent is not reading the front's events");
        }
    }
}
