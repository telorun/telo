//! `/volume-copies/{copy}/chunks/{n}`: a copy's chunks stored as its sender sends them, one after the other, and
//! read by its receiver in their order. Nothing here reads what a chunk holds. No Node twin.

use std::sync::Arc;
use std::time::Instant;

use aws_lc_rs::digest::{Context, SHA256};
use telo_deploy_agent_protocol::bounds::{VOLUME_COPY_CHUNK_BYTES, VOLUME_COPY_HOLD, VOLUME_COPY_WINDOW};
use telo_deploy_agent_protocol::{content_digest, parse_content_digest, VOLUME_COPY_MEDIA_TYPE};
use telorun_deploy_protocol::ProblemCode;
use telorun_http_transport::http::header::{CONTENT_LENGTH, CONTENT_TYPE};
use telorun_http_transport::http::HeaderName;
use telorun_http_transport::TransportFailure;

use super::AgentRow;
use crate::bounds::{ARCHIVE_KEPT, BUSY_RETRY_SECONDS};
use crate::error::Failure;
use crate::host::Host;
use crate::model::archives::{blob_failure, discard_blob};
use crate::model::copies::{acknowledge, copy_by_id, copy_topic, ChunkRow, CopyRow};
use crate::protocol::message::{body_failure, held, Incoming, Outgoing};
use crate::protocol::refusal::Refusal;
use crate::random::{hex, random_hex};
use crate::store::records::{insert, select, select_one};
use crate::store::Tx;
use crate::{in_read, in_write, values};

fn not_found() -> Refusal {
    Refusal::new(ProblemCode::NotFound).detail("There is no such copy for this agent.")
}

/// How a chunk whose body could not be read whole is refused.
fn chunk_cut_off(failure: TransportFailure) -> Refusal {
    match failure {
        TransportFailure::BodyTooLarge { .. } => Refusal::new(ProblemCode::ArchiveTooLarge)
            .detail(format!("A chunk of a volume's copy is at most {VOLUME_COPY_CHUNK_BYTES} bytes.")),
        failure => body_failure(failure, VOLUME_COPY_CHUNK_BYTES),
    }
}

fn mismatch(current: i64) -> Refusal {
    Refusal::new(ProblemCode::VersionMismatch)
        .detail("That is not the chunk of this copy that comes next.")
        .with("currentVersion", current)
}

/// A chunk's number as its path names it.
fn number_of(text: &str) -> Result<i64, Refusal> {
    let number = text.parse::<i64>().ok().filter(|number| *number >= 1 && text.len() <= 16 && !text.starts_with('0'));
    number.ok_or_else(|| Refusal::malformed("/path/n", "is no chunk number"))
}

/// The copy, where `agent` is its sender or receiver and it goes on.
async fn copy_for(tx: &Tx<'_>, copy: &str, agent: &AgentRow, sends: bool) -> Result<CopyRow, Failure> {
    let row = copy_by_id(tx, copy).await?.filter(|row| row.ended_at.is_none());
    let ours = |row: &CopyRow| {
        let side = if sends { &row.sender_target_id } else { &row.receiver_target_id };
        *side == agent.target_id
    };
    Ok(row.filter(ours).ok_or_else(not_found)?)
}

/// What a sent chunk is answered, before anything is read of it: `None` where it is to be stored.
async fn judged(tx: &Tx<'_>, copy: &CopyRow, number: i64, digest: &str) -> Result<Option<u16>, Failure> {
    if number == copy.highest_chunk && copy.highest_digest.as_deref() == Some(digest) {
        return Ok(Some(200));
    }
    if number != copy.highest_chunk + 1 {
        return Err(mismatch(copy.highest_chunk).into());
    }
    let sql = "SELECT CAST(count(*) AS bigint) AS stored FROM volume_copy_chunks WHERE copy_id = ?";
    let stored: i64 = match tx.get(sql, values![&copy.id]).await? {
        Some(mut row) => row.take("stored")?,
        None => 0,
    };
    if stored >= VOLUME_COPY_WINDOW as i64 {
        let refusal = Refusal::new(ProblemCode::Overloaded)
            .detail("The copy's receiver has not taken the chunks before it yet.")
            .retry(BUSY_RETRY_SECONDS);
        return Err(refusal.into());
    }
    Ok(None)
}

/// `PUT`: the next chunk of a copy, from its sender.
pub async fn put(
    host: &Arc<Host>,
    incoming: Incoming,
    agent: AgentRow,
    copy: &str,
    n: &str,
) -> Result<Outgoing, Failure> {
    let number = number_of(n)?;
    let given = parse_content_digest(incoming.header("content-digest"))
        .ok_or_else(|| Refusal::malformed("/header/content-digest", "names no SHA-256 as sha-256=:<base64>:"))?;
    let digest = format!("sha256:{}", hex(&given));
    let media_type = incoming.header("content-type").and_then(|value| value.split(';').next()).map(str::trim);
    if !media_type.is_some_and(|given| given.eq_ignore_ascii_case(VOLUME_COPY_MEDIA_TYPE)) {
        let message = format!("is not {VOLUME_COPY_MEDIA_TYPE}");
        return Err(Refusal::malformed("/header/content-type", &message).into());
    }
    let answered = in_read!(&host.store, tx => {
        let row = copy_for(&tx, copy, &agent, true).await?;
        judged(&tx, &row, number, &digest).await
    })?;
    if let Some(status) = answered {
        return Ok(Outgoing::empty(status));
    }
    let _upload = Arc::clone(&host.limits.uploads).try_acquire_owned().map_err(|_| Refusal::busy())?;
    let mut source = incoming.body.limited(VOLUME_COPY_CHUNK_BYTES);
    let blob_key = format!("volume-copies/{copy}/{}", random_hex()?);
    in_write!(&host.store, tx => {
        let garbage = values![&blob_key, tx.now + ARCHIVE_KEPT];
        tx.run("INSERT INTO blob_garbage (blob_key, delete_after) VALUES (?, ?)", garbage).await
    })?;
    let mut writer = host.blobs.begin(&blob_key, source.size()).await.map_err(blob_failure)?;
    let mut hasher = Context::new(&SHA256);
    let mut held_back: Option<bytes::Bytes> = None;
    while let Some(piece) = source.chunk().await.map_err(|error| chunk_cut_off(error.failure))? {
        hasher.update(&piece);
        if let Some(before) = held_back.replace(piece) {
            writer.write(before).await.map_err(blob_failure)?;
        }
    }
    if hasher.finish().as_ref() != given {
        drop(writer);
        let refusal = Refusal::new(ProblemCode::ArchiveDigestMismatch).detail("The chunk is not what its digest says.");
        return Err(refusal.into());
    }
    if let Some(last) = held_back {
        writer.write(last).await.map_err(blob_failure)?;
    }
    let bytes = writer.finish().await.map_err(blob_failure)?;
    host.faults.reached("copy.chunk_kept")?;
    let status = in_write!(&host.store, tx => {
        // Refused now, the upload stays garbage the collector knows.
        let row = copy_for(&tx, copy, &agent, true).await?;
        if let Some(status) = judged(&tx, &row, number, &digest).await? {
            discard_blob(&tx, &blob_key).await?;
            return Ok(status);
        }
        let chunk = ChunkRow {
            copy_id: copy.to_owned(),
            number,
            digest: digest.clone(),
            blob_key: blob_key.clone(),
            bytes: i64::try_from(bytes).unwrap_or(i64::MAX),
            stored_at: tx.now,
        };
        insert(&tx, &chunk, "").await?;
        tx.run("DELETE FROM blob_garbage WHERE blob_key = ?", values![&blob_key]).await?;
        let sql = "UPDATE volume_copies SET highest_chunk = ?, highest_digest = ? WHERE id = ?";
        tx.run(sql, values![number, &digest, copy]).await?;
        tx.wake(copy_topic(copy));
        Ok(201)
    })?;
    Ok(Outgoing::empty(status))
}

/// What a receiver asking for chunk `n` is answered now: the chunk, or how it stands.
enum Found {
    Chunk(ChunkRow),
    /// Not stored, and never will be: the number to ask for instead.
    Skipped(i64),
    NotYet,
}

/// `GET`: chunk `n` of a copy, for its receiver, who has every chunk below it.
pub async fn get(
    host: &Arc<Host>,
    incoming: Incoming,
    agent: AgentRow,
    copy: &str,
    n: &str,
) -> Result<Outgoing, Failure> {
    let number = number_of(n)?;
    drop(incoming);
    let until = Instant::now() + VOLUME_COPY_HOLD;
    let topic = copy_topic(copy);
    loop {
        let mut waiter = host.store.wake().listen();
        let found = in_write!(&host.store, tx => {
            let row = copy_for(&tx, copy, &agent, false).await?;
            acknowledge(&tx, copy, number).await?;
            let stored: Option<ChunkRow> =
                select_one(&tx, "WHERE copy_id = ? AND number = ?", values![copy, number]).await?;
            if let Some(chunk) = stored {
                return Ok(Found::Chunk(chunk));
            }
            if number > row.highest_chunk {
                return Ok(Found::NotYet);
            }
            let above: Vec<ChunkRow> =
                select(&tx, "WHERE copy_id = ? AND number > ? ORDER BY number LIMIT 1", values![copy, number]).await?;
            Ok(Found::Skipped(above.first().map_or(row.highest_chunk + 1, |chunk| chunk.number)))
        })?;
        match found {
            Found::Chunk(chunk) => return sent(host, &chunk).await,
            Found::Skipped(next) => {
                let refusal = Refusal::new(ProblemCode::VersionMismatch)
                    .detail("That chunk is not stored, and the one named is the next that is.")
                    .with("currentVersion", next);
                return Err(refusal.into());
            }
            Found::NotYet => {}
        }
        let left = until.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return Ok(Outgoing::empty(204));
        }
        tokio::select! {
            () = waiter.wait(&topic, left) => {}
            () = host.stopped() => return Ok(Outgoing::empty(204)),
        }
    }
}

async fn sent(host: &Host, chunk: &ChunkRow) -> Result<Outgoing, Failure> {
    let download = Arc::clone(&host.limits.downloads).try_acquire_owned().map_err(|_| Refusal::busy())?;
    let body = host.blobs.get(&chunk.blob_key, None).await.map_err(blob_failure)?;
    let body = body.ok_or_else(|| Failure::internal(format!("the blob {} is gone", chunk.blob_key)))?;
    let hex_digest = chunk.digest.strip_prefix("sha256:").unwrap_or_default();
    let mut digest = [0u8; 32];
    for (at, byte) in digest.iter_mut().enumerate() {
        *byte = u8::from_str_radix(hex_digest.get(2 * at..2 * at + 2).unwrap_or("00"), 16).unwrap_or(0);
    }
    Ok(Outgoing::empty(200)
        .header(CONTENT_TYPE, VOLUME_COPY_MEDIA_TYPE)
        .header(CONTENT_LENGTH, chunk.bytes.to_string())
        .header(HeaderName::from_static("content-digest"), content_digest(&digest))
        .body(held(body, download)))
}
