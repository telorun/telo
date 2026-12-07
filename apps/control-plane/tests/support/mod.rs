//! A control plane in this process or as the built program, and requests to it.
#![allow(dead_code)]

pub mod dns;
pub mod holder;
pub mod runner_schema;

use std::path::{Path, PathBuf};
#[cfg(unix)]
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Arc, Weak};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use telo_agent_protocol::fake_agent::{FakeAgent, FakeAgentOptions, Script};
use telo_agent_protocol::fake_copies::FakeTree;
use telo_agent_protocol::{
    ApplicationContract, ContractApplication, DesiredEnvironment, PresentEnvironment,
};
#[cfg(unix)]
use telo_control_plane::blobs::{BlobLocation, Blobs};
use telo_control_plane::config::Config;
use telo_control_plane::dns::Resolver;
use telo_control_plane::host::{Faults, Host};
use telo_control_plane::identity::sign_in_codes::create_sign_in_code;
use telo_control_plane::model::telo_releases::ReleaseIndex;
use telo_control_plane::start::{open, Replaced};
#[cfg(unix)]
use telo_control_plane::store::open::{open_running_store, StoreSettings};
use telo_control_plane::store::{Clock, Store};
use telo_control_plane::{in_read, in_write, values};
use telorun_http_transport::http::Method;
use telorun_http_transport::{Body, Deadlines, EgressPolicy, HttpClient, Listener, Request};

pub const POSTGRES: &str = "CONTROL_PLANE_TEST_POSTGRES_URL";
pub const REQUIRED: &str = "TELO_REQUIRE_CONFORMANCE";

/// Whether what a test needs and the machine lacks fails it, and how it is told otherwise.
pub fn skip(why: &str) -> bool {
    assert!(
        std::env::var(REQUIRED).is_err(),
        "{why}, and {REQUIRED} is set"
    );
    eprintln!("skipped: {why}");
    true
}

/// A database of its own on the PostgreSQL that is named.
pub async fn postgres() -> Option<String> {
    let Ok(server) = std::env::var(POSTGRES) else {
        skip(&format!("{POSTGRES} names no PostgreSQL"));
        return None;
    };
    let name = format!("cp_{}", telo_control_plane::random::random_hex().unwrap());
    let (client, connection) = tokio_postgres::connect(&server, tokio_postgres::NoTls)
        .await
        .unwrap();
    tokio::spawn(connection);
    // A linguistic collation, as an operator's may have: pages must not depend on it.
    client
        .batch_execute(&format!(
            "CREATE DATABASE {name} TEMPLATE template0 LC_COLLATE 'en_US.utf8' LC_CTYPE 'en_US.utf8'"
        ))
        .await
        .unwrap();
    let mut url = url::Url::parse(&server).unwrap();
    url.set_path(&name);
    Some(url.into())
}

pub fn free_port() -> u16 {
    std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port()
}

/// Short enough for a socket's path, wherever temporary directories are; where there is no socket, the system's.
pub fn state_dir() -> tempfile::TempDir {
    #[cfg(unix)]
    let parent = PathBuf::from("/tmp");
    #[cfg(not(unix))]
    let parent = std::env::temp_dir();
    tempfile::Builder::new().prefix("tcp-").tempdir_in(parent).unwrap()
}

/// No release is published.
pub struct NoReleases;

impl ReleaseIndex for NoReleases {
    fn versions(
        &self,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<Vec<String>, String>> + Send + '_>>
    {
        Box::pin(async { Ok(Vec::new()) })
    }
}

/// A control plane in this process.
pub struct Running {
    pub host: Arc<Host>,
    pub releases: Arc<dyn ReleaseIndex>,
    pub address: String,
    pub state: PathBuf,
    /// What the store's clock is ahead by, in milliseconds.
    pub ahead: Arc<AtomicI64>,
    serving: Option<tokio::task::JoinHandle<()>>,
    _state: Option<tempfile::TempDir>,
}

#[derive(Default)]
pub struct Options {
    pub variables: Vec<(&'static str, String)>,
    pub state: Option<PathBuf>,
    pub database: Option<String>,
    pub issuer_egress: Option<EgressPolicy>,
    /// Registries of the test's own standing in for others: each one's name and the origin asked.
    pub registry_stand_ins: Vec<(String, String)>,
    pub resolver: Option<Resolver>,
    pub faults: Faults,
    /// Where it listens, for one that stands in for another.
    pub port: Option<u16>,
    /// What its clock begins ahead by, in milliseconds.
    pub ahead: i64,
    /// What it says its address is, where that is not where it listens.
    pub public_url: Option<&'static str>,
    /// Opened and never served: it answers no request and does no work of its own, so a test drives that work.
    pub unserved: bool,
}

/// The tests' encryption key, for a PostgreSQL.
pub const ENCRYPTION_KEY: &str = "q83vEjRWeJCrze8SNFZ4kKvN7xI0VniQq83vEjRWeJA";

impl Options {
    /// On a PostgreSQL, where one is named.
    pub fn on(database: Option<String>) -> Self {
        let mut options = Self {
            database: database.clone(),
            ..Self::default()
        };
        if database.is_some() {
            options.variables.push((
                "TELO_CONTROL_PLANE_ENCRYPTION_KEY",
                ENCRYPTION_KEY.to_owned(),
            ));
        }
        options
    }

    pub fn config(&self, address: &str, state: &Path) -> Config {
        let address = self.public_url.unwrap_or(address);
        let database = self.database.clone();
        Config::from_env(|name| match name {
            "TELO_CONTROL_PLANE_PUBLIC_URL" => Some(address.to_owned()),
            "TELO_CONTROL_PLANE_STATE_DIR" => Some(state.display().to_string()),
            "TELO_CONTROL_PLANE_DATABASE_URL" => database.clone(),
            _ => self
                .variables
                .iter()
                .find(|(known, _)| *known == name)
                .map(|(_, value)| value.clone()),
        })
        .map_err(|error| error.0)
        .unwrap()
    }
}

impl Running {
    pub async fn start(options: Options) -> Result<Self, telo_control_plane::error::StartRefusal> {
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", options.port.unwrap_or(0)))
            .await
            .unwrap();
        let address = format!("http://localhost:{}", listener.local_addr().unwrap().port());
        let directory = options.state.is_none().then(state_dir);
        let state = options
            .state
            .clone()
            .unwrap_or_else(|| directory.as_ref().unwrap().path().to_owned());
        let ahead = Arc::new(AtomicI64::new(options.ahead));
        let of_clock = Arc::clone(&ahead);
        let clock: Clock =
            Arc::new(move || telo_control_plane::instants::now() + of_clock.load(Ordering::SeqCst));
        let config = options.config(&address, &state);
        #[cfg(unix)]
        let socket = config.socket();
        let replaced = Replaced {
            clock: Some(clock),
            releases: Some(Arc::new(NoReleases)),
            issuer_egress: options.issuer_egress,
            // Registries and sources of the test's own, and nothing beyond this machine.
            mirror_egress: Some(EgressPolicy::admitting(|address| address.is_loopback())),
            registry_stand_ins: options.registry_stand_ins,
            resolver: options.resolver,
            faults: options.faults,
        };
        let control_plane = open(config, replaced).await?;
        let (host, releases) = (
            Arc::clone(&control_plane.host),
            Arc::clone(&control_plane.releases),
        );
        let serving = match options.unserved {
            true => None,
            false => {
                #[cfg_attr(not(unix), allow(unused_mut))]
                let mut listeners = vec![Listener::Tcp(listener)];
                #[cfg(unix)]
                listeners.extend(telo_control_plane::start::unix_listener(&socket).await?);
                Some(tokio::spawn(async move {
                    let _ = control_plane.serve(listeners, std::future::pending()).await;
                }))
            }
        };
        Ok(Self {
            host,
            releases,
            address,
            state,
            ahead,
            serving,
            _state: directory,
        })
    }

    pub async fn sqlite() -> Self {
        Self::start(Options::default())
            .await
            .unwrap_or_else(|refusal| panic!("{refusal}"))
    }

    /// Signed in, as an admin limited to nothing.
    pub async fn admin(&self) -> Client {
        let code = create_sign_in_code(&self.host.store, &self.host.tokens)
            .await
            .unwrap()
            .code;
        let client = Client::of(&self.address);
        let answer = client.exchange("sign-in", json!({ "code": code })).await;
        assert_eq!(answer.status, 200, "{}", answer.body);
        client.with_token(answer.body["token"].as_str().unwrap())
    }

    /// As one that was killed: everything it was doing is dropped where it is.
    pub async fn killed(mut self) -> Option<tempfile::TempDir> {
        if let Some(serving) = self.serving.take() {
            serving.abort();
            let _ = serving.await;
        }
        let state = self._state.take();
        let host = Arc::clone(&self.host);
        drop(self);
        // What it was doing lets go of the store as it is dropped.
        for _ in 0..500 {
            if Arc::strong_count(&host) == 1 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        // Closed before anything moves its files: SQLite's last connection removes `-wal` by its name as it closes,
        // which after a restore is the restored store's.
        if let Ok(host) = Arc::try_unwrap(host) {
            host.store.close().await;
        }
        state
    }

    pub fn forward(&self, milliseconds: i64) {
        self.ahead.fetch_add(milliseconds, Ordering::SeqCst);
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        if let Some(serving) = &self.serving {
            serving.abort();
        }
    }
}

pub struct Answered {
    pub status: u16,
    pub headers: telorun_http_transport::http::HeaderMap,
    pub body: Value,
    pub bytes: Vec<u8>,
}

impl Answered {
    /// The answer of a success.
    pub fn ok(self) -> Value {
        assert!(
            (200..300).contains(&self.status),
            "{} {}",
            self.status,
            self.body
        );
        self.body
    }

    /// The code of a refusal.
    pub fn refused(&self) -> (u16, &str) {
        (self.status, self.body["code"].as_str().unwrap_or("none"))
    }
}

#[derive(Clone)]
pub struct Client {
    http: HttpClient,
    address: String,
    token: Option<String>,
}

impl Client {
    pub fn of(address: &str) -> Self {
        Self {
            http: HttpClient::tcp(None, EgressPolicy::open()),
            address: address.to_owned(),
            token: None,
        }
    }

    #[cfg(unix)]
    pub fn over_socket(socket: &Path, address: &str) -> Self {
        Self {
            http: HttpClient::unix(socket),
            address: address.to_owned(),
            token: None,
        }
    }

    pub fn with_token(&self, token: &str) -> Self {
        Self {
            token: Some(token.to_owned()),
            ..self.clone()
        }
    }

    pub async fn exchange(&self, way: &str, body: Value) -> Answered {
        let url = format!("{}/deploy/{way}", self.address);
        let request = Request::post(url)
            .header("content-type", "application/json")
            .body(body.to_string().into());
        self.send(request.unwrap()).await
    }

    pub async fn send(&self, request: Request<Body>) -> Answered {
        let response = self.http.send(request, Deadlines::default()).await.unwrap();
        let (head, body) = response.into_parts();
        let bytes = body.read_to_end(256 * 1024 * 1024).await.unwrap().to_vec();
        let body = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        Answered {
            status: head.status.as_u16(),
            headers: head.headers,
            body,
            bytes,
        }
    }

    pub fn request(
        &self,
        method: Method,
        path: &str,
    ) -> telorun_http_transport::http::request::Builder {
        let mut request = Request::builder()
            .method(method)
            .uri(format!("{}/deploy/v1/{path}", self.address));
        if let Some(token) = &self.token {
            request = request.header("authorization", format!("Bearer {token}"));
        }
        request
    }

    pub async fn get(&self, path: &str) -> Answered {
        self.send(self.request(Method::GET, path).body(Body::empty()).unwrap())
            .await
    }

    pub async fn delete(&self, path: &str) -> Answered {
        self.send(
            self.request(Method::DELETE, path)
                .body(Body::empty())
                .unwrap(),
        )
        .await
    }

    pub async fn json(
        &self,
        method: Method,
        path: &str,
        headers: &[(&str, &str)],
        body: Value,
    ) -> Answered {
        let mut request = self
            .request(method, path)
            .header("content-type", "application/json");
        for (name, value) in headers {
            request = request.header(*name, *value);
        }
        self.send(request.body(body.to_string().into()).unwrap())
            .await
    }

    pub async fn post(&self, path: &str, body: Value) -> Answered {
        self.json(Method::POST, path, &[], body).await
    }

    pub async fn put_archive(
        &self,
        project: &str,
        digest: &str,
        bytes: impl Into<Body>,
    ) -> Answered {
        let path = format!("projects/{project}/archives/{digest}");
        self.send(self.request(Method::PUT, &path).body(bytes.into()).unwrap())
            .await
    }

    /// Uploads a source archive, which its media type tells from an application archive.
    pub async fn put_source_archive(&self, project: &str, digest: &str, bytes: impl Into<Body>) -> Answered {
        let path = format!("projects/{project}/archives/{digest}");
        let media_type = telorun_deploy_protocol::SOURCE_MEDIA_TYPE;
        self.send(self.request(Method::PUT, &path).header("content-type", media_type).body(bytes.into()).unwrap())
            .await
    }
}

/// The facts an agent enrolls with, as the agent protocol's own vectors have them.
pub fn facts() -> Value {
    fn find(value: &Value) -> Option<&Value> {
        match value {
            Value::Object(members) => members
                .get("facts")
                .filter(|facts| facts.get("driver").is_some_and(Value::is_object))
                .or_else(|| members.values().find_map(find)),
            Value::Array(items) => items.iter().find_map(find),
            _ => None,
        }
    }
    let documents: Value = serde_json::from_str(include_str!(
        "../../../../packages/agent-protocol/conformance/documents.json"
    ))
    .unwrap();
    find(&documents).expect("the vectors hold facts").clone()
}

/// Makes a target look as if its machine had enrolled.
pub async fn enrolled(store: &Store, admin: &Client, name: &str) -> String {
    let target = admin.post("targets", json!({ "name": name })).await.ok()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let facts = facts().to_string();
    let changed: Result<u64, telo_control_plane::error::Failure> = in_write!(store, tx => {
        tx.run(
            "UPDATE targets SET facts_json = ?, driver = 'docker', status = 'ready' WHERE id = ?",
            values![&facts, &target],
        )
        .await
    });
    assert_eq!(changed.unwrap(), 1);
    target
}

/// A project with a stage, and an app in it.
pub struct Workspace {
    pub project: String,
    pub stage: String,
    pub app: String,
    pub environment: String,
}

pub fn text(value: &Value, member: &str) -> String {
    value[member]
        .as_str()
        .unwrap_or_else(|| panic!("{member} of {value}"))
        .to_owned()
}

pub async fn workspace(running: &Running, admin: &Client) -> Workspace {
    enrolled(&running.host.store, admin, "machine").await;
    workspace_on(admin).await
}

/// On the target there is.
pub async fn workspace_on(admin: &Client) -> Workspace {
    let project = text(
        &admin.post("projects", json!({ "name": "Acme" })).await.ok(),
        "id",
    );
    let source = json!({ "type": "workspace", "path": "apps/shop", "name": "Shop" });
    let app = admin
        .post(
            &format!("projects/{project}/apps"),
            json!({ "name": "Shop", "source": source }),
        )
        .await
        .ok();
    let found = admin.get("lookup?project=acme&app=shop").await.ok();
    Workspace {
        project,
        stage: text(&found["stage"], "id"),
        app: text(&app, "id"),
        environment: text(&found["environment"], "id"),
    }
}

/// An archive of one `telo.yaml`, its digest and its application's name.
pub struct Archive {
    pub digest: String,
    pub bytes: Vec<u8>,
}

pub fn archive(name: &str, content: &[u8]) -> Archive {
    use telorun_application_archive::*;
    let module = ArchiveModule {
        path: "app/telo.yaml".to_owned(),
        name: name.to_owned(),
        kind: ArchiveModuleKind::Application,
    };
    let index = ArchiveIndex {
        built_by: "0.150.0".to_owned(),
        application: ArchiveApplication {
            name: name.to_owned(),
            version: None,
        },
        entry: "app/telo.yaml".to_owned(),
        modules: vec![module],
    };
    let file = ArchiveFile {
        path: "app/telo.yaml".to_owned(),
        executable: false,
        size: content.len() as u64,
    };
    let options = PackOptions {
        files: vec![ArchiveInput::File(file)],
        index: Some(index),
        links: false,
        bounds: None,
    };
    let mut bytes = Vec::new();
    let packed = pack_archive::<Sha2Sha256, _>(options, |_| Ok(content), &mut bytes).unwrap();
    Archive {
        digest: packed.digest,
        bytes,
    }
}

/// The built program, stopped when it is dropped.
#[cfg(unix)]
pub struct Program {
    child: Child,
    pub port: u16,
    pub state: tempfile::TempDir,
    variables: Vec<(&'static str, String)>,
}

#[cfg(unix)]
impl Program {
    pub fn start(address: &str, port: u16, variables: Vec<(&'static str, String)>) -> Self {
        let state = state_dir();
        let mut variables = variables;
        variables.push(("TELO_CONTROL_PLANE_PUBLIC_URL", address.to_owned()));
        variables.push((
            "TELO_CONTROL_PLANE_STATE_DIR",
            state.path().display().to_string(),
        ));
        let child = Command::new(env!("CARGO_BIN_EXE_telo-control-plane"))
            .args(["serve", "--port", &port.to_string()])
            .envs(variables.iter().map(|(name, value)| (*name, value)))
            .stdout(Stdio::null())
            .spawn()
            .unwrap();
        Self {
            child,
            port,
            state,
            variables,
        }
    }

    pub async fn ready(&mut self) {
        let until = Instant::now() + Duration::from_secs(30);
        let http = HttpClient::tcp(None, EgressPolicy::open());
        let url = format!("http://127.0.0.1:{}/healthz", self.port);
        loop {
            if let Some(ended) = self.child.try_wait().unwrap() {
                panic!("the program ended: {ended}");
            }
            let request = Request::get(&url).body(Body::empty()).unwrap();
            if http
                .send(request, Deadlines::default())
                .await
                .is_ok_and(|answer| answer.status() == 200)
            {
                return;
            }
            assert!(Instant::now() < until, "the program is not ready");
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }

    pub fn id(&self) -> u32 {
        self.child.id()
    }

    /// Runs a command beside it, and answers what it printed.
    pub fn command(&self, command: &[&str]) -> String {
        let (success, output, errors) = self.run(command);
        assert!(success, "{errors}");
        output
    }

    /// Whether a command succeeded, and what it printed on either output.
    pub fn run(&self, command: &[&str]) -> (bool, String, String) {
        let output = Command::new(env!("CARGO_BIN_EXE_telo-control-plane"))
            .args(command)
            .envs(self.variables.iter().map(|(name, value)| (*name, value)))
            .output()
            .unwrap();
        let text = |bytes: Vec<u8>| String::from_utf8(bytes).unwrap();
        (
            output.status.success(),
            text(output.stdout),
            text(output.stderr),
        )
    }

    /// As `run`, with `input` on its standard input.
    pub fn run_with_input(&self, command: &[&str], input: &[u8]) -> (bool, String, String) {
        use std::io::Write;
        let mut child = Command::new(env!("CARGO_BIN_EXE_telo-control-plane"))
            .args(command)
            .envs(self.variables.iter().map(|(name, value)| (*name, value)))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        child.stdin.take().unwrap().write_all(input).unwrap();
        let output = child.wait_with_output().unwrap();
        let text = |bytes: Vec<u8>| String::from_utf8(bytes).unwrap();
        (output.status.success(), text(output.stdout), text(output.stderr))
    }

    /// The store it works on, beside it.
    pub async fn store(&self) -> Store {
        let given = |name: &str| {
            self.variables
                .iter()
                .find(|(known, _)| *known == name)
                .map(|(_, value)| value.clone())
        };
        let settings = StoreSettings {
            state_dir: self.state.path().to_owned(),
            database_url: given("TELO_CONTROL_PLANE_DATABASE_URL"),
            backups: Arc::new(Blobs::open(
                BlobLocation::Directory(self.state.path().join("backups")),
                HttpClient::tcp(None, EgressPolicy::open()),
                self.state.path(),
            )),
            tls: telo_control_plane::outbound::database_tls(None)
                .unwrap_or_else(|refusal| panic!("{refusal}")),
            clock: None,
        };
        open_running_store(&settings)
            .await
            .unwrap_or_else(|refusal| panic!("{refusal}"))
    }

    /// Asks it to stop, and answers how it ended.
    pub fn stop(&mut self) -> std::process::ExitStatus {
        let pid = rustix::process::Pid::from_child(&self.child);
        rustix::process::kill_process(pid, rustix::process::Signal::TERM).unwrap();
        self.child.wait().unwrap()
    }
}

#[cfg(unix)]
impl Drop for Program {
    fn drop(&mut self) {
        if let Ok(None) = self.child.try_wait() {
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }
}

/// A release as Telo signs one, by the committed TEST key: of one runtime, on linux/amd64.
pub fn signed_release(version: &str) -> String {
    signed_release_answering(version, &[1])
}

/// [`signed_release`], answering these generations of the deploy contract.
pub fn signed_release_answering(version: &str, deploy: &[u64]) -> String {
    use aws_lc_rs::digest::{digest, SHA256};
    // Every release's image is another.
    let image = |number: &str| {
        let hash = digest(&SHA256, format!("{version} {number}").as_bytes());
        format!("sha256:{}", telo_control_plane::random::hex(hash.as_ref()))
    };
    let payload = json!({
        "release": 1, "product": "telo", "version": version, "publishedAt": "2026-12-01T10:00:00Z",
        "images": [{
            "role": "runtime", "repository": "docker.io/telorun/node", "tag": format!("{version}-slim"), "digest": image("1"),
            "platforms": [{ "os": "linux", "arch": "amd64", "libc": "gnu", "abi": "node-24", "digest": image("2") }],
        }],
        "files": [], "contracts": { "deploy": deploy },
    })
    .to_string();
    sign_release_payload(&payload)
}

/// A release payload signed by the test roots' release key.
pub fn sign_release_payload(payload: &str) -> String {
    use aws_lc_rs::digest::{digest, SHA256};
    use aws_lc_rs::signature::{Ed25519KeyPair, KeyPair};
    use telorun_release_signature::{encode_base64_url, key_id_of, pae, RELEASE_PAYLOAD_TYPE};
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

/// The keys envelope a release attaches: the test one this build embeds, which lists the test release key.
pub fn release_keys() -> Vec<u8> {
    telorun_release_signature::serialize_envelope(telorun_release_signature::embedded_release_keys()).into_bytes()
}

/// Makes a release one that was obtained before.
pub async fn released(store: &Store, version: &str) {
    telo_control_plane::model::telo_releases::keep_envelope(
        store,
        version,
        &signed_release(version),
    )
    .await
    .unwrap();
}

/// Makes a release answering these generations of the deploy contract one that was obtained before.
pub async fn released_answering(store: &Store, version: &str, deploy: &[u64]) {
    let envelope = signed_release_answering(version, deploy);
    telo_control_plane::model::telo_releases::keep_envelope(store, version, &envelope).await.unwrap();
}

/// A source archive of `files` below `src/`, entry first among them, as a packer writes one: its digest and
/// bytes. The archive crate builds none.
pub fn source_archive(files: &[(&str, &str)]) -> Archive {
    use aws_lc_rs::digest::{digest, SHA256};
    use telorun_application_archive::Gzip;
    let hex = |bytes: &[u8]| telo_control_plane::random::hex(digest(&SHA256, bytes).as_ref());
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

/// A target whose fake agent has enrolled, with the grant to prepare.
pub async fn enrolled_agent(admin: &Client, name: &str, options: FakeAgentOptions) -> FakeAgent {
    let body = json!({ "name": name, "grants": ["prepare"], "baseDomains": [format!("{name}.example.com")] });
    let target = text(&admin.post("targets", body).await.ok(), "id");
    let enrollment = admin
        .post(&format!("targets/{target}/enrollments"), json!({}))
        .await
        .ok();
    let client = HttpClient::tcp(None, EgressPolicy::open());
    FakeAgent::enroll(client, &text(&enrollment, "token"), options)
        .await
        .unwrap_or_else(|error| panic!("{error}"))
}

/// An agent that does what it is asked until it is dropped, its script changed meanwhile.
pub struct Working {
    pub script: Arc<std::sync::Mutex<Script>>,
    /// The digest of each source it built.
    pub built: Arc<std::sync::Mutex<Vec<String>>>,
    /// Its volumes' files, by volume id.
    pub trees: Arc<std::sync::Mutex<std::collections::BTreeMap<String, FakeTree>>>,
    task: tokio::task::JoinHandle<()>,
    pub target: String,
}

impl Working {
    pub fn start(mut agent: FakeAgent) -> Self {
        let (script, target, trees) = (agent.script(), agent.target_id().to_owned(), agent.trees());
        let built = agent.built();
        let task = tokio::spawn(async move {
            // Whatever stops it, its machine starts it again.
            loop {
                if let Err(error) = agent.run(std::future::pending()).await {
                    eprintln!("the agent was stopped: {error}");
                    tokio::time::sleep(Duration::from_millis(50)).await;
                }
            }
        });
        Self {
            script,
            built,
            trees,
            task,
            target,
        }
    }

    pub fn set(&self, change: impl FnOnce(&mut Script)) {
        change(&mut self.script.lock().unwrap());
    }
}

impl Drop for Working {
    fn drop(&mut self) {
        self.task.abort();
    }
}

/// What an application whose agent prepared it declares.
pub fn contract(inputs: Value, needs: Value) -> ApplicationContract {
    let object = |value: Value| value.as_object().cloned().unwrap();
    ApplicationContract {
        application: ContractApplication {
            name: "Shop".into(),
            version: None,
            description: None,
        },
        entry: "app/telo.yaml".into(),
        inputs: object(inputs),
        needs: object(needs),
    }
}

/// A control plane whose one target's agent works, and an app to deploy there.
pub struct Deploying {
    pub admin: Client,
    pub of: Workspace,
    pub agent: Working,
}

impl Deploying {
    pub async fn start(running: &Running) -> Self {
        Self::with(running, FakeAgentOptions::default()).await
    }

    pub async fn with(running: &Running, options: FakeAgentOptions) -> Self {
        let admin = running.admin().await;
        released(&running.host.store, "0.150.0").await;
        let agent = Working::start(enrolled_agent(&admin, "machine", options).await);
        let of = workspace_on(&admin).await;
        Self { admin, of, agent }
    }

    /// Uploads an archive of its own content, and deploys it.
    pub async fn deploy(&self, content: &str) -> Value {
        let shop = archive("Shop", content.as_bytes());
        self.admin
            .put_archive(&self.of.project, &shop.digest, shop.bytes)
            .await
            .ok();
        let body = json!({ "version": { "type": "archive", "digest": shop.digest }, "runtime": { "telo": "0.150.0" } });
        self.operation(&self.of.environment, "deployments", body)
            .await
    }

    pub async fn operation(&self, environment: &str, what: &str, body: Value) -> Value {
        self.operated(environment, what, body).await.ok()
    }

    pub async fn operated(&self, environment: &str, what: &str, body: Value) -> Answered {
        let key = telo_control_plane::random::random_hex().unwrap();
        let path = format!("environments/{environment}/{what}");
        self.admin
            .json(Method::POST, &path, &[("idempotency-key", &key)], body)
            .await
    }

    /// A deployment once it is over.
    pub async fn settled(&self, deployment: &Value) -> Value {
        settled(&self.admin, &text(deployment, "id")).await
    }

    pub async fn environment(&self) -> Value {
        self.admin
            .get(&format!("environments/{}", self.of.environment))
            .await
            .ok()
    }
}

pub async fn settled(admin: &Client, id: &str) -> Value {
    let until = Instant::now() + Duration::from_secs(40);
    loop {
        let now = admin.get(&format!("deployments/{id}")).await.ok();
        if now["finishedAt"].is_string() {
            return now;
        }
        assert!(Instant::now() < until, "{now} does not end");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

/// Waits until something is so.
pub async fn eventually<F: std::future::Future<Output = bool>>(
    what: &str,
    mut is_so: impl FnMut() -> F,
) {
    let until = Instant::now() + Duration::from_secs(20);
    while !is_so().await {
        assert!(Instant::now() < until, "{what} never");
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
}

/// Storage a machine offers for directories of either access.
pub fn storage() -> Vec<telo_agent_protocol::StorageOffering> {
    use telo_agent_protocol::{
        StorageGuarantee, StorageOffering, StoragePerformance, VolumeAccess,
    };
    let both = || vec![VolumeAccess::SingleWriter, VolumeAccess::Shared];
    vec![StorageOffering {
        id: "directory".into(),
        name: "Directory".into(),
        access: both(),
        default_for: both(),
        expandable: true,
        guarantee: StorageGuarantee::SingleMachine,
        performance: StoragePerformance::Standard,
    }]
}

/// The files below a directory.
pub fn files(directory: &Path) -> usize {
    let Ok(entries) = std::fs::read_dir(directory) else {
        return 0;
    };
    let of = |entry: std::fs::DirEntry| {
        if entry.path().is_dir() {
            files(&entry.path())
        } else {
            1
        }
    };
    entries.map(|entry| of(entry.unwrap())).sum()
}

/// A target's revision, as its agent is told it.
pub async fn revision_of(host: &Weak<Host>, target: &str) -> String {
    let host = host
        .upgrade()
        .expect("the control plane it was driven against is gone: set `host` again");
    let read: Result<_, telo_control_plane::error::Failure> = in_read!(&host.store, tx => {
        let sql = "SELECT desired_revision FROM targets WHERE id = ?";
        let counter: i64 = match tx.get(sql, values![target]).await? {
            Some(mut row) => row.take("desired_revision")?,
            None => 0,
        };
        telo_control_plane::model::desired_items::revision_of(&tx, counter).await
    });
    read.unwrap()
}

/// An agent driven a step at a time.
pub struct Stepped {
    pub admin: Client,
    pub of: Workspace,
    pub agent: FakeAgent,
    /// The control plane it is driven against, set again after a restart. Weak, so a kill lets go of its store.
    pub host: Weak<Host>,
}

impl Stepped {
    pub async fn start(running: &Running, options: FakeAgentOptions) -> Self {
        let admin = running.admin().await;
        released(&running.host.store, "0.150.0").await;
        let agent = enrolled_agent(&admin, "machine", options).await;
        let of = workspace_on(&admin).await;
        Self {
            admin,
            of,
            agent,
            host: Arc::downgrade(&running.host),
        }
    }

    /// Asks for a deployment and takes it as far as it goes.
    pub async fn deploy(&mut self, content: &str) -> Value {
        let shop = archive("Shop", content.as_bytes());
        self.admin
            .put_archive(&self.of.project, &shop.digest, shop.bytes)
            .await
            .ok();
        let body = json!({ "version": { "type": "archive", "digest": shop.digest }, "runtime": { "telo": "0.150.0" } });
        let made = self.operate("deployments", body).await;
        self.settle(&made).await
    }

    pub async fn operate(&self, what: &str, body: Value) -> Value {
        let key = telo_control_plane::random::random_hex().unwrap();
        let path = format!("environments/{}/{what}", self.of.environment);
        self.admin
            .json(Method::POST, &path, &[("idempotency-key", &key)], body)
            .await
            .ok()
    }

    pub async fn settle(&mut self, made: &Value) -> Value {
        let path = format!("deployments/{}", text(made, "id"));
        for _ in 0..400 {
            let now = self.admin.get(&path).await.ok();
            if now["finishedAt"].is_string() {
                self.catch_up().await;
                return now;
            }
            self.catch_up().await;
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        panic!("{} does not end", self.admin.get(&path).await.ok());
    }

    /// Reads what is wanted now, and does it. A poll after anything but the target's revision is answered at once,
    /// however long that takes; one after it is held until something changes, so it is given a moment.
    pub async fn catch_up(&mut self) {
        if self.agent.cursor() == Some(self.revision().await.as_str()) {
            if let Ok(read) =
                tokio::time::timeout(Duration::from_millis(60), self.agent.poll()).await
            {
                read.unwrap();
            }
        } else {
            self.agent.poll().await.unwrap();
        }
        self.agent.step().await.unwrap();
    }

    /// The target's revision, as its agent is told it.
    async fn revision(&self) -> String {
        revision_of(&self.host, self.agent.target_id()).await
    }

    /// Every item of the desired state, as it was read last.
    pub fn desired(&self) -> &telo_agent_protocol::Desired {
        self.agent.desired().unwrap()
    }

    pub fn present(&self) -> &PresentEnvironment {
        let desired = self.agent.desired().unwrap();
        match &desired.deployments[0] {
            DesiredEnvironment::Present(environment) => environment,
            other => panic!("{other:?}"),
        }
    }

    pub async fn environment(&self) -> Value {
        self.admin
            .get(&format!("environments/{}", self.of.environment))
            .await
            .ok()
    }

    pub async fn variables(&self, body: Value) {
        self.admin
            .json(
                Method::PATCH,
                &format!("environments/{}/variables", self.of.environment),
                &[],
                body,
            )
            .await
            .ok();
    }
}

/// Every item the store holds for any target, each read as its agent reads it in an answer of the desired state.
pub async fn every_item_reads(running: &Running) {
    let found: Result<Vec<(String, String, i64)>, telo_control_plane::error::Failure> = in_read!(&running.host.store, tx => {
        let sql = "SELECT kind, item_json, generation FROM desired_items WHERE listed = 1 \
                   ORDER BY target_id, kind, id";
        let mut rows = Vec::new();
        for mut row in tx.all(sql, values![]).await? {
            rows.push((row.take("kind")?, row.take("item_json")?, row.take("generation")?));
        }
        Ok(rows)
    });
    let rows = found.unwrap();
    assert!(!rows.is_empty(), "the store holds no item");
    for (kind, item, generation) in rows {
        let list = match kind.as_str() {
            "environment" => "deployments",
            "volume" => "volumes",
            "preparation" => "preparations",
            "log_tail" => "logTails",
            "check" => "checks",
            "forward" => "forwards",
            other => panic!("an item of the kind {other}"),
        };
        let item: Value = serde_json::from_str(
            &telo_control_plane::model::desired_items::with_generation(&item, generation).unwrap(),
        )
        .unwrap();
        let mut answer = json!({
            "protocol": "telo-deploy-agent", "generation": 1, "cursor": "a", "more": false, "listing": null,
            "removed": [], "features": [], "controlPlaneCa": null,
            "controlPlaneSealingKey": { "kty": "OKP", "crv": "X25519", "x": "A".repeat(43) },
            "release": null, "settings": { "generation": 1, "values": {}, "grants": [] }, "teardown": null,
            "deployments": [], "volumes": [], "preparations": [], "logTails": [], "checks": [], "forwards": [],
        });
        answer[list] = json!([item]);
        if let Err(refused) = telo_agent_protocol::read_desired(answer.to_string().as_bytes()) {
            panic!("a {kind} item its agent does not read: {refused}");
        }
    }
}

/// What a fake server answers: a status, headers and a body.
pub type Answer = (u16, Vec<(&'static str, String)>, Vec<u8>);

/// A server of the test's own, gone with its drop.
pub struct Fake {
    pub port: u16,
    /// Every request's method, target and headers.
    pub asked: Arc<std::sync::Mutex<Vec<(String, String, String)>>>,
    task: tokio::task::JoinHandle<()>,
}

impl Fake {
    pub async fn start(
        answer: impl Fn(&str, &str, &str) -> Answer + Send + Sync + 'static,
    ) -> Self {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let asked = Arc::new(std::sync::Mutex::new(Vec::new()));
        let (answer, noted) = (Arc::new(answer), Arc::clone(&asked));
        let task = tokio::spawn(async move {
            loop {
                let (mut stream, _) = listener.accept().await.unwrap();
                let (answer, noted) = (Arc::clone(&answer), Arc::clone(&noted));
                tokio::spawn(async move {
                    let mut head = Vec::new();
                    while !head.ends_with(b"\r\n\r\n") {
                        match stream.read_u8().await {
                            Ok(byte) => head.push(byte),
                            Err(_) => return,
                        }
                    }
                    let text = String::from_utf8(head).unwrap();
                    let (line, headers) = text.split_once("\r\n").unwrap();
                    let mut line = line.split(' ');
                    let (method, target) = (
                        line.next().unwrap().to_owned(),
                        line.next().unwrap().to_owned(),
                    );
                    let (status, given, body) = answer(&method, &target, headers);
                    noted
                        .lock()
                        .unwrap()
                        .push((method.clone(), target, headers.to_owned()));
                    let mut reply = format!(
                        "HTTP/1.1 {status} x\r\nconnection: close\r\ncontent-length: {}\r\n",
                        body.len()
                    );
                    for (name, value) in given {
                        reply.push_str(&format!("{name}: {value}\r\n"));
                    }
                    reply.push_str("\r\n");
                    let _ = stream.write_all(reply.as_bytes()).await;
                    if method != "HEAD" {
                        let _ = stream.write_all(&body).await;
                    }
                    let _ = stream.shutdown().await;
                });
            }
        });
        Self { port, asked, task }
    }

    pub fn requests(&self) -> usize {
        self.asked.lock().unwrap().len()
    }
}

impl Drop for Fake {
    fn drop(&mut self) {
        self.task.abort();
    }
}
