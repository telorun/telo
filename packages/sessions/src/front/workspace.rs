//! The workspace routes' contract over the session directory, pinned by the
//! runner protocol's `vectors/workspace.json`: path normalization, the
//! content-hash tree, change sets checked whole before anything is applied, and
//! file reads — never following a symlink. No Node twin — the crate runs where no
//! runtime is; the runner protocol's reference implementation is its test's.

use std::io;
use std::path::Path;

use aws_lc_rs::digest::{Context, SHA256};
use base64::Engine;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::platform::fs::Root;
use crate::platform::{FsError, PathState};

/// Never listed by the tree, at any depth (the runner protocol's `WORKSPACE_EXCLUDED_NAMES`).
pub const EXCLUDED_NAMES: [&str; 3] = ["node_modules", ".telo", ".git"];

/// One member a request got wrong: a JSON pointer beginning `/body`, `/query/<name>` or `/path/<parameter>`.
#[derive(Debug, PartialEq, Eq)]
pub struct Failure {
    pub pointer: String,
    pub code: &'static str,
    pub message: String,
}

/// A workspace refusal: the HTTP status and the runner protocol's problem `code`,
/// with `message` as its `detail` and the failing members when it names any.
#[derive(Debug, PartialEq, Eq)]
pub struct Refusal {
    pub status: u16,
    pub code: &'static str,
    pub message: String,
    pub errors: Vec<Failure>,
}

impl Refusal {
    fn new(status: u16, code: &'static str, message: impl Into<String>) -> Refusal {
        Refusal { status, code, message: message.into(), errors: Vec::new() }
    }
}

fn invalid(message: impl Into<String>) -> Refusal {
    Refusal::new(400, "invalid_path", message)
}

fn failed(error: impl std::fmt::Display) -> Refusal {
    Refusal::new(500, "workspace_failed", format!("the workspace could not be read or written: {error}"))
}

fn failure(pointer: impl Into<String>, code: &'static str, message: impl Into<String>) -> Failure {
    Failure { pointer: pointer.into(), code, message: message.into() }
}

/// A path normalized as POSIX: `.`/`..` segments and repeated or trailing `/`
/// collapse, a leading `/` is stripped; empty, `.`, an escaping `..`, NUL or `\` refuse.
pub fn normalize(input: &str) -> Result<String, Refusal> {
    if input.contains('\0') || input.contains('\\') {
        return Err(invalid(format!("{input:?} holds a NUL or a backslash")));
    }
    let mut parts: Vec<&str> = Vec::new();
    for segment in input.split('/') {
        match segment {
            "" | "." => {}
            ".." => {
                if parts.pop().is_none() {
                    return Err(invalid(format!("{input:?} leaves the workspace")));
                }
            }
            other => parts.push(other),
        }
    }
    if parts.is_empty() {
        return Err(invalid(format!("{input:?} names no file of the workspace")));
    }
    Ok(parts.join("/"))
}

/// A path a client names: normalized, and refused when any segment is an
/// excluded name — those are outside the workspace contract in every direction.
pub fn client_path(input: &str) -> Result<String, Refusal> {
    let path = normalize(input)?;
    if let Some(excluded) = path.split('/').find(|segment| EXCLUDED_NAMES.contains(segment)) {
        return Err(invalid(format!("{path} passes through '{excluded}', which the workspace contract excludes")));
    }
    Ok(path)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WriteEntry {
    pub path: String,
    pub content: String,
    #[serde(default)]
    pub encoding: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ChangeSet {
    #[serde(default)]
    pub write: Vec<WriteEntry>,
    #[serde(default)]
    pub delete: Vec<String>,
}

/// `400 validation_failed`, naming every failing member by JSON pointer.
pub fn validation_failed(errors: Vec<Failure>) -> Refusal {
    let message = errors.iter().map(|error| format!("{}: {}", error.pointer, error.message)).collect::<Vec<_>>().join("; ");
    Refusal { status: 400, code: "validation_failed", message, errors }
}

impl ChangeSet {
    /// A change-set body checked against the runner protocol's `WorkspaceChangeSet`.
    pub fn from_body(body: &Value) -> Result<ChangeSet, Refusal> {
        let mut failures: Vec<Failure> = Vec::new();
        let Some(object) = body.as_object() else {
            return Err(validation_failed(vec![failure("/body", "type", "must be an object")]));
        };
        for key in object.keys().filter(|key| *key != "write" && *key != "delete") {
            failures.push(failure(format!("/body/{key}"), "unknown_member", "is not a member of a change set"));
        }
        let mut write = Vec::new();
        match object.get("write") {
            None => {}
            Some(Value::Array(entries)) => {
                for (index, entry) in entries.iter().enumerate() {
                    let Some(entry) = entry.as_object() else {
                        failures.push(failure(format!("/body/write/{index}"), "type", "must be an object"));
                        continue;
                    };
                    for key in entry.keys().filter(|key| !["path", "content", "encoding"].contains(&key.as_str())) {
                        failures.push(failure(format!("/body/write/{index}/{key}"), "unknown_member", "is not a member of a write"));
                    }
                    let text = |name: &str, failures: &mut Vec<Failure>| match entry.get(name) {
                        Some(Value::String(text)) => Some(text.clone()),
                        Some(_) => {
                            failures.push(failure(format!("/body/write/{index}/{name}"), "type", "must be a string"));
                            None
                        }
                        None => {
                            failures.push(failure(format!("/body/write/{index}/{name}"), "required", "is required"));
                            None
                        }
                    };
                    let path = text("path", &mut failures);
                    let content = text("content", &mut failures);
                    let encoding = match entry.get("encoding") {
                        None => None,
                        Some(Value::String(encoding)) if encoding == "utf8" || encoding == "base64" => Some(encoding.clone()),
                        Some(_) => {
                            failures.push(failure(format!("/body/write/{index}/encoding"), "enum", "must be \"utf8\" or \"base64\""));
                            None
                        }
                    };
                    if let (Some(path), Some(content)) = (path, content) {
                        write.push(WriteEntry { path, content, encoding });
                    }
                }
            }
            Some(_) => failures.push(failure("/body/write", "type", "must be an array")),
        }
        let mut delete = Vec::new();
        match object.get("delete") {
            None => {}
            Some(Value::Array(paths)) => {
                for (index, path) in paths.iter().enumerate() {
                    match path {
                        Value::String(path) => delete.push(path.clone()),
                        _ => failures.push(failure(format!("/body/delete/{index}"), "type", "must be a string")),
                    }
                }
            }
            Some(_) => failures.push(failure("/body/delete", "type", "must be an array")),
        }
        if failures.is_empty() {
            Ok(ChangeSet { write, delete })
        } else {
            Err(validation_failed(failures))
        }
    }
}

pub struct Workspace {
    root: Root,
}

fn decode(content: &str, encoding: Option<&str>, index: usize) -> Result<Vec<u8>, Refusal> {
    match encoding {
        None | Some("utf8") => Ok(content.as_bytes().to_vec()),
        Some("base64") => base64::engine::general_purpose::STANDARD
            .decode(content)
            .map_err(|_| validation_failed(vec![failure(format!("/body/write/{index}/content"), "format", "is not base64")])),
        Some(_) => Err(validation_failed(vec![failure(format!("/body/write/{index}/encoding"), "enum", "must be utf8 or base64")])),
    }
}

/// What a failed no-follow file operation on `path` answers.
pub fn judged(error: FsError, path: &str) -> Refusal {
    match error {
        FsError::Symlink => invalid(format!("{path} passes through a symlink")),
        FsError::WrongKind => invalid(format!("{path} names a directory or a special file")),
        FsError::NotFound => Refusal::new(404, "not_found", format!("{path} does not exist")),
        FsError::StorageFull(error) => Refusal::new(507, "storage_full", format!("the workspace has no room left: {error}")),
        FsError::Io(error) => failed(error),
    }
}

impl Workspace {
    pub fn open(dir: &Path) -> io::Result<Workspace> {
        Ok(Workspace { root: Root::open(dir)? })
    }

    /// Every regular file outside the excluded names, by the UTF-8 bytes of its path.
    pub fn tree(&self) -> Result<Value, Refusal> {
        let mut files: Vec<(String, String)> = Vec::new();
        let mut buffer = vec![0u8; 64 * 1024];
        self.root
            .walk(&EXCLUDED_NAMES, &mut |file| {
                let mut hasher = Context::new(&SHA256);
                loop {
                    let read = file.reader.read(&mut buffer)?;
                    if read == 0 {
                        break;
                    }
                    hasher.update(&buffer[..read]);
                }
                let hash: String = hasher.finish().as_ref().iter().map(|byte| format!("{byte:02x}")).collect();
                files.push((file.path.to_string(), hash));
                Ok(())
            })
            .map_err(failed)?;
        files.sort_by(|a, b| a.0.as_bytes().cmp(b.0.as_bytes()));
        Ok(json!({ "files": files.into_iter().map(|(path, hash)| json!({ "path": path, "hash": hash })).collect::<Vec<_>>() }))
    }

    /// Refuses a path whose existing components include a symlink (the last one
    /// too when `leaf`), or a component that is not a directory where one must be.
    fn check(&self, path: &str, leaf: bool) -> Result<(), Refusal> {
        let parts: Vec<&str> = path.split('/').collect();
        let judged_parts = if leaf { &parts[..] } else { &parts[..parts.len() - 1] };
        if judged_parts.is_empty() {
            return Ok(());
        }
        match self.root.state(judged_parts).map_err(failed)? {
            PathState::Symlink(_) => Err(invalid(format!("{path} passes through a symlink"))),
            PathState::NotDirectory(_) => Err(invalid(format!("{path} passes through a file"))),
            PathState::Directory if leaf => Err(invalid(format!("{path} is a directory"))),
            PathState::Directory if !leaf && judged_parts.len() < parts.len() => Ok(()),
            PathState::File if !leaf => Err(invalid(format!("{path} passes through a file"))),
            PathState::Other if leaf => Err(invalid(format!("{path} is not a regular file"))),
            PathState::Other => Err(invalid(format!("{path} passes through a special file"))),
            _ => Ok(()),
        }
    }

    /// Checks the whole change set, then writes and deletes.
    pub fn apply(&self, changes: &ChangeSet) -> Result<Value, Refusal> {
        let mut writes = Vec::with_capacity(changes.write.len());
        // Shape first: every content decodes before any path is judged.
        let mut decoded = Vec::with_capacity(changes.write.len());
        for (index, entry) in changes.write.iter().enumerate() {
            decoded.push(decode(&entry.content, entry.encoding.as_deref(), index)?);
        }
        for (entry, bytes) in changes.write.iter().zip(decoded) {
            let path = client_path(&entry.path)?;
            self.check(&path, true)?;
            writes.push((path, bytes));
        }
        let mut deletes = Vec::with_capacity(changes.delete.len());
        for raw in &changes.delete {
            let path = client_path(raw)?;
            self.check(&path, false)?;
            let parts: Vec<&str> = path.split('/').collect();
            if self.root.state(&parts).map_err(failed)? == PathState::Directory {
                return Err(invalid(format!("{path} is a directory; a delete names a file")));
            }
            deletes.push(path);
        }
        for (path, bytes) in &writes {
            let parts: Vec<&str> = path.split('/').collect();
            self.root.write_file(&parts, bytes).map_err(|error| judged(error, path))?;
        }
        for path in &deletes {
            let parts: Vec<&str> = path.split('/').collect();
            self.root.remove(&parts).map_err(|error| judged(error, path))?;
        }
        Ok(json!({ "written": writes.len(), "deleted": deletes.len() }))
    }

    pub fn read(&self, raw: &str, encoding: Option<&str>) -> Result<Value, Refusal> {
        let path = client_path(raw)?;
        let base64 = match encoding {
            None | Some("utf8") => false,
            Some("base64") => true,
            Some(_) => return Err(validation_failed(vec![failure("/query/encoding", "enum", "must be utf8 or base64")])),
        };
        self.check_read(&path)?;
        let parts: Vec<&str> = path.split('/').collect();
        let bytes = self.root.read_file(&parts).map_err(|error| match error {
            FsError::WrongKind => Refusal::new(404, "not_found", format!("{path} is not a file")),
            other => judged(other, &path),
        })?;
        let content = if base64 {
            base64::engine::general_purpose::STANDARD.encode(&bytes)
        } else {
            String::from_utf8_lossy(&bytes).into_owned()
        };
        Ok(json!({ "content": content, "size": bytes.len() }))
    }

    fn check_read(&self, path: &str) -> Result<(), Refusal> {
        let parts: Vec<&str> = path.split('/').collect();
        match self.root.state(&parts).map_err(failed)? {
            PathState::Symlink(_) => Err(invalid(format!("{path} passes through a symlink"))),
            PathState::File => Ok(()),
            _ => Err(Refusal::new(404, "not_found", format!("{path} is not a file of the workspace"))),
        }
    }

    /// Marks an app's entry changed, which its `--watch` reloads on.
    pub fn touch(&self, raw: &str) -> Result<(), Refusal> {
        let path = normalize(raw)?;
        let parts: Vec<&str> = path.split('/').collect();
        self.root.touch(&parts).map_err(|error| judged(error, &path))
    }
}
