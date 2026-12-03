//! Apps, and the source each is known by. No Node twin.

use serde_json::{json, Value};
use telorun_deploy_protocol::shapes::{App, AppSource, AppSourceChoice, OciSource, WorkspaceSource};
use telorun_deploy_protocol::{IdKind, ProblemCode};

use super::environments::{
    delete_environment, destroy_environment, environments_where, insert_environment, restore_environment, Size,
};
use super::placements::takes;
use super::projects::stages_of;
use super::rows::{AppRow, ProjectRow};
use super::stages::targets_by_id;
use crate::bounds::RESTORABLE;
use crate::error::Failure;
use crate::instants::{instant, instant_or_null};
use crate::protocol::refusal::Refusal;
use crate::random::new_id;
use crate::sealing::data_keys::DataKeys;
use crate::store::records::{insert, select};
use crate::store::Tx;
use crate::values;

const WORKSPACE: &str = "workspace";
const OCI: &str = "oci";

pub fn source_view(row: &AppRow) -> AppSource {
    match &row.source_ref {
        Some(r#ref) if row.source_type == OCI => AppSource::Oci(OciSource { r#ref: r#ref.clone() }),
        _ => AppSource::Workspace(WorkspaceSource {
            path: row.source_path.clone(),
            name: row.source_name.clone().unwrap_or_default(),
        }),
    }
}

pub fn app_view(row: &AppRow) -> App {
    App {
        id: row.id.clone(),
        project_id: row.project_id.clone(),
        name: row.name.clone(),
        slug: row.slug.clone(),
        source: source_view(row),
        deleted_at: instant_or_null(row.deleted_at),
        restorable_until: instant_or_null(row.restorable_until),
        version: row.version,
        created_at: instant(row.created_at),
        updated_at: instant(row.updated_at),
    }
}

pub async fn live_apps(tx: &Tx<'_>, project: &str) -> Result<Vec<AppRow>, Failure> {
    select(tx, "WHERE project_id = ? AND deleted_at IS NULL ORDER BY id", values![project]).await
}

/// A workspace path as it is recorded: `/`-separated, relative, with no dot segment.
pub fn check_source_path(path: &str, pointer: &str) -> Result<(), Refusal> {
    let segment = |segment: &str| !matches!(segment, "" | "." | "..");
    let plain = !path.chars().any(|letter| letter == '\\' || letter.is_ascii_control());
    if path == "." || (plain && path.split('/').all(segment)) {
        return Ok(());
    }
    Err(Refusal::unprocessable(
        pointer,
        "is not a workspace-relative path: `/`-separated segments, none of them `.` or `..`, or `.` at the root",
    ))
}

/// Where an app comes from, as its row holds it.
#[derive(Debug, Clone)]
pub struct Source {
    kind: &'static str,
    path: Option<String>,
    name: Option<String>,
    r#ref: Option<String>,
}

pub fn source_of(choice: AppSourceChoice) -> Result<Source, Refusal> {
    Ok(match choice {
        AppSourceChoice::Oci(choice) => Source { kind: OCI, path: None, name: None, r#ref: Some(choice.r#ref) },
        AppSourceChoice::Workspace(choice) => {
            if let Some(path) = &choice.path {
                check_source_path(path, "/body/source/path")?;
            }
            Source { kind: WORKSPACE, path: choice.path, name: Some(choice.name), r#ref: None }
        }
    })
}

/// It looks like another app, moved or renamed: the ones it may be are named.
pub fn mismatch(message: &str, apps: &[&AppRow]) -> Refusal {
    let apps: Vec<Value> = apps
        .iter()
        .map(|app| json!({ "id": app.id, "name": app.name, "slug": app.slug, "source": source_view(app) }))
        .collect();
    Refusal::new(ProblemCode::AppSourceMismatch).detail(message).with("apps", apps)
}

pub struct NewApp {
    pub name: String,
    pub slug: String,
    pub source: Source,
    pub missing_paths: Vec<String>,
    pub accept_source: bool,
}

fn equal(left: Option<&String>, right: Option<&String>) -> bool {
    left.is_some() && left == right
}

/// Creates an app, and puts it into every stage whose target takes it.
pub async fn create_app(tx: &Tx<'_>, keys: &DataKeys, project: &ProjectRow, app: NewApp) -> Result<AppRow, Failure> {
    let others = live_apps(tx, &project.id).await?;
    let same: Vec<&AppRow> = others
        .iter()
        .filter(|other| {
            let moved = other.source_path.as_ref().is_some_and(|path| app.missing_paths.contains(path));
            moved
                || equal(other.source_path.as_ref(), app.source.path.as_ref())
                || equal(other.source_name.as_ref(), app.source.name.as_ref())
        })
        .collect();
    if !app.accept_source && !same.is_empty() {
        return Err(mismatch("It looks like an app the project has, moved or renamed.", &same).into());
    }
    if others.iter().any(|other| other.slug == app.slug) {
        return Err(slug_taken(&app.slug).into());
    }
    let row = AppRow {
        id: new_id(IdKind::App)?,
        project_id: project.id.clone(),
        name: app.name,
        slug: app.slug,
        source_type: app.source.kind.to_owned(),
        source_path: app.source.path,
        source_name: app.source.name,
        source_ref: app.source.r#ref,
        deleted_at: None,
        restorable_until: None,
        version: 1,
        created_at: tx.now,
        updated_at: tx.now,
    };
    insert(tx, &row, "").await?;
    let stages = stages_of(tx, &project.id).await?;
    let targets = targets_by_id(tx, stages.iter().map(|stage| &stage.target_id)).await?;
    for stage in &stages {
        match targets.get(&stage.target_id) {
            Some(target) if takes(target, Some(&project.id))? => {
                insert_environment(tx, keys, &row, stage, target, Size::default()).await?;
            }
            _ => {}
        }
    }
    Ok(row)
}

fn slug_taken(slug: &str) -> Refusal {
    Refusal::new(ProblemCode::SlugTaken).detail(format!("The project has an app {slug}."))
}

#[derive(Default)]
pub struct AppChanges {
    pub name: Option<String>,
    pub slug: Option<String>,
    pub source: Option<Source>,
}

/// Changes an app; a source it had keeps naming it alone. Answers whether anything changed.
pub async fn update_app(tx: &Tx<'_>, row: &AppRow, changes: AppChanges) -> Result<(AppRow, bool), Failure> {
    let mut next = row.clone();
    next.name = changes.name.unwrap_or(next.name);
    next.slug = changes.slug.unwrap_or(next.slug);
    if let Some(source) = changes.source {
        next.source_type = source.kind.to_owned();
        next.source_path = source.path;
        next.source_name = source.name;
        next.source_ref = source.r#ref;
    }
    let others: Vec<AppRow> =
        live_apps(tx, &row.project_id).await?.into_iter().filter(|other| other.id != row.id).collect();
    let same: Vec<&AppRow> = others
        .iter()
        .filter(|other| {
            let moved =
                next.source_path != row.source_path && equal(other.source_path.as_ref(), next.source_path.as_ref());
            let renamed =
                next.source_name != row.source_name && equal(other.source_name.as_ref(), next.source_name.as_ref());
            moved || renamed
        })
        .collect();
    if !same.is_empty() {
        return Err(mismatch("The source is another app's.", &same).into());
    }
    if next.slug != row.slug && others.iter().any(|other| other.slug == next.slug) {
        return Err(slug_taken(&next.slug).into());
    }
    let content = |row: &AppRow| {
        let AppRow { name, slug, source_type, source_path, source_name, source_ref, .. } = row.clone();
        (name, slug, source_type, source_path, source_name, source_ref)
    };
    if content(&next) == content(row) {
        return Ok((next, false));
    }
    next.version += 1;
    next.updated_at = tx.now;
    tx.run(
        "UPDATE apps SET name = ?, slug = ?, source_type = ?, source_path = ?, source_name = ?, source_ref = ?, \
         version = ?, updated_at = ? WHERE id = ?",
        values![
            &next.name,
            &next.slug,
            &next.source_type,
            &next.source_path,
            &next.source_name,
            &next.source_ref,
            next.version,
            next.updated_at,
            &next.id,
        ],
    )
    .await?;
    Ok((next, true))
}

/// Stops an app in every stage and keeps what it holds for 30 days.
pub async fn delete_app(tx: &Tx<'_>, keys: &DataKeys, row: &AppRow) -> Result<AppRow, Failure> {
    for environment in environments_where(tx, "WHERE app_id = ? AND deleted_at IS NULL", values![&row.id]).await? {
        delete_environment(tx, keys, &environment, true).await?;
    }
    let mut deleted = row.clone();
    deleted.deleted_at = Some(tx.now);
    deleted.restorable_until = Some(tx.now + RESTORABLE);
    deleted.version += 1;
    deleted.updated_at = tx.now;
    tx.run(
        "UPDATE apps SET deleted_at = ?, restorable_until = ?, version = ?, updated_at = ? WHERE id = ?",
        values![deleted.deleted_at, deleted.restorable_until, deleted.version, deleted.updated_at, &deleted.id],
    )
    .await?;
    Ok(deleted)
}

/// Destroys an app with everything of it. Answers it as it was.
pub async fn destroy_app(tx: &Tx<'_>, row: &AppRow) -> Result<AppRow, Failure> {
    for environment in environments_where(tx, "WHERE app_id = ?", values![&row.id]).await? {
        destroy_environment(tx, &environment).await?;
    }
    tx.run("DELETE FROM apps WHERE id = ?", values![&row.id]).await?;
    let mut destroyed = row.clone();
    destroyed.deleted_at = destroyed.deleted_at.or(Some(tx.now));
    destroyed.restorable_until = None;
    destroyed.updated_at = tx.now;
    Ok(destroyed)
}

/// Brings an app back with the environments deleted with it, each suspended.
pub async fn restore_app(tx: &Tx<'_>, keys: &DataKeys, row: &AppRow) -> Result<AppRow, Failure> {
    let live = live_apps(tx, &row.project_id).await?;
    if live.iter().any(|other| other.slug == row.slug) {
        let detail = format!("The project has another app {} now.", row.slug);
        return Err(Refusal::new(ProblemCode::SlugTaken).detail(detail).into());
    }
    let mut restored = row.clone();
    restored.deleted_at = None;
    restored.restorable_until = None;
    restored.version += 1;
    restored.updated_at = tx.now;
    tx.run(
        "UPDATE apps SET deleted_at = NULL, restorable_until = NULL, version = ?, updated_at = ? WHERE id = ?",
        values![restored.version, restored.updated_at, &row.id],
    )
    .await?;
    for environment in environments_where(tx, "WHERE app_id = ? AND deleted_with_app = 1", values![&row.id]).await? {
        restore_environment(tx, keys, &environment).await?;
    }
    Ok(restored)
}
