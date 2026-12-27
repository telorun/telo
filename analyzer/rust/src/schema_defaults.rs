//! Which schema `default:` fills a value, and with what — the one rule. A PARTIAL twin of
//! `../../nodejs/src/schema-defaults.ts`: `fill` over a whole value, `fillsAny`, the `decide`
//! seam an `if` is judged through (`schema_if_judgement.rs`), `filled` and `decodedSchemaDefault`.
//!
//! Left out, each with the part of the port that brings its reader:
//!
//! - `reaches`, what a boundary of a validation in parts writes: build-order step 3e-19;
//! - `held`, `missingAt`, a value standing at `keys` along a `path`, and the options only a
//!   forward view passes (`read`, `leaf`, `other`, `copied`): step 3d-18.
//!
//! A default fills a member the value leaves out exactly where a validation filling defaults
//! fills one: `properties`, `items` in both forms, `additionalItems`, `additionalProperties`,
//! `patternProperties`, a `dependencies` schema whose key is present, and `then` / `else` as
//! `if` passes or fails — through `$ref` and `allOf`, never inside a composite rule, and
//! beneath a member the value writes as beneath one a default filled. The parts are visited in
//! the validator's order: on one node its `$ref`, its `allOf` members, its `if`; then its own
//! members. `analyzer/schema-default-conformance/` states the rule and pins it.
//!
//! The value filled is the validator's view of one (`schema_opaque_value`), the only form that
//! holds a list position a default past it left empty. The walk keeps its work on the heap, so
//! no depth of value and no chain of references reaches the native stack. A node met again at one
//! value nothing was filled in since is not visited again. A node met again beneath
//! itself at one value closes an in-place cycle, refused where it is declared, and fills nothing; a
//! default whose own members take it again through another part descends past the value levels the
//! validator stops at ([`MAX_VALUE_LEVELS`]), which is an error, as Node's walk overflows.

use std::borrow::Cow;
use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use indexmap::map::Entry;
use indexmap::IndexMap;
use serde_json::Value;
use telorun_cel::Re2Program;
use telorun_cel_value::CelValue;
use telorun_sdk_core::manifest_path::ConcretePathKey;

use crate::ajv_runtime::{MAX_VALUE_LEVELS, NESTING_OVERFLOW};
use crate::resolved_reference::RESOLVED_REFERENCE_MARKER;
use crate::schema_compat::{resolve_ref_in, ExternalSchemaResolver};
use crate::schema_opaque_value::{schema_view, JsObject, JsValue};
use crate::schema_pattern::schema_pattern;
use crate::schema_reference::{count_walk_steps, LeadsBack, OpenNodes};
use crate::value_type_defaults::decode_plain_literal_in;

/// A schema node with the document its local references resolve against.
#[derive(Clone, Copy, Debug)]
pub struct SchemaPart<'a> {
    pub schema: &'a Value,
    pub root: &'a Value,
}

/// How an `if` decides a value: `Some(true)` fills `then`, `Some(false)` fills `else`, `None`
/// fills neither.
pub type SchemaIfVerdict = Option<bool>;

/// How the `if` a part is decides the value it stands over, judged by a validation that fills
/// nothing.
pub type DecideIf<'o, 'a> = dyn Fn(SchemaPart<'a>, &JsValue) -> SchemaIfVerdict + 'o;

/// Told each default filled, with the keys of the member it fills.
pub type FilledListener<'o, 'a> = dyn Fn(Vec<ConcretePathKey>, SchemaPart<'a>) + 'o;

pub struct SchemaDefaultsOptions<'o, 's, 'a> {
    pub external: Option<&'o ExternalSchemaResolver<'s>>,
    /// Which defaults are filled; every one when absent.
    pub admits: Option<&'o dyn Fn(SchemaPart<'a>) -> bool>,
    /// Absent: an `if` written as a schema decides nothing, so neither branch fills.
    pub decide: Option<&'o DecideIf<'o, 'a>>,
    pub filled: Option<&'o FilledListener<'o, 'a>>,
}

impl Default for SchemaDefaultsOptions<'_, '_, '_> {
    fn default() -> Self {
        Self { external: None, admits: None, decide: None, filled: None }
    }
}

/// Whether a schema node leads to a marked one, answered once per node however many of the nodes
/// leading to it are asked about.
#[derive(Default)]
pub(crate) struct LeadsToMarked {
    answers: RefCell<HashMap<*const Value, bool>>,
}

impl LeadsToMarked {
    /// The answer for `start`; `read` says whether a node is itself marked, and adds the nodes it
    /// leads to where it is not.
    pub(crate) fn answer<'a>(&self, start: SchemaPart<'a>, mut read: impl FnMut(SchemaPart<'a>, &mut Vec<SchemaPart<'a>>) -> bool) -> bool {
        if let Some(known) = self.answers.borrow().get(&(start.schema as *const Value)) {
            return *known;
        }
        // Every node reached and not answered yet, with those leading to it.
        let mut reached: IndexMap<*const Value, Vec<usize>> = IndexMap::from([(start.schema as *const Value, Vec::new())]);
        let mut pending = vec![(0, start)];
        let mut marked: Vec<usize> = Vec::new();
        let mut children = Vec::new();
        while let Some((at, part)) = pending.pop() {
            count_walk_steps(1);
            if read(part, &mut children) {
                children.clear();
                marked.push(at);
                continue;
            }
            let mut leads = false;
            for child in children.drain(..) {
                if let Some(known) = self.answers.borrow().get(&(child.schema as *const Value)) {
                    leads |= *known;
                    continue;
                }
                let next = reached.len();
                let entry = reached.entry(child.schema);
                if matches!(entry, Entry::Vacant(_)) {
                    pending.push((next, child));
                }
                entry.or_default().push(at);
            }
            marked.extend(leads.then_some(at));
        }
        let mut answers = vec![false; reached.len()];
        while let Some(at) = marked.pop() {
            count_walk_steps(1);
            if !std::mem::replace(&mut answers[at], true) {
                marked.extend(&reached[at]);
            }
        }
        let answer = answers[0];
        self.answers.borrow_mut().extend(reached.into_keys().zip(answers));
        answer
    }
}

/// The reader of one schema's defaults.
pub struct SchemaDefaults<'o, 's, 'a> {
    top: SchemaPart<'a>,
    options: SchemaDefaultsOptions<'o, 's, 'a>,
    /// Whether filling beneath a node can write a default.
    beneath: LeadsToMarked,
    /// Whether filling a value against a node comes back to it over the same value.
    in_place: LeadsBack,
    matchers: RefCell<HashMap<&'a str, Arc<Re2Program>>>,
}

/// A schema `default:` read as its literal is: what is written, its plain-encoded literals
/// decoded against the node declaring it.
pub fn decoded_schema_default(node: &Value, external: Option<&ExternalSchemaResolver<'_>>, root: &Value) -> CelValue {
    decode_plain_literal_in(node.get("default").unwrap_or(&Value::Null), node, root, external)
}

/// `value` as a resource is created with it, as the validator views it: every default of `schema`
/// it leaves out filled, or `None` where `schema` declares none a value could lack. No `if` decides
/// here, so `then` and `else` fill nothing. An error is [`SchemaDefaults::fill`]'s.
pub fn fill_creation_defaults(value: &CelValue, schema: &Value, external: Option<&ExternalSchemaResolver<'_>>) -> Result<Option<JsValue>, String> {
    let defaults = schema_defaults(schema, SchemaDefaultsOptions { external, ..Default::default() });
    if !defaults.fills_any() {
        return Ok(None);
    }
    defaults.fill(schema_view(value)).map(Some)
}

pub fn schema_defaults<'o, 's: 'a, 'a>(schema: &'a Value, options: SchemaDefaultsOptions<'o, 's, 'a>) -> SchemaDefaults<'o, 's, 'a> {
    SchemaDefaults {
        top: SchemaPart { schema, root: schema },
        options,
        beneath: LeadsToMarked::default(),
        in_place: LeadsBack::default(),
        matchers: RefCell::new(HashMap::new()),
    }
}

/// `node` as a part of `part`'s document; none for what is no schema object, a boolean schema
/// included: it describes no member and holds no default.
fn sub<'a>(node: Option<&'a Value>, part: SchemaPart<'a>) -> Option<SchemaPart<'a>> {
    node.filter(|node| node.is_object()).map(|schema| SchemaPart { schema, root: part.root })
}

/// The schema objects a name-keyed keyword of `part` holds.
fn named<'a>(part: SchemaPart<'a>, keyword: &str) -> impl Iterator<Item = (&'a str, SchemaPart<'a>)> {
    let entries = part.schema.get(keyword).and_then(Value::as_object);
    entries.into_iter().flatten().filter_map(move |(key, child)| Some((key.as_str(), sub(Some(child), part)?)))
}

fn all_of<'a>(part: SchemaPart<'a>) -> impl DoubleEndedIterator<Item = SchemaPart<'a>> {
    part.schema.get("allOf").and_then(Value::as_array).into_iter().flatten().filter_map(move |member| sub(Some(member), part))
}

/// The tuple `part` describes: a position that is no schema object says nothing.
fn tuple<'a>(part: SchemaPart<'a>) -> Option<Vec<SchemaPart<'a>>> {
    const NOTHING: &Value = &Value::Null;
    let items = part.schema.get("items").and_then(Value::as_array)?;
    Some(items.iter().map(|item| sub(Some(item), part).unwrap_or(SchemaPart { schema: NOTHING, root: part.root })).collect())
}

fn text_member<'v>(object: &'v JsObject, key: &str) -> Option<&'v str> {
    match object.get(key) {
        Some(JsValue::String(text)) => Some(text),
        _ => None,
    }
}

/// The engine and the source of a tagged value.
pub(crate) fn tagged_parts(object: &JsObject) -> Option<(&str, &str)> {
    matches!(object.get("__tagged"), Some(JsValue::Bool(true))).then_some(())?;
    Some((text_member(object, "engine")?, text_member(object, "source")?))
}

/// A value nothing is filled beneath: an expression, a reference, an embed.
fn is_leaf(object: &JsObject) -> bool {
    let reference = || {
        matches!(object.get(RESOLVED_REFERENCE_MARKER), Some(JsValue::Bool(true)))
            && ["kind", "name"].iter().all(|key| text_member(object, key).is_some())
    };
    tagged_parts(object).is_some() || reference()
}

fn is_fillable(value: &JsValue) -> bool {
    match value {
        JsValue::Array(_) => true,
        JsValue::Object(object) => !is_leaf(object),
        _ => false,
    }
}

#[derive(Clone)]
enum Key<'a> {
    Index(usize),
    Name(Cow<'a, str>),
}

impl From<&Key<'_>> for ConcretePathKey {
    fn from(key: &Key<'_>) -> Self {
        match key {
            Key::Index(index) => ConcretePathKey::Index(*index),
            Key::Name(name) => ConcretePathKey::Key(name.to_string()),
        }
    }
}

/// What is left to do over one value, the next last.
enum Step<'a> {
    /// Fill the value against a part.
    Visit(SchemaPart<'a>),
    /// The visit of a node is over.
    Leave(*const Value),
    If(SchemaPart<'a>),
    /// The node's own members, after every part of the same value above.
    Own(SchemaPart<'a>),
    /// A `dependencies` schema, applied when its key is present.
    Dependency(&'a str, SchemaPart<'a>),
    Pattern(&'a str, SchemaPart<'a>),
    Member(Key<'a>, SchemaPart<'a>),
}

/// A value being filled, taken out of its holder at `key` — none for the value itself.
struct Held<'a> {
    value: JsValue,
    key: Option<Key<'a>>,
    /// The schema whose default joined those being filled inside themselves, for this value.
    filling: Option<*const Value>,
    /// How many defaults were filled when the latest visit of each node began.
    visited: HashMap<*const Value, usize>,
    steps: Vec<Step<'a>>,
}

impl<'a> Held<'a> {
    fn new(value: JsValue, key: Option<Key<'a>>, filling: Option<*const Value>, part: SchemaPart<'a>) -> Self {
        Self { value, key, filling, visited: HashMap::new(), steps: vec![Step::Visit(part)] }
    }
}

impl<'o, 's: 'a, 'a> SchemaDefaults<'o, 's, 'a> {
    /// Whether some default could be filled anywhere.
    pub fn fills_any(&self) -> bool {
        self.fills_beneath(self.top)
    }

    /// `value` with every default filled. An error is a walk that never ends, worded as the
    /// validator's own, or a `patternProperties` pattern RE2 refuses.
    pub fn fill(&self, value: JsValue) -> Result<JsValue, String> {
        if !is_fillable(&value) || !self.fills_beneath(self.top) {
            return Ok(value);
        }
        // Defaults being filled inside their own default, which never ends.
        let mut filling: HashSet<*const Value> = HashSet::new();
        // Each node a value is being visited against, with how deep that value is held.
        let mut open: OpenNodes<(*const Value, usize)> = OpenNodes::new();
        let mut changes = 0;
        let mut holders = vec![Held::new(value, None, None, self.top)];
        loop {
            let nested = holders.len();
            let held = holders.last_mut().expect("the value being filled");
            let Some(step) = held.steps.pop() else {
                let done = holders.pop().expect("the value being filled");
                if let Some(schema) = done.filling {
                    filling.remove(&schema);
                }
                let Some(holder) = holders.last_mut() else { return Ok(done.value) };
                *member_mut(&mut holder.value, done.key.as_ref().expect("a member's key")).expect("the member it was taken from") = done.value;
                continue;
            };
            match step {
                Step::Visit(part) => {
                    count_walk_steps(1);
                    if !is_fillable(&held.value) || !self.fills_beneath(part) {
                        continue;
                    }
                    let nothing_left = held.visited.insert(part.schema, changes) == Some(changes) && !self.leads_back(part);
                    if !nothing_left && open.enter((part.schema, nested), ()).is_none() {
                        self.visit(held, part);
                    }
                }
                Step::Leave(node) => open.leave(&(node, nested)),
                Step::If(part) => {
                    let verdict = match part.schema.get("if") {
                        Some(Value::Bool(condition)) => Some(*condition),
                        condition => sub(condition, part).zip(self.options.decide).and_then(|(condition, decide)| decide(condition, &held.value)),
                    };
                    let branch = verdict.and_then(|passes| sub(part.schema.get(if passes { "then" } else { "else" }), part));
                    held.steps.extend(branch.map(Step::Visit));
                }
                Step::Own(part) => {
                    let assigned = self.own_members(held, part, &filling)?;
                    changes += assigned.len();
                    if let Some(filled) = self.options.filled {
                        let at: Vec<ConcretePathKey> = holders.iter().filter_map(|holder| holder.key.as_ref()).map(Into::into).collect();
                        for (key, child) in assigned {
                            filled(at.iter().cloned().chain([(&key).into()]).collect(), child);
                        }
                    }
                }
                Step::Dependency(key, part) => {
                    if held.value.has_member(key) {
                        held.steps.push(Step::Visit(part));
                    }
                }
                Step::Pattern(pattern, child) => {
                    let pattern = self.matcher(pattern)?;
                    let keys = own_keys(&held.value);
                    held.steps.extend(keys.into_iter().rev().filter(|key| pattern.is_match(key)).map(|key| Step::Member(Key::Name(Cow::Owned(key.to_string())), child)));
                }
                Step::Member(key, child) => {
                    let Some(member) = member_mut(&mut held.value, &key) else { continue };
                    if !is_fillable(member) || !self.fills_beneath(child) {
                        continue;
                    }
                    if nested > MAX_VALUE_LEVELS {
                        return Err(NESTING_OVERFLOW.to_string());
                    }
                    let value = std::mem::replace(member, JsValue::Undefined);
                    let default = (self.fills_here(child) && filling.insert(child.schema)).then_some(child.schema as *const Value);
                    holders.push(Held::new(value, Some(key), default, child));
                }
            }
        }
    }

    fn visit(&self, held: &mut Held<'a>, part: SchemaPart<'a>) {
        held.steps.push(Step::Leave(part.schema));
        held.steps.push(Step::Own(part));
        if ["then", "else"].iter().any(|branch| part.schema.get(branch).is_some_and(Value::is_object)) {
            held.steps.push(Step::If(part));
        }
        held.steps.extend(all_of(part).rev().map(Step::Visit));
        held.steps.extend(self.referenced(part).map(Step::Visit));
    }

    /// The node's own defaults written — each answered with the member it fills — and what is
    /// beneath its members left to do.
    fn own_members(&self, held: &mut Held<'a>, part: SchemaPart<'a>, filling: &HashSet<*const Value>) -> Result<Vec<(Key<'a>, SchemaPart<'a>)>, String> {
        let mut assigned = Vec::new();
        let assigns = |child: SchemaPart<'a>| self.fills_here(child) && !filling.contains(&(child.schema as *const Value));
        let read = |child: SchemaPart<'a>| schema_view(&decoded_schema_default(child.schema, self.options.external, child.root));
        let mut next: Vec<Step<'a>> = Vec::new();
        if let JsValue::Array(items) = &mut held.value {
            match tuple(part) {
                Some(positions) => {
                    for (i, position) in positions.iter().enumerate() {
                        if assigns(*position) && matches!(items.get(i), None | Some(JsValue::Undefined)) {
                            if items.len() <= i {
                                items.resize_with(i + 1, || JsValue::Undefined);
                            }
                            items[i] = read(*position);
                            assigned.push((Key::Index(i), *position));
                        }
                    }
                    if let Some(additional) = sub(part.schema.get("additionalItems"), part) {
                        next.extend((positions.len()..items.len()).map(|i| Step::Member(Key::Index(i), additional)));
                    }
                    next.extend(positions.into_iter().take(items.len()).enumerate().map(|(i, position)| Step::Member(Key::Index(i), position)));
                }
                None => {
                    if let Some(each) = sub(part.schema.get("items"), part) {
                        next.extend((0..items.len()).map(|i| Step::Member(Key::Index(i), each)));
                    }
                }
            }
        } else {
            for (key, child) in named(part, "properties") {
                if assigns(child) && !held.value.has_member(key) {
                    if let Some(own) = held.value.own_members_mut() {
                        own.insert(key, read(child));
                        assigned.push((Key::Name(Cow::Borrowed(key)), child));
                    }
                }
            }
            if let Some(additional) = sub(part.schema.get("additionalProperties"), part) {
                for key in own_keys(&held.value) {
                    if self.is_additional(part, &key)? {
                        next.push(Step::Member(Key::Name(Cow::Owned(key.to_string())), additional));
                    }
                }
            }
            next.extend(named(part, "dependencies").map(|(key, dependency)| Step::Dependency(key, dependency)));
            next.extend(named(part, "properties").map(|(key, child)| Step::Member(Key::Name(Cow::Borrowed(key)), child)));
            next.extend(named(part, "patternProperties").map(|(pattern, child)| Step::Pattern(pattern, child)));
        }
        held.steps.extend(next.into_iter().rev());
        Ok(assigned)
    }

    fn fills_here(&self, part: SchemaPart<'a>) -> bool {
        part.schema.get("default").is_some() && self.options.admits.is_none_or(|admits| admits(part))
    }

    fn referenced(&self, part: SchemaPart<'a>) -> Option<SchemaPart<'a>> {
        part.schema.get("$ref").and_then(Value::as_str)?;
        let (schema, root) = resolve_ref_in(part.schema, part.root, self.options.external);
        (!std::ptr::eq(schema, part.schema)).then_some(SchemaPart { schema, root })
    }

    fn matcher(&self, pattern: &'a str) -> Result<Arc<Re2Program>, String> {
        if let Some(known) = self.matchers.borrow().get(pattern) {
            return Ok(known.clone());
        }
        let compiled = schema_pattern(pattern, "u")?;
        self.matchers.borrow_mut().insert(pattern, compiled.clone());
        Ok(compiled)
    }

    /// Whether `additionalProperties` reaches `key` of an object `part` describes.
    fn is_additional(&self, part: SchemaPart<'a>, key: &str) -> Result<bool, String> {
        if part.schema.get("properties").and_then(Value::as_object).is_some_and(|properties| properties.contains_key(key)) {
            return Ok(false);
        }
        for (pattern, _) in named(part, "patternProperties") {
            if self.matcher(pattern)?.is_match(key) {
                return Ok(false);
            }
        }
        Ok(true)
    }

    fn fills_beneath(&self, start: SchemaPart<'a>) -> bool {
        self.beneath.answer(start, |part, next| {
            // The parts describing a member of the value …
            let singles = ["additionalProperties", "additionalItems", "items"].iter().filter_map(|keyword| sub(part.schema.get(keyword), part));
            let members = named(part, "properties").chain(named(part, "patternProperties")).map(|(_, member)| member);
            next.extend(members.chain(singles).chain(tuple(part).into_iter().flatten()));
            if next.iter().any(|member| self.fills_here(*member)) {
                return true;
            }
            // … and those describing the same value.
            self.same_value(part, next);
            false
        })
    }

    /// The parts describing the value `part` does, whatever that value is.
    fn same_value(&self, part: SchemaPart<'a>, next: &mut Vec<SchemaPart<'a>>) {
        next.extend(self.referenced(part));
        next.extend(all_of(part));
        if part.schema.get("if").is_some() {
            next.extend(["then", "else"].iter().filter_map(|branch| sub(part.schema.get(branch), part)));
        }
        next.extend(named(part, "dependencies").map(|(_, dependency)| dependency));
    }

    fn leads_back(&self, start: SchemaPart<'a>) -> bool {
        self.in_place.answer(start, |part| part.schema as *const Value, |part, next| self.same_value(part, next))
    }
}

/// The member a value itself holds at `key`; none where it holds nothing.
fn member_mut<'v>(value: &'v mut JsValue, key: &Key<'_>) -> Option<&'v mut JsValue> {
    match (value, key) {
        (JsValue::Array(items), Key::Index(i)) => items.get_mut(*i),
        (JsValue::Object(object), Key::Name(name)) => object.get_mut(name),
        _ => None,
    }
}

fn own_keys(value: &JsValue) -> Vec<Arc<str>> {
    match value {
        JsValue::Object(object) => object.keys(),
        _ => Vec::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::schema_opaque_value::value_of_view;
    use crate::schema_validation::cel_value_of;
    use serde_json::json;

    fn filled(schema: &Value, value: &Value) -> Result<CelValue, String> {
        let options = SchemaDefaultsOptions::default();
        schema_defaults(schema, options).fill(schema_view(&cel_value_of(value))).map(|filled| value_of_view(&filled, true))
    }

    #[test]
    fn fills_nothing_beneath_a_reference_or_an_embed() {
        let holder = json!({ "type": "object", "properties": { "size": { "default": 1 } } });
        let schema = json!({ "properties": { "store": holder, "file": holder } });
        let value = json!({
            "store": { "__ref": true, "kind": "Acme.Store", "name": "store" },
            "file": telo_templating::make_tagged_sentinel("module-path", "./a")
        });
        assert!(filled(&schema, &value) == Ok(cel_value_of(&value)));
    }

    /// A schema recursing in place is refused where it is declared, so its walk ends; a default
    /// recreating itself is no such cycle, and Node's walk over it overflows its stack.
    #[test]
    fn a_walk_that_never_ends_is_an_error() {
        let in_place = json!({ "allOf": [{ "$ref": "#" }], "properties": { "a": { "default": "x" } } });
        assert!(filled(&in_place, &json!({})) == Ok(cel_value_of(&json!({ "a": "x" }))));
        let regrown = json!({ "allOf": [{ "properties": { "a": { "default": {} } } }, { "properties": { "a": { "$ref": "#" } } }] });
        assert!(filled(&regrown, &json!({})) == Err(NESTING_OVERFLOW.to_string()));
    }

    #[test]
    fn a_created_value_decides_no_branch_and_leaves_a_skipped_position_empty() {
        let branches = json!({
            "if": { "required": ["a"] },
            "then": { "properties": { "a": { "default": 1 } } },
            "else": { "properties": { "b": { "default": 2 } } },
            "properties": { "list": { "default": [], "items": [{}, { "default": "x" }] } }
        });
        let created = fill_creation_defaults(&cel_value_of(&json!({})), &branches, None).expect("the walk ends").expect("a default");
        assert!(value_of_view(&created, true) == cel_value_of(&json!({ "list": [null, "x"] })));
        let JsValue::Object(object) = &created else { panic!("an object") };
        let Some(JsValue::Array(list)) = object.get("list") else { panic!("the filled list") };
        assert!(matches!(list[0], JsValue::Undefined));
    }
}
