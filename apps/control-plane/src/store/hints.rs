//! Hints across the processes that share one SQLite store, as `pg_notify` gives them on PostgreSQL: a write keeps
//! each topic it hints in `store_hints` in its own transaction, and every process watches the file and hints its
//! own waiters of the topics another process wrote. No Node twin.

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread::JoinHandle;

use rusqlite::{Connection, ErrorCode};

use super::wake::Wake;
use super::{Mode, StoreError, StoreErrorKind, Tx};
use crate::bounds::{STORE_HINTS_EVERY, STORE_HINTS_KEPT};
use crate::error::Failure;
use crate::values;

/// Keeps `topics` for the other processes, in the write that hints them.
pub(super) async fn keep(tx: &Tx<'_>, writer: &str, topics: &[&String]) -> Result<(), Failure> {
    // The newest stays, so a sequence never goes back below what a watcher saw.
    let old = "DELETE FROM store_hints WHERE at < ? AND seq < (SELECT max(seq) FROM store_hints)";
    tx.run(old, values![tx.now - STORE_HINTS_KEPT]).await?;
    for topic in topics {
        let sql = "INSERT INTO store_hints (seq, writer, topic, at) \
                   SELECT coalesce(max(seq), 0) + 1, ?, ?, ? FROM store_hints";
        tx.run(sql, values![writer, topic.as_str(), tx.now]).await?;
    }
    Ok(())
}

/// Watches the file for what other processes wrote, on a thread of its own, until it is dropped.
pub(super) struct HintWatcher {
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

impl HintWatcher {
    pub fn start(file: &Path, writer: String, wake: Wake) -> Result<Self, StoreError> {
        let connection = super::sqlite::connect(file, Mode::Read).map_err(|error| super::sqlite::store_error(&error))?;
        let stop = Arc::new(AtomicBool::new(false));
        let stopped = Arc::clone(&stop);
        let thread = std::thread::Builder::new()
            .name("store-hints".to_owned())
            .spawn(move || watch(&connection, &writer, &wake, &stopped))
            .map_err(|error| StoreError::new(StoreErrorKind::Other, format!("a thread cannot be started: {error}")))?;
        Ok(Self { stop, thread: Some(thread) })
    }

    /// Stops watching, and waits for the thread.
    pub fn stop(mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(thread) = self.thread.take() {
            // A thread that panicked has nothing left to stop.
            let _ = thread.join();
        }
    }
}

impl Drop for HintWatcher {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
    }
}

/// What the file holds now: its data version, and the newest hint.
struct Seen {
    version: i64,
    seq: i64,
}

fn watch(connection: &Connection, writer: &str, wake: &Wake, stop: &AtomicBool) {
    let mut seen: Option<Seen> = None;
    while !stop.load(Ordering::SeqCst) {
        match look(connection, writer, wake, seen.as_ref()) {
            Ok(now) => seen = Some(now),
            Err(error) => tracing::error!(error = %error, "what other processes wrote to the store cannot be read"),
        }
        std::thread::sleep(STORE_HINTS_EVERY);
    }
}

/// Hints the topics other processes wrote since `seen`; the first look only learns where the file is.
fn look(connection: &Connection, writer: &str, wake: &Wake, seen: Option<&Seen>) -> rusqlite::Result<Seen> {
    let version: i64 = connection.query_row("PRAGMA data_version", [], |row| row.get(0))?;
    if let Some(seen) = seen.filter(|seen| seen.version == version) {
        return Ok(Seen { version, seq: seen.seq });
    }
    let after = seen.map(|seen| seen.seq);
    let mut statement = match connection
        .prepare_cached("SELECT seq, writer, topic FROM store_hints WHERE seq > ? ORDER BY seq")
    {
        Ok(statement) => statement,
        // A store not migrated yet holds no hints.
        Err(error) if is_missing_table(&error) => return Ok(Seen { version, seq: after.unwrap_or(0) }),
        Err(error) => return Err(error),
    };
    let mut newest = after.unwrap_or(0);
    let mut rows = statement.query([after.unwrap_or(0)])?;
    while let Some(row) = rows.next()? {
        let (seq, from, topic): (i64, String, String) = (row.get(0)?, row.get(1)?, row.get(2)?);
        newest = newest.max(seq);
        if after.is_some() && from != writer {
            wake.emit(&topic);
        }
    }
    Ok(Seen { version, seq: newest })
}

fn is_missing_table(error: &rusqlite::Error) -> bool {
    error.sqlite_error_code() == Some(ErrorCode::Unknown) && error.to_string().contains("no such table")
}
