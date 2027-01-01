//! What a reference slot declares. A PARTIAL twin of `../../nodejs/src/ref-slot.ts`:
//! `readRefSlot`'s kinds, its `inputs:` pointer and the need constraints it observes, read off the
//! node and each `anyOf` / `oneOf` branch carrying an `x-telo-ref`; whether a node is a slot
//! (`isRefSlot`); the closed vocabularies (`REF_USES`, `REST_INPUTS`, `NEED_CONSTRAINTS`) and their
//! predicates, `isHolderInputType`, `readOutputTo` and the JSON Pointer grammar (`isJsonPointer`),
//! which of the keys describing a call a slot declares, and the uses it can take, its case map's
//! included (`uses`, `useCases`, `possibleUses`, `transfersControl`). A slot's contracts and value
//! branches are read by nothing here, and its `passes` is read where it is judged (`passes_slot`).

use indexmap::{IndexMap, IndexSet};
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

/// What a slot's holder does with the slot's target: the uses it fixes, and the case map a selector
/// beside the slot picks one of.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RefSlotUses {
    /// Empty when the slot declares no use (the bare-string form) or its case map alone.
    pub uses: Vec<&'static str>,
    pub cases: Option<RefUseCases>,
}

/// A `use:` written as `{ by, cases }`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RefUseCases {
    /// The selector, as a JSON Pointer from the object enclosing the slot.
    pub by: String,
    pub cases: IndexMap<String, Vec<&'static str>>,
}

impl RefSlotUses {
    /// Every use the slot can take, across the fixed ones and every case: the conservative reading for
    /// a consumer that does not resolve the selector.
    pub fn possible(&self) -> Vec<&'static str> {
        let cases = self.cases.iter().flat_map(|cases| cases.cases.values().flatten());
        self.uses.iter().chain(cases).copied().collect::<IndexSet<_>>().into_iter().collect()
    }
}

/// The recognised uses a `use:`, or one of its cases, names.
fn named_uses(value: &Value) -> Vec<&'static str> {
    let known = |name: &str| REF_USES.into_iter().find(|known| *known == name);
    match value {
        Value::Array(items) => items.iter().filter_map(Value::as_str).filter_map(known).collect(),
        Value::String(single) => known(single).into_iter().collect(),
        _ => Vec::new(),
    }
}

/// What the holder does with the target of the slot at `node`; `None` when the node is no reference
/// slot.
pub fn ref_slot_uses(node: &Value) -> Option<RefSlotUses> {
    let nodes = annotation_nodes(node);
    if nodes.is_empty() {
        return None;
    }
    let mut out = RefSlotUses::default();
    for written in nodes.into_iter().filter_map(|carrier| carrier[X_TELO_REF].get("use")) {
        for use_ in named_uses(written) {
            if !out.uses.contains(&use_) {
                out.uses.push(use_);
            }
        }
        if let (None, Some(by), Some(cases)) = (&out.cases, written.get("by").and_then(Value::as_str), written.get("cases").and_then(Value::as_object)) {
            let cases = cases.iter().map(|(case, uses)| (case.clone(), named_uses(uses))).collect();
            out.cases = Some(RefUseCases { by: by.to_string(), cases });
        }
    }
    Some(out)
}

/// Every use the slot at `node` can take ([`RefSlotUses::possible`]); `None` when it is no reference
/// slot.
pub fn ref_slot_possible_uses(node: &Value) -> Option<Vec<&'static str>> {
    ref_slot_uses(node).map(|uses| uses.possible())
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
    fn reads_the_fixed_uses_and_the_case_map_of_a_slot() {
        let node = json!({ "x-telo-ref": { "kind": "A.X", "use": ["call", "other"] }, "anyOf": [
            { "x-telo-ref": { "use": { "by": "/detach", "cases": { "true": "detached", "false": ["call", "schema"] } } } }
        ] });
        let uses = ref_slot_uses(&node).expect("a slot");
        assert_eq!(uses.uses, ["call"]);
        assert_eq!(uses.cases.as_ref().map(|cases| (cases.by.as_str(), &cases.cases["true"])), Some(("/detach", &vec!["detached"])));
        assert_eq!(uses.possible(), ["call", "detached", "schema"]);
        assert_eq!(ref_slot_uses(&json!({ "x-telo-ref": "A.X" })), Some(RefSlotUses::default()));
    }

    #[test]
    fn reads_the_first_inputs_pointer_a_carrier_writes() {
        let node = json!({ "x-telo-ref": "A.X", "anyOf": [{ "x-telo-ref": { "kind": "A.Y", "inputs": "/args" } }, { "x-telo-ref": { "inputs": "/other" } }] });
        assert_eq!(ref_slot_inputs(&node), Some("/args"));
        assert_eq!(ref_slot_inputs(&json!({ "x-telo-ref": { "kind": "A.X", "inputs": 3 } })), None);
    }
}
