//! How an entry enters the shared `.telo/cache`, which several processes — kernels
//! of either language, their children, their checkers — fill at once with no lock
//! between them (`kernel/specs/runtime-seam.md` §9). Mirrors
//! `../../nodejs/src/cache-entries.ts`. Two classes:
//!
//! - a **content entry**, named by a digest of what it was built from, is built
//!   whole under a name of this process's own beside its final name and renamed
//!   into place; when another process published it first, that copy is kept and
//!   this one discarded;
//! - an **index entry** names what a moving name reached, one file per name,
//!   replaced whole by rename, the last writer winning.
//!
//! A temporary left by a process that ended mid-write is never read.

use std::collections::hash_map::RandomState;
use std::fs;
use std::hash::{BuildHasher, Hasher};
use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};

/// A name of this process's own beside `target`.
pub fn temporary_name(target: &Path) -> PathBuf {
    // A fresh `RandomState` is seeded apart from every other one, so two names
    // this process asks for never collide, and the pid keeps processes apart.
    let mut hasher = RandomState::new().build_hasher();
    hasher.write_u32(std::process::id());
    let mut name = target.as_os_str().to_owned();
    name.push(format!(".{}.{:08x}.tmp", std::process::id(), hasher.finish() as u32));
    PathBuf::from(name)
}

/// Whether a failed rename found the entry already published by another process.
fn published_meanwhile(err: &io::Error, target: &Path) -> bool {
    matches!(err.kind(), ErrorKind::AlreadyExists | ErrorKind::PermissionDenied | ErrorKind::DirectoryNotEmpty)
        && target.exists()
}

/// Publishes a content file.
pub fn publish_cache_file(target: &Path, content: &[u8]) -> io::Result<()> {
    let partial = temporary_name(target);
    let published = fs::write(&partial, content).and_then(|()| fs::rename(&partial, target));
    match published {
        Ok(()) => Ok(()),
        Err(err) => {
            remove_file_if_present(&partial)?;
            if published_meanwhile(&err, target) {
                Ok(())
            } else {
                Err(err)
            }
        }
    }
}

/// Publishes a content directory: `build` fills a directory of this process's
/// own, which is then renamed to `target`. A directory already at `target` is
/// kept and this copy discarded. Answers whether this call's copy is the one
/// that stands. A failing `build` publishes nothing. `io_error` words a failure of
/// the publication itself as the caller's error.
pub fn publish_cache_directory<E>(
    target: &Path,
    build: impl FnOnce(&Path) -> Result<(), E>,
    io_error: impl Fn(io::Error) -> E,
) -> Result<bool, E> {
    let partial = temporary_name(target);
    let built = fs::create_dir_all(&partial).map_err(&io_error).and_then(|()| build(&partial));
    if let Err(err) = built {
        remove_dir_if_present(&partial).map_err(&io_error)?;
        return Err(err);
    }
    match fs::rename(&partial, target) {
        Ok(()) => Ok(true),
        Err(err) => {
            remove_dir_if_present(&partial).map_err(&io_error)?;
            if published_meanwhile(&err, target) {
                Ok(false)
            } else {
                Err(io_error(err))
            }
        }
    }
}

/// Replaces an index entry whole, the last writer winning.
pub fn replace_index_file(target: &Path, content: &[u8]) -> io::Result<()> {
    let partial = temporary_name(target);
    let replaced = fs::write(&partial, content).and_then(|()| fs::rename(&partial, target));
    if let Err(err) = replaced {
        remove_file_if_present(&partial)?;
        return Err(err);
    }
    Ok(())
}

fn remove_file_if_present(path: &Path) -> io::Result<()> {
    match fs::remove_file(path) {
        Err(err) if err.kind() != ErrorKind::NotFound => Err(err),
        _ => Ok(()),
    }
}

fn remove_dir_if_present(path: &Path) -> io::Result<()> {
    match fs::remove_dir_all(path) {
        Err(err) if err.kind() != ErrorKind::NotFound => Err(err),
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The first copy published stands and a later one is discarded, leaving no
    /// temporary behind; a failed build publishes nothing.
    #[test]
    fn keeps_the_directory_already_in_place_and_publishes_nothing_for_a_failed_build() {
        let root = tempfile::tempdir().unwrap();
        let target = root.path().join("entry");
        let first = publish_cache_directory(&target, |dir| fs::write(dir.join("f"), "first"), |err| err).unwrap();
        let second = publish_cache_directory(&target, |dir| fs::write(dir.join("f"), "second"), |err| err).unwrap();
        assert_eq!((first, second), (true, false));
        assert_eq!(fs::read_to_string(target.join("f")).unwrap(), "first");

        let failed = root.path().join("failed");
        let err = publish_cache_directory(
            &failed,
            |dir| {
                fs::write(dir.join("f"), "half")?;
                Err(io::Error::other("build failed"))
            },
            |err| err,
        )
        .unwrap_err();
        assert_eq!(err.to_string(), "build failed");
        let mut names: Vec<_> = fs::read_dir(root.path()).unwrap().map(|e| e.unwrap().file_name()).collect();
        names.sort();
        assert_eq!(names, ["entry"]);
    }
}
