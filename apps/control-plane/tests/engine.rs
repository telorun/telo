//! Deployments, from being asked for to serving, with an agent that speaks the real wire.

mod support;

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};
use support::{contract, eventually, postgres, released, settled, text, Deploying, Options, Running, Stepped};
use telo_control_plane::bounds::MINUTE;
use telo_control_plane::error::Failure;
use telo_control_plane::host::Faults;
use telo_control_plane::maintenance::Maintenance;
use telo_control_plane::{in_read, in_write, values};
use telo_agent_protocol::fake_agent::{FakeAgentOptions, Scripted};
use telo_agent_protocol::{Outcome, VariableSource};
use telorun_http_transport::http::Method;

async fn rows(running: &Running, sql: &str) -> Vec<String> {
    let found: Result<Vec<String>, Failure> = in_read!(&running.host.store, tx => {
        tx.all(sql, values![]).await?.into_iter().map(|mut row| row.take("found")).collect()
    });
    found.unwrap()
}

async fn count(running: &Running, of: &str) -> i64 {
    let found: Result<i64, Failure> = in_read!(&running.host.store, tx => {
        tx.get(&format!("SELECT CAST(count(*) AS bigint) AS found FROM {of}"), values![]).await?.unwrap().take("found")
    });
    found.unwrap()
}

async fn maintained(running: &Running) {
    Maintenance::new(running.host.clone(), running.releases.clone()).unwrap().round().await.unwrap();
}

async fn started(options: Options) -> Running {
    Running::start(options).await.unwrap_or_else(|refusal| panic!("{refusal}"))
}

fn outcome(code: &str) -> Outcome {
    Outcome { code: code.into(), message: "It did not work.".into(), detail: Some("exit code 1".into()) }
}

fn application() -> telo_agent_protocol::ApplicationContract {
    let need = |path: &str, module: &str, kind: &str, parameters: Value, fields: Value| json!({ "path": path, "type": { "module": module, "name": kind }, "parameters": parameters, "optional": false, "required": true, "fields": fields });
    contract(
        json!({
            "variables": [{ "name": "region", "env": "REGION", "required": true, "schema": { "type": "string" } }],
            "secrets": [{ "name": "key", "env": "API_KEY", "required": true, "schema": { "type": "string" } }],
            "ports": [{ "name": "http", "env": "PORT", "default": 3000, "protocol": "http", "transport": "tcp", "exposure": "network" }],
        }),
        json!({
            "needs": [
                need("site", "Telo", "PublicUrl", json!({ "port": "http", "primary": true, "customDomains": true }), json!({ "url": { "env": "TELO_NEED_SITE__URL", "required": true } })),
                need("admin", "Telo", "PublicUrl", json!({ "port": "http" }), json!({ "url": { "env": "TELO_NEED_ADMIN__URL", "required": true } })),
                need("db", "Sql", "Access", json!({}), json!({ "url": { "env": "DB_URL", "required": true, "sensitive": true } })),
            ],
            "applications": [],
        }),
    )
}

#[tokio::test]
async fn an_agent_is_sent_what_a_deployment_takes_with_its_values_sealed() {
    for database in [None, postgres().await] {
        let running = started(Options::on(database)).await;
        let mut of = Stepped::start(&running, FakeAgentOptions::default()).await;
        of.agent.script().lock().unwrap().contract = application();
        let first = of.deploy("one").await;
        assert_eq!(
            (&first["error"]["code"], first["spec"]["needsReport"]["needs"].is_array()),
            (&json!("inputs_missing"), true)
        );
        assert_eq!(first["error"]["detail"], "not set: REGION, API_KEY, db url");
        let path = format!("environments/{}", of.of.environment);
        of.variables(json!({ "set": { "REGION": { "value": "eu" }, "API_KEY": { "value": "a-secret-key" }, "EXTRA": { "value": "x" } } })).await;
        let need = json!({ "values": { "url": "postgres://u:p@db/x" } });
        of.admin.json(Method::PUT, &format!("{path}/needs/db"), &[], need).await.ok();
        let over = of.deploy("one").await;
        assert_eq!(text(&over, "status"), "healthy", "{over}");
        let environment = of.environment().await;
        let label = text(&environment, "label");
        let site = format!("https://{label}.machine.example.com");
        assert_eq!(
            (&environment["url"], &environment["health"], &environment["configurationChanged"]),
            (&json!(site), &json!("healthy"), &Value::Null)
        );
        assert_eq!(over["spec"]["ports"], json!([{ "name": "http", "env": "PORT", "port": 3000, "protocol": "tcp" }]));
        assert_eq!(over["runtime"]["artifacts"][0]["reference"], "docker.io/telorun/node:0.150.0-slim");

        let sent = of.present();
        let deployment = sent.deployment.as_ref().unwrap();
        assert_eq!((deployment.main_port.as_deref(), deployment.entry.as_str()), (Some("http"), "app/telo.yaml"));
        assert_eq!(
            (sent.names.label.as_str(), sent.names.app.as_str(), sent.hold_seconds),
            (label.as_str(), "shop", 30)
        );
        let source = |name: &str| deployment.environment.iter().find(|one| one.name == name).map(|one| &one.source);
        assert!(matches!(source("PORT"), Some(VariableSource::Port(port)) if port.port == "http"));
        assert!(matches!(source("TELO_NEED_SITE__URL"), Some(VariableSource::Value(value)) if value.value == site));
        for name in ["REGION", "API_KEY", "EXTRA", "DB_URL", "TELO_HOST_SECRET_SEED"] {
            assert_eq!(source(name), Some(&VariableSource::Sealed), "{name}");
        }
        let hosts: Vec<String> = sent.routes.iter().map(|route| format!("{:?}", route.at)).collect();
        assert!(hosts[0].contains(&label) && hosts[1].contains(&format!("{label}--admin.")), "{hosts:?}");
        let inputs = of.agent.opened_inputs(&of.of.environment).unwrap().unwrap();
        let of_input =
            |name: &str| inputs.values.get(name).map(|input| (input.value.to_string(), input.secret)).unwrap();
        assert_eq!(of_input("REGION"), ("eu".to_owned(), false));
        assert_eq!(of_input("API_KEY"), ("a-secret-key".to_owned(), true));
        assert_eq!(of_input("DB_URL"), ("postgres://u:p@db/x".to_owned(), true));
        assert_eq!(of_input("TELO_HOST_SECRET_SEED").0.len(), 43);

        // Nothing changed, so nothing is sent: the envelope is the one that was sent.
        let (generation, before) = (sent.generation, sent.clone());
        of.admin
            .json(Method::PATCH, &format!("{path}/variables"), &[], json!({ "set": { "EXTRA": { "value": "y" } } }))
            .await
            .ok();
        of.catch_up().await;
        assert_eq!((of.present().generation, of.present() == &before), (generation, true));
        assert_eq!(of.environment().await["configurationChanged"]["variables"], json!(["EXTRA"]));
    }
}

#[tokio::test]
async fn an_operation_repeats_what_it_says_and_promoting_copies_no_value() {
    let running = started(Options::default()).await;
    let of = Deploying::start(&running).await;
    let path = format!("environments/{}", of.of.environment);
    let variables = |environment: String, body: Value| {
        let admin = of.admin.clone();
        async move { admin.json(Method::PATCH, &format!("environments/{environment}/variables"), &[], body).await.ok() }
    };
    variables(
        of.of.environment.clone(),
        json!({ "set": { "A": { "value": "1" }, "S": { "value": "first", "secret": true } } }),
    )
    .await;
    let one = of.settled(&of.deploy("one").await).await;
    variables(of.of.environment.clone(), json!({ "set": { "A": { "value": "2" } } })).await;
    let two = of.settled(&of.deploy("two").await).await;
    let value = |deployment: &Value, name: &str| {
        let variables = deployment["spec"]["variables"].as_array().unwrap();
        variables.iter().find(|one| one["name"] == name).map(|one| one["value"].clone())
    };
    assert_eq!(value(&two, "A"), Some(json!("2")));
    variables(of.of.environment.clone(), json!({ "set": { "A": { "value": "3" } } })).await;

    let restarted = of.settled(&of.operation(&of.of.environment, "restart", json!({})).await).await;
    assert_eq!((text(&restarted, "trigger"), value(&restarted, "A")), ("restart".into(), Some(json!("2"))));
    let back =
        of.settled(&of.operation(&of.of.environment, "rollback", json!({ "deploymentId": one["id"] })).await).await;
    assert_eq!(
        (&back["version"], &back["sourceDeploymentId"], value(&back, "A")),
        (&one["version"], &one["id"], Some(json!("1")))
    );
    assert_eq!(back["spec"]["closure"], one["spec"]["closure"]);
    let again = of.settled(&of.operation(&of.of.environment, "redeploy", json!({})).await).await;
    assert_eq!((&again["version"], value(&again, "A")), (&one["version"], Some(json!("3"))));

    // Another stage, with values of its own.
    let stage = of.admin.post(&format!("projects/{}/stages", of.of.project), json!({ "name": "Live" })).await.ok();
    let found = of.admin.get(&format!("lookup?project=acme&app=shop&stage={}", text(&stage, "id"))).await.ok();
    let live = text(&found["environment"], "id");
    variables(live.clone(), json!({ "set": { "LIVE": { "value": "yes" } } })).await;
    let body = json!({ "sourceEnvironmentId": of.of.environment, "sourceDeploymentId": again["id"] });
    let promoted = of.settled(&of.operation(&live, "promote", body.clone()).await).await;
    assert_eq!(
        (&promoted["version"], &promoted["runtime"], &promoted["spec"]["closure"]),
        (&again["version"], &again["runtime"], &again["spec"]["closure"])
    );
    let names: Vec<&str> =
        promoted["spec"]["variables"].as_array().unwrap().iter().map(|one| one["name"].as_str().unwrap()).collect();
    assert_eq!(names, ["LIVE"]);
    released(&running.host.store, "0.151.0").await;
    let mut newer = body;
    newer["runtime"] = json!({ "telo": "0.151.0" });
    let newer = of.settled(&of.operation(&live, "promote", newer).await).await;
    assert_eq!((&newer["version"], text(&newer["runtime"], "telo")), (&again["version"], "0.151.0".to_owned()));
    assert_ne!(newer["spec"]["closure"], promoted["spec"]["closure"]);

    // What leaked is gone from every recorded deployment.
    variables(of.of.environment.clone(), json!({ "unset": ["S"], "eraseRecorded": ["S"] })).await;
    for (what, body) in [("restart", json!({})), ("rollback", json!({ "deploymentId": two["id"] }))] {
        let refused = of.operated(&of.of.environment, what, body).await;
        assert_eq!(
            (refused.refused(), &refused.body["names"]),
            ((409, "recorded_value_erased"), &json!(["S"])),
            "{what}"
        );
    }
    let redeployed =
        of.settled(&of.operation(&of.of.environment, "redeploy", json!({ "deploymentId": two["id"] })).await).await;
    assert_eq!((text(&redeployed, "status"), value(&redeployed, "S")), ("healthy".into(), None));
    assert_eq!(of.admin.get(&path).await.ok()["currentDeploymentId"], redeployed["id"]);
}

#[tokio::test]
async fn one_deployment_runs_and_a_newer_one_replaces_the_queued_one() {
    let running = started(Options::default()).await;
    let of = Deploying::start(&running).await;
    of.agent.set(|script| script.deployments = Scripted::Waits);
    let status = |deployment: &Value| {
        let (admin, path) = (of.admin.clone(), format!("deployments/{}", text(deployment, "id")));
        async move { text(&admin.get(&path).await.ok(), "status") }
    };
    let one = of.deploy("one").await;
    eventually("the first progresses", || async { status(&one).await == "progressing" }).await;
    let two = of.deploy("two").await;
    let three = of.deploy("three").await;
    assert_eq!((status(&two).await, status(&three).await), ("superseded".into(), "queued".into()));
    let refused = of.admin.post(&format!("deployments/{}/cancel", text(&one, "id")), json!({})).await;
    assert_eq!(
        (refused.refused(), &refused.body["deploymentStatus"]),
        ((409, "deployment_not_cancelable"), &json!("progressing"))
    );
    let canceled = of.admin.post(&format!("deployments/{}/cancel", text(&three, "id")), json!({})).await.ok();
    assert_eq!(text(&canceled, "status"), "canceled");
    let four = of.deploy("four").await;
    of.agent.set(|script| script.deployments = Scripted::Succeeds);
    assert_eq!(text(&of.settled(&one).await, "status"), "healthy");
    assert_eq!(text(&of.settled(&four).await, "status"), "healthy");
    assert_eq!(of.environment().await["currentDeploymentId"], four["id"]);
}

#[tokio::test]
async fn a_failed_deployment_changes_nothing_that_serves() {
    let running = started(Options::default()).await;
    let mut of = Stepped::start(&running, FakeAgentOptions::default()).await;
    let one = of.deploy("one").await;
    let script = of.agent.script();
    script.lock().unwrap().deployments = Scripted::Fails(outcome("rollout_failed"));
    let two = of.deploy("two").await;
    assert_eq!(
        (text(&two, "status"), &two["error"]["code"], &two["error"]["detail"]),
        ("failed".into(), &json!("rollout_failed"), &json!("exit code 1"))
    );
    let environment = of.environment().await;
    assert_eq!((&environment["currentDeploymentId"], &environment["latestDeploymentId"]), (&one["id"], &two["id"]));
    // What serves is wanted again.
    assert_eq!(of.present().deployment.as_ref().unwrap().id, text(&one, "id"));

    script.lock().unwrap().preparations = Scripted::Fails(outcome("preparation_failed"));
    let three = of.deploy("three").await;
    assert_eq!((text(&three, "status"), &three["error"]["code"]), ("failed".into(), &json!("preparation_failed")));
    script.lock().unwrap().preparations = Scripted::Succeeds;
    script.lock().unwrap().deployments = Scripted::Succeeds;
    assert_eq!(text(&of.deploy("three").await, "status"), "healthy");
    // The version before the current one is kept on the machine.
    let retained: Vec<&str> = of.present().retained.iter().map(|one| one.deployment_id.as_str()).collect();
    assert_eq!(retained, [text(&one, "id")]);
}

#[tokio::test]
async fn killed_at_every_step_a_deployment_has_one_effect() {
    // Where a whole deployment passes, and how often.
    let passed: Arc<Mutex<Vec<&'static str>>> = Arc::default();
    let noted = passed.clone();
    let faults = Faults::stopping_where(move |at| {
        noted.lock().unwrap().push(at);
        false
    });
    let running = started(Options { faults, ..Options::default() }).await;
    let mut facts = FakeAgentOptions::default();
    facts.facts.storage_offerings = support::storage();
    let of = Deploying::with(&running, facts).await;
    of.agent.set(|script| script.contract = with_directory());
    assert_eq!(text(&of.settled(&of.deploy("one").await).await, "status"), "healthy");
    drop(of);
    running.killed().await;
    let mut points: BTreeMap<&'static str, usize> = BTreeMap::new();
    for point in passed.lock().unwrap().iter() {
        *points.entry(point).or_default() += 1;
    }
    assert!(points.len() >= 8, "{points:?}");
    let mut stopped = 0;
    for (point, times) in points {
        // A point that is passed again and again is the same after its first few passes.
        for nth in 1..=times.min(10) {
            killed_at(point, nth).await;
            stopped += 1;
        }
    }
    println!("{stopped} points");
}

fn with_directory() -> telo_agent_protocol::ApplicationContract {
    let need = json!({ "path": "data", "type": { "module": "Telo", "name": "DurableDirectory" }, "parameters": { "size": "1Gi", "access": "single-writer" }, "fields": { "path": { "env": "TELO_NEED_DATA__PATH" } } });
    contract(json!({}), json!({ "needs": [need], "applications": [] }))
}

async fn killed_at(point: &'static str, nth: usize) {
    let (seen, dead) = (Arc::new(AtomicUsize::new(0)), Arc::new(AtomicBool::new(false)));
    let of_faults = dead.clone();
    let faults = Faults::stopping_where(move |at| {
        // Dead from there on.
        if at == point && seen.fetch_add(1, Ordering::SeqCst) + 1 == nth {
            of_faults.store(true, Ordering::SeqCst);
        }
        of_faults.load(Ordering::SeqCst)
    });
    let state = support::state_dir();
    let options = |faults, port, ahead| Options {
        state: Some(state.path().to_owned()),
        faults,
        port,
        ahead,
        ..Options::default()
    };
    let running = started(options(faults, None, 0)).await;
    let port = running.address.rsplit(':').next().unwrap().parse().unwrap();
    let mut facts = FakeAgentOptions::default();
    facts.facts.storage_offerings = support::storage();
    let of = Deploying::with(&running, facts).await;
    of.agent.set(|script| script.contract = with_directory());
    let made = of.deploy("one").await;
    for _ in 0..200 {
        if dead.load(Ordering::SeqCst) {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    let at_death = rows(&running, "SELECT status AS found FROM deployment_events ORDER BY seq").await;
    running.killed().await;
    // Past what a replica that is gone had claimed.
    let running = started(options(Faults::default(), Some(port), 2 * MINUTE)).await;
    let over = settled(&of.admin, &text(&made, "id")).await;
    assert_eq!(text(&over, "status"), "healthy", "killed at {point} {nth}: {over}");
    let mut statuses = rows(&running, "SELECT status AS found FROM deployment_events ORDER BY seq").await;
    // The machine goes on while nobody takes its reports, and the next one taken says where it is by then.
    if at_death.last().is_some_and(|last| last == "applying") && !statuses.contains(&"progressing".to_owned()) {
        statuses.insert(4, "progressing".to_owned());
    }
    assert_eq!(
        statuses,
        ["queued", "resolving", "preparing", "applying", "progressing", "healthy"],
        "killed at {point} {nth}"
    );
    for (of, expected) in
        [("deployments", 1), ("closures", 1), ("volumes", 1), ("preparations", 0), ("deployment_seals", 1)]
    {
        assert_eq!(count(&running, of).await, expected, "{of}, killed at {point} {nth}");
    }
    assert_eq!(of.environment().await["currentDeploymentId"], made["id"]);
    // What an upload that was cut off left is known garbage, and nothing else is there.
    let kept =
        count(&running, "closures").await + count(&running, "archives").await + count(&running, "blob_garbage").await;
    assert!(support::files(&state.path().join("blobs")) as i64 <= kept, "killed at {point} {nth}");
    drop(of);
    running.killed().await;
}

#[tokio::test]
async fn two_replicas_take_one_deployment_through_once() {
    let Some(database) = postgres().await else { return };
    let blobs = support::state_dir();
    let options = || {
        let mut options = Options::on(Some(database.clone()));
        options.variables.push(("TELO_CONTROL_PLANE_BLOB_URL", format!("file://{}", blobs.path().display())));
        options
    };
    let one = started(options()).await;
    let address = one.address.clone();
    let mut second = options();
    second.variables.push(("TELO_CONTROL_PLANE_PUBLIC_URL", address));
    let two = started(second).await;
    let of = Deploying::start(&one).await;
    for content in ["one", "two", "three", "four"] {
        let over = of.settled(&of.deploy(content).await).await;
        assert_eq!(text(&over, "status"), "healthy");
    }
    let statuses = rows(&two, "SELECT status AS found FROM deployment_events ORDER BY deployment_id, seq").await;
    assert_eq!(statuses.len(), 24, "{statuses:?}");
    assert_eq!((count(&two, "closures").await, count(&two, "preparations").await), (4, 0));
}

#[tokio::test]
async fn what_runs_is_scaled_suspended_and_resumed_in_place() {
    let running = started(Options::default()).await;
    let of = Deploying::start(&running).await;
    let one = of.settled(&of.deploy("one").await).await;
    let path = format!("environments/{}", of.of.environment);
    let scaled = of.admin.post(&format!("{path}/scale"), json!({ "replicas": 3 })).await.ok();
    assert_eq!((&scaled["replicas"], text(&scaled, "scaleStatus")), (&json!(3), "pending".into()));
    eventually("three are ready", || async {
        let now = of.environment().await;
        now["readyReplicas"] == 3 && now["scaleStatus"] == "applied"
    })
    .await;
    let refused = of.admin.post(&format!("{path}/scale"), json!({ "replicas": 100 })).await;
    assert_eq!(refused.refused(), (409, "capacity_exceeded"));
    assert_eq!(of.admin.post(&format!("{path}/suspend"), json!({})).await.ok()["suspended"], true);
    eventually("none is ready", || async { of.environment().await["readyReplicas"] == 0 }).await;
    let refused = of.operated(&of.of.environment, "restart", json!({})).await;
    assert_eq!(refused.refused(), (409, "environment_suspended"));
    of.admin.post(&format!("{path}/resume"), json!({})).await.ok();
    eventually("they are back", || async { of.environment().await["readyReplicas"] == 3 }).await;
    assert_eq!((&of.environment().await["latestDeploymentId"], count(&running, "deployments").await), (&one["id"], 1));
    // With its closure gone there is nothing left to start.
    of.admin.post(&format!("{path}/suspend"), json!({})).await.ok();
    let dropped: Result<u64, Failure> =
        in_write!(&running.host.store, tx => tx.run("DELETE FROM closures", values![]).await);
    dropped.unwrap();
    let resumed = of.admin.post(&format!("{path}/resume"), json!({})).await.ok();
    let made = settled(&of.admin, &text(&resumed, "latestDeploymentId")).await;
    assert_eq!(
        (text(&made, "trigger"), text(&made, "status"), &made["sourceDeploymentId"]),
        ("resume".into(), "healthy".into(), &one["id"])
    );
}

#[tokio::test]
async fn an_environment_its_user_closed_stays_closed_and_opens_only_by_a_deployment() {
    let state = support::state_dir();
    let options = |port| Options { state: Some(state.path().to_owned()), port, ..Options::default() };
    let running = started(options(None)).await;
    let port: u16 = running.address.rsplit(':').next().unwrap().parse().unwrap();
    let agent = FakeAgentOptions { features: vec!["desktopHost".into()], ..FakeAgentOptions::default() };
    let mut of = Stepped::start(&running, agent).await;
    let one = of.deploy("one").await;
    let path = format!("environments/{}", of.of.environment);
    let closed = |environment: &Value| (environment["suspended"].clone(), environment["suspendedReason"].clone());
    let close = |of: &mut Stepped| {
        of.agent.close(&of.of.environment).unwrap();
    };

    // Its app ended by itself: wanted is made to agree, and the agent told nothing to undo.
    close(&mut of);
    of.catch_up().await;
    of.catch_up().await;
    assert_eq!(closed(&of.environment().await), (json!(true), json!("finished")));
    assert!(of.present().suspended);

    // Neither a restart of the control plane nor an unrelated change opens it.
    running.killed().await;
    let running = started(options(Some(port))).await;
    of.host = Arc::downgrade(&running.host);
    of.admin.post(&format!("{path}/scale"), json!({ "replicas": 2 })).await.ok();
    of.catch_up().await;
    assert_eq!(closed(&of.environment().await), (json!(true), json!("finished")));

    // Resume is another deployment of what was served, which the agent opens.
    let resumed = of.admin.post(&format!("{path}/resume"), json!({})).await.ok();
    assert_eq!(closed(&resumed), (json!(false), Value::Null));
    let made = of.settle(&json!({ "id": resumed["latestDeploymentId"] })).await;
    assert_eq!(
        (text(&made, "trigger"), text(&made, "status"), &made["sourceDeploymentId"]),
        ("resume".into(), "healthy".into(), &one["id"])
    );
    assert_eq!(count(&running, "deployments").await, 2);
    assert_eq!(of.present().deployment.as_ref().unwrap().id, text(&made, "id"));
    assert!(!of.present().suspended);

    // A new version deployed meanwhile is accepted, opens, and ends the suspension with it.
    close(&mut of);
    of.catch_up().await;
    of.catch_up().await;
    assert_eq!(closed(&of.environment().await), (json!(true), json!("finished")));
    let two = of.deploy("two").await;
    assert_eq!((text(&two, "trigger"), text(&two, "status")), ("deploy".into(), "healthy".into()));
    assert_eq!(closed(&of.environment().await), (json!(false), Value::Null));

    // Asked to suspend, it is refused deployments as any suspended one is.
    close(&mut of);
    of.catch_up().await;
    of.catch_up().await;
    let suspended = of.admin.post(&format!("{path}/suspend"), json!({})).await.ok();
    assert_eq!(closed(&suspended), (json!(true), json!("requested")));
    let key = telo_control_plane::random::random_hex().unwrap();
    let refused = of.admin.json(Method::POST, &format!("{path}/restart"), &[("idempotency-key", &key)], json!({})).await;
    assert_eq!(refused.refused(), (409, "environment_suspended"));
}

#[tokio::test]
async fn nobody_to_prepare_or_to_run_it_is_said() {
    let running = started(Options::default()).await;
    let of = Deploying::start(&running).await;
    let target = of.agent.target.clone();
    let version = of.admin.get(&format!("targets/{target}")).await.ok()["version"].to_string();
    let path = format!("targets/{target}");
    of.admin.json(Method::PATCH, &path, &[("if-match", &format!("\"{version}\""))], json!({ "grants": [] })).await.ok();
    let over = of.settled(&of.deploy("one").await).await;
    assert_eq!(over["error"]["code"], "preparer_missing");
    let over = {
        let shop = support::archive("Shop", b"one");
        let body = json!({ "version": { "type": "archive", "digest": shop.digest }, "runtime": { "telo": "0.199.0" } });
        of.settled(&of.operation(&of.of.environment, "deployments", body).await).await
    };
    assert_eq!(over["error"]["code"], "telo_release_unavailable");
    let version = of.admin.get(&path).await.ok()["version"].to_string();
    of.admin
        .json(Method::PATCH, &path, &[("if-match", &format!("\"{version}\""))], json!({ "grants": ["prepare"] }))
        .await
        .ok();
    assert_eq!(text(&of.settled(&of.deploy("one").await).await, "status"), "healthy");
    of.admin.delete(&format!("{path}/agent")).await;
    let made = of.deploy("two").await;
    eventually("it waits for an agent", || async {
        text(&of.admin.get(&format!("deployments/{}", text(&made, "id"))).await.ok(), "status") == "preparing"
            || of.admin.get(&format!("deployments/{}", text(&made, "id"))).await.ok()["error"]["code"]
                == "preparer_missing"
    })
    .await;
    running.forward(10 * MINUTE);
    let over = of.settled(&made).await;
    assert_eq!(over["error"]["code"], "preparer_missing");
}

#[tokio::test]
async fn a_target_that_stops_answering_fails_what_it_was_given() {
    let running = started(Options::default()).await;
    let mut of = Stepped::start(&running, FakeAgentOptions::default()).await;
    let one = of.deploy("one").await;
    of.agent.script().lock().unwrap().deployments = Scripted::Waits;
    let made = {
        let shop = support::archive("Shop", b"two");
        of.admin.put_archive(&of.of.project, &shop.digest, shop.bytes).await.ok();
        let body = json!({ "version": { "type": "archive", "digest": shop.digest } });
        of.operate("deployments", body).await
    };
    let path = format!("deployments/{}", text(&made, "id"));
    for _ in 0..100 {
        of.catch_up().await;
        if text(&of.admin.get(&path).await.ok(), "status") == "progressing" {
            break;
        }
    }
    running.forward(20 * MINUTE);
    let over = settled(&of.admin, &text(&made, "id")).await;
    assert_eq!(over["error"]["code"], "target_unreachable", "{over}");
    of.catch_up().await;
    assert_eq!(of.present().deployment.as_ref().unwrap().id, text(&one, "id"));
}

#[tokio::test]
async fn a_purged_environment_leaves_nothing() {
    for database in [None, postgres().await] {
        let running = started(Options::on(database)).await;
        let mut facts = FakeAgentOptions::default();
        facts.facts.storage_offerings = support::storage();
        let of = Deploying::with(&running, facts).await;
        of.agent.set(|script| script.contract = with_directory());
        let path = format!("environments/{}", of.of.environment);
        let body = json!({ "set": { "S": { "value": "x", "secret": true } } });
        of.admin.json(Method::PATCH, &format!("{path}/variables"), &[], body).await.ok();
        assert_eq!(text(&of.settled(&of.deploy("one").await).await, "status"), "healthy");
        of.settled(&of.deploy("two").await).await;
        assert_eq!(count(&running, "volumes").await, 1);
        let keys = count(&running, "data_keys").await;
        of.admin.delete(&format!("{path}?purge=true")).await.ok();
        for table in [
            "environments",
            "deployments",
            "deployment_variables",
            "deployment_events",
            "deployment_seals",
            "variables",
            "volumes",
            "closures",
            "archives",
            "environment_observations",
        ] {
            assert_eq!(count(&running, table).await, 0, "{table}");
        }
        assert_eq!(count(&running, "data_keys").await, keys - 1);
        // The target is told, until its agent says it is gone.
        eventually("the machine's is gone", || async {
            count(&running, "desired_items WHERE kind IN ('environment', 'volume')").await == 0
        })
        .await;
        maintained(&running).await;
        assert_eq!((support::files(&running.state.join("blobs")), count(&running, "blob_garbage").await), (0, 0));
    }
}

#[tokio::test]
async fn what_was_deleted_stops_and_comes_back_suspended_with_what_it_held() {
    let running = started(Options::default()).await;
    let mut facts = FakeAgentOptions::default();
    facts.facts.storage_offerings = support::storage();
    let of = Deploying::with(&running, facts).await;
    of.agent.set(|script| script.contract = with_directory());
    let one = of.settled(&of.deploy("one").await).await;
    let path = format!("environments/{}", of.of.environment);
    of.admin.delete(&path).await.ok();
    eventually("it is gone from the machine", || async {
        count(&running, "desired_items WHERE kind = 'environment'").await == 0
    })
    .await;
    assert_eq!(count(&running, "volumes").await, 1);
    let back = of.admin.post(&format!("{path}/restore"), json!({})).await.ok();
    assert_eq!((&back["suspended"], &back["currentDeploymentId"]), (&json!(true), &one["id"]));
    of.admin.post(&format!("{path}/resume"), json!({})).await.ok();
    eventually("it serves again", || async { of.environment().await["readyReplicas"] == 1 }).await;
    assert_eq!(count(&running, "deployments").await, 1);
}

#[tokio::test]
async fn versions_are_kept_while_they_serve_and_the_newest_of_the_others() {
    let running = started(Options::default()).await;
    let of = Deploying::start(&running).await;
    let mut ids = Vec::new();
    for content in ["one", "two", "three"] {
        ids.push(text(&of.settled(&of.deploy(content).await).await, "id"));
    }
    of.agent.set(|script| script.deployments = Scripted::Fails(outcome("rollout_failed")));
    let failed = of.settled(&of.deploy("failed").await).await;
    of.agent.set(|script| script.deployments = Scripted::Succeeds);
    maintained(&running).await;
    let kept = rows(&running, "SELECT id AS found FROM deployments WHERE version_kept = 1 ORDER BY sequence").await;
    assert_eq!(kept, ids);
    running.forward(2 * telo_control_plane::bounds::DAY);
    maintained(&running).await;
    assert_eq!((count(&running, "archives").await, count(&running, "closures").await), (3, 3));
    let refused = of.operated(&of.of.environment, "redeploy", json!({ "deploymentId": failed["id"] })).await;
    assert_eq!(refused.refused(), (422, "version_unavailable"));
    // Beyond the budget the optional ones go, the current and the one before it never.
    let huge: Result<u64, Failure> = in_write!(&running.host.store, tx => {
        tx.run("UPDATE closures SET bytes = ?", values![telo_control_plane::bounds::KEPT_VERSIONS_BYTES + 1]).await
    });
    huge.unwrap();
    maintained(&running).await;
    let kept = rows(&running, "SELECT id AS found FROM deployments WHERE version_kept = 1 ORDER BY sequence").await;
    assert_eq!(kept, ids[1..]);
    assert_eq!((count(&running, "archives").await, count(&running, "closures").await), (2, 2));
}

#[tokio::test]
async fn a_machine_s_limits_cap_its_target_and_what_it_is_asked() {
    let running = started(Options::default()).await;
    let mut small = telo_agent_protocol::fake_agent::FakeAgentOptions::default();
    let facts = &mut small.facts;
    let schema = json!({ "type": "object", "properties": { "preparation": { "type": "object", "properties": { "memoryMiB": { "type": "integer" } } } } });
    facts.driver.settings_schema = schema.as_object().cloned();
    facts.capacity.instance = serde_json::from_value(json!({ "cpuMillicores": 1500, "memoryMiB": 2048 })).unwrap();
    facts.limits = Some(serde_json::from_value(json!({ "preparation": { "memoryMiB": 1024 }, "grants": [] })).unwrap());
    // Its target was given the grant before its machine said it honours none.
    let of = Deploying::with(&running, small).await;
    let path = format!("targets/{}", of.agent.target);
    let patch = |body: Value| {
        let (admin, path) = (of.admin.clone(), path.clone());
        async move {
            let version = admin.get(&path).await.ok()["version"].to_string();
            admin.json(Method::PATCH, &path, &[("if-match", &format!("\"{version}\""))], body).await
        }
    };
    let above = patch(json!({ "settings": { "preparation": { "memoryMiB": 2048 } } })).await;
    assert_eq!((above.refused(), &above.body["errors"][0]["pointer"]), ((422, "validation_failed"), &json!("/body/settings/preparation/memoryMiB")));
    patch(json!({ "settings": { "preparation": { "memoryMiB": 1024 } } })).await.ok();
    let granted = patch(json!({ "grants": ["prepare"] })).await;
    assert_eq!((granted.refused(), &granted.body["errors"][0]["pointer"]), ((422, "validation_failed"), &json!("/body/grants/0")));
    // What one environment may ask for is what one instance may be given; the target's capacity is all.
    let environment = of.environment().await;
    assert_eq!((&environment["limits"]["cpuMillicores"]["max"], &environment["limits"]["memoryMiB"]["max"]), (&json!(1500), &json!(2048)));
    assert_eq!(of.admin.get(&path).await.ok()["capacity"]["cpuMillicores"], 4000);
    // Nobody is asked to prepare where the grant is not honoured, and another machine is.
    assert_eq!(of.settled(&of.deploy("one").await).await["error"]["code"], "preparer_missing");
    let big = support::enrolled_agent(&of.admin, "big", Default::default()).await;
    let _big = support::Working::start(big);
    assert_eq!(text(&of.settled(&of.deploy("one").await).await, "status"), "healthy");
}

/// Saves values past what one environment may hold: that bound is set aside between writes, since the engine holds
/// a deployment to what the store holds, however it came to.
async fn write(running: &Running, of: &Stepped, values: Vec<(String, String)>) {
    for batch in values.chunks(7) {
        let set: serde_json::Map<String, Value> =
            batch.iter().map(|(name, value)| (name.clone(), json!({ "value": value }))).collect();
        of.variables(json!({ "set": set })).await;
        let reset: Result<u64, Failure> =
            in_write!(&running.host.store, tx => tx.run("UPDATE variables SET bytes = 0", values![]).await);
        reset.unwrap();
    }
}

#[tokio::test]
async fn a_deployment_one_byte_longer_than_a_target_is_sent_fails_and_publishes_nothing() {
    use telo_control_plane::bounds::VALUE_BYTES;
    use telo_agent_protocol::bounds::DEPLOYMENT_BYTES;
    use telo_agent_protocol::EnvironmentVariable;
    let running = started(Options::default()).await;
    let mut of = Stepped::start(&running, FakeAgentOptions::default()).await;
    write(&running, &of, vec![("FIRST".to_owned(), "v".to_owned())]).await;
    let one = of.deploy("one").await;
    assert_eq!(text(&one, "status"), "healthy", "{one}");
    let sent = of.present().deployment.clone().unwrap();
    let generation = of.present().generation;
    // As it was sent: what is sealed, and the rest; one more value adds its entry to each.
    let ciphertext = sent.inputs.as_ref().unwrap().ciphertext.len();
    let (rest, plaintext) = (serde_json::to_vec(&sent).unwrap().len() - ciphertext, ciphertext * 3 / 4 - 16);
    let sealed = |plain: usize| (4 * (plain + 16)).div_ceil(3);
    let entry = |name: &str| {
        let variable = EnvironmentVariable { name: name.into(), source: VariableSource::Sealed, need: None };
        serde_json::to_vec(&variable).unwrap().len() + 1
    };
    let member = |name: &str, value: usize| {
        serde_json::to_vec(&json!({ name: { "value": "v".repeat(value), "secret": false } })).unwrap().len() - 1
    };
    let wanted = DEPLOYMENT_BYTES + 1;
    let (mut rest, mut plaintext, mut added) = (rest, plaintext, Vec::new());
    while rest + sealed(plaintext) + 2 * VALUE_BYTES < wanted {
        let name = format!("G{:03}", added.len());
        (rest, plaintext) = (rest + entry(&name), plaintext + member(&name, VALUE_BYTES));
        added.push((name, VALUE_BYTES));
    }
    let last = (4..12)
        .map(|length| "H".repeat(length))
        .find_map(|name| {
            (0..=VALUE_BYTES)
                .find(|value| rest + entry(&name) + sealed(plaintext + member(&name, *value)) == wanted)
                .map(|value| (name, value))
        })
        .expect("no value makes the deployment one byte too long");
    added.push(last);
    write(&running, &of, added.into_iter().map(|(name, length)| (name, "v".repeat(length))).collect()).await;

    let two = of.deploy("two").await;
    assert_eq!((text(&two, "status"), &two["error"]["code"]), ("failed".into(), &json!("capacity_exceeded")), "{two}");
    let detail = text(&two["error"], "detail");
    assert!(detail.ends_with(&format!(": / must hold at most {DEPLOYMENT_BYTES} bytes of JSON")), "{detail}");
    // Nothing of it was sent: what serves is wanted as it was.
    assert_eq!(
        (of.present().generation, &of.present().deployment.as_ref().unwrap().id),
        (generation, &text(&one, "id"))
    );
}

#[tokio::test]
async fn a_deployment_whose_sealed_values_are_past_their_bound_fails_and_its_agent_reads_on() {
    use telo_control_plane::bounds::VALUE_BYTES;
    use telo_agent_protocol::bounds::{CIPHERTEXT_CHARACTERS, DEPLOYMENT_BYTES};
    let running = started(Options::default()).await;
    let mut of = Stepped::start(&running, FakeAgentOptions::default()).await;
    let one = of.deploy("one").await;
    assert_eq!(text(&one, "status"), "healthy", "{one}");
    let generation = of.present().generation;
    // Sealed, these are past what an agent reads of a ciphertext, and the whole is still far within its bound.
    let count = CIPHERTEXT_CHARACTERS * 3 / 4 / VALUE_BYTES + 2;
    let values = (0..count).map(|at| (format!("V{at:03}"), "v".repeat(VALUE_BYTES))).collect();
    write(&running, &of, values).await;
    assert!(count * VALUE_BYTES * 4 / 3 < DEPLOYMENT_BYTES);

    let two = of.deploy("two").await;
    assert_eq!((text(&two, "status"), &two["error"]["code"]), ("failed".into(), &json!("capacity_exceeded")), "{two}");
    let detail = text(&two["error"], "detail");
    assert!(
        detail.contains(&format!("/inputs/ciphertext must hold at most {CIPHERTEXT_CHARACTERS} characters")),
        "{detail}"
    );
    assert_eq!(of.environment().await["currentDeploymentId"], one["id"]);
    // Its agent lists what it is wanted to run from the start, reads all of it, and runs what ran.
    of.agent.restarted().unwrap();
    assert!(of.agent.poll().await.unwrap());
    assert_eq!(
        (of.present().generation, &of.present().deployment.as_ref().unwrap().id),
        (generation, &text(&one, "id"))
    );
    support::every_item_reads(&running).await;
}

#[tokio::test]
async fn an_unreleased_telo_is_refused_where_none_is_run() {
    let running = started(Options::default()).await;
    let of = Deploying::start(&running).await;
    let shop = support::archive("Shop", b"one");
    of.admin
        .put_archive(&of.of.project, &shop.digest, shop.bytes)
        .await
        .ok();
    let body = json!({ "version": { "type": "archive", "digest": shop.digest }, "runtime": { "telo": "0.150.0+unreleased" } });
    let refused = of.operated(&of.of.environment, "deployments", body).await;
    assert_eq!(
        (
            refused.refused(),
            &refused.body["minimum"],
            &refused.body["detail"]
        ),
        (
            (422, "telo_version_unsupported"),
            &Value::Null,
            &json!("This control plane runs no unreleased telo.")
        )
    );
}

/// A registry holding one image, labelled as the runtime image is, for linux/amd64 beside an attestation.
#[cfg(feature = "unreleased-runtime")]
fn runtime_registry(
    without: &[&str],
) -> (
    impl Fn(&str, &str, &str) -> support::Answer + Send + Sync + 'static,
    String,
    String,
) {
    use aws_lc_rs::digest::{digest, SHA256};
    let sha256 = |bytes: &[u8]| {
        format!(
            "sha256:{}",
            telo_control_plane::random::hex(digest(&SHA256, bytes).as_ref())
        )
    };
    let mut labels = json!({
        "run.telo.runtime.kernel": "node", "run.telo.runtime.abi": "node-137",
        "run.telo.runtime.libc": "gnu", "run.telo.deploy.contracts": "1",
    });
    for label in without {
        labels.as_object_mut().unwrap().remove(*label);
    }
    let config = json!({ "os": "linux", "architecture": "amd64", "created": "2026-12-04T10:00:00Z", "config": { "Labels": labels }, "rootfs": { "type": "layers", "diff_ids": [] } }).to_string().into_bytes();
    let manifest = json!({
        "schemaVersion": 2, "mediaType": "application/vnd.oci.image.manifest.v1+json",
        "config": { "mediaType": "application/vnd.oci.image.config.v1+json", "digest": sha256(&config), "size": config.len() },
        "layers": [],
    })
    .to_string()
    .into_bytes();
    let index = json!({
        "schemaVersion": 2, "mediaType": "application/vnd.oci.image.index.v1+json",
        "manifests": [
            { "mediaType": "application/vnd.oci.image.manifest.v1+json", "digest": sha256(&manifest), "size": manifest.len(), "platform": { "os": "linux", "architecture": "amd64" } },
            { "mediaType": "application/vnd.oci.image.manifest.v1+json", "digest": sha256(b"attestation"), "size": 11, "platform": { "os": "unknown", "architecture": "unknown" } },
        ],
    })
    .to_string()
    .into_bytes();
    let (index_digest, manifest_digest) = (sha256(&index), sha256(&manifest));
    let (of_index, of_manifest) = (index_digest.clone(), manifest_digest.clone());
    let config_digest = sha256(&config);
    let answer = move |_: &str, target: &str, _: &str| -> support::Answer {
        let typed = |media: &str, digest: &str, body: &[u8]| {
            (
                200,
                vec![
                    ("content-type", media.to_owned()),
                    ("docker-content-digest", digest.to_owned()),
                ],
                body.to_vec(),
            )
        };
        match target {
            "/v2/telo/node/manifests/dev" => {
                typed("application/vnd.oci.image.index.v1+json", &of_index, &index)
            }
            _ if target == format!("/v2/telo/node/manifests/{of_index}") => {
                typed("application/vnd.oci.image.index.v1+json", &of_index, &index)
            }
            _ if target == format!("/v2/telo/node/manifests/{of_manifest}") => typed(
                "application/vnd.oci.image.manifest.v1+json",
                &of_manifest,
                &manifest,
            ),
            _ if target == format!("/v2/telo/node/blobs/{config_digest}") => {
                (200, vec![], config.clone())
            }
            _ => (404, vec![], b"{}".to_vec()),
        }
    };
    (answer, index_digest, manifest_digest)
}

#[cfg(feature = "unreleased-runtime")]
#[tokio::test]
async fn an_unreleased_telo_runs_on_the_image_named_for_it_described_by_its_labels() {
    let (answer, index, platform) = runtime_registry(&[]);
    let registry = support::Fake::start(answer).await;
    let image = format!("127.0.0.1:{}/telo/node:dev", registry.port);
    let mut options = Options::default();
    options
        .variables
        .push(("TELO_CONTROL_PLANE_UNRELEASED_IMAGES", image.clone()));
    let running = started(options).await;
    let of = Deploying::start(&running).await;
    let shop = support::archive("Shop", b"one");
    of.admin
        .put_archive(&of.of.project, &shop.digest, shop.bytes)
        .await
        .ok();
    let body = json!({ "version": { "type": "archive", "digest": shop.digest }, "runtime": { "telo": "0.150.0+unreleased" } });
    let over = of
        .settled(&of.operation(&of.of.environment, "deployments", body).await)
        .await;
    assert_eq!(text(&over, "status"), "healthy", "{over}");
    assert_eq!(
        over["runtime"],
        json!({ "telo": "0.150.0+unreleased", "kernel": "node", "artifacts": [{ "type": "image", "reference": image, "digest": index }] })
    );
    let closure = rows(&running, "SELECT platform_json AS found FROM closures").await;
    let closure: Value = serde_json::from_str(&closure[0]).unwrap();
    assert_eq!(
        closure,
        json!({ "os": "linux", "arch": "amd64", "libc": "gnu", "abi": "node-137" })
    );
    // Nothing of it is a release.
    let versions = of.admin.get("telo-versions").await.ok();
    assert!(
        versions["items"]
            .as_array()
            .unwrap()
            .iter()
            .all(|item| item["version"] != "0.150.0+unreleased"),
        "{versions}"
    );
    assert!(registry
        .asked
        .lock()
        .unwrap()
        .iter()
        .any(|(_, target, _)| target.ends_with(&platform)));
    // A restart repeats the image it was pinned to.
    let restarted = of
        .settled(&of.operation(&of.of.environment, "restart", json!({})).await)
        .await;
    assert_eq!(
        (text(&restarted, "status"), &restarted["runtime"]),
        ("healthy".to_owned(), &over["runtime"])
    );
}

#[cfg(feature = "unreleased-runtime")]
#[tokio::test]
async fn an_unreleased_telo_whose_image_lacks_a_label_is_unobtainable() {
    let (answer, _, _) = runtime_registry(&["run.telo.runtime.abi"]);
    let registry = support::Fake::start(answer).await;
    let mut options = Options::default();
    options.variables.push((
        "TELO_CONTROL_PLANE_UNRELEASED_IMAGES",
        format!("127.0.0.1:{}/telo/node:dev", registry.port),
    ));
    let running = started(options).await;
    let of = Deploying::start(&running).await;
    let shop = support::archive("Shop", b"one");
    of.admin
        .put_archive(&of.of.project, &shop.digest, shop.bytes)
        .await
        .ok();
    let body = json!({ "version": { "type": "archive", "digest": shop.digest }, "runtime": { "telo": "0.150.0+unreleased" } });
    let failed = of
        .settled(&of.operation(&of.of.environment, "deployments", body).await)
        .await;
    assert_eq!(
        (text(&failed, "status"), &failed["error"]["code"]),
        ("failed".into(), &json!("telo_release_unavailable")),
        "{failed}"
    );
    assert!(
        failed["error"]["detail"]
            .as_str()
            .unwrap()
            .contains("run.telo.runtime.abi"),
        "{failed}"
    );
}
