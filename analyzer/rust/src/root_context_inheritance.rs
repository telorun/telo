//! How a context declared at a schema's root inherits along `extends`. A root `x-telo-context`
//! names what every CEL site of the resource may read, so a merge-form child's is its parent's
//! with its own laid over it, as a nested region adds to an enclosing one: a binding the child
//! declares replaces the parent's of that name whole, and the child's other context keywords
//! win. A `base:` child's author schema is its own but for what its parent says of the roots
//! nothing declares: the child stands wherever its parent does, while the parent's named bindings
//! are read off the parent's own fields. Mirrors `../../nodejs/src/root-context-inheritance.ts`.

use serde_json::{Map, Value};

use crate::schema_reference::{resolve_schema_reference, schema_reference_parts};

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

/// `own`, a `base:` child's schema, with what `parent`'s effective one says at its root of the
/// roots it does not declare — `"*"` or a barrier — beneath the child's own context: an
/// `additionalProperties` the child writes replaces it. One naming a `$defs` entry is read in
/// `parent`, the document writing it, a named shape's through `shape_of`. `own` itself where the
/// parent says nothing.
pub fn with_inherited_undeclared_roots(mut own: Value, parent: &Value, shape_of: &dyn Fn(&str) -> Option<Value>) -> Value {
    let Some(undeclared) = parent.get(ROOT_CONTEXT_ANNOTATION).and_then(|context| context.get("additionalProperties")) else { return own };
    let undeclared = read_through_definitions(undeclared, parent, shape_of);
    if !says_of_undeclared_roots(&undeclared) {
        return own;
    }
    let inherited = Value::Object(Map::from_iter([("additionalProperties".to_string(), undeclared)]));
    let joined = join_inherited_root_context(Some(&inherited), own.get(ROOT_CONTEXT_ANNOTATION));
    if let (Value::Object(own), Some(joined)) = (&mut own, joined) {
        own.insert(ROOT_CONTEXT_ANNOTATION.to_string(), joined);
    }
    own
}

/// `node`, or — naming an entry of the `$defs` / `definitions` of `document`, or of a named shape
/// `shape_of` answers, that says why a root is withheld — that entry with the node's own keys over
/// it.
fn read_through_definitions(node: &Value, document: &Value, shape_of: &dyn Fn(&str) -> Option<Value>) -> Value {
    let named = node.get("$ref").and_then(Value::as_str).filter(|reference| {
        let mut steps = schema_reference_parts(reference).pointer.split('/');
        steps.next() == Some("#") && matches!(steps.next(), Some("$defs" | "definitions")) && steps.next().is_some_and(|entry| !entry.is_empty()) && steps.next().is_none()
    });
    let shape = named.and_then(|reference| schema_reference_parts(reference).shape).and_then(shape_of);
    let target = named.and_then(|reference| resolve_schema_reference(reference, Some(document), Some(&|_| shape.as_ref()))).map(|(target, _)| target);
    let (Some(target), Value::Object(own)) = (target.filter(|target| withheld_reason(target).is_some()), node) else { return node.clone() };
    let mut read = target.as_object().cloned().unwrap_or_default();
    read.extend(own.iter().filter(|(key, _)| *key != "$ref").map(|(key, value)| (key.clone(), value.clone())));
    Value::Object(read)
}

/// Whether an `additionalProperties` says anything of the roots a context does not declare
/// (`undeclaredRootsOf`, `context-undeclared-roots.ts`): the reason alone, or beside `"*"`.
fn says_of_undeclared_roots(node: &Value) -> bool {
    withheld_reason(node).is_some() && node.get("x-telo-context-from-referrer").is_none_or(|from| from == "*")
}

/// Why `node` is withheld, itself or through a branch of its `anyOf` (`withheldReason`,
/// `context-withheld.ts`).
fn withheld_reason(node: &Value) -> Option<&str> {
    let own = node.get("x-telo-context-withheld").and_then(Value::as_str).filter(|reason| !reason.trim().is_empty());
    own.or_else(|| node.get("anyOf")?.as_array()?.iter().find_map(withheld_reason))
}
