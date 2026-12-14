//! The declared-slot view of a kind's reach: every reference pattern its schema declares with
//! every slot any branch holds there, and the scope slots placed off a top-level property.
//! Mirrors `../../nodejs/src/declared-reach.ts`, each entry at a pattern read as the kinds its
//! slot declares — the one part of a reference entry the reach here records.

use std::collections::HashSet;

use indexmap::IndexMap;
use serde_json::Value;

use crate::reference_reach::{
    expansions_at, holds_items, join_key, pattern_text, reach_of_schema, PatternSegment, SchemaFromResolver, SchemaReach,
    ShapeResolver,
};

/// A reference pattern a kind's schema declares, with every slot any branch declares there.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeclaredReference {
    /// The pattern, relative to the resource root, in its dotted spelling.
    pub path: String,
    /// The same pattern as segments — exact for a key holding a dot.
    pub field_keys: Vec<PatternSegment>,
    pub is_array: bool,
    /// Every accepted kind, unioned across the entries in declaration order.
    pub kinds: Vec<String>,
    /// Every entry declared at the pattern, each its declared kinds.
    pub entries: Vec<Vec<String>>,
}

/// A stop a kind's schema declares at a pattern.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeclaredStop {
    pub path: String,
    pub scopes: Vec<Value>,
    pub schema_from: Vec<Value>,
    /// True when a schema-from anchor's schema declares it, not the kind's own or a named shape
    /// the kind's own reaches.
    pub via_anchor: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeclaredReach {
    pub references: Vec<DeclaredReference>,
    pub stops: Vec<DeclaredStop>,
}

/// The patterns a kind's schema declares. A recursive slot's pattern is its outermost
/// occurrence. With `schema_from`, a static schema-from stop also contributes the patterns of its
/// anchor, rooted at the stop's pattern, and with `shapes` a named shape contributes its own the
/// same way; a chain leading back to a reach already being expanded stops there.
pub fn declared_reach<'a>(
    schema: &'a Value,
    schema_from: Option<&SchemaFromResolver<'a>>,
    shapes: Option<&ShapeResolver<'a>>,
) -> DeclaredReach {
    struct Collect<'c, 'a> {
        references: IndexMap<Vec<PatternSegment>, DeclaredReference>,
        stops: Vec<DeclaredStop>,
        /// The reaches being expanded, by (document, node).
        expanding: HashSet<(*const Value, *const Value)>,
        schema_from: Option<&'c SchemaFromResolver<'a>>,
        shapes: Option<&'c ShapeResolver<'a>>,
    }
    impl<'a> Collect<'_, 'a> {
        fn collect(&mut self, reach: &SchemaReach<'a>, base: &[PatternSegment], anchored: bool) {
            let identity = (reach.document as *const Value, reach.node as *const Value);
            self.expanding.insert(identity);
            for at in &reach.paths {
                if at.refs.is_empty() {
                    continue;
                }
                let field_keys: Vec<PatternSegment> = base.iter().chain(&at.pattern).cloned().collect();
                let declared = self.references.entry(field_keys.clone()).or_insert_with(|| DeclaredReference {
                    path: pattern_text(&field_keys),
                    is_array: holds_items(&field_keys),
                    field_keys: field_keys.clone(),
                    kinds: Vec::new(),
                    entries: Vec::new(),
                });
                for entry in &at.refs {
                    declared.entries.push(entry.kinds.clone());
                    for kind in &entry.kinds {
                        if !declared.kinds.contains(kind) {
                            declared.kinds.push(kind.clone());
                        }
                    }
                }
            }
            for stop in &reach.stops {
                let path: Vec<PatternSegment> = base.iter().chain(&stop.pattern).cloned().collect();
                if !stop.scopes.is_empty() || !stop.schema_from.is_empty() {
                    self.stops.push(DeclaredStop {
                        path: pattern_text(&path),
                        scopes: stop.scopes.clone(),
                        schema_from: stop.schema_from.clone(),
                        via_anchor: anchored,
                    });
                }
                for next in expansions_at(stop, reach, self.schema_from, self.shapes) {
                    let key = (next.reach.document as *const Value, next.reach.node as *const Value);
                    if !self.expanding.contains(&key) {
                        self.collect(&next.reach, &path, anchored || next.anchor);
                    }
                }
            }
            self.expanding.remove(&identity);
        }
    }
    let mut collect = Collect { references: IndexMap::new(), stops: Vec::new(), expanding: HashSet::new(), schema_from, shapes };
    collect.collect(&reach_of_schema(schema), &[], false);
    DeclaredReach { references: collect.references.into_values().collect(), stops: collect.stops }
}

/// An `x-telo-scope` annotation a kind's schema writes where no scope can be stood up: anywhere
/// but a named top-level property of the resource.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MisplacedScope {
    /// Where the annotation is written in the schema (`properties.a.properties.with`).
    pub location: String,
    /// Why the position is not a named top-level property.
    pub reason: String,
}

/// Every `x-telo-scope` annotation `schema` writes outside a named top-level property — one in the
/// root's `properties` or a root variant's `properties`, written directly or through a local
/// `$ref`. A nested object, an array item, a map value, a recursive shape, the root itself, or a
/// node the root's reach never gets to has no one concrete site to stand a scope up from.
pub fn misplaced_scope_slots(schema: &Value) -> Vec<MisplacedScope> {
    let reach = reach_of_schema(schema);
    let recurses_to_root = reach.paths.iter().any(|at| at.recurse.iter().any(Vec::is_empty));
    let mut legal: HashSet<*const Value> = HashSet::new();
    let mut out: Vec<MisplacedScope> = Vec::new();
    let mut reported: HashSet<String> = HashSet::new();
    let mut report = |out: &mut Vec<MisplacedScope>, location: &str, reason: String| {
        if reported.insert(location.to_string()) {
            out.push(MisplacedScope { location: location.to_string(), reason });
        }
    };
    for scope in &reach.scope_nodes {
        let text = pattern_text(&scope.path);
        let reason = if scope.path.is_empty() {
            Some("it is the resource root itself".to_string())
        } else if scope.path.contains(&PatternSegment::MapValues) {
            Some(format!("it applies to the values of an open-keyed map ('{text}')"))
        } else if holds_items(&scope.path) {
            Some(format!("it applies to the items of an array ('{text}')"))
        } else if scope.path.len() > 1 {
            Some(format!("it is nested under an object ('{text}')"))
        } else if recurses_to_root {
            Some("the schema refers back to its own root, so it recurs below the top level".to_string())
        } else {
            None
        };
        match reason {
            None => {
                legal.insert(scope.node as *const Value);
            }
            Some(reason) => report(&mut out, &scope.location, reason),
        }
    }
    fn scan(
        value: &Value,
        at: &str,
        legal: &HashSet<*const Value>,
        out: &mut Vec<MisplacedScope>,
        report: &mut dyn FnMut(&mut Vec<MisplacedScope>, &str, String),
    ) {
        match value {
            Value::Array(items) => {
                for (i, item) in items.iter().enumerate() {
                    scan(item, &format!("{at}[{i}]"), legal, out, report);
                }
            }
            Value::Object(node) => {
                if node.contains_key("x-telo-scope") && !legal.contains(&(value as *const Value)) {
                    report(out, at, "no top-level property of the resource reaches it".to_string());
                }
                for (key, child) in node {
                    if key != "x-telo-scope" {
                        scan(child, &join_key(at, key), legal, out, report);
                    }
                }
            }
            _ => {}
        }
    }
    scan(schema, "", &legal, &mut out, &mut report);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn unions_the_kinds_every_slot_at_a_pattern_declares() {
        let schema = json!({
            "type": "object",
            "properties": {
                "target": { "anyOf": [{ "x-telo-ref": "A.One" }, { "$ref": "#/$defs/Two" }] },
                "list": { "type": "array", "items": { "x-telo-ref": { "kind": ["A.One", "A.Three"] } } },
                "with": { "x-telo-scope": "/steps" }
            },
            "$defs": { "Two": { "x-telo-ref": "A.Two" } }
        });
        let reach = declared_reach(&schema, None, None);
        let found: Vec<(&str, bool, &[String])> =
            reach.references.iter().map(|reference| (reference.path.as_str(), reference.is_array, reference.kinds.as_slice())).collect();
        assert_eq!(
            found,
            [("target", false, &["A.One".to_string(), "A.Two".to_string()][..]), ("list[]", true, &["A.One".to_string(), "A.Three".to_string()][..])]
        );
        assert_eq!(reach.stops, [DeclaredStop { path: "with".to_string(), scopes: vec![json!("/steps")], schema_from: Vec::new(), via_anchor: false }]);
    }
}
