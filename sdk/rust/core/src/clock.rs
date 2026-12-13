//! Where a runtime reads the time and arms the timers it owns — the contract only,
//! twin of `sdk/nodejs/src/clock.ts`'s `Clock`. A backend supplies the readings; this
//! crate holds no I/O.

use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use crate::{Result, Timestamp};

/// The function that disarms one armed timer. Calling it after the timer fired, or a
/// second time, does nothing; dropping it leaves the timer armed.
#[derive(Clone)]
pub struct Disarm {
    action: Arc<Mutex<Option<Box<dyn FnOnce() + Send>>>>,
}

impl Disarm {
    pub fn new(action: impl FnOnce() + Send + 'static) -> Self {
        Self { action: Arc::new(Mutex::new(Some(Box::new(action)))) }
    }

    /// Disarm the timer. Safe from any thread and at any time, once or many.
    pub fn disarm(&self) {
        let action = self.action.lock().unwrap_or_else(PoisonError::into_inner).take();
        if let Some(action) = action {
            action();
        }
    }
}

/// The one-shot function a timer calls; it runs where the clock fires it and returns
/// promptly.
pub type Fire = Box<dyn FnOnce() + Send + 'static>;

/// How [`Clock::schedule`] arms a timer.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ScheduleOptions {
    /// Nothing awaits the timer (a renewal, a sweep, an export interval), so it never
    /// keeps the host's run pending.
    pub background: bool,
}

impl ScheduleOptions {
    /// A timer nothing awaits.
    pub const BACKGROUND: Self = Self { background: true };
}

/// The kernel's clock: what a controller reads the time from and arms its timers on.
/// Readable and armable from any thread.
pub trait Clock: Send + Sync {
    /// The current instant. It may step when the host's wall clock does.
    fn now(&self) -> Result<Timestamp>;

    /// A reading on a timeline that never steps back and has no fixed origin: what a
    /// duration is measured on.
    fn monotonic_now(&self) -> Result<Duration>;

    /// Calls `fire` once, `delay` from now on the monotonic timeline. The returned
    /// [`Disarm`] cancels it; dropping that does not. An armed timer keeps the host's run
    /// pending until it fires or is disarmed; a [`ScheduleOptions::background`] one never
    /// does.
    fn schedule(&self, delay: Duration, fire: Fire, options: ScheduleOptions) -> Result<Disarm>;
}
