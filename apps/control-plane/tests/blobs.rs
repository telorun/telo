//! Blobs in a bucket, against an object store that checks what it is sent.

mod support;

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

use serde_json::json;
use support::{archive, workspace, Options, Running};
use telorun_http_transport::http::Method;
use telorun_http_transport::{serve, Body, IncomingBody, Listener, Request, Response, ServerOptions};

#[derive(Default)]
struct Bucket {
    objects: BTreeMap<String, Vec<u8>>,
    /// Statuses answered before anything else.
    failures: Vec<u16>,
}

async fn answered(bucket: Arc<Mutex<Bucket>>, request: Request<IncomingBody>) -> Response<Body> {
    let (head, body) = request.into_parts();
    let given = |name: &str| head.headers.get(name).and_then(|value| value.to_str().ok()).unwrap_or("").to_owned();
    let path = head.uri.path().to_owned();
    let status = |status: u16| Response::builder().status(status).body(Body::empty()).unwrap();
    assert!(path.starts_with("/blobs/telo/"), "{path}");
    assert!(given("authorization").starts_with("AWS4-HMAC-SHA256 Credential=key/"));
    assert_eq!(given("x-amz-content-sha256"), "UNSIGNED-PAYLOAD");
    if let Some(failure) = bucket.lock().unwrap().failures.pop() {
        return status(failure);
    }
    match head.method {
        Method::PUT => {
            // One whole object, of a length known before its first byte.
            assert!(body.size().is_some());
            let Ok(bytes) = body.read_to_end(1 << 30).await else { return status(400) };
            bucket.lock().unwrap().objects.insert(path, bytes.to_vec());
            status(200)
        }
        Method::GET => {
            let Some(bytes) = bucket.lock().unwrap().objects.get(&path).cloned() else { return status(404) };
            match given("range").strip_prefix("bytes=").and_then(|range| range.split_once('-')) {
                Some((from, to)) => {
                    let part = bytes[from.parse().unwrap()..=to.parse().unwrap()].to_vec();
                    Response::builder().status(206).body(part.into()).unwrap()
                }
                None => Response::new(bytes.into()),
            }
        }
        Method::DELETE => {
            bucket.lock().unwrap().objects.remove(&path);
            status(204)
        }
        _ => status(405),
    }
}

async fn in_a_bucket() -> (Running, Arc<Mutex<Bucket>>) {
    let bucket = Arc::new(Mutex::new(Bucket::default()));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let endpoint = format!("http://localhost:{}", listener.local_addr().unwrap().port());
    let of = Arc::clone(&bucket);
    let options = ServerOptions { body_bytes: 1 << 30, ..ServerOptions::default() };
    let handler = move |request, _| answered(Arc::clone(&of), request);
    tokio::spawn(serve(Listener::Tcp(listener), options, handler, std::future::pending()));
    let variables = vec![
        ("TELO_CONTROL_PLANE_BLOB_URL", format!("s3://blobs/telo?endpoint={endpoint}&region=eu-1")),
        ("AWS_ACCESS_KEY_ID", "key".to_owned()),
        ("AWS_SECRET_ACCESS_KEY", "secret".to_owned()),
    ];
    let running = Running::start(Options { variables, ..Options::default() }).await;
    (running.unwrap_or_else(|refusal| panic!("{refusal}")), bucket)
}

#[tokio::test]
async fn an_archive_is_one_object_read_by_ranges() {
    let (running, bucket) = in_a_bucket().await;
    let admin = running.admin().await;
    let of = workspace(&running, &admin).await;
    let content: Vec<u8> =
        (0..300_000_u32).flat_map(|number| number.wrapping_mul(2_654_435_761).to_be_bytes()).collect();
    let one = archive("Shop", &content);
    // Of a known length, and of none, which is spooled first.
    admin.put_archive(&of.project, &one.digest, one.bytes.clone()).await.ok();
    let path = format!("projects/{}/archives/{}", of.project, one.digest);
    bucket.lock().unwrap().failures.push(503);
    assert_eq!(admin.get(&path).await.bytes, one.bytes);
    let request = admin.request(Method::GET, &path).header("range", "bytes=100-199").body(Body::empty());
    assert_eq!(admin.send(request.unwrap()).await.bytes, one.bytes[100..200]);
    let other = archive("Shop", &content[1..]);
    let (mut sender, body) = Body::channel(None);
    let pieces: Vec<Vec<u8>> = other.bytes.chunks(50_000).map(<[u8]>::to_vec).collect();
    tokio::spawn(async move {
        for piece in pieces {
            assert!(sender.send(piece).await);
        }
        sender.finish().await;
    });
    assert_eq!(admin.put_archive(&of.project, &other.digest, body).await.status, 201);
    assert_eq!(bucket.lock().unwrap().objects.len(), 2);
    assert_eq!(std::fs::read_dir(running.state.join("spool")).unwrap().count(), 0);
}

#[tokio::test]
async fn nothing_of_a_refused_archive_is_an_object() {
    let (running, bucket) = in_a_bucket().await;
    let admin = running.admin().await;
    let of = workspace(&running, &admin).await;
    let one = archive("Shop", &[9; 400_000]);
    let wrong = archive("Shop", b"x").digest;
    let refused = admin.put_archive(&of.project, &wrong, one.bytes.clone()).await;
    assert_eq!(refused.refused(), (422, "archive_digest_mismatch"));
    assert!(bucket.lock().unwrap().objects.is_empty());
    bucket.lock().unwrap().failures.push(507);
    let full = admin.put_archive(&of.project, &one.digest, one.bytes.clone()).await;
    assert_eq!(full.refused(), (507, "storage_full"));
    bucket.lock().unwrap().failures.push(503);
    let busy = admin.put_archive(&of.project, &one.digest, one.bytes.clone()).await;
    assert_eq!((busy.refused(), busy.headers.contains_key("retry-after")), ((503, "internal_error"), true));
    let found = admin.get(&format!("projects/{}/archives/{}", of.project, one.digest)).await;
    assert_eq!((found.status, &found.body["code"]), (404, &json!("not_found")));
}

#[tokio::test]
async fn a_chunk_the_store_has_no_room_for_is_refused_and_the_same_number_is_taken_after() {
    use telo_deploy_agent_protocol::fake_agent::FakeAgentOptions;
    use telo_deploy_agent_protocol::{agent_url, content_digest, AgentRequestId, VOLUME_COPY_MEDIA_TYPE};
    let (running, bucket) = in_a_bucket().await;
    let admin = running.admin().await;
    let sender = support::enrolled_agent(&admin, "eu-1", FakeAgentOptions::default()).await;
    let receiver = support::enrolled_agent(&admin, "eu-2", FakeAgentOptions::default()).await;
    let (from, to) = (sender.target_id().to_owned(), receiver.target_id().to_owned());
    let begun: Result<_, telo_control_plane::error::Failure> = telo_control_plane::in_write!(&running.host.store, tx => {
        telo_control_plane::model::copies::begin_copy(&tx, "vol_1111111111111111111111", "env_1111111111111111111111",
            Some("dpl_1111111111111111111111"), &from, &to, false).await
    });
    let copy = begun.unwrap().id;
    let bytes = b"chunk 1".to_vec();
    let digest: [u8; 32] = aws_lc_rs::digest::digest(&aws_lc_rs::digest::SHA256, &bytes).as_ref().try_into().unwrap();
    let put = || {
        let url = agent_url(&running.address, AgentRequestId::PutVolumeCopyChunk, &[("copy", &copy), ("n", "1")], &[]);
        Request::put(url.unwrap())
            .header("authorization", sender.authorization())
            .header("content-type", VOLUME_COPY_MEDIA_TYPE)
            .header("content-digest", content_digest(&digest))
            .body(Body::from(bytes.clone()))
            .unwrap()
    };
    let client = telorun_http_transport::HttpClient::tcp(None, telorun_http_transport::EgressPolicy::open());
    bucket.lock().unwrap().failures.push(507);
    let full = client.send(put(), telorun_http_transport::Deadlines::default()).await.unwrap();
    let status = full.status().as_u16();
    let problem: serde_json::Value =
        serde_json::from_slice(&full.into_body().read_to_end(1 << 20).await.unwrap()).unwrap();
    assert_eq!((status, &problem["code"]), (507, &json!("storage_full")), "{problem}");
    assert!(bucket.lock().unwrap().objects.is_empty());
    let stored = client.send(put(), telorun_http_transport::Deadlines::default()).await.unwrap();
    assert_eq!(stored.status().as_u16(), 201);
}
