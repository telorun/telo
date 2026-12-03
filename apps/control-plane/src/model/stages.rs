//! Stages. No Node twin.

use std::collections::BTreeMap;

use telorun_deploy_protocol::shapes::Stage;
use telorun_deploy_protocol::{IdKind, ProblemCode};

use super::environments::{blocking_removal, destroy_environment, environments_where, insert_environment, Size};
use super::placements::placement_of;
use super::projects::{bump_project, project_by_id, set_default, stages_of};
use super::rows::{AppRow, ProjectRow, StageRow, TargetRow};
use crate::error::Failure;
use crate::instants::instant;
use crate::protocol::refusal::Refusal;
use crate::random::new_id;
use crate::sealing::data_keys::DataKeys;
use crate::store::records::{by_id, insert, select};
use crate::store::{placeholders, texts, Tx};
use crate::values;

/// The targets of `ids`, by id.
pub async fn targets_by_id(
    tx: &Tx<'_>,
    ids: impl Iterator<Item = &String>,
) -> Result<BTreeMap<String, TargetRow>, Failure> {
    let mut ids: Vec<&String> = ids.collect();
    ids.sort();
    ids.dedup();
    if ids.is_empty() {
        return Ok(BTreeMap::new());
    }
    let rest = format!("WHERE id IN {}", placeholders(ids.len()));
    let rows: Vec<TargetRow> = select(tx, &rest, texts(ids)).await?;
    Ok(rows.into_iter().map(|row| (row.id.clone(), row)).collect())
}

pub async fn stage_views(tx: &Tx<'_>, project: &ProjectRow, rows: &[StageRow]) -> Result<Vec<Stage>, Failure> {
    let targets = targets_by_id(tx, rows.iter().map(|row| &row.target_id)).await?;
    rows.iter()
        .map(|row| {
            let target = targets.get(&row.target_id);
            let target = target.ok_or_else(|| Failure::internal("a stage's target is not there"))?;
            Ok(Stage {
                id: row.id.clone(),
                project_id: row.project_id.clone(),
                name: row.name.clone(),
                slug: row.slug.clone(),
                position: row.ordinal,
                is_default: project.default_stage_id.as_ref() == Some(&row.id),
                protected: row.protected,
                placement: placement_of(target),
                version: row.version,
                created_at: instant(row.created_at),
                updated_at: instant(row.updated_at),
            })
        })
        .collect()
}

pub async fn stage_view(tx: &Tx<'_>, id: &str) -> Result<Option<Stage>, Failure> {
    let Some(row) = by_id::<StageRow>(tx, id).await? else { return Ok(None) };
    let project = project_by_id(tx, &row.project_id).await?;
    Ok(stage_views(tx, &project, &[row]).await?.pop())
}

pub struct NewStage<'a> {
    pub name: &'a str,
    pub slug: String,
    pub target: &'a TargetRow,
    pub protected: bool,
}

/// Appends a stage, with an environment for every app. The first a project ever gets is its default.
pub async fn append_stage(
    tx: &Tx<'_>,
    keys: &DataKeys,
    project: &ProjectRow,
    stage: NewStage<'_>,
) -> Result<StageRow, Failure> {
    let siblings = stages_of(tx, &project.id).await?;
    if siblings.iter().any(|sibling| sibling.slug == stage.slug) {
        return Err(slug_taken(&stage.slug).into());
    }
    let row = StageRow {
        id: new_id(IdKind::Stage)?,
        project_id: project.id.clone(),
        name: stage.name.to_owned(),
        slug: stage.slug,
        ordinal: siblings.len() as i64 + 1,
        protected: stage.protected,
        target_id: stage.target.id.clone(),
        version: 1,
        created_at: tx.now,
        updated_at: tx.now,
    };
    insert(tx, &row, "").await?;
    if !project.had_stage {
        tx.run("UPDATE projects SET had_stage = 1 WHERE id = ?", values![&project.id]).await?;
        if !stage.protected {
            set_default(tx, &project.id, Some(&row.id)).await?;
        }
    }
    let apps: Vec<AppRow> = select(tx, "WHERE project_id = ? AND deleted_at IS NULL", values![&project.id]).await?;
    for app in apps {
        insert_environment(tx, keys, &app, &row, stage.target, Size::default()).await?;
    }
    Ok(row)
}

pub fn slug_taken(slug: &str) -> Refusal {
    Refusal::new(ProblemCode::SlugTaken).detail(format!("The project has a stage {slug}."))
}

/// Removes a stage while no environment of it that ever had a deployment is live; the others go with it, saved
/// values included, as do the deleted ones that could be restored.
pub async fn remove_stage(tx: &Tx<'_>, project: &ProjectRow, stage: &StageRow) -> Result<(), Failure> {
    let blocking = blocking_removal(tx, "stage_id", &stage.id).await?;
    if !blocking.is_empty() {
        let refusal =
            Refusal::new(ProblemCode::EnvironmentExists).detail("An app deployed in the stage is still in it.");
        return Err(refusal.with("environmentIds", blocking).into());
    }
    let environments = environments_where(tx, "WHERE stage_id = ? ORDER BY id", values![&stage.id]).await?;
    for environment in &environments {
        destroy_environment(tx, environment).await?;
    }
    if project.default_stage_id.as_ref() == Some(&stage.id) {
        set_default(tx, &project.id, None).await?;
    }
    tx.run("DELETE FROM stages WHERE id = ?", values![&stage.id]).await?;
    let after = values![&project.id, stage.ordinal];
    tx.run("UPDATE stages SET ordinal = ordinal - 1 WHERE project_id = ? AND ordinal > ?", after).await?;
    bump_project(tx, &project.id).await
}
