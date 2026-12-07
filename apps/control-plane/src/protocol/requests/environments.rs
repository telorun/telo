//! Environments: their size, their instances, and whether they run. No Node twin.

use serde_json::{json, Value as Json};
use telorun_deploy_protocol::shapes::{
    CreateEnvironment, DeploymentStatus, Environment, EnvironmentPage, EnvironmentScaleStatus, Range, Scale, Trigger,
    UpdateEnvironment,
};
use telorun_deploy_protocol::{OutcomeCode, ProblemCode};

use crate::error::Failure;
use crate::instants::instant;
use crate::model::deployments::{finish_queued, record_deployment, NewDeployment, ValuesOf};
use crate::model::environments::{
    delete_environment, destroy_environment, environment_by_id, environment_view, environment_views,
    environments_where, insert_environment, live_environment, reported_finished, restore_environment, closed_by_user,
    Size, SUSPENDED_REQUESTED,
};
use crate::model::placements::{facts_of, limits_of, takes, target_by_id, unusable, MAX_TIMEOUT_SECONDS};
use crate::model::publication::{publish_environment, target_of};
use crate::model::rows::{DeploymentRow, EnvironmentRow};
use crate::model::values::erased_names;
use crate::protocol::handlers::{Answer, Call};
use super::operations::whole;
use crate::protocol::refusal::Refusal;
use crate::store::records::by_id;
use crate::store::Tx;
use crate::values;

fn answer(view: &Environment) -> Result<Answer, Failure> {
    Ok(Answer::of(view)?.version(view.version))
}

async fn current_view(tx: &Tx<'_>, id: &str) -> Result<Answer, Failure> {
    answer(&environment_view(tx, &environment_by_id(tx, id).await?).await?)
}

fn within(range: &Range, pointer: &str, value: Option<i64>) -> Result<(), Refusal> {
    match value {
        Some(value) if value < range.min || value > range.max => {
            let message = format!("is not between {} and {}, which its placement takes", range.min, range.max);
            Err(Refusal::unprocessable(pointer, &message))
        }
        _ => Ok(()),
    }
}

/// Writes what of an environment's own row changed, as another version of it.
async fn change(
    tx: &Tx<'_>,
    call: &Call<'_>,
    next: &EnvironmentRow,
    action: &'static str,
    metadata: Json,
) -> Result<Answer, Failure> {
    let before = call.scope.environment()?;
    let content = |row: &EnvironmentRow| {
        let EnvironmentRow { replicas, cpu_millicores, memory_mib, start_seconds, .. } = row;
        let size = (*replicas, *cpu_millicores, *memory_mib);
        (size, (*start_seconds, row.drain_seconds, row.stop_seconds), (row.suspended, row.suspended_reason.clone()))
    };
    if content(next) != content(before) {
        tx.run(
            "UPDATE environments SET replicas = ?, cpu_millicores = ?, memory_mib = ?, start_seconds = ?, \
             drain_seconds = ?, stop_seconds = ?, suspended = ?, suspended_reason = ?, scale_status = ?, \
             scale_error_code = ?, version = version + 1, updated_at = ? WHERE id = ?",
            values![
                next.replicas,
                next.cpu_millicores,
                next.memory_mib,
                next.start_seconds,
                next.drain_seconds,
                next.stop_seconds,
                next.suspended,
                &next.suspended_reason,
                &next.scale_status,
                &next.scale_error_code,
                tx.now,
                &next.id,
            ],
        )
        .await?;
        call.audited(tx, action, ("environment", &next.id), metadata).await?;
        publish_environment(tx, &call.host.keys, &next.id).await?;
    }
    current_view(tx, &next.id).await
}

pub async fn get(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    answer(&environment_view(tx, call.scope.environment()?).await?)
}

pub async fn list(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let mut rest = "WHERE app_id = ?".to_owned();
    let mut values = values![&call.scope.app()?.id];
    if call.asks("deleted") {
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
    let mut rows = environments_where(tx, &rest, values).await?;
    let next_cursor = call.page.cut(&mut rows, |row| vec![row.id.as_str().into()]);
    Answer::of(&EnvironmentPage { items: environment_views(tx, &rows).await?, next_cursor })
}

pub async fn create(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let (project, app) = (call.scope.project()?, call.scope.app()?);
    let body: CreateEnvironment = call.body()?;
    let stage = call.scope.stage_named();
    let stage = stage.ok_or_else(|| Refusal::unprocessable("/body/stageId", "is no stage of the app's project"))?;
    if let Some(existing) = live_environment(tx, &app.id, &stage.id).await? {
        let refusal = Refusal::new(ProblemCode::EnvironmentExists).detail("The app is in that stage already.");
        return Err(refusal.with("environmentIds", vec![existing.id]).into());
    }
    let target = match target_by_id(tx, &stage.target_id).await? {
        Some(target) if takes(&target, Some(&project.id))? => target,
        _ => return Err(unusable("The stage's placement cannot take it.").into()),
    };
    let limits = limits_of(&target)?;
    within(&limits.instances, "/body/replicas", body.replicas)?;
    within(&limits.cpu_millicores, "/body/cpuMillicores", body.cpu_millicores)?;
    within(&limits.memory_mib, "/body/memoryMiB", body.memory_mib)?;
    let size = Size { replicas: body.replicas, cpu_millicores: body.cpu_millicores, memory_mib: body.memory_mib };
    let row = insert_environment(tx, &call.host.keys, app, stage, &target, size).await?;
    let metadata = json!({ "appId": app.id, "stageId": stage.id });
    call.audited(tx, "environment.created", ("environment", &row.id), metadata).await?;
    Ok(current_view(tx, &row.id).await?.created(row.id))
}

pub async fn again(tx: &Tx<'_>, _: &Call<'_>, id: &str) -> Result<Option<Answer>, Failure> {
    match by_id::<EnvironmentRow>(tx, id).await? {
        Some(row) => Ok(Some(answer(&environment_view(tx, &row).await?)?)),
        None => Ok(None),
    }
}

pub async fn update(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let environment = call.scope.environment()?;
    call.expect_version(environment.version)?;
    let body: UpdateEnvironment = call.body()?;
    let limits = limits_of(&target_of(tx, environment).await?)?;
    within(&limits.cpu_millicores, "/body/cpuMillicores", body.cpu_millicores)?;
    within(&limits.memory_mib, "/body/memoryMiB", body.memory_mib)?;
    let mut next = environment.clone();
    next.cpu_millicores = body.cpu_millicores.unwrap_or(next.cpu_millicores);
    next.memory_mib = body.memory_mib.unwrap_or(next.memory_mib);
    if let Some(timeouts) = &body.timeouts {
        let range = |min| Range { min, max: MAX_TIMEOUT_SECONDS };
        within(&range(1), "/body/timeouts/startSeconds", timeouts.start_seconds)?;
        within(&range(0), "/body/timeouts/drainSeconds", timeouts.drain_seconds)?;
        within(&range(0), "/body/timeouts/stopSeconds", timeouts.stop_seconds)?;
        next.start_seconds = timeouts.start_seconds.unwrap_or(next.start_seconds);
        next.drain_seconds = timeouts.drain_seconds.unwrap_or(next.drain_seconds);
        next.stop_seconds = timeouts.stop_seconds.unwrap_or(next.stop_seconds);
    }
    change(tx, call, &next, "environment.updated", call.body.clone()).await
}

pub async fn scale(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let environment = call.scope.environment()?;
    let Scale { replicas } = call.body()?;
    let target = target_of(tx, environment).await?;
    within(&limits_of(&target)?.instances, "/body/replicas", Some(replicas))?;
    let single =
        "SELECT 1 AS found FROM volumes WHERE environment_id = ? AND need IS NOT NULL AND access = 'single-writer'";
    if replicas > 1 && tx.exists(single, values![&environment.id]).await? {
        let refusal = Refusal::outcome(OutcomeCode::StorageSingleWriter);
        return Err(refusal.detail("A durable directory of the app may be used by one instance at a time.").into());
    }
    if let Some(facts) = facts_of(&target)? {
        if environment.memory_mib.saturating_mul(replicas) > facts.capacity.memory_mib {
            let refusal = Refusal::outcome(OutcomeCode::CapacityExceeded);
            return Err(refusal.detail("The instances asked for would not fit where the environment runs.").into());
        }
    }
    let mut next = environment.clone();
    next.replicas = replicas;
    if environment.current_deployment_id.is_some() && !environment.suspended && replicas != environment.replicas {
        // What runs has another count until its agent reports this one.
        next.scale_status = EnvironmentScaleStatus::Pending.as_str().to_owned();
        next.scale_error_code = None;
    }
    change(tx, call, &next, "environment.scaled", json!({ "replicas": replicas })).await
}

pub async fn suspend(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let environment = call.scope.environment()?;
    finish_queued(tx, &environment.id, DeploymentStatus::Canceled, "The environment was suspended.").await?;
    let mut next = environment.clone();
    next.suspended = true;
    // One a user closed becomes a suspension of its own asking; one suspended by a restore stays so.
    if !environment.suspended || closed_by_user(environment) {
        next.suspended_reason = Some(SUSPENDED_REQUESTED.to_owned());
    }
    change(tx, call, &next, "environment.suspended", json!({})).await
}

pub async fn resume(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let environment = call.scope.environment()?;
    if environment.suspended && environment.current_deployment_id.is_some() {
        if let Some(detail) = crate::model::volumes::unheld_refusal(tx, environment).await? {
            return Err(Refusal::outcome(OutcomeCode::StorageUnavailable).detail(detail).into());
        }
    }
    // What its target reports finished is started again as another deployment, which the app's user closing it
    // has made the only way to open it.
    let finished = environment.suspended && reported_finished(tx, environment).await?;
    if finished {
        if let Some(current) = &environment.current_deployment_id {
            let current: Option<DeploymentRow> = by_id(tx, current).await?;
            whole(tx, &current.ok_or_else(|| Failure::internal("an environment's current deployment is gone"))?).await?;
        }
    }
    let mut next = environment.clone();
    next.suspended = false;
    next.suspended_reason = None;
    let answer = change(tx, call, &next, "environment.resumed", json!({})).await?;
    let Some(current) = environment.current_deployment_id.as_ref().filter(|_| environment.suspended) else {
        return Ok(answer);
    };
    let current: Option<DeploymentRow> = by_id(tx, current).await?;
    let current = current.ok_or_else(|| Failure::internal("an environment's current deployment is gone"))?;
    if !finished && startable(tx, &current).await? {
        return Ok(answer);
    }
    // Nothing is left to start, or the app finished: a deployment of what was served is made, with the values of
    // now, or as recorded there for one that finished.
    let by = &call.caller.principal;
    let values = if finished { ValuesOf::Deployment(&current) } else { ValuesOf::Now };
    let deployment = NewDeployment::repeating(&current, Trigger::Resume, values, by)?;
    let next = environment_by_id(tx, &environment.id).await?;
    let row = record_deployment(tx, &call.host.keys, &next, deployment).await?;
    let metadata = json!({ "environmentId": environment.id, "trigger": Trigger::Resume.as_str() });
    call.audited(tx, "deployment.created", ("deployment", &row.id), metadata).await?;
    current_view(tx, &environment.id).await
}

/// Whether what an environment served can be started as it was: its closure is kept, and its values are.
async fn startable(tx: &Tx<'_>, row: &DeploymentRow) -> Result<bool, Failure> {
    if row.deployed_json.is_none() || !erased_names(tx, &row.id).await?.is_empty() {
        return Ok(false);
    }
    tx.exists("SELECT 1 AS found FROM closures WHERE closure_key = ?", values![&row.closure_key]).await
}

pub async fn delete(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let environment = call.scope.environment()?;
    let purge = call.asks("purge");
    if !purge && environment.deleted_at.is_some() {
        return get(tx, call).await;
    }
    let (view, action) = if purge {
        let mut view = environment_view(tx, environment).await?;
        view.deleted_at = Some(instant(environment.deleted_at.unwrap_or(tx.now)));
        view.restorable_until = None;
        destroy_environment(tx, environment).await?;
        (view, "environment.purged")
    } else {
        delete_environment(tx, &call.host.keys, environment, false).await?;
        let row = environment_by_id(tx, &environment.id).await?;
        (environment_view(tx, &row).await?, "environment.deleted")
    };
    let metadata = json!({ "appId": environment.app_id, "stageId": environment.stage_id });
    call.audited(tx, action, ("environment", &environment.id), metadata).await?;
    answer(&view)
}

pub async fn restore(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let environment = call.scope.environment()?;
    if environment.deleted_at.is_none() {
        return get(tx, call).await;
    }
    // What was deleted with its app comes back with it.
    let app_is_deleted = call.scope.app()?.deleted_at.is_some();
    if app_is_deleted || environment.restorable_until.is_none_or(|until| until <= tx.now) {
        return Err(Refusal::new(ProblemCode::NotFound).into());
    }
    restore_environment(tx, &call.host.keys, environment).await?;
    let metadata = json!({ "appId": environment.app_id, "stageId": environment.stage_id });
    call.audited(tx, "environment.restored", ("environment", &environment.id), metadata).await?;
    current_view(tx, &environment.id).await
}
