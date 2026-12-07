//! What a start says once everything answers: text for a person, or one JSON line for the desktop shell
//! (`-o json`). No Node twin.

use std::path::Path;

use telo_control_plane::bounds::{MINUTE, SIGN_IN_CODE_LIFE};

/// Where Studio and apps answer, and a single-use sign-in code.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Announcement {
    /// The control plane's address, `http://127.0.0.1:<port>`.
    pub address: String,
    /// `http://localhost:<edge port>`.
    pub edge: String,
    /// A `tsc_` code, good once.
    pub sign_in: String,
    pub version: String,
}

impl Announcement {
    /// `http://127.0.0.1:<port>/`.
    pub fn studio(&self) -> String {
        format!("{}/", self.address)
    }

    /// The page the code signs in at.
    pub fn sign_in_url(&self) -> String {
        format!("{}/sign-in?code={}", self.address, self.sign_in)
    }

    /// `{"studio","edge","signIn","version"}`, one line.
    pub fn json(&self) -> String {
        serde_json::json!({
            "studio": self.studio(),
            "edge": self.edge,
            "signIn": self.sign_in,
            "version": self.version,
        })
        .to_string()
    }

    /// The line naming Studio: the browser is opened signed in, or the page to sign in at is named.
    pub fn studio_line(&self, opening: bool) -> String {
        match opening {
            true => format!("Studio   {}   (opening your browser, signed in)", self.studio()),
            false => format!("Studio   {}   (sign in at {})", self.studio(), self.sign_in_url()),
        }
    }

    /// What a start prints. `executable` is the program to start it again with, and `state_dir` the root where it is
    /// not the per-user default, which the second start must be told again.
    pub fn text(&self, opening: bool, origins: &[String], executable: &Path, state_dir: Option<&Path>) -> String {
        let edge = self.edge.strip_prefix("http://localhost").unwrap_or(&self.edge);
        let mut text = format!("{}\nApps     http://<label>.localhost{edge}\n", self.studio_line(opening));
        for origin in origins {
            text.push_str(&format!("Also admitting {origin}.\n"));
        }
        let again = match state_dir {
            Some(root) => format!("\"{}\" --state-dir \"{}\"", executable.display(), root.display()),
            None => format!("\"{}\"", executable.display()),
        };
        text.push_str(&format!(
            "Deploy from a terminal:\n  telo auth login {}\nStart it again with the same command, or offline:\n  {again}\nQuit with Ctrl-C.\n",
            self.sign_in,
        ));
        text
    }
}

/// What `sign-in` prints.
pub fn sign_in_text(address: &str, code: &str) -> String {
    format!(
        "telo auth login {code}\nSingle use, valid {} minutes. Or open {address}/sign-in?code={code}\n",
        SIGN_IN_CODE_LIFE / MINUTE
    )
}

/// What `sign-in -o json` prints: `{"signIn","url"}`.
pub fn sign_in_json(address: &str, code: &str) -> String {
    serde_json::json!({ "signIn": code, "url": format!("{address}/sign-in?code={code}") }).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn announced() -> Announcement {
        Announcement {
            address: "http://127.0.0.1:7600".to_owned(),
            edge: "http://localhost:8700".to_owned(),
            sign_in: "tsc_abc".to_owned(),
            version: "0.1.0".to_owned(),
        }
    }

    #[test]
    fn the_json_line_is_what_the_desktop_shell_reads() {
        let line: serde_json::Value = serde_json::from_str(&announced().json()).unwrap();
        assert_eq!(
            line,
            serde_json::json!({ "studio": "http://127.0.0.1:7600/", "edge": "http://localhost:8700", "signIn": "tsc_abc", "version": "0.1.0" })
        );
    }

    #[test]
    fn the_text_names_studio_apps_the_admitted_origins_and_the_sign_in() {
        let text = announced().text(true, &["http://localhost:5173".to_owned()], Path::new("/r/bin/telo-studio-server"), None);
        assert_eq!(
            text,
            "Studio   http://127.0.0.1:7600/   (opening your browser, signed in)\n\
             Apps     http://<label>.localhost:8700\n\
             Also admitting http://localhost:5173.\n\
             Deploy from a terminal:\n  telo auth login tsc_abc\n\
             Start it again with the same command, or offline:\n  \"/r/bin/telo-studio-server\"\n\
             Quit with Ctrl-C.\n"
        );
        let moved = announced().text(false, &[], Path::new("/r/bin/telo-studio-server"), Some(Path::new("/r")));
        assert!(moved.contains("offline:\n  \"/r/bin/telo-studio-server\" --state-dir \"/r\"\n"), "{moved}");
        assert!(announced().studio_line(false).ends_with("(sign in at http://127.0.0.1:7600/sign-in?code=tsc_abc)"));
        assert_eq!(
            sign_in_text("http://127.0.0.1:7600", "tsc_x"),
            "telo auth login tsc_x\nSingle use, valid 15 minutes. Or open http://127.0.0.1:7600/sign-in?code=tsc_x\n"
        );
    }
}
