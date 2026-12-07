//! Linux and macOS: a process group per child, and one keeper per owner — the owner's executable re-run as
//! `keep-children` in a process group of its own, its stdin a pipe whose only write end the owner holds
//! (close-on-exec). The owner writes `grace <ms>` first, then `+<pgid>` for each group it contains and
//! `-<pgid>` for each it lets go of, one per line. On EOF — the owner is gone, however it died — the keeper
//! sends SIGTERM to every group it holds, SIGKILL after the grace to what remains, and exits. Its stdout is a
//! pipe the owner reads: `ready` once, then nothing until EOF, when the owner starts another keeper.

use std::collections::BTreeSet;
use std::io::{self, BufRead, Read, Write};
use std::os::fd::AsFd;
use std::os::unix::process::CommandExt;
use std::process::{Child, ChildStdin, ChildStdout, Command, ExitCode, Stdio};
use std::sync::{Arc, Mutex, MutexGuard, Weak};
use std::time::{Duration, Instant};

use rustix::event::{poll, PollFd, PollFlags, Timespec};
use rustix::io::Errno;
use rustix::process::{kill_process_group, test_kill_process_group, Pid, Signal};

use crate::{spawn_lock, Input, Keeper, Report, Settings, KEEP_CHILDREN};

const READY: &[u8] = b"ready\n";
/// How long a keeper may take to say `ready` before it is taken for one that does not run the keeper's loop.
const READY_WITHIN: Duration = Duration::from_secs(5);
/// A keeper that lived this long is started again at once; one that died sooner, after a growing delay.
const STEADY: Duration = Duration::from_secs(1);
const RESTART_FIRST: Duration = Duration::from_millis(100);
const RESTART_MAX: Duration = Duration::from_secs(5);
/// How often the keeper looks whether the groups it signalled are gone.
const POLL: Duration = Duration::from_millis(50);

/// A process group a keeper may signal: never 0 or 1, which `kill` reads as "this group" and "every process".
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
struct Group(i32);

impl Group {
    fn new(pgid: u32) -> io::Result<Group> {
        match i32::try_from(pgid) {
            Ok(pgid) if pgid > 1 => Ok(Group(pgid)),
            _ => Err(io::Error::new(io::ErrorKind::InvalidInput, format!("{pgid} is not a process group to contain"))),
        }
    }

    fn parse(text: &str) -> Option<Group> {
        Group::new(text.parse().ok()?).ok()
    }

    fn pid(self) -> Pid {
        Pid::from_raw(self.0).expect("a group is above 1")
    }

    /// `false` when the group is gone.
    fn signal(self, signal: Signal) -> io::Result<bool> {
        match kill_process_group(self.pid(), signal) {
            Ok(()) => Ok(true),
            Err(Errno::SRCH) => Ok(false),
            Err(error) => Err(error.into()),
        }
    }

    /// A group whose members are all gone answers ESRCH; EPERM and the like still hold it.
    fn exists(self) -> bool {
        test_kill_process_group(self.pid()) != Err(Errno::SRCH)
    }
}

impl std::fmt::Display for Group {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.0)
    }
}

/// The owner's link to its running keeper.
struct Link {
    pid: u32,
    stdin: ChildStdin,
}

/// What the watcher holds of the running keeper.
struct Running {
    child: Child,
    stdout: ChildStdout,
    started: Instant,
}

struct State {
    groups: BTreeSet<Group>,
    keeper: Option<Link>,
    /// Why the last keeper could not be started, while none runs.
    failure: Option<String>,
}

pub struct Shared {
    settings: Settings,
    state: Mutex<State>,
}

impl Shared {
    pub fn start(settings: Settings) -> io::Result<Arc<Shared>> {
        let (mut link, running) = spawn_keeper(&settings)?;
        if let Err(error) = introduce(&mut link.stdin, settings.stop_grace, &BTreeSet::new()) {
            return Err(abandon(running, error));
        }
        let shared = Arc::new(Shared {
            settings,
            state: Mutex::new(State { groups: BTreeSet::new(), keeper: Some(link), failure: None }),
        });
        let weak = Arc::downgrade(&shared);
        std::thread::Builder::new().name("process-keeper".into()).spawn(move || watch(weak, running))?;
        Ok(shared)
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn keeper_id(&self) -> Option<u32> {
        self.lock().keeper.as_ref().map(|link| link.pid)
    }

    pub fn report(&self) -> Report {
        Arc::clone(&self.settings.report)
    }

    /// The keeper `pid` ended.
    fn lost(&self, pid: u32) {
        let mut state = self.lock();
        if state.keeper.as_ref().is_some_and(|link| link.pid == pid) {
            state.keeper = None;
        }
    }

    /// Starts another keeper and gives it every group held.
    fn restart(&self) -> io::Result<Running> {
        let (mut link, running) = match spawn_keeper(&self.settings) {
            Ok(started) => started,
            Err(error) => {
                self.lock().failure = Some(error.to_string());
                return Err(error);
            }
        };
        let mut state = self.lock();
        if let Err(error) = introduce(&mut link.stdin, self.settings.stop_grace, &state.groups) {
            let error = abandon(running, error);
            state.failure = Some(error.to_string());
            return Err(error);
        }
        state.keeper = Some(link);
        state.failure = None;
        Ok(running)
    }
}

/// Watches the keeper's stdout; when it ends, starts another for as long as the owner lives.
fn watch(owner: Weak<Shared>, mut running: Running) {
    let mut delay = Duration::ZERO;
    loop {
        let ended = until_ended(&mut running);
        let Some(shared) = owner.upgrade() else { return };
        let pid = running.child.id();
        shared.lost(pid);
        delay = if running.started.elapsed() < STEADY { (delay * 2).clamp(RESTART_FIRST, RESTART_MAX) } else { Duration::ZERO };
        (shared.settings.report)(&format!("the process keeper (pid {pid}) {ended}; starting another"));
        drop(shared);
        running = loop {
            std::thread::sleep(delay);
            let Some(shared) = owner.upgrade() else { return };
            match shared.restart() {
                Ok(running) => break running,
                Err(error) => {
                    (shared.settings.report)(&format!(
                        "cannot start a process keeper: {error}; no child is contained until one starts"
                    ));
                    delay = (delay * 2).clamp(RESTART_FIRST, RESTART_MAX);
                }
            }
        };
    }
}

/// Reads the keeper's stdout to its end, reaps the keeper, and says how it ended.
fn until_ended(running: &mut Running) -> String {
    let mut buffer = [0u8; 64];
    let mut unexpected = 0usize;
    let read_error = loop {
        match running.stdout.read(&mut buffer) {
            Ok(0) => break None,
            Ok(n) => unexpected += n,
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(error) => break Some(error),
        }
    };
    let status = match running.child.wait() {
        Ok(status) => format!("ended ({status})"),
        // The owner reaps every child itself (`waitpid(-1)`) and took this one.
        Err(error) if error.raw_os_error() == Some(Errno::CHILD.raw_os_error()) => "ended".to_string(),
        Err(error) => format!("ended, and cannot be reaped ({error})"),
    };
    match (read_error, unexpected) {
        (Some(error), _) => format!("{status} after its pipe failed ({error})"),
        (None, 0) => status,
        (None, n) => format!("{status} after writing {n} unexpected bytes"),
    }
}

fn keeper_command(keeper: &Keeper) -> io::Result<Command> {
    Ok(match keeper {
        Keeper::Program(path) => Command::new(path),
        #[cfg(target_os = "linux")]
        Keeper::ThisExecutable => {
            let mut command = Command::new("/proc/self/exe");
            if let Some(name) = std::env::args_os().next() {
                command.arg0(name);
            }
            command
        }
        #[cfg(not(target_os = "linux"))]
        Keeper::ThisExecutable => Command::new(std::env::current_exe()?),
    })
}

/// Starts a keeper and waits for its `ready`.
fn spawn_keeper(settings: &Settings) -> io::Result<(Link, Running)> {
    let mut command = keeper_command(&settings.keeper)?;
    command.arg(KEEP_CHILDREN).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::inherit()).process_group(0);
    let mut child = {
        let _spawning = spawn_lock();
        command.spawn()
    }
    .map_err(|error| io::Error::new(error.kind(), format!("cannot start {:?} {KEEP_CHILDREN}: {error}", command.get_program())))?;
    let (Some(stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else {
        unreachable!("the keeper's stdin and stdout are piped");
    };
    let mut running = Running { child, stdout, started: Instant::now() };
    if let Err(error) = await_ready(&mut running.stdout) {
        let error = io::Error::new(
            error.kind(),
            format!("{:?} {KEEP_CHILDREN} did not start a keeper: {error}", command.get_program()),
        );
        return Err(abandon(running, error));
    }
    Ok((Link { pid: running.child.id(), stdin }, running))
}

fn await_ready(stdout: &mut ChildStdout) -> io::Result<()> {
    let deadline = Instant::now() + READY_WITHIN;
    let mut seen = Vec::with_capacity(READY.len());
    while seen.len() < READY.len() {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(io::Error::new(io::ErrorKind::TimedOut, format!("no `ready` within {READY_WITHIN:?}")));
        }
        let timeout = Timespec { tv_sec: remaining.as_secs() as _, tv_nsec: remaining.subsec_nanos() as _ };
        let mut fds = [PollFd::from_borrowed_fd(stdout.as_fd(), PollFlags::IN)];
        match poll(&mut fds, Some(&timeout)) {
            Ok(0) => continue,
            Ok(_) => {}
            Err(Errno::INTR) => continue,
            Err(error) => return Err(error.into()),
        }
        let mut byte = [0u8; 1];
        match stdout.read(&mut byte) {
            Ok(0) => return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "it exited without saying `ready`")),
            Ok(_) => seen.push(byte[0]),
            Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
            Err(error) => return Err(error),
        }
    }
    if seen != READY {
        return Err(io::Error::new(io::ErrorKind::InvalidData, format!("it said {:?}", String::from_utf8_lossy(&seen))));
    }
    Ok(())
}

/// Ends a keeper that must not go on — with SIGKILL, never by closing its stdin, which would end what it
/// holds — and reaps it. Answers `error`, with whatever ending it failed.
fn abandon(mut running: Running, error: io::Error) -> io::Error {
    let ended = running.child.kill().and_then(|()| running.child.wait().map(|_| ()));
    match ended {
        Ok(()) => error,
        Err(ending) => io::Error::new(error.kind(), format!("{error}; and the keeper could not be ended: {ending}")),
    }
}

fn introduce(stdin: &mut ChildStdin, grace: Duration, groups: &BTreeSet<Group>) -> io::Result<()> {
    let mut lines = format!("grace {}\n", grace.as_millis());
    for pgid in groups {
        lines.push_str(&format!("+{}\n", pgid));
    }
    send(stdin, &lines)
}

fn send(stdin: &mut ChildStdin, lines: &str) -> io::Result<()> {
    match stdin.write_all(lines.as_bytes()) {
        // The keeper died: the watcher starts another and gives it every group held.
        Err(error) if error.kind() == io::ErrorKind::BrokenPipe => Ok(()),
        written => written,
    }
}

pub struct Tree {
    shared: Arc<Shared>,
    pgid: Group,
}

impl Tree {
    pub fn terminate(&self) -> io::Result<bool> {
        self.pgid.signal(Signal::TERM)
    }

    pub fn end(&self) -> io::Result<bool> {
        self.pgid.signal(Signal::KILL)
    }

    /// Takes the group from the keeper.
    pub fn release(&self) {
        let mut state = self.shared.lock();
        state.groups.remove(&self.pgid);
        if let Some(link) = state.keeper.as_mut() {
            if let Err(error) = send(&mut link.stdin, &format!("-{}\n", self.pgid)) {
                (self.shared.settings.report)(&format!(
                    "cannot tell the process keeper that group {} ended: {error}",
                    self.pgid
                ));
            }
        }
    }
}

pub fn contain_group(shared: &Arc<Shared>, pgid: u32) -> io::Result<Tree> {
    let pgid = Group::new(pgid)?;
    let mut state = shared.lock();
    if state.keeper.is_none() {
        if let Some(failure) = state.failure.clone() {
            drop(state);
            return Err(refused(pgid, io::Error::other(format!("no process keeper runs ({failure})"))));
        }
    }
    state.groups.insert(pgid);
    if let Some(link) = state.keeper.as_mut() {
        if let Err(error) = send(&mut link.stdin, &format!("+{}\n", pgid)) {
            state.groups.remove(&pgid);
            drop(state);
            return Err(refused(pgid, error));
        }
    }
    Ok(Tree { shared: Arc::clone(shared), pgid })
}

/// A group that cannot be contained is ended.
fn refused(pgid: Group, error: io::Error) -> io::Error {
    let message = match pgid.signal(Signal::KILL) {
        Ok(_) => format!("process group {} cannot be contained, so it was ended: {error}", pgid),
        Err(kill) => format!("process group {} cannot be contained ({error}) nor ended ({kill})", pgid),
    };
    io::Error::new(error.kind(), message)
}

pub fn spawn(shared: &Arc<Shared>, mut command: Command, stdin: Input) -> io::Result<(tokio::process::Child, u32, Tree)> {
    command.stdin(stdin.stdio()).process_group(0);
    let mut command = tokio::process::Command::from(command);
    let child = {
        let _spawning = spawn_lock();
        command.spawn()?
    };
    let id = child.id().expect("a child not yet waited on has its id");
    let tree = contain_group(shared, id)?;
    Ok((child, id, tree))
}

/// The keeper: reads the owner's pipe until it ends, then ends every group it holds.
pub fn keep_children() -> ExitCode {
    let mut stdout = io::stdout().lock();
    if let Err(error) = stdout.write_all(READY).and_then(|()| stdout.flush()) {
        eprintln!("{KEEP_CHILDREN}: cannot tell the owner it is ready: {error}");
        return ExitCode::from(1);
    }
    let mut grace = Duration::ZERO;
    let mut groups: BTreeSet<Group> = BTreeSet::new();
    for line in io::stdin().lock().lines() {
        let line = match line {
            Ok(line) => line,
            Err(error) => {
                eprintln!("{KEEP_CHILDREN}: reading the owner's pipe failed ({error}); ending every child");
                break;
            }
        };
        let parsed = apply(&line, &mut grace, &mut groups);
        if parsed.is_none() {
            eprintln!("{KEEP_CHILDREN}: the owner wrote {line:?}, which is not a keeper's line; exiting");
            return ExitCode::from(2);
        }
    }
    end_all(groups, grace);
    ExitCode::SUCCESS
}

/// One line of the owner's; `None` when it is none of the keeper's.
fn apply(line: &str, grace: &mut Duration, groups: &mut BTreeSet<Group>) -> Option<()> {
    if let Some(ms) = line.strip_prefix("grace ") {
        *grace = Duration::from_millis(ms.parse().ok()?);
    } else if let Some(pgid) = line.strip_prefix('+') {
        groups.insert(Group::parse(pgid)?);
    } else if let Some(pgid) = line.strip_prefix('-') {
        groups.remove(&Group::parse(pgid)?);
    } else {
        return None;
    }
    Some(())
}

fn end_all(mut groups: BTreeSet<Group>, grace: Duration) {
    groups.retain(|pgid| match pgid.signal(Signal::TERM) {
        Ok(alive) => alive,
        Err(error) => {
            eprintln!("{KEEP_CHILDREN}: cannot send SIGTERM to group {}: {error}", pgid);
            true
        }
    });
    let deadline = Instant::now() + grace;
    while !groups.is_empty() {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            break;
        }
        std::thread::sleep(remaining.min(POLL));
        groups.retain(|pgid| pgid.exists());
    }
    for pgid in groups {
        if let Err(error) = pgid.signal(Signal::KILL) {
            eprintln!("{KEEP_CHILDREN}: cannot send SIGKILL to group {}: {error}", pgid);
        }
    }
}
