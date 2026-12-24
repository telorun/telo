//! The one traversal of the schemas directly beneath a schema node. A PARTIAL twin of
//! `../../nodejs/src/value-schema-slot.ts`: `schemaChildren` alone; the readers of
//! `x-telo-value-schema-from` have no counterpart here.

use serde_json::Value;
use telorun_sdk_core::manifest_path::ConcretePathKey;
use telorun_sdk_core::value_type::value_type_of;

use crate::manifest_schemas::NAME_MAP_KEYWORDS;

/// Keywords whose value is data, never a schema.
const DATA_KEYWORDS: [&str; 4] = ["default", "const", "enum", "examples"];

const X_TELO_TYPE: &str = "x-telo-type";

/// One schema directly beneath a schema node: the keyword holding it, and the name or index it
/// sits at when the keyword holds several.
pub struct SchemaChild<'a> {
    pub keyword: &'a str,
    pub at: Option<ConcretePathKey>,
    pub schema: &'a Value,
}

/// `schemaChildren`: the schemas directly beneath `node`. A keyword position is told from a name
/// position: the value of `default` / `const` / `enum` / `examples` is data and holds no schema,
/// while an entry of a name map is a schema whatever it is called.
pub fn schema_children(node: &Value) -> Vec<SchemaChild<'_>> {
    let mut out = Vec::new();
    for (keyword, value) in node.as_object().into_iter().flatten() {
        let mut push = |at, schema| push_schema(&mut out, keyword, at, schema);
        if keyword == X_TELO_TYPE && value.is_object() {
            // A value type's element argument is a schema: the items a stream yields.
            for parameter in value_type_of(node).into_iter().flat_map(|entry| &entry.parameters).filter(|parameter| parameter.element) {
                if let Some(schema) = value.get(&parameter.name) {
                    push(Some(parameter.name.clone().into()), schema);
                }
            }
            continue;
        }
        if keyword.starts_with("x-telo-") || DATA_KEYWORDS.contains(&keyword.as_str()) {
            continue;
        }
        match value {
            Value::Array(items) => items.iter().enumerate().for_each(|(i, schema)| push(Some(ConcretePathKey::Index(i)), schema)),
            Value::Object(names) if NAME_MAP_KEYWORDS.contains(&keyword.as_str()) => {
                names.iter().for_each(|(name, schema)| push(Some(name.clone().into()), schema));
            }
            _ => push(None, value),
        }
    }
    out
}

fn push_schema<'a>(out: &mut Vec<SchemaChild<'a>>, keyword: &'a str, at: Option<ConcretePathKey>, schema: &'a Value) {
    if schema.is_object() {
        out.push(SchemaChild { keyword, at, schema });
    }
}
