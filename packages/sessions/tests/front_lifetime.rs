//! A front never outlives six hours from its workload's creation: it refuses to
//! start past them, and stops when they run out.

use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

fn front(created_at: time::OffsetDateTime) -> std::process::Child {
    let workspace = std::env::temp_dir();
    let created = created_at.format(&time::format_description::well_known::Rfc3339).unwrap();
    Command::new(env!("CARGO_BIN_EXE_supervisor"))
        .args(["front", "--workspace", workspace.to_str().unwrap()])
        .env("TELO_FRONT_LISTEN", "127.0.0.1:0")
        .env("TELO_FRONT_CONTROL_LISTEN", "127.0.0.1:0")
        .env("TELO_FRONT_TOKEN", "t")
        .env("TELO_FRONT_CREATED_AT", created)
        .stderr(Stdio::null())
        .spawn()
        .unwrap()
}

fn exit_within(child: &mut std::process::Child, within: Duration) -> Option<i32> {
    let deadline = Instant::now() + within;
    while Instant::now() < deadline {
        if let Some(status) = child.try_wait().unwrap() {
            return status.code();
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    let _ = child.kill();
    panic!("the front was still running after {within:?}");
}

#[test]
fn refuses_to_start_past_its_lifetime() {
    let mut child = front(time::OffsetDateTime::now_utc() - time::Duration::hours(7));
    assert_eq!(exit_within(&mut child, Duration::from_secs(5)), Some(3));
}

#[test]
fn stops_when_its_lifetime_runs_out() {
    let started = Instant::now();
    let mut child = front(time::OffsetDateTime::now_utc() - time::Duration::hours(6) + time::Duration::seconds(2));
    assert_eq!(exit_within(&mut child, Duration::from_secs(10)), Some(3));
    assert!(started.elapsed() >= Duration::from_secs(1), "it ran until its lifetime ended");
}
