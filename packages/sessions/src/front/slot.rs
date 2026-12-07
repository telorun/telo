//! The app-slot seam: one interface a front drives each app through, whether
//! the slot is a local process supervisor in the front's own process (host,
//! systemd, a Kubernetes pod) or an app container's supervisor reached over the
//! slot protocol (docker, `remote_slot`). Both speak the slot protocol's messages
//! and output frames, so the front treats them alike. No Node twin — the crate
//! runs where no runtime is (see the crate README).

use std::collections::BTreeMap;
use std::future::Future;
use std::io;
use std::net::Ipv4Addr;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::TcpStream;
use tokio::sync::{mpsc, oneshot};
use tokio::task::JoinHandle;

use crate::platform::process::ExitOutcome;
use crate::platform::random;
use crate::slot::protocol::{decode_output_frame, RunRequest, SupervisorMessage, SupervisorState};
use crate::slot::supervisor::{ConnectionHandles, Outgoing, Supervisor};

/// What a slot reports, in its order: its messages and its output frames.
#[derive(Debug)]
pub enum SlotEvent {
    Message(SupervisorMessage),
    /// One output frame `[seq:4 BE][stream:1][payload]`, seqs growing for the slot's life.
    Output(Vec<u8>),
}

pub trait InspectStream: AsyncRead + AsyncWrite + Send + Unpin {}
impl<T: AsyncRead + AsyncWrite + Send + Unpin> InspectStream for T {}

pub type Connecting = Pin<Box<dyn Future<Output = io::Result<Box<dyn InspectStream>>> + Send>>;

pub trait AppSlot: Send + Sync {
    /// Starts a run; answered `started`, `failed`, `refused` or the ending of a
    /// run that already ended, as the slot protocol's `run` is. A relative
    /// `cwd` is the slot's workspace.
    fn run(&self, request: RunRequest);
    /// As the slot protocol's `stop`.
    fn stop(&self, run_id: &str, grace_ms: u64);
    fn resize(&self, cols: u16, rows: u16);
    fn stdin(&self, bytes: Vec<u8>);
    /// A connection to a loopback port of the machine the slot's run is on.
    fn connect(&self, port: u16) -> Connecting;
    /// A child process of this process ended (reaped on Unix by the front).
    fn child_exited(&self, pid: u32, outcome: &ExitOutcome);
}

/// What a slot's driver keeps across its attachments, so that one dropped and
/// made again loses nothing (slot protocol § 5): the runs asked and not yet
/// answered, the run believed live, and the stop asked of it.
#[derive(Default)]
pub(crate) struct Reconciliation {
    asked: BTreeMap<String, RunRequest>,
    live: Option<String>,
    stopping: Option<(String, u64)>,
}

impl Reconciliation {
    pub(crate) fn asked(&mut self, request: &RunRequest) {
        self.asked.insert(request.run_id.clone(), request.clone());
    }

    pub(crate) fn stopping(&mut self, run_id: &str, grace_ms: u64) {
        if self.live.as_deref() == Some(run_id) {
            self.stopping = Some((run_id.to_string(), grace_ms));
        }
    }

    /// Takes in what the slot said.
    pub(crate) fn observed(&mut self, message: &SupervisorMessage) {
        match message {
            SupervisorMessage::Started { run_id } => {
                self.asked.remove(run_id);
                self.live = Some(run_id.clone());
            }
            SupervisorMessage::Exited { run_id, .. } | SupervisorMessage::Failed { run_id, .. } => {
                self.asked.remove(run_id);
                if self.live.as_deref() == Some(run_id) {
                    self.live = None;
                    self.stopping = None;
                }
            }
            SupervisorMessage::Refused { run_id, .. } => {
                self.asked.remove(run_id);
            }
            SupervisorMessage::Hello { .. } => {}
        }
    }

    /// The live run as the slot's `hello` names it: what to report (its run
    /// started, when it was not known) and what to ask again — each run not yet
    /// answered, the stop of a run still live, and the ending of a run believed
    /// live that the slot no longer runs.
    pub(crate) fn attached(&mut self, state: SupervisorState, run_id: Option<&str>) -> (Option<SupervisorMessage>, Vec<Ask>) {
        let running = (state == SupervisorState::Running).then_some(run_id).flatten();
        let mut asks = Vec::new();
        let mut report = None;
        if let Some(believed) = self.live.clone().filter(|believed| Some(believed.as_str()) != running) {
            asks.push(Ask::Stop(believed, 0));
            self.stopping = None;
        }
        if let Some(running) = running {
            if self.live.as_deref() != Some(running) {
                report = Some(SupervisorMessage::Started { run_id: running.to_string() });
                self.observed(report.as_ref().expect("just set"));
            }
            if let Some((run_id, grace)) = self.stopping.clone().filter(|(run_id, _)| run_id == running) {
                asks.push(Ask::Stop(run_id, grace));
            }
        }
        for request in self.asked.values().filter(|request| Some(request.run_id.as_str()) != running) {
            asks.push(Ask::Run(request.clone()));
        }
        (report, asks)
    }

    /// The live run, forgotten: the process that ran it is gone.
    pub(crate) fn forget_live(&mut self) -> Option<String> {
        self.stopping = None;
        self.live.take()
    }

    /// Every run that is lost with the slot: the live one and each not yet answered.
    pub(crate) fn lost(&mut self) -> Vec<String> {
        let live = self.live.take();
        let mut lost: Vec<String> = std::mem::take(&mut self.asked).into_keys().filter(|run_id| Some(run_id) != live.as_ref()).collect();
        lost.extend(live);
        self.stopping = None;
        lost
    }
}

/// A message a reattached driver sends again.
#[derive(Debug, PartialEq)]
pub(crate) enum Ask {
    Run(RunRequest),
    Stop(String, u64),
}

/// A slot whose runs are children of the front itself: a slot supervisor in
/// process, attached through channels instead of a WebSocket. Reports go to
/// `events`, tagged with the slot's key.
pub struct LocalSlot {
    supervisor: Arc<Supervisor>,
    reconciliation: Arc<std::sync::Mutex<Reconciliation>>,
    pump: JoinHandle<()>,
}

impl LocalSlot {
    pub fn start<K: Clone + Send + 'static>(
        key: K,
        workspace: PathBuf,
        events: mpsc::UnboundedSender<(K, SlotEvent)>,
        containment: telo_process_containment::Owner,
    ) -> io::Result<Arc<LocalSlot>> {
        let supervisor = Arc::new(Supervisor::new(workspace, random::hex_id()?, containment));
        // Attached before any run can be asked of it, so nothing it answers finds no attachment.
        let attachment = Attachment::new(&supervisor, 1, 0);
        let reconciliation = Arc::new(std::sync::Mutex::new(Reconciliation::default()));
        let pump = tokio::spawn(pump(Arc::clone(&supervisor), Arc::clone(&reconciliation), attachment, key, events));
        Ok(Arc::new(LocalSlot { supervisor, reconciliation, pump }))
    }

    fn reconciliation(&self) -> std::sync::MutexGuard<'_, Reconciliation> {
        self.reconciliation.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

impl Drop for LocalSlot {
    fn drop(&mut self) {
        self.pump.abort();
    }
}

/// One attachment to an in-process supervisor.
struct Attachment {
    id: u64,
    queued: mpsc::UnboundedReceiver<Outgoing>,
    pending: Arc<AtomicUsize>,
}

impl Attachment {
    fn new(supervisor: &Supervisor, id: u64, last_seq: u32) -> Attachment {
        let (outgoing, queued) = mpsc::unbounded_channel();
        let (close, closed) = oneshot::channel();
        let pending = Arc::new(AtomicUsize::new(0));
        supervisor.attach(id, ConnectionHandles { outgoing, close, pending: Arc::clone(&pending) }, last_seq);
        // A close is followed by the queue ending; what was queued before it still counts.
        drop(closed);
        Attachment { id, queued, pending }
    }
}

/// Forwards what the supervisor sends; attaches again from the last frame held
/// when it drops the attachment for falling behind, and asks again what that lost.
async fn pump<K: Clone>(
    supervisor: Arc<Supervisor>,
    reconciliation: Arc<std::sync::Mutex<Reconciliation>>,
    mut attachment: Attachment,
    key: K,
    events: mpsc::UnboundedSender<(K, SlotEvent)>,
) {
    let mut last_seq = 0u32;
    loop {
        while let Some(next) = attachment.queued.recv().await {
            let event = match next {
                Outgoing::Text(text) => {
                    attachment.pending.fetch_sub(text.len(), Ordering::AcqRel);
                    let message = match serde_json::from_str::<SupervisorMessage>(&text) {
                        Ok(message) => message,
                        Err(error) => {
                            crate::log::error(&format!("a local slot sent an unreadable message: {error}"));
                            continue;
                        }
                    };
                    let mut reconciliation = reconciliation.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
                    if let SupervisorMessage::Hello { state, run_id, .. } = &message {
                        if attachment.id == 1 {
                            continue;
                        }
                        let (report, asks) = reconciliation.attached(*state, run_id.as_deref());
                        drop(reconciliation);
                        if let Some(report) = report {
                            if events.send((key.clone(), SlotEvent::Message(report))).is_err() {
                                return;
                            }
                        }
                        for ask in asks {
                            match ask {
                                Ask::Run(request) => supervisor.handle_run(request),
                                Ask::Stop(run_id, grace) => supervisor.handle_stop(run_id, grace),
                            }
                        }
                        continue;
                    }
                    reconciliation.observed(&message);
                    SlotEvent::Message(message)
                }
                Outgoing::Binary(frame) => {
                    attachment.pending.fetch_sub(frame.len(), Ordering::AcqRel);
                    if let Ok((seq, _, _)) = decode_output_frame(&frame) {
                        last_seq = seq;
                    }
                    SlotEvent::Output(frame)
                }
            };
            if events.send((key.clone(), event)).is_err() {
                return;
            }
        }
        supervisor.detach(attachment.id);
        crate::log::warn(&format!("a local slot dropped the front's attachment; attaching again from seq {last_seq}"));
        attachment = Attachment::new(&supervisor, attachment.id + 1, last_seq);
    }
}

impl AppSlot for LocalSlot {
    fn run(&self, request: RunRequest) {
        self.reconciliation().asked(&request);
        self.supervisor.handle_run(request);
    }

    fn stop(&self, run_id: &str, grace_ms: u64) {
        self.reconciliation().stopping(run_id, grace_ms);
        self.supervisor.handle_stop(run_id.to_string(), grace_ms);
    }

    fn resize(&self, cols: u16, rows: u16) {
        self.supervisor.handle_resize(cols, rows);
    }

    fn stdin(&self, bytes: Vec<u8>) {
        self.supervisor.handle_stdin(bytes);
    }

    fn connect(&self, port: u16) -> Connecting {
        Box::pin(async move {
            let stream = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).await?;
            Ok(Box::new(stream) as Box<dyn InspectStream>)
        })
    }

    fn child_exited(&self, pid: u32, outcome: &ExitOutcome) {
        self.supervisor.child_exited(pid, outcome.clone());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::slot::protocol::IoMode;

    fn request(run_id: &str) -> RunRequest {
        RunRequest { run_id: run_id.into(), argv: vec!["telo".into()], env: BTreeMap::new(), cwd: ".".into(), io: IoMode::Streams, size: None }
    }

    #[test]
    fn a_reattachment_reports_a_run_it_missed_starting_and_asks_again_what_it_missed() {
        let mut reconciliation = Reconciliation::default();
        reconciliation.asked(&request("r1"));
        let (report, asks) = reconciliation.attached(SupervisorState::Running, Some("r1"));
        assert_eq!(report, Some(SupervisorMessage::Started { run_id: "r1".into() }));
        assert!(asks.is_empty());

        reconciliation.stopping("r1", 500);
        reconciliation.asked(&request("r2"));
        assert_eq!(reconciliation.attached(SupervisorState::Running, Some("r1")), (None, vec![Ask::Stop("r1".into(), 500), Ask::Run(request("r2"))]));
        // r1 ended unseen: its ending is asked for.
        assert_eq!(reconciliation.attached(SupervisorState::Idle, None), (None, vec![Ask::Stop("r1".into(), 0), Ask::Run(request("r2"))]));
    }
}
