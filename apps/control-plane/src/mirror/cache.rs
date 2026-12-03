//! What the mirrors hold: rows by name, bytes in the blob store, evicted by when they were last used. No
//! Node twin.

use std::future::poll_fn;
use std::pin::Pin;

use bytes::Bytes;
use http_body::Body as _;
use telorun_http_transport::{Body, IncomingBody};
use telorun_oci_client::AsyncOciBlob;

use super::MirrorFailure;
use crate::blobs::{BlobWriter, ByteRange};
use crate::bounds::{ARCHIVE_KEPT, MIRROR_ENTRY_NAME_BYTES, MIRROR_RELEASE_UNUSED, MIRROR_USE_PRECISION};
use crate::error::Failure;
use crate::host::Host;
use crate::model::archives::discard_blob;
use crate::random::random_hex;
use crate::store::leases::{guard, Lease};
use crate::store::records::{insert, select, select_one};
use crate::store::{Store, Tx};
use crate::{in_read, in_write, record, values};

record! {
    pub struct EntryRow of "mirror_entries" {
        name: String,
        digest: Option<String>,
        media_type: Option<String>,
        etag: Option<String>,
        /// Empty for a name that only points at a digest.
        blob_key: String,
        bytes: i64,
        release: bool,
        /// A release's version tag, pointing at the artifact its release was verified from.
        verified: bool,
        stored_at: i64,
        last_used_at: i64,
    }
}

/// What is held under a name, and that it was used.
pub async fn held(host: &Host, name: &str) -> Result<Option<EntryRow>, Failure> {
    let found: Option<EntryRow> = in_read!(&host.store, tx => {
        select_one(&tx, "WHERE name = ?", values![name]).await
    })?;
    if let Some(entry) = &found {
        if host.store.now() - entry.last_used_at > MIRROR_USE_PRECISION {
            in_write!(&host.store, tx => {
                tx.run("UPDATE mirror_entries SET last_used_at = ? WHERE name = ?", values![tx.now, name]).await
            })?;
        }
    }
    Ok(found)
}

/// The bytes of an entry, or of a range of them; `None` where they are gone, and so is the entry.
pub async fn body(host: &Host, entry: &EntryRow, range: Option<ByteRange>) -> Result<Option<Body>, MirrorFailure> {
    let body = host.blobs.get(&entry.blob_key, range).await?;
    if body.is_none() {
        tracing::warn!(name = entry.name, "what the mirror held is gone from the blob store");
        in_write!(&host.store, tx => {
            let named = values![&entry.name, &entry.blob_key];
            tx.run("DELETE FROM mirror_entries WHERE name = ? AND blob_key = ?", named).await
        })
        .map_err(MirrorFailure::Failure)?;
    }
    Ok(body)
}

/// A body of at most `most` bytes, whole.
pub async fn whole(mut body: Body, most: usize) -> Result<Vec<u8>, MirrorFailure> {
    let mut bytes = Vec::new();
    while let Some(frame) = poll_fn(|cx| Pin::new(&mut body).poll_frame(cx)).await {
        let frame = frame.map_err(|error| MirrorFailure::Unreachable(error.to_string()))?;
        if let Ok(chunk) = frame.into_data() {
            if bytes.len() + chunk.len() > most {
                return Err(MirrorFailure::Unreachable(format!("it is larger than {most} bytes")));
            }
            bytes.extend_from_slice(&chunk);
        }
    }
    Ok(bytes)
}

/// What is known of something before its bytes are.
#[derive(Debug, Clone, Default)]
pub struct Described {
    pub name: String,
    pub digest: Option<String>,
    pub media_type: Option<String>,
    pub etag: Option<String>,
    pub release: bool,
}

/// Where bytes come from.
pub enum Upstream {
    Blob(Box<AsyncOciBlob>),
    Body(IncomingBody),
    Whole(Option<Bytes>),
}

impl Upstream {
    /// The next bytes; `None` once they are whole, and what they were asked by where that is a digest.
    async fn chunk(&mut self) -> Result<Option<Bytes>, String> {
        match self {
            Self::Blob(blob) => blob.chunk().await.map_err(|error| error.message),
            Self::Body(body) => body.chunk().await.map_err(|error| error.message),
            Self::Whole(bytes) => Ok(bytes.take()),
        }
    }
}

/// Bytes on their way into the blob store, where there is room for them.
struct Keeping {
    key: String,
    writer: Option<BlobWriter>,
}

impl Keeping {
    /// Garbage until it is recorded: one that is cut off leaves nothing the collector does not know.
    async fn begin(host: &Host, size: Option<u64>) -> Result<Self, MirrorFailure> {
        let key = format!("mirror/{}", random_hex()?);
        in_write!(&host.store, tx => {
            let garbage = values![&key, tx.now + ARCHIVE_KEPT];
            tx.run("INSERT INTO blob_garbage (blob_key, delete_after) VALUES (?, ?)", garbage).await
        })?;
        let writer = host.blobs.begin(&key, size).await?;
        Ok(Self { key, writer: Some(writer) })
    }

    async fn write(&mut self, chunk: &Bytes) {
        if let Some(writer) = &mut self.writer {
            if let Err(error) = writer.write(chunk.clone()).await {
                tracing::warn!(reason = %error, "what the mirror fetched could not be kept");
                self.writer = None;
            }
        }
    }

    async fn finish(self, host: &Host, described: Described) -> Result<Option<EntryRow>, MirrorFailure> {
        let Some(writer) = self.writer else { return Ok(None) };
        let bytes = writer.finish().await?;
        let entry = in_write!(&host.store, tx => {
            let row = EntryRow {
                name: described.name.clone(),
                digest: described.digest.clone(),
                media_type: described.media_type.clone(),
                etag: described.etag.clone(),
                blob_key: self.key.clone(),
                bytes: i64::try_from(bytes).unwrap_or(i64::MAX),
                release: described.release,
                verified: false,
                stored_at: tx.now,
                last_used_at: tx.now,
            };
            replace(&tx, &row).await?;
            tx.run("DELETE FROM blob_garbage WHERE blob_key = ?", values![&self.key]).await?;
            Ok(row)
        })?;
        Ok(Some(entry))
    }
}

/// Makes a name hold `row`, leaving what it held to the collector.
pub async fn replace(tx: &Tx<'_>, row: &EntryRow) -> Result<(), Failure> {
    let before: Option<EntryRow> = select_one(tx, "WHERE name = ?", values![&row.name]).await?;
    if let Some(before) = before {
        tx.run("DELETE FROM mirror_entries WHERE name = ?", values![&row.name]).await?;
        if !before.blob_key.is_empty() && before.blob_key != row.blob_key {
            discard_blob(tx, &before.blob_key).await?;
        }
    }
    insert(tx, row, "").await?;
    Ok(())
}

/// Reads something whole, keeping it. At most `most` bytes.
pub async fn taken(
    host: &Host,
    mut upstream: Upstream,
    described: Described,
    most: usize,
) -> Result<Vec<u8>, MirrorFailure> {
    let mut bytes = Vec::new();
    while let Some(chunk) = upstream.chunk().await.map_err(MirrorFailure::Unreachable)? {
        if bytes.len() + chunk.len() > most {
            return Err(MirrorFailure::Unreachable(format!("{} is larger than {most} bytes", described.name)));
        }
        bytes.extend_from_slice(&chunk);
    }
    if described.name.len() <= MIRROR_ENTRY_NAME_BYTES {
        let mut keeping = Keeping::begin(host, Some(bytes.len() as u64)).await?;
        keeping.write(&Bytes::copy_from_slice(&bytes)).await;
        keeping.finish(host, described).await?;
    }
    Ok(bytes)
}

/// Relays something while it is kept. It is kept whole even where whoever asked for it is gone meanwhile.
/// Its last bytes are handed on only once the whole was verified.
pub async fn relayed(
    host: std::sync::Arc<Host>,
    mut upstream: Upstream,
    described: Described,
    size: Option<u64>,
    most: u64,
    held: impl Send + 'static,
) -> Result<Body, MirrorFailure> {
    let mut keeping = Keeping::begin(&host, size).await?;
    let (mut sender, body) = Body::channel(size);
    tokio::spawn(async move {
        let _held = held;
        let mut read = 0_u64;
        let mut reading = true;
        let mut last: Option<Bytes> = None;
        let ended = loop {
            match upstream.chunk().await {
                Ok(Some(chunk)) => {
                    read += chunk.len() as u64;
                    if read > most {
                        break Err(format!("it is larger than {most} bytes"));
                    }
                    keeping.write(&chunk).await;
                    if let Some(before) = last.replace(chunk) {
                        reading = reading && sender.send(before).await;
                    }
                    if !reading && keeping.writer.is_none() {
                        return;
                    }
                }
                Ok(None) => break Ok(()),
                Err(why) => break Err(why),
            }
        };
        if let Err(why) = ended {
            tracing::warn!(name = described.name, reason = why, "a fetch was cut off");
            return sender.fail(why).await;
        }
        if let Some(last) = last {
            reading = reading && sender.send(last).await;
        }
        let name = described.name.clone();
        if let Err(failure) = keeping.finish(&host, described).await {
            tracing::warn!(name, reason = failure.detail(), "what the mirror fetched could not be kept");
        }
        if reading {
            sender.finish().await;
        }
    });
    Ok(body)
}

/// Evicts the least recently used until what is held is at most `most` bytes: telo releases last, and only
/// those nothing asked for in a long time.
pub async fn evict(store: &Store, lease: &Lease, most: i64) -> Result<(), Failure> {
    loop {
        let evicted: bool = in_write!(store, tx => {
            guard(&tx, lease).await?;
            let sql = "SELECT CAST(coalesce(sum(bytes), 0) AS bigint) AS held FROM mirror_entries";
            let held: i64 = match tx.get(sql, values![]).await? {
                Some(mut row) => row.take("held")?,
                None => 0,
            };
            if held <= most {
                return Ok(false);
            }
            let rest = "WHERE blob_key <> '' AND (release = 0 OR last_used_at < ?) ORDER BY release, last_used_at LIMIT 32";
            let oldest: Vec<EntryRow> = select(&tx, rest, values![tx.now - MIRROR_RELEASE_UNUSED]).await?;
            let mut left = held - most;
            for row in &oldest {
                if left <= 0 {
                    break;
                }
                tx.run("DELETE FROM mirror_entries WHERE name = ?", values![&row.name]).await?;
                discard_blob(&tx, &row.blob_key).await?;
                left -= row.bytes;
            }
            Ok(!oldest.is_empty())
        })?;
        if !evicted {
            return Ok(());
        }
    }
}
