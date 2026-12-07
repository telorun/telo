//! The runner protocol's workspace vector set (`packages/runner-protocol/vectors/workspace.json`)
//! against the front's workspace, over a real directory, and a symlink that
//! leaves the workspace.

use std::path::Path;

use base64::Engine;
use serde_json::{json, Value};
use telo_sessions::front::workspace::{judged, normalize, ChangeSet, Workspace, EXCLUDED_NAMES};
use telo_sessions::platform::FsError;

fn vectors() -> Value {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../runner-protocol/vectors/workspace.json");
    serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap()
}

fn content_of(entry: &Value) -> Vec<u8> {
    let content = entry["content"].as_str().unwrap();
    if entry["encoding"] == "base64" {
        base64::engine::general_purpose::STANDARD.decode(content).unwrap()
    } else {
        content.as_bytes().to_vec()
    }
}

#[cfg(unix)]
fn symlink(target: &str, link: &Path) {
    std::os::unix::fs::symlink(target, link).unwrap();
}

#[cfg(windows)]
fn symlink(target: &str, link: &Path) {
    let resolved = link.parent().unwrap().join(target);
    if resolved.is_dir() {
        std::os::windows::fs::symlink_dir(target, link).unwrap();
    } else {
        std::os::windows::fs::symlink_file(target, link).unwrap();
    }
}

fn materialise(root: &Path, entries: &Value) {
    for entry in entries.as_array().unwrap() {
        let target = root.join(entry["path"].as_str().unwrap());
        std::fs::create_dir_all(target.parent().unwrap()).unwrap();
        match entry["kind"].as_str().unwrap() {
            "dir" => std::fs::create_dir_all(&target).unwrap(),
            "symlink" => symlink(entry["target"].as_str().unwrap(), &target),
            _ => std::fs::write(&target, content_of(entry)).unwrap(),
        }
    }
}

/// The directory's state as the vectors write it: files as base64, symlinks by target.
fn snapshot(root: &Path, prefix: &str, out: &mut Vec<Value>) {
    for entry in std::fs::read_dir(root.join(prefix)).unwrap() {
        let entry = entry.unwrap();
        let name = entry.file_name().into_string().unwrap();
        let relative = if prefix.is_empty() { name } else { format!("{prefix}/{name}") };
        let kind = std::fs::symlink_metadata(entry.path()).unwrap().file_type();
        if kind.is_symlink() {
            let target = std::fs::read_link(entry.path()).unwrap().to_string_lossy().replace('\\', "/");
            out.push(json!({ "path": relative, "kind": "symlink", "target": target }));
        } else if kind.is_dir() {
            snapshot(root, &relative, out);
        } else {
            let content = base64::engine::general_purpose::STANDARD.encode(std::fs::read(entry.path()).unwrap());
            out.push(json!({ "path": relative, "kind": "file", "content": content, "encoding": "base64" }));
        }
    }
}

fn state(root: &Path) -> Vec<Value> {
    let mut found = Vec::new();
    snapshot(root, "", &mut found);
    found.sort_by(|a, b| a["path"].as_str().cmp(&b["path"].as_str()));
    found
}

fn expected(entries: &Value) -> Vec<Value> {
    let mut wanted: Vec<Value> = entries
        .as_array()
        .unwrap()
        .iter()
        .filter(|entry| entry["kind"] != "dir")
        .map(|entry| match entry["kind"].as_str().unwrap() {
            "file" => json!({ "path": entry["path"], "kind": "file", "content": base64::engine::general_purpose::STANDARD.encode(content_of(entry)), "encoding": "base64" }),
            _ => entry.clone(),
        })
        .collect();
    wanted.sort_by(|a, b| a["path"].as_str().cmp(&b["path"].as_str()));
    wanted
}

fn refusal_of<T>(result: Result<T, telo_sessions::front::workspace::Refusal>) -> Value {
    match result {
        Ok(_) => panic!("expected a refusal"),
        Err(refusal) => json!({ "status": refusal.status, "code": refusal.code }),
    }
}

#[test]
fn names_the_excluded_names_the_contract_does() {
    assert_eq!(vectors()["excludedNames"], json!(EXCLUDED_NAMES));
}

#[test]
fn paths() {
    for case in vectors()["paths"].as_array().unwrap() {
        let input = case["input"].as_str().unwrap();
        match &case["error"] {
            Value::String(code) => assert_eq!(refusal_of(normalize(input)), json!({ "status": 400, "code": code }), "{input:?}"),
            _ => assert_eq!(normalize(input).unwrap(), case["normalized"].as_str().unwrap(), "{input:?}"),
        }
    }
}

#[test]
fn trees() {
    for case in vectors()["trees"].as_array().unwrap() {
        let root = tempfile::tempdir().unwrap();
        materialise(root.path(), &case["entries"]);
        let tree = Workspace::open(root.path()).unwrap().tree().unwrap();
        assert_eq!(tree, json!({ "files": case["files"] }), "{}", case["name"]);
    }
}

#[test]
fn applies() {
    for case in vectors()["applies"].as_array().unwrap() {
        let root = tempfile::tempdir().unwrap();
        materialise(root.path(), &case["before"]);
        let workspace = Workspace::open(root.path()).unwrap();
        let changes = ChangeSet::from_body(&case["changes"]).unwrap();
        match &case["error"] {
            Value::Null => assert_eq!(workspace.apply(&changes).unwrap(), case["result"], "{}", case["name"]),
            error => assert_eq!(&refusal_of(workspace.apply(&changes)), error, "{}", case["name"]),
        }
        assert_eq!(state(root.path()), expected(&case["after"]), "{}", case["name"]);
    }
}

#[test]
fn reads() {
    for case in vectors()["reads"].as_array().unwrap() {
        let root = tempfile::tempdir().unwrap();
        materialise(root.path(), &case["before"]);
        let workspace = Workspace::open(root.path()).unwrap();
        let read = workspace.read(case["path"].as_str().unwrap(), case["encoding"].as_str());
        match &case["error"] {
            Value::Null => assert_eq!(read.unwrap(), case["result"], "{}", case["name"]),
            error => assert_eq!(&refusal_of(read), error, "{}", case["name"]),
        }
    }
}

#[test]
fn a_symlink_out_of_the_workspace_is_neither_followed_nor_written_through() {
    let outside = tempfile::tempdir().unwrap();
    std::fs::write(outside.path().join("secret.txt"), "s").unwrap();
    let root = tempfile::tempdir().unwrap();
    let away = outside.path().to_str().unwrap();
    symlink(away, &root.path().join("away"));
    symlink(outside.path().join("secret.txt").to_str().unwrap(), &root.path().join("secret.txt"));
    let workspace = Workspace::open(root.path()).unwrap();

    assert_eq!(workspace.tree().unwrap(), json!({ "files": [] }));
    let invalid = json!({ "status": 400, "code": "invalid_path" });
    assert_eq!(refusal_of(workspace.read("away/secret.txt", None)), invalid);
    assert_eq!(refusal_of(workspace.read("secret.txt", None)), invalid);
    for target in ["away/planted.txt", "secret.txt"] {
        let changes = ChangeSet::from_body(&json!({ "write": [{ "path": target, "content": "x" }] })).unwrap();
        assert_eq!(refusal_of(workspace.apply(&changes)), invalid, "{target}");
    }
    assert_eq!(std::fs::read_to_string(outside.path().join("secret.txt")).unwrap(), "s");
    assert!(!outside.path().join("planted.txt").exists());
}

#[test]
fn a_write_finding_no_room_is_refused_as_the_contract_says() {
    let no_room = std::io::Error::from(std::io::ErrorKind::StorageFull);
    let expected = &vectors()["limits"]["noRoom"];
    assert_eq!(&refusal_of::<()>(Err(judged(FsError::io(no_room), "a.txt"))), expected);
}
