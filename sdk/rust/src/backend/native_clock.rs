//! The native backend's clock: the host's real time. System time, a monotonic
//! `Instant` reading and one timer thread shared by every armed timer, which holds
//! nothing open — it is a daemon of the process.

use std::cmp::Reverse;
use std::collections::{BinaryHeap, HashMap};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::{Arc, Condvar, Mutex, OnceLock, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

use crate::{Clock, ControllerError, Disarm, Fire, Result, ScheduleOptions, Timestamp};

#[derive(Default)]
struct Armed {
    due: BinaryHeap<Reverse<(Instant, u64)>>,
    fires: HashMap<u64, Fire>,
    next: u64,
}

struct Timers {
    armed: Mutex<Armed>,
    wake: Condvar,
}

impl Timers {
    fn lock(&self) -> std::sync::MutexGuard<'_, Armed> {
        self.armed.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn run(&self) {
        let mut armed = self.lock();
        loop {
            let now = Instant::now();
            let mut ready = Vec::new();
            while let Some(&Reverse((due, id))) = armed.due.peek() {
                if due > now {
                    break;
                }
                armed.due.pop();
                // A disarmed timer left its heap entry behind.
                if let Some(fire) = armed.fires.remove(&id) {
                    ready.push(fire);
                }
            }
            if !ready.is_empty() {
                drop(armed);
                for fire in ready {
                    if catch_unwind(AssertUnwindSafe(fire)).is_err() {
                        eprintln!("telo: a timer armed on a Rust controller's clock panicked while firing");
                    }
                }
                armed = self.lock();
                continue;
            }
            armed = match armed.due.peek() {
                Some(&Reverse((due, _))) => {
                    self.wake.wait_timeout(armed, due.saturating_duration_since(now)).unwrap_or_else(PoisonError::into_inner).0
                }
                None => self.wake.wait(armed).unwrap_or_else(PoisonError::into_inner),
            };
        }
    }
}

fn timers() -> Result<&'static Arc<Timers>> {
    static TIMERS: OnceLock<Arc<Timers>> = OnceLock::new();
    if let Some(timers) = TIMERS.get() {
        return Ok(timers);
    }
    let timers = Arc::new(Timers { armed: Mutex::new(Armed::default()), wake: Condvar::new() });
    let running = timers.clone();
    thread::Builder::new()
        .name("telo clock".into())
        .spawn(move || running.run())
        .map_err(|err| ControllerError::new("ERR_CLOCK_UNAVAILABLE", format!("could not start the timer thread: {err}")))?;
    // Losing the race leaves a spare thread parked on its own unreachable state.
    Ok(TIMERS.get_or_init(|| timers))
}

fn origin() -> Instant {
    static ORIGIN: OnceLock<Instant> = OnceLock::new();
    *ORIGIN.get_or_init(Instant::now)
}

/// The system clock, as the SDK's instant.
pub fn system_now() -> Result<Timestamp> {
    let since = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|err| ControllerError::new("ERR_CLOCK_UNREADABLE", format!("the system clock is before the Unix epoch: {err}")))?;
    Timestamp::from_unix_nanos(since.as_nanos() as i128)
        .ok_or_else(|| ControllerError::new("ERR_CLOCK_UNREADABLE", "the system clock is outside the range of a timestamp"))
}

/// The host's real time, which is the Rust kernel's clock: it refuses
/// `TELO_HOST_CLOCK_START`, so nothing shifts it.
pub struct NativeClock;

impl Clock for NativeClock {
    fn now(&self) -> Result<Timestamp> {
        system_now()
    }

    fn monotonic_now(&self) -> Result<Duration> {
        Ok(origin().elapsed())
    }

    // A synchronous kernel's caller blocks on what it awaits, so every timer is already
    // pending work and `background` changes nothing here.
    #[allow(unused_variables)]
    fn schedule(&self, delay: Duration, fire: Fire, options: ScheduleOptions) -> Result<Disarm> {
        let timers = timers()?.clone();
        let due = Instant::now().checked_add(delay).ok_or_else(|| {
            ControllerError::new("ERR_CLOCK_UNAVAILABLE", "the delay is past the end of the monotonic timeline")
        })?;
        let id = {
            let mut armed = timers.lock();
            let id = armed.next;
            armed.next += 1;
            armed.fires.insert(id, fire);
            armed.due.push(Reverse((due, id)));
            id
        };
        timers.wake.notify_one();
        Ok(Disarm::new(move || {
            timers.lock().fires.remove(&id);
        }))
    }
}
