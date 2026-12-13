//! Under the native backend a controller's clock is the host's real time: timers
//! fire, a disarm prevents one, and the monotonic reading never steps back. Run with
//! `--features native`.
#![cfg(feature = "native")]

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc::channel;
use std::sync::Arc;
use std::time::Duration;

use telorun_sdk::backend::native::NativeResourceContext;
use telorun_sdk::{Clock, ResourceContext, ScheduleOptions};

fn clock() -> Arc<dyn Clock> {
    // SAFETY: `clock()` reads nothing through the host, so a null table is never dereferenced.
    let ctx = unsafe { NativeResourceContext::new(std::ptr::null()) };
    ctx.clock().expect("the native backend serves a clock")
}

#[test]
fn a_scheduled_timer_fires_after_its_delay() {
    let clock = clock();
    let (fired, hears) = channel();
    clock.schedule(Duration::from_millis(50), Box::new(move || fired.send(()).unwrap()), ScheduleOptions::default()).unwrap();
    assert!(hears.recv_timeout(Duration::from_millis(10)).is_err(), "fired before its delay");
    hears.recv_timeout(Duration::from_secs(5)).expect("the timer fires");
}

#[test]
fn a_disarmed_timer_never_fires_and_a_late_disarm_does_nothing() {
    let clock = clock();
    let count = Arc::new(AtomicUsize::new(0));
    let armed = count.clone();
    let disarm = clock.schedule(Duration::from_millis(50), Box::new(move || { armed.fetch_add(1, Ordering::SeqCst); }), ScheduleOptions::default()).unwrap();
    disarm.disarm();
    disarm.disarm();

    let (fired, hears) = channel();
    let late = clock.schedule(Duration::from_millis(10), Box::new(move || fired.send(()).unwrap()), ScheduleOptions::default()).unwrap();
    hears.recv_timeout(Duration::from_secs(5)).expect("the timer fires");
    late.disarm();

    // The disarmed timer's due instant has passed by the time a later one fired.
    let (after, hears_after) = channel();
    clock.schedule(Duration::from_millis(80), Box::new(move || after.send(()).unwrap()), ScheduleOptions::default()).unwrap();
    hears_after.recv_timeout(Duration::from_secs(5)).unwrap();
    assert_eq!(count.load(Ordering::SeqCst), 0);
}

#[test]
fn the_monotonic_reading_never_decreases() {
    let clock = clock();
    let mut last = clock.monotonic_now().unwrap();
    for _ in 0..1000 {
        let next = clock.monotonic_now().unwrap();
        assert!(next >= last);
        last = next;
    }
}
