//! `telo-agent supervisor …`: this executable is also the session supervisor (`packages/sessions`), taking the
//! arguments and variables the `supervisor` executable takes — `supervisor front --workspace <dir>` a session's
//! front, anything else an app-container slot. So the front a driver starts is a signed file of the agent's own
//! release, and speaks the front protocol generation of that release. No Node twin.

use std::ffi::OsString;
use std::process::ExitCode;

use telo_sessions::front::serve::Ending;
use telo_sessions::{front, log};

/// Runs the supervisor; the status it ends with: 2 for a configuration it refuses, 1 when it cannot start, 3 for
/// a front whose lifetime is over.
pub fn main(arguments: &[String]) -> ExitCode {
    let mut arguments = arguments.iter().map(OsString::from).peekable();
    if arguments.peek().and_then(|argument| argument.to_str()) == Some("front") {
        arguments.next();
        return ExitCode::from(run_front(arguments));
    }
    run_slot(arguments.collect())
}

fn runtime() -> Result<tokio::runtime::Runtime, u8> {
    tokio::runtime::Builder::new_current_thread().enable_all().build().map_err(|error| {
        log::error(&format!("cannot start the runtime: {error}"));
        1
    })
}

fn run_front(arguments: impl Iterator<Item = OsString>) -> u8 {
    let config = match front::config::from_process(arguments) {
        Ok(config) => config,
        Err(message) => {
            log::error(&message);
            return 2;
        }
    };
    let runtime = match runtime() {
        Ok(runtime) => runtime,
        Err(code) => return code,
    };
    match runtime.block_on(front::serve::serve(config)) {
        Ok(Ending::Stopped) => 0,
        Ok(Ending::LifetimeOver) => 3,
        Err(error) => {
            log::error(&error.to_string());
            1
        }
    }
}

/// A slot is an app container's supervisor: Unix's.
#[cfg(not(unix))]
fn run_slot(_: Vec<OsString>) -> ExitCode {
    log::error("an app-container slot runs on Unix only; this platform runs a session's front alone");
    ExitCode::from(2)
}

#[cfg(unix)]
fn run_slot(arguments: Vec<OsString>) -> ExitCode {
    use telo_sessions::slot::{serve, supervisor_config};

    let config = match supervisor_config::from_process(arguments.into_iter()) {
        Ok(config) => config,
        Err(message) => {
            log::error(&message);
            return ExitCode::from(2);
        }
    };
    let runtime = match runtime() {
        Ok(runtime) => runtime,
        Err(code) => return ExitCode::from(code),
    };
    match runtime.block_on(serve::serve(config)) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            log::error(&error.to_string());
            ExitCode::from(1)
        }
    }
}
