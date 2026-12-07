//! The root: the one per-user directory everything of `telo-studio-server` is kept in, and the lock one running
//! server holds on it. No Node twin.
//!
//! - `server.lock` — held while a server runs from the root;
//! - `server.json` — the addresses the last start announced, kept after it quits;
//! - `server.log` (and `server.log.1`) — what the stack logs;
//! - `programs/<sha256>/` — what the executable bundles, laid down by its digest;
//! - `control-plane/` and `agent/` — their state.

use std::fs::{File, OpenOptions, TryLockError};
use std::io;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::refusal::Refusal;

pub const NAME: &str = "telo-studio-server";

/// The per-user directory of this platform: `$XDG_DATA_HOME/telo-studio-server` (else `~/.local/share/…`) on
/// Linux, `~/Library/Application Support/telo-studio-server` on macOS, `%LOCALAPPDATA%\telo-studio-server` on
/// Windows.
pub fn default_root(variable: impl Fn(&str) -> Option<String>) -> Result<PathBuf, Refusal> {
    let absolute = |name: &str| variable(name).map(PathBuf::from).filter(|path| path.is_absolute());
    let missing = |names: &str| Refusal::other(format!("{names} names no directory of yours: start with --state-dir <directory>"));
    if cfg!(windows) {
        return absolute("LOCALAPPDATA").map(|data| data.join(NAME)).ok_or_else(|| missing("LOCALAPPDATA"));
    }
    if cfg!(target_os = "macos") {
        let home = absolute("HOME").ok_or_else(|| missing("HOME"))?;
        return Ok(home.join("Library").join("Application Support").join(NAME));
    }
    match absolute("XDG_DATA_HOME") {
        Some(data) => Ok(data.join(NAME)),
        None => Ok(absolute("HOME").ok_or_else(|| missing("Neither XDG_DATA_HOME nor HOME"))?.join(".local").join("share").join(NAME)),
    }
}

/// A root, and what is kept in it.
#[derive(Debug, Clone)]
pub struct Root(PathBuf);

impl Root {
    pub fn at(path: PathBuf) -> Self {
        Self(path)
    }

    pub fn path(&self) -> &Path {
        &self.0
    }

    pub fn control_plane(&self) -> PathBuf {
        self.0.join("control-plane")
    }

    pub fn agent(&self) -> PathBuf {
        self.0.join("agent")
    }

    pub fn programs(&self) -> PathBuf {
        self.0.join("programs")
    }

    pub fn log(&self) -> PathBuf {
        self.0.join("server.log")
    }

    fn started(&self) -> PathBuf {
        self.0.join("server.json")
    }

    /// Makes it where it is not there.
    pub fn make(&self) -> Result<(), Refusal> {
        std::fs::create_dir_all(&self.0)
            .map_err(|error| Refusal::other(format!("{} cannot be made: {error}", self.0.display())))
    }

    /// The lock of the one server that runs from it; `None` while another holds it.
    pub fn lock(&self) -> Result<Option<Lock>, Refusal> {
        let path = self.0.join("server.lock");
        let failed = |error: io::Error| Refusal::other(format!("{} cannot be locked: {error}", path.display()));
        let file = OpenOptions::new().create(true).truncate(false).write(true).open(&path).map_err(failed)?;
        match file.try_lock() {
            Ok(()) => Ok(Some(Lock(file))),
            Err(TryLockError::WouldBlock) => Ok(None),
            Err(TryLockError::Error(error)) => Err(failed(error)),
        }
    }

    /// What the last start announced; `None` before the first.
    pub fn last_started(&self) -> Result<Option<Started>, Refusal> {
        let path = self.started();
        match std::fs::read(&path) {
            Ok(bytes) => serde_json::from_slice(&bytes)
                .map(Some)
                .map_err(|error| Refusal::other(format!("{} does not read: {error}", path.display()))),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(Refusal::other(format!("{} cannot be read: {error}", path.display()))),
        }
    }

    /// Keeps what this start announces, through a temporary file and one rename.
    pub fn keep_started(&self, started: &Started) -> Result<(), Refusal> {
        let path = self.started();
        let temporary = self.0.join("server.json.part");
        let failed = |error: io::Error| Refusal::other(format!("{} cannot be written: {error}", path.display()));
        let text = serde_json::to_vec_pretty(started).map_err(|error| Refusal::other(error.to_string()))?;
        std::fs::write(&temporary, text).map_err(failed)?;
        std::fs::rename(&temporary, &path).map_err(failed)
    }
}

/// Held while a server runs from the root; let go as it is dropped, or as the process ends however it ends.
pub struct Lock(#[allow(dead_code)] File);

/// The addresses a start announced.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Started {
    /// The control plane's address, which every token of it names: `http://127.0.0.1:<port>`.
    pub address: String,
    /// `http://localhost:<edge port>`.
    pub edge: String,
    pub version: String,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_per_user_directory_is_the_platform_s() {
        let of = |variables: &[(&str, &str)]| {
            default_root(|name| variables.iter().find(|(known, _)| *known == name).map(|(_, value)| (*value).to_owned()))
        };
        if cfg!(windows) {
            assert_eq!(of(&[("LOCALAPPDATA", r"C:\Users\ana\AppData\Local")]).unwrap(), PathBuf::from(r"C:\Users\ana\AppData\Local\telo-studio-server"));
        } else if cfg!(target_os = "macos") {
            assert_eq!(of(&[("HOME", "/Users/ana")]).unwrap(), PathBuf::from("/Users/ana/Library/Application Support/telo-studio-server"));
        } else {
            assert_eq!(of(&[("HOME", "/home/ana")]).unwrap(), PathBuf::from("/home/ana/.local/share/telo-studio-server"));
            let data = [("HOME", "/home/ana"), ("XDG_DATA_HOME", "/data")];
            assert_eq!(of(&data).unwrap(), PathBuf::from("/data/telo-studio-server"));
            // A relative one is no directory of the user's, as the specification says.
            let relative = [("HOME", "/home/ana"), ("XDG_DATA_HOME", "data")];
            assert_eq!(of(&relative).unwrap(), PathBuf::from("/home/ana/.local/share/telo-studio-server"));
        }
        assert!(of(&[]).is_err());
    }

    #[test]
    fn one_server_holds_a_root() {
        let directory = tempfile::tempdir().unwrap();
        let root = Root::at(directory.path().to_owned());
        let held = root.lock().unwrap().expect("the first takes it");
        assert!(root.lock().unwrap().is_none());
        drop(held);
        assert!(root.lock().unwrap().is_some());
    }
}
