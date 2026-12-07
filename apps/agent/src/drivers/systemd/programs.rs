//! The proxy and the ACME client a systemd machine runs, each the release archive this program pins by its
//! SHA-256 (`upstream-archives.json`): fetched from the control plane's download route, held to that hash
//! before anything of it is opened, and its one executable kept under the hash. What `install.sh` left at
//! `/usr/local/lib/telo-agent` is not read: nothing of it can be held to a hash once unpacked. No Node twin.

use std::collections::BTreeSet;
use std::io;
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};

use aws_lc_rs::digest::{Context, SHA256};
use flate2::read::GzDecoder;
use tokio::io::AsyncWriteExt;
use tokio::sync::Mutex;

use crate::machine::runtimes::executable;
use crate::bounds::UPSTREAM_ARCHIVE_BYTES;
use crate::control_plane::CallError;
use crate::driver::Session;
use crate::files::{blocking, private_directory, remove_file, remove_tree};
use crate::machine::caddy::host::{Upstream, CLIENT_ROLE, PROXY_ROLE};
use crate::machine::closures::MaterialError;
use crate::machine::instances::EngineError;
use crate::upstream_archives::{archive_of, ArchiveFile};

pub struct Programs {
    directory: PathBuf,
    architecture: String,
    /// One at a time.
    turn: Mutex<()>,
}

/// What the executable is called in its archive.
fn executable_of(which: Upstream) -> &'static str {
    match which {
        Upstream::Proxy => "caddy",
        Upstream::AcmeClient => "lego",
    }
}

fn from_call(file: &str, error: CallError) -> MaterialError {
    match error {
        CallError::Refused { status, detail, .. } if status < 500 && status != 429 => {
            MaterialError::Refused(format!("the control plane refused {file}: {detail}"))
        }
        other => MaterialError::Unavailable(other.to_string()),
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

impl Programs {
    pub fn new(directory: PathBuf, architecture: &str) -> Self {
        Self { directory, architecture: architecture.to_owned(), turn: Mutex::default() }
    }

    fn pinned(&self, which: Upstream) -> Result<ArchiveFile, MaterialError> {
        archive_of(which.role(), &self.architecture).map_err(MaterialError::Unsupported)
    }

    /// Where the executable is once it is had.
    fn at(&self, which: Upstream, file: &ArchiveFile) -> PathBuf {
        self.directory.join(&file.sha256).join(executable_of(which))
    }

    /// Has the executable, and answers where it is.
    pub async fn load(&self, session: &Session, which: Upstream) -> Result<String, MaterialError> {
        let file = self.pinned(which)?;
        let name = self.at(which, &file);
        let _turn = self.turn.lock().await;
        if name.is_file() {
            return Ok(name.display().to_string());
        }
        let fetching = self.directory.join(format!("{}.fetching", file.sha256));
        let done = self.fetch(session, which, &file, &fetching).await;
        let gone = fetching.clone();
        blocking(move || remove_tree(&gone)).await?;
        done?;
        Ok(name.display().to_string())
    }

    async fn fetch(&self, session: &Session, which: Upstream, file: &ArchiveFile, fetching: &Path) -> Result<(), MaterialError> {
        blocking({
            let (above, fetching) = (self.directory.clone(), fetching.to_owned());
            move || {
                private_directory(&above)?;
                remove_tree(&fetching)?;
                private_directory(&fetching)
            }
        })
        .await?;
        let mut body = session.control_plane.download(&file.name).await.map_err(|error| from_call(&file.name, error))?;
        let archive = fetching.join("archive.tar.gz");
        let opened = blocking({
            let archive = archive.clone();
            move || std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(archive)
        })
        .await?;
        let mut opened = tokio::fs::File::from_std(opened);
        let (mut context, mut had) = (Context::new(&SHA256), 0u64);
        while let Some(chunk) = body.chunk().await.map_err(|error| MaterialError::Unavailable(error.message))? {
            had += chunk.len() as u64;
            if had > UPSTREAM_ARCHIVE_BYTES {
                return Err(MaterialError::Refused(format!("{} is larger than any archive is taken", file.name)));
            }
            context.update(&chunk);
            opened.write_all(&chunk).await?;
        }
        opened.flush().await?;
        drop(opened);
        let found = hex(context.finish().as_ref());
        if found != file.sha256 {
            return Err(MaterialError::Refused(format!(
                "{} is sha256:{found}, and this release pins sha256:{}",
                file.name, file.sha256
            )));
        }
        let (into, name) = (self.directory.join(&file.sha256), executable_of(which));
        let (unpacked, listed) = (fetching.join("unpacked"), file.name.clone());
        blocking(move || {
            remove_tree(&into)?;
            std::fs::create_dir(&unpacked)?;
            let found = executable(&mut GzDecoder::new(std::fs::File::open(&archive)?), name, &unpacked.join(name))?;
            if !found {
                return Ok(Err(MaterialError::Refused(format!("{listed} holds no {name} executable"))));
            }
            remove_file(&archive)?;
            std::fs::rename(&unpacked, &into)?;
            Ok(Ok(()))
        })
        .await?
    }

    /// Removes every program but the pinned ones and those `named` (the text of the units) holds a path of.
    pub async fn retain(&self, named: &str) -> Result<(), EngineError> {
        let _turn = self.turn.lock().await;
        let mut keep: BTreeSet<String> = [PROXY_ROLE, CLIENT_ROLE]
            .iter()
            .filter_map(|role| archive_of(role, &self.architecture).ok())
            .map(|file| file.sha256)
            .collect();
        let directory = self.directory.clone();
        let prefix = format!("{}/", directory.display());
        keep.extend(named.match_indices(&prefix).filter_map(|(at, _)| {
            let rest = &named[at + prefix.len()..];
            rest.split('/').next().map(str::to_owned)
        }));
        let done = blocking(move || {
            let entries = match std::fs::read_dir(&directory) {
                Ok(entries) => entries,
                Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
                Err(error) => return Err(error),
            };
            for entry in entries {
                let path = entry?.path();
                if !path.file_name().and_then(|name| name.to_str()).is_some_and(|name| keep.contains(name)) {
                    remove_tree(&path)?;
                }
            }
            Ok(())
        });
        done.await.map_err(|error| EngineError::Unavailable(format!("a program cannot be removed: {error}")))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn the_pinned_programs_and_those_a_unit_names_are_kept_and_the_rest_removed() {
        let directory = tempfile::tempdir().unwrap();
        let programs = Programs::new(directory.path().to_owned(), "amd64");
        let pinned = archive_of(PROXY_ROLE, "amd64").unwrap().sha256;
        let named = "b".repeat(64);
        for name in [pinned.as_str(), named.as_str(), "old", "abc.fetching"] {
            std::fs::create_dir(directory.path().join(name)).unwrap();
        }
        let unit = format!("BindReadOnlyPaths={}/{named}/caddy:/caddy\n", directory.path().display());
        programs.retain(&unit).await.unwrap();
        let mut left: Vec<_> = std::fs::read_dir(directory.path()).unwrap().map(|entry| entry.unwrap().file_name()).collect();
        left.sort();
        let mut kept = vec![std::ffi::OsString::from(&pinned), std::ffi::OsString::from(&named)];
        kept.sort();
        assert_eq!(left, kept);
    }
}
