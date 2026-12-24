//! The completeness rule of a providing slot's zone attributes. A PARTIAL twin of
//! `../../nodejs/src/validate-zone-slots.ts`: `ZONE_ATTRIBUTE_INCOMPLETE` alone — an attribute
//! declared without one it requires. The other findings of the file (`ZONE_ANNOTATION_INVALID`,
//! `ZONE_ATTRIBUTE_UNKNOWN`) and the pass reporting any of them belong to the zone-walk gap, so
//! nothing reports this one yet either.

use serde_json::Value;
use telorun_sdk_core::zone_attribute::zone_attribute;

/// One declared attribute missing one it requires.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IncompleteAttribute {
    pub attribute: String,
    pub requires: String,
    pub message: String,
}

/// The attributes of a slot's `x-telo-provides-zone` object form that miss a required one, in
/// declaration order, `path` being where the slot is written. Only a known attribute whose value
/// is a reason counts as declared.
pub fn incomplete_attributes(provides: &Value, path: &str) -> Vec<IncompleteAttribute> {
    let Some(declared) = provides.as_object() else { return Vec::new() };
    let declared: Vec<&str> = declared
        .iter()
        .filter(|(name, value)| {
            name.as_str() != "key"
                && zone_attribute(name).is_some()
                && value.as_str().is_some_and(|reason| !reason.is_empty())
        })
        .map(|(name, _)| name.as_str())
        .collect();
    let mut out = Vec::new();
    for name in &declared {
        let Some(entry) = zone_attribute(name) else { continue };
        for dependency in &entry.requires {
            if declared.contains(&dependency.as_str()) {
                continue;
            }
            let described = zone_attribute(dependency).map(|each| each.description.as_str()).unwrap_or_default();
            out.push(IncompleteAttribute {
                attribute: (*name).to_string(),
                requires: dependency.clone(),
                message: format!(
                    "x-telo-provides-zone at '{path}' declares '{name}' without '{dependency}', which it requires. {described} Declare it with its own reason — a generic message is exactly what the required reason exists to prevent."
                ),
            });
        }
    }
    out
}
