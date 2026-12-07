//! The session model's directory part, linked by the control plane: what a session
//! may be asked to be (`requests`, `apps`), where it goes (`placement`), its
//! addresses (`addresses`), and what its front's events become on the runner
//! protocol's event stream (`events`, `open_url`). Pure: the store, the clock and
//! the network are the caller's. No Node twin — the control plane is Rust.

pub mod addresses;
pub mod apps;
pub mod events;
pub mod open_url;
pub mod placement;
pub mod requests;

use serde_json::{Map, Value};

/// How long a session runs with no subscriber before it is suspended.
pub const IDLE_SECONDS: i64 = 300;
/// How long a session's workload runs at most: its front's lifetime, which the N/N−1 window rests on.
pub const RUNNING_SECONDS: i64 = 6 * 60 * 60;
/// How long a suspended or failed session is kept before it is deleted with its storage.
pub const RETENTION_SECONDS: i64 = 30 * 24 * 60 * 60;
/// The workspace writes a front takes in a minute.
pub const RELOADS_PER_MINUTE: u32 = 30;
/// The applications of one session: the slots of its workload.
pub const MAX_APPS: usize = 8;
/// How long a stop waits before it kills.
pub const STOP_GRACE_MS: u64 = 10_000;
/// How long an open request waits for the routing announced before it.
pub const ROUTING_WAIT_SECONDS: i64 = 10;
/// The oldest telo release a front supervises: the first whose `telo run --watch` ends a one-shot generation
/// with `Kernel.Stopped`, and takes `--no-input`.
pub const MIN_SUPERVISABLE_TELO: &str = "0.123.0";

/// A refusal of the runner protocol: its status, its code, the words, each failing member by pointer, and the
/// code's extensions.
#[derive(Debug, Clone, PartialEq)]
pub struct Refusal {
    pub status: u16,
    pub code: &'static str,
    pub message: String,
    pub errors: Vec<(String, String)>,
    pub extensions: Map<String, Value>,
}

impl Refusal {
    pub fn new(status: u16, code: &'static str, message: impl Into<String>) -> Self {
        Self {
            status,
            code,
            message: message.into(),
            errors: Vec::new(),
            extensions: Map::new(),
        }
    }

    pub fn with(mut self, extension: &str, value: impl Into<Value>) -> Self {
        self.extensions.insert(extension.to_owned(), value.into());
        self
    }

    /// `400 validation_failed`, naming each failing member.
    pub fn validation_failed(errors: Vec<(String, String)>) -> Self {
        Self {
            errors,
            ..Self::new(
                400,
                "validation_failed",
                "The request does not have the shape it must.",
            )
        }
    }
}
