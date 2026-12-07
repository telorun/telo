//! Opening, refusing, moving and sealing a store.

mod support;

use serde_json::json;
use support::{postgres, state_dir, text, workspace, Client, Options, Running};
use telo_control_plane::error::Failure;
use telo_control_plane::store::leases::{claim, guard, release, renew};
use telo_control_plane::store::open::sqlite_file;
use telo_control_plane::store::{SqliteStore, Store};
use telo_control_plane::{in_read, in_write, values};
use telorun_http_transport::http::Method;

const ONE: &str = "q83vEjRWeJCrze8SNFZ4kKvN7xI0VniQq83vEjRWeJA";
const TWO: &str = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8";
const KEY: &str = "TELO_CONTROL_PLANE_ENCRYPTION_KEY";

async fn refused(options: Options) -> &'static str {
    match Running::start(options).await {
        Ok(_) => "none",
        Err(refusal) => refusal.code.unwrap_or("no code"),
    }
}

/// Stops one, and waits until its state directory is free.
async fn stopped(running: Running) {
    let state = running.state.clone();
    drop(running);
    for _ in 0..200 {
        if telo_control_plane::store::StateLock::acquire(&state).is_ok() {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    panic!("the state directory is still held");
}

#[tokio::test]
async fn one_control_plane_runs_on_a_state_directory() {
    let running = Running::sqlite().await;
    let state = Some(running.state.clone());
    assert_eq!(refused(Options { state, ..Options::default() }).await, "state_in_use");
}

#[tokio::test]
async fn a_sqlite_store_keeps_its_temporary_files_in_memory_since_its_image_has_no_directory_for_them() {
    let running = Running::sqlite().await;
    for writing in [false, true] {
        let kept: Result<i64, Failure> = if writing {
            in_write!(&running.host.store, tx => {
                let mut row = tx.get("PRAGMA temp_store", values![]).await?.expect("a row");
                row.take("temp_store")
            })
        } else {
            in_read!(&running.host.store, tx => {
                let mut row = tx.get("PRAGMA temp_store", values![]).await?.expect("a row");
                row.take("temp_store")
            })
        };
        // 2 is MEMORY: a statement journal past its spill size is never written to a file.
        assert_eq!(kept.unwrap(), 2, "writing: {writing}");
    }
}

#[tokio::test]
async fn a_store_of_a_newer_schema_is_refused() {
    let directory = state_dir();
    let state = directory.path().to_owned();
    let options = || Options { state: Some(state.clone()), ..Options::default() };
    let running = Running::start(options()).await.unwrap_or_else(|refusal| panic!("{refusal}"));
    let changed: Result<u64, Failure> = in_write!(&running.host.store, tx => {
        tx.run("INSERT INTO schema_migrations (version, applied_at) VALUES (1000, 0)", values![]).await
    });
    changed.unwrap();
    stopped(running).await;
    assert_eq!(refused(options()).await, "schema_newer");
}

#[tokio::test]
async fn an_encryption_key_is_rotated_and_never_lost_in_silence() {
    let directory = state_dir();
    let state = directory.path().to_owned();
    let options = |keys: &str| Options {
        state: Some(state.clone()),
        variables: vec![(KEY, keys.to_owned())],
        ..Options::default()
    };
    let value = |client: Client, environment: String| async move {
        client.get(&format!("environments/{environment}/variables")).await.ok()["items"][0]["value"].clone()
    };
    let running = Running::start(options(ONE)).await.unwrap_or_else(|refusal| panic!("{refusal}"));
    let admin = running.admin().await;
    let of = workspace(&running, &admin).await;
    let body = json!({ "set": { "A": { "value": "sealed" } } });
    admin.json(Method::PATCH, &format!("environments/{}/variables", of.environment), &[], body).await.ok();
    stopped(running).await;

    assert_eq!(refused(options(TWO)).await, "encryption_key_mismatch");
    let running = Running::start(options(&format!("{TWO} {ONE}"))).await.unwrap_or_else(|refusal| panic!("{refusal}"));
    stopped(running).await;
    // Everything is under the new one now.
    let running = Running::start(options(TWO)).await.unwrap_or_else(|refusal| panic!("{refusal}"));
    assert_eq!(value(running.admin().await, of.environment.clone()).await, "sealed");
    stopped(running).await;
    assert_eq!(refused(options(ONE)).await, "encryption_key_mismatch");
    let without = Options { state: Some(state.clone()), ..Options::default() };
    assert_eq!(refused(without).await, "encryption_key_required");
}

#[tokio::test]
async fn no_value_is_in_the_store_in_the_clear() {
    let running = Running::sqlite().await;
    let admin = running.admin().await;
    let of = workspace(&running, &admin).await;
    let path = format!("environments/{}", of.environment);
    let body = json!({ "set": { "A": { "value": "needle-in-the-store" } } });
    admin.json(Method::PATCH, &format!("{path}/variables"), &[], body).await.ok();
    admin
        .json(Method::PUT, &format!("{path}/needs/db"), &[], json!({ "values": { "url": "needle-in-the-store" } }))
        .await
        .ok();
    let copy = running.state.join("copy.sqlite");
    running.host.store.backup_to(&copy).await.unwrap().unwrap();
    let bytes = std::fs::read(&copy).unwrap();
    assert!(!bytes.windows(6).any(|window| window == b"needle"));
    // The copy is a whole store of its own.
    let store = Store::sqlite(SqliteStore::open(&copy).unwrap(), None);
    let found: Result<bool, Failure> = in_read!(&store, tx => {
        tx.exists("SELECT 1 AS found FROM variables", values![]).await
    });
    assert!(found.unwrap());
}

#[tokio::test]
async fn an_empty_postgres_is_filled_from_the_sqlite_store_once() {
    let (Some(database), Some(another)) = (postgres().await, postgres().await) else { return };
    let directory = state_dir();
    let state = directory.path().to_owned();
    let options = |database: Option<&String>, key: &str| Options {
        state: Some(state.clone()),
        database: database.cloned(),
        variables: vec![(KEY, key.to_owned())],
        ..Options::default()
    };
    let running = Running::start(options(None, ONE)).await.unwrap_or_else(|refusal| panic!("{refusal}"));
    let admin = running.admin().await;
    let of = workspace(&running, &admin).await;
    let variables = format!("environments/{}/variables", of.environment);
    admin.json(Method::PATCH, &variables, &[], json!({ "set": { "A": { "value": "kept" } } })).await.ok();
    let before = admin.get("audit").await.ok();
    stopped(running).await;

    // Refused before anything is written there.
    assert_eq!(refused(options(Some(&database), TWO)).await, "encryption_key_mismatch");
    let without = Options { state: Some(state.clone()), database: Some(database.clone()), ..Options::default() };
    assert_eq!(refused(without).await, "encryption_key_required");
    let moved = Running::start(options(Some(&database), ONE)).await.unwrap_or_else(|refusal| panic!("{refusal}"));
    let admin = moved.admin().await;
    assert_eq!(admin.get(&variables).await.ok()["items"][0]["value"], "kept");
    let last = before["items"].as_array().unwrap().last().unwrap().clone();
    assert!(admin.get("audit").await.ok()["items"].as_array().unwrap().contains(&last));
    assert_eq!(text(&admin.get("lookup?project=acme").await.ok()["project"], "id"), of.project);
    drop(moved);
    assert_eq!(refused(options(None, ONE)).await, "store_moved");
    assert_eq!(refused(options(Some(&another), ONE)).await, "store_moved");
    // Started again, it is there already.
    assert_eq!(refused(options(Some(&database), ONE)).await, "none");
    // A machine whose own store is another's.
    let other = state_dir();
    let own =
        Options { state: Some(other.path().to_owned()), variables: vec![(KEY, ONE.to_owned())], ..Options::default() };
    stopped(Running::start(own).await.unwrap_or_else(|refusal| panic!("{refusal}"))).await;
    let into = Options {
        state: Some(other.path().to_owned()),
        database: Some(database.clone()),
        variables: vec![(KEY, ONE.to_owned())],
        ..Options::default()
    };
    assert_eq!(refused(into).await, "store_moved");
}

#[tokio::test]
async fn a_lease_is_one_holder_s_and_its_token_grows() {
    let mut stores = Vec::new();
    let directory = state_dir();
    stores.push(Running::start(Options { state: Some(directory.path().to_owned()), ..Options::default() }).await);
    if let Some(database) = postgres().await {
        let options =
            Options { database: Some(database), variables: vec![(KEY, ONE.to_owned())], ..Options::default() };
        stores.push(Running::start(options).await);
    }
    for running in stores {
        let running = running.unwrap_or_else(|refusal| panic!("{refusal}"));
        let store = &running.host.store;
        let first = claim(store, "work", "a", 1000).await.unwrap().unwrap();
        assert!(claim(store, "work", "b", 1000).await.unwrap().is_none());
        running.forward(1000);
        let second = claim(store, "work", "b", 1000).await.unwrap().unwrap();
        assert!(second.fencing_token > first.fencing_token);
        assert!(matches!(renew(store, &first, 1000).await, Err(Failure::LeaseLost(_))));
        let guarded: Result<(), Failure> = in_write!(store, tx => guard(&tx, &first).await);
        assert!(matches!(guarded, Err(Failure::LeaseLost(_))));
        // A late release of one lost lets nobody in.
        release(store, &first).await.unwrap();
        assert!(claim(store, "work", "c", 1000).await.unwrap().is_none());
        release(store, &second).await.unwrap();
        let third = claim(store, "work", "c", 1000).await.unwrap().unwrap();
        assert!(third.fencing_token > second.fencing_token);
    }
}

#[tokio::test]
async fn a_hint_reaches_every_replica_after_the_commit() {
    let database = postgres().await;
    let replica = || async {
        let options =
            Options { database: database.clone(), variables: vec![(KEY, ONE.to_owned())], ..Options::default() };
        Running::start(options).await.unwrap_or_else(|refusal| panic!("{refusal}"))
    };
    let one = replica().await;
    // Beside PostgreSQL another replica hears it; on SQLite there is no other.
    let two = match database.is_some() {
        true => Some(replica().await),
        false => None,
    };
    let heard = two.as_ref().unwrap_or(&one);
    let long = std::time::Duration::from_secs(20);
    // The listening connection is made beside the start: its first word wakes everybody.
    if database.is_some() {
        heard.host.store.wake().listen().wait("any", std::time::Duration::from_millis(1500)).await;
    }
    let mut waiter = heard.host.store.wake().listen();
    let written: Result<(), Failure> = in_write!(&one.host.store, tx => {
        tx.wake("topic");
        Ok(())
    });
    written.unwrap();
    let started = std::time::Instant::now();
    waiter.wait("topic", long).await;
    assert!(started.elapsed() < long / 2);
    let refused: Result<(), Failure> = in_write!(&one.host.store, tx => {
        tx.wake("topic");
        Err(Failure::internal("rolled back"))
    });
    assert!(refused.is_err());
    let mut waiter = heard.host.store.wake().listen();
    let short = std::time::Duration::from_millis(300);
    let started = std::time::Instant::now();
    waiter.wait("topic", short).await;
    assert!(started.elapsed() >= short);
}

#[tokio::test]
async fn a_transaction_given_up_leaves_nothing() {
    let running = Running::sqlite().await;
    let store = &running.host.store;
    let given_up = async {
        let written: Result<(), Failure> = in_write!(store, tx => {
            tx.run("INSERT INTO labels (label, created_at) VALUES ('half', 0)", values![]).await?;
            std::future::pending::<()>().await;
            Ok(())
        });
        written
    };
    assert!(tokio::time::timeout(std::time::Duration::from_millis(200), given_up).await.is_err());
    let found: Result<bool, Failure> = in_write!(store, tx => {
        tx.exists("SELECT 1 AS found FROM labels WHERE label = 'half'", values![]).await
    });
    assert!(!found.unwrap());
    assert!(sqlite_file(&running.state).exists());
}

#[tokio::test]
async fn a_write_by_another_process_on_the_sqlite_file_wakes_this_ones_waiters() {
    let running = Running::sqlite().await;
    // Another process's store on the same file, as the share relay opens it.
    let other = Store::sqlite(SqliteStore::open(&sqlite_file(&running.state)).unwrap(), None);
    let mut waiter = running.host.store.wake().listen();
    let begun = std::time::Instant::now();
    let written = tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        let done: Result<(), Failure> = in_write!(&other, tx => {
            tx.run("INSERT INTO labels (label, created_at) VALUES ('woken', 0)", values![]).await?;
            tx.wake("target:tgt_elsewhere");
            Ok(())
        });
        done.unwrap();
        other.close().await;
    });
    waiter.wait("target:tgt_elsewhere", std::time::Duration::from_secs(20)).await;
    let waited = begun.elapsed();
    written.await.unwrap();
    assert!(waited < std::time::Duration::from_secs(5), "woken after {waited:?}");
    assert!(waited >= std::time::Duration::from_millis(300), "woken before the write, after {waited:?}");
}
