//! The app slot: a supervisor running one app process at a time as its driver
//! asks over the slot protocol (`specs/supervisor-protocol.md` Part A). An app
//! container's main process serves it over a WebSocket; a front drives its local
//! slots in process. No Node twin — the crate runs where no runtime is.

pub mod bearer_token;
pub mod output_ring;
pub mod protocol;
pub mod supervisor;

#[cfg(unix)]
pub mod connection;
#[cfg(unix)]
#[cfg(unix)]
pub mod port_forward;
#[cfg(unix)]
pub mod serve;
#[cfg(unix)]
pub mod supervisor_config;
