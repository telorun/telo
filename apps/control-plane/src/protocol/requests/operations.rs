//! What is done with a deployment there already is. No Node twin.

use serde_json::json;
use telorun_deploy_protocol::shapes::{DeploymentStatus, Promote, Redeploy, Rollback, Trigger};
use telorun_deploy_protocol::ProblemCode;

use super::deployments::{answer, check_runtime, KERNELS};
use crate::error::Failure;
use crate::model::deployments::{
    environment_suspended, finish, record_deployment, version_unavailable, NewDeployment, ValuesOf,
};
use crate::model::rows::{DeploymentRow, EnvironmentRow};
use crate::model::values::erased_names;
use crate::protocol::handlers::{Answer, Call};
use crate::protocol::refusal::Refusal;
use crate::store::records::{by_id, select_one};
use crate::store::Tx;
use crate::values;

fn current_missing() -> Refusal {
    Refusal::new(ProblemCode::CurrentDeploymentMissing).detail("Nothing serves yet.")
}

/// What an environment runs.
async fn current_of(tx: &Tx<'_>, environment: &EnvironmentRow) -> Result<DeploymentRow, Failure> {
    let id = environment.current_deployment_id.as_ref().ok_or_else(current_missing)?;
    by_id(tx, id).await?.ok_or_else(|| Failure::internal("an environment's current deployment is gone"))
}

fn runs(environment: &EnvironmentRow) -> Result<(), Refusal> {
    if environment.suspended {
        return Err(environment_suspended());
    }
    Ok(())
}

/// Refuses to repeat values some of which were erased.
async fn whole(tx: &Tx<'_>, source: &DeploymentRow) -> Result<(), Failure> {
    let names = erased_names(tx, &source.id).await?;
    if names.is_empty() {
        return Ok(());
    }
    let refusal = Refusal::new(ProblemCode::RecordedValueErased);
    let refusal = refusal.detail("A value recorded there was erased.");
    Err(refusal.with("names", names).with("redeployDeploymentId", source.id.clone()).into())
}

async fn record(tx: &Tx<'_>, call: &Call<'_>, deployment: NewDeployment<'_>) -> Result<Answer, Failure> {
    let environment = call.scope.environment()?;
    let metadata = json!({
        "environmentId": environment.id,
        "trigger": deployment.trigger.as_str(),
        "version": deployment.version,
        "telo": deployment.telo,
        "sourceDeploymentId": deployment.source_deployment_id,
    });
    let row = record_deployment(tx, &call.host.keys, environment, deployment).await?;
    call.audited(tx, "deployment.created", ("deployment", &row.id), metadata).await?;
    Ok(answer(tx, call, &row).await?.created(row.id))
}

pub async fn promote(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let environment = call.scope.environment()?;
    let body: Promote = call.body()?;
    let source: Option<EnvironmentRow> = by_id(tx, &body.source_environment_id).await?;
    let other = |source: &EnvironmentRow| {
        source.app_id == environment.app_id && source.id != environment.id && source.deleted_at.is_none()
    };
    let source = source.filter(other).ok_or_else(|| {
        Refusal::new(ProblemCode::PromotionSourceInvalid)
            .detail("The source is not another environment of the same app.")
    })?;
    let current = current_of(tx, &source).await?;
    if current.id != body.source_deployment_id {
        let refusal = Refusal::new(ProblemCode::SourceDeploymentChanged).detail("The source runs another deployment.");
        return Err(refusal.with("currentDeploymentId", current.id).into());
    }
    runs(environment)?;
    let mut deployment = NewDeployment::repeating(&current, Trigger::Promote, ValuesOf::Now, &call.caller.principal)?;
    if let Some(runtime) = body.runtime {
        let kernel = runtime.kernel.unwrap_or_else(|| KERNELS[0].to_owned());
        check_runtime(tx, &call.host, &runtime.telo, &kernel).await?;
        if runtime.telo != deployment.telo || kernel != deployment.kernel {
            // Found, prepared and checked anew.
            deployment.runtime_json = None;
        }
        (deployment.telo, deployment.kernel) = (runtime.telo, kernel);
    }
    record(tx, call, deployment).await
}

pub async fn rollback(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let environment = call.scope.environment()?;
    let body: Rollback = call.body()?;
    let missing = || {
        let detail = match &body.deployment_id {
            Some(_) => "The deployment named is no earlier healthy one of the environment.",
            None => "There is no earlier healthy deployment.",
        };
        Refusal::new(ProblemCode::RollbackCandidateMissing).detail(detail)
    };
    let current = environment.current_deployment_id.as_ref().ok_or_else(missing)?;
    let source: Option<DeploymentRow> = match &body.deployment_id {
        Some(id) => {
            let rest = "WHERE id = ? AND environment_id = ? AND status = 'healthy' AND id <> ?";
            select_one(tx, rest, values![id, &environment.id, current]).await?
        }
        None => {
            // Of those whose version is still there.
            let rest = "WHERE environment_id = ? AND status = 'healthy' AND id <> ? AND sequence < \
                        (SELECT sequence FROM deployments WHERE id = ?) AND (archive_digest IS NULL OR EXISTS \
                        (SELECT 1 FROM archives WHERE archives.project_id = deployments.project_id AND \
                        archives.digest = deployments.archive_digest)) ORDER BY sequence DESC LIMIT 1";
            select_one(tx, rest, values![&environment.id, current, current]).await?
        }
    };
    let source = source.ok_or_else(missing)?;
    runs(environment)?;
    whole(tx, &source).await?;
    let by = &call.caller.principal;
    record(tx, call, NewDeployment::repeating(&source, Trigger::Rollback, ValuesOf::Deployment(&source), by)?).await
}

pub async fn redeploy(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let environment = call.scope.environment()?;
    let body: Redeploy = call.body()?;
    let source = match &body.deployment_id {
        Some(id) => {
            let rest = "WHERE id = ? AND environment_id = ?";
            let source: Option<DeploymentRow> = select_one(tx, rest, values![id, &environment.id]).await?;
            source.ok_or_else(|| Refusal::unprocessable("/body/deploymentId", "is no deployment of the environment"))?
        }
        None => current_of(tx, environment).await?,
    };
    runs(environment)?;
    let by = &call.caller.principal;
    record(tx, call, NewDeployment::repeating(&source, Trigger::Redeploy, ValuesOf::Now, by)?).await
}

pub async fn restart(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let environment = call.scope.environment()?;
    let source = current_of(tx, environment).await?;
    runs(environment)?;
    whole(tx, &source).await?;
    if source.deployed_json.is_none() {
        // Its values were never here.
        return Err(version_unavailable("What runs was found running after a restore. Redeploy it.").into());
    }
    let by = &call.caller.principal;
    record(tx, call, NewDeployment::repeating(&source, Trigger::Restart, ValuesOf::Deployment(&source), by)?).await
}

pub async fn cancel(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let row = call.scope.deployment()?;
    if !matches!(row.status.as_str(), "queued" | "resolving" | "preparing") {
        let refusal = Refusal::new(ProblemCode::DeploymentNotCancelable);
        let refusal = refusal.detail("The deployment is being applied, or is over.");
        return Err(refusal.with("deploymentStatus", row.status.clone()).into());
    }
    finish(tx, &row.id, DeploymentStatus::Canceled, "The deployment was canceled.", None).await?;
    let metadata = json!({ "environmentId": row.environment_id });
    call.audited(tx, "deployment.canceled", ("deployment", &row.id), metadata).await?;
    let row: Option<DeploymentRow> = by_id(tx, &row.id).await?;
    let row = row.ok_or_else(|| Failure::internal("a deployment is gone while it is answered"))?;
    answer(tx, call, &row).await
}
