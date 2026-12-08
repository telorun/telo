//! The kind a schema node's zone requirement names. A PARTIAL twin of
//! `../../nodejs/src/zone-slot.ts`: the `zone` of `readRequiresZone` alone; a requirement's key,
//! attributes and reason, and the `provides` / `violates` relations, are read by nothing here.

use serde_json::Value;

const REQUIRES: &str = "x-telo-requires-zone";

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
