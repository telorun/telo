//! Server-sent events: written as they come, kept open by comments, and ended with the credential they were
//! opened with. No Node twin.

use std::sync::Arc;
use std::time::Duration;

use serde::Serialize;
use telorun_deploy_protocol::{encode_comment, encode_event, EVENTS_MEDIA_TYPE, KEEPALIVE};
use telorun_http_transport::http::header::CONTENT_TYPE;
use telorun_http_transport::{Body, BodySender};
use tokio::time::Instant;

use super::handlers::Call;
use super::message::Outgoing;
use crate::error::Failure;
use crate::host::Host;
use crate::identity::caller::{still_works, Caller, Credential};
use crate::in_read;
use crate::store::wake::Waiter;

/// The reader of a stream, and how long it may read.
pub struct Reader {
    sender: BodySender,
    credential: Credential,
    token_id: String,
    expires_at: Option<i64>,
    /// Until it is told that the stream is still there.
    quiet_until: Instant,
}

/// What a wait came to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Waited {
    /// There may be something to send.
    Ask,
    /// Nobody reads any more, or may.
    Over,
}

/// Opens a stream for a call.
pub fn open(call: &Call<'_>) -> (Reader, Outgoing) {
    open_for(call.caller)
}

/// Opens a stream read with a caller's credential.
pub fn open_for(caller: &Caller) -> (Reader, Outgoing) {
    let (sender, body) = Body::channel(None);
    let reader = Reader {
        sender,
        credential: caller.credential,
        token_id: caller.token_id.clone(),
        expires_at: caller.expires_at,
        quiet_until: Instant::now() + KEEPALIVE,
    };
    (reader, Outgoing::empty(200).header(CONTENT_TYPE, EVENTS_MEDIA_TYPE).body(body))
}

impl Reader {
    /// Sends one event; `false` once nobody reads.
    pub async fn send(&mut self, id: Option<&str>, data: &impl Serialize) -> bool {
        let text = match encode_event(id, data) {
            Ok(text) => text,
            Err(error) => {
                tracing::error!(reason = %error, "an event could not be written");
                return false;
            }
        };
        self.quiet_until = Instant::now() + KEEPALIVE;
        self.sender.send(text).await
    }

    /// Waits for a hint, for at most `most`; keeps the stream open meanwhile.
    pub async fn wait(&mut self, host: &Arc<Host>, waiter: &mut Waiter, topic: &str, most: Duration) -> Waited {
        let mut patience = most.min(self.quiet_until.saturating_duration_since(Instant::now()));
        if let Some(expires_at) = self.expires_at {
            let left = u64::try_from(expires_at - host.store.now()).unwrap_or(0);
            if left == 0 {
                return Waited::Over;
            }
            patience = patience.min(Duration::from_millis(left));
        }
        tokio::select! {
            () = waiter.wait(topic, patience) => {}
            () = host.stopped() => return Waited::Over,
        }
        if Instant::now() < self.quiet_until {
            return Waited::Ask;
        }
        self.quiet_until = Instant::now() + KEEPALIVE;
        if !self.sender.send(encode_comment("")).await {
            return Waited::Over;
        }
        // One ended meanwhile reads no further.
        let living: Result<bool, Failure> =
            in_read!(&host.store, tx => still_works(&tx, self.credential, &self.token_id).await);
        match living {
            Ok(false) => Waited::Over,
            // A store that is away says nothing of the credential.
            _ => Waited::Ask,
        }
    }

    /// The stream is over: its last event was sent, or it is opened again.
    pub async fn finish(self) {
        self.sender.finish().await;
    }
}
