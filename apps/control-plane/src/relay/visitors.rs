//! A visitor's request carried to the shared run as a stream of its tunnel's HTTP/2 connection: a request as a
//! request, a WebSocket upgrade as an extended CONNECT (RFC 8441) whose bytes are then carried both ways. The relay
//! answers from the tunnels it holds, never asking the store.

use std::collections::HashMap;
use std::pin::Pin;
use std::sync::{Arc, Mutex, PoisonError};
use std::task::{Context, Poll};
use std::time::Duration;

use bytes::Bytes;
use h2::client::SendRequest;
use h2::{RecvStream, SendStream};
use http_body::Frame;
use telorun_http_transport::http::header::{HeaderName, HeaderValue, CONNECTION, CONTENT_TYPE};
use telorun_http_transport::http::{HeaderMap, Method, Request, Response, StatusCode, Uri};
use telorun_http_transport::{Body, BodyError, IncomingBody, Upgrade, Upgraded};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::{OwnedSemaphorePermit, Semaphore};
use tokio_tungstenite::tungstenite::handshake::derive_accept_key;

/// The request header naming the port a stream is for, which the relay alone sets.
pub const SHARE_PORT_HEADER: &str = "telo-share-port";
/// What a piece of a visitor's WebSocket read at once is.
const PIECE_BYTES: usize = 16 * 1024;

const HOP_BY_HOP: [&str; 8] =
    ["connection", "keep-alive", "proxy-connection", "transfer-encoding", "upgrade", "host", "http2-settings", "te"];

/// Where a share's visitors are sent while its tunnel takes them: the hosts its last `ports` routes, each to its
/// port, and the HTTP/2 connection's handle. A superseded or ended tunnel lets go of the handle, so its connection
/// ends once its last stream does.
pub struct Route {
    hosts: Mutex<HashMap<String, u16>>,
    sender: Mutex<Option<SendRequest<Bytes>>>,
    streams: Arc<Semaphore>,
}

impl Route {
    pub fn new(sender: SendRequest<Bytes>, streams: usize) -> Self {
        Self {
            hosts: Mutex::new(HashMap::new()),
            sender: Mutex::new(Some(sender)),
            streams: Arc::new(Semaphore::new(streams)),
        }
    }

    pub fn set_hosts(&self, hosts: HashMap<String, u16>) {
        *self.hosts.lock().unwrap_or_else(PoisonError::into_inner) = hosts;
    }

    pub fn port_of(&self, host: &str) -> Option<u16> {
        self.hosts.lock().unwrap_or_else(PoisonError::into_inner).get(host).copied()
    }

    /// No new stream is opened on it.
    pub fn let_go(&self) {
        self.sender.lock().unwrap_or_else(PoisonError::into_inner).take();
    }

    fn sender(&self) -> Option<SendRequest<Bytes>> {
        self.sender.lock().unwrap_or_else(PoisonError::into_inner).clone()
    }
}

/// An answer the relay gives itself.
pub fn answer(status: u16, body: &'static str, retry_after: Option<u64>) -> Response<Body> {
    let mut response = Response::new(Body::from(Bytes::from_static(body.as_bytes())));
    *response.status_mut() = StatusCode::from_u16(status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
    response.headers_mut().insert(CONTENT_TYPE, HeaderValue::from_static("text/plain"));
    if let Some(seconds) = retry_after {
        response.headers_mut().insert("retry-after", HeaderValue::from(seconds));
    }
    response
}

pub fn not_connected() -> Response<Body> {
    answer(503, "This share is not connected.", Some(5))
}

pub fn no_share_here() -> Response<Body> {
    answer(404, "No share is served at this address.", None)
}

pub fn port_not_shared() -> Response<Body> {
    answer(404, "This share does not serve this port.", None)
}

fn busy() -> Response<Body> {
    answer(503, "This share is busy.", Some(1))
}

fn tunnel_ended() -> Response<Body> {
    answer(502, "The shared run's tunnel ended before it answered.", None)
}

fn timed_out() -> Response<Body> {
    answer(504, "The shared run did not answer in time.", None)
}

/// Carries one visitor request, a WebSocket upgrade or any other, to `port` of the run behind `route`.
pub async fn forward(
    route: Arc<Route>,
    mut request: Request<IncomingBody>,
    host: &str,
    port: u16,
    answer_within: Duration,
) -> Response<Body> {
    let Ok(permit) = Arc::clone(&route.streams).try_acquire_owned() else { return busy() };
    let Some(sender) = route.sender() else { return not_connected() };
    let Ok(mut sender) = sender.ready().await else { return tunnel_ended() };
    let upgrade = Upgrade::requested(&mut request);
    let (head, body) = request.into_parts();
    let path = head.uri.path_and_query().map_or("/", |path| path.as_str());
    let Ok(uri) = format!("https://{host}{path}").parse::<Uri>() else { return no_share_here() };
    let mut headers = stream_headers(&head.headers, port);
    let websocket = match upgrade {
        None => None,
        Some(upgrade) => {
            let is_websocket = head.method == Method::GET
                && head.headers.get("upgrade").and_then(|value| value.to_str().ok()).is_some_and(|value| value.eq_ignore_ascii_case("websocket"));
            if !is_websocket {
                return answer(501, "A share forwards only WebSocket upgrades.", None);
            }
            let Some(key) = head.headers.get("sec-websocket-key").map(|key| key.as_bytes().to_vec()) else {
                return answer(400, "A WebSocket upgrade needs a Sec-WebSocket-Key.", None);
            };
            if !sender.is_extended_connect_protocol_enabled() {
                return tunnel_ended();
            }
            headers.remove("sec-websocket-key");
            Some((upgrade, key))
        }
    };
    let mut asked = Request::new(());
    *asked.uri_mut() = uri;
    *asked.headers_mut() = headers;
    if websocket.is_some() {
        *asked.method_mut() = Method::CONNECT;
        asked.extensions_mut().insert(h2::ext::Protocol::from_static("websocket"));
    } else {
        *asked.method_mut() = head.method.clone();
    }
    let ends_at_once = websocket.is_none() && body.size() == Some(0);
    let Ok((answering, sending)) = sender.send_request(asked, ends_at_once) else { return tunnel_ended() };
    if let Some(websocket) = websocket {
        let answered = tokio::time::timeout(answer_within, answering).await;
        return upgraded(answered, sending, websocket, permit);
    }
    let request_body = (!ends_at_once).then(|| tokio::spawn(send_body(body, sending)));
    let answered = match tokio::time::timeout(answer_within, answering).await {
        Err(_) => {
            if let Some(request_body) = request_body {
                request_body.abort();
            }
            return timed_out();
        }
        Ok(Err(_)) => return tunnel_ended(),
        Ok(Ok(answered)) => answered,
    };
    let (parts, received) = answered.into_parts();
    let mut response = Response::new(Body::streamed(Received { stream: received, trailers: false, _permit: permit }));
    *response.status_mut() = parts.status;
    *response.headers_mut() = parts.headers;
    response
}

type Answered = Result<Result<Response<RecvStream>, h2::Error>, tokio::time::error::Elapsed>;

/// The answer to a visitor's WebSocket: `101` once the run's server switched, its own answer otherwise.
fn upgraded(
    answered: Answered,
    sending: SendStream<Bytes>,
    (upgrade, key): (Upgrade, Vec<u8>),
    permit: OwnedSemaphorePermit,
) -> Response<Body> {
    let answered = match answered {
        Err(_) => return timed_out(),
        Ok(Err(_)) => return tunnel_ended(),
        Ok(Ok(answered)) => answered,
    };
    let (parts, received) = answered.into_parts();
    if parts.status != StatusCode::OK {
        let mut response = Response::new(Body::streamed(Received { stream: received, trailers: false, _permit: permit }));
        *response.status_mut() = parts.status;
        *response.headers_mut() = parts.headers;
        response.headers_mut().insert(CONNECTION, HeaderValue::from_static("close"));
        return response;
    }
    let mut headers = parts.headers;
    headers.remove("content-length");
    headers.insert("upgrade", HeaderValue::from_static("websocket"));
    headers.insert(CONNECTION, HeaderValue::from_static("Upgrade"));
    if let Ok(accept) = HeaderValue::from_str(&derive_accept_key(&key)) {
        headers.insert("sec-websocket-accept", accept);
    }
    upgrade.accept(headers, move |socket| carry(socket, sending, received, permit))
}

/// A visitor's WebSocket's bytes both ways, until either side ends.
async fn carry(socket: Upgraded, mut sending: SendStream<Bytes>, mut received: RecvStream, permit: OwnedSemaphorePermit) {
    let (mut reading, mut writing) = tokio::io::split(socket);
    let outbound = async {
        let mut piece = vec![0; PIECE_BYTES];
        loop {
            match reading.read(&mut piece).await {
                Ok(0) | Err(_) => {
                    let _ = sending.send_data(Bytes::new(), true);
                    return;
                }
                Ok(read) => {
                    if send_all(&mut sending, Bytes::copy_from_slice(&piece[..read])).await.is_err() {
                        return;
                    }
                }
            }
        }
    };
    let inbound = async {
        while let Some(Ok(data)) = received.data().await {
            let length = data.len();
            if writing.write_all(&data).await.is_err() {
                return;
            }
            let _ = received.flow_control().release_capacity(length);
        }
        let _ = writing.shutdown().await;
    };
    tokio::join!(outbound, inbound);
    drop(permit);
}

/// Sends `data` as the peer's window lets it.
async fn send_all(sending: &mut SendStream<Bytes>, mut data: Bytes) -> Result<(), h2::Error> {
    while !data.is_empty() {
        sending.reserve_capacity(data.len());
        let granted = match std::future::poll_fn(|cx| sending.poll_capacity(cx)).await {
            Some(granted) => granted?,
            None => return Err(h2::Error::from(h2::Reason::CANCEL)),
        };
        if granted > 0 {
            sending.send_data(data.split_to(granted.min(data.len())), false)?;
        }
    }
    Ok(())
}

/// A visitor's request body, sent on its stream as the window lets it.
async fn send_body(mut body: IncomingBody, mut sending: SendStream<Bytes>) {
    loop {
        match body.chunk().await {
            Ok(Some(chunk)) => {
                if send_all(&mut sending, chunk).await.is_err() {
                    return;
                }
            }
            Ok(None) => {
                let _ = sending.send_data(Bytes::new(), true);
                return;
            }
            Err(_) => {
                sending.send_reset(h2::Reason::CANCEL);
                return;
            }
        }
    }
}

/// A visitor's request headers as a stream carries them: hop-by-hop ones and any it names left out, `TE` only as
/// `trailers`, the port set by the relay alone.
fn stream_headers(given: &HeaderMap, port: u16) -> HeaderMap {
    let named: Vec<String> = given
        .get_all(CONNECTION)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(','))
        .map(|token| token.trim().to_ascii_lowercase())
        .collect();
    let mut headers = HeaderMap::new();
    for (name, value) in given {
        let text = name.as_str();
        if text == "te" && value.as_bytes().eq_ignore_ascii_case(b"trailers") {
            headers.append(name.clone(), value.clone());
            continue;
        }
        if HOP_BY_HOP.contains(&text) || named.iter().any(|named| named == text) || text == SHARE_PORT_HEADER {
            continue;
        }
        headers.append(name.clone(), value.clone());
    }
    headers.insert(HeaderName::from_static(SHARE_PORT_HEADER), HeaderValue::from(port));
    headers
}

/// The run's answer as the visitor's body: its window given back as it is read; the stream's permit held to its end.
struct Received {
    stream: RecvStream,
    trailers: bool,
    _permit: OwnedSemaphorePermit,
}

impl http_body::Body for Received {
    type Data = Bytes;
    type Error = BodyError;

    fn poll_frame(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Result<Frame<Bytes>, BodyError>>> {
        let this = &mut *self;
        if !this.trailers {
            match this.stream.poll_data(cx) {
                Poll::Pending => return Poll::Pending,
                Poll::Ready(Some(Ok(data))) => {
                    let _ = this.stream.flow_control().release_capacity(data.len());
                    return Poll::Ready(Some(Ok(Frame::data(data))));
                }
                Poll::Ready(Some(Err(error))) => return Poll::Ready(Some(Err(error.into()))),
                Poll::Ready(None) => this.trailers = true,
            }
        }
        match this.stream.poll_trailers(cx) {
            Poll::Pending => Poll::Pending,
            Poll::Ready(Ok(Some(trailers))) => Poll::Ready(Some(Ok(Frame::trailers(trailers)))),
            Poll::Ready(Ok(None)) => Poll::Ready(None),
            Poll::Ready(Err(error)) => Poll::Ready(Some(Err(error.into()))),
        }
    }
}
