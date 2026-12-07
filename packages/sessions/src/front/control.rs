//! The front's control connection: the agent's one WebSocket at `/v1/front` on
//! the control listener, under the front's bearer token. The front says `hello`
//! first, the agent attaches in that generation, and from then on the agent
//! sends desired state and orders and the front sends its events. No Node twin —
//! the crate runs where no runtime is (see the crate README).

use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::handshake::server::{ErrorResponse, Request, Response};
use tokio_tungstenite::tungstenite::http::{header, StatusCode};
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
use tokio_tungstenite::tungstenite::protocol::CloseFrame;
use tokio_tungstenite::tungstenite::Message;

use crate::front::protocol::{close_code, parse_agent_message, AgentMessage, PATH};
use crate::front::{AgentOutgoing, Front};
use crate::log;
use crate::slot::bearer_token::{self, Credential};

/// How long a connection may stay open without attaching.
pub const ATTACH_WINDOW: Duration = Duration::from_secs(10);

static NEXT_CONNECTION: AtomicU64 = AtomicU64::new(1);

pub async fn serve(front: Arc<Front>, listener: TcpListener, token: Arc<[u8]>) {
    loop {
        match listener.accept().await {
            Ok((stream, _)) => {
                let id = NEXT_CONNECTION.fetch_add(1, Ordering::Relaxed);
                tokio::spawn(connection(Arc::clone(&front), stream, Arc::clone(&token), id));
            }
            Err(error) => {
                log::error(&format!("accepting an agent connection failed: {error}"));
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        }
    }
}

pub(crate) fn close_message(code: u16, reason: &str) -> Message {
    let mut end = reason.len().min(123);
    while !reason.is_char_boundary(end) {
        end -= 1;
    }
    Message::Close(Some(CloseFrame { code: CloseCode::from(code), reason: reason[..end].to_string().into() }))
}

async fn connection(front: Arc<Front>, stream: TcpStream, token: Arc<[u8]>, id: u64) {
    let mut authorization: Option<Vec<u8>> = None;
    let inspect = |request: &Request, response: Response| -> Result<Response, ErrorResponse> {
        if request.uri().path() != PATH {
            let mut refusal = ErrorResponse::new(Some(format!("no route; the front's control listener serves {PATH}\n")));
            *refusal.status_mut() = StatusCode::NOT_FOUND;
            return Err(refusal);
        }
        authorization = request.headers().get(header::AUTHORIZATION).map(|value| value.as_bytes().to_vec());
        Ok(response)
    };
    let Ok(socket) = tokio_tungstenite::accept_hdr_async(stream, inspect).await else { return };
    let (mut sink, mut source) = socket.split();
    let refusal = match bearer_token::judge(authorization.as_deref(), &token) {
        Credential::Valid => None,
        Credential::Missing => Some((close_code::TOKEN_MISSING, "a bearer token is required")),
        Credential::Invalid => Some((close_code::TOKEN_INVALID, "the bearer token is not this front's")),
    };
    if let Some((code, reason)) = refusal {
        log::warn(&format!("agent connection {id}: {reason}"));
        let _ = sink.send(close_message(code, reason)).await;
        return;
    }
    if sink.send(Message::Text(front.hello().into())).await.is_err() {
        return;
    }
    let last_seq = match tokio::time::timeout(ATTACH_WINDOW, source.next()).await {
        Err(_) => {
            let _ = sink.send(close_message(close_code::ATTACH_TIMEOUT, "no attach within the attach window")).await;
            return;
        }
        Ok(Some(Ok(Message::Text(text)))) => match parse_agent_message(&text) {
            Ok(AgentMessage::Attach { last_seq }) => last_seq,
            Ok(_) => {
                let _ = sink.send(close_message(close_code::PROTOCOL_ERROR, "the first message is attach")).await;
                return;
            }
            Err(refusal) => {
                log::warn(&format!("agent connection {id}: {}", refusal.reason()));
                let _ = sink.send(close_message(refusal.close_code(), &refusal.reason())).await;
                return;
            }
        },
        Ok(Some(Ok(Message::Close(_)))) | Ok(None) | Ok(Some(Err(_))) => return,
        Ok(Some(Ok(_))) => {
            let _ = sink.send(close_message(close_code::PROTOCOL_ERROR, "the first message is attach")).await;
            return;
        }
    };

    let (outgoing, mut queued) = mpsc::unbounded_channel();
    let pending = Arc::new(AtomicUsize::new(0));
    front.attach_agent(id, outgoing.clone(), Arc::clone(&pending), last_seq);
    log::info(&format!("agent connection {id} attached from seq {last_seq}"));
    let writer_front = Arc::clone(&front);
    let mut writer = tokio::spawn(async move {
        while let Some(next) = queued.recv().await {
            match next {
                AgentOutgoing::Text(text) => {
                    let len = text.len();
                    let sent = sink.send(Message::Text(text.into())).await;
                    writer_front.agent_sent(id, len);
                    if sent.is_err() {
                        return;
                    }
                }
                AgentOutgoing::Close(code, reason) => {
                    let _ = sink.send(close_message(code, &reason)).await;
                    return;
                }
            }
        }
    });
    let reader = async {
        while let Some(message) = source.next().await {
            match message {
                Ok(Message::Text(text)) => match parse_agent_message(&text) {
                    Ok(AgentMessage::Attach { .. }) => {
                        let _ = outgoing.send(AgentOutgoing::Close(close_code::PROTOCOL_ERROR, "attach is sent once".into()));
                        return;
                    }
                    Ok(message) => front.handle_agent_message(message),
                    Err(refusal) => {
                        log::warn(&format!("agent connection {id}: {}", refusal.reason()));
                        let _ = outgoing.send(AgentOutgoing::Close(refusal.close_code(), refusal.reason()));
                        return;
                    }
                },
                Ok(Message::Binary(_)) => {
                    let _ = outgoing.send(AgentOutgoing::Close(close_code::PROTOCOL_ERROR, "the control connection carries text frames".into()));
                    return;
                }
                Ok(Message::Close(_)) | Err(_) => return,
                Ok(_) => {}
            }
        }
    };
    tokio::select! {
        _ = reader => {}
        _ = &mut writer => {}
    }
    front.detach_agent(id);
    drop(outgoing);
    if tokio::time::timeout(Duration::from_secs(1), &mut writer).await.is_err() {
        writer.abort();
    }
    log::info(&format!("agent connection {id} ended"));
}
