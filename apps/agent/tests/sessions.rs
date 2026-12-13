//! Sessions as the control plane asks for them (its expectations are `FakeAgent`'s in the protocol crate), the
//! agent's substrate driving a real front: this executable's own `supervisor front`, started as a child process
//! on loopback by a workloads port of the test's, its runs a script standing for `telo run`. A POSIX shell script: Unix's.

#![cfg(unix)]

use std::cell::RefCell;
use std::collections::BTreeMap;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::ops::RangeInclusive;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::rc::Rc;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use telo_agent::control_plane::ControlPlane;
use telo_agent::driver::{Context, Session, SessionView};
use telo_agent::holdings::Holdings;
use telo_agent::machine::file_ledger::FileLedger;
use telo_agent::sessions::routes::Unrouted;
use telo_agent::sessions::{
    Done, FrontAt, SessionWorkloads, Sessions, SlotMade, SlotWanted, WorkloadError, WorkloadSeen, WorkloadSpec,
};
use telo_agent_protocol::*;
use telo_sessions::front::test_support::TestIssuer;
use telorun_http_transport::{EgressPolicy, HttpClient};
use tokio::process::{Child, Command};
use tokio::sync::Notify;
use tokio::task::LocalSet;

const TARGET: &str = "tgt_aaaaaaaaaaaaaaaaaaaaaa";
const SESSION: &str = "k3x9q2";
const WITHIN: Duration = Duration::from_secs(20);

/// Each session's front a child process of the test's, on loopback.
struct Fronts {
    workspace: PathBuf,
    /// What stands for `telo`.
    runtime: PathBuf,
    children: RefCell<BTreeMap<String, Child>>,
    starts: RefCell<usize>,
    /// A telo version this target cannot run, while one is named.
    refused: RefCell<Option<String>>,
}

/// The address a front's log line says it listens on.
fn listening(line: &str, said: &str) -> Option<SocketAddr> {
    line.strip_prefix(&format!("supervisor info: {said} on "))?.trim().parse().ok()
}

impl SessionWorkloads for Fronts {
    fn start<'a>(&'a self, spec: &'a WorkloadSpec<'a>) -> Done<'a, FrontAt> {
        Box::pin(async move {
            // What it says goes to a file: it outlives whatever task would read a pipe of it.
            let said = self.workspace.with_extension(format!("front-{}.log", self.starts.borrow()));
            let log = std::fs::File::create(&said).unwrap();
            let child = Command::new(env!("CARGO_BIN_EXE_telo-agent"))
                .args(["supervisor", "front", "--workspace"])
                .arg(&self.workspace)
                .env("TELO_FRONT_LISTEN", "127.0.0.1:0")
                .env("TELO_FRONT_CONTROL_LISTEN", "127.0.0.1:0")
                .env("TELO_FRONT_TOKEN", spec.token)
                .env("TELO_FRONT_CREATED_AT", spec.created_at)
                .stderr(Stdio::from(log))
                .kill_on_drop(true)
                .spawn()
                .map_err(|error| WorkloadError::Refused(error.to_string()))?;
            let began = Instant::now();
            let (mut session, mut control) = (None, None);
            while session.is_none() || control.is_none() {
                assert!(began.elapsed() < WITHIN, "the front says where it listens");
                tokio::time::sleep(Duration::from_millis(20)).await;
                for line in std::fs::read_to_string(&said).unwrap_or_default().lines() {
                    session = session.or(listening(line, "listening"));
                    control = control.or(listening(line, "control listening"));
                }
            }
            self.children.borrow_mut().insert(spec.session_id.to_owned(), child);
            *self.starts.borrow_mut() += 1;
            Ok(FrontAt { control: control.unwrap(), session: session.unwrap(), ports: IpAddr::V4(Ipv4Addr::LOCALHOST) })
        })
    }

    fn seen<'a>(&'a self, session_id: &'a str) -> Done<'a, WorkloadSeen> {
        Box::pin(async move {
            let mut children = self.children.borrow_mut();
            let Some(child) = children.get_mut(session_id) else { return Ok(WorkloadSeen::Missing) };
            Ok(match child.try_wait().unwrap() {
                None => WorkloadSeen::Running,
                Some(status) => WorkloadSeen::Ended(status.code().map(i64::from)),
            })
        })
    }

    fn stop<'a>(&'a self, session_id: &'a str) -> Done<'a, ()> {
        Box::pin(async move {
            let child = self.children.borrow_mut().remove(session_id);
            if let Some(mut child) = child {
                drop(child.start_kill());
                drop(child.wait().await);
            }
            Ok(())
        })
    }

    fn remove<'a>(&'a self, _session_id: &'a str) -> Done<'a, ()> {
        Box::pin(std::future::ready(Ok(())))
    }

    fn app_command<'a>(&'a self, _session: &'a Session, runtime: &'a Runtime) -> Done<'a, Vec<String>> {
        let answer = match self.refused.borrow().as_deref() == Some(runtime.telo.as_str()) {
            true => Err(WorkloadError::Refused(format!("no release {} is had", runtime.telo))),
            false => Ok(vec![self.runtime.display().to_string()]),
        };
        Box::pin(std::future::ready(answer))
    }

    fn host_values(&self, _: &str, app: &SessionApp) -> Vec<(String, String)> {
        let mut values = vec![("TELO_HOST_STATE_DIR".to_owned(), format!("/state/apps/{}", app.name))];
        values.extend(app.ports.iter().map(|port| (port.env.clone(), port.port.to_string())));
        values
    }

    fn agent_values(&self, _: &str, agent: &SessionAgent) -> Vec<(String, String)> {
        vec![("TELO_HOST_STATE_DIR".to_owned(), "/state/agent".to_owned()), (agent.port_env.clone(), agent.port.to_string())]
    }

    fn inspect_ports(&self) -> RangeInclusive<u16> {
        // Nothing listens there: the front's debug stream is tried and never had.
        1..=9
    }

    fn slots<'a>(
        &'a self,
        _session: &'a Session,
        _session_id: &'a str,
        _wanted: &'a [SlotWanted<'a>],
    ) -> Done<'a, Option<BTreeMap<String, SlotMade>>> {
        // Every run is in the front's own process.
        Box::pin(std::future::ready(Ok(None)))
    }
}

struct Bench {
    _state: tempfile::TempDir,
    workspace: tempfile::TempDir,
    context: Context,
    fronts: Rc<Fronts>,
    issuer: TestIssuer,
}

impl Bench {
    async fn new() -> Self {
        use std::os::unix::fs::PermissionsExt;
        let state = tempfile::tempdir().unwrap();
        let workspace = tempfile::tempdir().unwrap();
        std::fs::write(workspace.path().join("telo.yaml"), "kind: Telo.Application\n").unwrap();
        let runtime = state.path().join("telo");
        // What a run says of the environment it was given, then it runs until it is stopped; the session agent
        // (run with no `--watch`) says it elsewhere.
        let script = "#!/bin/sh\ncase \" $* \" in\n*' --watch '*) echo \"$SHOP_KEY $TELO_HOST_STATE_DIR $PORT\" > said ;;\n\
                      *) echo \"$ASSISTANT_TOKEN $MODEL $TELO_HOST_STATE_DIR $AGENT_PORT\" > agent-said ;;\nesac\nexec sleep 600\n";
        std::fs::write(&runtime, script).unwrap();
        std::fs::set_permissions(&runtime, std::fs::Permissions::from_mode(0o755)).unwrap();
        let holdings = Holdings::load(Rc::new(FileLedger::new(state.path()))).await.unwrap();
        let http = HttpClient::tcp(None, EgressPolicy::open());
        let session = Session {
            control_plane: ControlPlane::new("http://localhost:9", "agt_a", "secret", http),
            keys: SealingKeyPair::generate().unwrap(),
            target_id: TARGET.into(),
        };
        let context = Context {
            holdings: Rc::new(holdings),
            session: Rc::new(session),
            changed: Rc::new(Notify::new()),
            settings: Rc::default(),
            session_base_domain: Rc::new(RefCell::new(Some("apps.example.com".into()))),
            edge_host: Rc::default(),
            control_plane_hosts: Rc::default(),
        };
        let fronts = Rc::new(Fronts {
            workspace: workspace.path().to_owned(),
            runtime,
            children: RefCell::default(),
            starts: RefCell::new(0),
            refused: RefCell::default(),
        });
        Self { _state: state, workspace, context, fronts, issuer: TestIssuer::new("https://telo.apps.example.com") }
    }

    /// The agent's sessions, started over the ledger as it is: another start of the agent.
    async fn agent(&self) -> Rc<Sessions> {
        let sessions = Sessions::new(Rc::clone(&self.fronts) as Rc<dyn SessionWorkloads>, Rc::new(Unrouted::default()));
        sessions.start(self.context.clone()).await.unwrap();
        sessions
    }

    /// The control plane's item of the session, at `generation`, with the app's run and reloads.
    fn item(&self, generation: u64, created_at: &str, run: Option<Value>, reloads: u64) -> Value {
        json!({
            "state": "present", "sessionId": SESSION, "generation": generation, "owner": "acc_0000000001",
            "origin": format!("https://{SESSION}.apps.example.com"), "host": format!("{SESSION}.apps.example.com"),
            "createdAt": created_at, "suspended": false,
            "authority": {
                "issuer": self.issuer.issuer, "keys": self.issuer.jwks(),
                "origins": ["https://telo.apps.example.com"],
            },
            "reloadsPerMinute": 120,
            "apps": [{
                "name": "shop", "entry": "telo.yaml",
                "ports": [{ "port": 8080, "protocol": "http", "transport": "tcp", "exposure": "network", "env": "PORT",
                            "host": format!("8080-{SESSION}.apps.example.com") }],
                "run": run, "reloads": reloads,
                "runtime": { "telo": "0.150.0", "kernel": "node", "artifacts": [{ "type": "binary",
                    "file": "telo-0.150.0-linux-amd64-gnu.tar.gz", "os": "linux", "arch": "amd64", "libc": "gnu",
                    "sha256": "d".repeat(64) }] },
            }],
            "agent": null,
        })
    }

    /// A run's item: its environment sealed to this agent, naming what the agent's own values override.
    fn run(&self, run_id: &str, state: &str) -> Value {
        let values = [
            ("SHOP_KEY".to_owned(), Input { value: "from-the-run".into(), secret: true }),
            ("TELO_HOST_STATE_DIR".to_owned(), Input { value: "/somewhere-else".into(), secret: false }),
        ];
        let inputs = Inputs { values: values.into() };
        let sealed_for = SessionSealedFor::run(TARGET, SESSION, run_id);
        let sealed = seal_session_inputs(&self.context.session.keys.sealing_key(), &sealed_for, &inputs).unwrap();
        json!({ "runId": run_id, "state": state, "io": "streams", "cols": null, "rows": null, "env": sealed, "graceMs": 2000 })
    }

    /// Takes an answer holding these session items, as the agent does.
    async fn take(&self, sessions: &Rc<Sessions>, items: Vec<Value>) {
        let desired: Desired = serde_json::from_value(json!({
            "protocol": "telo-deploy-agent", "generation": 1, "cursor": "1", "more": false, "listing": null,
            "removed": [], "features": ["sessions"], "controlPlaneCa": null,
            "controlPlaneSealingKey": { "kty": "OKP", "crv": "X25519", "x": "A".repeat(43) },
            "release": null, "settings": { "generation": 1, "values": {}, "grants": [] }, "teardown": null,
            "deployments": [], "volumes": [], "preparations": [], "logTails": [], "checks": [], "forwards": [],
            "sessionBaseDomain": "apps.example.com", "sessions": items,
        }))
        .unwrap();
        let changed = self.context.holdings.take(&desired).await.unwrap();
        sessions.apply(&changed.sessions).await.unwrap();
    }

    fn said(&self) -> Option<String> {
        self.said_in("said")
    }

    fn said_in(&self, file: &str) -> Option<String> {
        std::fs::read_to_string(self.workspace.path().join(file)).ok().map(|said| said.trim().to_owned())
    }

    /// The session agent of an item: its secrets and token sealed to this agent.
    fn session_agent(&self, model: &str) -> Value {
        let values = [("ASSISTANT_TOKEN".to_owned(), Input { value: "agent-token".into(), secret: true })];
        let sealed_for = SessionSealedFor::agent(TARGET, SESSION);
        let inputs = Inputs { values: values.into() };
        let sealed = seal_session_inputs(&self.context.session.keys.sealing_key(), &sealed_for, &inputs).unwrap();
        json!({
            "name": "assistant", "port": 8790, "host": format!("assistant-{SESSION}.apps.example.com"),
            "tokenEnv": "ASSISTANT_TOKEN", "portEnv": "AGENT_PORT", "source": "oci://ghcr.io/acme/assistant:1.0.0",
            "env": { "MODEL": model }, "sealed": sealed,
            "runtime": { "telo": "0.150.0", "kernel": "node", "artifacts": [{ "type": "binary",
                "file": "telo-0.150.0-linux-amd64-gnu.tar.gz", "os": "linux", "arch": "amd64", "libc": "gnu",
                "sha256": "d".repeat(64) }] },
        })
    }
}

/// Waits until the session's view is as `wanted` says.
async fn until(sessions: &Sessions, what: &str, wanted: impl Fn(&SessionView) -> bool) -> SessionView {
    let began = Instant::now();
    loop {
        if let Some(view) = sessions.view(SESSION).filter(|view| wanted(view)) {
            return view;
        }
        assert!(began.elapsed() < WITHIN, "{what}: {:?}", sessions.view(SESSION));
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

fn has_event(view: &SessionView, wanted: impl Fn(&serde_json::Map<String, Value>) -> bool) -> bool {
    view.events.iter().any(|event| wanted(&event.event))
}

fn app_event(state: &'static str, run_id: Option<&'static str>) -> impl Fn(&serde_json::Map<String, Value>) -> bool {
    move |event| {
        event.get("type") == Some(&json!("app"))
            && event.get("state") == Some(&json!(state))
            && run_id.is_none_or(|run_id| {
                event.get("runId") == Some(&json!(run_id))
                    || event.get("ended").and_then(|ended| ended.get("runId")) == Some(&json!(run_id))
            })
    }
}

fn now_minus(seconds: i64) -> String {
    let at = time::OffsetDateTime::now_utc() - time::Duration::seconds(seconds);
    at.format(&time::format_description::well_known::Rfc3339).unwrap()
}

fn local(test: impl std::future::Future<Output = ()>) {
    let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    runtime.block_on(LocalSet::new().run_until(test));
}

#[test]
fn a_session_s_front_is_driven_by_its_item_its_events_held_until_answered_and_it_is_removed_when_absent() {
    local(async {
        let bench = Bench::new().await;
        let agent = bench.agent().await;
        let created = now_minus(0);
        bench.take(&agent, vec![bench.item(1, &created, None, 0)]).await;
        let view = until(&agent, "running, its app ready", |view| {
            view.state == SessionState::Running && has_event(view, app_event("ready", None))
        })
        .await;
        let front = view.front.clone().unwrap();
        assert_eq!((front.generation, front.features), (telo_sessions::front::protocol::GENERATION, vec!["workspace".to_owned(), "io".to_owned(), "debug".to_owned()]));
        // Its hosts are in the table, and pending while no router runs.
        let hosts: Vec<_> = view.routes.iter().map(|route| (route.host.as_str(), route.port, route.state.clone())).collect();
        assert_eq!(
            hosts,
            [
                ("k3x9q2.apps.example.com", None, SessionRouteState::Pending),
                ("8080-k3x9q2.apps.example.com", Some(8080), SessionRouteState::Pending)
            ]
        );
        // Held until a report carrying them is answered, and then let go of.
        let last = view.events.last().unwrap().seq;
        agent.answered(SESSION, &front.instance, last);
        assert!(agent.view(SESSION).unwrap().events.iter().all(|event| event.seq > last));

        // A run, by its id: its own environment opened, the agent's values over it.
        bench.take(&agent, vec![bench.item(2, &created, Some(bench.run("run_1", "running")), 0)]).await;
        until(&agent, "its run running", |view| has_event(view, app_event("running", Some("run_1")))).await;
        let began = Instant::now();
        while bench.said().is_none() && began.elapsed() < WITHIN {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        assert_eq!(bench.said().as_deref(), Some("from-the-run /state/apps/shop 8080"));
        // The same run asked again (another generation of the item) is asked of the front no more.
        let events = agent.view(SESSION).unwrap().events.len();
        bench.take(&agent, vec![bench.item(3, &created, Some(bench.run("run_1", "running")), 0)]).await;
        tokio::time::sleep(Duration::from_millis(500)).await;
        assert_eq!(agent.view(SESSION).unwrap().events.len(), events);

        // A rise of `reloads` is one reload: the entry is touched.
        let entry = bench.workspace.path().join("telo.yaml");
        let touched = |path: &Path| std::fs::metadata(path).unwrap().modified().unwrap();
        let before = touched(&entry);
        tokio::time::sleep(Duration::from_millis(20)).await;
        bench.take(&agent, vec![bench.item(4, &created, Some(bench.run("run_1", "running")), 1)]).await;
        let began = Instant::now();
        while touched(&entry) == before && began.elapsed() < WITHIN {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        assert_ne!(touched(&entry), before);

        bench.take(&agent, vec![bench.item(5, &created, Some(bench.run("run_1", "stopped")), 1)]).await;
        until(&agent, "its run ended", |view| has_event(view, app_event("ready", Some("run_1")))).await;

        let absent = json!({ "state": "absent", "sessionId": SESSION, "generation": 6 });
        bench.take(&agent, vec![absent]).await;
        until(&agent, "absent", |view| view.state == SessionState::Absent).await;
        assert!(bench.fronts.children.borrow().is_empty());
    });
}

#[test]
fn a_restarted_agent_attaches_to_the_running_front_from_what_was_answered_and_touches_no_run() {
    local(async {
        let bench = Bench::new().await;
        let created = now_minus(0);
        // The first start of the agent: all of its work ends with it, what it made goes on.
        let first = LocalSet::new();
        let (front, answered) = first
            .run_until(async {
                let agent = bench.agent().await;
                bench.take(&agent, vec![bench.item(1, &created, Some(bench.run("run_1", "running")), 0)]).await;
                let view = until(&agent, "its run running", |view| has_event(view, app_event("running", Some("run_1")))).await;
                let front = view.front.unwrap();
                let answered = view.events.last().unwrap().seq;
                agent.answered(SESSION, &front.instance, answered);
                // Kept before it is let go of: the next start reads it.
                tokio::time::sleep(Duration::from_millis(200)).await;
                (front, answered)
            })
            .await;
        drop(first);

        let again = bench.agent().await;
        let view = until(&again, "adopted", |view| view.state == SessionState::Running).await;
        assert_eq!(view.front.unwrap().instance, front.instance);
        assert_eq!(*bench.fronts.starts.borrow(), 1);
        // Nothing answered is said again, and the run was neither stopped nor started again.
        tokio::time::sleep(Duration::from_millis(500)).await;
        let view = again.view(SESSION).unwrap();
        assert!(view.events.iter().all(|event| event.seq > answered), "{:?}", view.events);
        assert!(!has_event(&view, app_event("ready", Some("run_1"))) && !has_event(&view, app_event("running", Some("run_1"))));
        drop(again);
        bench.fronts.stop(SESSION).await.unwrap();
    });
}

#[test]
fn a_front_whose_six_hours_are_over_is_suspended_and_one_past_them_is_not_made() {
    local(async {
        let bench = Bench::new().await;
        let agent = bench.agent().await;
        let lifetime = i64::try_from(FRONT_LIFETIME_SECONDS).unwrap();
        bench.take(&agent, vec![bench.item(1, &now_minus(lifetime - 2), None, 0)]).await;
        until(&agent, "running", |view| view.state == SessionState::Running).await;
        until(&agent, "suspended at the end of its lifetime", |view| view.state == SessionState::Suspended).await;
        assert!(bench.fronts.children.borrow().is_empty());
        // Past its lifetime, nothing is made until a resume gives it another.
        bench.take(&agent, vec![bench.item(2, &now_minus(lifetime + 60), None, 0)]).await;
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert_eq!((agent.view(SESSION).unwrap().state, *bench.fronts.starts.borrow()), (SessionState::Suspended, 1));
    });
}

async fn said_so(bench: &Bench, file: &str, wanted: &str) {
    let began = Instant::now();
    while bench.said_in(file).as_deref() != Some(wanted) {
        assert!(began.elapsed() < WITHIN, "{wanted} in {file}: {:?}", bench.said_in(file));
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

#[test]
fn the_session_agent_runs_with_its_environment_is_routed_and_a_change_restarts_it_and_no_app_run() {
    local(async {
        let bench = Bench::new().await;
        let agent = bench.agent().await;
        let created = now_minus(0);
        let with_agent = |generation, model: &str| {
            let mut item = bench.item(generation, &created, Some(bench.run("run_1", "running")), 0);
            item["agent"] = bench.session_agent(model);
            item
        };
        bench.take(&agent, vec![with_agent(1, "m1")]).await;
        until(&agent, "its run running", |view| has_event(view, app_event("running", Some("run_1")))).await;
        // Its token opened, its own environment, its state outside the workspace and its port by `portEnv`.
        said_so(&bench, "agent-said", "agent-token m1 /state/agent 8790").await;
        let view = until(&agent, "its agent running", |view| {
            has_event(view, |event| event.get("type") == Some(&json!("agent")) && event.get("state") == Some(&json!("running")))
        })
        .await;
        let routed = view.routes.iter().find(|route| route.host == format!("assistant-{SESSION}.apps.example.com")).unwrap();
        assert_eq!((routed.port, &routed.state), (Some(8790), &SessionRouteState::Pending));

        // Another agent setting: the same front restarts it, and the app's run goes on.
        bench.take(&agent, vec![with_agent(2, "m2")]).await;
        said_so(&bench, "agent-said", "agent-token m2 /state/agent 8790").await;
        let view = agent.view(SESSION).unwrap();
        assert_eq!(*bench.fronts.starts.borrow(), 1);
        assert!(!has_event(&view, app_event("ready", Some("run_1"))), "{:?}", view.events);
        bench.fronts.stop(SESSION).await.unwrap();
    });
}

#[test]
fn the_apps_run_while_the_agent_s_runtime_cannot_be_had_here_and_the_agent_once_it_can_with_nobody_asking() {
    local(async {
        let bench = Bench::new().await;
        *bench.fronts.refused.borrow_mut() = Some("0.151.0".into());
        let agent = bench.agent().await;
        let created = now_minus(0);
        let mut item = bench.item(1, &created, Some(bench.run("run_1", "running")), 0);
        item["agent"] = bench.session_agent("m1");
        item["agent"]["runtime"]["telo"] = json!("0.151.0");
        bench.take(&agent, vec![item]).await;
        // The session runs, its app's run with it; the agent alone is not given, and why is said.
        let view = until(&agent, "its run running without its agent", |view| {
            view.state == SessionState::Running && has_event(view, app_event("running", Some("run_1"))) && view.agent.is_some()
        })
        .await;
        let problem = view.agent.clone().unwrap();
        assert_eq!(problem.code, SessionAgentProblem::AgentRuntimeUnavailable);
        assert_eq!(problem.reason, "Its telo cannot be used on this target.");
        assert!(view.routes.iter().all(|route| route.host != format!("assistant-{SESSION}.apps.example.com")), "{:?}", view.routes);
        assert!(bench.said_in("agent-said").is_none());

        // It can be had now: the next reconcile gives the agent to the front, and the app's run goes on.
        *bench.fronts.refused.borrow_mut() = None;
        agent.reconcile();
        said_so(&bench, "agent-said", "agent-token m1 /state/agent 8790").await;
        let view = until(&agent, "its agent given", |view| view.agent.is_none()).await;
        assert!(view.routes.iter().any(|route| route.host == format!("assistant-{SESSION}.apps.example.com")));
        assert!(!has_event(&view, app_event("ready", Some("run_1"))), "{:?}", view.events);
        assert_eq!(*bench.fronts.starts.borrow(), 1);
        bench.fronts.stop(SESSION).await.unwrap();
    });
}

#[test]
fn a_resume_taken_before_its_suspend_is_never_seen_running_at_its_generation_with_the_front_before() {
    local(async {
        let bench = Bench::new().await;
        let agent = bench.agent().await;
        let created = now_minus(60);
        bench.take(&agent, vec![bench.item(1, &created, None, 0)]).await;
        let view = until(&agent, "running", |view| view.state == SessionState::Running).await;
        let (before, generation) = (view.front.unwrap().instance, view.generation);
        assert_eq!(generation, 1);
        // Its suspend and, at once, its resume: another lifetime.
        let mut suspended = bench.item(2, &created, None, 0);
        suspended["suspended"] = json!(true);
        bench.take(&agent, vec![suspended]).await;
        bench.take(&agent, vec![bench.item(3, &now_minus(0), None, 0)]).await;
        let began = Instant::now();
        loop {
            let view = agent.view(SESSION).unwrap();
            let front = view.front.as_ref().map(|front| front.instance.clone());
            if view.generation == 3 && view.state == SessionState::Running {
                assert_ne!(front.as_deref(), Some(before.as_str()), "{view:?}");
                break;
            }
            // The front before is let go of once its events are answered.
            if let (Some(instance), Some(last)) = (front, view.events.last()) {
                agent.answered(SESSION, &instance, last.seq);
            }
            assert!(began.elapsed() < WITHIN, "running again: {view:?}");
            tokio::time::sleep(Duration::from_millis(1)).await;
        }
        assert_eq!(*bench.fronts.starts.borrow(), 2);
        bench.fronts.stop(SESSION).await.unwrap();
    });
}
