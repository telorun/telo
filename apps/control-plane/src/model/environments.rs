//! One app in one stage. No Node twin.

use std::collections::{BTreeMap, BTreeSet};

use telo_agent_protocol::{
    AbsentEnvironment, AbsentVolume, DesiredEnvironment, DesiredVolume, EnvironmentState, ObservedEnvironment,
};
use telorun_deploy_protocol::shapes::{
    Environment, EnvironmentHealth, EnvironmentScaleStatus, EnvironmentSuspendedReason, Timeouts,
};
use telorun_deploy_protocol::{IdKind, ProblemCode};
use telorun_secret_seed::{encode_secret_seed, SecretSeed};

use super::addresses::GivenAddress;
use super::deployments::finish_unfinished;
use super::desired_items::{drop_item, put_item, Item, ItemKind};
use super::placements::{defaults_of, limits_of, placement_of, storage_of, DRAIN_SECONDS, START_SECONDS, STOP_SECONDS};
use super::publication::publish_environment;
use super::retention::{contents_of, drop_contents};
use super::rows::{AppRow, EnvironmentRow, StageRow, TargetRow};
use super::slugs::{label_of, label_random};
use super::stages::targets_by_id;
use super::values::configuration_changes;
use crate::bounds::{AGENT_CONNECTED, RESTORABLE};
use crate::error::Failure;
use crate::instants::{instant, instant_or_null};
use crate::protocol::refusal::Refusal;
use crate::random::{new_id, random};
use crate::sealing::data_keys::{DataKeys, SealedField};
use crate::store::records::{by_id, insert, select, select_one};
use crate::store::{placeholders, texts, Tx, Value};
use crate::values;

/// Where an environment's secret seed is sealed.
pub fn seed_field(environment: &str) -> SealedField {
    SealedField { of: "environment", id: environment.to_owned(), field: "seed" }
}

/// What a request asks for of a new environment.
#[derive(Debug, Clone, Copy, Default)]
pub struct Size {
    pub replicas: Option<i64>,
    pub cpu_millicores: Option<i64>,
    pub memory_mib: Option<i64>,
}

/// Puts an app into a stage: a label, a seed and a data key of its own, and nothing of one that was there
/// before.
pub async fn insert_environment(
    tx: &Tx<'_>,
    keys: &DataKeys,
    app: &AppRow,
    stage: &StageRow,
    target: &TargetRow,
    size: Size,
) -> Result<EnvironmentRow, Failure> {
    let id = new_id(IdKind::Environment)?;
    let defaults = defaults_of(&limits_of(target)?);
    let key = keys.create(tx).await?;
    let seed: SecretSeed = random()?;
    let row = EnvironmentRow {
        project_id: app.project_id.clone(),
        app_id: app.id.clone(),
        stage_id: stage.id.clone(),
        target_id: target.id.clone(),
        label: new_label(tx, &app.slug, &stage.slug).await?,
        base_domain: None,
        moved_from_target_id: None,
        moved_at: None,
        data_key_id: key.id.clone(),
        sealed_seed: key.seal(&encode_secret_seed(&seed), &seed_field(&id))?,
        id,
        replicas: size.replicas.unwrap_or(defaults.replicas),
        cpu_millicores: size.cpu_millicores.unwrap_or(defaults.cpu_millicores),
        memory_mib: size.memory_mib.unwrap_or(defaults.memory_mib),
        start_seconds: START_SECONDS,
        drain_seconds: DRAIN_SECONDS,
        stop_seconds: STOP_SECONDS,
        suspended: false,
        suspended_reason: None,
        values_revision: 0,
        deployment_sequence: 0,
        current_deployment_id: None,
        latest_deployment_id: None,
        desired_generation: 0,
        address_change_by_json: None,
        address_error_json: None,
        health: EnvironmentHealth::Unknown.as_str().to_owned(),
        health_checked_at: None,
        ready_replicas: None,
        scale_status: EnvironmentScaleStatus::Applied.as_str().to_owned(),
        scale_error_code: None,
        awaiting_adoption: false,
        adoption_refusal_json: None,
        moved_named_target_id: None,
        generation_floor: None,
        deleted_at: None,
        deleted_with_app: false,
        restorable_until: None,
        version: 1,
        created_at: tx.now,
        updated_at: tx.now,
    };
    insert(tx, &row, "").await?;
    Ok(row)
}

/// A label never given before: those of destroyed environments are kept too.
async fn new_label(tx: &Tx<'_>, app_slug: &str, stage_slug: &str) -> Result<String, Failure> {
    loop {
        let label = label_of(app_slug, stage_slug, &label_random()?);
        let sql = "INSERT INTO labels (label, created_at) VALUES (?, ?) ON CONFLICT (label) DO NOTHING";
        if tx.run(sql, values![&label, tx.now]).await? == 1 {
            return Ok(label);
        }
    }
}

pub async fn environments_where(tx: &Tx<'_>, rest: &str, values: Vec<Value>) -> Result<Vec<EnvironmentRow>, Failure> {
    select(tx, rest, values).await
}

/// The environments of a stage or a project (`column` is `stage_id` or `project_id`) that stand in the way of
/// removing it: not deleted, and given a deployment at least once. One that never had one goes with it.
pub async fn blocking_removal(tx: &Tx<'_>, column: &'static str, id: &str) -> Result<Vec<String>, Failure> {
    let sql = format!(
        "SELECT id FROM environments WHERE {column} = ? AND deleted_at IS NULL AND EXISTS \
         (SELECT 1 FROM deployments WHERE deployments.environment_id = environments.id) ORDER BY id"
    );
    let mut ids = Vec::new();
    for mut row in tx.all(&sql, values![id]).await? {
        ids.push(row.take("id")?);
    }
    Ok(ids)
}

pub async fn live_environment(tx: &Tx<'_>, app: &str, stage: &str) -> Result<Option<EnvironmentRow>, Failure> {
    select_one(tx, "WHERE app_id = ? AND stage_id = ? AND deleted_at IS NULL", values![app, stage]).await
}

pub async fn environment_by_id(tx: &Tx<'_>, id: &str) -> Result<EnvironmentRow, Failure> {
    by_id(tx, id).await?.ok_or_else(|| Failure::internal(format!("there is no environment {id}")))
}

/// Stops an environment and keeps what it holds for 30 days.
pub async fn delete_environment(
    tx: &Tx<'_>,
    keys: &DataKeys,
    row: &EnvironmentRow,
    with_app: bool,
) -> Result<(), Failure> {
    finish_unfinished(tx, &row.id, "The environment was deleted.").await?;
    tx.run(
        "UPDATE environments SET deleted_at = ?, deleted_with_app = ?, restorable_until = ?, \
         address_change_by_json = NULL, version = version + 1, updated_at = ? WHERE id = ?",
        values![tx.now, with_app, tx.now + RESTORABLE, tx.now, &row.id],
    )
    .await?;
    // Its addresses and domains are released at once.
    for table in ["address_assignments", "address_ports", "domains", "log_tails"] {
        tx.run(&format!("DELETE FROM {table} WHERE environment_id = ?"), values![&row.id]).await?;
    }
    let of_environment = "DELETE FROM deployment_seals WHERE deployment_id IN \
                          (SELECT id FROM deployments WHERE environment_id = ?)";
    tx.run(of_environment, values![&row.id]).await?;
    publish_environment(tx, keys, &row.id).await
}

/// Destroys an environment's values, history and key, and the content it alone named. Its target is told to
/// destroy the rest.
pub async fn destroy_environment(tx: &Tx<'_>, row: &EnvironmentRow) -> Result<(), Failure> {
    let named = contents_of(tx, &row.id).await?;
    let known = row.desired_generation > 0;
    let sql = "SELECT id, generation FROM volumes WHERE environment_id = ? ORDER BY id";
    for mut volume in tx.all(sql, values![&row.id]).await? {
        let (id, generation): (String, i64) = (volume.take("id")?, volume.take("generation")?);
        super::copy_moves::volume_gone(tx, &id).await?;
        // They go with their environment where it is bound; any other target holding one, a copy's other side, is
        // sent it absent.
        let held =
            "SELECT target_id FROM desired_items WHERE kind = 'volume' AND id = ? AND listed = 1 ORDER BY target_id";
        for mut holder in tx.all(held, values![&id]).await? {
            let target: String = holder.take("target_id")?;
            if target == row.target_id {
                drop_item(tx, &target, ItemKind::Volume, &id).await?;
                continue;
            }
            let item = Item { target: &target, kind: ItemKind::Volume, id: &id };
            let absent = AbsentVolume { volume_id: id.clone(), generation: 1 };
            put_item(tx, &item, false, &DesiredVolume::Absent(absent), generation).await?;
        }
    }
    tx.run("DELETE FROM volumes WHERE environment_id = ?", values![&row.id]).await?;
    for forward in super::forwards::forwards_of(tx, &row.id).await? {
        super::forwards::remove(tx, &forward.target_id, &row.id).await?;
    }
    tx.run("DELETE FROM environments WHERE id = ?", values![&row.id]).await?;
    tx.run("DELETE FROM data_keys WHERE id = ?", values![&row.data_key_id]).await?;
    for mut tail in tx
        .all(
            "SELECT id FROM desired_items WHERE target_id = ? AND kind = 'log_tail' AND listed = 1 AND id NOT IN \
                            (SELECT id FROM log_tails)",
            values![&row.target_id],
        )
        .await?
    {
        let id: String = tail.take("id")?;
        drop_item(tx, &row.target_id, ItemKind::LogTail, &id).await?;
    }
    if known {
        let absent =
            AbsentEnvironment { environment_id: row.id.clone(), generation: 1, purge: true, moved_to_target_id: None };
        let item = Item { target: &row.target_id, kind: ItemKind::Environment, id: &row.id };
        put_item(tx, &item, false, &DesiredEnvironment::Absent(absent), row.desired_generation).await?;
    }
    drop_contents(tx, &row.project_id, named).await
}

/// Why an environment is suspended, as `Environment.suspendedReason` says it.
pub const SUSPENDED_REQUESTED: &str = "requested";
pub const SUSPENDED_FINISHED: &str = "finished";

/// Whether it is suspended because its app ended by itself and its user closed it.
pub fn closed_by_user(environment: &EnvironmentRow) -> bool {
    environment.suspended && environment.suspended_reason.as_deref() == Some(SUSPENDED_FINISHED)
}

/// Whether its target last reported what the environment serves as `finished`: its app ended by itself and is
/// started again only as another deployment.
pub async fn reported_finished(tx: &Tx<'_>, environment: &EnvironmentRow) -> Result<bool, Failure> {
    let sql = "SELECT observed_json FROM environment_observations WHERE environment_id = ?";
    let Some(mut row) = tx.get(sql, values![&environment.id]).await? else { return Ok(false) };
    let observed: ObservedEnvironment = serde_json::from_str(&row.take::<String>("observed_json")?)?;
    let serving = observed.serving.as_ref().map(|serving| serving.deployment_id.as_str());
    Ok(observed.state == EnvironmentState::Finished && serving == environment.current_deployment_id.as_deref())
}

/// Brings a deleted environment back, suspended.
pub async fn restore_environment(tx: &Tx<'_>, keys: &DataKeys, row: &EnvironmentRow) -> Result<(), Failure> {
    if let Some(taken) = live_environment(tx, &row.app_id, &row.stage_id).await? {
        let refusal = Refusal::new(ProblemCode::EnvironmentExists).detail("The app is in that stage again.");
        return Err(refusal.with("environmentIds", vec![taken.id]).into());
    }
    tx.run(
        "UPDATE environments SET deleted_at = NULL, deleted_with_app = 0, restorable_until = NULL, suspended = 1, \
         suspended_reason = 'restored', version = version + 1, updated_at = ? WHERE id = ?",
        values![tx.now, &row.id],
    )
    .await?;
    // A volume kept for a copy elsewhere since a restore is its target's word now: gone once its target let go.
    let sql = "DELETE FROM volumes WHERE environment_id = ? AND unheld_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM \
               desired_items d WHERE d.kind = 'volume' AND d.id = volumes.id AND d.listed = 1)";
    tx.run(sql, values![&row.id]).await?;
    tx.run("UPDATE volumes SET unheld_at = NULL WHERE environment_id = ?", values![&row.id]).await?;
    publish_environment(tx, keys, &row.id).await
}

pub async fn environment_view(tx: &Tx<'_>, row: &EnvironmentRow) -> Result<Environment, Failure> {
    let view = environment_views(tx, std::slice::from_ref(row)).await?.pop();
    view.ok_or_else(|| Failure::internal("an environment has no view"))
}

pub async fn environment_views(tx: &Tx<'_>, rows: &[EnvironmentRow]) -> Result<Vec<Environment>, Failure> {
    if rows.is_empty() {
        return Ok(Vec::new());
    }
    let mut stage_ids: Vec<&String> = rows.iter().map(|row| &row.stage_id).collect();
    stage_ids.sort();
    stage_ids.dedup();
    let sql = format!("SELECT id FROM stages WHERE protected = 1 AND id IN {}", placeholders(stage_ids.len()));
    let mut protected = Vec::new();
    for mut row in tx.all(&sql, texts(stage_ids)).await? {
        protected.push(row.take::<String>("id")?);
    }
    let targets = targets_by_id(tx, rows.iter().map(|row| &row.target_id)).await?;
    let mut changes = configuration_changes(tx, rows).await?;
    let urls = main_urls(tx, rows).await?;
    let connected = connected_targets(tx, rows.iter().map(|row| &row.target_id)).await?;
    let mut views = Vec::with_capacity(rows.len());
    for row in rows {
        let target = targets.get(&row.target_id);
        let target = target.ok_or_else(|| Failure::internal("an environment's target is not there"))?;
        views.push(Environment {
            id: row.id.clone(),
            project_id: row.project_id.clone(),
            app_id: row.app_id.clone(),
            stage_id: row.stage_id.clone(),
            protected: protected.contains(&row.stage_id),
            placement: placement_of(target),
            limits: limits_of(target)?,
            storage: storage_of(target)?,
            label: Some(row.label.clone()),
            url: urls.get(&row.id).cloned(),
            replicas: row.replicas,
            ready_replicas: row.ready_replicas,
            cpu_millicores: row.cpu_millicores,
            memory_mib: row.memory_mib,
            timeouts: Some(Timeouts {
                start_seconds: row.start_seconds,
                drain_seconds: row.drain_seconds,
                stop_seconds: row.stop_seconds,
            }),
            suspended: row.suspended,
            suspended_reason: row.suspended_reason.as_deref().map(EnvironmentSuspendedReason::from),
            // What was last seen says nothing once nobody looks.
            health: match connected.contains(&row.target_id) {
                true => EnvironmentHealth::from(row.health.as_str()),
                false => EnvironmentHealth::Unknown,
            },
            health_checked_at: instant_or_null(row.health_checked_at),
            scale_status: EnvironmentScaleStatus::from(row.scale_status.as_str()),
            scale_error_code: row.scale_error_code.clone(),
            current_deployment_id: row.current_deployment_id.clone(),
            latest_deployment_id: row.latest_deployment_id.clone(),
            configuration_changed: changes.remove(&row.id),
            deleted_at: instant_or_null(row.deleted_at),
            restorable_until: instant_or_null(row.restorable_until),
            version: row.version,
            created_at: instant(row.created_at),
            updated_at: instant(row.updated_at),
        });
    }
    Ok(views)
}

/// The main public address of each environment, as what runs was given it.
async fn main_urls(tx: &Tx<'_>, rows: &[EnvironmentRow]) -> Result<BTreeMap<String, String>, Failure> {
    let currents: Vec<&String> = rows.iter().filter_map(|row| row.current_deployment_id.as_ref()).collect();
    let mut urls = BTreeMap::new();
    if currents.is_empty() {
        return Ok(urls);
    }
    let sql =
        format!("SELECT environment_id, addresses_json FROM deployments WHERE id IN {}", placeholders(currents.len()));
    for mut row in tx.all(&sql, texts(currents)).await? {
        let json: Option<String> = row.take("addresses_json")?;
        let addresses: Vec<GivenAddress> = json.as_deref().map(serde_json::from_str).transpose()?.unwrap_or_default();
        if let Some(main) = addresses.into_iter().find(|address| address.primary) {
            urls.insert(row.take("environment_id")?, main.value);
        }
    }
    Ok(urls)
}

/// The targets whose agent was heard from lately.
async fn connected_targets<'a>(
    tx: &Tx<'_>,
    ids: impl IntoIterator<Item = &'a String>,
) -> Result<BTreeSet<String>, Failure> {
    let ids: Vec<&String> = ids.into_iter().collect();
    let sql = format!(
        "SELECT target_id FROM agents WHERE coalesce(last_seen_at, enrolled_at) > ? AND target_id IN {}",
        placeholders(ids.len())
    );
    let mut values = values![tx.now - AGENT_CONNECTED];
    values.extend(texts(ids));
    tx.all(&sql, values).await?.into_iter().map(|mut row| row.take("target_id")).collect()
}
