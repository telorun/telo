//! Schema references to named shapes made canonical: `telo://<Self|Alias>/<Type>` and a `!ref`
//! written where a schema belongs, each as `telo:<module>/<Type>` in the declaring module's scope.
//! A PARTIAL twin of `../../nodejs/src/resolve-schema-type-refs.ts`: the copies a reader judging a
//! shape or a kind document compares (`canonicalShapeSchema`, `withCanonicalRefSentinels`) and the
//! registry's definition copy (the registered half of `registeredDefinitionForms`). The in-place
//! pass over an analyzed set (`resolveSchemaTypeRefs`) and the shape-reference stamps have no
//! reader here.

use serde_json::{Map, Value};
use telo_templating::is_tagged_sentinel;

use telorun_sdk_core::{canonical_type_schema_id, parse_telo_type_ref};
use crate::ref_sentinel_target::ref_sentinel_target;
use crate::resolved_reference::{is_resolved_reference, RESOLVED_REFERENCE_MARKER};
use crate::schema_reference::schema_reference_parts;

/// The module declaring the named shape `type_name` reached through `alias` in the writer's
/// scope — the owner a re-export leads to, else the alias's target (`declaring_module`).
pub type ShapeModuleResolver<'a> = dyn Fn(&str, &str) -> Option<String> + 'a;

/// A copy of a named shape's schema with every shape reference nested in it — a resolved `!ref`,
/// or the authored `telo://<Self|Alias>/<Type>` — made canonical in the declaring module's scope,
/// the form the registry holds a shape in. A reference that resolves to nothing stays as written,
/// for the check that reports it.
pub fn canonical_shape_schema(schema: &Value, own_module: &str, declaring_module: &ShapeModuleResolver) -> Value {
    let mut copy = schema.clone();
    let resolve = |authority: &str, type_name: &str| {
        if authority == "Self" {
            Some(own_module.to_string())
        } else {
            declaring_module(authority, type_name)
        }
    };
    canonicalize_in_place(&mut copy, &resolve, Some(own_module), false);
    copy
}

fn canonicalize_in_place(value: &mut Value, resolve_authority: &ShapeModuleResolver, own_module: Option<&str>, is_slot_root: bool) {
    if is_tagged_sentinel(value) {
        return;
    }
    match value {
        Value::Array(items) => {
            for item in items {
                canonicalize_in_place(item, resolve_authority, own_module, false);
            }
        }
        Value::Object(_) => {
            // A JSON Pointer into a named shape keeps its pointer; the shape is named as a whole
            // shape is.
            let rewritten = value.get("$ref").and_then(Value::as_str).and_then(|reference| {
                let parts = schema_reference_parts(reference);
                let (authority, type_name) = parse_telo_type_ref(parts.shape?)?;
                let module = resolve_authority(authority, type_name)?;
                let pointer = if parts.pointer == "#" { "" } else { parts.pointer };
                Some(format!("{}{pointer}", canonical_type_schema_id(&module, type_name)))
            });
            let named = resolved_ref_in_schema(value);
            let obj = value.as_object_mut().expect("an object");
            if let Some(rewritten) = rewritten {
                obj.insert("$ref".to_string(), Value::String(rewritten));
            }
            // A reference the tag left behind, rewritten in place so a node that carried
            // siblings keeps them.
            if let Some((name, alias)) = named {
                let module = match &alias {
                    None => own_module.map(str::to_string),
                    Some(alias) => resolve_authority(alias, &name),
                };
                if let Some(module) = module {
                    if !is_slot_root {
                        for key in [RESOLVED_REFERENCE_MARKER, "kind", "name", "alias", "indexes"] {
                            obj.shift_remove(key);
                        }
                    }
                    obj.insert("$ref".to_string(), Value::String(canonical_type_schema_id(&module, &name)));
                }
            }
            for child in obj.values_mut() {
                canonicalize_in_place(child, resolve_authority, own_module, false);
            }
        }
        _ => {}
    }
}

/// The fields a definition holds schemas in, whose named-shape references registration makes
/// canonical.
const SCHEMA_FIELDS: [&str; 3] = ["schema", "inputType", "outputType"];

/// A callable's signature: neither is itself a reference slot, so a `!ref` in one names a shape.
const SIGNATURE_FIELDS: [&str; 2] = ["params", "returns"];

/// The registered half of `registeredDefinitionForms`: `kinds` — the definition with its
/// annotation kinds canonical — with every authored `telo://<authority>/<Type>` in its schema
/// fields and signature made canonical in `own_module`'s scope, and in a contract or a signature a
/// `!ref` too; `None` when nothing changes.
pub fn registered_definition_copy(kinds: &Value, own_module: Option<&str>, declaring_module: &ShapeModuleResolver) -> Option<Value> {
    let resolve = |authority: &str, type_name: &str| {
        if authority == "Self" {
            own_module.map(str::to_string)
        } else {
            declaring_module(authority, type_name)
        }
    };
    let map = kinds.as_object()?;
    let mut copy: Option<Map<String, Value>> = None;
    for field in SCHEMA_FIELDS.iter().chain(&SIGNATURE_FIELDS) {
        let Some(value) = map.get(*field) else { continue };
        if let Some(canonical) = canonical_type_ref_strings(value, &resolve, *field != "schema") {
            copy.get_or_insert_with(|| map.clone()).insert(field.to_string(), canonical);
        }
    }
    copy.map(Value::Object)
}

/// `canonicalTypeRefStrings`: `value` with each authored shape reference canonical; `None` when
/// nothing changes.
fn canonical_type_ref_strings(value: &Value, resolve_authority: &ShapeModuleResolver, shape_refs: bool) -> Option<Value> {
    if is_tagged_sentinel(value) {
        if !shape_refs {
            return None;
        }
        let target = ref_sentinel_target(value).filter(|target| target.indexes.is_empty())?;
        let module = resolve_authority(target.alias.as_deref().unwrap_or("Self"), &target.name)?;
        let mut reference = Map::new();
        reference.insert("$ref".to_string(), Value::String(canonical_type_schema_id(&module, &target.name)));
        return Some(Value::Object(reference));
    }
    match value {
        Value::Array(items) => {
            let mut copy: Option<Vec<Value>> = None;
            for (index, item) in items.iter().enumerate() {
                if let Some(read) = canonical_type_ref_strings(item, resolve_authority, shape_refs) {
                    copy.get_or_insert_with(|| items.clone())[index] = read;
                }
            }
            copy.map(Value::Array)
        }
        Value::Object(map) => {
            let mut copy: Option<Map<String, Value>> = None;
            if let Some(reference) = map.get("$ref").and_then(Value::as_str) {
                let parts = schema_reference_parts(reference);
                let rewritten = parts.shape.and_then(parse_telo_type_ref).and_then(|(authority, type_name)| {
                    let module = resolve_authority(authority, type_name)?;
                    let pointer = if parts.pointer == "#" { "" } else { parts.pointer };
                    Some(format!("{}{pointer}", canonical_type_schema_id(&module, type_name)))
                });
                if let Some(rewritten) = rewritten {
                    copy.get_or_insert_with(|| map.clone()).insert("$ref".to_string(), Value::String(rewritten));
                }
            }
            for (key, child) in map {
                if key == "$ref" {
                    continue;
                }
                if let Some(read) = canonical_type_ref_strings(child, resolve_authority, shape_refs) {
                    copy.get_or_insert_with(|| map.clone()).insert(key.clone(), read);
                }
            }
            copy.map(Value::Object)
        }
        _ => None,
    }
}

/// A copy of a value with every `!ref` it holds, at any depth, replaced by the canonical
/// `{ $ref: "telo:<module>/<type>" }`; an alias `resolve_module` cannot answer is left as written.
pub fn with_canonical_ref_sentinels(value: &Value, own_module: Option<&str>, resolve_module: &ShapeModuleResolver) -> Value {
    if let Some(target) = ref_sentinel_target(value) {
        let module = match target.alias.as_deref() {
            None | Some("Self") => own_module.map(str::to_string),
            Some(alias) => resolve_module(alias, &target.name),
        };
        return match module {
            Some(module) => {
                let mut reference = Map::new();
                reference.insert("$ref".to_string(), Value::String(canonical_type_schema_id(&module, &target.name)));
                Value::Object(reference)
            }
            None => value.clone(),
        };
    }
    if is_tagged_sentinel(value) {
        return value.clone();
    }
    match value {
        Value::Array(items) => Value::Array(items.iter().map(|item| with_canonical_ref_sentinels(item, own_module, resolve_module)).collect()),
        Value::Object(map) => Value::Object(
            map.iter().map(|(key, child)| (key.clone(), with_canonical_ref_sentinels(child, own_module, resolve_module))).collect(),
        ),
        other => other.clone(),
    }
}

/// A resolved `!ref` sitting where a schema belongs — its name and alias — or none: a node
/// carrying any key beside the reference's own is a schema beside one, and a family member names
/// no shape.
fn resolved_ref_in_schema(obj: &Value) -> Option<(String, Option<String>)> {
    if !is_resolved_reference(obj) {
        return None;
    }
    if obj.get("indexes").and_then(Value::as_array).is_some_and(|indexes| !indexes.is_empty()) {
        return None;
    }
    let map = obj.as_object()?;
    if map.keys().any(|key| ![RESOLVED_REFERENCE_MARKER, "kind", "name", "alias", "indexes", "$ref"].contains(&key.as_str())) {
        return None;
    }
    let name = map.get("name")?.as_str()?.to_string();
    Some((name, map.get("alias").and_then(Value::as_str).map(str::to_string)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// An authored reference and a `!ref` are made canonical in the declaring module, through a
    /// re-export to its owner; a pointer into the shape is kept and an unknown alias left alone.
    #[test]
    fn makes_shape_references_canonical_in_the_declaring_module() {
        let declaring = |alias: &str, name: &str| match (alias, name) {
            ("Lib", "Row") => Some("rows".to_string()),
            ("Lib", _) => Some("lib".to_string()),
            _ => None,
        };
        let schema = json!({
            "properties": {
                "own": { "$ref": "telo://Self/Answer#/properties/x" },
                "row": { "$ref": "telo://Lib/Row" },
                "other": { "$ref": "telo://Lib/Cell", "title": "kept" },
                "unknown": { "$ref": "telo://Nope/Thing" },
                "local": { "$ref": "#/$defs/A" }
            }
        });
        assert_eq!(
            canonical_shape_schema(&schema, "app", &declaring)["properties"],
            json!({
                "own": { "$ref": "telo:app/Answer#/properties/x" },
                "row": { "$ref": "telo:rows/Row" },
                "other": { "$ref": "telo:lib/Cell", "title": "kept" },
                "unknown": { "$ref": "telo://Nope/Thing" },
                "local": { "$ref": "#/$defs/A" }
            })
        );
    }
}
