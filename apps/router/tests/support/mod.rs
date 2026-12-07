//! Upstreams, routers and tables the tests talk between, on loopback ports of their own.

#![allow(dead_code)]

use std::future::{pending, Future};
use std::net::SocketAddr;
use std::sync::Arc;

use telo_router::control::Conversation;
use telo_router::{Proxy, Routes};
use telorun_http_transport::*;
use tokio::net::TcpListener;

/// A server on loopback answering with `handler`.
pub async fn upstream<H, F>(handler: H) -> SocketAddr
where
    H: Fn(Request<IncomingBody>, Peer) -> F + Send + Sync + 'static,
    F: Future<Output = Response<Body>> + Send + 'static,
{
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(serve(Listener::Tcp(listener), ServerOptions::default(), handler, pending()));
    address
}

/// The routes of one applied table.
pub fn routed(routes: &[(&str, SocketAddr)]) -> Arc<Routes> {
    let table = Arc::new(Routes::default());
    let listed: Vec<_> = routes
        .iter()
        .map(|(host, upstream)| serde_json::json!({ "host": host, "upstream": upstream.to_string() }))
        .collect();
    let message = serde_json::json!({ "type": "table", "revision": 1, "routes": listed }).to_string();
    let answer = Conversation::new(&table).answer(message.as_bytes());
    assert_eq!(answer, r#"{"type":"applied","revision":1}"#);
    table
}

/// A proxy over `routes`, served on loopback.
pub async fn proxied(routes: Arc<Routes>) -> SocketAddr {
    let proxy = Proxy::new(routes);
    upstream(move |request, _| proxy.clone().answer(request)).await
}

pub fn asked(router: SocketAddr, host: &str, path: &str) -> Request<Body> {
    let mut request = Request::get(format!("http://{router}{path}")).body(Body::empty()).unwrap();
    request.headers_mut().insert(http::header::HOST, host.parse().unwrap());
    request
}

pub async fn text(response: Response<IncomingBody>) -> String {
    String::from_utf8(response.into_body().read_to_end(1 << 20).await.unwrap().to_vec()).unwrap()
}

pub fn client() -> HttpClient {
    HttpClient::tcp(None, EgressPolicy::open())
}
