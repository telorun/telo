//! The application archive each source was built into, by one telo and kernel: a source is built once per
//! project and release. No Node twin.

use crate::error::Failure;
use crate::store::Tx;
use crate::values;

/// What a source is built by and into.
pub struct Build<'a> {
    pub project: &'a str,
    pub source: &'a str,
    pub telo: &'a str,
    pub kernel: &'a str,
}

/// The archive a source was built into, while the project still holds it.
pub async fn built(tx: &Tx<'_>, build: &Build<'_>) -> Result<Option<String>, Failure> {
    let sql = "SELECT b.archive_digest AS digest FROM source_builds b JOIN archives a ON \
               a.project_id = b.project_id AND a.digest = b.archive_digest \
               WHERE b.project_id = ? AND b.source_digest = ? AND b.telo = ? AND b.kernel = ?";
    let found = tx.get(sql, values![build.project, build.source, build.telo, build.kernel]).await?;
    found.map(|mut row| row.take::<String>("digest")).transpose()
}

/// Records what a source was built into; one recorded before, whose archive went since, is replaced.
pub async fn record_build(tx: &Tx<'_>, build: &Build<'_>, archive: &str) -> Result<(), Failure> {
    let sql = "INSERT INTO source_builds (project_id, source_digest, telo, kernel, archive_digest, built_at) \
               VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (project_id, source_digest, telo, kernel) DO UPDATE SET \
               archive_digest = excluded.archive_digest, built_at = excluded.built_at";
    let values = values![build.project, build.source, build.telo, build.kernel, archive, tx.now];
    tx.run(sql, values).await?;
    Ok(())
}
