//! What a target's agent is sent of an environment and its volumes, rendered from the model. No Node twin.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};
use telo_deploy_agent_protocol::bounds::{DESIRED_ITEM_BYTES, REPLICAS};
use telo_deploy_agent_protocol::{
    seal_inputs, AbsentEnvironment, AbsentVolume, ClosureReference, Deployment as DeployedVersion, EnvironmentNames,
    Input, Inputs as SealedValues, PresentEnvironment, PresentVolume, RetainedVersion, SealedFor, SealedInputs,
    SealingKey, VariableSource, VolumeAccess,
};
use telorun_deploy_protocol::shapes::DeploymentStatus;

use super::addresses::{routes_of, GivenAddress};
use super::application::Application;
use super::desired_items::{item_of, put_item, Item, ItemKind};
use super::environments::{environment_by_id, seed_field};
use super::placements::target_by_id;
use super::rows::{AppRow, DeploymentRow, EnvironmentRow, ProjectRow, StageRow, TargetRow, VolumeRow};
use super::values::{recorded_need_field, recorded_variable_field, RecordedNeedRow, RecordedVariableRow};
use crate::bounds::HOLD_SECONDS;
use crate::error::Failure;
use crate::sealing::data_keys::DataKeys;
use crate::store::records::{by_id, select, select_one};
use crate::store::Tx;
use crate::values;

pub const SEED_VARIABLE: &str = "TELO_HOST_SECRET_SEED";

/// The sealing key of a target's agent; `None` while it has none.
pub async fn sealing_key(tx: &Tx<'_>, target: &str) -> Result<Option<SealingKey>, Failure> {
    let row = tx.get("SELECT sealing_key_json FROM agents WHERE target_id = ?", values![target]).await?;
    row.map(|mut row| Ok(serde_json::from_str(&row.take::<String>("sealing_key_json")?)?)).transpose()
}

/// The deployment being made to serve where the environment runs, else the one that serves.
pub async fn wanted_deployment(tx: &Tx<'_>, environment: &EnvironmentRow) -> Result<Option<DeploymentRow>, Failure> {
    let applied = "WHERE environment_id = ? AND target_id = ? AND finished_at IS NULL \
                   AND status IN ('applying', 'progressing')";
    if let Some(row) = select_one(tx, applied, values![&environment.id, &environment.target_id]).await? {
        return Ok(Some(row));
    }
    match &environment.current_deployment_id {
        Some(id) => by_id(tx, id).await,
        None => Ok(None),
    }
}

/// The environment's healthy deployment before its current one.
pub async fn previous_healthy(tx: &Tx<'_>, environment: &EnvironmentRow) -> Result<Option<DeploymentRow>, Failure> {
    let Some(current) = &environment.current_deployment_id else { return Ok(None) };
    let before = "WHERE environment_id = ? AND status = 'healthy' AND id <> ? AND sequence < \
                  (SELECT sequence FROM deployments WHERE id = ?) ORDER BY sequence DESC LIMIT 1";
    select_one(tx, before, values![&environment.id, current, current]).await
}

/// The deployment being put in place on another target than the environment's: a drain's move.
pub async fn moving_deployment(tx: &Tx<'_>, environment: &EnvironmentRow) -> Result<Option<DeploymentRow>, Failure> {
    let applied = "WHERE environment_id = ? AND target_id <> ? AND finished_at IS NULL \
                   AND status IN ('applying', 'progressing')";
    select_one(tx, applied, values![&environment.id, &environment.target_id]).await
}

/// Renders what an environment is wanted to be, and sends it where that changed: to its target, to the one a
/// move puts it on, and as absent to any other that holds it.
pub async fn publish_environment(tx: &Tx<'_>, keys: &DataKeys, id: &str) -> Result<(), Failure> {
    let mut environment = environment_by_id(tx, id).await?;
    // What an agent said it holds since a restore, once nothing waits for another target to say it: above it.
    if let (None, Some(floor)) = (&environment.moved_named_target_id, environment.generation_floor) {
        if floor > environment.desired_generation {
            keep_generation(tx, id, floor).await?;
            environment.desired_generation = floor;
        }
    }
    let mut generation = publish_bound(tx, keys, &environment).await?.max(environment.desired_generation);
    // A forward of its addresses is sent before its target is sent it absent.
    super::forwards::publish_forwards_of(tx, &environment).await?;
    let moving = match environment.deleted_at {
        None => moving_deployment(tx, &environment).await?,
        Some(_) => None,
    };
    let sql =
        "SELECT target_id FROM desired_items WHERE kind = 'environment' AND id = ? AND listed = 1 AND present = 1 \
               AND target_id <> ? ORDER BY target_id";
    let mut others = BTreeSet::new();
    for mut row in tx.all(sql, values![id, &environment.target_id]).await? {
        others.insert(row.take::<String>("target_id")?);
    }
    others.extend(moving.iter().map(|row| row.target_id.clone()));
    for target in &others {
        let item = Item { target, kind: ItemKind::Environment, id };
        let put = match moving.as_ref().filter(|row| &row.target_id == target) {
            Some(row) => {
                let present = present_on(tx, keys, &environment, target, Some(row), Vec::new()).await?;
                let content = telo_deploy_agent_protocol::DesiredEnvironment::Present(present);
                put_item(tx, &item, true, &content, generation).await?
            }
            None => {
                // It runs where it is bound now, which the agent carries back.
                let absent = AbsentEnvironment {
                    environment_id: id.to_owned(),
                    generation: 1,
                    purge: false,
                    moved_to_target_id: Some(environment.target_id.clone()),
                };
                let content = telo_deploy_agent_protocol::DesiredEnvironment::Absent(absent);
                put_item(tx, &item, false, &content, generation).await?
            }
        };
        generation = generation.max(put);
    }
    keep_generation(tx, id, generation).await
}

/// Publishes an environment to its own target, answering the generation it is at.
async fn publish_bound(tx: &Tx<'_>, keys: &DataKeys, environment: &EnvironmentRow) -> Result<i64, Failure> {
    let id = environment.id.as_str();
    let held = item_of(tx, &environment.target_id, ItemKind::Environment, id).await?;
    let item = Item { target: &environment.target_id, kind: ItemKind::Environment, id };
    if environment.deleted_at.is_some() {
        // What its agent never heard of there is nothing of to remove.
        if environment.desired_generation == 0 && held.is_none() {
            return Ok(0);
        }
        let absent =
            AbsentEnvironment { environment_id: id.to_owned(), generation: 1, purge: false, moved_to_target_id: None };
        let content = telo_deploy_agent_protocol::DesiredEnvironment::Absent(absent);
        return put_item(tx, &item, false, &content, environment.desired_generation).await;
    }
    // A move's source stops it for the final round of its volumes; a copy back holds it present and waiting.
    if let Some(moving_to) = super::copy_moves::stopped_for(tx, id).await? {
        let absent = AbsentEnvironment {
            environment_id: id.to_owned(),
            generation: 1,
            purge: false,
            moved_to_target_id: Some(moving_to),
        };
        let content = telo_deploy_agent_protocol::DesiredEnvironment::Absent(absent);
        return put_item(tx, &item, false, &content, environment.desired_generation).await;
    }
    let wanted = wanted_deployment(tx, environment).await?;
    if wanted.is_none() && held.is_none() && environment.desired_generation == 0 {
        return Ok(0);
    }
    let mut retained = Vec::new();
    let wanted_id = wanted.as_ref().filter(|row| row.deployed_json.is_some()).map(|row| row.id.clone());
    let current = match &environment.current_deployment_id {
        Some(id) => by_id::<DeploymentRow>(tx, id).await?,
        None => None,
    };
    for row in current.into_iter().chain(previous_healthy(tx, environment).await?) {
        let wanted = wanted_id.as_ref() == Some(&row.id);
        if let (Some(json), false) = (&row.deployed_json, wanted) {
            let version: DeployedVersion = serde_json::from_str(json)?;
            retained.push(RetainedVersion {
                deployment_id: row.id,
                closure: told_missing(tx, version.closure).await?,
                runtime: version.runtime,
            });
        }
    }
    let present = present_on(tx, keys, environment, &environment.target_id, wanted.as_ref(), retained).await?;
    let content = telo_deploy_agent_protocol::DesiredEnvironment::Present(present);
    put_item(tx, &item, true, &content, environment.desired_generation).await
}

/// An environment as `target` is to run it: `wanted` the deployment there, `retained` what it keeps.
async fn present_on(
    tx: &Tx<'_>,
    keys: &DataKeys,
    environment: &EnvironmentRow,
    target: &str,
    wanted: Option<&DeploymentRow>,
    retained: Vec<RetainedVersion>,
) -> Result<PresentEnvironment, Failure> {
    let id = environment.id.as_str();
    let target =
        target_by_id(tx, target).await?.ok_or_else(|| Failure::internal("an environment's target is not there"))?;
    let (project, stage, app) = names(tx, environment).await?;
    let addresses: Vec<GivenAddress> = match wanted.and_then(|row| row.addresses_json.as_deref()) {
        Some(json) => serde_json::from_str(json)?,
        None => Vec::new(),
    };
    let deployment = match wanted {
        Some(row) if row.deployed_json.is_some() => Some(deployed(tx, keys, environment, &target.id, row).await?),
        _ => None,
    };
    // Running nothing is being suspended: a stored number out of range is a defect, never zero.
    let replicas = u32::try_from(environment.replicas)
        .ok()
        .filter(|replicas| (1..=REPLICAS).contains(&i64::from(*replicas)))
        .ok_or_else(|| Failure::internal(format!("environment {id} holds {} replicas", environment.replicas)))?;
    let mut present = PresentEnvironment {
        environment_id: id.to_owned(),
        generation: 1,
        names: EnvironmentNames {
            project: project.slug,
            stage: stage.slug,
            app: app.slug,
            label: environment.label.clone(),
        },
        routes: routes_on_target(tx, environment, &target, &addresses).await?,
        deployment,
        retained,
        replicas,
        suspended: environment.suspended,
        hold_seconds: HOLD_SECONDS,
    };
    // Retained versions are kept while the item fits what an agent reads of one, the oldest let go first.
    while !present.retained.is_empty() && item_bytes(&present)? > DESIRED_ITEM_BYTES {
        present.retained.pop();
    }
    Ok(present)
}

/// An environment's routes on a target: whom each believes the `X-Forwarded-For` of, the forwards leading
/// there, and the attempt of each host's certificate.
async fn routes_on_target(
    tx: &Tx<'_>,
    environment: &EnvironmentRow,
    target: &TargetRow,
    addresses: &[GivenAddress],
) -> Result<Vec<telo_deploy_agent_protocol::Route>, Failure> {
    let mut routes = routes_of(tx, environment, target, addresses).await?;
    let believed: Vec<String> = super::forwards::believed(tx, &environment.id, &target.id)
        .await?
        .into_iter()
        .take(telo_deploy_agent_protocol::bounds::ROUTING_ADDRESSES)
        .collect();
    let attempts = super::forwards::attempts(tx, &environment.id).await?;
    for route in &mut routes {
        route.forwarded_from.clone_from(&believed);
        if let telo_deploy_agent_protocol::RouteAddress::Host(at) = &route.at {
            route.certificate_attempt = attempts.get(&at.host).copied().unwrap_or(0);
        }
    }
    Ok(routes)
}

/// The length of an environment's item as it is sent, its tag and the longest generation included.
fn item_bytes(present: &PresentEnvironment) -> Result<usize, Failure> {
    const TAG_AND_GENERATION: usize = r#""state":"present","generation":9007199254740991,"#.len();
    Ok(serde_json::to_vec(present)?.len() + TAG_AND_GENERATION)
}

/// A deployment as it is sent to its target, its values sealed, as JSON: what `check_deployment` holds to
/// `DEPLOYMENT_BYTES` and to its agent's reader. A stand-in of the exact sealed length takes the ciphertext's place.
pub async fn sent_json(
    tx: &Tx<'_>,
    keys: &DataKeys,
    environment: &EnvironmentRow,
    row: &DeploymentRow,
    deployed: &DeployedVersion,
) -> Result<Vec<u8>, Failure> {
    let values = sealed_values(tx, keys, environment, row, deployed).await?;
    // Sealed: a 16-byte tag, unpadded base64url, beside the 32 bytes of `enc`.
    let ciphertext = (4 * (serde_json::to_vec(&values)?.len() + 16)).div_ceil(3);
    let inputs = SealedInputs { enc: "A".repeat(43), ciphertext: "A".repeat(ciphertext) };
    let sent = DeployedVersion { inputs: Some(inputs), ..deployed.clone() };
    Ok(serde_json::to_vec(&sent)?)
}

/// A closure as an agent is told of it: missing while no bytes of it are stored, so that one holding it sends
/// it. Its turning changes the item in place.
async fn told_missing(tx: &Tx<'_>, closure: ClosureReference) -> Result<ClosureReference, Failure> {
    let stored = tx.exists("SELECT 1 AS found FROM closures WHERE closure_key = ?", values![&closure.key]).await?;
    Ok(ClosureReference { missing: !stored, ..closure })
}

async fn keep_generation(tx: &Tx<'_>, environment: &str, generation: i64) -> Result<(), Failure> {
    let values = values![generation, environment, generation];
    tx.run("UPDATE environments SET desired_generation = ? WHERE id = ? AND desired_generation < ?", values).await?;
    Ok(())
}

pub async fn target_of(tx: &Tx<'_>, environment: &EnvironmentRow) -> Result<TargetRow, Failure> {
    let target = target_by_id(tx, &environment.target_id).await?;
    target.ok_or_else(|| Failure::internal("an environment's target is not there"))
}

async fn names(tx: &Tx<'_>, environment: &EnvironmentRow) -> Result<(ProjectRow, StageRow, AppRow), Failure> {
    let gone = || Failure::internal("what an environment belongs to is not there");
    Ok((
        by_id(tx, &environment.project_id).await?.ok_or_else(gone)?,
        by_id(tx, &environment.stage_id).await?.ok_or_else(gone)?,
        by_id(tx, &environment.app_id).await?.ok_or_else(gone)?,
    ))
}

/// A deployment as `target` is sent it: as it was made when it was applied, with its values sealed to the
/// agent there is there now. A value erased since is left out.
async fn deployed(
    tx: &Tx<'_>,
    keys: &DataKeys,
    environment: &EnvironmentRow,
    target: &str,
    row: &DeploymentRow,
) -> Result<DeployedVersion, Failure> {
    let json = row.deployed_json.as_deref().ok_or_else(|| Failure::internal("a deployment was not applied"))?;
    let mut deployed: DeployedVersion = serde_json::from_str(json)?;
    deployed.closure = told_missing(tx, deployed.closure).await?;
    let held = held_seal(tx, &row.id).await?;
    let Some(key) = sealing_key(tx, target).await? else {
        // Nobody to seal to: what an agent that is gone was sent stands.
        deployed.inputs = held.map(|(_, sealed)| sealed);
        return Ok(deployed);
    };
    if let Some((of, sealed)) = held {
        if of == key.x {
            deployed.inputs = Some(sealed);
            return Ok(deployed);
        }
    }
    let values = sealed_values(tx, keys, environment, row, &deployed).await?;
    deployed
        .environment
        .retain(|variable| variable.source != VariableSource::Sealed || values.values.contains_key(&variable.name));
    let sealed_for = SealedFor { target_id: target, environment_id: &environment.id, deployment_id: &row.id };
    let sealed = seal_inputs(&key, &sealed_for, &values).map_err(|error| Failure::internal(error.to_string()))?;
    tx.run(
        "INSERT INTO deployment_seals (deployment_id, sealing_key, enc, ciphertext) VALUES (?, ?, ?, ?) \
         ON CONFLICT (deployment_id) DO UPDATE SET sealing_key = excluded.sealing_key, enc = excluded.enc, \
         ciphertext = excluded.ciphertext",
        values![&row.id, &key.x, &sealed.enc, &sealed.ciphertext],
    )
    .await?;
    deployed.inputs = Some(sealed);
    Ok(deployed)
}

async fn held_seal(tx: &Tx<'_>, deployment: &str) -> Result<Option<(String, SealedInputs)>, Failure> {
    let sql = "SELECT sealing_key, enc, ciphertext FROM deployment_seals WHERE deployment_id = ?";
    let Some(mut row) = tx.get(sql, values![deployment]).await? else { return Ok(None) };
    let sealed = SealedInputs { enc: row.take("enc")?, ciphertext: row.take("ciphertext")? };
    Ok(Some((row.take("sealing_key")?, sealed)))
}

/// The values of a deployment's variables that are sent sealed, as they were recorded.
async fn sealed_values(
    tx: &Tx<'_>,
    keys: &DataKeys,
    environment: &EnvironmentRow,
    row: &DeploymentRow,
    deployed: &DeployedVersion,
) -> Result<SealedValues, Failure> {
    let key = keys.open(tx, &environment.data_key_id).await?;
    let mut values = BTreeMap::new();
    for variable in select::<RecordedVariableRow>(tx, "WHERE deployment_id = ?", values![&row.id]).await? {
        if let Some(sealed) = &variable.sealed_value {
            let value = key.unseal(sealed, &recorded_variable_field(&row.id, &variable.name))?;
            values.insert(variable.name, Input { value: value.into(), secret: variable.secret });
        }
    }
    let variables = need_variables(&Application::of(row)?.unwrap_or_default());
    for need in select::<RecordedNeedRow>(tx, "WHERE deployment_id = ?", values![&row.id]).await? {
        let fields = key.unseal(&need.sealed_values, &recorded_need_field(&row.id, &need.need))?;
        let fields: BTreeMap<String, String> = serde_json::from_str(&fields)?;
        for (field, value) in fields {
            let of = variables.iter().find(|(_, of)| of.need == need.need && of.field == field);
            if let Some((name, of)) = of {
                values.insert(name.clone(), Input { value: value.into(), secret: of.sensitive });
            }
        }
    }
    let seed = key.unseal(&environment.sealed_seed, &seed_field(&environment.id))?;
    values.insert(SEED_VARIABLE.to_owned(), Input { value: seed.into(), secret: true });
    let sealed = |name: &String| {
        deployed.environment.iter().any(|one| &one.name == name && one.source == VariableSource::Sealed)
    };
    values.retain(|name, _| sealed(name));
    Ok(SealedValues { values })
}

/// A field of a need, as the variable its `env` names carries it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NeedVariable {
    pub need: String,
    pub field: String,
    pub sensitive: bool,
}

/// The variable each need field's value is sent in, by name: one mapping for what is sent and for what an agent
/// reports it holds.
pub fn need_variables(application: &Application) -> BTreeMap<String, NeedVariable> {
    let mut variables = BTreeMap::new();
    for need in &application.report.needs {
        for (field, declared) in &need.fields {
            let variable =
                NeedVariable { need: need.path.clone(), field: field.clone(), sensitive: declared.sensitive };
            variables.insert(declared.env.clone(), variable);
        }
    }
    variables
}

/// Drops the sealed values of every deployment of the environment that is not wanted any more.
pub async fn drop_seals(tx: &Tx<'_>, environment: &EnvironmentRow) -> Result<(), Failure> {
    let wanted = wanted_deployment(tx, environment).await?.map(|row| row.id).unwrap_or_default();
    let current = environment.current_deployment_id.clone().unwrap_or_default();
    let sql =
        "DELETE FROM deployment_seals WHERE deployment_id IN (SELECT id FROM deployments WHERE environment_id = ? \
               AND finished_at IS NOT NULL) AND deployment_id <> ? AND deployment_id <> ?";
    tx.run(sql, values![&environment.id, wanted, current]).await?;
    Ok(())
}

/// A volume as a deployment mounts it, and the size it had then.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordedMount {
    pub need: String,
    pub volume_id: String,
    pub at: String,
    pub access: String,
    #[serde(rename = "sizeMiB")]
    pub size_mib: i64,
}

pub fn access_of(text: &str) -> VolumeAccess {
    if text == "shared" {
        VolumeAccess::Shared
    } else {
        VolumeAccess::SingleWriter
    }
}

/// Sends a volume as it is wanted now: to its target with its size, the need it is of and its side of a copy on its
/// way; to the copy's other side with that side; and absent to every other target holding it, or everywhere it is
/// gone. A target that said it holds the volume above what is wanted of it is never sent it present again.
pub async fn publish_volume(tx: &Tx<'_>, row: &VolumeRow, present: bool) -> Result<(), Failure> {
    // One its target said after a restore it holds none of is sent there absent, and nowhere else anything.
    if row.unheld_at.is_some() {
        let item = Item { target: &row.target_id, kind: ItemKind::Volume, id: &row.id };
        let absent = AbsentVolume { volume_id: row.id.clone(), generation: 1 };
        let content = telo_deploy_agent_protocol::DesiredVolume::Absent(absent);
        let generation = put_item(tx, &item, false, &content, row.generation).await?.max(row.generation);
        tx.run("UPDATE volumes SET generation = ? WHERE id = ?", values![generation, &row.id]).await?;
        return Ok(());
    }
    let copy = super::copies::live_copy(tx, &row.id).await?.filter(|_| present);
    let mut sides = vec![(row.target_id.clone(), present)];
    if let Some(copy) = &copy {
        let other =
            if copy.sender_target_id == row.target_id { &copy.receiver_target_id } else { &copy.sender_target_id };
        if *other != row.target_id && super::copies::takes_part(copy, other) {
            sides.push((other.clone(), true));
        }
    }
    let sql = "SELECT target_id FROM desired_items WHERE kind = 'volume' AND id = ? AND listed = 1 AND present = 1 \
               ORDER BY target_id";
    for mut held in tx.all(sql, values![&row.id]).await? {
        let target: String = held.take("target_id")?;
        if !sides.iter().any(|(side, _)| *side == target) {
            sides.push((target, false));
        }
    }
    let mut generation = row.generation;
    for (target, present) in sides {
        let item = Item { target: &target, kind: ItemKind::Volume, id: &row.id };
        let content = if present {
            let side = copy.as_ref().filter(|copy| super::copies::takes_part(copy, &target));
            telo_deploy_agent_protocol::DesiredVolume::Present(PresentVolume {
                volume_id: row.id.clone(),
                generation: 1,
                environment_id: row.environment_id.clone(),
                need: row.need.clone(),
                access: access_of(&row.access),
                size_mib: u64::try_from(row.size_mib).unwrap_or(1),
                offering: row.offering.clone(),
                copy: side.map(|copy| super::copies::copy_member(copy, &target)),
            })
        } else {
            telo_deploy_agent_protocol::DesiredVolume::Absent(AbsentVolume { volume_id: row.id.clone(), generation: 1 })
        };
        generation = generation.max(put_item(tx, &item, present, &content, row.generation).await?);
    }
    tx.run("UPDATE volumes SET generation = ? WHERE id = ?", values![generation, &row.id]).await?;
    Ok(())
}

/// Sends every environment of a target again, and every one being moved to it: its agent, or what it reported
/// of its machine, is another.
pub async fn publish_target(tx: &Tx<'_>, keys: &DataKeys, target: &str) -> Result<(), Failure> {
    publish_of(tx, keys, "target_id", target).await?;
    let moving = "SELECT DISTINCT environment_id FROM deployments WHERE target_id = ? AND finished_at IS NULL \
                  AND status IN ('applying', 'progressing') ORDER BY environment_id";
    for mut row in tx.all(moving, values![target]).await? {
        publish_environment(tx, keys, &row.take::<String>("environment_id")?).await?;
    }
    Ok(())
}

/// Sends every environment whose `column` is `id` again: what it belongs to has another name.
pub async fn publish_of(tx: &Tx<'_>, keys: &DataKeys, column: &str, id: &str) -> Result<(), Failure> {
    let sql = format!(
        "SELECT id FROM environments WHERE {column} = ? AND desired_generation > 0 AND deleted_at IS NULL ORDER BY id"
    );
    for mut row in tx.all(&sql, values![id]).await? {
        publish_environment(tx, keys, &row.take::<String>("id")?).await?;
    }
    Ok(())
}

/// Whether an environment's deployment is past where it can be canceled.
pub fn is_applied(status: &str) -> bool {
    status == DeploymentStatus::Applying.as_str() || status == DeploymentStatus::Progressing.as_str()
}
