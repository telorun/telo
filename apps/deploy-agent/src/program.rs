//! The command. No Node twin.

use std::future::Future;
use std::io::{BufRead, IsTerminal, Write};
use std::path::{Path, PathBuf};
use std::rc::Rc;

use tokio::signal::unix::{signal, SignalKind};
use tokio::task::LocalSet;

use crate::agent::{Agent, Opening, Options, Ran, STATE};
use crate::bounds::{BLOCKING_KEEP_ALIVE, BLOCKING_THREADS, STOP_GRACE, THREAD_STACK_BYTES};
use crate::config::{Config, CONFIG_VARIABLE};
use crate::driver::Replaced;
use crate::enrollment::{TokenSource, TOKEN_FILE_VARIABLE, TOKEN_VARIABLE};
use crate::error::Refusal;
use crate::state_lock::StateLock;
use crate::successor::{self, Predecessor};
use crate::teardown::Ended;
use crate::{log, relay, status, teardown, version};

const USAGE: &str = "\
Usage: telo-deploy-agent <command>

  run                         runs what the control plane says this machine runs
  status [--json]             prints what runs here
  teardown [--purge] [--yes]  stops and removes everything the agent put on this machine;
                              with --purge its volumes and its identity, too. An agent that
                              runs here does it, and ends with its container
  version                     prints the version

Nothing is required of the environment; the README lists what is read.
";

/// What the program does with its arguments; the status it ends with.
pub fn main(arguments: &[String], replaced: Replaced) -> u8 {
    let command: Vec<&str> = arguments.iter().map(String::as_str).collect();
    let done = match command[..] {
        ["run"] => run_agent(None, replaced),
        // What an agent starts its next release with.
        ["run", "--successor-of", id, "--name", name] => {
            let predecessor = Predecessor { id: (*id).to_owned(), name: (*name).to_owned() };
            run_agent(Some(predecessor), replaced)
        }
        ["status"] => on_thread(print_status(false)),
        ["status", "--json"] => on_thread(print_status(true)),
        // What a purge started from the agent's container finishes with, outside it.
        ["teardown", "--after", after, "--directory", directory] => {
            on_thread(crate::drivers::finish_teardown(after, Path::new(directory), &replaced))
        }
        ["teardown", ref flags @ ..] => match teardown_flags(flags) {
            Some((purge, yes)) => on_thread(tear_down(purge, yes, replaced)),
            None => return usage(),
        },
        ["relay", "--listen", listen, "--socket", socket] => on_thread(relay::run(listen, PathBuf::from(socket))),
        ["version"] => {
            println!("{}", version());
            return 0;
        }
        ["help" | "--help" | "-h"] => {
            print!("{USAGE}");
            return 0;
        }
        _ => return usage(),
    };
    match done {
        Ok(()) => 0,
        Err(refusal) => {
            eprintln!("{refusal}");
            1
        }
    }
}

fn usage() -> u8 {
    eprint!("{USAGE}");
    2
}

/// Whether to purge, and whether it was said already; `None` for any other flag.
fn teardown_flags(flags: &[&str]) -> Option<(bool, bool)> {
    let mut given = (false, false);
    for flag in flags {
        match *flag {
            "--purge" => given.0 = true,
            "--yes" => given.1 = true,
            _ => return None,
        }
    }
    Some(given)
}

fn on_thread<T>(work: impl Future<Output = Result<T, Refusal>>) -> Result<T, Refusal> {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .max_blocking_threads(BLOCKING_THREADS)
        .thread_stack_size(THREAD_STACK_BYTES)
        .thread_keep_alive(BLOCKING_KEEP_ALIVE)
        .build()
        .map_err(|error| Refusal::other(format!("the runtime cannot be started: {error}")))?;
    let done = runtime.block_on(LocalSet::new().run_until(work));
    // Work on files that is under way is the next start's to finish.
    runtime.shutdown_timeout(STOP_GRACE);
    done
}

/// Text that is not UTF-8 is none of what is read.
fn variable(name: &str) -> Option<String> {
    std::env::var(name).ok()
}

fn config() -> Result<Rc<Config>, Refusal> {
    Ok(Rc::new(Config::load(variable(CONFIG_VARIABLE).as_deref())?))
}

/// The agent, then a teardown it began, each on a thread of its own, so nothing of the agent's work goes on
/// beside the teardown.
fn run_agent(predecessor: Option<Predecessor>, replaced: Replaced) -> Result<(), Refusal> {
    log::start();
    let options = Options {
        state: replaced.state.clone().unwrap_or_else(|| PathBuf::from(STATE)),
        tokens: TokenSource::of(variable(TOKEN_VARIABLE), variable(TOKEN_FILE_VARIABLE)),
        config: config()?,
        certificates: variable("SSL_CERT_FILE").filter(|file| !file.is_empty()).map(PathBuf::from),
        replaced,
    };
    let Ran::TearingDown { lock, client } = on_thread(run(predecessor, options.clone()))? else { return Ok(()) };
    let Options { state, config, certificates, replaced, .. } = options;
    let finished = on_thread(until_stopped(teardown::finish(&state, config, certificates, replaced, lock, client)))?;
    // Stopped first, it is finished at the next start.
    if finished == Some(Ended::Stays) {
        on_thread(until_stopped(std::future::pending::<Result<(), Refusal>>()))?;
    }
    Ok(())
}

/// What a stop signal ends: `None` once one came.
async fn until_stopped<T>(work: impl Future<Output = Result<T, Refusal>>) -> Result<Option<T>, Refusal> {
    let of = |kind| signal(kind).map_err(|error| Refusal::other(format!("signals cannot be listened to: {error}")));
    let (mut terminate, mut interrupt) = (of(SignalKind::terminate())?, of(SignalKind::interrupt())?);
    tokio::select! {
        done = work => done.map(Some),
        _ = terminate.recv() => Ok(None),
        _ = interrupt.recv() => Ok(None),
    }
}

async fn run(predecessor: Option<Predecessor>, options: Options) -> Result<Ran, Refusal> {
    let of = |kind| signal(kind).map_err(|error| Refusal::other(format!("signals cannot be listened to: {error}")));
    let (mut terminate, mut interrupt) = (of(SignalKind::terminate())?, of(SignalKind::interrupt())?);
    let stopped = async {
        tokio::select! {
            _ = terminate.recv() => {}
            _ = interrupt.recv() => {}
        }
    };
    tokio::pin!(stopped);
    let opening = async {
        match &predecessor {
            Some(predecessor) => successor::take_over(predecessor, options).await,
            None => Agent::open(options, None).await,
        }
    };
    let agent = tokio::select! {
        opened = opening => match opened? {
            Opening::Agent(agent) => agent,
            Opening::TearingDown(lock) => return Ok(Ran::TearingDown { lock: Some(lock), client: None }),
        },
        () = &mut stopped => return Ok(Ran::Stopped),
    };
    let ran = agent.run(stopped).await?;
    if matches!(ran, Ran::Stopped) {
        tracing::info!("stopped; what runs goes on running");
    }
    Ok(ran)
}

async fn print_status(json: bool) -> Result<(), Refusal> {
    let status = status::status(Path::new(STATE)).await?;
    match json {
        true => {
            let text = serde_json::to_string_pretty(&status).map_err(|error| Refusal::other(error.to_string()))?;
            println!("{text}");
        }
        false => print!("{}", status::text(&status)),
    }
    Ok(())
}

async fn tear_down(purge: bool, yes: bool, replaced: Replaced) -> Result<(), Refusal> {
    let state = &replaced.state.clone().unwrap_or_else(|| PathBuf::from(STATE));
    // Done before, or never installed: nothing is asked, locked or made, so running it again is safe.
    if let Some(said) = teardown::nothing_here(state, purge)? {
        println!("{said}");
        return Ok(());
    }
    if !yes {
        if !std::io::stdin().is_terminal() {
            return Err(Refusal::other("teardown asks at a terminal, or takes --yes"));
        }
        print!("{}\n\nGo on? [y/N] ", teardown::announced(state, purge).await?);
        let failed = |error: std::io::Error| Refusal::other(error.to_string());
        std::io::stdout().flush().map_err(failed)?;
        let mut answer = String::new();
        std::io::stdin().lock().read_line(&mut answer).map_err(failed)?;
        if !matches!(answer.trim(), "y" | "Y" | "yes") {
            return Err(Refusal::other("nothing was removed"));
        }
    }
    match StateLock::try_acquire(state) {
        Ok(Some(lock)) => {
            drop(lock);
            teardown::teardown(state, config()?, purge, replaced).await
        }
        // The agent that runs here does it, and ends with it.
        Ok(None) => {
            println!("{}", teardown::hand_over(state, purge).await?);
            Ok(())
        }
        Err(error) => Err(Refusal::other(format!("{} cannot be locked: {error}", state.display()))),
    }
}
