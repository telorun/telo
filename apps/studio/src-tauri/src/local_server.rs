//! The process half of the local stack: starts `telo-studio-server` with a piped
//! standard input the shell holds, reads the first line it writes, and quits it
//! by closing that input. Nothing here knows Tauri.
//!
//! The announcement read is the one of the child this module spawned, never of a
//! server it did not start: a root another server holds is answered
//! `root_in_use` before anything else, and is tried again, not read.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Instant;

use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{Child, ChildStdin};

use crate::background_command::background_command;
use crate::control_plane_rules::LocalStack;
use crate::local_server_rules::{read_first_line, server_arguments, unavailable, FirstLine, Refusal, Timing};

/// Where a server is started: the executable (and the words before its own
/// arguments), its root, and the extra page origins (the dev server's) that may call it.
pub struct Spec<'a> {
    pub program: &'a Path,
    pub prefix: &'a [String],
    pub state_dir: &'a Path,
    pub origins: &'a [&'a str],
}

/// A server this module started and holds: its standard input stays open as long
/// as this value lives, and closing it is how it is asked to quit.
pub struct Running {
    child: Child,
    stdin: Option<ChildStdin>,
    pub stack: LocalStack,
    pub executable: PathBuf,
}

/// Why no server runs.
#[derive(Debug)]
pub enum Failure {
    /// Another server holds the root, still, once the starts were tried again.
    Unavailable(String),
    Failed(String),
}

impl Failure {
    pub fn message(&self) -> &str {
        match self {
            Failure::Unavailable(message) | Failure::Failed(message) => message,
        }
    }
}

enum Attempt {
    Up(Running),
    Refused(Refusal),
}

/// How a quit ended.
#[derive(Debug, PartialEq, Eq)]
pub enum Quit {
    /// It ended by itself after its input closed.
    Clean,
    /// It was still alive after `Timing::quit_within` and was terminated; the
    /// containment of its children ends them with it.
    Terminated,
}

/// Starts a server on `preferred` — or on a port `free_port` gives where another
/// program holds it, once — and waits for its announcement. A root another server holds
/// is tried again every `retry_every` for `retry_for`, then reported unavailable.
pub async fn start(
    spec: &Spec<'_>,
    preferred: u16,
    free_port: impl Fn() -> Option<u16>,
    timing: &Timing,
) -> Result<Running, Failure> {
    let (began, mut port, mut moved) = (Instant::now(), preferred, false);
    let (mut edge_port, mut edge_moved) = (None, false);
    let mut free = || free_port().ok_or_else(|| Failure::Failed("Could not allocate a free loopback port.".into()));
    loop {
        match attempt(spec, port, edge_port, timing).await.map_err(Failure::Failed)? {
            Attempt::Up(running) => return Ok(running),
            // Only the port the server's refusal names moves: the control plane's, or the edge's, each once.
            Attempt::Refused(refusal) if refusal.holds_port() && !moved => {
                moved = true;
                port = free()?;
            }
            Attempt::Refused(refusal) if refusal.holds_edge() && !edge_moved => {
                edge_moved = true;
                edge_port = Some(free()?);
            }
            Attempt::Refused(refusal) if refusal.holds_root() => {
                if began.elapsed() + timing.retry_every > timing.retry_for {
                    return Err(Failure::Unavailable(unavailable(&refusal)));
                }
                tokio::time::sleep(timing.retry_every).await;
            }
            Attempt::Refused(refusal) => return Err(Failure::Failed(unavailable(&refusal))),
        }
    }
}

async fn attempt(spec: &Spec<'_>, port: u16, edge_port: Option<u16>, timing: &Timing) -> Result<Attempt, String> {
    let mut command = background_command(spec.program);
    command
        .args(spec.prefix)
        .args(server_arguments(port, edge_port, spec.state_dir, spec.origins))
        // Held open until the server is to quit; its end is the quit.
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        // Its log is its own file; what reaches standard error stays with the editor's output.
        .stderr(Stdio::inherit())
        // The backstop where nobody quits it.
        .kill_on_drop(true);
    let mut child = command.spawn().map_err(|e| format!("Failed to start `{}`: {e}", spec.program.display()))?;
    let stdin = child.stdin.take();
    let stdout = child.stdout.take().ok_or("The local server's standard output is not piped.")?;
    let mut lines = BufReader::new(stdout).lines();
    let first = match tokio::time::timeout(timing.announce_within, lines.next_line()).await {
        Ok(Ok(Some(line))) => line,
        Ok(Ok(None)) => {
            let status = child.wait().await.map_err(|e| e.to_string())?;
            return Err(format!("The local server exited before it announced itself ({status}). See the editor's log for its output."));
        }
        Ok(Err(error)) => return Err(format!("The local server's output could not be read: {error}")),
        Err(_) => {
            let _ = child.kill().await;
            return Err(format!("The local server did not announce itself within {}s.", timing.announce_within.as_secs()));
        }
    };
    match read_first_line(&first) {
        Ok(FirstLine::Announced(stack)) => {
            // Nothing more is written to it; it is read to its end so it never blocks on a full pipe.
            tokio::spawn(async move { while let Ok(Some(_)) = lines.next_line().await {} });
            Ok(Attempt::Up(Running { child, stdin, stack, executable: spec.program.to_owned() }))
        }
        Ok(FirstLine::Refused(refusal)) => {
            // It exits 1 on a refusal; its input closed so it cannot wait on it.
            drop(stdin);
            let _ = tokio::time::timeout(timing.quit_within, child.wait()).await;
            Ok(Attempt::Refused(refusal))
        }
        Err(reason) => {
            let _ = child.kill().await;
            Err(reason)
        }
    }
}

impl Running {
    /// Whether the server still runs.
    pub fn alive(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }

    /// Closes its standard input and waits for it to end, `Timing::quit_within` at
    /// most, then terminates it.
    pub async fn quit(mut self, timing: &Timing) -> Quit {
        drop(self.stdin.take());
        if tokio::time::timeout(timing.quit_within, self.child.wait()).await.is_ok() {
            return Quit::Clean;
        }
        let _ = self.child.kill().await;
        let _ = self.child.wait().await;
        Quit::Terminated
    }
}

#[cfg(all(test, unix))]
mod tests {
    use std::os::unix::fs::PermissionsExt;
    use std::time::Duration;

    use base64::engine::general_purpose::URL_SAFE_NO_PAD;
    use base64::Engine;

    use super::*;

    const FAST: Timing = Timing {
        retry_every: Duration::from_millis(50),
        retry_for: Duration::from_millis(400),
        announce_within: Duration::from_secs(5),
        quit_within: Duration::from_millis(600),
    };

    /// A directory of this test's own, removed when it is dropped.
    struct Scratch(PathBuf);

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn scratch() -> Scratch {
        use std::sync::atomic::{AtomicUsize, Ordering};
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let path = std::env::temp_dir().join(format!("telo-local-server-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
        std::fs::create_dir_all(&path).unwrap();
        Scratch(path)
    }

    fn code() -> String {
        let body = serde_json::json!({ "address": "http://127.0.0.1:7600", "secret": "s" });
        format!("tsc_{}", URL_SAFE_NO_PAD.encode(body.to_string()))
    }

    /// A stand-in server: `body` is a shell script that gets the root as `$ROOT`.
    fn fake(directory: &Path, body: &str) -> PathBuf {
        let program = directory.join("server.sh");
        std::fs::write(&program, format!("#!/bin/sh\nROOT=\"$4\"\n{body}\n")).unwrap();
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
        program
    }

    fn announce() -> String {
        let line = serde_json::json!({ "studio": "http://127.0.0.1:7600/", "edge": "http://localhost:7700", "signIn": code(), "version": "1" });
        format!("echo '{line}'")
    }

    async fn started(program: &Path, directory: &Path, timing: &Timing) -> Result<Running, Failure> {
        let spec = Spec { program, prefix: &[], state_dir: directory, origins: &[] };
        start(&spec, 7600, || Some(7601), timing).await
    }

    #[tokio::test]
    async fn a_server_is_announced_held_by_its_input_and_quit_by_closing_it() {
        let directory = scratch();
        // Quits when its input ends, as `--quit-on-stdin-close` does.
        let program = fake(&directory.0, &format!("{}\ncat >/dev/null\ntouch \"$ROOT/quit\"", announce()));
        let mut running = started(&program, &directory.0, &FAST).await.unwrap();
        assert_eq!(running.stack.address, "http://127.0.0.1:7600");
        assert!(running.alive());
        let marker = directory.0.join("quit");
        assert_eq!(running.quit(&FAST).await, Quit::Clean);
        assert!(marker.exists(), "it saw its input end");
    }

    #[tokio::test]
    async fn a_server_that_does_not_quit_is_terminated_after_its_time() {
        let directory = scratch();
        let program = fake(&directory.0, &format!("{}\ntrap '' TERM\nwhile :; do sleep 1; done", announce()));
        let running = started(&program, &directory.0, &FAST).await.unwrap();
        let began = Instant::now();
        assert_eq!(running.quit(&FAST).await, Quit::Terminated);
        assert!(began.elapsed() >= FAST.quit_within);
    }

    #[tokio::test]
    async fn a_root_another_server_holds_is_tried_again_and_then_reported_with_a_remediation() {
        let directory = scratch();
        let refusal = r#"{"error":{"code":"root_in_use","message":"R is held by another telo-studio-server."}}"#;
        let program = fake(&directory.0, &format!("echo '{refusal}'\nexit 1"));
        let began = Instant::now();
        let Err(Failure::Unavailable(message)) = started(&program, &directory.0, &FAST).await else { panic!() };
        assert!(began.elapsed() >= FAST.retry_for - FAST.retry_every, "tried again for its time");
        assert!(message.starts_with("R is held by another telo-studio-server. Quit the other Telo Studio window"), "{message}");
    }

    #[tokio::test]
    async fn a_root_freed_while_it_waits_is_taken() {
        let directory = scratch();
        let refusal = r#"{"error":{"code":"root_in_use","message":"held"}}"#;
        let flag = directory.0.join("tried");
        let body = format!(
            "if [ -e '{flag}' ]; then {}\ncat >/dev/null\nelse touch '{flag}'; echo '{refusal}'; exit 1; fi",
            announce(),
            flag = flag.display()
        );
        let program = fake(&directory.0, &body);
        let running = started(&program, &directory.0, &FAST).await.unwrap();
        assert_eq!(running.quit(&FAST).await, Quit::Clean);
    }

    #[tokio::test]
    async fn a_port_another_program_holds_moves_to_a_free_one_once() {
        let directory = scratch();
        let refusal = r#"{"error":{"code":"port_in_use","message":"127.0.0.1:7600 is held. Quit it, or start with --port <n>."}}"#;
        // `$2` is the port: only the second try, on 7601, is announced.
        let body = format!("if [ \"$2\" = 7601 ]; then {}\ncat >/dev/null\nelse echo '{refusal}'; exit 1; fi", announce());
        let program = fake(&directory.0, &body);
        let running = started(&program, &directory.0, &FAST).await.unwrap();
        assert_eq!(running.quit(&FAST).await, Quit::Clean);
    }

    #[tokio::test]
    async fn a_held_edge_port_moves_the_edge_and_leaves_the_control_plane_port() {
        let directory = scratch();
        let refusal = r#"{"error":{"code":"port_in_use","message":"127.0.0.1:7700 is held. Quit it, or start with --edge-port <n>."}}"#;
        // The edge's flag ends the command line: only a start that carries it, on the port it began with, is announced.
        let body = format!("case \"$*\" in *'--edge-port 7601') [ \"$2\" = 7600 ] && {{ {}\ncat >/dev/null; exit 0; }};; esac\necho '{refusal}'; exit 1", announce());
        let program = fake(&directory.0, &body);
        let running = started(&program, &directory.0, &FAST).await.unwrap();
        assert_eq!(running.quit(&FAST).await, Quit::Clean);
    }

    #[tokio::test]
    async fn another_refusal_and_a_server_that_exits_unannounced_fail_with_their_words() {
        let directory = scratch();
        let refusal = r#"{"error":{"code":"bundle_missing","message":"no telo release is bundled"}}"#;
        let program = fake(&directory.0, &format!("echo '{refusal}'\nexit 1"));
        let Err(Failure::Failed(message)) = started(&program, &directory.0, &FAST).await else { panic!() };
        assert_eq!(message, "no telo release is bundled");
        let program = fake(&directory.0, "exit 3");
        let Err(Failure::Failed(message)) = started(&program, &directory.0, &FAST).await else { panic!() };
        assert!(message.contains("exited before it announced itself"), "{message}");
    }
}
