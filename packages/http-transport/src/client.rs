//! Sending a request. No Node twin.

use std::future::{poll_fn, Future};
use std::pin::{pin, Pin};
use std::sync::Arc;
use std::task::Poll;
use std::time::Duration;

use hyper::body::Incoming;
use hyper::client::conn::{http1, http2, TrySendError};
use hyper::header::{HeaderValue, HOST};
use hyper::http::uri::PathAndQuery;
use hyper::{Method, Request, Response, StatusCode, Uri, Version};
use hyper_util::rt::{TokioExecutor, TokioIo, TokioTimer};
use tokio::time::{sleep, timeout, timeout_at, Instant};

use crate::body::{Body, Progress};
use crate::bounds::{
    CONNECT_TIMEOUT, HEADER_BYTES, HEADER_FIELDS, HTTP1_BUFFER_BYTES, HTTP2_CONNECTION_WINDOW_BYTES, HTTP2_FRAME_BYTES,
    HTTP2_PING_INTERVAL, HTTP2_PING_TIMEOUT, HTTP2_SEND_BUFFER_BYTES, HTTP2_STREAM_WINDOW_BYTES, IDLE_TIMEOUT,
};
use crate::connection_pool::{ConnectionPool, Driver, Http1Connection, Http2Connection};
use crate::connector::{Connected, Connector, Destination};
use crate::egress_policy::EgressPolicy;
use crate::incoming_body::IncomingBody;
use crate::tls::ClientTls;
use crate::transport_error::{Deadline, TransportError, TransportFailure};

/// How long one request may wait.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Deadlines {
    /// For a connection to be made, where none is kept.
    pub connect: Duration,
    /// For the peer to take or send anything at all.
    pub idle: Duration,
    /// For the whole exchange, the response's body included.
    pub overall: Option<Duration>,
}

impl Default for Deadlines {
    fn default() -> Self {
        Self { connect: CONNECT_TIMEOUT, idle: IDLE_TIMEOUT, overall: None }
    }
}

/// Sends requests to absolute URLs, over connections it keeps. It follows no redirect. Its clones
/// share its connections; dropping a request, or its response's body, ends what was doing it.
#[derive(Clone)]
pub struct HttpClient {
    connector: Arc<Connector>,
    pool: Arc<ConnectionPool>,
}

enum Connection {
    Http1(Http1Connection),
    Http2(Http2Connection),
}

impl HttpClient {
    /// Over TCP, to the hosts `egress` admits. `https` needs `tls`, and is HTTP/2 where the server
    /// chooses it; `http` is HTTP/1.1.
    pub fn tcp(tls: Option<ClientTls>, egress: EgressPolicy) -> Self {
        Self::over(Connector::Tcp { tls, egress })
    }

    /// In plain HTTP/1.1 over TCP to `host` and `port`, whatever a URL names: the address a URL's host is
    /// reached at inside a network where it is answered without TLS.
    pub fn plain(host: impl Into<String>, port: u16) -> Self {
        Self::over(Connector::Plain { host: host.into(), port })
    }

    /// Over the Unix socket at `path`, whatever host a URL names.
    #[cfg(unix)]
    pub fn unix(path: impl Into<std::path::PathBuf>) -> Self {
        Self::over(Connector::Unix(path.into()))
    }

    fn over(connector: Connector) -> Self {
        Self { connector: Arc::new(connector), pool: Arc::default() }
    }

    /// Sends `request` and answers the response's head; its body is read as it is asked for, under the
    /// same deadlines.
    pub async fn send(
        &self,
        request: Request<Body>,
        deadlines: Deadlines,
    ) -> Result<Response<IncomingBody>, TransportError> {
        let until = deadlines.overall.map(|overall| Instant::now() + overall);
        let exchange = self.exchange(request, deadlines, until);
        match until {
            None => exchange.await,
            Some(until) => timeout_at(until, exchange).await.unwrap_or_else(|_| {
                Err(TransportError::timed_out(Deadline::Overall, "The request took too long."))
            }),
        }
    }

    async fn exchange(
        &self,
        mut request: Request<Body>,
        deadlines: Deadlines,
        until: Option<Instant>,
    ) -> Result<Response<IncomingBody>, TransportError> {
        let to = destination(request.uri())?;
        // A connection kept idle may have been closed meanwhile, so the first failure over one is
        // followed by a fresh connection, where sending again is safe.
        let mut kept = true;
        loop {
            let connection = if kept { self.kept(&to) } else { None };
            kept = connection.is_some();
            let mut connection = match connection {
                Some(connection) => connection,
                None => self.connected(&to, deadlines.connect).await?,
            };
            let again = (kept && request.body().is_empty() && matches!(*request.method(), Method::GET | Method::HEAD))
                .then(|| bodyless(&request));
            let progress = Arc::new(Progress::new());
            let request_body = Arc::clone(&progress);
            match connection.ask(request.map(|body| body.watched(progress)), &request_body, deadlines.idle).await {
                Ok(response) => {
                    let (head, body) = response.into_parts();
                    let body = IncomingBody::new(body, deadlines.idle, until);
                    let body = match connection {
                        // Its task hands the connection over to `Upgraded::of`, and ends.
                        Connection::Http1(connection) if head.status == StatusCode::SWITCHING_PROTOCOLS => {
                            connection.driver.let_go();
                            body
                        }
                        Connection::Http1(connection) => {
                            let pool = Arc::clone(&self.pool);
                            body.then(move || {
                                // One answered before it took the request's body whole is not reused.
                                if request_body.ended() {
                                    pool.keep(to, connection);
                                }
                            })
                        }
                        Connection::Http2(connection) => body.then(move || drop(connection)),
                    };
                    return Ok(Response::from_parts(head, body));
                }
                Err(Unanswered::TimedOut) => {
                    return Err(TransportError::timed_out(
                        Deadline::Idle,
                        format!("{} answered nothing.", to.host),
                    ));
                }
                Err(Unanswered::Failed(mut error)) => {
                    if let Connection::Http2(connection) = &connection {
                        self.pool.forget(&to, connection);
                    }
                    let unsent = error.take_message();
                    match (kept, unsent.or(again)) {
                        (true, Some(retried)) => {
                            request = retried;
                            kept = false;
                        }
                        _ => {
                            let doing = format!("The request to {}", to.host);
                            return Err(TransportError::exchange(&doing, &error.into_error()));
                        }
                    }
                }
            }
        }
    }

    fn kept(&self, to: &Destination) -> Option<Connection> {
        let shared = self.pool.shared(to).map(Connection::Http2);
        shared.or_else(|| self.pool.idle(to).map(Connection::Http1))
    }

    async fn connected(&self, to: &Destination, within: Duration) -> Result<Connection, TransportError> {
        let too_long =
            |_| TransportError::timed_out(Deadline::Connect, format!("Connecting to {} took too long.", to.host));
        let connecting = async {
            let Connected { stream, http2 } = self.connector.connect(to, within).await?;
            let io = TokioIo::new(stream);
            if http2 {
                let connection = http2_connection(io).await?;
                self.pool.share(to.clone(), connection.clone());
                Ok(Connection::Http2(connection))
            } else {
                Ok(Connection::Http1(http1_connection(io).await?))
            }
        };
        timeout(within, connecting).await.map_err(too_long)?
    }
}

impl std::fmt::Debug for HttpClient {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("HttpClient")
    }
}

type Io = TokioIo<Box<dyn crate::connector::Stream>>;

async fn http1_connection(io: Io) -> Result<Http1Connection, TransportError> {
    let (sender, connection) = http1::Builder::new()
        .max_buf_size(HTTP1_BUFFER_BYTES)
        .max_header_size(HEADER_BYTES)
        .max_headers(HEADER_FIELDS)
        .handshake(io)
        .await
        .map_err(|err| TransportError::exchange("The HTTP/1.1 connection", &err))?;
    Ok(Http1Connection { sender, driver: driven(connection.with_upgrades()) })
}

async fn http2_connection(io: Io) -> Result<Http2Connection, TransportError> {
    let (sender, connection) = http2::Builder::new(TokioExecutor::new())
        .timer(TokioTimer::new())
        .initial_stream_window_size(HTTP2_STREAM_WINDOW_BYTES)
        .initial_connection_window_size(HTTP2_CONNECTION_WINDOW_BYTES)
        .max_frame_size(HTTP2_FRAME_BYTES)
        .max_header_list_size(HEADER_BYTES as u32)
        .max_send_buf_size(HTTP2_SEND_BUFFER_BYTES)
        .keep_alive_interval(HTTP2_PING_INTERVAL)
        .keep_alive_timeout(HTTP2_PING_TIMEOUT)
        .handshake(io)
        .await
        .map_err(|err| TransportError::exchange("The HTTP/2 connection", &err))?;
    Ok(Http2Connection { sender, driver: Arc::new(driven(connection)) })
}

/// How a connection ended is told to the requests on it; one that ended idle is of nobody's concern.
fn driven(connection: impl Future<Output = hyper::Result<()>> + Send + 'static) -> Driver {
    let task = tokio::spawn(async move {
        let _ = connection.await;
    });
    Driver::new(task.abort_handle())
}

/// Why a request got no head.
enum Unanswered {
    TimedOut,
    Failed(Box<TrySendError<Request<Body>>>),
}

impl Connection {
    async fn ask(
        &mut self,
        mut request: Request<Body>,
        progress: &Progress,
        idle: Duration,
    ) -> Result<Response<Incoming>, Unanswered> {
        let mut sending: Pin<Box<dyn Future<Output = _> + Send + '_>> = match self {
            Self::Http1(connection) => {
                to_origin_form(&mut request);
                Box::pin(async {
                    // One kept idle becomes ready once the last exchange is over, or fails; sending tells.
                    let _ = connection.sender.ready().await;
                    connection.sender.try_send_request(request).await
                })
            }
            Self::Http2(connection) => {
                request.headers_mut().remove(HOST);
                *request.version_mut() = Version::HTTP_2;
                Box::pin(connection.sender.try_send_request(request))
            }
        };
        let mut waiting = pin!(sleep(idle));
        poll_fn(|cx| {
            if let Poll::Ready(sent) = sending.as_mut().poll(cx) {
                return Poll::Ready(sent.map_err(|error| Unanswered::Failed(Box::new(error))));
            }
            while waiting.as_mut().poll(cx).is_ready() {
                // A body still being taken is a peer that is not idle.
                let next = progress.last() + idle;
                if next <= Instant::now() {
                    return Poll::Ready(Err(Unanswered::TimedOut));
                }
                waiting.as_mut().reset(next);
            }
            Poll::Pending
        })
        .await
    }
}

fn destination(uri: &Uri) -> Result<Destination, TransportError> {
    let refused = |why: &str| {
        Err(TransportError::new(TransportFailure::InvalidRequest, format!("A request URL {why}.")))
    };
    let https = match uri.scheme_str() {
        Some("https") => true,
        Some("http") => false,
        _ => return refused("is neither http nor https"),
    };
    let Some(authority) = uri.authority() else { return refused("names no host") };
    if authority.as_str().contains('@') {
        return refused("holds credentials");
    }
    let host = authority.host().trim_start_matches('[').trim_end_matches(']').to_ascii_lowercase();
    Ok(Destination { https, host, port: authority.port_u16().unwrap_or(if https { 443 } else { 80 }) })
}

/// The target an HTTP/1.1 origin is asked for, with the host beside it.
fn to_origin_form(request: &mut Request<Body>) {
    if let Some(authority) = request.uri().authority().map(ToString::to_string) {
        if let (false, Ok(host)) = (request.headers().contains_key(HOST), HeaderValue::from_str(&authority)) {
            request.headers_mut().insert(HOST, host);
        }
    }
    let target = request.uri().path_and_query().cloned().unwrap_or_else(|| PathAndQuery::from_static("/"));
    *request.uri_mut() = Uri::from(target);
    *request.version_mut() = Version::HTTP_11;
}

fn bodyless(request: &Request<Body>) -> Request<Body> {
    let mut copy = Request::new(Body::empty());
    *copy.method_mut() = request.method().clone();
    *copy.uri_mut() = request.uri().clone();
    *copy.headers_mut() = request.headers().clone();
    copy
}
