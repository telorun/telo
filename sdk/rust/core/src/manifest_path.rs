//! The CONCRETE PATH spelling of a place in a manifest (`routes[0].request.schema.query`)
//! and its FIELD PATH form (`routes[].handler`, `content.{}.encoder`): one writer and one
//! reader for every producer and consumer of the spelling. Twin of
//! `sdk/nodejs/src/manifest-path.ts`; normative grammar `sdk/manifest-path/README.md`,
//! vectors beside it.

use serde_json::Value;

/// One step of a concrete path: a key or a list index.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum ConcretePathKey {
    Key(String),
    Index(usize),
}

impl From<&str> for ConcretePathKey {
    fn from(key: &str) -> Self {
        ConcretePathKey::Key(key.to_string())
    }
}

impl From<String> for ConcretePathKey {
    fn from(key: String) -> Self {
        ConcretePathKey::Key(key)
    }
}

impl From<usize> for ConcretePathKey {
    fn from(index: usize) -> Self {
        ConcretePathKey::Index(index)
    }
}

/// A field path's wildcard: every item of a list (`[]`) or every undeclared key of a map (`{}`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum FieldPathWildcard {
    Items,
    Values,
}

/// One step of a field path: a key, a list index, or a wildcard.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum FieldPathSegment {
    Key(String),
    Index(usize),
    Wildcard(FieldPathWildcard),
}

impl From<ConcretePathKey> for FieldPathSegment {
    fn from(key: ConcretePathKey) -> Self {
        match key {
            ConcretePathKey::Key(key) => FieldPathSegment::Key(key),
            ConcretePathKey::Index(index) => FieldPathSegment::Index(index),
        }
    }
}

/// Why a value could not be written at a concrete path.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum AssignConcretePathError {
    #[error("manifest path '{0}' is not a concrete path")]
    NotConcrete(String),
    #[error("manifest path '{0}' addresses no value in the resource")]
    Unaddressed(String),
}

const SPLICE_KEY: &str = "...";

fn is_quoted_character(c: char) -> bool {
    matches!(c, '.' | '[' | ']' | '"' | '*' | '(' | ')' | '|')
}

/// Whether `key` must be written as a quoted key in brackets.
fn needs_quoting(key: &str) -> bool {
    if key == SPLICE_KEY {
        return false;
    }
    key.is_empty() || key == "{}" || key.chars().any(is_quoted_character)
}

/// `key` as the JSON string ECMAScript's `JSON.stringify` writes.
fn json_string(key: &str) -> String {
    serde_json::to_string(key).expect("a string serializes")
}

/// `key` appended to `path`: `a.b`, `b` at the root, `a["b.c"]`.
pub fn append_concrete_key(path: &str, key: &str) -> String {
    if needs_quoting(key) {
        format!("{path}[{}]", json_string(key))
    } else if path.is_empty() {
        key.to_string()
    } else {
        format!("{path}.{key}")
    }
}

/// A concrete path `rel` below `base`, both spelled by this grammar.
pub fn join_concrete_path(base: &str, rel: &str) -> String {
    if base.is_empty() {
        rel.to_string()
    } else if rel.is_empty() {
        base.to_string()
    } else if rel.starts_with('[') {
        format!("{base}{rel}")
    } else {
        format!("{base}.{rel}")
    }
}

/// The part of `path` below `base`, or `None` when `path` is not inside it.
pub fn concrete_path_below<'a>(path: &'a str, base: &str) -> Option<&'a str> {
    if base.is_empty() {
        return Some(path);
    }
    let rest = path.strip_prefix(base)?;
    if let Some(below) = rest.strip_prefix('.') {
        Some(below)
    } else if rest.starts_with('[') {
        Some(rest)
    } else {
        None
    }
}

/// The spelling of `keys`.
pub fn concrete_path_of(keys: &[ConcretePathKey]) -> String {
    let mut out = String::new();
    for key in keys {
        out = match key {
            ConcretePathKey::Index(index) => format!("{out}[{index}]"),
            ConcretePathKey::Key(key) => append_concrete_key(&out, key),
        };
    }
    out
}

/// The spelling of a field path's segments.
pub fn field_path_of(segments: &[FieldPathSegment]) -> String {
    let mut out = String::new();
    for segment in segments {
        out = match segment {
            FieldPathSegment::Index(index) => format!("{out}[{index}]"),
            FieldPathSegment::Key(key) => append_concrete_key(&out, key),
            FieldPathSegment::Wildcard(FieldPathWildcard::Items) => format!("{out}[]"),
            FieldPathSegment::Wildcard(FieldPathWildcard::Values) if out.is_empty() => "{}".to_string(),
            FieldPathSegment::Wildcard(FieldPathWildcard::Values) => format!("{out}.{{}}"),
        };
    }
    out
}

/// A field path's segments, or `None` off the grammar — a key spelled other than the one
/// way the writer spells it included.
pub fn parse_field_path(path: &str) -> Option<Vec<FieldPathSegment>> {
    let bytes = path.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    let mut expect_key = true;
    while i < bytes.len() {
        if bytes[i] == b'[' {
            match bytes.get(i + 1) {
                Some(b']') => {
                    out.push(FieldPathSegment::Wildcard(FieldPathWildcard::Items));
                    i += 2;
                }
                Some(b'"') => {
                    let end = quoted_end(bytes, i + 1)?;
                    if bytes.get(end + 1) != Some(&b']') {
                        return None;
                    }
                    let raw = &path[i + 1..=end];
                    let key: String = serde_json::from_str(raw).ok()?;
                    if !needs_quoting(&key) || json_string(&key) != raw {
                        return None;
                    }
                    out.push(FieldPathSegment::Key(key));
                    i = end + 2;
                }
                _ => {
                    let digits = bytes[i + 1..].iter().take_while(|b| b.is_ascii_digit()).count();
                    if digits == 0 || bytes.get(i + 1 + digits) != Some(&b']') || (digits > 1 && bytes[i + 1] == b'0') {
                        return None;
                    }
                    out.push(FieldPathSegment::Index(path[i + 1..i + 1 + digits].parse().ok()?));
                    i += digits + 2;
                }
            }
            expect_key = false;
            continue;
        }
        if !expect_key {
            if bytes[i] != b'.' {
                return None;
            }
            i += 1;
        }
        let rest = &path[i..];
        let bare = if rest.starts_with(SPLICE_KEY) && matches!(rest.as_bytes().get(SPLICE_KEY.len()), None | Some(b'.' | b'[')) {
            SPLICE_KEY
        } else {
            let end = rest.find(is_quoted_character).unwrap_or(rest.len());
            if end == 0 {
                return None;
            }
            &rest[..end]
        };
        out.push(if bare == "{}" {
            FieldPathSegment::Wildcard(FieldPathWildcard::Values)
        } else {
            FieldPathSegment::Key(bare.to_string())
        });
        i += bare.len();
        expect_key = false;
    }
    if expect_key && !path.is_empty() {
        None
    } else {
        Some(out)
    }
}

/// A concrete path's keys and indexes, or `None` off the grammar (a wildcard included).
pub fn parse_concrete_path(path: &str) -> Option<Vec<ConcretePathKey>> {
    parse_field_path(path)?
        .into_iter()
        .map(|segment| match segment {
            FieldPathSegment::Key(key) => Some(ConcretePathKey::Key(key)),
            FieldPathSegment::Index(index) => Some(ConcretePathKey::Index(index)),
            FieldPathSegment::Wildcard(_) => None,
        })
        .collect()
}

/// The index of the closing quote of the JSON string opening at `from`.
fn quoted_end(bytes: &[u8], from: usize) -> Option<usize> {
    let mut i = from + 1;
    while i < bytes.len() {
        match bytes[i] {
            b'\\' => i += 1,
            b'"' => return Some(i),
            _ => {}
        }
        i += 1;
    }
    None
}

/// The value at `path`, or `None` when any segment is absent or `path` is off the grammar.
///
/// Absence is what makes a candidate path a CHECK rather than a guess: a caller offering
/// several possible shapes can try each and know a hit is a real node.
pub fn navigate_concrete_path<'a>(root: &'a Value, path: &str) -> Option<&'a Value> {
    let mut current = root;
    for key in parse_concrete_path(path)? {
        current = match key {
            ConcretePathKey::Index(index) => current.as_array()?.get(index)?,
            ConcretePathKey::Key(key) => current.as_object()?.get(&key)?,
        };
    }
    Some(current)
}

/// Write `value` at a concrete path the caller read from `root`. A path addressing nothing
/// is a defect in whatever produced it, not in a manifest, so it is an error.
pub fn assign_concrete_path(root: &mut Value, path: &str, value: Value) -> Result<(), AssignConcretePathError> {
    let mut keys = parse_concrete_path(path).ok_or_else(|| AssignConcretePathError::NotConcrete(path.to_string()))?;
    let unaddressed = || AssignConcretePathError::Unaddressed(path.to_string());
    let last = keys.pop().ok_or_else(unaddressed)?;
    let mut container = root;
    for key in keys {
        container = match key {
            ConcretePathKey::Index(index) => container.as_array_mut().and_then(|items| items.get_mut(index)),
            ConcretePathKey::Key(key) => container.as_object_mut().and_then(|members| members.get_mut(&key)),
        }
        .ok_or_else(unaddressed)?;
    }
    match last {
        ConcretePathKey::Index(index) => *container.as_array_mut().and_then(|items| items.get_mut(index)).ok_or_else(unaddressed)? = value,
        ConcretePathKey::Key(key) => {
            container.as_object_mut().ok_or_else(unaddressed)?.insert(key, value);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const WRITE: &str = include_str!("../../../manifest-path/vectors/write.json");
    const PARSE: &str = include_str!("../../../manifest-path/vectors/parse.json");
    const FIELD: &str = include_str!("../../../manifest-path/vectors/field.json");

    fn rows(text: &str) -> Vec<Value> {
        serde_json::from_str::<Vec<Value>>(text).expect("vector file")
    }

    fn segment_of(value: &Value) -> FieldPathSegment {
        match value {
            Value::String(key) => FieldPathSegment::Key(key.clone()),
            Value::Number(index) => FieldPathSegment::Index(index.as_u64().expect("an index") as usize),
            Value::Object(wildcard) => match wildcard.get("wildcard").and_then(Value::as_str) {
                Some("[]") => FieldPathSegment::Wildcard(FieldPathWildcard::Items),
                Some("{}") => FieldPathSegment::Wildcard(FieldPathWildcard::Values),
                other => panic!("unknown wildcard {other:?}"),
            },
            other => panic!("unknown segment {other}"),
        }
    }

    fn key_of(value: &Value) -> ConcretePathKey {
        match segment_of(value) {
            FieldPathSegment::Key(key) => ConcretePathKey::Key(key),
            FieldPathSegment::Index(index) => ConcretePathKey::Index(index),
            FieldPathSegment::Wildcard(_) => panic!("a concrete path holds no wildcard"),
        }
    }

    fn list<T>(value: &Value, of: fn(&Value) -> T) -> Option<Vec<T>> {
        value.as_array().map(|items| items.iter().map(of).collect())
    }

    #[test]
    fn writes_and_reads_back_the_write_vectors() {
        for row in rows(WRITE) {
            let keys = list(&row["keys"], key_of).expect("keys");
            let path = row["path"].as_str().unwrap();
            assert_eq!(concrete_path_of(&keys), path, "{}", row["name"]);
            assert_eq!(parse_concrete_path(path), Some(keys), "{}", row["name"]);
        }
    }

    #[test]
    fn reads_the_parse_vectors() {
        for row in rows(PARSE) {
            let path = row["path"].as_str().unwrap();
            assert_eq!(parse_concrete_path(path), list(&row["keys"], key_of), "{}", row["name"]);
        }
    }

    #[test]
    fn reads_and_writes_the_field_vectors() {
        for row in rows(FIELD) {
            let path = row["path"].as_str().unwrap();
            let segments = list(&row["segments"], segment_of);
            assert_eq!(parse_field_path(path), segments, "{}", row["name"]);
            if let Some(segments) = segments {
                assert_eq!(field_path_of(&segments), path, "{}", row["name"]);
            }
        }
    }

    #[test]
    fn navigates_and_assigns_a_place_and_refuses_one_that_is_absent() {
        let mut root = serde_json::json!({ "tokens": { "font.body": [1, 2] } });
        assert_eq!(navigate_concrete_path(&root, "tokens[\"font.body\"][1]"), Some(&serde_json::json!(2)));
        assert_eq!(navigate_concrete_path(&root, "tokens.font.body"), None);
        assign_concrete_path(&mut root, "tokens[\"font.body\"][0]", serde_json::json!("x")).unwrap();
        assert_eq!(root, serde_json::json!({ "tokens": { "font.body": ["x", 2] } }));
        assert_eq!(
            assign_concrete_path(&mut root, "tokens.size.px", Value::Null),
            Err(AssignConcretePathError::Unaddressed("tokens.size.px".into()))
        );
        assert_eq!(assign_concrete_path(&mut root, "a[]", Value::Null), Err(AssignConcretePathError::NotConcrete("a[]".into())));
    }
}
