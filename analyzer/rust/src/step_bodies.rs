//! A declaration's step bodies, found through its kind's step-body slots. A PARTIAL twin of
//! `../../nodejs/src/step-bodies.ts`: `stepBodiesOf` and `forEachStep`; a pure step's value slot is
//! owed to 3c-12.

use serde_json::{Map, Value};

use crate::schema_walk::{gather_property_schemas, resolve_local_ref, walk_step_array};
use crate::step_slot::read_step_slot;
use crate::value_schema_walk::PathSegment;

/// One step body of one declaration.
pub struct StepBody<'v, 's> {
    /// The field holding it (`steps`).
    pub field: &'s str,
    /// The field on each step naming what it dispatches (`invoke`).
    pub invoke_field: String,
    pub steps: &'v [Value],
    /// The step item schema, which says how steps nest.
    item_schema: Option<&'s Value>,
}

/// Every step body `declaration` holds, per its kind's author-facing `schema`.
pub fn step_bodies_of<'v, 's>(declaration: &'v Value, schema: &'s Value) -> Vec<StepBody<'v, 's>> {
    let mut out: Vec<StepBody> = Vec::new();
    for (field, field_schema) in gather_property_schemas(schema, schema) {
        let Some(slot) = read_step_slot(field_schema) else { continue };
        if out.iter().any(|body| body.field == field) {
            continue;
        }
        let Some(Value::Array(steps)) = declaration.get(field) else { continue };
        let item_schema = field_schema.get("items").map(|items| resolve_local_ref(items, schema));
        out.push(StepBody { field, invoke_field: slot.invoke, steps, item_schema });
    }
    out
}

/// Visit every step of a body at every nesting depth, with its place (`steps[1].then[0]`).
pub fn for_each_step<'v>(body: &StepBody<'v, '_>, schema: &Value, visit: &mut dyn FnMut(&'v Map<String, Value>, &[PathSegment])) {
    walk_step_array(body.steps, body.item_schema.unwrap_or(&Value::Null), schema, &[PathSegment::Key(body.field.to_string())], visit);
}
