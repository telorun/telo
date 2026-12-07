//! The Telo agent: a library and the program over it (`main.rs`). The wire is
//! `packages/agent-protocol/README.md`; this directory's `README.md` is the operator's view and its
//! `CLAUDE.md` the map.
//!
//! Rust only: there is no Node twin.

#![forbid(unsafe_code)]

pub mod agent;
pub mod agent_state;
pub mod bounds;
pub mod config;
pub mod control_plane;
pub mod driver;
pub mod drivers;
pub mod enroll;
pub mod enrollment;
pub mod error;
pub mod files;
pub mod holdings;
pub mod identity;
pub mod instants;
pub mod ledger;
pub mod legacy;
pub mod log;
pub mod log_lines;
pub mod log_tails;
pub mod machine;
pub mod outbound;
pub mod platform;
pub mod preparations;
#[cfg(unix)]
pub mod program;
pub mod random;
pub mod relay;
pub mod reporting;
pub mod sessions;
pub mod state_lock;
pub mod status;
pub mod successor;
pub mod supervisor;
pub mod teardown;
pub mod unverified_fetch;
pub mod update;
pub mod upstream_archives;
pub mod upstream_releases;

use std::future::Future;
use std::pin::Pin;
use std::sync::OnceLock;

/// The release this is.
pub fn version() -> &'static str {
    ANOTHER_VERSION.get().map_or(env!("CARGO_PKG_VERSION"), String::as_str)
}

static ANOTHER_VERSION: OnceLock<String> = OnceLock::new();

/// Makes this process say it is another release: a test's program that stands for one.
pub fn be_version(version: &str) {
    // The first is kept.
    drop(ANOTHER_VERSION.set(version.to_owned()));
}

/// Work that is awaited on the agent's one thread.
pub type Work<'a, T> = Pin<Box<dyn Future<Output = T> + 'a>>;
