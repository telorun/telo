//! Editor sessions: the runner protocol at `/runner/v1`, placement, the lifecycle and its refusals, what a target's
//! agent is sent of a session and what its reports become, against a fake agent.

mod support;

use std::time::Duration;

use serde_json::{json, Value};
use support::holder::Holder;
use support::runner_schema::conforms_event;
use support::{enrolled_agent, postgres, released, text, Client, Options, Running};
use telo_agent_protocol::fake_agent::{FakeAgent, FakeAgentOptions, Scripted};
use telo_agent_protocol::{
    Capability, CapabilityStatus, DesiredSession, ObservedSessionAgent, Outcome, Resources, RunState,
    SessionAgentProblem, SessionFacts, SessionRouteState, SessionSealedFor,
};
use telo_control_plane::bounds::SECOND;
use telo_control_plane::sign_in_commands::remove_user;
use telo_control_plane::{in_read, in_write};
use telorun_deploy_protocol::EventStreamDecoder;
use telorun_http_transport::http::{Method, Request};
use telorun_http_transport::{Body, Deadlines, EgressPolicy, HttpClient, IncomingBody};

fn shop() -> Value {
    json!([{ "name": "shop", "entryRelativePath": "./telo.yaml",
             "ports": [{ "port": 8080, "protocol": "http", "transport": "tcp", "exposure": "network", "env": "PORT" }] }])
}

/// A fake agent of a machine that takes sessions, each claiming 1 GiB and a core.
fn session_agent() -> FakeAgentOptions {
    let mut options = FakeAgentOptions {
        features: vec!["sessions".into()],
        ..FakeAgentOptions::default()
    };
    let available = Capability {
        status: CapabilityStatus::Available,
        code: None,
        message: "wildcard *.eu-1.example.com".into(),
    };
    options
        .facts
        .capabilities
        .insert("sessions".into(), available);
    options.facts.isolated = Some(true);
    options.facts.sessions = Some(SessionFacts {
        resources: Some(Resources {
            memory_mib: 1024,
            cpu_millicores: 1000,
        }),
        containers: None,
        user: None,
    });
    options
}

/// A target whose agent takes sessions, `max` of them.
async fn session_target(admin: &Client, name: &str, max: i64) -> (FakeAgent, String) {
    let agent = enrolled_agent(admin, name, session_agent()).await;
    let target = agent.target_id().to_owned();
    set_max(admin, &target, max).await;
    (agent, target)
}

async fn set_max(admin: &Client, target: &str, max: i64) -> Value {
    let version = admin.get(&format!("targets/{target}")).await.ok()["version"].to_string();
    let etag = format!("\"{version}\"");
    let answer = admin
        .json(
            Method::PATCH,
            &format!("targets/{target}"),
            &[("if-match", &etag)],
            json!({ "sessions": { "max": max } }),
        )
        .await;
    answer.ok()
}

async fn started(options: Options) -> Running {
    let running = Running::start(options)
        .await
        .unwrap_or_else(|refusal| panic!("{refusal}"));
    released(&running.host.store, "0.150.0").await;
    running
}

/// The session's item as its agent holds it.
fn item(agent: &FakeAgent, id: &str) -> telo_agent_protocol::PresentSession {
    match agent.session(id) {
        Some(DesiredSession::Present(present)) => present.clone(),
        other => panic!("{other:?}"),
    }
}

/// Reads what is wanted, and reports.
async fn step(agent: &mut FakeAgent) {
    tokio::time::timeout(Duration::from_secs(10), agent.poll())
        .await
        .expect("a poll")
        .unwrap();
    agent.report().await.unwrap();
}

/// A session's event stream, open.
struct Stream {
    body: IncomingBody,
    decoder: EventStreamDecoder,
    read: std::collections::VecDeque<(String, Value)>,
}

impl Stream {
    async fn open(holder: &Holder, id: &str, after: i64) -> Self {
        let request = holder.request(
            &Method::GET,
            &format!("sessions/{id}/events?lastEventId={after}"),
        );
        let http = HttpClient::tcp(None, EgressPolicy::open());
        let answer = http
            .send(request.body(Body::empty()).unwrap(), Deadlines::default())
            .await
            .unwrap();
        assert_eq!(answer.status(), 200);
        Self {
            body: answer.into_body(),
            decoder: EventStreamDecoder::new(),
            read: Default::default(),
        }
    }

    async fn next(&mut self) -> Option<(String, Value)> {
        self.within().await.expect("an event")
    }

    /// The next event, `None` at the end; `Err` when none came within 10 seconds.
    async fn within(&mut self) -> Result<Option<(String, Value)>, tokio::time::error::Elapsed> {
        while self.read.is_empty() {
            let chunk = tokio::time::timeout(Duration::from_secs(10), self.body.chunk()).await?;
            let Some(chunk) = chunk.unwrap() else {
                return Ok(None);
            };
            for event in self.decoder.push(&chunk).unwrap() {
                self.read.push_back((
                    event.id.unwrap_or_default(),
                    serde_json::from_str(&event.data).unwrap(),
                ));
            }
        }
        Ok(self.read.pop_front())
    }

    /// Every event until one of `kind` (`type`, then `status.kind` or `state`), that one included.
    async fn until(&mut self, kind: &str, of: &str) -> Vec<Value> {
        let mut seen = Vec::new();
        loop {
            let Ok(next) = self.within().await else {
                panic!("no {kind} {of} came: {seen:?}")
            };
            let Some((_, event)) = next else { break };
            let matched = event["type"] == kind
                && (event["status"]["kind"] == of || event["state"] == of || of.is_empty());
            seen.push(event);
            if matched {
                return seen;
            }
        }
        panic!("the stream ended before a {kind} {of}: {seen:?}");
    }
}

#[tokio::test]
async fn discovery_names_the_runner_and_its_features_name_what_it_serves() {
    let running = started(Options::default()).await;
    let discovery = Client::of(&running.address)
        .send(
            Request::get(format!("{}/.well-known/telo-deploy", running.address))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .ok();
    assert_eq!(
        discovery["runner"],
        format!("{}/runner/v1/", running.address)
    );
    assert!(discovery["features"]
        .as_array()
        .unwrap()
        .contains(&json!("sessions")));
    let capabilities = Client::of(&running.address)
        .send(
            Request::get(format!("{}/runner/v1/capabilities", running.address))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .ok();
    assert_eq!(capabilities["features"]["io"], json!(["tty", "streams"]));
    assert_eq!(capabilities["identity"]["resource"], json!(running.address));
}

#[tokio::test]
async fn the_control_plane_is_named_as_its_operator_set_else_by_its_host() {
    async fn named(options: Options) -> (String, Value, Value) {
        let running = started(options).await;
        let client = Client::of(&running.address);
        let get = |path: &str| Request::get(format!("{}{path}", running.address)).body(Body::empty()).unwrap();
        let discovery = client.send(get("/.well-known/telo-deploy")).await.ok();
        let capabilities = client.send(get("/runner/v1/capabilities")).await.ok();
        (running.address.clone(), discovery["name"].clone(), capabilities["displayName"].clone())
    }
    let (address, name, display) = named(Options::default()).await;
    let host = address.split("://").nth(1).unwrap().split(':').next().unwrap().to_owned();
    assert_eq!((name, display), (json!(host), json!(host)));
    let mut options = Options::default();
    options.variables.push(("TELO_CONTROL_PLANE_NAME", "Acme Cloud".to_owned()));
    let (_, name, display) = named(options).await;
    assert_eq!((name, display), (json!("Acme Cloud"), json!("Acme Cloud")));
}

#[tokio::test]
async fn only_an_accounts_access_token_holds_a_session() {
    let running = started(Options::default()).await;
    let admin = running.admin().await;
    let url = format!("{}/runner/v1/sessions", running.address);
    let none = Client::of(&running.address)
        .send(Request::get(&url).body(Body::empty()).unwrap())
        .await;
    assert_eq!(
        (none.status, none.body["code"].as_str()),
        (401, Some("session_auth_required"))
    );
    assert_eq!(none.headers["www-authenticate"], "DPoP algs=\"ES256\"");
    let deploy_token = admin
        .send(
            admin
                .request(Method::GET, "x")
                .uri(&url)
                .body(Body::empty())
                .unwrap(),
        )
        .await;
    assert_eq!(
        (deploy_token.status, deploy_token.body["code"].as_str()),
        (401, Some("session_auth_required"))
    );
}

#[tokio::test]
async fn no_target_that_takes_a_session_names_each_target_and_why() {
    let running = started(Options::default()).await;
    let admin = running.admin().await;
    // One whose agent runs no sessions, one at max 0.
    let _old = enrolled_agent(&admin, "local", FakeAgentOptions::default()).await;
    let (_lab, _) = session_target(&admin, "lab-2", 0).await;
    let ana = Holder::of(&running, "ana@example.com").await;
    let refused = ana.create("shop", shop()).await;
    assert_eq!(
        (refused.status, refused.body["code"].as_str()),
        (409, Some("session_target_missing"))
    );
    assert_eq!(
        refused.body["detail"],
        "No target takes sessions: local (sessions_unavailable: its agent runs no sessions), lab-2 (max 0). An admin \
         gives a target a wildcard certificate, or runs `telo deploy targets update <target> --max-sessions <n>`."
    );
}

#[tokio::test]
async fn a_session_is_placed_runs_and_its_stream_follows_its_front() {
    for database in [None, postgres().await] {
        let running = started(Options::on(database)).await;
        let admin = running.admin().await;
        let (mut agent, target) = session_target(&admin, "eu-1", 4).await;
        let ana = Holder::of(&running, "ana@example.com").await;
        let created = ana.create("shop", shop()).await;
        assert_eq!(created.status, 201, "{}", created.body);
        let id = text(&created.body, "sessionId");
        assert_eq!(
            created.body["streamUrl"],
            format!("{}/runner/v1/sessions/{id}/events", running.address)
        );
        let again = ana.create("shop", shop()).await;
        assert_eq!(
            (
                again.status,
                again.body["code"].as_str(),
                again.body["sessionId"].as_str()
            ),
            (409, Some("session_exists"), Some(id.as_str()))
        );

        // What its agent is sent: the front's desired state, the hosts under the target's base domain, the runtime.
        step(&mut agent).await;
        let sent = item(&agent, &id);
        assert_eq!(
            (sent.owner.as_str(), sent.origin.as_str()),
            (
                ana.account.as_str(),
                format!("https://{id}.eu-1.example.com").as_str()
            )
        );
        assert_eq!(sent.authority.issuer, running.address);
        assert!(
            !sent.authority.keys.is_empty()
                && ["tauri://localhost", "http://tauri.localhost", "https://tauri.localhost"]
                    .iter()
                    .all(|desktop| sent.authority.origins.contains(&(*desktop).to_owned()))
        );
        let app = &sent.apps[0];
        assert_eq!(
            (app.entry.as_str(), app.ports[0].env.as_str()),
            ("telo.yaml", "PORT")
        );
        assert_eq!(
            app.ports[0].host.as_deref(),
            Some(format!("8080-{id}.eu-1.example.com").as_str())
        );
        assert_eq!(app.runtime.telo, "0.150.0");
        assert!(!sent.suspended);

        let mut stream = Stream::open(&ana, &id, 0).await;
        assert_eq!(stream.next().await.unwrap().1["status"]["kind"], "starting");
        // Its front said hello and its app is ready: running, with the front's features.
        agent.report().await.unwrap();
        let running_status = stream.until("status", "running").await.pop().unwrap();
        assert_eq!(
            running_status["status"]["sessionUrl"],
            format!("https://{id}.eu-1.example.com")
        );
        assert_eq!(
            running_status["status"]["sessionFeatures"],
            json!(["workspace", "io", "debug"])
        );
        assert_eq!(
            running_status["status"]["endpoints"][0]["url"],
            format!("https://8080-{id}.eu-1.example.com")
        );
        stream.until("app", "ready").await;

        // A run is desired state keyed by its id, its environment sealed to the agent alone.
        let run = ana
            .call(
                Method::POST,
                &format!("sessions/{id}/apps/shop/run"),
                Some(json!({ "env": { "STRIPE_KEY": "sk_test" }, "io": "tty", "cols": 120, "rows": 40 })),
            )
            .await;
        assert_eq!(run.status, 202, "{}", run.body);
        let run_id = text(&run.body, "runId");
        let active = ana
            .call(
                Method::POST,
                &format!("sessions/{id}/apps/shop/run"),
                Some(json!({ "env": {}, "io": "tty" })),
            )
            .await;
        assert_eq!(
            (active.status, active.body["code"].as_str()),
            (409, Some("run_active"))
        );
        step(&mut agent).await;
        let asked = item(&agent, &id).apps[0].run.clone().unwrap();
        assert_eq!(
            (asked.run_id.as_str(), asked.state),
            (run_id.as_str(), RunState::Running)
        );
        let sealed_for = SessionSealedFor::run(&target, &id, &run_id);
        let env = agent
            .opened_session_inputs(&sealed_for, asked.env.as_ref().unwrap())
            .unwrap();
        assert_eq!(&*env.values["STRIPE_KEY"].value, "sk_test");
        agent.report().await.unwrap();
        let started = stream.until("app", "running").await.pop().unwrap();
        assert_eq!(started["runId"], json!(run_id));
        let document = ana
            .call(Method::GET, &format!("sessions/{id}"), None)
            .await
            .ok();
        assert_eq!(
            (
                document["apps"][0]["state"].as_str(),
                document["apps"][0]["runId"].as_str()
            ),
            (Some("running"), Some(run_id.as_str()))
        );

        // A run event of the front is the stream's as it is; a forged one is dropped.
        agent.session_event(&id, json!({ "type": "run", "app": "shop", "generation": 1, "phase": "started", "trigger": "run", "telo": "0.150.0" })).unwrap();
        agent
            .session_event(&id, json!({ "type": "debug", "app": "shop", "frame": {} }))
            .unwrap();
        agent.report().await.unwrap();
        let generation = stream.until("run", "").await.pop().unwrap();
        assert_eq!(generation["telo"], "0.150.0");

        // Stopping is desired state too; deleting ends the stream `stopped`.
        let stopped = ana
            .call(Method::POST, &format!("sessions/{id}/apps/shop/stop"), None)
            .await
            .ok();
        assert_eq!(stopped["runId"], json!(run_id));
        step(&mut agent).await;
        assert_eq!(
            item(&agent, &id).apps[0].run.as_ref().unwrap().state,
            RunState::Stopped
        );
        let ended = stream.until("app", "ready").await.pop().unwrap();
        assert_eq!(ended["ended"]["runId"], json!(run_id));
        assert_eq!(
            ana.call(Method::DELETE, &format!("sessions/{id}"), None)
                .await
                .status,
            204
        );
        stream.until("status", "stopped").await;
        assert!(stream.next().await.is_none());
        assert_eq!(
            ana.call(Method::GET, &format!("sessions/{id}"), None)
                .await
                .status,
            404
        );
        // Its record goes once its agent removed what it held.
        step(&mut agent).await;
        assert!(matches!(
            agent.session(&id),
            Some(DesiredSession::Absent(_))
        ));
        agent.report().await.unwrap();
        let gone = in_read!(&running.host.store, tx => tx.exists("SELECT 1 AS found FROM sessions WHERE id = ?", telo_control_plane::values![&id]).await).unwrap();
        assert!(!gone);
    }
}

#[tokio::test]
async fn another_accounts_session_answers_as_none_and_its_origin_gets_no_token() {
    let running = started(Options::default()).await;
    let admin = running.admin().await;
    let (_agent, _) = session_target(&admin, "eu-1", 4).await;
    let ana = Holder::of(&running, "ana@example.com").await;
    let bo = Holder::of(&running, "bo@example.com").await;
    let id = text(&ana.create("shop", shop()).await.ok(), "sessionId");
    let theirs = bo.call(Method::GET, &format!("sessions/{id}"), None).await;
    assert_eq!(
        (theirs.status, theirs.body["code"].as_str()),
        (404, Some("not_found"))
    );
    assert_eq!(
        bo.call(Method::GET, "sessions", None).await.ok()["sessions"],
        json!([])
    );
    let origin = format!("https://{id}.eu-1.example.com");
    let owned = ana.token_for(&origin).await.ok();
    let claims = owned["access_token"]
        .as_str()
        .unwrap()
        .split('.')
        .nth(1)
        .unwrap()
        .to_owned();
    let claims: Value =
        serde_json::from_slice(&telorun_deploy_protocol::decode_base64url(&claims).unwrap())
            .unwrap();
    assert_eq!(
        (claims["aud"].as_str(), claims["sub"].as_str()),
        (Some(origin.as_str()), Some(ana.account.as_str()))
    );
    let refused = bo.token_for(&origin).await;
    assert_eq!(
        (refused.status, refused.body["error"].as_str()),
        (400, Some("invalid_target"))
    );
}

#[tokio::test]
async fn a_resume_is_refused_on_a_full_target_on_one_that_takes_none_and_past_the_owners_cap() {
    let options = Options {
        variables: vec![("TELO_CONTROL_PLANE_MAX_SESSIONS_PER_OWNER", "1".to_owned())],
        ..Options::default()
    };
    let running = started(options).await;
    let admin = running.admin().await;
    let (mut agent, target) = session_target(&admin, "eu-1", 1).await;
    let ana = Holder::of(&running, "ana@example.com").await;
    let bo = Holder::of(&running, "bo@example.com").await;
    let shop = text(&ana.create("shop", shop()).await.ok(), "sessionId");
    let over = ana.create("billing", json!([])).await;
    assert_eq!(
        (over.status, over.body["code"].as_str()),
        (429, Some("too_many_sessions"))
    );
    assert_eq!(
        over.body["detail"],
        "You have 1 running sessions, the most this control plane allows. Suspend one first."
    );
    assert_eq!(
        ana.call(Method::POST, &format!("sessions/{shop}/suspend"), None)
            .await
            .status,
        202
    );
    step(&mut agent).await;
    assert!(item(&agent, &shop).suspended);
    // Lowering max stops nothing; bo's session takes the one slot.
    let billing = text(&bo.create("billing", json!([])).await.ok(), "sessionId");
    let full = ana
        .call(Method::POST, &format!("sessions/{shop}/resume"), None)
        .await;
    assert_eq!(
        (full.status, full.body["code"].as_str()),
        (503, Some("overloaded"))
    );
    assert_eq!(
        full.body["detail"],
        "eu-1 runs 1 of 1 sessions. Try again shortly."
    );
    assert_eq!(full.headers["retry-after"], "60");
    set_max(&admin, &target, 0).await;
    let unavailable = ana
        .call(Method::POST, &format!("sessions/{shop}/resume"), None)
        .await;
    assert_eq!(
        (unavailable.status, unavailable.body["code"].as_str()),
        (409, Some("session_target_unavailable"))
    );
    assert_eq!(
        unavailable.body["detail"],
        "eu-1 no longer takes sessions. Start this workspace's session anew; its app data and agent conversation are lost."
    );
    let still = bo
        .call(Method::GET, &format!("sessions/{billing}"), None)
        .await
        .ok();
    assert_eq!(still["status"]["kind"], "starting");
    set_max(&admin, &target, 2).await;
    assert_eq!(
        ana.call(Method::POST, &format!("sessions/{shop}/resume"), None)
            .await
            .status,
        202
    );
    step(&mut agent).await;
    let resumed = item(&agent, &shop);
    assert!(!resumed.suspended);
}

#[tokio::test]
async fn deleting_a_target_deletes_its_sessions_and_removing_an_account_its_own() {
    let running = started(Options::default()).await;
    let admin = running.admin().await;
    let (mut agent, target) = session_target(&admin, "eu-1", 4).await;
    let ana = Holder::of(&running, "ana@example.com").await;
    let bo = Holder::of(&running, "bo@example.com").await;
    let shop = text(&ana.create("shop", shop()).await.ok(), "sessionId");
    let billing = text(&bo.create("billing", json!([])).await.ok(), "sessionId");
    let listed = admin.get(&format!("targets/{target}/sessions")).await.ok();
    let owners: Vec<(&str, &str)> = listed["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|item| {
            (
                item["owner"]["name"].as_str().unwrap(),
                item["workspace"].as_str().unwrap(),
            )
        })
        .collect();
    assert_eq!(
        owners,
        [("ana@example.com", "shop"), ("bo@example.com", "billing")]
    );
    let shown = admin.get(&format!("targets/{target}")).await.ok();
    assert_eq!(shown["sessions"], json!({ "max": 4, "running": 2 }));
    assert_eq!(shown["isolated"], true);
    assert_eq!(
        shown["capabilities"]["desktopHost"]["code"],
        "desktop_host_unavailable"
    );

    // Removing an account deletes its sessions; its agent is asked to remove each, and the item goes once it did.
    assert!(remove_user(&running.host.store, "bo@example.com")
        .await
        .unwrap());
    step(&mut agent).await;
    assert!(matches!(
        agent.session(&billing),
        Some(DesiredSession::Absent(_))
    ));
    step(&mut agent).await;
    let item_left = in_read!(&running.host.store, tx => tx.exists("SELECT 1 AS found FROM desired_items WHERE id = ? AND listed = 1", telo_control_plane::values![&billing]).await).unwrap();
    assert!(!item_left);

    let mut stream = Stream::open(&ana, &shop, 0).await;
    assert_eq!(admin.delete(&format!("targets/{target}")).await.status, 202);
    stream.until("status", "stopped").await;
    assert_eq!(
        ana.call(Method::GET, &format!("sessions/{shop}"), None)
            .await
            .status,
        404
    );
}

#[tokio::test]
async fn an_idle_session_and_one_past_six_hours_are_suspended() {
    let running = started(Options::default()).await;
    let admin = running.admin().await;
    let (mut agent, _) = session_target(&admin, "eu-1", 4).await;
    let ana = Holder::of(&running, "ana@example.com").await;
    let idle = text(&ana.create("shop", shop()).await.ok(), "sessionId");
    step(&mut agent).await;
    running.forward(301 * SECOND);
    telo_control_plane::model::sessions::tend(&running.host, "test")
        .await
        .unwrap();
    ana.renew().await;
    let suspended = ana
        .call(Method::GET, &format!("sessions/{idle}"), None)
        .await
        .ok();
    assert_eq!(suspended["status"]["kind"], "suspended");
    // Resumed and read every minute, it still ends at six hours.
    assert_eq!(
        ana.call(Method::POST, &format!("sessions/{idle}/resume"), None)
            .await
            .status,
        202
    );
    for _ in 0..(6 * 60) {
        running.forward(60 * SECOND);
        in_write!(&running.host.store, tx => telo_control_plane::model::sessions::touch(&tx, &idle).await).unwrap();
    }
    telo_control_plane::model::sessions::tend(&running.host, "test")
        .await
        .unwrap();
    ana.renew().await;
    let ended = ana
        .call(Method::GET, &format!("sessions/{idle}"), None)
        .await
        .ok();
    assert_eq!(ended["status"]["kind"], "suspended");
}

#[tokio::test]
async fn an_open_request_waits_for_the_routing_before_it_and_is_classified_by_what_is_routed() {
    let running = started(Options::default()).await;
    let admin = running.admin().await;
    let (mut agent, _) = session_target(&admin, "eu-1", 4).await;
    let ana = Holder::of(&running, "ana@example.com").await;
    let id = text(&ana.create("shop", shop()).await.ok(), "sessionId");
    step(&mut agent).await;
    agent.report().await.unwrap();
    let run = ana
        .call(
            Method::POST,
            &format!("sessions/{id}/apps/shop/run"),
            Some(json!({ "env": {}, "io": "streams" })),
        )
        .await
        .ok();
    step(&mut agent).await;
    let mut stream = Stream::open(&ana, &id, 0).await;
    stream.until("app", "running").await;
    assert_eq!(run["runId"].as_str().map(str::len), Some(28));
    // The router has not programmed the port yet: the requests are held behind it.
    agent.script().lock().unwrap().session_routes = SessionRouteState::Pending;
    agent.session_event(&id, json!({ "type": "openUrl", "app": "shop", "generation": 1, "url": format!("https://8080-{id}.eu-1.example.com/cart") })).unwrap();
    agent
        .session_event(
            &id,
            json!({ "type": "openUrl", "app": "shop", "generation": 1, "url": "http://localhost:9999/" }),
        )
        .unwrap();
    agent
        .session_event(&id, json!({ "type": "openUrl", "app": "shop", "generation": 1, "url": "file:///etc/passwd" }))
        .unwrap();
    agent.report().await.unwrap();
    let held = in_read!(&running.host.store, tx => {
        let row = tx.get("SELECT count(*) AS held FROM session_opens", telo_control_plane::values![]).await?;
        row.unwrap().take::<i64>("held")
    })
    .unwrap();
    assert_eq!(held, 2);
    agent.script().lock().unwrap().session_routes = SessionRouteState::Programmed;
    agent.report().await.unwrap();
    let opened = stream.until("openUrl", "").await.pop().unwrap();
    assert_eq!(
        (opened["reach"].as_str(), opened["port"].as_u64()),
        (Some("public"), Some(8080))
    );
    let local = stream.until("openUrl", "").await.pop().unwrap();
    assert_eq!(
        (local["reach"].as_str(), local["port"].as_u64()),
        (Some("unrouted"), Some(9999))
    );
}

#[tokio::test]
async fn a_session_runs_once_its_origin_is_routed_and_a_route_after_changes_no_status() {
    let running = started(Options::default()).await;
    let admin = running.admin().await;
    let (mut agent, _) = session_target(&admin, "eu-1", 4).await;
    let ana = Holder::of(&running, "ana@example.com").await;
    let id = text(&ana.create("shop", shop()).await.ok(), "sessionId");
    let origin = format!("{id}.eu-1.example.com");
    let why = "The session router is not started yet.";
    let route_origin = |agent: &FakeAgent, state: SessionRouteState| {
        let reason = (state == SessionRouteState::Pending).then(|| why.to_owned());
        agent.script().lock().unwrap().session_origin = (state, reason);
    };
    let status = |document: Value| document["status"]["kind"].clone();

    // Its front is up, its origin not routed yet: still starting, the origin's route told with why and no port.
    route_origin(&agent, SessionRouteState::Pending);
    step(&mut agent).await;
    let mut stream = Stream::open(&ana, &id, 0).await;
    let seen = stream.until("route", "pending").await;
    seen.iter().for_each(conforms_event);
    assert_eq!(
        seen.last().unwrap(),
        &json!({ "type": "route", "host": origin, "state": "pending", "reason": why })
    );
    assert_eq!(status(ana.call(Method::GET, &format!("sessions/{id}"), None).await.ok()), "starting");

    // The next report says it is routed: the route, then `running`.
    route_origin(&agent, SessionRouteState::Programmed);
    agent.report().await.unwrap();
    let seen = stream.until("status", "running").await;
    seen.iter().for_each(conforms_event);
    let routed = json!({ "type": "route", "host": origin, "state": "programmed" });
    assert_eq!(seen.iter().rev().nth(1), Some(&routed), "{seen:?}");

    // Unrouted again and routed again, after `running`: each only a route, the session running throughout.
    route_origin(&agent, SessionRouteState::Pending);
    agent.report().await.unwrap();
    assert_eq!(status(ana.call(Method::GET, &format!("sessions/{id}"), None).await.ok()), "running");
    route_origin(&agent, SessionRouteState::Programmed);
    agent.report().await.unwrap();
    let after = stream.until("route", "programmed").await;
    after.iter().for_each(conforms_event);
    assert_eq!(
        after,
        vec![json!({ "type": "route", "host": origin, "state": "pending", "reason": why }), routed]
    );
}

#[tokio::test]
async fn a_failed_workload_fails_the_session_with_why_and_a_resume_rebuilds_it() {
    let running = started(Options::default()).await;
    let admin = running.admin().await;
    let (mut agent, _) = session_target(&admin, "eu-1", 4).await;
    let ana = Holder::of(&running, "ana@example.com").await;
    let id = text(&ana.create("shop", shop()).await.ok(), "sessionId");
    let outcome = Outcome {
        code: "apply_failed".into(),
        message: "The session's workload could not be made.".into(),
        detail: None,
    };
    agent.script().lock().unwrap().sessions = Scripted::Fails(outcome);
    step(&mut agent).await;
    let mut stream = Stream::open(&ana, &id, 0).await;
    let failed = stream.until("status", "failed").await.pop().unwrap();
    assert_eq!(
        failed["status"]["message"],
        "The session's workload could not be made."
    );
    assert!(stream.next().await.is_none());
    agent.script().lock().unwrap().sessions = Scripted::Succeeds;
    assert_eq!(
        ana.call(Method::POST, &format!("sessions/{id}/resume"), None)
            .await
            .status,
        202
    );
    step(&mut agent).await;
    agent.report().await.unwrap();
    let document = ana
        .call(Method::GET, &format!("sessions/{id}"), None)
        .await
        .ok();
    assert_eq!(document["status"]["kind"], "running");
}

#[tokio::test]
async fn a_request_is_held_to_its_shape_first() {
    let running = started(Options::default()).await;
    let admin = running.admin().await;
    let (_agent, _) = session_target(&admin, "eu-1", 4).await;
    let ana = Holder::of(&running, "ana@example.com").await;
    let no_env = json!([{ "name": "shop", "entryRelativePath": "telo.yaml",
                          "ports": [{ "port": 8080, "protocol": "http", "transport": "tcp", "exposure": "network" }] }]);
    let refused = ana.create("shop", no_env).await;
    assert_eq!(
        (refused.status, refused.body["code"].as_str()),
        (400, Some("validation_failed"))
    );
    assert_eq!(
        refused.body["errors"][0]["pointer"],
        "/body/apps/0/ports/0/env"
    );
    let agent = ana
        .call(
            Method::POST,
            "sessions",
            Some(json!({ "workspace": "shop", "apps": [], "agent": "assistant" })),
        )
        .await;
    assert_eq!(
        (agent.status, agent.body["code"].as_str()),
        (400, Some("unknown_agent"))
    );
    // The resume-secret credential is gone: neither its member nor its adoption route is served.
    let secret = ana
        .call(
            Method::POST,
            "sessions",
            Some(json!({ "workspace": "shop", "apps": [], "resumeSecret": "s" })),
        )
        .await;
    assert_eq!(
        (secret.status, secret.body["code"].as_str(), secret.body["errors"][0]["pointer"].as_str()),
        (400, Some("validation_failed"), Some("/body/resumeSecret"))
    );
    let adopt = ana
        .call(Method::POST, "sessions/x/owner", Some(json!({ "resumeSecret": "s" })))
        .await;
    assert_eq!((adopt.status, adopt.body["code"].as_str()), (404, Some("not_found")));
}

#[tokio::test]
async fn an_unreleased_telo_is_the_configured_image_s_never_a_release_s() {
    let running = started(Options::default()).await;
    let admin = running.admin().await;
    let (_agent, _) = session_target(&admin, "eu-1", 4).await;
    let ana = Holder::of(&running, "ana@example.com").await;
    let mut apps = shop();
    apps[0]["telo"] = json!("0.150.0+unreleased");
    let refused = ana.create("shop", apps).await;
    assert_eq!(
        (refused.status, refused.body["code"].as_str()),
        (400, Some("telo_version_unavailable"))
    );
    assert_eq!(refused.body["reason"], "this control plane runs no unreleased telo", "{}", refused.body);
}

#[tokio::test]
async fn a_desktop_app_is_refused_where_no_desktop_app_runs() {
    let running = started(Options::default()).await;
    let mut of = support::Stepped::start(&running, FakeAgentOptions::default()).await;
    let need = json!({ "path": "desktop", "type": { "module": "Telo", "name": "DesktopHost" }, "parameters": {}, "fields": {} });
    of.agent.script().lock().unwrap().contract =
        support::contract(json!({}), json!({ "needs": [need], "applications": [] }));
    let refused = of.deploy("one").await;
    assert_eq!(
        (text(&refused, "status").as_str(), &refused["error"]["code"]),
        ("failed", &json!("desktop_host_unavailable")),
        "{refused}"
    );
    assert_eq!(
        refused["error"]["detail"],
        "machine: Only This computer runs desktop apps."
    );
}

/// A control plane offering the session agent `assistant` on port 8790; its file is kept while it runs.
async fn offering_an_agent(release: bool) -> (Running, tempfile::NamedTempFile) {
    let file = tempfile::NamedTempFile::new().unwrap();
    std::fs::write(
        file.path(),
        "name: assistant\ntitle: Telo assistant\ndescription: Edits manifests.\nport: 8790\nportEnv: PORT\ntokenEnv: ASSISTANT_TOKEN\nsource: oci://ghcr.io/telorun/authoring-agent:0.12.0\n",
    )
    .unwrap();
    let mut options = Options::on(None);
    options.variables.push(("TELO_CONTROL_PLANE_SESSION_AGENT_FILE", file.path().display().to_string()));
    let running = match release {
        true => started(options).await,
        false => Running::start(options).await.unwrap_or_else(|refusal| panic!("{refusal}")),
    };
    (running, file)
}

impl Stream {
    /// The next `running` status, every event before it and it held to the schema.
    async fn running(&mut self) -> Value {
        let seen = self.until("status", "running").await;
        seen.iter().for_each(conforms_event);
        seen.last().unwrap()["status"].clone()
    }
}

#[tokio::test]
async fn the_agent_is_an_optional_member_told_by_its_front_and_its_endpoint_there_only_while_it_is_available() {
    let (running, _file) = offering_an_agent(true).await;
    let admin = running.admin().await;
    let (mut agent, target) = session_target(&admin, "eu-1", 4).await;
    let ana = Holder::of(&running, "ana@example.com").await;
    let created = ana
        .call(Method::POST, "sessions", Some(json!({ "workspace": "shop", "apps": shop(), "agent": "assistant" })))
        .await;
    assert_eq!(created.status, 201, "{}", created.body);
    let id = text(&created.body, "sessionId");
    step(&mut agent).await;
    let sent = item(&agent, &id);
    let first = sent.agent.clone().unwrap();
    assert_eq!((first.port, first.port_env.as_str(), first.token_env.as_str()), (8790, "PORT", "ASSISTANT_TOKEN"));

    let mut stream = Stream::open(&ana, &id, 0).await;
    agent.report().await.unwrap();
    let status = stream.running().await;
    assert_eq!((&status["agentStatus"], &status["agent"]), (&json!({ "state": "starting", "restarts": 0 }), &Value::Null));
    stream.until("app", "ready").await;
    let run = ana.call(Method::POST, &format!("sessions/{id}/apps/shop/run"), Some(json!({ "env": {}, "io": "streams" }))).await;
    assert_eq!(run.status, 202, "{}", run.body);
    let run_id = text(&run.body, "runId");

    // Its process runs, and then its port answers: its endpoint and token are told.
    agent.session_event(&id, json!({ "type": "agent", "state": "running" })).unwrap();
    agent.session_event(&id, json!({ "type": "agent", "state": "available" })).unwrap();
    agent.report().await.unwrap();
    let status = stream.running().await;
    assert_eq!(status["agentStatus"], json!({ "state": "available", "restarts": 0 }));
    assert_eq!(status["agent"]["url"], format!("https://8790-{id}.eu-1.example.com"));
    assert!(status["agent"]["token"].as_str().unwrap().starts_with("sat_"));

    // It ends: unavailable, why said by the control plane, and the session runs on; started again, it counts.
    agent.session_event(&id, json!({ "type": "agent", "state": "ended", "code": 1 })).unwrap();
    agent.report().await.unwrap();
    let status = stream.running().await;
    let exited = json!({ "state": "unavailable", "restarts": 0, "code": "agent_exited", "reason": "Its process ended with status 1.", "ended": { "code": 1 } });
    assert_eq!((&status["agentStatus"], &status["agent"]), (&exited, &Value::Null));
    agent.session_event(&id, json!({ "type": "agent", "state": "running" })).unwrap();
    agent.report().await.unwrap();
    assert_eq!(stream.running().await["agentStatus"], json!({ "state": "starting", "restarts": 1, "ended": { "code": 1 } }));
    agent.session_event(&id, json!({ "type": "agent", "state": "unavailable", "reason": "its port 8790 accepted no connection within 60 seconds" })).unwrap();
    agent.report().await.unwrap();
    assert_eq!(
        stream.running().await["agentStatus"],
        json!({ "state": "unavailable", "restarts": 1, "code": "agent_unanswered", "reason": "Its port 8790 accepted no connection within 60 seconds.", "ended": { "code": 1 } })
    );
    agent.session_event(&id, json!({ "type": "agent", "state": "available" })).unwrap();
    agent.report().await.unwrap();
    let status = stream.running().await;
    assert_eq!(status["agentStatus"], json!({ "state": "available", "restarts": 1, "ended": { "code": 1 } }));
    assert!(status["agent"].is_object());

    // What the front says of an ending is a cause, never served as it is said: a path stays out of the status, a
    // deliberate slot replacement is starting and not a failed start, and an ending told of no status is exited.
    for (reason, expected) in [
        ("its slot cannot be started: open /var/lib/telo/slot-7: permission denied", json!({ "state": "unavailable", "code": "agent_start_failed", "reason": "Its process could not be started." })),
        ("its slot was replaced", json!({ "state": "starting" })),
        ("the process ended", json!({ "state": "unavailable", "code": "agent_exited", "reason": "Its process ended." })),
    ] {
        agent.session_event(&id, json!({ "type": "agent", "state": "ended", "reason": reason })).unwrap();
        agent.report().await.unwrap();
        let told = stream.running().await["agentStatus"].clone();
        let mut wanted = expected;
        wanted["restarts"] = json!(1);
        if reason != "the process ended" {
            wanted["ended"] = json!({ "code": 1 });
        }
        assert_eq!(told, wanted, "{reason}");
        assert!(!told.to_string().contains("/var/lib"), "{told}");
    }
    agent.session_event(&id, json!({ "type": "agent", "state": "running" })).unwrap();
    agent.report().await.unwrap();
    stream.running().await;
    agent.session_event(&id, json!({ "type": "agent", "state": "available" })).unwrap();
    agent.report().await.unwrap();
    assert_eq!(stream.running().await["agentStatus"]["state"], "available");

    // Its agent cannot give it to the front, as it says of the item now: that wins over what the front said.
    step(&mut agent).await;
    let problem = ObservedSessionAgent { code: SessionAgentProblem::AgentStartFailed, reason: "Its secrets could not be opened.".into() };
    agent.script().lock().unwrap().session_agent = Some(problem);
    agent.report().await.unwrap();
    let status = stream.running().await;
    let failed = json!({ "state": "unavailable", "restarts": 2, "code": "agent_start_failed", "reason": "Its secrets could not be opened." });
    assert_eq!((&status["agentStatus"], &status["agent"]), (&failed, &Value::Null));
    agent.script().lock().unwrap().session_agent = None;
    agent.report().await.unwrap();
    assert_eq!(stream.running().await["agentStatus"]["state"], "available");

    // The same name again starts it fresh: a new token, its count begun again, and no run lost.
    let changed = ana.call(Method::PUT, &format!("sessions/{id}/agent"), Some(json!({ "name": "assistant" }))).await;
    assert_eq!(changed.status, 202, "{}", changed.body);
    step(&mut agent).await;
    let after = item(&agent, &id);
    assert_ne!(after.agent.unwrap().sealed, first.sealed);
    assert_eq!((after.created_at, after.apps[0].run.as_ref().map(|run| run.run_id.clone())), (sent.created_at, Some(run_id)));
    let status = stream.running().await;
    assert_eq!((&status["agentStatus"], &status["agent"]), (&json!({ "state": "starting", "restarts": 0 }), &Value::Null));
    // The document names the agent asked for, and its status says nothing of it.
    let document = ana.call(Method::GET, &format!("sessions/{id}"), None).await.ok();
    assert_eq!((&document["agent"], document["status"].get("agentStatus")), (&json!("assistant"), None));
    let _ = target;
}

#[tokio::test]
async fn an_app_declaring_the_agent_s_port_wins_and_the_agent_starts_once_none_does() {
    let (running, _file) = offering_an_agent(true).await;
    let admin = running.admin().await;
    let (mut agent, _) = session_target(&admin, "eu-1", 4).await;
    let ana = Holder::of(&running, "ana@example.com").await;
    let clashing = json!([{ "name": "shop", "entryRelativePath": "./telo.yaml",
        "ports": [{ "port": 8790, "protocol": "http", "transport": "tcp", "exposure": "network", "env": "PORT" }] }]);
    let created =
        ana.call(Method::POST, "sessions", Some(json!({ "workspace": "shop", "apps": clashing, "agent": "assistant" }))).await;
    assert_eq!(created.status, 201, "{}", created.body);
    let id = text(&created.body, "sessionId");
    let document = ana.call(Method::GET, &format!("sessions/{id}"), None).await.ok();
    assert_eq!(document["agent"], "assistant");
    step(&mut agent).await;
    assert!(item(&agent, &id).agent.is_none());
    let mut stream = Stream::open(&ana, &id, 0).await;
    agent.report().await.unwrap();
    let clash = json!({ "state": "unavailable", "restarts": 0, "code": "agent_port_conflict",
        "reason": "App 'shop' declares port 8790, which the agent listens on." });
    assert_eq!(stream.running().await["agentStatus"], clash);
    // Asking for it again is no refusal: it still waits.
    let asked = ana.call(Method::PUT, &format!("sessions/{id}/agent"), Some(json!({ "name": "assistant" }))).await;
    assert_eq!((asked.status, &asked.body), (202, &json!({ "agent": "assistant" })));
    assert_eq!(stream.running().await["agentStatus"], clash);
    // No app declares it any more: the agent is asked for.
    let apps = ana.call(Method::PUT, &format!("sessions/{id}/apps"), Some(json!({ "apps": shop() }))).await;
    assert_eq!(apps.status, 202, "{}", apps.body);
    step(&mut agent).await;
    assert_eq!(item(&agent, &id).agent.map(|agent| agent.port), Some(8790));
    assert_eq!(stream.running().await["agentStatus"], json!({ "state": "starting", "restarts": 0 }));
    // Declared again, the app wins again.
    let clashing = json!([{ "name": "shop", "entryRelativePath": "./telo.yaml",
        "ports": [{ "port": 8790, "protocol": "http", "transport": "tcp", "exposure": "network", "env": "PORT" }] }]);
    let apps = ana.call(Method::PUT, &format!("sessions/{id}/apps"), Some(json!({ "apps": clashing }))).await;
    assert_eq!(apps.status, 202, "{}", apps.body);
    step(&mut agent).await;
    assert!(item(&agent, &id).agent.is_none());
    assert_eq!(stream.running().await["agentStatus"]["code"], "agent_port_conflict");
}

#[tokio::test]
async fn an_agent_whose_telo_cannot_be_had_leaves_the_session_made_and_is_asked_for_once_a_release_is_known() {
    let (running, _file) = offering_an_agent(false).await;
    let admin = running.admin().await;
    let (mut agent, _) = session_target(&admin, "eu-1", 4).await;
    let ana = Holder::of(&running, "ana@example.com").await;
    let created = ana.call(Method::POST, "sessions", Some(json!({ "workspace": "shop", "apps": [], "agent": "assistant" }))).await;
    assert_eq!(created.status, 201, "{}", created.body);
    let id = text(&created.body, "sessionId");
    step(&mut agent).await;
    assert!(item(&agent, &id).agent.is_none());
    let mut stream = Stream::open(&ana, &id, 0).await;
    agent.report().await.unwrap();
    let unavailable = json!({ "state": "unavailable", "restarts": 0, "code": "agent_runtime_unavailable",
        "reason": "The agent's telo cannot be had: no telo release is known yet." });
    assert_eq!(stream.running().await["agentStatus"], unavailable);
    let asked = ana.call(Method::PUT, &format!("sessions/{id}/agent"), Some(json!({ "name": "assistant" }))).await;
    assert_eq!(asked.status, 202, "{}", asked.body);
    assert_eq!(stream.running().await["agentStatus"], unavailable);

    // Not asked again before its pause is over; once a release is known and the pause is over, the agent is asked for.
    released(&running.host.store, "0.150.0").await;
    telo_control_plane::runner::runtimes::tend_agents(&running.host, "test").await.unwrap();
    let held = in_read!(&running.host.store, tx => telo_control_plane::model::sessions::session_by_id(&tx, &id).await).unwrap().unwrap();
    assert!(held.agent_runtime_json.is_none());
    running.forward(15 * SECOND);
    telo_control_plane::runner::runtimes::tend_agents(&running.host, "test").await.unwrap();
    step(&mut agent).await;
    assert_eq!(item(&agent, &id).agent.map(|agent| agent.runtime.telo), Some("0.150.0".to_owned()));
    assert_eq!(stream.running().await["agentStatus"], json!({ "state": "starting", "restarts": 0 }));
}
