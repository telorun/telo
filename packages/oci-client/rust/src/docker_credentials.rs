//! Credentials from the ambient Docker credential chain. Twins
//! `../../nodejs/src/docker-credentials.ts`.

use std::env;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use serde_json::Value;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DockerCredential {
    pub username: String,
    pub password: String,
}

impl DockerCredential {
    pub(crate) fn basic_authorization(&self) -> String {
        format!("Basic {}", STANDARD.encode(format!("{}:{}", self.username, self.password)))
    }
}

/// Credentials for a registry host, or `None` for anonymous access.
pub type RegistryCredentials = Box<dyn Fn(&str) -> Option<DockerCredential>>;

/// The process's Docker configuration: the directory `DOCKER_CONFIG` names, else
/// `~/.docker`.
pub fn docker_credentials(host: &str) -> Option<DockerCredential> {
    credentials_in(&config_dir()?, host)
}

fn config_dir() -> Option<PathBuf> {
    if let Some(named) = env::var("DOCKER_CONFIG").ok().filter(|dir| !dir.trim().is_empty()) {
        return Some(PathBuf::from(named.trim()));
    }
    let home = if cfg!(windows) { env::var_os("USERPROFILE") } else { env::var_os("HOME") };
    home.map(|home| Path::new(&home).join(".docker"))
}

/// A per-registry credential helper, the global credential store, then the inline
/// `auths` entry (base64 `user:password` or explicit fields).
fn credentials_in(config_dir: &Path, host: &str) -> Option<DockerCredential> {
    // No config, an unreadable one or a malformed one is anonymous access.
    let config: Value = serde_json::from_slice(&std::fs::read(config_dir.join("config.json")).ok()?).ok()?;
    let text = |value: Option<&Value>| value.and_then(Value::as_str).filter(|text| !text.is_empty()).map(str::to_string);

    if let Some(helper) = text(config.get("credHelpers").and_then(|helpers| helpers.get(host))) {
        return run_credential_helper(&helper, host);
    }
    if let Some(store) = text(config.get("credsStore")) {
        return run_credential_helper(&store, host);
    }
    let entry = config.get("auths")?.get(host)?;
    let encoded = text(entry.get("auth")).and_then(|auth| STANDARD.decode(auth).ok());
    if let Some(decoded) = encoded.and_then(|bytes| String::from_utf8(bytes).ok()) {
        if let Some((username, password)) = decoded.split_once(':').filter(|(username, _)| !username.is_empty()) {
            return Some(DockerCredential { username: username.to_string(), password: password.to_string() });
        }
    }
    Some(DockerCredential { username: text(entry.get("username"))?, password: text(entry.get("password"))? })
}

/// Run `docker-credential-<helper> get` with `host` on stdin, per the Docker
/// credential-helper protocol. A helper that is missing or refuses is anonymous access.
fn run_credential_helper(helper: &str, host: &str) -> Option<DockerCredential> {
    let mut child = Command::new(format!("docker-credential-{helper}"))
        .arg("get")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let written = child.stdin.take().map(|mut stdin| stdin.write_all(host.as_bytes()));
    let output = child.wait_with_output().ok()?;
    if !output.status.success() || !matches!(written, Some(Ok(()))) {
        return None;
    }
    let answer: Value = serde_json::from_slice(&output.stdout).ok()?;
    let field = |name: &str| answer.get(name).and_then(Value::as_str).filter(|text| !text.is_empty()).map(str::to_string);
    Some(DockerCredential { username: field("Username")?, password: field("Secret")? })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_entry_of_the_host_asked_and_none_of_another() {
        let dir = tempfile::tempdir().unwrap();
        let config = serde_json::json!({ "auths": {
            "mirror.example:5000": { "auth": STANDARD.encode("ada:p:w") },
            "explicit.example": { "username": "bob", "password": "pw" },
        } });
        std::fs::write(dir.path().join("config.json"), config.to_string()).unwrap();
        let credential = |username: &str, password: &str| {
            Some(DockerCredential { username: username.to_string(), password: password.to_string() })
        };
        assert_eq!(credentials_in(dir.path(), "mirror.example:5000"), credential("ada", "p:w"));
        assert_eq!(credentials_in(dir.path(), "explicit.example"), credential("bob", "pw"));
        assert_eq!(credentials_in(dir.path(), "mirror.example"), None);
    }
}
