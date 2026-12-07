//! A session on this machine's engine, the docker driver's whole: its workspace container running the front, a
//! slot container per app and one for the session agent, routed by a real session router, its container engine
//! served once `sessions.containers.max` rises and a database started through it, adopted by an agent started
//! again, an app container that crashes made anew, and everything removed once it is absent. Run with
//! `TELO_REQUIRE_DOCKER_TESTS=1` and `TELO_AGENT_TEST_ROUTER` naming a static router
//! (`apps/router/scripts/build.sh x86_64-unknown-linux-musl <file>`).

#![cfg(target_os = "linux")]

mod support;

use std::cell::RefCell;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::time::{Duration, Instant};

use serde_json::{json, Map, Value};
use support::*;
use telo_agent::config::Config;
use telo_agent::driver::{Context, Driver, Replaced, Session, SessionView, Surroundings};
use telo_agent::holdings::Holdings;
use telo_agent::machine::caddy::configuration::EdgeOptions;
use telo_agent::machine::edge::Edge;
use telo_agent::machine::router::RouterProgram;
use telo_agent_protocol::*;
use telorun_http_transport::http::Method;
use telorun_http_transport::{Body, Deadlines, EgressPolicy, HttpClient, Request};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::Notify;
use tokio::task::LocalSet;

const TARGET: &str = "tgt_aaaaaaaaaaaaaaaaaaaaaa";
const SESSION: &str = "d0ck3r";
const WITHIN: Duration = Duration::from_secs(60);
/// A database's image pulled and started through the session's engine.
const DATABASE_WITHIN: Duration = Duration::from_secs(300);

/// Serves `$PORT` and says what it was given.
const APP: &str = r#"echo "$SHOP_KEY $TELO_HOST_STATE_DIR $PORT" > said
echo "$TELO_HOST_CONTAINER_ENGINE_URL $TELO_HOST_CONTAINER_ENGINE_TOKEN" > engine-said
mkdir -p /tmp/www && echo shop > /tmp/www/index.html
exec httpd -f -p "$PORT" -h /tmp/www
"#;

/// The session agent: serves its port, saying its model, and says what it was given.
const AGENT: &str = r#"echo "$ASSISTANT_TOKEN $MODEL $TELO_HOST_STATE_DIR $AGENT_PORT" > agent-said
mkdir -p /tmp/www && echo "assistant $MODEL" > /tmp/www/index.html
exec httpd -f -p "$AGENT_PORT" -h /tmp/www
"#;

/// Whatever of a machine's id is still on the engine goes with it.
struct Swept(String);

impl Drop for Swept {
    fn drop(&mut self) {
        let label = format!("label=deploy.telo.run/machine={}", self.0);
        for container in docker_lines(&["ps", "-aq", "--filter", &label]) {
            docker_lines(&["rm", "-f", "-v", &container]);
        }
        for network in docker_lines(&["network", "ls", "-q", "--filter", &label]) {
            docker_lines(&["network", "rm", &network]);
        }
        let images = format!("telo-agent/{}", self.0);
        for image in docker_lines(&["images", "--format", "{{.Repository}}:{{.Tag}}", &images]) {
            docker_lines(&["rmi", &image]);
        }
    }
}

struct Bench {
    state: tempfile::TempDir,
    machine: String,
    registry: Registry,
    router: RouterProgram,
    context: Context,
}

impl Bench {
    async fn new(router: RouterProgram) -> Self {
        let state = state_dir();
        let machine = format!("sessions{}", telo_agent::random::random_hex::<4>().unwrap());
        let registry = Registry::start().await;
        let ledger = Rc::new(telo_agent::machine::file_ledger::FileLedger::new(state.path()));
        let holdings = Holdings::load(ledger).await.unwrap();
        let http = HttpClient::tcp(None, EgressPolicy::open());
        let session = Session {
            // Its registry reads go to the test's registry, which answers any path by the digest it ends with.
            control_plane: telo_agent::control_plane::ControlPlane::new(
                &format!("http://127.0.0.1:{}", registry.port),
                "agt_a",
                "secret",
                http,
            ),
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
        Self { state, machine, registry, router, context }
    }

    fn storage(&self) -> PathBuf {
        self.state.path().join("sessions").join(SESSION).join("storage")
    }

    fn workspace(&self) -> PathBuf {
        self.storage().join("workspace")
    }

    /// The agent's configuration file, read again at a reconcile.
    fn configure(&self, sessions: &str) {
        let text = format!("network: {{ pool: 10.234.0.0/24 }}\nsessions: {sessions}\n");
        std::fs::write(self.state.path().join("config.yaml"), text).unwrap();
    }

    /// The session's engine socket, where the agent has it.
    fn engine_socket(&self) -> PathBuf {
        self.state.path().join("sessions").join(SESSION).join("docker").join("container-engine").join("engine.sock")
    }

    /// What the session's engine answers, over the socket its app slots have.
    async fn engine(&self, token: &str, method: Method, path: &str, body: Option<Value>) -> (u16, String) {
        let request = Request::builder()
            .method(method)
            .uri(format!("http://docker{path}"))
            .header("authorization", format!("Bearer {token}"));
        let body = body.map_or_else(Body::empty, |body| Body::from(body.to_string()));
        let http = HttpClient::unix(self.engine_socket());
        let answer = http.send(request.body(body).unwrap(), Deadlines::default()).await.unwrap();
        let status = answer.status().as_u16();
        let body = answer.into_body().read_to_end(64 << 20).await.unwrap();
        (status, String::from_utf8_lossy(&body).into_owned())
    }

    /// The docker driver, opened and started over the ledger as it is: another start of the agent.
    async fn agent(&self) -> Rc<dyn Driver> {
        use std::os::unix::fs::PermissionsExt;
        let supervisor = self.state.path().join("supervisor.sh");
        // Once: the session's containers bind a link of it.
        if !supervisor.exists() {
            std::fs::write(&supervisor, RELAY_SCRIPT).unwrap();
            std::fs::set_permissions(&supervisor, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let hex = image().index.trim_start_matches("sha256:").to_owned();
        let edge_options = EdgeOptions {
            router_name: format!("telo-router-{}", self.machine),
            grace: Duration::from_secs(1),
            ..EdgeOptions::default()
        };
        let replaced = Replaced {
            open_network: true,
            shared_engine: true,
            edge: Some(Rc::new(NotingEdge::default()) as Rc<dyn Edge>),
            edge_options,
            relay: Some(supervisor.clone()),
            // The test's program needs its C library: the runtime's image has it beside the program.
            supervisor: Some(supervisor),
            session_image: Some(format!("telo-agent/{}:{hex}", self.machine)),
            own_user: rustix_user_is_not_root(),
            router: Some(self.router.clone()),
            ..Replaced::default()
        };
        let surroundings = Surroundings {
            state: self.state.path().to_owned(),
            machine: self.machine.clone(),
            config: Rc::new(Config::load(Some(self.state.path().join("config.yaml").to_str().unwrap())).unwrap()),
            replaced,
        };
        let opened = telo_agent::drivers::open_named("docker", surroundings).await.unwrap_or_else(|refusal| panic!("{refusal}"));
        opened.driver.start(self.context.clone()).await.unwrap_or_else(|refusal| panic!("{refusal}"));
        opened.driver
    }

    fn runtime(&self) -> Value {
        json!({ "telo": telo(), "kernel": "node", "artifacts": [{
            "type": "image", "reference": format!("localhost:{}/telorun/node:{}-slim", self.registry.port, telo()),
            "digest": image().index,
        }] })
    }

    fn item(&self, generation: u64, created_at: &str, run: Option<Value>, model: &str) -> Value {
        let values = [("ASSISTANT_TOKEN".to_owned(), Input { value: "agent-token".into(), secret: true })];
        let sealed_for = SessionSealedFor::agent(TARGET, SESSION);
        let inputs = Inputs { values: values.into() };
        let sealed = seal_session_inputs(&self.context.session.keys.sealing_key(), &sealed_for, &inputs).unwrap();
        json!({
            "state": "present", "sessionId": SESSION, "generation": generation, "owner": "acc_0000000001",
            "origin": format!("https://{SESSION}.apps.example.com"), "host": format!("{SESSION}.apps.example.com"),
            "createdAt": created_at, "suspended": false,
            "authority": { "issuer": "https://telo.apps.example.com", "keys": [], "origins": ["https://telo.apps.example.com"] },
            "reloadsPerMinute": 120,
            "apps": [{
                "name": "shop", "entry": "telo.yaml",
                "ports": [{ "port": 8080, "protocol": "http", "transport": "tcp", "exposure": "network", "env": "PORT",
                            "host": format!("8080-{SESSION}.apps.example.com") }],
                "run": run, "reloads": 0, "runtime": self.runtime(),
            }],
            "agent": {
                "name": "assistant", "port": 8790, "host": format!("assistant-{SESSION}.apps.example.com"),
                "tokenEnv": "ASSISTANT_TOKEN", "portEnv": "AGENT_PORT", "source": "agent/telo.yaml",
                "env": { "MODEL": model }, "sealed": sealed, "runtime": self.runtime(),
            },
        })
    }

    fn stopped(&self, run_id: &str) -> Value {
        json!({ "runId": run_id, "state": "stopped", "io": "streams", "cols": null, "rows": null, "env": null, "graceMs": 2000 })
    }

    fn run(&self, run_id: &str) -> Value {
        let values = [("SHOP_KEY".to_owned(), Input { value: "from-the-run".into(), secret: true })];
        let sealed_for = SessionSealedFor::run(TARGET, SESSION, run_id);
        let sealed = seal_session_inputs(&self.context.session.keys.sealing_key(), &sealed_for, &Inputs { values: values.into() }).unwrap();
        json!({ "runId": run_id, "state": "running", "io": "streams", "cols": null, "rows": null, "env": sealed, "graceMs": 2000 })
    }

    async fn take(&self, driver: &Rc<dyn Driver>, items: Vec<Value>) {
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
        driver.apply(&changed);
    }

    fn said(&self, file: &str) -> Option<String> {
        std::fs::read_to_string(self.workspace().join(file)).ok().map(|said| said.trim().to_owned())
    }

    /// The session's containers, by their names.
    fn containers(&self) -> Map<String, Value> {
        let label = format!("label=deploy.telo.run/session={SESSION}");
        let mut all = Map::new();
        for id in docker_lines(&["ps", "-aq", "--filter", &label, "--filter", &format!("label=deploy.telo.run/machine={}", self.machine)]) {
            let inspected: Value = serde_json::from_str(&docker(&["inspect", &id])).unwrap();
            let name = inspected[0]["Name"].as_str().unwrap().trim_start_matches('/').to_owned();
            all.insert(name, inspected[0].clone());
        }
        all
    }

    fn container(&self, slot: &str) -> Value {
        let name = format!("telo-{}-session-{SESSION}{slot}", self.machine);
        self.containers().remove(&name).unwrap_or_else(|| panic!("{name} is not there"))
    }

    /// What the session router answers for `host`.
    async fn routed(&self, host: &str) -> String {
        let socket = self.state.path().join("router").join("edge.sock");
        let mut stream = tokio::net::UnixStream::connect(socket).await.unwrap();
        stream.write_all(format!("GET / HTTP/1.1\r\nhost: {host}\r\nconnection: close\r\n\r\n").as_bytes()).await.unwrap();
        let mut answer = String::new();
        let _ = tokio::time::timeout(Duration::from_secs(5), stream.read_to_string(&mut answer)).await;
        answer
    }
}

fn rustix_user_is_not_root() -> bool {
    !std::fs::read_to_string("/proc/self/status").unwrap().lines().any(|line| line.starts_with("Uid:") && line.split_whitespace().nth(2) == Some("0"))
}

fn token_of(container: &Value) -> String {
    let mut all = container["Config"]["Env"].as_array().unwrap().iter().filter_map(Value::as_str);
    all.find_map(|pair| pair.strip_prefix("TELO_SUPERVISOR_TOKEN=")).unwrap().to_owned()
}

async fn until(driver: &Rc<dyn Driver>, what: &str, wanted: impl Fn(&SessionView) -> bool) -> SessionView {
    let began = Instant::now();
    loop {
        if let Some(view) = driver.session(SESSION).filter(|view| wanted(view)) {
            return view;
        }
        assert!(began.elapsed() < WITHIN, "{what}: {:?}", driver.session(SESSION));
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

async fn eventually_so<F: std::future::Future<Output = bool>>(what: &str, mut is_so: impl FnMut() -> F) {
    let began = Instant::now();
    while !is_so().await {
        assert!(began.elapsed() < WITHIN, "{what} never");
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

fn has_event(view: &SessionView, wanted: impl Fn(&Map<String, Value>) -> bool) -> bool {
    view.events.iter().any(|event| wanted(&event.event))
}

fn app_event(state: &'static str, run_id: &'static str) -> impl Fn(&Map<String, Value>) -> bool {
    move |event| {
        event.get("type") == Some(&json!("app"))
            && event.get("state") == Some(&json!(state))
            && (event.get("runId") == Some(&json!(run_id)) || event.get("ended").and_then(|ended| ended.get("runId")) == Some(&json!(run_id)))
    }
}

fn agent_running(event: &Map<String, Value>) -> bool {
    event.get("type") == Some(&json!("agent")) && event.get("state") == Some(&json!("running"))
}

fn now() -> String {
    time::OffsetDateTime::now_utc().format(&time::format_description::well_known::Rfc3339).unwrap()
}

fn write(path: &Path, text: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
}

/// The mounts of a container, by where they are.
fn mount_targets(container: &Value) -> Vec<String> {
    let mounts = container["HostConfig"]["Mounts"].as_array().unwrap().iter();
    mounts.map(|mount| mount["Target"].as_str().unwrap().to_owned()).collect()
}

fn said_json(answer: &(u16, String)) -> (u16, Value) {
    (answer.0, serde_json::from_str(&answer.1).unwrap_or_else(|_| panic!("{answer:?}")))
}

/// `sessions.containers.max` raised from 0 remakes no slot; a run then given the engine starts a database
/// through it, which its slot reaches at the address inspect answers. Answers the database's id and the token.
async fn containers_through_the_engine(bench: &Bench, agent: &Rc<dyn Driver>, created: &str) -> (String, String) {
    let (shop, assistant) = (bench.container("-app-shop"), bench.container("-agent"));
    bench.configure("{ resources: { memoryMiB: 4096, cpuMillicores: 4000 }, containers: { max: 4 } }");
    eventually_so("the session's engine listens", || async {
        agent.reconcile();
        bench.engine_socket().exists()
    })
    .await;
    assert_eq!((bench.container("-app-shop")["Id"].clone(), bench.container("-agent")["Id"].clone()), (shop["Id"].clone(), assistant["Id"].clone()));

    // The next run is given it.
    bench.take(agent, vec![bench.item(4, created, Some(bench.stopped("run_1")), "m2")]).await;
    until(agent, "its first run ended", |view| has_event(view, app_event("ready", "run_1"))).await;
    bench.take(agent, vec![bench.item(5, created, Some(bench.run("run_2")), "m2")]).await;
    until(agent, "its next run running", |view| has_event(view, app_event("running", "run_2"))).await;
    eventually_so("the run says where its engine is", || async {
        bench.said("engine-said").is_some_and(|said| said.starts_with("unix://"))
    })
    .await;
    let said = bench.said("engine-said").unwrap();
    let (url, token) = said.split_once(' ').unwrap();
    assert_eq!(url, "unix:///runtime/container-engine/engine.sock");
    let token = token.to_owned();

    // The socket in an app's slot is its user's alone; the front and the session agent's slot have none.
    let shop = bench.container("-app-shop");
    let uid = shop["Config"]["User"].as_str().unwrap().split(':').next().unwrap().to_owned();
    let id = shop["Id"].as_str().unwrap().to_owned();
    assert_eq!(docker(&["exec", &id, "stat", "-c", "%u %a", "/runtime/container-engine/engine.sock"]), format!("{uid} 600"));
    for slot in ["", "-agent"] {
        assert!(!mount_targets(&bench.container(slot)).contains(&"/runtime/container-engine".to_owned()));
    }

    let create = "/v1.41/containers/create";
    let label = json!({ "Image": "busybox:1.37.0", "Labels": { "deploy.telo.run/role": "session-front" } });
    assert_eq!(said_json(&bench.engine(&token, Method::POST, create, Some(label)).await), (400, json!({ "message": "Labels.deploy.telo.run/role: is set by the agent" })));
    assert_eq!(said_json(&bench.engine("another", Method::GET, "/v1.41/_ping", None).await), (403, json!({ "message": "this token does not admit the session" })));

    // A database, pulled and started through it, its progress streamed.
    let began = Instant::now();
    let (status, progress) = bench.engine(&token, Method::POST, "/v1.41/images/create?fromImage=postgres&tag=16", None).await;
    assert!(status == 200 && !progress.contains("\"error\""), "{status} {progress}");
    let memory = bench.container("-app-shop")["HostConfig"]["Memory"].clone();
    let database = json!({
        "Image": "postgres:16",
        "Env": ["POSTGRES_PASSWORD=secret"],
        "ExposedPorts": { "5432/tcp": {} },
        "HostConfig": { "PortBindings": { "5432/tcp": [{ "HostIp": "127.0.0.1", "HostPort": "" }] } },
    });
    let (status, made) = said_json(&bench.engine(&token, Method::POST, create, Some(database)).await);
    assert_eq!(status, 201, "{made}");
    let database = made["Id"].as_str().unwrap().to_owned();
    let started = bench.engine(&token, Method::POST, &format!("/v1.41/containers/{database}/start"), None).await;
    assert_eq!(started.0, 204, "{}", started.1);
    let (status, inspected) = said_json(&bench.engine(&token, Method::GET, &format!("/v1.41/containers/{database}/json"), None).await);
    assert_eq!((status, &inspected["State"]["Running"]), (200, &json!(true)));
    let address = inspected["NetworkSettings"]["Ports"]["5432/tcp"][0]["HostIp"].as_str().unwrap().to_owned();
    assert_eq!(inspected["NetworkSettings"]["Ports"]["5432/tcp"][0]["HostPort"], "5432");
    loop {
        let reached = std::process::Command::new("docker").args(["exec", &id, "nc", "-z", "-w", "2", &address, "5432"]).status().unwrap();
        if reached.success() {
            break;
        }
        assert!(began.elapsed() < DATABASE_WITHIN, "the database at {address} is never reached from the app's slot");
        tokio::time::sleep(Duration::from_millis(500)).await;
    }

    // As the engine has it: no privilege, the capabilities an entrypoint takes, its limits and bounded log.
    let held: Value = serde_json::from_str(&docker(&["inspect", &database])).unwrap();
    let host = &held[0]["HostConfig"];
    assert_eq!((&host["Privileged"], &host["CapDrop"], &host["SecurityOpt"]), (&json!(false), &json!(["ALL"]), &json!(["no-new-privileges"])));
    assert_eq!(host["CapAdd"].as_array().unwrap().len(), 11);
    assert_eq!((&host["PidsLimit"], &host["LogConfig"]["Type"], &host["ReadonlyRootfs"]), (&json!(4096), &json!("local"), &json!(false)));
    assert!(held[0]["Mounts"].as_array().unwrap().iter().all(|mount| mount["Type"] == "volume"), "{}", held[0]["Mounts"]);
    assert!(host["Binds"].is_null() && host["PortBindings"].as_object().is_none_or(|bindings| bindings.is_empty()));
    assert_eq!(held[0]["Config"]["Labels"]["run.telo.session"], SESSION);

    // Another session's container is none of this one's.
    let foreign = docker(&[
        "create", "--label", &format!("deploy.telo.run/machine={}", bench.machine), "--label", "deploy.telo.run/session=other",
        "--label", "deploy.telo.run/role=session-container", "busybox:1.37.0",
    ]);
    let refused = said_json(&bench.engine(&token, Method::GET, &format!("/v1.41/containers/{foreign}/json"), None).await);
    assert_eq!(refused, (404, json!({ "message": format!("No such container: {foreign}") })));

    // A create and a removal resize nothing.
    let sleeper = json!({ "Image": "busybox:1.37.0", "Cmd": ["sleep", "600"] });
    let (status, made) = said_json(&bench.engine(&token, Method::POST, create, Some(sleeper)).await);
    assert_eq!(status, 201, "{made}");
    let removed = bench.engine(&token, Method::DELETE, &format!("/v1.41/containers/{}?force=1&v=1", made["Id"].as_str().unwrap()), None).await;
    assert_eq!(removed.0, 204, "{}", removed.1);
    assert_eq!(bench.container("-app-shop")["HostConfig"]["Memory"], memory);
    (database, token)
}

#[test]
fn a_docker_session_runs_in_containers_routed_adopted_made_anew_after_a_crash_and_removed() {
    if !docker_tests() {
        return;
    }
    let router = std::env::var("TELO_AGENT_TEST_ROUTER").expect("TELO_AGENT_TEST_ROUTER names a router");
    let router = RouterProgram::new(std::borrow::Cow::Owned(std::fs::read(router).unwrap()));
    on_thread(|| async {
        let bench = Bench::new(router).await;
        let _swept = Swept(bench.machine.clone());
        // No session container yet: no engine is served.
        bench.configure("{ resources: { memoryMiB: 4096, cpuMillicores: 4000 } }");
        // The workspace as an editor left it: an app, and the session agent's module.
        write(&bench.workspace().join("telo.yaml"), "kind: Telo.Application\n");
        write(&bench.workspace().join("run.sh"), APP);
        write(&bench.workspace().join("agent/telo.yaml"), "kind: Telo.Application\n");
        write(&bench.workspace().join("agent/run.sh"), AGENT);
        let created = now();

        let first = LocalSet::new();
        let (front, shop, assistant, database, token) = first
            .run_until(async {
                let agent = bench.agent().await;
                bench.take(&agent, vec![bench.item(1, &created, None, "m1")]).await;
                until(&agent, "running, its app ready and its agent running", |view| {
                    view.state == SessionState::Running && has_event(view, agent_running)
                })
                .await;
                // The workspace container, a slot per app and one for the session agent, on the session's network.
                let names: Vec<String> = bench.containers().keys().cloned().collect();
                let named = |slot: &str| format!("telo-{}-session-{SESSION}{slot}", bench.machine);
                assert_eq!(names, [named(""), named("-agent"), named("-app-shop")]);
                let shop = bench.container("-app-shop");
                assert_eq!(shop["Config"]["Labels"]["deploy.telo.run/role"], "session-slot");
                assert_eq!(shop["HostConfig"]["ReadonlyRootfs"], true);
                assert_eq!(shop["Config"]["User"], bench.container("")["Config"]["User"]);
                // The agent's environment: its token opened, its state outside the workspace, its port by `portEnv`.
                eventually_so("the agent says what it was given", || async {
                    bench.said("agent-said").as_deref() == Some("agent-token m1 /state/agent 8790")
                })
                .await;

                // A run, through the app's slot container.
                bench.take(&agent, vec![bench.item(2, &created, Some(bench.run("run_1")), "m1")]).await;
                until(&agent, "its run running", |view| has_event(view, app_event("running", "run_1"))).await;
                eventually_so("the run says what it was given", || async {
                    bench.said("said").as_deref() == Some("from-the-run /state/apps/shop 8080")
                })
                .await;
                assert_eq!(bench.said("engine-said").as_deref(), Some(""));
                assert!(!bench.engine_socket().exists());

                // Its hosts through the router: the session origin to the front, a port to the app's container,
                // the agent's host to the agent's.
                until(&agent, "every host routed", |view| {
                    view.routes.len() == 3 && view.routes.iter().all(|route| route.state == SessionRouteState::Programmed)
                })
                .await;
                let origin = bench.routed(&format!("{SESSION}.apps.example.com")).await;
                assert!(origin.starts_with("HTTP/1.1") && !origin.contains("host_unrouted"), "{origin}");
                eventually_so("the app's port routed", || async {
                    bench.routed(&format!("8080-{SESSION}.apps.example.com")).await.ends_with("shop\n")
                })
                .await;
                eventually_so("the agent's host routed", || async {
                    bench.routed(&format!("assistant-{SESSION}.apps.example.com")).await.ends_with("assistant m1\n")
                })
                .await;

                // Another agent setting restarts the agent in its own container, and touches no app run.
                let (agent_container, shop_container) = (bench.container("-agent")["Id"].clone(), shop["Id"].clone());
                bench.take(&agent, vec![bench.item(3, &created, Some(bench.run("run_1")), "m2")]).await;
                eventually_so("the agent restarted with its new setting", || async {
                    bench.said("agent-said").as_deref() == Some("agent-token m2 /state/agent 8790")
                })
                .await;
                eventually_so("the agent's host answers with it", || async {
                    bench.routed(&format!("assistant-{SESSION}.apps.example.com")).await.ends_with("assistant m2\n")
                })
                .await;
                assert_eq!((bench.container("-agent")["Id"].clone(), bench.container("-app-shop")["Id"].clone()), (agent_container, shop_container));
                let view = agent.session(SESSION).unwrap();
                assert!(!has_event(&view, app_event("ready", "run_1")), "{:?}", view.events);
                let front = view.front.unwrap().instance;
                let (database, token) = containers_through_the_engine(&bench, &agent, &created).await;
                (front, bench.container("-app-shop"), bench.container("-agent"), database, token)
            })
            .await;
        // The agent ends: what it made goes on.
        drop(first);

        let agent = bench.agent().await;
        let view = until(&agent, "adopted", |view| view.state == SessionState::Running && view.front.is_some()).await;
        assert_eq!(view.front.unwrap().instance, front);
        tokio::time::sleep(Duration::from_secs(2)).await;
        assert_eq!(bench.container("-app-shop")["Id"], shop["Id"]);
        assert_eq!(bench.container("-agent")["Id"], assistant["Id"]);
        let view = agent.session(SESSION).unwrap();
        assert!(!has_event(&view, app_event("ready", "run_2")), "{:?}", view.events);
        assert!(bench.routed(&format!("8080-{SESSION}.apps.example.com")).await.ends_with("shop\n"));
        // Its engine listens again for the run that started the database, with the token that run holds.
        let inspected = bench.engine(&token, Method::GET, &format!("/v1.41/containers/{database}/json"), None).await;
        assert_eq!(inspected.0, 200, "{}", inspected.1);
        assert_eq!(serde_json::from_str::<Value>(&inspected.1).unwrap()["State"]["Running"], true);

        // The app's container crashes: its front reports the run ended, and it is made anew with another token.
        docker(&["kill", "--signal", "KILL", shop["Id"].as_str().unwrap()]);
        until(&agent, "its run ended", |view| has_event(view, app_event("ready", "run_2"))).await;
        eventually_so("the app's container made anew", || async {
            bench.containers().get(&format!("telo-{}-session-{SESSION}-app-shop", bench.machine)).is_some_and(|again| {
                again["Id"] != shop["Id"] && again["State"]["Running"] == true && token_of(again) != token_of(&shop)
            })
        })
        .await;

        let absent = json!({ "state": "absent", "sessionId": SESSION, "generation": 6 });
        bench.take(&agent, vec![absent]).await;
        until(&agent, "absent", |view| view.state == SessionState::Absent).await;
        // Its containers, the database its run started among them, go with it.
        assert!(bench.containers().is_empty());
        assert!(docker_lines(&["inspect", "-f", "{{.Id}}", &database]).is_empty());
        let label = format!("label=deploy.telo.run/session={SESSION}");
        assert!(docker_lines(&["network", "ls", "-q", "--filter", &label]).is_empty());
        assert!(!bench.storage().exists());
    });
}
