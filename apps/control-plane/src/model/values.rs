//! Variables and need values: saved, recorded with a deployment, and compared without being opened. No Node
//! twin.

use std::collections::{BTreeMap, BTreeSet};

use telorun_deploy_protocol::shapes::{ConfigurationChange, ConfigurationChangeResource};

use super::publication::RecordedMount;
use super::rows::{DeploymentRow, EnvironmentRow};
use crate::error::Failure;
use crate::sealing::data_keys::{DataKey, SealedField};
use crate::store::records::{insert, select};
use crate::store::{placeholders, texts, Tx};
use crate::{record, values};

record! {
    pub struct VariableRow of "variables" {
        environment_id: String,
        name: String,
        secret: bool,
        sealed_value: Vec<u8>,
        fingerprint: String,
        bytes: i64,
        updated_at: i64,
        updated_by_json: String,
    }
}

record! {
    pub struct NeedRow of "need_values" {
        environment_id: String,
        need: String,
        fields_json: String,
        sealed_values: Vec<u8>,
        fingerprint: String,
        bytes: i64,
        updated_at: i64,
        updated_by_json: String,
    }
}

record! {
    /// A value a deployment took. An erased one keeps its name and loses the rest.
    pub struct RecordedVariableRow of "deployment_variables" {
        deployment_id: String,
        name: String,
        secret: bool,
        sealed_value: Option<Vec<u8>>,
        fingerprint: Option<String>,
    }
}

record! {
    pub struct RecordedNeedRow of "deployment_needs" {
        deployment_id: String,
        need: String,
        fields_json: String,
        sealed_values: Vec<u8>,
        fingerprint: String,
    }
}

pub fn variable_field(environment: &str, name: &str) -> SealedField {
    SealedField { of: "variable", id: format!("{environment}/{name}"), field: "value" }
}

pub fn need_field(environment: &str, need: &str) -> SealedField {
    SealedField { of: "need", id: format!("{environment}/{need}"), field: "values" }
}

pub fn recorded_variable_field(deployment: &str, name: &str) -> SealedField {
    SealedField { of: "deployment_variable", id: format!("{deployment}/{name}"), field: "value" }
}

pub fn recorded_need_field(deployment: &str, need: &str) -> SealedField {
    SealedField { of: "deployment_need", id: format!("{deployment}/{need}"), field: "values" }
}

/// What tells a variable from another, with nothing of its value.
pub fn variable_fingerprint(key: &DataKey, name: &str, secret: bool, value: &str) -> String {
    key.fingerprint(&["variable", name, if secret { "secret" } else { "plain" }, value])
}

pub fn need_fingerprint(key: &DataKey, need: &str, values: &BTreeMap<String, String>) -> String {
    let mut parts = vec!["need", need];
    parts.extend(values.iter().flat_map(|(field, value)| [field.as_str(), value.as_str()]));
    key.fingerprint(&parts)
}

/// Copies an environment's saved values into a deployment: they are recorded as they are now.
pub async fn record_values(tx: &Tx<'_>, key: &DataKey, environment: &str, deployment: &str) -> Result<(), Failure> {
    for row in select::<VariableRow>(tx, "WHERE environment_id = ?", values![environment]).await? {
        let value = key.unseal(&row.sealed_value, &variable_field(environment, &row.name))?;
        let recorded = RecordedVariableRow {
            deployment_id: deployment.to_owned(),
            sealed_value: Some(key.seal(&value, &recorded_variable_field(deployment, &row.name))?),
            name: row.name,
            secret: row.secret,
            fingerprint: Some(row.fingerprint),
        };
        insert(tx, &recorded, "").await?;
    }
    for row in select::<NeedRow>(tx, "WHERE environment_id = ?", values![environment]).await? {
        let values = key.unseal(&row.sealed_values, &need_field(environment, &row.need))?;
        let recorded = RecordedNeedRow {
            deployment_id: deployment.to_owned(),
            sealed_values: key.seal(&values, &recorded_need_field(deployment, &row.need))?,
            need: row.need,
            fields_json: row.fields_json,
            fingerprint: row.fingerprint,
        };
        insert(tx, &recorded, "").await?;
    }
    Ok(())
}

/// Copies what one deployment recorded into another of its environment. What was erased there stays erased.
pub async fn copy_values(tx: &Tx<'_>, key: &DataKey, from: &str, to: &str) -> Result<(), Failure> {
    for row in select::<RecordedVariableRow>(tx, "WHERE deployment_id = ?", values![from]).await? {
        let sealed_value = match &row.sealed_value {
            Some(sealed) => {
                let value = key.unseal(sealed, &recorded_variable_field(from, &row.name))?;
                Some(key.seal(&value, &recorded_variable_field(to, &row.name))?)
            }
            None => None,
        };
        insert(tx, &RecordedVariableRow { deployment_id: to.to_owned(), sealed_value, ..row }, "").await?;
    }
    for row in select::<RecordedNeedRow>(tx, "WHERE deployment_id = ?", values![from]).await? {
        let values = key.unseal(&row.sealed_values, &recorded_need_field(from, &row.need))?;
        let sealed_values = key.seal(&values, &recorded_need_field(to, &row.need))?;
        insert(tx, &RecordedNeedRow { deployment_id: to.to_owned(), sealed_values, ..row }, "").await?;
    }
    Ok(())
}

/// The variables a deployment recorded whose values were erased since.
pub async fn erased_names(tx: &Tx<'_>, deployment: &str) -> Result<Vec<String>, Failure> {
    let sql = "SELECT name FROM deployment_variables WHERE deployment_id = ? AND sealed_value IS NULL ORDER BY name";
    tx.all(sql, values![deployment]).await?.into_iter().map(|mut row| row.take("name")).collect()
}

/// Fingerprints by name, of each of `holders`.
type Held = BTreeMap<String, BTreeMap<String, Option<String>>>;

async fn held(tx: &Tx<'_>, table: &str, holder: &str, name: &str, holders: &[String]) -> Result<Held, Failure> {
    let sql = format!(
        "SELECT {holder} AS holder, {name} AS name, fingerprint FROM {table} WHERE {holder} IN {}",
        placeholders(holders.len())
    );
    let mut held = Held::new();
    for mut row in tx.all(&sql, texts(holders)).await? {
        let of: String = row.take("holder")?;
        held.entry(of).or_default().insert(row.take("name")?, row.take("fingerprint")?);
    }
    Ok(held)
}

/// What of each environment is saved and not deployed. One whose current deployment holds everything, and
/// one without a current deployment, is left out.
pub async fn configuration_changes(
    tx: &Tx<'_>,
    environments: &[EnvironmentRow],
) -> Result<BTreeMap<String, ConfigurationChange>, Failure> {
    let running: Vec<(&EnvironmentRow, &String)> =
        environments.iter().filter_map(|row| Some((row, row.current_deployment_id.as_ref()?))).collect();
    let mut changes = BTreeMap::new();
    if running.is_empty() {
        return Ok(changes);
    }
    let ids: Vec<String> = running.iter().map(|(row, _)| row.id.clone()).collect();
    let currents: Vec<String> = running.iter().map(|(_, current)| (*current).clone()).collect();
    let saved_variables = held(tx, "variables", "environment_id", "name", &ids).await?;
    let saved_needs = held(tx, "need_values", "environment_id", "need", &ids).await?;
    let held_variables = held(tx, "deployment_variables", "deployment_id", "name", &currents).await?;
    let held_needs = held(tx, "deployment_needs", "deployment_id", "need", &currents).await?;
    let rest = format!("WHERE id IN {}", placeholders(currents.len()));
    let deployments: Vec<DeploymentRow> = select(tx, &rest, texts(&currents)).await?;
    let mut volumes: BTreeMap<String, BTreeMap<String, (String, i64)>> = BTreeMap::new();
    let sql = format!(
        "SELECT id, environment_id, need, size_mib FROM volumes WHERE need IS NOT NULL AND environment_id IN {}",
        placeholders(ids.len())
    );
    for mut row in tx.all(&sql, texts(&ids)).await? {
        let of: String = row.take("environment_id")?;
        let volume = (row.take("id")?, row.take("size_mib")?);
        volumes.entry(of).or_default().insert(row.take("need")?, volume);
    }
    for (row, current) in running {
        let deployment = deployments.iter().find(|deployment| &deployment.id == current);
        let deployment =
            deployment.ok_or_else(|| Failure::internal(format!("the current deployment of {} is gone", row.id)))?;
        let mut resources = Vec::new();
        if row.cpu_millicores != deployment.cpu_millicores {
            resources.push(ConfigurationChangeResource::CpuMillicores);
        }
        if row.memory_mib != deployment.memory_mib {
            resources.push(ConfigurationChangeResource::MemoryMiB);
        }
        let timeouts = (row.start_seconds, row.drain_seconds, row.stop_seconds);
        if timeouts != (deployment.start_seconds, deployment.drain_seconds, deployment.stop_seconds) {
            resources.push(ConfigurationChangeResource::Timeouts);
        }
        let change = ConfigurationChange {
            variables: differing(saved_variables.get(&row.id), held_variables.get(current)),
            needs: differing(saved_needs.get(&row.id), held_needs.get(current)),
            resources,
            volumes: changed_volumes(volumes.get(&row.id), deployment)?,
        };
        let nothing = change.variables.is_empty()
            && change.needs.is_empty()
            && change.resources.is_empty()
            && change.volumes.is_empty();
        if !nothing {
            changes.insert(row.id.clone(), change);
        }
    }
    Ok(changes)
}

/// The directories whose volume is another, or of another size, than the current deployment was given.
fn changed_volumes(
    attached: Option<&BTreeMap<String, (String, i64)>>,
    deployment: &DeploymentRow,
) -> Result<Vec<String>, Failure> {
    // Nobody here knows what size those of one found running have.
    if deployment.adopted {
        return Ok(Vec::new());
    }
    let mounts: Vec<RecordedMount> =
        deployment.mounts_json.as_deref().map(serde_json::from_str).transpose()?.unwrap_or_default();
    let mounted: BTreeMap<String, (String, i64)> =
        mounts.into_iter().map(|mount| (mount.need, (mount.volume_id, mount.size_mib))).collect();
    let empty = BTreeMap::new();
    let attached = attached.unwrap_or(&empty);
    let names: BTreeSet<&String> = attached.keys().chain(mounted.keys()).collect();
    Ok(names.into_iter().filter(|name| attached.get(*name) != mounted.get(*name)).cloned().collect())
}

/// The names of one side alone, or of other content; one erased from the record is of other content.
fn differing(
    saved: Option<&BTreeMap<String, Option<String>>>,
    held: Option<&BTreeMap<String, Option<String>>>,
) -> Vec<String> {
    let empty = BTreeMap::new();
    let (saved, held) = (saved.unwrap_or(&empty), held.unwrap_or(&empty));
    let names: BTreeSet<&String> = saved.keys().chain(held.keys()).collect();
    let same = |name: &String| match (saved.get(name), held.get(name)) {
        (Some(Some(saved)), Some(Some(held))) => saved == held,
        _ => false,
    };
    names.into_iter().filter(|name| !same(name)).cloned().collect()
}

/// What a write of an environment's value is, for an environment awaiting its adoption after a restore.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ValueKind {
    Variable,
    Need,
}

impl ValueKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Variable => "variable",
            Self::Need => "need",
        }
    }
}

/// Notes that a value was set or unset, where the environment awaits its adoption after a restore: what is
/// written now is kept whatever its agent reports.
pub async fn note_value_written(tx: &Tx<'_>, environment: &str, kind: ValueKind, name: &str) -> Result<(), Failure> {
    let sql = "INSERT INTO restore_value_writes (environment_id, kind, name) SELECT ?, ?, ? \
               WHERE EXISTS (SELECT 1 FROM environments WHERE id = ? AND awaiting_adoption = 1) \
               ON CONFLICT (environment_id, kind, name) DO NOTHING";
    tx.run(sql, values![environment, kind.as_str(), name, environment]).await?;
    Ok(())
}

/// Settles an environment's adoption after a restore: its values are its own again, and nothing is noted.
pub async fn settle_adoption(tx: &Tx<'_>, environment: &str) -> Result<(), Failure> {
    let awaiting = "SELECT 1 AS found FROM environments WHERE id = ? AND awaiting_adoption = 1";
    if tx.exists(awaiting, values![environment]).await? {
        tx.run("UPDATE environments SET awaiting_adoption = 0 WHERE id = ?", values![environment]).await?;
        tx.run("DELETE FROM restore_value_writes WHERE environment_id = ?", values![environment]).await?;
    }
    Ok(())
}
