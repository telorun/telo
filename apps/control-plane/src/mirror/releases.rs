//! Telo's releases: obtained as Telo publishes them, and verified by its signature whenever they are used.
//! No Node twin.

use serde_json::Value;
use telorun_release_signature::{
    current_release_keys, serialize_envelope, verify_release, CurrentReleaseKeysOptions, EnvelopeInput, ImageRole,
    ReleasePayload, ReleaseProduct, VerifyReleaseOptions, RELEASE_KEYS_PAYLOAD_TYPE, RELEASE_PAYLOAD_TYPE,
};

use super::registry::{manifest, small_blob, verified_tag, Named, TELO_REGISTRY, TELO_RELEASES};
use super::MirrorFailure;
use crate::bounds::ENVELOPE_BYTES;
use crate::error::Failure;
use crate::host::Host;
use crate::model::telo_releases::{keep_envelope_in, TeloReleaseRow};
use crate::store::host_state;
use crate::store::records::{select, select_one};
use crate::store::{Store, Tx};
use crate::{in_read, in_write, values};

const ACCEPTED_KEYS: &str = "release_keys";

/// Why a release cannot be run on.
#[derive(Debug)]
pub enum ReleaseFailure {
    /// It cannot be obtained, or does not verify; the sentence says which.
    Unavailable(String),
    Failure(Failure),
}

impl From<Failure> for ReleaseFailure {
    fn from(failure: Failure) -> Self {
        Self::Failure(failure)
    }
}

impl From<MirrorFailure> for ReleaseFailure {
    fn from(failure: MirrorFailure) -> Self {
        match failure {
            MirrorFailure::Failure(failure) => Self::Failure(failure),
            other => Self::Unavailable(format!("it could not be obtained: {}", other.detail())),
        }
    }
}

pub(crate) async fn accepted_keys(tx: &Tx<'_>) -> Result<Option<String>, Failure> {
    host_state::read(tx, ACCEPTED_KEYS).await
}

/// A release as its signature vouches for it, under the keys in force now.
pub async fn release(host: &Host, version: &str) -> Result<ReleasePayload, ReleaseFailure> {
    let (kept, accepted) = in_read!(&host.store, tx => {
        let row: Option<TeloReleaseRow> = select_one(&tx, "WHERE version = ?", values![version]).await?;
        Ok((row.and_then(|row| row.envelope), accepted_keys(&tx).await?))
    })?;
    if let Some(envelope) = kept {
        return verified(&envelope, ReleaseProduct::Telo, version, None, accepted.as_deref())
            .map(|(release, _)| release);
    }
    let named = Named { registry: TELO_REGISTRY, repository: TELO_RELEASES };
    let published = published_envelopes(host, &named, version).await?;
    let envelope = published
        .release
        .ok_or_else(|| ReleaseFailure::Unavailable("what is published as it is no release".to_owned()))?;
    let (keys, accepted) = (published.keys.as_deref(), accepted.as_deref());
    let release = obtained(&host.store, &envelope, ReleaseProduct::Telo, version, keys, accepted).await?;
    in_write!(&host.store, tx => {
        keep_envelope_in(&tx, version, &envelope).await?;
        verified_tag(&tx, &named, version, &published.digest).await
    })?;
    Ok(release)
}

/// A release just obtained, as its signature vouches for it, with the keys envelope published beside it. A keys
/// set higher than the accepted one is kept: a revocation is learned whoever delivers it, a refused release
/// included.
pub(crate) async fn obtained(
    store: &Store,
    envelope: &str,
    product: ReleaseProduct,
    version: &str,
    attached: Option<&str>,
    accepted: Option<&str>,
) -> Result<ReleasePayload, ReleaseFailure> {
    let verified = verified(envelope, product, version, attached, accepted);
    if let Ok((_, Some(learned))) = &verified {
        learn(store, learned).await?;
    } else if verified.is_err() {
        if let Some(learned) = learned_of(attached, accepted) {
            learn(store, &learned).await?;
        }
    }
    verified.map(|(release, _)| release)
}

/// What the artifact published as a version holds: the release and keys envelopes that lead its layers, which is
/// which being what each says it is, and the artifact's digest.
pub(crate) struct Published {
    pub release: Option<String>,
    pub keys: Option<String>,
    pub digest: String,
}

pub(crate) async fn published_envelopes(
    host: &Host,
    named: &Named<'_>,
    version: &str,
) -> Result<Published, ReleaseFailure> {
    let artifact = manifest(host, named, version).await?;
    let (mut release, mut keys) = (None, None);
    for (_, digest) in artifact.layers().into_iter().take(2) {
        let bytes = small_blob(host, named, &digest, ENVELOPE_BYTES).await?;
        let text = String::from_utf8(bytes).unwrap_or_default();
        match payload_type(&text).as_deref() {
            Some(RELEASE_PAYLOAD_TYPE) => release = Some(text),
            Some(RELEASE_KEYS_PAYLOAD_TYPE) => keys = Some(text),
            _ => {}
        }
    }
    Ok(Published { release, keys, digest: artifact.digest })
}

fn payload_type(text: &str) -> Option<String> {
    let envelope: Value = serde_json::from_str(text).ok()?;
    envelope["payloadType"].as_str().map(str::to_owned)
}

fn learned_of(attached: Option<&str>, accepted: Option<&str>) -> Option<String> {
    let options = CurrentReleaseKeysOptions {
        attached: attached.map(EnvelopeInput::Text),
        accepted: accepted.map(EnvelopeInput::Text),
        ..CurrentReleaseKeysOptions::default()
    };
    current_release_keys(options).ok()?.learned.map(|envelope| serialize_envelope(&envelope))
}

/// A release envelope as its signature vouches for it, and the keys set it taught where it is higher than the
/// accepted one.
pub(crate) fn verified(
    envelope: &str,
    product: ReleaseProduct,
    version: &str,
    attached: Option<&str>,
    accepted: Option<&str>,
) -> Result<(ReleasePayload, Option<String>), ReleaseFailure> {
    let refused = |error: telorun_release_signature::ReleaseSignatureError| {
        ReleaseFailure::Unavailable(format!("it does not verify: {}", error.message))
    };
    let options = CurrentReleaseKeysOptions {
        attached: attached.map(EnvelopeInput::Text),
        accepted: accepted.map(EnvelopeInput::Text),
        ..CurrentReleaseKeysOptions::default()
    };
    let keys = current_release_keys(options).map_err(refused)?;
    let options = VerifyReleaseOptions { keys: &keys, release: EnvelopeInput::Text(envelope), product, version };
    let release = verify_release(options).map_err(refused)?.release;
    Ok((release, keys.learned.map(|envelope| serialize_envelope(&envelope))))
}

/// The deploy contract generations a release answers, read from the envelope held for it; `None` where none is
/// held, or it does not verify under the keys in force: only resolving it will tell.
pub(crate) async fn held_contracts(tx: &Tx<'_>, version: &str) -> Result<Option<Vec<u64>>, Failure> {
    let row: Option<TeloReleaseRow> = select_one(tx, "WHERE version = ?", values![version]).await?;
    let Some(envelope) = row.and_then(|row| row.envelope) else { return Ok(None) };
    let accepted = accepted_keys(tx).await?;
    Ok(verified(&envelope, ReleaseProduct::Telo, version, None, accepted.as_deref())
        .ok()
        .map(|(release, _)| release.contracts.map(|contracts| contracts.deploy).unwrap_or_default()))
}

/// Keeps a keys set that is higher than the one kept, whatever another replica kept meanwhile.
pub(crate) async fn learn(store: &Store, learned: &str) -> Result<(), Failure> {
    use telorun_release_signature::stated_keys_version;
    in_write!(store, tx => {
        let held = accepted_keys(&tx).await?;
        let version = |text: &str| stated_keys_version(EnvelopeInput::Text(text)).unwrap_or(0);
        if held.is_none_or(|held| version(&held) < version(learned)) {
            host_state::write(&tx, ACCEPTED_KEYS, &learned).await?;
        }
        Ok(())
    })
}

/// Notes which releases are held here whole, for every platform a target runs.
pub async fn note_stored(host: &Host) -> Result<(), Failure> {
    let rows: Vec<TeloReleaseRow> =
        in_read!(&host.store, tx => select(&tx, "WHERE envelope IS NOT NULL", values![]).await)?;
    for row in rows {
        let Ok(release) = release(host, &row.version).await else { continue };
        let stored = is_stored(host, &release).await?;
        if stored != row.stored {
            in_write!(&host.store, tx => {
                tx.run("UPDATE telo_releases SET stored = ? WHERE version = ?", values![stored, &row.version]).await
            })?;
        }
    }
    Ok(())
}

async fn is_stored(host: &Host, release: &ReleasePayload) -> Result<bool, Failure> {
    let platforms: Vec<(String, String)> = in_read!(&host.store, tx => {
        let mut platforms = Vec::new();
        for target in select::<crate::model::rows::TargetRow>(&tx, "WHERE facts_json IS NOT NULL", values![]).await? {
            let platform = crate::model::placements::facts_of(&target)?.and_then(|facts| facts.platform);
            platforms.extend(platform.map(|platform| (platform.os, platform.arch)));
        }
        Ok(platforms)
    })?;
    let mut any = false;
    for image in release.images.iter().filter(|image| image.role == ImageRole::Runtime) {
        let (registry, repository) = image.repository.split_once('/').unwrap_or(("", &image.repository));
        let named = Named { registry, repository };
        let wanted = image.platforms.iter().filter(|platform| {
            platforms.is_empty() || platforms.contains(&(platform.os.clone(), platform.arch.clone()))
        });
        for platform in wanted {
            any = true;
            if !image_is_held(host, &named, &platform.digest).await? {
                return Ok(false);
            }
        }
    }
    Ok(any)
}

async fn image_is_held(host: &Host, named: &Named<'_>, digest: &str) -> Result<bool, Failure> {
    let holds = |what: &'static str, digest: String| async move {
        let name = format!("{}/{}/{what}/{digest}", named.registry, named.repository);
        in_read!(&host.store, tx => {
            tx.exists("SELECT 1 AS found FROM mirror_entries WHERE name = ?", values![&name]).await
        })
    };
    if !holds("manifests", digest.to_owned()).await? {
        return Ok(false);
    }
    let Ok(manifest) = manifest(host, named, digest).await else { return Ok(false) };
    let document: Value = serde_json::from_slice(&manifest.bytes).unwrap_or_default();
    let config = document["config"]["digest"].as_str().map(str::to_owned);
    for digest in manifest.layers().into_iter().map(|(_, digest)| digest).chain(config) {
        if !holds("blobs", digest).await? {
            return Ok(false);
        }
    }
    Ok(true)
}
