//! The declared-slot view of a kind's reach: every reference pattern its schema declares with
//! every slot any branch holds there, and the scope slots placed off a top-level property.
//! Mirrors `../../nodejs/src/declared-reach.ts`, each entry at a pattern read as the kinds its
//! slot declares — the one part of a reference entry the reach here records. The reaches a chain of
//! named shapes leads to are expanded on the heap, their patterns sharing one table.

use std::collections::HashSet;
use std::rc::Rc;

use indexmap::IndexMap;
use serde_json::Value;
use telorun_sdk_core::manifest_path::append_concrete_key;

use crate::reference_reach::{
    expansions_at, holds_items, pattern_text, reach_of_schema, Expansion, PatternSegment, ReachIdentity,
    SchemaFromResolver, SchemaReach, ShapeResolver,
};
use crate::schema_reference::{PathId, SharedPaths};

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
    let mut patterns: SharedPaths<PatternSegment> = SharedPaths::default();
    let mut references: IndexMap<PathId, DeclaredReference> = IndexMap::new();
    let mut stops: Vec<DeclaredStop> = Vec::new();
    let mut expanding: HashSet<ReachIdentity> = HashSet::new();
    let mut pending = vec![Task::Reach { reach: reach_of_schema(schema), base: PathId::ROOT, anchored: false }];
    while let Some(task) = pending.pop() {
        match task {
            Task::Reach { reach, base, anchored } => {
                expanding.insert(reach.identity());
                pending.push(Task::Leave(reach.identity()));
                let at = patterns.graft(base, &reach.patterns);
                for path in reach.paths.iter().filter(|path| !path.refs.is_empty()) {
                    let pattern = at[path.pattern.index()];
                    let declared = references.entry(pattern).or_insert_with(|| {
                        let field_keys = patterns.segments(pattern);
                        DeclaredReference {
                            path: pattern_text(&field_keys),
                            is_array: holds_items(&field_keys),
                            field_keys,
                            kinds: Vec::new(),
                            entries: Vec::new(),
                        }
                    });
                    for entry in &path.refs {
                        declared.entries.push(entry.kinds.clone());
                        for kind in &entry.kinds {
                            if !declared.kinds.contains(kind) {
                                declared.kinds.push(kind.clone());
                            }
                        }
                    }
                }
                let count = reach.stops.len();
                let within = Rc::new(Within { reach, at, anchored });
                pending.extend((0..count).rev().map(|index| Task::Stop { within: within.clone(), index }));
            }
            Task::Stop { within, index } => {
                let stop = &within.reach.stops[index];
                let base = within.at[stop.pattern.index()];
                if !stop.scopes.is_empty() || !stop.schema_from.is_empty() {
                    stops.push(DeclaredStop {
                        path: pattern_text(&patterns.segments(base)),
                        scopes: stop.scopes.clone(),
                        schema_from: stop.schema_from.clone(),
                        via_anchor: within.anchored,
                    });
                }
                let expansions = expansions_at(stop, &within.reach, schema_from, shapes);
                pending.extend(expansions.into_iter().rev().map(|expansion| Task::Expand { expansion, base, anchored: within.anchored }));
            }
            Task::Expand { expansion, base, anchored } => {
                if !expanding.contains(&expansion.identity()) {
                    pending.push(Task::Reach { reach: expansion.reach(), base, anchored: anchored || expansion.anchor });
                }
            }
            Task::Leave(reach) => {
                expanding.remove(&reach);
            }
        }
    }
    DeclaredReach { references: references.into_values().collect(), stops }
}

/// A reach being expanded: where each of its patterns stands beneath the resource root, and whether
/// a schema-from anchor led to it.
struct Within<'a> {
    reach: SchemaReach<'a>,
    at: Vec<PathId>,
    anchored: bool,
}

/// What is left of the expansion, the next last.
enum Task<'a> {
    Reach { reach: SchemaReach<'a>, base: PathId, anchored: bool },
    Stop { within: Rc<Within<'a>>, index: usize },
    Expand { expansion: Expansion<'a>, base: PathId, anchored: bool },
    /// The expansion of a reach is over.
    Leave(ReachIdentity),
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
    let recurses_to_root = reach.paths.iter().any(|at| at.recurse.contains(&PathId::ROOT));
    let mut legal: HashSet<*const Value> = HashSet::new();
    let mut out: Vec<MisplacedScope> = Vec::new();
    let mut reported: HashSet<String> = HashSet::new();
    let mut report = |out: &mut Vec<MisplacedScope>, location: &str, reason: String| {
        if reported.insert(location.to_string()) {
            out.push(MisplacedScope { location: location.to_string(), reason });
        }
    };
    for scope in &reach.scope_nodes {
        let path = reach.patterns.segments(scope.path);
        let text = pattern_text(&path);
        let reason = if path.is_empty() {
            Some("it is the resource root itself".to_string())
        } else if path.contains(&PatternSegment::MapValues) {
            Some(format!("it applies to the values of an open-keyed map ('{text}')"))
        } else if holds_items(&path) {
            Some(format!("it applies to the items of an array ('{text}')"))
        } else if path.len() > 1 {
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
                        scan(child, &append_concrete_key(at, key), legal, out, report);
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

    #[test]
    fn a_pattern_and_a_place_in_the_schema_quote_a_key_a_path_would_read_otherwise() {
        let slot = json!({ "x-telo-ref": { "kind": "Acme.Store" } });
        let schema = json!({ "properties": {
            "a": { "properties": { "x.y": slot, "[z": { "type": "array", "items": slot }, "": { "additionalProperties": slot } } },
            "": slot
        } });
        let reach = declared_reach(&schema, None, None);
        let paths: Vec<&str> = reach.references.iter().map(|reference| reference.path.as_str()).collect();
        assert_eq!(paths, [r#"a["x.y"]"#, r#"a["[z"][]"#, r#"a[""].{}"#, r#"[""]"#]);
        let unreached = json!({ "$defs": { "x.y": { "": { "x-telo-scope": "/a" }, "[z": { "x-telo-scope": "/a" } } } });
        let locations: Vec<String> = misplaced_scope_slots(&unreached).into_iter().map(|scope| scope.location).collect();
        assert_eq!(locations, [r#"$defs["x.y"][""]"#, r#"$defs["x.y"]["[z"]"#]);
    }
}
