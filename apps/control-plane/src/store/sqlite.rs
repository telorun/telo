//! SQLite: one connection that writes and one that reads, each on a thread of its own. No Node twin.

use std::path::{Path, PathBuf};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::Arc;
use std::time::Duration;

use rusqlite::backup::Backup;
use rusqlite::types::{ToSqlOutput, ValueRef};
use rusqlite::{Connection, ErrorCode, OpenFlags, ToSql};
use tokio::sync::{oneshot, OwnedSemaphorePermit, Semaphore};
use tokio::time::timeout;

use super::hints::HintWatcher;
use super::values::{Row, Value};
use super::wake::Wake;
use super::{Mode, StoreError, StoreErrorKind};
use crate::bounds::{
    BACKUP_PAGES, SQLITE_BUSY, SQLITE_CACHE_KIB, SQLITE_STATEMENTS, SQLITE_THREAD_STACK_BYTES, STORE_WAIT,
    STORE_WAITERS,
};

type Reply<T> = oneshot::Sender<Result<T, StoreError>>;

enum Job {
    Begin(Reply<()>),
    Query { sql: String, values: Vec<Value>, reply: Reply<Vec<Row>> },
    Run { sql: String, values: Vec<Value>, reply: Reply<u64> },
    Commit(Reply<()>),
    Rollback,
    Backup(PathBuf, Reply<()>),
}

/// A connection: the thread it lives on, and who may use it.
struct Lane {
    jobs: Sender<Job>,
    /// One transaction at a time.
    turn: Arc<Semaphore>,
    waiters: Arc<Semaphore>,
    ended: oneshot::Receiver<()>,
}

pub struct SqliteStore {
    writer: Lane,
    reader: Lane,
    /// Who this store is among the processes sharing its file, as its hints name it.
    writer_id: String,
    wake: Wake,
    hints: HintWatcher,
}

impl SqliteStore {
    /// Opens `file`, which is made where it is not there.
    pub fn open(file: &Path) -> Result<Self, StoreError> {
        let writer_id = crate::random::random_hex()
            .map_err(|error| StoreError::new(StoreErrorKind::Other, error.to_string()))?;
        let wake = Wake::new();
        let hints = HintWatcher::start(file, writer_id.clone(), wake.clone())?;
        Ok(Self { writer: Lane::open(file, Mode::Write)?, reader: Lane::open(file, Mode::Read)?, writer_id, wake, hints })
    }

    /// Hints of what was written, by this process or another sharing the file.
    pub(super) fn wake(&self) -> Wake {
        self.wake.clone()
    }

    pub(super) fn writer_id(&self) -> &str {
        &self.writer_id
    }

    pub(super) async fn begin(&self, mode: Mode) -> Result<SqliteTx, StoreError> {
        let lane = match mode {
            Mode::Read => &self.reader,
            Mode::Write => &self.writer,
        };
        let turn = lane.turn().await?;
        let tx = SqliteTx { jobs: lane.jobs.clone(), open: true, _turn: turn };
        tx.ask(Job::Begin).await?;
        Ok(tx)
    }

    /// SQLite's online backup: a consistent copy, made while both connections are used.
    pub(super) async fn backup_to(&self, file: &Path) -> Result<(), StoreError> {
        let (reply, answer) = oneshot::channel();
        let turn = self.reader.turn().await?;
        self.reader.jobs.send(Job::Backup(file.to_owned(), reply)).map_err(|_| gone())?;
        let copied = answer.await.map_err(|_| gone())?;
        drop(turn);
        copied
    }

    /// Both connections, closed.
    pub(super) async fn close(self) {
        self.hints.stop();
        for lane in [self.reader, self.writer] {
            drop(lane.jobs);
            // A thread that is gone already closed nothing more.
            let _ = lane.ended.await;
        }
    }
}

impl Lane {
    fn open(file: &Path, mode: Mode) -> Result<Self, StoreError> {
        let connection = connect(file, mode).map_err(|error| store_error(&error))?;
        let (jobs, work) = channel();
        let (end, ended) = oneshot::channel();
        std::thread::Builder::new()
            .name(if mode == Mode::Write { "store-write" } else { "store-read" }.to_owned())
            .stack_size(SQLITE_THREAD_STACK_BYTES)
            .spawn(move || {
                serve(connection, mode, &work);
                // Whoever waited for the end may have stopped waiting.
                let _ = end.send(());
            })
            .map_err(|error| StoreError::new(StoreErrorKind::Other, format!("a thread cannot be started: {error}")))?;
        Ok(Self { jobs, turn: Arc::new(Semaphore::new(1)), waiters: Arc::new(Semaphore::new(STORE_WAITERS)), ended })
    }

    async fn turn(&self) -> Result<OwnedSemaphorePermit, StoreError> {
        let busy = || StoreError::new(StoreErrorKind::Busy, "too many transactions wait for the store");
        let _waiting = Arc::clone(&self.waiters).try_acquire_owned().map_err(|_| busy())?;
        match timeout(STORE_WAIT, Arc::clone(&self.turn).acquire_owned()).await {
            Ok(Ok(permit)) => Ok(permit),
            _ => Err(busy()),
        }
    }
}

pub(super) fn connect(file: &Path, mode: Mode) -> rusqlite::Result<Connection> {
    let flags = OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_CREATE | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let connection = Connection::open_with_flags(file, flags)?;
    connection.busy_timeout(SQLITE_BUSY)?;
    connection.set_prepared_statement_cache_capacity(SQLITE_STATEMENTS);
    connection.pragma_update(None, "journal_mode", "WAL")?;
    connection.pragma_update(None, "synchronous", "FULL")?;
    connection.pragma_update(None, "foreign_keys", true)?;
    connection.pragma_update(None, "cache_size", -SQLITE_CACHE_KIB)?;
    connection.pragma_update(None, "mmap_size", 0)?;
    connection.pragma_update(None, "journal_size_limit", 16 * 1024 * 1024)?;
    connection.pragma_update(None, "query_only", mode == Mode::Read)?;
    // The image has no directory for temporary files: a statement journal or a sort that spills is kept in memory.
    connection.pragma_update(None, "temp_store", "MEMORY")?;
    Ok(connection)
}

/// Does the jobs of one connection until nobody can send another.
fn serve(connection: Connection, mode: Mode, work: &Receiver<Job>) {
    let mut open = false;
    while let Ok(job) = work.recv() {
        match job {
            Job::Begin(reply) => {
                let begin = if mode == Mode::Write { "BEGIN IMMEDIATE" } else { "BEGIN" };
                let begun = connection.execute_batch(begin).map_err(|error| store_error(&error));
                open = begun.is_ok();
                answer(reply, begun);
            }
            Job::Query { sql, values, reply } => answer(reply, query(&connection, &sql, &values)),
            Job::Run { sql, values, reply } => answer(reply, run(&connection, &sql, &values)),
            Job::Commit(reply) => {
                let committed = connection.execute_batch("COMMIT").map_err(|error| store_error(&error));
                if committed.is_err() {
                    roll_back(&connection);
                }
                open = false;
                answer(reply, committed);
            }
            Job::Rollback => {
                if open {
                    roll_back(&connection);
                }
                open = false;
            }
            Job::Backup(file, reply) => answer(reply, backup(&connection, &file)),
        }
    }
}

/// A transaction whose rollback fails is one SQLite rolled back itself: nothing of it is left.
fn roll_back(connection: &Connection) {
    if !connection.is_autocommit() {
        if let Err(error) = connection.execute_batch("ROLLBACK") {
            tracing::error!(error = %error, "a transaction could not be rolled back");
        }
    }
}

fn answer<T>(reply: Reply<T>, result: Result<T, StoreError>) {
    // Whoever asked may be gone; the transaction it held is rolled back as it goes.
    let _ = reply.send(result);
}

struct Bound<'a>(&'a Value);

impl ToSql for Bound<'_> {
    fn to_sql(&self) -> rusqlite::Result<ToSqlOutput<'_>> {
        Ok(ToSqlOutput::Borrowed(match self.0 {
            Value::Null => ValueRef::Null,
            Value::Integer(value) => ValueRef::Integer(*value),
            Value::Text(value) => ValueRef::Text(value.as_bytes()),
            Value::Bytes(value) => ValueRef::Blob(value),
        }))
    }
}

fn query(connection: &Connection, sql: &str, values: &[Value]) -> Result<Vec<Row>, StoreError> {
    let mut statement = connection.prepare_cached(sql).map_err(|error| store_error(&error))?;
    let columns: Arc<[String]> = statement.column_names().map(str::to_owned).collect();
    let bound = rusqlite::params_from_iter(values.iter().map(Bound));
    let mut rows = statement.query(bound).map_err(|error| store_error(&error))?;
    let mut answered = Vec::new();
    while let Some(row) = rows.next().map_err(|error| store_error(&error))? {
        let mut values = Vec::with_capacity(columns.len());
        for at in 0..columns.len() {
            values.push(match row.get_ref(at).map_err(|error| store_error(&error))? {
                ValueRef::Null => Value::Null,
                ValueRef::Integer(value) => Value::Integer(value),
                ValueRef::Text(value) => Value::Text(String::from_utf8_lossy(value).into_owned()),
                ValueRef::Blob(value) => Value::Bytes(value.to_vec()),
                ValueRef::Real(_) => {
                    return Err(StoreError::new(StoreErrorKind::Other, "a column holds a fraction"));
                }
            });
        }
        answered.push(Row { columns: Arc::clone(&columns), values });
    }
    Ok(answered)
}

fn run(connection: &Connection, sql: &str, values: &[Value]) -> Result<u64, StoreError> {
    let mut statement = connection.prepare_cached(sql).map_err(|error| store_error(&error))?;
    let bound = rusqlite::params_from_iter(values.iter().map(Bound));
    statement.execute(bound).map(|changed| changed as u64).map_err(|error| store_error(&error))
}

fn backup(connection: &Connection, file: &Path) -> Result<(), StoreError> {
    let copy = || -> rusqlite::Result<()> {
        let flags = OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_CREATE;
        let mut destination = Connection::open_with_flags(file, flags)?;
        Backup::new(connection, &mut destination)?.run_to_completion(BACKUP_PAGES, Duration::from_millis(2), None)?;
        // One file, with nothing beside it.
        destination.pragma_update(None, "journal_mode", "DELETE")
    };
    copy().map_err(|error| store_error(&error))
}

pub(super) fn store_error(error: &rusqlite::Error) -> StoreError {
    let kind = match error.sqlite_error_code() {
        Some(ErrorCode::DatabaseBusy | ErrorCode::DatabaseLocked | ErrorCode::CannotOpen) => {
            StoreErrorKind::Unavailable
        }
        Some(ErrorCode::DiskFull) => StoreErrorKind::Full,
        _ => StoreErrorKind::Other,
    };
    // The message of a statement that does not prepare quotes it, and statements hold no value.
    StoreError::new(kind, error.to_string())
}

fn gone() -> StoreError {
    StoreError::new(StoreErrorKind::Unavailable, "the store is closed")
}

pub(super) struct SqliteTx {
    jobs: Sender<Job>,
    open: bool,
    _turn: OwnedSemaphorePermit,
}

impl SqliteTx {
    async fn ask<T>(&self, job: impl FnOnce(Reply<T>) -> Job) -> Result<T, StoreError> {
        let (reply, answer) = oneshot::channel();
        self.jobs.send(job(reply)).map_err(|_| gone())?;
        answer.await.map_err(|_| gone())?
    }

    pub(super) async fn query(&self, sql: &str, values: Vec<Value>) -> Result<Vec<Row>, StoreError> {
        self.ask(|reply| Job::Query { sql: sql.to_owned(), values, reply }).await
    }

    pub(super) async fn run(&self, sql: &str, values: Vec<Value>) -> Result<u64, StoreError> {
        self.ask(|reply| Job::Run { sql: sql.to_owned(), values, reply }).await
    }

    pub(super) async fn commit(mut self) -> Result<(), StoreError> {
        let committed = self.ask(Job::Commit).await;
        self.open = false;
        committed
    }

    pub(super) async fn rollback(self) {
        // Dropping it is what rolls back.
    }
}

impl Drop for SqliteTx {
    fn drop(&mut self) {
        if self.open {
            // Sent before the turn is given on, so the next transaction begins after it. A thread that
            // is gone rolled back as its connection closed.
            let _ = self.jobs.send(Job::Rollback);
        }
    }
}
