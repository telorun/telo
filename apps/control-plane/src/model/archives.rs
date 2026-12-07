//! Application and source archives: verified as they arrive, kept a day, and as long as a deployment names
//! them. No Node twin.

use aws_lc_rs::digest::{Context, SHA256};
use bytes::Bytes;
use serde_json::json;
use telorun_application_archive::{
    ArchiveError, ArchiveErrorCode, ArchiveEvent, ArchiveReader, Sha256Hasher, SourceUnpackOptions, UnpackOptions,
    UnpackResult, APPLICATION_BOUNDS,
};
use telorun_deploy_protocol::shapes::Principal;
use telorun_deploy_protocol::ProblemCode;
use telorun_http_transport::{IncomingBody, TransportFailure};

use super::rows::{ArchiveRow, ProjectRow, SourceArchiveRow};
use crate::blobs::{BlobError, BlobWriter, Blobs};
use crate::bounds::ARCHIVE_KEPT;
use crate::error::Failure;
use crate::identity::audit::{audit, Audited};
use crate::identity::caller::Origin;
use crate::protocol::message::body_failure;
use crate::protocol::refusal::Refusal;
use crate::random::random_hex;
use crate::store::records::{insert, select, select_one};
use crate::store::{Store, Tx};
use crate::{in_read, in_write, values};

/// SHA-256 as the program's crypto has it.
pub struct Hasher(Context);

impl Sha256Hasher for Hasher {
    fn new() -> Self {
        Self(Context::new(&SHA256))
    }

    fn update(&mut self, data: &[u8]) {
        self.0.update(data);
    }

    fn finish(self) -> [u8; 32] {
        let mut bytes = [0; 32];
        bytes.copy_from_slice(self.0.finish().as_ref());
        bytes
    }
}

pub async fn archive_of(tx: &Tx<'_>, project: &str, digest: &str) -> Result<Option<ArchiveRow>, Failure> {
    select_one(tx, "WHERE project_id = ? AND digest = ?", values![project, digest]).await
}

pub async fn source_archive_of(
    tx: &Tx<'_>,
    project: &str,
    digest: &str,
) -> Result<Option<SourceArchiveRow>, Failure> {
    select_one(tx, "WHERE project_id = ? AND digest = ?", values![project, digest]).await
}

/// Which of the two indexed layouts an archive is read as.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Profile {
    Application,
    Source,
}

/// Reads an archive to its end, handing its bytes on while they are verified: the last of them only once
/// the whole is known good, so what is written so far is never a whole refused archive.
pub async fn verified(
    digest: &str,
    mut source: IncomingBody,
    mut writer: Option<&mut BlobWriter>,
    profile: Profile,
) -> Result<UnpackResult, Failure> {
    let expected_digest = digest.to_owned();
    let mut reader = match profile {
        Profile::Application => {
            ArchiveReader::<Hasher>::new(UnpackOptions { expected_digest, links: false, bounds: None })
        }
        Profile::Source => ArchiveReader::<Hasher>::new_source(SourceUnpackOptions { expected_digest, bounds: None }),
    };
    let mut held: Option<Bytes> = None;
    while let Some(chunk) = source.chunk().await.map_err(|error| cut_off(error.failure))? {
        read_whole(&mut reader, &chunk)?;
        if let Some(writer) = writer.as_deref_mut() {
            if let Some(before) = held.replace(chunk) {
                writer.write(before).await.map_err(blob_failure)?;
            }
        }
    }
    let result = reader.finish().map_err(archive_refusal)?;
    if let (Some(writer), Some(last)) = (writer, held) {
        writer.write(last).await.map_err(blob_failure)?;
    }
    Ok(result)
}

fn read_whole(reader: &mut ArchiveReader<Hasher>, chunk: &[u8]) -> Result<(), Refusal> {
    let mut input = chunk;
    while reader.next_event(&mut input).map_err(archive_refusal)? != ArchiveEvent::NeedInput {}
    Ok(())
}

pub fn cut_off(failure: TransportFailure) -> Refusal {
    match failure {
        TransportFailure::BodyTooLarge { .. } => too_large("The archive is too large."),
        failure => body_failure(failure, APPLICATION_BOUNDS.max_compressed_bytes),
    }
}

fn too_large(detail: &str) -> Refusal {
    Refusal::new(ProblemCode::ArchiveTooLarge).detail(detail)
}

pub fn archive_refusal(error: ArchiveError) -> Refusal {
    if error.code == ArchiveErrorCode::TooLarge {
        return too_large(&error.message);
    }
    let actual = match error.code {
        ArchiveErrorCode::DigestMismatch => stated_digest(&error.message),
        _ => None,
    };
    Refusal::new(ProblemCode::ArchiveDigestMismatch).detail(error.message).with("actualDigest", actual)
}

/// The digest of the content, as the reader's message states it first.
fn stated_digest(message: &str) -> Option<String> {
    let at = message.find("sha256:")?;
    message.get(at..at + "sha256:".len() + 64).map(str::to_owned)
}

pub fn blob_failure(error: BlobError) -> Failure {
    match error {
        BlobError::Full => Refusal::new(ProblemCode::StorageFull).detail("There is no room left for it.").into(),
        BlobError::Unavailable(message) => {
            tracing::warn!(reason = %message, "the blob store is not available");
            Refusal::unavailable("What keeps the control plane's content is not available now.").into()
        }
        BlobError::Other(message) => Failure::Internal(message),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Stored {
    New,
    Held,
}

/// Whether a project holds an archive of a profile.
async fn holds(tx: &Tx<'_>, (project, digest): (&str, &str), profile: Profile) -> Result<bool, Failure> {
    Ok(match profile {
        Profile::Application => archive_of(tx, project, digest).await?.is_some(),
        Profile::Source => source_archive_of(tx, project, digest).await?.is_some(),
    })
}

/// Stores an archive under its digest. Nothing is kept of one that is refused or cut off: its blob is
/// garbage until the archive is recorded, in one transaction.
pub async fn store_archive(
    store: &Store,
    blobs: &Blobs,
    (project, digest): (&str, &str),
    (source, profile): (IncomingBody, Profile),
    (actor, origin): (&Principal, &Origin),
) -> Result<Stored, Failure> {
    let source = source.limited(APPLICATION_BOUNDS.max_compressed_bytes);
    if in_read!(store, tx => holds(&tx, (project, digest), profile).await)? {
        verified(digest, source, None, profile).await?;
        let kept = in_write!(store, tx => touched(&tx, (project, digest), profile).await)?;
        // It may have been collected meanwhile, and these bytes were not kept.
        let gone = || Refusal::unavailable("The archive was collected while it was sent again. Send it once more.");
        return if kept == 1 { Ok(Stored::Held) } else { Err(gone().into()) };
    }
    let key = blob_key_of(project, digest)?;
    keep_until_named(store, &key).await?;
    let mut writer = blobs.begin(&key, source.size()).await.map_err(blob_failure)?;
    let result = verified(digest, source, Some(&mut writer), profile).await?;
    let bytes = writer.finish().await.map_err(blob_failure)?;
    in_write!(store, tx => {
        // Gone with its archives while this one arrived.
        if select_one::<ProjectRow>(&tx, "WHERE id = ?", values![project]).await?.is_none() {
            return Err(Refusal::new(ProblemCode::NotFound).into());
        }
        if record(&tx, (project, digest), &key, bytes, &result).await? {
            let entry = Audited {
                actor,
                action: match profile {
                    Profile::Application => "archive.stored",
                    Profile::Source => "source_archive.stored",
                },
                target: Some(("archive", digest)),
                project: Some(project),
                metadata: json!({}),
            };
            audit(&tx, entry, origin).await?;
            return Ok(Stored::New);
        }
        // Another upload of the same archive was first.
        discard_blob(&tx, &key).await?;
        touched(&tx, (project, digest), profile).await?;
        Ok(Stored::Held)
    })
}

/// Where an archive's bytes are put: a key never written before.
pub fn blob_key_of(project: &str, digest: &str) -> Result<String, Failure> {
    let hash = digest.strip_prefix("sha256:").unwrap_or(digest);
    Ok(format!("archives/{project}/{hash}-{}", random_hex()?))
}

/// Makes a blob about to be written garbage until the row naming it is committed.
pub async fn keep_until_named(store: &Store, key: &str) -> Result<(), Failure> {
    in_write!(store, tx => {
        let garbage = values![key, tx.now + ARCHIVE_KEPT];
        tx.run("INSERT INTO blob_garbage (blob_key, delete_after) VALUES (?, ?)", garbage).await?;
        Ok(())
    })
}

/// Records a verified archive under its blob, which is named from then on; false where the project holds it
/// already, the blob then left as it is.
pub async fn record(
    tx: &Tx<'_>,
    (project, digest): (&str, &str),
    key: &str,
    bytes: u64,
    result: &UnpackResult,
) -> Result<bool, Failure> {
    let count = |number: u64| i64::try_from(number).unwrap_or(i64::MAX);
    let conflict = "ON CONFLICT (project_id, digest) DO NOTHING";
    let inserted = match (&result.index, &result.source) {
        (Some(index), _) => {
            let row = ArchiveRow {
                project_id: project.to_owned(),
                digest: digest.to_owned(),
                blob_key: key.to_owned(),
                bytes: count(bytes),
                unpacked_bytes: count(result.unpacked_bytes),
                entries: count(result.entries),
                application_name: index.application.name.clone(),
                application_version: index.application.version.clone(),
                entry: index.entry.clone(),
                built_by: index.built_by.clone(),
                stored_at: tx.now,
            };
            insert(tx, &row, conflict).await?
        }
        (None, Some(source)) => {
            let row = SourceArchiveRow {
                project_id: project.to_owned(),
                digest: digest.to_owned(),
                blob_key: key.to_owned(),
                bytes: count(bytes),
                unpacked_bytes: count(result.unpacked_bytes),
                entries: count(result.entries),
                entry: source.entry.clone(),
                stored_at: tx.now,
            };
            insert(tx, &row, conflict).await?
        }
        (None, None) => return Err(Failure::internal("an archive read with an index has none")),
    };
    if inserted == 1 {
        tx.run("DELETE FROM blob_garbage WHERE blob_key = ?", values![key]).await?;
    }
    Ok(inserted == 1)
}

async fn touched(tx: &Tx<'_>, (project, digest): (&str, &str), profile: Profile) -> Result<u64, Failure> {
    let table = match profile {
        Profile::Application => "archives",
        Profile::Source => "source_archives",
    };
    let values = values![tx.now, project, digest];
    tx.run(&format!("UPDATE {table} SET stored_at = ? WHERE project_id = ? AND digest = ?"), values).await
}

/// Drops some of the archives and source archives nothing names that were stored long enough ago, and the
/// builds whose archive went; answers how many.
pub async fn collect_archives(tx: &Tx<'_>, at_most: i64) -> Result<usize, Failure> {
    let unnamed = "WHERE stored_at < ? AND NOT EXISTS (SELECT 1 FROM deployments WHERE \
                   deployments.project_id = source_archives.project_id AND \
                   deployments.source_digest = source_archives.digest AND deployments.version_kept = 1) LIMIT ?";
    let sources: Vec<SourceArchiveRow> = select(tx, unnamed, values![tx.now - ARCHIVE_KEPT, at_most]).await?;
    for row in &sources {
        let named = values![&row.project_id, &row.digest];
        tx.run("DELETE FROM source_archives WHERE project_id = ? AND digest = ?", named).await?;
        discard_blob(tx, &row.blob_key).await?;
    }
    let gone = "DELETE FROM source_builds WHERE NOT EXISTS (SELECT 1 FROM archives WHERE \
                archives.project_id = source_builds.project_id AND archives.digest = source_builds.archive_digest)";
    tx.run(gone, values![]).await?;
    Ok(sources.len() + collect_application_archives(tx, at_most).await?)
}

async fn collect_application_archives(tx: &Tx<'_>, at_most: i64) -> Result<usize, Failure> {
    let unnamed = "WHERE stored_at < ? AND NOT EXISTS (SELECT 1 FROM deployments WHERE \
                   deployments.project_id = archives.project_id AND deployments.archive_digest = archives.digest \
                   AND deployments.version_kept = 1) LIMIT ?";
    let collected: Vec<ArchiveRow> = select(tx, unnamed, values![tx.now - ARCHIVE_KEPT, at_most]).await?;
    for row in &collected {
        let named = values![&row.project_id, &row.digest];
        tx.run("DELETE FROM archives WHERE project_id = ? AND digest = ?", named).await?;
        discard_blob(tx, &row.blob_key).await?;
    }
    Ok(collected.len())
}

/// Leaves a blob nothing names any more to the collector.
pub async fn discard_blob(tx: &Tx<'_>, key: &str) -> Result<(), Failure> {
    let sql = "INSERT INTO blob_garbage (blob_key, delete_after) VALUES (?, ?) \
               ON CONFLICT (blob_key) DO UPDATE SET delete_after = excluded.delete_after";
    tx.run(sql, values![key, tx.now]).await?;
    Ok(())
}
