//! What the agent keeps of itself beside the ledger: who it is, the cursor it read the desired state to, the
//! target's settings, the release keys it trusts and what became of its last update. On a machine each is a
//! file of its state directory, held by its lock; in a pod, which keeps nothing, each is a record of the cluster's
//! (`StateStore`, the kubernetes driver's Secrets of `<prefix>-state`), held by a Lease. Which one is decided by
//! where the program runs, before any driver opens. No Node twin.

use std::path::{Path, PathBuf};
use std::rc::Rc;

use crate::config::Config;
use crate::driver::Replaced;
use crate::drivers::{self, Place};
use crate::error::Refusal;
use crate::files::{read_bounded, remove_file, write_private};
use crate::ledger::Ledger;
use crate::machine::file_ledger::FileLedger;
use crate::state_lock::StateLock;
use crate::Work;

pub const IDENTITY: &str = "identity.json";
pub const SETTINGS: &str = "settings.json";
pub const CURSOR: &str = "desired-cursor";
pub const RELEASE_KEYS: &str = "release-keys.dsse.json";
pub const UPDATE: &str = "update.json";

/// Where the records are in a cluster: the store of `<prefix>-state`, its ledger and its Lease.
pub trait StateStore {
    fn read<'a>(&'a self, entry: &'a str) -> Work<'a, Result<Option<Vec<u8>>, String>>;
    fn write<'a>(&'a self, entry: &'a str, bytes: &'a [u8]) -> Work<'a, Result<(), String>>;
    fn remove<'a>(&'a self, entry: &'a str) -> Work<'a, Result<(), String>>;
    /// The ledger, kept in the same place.
    fn ledger(&self) -> Work<'_, Result<Rc<dyn Ledger>, Refusal>>;
    /// Takes the lock: while another holds it, waits where `wait` says so, else answers `None`.
    fn lock(&self, wait: bool) -> Work<'_, Result<Option<StateLock>, Refusal>>;
    /// Whether an agent holds the lock now, taking nothing.
    fn held(&self) -> Work<'_, Result<bool, Refusal>>;
    /// What a teardown forgets: without `purge`, every record but `kept`, then the ledger, its teardown last; with
    /// it, all of it and the place it is kept in.
    fn forget<'a>(&'a self, purge: bool, kept: &'a [&'a str]) -> Work<'a, Result<(), Refusal>>;
    /// Where it is, as a person reads it.
    fn place(&self) -> String;
}

/// The agent's own state, wherever it is kept.
#[derive(Clone)]
pub struct AgentState {
    /// The state directory on a machine; in a pod, where what is no record goes (the teardown's socket, a
    /// release being verified), gone with the pod.
    directory: PathBuf,
    store: Option<Rc<dyn StateStore>>,
}

impl AgentState {
    /// A machine's: files of `directory`.
    pub fn directory(directory: &Path) -> Self {
        Self { directory: directory.to_owned(), store: None }
    }

    /// A cluster's: records of `store`, with `directory` for what is no record.
    pub fn in_store(directory: &Path, store: Rc<dyn StateStore>) -> Self {
        Self { directory: directory.to_owned(), store: Some(store) }
    }

    /// Where the program runs decides it: in a pod, the cluster's; anywhere else, `directory`.
    pub async fn open(directory: &Path, config: &Rc<Config>, replaced: &Replaced) -> Result<Self, Refusal> {
        let place = replaced.place.unwrap_or_else(Place::detect);
        match place.pod {
            false => Ok(Self::directory(directory)),
            true => Ok(Self::in_store(directory, drivers::cluster_state(config).await?)),
        }
    }

    /// Where sockets and scratch go: the state directory, or in a pod one of its own that goes with it.
    pub fn path(&self) -> &Path {
        &self.directory
    }

    /// Whether it is kept outside the machine the program runs on.
    pub fn is_cluster(&self) -> bool {
        self.store.is_some()
    }

    /// Where it is, as a person reads it: the directory, or the cluster's place.
    pub fn place(&self) -> String {
        match &self.store {
            None => self.directory.display().to_string(),
            Some(store) => store.place(),
        }
    }

    fn failed(&self, entry: &str, why: impl std::fmt::Display) -> Refusal {
        match &self.store {
            None => Refusal::other(format!("{}: {why}", self.directory.join(entry).display())),
            Some(store) => Refusal::other(format!("{entry} of {}: {why}", store.place())),
        }
    }

    /// An entry, `None` where there is none; one larger than `most` is refused.
    pub async fn read(&self, entry: &str, most: u64) -> Result<Option<Vec<u8>>, Refusal> {
        let read = match &self.store {
            None => read_bounded(&self.directory.join(entry), most).map_err(|error| error.to_string()),
            Some(store) => store.read(entry).await,
        };
        let bytes = read.map_err(|why| self.failed(entry, why))?;
        match bytes {
            Some(bytes) if bytes.len() as u64 > most => Err(self.failed(entry, format!("is larger than {most} bytes"))),
            bytes => Ok(bytes),
        }
    }

    /// Puts an entry in place of the one before, whole.
    pub async fn write(&self, entry: &str, bytes: &[u8]) -> Result<(), Refusal> {
        let written = match &self.store {
            None => write_private(&self.directory.join(entry), bytes).map_err(|error| error.to_string()),
            Some(store) => store.write(entry, bytes).await,
        };
        written.map_err(|why| self.failed(entry, format!("cannot be written: {why}")))
    }

    pub async fn remove(&self, entry: &str) -> Result<(), Refusal> {
        let removed = match &self.store {
            None => remove_file(&self.directory.join(entry)).map_err(|error| error.to_string()),
            Some(store) => store.remove(entry).await,
        };
        removed.map_err(|why| self.failed(entry, format!("cannot be removed: {why}")))
    }

    /// The ledger, kept beside it.
    pub async fn ledger(&self) -> Result<Rc<dyn Ledger>, Refusal> {
        match &self.store {
            None => Ok(Rc::new(FileLedger::new(&self.directory))),
            Some(store) => store.ledger().await,
        }
    }

    /// Takes the lock, refusing while another agent holds it: a directory's at once, a Lease once whoever held it
    /// let go of it or stopped renewing it.
    pub async fn lock(&self) -> Result<StateLock, Refusal> {
        match &self.store {
            None => StateLock::acquire(&self.directory),
            Some(store) => {
                let held = store.lock(true).await?;
                held.ok_or_else(|| Refusal::other(format!("the lock of {} was not taken", store.place())))
            }
        }
    }

    /// The lock, `None` while another agent holds it.
    pub async fn try_lock(&self) -> Result<Option<StateLock>, Refusal> {
        match &self.store {
            None => StateLock::try_acquire(&self.directory)
                .map_err(|error| Refusal::other(format!("{} cannot be locked: {error}", self.directory.display()))),
            Some(store) => store.lock(false).await,
        }
    }

    /// Whether an agent runs with it now, taking nothing.
    pub async fn running(&self) -> Result<bool, Refusal> {
        match &self.store {
            None if !self.directory.is_dir() => Ok(false),
            None => Ok(self.try_lock().await?.is_none()),
            Some(store) => store.held().await,
        }
    }

    /// Forgets the records a teardown forgets in a cluster, the lock let go of first. A machine's directory is
    /// the teardown's to clear, entry by entry.
    pub async fn forget_records(&self, purge: bool, kept: &[&str], lock: StateLock) -> Result<(), Refusal> {
        let Some(store) = &self.store else {
            return Err(Refusal::other(format!("{} is a directory: its entries are removed one by one", self.place())));
        };
        drop(lock);
        store.forget(purge, kept).await
    }
}
