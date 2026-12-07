//! A configured in-process front and a plain HTTP/1.1 client for its routes.
#![allow(dead_code)]

use std::net::SocketAddr;
use std::path::Path;
use std::sync::Arc;

use futures_util::StreamExt;
use serde_json::{json, Value};
use telo_sessions::front::test_support::{start_front, FakeAgent, TestHolder, TestIssuer};
use telo_sessions::front::Front;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::Message;

pub const TOKEN: &str = "control-token";
pub const OWNER: &str = "u_7f2a";
pub const STUDIO: &str = "https://telo.apps.example.com";
pub const ISSUER: &str = "https://telo.apps.example.com";

pub struct Session {
    pub front: Arc<Front>,
    pub address: SocketAddr,
    pub agent: FakeAgent,
    pub issuer: TestIssuer,
    pub holder: TestHolder,
    /// This session's origin, as tokens and proofs name it.
    pub origin: String,
}

pub fn desired(origin: &str, issuer: &TestIssuer, apps: Value) -> Value {
    desired_with_agent(origin, issuer, apps, Value::Null)
}

pub fn desired_with_agent(origin: &str, issuer: &TestIssuer, apps: Value, agent: Value) -> Value {
    json!({
        "type": "desired",
        "sessionId": "k3x9q2",
        "owner": OWNER,
        "origin": origin,
        "issuer": issuer.issuer,
        "keys": issuer.jwks(),
        "origins": [STUDIO],
        "reloadsPerMinute": 60,
        "apps": apps,
        "agent": agent,
    })
}

pub async fn session(workspace: &Path, apps: Value) -> Session {
    let (front, address, control) = start_front(workspace.to_path_buf(), TOKEN, env!("CARGO_BIN_EXE_supervisor")).await;
    let mut agent = FakeAgent::connect(control, TOKEN).await;
    agent.attach(0).await;
    let issuer = TestIssuer::new(ISSUER);
    let origin = format!("http://{address}");
    let count = apps.as_array().map_or(0, Vec::len);
    agent.send(desired(&origin, &issuer, apps)).await;
    for _ in 0..count {
        agent.event(|event| event["type"] == "app" && event["state"] == "ready").await;
    }
    Session { front, address, agent, issuer, holder: TestHolder::new(), origin }
}

pub struct Answer {
    pub status: u16,
    pub headers: Vec<(String, String)>,
    pub body: String,
}

impl Answer {
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers.iter().find(|(key, _)| key.eq_ignore_ascii_case(name)).map(|(_, value)| value.as_str())
    }

    pub fn json(&self) -> Value {
        serde_json::from_str(&self.body).unwrap_or_else(|_| panic!("not JSON: {:?}", self.body))
    }
}

pub async fn http(address: SocketAddr, method: &str, path: &str, headers: &[(&str, String)], body: Option<&str>) -> Answer {
    let mut stream = TcpStream::connect(address).await.unwrap();
    let mut request = format!("{method} {path} HTTP/1.1\r\nHost: {address}\r\nConnection: close\r\n");
    for (name, value) in headers {
        request.push_str(&format!("{name}: {value}\r\n"));
    }
    if let Some(body) = body {
        request.push_str(&format!("Content-Type: application/json\r\nContent-Length: {}\r\n", body.len()));
    }
    request.push_str("\r\n");
    request.push_str(body.unwrap_or(""));
    stream.write_all(request.as_bytes()).await.unwrap();
    let mut raw = Vec::new();
    stream.read_to_end(&mut raw).await.unwrap();
    parse(&String::from_utf8_lossy(&raw))
}

pub fn parse(raw: &str) -> Answer {
    let (head, body) = raw.split_once("\r\n\r\n").unwrap_or((raw, ""));
    let mut lines = head.split("\r\n");
    let status = lines.next().unwrap().split(' ').nth(1).unwrap().parse().unwrap();
    let headers = lines.filter_map(|line| line.split_once(": ")).map(|(k, v)| (k.to_string(), v.to_string())).collect();
    Answer { status, headers, body: body.to_string() }
}

impl Session {
    /// An authenticated request, after taking the nonce the front asks for.
    pub async fn call(&mut self, method: &str, path: &str, body: Option<&str>) -> Answer {
        let token = self.issuer.access_token(OWNER, &self.origin, &self.holder.jkt(), json!({}));
        let htu = format!("{}{path}", self.origin).split('?').next().unwrap().to_string();
        let first = self.holder.proof(method, &htu, &token, None, json!({}), json!({}));
        let headers = vec![("Origin", STUDIO.to_string()), ("Authorization", format!("DPoP {token}")), ("DPoP", first)];
        let answer = http(self.address, method, path, &headers, body).await;
        assert_eq!(answer.status, 401, "{}", answer.body);
        let nonce = answer.header("DPoP-Nonce").unwrap().to_string();
        let proof = self.holder.proof(method, &htu, &token, Some(&nonce), json!({}), json!({}));
        let headers = vec![("Origin", STUDIO.to_string()), ("Authorization", format!("DPoP {token}")), ("DPoP", proof)];
        http(self.address, method, path, &headers, body).await
    }
}

/// Opens `path` as a WebSocket with `origin`; the messages it got and its close code.
pub async fn websocket(address: SocketAddr, path: &str, origin: Option<&str>, send: Vec<Message>) -> (Vec<Message>, Option<u16>) {
    let stream = TcpStream::connect(address).await.unwrap();
    let mut request = format!("ws://{address}{path}").into_client_request().unwrap();
    if let Some(origin) = origin {
        request.headers_mut().insert("origin", HeaderValue::from_str(origin).unwrap());
    }
    let (mut socket, _) = tokio_tungstenite::client_async(request, stream).await.unwrap();
    for message in send {
        futures_util::SinkExt::send(&mut socket, message).await.unwrap();
    }
    let mut received = Vec::new();
    loop {
        match tokio::time::timeout(std::time::Duration::from_secs(5), socket.next()).await {
            Ok(Some(Ok(Message::Close(frame)))) => return (received, frame.map(|frame| u16::from(frame.code))),
            Ok(Some(Ok(message))) => received.push(message),
            Ok(_) => return (received, None),
            Err(_) => return (received, None),
        }
    }
}
