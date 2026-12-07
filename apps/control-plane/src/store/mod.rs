//! The one store, in SQLite or PostgreSQL, through one query layer. No Node twin.
//!
//! SQL is written once, with `?` for each value, in what both databases share. A value is a 64-bit
//! integer, text or bytes; a flag is 0 or 1, an instant milliseconds since the epoch. A write is
//! serializable and **may run again**, so its body asks its transaction and nothing else.

mod hints;
pub mod host_state;
pub mod leases;
pub mod migrations;
pub mod move_store;
pub mod open;
mod postgres;
mod postgres_tls;
pub mod records;
mod sqlite;
mod state_lock;
mod values;
pub mod wake;

use std::collections::BTreeSet;
use std::fmt;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use crate::bounds::{WRITE_ATTEMPTS, WRITE_RETRY_MS};
use crate::error::Failure;
use crate::random::random;

pub use postgres::{PostgresOptions, PostgresStore};
pub use sqlite::SqliteStore;
pub use state_lock::{private_directory, StateLock};
pub use values::{Row, Value};
use wake::Wake;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StoreErrorKind {
    /// It cannot be asked now; asking again may work.
    Unavailable,
    /// It has no room for another transaction just now.
    Busy,
    /// There is no room left.
    Full,
    /// A concurrent write was in the way; the transaction may run again.
    Conflict,
    Other,
}

/// What a database answered. The message is the driver's and holds no value of a statement.
#[derive(Debug, Clone)]
pub struct StoreError {
    pub kind: StoreErrorKind,
    pub message: String,
}

impl StoreError {
    pub fn new(kind: StoreErrorKind, message: impl Into<String>) -> Self {
        Self { kind, message: message.into() }
    }
}

impl fmt::Display for StoreError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "the store failed: {}", self.message)
    }
}

impl std::error::Error for StoreError {}

/// Replaces the clock of a store, for a test.
pub type Clock = Arc<dyn Fn() -> i64 + Send + Sync>;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    Read,
    Write,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Database {
    Sqlite,
    Postgres,
}

pub struct Store {
    backend: Backend,
    clock: Option<Clock>,
    wake: Wake,
}

enum Backend {
    Sqlite(SqliteStore),
    Postgres(PostgresStore),
}

impl Store {
    pub fn sqlite(store: SqliteStore, clock: Option<Clock>) -> Self {
        let wake = store.wake();
        Self { backend: Backend::Sqlite(store), clock, wake }
    }

    pub fn postgres(store: PostgresStore, clock: Option<Clock>) -> Self {
        let wake = store.wake();
        Self { backend: Backend::Postgres(store), clock, wake }
    }

    pub fn database(&self) -> Database {
        match self.backend {
            Backend::Sqlite(_) => Database::Sqlite,
            Backend::Postgres(_) => Database::Postgres,
        }
    }

    /// Hints of what was written: polling is the truth.
    pub fn wake(&self) -> &Wake {
        &self.wake
    }

    /// The clock transactions read, where no transaction is open.
    pub fn now(&self) -> i64 {
        self.clock.as_ref().map_or_else(crate::instants::now, |clock| clock())
    }

    /// Opens a transaction; `in_read!` and `in_write!` are how it is used.
    pub async fn begin(&self, mode: Mode) -> Result<Tx<'_>, Failure> {
        let (inner, now) = match &self.backend {
            Backend::Sqlite(store) => (Inner::Sqlite(store.begin(mode).await?), crate::instants::now()),
            Backend::Postgres(store) => {
                let (tx, now) = store.begin(mode).await?;
                (Inner::Postgres(tx), now)
            }
        };
        let now = self.clock.as_ref().map_or(now, |clock| clock());
        Ok(Tx { inner, now, store: self, mode, topics: Mutex::default() })
    }

    /// Copies the whole store into a new SQLite file while it serves. `None` for a store that is not
    /// SQLite.
    pub async fn backup_to(&self, file: &std::path::Path) -> Option<Result<(), Failure>> {
        match &self.backend {
            Backend::Sqlite(store) => Some(store.backup_to(file).await.map_err(Failure::from)),
            Backend::Postgres(_) => None,
        }
    }

    pub async fn close(self) {
        match self.backend {
            Backend::Sqlite(store) => store.close().await,
            Backend::Postgres(store) => store.close().await,
        }
    }
}

enum Inner {
    Sqlite(sqlite::SqliteTx),
    Postgres(postgres::PostgresTx),
}

/// One transaction. Dropped before its end, it is rolled back.
pub struct Tx<'s> {
    inner: Inner,
    /// The one instant everything in the transaction is said to happen at.
    pub now: i64,
    store: &'s Store,
    mode: Mode,
    topics: Mutex<BTreeSet<String>>,
}

impl Tx<'_> {
    pub async fn all(&self, sql: &str, values: Vec<Value>) -> Result<Vec<Row>, Failure> {
        Ok(match &self.inner {
            Inner::Sqlite(tx) => tx.query(sql, values).await?,
            Inner::Postgres(tx) => tx.query(sql, values).await?,
        })
    }

    pub async fn get(&self, sql: &str, values: Vec<Value>) -> Result<Option<Row>, Failure> {
        Ok(self.all(sql, values).await?.into_iter().next())
    }

    /// Runs a statement and answers how many rows it changed.
    pub async fn run(&self, sql: &str, values: Vec<Value>) -> Result<u64, Failure> {
        Ok(match &self.inner {
            Inner::Sqlite(tx) => tx.run(sql, values).await?,
            Inner::Postgres(tx) => tx.run(sql, values).await?,
        })
    }

    pub async fn exists(&self, sql: &str, values: Vec<Value>) -> Result<bool, Failure> {
        Ok(!self.all(sql, values).await?.is_empty())
    }

    /// Hints whoever waits for `topic` once the transaction is committed.
    pub fn wake(&self, topic: impl Into<String>) {
        self.topics.lock().unwrap_or_else(PoisonError::into_inner).insert(topic.into());
    }

    pub fn database(&self) -> Database {
        self.store.database()
    }

    /// Commits what came to a result, and rolls back what did not.
    pub async fn end<T>(self, result: Result<T, Failure>) -> Result<T, Failure> {
        let topics = std::mem::take(&mut *self.topics.lock().unwrap_or_else(PoisonError::into_inner));
        // Another process sharing a SQLite file learns of them from the file.
        if let (Ok(_), Mode::Write, Backend::Sqlite(store)) = (&result, self.mode, &self.store.backend) {
            if !topics.is_empty() {
                let topics: Vec<&String> = topics.iter().collect();
                if let Err(failure) = hints::keep(&self, store.writer_id(), &topics).await {
                    return self.end_failed(failure).await;
                }
            }
        }
        if result.is_err() {
            match self.inner {
                Inner::Sqlite(tx) => tx.rollback().await,
                Inner::Postgres(tx) => tx.rollback().await,
            }
            return result;
        }
        match self.inner {
            Inner::Sqlite(tx) => {
                tx.commit().await?;
                for topic in &topics {
                    self.store.wake.emit(topic);
                }
            }
            Inner::Postgres(tx) => tx.commit(&topics).await?,
        }
        result
    }
}

impl Tx<'_> {
    async fn end_failed<T>(self, failure: Failure) -> Result<T, Failure> {
        match self.inner {
            Inner::Sqlite(tx) => tx.rollback().await,
            Inner::Postgres(tx) => tx.rollback().await,
        }
        Err(failure)
    }
}

/// The runs of a write that conflicts.
pub struct Attempts(u32);

impl Attempts {
    pub fn new() -> Self {
        Self(1)
    }

    /// Whether a write that failed so runs again; waits a little, differently each time, when it does.
    pub async fn again(&mut self, failure: &Failure) -> bool {
        let conflict = matches!(failure, Failure::Store(error) if error.kind == StoreErrorKind::Conflict);
        if !conflict || self.0 >= WRITE_ATTEMPTS {
            return false;
        }
        let most = (5 << self.0.min(6)).min(WRITE_RETRY_MS);
        let random = random::<8>().map_or(0, u64::from_be_bytes);
        tokio::time::sleep(Duration::from_millis(random % most)).await;
        self.0 += 1;
        true
    }
}

impl Default for Attempts {
    fn default() -> Self {
        Self::new()
    }
}

/// Runs `body` in a read transaction: everything it asks is of one moment.
#[macro_export]
macro_rules! in_read {
    ($store:expr, $tx:ident => $body:expr) => {{
        let store: &$crate::store::Store = $store;
        async {
            let $tx = store.begin($crate::store::Mode::Read).await?;
            let result: Result<_, $crate::error::Failure> = async { $body }.await;
            $tx.end(result).await
        }
        .await
    }};
}

/// Runs `body` in a serializable transaction, again after a conflict.
#[macro_export]
macro_rules! in_write {
    ($store:expr, $tx:ident => $body:expr) => {{
        let store: &$crate::store::Store = $store;
        async {
            let mut attempts = $crate::store::Attempts::new();
            loop {
                let ended = match store.begin($crate::store::Mode::Write).await {
                    Err(failure) => Err(failure),
                    Ok($tx) => {
                        let result: Result<_, $crate::error::Failure> = async { $body }.await;
                        $tx.end(result).await
                    }
                };
                match ended {
                    Err(failure) if attempts.again(&failure).await => {}
                    ended => break ended,
                }
            }
        }
        .await
    }};
}

/// The values of a statement, in order.
#[macro_export]
macro_rules! values {
    ($($value:expr),* $(,)?) => { vec![$($crate::store::Value::from($value)),*] };
}

/// `(?, ?, …)`, for a list of `count` values, which is never empty.
pub fn placeholders(count: usize) -> String {
    let mut text = String::with_capacity(count * 3 + 2);
    text.push('(');
    for at in 0..count {
        text.push_str(if at == 0 { "?" } else { ", ?" });
    }
    text.push(')');
    text
}

/// Each of `texts`, as a value.
pub fn texts<'a>(texts: impl IntoIterator<Item = &'a String>) -> Vec<Value> {
    texts.into_iter().map(|text| Value::from(text.as_str())).collect()
}
