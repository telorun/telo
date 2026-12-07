//! `telo-studio-server` — the whole stack on one computer, loopback only: the control plane and the agent with
//! the host driver in one process, the bundled Caddy, session router and telo release its children. `README.md`
//! is the reference and `CLAUDE.md` the guide to the code.
//!
//! Rust only: there is no Node twin.

#![forbid(unsafe_code)]

pub mod announcement;
pub mod arguments;
pub mod browser;
pub mod bundle;
pub mod log;
pub mod name_servers;
pub mod program;
pub mod refusal;
pub mod root;
pub mod sign_in;
pub mod stack;

pub const VERSION: &str = env!("CARGO_PKG_VERSION");

/// What this executable is run again as, before anything else: the keeper of its contained children
/// (`keep-children`) and a session's front (`supervisor …`). `None` for anything else.
pub fn hidden(arguments: &[String]) -> Option<std::process::ExitCode> {
    match arguments.first().map(String::as_str) {
        Some(telo_agent::platform::containment::KEEP_CHILDREN) => {
            Some(telo_agent::platform::containment::keep_children())
        }
        Some("supervisor") => Some(telo_agent::supervisor::main(&arguments[1..])),
        _ => None,
    }
}
