use std::collections::HashMap;

use crate::dsse::{envelope_of, payload_json, verified_by, DsseEnvelope, EnvelopeInput};
use crate::embedded_release_keys::embedded_release_keys;
use crate::embedded_roots::embedded_roots;
use crate::errors::{invalid, ReleaseSignatureError};
use crate::keys::key_id_of;
use crate::payloads::{
    safe_integer, validate_release_keys_payload, ReleaseKey, ReleaseKeysPayload, RELEASE_KEYS_PAYLOAD_TYPE,
};

#[derive(Debug, Clone, Copy, Default)]
pub struct CurrentReleaseKeysOptions<'a> {
    /// The `release-keys.dsse.json` attached to a release.
    pub attached: Option<EnvelopeInput<'a>>,
    /// The envelope this installation last accepted.
    pub accepted: Option<EnvelopeInput<'a>>,
    /// This build's own unless a test supplies one.
    pub embedded: Option<EnvelopeInput<'a>>,
    /// The trusted roots; the embedded ones unless a test supplies its own.
    pub roots: Option<&'a [ReleaseKey]>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CurrentReleaseKeys {
    /// The set in force: the highest version, never a union.
    pub keys: ReleaseKeysPayload,
    pub envelope: DsseEnvelope,
    /// The attached envelope when it verifies and is higher than the accepted one. Keep it as the new
    /// accepted one at once, whatever becomes of the release that carried it.
    pub learned: Option<DsseEnvelope>,
}

struct Candidate {
    keys: ReleaseKeysPayload,
    envelope: DsseEnvelope,
}

type Roots<'a> = HashMap<&'a str, &'a str>;

/// The keys set in force among the attached, the accepted and the embedded envelope. The highest
/// version wins; on equal versions the embedded one, then the accepted one.
pub fn current_release_keys(
    options: CurrentReleaseKeysOptions<'_>,
) -> Result<CurrentReleaseKeys, ReleaseSignatureError> {
    let roots = root_map(options.roots.unwrap_or_else(|| embedded_roots()))?;
    let embedded = options.embedded.unwrap_or_else(|| EnvelopeInput::Envelope(embedded_release_keys()));
    let embedded = candidate(embedded, &roots, "The embedded release-keys envelope")?
        .ok_or_else(|| invalid("The release-keys envelope this build embeds is not signed by a root it embeds."))?;

    let accepted = match options.accepted {
        None => None,
        Some(accepted) => accepted_candidate(accepted, &roots, embedded.keys.version)?,
    };
    let attached = options
        .attached
        .and_then(|attached| envelope_of(attached, "The attached release-keys envelope").ok());
    // Signed by a root of this build and not readable as a keys set is a restriction it does not know.
    let attached = match &attached {
        None => None,
        Some(envelope) => {
            candidate(EnvelopeInput::Envelope(envelope), &roots, "The attached release-keys envelope")?
        }
    };

    let learned = attached
        .as_ref()
        .filter(|attached| {
            accepted.as_ref().is_none_or(|accepted| attached.keys.version > accepted.keys.version)
        })
        .map(|attached| attached.envelope.clone());
    let mut current = embedded;
    for next in [accepted, attached].into_iter().flatten() {
        if next.keys.version > current.keys.version {
            current = next;
        }
    }
    Ok(CurrentReleaseKeys { keys: current.keys, envelope: current.envelope, learned })
}

/// The version an envelope's payload states, unverified: for comparing two envelopes that were
/// accepted. `None` when it states none.
pub fn stated_keys_version(input: EnvelopeInput<'_>) -> Option<u64> {
    let envelope = envelope_of(input, "An envelope").ok()?;
    let payload = payload_json(&envelope, RELEASE_KEYS_PAYLOAD_TYPE, "An envelope").ok()?;
    safe_integer(payload.get("version")).filter(|version| *version >= 1)
}

/// `None` when no root of this build signed it.
fn candidate(
    input: EnvelopeInput<'_>,
    roots: &Roots<'_>,
    what: &str,
) -> Result<Option<Candidate>, ReleaseSignatureError> {
    let envelope = envelope_of(input, what)?;
    // A payload that does not decode is signed by nobody.
    if !matches!(verified_by(&envelope, |keyid| roots.get(keyid).copied()), Ok(Some(_))) {
        return Ok(None);
    }
    let keys = validate_release_keys_payload(&payload_json(&envelope, RELEASE_KEYS_PAYLOAD_TYPE, what)?)?;
    Ok(Some(Candidate { keys, envelope }))
}

/// An accepted set this build cannot verify is dropped only where the embedded one already stands for it.
fn accepted_candidate(
    input: EnvelopeInput<'_>,
    roots: &Roots<'_>,
    embedded_version: u64,
) -> Result<Option<Candidate>, ReleaseSignatureError> {
    let why = match candidate(input, roots, "The accepted release-keys envelope") {
        Ok(Some(found)) => return Ok(Some(found)),
        Ok(None) => "no root this build embeds signed it".to_owned(),
        Err(error) => error.message,
    };
    let version = match stated_keys_version(input) {
        Some(version) if version <= embedded_version => return Ok(None),
        Some(version) => format!("version {version}"),
        None => "of no readable version".to_owned(),
    };
    Err(invalid(format!(
        "This build is too old for the release keys it once accepted ({version}, above its own {embedded_version}): {why}"
    )))
}

fn root_map(roots: &[ReleaseKey]) -> Result<Roots<'_>, ReleaseSignatureError> {
    roots
        .iter()
        .map(|root| {
            if key_id_of(&root.public_key)? != root.keyid {
                return Err(invalid(format!("The root {} is not the SHA-256 of its public key.", root.keyid)));
            }
            Ok((root.keyid.as_str(), root.public_key.as_str()))
        })
        .collect()
}
