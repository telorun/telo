//! A volume's copy on this side, as its item names it: a sender sends round after round through the control plane,
//! each round once its item asks for it, and a receiver applies each chunk as it arrives and verifies each round.
//! What a side did is kept (`Kind::Copy`, by the volume's id) before it is told, and its records are on disk beside
//! the volume, so a kill anywhere is the same step again. The steps are one implementation over a `CopySide`: this
//! machine's (the ledger, the volume's directory) and a cluster's copy Job's, which keeps its record through the
//! agent. The work on files runs on a thread of its own per step, never on the agent's. No Node twin.

use std::io;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::time::Duration;

use aws_lc_rs::digest::{Context, SHA256};
use serde::{Deserialize, Serialize};
use telo_agent_protocol::{CopyRole, DesiredVolume, ObservedCopy, Outcome, VolumeCopy};
use telorun_deploy_protocol::OutcomeCode;
use tokio::io::AsyncWriteExt;
use tokio::sync::{mpsc, oneshot, Notify};
use tokio::time::sleep;

use super::copy_receive::{apply_chunk, verify, Holding, ReceiveError};
use super::copy_send::{measure, send_round, CopyFiles};
use super::preparing::file_body;
use super::Machine;
use crate::bounds::RECONCILE;
use crate::control_plane::{Backoff, CallError, ChunkGot, ChunkPut, ControlPlane};
use crate::driver::Session;
use crate::driver::outcome;
use crate::files::{private_directory, remove_tree};
use crate::ledger::{read_document, write_document, Kind};

const MIB: u64 = 1024 * 1024;
/// How often a sender asks again whether what mounts its volume still runs, before a final round.
pub(crate) const UNMOUNTED_PAUSE: Duration = Duration::from_secs(1);

/// What one side of a copy did.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CopyRecord {
    pub id: String,
    pub sends: bool,
    /// A sender's newest round sent whole, and the round its base is.
    pub walked_round: u64,
    pub base_round: u64,
    /// The highest chunk the control plane stored of this side's.
    pub sent_chunk: u64,
    /// A receiver's highest chunk applied, and its newest round verified.
    pub applied_chunk: u64,
    pub verified_round: u64,
    /// Apparent bytes of the volume's regular files: measured by a sender in each round's walk; a receiver's
    /// total as each entry changes it, exact again at each verify.
    pub used_bytes: Option<u64>,
    /// The end of a round a receiver applied and has not verified yet.
    pub end: Option<telo_agent_protocol::CopyEnd>,
    /// Why a receiver takes no more of it.
    pub refusal: Option<String>,
}

impl CopyRecord {
    pub(crate) fn of<'r>(copy: &VolumeCopy, record: Option<&'r CopyRecord>) -> Option<&'r CopyRecord> {
        record.filter(|record| record.id == copy.id && record.sends == (copy.role == CopyRole::Send))
    }
}

/// How a copy stands here, as a report says it.
pub fn copy_view(copy: &VolumeCopy, record: Option<&CopyRecord>) -> ObservedCopy {
    let record = CopyRecord::of(copy, record);
    let sends = copy.role == CopyRole::Send;
    let complete = record.is_some_and(|record| match sends {
        true => record.walked_round >= copy.round,
        false => record.verified_round >= copy.round,
    });
    ObservedCopy {
        id: copy.id.clone(),
        round: copy.round,
        sent_chunk: sends.then(|| record.map_or(0, |record| record.sent_chunk)),
        applied_chunk: (!sends).then(|| record.map_or(0, |record| record.applied_chunk)),
        complete,
    }
}

/// What a copy's side says of the volume: its bytes, and why it is refused.
pub fn used_and_refused(copy: &VolumeCopy, record: Option<&CopyRecord>) -> (Option<u64>, Option<Outcome>) {
    let Some(record) = CopyRecord::of(copy, record) else { return (None, None) };
    let used = record.used_bytes.map(|bytes| bytes.div_ceil(MIB));
    let refused = record.refusal.as_ref().map(|why| {
        outcome(OutcomeCode::StorageUnavailable, "The volume's copy cannot be taken here.", Some(why.clone()))
    });
    (used, refused)
}

/// How an attempt at sending a round ended.
enum Attempt {
    Whole,
    /// The control plane stored past it: the round begins again from its first chunk.
    Ended,
}

/// What became of a chunk put.
enum Put {
    Stored,
    Ended,
}

/// What comes after a step of a copy.
pub(crate) enum Next {
    Now,
    Wait(Duration),
    Done,
}

/// Runs `work` on a thread of its own.
pub(crate) async fn on_thread<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> io::Result<T> {
    let (done, answer) = oneshot::channel();
    std::thread::Builder::new().name("volume-copy".to_owned()).spawn(move || drop(done.send(work())))?;
    answer.await.map_err(|_| io::Error::other("a copy's work on files ended unfinished"))
}

/// One side of a copy, wherever its files are worked on: the steps below are the same on a machine and in a
/// cluster's copy Job, which keeps its record through the agent.
pub(crate) trait CopySide {
    /// The control plane its chunks go through, as the side holds it.
    type Plane: std::ops::Deref<Target = ControlPlane>;
    /// The volume's directory.
    fn root(&self) -> PathBuf;
    /// Where the copy keeps its records.
    fn files(&self) -> CopyFiles;
    fn plane(&self) -> Result<Self::Plane, String>;
    /// Whose what a chunk writes is.
    async fn owner(&self) -> Result<u32, String>;
    /// Keeps `record` before anything depends on it, then reaches `point` where one is named.
    async fn keep(&self, copy: &VolumeCopy, record: &CopyRecord, point: Option<&'static str>) -> Result<(), String>;
    /// Reaches a point that records nothing.
    async fn reached(&self, point: &'static str);
    /// A round was verified: what mounts the volume may start.
    fn verified(&self);
}

/// The record of the copy `copy` names: new where it is another copy, one whose side turned where it did.
pub(crate) async fn take<S: CopySide>(side: &S, copy: &VolumeCopy, held: Option<CopyRecord>) -> Result<CopyRecord, String> {
    let sends = copy.role == CopyRole::Send;
    let mut record = match held {
        Some(record) if record.id == copy.id => record,
        _ => {
            // Another copy: nothing of an earlier one is a base, and a receiver begins from an empty volume.
            let (directory, root) = (side.files().directory, side.root());
            on_thread(move || {
                remove_tree(&directory)?;
                private_directory(&directory)?;
                if !sends {
                    empty(&root)?;
                }
                Ok::<_, io::Error>(())
            })
            .await
            .and_then(|done| done)
            .map_err(|error| error.to_string())?;
            let record = CopyRecord { id: copy.id.clone(), sends, ..CopyRecord::default() };
            side.keep(copy, &record, Some("copy.recorded")).await?;
            record
        }
    };
    if record.sends != sends {
        // The copy goes back the other way: what was verified at its end is each side's base.
        if sends {
            (record.walked_round, record.base_round) = (record.verified_round, record.verified_round);
            record.sent_chunk = record.applied_chunk;
        } else {
            if record.walked_round > record.base_round {
                let files = side.files();
                on_thread(move || files.advance()).await.and_then(|done| done).map_err(|e| e.to_string())?;
                record.base_round = record.walked_round;
            }
            record.verified_round = record.walked_round;
            record.applied_chunk = record.sent_chunk;
            // What it receives is counted from what the volume holds now.
            let (root, files) = (side.root(), side.files());
            let used = on_thread(move || measure(&root, &files)).await.and_then(|done| done);
            record.used_bytes = Some(used.map_err(|error| error.to_string())?);
        }
        record.sends = sends;
        side.keep(copy, &record, Some("copy.turned")).await?;
    }
    Ok(record)
}

/// Whether a sender still has its item's round to send: a final one waits until nothing mounts the volume.
pub(crate) fn round_unsent(copy: &VolumeCopy, record: &CopyRecord) -> bool {
    record.walked_round < copy.round
}

/// Sends the round its item names, once.
pub(crate) async fn send<S: CopySide>(side: &S, copy: &VolumeCopy, mut record: CopyRecord) -> Result<Next, String> {
    if !round_unsent(copy, &record) {
        return Ok(Next::Wait(RECONCILE));
    }
    let files = side.files();
    if record.walked_round + 1 == copy.round && record.base_round < record.walked_round {
        // The receiver verified the round before: it is the base.
        let advancing = files.clone();
        on_thread(move || advancing.advance()).await.and_then(|done| done).map_err(|e| e.to_string())?;
        record.base_round = record.walked_round;
        side.keep(copy, &record, None).await?;
    }
    let (root, measuring) = (side.root(), files.clone());
    let used = on_thread(move || measure(&root, &measuring)).await.and_then(|done| done);
    record.used_bytes = Some(used.map_err(|error| error.to_string())?);
    side.keep(copy, &record, Some("copy.measured")).await?;
    while let Attempt::Ended = send_attempt(side, copy, &mut record, &files).await? {
        side.reached("copy.restarted").await;
    }
    record.walked_round = copy.round;
    side.keep(copy, &record, Some("copy.round_sent")).await?;
    Ok(Next::Now)
}

/// Sends the round once from its first chunk: whole, or ended by the control plane having stored past what this
/// attempt stored, after which the round begins again above that.
async fn send_attempt<S: CopySide>(
    side: &S,
    copy: &VolumeCopy,
    record: &mut CopyRecord,
    files: &CopyFiles,
) -> Result<Attempt, String> {
    let (chunks, mut asked) = mpsc::unbounded_channel::<(PathBuf, [u8; 32], u64, std::sync::mpsc::Sender<bool>)>();
    let (root, files, round) = (side.root(), files.clone(), copy.round);
    let sending = on_thread(move || {
        send_round(&root, &files, round, &mut |chunk: &Path| {
            let (digest, length) = digest_of(chunk)?;
            let (stored, answer) = std::sync::mpsc::channel();
            chunks.send((chunk.to_owned(), digest, length, stored)).map_err(|_| io::Error::other("given up"))?;
            match answer.recv() {
                Ok(true) => Ok(()),
                _ => Err(io::Error::other("the chunk was not stored")),
            }
        })
    });
    let mut sending = std::pin::pin!(sending);
    let (mut stored, mut ended) = (false, false);
    loop {
        tokio::select! {
            sent = &mut sending => {
                let sent = sent.and_then(|done| done);
                // An attempt ended here says so by the chunk it was refused.
                if ended {
                    return Ok(Attempt::Ended);
                }
                sent.map_err(|error| error.to_string())?;
                return Ok(Attempt::Whole);
            }
            Some((chunk, digest, length, answer)) = asked.recv(), if !ended => {
                let put = put_chunk(side, copy, record, &chunk, &digest, length, stored).await;
                // A round that ended meanwhile says why itself.
                let _ = answer.send(matches!(put, Ok(Put::Stored)));
                match put? {
                    Put::Stored => stored = true,
                    Put::Ended => ended = true,
                }
            }
        }
    }
}

/// Stores one chunk at the number that comes next, whatever the control plane stored meanwhile; where it stored
/// past what this attempt did (`stored`), the attempt is to end and begin again above it.
#[allow(clippy::too_many_arguments)]
async fn put_chunk<S: CopySide>(
    side: &S,
    copy: &VolumeCopy,
    record: &mut CopyRecord,
    chunk: &Path,
    digest: &[u8; 32],
    length: u64,
    stored: bool,
) -> Result<Put, String> {
    let plane = side.plane()?;
    let mut number = record.sent_chunk + 1;
    let mut backoff = Backoff::default();
    loop {
        let (body, sending) = file_body(chunk, length).await.map_err(|error| error.to_string())?;
        let put = plane.put_chunk(&copy.id, number, digest, body).await;
        sending.abort();
        match put {
            Ok(ChunkPut::Stored) => break,
            Ok(ChunkPut::Highest(highest)) if highest + 1 != number && stored => {
                // What a receiver led past this attempt's chunks would miss of the round is sent again.
                record.sent_chunk = highest;
                side.keep(copy, record, None).await?;
                return Ok(Put::Ended);
            }
            Ok(ChunkPut::Highest(highest)) if highest + 1 != number => number = highest + 1,
            Ok(ChunkPut::Highest(_)) => return Err(format!("chunk {number} is refused as not the next")),
            Err(error) => match error.again() {
                Some(pause) => sleep(backoff.next(pause)).await,
                None => return Err(error.to_string()),
            },
        }
    }
    record.sent_chunk = number;
    side.keep(copy, record, Some("copy.chunk_stored")).await?;
    Ok(Put::Stored)
}

/// Takes the next chunk of a round, or verifies the round it ended.
pub(crate) async fn receive<S: CopySide>(side: &S, copy: &VolumeCopy, mut record: CopyRecord) -> Result<Next, String> {
    if record.refusal.is_some() || record.verified_round >= copy.round {
        return Ok(Next::Wait(RECONCILE));
    }
    if let Some(end) = record.end.clone() {
        return verify_round(side, copy, record, end).await;
    }
    let plane = side.plane()?;
    let number = record.applied_chunk + 1;
    let got = plane.get_chunk(&copy.id, number).await;
    let (body, digest) = match got {
        Ok(ChunkGot::Chunk(body, digest)) => (body, digest),
        Ok(ChunkGot::NotYet) => return Ok(Next::Now),
        Ok(ChunkGot::Next(next)) => {
            // What comes before it is not stored, and is sent again where it is wanted.
            record.applied_chunk = next.saturating_sub(1).max(record.applied_chunk);
            side.keep(copy, &record, None).await?;
            return Ok(Next::Now);
        }
        Err(CallError::Refused { code, .. }) if code == "not_found" => return Ok(Next::Wait(RECONCILE)),
        Err(error) => return Err(error.to_string()),
    };
    let files = side.files();
    let incoming = files.directory.join("incoming");
    read_into(body, &incoming, &digest).await?;
    side.reached("copy.chunk_read").await;
    let (root, applying, used) = (side.root(), files.clone(), record.used_bytes.unwrap_or(0));
    let reading = incoming.clone();
    let owner = side.owner().await?;
    let applied = on_thread(move || {
        let holding = Holding::of(&root, used)?;
        apply_chunk(&root, &applying, &reading, holding, owner)
    })
    .await
    .map_err(|e| e.to_string())?;
    let applied = match applied {
        Ok(applied) => applied,
        Err(ReceiveError::Refused(why)) => return refuse(side, copy, record, why).await,
        Err(ReceiveError::Io(error)) => return Err(error.to_string()),
    };
    (record.applied_chunk, record.end, record.used_bytes) = (number, applied.end, Some(applied.used));
    side.keep(copy, &record, Some("copy.chunk_applied")).await?;
    match record.end.clone() {
        Some(end) => verify_round(side, copy, record, end).await,
        None => Ok(Next::Now),
    }
}

/// Ends a round a receiver applied: verified, or refused.
async fn verify_round<S: CopySide>(
    side: &S,
    copy: &VolumeCopy,
    mut record: CopyRecord,
    end: telo_agent_protocol::CopyEnd,
) -> Result<Next, String> {
    let (root, verifying) = (side.root(), side.files());
    let round = end.round;
    let verified = on_thread(move || verify(&root, &verifying, &end)).await.map_err(|e| e.to_string())?;
    match verified {
        Ok(bytes) => {
            (record.verified_round, record.end) = (round, None);
            record.used_bytes = Some(bytes);
            side.keep(copy, &record, Some("copy.verified")).await?;
            side.verified();
            Ok(Next::Now)
        }
        Err(ReceiveError::Refused(why)) => refuse(side, copy, record, why).await,
        Err(ReceiveError::Io(error)) => Err(error.to_string()),
    }
}

async fn refuse<S: CopySide>(side: &S, copy: &VolumeCopy, mut record: CopyRecord, why: String) -> Result<Next, String> {
    tracing::warn!(copy = copy.id, why, "a volume's copy is refused");
    record.refusal = Some(why);
    side.keep(copy, &record, None).await?;
    Ok(Next::Wait(RECONCILE))
}

/// A volume's copy on this machine.
struct MachineSide<'m> {
    machine: &'m Machine,
    volume: &'m str,
}

/// The control plane of the agent's session.
pub(crate) struct SessionPlane(pub(crate) Rc<Session>);

impl std::ops::Deref for SessionPlane {
    type Target = ControlPlane;

    fn deref(&self) -> &ControlPlane {
        &self.0.control_plane
    }
}

impl CopySide for MachineSide<'_> {
    type Plane = SessionPlane;

    fn root(&self) -> PathBuf {
        self.machine.volumes.path(self.volume)
    }

    fn files(&self) -> CopyFiles {
        self.machine.copy_files(self.volume)
    }

    fn plane(&self) -> Result<SessionPlane, String> {
        self.machine.session().map(SessionPlane).map_err(|error| error.why().to_owned())
    }

    async fn owner(&self) -> Result<u32, String> {
        self.machine.volume_owner(self.volume).await.map_err(|error| error.why().to_owned())
    }

    async fn keep(&self, copy: &VolumeCopy, record: &CopyRecord, point: Option<&'static str>) -> Result<(), String> {
        self.machine.keep_copy(self.volume, copy, record).await?;
        if let Some(point) = point {
            self.machine.faults.reached(point).await;
        }
        Ok(())
    }

    async fn reached(&self, point: &'static str) {
        self.machine.faults.reached(point).await;
    }

    fn verified(&self) {
        for environment in self.machine.environments.borrow().values() {
            environment.woken();
        }
    }
}

impl Machine {
    pub(super) fn copy_files(&self, volume: &str) -> CopyFiles {
        CopyFiles::new(&self.state.join("copies").join(volume), self.copy_limits)
    }

    pub(super) async fn copy_record(&self, volume: &str) -> Result<Option<CopyRecord>, String> {
        let holdings = self.holdings().map_err(|error| error.why().to_owned())?;
        read_document(holdings.ledger(), Kind::Copy, volume).await.map_err(|error| error.to_string())
    }

    async fn keep_copy(&self, volume: &str, copy: &VolumeCopy, record: &CopyRecord) -> Result<(), String> {
        let holdings = self.holdings().map_err(|error| error.why().to_owned())?;
        write_document(holdings.ledger(), Kind::Copy, volume, record).await.map_err(|error| error.to_string())?;
        self.show_copy(volume, copy, record);
        Ok(())
    }

    /// Tells what a copy's side did, at once.
    fn show_copy(&self, volume: &str, copy: &VolumeCopy, record: &CopyRecord) {
        let mut views = self.volume_views.borrow_mut();
        let Some(view) = views.get_mut(volume) else { return };
        let (used, refused) = used_and_refused(copy, Some(record));
        let shown = (Some(copy_view(copy, Some(record))), used, refused);
        if (view.copy.clone(), view.used_mib, view.outcome.clone()) != shown {
            (view.copy, view.used_mib, view.outcome) = shown;
            drop(views);
            self.changed();
        }
    }

    /// Keeps a task for each copy a volume's item names, and lets go of what a copy left where none is named.
    pub(super) async fn tend_copy(self: &Rc<Self>, volume: &str, copy: Option<&VolumeCopy>) {
        let running = self.copy_tasks.borrow().get(volume).map(|(id, task, _)| (id.clone(), task.is_finished()));
        let other =
            running.as_ref().is_some_and(|(id, ended)| *ended || Some(id.as_str()) != copy.map(|of| of.id.as_str()));
        if other {
            if let Some((_, task, _)) = self.copy_tasks.borrow_mut().remove(volume) {
                task.abort();
            }
        }
        match copy {
            Some(copy) => {
                let woken = self.copy_tasks.borrow().get(volume).map(|(_, _, wake)| Rc::clone(wake));
                match woken {
                    Some(wake) => wake.notify_one(),
                    None => {
                        let wake = Rc::new(Notify::new());
                        let task = tokio::task::spawn_local(Rc::clone(self).copy(volume.to_owned(), Rc::clone(&wake)));
                        self.copy_tasks.borrow_mut().insert(volume.to_owned(), (copy.id.clone(), task, wake));
                    }
                }
            }
            None => {
                if let Err(why) = self.forget_copy(volume).await {
                    tracing::warn!(volume, why, "what a volume's copy left is there still");
                }
            }
        }
    }

    /// Lets go of a volume's copy here: its record and its files.
    pub(super) async fn forget_copy(&self, volume: &str) -> Result<(), String> {
        if let Some((_, task, _)) = self.copy_tasks.borrow_mut().remove(volume) {
            task.abort();
        }
        let holdings = self.holdings().map_err(|error| error.why().to_owned())?;
        let ledger = holdings.ledger();
        if ledger.read(Kind::Copy, volume).await.map_err(|error| error.to_string())?.is_none() {
            return Ok(());
        }
        let directory = self.copy_files(volume).directory;
        on_thread(move || remove_tree(&directory))
            .await
            .and_then(|removed| removed)
            .map_err(|error| error.to_string())?;
        ledger.remove(Kind::Copy, volume).await.map_err(|error| error.to_string())
    }

    /// Wakes every copy task: what mounts a volume may have ended.
    pub(super) fn wake_copies(&self) {
        for (_, _, wake) in self.copy_tasks.borrow().values() {
            wake.notify_one();
        }
    }

    async fn copy(self: Rc<Self>, volume: String, wake: Rc<Notify>) {
        let mut backoff = Backoff::default();
        loop {
            let pause = match self.copy_step(&volume).await {
                Ok(Next::Done) => return,
                Ok(Next::Now) => {
                    backoff.reset();
                    continue;
                }
                Ok(Next::Wait(pause)) => {
                    backoff.reset();
                    pause
                }
                Err(why) => {
                    tracing::warn!(volume, why, "a step of a volume's copy is tried again");
                    backoff.next(None)
                }
            };
            tokio::select! {
                () = sleep(pause) => {}
                () = wake.notified() => {}
            }
        }
    }

    async fn copy_step(&self, volume: &str) -> Result<Next, String> {
        let holdings = self.holdings().map_err(|error| error.why().to_owned())?;
        let present = holdings.volumes.get(volume).is_some_and(|head| head.present);
        let item = holdings.volume(volume).await.map_err(|error| error.to_string())?;
        let Some(DesiredVolume::Present(item)) = item.filter(|_| present) else { return Ok(Next::Done) };
        let Some(copy) = item.copy else { return Ok(Next::Done) };
        let side = MachineSide { machine: self, volume };
        let record = take(&side, &copy, self.copy_record(volume).await?).await?;
        match copy.role {
            CopyRole::Send => {
                let waits = round_unsent(&copy, &record) && copy.r#final;
                if waits && self.mounted(volume).await.map_err(|error| error.why().to_owned())? {
                    return Ok(Next::Wait(UNMOUNTED_PAUSE));
                }
                send(&side, &copy, record).await
            }
            _ => receive(&side, &copy, record).await,
        }
    }

    /// Whether a mount of `deployment` waits for a copy still to be received: one that is not both final and
    /// verified.
    pub(super) async fn waits_for_copy(
        &self,
        deployment: &telo_agent_protocol::Deployment,
    ) -> Result<bool, String> {
        let holdings = self.holdings().map_err(|error| error.why().to_owned())?;
        for mount in &deployment.mounts {
            let item = holdings.volume(&mount.volume_id).await.map_err(|error| error.to_string())?;
            let Some(DesiredVolume::Present(item)) = item else { continue };
            let Some(copy) = item.copy.filter(|copy| copy.role != CopyRole::Send) else { continue };
            let record = self.copy_record(&mount.volume_id).await?;
            let done = CopyRecord::of(&copy, record.as_ref()).is_some_and(|record| record.verified_round >= copy.round);
            if !(copy.r#final && done) {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// Whether a mount of the version an environment runs or rolls out has a final round named to it here.
    pub(super) async fn final_round_named(&self, run: &super::run::Run) -> bool {
        match run.rolling.as_ref().or(run.serving.as_ref()) {
            Some(version) => self.final_copy_read(&version.deployment).await,
            None => false,
        }
    }

    /// Whether a mount of `deployment` has a final round named to it here: its requests are held from when its item
    /// says so, whatever its copy is doing, a chunk it waits for included.
    pub(super) async fn final_copy_read(&self, deployment: &telo_agent_protocol::Deployment) -> bool {
        let Ok(holdings) = self.holdings() else { return false };
        for mount in &deployment.mounts {
            let Ok(Some(DesiredVolume::Present(item))) = holdings.volume(&mount.volume_id).await else { continue };
            if item.copy.is_some_and(|copy| copy.role == CopyRole::Receive && copy.r#final) {
                return true;
            }
        }
        false
    }
}

/// Empties a volume a copy is to be received into, keeping the directory itself.
pub(crate) fn empty(root: &Path) -> io::Result<()> {
    let entries = match std::fs::read_dir(root) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error),
    };
    for entry in entries {
        let entry = entry?;
        match entry.file_type()?.is_dir() {
            true => remove_tree(&entry.path())?,
            false => std::fs::remove_file(entry.path())?,
        }
    }
    Ok(())
}

/// The SHA-256 of a chunk on disk, and its length.
pub(crate) fn digest_of(path: &Path) -> io::Result<([u8; 32], u64)> {
    use std::io::Read;
    let mut file = std::fs::File::open(path)?;
    let (mut hasher, mut buffer, mut length) = (Context::new(&SHA256), vec![0u8; 64 * 1024], 0u64);
    loop {
        match file.read(&mut buffer)? {
            0 => break,
            read => {
                hasher.update(&buffer[..read]);
                length += read as u64;
            }
        }
    }
    let mut digest = [0u8; 32];
    digest.copy_from_slice(hasher.finish().as_ref());
    Ok((digest, length))
}

/// A chunk's bytes on disk, held to their digest.
pub(crate) async fn read_into(body: telorun_http_transport::IncomingBody, path: &Path, digest: &[u8; 32]) -> Result<(), String> {
    let mut source = body.limited(telo_agent_protocol::bounds::VOLUME_COPY_CHUNK_BYTES);
    let mut file = tokio::fs::File::create(path).await.map_err(|error| error.to_string())?;
    let mut hasher = Context::new(&SHA256);
    while let Some(piece) = source.chunk().await.map_err(|error| error.message)? {
        hasher.update(&piece);
        file.write_all(&piece).await.map_err(|error| error.to_string())?;
    }
    file.sync_data().await.map_err(|error| error.to_string())?;
    if hasher.finish().as_ref() != digest {
        return Err("a chunk is not what its digest says".to_owned());
    }
    Ok(())
}
