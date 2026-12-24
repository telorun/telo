//! What a schema node says about execution zones. A PARTIAL twin of
//! `../../nodejs/src/zone-slot.ts`: the `zone` of `readRequiresZone`, what a kind cannot honour
//! (`readViolatesZone`, and `kindViolations` as the union along `extends`); a requirement's key,
//! attributes and reason, and the `provides` relation, are read by nothing here.

use indexmap::IndexMap;
use serde_json::Value;
use telorun_sdk_core::zone_attribute::zone_attribute;

use crate::extends_resolution::{ancestors_from, DefResolver};
use crate::kind_declaration::Definition;

const REQUIRES: &str = "x-telo-requires-zone";
const VIOLATES: &str = "x-telo-violates-zone";

/// The zone kind `node`'s `x-telo-requires-zone` names — the string form, or the object form's
/// `zone` — or `None` when it names none or is malformed.
pub fn required_zone_kind(node: &Value) -> Option<&str> {
    match node.get(REQUIRES)? {
        Value::String(zone) => Some(zone.as_str()),
        Value::Object(requirement) => requirement.get("zone").and_then(Value::as_str),
        _ => None,
    }
    .filter(|zone| !zone.is_empty())
}

/// Each zone attribute a schema node's `x-telo-violates-zone` declares, with its reason. Lenient:
/// an unknown attribute, and a value that is no reason, are dropped.
pub fn read_violates_zone(node: Option<&Value>) -> IndexMap<String, String> {
    let mut out = IndexMap::new();
    let Some(Value::Object(declared)) = node.and_then(|node| node.get(VIOLATES)) else { return out };
    for (name, value) in declared {
        match value.as_str() {
            Some(reason) if !reason.is_empty() && zone_attribute(name).is_some() => {
                out.insert(name.clone(), reason.to_string());
            }
            _ => {}
        }
    }
    out
}

/// What instances of a kind cannot honour, read as the union along `extends`: each attribute's
/// nearest declared reason.
pub fn kind_violations(definition: Option<&Definition>, resolve: &DefResolver) -> IndexMap<String, String> {
    let mut out = IndexMap::new();
    let Some(definition) = definition else { return out };
    for declarer in std::iter::once(definition).chain(ancestors_from(definition.extends(), resolve)) {
        for (name, reason) in read_violates_zone(declarer.schema()) {
            out.entry(name).or_insert(reason);
        }
    }
    out
}
