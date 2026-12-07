//! What an agent installed under the name it had before it was called the agent still holds: its state
//! directory, its configuration file and its variables. Its successor inherits the container, so the mounts and
//! the environment stay as they were, and these are where it looks for them when the new names are not there.
//! No Node twin.

use std::path::{Path, PathBuf};

use crate::agent::STATE;
use crate::config::CONFIG_FILE;

/// The state directory of an agent installed before.
pub const LEGACY_STATE: &str = "/var/lib/telo-deploy-agent";
/// The configuration file of an agent installed before.
pub const LEGACY_CONFIG_FILE: &str = "/etc/telo-deploy-agent/config.yaml";
/// What every variable of an agent installed before began with.
const LEGACY_PREFIX: &str = "TELO_DEPLOY_AGENT_";
const PREFIX: &str = "TELO_AGENT_";
/// What the packet filter's table and the engine's image names of an agent installed before were called.
pub const LEGACY_TABLE: &str = "telo-deploy-agent";
pub const LEGACY_IMAGE_REPOSITORY: &str = "telo-deploy-agent";

/// The value of `name` (`TELO_AGENT_…`), else of the variable it was called before.
pub fn variable(name: &str, read: impl Fn(&str) -> Option<String>) -> Option<String> {
    read(name).or_else(|| read(&format!("{LEGACY_PREFIX}{}", name.strip_prefix(PREFIX)?)))
}

/// The state directory: the one an agent installed before keeps its identity in, where that is what is
/// mounted, else [`STATE`].
pub fn state_directory(exists: impl Fn(&Path) -> bool) -> PathBuf {
    if !exists(Path::new(STATE)) && exists(Path::new(LEGACY_STATE)) {
        PathBuf::from(LEGACY_STATE)
    } else {
        PathBuf::from(STATE)
    }
}

/// The configuration file: [`CONFIG_FILE`], else the one of an agent installed before.
pub fn config_file(exists: impl Fn(&Path) -> bool) -> &'static str {
    if !exists(Path::new(CONFIG_FILE)) && exists(Path::new(LEGACY_CONFIG_FILE)) {
        LEGACY_CONFIG_FILE
    } else {
        CONFIG_FILE
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_an_agent_installed_before_holds_is_found_under_its_old_names() {
        let env = |held: &'static [(&'static str, &'static str)]| {
            move |name: &str| held.iter().find(|(key, _)| *key == name).map(|(_, value)| (*value).to_owned())
        };
        let old = env(&[("TELO_DEPLOY_AGENT_TOKEN_FILE", "/var/lib/telo-deploy-agent/enrollment-token")]);
        assert_eq!(variable("TELO_AGENT_TOKEN_FILE", old).as_deref(), Some("/var/lib/telo-deploy-agent/enrollment-token"));
        let both = env(&[("TELO_AGENT_CONFIG", "new"), ("TELO_DEPLOY_AGENT_CONFIG", "old")]);
        assert_eq!(variable("TELO_AGENT_CONFIG", both).as_deref(), Some("new"));
        assert_eq!(variable("TELO_AGENT_TOKEN", env(&[])), None);
        // Only the agent's own variables have an old name.
        assert_eq!(variable("SSL_CERT_FILE", env(&[("TELO_DEPLOY_AGENT_", "x")])), None);

        let only = |paths: &'static [&'static str]| move |path: &Path| paths.iter().any(|held| Path::new(held) == path);
        assert_eq!(state_directory(only(&[LEGACY_STATE])), Path::new(LEGACY_STATE));
        assert_eq!(state_directory(only(&[STATE, LEGACY_STATE])), Path::new(STATE));
        assert_eq!(state_directory(only(&[])), Path::new(STATE));
        assert_eq!(config_file(only(&[LEGACY_CONFIG_FILE])), LEGACY_CONFIG_FILE);
        assert_eq!(config_file(only(&[CONFIG_FILE, LEGACY_CONFIG_FILE])), CONFIG_FILE);
    }
}
