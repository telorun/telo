//! The volumes of a machine: a directory each, named by its id, so one that is moved to another need keeps
//! its files. No Node twin.

use std::io;
use std::path::{Path, PathBuf};

use super::tree::{give, reown_as};
use crate::files::{blocking, private_directory, remove_tree};

pub struct Volumes(PathBuf);

impl Volumes {
    pub fn new(state: &Path) -> Self {
        Self(state.join("volumes"))
    }

    /// Where a volume is. Its id is letters, digits and `_`, as the ledger holds it.
    pub fn path(&self, id: &str) -> PathBuf {
        self.0.join(id)
    }

    pub fn exists(&self, id: &str) -> bool {
        self.path(id).is_dir()
    }

    /// Makes a volume for `owner`, the user of the environment it belongs to. One that is there is left as it
    /// is.
    pub async fn ensure(&self, id: &str, owner: u32) -> io::Result<PathBuf> {
        let (above, path) = (self.0.clone(), self.path(id));
        blocking(move || {
            if path.is_dir() {
                return Ok(path);
            }
            private_directory(&above)?;
            // It has its name only once it is its user's.
            let beside = path.with_extension("new");
            remove_tree(&beside)?;
            crate::platform::make_directory(&beside, 0o750)?;
            crate::platform::set_mode(&beside, 0o750)?;
            give(&beside, owner)?;
            std::fs::rename(&beside, &path)?;
            Ok(path)
        })
        .await
    }

    /// Whether a volume is `owner`'s, its group included.
    pub async fn owned_by(&self, id: &str, owner: u32) -> io::Result<bool> {
        let path = self.path(id);
        blocking(move || {
            let found = std::fs::symlink_metadata(&path)?;
            Ok(crate::platform::owner_of(&found) == (owner, group_of(owner)))
        })
        .await
    }

    /// Whose a volume is.
    pub async fn owner(&self, id: &str) -> io::Result<u32> {
        let path = self.path(id);
        blocking(move || Ok(crate::platform::owner_of(&std::fs::symlink_metadata(&path)?).0)).await
    }

    /// Gives a volume whole to `owner`. Nothing may mount it meanwhile: the caller sees to that.
    pub async fn reown(&self, id: &str, owner: u32) -> io::Result<()> {
        let path = self.path(id);
        blocking(move || reown_as(&path, owner, group_of(owner))).await
    }

    /// Destroys a volume. Its name is gone at once, whatever is left of it meanwhile.
    pub async fn destroy(&self, id: &str) -> io::Result<()> {
        let path = self.path(id);
        blocking(move || {
            let going = path.with_extension("going");
            match std::fs::rename(&path, &going) {
                Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error),
                _ => {}
            }
            remove_tree(&going)
        })
        .await
    }

    /// Every volume there is, known or not.
    pub async fn ids(&self) -> io::Result<Vec<String>> {
        let above = self.0.clone();
        blocking(move || {
            let entries = match std::fs::read_dir(&above) {
                Ok(entries) => entries,
                Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
                Err(error) => return Err(error),
            };
            let mut ids = Vec::new();
            for entry in entries {
                let name = entry?.file_name().to_string_lossy().into_owned();
                if !name.contains('.') {
                    ids.push(name);
                }
            }
            Ok(ids)
        })
        .await
    }
}

/// The group a volume of `owner` has: the gid of the same number, but for the agent's own user, whose group is
/// the agent's own (a group of that number need not exist, and is not the agent's to make).
fn group_of(owner: u32) -> u32 {
    if owner == crate::platform::effective_user() { crate::platform::effective_group() } else { owner }
}
