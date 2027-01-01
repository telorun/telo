//! Where CEL is evaluated: the one reader, and the one decision built on it. A PARTIAL twin of
//! `../../nodejs/src/eval-paths.ts`.
//!
//! Two independent ways a value is evaluated: `x-telo-eval` names a field directly, while a REGION
//! annotation (`x-telo-context` / `x-telo-step-context` / `x-telo-error-context`) covers everything
//! beneath it. A STEP BODY of the shared grammar is a boundary instead: nothing enclosing it reaches
//! in, and only the step fragments' own annotations decide what beneath it is evaluated
//! ([`step_body_at`]).
//!
//! Not here, each with the slice owing it:
//! - the walk stopping at every named shape (`deferredEvalWalk`, `declaredBranchSegments`), which
//!   compares the classes a choice gives a shape: 61;
//! - the regions in force at a place (`contextChainAt`, `contextRegionsOf`, `scopeMatchOf`'s item) and
//!   the roots an accessor or a delegated expression starts at: 47;
//! - the places a value holds for an eval path (`concreteEvalPaths`), which creation expands: 30.
//!
//! A chain of references costs no native stack: the walk keeps its work on the heap, and a place is a
//! link to the one it extends until it is written out.

use std::collections::{HashMap, HashSet};
use std::rc::Rc;

use indexmap::{IndexMap, IndexSet};
use serde_json::Value;
use telorun_sdk_core::manifest_path::append_concrete_key;

use crate::canonical_json::canonical_json;
use crate::context_withheld::with_withheld_references_read;
use crate::eval_mode::CelEvalMode;
use crate::kind_declaration::Definition;
use crate::schema_reference::{count_walk_steps, resolve_schema_reference, schema_reference_parts, NamedShapeLookup, OpenNodes};
use crate::step_slot::is_shared_step_body;

// ---------------------------------------------------------------------------------------------------
// The eval-path grammar. A path is the concrete path of where a value sits (`a.b[0].c`, `a["b.c"]`),
// generalized by three pattern forms, read outside a quoted key only:
//
// - `.*` — any one key of a map; a leading `*` for a map at the root;
// - `[*]` — any one index of a list;
// - `(<segments>)*` — the enclosed segments, or one of several separated by `|`, repeated zero or more
//   times, which is how a schema that refers to itself names every depth at once.
//
// `**` is the whole resource. A path without a pattern form is matched by text.
// ---------------------------------------------------------------------------------------------------

/// The path of the whole resource.
const EVERYTHING: &str = "**";

/// The end of the quoted key opening at `at` (`["k.ey"]`), or none where none does.
fn quoted_key_end(text: &str, at: usize) -> Option<usize> {
    let bytes = text.as_bytes();
    if !bytes[at..].starts_with(b"[\"") {
        return None;
    }
    let mut next = at + 2;
    loop {
        match bytes.get(next)? {
            b'\\' => next += 2,
            b'"' => return (bytes.get(next + 1) == Some(&b']')).then_some(next + 2),
            _ => next += 1,
        }
    }
}

/// Where the first pattern form of `path` begins, outside every quoted key.
fn pattern_start(path: &str) -> Option<usize> {
    let bytes = path.as_bytes();
    let mut at = 0;
    while at < bytes.len() {
        match bytes[at] {
            b'(' => return Some(at),
            // The step a `*` ends begins with the character before it.
            b'*' => return Some(path[..at].char_indices().next_back().map_or(0, |(start, _)| start)),
            _ => at = quoted_key_end(path, at).unwrap_or(at + 1),
        }
    }
    None
}

/// One step of a pattern read as a program, each naming where to go on.
enum Step<'p> {
    Text(&'p str),
    AnyIndex,
    /// `.key` or `["k.ey"]`.
    AnyKey,
    /// The key a path begins with, which has no `.`.
    AnyFirstKey,
    /// The first, or the second where what follows the first does not match.
    Either(usize, usize),
    Goto(usize),
}

/// A repeated group while it is read.
struct Group {
    head: usize,
    /// Where the alternative being read begins.
    alternative: usize,
}

fn program_of(pattern: &str) -> Vec<Step<'_>> {
    let mut steps: Vec<Step> = Vec::new();
    let mut groups: Vec<Group> = Vec::new();
    let mut at = 0;
    while at < pattern.len() {
        let rest = &pattern[at..];
        if let Some(end) = quoted_key_end(pattern, at) {
            steps.push(Step::Text(&pattern[at..end]));
            at = end;
        } else if rest.starts_with("[*]") {
            steps.push(Step::AnyIndex);
            at += 3;
        } else if rest.starts_with(".*") {
            steps.push(Step::AnyKey);
            at += 2;
        } else if rest.starts_with('*') && at == 0 {
            steps.push(Step::AnyFirstKey);
            at += 1;
        } else if rest.starts_with('(') {
            let head = steps.len();
            steps.extend([Step::Goto(head), Step::Goto(head + 2)]);
            groups.push(Group { head, alternative: head + 1 });
            at += 1;
        } else if let Some(group) = groups.last_mut().filter(|_| rest.starts_with('|')) {
            steps.push(Step::Goto(group.head));
            let next = steps.len();
            steps[group.alternative] = Step::Either(group.alternative + 1, next);
            steps.push(Step::Goto(next + 1));
            group.alternative = next;
            at += 1;
        } else if let Some(Group { head, .. }) = groups.pop_if(|_| rest.starts_with(")*")) {
            steps.push(Step::Goto(head));
            steps[head] = Step::Either(head + 1, steps.len());
            at += 2;
        } else {
            let length = rest.char_indices().skip(1).find(|(_, c)| matches!(c, '.' | '[' | '(' | ')' | '|' | '*')).map_or(rest.len(), |(end, _)| end);
            steps.push(Step::Text(&rest[..length]));
            at += length;
        }
    }
    steps
}

/// How much of `text` one bare key takes, at `at`: everything up to the grammar's own characters.
fn bare_key_end(text: &str, at: usize) -> Option<usize> {
    let length = text[at..].find(['.', '[', ']', '"', '*', '(', ')', '|']).unwrap_or(text.len() - at);
    (length > 0).then_some(at + length)
}

fn index_end(text: &str, at: usize) -> Option<usize> {
    let digits = text[at..].strip_prefix('[')?;
    let length = digits.find(|c: char| !c.is_ascii_digit()).filter(|length| *length > 0)?;
    digits[length..].starts_with(']').then_some(at + length + 2)
}

/// How much of `target` the program matches from its start, where `ends` accepts what follows: the
/// first way in the pattern's own order, a repeated group taken as often as it can be.
fn matched(program: &[Step], target: &str, ends: &dyn Fn(&str) -> bool) -> Option<usize> {
    let mut tried: HashSet<(usize, usize)> = HashSet::new();
    let mut pending = vec![(0, 0)];
    while let Some((step, at)) = pending.pop() {
        if !tried.insert((step, at)) {
            continue;
        }
        let Some(instruction) = program.get(step) else {
            if ends(&target[at..]) {
                return Some(at);
            }
            continue;
        };
        let next = match instruction {
            Step::Text(text) => target[at..].starts_with(text).then(|| at + text.len()),
            Step::AnyIndex => index_end(target, at),
            Step::AnyKey => match target[at..].strip_prefix('.') {
                Some(_) => bare_key_end(target, at + 1),
                None => quoted_key_end(target, at),
            },
            Step::AnyFirstKey => quoted_key_end(target, at).or_else(|| bare_key_end(target, at)),
            Step::Either(first, second) => {
                pending.extend([(*second, at), (*first, at)]);
                continue;
            }
            Step::Goto(step) => {
                pending.push((*step, at));
                continue;
            }
        };
        pending.extend(next.map(|at| (step + 1, at)));
    }
    None
}

/// Whether `rest` begins where a path may: at its end, or at a further step.
fn begins_a_step(rest: &str) -> bool {
    rest.is_empty() || rest.starts_with(['.', '['])
}

/// How much of `target` the path takes: `target` lies at or beneath the place it names.
fn covered(eval_path: &str, target: &str) -> Option<usize> {
    match pattern_start(eval_path) {
        None => target.strip_prefix(eval_path).filter(|rest| begins_a_step(rest)).map(|_| eval_path.len()),
        Some(literal) if !target.starts_with(&eval_path[..literal]) => None,
        Some(_) => matched(&program_of(eval_path), target, &begins_a_step),
    }
}

/// The single containment rule for `x-telo-eval` paths: true when `target` (`a.b[0].c`) lies in the
/// subtree rooted at `eval_path`. [`EVERYTHING`] covers every place.
pub fn eval_path_covers(eval_path: &str, target: &str) -> bool {
    eval_path == EVERYTHING || covered(eval_path, target).is_some()
}

/// The concrete place of `path` the scope (`$` followed by an eval path) matched, where `path` lies at
/// or beneath it; the schema root's is the resource.
pub fn scope_match_of<'p>(path: &'p str, scope: &str) -> Option<&'p str> {
    if scope == "$" {
        return Some("");
    }
    let eval_path = scope.strip_prefix("$.").or_else(|| scope.strip_prefix('$').filter(|rest| rest.starts_with('['))).unwrap_or(scope);
    if eval_path.is_empty() {
        return None;
    }
    covered(eval_path, path).map(|end| &path[..end])
}

/// The scope of an eval path.
fn scope_of_eval_path(path: &str) -> String {
    if path.is_empty() || path.starts_with('[') {
        format!("${path}")
    } else {
        format!("$.{path}")
    }
}

/// The walk's spelling of `key` as one step: `.key`, or `["k.ey"]`.
fn key_step(key: &str) -> String {
    let spelled = append_concrete_key("", key);
    if spelled.starts_with('[') {
        spelled
    } else {
        format!(".{spelled}")
    }
}

/// An eval path from the walk's spelling, which keeps a leading `.` on every property.
fn eval_path_of(path: String) -> String {
    match path.strip_prefix('.') {
        Some(rest) => rest.to_string(),
        None => path,
    }
}

/// The first segment of a place beneath a union — past a leading repeated group, which is read at its
/// zero depth.
fn first_segment(place: &str) -> &str {
    let mut rest = place;
    while rest.starts_with('(') {
        let mut depth = 0;
        let end = rest.find(|c: char| {
            depth += match c {
                '(' => 1,
                ')' => -1,
                _ => 0,
            };
            c == ')' && depth == 0
        });
        rest = end.and_then(|end| rest.get(end + 2..)).unwrap_or_default();
    }
    if rest.starts_with("[*]") {
        return "[*]";
    }
    if let Some(end) = quoted_key_end(rest, 0) {
        return &rest[..end];
    }
    match rest.strip_prefix('.').map(|name| name.find(['.', '[', '(']).unwrap_or(name.len())) {
        Some(length) if length > 0 => &rest[..length + 1],
        _ => "",
    }
}

// ---------------------------------------------------------------------------------------------------
// The annotations.
// ---------------------------------------------------------------------------------------------------

/// The meaning `x-telo-eval` gives a field: a mode, and for `delegated` the environment it hands
/// evaluation to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EvalAnnotation {
    Compile,
    Runtime,
    Accessor,
    /// The environment's name.
    Delegated(String),
}

/// The meaning this schema node's own `x-telo-eval` declares. An environment beside another mode,
/// which the strict half refuses, is read as that mode.
pub fn eval_annotation_of(schema: &Value) -> Option<EvalAnnotation> {
    let written = schema.get("x-telo-eval")?;
    let mode = if written.is_object() { written.get("mode")? } else { written };
    match mode.as_str()? {
        "compile" => Some(EvalAnnotation::Compile),
        "runtime" => Some(EvalAnnotation::Runtime),
        "accessor" => Some(EvalAnnotation::Accessor),
        "delegated" => Some(EvalAnnotation::Delegated(written.get("environment")?.as_str()?.to_string())),
        _ => None,
    }
}

/// Schema keys that declare a CEL-bearing region: what lies beneath one is evaluated at runtime. The
/// legacy `x-telo-step-context` is one over its whole subtree.
const CEL_REGION_KEYS: [&str; 3] = ["x-telo-context", "x-telo-step-context", "x-telo-error-context"];

/// True when this schema node declares a CEL-bearing region. A step body of the shared grammar is
/// none, whatever it carries: it is a boundary.
pub fn declares_cel_region(schema: &Value) -> bool {
    !is_shared_step_body(schema) && CEL_REGION_KEYS.iter().any(|key| schema.get(*key).is_some())
}

/// A node's `x-telo-context` where it declares bindings. One declaring none marks the field evaluated
/// and leaves the scope enclosing it as it is.
fn bindings_context_of(schema: &Value) -> Option<&Value> {
    let context = schema.get("x-telo-context")?;
    let declares = match context {
        Value::Object(map) => map.iter().any(|(key, value)| match key.as_str() {
            "type" | "title" | "description" => false,
            "properties" => match value {
                Value::Object(properties) => !properties.is_empty(),
                Value::Array(items) => !items.is_empty(),
                _ => true,
            },
            _ => true,
        }),
        Value::Array(items) => !items.is_empty(),
        _ => false,
    };
    declares.then_some(context)
}

// ---------------------------------------------------------------------------------------------------
// The schema walk.
// ---------------------------------------------------------------------------------------------------

/// Two branches of one `oneOf` / `anyOf` giving a property they both declare different eval sites.
/// The walk reads every branch at one path with no value to choose between them, so the union of their
/// sites would hold for every branch: the conflict is refused instead (`EVAL_MODE_BRANCH_CONFLICT`).
#[derive(Debug, Clone)]
pub struct EvalModeBranchConflict<'a> {
    /// The union, in the eval-path grammar (empty at the schema root).
    pub path: String,
    /// The schema node holding the union, and the schema document it is in.
    pub union: &'a Value,
    pub document: &'a Value,
    pub keyword: &'static str,
    /// The branch whose sites differ, and the branch it differs from.
    pub branch: usize,
    pub other: usize,
    /// The property both declare (`.text`, `[*]`, `.*`), or empty for the union's own value.
    pub segment: String,
    /// Where beneath the union the two differ, in the walk's spelling.
    pub place: String,
    pub mode: Option<EvalAnnotation>,
    pub other_mode: Option<EvalAnnotation>,
    /// Set when the two differ in the `x-telo-context` region declared at `place` rather than in eval
    /// mode: whether `branch` and `other` each declare one there (both: two different regions).
    pub regions: Option<(bool, bool)>,
    /// The named shape whose document holds the union; none for the kind's own schema.
    pub shape: Option<&'a str>,
}

/// A place while the walk runs, by its index among [`Places`].
type PlaceId = usize;

/// The schema's root.
const ROOT: PlaceId = 0;

struct PlaceLink {
    from: PlaceId,
    /// The one segment it adds to `from` — or, where a frame entered, the group its loops repeat.
    text: String,
    /// A frame left without a loop: the place it entered at.
    passed: bool,
}

/// The places a walk has met. A place costs its own segment however deep it lies, and a frame's loops,
/// known once it is left, stand in every place beneath it.
struct Places {
    links: Vec<PlaceLink>,
}

impl Places {
    fn new() -> Self {
        Places { links: vec![PlaceLink { from: ROOT, text: String::new(), passed: false }] }
    }

    /// The place `text` further than `from`; empty for one a frame enters, until it is left.
    fn beneath(&mut self, from: PlaceId, text: String) -> PlaceId {
        self.links.push(PlaceLink { from, text, passed: false });
        self.links.len() - 1
    }

    fn leave(&mut self, entered: PlaceId, loops: String) {
        let link = &mut self.links[entered];
        link.passed = loops.is_empty();
        link.text = loops;
    }

    /// `place`, or where the frames left without a loop entered at it.
    fn at(&mut self, place: PlaceId) -> PlaceId {
        let mut at = place;
        while self.links[at].passed {
            at = self.links[at].from;
        }
        let mut passed = place;
        while self.links[passed].passed {
            passed = std::mem::replace(&mut self.links[passed].from, at);
        }
        at
    }

    /// What lies between `outer` and `place`, a place beneath it, a frame still open adding nothing.
    fn between(&mut self, outer: PlaceId, place: PlaceId) -> String {
        let outer = self.at(outer);
        let mut met = Vec::new();
        let mut at = self.at(place);
        while at != outer {
            met.push(at);
            at = self.at(self.links[at].from);
        }
        count_walk_steps(met.len());
        met.iter().rev().map(|at| self.links[*at].text.as_str()).collect()
    }
}

/// An `x-telo-context` the walk met, and the document it is written in.
#[derive(Clone, Copy)]
struct Context<'a> {
    context: &'a Value,
    document: &'a Value,
}

/// A conflict of a union, which the union's own slot places.
struct UnplacedConflict {
    branch: usize,
    other: usize,
    segment: String,
    place: String,
    mode: Option<EvalAnnotation>,
    other_mode: Option<EvalAnnotation>,
    regions: Option<(bool, bool)>,
}

/// A union met beneath no eval site, and its branches' conflicts.
struct JudgedUnion<'a> {
    union: &'a Value,
    document: &'a Value,
    keyword: &'static str,
    shape: Option<&'a str>,
    place: PlaceId,
    conflicts: Vec<UnplacedConflict>,
    /// What was found before each branch, until they are judged.
    branches: Vec<Extent>,
    /// How many frames were open where it was met.
    depth: usize,
    /// The depth of the outermost frame a reference within its branches closed a loop on.
    closes: usize,
    /// How many references the walk had stopped at where it was met.
    stopped: usize,
    /// Whether a branch names a shape the walk stopped at, beneath no eval site, or delegates to an
    /// environment.
    partly_read: bool,
}

/// How much the walk had found at one moment.
#[derive(Clone, Copy)]
struct Extent {
    sites: usize,
    regions: usize,
    steps: usize,
    contexts: usize,
}

/// What the walk has found so far, in the order found. Each union stands before those within it.
#[derive(Default)]
struct Found<'a> {
    sites: Vec<(EvalAnnotation, PlaceId)>,
    regions: Vec<PlaceId>,
    steps: Vec<PlaceId>,
    contexts: Vec<(Context<'a>, PlaceId)>,
    unions: Vec<JudgedUnion<'a>>,
}

impl Found<'_> {
    fn extent(&self) -> Extent {
        Extent {
            sites: self.sites.len(),
            regions: self.regions.len(),
            steps: self.steps.len(),
            contexts: self.contexts.len(),
        }
    }
}

/// A node a reference named, while what lies beneath it is read.
struct Frame<'a> {
    node: &'a Value,
    place: PlaceId,
    /// The segments from here to each reference naming the node again.
    loops: IndexSet<String>,
    /// The depth of the outermost frame a loop beneath this one closed on: what was found inside an
    /// outer one's depends on where the walk entered, so it is not remembered.
    closes: usize,
    /// What was found before a frame whose finds may be remembered.
    remembered: Option<Extent>,
}

/// What a named shape's walk found, between two moments of the walk, and where it entered.
#[derive(Clone)]
struct ShapeMemo {
    place: PlaceId,
    loops: String,
    from: Extent,
    to: Extent,
}

/// A schema node to read: where it lies, the document its references resolve in, the named shape it
/// lies in, and whether an eval site holds it.
#[derive(Clone, Copy)]
struct NodeAt<'a> {
    node: &'a Value,
    place: PlaceId,
    document: &'a Value,
    shape: Option<&'a str>,
    under_eval: bool,
}

enum WalkStep<'a> {
    Read(NodeAt<'a>),
    /// The innermost frame is read.
    Leave,
    /// A union beneath no eval site.
    Meet(NodeAt<'a>, &'static str),
    /// The next branch of the innermost open union begins.
    Branch,
    /// The branches of the innermost open union are read.
    Judge,
}

/// One walk of a schema, depth first and in written order.
struct EvalSiteWalk<'w, 'a> {
    lookup: &'w NamedShapeLookup<'w, 'a>,
    /// The named shapes whose references the walk stops at.
    stops: &'w dyn Fn(&str) -> bool,
    places: Places,
    found: Found<'a>,
    pending: Vec<WalkStep<'a>>,
    open: OpenNodes<*const Value, usize>,
    frames: Vec<Frame<'a>>,
    /// The unions whose branches are being read, by index among those found.
    open_unions: Vec<usize>,
    /// How many references to a shape it stops at the walk has met beneath no eval site.
    stopped: usize,
    /// Each named shape is walked once, where its walk closed no loop outside itself.
    remembered: HashMap<*const Value, ShapeMemo>,
}

/// The values of a schema's map keywords that are schemas.
fn map_values(schema: &Value) -> impl Iterator<Item = &Value> {
    let patterns = schema.get("patternProperties").and_then(Value::as_object);
    schema.get("additionalProperties").into_iter().chain(patterns.into_iter().flat_map(|patterns| patterns.values())).filter(|value| value.is_object() || value.is_array())
}

fn branches_of<'a>(schema: &'a Value, keyword: &str) -> &'a [Value] {
    schema.get(keyword).and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default()
}

const UNION_KEYWORDS: [&str; 3] = ["oneOf", "anyOf", "allOf"];

impl<'w, 'a> EvalSiteWalk<'w, 'a> {
    fn new(lookup: &'w NamedShapeLookup<'w, 'a>, stops: &'w dyn Fn(&str) -> bool) -> Self {
        EvalSiteWalk {
            lookup,
            stops,
            places: Places::new(),
            found: Found::default(),
            pending: Vec::new(),
            open: OpenNodes::new(),
            frames: Vec::new(),
            open_unions: Vec::new(),
            stopped: 0,
            remembered: HashMap::new(),
        }
    }

    /// Reads `schema` as a kind's root: an `x-telo-eval` there is the whole resource's, read by the
    /// caller, and eval sites are reached through its own `properties` alone. A context there marks no
    /// field as evaluated, so the root is no region.
    fn read_root(&mut self, schema: &'a Value) {
        let root = NodeAt { node: schema, place: ROOT, document: schema, shape: None, under_eval: false };
        if let Some(context) = bindings_context_of(schema) {
            self.found.contexts.push((Context { context, document: schema }, ROOT));
        }
        let mut next = Vec::new();
        self.properties(root, &mut next);
        self.beyond_properties(NodeAt { under_eval: true, ..root }, &mut next);
        self.run(next);
    }

    /// Reads `node`, written in `document`, and what it leads to.
    fn read(&mut self, node: &'a Value, document: &'a Value) {
        self.run(vec![WalkStep::Read(NodeAt { node, place: ROOT, document, shape: None, under_eval: false })]);
    }

    fn run(&mut self, next: Vec<WalkStep<'a>>) {
        self.queue(next);
        while let Some(step) = self.pending.pop() {
            match step {
                WalkStep::Read(at) => self.read_node(at),
                WalkStep::Leave => self.leave(),
                WalkStep::Meet(at, keyword) => self.meet(at, keyword),
                WalkStep::Branch => {
                    let extent = self.found.extent();
                    let union = *self.open_unions.last().expect("an open union");
                    self.found.unions[union].branches.push(extent);
                }
                WalkStep::Judge => self.judge(),
            }
        }
    }

    /// `next` in order, before all that is pending.
    fn queue(&mut self, next: Vec<WalkStep<'a>>) {
        self.pending.extend(next.into_iter().rev());
    }

    fn read_node(&mut self, at: NodeAt<'a>) {
        let NodeAt { node: schema, place, document, mut under_eval, .. } = at;
        if !schema.is_object() {
            return;
        }
        count_walk_steps(1);
        if declares_cel_region(schema) {
            self.found.regions.push(place);
        }
        let step_body = is_shared_step_body(schema);
        if step_body {
            self.found.steps.push(place);
        }
        if let Some(context) = bindings_context_of(schema) {
            self.found.contexts.push((Context { context, document }, place));
        }
        // A node's own annotation wins over whatever its `$ref` leads to. Below a runtime, accessor or
        // delegated field nothing is an eval site; below a compile one a mark of another mode still
        // carves out its own subtree. Regions and contexts are read below every annotation.
        if let Some(declared) = eval_annotation_of(schema).filter(|_| !under_eval) {
            under_eval = declared != EvalAnnotation::Compile;
            self.found.sites.push((declared, place));
        }
        // Beneath a step body only the step fragments' own annotations decide.
        if step_body {
            under_eval = false;
        }
        let at = NodeAt { under_eval, ..at };
        if let Some(reference) = schema.get("$ref").and_then(Value::as_str) {
            self.follow(reference, at);
            return;
        }
        let mut next = Vec::new();
        self.properties(at, &mut next);
        self.beyond_properties(at, &mut next);
        self.queue(next);
    }

    fn properties(&mut self, at: NodeAt<'a>, next: &mut Vec<WalkStep<'a>>) {
        for (key, node) in at.node.get("properties").and_then(Value::as_object).into_iter().flatten() {
            next.push(WalkStep::Read(NodeAt { node, place: self.places.beneath(at.place, key_step(key)), ..at }));
        }
    }

    fn beyond_properties(&mut self, at: NodeAt<'a>, next: &mut Vec<WalkStep<'a>>) {
        let schema = at.node;
        for node in map_values(schema) {
            next.push(WalkStep::Read(NodeAt { node, place: self.places.beneath(at.place, ".*".into()), ..at }));
        }
        if let Some(node) = schema.get("items").filter(|items| items.is_object()) {
            next.push(WalkStep::Read(NodeAt { node, place: self.places.beneath(at.place, "[*]".into()), ..at }));
        }
        for keyword in UNION_KEYWORDS {
            // A conjunction is not judged: every member holds at once.
            if keyword == "allOf" || at.under_eval {
                next.extend(branches_of(schema, keyword).iter().map(|node| WalkStep::Read(NodeAt { node, ..at })));
            } else if schema.get(keyword).is_some_and(Value::is_array) {
                next.push(WalkStep::Meet(at, keyword));
            }
        }
    }

    fn meet(&mut self, at: NodeAt<'a>, keyword: &'static str) {
        self.open_unions.push(self.found.unions.len());
        self.found.unions.push(JudgedUnion {
            union: at.node,
            document: at.document,
            keyword,
            shape: at.shape,
            place: at.place,
            conflicts: Vec::new(),
            branches: Vec::new(),
            depth: self.frames.len(),
            closes: usize::MAX,
            stopped: self.stopped,
            partly_read: false,
        });
        let branches = branches_of(at.node, keyword).iter().flat_map(|node| [WalkStep::Branch, WalkStep::Read(NodeAt { node, ..at })]);
        self.queue(branches.chain([WalkStep::Judge]).collect());
    }

    /// Enters the node `reference` names. One already open closes a loop: the segments between its
    /// entry and here repeat.
    fn follow(&mut self, reference: &'a str, at: NodeAt<'a>) {
        let shape = schema_reference_parts(reference).shape;
        if shape.is_some_and(self.stops) {
            self.stopped += usize::from(!at.under_eval);
            return;
        }
        let Some((node, document)) = resolve_schema_reference(reference, Some(at.document), Some(self.lookup)) else { return };
        let depth = self.frames.len();
        if let Some(depth) = self.open.enter(node, depth).copied() {
            let repeated = self.places.between(self.frames[depth].place, at.place);
            self.frames[depth].loops.insert(repeated);
            let innermost = self.frames.last_mut().expect("the frame met again is open");
            innermost.closes = innermost.closes.min(depth);
            if let Some(union) = self.open_unions.last() {
                let union = &mut self.found.unions[*union];
                union.closes = union.closes.min(depth);
            }
            return;
        }
        let remembered = shape.is_some() && !at.under_eval;
        if let Some(memo) = self.remembered.get(&(node as *const Value)).filter(|_| remembered).cloned() {
            self.open.leave(&(node as *const Value));
            self.repeat(&memo, at.place);
            return;
        }
        let place = self.places.beneath(at.place, String::new());
        let remembered = remembered.then(|| self.found.extent());
        self.frames.push(Frame { node, place, loops: IndexSet::new(), closes: usize::MAX, remembered });
        self.queue(vec![WalkStep::Read(NodeAt { node, place, document, shape: shape.or(at.shape), under_eval: at.under_eval }), WalkStep::Leave]);
    }

    fn leave(&mut self) {
        let Frame { node, place, loops, closes, remembered } = self.frames.pop().expect("an open frame");
        let depth = self.frames.len();
        self.open.leave(&(node as *const Value));
        let loops = if loops.is_empty() { String::new() } else { format!("({})*", loops.into_iter().collect::<Vec<_>>().join("|")) };
        self.places.leave(place, loops.clone());
        if closes < depth {
            let outer = self.frames.last_mut().expect("the frame the loop closed on");
            outer.closes = outer.closes.min(closes);
        } else if let Some(from) = remembered {
            self.remembered.insert(node, ShapeMemo { place, loops, from, to: self.found.extent() });
        }
    }

    /// Finds at `place` what the walk `memo` remembers found.
    fn repeat(&mut self, memo: &ShapeMemo, place: PlaceId) {
        let ShapeMemo { place: then, ref loops, from, to } = *memo;
        let entered = self.places.beneath(place, loops.clone());
        let here = |places: &mut Places, at: PlaceId| {
            let text = places.between(then, at);
            places.beneath(entered, text)
        };
        for index in from.sites..to.sites {
            let (mode, at) = self.found.sites[index].clone();
            let at = here(&mut self.places, at);
            self.found.sites.push((mode, at));
        }
        for index in from.regions..to.regions {
            let at = here(&mut self.places, self.found.regions[index]);
            self.found.regions.push(at);
        }
        for index in from.steps..to.steps {
            let at = here(&mut self.places, self.found.steps[index]);
            self.found.steps.push(at);
        }
        for index in from.contexts..to.contexts {
            let (context, at) = self.found.contexts[index];
            let at = here(&mut self.places, at);
            self.found.contexts.push((context, at));
        }
        // A union there was judged where the shape was first entered.
    }

    fn judge(&mut self) {
        let index = self.open_unions.pop().expect("an open union");
        if let Some(outer) = self.open_unions.last() {
            let closes = self.found.unions[index].closes;
            let outer = &mut self.found.unions[*outer];
            outer.closes = outer.closes.min(closes);
        }
        let JudgedUnion { union, document, keyword, place, stopped, .. } = self.found.unions[index];
        let mut moments = std::mem::take(&mut self.found.unions[index].branches);
        moments.push(self.found.extent());
        let branches: Vec<BranchSites> = moments.windows(2).map(|between| self.branch_sites(place, between[0], between[1])).collect();
        let conflicts = branch_conflicts(union, keyword, document, &branches, self.lookup, self.stops);
        let judged = &mut self.found.unions[index];
        judged.conflicts = conflicts;
        judged.partly_read = self.stopped > stopped || branches.iter().any(BranchSites::delegate);
    }

    /// What was found between two moments, each place relative to `outer`.
    fn branch_sites(&mut self, outer: PlaceId, from: Extent, to: Extent) -> BranchSites<'a> {
        let places = &mut self.places;
        BranchSites {
            sites: self.found.sites[from.sites..to.sites].iter().map(|(mode, at)| (places.between(outer, *at), mode.clone())).collect(),
            contexts: self.found.contexts[from.contexts..to.contexts].iter().map(|(context, at)| (places.between(outer, *at), *context)).collect(),
        }
    }
    /// The eval paths and scopes of all the walk found, written out.
    fn sites(mut self, root: Option<EvalAnnotation>) -> CelEvalSites {
        let mut out = CelEvalSites::default();
        match root {
            Some(EvalAnnotation::Compile) => out.compile.push(EVERYTHING.into()),
            Some(EvalAnnotation::Runtime) => out.runtime.push(EVERYTHING.into()),
            _ => {}
        }
        for (mode, place) in std::mem::take(&mut self.found.sites) {
            let path = eval_path_of(self.places.between(ROOT, place));
            match mode {
                EvalAnnotation::Compile => out.compile.push(path),
                EvalAnnotation::Runtime => out.runtime.push(path),
                EvalAnnotation::Accessor => out.accessor.push(path),
                EvalAnnotation::Delegated(environment) => out.delegated.push(DelegatedSite { path, environment }),
            }
        }
        let mut scope_of = |place: &PlaceId| format!("${}", self.places.between(ROOT, *place));
        out.regions = self.found.regions.iter().map(&mut scope_of).collect();
        out.steps = self.found.steps.iter().map(&mut scope_of).collect();
        out
    }

    /// Every conflict found, each at its union.
    fn conflicts(mut self) -> Vec<EvalModeBranchConflict<'a>> {
        let mut out = Vec::new();
        for union in std::mem::take(&mut self.found.unions).into_iter().filter(|union| !union.conflicts.is_empty()) {
            let path = eval_path_of(self.places.between(ROOT, union.place));
            out.extend(union.placed(&path));
        }
        out
    }
}

impl<'a> JudgedUnion<'a> {
    /// The union's conflicts, the union at `path`.
    fn placed(self, path: &str) -> Vec<EvalModeBranchConflict<'a>> {
        let JudgedUnion { union, document, keyword, shape, conflicts, .. } = self;
        let placed = conflicts.into_iter().map(|conflict| {
            let UnplacedConflict { branch, other, segment, place, mode, other_mode, regions } = conflict;
            EvalModeBranchConflict { path: path.to_string(), union, document, keyword, branch, other, segment, place, mode, other_mode, regions, shape }
        });
        placed.collect()
    }
}

/// What the walk found beneath one branch of a union, by place relative to it.
struct BranchSites<'a> {
    sites: Vec<(String, EvalAnnotation)>,
    contexts: Vec<(String, Context<'a>)>,
}

impl BranchSites<'_> {
    /// Whether any delegates to an environment.
    fn delegate(&self) -> bool {
        self.sites.iter().any(|(_, mode)| matches!(mode, EvalAnnotation::Delegated(_)))
    }
}

/// Each place of `found` under its first segment, the last value at a place standing.
fn by_segment<'f, T>(found: &'f [(String, T)]) -> IndexMap<&'f str, IndexMap<&'f str, &'f T>> {
    let mut out: IndexMap<&str, IndexMap<&str, &T>> = IndexMap::new();
    for (place, value) in found {
        out.entry(first_segment(place)).or_default().insert(place, value);
    }
    out
}

/// The first place beneath `segment` where two branches' values differ, the first branch's read first.
fn differing<'f, T, K: PartialEq>(
    mine: &IndexMap<&'f str, IndexMap<&'f str, &'f T>>,
    yours: &IndexMap<&'f str, IndexMap<&'f str, &'f T>>,
    segment: &str,
    key_of: &dyn Fn(&'f T) -> K,
) -> Option<&'f str> {
    let (mine, yours) = (mine.get(segment), yours.get(segment));
    let differs = |here: Option<&IndexMap<&'f str, &'f T>>, there: Option<&IndexMap<&'f str, &'f T>>| {
        let mut places = here.into_iter().flatten();
        places.find(|(place, value)| there.and_then(|there| there.get(*place)).is_none_or(|other| key_of(other) != key_of(value))).map(|(place, _)| *place)
    };
    differs(mine, yours).or_else(|| differs(yours, mine))
}

/// The conflicts between a union's branches: a site at the union's own path with another mode (or none)
/// in another branch, and a property two branches declare whose sites at and beneath it differ — an
/// eval site, or an `x-telo-context` region, which is an eval meaning too. Once per property.
fn branch_conflicts<'a>(
    union: &'a Value,
    keyword: &str,
    document: &'a Value,
    branches: &[BranchSites<'a>],
    lookup: &NamedShapeLookup<'_, 'a>,
    stops: &dyn Fn(&str) -> bool,
) -> Vec<UnplacedConflict> {
    if branches.len() < 2 || branches.iter().all(|found| found.sites.is_empty() && found.contexts.is_empty()) {
        return Vec::new();
    }
    let sites: Vec<_> = branches.iter().map(|found| by_segment(&found.sites)).collect();
    let regions: Vec<_> = branches.iter().map(|found| by_segment(&found.contexts)).collect();
    // A region's canonical text is computed only where two branches compare it.
    let texts: std::cell::RefCell<HashMap<*const Value, Rc<str>>> = Default::default();
    let text_of = |region: &Context<'a>| -> Rc<str> {
        let known = texts.borrow().get(&(region.context as *const Value)).cloned();
        known.unwrap_or_else(|| {
            let resolve = |reference: &str| resolve_schema_reference(reference, Some(region.document), Some(lookup)).map(|(node, _)| node);
            let text: Rc<str> = canonical_json(&with_withheld_references_read(region.context, &resolve)).into();
            texts.borrow_mut().insert(region.context, text.clone());
            text
        })
    };
    let site_at = |branch: usize, segment: &str, place: &str| sites[branch].get(segment).and_then(|at| at.get(place)).map(|mode| (*mode).clone());
    let region_at = |branch: usize, segment: &str, place: &str| regions[branch].get(segment).is_some_and(|at| at.contains_key(place));
    let conflict = |i: usize, j: usize, segment: &str, place: &str| {
        let (branch, other) = if site_at(i, segment, place).is_some() && site_at(j, segment, place).is_none() { (i, j) } else { (j, i) };
        UnplacedConflict {
            branch,
            other,
            segment: segment.to_string(),
            place: place.to_string(),
            mode: site_at(branch, segment, place),
            other_mode: site_at(other, segment, place),
            regions: None,
        }
    };
    let region_conflict = |i: usize, j: usize, segment: &str, place: &str| {
        let (branch, other) = if !region_at(i, segment, place) && region_at(j, segment, place) { (j, i) } else { (i, j) };
        UnplacedConflict {
            branch,
            other,
            segment: segment.to_string(),
            place: place.to_string(),
            mode: None,
            other_mode: None,
            regions: Some((region_at(branch, segment, place), region_at(other, segment, place))),
        }
    };
    let differing_site = |i: usize, j: usize, segment: &str| differing(&sites[i], &sites[j], segment, &|mode: &EvalAnnotation| mode.clone());
    let differing_region = |i: usize, j: usize, segment: &str| differing(&regions[i], &regions[j], segment, &text_of);
    // What a branch declares is read only where the sites of two differ.
    let declared_by: Vec<std::cell::OnceCell<IndexSet<String>>> = branches.iter().map(|_| Default::default()).collect();
    let declared = |branch: usize| declared_by[branch].get_or_init(|| declared_segments(&branches_of(union, keyword)[branch], document, lookup, stops));
    // A branch with a site or a region beneath a segment declares it.
    let declares = |branch: usize, segment: &str| {
        sites[branch].contains_key(segment) || regions[branch].contains_key(segment) || declared(branch).contains(segment)
    };
    let mut conflicts = Vec::new();
    let mut judged: HashSet<&str> = HashSet::new();
    for i in 0..branches.len() {
        for j in i + 1..branches.len() {
            if !judged.contains("") {
                let own_region = |branch: usize| regions[branch].get("").and_then(|at| at.get("")).map(|region| text_of(region));
                if site_at(i, "", "") != site_at(j, "", "") {
                    conflicts.push(conflict(i, j, "", ""));
                    judged.insert("");
                } else if own_region(i) != own_region(j) {
                    conflicts.push(region_conflict(i, j, "", ""));
                    judged.insert("");
                }
            }
            let held: IndexSet<&str> = [i, j].iter().flat_map(|branch| sites[*branch].keys().chain(regions[*branch].keys())).copied().collect();
            let disagree = held.iter().any(|segment| {
                !segment.is_empty()
                    && !judged.contains(segment)
                    && (differing_site(i, j, segment).is_some() || differing_region(i, j, segment).is_some())
                    && declares(i, segment)
                    && declares(j, segment)
            });
            if !disagree {
                continue;
            }
            for segment in declared(i) {
                if judged.contains(segment.as_str()) || !declared(j).contains(segment) {
                    continue;
                }
                if let Some(place) = differing_site(i, j, segment) {
                    conflicts.push(conflict(i, j, segment, place));
                } else if let Some(place) = differing_region(i, j, segment) {
                    conflicts.push(region_conflict(i, j, segment, place));
                } else {
                    continue;
                }
                judged.insert(segment);
            }
        }
    }
    conflicts
}

/// The first segments a branch gives a value — its properties, a map's values and a list's items —
/// through references and nested unions, as the walk reads them.
fn declared_segments<'a>(branch: &'a Value, document: &'a Value, lookup: &NamedShapeLookup<'_, 'a>, stops: &dyn Fn(&str) -> bool) -> IndexSet<String> {
    let mut out = IndexSet::new();
    let mut seen: HashSet<*const Value> = HashSet::new();
    let mut pending = vec![(branch, document)];
    while let Some((node, document)) = pending.pop() {
        if !node.is_object() || !seen.insert(node) {
            continue;
        }
        count_walk_steps(1);
        if let Some(reference) = node.get("$ref").and_then(Value::as_str) {
            if !schema_reference_parts(reference).shape.is_some_and(stops) {
                pending.extend(resolve_schema_reference(reference, Some(document), Some(lookup)));
            }
            continue;
        }
        out.extend(node.get("properties").and_then(Value::as_object).into_iter().flat_map(|properties| properties.keys()).map(|key| key_step(key)));
        if map_values(node).next().is_some() {
            out.insert(".*".into());
        }
        if node.get("items").is_some_and(Value::is_object) {
            out.insert("[*]".into());
        }
        let branches: Vec<&Value> = UNION_KEYWORDS.iter().flat_map(|keyword| branches_of(node, keyword)).collect();
        pending.extend(branches.into_iter().rev().map(|node| (node, document)));
    }
    out
}

/// Every union the walk reaches whose branches give one property two eval meanings, each named shape
/// entered and each union met once — what a kernel refuses a kind for when it registers it. The
/// analysis reads [`own_union_conflicts`].
pub fn eval_mode_branch_conflicts<'a>(schema: &'a Value, lookup: &NamedShapeLookup<'_, 'a>) -> Vec<EvalModeBranchConflict<'a>> {
    let mut walk = EvalSiteWalk::new(lookup, &|_| false);
    walk.read_root(schema);
    walk.conflicts()
}

/// The conflicts of the unions of `schema`'s own document and what it reaches beside a named shape
/// (`named_shape` tells one), each union once, as Node's analysis judges each: its branches read on
/// their own, whatever holds the union. Silent for a union a branch of which names a named shape
/// beneath no eval site, or delegates to an environment.
pub(crate) fn own_union_conflicts<'a>(
    schema: &'a Value,
    lookup: &NamedShapeLookup<'_, 'a>,
    named_shape: &dyn Fn(&str) -> bool,
) -> Vec<EvalModeBranchConflict<'a>> {
    let mut walk = EvalSiteWalk::new(lookup, named_shape);
    walk.read_root(schema);
    let mut unions: IndexMap<*const Value, JudgedUnion> = IndexMap::new();
    for union in std::mem::take(&mut walk.found.unions) {
        unions.entry(union.union).or_insert(union);
    }
    let mut out = Vec::new();
    for mut union in unions.into_values() {
        let path = eval_path_of(walk.places.between(ROOT, union.place));
        // A branch leading back out of the union was read from where that leads, not from itself.
        if union.closes < union.depth {
            let mut alone = Vec::new();
            union.partly_read = false;
            for branch in branches_of(union.union, union.keyword) {
                let mut walk = EvalSiteWalk::new(lookup, named_shape);
                let before = walk.found.extent();
                walk.read(branch, union.document);
                let found = walk.branch_sites(ROOT, before, walk.found.extent());
                union.partly_read |= walk.stopped > 0 || found.delegate();
                alone.push(found);
            }
            union.conflicts = branch_conflicts(union.union, union.keyword, union.document, &alone, lookup, named_shape);
        }
        if !union.partly_read {
            out.extend(union.placed(&path));
        }
    }
    out
}

// ---------------------------------------------------------------------------------------------------
// The eval sites of a kind, and the decision over them.
// ---------------------------------------------------------------------------------------------------

/// A field whose CEL is evaluated by whoever its environment names.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DelegatedSite {
    pub path: String,
    /// The environment's name, as the kind's schema writes it.
    pub environment: String,
}

/// Every place a schema says its values are evaluated: the `x-telo-eval` paths by mode, and the scopes
/// (`$` followed by an eval path) of the regions and step bodies.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct CelEvalSites {
    pub compile: Vec<String>,
    pub runtime: Vec<String>,
    pub regions: Vec<String>,
    /// The step bodies of the shared grammar: each a boundary no enclosing site reaches into.
    pub steps: Vec<String>,
    /// The fields whose value is an accessor: named, never evaluated.
    pub accessor: Vec<String>,
    /// The fields whose CEL is evaluated by whoever their environment names.
    pub delegated: Vec<DelegatedSite>,
}

/// The eval sites `schema` declares, each named shape it reaches read through `lookup`.
pub fn cel_eval_sites<'a>(schema: &'a Value, lookup: &NamedShapeLookup<'_, 'a>) -> CelEvalSites {
    let mut walk = EvalSiteWalk::new(lookup, &|_| false);
    walk.read_root(schema);
    walk.sites(eval_annotation_of(schema))
}

/// A base-form child's own fields are compile-eval without annotation: a definition with `base:` has no
/// controller of its own, so each is read once, when the mapping is evaluated at creation. An
/// explicitly `runtime` own field still wins.
fn implicit_eval_sites(definition: &Definition) -> CelEvalSites {
    let base = definition.document().get("base").is_some_and(|base| !base.is_null());
    CelEvalSites { compile: if base { vec![EVERYTHING.into()] } else { Vec::new() }, ..Default::default() }
}

/// The union of several schemas' sites.
fn merge_cel_eval_sites(sites: impl IntoIterator<Item = CelEvalSites>) -> CelEvalSites {
    let mut out = CelEvalSites::default();
    for each in sites {
        out.compile.extend(each.compile);
        out.runtime.extend(each.runtime);
        out.regions.extend(each.regions);
        out.steps.extend(each.steps);
        out.accessor.extend(each.accessor);
        out.delegated.extend(each.delegated);
    }
    out
}

/// Every place a resource of the kind `definition` declares has its values evaluated: `schema`, the
/// sites of its effective schema, `role`, those of its role's — a role folds no schema into its kinds,
/// so a `Telo.Provider`'s implicit compile-eval is read here — and a base-form child's implicit
/// compile-eval.
pub fn kind_cel_eval_sites(definition: &Definition, schema: CelEvalSites, role: CelEvalSites) -> CelEvalSites {
    merge_cel_eval_sites([schema, role, implicit_eval_sites(definition)])
}

/// The sites in force at one place, borrowed of a kind's.
struct SitesAt<'s> {
    compile: Vec<&'s str>,
    runtime: Vec<&'s str>,
    regions: Vec<&'s str>,
    accessor: Vec<&'s str>,
    delegated: Vec<&'s str>,
}

/// What the value at `path` (`routes[0].returns[1].when`) is to evaluation: evaluated at load
/// (`compile`), evaluated per invocation (`runtime`), an accessor field's value or a part of one
/// (`accessor`), a delegated field's value or a part of one (`delegated`), or none for a field whose
/// value is read as a literal. Decided per place, in that order; an annotated field wins over the
/// region it sits in. Inside a step body of the shared grammar ([`step_body_at`]) only the sites
/// declared beneath it count. Vectors: `analyzer/eval-mode-conformance/`.
pub fn cel_eval_mode_at(sites: &CelEvalSites, path: &str) -> Option<CelEvalMode> {
    let own = sites_at(sites, path);
    let covers = |paths: &[&str]| paths.iter().any(|eval_path| eval_path_covers(eval_path, path));
    if covers(&own.accessor) {
        Some(CelEvalMode::Accessor)
    } else if covers(&own.delegated) {
        Some(CelEvalMode::Delegated)
    } else if covers(&own.runtime) {
        Some(CelEvalMode::Runtime)
    } else if covers(&own.compile) {
        Some(CelEvalMode::Compile)
    } else {
        own.regions.iter().any(|scope| scope_match_of(path, scope).is_some()).then_some(CelEvalMode::Runtime)
    }
}

/// The sites of a place: every one, or those declared inside an item of the step body holding it.
fn sites_at<'s>(sites: &'s CelEvalSites, path: &str) -> SitesAt<'s> {
    let item = step_body_at(sites, path).map(|body| format!("{body}["));
    let inside = |scope: &str| item.as_ref().is_none_or(|item| scope_match_of(path, scope).is_some_and(|prefix| prefix.starts_with(item.as_str())));
    let field = |eval_path: &str| item.is_none() || (eval_path != EVERYTHING && inside(&scope_of_eval_path(eval_path)));
    let fields = |paths: &'s [String]| paths.iter().map(String::as_str).filter(|path| field(path)).collect();
    SitesAt {
        compile: fields(&sites.compile),
        runtime: fields(&sites.runtime),
        regions: sites.regions.iter().map(String::as_str).filter(|scope| inside(scope)).collect(),
        accessor: fields(&sites.accessor),
        delegated: sites.delegated.iter().map(|site| site.path.as_str()).filter(|path| field(path)).collect(),
    }
}

/// The step-body boundary: the concrete place (`steps[0].then`) of the innermost step body of the
/// shared grammar holding `path`, at it or beneath it. Nothing evaluated outside a step body reaches
/// into one.
pub fn step_body_at<'p>(sites: &CelEvalSites, path: &'p str) -> Option<&'p str> {
    sites.steps.iter().filter_map(|scope| scope_match_of(path, scope)).max_by_key(|prefix| prefix.len())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::schema_reference::walk_steps;
    use serde_json::json;

    fn no_shapes<'a>() -> impl Fn(&str) -> Option<&'a Value> {
        |_| None
    }

    fn mode(sites: &CelEvalSites, path: &str) -> Option<&'static str> {
        cel_eval_mode_at(sites, path).map(CelEvalMode::as_str)
    }

    #[test]
    fn names_every_depth_of_a_recursive_shape_with_one_repeated_group() {
        let field = json!({ "type": "object", "properties": {
            "selector": { "type": "string", "x-telo-eval": "compile" },
            "fields": { "type": "object", "additionalProperties": { "$ref": "#/$defs/Field" } },
        } });
        let schema = json!({ "$defs": { "Field": field }, "properties": {
            "fields": { "additionalProperties": { "$ref": "#/$defs/Field" } },
            "rows": { "items": { "properties": { "when": { "x-telo-eval": "runtime" } } } },
        } });
        let sites = cel_eval_sites(&schema, &no_shapes());
        assert_eq!((sites.compile.as_slice(), sites.runtime.as_slice()), (["fields.*(.fields.*)*.selector".to_string()].as_slice(), ["rows[*].when".to_string()].as_slice()));
        for place in ["fields.title.selector", "fields.a.fields.b.fields[\"c.d\"].selector", "fields.a.selector.deeper[0]"] {
            assert_eq!(mode(&sites, place), Some("compile"), "{place}");
        }
        for place in ["fields.a.fields.selector", "fields.selector", "fields.a.selectors", "rows[x].when", "rows[0].whenever", ""] {
            assert_eq!(mode(&sites, place), None, "{place}");
        }
    }

    #[test]
    fn a_property_the_bare_form_cannot_hold_covers_its_own_key_alone() {
        let schema = json!({ "properties": { "a.b": { "x-telo-eval": "compile" }, "(x)*": { "x-telo-eval": "runtime" }, "prénom": { "x-telo-eval": "compile" } } });
        let sites = cel_eval_sites(&schema, &no_shapes());
        assert_eq!((mode(&sites, "[\"a.b\"].c"), mode(&sites, "a.b")), (Some("compile"), None));
        assert_eq!((mode(&sites, "[\"(x)*\"]"), mode(&sites, "x")), (Some("runtime"), None));
        assert_eq!((mode(&sites, "prénom"), mode(&sites, "pr")), (Some("compile"), None));
    }

    #[test]
    fn a_mark_beneath_a_compile_field_is_a_site_and_one_beneath_a_runtime_field_is_none() {
        let leaf = json!({ "$ref": "#/$defs/Leaf", "x-telo-eval": "accessor" });
        let schema = json!({ "$defs": { "Leaf": { "x-telo-eval": "compile" } }, "properties": {
            "loaded": { "x-telo-eval": "compile", "properties": { "leaf": leaf } },
            "called": { "x-telo-eval": "runtime", "properties": { "leaf": leaf } },
        } });
        let sites = cel_eval_sites(&schema, &no_shapes());
        assert_eq!((mode(&sites, "loaded.leaf"), mode(&sites, "loaded.other")), (Some("accessor"), Some("compile")));
        assert_eq!(mode(&sites, "called.leaf"), Some("runtime"));
    }

    #[test]
    fn nothing_enclosing_a_step_body_reaches_into_it() {
        let step = json!({ "x-telo-fragment": "Step", "properties": {
            "name": {},
            "inputs": { "x-telo-eval": "runtime" },
            "then": { "items": { "$ref": "#/$defs/Step", "x-telo-fragment": "Step" } },
        } });
        let schema = json!({ "x-telo-eval": "compile", "$defs": { "Step": step }, "properties": {
            "steps": { "x-telo-context": { "properties": { "item": {} } }, "items": { "$ref": "#/$defs/Step", "x-telo-fragment": "Step" } },
        } });
        let sites = cel_eval_sites(&schema, &no_shapes());
        assert_eq!((mode(&sites, "other"), mode(&sites, "steps[0].name"), mode(&sites, "steps")), (Some("compile"), None, None));
        assert_eq!((mode(&sites, "steps[0].inputs.a"), mode(&sites, "steps[0].then[1].inputs"), mode(&sites, "steps[0].then[1].name")), (Some("runtime"), Some("runtime"), None));
        assert_eq!(step_body_at(&sites, "steps[0].then[1].name"), Some("steps[0].then"));
    }

    #[test]
    fn a_scope_is_matched_at_the_first_way_its_groups_take() {
        assert_eq!(scope_match_of("parts[2].panes[1].tabs.a.shown.left", "$.parts[*](.panes[*]|.tabs.*)*.shown"), Some("parts[2].panes[1].tabs.a.shown"));
        assert_eq!(scope_match_of("a.b.b.c", "$.a(.b)*"), Some("a.b.b"));
        assert_eq!(scope_match_of("a.b.c", "$.a(.b|)*(|.c)*"), Some("a.b.c"), "an iteration taking nothing ends the group");
        assert_eq!(scope_match_of("rows[2]x", "$.rows[*]"), None);
        assert_eq!(scope_match_of("anything", "$"), Some(""));
    }

    /// Each conflict's place beneath its union, the two branches, and the shape holding the union.
    fn conflicts<'a>(found: &[EvalModeBranchConflict<'a>]) -> Vec<(String, usize, usize, Option<&'a str>)> {
        found.iter().map(|conflict| (conflict.place.clone(), conflict.branch, conflict.other, conflict.shape)).collect()
    }

    #[test]
    fn two_branches_giving_one_property_two_meanings_conflict_once_per_property() {
        let text = |annotations: Value| json!({ "properties": { "text": annotations, "kind": {} } });
        let context = |name: &str| json!({ "x-telo-context": { "properties": { name: {} } } });
        let schema = json!({ "properties": {
            "modes": { "oneOf": [text(json!({})), text(json!({ "x-telo-eval": "accessor" })), text(json!({ "x-telo-eval": "runtime" }))] },
            "own": { "anyOf": [{ "x-telo-eval": "compile" }, {}] },
            "regions": { "oneOf": [text(context("a")), text(context("b"))] },
            "alike": { "oneOf": [text(context("a")), text(context("a")), { "properties": { "other": { "x-telo-eval": "compile" } } }] },
            "all": { "allOf": [text(json!({})), text(json!({ "x-telo-eval": "accessor" }))] },
        } });
        let found = eval_mode_branch_conflicts(&schema, &no_shapes());
        assert_eq!(
            conflicts(&found),
            [(".text".into(), 1, 0, None), (String::new(), 0, 1, None), (".text".into(), 0, 1, None)]
        );
        assert_eq!(found[2].regions, Some((true, true)));
    }

    #[test]
    fn a_kernel_reads_the_unions_a_named_shape_holds_and_the_analysis_only_the_kinds_own() {
        let shape = json!({ "oneOf": [{ "properties": { "text": { "x-telo-eval": "accessor" } } }, { "properties": { "text": {} } }] });
        let schema = json!({ "properties": {
            "held": { "$ref": "telo:Acme/Node" },
            "branches": { "oneOf": [{ "$ref": "telo:Acme/Node" }, { "properties": { "text": { "x-telo-eval": "compile" } } }] },
        } });
        let lookup = |id: &str| (id == "telo:Acme/Node").then_some(&shape);
        assert_eq!(conflicts(&eval_mode_branch_conflicts(&schema, &lookup))[0], (".text".into(), 0, 1, Some("telo:Acme/Node")));
        assert!(own_union_conflicts(&schema, &lookup, &|id| id.starts_with("telo:")).is_empty());
    }

    #[test]
    fn the_analysis_reads_a_branch_leading_back_to_what_holds_the_union_on_its_own() {
        // Entered from the node holding the union, the first branch finds nothing: it is that node.
        let node = json!({ "properties": {
            "text": { "x-telo-eval": "accessor" },
            "inner": { "oneOf": [{ "$ref": "#/$defs/Node" }, { "properties": { "text": {} } }] },
        } });
        let schema = json!({ "$defs": { "Node": node }, "properties": { "root": { "$ref": "#/$defs/Node" } } });
        assert!(eval_mode_branch_conflicts(&schema, &no_shapes()).is_empty());
        assert_eq!(conflicts(&own_union_conflicts(&schema, &no_shapes(), &|_| false)), [("(.inner)*.text".into(), 0, 1, None)]);
    }

    /// How a shape leads to the next, and the path each adds.
    type Link = (fn(Value) -> Value, &'static str);

    const LINKS: [Link; 4] = [
        (|next| next, ""),
        (|next| json!({ "allOf": [next] }), ""),
        (|next| json!({ "properties": { "next": next } }), "next."),
        (|next| json!({ "oneOf": [next, { "type": "null" }] }), ""),
    ];

    /// `links` named shapes, each leading to the next, and a kind holding the first at `v`.
    fn chain(links: usize, link: fn(Value) -> Value) -> (Value, HashMap<String, Value>) {
        let to = |next: usize| json!({ "$ref": format!("telo:Acme/S{next}") });
        let mut shapes: HashMap<String, Value> = (1..links).map(|i| (format!("telo:Acme/S{i}"), link(to(i + 1)))).collect();
        shapes.insert(format!("telo:Acme/S{links}"), json!({ "properties": { "when": { "x-telo-eval": "runtime" } } }));
        (json!({ "properties": { "v": to(1) } }), shapes)
    }

    #[test]
    fn a_long_chain_of_named_shapes_is_read_to_its_end() {
        for (link, step) in LINKS {
            let (schema, shapes) = chain(10_000, link);
            let lookup = |id: &str| shapes.get(id);
            assert_eq!(cel_eval_sites(&schema, &lookup).runtime, [format!("v.{}when", step.repeat(9_999))]);
            assert!(eval_mode_branch_conflicts(&schema, &lookup).is_empty());
        }
    }

    #[test]
    fn a_chain_costs_a_bounded_number_of_steps_for_each_link() {
        for (link, _) in LINKS {
            let costs = [250, 500, 1_000].map(|links| {
                let (schema, shapes) = chain(links, link);
                let before = walk_steps();
                cel_eval_sites(&schema, &|id: &str| shapes.get(id));
                walk_steps() - before
            });
            assert!(costs.windows(2).all(|pair| pair[1] * 2 <= pair[0] * 5), "{costs:?}");
        }
    }
}
