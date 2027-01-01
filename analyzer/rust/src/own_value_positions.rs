//! Where a document holds values Telo validates on their own — the positions a whole-document
//! validation counts as one leaf each when it measures how deeply the document nests
//! (`value_depth`). Mirrors `../../nodejs/src/own-value-positions.ts`: a module document's input
//! values, the value at each reference slot, and the argument map each slot and each step names.
//! The positions are read exactly when the declaration's reach is; those that need no reach are
//! read either way ([`known_value_positions`]).

use serde_json::Value;

use crate::definition_reference_reach::{ReachUnread, ReferenceSites};
use crate::derived_slots::{slot_inputs_path, step_items_of};
use crate::scope_declarations::key_text;
use crate::value_schema_walk::PathSegment;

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

/// `inputEntryOwnValues`: the values validated on their own inside the schema a document of `kind`
/// holds at `position` — the `default:` of a module's input entry.
pub fn input_entry_own_values(kind: &str, position: &[String]) -> Vec<Vec<String>> {
    match position {
        [block, _] if matches!(kind, "Telo.Application" | "Telo.Library") && INPUT_BLOCKS.contains(&block.as_str()) => {
            vec![vec!["default".to_string()]]
        }
        _ => Vec::new(),
    }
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

fn text_keys(keys: &[PathSegment]) -> Vec<String> {
    keys.iter().map(key_text).collect()
}

/// The own values of `document` that its reach does not decide: its module inputs and the
/// argument map of each step.
pub fn known_value_positions(document: &Value, kind_schema: &Value) -> Vec<Vec<String>> {
    let mut out = module_input_value_positions(document);
    for item in step_items_of(document, kind_schema) {
        let mut keys = text_keys(&item.path);
        keys.push(item.inputs_field);
        out.push(keys);
    }
    out
}

/// `ownValuePositions`: every value of `document`, a declaration of a kind whose schema is
/// `kind_schema`, validated on its own — [`known_value_positions`], the value at each of its
/// reference slots (`sites`, its reach) and the argument map each slot names.
pub fn own_value_positions(document: &Value, kind_schema: &Value, sites: ReferenceSites) -> Result<Vec<Vec<String>>, ReachUnread> {
    let sites = sites?;
    let mut out = known_value_positions(document, kind_schema);
    for site in sites.iter().filter(|site| !site.slots.is_empty()) {
        if !site.keys.is_empty() {
            out.push(text_keys(&site.keys));
        }
        if let Some(inputs) = site.inputs.as_deref().and_then(|pointer| slot_inputs_path(&site.keys, pointer)) {
            out.push(text_keys(&inputs));
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::definition_reference_reach::Site;
    use crate::manifest_schemas::expanded_for_reach;
    use serde_json::json;

    /// Each step's argument map, at every nesting, the value at a slot and the map its pointer
    /// names beside it.
    #[test]
    fn reads_each_value_validated_on_its_own() {
        let schema = expanded_for_reach(&json!({
            "type": "object",
            "properties": { "steps": { "type": "array", "items": { "$ref": "telo://manifest#/$defs/Step" } } }
        }));
        let document = json!({ "steps": [{ "try": [{ "invoke": { "kind": "A.Run" }, "inputs": { "a": 1 } }] }] });
        let slot = |keys: Vec<PathSegment>, inputs: Option<&str>| Site {
            path: String::new(),
            keys,
            data: Value::Null,
            held: true,
            slots: vec![crate::definition_reference_reach::SiteSlot { own: Vec::new(), alternatives: Vec::new(), document: json!({}).into() }],
            kinds: Vec::new(),
            context: None,
            inline: false,
            inputs: inputs.map(str::to_string),
            uses: Default::default(),
            selector_default: crate::reach_sites::EnclosingDefault::Absent,
            steps: Vec::new(),
            scopes: Vec::new(),
            schema_from: Vec::new(),
        };
        let key = |name: &str| PathSegment::Key(name.to_string());
        let sites = vec![slot(vec![key("routes"), PathSegment::Index(0), key("handler")], Some("/args"))];
        assert_eq!(
            own_value_positions(&document, &schema, Ok(sites)).expect("a read reach"),
            [vec!["steps", "0", "inputs"], vec!["steps", "0", "try", "0", "inputs"], vec!["routes", "0", "handler"], vec!["routes", "0", "args"]]
        );
    }
}
