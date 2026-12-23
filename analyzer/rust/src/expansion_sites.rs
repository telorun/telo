//! PARTIAL twin of `../../nodejs/src/expansion-sites.ts`: only the Definition-schema case of
//! `expansionCovers`. The rest (`BRANCH_POSITION_INVALID` and the other covers) is owed by 3e-19
//! "choices, configurations and expansion".

use serde_json::Value;
use telo_templating::{expansion_tag_of, is_tagged_sentinel, SPLICE_KEY};

/// True when a `Telo.Definition`'s `schema` holds an expansion tag or a `...` splice key at any
/// depth, below no other tagged value. Node refuses it there, and that refusal covers the
/// definition's `resources:` and body keys.
pub fn definition_schema_covers_body(schema: &Value) -> bool {
    if expansion_tag_of(schema).is_some() {
        return true;
    }
    match schema {
        Value::Object(map) if !is_tagged_sentinel(schema) => {
            map.contains_key(SPLICE_KEY) || map.values().any(definition_schema_covers_body)
        }
        Value::Array(items) => items.iter().any(definition_schema_covers_body),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_schema_holding_an_expansion_construct_covers_the_body() {
        let choice = json!({ "type": "object", "properties": { "a": { "__expand": "if", "if": true, "then": {} } } });
        assert!(definition_schema_covers_body(&choice));
        assert!(definition_schema_covers_body(&json!({ "properties": { "...": [] } })));
        assert!(!definition_schema_covers_body(&json!({ "type": "object", "properties": { "a": { "type": "string" } } })));
        let compiled = json!({ "x": { "__tagged": true, "engine": "cel", "source": "1" } });
        assert!(!definition_schema_covers_body(&compiled));
    }
}
