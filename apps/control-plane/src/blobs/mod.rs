//! Large content: archives, closures and what the mirror holds, in a directory or a bucket. No Node twin.

mod directory;
pub mod location;
mod s3;
mod sigv4;

use std::fmt;
use std::path::Path;
use std::time::Duration;

use bytes::Bytes;
use telorun_http_transport::{Body, HttpClient};

use directory::{DirectoryBlobs, DirectoryWriter};
pub use location::BlobLocation;
use s3::{S3Blobs, S3Writer};

#[derive(Debug)]
pub enum BlobError {
    /// There is no room left.
    Full,
    /// It cannot be asked now.
    Unavailable(String),
    Other(String),
}

impl fmt::Display for BlobError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Full => f.write_str("the blob store has no room left"),
            Self::Unavailable(message) | Self::Other(message) => write!(f, "the blob store failed: {message}"),
        }
    }
}

impl std::error::Error for BlobError {}

/// Both ends included.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ByteRange {
    pub start: u64,
    pub end: u64,
}

impl ByteRange {
    pub fn length(self) -> u64 {
        self.end - self.start + 1
    }
}

pub enum Blobs {
    Directory(DirectoryBlobs),
    S3(S3Blobs),
}

/// A blob being written: nothing of it is there before `finish`, nor when it is dropped.
pub enum BlobWriter {
    Directory(DirectoryWriter),
    S3(Box<S3Writer>),
}

impl Blobs {
    /// `state_dir` is where an upload of unknown length waits until it is whole.
    pub fn open(location: BlobLocation, http: HttpClient, state_dir: &Path) -> Self {
        match location {
            BlobLocation::Directory(directory) => Self::Directory(DirectoryBlobs::new(directory)),
            BlobLocation::S3(location) => Self::S3(S3Blobs::new(location, http, state_dir.join("spool"))),
        }
    }

    /// Begins a blob of `size` bytes, where that is known. A key is never written twice.
    pub async fn begin(&self, key: &str, size: Option<u64>) -> Result<BlobWriter, BlobError> {
        check_key(key)?;
        Ok(match self {
            Self::Directory(blobs) => BlobWriter::Directory(blobs.begin(key).await?),
            Self::S3(blobs) => BlobWriter::S3(Box::new(blobs.begin(key, size).await?)),
        })
    }

    /// The bytes of a blob, or of a range within it; `None` when there is none.
    pub async fn get(&self, key: &str, range: Option<ByteRange>) -> Result<Option<Body>, BlobError> {
        check_key(key)?;
        match self {
            Self::Directory(blobs) => blobs.get(key, range).await,
            Self::S3(blobs) => blobs.get(key, range).await,
        }
    }

    /// Deletes a blob; one that is not there is none.
    pub async fn delete(&self, key: &str) -> Result<(), BlobError> {
        check_key(key)?;
        match self {
            Self::Directory(blobs) => blobs.delete(key).await,
            Self::S3(blobs) => blobs.delete(key).await,
        }
    }

    /// Removes what uploads cut off longer than `age` ago left on this machine.
    pub async fn sweep(&self, age: Duration) -> Result<(), BlobError> {
        match self {
            Self::Directory(blobs) => blobs.sweep(age).await,
            Self::S3(blobs) => blobs.sweep(age).await,
        }
    }
}

impl BlobWriter {
    pub async fn write(&mut self, bytes: Bytes) -> Result<(), BlobError> {
        match self {
            Self::Directory(writer) => writer.write(bytes).await,
            Self::S3(writer) => writer.write(bytes).await,
        }
    }

    /// Makes it whole, and answers how many bytes it is.
    pub async fn finish(self) -> Result<u64, BlobError> {
        match self {
            Self::Directory(writer) => writer.finish().await,
            Self::S3(writer) => writer.finish().await,
        }
    }
}

/// A key is this program's own: segments of letters, digits, `.`, `_` and `-`.
fn check_key(key: &str) -> Result<(), BlobError> {
    let segment = |segment: &str| {
        !segment.is_empty()
            && !segment.starts_with('.')
            && segment.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"._-".contains(&byte))
    };
    if key.split('/').all(segment) {
        Ok(())
    } else {
        Err(BlobError::Other("a blob's key is not usable".to_owned()))
    }
}
