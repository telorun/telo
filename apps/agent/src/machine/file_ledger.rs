//! The ledger of a machine: a file per document. No Node twin.

use std::io;
use std::path::{Path, PathBuf};

use crate::bounds::LEDGER_DOCUMENT_BYTES;
use crate::files::{blocking, read_bounded, remove_file, write_private};
use crate::ledger::{Kind, Ledger, LedgerError};
use crate::Work;

pub struct FileLedger(PathBuf);

const SUFFIX: &str = ".json";

impl FileLedger {
    pub fn new(state: &Path) -> Self {
        Self(state.join("ledger"))
    }

    /// An id is letters, digits and `_`, so it names no other place.
    fn file(&self, kind: Kind, id: &str) -> Result<PathBuf, LedgerError> {
        let plain = !id.is_empty() && id.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'_');
        if !plain {
            return Err(LedgerError("an item's id is none".to_owned()));
        }
        Ok(self.0.join(kind.as_str()).join(format!("{id}{SUFFIX}")))
    }
}

fn failed(error: io::Error) -> LedgerError {
    LedgerError(error.to_string())
}

impl Ledger for FileLedger {
    fn ids(&self, kind: Kind) -> Work<'_, Result<Vec<String>, LedgerError>> {
        let directory = self.0.join(kind.as_str());
        Box::pin(async move {
            let listed = blocking(move || {
                let entries = match std::fs::read_dir(&directory) {
                    Ok(entries) => entries,
                    Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
                    Err(error) => return Err(error),
                };
                let mut ids = Vec::new();
                for entry in entries {
                    let name = entry?.file_name();
                    if let Some(id) = name.to_str().and_then(|name| name.strip_suffix(SUFFIX)) {
                        ids.push(id.to_owned());
                    }
                }
                ids.sort();
                Ok(ids)
            });
            listed.await.map_err(failed)
        })
    }

    fn read<'a>(&'a self, kind: Kind, id: &'a str) -> Work<'a, Result<Option<Vec<u8>>, LedgerError>> {
        Box::pin(async move {
            let file = self.file(kind, id)?;
            blocking(move || read_bounded(&file, LEDGER_DOCUMENT_BYTES)).await.map_err(failed)
        })
    }

    fn write<'a>(&'a self, kind: Kind, id: &'a str, document: Vec<u8>) -> Work<'a, Result<(), LedgerError>> {
        Box::pin(async move {
            let file = self.file(kind, id)?;
            blocking(move || write_private(&file, &document)).await.map_err(failed)
        })
    }

    fn remove<'a>(&'a self, kind: Kind, id: &'a str) -> Work<'a, Result<(), LedgerError>> {
        Box::pin(async move {
            let file = self.file(kind, id)?;
            blocking(move || remove_file(&file)).await.map_err(failed)
        })
    }
}
