//! A resource's configuration validated against its kind's schema. Mirrors the built-in half
//! of `../../nodejs/src/definition-schema-store.ts` (`validateResourceConfig` over a schema
//! whose references reach only the manifest's shared fragments): the store of named shapes and
//! layers has no reader here yet.

use serde_json::Value;
use telorun_cel_value::CelValue;

use crate::schema_error_report::SchemaIssue;
use crate::schema_in_place_cycle::recurses_in_place;
use crate::schema_validation::{json_value_of, judged_schema_issues, value_depth_exceeded_error, SchemaValidation, SchemaValidationConfiguration};
use crate::value_depth::nests_past_value_depth_beside;
use crate::stand_in_findings::StandIns;

/// `validateResourceConfig`: `data` validated against `schema`, every finding judged with the
/// stand-ins `data` holds — none for a schema that does not compile or recurses in place — or
/// an error for a validation that could not finish, each value at `own_values` a leaf of its
/// depth.
pub fn validate_resource_config(data: &CelValue, schema: &Value, stand_ins: StandIns, own_values: &[Vec<String>]) -> Result<Vec<SchemaIssue>, String> {
    if recurses_in_place(schema, &|_| None) {
        return Ok(Vec::new());
    }
    if nests_past_value_depth_beside(data, own_values) {
        return Err(value_depth_exceeded_error());
    }
    let mut host = SchemaValidation::new(SchemaValidationConfiguration::Analysis);
    let compiled_schema = json_value_of(schema);
    let Ok(compiled) = host.compile_json(compiled_schema.clone()) else { return Ok(Vec::new()) };
    let errors = compiled.validate(data)?.errors;
    if errors.is_empty() {
        return Ok(Vec::new());
    }
    judged_schema_issues(&host, &errors, data, &compiled_schema, stand_ins)
}
