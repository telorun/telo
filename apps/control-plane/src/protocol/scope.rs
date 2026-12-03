//! What a request's path names, and whether the caller may. No Node twin.

use std::collections::BTreeMap;

use serde_json::Value;
use telorun_deploy_protocol::shapes::Role;
use telorun_deploy_protocol::{Feature, ProblemCode, RequestDefinition, RequestId, Scope as Reach};

use super::refusal::Refusal;
use crate::error::Failure;
use crate::identity::caller::Caller;
use crate::model::rows::{AppRow, DeploymentRow, EnvironmentRow, ProjectRow, StageRow};
use crate::store::records::{by_id, Record};
use crate::store::Tx;

/// Each thing a path names, with what it belongs to.
#[derive(Default)]
pub struct Scope {
    project: Option<ProjectRow>,
    stage: Option<StageRow>,
    app: Option<AppRow>,
    environment: Option<EnvironmentRow>,
    deployment: Option<DeploymentRow>,
}

fn named<R>(row: Option<&R>) -> Result<&R, Failure> {
    row.ok_or_else(|| Failure::internal("a request's path does not name what its handler reads"))
}

impl Scope {
    pub fn project(&self) -> Result<&ProjectRow, Failure> {
        named(self.project.as_ref())
    }

    pub fn stage(&self) -> Result<&StageRow, Failure> {
        named(self.stage.as_ref())
    }

    /// Of a request whose body names the stage: none where there is no such stage in the project.
    pub fn stage_named(&self) -> Option<&StageRow> {
        self.stage.as_ref()
    }

    pub fn app(&self) -> Result<&AppRow, Failure> {
        named(self.app.as_ref())
    }

    pub fn environment(&self) -> Result<&EnvironmentRow, Failure> {
        named(self.environment.as_ref())
    }

    pub fn deployment(&self) -> Result<&DeploymentRow, Failure> {
        named(self.deployment.as_ref())
    }
}

/// Requests that act on what was deleted and can be restored.
const ON_DELETED: [RequestId; 4] =
    [RequestId::RestoreApp, RequestId::DeleteApp, RequestId::RestoreEnvironment, RequestId::DeleteEnvironment];

fn not_found() -> Failure {
    Refusal::new(ProblemCode::NotFound).into()
}

async fn row<R: Record>(tx: &Tx<'_>, id: &str) -> Result<R, Failure> {
    by_id(tx, id).await?.ok_or_else(not_found)
}

/// Finds what the path names. What is not there, or not the caller's to see, is `not_found`.
pub async fn resolve_scope(
    tx: &Tx<'_>,
    definition: &RequestDefinition,
    parameters: &BTreeMap<&'static str, String>,
    body: &Value,
    caller: &Caller,
) -> Result<Scope, Failure> {
    let deleted_too = ON_DELETED.contains(&definition.id);
    let live = |deleted_at: Option<i64>| if deleted_at.is_some() && !deleted_too { Err(not_found()) } else { Ok(()) };
    let reached = |project: &str| if caller.reaches(project) { Ok(()) } else { Err(not_found()) };
    let mut scope = Scope::default();
    let environment = match (parameters.get("deployment"), parameters.get("environment")) {
        (Some(id), _) => {
            let deployment: DeploymentRow = row(tx, id).await?;
            let environment = deployment.environment_id.clone();
            scope.deployment = Some(deployment);
            Some(environment)
        }
        (None, environment) => environment.cloned(),
    };
    if let Some(id) = environment {
        let environment: EnvironmentRow = row(tx, &id).await?;
        live(environment.deleted_at)?;
        reached(&environment.project_id)?;
        scope.project = Some(row(tx, &environment.project_id).await?);
        scope.stage = Some(row(tx, &environment.stage_id).await?);
        scope.app = Some(row(tx, &environment.app_id).await?);
        scope.environment = Some(environment);
    } else if let Some(id) = parameters.get("stage") {
        let stage: StageRow = row(tx, id).await?;
        reached(&stage.project_id)?;
        scope.project = Some(row(tx, &stage.project_id).await?);
        scope.stage = Some(stage);
    } else if let Some(id) = parameters.get("app") {
        let app: AppRow = row(tx, id).await?;
        live(app.deleted_at)?;
        reached(&app.project_id)?;
        if definition.id == RequestId::CreateEnvironment {
            let stage: Option<StageRow> = match body.get("stageId").and_then(Value::as_str) {
                Some(id) => by_id(tx, id).await?,
                None => None,
            };
            scope.stage = stage.filter(|stage| stage.project_id == app.project_id);
        }
        scope.project = Some(row(tx, &app.project_id).await?);
        scope.app = Some(app);
    } else if let Some(id) = parameters.get("project") {
        reached(id)?;
        scope.project = Some(row(tx, id).await?);
    }
    Ok(scope)
}

fn denied(role: Role, stage: Option<&str>) -> Refusal {
    Refusal::new(ProblemCode::InsufficientRole).with("requiredRole", role.as_str()).with("stageId", stage)
}

/// A request of the host asks for an admin limited to nothing. What it names is judged after.
pub fn permit_on_host(definition: &RequestDefinition, caller: &Caller) -> Result<(), Refusal> {
    let (Reach::Host, Some(role)) = (definition.scope, definition.role) else { return Ok(()) };
    let limited = caller.projects.is_some() || caller.stages.is_some();
    if caller.role < role || (role == Role::Admin && limited) {
        return Err(denied(role, None));
    }
    Ok(())
}

/// Holds the caller to the request's role, its stage's protection and the credential's own limits.
pub fn permit_in_scope(
    definition: &RequestDefinition,
    query: &[(String, String)],
    scope: &Scope,
    caller: &Caller,
) -> Result<(), Refusal> {
    let Some(role) = definition.role else { return Ok(()) };
    let deleted = query.iter().any(|(name, value)| name == "deleted" && value == "true");
    let role = if deleted { Role::Admin } else { role };
    if caller.role < role {
        return Err(denied(role, None));
    }
    if definition.scope == Reach::Host || role == Role::Viewer {
        return Ok(());
    }
    let names = |stage: &StageRow| caller.stages.as_ref().is_some_and(|stages| stages.contains(&stage.id));
    match (&caller.stages, &scope.stage) {
        (Some(_), Some(stage)) if !names(stage) => return Err(denied(role, Some(&stage.id))),
        // An archive is content a stage's deployment names; the rest belongs to the project as a whole.
        (Some(_), None) if definition.feature != Some(Feature::Archives) => return Err(denied(role, None)),
        _ => {}
    }
    match &scope.stage {
        Some(stage) if definition.protected_stage && stage.protected && caller.role != Role::Admin && !names(stage) => {
            Err(denied(Role::Admin, Some(&stage.id)))
        }
        _ => Ok(()),
    }
}
