//! Where a kind's schema declares its reference slots, each at the pattern of places a value
//! of the resource sits. A PARTIAL twin of `../../nodejs/src/reference-reach.ts`: `reachOfSchema`
//! and `reachOfNode` — its reference slots (each slot's declared kinds, the `inputs:` pointer
//! `siteRefEntry` reads, the slot's `x-telo-context` and `x-telo-inline`, its own value branches
//! and its value alternatives with the union members each diverged through), its step slots, its
//! recursion back-edges, the keys a `{}` pattern skips, whether it drives anything, its stops (the
//! `x-telo-scope` and `x-telo-schema-from` values and the named shapes a non-local `$ref`, or a
//! `!ref <Shape>` where a schema belongs, hands off to) and its scope nodes with where each is
//! written — walked as Node walks them: `properties`, `items` of an array, `additionalProperties`,
//! union and `allOf` branches and local `$ref`s (a reference expansion localized to a recursive
//! manifest fragment among them), stopping at an `x-telo-scope`, an `x-telo-schema-from`, a step
//! body and a non-local `$ref`; the pattern helpers; and `expansionsAt`, the reaches a stop hands
//! off to, and the conjunct declarations of the object enclosing a slot (`enclosingDeclarations`).
//! The object enclosing a reach entered through a shape (`stopEnclosing`) is owed to 3c-10, the
//! classed expansions over varying shapes to 3e-19.
//!
//! The walk keeps its work on the heap, in Node's order, and what it records names a pattern and
//! the union branches leading to it by their [`PathId`]s in the reach's own [`SharedPaths`], so a
//! chain of references of any length is walked in time linear in it.
//!
//! A definition reached again at one pattern is not walked again where the same members of its
//! REFERENCE GROUP — the nodes that lead to it and that it leads to — are open, each entered at the
//! same pattern: the back-edges beneath it depend on nothing else, and everything else is recorded
//! once per node and pattern. So a definition two `allOf` members name is walked once. The walk is
//! no more bounded by the schema's size than the patterns are: a definition two properties name has
//! a pattern through each, twice as many per level of such definitions, and within one group each
//! route through other members is a walk of its own.

use std::cell::OnceCell;
use std::collections::{BinaryHeap, HashMap, HashSet};
use std::hash::{Hash, Hasher};

use indexmap::{IndexMap, IndexSet};
use serde_json::Value;
use telo_templating::ref_sentinel_source;
use telorun_sdk_core::manifest_path::{append_concrete_key, field_path_of, join_concrete_path, FieldPathSegment, FieldPathWildcard};

use crate::manifest_schemas::{localized_fragment_body, localized_fragment_name};
use crate::ref_sentinel_target::ref_sentinel_target;

use crate::ref_slot::{ref_slot_inputs, ref_slot_kinds};
use crate::schema_reference::{
    count_walk_steps, resolve_schema_reference, schema_reference_parts, OpenNodes, PathId, ReferenceGraph, SharedPaths,
};
use crate::manifest_navigation::resolve_schema_pointer;
use crate::step_slot::{read_step_slot, StepSlot};

/// One segment of a pattern: a property name, every item of a list, or every value of a map.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum PatternSegment {
    Key(String),
    Items,
    MapValues,
}

/// True when the pattern holds a list's items somewhere along it.
pub fn holds_items(pattern: &[PatternSegment]) -> bool {
    pattern.iter().any(|segment| *segment == PatternSegment::Items)
}

impl From<PatternSegment> for FieldPathSegment {
    fn from(segment: PatternSegment) -> Self {
        match segment {
            PatternSegment::Key(key) => FieldPathSegment::Key(key),
            PatternSegment::Items => FieldPathSegment::Wildcard(FieldPathWildcard::Items),
            PatternSegment::MapValues => FieldPathSegment::Wildcard(FieldPathWildcard::Values),
        }
    }
}

/// A pattern's field-path spelling (`routes[].handler`, `content.{}.encoder`,
/// `tokens["font.body"]`).
pub fn pattern_text(pattern: &[PatternSegment]) -> String {
    let mut out = String::new();
    for segment in pattern {
        let step = field_path_of(&[segment.clone().into()]);
        if !out.is_empty() && !step.starts_with('[') {
            out.push('.');
        }
        out.push_str(&step);
    }
    out
}

/// One `anyOf` / `oneOf` branch a declaration was entered through. Two are one choice when they
/// take the same branch of the same union at the same pattern.
#[derive(Debug, Clone, Copy)]
pub struct BranchChoice<'s> {
    /// The union's branch list, by identity.
    pub union: *const Value,
    pub index: usize,
    /// The branch itself.
    pub member: &'s Value,
    /// The pattern the union is written at, relative to the reach's node.
    pub path: PathId,
}

impl BranchChoice<'_> {
    fn identity(&self) -> (*const Value, usize, PathId) {
        (self.union, self.index, self.path)
    }
}

impl PartialEq for BranchChoice<'_> {
    fn eq(&self, other: &Self) -> bool {
        self.identity() == other.identity()
    }
}

impl Eq for BranchChoice<'_> {}

impl Hash for BranchChoice<'_> {
    fn hash<H: Hasher>(&self, state: &mut H) {
        self.identity().hash(state);
    }
}

/// A value alternative of a slot: its declaration at the slot's pattern, and each union branch it
/// was entered through where the slot was not.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ValueAlternative<'s> {
    pub node: &'s Value,
    /// Those branches, a path of the reach's [`SchemaReach::branches`].
    pub diverging: PathId,
}

/// A reference slot recorded at a pattern.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RefEntry<'s> {
    /// The kinds the slot declares.
    pub kinds: Vec<String>,
    /// The schema node declaring the slot.
    pub node: &'s Value,
    /// The slot's `x-telo-context`, where it declares one.
    pub context: Option<&'s Value>,
    /// The slot opts a system kind's inline declaration in (`x-telo-inline: true`).
    pub inline: bool,
    /// The `inputs:` pointer the slot writes: the argument map its call pairs with its target.
    pub inputs: Option<&'s str>,
    /// The value branches the slot's own node unions beside its reference branches.
    pub own_value_branches: Vec<&'s Value>,
    /// The slot's value alternatives at its pattern.
    pub alternatives: Vec<ValueAlternative<'s>>,
    /// The union branches the slot was entered through.
    branches: PathId,
}

/// The reference slots, step slots and back-edges recorded at one pattern.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReachPath<'s> {
    /// A path of the reach's [`SchemaReach::patterns`].
    pub pattern: PathId,
    /// True when the pattern names one value: reached through properties only.
    pub single_valued: bool,
    /// Each reference slot recorded here.
    pub refs: Vec<RefEntry<'s>>,
    /// The first `inputs:` pointer a slot recorded here writes — the argument map its call
    /// pairs with its target.
    pub inputs: Option<String>,
    /// Each step body recorded here.
    pub steps: Vec<StepSlot>,
    /// Back-edges of a recursive schema: the node here is also the one entered at each of these
    /// patterns, so everything below them applies again below this one.
    pub recurse: IndexSet<PathId>,
}

/// The stops recorded at one pattern: where the traversal hands off.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReachStop {
    /// A path of the reach's [`SchemaReach::patterns`].
    pub pattern: PathId,
    /// True when the pattern names one value: reached through properties only.
    pub single_valued: bool,
    /// Each `x-telo-scope` value written here.
    pub scopes: Vec<Value>,
    /// Each `x-telo-schema-from` value written here.
    pub schema_from: Vec<Value>,
    /// The non-local `$ref`s written here, as written.
    pub shapes: IndexSet<String>,
}

/// An `x-telo-scope` node reached: the pattern it applies at and where it is written in the
/// reach's document (`properties.with`, `$defs.With`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScopeNode<'s> {
    /// A path of the reach's [`SchemaReach::patterns`].
    pub path: PathId,
    pub node: &'s Value,
    pub location: String,
}

/// One schema's reach: its slots and back-edges and its stops, each by pattern in the order the
/// pattern is first recorded, every scope node it reaches, and per `{}` pattern the keys its
/// `additionalProperties` does not apply to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SchemaReach<'s> {
    pub document: &'s Value,
    pub node: &'s Value,
    /// Every pattern the walk entered; the reach names one by its id.
    pub patterns: SharedPaths<PatternSegment>,
    /// Every run of union branches the walk entered through.
    pub branches: SharedPaths<BranchChoice<'s>>,
    pub paths: Vec<ReachPath<'s>>,
    pub stops: Vec<ReachStop>,
    pub scope_nodes: Vec<ScopeNode<'s>>,
    /// Per `{}` pattern, the keys the same schema declares under `properties` (and the resource
    /// envelope at a resource root); where several schemas meet at one, only those every one
    /// declares.
    pub declared_keys: IndexMap<PathId, IndexSet<String>>,
    /// True when some pattern holds a step or reference slot.
    pub drives: bool,
    declarations: Declarations<'s>,
}

/// Per pattern, every schema node entered there, in the order entered, with the union branches that
/// first led to it.
type Declarations<'s> = HashMap<PathId, IndexMap<*const Value, (&'s Value, PathId)>>;

impl<'s> SchemaReach<'s> {
    /// The conjunct declarations of the object enclosing the slot `entry` recorded at `pattern`, in the
    /// order entered: those entered through no other branch of a union the slot was entered through.
    pub fn enclosing_declarations(&self, pattern: PathId, entry: &RefEntry<'s>) -> Vec<&'s Value> {
        let Some(declared) = self.declarations.get(&self.enclosing_pattern(pattern)) else { return Vec::new() };
        let mut own: HashMap<*const Value, HashSet<usize>> = HashMap::new();
        let mut run = entry.branches;
        while let Some((above, choice)) = self.branches.last(run) {
            count_walk_steps(1);
            own.entry(choice.union).or_default().insert(choice.index);
            run = above;
        }
        // Each run is the one it extends and a choice more.
        let mut alternative: HashMap<PathId, bool> = HashMap::from([(PathId::ROOT, false)]);
        let mut enclosing = Vec::new();
        for (node, run) in declared.values() {
            let mut unknown = Vec::new();
            let mut at = *run;
            while !alternative.contains_key(&at) {
                count_walk_steps(1);
                let (above, choice) = self.branches.last(at).expect("a run extending the empty one");
                unknown.push((at, own.get(&choice.union).is_some_and(|taken| taken.len() > 1 || !taken.contains(&choice.index))));
                at = above;
            }
            let mut takes_another = alternative[&at];
            for (run, other) in unknown.into_iter().rev() {
                takes_another |= other;
                alternative.insert(run, takes_another);
            }
            if !takes_another {
                enclosing.push(*node);
            }
        }
        enclosing
    }

    /// The pattern of the object enclosing the value at `pattern`: `routes[].handler` → `routes[]`,
    /// `targets[]` → the root, `a.{}` → `a`.
    fn enclosing_pattern(&self, pattern: PathId) -> PathId {
        let mut at = pattern;
        while let Some((above, segment)) = self.patterns.last(at) {
            count_walk_steps(1);
            at = above;
            if *segment != PatternSegment::Items {
                break;
            }
        }
        at
    }
}

/// The resource envelope: never configuration a kind's root `additionalProperties` describes.
const RESOURCE_ENVELOPE_KEYS: [&str; 2] = ["kind", "metadata"];

/// The reach of a kind's schema, entered at its root as a resource's.
pub fn reach_of_schema(schema: &Value) -> SchemaReach<'_> {
    traverse(schema, schema, true)
}

/// The reach of `node`, a schema inside `document` its local `$ref`s resolve against, entered as
/// a value rather than a resource.
pub fn reach_of_node<'s>(document: &'s Value, node: &'s Value) -> SchemaReach<'s> {
    traverse(document, node, false)
}

fn traverse<'s>(document: &'s Value, node: &'s Value, envelope: bool) -> SchemaReach<'s> {
    let mut walk = Walk {
        document,
        start: node,
        start_location: OnceCell::new(),
        envelope,
        patterns: SharedPaths::default(),
        single_valued: vec![true],
        branches: SharedPaths::default(),
        contradicting: vec![false],
        unions: HashMap::new(),
        paths: IndexMap::new(),
        stops: IndexMap::new(),
        scope_nodes: Vec::new(),
        declared_keys: IndexMap::new(),
        drives: false,
        recorded: HashSet::new(),
        open: OpenNodes::new(),
        groups: None,
        followed: HashSet::new(),
        declarations: HashMap::new(),
        pending: Vec::new(),
    };
    walk.open.enter(node, PathId::ROOT);
    walk.pending.push(Task::Node(Entry { node, path: PathId::ROOT, branches: PathId::ROOT, loc: Location { of_start: true, keys: String::new() } }));
    while let Some(task) = walk.pending.pop() {
        walk.take(task);
    }
    walk.add_value_alternatives();
    SchemaReach {
        document,
        node,
        patterns: walk.patterns,
        branches: walk.branches,
        paths: walk.paths.into_values().collect(),
        stops: walk.stops.into_values().collect(),
        scope_nodes: walk.scope_nodes,
        declared_keys: walk.declared_keys,
        drives: walk.drives,
        declarations: walk.declarations,
    }
}

/// Where `node` sits in `document`, found by identity; "" for the root. A node not inside the
/// document reads as its root.
pub fn location_in(document: &Value, node: &Value) -> String {
    fn search(value: &Value, node: &Value, at: &str) -> Option<String> {
        if std::ptr::eq(value, node) {
            return Some(at.to_string());
        }
        match value {
            Value::Array(items) => items.iter().enumerate().find_map(|(i, item)| search(item, node, &format!("{at}[{i}]"))),
            Value::Object(map) => map.iter().find_map(|(key, child)| search(child, node, &append_concrete_key(at, key))),
            _ => None,
        }
    }
    search(document, node, "").unwrap_or_default()
}

/// The location a local `$ref` names in its document.
fn pointer_location(reference: &str) -> String {
    reference
        .get(1..)
        .unwrap_or_default()
        .split('/')
        .filter(|segment| !segment.is_empty())
        .map(|segment| segment.replace("~1", "/").replace("~0", "~"))
        .collect::<Vec<_>>()
        .join(".")
}

/// Where a node is written in the document: beneath where the walk's start is, or from its root.
struct Location {
    of_start: bool,
    keys: String,
}

impl Location {
    fn beneath(&self, key: &str) -> Location {
        Location { of_start: self.of_start, keys: append_concrete_key(&self.keys, key) }
    }
}

/// A schema node to walk: the pattern it applies at, the union branches the descent went through
/// and where it is written.
struct Entry<'s> {
    node: &'s Value,
    path: PathId,
    branches: PathId,
    loc: Location,
}

/// The reference group of each node the walk's start leads to, and what is open of each.
struct Groups {
    of: HashMap<*const Value, usize>,
    /// Per group, its members on the current descent, each with the pattern it was entered at.
    open: Vec<PathId>,
    members: SharedPaths<(*const Value, PathId)>,
}

impl Groups {
    fn of(document: &Value, start: &Value) -> Self {
        let graph = ReferenceGraph::reached(start, |node| node as *const Value, |node, leads_to| {
            match node {
                Value::Array(items) => leads_to.extend(items),
                Value::Object(map) => leads_to.extend(map.values()),
                _ => {}
            }
            leads_to.retain(|child| child.is_object() || child.is_array());
            leads_to.extend(local_reference_target(node, document).map(|(target, _)| target));
        });
        let of: HashMap<*const Value, usize> = graph.groups().collect();
        let mut groups = Groups { open: vec![PathId::ROOT; of.len()], of, members: SharedPaths::default() };
        groups.enter(start, PathId::ROOT);
        groups
    }

    /// The group of `node` and what is open of it.
    fn open_of(&self, node: &Value) -> (usize, PathId) {
        let group = self.of[&(node as *const Value)];
        (group, self.open[group])
    }

    fn enter(&mut self, node: &Value, path: PathId) {
        let (group, open) = self.open_of(node);
        self.open[group] = self.members.extend(open, (node, path));
    }
}

/// What is left of the walk, the next last.
enum Task<'s> {
    Node(Entry<'s>),
    /// One branch of an `allOf`.
    Variant(Entry<'s>),
    /// The branch `index` of a union, its entry holding the branches entered before it.
    Choice { union: &'s Value, index: usize, entry: Entry<'s> },
    /// The values of the open-keyed map the entry's node may be.
    MapValue(Entry<'s>),
    /// The visit of a followed node is over, what was open of its group before it open again.
    LeaveNode { node: *const Value, group: usize, open: PathId },
    LeaveUnion(*const Value),
}

struct Walk<'s> {
    document: &'s Value,
    start: &'s Value,
    start_location: OnceCell<String>,
    envelope: bool,
    patterns: SharedPaths<PatternSegment>,
    /// Per pattern, whether it is reached through properties only.
    single_valued: Vec<bool>,
    branches: SharedPaths<BranchChoice<'s>>,
    /// Per run of branches, whether it takes two different branches of one union.
    contradicting: Vec<bool>,
    /// The branches taken of each union on the current descent.
    unions: HashMap<*const Value, Vec<usize>>,
    paths: IndexMap<PathId, ReachPath<'s>>,
    stops: IndexMap<PathId, ReachStop>,
    scope_nodes: Vec<ScopeNode<'s>>,
    declared_keys: IndexMap<PathId, IndexSet<String>>,
    drives: bool,
    /// Each (pattern, node) already recorded: one node reached twice at one pattern is one slot.
    recorded: HashSet<(PathId, *const Value)>,
    /// Each node on the current descent, with the pattern it was entered at.
    open: OpenNodes<*const Value, PathId>,
    /// Read where the first local reference is followed.
    groups: Option<Groups>,
    /// Each node followed to, with the pattern and what was open of its group.
    followed: HashSet<(*const Value, PathId, PathId)>,
    declarations: Declarations<'s>,
    pending: Vec<Task<'s>>,
}

/// The node a local `$ref` names in `document`, and its location there: a document-local
/// pointer, or a recursive manifest fragment expansion localized. A non-local reference is not
/// followed.
fn local_reference_target<'s>(node: &Value, document: &'s Value) -> Option<(&'s Value, String)> {
    if let Some(name) = localized_fragment_name(node) {
        return localized_fragment_body(name).map(|body| (body, format!("$defs.telo:{name}")));
    }
    let reference = node.get("$ref").and_then(Value::as_str).filter(|reference| reference.starts_with('#'))?;
    let target = resolve_schema_pointer(document, schema_reference_parts(reference).pointer).filter(|target| target.is_object())?;
    Some((target, pointer_location(reference)))
}

/// True when `node`, through its local `$ref` chain, is a reference slot — answered in `known` for
/// every node of the chain.
fn is_reference_node(node: &Value, document: &Value, known: &mut HashMap<*const Value, bool>) -> bool {
    let mut chain: Vec<*const Value> = Vec::new();
    let mut current = Some(node);
    let answer = loop {
        let Some(at) = current else { break false };
        if let Some(answer) = known.get(&(at as *const Value)) {
            break *answer;
        }
        count_walk_steps(1);
        // What a chain closing on itself answers, until its nodes are given their own answer.
        known.insert(at, false);
        chain.push(at);
        if ref_slot_kinds(at).is_some_and(|kinds| !kinds.is_empty()) {
            break true;
        }
        current = if at.get("$ref").is_some_and(Value::is_string) { local_reference_target(at, document).map(|(target, _)| target) } else { None };
    };
    known.extend(chain.into_iter().map(|node| (node, answer)));
    answer
}

/// The branches of a value-or-reference union: empty unless the node delegates its reference
/// constraint to a branch.
fn own_value_branches(node: &Value) -> Vec<&Value> {
    if node.get("x-telo-ref").is_some() {
        return Vec::new();
    }
    let mut out = Vec::new();
    for key in ["anyOf", "oneOf"] {
        let Some(branches) = node.get(key).and_then(Value::as_array) else { continue };
        if !branches.iter().any(|branch| branch.is_object() && branch.get("x-telo-ref").is_some()) {
            continue;
        }
        out.extend(branches.iter().filter(|branch| branch.is_object() && branch.get("x-telo-ref").is_none()));
    }
    out
}

/// Whether a slot opts a system kind's inline declaration in: the node or a branch carrying its
/// `x-telo-ref` writes `x-telo-inline: true`.
fn slot_inline(node: &Value) -> bool {
    let carries = |carrier: &Value| carrier.get("x-telo-inline") == Some(&Value::Bool(true));
    if carries(node) {
        return true;
    }
    ["anyOf", "oneOf"].iter().any(|key| {
        node.get(*key)
            .and_then(Value::as_array)
            .is_some_and(|branches| branches.iter().any(|branch| branch.get("x-telo-ref").is_some() && carries(branch)))
    })
}

/// The nearest run of branches every one of `runs` extends — the empty one where `whole` — and
/// every run met on the way to it, each after the run it extends.
fn branches_beneath(branches: &SharedPaths<BranchChoice>, runs: impl Iterator<Item = PathId>, whole: bool) -> (PathId, Vec<PathId>) {
    let mut met: HashSet<PathId> = runs.chain(whole.then_some(PathId::ROOT)).collect();
    let mut deepest: BinaryHeap<(usize, PathId)> = met.iter().map(|run| (branches.depth(*run), *run)).collect();
    let mut beneath = Vec::new();
    while let Some((depth, run)) = deepest.pop() {
        count_walk_steps(1);
        let Some((parent, _)) = branches.last(run).filter(|_| !deepest.is_empty()) else {
            beneath.reverse();
            return (run, beneath);
        };
        beneath.push(run);
        if met.insert(parent) {
            deepest.push((depth - 1, parent));
        }
    }
    (PathId::ROOT, beneath)
}

impl<'s> Walk<'s> {
    fn first_time(&mut self, path: PathId, node: &Value) -> bool {
        self.recorded.insert((path, node))
    }

    /// Records `node` at the entry's pattern, answering the branches it was first entered through.
    fn declare(&mut self, entry: &Entry<'s>) -> PathId {
        count_walk_steps(1);
        self.declarations.entry(entry.path).or_default().entry(entry.node).or_insert((entry.node, entry.branches)).1
    }

    fn path_at(&mut self, path: PathId) -> &mut ReachPath<'s> {
        self.paths.entry(path).or_insert_with(|| ReachPath {
            pattern: path,
            single_valued: self.single_valued[path.index()],
            refs: Vec::new(),
            inputs: None,
            steps: Vec::new(),
            recurse: IndexSet::new(),
        })
    }

    fn stop_at(&mut self, path: PathId) -> &mut ReachStop {
        self.stops.entry(path).or_insert_with(|| ReachStop {
            pattern: path,
            single_valued: self.single_valued[path.index()],
            scopes: Vec::new(),
            schema_from: Vec::new(),
            shapes: IndexSet::new(),
        })
    }

    fn pattern(&mut self, path: PathId, segment: PatternSegment) -> PathId {
        let single_valued = self.single_valued[path.index()] && matches!(segment, PatternSegment::Key(_));
        let next = self.patterns.extend(path, segment);
        if next.index() == self.single_valued.len() {
            self.single_valued.push(single_valued);
        }
        next
    }

    /// Puts `tasks` before everything left, the first of them next.
    fn next(&mut self, tasks: Vec<Task<'s>>) {
        self.pending.extend(tasks.into_iter().rev());
    }

    fn take(&mut self, task: Task<'s>) {
        match task {
            Task::Node(entry) => self.visit_node(entry),
            Task::Variant(entry) => self.visit_variant(entry),
            Task::Choice { union, index, entry } => {
                let taken = self.unions.entry(union).or_default();
                let contradicting = self.contradicting[entry.branches.index()] || taken.last().is_some_and(|other| *other != index);
                taken.push(index);
                let choice = BranchChoice { union, index, member: entry.node, path: entry.path };
                let branches = self.branches.extend(entry.branches, choice);
                if branches.index() == self.contradicting.len() {
                    self.contradicting.push(contradicting);
                }
                self.pending.push(Task::LeaveUnion(union));
                self.visit_variant(Entry { branches, ..entry });
            }
            Task::MapValue(owner) => self.visit_map_value(owner),
            Task::LeaveNode { node, group, open } => {
                self.open.leave(&node);
                self.groups.as_mut().expect("the groups of a followed node").open[group] = open;
            }
            Task::LeaveUnion(union) => {
                self.unions.get_mut(&union).expect("a union on the descent").pop();
            }
        }
    }

    fn visit_node(&mut self, entry: Entry<'s>) {
        let Entry { node, path, .. } = entry;
        let Some(schema) = node.as_object() else { return };
        let branches = self.declare(&entry);
        if let Some(scope) = schema.get("x-telo-scope") {
            if self.first_time(path, node) {
                self.stop_at(path).scopes.push(scope.clone());
                let location = self.location(&entry.loc);
                self.scope_nodes.push(ScopeNode { path, node, location });
            }
            return;
        }
        if let Some(schema_from) = schema.get("x-telo-schema-from") {
            if self.first_time(path, node) {
                self.stop_at(path).schema_from.push(schema_from.clone());
            }
            return;
        }
        let mut tasks = Vec::new();
        if let Some(step) = read_step_slot(node) {
            if self.first_time(path, node) {
                self.path_at(path).steps.push(step);
                self.drives = true;
            }
            // A step list whose items are themselves a reference slot is walked as any slot is.
            if let Some(items) = schema.get("items").filter(|items| self.items_are_reference_slot(items)) {
                tasks.push(self.item(&entry, items));
            }
            return self.next(tasks);
        }
        if let Some(kinds) = ref_slot_kinds(node).filter(|kinds| !kinds.is_empty()) {
            if self.first_time(path, node) {
                let context = node.get("x-telo-context").filter(|context| crate::definition_registration::truthy(Some(context)));
                let recorded = RefEntry {
                    kinds,
                    node,
                    context,
                    inline: slot_inline(node),
                    inputs: ref_slot_inputs(node),
                    own_value_branches: own_value_branches(node),
                    alternatives: Vec::new(),
                    branches,
                };
                let at = self.path_at(path);
                if at.inputs.is_none() {
                    at.inputs = ref_slot_inputs(node).map(str::to_string);
                }
                at.refs.push(recorded);
                self.drives = true;
            }
            // A slot's branches may be object shapes carrying their own nested slots.
            self.variants(&entry, &mut tasks);
            return self.next(tasks);
        }
        if schema.get("$ref").is_some_and(Value::is_string) || ref_sentinel_source(node).is_some() {
            return self.follow_ref(entry);
        }
        if schema.get("type").and_then(Value::as_str) == Some("array") {
            if let Some(items) = schema.get("items").filter(|items| truthy(items)) {
                tasks.push(self.item(&entry, items));
            }
        }
        self.properties(&entry, &mut tasks);
        self.variants(&entry, &mut tasks);
        tasks.push(Task::MapValue(entry));
        self.next(tasks);
    }

    fn location(&self, loc: &Location) -> String {
        if !loc.of_start {
            return loc.keys.clone();
        }
        let start = self.start_location.get_or_init(|| location_in(self.document, self.start));
        if loc.keys.is_empty() { start.clone() } else { join_concrete_path(start, &loc.keys) }
    }

    fn items_are_reference_slot(&self, items: &Value) -> bool {
        if !items.is_object() {
            return false;
        }
        let node = if items.get("$ref").is_some_and(Value::is_string) {
            match local_reference_target(items, self.document) {
                Some((target, _)) => target,
                None => return false,
            }
        } else {
            items
        };
        ref_slot_kinds(node).is_some_and(|kinds| !kinds.is_empty())
    }

    fn item(&mut self, entry: &Entry<'s>, items: &'s Value) -> Task<'s> {
        let path = self.pattern(entry.path, PatternSegment::Items);
        Task::Node(Entry { node: items, path, branches: entry.branches, loc: entry.loc.beneath("items") })
    }

    fn properties(&mut self, entry: &Entry<'s>, tasks: &mut Vec<Task<'s>>) {
        let at = entry.loc.beneath("properties");
        let mut property = |key: String, node: &'s Value| {
            let loc = at.beneath(&key);
            let path = self.pattern(entry.path, PatternSegment::Key(key));
            tasks.push(Task::Node(Entry { node, path, branches: entry.branches, loc }));
        };
        match entry.node.get("properties") {
            Some(Value::Object(properties)) => properties.iter().for_each(|(key, node)| property(key.clone(), node)),
            Some(Value::Array(properties)) => properties.iter().enumerate().for_each(|(index, node)| property(index.to_string(), node)),
            _ => {}
        }
    }

    fn variants(&self, entry: &Entry<'s>, tasks: &mut Vec<Task<'s>>) {
        for key in ["oneOf", "anyOf", "allOf"] {
            let Some(union) = entry.node.get(key).filter(|variants| variants.is_array()) else { continue };
            for (index, node) in union.as_array().into_iter().flatten().enumerate() {
                if !(node.is_object() || node.is_array()) {
                    continue;
                }
                let mut loc = entry.loc.beneath(key);
                loc.keys.push_str(&format!("[{index}]"));
                let entry = Entry { node, path: entry.path, branches: entry.branches, loc };
                tasks.push(if key == "allOf" { Task::Variant(entry) } else { Task::Choice { union, index, entry } });
            }
        }
    }

    /// One branch of a union: its own root is no slot (the parent's slot read it), so only what
    /// lies below it is walked, and a `$ref` branch is followed as a node of its own.
    fn visit_variant(&mut self, entry: Entry<'s>) {
        self.declare(&entry);
        let variant = entry.node;
        if variant.get("$ref").is_some_and(Value::is_string) || ref_sentinel_source(variant).is_some() {
            return self.follow_ref(entry);
        }
        let mut tasks = Vec::new();
        self.properties(&entry, &mut tasks);
        if variant.get("type").and_then(Value::as_str) == Some("array") {
            if let Some(items) = variant.get("items").filter(|items| truthy(items)) {
                tasks.push(self.item(&entry, items));
            }
        }
        tasks.push(Task::MapValue(entry));
        self.next(tasks);
    }

    /// A local `$ref` is followed; a non-local one is recorded as a stop, and so is a `!ref
    /// <Shape>` where a schema belongs — in the `telo://<Alias>/<Shape>` spelling naming the same
    /// shape.
    fn follow_ref(&mut self, entry: Entry<'s>) {
        let Entry { node, path, branches, .. } = entry;
        let written = if ref_sentinel_source(node).is_some() {
            let Some(target) = ref_sentinel_target(node) else { return };
            format!("telo://{}/{}", target.alias.as_deref().unwrap_or("Self"), target.name)
        } else {
            match node.get("$ref").and_then(Value::as_str) {
                Some(reference) if !reference.starts_with('#') && localized_fragment_name(node).is_none() => reference.to_string(),
                _ => String::new(),
            }
        };
        if !written.is_empty() {
            self.stop_at(path).shapes.insert(written);
            return;
        }
        let Some((target, loc)) = local_reference_target(node, self.document) else { return };
        if std::ptr::eq(target, node) {
            return;
        }
        // A reference back to a node on the descent records a back-edge to the pattern it was
        // entered at; one that made no structural progress records nothing.
        if let Some(entered) = self.open.enter(target, path).copied() {
            if entered != path {
                self.path_at(path).recurse.insert(entered);
            }
            return;
        }
        let groups = self.groups.get_or_insert_with(|| Groups::of(self.document, self.start));
        let (group, open) = groups.open_of(target);
        if !self.followed.insert((target, path, open)) {
            self.open.leave(&(target as *const Value));
            return;
        }
        groups.enter(target, path);
        let entry = Entry { node: target, path, branches, loc: Location { of_start: false, keys: loc } };
        self.next(vec![Task::Node(entry), Task::LeaveNode { node: target, group, open }]);
    }

    fn visit_map_value(&mut self, owner: Entry<'s>) {
        let Entry { node, path, branches, loc } = owner;
        let Some(value_schema) = node.get("additionalProperties").filter(|value| value.is_object()) else { return };
        let map_path = self.pattern(path, PatternSegment::MapValues);
        let mut declared: Vec<String> = match node.get("properties") {
            Some(Value::Object(properties)) => properties.keys().cloned().collect(),
            Some(Value::Array(properties)) => (0..properties.len()).map(|index| index.to_string()).collect(),
            _ => Vec::new(),
        };
        if path.is_root() && self.envelope {
            declared.extend(RESOURCE_ENVELOPE_KEYS.iter().map(|key| key.to_string()));
        }
        let kept: IndexSet<String> = match self.declared_keys.get(&map_path) {
            Some(previous) => declared.into_iter().filter(|key| previous.contains(key)).collect(),
            None => declared.into_iter().collect(),
        };
        self.declared_keys.insert(map_path, kept);
        self.pending.push(Task::Node(Entry { node: value_schema, path: map_path, branches, loc: loc.beneath("additionalProperties") }));
    }

    /// Each slot takes the non-reference declarations that are its alternatives at its pattern:
    /// those entered through another branch of a union the slot was entered through.
    fn add_value_alternatives(&mut self) {
        let mut reference_nodes = HashMap::new();
        for at in self.paths.values_mut().filter(|at| !at.refs.is_empty()) {
            let declared = &self.declarations[&at.pattern];
            let contradicting = declared.values().any(|(_, run)| self.contradicting[run.index()]);
            // Two runs taking no union twice share every choice of the run they both extend, so
            // only what lies beneath it can tell them apart.
            let (shared, beneath) = branches_beneath(&self.branches, declared.values().map(|(_, run)| *run), contradicting);
            if beneath.is_empty() {
                continue;
            }
            for slot in &mut at.refs {
                let mut own: HashMap<*const Value, HashSet<usize>> = HashMap::new();
                let mut run = slot.branches;
                while run != shared {
                    let (parent, choice) = self.branches.last(run).expect("a run beneath the shared one");
                    own.entry(choice.union).or_default().insert(choice.index);
                    run = parent;
                    count_walk_steps(1);
                }
                // Per run, its choices taking another branch of a union the slot took one of.
                let mut diverging: HashMap<PathId, PathId> = HashMap::from([(shared, PathId::ROOT)]);
                for run in &beneath {
                    let (parent, choice) = self.branches.last(*run).map(|(parent, choice)| (parent, *choice)).expect("a run beneath the shared one");
                    let mut path = diverging[&parent];
                    if own.get(&choice.union).is_some_and(|taken| taken.len() > 1 || !taken.contains(&choice.index)) {
                        path = self.branches.extend(path, choice);
                    }
                    diverging.insert(*run, path);
                    count_walk_steps(1);
                }
                slot.alternatives = declared
                    .values()
                    .map(|(node, run)| ValueAlternative { node, diverging: diverging[run] })
                    .filter(|d| !d.diverging.is_root() && !is_reference_node(d.node, self.document, &mut reference_nodes))
                    .collect();
            }
        }
    }
}

/// JavaScript's truthiness of a schema value.
fn truthy(value: &Value) -> bool {
    crate::definition_registration::truthy(Some(value))
}

/// Resolves a static `x-telo-schema-from` value written in a document to the anchor's document
/// and node, or `None` when it is not statically resolvable.
pub type SchemaFromResolver<'a> = dyn Fn(&Value, &'a Value) -> Option<(&'a Value, &'a Value)> + 'a;

/// Resolves a named shape's id written in a document to the shape's schema.
pub type ShapeResolver<'a> = dyn Fn(&str, &'a Value) -> Option<&'a Value> + 'a;

/// One reach a stop hands off to: that of `node`, a schema inside `document`.
pub struct Expansion<'a> {
    pub document: &'a Value,
    pub node: &'a Value,
    /// True for a schema-from anchor's reach.
    pub anchor: bool,
    /// The reference a named shape's reach was entered through.
    pub reference: Option<String>,
}

impl<'a> Expansion<'a> {
    pub fn reach(&self) -> SchemaReach<'a> {
        reach_of_node(self.document, self.node)
    }

    /// What tells one reach from another.
    pub(crate) fn identity(&self) -> ReachIdentity {
        (self.document, self.node)
    }
}

/// A reach's document and node.
pub(crate) type ReachIdentity = (*const Value, *const Value);

impl SchemaReach<'_> {
    pub(crate) fn identity(&self) -> ReachIdentity {
        (self.document, self.node)
    }
}

/// The reaches a stop hands off to: each static schema-from anchor, and each named shape a
/// non-local `$ref` there resolves to.
pub fn expansions_at<'a>(
    stop: &ReachStop,
    reach: &SchemaReach<'a>,
    schema_from: Option<&SchemaFromResolver<'a>>,
    shapes: Option<&ShapeResolver<'a>>,
) -> Vec<Expansion<'a>> {
    let mut out = Vec::new();
    if let Some(schema_from) = schema_from {
        for expression in &stop.schema_from {
            if let Some((document, node)) = schema_from(expression, reach.document) {
                out.push(Expansion { document, node, anchor: true, reference: None });
            }
        }
    }
    if let Some(shapes) = shapes {
        let document = reach.document;
        let lookup = |id: &str| shapes(id, document);
        for reference in &stop.shapes {
            if let Some((node, document)) = resolve_schema_reference(reference, Some(document), Some(&lookup)) {
                out.push(Expansion { document, node, anchor: false, reference: Some(reference.clone()) });
            }
        }
    }
    out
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
        let found: Vec<(Vec<PatternSegment>, Vec<Vec<String>>, bool)> = reach
            .paths
            .iter()
            .map(|path| (reach.patterns.segments(path.pattern), path.refs.iter().map(|entry| entry.kinds.clone()).collect(), path.single_valued))
            .collect();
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
        let stops: Vec<(Vec<PatternSegment>, Vec<Value>, Vec<String>)> =
            reach.stops.iter().map(|stop| (reach.patterns.segments(stop.pattern), stop.scopes.clone(), stop.shapes.iter().cloned().collect())).collect();
        assert_eq!(
            stops,
            [(vec![key("scoped")], vec![json!("/x")], vec![]), (vec![key("shape")], vec![], vec!["telo://Self/Shape".to_string()])]
        );
        let scopes: Vec<(Vec<PatternSegment>, &str)> =
            reach.scope_nodes.iter().map(|scope| (reach.patterns.segments(scope.path), scope.location.as_str())).collect();
        assert_eq!(scopes, [(vec![key("scoped")], "properties.scoped")]);
    }

    /// Two ways to `N` at `a`, one with `T` open at the root: only that one meets `T` again where it
    /// was entered, so neither stands for the other.
    #[test]
    fn a_node_reached_again_with_another_member_of_its_group_open_records_its_back_edge() {
        let schema = json!({
            "allOf": [{ "properties": { "a": { "$ref": "#/$defs/N" } } }, { "$ref": "#/$defs/T" }],
            "$defs": {
                "N": { "type": "object", "properties": { "b": { "$ref": "#/$defs/T" } } },
                "T": { "type": "object", "properties": { "a": { "$ref": "#/$defs/N" } } }
            }
        });
        let reach = reach_of_schema(&schema);
        let text = |path: &PathId| pattern_text(&reach.patterns.segments(*path));
        let edges: Vec<(String, Vec<String>)> = reach.paths.iter().map(|at| (text(&at.pattern), at.recurse.iter().map(text).collect())).collect();
        assert_eq!(edges, [("a.b.a".to_string(), vec!["a".to_string()]), ("a.b".to_string(), vec![String::new()])]);
    }
}
