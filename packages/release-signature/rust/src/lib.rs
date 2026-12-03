//! Verification of Telo release signatures: DSSE envelopes over Ed25519, the two payloads, the embedded
//! root keys, the keys set in force, and never backwards. The verifying half of the twin of
//! `@telorun/release-signature`, whose README is the specification and whose `conformance/` both run.
//! Signing and key generation are Node's alone; `sign.rs` holds what writing an envelope back needs.

#![forbid(unsafe_code)]

mod base64url;
mod dsse;
mod embedded_release_keys;
mod embedded_roots;
mod errors;
mod keys;
mod payloads;
mod release_keys;
mod semver;
mod sign;
mod verify;

pub use base64url::{decode_base64_url, encode_base64_url};
pub use dsse::{pae, parse_envelope, payload_digest, verified_by, DsseEnvelope, DsseSignature, EnvelopeInput};
pub use embedded_release_keys::embedded_release_keys;
pub use embedded_roots::{embedded_roots, embedded_roots_are_test_roots};
pub use errors::{ReleaseSignatureError, ReleaseSignatureErrorCode};
pub use keys::key_id_of;
pub use payloads::{
    validate_release_keys_payload, validate_release_payload, ImageRole, ListedReleaseKey, ReleaseContracts,
    ReleaseFile, ReleaseImage, ReleaseImagePlatform, ReleaseKey, ReleaseKeysPayload, ReleasePayload,
    ReleaseProduct, RELEASE_KEYS_PAYLOAD_TYPE, RELEASE_PAYLOAD_TYPE,
};
pub use release_keys::{current_release_keys, stated_keys_version, CurrentReleaseKeys, CurrentReleaseKeysOptions};
pub use semver::{compare_semver, is_semver};
pub use sign::serialize_envelope;
pub use verify::{
    check_release_file, decide_version, verify_release, ReleaseFileCheck, VerifiedRelease, VerifyReleaseOptions,
    VersionDecision,
};
