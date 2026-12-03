//! A move that carries volumes. No Node twin.
//!
//! Each volume of the environment is copied from the source to the destination, round after round, while the app
//! serves where it was. (1) At the move's record each sender is sent round 1; once every sender measured its
//! volume the destination's room is judged, and each receiver is sent its side. (2) Once round 1 is verified and
//! the source's forward reached the destination's edge, the move is put in place: the destination holds the
//! environment, its routes in force, waiting for its volumes, and the rounds go on until they converge. (3) Every
//! copy converged and the destination ready, the cut-over: the forward's routes and a final round on both sides.
//! (4) The source forwarding, it is told to stop the environment, and sends the final round once nothing mounts the
//! volume. (5) The destination starts it once the round is verified. (6) Healthy, the environment and its volumes
//! are the destination's, and the source deletes its copies. An environment running nothing moves the same way with
//! no deployment: its one round is final, and its binding moves once it is verified.
//!
//! A move that fails before (4) leaves the source as it was. After it, the destination's report of its final
//! round decides: not verified, the source serves again on its data as it was; verified, the destination may have
//! written, and what it holds is copied back. The copy back opens in one transaction: the source holds the
//! environment again, with the deployment it served before the move, waiting on its volumes' final round to
//! receive and holding requests meanwhile, and its forward goes; it starts once it verified the round.

use telo_deploy_agent_protocol::{ObservedEnvironment, ObservedVolume, RoutingState};
use telorun_deploy_protocol::shapes::{DeploymentStatus, Trigger};
use telorun_deploy_protocol::OutcomeCode;

use super::copies::{copy_by_id, CopyRow};
use super::deployments::{self, record_event};
use super::environments::environment_by_id;
use super::placements::{facts_of, target_by_id};
use super::publication::publish_volume;
use super::rows::{DeploymentRow, EnvironmentRow, TargetRow, VolumeRow};
use super::volumes::volumes_of;
use crate::bounds::{
    AGENT_CONNECTED, SECOND, TARGET_GONE_SECONDS, VOLUME_COPY_CONVERGED_SECONDS, VOLUME_COPY_PROGRESS_EVERY,
    VOLUME_COPY_ROUNDS,
};
use crate::error::Failure;
use crate::host::Host;
use crate::store::records::{by_id, select};
use crate::store::Tx;
use crate::{in_read, in_write, values};

const MIB_PER_GIB: f64 = 1024.0;

/// The copies of a move that are on their way.
pub async fn of_move(tx: &Tx<'_>, deployment: &str) -> Result<Vec<CopyRow>, Failure> {
    select(tx, "WHERE deployment_id = ? AND ended_at IS NULL ORDER BY volume_id", values![deployment]).await
}

/// Whether a move carries volumes, its copies ended or not; a volume deleted meanwhile is carried no more.
pub async fn carries_volumes(tx: &Tx<'_>, deployment: &str) -> Result<bool, Failure> {
    let sql = "SELECT 1 AS found FROM volume_copies c JOIN volumes v ON v.id = c.volume_id \
               WHERE c.deployment_id = ? AND v.state <> 'deleting'";
    tx.exists(sql, values![deployment]).await
}

/// A volume that goes: every copy of it on its way ends. What each side holds of it is the caller's to send.
pub async fn volume_gone(tx: &Tx<'_>, volume: &str) -> Result<(), Failure> {
    let copies: Vec<CopyRow> =
        select(tx, "WHERE volume_id = ? AND ended_at IS NULL ORDER BY id", values![volume]).await?;
    for copy in &copies {
        tracing::info!(volume, copy = copy.id, "a volume's copy ends with the volume");
        super::copies::end_copy(tx, &copy.id).await?;
    }
    Ok(())
}

/// Begins a copy of every volume of an environment from `source` to `destination`, for the move `deployment`, or
/// for its binding where it runs nothing: its one round final then. Answers whether there is any.
pub async fn begin(
    tx: &Tx<'_>,
    environment: &EnvironmentRow,
    deployment: Option<&str>,
    source: &str,
    destination: &str,
) -> Result<bool, Failure> {
    let mut any = false;
    for volume in volumes_of(tx, &environment.id).await?.into_iter().filter(|volume| volume.generation > 0) {
        let copy = super::copies::begin_copy(
            tx,
            &volume.id,
            &environment.id,
            deployment,
            source,
            destination,
            deployment.is_none(),
        )
        .await?;
        tracing::info!(volume = volume.id, copy = copy.id, "a volume's copy is begun");
        publish_volume(tx, &volume, true).await?;
        any = true;
    }
    Ok(any)
}

/// A drain stopped: the copies of bindings off its target are given up.
pub async fn bindings_stopped(tx: &Tx<'_>, source: &str) -> Result<(), Failure> {
    let rest = "WHERE sender_target_id = ? AND deployment_id IS NULL AND ended_at IS NULL ORDER BY id";
    let copies: Vec<CopyRow> = select(tx, rest, values![source]).await?;
    for copy in &copies {
        super::copies::end_copy(tx, &copy.id).await?;
    }
    publish_copies(tx, &copies).await
}

/// Whether an environment has copies of its binding on their way.
pub async fn binding_moves(tx: &Tx<'_>, environment: &str) -> Result<bool, Failure> {
    let sql = "SELECT 1 AS found FROM volume_copies WHERE environment_id = ? AND deployment_id IS NULL \
               AND ended_at IS NULL";
    tx.exists(sql, values![environment]).await
}

async fn publish_copies(tx: &Tx<'_>, copies: &[CopyRow]) -> Result<(), Failure> {
    for copy in copies {
        if let Some(volume) = by_id::<VolumeRow>(tx, &copy.volume_id).await? {
            publish_volume(tx, &volume, volume.state != "deleting").await?;
        }
    }
    Ok(())
}

/// What a move with copies waits for before it is put in place.
pub enum Gate {
    Ready,
    Waiting,
    Failed(telorun_deploy_protocol::shapes::DeploymentError),
}

/// Step (1): the destination's room, once every sender measured its volume, and round 1 verified everywhere.
pub async fn gate_apply(tx: &Tx<'_>, row: &DeploymentRow) -> Result<Gate, Failure> {
    let copies = of_move(tx, &row.id).await?;
    if copies.is_empty() {
        return Ok(Gate::Ready);
    }
    if let Some(error) = admitted(tx, &row.target_id, &copies).await? {
        return Ok(Gate::Failed(error));
    }
    let verified = copies.iter().all(|copy| copy.verified_round.is_some_and(|round| round >= 1));
    Ok(if verified { Gate::Ready } else { Gate::Waiting })
}

/// Sends every receiver of `copies` its side once the destination's room for all of them was judged; why it has
/// none.
async fn admitted(
    tx: &Tx<'_>,
    destination: &str,
    copies: &[CopyRow],
) -> Result<Option<telorun_deploy_protocol::shapes::DeploymentError>, Failure> {
    if copies.iter().all(|copy| copy.receiving) {
        return Ok(None);
    }
    if copies.iter().any(|copy| copy.sender_used_mib.is_none()) {
        return Ok(None);
    }
    if let Some(why) = no_room(tx, destination, copies).await? {
        return Ok(Some(deployments::outcome(OutcomeCode::StorageUnavailable, why)));
    }
    for copy in copies {
        tx.run("UPDATE volume_copies SET receiving = 1 WHERE id = ?", values![&copy.id]).await?;
    }
    let copies = reread(tx, copies).await?;
    publish_copies(tx, &copies).await?;
    Ok(None)
}

async fn reread(tx: &Tx<'_>, copies: &[CopyRow]) -> Result<Vec<CopyRow>, Failure> {
    let mut read = Vec::new();
    for copy in copies {
        read.extend(copy_by_id(tx, &copy.id).await?);
    }
    Ok(read)
}

/// What a copy still needs on its receiver's disk: what its sender measured less what the receiver holds.
fn still_needed(copy: &CopyRow) -> i64 {
    (copy.sender_used_mib.unwrap_or(0) - copy.receiver_used_mib.unwrap_or(0)).max(0)
}

/// Why the destination has no room for what `copies` still carry, as a sentence naming every number; none where its
/// machine says nothing of its disk. The same rule before the first round and at the cut-over: each copy toward the
/// destination needs what its receiver does not hold yet.
async fn no_room(tx: &Tx<'_>, destination: &str, copies: &[CopyRow]) -> Result<Option<String>, Failure> {
    let Some(target) = target_by_id(tx, destination).await? else { return Ok(None) };
    let Some(disk) = facts_of(&target)?.and_then(|facts| facts.disk) else { return Ok(None) };
    let wanted: i64 = copies.iter().map(still_needed).sum();
    let ours: Vec<&str> = copies.iter().map(|copy| copy.id.as_str()).collect();
    let others: Vec<CopyRow> =
        select(tx, "WHERE receiver_target_id = ? AND ended_at IS NULL ORDER BY id", values![destination]).await?;
    let on_their_way: i64 = others.iter().filter(|copy| !ours.contains(&copy.id.as_str())).map(still_needed).sum();
    let spare = disk.total_mib * telo_deploy_agent_protocol::bounds::VOLUME_COPY_DISK_SPARE_PERCENT as i64 / 100;
    if disk.free_mib - on_their_way - spare >= wanted {
        return Ok(None);
    }
    let number = |mib: i64| {
        let text = mib.to_string();
        let mut grouped = String::new();
        for (at, digit) in text.chars().enumerate() {
            if at > 0 && (text.len() - at) % 3 == 0 && digit != '-' {
                grouped.push(' ');
            }
            grouped.push(digit);
        }
        grouped
    };
    let percent = telo_deploy_agent_protocol::bounds::VOLUME_COPY_DISK_SPARE_PERCENT;
    Ok(Some(format!(
        "{} has {} MiB free; this app's volumes need {} MiB more there, copies already on their way to it need {} \
         MiB, and it keeps {percent} % ({} MiB) free.",
        target.name,
        number(disk.free_mib),
        number(wanted),
        number(on_their_way),
        number(spare)
    )))
}

/// What a target's agent says of a copy of a volume it is not bound to, or is: its side's counters, a round done,
/// a refusal. Answers whether the volume was one of a copy's sides there.
pub async fn take_report(
    tx: &Tx<'_>,
    host: &Host,
    target: &TargetRow,
    observed: &ObservedVolume,
) -> Result<bool, Failure> {
    let Some(reported) = &observed.copy else {
        return Ok(super::copies::live_copy(tx, &observed.volume_id)
            .await?
            .is_some_and(|copy| super::copies::takes_part(&copy, &target.id)));
    };
    let Some(copy) = copy_by_id(tx, &reported.id).await?.filter(|copy| copy.ended_at.is_none()) else {
        return Ok(false);
    };
    if !super::copies::takes_part(&copy, &target.id) || copy.volume_id != observed.volume_id {
        return Ok(false);
    }
    let round = i64::try_from(reported.round).unwrap_or(i64::MAX);
    let used = observed.used_mib.and_then(|mib| i64::try_from(mib).ok());
    if copy.sender_target_id == target.id {
        let sql = "UPDATE volume_copies SET sender_used_mib = coalesce(?, sender_used_mib) WHERE id = ?";
        tx.run(sql, values![used, &copy.id]).await?;
        return Ok(true);
    }
    let applied = reported.applied_chunk.and_then(|chunk| i64::try_from(chunk).ok()).unwrap_or(copy.applied_chunk);
    let sql = "UPDATE volume_copies SET receiver_used_mib = coalesce(?, receiver_used_mib), applied_chunk = ? \
               WHERE id = ?";
    tx.run(sql, values![used, applied.max(copy.applied_chunk), &copy.id]).await?;
    if applied > copy.applied_chunk {
        super::copies::acknowledge(tx, &copy.id, applied + 1).await?;
    }
    let Some(copy) = copy_by_id(tx, &copy.id).await? else { return Ok(true) };
    if let Some(outcome) = observed.outcome.as_ref().filter(|outcome| outcome.code == "storage_unavailable") {
        let detail = outcome.detail.clone().unwrap_or_else(|| outcome.message.clone());
        return refused(tx, host, &copy, &detail).await.map(|()| true);
    }
    progress(tx, &copy).await?;
    if reported.complete && round == copy.round && copy.verified_round.is_none_or(|verified| verified < round) {
        verified(tx, host, &copy).await?;
    }
    Ok(true)
}

/// A receiver that cannot take its copy: the move it is of fails, or a copy back leaves the source as it stopped.
async fn refused(tx: &Tx<'_>, host: &Host, copy: &CopyRow, detail: &str) -> Result<(), Failure> {
    let error = deployments::outcome(OutcomeCode::StorageUnavailable, detail);
    match &copy.deployment_id {
        Some(deployment) if !copy.back => {
            if let Some(row) = by_id::<DeploymentRow>(tx, deployment).await?.filter(|row| row.finished_at.is_none()) {
                return crate::engine::outcome::fail(tx, &host.keys, &row, &error).await;
            }
            Ok(())
        }
        _ => {
            tracing::warn!(copy = copy.id, detail, "a volume's copy is refused");
            given_up(tx, host, copy, Some(detail)).await
        }
    }
}

/// Tells how much of a first round arrived, now and then.
async fn progress(tx: &Tx<'_>, copy: &CopyRow) -> Result<(), Failure> {
    let (Some(deployment), Some(sender), Some(receiver)) =
        (&copy.deployment_id, copy.sender_used_mib, copy.receiver_used_mib)
    else {
        return Ok(());
    };
    let due = copy.progress_at.is_none_or(|at| tx.now - at >= VOLUME_COPY_PROGRESS_EVERY);
    if copy.verified_round.is_some() || copy.back || !due {
        return Ok(());
    }
    let Some(row) = by_id::<DeploymentRow>(tx, deployment).await?.filter(|row| row.finished_at.is_none()) else {
        return Ok(());
    };
    let gib = |mib: i64| mib as f64 / MIB_PER_GIB;
    let message = format!("Copying volume data, {:.1} of {:.1} GiB.", gib(receiver.min(sender)), gib(sender));
    tx.run("UPDATE volume_copies SET progress_at = ? WHERE id = ?", values![tx.now, &copy.id]).await?;
    record_event(tx, &row.id, DeploymentStatus::from(row.status.as_str()), &message, None).await
}

/// A round the receiver verified: the next is asked for where the rounds have not converged, the cut-over where
/// the move is ready for it, and the move's end where it was the last.
async fn verified(tx: &Tx<'_>, host: &Host, copy: &CopyRow) -> Result<(), Failure> {
    let took = tx.now - copy.round_asked_at;
    tx.run(
        "UPDATE volume_copies SET verified_round = ?, verified_at = ? WHERE id = ?",
        values![copy.round, tx.now, &copy.id],
    )
    .await?;
    host.faults.reached("copy.verified")?;
    if copy.back {
        return copied_back(tx, host, copy).await;
    }
    if copy.final_round {
        return match &copy.deployment_id {
            // The destination starts what mounts it, and tells.
            Some(_) => Ok(()),
            None => bind_running_nothing(tx, host, &copy.environment_id).await,
        };
    }
    if copy.converged_at.is_none() {
        if let Some(forced) = ends_rounds(copy, took) {
            let sql = "UPDATE volume_copies SET converged_at = ?, forced = ?, last_round_ms = ? WHERE id = ?";
            tx.run(sql, values![tx.now, forced, took, &copy.id]).await?;
        } else {
            next_round(tx, copy, false, took).await?;
            return publish_copies(tx, &reread(tx, std::slice::from_ref(copy)).await?).await;
        }
    }
    if let Some(deployment) = &copy.deployment_id {
        if let Some(row) = by_id::<DeploymentRow>(tx, deployment).await? {
            cut_over_if_ready(tx, host, &row).await?;
        }
    }
    Ok(())
}

/// Whether a copy's round that took `took` milliseconds ends its rounds: counted by the rounds asked for, never by
/// the round's number, which a restore moves far ahead.
fn ends_rounds(copy: &CopyRow, took: i64) -> Option<bool> {
    converged(took, copy.last_round_ms, copy.rounds_asked)
}

/// Whether a round that took `took` milliseconds ends the rounds, `asked` the rounds asked for so far:
/// `Some(forced)`, forced where it was not short.
fn converged(took: i64, last: Option<i64>, asked: i64) -> Option<bool> {
    let quick = took <= VOLUME_COPY_CONVERGED_SECONDS * SECOND;
    let no_shorter = last.is_some_and(|last| took >= last);
    (quick || no_shorter || asked >= VOLUME_COPY_ROUNDS).then_some(!quick)
}

async fn next_round(tx: &Tx<'_>, copy: &CopyRow, r#final: bool, took: i64) -> Result<(), Failure> {
    let after = copy.verified_round.unwrap_or(0).max(copy.round);
    tx.run(
        "UPDATE volume_copies SET round = ?, final_round = ?, round_asked_at = ?, last_round_ms = ?, \
         converged_at = NULL, rounds_asked = rounds_asked + 1 WHERE id = ?",
        values![after + 1, r#final, tx.now, took, &copy.id],
    )
    .await?;
    Ok(())
}

/// What the destination says of the environment a move puts there: ready for the cut-over once it holds it with
/// every route in force.
pub async fn destination_reported(
    tx: &Tx<'_>,
    host: &Host,
    row: &DeploymentRow,
    observed: &ObservedEnvironment,
) -> Result<(), Failure> {
    let routed = observed.routes.iter().all(|route| route.routing == RoutingState::Routed);
    let copies = of_move(tx, &row.id).await?;
    if copies.is_empty() || !routed || copies.iter().any(|copy| copy.ready_at.is_some()) {
        return Ok(());
    }
    for copy in &copies {
        // Rounds that converged a while ago are no measure of the last: one more is asked.
        let stale = copy.converged_at.is_some_and(|at| tx.now - at > VOLUME_COPY_CONVERGED_SECONDS * SECOND);
        if stale && !copy.final_round {
            next_round(tx, copy, false, copy.last_round_ms.unwrap_or(0)).await?;
        }
        tx.run("UPDATE volume_copies SET ready_at = ? WHERE id = ?", values![tx.now, &copy.id]).await?;
    }
    publish_copies(tx, &reread(tx, &copies).await?).await?;
    cut_over_if_ready(tx, host, row).await
}

/// Step (3), once every copy converged and the destination is ready: the forward's routes, and the final round.
pub async fn cut_over_if_ready(tx: &Tx<'_>, host: &Host, row: &DeploymentRow) -> Result<(), Failure> {
    if row.finished_at.is_some() {
        return Ok(());
    }
    let copies = of_move(tx, &row.id).await?;
    let ready = !copies.is_empty()
        && copies.iter().all(|copy| copy.converged_at.is_some() && copy.ready_at.is_some() && !copy.final_round);
    if !ready {
        return Ok(());
    }
    if let Some(why) = no_room(tx, &row.target_id, &copies).await? {
        let error = deployments::outcome(OutcomeCode::StorageUnavailable, why);
        return crate::engine::outcome::fail(tx, &host.keys, row, &error).await;
    }
    host.faults.reached("copy.cutting_over")?;
    let forward = super::forwards::of_move(tx, &row.id).await?;
    if let Some(forward) = &forward {
        if let Err(why) = super::forwards::write_routes(tx, row, forward).await? {
            return crate::engine::outcome::fail(tx, &host.keys, row, &super::forwards::unavailable(why)).await;
        }
    }
    for copy in &copies {
        if copy.forced {
            let need = by_id::<VolumeRow>(tx, &copy.volume_id).await?.and_then(|volume| volume.need);
            let name = need.unwrap_or_else(|| copy.volume_id.clone());
            let seconds = (copy.last_round_ms.unwrap_or(0) + SECOND - 1) / SECOND;
            let message = format!(
                "Volume `{name}` changes faster than it is copied: the app stops for about {seconds} seconds while \
                 the rest is copied; requests waiting longer than 30 seconds are refused."
            );
            record_event(tx, &row.id, DeploymentStatus::from(row.status.as_str()), &message, None).await?;
        }
        next_round(tx, copy, true, copy.last_round_ms.unwrap_or(0)).await?;
    }
    publish_copies(tx, &reread(tx, &copies).await?).await?;
    if forward.is_none() {
        // Nothing is forwarded: the source stops it now.
        return stop_source(tx, host, row).await;
    }
    Ok(())
}

/// Whether a move's source was told to stop its environment, and where it moves. A copy back holds it present:
/// it waits there for what comes back.
pub async fn stopped_for(tx: &Tx<'_>, environment: &str) -> Result<Option<String>, Failure> {
    let rest = "WHERE environment_id = ? AND ended_at IS NULL AND stopped_at IS NOT NULL AND back = 0 \
                ORDER BY created_at LIMIT 1";
    let copies: Vec<CopyRow> = select(tx, rest, values![environment]).await?;
    Ok(copies.into_iter().next().map(|copy| copy.receiver_target_id))
}

/// Step (4): the source stops the environment, and sends the final round once nothing mounts its volumes.
pub async fn stop_source(tx: &Tx<'_>, host: &Host, row: &DeploymentRow) -> Result<(), Failure> {
    let copies = of_move(tx, &row.id).await?;
    if copies.iter().all(|copy| copy.stopped_at.is_some()) {
        return Ok(());
    }
    tx.run(
        "UPDATE volume_copies SET stopped_at = ? WHERE deployment_id = ? AND ended_at IS NULL",
        values![tx.now, &row.id],
    )
    .await?;
    host.faults.reached("copy.source_stopping")?;
    super::publication::publish_environment(tx, &host.keys, &row.environment_id).await
}

/// Step (6), in the transaction of a move's success, before the environment is bound: its volumes are the
/// destination's, the destination keeps them with no copy, and the source deletes its own.
pub async fn bind_volumes(tx: &Tx<'_>, row: &DeploymentRow) -> Result<(), Failure> {
    let environment = environment_by_id(tx, &row.environment_id).await?;
    rebind(tx, &environment, &row.target_id).await?;
    for copy in of_move(tx, &row.id).await? {
        super::copies::end_copy(tx, &copy.id).await?;
    }
    for volume in volumes_of(tx, &environment.id).await? {
        publish_volume(tx, &volume, true).await?;
    }
    Ok(())
}

/// Binds every volume of an environment to `target`, with no observation of another target's; one being deleted
/// stays where it is deleted.
pub(crate) async fn rebind(tx: &Tx<'_>, environment: &EnvironmentRow, target: &str) -> Result<(), Failure> {
    tx.run(
        "UPDATE volumes SET target_id = ?, state = CASE WHEN state = 'deleting' THEN state ELSE 'pending' END, \
         capacity_mib = NULL, directory = NULL, observed_run = NULL, observed_sequence = NULL, updated_at = ? \
         WHERE environment_id = ? AND target_id <> ? AND state <> 'deleting'",
        values![target, tx.now, &environment.id, target],
    )
    .await?;
    Ok(())
}

/// An environment running nothing whose every copy is verified: it is the destination's, with its volumes.
async fn bind_running_nothing(tx: &Tx<'_>, host: &Host, environment: &str) -> Result<(), Failure> {
    let copies: Vec<CopyRow> = select(
        tx,
        "WHERE environment_id = ? AND deployment_id IS NULL AND ended_at IS NULL ORDER BY id",
        values![environment],
    )
    .await?;
    let verified = |copy: &CopyRow| copy.verified_round.is_some_and(|round| round >= copy.round);
    if copies.is_empty() || !copies.iter().all(verified) {
        return Ok(());
    }
    let row = environment_by_id(tx, environment).await?;
    let destination = copies[0].receiver_target_id.clone();
    let (Some(source), Some(to)) = (target_by_id(tx, &row.target_id).await?, target_by_id(tx, &destination).await?)
    else {
        return Ok(());
    };
    for copy in &copies {
        super::copies::end_copy(tx, &copy.id).await?;
    }
    super::drains::move_binding(tx, &host.keys, &source, &to, &row).await
}

/// A move that ended other than healthy, in the transaction that ended it; whether its source waits for a copy
/// back before it starts again. The caller's transaction then sends the source its environment present with the
/// deployment it served before, and its forward absent.
pub async fn move_ended(tx: &Tx<'_>, deployment: &str) -> Result<bool, Failure> {
    let copies = of_move(tx, deployment).await?;
    if copies.is_empty() {
        return Ok(false);
    }
    let stopped = copies.iter().any(|copy| copy.stopped_at.is_some());
    let started = copies.iter().all(|copy| copy.final_round && copy.verified_round.is_some_and(|r| r >= copy.round));
    if stopped && started {
        // The destination may have written: what it holds is copied back first.
        for copy in &copies {
            tx.run(
                "UPDATE volume_copies SET sender_target_id = ?, receiver_target_id = ?, back = 1, receiving = 1, \
                 round = ?, final_round = 1, round_asked_at = ?, converged_at = NULL, rounds_asked = rounds_asked + 1 \
                 WHERE id = ?",
                values![&copy.receiver_target_id, &copy.sender_target_id, copy.round + 1, tx.now, &copy.id],
            )
            .await?;
        }
        publish_copies(tx, &reread(tx, &copies).await?).await?;
        return Ok(true);
    }
    for copy in &copies {
        super::copies::end_copy(tx, &copy.id).await?;
    }
    publish_copies(tx, &copies).await?;
    Ok(false)
}

/// A copy back the source verified: once every one is, the source's copies are cleared, so it starts on what the
/// destination wrote, and the destination's copies go.
async fn copied_back(tx: &Tx<'_>, host: &Host, copy: &CopyRow) -> Result<(), Failure> {
    let rest = "WHERE environment_id = ? AND back = 1 AND ended_at IS NULL ORDER BY id";
    let copies: Vec<CopyRow> = select(tx, rest, values![&copy.environment_id]).await?;
    let verified = |copy: &CopyRow| copy.verified_round.is_some_and(|round| round >= copy.round);
    if !copies.iter().all(verified) {
        return Ok(());
    }
    for copy in &copies {
        super::copies::end_copy(tx, &copy.id).await?;
    }
    publish_copies(tx, &copies).await?;
    host.faults.reached("copy.back_done")?;
    super::publication::publish_environment(tx, &host.keys, &copy.environment_id).await
}

/// A copy back that cannot be had: the source's copies are cleared, so it starts on its data as it stopped, and the
/// move says what was not brought back.
async fn given_up(tx: &Tx<'_>, host: &Host, copy: &CopyRow, why: Option<&str>) -> Result<(), Failure> {
    let rest = "WHERE environment_id = ? AND back = ? AND ended_at IS NULL ORDER BY id";
    let copies: Vec<CopyRow> = select(tx, rest, values![&copy.environment_id, copy.back]).await?;
    for one in &copies {
        super::copies::end_copy(tx, &one.id).await?;
    }
    publish_copies(tx, &copies).await?;
    let environment = environment_by_id(tx, &copy.environment_id).await?;
    let (source, destination) = (environment.target_id.clone(), copy.sender_target_id.clone());
    let name = |id: String| async move { Ok::<_, Failure>(target_by_id(tx, &id).await?.map_or(id, |row| row.name)) };
    let (source, destination) = (name(source).await?, name(destination).await?);
    let reason = why.map_or_else(|| format!("{destination} did not answer"), |why| why.to_owned());
    let detail = format!(
        "The app serves on {source} again with its data as it was when it stopped there: what it wrote on \
         {destination}, if it started there, was not brought back ({reason})."
    );
    let recorded = match &copy.deployment_id {
        Some(deployment) => by_id::<DeploymentRow>(tx, deployment).await?,
        None => None,
    };
    if let Some(deployment) = recorded {
        let error = deployments::outcome(OutcomeCode::StorageUnavailable, detail.clone());
        record_event(tx, &deployment.id, DeploymentStatus::Failed, &detail, Some(&error)).await?;
    }
    super::publication::publish_environment(tx, &host.keys, &copy.environment_id).await
}

/// A restore older than a move whose destination started its app and failed: what it holds is copied back under
/// the ids it reports each copy by, the source holding the app present and waiting until it has it.
pub async fn copy_back_after_restore(
    tx: &Tx<'_>,
    environment: &EnvironmentRow,
    deployment: Option<&str>,
    destination: &str,
    copies: &[(String, serde_json::Value)],
) -> Result<(), Failure> {
    for (volume, copy) in copies {
        let (Some(id), Some(reported)) = (copy["id"].as_str(), copy["round"].as_i64()) else { continue };
        // Above the round reported, which may be of before the restore, and above the one the restore moved ahead.
        let reported = reported.saturating_add(crate::backups::AHEAD);
        if let Some(row) = copy_by_id(tx, id).await? {
            tx.run(
                "UPDATE volume_copies SET sender_target_id = ?, receiver_target_id = ?, back = 1, receiving = 1, \
                 round = ?, final_round = 1, round_asked_at = ?, stopped_at = coalesce(stopped_at, ?), \
                 rounds_asked = rounds_asked + 1, ended_at = NULL WHERE id = ?",
                values![destination, &environment.target_id, row.round.max(reported) + 1, tx.now, tx.now, id],
            )
            .await?;
            continue;
        }
        let row = CopyRow {
            id: id.to_owned(),
            volume_id: volume.clone(),
            environment_id: environment.id.clone(),
            deployment_id: deployment.map(str::to_owned),
            sender_target_id: destination.to_owned(),
            receiver_target_id: environment.target_id.clone(),
            round: reported + 1,
            final_round: true,
            back: true,
            receiving: true,
            round_asked_at: tx.now,
            last_round_ms: None,
            converged_at: None,
            forced: false,
            ready_at: None,
            stopped_at: Some(tx.now),
            rounds_asked: 1,
            verified_round: None,
            verified_at: None,
            progress_at: None,
            sender_used_mib: None,
            receiver_used_mib: None,
            // No number of what a restore forgot is used again.
            highest_chunk: crate::backups::AHEAD,
            highest_digest: None,
            applied_chunk: 0,
            ended_at: None,
            created_at: tx.now,
        };
        crate::store::records::insert(tx, &row, "").await?;
        let forgotten = "DELETE FROM orphans WHERE target_id = ? AND kind = 'volume' AND id = ?";
        tx.run(forgotten, values![destination, volume]).await?;
    }
    let rest = "WHERE environment_id = ? AND back = 1 AND ended_at IS NULL ORDER BY id";
    let rows: Vec<CopyRow> = select(tx, rest, values![&environment.id]).await?;
    publish_copies(tx, &rows).await
}

/// What waits on a machine that may never answer: a copy back whose sender is gone, a binding whose copies cannot
/// begin, each copy in a transaction of its own. One that cannot be tended is logged and leaves the others to be.
pub async fn tend(host: &Host) -> Result<(), Failure> {
    let store = &host.store;
    let waiting = in_read!(store, tx => {
        select::<CopyRow>(&tx, "WHERE ended_at IS NULL AND (back = 1 OR deployment_id IS NULL) ORDER BY id", values![])
            .await
    })?;
    for copy in waiting {
        if let Err(failure) = in_write!(store, tx => tend_copy(&tx, host, &copy.id).await) {
            tracing::error!(copy = copy.id, error = %failure, "a volume's copy could not be tended");
        }
    }
    Ok(())
}

async fn tend_copy(tx: &Tx<'_>, host: &Host, id: &str) -> Result<(), Failure> {
    let Some(copy) = copy_by_id(tx, id).await?.filter(|copy| copy.ended_at.is_none()) else { return Ok(()) };
    if copy.deployment_id.is_none() {
        // A binding's environment that runs something meanwhile stays where it is.
        let environment = environment_by_id(tx, &copy.environment_id).await?;
        let running = "SELECT 1 AS found FROM deployments WHERE environment_id = ? AND finished_at IS NULL";
        let deployed =
            environment.current_deployment_id.is_some() && environment.deleted_at.is_none() && !environment.suspended;
        if deployed || tx.exists(running, values![&copy.environment_id]).await? {
            for one in select::<CopyRow>(
                tx,
                "WHERE environment_id = ? AND deployment_id IS NULL AND ended_at IS NULL ORDER BY id",
                values![&copy.environment_id],
            )
            .await?
            {
                super::copies::end_copy(tx, &one.id).await?;
                publish_copies(tx, std::slice::from_ref(&one)).await?;
            }
            return Ok(());
        }
        let copies: Vec<CopyRow> = select(
            tx,
            "WHERE environment_id = ? AND deployment_id IS NULL AND ended_at IS NULL ORDER BY id",
            values![&copy.environment_id],
        )
        .await?;
        if let Some(why) = admitted(tx, &copy.receiver_target_id, &copies).await? {
            tracing::warn!(environment = copy.environment_id, why = why.detail, "a binding's volumes cannot move");
            for one in &copies {
                super::copies::end_copy(tx, &one.id).await?;
            }
            publish_copies(tx, &copies).await?;
        }
        return Ok(());
    }
    // A copy back waits for its sender as long as it is heard from.
    let sql = "SELECT coalesce(last_seen_at, enrolled_at) AS seen_at FROM agents WHERE target_id = ?";
    let seen: Option<i64> = match tx.get(sql, values![&copy.sender_target_id]).await? {
        Some(mut row) => Some(row.take("seen_at")?),
        None => None,
    };
    let connected = seen.is_some_and(|seen| tx.now - seen < AGENT_CONNECTED);
    let heard = seen.unwrap_or(0).max(copy.round_asked_at).max(host.started_at);
    if !connected && (tx.now - heard) / SECOND > TARGET_GONE_SECONDS {
        return given_up(tx, host, &copy, None).await;
    }
    Ok(())
}

/// How long a moving deployment's agent is given from: `None` for one with no copies, `Some(None)` while its
/// final round is not verified, else from when it was.
pub async fn patience_from(tx: &Tx<'_>, row: &DeploymentRow) -> Result<Option<Option<i64>>, Failure> {
    if row.trigger_name != Trigger::Drain.as_str() {
        return Ok(None);
    }
    let copies = of_move(tx, &row.id).await?;
    if copies.is_empty() {
        return Ok(None);
    }
    let done = copies.iter().all(|copy| copy.final_round && copy.verified_round.is_some_and(|r| r >= copy.round));
    Ok(Some(done.then(|| copies.iter().filter_map(|copy| copy.verified_at).max().unwrap_or(tx.now))))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rounds_end_once_one_is_short_or_no_shorter_or_there_were_enough() {
        assert_eq!(converged(9_000, None, 1), Some(false));
        assert_eq!(converged(60_000, None, 1), None);
        assert_eq!(converged(40_000, Some(60_000), 2), None);
        // A volume written faster than it is copied is cut over all the same, and says so.
        assert_eq!(converged(45_000, Some(40_000), 3), Some(true));
        assert_eq!(converged(20_000, Some(30_000), VOLUME_COPY_ROUNDS), Some(true));
    }

    #[test]
    fn the_rounds_asked_end_them_whatever_number_a_restore_gave_the_round() {
        let copy = |round: i64, rounds_asked: i64| CopyRow {
            id: "vcp_1".into(),
            volume_id: "vol_1".into(),
            environment_id: "env_1".into(),
            deployment_id: None,
            sender_target_id: "tgt_1".into(),
            receiver_target_id: "tgt_2".into(),
            round,
            final_round: false,
            back: false,
            receiving: true,
            round_asked_at: 0,
            last_round_ms: Some(30_000),
            converged_at: None,
            forced: false,
            ready_at: None,
            stopped_at: None,
            verified_at: None,
            progress_at: None,
            rounds_asked,
            verified_round: None,
            sender_used_mib: None,
            receiver_used_mib: None,
            highest_chunk: 0,
            highest_digest: None,
            applied_chunk: 0,
            ended_at: None,
            created_at: 0,
        };
        assert_eq!(ends_rounds(&copy(crate::backups::AHEAD + 3, 3), 20_000), None);
        assert_eq!(ends_rounds(&copy(crate::backups::AHEAD + 8, VOLUME_COPY_ROUNDS), 20_000), Some(true));
    }
}
