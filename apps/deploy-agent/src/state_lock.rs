//! One agent on a machine. No Node twin.

use std::fs::{File, OpenOptions};
use std::io;
use std::os::unix::fs::OpenOptionsExt;
use std::path::Path;

use rustix::fs::{flock, FlockOperation};
use rustix::io::Errno;

use crate::error::Refusal;
use crate::files::private_directory;

/// Held until the process ends, however it ends, by any process or container on the filesystem.
#[derive(Debug)]
pub struct StateLock(#[allow(dead_code)] File);

impl StateLock {
    pub fn acquire(state: &Path) -> Result<Self, Refusal> {
        match Self::try_acquire(state) {
            Ok(Some(lock)) => Ok(lock),
            Ok(None) => Err(Refusal::new(
                "machine_in_use",
                format!("a deploy agent runs on this machine already: {} is held by it.", state.display()),
            )),
            Err(error) => Err(Refusal::other(format!("{} cannot be locked: {error}", state.display()))),
        }
    }

    /// `None` while another process holds it.
    pub fn try_acquire(state: &Path) -> io::Result<Option<Self>> {
        private_directory(state)?;
        let file = OpenOptions::new().write(true).create(true).truncate(false).mode(0o600).open(state.join("lock"))?;
        match flock(&file, FlockOperation::NonBlockingLockExclusive) {
            Ok(()) => Ok(Some(Self(file))),
            Err(Errno::WOULDBLOCK) => Ok(None),
            Err(error) => Err(error.into()),
        }
    }
}
