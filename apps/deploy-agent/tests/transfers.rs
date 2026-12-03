//! Closures as they arrive: cut off, altered, and hostile.

use std::io::Write;
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

use telo_deploy_agent::control_plane::ControlPlane;
use telo_deploy_agent::driver::Session;
use telo_deploy_agent::machine::closures::{Closures, MaterialError};
use telo_deploy_agent::machine::tree::Hasher;
use telo_deploy_agent_protocol::{ClosureReference, SealingKeyPair};
use telorun_application_archive::{pack_archive, ArchiveFile, ArchiveInput, PackOptions};
use telorun_http_transport::{Body, EgressPolicy, HttpClient, Listener, Request, Response, ServerOptions};

const KEY: &str = "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

const DOCUMENT: &str = r#"{"format":1,"entry":"app/telo.yaml","application":{"name":"Shop","version":"1.0.0"},"inputs":{"variables":[]},"needs":{"needs":[]}}"#;

fn packed() -> (String, Vec<u8>) {
    packed_with(DOCUMENT)
}

/// A closure of `document` and something that does not compress, so that it arrives in pieces.
fn packed_with(document: &str) -> (String, Vec<u8>) {
    let mut noise = vec![0u8; 300_000];
    let mut state = 7u32;
    for byte in &mut noise {
        state = state.wrapping_mul(1_103_515_245).wrapping_add(12_345);
        *byte = (state >> 16) as u8;
    }
    let file = |path: &str, size: usize| {
        ArchiveInput::File(ArchiveFile { path: path.into(), executable: false, size: size as u64 })
    };
    let files = vec![file("closure.json", document.len()), file("noise", noise.len())];
    let options = PackOptions { files, index: None, links: true, bounds: None };
    let mut bytes = Vec::new();
    let open = |file: &ArchiveFile| Ok(if file.path == "noise" { noise.as_slice() } else { document.as_bytes() });
    let result = pack_archive::<Hasher, _>(options, open, &mut bytes).unwrap();
    (result.digest, bytes)
}

/// A control plane that has one closure, and gives a third of what is left of it at a time.
async fn serving(bytes: Vec<u8>, asked: Arc<AtomicUsize>) -> Session {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = format!("http://localhost:{}", listener.local_addr().unwrap().port());
    let bytes = Arc::new(bytes);
    let handler = move |request: Request<telorun_http_transport::IncomingBody>, _| {
        let (bytes, asked) = (Arc::clone(&bytes), Arc::clone(&asked));
        async move {
            asked.fetch_add(1, Ordering::SeqCst);
            let range = request.headers().get("range").map(|range| range.to_str().unwrap().to_owned());
            let from: usize = range.as_deref().map_or(0, |range| range[6..range.len() - 1].parse().unwrap());
            let rest = bytes[from.min(bytes.len())..].to_vec();
            let (mut sender, body) = Body::channel(Some(rest.len() as u64));
            tokio::spawn(async move {
                let some = if rest.len() > 50_000 { &rest[..rest.len() / 2] } else { &rest[..] };
                sender.send(some.to_vec()).await;
                if some.len() == rest.len() {
                    return sender.finish().await;
                }
                // Cut off once that has gone out.
                tokio::time::sleep(std::time::Duration::from_millis(50)).await;
            });
            let mut answer = Response::new(body);
            if from > 0 {
                *answer.status_mut() = telorun_http_transport::http::StatusCode::PARTIAL_CONTENT;
            }
            answer
        }
    };
    tokio::spawn(async move {
        telorun_http_transport::serve(
            Listener::Tcp(listener),
            ServerOptions::default(),
            handler,
            std::future::pending(),
        )
        .await;
    });
    let http = HttpClient::tcp(None, EgressPolicy::open());
    Session {
        control_plane: ControlPlane::new(&address, "agt_aaaaaaaaaa", "secret", http),
        keys: SealingKeyPair::generate().unwrap(),
        target_id: "tgt_aaaaaaaaaa".into(),
    }
}

fn names(path: &Path) -> Vec<String> {
    let mut names: Vec<_> =
        std::fs::read_dir(path).unwrap().map(|entry| entry.unwrap().file_name().into_string().unwrap()).collect();
    names.sort();
    names
}

#[tokio::test]
async fn one_that_is_cut_off_goes_on_where_it_was() {
    let (digest, bytes) = packed();
    let asked = Arc::new(AtomicUsize::new(0));
    let session = serving(bytes.clone(), Arc::clone(&asked)).await;
    let state = tempfile::tempdir().unwrap();
    let closures = Closures::new(state.path());
    let closure = ClosureReference { key: KEY.into(), digest, bytes: bytes.len() as u64, missing: false };
    let (path, unpacked) = closures.fetched(&session, &closure).await.unwrap();
    assert_eq!(names(&path), ["closure.json", "noise"]);
    let contract = unpacked.unwrap().1;
    assert_eq!((contract.application.version.as_deref(), contract.entry.as_str()), (Some("1.0.0"), "app/telo.yaml"));
    assert!(asked.load(Ordering::SeqCst) > 3);
    assert_eq!(names(path.parent().unwrap()).len(), 1);
    // What is there is asked for no more.
    let before = asked.load(Ordering::SeqCst);
    closures.ensure(&session, &closure).await.unwrap();
    assert_eq!(asked.load(Ordering::SeqCst), before);
}

/// A gzipped tar of a link out of the tree, and a file below it.
fn hostile() -> Vec<u8> {
    let entry = |name: &str, kind: u8, target: &str, content: &[u8]| {
        let mut header = vec![0; 512];
        let mut put = |at: usize, text: &str| header[at..at + text.len()].copy_from_slice(text.as_bytes());
        put(0, name);
        put(100, "0000644");
        put(108, "0000000");
        put(116, "0000000");
        put(124, &format!("{:011o}", content.len()));
        put(136, "00000000000");
        put(148, "        ");
        put(157, target);
        put(257, "ustar\u{0}00");
        header[156] = kind;
        let sum: u32 = header.iter().map(|byte| u32::from(*byte)).sum();
        header[148..156].copy_from_slice(format!("{sum:06o}\0 ").as_bytes());
        header.extend_from_slice(content);
        header.resize(header.len().next_multiple_of(512), 0);
        header
    };
    let tar = [entry("a", b'2', "../..", b""), entry("a/evil", b'0', "", b"evil"), vec![0; 1024]].concat();
    let mut gzip = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
    gzip.write_all(&tar).unwrap();
    gzip.finish().unwrap()
}

#[tokio::test]
async fn what_is_not_the_closure_is_refused_and_leaves_nothing() {
    let (digest, mut altered) = packed();
    let middle = altered.len() / 2;
    altered[middle] ^= 1;
    // Whole and of its digest, but with a closure.json that does not read.
    let unread = packed_with("{");
    for (digest, bytes) in [(digest.clone(), altered), (digest, hostile()), unread] {
        let session = serving(bytes.clone(), Arc::default()).await;
        let state = tempfile::tempdir().unwrap();
        let closures = Closures::new(state.path());
        let closure =
            ClosureReference { key: KEY.into(), digest: digest.clone(), bytes: bytes.len() as u64, missing: false };
        let refused = closures.ensure(&session, &closure).await.unwrap_err();
        assert!(matches!(refused, MaterialError::Refused(_)), "{refused:?}");
        assert_eq!(names(state.path()), ["closures"]);
        assert_eq!(names(&state.path().join("closures")), Vec::<String>::new());
    }
    // One that goes on past what it is said to have is refused as it arrives.
    let (digest, bytes) = packed();
    let session = serving(bytes, Arc::default()).await;
    let state = tempfile::tempdir().unwrap();
    let closure = ClosureReference { key: KEY.into(), digest, bytes: 1000, missing: false };
    let refused = Closures::new(state.path()).ensure(&session, &closure).await.unwrap_err();
    assert!(matches!(refused, MaterialError::Refused(_)), "{refused:?}");
}

/// A control plane that stores what it is sent: each request's fencing token and digest, and the bytes.
async fn storing(sent: Arc<std::sync::Mutex<Vec<(Option<String>, String, Vec<u8>)>>>) -> Session {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = format!("http://localhost:{}", listener.local_addr().unwrap().port());
    let handler = move |request: Request<telorun_http_transport::IncomingBody>, _| {
        let sent = Arc::clone(&sent);
        async move {
            let (token, digest, key) = {
                let header = |name: &str| request.headers().get(name).map(|value| value.to_str().unwrap().to_owned());
                let key = request.uri().path().rsplit('/').next().unwrap().to_owned();
                (header("telo-fencing-token"), header("telo-closure-digest").unwrap(), key)
            };
            let bytes = request.into_body().read_to_end(1 << 26).await.unwrap().to_vec();
            sent.lock().unwrap().push((token, digest.clone(), bytes));
            let stored = format!(r#"{{"key":"{}","digest":"{digest}","stored":true}}"#, key.replace("%3A", ":"));
            let mut answer = Response::new(Body::from(stored.into_bytes()));
            *answer.status_mut() = telorun_http_transport::http::StatusCode::CREATED;
            answer
        }
    };
    tokio::spawn(async move {
        telorun_http_transport::serve(
            Listener::Tcp(listener),
            ServerOptions::default(),
            handler,
            std::future::pending(),
        )
        .await;
    });
    let http = HttpClient::tcp(None, EgressPolicy::open());
    Session {
        control_plane: ControlPlane::new(&address, "agt_aaaaaaaaaa", "secret", http),
        keys: SealingKeyPair::generate().unwrap(),
        target_id: "tgt_aaaaaaaaaa".into(),
    }
}

#[tokio::test]
async fn one_the_control_plane_lacks_is_sent_whole_again_without_a_token() {
    let (digest, bytes) = packed();
    let session = serving(bytes.clone(), Arc::default()).await;
    let state = tempfile::tempdir().unwrap();
    let closures = Closures::new(state.path());
    let closure =
        ClosureReference { key: KEY.into(), digest: digest.clone(), bytes: bytes.len() as u64, missing: true };
    closures.ensure(&session, &closure).await.unwrap();
    let sent = Arc::default();
    let control_plane = storing(Arc::clone(&sent)).await;
    // The agent's one thread sends it.
    tokio::task::LocalSet::new().run_until(closures.send(&control_plane, &closure)).await.unwrap();
    let sent = sent.lock().unwrap();
    let (token, told, body) = &sent[0];
    assert_eq!((token, told), (&None, &digest));
    // Packed again it is the same closure, and nothing of the packing is left beside it.
    let mut reader =
        telorun_application_archive::ArchiveReader::<Hasher>::new(telorun_application_archive::UnpackOptions {
            expected_digest: digest.clone(),
            links: true,
            bounds: None,
        });
    let mut input: &[u8] = body;
    while !matches!(reader.next_event(&mut input).unwrap(), telorun_application_archive::ArchiveEvent::NeedInput {}) {}
    reader.finish().unwrap();
    assert_eq!(names(&state.path().join("closures")), [digest[7..].to_owned()]);
}
