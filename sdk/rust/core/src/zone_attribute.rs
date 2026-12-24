//! Zone attributes — what an `x-telo-provides-zone` object form declares about the region a body
//! slot establishes, and the one accessor every Rust reader reads that vocabulary through.
//!
//! The vocabulary is DATA (`sdk/zone-attributes/*.json`), embedded here with `include_str!` as
//! the Node SDK copies it in: both halves read the identical bytes. An entry declares a name, a
//! value schema and its `requires` dependencies and no code. The set is closed. Twin of
//! `../../nodejs/src/zone-attribute.ts`, held to it by
//! `analyzer/repeat-safety-conformance/vectors.json`.

use std::sync::OnceLock;

use serde_json::Value;

/// One zone attribute, as its entry file declares it.
#[derive(Debug, Clone)]
pub struct ZoneAttributeEntry {
    /// The bare name an author writes as a key inside the annotation.
    pub name: String,
    /// JSON Schema the declared value (the author's reason) must satisfy.
    pub value: Value,
    /// Attributes that must be declared alongside this one.
    pub requires: Vec<String>,
    pub description: String,
}

/// The entries, embedded. Listed explicitly because Rust has no glob include; a test holds the
/// list to the directory.
const ENTRY_FILES: &[(&str, &str)] = &[
    ("atomic.json", include_str!("../../../zone-attributes/atomic.json")),
    ("idempotent.json", include_str!("../../../zone-attributes/idempotent.json")),
    ("no-suspend.json", include_str!("../../../zone-attributes/no-suspend.json")),
    ("repeated.json", include_str!("../../../zone-attributes/repeated.json")),
    ("replayed.json", include_str!("../../../zone-attributes/replayed.json")),
];

const ENTRY_KEYS: &[&str] = &["name", "value", "requires", "description", "$comment"];

fn read_entry(file: &str, data: &Value) -> ZoneAttributeEntry {
    let fail = |detail: String| -> ! { panic!("Invalid zone-attribute entry '{file}': {detail}") };
    let Some(map) = data.as_object() else { fail("an entry must be a mapping".into()) };
    if let Some(key) = map.keys().find(|key| !ENTRY_KEYS.contains(&key.as_str())) {
        fail(format!("an entry has no key '{key}'. Known keys: {}.", ENTRY_KEYS.join(", ")));
    }
    let text = |key: &str| match map.get(key).and_then(Value::as_str) {
        Some(text) if !text.is_empty() => text.to_string(),
        _ => fail(format!("'{key}' must be a non-empty string")),
    };
    let name = text("name");
    let mut chars = name.chars();
    if !(chars.next().is_some_and(|c| c.is_ascii_lowercase()) && chars.all(|c| c.is_ascii_alphanumeric())) {
        fail("'name' must be a bare camelCase word".into());
    }
    let Some(value) = map.get("value").filter(|value| value.is_object()) else {
        fail("'value' must be a JSON Schema mapping".into())
    };
    let requires: Vec<String> = match map.get("requires") {
        None => Vec::new(),
        Some(Value::Array(items)) => items
            .iter()
            .map(|item| match item.as_str() {
                Some(text) if !text.is_empty() => text.to_string(),
                _ => fail("'requires' must be a sequence of attribute names".into()),
            })
            .collect(),
        Some(_) => fail("'requires' must be a sequence of attribute names".into()),
    };
    if requires.contains(&name) {
        fail(format!("'requires' names '{name}' itself"));
    }
    ZoneAttributeEntry { description: text("description"), name, value: value.clone(), requires }
}

/// Every declared zone attribute, in entry-file order.
pub fn zone_attributes() -> &'static [ZoneAttributeEntry] {
    static REGISTRY: OnceLock<Vec<ZoneAttributeEntry>> = OnceLock::new();
    REGISTRY.get_or_init(|| {
        let mut entries: Vec<ZoneAttributeEntry> = Vec::new();
        for (file, text) in ENTRY_FILES {
            let raw: Value =
                serde_json::from_str(text).unwrap_or_else(|e| panic!("Invalid zone-attribute entry '{file}': {e}"));
            let entry = read_entry(file, &raw);
            assert!(
                !entries.iter().any(|each| each.name == entry.name),
                "Invalid zone-attribute entry '{file}': '{}' is already declared by another entry",
                entry.name
            );
            entries.push(entry);
        }
        for entry in &entries {
            for dependency in &entry.requires {
                assert!(
                    entries.iter().any(|each| &each.name == dependency),
                    "Invalid zone-attribute entry '{}.json': 'requires' names '{dependency}', which no entry declares",
                    entry.name
                );
            }
        }
        entries
    })
}

/// The attribute `name` names, or `None` outside the closed set.
pub fn zone_attribute(name: &str) -> Option<&'static ZoneAttributeEntry> {
    zone_attributes().iter().find(|entry| entry.name == name)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Every file of `sdk/zone-attributes/` is embedded, and nothing else is.
    #[test]
    fn embeds_every_entry_file() {
        let directory = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../zone-attributes");
        let mut files: Vec<String> = std::fs::read_dir(directory)
            .expect("read sdk/zone-attributes")
            .map(|entry| entry.expect("entry").file_name().to_string_lossy().into_owned())
            .filter(|name| name.ends_with(".json"))
            .collect();
        files.sort();
        assert_eq!(files, ENTRY_FILES.iter().map(|(file, _)| file.to_string()).collect::<Vec<_>>());
    }
}
