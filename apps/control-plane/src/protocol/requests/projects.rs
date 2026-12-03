//! Projects, and the placements a new one may name. No Node twin.

use serde_json::json;
use telorun_deploy_protocol::shapes::{CreateProject, PlacementOptionPage, ProjectPage, UpdateProject};
use telorun_deploy_protocol::{IdKind, ProblemCode};

use crate::error::Failure;
use crate::model::environments::blocking_removal;
use crate::model::placements::{chosen_target, default_target_id, implied_target, option_of, usable_targets};
use crate::model::projects::{bump_project, destroy_project, list_projects, project_by_id, project_view};
use crate::model::publication::publish_of;
use crate::model::rows::ProjectRow;
use crate::model::slugs::slug_of;
use crate::model::stages::{append_stage, NewStage};
use crate::protocol::handlers::{Answer, Call};
use crate::protocol::refusal::Refusal;
use crate::random::new_id;
use crate::store::records::{by_id, insert};
use crate::store::Tx;
use crate::values;

/// A page of the placements a project's stage may name, or a new project's first.
pub async fn placement_page(tx: &Tx<'_>, call: &Call<'_>, project: Option<&str>) -> Result<Answer, Failure> {
    let mut usable = usable_targets(tx, project).await?;
    if let Some(after) = call.page.after_text() {
        usable.retain(|target| target.id.as_str() > after);
    }
    let next_cursor = call.page.cut(&mut usable, |target| vec![target.id.as_str().into()]);
    let default = default_target_id(tx).await?;
    let items = usable.iter().map(|target| option_of(target, default.as_deref())).collect::<Result<_, _>>()?;
    Answer::of(&PlacementOptionPage { items, next_cursor })
}

async fn slug_free(tx: &Tx<'_>, slug: &str) -> Result<(), Failure> {
    if tx.exists("SELECT 1 AS taken FROM projects WHERE slug = ?", values![slug]).await? {
        return Err(Refusal::new(ProblemCode::SlugTaken).detail(format!("There is a project {slug}.")).into());
    }
    Ok(())
}

fn answer(row: &ProjectRow, call: &Call<'_>) -> Result<Answer, Failure> {
    Ok(Answer::of(&project_view(row, call.caller.role))?.version(row.version))
}

pub async fn list(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let page = call.page;
    let mut rows = list_projects(tx, call.caller.projects.as_deref(), page.after_text(), page.asked()).await?;
    let next_cursor = page.cut(&mut rows, |row| vec![row.id.as_str().into()]);
    let items = rows.iter().map(|row| project_view(row, call.caller.role)).collect();
    Answer::of(&ProjectPage { items, next_cursor })
}

pub async fn create(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let body: CreateProject = call.body()?;
    let slug = body.slug.unwrap_or_else(|| slug_of(&body.name, "project"));
    slug_free(tx, &slug).await?;
    let target = match &body.placement {
        Some(placement) => Some(chosen_target(tx, placement, None).await?),
        None => implied_target(tx, None).await?,
    };
    let row = ProjectRow {
        id: new_id(IdKind::Project)?,
        name: body.name,
        slug,
        default_stage_id: None,
        had_stage: false,
        version: 1,
        created_at: tx.now,
        updated_at: tx.now,
    };
    insert(tx, &row, "").await?;
    if let Some(target) = &target {
        let (name, slug) = match body.stage {
            Some(stage) => (stage.name, stage.slug),
            None => ("Production".to_owned(), None),
        };
        let slug = slug.unwrap_or_else(|| slug_of(&name, "stage"));
        append_stage(tx, &call.host.keys, &row, NewStage { name: &name, slug, target, protected: false }).await?;
    }
    let metadata = json!({ "name": row.name, "slug": row.slug });
    call.audited_in(tx, "project.created", ("project", &row.id), Some(&row.id), metadata).await?;
    Ok(answer(&project_by_id(tx, &row.id).await?, call)?.created(row.id))
}

pub async fn again(tx: &Tx<'_>, call: &Call<'_>, id: &str) -> Result<Option<Answer>, Failure> {
    by_id::<ProjectRow>(tx, id).await?.map(|row| answer(&row, call)).transpose()
}

pub async fn get(_: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    answer(call.scope.project()?, call)
}

pub async fn update(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let project = call.scope.project()?;
    call.expect_version(project.version)?;
    let body: UpdateProject = call.body()?;
    let name = body.name.unwrap_or_else(|| project.name.clone());
    let slug = body.slug.unwrap_or_else(|| project.slug.clone());
    if slug != project.slug {
        slug_free(tx, &slug).await?;
    }
    if name != project.name || slug != project.slug {
        let values = values![&name, &slug, &project.id];
        tx.run("UPDATE projects SET name = ?, slug = ? WHERE id = ?", values).await?;
        bump_project(tx, &project.id).await?;
        let metadata = json!({ "name": name, "slug": slug });
        call.audited(tx, "project.updated", ("project", &project.id), metadata).await?;
        publish_of(tx, &call.host.keys, "project_id", &project.id).await?;
    }
    answer(&project_by_id(tx, &project.id).await?, call)
}

pub async fn delete(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let project = call.scope.project()?;
    let blocking = blocking_removal(tx, "project_id", &project.id).await?;
    if !blocking.is_empty() {
        let refusal =
            Refusal::new(ProblemCode::EnvironmentExists).detail("An app deployed in its stages is still there.");
        return Err(refusal.with("environmentIds", blocking).into());
    }
    destroy_project(tx, &project.id).await?;
    let metadata = json!({ "name": project.name, "slug": project.slug });
    call.audited(tx, "project.deleted", ("project", &project.id), metadata).await?;
    Ok(Answer::none())
}

pub async fn placements(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    placement_page(tx, call, None).await
}
