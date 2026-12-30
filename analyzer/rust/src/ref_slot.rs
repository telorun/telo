//! What a reference slot declares. A PARTIAL twin of `../../nodejs/src/ref-slot.ts`:
//! `readRefSlot`'s kinds, its `inputs:` pointer and the need constraints it observes, read off the
//! node and each `anyOf` / `oneOf` branch carrying an `x-telo-ref`; whether a node is a slot
//! (`isRefSlot`); the closed vocabularies (`REF_USES`, `REST_INPUTS`, `NEED_CONSTRAINTS`) and their
//! predicates, `isHolderInputType`, `readOutputTo` and the JSON Pointer grammar (`isJsonPointer`),
//! which of the keys describing a call a slot declares, and every use a slot can take
//! (`possibleUses`, `transfersControl`). A slot's selector, contracts and value
//! branches are read by nothing here, and its `passes` is read where it is judged (`passes_slot`).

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

/// Every use a slot can take, across a fixed `use` and every case of a case map: the
/// conservative reading for a consumer that does not resolve the selector. `None` when the node
/// is no reference slot; empty when it declares no use (the bare-string form).
pub fn ref_slot_possible_uses(node: &Value) -> Option<Vec<&'static str>> {
    let nodes = annotation_nodes(node);
    if nodes.is_empty() {
        return None;
    }
    let mut uses: Vec<&'static str> = Vec::new();
    let mut take = |value: &Value| {
        let named = match value {
            Value::Array(items) => items.iter().filter_map(Value::as_str).collect(),
            Value::String(single) => vec![single.as_str()],
            _ => Vec::new(),
        };
        for name in named {
            if let Some(known) = REF_USES.iter().find(|known| **known == name) {
                if !uses.contains(known) {
                    uses.push(known);
                }
            }
        }
    };
    let mut cases: Option<&serde_json::Map<String, Value>> = None;
    for carrier in nodes {
        let Some(annotation) = carrier[X_TELO_REF].as_object() else { continue };
        let Some(written) = annotation.get("use") else { continue };
        take(written);
        if cases.is_none() && written.get("by").is_some_and(Value::is_string) {
            cases = written.get("cases").and_then(Value::as_object);
        }
    }
    for value in cases.into_iter().flat_map(|cases| cases.values()) {
        take(value);
    }
    Some(uses)
}

/// Whether a use transfers control to the target at some point: everything but `schema` and
/// `dependency`.
pub fn transfers_control(use_: &str) -> bool {
    use_ != "schema" && use_ != "dependency"
}

/// The argument map the slot's call pairs with its target, as its `inputs:` pointer writes it
/// relative to the object enclosing the slot: the first carrier writing one, as Node's reader
/// takes it.
pub fn ref_slot_inputs(node: &Value) -> Option<&str> {
    annotation_nodes(node).into_iter().find_map(|carrier| carrier[X_TELO_REF].get("inputs").and_then(Value::as_str))
}

/// The relations a declaring resource may have with a slot's target.
pub const REF_USES: [&str; 6] = ["schema", "dependency", "call", "detached", "trigger.inbound", "trigger.consumer"];

pub fn is_ref_use(value: &Value) -> bool {
    value.as_str().is_some_and(|use_| REF_USES.contains(&use_))
}

/// Where the inputs a slot's holder does not pass come from: a closed set of sources.
pub const REST_INPUTS: [&str; 1] = ["data"];

pub fn is_rest_inputs(value: &Value) -> bool {
    value.as_str() == Some("data")
}

/// The constraints a need may state and a reference slot may observe.
pub const NEED_CONSTRAINTS: [&str; 2] = ["version", "features"];

pub fn is_need_constraint(value: &Value) -> bool {
    value.as_str().is_some_and(|token| NEED_CONSTRAINTS.contains(&token))
}

/// An `inputType` the reader takes: a schema object naming the members the holder passes under
/// `properties`.
pub fn is_holder_input_type(value: &Value) -> bool {
    value.is_object() && value.get("properties").is_some_and(Value::is_object)
}

/// Which of the keys describing a call the slot at `node` declares, each read as `readRefSlot`
/// takes it: `passes` and `outputType` a schema object, `restInputs` a known source, `inputType` a
/// holder input type, `outputTo` a well-formed target.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct RefSlotCallKeys {
    pub passes: bool,
    pub rest_inputs: bool,
    pub input_type: bool,
    pub output_type: bool,
    pub output_to: bool,
}

/// The call keys the slot at `node` declares, read off the node and each `anyOf` / `oneOf` branch
/// carrying an `x-telo-ref`.
pub fn ref_slot_call_keys(node: &Value) -> RefSlotCallKeys {
    let mut keys = RefSlotCallKeys::default();
    for carrier in annotation_nodes(node) {
        let Some(annotation) = carrier[X_TELO_REF].as_object() else { continue };
        keys.passes |= annotation.get("passes").is_some_and(Value::is_object);
        keys.rest_inputs |= annotation.get("restInputs").is_some_and(is_rest_inputs);
        keys.input_type |= annotation.get("inputType").is_some_and(is_holder_input_type);
        keys.output_type |= annotation.get("outputType").is_some_and(Value::is_object);
        keys.output_to |= annotation.get("outputTo").and_then(read_output_to).is_some();
    }
    keys
}

/// True when the node declares a reference slot in any accepted shape.
pub fn is_ref_slot(node: &Value) -> bool {
    !annotation_nodes(node).is_empty()
}

/// The need constraints the slot at `node` observes, in [`NEED_CONSTRAINTS`] order — only
/// recognised tokens are read.
pub fn ref_slot_observes(node: &Value) -> Vec<&'static str> {
    let carriers = annotation_nodes(node);
    NEED_CONSTRAINTS
        .into_iter()
        .filter(|constraint| {
            carriers.iter().any(|carrier| {
                carrier[X_TELO_REF]
                    .get("observes")
                    .and_then(Value::as_array)
                    .is_some_and(|tokens| tokens.iter().any(|token| token.as_str() == Some(constraint)))
            })
        })
        .collect()
}

/// An `outputTo` as `readOutputTo` reads it: where a slot's target's output goes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RefOutputTo {
    pub slot: String,
    pub member: String,
    /// A JSON Pointer into the output; absent for the whole output (`""` is read as absent).
    pub from: Option<String>,
    /// A JSON Pointer to the sibling field that reads the same output.
    pub also_read_by: Option<String>,
}

/// Whether `value` is one or more `/`-led segments, each non-empty, every `~` escaped.
pub fn is_sibling_pointer(value: &str) -> bool {
    !value.is_empty() && value.starts_with('/') && value[1..].split('/').all(|segment| !segment.is_empty()) && is_json_pointer(value)
}

/// The `outputTo` an annotation declares, or `None` for anything else.
pub fn read_output_to(value: &Value) -> Option<RefOutputTo> {
    let object = value.as_object()?;
    let slot = object.get("slot").and_then(Value::as_str).filter(|slot| is_sibling_pointer(slot))?;
    let member = object.get("member").and_then(Value::as_str).filter(|member| !member.is_empty())?;
    let from = match object.get("from") {
        None => None,
        Some(Value::String(from)) if is_json_pointer(from) => Some(from.as_str()),
        Some(_) => return None,
    };
    let also_read_by = match object.get("alsoReadBy") {
        None => None,
        Some(Value::String(pointer)) if is_sibling_pointer(pointer) => Some(pointer.clone()),
        Some(_) => return None,
    };
    Some(RefOutputTo {
        slot: slot.to_string(),
        member: member.to_string(),
        from: from.filter(|from| !from.is_empty()).map(str::to_string),
        also_read_by,
    })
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
