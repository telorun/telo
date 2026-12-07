//! The executable as a shell starts it: with `--quit-on-stdin-close`, a root another server holds is refused
//! `root_in_use` before anything is laid down, so a plain checkout's build answers it too.

use std::process::{Command, Stdio};

use telo_studio_server::root::Root;

#[test]
fn a_held_root_is_refused_root_in_use_when_the_caller_owns_the_server() {
    let directory = tempfile::tempdir().unwrap();
    let root = Root::at(directory.path().join("root"));
    root.make().unwrap();
    let _held = root.lock().unwrap().expect("the root is free");
    let output = Command::new(env!("CARGO_BIN_EXE_telo-studio-server"))
        .args(["--quit-on-stdin-close", "--no-open", "-o", "json", "--state-dir"])
        .arg(root.path())
        .stdin(Stdio::null())
        .output()
        .unwrap();
    assert_eq!(output.status.code(), Some(1));
    let message = format!(
        "{} is held by another telo-studio-server. Quit it, or start with another --state-dir.",
        root.path().display()
    );
    let line: serde_json::Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(line, serde_json::json!({ "error": { "code": "root_in_use", "message": message } }));
    assert_eq!(String::from_utf8(output.stderr).unwrap(), format!("error root_in_use: {message}\n"));
}

#[test]
fn version_prints_the_version_alone() {
    let output = Command::new(env!("CARGO_BIN_EXE_telo-studio-server")).arg("version").output().unwrap();
    assert_eq!(output.status.code(), Some(0));
    assert_eq!(String::from_utf8(output.stdout).unwrap(), format!("{}\n", env!("CARGO_PKG_VERSION")));
    assert_eq!(output.stderr, b"");
}
