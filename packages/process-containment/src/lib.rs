//! OS process containment: every child an owner spawns through an [`Owner`] ends, with every process it
//! started, when the owner ends — asked to, or killed in any way. On Windows each child gets a Job Object of
//! its own with kill-on-job-close; on Linux and macOS a process group of its own, watched by one keeper
//! process per owner (`<owner's executable> keep-children`, [`keep_children`]). The model and the keeper's
//! protocol are in the README. No Node twin: its owners are Rust programs.
//!
//! `unsafe` is denied here and allowed only in the Windows half, whose Job Object and thread calls have no
//! safe binding; the Unix half reaches the OS through `rustix` and the standard library alone.

#![deny(unsafe_code)]

use std::io;
use std::path::PathBuf;
use std::process::{Command, ExitCode, ExitStatus, Stdio};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

#[cfg(unix)]
mod unix;
#[cfg(unix)]
use unix as system;

#[cfg(windows)]
#[allow(unsafe_code)]
mod windows;
#[cfg(windows)]
use windows as system;

/// The hidden first argument that runs an owner's executable as its keeper: the owner's `main` calls
/// [`keep_children`] when `argv[1]` is this.
pub const KEEP_CHILDREN: &str = "keep-children";

/// Where the crate says what went wrong with no caller to return it to: a keeper that ended and was started
/// again, one that cannot be started, a tree that could not be ended on drop.
pub type Report = Arc<dyn Fn(&str) + Send + Sync>;

/// What runs the keeper (Linux and macOS; Windows runs none).
#[derive(Clone, Debug)]
pub enum Keeper {
    /// The owner's own executable, re-run as `<executable> keep-children` (on Linux `/proc/self/exe`, so a
    /// replaced file still runs the owner's build).
    ThisExecutable,
    /// Another executable whose `main` dispatches `keep-children` — for an owner that is not a program of its
    /// own, such as a test linking the owner's library.
    Program(PathBuf),
}

pub struct Settings {
    /// How long the keeper waits after SIGTERM before it sends SIGKILL to what remains, once the owner is gone.
    pub stop_grace: Duration,
    pub keeper: Keeper,
    pub report: Report,
}

/// A contained child's stdin: never the owner's, so never its terminal.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Input {
    Null,
    Piped,
}

impl Input {
    fn stdio(self) -> Stdio {
        match self {
            Input::Null => Stdio::null(),
            Input::Piped => Stdio::piped(),
        }
    }
}

/// How a contained child's exit came about.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Ending {
    /// Its handle was asked to terminate or end it before its exit was observed, whatever its status says.
    Stopped,
    /// It ended on its own.
    Finished,
}

#[derive(Debug)]
pub struct Exit {
    pub status: ExitStatus,
    pub ending: Ending,
}

static SPAWN_LOCK: Mutex<()> = Mutex::new(());

/// Held across every spawn the crate makes, process-wide. An owner that reaps with `waitpid(-1)` holds it
/// across its reaping too and across its own spawns: the standard library waits on a child whose exec failed,
/// and a concurrent `waitpid(-1)` would take that child from it.
pub fn spawn_lock() -> MutexGuard<'static, ()> {
    SPAWN_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// The keeper's main loop, for the owner's `main` to return when `argv[1]` is [`KEEP_CHILDREN`]. On Windows
/// there is no keeper, and this refuses.
pub fn keep_children() -> ExitCode {
    system::keep_children()
}

/// One owner of contained children. On Linux and macOS it starts its keeper when made, and starts another
/// (registering every live group again) whenever one dies while the owner lives. Clones share one keeper; it
/// lasts while any clone or any [`Tree`] does.
#[derive(Clone)]
pub struct Owner(Arc<system::Shared>);

impl Owner {
    pub fn new(settings: Settings) -> io::Result<Owner> {
        system::Shared::start(settings).map(Owner)
    }

    /// The keeper's process id: none on Windows, or while one is being started again.
    pub fn keeper_id(&self) -> Option<u32> {
        self.0.keeper_id()
    }

    /// Spawns `command` contained: in a process group of its own (Linux, macOS) or a Job Object of its own,
    /// entered before it runs (Windows), with `stdin` as its stdin. Call inside a tokio runtime; its stdout
    /// and stderr are the command's own settings. On Windows the command's creation flags are replaced: use
    /// [`Owner::spawn_with_creation_flags`] for any of your own.
    pub fn spawn(&self, command: Command, stdin: Input) -> io::Result<Contained> {
        #[cfg(unix)]
        let (child, id, inner) = unix::spawn(&self.0, command, stdin)?;
        #[cfg(windows)]
        let (child, id, inner) = windows::spawn(command, stdin, 0)?;
        Ok(Contained { child, id, tree: Tree::new(inner, self.0.report()) })
    }

    /// [`Owner::spawn`] with `flags` added to the creation flags the crate sets (`CREATE_SUSPENDED`).
    #[cfg(windows)]
    pub fn spawn_with_creation_flags(&self, command: Command, stdin: Input, flags: u32) -> io::Result<Contained> {
        let (child, id, inner) = windows::spawn(command, stdin, flags)?;
        Ok(Contained { child, id, tree: Tree::new(inner, self.0.report()) })
    }

    /// Contains a child the caller spawned itself as the leader of its own process group (`setsid` or a
    /// process group of 0), and reaps itself: registers `pgid` with the keeper. Call right after the spawn.
    /// When it cannot be contained the group is sent SIGKILL and the error returned.
    #[cfg(unix)]
    pub fn contain_group(&self, pgid: u32) -> io::Result<Tree> {
        let inner = unix::contain_group(&self.0, pgid)?;
        Ok(Tree::new(inner, self.0.report()))
    }

    /// Contains a process the caller created with `CREATE_SUSPENDED`: puts it in a Job Object of its own
    /// before it runs, then resumes `thread`, its main thread. When it cannot be contained the process is
    /// ended and the error returned.
    #[cfg(windows)]
    pub fn contain_suspended(
        &self,
        process: std::os::windows::io::BorrowedHandle<'_>,
        thread: std::os::windows::io::BorrowedHandle<'_>,
    ) -> io::Result<Tree> {
        let inner = windows::contain_suspended(process, thread)?;
        Ok(Tree::new(inner, self.0.report()))
    }
}

#[derive(Default)]
struct Phase {
    requested: bool,
    reaped: bool,
}

/// A contained child's whole tree. Dropping it ends the tree, unless [`Tree::reaped`] already did.
pub struct Tree {
    inner: system::Tree,
    phase: Mutex<Phase>,
    report: Report,
}

impl Tree {
    fn new(inner: system::Tree, report: Report) -> Tree {
        Tree { inner, phase: Mutex::new(Phase::default()), report }
    }

    fn phase(&self) -> MutexGuard<'_, Phase> {
        self.phase.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Asks the tree to end: SIGTERM to its group on Linux and macOS; on Windows, which has no such signal,
    /// the job is ended at once. `false` when nothing was left to ask. The exit is classified `Stopped`.
    pub fn terminate(&self) -> io::Result<bool> {
        let mut phase = self.phase();
        if phase.reaped {
            return Ok(false);
        }
        phase.requested = true;
        self.inner.terminate()
    }

    /// Ends the whole tree at once: SIGKILL to its group, or the job ended. `false` when nothing was left.
    /// The exit is classified `Stopped`.
    pub fn end(&self) -> io::Result<bool> {
        let mut phase = self.phase();
        if phase.reaped {
            return Ok(false);
        }
        phase.requested = true;
        self.inner.end()
    }

    /// `Stopped` when [`Tree::terminate`] or [`Tree::end`] was called, else `Finished`.
    pub fn ending(&self) -> Ending {
        if self.phase().requested {
            Ending::Stopped
        } else {
            Ending::Finished
        }
    }

    /// The child was reaped: ends what it left in its tree, stops watching the tree (its group is no longer
    /// the keeper's), and answers how it ended. Nothing is signalled after this. What it left that cannot be
    /// ended is the owner's report's, so how the child ended is never lost to it.
    pub fn reaped(&self) -> Ending {
        let mut phase = self.phase();
        let ending = if phase.requested { Ending::Stopped } else { Ending::Finished };
        if !phase.reaped {
            phase.reaped = true;
            let ended = self.inner.end();
            self.inner.release();
            if let Err(error) = ended {
                (self.report)(&format!("cannot end what a reaped process left in its tree: {error}"));
            }
        }
        ending
    }
}

impl Drop for Tree {
    fn drop(&mut self) {
        let phase = self.phase.get_mut().unwrap_or_else(|poisoned| poisoned.into_inner());
        if phase.reaped {
            return;
        }
        if let Err(error) = self.inner.end() {
            (self.report)(&format!("cannot end a contained process tree: {error}"));
        }
        self.inner.release();
    }
}

/// A child spawned by [`Owner::spawn`], reaped by tokio. Dropping it ends its tree.
pub struct Contained {
    child: tokio::process::Child,
    id: u32,
    tree: Tree,
}

impl Contained {
    pub fn id(&self) -> u32 {
        self.id
    }

    pub fn take_stdin(&mut self) -> Option<tokio::process::ChildStdin> {
        self.child.stdin.take()
    }

    pub fn take_stdout(&mut self) -> Option<tokio::process::ChildStdout> {
        self.child.stdout.take()
    }

    pub fn take_stderr(&mut self) -> Option<tokio::process::ChildStderr> {
        self.child.stderr.take()
    }

    /// See [`Tree::terminate`].
    pub fn terminate(&self) -> io::Result<bool> {
        self.tree.terminate()
    }

    /// See [`Tree::end`].
    pub fn end(&self) -> io::Result<bool> {
        self.tree.end()
    }

    /// Waits for the child to exit, then ends what it left in its tree ([`Tree::reaped`]).
    pub async fn wait(&mut self) -> io::Result<Exit> {
        let status = self.child.wait().await?;
        Ok(Exit { status, ending: self.tree.reaped() })
    }
}
