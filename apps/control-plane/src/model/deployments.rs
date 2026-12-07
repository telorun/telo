//! Deployments: recorded, listed, and ended before they began. No Node twin.

use telorun_deploy_protocol::shapes::{
    Deployment, DeploymentError, DeploymentEvent, DeploymentSpec, DeploymentSpecNeed, DeploymentSpecVariable,
    DeploymentStatus, DeploymentSummary, Origin, OriginChoice, Placement, Principal, Provenance, ProvenanceChoice,
    Trigger, Version, ArchiveVersion,
};
use telorun_deploy_protocol::{without_credentials, IdKind, OutcomeCode, ProblemCode};

use super::environments::{closed_by_user, environment_by_id};
use super::placements::placement_of;
use super::rows::{DeploymentRow, EnvironmentRow};
use super::stages::targets_by_id;
use super::values::{copy_values, record_values, recorded_variable_field, RecordedNeedRow, RecordedVariableRow};
use crate::bounds::DETAIL_CHARACTERS;
use crate::error::Failure;
use crate::instants::{instant, instant_or_null};
use crate::protocol::refusal::Refusal;
use crate::random::new_id;
use crate::sealing::data_keys::DataKeys;
use crate::store::records::{insert, select, select_one};
use crate::store::{Tx, Value};
use crate::{record, values};

/// Hints whoever works on deployments.
pub const DEPLOYMENTS_TOPIC: &str = "deployments";

/// Where a deployment's values are had.
pub enum ValuesOf<'a> {
    /// The environment, as it saves them now.
    Now,
    /// Another of its deployments, as it recorded them.
    Deployment(&'a DeploymentRow),
}

pub struct NewDeployment<'a> {
    pub trigger: Trigger,
    pub version: Version,
    pub telo: String,
    pub kernel: String,
    /// Resolved already, of a deployment that is repeated.
    pub runtime_json: Option<String>,
    pub provenance: Option<Provenance>,
    pub origin: Option<Origin>,
    pub source_deployment_id: Option<String>,
    pub values: ValuesOf<'a>,
    pub created_by: &'a Principal,
}

impl<'a> NewDeployment<'a> {
    /// What repeats the version, the runtime and the provenance of another deployment.
    pub fn repeating(
        source: &'a DeploymentRow,
        trigger: Trigger,
        values: ValuesOf<'a>,
        created_by: &'a Principal,
    ) -> Result<Self, Failure> {
        Ok(Self {
            trigger,
            version: serde_json::from_str(&source.version_json)?,
            telo: source.telo.clone(),
            kernel: source.kernel.clone(),
            runtime_json: source.runtime_json.clone(),
            provenance: parsed(source.provenance_json.as_deref())?,
            origin: None,
            source_deployment_id: Some(source.id.clone()),
            values,
            created_by,
        })
    }
}

impl NewDeployment<'_> {
    /// A source version as the archive built from it, which a promotion deploys; any other as it is.
    pub fn as_built(mut self) -> Self {
        if let Version::Source(source) = &self.version {
            if let Some(digest) = &source.archive {
                self.version = Version::Archive(ArchiveVersion { digest: digest.clone() });
            }
        }
        self
    }
}

/// The application archive a version runs, where it is known: an archive's, or the one a source was built into.
pub fn archive_digest_of(version: &Version) -> Option<String> {
    match version {
        Version::Archive(version) => Some(version.digest.clone()),
        Version::Source(version) => version.archive.clone(),
        _ => None,
    }
}

/// The source archive a version is built from.
pub fn source_digest_of(version: &Version) -> Option<String> {
    match version {
        Version::Source(version) => Some(version.digest.clone()),
        _ => None,
    }
}

/// Whether it repeats a deployment on its runtime while the closure that one ran is stored: nothing is
/// prepared again, so no archive is needed.
async fn repeats_stored_closure(tx: &Tx<'_>, deployment: &NewDeployment<'_>) -> Result<bool, Failure> {
    let (Some(source), Some(runtime)) = (&deployment.source_deployment_id, &deployment.runtime_json) else {
        return Ok(false);
    };
    let sql = "SELECT 1 AS found FROM deployments WHERE id = ? AND runtime_json = ? AND closure_key IN \
               (SELECT closure_key FROM closures)";
    tx.exists(sql, values![source, runtime]).await
}

/// Records a deployment of an environment, waiting for its turn. A queued one is replaced by it.
pub async fn record_deployment(
    tx: &Tx<'_>,
    keys: &DataKeys,
    environment: &EnvironmentRow,
    deployment: NewDeployment<'_>,
) -> Result<DeploymentRow, Failure> {
    takes_deployments(environment)?;
    if closed_by_user(environment) {
        // The new version opens the app, which the same deployment would not: the suspension ends with it.
        let sql = "UPDATE environments SET suspended = 0, suspended_reason = NULL, version = version + 1, \
                   updated_at = ? WHERE id = ?";
        tx.run(sql, values![tx.now, &environment.id]).await?;
        super::publication::publish_environment(tx, keys, &environment.id).await?;
    }
    if let Some(detail) = super::volumes::unheld_refusal(tx, environment).await? {
        return Err(Refusal::outcome(OutcomeCode::StorageUnavailable).detail(detail).into());
    }
    finish_queued(tx, &environment.id, DeploymentStatus::Superseded, "A newer deployment took its place.").await?;
    let archive_digest = archive_digest_of(&deployment.version);
    // A source not built yet is built from what the project holds; one built is deployed as its archive.
    if let (Some(digest), None) = (source_digest_of(&deployment.version), &archive_digest) {
        let named = values![&environment.project_id, &digest];
        if !tx.exists("SELECT 1 AS found FROM source_archives WHERE project_id = ? AND digest = ?", named).await? {
            return Err(version_unavailable("The source archive is no longer kept.").into());
        }
    }
    if let Some(digest) = &archive_digest {
        // Wanted from now on, whatever the collector is about to find.
        let named = values![&environment.project_id, digest];
        if !tx.exists("SELECT 1 AS found FROM archives WHERE project_id = ? AND digest = ?", named).await?
            && !repeats_stored_closure(tx, &deployment).await?
        {
            return Err(version_unavailable("The archive is no longer kept.").into());
        }
    }
    insert_deployment(tx, keys, environment, deployment, &environment.target_id, archive_digest).await
}

/// Records a deployment moving an environment to `target`, repeating what it runs there now with the values
/// recorded for it: a drain's. Nothing else of the environment's is running or queued.
pub async fn record_move(
    tx: &Tx<'_>,
    keys: &DataKeys,
    environment: &EnvironmentRow,
    current: &DeploymentRow,
    target: &str,
    created_by: &Principal,
) -> Result<DeploymentRow, Failure> {
    let deployment = NewDeployment::repeating(current, Trigger::Drain, ValuesOf::Deployment(current), created_by)?;
    let archive_digest = current.archive_digest.clone();
    insert_deployment(tx, keys, environment, deployment, target, archive_digest).await
}

async fn insert_deployment(
    tx: &Tx<'_>,
    keys: &DataKeys,
    environment: &EnvironmentRow,
    deployment: NewDeployment<'_>,
    target: &str,
    archive_digest: Option<String>,
) -> Result<DeploymentRow, Failure> {
    let (revision, size, seconds) = match &deployment.values {
        ValuesOf::Now => (
            environment.values_revision,
            (environment.cpu_millicores, environment.memory_mib),
            (environment.start_seconds, environment.drain_seconds, environment.stop_seconds),
        ),
        ValuesOf::Deployment(source) => (
            source.values_revision,
            (source.cpu_millicores, source.memory_mib),
            (source.start_seconds, source.drain_seconds, source.stop_seconds),
        ),
    };
    let row = DeploymentRow {
        id: new_id(IdKind::Deployment)?,
        environment_id: environment.id.clone(),
        project_id: environment.project_id.clone(),
        app_id: environment.app_id.clone(),
        target_id: target.to_owned(),
        sequence: environment.deployment_sequence + 1,
        trigger_name: deployment.trigger.as_str().to_owned(),
        status: DeploymentStatus::Queued.as_str().to_owned(),
        version_json: serde_json::to_string(&deployment.version)?,
        archive_digest,
        telo: deployment.telo,
        kernel: deployment.kernel,
        runtime_json: deployment.runtime_json,
        provenance_json: deployment.provenance.as_ref().map(serde_json::to_string).transpose()?,
        origin_json: deployment.origin.as_ref().map(serde_json::to_string).transpose()?,
        source_digest: source_digest_of(&deployment.version),
        runtime_digest: None,
        source_deployment_id: deployment.source_deployment_id,
        resolved_at: None,
        application_json: None,
        inputs_json: None,
        needs_json: None,
        ports_json: None,
        platform_json: None,
        closure_key: None,
        closure_digest: None,
        mounts_json: None,
        addresses_json: None,
        deployed_json: None,
        values_revision: revision,
        replicas: environment.replicas,
        cpu_millicores: size.0,
        memory_mib: size.1,
        start_seconds: seconds.0,
        drain_seconds: seconds.1,
        stop_seconds: seconds.2,
        error_json: None,
        event_sequence: 0,
        fencing_token: 0,
        worker: None,
        worker_until: None,
        status_at: tx.now,
        adopted: false,
        version_kept: true,
        created_by_json: serde_json::to_string(deployment.created_by)?,
        created_at: tx.now,
        started_at: None,
        finished_at: None,
    };
    insert(tx, &row, "").await?;
    let key = keys.open(tx, &environment.data_key_id).await?;
    match deployment.values {
        ValuesOf::Now => record_values(tx, &key, &environment.id, &row.id).await?,
        ValuesOf::Deployment(source) => copy_values(tx, &key, &source.id, &row.id).await?,
    }
    let latest = values![row.sequence, &row.id, &environment.id];
    tx.run("UPDATE environments SET deployment_sequence = ?, latest_deployment_id = ? WHERE id = ?", latest).await?;
    if deployment.trigger != Trigger::Drain {
        // Deployed where it is bound: nothing waits for another target to say it runs there.
        let sql = "UPDATE environments SET moved_named_target_id = NULL WHERE id = ?";
        tx.run(sql, values![&environment.id]).await?;
    }
    record_event(tx, &row.id, DeploymentStatus::Queued, "The deployment is waiting.", None).await?;
    tx.wake(DEPLOYMENTS_TOPIC);
    Ok(row)
}

pub fn environment_suspended() -> Refusal {
    Refusal::new(ProblemCode::EnvironmentSuspended).detail("The environment is suspended.")
}

/// A suspended environment takes no deployment, unless its user closed it.
pub fn takes_deployments(environment: &EnvironmentRow) -> Result<(), Refusal> {
    if environment.suspended && !closed_by_user(environment) {
        return Err(environment_suspended());
    }
    Ok(())
}

pub fn version_unavailable(detail: &str) -> Refusal {
    Refusal::new(ProblemCode::VersionUnavailable).detail(detail)
}

pub fn deployment_topic(deployment: &str) -> String {
    format!("deployment:{deployment}")
}

/// Appends an event to a deployment's log and hints its readers.
pub async fn record_event(
    tx: &Tx<'_>,
    deployment: &str,
    status: DeploymentStatus,
    message: &str,
    error: Option<&DeploymentError>,
) -> Result<(), Failure> {
    let next = "UPDATE deployments SET event_sequence = event_sequence + 1 WHERE id = ? RETURNING event_sequence";
    let row = tx.get(next, values![deployment]).await?;
    let sequence: i64 = match row {
        Some(mut row) => row.take("event_sequence")?,
        None => return Err(Failure::internal(format!("there is no deployment {deployment}"))),
    };
    let code = error.map(|error| error.code.clone());
    let detail = error.and_then(|error| error.detail.clone());
    tx.run(
        "INSERT INTO deployment_events (deployment_id, seq, recorded_at, status, message, code, detail) \
         VALUES (?, ?, ?, ?, ?, ?, ?)",
        values![deployment, sequence, tx.now, status.as_str(), message, code, detail],
    )
    .await?;
    tx.wake(deployment_topic(deployment));
    Ok(())
}

record! {
    pub struct EventRow of "deployment_events" {
        deployment_id: String,
        seq: i64,
        recorded_at: i64,
        status: String,
        message: String,
        code: Option<String>,
        detail: Option<String>,
    }
}

/// The events after one, oldest first, at most so many.
pub async fn events_after(tx: &Tx<'_>, deployment: &str, after: i64, at_most: i64) -> Result<Vec<EventRow>, Failure> {
    let rest = "WHERE deployment_id = ? AND seq > ? ORDER BY seq LIMIT ?";
    select(tx, rest, values![deployment, after, at_most]).await
}

pub fn event_view(row: EventRow) -> DeploymentEvent {
    DeploymentEvent {
        seq: row.seq,
        at: instant(row.recorded_at),
        status: DeploymentStatus::from(row.status.as_str()),
        message: row.message,
        code: row.code,
        detail: row.detail,
    }
}

/// Brings a deployment to another status that is no end.
pub async fn set_status(
    tx: &Tx<'_>,
    row: &DeploymentRow,
    status: DeploymentStatus,
    message: &str,
) -> Result<(), Failure> {
    let sql = "UPDATE deployments SET status = ?, status_at = ?, started_at = coalesce(started_at, ?), worker = NULL, \
               worker_until = NULL WHERE id = ?";
    tx.run(sql, values![status.as_str(), tx.now, tx.now, &row.id]).await?;
    record_event(tx, &row.id, status, message, None).await?;
    tx.wake(DEPLOYMENTS_TOPIC);
    Ok(())
}

/// Ends the environment's queued deployment, where there is one.
pub async fn finish_queued(
    tx: &Tx<'_>,
    environment: &str,
    status: DeploymentStatus,
    message: &str,
) -> Result<(), Failure> {
    finish_where(tx, "status = 'queued'", environment, status, message).await
}

/// Cancels every deployment of the environment that is not over.
pub async fn finish_unfinished(tx: &Tx<'_>, environment: &str, message: &str) -> Result<(), Failure> {
    finish_where(tx, "finished_at IS NULL", environment, DeploymentStatus::Canceled, message).await
}

async fn finish_where(
    tx: &Tx<'_>,
    condition: &str,
    environment: &str,
    status: DeploymentStatus,
    message: &str,
) -> Result<(), Failure> {
    let sql = format!("SELECT id FROM deployments WHERE environment_id = ? AND {condition}");
    for mut row in tx.all(&sql, values![environment]).await? {
        let id: String = row.take("id")?;
        finish(tx, &id, status.clone(), message, None).await?;
    }
    Ok(())
}

/// Ends a deployment: whoever works on it is fenced off.
pub async fn finish(
    tx: &Tx<'_>,
    id: &str,
    status: DeploymentStatus,
    message: &str,
    error: Option<&DeploymentError>,
) -> Result<(), Failure> {
    let finished = "UPDATE deployments SET status = ?, status_at = ?, finished_at = ?, error_json = ?, worker = NULL, \
                    worker_until = NULL, fencing_token = fencing_token + 1 WHERE id = ?";
    let error_json = error.map(serde_json::to_string).transpose()?;
    tx.run(finished, values![status.as_str(), tx.now, tx.now, error_json, id]).await?;
    let healthy = status == DeploymentStatus::Healthy;
    record_event(tx, id, status, message, error).await?;
    if !healthy {
        super::copy_moves::move_ended(tx, id).await?;
    }
    super::forwards::move_ended(tx, id, healthy).await?;
    tx.wake(DEPLOYMENTS_TOPIC);
    Ok(())
}

/// An outcome as a deployment's error, its sentence being the host's own.
pub fn outcome(code: OutcomeCode, detail: impl Into<String>) -> DeploymentError {
    DeploymentError {
        code: code.as_str().to_owned(),
        message: code.info().example.to_owned(),
        detail: Some(detail.into().chars().take(DETAIL_CHARACTERS).collect()),
        diagnostics: None,
    }
}

/// The telo and the kernel a deploy takes that names none: of the environment's latest deployment, else of
/// the app's.
pub async fn implied_runtime(tx: &Tx<'_>, environment: &EnvironmentRow) -> Result<Option<(String, String)>, Failure> {
    let row = match &environment.latest_deployment_id {
        Some(id) => select_one::<DeploymentRow>(tx, "WHERE id = ?", values![id]).await?,
        None => {
            let newest = "WHERE app_id = ? ORDER BY created_at DESC, id DESC LIMIT 1";
            select_one(tx, newest, values![&environment.app_id]).await?
        }
    };
    Ok(row.map(|row| (row.telo, row.kernel)))
}

/// What a deployment is told of its source, kept without credentials.
pub fn provenance_of(choice: ProvenanceChoice) -> Provenance {
    Provenance {
        repository: choice.repository.map(|url| without_credentials(&url)),
        commit: choice.commit,
        path: choice.path,
        dirty: choice.dirty.unwrap_or(false),
        git_ignored_files: choice.git_ignored_files,
    }
}

pub fn origin_of(choice: OriginChoice) -> Origin {
    Origin { address: choice.address, deployment_id: choice.deployment_id, stage: choice.stage }
}

pub fn parsed<T: serde::de::DeserializeOwned>(json: Option<&str>) -> Result<Option<T>, Failure> {
    Ok(json.map(serde_json::from_str).transpose()?)
}

/// Deployments as lists show them: with no `spec`.
pub async fn deployment_views(tx: &Tx<'_>, rows: &[DeploymentRow]) -> Result<Vec<Deployment>, Failure> {
    let targets = targets_by_id(tx, rows.iter().map(|row| &row.target_id)).await?;
    rows.iter().map(|row| deployment_view(row, targets.get(&row.target_id).map(placement_of))).collect()
}

/// A deployment with no `spec`, where it runs being `placement` (none for a target that is gone).
pub fn deployment_view(row: &DeploymentRow, placement: Option<Placement>) -> Result<Deployment, Failure> {
    Ok(Deployment {
        id: row.id.clone(),
        environment_id: row.environment_id.clone(),
        placement,
        trigger: Trigger::from(row.trigger_name.as_str()),
        status: DeploymentStatus::from(row.status.as_str()),
        version: serde_json::from_str(&row.version_json)?,
        runtime: parsed(row.runtime_json.as_deref())?,
        provenance: parsed(row.provenance_json.as_deref())?,
        origin: parsed(row.origin_json.as_deref())?,
        source_deployment_id: row.source_deployment_id.clone(),
        spec: None,
        error: parsed(row.error_json.as_deref())?,
        created_by: serde_json::from_str(&row.created_by_json)?,
        created_at: instant(row.created_at),
        started_at: instant_or_null(row.started_at),
        finished_at: instant_or_null(row.finished_at),
    })
}

pub fn deployment_summary(row: &DeploymentRow) -> Result<DeploymentSummary, Failure> {
    let view = deployment_view(row, None)?;
    Ok(DeploymentSummary {
        id: view.id,
        trigger: view.trigger,
        status: view.status,
        version: view.version,
        runtime: view.runtime,
        provenance: view.provenance,
        error_code: view.error.map(|error| error.code),
        created_at: view.created_at,
        finished_at: view.finished_at,
    })
}

/// A deployment with what it holds, once its version and runtime are found.
pub async fn deployment_with_spec(tx: &Tx<'_>, keys: &DataKeys, row: &DeploymentRow) -> Result<Deployment, Failure> {
    let mut view = deployment_views(tx, std::slice::from_ref(row))
        .await?
        .pop()
        .ok_or_else(|| Failure::internal("a deployment has no view"))?;
    if row.resolved_at.is_some() {
        view.spec = Some(spec_of(tx, keys, row).await?);
    }
    Ok(view)
}

async fn spec_of(tx: &Tx<'_>, keys: &DataKeys, row: &DeploymentRow) -> Result<DeploymentSpec, Failure> {
    let environment = environment_by_id(tx, &row.environment_id).await?;
    let key = keys.open(tx, &environment.data_key_id).await?;
    let of = || -> Vec<Value> { values![&row.id] };
    let recorded: Vec<RecordedVariableRow> = select(tx, "WHERE deployment_id = ? ORDER BY name", of()).await?;
    let mut variables = Vec::with_capacity(recorded.len());
    for variable in recorded {
        let value = match &variable.sealed_value {
            Some(sealed) if !variable.secret => {
                Some(key.unseal(sealed, &recorded_variable_field(&row.id, &variable.name))?)
            }
            _ => None,
        };
        variables.push(DeploymentSpecVariable { name: variable.name, secret: variable.secret, value });
    }
    let mut needs = Vec::new();
    for need in select::<RecordedNeedRow>(tx, "WHERE deployment_id = ? ORDER BY need", of()).await? {
        needs.push(DeploymentSpecNeed { fields: serde_json::from_str(&need.fields_json)?, need: need.need });
    }
    Ok(DeploymentSpec {
        application: parsed(row.application_json.as_deref())?,
        inputs: parsed(row.inputs_json.as_deref())?,
        needs_report: parsed(row.needs_json.as_deref())?,
        variables,
        needs,
        values_revision: row.values_revision,
        replicas: row.replicas,
        cpu_millicores: row.cpu_millicores,
        memory_mib: row.memory_mib,
        ports: parsed(row.ports_json.as_deref())?.unwrap_or_default(),
        closure: row.closure_digest.clone(),
    })
}
