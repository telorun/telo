//! Preparations against `FakeCluster`, with a kubelet of the test's own that runs each Job's steps in this
//! process, a relay on loopback, a closure store on loopback and a control plane of the test's own. No Node twin.

use std::collections::BTreeSet;
use std::sync::Mutex;

use telo_agent_protocol::{
    ArchiveVersion, ClosurePlatform, ImageArtifact, OciVersion, Runtime, RuntimeArtifact, SourceVersion,
};
use telorun_application_archive::{
    pack_archive, ArchiveApplication, ArchiveFile, ArchiveIndex, ArchiveInput, ArchiveModule, ArchiveModuleKind,
    PackOptions,
};
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use telorun_http_transport::http::Method;
use telorun_http_transport::{
    serve as serve_http, EgressPolicy, HttpClient, IncomingBody, Listener, Peer, Request, Response, ServerOptions,
};
use tokio::net::TcpListener;

use super::super::closure_store::tests::{closure, started};
use super::super::fake_cluster::FakeCluster;
use super::super::preparation_steps::{
    pack, run_prepare, stage, ArchiveHead, Ended, ResultHead, StagedArchive, RESULT_FRAMING, TOKEN_FILE,
};
use super::*;
use crate::relay::Onward;

const NAMESPACE: &str = "telo-closures";
pub(crate) const AGENT_IMAGE: &str = "registry.example.com/telo-agent@sha256:1";
const AUTHORIZATION: &str = "Basic YWd0XzE6cw==";

#[derive(Default)]
struct ControlPlaneState {
    archive: Vec<u8>,
    /// `(fencing token, digest, bytes)` of each closure stored.
    stored: Vec<(Option<String>, String, usize)>,
    refuse_next_store: bool,
}

/// Answers an archive by any digest, and stores closures, as the agent's control plane.
async fn control_plane(state: Arc<Mutex<ControlPlaneState>>) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = format!("http://{}", listener.local_addr().unwrap());
    let handler = move |request: Request<IncomingBody>, _: Peer| {
        let state = Arc::clone(&state);
        async move {
            let (head, body) = request.into_parts();
            let header = |name: &str| head.headers.get(name).and_then(|value| value.to_str().ok()).map(str::to_owned);
            let answer = |status: u16, body: Vec<u8>| {
                let mut response = Response::new(Body::from(body));
                *response.status_mut() = StatusCode::from_u16(status).unwrap();
                response
            };
            if header("authorization").as_deref() != Some(AUTHORIZATION) {
                return answer(401, Vec::new());
            }
            let path = head.uri.path().to_owned();
            if head.method == Method::PUT && path.starts_with("/agent/v1/builds/") {
                let Ok(bytes) = body.read_to_end(u64::MAX).await else { return answer(400, Vec::new()) };
                let digest = header("telo-archive-digest").unwrap_or_default();
                state.lock().unwrap().stored.push((header("telo-fencing-token"), digest.clone(), bytes.len()));
                let key = path.rsplit('/').next().unwrap_or_default().replace("%3A", ":");
                return answer(201, json!({ "key": key, "digest": digest, "stored": true }).to_string().into_bytes());
            }
            if head.method == Method::GET && path.starts_with("/agent/v1/archives/") {
                return answer(200, state.lock().unwrap().archive.clone());
            }
            if head.method == Method::PUT && path.starts_with("/agent/v1/closures/") {
                let bytes = body.read_to_end(u64::MAX).await.unwrap();
                let mut state = state.lock().unwrap();
                if std::mem::take(&mut state.refuse_next_store) {
                    return answer(503, Vec::new());
                }
                let digest = header("telo-closure-digest").unwrap_or_default();
                state.stored.push((header("telo-fencing-token"), digest.clone(), bytes.len()));
                let key = path.rsplit('/').next().unwrap_or_default().replace("%3A", ":");
                return answer(200, json!({ "key": key, "digest": digest, "stored": true }).to_string().into_bytes());
            }
            answer(404, Vec::new())
        }
    };
    tokio::spawn(serve_http(Listener::Tcp(listener), ServerOptions::default(), handler, std::future::pending()));
    address
}

/// What `telo deploy prepare` does in a scenario: a shell script, `{tree}` the directory it prepares into.
pub(crate) struct Scenario {
    pub(crate) script: String,
    /// A result uploaded before `pack` does.
    pub(crate) forged: Option<Forged>,
}

/// A result sent from the preparation's pod beside `pack`'s: by `prepare`, which has no token, or with the token,
/// as a `stage` or `pack` that ran something else would.
pub(crate) struct Forged {
    pub(crate) body: Vec<u8>,
    pub(crate) with_token: bool,
    /// The status the relay answered it.
    pub(crate) answered: Arc<Mutex<Option<u16>>>,
}

/// The token the agent gave a Job, from the Secret of its name.
fn token_of(fake: &FakeCluster, job: &str) -> Option<String> {
    let secret = fake.object(&Resource::secrets(), Some(NAMESPACE), job)?;
    let token = STANDARD.decode(secret["data"]["token"].as_str()?).ok()?;
    String::from_utf8(token).ok()
}

fn status_of(name: &str, list: &str, code: u8, message: &str) -> Value {
    json!({ "phase": "Failed", list: [{ "name": name, "state": { "terminated": { "exitCode": code, "message": message } } }] })
}

/// The cluster's part: each Job of the agent's image becomes a pod at 127.0.0.1, whose steps run here.
pub(crate) async fn kubelet(fake: Rc<FakeCluster>, scenario: Scenario, program: std::path::PathBuf) {
    let mut seen = BTreeSet::new();
    loop {
        for name in fake.names(&Resource::jobs(), Some(NAMESPACE)) {
            let Some(job) = fake.object(&Resource::jobs(), Some(NAMESPACE), &name) else { continue };
            let template = &job["spec"]["template"];
            let uid = job["metadata"]["uid"].as_str().unwrap_or_default().to_owned();
            if template["spec"]["containers"][0]["image"] != AGENT_IMAGE || !seen.insert(uid) {
                continue;
            }
            let pod = format!("{name}-pod");
            let made = json!({
                "metadata": { "name": pod, "labels": template["metadata"]["labels"] },
                "status": { "phase": "Running", "podIP": "127.0.0.1" },
            });
            fake.put(&Resource::pods(), Some(NAMESPACE), made);
            let arguments: Vec<String> = template["spec"]["initContainers"][0]["args"]
                .as_array()
                .unwrap()
                .iter()
                .map(|argument| argument.as_str().unwrap().to_owned())
                .collect();
            let after =
                |flag: &str| arguments.iter().position(|argument| argument == flag).map(|at| arguments[at + 1].clone());
            let relay = template["spec"]["containers"][0]["args"][4].as_str().unwrap().to_owned();
            let archive = after("--archive").map(|digest| StagedArchive {
                path: after("--path").unwrap(),
                digest,
                source_entry: after("--source"),
            });
            let build = template["spec"]["containers"][0]["args"]
                .as_array()
                .unwrap()
                .iter()
                .any(|argument| argument == "--build");
            let work = tempfile::tempdir().unwrap();
            let set = |status: Value| fake.edit(&Resource::pods(), Some(NAMESPACE), &pod, |pod| pod["status"] = status);
            // The pod starts once the Secret it mounts is there.
            let token = loop {
                match token_of(&fake, &name) {
                    Some(token) => break token,
                    None => sleep(Duration::from_millis(20)).await,
                }
            };
            if let Err(error) = stage(work.path(), &program, &relay, archive, &token).await {
                set(status_of("stage", "initContainerStatuses", error.status(), &error.to_string()));
                continue;
            }
            let tree = work.path().join(TREE).display().to_string();
            let script = scenario.script.replace("{tree}", &tree);
            run_prepare(&work.path().join("out"), &["/bin/sh".into(), "-c".into(), script]).await.unwrap();
            if let Some(forged) = &scenario.forged {
                let mut request = Request::builder()
                    .method(Method::PUT)
                    .uri(format!("http://{relay}{}", super::super::cluster_relay::RESULT_PATH));
                if forged.with_token {
                    request = request.header("authorization", format!("Bearer {token}"));
                }
                let request = request.body(Body::from(forged.body.clone())).unwrap();
                let sent = HttpClient::tcp(None, EgressPolicy::open()).send(request, Default::default()).await;
                *forged.answered.lock().unwrap() = sent.ok().map(|answer| answer.status().as_u16());
            }
            match pack(work.path(), &relay, &token, build).await {
                Ok(()) => set(json!({ "phase": "Succeeded" })),
                Err(error) => set(status_of("pack", "containerStatuses", error.status(), &error.to_string())),
            }
        }
        sleep(Duration::from_millis(20)).await;
    }
}

struct World {
    fake: Rc<FakeCluster>,
    preparer: Preparer,
    control_plane: Arc<Mutex<ControlPlaneState>>,
    address: String,
    program: tempfile::NamedTempFile,
    _store: tempfile::TempDir,
}

async fn world() -> World {
    let fake = Rc::new(FakeCluster::start().await);
    fake.put(&Resource::namespaces(), None, json!({ "metadata": { "name": NAMESPACE } }));
    let directory = tempfile::tempdir().unwrap();
    let store = Rc::new(started(directory.path()).await);
    let state = Arc::new(Mutex::new(ControlPlaneState::default()));
    let address = control_plane(Arc::clone(&state)).await;
    let onward = Onward {
        http: HttpClient::tcp(None, EgressPolicy::open()),
        origin: address.clone(),
        authorization: AUTHORIZATION.into(),
    };
    let admission = Arc::new(Admission::default());
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(super::super::cluster_relay::serve(listener, Arc::clone(&admission), Arc::new(onward)));
    let settings = Settings { own_image: Some(AGENT_IMAGE.into()), ..Settings::default() };
    let preparer = Preparer {
        cluster: fake.cluster(),
        settings,
        machine: "m1".into(),
        relay: RelayAddress { address: "127.0.0.1".parse().unwrap(), port, target_port: port },
        admission,
        store,
        control_plane: address.clone(),
        bindings: super::super::bindings::Bindings::new(
            fake.cluster(),
            super::super::bindings::Subject { namespace: "telo-agent".into(), name: "telo-agent".into() },
            "telo-agent-namespace",
            Some("m1"),
            |name| name == NAMESPACE,
        ),
    };
    let program = tempfile::NamedTempFile::new().unwrap();
    World { fake, preparer, control_plane: state, address, program, _store: directory }
}

fn application_archive() -> (Vec<u8>, String) {
    let module =
        ArchiveModule { path: "app/telo.yaml".into(), name: "Shop".into(), kind: ArchiveModuleKind::Application };
    let index = ArchiveIndex {
        built_by: "0.150.0".into(),
        application: ArchiveApplication { name: "Shop".into(), version: None },
        entry: "app/telo.yaml".into(),
        modules: vec![module],
    };
    let content = "kind: Telo.Application\n";
    let file =
        ArchiveInput::File(ArchiveFile { path: "app/telo.yaml".into(), executable: false, size: content.len() as u64 });
    let options = PackOptions { files: vec![file], index: Some(index), links: false, bounds: None };
    let mut bytes = Vec::new();
    let packed = pack_archive::<Sha2Sha256, _>(options, |_: &ArchiveFile| Ok(content.as_bytes()), &mut bytes).unwrap();
    (bytes, packed.digest)
}

pub(crate) fn item(version: PreparedVersion, entry: &str) -> PresentPreparation {
    let digest = format!("sha256:{}", "a".repeat(64));
    PresentPreparation {
        id: format!("prp_{}", "1".repeat(22)),
        generation: 1,
        key: digest.clone(),
        fencing_token: 7,
        version,
        runtime: Runtime {
            telo: "0.150.0".into(),
            kernel: "node".into(),
            artifacts: vec![RuntimeArtifact::Image(ImageArtifact { reference: "a/b:c".into(), digest })],
        },
        platform: ClosurePlatform {
            os: "linux".into(),
            arch: "amd64".into(),
            libc: Some("gnu".into()),
            abi: "node-24".into(),
        },
        contract: 1,
        entry: entry.into(),
    }
}

/// A script that prepares a closure of `entry` and says it is good.
pub(crate) fn preparing(entry: &str, more: &str) -> String {
    let contract = json!({ "format": 1, "entry": entry, "application": { "name": "Shop" }, "inputs": {}, "needs": {} });
    format!("printf '%s' '{contract}' > {{tree}}/closure.json && {more} printf '%s' '{{\"contract\":1,\"ok\":true}}'")
}

const BOUNDS: Bounds = Bounds { within: Duration::from_secs(60), memory_mib: 512, cpu_millicores: 500 };

async fn prepared(world: &World, item: &PresentPreparation, scenario: Scenario) -> Result<Made, PreparationFailure> {
    let kubelet = kubelet(Rc::clone(&world.fake), scenario, world.program.path().to_owned());
    let control_plane = ControlPlane::new(&world.address, "agt_1", "s", HttpClient::tcp(None, EgressPolicy::open()));
    tokio::select! {
        made = world.preparer.prepare(item, "registry.example.com/telo@sha256:2", BOUNDS, &control_plane) => made,
        () = kubelet => unreachable!(),
    }
}

fn detail(failure: &PreparationFailure) -> String {
    failure.outcome.detail.clone().unwrap_or_default()
}

#[tokio::test]
async fn an_archive_version_is_staged_prepared_stored_and_sent_from_the_store() {
    tokio::task::LocalSet::new()
        .run_until(async {
            let world = world().await;
            let (bytes, digest) = application_archive();
            world.control_plane.lock().unwrap().archive = bytes;
            let item = item(PreparedVersion::Archive(ArchiveVersion { digest }), "app/telo.yaml");
            let scenario =
                Scenario { script: preparing("app/telo.yaml", "test -f {tree}/app/telo.yaml &&"), forged: None };
            let made = prepared(&world, &item, scenario).await.unwrap_or_else(|failure| panic!("{}", detail(&failure)));
            assert_eq!(made.end.code, 0);
            let closure = made.closure.unwrap();
            assert_eq!(closure.contract.entry, "app/telo.yaml");
            assert_eq!(world.preparer.store.digests().await.unwrap(), [closure.digest.clone()]);
            // The Job carries no account token and runs restricted; it is gone once the result is had.
            let job = world.preparer.job(&item, "registry.example.com/telo@sha256:2", BOUNDS).unwrap();
            let pod = &job["spec"]["template"]["spec"];
            assert_eq!(
                (pod["automountServiceAccountToken"].as_bool(), job["spec"]["backoffLimit"].as_u64()),
                (Some(false), Some(0))
            );
            assert_eq!(job["spec"]["activeDeadlineSeconds"], 60);
            assert!(world.fake.names(&Resource::jobs(), Some(NAMESPACE)).is_empty());
            // Sent from the store, again after a refusal, with the fencing token.
            world.control_plane.lock().unwrap().refuse_next_store = true;
            let control_plane =
                ControlPlane::new(&world.address, "agt_1", "s", HttpClient::tcp(None, EgressPolicy::open()));
            let stored = upload(&world.preparer.store, &control_plane, &item, &closure)
                .await
                .unwrap_or_else(|failure| panic!("{}", detail(&failure)));
            assert_eq!(
                (stored.digest.as_str(), stored.bytes),
                (closure.digest.as_str(), closure.unpacked.compressed_bytes)
            );
            let sent = world.control_plane.lock().unwrap().stored.clone();
            assert_eq!(
                sent,
                [(Some("7".to_owned()), closure.digest.clone(), closure.unpacked.compressed_bytes as usize)]
            );
        })
        .await;
}

const ENTRY: &str = "src/apps/shop/telo.yaml";

/// A source archive of the entry and a `package.json` below `src/`: its digest and bytes.
fn source_archive() -> (String, Vec<u8>) {
    use aws_lc_rs::digest::{digest, SHA256};
    use telorun_application_archive::{to_hex, Gzip};
    let hex = |bytes: &[u8]| to_hex(digest(&SHA256, bytes).as_ref());
    let files = [(ENTRY, "kind: Telo.Application\n"), ("src/package.json", "{}\n")];
    let index = format!("{{\n  \"format\": 1,\n  \"entry\": \"{ENTRY}\"\n}}\n");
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
    (format!("sha256:{}", hex(listing.as_bytes())), bytes)
}

/// A script that builds: the archive at `file` is what `telo deploy build` wrote, said to be `digest`.
fn building(file: &std::path::Path, digest: &str) -> String {
    let archive = json!({ "file": "/telo/out/shop.tar.gz", "digest": digest });
    let document = json!({ "contract": 2, "ok": true, "archive": archive });
    let found = format!("test -f {{tree}}/source/{ENTRY} && mkdir -p {{tree}}/out");
    format!("{found} && cp {} {{tree}}/out/shop.tar.gz && printf '%s' '{document}'", file.display())
}

#[tokio::test]
async fn a_source_is_staged_built_and_its_archive_is_verified_and_streamed_to_the_control_plane() {
    tokio::task::LocalSet::new()
        .run_until(async {
            let world = world().await;
            let (digest, bytes) = source_archive();
            world.control_plane.lock().unwrap().archive = bytes;
            let (built_bytes, built) = application_archive();
            let file = tempfile::NamedTempFile::new().unwrap();
            std::fs::write(file.path(), &built_bytes).unwrap();
            let mut item = item(PreparedVersion::Source(SourceVersion { digest }), ENTRY);
            item.contract = 2;
            let made = prepared(&world, &item, Scenario { script: building(file.path(), &built), forged: None }).await;
            let made = made.unwrap_or_else(|failure| panic!("{}", detail(&failure)));
            let stored = made.built.unwrap();
            assert_eq!((stored.digest.as_str(), made.closure.is_none()), (built.as_str(), true));
            // Nothing went to the closure store; the archive went to the control plane under the fencing token.
            assert!(world.preparer.store.digests().await.unwrap().is_empty());
            let sent = world.control_plane.lock().unwrap().stored.clone();
            assert_eq!(sent, [(Some("7".to_owned()), built.clone(), built_bytes.len())]);
            let job = world.preparer.job(&item, "registry.example.com/telo@sha256:2", BOUNDS).unwrap();
            let pod = &job["spec"]["template"]["spec"];
            let build = &pod["initContainers"][1];
            assert_eq!(build["name"], "build");
            let args = build["args"].as_array().unwrap();
            assert!(args.iter().any(|argument| argument == "build") && args.iter().any(|argument| argument == "2"));
            let root = args.iter().position(|argument| argument == "--root").expect("a source build is given its root");
            assert_eq!(args[root + 1], format!("{CLOSURE_ROOT}/source/src"));
            assert!(pod["containers"][0]["args"].as_array().unwrap().iter().any(|argument| argument == "--build"));
            let mirror = build["env"].as_array().unwrap().iter().find(|var| var["name"] == "TELO_SOURCE_MIRROR");
            assert_eq!(mirror.unwrap()["value"], format!("http://{}/sources", world.preparer.relay.authority()));
        })
        .await;
}

#[tokio::test]
async fn a_built_archive_that_is_not_the_digest_its_document_says_is_refused() {
    tokio::task::LocalSet::new()
        .run_until(async {
            let world = world().await;
            let (digest, bytes) = source_archive();
            world.control_plane.lock().unwrap().archive = bytes;
            let (built_bytes, _) = application_archive();
            let file = tempfile::NamedTempFile::new().unwrap();
            std::fs::write(file.path(), &built_bytes).unwrap();
            let mut item = item(PreparedVersion::Source(SourceVersion { digest }), ENTRY);
            item.contract = 2;
            let wrong = format!("sha256:{}", "e".repeat(64));
            let refused = prepared(&world, &item, Scenario { script: building(file.path(), &wrong), forged: None }).await;
            let refused = refused.err().unwrap();
            assert!(!refused.again);
            // The control plane holds the bytes to the digest it is told as well, so what it was sent is its to refuse.
            assert!(detail(&refused).contains("the archive it made"), "{}", detail(&refused));
        })
        .await;
}

#[tokio::test]
async fn an_oci_version_is_prepared_and_a_job_of_another_image_is_replaced_not_adopted() {
    tokio::task::LocalSet::new()
        .run_until(async {
            let world = world().await;
            let oci = OciVersion { r#ref: "registry.example.com/acme/shop".into(), digest: format!("sha256:{}", "b".repeat(64)), pin: format!("sha256-{}", "c".repeat(64)) };
            let item = item(PreparedVersion::Oci(oci), "telo.yaml");
            let name = job_name(&item.id);
            let stale = json!({ "metadata": { "name": name }, "spec": { "template": { "spec": { "containers": [{ "name": "pack", "image": "old@sha256:0" }] } } } });
            world.fake.put(&Resource::jobs(), Some(NAMESPACE), stale);
            let made = prepared(&world, &item, Scenario { script: preparing("telo.yaml", ""), forged: None }).await;
            let made = made.unwrap_or_else(|failure| panic!("{}", detail(&failure)));
            assert!(made.closure.is_some());
            let removed = format!("DELETE /apis/batch/v1/namespaces/{NAMESPACE}/jobs/{name}");
            assert!(world.fake.writes().contains(&removed));
            let job = world.preparer.job(&item, "registry.example.com/telo@sha256:2", BOUNDS).unwrap();
            let pod = &job["spec"]["template"]["spec"];
            let stage = &pod["initContainers"][0]["args"];
            assert_eq!(
                stage,
                &json!(["stage", "--work", "/work", "--relay", world.preparer.relay.authority(), "--token-file", TOKEN_FILE])
            );
            // The token is mounted into stage and pack, never into prepare, which runs what the application brought.
            let mounts = |container: &Value| container["volumeMounts"].as_array().unwrap().iter().any(|mount| mount["name"] == "token");
            assert_eq!(
                (mounts(&pod["initContainers"][0]), mounts(&pod["initContainers"][1]), mounts(&pod["containers"][0])),
                (true, false, true)
            );
            assert_eq!(pod["volumes"][2]["secret"]["secretName"], job["metadata"]["name"]);
        })
        .await;
}

#[tokio::test]
async fn a_failing_check_reports_its_document_with_no_log_read() {
    tokio::task::LocalSet::new()
        .run_until(async {
            let world = world().await;
            let oci = OciVersion { r#ref: "registry.example.com/acme/shop".into(), digest: format!("sha256:{}", "b".repeat(64)), pin: format!("sha256-{}", "c".repeat(64)) };
            let item = item(PreparedVersion::Oci(oci), "telo.yaml");
            let document = r#"{"contract":1,"ok":false,"diagnostics":[{"severity":"error","code":"SCHEMA_VIOLATION","message":"bad field"}]}"#;
            let script = format!("printf '%s' '{document}'; echo checking >&2; exit 1");
            let made = prepared(&world, &item, Scenario { script, forged: None }).await;
            let made = made.unwrap_or_else(|failure| panic!("{}", detail(&failure)));
            assert_eq!((made.end.code, made.end.progress.as_str()), (1, "checking\n"));
            assert_eq!(made.end.document, document.as_bytes());
            assert!(made.closure.is_none());
            assert!(world.fake.requests().iter().all(|request| !request.ends_with("/log")));
        })
        .await;
}

#[tokio::test]
async fn a_tree_holding_a_link_out_is_refused() {
    tokio::task::LocalSet::new()
        .run_until(async {
            let world = world().await;
            let oci = OciVersion {
                r#ref: "registry.example.com/acme/shop".into(),
                digest: format!("sha256:{}", "b".repeat(64)),
                pin: format!("sha256-{}", "c".repeat(64)),
            };
            let item = item(PreparedVersion::Oci(oci), "telo.yaml");
            let script = preparing("telo.yaml", "ln -s ../../etc {tree}/escape &&");
            let refused = prepared(&world, &item, Scenario { script, forged: None }).await.err().unwrap();
            assert!(!refused.again);
            assert!(detail(&refused).contains("its tree cannot be packed"), "{}", detail(&refused));
            assert!(world.preparer.store.digests().await.unwrap().is_empty());
        })
        .await;
}

fn forged(head: &ResultHead, rest: &[u8]) -> Vec<u8> {
    let mut body = format!("{RESULT_FRAMING}\n{}\n", serde_json::to_string(head).unwrap()).into_bytes();
    body.extend_from_slice(rest);
    body
}

#[tokio::test]
async fn a_result_without_the_preparations_token_is_refused_and_one_with_it_is_judged_like_any_other() {
    tokio::task::LocalSet::new()
        .run_until(async {
            let oci = OciVersion {
                r#ref: "registry.example.com/acme/shop".into(),
                digest: format!("sha256:{}", "b".repeat(64)),
                pin: format!("sha256-{}", "c".repeat(64)),
            };
            let item = item(PreparedVersion::Oci(oci), "telo.yaml");
            let ok = br#"{"contract":1,"ok":true}"#;
            let ended = Ended { code: Some(0), signal: None, document_cut: false };
            let (bytes, _) = closure(&[("closure.json", "{}")]);
            let (_, claimed) = closure(&[("closure.json", "[]")]);
            let mut document_and_archive = ok.to_vec();
            document_and_archive.extend_from_slice(&bytes);
            let another = ResultHead {
                ended: ended.clone(),
                document_bytes: ok.len() as u64,
                progress_bytes: 0,
                archive: Some(ArchiveHead { digest: claimed, bytes: bytes.len() as u64 }),
                refused: None,
            };
            let oversized = ResultHead {
                archive: Some(ArchiveHead { digest: format!("sha256:{}", "d".repeat(64)), bytes: CLOSURE_BYTES + 1 }),
                ..another.clone()
            };
            // `prepare` has no token: what it uploads is refused, and `pack`'s result is the one had.
            let unsigned = world().await;
            let answered = Arc::new(Mutex::new(None));
            let sent = Forged { body: forged(&another, &document_and_archive), with_token: false, answered: Arc::clone(&answered) };
            let scenario = Scenario { script: preparing("telo.yaml", ""), forged: Some(sent) };
            let made = prepared(&unsigned, &item, scenario).await.unwrap_or_else(|failure| panic!("{}", detail(&failure)));
            assert_eq!(*answered.lock().unwrap(), Some(403));
            assert!(made.closure.is_some());
            for (head, rest, why) in [
                (another, document_and_archive.clone(), "the closure it made"),
                (oversized, ok.to_vec(), "larger than"),
            ] {
                let signed = world().await;
                let answered = Arc::new(Mutex::new(None));
                let sent = Forged { body: forged(&head, &rest), with_token: true, answered };
                let scenario = Scenario { script: preparing("telo.yaml", ""), forged: Some(sent) };
                let refused = prepared(&signed, &item, scenario).await.err().unwrap();
                assert!(detail(&refused).contains(why), "{}", detail(&refused));
                assert!(signed.preparer.store.digests().await.unwrap().is_empty());
            }
        })
        .await;
}

#[tokio::test]
async fn an_agent_adopting_a_running_job_reads_its_token_back() {
    tokio::task::LocalSet::new()
        .run_until(async {
            let world = world().await;
            let oci = OciVersion {
                r#ref: "registry.example.com/acme/shop".into(),
                digest: format!("sha256:{}", "b".repeat(64)),
                pin: format!("sha256-{}", "c".repeat(64)),
            };
            let item = item(PreparedVersion::Oci(oci), "telo.yaml");
            let name = job_name(&item.id);
            // What the agent before made: the Job and its token Secret, owned by it.
            let job = world.preparer.job(&item, "registry.example.com/telo@sha256:2", BOUNDS).unwrap();
            world.fake.put(&Resource::jobs(), Some(NAMESPACE), job);
            let uid = world.fake.object(&Resource::jobs(), Some(NAMESPACE), &name).unwrap()["metadata"]["uid"].clone();
            let secret = json!({
                "metadata": { "name": name, "ownerReferences": [{ "apiVersion": "batch/v1", "kind": "Job", "name": name, "uid": uid }] },
                "data": { "token": STANDARD.encode("kept-token") },
            });
            world.fake.put(&Resource::secrets(), Some(NAMESPACE), secret);
            let made = prepared(&world, &item, Scenario { script: preparing("telo.yaml", ""), forged: None }).await;
            assert!(made.unwrap_or_else(|failure| panic!("{}", detail(&failure))).closure.is_some());
            let created = format!("POST /apis/batch/v1/namespaces/{NAMESPACE}/jobs");
            let made_secret = format!("POST /api/v1/namespaces/{NAMESPACE}/secrets");
            let writes = world.fake.writes();
            assert!(!writes.contains(&created) && !writes.contains(&made_secret), "{writes:?}");
        })
        .await;
}

#[tokio::test]
async fn an_application_archive_that_is_not_its_digest_refuses_the_preparation_naming_why() {
    tokio::task::LocalSet::new()
        .run_until(async {
            let world = world().await;
            let (bytes, _) = application_archive();
            world.control_plane.lock().unwrap().archive = bytes;
            let item = item(
                PreparedVersion::Archive(ArchiveVersion { digest: format!("sha256:{}", "e".repeat(64)) }),
                "app/telo.yaml",
            );
            let refused = prepared(&world, &item, Scenario { script: preparing("app/telo.yaml", ""), forged: None })
                .await
                .err()
                .unwrap();
            assert!(!refused.again);
            assert!(
                detail(&refused).starts_with("its stage ended with status 1: its application archive is refused"),
                "{}",
                detail(&refused)
            );
        })
        .await;
}

#[test]
fn a_pod_that_ended_without_a_result_is_judged_by_its_status_alone() {
    let late = || refused("late");
    let oom = json!({ "status": { "phase": "Failed", "initContainerStatuses": [
        { "name": "stage", "state": { "terminated": { "exitCode": 0 } } },
        { "name": "prepare", "state": { "terminated": { "exitCode": 137, "reason": "OOMKilled" } } },
    ] } });
    let made = ended(&oom, &late).unwrap_or_else(|failure| panic!("{}", detail(&failure)));
    assert!(made.end.out_of_memory && made.closure.is_none());
    let deadline = json!({ "status": { "phase": "Failed", "reason": "DeadlineExceeded" } });
    assert_eq!(detail(&ended(&deadline, &late).err().unwrap()), "late");
    let unreached = json!({ "status": { "phase": "Failed", "initContainerStatuses": [
        { "name": "stage", "state": { "terminated": { "exitCode": 75, "message": "the relay is not reached" } } },
    ] } });
    let again = ended(&unreached, &late).err().unwrap();
    assert!(again.again && detail(&again).ends_with("the relay is not reached"), "{}", detail(&again));
}
