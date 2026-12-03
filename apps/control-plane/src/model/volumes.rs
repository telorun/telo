//! Volumes: the durable directories of an environment, which outlive its versions and itself. No Node twin.

use std::collections::{BTreeMap, BTreeSet};

use telorun_deploy_protocol::shapes::VolumeAccess;
use telorun_deploy_protocol::shapes::{StorageOffering, Volume, VolumeState};
use telorun_deploy_protocol::{IdKind, OutcomeCode};

use super::application::Directory;
use super::deployments::outcome;
use super::placements::{facts_of, Facts};
use super::publication::{publish_volume, RecordedMount};
use super::rows::{EnvironmentRow, TargetRow, VolumeRow};
use crate::bounds::{GIB_MIB, RESTORABLE};
use crate::error::Failure;
use crate::instants::{instant, instant_or_null};
use crate::random::new_id;
use crate::store::records::{insert, select};
use crate::store::{placeholders, texts, Tx, Value};
use crate::values;
use telorun_deploy_protocol::shapes::DeploymentError;

pub async fn volumes_of(tx: &Tx<'_>, environment: &str) -> Result<Vec<VolumeRow>, Failure> {
    select(tx, "WHERE environment_id = ? AND state <> 'deleting' ORDER BY id", values![environment]).await
}

/// The offering a volume of an access is made of: the one named, else the target's default.
pub fn offering_of<'a>(
    facts: Option<&'a Facts>,
    access: &str,
    named: Option<&str>,
) -> Result<&'a StorageOffering, String> {
    let offerings = facts.map(|facts| facts.storage_offerings.as_slice()).unwrap_or_default();
    let takes = |offering: &&StorageOffering| offering.access.iter().any(|known| known.as_str() == access);
    match named {
        Some(id) => offerings
            .iter()
            .find(|offering| offering.id == id)
            .filter(takes)
            .ok_or_else(|| format!("the target has no storage {id} that {access} directories may be made of")),
        None => {
            let default =
                |offering: &&StorageOffering| offering.default_for.iter().any(|known| known.as_str() == access);
            let found = offerings.iter().filter(takes);
            found
                .clone()
                .find(default)
                .or_else(|| found.clone().next())
                .ok_or_else(|| format!("the target has no storage {access} directories may be made of"))
        }
    }
}

pub fn new_volume(
    environment: &EnvironmentRow,
    need: &str,
    access: &str,
    size_mib: i64,
    offering: Option<String>,
    now: i64,
) -> Result<VolumeRow, Failure> {
    Ok(VolumeRow {
        id: new_id(IdKind::Volume)?,
        project_id: environment.project_id.clone(),
        app_id: environment.app_id.clone(),
        environment_id: environment.id.clone(),
        target_id: environment.target_id.clone(),
        need: Some(need.to_owned()),
        access: access.to_owned(),
        size_mib,
        capacity_mib: None,
        offering,
        directory: None,
        state: VolumeState::Pending.as_str().to_owned(),
        generation: 0,
        observed_run: None,
        observed_sequence: None,
        used: false,
        detached_at: None,
        detached_from: None,
        deletes_at: None,
        unheld_at: None,
        created_at: now,
        updated_at: now,
    })
}

/// Gives each durable directory of a version its volume: the one the need has, the one it had before, or a
/// new one. Nothing is made of a version that cannot have all of them.
pub async fn attach_volumes(
    tx: &Tx<'_>,
    environment: &EnvironmentRow,
    target: &TargetRow,
    directories: &[Directory],
) -> Result<Result<Vec<RecordedMount>, DeploymentError>, Failure> {
    let facts = facts_of(target)?;
    let volumes = volumes_of(tx, &environment.id).await?;
    let attached: BTreeMap<&str, &VolumeRow> =
        volumes.iter().filter_map(|volume| Some((volume.need.as_deref()?, volume))).collect();
    let of_need = |directory: &&Directory| attached.contains_key(directory.need.as_str());
    let again = |directory: &Directory| {
        volumes.iter().find(|volume| volume.need.is_none() && volume.detached_from.as_ref() == Some(&directory.need))
    };
    let declared: BTreeSet<&str> = directories.iter().map(|directory| directory.need.as_str()).collect();
    let dropped: Vec<&str> = attached
        .iter()
        .filter(|(need, volume)| volume.used && !declared.contains(*need))
        .map(|(need, _)| *need)
        .collect();
    let added: Vec<&str> = directories
        .iter()
        .filter(|directory| !of_need(directory) && again(directory).is_none())
        .map(|directory| directory.need.as_str())
        .collect();
    if !dropped.is_empty() && !added.is_empty() {
        let detail =
            format!("no longer declared: {}; declared without a volume: {}", dropped.join(", "), added.join(", "));
        return Ok(Err(outcome(OutcomeCode::VolumeNeedRenamed, detail)));
    }
    let single = directories.iter().find(|directory| directory.access == "single-writer");
    if let (Some(directory), true) = (single, environment.replicas > 1) {
        let detail =
            format!("{} is single-writer, and the environment runs {} instances", directory.need, environment.replicas);
        return Ok(Err(outcome(OutcomeCode::StorageSingleWriter, detail)));
    }
    let mut planned = Vec::with_capacity(directories.len());
    for directory in directories {
        let held = attached.get(directory.need.as_str()).copied().or_else(|| again(directory));
        let unavailable = |why: String| outcome(OutcomeCode::StorageUnavailable, format!("{}: {why}", directory.need));
        if let Some(volume) = held.filter(|volume| volume.access != directory.access) {
            let why = format!("its volume is {}, and the version asks for {}", volume.access, directory.access);
            return Ok(Err(unavailable(why)));
        }
        if let Some(volume) = held.filter(|volume| volume.unheld_at.is_some()) {
            let detail = unheld_detail(tx, environment, volume).await?;
            return Ok(Err(outcome(OutcomeCode::StorageUnavailable, detail)));
        }
        let named = held.and_then(|volume| volume.offering.as_deref());
        let offering = match offering_of(facts.as_ref(), &directory.access, named) {
            Ok(offering) => offering,
            Err(why) => return Ok(Err(unavailable(why))),
        };
        if let Some(volume) = held.filter(|volume| volume.used && volume.size_mib < directory.size_mib) {
            if !offering.expandable {
                let why = format!(
                    "it holds {} MiB, the version asks for {}, and it cannot grow",
                    volume.size_mib, directory.size_mib
                );
                return Ok(Err(unavailable(why)));
            }
        }
        planned.push((directory, held.cloned(), offering.id.clone()));
    }
    let mut mounts = Vec::with_capacity(planned.len());
    for (directory, held, offering) in planned {
        let mut volume = match held {
            Some(volume) => volume,
            None => {
                let row = new_volume(
                    environment,
                    &directory.need,
                    &directory.access,
                    directory.size_mib,
                    Some(offering),
                    tx.now,
                )?;
                insert(tx, &row, "").await?;
                row
            }
        };
        volume.size_mib = volume.size_mib.max(directory.size_mib);
        volume.need = Some(directory.need.clone());
        tx.run(
            "UPDATE volumes SET need = ?, size_mib = ?, detached_at = NULL, detached_from = NULL, deletes_at = NULL, \
             updated_at = ? WHERE id = ?",
            values![&volume.need, volume.size_mib, tx.now, &volume.id],
        )
        .await?;
        publish_volume(tx, &volume, true).await?;
        mounts.push(RecordedMount {
            need: directory.need.clone(),
            volume_id: volume.id,
            at: directory.at.clone(),
            access: directory.access.clone(),
            size_mib: volume.size_mib,
        });
    }
    Ok(Ok(mounts))
}

/// Once a version serves: its volumes are used, and those it does not mount are detached.
pub async fn settle_volumes(
    tx: &Tx<'_>,
    environment: &EnvironmentRow,
    mounts: &[RecordedMount],
) -> Result<(), Failure> {
    for volume in volumes_of(tx, &environment.id).await? {
        if mounts.iter().any(|mount| mount.volume_id == volume.id) {
            tx.run("UPDATE volumes SET used = 1 WHERE id = ?", values![&volume.id]).await?;
        } else if volume.used && volume.need.is_some() {
            let detached = VolumeRow { need: None, ..volume.clone() };
            tx.run(
                "UPDATE volumes SET need = NULL, detached_at = ?, detached_from = ?, deletes_at = ?, updated_at = ? \
                 WHERE id = ?",
                values![tx.now, &volume.need, tx.now + RESTORABLE, tx.now, &volume.id],
            )
            .await?;
            publish_volume(tx, &detached, true).await?;
        }
    }
    Ok(())
}

/// Has a volume deleted with its data, every copy of it on its way ended and every target holding it sent it absent;
/// one no agent ever heard of is gone at once, as is one its target said it holds none of since a restore. Answers
/// whether it is.
pub async fn delete_volume(tx: &Tx<'_>, volume: &VolumeRow) -> Result<bool, Failure> {
    super::copy_moves::volume_gone(tx, &volume.id).await?;
    if volume.generation == 0 || volume.unheld_at.is_some() {
        if volume.generation > 0 {
            publish_volume(tx, volume, false).await?;
        }
        tx.run("DELETE FROM volumes WHERE id = ?", values![&volume.id]).await?;
        return Ok(true);
    }
    let sql = "UPDATE volumes SET state = 'deleting', need = NULL, updated_at = ? WHERE id = ?";
    tx.run(sql, values![tx.now, &volume.id]).await?;
    publish_volume(tx, &VolumeRow { need: None, ..volume.clone() }, false).await?;
    Ok(false)
}

/// Why nothing may mount an environment's volume its target said, after a restore, it holds none of: the
/// sentence a refusal names, for the first such volume attached to a need; none where there is none.
pub async fn unheld_refusal(tx: &Tx<'_>, environment: &EnvironmentRow) -> Result<Option<String>, Failure> {
    let rest = "WHERE environment_id = ? AND unheld_at IS NOT NULL AND need IS NOT NULL ORDER BY id LIMIT 1";
    let Some(volume) = select(tx, rest, values![&environment.id]).await?.into_iter().next() else { return Ok(None) };
    unheld_detail(tx, environment, &volume).await.map(Some)
}

/// The sentence telling why `volume`, which its target said after a restore it holds none of, is mounted by nothing.
pub async fn unheld_detail(tx: &Tx<'_>, environment: &EnvironmentRow, volume: &VolumeRow) -> Result<String, Failure> {
    let name = |id: String| async move {
        let sql = "SELECT name FROM targets WHERE id = ?";
        Ok::<_, Failure>(match tx.get(sql, values![&id]).await? {
            Some(mut row) => row.take::<String>("name")?,
            None => id,
        })
    };
    let bound = name(volume.target_id.clone()).await?;
    let app = match tx.get("SELECT slug FROM apps WHERE id = ?", values![&environment.app_id]).await? {
        Some(mut row) => row.take::<String>("slug")?,
        None => environment.app_id.clone(),
    };
    let need = volume.need.as_deref().or(volume.detached_from.as_deref()).unwrap_or("none");
    let delete = format!(
        "delete the volume (`telo deploy volumes delete {app} {}`) to start the need empty on {bound}",
        volume.id
    );
    let said = format!(
        "volume `{}` (need `{need}`) was deleted on {bound} after the backup this control plane was restored from",
        volume.id
    );
    Ok(match environment.moved_named_target_id.clone() {
        Some(named) => {
            let named = name(named).await?;
            format!("{said}, and {bound} says the app moved to {named}; bring {named} back to take the app there with its data, or {delete}")
        }
        None => format!("{said}; {delete}"),
    })
}

fn gib(mib: i64) -> i64 {
    (mib + GIB_MIB - 1) / GIB_MIB
}

pub async fn volume_views(tx: &Tx<'_>, rows: &[VolumeRow]) -> Result<Vec<Volume>, Failure> {
    if rows.is_empty() {
        return Ok(Vec::new());
    }
    let named = |table: &str, column: &str, ids: Vec<&String>| -> (String, Vec<Value>) {
        (format!("SELECT id, {column} FROM {table} WHERE id IN {}", placeholders(ids.len())), texts(ids))
    };
    let mut deleted: BTreeMap<String, Option<i64>> = BTreeMap::new();
    let (sql, values) = named("environments", "deleted_at", rows.iter().map(|row| &row.environment_id).collect());
    for mut row in tx.all(&sql, values).await? {
        deleted.insert(row.take("id")?, row.take("deleted_at")?);
    }
    let mut facts: BTreeMap<String, Option<Facts>> = BTreeMap::new();
    let (sql, values) = named("targets", "facts_json", rows.iter().map(|row| &row.target_id).collect());
    for mut row in tx.all(&sql, values).await? {
        let json: Option<String> = row.take("facts_json")?;
        facts.insert(row.take("id")?, json.as_deref().map(serde_json::from_str).transpose()?);
    }
    let offering = |row: &VolumeRow| {
        let id = row.offering.as_deref()?;
        let offerings = &facts.get(&row.target_id)?.as_ref()?.storage_offerings;
        offerings.iter().find(|offering| offering.id == id).cloned()
    };
    Ok(rows
        .iter()
        .map(|row| Volume {
            id: row.id.clone(),
            environment_id: row.environment_id.clone(),
            app_id: row.app_id.clone(),
            need: row.need.clone(),
            access: VolumeAccess::from(row.access.as_str()),
            size_gib: gib(row.size_mib),
            capacity_gib: row.capacity_mib.map(gib),
            offering: offering(row),
            directory: row.directory.clone(),
            state: VolumeState::from(row.state.as_str()),
            detached_at: instant_or_null(row.detached_at),
            detached_from: row.detached_from.clone(),
            deletes_at: instant_or_null(row.deletes_at),
            environment_deleted_at: instant_or_null(deleted.get(&row.environment_id).copied().flatten()),
            created_at: instant(row.created_at),
            updated_at: instant(row.updated_at),
        })
        .collect())
}
