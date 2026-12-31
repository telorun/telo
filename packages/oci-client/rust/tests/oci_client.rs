//! Both clients against a loopback registry, as `../../nodejs/tests/oci-client.test.ts` drives the Node
//! one: each scenario is run through the blocking driver and through the asynchronous one.

use std::io::{BufRead, BufReader, ErrorKind, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use telorun_http_transport::{EgressPolicy, HttpClient};
use telorun_oci_client::{
    blob_digest, AsyncOciClient, DockerCredential, OciBlobHead, OciClient, OciEndpoint, OciError, OciFailure,
    OciManifest, OciManifestHead, OciRawManifest, RegistryRead, MAX_MANIFEST_BYTES,
};
use tokio::runtime::{Builder, Runtime};

struct Seen {
    method: String,
    target: String,
    authorization: Option<String>,
}

struct Answer {
    status: &'static str,
    headers: Vec<String>,
    body: Vec<u8>,
}

fn answer(status: &'static str, body: &[u8]) -> Answer {
    Answer { status, headers: Vec::new(), body: body.to_vec() }
}

type Seens = Arc<Mutex<Vec<Seen>>>;

/// A registry answering every request with `respond`, and what it was asked.
fn serve(respond: impl Fn(&Seen) -> Answer + Send + 'static) -> (String, Seens) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let host = listener.local_addr().unwrap().to_string();
    let seen: Seens = Arc::default();
    let log = Arc::clone(&seen);
    thread::spawn(move || {
        for stream in listener.incoming() {
            reply(stream.unwrap(), &log, &respond);
        }
    });
    (host, seen)
}

fn asked(stream: &TcpStream) -> Seen {
    let mut reader = BufReader::new(stream.try_clone().unwrap());
    let mut line = String::new();
    reader.read_line(&mut line).unwrap();
    let mut words = line.split_whitespace().map(str::to_string);
    let mut request = Seen {
        method: words.next().unwrap_or_default(),
        target: words.next().unwrap_or_default(),
        authorization: None,
    };
    loop {
        let mut header = String::new();
        if reader.read_line(&mut header).unwrap_or(0) == 0 || header.trim().is_empty() {
            return request;
        }
        if let Some((name, value)) = header.split_once(':') {
            if name.eq_ignore_ascii_case("authorization") {
                request.authorization = Some(value.trim().to_string());
            }
        }
    }
}

fn reply(mut stream: TcpStream, log: &Seens, respond: &impl Fn(&Seen) -> Answer) {
    let request = asked(&stream);
    let head_only = request.method == "HEAD";
    let Answer { status, headers, body } = respond(&request);
    log.lock().unwrap().push(request);
    let mut head = format!("HTTP/1.1 {status}\r\ncontent-length: {}\r\nconnection: close\r\n", body.len());
    for header in headers {
        head.push_str(&format!("{header}\r\n"));
    }
    // A client refusing what it is sent closes before the end of it.
    let _ = stream.write_all(format!("{head}\r\n").as_bytes());
    if !head_only {
        let _ = stream.write_all(&body);
    }
}

fn mirror(host: &str) -> OciEndpoint {
    OciEndpoint {
        origin: format!("http://{host}"),
        prefix: Some("proxy".to_string()),
        namespace: Some("registry.example:5000".to_string()),
    }
}

/// The size stated, what was read, and how it ended.
type Streamed = (Option<u64>, Vec<u8>, Result<(), OciError>);

/// What both drivers answer alike.
trait Driver {
    fn pull_manifest(&self, reference: &str) -> Result<OciManifest, OciError>;
    fn pull_raw_manifest(&self, reference: &str) -> Result<OciRawManifest, OciError>;
    fn head_manifest(&self, reference: &str) -> Result<Option<OciManifestHead>, OciError>;
    fn head_blob(&self, digest: &str) -> Result<Option<OciBlobHead>, OciError>;
    fn find_tags(&self) -> Result<Option<Vec<String>>, OciError>;
    fn blob(&self, digest: &str) -> Result<Streamed, OciError>;
}

impl Driver for OciClient {
    fn pull_manifest(&self, reference: &str) -> Result<OciManifest, OciError> {
        self.pull_manifest(reference)
    }
    fn pull_raw_manifest(&self, reference: &str) -> Result<OciRawManifest, OciError> {
        self.pull_raw_manifest(reference)
    }
    fn head_manifest(&self, reference: &str) -> Result<Option<OciManifestHead>, OciError> {
        self.head_manifest(reference)
    }
    fn head_blob(&self, digest: &str) -> Result<Option<OciBlobHead>, OciError> {
        self.head_blob(digest)
    }
    fn find_tags(&self) -> Result<Option<Vec<String>>, OciError> {
        self.find_tags()
    }
    fn blob(&self, digest: &str) -> Result<Streamed, OciError> {
        let mut blob = self.open_blob(digest)?;
        let (mut read, mut piece) = (Vec::new(), [0; 5]);
        loop {
            match blob.read(&mut piece) {
                Ok(0) => return Ok((blob.size(), read, Ok(()))),
                Ok(length) => read.extend_from_slice(&piece[..length]),
                Err(error) => {
                    assert_eq!(error.kind(), ErrorKind::InvalidData);
                    let error = error.into_inner().unwrap().downcast::<OciError>().unwrap();
                    return Ok((blob.size(), read, Err(*error)));
                }
            }
        }
    }
}

struct Awaited {
    runtime: Runtime,
    client: AsyncOciClient,
}

impl Awaited {
    fn new(client: AsyncOciClient) -> Self {
        Self { runtime: Builder::new_current_thread().enable_all().build().unwrap(), client }
    }
}

impl Driver for Awaited {
    fn pull_manifest(&self, reference: &str) -> Result<OciManifest, OciError> {
        self.runtime.block_on(self.client.pull_manifest(reference))
    }
    fn pull_raw_manifest(&self, reference: &str) -> Result<OciRawManifest, OciError> {
        self.runtime.block_on(self.client.pull_raw_manifest(reference))
    }
    fn head_manifest(&self, reference: &str) -> Result<Option<OciManifestHead>, OciError> {
        self.runtime.block_on(self.client.head_manifest(reference))
    }
    fn head_blob(&self, digest: &str) -> Result<Option<OciBlobHead>, OciError> {
        self.runtime.block_on(self.client.head_blob(digest))
    }
    fn find_tags(&self) -> Result<Option<Vec<String>>, OciError> {
        self.runtime.block_on(self.client.find_tags())
    }
    fn blob(&self, digest: &str) -> Result<Streamed, OciError> {
        self.runtime.block_on(async {
            let mut blob = self.client.open_blob(digest).await?;
            let mut read = Vec::new();
            loop {
                match blob.chunk().await {
                    Ok(None) => return Ok((blob.size(), read, Ok(()))),
                    Ok(Some(piece)) => read.extend_from_slice(&piece),
                    Err(error) => return Ok((blob.size(), read, Err(error))),
                }
            }
        })
    }
}

fn http() -> HttpClient {
    HttpClient::tcp(None, EgressPolicy::open())
}

type Credentials = fn(&str) -> Option<DockerCredential>;

fn anonymous(_: &str) -> Option<DockerCredential> {
    None
}

/// Of a loopback host with a port, and of no other.
fn own(of: &str) -> Option<DockerCredential> {
    of.starts_with("127.0.0.1:").then(|| DockerCredential { username: "ada".into(), password: "pw".into() })
}

const REGISTRY: &str = "registry.example:5000";

type Made = fn(&str, Credentials) -> Box<dyn Driver>;

/// Each driver, asking the mirror at a host.
const THROUGH_MIRROR: [Made; 2] = [
    |host, credentials| {
        let client = OciClient::new(REGISTRY, "acme/tool").with_endpoint(mirror(host));
        Box::new(client.with_credentials(Box::new(credentials)))
    },
    |host, credentials| {
        let client = AsyncOciClient::new(http(), REGISTRY, "acme/tool").with_endpoint(mirror(host));
        Box::new(Awaited::new(client.with_credentials(Arc::new(credentials))))
    },
];

/// Each driver, asking a registry itself.
const DIRECT: [Made; 2] = [
    |host, credentials| Box::new(OciClient::new(host, "acme/tool").with_credentials(Box::new(credentials))),
    |host, credentials| {
        let client = AsyncOciClient::new(http(), host, "acme/tool").with_credentials(Arc::new(credentials));
        Box::new(Awaited::new(client))
    },
];

const BASIC: &str = "Basic YWRhOnB3";

#[test]
fn asks_an_endpoint_under_its_prefix_naming_the_registry_on_every_request() {
    for made in THROUGH_MIRROR {
        let blob = b"the layer's bytes".to_vec();
        let digest = blob_digest(&blob);
        let (host, seen) =
            serve(move |request| answer("200 OK", if request.target.contains("/blobs/") { &blob } else { b"{}" }));
        let oci = made(&host, anonymous);
        oci.pull_manifest("1.0.0").unwrap();
        assert_eq!(oci.blob(&digest).unwrap().1, b"the layer's bytes");
        let targets: Vec<String> = seen.lock().unwrap().iter().map(|request| request.target.clone()).collect();
        let ns = "ns=registry.example%3A5000";
        assert_eq!(
            targets,
            [
                format!("/v2/proxy/acme/tool/manifests/1.0.0?{ns}"),
                format!("/v2/proxy/acme/tool/blobs/{digest}?{ns}"),
            ]
        );
    }
}

#[test]
fn the_blocking_client_asks_a_manifests_digest_with_a_get() {
    let (host, seen) = serve(|_| answer("200 OK", b"{}"));
    let oci = OciClient::new(REGISTRY, "acme/tool")
        .with_endpoint(mirror(&host))
        .with_credentials(Box::new(anonymous));
    assert_eq!(oci.manifest_digest("1.0.0").unwrap(), Some(blob_digest(b"{}")));
    let seen = seen.lock().unwrap();
    assert_eq!((seen.len(), seen[0].method.as_str()), (1, "GET"));
}

#[test]
fn answers_a_bearer_challenge_with_a_token_got_with_the_endpoint_hosts_credentials() {
    for made in THROUGH_MIRROR {
        let own_host = Arc::new(Mutex::new(String::new()));
        let realm = Arc::clone(&own_host);
        let (host, seen) = serve(move |request| {
            if request.target.starts_with("/token") {
                return answer("200 OK", br#"{"token":"granted"}"#);
            }
            if request.authorization.as_deref() == Some("Bearer granted") {
                return answer("200 OK", b"{}");
            }
            let challenge =
                format!("www-authenticate: Bearer realm=\"http://{}/token\",service=\"proxy\"", realm.lock().unwrap());
            Answer { headers: vec![challenge], ..answer("401 Unauthorized", b"") }
        });
        own_host.lock().unwrap().push_str(&host);
        let oci = made(&host, own);
        oci.pull_manifest("1.0.0").unwrap();
        oci.pull_manifest("2.0.0").unwrap();
        let seen = seen.lock().unwrap();
        let authorizations: Vec<Option<&str>> = seen.iter().map(|request| request.authorization.as_deref()).collect();
        let bearer = Some("Bearer granted");
        assert_eq!(authorizations, [None, Some(BASIC), bearer, bearer]);
        assert_eq!(seen[1].target, "/token?service=proxy&scope=repository%3Aproxy%2Facme%2Ftool%3Apull");
    }
}

#[test]
fn reports_a_busy_token_service_by_its_own_status_and_a_refusing_one_as_the_registrys_401() {
    for (token_status, reported) in
        [("429 Too Many Requests", 429), ("503 Service Unavailable", 503), ("403 Forbidden", 401)]
    {
        for made in THROUGH_MIRROR {
            let own_host = Arc::new(Mutex::new(String::new()));
            let realm = Arc::clone(&own_host);
            let (host, _) = serve(move |request| {
                if request.target.starts_with("/token") {
                    return answer(token_status, b"");
                }
                let challenge = format!("www-authenticate: Bearer realm=\"http://{}/token\"", realm.lock().unwrap());
                Answer { headers: vec![challenge], ..answer("401 Unauthorized", b"") }
            });
            own_host.lock().unwrap().push_str(&host);
            let failed = made(&host, anonymous).find_tags().unwrap_err();
            assert_eq!(failed.failure, Some(OciFailure::Reply { status: reported, read: RegistryRead::Tags }));
        }
    }
}

#[test]
fn answers_a_basic_challenge_with_the_endpoint_hosts_credentials_and_reports_the_401_without_any() {
    for made in THROUGH_MIRROR {
        let (host, _) = serve(|request| {
            if request.authorization.as_deref() == Some(BASIC) {
                return answer("200 OK", b"{}");
            }
            let challenge = "www-authenticate: Basic realm=\"the registry\"".to_string();
            Answer { headers: vec![challenge], ..answer("401 Unauthorized", b"") }
        });
        made(&host, own).pull_manifest("1.0.0").unwrap();
        let refused = made(&host, anonymous).pull_manifest("1.0.0").unwrap_err();
        assert_eq!(refused.failure, Some(OciFailure::Reply { status: 401, read: RegistryRead::Manifest }));
        assert!(refused.message.contains(&format!("no credentials are configured for {host}")), "{refused}");
    }
}

#[test]
fn refuses_a_manifest_that_is_not_what_the_digest_reference_names() {
    for made in THROUGH_MIRROR {
        let (host, _) = serve(|_| answer("200 OK", b"{}"));
        let wanted = format!("sha256:{}", "0".repeat(64));
        let refused = made(&host, anonymous).pull_manifest(&wanted).unwrap_err();
        assert_eq!(
            refused.failure,
            Some(OciFailure::DigestMismatch {
                read: RegistryRead::Manifest,
                expected: wanted,
                received: blob_digest(b"{}"),
            })
        );
    }
}

#[test]
fn a_streamed_blob_fails_instead_of_ending_when_its_bytes_are_not_the_digests() {
    for made in THROUGH_MIRROR {
        let (host, _) = serve(|_| answer("200 OK", b"first second"));
        let oci = made(&host, anonymous);
        let (size, read, ended) = oci.blob(&blob_digest(b"first second")).unwrap();
        assert_eq!((size, read.as_slice(), ended), (Some(12), &b"first second"[..], Ok(())));
        let (_, _, ended) = oci.blob(&blob_digest(b"other")).unwrap();
        let mismatch = ended.unwrap_err();
        assert!(matches!(mismatch.failure, Some(OciFailure::DigestMismatch { read: RegistryRead::Blob, .. })));
    }
    let (host, _) = serve(|_| answer("200 OK", b"first second"));
    let refused = OciClient::new(&host, "acme/tool").pull_blob(&blob_digest(b"other")).unwrap_err();
    assert!(matches!(refused.failure, Some(OciFailure::DigestMismatch { read: RegistryRead::Blob, .. })));
}

/// A mirror its operator named over plain HTTP may hand a blob off over plain HTTP; the
/// hop's host is unreachable here, so what is pinned is that it was asked.
#[test]
fn a_plain_http_mirror_may_redirect_to_plain_http() {
    for (through_mirror, direct) in THROUGH_MIRROR.into_iter().zip(DIRECT) {
        let (host, _) = serve(|_| Answer {
            headers: vec!["location: http://storage.invalid/x".to_string()],
            ..answer("307 Temporary Redirect", b"")
        });
        let digest = blob_digest(b"x");
        let asked = through_mirror(&host, anonymous).blob(&digest).unwrap_err();
        assert_eq!(asked.failure, Some(OciFailure::Unreachable), "{asked}");
        let refused = direct(&host, anonymous).blob(&digest).unwrap_err();
        assert!(refused.message.contains("which is not HTTPS"), "{refused}");
    }
}

#[test]
fn a_redirect_is_followed_without_the_registrys_authorization_and_never_for_ever() {
    for made in DIRECT {
        let (host, seen) = serve(|request| {
            let redirect = |to: &str| Answer {
                headers: vec![format!("location: {to}")],
                ..answer("307 Temporary Redirect", b"")
            };
            match request.target.as_str() {
                target if target.contains("/blobs/") && request.authorization.is_none() => Answer {
                    headers: vec!["www-authenticate: Basic".to_string()],
                    ..answer("401 Unauthorized", b"")
                },
                target if target.contains("/blobs/") => redirect("/storage"),
                "/storage" => answer("200 OK", b"x"),
                _ => redirect("again"),
            }
        });
        let oci = made(&host, own);
        assert_eq!(oci.blob(&blob_digest(b"x")).unwrap().1, b"x");
        assert_eq!(seen.lock().unwrap().last().unwrap().authorization, None);
        let circling = oci.pull_manifest("1.0.0").unwrap_err();
        assert_eq!(circling.failure, Some(OciFailure::Unreachable));
        assert!(circling.message.contains("more than 10 redirects"), "{circling}");
    }
}

#[test]
fn a_manifest_is_handed_over_as_served() {
    const INDEX: &str = "application/vnd.oci.image.index.v1+json";
    for made in DIRECT {
        let of_itself = format!("{{ \"mediaType\": \"{INDEX}\" }}");
        let body = of_itself.clone();
        let (host, _) = serve(move |request| match request.target.as_str() {
            target if target.ends_with("/stated") => Answer {
                headers: vec!["content-type: application/acme.v1+json; charset=utf-8".to_string()],
                ..answer("200 OK", body.as_bytes())
            },
            target if target.ends_with("/large") => {
                answer("200 OK", &vec![b' '; MAX_MANIFEST_BYTES as usize + 1])
            }
            _ => answer("200 OK", body.as_bytes()),
        });
        let oci = made(&host, anonymous);
        let pulled = oci.pull_raw_manifest("stated").unwrap();
        assert_eq!(pulled.bytes, of_itself.as_bytes());
        assert_eq!(pulled.digest, blob_digest(of_itself.as_bytes()));
        assert_eq!(pulled.media_type.as_deref(), Some("application/acme.v1+json"));
        assert_eq!(oci.pull_raw_manifest("silent").unwrap().media_type.as_deref(), Some(INDEX));
        let refused = oci.pull_raw_manifest("large").unwrap_err();
        assert!(refused.message.contains(&format!("larger than {MAX_MANIFEST_BYTES} bytes")), "{refused}");
    }
}

#[test]
fn what_a_registry_holds_is_asked_with_a_head() {
    for made in DIRECT {
        let digest = blob_digest(b"elsewhere");
        let stated = digest.clone();
        let (host, seen) = serve(move |request| match request.target.rsplit('/').next().unwrap() {
            "stated" => Answer {
                headers: vec![
                    format!("docker-content-digest: {stated}"),
                    "content-type: application/acme.v1+json".to_string(),
                ],
                ..answer("200 OK", b"{ }")
            },
            "silent" => answer("200 OK", b"{}"),
            "gone" => answer("404 Not Found", b""),
            "refused" => answer("500 Internal Server Error", b""),
            named if named == stated => answer("200 OK", b"twelve bytes"),
            _ => Answer { headers: vec![format!("docker-content-digest: {stated}")], ..answer("200 OK", b"") },
        });
        let oci = made(&host, anonymous);
        let head = OciManifestHead {
            digest: digest.clone(),
            media_type: Some("application/acme.v1+json".to_string()),
            size: Some(3),
        };
        assert_eq!(oci.head_manifest("stated").unwrap(), Some(head));
        assert_eq!(oci.head_manifest("gone").unwrap(), None);
        assert_eq!(oci.head_blob(&digest).unwrap(), Some(OciBlobHead { size: Some(12) }));
        assert_eq!(oci.head_blob("gone").unwrap(), None);
        assert!(seen.lock().unwrap().iter().all(|request| request.method == "HEAD"));
        let refused = oci.head_manifest("refused").unwrap_err();
        assert_eq!(refused.failure, Some(OciFailure::Reply { status: 500, read: RegistryRead::Manifest }));
        let other = format!("sha256:{}", "0".repeat(64));
        let mismatch = oci.head_manifest(&other).unwrap_err();
        assert!(matches!(mismatch.failure, Some(OciFailure::DigestMismatch { .. })));

        // A registry that states no digest is asked for the manifest itself.
        let head = oci.head_manifest("silent").unwrap().unwrap();
        assert_eq!((head.digest, head.size), (blob_digest(b"{}"), Some(2)));
    }
}

#[test]
fn every_page_of_tags_is_asked_of_the_endpoint() {
    for (through_mirror, direct) in THROUGH_MIRROR.into_iter().zip(DIRECT) {
        let respond = |request: &Seen| {
            if !request.target.contains("acme/tool") {
                return answer("404 Not Found", b"");
            }
            let page = |link: Option<&str>, body: &[u8]| Answer {
                headers: link.map(|link| format!("link: {link}")).into_iter().collect(),
                ..answer("200 OK", body)
            };
            match request.target.as_str() {
                target if target.contains("last=b") => page(None, br#"{"tags":["c"]}"#),
                // Whatever host the link spells, and whatever registry.
                _ => page(
                    Some("<https://inner.invalid/v2/proxy/acme/tool/tags/list?ns=inner&n=1000&last=b>; rel=\"next\""),
                    br#"{"tags":["a","b"]}"#,
                ),
            }
        };
        let (host, seen) = serve(respond);
        assert_eq!(through_mirror(&host, anonymous).find_tags().unwrap().unwrap(), ["a", "b", "c"]);
        let ns = "ns=registry.example%3A5000";
        let targets: Vec<String> = seen.lock().unwrap().iter().map(|request| request.target.clone()).collect();
        assert_eq!(
            targets,
            [
                format!("/v2/proxy/acme/tool/tags/list?n=1000&{ns}"),
                format!("/v2/proxy/acme/tool/tags/list?n=1000&last=b&{ns}"),
            ]
        );
        assert_eq!(direct(&host, anonymous).find_tags().unwrap().unwrap(), ["a", "b", "c"]);

        let (empty, _) = serve(|_| answer("404 Not Found", b""));
        assert_eq!(direct(&empty, anonymous).find_tags().unwrap(), None);
        let (refusing, _) = serve(|_| answer("403 Forbidden", b""));
        let refused = direct(&refusing, anonymous).find_tags().unwrap_err();
        assert_eq!(refused.failure, Some(OciFailure::Reply { status: 403, read: RegistryRead::Tags }));
    }
}

#[test]
fn the_asynchronous_client_keeps_to_its_egress_policy() {
    let (host, seen) = serve(|_| answer("200 OK", b"{}"));
    let http = HttpClient::tcp(None, EgressPolicy::admitting(|address| !address.is_loopback()));
    let refused = Awaited::new(AsyncOciClient::new(http, &host, "acme/tool")).pull_manifest("1.0.0").unwrap_err();
    assert_eq!(refused.failure, None);
    assert!(refused.message.contains(" refused: "), "{refused}");
    assert!(seen.lock().unwrap().is_empty());
}

/// A server answers each request on a task of its own.
fn sendable(_: &impl Send) {}

#[test]
fn dropping_an_asynchronous_pull_ends_its_connection() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let host = listener.local_addr().unwrap().to_string();
    let (told, closings) = mpsc::channel();
    thread::spawn(move || {
        for stream in listener.incoming() {
            let mut stream = stream.unwrap();
            let request = asked(&stream);
            if request.target.contains("/blobs/") {
                stream.write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 100\r\n\r\nsome").unwrap();
            }
            told.send(()).unwrap();
            stream.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
            // Closed with bytes unread, a connection may end in a reset.
            match stream.read(&mut [0]) {
                Ok(0) => {}
                Err(error) if error.kind() == ErrorKind::ConnectionReset => {}
                other => panic!("{other:?}"),
            }
            told.send(()).unwrap();
        }
    });
    let pulling = Awaited::new(AsyncOciClient::new(http(), &host, "acme/tool"));
    pulling.runtime.block_on(async {
        let mut blob = pulling.client.open_blob(&blob_digest(b"x")).await.unwrap();
        assert_eq!(blob.chunk().await.unwrap().as_deref(), Some(&b"some"[..]));
        drop(blob);
        tokio::task::yield_now().await;
        closings.recv().unwrap();
        closings.recv_timeout(Duration::from_secs(5)).expect("the blob's connection is closed");

        let waiting = pulling.client.pull_manifest("1.0.0");
        sendable(&waiting);
        assert!(tokio::time::timeout(Duration::from_millis(200), waiting).await.is_err());
        tokio::task::yield_now().await;
        closings.recv().unwrap();
        closings.recv_timeout(Duration::from_secs(5)).expect("the manifest's connection is closed");
    });
}
