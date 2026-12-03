//! `/v2`: the read half of the registry API, for any registry named by `ns`. No Node twin.

use std::sync::Arc;

use base64::alphabet;
use base64::engine::general_purpose::{GeneralPurpose, GeneralPurposeConfig};
use base64::engine::DecodePaddingMode;
use base64::Engine;
use serde_json::{json, Value};
use telo_deploy_agent_protocol::parse_agent_authorization;
use telorun_deploy_protocol::{ProblemCode, TokenKind};
use telorun_http_transport::http::header::{
    HeaderName, ACCEPT_RANGES, CONTENT_LENGTH, CONTENT_RANGE, CONTENT_TYPE, ETAG,
};
use telorun_http_transport::http::Method;
use telorun_http_transport::{Body, Deadlines};
use telorun_oci_client::{AsyncOciClient, OciEndpoint};

use super::cache::{body, held, relayed, replace, taken, Described, EntryRow, Upstream};
use super::{Mirror, MirrorFailure, CONNECT};
use crate::agents::authenticated;
use crate::blobs::ByteRange;
use crate::bounds::{MANIFEST_BYTES, MIRROR_BLOB_BYTES, MIRROR_FETCH, MIRROR_IDLE, TAGS_BYTES};
use crate::error::Failure;
use crate::host::Host;
use crate::identity::tokens::{caller_of, hash_of_ours};
use crate::protocol::dispatch::unauthorized;
use crate::protocol::message::{header, held as held_until_sent, Incoming, Outgoing};
use crate::protocol::range::range_of;
use crate::protocol::refusal::Refusal;
use crate::store::records::select;
use crate::store::Tx;
use crate::{in_read, in_write, values};

pub const REGISTRY_PATH: &str = "/v2";
/// Where Telo's releases are published, and all a deploy token reads.
pub const TELO_REGISTRY: &str = "ghcr.io";
pub const TELO_RELEASES: &str = "telorun/releases/telo";

const DIGEST: HeaderName = HeaderName::from_static("docker-content-digest");

/// Who reads, and so what.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Reader {
    Agent,
    /// A machine on its way to being a target's agent: what a release is made of.
    Enrolling,
    /// A deploy credential: telo releases.
    Deployer,
}

/// Padded or not: another's client may leave it out.
const BASIC: GeneralPurpose = GeneralPurpose::new(
    &alphabet::STANDARD,
    GeneralPurposeConfig::new().with_decode_padding_mode(DecodePaddingMode::Indifferent),
);

/// The token a credential that is no agent's carries: as `Bearer`, or as the password of `Basic` under any
/// user name that is not empty, `token` being the one documented.
fn token_of(authorization: Option<&str>) -> Option<String> {
    let (scheme, value) = authorization?.split_once(' ')?;
    if scheme.eq_ignore_ascii_case("bearer") {
        return Some(value.trim().to_owned());
    }
    if !scheme.eq_ignore_ascii_case("basic") {
        return None;
    }
    let text = String::from_utf8(BASIC.decode(value.trim()).ok()?).ok()?;
    let (user, token) = text.split_once(':')?;
    (!user.is_empty()).then(|| token.to_owned())
}

/// A credential of this control plane, whatever it is for. A user name that is an agent's id is judged
/// as that agent, anything else by the token it carries.
pub async fn reader(host: &Host, authorization: Option<&str>) -> Result<Reader, Failure> {
    if parse_agent_authorization(authorization).is_some() {
        let agent = authenticated(host, authorization).await?;
        return agent.map(|_| Reader::Agent).ok_or_else(|| unauthorized().into());
    }
    let token = token_of(authorization).ok_or_else(unauthorized)?;
    let bearer = token.as_str();
    if let Some(hash) = hash_of_ours(bearer, TokenKind::Deploy, &host.address) {
        let found = in_read!(&host.store, tx => caller_of(&tx, &hash).await)?;
        return found.map(|_| Reader::Deployer).ok_or_else(|| unauthorized().into());
    }
    let hash = hash_of_ours(bearer, TokenKind::Enrollment, &host.address).ok_or_else(unauthorized)?;
    // Used or not: its machine is still being set up.
    let living = in_read!(&host.store, tx => {
        let sql = "SELECT 1 AS found FROM enrollments WHERE secret_hash = ? AND expires_at > ?";
        tx.exists(sql, values![&hash, tx.now]).await
    })?;
    if living {
        Ok(Reader::Enrolling)
    } else {
        Err(unauthorized().into())
    }
}

/// Whether a repository holds parts of a Telo release: Telo's own, and the images it pins unmodified.
pub fn is_release_content(registry: &str, repository: &str) -> bool {
    match registry {
        TELO_REGISTRY => repository.starts_with("telorun/"),
        "docker.io" => {
            repository.starts_with("telorun/") || repository == "library/caddy" || repository == "goacme/lego"
        }
        _ => false,
    }
}

fn may_read(reader: Reader, registry: &str, repository: &str) -> bool {
    match reader {
        Reader::Agent => true,
        Reader::Enrolling => is_release_content(registry, repository),
        Reader::Deployer => registry == TELO_REGISTRY && repository == TELO_RELEASES,
    }
}

fn not_found() -> Refusal {
    Refusal::new(ProblemCode::NotFound)
}

/// A registry's content, as a path and `ns` name it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Named<'a> {
    pub registry: &'a str,
    pub repository: &'a str,
}

impl Named<'_> {
    fn entry(&self, what: &str, reference: &str) -> String {
        format!("{}/{}/{what}/{reference}", self.registry, self.repository)
    }

    fn release(&self) -> bool {
        is_release_content(self.registry, self.repository)
    }
}

pub(crate) fn is_registry(text: &str) -> bool {
    let (host, port) = text.split_once(':').map_or((text, None), |(host, port)| (host, Some(port)));
    let label = |label: &str| {
        !label.is_empty()
            && label.bytes().all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
    };
    text.len() <= 255
        && host.split('.').all(label)
        && port.is_none_or(|port| !port.starts_with('0') && port.parse::<u16>().is_ok())
}

pub(crate) fn is_repository(text: &str) -> bool {
    let component = |part: &str| {
        let plain = |byte: &u8| byte.is_ascii_lowercase() || byte.is_ascii_digit();
        let bytes = part.as_bytes();
        bytes.first().is_some_and(plain)
            && bytes.last().is_some_and(plain)
            && bytes.iter().all(|byte| plain(byte) || b"._-".contains(byte))
    };
    text.len() <= 255 && text.split('/').all(component)
}

pub(crate) fn is_digest(text: &str) -> bool {
    text.strip_prefix("sha256:")
        .is_some_and(|hex| hex.len() == 64 && hex.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f')))
}

pub(crate) fn is_tag(text: &str) -> bool {
    (1..=128).contains(&text.len())
        && !text.starts_with(['.', '-'])
        && text.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"._-".contains(&byte))
}

#[derive(Debug, PartialEq, Eq)]
enum Asked<'a> {
    Manifest(&'a str),
    Blob(&'a str),
    Tags,
}

/// The repository and what of it a path below `/v2/` names.
fn asked(path: &str) -> Option<(&str, Asked<'_>)> {
    if let Some(repository) = path.strip_suffix("/tags/list") {
        return is_repository(repository).then_some((repository, Asked::Tags));
    }
    let (rest, reference) = path.rsplit_once('/')?;
    let (repository, what) = rest.rsplit_once('/')?;
    let asked = match what {
        "manifests" if is_digest(reference) || is_tag(reference) => Asked::Manifest(reference),
        "blobs" if is_digest(reference) => Asked::Blob(reference),
        _ => return None,
    };
    is_repository(repository).then_some((repository, asked))
}

/// Answers a request below `/v2`, `path` beginning there.
pub async fn serve(host: &Arc<Host>, incoming: Incoming, path: &str) -> Result<Outgoing, Failure> {
    // A body nobody sends: what is kept of the request is its head.
    let (head, query) = (incoming.head.clone(), incoming.query());
    drop(incoming);
    let reader = reader(host, header(&head.headers, "authorization")).await?;
    let range = header(&head.headers, "range");
    let (asks, head) = (head.method.clone(), head.method == Method::HEAD);
    if !head && asks != Method::GET {
        return Err(not_found().into());
    }
    let path = path.strip_prefix(REGISTRY_PATH).unwrap_or_default();
    if matches!(path, "" | "/") {
        return Outgoing::json(200, &json!({}));
    }
    let (repository, asked) = path.strip_prefix('/').and_then(asked).ok_or_else(not_found)?;
    let registry = query.iter().find(|(name, _)| name == "ns").map(|(_, value)| value.as_str());
    let registry = registry.filter(|registry| is_registry(registry)).ok_or_else(not_found)?;
    let named = Named { registry, repository };
    if !may_read(reader, registry, repository) {
        return Err(not_found().into());
    }
    match asked {
        Asked::Tags => {
            let tags = tags(host, &named).await?;
            Outgoing::json(200, &json!({ "name": repository, "tags": tags }))
        }
        Asked::Manifest(reference) => {
            let manifest = manifest(host, &named, reference).await?;
            let answer = Outgoing::empty(200)
                .header(CONTENT_TYPE, manifest.media_type)
                .header(DIGEST, manifest.digest.clone())
                .header(ETAG, format!("\"{}\"", manifest.digest))
                .header(CONTENT_LENGTH, manifest.bytes.len().to_string());
            Ok(if head { answer } else { answer.body(manifest.bytes) })
        }
        Asked::Blob(digest) => blob(host, &named, digest, head, range).await,
    }
}

pub struct Manifest {
    pub digest: String,
    pub media_type: String,
    pub bytes: Vec<u8>,
}

impl Manifest {
    /// Of each layer: its media type and digest.
    pub fn layers(&self) -> Vec<(String, String)> {
        let read =
            |layer: &Value| Some((layer["mediaType"].as_str()?.to_owned(), layer["digest"].as_str()?.to_owned()));
        let document: Value = serde_json::from_slice(&self.bytes).unwrap_or_default();
        document["layers"].as_array().into_iter().flatten().filter_map(read).collect()
    }
}

fn client(mirror: &Mirror, named: &Named<'_>, overall: bool) -> AsyncOciClient {
    let deadlines = Deadlines { connect: CONNECT, idle: MIRROR_IDLE, overall: overall.then_some(MIRROR_FETCH) };
    let client = AsyncOciClient::new(mirror.registries.clone(), named.registry, named.repository);
    let client = client.with_deadlines(deadlines);
    if let Some(origin) = mirror.stand_in(named.registry) {
        return client.with_endpoint(OciEndpoint { origin: origin.to_owned(), prefix: None, namespace: None });
    }
    if named.registry == "docker.io" {
        let origin = "https://registry-1.docker.io".to_owned();
        return client.with_endpoint(OciEndpoint { origin, prefix: None, namespace: None });
    }
    client
}

/// A manifest by its digest or a tag: from here where a digest is held, from its registry otherwise. A tag is
/// asked of its registry first, and what it named last answers only where the registry cannot be asked; the
/// version tag of a release verified here answers without asking, since a release is never published again
/// under its version and every reader holds it to its signature.
pub async fn manifest(host: &Host, named: &Named<'_>, reference: &str) -> Result<Manifest, MirrorFailure> {
    let name = named.entry("manifests", reference);
    let found = held(host, &name).await?;
    if is_digest(reference) {
        if let Some(manifest) = manifest_held(host, found.as_ref()).await? {
            return Ok(manifest);
        }
        return manifest_fetched(host, named, reference).await;
    }
    if found.as_ref().is_some_and(|entry| entry.verified) {
        if let Some(manifest) = pointed(host, named, found.as_ref()).await? {
            return Ok(manifest);
        }
    }
    let fetched = match host.mirror.was_unreachable(named.registry) && found.is_some() {
        true => Err(MirrorFailure::Unreachable(format!("{} could not be reached a moment ago", named.registry))),
        false => manifest_fetched(host, named, reference).await,
    };
    match fetched {
        Ok(manifest) => {
            let moved = found.is_none_or(|entry| entry.digest.as_ref() != Some(&manifest.digest));
            if moved {
                point(host, named, &name, &manifest.digest).await?;
            }
            Ok(manifest)
        }
        Err(MirrorFailure::Unreachable(why)) => {
            pointed(host, named, found.as_ref()).await?.ok_or(MirrorFailure::Unreachable(why))
        }
        Err(failure) => Err(failure),
    }
}

/// The manifest a tag points at here, where it is held.
async fn pointed(host: &Host, named: &Named<'_>, tag: Option<&EntryRow>) -> Result<Option<Manifest>, MirrorFailure> {
    let Some(digest) = tag.and_then(|tag| tag.digest.as_deref()) else { return Ok(None) };
    manifest_held(host, held(host, &named.entry("manifests", digest)).await?.as_ref()).await
}

/// Has a tag's name point at the digest it names.
async fn point(host: &Host, named: &Named<'_>, name: &str, digest: &str) -> Result<(), Failure> {
    in_write!(&host.store, tx => {
        let row = EntryRow {
            name: name.to_owned(),
            digest: Some(digest.to_owned()),
            media_type: None,
            etag: None,
            blob_key: String::new(),
            bytes: 0,
            release: named.release(),
            verified: false,
            stored_at: tx.now,
            last_used_at: tx.now,
        };
        replace(&tx, &row).await
    })
}

/// Notes, in the transaction that keeps a release as verified, that its version's tag points at the artifact it
/// was verified from; a tag that points elsewhere by then is left as it is.
pub async fn verified_tag(tx: &Tx<'_>, named: &Named<'_>, version: &str, digest: &str) -> Result<(), Failure> {
    let sql = "UPDATE mirror_entries SET verified = 1 WHERE name = ? AND digest = ?";
    tx.run(sql, values![named.entry("manifests", version), digest]).await?;
    Ok(())
}

/// The version tags of a repository whose releases were verified here, while what each points at is held.
async fn verified_tags(host: &Host, named: &Named<'_>) -> Result<Vec<String>, Failure> {
    let prefix = named.entry("manifests", "");
    let rows: Vec<EntryRow> = in_read!(&host.store, tx => {
        select(&tx, "WHERE name LIKE ? AND verified = 1", values![format!("{prefix}%")]).await
    })?;
    let mut tags = Vec::new();
    for row in rows {
        let Some(tag) = row.name.strip_prefix(&prefix).filter(|tag| is_tag(tag)) else { continue };
        let Some(digest) = row.digest.as_deref() else { continue };
        let pointed = in_read!(&host.store, tx => {
            let sql = "SELECT 1 AS found FROM mirror_entries WHERE name = ? AND blob_key <> ''";
            tx.exists(sql, values![named.entry("manifests", digest)]).await
        })?;
        if pointed {
            tags.push(tag.to_owned());
        }
    }
    Ok(tags)
}

async fn manifest_held(host: &Host, entry: Option<&EntryRow>) -> Result<Option<Manifest>, MirrorFailure> {
    let Some(entry) = entry.filter(|entry| !entry.blob_key.is_empty()) else { return Ok(None) };
    let Some(body) = body(host, entry, None).await? else { return Ok(None) };
    let bytes = super::cache::whole(body, MANIFEST_BYTES).await?;
    Ok(Some(Manifest {
        digest: entry.digest.clone().unwrap_or_default(),
        media_type: entry.media_type.clone().unwrap_or_else(|| "application/octet-stream".to_owned()),
        bytes,
    }))
}

async fn manifest_fetched(host: &Host, named: &Named<'_>, reference: &str) -> Result<Manifest, MirrorFailure> {
    let mirror = &host.mirror;
    let _turn = mirror.turn().await?;
    let fetched = client(mirror, named, true).pull_raw_manifest(reference).await;
    let fetched = fetched.map_err(|error| mirror.failed(named.registry, &error))?;
    mirror.note(named.registry, true);
    let media_type = fetched.media_type.unwrap_or_else(|| "application/vnd.oci.image.manifest.v1+json".to_owned());
    let described = Described {
        name: named.entry("manifests", &fetched.digest),
        digest: Some(fetched.digest.clone()),
        media_type: Some(media_type.clone()),
        etag: None,
        release: named.release(),
    };
    let bytes = taken(host, Upstream::Whole(Some(fetched.bytes.into())), described, MANIFEST_BYTES).await?;
    Ok(Manifest { digest: fetched.digest, media_type, bytes })
}

/// A repository's tags as its registry lists them, or as it listed them last where it cannot be asked, with every
/// version tag of a release verified here.
async fn tags(host: &Host, named: &Named<'_>) -> Result<Vec<String>, MirrorFailure> {
    let listed = listed_tags(host, named).await;
    let verified = verified_tags(host, named).await?;
    let mut tags = match listed {
        Ok(tags) => tags,
        Err(MirrorFailure::Missing(_) | MirrorFailure::Unreachable(_)) if !verified.is_empty() => Vec::new(),
        Err(failure) => return Err(failure),
    };
    for tag in verified {
        if !tags.contains(&tag) {
            tags.push(tag);
        }
    }
    Ok(tags)
}

async fn listed_tags(host: &Host, named: &Named<'_>) -> Result<Vec<String>, MirrorFailure> {
    let name = format!("{}/{}/tags", named.registry, named.repository);
    let mirror = &host.mirror;
    let fetched = {
        let _turn = mirror.turn().await?;
        client(mirror, named, true).find_tags().await
    };
    match fetched {
        Ok(Some(tags)) => {
            let text = serde_json::to_vec(&tags).map_err(Failure::from)?;
            let described = Described { name, release: named.release(), ..Described::default() };
            taken(host, Upstream::Whole(Some(text.into())), described, TAGS_BYTES).await?;
            Ok(tags)
        }
        Ok(None) => Err(MirrorFailure::Missing(format!("{} has no {}", named.registry, named.repository))),
        Err(error) => match mirror.failed(named.registry, &error) {
            MirrorFailure::Unreachable(why) => {
                let Some(entry) = held(host, &name).await? else { return Err(MirrorFailure::Unreachable(why)) };
                let body = body(host, &entry, None).await?.ok_or(MirrorFailure::Unreachable(why))?;
                let text = super::cache::whole(body, TAGS_BYTES).await?;
                Ok(serde_json::from_slice(&text).map_err(Failure::from)?)
            }
            failure => Err(failure),
        },
    }
}

/// A small blob, whole.
pub async fn small_blob(host: &Host, named: &Named<'_>, digest: &str, most: usize) -> Result<Vec<u8>, MirrorFailure> {
    if !is_digest(digest) {
        return Err(MirrorFailure::Missing("it names no digest".to_owned()));
    }
    let name = named.entry("blobs", digest);
    if let Some(entry) = held(host, &name).await? {
        if let Some(body) = body(host, &entry, None).await? {
            return super::cache::whole(body, most).await;
        }
    }
    let mirror = &host.mirror;
    let _turn = mirror.turn().await?;
    let blob = client(mirror, named, true).open_blob(digest).await;
    let blob = blob.map_err(|error| mirror.failed(named.registry, &error))?;
    mirror.note(named.registry, true);
    let described =
        Described { name, digest: Some(digest.to_owned()), release: named.release(), ..Described::default() };
    taken(host, Upstream::Blob(Box::new(blob)), described, most).await
}

/// Whether a blob is held, or its registry says it has it, before anything of it is sent.
pub async fn has_blob(host: &Host, named: &Named<'_>, digest: &str) -> Result<(), MirrorFailure> {
    if held(host, &named.entry("blobs", digest)).await?.is_some() {
        return Ok(());
    }
    let mirror = &host.mirror;
    let _turn = mirror.turn().await?;
    let found = client(mirror, named, true).head_blob(digest).await;
    let found = found.map_err(|error| mirror.failed(named.registry, &error))?;
    mirror.note(named.registry, true);
    found.map(|_| ()).ok_or_else(|| MirrorFailure::Missing(format!("{} has no {digest}", named.registry)))
}

/// A blob whole, as a body: from here where it is held, from its registry otherwise, kept as it is relayed.
pub async fn blob_body(host: &Arc<Host>, named: &Named<'_>, digest: &str) -> Result<Body, MirrorFailure> {
    let name = named.entry("blobs", digest);
    if let Some(entry) = held(host, &name).await? {
        if let Some(body) = body(host, &entry, None).await? {
            return Ok(body);
        }
    }
    let mirror = &host.mirror;
    let turn = mirror.turn().await?;
    let fetched = client(mirror, named, false).open_blob(digest).await;
    let fetched = fetched.map_err(|error| mirror.failed(named.registry, &error))?;
    mirror.note(named.registry, true);
    let size = fetched.size();
    let described =
        Described { name, digest: Some(digest.to_owned()), release: named.release(), ..Described::default() };
    relayed(Arc::clone(host), Upstream::Blob(Box::new(fetched)), described, size, MIRROR_BLOB_BYTES, turn).await
}

async fn blob(
    host: &Arc<Host>,
    named: &Named<'_>,
    digest: &str,
    head: bool,
    range: Option<&str>,
) -> Result<Outgoing, Failure> {
    let name = named.entry("blobs", digest);
    let answer = |status, size: Option<u64>| {
        let answer = Outgoing::empty(status)
            .header(CONTENT_TYPE, "application/octet-stream")
            .header(ACCEPT_RANGES, "bytes")
            .header(DIGEST, digest.to_owned());
        match size {
            Some(size) => answer.header(CONTENT_LENGTH, size.to_string()),
            None => answer,
        }
    };
    if let Some(entry) = held(host, &name).await? {
        let size = u64::try_from(entry.bytes).unwrap_or(0);
        if head {
            return Ok(answer(200, Some(size)));
        }
        let download = Arc::clone(&host.limits.downloads).try_acquire_owned().map_err(|_| Refusal::busy())?;
        let range = range.and_then(|header| range_of(header, size));
        if let Some(body) = body(host, &entry, range).await? {
            let length = range.map_or(size, ByteRange::length);
            let sent = answer(if range.is_some() { 206 } else { 200 }, Some(length));
            let sent = sent.body(held_until_sent(body, download));
            return Ok(match range {
                Some(ByteRange { start, end }) => sent.header(CONTENT_RANGE, format!("bytes {start}-{end}/{size}")),
                None => sent,
            });
        }
    }
    let mirror = &host.mirror;
    if head {
        let _turn = mirror.turn().await?;
        let found = client(mirror, named, true).head_blob(digest).await;
        let found = found.map_err(|error| mirror.failed(named.registry, &error))?.ok_or_else(not_found)?;
        return Ok(answer(200, found.size));
    }
    let turn = mirror.turn().await?;
    let fetched = client(mirror, named, false).open_blob(digest).await;
    let fetched = fetched.map_err(|error| mirror.failed(named.registry, &error))?;
    mirror.note(named.registry, true);
    let size = fetched.size();
    let described =
        Described { name, digest: Some(digest.to_owned()), release: named.release(), ..Described::default() };
    let upstream = Upstream::Blob(Box::new(fetched));
    let body = relayed(Arc::clone(host), upstream, described, size, MIRROR_BLOB_BYTES, turn).await?;
    Ok(answer(200, size).body(body))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_path_names_a_repository_and_what_of_it() {
        let digest = format!("sha256:{}", "a".repeat(64));
        assert_eq!(asked("acme/shop/manifests/1.0.0"), Some(("acme/shop", Asked::Manifest("1.0.0"))));
        assert_eq!(asked(&format!("a/blobs/{digest}")), Some(("a", Asked::Blob(&digest))));
        assert_eq!(asked("a/b/c/tags/list"), Some(("a/b/c", Asked::Tags)));
        for path in [
            "a/blobs/latest",
            "/manifests/x",
            "A/manifests/x",
            "a/../b/manifests/x",
            "a/manifests/..",
            "a/uploads/x",
            "a",
        ] {
            assert_eq!(asked(path), None, "{path}");
        }
        for registry in ["ghcr.io", "registry.example.com:5000", "localhost:1"] {
            assert!(is_registry(registry), "{registry}");
        }
        for registry in ["", "a/b", "a@b", "host:0", "host:x", "HOST", "a..b", "[::1]"] {
            assert!(!is_registry(registry), "{registry}");
        }
    }

    #[test]
    fn who_reads_what() {
        assert!(may_read(Reader::Agent, "registry.example.com", "acme/private"));
        assert!(may_read(Reader::Deployer, TELO_REGISTRY, TELO_RELEASES));
        assert!(!may_read(Reader::Deployer, TELO_REGISTRY, "telorun/console"));
        assert!(may_read(Reader::Enrolling, "docker.io", "library/caddy"));
        assert!(!may_read(Reader::Enrolling, "docker.io", "library/nginx"));
        assert!(!may_read(Reader::Enrolling, "docker.io.evil.com", "telorun/node"));
    }
}
