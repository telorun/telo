//! The closures of a machine: fetched, verified and unpacked once each, under the name of what they hold.
//! No Node twin.

use std::cell::RefCell;
use std::collections::{BTreeMap, BTreeSet};
use std::fs::{File, OpenOptions};
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::rc::Rc;

use serde::Deserialize;
use serde_json::{Map, Value};
use telo_agent_protocol::{ApplicationContract, ClosureReference, ContractApplication};
use telorun_application_archive::UnpackResult;
use tokio::io::AsyncWriteExt;
use tokio::sync::Mutex;
use tokio::time::sleep;

use super::preparing::{file_body, packed_into};
use super::tree::{open_below, open_root, unpack, TreeError};
use crate::bounds::{CLOSURE_DOCUMENT_BYTES, TRANSFER_TRIES};
use crate::control_plane::{Backoff, CallError, ControlPlane, Transfer};
use crate::driver::Session;
use crate::files::{blocking, private_directory, remove_file, remove_tree};

/// Why something a version is made of is not there.
#[derive(Debug, Clone)]
pub enum MaterialError {
    /// It never will be: what arrives is not what was asked for.
    Refused(String),
    /// It may be, another time.
    Unavailable(String),
    /// This machine does not run it.
    Unsupported(String),
}

impl MaterialError {
    pub fn why(&self) -> &str {
        match self {
            Self::Refused(why) | Self::Unavailable(why) | Self::Unsupported(why) => why,
        }
    }
}

impl From<io::Error> for MaterialError {
    fn from(error: io::Error) -> Self {
        Self::Unavailable(error.to_string())
    }
}

impl From<CallError> for MaterialError {
    fn from(error: CallError) -> Self {
        match error.again() {
            Some(_) => Self::Unavailable(error.to_string()),
            // Asked for by a digest the desired state named a moment ago: the next one says another.
            None => Self::Unavailable(error.to_string()),
        }
    }
}

impl From<TreeError> for MaterialError {
    fn from(error: TreeError) -> Self {
        match error {
            TreeError::Refused(why) => Self::Refused(why),
            TreeError::Io(error) => error.into(),
        }
    }
}

/// What a transfer is of.
#[derive(Debug, Clone, Copy)]
pub enum Named<'a> {
    Archive(&'a str),
    Closure(&'a str),
}

/// Reads an archive or a closure into a file, going on where it was cut off.
pub async fn download(
    control_plane: &ControlPlane,
    named: Named<'_>,
    most: u64,
    into: &Path,
) -> Result<(), MaterialError> {
    let mut backoff = Backoff::default();
    let mut tries = 0;
    loop {
        let had = std::fs::metadata(into).map_or(0, |metadata| metadata.len());
        let asked = match named {
            Named::Archive(digest) => control_plane.archive(digest, had).await,
            Named::Closure(key) => control_plane.closure(key, had).await,
        };
        let (failure, pause) = match asked {
            Ok(transfer) => match receive(transfer, most, into).await {
                Ok(()) => return Ok(()),
                Err(error) => (error, None),
            },
            Err(CallError::Refused { status: 416, .. }) => {
                // More is there than it has: what is there is of something else.
                remove_file(into)?;
                (MaterialError::Unavailable("its transfer began anew".to_owned()), None)
            }
            Err(error) => match error.again() {
                Some(pause) => (error.into(), pause),
                None => return Err(error.into()),
            },
        };
        tries += 1;
        if tries >= TRANSFER_TRIES || matches!(failure, MaterialError::Refused(_)) {
            return Err(failure);
        }
        // What went further is no failure in a row.
        if std::fs::metadata(into).map_or(0, |metadata| metadata.len()) > had {
            (tries, backoff) = (0, Backoff::default());
        }
        sleep(backoff.next(pause)).await;
    }
}

async fn receive(transfer: Transfer, most: u64, into: &Path) -> Result<(), MaterialError> {
    let mut options = OpenOptions::new();
    crate::platform::with_mode(options.create(true).write(true), 0o600);
    if transfer.resumed {
        options.append(true);
    } else {
        options.truncate(true);
    }
    let path = into.to_owned();
    let file = blocking(move || options.open(path)).await?;
    let mut held = file.metadata()?.len();
    let mut file = tokio::fs::File::from_std(file);
    let mut body = transfer.body;
    loop {
        match body.chunk().await {
            Ok(Some(chunk)) => {
                held += chunk.len() as u64;
                if held > most {
                    return Err(MaterialError::Refused(format!("it is larger than {most} bytes")));
                }
                file.write_all(&chunk).await?;
            }
            Ok(None) => {
                file.flush().await?;
                return Ok(());
            }
            Err(error) => {
                file.flush().await?;
                return Err(MaterialError::Unavailable(error.message));
            }
        }
    }
}

pub struct Closures {
    directory: PathBuf,
    /// One at a time of each.
    turns: RefCell<BTreeMap<String, Rc<Mutex<()>>>>,
}

impl Closures {
    pub fn new(state: &Path) -> Self {
        Self { directory: state.join("closures"), turns: RefCell::default() }
    }

    /// Where a closure of that digest is, whether or not it is there.
    pub fn path(&self, digest: &str) -> Result<PathBuf, MaterialError> {
        Ok(self.directory.join(hex_of(digest)?))
    }

    pub fn holds(&self, digest: &str) -> bool {
        self.path(digest).is_ok_and(|path| path.is_dir())
    }

    /// The closure, fetched where it is not there yet. It has its name only once it was verified whole.
    pub async fn ensure(&self, session: &Session, closure: &ClosureReference) -> Result<PathBuf, MaterialError> {
        self.fetched(session, closure).await.map(|(path, _)| path)
    }

    /// Also what was found unpacking it and what its `closure.json` says, where it was not there before. One
    /// whose `closure.json` does not read is refused as one of another digest is.
    pub async fn fetched(
        &self,
        session: &Session,
        closure: &ClosureReference,
    ) -> Result<(PathBuf, Option<(UnpackResult, ApplicationContract)>), MaterialError> {
        let path = self.path(&closure.digest)?;
        let turn = Rc::clone(self.turns.borrow_mut().entry(closure.digest.clone()).or_default());
        let held = turn.lock().await;
        let result = async {
            if path.is_dir() {
                return Ok((path, None));
            }
            private_directory(&self.directory)?;
            let part = path.with_extension("part");
            download(&session.control_plane, Named::Closure(&closure.key), closure.bytes, &part).await?;
            let (from, into, digest) = (part.clone(), path.clone(), closure.digest.clone());
            let unpacked = blocking(move || {
                Ok(unpack(&mut File::open(&from)?, &digest, true, &into).map_err(|error| match error {
                    TreeError::Io(error) => MaterialError::Unavailable(error.to_string()),
                    refused => refused.into(),
                }))
            });
            let unpacked = unpacked.await?;
            // Good or not, it is of no further use: what was refused is fetched anew.
            remove_file(&part)?;
            let unpacked = unpacked?;
            let tree = path.clone();
            let contract = blocking(move || {
                let contract = contract_of(&tree);
                if contract.is_err() {
                    remove_tree(&tree)?;
                }
                Ok(contract)
            });
            let contract = contract.await?.map_err(|why| MaterialError::Refused(format!("its closure.json {why}")))?;
            Ok((path, Some((unpacked, contract))))
        }
        .await;
        drop(held);
        let mut turns = self.turns.borrow_mut();
        if turns.get(&closure.digest).is_some_and(|turn| Rc::strong_count(turn) <= 2) {
            turns.remove(&closure.digest);
        }
        result
    }

    /// Sends a closure it holds to the control plane, which lacks it: packed again, which gives the digest it
    /// was verified by, and sent whole again after each time it was cut off.
    pub async fn send(&self, session: &Session, closure: &ClosureReference) -> Result<(), MaterialError> {
        let tree = self.path(&closure.digest)?;
        let packed = tree.with_extension("sending");
        remove_file(&packed)?;
        let sent = async {
            let result = packed_into(&tree, &packed).await.map_err(|failure| {
                MaterialError::Unavailable(
                    failure.outcome.detail.clone().unwrap_or_else(|| failure.outcome.message.clone()),
                )
            })?;
            if result.digest != closure.digest {
                return Err(MaterialError::Refused("packed again it is of another digest".to_owned()));
            }
            let mut backoff = Backoff::default();
            let mut tries = 0;
            loop {
                let (body, sending) = file_body(&packed, result.compressed_bytes).await?;
                let stored = session.control_plane.store_closure(&closure.key, None, &closure.digest, body).await;
                sending.abort();
                let error = match stored {
                    Ok(_) => return Ok(()),
                    Err(error) => error,
                };
                tries += 1;
                match error.again() {
                    Some(pause) if tries < TRANSFER_TRIES => sleep(backoff.next(pause)).await,
                    _ => return Err(MaterialError::Unavailable(error.to_string())),
                }
            }
        }
        .await;
        remove_file(&packed)?;
        sent
    }

    /// Removes every closure but those of `keep`, and what was left unfinished of any.
    pub async fn retain(&self, keep: &BTreeSet<String>) -> io::Result<()> {
        let busy: BTreeSet<String> =
            self.turns.borrow().keys().chain(keep).filter_map(|digest| hex_of(digest).ok()).collect();
        let directory = self.directory.clone();
        blocking(move || {
            let entries = match std::fs::read_dir(&directory) {
                Ok(entries) => entries,
                Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
                Err(error) => return Err(error),
            };
            for entry in entries {
                let entry = entry?;
                let name = entry.file_name().to_string_lossy().into_owned();
                let of = name.split('.').next().unwrap_or_default();
                if busy.contains(of) {
                    continue;
                }
                if entry.file_type()?.is_dir() {
                    // Never half there under its name.
                    let going = directory.join(format!("{of}.going"));
                    if entry.path() != going {
                        remove_tree(&going)?;
                        std::fs::rename(entry.path(), &going)?;
                    }
                    remove_tree(&going)?;
                } else {
                    remove_file(&entry.path())?;
                }
            }
            Ok(())
        })
        .await
    }
}

/// `closure.json` of a tree.
#[derive(Debug, Deserialize)]
struct ClosureDocument {
    format: u64,
    entry: String,
    application: ContractApplicationDocument,
    inputs: Map<String, Value>,
    needs: Map<String, Value>,
}

#[derive(Debug, Deserialize)]
struct ContractApplicationDocument {
    name: String,
    #[serde(default)]
    version: Option<String>,
    #[serde(default)]
    description: Option<String>,
}

/// What a tree's `closure.json` says it is, read with nothing followed; why it does not read, with nothing of
/// it. Blocking.
pub fn contract_of(tree: &Path) -> Result<ApplicationContract, String> {
    let read = || -> Result<Vec<u8>, TreeError> {
        let root = open_root(tree)?;
        let mut bytes = Vec::new();
        open_below(&root, "closure.json")?.take(CLOSURE_DOCUMENT_BYTES + 1).read_to_end(&mut bytes)?;
        Ok(bytes)
    };
    let bytes = read().map_err(|error| format!("cannot be read: {error}"))?;
    contract_from(&bytes)
}

/// What a `closure.json` says, read as it arrived in an archive; why it does not read, with nothing of it.
pub fn contract_from(bytes: &[u8]) -> Result<ApplicationContract, String> {
    if bytes.len() as u64 > CLOSURE_DOCUMENT_BYTES {
        return Err("is too large".to_owned());
    }
    let document: ClosureDocument = serde_json::from_slice(bytes).map_err(|_| "does not read".to_owned())?;
    if document.format != 1 {
        return Err("is of another format".to_owned());
    }
    let ContractApplicationDocument { name, version, description } = document.application;
    Ok(ApplicationContract {
        application: ContractApplication { name, version, description },
        entry: document.entry,
        inputs: document.inputs,
        needs: document.needs,
    })
}

fn hex_of(digest: &str) -> Result<String, MaterialError> {
    let hex = digest
        .strip_prefix("sha256:")
        .filter(|hex| hex.len() == 64 && hex.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f')));
    hex.map(str::to_owned).ok_or_else(|| MaterialError::Refused("a digest is none".to_owned()))
}
