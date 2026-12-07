//! The origin: what it refuses before anything is read, and how it stops.

mod support;

use serde_json::{json, Value};
#[cfg(unix)]
use support::{free_port, Program};
use support::{text, workspace, Client, Running};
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

#[cfg(unix)]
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
    let basic = "Basic realm=\"telo-deploy\"";
    for (method, path, challenge) in [
        (Method::GET, "/v2/", basic),
        (Method::GET, "/v2/acme/shop/manifests/1.0.0?ns=ghcr.io", basic),
        (Method::GET, "/sources?url=https://example.com/a.tar.gz", basic),
        (Method::GET, "/agent/v1/desired", basic),
        (Method::PUT, "/agent/v1/closures/x", basic),
        (Method::POST, "/agent/v1/enroll", "Bearer realm=\"telo-deploy\""),
        (Method::GET, "/deploy/v1/projects", "Bearer realm=\"telo-deploy\", DPoP algs=\"ES256\""),
    ] {
        let request = telorun_http_transport::Request::builder().method(method).uri(format!("{base}{path}"));
        let answer = http.send(request.body(Body::empty()).unwrap(), Deadlines::default()).await.unwrap();
        let challenges: Vec<_> = answer.headers().get_all("www-authenticate").iter().collect();
        assert_eq!(answer.status(), 401, "{path}");
        assert_eq!(challenges, [challenge], "{path}");
    }
}

#[tokio::test]
async fn studio_is_served_at_the_origin_and_no_route_of_the_control_plane_is_shadowed() {
    let running = Running::sqlite().await;
    let get = |path: &str| {
        let url = format!("{}{path}", running.address);
        async move {
            let request = telorun_http_transport::http::Request::get(url).body(Body::empty()).unwrap();
            let answer = HttpClient::tcp(None, EgressPolicy::open()).send(request, Deadlines::default()).await.unwrap();
            let (head, body) = answer.into_parts();
            let kind = head.headers.get("content-type").map(|value| value.to_str().unwrap().to_owned());
            (head.status.as_u16(), kind, body.read_to_end(1 << 20).await.unwrap().to_vec())
        }
    };
    // A plain checkout's build embeds no web build, and says so at Studio's paths.
    let (status, kind, body) = get("/workspace/shop").await;
    assert_eq!((status, kind.as_deref()), (404, Some("text/html; charset=utf-8")));
    assert!(String::from_utf8(body).unwrap().contains("TELO_CONTROL_PLANE_STUDIO"));
    let (status, _, body) = get("/config.json").await;
    let config: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!((status, config), (200, json!({ "controlPlaneUrl": running.address, "accountsUrl": null })));
    for path in ["/.well-known/telo-deploy", "/.well-known/oauth-authorization-server", "/healthz"] {
        let (status, kind, _) = get(path).await;
        assert_eq!((status, kind.as_deref()), (200, Some("application/json")), "{path}");
    }
    // The control plane's own refusal, never Studio's page.
    for (path, refused) in [("/deploy/v1/nothing", 401), ("/.well-known/nothing", 404), ("/api/session", 404)] {
        let (status, kind, _) = get(path).await;
        assert_eq!((status, kind.as_deref()), (refused, Some("application/problem+json")), "{path}");
    }
}

/// A read of `path` at `running`, naming `host` as its `Host` where one is given.
async fn read_at(running: &Running, path: &str, host: Option<&str>) -> (u16, Vec<(String, String)>, String) {
    let mut request = telorun_http_transport::http::Request::get(format!("{}{path}", running.address));
    if let Some(host) = host {
        request = request.header("host", host);
    }
    let answer = HttpClient::tcp(None, EgressPolicy::open())
        .send(request.body(Body::empty()).unwrap(), Deadlines::default())
        .await
        .unwrap();
    let (head, body) = answer.into_parts();
    let headers = head.headers.iter().map(|(name, value)| (name.to_string(), value.to_str().unwrap().to_owned())).collect();
    (head.status.as_u16(), headers, String::from_utf8(body.read_to_end(1 << 20).await.unwrap().to_vec()).unwrap())
}

fn header_of<'a>(headers: &'a [(String, String)], name: &str) -> Option<&'a str> {
    headers.iter().find(|(header, _)| header == name).map(|(_, value)| value.as_str())
}

#[tokio::test]
async fn studio_at_its_own_host_is_all_that_host_answers_and_the_control_plane_s_host_sends_its_paths_there() {
    let mut options = support::Options::default();
    options.variables.push(("TELO_CONTROL_PLANE_STUDIO_URL", "https://studio.example.org".to_owned()));
    let running = Running::start(options).await.unwrap();
    let studio = Some("studio.example.org");
    let (status, _, body) = read_at(&running, "/config.json", Some("Studio.Example.org:443")).await;
    let config: Value = serde_json::from_str(&body).unwrap();
    assert_eq!((status, config), (200, json!({ "controlPlaneUrl": running.address, "accountsUrl": null })));
    for path in ["/.well-known/telo-deploy", "/healthz", "/sign-in", "/agent/install.sh"] {
        assert_eq!(read_at(&running, path, studio).await.0, 404, "{path}");
    }
    for (path, location) in [
        ("/", "https://studio.example.org/"),
        ("/config.json", "https://studio.example.org/config.json"),
        ("/assets/index-3f2a.js?v=1", "https://studio.example.org/assets/index-3f2a.js?v=1"),
    ] {
        let (status, headers, _) = read_at(&running, path, None).await;
        assert_eq!((status, header_of(&headers, "location")), (302, Some(location)), "{path}");
    }
    for path in ["/.well-known/telo-deploy", "/.well-known/oauth-authorization-server", "/sign-in"] {
        assert_eq!(read_at(&running, path, None).await.0, 200, "{path}");
    }
    // Its origin is the control plane's own Studio: shared with on credentialed routes, as the control plane's is.
    let preflight = telorun_http_transport::http::Request::builder()
        .method(Method::OPTIONS)
        .uri(format!("{}/oauth/token", running.address))
        .header("origin", "https://studio.example.org")
        .header("access-control-request-method", "POST")
        .body(Body::empty())
        .unwrap();
    let answer = HttpClient::tcp(None, EgressPolicy::open()).send(preflight, Deadlines::default()).await.unwrap();
    let allowed = answer.headers().get("access-control-allow-origin").map(|value| value.to_str().unwrap().to_owned());
    assert_eq!(allowed.as_deref(), Some("https://studio.example.org"));
}

#[tokio::test]
async fn studio_turned_off_answers_its_paths_with_how_studio_desktop_connects() {
    let mut options = support::Options::default();
    options.variables.push(("TELO_CONTROL_PLANE_STUDIO_ENABLED", "false".to_owned()));
    let running = Running::start(options).await.unwrap();
    for path in ["/", "/index.html", "/assets/index-3f2a.js", "/engine/x.wasm", "/config.json", "/workspace/shop"] {
        let (status, _, page) = read_at(&running, path, None).await;
        assert_eq!(status, 404, "{path}");
        assert!(page.contains("Studio is not served by this control plane."), "{path}: {page}");
        assert!(page.contains(&format!("<code>{}</code>", running.address)), "{page}");
    }
    for path in ["/.well-known/telo-deploy", "/.well-known/oauth-authorization-server", "/sign-in"] {
        assert_eq!(read_at(&running, path, None).await.0, 200, "{path}");
    }
}

#[tokio::test]
async fn a_studio_address_nothing_would_serve_refuses_the_start() {
    for (studio, enabled) in [("https://studio.example.org", "false"), ("https://telo.example.com", "true"), ("https://telo.example.com:8443", "true")] {
        let variables = vec![
            ("TELO_CONTROL_PLANE_STUDIO_URL", studio.to_owned()),
            ("TELO_CONTROL_PLANE_STUDIO_ENABLED", enabled.to_owned()),
        ];
        let public_url = Some("https://telo.example.com");
        let options = support::Options { variables, public_url, ..support::Options::default() };
        let refused = Running::start(options).await.err().unwrap();
        assert_eq!(refused.code, Some("studio_url_unserved"), "{refused}");
    }
}
