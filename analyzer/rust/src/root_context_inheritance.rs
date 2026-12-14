//! How a context declared at a schema's root inherits along `extends`. A root `x-telo-context`
//! names what every CEL site of the resource may read, so a merge-form child's is its parent's
//! with its own laid over it, as a nested region adds to an enclosing one: a binding the child
//! declares replaces the parent's of that name whole, and the child's other context keywords
//! win. A `base:` child's author schema is its own, so it inherits none. Mirrors
//! `../../nodejs/src/root-context-inheritance.ts`.

use serde_json::{Map, Value};

pub const ROOT_CONTEXT_ANNOTATION: &str = "x-telo-context";

/// `own` laid over `inherited`. A side that is no object contributes nothing; with no object on
/// either side `own` is returned as written (`None` for absent).
pub fn join_inherited_root_context(inherited: Option<&Value>, own: Option<&Value>) -> Option<Value> {
    let (Some(Value::Object(own_map)), Some(Value::Object(inherited_map))) = (own, inherited) else {
        return match own {
            Some(Value::Object(_)) => own.cloned(),
            _ => match inherited {
                Some(Value::Object(_)) => inherited.cloned(),
                _ => own.cloned(),
            },
        };
    };
    let mut joined: Map<String, Value> = inherited_map.clone();
    for (key, value) in own_map {
        joined.insert(key.clone(), value.clone());
    }
    let mut properties = Map::new();
    for side in [inherited_map, own_map] {
        if let Some(Value::Object(declared)) = side.get("properties") {
            for (key, value) in declared {
                properties.insert(key.clone(), value.clone());
            }
        }
    }
    if !properties.is_empty() {
        joined.insert("properties".to_string(), Value::Object(properties));
    }
    Some(Value::Object(joined))
}

/// `merged` with its root context the join of each schema's in `chain`, the root-most first;
/// `merged` as it is when none declares one.
pub fn with_joined_root_context(mut merged: Map<String, Value>, chain: &[&Value]) -> Map<String, Value> {
    let mut joined: Option<Value> = None;
    for schema in chain {
        joined = join_inherited_root_context(joined.as_ref(), schema.get(ROOT_CONTEXT_ANNOTATION));
    }
    if let Some(joined) = joined {
        merged.insert(ROOT_CONTEXT_ANNOTATION.to_string(), joined);
    }
    merged
}
