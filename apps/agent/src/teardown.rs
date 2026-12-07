//! Taking everything off this machine that this agent ever put on it: asked by the control plane, handed over
//! by the command to the agent that runs, or done by the command where none runs. A teardown is in the ledger
//! before anything is done of it, so a kill anywhere is finished at the next start, and none begun is undone.
//! No Node twin.

use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use telo_agent_protocol::{Facts, Observed, Teardown};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::time::{sleep, timeout};

use crate::agent_state::AgentState;
use crate::bounds::{HANDED_OVER_WITHIN, HANDOVER_BYTES};
use crate::config::Config;
use crate::control_plane::{connector, Backoff, CallError, ControlPlane};
use crate::driver::{Opened, Replaced, Surroundings};
use crate::drivers;
use crate::error::Refusal;
use crate::files::{blocking, remove_file, remove_tree};
use crate::identity::Identity;
use crate::instants::this_instant;
use crate::ledger::{read_document, write_document, Kind, Ledger, LedgerError};
use crate::outbound::Trust;
use crate::platform::local::{self, Detached, Listener, Stream};
use crate::platform::try_lock_exclusive;
use crate::random::random_hex;
use crate::reporting::software;
use crate::state_lock::StateLock;
use crate::status::status;

/// Where the agent that runs takes a teardown from the command, in its state directory.
pub const HANDOVER_SOCKET: &str = "teardown.sock";
const BEGUN: &str = "begun";
const LEDGER: &str = "ledger";
const LOCK: &str = "lock";
/// What this agent and its installer keep in the state directory beside the ledger and the lock, each a file or a
/// directory: what a purge forgets. Anything else there is somebody else's and stays, so the directory does too.
pub const OWN_ENTRIES: [&str; 16] = [
    "identity.json",
    "enrollment-token",
    HANDOVER_SOCKET,
    "settings.json",
    "desired-cursor",
    "release-keys.dsse.json",
    "update.json",
    "release",
    "ca",
    "closures",
    "images",
    "instances",
    "preparations",
    "proxy",
    "relay",
    "volumes",
];

/// What a teardown without purge keeps of them: who the machine is, its own authority, the release keys it trusts,
/// and the applications' data, so the install line run again brings it back as itself.
pub const KEPT: [&str; 4] = ["identity.json", "ca", "release-keys.dsse.json", "volumes"];

/// A teardown begun, as the ledger keeps it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Begun {
    pub purge: bool,
    /// The control plane asked for it, and is still to be told it is done.
    pub tell: bool,
    /// The agent that runs began it: it ends with it, and so does its own container, but on the control plane's
    /// machine.
    pub ends_agent: bool,
}

fn unread(error: LedgerError) -> Refusal {
    Refusal::other(error.to_string())
}

/// The teardown the ledger holds.
pub async fn begun(ledger: &dyn Ledger) -> Result<Option<Begun>, LedgerError> {
    read_document(ledger, Kind::Teardown, BEGUN).await
}

/// Puts a teardown in the ledger, before anything is done of it; one begun earlier is kept as it is.
pub async fn begin(ledger: &dyn Ledger, asked: Begun) -> Result<Begun, LedgerError> {
    if let Some(earlier) = begun(ledger).await? {
        return Ok(earlier);
    }
    write_document(ledger, Kind::Teardown, BEGUN, &asked).await?;
    Ok(asked)
}

/// What would go, as sentences.
pub async fn announced(state: &AgentState, purge: bool) -> Result<String, Refusal> {
    let status = status(state).await?;
    let mut going = vec![format!(
        "Everything this agent runs on the machine is stopped and removed: {} environments, with their networks, \
         images and closures.{}",
        status.environments.len(),
        if status.running { " The agent that runs here does it, and then does nothing more." } else { "" },
    )];
    for environment in &status.environments {
        going.push(format!("  {} · {} · {}", environment.app, environment.stage, environment.project));
    }
    going.push(match (purge, status.volumes.is_empty()) {
        (_, true) => "There are no volumes.".to_owned(),
        (true, _) => "The data of these volumes is DESTROYED, and who this machine is with it:".to_owned(),
        (false, _) => "The data of these volumes stays where it is, as does who this machine is:".to_owned(),
    });
    for volume in &status.volumes {
        going.push(format!("  {} {}", volume.id, volume.directory));
    }
    Ok(going.join("\n"))
}

/// Does a teardown the ledger holds: removes what the driver made, tells the control plane where it asked, and
/// only then forgets — with `purge` everything of its own in the state directory, identity included; without it
/// everything but what [`KEPT`] names; the lock, then the ledger, last. In a cluster the same of its records, the
/// Lease let go of first, and with `purge` their namespace goes last. Begun again after a kill, it goes on from
/// where the ledger says.
pub async fn carry_out(
    state: &AgentState,
    ledger: &dyn Ledger,
    begun: Begun,
    lock: StateLock,
    remove: impl AsyncFnOnce(bool) -> Result<(), Refusal>,
    tell: impl AsyncFnOnce(Teardown),
) -> Result<(), Refusal> {
    remove(begun.purge).await?;
    if begun.tell {
        tell(Teardown { purge: begun.purge }).await;
        write_document(ledger, Kind::Teardown, BEGUN, &Begun { tell: false, ..begun }).await.map_err(unread)?;
    }
    let purge = begun.purge;
    if state.is_cluster() {
        return state.forget_records(purge, &KEPT, lock).await;
    }
    let directory = state.path().to_owned();
    let forgotten = blocking(move || {
        forget_entries(&directory, purge)?;
        remove_file(&directory.join(LOCK))?;
        remove_tree(&directory.join(LEDGER))
    });
    let forgotten = forgotten.await;
    drop(lock);
    forgotten.map_err(|error| Refusal::other(format!("the agent's state cannot be removed: {error}")))
}

/// Removes the agent's own entries of the state directory but the ledger and the lock: every one with `purge`,
/// else those [`KEPT`] does not name.
fn forget_entries(state: &Path, purge: bool) -> std::io::Result<()> {
    for name in OWN_ENTRIES.into_iter().filter(|name| purge || !KEPT.contains(name)) {
        // A file written in place leaves its next version beside it while it is written.
        for path in [state.join(name), state.join(format!("{name}.new"))] {
            match std::fs::symlink_metadata(&path) {
                Ok(found) if found.is_dir() => remove_tree(&path)?,
                Ok(_) => remove_file(&path)?,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(error) => return Err(error),
            }
        }
    }
    Ok(())
}

/// Where the state holds no identity, nothing of the agent's is on the machine: what the command says, having
/// taken no lock and made nothing — with `purge`, having removed what of its own was left beside nothing (a lock
/// nobody holds, a socket nobody listens on; in a cluster, the records' namespace where nobody holds its Lease).
/// `None` where there is an identity, which is a teardown's work.
pub async fn nothing_here(state: &AgentState, purge: bool) -> Result<Option<String>, Refusal> {
    if Identity::load(state).await?.is_some() {
        return Ok(None);
    }
    let said = format!("Nothing of the agent's is in `{}`: there is nothing to remove.", state.place());
    if purge && state.is_cluster() {
        if let Some(lock) = state.try_lock().await? {
            state.forget_records(true, &[], lock).await?;
        }
        return Ok(Some(said));
    }
    let directory = state.path();
    let failed = |error: std::io::Error| Refusal::other(format!("{} cannot be cleared: {error}", directory.display()));
    if purge && directory.is_dir() {
        forget_entries(directory, true).map_err(failed)?;
        remove_tree(&directory.join(LEDGER)).map_err(failed)?;
        remove_unheld_lock(&directory.join(LOCK)).map_err(failed)?;
    }
    Ok(Some(said))
}

/// Removes a lock file nobody holds, opening it only where it is there; one somebody holds stays.
fn remove_unheld_lock(path: &Path) -> std::io::Result<()> {
    let file = match std::fs::OpenOptions::new().write(true).open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error),
    };
    match try_lock_exclusive(&file)? {
        true => {
            drop(file);
            remove_file(path)
        }
        false => Ok(()),
    }
}

/// Tells the control plane the teardown it asked for is done, until it answers or knows this agent no more;
/// a control plane that refuses the report for good is not told. A machine that never enrolled has nobody to
/// tell.
async fn tell(identity: &Identity, config: &Config, certificates: Option<PathBuf>, facts: Facts, teardown: Teardown) {
    let Some(enrolled) = &identity.enrolled else { return };
    let trust = match &enrolled.certificates {
        Some(pem) => Trust::Pinned(pem.clone()),
        None => Trust::Public(certificates),
    };
    let http = match connector(config.control_plane.as_ref(), &trust) {
        Ok(http) => http,
        Err(error) => return tracing::error!(why = %error, "the control plane cannot be told the teardown is done"),
    };
    let control_plane = ControlPlane::new(&enrolled.control_plane, &enrolled.agent_id, &enrolled.secret, http);
    let Ok(run) = random_hex::<16>() else { return };
    let mut backoff = Backoff::default();
    for sequence in 1.. {
        let observed = Observed {
            run: run.clone(),
            sequence,
            at: this_instant(),
            revision: None,
            complete_since: None,
            agent: software(),
            facts: crate::reporting::without_gated_facts(&facts),
            update: None,
            teardown: Some(teardown.clone()),
            environments: Vec::new(),
            volumes: Vec::new(),
            preparations: Vec::new(),
            checks: Vec::new(),
            forwards: Vec::new(),
            sessions: None,
            shares: None,
        };
        match control_plane.observed(&observed).await {
            Ok(_) | Err(CallError::Unauthorized) => return,
            Err(error) => match told_again(&error) {
                Some(pause) => {
                    tracing::warn!(why = %error, "the control plane cannot be told the teardown is done yet");
                    sleep(backoff.next(pause)).await;
                }
                None => {
                    return tracing::error!(why = %error, "the control plane refuses to be told the teardown is done")
                }
            },
        }
    }
}

/// Whether a report of the teardown is sent again after `error`, and after how long at least: as any request, and
/// also after the control plane's own failure (a 5xx), which is no answer to it.
fn told_again(error: &CallError) -> Option<Option<Duration>> {
    error.again().or_else(|| matches!(error, CallError::Refused { status, .. } if *status >= 500).then_some(None))
}

/// The machine's driver and ledger, under the state's lock; the host driver with what `telo-studio-server`
/// bundles (`host`).
async fn opened(
    state: &AgentState,
    config: &Rc<Config>,
    replaced: Replaced,
    lock: Option<StateLock>,
    host: Option<&drivers::HostSeams>,
) -> Result<(StateLock, Identity, Opened), Refusal> {
    let lock = match lock {
        Some(lock) => lock,
        None => state.lock().await?,
    };
    // A purge killed after it removed the identity left the ledger: what opens it is anybody.
    let identity = Identity::load_or_create(state).await?;
    let recorded = identity.enrolled.as_ref().and_then(|enrolled| enrolled.driver.clone());
    let surroundings = Surroundings {
        state: state.path().to_owned(),
        machine: identity.machine.clone(),
        config: Rc::clone(config),
        replaced,
    };
    let named = recorded.as_deref().unwrap_or(drivers::ENROLLED_BEFORE);
    let opened = crate::agent::open_driver(named, surroundings, host).await?;
    Ok((lock, identity, opened))
}

/// How a teardown the agent did ended for it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Ended {
    /// Its container is being removed, it runs in none, or there was nothing to do: the process ends.
    Leaves,
    /// On the control plane's machine: it waits until it is stopped, and `uninstall` removes it.
    Stays,
}

/// The teardown the ledger holds, done by the agent: what it began while it ran, or what a kill left. `client`
/// is the command it was handed over by, told how it ended; its container is removed only once that command
/// has ended. `host` is what `telo-studio-server` bundles, with which alone a recorded host driver opens.
pub async fn finish(
    state: &Path,
    config: Rc<Config>,
    certificates: Option<PathBuf>,
    replaced: Replaced,
    lock: Option<StateLock>,
    client: Option<Detached>,
    host: Option<&drivers::HostSeams>,
) -> Result<Ended, Refusal> {
    let directory = state;
    let state = &AgentState::open(directory, &config, &replaced).await?;
    let (lock, identity, opened) = opened(state, &config, replaced, lock, host).await?;
    let Opened { driver, ledger: kept, replacement } = opened;
    // Nothing begun is nothing to do: the process ends, and whatever starts it again runs the agent.
    let Some(begun) = begun(&*kept).await.map_err(unread)? else { return Ok(Ended::Leaves) };
    tracing::info!(purge = begun.purge, "removing everything this agent put on the machine");
    let facts = driver.facts();
    let done = carry_out(
        state,
        &*kept,
        begun,
        lock,
        async |purge| driver.teardown(purge).await,
        async |teardown| tell(&identity, &config, certificates, facts, teardown).await,
    )
    .await;
    let leaves = begun.ends_agent && config.control_plane.is_none();
    if let Some(client) = client {
        answer(client, &done, begun.purge, leaves).await;
    }
    done?;
    let Some(replacement) = replacement.filter(|_| leaves) else {
        tracing::info!("everything this agent put on the machine is removed");
        return Ok(if begun.ends_agent && !leaves { Ended::Stays } else { Ended::Leaves });
    };
    tracing::info!("everything this agent put on the machine is removed; its container goes with it");
    let removed = replacement.remove_itself(directory, begun.purge).await;
    removed.map_err(|why| Refusal::other(format!("the agent's container stays: {why}")))?;
    Ok(Ended::Leaves)
}

/// The command where no agent runs: it does the teardown itself, and tells nobody. A state directory with no
/// identity is the command's to answer first ([`nothing_here`]).
pub async fn teardown(state: &Path, config: Rc<Config>, purge: bool, replaced: Replaced) -> Result<(), Refusal> {
    let state = &AgentState::open(state, &config, &replaced).await?;
    let lock = state.lock().await?;
    if Identity::load(state).await?.is_none() {
        return Err(Refusal::other(format!("{} holds no agent's state: there is nothing to remove", state.place())));
    }
    // The command is this program's: it holds no host driver, which goes with `telo-studio-server`'s root.
    let (lock, _, opened) = opened(state, &config, replaced, Some(lock), None).await?;
    let asked = Begun { purge, tell: false, ends_agent: false };
    write_document(&*opened.ledger, Kind::Teardown, BEGUN, &asked).await.map_err(unread)?;
    let remove = async |purge| opened.driver.teardown(purge).await;
    carry_out(state, &*opened.ledger, asked, lock, remove, async |_| {}).await
}

/// What the command hands over and is answered.
#[derive(Debug, Serialize, Deserialize)]
struct Asked {
    purge: bool,
}

#[derive(Debug, Serialize, Deserialize)]
struct Answered {
    removed: bool,
    message: String,
}

/// Where the agent that runs takes teardowns from the command: the socket, made anew.
pub fn listen(state: &Path) -> Result<Listener, Refusal> {
    let socket = state.join(HANDOVER_SOCKET);
    let failed = |error: std::io::Error| Refusal::other(format!("{} cannot be listened on: {error}", socket.display()));
    // The state's lock is held: one that is there is a dead agent's.
    remove_file(&socket).map_err(failed)?;
    Listener::bind(&socket).map_err(failed)
}

/// The next teardown a command hands over: whether it purges, and the command to answer once it is done.
pub async fn handed_over(listener: &Listener) -> (bool, Detached) {
    loop {
        let stream = match listener.accept().await {
            Ok(stream) => stream,
            Err(error) => {
                tracing::warn!(why = %error, "a teardown could not be taken");
                continue;
            }
        };
        let mut line = String::new();
        let mut reader = BufReader::new(stream).take(HANDOVER_BYTES);
        let read = timeout(HANDED_OVER_WITHIN, reader.read_line(&mut line)).await;
        let Ok(Ok(_)) = read else { continue };
        let Ok(asked) = serde_json::from_str::<Asked>(&line) else { continue };
        if let Ok(stream) = reader.into_inner().into_inner().into_std() {
            return (asked.purge, stream);
        }
    }
}

/// Tells the command how the teardown it handed over ended, then waits until it has ended itself.
async fn answer(client: Detached, done: &Result<(), Refusal>, purge: bool, leaves: bool) {
    let Ok(mut client) = Stream::from_std(client) else { return };
    let message = match (done, purge, leaves) {
        (Err(refusal), ..) => refusal.to_string(),
        (Ok(()), true, true) => {
            "Everything the agent put on this machine is removed, its volumes and who this machine is with it. \
             Its container goes once this command has ended."
        }
        .to_owned(),
        (Ok(()), false, true) => {
            "Everything the agent put on this machine is removed; its volumes and who this machine is stay. Its \
             container goes once this command has ended."
        }
        .to_owned(),
        (Ok(()), ..) => "Everything the agent put on this machine is removed. On the control plane's machine the \
                         agent stays, doing nothing, until `telo-control-plane uninstall` removes it."
            .to_owned(),
    };
    let answered = Answered { removed: done.is_ok(), message };
    let Ok(mut line) = serde_json::to_vec(&answered) else { return };
    line.push(b'\n');
    if client.write_all(&line).await.is_err() {
        return;
    }
    let mut rest = [0_u8; 64];
    // Whatever it sends after its question is nothing; its end is.
    let _ = timeout(HANDED_OVER_WITHIN, async { while matches!(client.read(&mut rest).await, Ok(1..)) {} }).await;
}

/// Hands a teardown over to the agent that runs here, and answers what it said once it is done.
pub async fn hand_over(state: &Path, purge: bool) -> Result<String, Refusal> {
    let socket = state.join(HANDOVER_SOCKET);
    let mut stream = local::connect(&socket).await.map_err(|error| {
        Refusal::other(format!(
            "an agent runs here and takes no teardown now ({}: {error}); it may be finishing one. Run this again in a \
             minute.",
            socket.display()
        ))
    })?;
    let mut asked = serde_json::to_vec(&Asked { purge }).map_err(|error| Refusal::other(error.to_string()))?;
    asked.push(b'\n');
    let lost = |error: std::io::Error| Refusal::other(format!("the agent did not say how the teardown ended: {error}"));
    stream.write_all(&asked).await.map_err(lost)?;
    let mut line = String::new();
    BufReader::new(&mut stream).take(HANDOVER_BYTES).read_line(&mut line).await.map_err(lost)?;
    let answered: Answered = serde_json::from_str(&line).map_err(|_| {
        Refusal::other("the agent ended before it said how the teardown ended; it finishes it when it starts again")
    })?;
    match answered.removed {
        true => Ok(answered.message),
        false => Err(Refusal::other(answered.message)),
    }
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;

    use super::*;
    use crate::ledger::MemoryLedger;

    /// A state directory as an agent leaves it, with the files a teardown keeps or removes.
    fn state() -> tempfile::TempDir {
        let state = tempfile::tempdir().unwrap();
        for directory in ["ledger/environments", "volumes/vol_1", "proxy"] {
            std::fs::create_dir_all(state.path().join(directory)).unwrap();
        }
        for file in ["identity.json", "lock", "settings.json", "ledger/environments/env_1.json"] {
            std::fs::write(state.path().join(file), "{}").unwrap();
        }
        state
    }

    fn left(state: &Path) -> Vec<String> {
        let mut names: Vec<String> =
            std::fs::read_dir(state).unwrap().map(|entry| entry.unwrap().file_name().into_string().unwrap()).collect();
        names.sort();
        names
    }

    #[test]
    fn a_report_of_the_teardown_the_control_plane_failed_to_take_is_sent_again() {
        let refused =
            |status: u16| CallError::Refused { status, code: "x".into(), detail: String::new(), retry_after: None };
        assert_eq!(told_again(&refused(500)), Some(None));
        assert_eq!(told_again(&refused(507)), Some(None));
        assert_eq!(told_again(&refused(503)), Some(None));
        assert_eq!(told_again(&refused(400)), None);
        assert_eq!(told_again(&CallError::Unauthorized), None);
    }

    #[tokio::test]
    async fn the_control_plane_is_told_once_the_machine_is_bare_and_before_anything_is_forgotten() {
        let state = state();
        let ledger = MemoryLedger::default();
        let asked = Begun { purge: true, tell: true, ends_agent: true };
        assert_eq!(begin(&ledger, asked).await.unwrap(), asked);
        // One begun is never another.
        assert_eq!(begin(&ledger, Begun { purge: false, ..asked }).await.unwrap(), asked);
        let said = RefCell::new(Vec::new());
        let path = state.path();
        carry_out(
            &AgentState::directory(path),
            &ledger,
            asked,
            StateLock::acquire(path).unwrap(),
            async |purge| {
                said.borrow_mut().push(format!("removed purge={purge}"));
                Ok(())
            },
            async |teardown| {
                // What is told is told while the identity is there to tell it with.
                assert!(path.join("identity.json").exists());
                said.borrow_mut().push(format!("told purge={}", teardown.purge));
            },
        )
        .await
        .unwrap();
        assert_eq!(*said.borrow(), ["removed purge=true", "told purge=true"]);
        assert_eq!(begun(&ledger).await.unwrap(), Some(Begun { tell: false, ..asked }));
        assert_eq!(left(path), Vec::<String>::new());
    }

    #[tokio::test]
    async fn a_teardown_told_before_a_kill_is_finished_without_telling_again() {
        let state = state();
        let ledger = MemoryLedger::default();
        let told = Begun { purge: false, tell: false, ends_agent: true };
        write_document(&ledger, Kind::Teardown, BEGUN, &told).await.unwrap();
        let begun = begun(&ledger).await.unwrap().unwrap();
        let removed = RefCell::new(0);
        carry_out(
            &AgentState::directory(state.path()),
            &ledger,
            begun,
            StateLock::acquire(state.path()).unwrap(),
            async |_| {
                *removed.borrow_mut() += 1;
                Ok(())
            },
            async |_| panic!("told twice"),
        )
        .await
        .unwrap();
        assert_eq!(*removed.borrow(), 1);
        // Without purge who the machine is, and its volumes, stay.
        assert_eq!(left(state.path()), ["identity.json", "volumes"]);
    }

    #[tokio::test]
    async fn a_purge_forgets_what_is_its_own_and_leaves_what_is_not() {
        let state = state();
        std::fs::write(state.path().join("notes.txt"), "kept").unwrap();
        std::fs::write(state.path().join("identity.json.new"), "{}").unwrap();
        let ledger = MemoryLedger::default();
        let asked = Begun { purge: true, tell: false, ends_agent: true };
        carry_out(&directory(state.path()), &ledger, asked, locked(state.path()), async |_| Ok(()), async |_| {}).await.unwrap();
        assert_eq!(left(state.path()), ["notes.txt"]);
    }

    /// Every entry the agent has, as a machine that ran for a while holds them.
    fn filled(state: &Path) {
        for name in OWN_ENTRIES.iter().chain(&[LOCK, LEDGER]) {
            let path = state.join(name);
            if !path.exists() {
                match name.contains('.') || matches!(*name, "enrollment-token" | "desired-cursor" | "release" | LOCK) {
                    true => std::fs::write(&path, "x").unwrap(),
                    false => std::fs::create_dir(&path).unwrap(),
                }
            }
        }
        std::fs::write(state.join("settings.json.new"), "{}").unwrap();
    }

    #[tokio::test]
    async fn a_teardown_without_purge_keeps_exactly_who_the_machine_is_its_authority_its_release_keys_and_volumes() {
        let state = state();
        filled(state.path());
        let asked = Begun { purge: false, tell: false, ends_agent: true };
        let ledger = MemoryLedger::default();
        carry_out(&directory(state.path()), &ledger, asked, locked(state.path()), async |_| Ok(()), async |_| {}).await.unwrap();
        let mut kept = KEPT.map(str::to_owned).to_vec();
        kept.sort();
        assert_eq!(left(state.path()), kept);
    }

    #[tokio::test]
    async fn a_teardown_with_purge_leaves_none_of_the_agent_s_own_entries() {
        let state = state();
        filled(state.path());
        std::fs::write(state.path().join("notes.txt"), "somebody else's").unwrap();
        let asked = Begun { purge: true, tell: false, ends_agent: true };
        let ledger = MemoryLedger::default();
        carry_out(&directory(state.path()), &ledger, asked, locked(state.path()), async |_| Ok(()), async |_| {}).await.unwrap();
        // Nothing the agent holds, and only what is not its own.
        assert_eq!(left(state.path()), ["notes.txt"]);
    }

    fn directory(state: &Path) -> AgentState {
        AgentState::directory(state)
    }

    fn locked(state: &Path) -> StateLock {
        StateLock::acquire(state).unwrap()
    }

    /// Runs the command's answer where nothing of the agent's is, and says what is left of the directory.
    async fn answered(state: &Path, purge: bool) -> Option<Vec<String>> {
        let said = nothing_here(&directory(state), purge).await.unwrap();
        assert_eq!(
            said.as_deref(),
            Some(format!("Nothing of the agent's is in `{}`: there is nothing to remove.", state.display()).as_str())
        );
        state.is_dir().then(|| left(state))
    }

    #[tokio::test]
    async fn a_teardown_where_nothing_of_the_agent_s_is_takes_no_lock_makes_nothing_and_says_so() {
        for purge in [false, true] {
            let parent = tempfile::tempdir().unwrap();
            let absent = parent.path().join("telo-agent");
            assert_eq!(answered(&absent, purge).await, None, "an absent directory stays absent");
            let empty = tempfile::tempdir().unwrap();
            assert_eq!(answered(empty.path(), purge).await, Some(Vec::new()));
            let locked = tempfile::tempdir().unwrap();
            std::fs::write(locked.path().join(LOCK), "").unwrap();
            std::fs::write(locked.path().join(HANDOVER_SOCKET), "").unwrap();
            let left = answered(locked.path(), purge).await.unwrap();
            match purge {
                true => assert_eq!(left, Vec::<String>::new()),
                false => assert_eq!(left, [LOCK, HANDOVER_SOCKET]),
            }
        }
        // A lock somebody holds stays, and so does what is not the agent's.
        let state = tempfile::tempdir().unwrap();
        std::fs::write(state.path().join("notes.txt"), "kept").unwrap();
        let _held = StateLock::acquire(state.path()).unwrap();
        assert_eq!(answered(state.path(), true).await.unwrap(), [LOCK, "notes.txt"]);
        // An identity is a teardown's work.
        Identity::load_or_create(&directory(state.path())).await.unwrap();
        assert_eq!(nothing_here(&directory(state.path()), true).await.unwrap(), None);
    }

    #[tokio::test]
    async fn what_the_driver_cannot_remove_is_neither_told_nor_forgotten() {
        let state = state();
        let ledger = MemoryLedger::default();
        let asked = Begun { purge: true, tell: true, ends_agent: true };
        begin(&ledger, asked).await.unwrap();
        let failed = carry_out(
            &AgentState::directory(state.path()),
            &ledger,
            asked,
            StateLock::acquire(state.path()).unwrap(),
            async |_| Err(Refusal::other("the engine cannot be reached")),
            async |_| panic!("told what was not done"),
        )
        .await;
        assert!(failed.is_err());
        assert_eq!(begun(&ledger).await.unwrap(), Some(asked));
        assert!(state.path().join("identity.json").exists());
    }

    #[tokio::test]
    async fn a_command_hands_its_teardown_over_and_is_answered_how_it_ended() {
        let state = tempfile::tempdir().unwrap();
        let listener = listen(state.path()).unwrap();
        let agent = async {
            let (purge, client) = handed_over(&listener).await;
            answer(client, &Ok(()), purge, true).await;
            purge
        };
        let (purge, said) = tokio::join!(agent, hand_over(state.path(), true));
        assert!(purge);
        assert!(said.unwrap().contains("its volumes and who this machine is with it"), "the answer");
        let (_, refused) = tokio::join!(
            async {
                let (purge, client) = handed_over(&listener).await;
                answer(client, &Err(Refusal::other("the engine cannot be reached")), purge, true).await;
            },
            hand_over(state.path(), false),
        );
        assert_eq!(refused.unwrap_err().to_string(), "the engine cannot be reached");
    }
}
