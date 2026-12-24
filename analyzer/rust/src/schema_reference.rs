//! What a schema `$ref` names. A PARTIAL twin of `../../nodejs/src/schema-reference.ts`: the
//! split of a reference at its fragment, a reference resolved to the node it names and the
//! document that node lives in (`resolveSchemaReference`), and a node's own references followed
//! (`followSchemaReferences`). `isPointerReference` has no reader here. [`ReachedShapes`] has no
//! twin in Node, whose lookups answer a document held by the registry.

use indexmap::IndexMap;
use serde_json::Value;

use crate::manifest_navigation::resolve_schema_pointer;

/// Resolves a named shape's canonical id to the shape's schema, its own document.
pub type NamedShapeLookup<'l, 'a> = dyn Fn(&str) -> Option<&'a Value> + 'l;

/// A reference split at its fragment: the named shape it crosses into (none for a
/// document-local pointer) and the pointer, `#`-prefixed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SchemaReferenceParts<'a> {
    pub shape: Option<&'a str>,
    pub pointer: &'a str,
}

pub fn schema_reference_parts(reference: &str) -> SchemaReferenceParts<'_> {
    match reference.find('#') {
        Some(0) => SchemaReferenceParts { shape: None, pointer: reference },
        None => SchemaReferenceParts { shape: Some(reference), pointer: "#" },
        Some(hash) => SchemaReferenceParts { shape: Some(&reference[..hash]), pointer: &reference[hash..] },
    }
}

/// The node `reference` names, written in `document`, and the document it lives in — `None` when
/// it names nothing this can resolve: a local pointer with no known document, a shape the lookup
/// does not answer, a pointer naming no schema object.
pub fn resolve_schema_reference<'a>(
    reference: &str,
    document: Option<&'a Value>,
    lookup: Option<&NamedShapeLookup<'_, 'a>>,
) -> Option<(&'a Value, &'a Value)> {
    let parts = schema_reference_parts(reference);
    let root = match parts.shape {
        None => document?,
        Some(shape) => lookup.and_then(|lookup| lookup(shape)).filter(|root| root.is_object())?,
    };
    let node = resolve_schema_pointer(root, parts.pointer).filter(|node| node.is_object())?;
    Some((node, root))
}

/// `node` with every `$ref` it IS followed through [`resolve_schema_reference`], and the document
/// the last one lives in. A cycle stops where it closes.
pub fn follow_schema_references<'a>(
    node: &'a Value,
    document: Option<&'a Value>,
    lookup: Option<&NamedShapeLookup<'_, 'a>>,
) -> (&'a Value, Option<&'a Value>) {
    let mut seen: Vec<*const Value> = Vec::new();
    let mut at = (node, document);
    while let Some(reference) = at.0.get("$ref").and_then(Value::as_str) {
        if seen.contains(&(at.0 as *const Value)) {
            break;
        }
        seen.push(at.0 as *const Value);
        let Some((next, next_document)) = resolve_schema_reference(reference, at.1, lookup) else { break };
        at = (next, Some(next_document));
    }
    at
}

/// Each named shape a schema reaches by canonical id, read once through `shape_of`: the documents
/// a walk over the schema borrows its references from.
pub struct ReachedShapes {
    shapes: IndexMap<String, Option<Value>>,
}

impl ReachedShapes {
    pub fn of(schema: &Value, shape_of: &dyn Fn(&str) -> Option<Value>) -> Self {
        fn visit(node: &Value, shape_of: &dyn Fn(&str) -> Option<Value>, shapes: &mut IndexMap<String, Option<Value>>) {
            match node {
                Value::Array(items) => items.iter().for_each(|item| visit(item, shape_of, shapes)),
                Value::Object(map) => {
                    for (key, value) in map {
                        if key != "$ref" {
                            if !key.starts_with("x-telo-") {
                                visit(value, shape_of, shapes);
                            }
                            continue;
                        }
                        let Some(id) = value.as_str().and_then(|reference| reference.split('#').next()) else { continue };
                        if telorun_sdk_core::parse_canonical_type_schema_id(id).is_none() || shapes.contains_key(id) {
                            continue;
                        }
                        let shape = shape_of(id);
                        shapes.insert(id.to_string(), shape.clone());
                        if let Some(shape) = shape {
                            visit(&shape, shape_of, shapes);
                        }
                    }
                }
                _ => {}
            }
        }
        let mut shapes = IndexMap::new();
        visit(schema, shape_of, &mut shapes);
        ReachedShapes { shapes }
    }

    pub fn shape(&self, id: &str) -> Option<&Value> {
        self.shapes.get(id)?.as_ref()
    }

    /// Every id reached, one naming nothing included.
    pub fn ids(&self) -> impl Iterator<Item = &str> {
        self.shapes.keys().map(String::as_str)
    }
}
