//! The `!native-path` engine, mirroring `../../../nodejs/src/engines/native-path.ts`: what a
//! `native:` entry ships for the running platform, named by the entry and a path inside it.
//! It claims no file and reports nothing: the analyzer judges the whole tag over
//! [`parse_native_path`], its grammar, and the kernel resolves it at resource creation.

use serde_json::{json, Value};
use telorun_cel_value::es_trim;

use crate::cel::verdict_codes::TemplatingError;
use crate::engine::{AnalyzeEnv, AnalyzeResult, CompileEnv, CompileOutcome, TemplatingEngine};
use crate::engines::include::{has_uri_scheme, is_glob_char};

/// Engine name for the tag naming what a `native:` entry ships, `!native-path`.
pub const NATIVE_PATH_ENGINE: &str = "native-path";

/// What a `!native-path` source names: a `native:` entry's name, and a path inside a
/// directory entry (`/` separated, `.` and `..` folded out) when it goes on.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NativePathTarget {
    pub name: String,
    pub path: Option<String>,
}

/// Read `<name>[/<path>]`, or say why the source is not that. Pure string work: `..` past the
/// entry is an escape wherever the entry's files are, and which names there are is the
/// caller's to know.
pub fn parse_native_path(source: &str) -> Result<NativePathTarget, String> {
    let raw = es_trim(source);
    if raw.is_empty() {
        return Err(
            "!native-path names nothing. Write a native: entry's name, and a path inside it where the entry is a directory."
                .to_string(),
        );
    }
    let refuse = |why: String| Err(format!("!native-path '{raw}' {why}"));
    if has_uri_scheme(raw) || raw.starts_with(['/', '\\']) {
        return refuse("is a location of its own. Start it with the name of a native: entry.".into());
    }
    if raw.contains(is_glob_char) {
        return refuse("looks like a pattern. It names one file or directory.".into());
    }
    let mut segments = raw.split(['/', '\\']);
    let name = segments.next().unwrap_or_default();
    if !is_native_name(name) {
        return refuse(format!(
            "starts with '{name}', which cannot name a native: entry. A name is lowercase letters, digits, '.', '-' or '_', starting with a letter or digit."
        ));
    }
    let mut out: Vec<&str> = Vec::new();
    for segment in segments {
        match segment {
            "" | "." => {}
            ".." => {
                if out.pop().is_none() {
                    return refuse(format!("climbs out of the native entry {name}."));
                }
            }
            other => out.push(other),
        }
    }
    Ok(NativePathTarget { name: name.to_string(), path: (!out.is_empty()).then(|| out.join("/")) })
}

/// `^[a-z0-9][a-z0-9_.-]*$`: a `native:` entry's name, as the block's own reader accepts one.
fn is_native_name(name: &str) -> bool {
    let plain = |b: u8| b.is_ascii_lowercase() || b.is_ascii_digit();
    name.bytes().next().is_some_and(plain) && name.bytes().all(|b| plain(b) || matches!(b, b'_' | b'.' | b'-'))
}

pub struct NativePathEngine;

impl TemplatingEngine for NativePathEngine {
    fn name(&self) -> &'static str {
        NATIVE_PATH_ENGINE
    }

    #[allow(unused_variables)]
    fn compile(&self, source: &str, env: &CompileEnv<'_>) -> Result<CompileOutcome, TemplatingError> {
        Ok(CompileOutcome::Unchanged)
    }

    fn produced_type(&self) -> Option<Value> {
        Some(json!({ "type": "string", "x-telo-type": "Telo.HostPath" }))
    }

    #[allow(unused_variables)]
    fn analyze(&self, source: &str, env: &AnalyzeEnv<'_>) -> AnalyzeResult {
        AnalyzeResult::default()
    }
}
