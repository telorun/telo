//! One control plane on a state directory. No Node twin.

use std::fs::{File, OpenOptions};
use std::io;
use std::path::Path;

use crate::error::StartRefusal;
use crate::platform::{try_lock_exclusive, with_mode};

pub use crate::platform::private_directory;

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
        let held = with_mode(options.write(true).create(true).truncate(false), 0o600).open(&file).map_err(failed)?;
        match try_lock_exclusive(&held) {
            Ok(true) => Ok(Self(held)),
            Ok(false) => Err(StartRefusal::new(
                "state_in_use",
                format!(
                    "another control plane runs on {}. One runs on a state directory at a time; for several, name a \
                     PostgreSQL in TELO_CONTROL_PLANE_DATABASE_URL.",
                    state_dir.display()
                ),
            )),
            Err(error) => Err(failed(error)),
        }
    }
}
