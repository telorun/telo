//! Walks over a kind's schema that follow references into named shapes. A PARTIAL twin of
//! `../../nodejs/src/kind-shape-walk.ts`: `pathEnds`, over the reader of one configuration
//! (`named_shape_reader`), where every shape has one class and every end holds. The class walks
//! and the reach fixpoint over the classes of varying shapes have no reader here.
//!
//! A reference to a kind's schema id is followed through the schema store, as Node follows it
//! ([`KindSchemas`]); a path crossing a kind whose schema is not derived here (a synthesized kind,
//! 3e-20 and 3d-16), a shape the reader does not read, or a reference to any other non-local id is
//! not read, and the verdict over it stays silent. [`KindSchemas`] records both kinds of id it
//! cannot read — an underivable kind's and a shape's the reader answers not read — and reads a
//! shape's classes only where the reader answers it present.

use std::collections::{HashMap, HashSet};

use serde_json::Value;

use crate::manifest_navigation::{property_schemas, resolve_schema_pointer};
use crate::definition_registry::DefinitionRegistry;
use crate::named_shape_reader::{NamedShapeReader, ShapeAnswer};
use telorun_sdk_core::parse_canonical_type_schema_id;
use crate::schema_reference::{count_walk_steps, follow_schema_references, schema_reference_parts};

/// The kinds' schemas a walk from some documents may follow, by id, each read through the schema
/// store; an id whose kind's schema is not derived here is not read.
#[derive(Default)]
pub struct KindSchemas {
    schemas: HashMap<String, Value>,
    not_read: HashSet<String>,
    seen: HashSet<String>,
}

impl KindSchemas {
    /// [`reach`](Self::reach) of each of `roots`.
    pub fn reached(defs: &DefinitionRegistry, shapes: &NamedShapeReader, roots: &[&Value]) -> Self {
        let mut out = KindSchemas::default();
        roots.iter().for_each(|root| out.reach(defs, shapes, root));
        out
    }

    /// Adds the kind schemas `root` reaches through its references, the named shapes' classes and
    /// the kind schemas they reach in turn, those another root reached read already.
    pub fn reach(&mut self, defs: &DefinitionRegistry, shapes: &NamedShapeReader, root: &Value) {
        fn references(node: &Value, out: &mut Vec<String>) {
            count_walk_steps(1);
            match node {
                Value::Array(items) => items.iter().for_each(|item| references(item, out)),
                Value::Object(map) => {
                    if let Some(shape) = map.get("$ref").and_then(Value::as_str).and_then(|reference| schema_reference_parts(reference).shape) {
                        out.push(shape.to_string());
                    }
                    map.values().for_each(|child| references(child, out));
                }
                _ => {}
            }
        }
        let mut pending: Vec<String> = Vec::new();
        references(root, &mut pending);
        while let Some(id) = pending.pop() {
            if self.seen.contains(&id) || parse_canonical_type_schema_id(&id).is_none() {
                continue;
            }
            self.seen.insert(id.clone());
            if shapes.is_shape_id(&id) {
                match shapes.answer(&id) {
                    ShapeAnswer::Present(classes) => classes.iter().for_each(|class| references(&class.schema, &mut pending)),
                    ShapeAnswer::Absent => {}
                    ShapeAnswer::NotRead(_) => {
                        self.not_read.insert(id);
                    }
                }
                continue;
            }
            if defs.is_not_derived_kind_id(&id) {
                self.not_read.insert(id);
                continue;
            }
            if let Some(schema) = defs.schema_for_id(&id) {
                references(&schema, &mut pending);
                self.schemas.insert(id, schema);
            }
        }
    }
}

/// A path continued inside a named shape: the shape, the pointer into it and the property names
/// still to follow — those from `from` on.
#[derive(Clone, PartialEq, Eq, Hash)]
struct PathAt {
    target: String,
    pointer: String,
    from: usize,
}

enum PathStep<'a> {
    /// The path ends at the node, or names nothing.
    End(Option<&'a Value>),
    /// The path continues inside a named shape.
    Into(PathAt),
    /// The path crosses something this analysis does not read.
    Unread,
}

/// The nodes the property names `segments` lead to from `node` (written in `document`), every
/// reference on the way followed — a document-local pointer in place, a named shape through the
/// reader, each place inside a shape walked once — each `None` where the path names nothing; a
/// shape nothing declares ends nowhere. `None` where the path crosses what is not read.
pub fn path_ends<'a>(
    shapes: &'a NamedShapeReader,
    kinds: &'a KindSchemas,
    node: &'a Value,
    document: Option<&'a Value>,
    segments: &[String],
) -> Option<Vec<Option<&'a Value>>> {
    let lookup = |id: &str| if shapes.is_shape_id(id) { None } else { kinds.schemas.get(id) };
    let step = |node: &'a Value, within: Option<&'a Value>, mut from: usize| -> PathStep<'a> {
        let (mut current, mut doc) = (node, within);
        loop {
            let (followed, followed_document) = follow_schema_references(current, doc, Some(&lookup));
            current = followed;
            doc = followed_document;
            if let Some(reference) = current.get("$ref").and_then(Value::as_str) {
                let parts = schema_reference_parts(reference);
                if let Some(shape) = parts.shape {
                    if shapes.is_shape_id(shape) {
                        return PathStep::Into(PathAt {
                            target: shape.to_string(),
                            pointer: parts.pointer.to_string(),
                            from,
                        });
                    }
                    // A kind's id resolves through the store; any other id is not read here.
                    if parse_canonical_type_schema_id(shape).is_none() || kinds.not_read.contains(shape) {
                        return PathStep::Unread;
                    }
                }
            }
            count_walk_steps(1);
            let Some(first) = segments.get(from) else { return PathStep::End(Some(current)) };
            let next = property_schemas(current).into_iter().find(|(key, _)| key == first).map(|(_, next)| next);
            match next.filter(|next| next.is_object()) {
                Some(next) => {
                    current = next;
                    from += 1;
                }
                None => return PathStep::End(None),
            }
        }
    };
    // A pointer naming nothing in a shape leaves the reference itself, as a reference that
    // resolves to nothing does: an end that is no schema node here, read as present.
    let class_step = |schema: &'a Value, place: &PathAt| -> PathStep<'a> {
        match resolve_schema_pointer(schema, &place.pointer).filter(|inner| inner.is_object()) {
            Some(inner) => step(inner, Some(schema), place.from),
            None if place.from == segments.len() => PathStep::End(Some(&DANGLING)),
            None => PathStep::End(None),
        }
    };
    let mut ends = Vec::new();
    let mut pending = match step(node, document, 0) {
        PathStep::End(end) => return Some(vec![end]),
        PathStep::Unread => return None,
        PathStep::Into(place) => vec![place],
    };
    let mut visited: HashSet<PathAt> = HashSet::new();
    while let Some(place) = pending.pop() {
        if !visited.insert(place.clone()) {
            continue;
        }
        let classes = match shapes.answer(&place.target) {
            ShapeAnswer::Present(classes) => classes,
            ShapeAnswer::Absent => continue,
            ShapeAnswer::NotRead(_) => return None,
        };
        for class in classes {
            match class_step(&class.schema, &place) {
                PathStep::End(end) => ends.push(end),
                PathStep::Into(next) => pending.push(next),
                PathStep::Unread => return None,
            }
        }
    }
    Some(ends)
}

/// The node a reference naming nothing inside a shape ends at: a node that is there, and no
/// schema the verdicts read beyond its presence.
static DANGLING: Value = Value::Null;
