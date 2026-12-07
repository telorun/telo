//! Requests, switched connections and streamed bodies, sent on by their host.

mod support;

use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use support::*;
use telorun_http_transport::http::{header, HeaderMap, StatusCode};
use telorun_http_transport::*;
use tokio::net::TcpStream;
use tokio::sync::oneshot;
use tokio::time::timeout;
use tokio_tungstenite::tungstenite::handshake::derive_accept_key;
use tokio_tungstenite::tungstenite::protocol::Role;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::WebSocketStream;

/// An upstream answering its name and what it was sent.
async fn telling(name: &'static str) -> std::net::SocketAddr {
    upstream(move |request, _| async move {
        let (head, body) = request.into_parts();
        let body = body.read_to_end(1 << 20).await.unwrap();
        let has = |name: &str| head.headers.contains_key(name);
        let told = json!({
            "upstream": name,
            "method": head.method.as_str(),
            "target": head.uri.to_string(),
            "host": head.headers[header::HOST].to_str().unwrap(),
            "body": String::from_utf8(body.to_vec()).unwrap(),
            "hopByHop": has("x-hop") || has("keep-alive") || has("te"),
        });
        Response::new(Body::from(told.to_string()))
    })
    .await
}

#[tokio::test]
async fn sends_a_request_as_it_stands_to_the_upstream_its_host_leads_to() {
    let (a, b) = (telling("a").await, telling("b").await);
    let router = proxied(routed(&[("session-a.example", a), ("Session-B.example", b)])).await;
    let mut request = asked(router, "SESSION-A.Example:8443", "/p/q?r=1");
    *request.method_mut() = http::Method::POST;
    *request.body_mut() = Body::from("sent".to_owned());
    for (name, value) in [("connection", "x-hop"), ("x-hop", "1"), ("keep-alive", "timeout=5"), ("te", "trailers")] {
        request.headers_mut().insert(name, value.parse().unwrap());
    }
    let told: Value = serde_json::from_str(&text(client().send(request, Deadlines::default()).await.unwrap()).await).unwrap();
    let expected = json!({
        "upstream": "a", "method": "POST", "target": "/p/q?r=1", "host": "SESSION-A.Example:8443", "body": "sent", "hopByHop": false,
    });
    assert_eq!(told, expected);
    let told: Value = serde_json::from_str(&text(client().send(asked(router, "session-b.example", "/"), Deadlines::default()).await.unwrap()).await).unwrap();
    assert_eq!(told["upstream"], "b");
}

#[tokio::test]
async fn answers_a_host_with_no_route_404_host_unrouted() {
    let a = telling("a").await;
    let router = proxied(routed(&[("session-a.example", a)])).await;
    for host in ["session-b.example", "a.session-a.example", "session-a.example.", "127.0.0.1"] {
        let response = client().send(asked(router, host, "/"), Deadlines::default()).await.unwrap();
        assert_eq!(response.status(), StatusCode::NOT_FOUND, "{host}");
        assert_eq!(response.headers()[header::CONTENT_TYPE], "application/problem+json");
        let problem: Value = serde_json::from_str(&text(response).await).unwrap();
        let expected = json!({
            "type": "about:blank", "title": "Not Found", "status": 404, "code": "host_unrouted",
            "detail": "Nothing is routed at this host.",
        });
        assert_eq!(problem, expected, "{host}");
    }
}

#[tokio::test]
async fn answers_502_upstream_unreachable_for_an_upstream_that_accepts_nothing() {
    let closed = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap().local_addr().unwrap();
    let router = proxied(routed(&[("session-a.example", closed)])).await;
    let response = client().send(asked(router, "session-a.example", "/"), Deadlines::default()).await.unwrap();
    assert_eq!(response.status(), StatusCode::BAD_GATEWAY);
    let problem: Value = serde_json::from_str(&text(response).await).unwrap();
    assert_eq!(problem["code"], "upstream_unreachable");
}

#[tokio::test]
async fn carries_a_websocket_both_ways() {
    let echo = upstream(|mut request, _| async move {
        let key = request.headers()[header::SEC_WEBSOCKET_KEY].as_bytes().to_vec();
        let upgrade = Upgrade::requested(&mut request).unwrap();
        let mut headers = HeaderMap::new();
        headers.insert(header::UPGRADE, "websocket".parse().unwrap());
        headers.insert(header::CONNECTION, "upgrade".parse().unwrap());
        headers.insert(header::SEC_WEBSOCKET_ACCEPT, derive_accept_key(&key).parse().unwrap());
        upgrade.accept(headers, |upgraded| async move {
            let mut socket = WebSocketStream::from_raw_socket(upgraded, Role::Server, None).await;
            while let Some(Ok(message)) = socket.next().await {
                if message.is_close() || socket.send(message).await.is_err() {
                    return;
                }
            }
        })
    })
    .await;
    let router = proxied(routed(&[("session-a.example", echo)])).await;
    let stream = TcpStream::connect(router).await.unwrap();
    let (mut socket, answer) = tokio_tungstenite::client_async("ws://session-a.example/io", stream).await.unwrap();
    assert_eq!(answer.status(), StatusCode::SWITCHING_PROTOCOLS);
    for message in [Message::text("typed"), Message::binary(vec![0, 1, 2, 255])] {
        socket.send(message.clone()).await.unwrap();
        assert_eq!(socket.next().await.unwrap().unwrap(), message);
    }
}

#[tokio::test]
async fn hands_on_each_piece_of_a_streamed_body_as_it_arrives() {
    let (release, released) = oneshot::channel::<()>();
    let released = std::sync::Mutex::new(Some(released));
    let events = upstream(move |_, _| {
        let released = released.lock().unwrap().take().unwrap();
        async move {
            let (mut sender, body) = Body::channel(None);
            tokio::spawn(async move {
                sender.send("data: one\n\n").await;
                let _ = released.await;
                sender.send("data: two\n\n").await;
                sender.finish().await;
            });
            let mut response = Response::new(body);
            response.headers_mut().insert(header::CONTENT_TYPE, "text/event-stream".parse().unwrap());
            response
        }
    })
    .await;
    let router = proxied(routed(&[("session-a.example", events)])).await;
    let response = client().send(asked(router, "session-a.example", "/debug"), Deadlines::default()).await.unwrap();
    assert_eq!(response.headers()[header::CONTENT_TYPE], "text/event-stream");
    let mut body = response.into_body();
    let first = timeout(Duration::from_secs(5), body.chunk()).await.expect("the first event before the stream ends");
    assert_eq!(first.unwrap().unwrap(), "data: one\n\n");
    release.send(()).unwrap();
    assert_eq!(body.chunk().await.unwrap().unwrap(), "data: two\n\n");
    assert_eq!(body.chunk().await.unwrap(), None);
}
