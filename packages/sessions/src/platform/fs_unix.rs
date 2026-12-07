//! No-follow file access on Unix: every path is walked from the root's
//! descriptor one component at a time with `O_NOFOLLOW`, so a symlink the
//! workload swaps in is never followed, and a file is replaced atomically by a
//! sibling renamed over it. No Node twin — the crate runs where no runtime is.

use std::ffi::CStr;
use std::fs::File;
use std::io::{self, Read, Write};
use std::os::fd::OwnedFd;
use std::path::Path;

use rustix::fs::{AtFlags, Dir, FileType, Mode, OFlags, Timespec, Timestamps};
use rustix::io::Errno;

use super::{FsError, PathState, WalkedFile};

pub struct Root(OwnedFd);

impl From<Errno> for FsError {
    fn from(errno: Errno) -> Self {
        match errno {
            Errno::LOOP => FsError::Symlink,
            Errno::NOENT => FsError::NotFound,
            Errno::NOTDIR | Errno::ISDIR => FsError::WrongKind,
            other => FsError::io(other.into()),
        }
    }
}

const DIRECTORY: OFlags = OFlags::RDONLY.union(OFlags::DIRECTORY).union(OFlags::NOFOLLOW).union(OFlags::CLOEXEC);

impl Root {
    pub fn open(path: &Path) -> io::Result<Root> {
        Ok(Root(rustix::fs::open(path, OFlags::RDONLY | OFlags::DIRECTORY | OFlags::CLOEXEC, Mode::empty())?))
    }

    pub fn state(&self, parts: &[&str]) -> io::Result<PathState> {
        let mut dir: Option<OwnedFd> = None;
        for (index, part) in parts.iter().enumerate() {
            let parent = dir.as_ref().unwrap_or(&self.0);
            let stat = match rustix::fs::statat(parent, *part, AtFlags::SYMLINK_NOFOLLOW) {
                Ok(stat) => stat,
                Err(Errno::NOENT) => return Ok(PathState::Missing(index)),
                Err(errno) => return Err(errno.into()),
            };
            let kind = FileType::from_raw_mode(stat.st_mode);
            let last = index + 1 == parts.len();
            match kind {
                FileType::Symlink => return Ok(PathState::Symlink(index)),
                FileType::Directory if last => return Ok(PathState::Directory),
                FileType::Directory => match rustix::fs::openat(parent, *part, DIRECTORY, Mode::empty()) {
                    Ok(next) => dir = Some(next),
                    // Swapped for a symlink between the stat and the open.
                    Err(Errno::LOOP) | Err(Errno::NOTDIR) => return Ok(PathState::Symlink(index)),
                    Err(errno) => return Err(errno.into()),
                },
                _ if !last => return Ok(PathState::NotDirectory(index)),
                FileType::RegularFile => return Ok(PathState::File),
                _ => return Ok(PathState::Other),
            }
        }
        Ok(PathState::Directory)
    }

    /// The directory holding the last component, every component opened without
    /// following. With `create`, missing directories are made.
    fn parent(&self, parts: &[&str], create: bool) -> Result<Option<OwnedFd>, FsError> {
        let mut dir: Option<OwnedFd> = None;
        for part in &parts[..parts.len() - 1] {
            let parent = dir.as_ref().unwrap_or(&self.0);
            let next = match rustix::fs::openat(parent, *part, DIRECTORY, Mode::empty()) {
                Err(Errno::NOENT) if create => {
                    match rustix::fs::mkdirat(parent, *part, Mode::from_raw_mode(0o777)) {
                        Ok(()) | Err(Errno::EXIST) => {}
                        Err(errno) => return Err(errno.into()),
                    }
                    rustix::fs::openat(parent, *part, DIRECTORY, Mode::empty())
                }
                other => other,
            };
            dir = Some(next.map_err(|errno| refine(parent, part, errno))?);
        }
        Ok(dir)
    }

    pub fn read_file(&self, parts: &[&str]) -> Result<Vec<u8>, FsError> {
        let mut file = self.open_file(parts, OFlags::RDONLY)?;
        let mut bytes = Vec::new();
        file.read_to_end(&mut bytes).map_err(FsError::io)?;
        Ok(bytes)
    }

    fn open_file(&self, parts: &[&str], access: OFlags) -> Result<File, FsError> {
        let dir = self.parent(parts, false)?;
        let parent = dir.as_ref().unwrap_or(&self.0);
        let leaf = parts[parts.len() - 1];
        // NONBLOCK: opening a FIFO the workload left must not hang the front.
        let flags = access | OFlags::NOFOLLOW | OFlags::CLOEXEC | OFlags::NONBLOCK;
        let fd = rustix::fs::openat(parent, leaf, flags, Mode::empty()).map_err(|errno| refine(parent, leaf, errno))?;
        if FileType::from_raw_mode(rustix::fs::fstat(&fd)?.st_mode) != FileType::RegularFile {
            return Err(FsError::WrongKind);
        }
        rustix::fs::fcntl_setfl(&fd, rustix::fs::fcntl_getfl(&fd)? - OFlags::NONBLOCK)?;
        Ok(File::from(fd))
    }

    /// Replaces the file atomically: a sibling is written, given the old file's
    /// mode, and renamed over it.
    pub fn write_file(&self, parts: &[&str], bytes: &[u8]) -> Result<(), FsError> {
        let dir = self.parent(parts, true)?;
        let parent = dir.as_ref().unwrap_or(&self.0);
        let leaf = parts[parts.len() - 1];
        let mode = match rustix::fs::statat(parent, leaf, AtFlags::SYMLINK_NOFOLLOW) {
            Ok(stat) => match FileType::from_raw_mode(stat.st_mode) {
                FileType::RegularFile => Mode::from_raw_mode(stat.st_mode & 0o7777),
                FileType::Symlink => return Err(FsError::Symlink),
                _ => return Err(FsError::WrongKind),
            },
            Err(Errno::NOENT) => Mode::from_raw_mode(0o666),
            Err(errno) => return Err(errno.into()),
        };
        let temporary = format!(".{leaf}.telo-{}", super::random::hex_id().map_err(FsError::io)?);
        let flags = OFlags::WRONLY | OFlags::CREATE | OFlags::EXCL | OFlags::NOFOLLOW | OFlags::CLOEXEC;
        let fd = rustix::fs::openat(parent, temporary.as_str(), flags, mode)?;
        let written = (|| -> Result<(), FsError> {
            rustix::fs::fchmod(&fd, mode)?;
            let mut file = File::from(fd);
            file.write_all(bytes).map_err(FsError::io)?;
            rustix::fs::renameat(parent, temporary.as_str(), parent, leaf)?;
            Ok(())
        })();
        if written.is_err() {
            // The sibling is ours; a failure to remove it leaves a dot-file and changes no answer.
            let _ = rustix::fs::unlinkat(parent, temporary.as_str(), AtFlags::empty());
        }
        written
    }

    /// Removes a file or a symlink itself. `false` when nothing was there.
    pub fn remove(&self, parts: &[&str]) -> Result<bool, FsError> {
        let dir = match self.parent(parts, false) {
            Ok(dir) => dir,
            Err(FsError::NotFound) => return Ok(false),
            Err(error) => return Err(error),
        };
        let parent = dir.as_ref().unwrap_or(&self.0);
        match rustix::fs::unlinkat(parent, parts[parts.len() - 1], AtFlags::empty()) {
            Ok(()) => Ok(true),
            Err(Errno::NOENT) => Ok(false),
            Err(Errno::ISDIR) | Err(Errno::PERM) => Err(FsError::WrongKind),
            Err(errno) => Err(errno.into()),
        }
    }

    /// Sets a regular file's modification time to now.
    pub fn touch(&self, parts: &[&str]) -> Result<(), FsError> {
        let file = self.open_file(parts, OFlags::WRONLY)?;
        let now = Timespec { tv_sec: 0, tv_nsec: rustix::fs::UTIME_NOW };
        rustix::fs::futimens(&file, &Timestamps { last_access: now, last_modification: now })?;
        Ok(())
    }

    /// Every regular file, depth first, skipping `excluded` names and every
    /// symlink. `visit` reads each file.
    pub fn walk(&self, excluded: &[&str], visit: &mut dyn FnMut(WalkedFile<'_>) -> io::Result<()>) -> io::Result<()> {
        let root = rustix::fs::openat(&self.0, ".", DIRECTORY, Mode::empty())?;
        walk_dir(root, String::new(), excluded, visit)
    }
}

fn walk_dir(
    dir: OwnedFd,
    prefix: String,
    excluded: &[&str],
    visit: &mut dyn FnMut(WalkedFile<'_>) -> io::Result<()>,
) -> io::Result<()> {
    let mut names = Vec::new();
    for entry in Dir::read_from(&dir)? {
        let entry = entry?;
        let name = entry.file_name();
        if name == c"." || name == c".." {
            continue;
        }
        names.push(name.to_owned());
    }
    for name in names {
        let Ok(text) = name.to_str() else { continue };
        if excluded.contains(&text) {
            continue;
        }
        let path = if prefix.is_empty() { text.to_string() } else { format!("{prefix}/{text}") };
        let name: &CStr = &name;
        let stat = match rustix::fs::statat(&dir, name, AtFlags::SYMLINK_NOFOLLOW) {
            Ok(stat) => stat,
            Err(Errno::NOENT) => continue,
            Err(errno) => return Err(errno.into()),
        };
        match FileType::from_raw_mode(stat.st_mode) {
            FileType::Directory => match rustix::fs::openat(&dir, name, DIRECTORY, Mode::empty()) {
                Ok(child) => walk_dir(child, path, excluded, visit)?,
                Err(Errno::LOOP) | Err(Errno::NOTDIR) | Err(Errno::NOENT) => continue,
                Err(errno) => return Err(errno.into()),
            },
            FileType::RegularFile => {
                let flags = OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::CLOEXEC | OFlags::NONBLOCK;
                let fd = match rustix::fs::openat(&dir, name, flags, Mode::empty()) {
                    Ok(fd) => fd,
                    Err(Errno::LOOP) | Err(Errno::NOENT) => continue,
                    Err(errno) => return Err(errno.into()),
                };
                if FileType::from_raw_mode(rustix::fs::fstat(&fd)?.st_mode) != FileType::RegularFile {
                    continue;
                }
                rustix::fs::fcntl_setfl(&fd, rustix::fs::fcntl_getfl(&fd)? - OFlags::NONBLOCK)?;
                let mut file = File::from(fd);
                visit(WalkedFile { path: &path, reader: &mut file })?;
            }
            _ => {}
        }
    }
    Ok(())
}

/// Why opening one component failed, told apart by looking at it unfollowed.
fn refine(parent: &OwnedFd, name: &str, errno: Errno) -> FsError {
    if errno == Errno::NOTDIR || errno == Errno::LOOP {
        if let Ok(stat) = rustix::fs::statat(parent, name, AtFlags::SYMLINK_NOFOLLOW) {
            return if FileType::from_raw_mode(stat.st_mode) == FileType::Symlink {
                FsError::Symlink
            } else {
                FsError::WrongKind
            };
        }
    }
    errno.into()
}
