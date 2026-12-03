use std::fmt;
use std::io;

/// The three refusals an archive meets.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ArchiveErrorCode {
    Malformed,
    DigestMismatch,
    TooLarge,
}

impl ArchiveErrorCode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Malformed => "archive_malformed",
            Self::DigestMismatch => "archive_digest_mismatch",
            Self::TooLarge => "archive_too_large",
        }
    }
}

/// A refusal; `reason` names the rule in a stable kebab-case word.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ArchiveError {
    pub code: ArchiveErrorCode,
    pub reason: &'static str,
    pub message: String,
}

impl fmt::Display for ArchiveError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for ArchiveError {}

pub(crate) fn malformed(reason: &'static str, message: impl Into<String>) -> ArchiveError {
    ArchiveError { code: ArchiveErrorCode::Malformed, reason, message: message.into() }
}

pub(crate) fn too_large(reason: &'static str, message: impl Into<String>) -> ArchiveError {
    ArchiveError { code: ArchiveErrorCode::TooLarge, reason, message: message.into() }
}

/// What stops a transfer: the archive's own refusal, or an I/O failure reported as it failed.
#[derive(Debug)]
pub enum TransferError {
    Archive(ArchiveError),
    Io(io::Error),
}

impl fmt::Display for TransferError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Archive(error) => error.fmt(f),
            Self::Io(error) => error.fmt(f),
        }
    }
}

impl std::error::Error for TransferError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Archive(error) => Some(error),
            Self::Io(error) => Some(error),
        }
    }
}

impl From<ArchiveError> for TransferError {
    fn from(error: ArchiveError) -> Self {
        Self::Archive(error)
    }
}

impl From<io::Error> for TransferError {
    fn from(error: io::Error) -> Self {
        Self::Io(error)
    }
}
