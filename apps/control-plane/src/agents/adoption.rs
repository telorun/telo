//! What an agent runs that the store does not know, after the store was restored from a backup: recorded as
//! it is, values included, with nothing rolled back. No Node twin.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use telo_agent_protocol::{
    EnvironmentState, HeldDeployment, HeldEnvironment, HeldFor, ObservedEnvironment, ObservedVolume, RouteAddress,
    RouteUse, VariableSource,
};
use telorun_deploy_protocol::shapes::{DeploymentSpecPort, DeploymentStatus, VolumeState};

use crate::engine::apply::spec_port;
use crate::engine::steps::version_of_prepared;
use crate::error::Failure;
use crate::host::Host;
use crate::identity::audit::{audit, Audited};
use crate::identity::caller::{system, Origin};
use crate::model::addresses::GivenAddress;
use crate::model::application::Application;
use crate::model::deployments::{finish, record_event};
use crate::model::desired_items::{put_item, Item, ItemKind};
use crate::model::drains::place_adopted;
use crate::model::environments::{delete_environment, environment_by_id, seed_field, SUSPENDED_REQUESTED};
use crate::model::publication::{need_variables, publish_environment, publish_volume, RecordedMount, SEED_VARIABLE};
use crate::model::rows::{ClosureRow, DeploymentRow, EnvironmentRow, VolumeRow};
use crate::model::values::{
    need_field, need_fingerprint, recorded_need_field, recorded_variable_field, settle_adoption, variable_field,
    variable_fingerprint, NeedRow, RecordedNeedRow, RecordedVariableRow, ValueKind, VariableRow,
};
use crate::sealing::data_keys::{DataKey, DataKeys};
use crate::sealing::sealing_key::sealing_key_pair;
use crate::store::records::{by_id, insert, select, select_one};
use crate::store::Tx;
use crate::values;

/// Something a machine runs or holds that belongs to nothing here.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Orphan {
    /// `environment` or `volume`.
    pub kind: String,
    pub id: String,
    /// What its names say it was, or the environment a volume was of.
    pub of: String,
    /// Why one that belongs to something here is not taken as it runs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub why: Option<String>,
}

impl Orphan {
    pub fn volume(observed: &ObservedVolume) -> Self {
        Self {
            kind: "volume".to_owned(),
            id: observed.volume_id.clone(),
            of: observed.environment_id.clone().unwrap_or_default(),
            why: None,
        }
    }

    fn environment(observed: &ObservedEnvironment) -> Self {
        let names = &observed.names;
        Self {
            kind: "environment".to_owned(),
            id: observed.environment_id.clone(),
            of: format!("{} · {} · {}", names.project, names.app, names.stage),
            why: None,
        }
    }

    fn refused(observed: &ObservedEnvironment, why: String) -> Self {
        Self { why: Some(why), ..Self::environment(observed) }
    }

    pub fn message(&self) -> String {
        if let Some(why) = &self.why {
            return format!(
                "The {} {} ({}) runs a deployment on this target that the control plane cannot take as it runs: \
                 {why}. It is left as it is until it is deployed again or removed there.",
                self.kind, self.id, self.of
            );
        }
        format!(
            "The {} {} ({}) is on this target and belongs to nothing the control plane knows. It is left as it is until \
             someone removes it there.",
            self.kind, self.id, self.of
        )
    }
}

/// The report that carried an item, which every row it writes records.
#[derive(Debug, Clone, Copy)]
pub struct Carried<'a> {
    pub run: &'a str,
    pub sequence: i64,
}

/// Records what a target's agent holds that nothing here accounts for, as the report carrying it says.
pub async fn keep_orphan(tx: &Tx<'_>, target: &str, orphan: &Orphan, carried: Carried<'_>) -> Result<(), Failure> {
    let sql = "INSERT INTO orphans (target_id, kind, id, of_names, why, observed_run, observed_sequence) \
               VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (target_id, kind, id) DO UPDATE SET \
               of_names = excluded.of_names, why = excluded.why, observed_run = excluded.observed_run, \
               observed_sequence = excluded.observed_sequence";
    let row = values![target, &orphan.kind, &orphan.id, &orphan.of, &orphan.why, carried.run, carried.sequence];
    tx.run(sql, row).await?;
    Ok(())
}

/// Records a volume a target holds that is bound to another, with what it said of it: a restore older than a move
/// judges it with the environment it is of.
pub async fn keep_held_volume(
    tx: &Tx<'_>,
    target: &str,
    observed: &ObservedVolume,
    carried: Carried<'_>,
) -> Result<(), Failure> {
    keep_orphan(tx, target, &Orphan::volume(observed), carried).await?;
    let held = json!({ "generation": observed.generation, "state": observed.state.as_str(), "copy": observed.copy });
    let sql = "UPDATE orphans SET held_json = ? WHERE target_id = ? AND kind = 'volume' AND id = ?";
    tx.run(sql, values![held.to_string(), target, &observed.volume_id]).await?;
    Ok(())
}

/// What a restore older than a move decides of the volumes an environment mounts where another target holds it.
enum Judged {
    /// It is the reporting target's, with these volumes and the generations it holds them at.
    Moves(Vec<(String, i64)>),
    /// It stays where it is bound; what the reporting target holds of it goes, or comes back first.
    Stays,
    /// Not before the reporting target said what it holds of each, or its deployment is over.
    Undecided,
}

/// The volumes an environment held on `target` mounts, as `target` reported them: received there with nothing
/// started, it stays on `source`, serving on its data as it stopped; started there, or failed with every round
/// received whole, what `target` holds is copied back first; serving, it moves there with them; a deployment still
/// on its way decides nothing yet.
async fn judge_volumes(
    tx: &Tx<'_>,
    host: &Host,
    target: &str,
    source: &str,
    environment: &EnvironmentRow,
    held: &telo_agent_protocol::HeldEnvironment,
    observed: &ObservedEnvironment,
) -> Result<Judged, Failure> {
    use telo_agent_protocol::DeploymentProgress;
    if held.volume_ids.is_empty() {
        return Ok(Judged::Moves(Vec::new()));
    }
    let status = observed.deployment.as_ref().map(|deployment| deployment.status.clone());
    let started = !observed.instances.is_empty() || observed.serving.is_some();
    let mut volumes = Vec::new();
    let (mut incomplete, mut copies) = (false, Vec::new());
    for volume in &held.volume_ids {
        let Some(said) = held_volume(tx, target, volume).await? else { return Ok(Judged::Undecided) };
        let generation = said["generation"].as_i64().unwrap_or(0);
        let copy = &said["copy"];
        // Received there with nothing started means nothing that mounts it started there; but a failed rollout ends
        // what it started, so of one every round was received whole by, the last may have been the final one.
        let failed_whole = status == Some(DeploymentProgress::Failed) && copy_complete(copy);
        if copy.is_object() && copy["sentChunk"].is_null() && !started && !failed_whole {
            incomplete = true;
        }
        if copy.is_object() {
            copies.push((volume.clone(), copy.clone()));
        }
        volumes.push((volume.clone(), generation));
    }
    // A copy not completed there means nothing started there: decided at once. Otherwise a deployment on its way
    // is waited for.
    if !incomplete && matches!(status, Some(DeploymentProgress::Applying | DeploymentProgress::Progressing)) {
        return Ok(Judged::Undecided);
    }
    let failed = status == Some(DeploymentProgress::Failed) && observed.serving.is_none();
    if !incomplete && !failed {
        return Ok(Judged::Moves(volumes));
    }
    // It stays where it is bound; the reporting target lets go of what it holds of it, once copied back.
    let sql = "UPDATE environments SET moved_named_target_id = NULL WHERE id = ?";
    tx.run(sql, values![&environment.id]).await?;
    let generation = i64::try_from(observed.generation).unwrap_or(i64::MAX - 1);
    let absent = telo_agent_protocol::AbsentEnvironment {
        environment_id: environment.id.clone(),
        generation: 1,
        purge: false,
        moved_to_target_id: Some(source.to_owned()),
    };
    let item = Item { target, kind: ItemKind::Environment, id: &environment.id };
    put_item(tx, &item, false, &telo_agent_protocol::DesiredEnvironment::Absent(absent), generation).await?;
    let deployment = held.deployment.as_ref().map(|deployment| deployment.id.clone());
    if !incomplete && !copies.is_empty() {
        crate::model::copy_moves::copy_back_after_restore(tx, environment, deployment.as_deref(), target, &copies)
            .await?;
    } else {
        for (volume, generation) in &volumes {
            let item = Item { target, kind: ItemKind::Volume, id: volume };
            let absent = telo_agent_protocol::AbsentVolume { volume_id: volume.clone(), generation: 1 };
            put_item(tx, &item, false, &telo_agent_protocol::DesiredVolume::Absent(absent), *generation).await?;
            forget_orphan(tx, target, "volume", volume).await?;
        }
    }
    forget_orphan(tx, target, "environment", &environment.id).await?;
    publish_environment(tx, &host.keys, &environment.id).await?;
    Ok(Judged::Stays)
}

/// A volume an environment adopted elsewhere mounts: bound where it is held, above the generation held there.
async fn bind_held_volume(tx: &Tx<'_>, target: &str, volume: &str, generation: i64) -> Result<(), Failure> {
    let Some(row) = by_id::<VolumeRow>(tx, volume).await? else { return Ok(()) };
    tx.run(
        "UPDATE volumes SET target_id = ?, generation = ?, state = 'pending', capacity_mib = NULL, directory = NULL, \
         observed_run = NULL, observed_sequence = NULL, unheld_at = NULL, updated_at = ? WHERE id = ?",
        values![target, row.generation.max(generation), tx.now, volume],
    )
    .await?;
    forget_orphan(tx, target, "volume", volume).await?;
    let bound = by_id::<VolumeRow>(tx, volume).await?.ok_or_else(|| Failure::internal("a volume went"))?;
    publish_volume(tx, &bound, true).await
}

/// A volume its bound target's agent deleted after the backup: it is never sent there present again, nothing mounts
/// it, and its row is kept, `failing`, until it is adopted where another target holds it with its environment, no
/// deployment its target runs mounts it, its environment is deleted, or it is deleted. One of an environment deleted
/// here is bound where its only complete copy is, once a target said it holds one.
pub async fn absent_ahead(tx: &Tx<'_>, keys: &DataKeys, row: &VolumeRow, generation: i64) -> Result<(), Failure> {
    let raised = row.generation.max(generation + 1);
    let sql = "UPDATE volumes SET generation = ?, state = 'failing', capacity_mib = NULL, directory = NULL, \
               unheld_at = coalesce(unheld_at, ?), updated_at = ? WHERE id = ?";
    tx.run(sql, values![raised, tx.now, tx.now, &row.id]).await?;
    let unheld_at = Some(row.unheld_at.unwrap_or(tx.now));
    let raised = VolumeRow { generation: raised, state: "failing".into(), unheld_at, ..row.clone() };
    publish_volume(tx, &raised, false).await?;
    follow_only_copy(tx, keys, &row.id).await
}

/// A volume its target let go of: gone where it is bound to that target, unless its target said after a restore it
/// holds none of it, which only adoption, a deployment not mounting it, its environment's end or a deletion settles.
pub async fn let_go_volume(tx: &Tx<'_>, target: &str, volume: &str) -> Result<(), Failure> {
    let sql = "DELETE FROM volumes WHERE id = ? AND target_id = ? AND unheld_at IS NULL";
    tx.run(sql, values![volume, target]).await?;
    Ok(())
}

/// An environment its bound target runs, after a restore, with a deployment mounting `mounted`: a volume its target
/// said it holds none of and that deployment does not mount is gone.
pub async fn mounted_no_more(
    tx: &Tx<'_>,
    environment: &EnvironmentRow,
    target: &str,
    mounted: &[String],
) -> Result<(), Failure> {
    if environment.target_id != target {
        return Ok(());
    }
    let rest = "WHERE environment_id = ? AND target_id = ? AND unheld_at IS NOT NULL ORDER BY id";
    for volume in select::<VolumeRow>(tx, rest, values![&environment.id, target]).await? {
        if !mounted.contains(&volume.id) {
            tracing::info!(volume = volume.id, "a volume its target holds none of is mounted no more");
            tx.run("DELETE FROM volumes WHERE id = ?", values![&volume.id]).await?;
        }
    }
    Ok(())
}

/// A volume of an environment deleted here, which its bound target holds none of: bound where its only complete
/// copy is, and the environment with it once none of its volumes is left where it was bound. Where no copy, or more
/// than one, is complete, what each target holds of it is nobody's.
pub async fn follow_only_copy(tx: &Tx<'_>, keys: &DataKeys, volume: &str) -> Result<(), Failure> {
    let Some(row) = by_id::<VolumeRow>(tx, volume).await?.filter(|row| row.unheld_at.is_some()) else {
        return Ok(());
    };
    let environment: Option<EnvironmentRow> = by_id(tx, &row.environment_id).await?;
    let Some(environment) = environment.filter(|environment| environment.deleted_at.is_some()) else {
        return Ok(());
    };
    let sql = "SELECT target_id, held_json FROM orphans WHERE kind = 'volume' AND id = ? AND target_id <> ? \
               AND held_json IS NOT NULL ORDER BY target_id";
    let mut held = Vec::new();
    for mut found in tx.all(sql, values![volume, &row.target_id]).await? {
        let (target, said): (String, String) = (found.take("target_id")?, found.take("held_json")?);
        held.push((target, serde_json::from_str::<Value>(&said)?));
    }
    if held.is_empty() {
        return Ok(());
    }
    let complete: Vec<(&String, i64)> = held
        .iter()
        .filter(|(_, said)| said["state"] != "absent" && copy_complete(&said["copy"]))
        .map(|(target, said)| (target, said["generation"].as_i64().unwrap_or(0)))
        .collect();
    let [(target, generation)] = complete.as_slice() else {
        tx.run("UPDATE orphans SET held_json = NULL WHERE kind = 'volume' AND id = ?", values![volume]).await?;
        return Ok(());
    };
    bind_held_volume(tx, target, volume, *generation).await?;
    let left = "SELECT 1 AS found FROM volumes WHERE environment_id = ? AND target_id = ?";
    if !tx.exists(left, values![&environment.id, &environment.target_id]).await? {
        place_adopted(tx, &environment.id, &environment.target_id, target).await?;
        publish_environment(tx, keys, &environment.id).await?;
    }
    Ok(())
}

/// Whether what a target holds of a volume is whole: no copy on its way there, or a round it received whole.
fn copy_complete(copy: &Value) -> bool {
    copy.is_null() || (copy["sentChunk"].is_null() && copy["complete"] == true)
}

/// A volume its bound target holds: of an environment deleted here, what another target holds of it is nobody's.
pub async fn held_where_bound(tx: &Tx<'_>, row: &VolumeRow) -> Result<(), Failure> {
    let sql = "UPDATE orphans SET held_json = NULL WHERE kind = 'volume' AND id = ? AND target_id <> ? \
               AND held_json IS NOT NULL AND EXISTS (SELECT 1 FROM environments e WHERE e.id = ? \
               AND e.deleted_at IS NOT NULL)";
    tx.run(sql, values![&row.id, &row.target_id, &row.environment_id]).await?;
    Ok(())
}

/// What a target said it holds of a volume bound to another: its generation, whether it holds it, and its copy.
async fn held_volume(tx: &Tx<'_>, target: &str, volume: &str) -> Result<Option<serde_json::Value>, Failure> {
    let sql = "SELECT held_json FROM orphans WHERE target_id = ? AND kind = 'volume' AND id = ?";
    let Some(mut row) = tx.get(sql, values![target, volume]).await? else { return Ok(None) };
    let held: Option<String> = row.take("held_json")?;
    Ok(held.map(|held| serde_json::from_str(&held)).transpose()?)
}

/// Something of a target's that is accounted for now.
pub async fn forget_orphan(tx: &Tx<'_>, target: &str, kind: &str, id: &str) -> Result<(), Failure> {
    tx.run("DELETE FROM orphans WHERE target_id = ? AND kind = ? AND id = ?", values![target, kind, id]).await?;
    Ok(())
}

/// Whether a volume is of an environment that is being destroyed, so that it is nobody's for a moment.
pub async fn is_being_destroyed(tx: &Tx<'_>, observed: &ObservedVolume) -> Result<bool, Failure> {
    let Some(environment) = &observed.environment_id else { return Ok(false) };
    let sql =
        "SELECT 1 AS found FROM desired_items WHERE kind = 'environment' AND id = ? AND present = 0 AND listed = 1";
    tx.exists(sql, values![environment]).await
}

/// Takes an environment as its agent runs it: where its ledger is ahead of what is wanted here, or nothing
/// here names it. Whatever it cannot take is recorded as an orphan, with why. `moved_from` is the target the
/// environment is bound to, where a restore older than a drain left it: taken, it is bound to `target`.
pub async fn adopt(
    tx: &Tx<'_>,
    host: &Host,
    target: &str,
    environment: Option<EnvironmentRow>,
    observed: &ObservedEnvironment,
    carried: Carried<'_>,
    moved_from: Option<&str>,
) -> Result<(), Failure> {
    let generation = i64::try_from(observed.generation).unwrap_or(i64::MAX - 1);
    let id = &observed.environment_id;
    let Some(environment) = environment else {
        return match observed.state {
            EnvironmentState::Absent => forget_orphan(tx, target, "environment", id).await,
            _ => keep_orphan(tx, target, &Orphan::environment(observed), carried).await,
        };
    };
    // Wanted of another target above what this one holds: nothing of it is this one's.
    if moved_from.is_some() && generation < environment.desired_generation {
        return keep_orphan(tx, target, &Orphan::environment(observed), carried).await;
    }
    // Taken already: what is wanted of it is above what its agent holds.
    if generation < environment.desired_generation {
        forget_orphan(tx, target, "environment", id).await?;
        return settled(tx, &environment.id).await;
    }
    if observed.state == EnvironmentState::Absent {
        // Stopped here because it runs on another target: nothing is decided until that one says what it runs.
        let elsewhere = observed.moved_to_target_id.as_deref().filter(|named| *named != target);
        if let (Some(named), None, None) = (elsewhere, environment.deleted_at, moved_from) {
            return wait_elsewhere(tx, &environment, named, generation).await;
        }
        raise(tx, &environment, generation).await?;
        // It was deleted after the backup was made.
        if environment.deleted_at.is_none() && environment.current_deployment_id.is_some() {
            delete_environment(tx, &host.keys, &environment, false).await?;
        }
        forget_orphan(tx, target, "environment", id).await?;
        return settled(tx, &environment.id).await;
    }
    let Some(held) = &observed.held else { return Ok(()) };
    // An environment and the volumes it mounts are bound to one target: what that target says of them decides.
    let moved = match moved_from {
        Some(source) => match judge_volumes(tx, host, target, source, &environment, held, observed).await? {
            Judged::Moves(volumes) => Some(volumes),
            Judged::Undecided | Judged::Stays => return Ok(()),
        },
        None => None,
    };
    let Some(runs) = what_runs(tx, &environment, held, observed).await? else { return Ok(()) };
    let adoption = match &runs {
        Runs::Unknown(deployment) => match adoptable(tx, host, target, &environment, deployment, observed).await? {
            Ok(adoption) => Some(adoption),
            Err(why) => {
                let refusal = json!({ "generation": generation, "why": why });
                let sql = "UPDATE environments SET adoption_refusal_json = ? WHERE id = ?";
                tx.run(sql, values![refusal.to_string(), &environment.id]).await?;
                return keep_orphan(tx, target, &Orphan::refused(observed, why), carried).await;
            }
        },
        _ => None,
    };
    if environment.deleted_at.is_some() && !undelete(tx, &environment).await? {
        return keep_orphan(tx, target, &Orphan::environment(observed), carried).await;
    }
    raise(tx, &environment, generation).await?;
    if let Some(source) = moved_from {
        place_adopted(tx, &environment.id, source, target).await?;
        for (volume, generation) in moved.unwrap_or_default() {
            bind_held_volume(tx, target, &volume, generation).await?;
        }
    }
    take(tx, host, &environment.id, held, runs, adoption).await?;
    if moved_from.is_none() && held.deployment.is_some() {
        mounted_no_more(tx, &environment_by_id(tx, &environment.id).await?, target, &held.volume_ids).await?;
    }
    forget_orphan(tx, target, "environment", id).await?;
    settled(tx, &environment.id).await
}

/// An environment its own target's agent says runs on `named` now: it stays bound where it is, keeping its rows,
/// until `named` or another target reports it held, it is deployed again or it is deleted; what is sent next is
/// above what the agent holds.
pub async fn wait_elsewhere(
    tx: &Tx<'_>,
    environment: &EnvironmentRow,
    named: &str,
    generation: i64,
) -> Result<(), Failure> {
    let floor = environment.generation_floor.unwrap_or(0).max(generation);
    let sql = "UPDATE environments SET moved_named_target_id = ?, generation_floor = ? WHERE id = ?";
    tx.run(sql, values![named, floor, &environment.id]).await?;
    Ok(())
}

/// An environment the target its own named says is stopped there, with nothing elsewhere: it was deleted after
/// the backup was made.
pub async fn delete_elsewhere(
    tx: &Tx<'_>,
    host: &Host,
    environment: &EnvironmentRow,
    generation: i64,
) -> Result<(), Failure> {
    raise(tx, environment, generation).await?;
    if environment.deleted_at.is_none() && environment.current_deployment_id.is_some() {
        delete_environment(tx, &host.keys, environment, false).await?;
    }
    settled(tx, &environment.id).await
}

/// What its agent runs is settled: nothing is refused, and values written from now on are its own.
pub async fn settled(tx: &Tx<'_>, environment: &str) -> Result<(), Failure> {
    let sql = "UPDATE environments SET adoption_refusal_json = NULL WHERE id = ? AND adoption_refusal_json IS NOT NULL";
    tx.run(sql, values![environment]).await?;
    settle_adoption(tx, environment).await
}

/// Whatever is wanted of it from now on is above what its agent holds.
async fn raise(tx: &Tx<'_>, environment: &EnvironmentRow, generation: i64) -> Result<(), Failure> {
    let sql = "UPDATE environments SET desired_generation = ? WHERE id = ?";
    tx.run(sql, values![generation + 1, &environment.id]).await?;
    Ok(())
}

/// What an agent runs of an environment.
enum Runs<'a> {
    Nothing,
    Known(Box<DeploymentRow>),
    Unknown(&'a HeldDeployment),
}

/// `None` while something nobody here knows is on its way to serve: what comes of it is taken then.
async fn what_runs<'a>(
    tx: &Tx<'_>,
    environment: &EnvironmentRow,
    held: &'a HeldEnvironment,
    observed: &ObservedEnvironment,
) -> Result<Option<Runs<'a>>, Failure> {
    let known = |row: Option<DeploymentRow>| row.filter(|row| row.environment_id == environment.id);
    let Some(deployment) = &held.deployment else { return Ok(Some(Runs::Nothing)) };
    let serving = observed.serving.as_ref().map(|serving| serving.deployment_id.as_str());
    if let Some(row) = known(by_id(tx, &deployment.id).await?) {
        return Ok(Some(Runs::Known(Box::new(row))));
    }
    if serving == Some(deployment.id.as_str()) || held.suspended {
        return Ok(Some(Runs::Unknown(deployment)));
    }
    if observed.deployment.as_ref().is_none_or(|one| one.finished_at.is_none()) {
        return Ok(None);
    }
    // It could not be made to serve: what did before still does.
    Ok(match serving {
        Some(serving) => known(by_id(tx, serving).await?).map(|row| Runs::Known(Box::new(row))),
        None => Some(Runs::Nothing),
    })
}

/// Brings back an environment that was restored after the backup was made, where nothing took its place.
async fn undelete(tx: &Tx<'_>, environment: &EnvironmentRow) -> Result<bool, Failure> {
    let taken = "SELECT 1 AS found FROM environments WHERE app_id = ? AND stage_id = ? AND deleted_at IS NULL";
    let app = "SELECT 1 AS found FROM apps WHERE id = ? AND deleted_at IS NULL";
    if tx.exists(taken, values![&environment.app_id, &environment.stage_id]).await?
        || !tx.exists(app, values![&environment.app_id]).await?
    {
        return Ok(false);
    }
    let sql =
        "UPDATE environments SET deleted_at = NULL, deleted_with_app = 0, restorable_until = NULL, updated_at = ? \
               WHERE id = ?";
    tx.run(sql, values![tx.now, &environment.id]).await?;
    Ok(true)
}

/// A deployment found running, with the values its agent holds split as they are sent.
struct Adoption<'a> {
    held: &'a HeldDeployment,
    key: Arc<DataKey>,
    /// By name: the value, and whether it is secret.
    variables: BTreeMap<String, (String, bool)>,
    /// By need: each field's value.
    needs: BTreeMap<String, BTreeMap<String, String>>,
    addresses: Vec<GivenAddress>,
}

/// What a deployment found running on `target` is, or why it cannot be taken as it runs.
async fn adoptable<'a>(
    tx: &Tx<'_>,
    host: &Host,
    target: &str,
    environment: &EnvironmentRow,
    held: &'a HeldDeployment,
    observed: &ObservedEnvironment,
) -> Result<Result<Adoption<'a>, String>, Failure> {
    let contract = &held.contract;
    if let Some(closure) = select_one::<ClosureRow>(tx, "WHERE closure_key = ?", values![&held.closure.key]).await? {
        if !same_contract(held, &closure)? {
            return Ok(Err("what its agent read from its closure is not what the stored closure declares".to_owned()));
        }
    }
    let read = Application::read(Value::Object(contract.inputs.clone()), Value::Object(contract.needs.clone()));
    let application = match read {
        Ok(application) => application,
        Err(why) => return Ok(Err(format!("in its contract, {why}"))),
    };
    let held_for = HeldFor { target_id: target, environment_id: &environment.id, deployment_id: &held.id };
    let pair = sealing_key_pair(tx, &host.keys).await?;
    let Ok(opened) = pair.open_held_inputs(&held_for, &held.inputs) else {
        return Ok(Err("what its agent holds of its values does not open with the control plane's key".to_owned()));
    };
    let key = host.keys.open(tx, &environment.data_key_id).await?;
    let seed = key.unseal(&environment.sealed_seed, &seed_field(&environment.id))?;
    if opened.values.get(SEED_VARIABLE).is_none_or(|held| *held.value != *seed) {
        return Ok(Err("its secret seed is not the environment's".to_owned()));
    }
    let ports: Vec<&str> = held
        .environment
        .iter()
        .filter(|variable| matches!(variable.source, VariableSource::Port(_)))
        .map(|variable| variable.name.as_str())
        .collect();
    let of_needs = need_variables(&application);
    let mut variables = BTreeMap::new();
    let mut needs = BTreeMap::<String, BTreeMap<String, String>>::new();
    for (name, input) in opened.values {
        // The host supplies these itself.
        if name == SEED_VARIABLE || ports.contains(&name.as_str()) {
            continue;
        }
        let value = (*input.value).to_owned();
        match of_needs.get(&name) {
            Some(of) => drop(needs.entry(of.need.clone()).or_default().insert(of.field.clone(), value)),
            None => drop(variables.insert(name, (value, input.secret))),
        }
    }
    let addresses = addresses_of(&application, held, observed);
    Ok(Ok(Adoption { held, key, variables, needs, addresses }))
}

/// Whether what an agent read from a closure is what the stored closure declares.
fn same_contract(held: &HeldDeployment, closure: &ClosureRow) -> Result<bool, Failure> {
    let stored: Value = serde_json::from_str(&closure.application_json)?;
    let application = serde_json::to_value(&held.contract.application)?;
    let member = |of: &Value, name: &str| of.get(name).cloned().unwrap_or(Value::Null);
    let same_application =
        ["name", "version", "description"].iter().all(|name| member(&stored, name) == member(&application, name));
    Ok(same_application
        && serde_json::from_str::<Value>(&closure.inputs_json)? == Value::Object(held.contract.inputs.clone())
        && serde_json::from_str::<Value>(&closure.needs_json)? == Value::Object(held.contract.needs.clone()))
}

/// The addresses it was given: each public need's value as its variable carries it, where it is routed.
fn addresses_of(application: &Application, held: &HeldDeployment, observed: &ObservedEnvironment) -> Vec<GivenAddress> {
    let mut addresses = Vec::new();
    for need in application.public_needs() {
        let value = held.environment.iter().find_map(|variable| match &variable.source {
            VariableSource::Value(source) if variable.name == need.env => Some(source.value.clone()),
            _ => None,
        });
        let Some(value) = value else { continue };
        let routed = observed.routes.iter().find(|route| route.need == need.need && route.r#use == RouteUse::Address);
        let (host, machine_port) = match routed.map(|route| &route.at) {
            Some(RouteAddress::Host(at)) => (Some(at.host.clone()), None),
            Some(RouteAddress::Port(at)) => (None, Some(at.port)),
            _ => (None, None),
        };
        addresses.push(GivenAddress {
            need: need.need,
            pattern: need.pattern,
            port: need.port,
            primary: need.primary,
            custom_domains: need.custom_domains,
            env: need.env,
            value,
            host,
            machine_port,
        });
    }
    addresses
}

async fn take(
    tx: &Tx<'_>,
    host: &Host,
    id: &str,
    held: &HeldEnvironment,
    runs: Runs<'_>,
    adoption: Option<Adoption<'_>>,
) -> Result<(), Failure> {
    let environment = environment_by_id(tx, id).await?;
    // A suspension the store knows keeps its reason; one only the agent knows is a requested one.
    let reason = match (held.suspended, environment.suspended_reason.as_deref()) {
        (true, Some(reason)) => Some(reason.to_owned()),
        (true, None) => Some(SUSPENDED_REQUESTED.to_owned()),
        (false, _) => None,
    };
    tx.run(
        "UPDATE environments SET replicas = ?, suspended = ?, suspended_reason = ?, updated_at = ? WHERE id = ?",
        values![i64::from(held.replicas), held.suspended, reason, tx.now, id],
    )
    .await?;
    let running = match &runs {
        Runs::Nothing => None,
        Runs::Known(row) => Some(row.id.clone()),
        Runs::Unknown(deployment) => Some(deployment.id.clone()),
    };
    // What was being made to serve and is not what runs is over.
    let rest = "WHERE environment_id = ? AND finished_at IS NULL AND status IN ('applying', 'progressing')";
    for row in select::<DeploymentRow>(tx, rest, values![id]).await? {
        if running.as_ref() != Some(&row.id) {
            let message = "The target runs a newer deployment than the control plane was restored with.";
            finish(tx, &row.id, DeploymentStatus::Superseded, message, None).await?;
        }
    }
    match (runs, adoption) {
        // One on its way goes on as it goes.
        (Runs::Known(row), _) if row.finished_at.is_none() => {}
        (Runs::Known(row), _) => {
            let sql = "UPDATE environments SET current_deployment_id = ? WHERE id = ?";
            tx.run(sql, values![&row.id, id]).await?;
        }
        (Runs::Unknown(deployment), Some(adoption)) => {
            record(tx, &environment, &adoption).await?;
            let sql = "UPDATE environments SET current_deployment_id = ? WHERE id = ?";
            tx.run(sql, values![&deployment.id, id]).await?;
            for mount in &deployment.mounts {
                take_mount(tx, &environment, &mount.volume_id, &mount.at, mount.access.as_str()).await?;
            }
        }
        (Runs::Unknown(_), None) => return Err(Failure::internal("a deployment found running was taken unjudged")),
        (Runs::Nothing, _) => {}
    }
    publish_environment(tx, &host.keys, id).await
}

/// Records a deployment found running as its agent received it, with the values it holds, and makes those the
/// environment's own.
async fn record(tx: &Tx<'_>, environment: &EnvironmentRow, adoption: &Adoption<'_>) -> Result<(), Failure> {
    let held = adoption.held;
    let version = version_of_prepared(&held.version);
    let mounts: Vec<RecordedMount> = held
        .mounts
        .iter()
        .map(|mount| RecordedMount {
            need: need_of(&mount.at),
            volume_id: mount.volume_id.clone(),
            at: mount.at.clone(),
            access: mount.access.as_str().to_owned(),
            size_mib: 0,
        })
        .collect();
    let ports: Vec<DeploymentSpecPort> = held
        .ports
        .iter()
        .filter_map(|port| {
            let variable = held.environment.iter().find(
                |variable| matches!(&variable.source, VariableSource::Port(source) if source.port == port.name),
            )?;
            Some(spec_port(port, &variable.name))
        })
        .collect();
    let number = |number: u64| i64::try_from(number).unwrap_or(0);
    let revision = adopt_values(tx, environment, adoption).await?;
    let row = DeploymentRow {
        id: held.id.clone(),
        environment_id: environment.id.clone(),
        project_id: environment.project_id.clone(),
        app_id: environment.app_id.clone(),
        target_id: environment.target_id.clone(),
        sequence: environment.deployment_sequence + 1,
        trigger_name: held.trigger.as_str().to_owned(),
        status: DeploymentStatus::Healthy.as_str().to_owned(),
        archive_digest: crate::model::deployments::archive_digest_of(&version),
        source_digest: crate::model::deployments::source_digest_of(&version),
        runtime_digest: None,
        version_json: serde_json::to_string(&version)?,
        telo: held.runtime.telo.clone(),
        kernel: held.runtime.kernel.clone(),
        runtime_json: Some(serde_json::to_string(&held.runtime)?),
        provenance_json: held.provenance.as_ref().map(serde_json::to_string).transpose()?,
        origin_json: held.origin.as_ref().map(serde_json::to_string).transpose()?,
        source_deployment_id: None,
        resolved_at: Some(tx.now),
        application_json: Some(serde_json::to_string(&held.contract.application)?),
        inputs_json: Some(Value::Object(held.contract.inputs.clone()).to_string()),
        needs_json: Some(Value::Object(held.contract.needs.clone()).to_string()),
        ports_json: Some(serde_json::to_string(&ports)?),
        platform_json: Some(serde_json::to_string(&held.platform)?),
        closure_key: Some(held.closure.key.clone()),
        closure_digest: Some(held.closure.digest.clone()),
        mounts_json: Some(serde_json::to_string(&mounts)?),
        addresses_json: Some(serde_json::to_string(&adoption.addresses)?),
        deployed_json: Some(serde_json::to_string(&held.deployment())?),
        values_revision: revision,
        replicas: environment.replicas,
        cpu_millicores: number(held.resources.cpu_millicores),
        memory_mib: number(held.resources.memory_mib),
        start_seconds: number(held.timeouts.start_seconds),
        drain_seconds: number(held.timeouts.drain_seconds),
        stop_seconds: number(held.timeouts.stop_seconds),
        error_json: None,
        event_sequence: 0,
        fencing_token: 0,
        worker: None,
        worker_until: None,
        status_at: tx.now,
        adopted: true,
        version_kept: true,
        created_by_json: serde_json::to_string(&system())?,
        created_at: tx.now,
        started_at: Some(tx.now),
        finished_at: Some(tx.now),
    };
    insert(tx, &row, "").await?;
    let key = &adoption.key;
    for (name, (value, secret)) in &adoption.variables {
        let recorded = RecordedVariableRow {
            deployment_id: row.id.clone(),
            name: name.clone(),
            secret: *secret,
            sealed_value: Some(key.seal(value, &recorded_variable_field(&row.id, name))?),
            fingerprint: Some(variable_fingerprint(key, name, *secret, value)),
        };
        insert(tx, &recorded, "").await?;
    }
    for (need, fields) in &adoption.needs {
        let recorded = RecordedNeedRow {
            deployment_id: row.id.clone(),
            need: need.clone(),
            fields_json: serde_json::to_string(&fields.keys().collect::<Vec<_>>())?,
            sealed_values: key.seal(&serde_json::to_string(fields)?, &recorded_need_field(&row.id, need))?,
            fingerprint: need_fingerprint(key, need, fields),
        };
        insert(tx, &recorded, "").await?;
    }
    let latest = values![row.sequence, &row.id, &environment.id];
    tx.run("UPDATE environments SET deployment_sequence = ?, latest_deployment_id = ? WHERE id = ?", latest).await?;
    let message = "It was found running after the control plane was restored.";
    record_event(tx, &row.id, DeploymentStatus::Healthy, message, None).await
}

const ON_VARIABLE: &str = "ON CONFLICT (environment_id, name) DO UPDATE SET secret = excluded.secret, \
     sealed_value = excluded.sealed_value, fingerprint = excluded.fingerprint, bytes = excluded.bytes, \
     updated_at = excluded.updated_at, updated_by_json = excluded.updated_by_json";

const ON_NEED: &str = "ON CONFLICT (environment_id, need) DO UPDATE SET fields_json = excluded.fields_json, \
     sealed_values = excluded.sealed_values, fingerprint = excluded.fingerprint, bytes = excluded.bytes, \
     updated_at = excluded.updated_at, updated_by_json = excluded.updated_by_json";

/// Makes the environment's values those of a deployment found running, as one revision, but for each name set
/// or unset since the restore, which keeps what was written. Answers the revision they are of.
async fn adopt_values(tx: &Tx<'_>, environment: &EnvironmentRow, adoption: &Adoption<'_>) -> Result<i64, Failure> {
    let (key, id) = (&adoption.key, &environment.id);
    let mut written_since = BTreeSet::new();
    let sql = "SELECT kind, name FROM restore_value_writes WHERE environment_id = ?";
    for mut row in tx.all(sql, values![id]).await? {
        written_since.insert((row.take::<String>("kind")?, row.take::<String>("name")?));
    }
    let kept = |kind: ValueKind, name: &str| written_since.contains(&(kind.as_str().to_owned(), name.to_owned()));
    let by = serde_json::to_string(&system())?;
    let mut written = 0;
    let saved: Vec<VariableRow> = select(tx, "WHERE environment_id = ?", values![id]).await?;
    for row in
        saved.iter().filter(|row| !kept(ValueKind::Variable, &row.name) && !adoption.variables.contains_key(&row.name))
    {
        let named = values![id, &row.name];
        written += tx.run("DELETE FROM variables WHERE environment_id = ? AND name = ?", named).await?;
    }
    for (name, (value, secret)) in &adoption.variables {
        let fingerprint = variable_fingerprint(key, name, *secret, value);
        let before = saved.iter().find(|row| &row.name == name);
        if kept(ValueKind::Variable, name) || before.is_some_and(|row| row.fingerprint == fingerprint) {
            continue;
        }
        let row = VariableRow {
            environment_id: id.clone(),
            name: name.clone(),
            secret: *secret,
            sealed_value: key.seal(value, &variable_field(id, name))?,
            fingerprint,
            bytes: (value.len() + name.len()) as i64,
            updated_at: tx.now,
            updated_by_json: by.clone(),
        };
        written += insert(tx, &row, ON_VARIABLE).await?;
    }
    let saved: Vec<NeedRow> = select(tx, "WHERE environment_id = ?", values![id]).await?;
    for row in saved.iter().filter(|row| !kept(ValueKind::Need, &row.need) && !adoption.needs.contains_key(&row.need)) {
        let named = values![id, &row.need];
        written += tx.run("DELETE FROM need_values WHERE environment_id = ? AND need = ?", named).await?;
    }
    for (need, fields) in &adoption.needs {
        let fingerprint = need_fingerprint(key, need, fields);
        let before = saved.iter().find(|row| &row.need == need);
        if kept(ValueKind::Need, need) || before.is_some_and(|row| row.fingerprint == fingerprint) {
            continue;
        }
        let bytes = need.len() + fields.iter().map(|(field, value)| field.len() + value.len()).sum::<usize>();
        let row = NeedRow {
            environment_id: id.clone(),
            need: need.clone(),
            fields_json: serde_json::to_string(&fields.keys().collect::<Vec<_>>())?,
            sealed_values: key.seal(&serde_json::to_string(fields)?, &need_field(id, need))?,
            fingerprint,
            bytes: bytes as i64,
            updated_at: tx.now,
            updated_by_json: by.clone(),
        };
        written += insert(tx, &row, ON_NEED).await?;
    }
    if written == 0 {
        return Ok(environment.values_revision);
    }
    tx.run("UPDATE environments SET values_revision = values_revision + 1 WHERE id = ?", values![id]).await?;
    let revision = environment.values_revision + 1;
    let variables: Vec<&String> = adoption.variables.keys().collect();
    let needs: Vec<&String> = adoption.needs.keys().collect();
    let metadata =
        json!({ "revision": revision, "deploymentId": adoption.held.id, "variables": variables, "needs": needs });
    let actor = system();
    let entry = Audited {
        actor: &actor,
        action: "values.adopted",
        target: Some(("environment", id)),
        project: Some(&environment.project_id),
        metadata,
    };
    audit(tx, entry, &Origin::default()).await?;
    Ok(revision)
}

/// The need a mount is of, by where it is.
fn need_of(at: &str) -> String {
    let segments = at.split('/').filter(|segment| !matches!(*segment, "needs" | "apps"));
    segments.collect::<Vec<_>>().join(".")
}

async fn take_mount(
    tx: &Tx<'_>,
    environment: &EnvironmentRow,
    id: &str,
    at: &str,
    access: &str,
) -> Result<(), Failure> {
    if by_id::<VolumeRow>(tx, id).await?.is_some() {
        return Ok(());
    }
    let row = VolumeRow {
        id: id.to_owned(),
        project_id: environment.project_id.clone(),
        app_id: environment.app_id.clone(),
        environment_id: environment.id.clone(),
        target_id: environment.target_id.clone(),
        need: Some(need_of(at)),
        access: access.to_owned(),
        size_mib: 1,
        capacity_mib: None,
        offering: None,
        directory: None,
        state: VolumeState::Ready.as_str().to_owned(),
        generation: 0,
        observed_run: None,
        observed_sequence: None,
        used: true,
        detached_at: None,
        detached_from: None,
        deletes_at: None,
        unheld_at: None,
        created_at: tx.now,
        updated_at: tx.now,
    };
    insert(tx, &row, "").await?;
    Ok(())
}

/// A volume whose agent's ledger is ahead: what is wanted of it is above that from now on.
/// A volume one side of its live copy holds ahead of what it is sent, or unlisted, whichever side: sent again, to
/// both, above what that side holds.
pub async fn copy_side_ahead(tx: &Tx<'_>, row: &VolumeRow, generation: i64) -> Result<(), Failure> {
    let raised = row.generation.max(generation.saturating_add(1));
    tx.run("UPDATE volumes SET generation = ? WHERE id = ?", values![raised, &row.id]).await?;
    let raised = VolumeRow { generation: raised, ..row.clone() };
    publish_volume(tx, &raised, row.state != VolumeState::Deleting.as_str()).await
}

pub async fn adopt_volume(tx: &Tx<'_>, row: &VolumeRow, generation: i64) -> Result<(), Failure> {
    if generation < row.generation {
        return Ok(());
    }
    tx.run("UPDATE volumes SET generation = ? WHERE id = ?", values![generation + 1, &row.id]).await?;
    let raised = VolumeRow { generation: generation + 1, ..row.clone() };
    publish_volume(tx, &raised, row.state != VolumeState::Deleting.as_str()).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_need_is_told_by_where_its_volume_is() {
        assert_eq!(need_of("needs/Orders.files"), "Orders.files");
        assert_eq!(need_of("apps/Admin.web/apps/jobs/needs/queue"), "Admin.web.jobs.queue");
    }
}
