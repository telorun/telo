//! Projects. No Node twin.

use telorun_deploy_protocol::shapes::{KnownRole, Project, Role};

use super::archives::discard_blob;
use super::environments::{destroy_environment, environments_where};
use super::rows::{ArchiveRow, ProjectRow, StageRow};
use crate::error::Failure;
use crate::instants::instant;
use crate::store::records::{by_id, select};
use crate::store::{placeholders, texts, Tx};
use crate::values;

pub fn project_view(row: &ProjectRow, role: Role) -> Project {
    Project {
        id: row.id.clone(),
        name: row.name.clone(),
        slug: row.slug.clone(),
        default_stage_id: row.default_stage_id.clone(),
        role: KnownRole::from(role.as_str()),
        version: row.version,
        created_at: instant(row.created_at),
        updated_at: instant(row.updated_at),
    }
}

pub async fn project_by_id(tx: &Tx<'_>, id: &str) -> Result<ProjectRow, Failure> {
    by_id(tx, id).await?.ok_or_else(|| Failure::internal(format!("there is no project {id}")))
}

/// The projects of `only`, or every one, by id.
pub async fn list_projects(
    tx: &Tx<'_>,
    only: Option<&[String]>,
    after: Option<&str>,
    limit: i64,
) -> Result<Vec<ProjectRow>, Failure> {
    if only.is_some_and(<[String]>::is_empty) {
        return Ok(Vec::new());
    }
    let mut conditions = Vec::new();
    let mut values = values![];
    if let Some(only) = only {
        conditions.push(format!("id IN {}", placeholders(only.len())));
        values.extend(texts(only));
    }
    if let Some(after) = after {
        conditions.push("id > ?".to_owned());
        values.push(after.into());
    }
    values.push(limit.into());
    let condition = if conditions.is_empty() { String::new() } else { format!("WHERE {}", conditions.join(" AND ")) };
    select(tx, &format!("{condition} ORDER BY id LIMIT ?"), values).await
}

/// A change of the project, or of its stages as a whole.
pub async fn bump_project(tx: &Tx<'_>, id: &str) -> Result<(), Failure> {
    tx.run("UPDATE projects SET version = version + 1, updated_at = ? WHERE id = ?", values![tx.now, id]).await?;
    Ok(())
}

pub async fn set_default(tx: &Tx<'_>, project: &str, stage: Option<&str>) -> Result<(), Failure> {
    tx.run("UPDATE projects SET default_stage_id = ? WHERE id = ?", values![stage, project]).await?;
    Ok(())
}

pub async fn stages_of(tx: &Tx<'_>, project: &str) -> Result<Vec<StageRow>, Failure> {
    select(tx, "WHERE project_id = ? ORDER BY ordinal", values![project]).await
}

/// Destroys a project that has nothing live, with everything of it that was kept.
pub async fn destroy_project(tx: &Tx<'_>, id: &str) -> Result<(), Failure> {
    for environment in environments_where(tx, "WHERE project_id = ?", values![id]).await? {
        destroy_environment(tx, &environment).await?;
    }
    for archive in select::<ArchiveRow>(tx, "WHERE project_id = ?", values![id]).await? {
        discard_blob(tx, &archive.blob_key).await?;
    }
    tx.run("DELETE FROM projects WHERE id = ?", values![id]).await?;
    Ok(())
}
