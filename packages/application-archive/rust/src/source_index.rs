use std::fmt;
use std::io::{self, Write};

use serde::de::{IgnoredAny, MapAccess};
use serde::Serialize;

use crate::errors::{malformed, ArchiveError};
use crate::index_file::{holds_lone_surrogate_escape, Expecting, Scalar, Shape, Value};
use crate::paths::{path_violation, quoted};

/// The path of the index, the first entry of a source archive.
pub const SOURCE_INDEX_PATH: &str = "telo-source.json";
/// Every other path of a source archive sits below this directory: the workspace's root.
pub const SOURCE_ROOT: &str = "src";
/// Directory names a source archive never holds at any depth.
pub const SOURCE_EXCLUDED_NAMES: [&str; 3] = ["node_modules", ".telo", ".git"];

/// `telo-source.json`, format 1: which file of the workspace is the application.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SourceIndex {
    /// The application's manifest, `src/…`, a file of the archive.
    pub entry: String,
}

#[derive(Serialize)]
struct Document<'a> {
    format: u8,
    entry: &'a str,
}

fn invalid(message: impl fmt::Display) -> ArchiveError {
    malformed("index-invalid", format!("{SOURCE_INDEX_PATH}: {message}"))
}

pub(crate) fn below_source_root(path: &str) -> bool {
    path.strip_prefix(SOURCE_ROOT).is_some_and(|rest| rest.starts_with('/'))
}

/// The excluded directory `path` lies in, if any.
pub fn excluded_source_name(path: &str) -> Option<&'static str> {
    path.split('/').find_map(|segment| SOURCE_EXCLUDED_NAMES.into_iter().find(|name| *name == segment))
}

/// Holds a source index to its rules; every refusal is `archive_malformed`.
pub fn validate_source_index(index: &SourceIndex) -> Result<(), ArchiveError> {
    let entry = &index.entry;
    if entry.is_empty() {
        return Err(invalid("entry must be a non-empty string."));
    }
    if let Some(violation) = path_violation(entry) {
        return Err(invalid(format_args!("entry {} is refused ({violation}).", quoted(entry))));
    }
    if !below_source_root(entry) {
        return Err(invalid(format_args!("entry {} is not below {SOURCE_ROOT}/.", quoted(entry))));
    }
    Ok(())
}

/// The one serialization of a source index: fixed member order, two-space indent, a final newline.
pub fn serialize_source_index(index: &SourceIndex) -> Vec<u8> {
    let mut out = Vec::new();
    write_index(index, &mut out).expect("a Vec takes every byte");
    out
}

fn write_index(index: &SourceIndex, out: &mut impl Write) -> io::Result<()> {
    serde_json::to_writer_pretty(&mut *out, &Document { format: 1, entry: &index.entry })?;
    out.write_all(b"\n")
}

/// Parses a source index's bytes and holds them to the one serialization, so one content has one digest.
pub fn parse_source_index(bytes: &[u8]) -> Result<SourceIndex, ArchiveError> {
    let text = std::str::from_utf8(bytes).map_err(|_| invalid("the document is not JSON."))?;
    let read = serde_json::from_str::<Value<RawDocument>>(text).map_err(|_| invalid("the document is not JSON."))?;
    if holds_lone_surrogate_escape(text) {
        return Err(invalid("a string holds a lone surrogate."));
    }
    let Value::Held(document) = read else {
        return Err(invalid("the document must be an object."));
    };
    if !matches!(document.format, Some(Value::Held(Scalar::Number(format))) if format == 1.0) {
        let shown = match document.format {
            Some(Value::Held(Scalar::Number(format))) => format.to_string(),
            Some(Value::Held(Scalar::Text(format))) => quoted(&format),
            Some(Value::Other) => "given".to_owned(),
            None => "missing and".to_owned(),
        };
        return Err(malformed("index-format-unsupported", format!("{SOURCE_INDEX_PATH}: format {shown} is not 1.")));
    }
    let entry = match document.entry {
        Some(Value::Held(Scalar::Text(entry))) => entry,
        _ => return Err(invalid("entry must be a non-empty string.")),
    };
    let index = SourceIndex { entry };
    validate_source_index(&index)?;
    let mut left = bytes;
    if write_index(&index, &mut Expecting(&mut left)).is_err() || !left.is_empty() {
        return Err(malformed(
            "index-not-canonical",
            format!("{SOURCE_INDEX_PATH}: the document is not the one serialization of its content."),
        ));
    }
    Ok(index)
}

/// The document as it is read: only what the rules name is kept.
#[derive(Default)]
struct RawDocument {
    format: Option<Value<Scalar>>,
    entry: Option<Value<Scalar>>,
}

impl Shape for RawDocument {
    fn map<'de, A: MapAccess<'de>>(mut map: A) -> Result<Value<Self>, A::Error> {
        let mut document = Self::default();
        while let Some(key) = map.next_key::<String>()? {
            match key.as_str() {
                "format" => document.format = Some(map.next_value()?),
                "entry" => document.entry = Some(map.next_value()?),
                _ => _ = map.next_value::<IgnoredAny>()?,
            }
        }
        Ok(Value::Held(document))
    }
}
