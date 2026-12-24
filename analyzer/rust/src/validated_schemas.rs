//! The schemas Telo validates values against, as declared — the documents the in-place cycle
//! rule (`schema_in_place_cycle`) is judged over. Mirrors the part of
//! `../../nodejs/src/validated-schemas.ts` this analyzer reads: a kind's `schema:`, `status:`,
//! contracts and signature, a need type's `fields` (each its own document) and `parameters`,
//! each `variables:` / `secrets:` entry of a module document, and the local references a document
//! writes naming no node of it. A named shape's cycle is read over its own document alone; a
//! callable instance's own signature has no reader here.

use serde_json::Value;
use telorun_sdk_core::manifest_path::append_concrete_key;

use crate::residual_schema::residual_entry_schema;
use crate::schema_in_place_cycle::{in_place_cycle_through, lookup_target, InPlaceGraph, InPlaceHop, InPlaceTarget};
use crate::manifest_schemas::{is_hoisted_fragment_def_key, NAME_MAP_KEYWORDS};
use crate::schema_in_place_cycle::{node_at, pointer_segments, written_references};
use crate::system_kinds::is_module_document;
use crate::types::kind_of;

/// The kind of a need type document.
const NEED_TYPE: &str = "Telo.NeedType";

/// A schema a declaration validates values against, and the field holding it.
#[derive(Debug, Clone)]
pub struct SchemaDocument {
    pub path: String,
    pub schema: Value,
}

/// An inline type field's schema: raw JSON Schema, or the `schema` of an inline
/// `{ kind, schema }` declaration; a reference holds none.
fn type_field_schema(value: Option<&Value>, path: &str) -> Option<SchemaDocument> {
    let object = value?.as_object()?;
    if object.get("kind").is_some_and(Value::is_string) {
        let schema = object.get("schema").filter(|schema| schema.is_object())?;
        return Some(SchemaDocument { path: format!("{path}.schema"), schema: schema.clone() });
    }
    if object.get("__ref").is_some_and(Value::is_string) || object.get("name").is_some_and(Value::is_string) {
        return None;
    }
    Some(SchemaDocument { path: path.to_string(), schema: value?.clone() })
}

/// Every schema a kind's definition validates values against: its `schema:`, `status:`,
/// contracts and signature, and a need type's fields and `parameters` — each field a document of
/// its own, as the environment read validates each, in place of the `schema:` composing them.
pub fn definition_schema_documents(definition: &Value) -> Vec<SchemaDocument> {
    let mut out = Vec::new();
    let need_type = kind_of(definition) == Some(NEED_TYPE);
    if need_type {
        if let Some(fields) = definition.get("fields").and_then(Value::as_object) {
            for (name, field) in fields {
                if field.is_object() {
                    out.push(SchemaDocument { path: format!("fields.{name}"), schema: field.clone() });
                }
            }
        }
    }
    for field in ["schema", "status"] {
        if need_type && field == "schema" {
            continue;
        }
        if let Some(schema) = definition.get(field).filter(|schema| schema.is_object()) {
            out.push(SchemaDocument { path: field.to_string(), schema: schema.clone() });
        }
    }
    for field in ["inputType", "outputType"] {
        out.extend(type_field_schema(definition.get(field), field));
    }
    if let Some(params) = definition.get("params").and_then(Value::as_array) {
        for (i, param) in params.iter().enumerate() {
            if let Some(schema) = param.get("schema").filter(|schema| schema.is_object()) {
                out.push(SchemaDocument { path: format!("params[{i}].schema"), schema: schema.clone() });
            }
        }
    }
    if let Some(schema) = definition.get("returns").and_then(|returns| returns.get("schema")).filter(|schema| schema.is_object()) {
        out.push(SchemaDocument { path: "returns.schema".to_string(), schema: schema.clone() });
    }
    if need_type {
        if let Some(parameters) = definition.get("parameters").filter(|parameters| parameters.is_object()) {
            out.push(SchemaDocument { path: "parameters".to_string(), schema: parameters.clone() });
        }
    }
    out
}

/// The schema each `variables:` / `secrets:` entry of a module document holds its value to,
/// keyed `variables.<name>` / `secrets.<name>`: each entry is a document of its own.
pub fn module_input_schema_documents(module_document: &Value) -> Vec<SchemaDocument> {
    if !kind_of(module_document).is_some_and(is_module_document) {
        return Vec::new();
    }
    let mut out = Vec::new();
    for block in ["variables", "secrets"] {
        let Some(entries) = module_document.get(block).and_then(Value::as_object) else { continue };
        for (name, entry) in entries {
            if entry.is_object() {
                out.push(SchemaDocument { path: append_concrete_key(block, name), schema: residual_entry_schema(entry) });
            }
        }
    }
    out
}

/// A schema document's first in-place cycle, and the field holding it.
#[derive(Debug, Clone)]
pub struct DocumentCycle {
    pub path: String,
    pub cycle: Vec<InPlaceHop>,
}

/// The in-place cycles `documents` close through their own local references alone, each
/// document keyed by its field path — what a declaration nothing else references can recurse
/// through.
pub fn local_in_place_cycles(documents: &[SchemaDocument]) -> Vec<DocumentCycle> {
    struct Local<'d>(&'d SchemaDocument);
    impl InPlaceGraph for Local<'_> {
        fn document_of(&self, document: &str) -> Option<Value> {
            (document == self.0.path).then(|| self.0.schema.clone())
        }
        fn target_of(&self, reference: &str, document: &str) -> Option<InPlaceTarget> {
            lookup_target(reference, document, |_| false)
        }
    }
    documents
        .iter()
        .filter_map(|document| {
            in_place_cycle_through(&document.path, &Local(document))
                .map(|cycle| DocumentCycle { path: document.path.clone(), cycle })
        })
        .collect()
}

/// `shapeInPlaceCycle`, read over the shape's own document alone: the in-place cycle the named
/// shape `id` closes through its own references, local ones or its id.
pub fn shape_in_place_cycle(id: &str, schema: &Value) -> Option<Vec<InPlaceHop>> {
    struct Shape<'d>(&'d str, &'d Value);
    impl InPlaceGraph for Shape<'_> {
        fn document_of(&self, document: &str) -> Option<Value> {
            (document == self.0).then(|| self.1.clone())
        }
        fn target_of(&self, reference: &str, document: &str) -> Option<InPlaceTarget> {
            lookup_target(reference, document, |target| target == self.0)
        }
    }
    in_place_cycle_through(id, &Shape(id, schema))
}

/// One key of the way from a document's root to a node: a member name, or a list index.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DocumentKey {
    Name(String),
    Index(usize),
}

/// A `#` reference a schema document writes that names no node of it.
#[derive(Debug, Clone)]
pub struct DanglingLocalReference {
    /// The field holding the document.
    pub path: String,
    /// The keys of the node writing the reference, from the document's root.
    pub keys: Vec<DocumentKey>,
    pub reference: String,
}

/// Every `#` / `#/…` reference of `documents` naming no node of the document it is written in —
/// what a validator compiling the document alone cannot resolve. A reference beneath a nested
/// `$id` or an annotation is read against another base and is not judged, nor is a reserved
/// fragment pointer, which fragment expansion places.
pub fn dangling_local_references(documents: &[SchemaDocument]) -> Vec<DanglingLocalReference> {
    let mut out = Vec::new();
    for document in documents {
        for written in written_references(&document.schema) {
            let reference = &written.reference;
            if reference != "#" && !reference.starts_with("#/") {
                continue;
            }
            let target = pointer_segments(reference);
            if target.first().map(String::as_str) == Some("$defs") && target.get(1).is_some_and(|key| is_hoisted_fragment_def_key(key)) {
                continue;
            }
            let Some(keys) = keys_along(&document.schema, &pointer_segments(&written.at)) else { continue };
            if node_at(&document.schema, reference).is_none() {
                out.push(DanglingLocalReference { path: document.path.clone(), keys, reference: reference.clone() });
            }
        }
    }
    out
}

/// `segments` as keys, a list index a number; none where the way passes a nested `$id` or an
/// annotation.
fn keys_along(document: &Value, segments: &[String]) -> Option<Vec<DocumentKey>> {
    let mut keys: Vec<DocumentKey> = Vec::new();
    let mut node = Some(document);
    for segment in segments {
        if let Some(Value::Array(items)) = node {
            let index: usize = segment.parse().ok()?;
            keys.push(DocumentKey::Index(index));
            node = items.get(index);
            continue;
        }
        let named = matches!(keys.last(), Some(DocumentKey::Name(last)) if NAME_MAP_KEYWORDS.contains(&last.as_str()));
        if !named && segment.starts_with("x-") {
            return None;
        }
        node = node.and_then(Value::as_object).and_then(|map| map.get(segment));
        keys.push(DocumentKey::Name(segment.clone()));
        if node.and_then(|node| node.get("$id")).is_some_and(Value::is_string) {
            return None;
        }
    }
    Some(keys)
}
