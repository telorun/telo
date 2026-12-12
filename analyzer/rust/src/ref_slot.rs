//! What a reference slot declares. A PARTIAL twin of `../../nodejs/src/ref-slot.ts`:
//! `readRefSlot`'s kinds and its `inputs:` pointer, read off the node and each `anyOf` /
//! `oneOf` branch carrying an `x-telo-ref`, and the JSON Pointer grammar (`isJsonPointer`); a
//! slot's uses, contracts and value branches are read by nothing here, and its `passes` is read
//! where it is judged (`passes_slot`).

use serde_json::Value;

const X_TELO_REF: &str = "x-telo-ref";

/// The nodes carrying an `x-telo-ref` for this slot: the node itself plus any `anyOf` / `oneOf`
/// branch.
fn annotation_nodes(node: &Value) -> Vec<&Value> {
    let mut out = Vec::new();
    if node.get(X_TELO_REF).is_some() {
        out.push(node);
    }
    for key in ["anyOf", "oneOf"] {
        let Some(branches) = node.get(key).and_then(Value::as_array) else { continue };
        out.extend(branches.iter().filter(|branch| branch.get(X_TELO_REF).is_some()));
    }
    out
}

fn read_kinds(annotation: &Value) -> Vec<&str> {
    match annotation {
        Value::String(kind) => [kind.as_str()].into_iter().filter(|kind| !kind.is_empty()).collect(),
        Value::Object(map) => match map.get("kind") {
            Some(Value::String(kind)) => [kind.as_str()].into_iter().filter(|kind| !kind.is_empty()).collect(),
            Some(Value::Array(kinds)) => kinds.iter().filter_map(Value::as_str).filter(|kind| !kind.is_empty()).collect(),
            _ => Vec::new(),
        },
        _ => Vec::new(),
    }
}

/// The kinds the slot at `node` declares, each once in written order; `None` when the node is
/// no reference slot.
pub fn ref_slot_kinds(node: &Value) -> Option<Vec<String>> {
    let nodes = annotation_nodes(node);
    if nodes.is_empty() {
        return None;
    }
    let mut kinds: Vec<String> = Vec::new();
    for carrier in nodes {
        for kind in read_kinds(&carrier[X_TELO_REF]) {
            if !kinds.iter().any(|known| known == kind) {
                kinds.push(kind.to_string());
            }
        }
    }
    Some(kinds)
}

/// The argument map the slot's call pairs with its target, as its `inputs:` pointer writes it
/// relative to the object enclosing the slot: the first carrier writing one, as Node's reader
/// takes it.
pub fn ref_slot_inputs(node: &Value) -> Option<&str> {
    annotation_nodes(node).into_iter().find_map(|carrier| carrier[X_TELO_REF].get("inputs").and_then(Value::as_str))
}

/// Whether `value` is a JSON Pointer: empty, or `/`-led segments whose every `~` is `~0` or `~1`.
pub fn is_json_pointer(value: &str) -> bool {
    if value.is_empty() {
        return true;
    }
    if !value.starts_with('/') {
        return false;
    }
    let mut chars = value.chars();
    while let Some(c) = chars.next() {
        if c == '~' && !matches!(chars.next(), Some('0' | '1')) {
            return false;
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reads_the_kinds_of_the_node_and_its_union_branches_once() {
        let node = json!({ "x-telo-ref": { "kind": ["A.X", "", "B.Y"] }, "anyOf": [{ "x-telo-ref": "A.X" }, { "x-telo-ref": "C.Z" }, { "type": "string" }] });
        assert_eq!(ref_slot_kinds(&node), Some(vec!["A.X".to_string(), "B.Y".to_string(), "C.Z".to_string()]));
        assert_eq!(ref_slot_kinds(&json!({ "x-telo-ref": { "use": "call" } })), Some(Vec::new()));
        assert_eq!(ref_slot_kinds(&json!({ "type": "object" })), None);
    }

    #[test]
    fn reads_the_first_inputs_pointer_a_carrier_writes() {
        let node = json!({ "x-telo-ref": "A.X", "anyOf": [{ "x-telo-ref": { "kind": "A.Y", "inputs": "/args" } }, { "x-telo-ref": { "inputs": "/other" } }] });
        assert_eq!(ref_slot_inputs(&node), Some("/args"));
        assert_eq!(ref_slot_inputs(&json!({ "x-telo-ref": { "kind": "A.X", "inputs": 3 } })), None);
    }
}
