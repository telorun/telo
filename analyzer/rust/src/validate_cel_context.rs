//! A named shape's `extends` folded into its schema. A PARTIAL twin of
//! `../../nodejs/src/validate-cel-context.ts`: `foldTypeExtends` alone, its
//! parents resolved by the caller; the file's CEL context checks have no twin here.

use serde_json::Value;

use crate::root_context_inheritance::with_joined_root_context;
use telorun_sdk_core::merge_type_schemas;

/// `own_schema` with the `parents` its `extends` resolved to merged in, parents first; the own
/// schema as written where there are none.
pub fn fold_type_extends(own_schema: &Value, parents: &[&Value]) -> Value {
    if parents.is_empty() {
        return own_schema.clone();
    }
    let chain: Vec<&Value> = parents.iter().copied().chain([own_schema]).collect();
    Value::Object(with_joined_root_context(merge_type_schemas(&chain), &chain))
}
