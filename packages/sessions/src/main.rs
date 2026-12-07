//! The `supervisor` executable: `supervisor front …` is a session's front,
//! `supervisor keep-children` the keeper of either role's runs (started by the
//! supervisor itself), and anything else the app-container slot (Linux only). No
//! Node twin — it runs where no runtime is (see the crate README).

use std::process::ExitCode;

use telo_sessions::front::serve::Ending;
use telo_sessions::{front, log};

fn main() -> ExitCode {
    let mut args = std::env::args_os().skip(1).peekable();
    if args.peek().and_then(|arg| arg.to_str()) == Some(telo_process_containment::KEEP_CHILDREN) {
        return telo_process_containment::keep_children();
    }
    if args.peek().and_then(|arg| arg.to_str()) == Some("front") {
        args.next();
        return run_front(args);
    }
    run_slot(args.collect())
}

fn runtime() -> Result<tokio::runtime::Runtime, ExitCode> {
    tokio::runtime::Builder::new_current_thread().enable_all().build().map_err(|error| {
        log::error(&format!("cannot start the runtime: {error}"));
        ExitCode::from(1)
    })
}

fn run_front(args: impl Iterator<Item = std::ffi::OsString>) -> ExitCode {
    let config = match front::config::from_process(args) {
        Ok(config) => config,
        Err(message) => {
            log::error(&message);
            return ExitCode::from(2);
        }
    };
    let runtime = match runtime() {
        Ok(runtime) => runtime,
        Err(code) => return code,
    };
    match runtime.block_on(front::serve::serve(config)) {
        Ok(Ending::Stopped) => ExitCode::SUCCESS,
        Ok(Ending::LifetimeOver) => ExitCode::from(3),
        Err(error) => {
            log::error(&error.to_string());
            ExitCode::from(1)
        }
    }
}

#[cfg(unix)]
fn run_slot(args: Vec<std::ffi::OsString>) -> ExitCode {
    use telo_sessions::slot::{serve, supervisor_config};

    let config = match supervisor_config::from_process(args.into_iter()) {
        Ok(config) => config,
        Err(message) => {
            log::error(&message);
            return ExitCode::from(2);
        }
    };
    let runtime = match runtime() {
        Ok(runtime) => runtime,
        Err(code) => return code,
    };
    match runtime.block_on(serve::serve(config)) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            log::error(&error.to_string());
            ExitCode::from(1)
        }
    }
}

#[cfg(not(unix))]
fn run_slot(args: Vec<std::ffi::OsString>) -> ExitCode {
    drop(args);
    log::error("the app-container slot runs on Linux only; this executable serves `supervisor front` here");
    ExitCode::from(2)
}
