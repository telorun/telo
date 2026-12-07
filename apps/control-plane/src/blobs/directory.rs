//! Blobs as files of a directory. No Node twin.

use std::io::{ErrorKind, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::Duration;

use bytes::Bytes;
use telorun_http_transport::Body;
use tokio::fs::{self, File};
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};

use super::{BlobError, ByteRange};
use crate::bounds::FILE_CHUNK_BYTES;
use crate::random::random_hex;

/// What an upload in progress is kept in, below the directory.
const PARTIAL: &str = ".partial";

pub struct DirectoryBlobs {
    directory: PathBuf,
}

impl DirectoryBlobs {
    pub(super) fn new(directory: PathBuf) -> Self {
        Self { directory }
    }

    pub(super) async fn begin(&self, key: &str) -> Result<DirectoryWriter, BlobError> {
        let partial = Partial::create(&self.directory.join(PARTIAL)).await?;
        Ok(DirectoryWriter { partial, destination: self.directory.join(key) })
    }

    pub(super) async fn get(&self, key: &str, range: Option<ByteRange>) -> Result<Option<Body>, BlobError> {
        let file = match File::open(self.directory.join(key)).await {
            Ok(file) => file,
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(failed(&error)),
        };
        let size = file.metadata().await.map_err(|error| failed(&error))?.len();
        let range = range.map_or((0, size), |range| (range.start, range.length()));
        if range.0.saturating_add(range.1) > size {
            return Err(BlobError::Other("a range is beyond the end of its blob".to_owned()));
        }
        read_file(file, range.0, range.1).await.map(Some)
    }

    pub(super) async fn delete(&self, key: &str) -> Result<(), BlobError> {
        match fs::remove_file(self.directory.join(key)).await {
            Err(error) if error.kind() != ErrorKind::NotFound => Err(failed(&error)),
            _ => Ok(()),
        }
    }

    pub(super) async fn sweep(&self, age: Duration) -> Result<(), BlobError> {
        sweep(&self.directory.join(PARTIAL), age).await
    }
}

/// A part of a file, read as whoever takes it takes it.
pub(super) async fn read_file(mut file: File, start: u64, length: u64) -> Result<Body, BlobError> {
    if start > 0 {
        file.seek(SeekFrom::Start(start)).await.map_err(|error| failed(&error))?;
    }
    let (mut sender, body) = Body::channel(Some(length));
    tokio::spawn(async move {
        let mut left = length;
        while left > 0 {
            let most = left.min(FILE_CHUNK_BYTES as u64) as usize;
            let mut chunk = vec![0; most];
            match file.read(&mut chunk).await {
                Ok(0) => return sender.fail("the blob is shorter than it was").await,
                Ok(read) => {
                    chunk.truncate(read);
                    left -= read as u64;
                    if !sender.send(chunk).await {
                        return;
                    }
                }
                Err(error) => return sender.fail(error).await,
            }
        }
        sender.finish().await;
    });
    Ok(body)
}

/// A file being made, which is gone when it is dropped before it was kept.
pub(super) struct Partial {
    path: PathBuf,
    file: File,
    pub(super) written: u64,
    kept: bool,
}

impl Partial {
    pub(super) async fn create(directory: &Path) -> Result<Self, BlobError> {
        let name = random_hex().map_err(|error| BlobError::Other(error.to_string()))?;
        let path = directory.join(name);
        fs::create_dir_all(directory).await.map_err(|error| failed(&error))?;
        let mut options = fs::OpenOptions::new();
        options.read(true).write(true).create_new(true);
        #[cfg(unix)]
        options.mode(0o600);
        let file = options.open(&path).await;
        Ok(Self { file: file.map_err(|error| failed(&error))?, path, written: 0, kept: false })
    }

    pub(super) async fn write(&mut self, bytes: &[u8]) -> Result<(), BlobError> {
        self.file.write_all(bytes).await.map_err(|error| failed(&error))?;
        self.written += bytes.len() as u64;
        Ok(())
    }

    /// The file from its beginning, to be read.
    pub(super) async fn reopened(&mut self) -> Result<File, BlobError> {
        self.file.flush().await.map_err(|error| failed(&error))?;
        File::open(&self.path).await.map_err(|error| failed(&error))
    }

    async fn keep(mut self, destination: &Path) -> Result<u64, BlobError> {
        self.file.flush().await.map_err(|error| failed(&error))?;
        self.file.sync_all().await.map_err(|error| failed(&error))?;
        if let Some(parent) = destination.parent() {
            fs::create_dir_all(parent).await.map_err(|error| failed(&error))?;
        }
        fs::rename(&self.path, destination).await.map_err(|error| failed(&error))?;
        self.kept = true;
        if let Some(parent) = destination.parent() {
            // The name survives a power cut as its bytes do.
            let directory = File::open(parent).await.map_err(|error| failed(&error))?;
            directory.sync_all().await.map_err(|error| failed(&error))?;
        }
        Ok(self.written)
    }
}

impl Drop for Partial {
    fn drop(&mut self) {
        if !self.kept {
            if let Err(error) = std::fs::remove_file(&self.path) {
                tracing::warn!(error = %error, "what is left of an upload could not be removed");
            }
        }
    }
}

pub struct DirectoryWriter {
    partial: Partial,
    destination: PathBuf,
}

impl DirectoryWriter {
    pub(super) async fn write(&mut self, bytes: Bytes) -> Result<(), BlobError> {
        self.partial.write(&bytes).await
    }

    pub(super) async fn finish(self) -> Result<u64, BlobError> {
        self.partial.keep(&self.destination).await
    }
}

/// Removes the files of `directory` that nothing was written to for longer than `age`.
pub(super) async fn sweep(directory: &Path, age: Duration) -> Result<(), BlobError> {
    let mut files = match fs::read_dir(directory).await {
        Ok(files) => files,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(failed(&error)),
    };
    while let Some(file) = files.next_entry().await.map_err(|error| failed(&error))? {
        // One that is gone meanwhile was finished.
        let Ok(metadata) = file.metadata().await else { continue };
        let old = metadata.modified().is_ok_and(|at| at.elapsed().is_ok_and(|since| since > age));
        if old {
            match fs::remove_file(file.path()).await {
                Err(error) if error.kind() != ErrorKind::NotFound => return Err(failed(&error)),
                _ => {}
            }
        }
    }
    Ok(())
}

pub(super) fn failed(error: &std::io::Error) -> BlobError {
    match error.kind() {
        ErrorKind::StorageFull | ErrorKind::QuotaExceeded => BlobError::Full,
        _ => BlobError::Other(error.to_string()),
    }
}
