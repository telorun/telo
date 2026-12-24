//! What a call's argument map is paired through. A PARTIAL twin of
//! `../../nodejs/src/argument-map-default.ts`: the step half's pairing — which field of a step item
//! holds its arguments (`stepArgumentMapOf`). What the property declares about an omitted map, its
//! `default:` and `ARGUMENT_MAP_DEFAULT_INVALID` over both halves are owed to 3b-7b3.

use serde_json::Value;

use crate::schema_walk::{gather_property_schemas, topology_role_of};

/// The field of a step item marked `x-telo-topology-role: inputs`, read over the item itself and
/// each branch it offers. The last field marked is the one a step's arguments are read from.
pub fn step_argument_field<'s>(item_schema: &'s Value, root: &'s Value) -> Option<&'s str> {
    gather_property_schemas(item_schema, root).into_iter().rfind(|(_, property)| topology_role_of(property) == Some("inputs")).map(|(key, _)| key)
}
