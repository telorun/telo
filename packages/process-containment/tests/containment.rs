//! The crate's tests, as one executable that is also every process they need: run with no role it runs the
//! tests; with a role (`keep-children`, `owner`, `child`, `sleeper`, `stubborn`) it is that process. A test
//! that kills an owner runs the owner as a process of its own and checks, by process id, that what the owner
//! contained is gone within the owner's grace plus one second.

use std::collections::VecDeque;
use std::io::{BufRead, BufReader, Write};
use std::panic::AssertUnwindSafe;
use std::process::{Child, Command, ExitCode, Stdio};
use std::sync::{mpsc, Arc};
use std::time::{Duration, Instant};

use telo_process_containment::{keep_children, Ending, Input, Keeper, Owner, Settings, KEEP_CHILDREN};
use tokio::io::AsyncBufReadExt;

/// The owners' stop grace.
const GRACE: Duration = Duration::from_secs(2);
const WITHIN: Duration = Duration::from_secs(10);

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let role = args.first().map(String::as_str);
    match role {
        Some(KEEP_CHILDREN) => return keep_children(),
        Some("owner") => return owner(&args[1..]),
        Some("child") => return child(&args[1..]),
        Some("sleeper") => return sleeper(false),
        Some("stubborn") => return sleeper(true),
        _ => {}
    }
    let filter: Vec<&String> = args.iter().filter(|arg| !arg.starts_with('-')).collect();
    let tests: Vec<(&str, fn())> = vec![
        ("an_owner_killed_ends_its_child_and_grandchild", an_owner_killed_ends_its_child_and_grandchild),
        ("a_nested_owner_killed_ends_its_whole_tree", a_nested_owner_killed_ends_its_whole_tree),
        #[cfg(unix)]
        ("a_keeper_killed_is_started_again_with_every_group", a_keeper_killed_is_started_again_with_every_group),
        ("an_exit_the_handle_asked_for_is_stopped", an_exit_the_handle_asked_for_is_stopped),
        ("an_exit_of_its_own_is_finished_and_ends_what_it_left", an_exit_of_its_own_is_finished_and_ends_what_it_left),
        ("a_dropped_handle_ends_the_tree", a_dropped_handle_ends_the_tree),
    ];
    let mut failed = Vec::new();
    for (name, test) in tests {
        if !filter.is_empty() && !filter.iter().any(|wanted| name.contains(wanted.as_str())) {
            continue;
        }
        println!("test {name} ...");
        if std::panic::catch_unwind(AssertUnwindSafe(test)).is_ok() {
            println!("test {name} ... ok");
        } else {
            println!("test {name} ... FAILED");
            failed.push(name);
        }
    }
    if failed.is_empty() {
        ExitCode::SUCCESS
    } else {
        println!("failed: {failed:?}");
        ExitCode::FAILURE
    }
}

fn settings() -> Settings {
    Settings { stop_grace: GRACE, keeper: Keeper::ThisExecutable, report: Arc::new(|message| eprintln!("containment: {message}")) }
}

fn runtime() -> tokio::runtime::Runtime {
    tokio::runtime::Builder::new_current_thread().enable_all().build().expect("a runtime")
}

fn this(role: &[&str]) -> Command {
    let mut command = Command::new(std::env::current_exe().expect("this executable"));
    command.args(role);
    command
}

/// `owner <child args…>`: contains `child <child args…>`, then says `keeper <pid>` each time its keeper changes.
fn owner(args: &[String]) -> ExitCode {
    runtime().block_on(async {
        let owner = Owner::new(settings()).expect("an owner");
        let mut command = this(&["child"]);
        command.args(args);
        let _child = owner.spawn(command, Input::Null).expect("a contained child");
        let mut said = None;
        loop {
            let keeper = owner.keeper_id();
            if keeper.is_some() && keeper != said {
                say(&format!("keeper {}", keeper.unwrap_or_default()));
                said = keeper;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
}

/// `child <grandchild role> plain|owner [exit]`: starts the grandchild, plainly or contained, says
/// `pids <own pid> <grandchild's pid>` once it is up, then stays or exits.
fn child(args: &[String]) -> ExitCode {
    let (role, mode, exits) = (args[0].as_str(), args[1].as_str(), args.get(2).is_some_and(|then| then == "exit"));
    runtime().block_on(async {
        let mut command = this(&[role]);
        command.stdout(Stdio::piped());
        let (grandchild, _held): (u32, Box<dyn std::any::Any>) = if mode == "owner" {
            let owner = Owner::new(settings()).expect("an owner");
            let mut contained = owner.spawn(command, Input::Null).expect("a contained grandchild");
            up(contained.take_stdout().expect("piped")).await;
            (contained.id(), Box::new((owner, contained)))
        } else {
            let mut spawned = tokio::process::Command::from(command).spawn().expect("a grandchild");
            up(spawned.stdout.take().expect("piped")).await;
            (spawned.id().expect("running"), Box::new(spawned))
        };
        say(&format!("pids {} {grandchild}", std::process::id()));
        if exits {
            return ExitCode::SUCCESS;
        }
        loop {
            tokio::time::sleep(Duration::from_secs(3600)).await;
        }
    })
}

/// Says `up`, then sleeps; `stubborn` holds SIGTERM first, so only SIGKILL ends it.
fn sleeper(stubborn: bool) -> ExitCode {
    runtime().block_on(async {
        #[cfg(unix)]
        let _held = stubborn.then(|| tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()).expect("SIGTERM held"));
        #[cfg(not(unix))]
        assert!(!stubborn, "SIGTERM is Unix's");
        say("up");
        loop {
            tokio::time::sleep(Duration::from_secs(3600)).await;
        }
    })
}

fn say(line: &str) {
    let mut stdout = std::io::stdout().lock();
    writeln!(stdout, "{line}").and_then(|()| stdout.flush()).expect("stdout");
}

async fn up(stdout: tokio::process::ChildStdout) {
    let mut line = String::new();
    let read = tokio::time::timeout(WITHIN, tokio::io::BufReader::new(stdout).read_line(&mut line)).await;
    assert_eq!(read.expect("up in time").expect("readable"), 3, "{line:?}");
}

/// An owner run as a process of its own, and the lines it and its children say.
struct OwnerProcess {
    process: Child,
    lines: mpsc::Receiver<String>,
    pending: VecDeque<String>,
}

impl OwnerProcess {
    fn start(child_args: &[&str]) -> OwnerProcess {
        let mut command = this(&["owner"]);
        command.args(child_args).stdout(Stdio::piped());
        let mut process = command.spawn().expect("the owner");
        let stdout = process.stdout.take().expect("piped");
        let (sender, lines) = mpsc::channel();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines() {
                let Ok(line) = line else { return };
                if sender.send(line).is_err() {
                    return;
                }
            }
        });
        OwnerProcess { process, lines, pending: VecDeque::new() }
    }

    /// The numbers of the first line said after `word`.
    fn said(&mut self, word: &str) -> Vec<u32> {
        let numbers = |line: &str| line.split(' ').skip(1).map(|n| n.parse().expect("a number")).collect();
        if let Some(index) = self.pending.iter().position(|line| line.split(' ').next() == Some(word)) {
            return numbers(&self.pending.remove(index).expect("found"));
        }
        let deadline = Instant::now() + WITHIN;
        loop {
            let line = self.lines.recv_timeout(deadline.saturating_duration_since(Instant::now())).unwrap_or_else(|_| panic!("no `{word}` said"));
            if line.split(' ').next() == Some(word) {
                return numbers(&line);
            }
            self.pending.push_back(line);
        }
    }

    /// SIGKILL on Unix, `TerminateProcess` on Windows: nothing of the owner runs after it.
    fn kill(&mut self) -> Instant {
        self.process.kill().expect("the owner killed");
        let killed = Instant::now();
        self.process.wait().expect("the owner reaped");
        killed
    }
}

fn gone_by(pids: &[u32], deadline: Instant) {
    while pids.iter().any(|pid| alive(*pid)) {
        if Instant::now() >= deadline {
            still_running(pids);
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}

async fn gone_by_async(pids: &[u32], deadline: Instant) {
    while pids.iter().any(|pid| alive(*pid)) {
        if Instant::now() >= deadline {
            still_running(pids);
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

/// Fails the test, first killing what is left so it holds none of the test's output open.
fn still_running(pids: &[u32]) -> ! {
    let left: Vec<u32> = pids.iter().copied().filter(|pid| alive(*pid)).collect();
    let kills: Vec<String> = left.iter().filter_map(|pid| kill(*pid).err().map(|error| format!("{pid}: {error}"))).collect();
    panic!("still running: {left:?} (killed by the test; failed kills: {kills:?})");
}

fn an_owner_killed_ends_its_child_and_grandchild() {
    // On Unix the grandchild holds SIGTERM, so it lasts until the keeper's SIGKILL after the grace.
    let grandchild_role = if cfg!(unix) { "stubborn" } else { "sleeper" };
    let mut owner = OwnerProcess::start(&[grandchild_role, "plain"]);
    let pids = owner.said("pids");
    let killed = owner.kill();
    if cfg!(unix) {
        std::thread::sleep(GRACE / 2);
        assert!(alive(pids[1]), "the grandchild holding SIGTERM is ended only after the grace");
    }
    gone_by(&pids, killed + GRACE + Duration::from_secs(1));
}

fn a_nested_owner_killed_ends_its_whole_tree() {
    let mut owner = OwnerProcess::start(&["sleeper", "owner"]);
    let pids = owner.said("pids");
    let killed = owner.kill();
    gone_by(&pids, killed + GRACE + Duration::from_secs(1));
}

#[cfg(unix)]
fn a_keeper_killed_is_started_again_with_every_group() {
    use rustix::process::{kill_process, Pid, Signal};

    let mut owner = OwnerProcess::start(&["sleeper", "plain"]);
    let pids = owner.said("pids");
    let first = owner.said("keeper")[0];
    kill_process(Pid::from_raw(first as i32).expect("a pid"), Signal::KILL).expect("the keeper killed");
    let second = owner.said("keeper")[0];
    assert_ne!(first, second);
    let killed = owner.kill();
    gone_by(&pids, killed + GRACE + Duration::from_secs(1));
}

fn an_exit_the_handle_asked_for_is_stopped() {
    runtime().block_on(async {
        let owner = Owner::new(settings()).expect("an owner");
        let mut command = this(&["sleeper"]);
        command.stdout(Stdio::piped());
        let mut contained = owner.spawn(command, Input::Null).expect("contained");
        up(contained.take_stdout().expect("piped")).await;
        assert!(contained.terminate().expect("terminated"));
        let exit = tokio::time::timeout(WITHIN, contained.wait()).await.expect("ended in time").expect("waited");
        assert_eq!(exit.ending, Ending::Stopped);
        assert!(!exit.status.success());
    });
}

fn an_exit_of_its_own_is_finished_and_ends_what_it_left() {
    runtime().block_on(async {
        let owner = Owner::new(settings()).expect("an owner");
        let mut command = this(&["child", "sleeper", "plain", "exit"]);
        command.stdout(Stdio::piped());
        let mut contained = owner.spawn(command, Input::Null).expect("contained");
        let mut line = String::new();
        let mut stdout = tokio::io::BufReader::new(contained.take_stdout().expect("piped"));
        tokio::time::timeout(WITHIN, stdout.read_line(&mut line)).await.expect("pids in time").expect("readable");
        let grandchild: u32 = line.trim().rsplit(' ').next().and_then(|pid| pid.parse().ok()).expect("pids");
        let exit = tokio::time::timeout(WITHIN, contained.wait()).await.expect("ended in time").expect("waited");
        assert_eq!(exit.ending, Ending::Finished);
        assert!(exit.status.success());
        gone_by_async(&[grandchild], Instant::now() + Duration::from_secs(1)).await;
    });
}

fn a_dropped_handle_ends_the_tree() {
    runtime().block_on(async {
        let owner = Owner::new(settings()).expect("an owner");
        let mut command = this(&["child", "sleeper", "plain"]);
        command.stdout(Stdio::piped());
        let mut contained = owner.spawn(command, Input::Null).expect("contained");
        let mut line = String::new();
        let mut stdout = tokio::io::BufReader::new(contained.take_stdout().expect("piped"));
        tokio::time::timeout(WITHIN, stdout.read_line(&mut line)).await.expect("pids in time").expect("readable");
        let pids: Vec<u32> = line.split_whitespace().skip(1).map(|pid| pid.parse().expect("a pid")).collect();
        drop(contained);
        gone_by_async(&pids, Instant::now() + Duration::from_secs(1)).await;
    });
}

/// Whether `pid` still runs: a zombie, ended and not yet reaped by whoever inherited it, does not.
#[cfg(target_os = "linux")]
fn alive(pid: u32) -> bool {
    match std::fs::read_to_string(format!("/proc/{pid}/stat")) {
        Ok(stat) => !matches!(stat.rsplit(')').next().and_then(|rest| rest.trim_start().chars().next()), Some('Z' | 'X')),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => false,
        Err(error) => panic!("cannot read process {pid}: {error}"),
    }
}

/// Whether `pid` still runs: what an ended process left is reaped by launchd at once.
#[cfg(all(unix, not(target_os = "linux")))]
fn alive(pid: u32) -> bool {
    let pid = rustix::process::Pid::from_raw(pid as i32).expect("a pid");
    rustix::process::test_kill_process(pid) != Err(rustix::io::Errno::SRCH)
}

#[cfg(unix)]
fn kill(pid: u32) -> std::io::Result<()> {
    let pid = rustix::process::Pid::from_raw(pid as i32).expect("a pid");
    Ok(rustix::process::kill_process(pid, rustix::process::Signal::KILL)?)
}

#[cfg(windows)]
#[allow(unsafe_code)]
fn kill(pid: u32) -> std::io::Result<()> {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{OpenProcess, TerminateProcess, PROCESS_TERMINATE};

    let process = unsafe { OpenProcess(PROCESS_TERMINATE, 0, pid) };
    if process.is_null() {
        return Err(std::io::Error::last_os_error());
    }
    let ended = unsafe { TerminateProcess(process, 1) } != 0;
    let error = std::io::Error::last_os_error();
    unsafe { CloseHandle(process) };
    if ended {
        Ok(())
    } else {
        Err(error)
    }
}

#[cfg(windows)]
#[allow(unsafe_code)]
fn alive(pid: u32) -> bool {
    use windows_sys::Win32::Foundation::{CloseHandle, WAIT_TIMEOUT};
    use windows_sys::Win32::System::Threading::{OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE};

    let process = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, 0, pid) };
    if process.is_null() {
        return false;
    }
    let running = unsafe { WaitForSingleObject(process, 0) } == WAIT_TIMEOUT;
    unsafe { CloseHandle(process) };
    running
}
