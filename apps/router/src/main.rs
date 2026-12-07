//! The `telo-router` executable: flags in, a router until it is told to stop or taken over.

#![forbid(unsafe_code)]

use std::io::Write;
use std::process::ExitCode;
use std::time::Duration;

use telo_router::bounds::DEFAULT_GRACE;
use telo_router::{port_only, run, Control, Faults, Listen, Options, Token};

/// The secret a TCP control client sends as its first line; never a flag, which a process list shows.
const TOKEN_VARIABLE: &str = "TELO_ROUTER_CONTROL_TOKEN";

const USAGE: &str = "usage: telo-router --listen <socket path | ip:port | :port> --control <socket path | ip:port | :port | stdio>
                   [--handover <socket path>] [--take-over <socket path>] [--grace <seconds>]";

fn main() -> ExitCode {
    let options = match options(std::env::args().skip(1)) {
        Ok(options) => options,
        Err(why) => {
            say(&format!("{why}\n{USAGE}"));
            return ExitCode::from(2);
        }
    };
    let runtime = match tokio::runtime::Builder::new_current_thread().enable_all().build() {
        Ok(runtime) => runtime,
        Err(error) => {
            say(&format!("starting the runtime failed: {error}"));
            return ExitCode::FAILURE;
        }
    };
    let outcome = runtime.block_on(run(options, stopped()));
    // A read of stdin cannot be cancelled; the process ends without waiting for it.
    runtime.shutdown_background();
    match outcome {
        Ok(_) => ExitCode::SUCCESS,
        Err(error) => {
            say(&error.to_string());
            ExitCode::FAILURE
        }
    }
}

fn say(message: &str) {
    // Stderr is the one place a failure could be told.
    let _ = writeln!(std::io::stderr(), "telo-router: {message}");
}

fn options(mut args: impl Iterator<Item = String>) -> Result<Options, String> {
    let (mut listen, mut control, mut grace) = (None, None, DEFAULT_GRACE);
    #[cfg(unix)]
    let (mut handover, mut take_over) = (None, None);
    while let Some(flag) = args.next() {
        let mut value = || args.next().ok_or_else(|| format!("{flag} needs a value"));
        match flag.as_str() {
            "--listen" => listen = Some(Listen::parse(&value()?)?),
            "--control" => {
                control = Some(match value()?.as_str() {
                    "stdio" => Control::Stdio,
                    text if port_only(text).is_some() => Control::Port { port: port_only(text).unwrap_or(0), token: control_token()? },
                    text if text.parse::<std::net::SocketAddr>().is_ok() => {
                        let address = text.parse().map_err(|error| format!("--control {text:?}: {error}"))?;
                        Control::Tcp { address, token: control_token()? }
                    }
                    #[cfg(unix)]
                    path if !path.is_empty() => Control::Socket(path.into()),
                    other => return Err(format!("--control {other:?} is neither a socket's path nor stdio")),
                });
            }
            #[cfg(unix)]
            "--handover" => handover = Some(value()?.into()),
            #[cfg(unix)]
            "--take-over" => take_over = Some(value()?.into()),
            "--grace" => {
                let text = value()?;
                let seconds = text.parse::<f64>().ok().filter(|seconds| seconds.is_finite() && *seconds >= 0.0);
                grace = Duration::from_secs_f64(seconds.ok_or_else(|| format!("--grace {text:?} is not a number of seconds"))?);
            }
            "--help" | "-h" => return Err("telo-router routes each request by its Host to the upstream its table names".to_owned()),
            other => return Err(format!("{other:?} is not a flag of telo-router")),
        }
    }
    Ok(Options {
        listen: listen.ok_or("--listen is required")?,
        control: control.ok_or("--control is required")?,
        #[cfg(unix)]
        handover,
        #[cfg(unix)]
        take_over,
        grace,
        threads: std::thread::available_parallelism().map_or(1, usize::from),
        faults: Faults::default(),
    })
}

fn control_token() -> Result<Token, String> {
    let text = std::env::var(TOKEN_VARIABLE)
        .map_err(|_| format!("--control with an address needs {TOKEN_VARIABLE}, the token its client sends first"))?;
    Token::new(&text).map_err(|why| format!("{TOKEN_VARIABLE}: {why}"))
}

/// SIGTERM or Ctrl-C (SIGINT).
async fn stopped() {
    let interrupted = async {
        if let Err(error) = tokio::signal::ctrl_c().await {
            say(&format!("listening for Ctrl-C failed: {error}"));
            std::future::pending::<()>().await;
        }
    };
    #[cfg(unix)]
    {
        use tokio::signal::unix::{signal, SignalKind};
        match signal(SignalKind::terminate()) {
            Ok(mut terminate) => tokio::select! {
                _ = terminate.recv() => {}
                () = interrupted => {}
            },
            Err(error) => {
                say(&format!("listening for SIGTERM failed: {error}"));
                interrupted.await;
            }
        }
    }
    #[cfg(not(unix))]
    interrupted.await;
}
