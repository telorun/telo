//! The origin: what it refuses before anything is read, and how it stops.

mod support;

use serde_json::{json, Value};
use support::{free_port, text, workspace, Client, Program, Running};
use telo_control_plane::bounds::{JSON_BODIES_BYTES, JSON_BODY_BYTES, UPLOADS};
use telorun_http_transport::http::Method;
use telorun_http_transport::{Body, Deadlines, EgressPolicy, HttpClient};

#[tokio::test]
async fn what_the_host_has_no_room_for_is_busy_and_not_lost() {
    let running = Running::sqlite().await;
    let admin = running.admin().await;
    let of = workspace(&running, &admin).await;
    let limits = &running.host.limits;
    let uploads = limits.uploads.clone().try_acquire_many_owned(UPLOADS as u32).unwrap();
    let one = support::archive("Shop", b"x");
    let busy = admin.put_archive(&of.project, &one.digest, one.bytes.clone()).await;
    assert_eq!((busy.refused(), busy.headers.contains_key("retry-after")), ((503, "overloaded"), true));
    drop(uploads);
    admin.put_archive(&of.project, &one.digest, one.bytes.clone()).await.ok();
    let room = limits.json_bytes.clone().try_acquire_many_owned(JSON_BODIES_BYTES as u32).unwrap();
    assert_eq!(admin.post("projects", json!({ "name": "B" })).await.refused(), (503, "overloaded"));
    drop(room);
    admin.post("projects", json!({ "name": "B" })).await.ok();
}

#[tokio::test]
async fn a_body_that_is_not_the_request_s_is_malformed() {
    let running = Running::sqlite().await;
    let admin = running.admin().await;
    let send = |content_type: &'static str, body: Vec<u8>| {
        let request = admin.request(Method::POST, "projects").header("content-type", content_type);
        let (admin, request) = (admin.clone(), request.body(body.into()).unwrap());
        async move { admin.send(request).await }
    };
    for (content_type, body) in [
        ("text/plain", b"{}".to_vec()),
        ("application/json", b"{".to_vec()),
        ("application/json", b"\xff".to_vec()),
        ("application/json", vec![b' '; JSON_BODY_BYTES as usize + 1]),
    ] {
        assert_eq!(send(content_type, body).await.refused(), (400, "validation_failed"));
    }
    let deep = format!("{}{}", "[".repeat(100_000), "]".repeat(100_000)).into_bytes();
    assert_eq!(send("application/json", deep).await.refused(), (400, "validation_failed"));
    for path in ["nowhere", "projects/%zz", "projects/a%2Fb/stages/x/y"] {
        assert_eq!(admin.get(path).await.refused(), (404, "not_found"), "{path}");
    }
}

#[tokio::test]
async fn a_refusal_comes_before_what_it_outranks() {
    let running = Running::sqlite().await;
    let admin = running.admin().await;
    let of = workspace(&running, &admin).await;
    let body = json!({ "name": "viewer", "role": "viewer" });
    let viewer = admin.with_token(&text(&admin.post("tokens", body).await.ok(), "token"));
    let none = "app_0000000000000000000000";
    let patch = |client: &Client, app: &str, body: Value| {
        let (client, path) = (client.clone(), format!("apps/{app}"));
        async move { client.json(Method::PATCH, &path, &[], body).await }
    };
    // The shape, what there is, who may, the precondition.
    assert_eq!(patch(&viewer, none, json!({ "nobody": 1 })).await.refused(), (400, "validation_failed"));
    assert_eq!(patch(&viewer, none, json!({ "name": "B" })).await.refused(), (404, "not_found"));
    assert_eq!(patch(&viewer, &of.app, json!({ "name": "B" })).await.refused(), (403, "insufficient_role"));
    assert_eq!(patch(&admin, &of.app, json!({ "name": "B" })).await.refused(), (428, "precondition_required"));
    // What is not served, before a body that is malformed.
    let placement = json!({ "name": "B", "placement": { "kind": "subscription", "subscriptionId": none } });
    let stage = admin.post(&format!("projects/{}/stages", of.project), placement).await;
    let feature = json!("placements.subscription");
    assert_eq!((stage.refused(), &stage.body["feature"]), ((404, "feature_unsupported"), &feature));
    assert_eq!(Client::of(&running.address).get("nowhere").await.refused(), (401, "unauthorized"));
}

#[tokio::test]
async fn a_stop_lets_what_is_in_flight_end() {
    let port = free_port();
    let address = format!("http://localhost:{port}");
    let mut program = Program::start(&address, port, Vec::new());
    program.ready().await;
    let code = program.command(&["sign-in"]).trim().rsplit(' ').next().unwrap().to_owned();
    let issued = Client::of(&address).exchange("sign-in", json!({ "code": code })).await.ok();
    let admin = Client::of(&address).with_token(issued["token"].as_str().unwrap());
    let (mut sender, body) = Body::channel(None);
    let request = admin.request(Method::POST, "projects").header("content-type", "application/json");
    let request = request.body(body).unwrap();
    let http = HttpClient::tcp(None, EgressPolicy::open());
    let answering = tokio::spawn(async move { http.send(request, Deadlines::default()).await.unwrap().status() });
    assert!(sender.send("{ \"name\":").await);
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    let stopping = tokio::task::spawn_blocking(move || program.stop().success());
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    let refused = HttpClient::tcp(None, EgressPolicy::open());
    let next = telorun_http_transport::Request::get(format!("{address}/healthz")).body(Body::empty()).unwrap();
    assert!(refused.send(next, Deadlines::default()).await.is_err());
    assert!(sender.send(" \"Late\" }").await);
    sender.finish().await;
    assert_eq!(answering.await.unwrap(), 201);
    assert!(stopping.await.unwrap());
}

#[tokio::test]
async fn a_request_without_a_credential_is_asked_for_its_route_s_own() {
    let running = Running::sqlite().await;
    let http = HttpClient::tcp(None, EgressPolicy::open());
    let base = &running.address;
    for (method, path, scheme) in [
        (Method::GET, "/v2/", "Basic"),
        (Method::GET, "/v2/acme/shop/manifests/1.0.0?ns=ghcr.io", "Basic"),
        (Method::GET, "/sources?url=https://example.com/a.tar.gz", "Basic"),
        (Method::GET, "/agent/v1/desired", "Basic"),
        (Method::PUT, "/agent/v1/closures/x", "Basic"),
        (Method::POST, "/agent/v1/enroll", "Bearer"),
        (Method::GET, "/deploy/v1/projects", "Bearer"),
    ] {
        let request = telorun_http_transport::Request::builder().method(method).uri(format!("{base}{path}"));
        let answer = http.send(request.body(Body::empty()).unwrap(), Deadlines::default()).await.unwrap();
        let challenges: Vec<_> = answer.headers().get_all("www-authenticate").iter().collect();
        assert_eq!(answer.status(), 401, "{path}");
        assert_eq!(challenges, [&format!("{scheme} realm=\"telo-deploy\"")], "{path}");
    }
}
