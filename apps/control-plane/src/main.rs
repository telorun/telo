//! The command. No Node twin.

#![forbid(unsafe_code)]

use std::path::Path;
use std::process::ExitCode;

use telo_control_plane::bounds::{BLOCKING_KEEP_ALIVE, BLOCKING_THREADS, THREAD_STACK_BYTES};
use telo_control_plane::commands::{self, TokenArguments};
use telo_control_plane::config::Config;
use telo_control_plane::error::StartRefusal;
use telo_control_plane::release_files::{self, FetchArguments};
use telo_control_plane::start::{open, tcp_listener, unix_listener, Replaced};
use telo_control_plane::{log, VERSION};
use tokio::signal::unix::{signal, SignalKind};

const USAGE: &str = "\
Usage: telo-control-plane [command]

  serve [--port <port>]       serves the control plane (the default)
  sign-in                     prints a single-use `telo auth login` line, good for 15 minutes
  backup --output <file>      writes a backup of the store while it is served
  restore --input <file>      brings a backup back, while nothing is served
  tokens create --name <name> --role <viewer|deployer|admin>
         [--project <id>]… [--stage <id>]… [--expires <instant|30d>]
  tokens list
  tokens revoke <id>
  ca set --input <file|->     the authority the address is verified by, as PEM certificates
  ca show
  ca unset
  version                     prints the version

Nothing is required of the environment; the README lists what is read.
";

fn main() -> ExitCode {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    let command: Vec<&str> = arguments.iter().map(String::as_str).collect();
    let done = match command[..] {
        [] | ["serve"] => run(serve(None)),
        ["serve", "--port", port] => match port.parse() {
            Ok(port) => run(serve(Some(port))),
            Err(_) => Err(StartRefusal::other("--port must be a port")),
        },
        ["sign-in"] => with_config(|config| run(commands::print_sign_in(&config))),
        ["backup", "--output", file] => with_config(|config| run(commands::back_up(&config, Path::new(file)))),
        ["restore", "--input", file] => with_config(|config| run(commands::bring_back(&config, Path::new(file)))),
        ["tokens", "create", ref given @ ..] => match token_arguments(given) {
            Some(token) => with_config(|config| run(commands::make_token(&config, token))),
            None => return usage(),
        },
        ["tokens", "list"] => with_config(|config| run(commands::list_tokens(&config))),
        ["tokens", "revoke", id] => with_config(|config| run(commands::end_token(&config, id))),
        ["ca", "set", "--input", file] => with_config(|config| run(commands::set_ca(&config, file))),
        ["ca", "show"] => with_config(|config| run(commands::show_ca(&config))),
        ["ca", "unset"] => with_config(|config| run(commands::unset_ca(&config))),
        // Hidden: what the install and the host command run on the machine.
        ["targets", "create-local", ref given @ ..] => match local_arguments(given) {
            Some((name, base_domain)) => with_config(|config| run(commands::create_local(&config, name, base_domain))),
            None => return usage(),
        },
        ["targets", "teardown"] => with_config(|config| run(commands::tear_down_others(&config, false))),
        ["targets", "teardown", "--purge"] => with_config(|config| run(commands::tear_down_others(&config, true))),
        ["targets", "teardown", "--list"] => with_config(|config| run(commands::list_others(&config))),
        ["release", "fetch", ref given @ ..] => match fetch_arguments(given) {
            Some(asked) => with_config(|config| run(release_files::fetch(&config, asked))),
            None => return usage(),
        },
        ["release", "import", "--bundle", bundle] => with_config(|config| run(commands::import_bundle(&config, bundle))),
        ["release", "activate", version, "--into", into] => {
            release_files::activate(Path::new(into), version).map(|before| {
                if let Some(before) = before {
                    eprintln!("Release {before} was current before.");
                }
            })
        }
        ["uninstall", "--into", into, ref rest @ ..] => match rest {
            [] => release_files::remove(Path::new(into), None),
            ["--purge"] => with_config(|config| release_files::remove(Path::new(into), Some(&config.state_dir))),
            _ => return usage(),
        },
        ["version"] => {
            println!("{VERSION}");
            return ExitCode::SUCCESS;
        }
        ["help" | "--help" | "-h"] => {
            print!("{USAGE}");
            return ExitCode::SUCCESS;
        }
        _ => return usage(),
    };
    match done {
        Ok(()) => ExitCode::SUCCESS,
        Err(refusal) => {
            eprintln!("{refusal}");
            ExitCode::FAILURE
        }
    }
}

fn usage() -> ExitCode {
    eprint!("{USAGE}");
    ExitCode::from(2)
}

/// The flags of `tokens create`; `None` for any other.
fn token_arguments(given: &[&str]) -> Option<TokenArguments> {
    let mut token = TokenArguments::default();
    let mut given = given.iter();
    while let Some(flag) = given.next() {
        let value = (*given.next()?).to_owned();
        match *flag {
            "--name" => token.name = Some(value),
            "--role" => token.role = Some(value),
            "--project" => token.projects.push(value),
            "--stage" => token.stages.push(value),
            "--expires" => token.expires = Some(value),
            _ => return None,
        }
    }
    Some(token)
}

/// `--name <name> [--base-domain <domain>]`.
fn local_arguments<'a>(given: &[&'a str]) -> Option<(&'a str, Option<&'a str>)> {
    match given {
        ["--name", name] => Some((name, None)),
        ["--name", name, "--base-domain", domain] | ["--base-domain", domain, "--name", name] => {
            Some((name, Some(domain)))
        }
        _ => None,
    }
}

/// `[--bundle <file>] [--version <version>] --into <directory>`, in any order.
fn fetch_arguments(given: &[&str]) -> Option<FetchArguments> {
    let (mut asked, mut into) = (FetchArguments::default(), None);
    let mut given = given.iter();
    while let Some(flag) = given.next() {
        let value = *given.next()?;
        match *flag {
            "--bundle" if asked.bundle.is_none() => asked.bundle = Some(value.into()),
            "--version" if asked.version.is_none() => asked.version = Some(value.to_owned()),
            "--into" if into.is_none() => into = Some(value.into()),
            _ => return None,
        }
    }
    asked.into = into?;
    Some(asked)
}

fn with_config(work: impl FnOnce(Config) -> Result<(), StartRefusal>) -> Result<(), StartRefusal> {
    work(config()?)
}

fn run(work: impl std::future::Future<Output = Result<(), StartRefusal>>) -> Result<(), StartRefusal> {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .max_blocking_threads(BLOCKING_THREADS)
        .thread_stack_size(THREAD_STACK_BYTES)
        .thread_keep_alive(BLOCKING_KEEP_ALIVE)
        .build()
        .map_err(|error| StartRefusal::other(format!("the runtime cannot be started: {error}")))?;
    runtime.block_on(work)
}

fn config() -> Result<Config, StartRefusal> {
    // Text that is not UTF-8 is none of what is read.
    Ok(Config::from_env(|name| std::env::var(name).ok())?)
}

async fn serve(port: Option<u16>) -> Result<(), StartRefusal> {
    log::start();
    let config = config()?;
    let (port, socket, address) = (port.unwrap_or(config.port()), config.socket(), config.address.clone());
    let control_plane = open(config, Replaced::default()).await?;
    let mut listeners = vec![tcp_listener(port).await?];
    listeners.extend(unix_listener(&socket).await?);
    let of =
        |kind| signal(kind).map_err(|error| StartRefusal::other(format!("signals cannot be listened to: {error}")));
    let (mut terminate, mut interrupt) = (of(SignalKind::terminate())?, of(SignalKind::interrupt())?);
    tracing::info!(address, port, socket = %socket.display(), version = VERSION, "serving");
    control_plane
        .serve(listeners, async move {
            tokio::select! {
                _ = terminate.recv() => {}
                _ = interrupt.recv() => {}
            }
            tracing::info!("stopping");
        })
        .await
}
