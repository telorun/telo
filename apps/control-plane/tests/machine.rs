//! What an operator does on the machine: backups, the address's authority, tokens, and what becomes of a
//! database that is away.

mod support;

use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::time::Duration;

use serde_json::{json, Value};
use support::{eventually, free_port, postgres, text, Client, Options, Program, Running, ENCRYPTION_KEY};
use telo_control_plane::backups::{restore, write_backup};
use telo_control_plane::bounds::{BACKUPS_KEPT, DAY};
use telo_control_plane::certificate_authority::{
    set_address_certificates, unset_address_certificates, CERTIFICATE_FILE,
};
use telo_deploy_agent_protocol::fake_agent::{FakeAgent, FakeAgentOptions};
use telorun_deploy_protocol::{decode_token, read_certificates};
use telorun_http_transport::http::Method;
use telorun_http_transport::{Body, EgressPolicy, HttpClient, Request};

const PRIVATE: &str = "https://deploy.internal";

fn fingerprint(der: &[u8]) -> String {
    telo_control_plane::random::hex(aws_lc_rs::digest::digest(&aws_lc_rs::digest::SHA256, der).as_ref())
}

async fn started(options: Options) -> Running {
    Running::start(options).await.unwrap_or_else(|refusal| panic!("{refusal}"))
}

/// Until it has let go of its store.
async fn stopped(running: Running) {
    running.killed().await;
}

async fn ca(admin: &Client) -> Option<String> {
    let token = admin.post("tokens", json!({ "name": "t", "role": "viewer" })).await.ok();
    decode_token(&text(&token, "token")).unwrap().ca
}

async fn served(address: &str) -> (u16, Vec<u8>) {
    let request = Request::get(format!("{address}/.well-known/telo-ca.pem")).body(Body::empty()).unwrap();
    let answer = Client::of(address).send(request).await;
    (answer.status, answer.bytes)
}

#[tokio::test]
async fn every_replica_s_tokens_name_one_authority_wherever_the_store_is() {
    let directory = support::state_dir();
    let options = |database: Option<String>, state: Option<&Path>| Options {
        public_url: Some(PRIVATE),
        state: state.map(Path::to_owned),
        ..Options::on(database)
    };
    let mut sqlite = options(None, Some(directory.path()));
    sqlite.variables.push(("TELO_CONTROL_PLANE_ENCRYPTION_KEY", ENCRYPTION_KEY.to_owned()));
    let running = started(sqlite).await;
    let admin = running.admin().await;
    let one = ca(&admin).await.unwrap();
    let (status, pem) = served(&running.address).await;
    let der = read_certificates(std::str::from_utf8(&pem).unwrap()).unwrap();
    assert_eq!((status, fingerprint(&der[0])), (200, one.clone()));
    assert_eq!(std::fs::read(directory.path().join("ca").join(CERTIFICATE_FILE)).unwrap(), pem);
    let file = directory.path().join("backup.sqlite");
    let config = options(None, Some(directory.path())).config(&running.address, directory.path());
    write_backup(&config, &file).await.unwrap_or_else(|refusal| panic!("{refusal}"));
    stopped(running).await;

    // Restored on another machine, by its key.
    let other = support::state_dir();
    let mut restoring = options(None, Some(other.path()));
    restoring.variables.push(("TELO_CONTROL_PLANE_ENCRYPTION_KEY", ENCRYPTION_KEY.to_owned()));
    restore(&restoring.config(PRIVATE, other.path()), &file).await.unwrap_or_else(|refusal| panic!("{refusal}"));
    let restored = started(restoring).await;
    assert_eq!(ca(&restored.admin().await).await.unwrap(), one);
    drop(restored);

    let Some(database) = postgres().await else { return };
    let moved = started(options(Some(database.clone()), Some(directory.path()))).await;
    let replica = started(options(Some(database), None)).await;
    let (left, right) = (moved.admin().await, replica.admin().await);
    assert_eq!((ca(&left).await.unwrap(), ca(&right).await.unwrap()), (one.clone(), one.clone()));
    assert_eq!(std::fs::read(replica.state.join("ca").join(CERTIFICATE_FILE)).unwrap(), pem);
    // Another, named on one of them.
    let another = started(options(None, None)).await;
    let (_, theirs) = served(&another.address).await;
    let theirs = String::from_utf8(theirs).unwrap();
    set_address_certificates(&moved.host.store, &theirs).await.unwrap_or_else(|refusal| panic!("{refusal}"));
    let other = fingerprint(&read_certificates(&theirs).unwrap()[0]);
    assert_eq!(ca(&right).await.unwrap(), other);
    assert_eq!(served(&replica.address).await, (200, theirs.into_bytes()));
    unset_address_certificates(&replica.host.store).await.unwrap_or_else(|refusal| panic!("{refusal}"));
    assert_eq!(ca(&left).await.unwrap(), one);
}

#[tokio::test]
async fn two_replicas_that_begin_at_once_make_one_authority() {
    let Some(database) = postgres().await else { return };
    let options = || Options { public_url: Some(PRIVATE), ..Options::on(Some(database.clone())) };
    let (left, right) = tokio::join!(started(options()), started(options()));
    let names = (ca(&left.admin().await).await.unwrap(), ca(&right.admin().await).await.unwrap());
    assert_eq!(names.0, names.1);
}

#[tokio::test]
async fn an_agent_learns_a_new_authority_before_the_old_one_goes() {
    let running = Running::sqlite().await;
    let admin = running.admin().await;
    assert_eq!((ca(&admin).await, served(&running.address).await.0), (None, 404));
    let pem = |name: &'static str| {
        let options = Options { public_url: Some(PRIVATE), ..Options::default() };
        async move {
            let made = started(options).await;
            let (status, pem) = served(&made.address).await;
            assert_eq!(status, 200, "{name}");
            String::from_utf8(pem).unwrap()
        }
    };
    let (old, new) = (pem("old").await, pem("new").await);
    let store = &running.host.store;
    set_address_certificates(store, &old).await.unwrap_or_else(|refusal| panic!("{refusal}"));
    // It enrolls by the token that names the old one.
    let target = text(&admin.post("targets", json!({ "name": "eu-1" })).await.ok(), "id");
    let token = text(&admin.post(&format!("targets/{target}/enrollments"), json!({})).await.ok(), "token");
    assert!(decode_token(&token).unwrap().ca.is_some());
    let http = HttpClient::tcp(None, EgressPolicy::open());
    let mut agent = FakeAgent::enroll(http, &token, FakeAgentOptions::default()).await.unwrap();
    agent.poll().await.unwrap();
    assert_eq!(agent.desired().unwrap().control_plane_ca.as_ref(), Some(&old));
    // Both, then the new one alone: it is told of each, by the credential it has.
    for named in [format!("{old}{new}"), new.clone()] {
        set_address_certificates(store, &named).await.unwrap_or_else(|refusal| panic!("{refusal}"));
        agent.poll().await.unwrap();
        assert_eq!(agent.desired().unwrap().control_plane_ca.as_ref(), Some(&named));
        agent.report().await.unwrap();
    }
    unset_address_certificates(store).await.unwrap_or_else(|refusal| panic!("{refusal}"));
    agent.poll().await.unwrap();
    assert_eq!(agent.desired().unwrap().control_plane_ca, None);
    for refused in
        ["", "nothing", "-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----\n", &format!("{old}{old}")]
    {
        assert!(set_address_certificates(store, refused).await.is_err(), "{refused}");
    }
}

async fn program(variables: Vec<(&'static str, String)>) -> (Program, Client) {
    let port = free_port();
    let address = format!("http://localhost:{port}");
    let mut program = Program::start(&address, port, variables);
    program.ready().await;
    let admin = program.command(&["tokens", "create", "--name", "ops", "--role", "admin", "--expires", "30d"]);
    (program, Client::of(&address).with_token(admin.trim()))
}

#[tokio::test]
async fn the_machine_makes_lists_and_ends_tokens() {
    let (program, admin) = program(Vec::new()).await;
    let project = text(&admin.post("projects", json!({ "name": "Acme" })).await.ok(), "id");
    let made = program.command(&["tokens", "create", "--name", "ci", "--role", "deployer", "--project", &project]);
    let ci = admin.with_token(made.trim());
    let whoami = ci.get("access").await.ok();
    assert_eq!((&whoami["role"], &whoami["projects"][0]), (&json!("deployer"), &json!(project)), "{whoami}");
    let listed = program.command(&["tokens", "list"]);
    let line = listed.lines().find(|line| line.contains("ci")).unwrap();
    program.command(&["tokens", "revoke", line.split(' ').next().unwrap()]);
    assert_eq!(ci.get("access").await.status, 401);
    for refused in [
        &["tokens", "create", "--name", "x", "--role", "owner"][..],
        &["tokens", "create", "--name", "x", "--role", "viewer", "--project", "acme"],
        &["tokens", "create", "--name", "x", "--role", "viewer", "--expires", "2020-01-01T00:00:00Z"],
        &["tokens", "revoke", "tok_0000000000000000000000"],
        &["tokens", "create", "--nobody", "x"],
        &["ca", "set", "--input", "/nowhere.pem"],
    ] {
        assert!(!program.run(refused).0, "{refused:?}");
    }
    let (shown, output, said) = program.run(&["ca", "show"]);
    assert!(shown && output.is_empty() && said.contains("Public authorities"), "{said}");
}

#[tokio::test]
async fn a_backup_is_taken_while_it_serves_and_brought_back_whole() {
    let (mut one, admin) = program(Vec::new()).await;
    support::enrolled(&one.store().await, &admin, "eu-1").await;
    let project = text(&admin.post("projects", json!({ "name": "Acme" })).await.ok(), "id");
    let shop = support::archive("Shop", b"kept");
    admin.put_archive(&project, &shop.digest, shop.bytes).await.ok();
    let source = json!({ "type": "workspace", "path": "apps/shop", "name": "Shop" });
    admin.post(&format!("projects/{project}/apps"), json!({ "name": "Shop", "source": source })).await.ok();
    let file = one.state.path().join("out.sqlite");
    let (made, _, said) = one.run(&["backup", "--output", &file.display().to_string()]);
    assert!(made && said.contains("It holds the encryption key"), "{said}");
    assert_eq!(std::fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);
    // Never over another.
    assert!(!one.run(&["backup", "--output", &file.display().to_string()]).0);
    // Never under one that serves.
    assert!(!one.run(&["restore", "--input", &file.display().to_string()]).0);
    admin.post("projects", json!({ "name": "Later" })).await.ok();
    assert!(one.stop().success());

    // On an empty machine: the store, its key, and what content is not there.
    let empty = support::state_dir();
    let restore_into = |state: &Path, variables: &[(&str, &str)]| {
        std::process::Command::new(env!("CARGO_BIN_EXE_telo-control-plane"))
            .args(["restore", "--input", &file.display().to_string()])
            .env("TELO_CONTROL_PLANE_STATE_DIR", state)
            .envs(variables.iter().copied())
            .output()
            .unwrap()
    };
    let output = restore_into(empty.path(), &[]);
    let said = String::from_utf8(output.stderr).unwrap();
    assert!(output.status.success() && said.contains("1 archives, closures and mirrored files"), "{said}");
    let state = Options { state: Some(empty.path().to_owned()), ..Options::default() };
    let running = started(state).await;
    let names = running.admin().await.get("projects").await.ok();
    assert_eq!((names["items"].as_array().unwrap().len(), &names["items"][0]["id"]), (1, &json!(project)));
    let missing = json!({ "version": { "type": "archive", "digest": shop.digest }, "runtime": { "telo": "0.150.0" } });
    let admin = running.admin().await;
    let environment = text(&admin.get("lookup?project=acme&app=shop").await.ok()["environment"], "id");
    let path = format!("environments/{environment}/deployments");
    let refused = admin.json(Method::POST, &path, &[("idempotency-key", "k")], missing).await;
    assert_eq!(refused.refused().1, "archive_missing");
    drop(running);

    // Into a PostgreSQL that is empty, and no other.
    let Some(database) = postgres().await else { return };
    let third = support::state_dir();
    let given = [("TELO_CONTROL_PLANE_DATABASE_URL", database.as_str())];
    let output = restore_into(third.path(), &given);
    let said = String::from_utf8(output.stderr).unwrap();
    assert!(output.status.success() && said.contains("TELO_CONTROL_PLANE_ENCRYPTION_KEY_FILE"), "{said}");
    assert!(!restore_into(third.path(), &given).status.success());
    let key = third.path().join("secrets/encryption-key").display().to_string();
    let running = started(Options {
        database: Some(database),
        variables: vec![("TELO_CONTROL_PLANE_ENCRYPTION_KEY_FILE", key)],
        ..Options::default()
    })
    .await;
    assert_eq!(running.admin().await.get("projects").await.ok()["items"].as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn a_key_the_operator_supplies_is_in_no_backup() {
    let database = postgres().await;
    let mut variables = vec![("TELO_CONTROL_PLANE_ENCRYPTION_KEY", ENCRYPTION_KEY.to_owned())];
    variables.extend(database.map(|url| ("TELO_CONTROL_PLANE_DATABASE_URL", url)));
    let (program, admin) = program(variables).await;
    admin.post("projects", json!({ "name": "Acme" })).await.ok();
    let file = program.state.path().join("out.sqlite");
    let (made, _, said) = program.run(&["backup", "--output", &file.display().to_string()]);
    assert!(made && said.contains("does not hold the encryption key"), "{said}");
    let bytes = std::fs::read(&file).unwrap();
    assert!(!bytes.windows(ENCRYPTION_KEY.len()).any(|window| window == ENCRYPTION_KEY.as_bytes()));
}

#[tokio::test]
async fn a_day_s_backup_is_put_where_they_are_kept_and_the_oldest_go() {
    let backups = support::state_dir();
    let variables = vec![("TELO_CONTROL_PLANE_BACKUP_URL", format!("file://{}", backups.path().display()))];
    // Its maintenance is the test's alone, so each round has ended when the files are counted.
    let running = started(Options { variables, unserved: true, ..Options::default() }).await;
    let maintained = || async {
        let round = telo_control_plane::maintenance::Maintenance::new(running.host.clone(), running.releases.clone());
        round.unwrap().round().await.unwrap();
    };
    maintained().await;
    assert_eq!(support::files(backups.path()), 1);
    maintained().await;
    assert_eq!(support::files(backups.path()), 1);
    for _ in 0..BACKUPS_KEPT + 2 {
        running.forward(DAY + 1);
        maintained().await;
    }
    assert_eq!(support::files(backups.path()), BACKUPS_KEPT as usize);
}

/// Connections to a server, until it is cut off.
struct Link {
    port: u16,
    tasks: std::sync::Arc<std::sync::Mutex<Vec<tokio::task::JoinHandle<()>>>>,
}

impl Link {
    async fn to(address: String) -> Self {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let tasks = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let linked = std::sync::Arc::clone(&tasks);
        let accepting = tokio::spawn(async move {
            loop {
                let (mut near, _) = listener.accept().await.unwrap();
                let address = address.clone();
                linked.lock().unwrap().push(tokio::spawn(async move {
                    let mut far = tokio::net::TcpStream::connect(address).await.unwrap();
                    let _ = tokio::io::copy_bidirectional(&mut near, &mut far).await;
                }));
            }
        });
        tasks.lock().unwrap().push(accepting);
        Self { port, tasks }
    }

    fn cut(&self) {
        for task in self.tasks.lock().unwrap().drain(..) {
            task.abort();
        }
    }
}

#[tokio::test]
async fn a_database_that_is_away_is_the_host_s_failure_and_no_caller_s() {
    let Some(database) = postgres().await else { return };
    let mut url = url::Url::parse(&database).unwrap();
    let link = Link::to(format!("{}:{}", url.host_str().unwrap(), url.port().unwrap_or(5432))).await;
    url.set_host(Some("127.0.0.1")).unwrap();
    url.set_port(Some(link.port)).unwrap();
    let running = started(Options::on(Some(url.into()))).await;
    let admin = running.admin().await;
    admin.get("projects").await.ok();
    link.cut();
    let refused: Value = {
        let answer = tokio::time::timeout(Duration::from_secs(60), admin.get("projects")).await.unwrap();
        assert_eq!(answer.refused(), (503, "internal_error"));
        answer.body
    };
    assert!(!refused.to_string().contains("127.0.0.1"), "{refused}");
}

#[tokio::test]
async fn the_machine_s_own_agent_enrolls_by_a_token_kept_in_a_file_until_it_works() {
    use telo_control_plane::local_target::{create_local, enrollment_token_file, keep_enrollment_token, CreatedLocal};
    let running = started(Options::on(None)).await;
    let (store, tokens, state) = (&running.host.store, &running.host.tokens, running.state.clone());
    let keep = || keep_enrollment_token(store, tokens, &state);
    let file = enrollment_token_file(&state);
    let held = || std::fs::read_to_string(&file).unwrap();
    keep().await.unwrap();
    assert!(!file.exists(), "no target is local yet");
    let CreatedLocal::Created { id } = create_local(store, "box", Some("box.example.com")).await.unwrap() else {
        panic!("a target was local already")
    };
    let again = create_local(store, "other", None).await.unwrap();
    assert_eq!(again, CreatedLocal::There { id: id.clone(), name: "box".to_owned() });
    let admin = running.admin().await;
    let target = admin.get(&format!("targets/{id}")).await.ok();
    assert_eq!((&target["grants"], &target["baseDomains"]), (&json!(["prepare"]), &json!(["box.example.com"])));
    keep().await.unwrap();
    let first = held();
    assert_eq!(std::fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);
    keep().await.unwrap();
    assert_eq!(held(), first, "a token with time left is kept");
    running.forward(11 * 60 * 1000);
    keep().await.unwrap();
    let renewed = held();
    assert_ne!(renewed, first, "a token about to end is made anew");
    let client = HttpClient::tcp(None, EgressPolicy::open());
    let agent = FakeAgent::enroll(client, renewed.trim(), FakeAgentOptions::default()).await.unwrap();
    assert_eq!(agent.target_id(), id);
    let _working = support::Working::start(agent);
    eventually("the file is removed once the agent works", || async {
        keep().await.unwrap();
        !file.exists()
    })
    .await;
}

/// A plain ustar archive, as a bundle is.
fn ustar(entries: &[(String, Vec<u8>)]) -> Vec<u8> {
    let mut tar = Vec::new();
    for (name, content) in entries {
        let mut header = [0u8; 512];
        header[..name.len()].copy_from_slice(name.as_bytes());
        header[100..107].copy_from_slice(b"0000644");
        header[124..135].copy_from_slice(format!("{:011o}", content.len()).as_bytes());
        header[136..147].copy_from_slice(b"00000000000");
        header[156] = b'0';
        header[257..263].copy_from_slice(b"ustar\0");
        header[263..265].copy_from_slice(b"00");
        header[148..156].copy_from_slice(b"        ");
        let sum: u32 = header.iter().map(|byte| u32::from(*byte)).sum();
        header[148..155].copy_from_slice(format!("{sum:06o}\0").as_bytes());
        tar.extend_from_slice(&header);
        tar.extend_from_slice(content);
        tar.resize(tar.len().div_ceil(512) * 512, 0);
    }
    tar.resize(tar.len() + 1024, 0);
    tar
}

fn sha256(bytes: &[u8]) -> String {
    fingerprint(bytes)
}

const COMPOSE: &[u8] = b"name: telo-control-plane\n";
const WRAPPER: &[u8] = b"#!/bin/sh\n";
const NOTICES: &[u8] = b"Telo control plane: third-party software\n";

/// A bundle holding the control plane's release `version`, whose Compose file is `compose` while the signed one
/// is [`COMPOSE`].
fn bundle(directory: &Path, version: &str, compose: &[u8]) -> std::path::PathBuf {
    use telo_control_plane::release_files::{RELEASE_ARTIFACT_TYPE, TITLE_ANNOTATION};
    let image = format!("sha256:{}", sha256(version.as_bytes()));
    let file =
        |name: &str, bytes: &[u8]| json!({ "name": name, "role": name, "bytes": bytes.len(), "sha256": sha256(bytes) });
    let payload = json!({
        "release": 1, "product": "control-plane", "version": version, "publishedAt": "2026-12-01T10:00:00Z",
        "images": [{
            "role": "control-plane", "repository": "docker.io/telorun/control-plane", "tag": version, "digest": image,
            "platforms": [{ "os": "linux", "arch": "amd64", "libc": "musl", "digest": image }],
        }],
        "files": [file("compose.yaml", COMPOSE), file("telo-control-plane", WRAPPER), file("THIRD_PARTY_NOTICES", NOTICES)],
        "agentGenerations": [1],
    });
    let release = support::sign_release_payload(&payload.to_string()).into_bytes();
    let keys = include_bytes!("../../../packages/release-signature/release-keys.dsse.json").to_vec();
    let mut blobs: Vec<Vec<u8>> = vec![release, keys, compose.to_vec(), WRAPPER.to_vec(), NOTICES.to_vec()];
    let layer = |bytes: &Vec<u8>, title: Option<&str>| {
        let mut layer = json!({ "mediaType": "application/octet-stream", "digest": format!("sha256:{}", sha256(bytes)), "size": bytes.len() });
        if let Some(title) = title {
            layer["annotations"] = json!({ TITLE_ANNOTATION: title });
        }
        layer
    };
    let layers = vec![
        layer(&blobs[0], None),
        layer(&blobs[1], None),
        layer(&blobs[2], Some("compose.yaml")),
        layer(&blobs[3], Some("telo-control-plane")),
        layer(&blobs[4], Some("THIRD_PARTY_NOTICES")),
    ];
    let artifact = json!({
        "schemaVersion": 2, "mediaType": "application/vnd.oci.image.manifest.v1+json",
        "artifactType": RELEASE_ARTIFACT_TYPE, "layers": layers,
        "config": { "mediaType": "application/vnd.oci.empty.v1+json", "digest": "sha256:44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a", "size": 2 },
    })
    .to_string()
    .into_bytes();
    // An image beside it, which is not read.
    let other = json!({ "schemaVersion": 2, "mediaType": "application/vnd.oci.image.manifest.v1+json", "layers": [] })
        .to_string()
        .into_bytes();
    let index = json!({ "schemaVersion": 2, "manifests": [
        { "digest": format!("sha256:{}", sha256(&other)), "size": other.len() },
        { "digest": format!("sha256:{}", sha256(&artifact)), "size": artifact.len() },
    ]});
    blobs.push(artifact);
    blobs.push(other);
    let mut entries = vec![
        ("oci-layout".to_owned(), br#"{"imageLayoutVersion":"1.0.0"}"#.to_vec()),
        ("index.json".to_owned(), index.to_string().into_bytes()),
    ];
    for blob in blobs {
        entries.push((format!("blobs/sha256/{}", sha256(&blob)), blob));
    }
    let path = directory.join(format!("telo-control-plane-{version}-linux-amd64.tar"));
    std::fs::write(&path, ustar(&entries)).unwrap();
    path
}

#[test]
fn a_release_is_laid_down_only_as_its_signature_says_and_one_rename_makes_it_current() {
    use telo_control_plane::release_files::{activate, from_bundle, lay_down, remove, Fetched};
    use telo_control_plane::VERSION;
    let directory = tempfile::tempdir().unwrap();
    let into = directory.path().join("opt");
    let refused = |version: &str, compose: &[u8]| {
        let (found, published) = from_bundle(&bundle(directory.path(), version, compose)).unwrap();
        assert_eq!(found, version);
        lay_down(&into, version, published).unwrap_err().code
    };
    assert_eq!(refused("0.0.1", COMPOSE), Some("release_older"));
    assert_eq!(refused("98.0.0", b"name: altered\n"), Some("release_signature_invalid"));
    assert!(!into.join("releases/98.0.0").exists(), "a refused release lays nothing down");
    for version in [VERSION, "98.0.0", "99.0.0"] {
        let (_, published) = from_bundle(&bundle(directory.path(), version, COMPOSE)).unwrap();
        let fetched = lay_down(&into, version, published).unwrap();
        let image = format!("docker.io/telorun/control-plane@sha256:{}", sha256(version.as_bytes()));
        assert_eq!(fetched, Fetched { version: version.to_owned(), images: vec![image] });
    }
    let laid = into.join("releases/99.0.0");
    assert_eq!(std::fs::read(laid.join("compose.yaml")).unwrap(), COMPOSE);
    assert_eq!(std::fs::metadata(laid.join("telo-control-plane")).unwrap().permissions().mode() & 0o777, 0o755);
    assert_eq!(std::fs::read(laid.join("THIRD_PARTY_NOTICES")).unwrap(), NOTICES);
    for name in ["release.dsse.json", "release-keys.dsse.json"] {
        assert!(laid.join(name).is_file(), "{name}");
    }
    assert_eq!(activate(&into, VERSION).unwrap(), None);
    assert_eq!(activate(&into, "98.0.0").unwrap().as_deref(), Some(VERSION));
    assert_eq!(activate(&into, "99.0.0").unwrap().as_deref(), Some("98.0.0"));
    assert_eq!(std::fs::read_link(into.join("current")).unwrap(), Path::new("releases/99.0.0"));
    let mut kept: Vec<String> = std::fs::read_dir(into.join("releases"))
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect();
    kept.sort();
    assert_eq!(kept, ["98.0.0", "99.0.0"], "the two newest are kept");
    // Putting an upgrade back.
    assert_eq!(activate(&into, "98.0.0").unwrap().as_deref(), Some("99.0.0"));
    assert!(activate(&into, "97.0.0").is_err(), "a release not laid down is not made current");
    let state = directory.path().join("state");
    std::fs::create_dir_all(state.join("db")).unwrap();
    remove(&into, Some(&state)).unwrap();
    assert_eq!(std::fs::read_dir(&into).unwrap().count() + std::fs::read_dir(&state).unwrap().count(), 0);
}
