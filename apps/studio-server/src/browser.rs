//! Opening the user's browser at a page: the platform's own opener, run apart from the stack's contained
//! children so the browser outlives the server. No Node twin.

use std::process::{Command, Stdio};

/// The opener of this platform and its arguments.
fn opener(url: &str) -> (&'static str, Vec<String>) {
    if cfg!(windows) {
        ("rundll32.exe", vec!["url.dll,FileProtocolHandler".to_owned(), url.to_owned()])
    } else if cfg!(target_os = "macos") {
        ("open", vec![url.to_owned()])
    } else {
        ("xdg-open", vec![url.to_owned()])
    }
}

/// Asks the platform to open `url`; `Err` says why it could not be asked. Its exit is waited for on a thread of its
/// own, so it leaves no zombie.
pub fn open(url: &str) -> Result<(), String> {
    let (program, arguments) = opener(url);
    let mut child = Command::new(program)
        .args(&arguments)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|error| format!("{program} cannot be run: {error}"))?;
    std::thread::spawn(move || {
        if let Ok(status) = child.wait() {
            if !status.success() {
                tracing::warn!(program, %status, "the browser opener failed");
            }
        }
    });
    Ok(())
}
