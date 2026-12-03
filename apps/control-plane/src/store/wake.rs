//! Hints that something was written. No Node twin.

use std::sync::Arc;
use std::time::Duration;

use tokio::sync::broadcast;
use tokio::sync::broadcast::error::RecvError;
use tokio::time::timeout;

use crate::bounds::WAKE_QUEUE;

/// Every topic, told to whoever listens. A hint may be missed or be of nothing: a waiter asks the store
/// again anyway.
#[derive(Clone)]
pub struct Wake(broadcast::Sender<Option<Arc<str>>>);

impl Wake {
    pub fn new() -> Self {
        Self(broadcast::channel(WAKE_QUEUE).0)
    }

    pub fn emit(&self, topic: &str) {
        // Nobody listening is nobody to tell.
        let _ = self.0.send(Some(topic.into()));
    }

    /// Wakes everybody, whatever they wait for.
    pub fn emit_all(&self) {
        let _ = self.0.send(None);
    }

    /// Listens from now on: what is written between listening and [`Waiter::wait`] is not missed.
    pub fn listen(&self) -> Waiter {
        Waiter(self.0.subscribe())
    }
}

impl Default for Wake {
    fn default() -> Self {
        Self::new()
    }
}

pub struct Waiter(broadcast::Receiver<Option<Arc<str>>>);

impl Waiter {
    /// Waits until `topic` is hinted, or for `at_most`.
    pub async fn wait(&mut self, topic: &str, at_most: Duration) {
        let hinted = async {
            loop {
                match self.0.recv().await {
                    Ok(Some(hint)) if &*hint != topic => {}
                    // One too slow to have heard everything asks, as does one nobody can hint any more.
                    Ok(_) | Err(RecvError::Lagged(_)) => return,
                    Err(RecvError::Closed) => std::future::pending().await,
                }
            }
        };
        // Its end and its time are the same to the waiter: it asks the store.
        let _ = timeout(at_most, hinted).await;
    }
}
