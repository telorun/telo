//! How steps nest in a step body. A PARTIAL twin of `../../nodejs/src/schema-walk.ts`:
//! `walkStepArray` — every step, top-level and nested through the `x-telo-topology-role` forms
//! (`branch`, `branch-list`, `case-map`) — `gatherPropertySchemas` and the `resolveLocalRef`
//! they read a node through (a `#/$defs/<name>` pointer, or a shared manifest fragment). The
//! slot walks of that file have no reader here.

use serde_json::{Map, Value};

use crate::manifest_schemas::{manifest_fragment, MANIFEST_SCHEMA_URI};
use crate::value_schema_walk::PathSegment;

const TOPOLOGY_ROLE: &str = "x-telo-topology-role";

/// The role a schema node plays in a step body, as written.
pub fn topology_role_of(schema: &Value) -> Option<&str> {
    schema.get(TOPOLOGY_ROLE).and_then(Value::as_str)
}

/// `schema` with a `#/$defs/<name>` reference read against `root` and a shared fragment's
/// read as the fragment; anything else as it is.
pub fn resolve_local_ref<'s>(schema: &'s Value, root: &'s Value) -> &'s Value {
    let Some(reference) = schema.get("$ref").and_then(Value::as_str) else { return schema };
    if let Some(name) = reference.strip_prefix("#/$defs/") {
        if let Some(resolved) = root.get("$defs").and_then(|defs| defs.get(name)).filter(|node| node.is_object()) {
            return resolved;
        }
    }
    if reference.starts_with(&format!("{MANIFEST_SCHEMA_URI}#/$defs/")) {
        if let Some(fragment) = manifest_fragment(reference) {
            return fragment;
        }
    }
    schema
}

/// The property schemas of a (possibly variant-bearing) object schema: its own `properties`,
/// then every `oneOf` / `anyOf` / `allOf` branch's, each branch read through
/// [`resolve_local_ref`].
pub fn gather_property_schemas<'s>(schema: &'s Value, root: &'s Value) -> Vec<(&'s str, &'s Value)> {
    let mut out = Vec::new();
    let base = resolve_local_ref(schema, root);
    if let Some(properties) = base.get("properties").and_then(Value::as_object) {
        out.extend(properties.iter().map(|(key, value)| (key.as_str(), value)));
    }
    for variant_key in ["oneOf", "anyOf", "allOf"] {
        for raw in base.get(variant_key).and_then(Value::as_array).into_iter().flatten().filter(|raw| raw.is_object()) {
            let variant = resolve_local_ref(raw, root);
            if let Some(properties) = variant.get("properties").and_then(Value::as_object) {
                out.extend(properties.iter().map(|(key, value)| (key.as_str(), value)));
            }
        }
    }
    out
}

/// Every step of `steps`, written at `path`, and every step nested in it through the roles its
/// item schema's properties play, each with its path (`steps[0].then[1]`).
pub fn walk_step_array<'v>(
    steps: &'v [Value],
    item_schema: &Value,
    root: &Value,
    path: &[PathSegment],
    visit: &mut dyn FnMut(&'v Map<String, Value>, &[PathSegment]),
) {
    let properties = gather_property_schemas(item_schema, root);
    for (index, step) in steps.iter().enumerate() {
        let Some(step) = step.as_object() else { continue };
        let at = with(path, PathSegment::Index(index));
        visit(step, &at);
        for (key, property) in &properties {
            let Some(role) = topology_role_of(property) else { continue };
            dispatch_role(step.get(*key), role, property.get("items"), &with(&at, PathSegment::Key(key.to_string())), item_schema, root, visit);
        }
    }
}

fn dispatch_role<'v>(
    data: Option<&'v Value>,
    role: &str,
    items: Option<&Value>,
    path: &[PathSegment],
    item_schema: &Value,
    root: &Value,
    visit: &mut dyn FnMut(&'v Map<String, Value>, &[PathSegment]),
) {
    match (role, data) {
        ("branch", Some(Value::Array(steps))) => walk_step_array(steps, item_schema, root, path, visit),
        ("case-map", Some(Value::Object(cases))) => {
            for (case, steps) in cases {
                if let Value::Array(steps) = steps {
                    walk_step_array(steps, item_schema, root, &with(path, PathSegment::Key(case.clone())), visit);
                }
            }
        }
        ("branch-list", Some(Value::Array(entries))) => {
            let Some(entry_schema) = items.map(|items| resolve_local_ref(items, root)) else { return };
            let properties = gather_property_schemas(entry_schema, root);
            for (index, entry) in entries.iter().enumerate() {
                let Some(entry) = entry.as_object() else { continue };
                for (key, property) in &properties {
                    let Some(role) = topology_role_of(property) else { continue };
                    let at = with(&with(path, PathSegment::Index(index)), PathSegment::Key(key.to_string()));
                    dispatch_role(entry.get(*key), role, property.get("items"), &at, item_schema, root, visit);
                }
            }
        }
        _ => {}
    }
}

fn with(path: &[PathSegment], segment: PathSegment) -> Vec<PathSegment> {
    let mut out = path.to_vec();
    out.push(segment);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::value_schema_walk::render_value_path;
    use serde_json::json;

    /// Steps nest through the shared step grammar's roles: a branch, a case map, a branch list.
    #[test]
    fn visits_every_step_through_the_roles_of_the_step_grammar() {
        let step = manifest_fragment("telo://manifest#/$defs/Step").expect("the step fragment");
        let steps = json!([
            { "name": "a", "invoke": {} },
            { "if": true, "then": [{ "name": "b" }], "elseif": [{ "if": false, "then": [{ "name": "c" }] }], "else": [{ "name": "d" }] },
            { "switch": "x", "cases": { "one": [{ "name": "e" }] }, "default": [{ "name": "f" }] },
            { "try": [{ "name": "g" }], "catch": [{ "name": "h" }] }
        ]);
        let mut seen = Vec::new();
        walk_step_array(steps.as_array().unwrap(), step, step, &[PathSegment::Key("steps".into())], &mut |_, path| {
            seen.push(render_value_path(path))
        });
        assert_eq!(
            seen,
            [
                "steps[0]", "steps[1]", "steps[1].elseif[0].then[0]", "steps[1].then[0]", "steps[1].else[0]", "steps[2]",
                "steps[2].cases.one[0]", "steps[2].default[0]", "steps[3]", "steps[3].try[0]", "steps[3].catch[0]"
            ]
        );
    }
}
