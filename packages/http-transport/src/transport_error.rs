//! What went wrong, told apart by what a caller can do about it. No Node twin.

use std::error::Error;
use std::net::IpAddr;

/// A wait that came to its end.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Deadline {
    Connect,
    Idle,
    Overall,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TransportFailure {
    /// The request cannot be sent as it stands: no host, another scheme, `https` without TLS.
    InvalidRequest,
    /// The egress policy admits not every address the host has.
    EgressDenied { address: IpAddr },
    /// The host has no address.
    Unresolved,
    /// Nothing accepted the connection.
    Unreachable,
    /// The TLS handshake failed, or what TLS was to be set up from is not usable.
    Tls,
    TimedOut(Deadline),
    /// The connection ended, or carried something that is not HTTP, before the message did.
    Interrupted,
    /// A body is larger than its reader's limit.
    BodyTooLarge { limit: u64 },
    /// The caller's own request body failed.
    RequestBody,
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{message}")]
pub struct TransportError {
    pub failure: TransportFailure,
    pub message: String,
}

impl TransportError {
    pub(crate) fn new(failure: TransportFailure, message: impl Into<String>) -> Self {
        Self { failure, message: message.into() }
    }

    pub(crate) fn timed_out(deadline: Deadline, message: impl Into<String>) -> Self {
        Self::new(TransportFailure::TimedOut(deadline), message)
    }

    /// A failed exchange, as hyper reports it.
    pub(crate) fn exchange(doing: &str, error: &hyper::Error) -> Self {
        let failure = if error.is_user() { TransportFailure::RequestBody } else { TransportFailure::Interrupted };
        Self::new(failure, format!("{doing} failed: {}", described(error)))
    }
}

/// An error with what caused it, each cause once.
pub(crate) fn described(error: &(dyn Error + 'static)) -> String {
    let mut text = error.to_string();
    let mut source = error.source();
    while let Some(cause) = source {
        let cause_text = cause.to_string();
        if !text.ends_with(&cause_text) {
            text = format!("{text}: {cause_text}");
        }
        source = cause.source();
    }
    text
}
