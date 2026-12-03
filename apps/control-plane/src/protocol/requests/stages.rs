//! Stages: their order, their default and their protection. No Node twin.

use std::collections::BTreeSet;

use serde_json::json;
use telorun_deploy_protocol::shapes::{CreateStage, SetDefaultStage, SetStageOrder, StageList, UpdateStage};

use super::projects::placement_page;
use crate::error::Failure;
use crate::model::placements::{chosen_target, implied_target, unusable};
use crate::model::projects::{bump_project, project_by_id, project_view, set_default, stages_of};
use crate::model::publication::publish_of;
use crate::model::rows::ProjectRow;
use crate::model::slugs::slug_of;
use crate::model::stages::{append_stage, remove_stage, slug_taken, stage_view, stage_views, NewStage};
use crate::protocol::handlers::{Answer, Call};
use crate::protocol::refusal::Refusal;
use crate::store::Tx;
use crate::values;

async fn answer(tx: &Tx<'_>, id: &str) -> Result<Option<Answer>, Failure> {
    let Some(stage) = stage_view(tx, id).await? else { return Ok(None) };
    Ok(Some(Answer::of(&stage)?.version(stage.version)))
}

async fn existing(tx: &Tx<'_>, id: &str) -> Result<Answer, Failure> {
    answer(tx, id).await?.ok_or_else(|| Failure::internal("a stage is gone while it is answered"))
}

async fn listed(tx: &Tx<'_>, project: &ProjectRow) -> Result<Answer, Failure> {
    let stages = stages_of(tx, &project.id).await?;
    Answer::of(&StageList { items: stage_views(tx, project, &stages).await? })
}

pub async fn list(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    listed(tx, call.scope.project()?).await
}

pub async fn create(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let project = call.scope.project()?;
    let body: CreateStage = call.body()?;
    let target = match &body.placement {
        Some(placement) => Some(chosen_target(tx, placement, Some(&project.id)).await?),
        None => implied_target(tx, Some(&project.id)).await?,
    };
    let target = target.ok_or_else(|| unusable("There is no placement yet: enroll a target first."))?;
    let stage = NewStage {
        slug: body.slug.unwrap_or_else(|| slug_of(&body.name, "stage")),
        name: &body.name,
        target: &target,
        protected: body.protected.unwrap_or(false),
    };
    let row = append_stage(tx, &call.host.keys, project, stage).await?;
    bump_project(tx, &project.id).await?;
    let metadata = json!({ "name": row.name, "slug": row.slug, "protected": row.protected, "targetId": row.target_id });
    call.audited(tx, "stage.created", ("stage", &row.id), metadata).await?;
    Ok(existing(tx, &row.id).await?.created(row.id))
}

pub async fn again(tx: &Tx<'_>, _: &Call<'_>, id: &str) -> Result<Option<Answer>, Failure> {
    answer(tx, id).await
}

pub async fn get(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    existing(tx, &call.scope.stage()?.id).await
}

pub async fn update(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let (project, stage) = (call.scope.project()?, call.scope.stage()?);
    call.expect_version(stage.version)?;
    let body: UpdateStage = call.body()?;
    let mut next = stage.clone();
    if let Some(placement) = &body.placement {
        next.target_id = chosen_target(tx, placement, Some(&project.id)).await?.id;
    }
    next.name = body.name.unwrap_or(next.name);
    next.slug = body.slug.unwrap_or(next.slug);
    next.protected = body.protected.unwrap_or(next.protected);
    if next.slug != stage.slug && stages_of(tx, &project.id).await?.iter().any(|other| other.slug == next.slug) {
        return Err(slug_taken(&next.slug).into());
    }
    let before = (&stage.name, &stage.slug, stage.protected, &stage.target_id);
    if (&next.name, &next.slug, next.protected, &next.target_id) != before {
        tx.run(
            "UPDATE stages SET name = ?, slug = ?, protected = ?, target_id = ?, version = version + 1, \
             updated_at = ? WHERE id = ?",
            values![&next.name, &next.slug, next.protected, &next.target_id, tx.now, &stage.id],
        )
        .await?;
        if next.protected && project.default_stage_id.as_ref() == Some(&stage.id) {
            set_default(tx, &project.id, None).await?;
            bump_project(tx, &project.id).await?;
        }
        let metadata =
            json!({ "name": next.name, "slug": next.slug, "protected": next.protected, "targetId": next.target_id });
        call.audited(tx, "stage.updated", ("stage", &stage.id), metadata).await?;
        publish_of(tx, &call.host.keys, "stage_id", &stage.id).await?;
    }
    existing(tx, &stage.id).await
}

pub async fn delete(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let stage = call.scope.stage()?;
    remove_stage(tx, call.scope.project()?, stage).await?;
    let metadata = json!({ "name": stage.name, "slug": stage.slug });
    call.audited(tx, "stage.deleted", ("stage", &stage.id), metadata).await?;
    Ok(Answer::none())
}

pub async fn reorder(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let project = call.scope.project()?;
    call.expect_version(project.version)?;
    let SetStageOrder { stage_ids } = call.body()?;
    let stages = stages_of(tx, &project.id).await?;
    let known: BTreeSet<&String> = stages.iter().map(|stage| &stage.id).collect();
    let named: BTreeSet<&String> = stage_ids.iter().collect();
    if stage_ids.len() != stages.len() || known != named {
        return Err(Refusal::unprocessable("/body/stageIds", "is not exactly the project's stages").into());
    }
    if stages.iter().map(|stage| &stage.id).ne(&stage_ids) {
        for (at, id) in stage_ids.iter().enumerate() {
            tx.run("UPDATE stages SET ordinal = ? WHERE id = ?", values![at as i64 + 1, id]).await?;
        }
        bump_project(tx, &project.id).await?;
        let metadata = json!({ "stageIds": stage_ids });
        call.audited(tx, "project.stages_reordered", ("project", &project.id), metadata).await?;
    }
    listed(tx, &project_by_id(tx, &project.id).await?).await
}

pub async fn set_default_stage(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let project = call.scope.project()?;
    call.expect_version(project.version)?;
    let SetDefaultStage { stage_id } = call.body()?;
    let stages = stages_of(tx, &project.id).await?;
    let refused = |message: &str| Refusal::unprocessable("/body/stageId", message);
    let stage = stages.iter().find(|stage| stage.id == stage_id);
    let stage = stage.ok_or_else(|| refused("is no stage of the project"))?;
    if stage.protected {
        return Err(refused("is a protected stage, which is never the default").into());
    }
    if project.default_stage_id.as_ref() != Some(&stage.id) {
        set_default(tx, &project.id, Some(&stage.id)).await?;
        bump_project(tx, &project.id).await?;
        let metadata = json!({ "stageId": stage.id });
        call.audited(tx, "project.default_stage_set", ("project", &project.id), metadata).await?;
    }
    let row = project_by_id(tx, &project.id).await?;
    Ok(Answer::of(&project_view(&row, call.caller.role))?.version(row.version))
}

pub async fn placements(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let project = call.scope.project()?;
    placement_page(tx, call, Some(&project.id)).await
}
