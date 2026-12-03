//! An empty PostgreSQL filled from the SQLite store of this machine, once. No Node twin.

use std::path::Path;

use super::migrations::{apply, hold_migration_lease, migrate, schema_version, tables};
use super::values::Value;
use super::{placeholders, Store, Tx};
use crate::bounds::{BACKUP_ROWS, MOVE_ROWS};
use crate::error::{Failure, StartRefusal};
use crate::sealing::data_keys::keys_known;
use crate::sealing::encryption_keys::EncryptionKeys;
use crate::{in_read, in_write, values};

#[derive(Debug)]
pub struct Installation {
    id: String,
    moving_at: Option<i64>,
    moved_at: Option<i64>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Moved {
    Now,
    Already,
}

pub async fn installation_of(store: &Store) -> Result<Option<Installation>, Failure> {
    if schema_version(store).await?.is_none() {
        return Ok(None);
    }
    in_read!(store, tx => installation(&tx).await)
}

async fn installation(tx: &Tx<'_>) -> Result<Option<Installation>, Failure> {
    let row = tx.get("SELECT id, moving_at, moved_at FROM installation", values![]).await?;
    row.map(|mut row| {
        Ok(Installation { id: row.take("id")?, moving_at: row.take("moving_at")?, moved_at: row.take("moved_at")? })
    })
    .transpose()
}

/// Refuses a SQLite store whose content is, or may be, in a PostgreSQL.
pub fn live(installation: Option<&Installation>, state_dir: &Path) -> Result<(), StartRefusal> {
    let directory = state_dir.display();
    match installation {
        Some(Installation { moved_at: Some(_), .. }) => Err(StartRefusal::new(
            "store_moved",
            format!("the store of {directory} was moved to a PostgreSQL. Name it in TELO_CONTROL_PLANE_DATABASE_URL."),
        )),
        Some(Installation { moving_at: Some(_), .. }) => Err(StartRefusal::new(
            "store_moved",
            format!(
                "moving the store of {directory} to a PostgreSQL was interrupted. Start once more with its \
                 TELO_CONTROL_PLANE_DATABASE_URL to finish."
            ),
        )),
        _ => Ok(()),
    }
}

async fn mark(sqlite: &Store, column: &str, at: Option<i64>) -> Result<(), Failure> {
    in_write!(sqlite, tx => {
        tx.run(&format!("UPDATE installation SET {column} = ?"), values![at]).await?;
        Ok(())
    })
}

/// Makes PostgreSQL hold what the SQLite store holds, in one transaction, and marks the SQLite store so
/// that it never starts again. The caller holds its lock.
pub async fn move_store(
    sqlite: &Store,
    postgres: &Store,
    state_dir: &Path,
    keys: Option<&EncryptionKeys>,
) -> Result<Moved, StartRefusal> {
    let directory = state_dir.display();
    let Some(from) = installation_of(sqlite).await? else { return Ok(Moved::Already) };
    if let Some(to) = installation_of(postgres).await? {
        return finished(sqlite, &from, &to, state_dir).await;
    }
    if from.moved_at.is_some() {
        return Err(StartRefusal::new(
            "store_moved",
            format!(
                "the store of {directory} was moved to another PostgreSQL than TELO_CONTROL_PLANE_DATABASE_URL names, \
                 which is empty."
            ),
        ));
    }
    if let Some(keys) = keys {
        keys_known(sqlite, keys).await?;
    }
    migrate(sqlite).await?;
    mark(sqlite, "moving_at", Some(sqlite.now())).await?;
    let filled = fill(sqlite, postgres).await;
    match filled {
        Ok(true) => {
            mark(sqlite, "moved_at", Some(sqlite.now())).await?;
            Ok(Moved::Now)
        }
        failed => {
            let found = installation_of(postgres).await?;
            if let Some(to) = found {
                return finished(sqlite, &from, &to, state_dir).await;
            }
            // Nothing is there: the SQLite store is still the live one.
            mark(sqlite, "moving_at", None).await?;
            failed?;
            Err(StartRefusal::other("the store could not be moved to PostgreSQL"))
        }
    }
}

/// Makes an empty PostgreSQL hold what the SQLite store holds, in one transaction; `false` where it is not
/// empty.
pub async fn fill(sqlite: &Store, postgres: &Store) -> Result<bool, Failure> {
    in_read!(sqlite, source => {
        in_write!(postgres, tx => {
            hold_migration_lease(&tx).await?;
            // Another replica may have made it its own meanwhile.
            let taken = match super::migrations::is_empty(&tx).await? {
                true => None,
                false => installation(&tx).await?,
            };
            if taken.is_some() {
                return Ok(false);
            }
            apply(&tx).await?;
            tx.run("DELETE FROM installation", values![]).await?;
            for table in tables() {
                copy(&table, &source, &tx).await?;
            }
            tx.run("UPDATE installation SET moving_at = NULL", values![]).await?;
            Ok(true)
        })
    })
}

/// Makes an empty SQLite store hold what a PostgreSQL holds at one moment.
pub async fn fill_from_postgres(postgres: &Store, sqlite: &Store) -> Result<(), Failure> {
    in_read!(postgres, source => {
        in_write!(sqlite, tx => {
            apply(&tx).await?;
            tx.run("DELETE FROM installation", values![]).await?;
            for table in tables() {
                let cursor = format!("copy_{table}");
                source.run(&format!("DECLARE {cursor} NO SCROLL CURSOR FOR SELECT * FROM {table}"), values![]).await?;
                loop {
                    let rows = source.all(&format!("FETCH FORWARD {BACKUP_ROWS} FROM {cursor}"), values![]).await?;
                    let last = (rows.len() as i64) < BACKUP_ROWS;
                    for row in rows {
                        insert(&table, row, &tx).await?;
                    }
                    if last {
                        break;
                    }
                }
                source.run(&format!("CLOSE {cursor}"), values![]).await?;
            }
            Ok(())
        })
    })
}

async fn insert(table: &str, row: super::Row, destination: &Tx<'_>) -> Result<(), Failure> {
    let (columns, values) = row.into_parts();
    let sql = format!("INSERT INTO {table} ({}) VALUES {}", columns.join(", "), placeholders(columns.len()));
    destination.run(&sql, values).await?;
    Ok(())
}

/// PostgreSQL holds a store already: this machine's, or another's.
async fn finished(
    sqlite: &Store,
    from: &Installation,
    to: &Installation,
    state_dir: &Path,
) -> Result<Moved, StartRefusal> {
    if to.id != from.id {
        if from.moved_at.is_none() {
            mark(sqlite, "moving_at", None).await?;
        }
        let directory = state_dir.display();
        return Err(StartRefusal::new(
            "store_moved",
            format!(
                "TELO_CONTROL_PLANE_DATABASE_URL names the store of another control plane, and {directory} holds one \
                 of its own. Name an empty PostgreSQL to move it there, or another TELO_CONTROL_PLANE_STATE_DIR."
            ),
        ));
    }
    if from.moved_at.is_none() {
        mark(sqlite, "moved_at", Some(sqlite.now())).await?;
    }
    Ok(Moved::Already)
}

/// Every row of a table, a page at a time in the order they were made.
async fn copy(table: &str, source: &Tx<'_>, destination: &Tx<'_>) -> Result<(), Failure> {
    let mut after = 0_i64;
    loop {
        let sql = format!("SELECT rowid AS copied_row, * FROM {table} WHERE rowid > ? ORDER BY rowid LIMIT ?");
        let rows = source.all(&sql, values![after, MOVE_ROWS]).await?;
        let last = (rows.len() as i64) < MOVE_ROWS;
        for mut row in rows {
            after = row.take("copied_row")?;
            let (columns, values): (Vec<String>, Vec<Value>) = {
                let (columns, values) = row.into_parts();
                columns.iter().cloned().zip(values).skip(1).unzip()
            };
            let sql = format!("INSERT INTO {table} ({}) VALUES {}", columns.join(", "), placeholders(columns.len()));
            destination.run(&sql, values).await?;
        }
        if last {
            return Ok(());
        }
    }
}
