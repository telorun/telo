//! The schema, and bringing a store to it. No Node twin.
//!
//! Migrations are numbered, go forward only and only expand: a build of the version before keeps working
//! on the schema of the one after, until it is replaced.

use super::{Database, Store, Tx};
use crate::error::{Failure, StartRefusal};
use crate::random::{hex, random};
use crate::{in_read, in_write, values};

struct Migration {
    version: i64,
    sql: &'static str,
}

const MIGRATIONS: &[Migration] = &[
    Migration { version: 1, sql: include_str!("migrations/0001_initial.sql") },
    Migration { version: 2, sql: include_str!("migrations/0002_accounts.sql") },
    Migration { version: 3, sql: include_str!("migrations/0003_sessions.sql") },
    Migration { version: 4, sql: include_str!("migrations/0004_sources.sql") },
    Migration { version: 5, sql: include_str!("migrations/0005_suspended_reason.sql") },
    Migration { version: 6, sql: include_str!("migrations/0006_edge_intermediates.sql") },
    Migration { version: 7, sql: include_str!("migrations/0007_shares.sql") },
    Migration { version: 8, sql: include_str!("migrations/0008_edge_hosts.sql") },
    Migration { version: 9, sql: include_str!("migrations/0009_session_agent_state.sql") },
];

pub const SCHEMA_VERSION: i64 = MIGRATIONS[MIGRATIONS.len() - 1].version;

/// PostgreSQL's lock every migration, and a store's move, is made under: one replica at a time.
const MIGRATION_LEASE: i64 = 0x7465_6c6f;

/// The schema version of a store; `None` for a database that holds none.
pub async fn schema_version(store: &Store) -> Result<Option<i64>, Failure> {
    in_read!(store, tx => version_of(&tx).await)
}

async fn version_of(tx: &Tx<'_>) -> Result<Option<i64>, Failure> {
    let table = match tx.database() {
        Database::Sqlite => "SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'",
        Database::Postgres => {
            "SELECT 1 AS found FROM pg_catalog.pg_tables WHERE schemaname = current_schema() AND tablename = 'schema_migrations'"
        }
    };
    if !tx.exists(table, values![]).await? {
        return Ok(None);
    }
    match tx.get("SELECT max(version) AS version FROM schema_migrations", values![]).await? {
        Some(mut row) => row.take("version"),
        None => Ok(None),
    }
}

/// Whether a database holds no store at all.
pub async fn is_empty(tx: &Tx<'_>) -> Result<bool, Failure> {
    Ok(version_of(tx).await?.is_none())
}

/// Brings a store to this build's schema, in one transaction.
pub async fn migrate(store: &Store) -> Result<(), StartRefusal> {
    if let Some(version) = schema_version(store).await? {
        readable(version)?;
        if version == SCHEMA_VERSION {
            return Ok(());
        }
    }
    let migrated: Result<Result<(), StartRefusal>, Failure> = in_write!(store, tx => {
        hold_migration_lease(&tx).await?;
        // Another replica may have been first, and newer.
        if let Err(refusal) = readable(version_of(&tx).await?.unwrap_or(0)) {
            return Ok(Err(refusal));
        }
        apply(&tx).await?;
        Ok(Ok(()))
    });
    migrated?
}

/// Holds the rest of a PostgreSQL transaction to one replica; a SQLite store's lock is its process's.
pub async fn hold_migration_lease(tx: &Tx<'_>) -> Result<(), Failure> {
    if tx.database() == Database::Postgres {
        tx.run("SELECT pg_advisory_xact_lock(?)", values![MIGRATION_LEASE]).await?;
    }
    Ok(())
}

/// The migrations a store lacks, within `tx`.
pub async fn apply(tx: &Tx<'_>) -> Result<(), Failure> {
    tx.run(
        "CREATE TABLE IF NOT EXISTS schema_migrations (version bigint PRIMARY KEY, applied_at bigint NOT NULL)",
        values![],
    )
    .await?;
    let applied = version_of(tx).await?.unwrap_or(0);
    for migration in MIGRATIONS.iter().filter(|migration| migration.version > applied) {
        for statement in statements(migration.sql) {
            match tx.database() {
                Database::Sqlite => tx.run(&statement, values![]).await?,
                Database::Postgres => tx.run(&compared_by_bytes(&statement), values![]).await?,
            };
        }
        let recorded = values![migration.version, tx.now];
        tx.run("INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)", recorded).await?;
    }
    tx.run(
        "INSERT INTO installation (id, created_at) SELECT ?, ? WHERE NOT EXISTS (SELECT 1 FROM installation)",
        values![hex(&random::<16>()?), tx.now],
    )
    .await?;
    Ok(())
}

fn readable(version: i64) -> Result<(), StartRefusal> {
    if version <= SCHEMA_VERSION {
        return Ok(());
    }
    Err(StartRefusal::new(
        "schema_newer",
        format!(
            "the store is of schema {version}, and this control plane reads up to {SCHEMA_VERSION}. Run the release \
             that wrote it, or restore the backup made before it."
        ),
    ))
}

fn statements(sql: &str) -> impl Iterator<Item = String> + '_ {
    let mut text = String::with_capacity(sql.len());
    for line in sql.lines().filter(|line| !line.trim_start().starts_with("--")) {
        text.push_str(line);
        text.push('\n');
    }
    let statements: Vec<String> =
        text.split(';').map(str::trim).filter(|part| !part.is_empty()).map(str::to_owned).collect();
    statements.into_iter()
}

/// A statement as PostgreSQL reads it: text compares by its bytes there too, as a cursor needs.
fn compared_by_bytes(statement: &str) -> String {
    let typed = |line: &str| match line.strip_prefix("  ").and_then(|column| column.split_once(" text")) {
        Some((name, rest))
            if !name.contains([' ', '(']) && !rest.starts_with(|letter: char| letter.is_alphanumeric()) =>
        {
            format!("  {name} text COLLATE \"C\"{rest}")
        }
        _ => line.to_owned(),
    };
    statement.lines().map(typed).collect::<Vec<_>>().join("\n")
}

/// Every table, one after those it references.
pub fn tables() -> Vec<String> {
    let created = |statement: String| {
        let name = statement.strip_prefix("CREATE TABLE ")?.split([' ', '(']).next()?.to_owned();
        Some(name)
    };
    MIGRATIONS.iter().flat_map(|migration| statements(migration.sql)).filter_map(created).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_text_column_compares_by_its_bytes() {
        let all = MIGRATIONS.iter().flat_map(|migration| statements(migration.sql));
        for statement in all.filter(|statement| statement.starts_with("CREATE TABLE")) {
            for line in compared_by_bytes(&statement).lines().filter(|line| line.contains(" text")) {
                assert!(line.contains("text COLLATE \"C\""), "{line}");
            }
        }
    }

    #[test]
    fn a_table_comes_after_what_it_references() {
        let tables = tables();
        let all = MIGRATIONS.iter().flat_map(|migration| statements(migration.sql));
        for statement in all.filter(|statement| statement.starts_with("CREATE TABLE")) {
            let of = statement["CREATE TABLE ".len()..].split([' ', '(']).next().unwrap();
            let at = tables.iter().position(|table| table == of).unwrap();
            for referenced in statement.split("REFERENCES ").skip(1) {
                let name = referenced.split([' ', '(']).next().unwrap();
                assert!(tables[..at].iter().any(|table| table == name), "{of} references {name}");
            }
        }
    }
}
