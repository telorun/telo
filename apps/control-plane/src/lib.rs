//! `telo-control-plane` — the deploy protocol at one address, on SQLite or PostgreSQL. `README.md` is the
//! operator's reference and `CLAUDE.md` the guide to the code.
//!
//! Rust only: there is no Node twin.

#![forbid(unsafe_code)]

pub mod agents;
pub mod backups;
pub mod blobs;
pub mod bounds;
pub mod certificate_authority;
pub mod commands;
pub mod config;
pub mod der;
pub mod dns;
pub mod engine;
pub mod error;
pub mod host;
pub mod identity;
pub mod instants;
pub mod local_target;
pub mod log;
pub mod maintenance;
pub mod mirror;
pub mod model;
pub mod other_machines;
pub mod outbound;
pub mod protocol;
pub mod random;
pub mod release_files;
pub mod release_index;
pub mod sealing;
pub mod server;
pub mod start;
pub mod store;

pub const VERSION: &str = env!("CARGO_PKG_VERSION");
