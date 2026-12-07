//! A control plane in this process, a registry holding one runtime image, and agents on this machine's
//! engine. Everything an agent makes is labelled with its own random id and removed with it, whatever
//! becomes of the test; nothing else on the engine is touched.
#![allow(dead_code)]

pub mod edge;

use std::cell::RefCell;
use std::collections::BTreeMap;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::rc::Rc;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use telo_control_plane::config::Config as ControlPlaneConfig;
use telo_control_plane::host::{Faults as ControlPlaneFaults, Host};
use telo_control_plane::identity::sign_in_codes::create_sign_in_code;
use telo_control_plane::model::telo_releases::{keep_envelope, ReleaseIndex};
use telo_control_plane::start::{open, Replaced as ControlPlaneReplaced};
use telo_agent::agent::{Agent, Opening, Options};
use telo_agent::config::Config;
use telo_agent::driver::{Faults, Replaced};
use telo_agent::enrollment::TokenSource;
use telo_agent::machine::caddy::configuration::EdgeOptions;
use telo_agent::machine::edge::{Edge, EdgeError, EdgeFacts, RouteStatus, RouteTable};
use telo_agent::Work;
use telo_agent_protocol::RouteAddress;
use telorun_http_transport::http::Method;
use telorun_http_transport::{Body, Deadlines, EgressPolicy, HttpClient, Listener, Request};
use tokio::task::{JoinHandle, LocalSet};

pub const REQUIRED: &str = "TELO_REQUIRE_DOCKER_TESTS";
/// A real telo release in place of the stand-in: the directory of a deployed CLI, and its version.
pub const RELEASE: &str = "TELO_AGENT_TEST_RELEASE";
pub const RELEASE_VERSION: &str = "TELO_AGENT_TEST_RELEASE_VERSION";

/// The mirror fetches from anywhere, for a test that is run by hand.
pub const OPEN_MIRROR: &str = "TELO_AGENT_TEST_OPEN_MIRROR";

fn release() -> Option<PathBuf> {
    std::env::var_os(RELEASE).map(PathBuf::from)
}

pub fn telo() -> String {
    std::env::var(RELEASE_VERSION).unwrap_or_else(|_| "0.150.0".to_owned())
}

/// Small, and on every registry there is; what a release is made on, for one.
fn base_image() -> &'static str {
    if release().is_some() {
        "node:24-slim"
    } else {
        "busybox:1.37.0"
    }
}

/// Whether the tests that need this machine's engine run.
pub fn docker_tests() -> bool {
    let wanted = std::env::var(REQUIRED).is_ok_and(|value| value == "1");
    if !wanted {
        eprintln!("skipped: {REQUIRED}=1 runs the tests that make containers");
        return false;
    }
    let user = rustix_user();
    assert!(matches!(user, 0 | 1000), "volumes are given to user 1000, which takes root or that user, and not {user}");
    true
}

/// The uid an application runs as: one of Telo's where the test runs as root, its own otherwise.
pub fn is_application_user(uid: u32) -> bool {
    match rustix_user() {
        0 => telo_agent::machine::owners::TELO_UIDS.holds(uid),
        own => uid == own,
    }
}

fn rustix_user() -> u32 {
    let status = std::fs::read_to_string("/proc/self/status").unwrap();
    let line = status.lines().find(|line| line.starts_with("Uid:")).unwrap();
    line.split_whitespace().nth(2).unwrap().parse().unwrap()
}

pub fn docker(arguments: &[&str]) -> String {
    let output = Command::new("docker").args(arguments).output().unwrap();
    let text = |bytes: &[u8]| String::from_utf8_lossy(bytes).trim().to_owned();
    assert!(output.status.success(), "docker {arguments:?}: {}", text(&output.stderr));
    text(&output.stdout)
}

/// What a command of the engine's prints, or nothing where it fails: a `-f` format prints a line of its own
/// for what is not there.
pub fn docker_lines(arguments: &[&str]) -> Vec<String> {
    let output = Command::new("docker").args(arguments).output().unwrap();
    if !output.status.success() {
        return Vec::new();
    }
    String::from_utf8_lossy(&output.stdout).lines().map(str::to_owned).collect()
}

pub enum AsNetworkAdmin {
    /// It ran again with the right to the network, and passed.
    Outside,
    /// This is it.
    Within,
}

const WITHIN: &str = "TELO_AGENT_TEST_WITHIN";

/// Runs a test again as root with the right to a network and to files, in a container that has this machine's
/// files as they are, read-only but for temporary ones. What is in `environment` is what it is told.
pub fn as_network_admin(test: &str, network: &str, environment: &[(&str, &str)]) -> AsNetworkAdmin {
    if std::env::var_os(WITHIN).is_some() {
        return AsNetworkAdmin::Within;
    }
    run_as_network_admin(test, network, environment);
    AsNetworkAdmin::Outside
}

/// Runs a test again on the machine's own network, where it has a table of the packet filter of its own, gone
/// with it whatever becomes of it by the test named `removing`. Its table's name, where this is that one.
pub fn with_own_table(test: &str, removing: &str) -> Option<String> {
    const TABLE: &str = "TELO_AGENT_TEST_TABLE";
    if let Ok(table) = std::env::var(TABLE) {
        return Some(table);
    }
    // One at a time: their control planes name the same ports of the machine.
    static ONE: Mutex<()> = Mutex::new(());
    let _one = ONE.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    struct Removed<'a>(&'a str, &'a str);
    impl Drop for Removed<'_> {
        fn drop(&mut self) {
            run_as_network_admin(self.1, "host", &[(TABLE, self.0)]);
        }
    }
    let table = format!("telo-agent-test-{}", telo_agent::random::random_hex::<6>().unwrap());
    let removed = Removed(&table, removing);
    run_as_network_admin(test, "host", &[(TABLE, &table)]);
    drop(removed);
    None
}

fn run_as_network_admin(test: &str, network: &str, environment: &[(&str, &str)]) {
    let name = format!("telo-agent-test-{}", telo_agent::random::random_hex::<6>().unwrap());
    let mut command = Command::new("docker");
    command.args(["run", "--rm", "--init", "--name", &name, "--network", network, "--pid", "host", "--user", "0"]);
    command.args(["--cap-drop", "ALL"]);
    for capability in ["NET_ADMIN", "SYS_CHROOT", "CHOWN", "DAC_OVERRIDE", "FOWNER", "KILL", "SETUID", "SETGID"] {
        command.args(["--cap-add", capability]);
    }
    command.args(["-v", "/:/machine:ro", "-v", "/tmp:/machine/tmp"]);
    let told = environment.iter().map(|(name, value)| format!("{name}={value}"));
    for variable in told.chain([format!("{WITHIN}=1"), format!("{REQUIRED}=1")]) {
        command.args(["--env", &variable]);
    }
    for passed in ["PATH", "TELO_AGENT_TEST_LOG"] {
        if let Ok(value) = std::env::var(passed) {
            command.args(["--env", &format!("{passed}={value}")]);
        }
    }
    let program = std::env::current_exe().unwrap();
    command.args(["busybox:1.37.0", "/bin/chroot", "/machine"]).arg(program);
    command.args(["--exact", test, "--include-ignored", "--nocapture", "--test-threads", "1"]);
    let output = command.output().unwrap();
    // What the test left running goes with it.
    docker_lines(&["rm", "-f", &name]);
    let said = [output.stdout, output.stderr].map(|bytes| String::from_utf8_lossy(&bytes).into_owned()).concat();
    eprint!("{said}");
    assert!(std::thread::panicking() || (output.status.success() && said.contains("1 passed")), "{test} failed");
}

/// Runs a test's future on a thread of its own, as the agent's is.
pub fn on_thread<F: Future<Output = ()>>(work: impl FnOnce() -> F) {
    // What the agent says, where a test is run with `--nocapture`.
    if std::env::var("TELO_AGENT_TEST_LOG").is_ok() {
        telo_agent::log::start();
    }
    let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    runtime.block_on(LocalSet::new().run_until(work()));
}

// ---- the runtime image

/// A stand-in for a telo release: `telo deploy prepare` writes the closure an application's own files
/// describe, and `telo run` runs the `run.sh` beside the entry it is given last. It runs an application's
/// `prepare.sh` as well, which a release does not: it is what a hostile module could do if it did.
const TELO_SCRIPT: &str = r#"#!/bin/sh
case "$1" in
run)
  for entry; do :; done
  case " $* " in *" --no-input "*) ;; *) exit 64 ;; esac
  exec sh "$(dirname "$entry")/run.sh"
  ;;
deploy)
  if [ "$2" = build ]; then
    # What a build of a source writes: the application archive the image holds, said as the contract says it.
    [ -f "$3" ] || { printf '{"contract":2,"ok":false,"archive":null,"diagnostics":[{"severity":"error","message":"no entry"}],"refusals":[]}'; exit 1; }
    mkdir -p /telo/out
    cp /opt/built/shop.tar.gz /telo/out/shop.tar.gz
    printf '{"contract":2,"ok":true,"archive":{"file":"/telo/out/shop.tar.gz","digest":"%s"}}' "$(cat /opt/built/shop.digest)"
    exit 0
  fi
  entry= platform= abi=
  while [ $# -gt 0 ]; do
    case "$1" in
    --entry) entry=$2 ;;
    --platform) platform=$2 ;;
    --abi) abi=$2 ;;
    esac
    shift
  done
  app=${entry%/*}
  [ ! -f "$app/prepare.sh" ] || sh "$app/prepare.sh" >&2 || exit $?
  if [ -f "$app/refuse.json" ]; then cat "$app/refuse.json"; exit 1; fi
  IFS=/ read -r os arch libc <<END
$platform
END
  inputs=$(cat "$app/inputs.json") needs=$(cat "$app/needs.json")
  mkdir -p /telo/cache/manifests
  echo "$TELO_OCI_MIRRORS $TELO_SOURCE_MIRROR" > /telo/cache/manifests/mirrors
  printf '{"format":1,"telo":"0.150.0","kernel":"node","platform":{"os":"%s","arch":"%s","libc":"%s","abi":"%s"},"entry":"%s","application":{"name":"Shop"},"inputs":%s,"needs":%s,"warnings":[]}' \
    "$os" "$arch" "$libc" "$abi" "${entry#/telo/}" "$inputs" "$needs" > /telo/closure.json
  printf '{"contract":1,"telo":"0.150.0","ok":true,"diagnostics":[],"refusals":[]}'
  ;;
esac
"#;

pub struct Blob {
    pub digest: String,
    pub bytes: Vec<u8>,
}

impl Blob {
    fn new(bytes: Vec<u8>) -> Self {
        use aws_lc_rs::digest::{digest, SHA256};
        let hash = telorun_application_archive::to_hex(digest(&SHA256, &bytes).as_ref());
        Self { digest: format!("sha256:{hash}"), bytes }
    }
}

/// An image as a registry holds it: its index, its manifest, its configuration and its layers.
pub struct Image {
    pub index: String,
    pub platform: String,
    pub blobs: BTreeMap<String, Vec<u8>>,
}

fn tar(entries: &[(String, u32, Vec<u8>)]) -> Vec<u8> {
    let mut tar = Vec::new();
    for (name, mode, content) in entries {
        let mut header = [0; 512];
        let mut put = |at: usize, text: &str| header[at..at + text.len()].copy_from_slice(text.as_bytes());
        put(0, name);
        put(100, &format!("{mode:07o}"));
        put(108, "0000000");
        put(116, "0000000");
        put(124, &format!("{:011o}", content.len()));
        put(136, "00000000000");
        put(148, "        ");
        put(156, "0");
        put(257, "ustar\u{0}00");
        let sum: u32 = header.iter().map(|byte| u32::from(*byte)).sum();
        header[148..156].copy_from_slice(format!("{sum:06o}\0 ").as_bytes());
        tar.extend_from_slice(&header);
        tar.extend_from_slice(content);
        tar.resize(tar.len().next_multiple_of(512), 0);
    }
    tar.resize(tar.len() + 1024, 0);
    tar
}

/// This machine's own program and what it links against beyond the C library.
fn program() -> Vec<(String, u32, Vec<u8>)> {
    let program = env!("CARGO_BIN_EXE_telo-agent");
    let stripped = tempfile::NamedTempFile::new().unwrap();
    let mut strip = Command::new("strip");
    strip.args(["--strip-all", "-o"]).arg(stripped.path()).arg(program);
    let smaller = strip.status().is_ok_and(|status| status.success());
    let bytes = if smaller { std::fs::read(stripped.path()).unwrap() } else { std::fs::read(program).unwrap() };
    let linked = Command::new("ldd").arg(program).output().unwrap();
    let linked = String::from_utf8(linked.stdout).unwrap();
    // The C library itself (and its loader) is the image's: a program is run by its own loader, so that the
    // supervisor's keeper, which is `/proc/self/exe`, is the program. What the image lacks goes beside it.
    const GLIBC: [&str; 7] = ["ld-", "libc.so", "libm.so", "libdl.so", "libpthread.so", "librt.so", "libresolv.so"];
    let libraries = linked.split_whitespace().filter(|word| word.starts_with('/')).filter_map(|path| {
        let name = path.rsplit('/').next().unwrap();
        (!GLIBC.iter().any(|prefix| name.starts_with(prefix)))
            .then(|| (format!("opt/relay/{name}"), 0o755, std::fs::read(path).unwrap()))
    });
    let mut files: Vec<_> = libraries.collect();
    files.push(("opt/relay/telo-agent".to_owned(), 0o755, bytes));
    files
}

/// What is run as the relay, and as a session's supervisor: the program of the image, by the C library it was
/// made for. The program runs as its own executable, not through a loader, so that the keeper of the children
/// it contains is `/proc/self/exe`; the image's C library must be at least this machine's.
pub const RELAY_SCRIPT: &str = "#!/bin/sh\nLD_LIBRARY_PATH=/opt/relay exec /opt/relay/telo-agent \"$@\"\n";

/// A directory as a layer, at `/opt/telo`.
fn directory_layer(directory: &Path) -> Vec<u8> {
    let tar = Command::new("tar")
        .args(["--owner=0", "--group=0", "--numeric-owner", "--transform=s,^\\.,opt/telo,S", "-cf", "-", "-C"])
        .arg(directory)
        .arg(".")
        .output()
        .unwrap();
    assert!(tar.status.success(), "{}", String::from_utf8_lossy(&tar.stderr));
    tar.stdout
}

/// The runtime image, made of what the engine holds of a small one.
pub fn image() -> &'static Image {
    static IMAGE: OnceLock<Image> = OnceLock::new();
    IMAGE.get_or_init(|| {
        let base = base_image();
        if docker_lines(&["image", "inspect", "-f", "{{.Id}}", base]).is_empty() {
            docker(&["pull", "-q", base]);
        }
        let directory = tempfile::tempdir().unwrap();
        let saved = directory.path().join("image.tar");
        docker(&["save", "-o", saved.to_str().unwrap(), base]);
        assert!(Command::new("tar").arg("xf").arg(&saved).arg("-C").arg(directory.path()).status().unwrap().success());
        let manifest: Value =
            serde_json::from_slice(&std::fs::read(directory.path().join("manifest.json")).unwrap()).unwrap();
        let mut layers: Vec<Blob> = manifest[0]["Layers"]
            .as_array()
            .unwrap()
            .iter()
            .map(|layer| Blob::new(std::fs::read(directory.path().join(layer.as_str().unwrap())).unwrap()))
            .collect();
        let mut added = program();
        let script = match release() {
            Some(directory) => {
                let layer = directory_layer(&directory);
                layers.push(Blob::new(layer));
                "#!/bin/sh\nexec node /opt/telo/bin/telo.mjs \"$@\"\n"
            }
            None => TELO_SCRIPT,
        };
        added.push(("usr/local/bin/telo".to_owned(), 0o755, script.as_bytes().to_vec()));
        let built = built_by_source();
        added.push(("opt/built/shop.tar.gz".to_owned(), 0o644, built.bytes));
        added.push(("opt/built/shop.digest".to_owned(), 0o644, built.digest.into_bytes()));
        layers.push(Blob::new(tar(&added)));
        let config = json!({
            "architecture": architecture(),
            "os": "linux",
            "config": { "Env": ["PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"], "User": "1000" },
            "rootfs": { "type": "layers", "diff_ids": layers.iter().map(|layer| &layer.digest).collect::<Vec<_>>() },
            "history": [],
        });
        let config = Blob::new(config.to_string().into_bytes());
        let descriptor = |of: &Blob, media_type: &str| json!({ "mediaType": media_type, "digest": of.digest, "size": of.bytes.len() });
        let manifest = json!({
            "schemaVersion": 2,
            "mediaType": "application/vnd.oci.image.manifest.v1+json",
            "config": descriptor(&config, "application/vnd.oci.image.config.v1+json"),
            "layers": layers.iter().map(|layer| descriptor(layer, "application/vnd.oci.image.layer.v1.tar")).collect::<Vec<_>>(),
        });
        let manifest = Blob::new(manifest.to_string().into_bytes());
        let mut entry = descriptor(&manifest, "application/vnd.oci.image.manifest.v1+json");
        entry["platform"] = json!({ "os": "linux", "architecture": architecture() });
        let other = json!({
            "mediaType": "application/vnd.oci.image.manifest.v1+json", "digest": format!("sha256:{}", "0".repeat(64)),
            "size": 2, "platform": { "os": "unknown", "architecture": "unknown" },
        });
        let index = json!({
            "schemaVersion": 2, "mediaType": "application/vnd.oci.image.index.v1+json", "manifests": [other, entry],
        });
        let index = Blob::new(index.to_string().into_bytes());
        let (of_index, of_manifest) = (index.digest.clone(), manifest.digest.clone());
        let all = layers.into_iter().chain([config, manifest, index]);
        let blobs = all.map(|blob| (blob.digest, blob.bytes)).collect();
        Image { index: of_index, platform: of_manifest, blobs }
    })
}

pub fn architecture() -> &'static str {
    match std::env::consts::ARCH {
        "x86_64" => "amd64",
        "aarch64" => "arm64",
        other => other,
    }
}

/// A registry of the test's own, gone with its drop.
pub struct Registry {
    pub port: u16,
    task: JoinHandle<()>,
}

impl Registry {
    pub async fn start() -> Self {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let handler = |request: Request<telorun_http_transport::IncomingBody>, _| async move {
            let path = request.uri().path().to_owned();
            let name = path.rsplit('/').next().unwrap_or_default();
            let found = image().blobs.get(name);
            let mut answer = telorun_http_transport::Response::new(match found {
                Some(bytes) if request.method() != Method::HEAD => Body::from(bytes.clone()),
                _ => Body::empty(),
            });
            match found {
                None if path == "/v2/" => {}
                None => *answer.status_mut() = telorun_http_transport::http::StatusCode::NOT_FOUND,
                Some(bytes) => {
                    let said: Value = serde_json::from_slice(bytes).unwrap_or_default();
                    let media_type = match (path.contains("/manifests/"), said["mediaType"].as_str()) {
                        (true, Some(media_type)) => media_type.to_owned(),
                        _ => "application/octet-stream".to_owned(),
                    };
                    let headers = answer.headers_mut();
                    headers.insert("content-type", media_type.parse().unwrap());
                    headers.insert("docker-content-digest", name.parse().unwrap());
                    if request.method() == Method::HEAD {
                        headers.insert("content-length", bytes.len().into());
                    }
                }
            }
            answer
        };
        let options = telorun_http_transport::ServerOptions::default();
        let task = tokio::spawn(async move {
            telorun_http_transport::serve(Listener::Tcp(listener), options, handler, std::future::pending()).await;
        });
        Self { port, task }
    }
}

impl Drop for Registry {
    fn drop(&mut self) {
        self.task.abort();
    }
}

// ---- the control plane

struct NoReleases;

impl ReleaseIndex for NoReleases {
    fn versions(&self) -> std::pin::Pin<Box<dyn Future<Output = Result<Vec<String>, String>> + Send + '_>> {
        Box::pin(async { Ok(Vec::new()) })
    }
}

/// The release, as Telo signs one by the committed TEST key, whose one image is the registry's.
fn signed_release(registry: u16) -> String {
    use aws_lc_rs::digest::{digest, SHA256};
    use aws_lc_rs::signature::{Ed25519KeyPair, KeyPair};
    use telorun_release_signature::{encode_base64_url, key_id_of, pae, RELEASE_PAYLOAD_TYPE};
    let payload = json!({
        "release": 1, "product": "telo", "version": telo(), "publishedAt": "2026-12-01T10:00:00Z",
        "images": [{
            "role": "runtime", "repository": format!("localhost:{registry}/telorun/node"), "tag": format!("{}-slim", telo()),
            "digest": image().index,
            "platforms": [{
                "os": "linux", "arch": architecture(), "libc": "gnu", "abi": "node-24", "digest": image().platform,
            }],
        }],
        "files": [], "contracts": { "deploy": [1, 2] },
    })
    .to_string();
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

pub struct ControlPlane {
    pub host: Arc<Host>,
    pub address: String,
    pub socket: PathBuf,
    port: u16,
    state: Rc<tempfile::TempDir>,
    serving: Option<JoinHandle<()>>,
    pub registry: Rc<Registry>,
}

/// Short enough for a socket's path, wherever temporary directories are.
pub fn state_dir() -> tempfile::TempDir {
    tempfile::Builder::new().prefix("tda-").tempdir_in("/tmp").unwrap()
}

impl ControlPlane {
    pub async fn start() -> Self {
        let registry = Rc::new(Registry::start().await);
        let this = Self::on(Rc::new(state_dir()), 0, registry).await;
        keep_envelope(&this.host.store, &telo(), &signed_release(this.registry.port)).await.unwrap();
        this
    }

    async fn on(state: Rc<tempfile::TempDir>, port: u16, registry: Rc<Registry>) -> Self {
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", port)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let address = format!("http://localhost:{port}");
        let config = ControlPlaneConfig::from_env(|name| match name {
            "TELO_CONTROL_PLANE_PUBLIC_URL" => Some(address.clone()),
            "TELO_CONTROL_PLANE_STATE_DIR" => Some(state.path().display().to_string()),
            _ => None,
        });
        let config = config.map_err(|error| error.0).unwrap();
        let socket = config.socket();
        let replaced = ControlPlaneReplaced {
            releases: Some(Arc::new(NoReleases)),
            // A release fetches what an application's own files are staged from.
            mirror_egress: Some(match release().is_some() || std::env::var(OPEN_MIRROR).is_ok() {
                true => EgressPolicy::open(),
                false => EgressPolicy::admitting(|address| address.is_loopback()),
            }),
            faults: ControlPlaneFaults::default(),
            ..ControlPlaneReplaced::default()
        };
        let control_plane = open(config, replaced).await.unwrap_or_else(|refusal| panic!("{refusal}"));
        let host = Arc::clone(&control_plane.host);
        let mut listeners = vec![Listener::Tcp(listener)];
        listeners.extend(
            telo_control_plane::start::unix_listener(&socket).await.unwrap_or_else(|refusal| panic!("{refusal}")),
        );
        let serving = tokio::spawn(async move {
            let _ = control_plane.serve(listeners, std::future::pending()).await;
        });
        Self { host, address, socket, port, state, serving: Some(serving), registry }
    }

    /// Gone as one that was killed, and what it takes to bring it back.
    pub async fn killed(mut self) -> Gone {
        if let Some(serving) = self.serving.take() {
            serving.abort();
            let _ = serving.await;
        }
        let gone = Gone { state: Rc::clone(&self.state), port: self.port, registry: Rc::clone(&self.registry) };
        let host = Arc::clone(&self.host);
        drop(self);
        for _ in 0..500 {
            if Arc::strong_count(&host) == 1 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        gone
    }

    pub async fn admin(&self) -> Client {
        let code = create_sign_in_code(&self.host.store, &self.host.tokens).await.unwrap().code;
        let client =
            Client { http: HttpClient::tcp(None, EgressPolicy::open()), address: self.address.clone(), token: None };
        let url = format!("{}/deploy/sign-in", self.address);
        let request = Request::post(url).header("content-type", "application/json");
        let answer = client.send(request.body(json!({ "code": code }).to_string().into()).unwrap()).await;
        Client { token: Some(text(&answer, "token")), ..client }
    }
}

impl Drop for ControlPlane {
    fn drop(&mut self) {
        if let Some(serving) = &self.serving {
            serving.abort();
        }
    }
}

pub struct Gone {
    state: Rc<tempfile::TempDir>,
    port: u16,
    registry: Rc<Registry>,
}

impl Gone {
    pub async fn back(self) -> ControlPlane {
        ControlPlane::on(self.state, self.port, self.registry).await
    }
}

pub fn text(value: &Value, member: &str) -> String {
    value[member].as_str().unwrap_or_else(|| panic!("{member} of {value}")).to_owned()
}

#[derive(Clone)]
pub struct Client {
    http: HttpClient,
    address: String,
    token: Option<String>,
}

impl Client {
    async fn answered(&self, request: Request<Body>) -> (u16, Vec<u8>) {
        let response = self.http.send(request, Deadlines::default()).await.unwrap();
        let (head, body) = response.into_parts();
        (head.status.as_u16(), body.read_to_end(64 * 1024 * 1024).await.unwrap().to_vec())
    }

    pub async fn send(&self, request: Request<Body>) -> Value {
        let named = format!("{} {}", request.method(), request.uri());
        let (status, bytes) = self.answered(request).await;
        assert!((200..300).contains(&status), "{named}: {status} {}", String::from_utf8_lossy(&bytes));
        serde_json::from_slice(&bytes).unwrap_or(Value::Null)
    }

    fn request(&self, method: Method, path: &str) -> telorun_http_transport::http::request::Builder {
        let request = Request::builder().method(method).uri(format!("{}/deploy/v1/{path}", self.address));
        request.header("authorization", format!("Bearer {}", self.token.as_deref().unwrap_or_default()))
    }

    pub async fn get(&self, path: &str) -> Value {
        self.send(self.request(Method::GET, path).body(Body::empty()).unwrap()).await
    }

    /// An answer as it is, for a stream that ends.
    pub async fn read(&self, path: &str) -> String {
        let (_, bytes) = self.answered(self.request(Method::GET, path).body(Body::empty()).unwrap()).await;
        String::from_utf8(bytes).unwrap()
    }

    pub async fn json(&self, method: Method, path: &str, headers: &[(&str, &str)], body: Value) -> Value {
        let mut request = self.request(method, path).header("content-type", "application/json");
        for (name, value) in headers {
            request = request.header(*name, *value);
        }
        self.send(request.body(body.to_string().into()).unwrap()).await
    }

    pub async fn post(&self, path: &str, body: Value) -> Value {
        self.json(Method::POST, path, &[], body).await
    }

    pub async fn delete(&self, path: &str) -> Value {
        self.send(self.request(Method::DELETE, path).body(Body::empty()).unwrap()).await
    }

    pub async fn put_source_archive(&self, project: &str, archive: &Archive) {
        let path = format!("projects/{project}/archives/{}", archive.digest);
        let request = self.request(Method::PUT, &path).header("content-type", telorun_application_archive::SOURCE_ARCHIVE_MEDIA_TYPE);
        self.send(request.body(archive.bytes.clone().into()).unwrap()).await;
    }

    pub async fn put_archive(&self, project: &str, archive: &Archive) {
        let path = format!("projects/{project}/archives/{}", archive.digest);
        let request = self.request(Method::PUT, &path).body(archive.bytes.clone().into()).unwrap();
        self.send(request).await;
    }
}

// ---- applications

pub struct Archive {
    pub digest: String,
    pub bytes: Vec<u8>,
}

/// An application's archive, of the files beside its `telo.yaml`.
pub fn archive(files: &[(&str, &str)]) -> Archive {
    archive_of("Shop", files)
}

pub fn archive_of(name: &str, files: &[(&str, &str)]) -> Archive {
    use telorun_application_archive::*;
    let module =
        ArchiveModule { path: "app/telo.yaml".to_owned(), name: name.to_owned(), kind: ArchiveModuleKind::Application };
    let index = ArchiveIndex {
        built_by: telo(),
        application: ArchiveApplication { name: name.to_owned(), version: None },
        entry: "app/telo.yaml".to_owned(),
        modules: vec![module],
    };
    let named: BTreeMap<String, &str> = files
        .iter()
        .copied()
        .chain([("telo.yaml", "kind: Telo.Application\n")])
        .map(|(name, content)| (format!("app/{name}"), content))
        .collect();
    let inputs = named.iter().map(|(path, content)| {
        ArchiveInput::File(ArchiveFile { path: path.clone(), executable: false, size: content.len() as u64 })
    });
    let options = PackOptions { files: inputs.collect(), index: Some(index), links: false, bounds: None };
    let mut bytes = Vec::new();
    let open = |file: &ArchiveFile| Ok(named[&file.path].as_bytes());
    let packed = pack_archive::<Sha2Sha256, _>(options, open, &mut bytes).unwrap();
    Archive { digest: packed.digest, bytes }
}

/// Answers on the port it is given and for its health, and shows its environment; ends as it is asked to.
pub const SERVER: &str = r#"
set -e
port=${TELO_HOST_HEALTH_LISTEN##*:}
mkdir -p /tmp/www
echo ready > /tmp/www/readyz
echo "VERSION" > /tmp/www/version
env > /tmp/www/env
[ ! -d /state/needs/data ] || { date +%s%N >> /state/needs/data/starts; cp /state/needs/data/starts /tmp/www/starts; }
echo "version: VERSION"
echo "the key is $SHOP_KEY"
httpd -f -p "$port" -h /tmp/www &
httpd -f -p "$PORT" -h /tmp/www &
trap 'exit 0' TERM
wait
"#;

pub const PORT_INPUT: &str = r#"{"variables":[],"secrets":[{"name":"shopKey","env":"SHOP_KEY","required":false,"schema":{"type":"string"}}],"ports":[{"name":"http","env":"PORT","default":8080,"protocol":"http","transport":"tcp","exposure":"network"}]}"#;
pub const NO_NEEDS: &str = r#"{"needs":[],"applications":[]}"#;
pub const ONE_ADDRESS: &str = r#"{"needs":[{"path":"site","type":{"module":"Telo","name":"PublicUrl"},"parameters":{"port":"http","primary":true},"fields":{"url":{"env":"TELO_NEED_SITE__URL"}}}],"applications":[]}"#;
pub const ONE_DIRECTORY: &str = r#"{"needs":[{"path":"data","type":{"module":"Telo","name":"DurableDirectory"},"parameters":{"size":"1Gi","access":"single-writer"},"fields":{"path":{"env":"TELO_NEED_DATA__PATH"}}}],"applications":[]}"#;

/// A server of another application.
pub fn server_of(name: &str) -> Archive {
    let script = SERVER.replace("VERSION", name);
    archive_of(name, &[("run.sh", &script), ("inputs.json", PORT_INPUT), ("needs.json", NO_NEEDS)])
}

/// What the stand-in release's `deploy build` writes, whatever the source: an application that serves.
pub fn built_by_source() -> Archive {
    server("built", NO_NEEDS)
}

/// A source archive of `files` below `src/`, entry first among them, as a packer writes one; the archive crate
/// builds none.
pub fn source_archive(files: &[(&str, &str)]) -> Archive {
    use aws_lc_rs::digest::{digest, SHA256};
    use telorun_application_archive::{to_hex, Gzip};
    let hex = |bytes: &[u8]| to_hex(digest(&SHA256, bytes).as_ref());
    let index = format!("{{\n  \"format\": 1,\n  \"entry\": \"{}\"\n}}\n", files[0].0);
    let mut entries: Vec<(String, Vec<u8>)> =
        files.iter().map(|(path, content)| ((*path).to_owned(), content.as_bytes().to_vec())).collect();
    entries.sort();
    entries.insert(0, ("telo-source.json".to_owned(), index.into_bytes()));
    let mut listed: Vec<String> =
        entries.iter().map(|(path, content)| format!("644 {} {} {path}\n", content.len(), hex(content))).collect();
    listed.sort_by(|left, right| left.split(' ').nth(3).cmp(&right.split(' ').nth(3)));
    let listing = format!("telo-archive-1\n{}", listed.concat());
    let mut tar = Vec::new();
    for (path, content) in &entries {
        let mut block = [0u8; 512];
        let octal = |block: &mut [u8; 512], at: usize, width: usize, value: u64| {
            let digits = format!("{value:0>width$o}", width = width - 1);
            block[at..at + width - 1].copy_from_slice(digits.as_bytes());
        };
        block[..path.len()].copy_from_slice(path.as_bytes());
        block[257..265].copy_from_slice(b"ustar\x0000");
        block[156] = b'0';
        octal(&mut block, 100, 8, 0o644);
        octal(&mut block, 108, 8, 0);
        octal(&mut block, 116, 8, 0);
        octal(&mut block, 124, 12, content.len() as u64);
        octal(&mut block, 136, 12, 0);
        octal(&mut block, 329, 8, 0);
        octal(&mut block, 337, 8, 0);
        let sum: u64 = block[..148].iter().chain(&block[156..]).map(|byte| u64::from(*byte)).sum::<u64>() + 8 * 32;
        octal(&mut block, 148, 7, sum);
        block[155] = b' ';
        tar.extend_from_slice(&block);
        tar.extend_from_slice(content);
        tar.resize(tar.len().div_ceil(512) * 512, 0);
    }
    tar.resize(tar.len() + 1024, 0);
    let (mut gzip, mut bytes) = (Gzip::new(), Vec::new());
    gzip.write(&tar, &mut bytes);
    gzip.finish(&mut bytes);
    Archive { digest: format!("sha256:{}", hex(listing.as_bytes())), bytes }
}

/// A server of some version.
pub fn server(version: &str, needs: &str) -> Archive {
    let script = SERVER.replace("VERSION", version);
    archive(&[("run.sh", &script), ("inputs.json", PORT_INPUT), ("needs.json", needs)])
}

// ---- agents

/// Notes the tables it is given.
#[derive(Default)]
pub struct NotingEdge(pub RefCell<RouteTable>);

impl Edge for NotingEdge {
    fn apply<'a>(&'a self, table: &'a RouteTable) -> Work<'a, Result<(), EdgeError>> {
        *self.0.borrow_mut() = table.clone();
        Box::pin(std::future::ready(Ok(())))
    }

    fn retry_window(&self) -> std::time::Duration {
        std::time::Duration::from_millis(1100)
    }

    fn status(&self, _: &str, _: &str, _: &RouteAddress) -> Option<RouteStatus> {
        None
    }

    fn facts(&self) -> EdgeFacts {
        EdgeFacts { routing_addresses: Some(vec!["203.0.113.7".into()]), ..EdgeFacts::default() }
    }

    fn teardown(&self) -> Work<'_, Result<(), EdgeError>> {
        Box::pin(std::future::ready(Ok(())))
    }
}

/// A machine an agent runs on, again and again.
pub struct Machine {
    pub state: tempfile::TempDir,
    pub edge: Rc<NotingEdge>,
    /// A real one in its place.
    pub edge_options: Option<EdgeOptions>,
    /// Its packet filter's, in the machine's own network; there is none where it is not named.
    pub table: Option<String>,
    pub token: RefCell<Option<String>>,
    pub pool: String,
    running: RefCell<Option<JoinHandle<()>>>,
    pub memory_mib: Option<u64>,
    pub config: RefCell<String>,
}

impl Machine {
    /// `pool` is a /24 of its own for each test, of a range the agent does not use; a /16 for 0.
    pub fn new(token: String, pool: u8) -> Self {
        Self {
            state: state_dir(),
            edge: Rc::default(),
            edge_options: None,
            table: None,
            token: RefCell::new(Some(token)),
            pool: if pool == 0 { "10.232.0.0/16".to_owned() } else { format!("10.231.{pool}.0/24") },
            running: RefCell::default(),
            memory_mib: None,
            config: RefCell::default(),
        }
    }

    pub fn id(&self) -> String {
        let identity = std::fs::read(self.state.path().join("identity.json")).unwrap();
        text(&serde_json::from_slice(&identity).unwrap(), "machine")
    }

    pub fn replaced(&self, faults: Faults) -> Replaced {
        Replaced {
            engine: None,
            open_network: self.table.is_none(),
            table: self.table.clone(),
            shared_engine: true,
            edge: match self.edge_options {
                Some(_) => None,
                None => Some(Rc::clone(&self.edge) as Rc<dyn Edge>),
            },
            edge_options: self.edge_options.clone().unwrap_or_default(),
            faults,
            memory_mib: self.memory_mib,
            healthy_for: Some(Duration::from_millis(300)),
            relay: Some(self.relay()),
            supervisor: None,
            session_image: None,
            update_within: None,
            state: None,
            etc: None,
            place: None,
            own_user: rustix_user() != 0,
            router: None,
            graphical: None,
        }
    }

    fn relay(&self) -> PathBuf {
        use std::os::unix::fs::PermissionsExt;
        let script = self.state.path().join("relay.sh");
        std::fs::write(&script, RELAY_SCRIPT).unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        script
    }

    pub fn configuration(&self) -> Rc<Config> {
        let text = format!("network: {{ pool: {} }}\n{}", self.pool, self.config.borrow());
        Rc::new(Config::load(Some(&text)).unwrap())
    }

    pub fn options(&self, faults: Faults) -> Options {
        Options {
            state: self.state.path().to_owned(),
            tokens: TokenSource::of(self.token.borrow().clone(), None),
            driver: Some("docker".to_owned()),
            config: self.configuration(),
            certificates: None,
            replaced: self.replaced(faults),
            host: None,
        }
    }

    pub async fn start(&self, faults: Faults) {
        let options = self.options(faults);
        // Its own set of tasks, so that all of them go with it.
        let task = tokio::task::spawn_local(async move {
            let tasks = LocalSet::new();
            let work = async {
                let opened = Agent::open(options, None).await.unwrap_or_else(|refusal| panic!("{refusal}"));
                let Opening::Agent(agent) = opened else { panic!("the ledger holds a teardown") };
                agent.run(std::future::pending()).await.unwrap_or_else(|refusal| panic!("{refusal}"));
            };
            tasks.run_until(work).await;
        });
        *self.running.borrow_mut() = Some(task);
    }

    /// Ends the agent where it is, as a kill would.
    pub async fn kill(&self) {
        let running = self.running.borrow_mut().take();
        if let Some(running) = running {
            running.abort();
            let _ = running.await;
        }
    }

    /// Whether it died by itself.
    pub fn died(&self) -> bool {
        self.running.borrow().as_ref().is_some_and(JoinHandle::is_finished)
    }

    fn label(&self) -> String {
        format!("label=deploy.telo.run/machine={}", self.id())
    }

    /// The instances there are, running or not.
    pub fn instances(&self) -> Vec<String> {
        let role = "label=deploy.telo.run/role=instance";
        docker_lines(&["ps", "-aq", "--filter", &self.label(), "--filter", role])
    }

    /// The instances that run: only those can be killed.
    pub fn running_instances(&self) -> Vec<String> {
        let role = "label=deploy.telo.run/role=instance";
        docker_lines(&["ps", "-q", "--filter", &self.label(), "--filter", role])
    }

    pub fn everything(&self) -> Vec<String> {
        let mut all = docker_lines(&["ps", "-aq", "--filter", &self.label()]);
        all.extend(docker_lines(&["network", "ls", "-q", "--filter", &self.label()]));
        all.extend(docker_lines(&["images", "-q", &format!("telo-agent/{}", self.id())]));
        all
    }

    /// Of one container, as the engine has it.
    pub fn inspect(&self, container: &str) -> Value {
        let found: Value = serde_json::from_str(&docker(&["inspect", container])).unwrap();
        found[0].clone()
    }

    pub fn address(&self, container: &str) -> String {
        let networks = &self.inspect(container)["NetworkSettings"]["Networks"];
        let network = networks.as_object().unwrap().values().next().unwrap();
        text(network, "IPAddress")
    }
}

impl Drop for Machine {
    fn drop(&mut self) {
        if let Some(running) = self.running.borrow_mut().take() {
            running.abort();
        }
        if !self.state.path().join("identity.json").exists() {
            return;
        }
        let label = self.label();
        for container in docker_lines(&["ps", "-aq", "--filter", &label]) {
            docker_lines(&["rm", "-f", "-v", &container]);
        }
        for network in docker_lines(&["network", "ls", "-q", "--filter", &label]) {
            docker_lines(&["network", "rm", &network]);
        }
        let images = format!("telo-agent/{}", self.id());
        for image in docker_lines(&["images", "--format", "{{.Repository}}:{{.Tag}}", &images]) {
            docker_lines(&["rmi", &image]);
        }
    }
}

/// An agent at a control plane, and an app to deploy there.
pub struct Deploying {
    pub admin: Client,
    pub machine: Machine,
    pub project: String,
    pub environment: String,
    pub target: String,
}

impl Deploying {
    pub async fn start(control_plane: &ControlPlane, pool: u8) -> Self {
        let this = Self::ready(control_plane, pool).await;
        this.machine.start(Faults::default()).await;
        this.app().await
    }

    /// With the agent not started yet.
    pub async fn ready(control_plane: &ControlPlane, pool: u8) -> Self {
        let admin = control_plane.admin().await;
        let target = admin.post("targets", json!({ "name": "machine", "grants": ["prepare"] })).await;
        let target = text(&target, "id");
        let enrollment = admin.post(&format!("targets/{target}/enrollments"), json!({})).await;
        let machine = Machine::new(text(&enrollment, "token"), pool);
        Self { admin, machine, project: String::new(), environment: String::new(), target }
    }

    /// As [`Deploying::ready`], the target the control plane's own machine's (`prepare` granted, as made): its
    /// agent is told the hosts the control plane is answered at.
    pub async fn ready_local(control_plane: &ControlPlane, pool: u8) -> Self {
        let admin = control_plane.admin().await;
        let made = telo_control_plane::local_target::create_local(&control_plane.host.store, "machine", None).await;
        let telo_control_plane::local_target::CreatedLocal::Created { id: target } = made.unwrap() else {
            panic!("a target was local already")
        };
        let enrollment = admin.post(&format!("targets/{target}/enrollments"), json!({})).await;
        let machine = Machine::new(text(&enrollment, "token"), pool);
        Self { admin, machine, project: String::new(), environment: String::new(), target }
    }

    pub async fn app(mut self) -> Self {
        eventually("an enrolled agent", || async {
            assert!(!self.machine.died(), "the agent died");
            self.admin.get(&format!("targets/{}", self.target)).await["driver"] == "docker"
        })
        .await;
        self.project = text(&self.admin.post("projects", json!({ "name": "Acme" })).await, "id");
        self.environment = self.another_app("Shop").await;
        self
    }

    /// The environment of another app.
    pub async fn another_app(&self, name: &str) -> String {
        let slug = name.to_lowercase();
        let source = json!({ "type": "workspace", "path": format!("apps/{slug}"), "name": name });
        self.admin.post(&format!("projects/{}/apps", self.project), json!({ "name": name, "source": source })).await;
        let found = self.admin.get(&format!("lookup?project=acme&app={slug}")).await;
        let environment = text(&found["environment"], "id");
        let path = format!("environments/{environment}");
        let version = self.admin.get(&path).await["version"].to_string();
        let timeouts = json!({ "timeouts": { "drainSeconds": 1, "stopSeconds": 5 } });
        self.admin.json(Method::PATCH, &path, &[("if-match", &format!("\"{version}\""))], timeouts).await;
        environment
    }

    pub async fn operate(&self, environment: &str, what: &str, body: Value) -> Value {
        let key = telo_agent::random::random_hex::<8>().unwrap();
        let path = format!("environments/{environment}/{what}");
        self.admin.json(Method::POST, &path, &[("idempotency-key", &key)], body).await
    }

    pub async fn deploy_to(&self, environment: &str, archive: &Archive) -> Value {
        self.admin.put_archive(&self.project, archive).await;
        let body = json!({ "version": { "type": "archive", "digest": archive.digest }, "runtime": { "telo": telo() } });
        self.operate(environment, "deployments", body).await
    }

    /// A source, uploaded as it is and built by the machine.
    pub async fn deploy_source(&self, source: &Archive) -> Value {
        self.admin.put_source_archive(&self.project, source).await;
        let body = json!({ "version": { "type": "source", "digest": source.digest }, "runtime": { "telo": telo() } });
        self.operate(&self.environment, "deployments", body).await
    }

    pub async fn deploy(&self, archive: &Archive) -> Value {
        self.deploy_to(&self.environment, archive).await
    }

    /// Waits until that many instances are there, what drains included.
    pub async fn until_instances(&self, count: usize) -> Vec<String> {
        eventually(&format!("{count} instances"), || async { self.machine.instances().len() == count }).await;
        self.machine.instances()
    }

    /// A deployment once it is over.
    pub async fn settled(&self, deployment: &Value) -> Value {
        let path = format!("deployments/{}", text(deployment, "id"));
        let until = Instant::now() + Duration::from_secs(90);
        loop {
            let now = self.admin.get(&path).await;
            if now["finishedAt"].is_string() {
                return now;
            }
            assert!(Instant::now() < until, "{now} does not end");
            assert!(!self.machine.died(), "the agent died");
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }

    pub async fn healthy(&self, archive: &Archive) -> Value {
        let made = self.deploy(archive).await;
        let settled = self.settled(&made).await;
        assert_eq!(settled["status"], "healthy", "{settled:#}");
        settled
    }
}

pub async fn eventually<F: Future<Output = bool>>(what: &str, mut is_so: impl FnMut() -> F) {
    let until = Instant::now() + Duration::from_secs(30);
    while !is_so().await {
        assert!(Instant::now() < until, "{what} never");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

/// What a server on this machine answers.
pub async fn fetch(url: &str) -> Option<String> {
    let http = HttpClient::tcp(None, EgressPolicy::open());
    let deadlines = Deadlines {
        connect: Duration::from_secs(2),
        idle: Duration::from_secs(2),
        overall: Some(Duration::from_secs(4)),
    };
    let answer = http.send(Request::get(url).body(Body::empty()).unwrap(), deadlines).await.ok()?;
    let bytes = answer.into_body().read_to_end(1024 * 1024).await.ok()?;
    String::from_utf8(bytes.to_vec()).ok()
}

pub fn closures(machine: &Machine) -> Vec<PathBuf> {
    let directory = machine.state.path().join("closures");
    let entries = std::fs::read_dir(Path::new(&directory)).map(|entries| entries.map(|entry| entry.unwrap().path()));
    entries.map(Iterator::collect).unwrap_or_default()
}
