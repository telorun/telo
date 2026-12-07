//! One slot's state: the live run, the run that ended last, the output ring and
//! the one connection driving it. Every rule of the slot protocol's idempotency
//! and ordering is decided here, under one lock — for an app container's
//! supervisor and for each of a front's local app slots alike. No Node twin —
//! the crate runs where no runtime is (see the crate README).

use std::fs::File;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{mpsc as std_mpsc, Arc, Mutex, MutexGuard};
use std::time::Duration;

use telo_process_containment::Owner;
use tokio::sync::{mpsc, oneshot, Notify};

use crate::slot::output_ring::{OutputRing, RING_BYTES};
use crate::slot::protocol::{
    close_code, OutputStream, RefusalCode, RunRequest, SupervisorMessage, SupervisorState, GENERATION,
};
use crate::platform::process::{self, ExitOutcome, RunHandle, Terminal};
use crate::log;

/// How long a run's output may stay open after its process ended before the
/// run is reported ended anyway (a process that left the group holds it).
pub const DRAIN_AFTER_EXIT: Duration = Duration::from_secs(2);
/// What a connection may have queued and unsent before it is dropped as
/// backlogged; the front reconnects and is replayed from the ring.
pub const MAX_PENDING_BYTES: usize = 4 * RING_BYTES;
const READ_CHUNK: usize = 16 * 1024;

pub enum Outgoing {
    Text(String),
    Binary(Vec<u8>),
}

impl Outgoing {
    fn len(&self) -> usize {
        match self {
            Outgoing::Text(text) => text.len(),
            Outgoing::Binary(bytes) => bytes.len(),
        }
    }
}

/// The handles one connection's writer is driven through.
pub struct ConnectionHandles {
    pub outgoing: mpsc::UnboundedSender<Outgoing>,
    /// The close to send; with `flush`, after what is already queued.
    pub close: oneshot::Sender<ConnectionClose>,
    pub pending: Arc<AtomicUsize>,
}

pub struct ConnectionClose {
    pub code: u16,
    pub reason: String,
    pub flush: bool,
}

struct Connection {
    id: u64,
    handles: ConnectionHandles,
}

impl Connection {
    /// `false` when the connection is too far behind to take more.
    fn offer(&self, message: Outgoing) -> bool {
        let len = message.len();
        if self.handles.pending.load(Ordering::Acquire) + len > MAX_PENDING_BYTES {
            return false;
        }
        self.handles.pending.fetch_add(len, Ordering::AcqRel);
        // A writer that is gone has a reader that already ended the connection.
        self.handles.outgoing.send(message).is_ok()
    }

    fn close(self, code: u16, reason: String) {
        self.close_with(ConnectionClose { code, reason, flush: false });
    }

    fn close_with(self, close: ConnectionClose) {
        // Refused only when the writer already ended, which closed the socket.
        let _ = self.handles.close.send(close);
    }
}

#[derive(Clone)]
enum Ending {
    Exited(ExitOutcome),
    Failed(String),
}

struct LiveRun {
    run_id: String,
    epoch: u64,
    pid: u32,
    handle: RunHandle,
    stdin: std_mpsc::Sender<Vec<u8>>,
    terminal: Option<Terminal>,
    open_streams: usize,
    exit: Option<ExitOutcome>,
    stopping: bool,
}

struct State {
    live: Option<LiveRun>,
    last_ended: Option<(String, Ending)>,
    ring: OutputRing,
    connection: Option<Connection>,
    next_epoch: u64,
    shutting_down: bool,
}

pub struct Supervisor {
    state: Mutex<State>,
    /// Where the supervisor's timers run, from whichever thread reports an exit.
    runtime: tokio::runtime::Handle,
    workspace: PathBuf,
    instance: String,
    /// What contains each run, so it ends with this process however it ends.
    containment: Owner,
    /// Notified when the live run ends during shutdown.
    pub idle: Notify,
}

impl Supervisor {
    pub fn new(workspace: PathBuf, instance: String, containment: Owner) -> Self {
        Supervisor {
            state: Mutex::new(State {
                live: None,
                last_ended: None,
                ring: OutputRing::new(RING_BYTES),
                connection: None,
                next_epoch: 1,
                shutting_down: false,
            }),
            runtime: tokio::runtime::Handle::current(),
            workspace,
            instance,
            containment,
            idle: Notify::new(),
        }
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Makes `id` THE connection: answers `hello`, replays every retained frame
    /// above `last_seq`, then streams live — in one step, so nothing is lost or
    /// sent twice between the replay and the live output.
    pub fn attach(&self, id: u64, handles: ConnectionHandles, last_seq: u32) {
        let mut state = self.lock();
        if let Some(previous) = state.connection.take() {
            log::info(&format!("connection {} superseded by connection {id}", previous.id));
            previous.close(close_code::SUPERSEDED, "another front connection said hello".into());
        }
        let hello = SupervisorMessage::Hello {
            generation: GENERATION,
            instance: self.instance.clone(),
            state: if state.live.is_some() { SupervisorState::Running } else { SupervisorState::Idle },
            run_id: state.live.as_ref().map(|live| live.run_id.clone()),
        };
        let connection = Connection { id, handles };
        let mut accepted = connection.offer(Outgoing::Text(hello.encode()));
        for frame in state.ring.after(last_seq) {
            if !accepted {
                break;
            }
            accepted = connection.offer(Outgoing::Binary(frame.clone()));
        }
        if accepted {
            state.connection = Some(connection);
        } else {
            log::warn(&format!("connection {id} could not take its replay"));
            connection.close(close_code::BACKLOGGED, "the replay exceeded the connection's queue".into());
        }
    }

    pub fn detach(&self, id: u64) {
        let mut state = self.lock();
        if state.connection.as_ref().is_some_and(|connection| connection.id == id) {
            state.connection = None;
        }
    }

    pub fn close_connection(&self, id: u64, code: u16, reason: String) {
        let mut state = self.lock();
        if state.connection.as_ref().is_some_and(|connection| connection.id == id) {
            if let Some(connection) = state.connection.take() {
                connection.close(code, reason);
            }
        }
    }

    pub fn handle_run(self: &Arc<Self>, request: RunRequest) {
        let mut state = self.lock();
        if let Some(live) = &state.live {
            let message = if live.run_id == request.run_id {
                SupervisorMessage::Started { run_id: request.run_id }
            } else {
                SupervisorMessage::Refused { run_id: request.run_id, code: RefusalCode::RunActive }
            };
            send(&mut state, message);
            return;
        }
        if let Some((run_id, ending)) = &state.last_ended {
            if *run_id == request.run_id {
                let message = ending_message(run_id, ending);
                send(&mut state, message);
                return;
            }
        }
        if state.shutting_down {
            let reason = "the supervisor is shutting down".to_string();
            send(&mut state, SupervisorMessage::Failed { run_id: request.run_id, reason });
            return;
        }
        let spawned = {
            let _spawning = process::spawn_lock();
            process::spawn(&request, &self.workspace, &self.containment)
        };
        let run = match spawned {
            Ok(run) => run,
            Err(error) => {
                let reason = format!("cannot start {:?}: {error}", request.argv[0]);
                log::warn(&format!("run {}: {reason}", request.run_id));
                state.last_ended = Some((request.run_id.clone(), Ending::Failed(reason.clone())));
                send(&mut state, SupervisorMessage::Failed { run_id: request.run_id, reason });
                return;
            }
        };
        let epoch = state.next_epoch;
        state.next_epoch += 1;
        log::info(&format!("run {} started as pid {}", request.run_id, run.pid));
        let watcher = Arc::clone(self);
        let pid = run.pid;
        process::watch_exit(&run, Box::new(move |outcome| watcher.child_exited(pid, outcome)));
        let mut open_streams = 0;
        for (stream, file) in run.output {
            let supervisor = Arc::clone(self);
            let run_id = request.run_id.clone();
            let started = std::thread::Builder::new()
                .name(format!("output-{}", stream.code()))
                .spawn(move || read_output(supervisor, epoch, stream, file, run_id));
            match started {
                Ok(_) => open_streams += 1,
                Err(error) => {
                    log::error(&format!("run {}: cannot read its output: {error}", request.run_id));
                    kill_or_log(&run.handle, &request.run_id);
                }
            }
        }
        let (stdin, input) = std_mpsc::channel::<Vec<u8>>();
        let input_run = request.run_id.clone();
        let stdin_file = run.stdin;
        if let Err(error) = std::thread::Builder::new()
            .name("input".into())
            .spawn(move || write_input(input, stdin_file, input_run))
        {
            log::error(&format!("run {}: cannot write its input: {error}", request.run_id));
        }
        state.live = Some(LiveRun {
            run_id: request.run_id.clone(),
            epoch,
            pid: run.pid,
            handle: run.handle,
            stdin,
            terminal: run.terminal,
            open_streams,
            exit: None,
            stopping: false,
        });
        send(&mut state, SupervisorMessage::Started { run_id: request.run_id });
    }

    pub fn handle_stop(self: &Arc<Self>, run_id: String, grace_ms: u64) {
        let mut state = self.lock();
        if let Some(live) = state.live.as_mut().filter(|live| live.run_id == run_id) {
            if live.exit.is_none() && !live.stopping {
                live.stopping = true;
                log::info(&format!("run {run_id}: stopping with {}, killed after {grace_ms} ms", process::TERMINATE_NAME));
                terminate_or_log(&live.handle, &run_id);
                let epoch = live.epoch;
                let supervisor = Arc::clone(self);
                self.runtime.spawn(async move {
                    tokio::time::sleep(Duration::from_millis(grace_ms)).await;
                    supervisor.kill_run(epoch);
                });
            }
            return;
        }
        let message = match &state.last_ended {
            Some((ended, ending)) if *ended == run_id => ending_message(ended, ending),
            _ => SupervisorMessage::Refused { run_id, code: RefusalCode::NoRun },
        };
        send(&mut state, message);
    }

    pub fn handle_resize(&self, cols: u16, rows: u16) {
        let state = self.lock();
        let Some(live) = state.live.as_ref().filter(|live| live.exit.is_none()) else {
            return;
        };
        if let Some(terminal) = &live.terminal {
            if let Err(error) = terminal.resize(cols, rows) {
                log::warn(&format!("run {}: resize failed: {error}", live.run_id));
            }
        }
    }

    /// Input with no live run is discarded.
    pub fn handle_stdin(&self, bytes: Vec<u8>) {
        let state = self.lock();
        if let Some(live) = &state.live {
            // Refused only once the writer ended, which logged why.
            let _ = live.stdin.send(bytes);
        }
    }

    /// `false` when the bytes belong to a run that already ended.
    fn push_output(&self, epoch: u64, stream: OutputStream, bytes: &[u8]) -> bool {
        let mut state = self.lock();
        if state.live.as_ref().map(|live| live.epoch) != Some(epoch) {
            return false;
        }
        match state.ring.push(stream, bytes) {
            Ok(frame) => {
                send_outgoing(&mut state, Outgoing::Binary(frame));
                true
            }
            Err(_) => {
                log::error("output seq exhausted its 32 bits; the supervisor exits");
                std::process::exit(70);
            }
        }
    }

    fn stream_closed(&self, epoch: u64) {
        let mut state = self.lock();
        if let Some(live) = state.live.as_mut().filter(|live| live.epoch == epoch) {
            live.open_streams -= 1;
            self.finish_if_done(&mut state);
        }
    }

    pub fn reap(self: &Arc<Self>) {
        let ended = {
            let _reaping = process::spawn_lock();
            process::reap_all()
        };
        match ended {
            Ok(ended) => {
                for (pid, outcome) in ended {
                    self.child_exited(pid, outcome);
                }
            }
            Err(error) => log::error(&format!("reaping children failed: {error}")),
        }
    }

    /// A child process ended; anything but this supervisor's live run is ignored.
    pub fn child_exited(self: &Arc<Self>, pid: u32, outcome: ExitOutcome) {
        let mut state = self.lock();
        let Some(live) = state.live.as_mut().filter(|live| live.pid == pid && live.exit.is_none()) else {
            return;
        };
        log::info(&format!("run {} ended: {outcome:?}", live.run_id));
        live.exit = Some(outcome);
        // What the run left in its group goes with it.
        process::reaped(&live.handle);
        process::release_terminal(&mut live.terminal);
        if live.open_streams > 0 {
            let epoch = live.epoch;
            let supervisor = Arc::clone(self);
            self.runtime.spawn(async move {
                tokio::time::sleep(DRAIN_AFTER_EXIT).await;
                supervisor.end_draining(epoch);
            });
        }
        self.finish_if_done(&mut state);
    }

    fn kill_run(&self, epoch: u64) {
        let state = self.lock();
        if let Some(live) = state.live.as_ref().filter(|live| live.epoch == epoch && live.exit.is_none()) {
            log::info(&format!("run {}: grace elapsed, killing it", live.run_id));
            kill_or_log(&live.handle, &live.run_id);
        }
    }

    fn end_draining(&self, epoch: u64) {
        let mut state = self.lock();
        if let Some(live) = state.live.as_mut().filter(|live| live.epoch == epoch) {
            log::warn(&format!(
                "run {}: its output is still open {} ms after it ended; reporting it ended",
                live.run_id,
                DRAIN_AFTER_EXIT.as_millis()
            ));
            live.open_streams = 0;
            self.finish_if_done(&mut state);
        }
    }

    fn finish_if_done(&self, state: &mut State) {
        let done = state.live.as_ref().is_some_and(|live| live.exit.is_some() && live.open_streams == 0);
        if !done {
            return;
        }
        let Some(live) = state.live.take() else {
            return;
        };
        let ending = Ending::Exited(live.exit.expect("checked above"));
        let message = ending_message(&live.run_id, &ending);
        state.last_ended = Some((live.run_id, ending));
        send(state, message);
        if state.shutting_down {
            self.idle.notify_one();
        }
    }

    /// `true` while a run is live: the caller waits for `idle`.
    pub fn begin_shutdown(&self) -> bool {
        let mut state = self.lock();
        state.shutting_down = true;
        match &state.live {
            None => false,
            Some(live) => {
                if live.exit.is_none() {
                    log::info(&format!("run {}: forwarding {}", live.run_id, process::TERMINATE_NAME));
                    terminate_or_log(&live.handle, &live.run_id);
                }
                true
            }
        }
    }

    /// Closes the connection after everything already queued on it.
    pub fn end_connection(&self, code: u16, reason: &str) {
        let mut state = self.lock();
        if let Some(connection) = state.connection.take() {
            connection.close_with(ConnectionClose { code, reason: reason.to_string(), flush: true });
        }
    }
}

fn ending_message(run_id: &str, ending: &Ending) -> SupervisorMessage {
    let run_id = run_id.to_string();
    match ending {
        Ending::Exited(ExitOutcome::Code(code)) => SupervisorMessage::Exited { run_id, code: Some(*code), signal: None },
        Ending::Exited(ExitOutcome::Signal(signal)) => {
            SupervisorMessage::Exited { run_id, code: None, signal: Some(signal.clone()) }
        }
        Ending::Failed(reason) => SupervisorMessage::Failed { run_id, reason: reason.clone() },
    }
}

fn send(state: &mut State, message: SupervisorMessage) {
    send_outgoing(state, Outgoing::Text(message.encode()));
}

/// A message with no connection to take it is not queued: a reconnecting front
/// learns the state from `hello`, the output from the ring, and an ending by
/// asking again.
fn send_outgoing(state: &mut State, message: Outgoing) {
    let Some(connection) = &state.connection else {
        return;
    };
    if !connection.offer(message) {
        if let Some(connection) = state.connection.take() {
            log::warn(&format!("connection {} is backlogged; dropping it", connection.id));
            connection.close(close_code::BACKLOGGED, "the front is not reading its output".into());
        }
    }
}

fn terminate_or_log(handle: &RunHandle, run_id: &str) {
    if let Err(error) = process::terminate(handle) {
        log::error(&format!("run {run_id}: cannot end its process group: {error}"));
    }
}

fn kill_or_log(handle: &RunHandle, run_id: &str) {
    if let Err(error) = process::kill(handle) {
        log::error(&format!("run {run_id}: cannot kill its process group: {error}"));
    }
}

fn read_output(supervisor: Arc<Supervisor>, epoch: u64, stream: OutputStream, mut file: File, run_id: String) {
    let mut buffer = vec![0u8; READ_CHUNK];
    let mut late_reported = false;
    loop {
        match file.read(&mut buffer) {
            Ok(0) => break,
            Ok(n) => {
                if !supervisor.push_output(epoch, stream, &buffer[..n]) && !late_reported {
                    late_reported = true;
                    log::warn(&format!("run {run_id}: output after it ended is dropped"));
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(error) if process::is_end_of_output(stream, &error) => break,
            Err(error) => {
                log::error(&format!("run {run_id}: reading its output failed: {error}"));
                break;
            }
        }
    }
    supervisor.stream_closed(epoch);
}

fn write_input(input: std_mpsc::Receiver<Vec<u8>>, mut file: File, run_id: String) {
    for bytes in input {
        if let Err(error) = file.write_all(&bytes) {
            log::warn(&format!("run {run_id}: its stdin is closed ({error}); further input is discarded"));
            return;
        }
    }
}
