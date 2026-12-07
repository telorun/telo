//! The agents' side of the wire, and what becomes of a store that is behind what they run.

mod support;

use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use support::{enrolled_agent, eventually, postgres, storage, text, Client, Options, Running, Stepped};
use telo_control_plane::backups::{restore, write_backup};
use telo_control_plane::bounds::MINUTE;
use telo_control_plane::config::Config;
use telo_agent_protocol::bounds::DESIRED_ITEMS;
use telo_agent_protocol::fake_agent::{FakeAgent, FakeAgentOptions, Scripted};
use telo_agent_protocol::{agent_url, AgentRequestId, Relation, SealingKeyPair};
use telorun_http_transport::http::Method;
use telorun_http_transport::{Body, Deadlines, EgressPolicy, HttpClient, Request};

async fn started(options: Options) -> Running {
    Running::start(options).await.unwrap_or_else(|refusal| panic!("{refusal}"))
}

fn http() -> HttpClient {
    HttpClient::tcp(None, EgressPolicy::open())
}

async fn sent(request: Request<Body>) -> (u16, Value, Vec<u8>) {
    let answer = http().send(request, Deadlines::default()).await.unwrap();
    let status = answer.status().as_u16();
    let bytes = answer.into_body().read_to_end(1 << 26).await.unwrap().to_vec();
    (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null), bytes)
}

fn enrollment(address: &str, token: &str, body: &Value) -> Request<Body> {
    Request::post(format!("{address}/agent/v1/enroll"))
        .header("authorization", format!("Bearer {token}"))
        .header("content-type", "application/json")
        .body(body.to_string().into())
        .unwrap()
}

fn enrolling(key: &SealingKeyPair) -> Value {
    json!({
        "agent": { "version": "0.1.0", "generation": 1, "features": [] },
        "sealingKey": key.sealing_key(),
        "facts": FakeAgentOptions::default().facts,
        "previousAgentId": null,
    })
}

async fn token(admin: &Client, target: &str) -> String {
    text(&admin.post(&format!("targets/{target}/enrollments"), json!({})).await.ok(), "token")
}

#[tokio::test]
async fn an_enrollment_token_makes_one_machine_the_target_s_agent() {
    let running = started(Options::default()).await;
    let admin = running.admin().await;
    let target = text(&admin.post("targets", json!({ "name": "eu-1" })).await.ok(), "id");
    let first = token(&admin, &target).await;
    let key = SealingKeyPair::generate().unwrap();
    let enroll = |token: String, body: Value| {
        let request = enrollment(&running.address, &token, &body);
        async move { sent(request).await }
    };
    for (pointer, change) in [
        ("/agent/generation", json!(2)),
        ("/sealingKey", json!({ "kty": "OKP", "crv": "X25519", "x": "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" })),
        ("/facts/driver/settingsSchema", json!({ "oneOf": [] })),
    ] {
        let mut body = enrolling(&key);
        *body.pointer_mut(pointer).unwrap() = change;
        let (status, problem, _) = enroll(first.clone(), body).await;
        assert_eq!(
            (status, problem["errors"][0]["pointer"].as_str().unwrap().starts_with(pointer)),
            (422, true),
            "{problem}"
        );
    }
    let mut unknown = enrolling(&key);
    unknown["nobody"] = json!(1);
    let (status, problem, _) = enroll(first.clone(), unknown).await;
    assert_eq!((status, &problem["errors"][0]["pointer"]), (400, &json!("/nobody")));

    let (status, one, _) = enroll(first.clone(), enrolling(&key)).await;
    assert_eq!((status, &one["target"]["name"], &one["controlPlane"]), (201, &json!("eu-1"), &json!(running.address)));
    // The answer was lost: the same machine asks again, before it used what it never got.
    let (status, again, _) = enroll(first.clone(), enrolling(&key)).await;
    assert_eq!((status, &again["agentId"]), (201, &one["agentId"]));
    assert_ne!(again["secret"], one["secret"]);
    let other = SealingKeyPair::generate().unwrap();
    assert_eq!(enroll(first.clone(), enrolling(&other)).await.0, 401);
    let desired = |agent: &Value| {
        let credential = telo_agent_protocol::agent_authorization(
            agent["agentId"].as_str().unwrap(),
            agent["secret"].as_str().unwrap(),
        );
        Request::get(format!("{}/agent/v1/desired", running.address))
            .header("authorization", credential)
            .body(Body::empty())
            .unwrap()
    };
    assert_eq!(sent(desired(&one)).await.0, 401);
    assert_eq!(sent(desired(&again)).await.0, 200);
    // Used now, the token is worth nothing.
    assert_eq!(enroll(first, enrolling(&key)).await.0, 401);

    // A target's driver is its first agent's.
    let mut systemd = enrolling(&other);
    systemd["facts"]["driver"]["name"] = json!("systemd");
    let second = token(&admin, &target).await;
    let (status, problem, _) = enroll(second.clone(), systemd).await;
    assert_eq!((status, &problem["errors"][0]["pointer"]), (422, &json!("/facts/driver/name")));
    // Another takes its place, and an old token is none.
    assert_eq!(enroll(second, enrolling(&other)).await.0, 201);
    assert_eq!(sent(desired(&again)).await.0, 401);
    let third = token(&admin, &target).await;
    running.forward(16 * MINUTE);
    assert_eq!(enroll(third, enrolling(&other)).await.0, 401);
    // A generation that is not served says so at its path, and names the release that serves the one it asked
    // for: where an agent that speaks no generation here moves to.
    let request = Request::get(format!("{}/agent/v2/desired", running.address)).body(Body::empty()).unwrap();
    let (status, problem, _) = sent(request).await;
    let release = format!("oci://ghcr.io/telorun/releases/control-plane:{}", telo_control_plane::VERSION);
    assert_eq!(
        (status, &problem["code"], &problem["release"]),
        (404, &json!("feature_unsupported"), &json!({ "version": telo_control_plane::VERSION, "reference": release }))
    );
    // What sits outside every generation is no generation's: the old paths of a script and of the image are not
    // served below the one that is, and a route of the frozen set refuses what it does not answer.
    for path in ["/agent/v1/docker.sh", "/agent/v1/images/agent"] {
        let request = Request::get(format!("{}{path}", running.address)).body(Body::empty()).unwrap();
        assert_eq!(sent(request).await.0, 404, "{path}");
    }
    let request = Request::post(format!("{}/agent/docker.sh", running.address)).body(Body::empty()).unwrap();
    let (status, problem, _) = sent(request).await;
    assert_eq!((status, &problem["code"]), (404, &json!("not_found")));
}

#[tokio::test]
async fn a_poll_is_held_until_something_changes_and_another_takes_its_place() {
    for database in [None, postgres().await] {
        let running = started(Options::on(database)).await;
        let admin = running.admin().await;
        let mut agent = enrolled_agent(&admin, "eu-1", FakeAgentOptions::default()).await;
        assert!(agent.poll().await.unwrap());
        let target = agent.target_id().to_owned();
        let began = Instant::now();
        let changing = admin.clone();
        let change = tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(300)).await;
            changing.post(&format!("targets/{target}/test"), json!({})).await.ok();
        });
        assert!(agent.poll().await.unwrap());
        assert!(began.elapsed() >= Duration::from_millis(300) && began.elapsed() < Duration::from_secs(10));
        change.await.unwrap();
        assert_eq!(agent.desired().unwrap().checks.len(), 1);
        agent.step().await.unwrap();
        let target = admin.get(&format!("targets/{}", agent.target_id())).await.ok();
        assert_eq!(
            (&target["status"], &target["checks"][0]["code"], &target["agent"]["state"]),
            (&json!("ready"), &json!("fake_agent"), &json!("connected"))
        );
        assert!(target["checkedAt"].as_str().unwrap() > "2026");
        agent.poll().await.unwrap();
        assert!(agent.desired().unwrap().checks.is_empty());
        // Two of one agent: the first ends.
        let url = format!("{}/agent/v1/desired?after={}", running.address, agent.desired().unwrap().cursor);
        let poll = || Request::get(&url).header("authorization", agent.authorization()).body(Body::empty()).unwrap();
        let held = tokio::spawn(sent(poll()));
        tokio::time::sleep(Duration::from_millis(200)).await;
        let second = tokio::spawn(sent(poll()));
        assert_eq!(held.await.unwrap().0, 204);
        // A credential that is ended is told at once.
        tokio::time::sleep(Duration::from_millis(200)).await;
        admin.delete(&format!("targets/{}/agent", agent.target_id())).await;
        assert_eq!(second.await.unwrap().0, 401);
    }
}

#[tokio::test]
async fn a_late_report_takes_no_later_one_s_place() {
    let running = started(Options::default()).await;
    let admin = running.admin().await;
    let mut agent = enrolled_agent(&admin, "eu-1", FakeAgentOptions::default()).await;
    agent.poll().await.unwrap();
    agent.report().await.unwrap();
    let report = |body: Value, authorization: String| {
        Request::post(format!("{}/agent/v1/observed", running.address))
            .header("authorization", authorization)
            .header("content-type", "application/json")
            .body(body.to_string().into())
            .unwrap()
    };
    let late = serde_json::to_value(agent.observed().unwrap()).unwrap();
    let (status, problem, _) = sent(report(late.clone(), agent.authorization())).await;
    assert_eq!((status, &problem["code"], &problem["currentVersion"]), (412, &json!("version_mismatch"), &json!(1)));
    agent.restarted().unwrap();
    agent.report().await.unwrap();
    let mut unknown = late;
    unknown["environments"] = json!([{ "environmentId": 1 }]);
    let (status, problem, _) = sent(report(unknown, agent.authorization())).await;
    assert_eq!((status, &problem["errors"][0]["pointer"]), (400, &json!("/environments/0/environmentId")));
}

#[tokio::test]
async fn a_closure_is_the_first_stored_and_is_read_by_whoever_it_is_for() {
    let running = started(Options::default()).await;
    let mut of = Stepped::start(&running, FakeAgentOptions::default()).await;
    of.agent.script().lock().unwrap().preparations = Scripted::Waits;
    let shop = support::archive("Shop", b"one");
    of.admin.put_archive(&of.of.project, &shop.digest, shop.bytes.clone()).await.ok();
    let body = json!({ "version": { "type": "archive", "digest": shop.digest }, "runtime": { "telo": "0.150.0" } });
    let made = of.operate("deployments", body).await;
    for _ in 0..100 {
        of.catch_up().await;
        if !of.desired().preparations.is_empty() {
            break;
        }
    }
    let item = match &of.desired().preparations[0] {
        telo_agent_protocol::Preparation::Present(item) => item.clone(),
        other => panic!("{other:?}"),
    };
    assert_eq!(of.agent.get_archive(&shop.digest, 0).await.unwrap(), shop.bytes);
    assert_eq!(of.agent.get_archive(&shop.digest, 10).await.unwrap(), shop.bytes[10..]);
    let none = format!("sha256:{}", "0".repeat(64));
    assert_eq!(of.agent.get_archive(&none, 0).await.unwrap_err().code(), Some("not_found"));
    let document = |telo: &str| {
        json!({
            "format": 1, "telo": telo, "kernel": "node", "platform": item.platform, "entry": item.entry,
            "application": { "name": "Shop" }, "inputs": {}, "needs": { "needs": [], "applications": [] }, "warnings": [{ "code": "W", "message": "w" }],
        })
        .to_string()
    };
    let (digest, packed) =
        FakeAgent::pack(&[("closure.json", document("0.150.0").as_bytes()), ("app/x", b"x")]).unwrap();
    let refused = |result: Result<_, telo_agent_protocol::fake_agent::FakeAgentError>| {
        result.unwrap_err().code().unwrap().to_owned()
    };
    let token = item.fencing_token;
    assert_eq!(refused(of.agent.put_closure(&item.key, token + 1, &digest, packed.clone()).await), "version_mismatch");
    assert_eq!(refused(of.agent.put_closure(&none, token, &digest, packed.clone()).await), "version_mismatch");
    assert_eq!(refused(of.agent.put_closure(&item.key, token, &none, packed.clone()).await), "archive_digest_mismatch");
    assert_eq!(
        refused(of.agent.put_closure(&item.key, token, &digest, packed[..packed.len() / 2].to_vec()).await),
        "archive_digest_mismatch"
    );
    let (other, wrong) = FakeAgent::pack(&[("closure.json", document("0.1.0").as_bytes())]).unwrap();
    assert_eq!(refused(of.agent.put_closure(&item.key, token, &other, wrong).await), "validation_failed");
    assert_eq!(support::files(&running.state.join("blobs/closures")), 1);
    let stored = of.agent.put_closure(&item.key, token, &digest, packed.clone()).await.unwrap();
    assert!(stored.stored && stored.digest == digest);
    let (later, another) = FakeAgent::pack(&[("closure.json", document("0.150.0").as_bytes())]).unwrap();
    let discarded = of.agent.put_closure(&item.key, token, &later, another).await.unwrap();
    assert!(!discarded.stored && discarded.digest == digest);
    let over = of.settle(&made).await;
    assert_eq!((text(&over, "status"), &over["spec"]["closure"]), ("healthy".into(), &json!(digest)));
    assert_eq!(of.agent.get_closure(&item.key, 0).await.unwrap(), packed);
    // Another target's agent is not told of it.
    let stranger = enrolled_agent(&of.admin, "eu-2", FakeAgentOptions::default()).await;
    assert_eq!(stranger.get_closure(&item.key, 0).await.unwrap_err().code(), Some("not_found"));
}

#[tokio::test]
async fn a_preparer_that_is_gone_is_fenced_off_by_the_next() {
    let running = started(Options::default()).await;
    let mut of = Stepped::start(&running, FakeAgentOptions::default()).await;
    of.agent.script().lock().unwrap().preparations = Scripted::Waits;
    let shop = support::archive("Shop", b"one");
    of.admin.put_archive(&of.of.project, &shop.digest, shop.bytes).await.ok();
    let body = json!({ "version": { "type": "archive", "digest": shop.digest }, "runtime": { "telo": "0.150.0" } });
    let made = of.operate("deployments", body).await;
    for _ in 0..100 {
        of.catch_up().await;
        if !of.desired().preparations.is_empty() {
            break;
        }
    }
    let first = match &of.desired().preparations[0] {
        telo_agent_protocol::Preparation::Present(item) => item.clone(),
        other => panic!("{other:?}"),
    };
    // Another holds the grant, then the first goes silent. Moving the clock instead would leave nobody connected
    // to prepare until the other enrolled, which fails the deployment.
    let mut second = enrolled_agent(&of.admin, "eu-2", FakeAgentOptions::default()).await;
    let silent = "UPDATE agents SET last_seen_at = last_seen_at - ?, enrolled_at = enrolled_at - ? WHERE id = ?";
    run_sql(&running, silent, telo_control_plane::values![3 * MINUTE, 3 * MINUTE, of.agent.agent_id()]).await;
    eventually("the other is given it", || {
        let target = second.target_id().to_owned();
        let host = running.host.clone();
        async move {
            let found: Result<bool, telo_control_plane::error::Failure> = telo_control_plane::in_read!(&host.store, tx => {
                tx.exists("SELECT 1 AS found FROM preparations WHERE target_id = ?", telo_control_plane::values![&target]).await
            });
            found.unwrap()
        }
    })
    .await;
    second.poll().await.unwrap();
    let given = match &second.desired().unwrap().preparations[0] {
        telo_agent_protocol::Preparation::Present(item) => item.clone(),
        other => panic!("{other:?}"),
    };
    assert!(given.fencing_token > first.fencing_token && given.key == first.key);
    let (digest, packed) = FakeAgent::pack(&[("closure.json", b"{}")]).unwrap();
    let late = of.agent.put_closure(&first.key, first.fencing_token, &digest, packed).await;
    assert_eq!(late.unwrap_err().code(), Some("version_mismatch"));
    of.catch_up().await;
    assert!(matches!(of.desired().preparations[0], telo_agent_protocol::Preparation::Absent(_)));
    second.step().await.unwrap();
    let over = of.settle(&made).await;
    assert_eq!(text(&over, "status"), "healthy");
    support::every_item_reads(&running).await;
}

fn config(state: &Path, address: &str) -> Config {
    Config::from_env(|name| match name {
        "TELO_CONTROL_PLANE_STATE_DIR" => Some(state.display().to_string()),
        "TELO_CONTROL_PLANE_PUBLIC_URL" => Some(address.to_owned()),
        _ => None,
    })
    .map_err(|error| error.0)
    .unwrap()
}

/// The values an agent was sent for an environment's deployment, opened.
fn opened(agent: &FakeAgent, environment: &str) -> std::collections::BTreeMap<String, String> {
    let inputs = agent.opened_inputs(environment).unwrap().unwrap();
    inputs.values.into_iter().map(|(name, input)| (name, input.value.to_string())).collect()
}

/// Whether a file below `directory` holds `text`.
fn held_anywhere(directory: &Path, text: &str) -> bool {
    std::fs::read_dir(directory).unwrap().flatten().any(|entry| {
        let path = entry.path();
        match path.is_dir() {
            true => held_anywhere(&path, text),
            false => std::fs::read(&path).is_ok_and(|bytes| bytes.windows(text.len()).any(|at| at == text.as_bytes())),
        }
    })
}

#[tokio::test]
async fn a_restored_control_plane_adopts_what_runs_with_its_values_and_rolls_nothing_back() {
    const LATER: &str = "later-value-only-the-agent-held";
    let state = support::state_dir();
    let options = |port| Options { state: Some(state.path().to_owned()), port, ..Options::default() };
    let running = started(options(None)).await;
    let port: u16 = running.address.rsplit(':').next().unwrap().parse().unwrap();
    let mut facts = FakeAgentOptions::default();
    facts.facts.storage_offerings = storage();
    let mut of = Stepped::start(&running, facts).await;
    let set = json!({ "OLDER": { "value": "older" }, "KEEP": { "value": "kept-1" }, "GONE": { "value": "gone-1" } });
    of.variables(json!({ "set": set })).await;
    let one = of.deploy("one").await;
    let path = format!("environments/{}", of.of.environment);

    let file = state.path().join("backup.sqlite");
    assert!(write_backup(&config(state.path(), &running.address), &file)
        .await
        .unwrap_or_else(|refusal| panic!("{refusal}")));

    // After the backup: another version with other values and a directory of its own, scaled.
    let need = json!({ "path": "data", "type": { "module": "Telo", "name": "DurableDirectory" }, "parameters": { "access": "shared" }, "fields": {} });
    let database = json!({ "path": "db", "type": { "module": "Acme", "name": "Db" }, "fields": { "url": { "env": "DB_URL", "sensitive": true } } });
    let listens = json!({ "name": "http", "env": "PORT", "default": 8080, "protocol": "http", "transport": "tcp", "exposure": "network" });
    let variables = json!([{ "name": "LATER", "env": "LATER" }, { "name": "KEEP", "env": "KEEP" }, { "name": "GONE", "env": "GONE" }]);
    let declared = json!({ "variables": variables, "secrets": [], "ports": [listens] });
    of.agent.script().lock().unwrap().contract = support::contract(declared, json!({ "needs": [need, database] }));
    of.variables(json!({ "set": { "LATER": { "value": LATER }, "KEEP": { "value": "kept-2" } }, "unset": ["OLDER"] }))
        .await;
    let url = json!({ "values": { "url": "postgres://db.internal/shop" } });
    of.admin.json(Method::PUT, &format!("{path}/needs/db"), &[], url).await.ok();
    // Deployed from a commit, which the item carries for a restored control plane.
    let asked = json!({ "repository": "https://github.com/acme/shop", "commit": "c".repeat(40), "gitIgnoredFiles": 0 });
    let mut provenance = asked.clone();
    provenance["path"] = Value::Null;
    provenance["dirty"] = json!(false);
    let shop = support::archive("Shop", b"two");
    of.admin.put_archive(&of.of.project, &shop.digest, shop.bytes).await.ok();
    let version = json!({ "type": "archive", "digest": shop.digest });
    let body = json!({ "version": version, "runtime": { "telo": "0.150.0" }, "provenance": asked });
    let two = of.settle(&of.operate("deployments", body).await).await;
    assert_eq!(text(&two, "status"), "healthy", "{two}");
    of.admin.post(&format!("{path}/scale"), json!({ "replicas": 2 })).await.ok();
    of.catch_up().await;
    let held = of.present().clone();
    let deployment = held.deployment.clone().unwrap();
    assert_eq!(
        (serde_json::to_value(&deployment.provenance).unwrap(), &deployment.origin),
        (provenance.clone(), &None)
    );

    let admin = of.admin.clone();
    running.killed().await;
    let restored =
        restore(&config(state.path(), "http://localhost:1"), &file).await.unwrap_or_else(|refusal| panic!("{refusal}"));
    assert!(restored.replaced.is_some() && !restored.key_written);
    let running = started(options(Some(port))).await;
    of.host = Arc::downgrade(&running.host);
    assert_eq!(admin.get(&path).await.ok()["currentDeploymentId"], one["id"]);
    // Set or unset after the restore, before the agent said what runs: kept whatever the agent says, the value the
    // backup had included.
    of.variables(json!({ "set": { "SINCE": { "value": "since" }, "KEEP": { "value": "kept-1" } }, "unset": ["GONE"] }))
        .await;

    // The agent was offline. Its first report is of what it read before the restore, which proves nothing of
    // what is wanted now; then it reads what is wanted now, and keeps what its ledger has.
    of.agent.restarted().unwrap();
    of.agent.report().await.unwrap();
    of.catch_up().await;
    let adopted = admin.get(&path).await.ok();
    assert_eq!(
        (&adopted["currentDeploymentId"], &adopted["replicas"], &adopted["suspended"]),
        (&two["id"], &json!(2), &json!(false))
    );
    let shown = admin.get(&format!("deployments/{}", text(&two, "id"))).await.ok();
    assert_eq!((&shown["provenance"], &shown["origin"]), (&provenance, &Value::Null), "{shown}");
    assert_eq!(
        (text(&shown, "status"), &shown["spec"]["variables"], &shown["version"], &shown["spec"]["closure"]),
        (
            "healthy".into(),
            &json!([
                { "name": "GONE", "secret": false, "value": "gone-1" },
                { "name": "KEEP", "secret": false, "value": "kept-2" },
                { "name": "LATER", "secret": false, "value": LATER },
            ]),
            &two["version"],
            &json!(deployment.closure.digest)
        ),
        "{shown}"
    );
    let variables = admin.get(&format!("{path}/variables")).await.ok();
    let names: Vec<&Value> = variables["items"].as_array().unwrap().iter().map(|item| &item["name"]).collect();
    // What the agent held, untouched since the restore, is adopted; what was set or unset since stays as written.
    assert_eq!(names, [&json!("KEEP"), &json!("LATER"), &json!("SINCE")], "{variables}");
    assert_eq!((&variables["items"][0]["value"], &variables["items"][1]["value"]), (&json!("kept-1"), &json!(LATER)));
    // What the environment saves beside what it runs is what was written since.
    assert_eq!(
        (&adopted["configurationChanged"]["variables"], &adopted["configurationChanged"]["needs"]),
        (&json!(["GONE", "KEEP", "SINCE"]), &json!([])),
        "{adopted}"
    );
    // Adopted, it notes no write any more.
    let noted = "SELECT count(*) AS noted FROM restore_value_writes";
    assert_eq!(count(&running, noted).await, 0);
    of.variables(json!({ "set": { "AFTER": { "value": "after" } } })).await;
    assert_eq!(count(&running, noted).await, 0);
    let needs = admin.get(&format!("{path}/needs")).await.ok();
    assert_eq!((&needs["items"][0]["need"], &needs["items"][0]["fields"]), (&json!("db"), &json!(["url"])), "{needs}");
    let volumes = admin.get(&format!("{path}/volumes")).await.ok();
    assert_eq!(
        (&volumes["items"][0]["id"], &volumes["items"][0]["need"]),
        (&json!(deployment.mounts[0].volume_id), &json!("data"))
    );

    // Its item is the deployment that runs, with its values, in place: the agent was asked for its closure,
    // which the backup lacked, and sent it.
    for _ in 0..3 {
        of.catch_up().await;
    }
    let republished = of.present().clone();
    let item = republished.deployment.clone().unwrap();
    assert!(republished.generation > held.generation);
    assert_eq!((&item.id, item.closure.missing, republished.replicas), (&deployment.id, false, 2));
    assert_eq!(serde_json::to_value(&item.provenance).unwrap(), provenance);
    let values = opened(&of.agent, &of.of.environment);
    assert_eq!((values["LATER"].as_str(), values["DB_URL"].as_str()), (LATER, "postgres://db.internal/shop"));
    let observed = of.agent.observed().unwrap();
    assert_eq!(observed.environments[0].relation, Relation::Current);
    assert_eq!(observed.environments[0].serving.as_ref().unwrap().deployment_id, text(&two, "id"));
    assert!(!held_anywhere(state.path(), LATER), "a value is in the clear in the state directory");

    // A machine set up again runs it, values included.
    let target = of.agent.target_id().to_owned();
    let enrollment = admin.post(&format!("targets/{target}/enrollments"), json!({})).await.ok();
    let mut again = FakeAgent::enroll(http(), &text(&enrollment, "token"), FakeAgentOptions::default()).await.unwrap();
    again.poll().await.unwrap();
    let wanted = match &again.desired().unwrap().deployments[0] {
        telo_agent_protocol::DesiredEnvironment::Present(environment) => environment.clone(),
        other => panic!("{other:?}"),
    };
    assert_eq!(wanted.deployment.as_ref().unwrap().id, deployment.id);
    assert_eq!(opened(&again, &of.of.environment)["LATER"], LATER);
    drop(again);
    let enrollment = admin.post(&format!("targets/{target}/enrollments"), json!({})).await.ok();
    let mut facts = FakeAgentOptions::default();
    facts.facts.storage_offerings = storage();
    of.agent = FakeAgent::enroll(http(), &text(&enrollment, "token"), facts).await.unwrap();
    of.catch_up().await;

    // A deployment after it carries its values; a rollback to it needs only its closure, not its archive.
    let three = of.deploy("three").await;
    assert_eq!(text(&three, "status"), "healthy", "{three}");
    let carried = opened(&of.agent, &of.of.environment);
    assert_eq!((carried["LATER"].as_str(), carried["KEEP"].as_str(), carried.get("GONE")), (LATER, "kept-1", None));
    let back = of.operate("rollback", json!({ "deploymentId": text(&two, "id") })).await;
    let back = of.settle(&back).await;
    assert_eq!(text(&back, "status"), "healthy", "{back}");
    assert!(of.desired().preparations.is_empty());
    assert_eq!(opened(&of.agent, &of.of.environment)["LATER"], LATER);

    // Promoted, what runs it again carries the adopted deployment's commit.
    let stage = admin.post(&format!("projects/{}/stages", of.of.project), json!({ "name": "Live" })).await.ok();
    let found = admin.get(&format!("lookup?project=acme&app=shop&stage={}", text(&stage, "id"))).await.ok();
    let body = json!({ "sourceEnvironmentId": of.of.environment, "sourceDeploymentId": back["id"] });
    let key = telo_control_plane::random::random_hex().unwrap();
    let promote = format!("environments/{}/promote", text(&found["environment"], "id"));
    let promoted = admin.json(Method::POST, &promote, &[("idempotency-key", &key)], body).await.ok();
    assert_eq!(&promoted["provenance"], &provenance, "{promoted}");
    support::every_item_reads(&running).await;
    drop(running);
}

async fn count(running: &Running, sql: &str) -> i64 {
    let store = &running.host.store;
    let read: Result<_, telo_control_plane::error::Failure> =
        telo_control_plane::in_read!(store, tx => tx.get(sql, telo_control_plane::values![]).await);
    read.unwrap().unwrap().take::<i64>("noted").unwrap()
}

async fn run_sql(running: &Running, sql: &str, values: Vec<telo_control_plane::store::Value>) {
    let store = &running.host.store;
    let done: Result<_, telo_control_plane::error::Failure> =
        telo_control_plane::in_write!(store, tx => tx.run(sql, values.clone()).await);
    done.unwrap();
}

async fn stored_closure(running: &Running, key: &str) -> bool {
    let store = &running.host.store;
    let sql = "SELECT 1 AS found FROM closures WHERE closure_key = ?";
    let found: Result<_, telo_control_plane::error::Failure> =
        telo_control_plane::in_read!(store, tx => tx.exists(sql, telo_control_plane::values![key]).await);
    found.unwrap()
}

#[tokio::test]
async fn a_closure_the_store_lacks_is_taken_back_from_its_agent_as_its_deployment_recorded_it() {
    let state = support::state_dir();
    let options = |port| Options { state: Some(state.path().to_owned()), port, ..Options::default() };
    let running = started(options(None)).await;
    let port: u16 = running.address.rsplit(':').next().unwrap().parse().unwrap();
    let mut of = Stepped::start(&running, FakeAgentOptions::default()).await;
    of.deploy("one").await;
    let file = state.path().join("backup.sqlite");
    write_backup(&config(state.path(), &running.address), &file).await.unwrap_or_else(|refusal| panic!("{refusal}"));
    let two = of.deploy("two").await;
    let closure = of.present().deployment.clone().unwrap().closure;
    running.killed().await;
    restore(&config(state.path(), "http://localhost:1"), &file).await.unwrap_or_else(|refusal| panic!("{refusal}"));
    let running = started(options(Some(port))).await;
    of.host = Arc::downgrade(&running.host);
    let refused = |result: Result<_, telo_agent_protocol::fake_agent::FakeAgentError>| {
        result.unwrap_err().code().unwrap().to_owned()
    };
    of.agent.restarted().unwrap();
    of.agent.poll().await.unwrap();
    // Nothing the store knows of the agent names it yet.
    assert_eq!(refused(of.agent.put_missing_closure(&closure.key, &closure.digest, vec![1]).await), "version_mismatch");

    // A stored closure that declares something else than the agent read keeps the deployment from being taken.
    // Stored now, so that the collector of unnamed closures leaves it.
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64;
    let other = json!({ "needs": [], "applications": [{ "path": "other" }] }).to_string();
    run_sql(
        &running,
        "INSERT INTO closures (closure_key, digest, blob_key, bytes, unpacked_bytes, files, telo, kernel, platform_json, \
         entry, application_json, inputs_json, needs_json, warnings_json, stored_at) \
         VALUES (?, ?, '', 1, 1, 1, '0.150.0', 'node', '{}', 'app/telo.yaml', '{\"name\":\"Shop\"}', ?, ?, '[]', ?)",
        telo_control_plane::values![&closure.key, &closure.digest, r#"{"variables":[],"secrets":[],"ports":[]}"#, &other, now],
    )
    .await;
    of.agent.report().await.unwrap();
    let path = format!("environments/{}", of.of.environment);
    assert_ne!(of.admin.get(&path).await.ok()["currentDeploymentId"], two["id"]);
    let target = of.admin.get(&format!("targets/{}", of.agent.target_id())).await.ok();
    let check = target["checks"].as_array().unwrap().iter().find(|check| check["code"] == "orphaned_environment");
    assert!(check.unwrap()["message"].as_str().unwrap().contains("not what the stored closure declares"), "{target}");
    run_sql(&running, "DELETE FROM closures WHERE closure_key = ?", telo_control_plane::values![&closure.key]).await;

    // Taken, its closure is asked back: one of another digest is refused, as is one of another contract.
    of.agent.report().await.unwrap();
    assert_eq!(of.admin.get(&path).await.ok()["currentDeploymentId"], two["id"]);
    of.agent.poll().await.unwrap();
    assert!(of.present().deployment.as_ref().unwrap().closure.missing);
    let wrong = format!("sha256:{}", "0".repeat(64));
    assert_eq!(refused(of.agent.put_missing_closure(&closure.key, &wrong, vec![1]).await), "archive_digest_mismatch");
    let recorded = "UPDATE deployments SET needs_json = ? WHERE id = ?";
    run_sql(&running, recorded, telo_control_plane::values![&other, text(&two, "id")]).await;
    assert_eq!(of.agent.step().await.unwrap_err().code(), Some("validation_failed"));
    assert!(!stored_closure(&running, &closure.key).await);
    let needs = json!({ "needs": [], "applications": [] }).to_string();
    run_sql(&running, recorded, telo_control_plane::values![&needs, text(&two, "id")]).await;
    of.agent.step().await.unwrap();
    assert!(stored_closure(&running, &closure.key).await);
    let before = of.present().generation;
    of.agent.poll().await.unwrap();
    assert!(!of.present().deployment.as_ref().unwrap().closure.missing && of.present().generation > before);
    // Stored, it is the key's.
    let again = of.agent.put_missing_closure(&closure.key, &closure.digest, vec![1]).await.unwrap();
    assert!(!again.stored);
    drop(running);
}

#[tokio::test]
async fn what_cannot_be_placed_is_shown_as_orphaned_and_left_alone() {
    let state = support::state_dir();
    let options = |port| Options { state: Some(state.path().to_owned()), port, ..Options::default() };
    let running = started(options(None)).await;
    let port: u16 = running.address.rsplit(':').next().unwrap().parse().unwrap();
    let admin = running.admin().await;
    support::released(&running.host.store, "0.150.0").await;
    let agent = enrolled_agent(&admin, "machine", FakeAgentOptions::default()).await;
    let file = state.path().join("backup.sqlite");
    write_backup(&config(state.path(), &running.address), &file).await.unwrap_or_else(|refusal| panic!("{refusal}"));
    let of = support::workspace_on(&admin).await;
    let mut of = Stepped { admin: admin.clone(), of, agent, host: Arc::downgrade(&running.host) };
    of.deploy("one").await;
    running.killed().await;
    restore(&config(state.path(), "http://localhost:1"), &file).await.unwrap_or_else(|refusal| panic!("{refusal}"));
    let running = started(options(Some(port))).await;
    of.host = Arc::downgrade(&running.host);
    // A restored control plane asks every agent for all it holds, until a pass that began after it asked is done.
    of.agent.poll().await.unwrap();
    assert!(of.agent.report().await.unwrap().resend_all);
    of.agent.restarted().unwrap();
    of.catch_up().await;
    let orphans = |admin: Client, target: String| async move {
        let target = admin.get(&format!("targets/{target}")).await.ok();
        let checks = target["checks"].as_array().cloned().unwrap_or_default();
        checks.into_iter().filter(|check| check["code"] == "orphaned_environment").collect::<Vec<_>>()
    };
    let target = of.agent.target_id().to_owned();
    let orphan = orphans(admin.clone(), target.clone()).await;
    assert!(orphan[0]["message"].as_str().unwrap().contains(&of.of.environment), "{orphan:?}");
    assert_eq!(of.agent.observed().unwrap().environments[0].relation, Relation::Unlisted);
    assert!(of.desired().deployments.is_empty());
    assert!(!of.agent.report().await.unwrap().resend_all);
    // Removed on the machine: a report of what changed proves nothing gone, a pass does.
    of.agent.remove(&of.of.environment);
    of.catch_up().await;
    assert_eq!(orphans(admin.clone(), target.clone()).await.len(), 1);
    of.agent.restarted().unwrap();
    of.catch_up().await;
    assert!(orphans(admin.clone(), target.clone()).await.is_empty());
}

#[tokio::test]
async fn a_replaced_agent_s_first_pass_clears_what_the_one_before_held() {
    let state = support::state_dir();
    let options = |port| Options { state: Some(state.path().to_owned()), port, ..Options::default() };
    let running = started(options(None)).await;
    let port: u16 = running.address.rsplit(':').next().unwrap().parse().unwrap();
    let admin = running.admin().await;
    support::released(&running.host.store, "0.150.0").await;
    let agent = enrolled_agent(&admin, "machine", FakeAgentOptions::default()).await;
    let file = state.path().join("backup.sqlite");
    write_backup(&config(state.path(), &running.address), &file).await.unwrap_or_else(|refusal| panic!("{refusal}"));
    let of = support::workspace_on(&admin).await;
    let mut of = Stepped { admin: admin.clone(), of, agent, host: Arc::downgrade(&running.host) };
    of.deploy("one").await;
    running.killed().await;
    restore(&config(state.path(), "http://localhost:1"), &file).await.unwrap_or_else(|refusal| panic!("{refusal}"));
    let running = started(options(Some(port))).await;
    of.host = Arc::downgrade(&running.host);
    of.catch_up().await;
    let target = of.agent.target_id().to_owned();
    let shown = admin.get(&format!("targets/{target}")).await.ok();
    assert!(shown["checks"].as_array().unwrap().iter().any(|check| check["code"] == "orphaned_environment"));
    let enrollment = admin.post(&format!("targets/{target}/enrollments"), json!({})).await.ok();
    of.agent = FakeAgent::enroll(http(), &text(&enrollment, "token"), FakeAgentOptions::default()).await.unwrap();
    of.catch_up().await;
    let shown = admin.get(&format!("targets/{target}")).await.ok();
    let checks = shown["checks"].as_array().cloned().unwrap_or_default();
    assert!(checks.iter().all(|check| check["code"] != "orphaned_environment"), "{shown}");
}

async fn reported(running: &Running, environment: &str, change: impl FnOnce(&mut Value)) {
    let store = &running.host.store;
    let sql = "SELECT observed_json FROM environment_observations WHERE environment_id = ?";
    let read: Result<_, telo_control_plane::error::Failure> =
        telo_control_plane::in_read!(store, tx => tx.get(sql, telo_control_plane::values![environment]).await);
    let mut observed: Value =
        serde_json::from_str(&read.unwrap().unwrap().take::<String>("observed_json").unwrap()).unwrap();
    change(&mut observed["routes"][0]);
    let sql = "UPDATE environment_observations SET observed_json = ? WHERE environment_id = ?";
    let written: Result<_, telo_control_plane::error::Failure> = telo_control_plane::in_write!(store, tx => {
        tx.run(sql, telo_control_plane::values![observed.to_string(), environment]).await
    });
    assert_eq!(written.unwrap(), 1);
}

#[tokio::test]
async fn what_an_agent_reports_of_an_address_is_said_as_its_error() {
    let running = started(Options::default()).await;
    let mut of = Stepped::start(&running, FakeAgentOptions::default()).await;
    let ports = json!({ "ports": [{ "name": "http", "env": "PORT", "default": 8080, "protocol": "http", "transport": "tcp", "exposure": "network" }] });
    let fields = json!({ "url": { "env": "TELO_NEED_SITE__URL", "required": true } });
    let parameters = json!({ "port": "http", "primary": true });
    let site = json!({ "path": "site", "type": { "module": "Telo", "name": "PublicUrl" }, "parameters": parameters, "fields": fields });
    of.agent.script().lock().unwrap().contract = support::contract(ports, json!({ "needs": [site] }));
    let made = of.deploy("one").await;
    let environment = of.of.environment.clone();
    let path = format!("environments/{environment}/addresses");
    let site = |admin: Client| {
        let path = path.clone();
        async move { admin.get(&path).await.ok()["items"][0].clone() }
    };
    assert_eq!(site(of.admin.clone()).await["error"], Value::Null);
    // Its certificate failed: the address does not answer, and what serves goes on.
    reported(&running, &environment, |route| {
        (route["tls"], route["message"]) = (json!("failed"), json!("acme refused: dns"));
    })
    .await;
    let told = json!({ "code": "public_url_unreachable", "message": "The address is routed, and it has no valid certificate.", "detail": "acme refused: dns" });
    assert_eq!(site(of.admin.clone()).await["error"], told);
    assert_eq!(of.admin.get(&format!("deployments/{}", text(&made, "id"))).await.ok()["status"], "healthy");
    // The next report that carries the environment clears it: here, a pass of a new start.
    of.agent.restarted().unwrap();
    of.agent.step().await.unwrap();
    assert_eq!(site(of.admin.clone()).await["error"], Value::Null);
    // A rollout of addresses that fails says its own outcome.
    let failed =
        serde_json::from_value(json!({ "code": "rollout_failed", "message": "It failed.", "detail": "exit 1" }));
    of.agent.script().lock().unwrap().deployments =
        telo_agent_protocol::fake_agent::Scripted::Fails(failed.unwrap());
    let wanted = json!({ "domain": "fresh.machine.example.com", "extraDomains": [] });
    of.admin.json(Method::PUT, &format!("{path}/site"), &[], wanted).await.ok();
    let carried = of.environment().await["latestDeploymentId"].clone();
    let carried = of.settle(&json!({ "id": carried })).await;
    assert_eq!(text(&carried, "status"), "failed", "{carried}");
    let shown = site(of.admin.clone()).await;
    assert_eq!(
        (&shown["wanted"]["value"], &shown["wanted"]["error"]["code"], &shown["wanted"]["error"]["detail"]),
        (&json!("https://fresh.machine.example.com"), &json!("rollout_failed"), &json!("exit 1"))
    );
    assert_ne!(shown["value"], shown["wanted"]["value"]);
}

#[tokio::test]
async fn the_desired_state_is_listed_in_pages_then_told_by_what_changed() {
    let running = started(Options::default()).await;
    let admin = running.admin().await;
    let agent = enrolled_agent(&admin, "eu-1", FakeAgentOptions::default()).await;
    let target = agent.target_id().to_owned();
    // More items than an answer holds, each changed at a revision of its own.
    let items = "INSERT INTO desired_items (target_id, kind, id, generation, present, item_json, changed_at_revision, \
                 listed, item_bytes) WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1100) \
                 SELECT ?, 'check', 'chk_' || printf('%010d', i), 1, 1, \
                 '{\"id\":\"chk_' || printf('%010d', i) || '\",\"requestedAt\":\"2026-12-01T00:00:00Z\"}', 1000000 + i, 1, 90 \
                 FROM n";
    run_sql(&running, items, telo_control_plane::values![&target]).await;
    let revision = "UPDATE targets SET desired_revision = ? WHERE id = ?";
    run_sql(&running, revision, telo_control_plane::values![2_000_000, &target]).await;
    let read = |after: Option<String>| {
        let query: Vec<(&str, &str)> = after.iter().map(|after| ("after", after.as_str())).collect();
        let url = agent_url(&running.address, AgentRequestId::Desired, &[], &query).unwrap();
        let request = Request::get(url).header("authorization", agent.authorization()).body(Body::empty()).unwrap();
        async move {
            let (status, answer, _) = sent(request).await;
            assert_eq!(status, 200, "{answer}");
            answer
        }
    };
    // A listing over two answers, the second naming what was made meanwhile.
    let first = read(None).await;
    assert_eq!((&first["more"], &first["listing"]), (&json!(true), &json!({ "complete": false })));
    assert_eq!(first["checks"].as_array().unwrap().len(), DESIRED_ITEMS);
    let made = "INSERT INTO desired_items (target_id, kind, id, generation, present, item_json, changed_at_revision, \
                listed, item_bytes) VALUES (?, 'check', 'chk_made000000', 1, 1, \
                '{\"id\":\"chk_made000000\",\"requestedAt\":\"2026-12-01T00:00:00Z\"}', 3000000, 1, 90)";
    run_sql(&running, made, telo_control_plane::values![&target]).await;
    run_sql(&running, revision, telo_control_plane::values![3_000_000, &target]).await;
    let second = read(Some(text(&first, "cursor"))).await;
    assert_eq!((&second["more"], &second["listing"]), (&json!(false), &json!({ "complete": true })));
    let named: Vec<&Value> = second["checks"].as_array().unwrap().iter().map(|check| &check["id"]).collect();
    assert_eq!((named.len(), named.last()), (101, Some(&&json!("chk_made000000"))));
    // Then only what changed: one item, and one removal.
    let changed = "UPDATE desired_items SET generation = 2, changed_at_revision = 3000001 WHERE id = 'chk_0000000001'";
    run_sql(&running, changed, telo_control_plane::values![]).await;
    let removed = "UPDATE desired_items SET listed = 0, present = 0, item_json = '{}', item_bytes = 0, \
                   changed_at_revision = 3000002 WHERE id = 'chk_0000000002'";
    run_sql(&running, removed, telo_control_plane::values![]).await;
    run_sql(&running, revision, telo_control_plane::values![3_000_002, &target]).await;
    let delta = read(Some(text(&second, "cursor"))).await;
    assert_eq!((&delta["more"], &delta["listing"]), (&json!(false), &Value::Null));
    assert_eq!(
        delta["checks"],
        json!([{ "generation": 2, "id": "chk_0000000001", "requestedAt": "2026-12-01T00:00:00Z" }])
    );
    assert_eq!(delta["removed"], json!([{ "kind": "check", "id": "chk_0000000002" }]));
    // A cursor below what the target still has markers for is answered with a listing.
    let horizon = "UPDATE targets SET desired_horizon = ? WHERE id = ?";
    run_sql(&running, horizon, telo_control_plane::values![3_000_003, &target]).await;
    run_sql(&running, revision, telo_control_plane::values![3_000_003, &target]).await;
    let again = read(Some(text(&delta, "cursor"))).await;
    assert_eq!(again["listing"], json!({ "complete": false }));
    // The fake agent follows it to the end: what was removed is not listed.
    let mut agent = agent;
    agent.poll().await.unwrap();
    let desired = agent.desired().unwrap();
    assert_eq!((desired.checks.len(), desired.more), (1100, false));
    assert!(desired.checks.iter().all(|check| check.id != "chk_0000000002"));
}

/// The revision a counter is of, as an agent is told it.
async fn revision(running: &Running, counter: i64) -> String {
    let store = &running.host.store;
    let read: Result<_, telo_control_plane::error::Failure> = telo_control_plane::in_read!(store, tx => {
        telo_control_plane::model::desired_items::revision_of(&tx, counter).await
    });
    read.unwrap()
}

/// Sends a report of `agent`'s, as its fake would with `change` made to it.
async fn report_as(running: &Running, agent: &FakeAgent, change: impl FnOnce(&mut Value)) -> (u16, Value) {
    let mut observed = serde_json::to_value(agent.observed().unwrap()).unwrap();
    change(&mut observed);
    let url = agent_url(&running.address, AgentRequestId::Observed, &[], &[]).unwrap();
    let request = Request::post(url)
        .header("authorization", agent.authorization())
        .header("content-type", "application/json")
        .body(observed.to_string().into())
        .unwrap();
    let (status, answer, _) = sent(request).await;
    (status, answer)
}

/// An item of `target`'s, inserted as the control plane would have written it at `revision`.
async fn item(running: &Running, target: &str, kind: &str, id: &str, revision: i64, status: Option<&str>) {
    let sql = "INSERT INTO desired_items (target_id, kind, id, generation, present, item_json, changed_at_revision, \
               listed, item_bytes, observed_status) VALUES (?, ?, ?, 3, 0, ?, ?, 1, 60, ?)";
    let json = json!({ "id": id, "state": "absent" }).to_string();
    run_sql(running, sql, telo_control_plane::values![target, kind, id, json, revision, status]).await;
    let sql = "UPDATE targets SET desired_revision = ? WHERE id = ? AND desired_revision < ?";
    run_sql(running, sql, telo_control_plane::values![revision, target, revision]).await;
}

async fn listed(running: &Running, id: &str) -> i64 {
    count(
        running,
        &format!("SELECT CAST(count(*) AS bigint) AS noted FROM desired_items WHERE id = '{id}' AND listed = 1"),
    )
    .await
}

#[tokio::test]
async fn a_preparation_whose_agent_last_said_it_runs_is_kept_until_it_says_otherwise() {
    let running = started(Options::default()).await;
    let admin = running.admin().await;
    let agent = enrolled_agent(&admin, "eu-1", FakeAgentOptions::default()).await;
    let target = agent.target_id().to_owned();
    let id = "prp_1111111111111111111111";
    item(&running, &target, "preparation", id, 10, Some("running")).await;
    let read = revision(&running, 10).await;
    // A delta that does not carry it says nothing of it, though it acknowledges its removal.
    let (status, answer) = report_as(&running, &agent, |observed| {
        (observed["sequence"], observed["revision"]) = (json!(100), json!(read));
    })
    .await;
    assert_eq!(status, 200, "{answer}");
    assert_eq!(listed(&running, id).await, 1);
    // Its agent's word that it ended lets it go.
    let ended = json!({ "id": id, "generation": 3, "fencingToken": 1, "status": "canceled", "closure": null,
                        "contract": null, "outcome": null, "diagnostics": [], "refusals": [] });
    let (status, answer) = report_as(&running, &agent, |observed| {
        (observed["sequence"], observed["revision"], observed["preparations"]) =
            (json!(101), json!(read), json!([ended]));
    })
    .await;
    assert_eq!(status, 200, "{answer}");
    assert_eq!(listed(&running, id).await, 0);
}

#[tokio::test]
async fn only_a_full_pass_proves_an_agent_holds_no_more_what_it_was_told_to_remove() {
    let running = started(Options::default()).await;
    let admin = running.admin().await;
    let agent = enrolled_agent(&admin, "eu-1", FakeAgentOptions::default()).await;
    let target = agent.target_id().to_owned();
    let id = "env_1111111111111111111111";
    item(&running, &target, "environment", id, 10, None).await;
    let (status, answer) = report_as(&running, &agent, |observed| observed["sequence"] = json!(100)).await;
    assert_eq!(status, 200, "{answer}");
    assert_eq!(listed(&running, id).await, 1, "a delta that does not carry it proves nothing");
    let (status, answer) = report_as(&running, &agent, |observed| {
        (observed["sequence"], observed["completeSince"]) = (json!(101), json!(101));
    })
    .await;
    assert_eq!(status, 200, "{answer}");
    assert_eq!(listed(&running, id).await, 0, "a pass that did not carry it does");
}

/// Writes an absent environment and an absent volume for `target` as the model does.
async fn written_absent(running: &Running, target: &str, environment: &str, volume: &str) {
    use telo_control_plane::model::desired_items::{put_item, Item, ItemKind};
    use telo_agent_protocol::{AbsentEnvironment, AbsentVolume, DesiredEnvironment, DesiredVolume};
    let store = &running.host.store;
    let written: Result<_, telo_control_plane::error::Failure> = telo_control_plane::in_write!(store, tx => {
        let absent = AbsentEnvironment {
            environment_id: environment.to_owned(),
            generation: 1,
            purge: false,
            moved_to_target_id: None,
        };
        let item = Item { target, kind: ItemKind::Environment, id: environment };
        put_item(&tx, &item, false, &DesiredEnvironment::Absent(absent), 0).await?;
        let absent = AbsentVolume { volume_id: volume.to_owned(), generation: 1 };
        let item = Item { target, kind: ItemKind::Volume, id: volume };
        put_item(&tx, &item, false, &DesiredVolume::Absent(absent), 0).await
    });
    written.unwrap();
}

#[tokio::test]
async fn a_full_pass_never_sweeps_what_was_written_while_it_was_under_way() {
    let running = started(Options::default()).await;
    let admin = running.admin().await;
    let mut agent = enrolled_agent(&admin, "eu-1", FakeAgentOptions::default()).await;
    let target = agent.target_id().to_owned();
    let (environment, volume) = ("env_2222222222222222222222", "vol_2222222222222222222222");
    let (status, answer) = report_as(&running, &agent, |observed| observed["sequence"] = json!(100)).await;
    assert_eq!(status, 200, "{answer}");
    written_absent(&running, &target, environment, volume).await;
    let (status, answer) = report_as(&running, &agent, |observed| {
        (observed["sequence"], observed["completeSince"]) = (json!(101), json!(100));
    })
    .await;
    assert_eq!(status, 200, "{answer}");
    assert_eq!((listed(&running, environment).await, listed(&running, volume).await), (1, 1));
    agent.poll().await.unwrap();
    let desired = agent.desired().unwrap();
    assert!(desired.deployments.iter().any(|item| serde_json::to_value(item).unwrap()["environmentId"] == environment));
    assert!(desired.volumes.iter().any(|item| serde_json::to_value(item).unwrap()["volumeId"] == volume));
}

#[tokio::test]
async fn a_full_pass_sweeps_what_was_written_before_it_began_and_it_did_not_carry() {
    let running = started(Options::default()).await;
    let admin = running.admin().await;
    let agent = enrolled_agent(&admin, "eu-1", FakeAgentOptions::default()).await;
    let target = agent.target_id().to_owned();
    let (environment, volume) = ("env_3333333333333333333333", "vol_3333333333333333333333");
    let (status, answer) = report_as(&running, &agent, |observed| observed["sequence"] = json!(99)).await;
    assert_eq!(status, 200, "{answer}");
    written_absent(&running, &target, environment, volume).await;
    for (sequence, since) in [(100, None), (101, Some(100))] {
        let (status, answer) = report_as(&running, &agent, |observed| {
            (observed["sequence"], observed["completeSince"]) = (json!(sequence), json!(since));
        })
        .await;
        assert_eq!(status, 200, "{answer}");
    }
    assert_eq!((listed(&running, environment).await, listed(&running, volume).await), (0, 0));
}

#[tokio::test]
async fn past_the_markers_kept_the_oldest_go_and_the_horizon_rises_above_them() {
    use telo_control_plane::bounds::REMOVALS_KEPT;
    use telo_control_plane::model::desired_items::{drop_item, ItemKind};
    let running = started(Options::default()).await;
    let admin = running.admin().await;
    let agent = enrolled_agent(&admin, "eu-1", FakeAgentOptions::default()).await;
    let target = agent.target_id().to_owned();
    let markers =
        "INSERT INTO desired_items (target_id, kind, id, generation, present, item_json, changed_at_revision, \
                   listed, item_bytes) WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?) \
                   SELECT ?, 'check', 'chk_' || printf('%010d', i), 1, 0, '{}', 1000 + i, 0, 0 FROM n";
    run_sql(&running, markers, telo_control_plane::values![REMOVALS_KEPT, &target]).await;
    item(&running, &target, "check", "chk_last000000", 20_000, None).await;
    let store = &running.host.store;
    let dropped: Result<_, telo_control_plane::error::Failure> = telo_control_plane::in_write!(store, tx => {
        drop_item(&tx, &target, ItemKind::Check, "chk_last000000").await
    });
    dropped.unwrap();
    let kept = "SELECT CAST(count(*) AS bigint) AS noted FROM desired_items WHERE listed = 0";
    assert_eq!(count(&running, kept).await, REMOVALS_KEPT);
    let oldest = "SELECT CAST(count(*) AS bigint) AS noted FROM desired_items WHERE id = 'chk_0000000001'";
    assert_eq!(count(&running, oldest).await, 0);
    let horizon = format!("SELECT desired_horizon AS noted FROM targets WHERE id = '{target}'");
    assert_eq!(count(&running, &horizon).await, 1001);
}

#[tokio::test]
async fn an_agent_that_read_another_release_s_state_is_answered_at_once_with_this_release() {
    let running = started(Options::default()).await;
    let admin = running.admin().await;
    let agent = enrolled_agent(&admin, "eu-1", FakeAgentOptions::default()).await;
    let target = agent.target_id().to_owned();
    let now = count(&running, &format!("SELECT desired_revision AS noted FROM targets WHERE id = '{target}'")).await;
    let current = revision(&running, now).await;
    let version = telo_control_plane::VERSION;
    let before = current.replace(&format!(".{version}."), ".0.0.1.");
    assert_ne!(before, current);
    let url = agent_url(&running.address, AgentRequestId::Desired, &[], &[("after", before.as_str())]).unwrap();
    let request = Request::get(url).header("authorization", agent.authorization()).body(Body::empty()).unwrap();
    let asked = Instant::now();
    let (status, answer, _) = sent(request).await;
    assert!(asked.elapsed() < Duration::from_secs(5), "it is not held");
    assert_eq!(status, 200, "{answer}");
    assert_eq!(
        (&answer["listing"], &answer["more"], &answer["cursor"]),
        (&Value::Null, &json!(false), &json!(current))
    );
    assert_eq!(answer["release"]["version"], version);
}

#[tokio::test]
async fn a_deleted_target_is_cleaned_by_its_machine_and_gone_when_it_says_so() {
    let running = started(Options::default()).await;
    let admin = running.admin().await;
    let project = text(&admin.post("projects", json!({ "name": "Acme" })).await.ok(), "id");
    let mut agent = enrolled_agent(&admin, "eu-1", FakeAgentOptions::default()).await;
    let target = agent.target_id().to_owned();
    agent.poll().await.unwrap();
    agent.report().await.unwrap();
    let path = format!("targets/{target}");
    let deleted = admin.delete(&path).await;
    assert_eq!(deleted.status, 202, "{}", deleted.body);
    let deleted_at = deleted.body["deletedAt"].clone();
    assert!(deleted_at.is_string(), "{}", deleted.body);
    // While its machine cleans up it is read, listed and deleted as it is, and nothing else reaches it.
    assert_eq!(admin.get(&path).await.ok()["deletedAt"], deleted_at);
    assert_eq!(admin.delete(&path).await.ok()["deletedAt"], deleted_at);
    let listed = admin.get("targets").await.ok();
    assert!(listed["items"].as_array().unwrap().iter().any(|one| one["id"] == target.as_str()), "{listed}");
    assert_eq!(admin.post(&format!("{path}/test"), json!({})).await.refused(), (404, "not_found"));
    assert_eq!(admin.post(&format!("{path}/enrollments"), json!({})).await.refused(), (404, "not_found"));
    let offered = admin.get(&format!("projects/{project}/placements")).await.ok();
    assert_eq!(offered["items"], json!([]), "{offered}");
    // Its agent is asked once, with its volumes and identity, and the target goes with its answer.
    agent.poll().await.unwrap();
    assert_eq!(agent.teardown(), Some(&telo_agent_protocol::Teardown { purge: true }));
    agent.step().await.unwrap();
    assert!(agent.gone());
    assert_eq!(admin.get(&path).await.refused(), (404, "not_found"));
    assert_eq!(count(&running, "SELECT CAST(count(*) AS bigint) AS noted FROM agents").await, 0);
}

#[tokio::test]
async fn a_target_is_deleted_only_with_nothing_on_it_and_never_the_control_plane_s_own() {
    let running = started(Options::default()).await;
    let admin = running.admin().await;
    // A stage names it, and its environment is on it.
    let target = support::enrolled(&running.host.store, &admin, "eu-1").await;
    support::workspace_on(&admin).await;
    let refused = admin.delete(&format!("targets/{target}")).await;
    assert_eq!(refused.refused(), (409, "environment_exists"), "{}", refused.body);
    let local = telo_control_plane::local_target::create_local(&running.host.store, "here", None).await.unwrap();
    let telo_control_plane::local_target::CreatedLocal::Created { id } = local else { panic!("no local target") };
    assert_eq!(admin.delete(&format!("targets/{id}")).await.refused(), (409, "target_hosts_control_plane"));
    // With no agent, nobody is there to clean: it is gone at once.
    let alone = text(&admin.post("targets", json!({ "name": "eu-2" })).await.ok(), "id");
    assert!(admin.delete(&format!("targets/{alone}")).await.ok()["deletedAt"].is_string());
    assert_eq!(admin.get(&format!("targets/{alone}")).await.refused(), (404, "not_found"));
}

#[tokio::test]
async fn a_deleted_target_whose_machine_is_silent_goes_by_a_revoke_or_after_180_days() {
    let running = started(Options::default()).await;
    let admin = running.admin().await;
    let revoked = enrolled_agent(&admin, "eu-1", FakeAgentOptions::default()).await;
    let silent = enrolled_agent(&admin, "eu-2", FakeAgentOptions::default()).await;
    for agent in [&revoked, &silent] {
        assert_eq!(admin.delete(&format!("targets/{}", agent.target_id())).await.status, 202);
    }
    assert_eq!(admin.delete(&format!("targets/{}/agent", revoked.target_id())).await.status, 204);
    assert_eq!(admin.get(&format!("targets/{}", revoked.target_id())).await.refused(), (404, "not_found"));
    let maintained = || async {
        let maintenance =
            telo_control_plane::maintenance::Maintenance::new(running.host.clone(), running.releases.clone());
        maintenance.unwrap().round().await.unwrap();
    };
    running.forward(179 * telo_control_plane::bounds::DAY);
    maintained().await;
    // A sign-in that long ago is over.
    let admin = running.admin().await;
    assert!(admin.get(&format!("targets/{}", silent.target_id())).await.ok()["deletedAt"].is_string());
    running.forward(telo_control_plane::bounds::DAY);
    maintained().await;
    assert_eq!(admin.get(&format!("targets/{}", silent.target_id())).await.refused(), (404, "not_found"));
}

#[tokio::test]
async fn uninstall_asks_every_other_machine_and_waits_for_each_by_one_rule() {
    use telo_control_plane::other_machines::{ask, others, settle};
    let running = started(Options::default()).await;
    let admin = running.admin().await;
    let store = &running.host.store;
    telo_control_plane::local_target::create_local(store, "here", None).await.unwrap();
    let mut answers = enrolled_agent(&admin, "eu-1", FakeAgentOptions::default()).await;
    let silent = enrolled_agent(&admin, "eu-2", FakeAgentOptions::default()).await;
    let names: Vec<String> = others(store).await.unwrap().into_iter().map(|other| other.name).collect();
    assert_eq!(names, ["eu-1", "eu-2"]);
    let asked = ask(store, false).await.unwrap();
    let pause = Duration::from_millis(20);
    let waited = async {
        // The one that answers is waited for; the other is, until it has been silent for a minute.
        tokio::time::sleep(Duration::from_millis(200)).await;
        answers.poll().await.unwrap();
        assert_eq!(answers.teardown(), Some(&telo_agent_protocol::Teardown { purge: false }));
        answers.step().await.unwrap();
        running.forward(telo_control_plane::bounds::TEARDOWN_SILENCE);
    };
    let (settled, ()) = tokio::join!(settle(store, &asked, false, pause), waited);
    let settled: Vec<(String, bool)> = settled.unwrap().into_iter().map(|one| (one.name, one.removed)).collect();
    assert_eq!(settled, [("eu-1".to_owned(), true), ("eu-2".to_owned(), false)]);
    // Without purge both stay targets, asked for nothing more: a control plane installed again wants what it
    // wanted before.
    for target in [answers.target_id(), silent.target_id()] {
        assert!(admin.get(&format!("targets/{target}")).await.ok()["deletedAt"].is_null());
    }
    let mut again = enrolled_agent(&admin, "eu-3", FakeAgentOptions::default()).await;
    again.poll().await.unwrap();
    assert_eq!(again.teardown(), None);
    assert_eq!(
        count(&running, "SELECT CAST(count(*) AS bigint) AS noted FROM targets WHERE teardown_purge IS NOT NULL").await,
        0
    );
}

#[tokio::test]
async fn the_preparations_a_deleted_target_was_given_go_to_another_agent() {
    let running = started(Options::default()).await;
    let mut of = Stepped::start(&running, FakeAgentOptions::default()).await;
    // The machine about to be deleted is the only one that prepares.
    let sql = "UPDATE targets SET grants_json = '[]' WHERE id = ?";
    run_sql(&running, sql, telo_control_plane::values![of.agent.target_id()]).await;
    let leaving = enrolled_agent(&of.admin, "eu-2", FakeAgentOptions::default()).await;
    let shop = support::archive("Shop", b"one");
    of.admin.put_archive(&of.of.project, &shop.digest, shop.bytes).await.ok();
    let body = json!({ "version": { "type": "archive", "digest": shop.digest }, "runtime": { "telo": "0.150.0" } });
    let made = of.operate("deployments", body).await;
    let given_to = |target: String| {
        let host = running.host.clone();
        move || {
            let (host, target) = (host.clone(), target.clone());
            async move {
                let found: Result<bool, telo_control_plane::error::Failure> = telo_control_plane::in_read!(&host.store, tx => {
                    tx.exists("SELECT 1 AS found FROM preparations WHERE target_id = ?", telo_control_plane::values![&target]).await
                });
                found.unwrap()
            }
        }
    };
    eventually("the leaving one is given it", given_to(leaving.target_id().to_owned())).await;
    let mut next = enrolled_agent(&of.admin, "eu-3", FakeAgentOptions::default()).await;
    assert_eq!(of.admin.delete(&format!("targets/{}", leaving.target_id())).await.status, 202);
    eventually("another is given it", given_to(next.target_id().to_owned())).await;
    next.poll().await.unwrap();
    next.step().await.unwrap();
    let over = of.settle(&made).await;
    assert_eq!(text(&over, "status"), "healthy");
}

/// A chunk request of `agent`'s for copy `copy`, its answer's status, `currentVersion`, digest and bytes.
async fn chunk(
    running: &Running,
    agent: &FakeAgent,
    put: Option<(&[u8], [u8; 32])>,
    copy: &str,
    n: i64,
) -> (u16, Option<i64>, Option<String>, Vec<u8>) {
    use telo_agent_protocol::content_digest;
    let id = if put.is_some() { AgentRequestId::PutVolumeCopyChunk } else { AgentRequestId::GetVolumeCopyChunk };
    let url = agent_url(&running.address, id, &[("copy", copy), ("n", &n.to_string())], &[]).unwrap();
    let request = match put {
        Some((bytes, digest)) => Request::put(url)
            .header("authorization", agent.authorization())
            .header("content-type", telo_agent_protocol::VOLUME_COPY_MEDIA_TYPE)
            .header("content-digest", content_digest(&digest))
            .body(bytes.to_vec().into()),
        None => Request::get(url).header("authorization", agent.authorization()).body(Body::empty()),
    };
    let answer = http().send(request.unwrap(), Deadlines::default()).await.unwrap();
    let status = answer.status().as_u16();
    let digest = answer.headers().get("content-digest").map(|value| value.to_str().unwrap().to_owned());
    let bytes = answer.into_body().read_to_end(1 << 27).await.unwrap().to_vec();
    let current = serde_json::from_slice::<Value>(&bytes).ok().and_then(|problem| problem["currentVersion"].as_i64());
    (status, current, digest, bytes)
}

fn sha256(bytes: &[u8]) -> [u8; 32] {
    aws_lc_rs::digest::digest(&aws_lc_rs::digest::SHA256, bytes).as_ref().try_into().unwrap()
}

#[tokio::test]
async fn a_copy_s_chunks_are_kept_in_their_order_until_its_receiver_asks_past_them() {
    use telo_control_plane::model::copies::begin_copy;
    let running = started(Options::default()).await;
    let admin = running.admin().await;
    let sender = enrolled_agent(&admin, "eu-1", FakeAgentOptions::default()).await;
    let receiver = enrolled_agent(&admin, "eu-2", FakeAgentOptions::default()).await;
    let (from, to) = (sender.target_id().to_owned(), receiver.target_id().to_owned());
    let store = &running.host.store;
    let begun: Result<_, telo_control_plane::error::Failure> = telo_control_plane::in_write!(store, tx => {
        begin_copy(&tx, "vol_1111111111111111111111", "env_1111111111111111111111", Some("dpl_1111111111111111111111"),
            &from, &to, false).await
    });
    let copy = begun.unwrap().id;
    let data = |n: i64| format!("chunk {n}").into_bytes();
    let put = |n: i64| {
        let bytes = data(n);
        let digest = sha256(&bytes);
        (bytes, digest)
    };
    let (one, one_digest) = put(1);
    assert_eq!(chunk(&running, &sender, Some((&one, one_digest)), &copy, 1).await.0, 201);
    assert_eq!(chunk(&running, &sender, Some((&one, one_digest)), &copy, 1).await.0, 200, "a repeat");
    let (three, three_digest) = put(3);
    let skipped = chunk(&running, &sender, Some((&three, three_digest)), &copy, 3).await;
    assert_eq!((skipped.0, skipped.1), (412, Some(1)));
    let (two, _) = put(2);
    assert_eq!(chunk(&running, &sender, Some((&two, [0; 32])), &copy, 2).await.0, 422);
    assert_eq!(chunk(&running, &receiver, Some((&two, sha256(&two))), &copy, 2).await.0, 404, "not its sender");
    for n in 2..=4 {
        let (bytes, digest) = put(n);
        assert_eq!(chunk(&running, &sender, Some((&bytes, digest)), &copy, n).await.0, 201);
    }
    let (five, five_digest) = put(5);
    assert_eq!(chunk(&running, &sender, Some((&five, five_digest)), &copy, 5).await.0, 503, "past the window");
    let first = chunk(&running, &receiver, None, &copy, 1).await;
    assert_eq!((first.0, first.3.clone()), (200, one.clone()));
    assert_eq!(first.2, Some(telo_agent_protocol::content_digest(&one_digest)));
    assert_eq!(chunk(&running, &sender, None, &copy, 1).await.0, 404, "not its receiver");
    // Asking for 3 lets go of 1 and 2: there is room again.
    assert_eq!(chunk(&running, &receiver, None, &copy, 3).await.0, 200);
    assert_eq!(chunk(&running, &sender, Some((&five, five_digest)), &copy, 5).await.0, 201);
    let gone = chunk(&running, &receiver, None, &copy, 2).await;
    assert_eq!((gone.0, gone.1), (412, Some(3)), "a chunk asked past is gone, and the next stored is named");
    // One not stored yet is waited for.
    let waiting = {
        let (running, receiver, copy) = (&running, &receiver, copy.clone());
        async move { chunk(running, receiver, None, &copy, 6).await }
    };
    let (six, six_digest) = put(6);
    let sending = async {
        tokio::time::sleep(Duration::from_millis(200)).await;
        chunk(&running, &sender, Some((&six, six_digest)), &copy, 6).await
    };
    let started = Instant::now();
    let (waited, stored) = tokio::join!(waiting, sending);
    assert_eq!((stored.0, waited.0, waited.3), (201, 200, six));
    assert!(started.elapsed() < Duration::from_secs(5));
}

/// A copy begun between two enrolled agents, as its move would begin it.
async fn begun_copy(running: &Running, sender: &FakeAgent, receiver: &FakeAgent) -> String {
    use telo_control_plane::model::copies::begin_copy;
    let (from, to) = (sender.target_id().to_owned(), receiver.target_id().to_owned());
    let begun: Result<_, telo_control_plane::error::Failure> = telo_control_plane::in_write!(&running.host.store, tx => {
        begin_copy(&tx, "vol_1111111111111111111111", "env_1111111111111111111111", Some("dpl_1111111111111111111111"),
            &from, &to, false).await
    });
    begun.unwrap().id
}

/// A raw chunk `PUT` of `bytes`, of the media type given, its status and the problem it answered.
async fn put_raw(running: &Running, agent: &FakeAgent, copy: &str, media_type: &str, bytes: Vec<u8>) -> (u16, Value) {
    use telo_agent_protocol::content_digest;
    let url =
        agent_url(&running.address, AgentRequestId::PutVolumeCopyChunk, &[("copy", copy), ("n", "1")], &[]).unwrap();
    let request = Request::put(url)
        .header("authorization", agent.authorization())
        .header("content-type", media_type)
        .header("content-digest", content_digest(&sha256(&bytes)))
        .body(bytes.into())
        .unwrap();
    let answer = http().send(request, Deadlines::default()).await.unwrap();
    let status = answer.status().as_u16();
    let body = answer.into_body().read_to_end(1 << 20).await.unwrap();
    (status, serde_json::from_slice(&body).unwrap_or(Value::Null))
}

#[tokio::test]
async fn a_chunk_of_another_media_type_or_past_its_bound_is_refused_and_nothing_is_stored() {
    use telo_agent_protocol::bounds::VOLUME_COPY_CHUNK_BYTES;
    let running = started(Options::default()).await;
    let admin = running.admin().await;
    let sender = enrolled_agent(&admin, "eu-1", FakeAgentOptions::default()).await;
    let receiver = enrolled_agent(&admin, "eu-2", FakeAgentOptions::default()).await;
    let copy = begun_copy(&running, &sender, &receiver).await;
    let (status, problem) = put_raw(&running, &sender, &copy, "application/octet-stream", b"chunk".to_vec()).await;
    assert_eq!((status, &problem["code"]), (400, &json!("validation_failed")), "{problem}");
    assert_eq!(problem["errors"][0]["pointer"], "/header/content-type", "{problem}");
    let over = vec![0; VOLUME_COPY_CHUNK_BYTES as usize + 1];
    let media_type = telo_agent_protocol::VOLUME_COPY_MEDIA_TYPE;
    let (status, problem) = put_raw(&running, &sender, &copy, media_type, over).await;
    assert_eq!((status, &problem["code"]), (413, &json!("archive_too_large")), "{problem}");
    assert_eq!(problem["detail"], format!("A chunk of a volume's copy is at most {VOLUME_COPY_CHUNK_BYTES} bytes."));
    assert_eq!(count(&running, "SELECT CAST(count(*) AS bigint) AS noted FROM volume_copy_chunks").await, 0);
    // The first chunk is still the next.
    let (status, _) = put_raw(&running, &sender, &copy, media_type, b"chunk".to_vec()).await;
    assert_eq!(status, 201);
}

#[tokio::test]
async fn after_a_restore_a_copy_s_sender_and_receiver_are_led_past_every_number_given_before_it() {
    use telo_control_plane::backups::AHEAD;
    let running = started(Options::default()).await;
    let admin = running.admin().await;
    let sender = enrolled_agent(&admin, "eu-1", FakeAgentOptions::default()).await;
    let receiver = enrolled_agent(&admin, "eu-2", FakeAgentOptions::default()).await;
    let copy = begun_copy(&running, &sender, &receiver).await;
    for n in 1..=2 {
        let bytes = format!("chunk {n}").into_bytes();
        assert_eq!(chunk(&running, &sender, Some((&bytes, sha256(&bytes))), &copy, n).await.0, 201);
    }
    let restored: Result<(), telo_control_plane::error::Failure> = telo_control_plane::in_write!(&running.host.store, tx => {
        telo_control_plane::model::copies::restored(&tx, AHEAD).await
    });
    restored.unwrap();
    // What was stored then is forgotten, and the sender is told the highest number, far ahead of every one given.
    let three = b"chunk 3".to_vec();
    let refused = chunk(&running, &sender, Some((&three, sha256(&three))), &copy, 3).await;
    assert_eq!((refused.0, refused.1), (412, Some(2 + AHEAD)));
    assert_eq!(chunk(&running, &sender, Some((&three, sha256(&three))), &copy, 3 + AHEAD).await.0, 201);
    // The receiver asking for the one after what it applied is led to it by one 412.
    let led = chunk(&running, &receiver, None, &copy, 3).await;
    assert_eq!((led.0, led.1), (412, Some(3 + AHEAD)));
    let taken = chunk(&running, &receiver, None, &copy, 3 + AHEAD).await;
    assert_eq!((taken.0, taken.3), (200, three));
    let round = "SELECT round AS noted FROM volume_copies";
    assert_eq!(count(&running, round).await, 1 + AHEAD, "the round moves as far as the numbers");
}
