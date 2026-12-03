//! Volume copies: a volume's files carried from one target to another through this store, round after round,
//! for its environment's move. The store keeps a copy's chunks by number until its receiver asks past them, and
//! never reads what they hold. No Node twin.

use telo_deploy_agent_protocol::{CopyRole, VolumeCopy};

use super::archives::discard_blob;
use super::publication::publish_volume;
use super::rows::VolumeRow;
use crate::error::Failure;
use crate::random::new_own_id;
use crate::store::records::{by_id, insert, select};
use crate::store::Tx;
use crate::{record, values};

record! {
    pub struct CopyRow of "volume_copies" {
        id: String,
        volume_id: String,
        environment_id: String,
        deployment_id: Option<String>,
        sender_target_id: String,
        receiver_target_id: String,
        round: i64,
        final_round: bool,
        back: bool,
        receiving: bool,
        round_asked_at: i64,
        last_round_ms: Option<i64>,
        converged_at: Option<i64>,
        forced: bool,
        ready_at: Option<i64>,
        stopped_at: Option<i64>,
        verified_at: Option<i64>,
        progress_at: Option<i64>,
        rounds_asked: i64,
        verified_round: Option<i64>,
        sender_used_mib: Option<i64>,
        receiver_used_mib: Option<i64>,
        highest_chunk: i64,
        highest_digest: Option<String>,
        applied_chunk: i64,
        ended_at: Option<i64>,
        created_at: i64,
    }
}

record! {
    pub struct ChunkRow of "volume_copy_chunks" {
        copy_id: String,
        number: i64,
        digest: String,
        blob_key: String,
        bytes: i64,
        stored_at: i64,
    }
}

/// What wakes a receiver waiting for a copy's next chunk.
pub fn copy_topic(copy: &str) -> String {
    format!("volume-copy:{copy}")
}

pub async fn copy_by_id(tx: &Tx<'_>, id: &str) -> Result<Option<CopyRow>, Failure> {
    by_id(tx, id).await
}

/// Begins copying a volume for a move: round 1, from `sender` to `receiver`.
pub async fn begin_copy(
    tx: &Tx<'_>,
    volume: &str,
    environment: &str,
    deployment: Option<&str>,
    sender: &str,
    receiver: &str,
    final_round: bool,
) -> Result<CopyRow, Failure> {
    let row = CopyRow {
        id: new_own_id("vcp")?,
        volume_id: volume.to_owned(),
        environment_id: environment.to_owned(),
        deployment_id: deployment.map(str::to_owned),
        sender_target_id: sender.to_owned(),
        receiver_target_id: receiver.to_owned(),
        round: 1,
        final_round,
        back: false,
        receiving: false,
        round_asked_at: tx.now,
        last_round_ms: None,
        converged_at: None,
        forced: false,
        ready_at: None,
        stopped_at: None,
        verified_at: None,
        progress_at: None,
        rounds_asked: 1,
        verified_round: None,
        sender_used_mib: None,
        receiver_used_mib: None,
        highest_chunk: 0,
        highest_digest: None,
        applied_chunk: 0,
        ended_at: None,
        created_at: tx.now,
    };
    insert(tx, &row, "").await?;
    Ok(row)
}

/// The copy a volume's item names on `target`, where one is on its way.
pub async fn copy_of_volume(tx: &Tx<'_>, volume: &str, target: &str) -> Result<Option<CopyRow>, Failure> {
    let rest = "WHERE volume_id = ? AND ended_at IS NULL AND (sender_target_id = ? OR receiver_target_id = ?) \
                ORDER BY created_at DESC LIMIT 1";
    Ok(select(tx, rest, values![volume, target, target]).await?.into_iter().next())
}

/// The copy of a volume on its way, where there is one.
pub async fn live_copy(tx: &Tx<'_>, volume: &str) -> Result<Option<CopyRow>, Failure> {
    let rest = "WHERE volume_id = ? AND ended_at IS NULL ORDER BY created_at DESC LIMIT 1";
    Ok(select(tx, rest, values![volume]).await?.into_iter().next())
}

/// Whether `target` is sent its side of a copy: its sender always, its receiver once the room for it was judged.
pub fn takes_part(copy: &CopyRow, target: &str) -> bool {
    copy.sender_target_id == target || (copy.receiver_target_id == target && copy.receiving)
}

/// The copy member of a volume's item on `target`.
pub fn copy_member(copy: &CopyRow, target: &str) -> VolumeCopy {
    let role = if copy.sender_target_id == target { CopyRole::Send } else { CopyRole::Receive };
    VolumeCopy { id: copy.id.clone(), role, round: u64::try_from(copy.round).unwrap_or(1), r#final: copy.final_round }
}

/// The chunks of a copy still stored.
pub async fn chunks_of(tx: &Tx<'_>, copy: &str) -> Result<Vec<ChunkRow>, Failure> {
    select(tx, "WHERE copy_id = ? ORDER BY number", values![copy]).await
}

/// Lets go of a copy's chunks numbered below `below`: their receiver has them.
pub async fn acknowledge(tx: &Tx<'_>, copy: &str, below: i64) -> Result<(), Failure> {
    let gone: Vec<ChunkRow> =
        select(tx, "WHERE copy_id = ? AND number < ? ORDER BY number", values![copy, below]).await?;
    for chunk in &gone {
        discard_blob(tx, &chunk.blob_key).await?;
    }
    if !gone.is_empty() {
        tx.run("DELETE FROM volume_copy_chunks WHERE copy_id = ? AND number < ?", values![copy, below]).await?;
    }
    Ok(())
}

/// Ends a copy: nothing more is sent or asked of it, and its chunks go.
pub async fn end_copy(tx: &Tx<'_>, copy: &str) -> Result<(), Failure> {
    acknowledge(tx, copy, i64::MAX).await?;
    let sql = "UPDATE volume_copies SET ended_at = ? WHERE id = ? AND ended_at IS NULL";
    tx.run(sql, values![tx.now, copy]).await?;
    Ok(())
}

/// After a restore, once every target's revision moved: what was stored then is not trusted to be there, no chunk
/// number is used twice, and each copy's round moves as far, so a round its sides did since is never taken for the
/// one asked; each copy's volume is sent to both sides again.
pub async fn restored(tx: &Tx<'_>, ahead: i64) -> Result<(), Failure> {
    for mut row in tx.all("SELECT blob_key FROM volume_copy_chunks ORDER BY blob_key", values![]).await? {
        discard_blob(tx, &row.take::<String>("blob_key")?).await?;
    }
    tx.run("DELETE FROM volume_copy_chunks", values![]).await?;
    let sql = "UPDATE volume_copies SET highest_chunk = highest_chunk + ?, highest_digest = NULL, round = round + ? \
               WHERE ended_at IS NULL";
    tx.run(sql, values![ahead, ahead]).await?;
    let live: Vec<CopyRow> = select(tx, "WHERE ended_at IS NULL ORDER BY id", values![]).await?;
    for copy in live {
        if let Some(volume) = by_id::<VolumeRow>(tx, &copy.volume_id).await? {
            publish_volume(tx, &volume, volume.state != "deleting").await?;
        }
    }
    Ok(())
}
