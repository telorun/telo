use std::cmp::Ordering;

use sha2::{Digest, Sha256};

use crate::dsse::{envelope_of, payload_digest, payload_json, verified_by, EnvelopeInput};
use crate::errors::{invalid, ReleaseSignatureError, ReleaseSignatureErrorCode};
use crate::keys::hex;
use crate::payloads::{
    validate_release_payload, ListedReleaseKey, ReleaseFile, ReleasePayload, ReleaseProduct, RELEASE_PAYLOAD_TYPE,
};
use crate::release_keys::CurrentReleaseKeys;
use crate::semver::{compare_semver, is_semver};

#[derive(Debug, Clone, Copy)]
pub struct VerifyReleaseOptions<'a> {
    /// What `current_release_keys` answered for the envelope attached to this release.
    pub keys: &'a CurrentReleaseKeys,
    /// `release.dsse.json`.
    pub release: EnvelopeInput<'a>,
    /// The product and exact version asked for.
    pub product: ReleaseProduct,
    pub version: &'a str,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VerifiedRelease {
    pub release: ReleasePayload,
    /// The version of the keys set it verified under.
    pub keys_version: u64,
    /// The release key that signed.
    pub signed_by: String,
}

fn vouches(key: &ListedReleaseKey, digest: &str) -> bool {
    key.releases.as_ref().is_none_or(|releases| releases.iter().any(|release| release == digest))
}

/// Verifies a release under the current keys set: by one listed key, open or closed over this very
/// payload; then the product and version as asked. Hashes of what is then fetched are checked with
/// `check_release_file` before the bytes are used.
pub fn verify_release(options: VerifyReleaseOptions<'_>) -> Result<VerifiedRelease, ReleaseSignatureError> {
    let keys = &options.keys.keys;
    let envelope = envelope_of(options.release, "The release envelope")?;
    let digest = payload_digest(&envelope)?;
    let trusted = |keyid: &str| {
        let key = keys.keys.iter().find(|key| key.keyid == keyid)?;
        vouches(key, &digest).then_some(key.public_key.as_str())
    };
    let Some(signed_by) = verified_by(&envelope, trusted)? else {
        let mut signers: Vec<&str> = Vec::new();
        for signature in &envelope.signatures {
            if !signers.contains(&signature.keyid.as_str()) {
                signers.push(&signature.keyid);
            }
        }
        let version = keys.version;
        if signers.is_empty() {
            return Err(invalid(format!(
                "The release envelope is not signed. The release keys in force are version {version}."
            )));
        }
        let said: Vec<_> = signers.iter().map(|keyid| key_says(keyid, &keys.keys, &digest)).collect();
        return Err(invalid(format!(
            "The release envelope is signed by {}; the release keys version {version} does not trust it for this release.",
            said.join(", ")
        )));
    };
    let release = validate_release_payload(&payload_json(&envelope, RELEASE_PAYLOAD_TYPE, "The release envelope")?)?;
    if release.product != options.product {
        let (given, asked) = (release.product.as_str(), options.product.as_str());
        return Err(invalid(format!("The release is for {given}, not {asked}.")));
    }
    if release.version != options.version {
        let (given, asked) = (&release.version, options.version);
        return Err(invalid(format!("The release is version {given}, not {asked}.")));
    }
    Ok(VerifiedRelease { release, keys_version: keys.version, signed_by })
}

/// A signer as a refusal names it. A `keyid` is the envelope's own text, unverified.
fn key_says(keyid: &str, keys: &[ListedReleaseKey], digest: &str) -> String {
    let valid = keyid.len() == 64 && keyid.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'));
    let name = if valid { keyid } else { "a key with no valid id" };
    match keys.iter().find(|key| key.keyid == keyid) {
        None => format!("{name} (not listed)"),
        Some(key) if !vouches(key, digest) => format!("{name} (closed, and not for {digest})"),
        Some(_) => format!("{name} (the signature does not verify)"),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VersionDecision {
    Newer,
    /// A no-op.
    Same,
}

/// Never backwards: SemVer precedence of `candidate` against the version running. Lower is refused as
/// `release_older`; text that is no SemVer version as `release_signature_invalid`.
pub fn decide_version(running: Option<&str>, candidate: &str) -> Result<VersionDecision, ReleaseSignatureError> {
    let Some(running) = running else { return Ok(VersionDecision::Newer) };
    match compare_semver(candidate, running) {
        Some(Ordering::Greater) => Ok(VersionDecision::Newer),
        Some(Ordering::Equal) => Ok(VersionDecision::Same),
        Some(Ordering::Less) => Err(ReleaseSignatureError {
            code: ReleaseSignatureErrorCode::Older,
            message: format!("Version {candidate} is older than the running {running}."),
        }),
        None => {
            let text = if is_semver(candidate) { running } else { candidate };
            Err(invalid(format!("Not a SemVer version: {text}")))
        }
    }
}

/// Holds a file's bytes to the size and hash the signed release lists; feed chunks to `update`, then `finish`.
#[derive(Debug, Clone)]
pub struct ReleaseFileCheck<'a> {
    file: &'a ReleaseFile,
    bytes: u64,
    hash: Sha256,
}

impl<'a> ReleaseFileCheck<'a> {
    pub fn new(file: &'a ReleaseFile) -> Self {
        Self { file, bytes: 0, hash: Sha256::new() }
    }

    pub fn update(&mut self, chunk: &[u8]) {
        self.bytes += chunk.len() as u64;
        self.hash.update(chunk);
    }

    pub fn finish(self) -> Result<(), ReleaseSignatureError> {
        let ReleaseFile { name, bytes, sha256, .. } = self.file;
        if self.bytes != *bytes {
            return Err(invalid(format!("{name} is {} bytes, not the signed {bytes}.", self.bytes)));
        }
        if hex(&self.hash.finalize()) != *sha256 {
            return Err(invalid(format!("{name} does not match its signed SHA-256.")));
        }
        Ok(())
    }
}

pub fn check_release_file(file: &ReleaseFile, bytes: &[u8]) -> Result<(), ReleaseSignatureError> {
    let mut check = ReleaseFileCheck::new(file);
    check.update(bytes);
    check.finish()
}
