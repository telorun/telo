//! What the caller may do, what names stand for, and what was done. No Node twin.

use serde_json::{json, Value};
use telorun_deploy_protocol::shapes::{Access, AuditEntry, AuditEntryTarget, AuditPage, KnownRole, Lookup};
use telorun_deploy_protocol::ProblemCode;

use crate::error::Failure;
use crate::identity::audit::AuditRow;
use crate::instants::{instant, instant_or_null, parse};
use crate::model::apps::app_view;
use crate::model::environments::{environment_view, live_environment};
use crate::model::projects::{project_view, stages_of};
use crate::model::rows::{AppRow, ProjectRow};
use crate::model::stages::stage_views;
use crate::protocol::handlers::{Answer, Call};
use crate::protocol::refusal::Refusal;
use crate::store::records::{select, select_one};
use crate::store::Tx;
use crate::values;

pub async fn get(_: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let caller = call.caller;
    Answer::of(&Access {
        principal: caller.principal.clone(),
        role: Some(KnownRole::from(caller.role.as_str())),
        projects: caller.projects.clone(),
        stages: caller.stages.clone(),
        expires_at: instant_or_null(caller.expires_at),
    })
}

pub async fn lookup(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let name = call.query("project").ok_or_else(|| Refusal::malformed("/query/project", "is missing"))?;
    let named: Option<ProjectRow> = select_one(tx, "WHERE id = ? OR slug = ?", values![name, name]).await?;
    let Some(project) = named.filter(|project| call.caller.reaches(&project.id)) else {
        return Answer::of(&Lookup { project: None, stage: None, app: None, environment: None });
    };
    let mut stages = stages_of(tx, &project.id).await?;
    let asked = call.query("stage");
    if asked.is_none() && project.default_stage_id.is_none() && !stages.is_empty() {
        let stages: Vec<Value> =
            stages.iter().map(|stage| json!({ "id": stage.id, "name": stage.name, "slug": stage.slug })).collect();
        let refusal = Refusal::new(ProblemCode::StageRequired);
        return Err(refusal.detail("The project has no default stage.").with("stages", stages).into());
    }
    stages.retain(|stage| match asked {
        None => project.default_stage_id.as_ref() == Some(&stage.id),
        Some(asked) => stage.id == asked || stage.slug == asked,
    });
    stages.truncate(1);
    let app: Option<AppRow> = match call.query("app") {
        None => None,
        Some(name) => {
            let of = "WHERE project_id = ? AND deleted_at IS NULL AND (id = ? OR slug = ?)";
            select_one(tx, of, values![&project.id, name, name]).await?
        }
    };
    let environment = match (&app, stages.first()) {
        (Some(app), Some(stage)) => live_environment(tx, &app.id, &stage.id).await?,
        _ => None,
    };
    let environment = match &environment {
        Some(row) => Some(environment_view(tx, row).await?),
        None => None,
    };
    Answer::of(&Lookup {
        project: Some(project_view(&project, call.caller.role)),
        stage: stage_views(tx, &project, &stages).await?.pop(),
        app: app.as_ref().map(app_view),
        environment,
    })
}

pub async fn audit(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let mut conditions = Vec::new();
    let mut values = values![];
    let instants = [("since", "recorded_at >= ?"), ("until", "recorded_at < ?")];
    for (name, condition) in instants {
        if let Some(at) = call.query(name).and_then(parse) {
            conditions.push(condition);
            values.push(at.into());
        }
    }
    for (name, condition) in [("action", "action = ?"), ("actorId", "actor_id = ?")] {
        if let Some(text) = call.query(name) {
            conditions.push(condition);
            values.push(text.into());
        }
    }
    if let Some((at, id)) = call.page.after_pair() {
        conditions.push("(recorded_at < ? OR (recorded_at = ? AND id < ?))");
        values.extend(values![at, at, id]);
    }
    values.push(call.page.asked().into());
    let condition = if conditions.is_empty() { String::new() } else { format!("WHERE {}", conditions.join(" AND ")) };
    let order = format!("{condition} ORDER BY recorded_at DESC, id DESC LIMIT ?");
    let mut rows: Vec<AuditRow> = select(tx, &order, values).await?;
    let next_cursor = call.page.cut(&mut rows, |row| vec![row.recorded_at.into(), row.id.as_str().into()]);
    let items = rows.into_iter().map(entry).collect::<Result<_, _>>()?;
    Answer::of(&AuditPage { items, next_cursor })
}

fn entry(row: AuditRow) -> Result<AuditEntry, Failure> {
    let target = row.target_type.zip(row.target_id);
    Ok(AuditEntry {
        id: row.id,
        at: instant(row.recorded_at),
        actor: serde_json::from_str(&row.actor_json)?,
        action: row.action,
        target: target.map(|(r#type, id)| AuditEntryTarget { r#type, id }),
        project_id: row.project_id,
        client_address: row.client_address,
        user_agent: row.user_agent,
        metadata: serde_json::from_str(&row.metadata_json)?,
    })
}
