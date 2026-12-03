//! Apps, and one read of everything a project runs. No Node twin.

use std::collections::BTreeMap;

use serde_json::json;
use telorun_deploy_protocol::shapes::{
    AppDeploymentState, AppDeploymentStateEnvironment, AppPage, CreateApp, DeploymentStatePage, DeploymentSummary,
    UpdateApp,
};
use telorun_deploy_protocol::ProblemCode;

use crate::error::Failure;
use crate::model::apps::{
    app_view, check_source_path, create_app, delete_app, destroy_app, restore_app, source_of, update_app, AppChanges,
    NewApp,
};
use crate::model::deployments::deployment_summary;
use crate::model::environments::{environment_views, environments_where};
use crate::model::projects::stages_of;
use crate::model::publication::publish_of;
use crate::model::rows::{AppRow, DeploymentRow};
use crate::model::slugs::slug_of;
use crate::protocol::handlers::{Answer, Call};
use crate::protocol::refusal::Refusal;
use crate::store::records::{by_id, select};
use crate::store::{placeholders, texts, Tx};
use crate::values;

fn answer(row: &AppRow) -> Result<Answer, Failure> {
    Ok(Answer::of(&app_view(row))?.version(row.version))
}

/// A page of a project's apps, or of those that can be restored.
async fn app_rows(tx: &Tx<'_>, call: &Call<'_>, deleted: bool) -> Result<(Vec<AppRow>, Option<String>), Failure> {
    let mut rest = "WHERE project_id = ?".to_owned();
    let mut values = values![&call.scope.project()?.id];
    if deleted {
        rest.push_str(" AND deleted_at IS NOT NULL AND restorable_until > ?");
        values.push(tx.now.into());
    } else {
        rest.push_str(" AND deleted_at IS NULL");
    }
    if let Some(after) = call.page.after_text() {
        rest.push_str(" AND id > ?");
        values.push(after.into());
    }
    rest.push_str(" ORDER BY id LIMIT ?");
    values.push(call.page.asked().into());
    let mut rows: Vec<AppRow> = select(tx, &rest, values).await?;
    let next_cursor = call.page.cut(&mut rows, |row| vec![row.id.as_str().into()]);
    Ok((rows, next_cursor))
}

pub async fn list(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let (rows, next_cursor) = app_rows(tx, call, call.asks("deleted")).await?;
    Answer::of(&AppPage { items: rows.iter().map(app_view).collect(), next_cursor })
}

pub async fn create(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let body: CreateApp = call.body()?;
    let missing_paths = body.missing_paths.unwrap_or_default();
    for (at, path) in missing_paths.iter().enumerate() {
        check_source_path(path, &format!("/body/missingPaths/{at}"))?;
    }
    let app = NewApp {
        slug: body.slug.unwrap_or_else(|| slug_of(&body.name, "app")),
        name: body.name,
        source: source_of(body.source)?,
        missing_paths,
        accept_source: body.accept_source.unwrap_or(false),
    };
    let row = create_app(tx, &call.host.keys, call.scope.project()?, app).await?;
    let metadata = json!({ "name": row.name, "slug": row.slug });
    call.audited(tx, "app.created", ("app", &row.id), metadata).await?;
    Ok(answer(&row)?.created(row.id))
}

pub async fn again(tx: &Tx<'_>, _: &Call<'_>, id: &str) -> Result<Option<Answer>, Failure> {
    by_id::<AppRow>(tx, id).await?.map(|row| answer(&row)).transpose()
}

pub async fn get(_: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    answer(call.scope.app()?)
}

pub async fn update(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let app = call.scope.app()?;
    call.expect_version(app.version)?;
    let body: UpdateApp = call.body()?;
    let changes = AppChanges { name: body.name, slug: body.slug, source: body.source.map(source_of).transpose()? };
    let (row, changed) = update_app(tx, app, changes).await?;
    if changed {
        let metadata = json!({ "name": row.name, "slug": row.slug });
        call.audited(tx, "app.updated", ("app", &app.id), metadata).await?;
        publish_of(tx, &call.host.keys, "app_id", &app.id).await?;
    }
    answer(&row)
}

pub async fn delete(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let app = call.scope.app()?;
    let purge = call.asks("purge");
    if !purge && app.deleted_at.is_some() {
        return answer(app);
    }
    let (row, action) = if purge {
        (destroy_app(tx, app).await?, "app.purged")
    } else {
        (delete_app(tx, &call.host.keys, app).await?, "app.deleted")
    };
    let metadata = json!({ "name": app.name, "slug": app.slug });
    call.audited(tx, action, ("app", &app.id), metadata).await?;
    answer(&row)
}

pub async fn restore(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let app = call.scope.app()?;
    if app.deleted_at.is_none() {
        return answer(app);
    }
    if app.restorable_until.is_none_or(|until| until <= tx.now) {
        return Err(Refusal::new(ProblemCode::NotFound).into());
    }
    let row = restore_app(tx, &call.host.keys, app).await?;
    let metadata = json!({ "name": app.name, "slug": app.slug });
    call.audited(tx, "app.restored", ("app", &app.id), metadata).await?;
    answer(&row)
}

pub async fn state(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let project = call.scope.project()?;
    let (apps, next_cursor) = app_rows(tx, call, false).await?;
    if apps.is_empty() {
        return Answer::of(&DeploymentStatePage { items: Vec::new(), next_cursor });
    }
    let order: BTreeMap<String, i64> =
        stages_of(tx, &project.id).await?.into_iter().map(|stage| (stage.id, stage.ordinal)).collect();
    let of = format!("WHERE deleted_at IS NULL AND app_id IN {}", placeholders(apps.len()));
    let mut environments = environments_where(tx, &of, texts(apps.iter().map(|app| &app.id))).await?;
    environments.sort_by_key(|environment| order.get(&environment.stage_id).copied());
    let mut named: Vec<&String> = environments
        .iter()
        .flat_map(|row| [row.current_deployment_id.as_ref(), row.latest_deployment_id.as_ref()])
        .flatten()
        .collect();
    named.sort();
    named.dedup();
    let mut deployments: BTreeMap<String, DeploymentSummary> = BTreeMap::new();
    if !named.is_empty() {
        let of = format!("WHERE id IN {}", placeholders(named.len()));
        for row in select::<DeploymentRow>(tx, &of, texts(named)).await? {
            deployments.insert(row.id.clone(), deployment_summary(&row)?);
        }
    }
    let summary = |id: &Option<String>| id.as_ref().and_then(|id| deployments.get(id)).cloned();
    let mut by_app: BTreeMap<String, Vec<AppDeploymentStateEnvironment>> = BTreeMap::new();
    for environment in environment_views(tx, &environments).await? {
        let of = by_app.entry(environment.app_id.clone()).or_default();
        of.push(AppDeploymentStateEnvironment {
            current_deployment: summary(&environment.current_deployment_id),
            latest_deployment: summary(&environment.latest_deployment_id),
            environment,
        });
    }
    let items = apps
        .iter()
        .map(|app| AppDeploymentState { app: app_view(app), environments: by_app.remove(&app.id).unwrap_or_default() })
        .collect();
    Answer::of(&DeploymentStatePage { items, next_cursor })
}
