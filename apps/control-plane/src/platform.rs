//! The platform seam: what only Unix gives (file modes, flock, a symlink that is replaced in one rename)
//! behind one interface, with a portable form where Windows has no such thing. The rest of the crate
//! builds and behaves the same on Linux, macOS and Windows. No Node twin.
//!
//! Windows holds no mode bits: a file made there has the access control list its directory gives it, and
//! the modes asked for here are not applied. Where Windows needs a privilege Unix does not (a symbolic
//! link), the seam says so in its refusal rather than falling back to something else.

use std::fs::{DirBuilder, File, OpenOptions};
use std::io;
use std::path::Path;

#[cfg(unix)]
mod system {
    use super::*;
    use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};

    use rustix::fs::{flock, FlockOperation};
    use rustix::io::Errno;

    pub fn with_mode(options: &mut OpenOptions, mode: u32) -> &mut OpenOptions {
        options.mode(mode)
    }

    pub fn set_mode(path: &Path, mode: u32) -> io::Result<()> {
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode))
    }

    pub fn private_directory(path: &Path) -> io::Result<()> {
        DirBuilder::new().recursive(true).mode(0o700).create(path)
    }

    pub fn try_lock_exclusive(file: &File) -> io::Result<bool> {
        match flock(file, FlockOperation::NonBlockingLockExclusive) {
            Ok(()) => Ok(true),
            Err(Errno::WOULDBLOCK) => Ok(false),
            Err(error) => Err(error.into()),
        }
    }

    pub fn sync_path(path: &Path) -> io::Result<()> {
        File::open(path)?.sync_all()
    }

    pub fn replace_with_link(target: &Path, link: &Path, temporary: &Path) -> io::Result<()> {
        std::os::unix::fs::symlink(target, temporary)?;
        std::fs::rename(temporary, link)
    }
}

#[cfg(windows)]
mod system {
    use super::*;

    pub fn with_mode(options: &mut OpenOptions, _mode: u32) -> &mut OpenOptions {
        options
    }

    pub fn set_mode(_path: &Path, _mode: u32) -> io::Result<()> {
        Ok(())
    }

    pub fn private_directory(path: &Path) -> io::Result<()> {
        DirBuilder::new().recursive(true).create(path)
    }

    /// `LockFileEx` with an exclusive, fail-immediately lock, through the standard library.
    pub fn try_lock_exclusive(file: &File) -> io::Result<bool> {
        match file.try_lock() {
            Ok(()) => Ok(true),
            Err(std::fs::TryLockError::WouldBlock) => Ok(false),
            Err(std::fs::TryLockError::Error(error)) => Err(error),
        }
    }

    /// `FlushFileBuffers` needs write access to the handle.
    pub fn sync_path(path: &Path) -> io::Result<()> {
        OpenOptions::new().write(true).open(path)?.sync_all()
    }

    /// A directory symbolic link needs the privilege Windows asks for one (administrator, or developer mode).
    /// Replacing is a remove and a rename: a reader may find no link between the two.
    pub fn replace_with_link(target: &Path, link: &Path, temporary: &Path) -> io::Result<()> {
        std::os::windows::fs::symlink_dir(target, temporary)?;
        let renamed = std::fs::rename(temporary, link);
        if renamed.is_ok() {
            return Ok(());
        }
        std::fs::remove_dir(link)?;
        std::fs::rename(temporary, link)
    }
}

/// Asks that a file made by `options` have `mode` (Unix; Windows holds none).
pub fn with_mode(options: &mut OpenOptions, mode: u32) -> &mut OpenOptions {
    system::with_mode(options, mode)
}

/// Makes a new file, for this process's user alone where the platform has modes, and fails if it is there.
pub fn create_new(path: &Path, mode: u32) -> io::Result<File> {
    with_mode(OpenOptions::new().write(true).create_new(true), mode).open(path)
}

/// Sets the mode of an existing path (Unix; a no-op on Windows).
pub fn set_mode(path: &Path, mode: u32) -> io::Result<()> {
    system::set_mode(path, mode)
}

/// Makes a directory, and those above it, for this process's user alone where the platform has modes.
pub fn private_directory(path: &Path) -> io::Result<()> {
    system::private_directory(path)
}

/// Takes an exclusive lock on `file` without waiting: `false` when another holds it. Released when the file
/// is closed, however the process ends.
pub fn try_lock_exclusive(file: &File) -> io::Result<bool> {
    system::try_lock_exclusive(file)
}

/// Flushes the file at `path` to the disk.
pub fn sync_path(path: &Path) -> io::Result<()> {
    system::sync_path(path)
}

/// Makes `link` a symbolic link to `target`, replacing what is there: one rename on Unix, a remove and a
/// rename on Windows. `temporary` is a name beside `link` that nothing uses.
pub fn replace_with_link(target: &Path, link: &Path, temporary: &Path) -> io::Result<()> {
    system::replace_with_link(target, link, temporary).inspect_err(|_| {
        let _ = std::fs::remove_file(temporary);
        #[cfg(windows)]
        let _ = std::fs::remove_dir(temporary);
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_second_lock_is_refused_until_the_first_is_closed() {
        let directory = tempfile::tempdir().unwrap();
        let file = directory.path().join("lock");
        let first = OpenOptions::new().write(true).create(true).truncate(false).open(&file).unwrap();
        assert!(try_lock_exclusive(&first).unwrap());
        let second = OpenOptions::new().write(true).open(&file).unwrap();
        assert!(!try_lock_exclusive(&second).unwrap());
        drop(first);
        assert!(try_lock_exclusive(&second).unwrap());
    }

    #[test]
    fn a_new_file_is_never_made_over_another() {
        let directory = tempfile::tempdir().unwrap();
        let file = directory.path().join("made");
        create_new(&file, 0o600).unwrap();
        assert_eq!(create_new(&file, 0o600).unwrap_err().kind(), io::ErrorKind::AlreadyExists);
    }

    #[cfg(unix)]
    #[test]
    fn modes_are_those_asked_for() {
        use std::os::unix::fs::PermissionsExt;
        let directory = tempfile::tempdir().unwrap();
        let file = directory.path().join("made");
        create_new(&file, 0o600).unwrap();
        assert_eq!(std::fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);
        set_mode(&file, 0o640).unwrap();
        assert_eq!(std::fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o640);
        let nested = directory.path().join("a/b");
        private_directory(&nested).unwrap();
        assert_eq!(std::fs::metadata(&nested).unwrap().permissions().mode() & 0o777, 0o700);
    }

    #[test]
    fn a_link_replaces_the_one_before() {
        let directory = tempfile::tempdir().unwrap();
        let (first, second) = (directory.path().join("one"), directory.path().join("two"));
        std::fs::create_dir(&first).unwrap();
        std::fs::create_dir(&second).unwrap();
        let link = directory.path().join("current");
        let temporary = directory.path().join(".current-x");
        replace_with_link(Path::new("one"), &link, &temporary).unwrap();
        replace_with_link(Path::new("two"), &link, &temporary).unwrap();
        assert_eq!(std::fs::read_link(&link).unwrap(), Path::new("two"));
        assert!(!temporary.exists());
    }
}
