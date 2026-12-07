//! The Rust session model: the directory the control plane links (`directory`),
//! and the session supervisor executable and the library behind it. Its front role serves a session origin's routes
//! and owns the session's processes (`front`); its slot role is the app-container
//! supervisor a front drives (`slot`). Both rest on one
//! platform seam (`platform`) so they build on Linux, macOS and Windows.
//! Protocols: `specs/supervisor-protocol.md`.
//!
//! A crate with no Node twin: the supervisor runs inside workloads with no
//! runtime in them, so it is one statically linked executable that links no
//! telo runtime.

pub mod directory;
pub mod front;
pub mod listen_address;
pub mod log;
pub mod platform;
pub mod slot;
