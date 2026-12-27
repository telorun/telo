//! How deeply a value nests, and the limit a validation holds it to. Mirrors
//! `../../nodejs/src/value-depth.ts`: every list and record — and a map whose keys are all
//! strings, which the validator's view reads as an object — is one level, anything else a leaf.
//! The limit is `maxValueDepth` of `analyzer/validation-limits.json`, the file the Node half
//! copies, so both refuse the same values. The walk keeps its own stack. A written schema is
//! measured as expansion would leave it ([`schema_nests_past_value_depth`]).

use std::collections::HashMap;
use std::sync::OnceLock;

use serde_json::Value;
use telo_templating::{expansion_tag_of, SPLICE_KEY};
use telorun_cel_value::CelValue;
use telorun_sdk_core::manifest_path::ConcretePathKey;

const VALIDATION_LIMITS: &str = include_str!("../../validation-limits.json");

/// The deepest a value may nest and still be validated.
pub fn max_value_depth() -> usize {
    static LIMIT: OnceLock<usize> = OnceLock::new();
    *LIMIT.get_or_init(|| {
        let limits: serde_json::Value = serde_json::from_str(VALIDATION_LIMITS).expect("validation-limits.json is JSON");
        limits
            .get("maxValueDepth")
            .and_then(serde_json::Value::as_u64)
            .filter(|limit| *limit >= 1)
            .expect("validation-limits.json holds a positive 'maxValueDepth'") as usize
    })
}

/// The values one level holds, or `None` for a leaf.
fn level_items(value: &CelValue) -> Option<Vec<&CelValue>> {
    match value {
        CelValue::List(items) => Some(items.iter().collect()),
        CelValue::Record(record) => Some(record.iter().map(|(_, item)| item).collect()),
        CelValue::Map(map) if map.iter().all(|(key, _)| matches!(key, CelValue::String(_))) => {
            Some(map.iter().map(|(_, item)| item).collect())
        }
        _ => None,
    }
}

/// Whether `value` nests deeper than [`max_value_depth`].
pub fn nests_past_value_depth(value: &CelValue) -> bool {
    nests_past_value_depth_beside(value, &[])
}

/// Where a value written in a document stands: the level it lands at once every expansion tag
/// above it is expanded, and its level as written, counted from the outermost of those tags — 0
/// where none stands above it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WrittenLevel {
    pub landed: usize,
    pub written: usize,
}

/// Lands nowhere: a condition, a list a repeat runs over.
const NOWHERE: usize = 0;

/// A key on the way to a held value, borrowed from the document.
#[derive(Debug, Clone, Copy)]
pub enum HeldKey<'v> {
    Key(&'v str),
    Index(usize),
}

impl From<HeldKey<'_>> for ConcretePathKey {
    fn from(key: HeldKey<'_>) -> Self {
        match key {
            HeldKey::Key(key) => ConcretePathKey::Key(key.to_string()),
            HeldKey::Index(index) => ConcretePathKey::Index(index),
        }
    }
}

/// What an expansion tag's mapping may leave in the tag's place, each with its keys from the
/// mapping (`landingOptions`): a branch, a case, the default, what a repeat emits — each item of an
/// emitted list. `tag` is a value [`expansion_tag_of`] names a tag for.
pub fn landing_options<'v>(tag: &'v Value, visit: &mut dyn FnMut(&[HeldKey<'v>], &'v Value)) {
    let Some(body) = tag.as_object() else { return };
    let mut at = |key: &'static str| {
        if let Some(value) = body.get(key) {
            visit(&[HeldKey::Key(key)], value);
        }
    };
    match expansion_tag_of(tag) {
        Some("if") => {
            at("then");
            at("else");
        }
        Some("switch") => {
            if let Some(Value::Object(cases)) = body.get("cases") {
                for (key, value) in cases {
                    visit(&[HeldKey::Key("cases"), HeldKey::Key(key)], value);
                }
            }
            if let Some(value) = body.get("default") {
                visit(&[HeldKey::Key("default")], value);
            }
        }
        _ => match body.get("emit") {
            Some(Value::Array(items)) => {
                for (index, value) in items.iter().enumerate() {
                    visit(&[HeldKey::Key("emit"), HeldKey::Index(index)], value);
                }
            }
            _ => at("emit"),
        },
    }
}

/// The levels an option of a tag at `level` stands at, `keys` below the tag's mapping.
pub fn option_level(level: WrittenLevel, keys: usize) -> WrittenLevel {
    WrittenLevel { landed: level.landed, written: level.written.max(1) + keys }
}

/// What a list or mapping holds, each with its keys (`heldValues`): the items of a list under a
/// `...` key stand where the key does.
pub fn held_values<'v>(node: &'v Value, visit: &mut dyn FnMut(&[HeldKey<'v>], &'v Value)) {
    match node {
        Value::Array(items) => {
            for (index, value) in items.iter().enumerate() {
                visit(&[HeldKey::Index(index)], value);
            }
        }
        Value::Object(map) => {
            for (key, value) in map {
                match value {
                    Value::Array(repeats) if key == SPLICE_KEY => {
                        for (index, repeat) in repeats.iter().enumerate() {
                            visit(&[HeldKey::Key(key), HeldKey::Index(index)], repeat);
                        }
                    }
                    _ => visit(&[HeldKey::Key(key)], value),
                }
            }
        }
        _ => {}
    }
}

/// The levels a value held `keys` below one at `level` stands at.
pub fn held_level(level: WrittenLevel, keys: usize) -> WrittenLevel {
    let written = if level.written > 0 { level.written + keys } else { 0 };
    WrittenLevel { landed: level.landed + 1, written }
}

/// Whether a value at `level` stands past the limit: where it lands, or as the outermost tag above
/// it is written.
pub fn past_value_depth(level: WrittenLevel) -> bool {
    level.landed > max_value_depth() || level.written > max_value_depth()
}

/// Whether the schema `value` writes at `level` nests past [`max_value_depth`] as expansion would
/// leave it (`schemaNestsPastValueDepth`): an option of an expansion tag counts from the tag's own
/// level, neither the tag's mapping nor its `cases` counting. The outermost tag's own mapping is
/// held to the same limit as written, so nested tags are bounded too. Each value at one of
/// `own_values` is one leaf of what lands. The walk keeps its own stack and copies no key.
pub fn schema_nests_past_value_depth(value: &Value, level: WrittenLevel, own_values: &[Vec<String>]) -> bool {
    let trie = (!own_values.is_empty()).then(|| position_trie(own_values));
    let mut pending: Vec<(&Value, WrittenLevel, Option<&PositionTrie>)> = vec![(value, level, trie.as_ref())];
    while let Some((node, at, positions)) = pending.pop() {
        if !matches!(node, Value::Array(_) | Value::Object(_)) {
            continue;
        }
        if past_value_depth(at) {
            return true;
        }
        if expansion_tag_of(node).is_none() {
            held_values(node, &mut |keys, item| {
                let below = positions.and_then(|positions| positions.held(keys[0]));
                let mut stands = held_level(at, keys.len());
                if at.landed == NOWHERE {
                    stands.landed = NOWHERE;
                }
                match below {
                    Some(None) if stands.written == 0 => {}
                    Some(None) => pending.push((item, WrittenLevel { landed: NOWHERE, ..stands }, None)),
                    Some(Some(below)) => pending.push((item, stands, Some(below))),
                    None => pending.push((item, stands, None)),
                }
            });
            continue;
        }
        let mut lands: Vec<&str> = Vec::new();
        landing_options(node, &mut |keys, item| {
            if let HeldKey::Key(key) = keys[0] {
                if !lands.contains(&key) {
                    lands.push(key);
                }
            }
            pending.push((item, option_level(at, keys.len()), positions));
        });
        let written = at.written.max(1) + 1;
        for (key, held) in node.as_object().into_iter().flatten() {
            if !lands.contains(&key.as_str()) {
                pending.push((held, WrittenLevel { landed: NOWHERE, written }, None));
            } else if (key == "cases" || held.is_array()) && written > max_value_depth() {
                // A mapping of cases or a list a repeat emits is itself one written level.
                return true;
            }
        }
    }
    false
}

/// A trie of own-value positions: `None` marks a position.
#[derive(Default)]
struct PositionTrie(HashMap<String, Option<PositionTrie>>);

impl PositionTrie {
    /// What stands at `key`: a position, or the positions below it.
    fn held(&self, key: HeldKey) -> Option<&Option<PositionTrie>> {
        match key {
            HeldKey::Key(key) => self.0.get(key),
            HeldKey::Index(index) => self.0.get(&index.to_string()),
        }
    }
}

fn position_trie(positions: &[Vec<String>]) -> PositionTrie {
    let mut root = PositionTrie::default();
    for keys in positions {
        let mut at = &mut root;
        for (index, key) in keys.iter().enumerate() {
            if index == keys.len() - 1 {
                at.0.insert(key.clone(), None);
                break;
            }
            match at.0.entry(key.clone()).or_insert_with(|| Some(PositionTrie::default())) {
                Some(next) => at = next,
                None => break,
            }
        }
    }
    root
}

/// The values one level holds, each with its key as text.
fn keyed_level_items(value: &CelValue) -> Option<Vec<(String, &CelValue)>> {
    match value {
        CelValue::List(items) => Some(items.iter().enumerate().map(|(i, item)| (i.to_string(), item)).collect()),
        CelValue::Record(record) => Some(record.iter().map(|(key, item)| (key.to_string(), item)).collect()),
        CelValue::Map(map) if map.iter().all(|(key, _)| matches!(key, CelValue::String(_))) => Some(
            map.iter()
                .map(|(key, item)| match key {
                    CelValue::String(key) => (key.to_string(), item),
                    _ => unreachable!("every key is text"),
                })
                .collect(),
        ),
        _ => None,
    }
}

/// `nestsPastValueDepth(value, ownValues)`: whether `value` nests deeper than
/// [`max_value_depth`], each value at one of `own_values` (a path of keys from the root, an
/// index as its text) counted as one leaf, since it is validated, and its depth judged, on
/// its own.
pub fn nests_past_value_depth_beside(value: &CelValue, own_values: &[Vec<String>]) -> bool {
    let limit = max_value_depth();
    let trie = position_trie(own_values);
    let mut pending: Vec<(&CelValue, usize, Option<&PositionTrie>)> = vec![(value, 1, Some(&trie))];
    while let Some((node, depth, positions)) = pending.pop() {
        let Some(items) = keyed_level_items(node) else { continue };
        if depth > limit {
            return true;
        }
        for (key, item) in items {
            if level_items(item).is_none() {
                continue;
            }
            match positions.and_then(|positions| positions.0.get(&key)) {
                Some(None) => continue,
                Some(Some(below)) => pending.push((item, depth + 1, Some(below))),
                None => pending.push((item, depth + 1, None)),
            }
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use serde_json::{json, Value};

    use super::{schema_nests_past_value_depth, WrittenLevel};

    /// Directly over a value, leaked: the YAML reader holds no document nested this deep, and
    /// dropping one recurses.
    #[test]
    fn ten_thousand_nested_tags_are_measured_on_the_heap() {
        let schema = (0..10_000).fold(json!({ "type": "string" }), |value, _| {
            let mut tag = json!({ "__expand": "if", "if": true });
            tag["then"] = value;
            tag
        });
        let schema: &'static Value = Box::leak(Box::new(schema));
        assert!(schema_nests_past_value_depth(schema, WrittenLevel { landed: 2, written: 0 }, &[]));
    }
}
