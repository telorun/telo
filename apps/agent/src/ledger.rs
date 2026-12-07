//! **The ledger port**: what the agent keeps of what it was asked and of what it did. Where it is kept is
//! the driver's: files on a machine, objects of a cluster. No Node twin.

use std::fmt;

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use telo_agent_protocol::EnvironmentNames;

use crate::Work;

/// What a document is of.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Kind {
    /// An environment, as it was asked for.
    Environment,
    /// A volume, as it was asked for.
    Volume,
    /// A preparation and what came of it.
    Preparation,
    /// What the driver did of an environment.
    Run,
    /// What came of a preparation.
    Outcome,
    /// What a closure's `closure.json` says, read once when it was unpacked; by the closure's digest.
    Contract,
    /// A teardown begun, which is never undone: it goes with the ledger, last.
    Teardown,
    /// A forward, as it was asked for; by its environment's id.
    Forward,
    /// What this side of a volume's copy did; by the volume's id.
    Copy,
    /// Which workload runs as which user; one document.
    Owners,
    /// A session, as it was asked for.
    Session,
    /// What the agent made of a session and asked of its front; by the session's id.
    SessionWorkload,
    /// A share, as it was asked for.
    Share,
    /// The token of a session's container engine in a cluster, kept until its workload stops; by the session's id.
    SessionEngine,
}

impl Kind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Environment => "environments",
            Self::Volume => "volumes",
            Self::Preparation => "preparations",
            Self::Run => "runs",
            Self::Outcome => "outcomes",
            Self::Contract => "contracts",
            Self::Teardown => "teardown",
            Self::Forward => "forwards",
            Self::Copy => "copies",
            Self::Owners => "owners",
            Self::Session => "sessions",
            Self::SessionWorkload => "session-workloads",
            Self::Share => "shares",
            Self::SessionEngine => "session-engines",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LedgerError(pub String);

impl fmt::Display for LedgerError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "the ledger: {}", self.0)
    }
}

impl std::error::Error for LedgerError {}

/// A document is there whole or not at all, whatever happened while it was written.
pub trait Ledger {
    fn ids(&self, kind: Kind) -> Work<'_, Result<Vec<String>, LedgerError>>;
    fn read<'a>(&'a self, kind: Kind, id: &'a str) -> Work<'a, Result<Option<Vec<u8>>, LedgerError>>;
    fn write<'a>(&'a self, kind: Kind, id: &'a str, document: Vec<u8>) -> Work<'a, Result<(), LedgerError>>;
    fn remove<'a>(&'a self, kind: Kind, id: &'a str) -> Work<'a, Result<(), LedgerError>>;
}

pub async fn read_document<T: DeserializeOwned>(
    ledger: &dyn Ledger,
    kind: Kind,
    id: &str,
) -> Result<Option<T>, LedgerError> {
    let Some(bytes) = ledger.read(kind, id).await? else { return Ok(None) };
    // What a parser says of it may quote a value.
    let read = serde_json::from_slice(&bytes);
    read.map(Some).map_err(|_| LedgerError(format!("{}/{id} does not read", kind.as_str())))
}

pub async fn write_document(
    ledger: &dyn Ledger,
    kind: Kind,
    id: &str,
    document: &impl Serialize,
) -> Result<(), LedgerError> {
    let bytes =
        serde_json::to_vec(document).map_err(|_| LedgerError(format!("{}/{id} cannot be written", kind.as_str())))?;
    ledger.write(kind, id, bytes).await
}

/// The id a closure's contract is kept under: its digest's hex; `None` for a digest that is none.
pub fn contract_id(digest: &str) -> Option<String> {
    let hex = digest.strip_prefix("sha256:")?;
    (hex.len() == 64 && hex.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))).then(|| hex.to_owned())
}

/// An item as the ledger holds it: what was asked for last, and by which generation.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Held<T> {
    pub generation: u64,
    /// SHA-256 of what was asked, as it was written: another content of the same generation is told by it.
    pub fingerprint: String,
    pub item: T,
    /// What an environment was called while it was present, kept once it is absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub names: Option<EnvironmentNames>,
}

/// A ledger in memory for tests, which notes what it was given to write, in order.
#[cfg(test)]
#[derive(Default)]
pub struct MemoryLedger {
    documents: std::cell::RefCell<std::collections::BTreeMap<(Kind, String), Vec<u8>>>,
    pub written: std::cell::RefCell<Vec<(Kind, String)>>,
}

#[cfg(test)]
impl Ledger for MemoryLedger {
    fn ids(&self, kind: Kind) -> Work<'_, Result<Vec<String>, LedgerError>> {
        let documents = self.documents.borrow();
        let ids = documents.keys().filter(|(of, _)| *of == kind).map(|(_, id)| id.clone()).collect();
        Box::pin(std::future::ready(Ok(ids)))
    }

    fn read<'a>(&'a self, kind: Kind, id: &'a str) -> Work<'a, Result<Option<Vec<u8>>, LedgerError>> {
        let document = self.documents.borrow().get(&(kind, id.to_owned())).cloned();
        Box::pin(std::future::ready(Ok(document)))
    }

    fn write<'a>(&'a self, kind: Kind, id: &'a str, document: Vec<u8>) -> Work<'a, Result<(), LedgerError>> {
        self.documents.borrow_mut().insert((kind, id.to_owned()), document);
        self.written.borrow_mut().push((kind, id.to_owned()));
        Box::pin(std::future::ready(Ok(())))
    }

    fn remove<'a>(&'a self, kind: Kind, id: &'a str) -> Work<'a, Result<(), LedgerError>> {
        self.documents.borrow_mut().remove(&(kind, id.to_owned()));
        Box::pin(std::future::ready(Ok(())))
    }
}
