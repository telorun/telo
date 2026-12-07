//! What the proxy is given and what it keeps, below `proxy/` of the state directory. What it reads is its
//! user's to read and nobody's to write but the agent's. No Node twin.

use std::collections::BTreeSet;
use std::io;
use std::path::{Path, PathBuf};

use crate::files::{private_directory, read_bounded, remove_tree, write_private};
use crate::platform;

/// The user the proxy runs as, on every release: what it keeps is its own across all of them.
pub const PROXY_USER: u32 = 65_530;
const PLACED_BYTES: u64 = 4 * 1024 * 1024;

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// Who runs the proxy: its user, and the agent's group, so that the agent may configure it. An agent that
/// is not root can give files to nobody, and runs it as itself.
pub fn proxy_user() -> (u32, u32) {
    let (user, group) = (platform::effective_user(), platform::effective_group());
    (if user == 0 { PROXY_USER } else { user }, group)
}

#[derive(Debug, Clone)]
pub struct ProxyFiles {
    root: PathBuf,
}

impl ProxyFiles {
    pub fn new(state: &Path) -> Self {
        Self { root: state.join("proxy") }
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    /// Accounts and certificates it obtained.
    pub fn data(&self) -> PathBuf {
        self.root.join("data")
    }

    /// The configuration it resumes by itself.
    pub fn config(&self) -> PathBuf {
        self.root.join("config")
    }

    pub fn autosave(&self) -> PathBuf {
        self.config().join("caddy").join("autosave.json")
    }

    pub fn certificates(&self) -> PathBuf {
        self.root.join("certificates")
    }

    pub fn authority(&self) -> PathBuf {
        self.root.join("ca")
    }

    pub fn log(&self) -> PathBuf {
        self.root.join("log")
    }

    pub fn bootstrap(&self) -> PathBuf {
        self.root.join("bootstrap.json")
    }

    /// The directory of one generation's socket. Each has its own: one that ends removes its socket, and it
    /// must not be its successor's.
    pub fn run(&self, generation: &str) -> PathBuf {
        self.root.join("run").join(generation)
    }

    /// What the ACME client keeps.
    pub fn acme_client(&self) -> PathBuf {
        self.root.join("acme-client")
    }

    /// Which certificate each entry of the configuration had last.
    pub fn record(&self) -> PathBuf {
        self.root.join("certificates.json")
    }

    /// The session router's directory, which the proxy is given at its own path for the router's listener.
    pub fn router(&self) -> crate::machine::router::RouterFiles {
        crate::machine::router::RouterFiles(self.root.with_file_name("router"))
    }

    pub fn prepare(&self) -> io::Result<()> {
        private_directory(&self.root)?;
        // There before the proxy is given it, whether or not a router runs.
        self.router().prepare(None)?;
        for directory in [self.data(), self.config(), self.log()] {
            private_directory(&directory)?;
            self.hand_over(&directory, 0o700)?;
        }
        for directory in [self.certificates(), self.authority()] {
            private_directory(&directory)?;
            self.hand_over(&directory, 0o500)?;
        }
        Ok(())
    }

    pub fn prepare_run(&self, generation: &str) -> io::Result<()> {
        let directory = self.run(generation);
        private_directory(&directory)?;
        self.hand_over(&directory, 0o700)
    }

    fn hand_over(&self, path: &Path, mode: u32) -> io::Result<()> {
        let (user, group) = proxy_user();
        // Its owner alone, which the agent is not where it is root: root reads and writes it all the same.
        let mode = if user == platform::effective_user() { mode | 0o200 } else { mode };
        platform::set_mode(path, mode)?;
        platform::chown(path, user, group)
    }

    /// Puts a file where the proxy reads it, unless it is there as it is to be.
    pub fn place(&self, path: &Path, content: &[u8]) -> io::Result<()> {
        if read_bounded(path, PLACED_BYTES)?.as_deref() == Some(content) {
            return Ok(());
        }
        write_private(path, content)?;
        self.hand_over(path, 0o400)
    }

    /// The loopback port the proxy asks whose host a certificate is for, kept so its configuration names it again.
    pub fn ask_port(&self) -> PathBuf {
        self.root.join("ask.port")
    }

    /// Removes every certificate but those named.
    pub fn retain_certificates(&self, keep: &BTreeSet<String>) -> io::Result<()> {
        retain(&self.certificates(), keep)
    }

    /// Removes the files of every authority but those named, by their certificates' fingerprints.
    pub fn retain_authority(&self, fingerprints: &[String]) -> io::Result<()> {
        let files = |of: &String| [format!("{of}.crt"), format!("{of}.key"), format!("{of}.issuer.crt")];
        retain(&self.authority(), &fingerprints.iter().flat_map(files).collect())
    }

    /// Removes the sockets' directories of every generation but those named.
    pub fn retain_runs(&self, keep: &BTreeSet<String>) -> io::Result<()> {
        retain(&self.root.join("run"), keep)
    }
}

fn retain(directory: &Path, keep: &BTreeSet<String>) -> io::Result<()> {
    let entries = match std::fs::read_dir(directory) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        entries => entries?,
    };
    for entry in entries {
        let entry = entry?;
        if entry.file_name().to_str().is_some_and(|name| keep.contains(name)) {
            continue;
        }
        match entry.file_type()?.is_dir() {
            true => remove_tree(&entry.path())?,
            false => std::fs::remove_file(entry.path())?,
        }
    }
    Ok(())
}
