//! Draining a target: it takes no new environment, and what runs there moves to another, a few environments at
//! a time, each by a deployment of what it runs whose new instances are ready before the old stop. No Node
//! twin.
//!
//! A move is a deployment with trigger `drain` whose target is the destination while its environment is still
//! bound to the source: the destination is sent it, the source keeps serving, and the environment changes
//! target in the transaction that learns the destination's instances are healthy. One that fails leaves it
//! where it was, blocked until the target is drained again.

use std::collections::BTreeMap;

use serde_json::json;
use telo_agent_protocol::{AbsentEnvironment, ClosurePlatform, DesiredEnvironment};
use telorun_deploy_protocol::shapes::{
    DeploymentError, DeploymentStatus, Principal, SetDrain, TargetDrain, TargetMove, TargetMoveStatus,
};
use telorun_deploy_protocol::{OutcomeCode, ProblemCode};

use super::copy_moves;
use super::deployments::{deployment_summary, finish, parsed, record_move};
use super::desired_items::{put_item, touch_target, Item, ItemKind};
use super::environments::environment_by_id;
use super::forwards;
use super::placements::{default_target_id, facts_of, takes, target_by_id};
use super::publication::publish_environment;
use super::rows::{DeploymentRow, EnvironmentRow, TargetRow};
use super::values::erased_names;
use crate::bounds::{BASE_DOMAINS, DETAIL_CHARACTERS, DRAIN_MOVES};
use crate::error::Failure;
use crate::host::Host;
use crate::identity::audit::{audit, Audited};
use crate::identity::caller::{system, Origin};
use crate::instants::instant;
use crate::protocol::refusal::Refusal;
use crate::sealing::data_keys::DataKeys;
use crate::store::records::{by_id, select, select_one};
use crate::store::Tx;
use crate::{in_read, in_write, values};

/// A target being drained, as its row holds it.
pub struct Drain {
    pub source: String,
    pub to: String,
    pub started_at: i64,
    pub started_by: Principal,
    /// Moves that failed before it are tried again.
    pub attempt_at: i64,
}

impl Drain {
    pub fn of(target: &TargetRow) -> Result<Option<Self>, Failure> {
        let (Some(to), Some(started_at), Some(by), Some(attempt_at)) = (
            &target.drain_to_target_id,
            target.drain_started_at,
            &target.drain_started_by_json,
            target.drain_attempt_at,
        ) else {
            return Ok(None);
        };
        Ok(Some(Self {
            source: target.id.clone(),
            to: to.clone(),
            started_at,
            started_by: serde_json::from_str(by)?,
            attempt_at,
        }))
    }
}

/// Whether the environment `of` names is blocked, as SQL taking the destination, the attempt and the destination:
/// its newest move there is of this attempt and failed.
fn blocked_sql(of: &str) -> String {
    format!(
        "EXISTS (SELECT 1 FROM deployments d WHERE d.environment_id = {of}.id AND d.trigger_name = 'drain' \
         AND d.target_id = ? AND d.created_at >= ? AND d.status = 'failed' AND d.sequence = (SELECT max(m.sequence) \
         FROM deployments m WHERE m.environment_id = {of}.id AND m.trigger_name = 'drain' AND m.target_id = ?))"
    )
}

/// Every drained target's counts, by id.
pub async fn drain_views(tx: &Tx<'_>, rows: &[TargetRow]) -> Result<BTreeMap<String, TargetDrain>, Failure> {
    let mut views = BTreeMap::new();
    for row in rows {
        let Some(drain) = Drain::of(row)? else { continue };
        let count = |sql: String, values: Vec<crate::store::Value>| async move {
            match tx.get(&sql, values).await? {
                Some(mut row) => row.take::<i64>("found"),
                None => Ok(0),
            }
        };
        let remaining =
            count("SELECT count(*) AS found FROM environments WHERE target_id = ?".to_owned(), values![&row.id])
                .await?;
        let moving = count(
            "SELECT count(*) AS found FROM deployments d JOIN environments e ON e.id = d.environment_id \
             WHERE e.target_id = ? AND d.target_id = ? AND d.trigger_name = 'drain' AND d.finished_at IS NULL"
                .to_owned(),
            values![&row.id, &drain.to],
        )
        .await?
            + binding_moves(tx, &row.id).await?;
        let blocked = count(
            format!("SELECT count(*) AS found FROM environments e WHERE e.target_id = ? AND {}", blocked_sql("e")),
            values![&row.id, &drain.to, drain.attempt_at, &drain.to],
        )
        .await?;
        views.insert(
            row.id.clone(),
            TargetDrain {
                to_target_id: drain.to,
                started_at: instant(drain.started_at),
                started_by: drain.started_by,
                remaining,
                moving,
                blocked,
            },
        );
    }
    Ok(views)
}

/// How an environment's move off a drained target stands.
pub async fn move_of(tx: &Tx<'_>, drain: &Drain, environment: &EnvironmentRow) -> Result<TargetMove, Failure> {
    let rest = "WHERE environment_id = ? AND trigger_name = 'drain' AND target_id = ? ORDER BY sequence DESC LIMIT 1";
    let last: Option<DeploymentRow> = select_one(tx, rest, values![&environment.id, &drain.to]).await?;
    let summary = last.as_ref().map(deployment_summary).transpose()?;
    let of = |status, error| TargetMove { status, deployment: summary.clone(), error };
    if environment.target_id != drain.source {
        return Ok(of(TargetMoveStatus::Moved, None));
    }
    if copy_moves::binding_moves(tx, &environment.id).await? {
        return Ok(of(TargetMoveStatus::Moving, None));
    }
    Ok(match &last {
        Some(row) if row.finished_at.is_none() => of(TargetMoveStatus::Moving, None),
        Some(row) if row.created_at >= drain.attempt_at && row.status == DeploymentStatus::Failed.as_str() => {
            of(TargetMoveStatus::Blocked, parsed(row.error_json.as_deref())?)
        }
        _ => of(TargetMoveStatus::Waiting, None),
    })
}

/// Where a drain moves what runs on `source`: the destination named, or the one there can be. One that
/// cannot take it is `placement_required`; one whose base domains would be too many, or another than an
/// earlier drain of the source moved its environments to, is refused at `/body/toTargetId`.
async fn destination(tx: &Tx<'_>, source: &TargetRow, body: &SetDrain) -> Result<TargetRow, Failure> {
    let refused = |message: &str| -> Failure {
        let refusal = Refusal::new(ProblemCode::PlacementRequired).detail(message);
        refusal.error("/body/toTargetId", "unusable", message).into()
    };
    let held = Drain::of(source)?.map(|drain| drain.to);
    let named = match (&body.to_target_id, held) {
        (Some(named), Some(held)) if *named != held => {
            let message = "is not where the target is being drained to: undrain it first";
            return Err(Refusal::unprocessable("/body/toTargetId", message).into());
        }
        (Some(named), _) => Some(named.clone()),
        (None, held) => held,
    };
    let chosen = match named {
        Some(id) => target_by_id(tx, &id).await?.ok_or_else(|| refused("There is no such target."))?,
        None => chosen(tx, source).await?.ok_or_else(|| {
            refused("There is no other target, or several and none is the default placement: name one.")
        })?,
    };
    if chosen.id == source.id {
        return Err(refused("A target cannot be drained to itself."));
    }
    if chosen.drain_to_target_id.is_some() {
        return Err(refused("The target named is drained itself."));
    }
    if chosen.facts_json.is_none() {
        return Err(refused("No machine has enrolled as the target named yet."));
    }
    let sql = "SELECT DISTINCT e.project_id AS id, p.name AS name FROM environments e JOIN projects p \
               ON p.id = e.project_id WHERE e.target_id = ? ORDER BY e.project_id";
    let mut excluded = Vec::new();
    for mut row in tx.all(sql, values![&source.id]).await? {
        let (id, name): (String, String) = (row.take("id")?, row.take("name")?);
        if !takes(&chosen, Some(&id))? {
            excluded.push(name);
        }
    }
    if !excluded.is_empty() {
        return Err(refused(&format!("The target named does not admit the projects {}.", excluded.join(", "))));
    }
    let count = |sql: &'static str, target: String| async move {
        Ok::<_, Failure>(match tx.get(sql, values![target]).await? {
            Some(mut row) => row.take::<i64>("found")?,
            None => 0,
        })
    };
    let held = "SELECT count(*) AS found FROM base_domains WHERE target_id = ?";
    let together = count(held, source.id.clone()).await? + count(held, chosen.id.clone()).await?;
    if together > BASE_DOMAINS as i64 {
        let message = format!(
            "would hold {together} base domains once the drained target's are given to it, and a target holds at \
             most {BASE_DOMAINS}"
        );
        return Err(Refusal::unprocessable("/body/toTargetId", &message).into());
    }
    let elsewhere = "SELECT t.name AS name FROM environments e JOIN targets t ON t.id = e.target_id \
                     WHERE e.target_id NOT IN (?, ?) AND e.base_domain IN (SELECT domain FROM base_domains \
                     WHERE target_id = ? OR drained_from_target_id = ?) ORDER BY t.name LIMIT 1";
    let values = values![&source.id, &chosen.id, &source.id, &source.id];
    if let Some(mut row) = tx.get(elsewhere, values).await? {
        let name: String = row.take("name")?;
        let message = format!(
            "is not {name}, which runs what an earlier drain of this target moved under its base domains: name {name}"
        );
        return Err(Refusal::unprocessable("/body/toTargetId", &message).into());
    }
    Ok(chosen)
}

/// The destination a drain naming none takes: the default placement, else the only other target.
async fn chosen(tx: &Tx<'_>, source: &TargetRow) -> Result<Option<TargetRow>, Failure> {
    if let Some(id) = default_target_id(tx).await?.filter(|id| *id != source.id) {
        if let Some(target) = target_by_id(tx, &id).await?.filter(|target| target.drain_to_target_id.is_none()) {
            return Ok(Some(target));
        }
    }
    let rest = "WHERE id <> ? AND deleted_at IS NULL AND drain_to_target_id IS NULL ORDER BY id LIMIT 2";
    let mut others: Vec<TargetRow> = select(tx, rest, values![&source.id]).await?;
    Ok(if others.len() == 1 { others.pop() } else { None })
}

/// Starts a drain, or tries its blocked moves again, as `caller`: every stage and the default placement
/// naming the target name the destination from now on.
pub async fn drain(
    tx: &Tx<'_>,
    source: &TargetRow,
    body: &SetDrain,
    caller: &Principal,
    origin: &Origin,
) -> Result<(), Failure> {
    let to = destination(tx, source, body).await?;
    let started_by = serde_json::to_string(caller)?;
    tx.run(
        "UPDATE targets SET drain_to_target_id = ?, drain_started_at = coalesce(drain_started_at, ?), \
         drain_started_by_json = coalesce(drain_started_by_json, ?), drain_attempt_at = ?, version = version + 1, \
         updated_at = ? WHERE id = ?",
        values![&to.id, tx.now, &started_by, tx.now, tx.now, &source.id],
    )
    .await?;
    let sql = "SELECT id, project_id FROM stages WHERE target_id = ? ORDER BY id";
    for mut row in tx.all(sql, values![&source.id]).await? {
        let (stage, project): (String, String) = (row.take("id")?, row.take("project_id")?);
        let sql = "UPDATE stages SET target_id = ?, version = version + 1, updated_at = ? WHERE id = ?";
        tx.run(sql, values![&to.id, tx.now, &stage]).await?;
        let metadata = json!({ "targetId": to.id, "drainedTargetId": source.id });
        let entry = Audited {
            actor: caller,
            action: "stage.updated",
            target: Some(("stage", &stage)),
            project: Some(&project),
            metadata,
        };
        audit(tx, entry, origin).await?;
    }
    let sql = "UPDATE default_placement SET target_id = ?, set_at = ?, set_by_json = ? WHERE target_id = ?";
    if tx.run(sql, values![&to.id, tx.now, &started_by, &source.id]).await? > 0 {
        let metadata = json!({ "drainedTargetId": source.id });
        let entry = Audited {
            actor: caller,
            action: "default_placement.set",
            target: Some(("target", &to.id)),
            project: None,
            metadata,
        };
        audit(tx, entry, origin).await?;
    }
    tx.wake(super::deployments::DEPLOYMENTS_TOPIC);
    Ok(())
}

/// Stops a drain: moves not yet cut over are canceled, the app serving where it was; those past it — the source
/// told to stop for a volume's final round, or its forward given the routes — finish, and what moved stays.
pub async fn undrain(tx: &Tx<'_>, keys: &DataKeys, source: &TargetRow) -> Result<(), Failure> {
    let Some(drain) = Drain::of(source)? else { return Ok(()) };
    let sql = "SELECT d.id AS id FROM deployments d JOIN environments e ON e.id = d.environment_id \
               WHERE e.target_id = ? AND d.target_id = ? AND d.trigger_name = 'drain' AND d.finished_at IS NULL \
               AND NOT EXISTS (SELECT 1 FROM volume_copies c WHERE c.deployment_id = d.id AND c.stopped_at IS NOT NULL) \
               AND NOT EXISTS (SELECT 1 FROM forwards f WHERE f.deployment_id = d.id AND f.routes_written = 1) \
               ORDER BY d.id";
    for mut row in tx.all(sql, values![&source.id, &drain.to]).await? {
        let id: String = row.take("id")?;
        let Some(row) = by_id::<DeploymentRow>(tx, &id).await? else { continue };
        finish(tx, &id, DeploymentStatus::Canceled, "The drain was stopped.", None).await?;
        // One put in place on the destination is taken off it.
        if super::publication::is_applied(&row.status) {
            publish_environment(tx, keys, &row.environment_id).await?;
        }
    }
    copy_moves::bindings_stopped(tx, &source.id).await?;
    tx.run(
        "UPDATE targets SET drain_to_target_id = NULL, drain_started_at = NULL, drain_started_by_json = NULL, \
         drain_attempt_at = NULL, version = version + 1, updated_at = ? WHERE id = ?",
        values![tx.now, &source.id],
    )
    .await?;
    Ok(())
}

/// Begins the moves there is room for on every drained target, each target in a transaction of its own; one whose
/// moves cannot be begun is logged and leaves the others to be.
pub async fn tend(host: &Host) -> Result<(), Failure> {
    let store = &host.store;
    let drained = in_read!(store, tx => {
        let sql = "SELECT id FROM targets WHERE drain_to_target_id IS NOT NULL AND deleted_at IS NULL ORDER BY id";
        tx.all(sql, values![]).await
    })?;
    for mut row in drained {
        let id: String = row.take("id")?;
        if let Err(failure) = in_write!(store, tx => begin_moves(&tx, &host.keys, &id).await) {
            tracing::error!(target_id = id, error = %failure, "a drained target's moves could not be begun");
        }
    }
    Ok(())
}

async fn begin_moves(tx: &Tx<'_>, keys: &DataKeys, source: &str) -> Result<(), Failure> {
    let Some(target) = target_by_id(tx, source).await? else { return Ok(()) };
    let Some(drain) = Drain::of(&target)? else { return Ok(()) };
    let Some(destination) = target_by_id(tx, &drain.to).await? else { return Ok(()) };
    // A session or share that was the last thing left ended since the last move: nothing else brings it here.
    hand_over(tx, source, &drain.to).await?;
    let sql = "SELECT count(*) AS found FROM deployments d JOIN environments e ON e.id = d.environment_id \
               WHERE e.target_id = ? AND d.target_id = ? AND d.trigger_name = 'drain' AND d.finished_at IS NULL";
    let moving: i64 = match tx.get(sql, values![source, &drain.to]).await? {
        Some(mut row) => row.take("found")?,
        None => 0,
    };
    let moving = moving + binding_moves(tx, source).await?;
    if moving >= DRAIN_MOVES {
        return Ok(());
    }
    // One running another deployment, being moved, or blocked waits; those without volumes go first.
    let rest = format!(
        "WHERE target_id = ? AND NOT EXISTS (SELECT 1 FROM deployments u WHERE u.environment_id = environments.id \
         AND u.finished_at IS NULL) AND NOT EXISTS (SELECT 1 FROM volume_copies c WHERE c.environment_id = \
         environments.id AND c.ended_at IS NULL) AND NOT {} ORDER BY CASE WHEN EXISTS (SELECT 1 FROM volumes v \
         WHERE v.environment_id = environments.id) THEN 1 ELSE 0 END, id LIMIT ?",
        blocked_sql("environments")
    );
    let values = values![source, &drain.to, drain.attempt_at, &drain.to, DRAIN_MOVES - moving];
    let candidates: Vec<EnvironmentRow> = select(tx, &rest, values).await?;
    for environment in candidates {
        begin_move(tx, keys, &drain, &target, &destination, &environment).await?;
    }
    Ok(())
}

async fn begin_move(
    tx: &Tx<'_>,
    keys: &DataKeys,
    drain: &Drain,
    source: &TargetRow,
    destination: &TargetRow,
    environment: &EnvironmentRow,
) -> Result<(), Failure> {
    let current: Option<DeploymentRow> = match &environment.current_deployment_id {
        Some(id) if environment.deleted_at.is_none() => by_id(tx, id).await?,
        _ => None,
    };
    // Nothing runs: only where it is bound moves, once its volumes are copied.
    let Some(current) = current else { return move_running_nothing(tx, keys, source, destination, environment).await };
    let platform: Option<ClosurePlatform> = parsed(current.platform_json.as_deref())?;
    let there = facts_of(destination)?.and_then(|facts| facts.platform);
    let same_platform = match (&platform, &there) {
        (Some(here), Some(there)) => here.os == there.os && here.arch == there.arch,
        _ => false,
    };
    if environment.suspended {
        if same_platform {
            return move_running_nothing(tx, keys, source, destination, environment).await;
        }
        let detail = format!(
            "it is suspended, and what it runs was prepared for another platform than the destination's: resume it, \
             then drain {} again",
            source.name
        );
        return blocked(
            tx,
            keys,
            drain,
            destination,
            environment,
            &current,
            ProblemCode::EnvironmentSuspended.as_str(),
            &detail,
        )
        .await;
    }
    if let Some(detail) = super::volumes::unheld_refusal(tx, environment).await? {
        let code = OutcomeCode::StorageUnavailable.as_str();
        return blocked(tx, keys, drain, destination, environment, &current, code, &detail).await;
    }
    let erased = erased_names(tx, &current.id).await?;
    if !erased.is_empty() {
        let detail = format!("{} of what it runs were erased: redeploy it, then drain again", erased.join(", "));
        let code = ProblemCode::RecordedValueErased.as_str();
        return blocked(tx, keys, drain, destination, environment, &current, code, &detail).await;
    }
    let stored =
        tx.exists("SELECT 1 AS found FROM closures WHERE closure_key = ?", values![&current.closure_key]).await?;
    let archived = match crate::model::deployments::archive_digest_of(&serde_json::from_str(&current.version_json)?) {
        Some(digest) => {
            let named = values![&environment.project_id, &digest];
            tx.exists("SELECT 1 AS found FROM archives WHERE project_id = ? AND digest = ?", named).await?
        }
        None => true,
    };
    if !(same_platform && stored) && !archived {
        let detail = "it must be prepared again for the destination, and its archive is no longer kept";
        return blocked(
            tx,
            keys,
            drain,
            destination,
            environment,
            &current,
            ProblemCode::VersionUnavailable.as_str(),
            detail,
        )
        .await;
    }
    // One with addresses is moved only where its source can forward them.
    let addressed = !forwards::routes_on(tx, &source.id, &environment.id).await?.is_empty();
    if let (true, Err(why)) = (addressed, forwards::edge_of(destination)?) {
        let code = OutcomeCode::RoutingUnavailable.as_str();
        return blocked(tx, keys, drain, destination, environment, &current, code, &why).await;
    }
    let row = record_move(tx, keys, environment, &current, &destination.id, &drain.started_by).await?;
    if let Some(why) = forwards::begin(tx, environment, source, destination, Some(&row.id)).await? {
        return Err(Failure::internal(format!("a move's forward was judged twice otherwise: {why}")));
    }
    copy_moves::begin(tx, environment, Some(&row.id), &source.id, &destination.id).await?;
    Ok(())
}

/// Moves an environment that runs nothing: its volumes are copied first, its binding at once where it has none.
async fn move_running_nothing(
    tx: &Tx<'_>,
    keys: &DataKeys,
    source: &TargetRow,
    destination: &TargetRow,
    environment: &EnvironmentRow,
) -> Result<(), Failure> {
    if copy_moves::begin(tx, environment, None, &source.id, &destination.id).await? {
        return Ok(());
    }
    move_binding(tx, keys, source, destination, environment).await
}

/// The environments of `source` whose binding waits for their volumes' copies.
async fn binding_moves(tx: &Tx<'_>, source: &str) -> Result<i64, Failure> {
    let sql = "SELECT CAST(count(DISTINCT environment_id) AS bigint) AS found FROM volume_copies \
               WHERE sender_target_id = ? AND deployment_id IS NULL AND ended_at IS NULL";
    Ok(match tx.get(sql, values![source]).await? {
        Some(mut row) => row.take("found")?,
        None => 0,
    })
}

/// Records a move that cannot be made, failed at once: the environment counts as blocked.
#[allow(clippy::too_many_arguments)]
async fn blocked(
    tx: &Tx<'_>,
    keys: &DataKeys,
    drain: &Drain,
    destination: &TargetRow,
    environment: &EnvironmentRow,
    current: &DeploymentRow,
    code: &str,
    detail: &str,
) -> Result<(), Failure> {
    let row = record_move(tx, keys, environment, current, &destination.id, &drain.started_by).await?;
    let error = DeploymentError {
        code: code.to_owned(),
        message: "The environment cannot be moved where its target is drained to.".to_owned(),
        detail: Some(detail.chars().take(DETAIL_CHARACTERS).collect()),
        diagnostics: None,
    };
    finish(tx, &row.id, DeploymentStatus::Failed, &error.message, Some(&error)).await
}

/// Binds an environment running nothing to the destination; its addresses, where it has any there, are forwarded
/// with nothing waiting for that.
pub(crate) async fn move_binding(
    tx: &Tx<'_>,
    keys: &DataKeys,
    source: &TargetRow,
    destination: &TargetRow,
    environment: &EnvironmentRow,
) -> Result<(), Failure> {
    if let Some(why) = forwards::begin(tx, environment, source, destination, None).await? {
        tracing::warn!(environment = environment.id, why, "its addresses are not forwarded");
    }
    bind(tx, &environment.id, &source.id, &destination.id).await?;
    // Its volumes are where it is, those its agent never heard of included.
    copy_moves::rebind(tx, environment, &destination.id).await?;
    for volume in
        super::volumes::volumes_of(tx, &environment.id).await?.into_iter().filter(|volume| volume.generation > 0)
    {
        super::publication::publish_volume(tx, &volume, true).await?;
    }
    publish_environment(tx, keys, &environment.id).await?;
    hand_over(tx, &source.id, &destination.id).await
}

async fn bind(tx: &Tx<'_>, environment: &str, source: &str, destination: &str) -> Result<(), Failure> {
    tx.run(
        "UPDATE environments SET target_id = ?, moved_from_target_id = ?, moved_at = ?, version = version + 1, \
         updated_at = ? WHERE id = ?",
        values![destination, source, tx.now, tx.now, environment],
    )
    .await?;
    // What the source said of it is no observation of the destination's: the destination's next report says.
    tx.run("DELETE FROM environment_observations WHERE environment_id = ?", values![environment]).await?;
    Ok(())
}

/// A move whose new instances are healthy: the environment is the destination's from now on, and the source
/// runs it no more. Called before the environment is published.
pub async fn cut_over(tx: &Tx<'_>, row: &DeploymentRow) -> Result<(), Failure> {
    let environment = environment_by_id(tx, &row.environment_id).await?;
    if environment.target_id == row.target_id {
        return Ok(());
    }
    bind(tx, &environment.id, &environment.target_id, &row.target_id).await?;
    hand_over(tx, &environment.target_id, &row.target_id).await
}

/// An environment a restore older than its move left bound to `source`, taken as `destination`'s agent runs it:
/// bound there, as its move had, with what follows from that.
pub async fn place_adopted(tx: &Tx<'_>, environment: &str, source: &str, destination: &str) -> Result<(), Failure> {
    forwards::adopted_elsewhere(tx, environment, source, destination).await?;
    bind(tx, environment, source, destination).await?;
    let sql = "UPDATE environments SET moved_named_target_id = NULL WHERE id = ?";
    tx.run(sql, values![environment]).await?;
    // The source is told where it runs, above whatever it said it holds since the restore.
    let row = environment_by_id(tx, environment).await?;
    let above = row.desired_generation.max(row.generation_floor.unwrap_or(0));
    let absent = AbsentEnvironment {
        environment_id: environment.to_owned(),
        generation: 1,
        purge: false,
        moved_to_target_id: Some(destination.to_owned()),
    };
    let item = Item { target: source, kind: ItemKind::Environment, id: environment };
    put_item(tx, &item, false, &DesiredEnvironment::Absent(absent), above).await?;
    hand_over(tx, source, destination).await
}

/// Once nothing is left on a drained target, the restorable, its live sessions and its shares included, its base domains are the destination's,
/// after its own: no address changes.
async fn hand_over(tx: &Tx<'_>, source: &str, destination: &str) -> Result<(), Failure> {
    let left = "SELECT 1 AS found FROM environments WHERE target_id = ? UNION ALL \
                SELECT 1 AS found FROM volumes WHERE target_id = ? UNION ALL \
                SELECT 1 AS found FROM sessions WHERE target_id = ? AND status <> 'stopped' UNION ALL \
                SELECT 1 AS found FROM shares WHERE target_id = ?";
    if tx.exists(left, values![source, source, source, source]).await? {
        return Ok(());
    }
    let after = match tx
        .get("SELECT max(target_ordinal) AS last FROM base_domains WHERE target_id = ?", values![destination])
        .await?
    {
        Some(mut row) => row.take::<Option<i64>>("last")?.map_or(0, |last| last + 1),
        None => 0,
    };
    let sql = "SELECT id, domain FROM base_domains WHERE target_id = ? ORDER BY target_ordinal";
    let mut handed = Vec::new();
    for (at, mut row) in tx.all(sql, values![source]).await?.into_iter().enumerate() {
        let (id, domain): (String, String) = (row.take("id")?, row.take("domain")?);
        tx.run(
            "UPDATE base_domains SET target_id = ?, target_ordinal = ?, drained_from_target_id = ? WHERE id = ?",
            values![destination, after + at as i64, source, &id],
        )
        .await?;
        handed.push(domain);
    }
    if handed.is_empty() {
        return Ok(());
    }
    let sql = "UPDATE targets SET default_base_domain = NULL, version = version + 1, updated_at = ? WHERE id = ?";
    tx.run(sql, values![tx.now, source]).await?;
    let sql = "UPDATE targets SET version = version + 1, updated_at = ? WHERE id = ?";
    tx.run(sql, values![tx.now, destination]).await?;
    touch_target(tx, source).await?;
    touch_target(tx, destination).await?;
    let actor = system();
    let metadata = json!({ "baseDomains": handed, "drainedTargetId": source });
    let entry = Audited {
        actor: &actor,
        action: "target.base_domains_handed_over",
        target: Some(("target", destination)),
        project: None,
        metadata,
    };
    audit(tx, entry, &Origin::default()).await
}

/// Whether a target is where a drain moves environments to.
pub async fn is_destination(tx: &Tx<'_>, target: &str) -> Result<bool, Failure> {
    tx.exists("SELECT 1 AS found FROM targets WHERE drain_to_target_id = ?", values![target]).await
}
