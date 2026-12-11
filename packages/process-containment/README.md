# telo-process-containment

OS process containment for a long-lived owner: every child it spawns through the crate ends, with every process that child started, when the owner ends — asked to, or killed in any way, SIGKILL included. The agent's host driver contains every child it starts with it, and the session supervisor contains each run of its front (and of an app container's slot) with it.

## The model

- **Windows.** Each child gets a Job Object of its own with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`. The process is created suspended, put in its job, and only then resumed, so nothing it starts runs outside the job. Only the owner holds the job's handle, never inheritable: when the owner dies, the OS closes it and the whole tree ends. A contained owner (a session front under the host driver) contains its own children the same way: their jobs nest inside the owner's job, which Windows supports from Windows 8 and Server 2012 on, so on every supported Windows (10, 11, Server 2016 and later) a run's job nests inside its front's, and ending the front's job ends the runs.
- **Linux and macOS, identically.** Each child leads a process group of its own. One **keeper** process per owner watches a sentinel pipe: the owner's own executable re-run with the hidden first argument `keep-children` (`telo-studio-server keep-children`, `supervisor keep-children`, `telo-agent keep-children`), in a process group of its own. Its stdin is a pipe whose only write end the owner holds, close-on-exec. The owner writes each child's group to it right after spawning the child, and removes it once the child is reaped. On EOF — the owner is gone, however it died — the keeper sends SIGTERM to every group it holds, SIGKILL to what remains after the owner's stop grace, and exits. When the keeper dies while the owner lives, the owner starts another and registers every live group again. No `PR_SET_PDEATHSIG`, no kqueue.

### The keeper's pipe

Lines of text, one per message, written by the owner:

| Line | Meaning |
| --- | --- |
| `grace <ms>` | First. How long to wait after SIGTERM before SIGKILL. |
| `+<pgid>` | A group to end when the owner is gone. |
| `-<pgid>` | A group no longer to end (its leader was reaped and what it left was ended). |

A line that is none of these makes the keeper exit with status 2 without signalling anything; the owner starts another. A group of 0 or 1 is refused on both sides (`kill` reads them as "this group" and "every process"). The keeper's stdout is a pipe the owner reads: it says `ready` once when it starts — an executable that does not dispatch `keep-children` is refused within 5 s instead of being taken for a keeper — and nothing else until its EOF, which tells the owner the keeper is gone. A keeper that lived under a second is started again after a delay growing from 100 ms to 5 s; while none can be started, spawning a child is refused (the child is ended and the reason returned) and the owner's report says why.

## The API

- **`Owner::new(Settings { stop_grace, keeper, report })`** — one per owner process; clones share it. `keeper` is `Keeper::ThisExecutable` for a program (`/proc/self/exe` on Linux, so a replaced file still runs the owner's build) or `Keeper::Program(path)` for an owner that is not a program of its own, such as a test linking the owner's library. `report` receives what has no caller to return to: a keeper that ended and was replaced, one that cannot be started, a tree that could not be ended on drop or once its child was reaped.
- **`Owner::spawn(command, Input::Null | Input::Piped)`** — spawns a contained child in a tokio runtime and answers a `Contained`: `terminate()` (SIGTERM to its group; on Windows, which has no such signal, the job ends at once), `end()` (SIGKILL to its group, or the job ended), `take_stdin` / `take_stdout` / `take_stderr`, and `wait()`, which reaps it through tokio, ends what it left, and answers an `Exit { status, ending }`. `ending` is `Stopped` when `terminate` or `end` was asked before the exit was observed, whatever the status says, else `Finished`. Dropping a `Contained` ends its tree. Stdin is never the owner's, so never its terminal. On Windows the crate sets the creation flags; `spawn_with_creation_flags` adds the caller's.
- **`Owner::contain_group(pgid)`** (Linux, macOS) and **`Owner::contain_suspended(process, thread)`** (Windows) — contain a child the caller created itself (a run on a pty that must be its own session with a controlling terminal, a run on a pseudoconsole) and reaps itself. They answer a `Tree` with the same `terminate`, `end` and drop, and `reaped()`, which the caller calls once it reaped the child: it ends what the child left, lets the keeper go of the group, and answers the `Ending` — what it left that cannot be ended goes to `report`, never in place of how the child ended. A child that cannot be contained is ended and the error returned.
- **`keep_children()`** — the keeper's main loop. Every owner's `main` returns it when `argv[1]` is `KEEP_CHILDREN` (`"keep-children"`), before anything else; on Windows it refuses.
- **`spawn_lock()`** — held across every spawn the crate makes. An owner that reaps with `waitpid(-1)` holds it across its reaping and its own spawns, since the standard library waits on a child whose exec failed. The crate itself never reaps with `waitpid(-1)`: a `Contained` is reaped by tokio, the keeper by its process id, a `Tree` by its caller.

Graceful stop is the caller's: containment governs how the tree ends, not the protocol that asks it to.

## Rules

- **`unsafe` is denied** (`#![deny(unsafe_code)]`) and allowed only in the Windows half (`src/windows.rs`), whose Job Object, thread enumeration and resume calls have no safe binding. The Unix half uses `rustix` and the standard library alone.
- **No new C.** `rustix`, `tokio` and `windows-sys`; `pnpm run check:native-dependencies` holds it for the programs that link the crate.
- **No Node twin**: its owners are Rust programs.
- **Unversioned.** `publish = false`, version `0.0.0`, under the Sustainable Use licence in its own `LICENSE`. It ships inside the executables that link it and is released with the agent's unit.

## Tests

`cargo test -p telo-process-containment` runs `tests/containment.rs`, one executable that is the test, the owner it kills, the owner's keeper and the processes it contains (`harness = false`):

- an owner killed (SIGKILL, `TerminateProcess` on Windows) ends its child and the grandchild the child started plainly, within the grace plus one second; on Unix the grandchild holds SIGTERM and is still running at half the grace, so it is the keeper's SIGKILL that ends it;
- a nested owner — the child is an owner of its own, containing the grandchild — killed ends the whole tree within the grace plus one second (nested keepers on Unix, nested jobs on Windows);
- a keeper killed is started again, and the owner killed afterwards still ends its child and grandchild (Unix);
- an exit the handle asked for (`terminate`) is `Stopped`;
- an exit of the child's own is `Finished`, and what it left is ended;
- a dropped handle ends the tree.

A failing test kills what it left, so nothing holds its output open. The Linux run is CI's ordinary Rust job; **a Windows and a macOS job must run `cargo test -p telo-process-containment`** as well: there the job half and the macOS process-group half run for real, which no Linux run proves.
