//! Output an agent sends, kept until whoever reads it took it. No Node twin.

use std::sync::Arc;

use serde::{Deserialize, Serialize};
use telo_deploy_agent_protocol::bounds::LOG_BATCHES_BYTES;
use telo_deploy_agent_protocol::{read_log_batch, LogBatch, LogBatchResponse, LogEntry};
use telorun_deploy_protocol::ProblemCode;

use super::{agent_of, body_of, unread, AgentRow};
use crate::bounds::{LOG_KEPT_BYTES, LOG_PIECE_BYTES};
use crate::error::Failure;
use crate::host::Host;
use crate::protocol::dispatch::unauthorized;
use crate::protocol::message::{Incoming, Outgoing};
use crate::protocol::refusal::Refusal;
use crate::store::records::{insert, select_one};
use crate::store::Tx;
use crate::{in_write, record, values};

pub fn tail_topic(id: &str) -> String {
    format!("log_tail:{id}")
}

record! {
    pub struct TailRow of "log_tails" {
        id: String,
        target_id: String,
        next_sequence: i64,
        next_piece: i64,
        kept_bytes: i64,
    }
}

record! {
    pub struct PieceRow of "log_pieces" {
        log_tail_id: String,
        piece: i64,
        entries_json: String,
        bytes: i64,
    }
}

/// Entries as they are kept.
#[derive(Debug, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Piece {
    /// Lines there was no room for.
    Dropped {
        dropped: i64,
    },
    Entries(Vec<LogEntry>),
}

pub async fn take(host: &Arc<Host>, incoming: Incoming, agent: AgentRow) -> Result<Outgoing, Failure> {
    let (bytes, _permit) = body_of(host, incoming, LOG_BATCHES_BYTES).await?;
    let batch = read_log_batch(&bytes).map_err(unread)?;
    drop(bytes);
    let answer = in_write!(&host.store, tx => keep(&tx, &agent, &batch).await)?;
    Outgoing::json(200, &answer)
}

async fn keep(tx: &Tx<'_>, agent: &AgentRow, batch: &LogBatch) -> Result<LogBatchResponse, Failure> {
    let agent = agent_of(tx, &agent.id, &agent.secret_hash).await?.ok_or_else(unauthorized)?;
    let tail: Option<TailRow> = select_one(tx, "WHERE id = ?", values![&batch.tail_id]).await?;
    // Nobody reads it any more.
    let Some(tail) = tail else { return Ok(LogBatchResponse { next: batch.sequence + 1, stop: true }) };
    if tail.target_id != agent.target_id {
        return Err(Refusal::new(ProblemCode::NotFound).into());
    }
    let next = u64::try_from(tail.next_sequence).unwrap_or(0);
    if batch.sequence < next {
        return Ok(LogBatchResponse { next, stop: false });
    }
    if batch.sequence > next {
        let refusal = Refusal::new(ProblemCode::VersionMismatch).detail("Batches before it did not arrive.");
        return Err(refusal.with("currentVersion", tail.next_sequence).into());
    }
    let (pieces, dropped) = pieces_of(&batch.entries, LOG_KEPT_BYTES - tail.kept_bytes)?;
    let (mut piece, mut kept) = (tail.next_piece, 0);
    let mut dropped = dropped;
    if dropped > 0 {
        // Following others that had no room either, they are one gap.
        let last: Option<PieceRow> =
            select_one(tx, "WHERE log_tail_id = ? AND piece = ?", values![&tail.id, piece - 1]).await?;
        if let Some(Piece::Dropped { dropped: before }) =
            last.as_ref().and_then(|last| serde_json::from_str(&last.entries_json).ok())
        {
            dropped += before;
            piece -= 1;
        }
        let json = serde_json::to_string(&Piece::Dropped { dropped })?;
        let sql = "INSERT INTO log_pieces (log_tail_id, piece, entries_json, bytes) VALUES (?, ?, ?, 0) \
                   ON CONFLICT (log_tail_id, piece) DO UPDATE SET entries_json = excluded.entries_json";
        tx.run(sql, values![&tail.id, piece, json]).await?;
        piece += 1;
    }
    for entries_json in pieces {
        let bytes = entries_json.len() as i64;
        kept += bytes;
        insert(tx, &PieceRow { log_tail_id: tail.id.clone(), piece, entries_json, bytes }, "").await?;
        piece += 1;
    }
    tx.run(
        "UPDATE log_tails SET next_sequence = next_sequence + 1, next_piece = ?, kept_bytes = kept_bytes + ? WHERE id = ?",
        values![piece, kept, &tail.id],
    )
    .await?;
    tx.wake(tail_topic(&tail.id));
    Ok(LogBatchResponse { next: next + 1, stop: false })
}

/// Entries in pieces of a bounded size, and how many lines there was no room for. What is no line is always
/// kept: it says something of those there are.
fn pieces_of(entries: &[LogEntry], mut room: i64) -> Result<(Vec<String>, i64), Failure> {
    let mut pieces = Vec::new();
    let mut dropped = 0;
    let mut piece = String::new();
    for entry in entries {
        let json = serde_json::to_string(entry)?;
        let bytes = json.len() as i64;
        if matches!(entry, LogEntry::Line(_)) {
            if bytes > room {
                dropped += 1;
                continue;
            }
            room -= bytes;
        }
        if !piece.is_empty() && piece.len() + json.len() > LOG_PIECE_BYTES {
            pieces.push(format!("[{piece}]"));
            piece.clear();
        }
        if !piece.is_empty() {
            piece.push(',');
        }
        piece.push_str(&json);
    }
    if !piece.is_empty() {
        pieces.push(format!("[{piece}]"));
    }
    Ok((pieces, dropped))
}
