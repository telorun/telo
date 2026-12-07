//! `telo-router` — sends each HTTP request to the upstream its `Host` leads to, by a table one client
//! pushes over a control stream. It knows hosts and upstreams, nothing of what they serve; `README.md` is
//! the reference.
//!
//! Rust only: there is no Node twin.

#![forbid(unsafe_code)]

pub mod bounds;
pub mod control;
mod control_stream;
mod faults;
#[cfg(unix)]
mod handover;
mod listen;
mod log;
mod proxy;
mod router;
mod routes;

pub use control_stream::Token;
pub use faults::Faults;
pub use listen::{port_only, Listen};
pub use proxy::Proxy;
pub use router::{run, Control, Ended, Options, Outcome, RouterError};
pub use routes::{route_host, upstream, Route, Routes};
