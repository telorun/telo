//! The front answers every refusal as an RFC 9457 problem, and bounds a request body as the runner protocol's `limits` say.

mod common;

use common::{http, session, OWNER, STUDIO};
use serde_json::{json, Value};

fn shop() -> Value {
    json!([{ "name": "shop", "entry": "telo.yaml", "command": ["telo"], "inspectPort": 9230 }])
}

fn limits() -> Value {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../runner-protocol/vectors/workspace.json");
    serde_json::from_str::<Value>(&std::fs::read_to_string(path).unwrap()).unwrap()["limits"].clone()
}

#[tokio::test]
async fn a_change_set_that_is_not_its_shape_is_a_problem_naming_each_member() {
    let workspace = tempfile::tempdir().unwrap();
    let mut session = session(workspace.path(), shop()).await;
    let answer = session.call("POST", "/v1/sessions/k3x9q2/workspace", Some(r#"{"write":[{"path":"a.yaml"}],"extra":1}"#)).await;
    assert_eq!(answer.status, 400);
    assert_eq!(answer.header("Content-Type"), Some("application/problem+json"));
    let body = answer.json();
    assert_eq!((&body["type"], &body["title"], &body["status"], &body["code"]), (&json!("about:blank"), &json!("Bad Request"), &json!(400), &json!("validation_failed")));
    assert!(body["detail"].is_string());
    let mut pointers: Vec<&str> = body["errors"].as_array().unwrap().iter().map(|error| error["pointer"].as_str().unwrap()).collect();
    pointers.sort_unstable();
    assert_eq!(pointers, ["/body/extra", "/body/write/0/content"]);
}

#[tokio::test]
async fn a_body_past_the_bound_is_413() {
    let limits = limits();
    let bound = limits["maxBodyBytes"].as_u64().unwrap() as usize;
    assert_eq!(bound, telo_sessions::front::http::MAX_BODY_BYTES);
    let workspace = tempfile::tempdir().unwrap();
    let mut session = session(workspace.path(), shop()).await;
    let path = "/v1/sessions/k3x9q2/workspace";
    let nonce = session.call("GET", path, None).await.header("DPoP-Nonce").unwrap().to_string();
    let token = session.issuer.access_token(OWNER, &session.origin, &session.holder.jkt(), json!({}));
    let proof = session.holder.proof("POST", &format!("{}{path}", session.origin), &token, Some(&nonce), json!({}), json!({}));
    let headers = [("Origin", STUDIO.to_string()), ("Authorization", format!("DPoP {token}")), ("DPoP", proof)];
    let mut body = String::from(r#"{"write":[{"path":"big.txt","content":""#);
    body.push_str(&"a".repeat(bound));
    body.push_str(r#""}]}"#);
    let answer = http(session.address, "POST", path, &headers, Some(&body)).await;
    let problem = answer.json();
    assert_eq!((answer.status, &problem["code"]), (limits["bodyTooLarge"]["status"].as_u64().unwrap() as u16, &limits["bodyTooLarge"]["code"]));
}
