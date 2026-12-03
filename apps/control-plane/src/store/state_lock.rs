//! One control plane on a state directory. No Node twin.

use std::fs::{DirBuilder, File, OpenOptions};
use std::io;
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
use std::path::Path;

use rustix::fs::{flock, FlockOperation};
use rustix::io::Errno;

use crate::error::StartRefusal;

/// Held until the process ends, however it ends, by any process or container on the filesystem.
#[derive(Debug)]
pub struct StateLock(#[allow(dead_code)] File);

impl StateLock {
    pub fn acquire(state_dir: &Path) -> Result<Self, StartRefusal> {
        let directory = state_dir.join("db");
        private_directory(&directory)
            .map_err(|error| StartRefusal::other(format!("{} cannot be made: {error}", directory.display())))?;
        let file = directory.join("lock");
        let failed = |error: io::Error| StartRefusal::other(format!("{} cannot be locked: {error}", file.display()));
        let mut options = OpenOptions::new();
        let held = options.write(true).create(true).truncate(false).mode(0o600).open(&file).map_err(failed)?;
        match flock(&held, FlockOperation::NonBlockingLockExclusive) {
            Ok(()) => Ok(Self(held)),
            Err(Errno::WOULDBLOCK) => Err(StartRefusal::new(
                "state_in_use",
                format!(
                    "another control plane runs on {}. One runs on a state directory at a time; for several, name a \
                     PostgreSQL in TELO_CONTROL_PLANE_DATABASE_URL.",
                    state_dir.display()
                ),
            )),
            Err(error) => Err(failed(error.into())),
        }
    }
}

/// Makes a directory, and those above it, for this process's user alone.
pub fn private_directory(path: &Path) -> io::Result<()> {
    DirBuilder::new().recursive(true).mode(0o700).create(path)
}
