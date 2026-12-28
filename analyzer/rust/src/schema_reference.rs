//! What a schema `$ref` names. A PARTIAL twin of `../../nodejs/src/schema-reference.ts`: the
//! split of a reference at its fragment, a reference resolved to the node it names and the
//! document that node lives in (`resolveSchemaReference`), and a node's own references followed
//! (`followSchemaReferences`). `isPointerReference` has no reader here. [`ReachedShapes`] has no
//! twin in Node, whose lookups answer a document held by the registry.
//!
//! What every walk crossing references shares is here too, without a Node twin: a walk keeps its
//! work on the heap, so [`OpenNodes`] holds what is open on its descent and [`SharedPaths`] the
//! paths its results keep, [`ComposedSchemas`] the nodes it composes on its way. A walk skipping a
//! node it visited before asks [`ReferenceGraph`] which nodes lead to each other ([`LeadsBack`]), or
//! [`MetNodes`] whether a visit would find what an earlier one did.

use std::borrow::Cow;
use std::cell::{Cell, OnceCell, RefCell};
use std::collections::hash_map::Entry;
use std::collections::{BTreeSet, HashMap, HashSet, VecDeque};
use std::hash::Hash;

use indexmap::{IndexMap, IndexSet};
use serde_json::Value;

use crate::manifest_navigation::resolve_schema_pointer;
use crate::strongly_connected::strongly_connected;

/// Resolves a named shape's canonical id to the shape's schema, its own document.
pub type NamedShapeLookup<'l, 'a> = dyn Fn(&str) -> Option<&'a Value> + 'l;

thread_local! {
    static WALK_STEPS: Cell<u64> = const { Cell::new(0) };
}

/// `steps` more taken by a walk crossing references: nodes visited and path elements copied.
pub(crate) fn count_walk_steps(steps: usize) {
    WALK_STEPS.with(|counted| counted.set(counted.get() + steps as u64));
}

/// Every step counted on this thread so far; a gate reads the difference across the work it measures.
#[cfg(test)]
pub(crate) fn walk_steps() -> u64 {
    WALK_STEPS.with(Cell::get)
}

/// What is open on a walk's current descent, each key — a node with its value place, where one walk
/// reads several — once, beside what it was entered with. The walk leaves a key through an entry on
/// its own work stack, so neither costs more the deeper the descent.
pub(crate) struct OpenNodes<K, E = ()> {
    entered: HashMap<K, E>,
}

impl<K: Eq + Hash, E> OpenNodes<K, E> {
    pub(crate) fn new() -> Self {
        OpenNodes { entered: HashMap::new() }
    }

    /// Opens `key`, or answers what it was entered with where it is open already.
    pub(crate) fn enter(&mut self, key: K, with: E) -> Option<&E> {
        match self.entered.entry(key) {
            Entry::Occupied(open) => Some(open.into_mut()),
            Entry::Vacant(free) => {
                free.insert(with);
                None
            }
        }
    }

    pub(crate) fn leave(&mut self, key: &K) {
        self.entered.remove(key);
    }
}

/// The nodes a walk has met, each stopping the walk where it is met again until it is forgotten,
/// beside what each completed visit asked of them. A visit depends on the nodes met before it only
/// by those it asked about, so it finds what an earlier one of the same place found where each of
/// those is met now exactly if it was then: the walk skips it, whichever way it came, and the nodes
/// that visit left met are met by the time another is asked about.
pub(crate) struct MetNodes<N> {
    /// Each node met, by its index in `order`.
    met: HashMap<N, usize>,
    /// The nodes met and when, the latest last.
    order: Vec<(N, u64)>,
    /// When each node was last asked about.
    asked: HashMap<N, u64>,
    /// The nodes met that were asked about before, by index, and when they last were.
    asked_before: Vec<(usize, u64)>,
    now: u64,
    visits: Vec<OpenVisit>,
    /// What each open visit leaves met so far, the innermost's last.
    leaving: Vec<Left<N>>,
    /// What each completed one left met, in one run.
    left: Vec<Left<N>>,
    /// What the visits skipped left met, not met here yet.
    due: Vec<Left<N>>,
}

/// A node a visit left met, or all that a visit it held did: a run of [`MetNodes::left`].
#[derive(Clone, Copy)]
enum Left<N> {
    Node(N),
    Visit(usize, usize),
}

/// How much was met at one moment of a visit, for [`MetNodes::forget`].
#[derive(Clone, Copy)]
pub(crate) struct Mark {
    met: usize,
    leaving: usize,
}

struct OpenVisit {
    /// How many nodes were met when it began.
    before: usize,
    /// Where what it leaves met starts.
    leaving: usize,
    began: u64,
    earliest: u64,
    stops: BTreeSet<usize>,
}

/// What a completed visit asked of a [`MetNodes`].
pub(crate) struct Visit {
    began: u64,
    /// No node it asked about was last asked about before this, a visit it skipped included.
    earliest: u64,
    /// The nodes met before it that stopped it, by index.
    stops: Vec<usize>,
    /// The run of what it left met.
    left: (usize, usize),
}

impl<N: Copy + Eq + Hash> MetNodes<N> {
    pub(crate) fn new() -> Self {
        MetNodes { met: HashMap::new(), order: Vec::new(), asked: HashMap::new(), asked_before: Vec::new(), now: 0, visits: Vec::new(), leaving: Vec::new(), left: Vec::new(), due: Vec::new() }
    }

    fn tick(&mut self) -> u64 {
        count_walk_steps(1);
        self.now += 1;
        self.now
    }

    /// Whether `node` stops the walk.
    pub(crate) fn stops(&mut self, node: N) -> bool {
        self.settle();
        let Some(at) = self.met.get(&node).copied() else { return false };
        let now = self.tick();
        self.asked.insert(node, now);
        if let Some(visit) = self.visits.last_mut().filter(|visit| at < visit.before) {
            visit.stops.insert(at);
        }
        true
    }

    /// Meets `node`, which does not stop the walk.
    pub(crate) fn meet(&mut self, node: N) {
        self.leaving.push(Left::Node(node));
        self.hold(node);
    }

    fn hold(&mut self, node: N) {
        let now = self.tick();
        self.asked_before.extend(self.asked.insert(node, now).map(|before| (self.order.len(), before)));
        self.met.insert(node, self.order.len());
        self.order.push((node, now));
    }

    /// Meets what is due.
    fn settle(&mut self) {
        while let Some(due) = self.due.pop() {
            match due {
                Left::Node(node) => {
                    if !self.met.contains_key(&node) {
                        self.hold(node);
                    }
                }
                Left::Visit(from, to) => self.due.extend_from_slice(&self.left[from..to]),
            }
        }
    }

    pub(crate) fn mark(&mut self) -> Mark {
        self.settle();
        Mark { met: self.order.len(), leaving: self.leaving.len() }
    }

    /// Forgets every node met since `mark`, taken in the visit open now.
    pub(crate) fn forget(&mut self, mark: Mark) {
        self.due.clear();
        self.leaving.truncate(mark.leaving);
        for (node, _) in self.order.drain(mark.met..) {
            self.met.remove(&node);
        }
        while self.asked_before.pop_if(|(at, _)| *at >= mark.met).is_some() {}
    }

    /// Begins a visit, ended with [`end`](Self::end) once whatever it leads to is read.
    pub(crate) fn begin(&mut self) {
        let now = self.tick();
        self.visits.push(OpenVisit { before: self.order.len(), leaving: self.leaving.len(), began: now, earliest: now, stops: BTreeSet::new() });
    }

    pub(crate) fn end(&mut self) -> Visit {
        let OpenVisit { began, leaving, earliest, stops, .. } = self.visits.pop().expect("a visit begun");
        let from = self.left.len();
        self.left.extend(self.leaving.drain(leaving..));
        let visit = Visit { began, earliest, stops: stops.into_iter().collect(), left: (from, self.left.len()) };
        self.include(&visit);
        visit
    }

    /// What `visit` asked and left met, asked and left met by the visit it is part of as well.
    fn include(&mut self, visit: &Visit) {
        let (from, to) = visit.left;
        if from < to {
            self.leaving.push(Left::Visit(from, to));
        }
        let Some(open) = self.visits.last_mut() else { return };
        count_walk_steps(visit.stops.len());
        open.earliest = open.earliest.min(visit.earliest);
        open.stops.extend(visit.stops.iter().copied().take_while(|at| *at < open.before));
    }

    /// Whether visiting the place of `visit` now would find what that visit found, which is then
    /// part of the visit open.
    pub(crate) fn repeats(&mut self, visit: &Visit) -> bool {
        self.settle();
        // The nodes met then and since, the first `kept` in the order.
        let kept = self.order.partition_point(|(_, when)| *when < visit.began);
        let repeats = visit.stops.last().is_none_or(|at| *at < kept)
            && self.asked_before.iter().rev().take_while(|(at, _)| *at >= kept).all(|(_, before)| *before < visit.earliest);
        if repeats {
            self.include(visit);
            self.due.push(Left::Visit(visit.left.0, visit.left.1));
        }
        repeats
    }
}

/// The schema nodes a walk composes on its way, each kept as long as the walk goes, so that what it
/// borrows of one is held like a node of the document.
pub(crate) struct ComposedSchemas<'a> {
    last: Cell<&'a ComposedSchema>,
}

#[derive(Default)]
pub(crate) struct ComposedSchema {
    schema: Value,
    next: OnceCell<Box<ComposedSchema>>,
}

impl<'a> ComposedSchemas<'a> {
    pub(crate) fn from(first: &'a ComposedSchema) -> Self {
        ComposedSchemas { last: Cell::new(first) }
    }

    /// `schema`, held where it was composed.
    pub(crate) fn hold(&self, schema: Cow<'a, Value>) -> &'a Value {
        match schema {
            Cow::Borrowed(node) => node,
            Cow::Owned(schema) => {
                let held = self.last.get().next.get_or_init(|| Box::new(ComposedSchema { schema, next: OnceCell::new() }));
                self.last.set(held);
                &held.schema
            }
        }
    }
}

impl Drop for ComposedSchema {
    fn drop(&mut self) {
        // One after the other, whatever their number.
        let mut next = self.next.take();
        while let Some(mut composed) = next {
            next = composed.next.take();
        }
    }
}

/// One path of a [`SharedPaths`]; two of one table are the same path exactly when equal. Its order
/// is the order the paths were first met in.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct PathId(usize);

impl PathId {
    /// The empty path.
    pub const ROOT: PathId = PathId(0);

    pub fn is_root(self) -> bool {
        self == Self::ROOT
    }

    /// How many paths of its table were met before it.
    pub(crate) fn index(self) -> usize {
        self.0
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct PathLink<T> {
    parent: PathId,
    segment: T,
    depth: usize,
}

/// The paths a walk's results keep, each a link to the path it extends: a path costs its last
/// segment, is compared by its id and is written out only where it is shown. The links stand in one
/// list, so nothing recurses along a path, its release included.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SharedPaths<T: Eq + Hash> {
    /// The path of id `n + 1` at `n`.
    links: Vec<PathLink<T>>,
    children: HashMap<(PathId, T), PathId>,
}

impl<T: Eq + Hash> Default for SharedPaths<T> {
    fn default() -> Self {
        SharedPaths { links: Vec::new(), children: HashMap::new() }
    }
}

impl<T: Clone + Eq + Hash> SharedPaths<T> {
    /// `path` one segment further.
    pub fn extend(&mut self, path: PathId, segment: T) -> PathId {
        count_walk_steps(1);
        let next = PathId(self.links.len() + 1);
        match self.children.entry((path, segment)) {
            Entry::Occupied(known) => *known.get(),
            Entry::Vacant(free) => {
                let segment = free.key().1.clone();
                let depth = if path.is_root() { 1 } else { self.links[path.0 - 1].depth + 1 };
                self.links.push(PathLink { parent: path, segment, depth });
                *free.insert(next)
            }
        }
    }

    /// The path `path` extends and its last segment; none for the empty path.
    pub fn last(&self, path: PathId) -> Option<(PathId, &T)> {
        let link = &self.links[path.0.checked_sub(1)?];
        Some((link.parent, &link.segment))
    }

    pub fn depth(&self, path: PathId) -> usize {
        path.0.checked_sub(1).map_or(0, |link| self.links[link].depth)
    }

    /// Every path of `other`, by its id there, beneath `path` of this table.
    pub(crate) fn graft(&mut self, path: PathId, other: &SharedPaths<T>) -> Vec<PathId> {
        let mut grafted = Vec::with_capacity(other.links.len() + 1);
        grafted.push(path);
        for link in &other.links {
            // A path stands after the one it extends.
            grafted.push(self.extend(grafted[link.parent.0], link.segment.clone()));
        }
        grafted
    }

    /// The paths one segment beneath each, by its id, in the order first met.
    pub(crate) fn beneath(&self) -> Vec<Vec<PathId>> {
        let mut beneath = vec![Vec::new(); self.links.len() + 1];
        for (at, link) in self.links.iter().enumerate() {
            beneath[link.parent.0].push(PathId(at + 1));
        }
        count_walk_steps(beneath.len());
        beneath
    }

    /// `path`'s segments, written out.
    pub fn segments(&self, path: PathId) -> Vec<T> {
        let steps = self.below(path, PathId::ROOT).unwrap_or_default();
        steps.into_iter().map(|(_, segment)| segment.clone()).collect()
    }

    /// Each segment `path` has beneath `ancestor` with the path ending at it, or `None` when
    /// `path` does not extend `ancestor`; `ancestor` itself has none.
    pub fn below(&self, path: PathId, ancestor: PathId) -> Option<Vec<(PathId, &T)>> {
        let beneath = self.depth(path).checked_sub(self.depth(ancestor))?;
        let mut steps = Vec::with_capacity(beneath);
        let mut at = path;
        for _ in 0..beneath {
            let (parent, segment) = self.last(at)?;
            steps.push((at, segment));
            at = parent;
        }
        count_walk_steps(steps.len());
        steps.reverse();
        (at == ancestor).then_some(steps)
    }
}

/// The nodes a walk's start leads to, each with those it leads to itself.
pub(crate) struct ReferenceGraph<K = *const Value> {
    nodes: IndexSet<K>,
    leads_to: Vec<Vec<usize>>,
}

impl<K: Copy + Eq + Hash> ReferenceGraph<K> {
    /// `next` adds what a node leads to, `node_of` telling one node from another.
    pub(crate) fn reached<N: Copy>(start: N, node_of: impl Fn(N) -> K, mut next: impl FnMut(N, &mut Vec<N>)) -> Self {
        let mut graph = ReferenceGraph { nodes: IndexSet::from([node_of(start)]), leads_to: Vec::new() };
        // Read in the order met, so each node's own list stands at its index.
        let mut met = VecDeque::from([start]);
        let mut found = Vec::new();
        while let Some(at) = met.pop_front() {
            count_walk_steps(1);
            next(at, &mut found);
            let mut leads_to = Vec::with_capacity(found.len());
            for node in found.drain(..) {
                let (index, first) = graph.nodes.insert_full(node_of(node));
                if first {
                    met.push_back(node);
                }
                leads_to.push(index);
            }
            graph.leads_to.push(leads_to);
        }
        graph
    }

    /// Each node with its group's number: two nodes are of one group exactly when each leads to the
    /// other.
    pub(crate) fn groups(&self) -> impl Iterator<Item = (K, usize)> + '_ {
        self.nodes.iter().copied().zip(strongly_connected(&self.leads_to))
    }
}

/// Whether a schema node leads back to itself, answered once per node however many of the nodes
/// leading to it are asked about. One that does not is met open by no walk, so what a visit of it
/// says is the same whichever way it is reached.
pub(crate) struct LeadsBack<K = *const Value> {
    answers: RefCell<HashMap<K, bool>>,
}

impl<K> Default for LeadsBack<K> {
    fn default() -> Self {
        LeadsBack { answers: RefCell::new(HashMap::new()) }
    }
}

impl<K: Copy + Eq + Hash> LeadsBack<K> {
    pub(crate) fn answer<N: Copy>(&self, start: N, node_of: impl Fn(N) -> K + Copy, mut next: impl FnMut(N, &mut Vec<N>)) -> bool {
        let mut answers = self.answers.borrow_mut();
        if let Some(known) = answers.get(&node_of(start)) {
            return *known;
        }
        // A node answered already leads to none that is not.
        let graph = ReferenceGraph::reached(start, node_of, |at, leads_to| {
            next(at, leads_to);
            leads_to.retain(|node| !answers.contains_key(&node_of(*node)));
        });
        let group_of = strongly_connected(&graph.leads_to);
        let mut members = vec![0; group_of.len()];
        group_of.iter().for_each(|group| members[*group] += 1);
        answers.extend(graph.nodes.iter().enumerate().map(|(at, node)| (*node, members[group_of[at]] > 1 || graph.leads_to[at].contains(&at))));
        answers[&node_of(start)]
    }
}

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
    let mut seen: HashSet<*const Value> = HashSet::new();
    let mut at = (node, document);
    while let Some(reference) = at.0.get("$ref").and_then(Value::as_str) {
        if !seen.insert(at.0) {
            break;
        }
        count_walk_steps(1);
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
        /// The shape ids `node` writes, in written order.
        fn written<'n>(node: &'n Value, out: &mut Vec<&'n str>) {
            match node {
                Value::Array(items) => items.iter().for_each(|item| written(item, out)),
                Value::Object(map) => {
                    for (key, value) in map {
                        if key == "$ref" {
                            let id = value.as_str().and_then(|reference| reference.split('#').next());
                            out.extend(id.filter(|id| telorun_sdk_core::parse_canonical_type_schema_id(id).is_some()));
                        } else if !key.starts_with("x-telo-") {
                            written(value, out);
                        }
                    }
                }
                _ => {}
            }
        }
        // A shape's own ids are read before those written after it.
        let next = |node: &Value| -> Vec<String> {
            let mut ids = Vec::new();
            written(node, &mut ids);
            ids.into_iter().rev().map(str::to_string).collect()
        };
        let mut shapes: IndexMap<String, Option<Value>> = IndexMap::new();
        let mut pending = next(schema);
        while let Some(id) = pending.pop() {
            count_walk_steps(1);
            if shapes.contains_key(&id) {
                continue;
            }
            let shape = shape_of(&id);
            pending.extend(shape.as_ref().map(&next).unwrap_or_default());
            shapes.insert(id, shape);
        }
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

#[cfg(test)]
mod tests {
    use std::alloc::{GlobalAlloc, Layout, System};
    use std::sync::Arc;

    use super::*;
    use crate::named_shape_reading::NamedShapes;
    use crate::reference_chains::{
        across, application_of, as_shapes, chain, demanding, diamond, each_on_a_default_stack, findings_of, lattice, library_of, on_a_default_stack, reexports_of, refused_slots_of, ring, ChainForm, CHAIN_FORMS,
    };
    use crate::schema_validation::{cel_value_of, SchemaValidation, SchemaValidationConfiguration};
    use crate::validate_resource_rules::Place;
    use serde_json::json;
    use telorun_cel::JsonValue;

    /// The deepest value a chain is followed with: what bounds a walk over a value beside the chain.
    const VALUE_LEVELS: usize = 98;

    /// The links of a chain, or the types of a ring, each gate compares.
    const LINKS: [usize; 3] = [250, 500, 1_000];

    type Read = fn(&Value, &Value);

    /// No shape but the shared fragments.
    fn no_shapes() -> NamedShapes<'static> {
        NamedShapes::of_modules(std::iter::empty())
    }

    /// The names following every member `next` some definition of `schema` holds.
    fn names_through(schema: &Value) -> Vec<String> {
        let holding = schema["$defs"].as_object().into_iter().flatten().filter(|(_, definition)| definition["properties"].get("next").is_some());
        std::iter::once("v").chain(holding.map(|_| "next")).map(str::to_string).collect()
    }

    /// Each converted reader over a schema and a value of it.
    const READERS: [(&str, Read); 28] = [
        ("reference_reach", |schema, _| drop(crate::reference_reach::reach_of_schema(schema))),
        ("declared_reach", |schema, _| {
            let (root, shapes) = as_shapes(schema);
            drop(crate::declared_reach::declared_reach(&root, None, Some(&|id, _| shapes.get(id))));
        }),
        ("reach_sites", |schema, value| {
            let (root, shapes) = as_shapes(schema);
            for schema in [schema, &root] {
                drop(crate::reach_sites::reach_sites(schema, value, &|_, _| None, &|id, _| shapes.get(id)));
            }
        }),
        ("slot_call_sites", |schema, value| drop(crate::derived_slots::slot_call_sites(value, schema))),
        ("argument_map_default_problems", |schema, _| drop(crate::argument_map_default::argument_map_default_problems(schema))),
        ("library_reexports", |schema, _| drop(reexports_of(schema))),
        ("read_position", |schema, value| {
            let place = crate::value_schema_walk::SchemaPlace::root_of(&schema["properties"]["v"], None);
            let place = crate::value_schema_walk::SchemaPlace { root: schema, ..place };
            drop(crate::value_schema_walk::read_position(&[place], &value["v"], &no_shapes()));
        }),
        ("path_ends", |schema, _| {
            let registry = crate::definition_registry::DefinitionRegistry::new();
            let library = crate::configured_named_shapes::LibraryNamedShapes {
                shapes: Vec::new(),
                expansion_ids: Default::default(),
                choice_identity_modules: Default::default(),
            };
            let shapes = crate::named_shape_reader::NamedShapeReader::new(&registry, Vec::new(), library);
            let kinds = crate::kind_shape_walk::KindSchemas::reached(&registry, &shapes, &[schema]);
            assert!(crate::kind_shape_walk::path_ends(&shapes, &kinds, schema, Some(schema), &names_through(schema)).is_some());
        }),
        ("fill_creation_defaults", |schema, value| {
            drop(crate::schema_defaults::fill_creation_defaults(&cel_value_of(value), schema, None).expect("the walk ends"));
        }),
        ("declares_value_type_default", |schema, _| {
            crate::value_type_defaults::declares_value_type_default(schema, None);
        }),
        ("decode_plain_literal", |schema, value| drop(crate::value_type_defaults::decode_plain_literal(value, schema))),
        ("fitting_union_branches", |schema, value| {
            let union = json!({ "anyOf": [{ "$ref": "#/$defs/D0" }] });
            drop(crate::schema_compat::fitting_union_branches(&union, &value["v"], schema, None));
        }),
        ("reached_shapes", |schema, _| {
            let definitions = &schema["$defs"];
            let shape = |id: &str| definitions.get(id.strip_prefix("telo:acme/D")?.parse::<usize>().ok().map(|at| format!("D{at}"))?).map(across);
            drop(ReachedShapes::of(&across(&schema["properties"]["v"]), &shape));
        }),
        ("cel_placeholder_for_schema", |schema, _| {
            let schema = demanding(schema);
            let at = &schema["properties"]["v"];
            drop(crate::schema_compat::cel_placeholder_for_schema(at, Some(&schema), None));
            drop(crate::schema_compat::produced_placeholder(&json!({ "type": "string" }), &json!({ "allOf": [at] }), Some(&schema), None));
        }),
        ("fits_a_default", |schema, value| {
            let slot = json!({ "anyOf": [{ "$ref": "#/$defs/D0" }], "default": value["v"] });
            drop(crate::schema_compat::cel_placeholder_for_schema(&slot, Some(schema), None));
        }),
        ("named_shape_reader", |schema, _| {
            let (root, shapes) = as_shapes(schema);
            let registry = crate::definition_registry::DefinitionRegistry::new();
            let reader = crate::named_shape_reader::NamedShapeReader::new(&registry, Vec::new(), library_of(&shapes, false));
            let edges = reader.edges(&root);
            assert!(!reader.reach(&edges).is_empty());
            drop(reader.stand_ins([edges.as_slice()]));
        }),
        ("pointer_targets", |schema, _| {
            let root = crate::value_schema_walk::SchemaPlace::root_of(schema, None);
            let shapes = no_shapes();
            let reach = crate::known_values::KindPointerReach { root, slot_schemas: &|_| None, shapes: &shapes };
            assert!(crate::known_values::pointer_targets(&names_through(schema), &reach, false).is_some());
        }),
        ("rule_pointer_reaches", |schema, _| {
            for pointer in ["/v/nothing".to_string(), format!("/{}", names_through(schema).join("/"))] {
                crate::validate_resource_rules::rule_pointer_reaches(Place::root_of(schema, None), &pointer, None, &no_shapes());
            }
        }),
        ("rule_collection_problem", |schema, _| {
            for pointer in ["/v/slot", "/v/(next|own)*"] {
                drop(crate::validate_resource_rules::rule_collection_problem(Place::root_of(schema, None), pointer, &no_shapes()));
            }
        }),
        ("contract_declares_member", |schema, _| {
            let place = Place::root_of(schema, None).with(&schema["properties"]["v"]);
            assert_eq!(crate::holder_members::contract_declares_member(place, "nothing", &no_shapes()), Some(false));
        }),
        ("passes_problems", |schema, _| {
            let reading = crate::passes_slot::PassesReading {
                module: None,
                shapes: &no_shapes(),
                kind_schemas: &|_, _| None,
                input_type: None,
                slot_input_type: &|_| None,
                quote_kind: &|kind| kind.to_string(),
            };
            drop(crate::passes_slot::passes_problems(schema, "'Kind'", &reading));
        }),
        ("idempotent_inputs", |schema, _| drop(crate::idempotent_input::idempotent_inputs_of(schema, None))),
        ("reference_forms", |schema, value| drop(refused_slots_of(schema, value))),
        ("reported_host_paths", |schema, _| {
            let registry = crate::definition_registry::DefinitionRegistry::new();
            let shapes = crate::named_shape_reader::NamedShapeReader::new(&registry, Vec::new(), library_of(&HashMap::new(), false));
            let aliases = crate::alias_resolver::AliasResolver::default();
            let scope = crate::validate_input_defaults::InputDefaultsScope { aliases: &aliases, aliases_by_module: &IndexMap::new(), root_modules: &HashSet::new() };
            let held = json!({ "anyOf": [{ "$ref": "#/$defs/D0" }], "default": "./path" });
            let part = crate::schema_defaults::SchemaPart { schema: &held, root: schema };
            drop(crate::validate_host_path_defaults::reported_host_paths(part, None, &shapes, &scope, &|_| None));
        }),
        ("read_union", |schema, _| {
            let root = crate::schema_validation::json_value_of(schema);
            let definitions = member(&root, "$defs").expect("the definitions");
            let read = |_: &Arc<JsonValue>, reference: &str| member(&definitions, reference.strip_prefix("#/$defs/")?);
            let branch = member(&member(&root, "properties").expect("the properties"), "v").expect("the entry");
            let read = crate::union_tags::read_union(&[branch.clone(), branch], "object", &read, None);
            assert!(read.expect("every reference is read").candidate.len() == 2);
        }),
        ("validate_with_shapes", |schema, _| {
            let (root, shapes) = as_shapes(schema);
            // Text, which a union of the chain takes: one refusing it is judged branch by branch.
            let value = cel_value_of(&json!({ "v": "text" }));
            let judged = crate::schema_validation::validate_against_schema_with_shapes(&value, &root, &|id| shapes.get(id).cloned(), &|_| Vec::new());
            drop(judged.expect("the validation finishes"));
        }),
        ("in_place_cycle", |schema, _| {
            let document = crate::validated_schemas::SchemaDocument { path: "schema".into(), schema: schema.clone() };
            assert!(crate::validated_schemas::local_in_place_cycles(&[document]).is_empty());
            assert!(!crate::schema_in_place_cycle::recurses_in_place(schema, &|_| None));
        }),
        ("validation", |schema, value| {
            let mut validation = SchemaValidation::new(SchemaValidationConfiguration::Primary);
            let compiled = validation.compile(schema).expect("the schema compiles");
            drop(compiled.validate(&cel_value_of(value)).expect("the validation finishes"));
        }),
    ];

    /// Those applying a definition once per way to it, as AJV does, each recording errors of its
    /// own.
    const VALIDATING: [&str; 2] = ["validation", "validate_with_shapes"];

    /// Those telling apart the runs of union branches leading to a slot.
    const ALTERNATIVES: [&str; 7] =
        ["reference_reach", "declared_reach", "reach_sites", "reference_forms", "slot_call_sites", "library_reexports", "argument_map_default_problems"];

    /// Those telling apart the ways through a group of definitions leading to each other: a reach by
    /// what each closes on, a placeholder until it is of as many parts as any is built of.
    const TELLING_CYCLES: [&str; 7] =
        ["reference_reach", "reach_sites", "reference_forms", "slot_call_sites", "cel_placeholder_for_schema", "fits_a_default", "argument_map_default_problems"];

    fn member(node: &Arc<JsonValue>, name: &str) -> Option<Arc<JsonValue>> {
        let JsonValue::Object(members) = &**node else { return None };
        members.get(name).cloned()
    }

    thread_local! {
        static ALLOCATED: Cell<u64> = const { Cell::new(0) };
        /// What this thread holds of it, and the most it held.
        static HELD: Cell<[i64; 2]> = const { Cell::new([0, 0]) };
    }

    /// The memory this thread asks for, counted: what a walk copies along the way it cannot hide.
    struct Counted;

    fn hold(bytes: i64) {
        HELD.with(|counted| {
            let [held, most] = counted.get();
            counted.set([held + bytes, most.max(held + bytes)]);
        });
    }

    // SAFETY: every call is the system allocator's own.
    unsafe impl GlobalAlloc for Counted {
        unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
            ALLOCATED.with(|counted| counted.set(counted.get() + layout.size() as u64));
            hold(layout.size() as i64);
            unsafe { System.alloc(layout) }
        }

        unsafe fn dealloc(&self, at: *mut u8, layout: Layout) {
            hold(-(layout.size() as i64));
            unsafe { System.dealloc(at, layout) }
        }
    }

    #[global_allocator]
    static COUNTED: Counted = Counted;

    /// The nodes and path elements `read` counts, and the bytes it allocates.
    fn cost(read: Read, schema: &Value, value: &Value) -> [u64; 2] {
        let now = || [walk_steps(), ALLOCATED.with(Cell::get)];
        let before = now();
        read(schema, value);
        std::array::from_fn(|at| now()[at] - before[at])
    }

    /// The end of every chain and diamond: a slot, a member default and a decoded default.
    fn last() -> Value {
        json!({ "type": "object", "properties": {
            "slot": { "x-telo-ref": { "kind": "Acme.Store", "inputs": "/args" } },
            "at": { "x-telo-type": "Telo.Duration", "default": "1s" }
        } })
    }

    /// A value of [`last`].
    fn held() -> Value {
        json!({ "slot": { "kind": "Acme.Store" }, "args": {} })
    }

    /// Twice the size is at most two and a half times the nodes visited and path elements copied,
    /// and the bytes allocated, beside what the smallest diamonds do not outweigh. A size is
    /// compared before the next is read: a walk doubling with each level never gets to the last.
    fn gate((name, read): (&str, Read), form: &str, sizes: &[usize], schema: &dyn Fn(usize) -> Value, value: Value) {
        let mut before: Option<[u64; 2]> = None;
        for size in sizes {
            let [steps, bytes] = cost(read, &schema(*size), &value);
            assert!(steps > 0, "{name} {form} counts nothing");
            if let Some([steps_before, bytes_before]) = before {
                assert!(2 * steps <= 5 * steps_before + 200, "{name} {form}: {steps_before} steps, then {steps} at {size}");
                assert!(2 * bytes <= 5 * bytes_before + 20_000, "{name} {form}: {bytes_before} bytes, then {bytes} at {size}");
            }
            before = Some([steps, bytes]);
        }
    }

    /// Each reference is followed in constant time, and no walk copies what it has open.
    #[test]
    fn a_walk_costs_what_its_chain_is_long() {
        on_a_default_stack(|| {
            for reader in READERS {
                for form in CHAIN_FORMS {
                    let levels = if form.in_place() { 0 } else { VALUE_LEVELS };
                    gate(reader, &format!("{form:?}"), &LINKS, &|links| chain(form, links, last()), json!({ "v": form.nested(levels, held()) }));
                }
                // A reach writes out each pattern a slot is declared at.
                let own = if reader.0 == "declared_reach" { json!({ "type": "string" }) } else { last() };
                gate(reader, "ring", &LINKS, &|types| ring(types, &own), json!({ "v": ChainForm::Property.nested(VALUE_LEVELS, held()) }));
            }
        });
    }

    /// The whole analysis, which reads a chain with every walk an application is judged by, over a
    /// value the chain takes.
    fn gate_analysis(analysis: Read) {
        let reader = ("analysis", analysis);
        let forms = CHAIN_FORMS.map(Some).into_iter().chain([None]);
        each_on_a_default_stack(forms.map(move |form| {
            move || {
                let Some(form) = form else {
                    let value = json!({ "v": ChainForm::Property.nested(VALUE_LEVELS - 1, json!({ "own": "text" })) });
                    return gate(reader, "ring", &LINKS, &|types| ring(types, &json!({ "type": "string" })), value);
                };
                let value = if form == ChainForm::Items { json!([]) } else { json!({}) };
                gate(reader, &format!("{form:?}"), &LINKS, &|links| chain(form, links, last()), json!({ "v": value }));
            }
        }));
    }

    #[test]
    fn the_analysis_costs_what_its_chain_is_long() {
        gate_analysis(|schema, value| drop(findings_of(application_of(schema, false, value))));
    }

    #[test]
    fn the_analysis_costs_what_its_chain_of_shapes_is_long() {
        gate_analysis(|schema, value| drop(findings_of(application_of(schema, true, value))));
    }

    /// The bytes an analysis of an application of a kind `Op` and a provider `Store`, `rest` after
    /// them, allocates.
    fn application_cost(rest: &str) -> u64 {
        let kinds = "kind: Telo.Definition\nmetadata: { name: Op }\nextends: Telo.Operation\nschema: { type: object, properties: { next: { x-telo-ref: { kind: Telo.Operation, use: call } } } }\n---\nkind: Telo.Definition\nmetadata: { name: Store }\nextends: Telo.Provider\nschema: { type: object }";
        let before = ALLOCATED.with(Cell::get);
        drop(findings_of(format!("kind: Telo.Application\nmetadata: {{ name: App }}\n---\n{kinds}\n---\n{rest}")));
        ALLOCATED.with(Cell::get) - before
    }

    fn listed(count: usize, entry: impl Fn(usize) -> String) -> String {
        (0..count).map(|at| format!("  - {}\n", entry(at))).collect()
    }

    /// What one resource of a set is read for beside the others costs what is written. A declaration
    /// drawn out of a scope's steps holds every name of the scope, so members and steps together
    /// make their product, and no more.
    #[test]
    fn the_analysis_costs_what_its_resources_write() {
        type Written = fn(usize) -> String;
        let scoped: Written = |count| {
            let members = listed(count, |at| format!("{{ kind: Self.Op, metadata: {{ name: member{at} }} }}"));
            format!("kind: Telo.Sequence\nmetadata: {{ name: main }}\nwith:\n{members}steps:\n{}", listed(count, |at| format!("{{ name: s{at}, invoke: {{ kind: Self.Op }} }}")))
        };
        let mismatched: Written = |count| {
            format!("kind: Self.Store\nmetadata: {{ name: store }}\n---\nkind: Telo.Sequence\nmetadata: {{ name: main }}\nsteps:\n{}", listed(count, |at| format!("{{ name: s{at}, invoke: !ref store }}")))
        };
        let one_model: Written = |count| {
            let kind = "kind: Telo.Definition\nmetadata: { name: Held }\nextends: Telo.Operation\nschema: { type: object, properties: { model: { x-telo-ref: { kind: Telo.Operation, use: call } }, value: { x-telo-schema-from: model/inputType } } }";
            let properties: String = (0..count).map(|at| format!("    p{at}: {{ type: string }}\n")).collect();
            let held: String = (0..count).map(|at| format!("---\nkind: Self.Held\nmetadata: {{ name: held{at} }}\nmodel: !ref main\nvalue: {{}}\n")).collect();
            format!("{kind}\n---\nkind: Telo.Sequence\nmetadata: {{ name: main }}\nsteps: []\ninputType:\n  type: object\n  properties:\n{properties}{held}")
        };
        let rows: Written = |count| {
            let kind = "kind: Telo.Definition\nmetadata: { name: Held }\nextends: Telo.Operation\nschema: { type: object, properties: { rows: { type: array, items: { type: object, properties: { model: { x-telo-ref: { kind: Telo.Operation, use: call } }, value: { x-telo-schema-from: model/inputType } } } } } }";
            let rows = listed(count, |_| "{ model: !ref main, value: {} }".to_string());
            // What the resource writes beside its sites, which each of them would walk again.
            let notes = vec!["0"; 20 * count].join(", ");
            format!("{kind}\n---\nkind: Telo.Sequence\nmetadata: {{ name: main }}\nsteps: []\ninputType: {{ type: object }}\n---\nkind: Self.Held\nmetadata: {{ name: held }}\nnotes: [{notes}]\nrows:\n{rows}")
        };
        let one_shape: Written = |count| {
            let kind = "kind: Telo.Definition\nmetadata: { name: Held }\nextends: Telo.Operation\nschema: { type: object, properties: { model: { x-telo-ref: { kind: Telo.Operation, use: call } }, value: { x-telo-schema-from: model/inputType } } }";
            let properties: String = (0..count).map(|at| format!("    p{at}: {{ type: string }}\n")).collect();
            let held: String = (0..count)
                .map(|at| format!("---\nkind: Telo.Sequence\nmetadata: {{ name: model{at} }}\nsteps: []\ninputType: !ref shape\n---\nkind: Self.Held\nmetadata: {{ name: held{at} }}\nmodel: !ref model{at}\nvalue: {{}}\n"))
                .collect();
            format!("{kind}\n---\nkind: Telo.JsonSchema\nmetadata: {{ name: shape }}\nschema:\n  type: object\n  properties:\n{properties}{held}")
        };
        on_a_default_stack(move || {
            // Twice the size is at most this much, in halves, of what half of it is.
            for (name, written, least, halves) in [("scoped", scoped, 100, 10), ("mismatched", mismatched, 400, 5), ("one model", one_model, 100, 5), ("rows", rows, 200, 5), ("one shape", one_shape, 100, 5)] {
                let costs = [1, 2, 4].map(|times| application_cost(&written(least * times)));
                assert!(costs.windows(2).all(|pair| 2 * pair[1] <= halves * pair[0]), "{name}: {costs:?} bytes");
            }
        });
    }

    /// A definition is read once however many ways lead to it at one place, whatever those declare,
    /// the first one named again beneath the last included.
    #[test]
    fn a_walk_costs_what_its_diamond_is_deep() {
        on_a_default_stack(|| {
            let mut closing = last();
            closing["properties"]["next"] = json!({ "$ref": "#/$defs/D0" });
            for reader in READERS.into_iter().filter(|(name, _)| !VALIDATING.contains(name)) {
                for keyword in ["allOf", "anyOf"] {
                    // A reach records the alternatives of each run of branches to a slot.
                    if keyword == "anyOf" && ALTERNATIVES.contains(&reader.0) {
                        continue;
                    }
                    for (form, mut last) in [("diamond", last()), ("closing diamond", closing.clone())] {
                        // Every branch of a union is read only where each refuses the value.
                        if keyword == "anyOf" {
                            last["properties"]["own"] = json!({ "const": "other" });
                        }
                        let mut value = json!({ "v": ChainForm::Property.nested(3, held()) });
                        value["v"]["own"] = json!("text");
                        gate(reader, &format!("{keyword} {form}"), &[8, 16, 32, 64], &|levels| diamond(keyword, levels, last.clone()), value.clone());
                        // Two definitions a level are two shapes, and what each declares is listed
                        // once per way to it.
                        if reader.0 == "declared_reach" || form == "closing diamond" && TELLING_CYCLES.contains(&reader.0) {
                            continue;
                        }
                        gate(reader, &format!("{keyword} {form} of two"), &[8, 16, 32, 64], &|levels| lattice(keyword, levels, last.clone()), value);
                    }
                }
            }
        });
    }
    /// A value refused under a chain of unions has each union's branches validated on their own, but
    /// what the judge holds of their findings at once is no more than one validation raises.
    #[test]
    fn a_refused_chain_of_unions_is_judged_in_what_it_raises() {
        on_a_default_stack(|| {
            let value = cel_value_of(&json!({ "v": { "size": "text" } }));
            let most_held = |links: usize| {
                let schema = chain(ChainForm::AnyOf, links, json!({ "properties": { "size": { "type": "integer" } } }));
                let [before, _] = HELD.get();
                HELD.set([before; 2]);
                let judged = crate::schema_validation::validate_against_schema(&value, &schema).expect("the validation finishes");
                assert_eq!(judged.len(), 1);
                HELD.get()[1] - before
            };
            let [fewer, more] = [100, 200].map(most_held);
            assert!(2 * more <= 5 * fewer, "{fewer} bytes held at once, then {more} for twice the links");
        });
    }
}
