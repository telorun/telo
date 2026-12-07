//! The command. No Node twin.
//!
//! The program serves from Unix sockets and stops on SIGTERM, so it is Linux's (and macOS's, for
//! development); the library it is built over, which `telo-studio-server` links, builds everywhere.

#![forbid(unsafe_code)]

#[cfg(unix)]
mod program;

#[cfg(unix)]
fn main() -> std::process::ExitCode {
    program::main()
}

#[cfg(not(unix))]
fn main() -> std::process::ExitCode {
    eprintln!("telo-control-plane runs on Linux; its library builds on Windows and macOS too.");
    std::process::ExitCode::FAILURE
}
