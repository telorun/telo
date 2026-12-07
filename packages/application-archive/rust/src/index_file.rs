use std::fmt;
use std::io::{self, Write};

use serde::de::{Deserialize, Deserializer, IgnoredAny, MapAccess, SeqAccess, Visitor};
use serde::Serialize;

use crate::errors::{malformed, ArchiveError};
use crate::paths::{path_violation, quoted};

/// The path of the index, the first entry of an application archive.
pub const INDEX_PATH: &str = "telo-archive.json";
/// Every other path of an application archive sits below this directory.
pub const APP_ROOT: &str = "app";
const MAX_INDEX_BYTES: u64 = 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ArchiveModuleKind {
    Application,
    Library,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ArchiveModule {
    /// `app/…/telo.yaml`
    pub path: String,
    pub name: String,
    pub kind: ArchiveModuleKind,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ArchiveApplication {
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
}

/// `telo-archive.json`, format 1. It holds no timestamp, host, absolute path or git fact.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ArchiveIndex {
    /// The telo version that built the archive.
    pub built_by: String,
    pub application: ArchiveApplication,
    /// The root application's `telo.yaml`, one of `modules`.
    pub entry: String,
    /// Sorted by path.
    pub modules: Vec<ArchiveModule>,
}

/// The document's members in the order they are written.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Document<'a> {
    format: u8,
    built_by: &'a str,
    application: &'a ArchiveApplication,
    entry: &'a str,
    modules: &'a [ArchiveModule],
}

fn invalid(message: impl fmt::Display) -> ArchiveError {
    malformed("index-invalid", format!("{INDEX_PATH}: {message}"))
}

pub(crate) fn assert_index_size(bytes: u64, path: &str) -> Result<(), ArchiveError> {
    if bytes > MAX_INDEX_BYTES {
        return Err(malformed("index-invalid", format!("{path} is larger than {MAX_INDEX_BYTES} bytes.")));
    }
    Ok(())
}

fn non_empty(text: &str, place: &str) -> Result<(), ArchiveError> {
    if text.is_empty() {
        return Err(invalid(format_args!("{place} must be a non-empty string.")));
    }
    Ok(())
}

fn app_path(path: &str, place: &str) -> Result<(), ArchiveError> {
    non_empty(path, place)?;
    if let Some(violation) = path_violation(path) {
        return Err(invalid(format_args!("{place} {} is refused ({violation}).", quoted(path))));
    }
    if !below_app_root(path) {
        return Err(invalid(format_args!("{place} {} is not below {APP_ROOT}/.", quoted(path))));
    }
    Ok(())
}

pub(crate) fn below_app_root(path: &str) -> bool {
    path.strip_prefix(APP_ROOT).is_some_and(|rest| rest.starts_with('/'))
}

/// Holds an index to its rules; every refusal is `archive_malformed`.
pub fn validate_archive_index(index: &ArchiveIndex) -> Result<(), ArchiveError> {
    non_empty(&index.built_by, "builtBy")?;
    non_empty(&index.application.name, "application.name")?;
    if let Some(version) = &index.application.version {
        non_empty(version, "application.version")?;
    }
    app_path(&index.entry, "entry")?;
    for (i, module) in index.modules.iter().enumerate() {
        app_path(&module.path, &format!("modules[{i}].path"))?;
        non_empty(&module.name, &format!("modules[{i}].name"))?;
    }
    if index.modules.windows(2).any(|pair| pair[0].path >= pair[1].path) {
        return Err(invalid("modules must be sorted by path, without duplicates."));
    }
    let root = index.modules.iter().find(|module| module.path == index.entry);
    if root.map(|module| module.kind) != Some(ArchiveModuleKind::Application) {
        return Err(invalid("entry must be the path of a listed application module."));
    }
    Ok(())
}

/// The one serialization of an index: fixed member order, two-space indent, a final newline. The
/// modules are written in the order held, which is by path in a valid index.
pub fn serialize_archive_index(index: &ArchiveIndex) -> Vec<u8> {
    let mut out = Vec::new();
    write_index(index, &mut out).expect("a Vec takes every byte");
    out
}

fn write_index(index: &ArchiveIndex, out: &mut impl Write) -> io::Result<()> {
    let document = Document {
        format: 1,
        built_by: &index.built_by,
        application: &index.application,
        entry: &index.entry,
        modules: &index.modules,
    };
    serde_json::to_writer_pretty(&mut *out, &document)?;
    out.write_all(b"\n")
}

/// Parses an index's bytes and holds them to the one serialization, so one content has one digest.
pub fn parse_archive_index(bytes: &[u8]) -> Result<ArchiveIndex, ArchiveError> {
    let not_json = |_| invalid("the document is not JSON.");
    let text = std::str::from_utf8(bytes).map_err(|_| invalid("the document is not JSON."))?;
    let read = serde_json::from_str::<Value<RawDocument>>(text).map_err(not_json)?;
    if holds_lone_surrogate_escape(text) {
        return Err(invalid("a string holds a lone surrogate."));
    }
    let document = match read {
        Value::Held(document) => document,
        Value::Other => return Err(invalid("the document must be an object.")),
    };
    let index = document.into_index()?;
    validate_archive_index(&index)?;
    let mut left = bytes;
    if write_index(&index, &mut Expecting(&mut left)).is_err() || !left.is_empty() {
        return Err(malformed(
            "index-not-canonical",
            format!("{INDEX_PATH}: the document is not the one serialization of its content."),
        ));
    }
    Ok(index)
}

/// Whether a string of `json`, which is well-formed, escapes half of a surrogate pair. What is skipped
/// while the document is read is never decoded, so its escapes are looked at here.
pub(crate) fn holds_lone_surrogate_escape(json: &str) -> bool {
    let bytes = json.as_bytes();
    let mut at = 0;
    let mut high = None;
    while at < bytes.len() {
        let mut next = at + 1;
        let mut unit = None;
        if bytes[at] == b'\\' {
            next = at + 2;
            if bytes.get(at + 1) == Some(&b'u') {
                next = at + 6;
                unit = json.get(at + 2..next).and_then(|hex| u16::from_str_radix(hex, 16).ok());
            }
        }
        match (high, unit) {
            (Some(end), Some(0xdc00..=0xdfff)) if end == at => high = None,
            (Some(_), _) | (None, Some(0xdc00..=0xdfff)) => return true,
            (None, Some(0xd800..=0xdbff)) => high = Some(next),
            (None, _) => {}
        }
        at = next;
    }
    false
}

/// Refuses the first byte written that is not the next one expected.
pub(crate) struct Expecting<'a, 'b>(pub(crate) &'a mut &'b [u8]);

impl Write for Expecting<'_, '_> {
    fn write(&mut self, data: &[u8]) -> io::Result<usize> {
        *self.0 = self.0.strip_prefix(data).ok_or(io::ErrorKind::InvalidData)?;
        Ok(data.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

/// The document as it is read: only what the rules name is kept, so an index costs no more than its
/// own bytes whatever it holds. A member written twice is its last value, as in any JSON reader.
#[derive(Default)]
struct RawDocument {
    format: Member<Scalar>,
    built_by: Member<Scalar>,
    application: Member<RawApplication>,
    entry: Member<Scalar>,
    modules: Member<RawModules>,
}

#[derive(Default)]
struct RawApplication {
    name: Member<Scalar>,
    version: Member<Scalar>,
}

#[derive(Default)]
struct RawModule {
    path: Member<Scalar>,
    name: Member<Scalar>,
    kind: Member<Scalar>,
}

/// The modules read so far, or the first that is refused.
type RawModules = Result<Vec<ArchiveModule>, ArchiveError>;

type Member<T> = Option<Value<T>>;

/// A JSON value of the kind a member holds, or any other.
pub(crate) enum Value<T> {
    Held(T),
    Other,
}

pub(crate) enum Scalar {
    Text(String),
    Number(f64),
}

fn text(member: Member<Scalar>, place: &str) -> Result<String, ArchiveError> {
    match member {
        Some(Value::Held(Scalar::Text(text))) => Ok(text),
        _ => Err(invalid(format_args!("{place} must be a non-empty string."))),
    }
}

impl RawDocument {
    fn into_index(self) -> Result<ArchiveIndex, ArchiveError> {
        if !matches!(self.format, Some(Value::Held(Scalar::Number(format))) if format == 1.0) {
            let shown = match self.format {
                Some(Value::Held(Scalar::Number(format))) => format.to_string(),
                Some(Value::Held(Scalar::Text(format))) => quoted(&format),
                Some(Value::Other) => "given".to_owned(),
                None => "missing and".to_owned(),
            };
            return Err(malformed(
                "index-format-unsupported",
                format!("{INDEX_PATH}: format {shown} is not 1."),
            ));
        }
        let built_by = text(self.built_by, "builtBy")?;
        let Some(Value::Held(application)) = self.application else {
            return Err(invalid("application must be an object."));
        };
        let application = ArchiveApplication {
            name: text(application.name, "application.name")?,
            version: match application.version {
                None => None,
                version => Some(text(version, "application.version")?),
            },
        };
        let entry = text(self.entry, "entry")?;
        let Some(Value::Held(modules)) = self.modules else {
            return Err(invalid("modules must be a list."));
        };
        Ok(ArchiveIndex { built_by, application, entry, modules: modules? })
    }
}

fn module_of(i: usize, raw: Value<RawModule>) -> Result<ArchiveModule, ArchiveError> {
    let Value::Held(raw) = raw else {
        return Err(invalid(format_args!("modules[{i}] must be an object.")));
    };
    let kind = match raw.kind {
        Some(Value::Held(Scalar::Text(kind))) if kind == "application" => ArchiveModuleKind::Application,
        Some(Value::Held(Scalar::Text(kind))) if kind == "library" => ArchiveModuleKind::Library,
        _ => return Err(invalid(format_args!("modules[{i}].kind must be application or library."))),
    };
    let path = text(raw.path, &format!("modules[{i}].path"))?;
    let name = text(raw.name, &format!("modules[{i}].name"))?;
    Ok(ArchiveModule { path, name, kind })
}

/// What a JSON value of one kind reads as; every other kind reads as `Value::Other`.
pub(crate) trait Shape: Sized {
    fn text(text: &str) -> Value<Self> {
        let _: &str = text;
        Value::Other
    }
    fn number(number: f64) -> Value<Self> {
        let _: f64 = number;
        Value::Other
    }
    fn map<'de, A: MapAccess<'de>>(mut map: A) -> Result<Value<Self>, A::Error> {
        while map.next_entry::<IgnoredAny, IgnoredAny>()?.is_some() {}
        Ok(Value::Other)
    }
    fn seq<'de, A: SeqAccess<'de>>(mut seq: A) -> Result<Value<Self>, A::Error> {
        while seq.next_element::<IgnoredAny>()?.is_some() {}
        Ok(Value::Other)
    }
}

impl<'de, T: Shape> Deserialize<'de> for Value<T> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct Any<T>(std::marker::PhantomData<T>);
        impl<'de, T: Shape> Visitor<'de> for Any<T> {
            type Value = Value<T>;

            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("a JSON value")
            }
            fn visit_bool<E>(self, _: bool) -> Result<Value<T>, E> {
                Ok(Value::Other)
            }
            fn visit_unit<E>(self) -> Result<Value<T>, E> {
                Ok(Value::Other)
            }
            fn visit_i64<E>(self, number: i64) -> Result<Value<T>, E> {
                Ok(T::number(number as f64))
            }
            fn visit_u64<E>(self, number: u64) -> Result<Value<T>, E> {
                Ok(T::number(number as f64))
            }
            fn visit_f64<E>(self, number: f64) -> Result<Value<T>, E> {
                Ok(T::number(number))
            }
            fn visit_str<E>(self, text: &str) -> Result<Value<T>, E> {
                Ok(T::text(text))
            }
            fn visit_map<A: MapAccess<'de>>(self, map: A) -> Result<Value<T>, A::Error> {
                T::map(map)
            }
            fn visit_seq<A: SeqAccess<'de>>(self, seq: A) -> Result<Value<T>, A::Error> {
                T::seq(seq)
            }
        }
        deserializer.deserialize_any(Any(std::marker::PhantomData))
    }
}

impl Shape for Scalar {
    fn text(text: &str) -> Value<Self> {
        Value::Held(Self::Text(text.to_owned()))
    }
    fn number(number: f64) -> Value<Self> {
        Value::Held(Self::Number(number))
    }
}

impl Shape for RawDocument {
    fn map<'de, A: MapAccess<'de>>(mut map: A) -> Result<Value<Self>, A::Error> {
        let mut document = Self::default();
        while let Some(key) = map.next_key::<String>()? {
            match key.as_str() {
                "format" => document.format = Some(map.next_value()?),
                "builtBy" => document.built_by = Some(map.next_value()?),
                "application" => document.application = Some(map.next_value()?),
                "entry" => document.entry = Some(map.next_value()?),
                "modules" => document.modules = Some(map.next_value()?),
                _ => _ = map.next_value::<IgnoredAny>()?,
            }
        }
        Ok(Value::Held(document))
    }
}

impl Shape for RawApplication {
    fn map<'de, A: MapAccess<'de>>(mut map: A) -> Result<Value<Self>, A::Error> {
        let mut application = Self::default();
        while let Some(key) = map.next_key::<String>()? {
            match key.as_str() {
                "name" => application.name = Some(map.next_value()?),
                "version" => application.version = Some(map.next_value()?),
                _ => _ = map.next_value::<IgnoredAny>()?,
            }
        }
        Ok(Value::Held(application))
    }
}

impl Shape for RawModule {
    fn map<'de, A: MapAccess<'de>>(mut map: A) -> Result<Value<Self>, A::Error> {
        let mut module = Self::default();
        while let Some(key) = map.next_key::<String>()? {
            match key.as_str() {
                "path" => module.path = Some(map.next_value()?),
                "name" => module.name = Some(map.next_value()?),
                "kind" => module.kind = Some(map.next_value()?),
                _ => _ = map.next_value::<IgnoredAny>()?,
            }
        }
        Ok(Value::Held(module))
    }
}

impl Shape for RawModules {
    fn seq<'de, A: SeqAccess<'de>>(mut seq: A) -> Result<Value<Self>, A::Error> {
        let mut modules = Vec::new();
        while let Some(raw) = seq.next_element::<Value<RawModule>>()? {
            match module_of(modules.len(), raw) {
                Ok(module) => modules.push(module),
                Err(error) => {
                    while seq.next_element::<IgnoredAny>()?.is_some() {}
                    return Ok(Value::Held(Err(error)));
                }
            }
        }
        Ok(Value::Held(Ok(modules)))
    }
}
