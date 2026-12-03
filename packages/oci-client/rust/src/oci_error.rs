//! A failed read of a registry, its cause told apart. Twins `registry-reply.ts` and
//! `digest-mismatch.ts` of `../../nodejs/src/`, which are two errors where this is one
//! with a classified failure.

/// What was being read when a registry answered.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RegistryRead {
    Manifest,
    Blob,
    Tags,
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{message}")]
pub struct OciError {
    pub message: String,
    /// What failed, when it is one a caller acts on.
    pub failure: Option<OciFailure>,
}

/// A failure a caller tells apart: a reply that was not 2xx, a request that reached no
/// host, or bytes that are not what the digest they were asked by names.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OciFailure {
    Reply { status: u16, read: RegistryRead },
    Unreachable,
    DigestMismatch { read: RegistryRead, expected: String, received: String },
}

pub(crate) fn oci_error(message: impl Into<String>) -> OciError {
    OciError { message: message.into(), failure: None }
}

pub(crate) fn classified(message: impl Into<String>, failure: OciFailure) -> OciError {
    OciError { message: message.into(), failure: Some(failure) }
}

impl OciError {
    pub(crate) fn digest_mismatch(read: RegistryRead, expected: &str, received: &str, location: &str) -> Self {
        let what = match read {
            RegistryRead::Manifest => "manifest",
            RegistryRead::Blob => "blob",
            RegistryRead::Tags => "tag list",
        };
        classified(
            format!(
                "OCI {what} digest mismatch reading from {location}: requested {expected}, received {received}. \
                 Different bytes were returned than the digest names."
            ),
            OciFailure::DigestMismatch { read, expected: expected.to_string(), received: received.to_string() },
        )
    }

    /// The error a failed read of a blob's stream carries, or `describe`'s words for one
    /// the stream did not raise itself.
    #[cfg(feature = "blocking")]
    pub(crate) fn of_read(error: std::io::Error, describe: impl FnOnce(&std::io::Error) -> String) -> Self {
        match error.get_ref().and_then(|inner| inner.downcast_ref::<OciError>()) {
            Some(inner) => inner.clone(),
            None => oci_error(describe(&error)),
        }
    }
}
