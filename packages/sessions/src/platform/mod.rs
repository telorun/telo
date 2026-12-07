//! The platform seam: process control and terminals, no-follow file access with
//! atomic replace, and randomness. Everything above it builds and behaves the
//! same on Linux, macOS and Windows. No Node twin — the crate runs where no
//! runtime is (see the crate README).

#[cfg(unix)]
#[path = "process_unix.rs"]
pub mod process;
#[cfg(windows)]
#[path = "process_windows.rs"]
pub mod process;

#[cfg(unix)]
#[path = "fs_unix.rs"]
pub mod fs;
#[cfg(windows)]
#[path = "fs_windows.rs"]
pub mod fs;

pub mod random;

/// Why a no-follow file operation refused or failed.
#[derive(Debug)]
pub enum FsError {
    /// A component of the path is a symlink (or, on Windows, any reparse point).
    Symlink,
    /// A component that must be a directory is not one, or the leaf is not a regular file.
    WrongKind,
    NotFound,
    /// The file system has no room left (`ErrorKind::StorageFull`: ENOSPC, `ERROR_DISK_FULL`).
    StorageFull(std::io::Error),
    Io(std::io::Error),
}

impl FsError {
    /// An I/O failure, with a full file system told apart on every OS.
    pub fn io(error: std::io::Error) -> FsError {
        if error.kind() == std::io::ErrorKind::StorageFull {
            FsError::StorageFull(error)
        } else {
            FsError::Io(error)
        }
    }
}

impl std::fmt::Display for FsError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            FsError::Symlink => f.write_str("the path passes through a symlink"),
            FsError::WrongKind => f.write_str("the path names something of another kind"),
            FsError::NotFound => f.write_str("nothing exists at the path"),
            FsError::StorageFull(error) | FsError::Io(error) => write!(f, "{error}"),
        }
    }
}

/// What exists at a path, judged without following a symlink.
#[derive(Debug, PartialEq, Eq)]
pub enum PathState {
    /// The component at this index is a symlink.
    Symlink(usize),
    /// The component at this index exists and is not a directory, though a later one follows it.
    NotDirectory(usize),
    /// Nothing exists from the component at this index on.
    Missing(usize),
    File,
    Directory,
    /// A socket, FIFO or device.
    Other,
}

/// One regular file a walk found: its `/`-separated path and its bytes' reader.
pub struct WalkedFile<'a> {
    pub path: &'a str,
    pub reader: &'a mut dyn std::io::Read,
}
