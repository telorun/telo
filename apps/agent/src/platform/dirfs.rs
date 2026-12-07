//! A directory reached by handle, and the entries below it by name, never through a link: what a tree somebody
//! else wrote is walked, packed, written and removed with. Names and paths are bytes, `/` between the names of a
//! path; a name or a path that is not valid where the platform needs it is refused. No Node twin.

use std::fs::File;
use std::io;
use std::path::Path;

use telo_agent_protocol::Mtime;

/// What an entry is, as it is there and not as what it may lead to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EntryKind {
    Directory,
    File,
    Symlink,
    /// A device, a socket, a pipe; on Windows any reparse point.
    Other,
}

/// An entry's stat.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Stat {
    pub kind: EntryKind,
    /// The permission bits (and setuid, setgid, sticky).
    pub mode: u32,
    pub size: u64,
    pub mtime: Mtime,
    /// When its status last changed; Windows has none through the standard library and says its write time.
    pub ctime: Mtime,
    /// 0 where the platform names none.
    pub inode: u64,
}

/// Whether an error says what was asked for is not there, or is no directory now, or is a link: what a tree
/// walked while somebody changed it shows.
pub fn gone(error: &io::Error) -> bool {
    matches!(error.kind(), io::ErrorKind::NotFound | io::ErrorKind::NotADirectory) || system::is_loop(error)
}

#[cfg(unix)]
mod system {
    use std::ffi::OsStr;
    use std::os::unix::ffi::OsStrExt;

    use rustix::fs::{
        chownat, fchown, openat, readlinkat, statat, unlinkat, utimensat, AtFlags, FileType, Gid, Mode,
        OFlags, RawMode, Timespec, Timestamps, Uid, CWD,
    };

    use super::*;

    pub fn is_loop(error: &io::Error) -> bool {
        error.raw_os_error() == Some(rustix::io::Errno::LOOP.raw_os_error())
    }

    fn os(bytes: &[u8]) -> &OsStr {
        OsStr::from_bytes(bytes)
    }

    const DIRECTORY: OFlags = OFlags::RDONLY.union(OFlags::DIRECTORY).union(OFlags::NOFOLLOW).union(OFlags::CLOEXEC);

    #[derive(Debug)]
    pub struct Dir(File);

    pub struct Entries(rustix::fs::Dir);

    impl Iterator for Entries {
        type Item = io::Result<Vec<u8>>;

        fn next(&mut self) -> Option<Self::Item> {
            loop {
                let name = match self.0.next()? {
                    Ok(entry) => entry.file_name().to_bytes().to_vec(),
                    Err(error) => return Some(Err(error.into())),
                };
                if name != b"." && name != b".." {
                    return Some(Ok(name));
                }
            }
        }
    }

    fn time(seconds: i64, nanos: i64) -> Mtime {
        Mtime { seconds, nanos: u32::try_from(nanos).unwrap_or(0) }
    }

    fn timespec(time: Mtime) -> Timespec {
        Timespec { tv_sec: time.seconds, tv_nsec: time.nanos.into() }
    }

    fn kind_of(mode: RawMode) -> EntryKind {
        match FileType::from_raw_mode(mode) {
            FileType::Directory => EntryKind::Directory,
            FileType::RegularFile => EntryKind::File,
            FileType::Symlink => EntryKind::Symlink,
            _ => EntryKind::Other,
        }
    }

    fn missing(error: rustix::io::Errno) -> bool {
        matches!(error, rustix::io::Errno::NOENT | rustix::io::Errno::NOTDIR)
    }

    /// Splits a path into the names it holds; `..` and a path from the root are refused.
    fn names(path: &[u8]) -> io::Result<Vec<&[u8]>> {
        let names: Vec<&[u8]> = path.split(|byte| *byte == b'/').filter(|name| !name.is_empty() && *name != b".").collect();
        if path.first() == Some(&b'/') || names.contains(&&b".."[..]) {
            return Err(rustix::io::Errno::INVAL.into());
        }
        Ok(names)
    }

    impl Dir {
        pub fn open(path: &Path) -> io::Result<Self> {
            Ok(Self(File::from(openat(CWD, path, DIRECTORY, Mode::empty())?)))
        }

        pub fn try_clone(&self) -> io::Result<Self> {
            self.0.try_clone().map(Self)
        }

        pub fn child(&self, name: &[u8]) -> io::Result<Self> {
            Ok(Self(File::from(openat(&self.0, os(name), DIRECTORY, Mode::empty())?)))
        }

        pub fn beneath_directory(&self, path: &[u8]) -> io::Result<Self> {
            if names(path)?.is_empty() {
                return self.try_clone();
            }
            self.beneath(path, DIRECTORY).map(Self)
        }

        pub fn beneath_file(&self, path: &[u8]) -> io::Result<File> {
            if names(path)?.is_empty() {
                return Err(rustix::io::Errno::INVAL.into());
            }
            self.beneath(path, OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC)
        }

        /// The kernel keeps the path beneath this directory, with no link and no other filesystem on the way.
        #[cfg(target_os = "linux")]
        fn beneath(&self, path: &[u8], flags: OFlags) -> io::Result<File> {
            use rustix::fs::{openat2, ResolveFlags};
            let resolve = ResolveFlags::BENEATH | ResolveFlags::NO_SYMLINKS | ResolveFlags::NO_MAGICLINKS | ResolveFlags::NO_XDEV;
            Ok(File::from(openat2(&self.0, os(path), flags, Mode::empty(), resolve)?))
        }

        /// Each component is opened without following a link, as `openat2` does it; a mount point on the way is
        /// not noticed.
        #[cfg(not(target_os = "linux"))]
        fn beneath(&self, path: &[u8], flags: OFlags) -> io::Result<File> {
            let names = names(path)?;
            let Some((last, above)) = names.split_last() else { return Err(rustix::io::Errno::INVAL.into()) };
            let mut current = self.try_clone()?;
            for name in above {
                current = current.child(name)?;
            }
            Ok(File::from(openat(&current.0, os(last), flags, Mode::empty())?))
        }

        pub fn entries(&self) -> io::Result<Entries> {
            Ok(Entries(rustix::fs::Dir::read_from(&self.0)?))
        }

        pub fn stat(&self, name: &[u8]) -> io::Result<Option<Stat>> {
            let stat = match statat(&self.0, os(name), AtFlags::SYMLINK_NOFOLLOW) {
                Ok(stat) => stat,
                Err(error) if missing(error) => return Ok(None),
                Err(error) => return Err(error.into()),
            };
            Ok(Some(Stat {
                kind: kind_of(stat.st_mode as RawMode),
                mode: u32::from(stat.st_mode as RawMode) & 0o7777,
                size: u64::try_from(stat.st_size).unwrap_or(0),
                mtime: time(stat.st_mtime as i64, stat.st_mtime_nsec as i64),
                ctime: time(stat.st_ctime as i64, stat.st_ctime_nsec as i64),
                inode: stat.st_ino as u64,
            }))
        }

        pub fn read_link(&self, name: &[u8]) -> io::Result<Option<Vec<u8>>> {
            match readlinkat(&self.0, os(name), Vec::new()) {
                Ok(target) => Ok(Some(target.into_bytes())),
                Err(error) if missing(error) => Ok(None),
                Err(error) => Err(error.into()),
            }
        }

        /// Removes what is not a directory, a link itself.
        pub fn unlink(&self, name: &[u8]) -> io::Result<()> {
            Ok(unlinkat(&self.0, os(name), AtFlags::empty())?)
        }

        pub fn remove_directory(&self, name: &[u8]) -> io::Result<()> {
            Ok(unlinkat(&self.0, os(name), AtFlags::REMOVEDIR)?)
        }

        pub fn make_directory(&self, name: &[u8], mode: u32) -> io::Result<()> {
            Ok(rustix::fs::mkdirat(&self.0, os(name), Mode::from_raw_mode(mode as RawMode))?)
        }

        pub fn symlink(&self, target: &[u8], name: &[u8]) -> io::Result<()> {
            Ok(rustix::fs::symlinkat(os(target), &self.0, os(name))?)
        }

        /// A file written at `name`, made where it is not there, never followed where it is a link.
        pub fn create_file(&self, name: &[u8]) -> io::Result<File> {
            let flags = OFlags::WRONLY | OFlags::CREATE | OFlags::NOFOLLOW | OFlags::CLOEXEC;
            Ok(File::from(openat(&self.0, os(name), flags, Mode::from_raw_mode(0o600))?))
        }

        pub fn set_times(&self, name: &[u8], time: Mtime) -> io::Result<()> {
            let times = Timestamps { last_access: timespec(time), last_modification: timespec(time) };
            Ok(utimensat(&self.0, os(name), &times, AtFlags::SYMLINK_NOFOLLOW)?)
        }

        pub fn own(&self, name: &[u8], user: u32, group: u32) -> io::Result<()> {
            let (user, group) = (Uid::from_raw(user), Gid::from_raw(group));
            Ok(chownat(&self.0, os(name), Some(user), Some(group), AtFlags::SYMLINK_NOFOLLOW)?)
        }

        pub fn own_self(&self, user: u32, group: u32) -> io::Result<()> {
            Ok(fchown(&self.0, Some(Uid::from_raw(user)), Some(Gid::from_raw(group)))?)
        }

        pub fn set_mode(&self, mode: u32) -> io::Result<()> {
            Ok(rustix::fs::fchmod(&self.0, Mode::from_raw_mode(mode as RawMode))?)
        }

        pub fn space(&self) -> io::Result<Option<crate::platform::Space>> {
            let stat = rustix::fs::fstatvfs(&self.0)?;
            let frsize = u64::from(stat.f_frsize);
            Ok(Some(crate::platform::Space {
                total: stat.f_blocks.saturating_mul(frsize),
                free: stat.f_bavail.saturating_mul(frsize),
            }))
        }
    }
}

#[cfg(windows)]
mod system {
    use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
    use std::path::PathBuf;

    use windows_sys::Win32::Storage::FileSystem::{
        FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_WRITE_ATTRIBUTES,
    };

    use super::*;

    pub fn is_loop(_: &io::Error) -> bool {
        false
    }

    /// A directory is its path, looked at again before each use: nothing holds it between two calls.
    #[derive(Debug)]
    pub struct Dir(PathBuf);

    pub struct Entries(std::fs::ReadDir);

    impl Iterator for Entries {
        type Item = io::Result<Vec<u8>>;

        fn next(&mut self) -> Option<Self::Item> {
            let entry = self.0.next()?;
            Some(entry.map(|entry| entry.file_name().to_string_lossy().into_owned().into_bytes()))
        }
    }

    fn refused(path: &Path, why: &str) -> io::Error {
        io::Error::new(io::ErrorKind::NotADirectory, format!("{}: {why}", path.display()))
    }

    fn is_reparse(metadata: &std::fs::Metadata) -> bool {
        metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 || metadata.file_type().is_symlink()
    }

    /// Windows time: 100 ns since 1601.
    fn time(metadata: &std::fs::Metadata) -> Mtime {
        const EPOCH_GAP: u64 = 11_644_473_600;
        let ticks = metadata.last_write_time();
        let seconds = (ticks / 10_000_000) as i64 - EPOCH_GAP as i64;
        Mtime { seconds, nanos: ((ticks % 10_000_000) * 100) as u32 }
    }

    fn name_of(name: &[u8]) -> io::Result<&str> {
        let text = std::str::from_utf8(name).map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "a name is not UTF-8"))?;
        if text.is_empty() || text == "." || text == ".." || text.contains(['\\', '/', ':']) {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, format!("{text:?} is not the name of an entry here")));
        }
        Ok(text)
    }

    fn names(path: &[u8]) -> io::Result<Vec<&str>> {
        let mut all = Vec::new();
        for part in path.split(|byte| *byte == b'/').filter(|part| !part.is_empty() && *part != b".") {
            all.push(name_of(part)?);
        }
        Ok(all)
    }

    impl Dir {
        pub fn open(path: &Path) -> io::Result<Self> {
            let metadata = std::fs::symlink_metadata(path)?;
            match (is_reparse(&metadata), metadata.is_dir()) {
                (true, _) => Err(refused(path, "is a link")),
                (false, false) => Err(refused(path, "is no directory")),
                (false, true) => Ok(Self(path.to_owned())),
            }
        }

        pub fn try_clone(&self) -> io::Result<Self> {
            Ok(Self(self.0.clone()))
        }

        /// The path of an entry, the directory looked at again: it is still one, and no link.
        fn at(&self, name: &[u8]) -> io::Result<PathBuf> {
            let name = name_of(name)?;
            let metadata = std::fs::symlink_metadata(&self.0)?;
            if is_reparse(&metadata) || !metadata.is_dir() {
                return Err(refused(&self.0, "is no longer a directory"));
            }
            Ok(self.0.join(name))
        }

        pub fn child(&self, name: &[u8]) -> io::Result<Self> {
            Self::open(&self.at(name)?)
        }

        pub fn beneath_directory(&self, path: &[u8]) -> io::Result<Self> {
            let mut current = self.try_clone()?;
            for name in names(path)? {
                current = current.child(name.as_bytes())?;
            }
            Ok(current)
        }

        pub fn beneath_file(&self, path: &[u8]) -> io::Result<File> {
            let names = names(path)?;
            let Some((last, above)) = names.split_last() else {
                return Err(io::Error::new(io::ErrorKind::InvalidInput, "a file has a name"));
            };
            let mut current = self.try_clone()?;
            for name in above {
                current = current.child(name.as_bytes())?;
            }
            let path = current.at(last.as_bytes())?;
            let file = std::fs::OpenOptions::new().read(true).custom_flags(FILE_FLAG_OPEN_REPARSE_POINT).open(&path)?;
            // Looked at again by the handle: what was opened is the file, not a link.
            if is_reparse(&file.metadata()?) {
                return Err(refused(&path, "is a link"));
            }
            Ok(file)
        }

        pub fn entries(&self) -> io::Result<Entries> {
            std::fs::read_dir(&self.0).map(Entries)
        }

        pub fn stat(&self, name: &[u8]) -> io::Result<Option<Stat>> {
            let path = self.at(name)?;
            let metadata = match std::fs::symlink_metadata(&path) {
                Ok(metadata) => metadata,
                Err(error) if gone(&error) => return Ok(None),
                Err(error) => return Err(error),
            };
            let kind = match (is_reparse(&metadata), metadata.is_dir(), metadata.is_file()) {
                (true, ..) => EntryKind::Other,
                (false, true, _) => EntryKind::Directory,
                (false, false, true) => EntryKind::File,
                _ => EntryKind::Other,
            };
            let time = time(&metadata);
            Ok(Some(Stat {
                kind,
                mode: crate::platform::mode_of(&metadata),
                size: if kind == EntryKind::File { metadata.len() } else { 0 },
                mtime: time,
                ctime: time,
                inode: 0,
            }))
        }

        /// A reparse point is no link here: nothing is read from one.
        pub fn read_link(&self, _: &[u8]) -> io::Result<Option<Vec<u8>>> {
            Ok(None)
        }

        /// What is not a directory goes, a link (a reparse point) with it, followed to nothing.
        pub fn unlink(&self, name: &[u8]) -> io::Result<()> {
            let path = self.at(name)?;
            std::fs::remove_file(&path).or_else(|first| std::fs::remove_dir(&path).map_err(|_| first))
        }

        pub fn remove_directory(&self, name: &[u8]) -> io::Result<()> {
            std::fs::remove_dir(self.at(name)?)
        }

        pub fn make_directory(&self, name: &[u8], _: u32) -> io::Result<()> {
            std::fs::create_dir(self.at(name)?)
        }

        pub fn symlink(&self, _: &[u8], name: &[u8]) -> io::Result<()> {
            Err(io::Error::new(
                io::ErrorKind::Unsupported,
                format!("{}: a volume on Windows holds no links", String::from_utf8_lossy(name)),
            ))
        }

        pub fn create_file(&self, name: &[u8]) -> io::Result<File> {
            let path = self.at(name)?;
            let file = std::fs::OpenOptions::new()
                .write(true)
                .create(true)
                .truncate(false)
                .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
                .open(&path)?;
            if is_reparse(&file.metadata()?) {
                return Err(refused(&path, "is a link"));
            }
            Ok(file)
        }

        pub fn set_times(&self, name: &[u8], time: Mtime) -> io::Result<()> {
            let path = self.at(name)?;
            let handle = std::fs::OpenOptions::new()
                .access_mode(FILE_WRITE_ATTRIBUTES)
                .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
                .open(&path)?;
            handle.set_times(std::fs::FileTimes::new().set_accessed(super::system_time(time)).set_modified(super::system_time(time)))
        }

        pub fn own(&self, _: &[u8], _: u32, _: u32) -> io::Result<()> {
            Ok(())
        }

        pub fn own_self(&self, _: u32, _: u32) -> io::Result<()> {
            Ok(())
        }

        pub fn set_mode(&self, _: u32) -> io::Result<()> {
            Ok(())
        }

        pub fn space(&self) -> io::Result<Option<crate::platform::Space>> {
            Ok(None)
        }
    }
}

fn system_time(time: Mtime) -> std::time::SystemTime {
    let seconds = std::time::Duration::from_secs(time.seconds.unsigned_abs());
    let nanos = std::time::Duration::from_nanos(time.nanos.into());
    match time.seconds >= 0 {
        true => std::time::UNIX_EPOCH + seconds + nanos,
        false => std::time::UNIX_EPOCH - seconds + nanos,
    }
}

/// Sets the modification and access times of an open file.
pub fn set_file_times(file: &File, time: Mtime) -> io::Result<()> {
    file.set_times(std::fs::FileTimes::new().set_accessed(system_time(time)).set_modified(system_time(time)))
}

/// A directory opened without following a link at its end.
#[derive(Debug)]
pub struct Dir(system::Dir);

/// The names in a directory, `.` and `..` left out.
pub use system::Entries;

impl Dir {
    pub fn open(path: &Path) -> io::Result<Self> {
        system::Dir::open(path).map(Self)
    }

    pub fn try_clone(&self) -> io::Result<Self> {
        self.0.try_clone().map(Self)
    }

    /// The directory called `name` here, which is no link.
    pub fn child(&self, name: &[u8]) -> io::Result<Self> {
        self.0.child(name).map(Self)
    }

    /// The directory at `path` below this one, no component of it a link.
    pub fn beneath_directory(&self, path: &[u8]) -> io::Result<Self> {
        self.0.beneath_directory(path).map(Self)
    }

    /// The regular file at `path` below this directory, read without waiting, no component of it a link.
    pub fn beneath_file(&self, path: &[u8]) -> io::Result<File> {
        let file = self.0.beneath_file(path)?;
        if file.metadata()?.is_file() {
            Ok(file)
        } else {
            Err(io::Error::new(io::ErrorKind::NotFound, format!("{:?} is no file", String::from_utf8_lossy(path))))
        }
    }

    pub fn entries(&self) -> io::Result<Entries> {
        self.0.entries()
    }

    /// What is at `name`, a link itself; `None` where it is not there.
    pub fn stat(&self, name: &[u8]) -> io::Result<Option<Stat>> {
        self.0.stat(name)
    }

    /// Where the link at `name` leads; `None` where it is gone, or is none.
    pub fn read_link(&self, name: &[u8]) -> io::Result<Option<Vec<u8>>> {
        self.0.read_link(name)
    }

    /// Removes what is at `name` but a directory.
    pub fn unlink(&self, name: &[u8]) -> io::Result<()> {
        self.0.unlink(name)
    }

    pub fn remove_directory(&self, name: &[u8]) -> io::Result<()> {
        self.0.remove_directory(name)
    }

    pub fn make_directory(&self, name: &[u8], mode: u32) -> io::Result<()> {
        self.0.make_directory(name, mode)
    }

    /// Windows refuses: its volumes hold no link.
    pub fn symlink(&self, target: &[u8], name: &[u8]) -> io::Result<()> {
        self.0.symlink(target, name)
    }

    /// A file at `name` to write, made where there is none (mode 0600 where the platform has modes).
    pub fn create_file(&self, name: &[u8]) -> io::Result<File> {
        self.0.create_file(name)
    }

    /// Sets the times of the entry at `name`, a link itself.
    pub fn set_times(&self, name: &[u8], time: Mtime) -> io::Result<()> {
        self.0.set_times(name, time)
    }

    /// Gives the entry at `name`, a link itself, to a user and a group.
    pub fn own(&self, name: &[u8], user: u32, group: u32) -> io::Result<()> {
        self.0.own(name, user, group)
    }

    pub fn own_self(&self, user: u32, group: u32) -> io::Result<()> {
        self.0.own_self(user, group)
    }

    pub fn set_mode(&self, mode: u32) -> io::Result<()> {
        self.0.set_mode(mode)
    }

    /// The room of the filesystem it is on; `None` where the platform says none.
    pub fn space(&self) -> io::Result<Option<crate::platform::Space>> {
        self.0.space()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_path_below_a_directory_never_passes_a_link() {
        let directory = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        std::fs::write(outside.path().join("secret"), "secret").unwrap();
        std::fs::create_dir_all(directory.path().join("a/b")).unwrap();
        std::fs::write(directory.path().join("a/b/file"), "data").unwrap();
        let root = Dir::open(directory.path()).unwrap();
        assert!(root.beneath_file(b"a/b/file").is_ok());
        assert_eq!(root.beneath_directory(b"a/b").unwrap().stat(b"file").unwrap().unwrap().size, 4);
        assert!(root.beneath_file(b"a/../a/b/file").is_err());
        assert!(root.beneath_file(b"a").is_err());

        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(outside.path(), directory.path().join("out")).unwrap();
            std::os::unix::fs::symlink(outside.path().join("secret"), directory.path().join("a/leak")).unwrap();
            assert!(gone(&root.beneath_file(b"out/secret").unwrap_err()));
            assert!(gone(&root.beneath_file(b"a/leak").unwrap_err()));
            assert!(gone(&root.beneath_directory(b"out").unwrap_err()));
            assert_eq!(root.stat(b"out").unwrap().unwrap().kind, EntryKind::Symlink);
        }
    }

    #[test]
    fn entries_are_made_stated_and_removed_by_name() {
        let directory = tempfile::tempdir().unwrap();
        let root = Dir::open(directory.path()).unwrap();
        root.make_directory(b"d", 0o700).unwrap();
        let file = root.create_file(b"f").unwrap();
        crate::platform::write_all_at(&file, b"abc", 0).unwrap();
        set_file_times(&file, Mtime { seconds: 1_000_000, nanos: 5 }).unwrap();
        root.set_times(b"d", Mtime { seconds: 2_000_000, nanos: 0 }).unwrap();
        let mut names: Vec<Vec<u8>> = root.entries().unwrap().map(Result::unwrap).collect();
        names.sort();
        assert_eq!(names, [b"d".to_vec(), b"f".to_vec()]);
        let stat = root.stat(b"f").unwrap().unwrap();
        assert_eq!((stat.kind, stat.size, stat.mtime.seconds), (EntryKind::File, 3, 1_000_000));
        assert_eq!(root.stat(b"d").unwrap().unwrap().mtime.seconds, 2_000_000);
        assert_eq!(root.stat(b"missing").unwrap(), None);
        assert!(root.remove_directory(b"d").is_ok());
        assert!(root.unlink(b"f").is_ok());
        assert!(root.entries().unwrap().next().is_none());
    }
}
