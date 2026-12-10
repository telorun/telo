//! Where a kind's schema declares its reference slots, each at the pattern of places a value
//! of the resource sits. A PARTIAL twin of `../../nodejs/src/reference-reach.ts`: `reachOfSchema`'s
//! reference slots, the kinds each declares and the `inputs:` pointer `siteRefEntry` reads,
//! walked as Node walks them — `properties`, `items` of an array, `additionalProperties`, union and `allOf` branches and local `$ref`s,
//! stopping at an `x-telo-scope`, an `x-telo-schema-from`, a step body and a non-local `$ref`,
//! and the named shapes the stops at a non-local `$ref` (or a `!ref <Shape>` where a schema
//! belongs) hand off to. The other stops, step slots, declarations, value alternatives and
//! recursion back-edges it records are read by nothing here.

use std::collections::HashSet;

use indexmap::IndexMap;
use serde_json::Value;
use telo_templating::ref_sentinel_source;

use crate::ref_sentinel_target::ref_sentinel_target;

use crate::ref_slot::{ref_slot_inputs, ref_slot_kinds};
use crate::schema_reference::schema_reference_parts;
use crate::manifest_navigation::resolve_schema_pointer;
use crate::step_slot::is_step_slot;

/// One segment of a pattern: a property name, every item of a list, or every value of a map.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum PatternSegment {
    Key(String),
    Items,
    MapValues,
}

/// The reference slots recorded at one pattern, each slot's declared kinds.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReachPath {
    pub pattern: Vec<PatternSegment>,
    pub refs: Vec<Vec<String>>,
    /// The first `inputs:` pointer a slot recorded here writes — the argument map its call
    /// pairs with its target.
    pub inputs: Option<String>,
}

impl ReachPath {
    /// True when the pattern names one value: reached through properties only.
    pub fn single_valued(&self) -> bool {
        is_single_valued(&self.pattern)
    }
}

/// The named shapes written at one pattern, each a non-local `$ref` as written.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReachStop {
    pub pattern: Vec<PatternSegment>,
    pub shapes: Vec<String>,
}

impl ReachStop {
    /// True when the pattern names one value: reached through properties only.
    pub fn single_valued(&self) -> bool {
        is_single_valued(&self.pattern)
    }
}

fn is_single_valued(pattern: &[PatternSegment]) -> bool {
    pattern.iter().all(|segment| matches!(segment, PatternSegment::Key(_)))
}

/// One schema's reach: its reference slots and its named-shape stops, each by pattern in the
/// order the pattern is first recorded.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SchemaReach {
    pub paths: Vec<ReachPath>,
    pub stops: Vec<ReachStop>,
}

/// The reach of a kind's schema, entered at its root as a resource's.
pub fn reach_of_schema(schema: &Value) -> SchemaReach {
    reach_of_node(schema, schema)
}

/// The reach of `node`, a schema inside `document` its local `$ref`s resolve against.
pub fn reach_of_node(document: &Value, node: &Value) -> SchemaReach {
    let mut walk =
        Walk { document, paths: IndexMap::new(), stops: IndexMap::new(), recorded: HashSet::new(), on_stack: vec![node] };
    walk.visit_node(node, &[]);
    SchemaReach { paths: walk.paths.into_values().collect(), stops: walk.stops.into_values().collect() }
}

struct Walk<'s> {
    document: &'s Value,
    paths: IndexMap<Vec<PatternSegment>, ReachPath>,
    stops: IndexMap<Vec<PatternSegment>, ReachStop>,
    /// Each (pattern, node) already recorded: one node reached twice at one pattern is one slot.
    recorded: HashSet<(Vec<PatternSegment>, *const Value)>,
    /// Each node on the current descent.
    on_stack: Vec<&'s Value>,
}

fn with(path: &[PatternSegment], segment: PatternSegment) -> Vec<PatternSegment> {
    let mut out = path.to_vec();
    out.push(segment);
    out
}

/// The node a local `$ref` names in `document`; a non-local reference is not followed.
fn resolve_local_reference<'s>(node: &Value, document: &'s Value) -> Option<&'s Value> {
    let reference = node.get("$ref").and_then(Value::as_str).filter(|reference| reference.starts_with('#'))?;
    resolve_schema_pointer(document, schema_reference_parts(reference).pointer).filter(|target| target.is_object())
}

impl<'s> Walk<'s> {
    fn first_time(&mut self, path: &[PatternSegment], node: &Value) -> bool {
        self.recorded.insert((path.to_vec(), node as *const Value))
    }

    fn visit_node(&mut self, node: &'s Value, path: &[PatternSegment]) {
        let Some(schema) = node.as_object() else { return };
        if schema.contains_key("x-telo-scope") || schema.contains_key("x-telo-schema-from") {
            return;
        }
        if is_step_slot(node) {
            // A step list whose items are themselves a reference slot is walked as any slot is.
            if let Some(items) = schema.get("items").filter(|items| self.items_are_reference_slot(items)) {
                self.visit_node(items, &with(path, PatternSegment::Items));
            }
            return;
        }
        if let Some(kinds) = ref_slot_kinds(node).filter(|kinds| !kinds.is_empty()) {
            if self.first_time(path, node) {
                let at = self
                    .paths
                    .entry(path.to_vec())
                    .or_insert_with(|| ReachPath { pattern: path.to_vec(), refs: Vec::new(), inputs: None });
                at.refs.push(kinds);
                if at.inputs.is_none() {
                    at.inputs = ref_slot_inputs(node).map(str::to_string);
                }
            }
            // A slot's branches may be object shapes carrying their own nested slots.
            self.visit_variants(node, path);
            return;
        }
        if schema.get("$ref").is_some_and(Value::is_string) || ref_sentinel_source(node).is_some() {
            self.follow_ref(node, path);
            return;
        }
        if schema.get("type").and_then(Value::as_str) == Some("array") {
            if let Some(items) = schema.get("items") {
                self.visit_node(items, &with(path, PatternSegment::Items));
            }
        }
        self.visit_properties(node, path);
        self.visit_variants(node, path);
        self.visit_map_value(node, path);
    }

    fn items_are_reference_slot(&self, items: &Value) -> bool {
        if !items.is_object() {
            return false;
        }
        let node = if items.get("$ref").is_some_and(Value::is_string) {
            match resolve_local_reference(items, self.document) {
                Some(target) => target,
                None => return false,
            }
        } else {
            items
        };
        ref_slot_kinds(node).is_some_and(|kinds| !kinds.is_empty())
    }

    fn visit_properties(&mut self, schema: &'s Value, path: &[PatternSegment]) {
        match schema.get("properties") {
            Some(Value::Object(properties)) => {
                for (key, property) in properties {
                    self.visit_node(property, &with(path, PatternSegment::Key(key.clone())));
                }
            }
            Some(Value::Array(properties)) => {
                for (index, property) in properties.iter().enumerate() {
                    self.visit_node(property, &with(path, PatternSegment::Key(index.to_string())));
                }
            }
            _ => {}
        }
    }

    fn visit_variants(&mut self, schema: &'s Value, path: &[PatternSegment]) {
        for key in ["oneOf", "anyOf", "allOf"] {
            let Some(variants) = schema.get(key).and_then(Value::as_array) else { continue };
            for variant in variants.iter().filter(|variant| variant.is_object()) {
                self.visit_variant(variant, path);
            }
        }
    }

    /// One branch of a union: its own root is no slot (the parent's slot read it), so only what
    /// lies below it is walked, and a `$ref` branch is followed as a node of its own.
    fn visit_variant(&mut self, variant: &'s Value, path: &[PatternSegment]) {
        if variant.get("$ref").is_some_and(Value::is_string) || ref_sentinel_source(variant).is_some() {
            self.follow_ref(variant, path);
            return;
        }
        self.visit_properties(variant, path);
        if variant.get("type").and_then(Value::as_str) == Some("array") {
            if let Some(items) = variant.get("items") {
                self.visit_node(items, &with(path, PatternSegment::Items));
            }
        }
        self.visit_map_value(variant, path);
    }

    /// A local `$ref` is followed; a non-local one is recorded as a stop, and so is a `!ref
    /// <Shape>` where a schema belongs — in the `telo://<Alias>/<Shape>` spelling naming the same
    /// shape.
    fn follow_ref(&mut self, node: &'s Value, path: &[PatternSegment]) {
        let written = if ref_sentinel_source(node).is_some() {
            let Some(target) = ref_sentinel_target(node) else { return };
            format!("telo://{}/{}", target.alias.as_deref().unwrap_or("Self"), target.name)
        } else {
            match node.get("$ref").and_then(Value::as_str) {
                Some(reference) if !reference.starts_with('#') => reference.to_string(),
                _ => String::new(),
            }
        };
        if !written.is_empty() {
            let stop = self.stops.entry(path.to_vec()).or_insert_with(|| ReachStop { pattern: path.to_vec(), shapes: Vec::new() });
            if !stop.shapes.contains(&written) {
                stop.shapes.push(written);
            }
            return;
        }
        let Some(target) = resolve_local_reference(node, self.document) else { return };
        if std::ptr::eq(target, node) || self.on_stack.iter().any(|entered| std::ptr::eq(*entered, target)) {
            return;
        }
        self.on_stack.push(target);
        self.visit_node(target, path);
        self.on_stack.pop();
    }

    fn visit_map_value(&mut self, owner: &'s Value, path: &[PatternSegment]) {
        if let Some(value_schema) = owner.get("additionalProperties").filter(|value| value.is_object()) {
            self.visit_node(value_schema, &with(path, PatternSegment::MapValues));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn records_each_slot_at_its_pattern_through_local_references_and_unions() {
        let schema = json!({
            "type": "object",
            "properties": {
                "one": { "$ref": "#/$defs/Slot" },
                "call": { "x-telo-ref": { "kind": "A.Call", "inputs": "/args" } },
                "many": { "type": "array", "items": { "x-telo-ref": "A.Many" } },
                "byKey": { "additionalProperties": { "x-telo-ref": { "kind": ["A.Map"] } } },
                "either": { "anyOf": [{ "type": "object", "properties": { "inner": { "x-telo-ref": "A.Inner" } } }, { "type": "string" }] },
                "scoped": { "x-telo-scope": "/x", "properties": { "hidden": { "x-telo-ref": "A.Hidden" } } },
                "shape": { "$ref": "telo://Self/Shape" }
            },
            "$defs": { "Slot": { "x-telo-ref": "A.One" } }
        });
        let reach = reach_of_schema(&schema);
        let found: Vec<(Vec<PatternSegment>, Vec<Vec<String>>, bool)> =
            reach.paths.iter().map(|path| (path.pattern.clone(), path.refs.clone(), path.single_valued())).collect();
        let inputs: Vec<Option<&str>> = reach.paths.iter().map(|path| path.inputs.as_deref()).collect();
        assert_eq!(inputs, [None, Some("/args"), None, None, None]);
        let key = |k: &str| PatternSegment::Key(k.to_string());
        assert_eq!(
            found,
            [
                (vec![key("one")], vec![vec!["A.One".to_string()]], true),
                (vec![key("call")], vec![vec!["A.Call".to_string()]], true),
                (vec![key("many"), PatternSegment::Items], vec![vec!["A.Many".to_string()]], false),
                (vec![key("byKey"), PatternSegment::MapValues], vec![vec!["A.Map".to_string()]], false),
                (vec![key("either"), key("inner")], vec![vec!["A.Inner".to_string()]], true),
            ]
        );
        assert_eq!(reach.stops, [ReachStop { pattern: vec![key("shape")], shapes: vec!["telo://Self/Shape".to_string()] }]);
    }
}
