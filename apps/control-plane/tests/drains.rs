//! Draining a target: what runs there moves to another, and nothing new lands there.

mod support;

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};
use support::{enrolled_agent, eventually, text, Client, Deploying, Options, Running, Stepped, Working};
use telo_control_plane::backups::{restore, write_backup};
use telo_control_plane::bounds::{AGENT_CONNECTED, TARGET_GONE_SECONDS, VOLUME_COPY_CONVERGED_SECONDS};
use telo_control_plane::config::Config;
use telo_control_plane::{in_read, values};
use telo_agent_protocol::fake_agent::{FakeAgent, FakeAgentOptions, Scripted};
use telo_agent_protocol::{Outcome, Relation};
use telorun_http_transport::http::Method;

async fn drain(admin: &Client, target: &str, body: Value) -> support::Answered {
    admin.json(Method::PUT, &format!("targets/{target}/drain"), &[], body).await
}

async fn target(admin: &Client, id: &str) -> Value {
    admin.get(&format!("targets/{id}")).await.ok()
}

/// The environments a target lists, by id, with how each one's move stands.
async fn moves(admin: &Client, id: &str) -> Vec<(String, Value)> {
    let page = admin.get(&format!("targets/{id}/environments")).await.ok();
    let items = page["items"].as_array().unwrap();
    items.iter().map(|item| (text(&item["environment"], "id"), item["move"].clone())).collect()
}

/// Whether a target is wanted to run an environment.
async fn holds(running: &Running, target: &str, environment: &str) -> bool {
    let found: Result<bool, telo_control_plane::error::Failure> = in_read!(&running.host.store, tx => {
        let sql = "SELECT 1 AS found FROM desired_items WHERE target_id = ? AND kind = 'environment' AND id = ? \
                   AND listed = 1 AND present = 1";
        tx.exists(sql, values![target, environment]).await
    });
    found.unwrap()
}

/// A control plane deploying to `machine`, an app serving there, and a second target `eu-2`.
async fn two_targets(running: &Running) -> (Deploying, Working) {
    let of = Deploying::start(running).await;
    let one = of.deploy("one").await;
    assert_eq!(text(&of.settled(&one).await, "status"), "healthy");
    let eu = Working::start(enrolled_agent(&of.admin, "eu-2", FakeAgentOptions::default()).await);
    (of, eu)
}

#[tokio::test]
async fn a_drained_target_s_environments_move_and_nothing_new_lands_there() {
    let running = Running::sqlite().await;
    let (of, eu) = two_targets(&running).await;
    let (admin, machine) = (of.admin.clone(), of.agent.target.clone());
    let before = of.environment().await;
    // An app never deployed moves with nothing to start.
    let source = json!({ "type": "workspace", "path": "apps/blog", "name": "Blog" });
    admin.post(&format!("projects/{}/apps", of.of.project), json!({ "name": "Blog", "source": source })).await.ok();

    let drained = drain(&admin, &machine, json!({ "toTargetId": eu.target })).await.ok();
    assert_eq!(drained["drain"]["toTargetId"], json!(eu.target), "{drained}");
    let stage = admin.get(&format!("stages/{}", of.of.stage)).await.ok();
    assert_eq!(stage["placement"]["targetId"], json!(eu.target), "{stage}");
    let placements = admin.get(&format!("projects/{}/placements", of.of.project)).await.ok();
    assert!(!placements.to_string().contains(&machine), "{placements}");
    let onto = json!({ "name": "Staging", "placement": { "kind": "target", "targetId": machine } });
    let refused = admin.post(&format!("projects/{}/stages", of.of.project), onto).await;
    assert_eq!(refused.refused(), (422, "placement_required"));

    eventually("everything moved", || {
        let admin = admin.clone();
        let machine = machine.clone();
        async move {
            let drain = &target(&admin, &machine).await["drain"];
            drain["remaining"] == json!(0) && drain["moving"] == json!(0)
        }
    })
    .await;
    let after = of.environment().await;
    assert_eq!(after["placement"]["targetId"], json!(eu.target), "{after}");
    assert_eq!(after["url"], before["url"], "no address changes");
    let current = admin.get(&format!("deployments/{}", text(&after, "currentDeploymentId"))).await.ok();
    assert_eq!((&current["trigger"], &current["placement"]["targetId"]), (&json!("drain"), &json!(eu.target)));
    assert_eq!(current["sourceDeploymentId"], before["currentDeploymentId"]);
    assert!(holds(&running, &eu.target, &of.of.environment).await);
    assert!(!holds(&running, &machine, &of.of.environment).await);
    let listed = moves(&admin, &machine).await;
    assert_eq!(listed.len(), 2, "{listed:?}");
    assert!(listed.iter().all(|(_, of)| of["status"] == "moved"), "{listed:?}");
    // Nothing is left there: its base domains are the destination's, after its own.
    let (left, there) = (target(&admin, &machine).await, target(&admin, &eu.target).await);
    assert_eq!((&left["baseDomains"], &left["defaultBaseDomain"]), (&json!([]), &Value::Null));
    assert_eq!(there["baseDomains"], json!(["eu-2.example.com", "machine.example.com"]));
    assert_eq!(there["defaultBaseDomain"], json!("eu-2.example.com"));

    let two = of.deploy("two").await;
    let two = of.settled(&two).await;
    assert_eq!((&two["status"], &two["placement"]["targetId"]), (&json!("healthy"), &json!(eu.target)), "{two}");
    assert_eq!(of.environment().await["url"], before["url"]);

    let undrained = admin.delete(&format!("targets/{machine}/drain")).await.ok();
    assert_eq!(undrained["drain"], Value::Null);
    let placements = admin.get(&format!("projects/{}/placements", of.of.project)).await.ok();
    assert!(placements.to_string().contains(&machine), "{placements}");
    assert_eq!(admin.get(&format!("stages/{}", of.of.stage)).await.ok()["placement"]["targetId"], json!(eu.target));
}

/// A session or a share of the signed-in account, on `target`.
async fn live_on(running: &Running, target: &str, session: bool) {
    let sql = match session {
        true => "INSERT INTO sessions (id, owner_id, workspace, target_id, base_domain, status, config_json, \
                 workload_created_at, front_seq, routes_json, event_seq, created_at, last_active_at) \
                 VALUES ('q7m2x9k4p1z8', 'holder', 'work', ?, 'machine.example.com', 'running', '{}', 0, 0, '[]', 0, 0, 0)",
        false => "INSERT INTO shares (id, owner_id, name, application, target_id, base_domain, epoch, ports_json, \
                  routes_json, created_at) \
                  VALUES ('q7m2x9k4p1z8', 'holder', 'demo', 'app', ?, 'machine.example.com', 0, '[]', '[]', 0)",
    };
    let account = "INSERT INTO accounts (id, kind, email, role, failed_sign_ins, failed_user_codes, created_at) \
                   VALUES ('holder', 'password', 'holder@example.com', 'admin', 0, 0, 0)";
    run_sql(running, account, values![]).await;
    run_sql(running, sql, values![target]).await;
    let table = if session { "sessions" } else { "shares" };
    assert_eq!(number(running, &format!("SELECT count(*) AS found FROM {table}")).await, 1);
}

#[tokio::test]
async fn a_drained_target_keeps_its_base_domains_while_a_session_or_a_share_is_on_it() {
    for session in [true, false] {
        let running = Running::sqlite().await;
        let (of, eu) = two_targets(&running).await;
        let (admin, machine) = (of.admin.clone(), of.agent.target.clone());
        live_on(&running, &machine, session).await;
        drain(&admin, &machine, json!({ "toTargetId": eu.target })).await.ok();
        eventually("everything moved", || {
            let (admin, machine) = (admin.clone(), machine.clone());
            async move {
                let drain = &target(&admin, &machine).await["drain"];
                drain["remaining"] == json!(0) && drain["moving"] == json!(0)
            }
        })
        .await;
        let (left, there) = (target(&admin, &machine).await, target(&admin, &eu.target).await);
        assert_eq!(left["baseDomains"], json!(["machine.example.com"]), "session: {session}");
        assert_eq!(there["baseDomains"], json!(["eu-2.example.com"]), "session: {session}");
        // Once the last of it ends, the next round hands them over.
        let ended = match session {
            true => "UPDATE sessions SET status = 'stopped' WHERE id = 'q7m2x9k4p1z8'",
            false => "DELETE FROM shares WHERE id = 'q7m2x9k4p1z8'",
        };
        run_sql(&running, ended, values![]).await;
        eventually("its base domains reached the destination", || {
            let (admin, machine, to) = (admin.clone(), machine.clone(), eu.target.clone());
            async move {
                let (left, there) = (target(&admin, &machine).await, target(&admin, &to).await);
                left["baseDomains"] == json!([]) && there["baseDomains"] == json!(["eu-2.example.com", "machine.example.com"])
            }
        })
        .await;
    }
}

#[tokio::test]
async fn a_move_that_fails_leaves_the_app_where_it_was_until_drained_again() {
    let running = Running::sqlite().await;
    let (of, eu) = two_targets(&running).await;
    let (admin, machine) = (of.admin.clone(), of.agent.target.clone());
    let before = of.environment().await;
    let full = Outcome { code: "capacity_exceeded".into(), message: "There is no room.".into(), detail: None };
    eu.set(|script| {
        script.deployment.insert(of.of.environment.clone(), Scripted::Fails(full));
    });
    drain(&admin, &machine, json!({})).await.ok();
    eventually("the move failed", || {
        let (admin, machine) = (admin.clone(), machine.clone());
        async move { target(&admin, &machine).await["drain"]["blocked"] == json!(1) }
    })
    .await;
    let listed = moves(&admin, &machine).await;
    assert_eq!(listed[0].1["status"], "blocked", "{listed:?}");
    assert_eq!(listed[0].1["error"]["code"], "capacity_exceeded", "{listed:?}");
    let now = of.environment().await;
    assert_eq!(
        (&now["placement"], &now["currentDeploymentId"]),
        (&before["placement"], &before["currentDeploymentId"])
    );
    assert!(holds(&running, &machine, &of.of.environment).await);
    assert!(!holds(&running, &eu.target, &of.of.environment).await);

    // Nothing tries it again by itself; draining again does.
    eu.set(|script| {
        script.deployment.clear();
    });
    let again = drain(&admin, &machine, json!({})).await.ok();
    assert_eq!(again["drain"]["blocked"], json!(0), "{again}");
    eventually("the app moved", || {
        let admin = admin.clone();
        let environment = of.of.environment.clone();
        let to = eu.target.clone();
        async move { admin.get(&format!("environments/{environment}")).await.ok()["placement"]["targetId"] == json!(to) }
    })
    .await;
    assert_eq!(drain(&admin, &machine, json!({ "toTargetId": machine })).await.refused().1, "validation_failed");
}

#[tokio::test]
async fn undraining_cancels_moves_not_yet_put_in_place() {
    let running = Running::sqlite().await;
    let of = Deploying::start(&running).await;
    let one = of.deploy("one").await;
    assert_eq!(text(&of.settled(&one).await, "status"), "healthy");
    // Enrolled, and silent since: a move waits for it before anything is put in place.
    let eu = enrolled_agent(&of.admin, "eu-2", FakeAgentOptions::default()).await;
    let eu = eu.target_id().to_owned();
    running.forward(AGENT_CONNECTED + 1000);
    let (admin, machine) = (of.admin.clone(), of.agent.target.clone());
    drain(&admin, &machine, json!({ "toTargetId": eu })).await.ok();
    eventually("the move waits for its destination", || {
        let (admin, machine) = (admin.clone(), machine.clone());
        async move {
            let listed = moves(&admin, &machine).await;
            listed.first().is_some_and(|(_, of)| of["status"] == "moving" && of["deployment"]["status"] == "preparing")
        }
    })
    .await;
    let undrained = admin.delete(&format!("targets/{machine}/drain")).await.ok();
    assert_eq!(undrained["drain"], Value::Null);
    let listed = admin.get(&format!("environments/{}/deployments", of.of.environment)).await.ok();
    let newest = &listed["items"][0];
    assert_eq!((&newest["trigger"], &newest["status"]), (&json!("drain"), &json!("canceled")), "{listed}");
    let now = of.environment().await;
    assert_eq!(now["placement"]["targetId"], json!(machine));
    assert!(holds(&running, &machine, &of.of.environment).await);
    // What a stage was pointed at stays.
    assert_eq!(admin.get(&format!("stages/{}", of.of.stage)).await.ok()["placement"]["targetId"], json!(eu));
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

/// One turn of an agent driven by hand: what is wanted now, then a step of the work. A poll after the target's
/// revision is held until something changes, so it is given a moment; one after anything else is answered at once,
/// however long that takes.
async fn turn(host: &std::sync::Weak<telo_control_plane::host::Host>, agent: &mut FakeAgent) {
    if agent.cursor() == Some(support::revision_of(host, agent.target_id()).await.as_str()) {
        if let Ok(read) = tokio::time::timeout(Duration::from_millis(60), agent.poll()).await {
            read.unwrap();
        }
    } else {
        agent.poll().await.unwrap();
    }
    agent.step().await.unwrap();
}

/// The newest deployment of an environment.
async fn newest(admin: &Client, environment: &str) -> Value {
    admin.get(&format!("environments/{environment}/deployments")).await.ok()["items"][0].clone()
}

/// Turns both agents until `done` says so of the newest deployment.
async fn until(of: &mut Stepped, eu: &mut FakeAgent, what: &str, done: impl Fn(&Value) -> bool) -> Value {
    for _ in 0..400 {
        let now = newest(&of.admin, &of.of.environment).await;
        if done(&now) {
            return now;
        }
        turn(&of.host, eu).await;
        of.catch_up().await;
    }
    panic!("{what}: {}", newest(&of.admin, &of.of.environment).await);
}

/// When a backup is made of a store whose target is drained.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Backup {
    BeforeTheDrain,
    WhileTheMoveIsPutInPlace,
}

/// A target drained to `eu-2`, its app moved there by a deployment that is healthy, and the store restored from a
/// backup made `at`. Every agent has done all it was asked; the destination's next report is its first since.
async fn restored_after_a_move(at: Backup) -> (Running, Stepped, FakeAgent, Value, tempfile::TempDir) {
    let state = support::state_dir();
    let options = |port| Options { state: Some(state.path().to_owned()), port, ..Options::default() };
    let running = Running::start(options(None)).await.unwrap_or_else(|refusal| panic!("{refusal}"));
    let port: u16 = running.address.rsplit(':').next().unwrap().parse().unwrap();
    let mut of = Stepped::start(&running, FakeAgentOptions::default()).await;
    let one = of.deploy("one").await;
    assert_eq!(text(&one, "status"), "healthy", "{one}");
    let mut eu = enrolled_agent(&of.admin, "eu-2", FakeAgentOptions::default()).await;
    turn(&of.host, &mut eu).await;
    let backup = state.path().join("backup.sqlite");
    let back_up = |running: &Running| {
        let config = config(state.path(), &running.address);
        let backup = backup.clone();
        async move { assert!(write_backup(&config, &backup).await.unwrap_or_else(|refusal| panic!("{refusal}"))) }
    };
    if at == Backup::BeforeTheDrain {
        back_up(&running).await;
    }
    eu.script().lock().unwrap().deployment.insert(of.of.environment.clone(), Scripted::Waits);
    drain(&of.admin, &of.agent.target_id().to_owned(), json!({ "toTargetId": eu.target_id() })).await.ok();
    let moving = until(&mut of, &mut eu, "the move is put in place", |newest| newest["status"] == "progressing").await;
    assert_eq!(moving["trigger"], "drain", "{moving}");
    if at == Backup::WhileTheMoveIsPutInPlace {
        back_up(&running).await;
    }
    eu.script().lock().unwrap().deployment.clear();
    let moved = until(&mut of, &mut eu, "the move is healthy", |newest| newest["status"] == "healthy").await;
    assert_eq!(moved["id"], moving["id"]);
    for _ in 0..3 {
        of.catch_up().await;
        turn(&of.host, &mut eu).await;
    }
    assert!(!holds(&running, of.agent.target_id(), &of.of.environment).await);

    running.killed().await;
    restore(&config(state.path(), "http://localhost:1"), &backup).await.unwrap_or_else(|refusal| panic!("{refusal}"));
    let running = Running::start(options(Some(port))).await.unwrap_or_else(|refusal| panic!("{refusal}"));
    of.host = Arc::downgrade(&running.host);
    // The destination lists what is wanted of it now, which names the app no more or at what is behind its own.
    eu.restarted().unwrap();
    eu.poll().await.unwrap();
    (running, of, eu, moved, state)
}

#[tokio::test]
async fn a_restore_while_a_move_is_put_in_place_takes_the_destination_s_report_and_the_move_ends_healthy() {
    let (running, mut of, mut eu, moved, _state) = restored_after_a_move(Backup::WhileTheMoveIsPutInPlace).await;
    let before = of.environment().await;
    assert_eq!(before["placement"]["targetId"], json!(of.agent.target_id()));
    // What it holds is ahead of what the store wants of it there, and it echoes the move it was sent.
    let held = eu.observed().unwrap();
    let held = held.environments.iter().find(|one| one.environment_id == of.of.environment).unwrap();
    assert_eq!(held.relation, Relation::Ahead);
    assert_eq!(held.held.as_ref().unwrap().deployment.as_ref().unwrap().trigger.as_str(), "drain");
    eu.step().await.unwrap();
    let healthy = until(&mut of, &mut eu, "the move ends", |newest| newest["finishedAt"].is_string()).await;
    assert_eq!((&healthy["id"], &healthy["status"]), (&moved["id"], &json!("healthy")), "{healthy}");
    let after = of.environment().await;
    assert_eq!(
        (&after["placement"]["targetId"], &after["currentDeploymentId"]),
        (&json!(eu.target_id()), &moved["id"])
    );
    assert!(holds(&running, eu.target_id(), &of.of.environment).await);
    support::every_item_reads(&running).await;
}

#[tokio::test]
async fn a_restore_older_than_a_drain_adopts_the_app_where_it_was_moved() {
    let (running, mut of, mut eu, moved, _state) = restored_after_a_move(Backup::BeforeTheDrain).await;
    let held = eu.observed().unwrap();
    let held = held.environments.iter().find(|one| one.environment_id == of.of.environment).unwrap();
    assert_eq!(held.relation, Relation::Unlisted);
    eu.step().await.unwrap();
    let adopted = of.environment().await;
    assert_eq!(
        (&adopted["placement"]["targetId"], &adopted["currentDeploymentId"]),
        (&json!(eu.target_id()), &moved["id"]),
        "{adopted}"
    );
    let deployment = of.admin.get(&format!("deployments/{}", text(&moved, "id"))).await.ok();
    assert_eq!(
        (&deployment["trigger"], &deployment["placement"]["targetId"]),
        (&json!("drain"), &json!(eu.target_id()))
    );
    // The source, which runs it no more, is told so, and nothing of it is lost by what it says.
    of.agent.restarted().unwrap();
    of.catch_up().await;
    of.catch_up().await;
    assert!(!holds(&running, of.agent.target_id(), &of.of.environment).await);
    let after = of.environment().await;
    assert_eq!((&after["deletedAt"], &after["placement"]["targetId"]), (&Value::Null, &json!(eu.target_id())));
    turn(&of.host, &mut eu).await;
    let current = eu.observed().unwrap();
    let current = current.environments.iter().find(|one| one.environment_id == of.of.environment).unwrap();
    assert_eq!(current.relation, Relation::Current);
}

// ---- forwards

const AUTHORITY: &str = "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n";

/// A machine at another address, whose edge is reached there.
fn elsewhere(url: &str) -> FakeAgentOptions {
    let defaults = FakeAgentOptions::default();
    let facts = telo_agent_protocol::Facts {
        routing_addresses: Some(vec!["198.51.100.7".into()]),
        edge: Some(telo_agent_protocol::EdgeEndpoint {
            url: url.to_owned(),
            ca: url.starts_with("https:").then(|| AUTHORITY.to_owned()),
        }),
        ..defaults.facts.clone()
    };
    FakeAgentOptions { facts, ..defaults }
}

/// An app with a public address on `machine`, driven a step at a time, and a second target `eu-2` whose edge is
/// at `url`.
async fn addressed(running: &Running, url: &str) -> (Stepped, FakeAgent) {
    let mut of = Stepped::start(running, FakeAgentOptions::default()).await;
    let ports = json!({ "ports": [{ "name": "http", "env": "PORT", "default": 8080, "protocol": "http", "transport": "tcp", "exposure": "network" }] });
    let site = json!({
        "path": "site", "type": { "module": "Telo", "name": "PublicUrl" },
        "parameters": { "port": "http", "primary": true, "customDomains": true },
        "fields": { "url": { "env": "TELO_NEED_SITE__URL", "required": true } },
    });
    of.agent.script().lock().unwrap().contract = support::contract(ports, json!({ "needs": [site] }));
    let one = of.deploy("one").await;
    assert_eq!(text(&one, "status"), "healthy", "{one}");
    let mut eu = enrolled_agent(&of.admin, "eu-2", elsewhere(url)).await;
    turn(&of.host, &mut eu).await;
    (of, eu)
}

fn forwards_of(agent: &FakeAgent) -> Vec<telo_agent_protocol::DesiredForward> {
    agent.desired().map(|desired| desired.forwards.clone()).unwrap_or_default()
}

fn present_forward(agent: &FakeAgent) -> Option<telo_agent_protocol::PresentForward> {
    forwards_of(agent).into_iter().find_map(|item| match item {
        telo_agent_protocol::DesiredForward::Present(present) => Some(present),
        telo_agent_protocol::DesiredForward::Absent(_) => None,
    })
}

fn routes_of(agent: &FakeAgent, environment: &str) -> Vec<telo_agent_protocol::Route> {
    let items = agent.desired().map(|desired| desired.deployments.clone()).unwrap_or_default();
    items
        .into_iter()
        .find_map(|item| match item {
            telo_agent_protocol::DesiredEnvironment::Present(present)
                if present.environment_id == environment =>
            {
                Some(present.routes)
            }
            _ => None,
        })
        .unwrap_or_default()
}

#[tokio::test]
async fn a_move_with_addresses_hands_them_to_the_destination_before_the_source_runs_it_no_more() {
    let running = Running::sqlite().await;
    let (mut of, mut eu) = addressed(&running, "https://198.51.100.7").await;
    let (machine, environment) = (of.agent.target_id().to_owned(), of.of.environment.clone());
    of.agent.script().lock().unwrap().forwards = Scripted::Waits;
    drain(&of.admin, &machine, json!({ "toTargetId": eu.target_id() })).await.ok();
    // The source is asked first whether it reaches the destination's edge, and the move waits for it.
    let moving = until(&mut of, &mut eu, "the source is asked", |newest| newest["trigger"] == "drain").await;
    for _ in 0..20 {
        turn(&of.host, &mut eu).await;
        of.catch_up().await;
    }
    let asked = present_forward(&of.agent).expect("a forward");
    assert_eq!((asked.edge.url.as_str(), asked.routes.len()), ("https://198.51.100.7", 0));
    assert_eq!(newest(&of.admin, &environment).await["status"], "preparing");

    // Reached: put in place there, where the source's own address and the one the edge saw are believed.
    of.agent.script().lock().unwrap().forwards = Scripted::Succeeds;
    eu.script().lock().unwrap().deployment.insert(environment.clone(), Scripted::Waits);
    until(&mut of, &mut eu, "the move is put in place", |newest| newest["status"] == "progressing").await;
    let there = routes_of(&eu, &environment);
    assert_eq!(there[0].forwarded_from, ["192.0.2.80", "203.0.113.7"], "{there:?}");

    // Healthy there: the source's forward is given its routes, and the source still runs the app.
    of.agent.script().lock().unwrap().forwards = Scripted::Waits;
    eu.script().lock().unwrap().deployment.clear();
    for _ in 0..40 {
        turn(&of.host, &mut eu).await;
        of.catch_up().await;
        if present_forward(&of.agent).is_some_and(|forward| !forward.routes.is_empty()) {
            break;
        }
    }
    let forward = present_forward(&of.agent).expect("a forward with routes");
    let here = routes_of(&of.agent, &environment);
    assert_eq!((forward.routes.len(), &forward.routes[0].at), (1, &here[0].at));
    assert_eq!(forward.routes[0].to, there[0].at);
    assert!(holds(&running, &machine, &environment).await);
    assert!(newest(&of.admin, &environment).await["finishedAt"].is_null());

    // Once the source says it forwards them, the move ends and the source runs the app no more.
    of.agent.script().lock().unwrap().forwards = Scripted::Succeeds;
    let moved = until(&mut of, &mut eu, "the move ends", |newest| newest["finishedAt"].is_string()).await;
    assert_eq!((&moved["id"], &moved["status"]), (&moving["id"], &json!("healthy")), "{moved}");
    of.catch_up().await;
    assert_eq!(of.environment().await["placement"]["targetId"], json!(eu.target_id()));
    let absent = of.desired().deployments.iter().find_map(|item| match item {
        telo_agent_protocol::DesiredEnvironment::Absent(absent) if absent.environment_id == environment => {
            Some(absent.moved_to_target_id.clone())
        }
        _ => None,
    });
    assert_eq!(absent, Some(Some(eu.target_id().to_owned())));
    assert!(present_forward(&of.agent).is_some_and(|forward| forward.routes.len() == 1));
    support::every_item_reads(&running).await;
}

/// Sets a target's base domains, its default the first.
async fn set_base_domains(admin: &Client, target: &str, domains: Value) {
    let path = format!("targets/{target}");
    let version = admin.get(&path).await.ok()["version"].to_string();
    let headers = [("if-match", format!("\"{version}\""))];
    let headers = headers.each_ref().map(|(name, value)| (*name, value.as_str()));
    admin.json(Method::PATCH, &path, &headers, json!({ "baseDomains": domains })).await.ok();
}

#[tokio::test]
async fn a_target_is_sent_its_edge_host_and_a_forward_follows_its_destination_s_edge() {
    let running = Running::sqlite().await;
    let (mut of, mut eu) = addressed(&running, "https://198.51.100.7").await;
    let machine = of.agent.target_id().to_owned();
    let edge_host = |agent: &FakeAgent| agent.desired().and_then(|desired| desired.edge_host.clone());
    // A label given once, one of those no environment, session or share host is ever made of.
    let labels = format!("SELECT label AS id FROM edge_labels WHERE target_id = '{}'", eu.target_id());
    let label = copy_rows(&running, &labels).await.pop().expect("an edge label");
    assert!(label.starts_with("edge-"), "{label}");
    let kept = format!("SELECT label AS id FROM labels WHERE label = '{label}'");
    assert_eq!(copy_rows(&running, &kept).await, [label.clone()]);
    let labels_of_machine = format!("SELECT label AS id FROM edge_labels WHERE target_id = '{machine}'");
    let taken = copy_rows(&running, &labels_of_machine).await.pop().expect("the machine's edge label");
    let path = format!("environments/{}/addresses/site", of.of.environment);
    let claimed = json!({ "domain": format!("{taken}.machine.example.com"), "extraDomains": [] });
    assert_eq!(of.admin.json(Method::PUT, &path, &[], claimed).await.refused(), (409, "address_in_use"));
    for domain in [None, Some("eu.example.com"), Some("eu-2.example.com")] {
        set_base_domains(&of.admin, eu.target_id(), json!(Vec::from_iter(domain))).await;
        turn(&of.host, &mut eu).await;
        assert_eq!(edge_host(&eu), domain.map(|domain| format!("{label}.{domain}")));
    }
    assert_eq!(copy_rows(&running, &labels).await, [label.clone()], "the label stays the target's");

    // A forward is sent again with the edge its destination states now.
    of.agent.script().lock().unwrap().forwards = Scripted::Waits;
    drain(&of.admin, &machine, json!({ "toTargetId": eu.target_id() })).await.ok();
    until(&mut of, &mut eu, "the source is asked", |newest| newest["trigger"] == "drain").await;
    let asked = |of: &Stepped| present_forward(&of.agent).map(|forward| forward.edge);
    for _ in 0..40 {
        if asked(&of).is_some() {
            break;
        }
        turn(&of.host, &mut eu).await;
        of.catch_up().await;
    }
    assert_eq!(asked(&of).expect("a forward").url, "https://198.51.100.7");
    let moved = telo_agent_protocol::EdgeEndpoint { url: format!("https://{label}.eu-2.example.com"), ca: None };
    eu.facts.edge = Some(moved.clone());
    for _ in 0..40 {
        if asked(&of).as_ref() == Some(&moved) {
            break;
        }
        turn(&of.host, &mut eu).await;
        of.catch_up().await;
    }
    assert_eq!(asked(&of), Some(moved));
}

/// How many routes a target's present forward of an environment has, as the store holds it now.
async fn forwarded_routes(running: &Running, target: &str, environment: &str) -> Option<usize> {
    let sql = format!(
        "SELECT item_json AS id FROM desired_items WHERE target_id = '{target}' AND kind = 'forward' \
         AND id = '{environment}' AND present = 1"
    );
    let json = copy_rows(running, &sql).await;
    let item: Value = serde_json::from_str(json.first()?).unwrap();
    Some(item["routes"].as_array().unwrap().len())
}

/// The `forwardedFrom` of a target's item of an environment, as the store holds it now.
async fn believed_by(running: &Running, target: &str, environment: &str) -> Vec<String> {
    let json = copy_rows(
        running,
        &format!(
            "SELECT item_json AS id FROM desired_items WHERE target_id = '{target}' AND kind = 'environment' \
             AND id = '{environment}' AND present = 1"
        ),
    )
    .await;
    let item: Value = serde_json::from_str(json.first().expect("a present item")).unwrap();
    serde_json::from_value(item["routes"][0]["forwardedFrom"].clone()).unwrap()
}

#[tokio::test]
async fn an_app_moved_back_to_a_machine_that_still_forwards_it_is_believed_from_each_side_when_its_routes_are_handed_over(
) {
    // DNS that never answers: no forwarded address is ever judged to lead elsewhere, however long this takes.
    let dns = support::dns::Dns::start().await;
    dns.change(|zones| zones.silent = true);
    let running = Running::start(Options { resolver: Some(dns.resolver.clone()), ..Options::default() })
        .await
        .unwrap_or_else(|refusal| panic!("{refusal}"));
    let (mut of, mut eu) = addressed(&running, "https://198.51.100.7").await;
    let (machine, environment) = (of.agent.target_id().to_owned(), of.of.environment.clone());
    eu.script().lock().unwrap().forwarded_from = vec!["192.0.2.81".into()];
    drain(&of.admin, &machine, json!({ "toTargetId": eu.target_id() })).await.ok();
    let ended = |newest: &Value| newest["trigger"] == "drain" && newest["finishedAt"].is_string();
    let away = until(&mut of, &mut eu, "the move ends", ended).await;
    assert_eq!(away["status"], "healthy", "{away}");
    for _ in 0..3 {
        of.catch_up().await;
        turn(&of.host, &mut eu).await;
    }
    assert_eq!(forwarded_routes(&running, &machine, &environment).await, Some(1));

    // Back: eu-2 forwards to the machine, which still forwards to eu-2.
    of.admin.delete(&format!("targets/{machine}/drain")).await.ok();
    drain(&of.admin, eu.target_id(), json!({ "toTargetId": machine })).await.ok();
    let written = format!(
        "SELECT environment_id AS id FROM forwards WHERE target_id = '{}' AND routes_written = 1",
        eu.target_id()
    );
    let mut handed = false;
    for _ in 0..400 {
        turn(&of.host, &mut eu).await;
        if !copy_rows(&running, &written).await.is_empty() {
            handed = true;
            break;
        }
        of.catch_up().await;
        if !copy_rows(&running, &written).await.is_empty() {
            handed = true;
            break;
        }
    }
    assert!(handed, "eu-2's forward never had its routes: {}", newest(&of.admin, &environment).await);
    // Each side answers what the other forwards: the machine believes eu-2's forward, eu-2 the machine's.
    let (here, there) = (
        believed_by(&running, &machine, &environment).await,
        believed_by(&running, eu.target_id(), &environment).await,
    );
    assert!(here.contains(&"192.0.2.81".to_owned()), "{here:?}");
    assert!(there.contains(&"192.0.2.80".to_owned()), "{there:?}");
    assert_eq!(forwarded_routes(&running, &machine, &environment).await, Some(1), "the machine still forwards");
}

#[tokio::test]
async fn a_forward_its_source_cannot_put_in_force_fails_the_move_and_the_app_serves_where_it_was() {
    let running = Running::sqlite().await;
    let (mut of, mut eu) = addressed(&running, "https://198.51.100.7").await;
    let (machine, environment) = (of.agent.target_id().to_owned(), of.of.environment.clone());
    let cannot = Outcome { code: "refused".into(), message: "198.51.100.7 did not answer.".into(), detail: None };
    of.agent.script().lock().unwrap().forwards = Scripted::Fails(cannot);
    drain(&of.admin, &machine, json!({ "toTargetId": eu.target_id() })).await.ok();
    let failed = until(&mut of, &mut eu, "the move fails", |newest| newest["status"] == "failed").await;
    assert_eq!(failed["error"]["code"], "routing_unavailable", "{failed}");
    assert_eq!(
        failed["error"]["detail"],
        "machine's proxy cannot reach https://198.51.100.7: 198.51.100.7 did not answer."
    );
    of.catch_up().await;
    assert!(present_forward(&of.agent).is_none(), "{:?}", forwards_of(&of.agent));
    assert!(holds(&running, &machine, &environment).await);
    assert!(!holds(&running, eu.target_id(), &environment).await);
    assert_eq!(target(&of.admin, &machine).await["drain"]["blocked"], json!(1));
}

/// The generation of the forward a target is sent for `environment`, present or absent, as its agent read it.
fn forward_generation(agent: &FakeAgent, environment: &str) -> Option<u64> {
    forwards_of(agent).into_iter().find_map(|item| match item {
        telo_agent_protocol::DesiredForward::Present(present) if present.environment_id == environment => {
            Some(present.generation)
        }
        telo_agent_protocol::DesiredForward::Absent(absent) if absent.environment_id == environment => {
            Some(absent.generation)
        }
        _ => None,
    })
}

#[tokio::test]
async fn a_forward_made_again_after_its_last_one_was_let_go_stands_above_every_generation_its_source_was_sent() {
    let running = Running::sqlite().await;
    let (mut of, mut eu) = addressed(&running, "https://198.51.100.7").await;
    let (machine, environment) = (of.agent.target_id().to_owned(), of.of.environment.clone());
    of.agent.script().lock().unwrap().forwards = Scripted::Waits;
    drain(&of.admin, &machine, json!({ "toTargetId": eu.target_id() })).await.ok();
    until(&mut of, &mut eu, "the source is asked", |newest| newest["trigger"] == "drain").await;
    of.catch_up().await;
    assert!(present_forward(&of.agent).is_some());

    // Undrained: the forward goes, and once the source has read that, nothing of it is kept.
    of.admin.delete(&format!("targets/{machine}/drain")).await.ok();
    of.catch_up().await;
    let let_go = forward_generation(&of.agent, &environment).expect("the forward sent absent");
    assert!(present_forward(&of.agent).is_none());
    for _ in 0..20 {
        of.catch_up().await;
    }
    let kept = "SELECT id FROM desired_items WHERE kind = 'forward'";
    assert_eq!(copy_rows(&running, kept).await, Vec::<String>::new());

    // Drained again: the agent holds the absent one at `let_go`, so the new one must stand above it.
    drain(&of.admin, &machine, json!({ "toTargetId": eu.target_id() })).await.ok();
    for _ in 0..40 {
        if present_forward(&of.agent).is_some() {
            break;
        }
        turn(&of.host, &mut eu).await;
        of.catch_up().await;
    }
    let again = present_forward(&of.agent).expect("a forward again");
    assert!(again.generation > let_go, "{} is not above {let_go}", again.generation);
}

#[tokio::test]
async fn a_destination_whose_edge_another_machine_cannot_reach_blocks_a_move_with_addresses() {
    let running = Running::sqlite().await;
    let (mut of, mut eu) = addressed(&running, "http://127.0.0.1:8080").await;
    let machine = of.agent.target_id().to_owned();
    drain(&of.admin, &machine, json!({ "toTargetId": eu.target_id() })).await.ok();
    let blocked = until(&mut of, &mut eu, "the move is blocked", |newest| newest["status"] == "failed").await;
    let detail = text(&blocked["error"], "detail");
    assert_eq!(blocked["error"]["code"], "routing_unavailable");
    assert!(detail.contains("127.0.0.1:8080 only") && detail.contains("--behind-proxy=<address:port>"), "{detail}");
    assert!(holds(&running, &machine, &of.of.environment).await);
}

#[tokio::test]
async fn a_forwarded_name_is_let_go_once_dns_has_led_elsewhere_for_longer_than_an_answer_is_kept() {
    use std::net::IpAddr;
    use telo_control_plane::bounds::{FORWARD_CHECK_EVERY, FORWARD_SETTLE};
    use telo_control_plane::model::forwards::tend;

    let dns = support::dns::Dns::start().await;
    let running = Running::start(Options { resolver: Some(dns.resolver.clone()), ..Options::default() })
        .await
        .unwrap_or_else(|refusal| panic!("{refusal}"));
    let (mut of, mut eu) = addressed(&running, "https://198.51.100.7").await;
    let (machine, environment) = (of.agent.target_id().to_owned(), of.of.environment.clone());
    drain(&of.admin, &machine, json!({ "toTargetId": eu.target_id() })).await.ok();
    let ended = |newest: &Value| newest["trigger"] == "drain" && newest["status"] == "healthy";
    until(&mut of, &mut eu, "the move ends", ended).await;
    of.catch_up().await;
    let forward = present_forward(&of.agent).expect("a forward");
    let telo_agent_protocol::RouteAddress::Host(at) = &forward.routes[0].at else { panic!() };
    let host = at.host.clone();
    let leads = |to: &str, ttl: u32| {
        let address: IpAddr = to.parse().unwrap();
        dns.change(|zones| drop(zones.addresses.insert(host.clone(), (vec![address], ttl))));
    };
    let listed = |admin: Client, machine: String| async move {
        admin.get(&format!("targets/{machine}/forwards")).await.ok()["items"].as_array().unwrap().clone()
    };

    // It leads here still: forwarded, and named by the record to change.
    leads("203.0.113.7", 300);
    tend(&running.host, "test").await.unwrap();
    let items = listed(of.admin.clone(), machine.clone()).await;
    assert_eq!(items.len(), 1, "{items:?}");
    assert_eq!(
        (&items[0]["address"], &items[0]["record"]),
        (&json!(format!("https://{host}")), &json!("*.machine.example.com"))
    );
    assert_eq!((&items[0]["resolvesHere"], &items[0]["error"]), (&json!(true), &Value::Null));
    assert_eq!(target(&of.admin, &machine).await["forwarding"], json!(1));

    // It leads to where the app runs now: its certificate there, not had yet, is tried again at once.
    eu.script().lock().unwrap().certificates_ready = false;
    turn(&of.host, &mut eu).await;
    leads("198.51.100.7", 60);
    running.forward(FORWARD_CHECK_EVERY + 1);
    tend(&running.host, "test").await.unwrap();
    // Leading elsewhere, it is forwarded still: a resolver may hold the answer that led here.
    assert_eq!(listed(of.admin.clone(), machine.clone()).await[0]["resolvesHere"], json!(false));
    assert_eq!(target(&of.admin, &machine).await["forwarding"], json!(1));
    turn(&of.host, &mut eu).await;
    assert_eq!(routes_of(&eu, &environment)[0].certificate_attempt, 1);

    // Not before the longest time an answer for it may be kept has passed, and then some: a check short of it, it is
    // listed and counted. The clock is real time plus `forward`, so a margin of one second failed on a busy machine.
    running.forward(300 * 1000 + FORWARD_SETTLE - FORWARD_CHECK_EVERY);
    tend(&running.host, "test").await.unwrap();
    let items = listed(of.admin.clone(), machine.clone()).await;
    assert_eq!((items.len(), &items[0]["resolvesHere"]), (1, &json!(false)), "{items:?}");
    assert_eq!(target(&of.admin, &machine).await["forwarding"], json!(1));
    running.forward(FORWARD_CHECK_EVERY + 1);
    tend(&running.host, "test").await.unwrap();
    assert!(listed(of.admin.clone(), machine.clone()).await.is_empty());
    assert_eq!(target(&of.admin, &machine).await["forwarding"], json!(0));
    of.catch_up().await;
    assert!(present_forward(&of.agent).is_none(), "{:?}", forwards_of(&of.agent));
    support::every_item_reads(&running).await;
}

/// A check of a target, by its code.
async fn check(admin: &Client, target_id: &str, code: &str) -> Option<Value> {
    let checks = target(admin, target_id).await["checks"].clone();
    checks.as_array().into_iter().flatten().find(|one| one["code"] == code).cloned()
}

#[tokio::test]
async fn a_restore_older_than_a_drain_waits_for_the_target_the_source_says_the_app_runs_on() {
    let (running, mut of, mut eu, moved, _state) = restored_after_a_move(Backup::BeforeTheDrain).await;
    let machine = of.agent.target_id().to_owned();
    // The source reports first: it stopped the app because it runs on eu-2. Nothing of it goes.
    of.agent.restarted().unwrap();
    of.catch_up().await;
    of.catch_up().await;
    let waiting = of.environment().await;
    assert_eq!((&waiting["deletedAt"], &waiting["placement"]["targetId"]), (&Value::Null, &json!(machine)));
    let said = check(&of.admin, &machine, "moved_environment").await.expect("a check naming where it runs");
    let environment = of.of.environment.clone();
    let reported = |agent: &FakeAgent| {
        let observed = agent.observed().unwrap();
        observed.environments.into_iter().find(|one| one.environment_id == environment)
    };
    let before = reported(&of.agent).unwrap();
    assert_eq!(before.moved_to_target_id.as_deref(), Some(eu.target_id()));
    assert_eq!(said["status"], "fail");
    assert!(text(&said, "message").contains("eu-2"), "{said}");
    // eu-2 reports it: adopted there, the check gone, and the source acknowledges what it is sent next.
    eu.step().await.unwrap();
    let adopted = of.environment().await;
    assert_eq!(
        (&adopted["placement"]["targetId"], &adopted["currentDeploymentId"]),
        (&json!(eu.target_id()), &moved["id"])
    );
    assert!(check(&of.admin, &machine, "moved_environment").await.is_none());
    // Sent above what it said it held, it takes that, and holds nothing ahead of the store.
    of.catch_up().await;
    of.catch_up().await;
    let after = reported(&of.agent).unwrap();
    assert!(after.generation > before.generation && after.relation != Relation::Ahead, "{after:?}");
    support::every_item_reads(&running).await;
}

#[tokio::test]
async fn a_restore_older_than_a_drain_whose_destination_never_reports_waits_until_the_app_is_deployed() {
    let (running, mut of, _eu, _moved, _state) = restored_after_a_move(Backup::BeforeTheDrain).await;
    let machine = of.agent.target_id().to_owned();
    of.agent.restarted().unwrap();
    of.catch_up().await;
    of.catch_up().await;
    assert!(check(&of.admin, &machine, "moved_environment").await.is_some());
    // The drain is stopped, and the app deployed where it is bound: it runs there, and nothing waits.
    of.admin.delete(&format!("targets/{machine}/drain")).await.ok();
    let deployed = of.operate("restart", json!({})).await;
    let deployed = of.settle(&deployed).await;
    assert_eq!((&deployed["status"], &deployed["placement"]["targetId"]), (&json!("healthy"), &json!(machine)));
    assert!(check(&of.admin, &machine, "moved_environment").await.is_none());
    assert!(holds(&running, &machine, &of.of.environment).await);
}

// ---- moves that carry volumes

fn with_directory() -> telo_agent_protocol::ApplicationContract {
    let need = json!({ "path": "data", "type": { "module": "Telo", "name": "DurableDirectory" }, "parameters": { "size": "1Gi", "access": "single-writer" }, "fields": { "path": { "env": "TELO_NEED_DATA__PATH" } } });
    support::contract(json!({}), json!({ "needs": [need], "applications": [] }))
}

fn storing(disk: Option<telo_agent_protocol::Disk>) -> FakeAgentOptions {
    let mut options = FakeAgentOptions::default();
    options.facts.storage_offerings = support::storage();
    options.facts.disk = disk;
    options
}

/// A control plane deploying an app with a volume to `machine`, its data written there, and a second target `eu-2`
/// with `disk`.
async fn with_a_volume(
    running: &Running,
    disk: Option<telo_agent_protocol::Disk>,
) -> (Deploying, Working, String) {
    let of = Deploying::with(running, storing(None)).await;
    of.agent.set(|script| script.contract = with_directory());
    let one = of.deploy("one").await;
    assert_eq!(text(&of.settled(&one).await, "status"), "healthy");
    let volume = copy_rows(running, "SELECT id FROM volumes ORDER BY id").await.remove(0);
    let mut trees = of.agent.trees.lock().unwrap();
    let tree = trees.entry(volume.clone()).or_default();
    tree.write("db/data.sqlite", &[7; 200_000]);
    tree.write("notes", b"at the source");
    drop(trees);
    let eu = Working::start(enrolled_agent(&of.admin, "eu-2", storing(disk)).await);
    eu.set(|script| script.contract = with_directory());
    (of, eu, volume)
}

/// The first column of each row a query answers, as text.
async fn copy_rows(running: &Running, sql: &str) -> Vec<String> {
    let rows: Result<Vec<String>, telo_control_plane::error::Failure> = in_read!(&running.host.store, tx => {
        let mut found = Vec::new();
        for mut row in tx.all(sql, values![]).await? {
            found.push(row.take::<String>("id")?);
        }
        Ok(found)
    });
    rows.unwrap()
}

/// Whether a target is sent a volume present, and with which side of a copy.
async fn volume_item(running: &Running, target: &str, volume: &str) -> Option<Value> {
    let item: Result<Option<(bool, String)>, telo_control_plane::error::Failure> = in_read!(&running.host.store, tx => {
        let sql = "SELECT present, item_json FROM desired_items WHERE target_id = ? AND kind = 'volume' AND id = ? \
                   AND listed = 1";
        match tx.get(sql, values![target, volume]).await? {
            Some(mut row) => Ok(Some((row.take::<bool>("present")?, row.take::<String>("item_json")?))),
            None => Ok(None),
        }
    });
    let (present, json) = item.unwrap()?;
    present.then(|| serde_json::from_str(&json).unwrap())
}

#[tokio::test]
async fn a_move_carries_its_volume_and_the_destination_starts_on_the_data_the_source_stopped_with() {
    let running = Running::sqlite().await;
    let (of, eu, volume) = with_a_volume(&running, None).await;
    let (admin, machine) = (of.admin.clone(), of.agent.target.clone());
    let before = of.environment().await;
    drain(&admin, &machine, json!({ "toTargetId": eu.target })).await.ok();
    eventually("the app moved", || {
        let (admin, machine) = (admin.clone(), machine.clone());
        async move {
            let drain = &target(&admin, &machine).await["drain"];
            drain["remaining"] == json!(0) && drain["moving"] == json!(0)
        }
    })
    .await;
    let after = of.environment().await;
    assert_eq!(after["placement"]["targetId"], json!(eu.target), "{after}");
    assert_eq!(after["url"], before["url"]);
    let current = admin.get(&format!("deployments/{}", text(&after, "currentDeploymentId"))).await.ok();
    assert_eq!((&current["trigger"], &current["status"]), (&json!("drain"), &json!("healthy")));
    // The destination holds the data the source stopped with, and the source holds none.
    let moved = eu.trees.lock().unwrap().get(&volume).cloned().unwrap();
    assert_eq!(moved.read("notes"), Some(&b"at the source"[..]));
    assert_eq!(moved.read("db/data.sqlite").map(<[u8]>::len), Some(200_000));
    eventually("the source let go of its copy", || {
        let trees = Arc::clone(&of.agent.trees);
        let volume = volume.clone();
        async move { !trees.lock().unwrap().contains_key(&volume) }
    })
    .await;
    let bound = copy_rows(&running, "SELECT target_id AS id FROM volumes").await;
    assert_eq!(bound, [eu.target.clone()]);
    assert!(copy_rows(&running, "SELECT id FROM volume_copies WHERE ended_at IS NULL").await.is_empty());
    let item = volume_item(&running, &eu.target, &volume).await.unwrap();
    assert_eq!(item["copy"], Value::Null, "{item}");
    assert!(volume_item(&running, &machine, &volume).await.is_none());
    // Nothing is left on the drained target: its base domains are the destination's.
    assert_eq!(target(&admin, &machine).await["baseDomains"], json!([]));
    support::every_item_reads(&running).await;
}

#[tokio::test]
async fn a_destination_without_room_for_the_volumes_blocks_the_move_naming_every_number() {
    let running = Running::sqlite().await;
    let small = telo_agent_protocol::Disk { total_mib: 1000, free_mib: 100 };
    let (of, eu, volume) = with_a_volume(&running, Some(small)).await;
    // What the source measures is more than the destination keeps free.
    of.agent.trees.lock().unwrap().get_mut(&volume).unwrap().write("big", &vec![1; 120 * 1024 * 1024]);
    let (admin, machine) = (of.admin.clone(), of.agent.target.clone());
    drain(&admin, &machine, json!({ "toTargetId": eu.target })).await.ok();
    eventually("the move is blocked", || {
        let (admin, machine) = (admin.clone(), machine.clone());
        async move { target(&admin, &machine).await["drain"]["blocked"] == json!(1) }
    })
    .await;
    let listed = moves(&admin, &machine).await;
    let error = &listed[0].1["error"];
    assert_eq!(error["code"], "storage_unavailable", "{listed:?}");
    assert_eq!(
        error["detail"],
        "eu-2 has 100 MiB free; this app's volumes need 121 MiB more there, copies already on their way to it need 0 \
         MiB, and it keeps 10 % (100 MiB) free.",
    );
    assert!(volume_item(&running, &eu.target, &volume).await.is_none(), "nothing was sent to the destination");
    assert_eq!(volume_item(&running, &machine, &volume).await.unwrap()["copy"], Value::Null);
    assert!(holds(&running, &machine, &of.of.environment).await);
}

#[tokio::test]
async fn undraining_while_a_volume_is_copied_discards_the_copy() {
    let running = Running::sqlite().await;
    let of = Deploying::with(&running, storing(None)).await;
    of.agent.set(|script| script.contract = with_directory());
    assert_eq!(text(&of.settled(&of.deploy("one").await).await, "status"), "healthy");
    let volume = copy_rows(&running, "SELECT id FROM volumes ORDER BY id").await.remove(0);
    // A destination whose agent never asks: the copy stays where it begins.
    let eu = enrolled_agent(&of.admin, "eu-2", storing(None)).await;
    let (admin, machine) = (of.admin.clone(), of.agent.target.clone());
    drain(&admin, &machine, json!({ "toTargetId": eu.target_id() })).await.ok();
    eventually("its copy is received", || {
        let running = &running;
        let (target, volume) = (eu.target_id().to_owned(), volume.clone());
        async move { volume_item(running, &target, &volume).await.is_some() }
    })
    .await;
    let undrained = admin.delete(&format!("targets/{machine}/drain")).await.ok();
    assert_eq!(undrained["drain"], Value::Null);
    assert!(copy_rows(&running, "SELECT id FROM volume_copies WHERE ended_at IS NULL").await.is_empty());
    assert!(volume_item(&running, eu.target_id(), &volume).await.is_none());
    assert_eq!(volume_item(&running, &machine, &volume).await.unwrap()["copy"], Value::Null);
    assert!(holds(&running, &machine, &of.of.environment).await);
}

#[tokio::test]
async fn a_move_that_fails_after_the_destination_started_copies_back_what_it_wrote() {
    let running = Running::sqlite().await;
    let (of, eu, volume) = with_a_volume(&running, None).await;
    eu.set(|script| {
        script.deployment.insert(of.of.environment.clone(), Scripted::Waits);
    });
    let (admin, machine) = (of.admin.clone(), of.agent.target.clone());
    drain(&admin, &machine, json!({ "toTargetId": eu.target })).await.ok();
    eventually("the final round is verified", || {
        let running = &running;
        async move {
            let sql = "SELECT id FROM volume_copies WHERE final_round = 1 AND verified_round >= round";
            !copy_rows(running, sql).await.is_empty()
        }
    })
    .await;
    // The app wrote there before its rollout failed.
    eu.trees.lock().unwrap().get_mut(&volume).unwrap().write("written-there", b"after the start");
    let broken = Outcome { code: "rollout_failed".into(), message: "It ended.".into(), detail: None };
    eu.set(|script| {
        script.deployment.insert(of.of.environment.clone(), Scripted::Fails(broken));
    });
    eventually("the app serves on the source again", || {
        let running = &running;
        let (machine, environment) = (machine.clone(), of.of.environment.clone());
        async move {
            holds(running, &machine, &environment).await
                && copy_rows(running, "SELECT id FROM volume_copies WHERE ended_at IS NULL").await.is_empty()
        }
    })
    .await;
    let back = of.agent.trees.lock().unwrap().get(&volume).cloned().unwrap();
    assert_eq!(back.read("written-there"), Some(&b"after the start"[..]));
    assert_eq!(back.read("notes"), Some(&b"at the source"[..]));
    assert_eq!(of.environment().await["placement"]["targetId"], json!(machine));
    assert!(!holds(&running, &eu.target, &of.of.environment).await);
    assert!(volume_item(&running, &eu.target, &volume).await.is_none());
    assert_eq!(target(&admin, &machine).await["drain"]["blocked"], json!(1));
}

#[tokio::test]
async fn a_suspended_app_moves_by_its_binding_once_its_volume_is_copied() {
    let running = Running::sqlite().await;
    let (of, eu, volume) = with_a_volume(&running, None).await;
    let (admin, machine) = (of.admin.clone(), of.agent.target.clone());
    let path = format!("environments/{}", of.of.environment);
    assert_eq!(admin.post(&format!("{path}/suspend"), json!({})).await.ok()["suspended"], true);
    drain(&admin, &machine, json!({ "toTargetId": eu.target })).await.ok();
    eventually("the app moved", || {
        let (admin, machine) = (admin.clone(), machine.clone());
        async move { target(&admin, &machine).await["drain"]["remaining"] == json!(0) }
    })
    .await;
    let after = of.environment().await;
    assert_eq!((&after["placement"]["targetId"], &after["suspended"]), (&json!(eu.target), &json!(true)));
    // Nothing deployed it: its binding moved with its data.
    let moved = eu.trees.lock().unwrap().get(&volume).cloned().unwrap();
    assert_eq!(moved.read("notes"), Some(&b"at the source"[..]));
    assert_eq!(copy_rows(&running, "SELECT target_id AS id FROM volumes").await, [eu.target.clone()]);
    assert!(volume_item(&running, &machine, &volume).await.is_none());
}

/// How far a move carrying a volume went before the store was restored from a backup made before its drain.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Reached {
    /// It ended healthy.
    Healthy,
    /// The source stopped the app and sent the final round, which the destination took none of.
    FinalRoundSent,
    /// The destination verified the final round, started the app, which wrote there, and is still rolling it out.
    Started,
}

/// A target drained to `eu-2` with an app whose volume holds data, the store restored from a backup made before
/// the drain once the move `reached` how far it went. Both agents start again.
async fn restored_after_a_volume_move(reached: Reached) -> (Running, Stepped, FakeAgent, String, tempfile::TempDir) {
    let state = support::state_dir();
    let options = |port| Options { state: Some(state.path().to_owned()), port, ..Options::default() };
    let running = Running::start(options(None)).await.unwrap_or_else(|refusal| panic!("{refusal}"));
    let port: u16 = running.address.rsplit(':').next().unwrap().parse().unwrap();
    let mut of = Stepped::start(&running, storing(None)).await;
    of.agent.script().lock().unwrap().contract = with_directory();
    assert_eq!(text(&of.deploy("one").await, "status"), "healthy");
    let volume = copy_rows(&running, "SELECT id FROM volumes ORDER BY id").await.remove(0);
    of.agent.trees().lock().unwrap().entry(volume.clone()).or_default().write("notes", b"at the source");
    let mut eu = enrolled_agent(&of.admin, "eu-2", storing(None)).await;
    eu.script().lock().unwrap().contract = with_directory();
    turn(&of.host, &mut eu).await;
    let backup = state.path().join("backup.sqlite");
    let config_now = config(state.path(), &running.address);
    assert!(write_backup(&config_now, &backup).await.unwrap_or_else(|refusal| panic!("{refusal}")));
    if reached == Reached::Started {
        eu.script().lock().unwrap().deployment.insert(of.of.environment.clone(), Scripted::Waits);
    }
    drain(&of.admin, &of.agent.target_id().to_owned(), json!({ "toTargetId": eu.target_id() })).await.ok();
    match reached {
        Reached::Healthy => {
            let moved = |newest: &Value| newest["trigger"] == "drain" && newest["status"] == "healthy";
            until(&mut of, &mut eu, "the move is healthy", moved).await;
            for _ in 0..3 {
                of.catch_up().await;
                turn(&of.host, &mut eu).await;
            }
        }
        Reached::FinalRoundSent => {
            let cut = "SELECT id FROM volume_copies WHERE final_round = 1";
            for _ in 0..400 {
                if !copy_rows(&running, cut).await.is_empty() {
                    break;
                }
                turn(&of.host, &mut eu).await;
                of.catch_up().await;
            }
            // The source stops the app and sends the final round; the destination takes none of it.
            let stopped = "SELECT id FROM volume_copies WHERE stopped_at IS NOT NULL";
            let final_sent = |agent: &FakeAgent| {
                let observed = agent.observed().unwrap();
                observed
                    .volumes
                    .iter()
                    .any(|volume| volume.copy.as_ref().is_some_and(|copy| copy.complete && copy.sent_chunk.is_some()))
            };
            for _ in 0..400 {
                if !copy_rows(&running, stopped).await.is_empty() && final_sent(&of.agent) {
                    break;
                }
                of.catch_up().await;
            }
            assert!(final_sent(&of.agent), "the source never sent its final round");
        }
        Reached::Started => {
            let verified = "SELECT id FROM volume_copies WHERE final_round = 1 AND verified_round >= round";
            for _ in 0..400 {
                if !copy_rows(&running, verified).await.is_empty() {
                    break;
                }
                turn(&of.host, &mut eu).await;
                of.catch_up().await;
            }
            assert!(!copy_rows(&running, verified).await.is_empty(), "the destination never verified the final round");
            eu.trees().lock().unwrap().get_mut(&volume).unwrap().write("written-there", b"after the start");
        }
    }
    running.killed().await;
    restore(&config(state.path(), "http://localhost:1"), &backup).await.unwrap_or_else(|refusal| panic!("{refusal}"));
    let running = Running::start(options(Some(port))).await.unwrap_or_else(|refusal| panic!("{refusal}"));
    of.host = Arc::downgrade(&running.host);
    eu.restarted().unwrap();
    eu.poll().await.unwrap();
    of.agent.restarted().unwrap();
    (running, of, eu, volume, state)
}

#[tokio::test]
async fn a_restore_older_than_a_finished_volume_move_binds_the_app_and_its_volume_where_they_are() {
    let (running, mut of, mut eu, volume, _state) = restored_after_a_volume_move(Reached::Healthy).await;
    let (machine, to) = (of.agent.target_id().to_owned(), eu.target_id().to_owned());
    // Whichever reports first, the destination's report decides.
    for _ in 0..6 {
        of.catch_up().await;
        turn(&of.host, &mut eu).await;
    }
    let now = of.environment().await;
    assert_eq!(now["placement"]["targetId"], json!(to), "{now}");
    assert_eq!(copy_rows(&running, "SELECT target_id AS id FROM volumes").await, [to.clone()]);
    assert!(volume_item(&running, &to, &volume).await.is_some());
    // The source deleted its copy after the backup: it is never sent present there again.
    assert!(volume_item(&running, &machine, &volume).await.is_none());
    assert!(!of.agent.trees().lock().unwrap().contains_key(&volume));
    assert_eq!(eu.trees().lock().unwrap()[&volume].read("notes"), Some(&b"at the source"[..]));
    assert!(holds(&running, &to, &of.of.environment).await);
    assert!(!holds(&running, &machine, &of.of.environment).await);
}

#[tokio::test]
async fn a_restore_older_than_an_unfinished_volume_move_serves_on_the_source_and_the_destination_lets_go() {
    let (running, mut of, mut eu, volume, _state) = restored_after_a_volume_move(Reached::FinalRoundSent).await;
    let (machine, to) = (of.agent.target_id().to_owned(), eu.target_id().to_owned());
    for _ in 0..6 {
        of.catch_up().await;
        turn(&of.host, &mut eu).await;
    }
    let now = of.environment().await;
    assert_eq!(now["placement"]["targetId"], json!(machine), "{now}");
    assert!(holds(&running, &machine, &of.of.environment).await);
    assert!(!holds(&running, &to, &of.of.environment).await);
    assert!(volume_item(&running, &to, &volume).await.is_none());
    assert_eq!(volume_item(&running, &machine, &volume).await.unwrap()["copy"], Value::Null);
    assert_eq!(of.agent.trees().lock().unwrap()[&volume].read("notes"), Some(&b"at the source"[..]));
    assert!(!eu.trees().lock().unwrap().contains_key(&volume), "the destination keeps no copy");
}

#[tokio::test]
async fn a_restore_older_than_a_volume_move_whose_destination_started_and_failed_copies_back_what_it_wrote() {
    let (running, mut of, mut eu, volume, _state) = restored_after_a_volume_move(Reached::Started).await;
    let (machine, to) = (of.agent.target_id().to_owned(), eu.target_id().to_owned());
    let broken = Outcome { code: "rollout_failed".into(), message: "It ended.".into(), detail: None };
    eu.script().lock().unwrap().deployment.insert(of.of.environment.clone(), Scripted::Fails(broken));
    let live = "SELECT id FROM volume_copies WHERE ended_at IS NULL";
    for _ in 0..40 {
        of.catch_up().await;
        turn(&of.host, &mut eu).await;
        if holds(&running, &machine, &of.of.environment).await && copy_rows(&running, live).await.is_empty() {
            break;
        }
    }
    // The source serves again on what the destination wrote after it started there.
    assert!(holds(&running, &machine, &of.of.environment).await, "the source never serves again");
    assert!(copy_rows(&running, live).await.is_empty());
    let back = of.agent.trees().lock().unwrap()[&volume].clone();
    assert_eq!(back.read("written-there"), Some(&b"after the start"[..]));
    assert_eq!(back.read("notes"), Some(&b"at the source"[..]));
    assert_eq!(of.environment().await["placement"]["targetId"], json!(machine));
    assert_eq!(copy_rows(&running, "SELECT target_id AS id FROM volumes").await, [machine.clone()]);
    assert!(!holds(&running, &to, &of.of.environment).await);
    assert!(volume_item(&running, &to, &volume).await.is_none());
    assert!(!eu.trees().lock().unwrap().contains_key(&volume), "the destination keeps no copy");
}

#[tokio::test]
async fn a_restore_older_than_a_volume_move_still_on_its_way_decides_nothing_until_it_serves() {
    let (running, mut of, mut eu, volume, _state) = restored_after_a_volume_move(Reached::Started).await;
    let (machine, to) = (of.agent.target_id().to_owned(), eu.target_id().to_owned());
    for _ in 0..6 {
        of.catch_up().await;
        turn(&of.host, &mut eu).await;
    }
    // The destination is still rolling it out: it stays bound where it was, and what the destination holds of its
    // volume is recorded as it stands, not told as an orphan.
    assert_eq!(of.environment().await["placement"]["targetId"], json!(machine));
    assert_eq!(copy_rows(&running, "SELECT target_id AS id FROM volumes").await, [machine.clone()]);
    let recorded = "SELECT target_id AS id FROM orphans WHERE kind = 'volume' AND held_json IS NOT NULL";
    assert_eq!(copy_rows(&running, recorded).await, [to.clone()]);
    assert!(check(&of.admin, &to, "orphaned_volume").await.is_none());
    assert!(check(&of.admin, &to, "orphaned_environment").await.is_none());
    // Once it serves there, it is the destination's with its volume.
    eu.script().lock().unwrap().deployment.clear();
    for _ in 0..6 {
        of.catch_up().await;
        turn(&of.host, &mut eu).await;
    }
    assert_eq!(of.environment().await["placement"]["targetId"], json!(to));
    assert_eq!(copy_rows(&running, "SELECT target_id AS id FROM volumes").await, [to.clone()]);
    assert_eq!(eu.trees().lock().unwrap()[&volume].read("written-there"), Some(&b"after the start"[..]));
    assert!(copy_rows(&running, recorded).await.is_empty());
    assert!(!holds(&running, &machine, &of.of.environment).await);
}

/// A target drained to `eu-2` holding an app deleted within its 30 days with a volume of data, its binding and
/// volume moved there, and the store restored from a backup made before the drain. Both agents start again.
async fn restored_after_a_deleted_app_moved() -> (Running, Stepped, FakeAgent, String, tempfile::TempDir) {
    let state = support::state_dir();
    let options = |port| Options { state: Some(state.path().to_owned()), port, ..Options::default() };
    let running = Running::start(options(None)).await.unwrap_or_else(|refusal| panic!("{refusal}"));
    let port: u16 = running.address.rsplit(':').next().unwrap().parse().unwrap();
    let mut of = Stepped::start(&running, storing(None)).await;
    of.agent.script().lock().unwrap().contract = with_directory();
    assert_eq!(text(&of.deploy("one").await, "status"), "healthy");
    let volume = copy_rows(&running, "SELECT id FROM volumes ORDER BY id").await.remove(0);
    of.agent.trees().lock().unwrap().entry(volume.clone()).or_default().write("notes", b"at the source");
    of.admin.delete(&format!("environments/{}", of.of.environment)).await.ok();
    for _ in 0..3 {
        of.catch_up().await;
    }
    let mut eu = enrolled_agent(&of.admin, "eu-2", storing(None)).await;
    eu.script().lock().unwrap().contract = with_directory();
    turn(&of.host, &mut eu).await;
    let backup = state.path().join("backup.sqlite");
    let config_now = config(state.path(), &running.address);
    assert!(write_backup(&config_now, &backup).await.unwrap_or_else(|refusal| panic!("{refusal}")));
    drain(&of.admin, &of.agent.target_id().to_owned(), json!({ "toTargetId": eu.target_id() })).await.ok();
    let to = eu.target_id().to_owned();
    let bound = "SELECT target_id AS id FROM environments UNION ALL SELECT target_id AS id FROM volumes";
    for _ in 0..400 {
        let moved = copy_rows(&running, bound).await.iter().all(|target| *target == to);
        if moved && !of.agent.trees().lock().unwrap().contains_key(&volume) {
            break;
        }
        turn(&of.host, &mut eu).await;
        of.catch_up().await;
    }
    assert!(!of.agent.trees().lock().unwrap().contains_key(&volume), "the source kept its copy");
    running.killed().await;
    restore(&config(state.path(), "http://localhost:1"), &backup).await.unwrap_or_else(|refusal| panic!("{refusal}"));
    let running = Running::start(options(Some(port))).await.unwrap_or_else(|refusal| panic!("{refusal}"));
    of.host = Arc::downgrade(&running.host);
    eu.restarted().unwrap();
    eu.poll().await.unwrap();
    of.agent.restarted().unwrap();
    (running, of, eu, volume, state)
}

/// After either agent reported first, the deleted app and its volume are the destination's.
async fn the_deleted_app_is_where_its_volume_is(running: &Running, of: &mut Stepped, eu: &mut FakeAgent, volume: &str) {
    let (machine, to) = (of.agent.target_id().to_owned(), eu.target_id().to_owned());
    let bound = "SELECT target_id AS id FROM environments UNION ALL SELECT target_id AS id FROM volumes";
    assert_eq!(copy_rows(running, bound).await, [to.clone(), to.clone()]);
    assert!(volume_item(running, &to, volume).await.is_some());
    assert!(volume_item(running, &machine, volume).await.is_none());
    assert_eq!(eu.trees().lock().unwrap()[volume].read("notes"), Some(&b"at the source"[..]));
    assert!(check(&of.admin, &to, "orphaned_volume").await.is_none());
    let restored = of.admin.post(&format!("environments/{}/restore", of.of.environment), json!({})).await.ok();
    assert_eq!(restored["placement"]["targetId"], json!(to), "{restored}");
}

#[tokio::test]
async fn a_restore_older_than_a_drain_binds_a_deleted_app_where_its_only_volume_copy_is_when_the_source_reports_first()
{
    let (running, mut of, mut eu, volume, _state) = restored_after_a_deleted_app_moved().await;
    // The source holds none of the volume, which it says before the destination says anything: it is kept.
    for _ in 0..3 {
        of.catch_up().await;
    }
    let kept = "SELECT target_id AS id FROM volumes WHERE unheld_at IS NOT NULL";
    assert_eq!(copy_rows(&running, kept).await, [of.agent.target_id().to_owned()]);
    for _ in 0..3 {
        turn(&of.host, &mut eu).await;
        of.catch_up().await;
    }
    the_deleted_app_is_where_its_volume_is(&running, &mut of, &mut eu, &volume).await;
}

#[tokio::test]
async fn a_restore_older_than_a_drain_binds_a_deleted_app_where_its_only_volume_copy_is_when_it_reports_first() {
    let (running, mut of, mut eu, volume, _state) = restored_after_a_deleted_app_moved().await;
    turn(&of.host, &mut eu).await;
    // What the destination holds waits for the source's word, and is no orphan meanwhile.
    assert!(check(&of.admin, eu.target_id(), "orphaned_volume").await.is_none());
    for _ in 0..3 {
        of.catch_up().await;
        turn(&of.host, &mut eu).await;
    }
    the_deleted_app_is_where_its_volume_is(&running, &mut of, &mut eu, &volume).await;
}

/// The messages a deployment's events said, in order.
async fn said_of(running: &Running, deployment: &str) -> Vec<String> {
    let said: Result<Vec<String>, telo_control_plane::error::Failure> = in_read!(&running.host.store, tx => {
        let sql = "SELECT message FROM deployment_events WHERE deployment_id = ? ORDER BY seq";
        let mut said = Vec::new();
        for mut row in tx.all(sql, values![deployment]).await? {
            said.push(row.take::<String>("message")?);
        }
        Ok(said)
    });
    said.unwrap()
}

/// A control plane draining `machine`, whose app writes alone to a volume of data, to `eu-2`, both agents driven by
/// hand, eu-2 told to do with the move what `scripted` says.
async fn moving_a_volume(running: &Running, scripted: Scripted) -> (Stepped, FakeAgent, String) {
    let mut of = Stepped::start(running, storing(None)).await;
    of.agent.script().lock().unwrap().contract = with_directory();
    assert_eq!(text(&of.deploy("one").await, "status"), "healthy");
    let volume = copy_rows(running, "SELECT id FROM volumes ORDER BY id").await.remove(0);
    of.agent.trees().lock().unwrap().entry(volume.clone()).or_default().write("notes", b"at the source");
    let mut eu = enrolled_agent(&of.admin, "eu-2", storing(None)).await;
    eu.script().lock().unwrap().contract = with_directory();
    eu.script().lock().unwrap().deployment.insert(of.of.environment.clone(), scripted);
    turn(&of.host, &mut eu).await;
    drain(&of.admin, &of.agent.target_id().to_owned(), json!({ "toTargetId": eu.target_id() })).await.ok();
    (of, eu, volume)
}

#[tokio::test]
async fn a_copy_back_whose_sender_is_silent_gives_up_and_the_source_serves_on_what_it_stopped_with() {
    let running = Running::sqlite().await;
    let (mut of, mut eu, volume) = moving_a_volume(&running, Scripted::Waits).await;
    let verified = "SELECT id FROM volume_copies WHERE final_round = 1 AND verified_round >= round";
    for _ in 0..400 {
        if !copy_rows(&running, verified).await.is_empty() {
            break;
        }
        turn(&of.host, &mut eu).await;
        of.catch_up().await;
    }
    assert!(!copy_rows(&running, verified).await.is_empty(), "the destination never verified the final round");
    let moving = newest(&of.admin, &of.of.environment).await;
    // It starts there, writes, and fails; then its machine says nothing more.
    eu.trees().lock().unwrap().get_mut(&volume).unwrap().write("written-there", b"after the start");
    let broken = Outcome { code: "rollout_failed".into(), message: "It ended.".into(), detail: None };
    eu.script().lock().unwrap().deployment.insert(of.of.environment.clone(), Scripted::Fails(broken));
    turn(&of.host, &mut eu).await;
    assert!(!copy_rows(&running, "SELECT id FROM volume_copies WHERE back = 1 AND ended_at IS NULL").await.is_empty());
    for _ in 0..3 {
        of.catch_up().await;
    }
    let machine = of.agent.target_id().to_owned();
    // The source holds the app again, waiting on what comes back.
    assert!(holds(&running, &machine, &of.of.environment).await);
    assert_eq!(volume_item(&running, &machine, &volume).await.unwrap()["copy"]["role"], "receive");
    running.forward((TARGET_GONE_SECONDS + 1) * 1000 + AGENT_CONNECTED);
    for _ in 0..200 {
        if volume_item(&running, &machine, &volume).await.is_some_and(|item| item["copy"].is_null()) {
            break;
        }
        of.catch_up().await;
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    // The source's copy alone is cleared, so it starts on its data as it stopped, and the move says what was not
    // brought back.
    assert_eq!(volume_item(&running, &machine, &volume).await.unwrap()["copy"], Value::Null, "the source never starts");
    assert!(holds(&running, &machine, &of.of.environment).await);
    assert!(copy_rows(&running, "SELECT id FROM volume_copies WHERE ended_at IS NULL").await.is_empty());
    let kept = of.agent.trees().lock().unwrap()[&volume].clone();
    assert_eq!((kept.read("notes"), kept.read("written-there")), (Some(&b"at the source"[..]), None));
    let said = said_of(&running, &text(&moving, "id")).await;
    let given_up = "The app serves on machine again with its data as it was when it stopped there: what it wrote on \
                    eu-2, if it started there, was not brought back (eu-2 did not answer).";
    assert!(said.iter().any(|message| message == given_up), "{said:#?}");
    assert_eq!(of.environment().await["placement"]["targetId"], json!(machine));
}

/// What the store sends a target of an environment, its volume and its forward, read in one transaction: the
/// environment's item and the forward's (`None` where it is not sent present), and the volume's.
async fn sent_together(
    running: &Running,
    target: &str,
    environment: &str,
    volume: &str,
) -> (Option<Value>, Option<Value>, Option<Value>) {
    let read: Result<_, telo_control_plane::error::Failure> = in_read!(&running.host.store, tx => {
        let mut items = Vec::new();
        for (kind, id) in [("environment", environment), ("volume", volume), ("forward", environment)] {
            let sql = "SELECT present, item_json FROM desired_items WHERE target_id = ? AND kind = ? AND id = ? \
                       AND listed = 1";
            let item = match tx.get(sql, values![target, kind, id]).await? {
                Some(mut row) => {
                    let present = row.take::<bool>("present")?;
                    present.then(|| row.take::<String>("item_json")).transpose()?
                }
                None => None,
            };
            items.push(item.map(|json| serde_json::from_str::<Value>(&json)).transpose()?);
        }
        Ok((items.remove(0), items.remove(0), items.remove(0)))
    });
    read.unwrap()
}

#[tokio::test]
async fn a_copy_back_opens_with_the_source_holding_the_app_it_served_waiting_for_its_volume_and_forwarding_no_more() {
    let running = Running::sqlite().await;
    let mut of = Stepped::start(&running, storing(None)).await;
    let ports = json!({ "ports": [{ "name": "http", "env": "PORT", "default": 8080, "protocol": "http", "transport": "tcp", "exposure": "network" }] });
    let site = json!({
        "path": "site", "type": { "module": "Telo", "name": "PublicUrl" },
        "parameters": { "port": "http", "primary": true },
        "fields": { "url": { "env": "TELO_NEED_SITE__URL", "required": true } },
    });
    let data = with_directory().needs["needs"][0].clone();
    let contract = support::contract(ports, json!({ "needs": [site, data], "applications": [] }));
    of.agent.script().lock().unwrap().contract = contract.clone();
    let served = of.deploy("one").await;
    assert_eq!(text(&served, "status"), "healthy", "{served}");
    let volume = copy_rows(&running, "SELECT id FROM volumes ORDER BY id").await.remove(0);
    of.agent.trees().lock().unwrap().entry(volume.clone()).or_default().write("notes", b"at the source");
    let mut options = elsewhere("https://198.51.100.7");
    options.facts.storage_offerings = support::storage();
    let mut eu = enrolled_agent(&of.admin, "eu-2", options).await;
    eu.script().lock().unwrap().contract = contract;
    eu.script().lock().unwrap().deployment.insert(of.of.environment.clone(), Scripted::Waits);
    turn(&of.host, &mut eu).await;
    let (machine, environment) = (of.agent.target_id().to_owned(), of.of.environment.clone());
    drain(&of.admin, &machine, json!({ "toTargetId": eu.target_id() })).await.ok();
    let verified = "SELECT id FROM volume_copies WHERE final_round = 1 AND verified_round >= round";
    for _ in 0..400 {
        if !copy_rows(&running, verified).await.is_empty() {
            break;
        }
        turn(&of.host, &mut eu).await;
        of.catch_up().await;
    }
    assert!(!copy_rows(&running, verified).await.is_empty(), "the destination never verified the final round");
    let (stopped, _, forward) = sent_together(&running, &machine, &environment, &volume).await;
    assert!(stopped.is_none() && forward.is_some_and(|forward| !forward["routes"].as_array().unwrap().is_empty()));

    // It started there, wrote, and failed: the copy back opens in that one transaction.
    eu.trees().lock().unwrap().get_mut(&volume).unwrap().write("written-there", b"after the start");
    let broken = Outcome { code: "rollout_failed".into(), message: "It ended.".into(), detail: None };
    eu.script().lock().unwrap().deployment.insert(environment.clone(), Scripted::Fails(broken));
    turn(&of.host, &mut eu).await;
    let (present, received, forward) = sent_together(&running, &machine, &environment, &volume).await;
    let present = present.expect("the source holds the app again");
    assert_eq!(present["deployment"]["id"], served["id"], "{present}");
    let copy = &received.unwrap()["copy"];
    assert_eq!((&copy["role"], &copy["final"]), (&json!("receive"), &json!(true)), "{copy}");
    assert_eq!(forward, None, "the source forwards no more");

    // Once the source verified it, its copy is cleared and the destination's volume goes.
    for _ in 0..400 {
        if copy_rows(&running, "SELECT id FROM volume_copies WHERE ended_at IS NULL").await.is_empty() {
            break;
        }
        turn(&of.host, &mut eu).await;
        of.catch_up().await;
    }
    let (present, received, _) = sent_together(&running, &machine, &environment, &volume).await;
    assert!(present.is_some());
    assert_eq!(received.unwrap()["copy"], Value::Null);
    assert!(volume_absent(&running, eu.target_id(), &volume).await);
    assert_eq!(of.agent.trees().lock().unwrap()[&volume].read("written-there"), Some(&b"after the start"[..]));
    support::every_item_reads(&running).await;
}

#[tokio::test]
async fn a_volume_written_faster_than_it_is_copied_is_cut_over_all_the_same_and_its_move_says_so() {
    let running = Running::sqlite().await;
    let (mut of, mut eu, volume) = moving_a_volume(&running, Scripted::Succeeds).await;
    // Every round takes longer than one that converges, and none is shorter than the one before.
    let mut moving = Value::Null;
    for _ in 0..400 {
        moving = newest(&of.admin, &of.of.environment).await;
        if moving["trigger"] == "drain" && moving["finishedAt"].is_string() {
            break;
        }
        running.forward(VOLUME_COPY_CONVERGED_SECONDS * 1000 + 2000);
        turn(&of.host, &mut eu).await;
        of.catch_up().await;
    }
    assert_eq!((&moving["trigger"], &moving["status"]), (&json!("drain"), &json!("healthy")), "{moving}");
    let said = said_of(&running, &text(&moving, "id")).await;
    let forced = said.iter().find(|message| message.starts_with("Volume `data` changes faster than it is copied"));
    let forced = forced.unwrap_or_else(|| panic!("{said:#?}"));
    assert!(
        forced.ends_with("seconds while the rest is copied; requests waiting longer than 30 seconds are refused."),
        "{forced}"
    );
    assert_eq!(eu.trees().lock().unwrap()[&volume].read("notes"), Some(&b"at the source"[..]));
}

/// Whether a target is sent a volume absent.
async fn volume_absent(running: &Running, target: &str, volume: &str) -> bool {
    let found: Result<bool, telo_control_plane::error::Failure> = in_read!(&running.host.store, tx => {
        let sql = "SELECT 1 AS found FROM desired_items WHERE target_id = ? AND kind = 'volume' AND id = ? \
                   AND listed = 1 AND present = 0";
        tx.exists(sql, values![target, volume]).await
    });
    found.unwrap()
}

/// Runs SQL against the store, its values given.
async fn run_sql(running: &Running, sql: &str, values: Vec<telo_control_plane::store::Value>) {
    let done: Result<_, telo_control_plane::error::Failure> =
        telo_control_plane::in_write!(&running.host.store, tx => tx.run(sql, values.clone()).await);
    done.unwrap();
}

/// Turns the source until a copy of the volume has been sent its receiving side.
async fn until_received(running: &Running, of: &mut Stepped) {
    let receiving = "SELECT id FROM volume_copies WHERE receiving = 1 AND ended_at IS NULL";
    for _ in 0..400 {
        if !copy_rows(running, receiving).await.is_empty() {
            return;
        }
        of.catch_up().await;
    }
    panic!("no receiver was sent its side");
}

#[tokio::test]
async fn purging_a_deleted_app_whose_volume_moves_ends_the_copy_and_has_its_receiver_let_go() {
    let running = Running::sqlite().await;
    let mut of = Stepped::start(&running, storing(None)).await;
    of.agent.script().lock().unwrap().contract = with_directory();
    assert_eq!(text(&of.deploy("one").await, "status"), "healthy");
    let volume = copy_rows(&running, "SELECT id FROM volumes ORDER BY id").await.remove(0);
    of.agent.trees().lock().unwrap().entry(volume.clone()).or_default().write("notes", b"at the source");
    let environment = of.of.environment.clone();
    of.admin.delete(&format!("environments/{environment}")).await.ok();
    of.catch_up().await;
    // Its destination never asks: the copy stays where it begins.
    let eu = enrolled_agent(&of.admin, "eu-2", storing(None)).await;
    let machine = of.agent.target_id().to_owned();
    drain(&of.admin, &machine, json!({ "toTargetId": eu.target_id() })).await.ok();
    until_received(&running, &mut of).await;
    assert!(volume_item(&running, eu.target_id(), &volume).await.is_some());

    of.admin.delete(&format!("environments/{environment}?purge=true")).await.ok();
    assert!(copy_rows(&running, "SELECT id FROM volume_copies WHERE ended_at IS NULL").await.is_empty());
    assert!(volume_absent(&running, eu.target_id(), &volume).await, "the receiver is told to let go of it");
    let drained = target(&of.admin, &machine).await;
    assert_eq!((&drained["drain"]["moving"], &drained["drain"]["remaining"]), (&json!(0), &json!(0)), "{drained}");
    support::every_item_reads(&running).await;
}

#[tokio::test]
async fn deleting_a_detached_volume_while_it_moves_ends_its_copy_and_the_move_ends_healthy() {
    let running = Running::sqlite().await;
    let mut of = Stepped::start(&running, storing(None)).await;
    of.agent.script().lock().unwrap().contract = with_directory();
    assert_eq!(text(&of.deploy("one").await, "status"), "healthy");
    let volume = copy_rows(&running, "SELECT id FROM volumes ORDER BY id").await.remove(0);
    of.agent.trees().lock().unwrap().entry(volume.clone()).or_default().write("notes", b"at the source");
    // A version that declares no directory: the volume is detached, and moves all the same.
    of.agent.script().lock().unwrap().contract =
        support::contract(json!({}), json!({ "needs": [], "applications": [] }));
    assert_eq!(text(&of.deploy("two").await, "status"), "healthy");
    let mut eu = enrolled_agent(&of.admin, "eu-2", storing(None)).await;
    turn(&of.host, &mut eu).await;
    let machine = of.agent.target_id().to_owned();
    drain(&of.admin, &machine, json!({ "toTargetId": eu.target_id() })).await.ok();
    until_received(&running, &mut of).await;

    let path = format!("environments/{}/volumes/{volume}", of.of.environment);
    assert_eq!(of.admin.delete(&path).await.status, 202);
    assert!(copy_rows(&running, "SELECT id FROM volume_copies WHERE ended_at IS NULL").await.is_empty());
    assert!(volume_absent(&running, &machine, &volume).await);
    assert!(volume_absent(&running, eu.target_id(), &volume).await);
    let moved = until(&mut of, &mut eu, "the move ends", |newest| {
        newest["trigger"] == "drain" && newest["finishedAt"].is_string()
    })
    .await;
    assert_eq!(moved["status"], "healthy", "{moved}");
    assert_eq!(of.environment().await["placement"]["targetId"], json!(eu.target_id()));
}

#[tokio::test]
async fn a_copy_that_cannot_be_tended_leaves_every_other_to_be() {
    let running = Running::sqlite().await;
    let (of, eu, volume) = with_a_volume(&running, None).await;
    let (admin, machine) = (of.admin.clone(), of.agent.target.clone());
    let path = format!("environments/{}", of.of.environment);
    assert_eq!(admin.post(&format!("{path}/suspend"), json!({})).await.ok()["suspended"], true);
    // A copy whose environment is gone, tended first of all.
    run_sql(
        &running,
        "INSERT INTO volume_copies (id, volume_id, environment_id, sender_target_id, receiver_target_id, round, \
         final_round, back, receiving, round_asked_at, forced, rounds_asked, highest_chunk, applied_chunk, created_at) \
         VALUES ('vcp_0000000000000000000000', 'vol_0000000000000000000000', 'env_0000000000000000000000', ?, ?, 1, \
         1, 0, 0, 0, 0, 1, 0, 0, 0)",
        values![&machine, &eu.target],
    )
    .await;
    drain(&admin, &machine, json!({ "toTargetId": eu.target })).await.ok();
    eventually("the app moved by its binding", || {
        let (admin, machine) = (admin.clone(), machine.clone());
        async move { target(&admin, &machine).await["drain"]["remaining"] == json!(0) }
    })
    .await;
    assert_eq!(copy_rows(&running, "SELECT target_id AS id FROM volumes").await, [eu.target.clone()]);
    assert!(eu.trees.lock().unwrap().contains_key(&volume));
}

#[tokio::test]
async fn undraining_while_a_volume_s_rounds_converge_cancels_the_move_and_the_app_serves_where_it_was() {
    let running = Running::sqlite().await;
    let (mut of, mut eu, volume) = moving_a_volume(&running, Scripted::Succeeds).await;
    let machine = of.agent.target_id().to_owned();
    // Every round takes longer than one that converges; the second is never sent.
    let put_in_place = "SELECT id FROM volume_copies WHERE verified_round >= 1 AND stopped_at IS NULL";
    for _ in 0..400 {
        let newest = newest(&of.admin, &of.of.environment).await;
        let applied = newest["status"] == "applying" || newest["status"] == "progressing";
        if applied && !copy_rows(&running, put_in_place).await.is_empty() {
            break;
        }
        running.forward(VOLUME_COPY_CONVERGED_SECONDS * 1000 + 2000);
        turn(&of.host, &mut eu).await;
        if copy_rows(&running, "SELECT id FROM volume_copies WHERE verified_round >= 1").await.is_empty() {
            of.catch_up().await;
        }
    }
    let moving = newest(&of.admin, &of.of.environment).await;
    assert!(moving["status"] == "applying" || moving["status"] == "progressing", "{moving}");
    assert!(copy_rows(&running, "SELECT id FROM volume_copies WHERE converged_at IS NOT NULL").await.is_empty());

    of.admin.delete(&format!("targets/{machine}/drain")).await.ok();
    let canceled = newest(&of.admin, &of.of.environment).await;
    assert_eq!((&canceled["id"], &canceled["status"]), (&moving["id"], &json!("canceled")), "{canceled}");
    assert!(copy_rows(&running, "SELECT id FROM volume_copies WHERE ended_at IS NULL").await.is_empty());
    assert_eq!(of.environment().await["placement"]["targetId"], json!(machine));
    assert!(holds(&running, &machine, &of.of.environment).await);
    assert!(!holds(&running, eu.target_id(), &of.of.environment).await);
    assert!(volume_item(&running, eu.target_id(), &volume).await.is_none());
    assert_eq!(volume_item(&running, &machine, &volume).await.unwrap()["copy"], Value::Null);
}

#[tokio::test]
async fn an_app_running_nothing_moves_with_every_volume_it_has_those_no_agent_heard_of_included() {
    let running = Running::sqlite().await;
    let of = Deploying::with(&running, storing(None)).await;
    let eu = Working::start(enrolled_agent(&of.admin, "eu-2", storing(None)).await);
    let (admin, machine) = (of.admin.clone(), of.agent.target.clone());
    // Never deployed: a volume is chosen for its need, and no agent was ever sent it.
    let path = format!("environments/{}/volumes/by-need/data", of.of.environment);
    admin.json(Method::PUT, &path, &[], json!({ "sizeGib": 1 })).await.ok();
    assert_eq!(copy_rows(&running, "SELECT id FROM volumes WHERE generation = 0").await.len(), 1);
    drain(&admin, &machine, json!({ "toTargetId": eu.target })).await.ok();
    eventually("the app moved", || {
        let (admin, machine) = (admin.clone(), machine.clone());
        async move { target(&admin, &machine).await["drain"]["remaining"] == json!(0) }
    })
    .await;
    assert_eq!(of.environment().await["placement"]["targetId"], json!(eu.target));
    assert_eq!(copy_rows(&running, "SELECT target_id AS id FROM volumes").await, [eu.target.clone()]);
}

/// A drain of an app whose volume its source says holds 25 600 MiB to `eu-2`, whose disk is 102 400 MiB with 51 200
/// free; once round 1 is verified, eu-2 has 25 600 free and holds as much, and the source says the volume holds
/// `at_the_end`. How the move ends.
async fn room_at_the_cut_over(at_the_end: u64) -> Value {
    let running = Running::sqlite().await;
    let mut of = Stepped::start(&running, storing(None)).await;
    of.agent.script().lock().unwrap().contract = with_directory();
    assert_eq!(text(&of.deploy("one").await, "status"), "healthy");
    let volume = copy_rows(&running, "SELECT id FROM volumes ORDER BY id").await.remove(0);
    of.agent.trees().lock().unwrap().entry(volume.clone()).or_default().write("notes", b"at the source");
    of.agent.script().lock().unwrap().used_mib.insert(volume.clone(), 25_600);
    let disk = telo_agent_protocol::Disk { total_mib: 102_400, free_mib: 51_200 };
    let mut eu = enrolled_agent(&of.admin, "eu-2", storing(Some(disk))).await;
    eu.script().lock().unwrap().contract = with_directory();
    eu.script().lock().unwrap().used_mib.insert(volume.clone(), 25_600);
    turn(&of.host, &mut eu).await;
    drain(&of.admin, &of.agent.target_id().to_owned(), json!({ "toTargetId": eu.target_id() })).await.ok();
    let verified = "SELECT id FROM volume_copies WHERE verified_round >= 1";
    for _ in 0..400 {
        if !copy_rows(&running, verified).await.is_empty() {
            break;
        }
        turn(&of.host, &mut eu).await;
        of.catch_up().await;
    }
    assert!(!copy_rows(&running, verified).await.is_empty(), "round 1 was never verified");
    assert!(newest(&of.admin, &of.of.environment).await["finishedAt"].is_null(), "the first check passes");
    eu.facts.disk = Some(telo_agent_protocol::Disk { total_mib: 102_400, free_mib: 25_600 });
    of.agent.script().lock().unwrap().used_mib.insert(volume.clone(), at_the_end);
    of.catch_up().await;
    until(&mut of, &mut eu, "the move ends", |newest| newest["trigger"] == "drain" && newest["finishedAt"].is_string())
        .await
}

#[tokio::test]
async fn the_room_at_the_cut_over_counts_only_what_the_destination_does_not_hold_yet() {
    for at_the_end in [25_600, 40_960] {
        let moved = room_at_the_cut_over(at_the_end).await;
        assert_eq!(moved["status"], "healthy", "{at_the_end}: {moved}");
    }
}

#[tokio::test]
async fn a_cut_over_the_destination_has_no_room_for_fails_naming_every_number() {
    let moved = room_at_the_cut_over(41_000).await;
    assert_eq!((&moved["status"], &moved["error"]["code"]), (&json!("failed"), &json!("storage_unavailable")));
    assert_eq!(
        moved["error"]["detail"],
        "eu-2 has 25 600 MiB free; this app's volumes need 15 400 MiB more there, copies already on their way to it \
         need 0 MiB, and it keeps 10 % (10 240 MiB) free.",
    );
}

/// The generation of the volume item an agent holds, as its last report said.
fn reported_generation(agent: &FakeAgent, volume: &str) -> u64 {
    let observed = agent.observed().unwrap();
    observed.volumes.iter().find(|one| one.volume_id == volume).map_or(0, |one| one.generation)
}

/// The generation and the copy of the volume item a target is sent, present or absent.
async fn sent_volume(running: &Running, target: &str, volume: &str) -> (i64, Value) {
    let item: Result<(i64, String), telo_control_plane::error::Failure> = in_read!(&running.host.store, tx => {
        let sql = "SELECT generation, item_json FROM desired_items WHERE target_id = ? AND kind = 'volume' AND id = ? \
                   AND listed = 1";
        let mut row = tx.get(sql, values![target, volume]).await?.expect("an item");
        Ok((row.take::<i64>("generation")?, row.take::<String>("item_json")?))
    });
    let (generation, json) = item.unwrap();
    (generation, serde_json::from_str::<Value>(&json).unwrap()["copy"].clone())
}

/// A number the store answers.
async fn number(running: &Running, sql: &str) -> i64 {
    let read: Result<i64, telo_control_plane::error::Failure> = in_read!(&running.host.store, tx => {
        tx.get(sql, values![]).await?.expect("a row").take::<i64>("found")
    });
    read.unwrap()
}

#[tokio::test]
async fn a_restore_taken_during_a_copy_moves_its_round_ahead_and_the_move_ends_healthy_with_the_data() {
    use telo_control_plane::backups::AHEAD;
    let state = support::state_dir();
    let options = |port| Options { state: Some(state.path().to_owned()), port, ..Options::default() };
    let running = Running::start(options(None)).await.unwrap_or_else(|refusal| panic!("{refusal}"));
    let port: u16 = running.address.rsplit(':').next().unwrap().parse().unwrap();
    let mut of = Stepped::start(&running, storing(None)).await;
    of.agent.script().lock().unwrap().contract = with_directory();
    assert_eq!(text(&of.deploy("one").await, "status"), "healthy");
    let volume = copy_rows(&running, "SELECT id FROM volumes ORDER BY id").await.remove(0);
    of.agent.trees().lock().unwrap().entry(volume.clone()).or_default().write("notes", b"at the source");
    let mut eu = enrolled_agent(&of.admin, "eu-2", storing(None)).await;
    eu.script().lock().unwrap().contract = with_directory();
    turn(&of.host, &mut eu).await;
    drain(&of.admin, &of.agent.target_id().to_owned(), json!({ "toTargetId": eu.target_id() })).await.ok();
    // Rounds that take long: after round 1 a second is asked, and the move is put in place meanwhile.
    let second = "SELECT id FROM volume_copies WHERE round = 2 AND verified_round = 1";
    for _ in 0..400 {
        let newest = newest(&of.admin, &of.of.environment).await;
        let applied = newest["status"] == "applying" || newest["status"] == "progressing";
        if applied && !copy_rows(&running, second).await.is_empty() {
            break;
        }
        running.forward(VOLUME_COPY_CONVERGED_SECONDS * 1000 + 2000);
        turn(&of.host, &mut eu).await;
        if copy_rows(&running, "SELECT id FROM volume_copies WHERE verified_round >= 1").await.is_empty() {
            of.catch_up().await;
        }
    }
    assert!(!copy_rows(&running, second).await.is_empty(), "round 2 was never asked");
    let backup = state.path().join("backup.sqlite");
    let config_now = config(state.path(), &running.address);
    assert!(write_backup(&config_now, &backup).await.unwrap_or_else(|refusal| panic!("{refusal}")));
    // The source sends round 2 whole and the receiver applies it, neither of which the backup knows.
    of.agent.trees().lock().unwrap().get_mut(&volume).unwrap().write("notes", b"written during round 2");
    of.catch_up().await;
    let highest_before = number(&running, "SELECT max(highest_chunk) AS found FROM volume_copies").await;
    turn(&of.host, &mut eu).await;
    running.killed().await;
    restore(&config(state.path(), "http://localhost:1"), &backup).await.unwrap_or_else(|refusal| panic!("{refusal}"));
    let running = Running::start(options(Some(port))).await.unwrap_or_else(|refusal| panic!("{refusal}"));
    of.host = Arc::downgrade(&running.host);
    eu.restarted().unwrap();
    of.agent.restarted().unwrap();
    assert_eq!(number(&running, "SELECT round AS found FROM volume_copies").await, 2 + AHEAD);
    assert_eq!(number(&running, "SELECT rounds_asked AS found FROM volume_copies").await, 2);
    let restored_highest = number(&running, "SELECT highest_chunk AS found FROM volume_copies").await;
    assert!(restored_highest > highest_before, "{restored_highest} is not above {highest_before}");

    // Each side holds its item above what the restored store sends; once it says so, it is sent again above that,
    // naming the round the restore moved ahead.
    let (machine, to) = (of.agent.target_id().to_owned(), eu.target_id().to_owned());
    let held = (reported_generation(&of.agent, &volume), reported_generation(&eu, &volume));
    let sent_after = |agent: &FakeAgent| {
        let observed = agent.observed().unwrap();
        let copy = observed.volumes.iter().find(|one| one.volume_id == volume).and_then(|one| one.copy.clone());
        copy.filter(|copy| copy.round >= 2 + AHEAD as u64 && copy.complete).and_then(|copy| copy.sent_chunk)
    };
    let mut first_sent = None;
    for _ in 0..40 {
        of.catch_up().await;
        first_sent = sent_after(&of.agent);
        if first_sent.is_some() {
            break;
        }
    }
    // The round asked is sent whole from its first chunk, numbered above every number given before the restore.
    assert_eq!(first_sent, Some(restored_highest as u64 + 1));
    for _ in 0..3 {
        turn(&of.host, &mut eu).await;
    }
    let (source_generation, source_copy) = sent_volume(&running, &machine, &volume).await;
    let (destination_generation, destination_copy) = sent_volume(&running, &to, &volume).await;
    assert!(source_generation > held.0 as i64, "{source_generation} is not above {}", held.0);
    assert!(destination_generation > held.1 as i64, "{destination_generation} is not above {}", held.1);
    assert!(source_copy["round"].as_i64().unwrap() >= 2 + AHEAD, "{source_copy}");
    assert!(destination_copy["round"].as_i64().unwrap() >= 2 + AHEAD, "{destination_copy}");
    let moved = until(&mut of, &mut eu, "the move ends", |newest| {
        newest["trigger"] == "drain" && newest["finishedAt"].is_string()
    })
    .await;
    assert_eq!(moved["status"], "healthy", "{moved}");
    for _ in 0..3 {
        of.catch_up().await;
        turn(&of.host, &mut eu).await;
    }
    let there = eu.trees().lock().unwrap()[&volume].clone();
    assert_eq!(there.read("notes"), Some(&b"written during round 2"[..]));
    assert_eq!(copy_rows(&running, "SELECT target_id AS id FROM volumes").await, [to.clone()]);
    assert!(!of.agent.trees().lock().unwrap().contains_key(&volume), "the source keeps no copy");
}

#[tokio::test]
async fn a_restore_older_than_a_finished_volume_move_keeps_the_volume_for_the_destination_when_the_source_reports_first(
) {
    let (running, mut of, mut eu, volume, _state) = restored_after_a_volume_move(Reached::Healthy).await;
    let (machine, to) = (of.agent.target_id().to_owned(), eu.target_id().to_owned());
    for _ in 0..3 {
        of.catch_up().await;
    }
    // The source deleted its copy after the backup and says the app runs on eu-2: the volume is kept, sent nowhere.
    let kept = "SELECT target_id AS id FROM volumes WHERE unheld_at IS NOT NULL AND state = 'failing'";
    assert_eq!(copy_rows(&running, kept).await, [machine.clone()]);
    assert!(volume_item(&running, &machine, &volume).await.is_none());
    assert!(!of.agent.trees().lock().unwrap().contains_key(&volume));
    let listed = of.admin.get(&format!("environments/{}/volumes", of.of.environment)).await.ok();
    let listed = &listed["items"][0];
    assert_eq!(
        (&listed["state"], &listed["capacityGib"], &listed["directory"]),
        (&json!("failing"), &Value::Null, &Value::Null)
    );
    assert!(check(&of.admin, &machine, "moved_environment").await.is_some());
    for _ in 0..3 {
        turn(&of.host, &mut eu).await;
        of.catch_up().await;
    }
    // eu-2 reports it: the app and the same volume are adopted there.
    assert_eq!(of.environment().await["placement"]["targetId"], json!(to));
    assert_eq!(copy_rows(&running, "SELECT target_id AS id FROM volumes WHERE unheld_at IS NULL").await, [to.clone()]);
    assert_eq!(copy_rows(&running, "SELECT id FROM volumes").await, [volume.clone()]);
    assert!(volume_item(&running, &to, &volume).await.is_some());
    assert!(check(&of.admin, &to, "orphaned_volume").await.is_none());
    assert!(volume_item(&running, &machine, &volume).await.is_none());
    assert_eq!(eu.trees().lock().unwrap()[&volume].read("notes"), Some(&b"at the source"[..]));
}

#[tokio::test]
async fn a_volume_no_machine_holds_since_a_restore_refuses_every_deployment_until_it_is_deleted() {
    let (running, mut of, eu, volume, _state) = restored_after_a_volume_move(Reached::Healthy).await;
    let machine = of.agent.target_id().to_owned();
    // eu-2 stays off: it is given nothing to prepare.
    run_sql(&running, "UPDATE targets SET grants_json = '[]' WHERE id = ?", values![eu.target_id()]).await;
    for _ in 0..3 {
        of.catch_up().await;
    }
    let shop = support::archive("Shop", b"two");
    of.admin.put_archive(&of.of.project, &shop.digest, shop.bytes).await.ok();
    let body = json!({ "version": { "type": "archive", "digest": shop.digest }, "runtime": { "telo": "0.150.0" } });
    let path = format!("environments/{}/deployments", of.of.environment);
    let key = telo_control_plane::random::random_hex().unwrap();
    let refused = of.admin.json(Method::POST, &path, &[("idempotency-key", &key)], body.clone()).await;
    assert_eq!(refused.refused(), (409, "storage_unavailable"));
    let detail = text(&refused.body, "detail");
    assert!(
        detail.contains(&format!("volume `{volume}` (need `data`) was deleted on machine"))
            && detail.contains("machine says the app moved to eu-2; bring eu-2 back")
            && detail.contains(&format!("telo deploy volumes delete shop {volume}")),
        "{detail}"
    );
    let restart = of
        .admin
        .json(
            Method::POST,
            &format!("environments/{}/restart", of.of.environment),
            &[("idempotency-key", &key)],
            json!({}),
        )
        .await;
    assert_eq!(restart.refused(), (409, "storage_unavailable"));
    for _ in 0..3 {
        of.catch_up().await;
    }
    assert!(volume_item(&running, &machine, &volume).await.is_none(), "never sent present where it is bound");
    assert!(!of.agent.trees().lock().unwrap().contains_key(&volume));

    // Deleted, the need starts empty with a volume of its own.
    assert_eq!(of.admin.delete(&format!("environments/{}/volumes/{volume}", of.of.environment)).await.status, 202);
    assert!(copy_rows(&running, "SELECT id FROM volumes").await.is_empty());
    let made = of.operate("deployments", body).await;
    assert_eq!(text(&of.settle(&made).await, "status"), "healthy");
    let now = copy_rows(&running, "SELECT id FROM volumes").await;
    assert_eq!(now.len(), 1);
    assert_ne!(now[0], volume);
    assert_eq!(copy_rows(&running, "SELECT target_id AS id FROM volumes").await, [machine]);
}

#[tokio::test]
async fn a_volume_no_machine_holds_since_a_restore_goes_once_its_target_runs_a_version_not_mounting_it() {
    let state = support::state_dir();
    let options = |port| Options { state: Some(state.path().to_owned()), port, ..Options::default() };
    let running = Running::start(options(None)).await.unwrap_or_else(|refusal| panic!("{refusal}"));
    let port: u16 = running.address.rsplit(':').next().unwrap().parse().unwrap();
    let mut of = Stepped::start(&running, storing(None)).await;
    of.agent.script().lock().unwrap().contract = with_directory();
    assert_eq!(text(&of.deploy("one").await, "status"), "healthy");
    let volume = copy_rows(&running, "SELECT id FROM volumes ORDER BY id").await.remove(0);
    let backup = state.path().join("backup.sqlite");
    assert!(write_backup(&config(state.path(), &running.address), &backup)
        .await
        .unwrap_or_else(|refusal| panic!("{refusal}")));
    // After the backup: a version mounting nothing, and the volume it left deleted on the machine.
    of.agent.script().lock().unwrap().contract =
        support::contract(json!({}), json!({ "needs": [], "applications": [] }));
    assert_eq!(text(&of.deploy("two").await, "status"), "healthy");
    assert_eq!(of.admin.delete(&format!("environments/{}/volumes/{volume}", of.of.environment)).await.status, 202);
    for _ in 0..3 {
        of.catch_up().await;
    }
    assert!(copy_rows(&running, "SELECT id FROM volumes").await.is_empty());
    running.killed().await;
    restore(&config(state.path(), "http://localhost:1"), &backup).await.unwrap_or_else(|refusal| panic!("{refusal}"));
    let running = Running::start(options(Some(port))).await.unwrap_or_else(|refusal| panic!("{refusal}"));
    of.host = Arc::downgrade(&running.host);
    of.agent.restarted().unwrap();
    for _ in 0..3 {
        of.catch_up().await;
    }
    // It runs the version that mounts nothing: the volume it holds none of is gone, and nothing waits for it.
    assert!(copy_rows(&running, "SELECT id FROM volumes").await.is_empty());
    assert!(volume_item(&running, of.agent.target_id(), &volume).await.is_none());
    let made = of.operate("restart", json!({})).await;
    assert_eq!(text(&of.settle(&made).await, "status"), "healthy");
}

#[tokio::test]
async fn a_drained_target_s_base_domains_cannot_be_changed() {
    let running = Running::sqlite().await;
    let (admin, store) = (running.admin().await, &running.host.store);
    let (source, destination) = (support::enrolled(store, &admin, "eu-1").await, support::enrolled(store, &admin, "eu-2").await);
    drain(&admin, &source, json!({ "toTargetId": destination })).await.ok();
    let path = format!("targets/{source}");
    let version = admin.get(&path).await.ok()["version"].to_string();
    let headers = [("if-match", format!("\"{version}\""))];
    let headers = headers.each_ref().map(|(name, value)| (*name, value.as_str()));
    let refused = admin.json(Method::PATCH, &path, &headers, json!({ "baseDomains": ["lab.internal"] })).await;
    let (status, _) = refused.refused();
    assert_eq!((status, refused.body["errors"][0]["pointer"].clone()), (422, json!("/body/baseDomains")));
}
