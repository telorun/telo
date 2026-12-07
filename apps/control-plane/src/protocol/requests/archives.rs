//! Archives, application and source ones: asked for, uploaded and read. No Node twin.

use std::sync::Arc;

use telorun_deploy_protocol::{violations, ProblemCode, ARCHIVE_MEDIA_TYPE, SOURCE_MEDIA_TYPE};
use telorun_http_transport::http::header::{ACCEPT_RANGES, CONTENT_LENGTH, CONTENT_RANGE, CONTENT_TYPE};
use telorun_http_transport::http::HeaderMap;
use telorun_http_transport::IncomingBody;

use crate::blobs::ByteRange;
use crate::error::Failure;
use crate::in_read;
use crate::model::archives::{archive_of, blob_failure, source_archive_of, store_archive, Profile, Stored};
use crate::protocol::handlers::{Answer, Call};
use crate::protocol::message::{header, held, Outgoing};
use crate::protocol::range::range_of;
use crate::protocol::refusal::Refusal;
use crate::store::Tx;

/// The blob, its length and its media type of an archive or a source archive the project holds.
async fn held_archive(tx: &Tx<'_>, project: &str, digest: &str) -> Result<Option<(String, i64, &'static str)>, Failure> {
    if let Some(archive) = archive_of(tx, project, digest).await? {
        return Ok(Some((archive.blob_key, archive.bytes, ARCHIVE_MEDIA_TYPE)));
    }
    let source = source_archive_of(tx, project, digest).await?;
    Ok(source.map(|source| (source.blob_key, source.bytes, SOURCE_MEDIA_TYPE)))
}

pub async fn head(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let archive = held_archive(tx, &call.scope.project()?.id, call.parameter("digest")?).await?;
    archive.ok_or_else(|| Refusal::new(ProblemCode::NotFound))?;
    Ok(Answer::none())
}

/// What an upload is read as: a source archive where its media type says so, else an application archive.
fn profile_of(headers: &HeaderMap) -> Profile {
    let media_type = headers.get(CONTENT_TYPE).and_then(|value| value.to_str().ok()).unwrap_or_default();
    let essence = media_type.split(';').next().unwrap_or_default().trim();
    match essence.eq_ignore_ascii_case(SOURCE_MEDIA_TYPE) {
        true => Profile::Source,
        false => Profile::Application,
    }
}

pub async fn put(call: &Call<'_>, source: IncomingBody, headers: &HeaderMap) -> Result<Outgoing, Failure> {
    let (host, digest) = (call.host, call.parameter("digest")?);
    if violations("Digest", &digest.into()).is_none_or(|found| !found.is_empty()) {
        return Err(Refusal::malformed("/path/digest", "is not sha256: and 64 lowercase hex digits").into());
    }
    let _upload = Arc::clone(&host.limits.uploads).try_acquire_owned().map_err(|_| Refusal::busy())?;
    let project = &call.scope.project()?.id;
    let by = (&call.caller.principal, call.origin);
    let profile = profile_of(headers);
    Ok(Outgoing::empty(match store_archive(&host.store, &host.blobs, (project, digest), (source, profile), by).await? {
        Stored::Held => 200,
        Stored::New => 201,
    }))
}

pub async fn get(call: &Call<'_>, _: IncomingBody, headers: &HeaderMap) -> Result<Outgoing, Failure> {
    let (host, digest) = (call.host, call.parameter("digest")?);
    let project = &call.scope.project()?.id;
    let archive = in_read!(&host.store, tx => held_archive(&tx, project, digest).await)?;
    let (blob_key, bytes, media_type) = archive.ok_or_else(|| Refusal::new(ProblemCode::NotFound))?;
    let download = Arc::clone(&host.limits.downloads).try_acquire_owned().map_err(|_| Refusal::busy())?;
    let size = u64::try_from(bytes).unwrap_or(0);
    let range = header(headers, "range").and_then(|header| range_of(header, size));
    let body = host.blobs.get(&blob_key, range).await.map_err(blob_failure)?;
    let body = body.ok_or_else(|| Failure::internal(format!("the bytes of the archive {digest} are gone")))?;
    let length = range.map_or(size, ByteRange::length);
    let answer = Outgoing::empty(if range.is_some() { 206 } else { 200 })
        .header(CONTENT_TYPE, media_type)
        .header(ACCEPT_RANGES, "bytes")
        .header(CONTENT_LENGTH, length.to_string())
        // Counted until the last byte is sent.
        .body(held(body, download));
    Ok(match range {
        Some(ByteRange { start, end }) => answer.header(CONTENT_RANGE, format!("bytes {start}-{end}/{size}")),
        None => answer,
    })
}
