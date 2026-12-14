//! A named shape's `extends` folded into its schema. A PARTIAL twin of
//! `../../nodejs/src/validate-cel-context.ts`: `foldTypeExtends` alone; the file's CEL context
//! checks have no twin here.

use serde_json::Value;

use crate::root_context_inheritance::with_joined_root_context;
use telorun_sdk_core::merge_type_schemas;

/// `own_schema` with its `extends` parents merged in, parents first: each parent
/// `resolve_parent` answers, one it cannot resolve left out; the own schema as written when
/// nothing resolves or nothing is extended.
pub fn fold_type_extends(own_schema: &Value, extends_field: Option<&Value>, resolve_parent: &mut dyn FnMut(&Value) -> Option<Value>) -> Value {
    let Some(extends_field) = extends_field.filter(|field| truthy(field)) else { return own_schema.clone() };
    let parents: Vec<&Value> = match extends_field {
        Value::Array(items) => items.iter().collect(),
        single => vec![single],
    };
    let resolved: Vec<Value> = parents.into_iter().filter_map(|parent| resolve_parent(parent)).collect();
    if resolved.is_empty() {
        return own_schema.clone();
    }
    let chain: Vec<&Value> = resolved.iter().chain(std::iter::once(own_schema)).collect();
    Value::Object(with_joined_root_context(merge_type_schemas(&chain), &chain))
}

/// JavaScript's truthiness of a JSON value.
fn truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(flag) => *flag,
        Value::Number(number) => number.as_f64().is_some_and(|n| n != 0.0),
        Value::String(text) => !text.is_empty(),
        Value::Array(_) | Value::Object(_) => true,
    }
}
