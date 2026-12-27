//! The one reader of the in-place cycle rule: a schema whose references come back to the node
//! they left at the same data position recurses without bound under any validator, so it is
//! refused where it is declared (`SCHEMA_IN_PLACE_CYCLE`) and nothing is validated against it.
//! Mirrors `../../nodejs/src/schema-in-place-cycle.ts`.
//!
//! A keyword is IN PLACE when it applies its subschema to the value its own node applies to:
//! `$ref`, `allOf`, `anyOf`, `oneOf`, `not`, `if` / `then` / `else`, `dependencies` /
//! `dependentSchemas`. Every other keyword holding a subschema descends into a part of the
//! value, and recursion through one is how a tree is written.
//!
//! The graph is over REFERENCE NODES — the schema nodes holding a `$ref` — since every cycle
//! crosses a reference. A node's successors are the reference nodes met from the node its
//! reference names through in-place keywords alone.

use std::collections::hash_map::Entry;
use std::collections::{HashMap, HashSet, VecDeque};
use std::rc::Rc;

use serde_json::Value;

use crate::manifest_schemas::MANIFEST_SCHEMA_URI;
use crate::schema_reference::{count_walk_steps, LeadsBack};

pub const SCHEMA_IN_PLACE_CYCLE: &str = "SCHEMA_IN_PLACE_CYCLE";

/// The keywords a reference may recurse through, each descending into a part of the value.
pub const DESCENDING_KEYWORDS: [&str; 7] =
    ["properties", "patternProperties", "additionalProperties", "items", "additionalItems", "prefixItems", "contains"];

/// Keywords whose value is data, never a subschema.
const DATA_KEYWORDS: [&str; 4] = ["const", "enum", "default", "examples"];

fn escape_segment(segment: &str) -> String {
    segment.replace('~', "~0").replace('/', "~1")
}

/// Percent-decoding as `decodeURIComponent` reads it, or `None` where it refuses.
fn decode_uri_component(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = text.get(i + 1..i + 3)?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// The segments of a JSON Pointer fragment, URI- and tilde-decoded.
pub fn pointer_segments(pointer: &str) -> Vec<String> {
    let pointer = pointer.strip_prefix('#').unwrap_or(pointer);
    pointer
        .split('/')
        .skip(1)
        .map(|segment| {
            // A segment that is not URI-encoded is read as written.
            let decoded = decode_uri_component(segment).unwrap_or_else(|| segment.to_string());
            decoded.replace("~1", "/").replace("~0", "~")
        })
        .collect()
}

/// A pointer in the one spelling every node of the graph is keyed by.
pub fn canonical_pointer(pointer: &str) -> String {
    let segments = pointer_segments(pointer);
    if segments.is_empty() {
        return "#".to_string();
    }
    format!("#/{}", segments.iter().map(|s| escape_segment(s)).collect::<Vec<_>>().join("/"))
}

/// The node `pointer` names in `document`.
pub fn node_at<'d>(document: &'d Value, pointer: &str) -> Option<&'d Value> {
    let mut node = document;
    for segment in pointer_segments(pointer) {
        node = match node {
            Value::Object(map) => map.get(&segment)?,
            Value::Array(items) => items.get(segment.parse::<usize>().ok()?)?,
            _ => return None,
        };
    }
    Some(node)
}

/// A `$ref` a document writes: the pointer of the node holding it, and the reference as written.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WrittenReference {
    pub at: String,
    pub reference: String,
}

/// Every reference `document` writes, at any keyword, in written order.
pub fn written_references(document: &Value) -> Vec<WrittenReference> {
    let mut out = Vec::new();
    let mut work: Vec<(&Value, String)> = vec![(document, "#".to_string())];
    while let Some((node, at)) = work.pop() {
        match node {
            Value::Array(items) => {
                for (i, item) in items.iter().enumerate().rev() {
                    work.push((item, format!("{at}/{i}")));
                }
            }
            Value::Object(map) => {
                if let Some(Value::String(reference)) = map.get("$ref") {
                    out.push(WrittenReference { at: at.clone(), reference: reference.clone() });
                }
                let children: Vec<_> = map
                    .iter()
                    .filter(|(key, _)| key.as_str() != "$ref" && !DATA_KEYWORDS.contains(&key.as_str()))
                    .collect();
                for (key, child) in children.into_iter().rev() {
                    work.push((child, format!("{at}/{}", escape_segment(key))));
                }
            }
            _ => {}
        }
    }
    out
}

/// The references met from the node at `pointer` of `document` through in-place keywords
/// alone, the node's own included.
pub fn in_place_references(document: &Value, pointer: &str) -> Vec<WrittenReference> {
    let mut out = Vec::new();
    let start = canonical_pointer(pointer);
    let Some(node) = node_at(document, &start) else { return out };
    let mut work: Vec<(&Value, String)> = vec![(node, start)];
    while let Some((node, at)) = work.pop() {
        let Value::Object(map) = node else { continue };
        if let Some(Value::String(reference)) = map.get("$ref") {
            out.push(WrittenReference { at: at.clone(), reference: reference.clone() });
        }
        let mut children: Vec<(&Value, String)> = Vec::new();
        for key in ["allOf", "anyOf", "oneOf"] {
            if let Some(Value::Array(list)) = map.get(key) {
                for (i, child) in list.iter().enumerate() {
                    children.push((child, format!("{at}/{key}/{i}")));
                }
            }
        }
        for key in ["not", "if", "then", "else"] {
            if let Some(child) = map.get(key) {
                children.push((child, format!("{at}/{key}")));
            }
        }
        // `dependencies` holds a property list or a schema per key; only a schema applies.
        for key in ["dependentSchemas", "dependencies"] {
            if let Some(Value::Object(entries)) = map.get(key) {
                for (name, child) in entries {
                    children.push((child, format!("{at}/{key}/{}", escape_segment(name))));
                }
            }
        }
        for child in children.into_iter().rev() {
            work.push(child);
        }
    }
    out
}

/// Where a reference lands: a document and the pointer into it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InPlaceTarget {
    pub document: String,
    pub pointer: String,
}

/// A reference as the graph reads it: `reference` at `at` of `document` names `target`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InPlaceHop {
    pub document: String,
    pub at: String,
    pub reference: String,
    pub target: InPlaceTarget,
}

/// The documents a search reads.
pub trait InPlaceGraph {
    /// The schema a document holds, or `None` when nothing answers it.
    fn document_of(&self, document: &str) -> Option<Value>;
    /// Where a reference written in `document` lands, or `None` when the search does not
    /// follow it.
    fn target_of(&self, reference: &str, document: &str) -> Option<InPlaceTarget>;
}

/// The target of `reference` written in `document` for a search answering named documents
/// through `has`: a local pointer stays in `document`, any other reference names the document
/// before its `#` — but the built-in manifest fragments, which hold no author schema.
pub fn lookup_target(reference: &str, document: &str, has: impl Fn(&str) -> bool) -> Option<InPlaceTarget> {
    let (shape, pointer) = match reference.find('#') {
        Some(at) => (&reference[..at], &reference[at..]),
        None => (reference, "#"),
    };
    if shape.is_empty() {
        return Some(InPlaceTarget { document: document.to_string(), pointer: canonical_pointer(pointer) });
    }
    if shape == MANIFEST_SCHEMA_URI || !has(shape) {
        return None;
    }
    Some(InPlaceTarget { document: shape.to_string(), pointer: canonical_pointer(pointer) })
}

struct Node {
    document: String,
    at: String,
    reference: String,
}

/// The reference graph of a search, each document read once and each node's successors found once.
struct PlainGraph<'g> {
    graph: &'g dyn InPlaceGraph,
    documents: HashMap<String, Option<Rc<Value>>>,
    nodes: Vec<Rc<Node>>,
    /// Each node by its document and where it is written there.
    known: HashMap<String, usize>,
    successors: HashMap<usize, Rc<Vec<(usize, InPlaceHop)>>>,
}

impl<'g> PlainGraph<'g> {
    fn new(graph: &'g dyn InPlaceGraph) -> Self {
        Self { graph, documents: HashMap::new(), nodes: Vec::new(), known: HashMap::new(), successors: HashMap::new() }
    }

    fn document(&mut self, document: &str) -> Option<Rc<Value>> {
        if !self.documents.contains_key(document) {
            self.documents.insert(document.to_string(), self.graph.document_of(document).map(Rc::new));
        }
        self.documents[document].clone()
    }

    fn node(&mut self, document: &str, written: WrittenReference) -> usize {
        let WrittenReference { at, reference } = written;
        *self.known.entry(format!("{document}\u{0}{at}")).or_insert_with(|| {
            self.nodes.push(Rc::new(Node { document: document.to_string(), at, reference }));
            self.nodes.len() - 1
        })
    }

    fn nodes_of(&mut self, document: &str) -> Vec<usize> {
        let Some(schema) = self.document(document) else { return Vec::new() };
        written_references(&schema).into_iter().map(|written| self.node(document, written)).collect()
    }

    fn successors(&mut self, node: usize) -> Rc<Vec<(usize, InPlaceHop)>> {
        if let Some(known) = self.successors.get(&node) {
            return known.clone();
        }
        count_walk_steps(1);
        let from = self.nodes[node].clone();
        let mut out = Vec::new();
        if let Some(target) = self.graph.target_of(&from.reference, &from.document) {
            if let Some(schema) = self.document(&target.document) {
                let hop = InPlaceHop { document: from.document.clone(), at: from.at.clone(), reference: from.reference.clone(), target: target.clone() };
                for written in in_place_references(&schema, &target.pointer) {
                    out.push((self.node(&target.document, written), hop.clone()));
                }
            }
        }
        let out = Rc::new(out);
        self.successors.insert(node, out.clone());
        out
    }
}

/// The first in-place cycle through a reference `document` writes, as the hops that close
/// it in order, or `None` when there is none.
pub fn in_place_cycle_through(document: &str, graph: &dyn InPlaceGraph) -> Option<Vec<InPlaceHop>> {
    let mut plain = PlainGraph::new(graph);
    let cyclic: LeadsBack<usize> = LeadsBack::default();
    let seeds = plain.nodes_of(document);
    let seed = seeds.into_iter().find(|seed| {
        cyclic.answer(*seed, |node| node, |node, leads_to| leads_to.extend(plain.successors(node).iter().map(|(next, _)| *next)))
    })?;
    cycle_back(seed, &mut plain)
}

/// The hops of a path from `seed` back to itself, breadth first.
fn cycle_back(seed: usize, plain: &mut PlainGraph) -> Option<Vec<InPlaceHop>> {
    let mut parent: HashMap<usize, (usize, InPlaceHop)> = HashMap::new();
    let mut queue: VecDeque<usize> = VecDeque::from([seed]);
    while let Some(node) = queue.pop_front() {
        for (next, hop) in plain.successors(node).iter() {
            if *next == seed {
                let mut hops = vec![hop.clone()];
                let mut at = node;
                while at != seed {
                    let (from, step) = parent.remove(&at).expect("a node reached has a parent");
                    hops.push(step);
                    at = from;
                }
                hops.reverse();
                return Some(hops);
            }
            if let Entry::Vacant(first) = parent.entry(*next) {
                first.insert((node, hop.clone()));
                queue.push_back(*next);
            }
        }
    }
    None
}

const ROOT_DOCUMENT: &str = "\u{0}root";

/// Whether a schema reaches an in-place cycle through any keyword — the question a validator
/// asks before it validates a value against the schema. Named documents are answered by
/// `lookup`.
pub fn recurses_in_place(schema: &Value, lookup: &dyn Fn(&str) -> Option<Value>) -> bool {
    struct Guarded<'l> {
        root: &'l Value,
        lookup: &'l dyn Fn(&str) -> Option<Value>,
    }
    impl InPlaceGraph for Guarded<'_> {
        fn document_of(&self, document: &str) -> Option<Value> {
            if document == ROOT_DOCUMENT {
                Some(self.root.clone())
            } else {
                (self.lookup)(document)
            }
        }
        fn target_of(&self, reference: &str, document: &str) -> Option<InPlaceTarget> {
            // A document nothing answers holds no reference to follow.
            lookup_target(reference, document, |_| true)
        }
    }
    let graph = Guarded { root: schema, lookup };
    let mut plain = PlainGraph::new(&graph);
    // Every document reached through any reference, each read whole.
    let mut nodes: Vec<usize> = Vec::new();
    let mut pending = vec![ROOT_DOCUMENT.to_string()];
    let mut read: HashSet<String> = pending.iter().cloned().collect();
    while let Some(document) = pending.pop() {
        for node in plain.nodes_of(&document) {
            if let Some(target) = graph.target_of(&plain.nodes[node].reference, &document) {
                if read.insert(target.document.clone()) {
                    pending.push(target.document);
                }
            }
            nodes.push(node);
        }
    }
    holds_cycle(&nodes, &mut plain)
}

/// Whether the reference graph over `nodes` holds a cycle: a depth-first walk meeting a node
/// still on its path.
fn holds_cycle(nodes: &[usize], plain: &mut PlainGraph) -> bool {
    // Whether a node met is still on the path.
    let mut open: HashMap<usize, bool> = HashMap::new();
    for start in nodes {
        if open.contains_key(start) {
            continue;
        }
        open.insert(*start, true);
        let mut stack = vec![(*start, plain.successors(*start), 0)];
        while let Some((node, successors, next)) = stack.last_mut() {
            let Some((following, _)) = successors.get(*next) else {
                open.insert(*node, false);
                stack.pop();
                continue;
            };
            *next += 1;
            match open.entry(*following) {
                Entry::Occupied(met) if *met.get() => return true,
                Entry::Occupied(_) => {}
                Entry::Vacant(first) => {
                    let following = *first.key();
                    first.insert(true);
                    let successors = plain.successors(following);
                    stack.push((following, successors, 0));
                }
            }
        }
    }
    false
}

/// A pointer as a message quotes it: its root as the document itself.
fn pointer_text(pointer: &str) -> String {
    if pointer == "#" {
        String::new()
    } else {
        pointer.strip_prefix("#/").unwrap_or(pointer).to_string()
    }
}

/// The refusal's sentence, after `owner` (`'S'`): the hops of the cycle in order, each
/// document named by `label`.
pub fn in_place_cycle_message(owner: &str, hops: &[InPlaceHop], label: &dyn Fn(&str) -> String) -> String {
    let at = |pointer: &str, document: &str| {
        if pointer == "#" {
            label(document)
        } else {
            format!("'{}' of {}", pointer_text(pointer), label(document))
        }
    };
    let target = |hop: &InPlaceHop| {
        let pointer = if hop.target.pointer == "#" { String::new() } else { format!(" at '{}'", pointer_text(&hop.target.pointer)) };
        format!("{}{pointer}", label(&hop.target.document))
    };
    let chain = hops
        .iter()
        .enumerate()
        .map(|(i, hop)| {
            let written = format!("{} refers to {}", at(&hop.at, &hop.document), target(hop));
            if i == 0 {
                written
            } else {
                format!("where {written}")
            }
        })
        .collect::<Vec<_>>()
        .join(", ");
    let (last, rest) = DESCENDING_KEYWORDS.split_last().expect("descending keywords");
    format!(
        "{owner}: its schema comes back to where it started without descending into the value — {chain} — so validating any value against it never ends. A schema may refer back to itself only beneath {} or '{last}'.",
        rest.iter().map(|keyword| format!("'{keyword}'")).collect::<Vec<_>>().join(", ")
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn local_cycle(schema: &Value) -> Option<Vec<InPlaceHop>> {
        struct Local<'s>(&'s Value);
        impl InPlaceGraph for Local<'_> {
            fn document_of(&self, document: &str) -> Option<Value> {
                (document == "schema").then(|| self.0.clone())
            }
            fn target_of(&self, reference: &str, document: &str) -> Option<InPlaceTarget> {
                lookup_target(reference, document, |_| false)
            }
        }
        in_place_cycle_through("schema", &Local(schema))
    }

    #[test]
    fn a_reference_back_to_its_own_node_is_a_cycle_one_descending_is_not() {
        assert!(local_cycle(&serde_json::json!({ "type": "object", "$ref": "#" })).is_some());
        let tree = serde_json::json!({ "type": "object", "properties": { "tree": { "$ref": "#" } } });
        assert!(local_cycle(&tree).is_none());
        assert!(!recurses_in_place(&tree, &|_| None));
        assert!(recurses_in_place(&serde_json::json!({ "anyOf": [{ "$ref": "#" }] }), &|_| None));
    }

    #[test]
    fn the_message_names_each_reference_closing_the_cycle() {
        let schema = serde_json::json!({ "$defs": { "Loop": { "type": "object", "$ref": "#/$defs/Loop" } } });
        let cycle = local_cycle(&schema).expect("a cycle");
        assert_eq!(
            in_place_cycle_message("'Router'", &cycle, &|document| document.to_string()),
            "'Router': its schema comes back to where it started without descending into the value — '$defs/Loop' of schema refers to schema at '$defs/Loop' — so validating any value against it never ends. A schema may refer back to itself only beneath 'properties', 'patternProperties', 'additionalProperties', 'items', 'additionalItems', 'prefixItems' or 'contains'."
        );
    }
}
