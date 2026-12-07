//! The pure half of the local stack's supervision: the command line the shell
//! starts `telo-studio-server` with, how its first standard-output line reads,
//! and what a refusal of it means to the shell. No I/O.

use std::ffi::OsString;
use std::path::Path;
use std::time::Duration;

use crate::control_plane_rules::{read_local_stack_line, LocalStack};

/// The port the server answers on by default; kept while it is free, since
/// every token and saved control plane names the address.
pub const PREFERRED_PORT: u16 = 7600;

/// A start refused because another server holds the root, tried again.
pub const ROOT_IN_USE: &str = "root_in_use";
const PORT_IN_USE: &str = "port_in_use";

/// How long each step of the supervision waits.
#[derive(Debug, Clone, Copy)]
pub struct Timing {
    /// Between two starts refused `root_in_use`.
    pub retry_every: Duration,
    /// Starts refused `root_in_use` are tried again for this long.
    pub retry_for: Duration,
    /// The server announces itself within this long of being started.
    pub announce_within: Duration,
    /// A server asked to quit, by closing its standard input, has this long.
    pub quit_within: Duration,
}

impl Timing {
    pub const SHELL: Timing = Timing {
        retry_every: Duration::from_millis(500),
        retry_for: Duration::from_secs(10),
        announce_within: Duration::from_secs(120),
        quit_within: Duration::from_secs(10),
    };
}

/// A refusal read off the server's first line: `{"error":{"code","message"}}`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Refusal {
    pub code: String,
    pub message: String,
}

impl Refusal {
    /// What to do about it, where there is something to do.
    pub fn remediation(&self) -> Option<&'static str> {
        (self.code == ROOT_IN_USE).then_some(
            "Quit the other Telo Studio window, or the telo-studio-server started with this state directory.",
        )
    }

    pub fn holds_root(&self) -> bool {
        self.code == ROOT_IN_USE
    }

    /// The control plane's port is held (the server's remedy names `--port`).
    pub fn holds_port(&self) -> bool {
        self.code == PORT_IN_USE && self.message.contains("--port ")
    }

    /// The apps' edge port is held (the remedy names `--edge-port`). The shell pins neither port by default.
    pub fn holds_edge(&self) -> bool {
        self.code == PORT_IN_USE && self.message.contains("--edge-port")
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FirstLine {
    Announced(LocalStack),
    Refused(Refusal),
}

/// The command line: where it listens, its root, no browser, and the end of its
/// standard input quitting it; the webview's origins that may call it; and the edge's port only where the
/// server's default was refused.
pub fn server_arguments(port: u16, edge_port: Option<u16>, state_dir: &Path, origins: &[&str]) -> Vec<OsString> {
    let mut arguments: Vec<OsString> = vec![
        "--port".into(),
        port.to_string().into(),
        "--state-dir".into(),
        state_dir.into(),
        "--no-open".into(),
        "--quit-on-stdin-close".into(),
        "-o".into(),
        "json".into(),
    ];
    for origin in origins {
        arguments.push("--allow-origin".into());
        arguments.push((*origin).into());
    }
    if let Some(edge_port) = edge_port {
        arguments.push("--edge-port".into());
        arguments.push(edge_port.to_string().into());
    }
    arguments
}

/// Reads the first line the server wrote: its announcement, or its refusal.
pub fn read_first_line(line: &str) -> Result<FirstLine, String> {
    let body: serde_json::Value = serde_json::from_str(line.trim())
        .map_err(|_| format!("The local server's first line is not JSON: {}", line.trim()))?;
    if let Some(error) = body.get("error") {
        let text = |name: &str| error.get(name).and_then(serde_json::Value::as_str).map(str::to_owned);
        return match (text("code"), text("message")) {
            (Some(code), Some(message)) => Ok(FirstLine::Refused(Refusal { code, message })),
            _ => Err(format!("The local server's refusal has no code and message: {}", line.trim())),
        };
    }
    read_local_stack_line(line).map(FirstLine::Announced).ok_or_else(|| {
        format!("The local server announced an address or sign-in code Studio does not accept: {}", line.trim())
    })
}

/// The one sentence the editor shows for a server that stays unavailable.
pub fn unavailable(refusal: &Refusal) -> String {
    match refusal.remediation() {
        Some(remediation) => format!("{} {remediation}", refusal.message),
        None => refusal.message.clone(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn announcement() -> String {
        // A code names the address it is redeemed at, as `read_local_stack_line` checks.
        use base64::engine::general_purpose::URL_SAFE_NO_PAD;
        use base64::Engine;
        let body = serde_json::json!({ "address": "http://127.0.0.1:7600", "secret": "s" });
        let code = format!("tsc_{}", URL_SAFE_NO_PAD.encode(body.to_string()));
        serde_json::json!({ "studio": "http://127.0.0.1:7600/", "edge": "http://localhost:7700", "signIn": code, "version": "1" })
            .to_string()
    }

    #[test]
    fn the_command_line_quits_on_stdin_close_and_names_its_root() {
        let arguments = server_arguments(7600, None, Path::new("/data/local"), &["http://localhost:5173"]);
        let text: Vec<String> = arguments.iter().map(|argument| argument.to_string_lossy().into_owned()).collect();
        assert_eq!(
            text,
            ["--port", "7600", "--state-dir", "/data/local", "--no-open", "--quit-on-stdin-close", "-o", "json", "--allow-origin", "http://localhost:5173"]
        );
    }

    #[test]
    fn a_moved_edge_port_ends_the_command_line() {
        let text: Vec<String> =
            server_arguments(7600, Some(41000), Path::new("/d"), &[]).iter().map(|argument| argument.to_string_lossy().into_owned()).collect();
        assert_eq!(text[text.len() - 2..], ["--edge-port", "41000"]);
    }

    #[test]
    fn a_held_port_is_told_from_a_held_edge_by_the_flag_the_server_names() {
        let line = |message: &str| format!(r#"{{"error":{{"code":"port_in_use","message":"{message}"}}}}"#);
        let Ok(FirstLine::Refused(port)) = read_first_line(&line("127.0.0.1:7600 is held. Quit it, or start with --port <n>; keep it.")) else { panic!() };
        let Ok(FirstLine::Refused(edge)) = read_first_line(&line("127.0.0.1:7700 is held. Quit it, or start with --edge-port <n>; keep it.")) else { panic!() };
        assert_eq!([port.holds_port(), port.holds_edge()], [true, false]);
        assert_eq!([edge.holds_port(), edge.holds_edge()], [false, true]);
    }

    #[test]
    fn the_first_line_is_an_announcement_or_a_refusal() {
        assert!(matches!(read_first_line(&announcement()), Ok(FirstLine::Announced(stack)) if stack.address == "http://127.0.0.1:7600"));
        let refusal = r#"{"error":{"code":"root_in_use","message":"/r is held by another telo-studio-server."}}"#;
        let Ok(FirstLine::Refused(refusal)) = read_first_line(refusal) else { panic!() };
        assert!(refusal.holds_root() && !refusal.holds_port());
        assert_eq!(
            unavailable(&refusal),
            "/r is held by another telo-studio-server. Quit the other Telo Studio window, or the telo-studio-server started with this state directory."
        );
        assert!(read_first_line("listening").is_err());
        assert!(read_first_line(r#"{"error":{"code":"x"}}"#).is_err());
        let elsewhere = serde_json::json!({ "studio": "https://example.com/", "signIn": "tsc_x" }).to_string();
        assert!(read_first_line(&elsewhere).is_err());
    }
}
