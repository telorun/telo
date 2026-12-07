//! The byte transport for a control plane pinned to a private CA (`ca`). Every
//! request the webview makes to that control plane and its session fronts — a
//! fetch with streamed request and response bodies, an event stream, the byte
//! channel's WebSocket — is sent by the shell through a client whose only root
//! is the pinned certificate. The webview signs every request itself: the
//! shell attaches no credential, sets `Origin` to the webview's own and keeps
//! no cookie. Responses and frames flow under a credit window the webview
//! acknowledges, request bodies and outgoing frames under a byte budget, so an
//! endless stream is held in bounded memory either way. No Tauri: the commands
//! are `control_plane_transport_commands`.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures_util::{FutureExt, SinkExt, Stream, StreamExt};
use serde::{Deserialize, Serialize};
use tokio::sync::{mpsc, Notify, OwnedSemaphorePermit, Semaphore};
use tokio_tungstenite::tungstenite::handshake::client::generate_key;
use tokio_tungstenite::tungstenite::handshake::derive_accept_key;
use tokio_tungstenite::tungstenite::protocol::frame::CloseFrame;
use tokio_tungstenite::tungstenite::protocol::{Role, WebSocketConfig};
use tokio_tungstenite::tungstenite::{Error as SocketError, Message};
use tokio_tungstenite::WebSocketStream;
use url::Url;

use crate::cloud_error::CloudError;
use crate::control_plane_http::{install_provider, transport_reason};
use crate::control_plane_transport_rules::{
    forwarded_request_headers, is_body_header, is_certificate_refusal, is_shown_response_header, next_hop,
    transport_url, CreditWindow, Hop, RedirectMode, Scheme, CREDIT_WINDOW,
};
use crate::loopback_redirect::random_token;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
/// Body bytes gathered before one message is handed on: each message above
/// 1 KiB costs the webview a fetch of its own.
const CHUNK_TARGET: usize = 256 * 1024;

/// The clients for one pinned control plane, kept per address and pin. No
/// total timeout: an event stream lives as long as the webview reads it.
pub struct PinnedTransport {
    address: String,
    title: String,
    http: reqwest::Client,
    /// HTTP/1.1 only: a WebSocket handshake is an HTTP/1.1 upgrade.
    upgrade: reqwest::Client,
}

impl PinnedTransport {
    pub fn new(address: &str, title: &str, root: &[u8]) -> Result<Self, CloudError> {
        let client = |http1_only: bool| -> Result<reqwest::Client, CloudError> {
            let certificate = reqwest::Certificate::from_der(root).map_err(|error| {
                CloudError::control_plane_unreachable(format!("The certificate pinned for {title} does not read: {error}"))
            })?;
            install_provider();
            let mut builder = reqwest::Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .connect_timeout(CONNECT_TIMEOUT)
                .tls_certs_only([certificate]);
            if http1_only {
                builder = builder.http1_only();
            }
            builder.build().map_err(|error| {
                CloudError::control_plane_unreachable(format!("The HTTP client could not be built: {error}"))
            })
        };
        Ok(Self { address: address.to_string(), title: title.to_string(), http: client(false)?, upgrade: client(true)? })
    }

    fn unreachable(&self, url: &Url, error: &reqwest::Error) -> CloudError {
        let host = url.host_str().unwrap_or_default();
        if is_certificate_refusal(error) {
            CloudError::control_plane_unreachable(format!(
                "{host} presented a certificate the CA pinned for {} ({}) does not vouch for, so it was sent nothing: {}",
                self.title,
                self.address,
                transport_reason(error)
            ))
        } else {
            CloudError::control_plane_unreachable(format!(
                "{host} could not be reached for {}: {}",
                self.title,
                transport_reason(error)
            ))
        }
    }
}

/// The credit window of one exchange, shared by the task reading the source
/// and the webview's acknowledgements.
pub struct Credit {
    window: Mutex<CreditWindow>,
    changed: Notify,
}

impl Credit {
    pub fn new(window: usize) -> Self {
        Self { window: Mutex::new(CreditWindow::new(window)), changed: Notify::new() }
    }

    /// Waits until the webview has acknowledged room.
    async fn until_room(&self) {
        loop {
            let notified = self.changed.notified();
            tokio::pin!(notified);
            notified.as_mut().enable();
            if self.window.lock().unwrap().may_read() {
                return;
            }
            notified.await;
        }
    }

    fn room(&self) -> usize {
        self.window.lock().unwrap().room()
    }

    fn sent(&self, bytes: usize) {
        self.window.lock().unwrap().sent(bytes);
    }

    pub fn outstanding(&self) -> usize {
        self.window.lock().unwrap().outstanding()
    }

    pub fn acknowledge(&self, bytes: usize) -> Result<(), CloudError> {
        let result = self.window.lock().unwrap().acknowledged(bytes);
        self.changed.notify_waiters();
        result.map_err(CloudError::invalid_request)
    }
}

/// What the webview sends: a request body's chunks and its end, or a socket's
/// frames and its close.
#[derive(Debug, PartialEq, Eq)]
pub enum Outgoing {
    Bytes(Vec<u8>),
    Text(String),
    End,
    Close { code: u16, reason: String },
}

impl Outgoing {
    fn len(&self) -> usize {
        match self {
            Self::Bytes(bytes) => bytes.len(),
            Self::Text(text) => text.len(),
            Self::End | Self::Close { .. } => 0,
        }
    }
}

type Queued = (Outgoing, OwnedSemaphorePermit);

/// What the webview sends, held under a byte budget: a push waits until the
/// bytes before it have gone on, so the webview's next chunk waits too.
pub struct OutgoingQueue {
    limit: usize,
    budget: Arc<Semaphore>,
    sender: mpsc::UnboundedSender<Queued>,
    receiver: Mutex<Option<mpsc::UnboundedReceiver<Queued>>>,
}

impl OutgoingQueue {
    pub fn new(limit: usize) -> Self {
        let (sender, receiver) = mpsc::unbounded_channel();
        Self { limit, budget: Arc::new(Semaphore::new(limit)), sender, receiver: Mutex::new(Some(receiver)) }
    }

    /// Queues `item` once the budget has room for it; false when nothing takes
    /// it any more (the request was answered, or the exchange ended).
    pub async fn push(&self, item: Outgoing) -> Result<bool, CloudError> {
        let len = item.len();
        if len > self.limit {
            return Err(CloudError::invalid_request(format!(
                "A chunk of {len} bytes is more than the {} the shell takes at once.",
                self.limit
            )));
        }
        let Ok(permit) = self.budget.clone().acquire_many_owned(len as u32).await else {
            return Ok(false);
        };
        Ok(self.sender.send((item, permit)).is_ok())
    }

    /// Bytes pushed that have not gone on yet.
    #[cfg(test)]
    pub fn held(&self) -> usize {
        self.limit - self.budget.available_permits()
    }

    fn take(&self) -> Option<mpsc::UnboundedReceiver<Queued>> {
        self.receiver.lock().unwrap().take()
    }

    fn close(&self) {
        self.budget.close();
    }
}

/// A request body as reqwest reads it: each chunk's budget is released once
/// the next is asked for, when the one before has been written.
fn body_stream(
    receiver: mpsc::UnboundedReceiver<Queued>,
) -> impl Stream<Item = Result<Vec<u8>, std::io::Error>> + Send + 'static {
    futures_util::stream::unfold(
        (receiver, None::<OwnedSemaphorePermit>, false),
        |(mut receiver, held, done)| async move {
            drop(held);
            if done {
                return None;
            }
            let failed = |reason: &str| std::io::Error::other(reason.to_string());
            match receiver.recv().await {
                Some((Outgoing::Bytes(bytes), permit)) => Some((Ok(bytes), (receiver, Some(permit), false))),
                Some((Outgoing::End, _)) => None,
                Some(_) => Some((Err(failed("The editor sent a frame inside a request body.")), (receiver, None, true))),
                None => Some((
                    Err(failed("The editor stopped sending the request's body before its end.")),
                    (receiver, None, true),
                )),
            }
        },
    )
}

/// One request or socket in flight, named to the webview by its id.
pub struct Exchange {
    pub credit: Credit,
    pub outgoing: OutgoingQueue,
    closed: AtomicBool,
    closing: Notify,
}

impl Exchange {
    pub fn new(window: usize) -> Self {
        Self {
            credit: Credit::new(window),
            outgoing: OutgoingQueue::new(window),
            closed: AtomicBool::new(false),
            closing: Notify::new(),
        }
    }

    pub fn close(&self) {
        self.closed.store(true, Ordering::SeqCst);
        self.outgoing.close();
        self.closing.notify_waiters();
    }

    pub async fn closed(&self) {
        loop {
            let notified = self.closing.notified();
            tokio::pin!(notified);
            notified.as_mut().enable();
            if self.closed.load(Ordering::SeqCst) {
                return;
            }
            notified.await;
        }
    }
}

#[derive(Default)]
pub struct Exchanges {
    /// Each open exchange with the webview (its label) that opened it.
    open: Mutex<HashMap<String, (String, Arc<Exchange>)>>,
}

impl Exchanges {
    pub fn open(&self, webview: &str) -> Result<String, CloudError> {
        let id = random_token()?;
        self.open.lock().unwrap().insert(id.clone(), (webview.to_owned(), Arc::new(Exchange::new(CREDIT_WINDOW))));
        Ok(id)
    }

    pub fn get(&self, id: &str) -> Option<Arc<Exchange>> {
        self.open.lock().unwrap().get(id).map(|(_, exchange)| exchange.clone())
    }

    /// Ends an exchange: whatever waits on it stops.
    pub fn close(&self, id: &str) {
        if let Some((_, exchange)) = self.open.lock().unwrap().remove(id) {
            exchange.close();
        }
    }

    /// Ends every exchange a webview opened: its page changed or it is gone, so nothing will close them.
    pub fn close_all_of(&self, webview: &str) {
        let gone: Vec<Arc<Exchange>> = {
            let mut open = self.open.lock().unwrap();
            let ids: Vec<String> = open.iter().filter(|(_, (owner, _))| owner == webview).map(|(id, _)| id.clone()).collect();
            ids.iter().filter_map(|id| open.remove(id)).map(|(_, exchange)| exchange).collect()
        };
        for exchange in gone {
            exchange.close();
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FetchRequest {
    pub method: String,
    pub url: String,
    pub headers: Vec<(String, String)>,
    pub redirect: String,
    /// Whether the webview streams a body on the exchange.
    pub body: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResponseHead {
    pub status: u16,
    pub status_text: String,
    pub headers: Vec<(String, String)>,
    pub url: String,
    pub redirected: bool,
}

/// What was handed on: the webview reads every message before it ends the
/// body, since a message can land after the command resolves.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Delivered {
    pub messages: u64,
    pub bytes: u64,
    /// The most bytes the shell held unacknowledged at once.
    #[serde(skip)]
    pub peak_buffered: usize,
}

pub trait ResponseSink {
    fn head(&mut self, head: ResponseHead) -> Result<(), CloudError>;
    fn chunk(&mut self, bytes: Vec<u8>) -> Result<(), CloudError>;
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Frame {
    Binary(Vec<u8>),
    Text(String),
}

pub trait FrameSink {
    fn opened(&mut self) -> Result<(), CloudError>;
    fn frame(&mut self, frame: Frame) -> Result<(), CloudError>;
}

/// Hands a body on under the credit window: the source is read only while the
/// bytes handed on and unacknowledged, with those gathered, are under it.
pub async fn pump<S, B, E>(
    mut source: S,
    credit: &Credit,
    mut send: impl FnMut(Vec<u8>) -> Result<(), CloudError>,
    cut_short: impl Fn(E) -> CloudError,
) -> Result<Delivered, CloudError>
where
    S: Stream<Item = Result<B, E>> + Unpin,
    B: AsRef<[u8]>,
{
    let mut delivered = Delivered::default();
    let mut pending: Vec<u8> = Vec::new();
    let mut hand_on = |pending: &mut Vec<u8>, delivered: &mut Delivered| -> Result<(), CloudError> {
        let chunk = std::mem::take(pending);
        credit.sent(chunk.len());
        delivered.messages += 1;
        delivered.bytes += chunk.len() as u64;
        send(chunk)
    };
    loop {
        let next = if pending.is_empty() {
            credit.until_room().await;
            source.next().await
        } else if pending.len() < CHUNK_TARGET && pending.len() < credit.room() {
            // Gather what has already arrived; wait only with nothing to send.
            match source.next().now_or_never() {
                Some(next) => next,
                None => {
                    hand_on(&mut pending, &mut delivered)?;
                    continue;
                }
            }
        } else {
            hand_on(&mut pending, &mut delivered)?;
            continue;
        };
        match next {
            Some(Ok(bytes)) => {
                pending.extend_from_slice(bytes.as_ref());
                delivered.peak_buffered = delivered.peak_buffered.max(credit.outstanding() + pending.len());
            }
            Some(Err(error)) => return Err(cut_short(error)),
            None => break,
        }
    }
    if !pending.is_empty() {
        hand_on(&mut pending, &mut delivered)?;
    }
    Ok(delivered)
}

/// One fetch: the webview's request sent as it is, `Origin` the webview's
/// own, redirects followed as its mode says, the answer handed on under the
/// credit window.
pub async fn fetch(
    transport: &PinnedTransport,
    origin: &str,
    request: FetchRequest,
    exchange: &Exchange,
    sink: &mut impl ResponseSink,
) -> Result<Delivered, CloudError> {
    let invalid = CloudError::invalid_request;
    let mut method = reqwest::Method::from_bytes(request.method.as_bytes())
        .map_err(|_| invalid(format!("'{}' is not an HTTP method.", request.method)))?;
    let mut url = transport_url(&request.url, Scheme::Fetch).map_err(invalid)?;
    let mut headers = forwarded_request_headers(&request.headers).map_err(invalid)?;
    let mode = RedirectMode::parse(&request.redirect).map_err(invalid)?;
    let mut body = match request.body {
        true => Some(exchange.outgoing.take().ok_or_else(|| invalid("The exchange's body is already sent.".to_string()))?),
        false => None,
    };
    let mut has_body = request.body;
    let mut redirects = 0;
    let response = loop {
        let mut builder = transport.http.request(method.clone(), url.clone());
        for (name, value) in &headers {
            builder = builder.header(name.as_str(), value.as_str());
        }
        builder = builder.header(reqwest::header::ORIGIN, origin);
        if let Some(receiver) = body.take() {
            builder = builder.body(reqwest::Body::wrap_stream(body_stream(receiver)));
        }
        let response = builder.send().await.map_err(|error| transport.unreachable(&url, &error))?;
        let location = response.headers().get(reqwest::header::LOCATION).and_then(|v| v.to_str().ok());
        let hop = next_hop(mode, response.status().as_u16(), location, &url, method.as_str(), has_body, redirects);
        match hop {
            Hop::Answer => break response,
            Hop::Follow { url: next, method: next_method, method_changed, cross_origin } => {
                if cross_origin {
                    headers.retain(|(name, _)| name != "authorization");
                }
                if method_changed {
                    headers.retain(|(name, _)| !is_body_header(name));
                }
                method = reqwest::Method::from_bytes(next_method.as_bytes()).expect("a method already sent");
                url = next;
                has_body = false;
                redirects += 1;
            }
            Hop::Refuse(reason) => return Err(CloudError::control_plane_unreachable(reason)),
        }
    };
    sink.head(ResponseHead {
        status: response.status().as_u16(),
        status_text: response.status().canonical_reason().unwrap_or_default().to_string(),
        headers: response
            .headers()
            .iter()
            .filter(|(name, _)| is_shown_response_header(name.as_str()))
            .map(|(name, value)| (name.as_str().to_string(), String::from_utf8_lossy(value.as_bytes()).into_owned()))
            .collect(),
        url: url.to_string(),
        redirected: redirects > 0,
    })?;
    pump(
        response.bytes_stream(),
        &exchange.credit,
        |chunk| sink.chunk(chunk),
        |error| CloudError::control_plane_unreachable(format!("The answer of {url} was cut short: {}", transport_reason(&error))),
    )
    .await
}

/// How a socket ended, and how many frames it handed on.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SocketClosed {
    pub code: u16,
    pub reason: String,
    pub clean: bool,
    pub messages: u64,
}

/// No close frame was received (RFC 6455 §7.1.5).
const ABNORMAL_CLOSE: u16 = 1006;
/// A close frame without a code.
const NO_STATUS: u16 = 1005;

/// One WebSocket: the handshake sent with `Origin` the webview's own, each
/// frame read only while the webview has acknowledged room — a frame is at
/// most the window — and the webview's frames sent in order under the budget.
pub async fn socket(
    transport: &PinnedTransport,
    origin: &str,
    url_text: &str,
    exchange: &Exchange,
    sink: &mut impl FrameSink,
) -> Result<SocketClosed, CloudError> {
    let url = transport_url(url_text, Scheme::Socket).map_err(CloudError::invalid_request)?;
    let mut outgoing = exchange.outgoing.take().ok_or_else(|| CloudError::invalid_request("The exchange is already a socket."))?;
    let key = generate_key();
    let response = transport
        .upgrade
        .get(url.clone())
        .header(reqwest::header::CONNECTION, "Upgrade")
        .header(reqwest::header::UPGRADE, "websocket")
        .header(reqwest::header::SEC_WEBSOCKET_VERSION, "13")
        .header(reqwest::header::SEC_WEBSOCKET_KEY, key.as_str())
        .header(reqwest::header::ORIGIN, origin)
        .send()
        .await
        .map_err(|error| transport.unreachable(&url, &error))?;
    if response.status() != reqwest::StatusCode::SWITCHING_PROTOCOLS {
        return Err(CloudError::control_plane_unreachable(format!(
            "{url_text} did not open a WebSocket: it answered {}.",
            response.status()
        )));
    }
    let accepted = response.headers().get(reqwest::header::SEC_WEBSOCKET_ACCEPT).and_then(|v| v.to_str().ok());
    if accepted != Some(derive_accept_key(key.as_bytes()).as_str()) {
        return Err(CloudError::control_plane_unreachable(format!(
            "{url_text} answered the WebSocket handshake with the wrong key."
        )));
    }
    let upgraded = response.upgrade().await.map_err(|error| transport.unreachable(&url, &error))?;
    let config = WebSocketConfig::default().max_message_size(Some(CREDIT_WINDOW)).max_frame_size(Some(CREDIT_WINDOW));
    let (mut write, mut read) = WebSocketStream::from_raw_socket(upgraded, Role::Client, Some(config)).await.split();
    sink.opened()?;

    let lost = |error: SocketError| {
        CloudError::control_plane_unreachable(format!("The WebSocket to {url_text} failed: {error}"))
    };
    let mut messages = 0u64;
    let mut close: Option<(u16, String)> = None;
    let mut sending = true;
    loop {
        tokio::select! {
            queued = outgoing.recv(), if sending => {
                let message = match queued {
                    Some((Outgoing::Bytes(bytes), _permit)) => Message::Binary(bytes.into()),
                    Some((Outgoing::Text(text), _permit)) => Message::Text(text.into()),
                    Some((Outgoing::Close { code, reason }, _permit)) => {
                        sending = false;
                        Message::Close(Some(CloseFrame { code: code.into(), reason: reason.into() }))
                    }
                    Some((Outgoing::End, _)) | None => {
                        sending = false;
                        continue;
                    }
                };
                match write.send(message).await {
                    Ok(()) => {}
                    Err(SocketError::ConnectionClosed | SocketError::AlreadyClosed) => break,
                    Err(error) => return Err(lost(error)),
                }
            }
            next = async { exchange.credit.until_room().await; read.next().await } => {
                let frame = match next {
                    Some(Ok(Message::Binary(bytes))) => Frame::Binary(bytes.to_vec()),
                    Some(Ok(Message::Text(text))) => Frame::Text(text.as_str().to_string()),
                    Some(Ok(Message::Close(frame))) => {
                        close = Some(frame.map(|f| (u16::from(f.code), f.reason.as_str().to_string())).unwrap_or((NO_STATUS, String::new())));
                        continue;
                    }
                    Some(Ok(_)) => continue,
                    Some(Err(SocketError::ConnectionClosed | SocketError::AlreadyClosed)) | None => break,
                    // Once both close frames are exchanged, how the TCP stream ends is not the socket's.
                    Some(Err(_)) if close.is_some() => break,
                    Some(Err(error)) => return Err(lost(error)),
                };
                exchange.credit.sent(match &frame {
                    Frame::Binary(bytes) => bytes.len(),
                    Frame::Text(text) => text.len(),
                });
                messages += 1;
                sink.frame(frame)?;
            }
        }
    }
    let clean = close.is_some();
    let (code, reason) = close.unwrap_or((ABNORMAL_CLOSE, String::new()));
    Ok(SocketClosed { code, reason, clean, messages })
}

#[cfg(test)]
mod tests {
    use super::*;

    use std::sync::atomic::AtomicUsize;

    /// An endless source of `size`-byte reads.
    fn endless(size: usize) -> impl Stream<Item = Result<Vec<u8>, std::io::Error>> + Unpin {
        futures_util::stream::repeat_with(move || Ok(vec![7u8; size]))
    }

    #[tokio::test]
    async fn an_endless_answer_is_held_under_the_window_while_the_webview_reads_slowly() {
        let credit = Arc::new(Credit::new(CREDIT_WINDOW));
        let (handed, mut received) = mpsc::unbounded_channel::<Vec<u8>>();
        let largest_read = 16 * 1024;
        let target = 64 * CREDIT_WINDOW as u64;
        let pumping = {
            let credit = credit.clone();
            tokio::spawn(async move {
                pump(
                    endless(largest_read).take(target as usize / largest_read),
                    &credit,
                    |chunk| handed.send(chunk).map_err(|_| CloudError::aborted("gone")),
                    |error: std::io::Error| CloudError::control_plane_unreachable(error.to_string()),
                )
                .await
            })
        };
        // The webview reads a chunk, waits, then acknowledges it.
        let mut read = 0u64;
        while read < target {
            let chunk = received.recv().await.unwrap();
            tokio::task::yield_now().await;
            assert!(credit.outstanding() < CREDIT_WINDOW + largest_read);
            read += chunk.len() as u64;
            credit.acknowledge(chunk.len()).unwrap();
        }
        let delivered = pumping.await.unwrap().unwrap();
        assert_eq!(delivered.bytes, target);
        assert!(delivered.peak_buffered < CREDIT_WINDOW + largest_read, "{}", delivered.peak_buffered);
    }

    #[tokio::test]
    async fn an_answer_nobody_reads_stops_being_read_at_the_window() {
        let credit = Credit::new(CREDIT_WINDOW);
        let reads = AtomicUsize::new(0);
        let counted = endless(4096).inspect(|_| {
            reads.fetch_add(1, Ordering::SeqCst);
        });
        let pumped = pump(counted, &credit, |_| Ok(()), |error: std::io::Error| CloudError::aborted(error.to_string()));
        assert!(tokio::time::timeout(Duration::from_millis(200), pumped).await.is_err());
        assert!(credit.outstanding() >= CREDIT_WINDOW && credit.outstanding() < CREDIT_WINDOW + 4096);
        assert_eq!(reads.load(Ordering::SeqCst) * 4096, credit.outstanding());
    }

    #[tokio::test]
    async fn a_64_mib_change_set_is_held_under_the_budget_while_it_is_written() {
        let exchange = Arc::new(Exchange::new(CREDIT_WINDOW));
        let receiver = exchange.outgoing.take().unwrap();
        let peak = Arc::new(AtomicUsize::new(0));
        let writer = {
            let exchange = exchange.clone();
            let peak = peak.clone();
            tokio::spawn(async move {
                let mut body = Box::pin(body_stream(receiver));
                let mut written = 0usize;
                while let Some(chunk) = body.next().await {
                    peak.fetch_max(exchange.outgoing.held(), Ordering::SeqCst);
                    tokio::time::sleep(Duration::from_micros(200)).await;
                    written += chunk.unwrap().len();
                }
                written
            })
        };
        let chunk = 256 * 1024;
        for _ in 0..(64 * 1024 * 1024 / chunk) {
            assert!(exchange.outgoing.push(Outgoing::Bytes(vec![1u8; chunk])).await.unwrap());
            peak.fetch_max(exchange.outgoing.held(), Ordering::SeqCst);
        }
        assert!(exchange.outgoing.push(Outgoing::End).await.unwrap());
        assert_eq!(writer.await.unwrap(), 64 * 1024 * 1024);
        assert!(peak.load(Ordering::SeqCst) <= CREDIT_WINDOW);
        assert!(exchange.outgoing.push(Outgoing::Bytes(vec![0; CREDIT_WINDOW + 1])).await.is_err());
    }

    #[tokio::test]
    async fn a_webview_s_exchanges_end_with_its_page_and_no_other_webview_s() {
        let exchanges = Exchanges::default();
        let (mine, also_mine) = (exchanges.open("main").unwrap(), exchanges.open("main").unwrap());
        let other = exchanges.open("add-control-plane").unwrap();
        let abandoned = exchanges.get(&mine).unwrap();
        exchanges.close_all_of("main");
        assert!(exchanges.get(&mine).is_none() && exchanges.get(&also_mine).is_none());
        assert!(exchanges.get(&other).is_some());
        // What waited on it stops: its credit wait returns.
        abandoned.closed().await;
    }

    #[tokio::test]
    async fn a_closed_exchange_releases_a_push_waiting_for_room() {
        let exchange = Arc::new(Exchange::new(8));
        let _receiver = exchange.outgoing.take().unwrap();
        assert!(exchange.outgoing.push(Outgoing::Bytes(vec![0; 8])).await.unwrap());
        let waiting = {
            let exchange = exchange.clone();
            tokio::spawn(async move { exchange.outgoing.push(Outgoing::Bytes(vec![0; 1])).await })
        };
        tokio::time::sleep(Duration::from_millis(20)).await;
        assert!(!waiting.is_finished());
        exchange.close();
        assert_eq!(waiting.await.unwrap(), Ok(false));
        exchange.closed().await;
    }

    // Two private CAs: the control plane's certificate is issued by one; a
    // transport pinned to the other refuses it, naming the host and the pin.

    struct Issued {
        ca_der: Vec<u8>,
        server: Arc<rustls::ServerConfig>,
    }

    fn private_ca(host: &str) -> Issued {
        use rcgen::{BasicConstraints, CertificateParams, IsCa, KeyPair};
        let ca_key = KeyPair::generate().unwrap();
        let mut ca_params = CertificateParams::new(Vec::<String>::new()).unwrap();
        ca_params.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
        let ca = ca_params.self_signed(&ca_key).unwrap();
        let leaf_key = KeyPair::generate().unwrap();
        let issuer = rcgen::Issuer::from_params(&ca_params, &ca_key);
        let leaf = CertificateParams::new(vec![host.to_string()]).unwrap().signed_by(&leaf_key, &issuer).unwrap();
        let provider = Arc::new(rustls::crypto::ring::default_provider());
        let server = rustls::ServerConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .unwrap()
            .with_no_client_auth()
            .with_single_cert(
                vec![leaf.der().clone(), ca.der().clone()],
                rustls::pki_types::PrivateKeyDer::try_from(leaf_key.serialize_der()).unwrap(),
            )
            .unwrap();
        Issued { ca_der: ca.der().to_vec(), server: Arc::new(server) }
    }

    /// Answers every request on `localhost` with `200 ok` over TLS.
    async fn control_plane(server: Arc<rustls::ServerConfig>) -> u16 {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let acceptor = tokio_rustls::TlsAcceptor::from(server);
        tokio::spawn(async move {
            loop {
                let (stream, _) = listener.accept().await.unwrap();
                let acceptor = acceptor.clone();
                tokio::spawn(async move {
                    let Ok(mut tls) = acceptor.accept(stream).await else { return };
                    let mut head = Vec::new();
                    let mut byte = [0u8; 1];
                    while !head.ends_with(b"\r\n\r\n") && tls.read(&mut byte).await.unwrap_or(0) == 1 {
                        head.push(byte[0]);
                    }
                    let origin = String::from_utf8_lossy(&head)
                        .lines()
                        .find_map(|line| line.to_ascii_lowercase().strip_prefix("origin: ").map(str::to_string))
                        .unwrap_or_default();
                    let body = format!("ok {origin}");
                    let _ = tls
                        .write_all(format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).as_bytes())
                        .await;
                    let _ = tls.shutdown().await;
                });
            }
        });
        port
    }

    /// A session front's byte channel over TLS: it answers each binary frame
    /// with the `Origin` its handshake carried, then closes when asked.
    async fn byte_channel(server: Arc<rustls::ServerConfig>) -> u16 {
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let acceptor = tokio_rustls::TlsAcceptor::from(server);
        tokio::spawn(async move {
            let (stream, _) = listener.accept().await.unwrap();
            let tls = acceptor.accept(stream).await.unwrap();
            let origin = Arc::new(Mutex::new(String::new()));
            let seen = origin.clone();
            let mut socket = tokio_tungstenite::accept_hdr_async(
                tls,
                move |request: &tokio_tungstenite::tungstenite::handshake::server::Request, response| {
                    let header = request.headers().get("origin").and_then(|v| v.to_str().ok()).unwrap_or_default();
                    *seen.lock().unwrap() = header.to_string();
                    Ok(response)
                },
            )
            .await
            .unwrap();
            while let Some(Ok(message)) = socket.next().await {
                if let Message::Binary(_) = message {
                    let origin = origin.lock().unwrap().clone();
                    socket.send(Message::Text(origin.into())).await.unwrap();
                }
            }
        });
        port
    }

    #[derive(Default)]
    struct Frames {
        opened: bool,
        frames: Vec<Frame>,
    }

    impl FrameSink for Frames {
        fn opened(&mut self) -> Result<(), CloudError> {
            self.opened = true;
            Ok(())
        }
        fn frame(&mut self, frame: Frame) -> Result<(), CloudError> {
            self.frames.push(frame);
            Ok(())
        }
    }

    #[tokio::test]
    async fn opens_the_byte_channel_through_the_pinned_client_and_closes_it_cleanly() {
        let pinned = private_ca("localhost");
        let port = byte_channel(pinned.server.clone()).await;
        let transport = PinnedTransport::new(&format!("https://localhost:{port}"), "Lab", &pinned.ca_der).unwrap();
        let exchange = Arc::new(Exchange::new(CREDIT_WINDOW));
        let sending = {
            let exchange = exchange.clone();
            tokio::spawn(async move {
                assert!(exchange.outgoing.push(Outgoing::Bytes(vec![1, 2, 3])).await.unwrap());
                while exchange.credit.outstanding() == 0 {
                    tokio::time::sleep(Duration::from_millis(5)).await;
                }
                assert!(exchange.outgoing.push(Outgoing::Close { code: 1000, reason: "client closed".into() }).await.unwrap());
            })
        };
        let mut frames = Frames::default();
        let url = format!("wss://localhost:{port}/v1/sessions/s1/io?ticket=t");
        let closed = socket(&transport, "tauri://localhost", &url, &exchange, &mut frames).await.unwrap();
        sending.await.unwrap();
        assert!(frames.opened);
        assert_eq!(frames.frames, vec![Frame::Text("tauri://localhost".into())]);
        assert_eq!(closed, SocketClosed { code: 1000, reason: "client closed".into(), clean: true, messages: 1 });
    }

    #[derive(Default)]
    struct Collected {
        head: Option<ResponseHead>,
        body: Vec<u8>,
    }

    impl ResponseSink for Collected {
        fn head(&mut self, head: ResponseHead) -> Result<(), CloudError> {
            self.head = Some(head);
            Ok(())
        }
        fn chunk(&mut self, bytes: Vec<u8>) -> Result<(), CloudError> {
            self.body.extend(bytes);
            Ok(())
        }
    }

    fn get(url: &str) -> FetchRequest {
        FetchRequest {
            method: "GET".into(),
            url: url.into(),
            headers: vec![("Origin".into(), "https://evil.example".into())],
            redirect: "error".into(),
            body: false,
        }
    }

    #[tokio::test]
    async fn sends_only_to_a_certificate_the_pinned_ca_vouches_for() {
        let pinned = private_ca("localhost");
        let other = private_ca("localhost");
        let port = control_plane(pinned.server.clone()).await;
        let url = format!("https://localhost:{port}/runner/v1/health");
        let address = format!("https://localhost:{port}");

        let trusted = PinnedTransport::new(&address, "Lab", &pinned.ca_der).unwrap();
        let mut collected = Collected::default();
        let exchange = Exchange::new(CREDIT_WINDOW);
        fetch(&trusted, "tauri://localhost", get(&url), &exchange, &mut collected).await.unwrap();
        assert_eq!(collected.head.unwrap().status, 200);
        // The webview's own origin, never the one it supplied.
        assert_eq!(String::from_utf8(collected.body).unwrap(), "ok tauri://localhost");

        let wrong = PinnedTransport::new(&address, "Lab", &other.ca_der).unwrap();
        let refused = fetch(&wrong, "tauri://localhost", get(&url), &Exchange::new(CREDIT_WINDOW), &mut Collected::default())
            .await
            .unwrap_err();
        assert_eq!(refused.code, "control_plane_unreachable");
        assert!(refused.message.starts_with(&format!("localhost presented a certificate the CA pinned for Lab ({address})")), "{}", refused.message);
    }
}
