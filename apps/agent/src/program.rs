//! The command. No Node twin.

use std::future::Future;
use std::io::{BufRead, IsTerminal, Write};
use std::path::{Path, PathBuf};
use std::rc::Rc;

use tokio::signal::unix::{signal, SignalKind};
use tokio::task::LocalSet;

use crate::agent::{Agent, Opening, Options, Ran};
use crate::bounds::{BLOCKING_KEEP_ALIVE, BLOCKING_THREADS, STOP_GRACE, THREAD_STACK_BYTES};
use crate::config::{Config, CONFIG_VARIABLE};
use crate::driver::Replaced;
use crate::enrollment::{TokenSource, DRIVER_VARIABLE, TOKEN_FILE_VARIABLE, TOKEN_VARIABLE};
use crate::error::Refusal;
use crate::agent_state::AgentState;
use crate::successor::{self, Predecessor};
use crate::teardown::Ended;
use crate::{legacy, log, relay, status, teardown, version};

const USAGE: &str = "\
Usage: telo-agent <command>

  enroll [--driver <name>] [--token-file <path or ->] [--replace]
                              makes this machine a target's agent: lists the drivers it found, asks for
                              the enrollment token last. With --driver and --token-file it asks nothing;
                              --replace leaves the target it is enrolled to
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
        ["enroll", ref flags @ ..] => match crate::enroll::Args::parse(flags) {
            Some(args) => on_thread(enroll(args, replaced)),
            None => return usage(),
        },
        ["status"] => on_thread(print_status(false, &replaced)),
        ["status", "--json"] => on_thread(print_status(true, &replaced)),
        // What a purge started from the agent's container finishes with, outside it.
        ["teardown", "--after", after, "--directory", directory] => {
            on_thread(crate::drivers::finish_teardown(after, Path::new(directory), &replaced))
        }
        ["teardown", ref flags @ ..] => match teardown_flags(flags) {
            Some((purge, yes)) => on_thread(tear_down(purge, yes, replaced)),
            None => return usage(),
        },
        ["relay", "--listen", listen, "--socket", socket] => on_thread(relay::run(listen, PathBuf::from(socket))),
        // What a cluster's closure store, an instance's init containers, a preparation's Job, a copy, a session's
        // slot pod and a control-plane pod's container `enrollment` run.
        ["closure-store" | "closure" | "stage" | "run-prepare" | "pack" | "directories" | "copy" | "place-supervisor"
        | "enrollment-secret", ..] => {
            return match on_thread(crate::drivers::cluster_step(&command)) {
                Ok(status) => status,
                Err(refusal) => {
                    eprintln!("{refusal}");
                    1
                }
            };
        }
        // What a cluster's network check runs in its pods.
        ["probe", ref arguments @ ..] => on_thread(crate::drivers::network_probe(arguments)),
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
            match refusal.code {
                Some(_) => eprintln!("error {refusal}"),
                None => eprintln!("{refusal}"),
            }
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

/// Text that is not UTF-8 is none of what is read. An agent's own variable is also read under the name an
/// agent installed before has it by.
fn variable(name: &str) -> Option<String> {
    legacy::variable(name, |name| std::env::var(name).ok())
}

/// `TELO_AGENT_DRIVER`, when it says anything.
fn driver_named() -> Option<String> {
    variable(DRIVER_VARIABLE).map(|name| name.trim().to_owned()).filter(|name| !name.is_empty())
}

/// Where the state is kept.
fn state_of(replaced: &Replaced) -> PathBuf {
    replaced.state.clone().unwrap_or_else(|| legacy::state_directory(|path| path.exists()))
}

fn config() -> Result<Rc<Config>, Refusal> {
    Ok(Rc::new(Config::load(variable(CONFIG_VARIABLE).as_deref())?))
}

/// The agent, then a teardown it began, each on a thread of its own, so nothing of the agent's work goes on
/// beside the teardown.
fn run_agent(predecessor: Option<Predecessor>, replaced: Replaced) -> Result<(), Refusal> {
    log::start();
    let options = Options {
        state: state_of(&replaced),
        tokens: TokenSource::of(variable(TOKEN_VARIABLE), variable(TOKEN_FILE_VARIABLE)),
        driver: driver_named(),
        config: config()?,
        certificates: variable("SSL_CERT_FILE").filter(|file| !file.is_empty()).map(PathBuf::from),
        replaced,
        host: None,
    };
    let Ran::TearingDown { lock, client } = on_thread(run(predecessor, options.clone()))? else { return Ok(()) };
    let Options { state, config, certificates, replaced, .. } = options;
    let finished = on_thread(until_stopped(teardown::finish(&state, config, certificates, replaced, lock, client, None)))?;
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
            Opening::HandedOver => return Ok(Ran::Stopped),
        },
        () = &mut stopped => return Ok(Ran::Stopped),
    };
    let ran = agent.run(stopped).await?;
    if matches!(ran, Ran::Stopped) {
        tracing::info!("stopped; what runs goes on running");
    }
    Ok(ran)
}

async fn enroll(args: crate::enroll::Args, replaced: Replaced) -> Result<(), Refusal> {
    log::start();
    let options = Options {
        state: state_of(&replaced),
        tokens: TokenSource::None,
        driver: driver_named(),
        config: config()?,
        certificates: variable("SSL_CERT_FILE").filter(|file| !file.is_empty()).map(PathBuf::from),
        replaced,
        // `enroll` never offers the host driver.
        host: None,
    };
    let terminal = std::io::stdin().is_terminal();
    let mut input = std::io::stdin().lock();
    let mut output = std::io::stdout();
    let console = crate::enroll::Console { input: &mut input, output: &mut output, terminal };
    println!("{}", crate::enroll::run(args, console, options).await?);
    Ok(())
}

async fn print_status(json: bool, replaced: &Replaced) -> Result<(), Refusal> {
    let state = AgentState::open(&state_of(replaced), &config()?, replaced).await?;
    let status = status::status(&state).await?;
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
    let config = config()?;
    let directory = &state_of(&replaced);
    let state = &AgentState::open(directory, &config, &replaced).await?;
    // Done before, or never installed: nothing is asked, locked or made, so running it again is safe.
    if let Some(said) = teardown::nothing_here(state, purge).await? {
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
    match state.try_lock().await? {
        Some(lock) => {
            drop(lock);
            teardown::teardown(directory, config, purge, replaced).await
        }
        // The agent that runs here does it, and ends with it.
        None => {
            println!("{}", teardown::hand_over(state.path(), purge).await?);
            Ok(())
        }
    }
}
