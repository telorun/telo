//! Copies of the store, always as a SQLite file, and bringing one back. No Node twin.
//!
//! A backup an operator asks for holds the encryption key this program made, so that the one file restores a
//! machine; a key the operator supplied is theirs, and the daily ones hold none. Blobs are in none of them:
//! what is restored without its content says so.

use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};

use bytes::Bytes;
use telorun_deploy_protocol::shapes::DeploymentStatus;
use tokio::io::AsyncReadExt;

use crate::blobs::{Blobs, ByteRange};
use crate::bounds::{BACKUPS_KEPT, BACKUP_EVERY, BACKUP_LEASE, FILE_CHUNK_BYTES};
use crate::config::Config;
use crate::error::{Failure, StartRefusal};
use crate::host::Host;
use crate::instants;
use crate::model::deployments::finish;
use crate::random::{new_own_id, random_hex};
use crate::sealing::encryption_keys::generated_key_file;
use crate::start::{open_blobs, store_settings};
use crate::store::leases::{claim, guard, release};
use crate::store::migrations::{migrate, schema_version, SCHEMA_VERSION};
use crate::store::move_store::{fill, fill_from_postgres, installation_of};
use crate::store::open::{open_running_store, postgres, sqlite_file};
use crate::store::records::{insert, select, select_one};
use crate::store::{host_state, private_directory, SqliteStore, StateLock, Store};
use crate::{in_read, in_write, record, values};

record! {
    pub struct BackupRow of "backups" {
        id: String,
        kind: String,
        blob_key: String,
        bytes: i64,
        created_at: i64,
    }
}

const DAILY: &str = "daily";
const ENCRYPTION_KEY: &str = "encryption-key";

/// A file that is gone when it is dropped, with what SQLite keeps beside it.
struct Temporary(PathBuf);

impl Temporary {
    fn below(directory: &Path) -> Result<Self, StartRefusal> {
        let failed = |error: io::Error| StartRefusal::other(format!("{} cannot be used: {error}", directory.display()));
        private_directory(directory).map_err(failed)?;
        let file = directory.join(format!("backup-{}.sqlite", random_hex()?));
        // Made here, so that nobody else reads it while it is written.
        OpenOptions::new().write(true).create_new(true).mode(0o600).open(&file).map_err(failed)?;
        Ok(Self(file))
    }
}

impl Drop for Temporary {
    fn drop(&mut self) {
        for suffix in ["", "-wal", "-shm", "-journal"] {
            let mut file = self.0.clone().into_os_string();
            file.push(suffix);
            if let Err(error) = fs::remove_file(&file) {
                if error.kind() != io::ErrorKind::NotFound {
                    tracing::warn!(error = %error, "what is left of a backup could not be removed");
                }
            }
        }
    }
}

/// Copies a store into `file`, without what only the running program needs.
async fn copy(store: &Store, file: &Path) -> Result<(), Failure> {
    match store.backup_to(file).await {
        Some(copied) => copied?,
        None => {
            let sqlite = Store::sqlite(SqliteStore::open(file)?, None);
            let filled = fill_from_postgres(store, &sqlite).await;
            sqlite.close().await;
            filled?;
        }
    }
    let copy = Store::sqlite(SqliteStore::open(file)?, None);
    let trimmed: Result<(), Failure> = in_write!(&copy, tx => {
        for table in ["log_pieces", "log_tails"] {
            tx.run(&format!("DELETE FROM {table}"), values![]).await?;
        }
        Ok(())
    });
    copy.close().await;
    trimmed
}

/// Backs a store up to where backups are put, with no key.
pub async fn back_up(
    store: &Store,
    backups: &Blobs,
    state_dir: &Path,
    kind: &'static str,
) -> Result<BackupRow, StartRefusal> {
    let temporary = Temporary::below(&state_dir.join("spool"))?;
    copy(store, &temporary.0).await?;
    let failed = |why: &dyn std::fmt::Display| StartRefusal::other(format!("the backup cannot be put away: {why}"));
    let mut file = tokio::fs::File::open(&temporary.0).await.map_err(|error| failed(&error))?;
    let size = file.metadata().await.map_err(|error| failed(&error))?.len();
    let now = store.now();
    let blob_key = format!("{kind}/{}-{}.sqlite", instants::basic(now).to_lowercase(), random_hex()?);
    let mut writer = backups.begin(&blob_key, Some(size)).await.map_err(|error| failed(&error))?;
    loop {
        let mut chunk = vec![0; FILE_CHUNK_BYTES];
        let read = file.read(&mut chunk).await.map_err(|error| failed(&error))?;
        if read == 0 {
            break;
        }
        chunk.truncate(read);
        writer.write(Bytes::from(chunk)).await.map_err(|error| failed(&error))?;
    }
    let bytes = writer.finish().await.map_err(|error| failed(&error))?;
    Ok(BackupRow {
        id: new_own_id("bkp")?,
        kind: kind.to_owned(),
        blob_key,
        bytes: i64::try_from(bytes).unwrap_or(i64::MAX),
        created_at: now,
    })
}

pub async fn record_backup(store: &Store, row: &BackupRow) -> Result<(), Failure> {
    in_write!(store, tx => {
        insert(&tx, row, "").await?;
        Ok(())
    })
}

/// Backs the store up once a day, by one replica at a time, and lets go of the oldest.
pub async fn daily(host: &Host, holder: &str) -> Result<(), Failure> {
    let store = &host.store;
    let recent = || async {
        let newest = "WHERE kind = ? AND created_at > ? LIMIT 1";
        let recent: Option<BackupRow> = in_read!(store, tx => {
            select_one(&tx, newest, values![DAILY, tx.now - BACKUP_EVERY]).await
        })?;
        Ok::<_, Failure>(recent.is_some())
    };
    if recent().await? {
        return Ok(());
    }
    let Some(lease) = claim(store, "backup", holder, BACKUP_LEASE).await? else { return Ok(()) };
    // Whoever held the lease before may have made the day's meanwhile.
    if recent().await? {
        return release(store, &lease).await;
    }
    let made = Box::pin(back_up(store, &host.backups, &host.state_dir, DAILY)).await;
    let made = made.map_err(|refusal| Failure::internal(refusal.message))?;
    let recorded = in_write!(store, tx => {
        guard(&tx, &lease).await?;
        insert(&tx, &made, "").await?;
        Ok(())
    });
    if let Err(failure) = recorded {
        // A backup no row names would never be let go of.
        host.backups.delete(&made.blob_key).await.map_err(|error| Failure::internal(error.to_string()))?;
        return Err(failure);
    }
    tracing::info!(bytes = made.bytes, "the store was backed up");
    for kind in [DAILY, "schema"] {
        let older: Vec<BackupRow> = in_read!(store, tx => {
            select(&tx, "WHERE kind = ? ORDER BY created_at DESC LIMIT 1000 OFFSET ?", values![kind, BACKUPS_KEPT]).await
        })?;
        for row in older {
            host.backups.delete(&row.blob_key).await.map_err(|error| Failure::internal(error.to_string()))?;
            in_write!(store, tx => tx.run("DELETE FROM backups WHERE id = ?", values![&row.id]).await)?;
        }
    }
    release(store, &lease).await
}

/// Writes a backup of the control plane that runs on this machine's store to `output`, with the key this
/// program made. Answers whether it holds one.
pub async fn write_backup(config: &Config, output: &Path) -> Result<bool, StartRefusal> {
    let directory = output.parent().filter(|parent| !parent.as_os_str().is_empty()).unwrap_or(Path::new("."));
    let failed = |error: io::Error| StartRefusal::other(format!("{} cannot be written: {error}", output.display()));
    if output.exists() {
        return Err(StartRefusal::other(format!("{} is there already", output.display())));
    }
    let file = directory.join(format!(".backup-{}.sqlite", random_hex()?));
    OpenOptions::new().write(true).create_new(true).mode(0o600).open(&file).map_err(failed)?;
    let temporary = Temporary(file);
    let store = open_running_store(&store_settings(config, None)?).await?;
    let copied = copy(&store, &temporary.0).await;
    store.close().await;
    copied?;
    let key = generated_key_file(&config.state_dir);
    let given = config.encryption_key.is_some() || config.encryption_key_file.is_some();
    let holds_key = !given && key.exists();
    if holds_key {
        let text = fs::read_to_string(&key).map_err(failed)?;
        let copy = Store::sqlite(SqliteStore::open(&temporary.0)?, None);
        let kept: Result<(), Failure> = in_write!(&copy, tx => {
            tx.run("CREATE TABLE backup_secrets (name text PRIMARY KEY, content text NOT NULL)", values![]).await?;
            tx.run("INSERT INTO backup_secrets (name, content) VALUES (?, ?)", values![ENCRYPTION_KEY, &text]).await?;
            Ok(())
        });
        copy.close().await;
        kept?;
    }
    fs::set_permissions(&temporary.0, fs::Permissions::from_mode(0o600)).map_err(failed)?;
    fs::File::open(&temporary.0).and_then(|file| file.sync_all()).map_err(failed)?;
    fs::hard_link(&temporary.0, output).map_err(failed)?;
    Ok(holds_key)
}

/// What a restore came to, for whoever ran it.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Restored {
    /// Where the store that was there before was moved.
    pub replaced: Option<PathBuf>,
    /// The key this program made, written where it is read from.
    pub key_written: bool,
    /// Versions whose content is not there any more.
    pub without_content: u64,
}

/// Brings a backup back, into SQLite or an empty PostgreSQL. What agents run meanwhile is adopted as they
/// report it, and rolled back by nothing here.
pub async fn restore(config: &Config, input: &Path) -> Result<Restored, StartRefusal> {
    let unread =
        |error: &dyn std::fmt::Display| StartRefusal::other(format!("{} is no backup: {error}", input.display()));
    let lock = StateLock::acquire(&config.state_dir)?;
    let temporary = Temporary::below(&config.state_dir.join("spool"))?;
    fs::copy(input, &temporary.0).map_err(|error| unread(&error))?;
    let store = Store::sqlite(SqliteStore::open(&temporary.0).map_err(|error| unread(&error))?, None);
    let prepared = prepare(config, &store, input).await;
    store.close().await;
    let (key, without_content) = prepared?;
    let mut restored = Restored { without_content, ..Restored::default() };
    let failed = |error: io::Error| StartRefusal::other(format!("the store cannot be put in place: {error}"));
    if let Some(key) = key.filter(|_| config.encryption_key.is_none() && config.encryption_key_file.is_none()) {
        let file = generated_key_file(&config.state_dir);
        restored.key_written = write_key(&file, &key).map_err(failed)?;
    }
    match &config.database_url {
        Some(url) => {
            let settings = store_settings(config, None)?;
            let postgres = postgres(&settings, url, false)?;
            let source = Store::sqlite(SqliteStore::open(&temporary.0)?, None);
            let filled = fill(&source, &postgres).await;
            source.close().await;
            postgres.close().await;
            if !filled? {
                return Err(StartRefusal::other(
                    "TELO_CONTROL_PLANE_DATABASE_URL names a PostgreSQL that holds a store. Name an empty one.",
                ));
            }
        }
        None => {
            let file = sqlite_file(&config.state_dir);
            if let Some(directory) = file.parent() {
                private_directory(directory).map_err(failed)?;
            }
            if file.exists() {
                let replaced = file.with_file_name(format!("replaced-{}.sqlite", instants::now()));
                for suffix in ["-wal", "-shm", ""] {
                    let of = |path: &Path| {
                        let mut path = path.as_os_str().to_owned();
                        path.push(suffix);
                        PathBuf::from(path)
                    };
                    match fs::rename(of(&file), of(&replaced)) {
                        Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(failed(error)),
                        _ => {}
                    }
                }
                restored.replaced = Some(replaced);
            }
            // Beside where it belongs, and then there at once.
            let beside = file.with_extension(random_hex()?);
            fs::copy(&temporary.0, &beside).map_err(failed)?;
            fs::set_permissions(&beside, fs::Permissions::from_mode(0o600)).map_err(failed)?;
            fs::File::open(&beside).and_then(|file| file.sync_all()).map_err(failed)?;
            fs::rename(&beside, &file).map_err(failed)?;
        }
    }
    drop(lock);
    Ok(restored)
}

/// Writes the key a backup holds; `false` where this machine has it already. Another is never overwritten.
fn write_key(file: &Path, key: &str) -> io::Result<bool> {
    if let Ok(held) = fs::read_to_string(file) {
        if held.trim() == key.trim() {
            return Ok(false);
        }
        let aside = file.with_extension(format!("replaced-{}", instants::now()));
        fs::rename(file, aside)?;
    }
    if let Some(directory) = file.parent() {
        private_directory(directory)?;
    }
    let mut made = OpenOptions::new().write(true).create_new(true).mode(0o600).open(file)?;
    made.write_all(key.as_bytes())?;
    made.sync_all()?;
    Ok(true)
}

/// How far what was given out since the backup may have got ahead of it.
pub const AHEAD: i64 = 1_000_000;

/// Makes a copy of a backup the store of now: what it was about to do is not done, and what it gave out is
/// never given out again. Answers the key it holds, and the versions whose content is gone.
async fn prepare(config: &Config, store: &Store, input: &Path) -> Result<(Option<String>, u64), StartRefusal> {
    let name = input.display();
    let version = schema_version(store).await?;
    let version = version.ok_or_else(|| StartRefusal::other(format!("{name} is no backup: it holds no store")))?;
    if version > SCHEMA_VERSION {
        return Err(StartRefusal::new(
            "schema_newer",
            format!("{name} is of schema {version}, and this control plane reads up to {SCHEMA_VERSION}."),
        ));
    }
    installation_of(store)
        .await?
        .ok_or_else(|| StartRefusal::other(format!("{name} is no backup: it names no installation")))?;
    let held: Result<Option<String>, Failure> = in_write!(store, tx => {
        let table = "SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'backup_secrets'";
        if !tx.exists(table, values![]).await? {
            return Ok(None);
        }
        let row = tx.get("SELECT content FROM backup_secrets WHERE name = ?", values![ENCRYPTION_KEY]).await?;
        tx.run("DROP TABLE backup_secrets", values![]).await?;
        row.map(|mut row| row.take("content")).transpose()
    });
    let held = held?;
    migrate(store).await?;
    let epoch = random_hex()?;
    let settled: Result<(), Failure> = in_write!(store, tx => {
        host_state::write(&tx, "desired_epoch", &epoch).await?;
        // A value set or unset from now on, until its agent's report settles what runs, is kept.
        tx.run("DELETE FROM restore_value_writes", values![]).await?;
        tx.run("UPDATE environments SET awaiting_adoption = 1", values![]).await?;
        // Every agent proves what it holds again.
        tx.run("UPDATE targets SET resend_wanted = 1, resend_run = NULL, resend_sequence = NULL", values![]).await?;
        tx.run("UPDATE installation SET moving_at = NULL, moved_at = NULL", values![]).await?;
        tx.run("UPDATE leases SET holder = NULL, expires_at = 0, fencing_token = fencing_token + ?", values![AHEAD]).await?;
        tx.run("UPDATE preparation_tokens SET fencing_token = fencing_token + ?", values![AHEAD]).await?;
        for table in ["log_pieces", "log_tails", "preparations"] {
            tx.run(&format!("DELETE FROM {table}"), values![]).await?;
        }
        // A new epoch has every agent list what is wanted from the start: no marker of a removal is needed.
        tx.run("DELETE FROM desired_items WHERE kind IN ('log_tail', 'preparation', 'check') OR listed = 0", values![]).await?;
        // An item whose id recurs (a forward) is given a generation above its target's revision, which the agents
        // may have seen past since the backup was made.
        tx.run("UPDATE targets SET desired_revision = desired_revision + ?", values![AHEAD]).await?;
        tx.run("UPDATE targets SET desired_horizon = desired_revision", values![]).await?;
        // Above every revision an agent may have read since the backup was made.
        crate::model::copies::restored(&tx, AHEAD).await?;
        // What had not been sent may be long done, or done otherwise. What had is told by whoever it was sent to.
        let waiting = "SELECT id FROM deployments WHERE finished_at IS NULL AND status IN ('queued', 'resolving', 'preparing')";
        for mut row in tx.all(waiting, values![]).await? {
            let id: String = row.take("id")?;
            let message = "The control plane was restored from a backup.";
            finish(&tx, &id, DeploymentStatus::Canceled, message, None).await?;
        }
        tx.run("UPDATE deployments SET status_at = ? WHERE finished_at IS NULL", values![tx.now]).await?;
        // Nobody was heard from since the backup was made.
        tx.run("UPDATE agents SET last_seen_at = NULL, enrolled_at = CASE WHEN enrolled_at > ? THEN ? ELSE enrolled_at END", values![tx.now, tx.now]).await?;
        Ok(())
    });
    settled?;
    Ok((held, without_content(config, store).await?))
}

/// Forgets content whose bytes are not in the blob store: it is uploaded, prepared or fetched again.
async fn without_content(config: &Config, store: &Store) -> Result<u64, StartRefusal> {
    let blobs = open_blobs(config, &config.blobs)?;
    let mut gone = 0;
    for table in ["archives", "closures", "mirror_entries"] {
        let sql = format!("SELECT blob_key FROM {table} WHERE blob_key <> '' ORDER BY blob_key");
        let keys = in_read!(store, tx => tx.all(&sql, values![]).await)?;
        for mut row in keys {
            let key: String = row.take("blob_key")?;
            let first = Some(ByteRange { start: 0, end: 0 });
            // One that cannot be asked for may well be there.
            let there = blobs.get(&key, first).await.map_or(true, |found| found.is_some());
            if !there {
                gone += 1;
                let sql = format!("DELETE FROM {table} WHERE blob_key = ?");
                in_write!(store, tx => tx.run(&sql, values![&key]).await)?;
            }
        }
    }
    Ok(gone)
}
