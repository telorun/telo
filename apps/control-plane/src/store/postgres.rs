//! PostgreSQL, shared by every replica. No Node twin.

use std::collections::BTreeSet;
use std::future::{poll_fn, Future};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Instant;

use bytes::BytesMut;
use rustls::ClientConfig;
use tokio::sync::{OwnedSemaphorePermit, Semaphore};
use tokio::task::AbortHandle;
use tokio::time::timeout;
use tokio_postgres::error::SqlState;
use tokio_postgres::types::{FromSql, IsNull, ToSql, Type};
use tokio_postgres::{AsyncMessage, Client, Config};

use super::postgres_tls::PostgresTls;
use super::values::{Row, Value};
use super::wake::Wake;
use super::{Mode, StoreError, StoreErrorKind};
use crate::bounds::{LISTEN_RETRY, POSTGRES_CONNECT, POSTGRES_CONNECTIONS, POSTGRES_IDLE, STORE_WAIT, STORE_WAITERS};
use crate::error::ConfigError;

const CHANNEL: &str = "telo_control_plane";

pub struct PostgresOptions {
    pub url: String,
    pub tls: Arc<ClientConfig>,
}

pub struct PostgresStore {
    pool: Arc<Pool>,
    wake: Wake,
    listener: Option<AbortHandle>,
    reaper: AbortHandle,
}

struct Pool {
    config: Config,
    tls: PostgresTls,
    /// One permit for each connection but the one that listens.
    room: Arc<Semaphore>,
    waiters: Arc<Semaphore>,
    idle: Mutex<Vec<(Client, Instant)>>,
}

/// A connection string, with libpq's names of the verified modes: a server's certificate is always
/// verified here.
fn config(url: &str) -> Result<Config, ConfigError> {
    let mut verified = false;
    let mut parsed = url::Url::parse(url)
        .map_err(|_| ConfigError("TELO_CONTROL_PLANE_DATABASE_URL must be a postgres:// URL".to_owned()))?;
    let pairs: Vec<(String, String)> = parsed
        .query_pairs()
        .map(|(name, value)| {
            let strict = name == "sslmode" && matches!(&*value, "verify-ca" | "verify-full");
            verified |= strict;
            (name.into_owned(), if strict { "require".to_owned() } else { value.into_owned() })
        })
        .collect();
    if verified {
        parsed.query_pairs_mut().clear().extend_pairs(pairs);
    }
    let mut config: Config = parsed.as_str().parse().map_err(|error: tokio_postgres::Error| {
        // What does not read is a parameter's name; the error quotes no credential.
        ConfigError(format!("TELO_CONTROL_PLANE_DATABASE_URL does not read: {error}"))
    })?;
    config.application_name("telo-control-plane").connect_timeout(POSTGRES_CONNECT);
    Ok(config)
}

impl PostgresStore {
    pub fn new(options: PostgresOptions) -> Result<Self, ConfigError> {
        let pool = Arc::new(Pool {
            config: config(&options.url)?,
            tls: PostgresTls(options.tls),
            room: Arc::new(Semaphore::new(POSTGRES_CONNECTIONS - 1)),
            waiters: Arc::new(Semaphore::new(STORE_WAITERS)),
            idle: Mutex::default(),
        });
        let reaped = Arc::clone(&pool);
        let reaper = tokio::spawn(async move {
            loop {
                tokio::time::sleep(POSTGRES_IDLE / 2).await;
                reaped.idle().retain(|(client, since)| !client.is_closed() && since.elapsed() < POSTGRES_IDLE);
            }
        });
        Ok(Self { pool, wake: Wake::new(), listener: None, reaper: reaper.abort_handle() })
    }

    pub(super) fn wake(&self) -> Wake {
        self.wake.clone()
    }

    /// Hears the hints of every replica, over a connection of its own that is made again when it is lost.
    pub fn listen(&mut self) {
        let (pool, wake) = (Arc::clone(&self.pool), self.wake.clone());
        let task = tokio::spawn(async move {
            loop {
                let error = pool.hear(&wake).await;
                tracing::warn!(error = %error, "the connection that hears other replicas was lost");
                tokio::time::sleep(LISTEN_RETRY).await;
            }
        });
        self.listener = Some(task.abort_handle());
    }

    pub(super) async fn begin(&self, mode: Mode) -> Result<(PostgresTx, i64), StoreError> {
        let busy = || StoreError::new(StoreErrorKind::Busy, "too many transactions wait for the store");
        let waiting = Arc::clone(&self.pool.waiters).try_acquire_owned().map_err(|_| busy())?;
        let turn = match timeout(STORE_WAIT, Arc::clone(&self.pool.room).acquire_owned()).await {
            Ok(Ok(permit)) => permit,
            _ => return Err(busy()),
        };
        drop(waiting);
        let begin = match mode {
            Mode::Read => "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY",
            Mode::Write => "BEGIN ISOLATION LEVEL SERIALIZABLE",
        };
        let client = loop {
            let Some(kept) = self.pool.kept() else {
                let fresh = self.pool.connected().await?;
                fresh.batch_execute(begin).await.map_err(|error| store_error(&error))?;
                break fresh;
            };
            // One kept idle may have been closed meanwhile.
            if kept.batch_execute(begin).await.is_ok() {
                break kept;
            }
        };
        let tx = PostgresTx { client: Some(client), pool: Arc::clone(&self.pool), _turn: turn };
        let mut rows = tx
            .query("SELECT CAST(floor(extract(epoch FROM clock_timestamp()) * 1000) AS bigint) AS now", Vec::new())
            .await?;
        let now = rows.pop().and_then(|mut row| row.take("now").ok());
        let now = now.ok_or_else(|| StoreError::new(StoreErrorKind::Other, "the database told no time"))?;
        Ok((tx, now))
    }

    pub(super) async fn close(self) {
        if let Some(listener) = &self.listener {
            listener.abort();
        }
        self.reaper.abort();
        self.pool.idle().clear();
    }
}

impl Pool {
    fn idle(&self) -> std::sync::MutexGuard<'_, Vec<(Client, Instant)>> {
        self.idle.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn kept(&self) -> Option<Client> {
        let mut idle = self.idle();
        while let Some((client, _)) = idle.pop() {
            if !client.is_closed() {
                return Some(client);
            }
        }
        None
    }

    async fn connected(&self) -> Result<Client, StoreError> {
        let connecting = timeout(POSTGRES_CONNECT, self.config.connect(self.tls.clone())).await;
        let (client, connection) = connecting.map_err(|_| too_long())?.map_err(|error| store_error(&error))?;
        // It ends with its client; how is told to whoever asks over it.
        tokio::spawn(async move {
            if let Err(error) = connection.await {
                tracing::warn!(error = %error, "a connection to the database failed");
            }
        });
        Ok(client)
    }

    async fn hear(&self, wake: &Wake) -> StoreError {
        let connecting = timeout(POSTGRES_CONNECT, self.config.connect(self.tls.clone())).await;
        let (client, mut connection) = match connecting {
            Ok(Ok(connected)) => connected,
            Ok(Err(error)) => return store_error(&error),
            Err(_) => return too_long(),
        };
        let listen = format!("LISTEN {CHANNEL}");
        let mut listening = std::pin::pin!(client.batch_execute(&listen));
        let mut listened = false;
        loop {
            let message = poll_fn(|cx| {
                if !listened {
                    if let std::task::Poll::Ready(answered) = listening.as_mut().poll(cx) {
                        listened = true;
                        if let Err(error) = answered {
                            return std::task::Poll::Ready(Err(store_error(&error)));
                        }
                        // What was written before is not told again.
                        wake.emit_all();
                    }
                }
                connection.poll_message(cx).map(|message| match message {
                    Some(Ok(message)) => Ok(message),
                    Some(Err(error)) => Err(store_error(&error)),
                    None => Err(StoreError::new(StoreErrorKind::Unavailable, "the connection ended")),
                })
            })
            .await;
            match message {
                Ok(AsyncMessage::Notification(notification)) => wake.emit(notification.payload()),
                Ok(_) => {}
                Err(error) => return error,
            }
        }
    }
}

fn too_long() -> StoreError {
    StoreError::new(StoreErrorKind::Unavailable, "connecting to the database took too long")
}

pub(super) struct PostgresTx {
    /// Gone once the transaction ended, which gives its connection back.
    client: Option<Client>,
    pool: Arc<Pool>,
    _turn: OwnedSemaphorePermit,
}

/// `?` as PostgreSQL numbers it. No statement holds one in a literal.
fn numbered(sql: &str) -> String {
    let mut text = String::with_capacity(sql.len() + 16);
    let mut at = 0;
    for letter in sql.chars() {
        if letter == '?' {
            at += 1;
            text.push('$');
            text.push_str(&at.to_string());
        } else {
            text.push(letter);
        }
    }
    text
}

impl PostgresTx {
    fn client(&self) -> Result<&Client, StoreError> {
        self.client.as_ref().ok_or_else(|| StoreError::new(StoreErrorKind::Other, "the transaction is over"))
    }

    async fn batch(&self, sql: &str) -> Result<(), StoreError> {
        self.client()?.batch_execute(sql).await.map_err(|error| store_error(&error))
    }

    pub(super) async fn query(&self, sql: &str, values: Vec<Value>) -> Result<Vec<Row>, StoreError> {
        let parameters: Vec<(&(dyn ToSql + Sync), Type)> =
            values.iter().map(|value| (value as &(dyn ToSql + Sync), value.sql_type())).collect();
        let rows =
            self.client()?.query_typed(&numbered(sql), &parameters).await.map_err(|error| store_error(&error))?;
        let Some(first) = rows.first() else { return Ok(Vec::new()) };
        let columns: Arc<[String]> = first.columns().iter().map(|column| column.name().to_owned()).collect();
        rows.iter()
            .map(|row| {
                let values = (0..columns.len()).map(|at| row.try_get::<_, Value>(at)).collect::<Result<_, _>>();
                let values = values.map_err(|error| store_error(&error))?;
                Ok(Row { columns: Arc::clone(&columns), values })
            })
            .collect()
    }

    pub(super) async fn run(&self, sql: &str, values: Vec<Value>) -> Result<u64, StoreError> {
        let parameters: Vec<(&(dyn ToSql + Sync), Type)> =
            values.iter().map(|value| (value as &(dyn ToSql + Sync), value.sql_type())).collect();
        let client = self.client()?;
        client.execute_typed(&numbered(sql), &parameters).await.map_err(|error| store_error(&error))
    }

    pub(super) async fn commit(mut self, topics: &BTreeSet<String>) -> Result<(), StoreError> {
        let hinted = async {
            for topic in topics {
                self.query("SELECT pg_notify(?, ?)", vec![CHANNEL.into(), topic.as_str().into()]).await?;
            }
            self.batch("COMMIT").await
        }
        .await;
        match hinted {
            Ok(()) => {
                self.give_back();
                Ok(())
            }
            Err(error) => {
                self.rollback().await;
                Err(error)
            }
        }
    }

    pub(super) async fn rollback(mut self) {
        if self.batch("ROLLBACK").await.is_ok() {
            self.give_back();
        }
        // Otherwise the connection's state is unknown, and it is closed with the transaction.
    }

    fn give_back(&mut self) {
        if let Some(client) = self.client.take().filter(|client| !client.is_closed()) {
            self.pool.idle().push((client, Instant::now()));
        }
    }
}

fn store_error(error: &tokio_postgres::Error) -> StoreError {
    let Some(refused) = error.as_db_error() else {
        // The connection's own failure: nothing was said of the statement.
        let reads = error.is_closed() || std::error::Error::source(error).is_some();
        let kind = if reads { StoreErrorKind::Unavailable } else { StoreErrorKind::Other };
        return StoreError::new(kind, described(error));
    };
    let code = refused.code();
    let kind = match code {
        // A uniqueness, or a table, a concurrent writer took first: the next run sees what it wrote.
        &SqlState::T_R_SERIALIZATION_FAILURE
        | &SqlState::T_R_DEADLOCK_DETECTED
        | &SqlState::UNIQUE_VIOLATION
        | &SqlState::DUPLICATE_TABLE => StoreErrorKind::Conflict,
        &SqlState::DISK_FULL => StoreErrorKind::Full,
        code if ["08", "53", "57P"].iter().any(|class| code.code().starts_with(class)) => StoreErrorKind::Unavailable,
        _ => StoreErrorKind::Other,
    };
    // Its detail may quote a row, and is left out.
    StoreError::new(kind, format!("{} ({})", refused.message(), code.code()))
}

fn described(error: &tokio_postgres::Error) -> String {
    match std::error::Error::source(error) {
        Some(source) => format!("{error}: {source}"),
        None => error.to_string(),
    }
}

impl Value {
    fn sql_type(&self) -> Type {
        match self {
            // Inferred from where it stands.
            Self::Null => Type::UNKNOWN,
            Self::Integer(_) => Type::INT8,
            Self::Text(_) => Type::TEXT,
            Self::Bytes(_) => Type::BYTEA,
        }
    }
}

type Fault = Box<dyn std::error::Error + Sync + Send>;

impl ToSql for Value {
    fn to_sql(&self, of: &Type, out: &mut BytesMut) -> Result<IsNull, Fault> {
        match self {
            Self::Null => Ok(IsNull::Yes),
            Self::Integer(value) => value.to_sql(of, out),
            Self::Text(value) => value.to_sql(of, out),
            Self::Bytes(value) => value.to_sql(of, out),
        }
    }

    fn accepts(_: &Type) -> bool {
        true
    }

    tokio_postgres::types::to_sql_checked!();
}

impl<'a> FromSql<'a> for Value {
    fn from_sql(of: &Type, raw: &'a [u8]) -> Result<Self, Fault> {
        Ok(match *of {
            Type::INT8 => Self::Integer(i64::from_sql(of, raw)?),
            Type::INT4 => Self::Integer(i32::from_sql(of, raw)?.into()),
            Type::INT2 => Self::Integer(i16::from_sql(of, raw)?.into()),
            Type::BOOL => Self::Integer(bool::from_sql(of, raw)?.into()),
            Type::BYTEA => Self::Bytes(raw.to_vec()),
            // `pg_notify` and its like answer nothing.
            Type::VOID => Self::Null,
            _ => Self::Text(std::str::from_utf8(raw)?.to_owned()),
        })
    }

    fn from_sql_null(_: &Type) -> Result<Self, Fault> {
        Ok(Self::Null)
    }

    fn accepts(_: &Type) -> bool {
        true
    }
}
