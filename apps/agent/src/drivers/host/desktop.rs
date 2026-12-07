//! Whether this computer has a graphical session for a desktop app's windows, judged once as the driver opens:
//! every child inherits this process's session, so the server's own is what an app's windows open in. Linux (and
//! any other Unix but macOS) has one where `DISPLAY` or `WAYLAND_DISPLAY` is set; macOS where this process runs in
//! the user's Aqua session (`launchctl managername`); Windows where it runs in an interactive session, which
//! names itself in `SESSIONNAME` (a service's has none). No Node twin.

use tokio::io::AsyncReadExt;

use crate::platform::containment::{Input, Owner};

/// The graphical session this computer's desktop apps open their windows in, or why there is none.
pub async fn graphical(owner: &Owner) -> Result<String, String> {
    let manager = match std::env::consts::OS {
        "macos" => launchd_session(owner).await,
        _ => None,
    };
    judged(std::env::consts::OS, |name| std::env::var(name).ok(), manager.as_deref())
}

/// What launchd calls the session this process runs in (`Aqua` for the user's graphical one).
async fn launchd_session(owner: &Owner) -> Option<String> {
    let mut command = std::process::Command::new("launchctl");
    command.arg("managername").stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::null());
    let mut child = owner.spawn(command, Input::Null).ok()?;
    let mut said = String::new();
    child.take_stdout()?.read_to_string(&mut said).await.ok()?;
    child.wait().await.ok().filter(|exit| exit.status.success())?;
    Some(said.trim().to_owned())
}

/// The rule, by the platform, what the environment says, and launchd's session where it was asked.
fn judged(os: &str, variable: impl Fn(&str) -> Option<String>, manager: Option<&str>) -> Result<String, String> {
    let set = |name: &str| variable(name).filter(|value| !value.is_empty());
    match os {
        "macos" => match manager {
            Some("Aqua") => Ok("the user's graphical session".to_owned()),
            Some(other) => Err(format!(
                "telo-studio-server runs in launchd's {other} session, not the user's graphical one: start it from the desktop"
            )),
            None => Err("launchd does not say which session telo-studio-server runs in".to_owned()),
        },
        "windows" => match set("SESSIONNAME") {
            Some(session) => Ok(format!("the user's interactive session ({session})")),
            None => Err("telo-studio-server runs outside an interactive session, as a service does".to_owned()),
        },
        _ => match (set("WAYLAND_DISPLAY"), set("DISPLAY")) {
            (Some(display), _) => Ok(format!("the graphical session of Wayland display {display}")),
            (None, Some(display)) => Ok(format!("the graphical session of display {display}")),
            (None, None) => Err(
                "this computer has no graphical session where telo-studio-server runs: neither DISPLAY nor \
                 WAYLAND_DISPLAY is set"
                    .to_owned(),
            ),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::judged;

    #[test]
    fn a_graphical_session_is_a_display_on_linux_aqua_on_macos_and_an_interactive_session_on_windows() {
        let with = |pairs: &'static [(&'static str, &'static str)]| {
            move |name: &str| pairs.iter().find(|(of, _)| *of == name).map(|(_, value)| (*value).to_owned())
        };
        assert!(judged("linux", with(&[("WAYLAND_DISPLAY", "wayland-0")]), None).unwrap().contains("wayland-0"));
        assert!(judged("linux", with(&[("DISPLAY", ":0")]), None).unwrap().contains(":0"));
        let none = judged("linux", with(&[("DISPLAY", "")]), None).unwrap_err();
        assert!(none.contains("neither DISPLAY nor WAYLAND_DISPLAY"), "{none}");
        assert!(judged("macos", with(&[]), Some("Aqua")).is_ok());
        assert!(judged("macos", with(&[("DISPLAY", ":0")]), Some("Background")).unwrap_err().contains("Background"));
        assert!(judged("windows", with(&[("SESSIONNAME", "Console")]), None).unwrap().contains("Console"));
        assert!(judged("windows", with(&[]), None).is_err());
    }
}
