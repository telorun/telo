//! Servers and clients the tests talk between, on loopback ports of their own. No Node twin.

#![allow(dead_code)]

use std::convert::Infallible;
use std::future::Future;
use std::net::SocketAddr;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use hyper::service::service_fn;
use hyper_util::rt::{TokioExecutor, TokioIo};
use hyper_util::server::conn::auto::Builder;
use telorun_http_transport::rustls::crypto::ring::default_provider;
use telorun_http_transport::rustls::pki_types::pem::PemObject;
use telorun_http_transport::rustls::pki_types::{CertificateDer, PrivateKeyDer};
use telorun_http_transport::rustls::ServerConfig;
use telorun_http_transport::*;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::oneshot;
use tokio::task::JoinHandle;
use tokio_rustls::TlsAcceptor;

pub const AUTHORITY: &[u8] = include_bytes!("../certificates/authority.pem");
pub const OTHER_AUTHORITY: &[u8] = include_bytes!("../certificates/other-authority.pem");

pub fn client_tls(roots: Roots) -> ClientTls {
    ClientTls::new(Arc::new(default_provider()), roots).unwrap()
}

pub fn plain() -> HttpClient {
    HttpClient::tcp(None, EgressPolicy::open())
}

pub fn trusting() -> HttpClient {
    HttpClient::tcp(Some(client_tls(Roots::pinned(AUTHORITY).unwrap())), EgressPolicy::open())
}

pub fn get(url: impl AsRef<str>) -> Request<Body> {
    Request::get(url.as_ref()).body(Body::empty()).unwrap()
}

pub fn answer(body: impl Into<Body>) -> Response<Body> {
    Response::new(body.into())
}

pub async fn text(response: Response<IncomingBody>) -> String {
    String::from_utf8(response.into_body().read_to_end(1 << 20).await.unwrap().to_vec()).unwrap()
}

pub fn deadlines(millis: u64) -> Deadlines {
    Deadlines { connect: Duration::from_millis(millis), idle: Duration::from_millis(millis), overall: None }
}

pub struct Running {
    pub address: SocketAddr,
    pub stop: oneshot::Sender<()>,
    pub ended: JoinHandle<Shutdown>,
}

impl Running {
    pub fn url(&self, path: &str) -> String {
        format!("http://{}{path}", self.address)
    }

    pub async fn stopped(self) -> Shutdown {
        self.stop.send(()).unwrap();
        self.ended.await.unwrap()
    }
}

pub async fn started<H, F>(options: ServerOptions, handler: H) -> Running
where
    H: Fn(Request<IncomingBody>, Peer) -> F + Send + Sync + 'static,
    F: Future<Output = Response<Body>> + Send + 'static,
{
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let (stop, stopped) = oneshot::channel::<()>();
    let ended = tokio::spawn(serve(Listener::Tcp(listener), options, handler, async move {
        let _ = stopped.await;
    }));
    Running { address, stop, ended }
}

/// An HTTPS server of the certificate `localhost`, answering `hello`: its URL, and the connections made to it.
pub async fn secured() -> (String, Arc<AtomicUsize>) {
    let certificate = CertificateDer::from_pem_slice(include_bytes!("../certificates/server.pem")).unwrap();
    let key = PrivateKeyDer::from_pem_slice(include_bytes!("../certificates/server-key.pem")).unwrap();
    let mut config = ServerConfig::builder_with_provider(Arc::new(default_provider()))
        .with_safe_default_protocol_versions()
        .unwrap()
        .with_no_client_auth()
        .with_single_cert(vec![certificate], key)
        .unwrap();
    config.alpn_protocols = vec![b"h2".to_vec(), b"http/1.1".to_vec()];
    let acceptor = TlsAcceptor::from(Arc::new(config));
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("https://localhost:{}/", listener.local_addr().unwrap().port());
    let connections = Arc::new(AtomicUsize::new(0));
    let counted = Arc::clone(&connections);
    tokio::spawn(async move {
        loop {
            let (stream, _) = listener.accept().await.unwrap();
            let Ok(stream) = acceptor.accept(stream).await else { continue };
            counted.fetch_add(1, Ordering::Relaxed);
            let service = service_fn(|_| async { Ok::<_, Infallible>(answer("hello".to_owned())) });
            tokio::spawn(async move {
                let _ = Builder::new(TokioExecutor::new()).serve_connection(TokioIo::new(stream), service).await;
            });
        }
    });
    (url, connections)
}

/// A server that reads one head a connection and then does what `then` says with the stream.
pub async fn scripted<T, F>(then: T) -> SocketAddr
where
    T: Fn(TcpStream) -> F + Send + 'static,
    F: Future<Output = ()> + Send + 'static,
{
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(async move {
        loop {
            let (mut stream, _) = listener.accept().await.unwrap();
            read_head(&mut stream).await;
            tokio::spawn(then(stream));
        }
    });
    address
}

pub async fn read_head(stream: &mut TcpStream) -> String {
    let mut head = Vec::new();
    let mut byte = [0];
    while !head.ends_with(b"\r\n\r\n") {
        if stream.read(&mut byte).await.unwrap_or(0) == 0 {
            break;
        }
        head.push(byte[0]);
    }
    String::from_utf8(head).unwrap()
}

/// Whether the peer closes the connection soon.
pub async fn closed(stream: &mut TcpStream) -> bool {
    let mut buffer = [0; 1024];
    let reading = async {
        loop {
            match stream.read(&mut buffer).await {
                Ok(0) | Err(_) => return,
                Ok(_) => {}
            }
        }
    };
    tokio::time::timeout(Duration::from_secs(5), reading).await.is_ok()
}

pub async fn write(stream: &mut TcpStream, bytes: &str) {
    // A client that went away is what some tests are about.
    let _ = stream.write_all(bytes.as_bytes()).await;
}
