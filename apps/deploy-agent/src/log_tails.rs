//! Output somebody asked to see, sent in batches: in order, each once, and never left out in silence. No
//! Node twin.

use std::cell::{Cell, RefCell};
use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::future::Future;
use std::pin::Pin;
use std::rc::Rc;
use std::time::Duration;

use telo_deploy_agent_protocol::bounds::{
    LOG_BATCH_BYTES, LOG_BATCH_ENTRIES, LOG_FLUSH, LOG_TAILS_BYTES, LOG_TAIL_BYTES,
};
use telo_deploy_agent_protocol::{
    LogBatch, LogEnd, LogEntry, LogGap, LogGapReason, LogInstance, LogLive, LogTail, PresentLogTail, Redactor,
};
use tokio::task::{spawn_local, JoinHandle};
use tokio::time::{sleep, sleep_until, Instant};

use crate::bounds::TAILS;
use crate::control_plane::{Backoff, CallError, ControlPlane};
use crate::driver::{Driver, Output, OutputRequest, Session};
use crate::instants::{now, parse, this_instant};
use crate::log_lines::{entry, Line};

pub struct Tails {
    driver: Rc<dyn Driver>,
    session: Rc<Session>,
    open: RefCell<BTreeMap<String, JoinHandle<()>>>,
    /// Held back by all of them.
    held: Rc<Cell<usize>>,
}

impl Tails {
    pub fn new(driver: Rc<dyn Driver>, session: Rc<Session>) -> Self {
        Self { driver, session, open: RefCell::default(), held: Rc::default() }
    }

    /// The tails that are open.
    pub fn open(&self) -> Vec<String> {
        self.open.borrow().keys().cloned().collect()
    }

    /// Opens the present tails of an answer, and ends its absent ones and those `ended` names.
    pub fn take(&self, tails: &[LogTail], ended: &BTreeSet<String>) {
        let mut open = self.open.borrow_mut();
        let mut wanted = BTreeMap::new();
        for tail in tails {
            match tail {
                LogTail::Present(tail) => drop(wanted.insert(tail.id.clone(), tail)),
                LogTail::Absent(tail) => {
                    if let Some(task) = open.remove(&tail.id) {
                        task.abort();
                    }
                }
            }
        }
        // One that is not named any more is one nobody reads.
        open.retain(|id, task| {
            let kept = !ended.contains(id);
            if !kept {
                task.abort();
            }
            kept
        });
        for (id, tail) in wanted {
            let expired = parse(&tail.expires_at).is_none_or(|at| at <= now());
            let running = open.values().filter(|task| !task.is_finished()).count();
            if open.contains_key(&id) || expired || running >= TAILS {
                continue;
            }
            let sender = TailSender {
                driver: Rc::clone(&self.driver),
                session: Rc::clone(&self.session),
                item: tail.clone(),
                queue: Queue { entries: VecDeque::new(), bytes: 0, dropped: 0, held: Rc::clone(&self.held) },
                sequence: 0,
                redactors: BTreeMap::new(),
            };
            open.insert(id, spawn_local(sender.run()));
        }
    }
}

impl Drop for Tails {
    fn drop(&mut self) {
        for task in self.open.borrow().values() {
            task.abort();
        }
    }
}

/// Entries that were not sent yet, the oldest going first past what is held.
struct Queue {
    entries: VecDeque<(LogEntry, usize)>,
    bytes: usize,
    dropped: u64,
    held: Rc<Cell<usize>>,
}

impl Queue {
    fn push(&mut self, entry: LogEntry) {
        let size = serde_json::to_vec(&entry).map_or(0, |bytes| bytes.len());
        self.entries.push_back((entry, size));
        self.bytes += size;
        self.held.set(self.held.get() + size);
        while self.bytes > LOG_TAIL_BYTES || self.held.get() > LOG_TAILS_BYTES {
            let Some((entry, _)) = self.pop() else { break };
            self.dropped += u64::from(matches!(entry, LogEntry::Line(_)));
        }
    }

    fn pop(&mut self) -> Option<(LogEntry, usize)> {
        let (entry, size) = self.entries.pop_front()?;
        self.bytes -= size;
        self.held.set(self.held.get().saturating_sub(size));
        Some((entry, size))
    }

    /// Whether there is enough for a batch that need not wait for more.
    fn full(&self) -> bool {
        self.entries.len() >= LOG_BATCH_ENTRIES || self.bytes >= LOG_BATCH_BYTES / 2
    }

    fn is_empty(&self) -> bool {
        self.entries.is_empty() && self.dropped == 0
    }

    fn batch(&mut self) -> Vec<LogEntry> {
        /// Around the entries of a batch.
        const ENVELOPE: usize = 1024;
        let mut batch = Vec::new();
        let mut bytes = ENVELOPE;
        if self.dropped > 0 {
            batch.push(LogEntry::Gap(LogGap {
                at: this_instant(),
                instance: None,
                reason: LogGapReason::RateLimited,
                dropped: Some(std::mem::take(&mut self.dropped)),
            }));
        }
        while let Some((_, size)) = self.entries.front() {
            bytes += size + 1;
            if batch.len() >= LOG_BATCH_ENTRIES || (bytes > LOG_BATCH_BYTES && !batch.is_empty()) {
                break;
            }
            batch.extend(self.pop().map(|(entry, _)| entry));
        }
        batch
    }
}

impl Drop for Queue {
    fn drop(&mut self) {
        self.held.set(self.held.get().saturating_sub(self.bytes));
    }
}

/// How a batch went: the next sequence, or `None` for nobody reading the tail any more.
type Sent = Pin<Box<dyn Future<Output = Option<u64>>>>;

struct TailSender {
    driver: Rc<dyn Driver>,
    session: Rc<Session>,
    item: PresentLogTail,
    queue: Queue,
    sequence: u64,
    redactors: BTreeMap<String, Option<Rc<Redactor>>>,
}

impl TailSender {
    async fn run(mut self) {
        let left = parse(&self.item.expires_at).unwrap_or(0).saturating_sub(now());
        let expires = Instant::now() + Duration::from_millis(u64::try_from(left).unwrap_or(0));
        tokio::select! {
            () = self.send() => {}
            () = sleep_until(expires) => {}
        }
    }

    async fn send(&mut self) {
        let request = OutputRequest {
            environment_id: self.item.environment_id.clone(),
            follow: self.item.follow,
            since: self.item.since.clone(),
            until: self.item.until.clone(),
            tail: self.item.tail,
            instances: self.item.instances.clone(),
        };
        let mut output = self.driver.output(request).await;
        let mut reading = true;
        let mut sending: Option<Sent> = None;
        let mut flush: Option<Instant> = None;
        loop {
            if sending.is_none() && !self.queue.is_empty() && (self.queue.full() || !reading || due(flush)) {
                let batch = self.queue.batch();
                flush = None;
                sending = Some(Box::pin(deliver(Rc::clone(&self.session), self.item.id.clone(), self.sequence, batch)));
            }
            if sending.is_none() && self.queue.is_empty() && !reading {
                return;
            }
            if sending.is_none() && !self.queue.is_empty() && flush.is_none() {
                flush = Some(Instant::now() + LOG_FLUSH);
            }
            let waiting = async {
                match flush {
                    Some(at) => sleep_until(at).await,
                    None => std::future::pending().await,
                }
            };
            let delivered = async {
                match sending.as_mut() {
                    Some(sending) => sending.await,
                    None => std::future::pending().await,
                }
            };
            tokio::select! {
                next = delivered => match next {
                    Some(next) => {
                        self.sequence = next;
                        sending = None;
                    }
                    None => return,
                },
                // While a batch is on its way, what comes is held back, up to the bounds of it.
                read = output.recv(), if reading => match read {
                    Some(read) => self.take(read).await,
                    None => reading = false,
                },
                () = waiting => {}
            }
        }
    }

    async fn take(&mut self, output: Output) {
        let entry = match output {
            Output::Line { time, instance, deployment_id, run, stream, bytes, cut } => {
                match self.redactor(&deployment_id).await {
                    Some(redactor) => {
                        let line = Line { time, instance, deployment_id, run, stream, bytes, cut };
                        entry(line, &redactor, &self.item)
                    }
                    None => Some(LogEntry::Gap(LogGap {
                        at: this_instant(),
                        instance: Some(instance),
                        reason: LogGapReason::HistoryUnavailable,
                        dropped: Some(1),
                    })),
                }
            }
            Output::Instance { instance, deployment_id, state, run } => {
                self.redactors.clear();
                let deployment_id = (!deployment_id.is_empty()).then_some(deployment_id);
                Some(LogEntry::Instance(LogInstance { at: this_instant(), instance, deployment_id, state, run }))
            }
            Output::Gap { instance, reason, dropped } => {
                Some(LogEntry::Gap(LogGap { at: this_instant(), instance, reason, dropped }))
            }
            Output::Live => Some(LogEntry::Live(LogLive { at: this_instant() })),
            Output::End(code, message) => Some(LogEntry::End(LogEnd { code, message })),
        };
        if let Some(entry) = entry {
            self.queue.push(entry);
        }
    }

    async fn redactor(&mut self, deployment_id: &str) -> Option<Rc<Redactor>> {
        if let Some(Some(known)) = self.redactors.get(deployment_id) {
            return Some(Rc::clone(known));
        }
        let redactor = self.driver.redactor(&self.item.environment_id, deployment_id).await;
        self.redactors.insert(deployment_id.to_owned(), redactor.clone());
        redactor
    }
}

fn due(at: Option<Instant>) -> bool {
    at.is_some_and(|at| at <= Instant::now())
}

/// Sends one batch until it is taken, and answers the sequence of the next.
async fn deliver(session: Rc<Session>, tail: String, sequence: u64, entries: Vec<LogEntry>) -> Option<u64> {
    let control_plane: &ControlPlane = &session.control_plane;
    let mut backoff = Backoff::default();
    let mut batch = LogBatch { tail_id: tail, sequence, entries };
    let mut repeated = false;
    loop {
        match control_plane.log_batch(&batch).await {
            Ok(answer) if answer.stop => return None,
            Ok(answer) if answer.next == batch.sequence + 1 || repeated => return Some(answer.next),
            // Batches of an earlier start of this agent took its number: it is sent under the next.
            Ok(answer) => batch.sequence = answer.next,
            Err(CallError::Refused { code, status: 412, detail, .. }) => {
                tracing::warn!(tail = batch.tail_id, code, detail, "a tail's batch is out of its turn");
                return None;
            }
            Err(error) => match error.again() {
                Some(pause) => {
                    // It may have been taken, with only its answer lost.
                    repeated = matches!(error, CallError::Unreachable(_));
                    sleep(backoff.next(pause)).await;
                }
                None => {
                    tracing::warn!(tail = batch.tail_id, why = %error, "a tail is ended");
                    return None;
                }
            },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_is_held_back_is_bounded_and_what_went_is_told() {
        let held = Rc::new(Cell::new(0));
        let queue = || Queue { entries: VecDeque::new(), bytes: 0, dropped: 0, held: Rc::clone(&held) };
        let line = || {
            let content = telo_deploy_agent_protocol::LogText { text: "x".repeat(15_000) };
            LogEntry::Line(telo_deploy_agent_protocol::LogLine {
                time: this_instant(),
                instance: "a".into(),
                deployment_id: None,
                run: 0,
                stream: None,
                truncated: false,
                content: telo_deploy_agent_protocol::LogContent::Text(content),
            })
        };
        let mut queues = [queue(), queue(), queue()];
        for queue in &mut queues {
            for _ in 0..400 {
                queue.push(line());
            }
            assert!(queue.bytes <= LOG_TAIL_BYTES && queue.dropped > 0 && held.get() <= LOG_TAILS_BYTES);
        }
        let batch = queues[0].batch();
        assert!(matches!(&batch[0], LogEntry::Gap(gap) if gap.dropped.is_some_and(|dropped| dropped > 0)));
        assert!(batch.len() <= LOG_BATCH_ENTRIES && serde_json::to_vec(&batch).unwrap().len() <= LOG_BATCH_BYTES);
        drop(queues);
        assert_eq!(held.get(), 0);
    }
}
