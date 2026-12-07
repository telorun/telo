//! The agent's move to another release, by real containers: agents on no network at all, and what they ask
//! served over a socket by this process. Run with `TELO_REQUIRE_DOCKER_TESTS=1`.

#![cfg(target_os = "linux")]

mod support;

use std::cell::RefCell;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::rc::Rc;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use aws_lc_rs::digest::{digest, SHA256};
use aws_lc_rs::signature::{Ed25519KeyPair, KeyPair};
use serde_json::{json, Value};
use support::{architecture, docker, docker_lines, docker_tests, eventually, on_thread, state_dir, text};
use telo_agent::driver::{Faults, Replaced, Surroundings};
use telo_agent::identity::{Enrolled, Identity};
use telo_agent::machine::edge::{Edge, EdgeError, EdgeFacts, RouteStatus, RouteTable};
use telo_agent::random::random_hex;
use telo_agent::teardown::{self, Begun};
use telo_agent::Work;
use telo_agent_protocol::{RouteAddress, SealingKeyPair};
use telorun_http_transport::http::StatusCode;
use telorun_http_transport::{Body, IncomingBody, Listener, Request, Response, ServerOptions};
use telorun_release_signature::{
    embedded_release_keys, encode_base64_url, key_id_of, pae, serialize_envelope, RELEASE_PAYLOAD_TYPE,
};
use tokio::task::JoinHandle;

const OLD: &str = "0.4.0";
const NEW: &str = "0.5.0";

/// What the agents ask, and what they said.
#[derive(Default)]
struct Served {
    /// By digest or tag, with its media type.
    content: BTreeMap<String, Vec<u8>>,
    /// The agent's images as the download route lays them out, by file.
    downloads: BTreeMap<String, Vec<u8>>,
    release: Value,
    revision: u32,
    observed: Vec<Value>,
    /// What the desired state's `teardown` is.
    teardown: Value,
}

type Serving = Arc<Mutex<Served>>;

async fn answer(served: Serving, request: Request<IncomingBody>) -> Response<Body> {
    let path = request.uri().path().to_owned();
    let query = request.uri().query().unwrap_or_default().to_owned();
    let status = |status| {
        let mut answer = Response::new(Body::empty());
        *answer.status_mut() = status;
        answer
    };
    let json_of = |value: &Value| {
        let mut answer = Response::new(Body::from(value.to_string()));
        answer.headers_mut().insert("content-type", "application/json".parse().unwrap());
        answer
    };
    if path == "/agent/v1/desired" {
        for _ in 0..40 {
            {
                let served = served.lock().unwrap();
                let revision = format!("r{}", served.revision);
                if !query.contains(&format!("after={revision}")) {
                    return json_of(&json!({
                        "protocol": "telo-deploy-agent", "generation": 1, "cursor": revision, "more": false,
                        "listing": { "complete": true }, "removed": [], "features": [], "controlPlaneCa": null,
                        "controlPlaneSealingKey": { "kty": "OKP", "crv": "X25519", "x": "A".repeat(43) },
                        "release": served.release,
                        "settings": { "generation": 1, "values": {}, "grants": [] },
                        "teardown": served.teardown,
                        "deployments": [], "volumes": [], "preparations": [], "logTails": [], "checks": [], "forwards": [],
                    }));
                }
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        return status(StatusCode::NO_CONTENT);
    }
    if path == "/agent/v1/observed" {
        let body = request.into_body().read_to_end(1 << 20).await.unwrap_or_default();
        let observed: Value = serde_json::from_slice(&body).unwrap_or_default();
        let mut served = served.lock().unwrap();
        let revision = format!("r{}", served.revision);
        served.observed.push(observed);
        return json_of(&json!({ "revision": revision, "features": [], "resendAll": false }));
    }
    let name = path.rsplit('/').next().unwrap_or_default().to_owned();
    if path.starts_with("/agent/download/") {
        return match served.lock().unwrap().downloads.get(&name).cloned() {
            None => status(StatusCode::NOT_FOUND),
            Some(bytes) => Response::new(Body::from(bytes)),
        };
    }
    let found = served.lock().unwrap().content.get(&name).cloned();
    match found {
        None => status(StatusCode::NOT_FOUND),
        Some(bytes) => {
            let said: Value = serde_json::from_slice(&bytes).unwrap_or_default();
            let digest = format!("sha256:{}", hex(&bytes));
            let mut answer = Response::new(Body::from(bytes));
            let media_type = said["mediaType"].as_str().filter(|_| path.contains("/manifests/"));
            let headers = answer.headers_mut();
            headers.insert("content-type", media_type.unwrap_or("application/octet-stream").parse().unwrap());
            headers.insert("docker-content-digest", digest.parse().unwrap());
            answer
        }
    }
}

/// A ustar archive of regular files, as the control plane lays an image out.
fn tar_of(entries: &[(String, Vec<u8>)]) -> Vec<u8> {
    let mut archive = Vec::new();
    for (name, content) in entries {
        let mut header = vec![0_u8; 512];
        header[..name.len()].copy_from_slice(name.as_bytes());
        header[100..107].copy_from_slice(b"0000644");
        header[124..135].copy_from_slice(format!("{:011o}", content.len()).as_bytes());
        header[148..156].copy_from_slice(b"        ");
        header[156] = b'0';
        header[257..263].copy_from_slice(b"ustar\0");
        let sum: u32 = header.iter().map(|byte| u32::from(*byte)).sum();
        header[148..156].copy_from_slice(format!("{sum:06o}\0 ").as_bytes());
        archive.extend_from_slice(&header);
        archive.extend_from_slice(content);
        archive.resize(archive.len().next_multiple_of(512), 0);
    }
    archive.extend_from_slice(&[0; 1024]);
    archive
}

fn hex(bytes: &[u8]) -> String {
    digest(&SHA256, bytes).as_ref().iter().map(|byte| format!("{byte:02x}")).collect()
}

/// Signed by the committed TEST release key.
fn signed(payload: &Value) -> String {
    let payload = payload.to_string();
    let seed = digest(&SHA256, b"telo-release-signature-test/release-key");
    let key = Ed25519KeyPair::from_seed_unchecked(seed.as_ref()).unwrap();
    let keyid = key_id_of(&encode_base64_url(key.public_key().as_ref())).unwrap();
    let signature = key.sign(&pae(RELEASE_PAYLOAD_TYPE, payload.as_bytes()));
    json!({
        "payloadType": RELEASE_PAYLOAD_TYPE,
        "payload": encode_base64_url(payload.as_bytes()),
        "signatures": [{ "keyid": keyid, "sig": encode_base64_url(signature.as_ref()) }],
    })
    .to_string()
}

/// A machine with an agent of some release on it.
struct Bench {
    /// Holds the state directory and the control plane's socket.
    root: tempfile::TempDir,
    state: PathBuf,
    machine: String,
    name: String,
    served: Serving,
    task: JoinHandle<()>,
    images: RefCell<Vec<String>>,
}

/// The program with what it links against, once for all images.
fn context() -> &'static Path {
    static CONTEXT: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();
    CONTEXT.get_or_init(|| {
        let program = std::env::current_exe().unwrap();
        let directory = Box::leak(Box::new(tempfile::tempdir().unwrap())).path();
        let libraries = directory.join("agent");
        std::fs::create_dir(&libraries).unwrap();
        let linked = String::from_utf8(Command::new("ldd").arg(&program).output().unwrap().stdout).unwrap();
        for library in linked.split_whitespace().filter(|word| word.starts_with('/')) {
            std::fs::copy(library, libraries.join(library.rsplit('/').next().unwrap())).unwrap();
        }
        std::fs::copy(&program, libraries.join("program")).unwrap();
        std::fs::write(directory.join("run.sh"), "#!/bin/sh\nexport TELO_TEST_ARGUMENTS=\"$*\"\nexec /agent/ld-linux* --library-path /agent /agent/program --ignored --exact agent --nocapture --quiet\n").unwrap();
        directory.to_owned()
    })
}

impl Bench {
    fn new() -> Self {
        let root = state_dir();
        let state = root.path().join("state");
        std::fs::create_dir(&state).unwrap();
        let machine = random_hex::<8>().unwrap();
        let identity = Identity {
            format: 1,
            machine: machine.clone(),
            enrolled: Some(Enrolled {
                agent_id: "agt_aaaaaaaaaaaaaaaaaaaaaa".into(),
                secret: "secret".into(),
                target_id: "tgt_aaaaaaaaaaaaaaaaaaaaaa".into(),
                target_name: "machine".into(),
                control_plane: "https://telo.example.com".into(),
                certificates: None,
                sealing_key: SealingKeyPair::generate().unwrap().private_key().unwrap(),
                token: String::new(),
                // As an agent enrolled before drivers were recorded is.
                driver: None,
            }),
            enrolling: None,
        };
        identity.keep(&state).unwrap();
        let served: Serving = Arc::default();
        let listener = tokio::net::UnixListener::bind(root.path().join("cp.sock")).unwrap();
        let of = Arc::clone(&served);
        let handler = move |request: Request<IncomingBody>, _| answer(Arc::clone(&of), request);
        let task = tokio::spawn(async move {
            let options = ServerOptions::default();
            telorun_http_transport::serve(Listener::Unix(listener), options, handler, std::future::pending()).await;
        });
        let name = format!("telo-agent-test-{machine}");
        Self { root, state, machine, name, served, task, images: RefCell::default() }
    }

    /// An image of a release, as the engine has it.
    fn image(&self, version: &str, mode: &str) -> String {
        let name = format!("telo-agent-test:{}", random_hex::<8>().unwrap());
        let directory = tempfile::tempdir().unwrap();
        for (file, content) in [("version", version), ("mode", mode)] {
            std::fs::write(directory.path().join(file), content).unwrap();
        }
        // Its layers of the program are the same for all, and so is the engine's copy of them.
        let dockerfile = format!(
            "FROM busybox:1.37.0\nCOPY agent /agent\nCOPY --chmod=755 run.sh /run.sh\nRUN echo '{version}' > /version && echo '{mode}' > /mode\n\
             ENTRYPOINT [\"/run.sh\"]\n"
        );
        let file = directory.path().join("Dockerfile");
        std::fs::write(&file, dockerfile).unwrap();
        docker(&["build", "-q", "-t", &name, "-f", file.to_str().unwrap(), context().to_str().unwrap()]);
        self.images.borrow_mut().push(name.clone());
        name
    }

    /// Runs an agent of a release on the control plane's machine, as `compose.yaml` does.
    fn run(&self, version: &str, config: &str) {
        let image = self.image(version, "");
        let root = self.root.path().display().to_string();
        let config = format!("controlPlane: {{ upstream: \"{root}/cp.sock\" }}\n{config}");
        self.start(&image, &root, &[&format!("TELO_AGENT_CONFIG={config}")]);
    }

    /// Runs an agent of an image on another machine, as `docker.sh` does: its state directory mounted at
    /// its own path.
    fn run_alone(&self, image: &str) {
        self.start(image, &self.state.display().to_string(), &[]);
    }

    /// Runs the program of the first release once, as a person runs a command on the machine with the agent's
    /// directory above the state directory mounted: whether it ended well, and what it said.
    fn command(&self, arguments: &[&str]) -> (bool, String) {
        let image = self.image(OLD, "");
        let root = self.root.path().display().to_string();
        let group =
            std::fs::metadata("/var/run/docker.sock").map(|of| std::os::unix::fs::MetadataExt::gid(&of)).unwrap();
        let user = std::os::unix::fs::MetadataExt::uid(&std::fs::metadata(&root).unwrap());
        let (user, mount) = (format!("{user}:{group}"), format!("{root}:{root}"));
        let test_state = format!("TELO_TEST_STATE={}", self.state.display());
        let mut command = Command::new("docker");
        command.args(["run", "--rm", "--network", "none", "--user", &user, "-v", &mount, "-e", &test_state, &image]);
        let output = command.args(arguments).output().unwrap();
        let said = [output.stdout, output.stderr].map(|bytes| String::from_utf8_lossy(&bytes).into_owned()).concat();
        (output.status.success(), said)
    }

    fn start(&self, image: &str, mounted: &str, environment: &[&str]) {
        let state = self.state.display().to_string();
        let group =
            std::fs::metadata("/var/run/docker.sock").map(|of| std::os::unix::fs::MetadataExt::gid(&of)).unwrap();
        let user = std::os::unix::fs::MetadataExt::uid(&std::fs::metadata(&state).unwrap());
        let (user, mount, test_state) =
            (format!("{user}:{group}"), format!("{mounted}:{mounted}"), format!("TELO_TEST_STATE={state}"));
        let mut arguments = vec![
            "run",
            "-d",
            "--name",
            &self.name,
            "--network",
            "none",
            "--restart",
            "unless-stopped",
            "--user",
            &user,
            "-v",
            "/var/run/docker.sock:/var/run/docker.sock",
            "-v",
            &mount,
            "-e",
            &test_state,
        ];
        for variable in environment {
            arguments.extend(["-e", variable]);
        }
        arguments.extend([image, "run"]);
        docker(&arguments);
    }

    /// Publishes a release whose agent is `image`, and names it as the one to move to.
    fn release(&self, version: &str, image: Option<&str>, update: &str, altered: bool) {
        let mut served = self.served.lock().unwrap();
        let mut images = Vec::new();
        if let Some(image) = image {
            let directory = tempfile::tempdir().unwrap();
            let saved = directory.path().join("image.tar");
            docker(&["save", "-o", saved.to_str().unwrap(), image]);
            assert!(Command::new("tar")
                .arg("xf")
                .arg(&saved)
                .arg("-C")
                .arg(directory.path())
                .status()
                .unwrap()
                .success());
            for entry in std::fs::read_dir(directory.path().join("blobs/sha256")).unwrap() {
                let entry = entry.unwrap();
                let name = format!("sha256:{}", entry.file_name().to_str().unwrap());
                served.content.insert(name, std::fs::read(entry.path()).unwrap());
            }
            let index: Value =
                serde_json::from_slice(&std::fs::read(directory.path().join("index.json")).unwrap()).unwrap();
            let digest = text(&index["manifests"][0], "digest");
            // What the download route sends for it: the platform's manifest, its configuration and its layers.
            let manifest: Value = serde_json::from_slice(&served.content[&digest]).unwrap();
            let mut entries = vec![("oci-manifest.json".to_owned(), served.content[&digest].clone())];
            entries.push(("config.json".to_owned(), served.content[&text(&manifest["config"], "digest")].clone()));
            for (at, layer) in manifest["layers"].as_array().unwrap().iter().enumerate() {
                entries.push((format!("{at}.tar"), served.content[&text(layer, "digest")].clone()));
            }
            entries.push(("manifest.json".to_owned(), b"[]".to_vec()));
            let file = format!("telo-agent-{version}-linux-{}.tar", architecture());
            served.downloads.insert(file, tar_of(&entries));
            images.push(json!({
                "role": "deploy-agent", "repository": "docker.io/telorun/telo-agent", "tag": version, "digest": digest,
                "platforms": [{ "os": "linux", "arch": architecture(), "libc": null, "digest": digest }],
            }));
        }
        let payload = json!({
            "release": 1, "product": "control-plane", "version": version, "publishedAt": "2026-12-01T10:00:00Z",
            "images": images, "files": [], "agentGenerations": [1],
        });
        let mut envelope = signed(&payload);
        if altered {
            let other = json!({ "release": 2 }).to_string();
            let mut whole: Value = serde_json::from_str(&envelope).unwrap();
            whole["payload"] = encode_base64_url(other.as_bytes()).into();
            envelope = whole.to_string();
        }
        let keys = serialize_envelope(embedded_release_keys()).into_bytes();
        let mut layers = Vec::new();
        for bytes in [envelope.into_bytes(), keys] {
            let digest = format!("sha256:{}", hex(&bytes));
            layers.push(json!({ "mediaType": "application/json", "digest": digest, "size": bytes.len() }));
            served.content.insert(digest, bytes);
        }
        let manifest = json!({
            "schemaVersion": 2, "mediaType": "application/vnd.oci.image.manifest.v1+json",
            "artifactType": "application/vnd.telo.release.v1+json",
            "config": { "mediaType": "application/vnd.oci.empty.v1+json", "digest": format!("sha256:{}", hex(b"{}")), "size": 2 },
            "layers": layers,
        });
        served.content.insert(version.to_owned(), manifest.to_string().into_bytes());
        let reference = format!("oci://ghcr.io/telorun/releases/control-plane:{version}");
        served.release = json!({ "version": version, "reference": reference, "update": update });
        served.revision += 1;
    }

    /// The last thing that was said.
    fn said(&self) -> Value {
        self.served.lock().unwrap().observed.last().cloned().unwrap_or_default()
    }

    async fn until(&self, what: &str, is_so: impl Fn(&Value) -> bool) -> Value {
        let found = Rc::new(RefCell::new(Value::Null));
        eventually(what, || async {
            let said = self.said();
            let so = is_so(&said);
            *found.borrow_mut() = said;
            so
        })
        .await;
        let said = found.borrow().clone();
        said
    }

    /// Every agent's container, by name.
    fn agents(&self) -> Vec<String> {
        docker_lines(&["ps", "-a", "--format", "{{.Names}} {{.State}}", "--filter", &format!("name={}", self.name)])
    }

    /// One alone is there, under its name, and it is of this release.
    async fn one(&self, version: &str, what: &str) {
        let alone = [format!("{} running", self.name)];
        eventually(what, || async { self.agents() == alone && self.said()["agent"]["version"] == version }).await;
        let policy = docker(&["inspect", "-f", "{{.HostConfig.RestartPolicy.Name}}", &self.name]);
        assert_eq!(policy, "unless-stopped", "{what}");
        assert_eq!(docker(&["exec", &self.name, "cat", "/version"]), version, "{what}");
    }
}

impl Drop for Bench {
    fn drop(&mut self) {
        self.task.abort();
        if std::thread::panicking() {
            eprintln!("{:?} {:#}", self.agents(), self.said());
            for agent in self.agents() {
                let name = agent.split(' ').next().unwrap();
                let logs = Command::new("docker").args(["logs", name]).output().unwrap();
                eprintln!("{name}: {}{}", String::from_utf8_lossy(&logs.stdout), String::from_utf8_lossy(&logs.stderr));
            }
        }
        for agent in self.agents() {
            docker_lines(&["rm", "-f", "-v", agent.split(' ').next().unwrap()]);
        }
        let own = format!("telo-agent/{}", self.machine);
        for image in docker_lines(&["images", "--format", "{{.Repository}}:{{.Tag}}", &own]) {
            docker_lines(&["rmi", &image]);
        }
        for image in self.images.borrow().iter() {
            docker_lines(&["rmi", image]);
        }
    }
}

fn update(said: &Value) -> (&str, &str) {
    (said["update"]["version"].as_str().unwrap_or_default(), said["update"]["status"].as_str().unwrap_or_default())
}

struct NoEdge;

impl Edge for NoEdge {
    fn apply<'a>(&'a self, _: &'a RouteTable) -> Work<'a, Result<(), EdgeError>> {
        Box::pin(std::future::ready(Ok(())))
    }

    fn retry_window(&self) -> std::time::Duration {
        std::time::Duration::from_millis(1100)
    }

    fn status(&self, _: &str, _: &str, _: &RouteAddress) -> Option<RouteStatus> {
        None
    }

    fn facts(&self) -> EdgeFacts {
        EdgeFacts::default()
    }

    fn teardown(&self) -> Work<'_, Result<(), EdgeError>> {
        Box::pin(std::future::ready(Ok(())))
    }
}

/// The agent of an image, which says what release it is and how it fails. It answers no address and closes none.
#[test]
#[ignore = "is run by the other tests, in containers"]
fn agent() {
    std::process::exit(i32::from(another_release()));
}

fn written(file: &str) -> String {
    std::fs::read_to_string(file).unwrap_or_default().trim().to_owned()
}

fn another_release() -> u8 {
    telo_agent::be_version(&written("/version"));
    let arguments: Vec<String> =
        std::env::var("TELO_TEST_ARGUMENTS").unwrap_or_default().split_whitespace().map(str::to_owned).collect();
    // What finishes a purge runs the program as it is, whatever the image's mode.
    if arguments.first().is_some_and(|command| command == "teardown")
        && arguments.get(1).is_some_and(|word| word == "--after")
    {
        return telo_agent::program::main(&arguments, Replaced::default());
    }
    let mode = written("/mode");
    let mut faults = Faults::default();
    let mut within = None;
    if mode == "crashes" {
        eprintln!("it is broken");
        return 3;
    }
    if mode == "removes itself" {
        return remove_itself();
    }
    if let Some(purge) = mode.strip_prefix("tears down") {
        return tear_down(purge == " with purge");
    }
    if mode == "unreachable" {
        let config = std::env::var("TELO_AGENT_CONFIG").unwrap_or_default();
        std::env::set_var("TELO_AGENT_CONFIG", config.replace("cp.sock", "nothing.sock"));
        within = Some(Duration::from_secs(2));
    }
    if let Some(point) = mode.strip_prefix("dies at ") {
        let point = point.to_owned();
        // Once: what comes after a kill is what is tried.
        let state = std::env::var("TELO_TEST_STATE").unwrap_or_default();
        faults = Faults::at(move |reached| {
            let died = Path::new(&state).join("died");
            if reached == point && !died.exists() {
                drop(std::fs::write(&died, ""));
                std::process::exit(9);
            }
            false
        });
    }
    let replaced = Replaced {
        open_network: true,
        shared_engine: true,
        edge: Some(Rc::new(NoEdge)),
        faults,
        update_within: within,
        state: Some(std::env::var("TELO_TEST_STATE").unwrap_or_default().into()),
        ..Replaced::default()
    };
    telo_agent::program::main(&arguments, replaced)
}

/// What a teardown ends with: the agent's own container removed by the agent itself, as the engine lets it.
fn remove_itself() -> u8 {
    let state = PathBuf::from(std::env::var("TELO_TEST_STATE").unwrap_or_default());
    let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    runtime.block_on(tokio::task::LocalSet::new().run_until(async {
        let identity = Identity::read(&state).unwrap().unwrap();
        let replaced =
            Replaced { open_network: true, shared_engine: true, edge: Some(Rc::new(NoEdge)), ..Replaced::default() };
        let config = Rc::new(telo_agent::config::Config::load(None).unwrap());
        let surroundings = Surroundings { state: state.clone(), machine: identity.machine, config, replaced };
        let Ok(opened) = telo_agent::drivers::open(surroundings).await else { return 4 };
        match opened.replacement.unwrap().remove_itself(&state, false).await {
            // Removed, it is killed before it is answered; answered, it ends now and is started again by nothing.
            Ok(()) => 0,
            Err(why) => {
                eprintln!("{why}");
                5
            }
        }
    }))
}

/// A teardown the agent that runs began, on a machine that is not the control plane's, with nobody to tell: what
/// it removes, forgets, and how its container goes.
fn tear_down(purge: bool) -> u8 {
    let state = PathBuf::from(std::env::var("TELO_TEST_STATE").unwrap_or_default());
    let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    runtime.block_on(tokio::task::LocalSet::new().run_until(async {
        let replaced =
            || Replaced { open_network: true, shared_engine: true, edge: Some(Rc::new(NoEdge)), ..Replaced::default() };
        let identity = Identity::read(&state).unwrap().unwrap();
        let config = Rc::new(telo_agent::config::Config::load(None).unwrap());
        let surroundings = Surroundings {
            state: state.clone(),
            machine: identity.machine,
            config: Rc::clone(&config),
            replaced: replaced(),
        };
        let Ok(opened) = telo_agent::drivers::open(surroundings).await else { return 4 };
        let asked = Begun { purge, tell: false, ends_agent: true };
        if teardown::begin(&*opened.ledger, asked).await.is_err() {
            return 6;
        }
        drop(opened);
        match teardown::finish(&state, config, None, replaced(), None, None, None).await {
            // Its container is removed by now, or about to be.
            Ok(_) => 0,
            Err(refusal) => {
                eprintln!("{refusal}");
                5
            }
        }
    }))
}

#[test]
fn an_agent_moves_to_a_signed_release_and_back_to_none() {
    if !docker_tests() {
        return;
    }
    on_thread(|| async {
        let bench = Bench::new();
        bench.run(OLD, "");
        bench.until("the first", |said| said["agent"]["version"] == OLD).await;
        // Nothing unsigned, and nothing older.
        bench.release("0.4.5", None, "automatic", true);
        let said = bench.until("unsigned", |said| update(said) == ("0.4.5", "failed")).await;
        assert_eq!(said["update"]["outcome"]["code"], "release_signature_invalid", "{said:#}");
        bench.release("0.3.9", None, "automatic", false);
        let said = bench.until("older", |said| update(said) == ("0.3.9", "failed")).await;
        assert_eq!(said["update"]["outcome"]["code"], "release_older");
        // Nor where the target says by hand.
        bench.release("0.4.6", None, "manual", false);
        bench.until("held", |said| update(said) == ("0.4.6", "held")).await;
        bench.one(OLD, "the first still").await;

        // One that does not start, and one that does not reach the control plane, leave it.
        for (version, mode, why) in
            [("0.4.7", "crashes", "it is broken"), ("0.4.8", "unreachable", "the control plane was not reached")]
        {
            bench.release(version, Some(&bench.image(version, mode)), "automatic", false);
            let said = bench.until(mode, |said| update(said) == (version, "failed")).await;
            let detail = text(&said["update"]["outcome"], "detail");
            assert!(detail.contains(why), "{detail}");
            bench.one(OLD, mode).await;
        }

        bench.release(NEW, Some(&bench.image(NEW, "")), "automatic", false);
        bench.until("the next", |said| said["agent"]["version"] == NEW && update(said) == (NEW, "done")).await;
        bench.one(NEW, "the next").await;
        assert!(bench.state.join("release-keys.dsse.json").exists());
        // It starts again as any does, and moves on as any does.
        docker(&["restart", &bench.name]);
        bench.one(NEW, "after a restart").await;
        bench.release("0.6.0", Some(&bench.image("0.6.0", "")), "automatic", false);
        bench.until("the one after", |said| update(said) == ("0.6.0", "done")).await;
        bench.one("0.6.0", "the one after").await;
    });
}

#[test]
fn a_kill_while_it_takes_the_place_leaves_one_agent() {
    if !docker_tests() {
        return;
    }
    on_thread(|| async {
        for (point, version) in [
            ("successor.synced", OLD),
            ("successor.persisted", NEW),
            ("successor.stopped", NEW),
            ("successor.opened", NEW),
        ] {
            let bench = Bench::new();
            bench.run(OLD, "");
            bench.until("the first", |said| said["agent"]["version"] == OLD).await;
            bench.release(NEW, Some(&bench.image(NEW, &format!("dies at {point}"))), "automatic", false);
            eventually(point, || async { bench.state.join("died").exists() }).await;
            bench.one(version, point).await;
        }
        // And nobody moves whose machine says so.
        let bench = Bench::new();
        bench.run(OLD, "update: manual");
        bench.until("the first", |said| said["agent"]["version"] == OLD).await;
        bench.release(NEW, None, "automatic", false);
        bench.until("held", |said| update(said) == (NEW, "held")).await;
    });
}

#[test]
fn an_agent_container_removes_itself_and_nothing_starts_it_again() {
    if !docker_tests() {
        return;
    }
    on_thread(|| async {
        let bench = Bench::new();
        bench.run_alone(&bench.image(OLD, "removes itself"));
        eventually("its container is gone", || async { bench.agents().is_empty() }).await;
        tokio::time::sleep(Duration::from_secs(3)).await;
        assert_eq!(bench.agents(), Vec::<String>::new(), "it was started again");
    });
}

#[test]
fn an_agent_on_the_control_planes_machine_tears_down_reports_once_and_stays() {
    if !docker_tests() {
        return;
    }
    on_thread(|| async {
        let bench = Bench::new();
        bench.run(OLD, "");
        bench.until("the first", |said| said["agent"]["version"] == OLD).await;
        {
            let mut served = bench.served.lock().unwrap();
            served.teardown = json!({ "purge": false });
            served.revision += 1;
        }
        let said = bench.until("the teardown", |said| said["teardown"] == json!({ "purge": false })).await;
        assert_eq!(said["environments"], json!([]), "{said:#}");
        eventually("the ledger is gone", || async { !bench.state.join("ledger").exists() }).await;
        // Without purge who the machine is stays, and the agent of this machine is removed by nobody but
        // `uninstall`; it reports nothing more.
        assert!(bench.state.join("identity.json").exists());
        tokio::time::sleep(Duration::from_secs(3)).await;
        let told = bench.served.lock().unwrap().observed.iter().filter(|said| !said["teardown"].is_null()).count();
        assert_eq!(told, 1);
        assert_eq!(bench.agents(), [format!("{} running", bench.name)]);
    });
}

#[test]
fn a_purge_leaves_neither_the_agent_nor_its_state_directory() {
    if !docker_tests() {
        return;
    }
    on_thread(|| async {
        let bench = Bench::new();
        std::fs::create_dir_all(bench.state.join("volumes/vol_a")).unwrap();
        bench.run_alone(&bench.image(OLD, "tears down with purge"));
        eventually("nothing is left", || async { bench.agents().is_empty() && !bench.state.exists() }).await;
        tokio::time::sleep(Duration::from_secs(3)).await;
        assert_eq!(bench.agents(), Vec::<String>::new(), "it was started again");
        assert!(bench.root.path().exists());
        // Run again, it says there is nothing to remove, and makes nothing.
        let (ended, said) = bench.command(&["teardown", "--purge", "--yes"]);
        let sentence = format!("Nothing of the agent's is in `{}`: there is nothing to remove.", bench.state.display());
        assert!(ended && said.contains(&sentence), "{said}");
        assert!(!bench.state.exists());
    });
}

#[test]
fn a_purge_leaves_a_state_directory_holding_what_is_not_the_agent_s_and_says_so() {
    if !docker_tests() {
        return;
    }
    on_thread(|| async {
        let bench = Bench::new();
        std::fs::write(bench.state.join("notes.txt"), "not the agent's").unwrap();
        bench.run_alone(&bench.image(OLD, "tears down with purge"));
        let finisher = format!("{}-teardown", bench.name);
        let left = [format!("{finisher} exited")];
        eventually("the finisher ends", || async { bench.agents() == left }).await;
        let entries: Vec<String> = std::fs::read_dir(&bench.state)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect();
        assert_eq!(entries, ["notes.txt"]);
        assert_ne!(docker(&["inspect", "-f", "{{.State.ExitCode}}", &finisher]), "0");
        let said = Command::new("docker").args(["logs", &finisher]).output().unwrap();
        let said = String::from_utf8_lossy(&said.stderr);
        assert!(said.contains(&format!("{} stays", bench.state.display())) && said.contains("notes.txt"), "{said}");
    });
}

#[test]
fn without_a_purge_the_state_directory_keeps_exactly_who_the_machine_is_its_authority_release_keys_and_volumes() {
    if !docker_tests() {
        return;
    }
    on_thread(|| async {
        let bench = Bench::new();
        std::fs::create_dir_all(bench.state.join("volumes/vol_a")).unwrap();
        std::fs::write(bench.state.join("volumes/vol_a/data"), "kept").unwrap();
        for directory in ["ca", "proxy", "closures"] {
            std::fs::create_dir_all(bench.state.join(directory)).unwrap();
        }
        for file in ["settings.json", "desired-cursor", "enrollment-token", "update.json", "release-keys.dsse.json"] {
            std::fs::write(bench.state.join(file), "{}").unwrap();
        }
        bench.run_alone(&bench.image(OLD, "tears down"));
        eventually("its container is gone", || async { bench.agents().is_empty() }).await;
        let mut entries: Vec<String> = std::fs::read_dir(&bench.state)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect();
        entries.sort();
        assert_eq!(entries, ["ca", "identity.json", "release-keys.dsse.json", "volumes"]);
        assert!(bench.state.join("volumes/vol_a/data").exists());
    });
}
