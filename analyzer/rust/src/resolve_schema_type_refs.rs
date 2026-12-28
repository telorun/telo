//! Schema references to named shapes made canonical: `telo://<Self|Alias>/<Type>`, a written
//! `telo:<Name>/<Type>` and a `!ref` written where a schema belongs, each as `telo:<module>/<Type>`
//! in the declaring module's scope. A PARTIAL twin of `../../nodejs/src/resolve-schema-type-refs.ts`:
//! the copies a reader judging a shape or a kind document compares (`canonicalShapeSchema`,
//! `withCanonicalRefSentinels`), the registry's definition copy (the registered half of
//! `registeredDefinitionForms`), and one field of a declaration as the in-place pass over an
//! analyzed set (`resolveSchemaTypeRefs`) leaves it, its shape-reference stamps included
//! ([`canonical_field`]), a module document's `variables:` / `secrets:` entries aside: no set is
//! rewritten here, so each reader asks for the field it reads.
//!
//! A written `telo:<Name>/<Type>` names a module by name: it becomes the id of the module the
//! written-id rule answers from the writer (`written_schema_id`), and one it answers nothing or two
//! modules for stays as written. An id minted here is never read again, where Node marks each node
//! it mints, so a reader never canonicalizes a schema that is already canonical (a named shape's
//! schema is built canonical, [`canonical_named_shape_schema`]): a minted id would be read again as
//! written.

use serde_json::{Map, Value};
use telo_templating::is_tagged_sentinel;

use telorun_sdk_core::{canonical_type_schema_id, parse_canonical_type_schema_id, parse_telo_type_ref};
use crate::alias_resolver::AliasResolver;
use crate::ref_sentinel_target::ref_sentinel_target;
use crate::resolved_reference::{is_resolved_reference, reference_binding_of, RESOLVED_REFERENCE_MARKER};
use crate::schema_reference::schema_reference_parts;
use crate::written_schema_id::WrittenModuleAnswer;

/// The module declaring the named shape `type_name` reached through `alias` in the writer's
/// scope — the owner a re-export leads to, else the alias's target (`declaring_module`).
pub type ShapeModuleResolver<'a> = dyn Fn(&str, &str) -> Option<String> + 'a;

/// What canonicalizing a schema reads of its writer's module scope — an [`AliasResolver`] answers
/// both.
pub trait ShapeScope {
    /// The module declaring the named shape `type_name` reached through `alias`.
    fn declaring_module(&self, alias: &str, type_name: &str) -> Option<String>;
    /// The module a written canonical id `telo:<name>/<Type>` names.
    fn written_module(&self, name: &str) -> Option<WrittenModuleAnswer>;
}

impl ShapeScope for AliasResolver {
    fn declaring_module(&self, alias: &str, type_name: &str) -> Option<String> {
        AliasResolver::declaring_module(self, alias, type_name).map(str::to_string)
    }

    fn written_module(&self, name: &str) -> Option<WrittenModuleAnswer> {
        AliasResolver::written_module(self, name)
    }
}

/// The identity a written canonical id's module name means in a writer's scope.
type WrittenIdResolver<'a> = dyn Fn(&str) -> Option<String> + 'a;

/// A copy of a named shape's schema with every shape reference nested in it — a resolved `!ref`,
/// the authored `telo://<Self|Alias>/<Type>` or a written `telo:<Name>/<Type>` — made canonical in
/// the declaring module's scope, the form the registry holds a shape in. A reference that resolves
/// to nothing stays as written, for the check that reports it.
pub fn canonical_shape_schema(schema: &Value, own_module: &str, scope: &dyn ShapeScope) -> Value {
    let mut copy = schema.clone();
    let resolve = |authority: &str, type_name: &str| {
        if authority == "Self" {
            Some(own_module.to_string())
        } else {
            scope.declaring_module(authority, type_name)
        }
    };
    let written = |name: &str| scope.written_module(name).and_then(|answer| answer.identity().map(str::to_string));
    canonicalize_in_place(&mut copy, &resolve, &written, Some(own_module), false);
    copy
}

/// [`canonical_shape_schema`] with every `!ref` it holds minted too, the form a named shape's
/// schema is read in: the references written as ids are read first, so an id minted from a `!ref`
/// never meets the written-id rule.
pub fn canonical_named_shape_schema(schema: &Value, own_module: &str, scope: &dyn ShapeScope) -> Value {
    let declaring = |alias: &str, name: &str| scope.declaring_module(alias, name);
    with_canonical_ref_sentinels(&canonical_shape_schema(schema, own_module, scope), Some(own_module), &declaring)
}

/// The `$ref` a node written as `reference` holds once canonical: an authored
/// `telo://<Self|Alias>/<Type>` resolved in the writer's scope, a written `telo:<Name>/<Type>` to
/// the id of the module the written-id rule answers, keeping its pointer; `None` for one neither
/// resolves.
fn minted_ref(reference: &str, resolve_authority: &ShapeModuleResolver, written: &WrittenIdResolver) -> Option<String> {
    let parts = schema_reference_parts(reference);
    let shape = parts.shape?;
    let pointer = if parts.pointer == "#" { "" } else { parts.pointer };
    if let Some((authority, type_name)) = parse_telo_type_ref(shape) {
        let module = resolve_authority(authority, type_name)?;
        return Some(format!("{}{pointer}", canonical_type_schema_id(&module, type_name)));
    }
    let (name, type_name) = parse_canonical_type_schema_id(shape)?;
    let module = written(name)?;
    Some(format!("{}{pointer}", canonical_type_schema_id(&module, type_name)))
}

fn canonicalize_in_place(
    value: &mut Value,
    resolve_authority: &ShapeModuleResolver,
    written: &WrittenIdResolver,
    own_module: Option<&str>,
    is_slot_root: bool,
) {
    if is_tagged_sentinel(value) {
        return;
    }
    match value {
        Value::Array(items) => {
            for item in items {
                canonicalize_in_place(item, resolve_authority, written, own_module, false);
            }
        }
        Value::Object(_) => {
            // A JSON Pointer into a named shape keeps its pointer; the shape is named as a whole
            // shape is. A resolved reference's own stamp is the tag's, never a written id.
            let rewritten = if is_resolved_reference(value) {
                None
            } else {
                value.get("$ref").and_then(Value::as_str).and_then(|reference| minted_ref(reference, resolve_authority, written))
            };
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
                canonicalize_in_place(child, resolve_authority, written, own_module, false);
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

/// The field `field` of `declaration` as `resolveSchemaTypeRefs` leaves it: in a schema, a contract
/// or a signature every shape reference canonical in the declaring module's `scope` — a contract that
/// IS a reference keeping it, the canonical id beside it — and in any other field the canonical id
/// beside each reference whose kind `names_shape`. `None` for an absent field.
pub fn canonical_field(declaration: &Value, field: &str, scope: &dyn ShapeScope, names_shape: &dyn Fn(&str) -> bool) -> Option<Value> {
    let mut copy = declaration.get(field)?.clone();
    let own_module = declaration.pointer("/metadata/module").and_then(Value::as_str);
    let resolve = |authority: &str, type_name: &str| {
        if authority == "Self" {
            own_module.map(str::to_string)
        } else {
            scope.declaring_module(authority, type_name)
        }
    };
    if SCHEMA_FIELDS.contains(&field) || SIGNATURE_FIELDS.contains(&field) {
        let written = |name: &str| scope.written_module(name).and_then(|answer| answer.identity().map(str::to_string));
        canonicalize_in_place(&mut copy, &resolve, &written, own_module, SCHEMA_FIELDS.contains(&field));
    } else if field != "kind" && field != "metadata" {
        stamp_shape_references(&mut copy, &resolve, names_shape);
    }
    Some(copy)
}

/// `stampShapeReferences`: the canonical id beside each resolved reference beneath `value` whose kind
/// `names_shape`; one naming a family member names no shape.
fn stamp_shape_references(value: &mut Value, resolve_authority: &ShapeModuleResolver, names_shape: &dyn Fn(&str) -> bool) {
    if is_tagged_sentinel(value) {
        return;
    }
    if is_resolved_reference(value) {
        let text = |key: &str| value.get(key).and_then(Value::as_str);
        let member = value.get("indexes").and_then(Value::as_array).is_some_and(|indexes| !indexes.is_empty());
        let stamped = text("$ref").is_some_and(|id| parse_canonical_type_schema_id(id).is_some());
        if member || stamped || !names_shape(text("kind").unwrap_or_default()) {
            return;
        }
        let name = text("name").unwrap_or_default();
        let bound = reference_binding_of(value).and_then(|binding| binding.module);
        let id = bound.or_else(|| resolve_authority(text("alias").unwrap_or("Self"), name)).map(|module| canonical_type_schema_id(&module, name));
        if let Some(id) = id {
            value["$ref"] = Value::String(id);
        }
        return;
    }
    match value {
        Value::Array(items) => items.iter_mut().for_each(|item| stamp_shape_references(item, resolve_authority, names_shape)),
        Value::Object(map) => map.values_mut().for_each(|child| stamp_shape_references(child, resolve_authority, names_shape)),
        _ => {}
    }
}

/// The registered half of `registeredDefinitionForms`: `kinds` — the definition with its
/// annotation kinds canonical — with every authored `telo://<authority>/<Type>` in its schema
/// fields and signature made canonical in `own_module`'s scope, and in a contract or a signature a
/// `!ref` too; `None` when nothing changes.
pub fn registered_definition_copy(kinds: &Value, own_module: Option<&str>, scope: &dyn ShapeScope) -> Option<Value> {
    let resolve = |authority: &str, type_name: &str| {
        if authority == "Self" {
            own_module.map(str::to_string)
        } else {
            scope.declaring_module(authority, type_name)
        }
    };
    let written = |name: &str| scope.written_module(name).and_then(|answer| answer.identity().map(str::to_string));
    let map = kinds.as_object()?;
    let mut copy: Option<Map<String, Value>> = None;
    for field in SCHEMA_FIELDS.iter().chain(&SIGNATURE_FIELDS) {
        let Some(value) = map.get(*field) else { continue };
        if let Some(canonical) = canonical_type_ref_strings(value, &resolve, &written, *field != "schema") {
            copy.get_or_insert_with(|| map.clone()).insert(field.to_string(), canonical);
        }
    }
    copy.map(Value::Object)
}

/// `canonicalTypeRefStrings`: `value` with each authored shape reference and written id canonical;
/// `None` when nothing changes. A `!ref` is minted into a node of its own, never read again.
fn canonical_type_ref_strings(value: &Value, resolve_authority: &ShapeModuleResolver, written: &WrittenIdResolver, shape_refs: bool) -> Option<Value> {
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
                if let Some(read) = canonical_type_ref_strings(item, resolve_authority, written, shape_refs) {
                    copy.get_or_insert_with(|| items.clone())[index] = read;
                }
            }
            copy.map(Value::Array)
        }
        Value::Object(map) => {
            let mut copy: Option<Map<String, Value>> = None;
            if let Some(reference) = map.get("$ref").and_then(Value::as_str).filter(|_| !is_resolved_reference(value)) {
                // A written id naming its module's identity already is left in place.
                let rewritten = minted_ref(reference, resolve_authority, written).filter(|minted| minted != reference);
                if let Some(rewritten) = rewritten {
                    copy.get_or_insert_with(|| map.clone()).insert("$ref".to_string(), Value::String(rewritten));
                }
            }
            for (key, child) in map {
                if key == "$ref" {
                    continue;
                }
                if let Some(read) = canonical_type_ref_strings(child, resolve_authority, written, shape_refs) {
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
    use crate::written_schema_id::{written_module_of, StandaloneWrittenModule, WrittenModuleCandidate, WrittenModuleGraph};
    use serde_json::json;
    use std::sync::Arc;

    /// An authored reference and a `!ref` are made canonical in the declaring module, through a
    /// re-export to its owner; a pointer into the shape is kept and an unknown alias left alone.
    #[test]
    fn makes_shape_references_canonical_in_the_declaring_module() {
        let mut scope = AliasResolver::new();
        scope.register_import("Lib", "lib", None);
        scope.register_resource_re_export("Lib", "Row", "rows");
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
            canonical_shape_schema(&schema, "app", &scope)["properties"],
            json!({
                "own": { "$ref": "telo:app/Answer#/properties/x" },
                "row": { "$ref": "telo:rows/Row" },
                "other": { "$ref": "telo:lib/Cell", "title": "kept" },
                "unknown": { "$ref": "telo://Nope/Thing" },
                "local": { "$ref": "#/$defs/A" }
            })
        );
    }

    /// Two modules named `Shared`: the bare name's holder and a suffixed one importing it as
    /// `Other`.
    struct TwoShared;

    impl WrittenModuleGraph for TwoShared {
        fn name_of(&self, identity: &str) -> Option<&str> {
            matches!(identity, "Shared" | "Shared-0123456789ab").then_some("Shared")
        }

        fn import_targets_of(&self, writer: &str) -> Vec<&str> {
            if writer == "Shared-0123456789ab" { vec!["Shared"] } else { Vec::new() }
        }

        fn modules_named(&self, name: &str) -> Vec<&str> {
            if name == "Shared" { vec!["Shared", "Shared-0123456789ab"] } else { Vec::new() }
        }

        fn source_of(&self, _: &str) -> Option<&str> {
            None
        }
    }

    fn suffixed_scope() -> AliasResolver {
        let mut scope = AliasResolver::new();
        scope.register_ungated_alias("Self", "Shared-0123456789ab");
        scope.register_import("Other", "Shared", None);
        scope.bind_written_modules(Arc::new(|name: &str, writer: Option<&str>| written_module_of(name, writer, &TwoShared)));
        scope
    }

    /// A written id names the writer's own module, and the id a `!ref` mints from the holder's
    /// name is never read as written.
    #[test]
    fn reads_a_written_id_from_its_writer_and_never_a_minted_one() {
        let schema = json!({
            "properties": {
                "own": { "$ref": "telo:Shared/X" },
                "holder": { "$ref": "telo://Other/X" },
                "minted": make_ref("Other.X"),
                "ambiguous": { "$ref": "telo:Nobody/X" }
            }
        });
        let minted = json!({
            "own": { "$ref": "telo:Shared-0123456789ab/X" },
            "holder": { "$ref": "telo:Shared/X" },
            "minted": { "$ref": "telo:Shared/X" },
            "ambiguous": { "$ref": "telo:Nobody/X" }
        });
        let scope = suffixed_scope();
        assert_eq!(canonical_named_shape_schema(&schema, "Shared-0123456789ab", &scope)["properties"], minted);
        let definition = json!({ "kind": "Telo.Definition", "inputType": { "properties": { "own": { "$ref": "telo:Shared/X" }, "holder": make_ref("Other.X") } } });
        assert_eq!(
            registered_definition_copy(&definition, Some("Shared-0123456789ab"), &scope).unwrap()["inputType"]["properties"],
            json!({ "own": { "$ref": "telo:Shared-0123456789ab/X" }, "holder": { "$ref": "telo:Shared/X" } })
        );
    }

    /// A written id the rule answers two modules for, or none, stays as written.
    #[test]
    fn leaves_an_ambiguous_written_id_as_written() {
        let mut scope = AliasResolver::new();
        scope.register_ungated_alias("Self", "App");
        scope.bind_written_modules(Arc::new(|name: &str, _: Option<&str>| {
            (name == "Shared").then(|| {
                WrittenModuleAnswer::Ambiguous(vec![
                    WrittenModuleCandidate { identity: "Shared".into(), source: None },
                    WrittenModuleCandidate { identity: "Shared-0123456789ab".into(), source: None },
                ])
            })
        }));
        let schema = json!({ "$ref": "telo:Shared/X" });
        assert_eq!(canonical_shape_schema(&schema, "App", &scope), schema);
        let lone = StandaloneWrittenModule { identity: "App", name: "App" };
        assert_eq!(written_module_of("App", Some("App"), &lone), Some(WrittenModuleAnswer::Identity("App".into())));
    }

    /// A contract that is a reference keeps it beside its id, one inside a schema becomes it, and
    /// elsewhere only a reference to a shape is stamped.
    #[test]
    fn stamps_the_references_a_declaration_holds_as_the_pass_over_a_set_does() {
        let mut scope = AliasResolver::new();
        scope.register_import("Lib", "lib", None);
        let shape = json!({ "__ref": true, "kind": "Telo.JsonSchema", "name": "Row", "alias": "Lib", "indexes": [] });
        let store = json!({ "__ref": true, "kind": "Acme.Store", "name": "db", "indexes": [] });
        let declaration = json!({
            "metadata": { "module": "app" },
            "inputType": shape,
            "outputType": { "properties": { "row": shape } },
            "uses": [shape, store]
        });
        let field = |name| canonical_field(&declaration, name, &scope, &|kind| kind == "Telo.JsonSchema").expect("the field");
        let mut stamped = shape.clone();
        stamped["$ref"] = json!("telo:lib/Row");
        assert_eq!(field("inputType"), stamped);
        assert_eq!(field("outputType")["properties"]["row"], json!({ "$ref": "telo:lib/Row" }));
        assert_eq!(field("uses"), json!([stamped, store]));
    }

    fn make_ref(text: &str) -> Value {
        telo_templating::make_tagged_sentinel(telo_templating::REF_ENGINE, text)
    }
}
