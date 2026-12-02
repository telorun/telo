//! Where a document holds values Telo validates on their own — the positions a whole-document
//! validation counts as one leaf each when it measures how deeply the document nests
//! (`value_depth`). Mirrors `moduleInputValuePositions` of
//! `../../nodejs/src/own-value-positions.ts`; `ownValuePositions`, which adds the value at each
//! reference slot and each argument map a slot or a step names, has no twin yet, since this
//! analyzer has no reference reach.

use serde_json::Value;

const INPUT_BLOCKS: [&str; 2] = ["variables", "secrets"];

/// The keys of every entry of each input block of `holder`, prefixed by `at`.
fn entry_positions(holder: &Value, at: &[&str]) -> Vec<Vec<String>> {
    let mut out = Vec::new();
    for block in INPUT_BLOCKS {
        let Some(entries) = holder.get(block).and_then(Value::as_object) else { continue };
        for key in entries.keys() {
            out.push(at.iter().map(|segment| segment.to_string()).chain([block.to_string(), key.clone()]).collect());
        }
    }
    out
}

/// `moduleInputValuePositions`: each `variables:` / `secrets:` entry's `default:` of an
/// Application or Library, and each value an import supplies — in an `imports:` entry's
/// object form or on a `Telo.Import`.
pub fn module_input_value_positions(document: &Value) -> Vec<Vec<String>> {
    match document.get("kind").and_then(Value::as_str) {
        Some("Telo.Import") => return entry_positions(document, &[]),
        Some("Telo.Application" | "Telo.Library") => {}
        _ => return Vec::new(),
    }
    let mut out = Vec::new();
    for block in INPUT_BLOCKS {
        let Some(entries) = document.get(block).and_then(Value::as_object) else { continue };
        for (key, entry) in entries {
            if entry.as_object().is_some_and(|entry| entry.contains_key("default")) {
                out.push(vec![block.to_string(), key.clone(), "default".to_string()]);
            }
        }
    }
    if let Some(imports) = document.get("imports").and_then(Value::as_object) {
        for (alias, entry) in imports {
            if entry.is_object() {
                out.extend(entry_positions(entry, &["imports", alias]));
            }
        }
    }
    out
}
