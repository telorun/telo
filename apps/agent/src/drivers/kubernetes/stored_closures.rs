//! What the closure store holds for the environments: each closure a version runs, fetched from the control plane
//! into the store before any pod of it is made, its contract kept in the ledger by its digest; one the control
//! plane marks missing sent back from the store; and what nothing names any more removed, only while nothing is
//! being fetched. No Node twin.

use std::cell::{Cell, RefCell};
use std::collections::{BTreeMap, BTreeSet};
use std::rc::{Rc, Weak};

use telo_agent_protocol::ClosureReference;
use telorun_application_archive::{ArchiveEvent, ArchiveReader, Sha2Sha256, UnpackOptions};
use telorun_http_transport::Body;

use super::closure_store::{feed, ClosureStore, StoreError};
use super::preparation::stream_into_store;
use super::preparation_steps::Chunks;
use crate::bounds::CLOSURE_DOCUMENT_BYTES;
use crate::control_plane::ControlPlane;
use crate::ledger::{contract_id, write_document, Kind, Ledger};
use crate::machine::closures::contract_from;

/// Why a closure is not in the store.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Supply {
    /// It may be had another time.
    Unavailable(String),
    /// It never will be: the control plane's archive is not its digest, or its `closure.json` does not read.
    Refused(String),
}

impl Supply {
    pub fn why(&self) -> &str {
        match self {
            Self::Unavailable(why) | Self::Refused(why) => why,
        }
    }
}

impl From<StoreError> for Supply {
    fn from(error: StoreError) -> Self {
        match error {
            StoreError::Refused(why) => Self::Refused(why),
            StoreError::Unavailable(why) => Self::Unavailable(why),
        }
    }
}

pub struct StoredClosures {
    pub store: Rc<ClosureStore>,
    /// What is being fetched or prepared into the store now: nothing is removed meanwhile.
    fetching: Cell<u32>,
    /// The generation of the environment item each missing closure was sent for, by key.
    missing_sent: RefCell<BTreeMap<String, u64>>,
    me: Weak<StoredClosures>,
}

/// Held while something goes into the store.
pub struct Fetching(Weak<StoredClosures>);

impl Drop for Fetching {
    fn drop(&mut self) {
        if let Some(closures) = self.0.upgrade() {
            closures.fetching.set(closures.fetching.get().saturating_sub(1));
        }
    }
}

impl StoredClosures {
    pub fn new(store: Rc<ClosureStore>) -> Rc<Self> {
        Rc::new_cyclic(|me| Self {
            store,
            fetching: Cell::new(0),
            missing_sent: RefCell::default(),
            me: Weak::clone(me),
        })
    }

    pub fn fetches(&self) -> Fetching {
        self.fetching.set(self.fetching.get() + 1);
        Fetching(Weak::clone(&self.me))
    }

    /// Has a closure in the store, from the control plane where it is not there, and its contract in the ledger.
    pub async fn ensure(
        &self,
        control_plane: &ControlPlane,
        ledger: &dyn Ledger,
        closure: &ClosureReference,
    ) -> Result<(), Supply> {
        let _fetching = self.fetches();
        let id = contract_id(&closure.digest).ok_or_else(|| Supply::Refused("its digest is none".to_owned()))?;
        if self.store.holds(&closure.digest).await? {
            let known = ledger.read(Kind::Contract, &id).await.map_err(|error| Supply::Unavailable(error.to_string()))?;
            if known.is_some() {
                return Ok(());
            }
            let body = self.store.read(&closure.digest, 0).await?;
            let closure_json = closure_json_of(body, &closure.digest).await?;
            return keep_contract(ledger, &id, &closure_json).await;
        }
        let transfer = control_plane.closure(&closure.key, 0).await.map_err(|error| match error.again() {
            Some(_) => Supply::Unavailable(error.to_string()),
            None => Supply::Refused(error.to_string()),
        })?;
        let mut body = transfer.body;
        let streamed = stream_into_store(&self.store, &closure.digest, Some(closure.bytes), &mut body).await;
        let (_, closure_json) = streamed.map_err(|failure| {
            let detail = failure.outcome.detail.clone().unwrap_or_else(|| failure.outcome.message.clone());
            if failure.again { Supply::Unavailable(detail) } else { Supply::Refused(detail) }
        })?;
        keep_contract(ledger, &id, &closure_json).await
    }

    /// Sends a closure the control plane marks missing from the store, once per generation of what names it.
    pub async fn send_missing(
        &self,
        control_plane: &ControlPlane,
        closure: &ClosureReference,
        generation: u64,
    ) -> Result<(), Supply> {
        let sent = self.missing_sent.borrow().get(&closure.key).is_some_and(|sent| *sent >= generation);
        if !closure.missing || sent || !self.store.holds(&closure.digest).await? {
            return Ok(());
        }
        let _fetching = self.fetches();
        let body = self.store.read(&closure.digest, 0).await?;
        let stored = control_plane.store_closure(&closure.key, None, &closure.digest, Body::streamed(body)).await;
        stored.map_err(|error| Supply::Unavailable(error.to_string()))?;
        self.missing_sent.borrow_mut().insert(closure.key.clone(), generation);
        Ok(())
    }

    /// Removes every archive `keep` does not name, unless something is being fetched; how many went.
    pub async fn retain(&self, keep: &BTreeSet<String>) -> Result<usize, StoreError> {
        if self.fetching.get() > 0 {
            return Ok(0);
        }
        self.store.retain(keep, || self.fetching.get() > 0).await
    }
}

async fn keep_contract(ledger: &dyn Ledger, id: &str, closure_json: &[u8]) -> Result<(), Supply> {
    let contract = contract_from(closure_json).map_err(|why| Supply::Refused(format!("its closure.json {why}")))?;
    let written = write_document(ledger, Kind::Contract, id, &contract).await;
    written.map_err(|error| Supply::Unavailable(error.to_string()))
}

/// The `closure.json` of an archive in the store, read on the way through it and verified with the rest.
async fn closure_json_of(mut body: impl Chunks, digest: &str) -> Result<Vec<u8>, Supply> {
    let options = UnpackOptions { expected_digest: digest.to_owned(), links: true, bounds: None };
    let mut reader = ArchiveReader::<Sha2Sha256>::new(options);
    let (mut closure_json, mut capturing) = (Vec::new(), false);
    while let Some(chunk) = body.next_chunk().await.map_err(Supply::Unavailable)? {
        feed(&mut reader, &chunk, |event| match event {
            ArchiveEvent::File { path, .. } => capturing = path == "closure.json",
            ArchiveEvent::Data(data) if capturing && closure_json.len() as u64 <= CLOSURE_DOCUMENT_BYTES => {
                closure_json.extend_from_slice(data)
            }
            ArchiveEvent::FileEnd => capturing = false,
            _ => {}
        })
        .map_err(|why| Supply::Refused(format!("the closure the store holds is refused: {why}")))?;
    }
    reader.finish().map_err(|error| Supply::Refused(format!("the closure the store holds is refused: {}", error.message)))?;
    Ok(closure_json)
}
