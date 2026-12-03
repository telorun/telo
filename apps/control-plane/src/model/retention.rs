//! What is kept of versions nobody runs any more. No Node twin.

use std::collections::BTreeSet;

use super::archives::discard_blob;
use super::rows::{ArchiveRow, ClosureRow};
use crate::bounds::{ARCHIVE_KEPT, KEPT_VERSIONS, KEPT_VERSIONS_BYTES};
use crate::error::Failure;
use crate::store::records::{select, select_one};
use crate::store::Tx;
use crate::values;

/// The archives and closures an environment's deployments name.
pub struct Contents {
    archives: BTreeSet<String>,
    closures: BTreeSet<String>,
}

pub async fn contents_of(tx: &Tx<'_>, environment: &str) -> Result<Contents, Failure> {
    let sql = "SELECT DISTINCT archive_digest, closure_key FROM deployments WHERE environment_id = ?";
    let mut contents = Contents { archives: BTreeSet::new(), closures: BTreeSet::new() };
    for mut row in tx.all(sql, values![environment]).await? {
        contents.archives.extend(row.take::<Option<String>>("archive_digest")?);
        contents.closures.extend(row.take::<Option<String>>("closure_key")?);
    }
    Ok(contents)
}

/// Destroys content no deployment names any more, of an environment that is gone.
pub async fn drop_contents(tx: &Tx<'_>, project: &str, contents: Contents) -> Result<(), Failure> {
    for digest in &contents.archives {
        let named = "SELECT 1 AS found FROM deployments WHERE project_id = ? AND archive_digest = ? LIMIT 1";
        if !tx.exists(named, values![project, digest]).await? {
            let rest = "WHERE project_id = ? AND digest = ?";
            if let Some(row) = select_one::<ArchiveRow>(tx, rest, values![project, digest]).await? {
                tx.run(&format!("DELETE FROM archives {rest}"), values![project, digest]).await?;
                discard_blob(tx, &row.blob_key).await?;
            }
        }
    }
    for key in &contents.closures {
        let named = "SELECT 1 AS found FROM deployments WHERE closure_key = ? LIMIT 1";
        if !tx.exists(named, values![key]).await? {
            drop_closure(tx, key).await?;
        }
    }
    Ok(())
}

async fn drop_closure(tx: &Tx<'_>, key: &str) -> Result<(), Failure> {
    if let Some(row) = select_one::<ClosureRow>(tx, "WHERE closure_key = ?", values![key]).await? {
        tx.run("DELETE FROM closures WHERE closure_key = ?", values![key]).await?;
        discard_blob(tx, &row.blob_key).await?;
    }
    Ok(())
}

/// Closures nothing kept names that were stored long enough ago; answers how many went.
pub async fn collect_closures(tx: &Tx<'_>, at_most: i64) -> Result<usize, Failure> {
    let unnamed = "WHERE stored_at < ? AND NOT EXISTS (SELECT 1 FROM deployments WHERE \
                   deployments.closure_key = closures.closure_key AND deployments.version_kept = 1) LIMIT ?";
    let collected: Vec<ClosureRow> = select(tx, unnamed, values![tx.now - ARCHIVE_KEPT, at_most]).await?;
    for row in &collected {
        drop_closure(tx, &row.closure_key).await?;
    }
    Ok(collected.len())
}

/// Decides which versions of an environment are kept: what serves, what an unfinished deployment needs and
/// the healthy one before the current, whatever they hold; and of the others the newest healthy ones.
/// Answers those, newest first, for the storage they may hold together to be judged.
pub async fn keep_versions(tx: &Tx<'_>, environment: &str) -> Result<Vec<Optional>, Failure> {
    let sql = "SELECT d.id AS id, d.status AS status, d.finished_at AS finished_at, d.version_kept AS kept, \
               d.created_at AS created_at, CASE WHEN e.current_deployment_id = d.id THEN 1 ELSE 0 END AS current, \
               d.archive_digest AS digest, d.closure_key AS closure, d.project_id AS project \
               FROM deployments d JOIN environments e ON e.id = d.environment_id \
               WHERE d.environment_id = ? ORDER BY d.sequence DESC";
    let mut before_current = false;
    let mut previous = false;
    let mut optional = Vec::new();
    let mut healthy = 0;
    for mut row in tx.all(sql, values![environment]).await? {
        let id: String = row.take("id")?;
        let is_healthy = row.take::<String>("status")? == "healthy";
        let finished = row.take::<Option<i64>>("finished_at")?.is_some();
        let current: bool = row.take("current")?;
        let kept_now: bool = row.take("kept")?;
        let mut kept = !finished || current;
        if is_healthy && before_current && !previous {
            previous = true;
            kept = true;
        }
        before_current |= current;
        if is_healthy {
            healthy += 1;
            if !kept && healthy <= KEPT_VERSIONS {
                let archive = row.take::<Option<String>>("digest")?;
                let of = Optional {
                    deployment: id.clone(),
                    created_at: row.take("created_at")?,
                    archive: match archive {
                        Some(digest) => Some((row.take("project")?, digest)),
                        None => None,
                    },
                    closure: row.take("closure")?,
                };
                optional.push(of);
                kept = true;
            }
        }
        if kept != kept_now {
            tx.run("UPDATE deployments SET version_kept = ? WHERE id = ?", values![kept, &id]).await?;
        }
    }
    Ok(optional)
}

/// A version kept only while there is room for it.
#[derive(Debug, Clone)]
pub struct Optional {
    pub deployment: String,
    created_at: i64,
    archive: Option<(String, String)>,
    closure: Option<String>,
}

/// Lets go of the oldest of what is optional until what the rest holds is within the budget.
pub async fn within_budget(tx: &Tx<'_>, mut optional: Vec<Optional>) -> Result<(), Failure> {
    // Newest first, by when each was deployed.
    optional.sort_by_key(|version| std::cmp::Reverse(version.created_at));
    let mut counted = BTreeSet::new();
    let mut held = 0_i64;
    for version in optional {
        let mut size = 0;
        if let Some((project, digest)) = &version.archive {
            if counted.insert(format!("{project} {digest}")) {
                let sql = "SELECT bytes FROM archives WHERE project_id = ? AND digest = ?";
                size += match tx.get(sql, values![project, digest]).await? {
                    Some(mut row) => row.take::<i64>("bytes")?,
                    None => 0,
                };
            }
        }
        if let Some(key) = &version.closure {
            if counted.insert(key.clone()) {
                size += match tx.get("SELECT bytes FROM closures WHERE closure_key = ?", values![key]).await? {
                    Some(mut row) => row.take::<i64>("bytes")?,
                    None => 0,
                };
            }
        }
        held = held.saturating_add(size);
        if held > KEPT_VERSIONS_BYTES {
            let sql = "UPDATE deployments SET version_kept = 0 WHERE id = ?";
            tx.run(sql, values![&version.deployment]).await?;
        }
    }
    Ok(())
}
