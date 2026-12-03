//! Twins `../../nodejs/src/verified-blob.ts`.

use sha2::{Digest, Sha256};

use crate::content_digest::digest_text;
use crate::oci_error::{OciError, RegistryRead};

/// Holds a blob's bytes to the digest they were asked by.
pub(crate) struct BlobVerifier {
    hash: Sha256,
    expected: String,
    location: String,
}

impl BlobVerifier {
    pub(crate) fn new(expected: &str, location: String) -> Self {
        Self { hash: Sha256::new(), expected: expected.to_string(), location }
    }

    pub(crate) fn update(&mut self, bytes: &[u8]) {
        self.hash.update(bytes);
    }

    /// Every byte was seen.
    pub(crate) fn finish(&self) -> Result<(), OciError> {
        let received = digest_text(&self.hash.clone().finalize());
        if received == self.expected {
            return Ok(());
        }
        Err(OciError::digest_mismatch(RegistryRead::Blob, &self.expected, &received, &self.location))
    }
}

#[cfg(feature = "blocking")]
pub use blocking::OciBlob;

#[cfg(feature = "blocking")]
mod blocking {
    use std::io::{self, Read};

    use ureq::{Body, BodyReader};

    use super::BlobVerifier;

    /// One blob as a registry serves it: its bytes in order, failing instead of ending when
    /// they are not what the digest names. Nothing is buffered, so a reader holds bytes before
    /// they are verified and may act on them only once the stream has ended.
    pub struct OciBlob {
        reader: BodyReader<'static>,
        verifier: BlobVerifier,
        size: Option<u64>,
    }

    impl OciBlob {
        pub(crate) fn new(body: Body, expected: &str, location: String) -> Self {
            Self {
                size: body.content_length(),
                reader: body.into_reader(),
                verifier: BlobVerifier::new(expected, location),
            }
        }

        /// The `Content-Length` the registry stated, where it stated one.
        pub fn size(&self) -> Option<u64> {
            self.size
        }
    }

    impl Read for OciBlob {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            let read = self.reader.read(buf)?;
            if read > 0 || buf.is_empty() {
                self.verifier.update(&buf[..read]);
                return Ok(read);
            }
            match self.verifier.finish() {
                Ok(()) => Ok(0),
                Err(mismatch) => Err(io::Error::new(io::ErrorKind::InvalidData, mismatch)),
            }
        }
    }
}
