//! Archives: asked for, uploaded and read. No Node twin.

use std::sync::Arc;

use telorun_deploy_protocol::{violations, ProblemCode, ARCHIVE_MEDIA_TYPE};
use telorun_http_transport::http::header::{ACCEPT_RANGES, CONTENT_LENGTH, CONTENT_RANGE, CONTENT_TYPE};
use telorun_http_transport::http::HeaderMap;
use telorun_http_transport::IncomingBody;

use crate::blobs::ByteRange;
use crate::error::Failure;
use crate::in_read;
use crate::model::archives::{archive_of, blob_failure, store_archive, Stored};
use crate::protocol::handlers::{Answer, Call};
use crate::protocol::message::{header, held, Outgoing};
use crate::protocol::range::range_of;
use crate::protocol::refusal::Refusal;
use crate::store::Tx;

pub async fn head(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let archive = archive_of(tx, &call.scope.project()?.id, call.parameter("digest")?).await?;
    archive.ok_or_else(|| Refusal::new(ProblemCode::NotFound))?;
    Ok(Answer::none())
}

pub async fn put(call: &Call<'_>, source: IncomingBody, _: &HeaderMap) -> Result<Outgoing, Failure> {
    let (host, digest) = (call.host, call.parameter("digest")?);
    if violations("Digest", &digest.into()).is_none_or(|found| !found.is_empty()) {
        return Err(Refusal::malformed("/path/digest", "is not sha256: and 64 lowercase hex digits").into());
    }
    let _upload = Arc::clone(&host.limits.uploads).try_acquire_owned().map_err(|_| Refusal::busy())?;
    let project = &call.scope.project()?.id;
    let by = (&call.caller.principal, call.origin);
    Ok(Outgoing::empty(match store_archive(&host.store, &host.blobs, (project, digest), source, by).await? {
        Stored::Held => 200,
        Stored::New => 201,
    }))
}

pub async fn get(call: &Call<'_>, _: IncomingBody, headers: &HeaderMap) -> Result<Outgoing, Failure> {
    let (host, digest) = (call.host, call.parameter("digest")?);
    let project = &call.scope.project()?.id;
    let archive = in_read!(&host.store, tx => archive_of(&tx, project, digest).await)?;
    let archive = archive.ok_or_else(|| Refusal::new(ProblemCode::NotFound))?;
    let download = Arc::clone(&host.limits.downloads).try_acquire_owned().map_err(|_| Refusal::busy())?;
    let size = u64::try_from(archive.bytes).unwrap_or(0);
    let range = header(headers, "range").and_then(|header| range_of(header, size));
    let body = host.blobs.get(&archive.blob_key, range).await.map_err(blob_failure)?;
    let body = body.ok_or_else(|| Failure::internal(format!("the bytes of the archive {digest} are gone")))?;
    let length = range.map_or(size, ByteRange::length);
    let answer = Outgoing::empty(if range.is_some() { 206 } else { 200 })
        .header(CONTENT_TYPE, ARCHIVE_MEDIA_TYPE)
        .header(ACCEPT_RANGES, "bytes")
        .header(CONTENT_LENGTH, length.to_string())
        // Counted until the last byte is sent.
        .body(held(body, download));
    Ok(match range {
        Some(ByteRange { start, end }) => answer.header(CONTENT_RANGE, format!("bytes {start}-{end}/{size}")),
        None => answer,
    })
}
