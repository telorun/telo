//! What the conformance runner cannot see of the model, on both databases where a PostgreSQL is named.

mod support;

use serde_json::{json, Value};
use support::{archive, postgres, released, text, workspace, Options, Running};
use telo_control_plane::bounds::{ARCHIVE_KEPT, DAY, RESTORABLE};
use telo_control_plane::error::Failure;
use telo_control_plane::host::Faults;
use telo_control_plane::maintenance::Maintenance;
use telo_control_plane::model::environments::{environment_by_id, seed_field};
use telo_control_plane::{in_read, in_write, values};
use telorun_http_transport::http::Method;
use telorun_http_transport::Body;

async fn count(running: &Running, sql: &str) -> i64 {
    let found: Result<i64, Failure> = in_read!(&running.host.store, tx => {
        tx.get(&format!("SELECT CAST(count(*) AS bigint) AS counted FROM {sql}"), values![]).await?.unwrap().take("counted")
    });
    found.unwrap()
}

async fn maintained(running: &Running) {
    let maintenance = Maintenance::new(running.host.clone(), running.releases.clone()).unwrap();
    maintenance.round().await.unwrap();
}

#[tokio::test]
async fn a_moved_app_is_told_by_its_path_and_its_name() {
    let running = Running::sqlite().await;
    let admin = running.admin().await;
    let of = workspace(&running, &admin).await;
    let apps = format!("projects/{}/apps", of.project);
    let create = |path: &str, name: &str, missing: Vec<&str>| json!({ "name": "Other", "source": { "type": "workspace", "path": path, "name": name }, "missingPaths": missing });
    for (path, name, missing) in
        [("apps/new", "New", vec!["apps/shop"]), ("apps/new", "Shop", vec![]), ("apps/shop", "New", vec![])]
    {
        let refused = admin.post(&apps, create(path, name, missing)).await;
        assert_eq!(refused.refused(), (409, "app_source_mismatch"));
        assert_eq!(refused.body["apps"][0]["id"], of.app.as_str());
    }
    for path in ["/abs", "a/../b", "a//b", "a\\b", "./a"] {
        let refused = admin.post(&apps, create(path, "New", vec![])).await;
        assert_eq!(refused.refused(), (422, "validation_failed"), "{path}");
    }
}

#[tokio::test]
async fn a_minted_label_is_never_one_that_was_reserved() {
    let running = Running::sqlite().await;
    let mut draws = ["q7m2x9k4p1z8", "q7m2x9k4p1z8", "fresh00000001"].into_iter();
    let minted: Result<String, Failure> = in_write!(&running.host.store, tx => {
        telo_control_plane::model::labels::reserve(&tx, &["q7m2x9k4p1z8".to_owned()]).await?;
        telo_control_plane::model::labels::mint(&tx, || Ok(draws.next().unwrap().to_owned())).await
    });
    assert_eq!(minted.unwrap(), "fresh00000001");
}

#[tokio::test]
async fn what_is_deleted_can_be_restored_for_30_days_and_is_then_destroyed() {
    let running = Running::sqlite().await;
    let admin = running.admin().await;
    let of = workspace(&running, &admin).await;
    let path = format!("environments/{}", of.environment);
    let body = json!({ "set": { "A": { "value": "1" } } });
    admin.json(Method::PATCH, &format!("{path}/variables"), &[], body).await.ok();
    let gone = admin.delete(&path).await.ok();
    let label = text(&gone, "label");
    assert_eq!(admin.get(&path).await.refused(), (404, "not_found"));

    running.forward(RESTORABLE - DAY);
    maintained(&running).await;
    let back = admin.post(&format!("{path}/restore"), json!({})).await.ok();
    assert_eq!((text(&back, "label"), &back["suspended"]), (label.clone(), &Value::Bool(true)));
    assert_eq!(admin.get(&format!("{path}/variables")).await.ok()["items"][0]["value"], "1");

    admin.delete(&format!("apps/{}", of.app)).await.ok();
    let keys = count(&running, "data_keys").await;
    running.forward(RESTORABLE + DAY);
    maintained(&running).await;
    assert_eq!(count(&running, "environments").await + count(&running, "apps").await, 0);
    assert_eq!(count(&running, "data_keys").await, keys - 1);
    assert_eq!(count(&running, &format!("labels WHERE label = '{label}'")).await, 1);
    let restored = admin.post(&format!("apps/{}/restore", of.app), json!({})).await;
    assert_eq!(restored.refused(), (404, "not_found"));
}

#[tokio::test]
async fn a_stage_goes_with_the_environments_never_deployed_and_stays_for_one_that_was() {
    let running = Running::sqlite().await;
    let admin = running.admin().await;
    let of = workspace(&running, &admin).await;
    for name in ["Cart", "Mail"] {
        let source = json!({ "type": "workspace", "path": format!("apps/{name}"), "name": name });
        admin.post(&format!("projects/{}/apps", of.project), json!({ "name": name, "source": source })).await.ok();
    }
    let stages = format!("projects/{}/stages", of.project);
    let environment_in = |stage: String| {
        let admin = admin.clone();
        async move {
            text(&admin.get(&format!("lookup?project=acme&app=shop&stage={stage}")).await.ok()["environment"], "id")
        }
    };
    let qa = text(&admin.post(&stages, json!({ "name": "QA", "slug": "qa" })).await.ok(), "id");
    let saved = json!({ "set": { "A": { "value": "1" } } });
    admin
        .json(Method::PATCH, &format!("environments/{}/variables", environment_in(qa.clone()).await), &[], saved)
        .await
        .ok();
    admin.delete(&format!("stages/{qa}")).await.ok();
    assert_eq!(count(&running, &format!("environments WHERE stage_id = '{qa}'")).await, 0);

    let qa = text(&admin.post(&stages, json!({ "name": "QA", "slug": "qa" })).await.ok(), "id");
    let deployed = environment_in(qa.clone()).await;
    released(&running.host.store, "0.150.0").await;
    let shop = archive("Shop", b"shop");
    admin.put_archive(&of.project, &shop.digest, shop.bytes).await.ok();
    let body = json!({ "version": { "type": "archive", "digest": shop.digest }, "runtime": { "telo": "0.150.0" } });
    let key = telo_control_plane::random::random_hex().unwrap();
    admin
        .json(Method::POST, &format!("environments/{deployed}/deployments"), &[("idempotency-key", &key)], body)
        .await
        .ok();
    let refused = admin.delete(&format!("stages/{qa}")).await;
    assert_eq!((refused.refused(), &refused.body["environmentIds"]), ((409, "environment_exists"), &json!([deployed])));
}

#[tokio::test]
async fn an_environment_has_a_seed_of_its_own_which_a_restored_one_keeps() {
    let running = Running::sqlite().await;
    let admin = running.admin().await;
    let of = workspace(&running, &admin).await;
    let seed = || async {
        let found: Result<String, Failure> = in_read!(&running.host.store, tx => {
            let row = environment_by_id(&tx, &of.environment).await?;
            running.host.keys.open(&tx, &row.data_key_id).await?.unseal(&row.sealed_seed, &seed_field(&row.id))
        });
        found.unwrap()
    };
    let before = seed().await;
    assert_eq!(before.len(), 43);
    let path = format!("environments/{}", of.environment);
    admin.delete(&path).await.ok();
    admin.post(&format!("{path}/restore"), json!({})).await.ok();
    assert_eq!(seed().await, before);
}

#[tokio::test]
async fn variables_follow_the_contract_of_what_was_prepared() {
    let running = Running::sqlite().await;
    let admin = running.admin().await;
    let of = workspace(&running, &admin).await;
    let shop = archive("Shop", b"kind: Telo.Application\n");
    admin.put_archive(&of.project, &shop.digest, shop.bytes).await.ok();
    let path = format!("environments/{}", of.environment);
    let body = json!({ "version": { "type": "archive", "digest": shop.digest }, "runtime": { "telo": "0.150.0" } });
    let deployments = format!("{path}/deployments");
    let made = admin.json(Method::POST, &deployments, &[("idempotency-key", "k")], body).await.ok();
    // What preparing a version records.
    let inputs =
        json!({ "secrets": [{ "name": "key", "env": "API_KEY" }], "ports": [{ "name": "http", "env": "PORT", "protocol": "http", "transport": "tcp", "exposure": "network" }] });
    let report = json!({ "needs": [
        { "path": "site", "type": { "module": "Telo", "name": "PublicUrl" }, "fields": { "url": { "env": "TELO_NEED_SITE__URL" } } },
        { "path": "db", "type": { "module": "Sql", "name": "Access" }, "fields": { "url": { "env": "DB_URL" } } },
    ] });
    let id = text(&made, "id");
    let prepared: Result<u64, Failure> = in_write!(&running.host.store, tx => {
        let values = values![inputs.to_string(), report.to_string(), &id];
        tx.run("UPDATE deployments SET inputs_json = ?, needs_json = ? WHERE id = ?", values).await
    });
    prepared.unwrap();
    let write = |set: Value| {
        let path = format!("{path}/variables");
        let admin = admin.clone();
        async move { admin.json(Method::PATCH, &path, &[], json!({ "set": set })).await }
    };
    for name in ["PORT", "DB_URL", "TELO_X"] {
        assert_eq!(write(json!({ name: { "value": "x" } })).await.refused(), (422, "variable_reserved"), "{name}");
    }
    write(json!({ "API_KEY": { "value": "k" }, "PLAIN": { "value": "p" } })).await.ok();
    let listed = admin.get(&format!("{path}/variables")).await.ok();
    let secret = |name: &str| {
        listed["items"].as_array().unwrap().iter().find(|one| one["name"] == name).unwrap()["secret"].clone()
    };
    assert_eq!((secret("API_KEY"), secret("PLAIN")), (true.into(), false.into()));
    let refused =
        admin.json(Method::PUT, &format!("{path}/needs/site"), &[], json!({ "values": { "url": "x" } })).await;
    assert_eq!(
        (refused.refused(), &refused.body["errors"][0]["pointer"]),
        ((422, "validation_failed"), &json!("/path/need"))
    );
    let large = write(json!({ "BIG": { "value": "é".repeat(20 * 1024) } })).await;
    assert_eq!(large.refused(), (422, "validation_failed"));
}

#[tokio::test]
async fn a_deployment_records_its_values_and_replaces_a_queued_one() {
    for database in [None, postgres().await] {
        // Nothing is worked on, so that what is asked for waits.
        let faults = Faults::stopping_where(|at| at.starts_with("engine."));
        let options = Options { faults, ..Options::on(database) };
        let running = Running::start(options).await.unwrap_or_else(|refusal| panic!("{refusal}"));
        let admin = running.admin().await;
        let of = workspace(&running, &admin).await;
        let path = format!("environments/{}", of.environment);
        let body = json!({ "set": { "S": { "value": "v", "secret": true } } });
        admin.json(Method::PATCH, &format!("{path}/variables"), &[], body).await.ok();
        let shop = archive("Shop", b"one");
        let other = archive("Another", b"two");
        for archive in [&shop, &other] {
            admin.put_archive(&of.project, &archive.digest, archive.bytes.clone()).await.ok();
        }
        let deploy = |digest: &str, key: &'static str| {
            let body = json!({ "version": { "type": "archive", "digest": digest }, "runtime": { "telo": "0.150.0" } });
            let (admin, path) = (admin.clone(), format!("{path}/deployments"));
            async move { admin.json(Method::POST, &path, &[("idempotency-key", key)], body).await }
        };
        assert_eq!(deploy(&other.digest, "other").await.refused(), (409, "app_source_mismatch"));
        let first = text(&deploy(&shop.digest, "one").await.ok(), "id");
        assert_eq!(text(&deploy(&shop.digest, "one").await.ok(), "id"), first);
        let second = text(&deploy(&shop.digest, "two").await.ok(), "id");
        let was = admin.get(&format!("deployments/{first}")).await.ok();
        assert_eq!((text(&was, "status"), was["finishedAt"].is_string()), ("superseded".into(), true));
        let recorded = format!("deployment_variables WHERE deployment_id = '{second}' AND sealed_value IS NOT NULL");
        assert_eq!(count(&running, &recorded).await, 1);
        let body = json!({ "eraseRecorded": ["S"] });
        admin.json(Method::PATCH, &format!("{path}/variables"), &[], body).await.ok();
        assert_eq!(count(&running, &recorded).await, 0);
        // Ten at once: each key makes one deployment, and one of them is left waiting.
        let mut tasks = tokio::task::JoinSet::new();
        for key in ["a", "b", "c", "d", "e", "a", "b", "c", "d", "e"] {
            tasks.spawn(deploy(&shop.digest, key));
        }
        let mut ids = std::collections::BTreeSet::new();
        while let Some(answer) = tasks.join_next().await {
            ids.insert(text(&answer.unwrap().ok(), "id"));
        }
        assert_eq!(ids.len(), 5);
        assert_eq!(count(&running, "deployments WHERE finished_at IS NULL").await, 1);
    }
}

#[tokio::test]
async fn an_archive_is_kept_a_day_and_while_a_deployment_names_it() {
    let faults = Faults::stopping_where(|at| at.starts_with("engine."));
    let running =
        Running::start(Options { faults, ..Options::default() }).await.unwrap_or_else(|refusal| panic!("{refusal}"));
    let admin = running.admin().await;
    let of = workspace(&running, &admin).await;
    let (named, other) = (archive("Shop", b"named"), archive("Shop", b"other"));
    for archive in [&named, &other] {
        assert_eq!(admin.put_archive(&of.project, &archive.digest, archive.bytes.clone()).await.status, 201);
    }
    let body = json!({ "version": { "type": "archive", "digest": named.digest }, "runtime": { "telo": "0.150.0" } });
    let path = format!("environments/{}/deployments", of.environment);
    admin.json(Method::POST, &path, &[("idempotency-key", "k")], body).await.ok();
    let status = |digest: String| {
        let (admin, path) = (admin.clone(), format!("projects/{}/archives/{digest}", of.project));
        async move { admin.get(&path).await.status }
    };
    running.forward(ARCHIVE_KEPT - 1000);
    maintained(&running).await;
    assert_eq!((status(named.digest.clone()).await, status(other.digest.clone()).await), (200, 200));
    running.forward(2000);
    maintained(&running).await;
    assert_eq!((status(named.digest.clone()).await, status(other.digest.clone()).await), (200, 404));
    let files = std::fs::read_dir(running.state.join("blobs/archives").join(&of.project)).unwrap().count();
    assert_eq!((files, count(&running, "blob_garbage").await), (1, 0));
}

#[tokio::test]
async fn nothing_is_kept_of_an_upload_that_is_refused_or_cut_off() {
    let running = Running::sqlite().await;
    let admin = running.admin().await;
    let of = workspace(&running, &admin).await;
    let one = archive("Shop", &[7; 200_000]);
    let refused = admin.put_archive(&of.project, &archive("Shop", b"x").digest, one.bytes.clone()).await;
    assert_eq!(refused.refused(), (422, "archive_digest_mismatch"));
    assert_eq!(refused.body["actualDigest"], one.digest.as_str());
    let (mut sender, body) = Body::channel(Some(one.bytes.len() as u64));
    let path = format!("projects/{}/archives/{}", of.project, one.digest);
    let request = admin.request(Method::PUT, &path).body(body).unwrap();
    let half = one.bytes[..one.bytes.len() / 2].to_vec();
    let http = telorun_http_transport::HttpClient::tcp(None, telorun_http_transport::EgressPolicy::open());
    let sending = tokio::spawn(async move { http.send(request, Default::default()).await.is_err() });
    assert!(sender.send(half).await);
    drop(sender);
    assert!(sending.await.unwrap());
    let partial = running.state.join("blobs/.partial");
    for _ in 0..100 {
        if std::fs::read_dir(&partial).unwrap().count() == 0 {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    assert_eq!(std::fs::read_dir(&partial).unwrap().count(), 0);
    assert!(!running.state.join("blobs/archives").exists());
    assert_eq!(admin.get(&path).await.status, 404);
}

#[tokio::test]
async fn an_app_of_more_than_one_instance_takes_no_single_writer_volume() {
    let running = Running::sqlite().await;
    let admin = running.admin().await;
    let of = workspace(&running, &admin).await;
    let made: Result<u64, Failure> = in_write!(&running.host.store, tx => {
        tx.run(
            "INSERT INTO volumes (id, project_id, app_id, environment_id, target_id, need, access, size_mib, state, \
             generation, used, created_at, updated_at) SELECT 'vol_1', project_id, app_id, id, target_id, 'data', \
             'single-writer', 1024, 'ready', 1, 1, 0, 0 FROM environments",
            values![],
        )
        .await
    });
    made.unwrap();
    let refused = admin.post(&format!("environments/{}/scale", of.environment), json!({ "replicas": 2 })).await;
    assert_eq!(refused.refused(), (409, "storage_single_writer"));
}

#[tokio::test]
async fn a_target_made_before_edge_labels_is_given_one_at_start_and_keeps_it() {
    use telo_control_plane::model::edge_hosts::ensure_every;
    let running = Running::sqlite().await;
    let admin = running.admin().await;
    let made = admin.post("targets", json!({ "name": "eu-1", "baseDomains": ["eu.example.com"] })).await.ok();
    let id = text(&made, "id");
    let store = &running.host.store;
    let sql = format!("SELECT label FROM edge_labels WHERE target_id = '{id}'");
    let label = || async {
        let found: Result<Vec<String>, Failure> = in_read!(store, tx => {
            let mut labels = Vec::new();
            for mut row in tx.all(&sql, values![]).await? {
                labels.push(row.take::<String>("label")?);
            }
            Ok(labels)
        });
        found.unwrap()
    };
    let given = label().await;
    assert_eq!(given.len(), 1);
    // As a store of a build before them holds it.
    in_write!(store, tx => tx.run("DELETE FROM edge_labels", values![]).await.map(drop)).unwrap();
    ensure_every(store).await.unwrap();
    let again = label().await;
    assert_eq!(again.len(), 1);
    assert_ne!(again, given, "a label once given is never given again");
    ensure_every(store).await.unwrap();
    assert_eq!(label().await, again);
}
