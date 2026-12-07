//! What a target is wanted to hold, kept as it is sent. No Node twin.
//!
//! An item's generation grows exactly when its content does, so content and generation never part: whoever
//! changes the model renders the item again, and one that came out the same is left alone.

use serde::Serialize;
use serde_json::Value;
use telo_agent_protocol::{check_desired_item, DesiredKind};

use crate::bounds::REMOVALS_KEPT;
use crate::error::Failure;
use crate::store::Tx;
use crate::{record, values};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ItemKind {
    Environment,
    Volume,
    Preparation,
    LogTail,
    Check,
    Forward,
    /// Feature `sessions`.
    Session,
    /// Feature `shares`.
    Share,
}

impl ItemKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Environment => "environment",
            Self::Volume => "volume",
            Self::Preparation => "preparation",
            Self::LogTail => "log_tail",
            Self::Check => "check",
            Self::Forward => "forward",
            Self::Session => "session",
            Self::Share => "share",
        }
    }
}

record! {
    pub struct ItemRow of "desired_items" {
        target_id: String,
        kind: String,
        id: String,
        generation: i64,
        present: bool,
        item_json: String,
        changed_at_revision: i64,
        listed: bool,
        item_bytes: i64,
        observed_run: Option<String>,
        observed_sequence: Option<i64>,
        observed_status: Option<String>,
    }
}

impl ItemKind {
    /// The kind as an agent's removal names it.
    pub fn desired(self) -> DesiredKind {
        match self {
            Self::Environment => DesiredKind::Environment,
            Self::Volume => DesiredKind::Volume,
            Self::Preparation => DesiredKind::Preparation,
            Self::LogTail => DesiredKind::LogTail,
            Self::Check => DesiredKind::Check,
            Self::Forward => DesiredKind::Forward,
            Self::Session => DesiredKind::Session,
            Self::Share => DesiredKind::Share,
        }
    }

    pub fn from_str(kind: &str) -> Option<Self> {
        [
            Self::Environment,
            Self::Volume,
            Self::Preparation,
            Self::LogTail,
            Self::Check,
            Self::Forward,
            Self::Session,
            Self::Share,
        ]
            .into_iter()
            .find(|known| known.as_str() == kind)
    }
}

pub fn target_topic(target: &str) -> String {
    format!("target:{target}")
}

/// Raises the revision of what a target is wanted to hold, and hints its agent.
pub async fn touch_target(tx: &Tx<'_>, target: &str) -> Result<i64, Failure> {
    let sql = "UPDATE targets SET desired_revision = desired_revision + 1 WHERE id = ? RETURNING desired_revision";
    let row = tx.get(sql, values![target]).await?;
    tx.wake(target_topic(target));
    match row {
        Some(mut row) => row.take("desired_revision"),
        // One just deleted has nobody to tell.
        None => Ok(0),
    }
}

pub async fn touch_every_target(tx: &Tx<'_>) -> Result<(), Failure> {
    for mut row in tx.all("SELECT id FROM targets ORDER BY id", values![]).await? {
        touch_target(tx, &row.take::<String>("id")?).await?;
    }
    Ok(())
}

/// An item a target is wanted to hold, absent ones included; never a removed one's marker.
pub async fn item_of(tx: &Tx<'_>, target: &str, kind: ItemKind, id: &str) -> Result<Option<ItemRow>, Failure> {
    let rest = "WHERE target_id = ? AND kind = ? AND id = ? AND listed = 1";
    crate::store::records::select_one(tx, rest, values![target, kind.as_str(), id]).await
}

/// One item of a target.
pub struct Item<'a> {
    pub target: &'a str,
    pub kind: ItemKind,
    pub id: &'a str,
}

/// An item as it is sent: its content, and the generation that content has.
pub fn with_generation(item_json: &str, generation: i64) -> Result<String, Failure> {
    let content = item_json.strip_prefix('{').filter(|content| content.len() > 1);
    let content = content.ok_or_else(|| Failure::internal("a desired item is no object"))?;
    Ok(format!("{{\"generation\":{generation},{content}"))
}

/// Makes an item `content`, which is sent with a generation of its own above `above`. Answers the
/// generation: the one it had where nothing changed. An item its agent would not read is never kept: that is a
/// defect here, and the write is undone.
pub async fn put_item(
    tx: &Tx<'_>,
    item: &Item<'_>,
    present: bool,
    content: &impl Serialize,
    above: i64,
) -> Result<i64, Failure> {
    let mut content = serde_json::to_value(content)?;
    if let Value::Object(members) = &mut content {
        members.remove("generation");
    }
    let json = content.to_string();
    // A removed one's marker keeps its generation, which is never used again.
    let rest = "WHERE target_id = ? AND kind = ? AND id = ?";
    let held: Option<ItemRow> =
        crate::store::records::select_one(tx, rest, values![item.target, item.kind.as_str(), item.id]).await?;
    if let Some(held) = held.as_ref().filter(|held| held.listed) {
        if held.present == present && held.item_json == json && held.generation >= above {
            return Ok(held.generation);
        }
    }
    let generation = held.map_or(above, |held| held.generation.max(above)) + 1;
    let sent = with_generation(&json, generation)?;
    if let Err(refused) = check_desired_item(item.kind.desired(), sent.as_bytes()) {
        let pointer = if refused.pointer.is_empty() { "/" } else { &refused.pointer };
        return Err(Failure::internal(format!(
            "the {} item {} for target {} is not what its agent reads: {pointer} {}",
            item.kind.as_str(),
            item.id,
            item.target,
            refused.message
        )));
    }
    let item_bytes = sent.len() as i64;
    let revision = touch_target(tx, item.target).await?;
    // Stamped with the last report taken before it: a full pass that began earlier may not have carried it.
    tx.run(
        "INSERT INTO desired_items (target_id, kind, id, generation, present, item_json, changed_at_revision, listed, \
         item_bytes, observed_run, observed_sequence) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, \
         (SELECT observed_run FROM agents WHERE target_id = ?), \
         (SELECT observed_sequence FROM agents WHERE target_id = ?)) ON CONFLICT (target_id, kind, id) DO UPDATE SET \
         generation = excluded.generation, present = excluded.present, item_json = excluded.item_json, \
         changed_at_revision = excluded.changed_at_revision, listed = 1, item_bytes = excluded.item_bytes, \
         observed_run = excluded.observed_run, observed_sequence = excluded.observed_sequence",
        values![
            item.target,
            item.kind.as_str(),
            item.id,
            generation,
            present,
            json,
            revision,
            item_bytes,
            item.target,
            item.target
        ],
    )
    .await?;
    Ok(generation)
}

/// Drops an item nobody has to be told of any more: it leaves a marker, which says so, until the target's
/// agent acknowledged it, and at most `REMOVALS_KEPT` of them.
pub async fn drop_item(tx: &Tx<'_>, target: &str, kind: ItemKind, id: &str) -> Result<(), Failure> {
    let named = values![target, kind.as_str(), id];
    let listed = "SELECT 1 AS found FROM desired_items WHERE target_id = ? AND kind = ? AND id = ? AND listed = 1";
    if !tx.exists(listed, named.clone()).await? {
        return Ok(());
    }
    let revision = touch_target(tx, target).await?;
    let sql = "UPDATE desired_items SET listed = 0, present = 0, item_json = '{}', item_bytes = 0, \
               changed_at_revision = ?, observed_run = NULL, observed_sequence = NULL, observed_status = NULL \
               WHERE target_id = ? AND kind = ? AND id = ?";
    tx.run(sql, values![revision, target, kind.as_str(), id]).await?;
    let count = "SELECT count(*) AS markers FROM desired_items WHERE target_id = ? AND listed = 0";
    let markers: i64 = match tx.get(count, values![target]).await? {
        Some(mut row) => row.take("markers")?,
        None => 0,
    };
    if markers > REMOVALS_KEPT {
        let oldest = "SELECT changed_at_revision FROM desired_items WHERE target_id = ? AND listed = 0 \
                      ORDER BY changed_at_revision LIMIT ?";
        let over = tx.all(oldest, values![target, markers - REMOVALS_KEPT]).await?;
        let mut highest = 0;
        for mut row in over {
            highest = highest.max(row.take::<i64>("changed_at_revision")?);
        }
        forget_markers(tx, target, highest).await?;
    }
    Ok(())
}

/// Deletes a target's markers up to `revision`, and raises its horizon to it: a cursor below may have missed
/// one of them.
pub async fn forget_markers(tx: &Tx<'_>, target: &str, revision: i64) -> Result<(), Failure> {
    let sql = "DELETE FROM desired_items WHERE target_id = ? AND listed = 0 AND changed_at_revision <= ?";
    tx.run(sql, values![target, revision]).await?;
    let sql = "UPDATE targets SET desired_horizon = ? WHERE id = ? AND desired_horizon < ?";
    tx.run(sql, values![revision, target, revision]).await?;
    Ok(())
}

/// What tells one state of a target's items from every other, across replicas, releases and a restore.
pub async fn revision_of(tx: &Tx<'_>, counter: impl std::fmt::Display) -> Result<String, Failure> {
    let epoch = crate::store::host_state::read::<String>(tx, "desired_epoch").await?.unwrap_or_default();
    Ok(format!("{epoch}.{}.{counter}", crate::VERSION))
}

/// The counter of a revision of this epoch, which an agent says it read; `None` for another's.
pub async fn counter_of(tx: &Tx<'_>, revision: &str) -> Result<Option<i64>, Failure> {
    let epoch = crate::store::host_state::read::<String>(tx, "desired_epoch").await?.unwrap_or_default();
    let rest = revision.strip_prefix(&epoch).and_then(|rest| rest.strip_prefix('.'));
    Ok(rest.and_then(|rest| rest.rsplit_once('.')).and_then(|(_, counter)| counter.parse().ok()))
}
