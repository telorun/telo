//! The session origin's admission: foreign origins, the byte channel's ticket,
//! and access tokens with their DPoP proofs and nonces.

mod common;

use common::{http, session, websocket, OWNER, STUDIO};
use futures_util::StreamExt;
use serde_json::{json, Value};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::Message;

fn shop() -> Value {
    json!([{ "name": "shop", "entry": "telo.yaml", "command": ["telo"], "inspectPort": 9230 }])
}

#[tokio::test]
async fn a_foreign_origin_is_refused_on_routes_and_on_the_byte_channel() {
    let workspace = tempfile::tempdir().unwrap();
    let session = session(workspace.path(), shop()).await;
    let answer = http(session.address, "GET", "/v1/sessions/k3x9q2/workspace", &[("Origin", "https://studio.attacker.example".into())], None).await;
    assert_eq!(answer.status, 403);
    assert_eq!(answer.json()["code"], "origin_not_allowed");
    assert_eq!(answer.header("Access-Control-Allow-Origin"), None);
    let (_, code) = websocket(session.address, "/v1/sessions/k3x9q2/io?app=shop&ticket=x", Some("https://studio.attacker.example"), vec![]).await;
    assert_eq!(code, Some(4403));
}

#[tokio::test]
async fn the_byte_channel_without_a_ticket_closes_4401() {
    let workspace = tempfile::tempdir().unwrap();
    let session = session(workspace.path(), shop()).await;
    let (_, code) = websocket(session.address, "/v1/sessions/k3x9q2/io?app=shop", Some(STUDIO), vec![]).await;
    assert_eq!(code, Some(4401));
}

#[tokio::test]
async fn a_ticket_admits_one_byte_channel() {
    let workspace = tempfile::tempdir().unwrap();
    let mut session = session(workspace.path(), shop()).await;
    let answer = session.call("POST", "/v1/sessions/k3x9q2/io-tickets", Some(r#"{"app":"shop"}"#)).await;
    assert_eq!(answer.status, 201, "{}", answer.body);
    assert_eq!(answer.header("Access-Control-Allow-Origin"), Some(STUDIO));
    let ticket = answer.json()["ticket"].as_str().unwrap().to_string();
    let path = format!("/v1/sessions/k3x9q2/io?app=shop&ticket={ticket}");

    let stream = tokio::net::TcpStream::connect(session.address).await.unwrap();
    let mut request = format!("ws://{}{path}", session.address).into_client_request().unwrap();
    request.headers_mut().insert("origin", HeaderValue::from_static(STUDIO));
    let (mut socket, _) = tokio_tungstenite::client_async(request, stream).await.unwrap();
    let Some(Ok(Message::Text(first))) = socket.next().await else { panic!("the channel says where it resumes") };
    assert_eq!(serde_json::from_str::<Value>(&first).unwrap(), json!({ "type": "seq", "seq": 0, "app": "shop" }));
    drop(socket);

    let (_, code) = websocket(session.address, &path, Some(STUDIO), vec![]).await;
    assert_eq!(code, Some(4403));
}

#[tokio::test]
async fn access_tokens_and_proofs_are_judged() {
    let workspace = tempfile::tempdir().unwrap();
    let session = session(workspace.path(), shop()).await;
    let path = "/v1/sessions/k3x9q2/workspace";
    let htu = format!("{}{path}", session.origin);
    let jkt = session.holder.jkt();
    let send = |token: String, proof: String| {
        let address = session.address;
        async move { http(address, "GET", path, &[("Authorization", format!("DPoP {token}")), ("DPoP", proof)], None).await }
    };

    // No nonce: told to use the current one.
    let token = session.issuer.access_token(OWNER, &session.origin, &jkt, json!({}));
    let answer = send(token.clone(), session.holder.proof("GET", &htu, &token, None, json!({}), json!({}))).await;
    assert_eq!(answer.status, 401);
    assert_eq!(answer.json()["code"], "use_dpop_nonce");
    assert_eq!(answer.header("WWW-Authenticate"), Some("DPoP algs=\"ES256\", error=\"use_dpop_nonce\""));
    let nonce = answer.header("DPoP-Nonce").unwrap().to_string();

    let proof = session.holder.proof("GET", &htu, &token, Some(&nonce), json!({}), json!({}));
    let answer = send(token.clone(), proof.clone()).await;
    assert_eq!(answer.status, 200, "{}", answer.body);
    assert_eq!(answer.json(), json!({ "files": [] }));

    // The same proof again: accepted once per front.
    let answer = send(token.clone(), proof).await;
    assert_eq!((answer.status, answer.json()["code"].clone()), (401, json!("invalid_dpop_proof")));
    assert_eq!(answer.json()["detail"], "the DPoP proof was used before");
    assert_eq!(answer.header("WWW-Authenticate"), Some("DPoP algs=\"ES256\", error=\"invalid_dpop_proof\""));

    // A token for another session's origin.
    let elsewhere = session.issuer.access_token(OWNER, "https://other.apps.example.com", &jkt, json!({}));
    let answer = send(elsewhere.clone(), session.holder.proof("GET", &htu, &elsewhere, Some(&nonce), json!({}), json!({}))).await;
    assert_eq!((answer.status, answer.json()["code"].clone()), (401, json!("invalid_token")));

    // A proof that names no key.
    let proof = session.holder.proof("GET", &htu, &token, Some(&nonce), json!({ "jwk": null }), json!({}));
    let answer = send(token.clone(), proof).await;
    assert_eq!((answer.status, answer.json()["code"].clone()), (401, json!("invalid_dpop_proof")));

    // A proof for another route.
    let proof = session.holder.proof("POST", &htu, &token, Some(&nonce), json!({}), json!({}));
    assert_eq!(send(token.clone(), proof).await.json()["code"], "invalid_dpop_proof");

    // A token living past the revocation bound.
    let long = session.issuer.access_token(OWNER, &session.origin, &jkt, json!({ "exp": common_now() + 3600 }));
    let answer = send(long.clone(), session.holder.proof("GET", &htu, &long, Some(&nonce), json!({}), json!({}))).await;
    assert_eq!(answer.json()["code"], "invalid_token");

    // Another account's token answers as a session that does not exist.
    let theirs = session.issuer.access_token("u_other", &session.origin, &jkt, json!({}));
    let answer = send(theirs.clone(), session.holder.proof("GET", &htu, &theirs, Some(&nonce), json!({}), json!({}))).await;
    assert_eq!((answer.status, answer.json()["code"].clone()), (404, json!("not_found")));

    // No token at all.
    let answer = http(session.address, "GET", path, &[], None).await;
    assert_eq!((answer.status, answer.header("WWW-Authenticate")), (401, Some("DPoP algs=\"ES256\"")));
}

fn common_now() -> i64 {
    telo_sessions::front::test_support::now()
}
