//! What others publish, read through the control plane.

mod support;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use aws_lc_rs::digest::{digest, SHA256};
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use serde_json::{json, Value};
use support::{enrolled_agent, eventually, text, Answer, Fake, Running};
use telo_control_plane::mirror::cache::{replace, taken, Described, EntryRow, Upstream};
use telo_agent_protocol::fake_agent::FakeAgentOptions;
use telorun_http_transport::http::{HeaderMap, Method};
use telorun_http_transport::{Body, Deadlines, EgressPolicy, HttpClient, Request};

struct Read {
    status: u16,
    headers: HeaderMap,
    bytes: Vec<u8>,
}

/// What a reader with a credential is answered; a body that is cut off is no bytes.
async fn read(method: Method, url: &str, authorization: Option<&str>, range: Option<&str>) -> Read {
    let mut request = Request::builder().method(method).uri(url);
    if let Some(value) = authorization {
        request = request.header("authorization", value);
    }
    if let Some(value) = range {
        request = request.header("range", value);
    }
    let http = HttpClient::tcp(None, EgressPolicy::open());
    let answer = http.send(request.body(Body::empty()).unwrap(), Deadlines::default()).await.unwrap();
    let (head, body) = answer.into_parts();
    let bytes = body.read_to_end(1 << 26).await.map(|bytes| bytes.to_vec()).unwrap_or_default();
    Read { status: head.status.as_u16(), headers: head.headers, bytes }
}

fn sha256(bytes: &[u8]) -> String {
    format!("sha256:{}", telo_control_plane::random::hex(digest(&SHA256, bytes).as_ref()))
}

const LAYER: &[u8] = b"the bytes of a layer";
const MEDIA: &str = "application/vnd.oci.image.manifest.v1+json";

fn document() -> Vec<u8> {
    json!({ "schemaVersion": 2, "mediaType": MEDIA, "layers": [{ "mediaType": "x", "digest": sha256(LAYER), "size": LAYER.len() }] })
        .to_string()
        .into_bytes()
}

/// One repository, `acme/shop`, with a tag, a manifest and a layer; another layer whose bytes are wrong.
fn registry(_: &str, target: &str, _: &str) -> Answer {
    let of = |kind: &str, what: &str| target == format!("/v2/acme/shop/{kind}/{what}");
    let manifest = document();
    if of("manifests", "1.0.0") || of("manifests", &sha256(&manifest)) {
        return (200, vec![("content-type", MEDIA.into()), ("docker-content-digest", sha256(&manifest))], manifest);
    }
    if of("blobs", &sha256(LAYER)) {
        return (200, vec![], LAYER.to_vec());
    }
    if of("blobs", &sha256(b"other")) {
        return (200, vec![], LAYER.to_vec());
    }
    if target.starts_with("/v2/acme/shop/tags/list") {
        return (
            200,
            vec![("content-type", "application/json".into())],
            br#"{"name":"acme/shop","tags":["1.0.0"]}"#.to_vec(),
        );
    }
    (404, vec![], b"{}".to_vec())
}

#[tokio::test]
async fn a_registry_s_content_is_fetched_once_and_served_without_it() {
    let running = Running::sqlite().await;
    let admin = running.admin().await;
    let agent = enrolled_agent(&admin, "eu-1", FakeAgentOptions::default()).await;
    let credential = agent.authorization();
    let server = Fake::start(registry).await;
    let port = server.port;
    let url = |what: &str| format!("{}/v2/acme/shop/{what}?ns=127.0.0.1:{port}", running.address);
    let get = |what: String| {
        let (url, credential) = (url(&what), credential.clone());
        async move { read(Method::GET, &url, Some(&credential), None).await }
    };
    let layer = format!("blobs/{}", sha256(LAYER));
    assert_eq!(get(layer.clone()).await.bytes, LAYER);
    let manifest = get("manifests/1.0.0".into()).await;
    assert_eq!((manifest.status, &manifest.bytes), (200, &document()));
    assert_eq!(manifest.headers["docker-content-digest"], sha256(&document()).as_str());
    assert_eq!(manifest.headers["content-type"], MEDIA);
    assert_eq!(get("tags/list".into()).await.bytes, br#"{"name":"acme/shop","tags":["1.0.0"]}"#);
    // Bytes that are not what they are asked by are handed to nobody whole.
    assert!(get(format!("blobs/{}", sha256(b"other"))).await.bytes.is_empty());
    assert_eq!(get("manifests/2.0.0".into()).await.status, 404);
    eventually("the layer is kept", || {
        let host = running.host.clone();
        async move {
            let held: Result<bool, telo_control_plane::error::Failure> = telo_control_plane::in_read!(&host.store, tx => {
                tx.exists("SELECT 1 AS found FROM mirror_entries WHERE name LIKE ?", telo_control_plane::values!["%/blobs/%"]).await
            });
            held.unwrap()
        }
    })
    .await;
    let asked = server.requests();
    assert_eq!(get(layer.clone()).await.bytes, LAYER);
    assert_eq!(get(format!("manifests/{}", sha256(&document()))).await.bytes, document());
    assert_eq!(server.requests(), asked, "what is held is not asked for again");

    // The registry is gone: all that was fetched is still there, and so is what a tag named.
    drop(server);
    assert_eq!(get("manifests/1.0.0".into()).await.bytes, document());
    assert_eq!(get("tags/list".into()).await.status, 200);
    let part = read(Method::GET, &url(&layer), Some(&credential), Some("bytes=4-8")).await;
    assert_eq!((part.status, &part.bytes[..]), (206, &LAYER[4..9]));
    let head = read(Method::HEAD, &url(&layer), Some(&credential), None).await;
    assert_eq!((head.status, head.headers["content-length"].to_str().unwrap()), (200, "20"));
    let unknown = get(format!("blobs/{}", sha256(b"never"))).await;
    assert_eq!(unknown.status, 502);
    // What was wrong was never kept.
    assert_eq!(get(format!("blobs/{}", sha256(b"other"))).await.status, 502);
}

#[tokio::test]
async fn who_reads_the_mirror_is_whom_this_control_plane_knows() {
    let running = Running::sqlite().await;
    let admin = running.admin().await;
    let agent = enrolled_agent(&admin, "eu-1", FakeAgentOptions::default()).await;
    let server = Fake::start(registry).await;
    let base = &running.address;
    let status = |url: String, authorization: Option<String>| async move {
        read(Method::GET, &url, authorization.as_deref(), None).await.status
    };
    let target = text(&admin.post("targets", json!({ "name": "eu-2" })).await.ok(), "id");
    let enrolling = text(&admin.post(&format!("targets/{target}/enrollments"), json!({})).await.ok(), "token");
    let made = admin.post("tokens", json!({ "name": "ci", "role": "viewer" })).await.ok();
    let revoked = admin.post("tokens", json!({ "name": "gone", "role": "viewer" })).await.ok();
    admin.delete(&format!("tokens/{}", text(&revoked["record"], "id"))).await.ok();
    let basic = |user: &str, password: &str| format!("Basic {}", STANDARD.encode(format!("{user}:{password}")));
    let (enrolled, token) = (basic("token", &enrolling), basic("token", &text(&made, "token")));
    let (anyone, unnamed) = (basic("ci", &text(&made, "token")), basic("", &text(&made, "token")));
    let (revoked, agent_id) = (basic("token", &text(&revoked, "token")), agent.agent_id().to_owned());
    let bearer = format!("Bearer {}", text(&made, "token"));
    let (agent, enrolling) = (agent.authorization(), format!("Bearer {enrolling}"));
    let file = format!("{base}/v2/acme/shop/manifests/1.0.0?ns=127.0.0.1:{}", server.port);
    let source = format!("{base}/sources?url=http://127.0.0.1:{}/v2/acme/shop/tags/list", server.port);
    for (authorization, own, any) in [
        (None, 401, 401),
        (Some("Bearer telo_pat_x".to_owned()), 401, 401),
        (Some("Basic eDp5".to_owned()), 401, 401),
        (Some(agent.clone()), 200, 200),
        (Some(enrolling), 200, 404),
        (Some(bearer), 200, 404),
        // A token is the password under any user name but an agent's, and none at all.
        (Some(enrolled), 200, 404),
        (Some(token), 200, 404),
        (Some(anyone), 200, 404),
        (Some(unnamed), 401, 401),
        (Some(revoked), 401, 401),
        (Some(basic(&agent_id, &text(&made, "token"))), 401, 401),
    ] {
        assert_eq!(status(format!("{base}/v2/"), authorization.clone()).await, own, "{authorization:?}");
        assert_eq!(status(file.clone(), authorization.clone()).await, any, "{authorization:?}");
        assert_eq!(status(source.clone(), authorization.clone()).await, any, "{authorization:?}");
    }
    // No registry is guessed, and nothing is written.
    assert_eq!(status(format!("{base}/v2/acme/shop/manifests/1.0.0"), Some(agent.clone())).await, 404);
    let upload = format!("{base}/v2/acme/shop/blobs/uploads/?ns=127.0.0.1:{}", server.port);
    assert_eq!(read(Method::POST, &upload, Some(&agent), None).await.status, 404);
    // Nothing but loopback is reachable from a test, as nothing but the network's own is in service.
    let elsewhere = format!("{base}/v2/acme/shop/manifests/1.0.0?ns=192.0.2.1");
    assert_eq!(status(elsewhere, Some(agent)).await, 502);
}

#[tokio::test]
async fn a_source_is_asked_again_and_served_where_it_cannot_be() {
    let running = Running::sqlite().await;
    let admin = running.admin().await;
    let credential = enrolled_agent(&admin, "eu-1", FakeAgentOptions::default()).await.authorization();
    let broken = Arc::new(AtomicBool::new(false));
    let failing = Arc::clone(&broken);
    let server = Fake::start(move |_, target, headers| match target {
        _ if failing.load(Ordering::SeqCst) => (500, vec![], vec![]),
        "/moved" => (302, vec![("location", "/file.tar.gz?x=1".into())], vec![]),
        "/credentialed" => (302, vec![("location", "http://me:secret@127.0.0.1/".into())], vec![]),
        "/around" => (302, vec![("location", "/around".into())], vec![]),
        "/file.tar.gz?x=1" if headers.contains("if-none-match: \"one\"") => (304, vec![], vec![]),
        "/file.tar.gz?x=1" => {
            (200, vec![("etag", "\"one\"".into()), ("content-type", "application/gzip".into())], LAYER.to_vec())
        }
        _ => (404, vec![], vec![]),
    })
    .await;
    let port = server.port;
    let get = |path: &str| {
        let query: String =
            url::form_urlencoded::byte_serialize(format!("http://127.0.0.1:{port}{path}").as_bytes()).collect();
        let (url, credential) = (format!("{}/sources?url={query}", running.address), credential.clone());
        async move { read(Method::GET, &url, Some(&credential), None).await }
    };
    let first = get("/moved").await;
    assert_eq!(
        (first.status, &first.bytes[..], first.headers["content-type"].to_str().unwrap()),
        (200, LAYER, "application/gzip")
    );
    // The row, not the blob: a blob is written before the row naming it commits.
    eventually("the file is kept", || {
        let host = running.host.clone();
        async move {
            let held: Result<bool, telo_control_plane::error::Failure> = telo_control_plane::in_read!(&host.store, tx => {
                tx.exists("SELECT 1 AS found FROM mirror_entries WHERE blob_key <> ''", telo_control_plane::values![]).await
            });
            held.unwrap()
        }
    })
    .await;
    // The last bytes are handed on before the entry naming them, with its etag, is recorded.
    eventually("the file is recorded with its etag", || {
        let host = running.host.clone();
        async move {
            let recorded: Result<bool, telo_control_plane::error::Failure> = telo_control_plane::in_read!(&host.store, tx => {
                tx.exists("SELECT 1 AS found FROM mirror_entries WHERE etag IS NOT NULL", telo_control_plane::values![]).await
            });
            recorded.unwrap()
        }
    })
    .await;
    // Unchanged, it is not sent again.
    assert_eq!(get("/moved").await.bytes, LAYER);
    assert!(server.asked.lock().unwrap().iter().any(|(_, _, headers)| headers.contains("if-none-match")));
    broken.store(true, Ordering::SeqCst);
    assert_eq!(get("/moved").await.bytes, LAYER);
    broken.store(false, Ordering::SeqCst);
    assert_eq!(get("/missing").await.status, 404);
    assert_eq!(get("/credentialed").await.status, 502);
    assert_eq!(get("/around").await.status, 502);
    drop(server);
    assert_eq!(get("/moved").await.bytes, LAYER);
    for refused in ["file:///etc/passwd", "http://me:x@127.0.0.1/", "nothing"] {
        let url = format!("{}/sources?url={refused}", running.address);
        let answer = read(Method::GET, &url, Some(&credential), None).await;
        let problem: Value = serde_json::from_slice(&answer.bytes).unwrap();
        assert_eq!((answer.status, &problem["errors"][0]["pointer"]), (400, &json!("/query/url")));
    }
}

#[tokio::test]
async fn a_package_of_the_default_registry_is_fetched_from_the_upstream_and_kept() {
    let server = Fake::start(|_, target, _| match target {
        "/npm/left-pad/-/left-pad-1.3.0.tgz" => (200, vec![("content-type", "application/octet-stream".into())], LAYER.to_vec()),
        _ => (404, vec![], vec![]),
    })
    .await;
    let upstream = format!("http://127.0.0.1:{}/npm", server.port);
    let variables = vec![("TELO_CONTROL_PLANE_PACKAGE_UPSTREAM", upstream)];
    let running = Running::start(support::Options { variables, ..support::Options::default() }).await.unwrap();
    let admin = running.admin().await;
    let credential = enrolled_agent(&admin, "eu-1", FakeAgentOptions::default()).await.authorization();
    let package = "https%3A%2F%2Fregistry.npmjs.org%2Fleft-pad%2F-%2Fleft-pad-1.3.0.tgz";
    let url = format!("{}/sources?url={package}", running.address);
    let first = read(Method::GET, &url, Some(&credential), None).await;
    assert_eq!((first.status, &first.bytes[..]), (200, LAYER));
    assert_eq!(server.asked.lock().unwrap()[0].1, "/npm/left-pad/-/left-pad-1.3.0.tgz");
    eventually("the package is kept", || {
        let host = running.host.clone();
        async move {
            let held: Result<bool, telo_control_plane::error::Failure> = telo_control_plane::in_read!(&host.store, tx => {
                tx.exists("SELECT 1 AS found FROM mirror_entries WHERE blob_key <> ''", telo_control_plane::values![]).await
            });
            held.unwrap()
        }
    })
    .await;
    // With the upstream gone, what was fetched once is served.
    drop(server);
    assert_eq!(read(Method::GET, &url, Some(&credential), None).await.bytes, LAYER);
}

#[tokio::test]
async fn a_package_path_cannot_leave_the_upstream() {
    let server = Fake::start(|_, _, _| (200, vec![], LAYER.to_vec())).await;
    let upstream = format!("http://127.0.0.1:{}/npm", server.port);
    let variables = vec![("TELO_CONTROL_PLANE_PACKAGE_UPSTREAM", upstream)];
    let running = Running::start(support::Options { variables, ..support::Options::default() }).await.unwrap();
    let admin = running.admin().await;
    let credential = enrolled_agent(&admin, "eu-1", FakeAgentOptions::default()).await.authorization();
    let host = format!("127.0.0.1:{}", server.port);
    let escapes = [
        format!("https%3A%2F%2Fregistry.npmjs.org%2F%2F%2F{host}%2Fadmin"),
        "https%3A%2F%2Fregistry.npmjs.org%2F%2Fevil%2Fx".to_owned(),
    ];
    for escape in escapes {
        let url = format!("{}/sources?url={escape}", running.address);
        let answer = read(Method::GET, &url, Some(&credential), None).await;
        assert_eq!(answer.status, 400, "{escape}: {}", String::from_utf8_lossy(&answer.bytes));
        let problem: Value = serde_json::from_slice(&answer.bytes).unwrap();
        assert_eq!(&problem["errors"][0]["pointer"], &json!("/query/url"), "{escape}");
    }
    assert!(server.asked.lock().unwrap().is_empty());
}

/// A module of one `telo.yaml`, as its layer is published.
fn module_layer(manifest: &[u8]) -> Vec<u8> {
    let mut tar = vec![0; 512];
    tar[..9].copy_from_slice(b"telo.yaml");
    tar[124..135].copy_from_slice(format!("{:011o}", manifest.len()).as_bytes());
    tar[156] = b'0';
    tar.extend_from_slice(manifest);
    tar.resize(512 + manifest.len().div_ceil(512) * 512 + 1024, 0);
    tar
}

#[tokio::test]
async fn a_published_application_is_resolved_once_to_its_digest_and_its_pin() {
    let manifest: &[u8] = b"kind: Telo.Application\nmetadata: { name: Shop }\n";
    let layer = module_layer(manifest);
    let document = json!({
        "schemaVersion": 2,
        "layers": [{ "mediaType": "application/vnd.telo.module.manifest.v1+tar", "digest": sha256(&layer), "size": layer.len() }],
    })
    .to_string()
    .into_bytes();
    let digest = sha256(&document);
    let blob = sha256(&layer);
    let server = Fake::start(move |_, target, _| match target.strip_prefix("/v2/acme/shop/") {
        Some("manifests/1.0.0") => (200, vec![("content-type", MEDIA.into())], document.clone()),
        Some(of) if of == format!("blobs/{blob}") => (200, vec![], layer.clone()),
        _ => (404, vec![], vec![]),
    })
    .await;
    let running = Running::sqlite().await;
    let mut of = support::Stepped::start(&running, FakeAgentOptions::default()).await;
    let reference = format!("127.0.0.1:{}/acme/shop", server.port);
    let source = json!({ "type": "oci", "ref": reference });
    let body = json!({ "name": "Published", "source": source });
    let path = format!("projects/{}/apps", of.of.project);
    of.admin.post(&path, body).await.ok();
    let found = of.admin.get("lookup?project=acme&app=published").await.ok();
    of.of.environment = text(&found["environment"], "id");
    let version =
        |version: &str| json!({ "version": { "type": "oci", "version": version }, "runtime": { "telo": "0.150.0" } });
    let made = of.operate("deployments", version("1.0.0")).await;
    let made = of.settle(&made).await;
    assert_eq!(text(&made, "status"), "healthy", "{made}");
    let pin = sha256(manifest).replace(':', "-");
    let resolved = &made["version"];
    assert_eq!((&resolved["digest"], &resolved["integrity"]), (&json!(digest), &json!(pin)));
    // What the preparer and `telo run` are given is a Telo reference, whose pin is unpadded base64url.
    let telo_pin = format!(
        "sha256-{}",
        telorun_deploy_protocol::encode_base64url(aws_lc_rs::digest::digest(&SHA256, manifest).as_ref())
    );
    let entry = &of.present().deployment.as_ref().unwrap().entry;
    assert_eq!(*entry, format!("oci://{reference}@{digest}#{telo_pin}"));
    let none = of.operate("deployments", version("2.0.0")).await;
    assert_eq!(of.settle(&none).await["error"]["code"], "import_unreachable");
    // What was resolved is not resolved again: the registry is not asked.
    let asked = server.requests();
    let again = of.operate("restart", json!({})).await;
    assert_eq!(text(&of.settle(&again).await, "status"), "healthy");
    assert_eq!(server.requests(), asked);
}

async fn held(running: &Running, name: &str, bytes: &[u8]) {
    let name = format!("ghcr.io/telorun/releases/telo/{name}/{}", sha256(bytes));
    let described = Described { name, digest: Some(sha256(bytes)), release: true, ..Described::default() };
    taken(&running.host, Upstream::Whole(Some(bytes.to_vec().into())), described, 1 << 20).await.unwrap();
}

#[tokio::test]
async fn a_release_is_read_from_the_mirror_and_used_only_where_it_verifies() {
    let running = Running::sqlite().await;
    let mut of = support::Stepped::start(&running, FakeAgentOptions::default()).await;
    // What the registry would have: one release that is genuine, one whose words were changed.
    for (version, envelope) in
        [("0.150.1", support::signed_release("0.150.1")), ("0.150.2", support::signed_release("0.150.1"))]
    {
        let document = json!({ "layers": [{ "mediaType": "x", "digest": sha256(envelope.as_bytes()), "size": 1 }] });
        let document = document.to_string().into_bytes();
        held(&running, "blobs", envelope.as_bytes()).await;
        held(&running, "manifests", &document).await;
        let name = format!("ghcr.io/telorun/releases/telo/manifests/{version}");
        let pointed: Result<(), telo_control_plane::error::Failure> = telo_control_plane::in_write!(&running.host.store, tx => {
            let row = EntryRow {
                name: name.clone(), digest: Some(sha256(&document)), media_type: None, etag: None, blob_key: String::new(),
                bytes: 0, release: true, verified: false, stored_at: tx.now, last_used_at: tx.now,
            };
            replace(&tx, &row).await
        });
        pointed.unwrap();
    }
    let shop = support::archive("Shop", b"one");
    of.admin.put_archive(&of.of.project, &shop.digest, shop.bytes).await.ok();
    let body =
        |telo: &str| json!({ "version": { "type": "archive", "digest": shop.digest }, "runtime": { "telo": telo } });
    let genuine = of.operate("deployments", body("0.150.1")).await;
    let genuine = of.settle(&genuine).await;
    assert_eq!((text(&genuine, "status"), &genuine["runtime"]["telo"]), ("healthy".into(), &json!("0.150.1")));
    for (telo, why) in [("0.150.2", "does not verify"), ("0.150.3", "could not be obtained")] {
        let made = of.operate("deployments", body(telo)).await;
        let made = of.settle(&made).await;
        assert_eq!(made["error"]["code"], "telo_release_unavailable", "{made}");
        assert!(text(&made["error"], "detail").contains(why), "{made}");
    }
}

/// A plain ustar archive, as `scripts/release-bundle.mjs` writes a bundle: regular files, mode 0644, time 0,
/// then the end marker.
fn tar(entries: &[(String, Vec<u8>)]) -> Vec<u8> {
    let mut tar = Vec::new();
    for (name, bytes) in entries {
        let mut header = [0u8; 512];
        header[..name.len()].copy_from_slice(name.as_bytes());
        header[100..108].copy_from_slice(b"0000644\0");
        header[124..136].copy_from_slice(format!("{:011o}\0", bytes.len()).as_bytes());
        header[148..156].copy_from_slice(b"        ");
        header[156] = b'0';
        header[257..263].copy_from_slice(b"ustar\0");
        let sum: u32 = header.iter().map(|byte| u32::from(*byte)).sum();
        header[148..156].copy_from_slice(format!("{sum:06o}\0 ").as_bytes());
        tar.extend_from_slice(&header);
        tar.extend_from_slice(bytes);
        tar.resize(tar.len().div_ceil(512) * 512, 0);
    }
    tar.resize(tar.len() + 1024, 0);
    tar
}

/// One platform of an image, and the index that names it, as a registry serves them.
struct Image {
    repository: &'static str,
    tag: &'static str,
    role: &'static str,
    index: Vec<u8>,
    manifest: Vec<u8>,
    config: Vec<u8>,
    layer: Vec<u8>,
    /// Platforms the release lists that no bundle holds: architecture and digest.
    elsewhere: Vec<(&'static str, String)>,
}

impl Image {
    fn of(repository: &'static str, tag: &'static str, role: &'static str) -> Self {
        let layer = format!("{repository} layer").into_bytes();
        let config = json!({ "architecture": "amd64", "os": "linux", "rootfs": { "type": "layers", "diff_ids": [] } });
        let config = config.to_string().into_bytes();
        let manifest = json!({
            "schemaVersion": 2, "mediaType": MEDIA,
            "config": { "mediaType": "application/vnd.oci.image.config.v1+json", "digest": sha256(&config), "size": config.len() },
            "layers": [{ "mediaType": "application/vnd.oci.image.layer.v1.tar+gzip", "digest": sha256(&layer), "size": layer.len() }],
        });
        let manifest = manifest.to_string().into_bytes();
        // Spaced as no serializer of the control plane writes it: what is served is the bytes kept.
        let index = serde_json::to_string_pretty(&json!({
            "schemaVersion": 2, "mediaType": "application/vnd.oci.image.index.v1+json",
            "manifests": [{ "mediaType": MEDIA, "digest": sha256(&manifest), "size": manifest.len(), "platform": { "os": "linux", "architecture": "amd64" } }],
        }))
        .unwrap()
        .into_bytes();
        Self { repository, tag, role, index, manifest, config, layer, elsewhere: Vec::new() }
    }

    /// Listed for `architecture` too, though no bundle holds it.
    fn also_for(mut self, architecture: &'static str) -> Self {
        self.elsewhere.push((architecture, sha256(architecture.as_bytes())));
        self
    }

    fn listed(&self) -> Value {
        let platform =
            |arch: &str, digest: &str| json!({ "os": "linux", "arch": arch, "libc": null, "digest": digest });
        let mut platforms = vec![platform("amd64", &sha256(&self.manifest))];
        platforms.extend(self.elsewhere.iter().map(|(arch, digest)| platform(arch, digest)));
        json!({
            "role": self.role, "repository": self.repository, "tag": self.tag, "digest": sha256(&self.index),
            "platforms": platforms,
        })
    }

    fn blobs(&self) -> [&Vec<u8>; 4] {
        [&self.index, &self.manifest, &self.config, &self.layer]
    }
}

/// A signed release as its artifact: the release envelope, the test keys envelope, one file and the files
/// it was given.
struct Release {
    envelope: String,
    keys: Vec<u8>,
    file: Vec<u8>,
    others: Vec<Vec<u8>>,
    artifact: Vec<u8>,
}

impl Release {
    fn of(product: &str, version: &str, images: &[&Image]) -> Self {
        Self::signed(product, version, images, |payload| payload)
    }

    /// With `changed` applied to the payload after it was signed.
    fn signed(product: &str, version: &str, images: &[&Image], changed: impl Fn(String) -> String) -> Self {
        Self::made(product, version, images, &[], changed)
    }

    /// With files of its own besides: name, role and bytes.
    fn with_files(product: &str, version: &str, images: &[&Image], files: &[(&str, &str, &[u8])]) -> Self {
        Self::made(product, version, images, files, |payload| payload)
    }

    fn made(
        product: &str,
        version: &str,
        images: &[&Image],
        others: &[(&str, &str, &[u8])],
        changed: impl Fn(String) -> String,
    ) -> Self {
        let file = format!("{product} {version} file").into_bytes();
        let listed = |name: &str, role: &str, bytes: &[u8]| json!({ "name": name, "role": role, "bytes": bytes.len(), "sha256": &sha256(bytes)[7..] });
        let mut files = vec![listed("notes.txt", "notes", &file)];
        files.extend(others.iter().map(|(name, role, bytes)| listed(name, role, bytes)));
        let mut payload = json!({
            "release": 1, "product": product, "version": version, "publishedAt": "2026-12-01T10:00:00Z",
            "images": images.iter().map(|image| image.listed()).collect::<Vec<_>>(),
            "files": files,
        });
        match product {
            "telo" => payload["contracts"] = json!({ "deploy": [1] }),
            _ => payload["agentGenerations"] = json!([1]),
        }
        let signed: Value = serde_json::from_str(&support::sign_release_payload(&payload.to_string())).unwrap();
        let mut envelope = signed.clone();
        let text = String::from_utf8(STANDARD.decode(base64_of(&signed["payload"])).unwrap()).unwrap();
        envelope["payload"] = json!(base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(changed(text)));
        let envelope = envelope.to_string();
        let keys = support::release_keys();
        let layer = |bytes: &[u8], title: &str| {
            json!({ "mediaType": "application/octet-stream", "digest": sha256(bytes), "size": bytes.len(),
                    "annotations": { "org.opencontainers.image.title": title } })
        };
        let mut layers = vec![
            layer(envelope.as_bytes(), "release.dsse.json"),
            layer(&keys, "release-keys.dsse.json"),
            layer(&file, "notes.txt"),
        ];
        layers.extend(others.iter().map(|(name, _, bytes)| layer(bytes, name)));
        let artifact = json!({
            "schemaVersion": 2, "mediaType": MEDIA, "artifactType": "application/vnd.telo.release.v1+json",
            "config": { "mediaType": "application/vnd.oci.empty.v1+json", "digest": sha256(b"{}"), "size": 2 },
            "layers": layers,
        });
        let others = others.iter().map(|(_, _, bytes)| bytes.to_vec()).collect();
        Self { envelope, keys, file, others, artifact: artifact.to_string().into_bytes() }
    }
}

/// Unpadded base64url as standard base64, for reading a payload back.
fn base64_of(value: &Value) -> String {
    let text = value.as_str().unwrap().replace('-', "+").replace('_', "/");
    let padding = (4 - text.len() % 4) % 4;
    format!("{text}{}", "=".repeat(padding))
}

/// The bundle of `releases` and their `images`; `altered` changes the bytes of one blob under its name.
fn bundle(images: &[&Image], releases: &[&Release], altered: Option<&[u8]>) -> Vec<u8> {
    let mut entries: Vec<(String, Vec<u8>)> = Vec::new();
    let mut put = |bytes: &[u8]| {
        let name = format!("blobs/sha256/{}", &sha256(bytes)[7..]);
        let mut held = bytes.to_vec();
        if altered == Some(bytes) {
            held[0] ^= 1;
        }
        if !entries.iter().any(|(known, _)| *known == name) {
            entries.push((name, held));
        }
    };
    let mut listed = Vec::new();
    for image in images {
        image.blobs().into_iter().for_each(|bytes| put(bytes));
        let name = format!("{}:{}", image.repository, image.tag);
        listed.push(json!({ "mediaType": MEDIA, "digest": sha256(&image.manifest), "size": image.manifest.len(),
                            "annotations": { "io.containerd.image.name": name } }));
    }
    for release in releases {
        for bytes in [&b"{}"[..], release.envelope.as_bytes(), &release.keys, &release.file, &release.artifact] {
            put(bytes);
        }
        release.others.iter().for_each(|bytes| put(bytes));
        listed.push(json!({ "mediaType": MEDIA, "digest": sha256(&release.artifact), "size": release.artifact.len(),
                            "artifactType": "application/vnd.telo.release.v1+json" }));
    }
    entries.push(("THIRD_PARTY_NOTICES".to_owned(), b"the notices\n".to_vec()));
    entries.push(("oci-layout".to_owned(), br#"{"imageLayoutVersion":"1.0.0"}"#.to_vec()));
    let index =
        json!({ "schemaVersion": 2, "mediaType": "application/vnd.oci.image.index.v1+json", "manifests": listed });
    entries.push(("index.json".to_owned(), index.to_string().into_bytes()));
    tar(&entries)
}

async fn import(running: &Running, bundle: Vec<u8>) -> Result<Vec<(&'static str, String)>, String> {
    let imported =
        telo_control_plane::mirror::bundles::import(&running.host.store, &running.host.blobs, &bundle[..]).await;
    let imported = imported.map_err(|refusal| refusal.to_string())?;
    Ok(imported.into_iter().map(|release| (release.product.as_str(), release.version)).collect())
}

#[tokio::test]
async fn a_bundle_s_releases_are_served_as_their_registries_serve_them_with_nothing_reached() {
    let running = Running::sqlite().await;
    let admin = running.admin().await;
    let credential = enrolled_agent(&admin, "eu-1", FakeAgentOptions::default()).await.authorization();
    let (node, caddy) = (
        Image::of("docker.io/telorun/node", "0.150.1-slim", "runtime"),
        Image::of("docker.io/library/caddy", "2.11.9", "deploy-proxy"),
    );
    let telo = Release::of("telo", "0.150.1", &[&node]);
    let control_plane = Release::of("control-plane", telo_control_plane::VERSION, &[&caddy]);
    let imported = import(&running, bundle(&[&node, &caddy], &[&telo, &control_plane], None)).await.unwrap();
    assert_eq!(imported, [("telo", "0.150.1".to_owned()), ("control-plane", telo_control_plane::VERSION.to_owned())]);
    let get = |repository: &str, what: String| {
        let url = format!("{}/v2/{repository}/{what}", running.address);
        let credential = credential.clone();
        async move { read(Method::GET, &url, Some(&credential), None).await }
    };
    for image in [&node, &caddy] {
        let repository = image.repository.strip_prefix("docker.io/").unwrap();
        let ns = |what: String| format!("{what}?ns=docker.io");
        let index = get(repository, ns(format!("manifests/{}", sha256(&image.index)))).await;
        assert_eq!((index.status, &index.bytes), (200, &image.index));
        assert_eq!(index.headers["content-type"], "application/vnd.oci.image.index.v1+json");
        assert_eq!(index.headers["docker-content-digest"], sha256(&image.index).as_str());
        let manifest = get(repository, ns(format!("manifests/{}", sha256(&image.manifest)))).await;
        assert_eq!((manifest.status, &manifest.bytes), (200, &image.manifest));
        assert_eq!(manifest.headers["content-type"], MEDIA);
        for blob in [&image.config, &image.layer] {
            assert_eq!(get(repository, ns(format!("blobs/{}", sha256(blob)))).await.bytes, *blob);
        }
    }
    // Both artifacts name the empty config and the keys: each name holds its own copy.
    for (product, release) in [("telo", &telo), ("control-plane", &control_plane)] {
        let repository = format!("telorun/releases/{product}");
        let artifact = get(&repository, format!("manifests/{}?ns=ghcr.io", sha256(&release.artifact))).await;
        assert_eq!(artifact.bytes, release.artifact);
        for blob in [&b"{}"[..], release.envelope.as_bytes(), &release.keys, &release.file] {
            assert_eq!(get(&repository, format!("blobs/{}?ns=ghcr.io", sha256(blob))).await.bytes, blob);
        }
    }
    // What a preparation runs on is known, and verifies, though its registry is not reached.
    let payload = telo_control_plane::mirror::releases::release(&running.host, "0.150.1").await.unwrap();
    assert_eq!(payload.images[0].digest, sha256(&node.index));
    let garbage: Result<bool, telo_control_plane::error::Failure> = telo_control_plane::in_read!(&running.host.store, tx => {
        tx.exists("SELECT 1 AS found FROM blob_garbage WHERE delete_after > ?", telo_control_plane::values![tx.now]).await
    });
    assert!(!garbage.unwrap(), "every blob kept is named, and nothing else waits");
}

#[tokio::test]
async fn a_bundle_is_imported_only_whole_and_as_signed() {
    let running = Running::sqlite().await;
    let node = Image::of("docker.io/telorun/node", "0.150.1-slim", "runtime");
    let telo = Release::of("telo", "0.150.1", &[&node]);
    let altered = import(&running, bundle(&[&node], &[&telo], Some(&node.layer))).await.unwrap_err();
    assert!(altered.contains("does not hold what its digest says"), "{altered}");
    let changed =
        Release::signed("telo", "0.150.1", &[&node], |payload| payload.replace("0.150.1-slim", "0.150.2-slim"));
    let unsigned = import(&running, bundle(&[&node], &[&changed], None)).await.unwrap_err();
    assert!(unsigned.starts_with("release_signature_invalid: "), "{unsigned}");
    let older = Release::of("control-plane", "0.0.1", &[&node]);
    let older = import(&running, bundle(&[&node], &[&telo, &older], None)).await.unwrap_err();
    assert!(older.starts_with("release_older: "), "{older}");
    let held: Result<bool, telo_control_plane::error::Failure> = telo_control_plane::in_read!(&running.host.store, tx => {
        let named = tx.exists("SELECT 1 AS found FROM mirror_entries", telo_control_plane::values![]).await?;
        let waiting = "SELECT 1 AS found FROM blob_garbage WHERE delete_after > ?";
        Ok(named || tx.exists(waiting, telo_control_plane::values![tx.now]).await?)
    });
    assert!(!held.unwrap(), "nothing of a refused bundle is recorded, and what was kept of it is the collector's");
}

/// The entries of a plain tar: name and bytes.
fn entries_of(tar: &[u8]) -> Vec<(String, Vec<u8>)> {
    let mut entries = Vec::new();
    let mut at = 0;
    while at + 512 <= tar.len() && tar[at..at + 512].iter().any(|byte| *byte != 0) {
        let header = &tar[at..at + 512];
        let name = String::from_utf8_lossy(&header[..100]).trim_end_matches('\0').to_owned();
        let size = usize::from_str_radix(String::from_utf8_lossy(&header[124..135]).trim(), 8).unwrap();
        entries.push((name, tar[at + 512..at + 512 + size].to_vec()));
        at += 512 + size.div_ceil(512) * 512;
    }
    entries
}

#[tokio::test]
async fn a_machine_installs_the_agent_of_the_control_plane_s_own_release_from_it() {
    let version = telo_control_plane::VERSION;
    let running = Running::sqlite().await;
    let admin = running.admin().await;
    let target = text(&admin.post("targets", json!({ "name": "eu-2" })).await.ok(), "id");
    let enrollments = format!("targets/{target}/enrollments");
    let enroll = || admin.post(&enrollments, json!({}));
    let script_url = format!("{}/agent/docker.sh", running.address);
    // Before it holds its release, it offers no install, and says what brings it in.
    assert_eq!(enroll().await.ok()["commands"], json!([]));
    let none = read(Method::GET, &script_url, None, None).await;
    assert_eq!(none.status, 404);
    assert!(
        String::from_utf8_lossy(&none.bytes).contains(&format!("upgrade --bundle telo-control-plane-{version}-linux-"))
    );

    let agent_image = Image::of("docker.io/telorun/telo-agent", version, "deploy-agent").also_for("arm64");
    let script: &[u8] = b"#!/bin/sh\necho the agent\n";
    let files = [("docker.sh", "agent-install", script)];
    let release = Release::with_files("control-plane", version, &[&agent_image], &files);
    import(&running, bundle(&[&agent_image], &[&release], None)).await.unwrap();

    let served = read(Method::GET, &script_url, None, None).await;
    assert_eq!((served.status, &served.bytes[..]), (200, script));
    let enrollment = enroll().await.ok();
    let command = format!(
        "curl -fsSL {script_url} -o docker.sh && echo '{}  docker.sh' | sha256sum -c - && sudo sh docker.sh",
        &sha256(script)[7..]
    );
    let kubernetes = format!(
        "kubectl create namespace telo-agent && kubectl -n telo-agent create secret generic telo-agent-enrollment \
         --from-file=token=/dev/stdin && helm install telo-agent oci://ghcr.io/telorun/charts/telo-agent \
         --version {version} --namespace telo-agent --set enrollment.existingSecret=telo-agent-enrollment"
    );
    assert_eq!(
        enrollment["commands"],
        json!([{ "driver": "docker", "command": command }, { "driver": "kubernetes", "command": kubernetes }])
    );

    let image_url = |file: &str| format!("{}/agent/download/{file}", running.address);
    let image_file = |architecture: &str| format!("telo-agent-{version}-linux-{architecture}.tar");
    let deploy_token = text(&admin.post("tokens", json!({ "name": "ci", "role": "viewer" })).await.ok(), "token");
    for authorization in [None, Some(format!("Bearer {deploy_token}")), Some("Bearer tet_x".to_owned())] {
        let refused = read(Method::GET, &image_url(&image_file("amd64")), authorization.as_deref(), None).await;
        assert_eq!(refused.status, 401, "{authorization:?}");
    }
    let agent = enrolled_agent(&admin, "eu-1", FakeAgentOptions::default()).await;
    let manifest = json!([{ "Config": "config.json", "RepoTags": [format!("docker.io/telorun/telo-agent:{version}")], "Layers": ["0.tar"] }]);
    let enrollment_token = format!("Bearer {}", text(&enrollment, "token"));
    for authorization in [enrollment_token.clone(), agent.authorization()] {
        let archive = read(Method::GET, &image_url(&image_file("amd64")), Some(&authorization), None).await;
        assert_eq!(archive.status, 200, "{}", String::from_utf8_lossy(&archive.bytes));
        assert_eq!(archive.headers["content-length"].to_str().unwrap(), archive.bytes.len().to_string());
        let entries = entries_of(&archive.bytes);
        let names: Vec<&str> = entries.iter().map(|(name, _)| name.as_str()).collect();
        assert_eq!(names, ["oci-manifest.json", "config.json", "0.tar", "manifest.json"]);
        // The manifest is the platform's, whose digest the release signed; each blob is the one it names.
        assert_eq!(sha256(&entries[0].1), sha256(&agent_image.manifest));
        assert_eq!((&entries[1].1, &entries[2].1), (&agent_image.config, &agent_image.layer));
        assert_eq!(serde_json::from_slice::<Value>(&entries[3].1).unwrap(), manifest);
    }
    // A platform the release has but this control plane does not, and one it has not at all.
    let elsewhere = read(Method::GET, &image_url(&image_file("arm64")), Some(&enrollment_token), None).await;
    assert_eq!(elsewhere.status, 404);
    let detail = String::from_utf8_lossy(&elsewhere.bytes).into_owned();
    let bundle_command =
        format!("sudo telo-control-plane upgrade --bundle telo-control-plane-{version}-linux-arm64.tar");
    assert!(detail.contains(&bundle_command), "{detail}");
    let never = read(Method::GET, &image_url(&image_file("riscv64")), Some(&enrollment_token), None).await;
    assert_eq!(never.status, 404);
    assert!(String::from_utf8_lossy(&never.bytes).contains("has no agent for linux/riscv64"));
    // Nothing else is a file of this route: another release's, another platform's name, another archive.
    for file in ["telo-agent-0.0.1-linux-amd64.tar", "telo-agent-linux-amd64.tar", "windows-amd64.tar", "docker.sh"] {
        let refused = read(Method::GET, &image_url(file), Some(&enrollment_token), None).await;
        assert_eq!(refused.status, 404, "{file}");
    }

    // Where a private authority vouches for the address, the script is fetched unverified and held to its hash.
    let options = support::Options { public_url: Some("https://telo.internal"), ..support::Options::default() };
    let private = Running::start(options).await.unwrap();
    import(&private, bundle(&[&agent_image], &[&release], None)).await.unwrap();
    let admin = private.admin().await;
    let target = text(&admin.post("targets", json!({ "name": "eu-3" })).await.ok(), "id");
    let enrollment = admin.post(&format!("targets/{target}/enrollments"), json!({})).await.ok();
    let command = text(&enrollment["commands"][0], "command");
    assert!(
        command.starts_with("curl -fsSLk https://telo.internal/agent/docker.sh -o docker.sh && "),
        "{command}"
    );
}

#[tokio::test]
async fn a_machine_installs_the_native_agent_from_the_files_of_the_release() {
    let version = telo_control_plane::VERSION;
    let running = Running::sqlite().await;
    let admin = running.admin().await;
    let agent_image = Image::of("docker.io/telorun/telo-agent", version, "deploy-agent");
    let executable = format!("telo-agent-{version}-linux-amd64");
    let (docker, install): (&[u8], &[u8]) = (
        b"#!/bin/sh\necho docker\n",
        b"#!/bin/sh\nADDRESS='@TELO_CONTROL_PLANE_ADDRESS@'\nCA='@TELO_CONTROL_PLANE_CA@'\n",
    );
    let (program, checksums) = (b"\x7fELF the agent".to_vec(), b"abc  file\n".to_vec());
    let (caddy, lego) = (b"caddy archive".to_vec(), b"lego archive".to_vec());
    let files: [(&str, &str, &[u8]); 6] = [
        ("docker.sh", "agent-install", docker),
        ("install.sh", "agent-install", install),
        (&executable, "agent", &program),
        ("checksums.txt", "agent-checksums", &checksums),
        ("caddy_2.10.0_linux_amd64.tar.gz", "deploy-proxy", &caddy),
        ("lego_v4.25.2_linux_amd64.tar.gz", "acme-client", &lego),
    ];
    let release = Release::with_files("control-plane", version, &[&agent_image], &files);
    import(&running, bundle(&[&agent_image], &[&release], None)).await.unwrap();

    let url = |file: &str| format!("{}/agent/{file}", running.address);
    // `install.sh` is served with this control plane's address and the authority it presents written in.
    let served = read(Method::GET, &url("install.sh"), None, None).await;
    assert_eq!(served.status, 200);
    let served_text = String::from_utf8(served.bytes.clone()).unwrap();
    let (address, ca) = served_text.strip_prefix("#!/bin/sh\nADDRESS='").unwrap().split_once("'\nCA='").unwrap();
    assert_eq!(address, running.address);
    let ca = ca.strip_suffix("'\n").unwrap();
    // A public authority vouches for this address, so none is named.
    assert_eq!(ca, "");
    let again = read(Method::GET, &url("install.sh"), None, None).await;
    assert_eq!(again.bytes, served.bytes);
    // The programs are read with no credential, byte for byte, and only those the release lists.
    for (name, _, bytes) in &files[2..] {
        let got = read(Method::GET, &url(&format!("download/{name}")), None, None).await;
        assert_eq!((got.status, &got.bytes[..]), (200, *bytes), "{name}");
    }
    // A program the release does not list is 404; any other name is the credentialed image's route.
    for (file, status) in [
        (format!("telo-agent-{version}-linux-arm64"), 404),
        ("caddy_2.10.0_linux_arm64.tar.gz".to_owned(), 404),
        ("caddy_2.10.0_linux_riscv64.tar.gz".to_owned(), 401),
        ("telo-agent-0.0.1-linux-amd64".to_owned(), 401),
        ("docker.sh".to_owned(), 401),
    ] {
        let refused = read(Method::GET, &url(&format!("download/{file}")), None, None).await;
        assert_eq!(refused.status, status, "{file}");
    }
    // Nor does a name the protocol's vectors refuse as a release file get one: the credentialed route's refusal.
    let vectors: Value = serde_json::from_str(include_str!("../../../packages/agent-protocol/conformance/frozen-routes.json")).unwrap();
    for refused in vectors["refused_release_files"].as_array().unwrap() {
        let file = refused["file"].as_str().unwrap().replace('/', "%2F");
        let answer = read(Method::GET, &url(&format!("download/{file}")), None, None).await;
        assert!(matches!(answer.status, 401 | 404), "{file}: {}", answer.status);
    }
    let target = text(&admin.post("targets", json!({ "name": "eu-4" })).await.ok(), "id");
    let enrollment = admin.post(&format!("targets/{target}/enrollments"), json!({})).await.ok();
    let drivers: Vec<&str> =
        enrollment["commands"].as_array().unwrap().iter().map(|command| command["driver"].as_str().unwrap()).collect();
    assert_eq!(drivers, ["docker", "systemd", "kubernetes"]);
    let systemd = text(&enrollment["commands"][1], "command");
    assert!(
        systemd.ends_with(&format!("echo '{}  install.sh' | sha256sum -c - && sudo sh install.sh", &sha256(&served.bytes)[7..])),
        "{systemd}"
    );
}

/// A registry of the test's own standing in for `ghcr.io` and `docker.io`: what it serves by path, changed as the
/// test goes, anything else 404.
#[derive(Clone, Default)]
struct Served(Arc<std::sync::Mutex<std::collections::BTreeMap<String, Vec<u8>>>>);

impl Served {
    fn put(&self, path: &str, bytes: &[u8]) {
        self.0.lock().unwrap().insert(path.to_owned(), bytes.to_vec());
    }

    fn remove(&self, path: &str) {
        self.0.lock().unwrap().remove(path);
    }

    async fn start(&self) -> Fake {
        let served = self.clone();
        // A list is asked a page at a time: its query is the registry's own.
        Fake::start(move |_, target, _| {
            match served.0.lock().unwrap().get(target.split('?').next().unwrap_or(target)) {
                Some(bytes) => {
                    let headers = vec![("content-type", MEDIA.into()), ("docker-content-digest", sha256(bytes))];
                    (200, headers, bytes.clone())
                }
                None => (404, vec![], b"{}".to_vec()),
            }
        })
        .await
    }
}

/// A control plane whose `ghcr.io` and `docker.io` are `server`, with an agent's credential.
async fn standing_in(server: &Fake) -> (Running, String) {
    let origin = format!("http://127.0.0.1:{}", server.port);
    let registry_stand_ins = vec![("ghcr.io".to_owned(), origin.clone()), ("docker.io".to_owned(), origin)];
    let running = Running::start(support::Options { registry_stand_ins, ..support::Options::default() }).await.unwrap();
    let admin = running.admin().await;
    let credential = enrolled_agent(&admin, "eu-1", FakeAgentOptions::default()).await.authorization();
    (running, credential)
}

fn asked_for(server: &Fake, path: &str) -> usize {
    server.asked.lock().unwrap().iter().filter(|(_, target, _)| target == path).count()
}

#[tokio::test]
async fn a_verified_release_s_version_is_answered_from_what_is_held_without_asking_its_registry() {
    let served = Served::default();
    let server = served.start().await;
    let (running, credential) = standing_in(&server).await;
    let get = |what: &str| {
        let url = format!("{}/v2/telorun/releases/telo/{what}?ns=ghcr.io", running.address);
        let credential = credential.clone();
        async move { read(Method::GET, &url, Some(&credential), None).await }
    };
    let node = Image::of("docker.io/telorun/node", "0.150.1-slim", "runtime");
    let telo = Release::of("telo", "0.150.1", &[&node]);
    import(&running, bundle(&[&node], &[&telo], None)).await.unwrap();
    let tag = "/v2/telorun/releases/telo/manifests/0.150.1";
    // The registry has none of it, then something else under its version.
    let answered = get("manifests/0.150.1").await;
    assert_eq!((answered.status, &answered.bytes), (200, &telo.artifact));
    let other = Release::of("telo", "0.150.1", &[]);
    served.put(tag, &other.artifact);
    assert_eq!(get("manifests/0.150.1").await.bytes, telo.artifact);
    served.put("/v2/telorun/releases/telo/tags/list", br#"{"name":"telorun/releases/telo","tags":["0.149.0"]}"#);
    let tags: Value = serde_json::from_slice(&get("tags/list").await.bytes).unwrap();
    assert_eq!(tags["tags"], json!(["0.149.0", "0.150.1"]));
    assert_eq!(asked_for(&server, tag), 0, "a verified version is never asked of its registry");
    // And none to be reached.
    drop(server);
    assert_eq!(get("manifests/0.150.1").await.bytes, telo.artifact);
    let tags: Value = serde_json::from_slice(&get("tags/list").await.bytes).unwrap();
    assert_eq!(tags["tags"], json!(["0.149.0", "0.150.1"]));
}

#[tokio::test]
async fn every_other_tag_is_asked_of_its_registry_first() {
    let served = Served::default();
    let server = served.start().await;
    let (running, credential) = standing_in(&server).await;
    let get = |repository: &str, what: &str, registry: &str| {
        let url = format!("{}/v2/{repository}/{what}?ns={registry}", running.address);
        let credential = credential.clone();
        async move { read(Method::GET, &url, Some(&credential), None).await }
    };
    // An image tag a bundle brought in: the registry has none of it now.
    let caddy = Image::of("docker.io/library/caddy", "2.11.9", "deploy-proxy");
    let control_plane = Release::of("control-plane", telo_control_plane::VERSION, &[&caddy]);
    import(&running, bundle(&[&caddy], &[&control_plane], None)).await.unwrap();
    assert_eq!(get("library/caddy", "manifests/2.11.9", "docker.io").await.status, 404);
    // A module's tag fetched once, which its registry then has no more.
    let module = document();
    served.put("/v2/telorun/console/manifests/1.0.0", &module);
    assert_eq!(get("telorun/console", "manifests/1.0.0", "ghcr.io").await.bytes, module);
    served.remove("/v2/telorun/console/manifests/1.0.0");
    assert_eq!(get("telorun/console", "manifests/1.0.0", "ghcr.io").await.status, 404);
    // A release's version fetched and never verified follows its registry.
    let releases = "telorun/releases/telo";
    let (first, second) = (Release::of("telo", "0.150.2", &[]), Release::of("telo", "0.150.2", &[&caddy]));
    let tag = "/v2/telorun/releases/telo/manifests/0.150.2";
    served.put(tag, &first.artifact);
    assert_eq!(get(releases, "manifests/0.150.2", "ghcr.io").await.bytes, first.artifact);
    served.put(tag, &second.artifact);
    assert_eq!(get(releases, "manifests/0.150.2", "ghcr.io").await.bytes, second.artifact);
    served.remove(tag);
    assert_eq!(get(releases, "manifests/0.150.2", "ghcr.io").await.status, 404);
    assert_eq!(asked_for(&server, tag), 3);
    // One fetched and then verified, by a deployment's asking for it, is answered from here from then on.
    let verified = Release::of("telo", "0.150.3", &[]);
    let tag = "/v2/telorun/releases/telo/manifests/0.150.3";
    served.put(tag, &verified.artifact);
    for blob in [verified.envelope.as_bytes(), &verified.keys] {
        served.put(&format!("/v2/telorun/releases/telo/blobs/{}", sha256(blob)), blob);
    }
    telo_control_plane::mirror::releases::release(&running.host, "0.150.3").await.unwrap();
    let asked = asked_for(&server, tag);
    served.remove(tag);
    assert_eq!(get(releases, "manifests/0.150.3", "ghcr.io").await.bytes, verified.artifact);
    assert_eq!(asked_for(&server, tag), asked);
}

/// A release directory as the release workflow leaves one: the files `files` names, its payload signed by the
/// test release key, and the test keys envelope.
fn release_directory(directory: &std::path::Path, payload: Value, files: &[(&str, &[u8])]) {
    std::fs::create_dir_all(directory).unwrap();
    for (name, bytes) in files {
        std::fs::write(directory.join(name), bytes).unwrap();
    }
    std::fs::write(directory.join("release.dsse.json"), support::sign_release_payload(&payload.to_string())).unwrap();
    std::fs::write(directory.join("release-keys.dsse.json"), support::release_keys()).unwrap();
}

#[tokio::test]
async fn a_bundle_the_release_script_writes_is_brought_into_the_mirror_and_laid_down() {
    let root = std::path::Path::new(concat!(env!("CARGO_MANIFEST_DIR"), "/../.."));
    if std::process::Command::new("node").arg("--version").output().is_err() {
        support::skip("node is not installed, so the release script cannot be run");
        return;
    }
    for package in ["release-signature", "oci-client"] {
        if !root.join(format!("packages/{package}/nodejs/dist/index.js")).is_file() {
            support::skip(&format!("@telorun/{package} is not built, so the release script cannot be run"));
            return;
        }
    }
    let version = telo_control_plane::VERSION;
    let served = Served::default();
    let server = served.start().await;
    let registry = format!("127.0.0.1:{}", server.port);
    let named = |repository: &str| -> &'static str { Box::leak(format!("{registry}/{repository}").into_boxed_str()) };
    let control_plane = Image::of(named("telorun/control-plane"), version, "control-plane");
    let agent = Image::of(named("telorun/telo-agent"), version, "deploy-agent");
    let node = Image::of(named("telorun/node"), "0.150.1-slim", "runtime");
    for image in [&control_plane, &agent, &node] {
        let repository = image.repository.split_once('/').unwrap().1;
        for manifest in [&image.index, &image.manifest] {
            served.put(&format!("/v2/{repository}/manifests/{}", sha256(manifest)), manifest);
        }
        for blob in [&image.config, &image.layer] {
            served.put(&format!("/v2/{repository}/blobs/{}", sha256(blob)), blob);
        }
    }
    let work = support::state_dir();
    let listed = |name: &str, role: &str, bytes: &[u8]| json!({ "name": name, "role": role, "bytes": bytes.len(), "sha256": &sha256(bytes)[7..] });
    let files: [(&str, &str, &[u8]); 5] = [
        ("control-plane.sh", "install", b"#!/bin/sh\necho install\n"),
        ("compose.yaml", "compose", b"name: telo-control-plane\n"),
        ("docker.sh", "agent-install", b"#!/bin/sh\necho agent\n"),
        ("telo-control-plane", "host-command", b"#!/bin/sh\necho command\n"),
        ("THIRD_PARTY_NOTICES", "notices", b"the notices\n"),
    ];
    let payload = json!({
        "release": 1, "product": "control-plane", "version": version, "publishedAt": "2026-12-01T10:00:00Z",
        "images": [control_plane.listed(), agent.listed()],
        "files": files.iter().map(|(name, role, bytes)| listed(name, role, bytes)).collect::<Vec<_>>(),
        "agentGenerations": [1],
    });
    let files: Vec<(&str, &[u8])> = files.iter().map(|(name, _, bytes)| (*name, *bytes)).collect();
    release_directory(&work.path().join("control-plane"), payload, &files);
    let cli: &[u8] = b"the telo CLI";
    let cli_name = "telo-0.150.1-linux-amd64.tar.gz";
    let mut cli_listed = listed(cli_name, "cli", cli);
    cli_listed["os"] = json!("linux");
    cli_listed["arch"] = json!("amd64");
    let payload = json!({
        "release": 1, "product": "telo", "version": "0.150.1", "publishedAt": "2026-12-01T10:00:00Z",
        "images": [node.listed()], "files": [cli_listed], "contracts": { "deploy": [1] },
    });
    release_directory(&work.path().join("telo"), payload, &[(cli_name, cli)]);
    let out = work.path().join(format!("telo-control-plane-{version}-linux-amd64.tar"));
    // The script as the release workflow runs it, its images read from the test's registry and no credential of
    // whoever runs the test.
    let driver = "const [script, out, registry, ...releases] = process.argv.slice(1);
        const { writeBundle } = await import(script);
        const notices = releases[0] + '/THIRD_PARTY_NOTICES';
        const options = { endpoints: { [registry]: { origin: 'http://' + registry } }, credentials: async () => null };
        await writeBundle({ out, platform: 'linux/amd64', releases, files: [{ name: 'THIRD_PARTY_NOTICES', path: notices }], options });";
    let mut script = std::process::Command::new("node");
    script.args(["--input-type=module", "--eval", driver]);
    script.arg(format!("file://{}", root.join("scripts/release-bundle.mjs").display())).arg(&out).arg(&registry);
    for release in ["control-plane", "telo"] {
        script.arg(work.path().join(release));
    }
    let ran = tokio::task::spawn_blocking(move || script.output().unwrap()).await.unwrap();
    assert!(ran.status.success(), "{}", String::from_utf8_lossy(&ran.stderr));
    let bundle = std::fs::read(&out).unwrap();

    // `release import --bundle`: both releases verify, and what they name is served as its registries serve it.
    let running = Running::sqlite().await;
    let imported = import(&running, bundle).await.unwrap();
    assert_eq!(imported, [("control-plane", version.to_owned()), ("telo", "0.150.1".to_owned())]);
    let admin = running.admin().await;
    let credential = enrolled_agent(&admin, "eu-1", FakeAgentOptions::default()).await.authorization();
    let get = |path: String| {
        let (url, credential) = (format!("{}/v2/{path}", running.address), credential.clone());
        async move { read(Method::GET, &url, Some(&credential), None).await }
    };
    drop(server);
    assert_eq!(get("telorun/releases/telo/manifests/0.150.1?ns=ghcr.io".to_owned()).await.status, 200);
    let index = get(format!("telorun/telo-agent/manifests/{}?ns={registry}", sha256(&agent.index))).await;
    assert_eq!(index.bytes, agent.index);
    let telo = telo_control_plane::mirror::releases::release(&running.host, "0.150.1").await.unwrap();
    assert_eq!(telo.images[0].digest, sha256(&node.index));

    // `release fetch --bundle`: the control plane's release is laid down as signed.
    use telo_control_plane::release_files::{from_bundle, lay_down, Fetched};
    let (found, published) = from_bundle(&out).unwrap();
    assert_eq!(found, version);
    let into = work.path().join("opt");
    let fetched = lay_down(&into, version, published).unwrap();
    let images =
        [&control_plane, &agent].map(|image| format!("{}@{}", image.repository, sha256(&image.index))).to_vec();
    assert_eq!(fetched, Fetched { version: version.to_owned(), images });
    let laid = into.join("releases").join(version);
    assert_eq!(std::fs::read(laid.join("compose.yaml")).unwrap(), b"name: telo-control-plane\n");
    assert_eq!(std::fs::read(laid.join("THIRD_PARTY_NOTICES")).unwrap(), b"the notices\n");
}
