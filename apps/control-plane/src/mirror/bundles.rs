//! An air-gapped bundle brought into the mirror: every release it holds verified as the installed build
//! verifies one, and their images and artifacts kept under the names a registry serves them by, so `/v2`
//! answers for them as if they had been fetched. No Node twin.
//!
//! The bundle is read once, in order, as a stream: each blob is kept as it arrives, held to its digest, and is
//! garbage until the row naming it is committed. `index.json` comes last, so what is kept is decided only once
//! the whole was read, and all of it is recorded in one transaction or none of it is.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::future::poll_fn;
use std::pin::Pin;

use aws_lc_rs::digest::{Context, SHA256};
use bytes::Bytes;
use http_body::Body as _;
use serde_json::Value;
use telorun_release_signature::{
    current_release_keys, decide_version, decode_base64_url, serialize_envelope, verify_release,
    CurrentReleaseKeysOptions, EnvelopeInput, ReleasePayload, ReleaseProduct, ReleaseSignatureError,
    VerifyReleaseOptions, RELEASE_KEYS_PAYLOAD_TYPE, RELEASE_PAYLOAD_TYPE,
};
use tokio::io::{AsyncRead, AsyncReadExt};

use super::cache::{replace, whole, EntryRow};
use super::registry::{is_digest, is_registry, is_release_content, is_repository, is_tag, TELO_REGISTRY, TELO_RELEASES};
use super::releases::{accepted_keys, learn};
use crate::agents::install::keep_own_release_in;
use crate::blobs::{BlobError, Blobs};
use crate::bounds::{
    ARCHIVE_KEPT, BUNDLE_BLOBS, BUNDLE_CHUNK_BYTES, BUNDLE_DOCUMENT_BYTES, ENVELOPE_BYTES, MANIFEST_BYTES,
    MIRROR_BLOB_BYTES,
};
use crate::error::{Failure, StartRefusal};
use crate::model::archives::discard_blob;
use crate::model::telo_releases::keep_envelope_in;
use crate::random::{hex, random_hex};
use crate::release_files::{RELEASES_REPOSITORY, RELEASE_ARTIFACT_TYPE};
use crate::store::records::select_one;
use crate::store::Store;
use crate::{in_read, in_write, values, VERSION};

const BLOCK: usize = 512;
const INDEX_TYPE: &str = "application/vnd.oci.image.index.v1+json";
const MANIFEST_TYPE: &str = "application/vnd.oci.image.manifest.v1+json";

/// A release a bundle brought.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Imported {
    pub product: ReleaseProduct,
    pub version: String,
}

/// Brings every release `bundle` holds into the mirror, each verified under the keys in force: the attached,
/// the one this control plane accepted and the one this build embeds. A control plane's release older than
/// this build is refused as `release_older`, one that does not verify as `release_signature_invalid`, and a
/// bundle that is not whole or whose bytes are not what their digests say as no bundle. Refused, nothing is
/// recorded and what was kept of it is the collector's.
pub async fn import(store: &Store, blobs: &Blobs, bundle: impl AsyncRead + Unpin) -> Result<Vec<Imported>, StartRefusal> {
    let mut made = Vec::new();
    let done = imported(store, blobs, bundle, &mut made).await;
    let Err(refusal) = done else { return done };
    if made.is_empty() {
        return Err(refusal);
    }
    let forgotten = in_write!(store, tx => {
        for key in &made {
            discard_blob(&tx, key).await?;
        }
        Ok(())
    });
    match forgotten {
        Ok(()) => Err(refusal),
        Err(failure) => Err(StartRefusal {
            code: refusal.code,
            message: format!("{} (what was kept of it is removed within a day: {failure})", refusal.message),
        }),
    }
}

/// A blob of the bundle, kept under a key of its own.
struct Held {
    key: String,
    bytes: u64,
}

#[derive(Default)]
struct Read {
    /// By digest.
    blobs: HashMap<String, Held>,
    index: Option<Vec<u8>>,
}

/// What a name of the mirror is to hold.
struct Planned {
    digest: Option<String>,
    media_type: Option<String>,
    /// The digest of the blob of the bundle it holds; none for a tag, which points at a digest.
    blob: Option<String>,
    release: bool,
    /// The version tag of a release this bundle verified.
    verified: bool,
}

fn no_bundle(why: impl std::fmt::Display) -> StartRefusal {
    StartRefusal::other(format!("it is no bundle: {why}"))
}

fn stored(error: BlobError) -> StartRefusal {
    StartRefusal::other(error.to_string())
}

fn refused(error: ReleaseSignatureError) -> StartRefusal {
    StartRefusal::new(error.code.as_str(), error.message)
}

async fn imported(
    store: &Store,
    blobs: &Blobs,
    mut bundle: impl AsyncRead + Unpin,
    made: &mut Vec<String>,
) -> Result<Vec<Imported>, StartRefusal> {
    let read = read_bundle(store, blobs, &mut bundle, made).await?;
    let index = read.index.as_deref().ok_or_else(|| no_bundle("it holds no index.json"))?;
    let index: Value = serde_json::from_slice(index).map_err(|_| no_bundle("its index.json does not read"))?;
    let mut plan = BTreeMap::new();
    let mut releases = Vec::new();
    let mut accepted = in_read!(store, tx => accepted_keys(&tx).await)?;
    for listed in index["manifests"].as_array().into_iter().flatten() {
        if listed["artifactType"] != RELEASE_ARTIFACT_TYPE {
            continue;
        }
        let digest = listed["digest"].as_str().unwrap_or_default();
        let artifact = document(blobs, &read, digest, MANIFEST_BYTES).await?;
        let (release, keys) = envelopes(blobs, &read, &artifact).await?;
        let payload = verified(store, &release, keys.as_deref(), &mut accepted).await?;
        plan_artifact(&mut plan, &read, &payload, digest, &artifact)?;
        for image in &payload.images {
            plan_image(&mut plan, blobs, &read, image).await?;
        }
        releases.push((payload, release));
    }
    if releases.is_empty() {
        return Err(no_bundle("it holds no release"));
    }
    let known: Vec<(&str, &str)> = releases
        .iter()
        .filter(|(payload, _)| payload.product == ReleaseProduct::Telo)
        .map(|(payload, envelope)| (payload.version.as_str(), envelope.as_str()))
        .collect();
    let own = releases
        .iter()
        .find(|(payload, _)| payload.product == ReleaseProduct::ControlPlane && payload.version == VERSION);
    record(store, blobs, &read, plan, &known, own.map(|(_, envelope)| envelope.as_str()), made).await?;
    Ok(releases.into_iter().map(|(payload, _)| Imported { product: payload.product, version: payload.version }).collect())
}

/// Reads the tar to its end marker, keeping each blob and `index.json`; anything else is passed over.
async fn read_bundle(
    store: &Store,
    blobs: &Blobs,
    bundle: &mut (impl AsyncRead + Unpin),
    made: &mut Vec<String>,
) -> Result<Read, StartRefusal> {
    let mut read = Read::default();
    let mut header = [0u8; BLOCK];
    while header_of(bundle, &mut header).await? {
        let size = octal(&header[124..136]).ok_or_else(|| no_bundle("a header of it does not read"))?;
        let name = name_of(&header);
        let regular = matches!(header[156], b'0' | 0);
        let blob = name.strip_prefix("blobs/sha256/").map(|hex| format!("sha256:{hex}")).filter(|_| regular);
        match blob {
            Some(digest) if is_digest(&digest) && !read.blobs.contains_key(&digest) => {
                if read.blobs.len() >= BUNDLE_BLOBS {
                    return Err(no_bundle(format!("it holds more than {BUNDLE_BLOBS} blobs")));
                }
                if size > MIRROR_BLOB_BYTES {
                    return Err(no_bundle(format!("{digest} is larger than {MIRROR_BLOB_BYTES} bytes")));
                }
                let key = keep(store, blobs, bundle, &digest, size, made).await?;
                read.blobs.insert(digest, Held { key, bytes: size });
            }
            _ if regular && name == "index.json" => {
                if size > BUNDLE_DOCUMENT_BYTES as u64 {
                    return Err(no_bundle(format!("its index.json is larger than {BUNDLE_DOCUMENT_BYTES} bytes")));
                }
                let mut bytes = vec![0; size as usize];
                bundle.read_exact(&mut bytes).await.map_err(ended)?;
                read.index = Some(bytes);
            }
            _ => pass(bundle, size).await?,
        }
        pass(bundle, (BLOCK as u64 - size % BLOCK as u64) % BLOCK as u64).await?;
    }
    Ok(read)
}

fn ended(error: std::io::Error) -> StartRefusal {
    match error.kind() {
        std::io::ErrorKind::UnexpectedEof => no_bundle("it ends inside an entry"),
        _ => StartRefusal::other(format!("the bundle cannot be read: {error}")),
    }
}

/// The next header; `false` at the end marker, or where the bytes end between two entries.
async fn header_of(bundle: &mut (impl AsyncRead + Unpin), header: &mut [u8; BLOCK]) -> Result<bool, StartRefusal> {
    let mut filled = 0;
    while filled < BLOCK {
        let count = bundle.read(&mut header[filled..]).await.map_err(ended)?;
        if count == 0 {
            return if filled == 0 { Ok(false) } else { Err(no_bundle("it ends inside a header")) };
        }
        filled += count;
    }
    Ok(header.iter().any(|byte| *byte != 0))
}

fn octal(field: &[u8]) -> Option<u64> {
    let text = std::str::from_utf8(field).ok()?;
    let text = text.trim_matches(|c: char| c == '\0' || c == ' ');
    if text.is_empty() {
        return Some(0);
    }
    u64::from_str_radix(text, 8).ok()
}

fn name_of(header: &[u8; BLOCK]) -> String {
    let text = |field: &[u8]| {
        let end = field.iter().position(|byte| *byte == 0).unwrap_or(field.len());
        String::from_utf8_lossy(&field[..end]).into_owned()
    };
    let mut name = text(&header[0..100]);
    if &header[257..262] == b"ustar" {
        let prefix = text(&header[345..500]);
        if !prefix.is_empty() {
            name = format!("{prefix}/{name}");
        }
    }
    name.trim_start_matches("./").to_owned()
}

async fn pass(bundle: &mut (impl AsyncRead + Unpin), bytes: u64) -> Result<(), StartRefusal> {
    let passed = tokio::io::copy(&mut bundle.take(bytes), &mut tokio::io::sink()).await.map_err(ended)?;
    if passed < bytes {
        return Err(no_bundle("it ends inside an entry"));
    }
    Ok(())
}

/// A key of the blob store, garbage until a row names it.
async fn begun(store: &Store, made: &mut Vec<String>) -> Result<String, StartRefusal> {
    let key = format!("mirror/{}", random_hex()?);
    in_write!(store, tx => {
        let garbage = values![&key, tx.now + ARCHIVE_KEPT];
        tx.run("INSERT INTO blob_garbage (blob_key, delete_after) VALUES (?, ?)", garbage).await
    })?;
    made.push(key.clone());
    Ok(key)
}

/// Keeps the next `size` bytes of the bundle, which must be what `digest` says.
async fn keep(
    store: &Store,
    blobs: &Blobs,
    bundle: &mut (impl AsyncRead + Unpin),
    digest: &str,
    size: u64,
    made: &mut Vec<String>,
) -> Result<String, StartRefusal> {
    let key = begun(store, made).await?;
    let mut writer = blobs.begin(&key, Some(size)).await.map_err(stored)?;
    let mut hash = Context::new(&SHA256);
    let mut buffer = vec![0; BUNDLE_CHUNK_BYTES];
    let mut left = size;
    while left > 0 {
        let wanted = buffer.len().min(usize::try_from(left).unwrap_or(usize::MAX));
        let count = bundle.read(&mut buffer[..wanted]).await.map_err(ended)?;
        if count == 0 {
            return Err(no_bundle("it ends inside an entry"));
        }
        hash.update(&buffer[..count]);
        writer.write(Bytes::copy_from_slice(&buffer[..count])).await.map_err(stored)?;
        left -= count as u64;
    }
    // Dropped unfinished, the writer leaves nothing.
    if format!("sha256:{}", hex(hash.finish().as_ref())) != digest {
        return Err(no_bundle(format!("the blob {digest} does not hold what its digest says")));
    }
    writer.finish().await.map_err(stored)?;
    Ok(key)
}

/// A blob of the bundle, whole: at most `most` bytes.
async fn bytes_of(blobs: &Blobs, read: &Read, digest: &str, most: usize) -> Result<Vec<u8>, StartRefusal> {
    let held = read.blobs.get(digest).ok_or_else(|| no_bundle(format!("it holds no {digest}")))?;
    if held.bytes > most as u64 {
        return Err(no_bundle(format!("{digest} is larger than {most} bytes")));
    }
    let body = blobs.get(&held.key, None).await.map_err(stored)?;
    let body = body.ok_or_else(|| StartRefusal::other(format!("what was kept of {digest} is gone from the blob store")))?;
    whole(body, most).await.map_err(|failure| StartRefusal::other(format!("the blob store failed: {}", failure.detail())))
}

async fn document(blobs: &Blobs, read: &Read, digest: &str, most: usize) -> Result<Value, StartRefusal> {
    let bytes = bytes_of(blobs, read, digest, most).await?;
    serde_json::from_slice(&bytes).map_err(|_| no_bundle(format!("{digest} is no JSON document")))
}

/// The two envelopes that lead a release artifact's layers; which is which is what each says it is.
async fn envelopes(blobs: &Blobs, read: &Read, artifact: &Value) -> Result<(String, Option<String>), StartRefusal> {
    let (mut release, mut keys) = (None, None);
    for layer in artifact["layers"].as_array().into_iter().flatten().take(2) {
        let digest = layer["digest"].as_str().unwrap_or_default();
        let text = String::from_utf8(bytes_of(blobs, read, digest, ENVELOPE_BYTES).await?).unwrap_or_default();
        let said: Value = serde_json::from_str(&text).unwrap_or_default();
        match said["payloadType"].as_str() {
            Some(RELEASE_PAYLOAD_TYPE) => release = Some(text),
            Some(RELEASE_KEYS_PAYLOAD_TYPE) => keys = Some(text),
            _ => {}
        }
    }
    let release = release
        .ok_or_else(|| StartRefusal::new("release_signature_invalid", "a release artifact of it holds no release"))?;
    Ok((release, keys))
}

/// The product and version a release envelope says it is, unverified: what it is then verified as.
fn said(envelope: &str) -> Option<(ReleaseProduct, String)> {
    let envelope: Value = serde_json::from_str(envelope).ok()?;
    let payload = decode_base64_url(envelope["payload"].as_str()?, "the payload").ok()?;
    let payload: Value = serde_json::from_slice(&payload).ok()?;
    let product = match payload["product"].as_str()? {
        "telo" => ReleaseProduct::Telo,
        "control-plane" => ReleaseProduct::ControlPlane,
        _ => return None,
    };
    Some((product, payload["version"].as_str()?.to_owned()))
}

/// A release as its signature vouches for it. A keys set higher than the accepted one is kept whatever becomes
/// of the release that carried it, and is the one the next release of the bundle is held to.
async fn verified(
    store: &Store,
    release: &str,
    attached: Option<&str>,
    accepted: &mut Option<String>,
) -> Result<ReleasePayload, StartRefusal> {
    let (product, version) = said(release)
        .ok_or_else(|| StartRefusal::new("release_signature_invalid", "a release of it does not say what it is"))?;
    let keys = current_release_keys(CurrentReleaseKeysOptions {
        attached: attached.map(EnvelopeInput::Text),
        accepted: accepted.as_deref().map(EnvelopeInput::Text),
        ..CurrentReleaseKeysOptions::default()
    })
    .map_err(refused)?;
    if let Some(learned) = &keys.learned {
        let learned = serialize_envelope(learned);
        learn(store, &learned).await?;
        *accepted = Some(learned);
    }
    let options = VerifyReleaseOptions { keys: &keys, release: EnvelopeInput::Text(release), product, version: &version };
    let payload = verify_release(options).map_err(refused)?.release;
    if product == ReleaseProduct::ControlPlane {
        decide_version(Some(VERSION), &version).map_err(refused)?;
    }
    Ok(payload)
}

fn put(plan: &mut BTreeMap<String, Planned>, name: String, planned: Planned) {
    plan.entry(name).or_insert(planned);
}

/// The artifact as `ghcr.io/telorun/releases/<product>` serves it: its manifest by digest and by the version,
/// and every blob it names, each of which is one of the release's envelopes or a file it lists by its hash.
fn plan_artifact(
    plan: &mut BTreeMap<String, Planned>,
    read: &Read,
    payload: &ReleasePayload,
    digest: &str,
    artifact: &Value,
) -> Result<(), StartRefusal> {
    let repository = match payload.product {
        ReleaseProduct::Telo => TELO_RELEASES,
        ReleaseProduct::ControlPlane => RELEASES_REPOSITORY,
    };
    let named = |what: &str, reference: &str| format!("{TELO_REGISTRY}/{repository}/{what}/{reference}");
    let release = is_release_content(TELO_REGISTRY, repository);
    let foreign = || {
        StartRefusal::new(
            "release_signature_invalid",
            format!("the artifact of release {} {} holds what the release does not list", payload.product.as_str(), payload.version),
        )
    };
    let layers = artifact["layers"].as_array().ok_or_else(foreign)?;
    let mut named_blobs = vec![artifact["config"]["digest"].as_str().ok_or_else(foreign)?.to_owned()];
    for (at, layer) in layers.iter().enumerate() {
        let digest = layer["digest"].as_str().ok_or_else(foreign)?;
        let listed = payload.files.iter().any(|file| {
            digest.strip_prefix("sha256:") == Some(file.sha256.as_str()) && layer["size"].as_u64() == Some(file.bytes)
        });
        if at >= 2 && !listed {
            return Err(foreign());
        }
        named_blobs.push(digest.to_owned());
    }
    for blob in named_blobs {
        if !read.blobs.contains_key(&blob) {
            return Err(no_bundle(format!("it holds no {blob}")));
        }
        let planned = Planned {
            digest: Some(blob.clone()),
            media_type: None,
            blob: Some(blob.clone()),
            release,
            verified: false,
        };
        put(plan, named("blobs", &blob), planned);
    }
    let media_type = artifact["mediaType"].as_str().unwrap_or(MANIFEST_TYPE).to_owned();
    let planned = Planned {
        digest: Some(digest.to_owned()),
        media_type: Some(media_type),
        blob: Some(digest.to_owned()),
        release,
        verified: false,
    };
    put(plan, named("manifests", digest), planned);
    let tag = Planned { digest: Some(digest.to_owned()), media_type: None, blob: None, release, verified: true };
    put(plan, named("manifests", &payload.version), tag);
    Ok(())
}

/// An image as its registry serves it: the index the release names, by digest and by its tag, and each of the
/// platforms the release names that the bundle holds, whole.
async fn plan_image(
    plan: &mut BTreeMap<String, Planned>,
    blobs: &Blobs,
    read: &Read,
    image: &telorun_release_signature::ReleaseImage,
) -> Result<(), StartRefusal> {
    let (registry, repository) = image.repository.split_once('/').unwrap_or_default();
    if !is_registry(registry) || !is_repository(repository) || !is_digest(&image.digest) {
        return Err(no_bundle(format!("{} is no image a registry serves", image.repository)));
    }
    let named = |what: &str, reference: &str| format!("{registry}/{repository}/{what}/{reference}");
    let release = is_release_content(registry, repository);
    let index = document(blobs, read, &image.digest, MANIFEST_BYTES).await?;
    let fallback = if index["manifests"].is_array() { INDEX_TYPE } else { MANIFEST_TYPE };
    let media_type = index["mediaType"].as_str().unwrap_or(fallback).to_owned();
    let planned = Planned {
        digest: Some(image.digest.clone()),
        media_type: Some(media_type),
        blob: Some(image.digest.clone()),
        release,
        verified: false,
    };
    put(plan, named("manifests", &image.digest), planned);
    if is_tag(&image.tag) {
        let tag =
            Planned { digest: Some(image.digest.clone()), media_type: None, blob: None, release, verified: false };
        put(plan, named("manifests", &image.tag), tag);
    }
    let mut platforms = 0;
    for platform in image.platforms.iter().filter(|platform| read.blobs.contains_key(&platform.digest)) {
        platforms += 1;
        let manifest = document(blobs, read, &platform.digest, MANIFEST_BYTES).await?;
        let media_type = manifest["mediaType"].as_str().unwrap_or(MANIFEST_TYPE).to_owned();
        let parts = [&manifest["config"]].into_iter().chain(manifest["layers"].as_array().into_iter().flatten());
        for part in parts {
            let digest = part["digest"].as_str().filter(|digest| read.blobs.contains_key(*digest));
            let digest = digest.ok_or_else(|| {
                no_bundle(format!("it does not hold all of {}@{}", image.repository, platform.digest))
            })?;
            let planned = Planned {
                digest: Some(digest.to_owned()),
                media_type: None,
                blob: Some(digest.to_owned()),
                release,
                verified: false,
            };
            put(plan, named("blobs", digest), planned);
        }
        let planned = Planned {
            digest: Some(platform.digest.clone()),
            media_type: Some(media_type),
            blob: Some(platform.digest.clone()),
            release,
            verified: false,
        };
        put(plan, named("manifests", &platform.digest), planned);
    }
    if platforms == 0 {
        return Err(no_bundle(format!("it holds no platform of {}:{}", image.repository, image.tag)));
    }
    Ok(())
}

/// A second copy of a kept blob, for a second name: a key is held by one row.
async fn copied(store: &Store, blobs: &Blobs, held: &Held, made: &mut Vec<String>) -> Result<String, StartRefusal> {
    let key = begun(store, made).await?;
    let body = blobs.get(&held.key, None).await.map_err(stored)?;
    let mut body = body.ok_or_else(|| StartRefusal::other("what was kept of the bundle is gone from the blob store"))?;
    let mut writer = blobs.begin(&key, Some(held.bytes)).await.map_err(stored)?;
    while let Some(frame) = poll_fn(|cx| Pin::new(&mut body).poll_frame(cx)).await {
        let frame = frame.map_err(|error| StartRefusal::other(format!("the blob store failed: {error}")))?;
        if let Ok(chunk) = frame.into_data() {
            writer.write(chunk).await.map_err(stored)?;
        }
    }
    if writer.finish().await.map_err(stored)? != held.bytes {
        return Err(StartRefusal::other("the blob store gave back other bytes than it was given"));
    }
    Ok(key)
}

/// Records the plan in one transaction, with the envelope of each telo release, which deployments then know, and
/// that of this control plane's own release, which enrollments write their command from. A name that holds its
/// bytes already keeps them; every key of the bundle no row names is the collector's at once.
async fn record(
    store: &Store,
    blobs: &Blobs,
    read: &Read,
    plan: BTreeMap<String, Planned>,
    known: &[(&str, &str)],
    own: Option<&str>,
    made: &mut Vec<String>,
) -> Result<(), StartRefusal> {
    let names: Vec<&String> = plan.iter().filter(|(_, planned)| planned.blob.is_some()).map(|(name, _)| name).collect();
    let held: HashSet<String> = in_read!(store, tx => {
        let mut held = HashSet::new();
        for name in &names {
            let row: Option<EntryRow> = select_one(&tx, "WHERE name = ?", values![*name]).await?;
            if row.is_some_and(|row| !row.blob_key.is_empty()) {
                held.insert((*name).clone());
            }
        }
        Ok(held)
    })?;
    let mut taken = HashSet::new();
    let mut rows = Vec::new();
    for (name, planned) in plan {
        let (blob_key, bytes) = match &planned.blob {
            None => (String::new(), 0),
            Some(_) if held.contains(&name) => continue,
            Some(digest) => {
                let kept = &read.blobs[digest];
                let key = if taken.insert(digest.clone()) { kept.key.clone() } else { copied(store, blobs, kept, made).await? };
                (key, i64::try_from(kept.bytes).unwrap_or(i64::MAX))
            }
        };
        rows.push(EntryRow {
            name,
            digest: planned.digest,
            media_type: planned.media_type,
            etag: None,
            blob_key,
            bytes,
            release: planned.release,
            verified: planned.verified,
            stored_at: 0,
            last_used_at: 0,
        });
    }
    let kept = &*made;
    let recorded: Result<(), Failure> = in_write!(store, tx => {
        let mut used = HashSet::new();
        for row in &rows {
            let row = EntryRow { stored_at: tx.now, last_used_at: tx.now, ..row.clone() };
            if !row.blob_key.is_empty() {
                let before: Option<EntryRow> = select_one(&tx, "WHERE name = ?", values![&row.name]).await?;
                if before.is_some_and(|before| !before.blob_key.is_empty()) {
                    continue;
                }
                used.insert(row.blob_key.clone());
                tx.run("DELETE FROM blob_garbage WHERE blob_key = ?", values![&row.blob_key]).await?;
            }
            replace(&tx, &row).await?;
        }
        for key in kept.iter().filter(|key| !used.contains(*key)) {
            discard_blob(&tx, key).await?;
        }
        for (version, envelope) in known {
            keep_envelope_in(&tx, version, envelope).await?;
        }
        if let Some(envelope) = own {
            keep_own_release_in(&tx, envelope).await?;
        }
        Ok(())
    });
    recorded?;
    // Each key is now a row's, or the collector's.
    made.clear();
    Ok(())
}
