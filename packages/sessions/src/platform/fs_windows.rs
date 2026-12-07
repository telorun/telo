//! No-follow file access on Windows: every component is looked at unfollowed
//! and any reparse point (symlink, junction, mount point) is refused; files are
//! opened with `FILE_FLAG_OPEN_REPARSE_POINT` and checked again by handle, and
//! replaced by a sibling moved over them. No Node twin — the crate runs where
//! no runtime is.

use std::fs::{File, OpenOptions};
use std::io::{self, Read, Write};
use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};

use windows_sys::Win32::Storage::FileSystem::{FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_OPEN_REPARSE_POINT};

use super::{FsError, PathState, WalkedFile};

pub struct Root(PathBuf);

fn is_reparse(metadata: &std::fs::Metadata) -> bool {
    metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
}

fn io_error(error: io::Error) -> FsError {
    if error.kind() == io::ErrorKind::NotFound {
        FsError::NotFound
    } else {
        FsError::io(error)
    }
}

impl Root {
    pub fn open(path: &Path) -> io::Result<Root> {
        let metadata = std::fs::metadata(path)?;
        if !metadata.is_dir() {
            return Err(io::Error::new(io::ErrorKind::NotADirectory, format!("{} is not a directory", path.display())));
        }
        Ok(Root(path.to_path_buf()))
    }

    fn join(&self, parts: &[&str]) -> PathBuf {
        let mut path = self.0.clone();
        for part in parts {
            path.push(part);
        }
        path
    }

    pub fn state(&self, parts: &[&str]) -> io::Result<PathState> {
        let mut path = self.0.clone();
        for (index, part) in parts.iter().enumerate() {
            path.push(part);
            let metadata = match std::fs::symlink_metadata(&path) {
                Ok(metadata) => metadata,
                Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(PathState::Missing(index)),
                Err(error) => return Err(error),
            };
            let last = index + 1 == parts.len();
            if is_reparse(&metadata) || metadata.file_type().is_symlink() {
                return Ok(PathState::Symlink(index));
            }
            if metadata.is_dir() {
                if last {
                    return Ok(PathState::Directory);
                }
            } else if !last {
                return Ok(PathState::NotDirectory(index));
            } else if metadata.is_file() {
                return Ok(PathState::File);
            } else {
                return Ok(PathState::Other);
            }
        }
        Ok(PathState::Directory)
    }

    /// Refuses a path whose existing components pass a reparse point.
    fn check(&self, parts: &[&str], leaf: bool) -> Result<(), FsError> {
        let judged = if leaf { parts } else { &parts[..parts.len() - 1] };
        if judged.is_empty() {
            return Ok(());
        }
        match self.state(judged).map_err(FsError::io)? {
            PathState::Symlink(_) => Err(FsError::Symlink),
            PathState::NotDirectory(_) => Err(FsError::WrongKind),
            _ => Ok(()),
        }
    }

    fn open_checked(&self, parts: &[&str], options: &mut OpenOptions) -> Result<File, FsError> {
        self.check(parts, true)?;
        let file = options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT).open(self.join(parts)).map_err(io_error)?;
        let metadata = file.metadata().map_err(FsError::io)?;
        if is_reparse(&metadata) {
            return Err(FsError::Symlink);
        }
        if !metadata.is_file() {
            return Err(FsError::WrongKind);
        }
        Ok(file)
    }

    pub fn read_file(&self, parts: &[&str]) -> Result<Vec<u8>, FsError> {
        let mut file = self.open_checked(parts, OpenOptions::new().read(true))?;
        let mut bytes = Vec::new();
        file.read_to_end(&mut bytes).map_err(FsError::io)?;
        Ok(bytes)
    }

    pub fn write_file(&self, parts: &[&str], bytes: &[u8]) -> Result<(), FsError> {
        self.check(parts, false)?;
        let mut path = self.0.clone();
        for part in &parts[..parts.len() - 1] {
            path.push(part);
            match std::fs::create_dir(&path) {
                Ok(()) => {}
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
                Err(error) => return Err(FsError::io(error)),
            }
            let metadata = std::fs::symlink_metadata(&path).map_err(FsError::io)?;
            if is_reparse(&metadata) {
                return Err(FsError::Symlink);
            }
            if !metadata.is_dir() {
                return Err(FsError::WrongKind);
            }
        }
        let target = self.join(parts);
        if let Ok(metadata) = std::fs::symlink_metadata(&target) {
            if is_reparse(&metadata) {
                return Err(FsError::Symlink);
            }
            if !metadata.is_file() {
                return Err(FsError::WrongKind);
            }
        }
        let leaf = parts[parts.len() - 1];
        let temporary = path.join(format!(".{leaf}.telo-{}", super::random::hex_id().map_err(FsError::io)?));
        let written = (|| -> Result<(), FsError> {
            let mut file = OpenOptions::new()
                .write(true)
                .create_new(true)
                .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
                .open(&temporary)
                .map_err(FsError::io)?;
            file.write_all(bytes).map_err(FsError::io)?;
            drop(file);
            std::fs::rename(&temporary, &target).map_err(FsError::io)
        })();
        if written.is_err() {
            let _ = std::fs::remove_file(&temporary);
        }
        written
    }

    pub fn remove(&self, parts: &[&str]) -> Result<bool, FsError> {
        match self.check(parts, false) {
            Ok(()) => {}
            Err(FsError::NotFound) => return Ok(false),
            Err(error) => return Err(error),
        }
        let target = self.join(parts);
        let metadata = match std::fs::symlink_metadata(&target) {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(false),
            Err(error) => return Err(FsError::io(error)),
        };
        let removed = if metadata.is_dir() && is_reparse(&metadata) {
            // A directory symlink or junction is removed as a directory entry, never followed.
            std::fs::remove_dir(&target)
        } else if metadata.is_dir() {
            return Err(FsError::WrongKind);
        } else {
            std::fs::remove_file(&target)
        };
        match removed {
            Ok(()) => Ok(true),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
            Err(error) => Err(FsError::io(error)),
        }
    }

    pub fn touch(&self, parts: &[&str]) -> Result<(), FsError> {
        let file = self.open_checked(parts, OpenOptions::new().write(true))?;
        file.set_modified(std::time::SystemTime::now()).map_err(FsError::io)
    }

    pub fn walk(&self, excluded: &[&str], visit: &mut dyn FnMut(WalkedFile<'_>) -> io::Result<()>) -> io::Result<()> {
        walk_dir(&self.0, String::new(), excluded, visit)
    }
}

fn walk_dir(
    dir: &Path,
    prefix: String,
    excluded: &[&str],
    visit: &mut dyn FnMut(WalkedFile<'_>) -> io::Result<()>,
) -> io::Result<()> {
    for entry in std::fs::read_dir(dir)? {
        let entry = entry?;
        let name = entry.file_name();
        let Some(text) = name.to_str() else { continue };
        if excluded.contains(&text) {
            continue;
        }
        let path = if prefix.is_empty() { text.to_string() } else { format!("{prefix}/{text}") };
        let metadata = match std::fs::symlink_metadata(entry.path()) {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
            Err(error) => return Err(error),
        };
        if is_reparse(&metadata) || metadata.file_type().is_symlink() {
            continue;
        }
        if metadata.is_dir() {
            walk_dir(&entry.path(), path, excluded, visit)?;
        } else if metadata.is_file() {
            let mut file = match OpenOptions::new().read(true).custom_flags(FILE_FLAG_OPEN_REPARSE_POINT).open(entry.path()) {
                Ok(file) => file,
                Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
                Err(error) => return Err(error),
            };
            if is_reparse(&file.metadata()?) {
                continue;
            }
            visit(WalkedFile { path: &path, reader: &mut file })?;
        }
    }
    Ok(())
}
