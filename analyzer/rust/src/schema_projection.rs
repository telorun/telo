//! The schema-projection annotations' reader. A PARTIAL twin of
//! `../../nodejs/src/schema-projection.ts`: the annotation as written (`rawSchemaProjection`) and
//! the definition declaring a kind's projection along `extends` (`kindProjectionDeclarer`), which
//! the effective kind folds. Reading a projection, its schema map, its derivation and projecting
//! entries are read by nothing here yet.

use serde_json::Value;

use crate::extends_resolution::DefResolver;
use crate::kind_declaration::Definition;

const PROJECTION: &str = "x-telo-schema-projection";
const PROJECTION_FROM: &str = "x-telo-schema-projection-from";

/// The annotation as written, from the document — which wins — or, misplaced, its `schema:`.
pub fn raw_schema_projection(definition: &Value) -> Option<&Value> {
    let document = definition.as_object()?;
    if let Some(own) = document.get(PROJECTION) {
        return Some(own);
    }
    document.get("schema").and_then(Value::as_object).and_then(|schema| schema.get(PROJECTION))
}

/// The definition declaring a kind's projection — `x-telo-schema-projection` (on the document or
/// in its `schema:`) or `x-telo-schema-projection-from` on the document — nearest along merge-form
/// `extends`; a `base:` child's surface is its own, so the walk stops there. `document_of` reads
/// each definition as the registry holds it.
pub fn kind_projection_declarer<'r, 'd>(
    definition: &'r Definition<'d>,
    resolve: &DefResolver<'_, 'r, 'd>,
    document_of: &dyn Fn(&Definition<'d>) -> Value,
) -> Option<&'r Definition<'d>> {
    let mut seen = std::collections::HashSet::new();
    let mut at = Some(definition);
    while let Some(current) = at {
        if !seen.insert(current.key()) {
            return None;
        }
        // A synthesized kind's definition carries neither annotation.
        if current.synthesized().is_none() {
            let document = document_of(current);
            if document.get(PROJECTION_FROM).is_some() || raw_schema_projection(&document).is_some() {
                return Some(current);
            }
            if document.get("base").is_some_and(|base| !base.is_null()) {
                return None;
            }
        }
        at = resolve(current.extends()?);
    }
    None
}
