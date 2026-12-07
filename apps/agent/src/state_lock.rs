//! One agent on a machine, or in a cluster. No Node twin.

use std::fs::{File, OpenOptions};
use std::io;
use std::path::Path;

use crate::error::Refusal;
use crate::files::private_directory;
use crate::platform;

/// Held until the process ends, however it ends: a machine's by any process or container on the filesystem, a
/// cluster's by a Lease its holder renews or stops all work.
pub struct StateLock(Held);

/// Kept for what dropping it does.
#[allow(dead_code)]
enum Held {
    File(File),
    /// What renews the Lease; dropping it lets go of it.
    Lease(Box<dyn std::any::Any>),
}

impl std::fmt::Debug for StateLock {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self.0 {
            Held::File(_) => "StateLock(file)",
            Held::Lease(_) => "StateLock(lease)",
        })
    }
}

impl StateLock {
    pub fn acquire(state: &Path) -> Result<Self, Refusal> {
        match Self::try_acquire(state) {
            Ok(Some(lock)) => Ok(lock),
            Ok(None) => Err(Refusal::new(
                "machine_in_use",
                format!("an agent runs on this machine already: {} is held by it.", state.display()),
            )),
            Err(error) => Err(Refusal::other(format!("{} cannot be locked: {error}", state.display()))),
        }
    }

    /// `None` while another process holds it.
    pub fn try_acquire(state: &Path) -> io::Result<Option<Self>> {
        private_directory(state)?;
        let mut options = OpenOptions::new();
        let file = platform::with_mode(options.write(true).create(true).truncate(false), 0o600).open(state.join("lock"))?;
        Ok(platform::try_lock_exclusive(&file)?.then(|| Self(Held::File(file))))
    }

    /// A Lease taken: `held` renews it for as long as it is kept.
    pub fn lease(held: Box<dyn std::any::Any>) -> Self {
        Self(Held::Lease(held))
    }
}
