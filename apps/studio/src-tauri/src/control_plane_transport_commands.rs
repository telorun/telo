//! The commands of the byte transport (`control_plane_transport`): the webview
//! opens an exchange, starts a fetch or a socket on it with channels for the
//! answer, streams its body or frames with `control_plane_send`, acknowledges
//! what it read, and closes the exchange to abort. Only a listed control plane
//! with a pinned `ca` is served, through the client pinned to it, found once
//! per address and pin and kept in memory.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use tauri::ipc::{Channel, InvokeBody, InvokeResponseBody, Request};
use tauri::{AppHandle, State, Webview};

use crate::cloud_error::CloudError;
use crate::control_plane_http::pinned_root_of;
use crate::control_plane_transport::{
    fetch, socket, Delivered, Exchanges, FetchRequest, Frame, FrameSink, Outgoing, PinnedTransport, ResponseHead,
    ResponseSink, SocketClosed,
};
use crate::control_plane_transport_rules::webview_origin;
use crate::control_planes::ControlPlanesState;

const EXCHANGE_HEADER: &str = "telo-exchange";
/// `body` (a request body's chunk), `end`, `binary` or `text`.
const FRAME_HEADER: &str = "telo-frame";

#[derive(Default)]
pub struct ControlPlaneTransportState {
    exchanges: Exchanges,
    transports: Mutex<HashMap<(String, String), Arc<PinnedTransport>>>,
}

impl ControlPlaneTransportState {
    /// Ends every exchange a webview opened, where its page changed or it closed.
    pub fn close_exchanges_of(&self, webview: &str) {
        self.exchanges.close_all_of(webview);
    }

    async fn transport(
        &self,
        app: &AppHandle,
        planes: &ControlPlanesState,
        address: &str,
    ) -> Result<Arc<PinnedTransport>, CloudError> {
        let entry = planes.listed(app, address).await?;
        let Some(ca) = entry.ca.clone() else {
            return Err(CloudError::invalid_request(format!(
                "{} is verified by this computer's trust store: the editor reaches it directly.",
                entry.title
            )));
        };
        let key = (entry.address.clone(), ca);
        if let Some(known) = self.transports.lock().unwrap().get(&key) {
            return Ok(known.clone());
        }
        let root = pinned_root_of(&entry.address, &key.1).await?;
        let transport = Arc::new(PinnedTransport::new(&entry.address, &entry.title, &root)?);
        self.transports.lock().unwrap().insert(key, transport.clone());
        Ok(transport)
    }
}

/// The origin of the page that asked, never one the page names.
fn origin_of(webview: &Webview) -> Result<String, CloudError> {
    let page = webview.url().map_err(|error| {
        CloudError::invalid_request(format!("The editor's page address could not be read: {error}"))
    })?;
    webview_origin(&page).ok_or_else(|| CloudError::invalid_request(format!("{page} has no origin to send.")))
}

fn undeliverable(error: tauri::Error) -> CloudError {
    CloudError::aborted(format!("The answer could not be handed to the editor: {error}"))
}

fn aborted() -> CloudError {
    CloudError::aborted("The editor gave the request up.")
}

struct Channels {
    on_head: Channel<ResponseHead>,
    on_chunk: Channel<InvokeResponseBody>,
}

impl ResponseSink for Channels {
    fn head(&mut self, head: ResponseHead) -> Result<(), CloudError> {
        self.on_head.send(head).map_err(undeliverable)
    }
    fn chunk(&mut self, bytes: Vec<u8>) -> Result<(), CloudError> {
        self.on_chunk.send(InvokeResponseBody::Raw(bytes)).map_err(undeliverable)
    }
}

struct SocketChannels {
    on_open: Channel<()>,
    on_message: Channel<InvokeResponseBody>,
}

impl FrameSink for SocketChannels {
    fn opened(&mut self) -> Result<(), CloudError> {
        self.on_open.send(()).map_err(undeliverable)
    }
    fn frame(&mut self, frame: Frame) -> Result<(), CloudError> {
        // Raw arrives as an ArrayBuffer, JSON text as a string.
        let body = match frame {
            Frame::Binary(bytes) => InvokeResponseBody::Raw(bytes),
            Frame::Text(text) => InvokeResponseBody::Json(serde_json::to_string(&text).expect("a string serializes")),
        };
        self.on_message.send(body).map_err(undeliverable)
    }
}

#[tauri::command]
pub fn control_plane_exchange_open(
    webview: Webview,
    state: State<'_, ControlPlaneTransportState>,
) -> Result<String, CloudError> {
    state.exchanges.open(webview.label())
}

/// Ends an exchange: its fetch or socket stops, and a push waiting for room
/// returns.
#[tauri::command]
pub fn control_plane_exchange_close(state: State<'_, ControlPlaneTransportState>, id: String) {
    state.exchanges.close(&id);
}

/// The webview read `bytes` more of an answer or a socket's frames. An
/// exchange that has ended takes none.
#[tauri::command]
pub fn control_plane_acknowledge(
    state: State<'_, ControlPlaneTransportState>,
    id: String,
    bytes: usize,
) -> Result<(), CloudError> {
    match state.exchanges.get(&id) {
        Some(exchange) => exchange.credit.acknowledge(bytes),
        None => Ok(()),
    }
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn control_plane_fetch(
    app: AppHandle,
    webview: Webview,
    planes: State<'_, ControlPlanesState>,
    state: State<'_, ControlPlaneTransportState>,
    id: String,
    address: String,
    request: FetchRequest,
    on_head: Channel<ResponseHead>,
    on_chunk: Channel<InvokeResponseBody>,
) -> Result<Delivered, CloudError> {
    let exchange = state.exchanges.get(&id).ok_or_else(aborted)?;
    let outcome = async {
        let transport = state.transport(&app, &planes, &address).await?;
        let origin = origin_of(&webview)?;
        let mut channels = Channels { on_head, on_chunk };
        tokio::select! {
            delivered = fetch(&transport, &origin, request, &exchange, &mut channels) => delivered,
            _ = exchange.closed() => Err(aborted()),
        }
    }
    .await;
    state.exchanges.close(&id);
    outcome
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn control_plane_socket(
    app: AppHandle,
    webview: Webview,
    planes: State<'_, ControlPlanesState>,
    state: State<'_, ControlPlaneTransportState>,
    id: String,
    address: String,
    url: String,
    on_open: Channel<()>,
    on_message: Channel<InvokeResponseBody>,
) -> Result<SocketClosed, CloudError> {
    let exchange = state.exchanges.get(&id).ok_or_else(aborted)?;
    let outcome = async {
        let transport = state.transport(&app, &planes, &address).await?;
        let origin = origin_of(&webview)?;
        let mut channels = SocketChannels { on_open, on_message };
        tokio::select! {
            closed = socket(&transport, &origin, &url, &exchange, &mut channels) => closed,
            _ = exchange.closed() => Err(aborted()),
        }
    }
    .await;
    state.exchanges.close(&id);
    outcome
}

/// One chunk of a request body, its end, or one socket frame — raw bytes, the
/// exchange and the kind in headers. Resolves once the shell holds it under
/// its budget; false when nothing takes it any more.
#[tauri::command]
pub async fn control_plane_send(
    request: Request<'_>,
    state: State<'_, ControlPlaneTransportState>,
) -> Result<bool, CloudError> {
    let header = |name: &str| request.headers().get(name).and_then(|v| v.to_str().ok()).unwrap_or_default();
    let Some(exchange) = state.exchanges.get(header(EXCHANGE_HEADER)) else {
        return Ok(false);
    };
    let bytes = match request.body() {
        InvokeBody::Raw(bytes) => bytes.clone(),
        InvokeBody::Json(_) => return Err(CloudError::invalid_request("A chunk is sent as raw bytes.")),
    };
    let item = match header(FRAME_HEADER) {
        "body" | "binary" => Outgoing::Bytes(bytes),
        "end" => Outgoing::End,
        "text" => Outgoing::Text(
            String::from_utf8(bytes).map_err(|_| CloudError::invalid_request("A text frame is not UTF-8."))?,
        ),
        other => return Err(CloudError::invalid_request(format!("'{other}' is not a kind of chunk."))),
    };
    exchange.outgoing.push(item).await
}

/// Starts a socket's closing handshake.
#[tauri::command]
pub async fn control_plane_socket_close(
    state: State<'_, ControlPlaneTransportState>,
    id: String,
    code: u16,
    reason: String,
) -> Result<bool, CloudError> {
    match state.exchanges.get(&id) {
        Some(exchange) => exchange.outgoing.push(Outgoing::Close { code, reason }).await,
        None => Ok(false),
    }
}
