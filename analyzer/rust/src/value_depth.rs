//! How deeply a value nests, and the limit a validation holds it to. Mirrors
//! `../../nodejs/src/value-depth.ts`: every list and record — and a map whose keys are all
//! strings, which the validator's view reads as an object — is one level, anything else a leaf.
//! The limit is `maxValueDepth` of `analyzer/validation-limits.json`, the file the Node half
//! copies, so both refuse the same values. The walk keeps its own stack.

use std::collections::HashMap;
use std::sync::OnceLock;

use telorun_cel_value::CelValue;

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

/// A trie of own-value positions: `None` marks a position.
#[derive(Default)]
struct PositionTrie(HashMap<String, Option<PositionTrie>>);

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

