//! A front's local slot runs on a real pty (`isatty`, resize) under `tty`, and
//! keeps stdout and stderr apart under `streams`. One test, so this binary's one
//! reaper never takes another test's child.
#![cfg(unix)]

use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::Duration;

use telo_process_containment::{Keeper, Owner, Settings};
use telo_sessions::front::slot::{AppSlot, LocalSlot, SlotEvent};
use telo_sessions::platform::process;
use telo_sessions::slot::protocol::{decode_output_frame, IoMode, OutputStream, RunRequest, SupervisorMessage};
use tokio::sync::mpsc;

fn request(run_id: &str, script: &str, io: IoMode, size: Option<(u16, u16)>) -> RunRequest {
    RunRequest {
        run_id: run_id.into(),
        argv: vec!["/bin/sh".into(), "-c".into(), script.into()],
        env: BTreeMap::new(),
        cwd: ".".into(),
        io,
        size,
    }
}

/// Output per stream until the run ends, and its exit code.
async fn until_exit(events: &mut mpsc::UnboundedReceiver<(String, SlotEvent)>, run_id: &str) -> (BTreeMap<u8, String>, i32) {
    let mut output: BTreeMap<u8, String> = BTreeMap::new();
    loop {
        let (_, event) = tokio::time::timeout(Duration::from_secs(10), events.recv()).await.expect("an event").expect("open");
        match event {
            SlotEvent::Output(frame) => {
                let (_, stream, payload) = decode_output_frame(&frame).unwrap();
                output.entry(stream.code()).or_default().push_str(&String::from_utf8_lossy(payload));
            }
            SlotEvent::Message(SupervisorMessage::Exited { run_id: ended, code, .. }) if ended == run_id => {
                return (output, code.expect("an exit code"));
            }
            SlotEvent::Message(SupervisorMessage::Failed { reason, .. }) => panic!("the run failed: {reason}"),
            SlotEvent::Message(_) => {}
        }
    }
}

async fn wait_for(events: &mut mpsc::UnboundedReceiver<(String, SlotEvent)>, text: &str) -> String {
    let mut seen = String::new();
    while !seen.contains(text) {
        let (_, event) = tokio::time::timeout(Duration::from_secs(10), events.recv()).await.expect("output").expect("open");
        if let SlotEvent::Output(frame) = event {
            seen.push_str(&String::from_utf8_lossy(decode_output_frame(&frame).unwrap().2));
        }
    }
    seen
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn runs_on_a_real_pty_and_keeps_streams_apart() {
    let workspace = tempfile::tempdir().unwrap();
    let (sender, mut events) = mpsc::unbounded_channel();
    let containment = Owner::new(Settings {
        stop_grace: Duration::from_secs(10),
        keeper: Keeper::Program(env!("CARGO_BIN_EXE_supervisor").into()),
        report: Arc::new(|message| eprintln!("{message}")),
    })
    .unwrap();
    let slot: Arc<LocalSlot> = LocalSlot::start("shop".into(), workspace.path().to_path_buf(), sender, containment).unwrap();
    let reaped = Arc::clone(&slot);
    let mut children = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::child()).unwrap();
    tokio::spawn(async move {
        while children.recv().await.is_some() {
            let ended = {
                let _lock = process::spawn_lock();
                process::reap_all().unwrap()
            };
            for (pid, outcome) in ended {
                reaped.child_exited(pid, &outcome);
            }
        }
    });

    let tty = "test -t 0 && test -t 1 && echo TTY; stty size; echo READY; read line; stty size";
    slot.run(request("r1", tty, IoMode::Tty, Some((100, 40))));
    let before = wait_for(&mut events, "READY").await;
    slot.resize(120, 50);
    slot.stdin(b"\n".to_vec());
    let (output, code) = until_exit(&mut events, "r1").await;
    assert_eq!(code, 0);
    assert_eq!(output.keys().copied().collect::<Vec<_>>(), vec![OutputStream::Tty.code()]);
    let text = before + &output[&OutputStream::Tty.code()];
    assert!(text.contains("TTY"), "{text:?}");
    assert!(text.contains("40 100"), "{text:?}");
    assert!(text.ends_with("50 120\r\n"), "{text:?}");

    let streams = "test -t 1 || printf out; printf err >&2; exit 4";
    slot.run(request("r2", streams, IoMode::Streams, None));
    let (output, code) = until_exit(&mut events, "r2").await;
    assert_eq!(code, 4);
    assert_eq!(output.get(&OutputStream::Stdout.code()).map(String::as_str), Some("out"));
    assert_eq!(output.get(&OutputStream::Stderr.code()).map(String::as_str), Some("err"));
}
