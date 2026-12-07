//! The session's agent (`desired.agent`): one process of the session the front
//! runs through a slot of its own as `<command…> run --no-input --no-open
//! <source>`, on pipes, with no debug stream or byte channel. It is an optional
//! member: nothing that goes wrong with it touches an app. The front is the only
//! layer that restarts it — after an ending it did not ask for, or a slot that
//! cannot be started, after a pause of 1 s doubling to 300 s with up to 20 %
//! added at random, begun again once it was available for 60 s — and it never
//! gives up. After each start it checks the agent's port accepts a connection:
//! every 500 ms, every 5 s once 60 s passed, telling `available` at the first
//! success and `unavailable` once 60 s passed without one. A changed member
//! restarts it under a 10 s grace, and `null` stops it. Its output goes to the
//! front's log, one bounded line per entry. No Node twin — the crate runs where
//! no runtime is (see the crate README).

use std::sync::Arc;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tokio::net::TcpStream;
use tokio::task::JoinHandle;

use crate::directory::events::{AGENT_NOT_STARTED, AGENT_PROCESS_ENDED, AGENT_SLOT_REPLACED};
use crate::front::protocol::{AgentSpec, SlotAddress};
use crate::front::slot::{AppSlot, SlotEvent};
use crate::front::{emit, Front, Owner};
use crate::log;
use crate::slot::protocol::{decode_output_frame, IoMode, OutputStream, RunRequest, SupervisorMessage};

/// The pause before the first restart.
pub const RESTART_FIRST: Duration = Duration::from_secs(1);
/// The longest pause between restarts, before its jitter.
pub const RESTART_MOST: Duration = Duration::from_secs(300);
/// The most a pause is lengthened at random, as a fraction of it.
pub const RESTART_JITTER: f64 = 0.2;
/// How long it must have been available for the pause to begin again from `RESTART_FIRST`.
pub const AVAILABLE_RESETS_AFTER: Duration = Duration::from_secs(60);
/// The grace a changed or removed member stops it with.
pub const CHANGE_GRACE: Duration = Duration::from_secs(10);
/// How long its port may accept no connection after a start before it is `unavailable`.
pub const ANSWER_WITHIN: Duration = Duration::from_secs(60);
/// How often its port is tried until `ANSWER_WITHIN` has passed, and after.
pub const PROBE_EARLY: Duration = Duration::from_millis(500);
pub const PROBE_LATE: Duration = Duration::from_secs(5);
/// How long one try may take to connect.
const PROBE_CONNECT_WITHIN: Duration = Duration::from_secs(2);
/// The longest line of its output written to the front's log; the rest of that line is cut.
pub const LOG_LINE_BYTES: usize = 2048;

/// What follows the run's ending.
#[derive(Clone, Copy, PartialEq, Eq)]
enum After {
    /// An ending the front did not ask for: restart after the pause.
    Restart,
    /// A changed member: start it again at once.
    Start,
    /// Removed, or the front is stopping: start nothing.
    Release,
}

/// The pause before each restart.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Backoff {
    next: Duration,
}

impl Backoff {
    pub(crate) fn new() -> Backoff {
        Backoff { next: RESTART_FIRST }
    }

    /// Begun again: a fresh start.
    pub(crate) fn reset(&mut self) {
        self.next = RESTART_FIRST;
    }

    /// The pause after an ending, `available_for` how long the run that ended had been
    /// available, `jitter` a fraction from 0 to 1 of `RESTART_JITTER` to add.
    pub(crate) fn after_ending(&mut self, available_for: Option<Duration>, jitter: f64) -> Duration {
        if available_for.is_some_and(|available| available >= AVAILABLE_RESETS_AFTER) {
            self.reset();
        }
        let pause = self.next;
        self.next = (pause * 2).min(RESTART_MOST);
        pause + pause.mul_f64(RESTART_JITTER * jitter.clamp(0.0, 1.0))
    }
}

/// How long after a try its port is tried again, `since` the time since its run started.
pub(crate) fn probe_interval(since: Duration) -> Duration {
    if since < ANSWER_WITHIN {
        PROBE_EARLY
    } else {
        PROBE_LATE
    }
}

/// Whether a try that failed `since` the run started makes it `unavailable` now.
pub(crate) fn unanswered(since: Duration, told: bool) -> bool {
    !told && since >= ANSWER_WITHIN
}

/// A fraction from 0 to 1 from the system's random source; none, logged, where it fails.
fn jitter() -> f64 {
    match crate::platform::random::bytes::<2>() {
        Ok(bytes) => f64::from(u16::from_be_bytes(bytes)) / f64::from(u16::MAX),
        Err(error) => {
            log::warn(&format!("the session agent's restart pause has no jitter: {error}"));
            0.0
        }
    }
}

pub(crate) struct SessionAgent {
    /// Tells this agent's timers and probes from a later one's.
    key: u64,
    spec: AgentSpec,
    /// Its slot and the slot's id; `None` while one could not be started.
    slot: Option<(Arc<dyn AppSlot>, u64)>,
    /// The address the slot was started for (`None` for a local slot).
    slot_address: Option<SlotAddress>,
    /// The run asked or live.
    run: Option<String>,
    started: Option<Instant>,
    available_since: Option<Instant>,
    after: After,
    backoff: Backoff,
    timer: Option<JoinHandle<()>>,
    probe: Option<JoinHandle<()>>,
    lines: [Lines; 2],
}

impl SessionAgent {
    pub(crate) fn slot(&self) -> Option<Arc<dyn AppSlot>> {
        self.slot.as_ref().map(|(slot, _)| Arc::clone(slot))
    }

    fn stop_probe(&mut self) {
        if let Some(probe) = self.probe.take() {
            probe.abort();
        }
    }

    fn stop_timer(&mut self) {
        if let Some(timer) = self.timer.take() {
            timer.abort();
        }
    }
}

impl Drop for SessionAgent {
    fn drop(&mut self) {
        self.stop_timer();
        self.stop_probe();
    }
}

/// Output of one stream, cut into lines for the log.
#[derive(Default)]
struct Lines {
    pending: Vec<u8>,
    cut: bool,
}

impl Lines {
    fn feed(&mut self, bytes: &[u8], mut line: impl FnMut(String)) {
        for &byte in bytes {
            if byte == b'\n' {
                line(self.take());
            } else if self.pending.len() < LOG_LINE_BYTES {
                self.pending.push(byte);
            } else {
                self.cut = true;
            }
        }
    }

    fn finish(&mut self, line: impl FnOnce(String)) {
        if !self.pending.is_empty() || self.cut {
            line(self.take());
        }
    }

    fn take(&mut self) -> String {
        let text = String::from_utf8_lossy(&self.pending);
        let mut line: String = text.trim_end_matches('\r').chars().map(|c| if c.is_control() && c != '\t' { '\u{fffd}' } else { c }).collect();
        if self.cut {
            line.push('…');
        }
        self.pending.clear();
        self.cut = false;
        line
    }
}

fn request(spec: &AgentSpec, run_id: String) -> RunRequest {
    let mut argv = spec.command.clone();
    argv.extend(["run", "--no-input", "--no-open", &spec.source].map(String::from));
    RunRequest { run_id, argv, env: spec.env.clone(), cwd: ".".into(), io: IoMode::Streams, size: None }
}

fn ended_event(ended: Value) -> Value {
    let mut event = json!({ "type": "agent", "state": "ended" });
    if let (Value::Object(event), Value::Object(ended)) = (&mut event, ended) {
        event.extend(ended);
    }
    event
}

/// Where its port is tried: the slot container's host, or this machine's loopback.
fn probe_address(slot: Option<&SlotAddress>, port: u16) -> String {
    match slot.and_then(|slot| slot.address.rsplit_once(':')) {
        Some((host, _)) => format!("{host}:{port}"),
        None => format!("127.0.0.1:{port}"),
    }
}

async fn accepts(address: &str) -> bool {
    matches!(tokio::time::timeout(PROBE_CONNECT_WITHIN, TcpStream::connect(address)).await, Ok(Ok(_)))
}

impl Front {
    /// Takes the desired state's `agent` member, under the state's lock.
    pub(crate) fn apply_agent(self: &Arc<Self>, state: &mut super::State, wanted: Option<&AgentSpec>) {
        let Some(agent) = state.session_agent.as_mut() else {
            if let Some(spec) = wanted {
                state.session_agent = Some(self.new_agent(spec.clone()));
                self.start_agent(state);
            }
            return;
        };
        let Some(spec) = wanted else {
            agent.stop_timer();
            match agent.run.clone() {
                Some(run_id) => {
                    agent.after = After::Release;
                    if let Some(slot) = agent.slot() {
                        slot.stop(&run_id, CHANGE_GRACE.as_millis() as u64);
                    }
                }
                None => state.session_agent = None,
            }
            return;
        };
        if agent.spec == *spec {
            if agent.after == After::Release {
                // Wanted again while its removal's stop is under way.
                agent.after = After::Start;
            }
            return;
        }
        agent.spec = spec.clone();
        agent.stop_timer();
        agent.backoff.reset();
        if agent.slot_address != spec.slot || agent.slot.is_none() {
            let replaced = agent.slot.take();
            agent.slot_address = spec.slot.clone();
            match agent.run.clone() {
                // The slot it ran on may be gone with its container: its run is not waited for.
                Some(run_id) => {
                    if let Some((slot, _)) = replaced {
                        slot.stop(&run_id, 0);
                    }
                    self.agent_ended(state, json!({ "reason": AGENT_SLOT_REPLACED }), After::Start);
                }
                None => self.start_agent(state),
            }
            return;
        }
        match agent.run.clone() {
            Some(run_id) => {
                agent.after = After::Start;
                if let Some(slot) = agent.slot() {
                    slot.stop(&run_id, CHANGE_GRACE.as_millis() as u64);
                }
            }
            None => self.start_agent(state),
        }
    }

    fn new_agent(&self, spec: AgentSpec) -> SessionAgent {
        SessionAgent {
            key: self.next_slot_key(),
            slot_address: spec.slot.clone(),
            spec,
            slot: None,
            run: None,
            started: None,
            available_since: None,
            after: After::Restart,
            backoff: Backoff::new(),
            timer: None,
            probe: None,
            lines: Default::default(),
        }
    }

    /// Asks its slot for a new run, starting the slot first where it has none.
    fn start_agent(self: &Arc<Self>, state: &mut super::State) {
        let shutting_down = self.is_shutting_down();
        let Some(agent) = state.session_agent.as_mut().filter(|agent| agent.run.is_none()) else { return };
        if shutting_down {
            return;
        }
        if agent.slot.is_none() {
            match self.start_slot(Owner::Agent, agent.spec.slot.as_ref()) {
                Ok(started) => agent.slot = Some(started),
                Err(error) => {
                    log::error(&format!("the session agent {}: cannot start its slot: {error}", agent.spec.name));
                    let reason = json!({ "reason": AGENT_NOT_STARTED });
                    return self.agent_ended(state, reason, After::Restart);
                }
            }
        }
        let run_id = match crate::platform::random::hex_id() {
            Ok(id) => format!("agent-{id}"),
            Err(error) => {
                log::error(&format!("the session agent {}: cannot name its run: {error}", agent.spec.name));
                let reason = json!({ "reason": AGENT_NOT_STARTED });
                return self.agent_ended(state, reason, After::Restart);
            }
        };
        agent.run = Some(run_id.clone());
        agent.after = After::Restart;
        if let Some(slot) = agent.slot() {
            slot.run(request(&agent.spec, run_id));
        }
    }

    /// The run ended, or never began: reported, and what follows it done.
    fn agent_ended(self: &Arc<Self>, state: &mut super::State, ended: Value, after: After) {
        let Some(agent) = state.session_agent.as_mut() else { return };
        let name = agent.spec.name.clone();
        for (lines, stream) in agent.lines.iter_mut().zip(["stdout", "stderr"]) {
            lines.finish(|line| log_line(&name, stream, &line));
        }
        agent.stop_probe();
        agent.run = None;
        agent.started = None;
        let available_for = agent.available_since.take().map(|since| since.elapsed());
        emit(state, ended_event(ended));
        let Some(agent) = state.session_agent.as_mut() else { return };
        match after {
            After::Release => state.session_agent = None,
            After::Start => {
                agent.backoff.reset();
                self.start_agent(state);
            }
            After::Restart if self.is_shutting_down() => {}
            After::Restart => {
                let pause = agent.backoff.after_ending(available_for, jitter());
                log::warn(&format!("the session agent {name} ended; starting it again in {} ms", pause.as_millis()));
                let front = Arc::downgrade(self);
                let key = agent.key;
                agent.timer = Some(tokio::spawn(async move {
                    tokio::time::sleep(pause).await;
                    let Some(front) = front.upgrade() else { return };
                    let mut state = front.lock();
                    if let Some(agent) = state.session_agent.as_mut().filter(|agent| agent.key == key) {
                        agent.timer = None;
                        front.start_agent(&mut state);
                    }
                }));
            }
        }
    }

    /// Tries its port until it accepts a connection, telling `available` then, and
    /// `unavailable` once `ANSWER_WITHIN` passed without one.
    fn start_probe(self: &Arc<Self>, agent: &mut SessionAgent, run_id: String) {
        agent.stop_probe();
        let address = probe_address(agent.spec.slot.as_ref(), agent.spec.port);
        let (front, key, port) = (Arc::downgrade(self), agent.key, agent.spec.port);
        agent.probe = Some(tokio::spawn(async move {
            let started = Instant::now();
            let mut told = false;
            loop {
                tokio::time::sleep(probe_interval(started.elapsed())).await;
                let answered = accepts(&address).await;
                let Some(front) = front.upgrade() else { return };
                let mut state = front.lock();
                let Some(agent) = state.session_agent.as_mut().filter(|agent| agent.key == key && agent.run.as_deref() == Some(&run_id)) else {
                    return;
                };
                if answered {
                    agent.available_since = Some(Instant::now());
                    agent.probe = None;
                    emit(&mut state, json!({ "type": "agent", "state": "available" }));
                    return;
                }
                if unanswered(started.elapsed(), told) {
                    told = true;
                    let reason = format!("its port {port} accepted no connection within {} seconds", ANSWER_WITHIN.as_secs());
                    emit(&mut state, json!({ "type": "agent", "state": "unavailable", "reason": reason }));
                }
            }
        }));
    }

    /// What the agent's slot `slot_id` reported, under the state's lock.
    pub(crate) fn on_agent_event(self: &Arc<Self>, state: &mut super::State, slot_id: u64, event: SlotEvent) {
        let Some(agent) = state.session_agent.as_mut().filter(|agent| agent.slot.as_ref().is_some_and(|(_, id)| *id == slot_id)) else {
            return;
        };
        match event {
            SlotEvent::Output(frame) => {
                let Ok((_, stream, payload)) = decode_output_frame(&frame) else { return };
                let (index, label) = if stream == OutputStream::Stderr { (1, "stderr") } else { (0, "stdout") };
                let name = agent.spec.name.clone();
                agent.lines[index].feed(payload, |line| log_line(&name, label, &line));
            }
            SlotEvent::Message(SupervisorMessage::Started { run_id }) => {
                if agent.started.is_some() && agent.run.as_deref() == Some(run_id.as_str()) {
                    return;
                }
                // A run the slot already held (its container outlived a front) is adopted.
                agent.run = Some(run_id.clone());
                agent.started = Some(Instant::now());
                agent.available_since = None;
                self.start_probe(agent, run_id);
                emit(state, json!({ "type": "agent", "state": "running" }));
            }
            SlotEvent::Message(SupervisorMessage::Exited { run_id, code, signal }) => {
                if agent.run.as_deref() != Some(run_id.as_str()) {
                    return;
                }
                let ended = match (code, signal) {
                    (_, Some(signal)) => json!({ "signal": signal }),
                    (Some(code), None) => json!({ "code": code }),
                    (None, None) => json!({ "reason": AGENT_PROCESS_ENDED }),
                };
                let after = agent.after;
                self.agent_ended(state, ended, after);
            }
            SlotEvent::Message(SupervisorMessage::Failed { run_id, reason }) => {
                if agent.run.as_deref() != Some(run_id.as_str()) {
                    return;
                }
                log::warn(&format!("the session agent {}: its process could not be started: {reason}", agent.spec.name));
                let after = agent.after;
                self.agent_ended(state, json!({ "reason": AGENT_NOT_STARTED }), after);
            }
            SlotEvent::Message(SupervisorMessage::Refused { run_id, code }) => {
                log::warn(&format!("the session agent's slot refused its run {run_id}: {code:?}"));
            }
            SlotEvent::Message(SupervisorMessage::Hello { .. }) => {}
        }
    }

    /// Stops it for the front's own stop: nothing follows. Its slot and run, when live.
    pub(crate) fn release_agent(state: &mut super::State, grace: Duration) -> bool {
        let Some(agent) = state.session_agent.as_mut() else { return false };
        agent.stop_timer();
        agent.stop_probe();
        agent.after = After::Release;
        match (&agent.run, agent.slot()) {
            (Some(run_id), Some(slot)) => {
                slot.stop(run_id, grace.as_millis() as u64);
                true
            }
            _ => false,
        }
    }

    pub(crate) fn agent_alive(state: &super::State) -> bool {
        state.session_agent.as_ref().is_some_and(|agent| agent.run.is_some())
    }
}

fn log_line(name: &str, stream: &str, line: &str) {
    log::info(&format!("session agent {name} ({stream}): {line}"));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn output_is_cut_into_bounded_single_lines() {
        let mut lines = Lines::default();
        let mut seen = Vec::new();
        lines.feed(b"one\r\ntw", |line| seen.push(line));
        lines.feed(b"o\x1b[1m\n", |line| seen.push(line));
        let long = vec![b'x'; LOG_LINE_BYTES + 10];
        lines.feed(&long, |line| seen.push(line));
        lines.feed(b"\nrest", |line| seen.push(line));
        lines.finish(|line| seen.push(line));
        assert_eq!(seen[..2], ["one".to_string(), "two\u{fffd}[1m".to_string()]);
        assert_eq!(seen[2].len(), LOG_LINE_BYTES + '…'.len_utf8());
        assert_eq!(seen[3], "rest");
    }

    /// An agent whose process ends again and again, on a clock the test moves.
    #[test]
    fn an_agent_that_keeps_ending_is_started_again_after_a_pause_that_doubles_to_its_most_and_never_gives_up() {
        let mut backoff = Backoff::new();
        let secs = Duration::from_secs;
        let pauses: Vec<Duration> = (0..12).map(|_| backoff.after_ending(None, 0.0)).collect();
        let wanted = [1, 2, 4, 8, 16, 32, 64, 128, 256, 300, 300, 300].map(secs);
        assert_eq!(pauses, wanted);
        // The jitter adds up to a fifth, never more, never less than nothing.
        let mut jittered = Backoff::new();
        assert_eq!(jittered.after_ending(None, 1.0), Duration::from_millis(1200));
        assert_eq!(jittered.after_ending(None, 7.0), Duration::from_millis(2400));
        assert_eq!(jittered.after_ending(None, -1.0), secs(4));
        // Available for less than a minute keeps the pause growing; for a minute begins it again.
        assert_eq!(backoff.after_ending(Some(secs(59)), 0.0), secs(300));
        assert_eq!(backoff.after_ending(Some(secs(60)), 0.0), secs(1));
        assert_eq!(backoff.after_ending(None, 0.0), secs(2));
        backoff.reset();
        assert_eq!(backoff.after_ending(None, 0.0), secs(1));
    }

    #[test]
    fn its_port_is_tried_twice_a_second_then_every_five_seconds_and_unavailable_told_once_a_minute_passed() {
        let at = Duration::from_millis;
        assert_eq!(probe_interval(at(0)), PROBE_EARLY);
        assert_eq!(probe_interval(at(59_999)), PROBE_EARLY);
        assert_eq!(probe_interval(at(60_000)), PROBE_LATE);
        // On a clock moved by the tries' own intervals, it is told unanswered once, at the first try past a minute.
        let (mut since, mut told, mut tellings) = (Duration::ZERO, false, Vec::new());
        while since < Duration::from_secs(80) {
            since += probe_interval(since);
            if unanswered(since, told) {
                told = true;
                tellings.push(since);
            }
        }
        assert_eq!(tellings, [Duration::from_secs(60)]);
    }

    #[test]
    fn its_port_is_tried_in_its_slot_container_or_on_loopback() {
        let slot = |address: &str| SlotAddress { address: address.into(), token: "t".into() };
        assert_eq!(probe_address(None, 8787), "127.0.0.1:8787");
        assert_eq!(probe_address(Some(&slot("10.9.0.4:7070")), 8787), "10.9.0.4:8787");
        assert_eq!(probe_address(Some(&slot("[fd00::4]:7070")), 8787), "[fd00::4]:8787");
        assert_eq!(probe_address(Some(&slot("agent.telo-session-k3x9q2.svc:7070")), 8787), "agent.telo-session-k3x9q2.svc:8787");
    }
}
