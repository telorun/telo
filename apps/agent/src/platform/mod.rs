//! The platform seam: what only Unix (or only Linux) gives behind one interface, with a portable form where
//! another platform has no such thing. The library builds and behaves the same on Linux, macOS and Windows;
//! nothing outside this directory names `std::os::unix`, `rustix` or a Windows API. No Node twin.
//!
//! - **Modes and owners.** Windows holds no mode bits and no user numbers: a file there has the access control
//!   list its directory gives it, the modes asked for are not applied, and every file is owned by user 0, which is
//!   also who this process is, so a volume is always already its environment's.
//! - **Links.** A symbolic link needs a privilege on Windows (administrator or developer mode); where it is
//!   missing the seam says so in its refusal, and a tree walked there holds no link: a reparse point of any kind
//!   is left out of it, and one in the way of a path is refused.
//! - **Space.** The free space of a filesystem is read where the platform answers through the standard library or
//!   rustix; Windows answers none, so a copy there is not held to a disk's room.
//! - **Directories** (`dirfs`): a directory opened and its entries reached by name, never through a link. Linux
//!   asks the kernel to keep every path beneath its root (`openat2`); macOS opens each component with
//!   `O_NOFOLLOW`; Windows looks at every component and refuses a reparse point, which leaves a window between
//!   the look and the use that the descriptors of Unix do not have.
//! - **Local sockets** (`local`): a Unix socket, and on Windows a loopback TCP port named by a file beside it.
//! - **Contained children** (`containment`): every child ends with this process, however it ends — a Job Object
//!   per child on Windows, a process group per child and a keeper process on Linux and macOS.

pub mod containment;
pub mod dirfs;
pub mod local;

use std::fs::{DirBuilder, File, OpenOptions};
use std::io;
use std::path::{Path, PathBuf};

#[cfg(unix)]
mod system {
    use super::*;
    use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt};

    use rustix::fs::{flock, FlockOperation};
    use rustix::io::Errno;

    pub fn with_mode(options: &mut OpenOptions, mode: u32) -> &mut OpenOptions {
        options.mode(mode)
    }

    pub fn set_mode(path: &Path, mode: u32) -> io::Result<()> {
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode))
    }

    pub fn set_file_mode(file: &File, mode: u32) -> io::Result<()> {
        file.set_permissions(std::fs::Permissions::from_mode(mode))
    }

    pub fn mode_of(metadata: &std::fs::Metadata) -> u32 {
        metadata.permissions().mode()
    }

    pub fn directory_with_mode(path: &Path, mode: u32, recursive: bool) -> io::Result<()> {
        DirBuilder::new().recursive(recursive).mode(mode).create(path)
    }

    pub fn no_follow(options: &mut OpenOptions) -> &mut OpenOptions {
        options.custom_flags(i32::try_from(rustix::fs::OFlags::NOFOLLOW.bits()).unwrap_or(0))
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

    pub fn sync_directory(path: &Path) -> io::Result<()> {
        File::open(path)?.sync_all()
    }

    pub fn replace_with_link(target: &Path, link: &Path, temporary: &Path) -> io::Result<()> {
        std::os::unix::fs::symlink(target, temporary)?;
        std::fs::rename(temporary, link)
    }

    pub fn symlink(target: &Path, link: &Path) -> io::Result<()> {
        std::os::unix::fs::symlink(target, link)
    }

    pub fn owner_of(metadata: &std::fs::Metadata) -> (u32, u32) {
        (metadata.uid(), metadata.gid())
    }

    pub fn effective_user() -> u32 {
        rustix::process::geteuid().as_raw()
    }

    pub fn effective_group() -> u32 {
        rustix::process::getegid().as_raw()
    }

    pub fn chown(path: &Path, user: u32, group: u32) -> io::Result<()> {
        let (user, group) = (rustix::fs::Uid::from_raw(user), rustix::fs::Gid::from_raw(group));
        rustix::fs::chownat(rustix::fs::CWD, path, Some(user), Some(group), rustix::fs::AtFlags::SYMLINK_NOFOLLOW)?;
        Ok(())
    }

    pub fn own_file(file: &File, user: u32, group: u32) -> io::Result<()> {
        let (user, group) = (rustix::fs::Uid::from_raw(user), rustix::fs::Gid::from_raw(group));
        Ok(rustix::fs::fchown(file, Some(user), Some(group))?)
    }

    pub fn write_all_at(file: &File, bytes: &[u8], at: u64) -> io::Result<()> {
        std::os::unix::fs::FileExt::write_all_at(file, bytes, at)
    }

    pub fn space(path: &Path) -> io::Result<Option<super::Space>> {
        let stat = rustix::fs::statvfs(path)?;
        let frsize = u64::from(stat.f_frsize);
        Ok(Some(super::Space { total: stat.f_blocks.saturating_mul(frsize), free: stat.f_bavail.saturating_mul(frsize) }))
    }

    #[cfg(target_os = "linux")]
    pub fn sync_tree(path: &Path) -> io::Result<()> {
        Ok(rustix::fs::syncfs(File::open(path)?)?)
    }

    /// Without `syncfs`, each file is flushed as it is closed (`finish_file`).
    #[cfg(not(target_os = "linux"))]
    pub fn sync_tree(_: &Path) -> io::Result<()> {
        Ok(())
    }

    #[cfg(target_os = "linux")]
    pub fn finish_file(_: &File) -> io::Result<()> {
        Ok(())
    }

    #[cfg(not(target_os = "linux"))]
    pub fn finish_file(file: &File) -> io::Result<()> {
        file.sync_all()
    }

    pub fn current_executable() -> io::Result<PathBuf> {
        #[cfg(target_os = "linux")]
        {
            // Still there to copy after the file was replaced, which `current_exe` would say with a suffix.
            Ok(PathBuf::from("/proc/self/exe"))
        }
        #[cfg(not(target_os = "linux"))]
        std::env::current_exe()
    }

    pub fn without_echo<T>(read: impl FnOnce() -> T) -> io::Result<T> {
        use rustix::termios::{tcgetattr, tcsetattr, LocalModes, OptionalActions};
        let stdin = std::io::stdin();
        let before = tcgetattr(&stdin)?;
        let mut silent = before.clone();
        silent.local_modes.remove(LocalModes::ECHO);
        tcsetattr(&stdin, OptionalActions::Flush, &silent)?;
        let read = read();
        tcsetattr(&stdin, OptionalActions::Flush, &before)?;
        Ok(read)
    }

    pub fn another_file(held: &std::fs::Metadata, at_path: &std::fs::Metadata) -> bool {
        (held.dev(), held.ino()) != (at_path.dev(), at_path.ino())
    }

    pub fn signal_of(status: &std::process::ExitStatus) -> Option<String> {
        use std::os::unix::process::ExitStatusExt;
        let number = status.signal()?;
        let name = match number {
            1 => "SIGHUP",
            2 => "SIGINT",
            3 => "SIGQUIT",
            6 => "SIGABRT",
            9 => "SIGKILL",
            11 => "SIGSEGV",
            13 => "SIGPIPE",
            15 => "SIGTERM",
            other => return Some(format!("SIG{other}")),
        };
        Some(name.to_owned())
    }
}

#[cfg(windows)]
mod system {
    use super::*;
    use std::os::windows::fs::OpenOptionsExt;

    use windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT;

    pub fn with_mode(options: &mut OpenOptions, _: u32) -> &mut OpenOptions {
        options
    }

    pub fn signal_of(_: &std::process::ExitStatus) -> Option<String> {
        None
    }

    /// The standard library names no file's identity here; a file appended to and replaced once it is long is
    /// another where the path's is shorter than the one held.
    pub fn another_file(held: &std::fs::Metadata, at_path: &std::fs::Metadata) -> bool {
        at_path.len() < held.len()
    }

    pub fn set_mode(_: &Path, _: u32) -> io::Result<()> {
        Ok(())
    }

    pub fn set_file_mode(_: &File, _: u32) -> io::Result<()> {
        Ok(())
    }

    /// What a file reads as: read-only ones lose their write bits.
    pub fn mode_of(metadata: &std::fs::Metadata) -> u32 {
        match (metadata.is_dir(), metadata.permissions().readonly()) {
            (true, _) => 0o755,
            (false, true) => 0o444,
            (false, false) => 0o644,
        }
    }

    pub fn directory_with_mode(path: &Path, _: u32, recursive: bool) -> io::Result<()> {
        DirBuilder::new().recursive(recursive).create(path)
    }

    pub fn no_follow(options: &mut OpenOptions) -> &mut OpenOptions {
        options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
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

    /// A directory cannot be flushed: NTFS journals the rename.
    pub fn sync_directory(_: &Path) -> io::Result<()> {
        Ok(())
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

    /// The kind of link follows what the target is, which it must be there to be known.
    pub fn symlink(target: &Path, link: &Path) -> io::Result<()> {
        let resolved = link.parent().map_or_else(|| target.to_owned(), |parent| parent.join(target));
        if resolved.is_dir() {
            std::os::windows::fs::symlink_dir(target, link)
        } else {
            std::os::windows::fs::symlink_file(target, link)
        }
    }

    pub fn owner_of(_: &std::fs::Metadata) -> (u32, u32) {
        (0, 0)
    }

    pub fn effective_user() -> u32 {
        0
    }

    pub fn effective_group() -> u32 {
        0
    }

    pub fn chown(_: &Path, _: u32, _: u32) -> io::Result<()> {
        Ok(())
    }

    pub fn own_file(_: &File, _: u32, _: u32) -> io::Result<()> {
        Ok(())
    }

    pub fn write_all_at(file: &File, mut bytes: &[u8], mut at: u64) -> io::Result<()> {
        use std::os::windows::fs::FileExt;
        while !bytes.is_empty() {
            let written = file.seek_write(bytes, at)?;
            if written == 0 {
                return Err(io::ErrorKind::WriteZero.into());
            }
            bytes = &bytes[written..];
            at += written as u64;
        }
        Ok(())
    }

    pub fn space(_: &Path) -> io::Result<Option<super::Space>> {
        Ok(None)
    }

    pub fn sync_tree(_: &Path) -> io::Result<()> {
        Ok(())
    }

    pub fn finish_file(file: &File) -> io::Result<()> {
        file.sync_all()
    }

    pub fn current_executable() -> io::Result<PathBuf> {
        std::env::current_exe()
    }

    pub fn without_echo<T>(_: impl FnOnce() -> T) -> io::Result<T> {
        Err(io::Error::new(
            io::ErrorKind::Unsupported,
            "the console of Windows is read with its echo on only: give the token with --token-file",
        ))
    }
}

/// What a filesystem holds, in bytes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Space {
    pub total: u64,
    pub free: u64,
}

/// Asks that a file made by `options` have `mode` (Unix; Windows holds none).
pub fn with_mode(options: &mut OpenOptions, mode: u32) -> &mut OpenOptions {
    system::with_mode(options, mode)
}

/// Makes a new file, for this process's user alone where the platform has modes, and fails if it is there.
pub fn create_new(path: &Path, mode: u32) -> io::Result<File> {
    with_mode(OpenOptions::new().write(true).create_new(true), mode).open(path)
}

/// Asks that what `options` opens is not followed where it is a link (a reparse point on Windows).
pub fn no_follow(options: &mut OpenOptions) -> &mut OpenOptions {
    system::no_follow(options)
}

/// Sets the mode of an existing path (Unix; a no-op on Windows).
pub fn set_mode(path: &Path, mode: u32) -> io::Result<()> {
    system::set_mode(path, mode)
}

/// Sets the mode of an open file (Unix; a no-op on Windows).
pub fn set_file_mode(file: &File, mode: u32) -> io::Result<()> {
    system::set_file_mode(file, mode)
}

/// The permission bits of a file or directory: Windows reads them as 0o755 for a directory and 0o644 or 0o444.
pub fn mode_of(metadata: &std::fs::Metadata) -> u32 {
    system::mode_of(metadata)
}

/// Makes a directory, and those above it, for this process's user alone where the platform has modes.
pub fn private_directory(path: &Path) -> io::Result<()> {
    system::directory_with_mode(path, 0o700, true)
}

/// Makes one directory, its parent there, with `mode` (the platform's own where it has none).
pub fn make_directory(path: &Path, mode: u32) -> io::Result<()> {
    system::directory_with_mode(path, mode, false)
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

/// Flushes a directory's entries to the disk (Windows journals them).
pub fn sync_directory(path: &Path) -> io::Result<()> {
    system::sync_directory(path)
}

/// Flushes a tree written below `path` to the disk: the filesystem on Linux; elsewhere each file was flushed as
/// it was closed ([`finish_file`]).
pub fn sync_tree(path: &Path) -> io::Result<()> {
    system::sync_tree(path)
}

/// What a file written into a tree needs when it is closed, where [`sync_tree`] cannot cover it.
pub fn finish_file(file: &File) -> io::Result<()> {
    system::finish_file(file)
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

/// Makes `link` a symbolic link to `target`, which is not there before.
pub fn symlink(target: &Path, link: &Path) -> io::Result<()> {
    system::symlink(target, link)
}

/// Who owns what a stat found: user and group (both 0 on Windows).
pub fn owner_of(metadata: &std::fs::Metadata) -> (u32, u32) {
    system::owner_of(metadata)
}

/// The user this process runs as (0 on Windows, where nothing is owned by another).
pub fn effective_user() -> u32 {
    system::effective_user()
}

/// The group this process runs as.
pub fn effective_group() -> u32 {
    system::effective_group()
}

/// Gives a path, a link itself and not what it leads to, to a user and a group (a no-op on Windows).
pub fn chown(path: &Path, user: u32, group: u32) -> io::Result<()> {
    system::chown(path, user, group)
}

/// Gives an open file to a user and a group (a no-op on Windows).
pub fn own_file(file: &File, user: u32, group: u32) -> io::Result<()> {
    system::own_file(file, user, group)
}

/// Writes all of `bytes` at `at`, whatever the file's own position.
pub fn write_all_at(file: &File, bytes: &[u8], at: u64) -> io::Result<()> {
    system::write_all_at(file, bytes, at)
}

/// The room of the filesystem `path` is on; `None` where the platform does not say (Windows).
pub fn space(path: &Path) -> io::Result<Option<Space>> {
    system::space(path)
}

/// The path this program's own file is read from.
pub fn current_executable() -> io::Result<PathBuf> {
    system::current_executable()
}

/// The signal a process ended by; `None` for one that exited, and on Windows, which has none.
pub fn signal_of(status: &std::process::ExitStatus) -> Option<String> {
    system::signal_of(status)
}

/// Whether a path names another file than the one held open, the held one having been renamed away: by identity
/// on Unix; on Windows, for a file only appended to and replaced once long, by the path's being shorter.
pub fn another_file(held: &std::fs::Metadata, at_path: &std::fs::Metadata) -> bool {
    system::another_file(held, at_path)
}

/// Runs `read` with the terminal's echo off, and puts it back. Windows refuses.
pub fn without_echo<T>(read: impl FnOnce() -> T) -> io::Result<T> {
    system::without_echo(read)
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
        let directory = tempfile::tempdir().unwrap();
        let file = directory.path().join("made");
        create_new(&file, 0o600).unwrap();
        assert_eq!(mode_of(&std::fs::metadata(&file).unwrap()) & 0o777, 0o600);
        set_mode(&file, 0o640).unwrap();
        assert_eq!(mode_of(&std::fs::metadata(&file).unwrap()) & 0o777, 0o640);
        let nested = directory.path().join("a/b");
        private_directory(&nested).unwrap();
        assert_eq!(mode_of(&std::fs::metadata(&nested).unwrap()) & 0o777, 0o700);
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

    #[test]
    fn data_is_written_where_asked_whatever_the_position() {
        let directory = tempfile::tempdir().unwrap();
        let file = OpenOptions::new().write(true).create(true).truncate(true).open(directory.path().join("f")).unwrap();
        write_all_at(&file, b"cd", 2).unwrap();
        write_all_at(&file, b"ab", 0).unwrap();
        assert_eq!(std::fs::read(directory.path().join("f")).unwrap(), b"abcd");
    }
}
