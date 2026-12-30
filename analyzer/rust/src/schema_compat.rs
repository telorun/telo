//! The schema readers a walk over a value shares: union branches, reference
//! resolution and the properties an object node declares; and the stand-in for a value
//! only known at runtime ([`cel_placeholder_for_schema`], [`substitute_cel_fields`]).
//! Mirrors those readers in `../../nodejs/src/schema-compat.ts`; the compatibility check
//! itself has no Rust counterpart yet (3d-15).

use std::borrow::Cow;
use std::cell::OnceCell;
use std::collections::{HashMap, HashSet};

use serde_json::{Map, Value};

use telo_templating::ref_sentinel_source;
use telorun_cel_value::{CelList, CelRecord, CelValue};
use telorun_sdk_core::plain_encoding::reads_text;
use telorun_sdk_core::value_type::{host_anchor_of, value_type_of, value_type_placeholder, ValueType, MAX_EXACT_INTEGER};

use crate::members_value_slot::{
    compose_stood_in, composed_value, member_forbidden, member_slot_schema, member_slot_schemas, members_slot_of, plain_json, stand_in_members,
};
use crate::migrations::r#match::deep_equals;
use crate::schema_opaque_value::not_known_yet;
use crate::schema_pattern::schema_pattern;
use crate::schema_reference::{count_walk_steps, resolve_schema_reference, LeadsBack, OpenNodes, PathId, SharedPaths};
use crate::stand_in_findings::{read_stand_in, StandIn, StandInClass, StandInReading, StandIns};
use crate::telo_format::{telo_format_named, TeloFormatEntry};
use crate::value_type_defaults::plain;

/// Looks a registered schema up by its `$id`, the part of a reference before any `#`.
pub type ExternalSchemaResolver<'s> = dyn Fn(&str) -> Option<&'s Value> + 's;

/// The branches of a union node (`anyOf`, else `oneOf`), or `None` when the node
/// is not one. `anyOf` and `oneOf` are one question here — which branches could
/// accept a value.
pub fn union_branches(schema: &Value) -> Option<Vec<&Value>> {
    let branches = schema
        .get("anyOf")
        .filter(|branches| !branches.is_null())
        .or_else(|| schema.get("oneOf"))?
        .as_array()
        .filter(|branches| !branches.is_empty())?;
    Some(branches.iter().filter(|b| b.is_object()).collect())
}

/// `schema` with its `$ref` followed, and the root the result's own `#/…`
/// references resolve against: the same root for a local reference, the
/// referenced document for an external one. A reference that resolves to nothing
/// leaves the node as it is.
pub fn resolve_ref_in<'s: 'a, 'a>(
    schema: &'a Value,
    root: &'a Value,
    external: Option<&ExternalSchemaResolver<'s>>,
) -> (&'a Value, &'a Value) {
    let Some(reference) = schema.get("$ref").and_then(Value::as_str) else {
        return (schema, root);
    };
    let lookup = |id: &str| external.and_then(|resolve| resolve(id));
    resolve_schema_reference(reference, Some(root), Some(&lookup)).unwrap_or((schema, root))
}

/// The `oneOf` / `anyOf` branch `data` is written against, when exactly one
/// fits; otherwise the union unchanged. A union beside a shared base returns the
/// base with the branch merged over it.
pub fn select_union_branch<'s: 'a, 'a>(
    schema: &'a Value,
    data: &Value,
    root: &'a Value,
    external: Option<&ExternalSchemaResolver<'s>>,
) -> Cow<'a, Value> {
    match fitting_union_branches(schema, data, root, external) {
        Some(mut fits) if fits.len() == 1 => fits.remove(0),
        _ => Cow::Borrowed(schema),
    }
}

/// Every branch `data` may be written against — each merged over the union's
/// shared base — or `None` when `schema` is not a union. A branch is dropped only
/// where the written data proves it cannot validate ([`branch_fits`]): its `type`
/// excludes the data's kind, a `required` key is absent, or a `const` / `enum` pin
/// refuses a literal. Where every branch a text or number fits is a value type
/// with a plain encoding, the value is the type of the one whose encoding reads it
/// ([`encoded_reading`]).
pub fn fitting_union_branches<'s: 'a, 'a>(
    schema: &'a Value,
    data: &Value,
    root: &'a Value,
    external: Option<&ExternalSchemaResolver<'s>>,
) -> Option<Vec<Cow<'a, Value>>> {
    fitting_union_branches_with(schema, data, root, external, &mut ScalarFits::default())
}

/// What the nodes `data`, no object, was held to answered, for every union it is held to.
pub(crate) type ScalarFits = InPlaceAnswers;

/// [`fitting_union_branches`] of one `data` held to several unions, `fits` its own.
pub(crate) fn fitting_union_branches_with<'s: 'a, 'a>(
    schema: &'a Value,
    data: &Value,
    root: &'a Value,
    external: Option<&ExternalSchemaResolver<'s>>,
    fits: &mut ScalarFits,
) -> Option<Vec<Cow<'a, Value>>> {
    let union_key = if schema.get("oneOf").is_some() { "oneOf" } else { "anyOf" };
    let branches = schema.get(union_key)?.as_array().filter(|b| !b.is_empty())?;
    let kind = match data {
        Value::Array(_) => "array",
        Value::Null => "null",
        Value::Object(_) => "object",
        Value::String(_) => "string",
        Value::Number(_) => "number",
        Value::Bool(_) => "boolean",
    };
    let shared = schema.get("properties").filter(|properties| properties.is_object()).map(|properties| Declared { properties, root });
    let fits: Vec<&'a Value> = branches
        .iter()
        .map(|branch| resolve_ref_in(branch, root, external))
        .filter(|(branch, branch_root)| branch_fits(branch, branch_root, data, kind, shared, external, fits))
        .map(|(branch, _)| branch)
        .collect();
    let fits = match encoded_reading(&fits, data) {
        Some(read) => vec![read],
        None => fits,
    };
    if schema.get("type").is_none() && schema.get("properties").is_none() {
        return Some(fits.into_iter().map(Cow::Borrowed).collect());
    }
    let mut base = schema.as_object().cloned().unwrap_or_default();
    base.remove(union_key);
    Some(fits.into_iter().map(|branch| Cow::Owned(merged_over(&base, branch))).collect())
}

/// The `properties` a branch inherits, in the document they were written in.
#[derive(Clone, Copy)]
struct Declared<'a> {
    properties: &'a Value,
    root: &'a Value,
}

/// Whether `branch` may validate `data`, judged from the written data alone: its
/// `type`, its `required` keys, and every `const` / `enum` pin it carries over a
/// literal scalar — its own for a scalar, a member's for an object member, both
/// read through the inherited `shared` properties and the branch's `allOf` parts.
/// A branch that is itself a union fits when one of its branches does.
fn branch_fits<'s: 'a, 'a>(
    branch: &'a Value,
    root: &'a Value,
    data: &Value,
    kind: &str,
    shared: Option<Declared<'a>>,
    external: Option<&ExternalSchemaResolver<'s>>,
    scalars: &mut ScalarFits,
) -> bool {
    let of_kind = |branch: &Value| match branch.get("type") {
        Some(Value::Array(types)) => {
            let mut types = types.iter().filter_map(Value::as_str).peekable();
            types.peek().is_none() || types.any(|each| each == kind)
        }
        Some(Value::String(declared)) => declared == kind,
        _ => true,
    };
    let Value::Object(members) = data else {
        return admitted_in_place(branch, root, external, scalars, &mut |branch, _| of_kind(branch) && (kind == "array" || !pin_refuses(branch, data)));
    };
    let literals: Vec<(&String, &Value)> = members.iter().filter(|(_, value)| is_literal_scalar(value)).collect();
    let mut refused: HashMap<(*const Value, usize), bool> = HashMap::new();
    let mut refuses = |(member, member_root): (&'a Value, &'a Value), i: usize| {
        *refused.entry((member, i)).or_insert_with(|| literal_refused(member, member_root, literals[i].1, external))
    };
    let declared = |properties: &'a Value, key: &str| properties.get(key).filter(|member| member.is_object());
    let own = |node: &'a Value, key: &str| node.get("properties").and_then(|properties| declared(properties, key));
    // A node's own declaration of a member replaces an inherited one. A node is asked only once every
    // one above it admitted the literals, so of what is inherited only `shared` is left to hold.
    for (i, (key, _)) in literals.iter().enumerate() {
        let inherited = shared.and_then(|shared| Some((declared(shared.properties, key)?, shared.root)));
        if own(branch, key).is_none() && inherited.is_some_and(|member| refuses(member, i)) {
            return false;
        }
    }
    admitted_in_place(branch, root, external, &mut InPlaceAnswers::default(), &mut |node, root| {
        let mut required = node.get("required").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str);
        of_kind(node)
            && required.all(|key| members.contains_key(key))
            && !literals.iter().enumerate().any(|(i, (key, _))| own(node, key).is_some_and(|member| refuses((member, root), i)))
    })
}

/// A node admitted so far, waiting on a member or a branch.
struct Waiting<'a> {
    node: &'a Value,
    root: &'a Value,
    members: std::slice::Iter<'a, Value>,
    /// Its union's branches, where it has one.
    branches: Option<std::slice::Iter<'a, Value>>,
    /// Whether its members are all admitted, its union left.
    in_union: bool,
}

impl<'a> Waiting<'a> {
    /// The next node to ask about, or the answer where nothing is left.
    fn next<'s: 'a>(&mut self, external: Option<&ExternalSchemaResolver<'s>>) -> Result<(&'a Value, &'a Value), bool> {
        if !self.in_union {
            if let Some(member) = self.members.find(|member| member.is_object()) {
                return Ok(resolve_ref_in(member, self.root, external));
            }
            self.in_union = true;
        }
        let Some(branches) = &mut self.branches else { return Err(true) };
        match branches.next() {
            None => Err(false),
            Some(branch) if !branch.is_object() => Err(true),
            Some(branch) => Ok(resolve_ref_in(branch, self.root, external)),
        }
    }
}

/// The `allOf` members and the union branches of `node`, each read through its reference.
fn in_place_parts<'s: 'a, 'a>(
    (node, root): (&'a Value, &'a Value),
    external: Option<&ExternalSchemaResolver<'s>>,
    out: &mut Vec<(&'a Value, &'a Value)>,
) {
    let members = node.get("allOf").and_then(Value::as_array).into_iter().flatten();
    let branches = nested_union(node).into_iter().flatten();
    out.extend(members.chain(branches).filter(|part| part.is_object()).map(|part| resolve_ref_in(part, root, external)));
}

/// The branches of the union `node` is, where it has any.
fn nested_union(node: &Value) -> Option<&Vec<Value>> {
    let branches = node.get("oneOf").filter(|union| !union.is_null()).or_else(|| node.get("anyOf"));
    branches.and_then(Value::as_array).filter(|branches| !branches.is_empty())
}

/// A node, told from the same one read in another document.
type PlacedNode = (*const Value, *const Value);

/// Whether one value was admitted by each node asked about so far.
#[derive(Default)]
pub(crate) struct InPlaceAnswers {
    answered: HashMap<PlacedNode, bool>,
    leads_back: LeadsBack<PlacedNode>,
}

/// Whether a value may be written against `node`: `judge` admits the node itself, every `allOf`
/// member is admitted and so is one branch of its union, each through its reference. A node met
/// again beneath itself is admitted rather than walked again, and the work is kept on the heap, so
/// no chain of references is too long. One that never leads back to itself answers the same however
/// it is reached, so it is asked once.
fn admitted_in_place<'s: 'a, 'a>(
    node: &'a Value,
    root: &'a Value,
    external: Option<&ExternalSchemaResolver<'s>>,
    answers: &mut InPlaceAnswers,
    judge: &mut dyn FnMut(&'a Value, &'a Value) -> bool,
) -> bool {
    let InPlaceAnswers { answered, leads_back } = answers;
    let mut open: OpenNodes<*const Value> = OpenNodes::new();
    let mut waiting: Vec<Waiting<'a>> = Vec::new();
    let mut asked = (node, root);
    loop {
        count_walk_steps(1);
        let (node, root) = asked;
        let identity = |(node, root): (&'a Value, &'a Value)| -> PlacedNode { (node, root) };
        let known = answered.get(&identity(asked)).copied();
        let known = known.filter(|_| !leads_back.answer(asked, identity, |part, out| in_place_parts(part, external, out)));
        let mut answer = known.or(Some(true));
        if known.is_none() && open.enter(node, ()).is_none() {
            if judge(node, root) {
                waiting.push(Waiting {
                    node,
                    root,
                    members: node.get("allOf").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default().iter(),
                    branches: nested_union(node).map(|branches| branches.iter()),
                    in_union: false,
                });
                answer = None;
            } else {
                open.leave(&(node as *const Value));
                answered.insert(identity(asked), false);
                answer = Some(false);
            }
        }
        asked = loop {
            let Some(at) = waiting.last_mut() else { return answer.expect("a node answered") };
            // What is left to ask of the node, or its own answer.
            let next = match answer.take() {
                Some(admitted) if admitted == at.in_union => Err(admitted),
                _ => at.next(external),
            };
            match next {
                Ok(asked) => break asked,
                Err(admitted) => {
                    open.leave(&(at.node as *const Value));
                    let done = waiting.pop().expect("the node answering");
                    answered.insert(identity((done.node, done.root)), admitted);
                    answer = Some(admitted);
                }
            }
        };
    }
}

/// A value the author wrote as a plain scalar — never an expression, a reference
/// or a decoded instance, each of which is an object here.
fn is_literal_scalar(value: &Value) -> bool {
    matches!(value, Value::Null | Value::String(_) | Value::Number(_) | Value::Bool(_))
}

/// A `const` / `enum` on `schema` itself that `literal` falls outside.
fn pin_refuses(schema: &Value, literal: &Value) -> bool {
    if let Some(constant) = schema.get("const") {
        if !same_json_scalar(constant, literal) {
            return true;
        }
    }
    match schema.get("enum") {
        Some(Value::Array(values)) => !values.iter().any(|allowed| same_json_scalar(allowed, literal)),
        _ => false,
    }
}

/// JSON Schema equality against a written scalar: a number is its value whatever
/// its spelling (`1` is `1.0`), and text never equals a boolean or a number.
fn same_json_scalar(pin: &Value, literal: &Value) -> bool {
    match (pin, literal) {
        (Value::Number(a), Value::Number(b)) => match (a.as_i64(), b.as_i64(), a.as_u64(), b.as_u64()) {
            (Some(x), Some(y), _, _) => x == y,
            (_, _, Some(x), Some(y)) => x == y,
            _ => a.as_f64() == b.as_f64(),
        },
        _ => pin == literal,
    }
}

/// Whether the member schema refuses the literal it was written with: a pin it
/// falls outside, read through `$ref`, through a union none of whose branches
/// admits it and through an `allOf` part that refuses it. Nothing else — a
/// member's `type` may be read through a plain encoding, which its own walk
/// decides.
fn literal_refused<'s: 'a, 'a>(written: &'a Value, root: &'a Value, literal: &Value, external: Option<&ExternalSchemaResolver<'s>>) -> bool {
    let (schema, at) = resolve_ref_in(written, root, external);
    !admitted_in_place(schema, at, external, &mut InPlaceAnswers::default(), &mut |node, _| !pin_refuses(node, literal))
}

/// The one branch whose plain encoding reads `data`, where every fitting branch is
/// a value type with one; `None` otherwise. A branch of any other shape reads text
/// as itself, so a union holding one is never narrowed by encoding.
fn encoded_reading<'a>(fits: &[&'a Value], data: &Value) -> Option<&'a Value> {
    if fits.len() < 2 || !(data.is_string() || data.is_number()) {
        return None;
    }
    let encodings: Vec<(&'a Value, &'static ValueType)> = fits
        .iter()
        .map(|branch| value_type_of(branch).filter(|entry| entry.encoding.is_some()).map(|entry| (*branch, entry)))
        .collect::<Option<_>>()?;
    let reading: Vec<&'a Value> = encodings
        .into_iter()
        .filter(|(_, entry)| {
            let encoding = entry.encoding.as_deref().unwrap_or_default();
            match data {
                Value::String(text) => reads_text(encoding, text),
                Value::Number(number) => match (number.as_i64(), entry.integer_unit.as_deref()) {
                    (Some(n), Some(unit)) if n.abs() <= MAX_EXACT_INTEGER => {
                        reads_text(encoding, &format!("{n}{unit}"))
                    }
                    _ => false,
                },
                _ => false,
            }
        })
        .map(|(branch, _)| branch)
        .collect();
    (reading.len() == 1).then(|| reading[0])
}

/// A discriminated union over a shared base: the base with the branch's own keys
/// over it, their `properties` and `required` combined.
fn merged_over(base: &Map<String, Value>, branch: &Value) -> Value {
    let mut out = base.clone();
    let own = branch.as_object().cloned().unwrap_or_default();
    let mut properties = base.get("properties").and_then(Value::as_object).cloned().unwrap_or_default();
    if let Some(branch_properties) = own.get("properties").and_then(Value::as_object) {
        properties.extend(branch_properties.clone());
    }
    let mut required: Vec<Value> = Vec::new();
    for list in [base.get("required"), own.get("required")] {
        for key in list.and_then(Value::as_array).into_iter().flatten() {
            if !required.contains(key) {
                required.push(key.clone());
            }
        }
    }
    out.extend(own);
    out.insert("properties".into(), Value::Object(properties));
    if required.is_empty() {
        out.remove("required");
    } else {
        out.insert("required".into(), Value::Array(required));
    }
    Value::Object(out)
}

/// The property schemas an object node declares: its own `properties`, each
/// intersected with what an `allOf` branch says of it, then whatever a
/// `oneOf` / `anyOf` branch alone contributes.
pub fn collect_properties(schema: &Value) -> Map<String, Value> {
    let mut properties = Map::new();
    for key in property_maps(schema).flat_map(Map::keys) {
        if !properties.contains_key(key) {
            properties.extend(collected_property(schema, key).map(|property| (key.clone(), property.into_owned())));
        }
    }
    properties
}

/// The `properties` an object node declares: its own, its `allOf` members', then its branches'.
fn property_maps(schema: &Value) -> impl Iterator<Item = &Map<String, Value>> {
    let conjuncts = schema.get("allOf").and_then(Value::as_array).into_iter().flatten();
    let branches = schema.get("oneOf").or_else(|| schema.get("anyOf")).and_then(Value::as_array).into_iter().flatten();
    std::iter::once(schema).chain(conjuncts).chain(branches).filter_map(|node| node.get("properties")?.as_object())
}

/// [`collect_properties`]' answer for one `key`, copied only where an `allOf` member adds to it.
pub fn collected_property<'a>(schema: &'a Value, key: &str) -> Option<Cow<'a, Value>> {
    let declared = |node: &'a Value| node.get("properties").and_then(Value::as_object).and_then(|properties| properties.get(key));
    let mut found = declared(schema).map(Cow::Borrowed);
    for more in schema.get("allOf").and_then(Value::as_array).into_iter().flatten().filter_map(declared) {
        match (&mut found, more) {
            (None, more) => found = Some(Cow::Borrowed(more)),
            (Some(existing), Value::Object(more)) if existing.is_object() => {
                existing.to_mut().as_object_mut().expect("an object").extend(more.clone());
            }
            _ => {}
        }
    }
    let alternatives = schema.get("oneOf").or_else(|| schema.get("anyOf")).and_then(Value::as_array);
    found.or_else(|| alternatives.into_iter().flatten().find_map(declared).map(Cow::Borrowed))
}

/// The schema of a key `properties` does not declare: the first `patternProperties` entry
/// matching it, else an object `additionalProperties`.
pub fn undeclared_key_schema<'a>(schema: &'a Value, key: &str) -> Option<&'a Value> {
    let patterns = schema.get("patternProperties").and_then(Value::as_object);
    let matching = patterns.into_iter().flatten().filter(|(_, sub)| sub.is_object() || sub.is_array());
    for (pattern, sub) in matching {
        if schema_pattern(pattern, "u").is_ok_and(|pattern| pattern.is_match(key)) {
            return Some(sub);
        }
    }
    schema.get("additionalProperties").filter(|additional| additional.is_object() || additional.is_array())
}

/// A node that says nothing.
const UNDESCRIBED: Value = Value::Null;

/// The characters, items and schema nodes one placeholder is built of, at most. A schema asking for
/// more — a huge `minLength` or `minItems`, a required member doubling at each level — is stood in
/// for by a value not known yet, on which no verdict is made.
const MAX_PLACEHOLDER_PARTS: usize = 10_000;

/// A reference by what it names: a named shape by its id, a local pointer with its document.
type NamedNode<'a> = (Option<*const Value>, &'a str);

/// A node with its document.
type Place<'a> = (&'a Value, &'a Value);

type PlaceKey = (*const Value, *const Value);

fn place_key((node, root): Place<'_>) -> PlaceKey {
    (node, root)
}

/// A node being answered: itself, its document, how many references were open there and the value
/// it is asked about. One met again never ends, where Node's walk overflows.
type AskedNode = (*const Value, *const Value, usize, *const Value);

/// The nodes one walk made of others, kept until it ends, the last at the end.
#[derive(Default)]
struct Copies(OnceCell<(Value, Box<Copies>)>);

impl Copies {
    fn keep(&self, node: Value) -> (&Value, &Copies) {
        let (node, next) = self.0.get_or_init(|| (node, Box::default()));
        (node, next)
    }
}

impl Drop for Copies {
    fn drop(&mut self) {
        let mut held = self.0.take();
        while let Some((_, mut next)) = held {
            held = next.0.take();
        }
    }
}

/// An answer already given, to give again where the node is met again.
#[derive(Clone, Copy)]
struct Answered {
    admitted: bool,
    /// The references open where it was given, for a node a reference leads to.
    path: Option<PathId>,
    /// The parts it took.
    parts: usize,
}

/// What tells a fit already judged: the node, the value and whether the parts were spent before,
/// past which no `allOf` member is folded.
type FitKey = (PlaceKey, *const Value, bool);

/// One stand-in being built, or one node folded: a walk down a schema through its references, its
/// work on the heap where Node's recurses.
struct StandInWalk<'a, 's, 'e> {
    external: Option<&'e ExternalSchemaResolver<'s>>,
    copies: &'a Copies,
    /// The references followed on this descent, each with the path before it.
    followed: Vec<(NamedNode<'a>, PathId)>,
    open_references: OpenNodes<NamedNode<'a>>,
    paths: SharedPaths<NamedNode<'a>>,
    path: PathId,
    open_nodes: OpenNodes<AskedNode>,
    /// The parts built so far, over the whole placeholder.
    parts: usize,
    /// Where a chain of references ends, by each link of one longer than a link.
    ends: HashMap<PlaceKey, Place<'a>>,
    leads_back: LeadsBack,
    /// Whether a value fits a node.
    fitted: HashMap<FitKey, Answered>,
}

impl<'s: 'a, 'a, 'e> StandInWalk<'a, 's, 'e> {
    fn new(external: Option<&'e ExternalSchemaResolver<'s>>, copies: &'a Copies) -> Self {
        StandInWalk {
            external,
            copies,
            followed: Vec::new(),
            open_references: OpenNodes::new(),
            paths: SharedPaths::default(),
            path: PathId::ROOT,
            open_nodes: OpenNodes::new(),
            parts: 0,
            ends: HashMap::new(),
            leads_back: LeadsBack::default(),
            fitted: HashMap::new(),
        }
    }

    fn overspent(&self) -> bool {
        self.parts > MAX_PLACEHOLDER_PARTS
    }

    /// Counts `parts` more; whether the placeholder still keeps within [`MAX_PLACEHOLDER_PARTS`].
    fn spend(&mut self, parts: usize) -> bool {
        self.parts = self.parts.saturating_add(parts);
        !self.overspent()
    }

    /// Whether `known`, given at `node`, is what is answered there again, the parts it took spent
    /// again: the same references are open, or `node` leads back to none that is.
    fn holds_again(&mut self, node: Place<'a>, path: Option<PathId>, known: Answered) -> bool {
        let spent = self.parts.saturating_add(known.parts);
        let within = self.overspent() || spent <= MAX_PLACEHOLDER_PARTS;
        let holds = within && ((path.is_some() && path == known.path) || !self.leads_back(node));
        if holds {
            self.parts = spent;
        }
        holds
    }

    fn leads_back(&self, start: Place<'a>) -> bool {
        self.leads_back.answer(start, |(node, _)| node as *const Value, |part, out| stand_in_parts(part, self.external, out))
    }

    /// The open references, where one more than `references` led here.
    fn path_since(&self, references: usize) -> Option<PathId> {
        (self.followed.len() > references).then_some(self.path)
    }

    /// Leaves every reference followed since `references` were.
    fn leave_references(&mut self, references: usize) {
        while self.followed.len() > references {
            let (reference, path) = self.followed.pop().expect("a reference followed");
            self.open_references.leave(&reference);
            self.path = path;
        }
    }

    fn leave(&mut self, node: AskedNode) {
        self.leave_references(node.2);
        self.open_nodes.leave(&node);
    }

    /// `enterStandInNode`: `schema` with every reference it is followed. A reference already open on
    /// this descent stands in as undescribed, which is what ends a shape that contains itself.
    fn enter(&mut self, schema: &'a Value, root: &'a Value) -> Place<'a> {
        let mut at = (schema, root);
        let mut links = Vec::new();
        while let Some(reference) = at.0.get("$ref").and_then(Value::as_str) {
            count_walk_steps(1);
            // An end leading back to none of its links can meet none of them open.
            if let Some(end) = self.ends.get(&place_key(at)).copied().filter(|end| !self.leads_back(*end)) {
                at = end;
                break;
            }
            let target = resolve_ref_in(at.0, at.1, self.external);
            if std::ptr::eq(target.0, at.0) {
                break;
            }
            let named = (reference.starts_with('#').then_some(at.1 as *const Value), reference);
            if self.open_references.enter(named, ()).is_some() {
                return (&UNDESCRIBED, at.1);
            }
            self.followed.push((named, self.path));
            self.path = self.paths.extend(self.path, named);
            links.push(place_key(at));
            at = target;
        }
        if links.len() > 1 {
            self.ends.extend(links.into_iter().map(|link| (link, at)));
        }
        at
    }

    /// `foldedConstraints`: `node` with the constraints of its `allOf` members folded in, each
    /// through its reference and members of its own. A member met again says nothing more.
    fn fold(&mut self, node: &'a Value, root: &'a Value) -> FoldedConstraints<'a> {
        let mut out = FoldedConstraints::of(node, root);
        if node.get("allOf").is_none() {
            return out;
        }
        let start = self.followed.len();
        let mut folded: HashMap<PlaceKey, Answered> = HashMap::new();
        let mut waiting = vec![Folding { at: (node, root), members: conjoined_members(node), references: start, path: None, parts: self.parts }];
        while let Some(at) = waiting.last_mut() {
            let (root, references) = (at.at.1, self.followed.len());
            let Some(member) = at.members.find(|member| member.is_object()) else {
                let done = waiting.pop().expect("the node being folded");
                folded.insert(place_key(done.at), Answered { admitted: true, path: done.path, parts: self.parts - done.parts });
                self.leave_references(done.references);
                continue;
            };
            count_walk_steps(1);
            if !self.spend(1) {
                break;
            }
            let entered = self.enter(member, root);
            let path = self.path_since(references);
            if folded.get(&place_key(entered)).copied().is_some_and(|known| self.holds_again(entered, path, known)) {
                self.leave_references(references);
                continue;
            }
            out.conjoin(entered);
            waiting.push(Folding { at: entered, members: conjoined_members(entered.0), references, path, parts: self.parts });
        }
        self.leave_references(start);
        out
    }

    /// [`cel_placeholder_for_schema`], or `None` once the placeholder is too large.
    fn stand_in(&mut self, schema: &'a Value, root: &'a Value) -> Option<CelValue> {
        let mut waiting: Vec<(AskedNode, StoodIn<'a>)> = Vec::new();
        let mut asked = Some((schema, root));
        let mut answer = None;
        loop {
            if let Some((schema, root)) = asked.take() {
                count_walk_steps(1);
                let node: AskedNode = (schema, root, self.followed.len(), std::ptr::null());
                answer = match self.open_nodes.enter(node, ()) {
                    Some(()) => Some(CelValue::Null),
                    None => match self.stood_in(schema, root)? {
                        StoodIn::Value(value) => {
                            self.leave(node);
                            Some(value)
                        }
                        parts => {
                            waiting.push((node, parts));
                            None
                        }
                    },
                };
            }
            let Some((node, parts)) = waiting.last_mut() else { return answer };
            match parts.next(answer.take()) {
                Ok(part) => asked = Some(part),
                Err(value) => {
                    let node = *node;
                    waiting.pop();
                    self.leave(node);
                    answer = Some(value);
                }
            }
        }
    }

    /// What stands in at `schema`, or what it is built of; `None` once too large.
    fn stood_in(&mut self, schema: &'a Value, root: &'a Value) -> Option<StoodIn<'a>> {
        let (node, root) = self.enter(schema, root);
        let folded = self.fold(node, root);
        if !self.spend(1) {
            return None;
        }
        // An instance-typed slot is asserted statically as at dispatch, so its stand-in is one.
        if let Some(placeholder) = instance_placeholder(node) {
            return Some(StoodIn::Value(placeholder));
        }
        if host_anchor_of(node).is_some() {
            return Some(StoodIn::Value(CelValue::String("/".into())));
        }
        if let Some(format) = folded.format() {
            return Some(StoodIn::Value(CelValue::String(format.stand_in.as_str().into())));
        }
        let written_type = folded.get("type");
        // A `json` value type written without a `type:` stands in as its base.
        if let (Some(base), None, Value::Object(own)) = (value_type_of(node).and_then(|entry| entry.base.as_deref()), written_type, node) {
            let mut typed = own.clone();
            typed.insert("type".into(), base.into());
            let (typed, copies) = self.copies.keep(Value::Object(typed));
            self.copies = copies;
            return Some(StoodIn::First(vec![(typed, root)].into_iter()));
        }
        // A default stands in only when it fits what this node resolves to: a conjoined type may
        // require what it lacks.
        if let Some(default) = folded.get("default").filter(|default| self.fits(default, &folded)) {
            return Some(StoodIn::Value(plain(default)));
        }
        if let Some(first) = folded.get("enum").and_then(Value::as_array).and_then(|values| values.first()) {
            return Some(StoodIn::Value(plain(first)));
        }
        if let Some(constant) = folded.get("const") {
            return Some(StoodIn::Value(plain(constant)));
        }
        // A union with no type of its own: the first branch that yields a placeholder.
        let Some(written_type) = written_type else {
            let branches: Vec<Place<'a>> = folded.union.iter().flat_map(|(branches, root)| branches.iter().map(|branch| (*branch, *root))).collect();
            return Some(StoodIn::First(branches.into_iter()));
        };
        Some(StoodIn::Value(match written_type.as_str() {
            Some("integer" | "number") => CelValue::Double(numeric_placeholder(&folded)),
            Some("string") => {
                let length = folded.number("minLength").unwrap_or(0.0) as usize;
                self.spend(length).then(|| CelValue::String("x".repeat(length).into()))?
            }
            Some("boolean") => CelValue::Bool(false),
            Some("array") => {
                let item = folded.items.unwrap_or((&UNDESCRIBED, root));
                let length = folded.number("minItems").unwrap_or(0.0) as usize;
                return self.spend(length).then(|| StoodIn::List { item, length, held: Vec::new() });
            }
            // An object satisfying the schema's `required` list, its members filled by the same rule.
            Some("object") => {
                let member = |key: &'a str| (key, folded.member(key).filter(|(child, _)| !child.is_null()).unwrap_or((&UNDESCRIBED, root)));
                let members: Vec<_> = folded.required.iter().map(|key| member(key)).collect();
                return Some(StoodIn::Record { members: members.into_iter(), filled: None, held: CelRecord::new() });
            }
            _ => CelValue::Null,
        }))
    }

    /// `fitsStandInConstraints`: whether `value` satisfies the constraints a stand-in is built for at
    /// a folded node: its JSON type, `enum` / `const`, numeric bounds, `minLength`, `minItems` and
    /// each item, an object's required members and the members its `properties` describe, and — with
    /// no `type` — at least one union branch. Anything else is not judged, so it never refuses what
    /// a validator accepts. Each part is entered and folded as a stand-in is built from it.
    fn fits(&mut self, value: &'a Value, folded: &FoldedConstraints<'a>) -> bool {
        let mut waiting: Vec<(Option<AskedFit>, Fitting<'a>)> = vec![(None, Fitting::of(value, folded))];
        let mut answer = None;
        loop {
            let Some((_, fitting)) = waiting.last_mut() else { return answer.expect("the value judged") };
            match fitting.next(answer.take()) {
                Ok((value, part)) => answer = self.ask_fit(value, part, &mut waiting),
                Err(admitted) => {
                    if let Some((Some(asked), _)) = waiting.pop() {
                        let parts = self.parts - asked.parts;
                        self.fitted.insert(asked.key, Answered { admitted, path: asked.path, parts });
                        self.leave(asked.node);
                    }
                    answer = Some(admitted);
                }
            }
        }
    }

    /// `defaultFits`: whether `value` fits the node `schema` names, where that is known, else what
    /// is left to ask of it.
    fn ask_fit(&mut self, value: &'a Value, (schema, root): Place<'a>, waiting: &mut Vec<(Option<AskedFit>, Fitting<'a>)>) -> Option<bool> {
        count_walk_steps(1);
        let node: AskedNode = (schema, root, self.followed.len(), value);
        if self.open_nodes.enter(node, ()).is_some() {
            return Some(true);
        }
        let entered = self.enter(schema, root);
        let path = self.path_since(node.2);
        let key = (place_key(entered), value as *const Value, self.overspent());
        if let Some(known) = self.fitted.get(&key).copied().filter(|known| self.holds_again(entered, path, *known)) {
            self.leave(node);
            return Some(known.admitted);
        }
        let parts = self.parts;
        let folded = self.fold(entered.0, entered.1);
        waiting.push((Some(AskedFit { node, key, path, parts }), Fitting::of(value, &folded)));
        None
    }
}

/// The nodes a stand-in at `node` is built through: what its reference names, else its `allOf`
/// members, its union's branches, its items and its members.
fn stand_in_parts<'s: 'a, 'a>((node, root): Place<'a>, external: Option<&ExternalSchemaResolver<'s>>, out: &mut Vec<Place<'a>>) {
    let target = resolve_ref_in(node, root, external);
    if !std::ptr::eq(target.0, node) {
        out.push(target);
        return;
    }
    let lists = ["allOf", "anyOf", "oneOf"].into_iter().filter_map(|key| node.get(key)?.as_array()).flatten();
    let members = node.get("properties").and_then(Value::as_object).into_iter().flat_map(Map::values);
    out.extend(lists.chain(members).chain(node.get("items")).filter(|part| part.is_object()).map(|part| (part, root)));
}

fn conjoined_members(node: &Value) -> std::slice::Iter<'_, Value> {
    node.get("allOf").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default().iter()
}

/// A node whose `allOf` members are being folded.
struct Folding<'a> {
    at: Place<'a>,
    members: std::slice::Iter<'a, Value>,
    /// How many references were open, and how many parts spent, where it was met.
    references: usize,
    parts: usize,
    path: Option<PathId>,
}

/// What stands in at a node: a value, or what one is being built of.
enum StoodIn<'a> {
    Value(CelValue),
    /// The first of these that yields a value.
    First(std::vec::IntoIter<Place<'a>>),
    List { item: Place<'a>, length: usize, held: Vec<CelValue> },
    Record { members: std::vec::IntoIter<(&'a str, Place<'a>)>, filled: Option<&'a str>, held: CelRecord },
}

impl<'a> StoodIn<'a> {
    /// The next part to stand in, `answer` being the last one's, or the value where nothing is left.
    fn next(&mut self, answer: Option<CelValue>) -> Result<Place<'a>, CelValue> {
        match self {
            StoodIn::Value(value) => Err(std::mem::replace(value, CelValue::Null)),
            StoodIn::First(parts) => match answer {
                Some(value) if value != CelValue::Null => Err(value),
                _ => parts.next().ok_or(CelValue::Null),
            },
            StoodIn::List { item, length, held } => {
                held.extend(answer);
                if held.len() < *length {
                    return Ok(*item);
                }
                Err(CelValue::List(std::mem::take(held).into()))
            }
            StoodIn::Record { members, filled, held } => {
                if let (Some(key), Some(value)) = (filled.take(), answer) {
                    held.insert(key, value);
                }
                let Some((key, member)) = members.next() else { return Err(CelValue::Record(std::mem::take(held))) };
                *filled = Some(key);
                Ok(member)
            }
        }
    }
}

/// A node a value is asked about, and where.
struct AskedFit {
    node: AskedNode,
    key: FitKey,
    path: Option<PathId>,
    parts: usize,
}

/// What is left to ask of a value at a folded node.
struct Fitting<'a> {
    value: &'a Value,
    /// The union branches one of which must admit the value, until one does, and their document.
    branches: Option<(std::vec::IntoIter<&'a Value>, &'a Value)>,
    /// Whether the node itself admits it.
    admitted: bool,
    /// Its items or members, each with the node describing it.
    members: std::vec::IntoIter<(&'a Value, Place<'a>)>,
}

impl<'a> Fitting<'a> {
    fn of(value: &'a Value, folded: &FoldedConstraints<'a>) -> Self {
        let types: &[Value] = match folded.get("type") {
            None => &[],
            Some(Value::Array(types)) => types,
            Some(one) => std::slice::from_ref(one),
        };
        let allowed = folded.get("enum").and_then(Value::as_array);
        let refused = (!types.is_empty() && !types.iter().any(|written| is_of_json_type(value, written)))
            || allowed.is_some_and(|allowed| !allowed.iter().any(|member| deep_equals(member, value)))
            || folded.get("const").is_some_and(|constant| !deep_equals(constant, value));
        let mut fitting = Fitting { value, branches: None, admitted: !refused, members: Vec::new().into_iter() };
        if refused {
            return fitting;
        }
        fitting.branches = folded.union.as_ref().filter(|_| types.is_empty()).map(|(branches, root)| (branches.clone().into_iter(), *root));
        let (admitted, members) = match value {
            Value::Number(number) => {
                let held = number.as_f64().unwrap_or(f64::NAN);
                let within = |key: &str, holds: &dyn Fn(f64) -> bool| folded.number(key).is_none_or(holds);
                let admitted = within("minimum", &|bound| held >= bound)
                    && within("exclusiveMinimum", &|bound| held > bound)
                    && within("maximum", &|bound| held <= bound)
                    && within("exclusiveMaximum", &|bound| held < bound);
                (admitted, Vec::new())
            }
            Value::String(text) => (folded.number("minLength").is_none_or(|length| text.chars().count() as f64 >= length), Vec::new()),
            Value::Array(items) => {
                let item = folded.items.filter(|(item, _)| item.is_object());
                let members = item.map(|item| items.iter().map(|held| (held, item)).collect());
                (folded.number("minItems").is_none_or(|length| items.len() as f64 >= length), members.unwrap_or_default())
            }
            Value::Object(held) => {
                let described = |key: &str| folded.member(key).filter(|(child, _)| child.is_object() || child.is_array());
                let members = held.iter().filter_map(|(key, member)| Some((member, described(key)?))).collect();
                (folded.required.iter().all(|key| held.contains_key(*key)), members)
            }
            _ => (true, Vec::new()),
        };
        fitting.admitted = admitted;
        fitting.members = members.into_iter();
        fitting
    }

    /// The next value to ask a node about, `answer` being the last one's, or the verdict where
    /// nothing is left.
    fn next(&mut self, answer: Option<bool>) -> Result<(&'a Value, Place<'a>), bool> {
        if let Some((branches, root)) = &mut self.branches {
            if answer != Some(true) {
                return branches.next().map(|branch| (self.value, (branch, *root))).ok_or(false);
            }
            self.branches = None;
        } else if answer == Some(false) {
            return Err(false);
        }
        if !self.admitted {
            return Err(false);
        }
        self.members.next().ok_or(true)
    }
}

/// A node with the constraints a placeholder must satisfy folded in from its `allOf` branches,
/// the tightest bound winning. Each member keeps the document it was declared in.
struct FoldedConstraints<'a> {
    own: &'a Value,
    root: &'a Value,
    /// Keywords a branch adds or tightens.
    folded: Vec<(&'static str, &'a Value)>,
    /// The first items and the first union declared, each with its document.
    items: Option<Place<'a>>,
    union: Option<(Vec<&'a Value>, &'a Value)>,
    required: Vec<&'a str>,
    /// What `required` names, once a branch adds to it.
    required_names: HashSet<&'a str>,
    /// Each branch's `properties` map with its document, the first naming a member winning.
    conjoined: Vec<Declared<'a>>,
    /// The members of `conjoined`, once one is read.
    members: OnceCell<HashMap<&'a str, Place<'a>>>,
}

fn tighter(key: &str, candidate: f64, than: f64) -> bool {
    match key {
        "maximum" | "exclusiveMaximum" => candidate < than,
        _ => candidate > than,
    }
}

fn required_of(node: &Value) -> impl Iterator<Item = &str> {
    node.get("required").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str)
}

fn items_of(node: &Value) -> Option<&Value> {
    node.get("items").filter(|items| !items.is_null())
}

fn members_of(node: &Value) -> Option<&Value> {
    node.get("properties").filter(|properties| properties.is_object())
}

impl<'a> FoldedConstraints<'a> {
    /// `own` alone, no branch folded in yet.
    fn of(own: &'a Value, root: &'a Value) -> Self {
        FoldedConstraints {
            own,
            root,
            folded: Vec::new(),
            items: items_of(own).map(|items| (items, root)),
            union: union_branches(own).map(|branches| (branches, root)),
            required: required_of(own).collect(),
            required_names: HashSet::new(),
            conjoined: Vec::new(),
            members: OnceCell::new(),
        }
    }

    /// Folds `branch` itself in, after every branch before it.
    fn conjoin(&mut self, (branch, root): Place<'a>) {
        for key in ["minimum", "exclusiveMinimum", "minLength", "minItems", "maximum", "exclusiveMaximum"] {
            if let Some((value, bound)) = branch.get(key).and_then(|value| Some((value, value.as_f64()?))) {
                if self.number(key).is_none_or(|held| tighter(key, bound, held)) {
                    self.set(key, value);
                }
            }
        }
        for key in ["type", "enum", "format", "default", "const"] {
            if let (None, Some(value)) = (self.get(key), branch.get(key)) {
                self.set(key, value);
            }
        }
        // A list's items and a union's alternatives keep the document they were declared in.
        if self.items.is_none() {
            self.items = items_of(branch).map(|items| (items, root));
        }
        if self.union.is_none() {
            self.union = union_branches(branch).map(|branches| (branches, root));
        }
        for key in required_of(branch) {
            if self.required_names.is_empty() {
                self.required_names.extend(&self.required);
            }
            if self.required_names.insert(key) {
                self.required.push(key);
            }
        }
        self.conjoined.extend(members_of(branch).map(|properties| Declared { properties, root }));
    }

    fn set(&mut self, key: &'static str, value: &'a Value) {
        self.folded.retain(|(held, _)| *held != key);
        self.folded.push((key, value));
    }

    fn get(&self, key: &str) -> Option<&'a Value> {
        self.folded.iter().find(|(held, _)| *held == key).map(|(_, value)| *value).or_else(|| self.own.get(key))
    }

    fn number(&self, key: &str) -> Option<f64> {
        self.get(key)?.as_f64()
    }

    /// The member `key` declares, and its document.
    fn member(&self, key: &str) -> Option<Place<'a>> {
        if let Some(own) = members_of(self.own).and_then(|properties| properties.get(key)) {
            return Some((own, self.root));
        }
        let conjoined = self.members.get_or_init(|| {
            let mut members = HashMap::new();
            for Declared { properties, root } in &self.conjoined {
                for (key, member) in properties.as_object().into_iter().flatten() {
                    count_walk_steps(1);
                    members.entry(key.as_str()).or_insert((member, *root));
                }
            }
            members
        });
        conjoined.get(key).copied()
    }

    fn format(&self) -> Option<&'static TeloFormatEntry> {
        telo_format_named(self.get("format")?.as_str()?)
    }
}

/// A number inside the schema's declared bounds: an inclusive minimum as it is, a step past an
/// exclusive one (or, where the band has no integral step, its midpoint), the maximum end of a
/// wholly negative range, else `0`.
fn numeric_placeholder(schema: &FoldedConstraints<'_>) -> f64 {
    let maximum = schema.number("maximum");
    if let Some(minimum) = schema.number("minimum") {
        return minimum;
    }
    if let Some(exclusive) = schema.number("exclusiveMinimum") {
        let candidate = exclusive + 1.0;
        return match maximum.filter(|maximum| candidate > *maximum) {
            Some(maximum) if schema.get("type").and_then(Value::as_str) == Some("integer") => maximum,
            Some(maximum) => (exclusive + maximum) / 2.0,
            None => candidate,
        };
    }
    if let Some(maximum) = maximum.filter(|maximum| *maximum < 0.0) {
        return maximum;
    }
    schema.number("exclusiveMaximum").filter(|exclusive| *exclusive <= 0.0).map_or(0.0, |exclusive| exclusive - 1.0)
}

/// The stand-in for an expression at a slot of a type declaring members: the binding's own
/// with every member an argument binds standing in as that argument admits, so the stand-in
/// satisfies the slot's assertion as the binding's does.
fn members_placeholder(schema: &Value) -> Option<CelValue> {
    let slot = members_slot_of(schema)?;
    let base = value_type_placeholder(schema)?;
    let mut members = stand_in_members(&slot);
    for parameter in &slot.entry.parameters {
        let Some(member) = parameter.member.as_deref().filter(|_| slot.args.contains_key(&parameter.name)) else { continue };
        if member_forbidden(&slot, member) {
            members.remove(member);
            continue;
        }
        let stand_in = member_slot_schema(&slot, member).and_then(|schema| plain_json(&cel_placeholder_for_schema(&schema, None, None)));
        members.insert(member.to_string(), stand_in.unwrap_or(Value::Null));
    }
    Some(composed_value(&slot, &members).unwrap_or(base))
}

/// The stand-in a node's value type declares: one of a type with members built member by
/// member, else its binding's own — a `live` type's included, which static analysis asserts.
fn instance_placeholder(schema: &Value) -> Option<CelValue> {
    members_placeholder(schema).or_else(|| value_type_placeholder(schema))
}

/// A value the schema accepts, standing in for one only known at runtime. `root` is the document
/// the schema's own `#/…` references resolve against (the schema itself when none is given),
/// `external` reads a named shape. A node naming its shape is resolved before anything is built
/// from it, at every descent. One too large to build is [`not_known_yet`].
pub fn cel_placeholder_for_schema<'s: 'a, 'a>(
    schema: &'a Value,
    root: Option<&'a Value>,
    external: Option<&ExternalSchemaResolver<'s>>,
) -> CelValue {
    let copies = Copies::default();
    StandInWalk::new(external, &copies).stand_in(schema, root.unwrap_or(schema)).unwrap_or_else(not_known_yet)
}

fn is_of_json_type(value: &Value, written: &Value) -> bool {
    match written.as_str() {
        Some("null") => value.is_null(),
        Some("boolean") => value.is_boolean(),
        Some("string") => value.is_string(),
        Some("number") => value.is_number(),
        Some("integer") => value.as_f64().is_some_and(|number| number.fract() == 0.0),
        Some("array") => value.is_array(),
        Some("object") => value.is_object(),
        _ => true,
    }
}

/// The stand-in for a tag whose produced type is a constant of the tag, placed at `slot`: that
/// type's placeholder, so a string tag at an integer slot is still refused — except that text
/// stands in as the value type a slot admitting text holds, and as a Telo format's own stand-in,
/// since what it reads as is known only once it is produced.
pub fn produced_placeholder<'s: 'a, 'a>(
    produced: &Value,
    slot: &'a Value,
    root: Option<&'a Value>,
    external: Option<&ExternalSchemaResolver<'s>>,
) -> CelValue {
    if produced.get("type").and_then(Value::as_str) == Some("string") {
        let copies = Copies::default();
        let folded = StandInWalk::new(external, &copies).fold(slot, root.unwrap_or(slot));
        if value_type_of(folded.own).is_some_and(|entry| entry.accepts_text.is_some()) {
            if let Some(placeholder) = instance_placeholder(folded.own) {
                return placeholder;
            }
        }
        if let Some(format) = folded.format() {
            return CelValue::String(format.stand_in.as_str().into());
        }
    }
    cel_placeholder_for_schema(produced, None, None)
}

/// The tagged sentinel `value` is, as the loader wrote it, or `None` for any other value.
fn sentinel_of(value: &CelValue) -> Option<Value> {
    let CelValue::Record(record) = value else { return None };
    let (Some(CelValue::Bool(true)), Some(CelValue::String(engine)), Some(CelValue::String(source))) =
        (record.get("__tagged"), record.get("engine"), record.get("source"))
    else {
        return None;
    };
    Some(telo_templating::make_tagged_sentinel(engine, source))
}

/// What a union branch is chosen by, of `data`: its kind and, for a record, its keys and literal
/// scalar members — any other member an empty object.
fn union_view(data: &CelValue) -> Value {
    let scalar = |value: &CelValue| match value {
        CelValue::Null => Value::Null,
        CelValue::Bool(b) => Value::Bool(*b),
        CelValue::Int(i) => Value::from(*i),
        CelValue::Double(d) if d.fract() == 0.0 && d.abs() <= MAX_EXACT_INTEGER as f64 => Value::from(*d as i64),
        CelValue::Double(d) => Value::from(*d),
        CelValue::String(text) => Value::String(text.to_string()),
        CelValue::List(_) => Value::Array(Vec::new()),
        _ => Value::Object(Map::new()),
    };
    match data {
        CelValue::Record(record) => Value::Object(record.iter().map(|(key, member)| (key.to_string(), scalar(member))).collect()),
        other => scalar(other),
    }
}

/// `data` with every tagged value replaced by a stand-in of the type it will be, so a validator
/// can judge the literal fields; each stand-in is recorded in `stand_ins` by its JSON Pointer,
/// with its class and identity. `root` is the document the schema's own references resolve against
/// (the schema itself when none is given), `external` reads a named shape.
///
/// A `!ref` stays as written, an identity marker the slot's schema judges. A tag whose produced
/// type is a constant of the tag stands in as that type, any other expression as its slot asks,
/// and a tag its engine resolves now is its value. A tag its engine refuses is reported where it
/// is compiled, and stands in as an expression with no identity.
pub fn substitute_cel_fields<'s: 'a, 'a>(
    data: &CelValue,
    schema: &'a Value,
    root: Option<&'a Value>,
    external: Option<&ExternalSchemaResolver<'s>>,
    stand_ins: &mut StandIns,
) -> CelValue {
    substituted(data, schema, root.unwrap_or(schema), external, "", stand_ins)
}

/// The schema `part` holds a member `key` to: its declared property, else what it says of any other key.
fn declared_child<'a>(part: &'a Value, key: &str) -> Option<Cow<'a, Value>> {
    let declared = collected_property(part, key).filter(|child| !child.is_null());
    declared.or_else(|| undeclared_key_schema(part, key).map(Cow::Borrowed))
}

/// `conjoinedChild`: what `child_of` reads of the node `schema` for a child of `data`, with the
/// document its references resolve against: the node's own answer, else that of an `allOf` member
/// reached through a reference or a further `allOf`. `None` where no part answers.
fn conjoined_child<'s: 'a, 'a>(
    schema: &'a Value,
    root: &'a Value,
    data: &CelValue,
    external: Option<&ExternalSchemaResolver<'s>>,
    child_of: &dyn for<'b> Fn(&'b Value) -> Option<Cow<'b, Value>>,
) -> Option<(Cow<'a, Value>, &'a Value)> {
    let mut met: HashSet<*const Value> = HashSet::new();
    // The members still to read, the next one last.
    let mut left: Vec<Place<'a>> = Vec::new();
    let (mut part, mut root) = (schema, root);
    loop {
        if let Some(own) = child_of(part) {
            return Some((own, root));
        }
        met.insert(part);
        let first = left.len();
        left.extend(conjoined_members(part).filter(|member| member.is_object()).map(|member| (member, root)));
        left[first..].reverse();
        (part, root) = loop {
            let (member, root) = left.pop()?;
            let (entered, root) = resolve_ref_in(member, root, external);
            if !met.insert(entered) {
                continue;
            }
            if union_branches(entered).is_none() {
                break (entered, root);
            }
            match select_union_branch(entered, &union_view(data), root, external) {
                Cow::Borrowed(branch) => break (branch, root),
                Cow::Owned(branch) => {
                    if let Some(child) = child_of(&branch) {
                        return Some((Cow::Owned(child.into_owned()), root));
                    }
                }
            }
        };
    }
}

fn substituted<'s: 'a, 'a>(
    data: &CelValue,
    schema: &'a Value,
    base: &'a Value,
    external: Option<&ExternalSchemaResolver<'s>>,
    pointer: &str,
    stand_ins: &mut StandIns,
) -> CelValue {
    let (entered, root) = resolve_ref_in(schema, base, external);
    let selected = match entered.get("oneOf").or_else(|| entered.get("anyOf")) {
        Some(_) => select_union_branch(entered, &union_view(data), root, external),
        None => Cow::Borrowed(entered),
    };
    let resolved: &Value = &selected;
    if let Some(sentinel) = sentinel_of(data) {
        if ref_sentinel_source(&sentinel).is_some() {
            return data.clone();
        }
        return match read_stand_in(&sentinel) {
            Ok(Some(StandInReading::Value(value))) => plain(&value),
            Ok(Some(StandInReading::StandIn { stand_in, produced })) => {
                stand_ins.insert(pointer.to_string(), stand_in);
                match produced {
                    Some(produced) => produced_placeholder(&produced, resolved, Some(root), external),
                    None => cel_placeholder_for_schema(resolved, Some(root), external),
                }
            }
            Ok(None) | Err(_) => {
                stand_ins.insert(pointer.to_string(), StandIn { class: StandInClass::Computed, identity: None });
                cel_placeholder_for_schema(resolved, Some(root), external)
            }
        };
    }
    match data {
        CelValue::List(items) => {
            let items_at = conjoined_child(resolved, root, data, external, &|part| items_of(part).map(Cow::Borrowed));
            let (item, item_root) = items_at.as_ref().map_or((&UNDESCRIBED, root), |(item, root)| resolve_ref_in(item, root, external));
            let each = items.iter().enumerate();
            CelValue::List(each.map(|(i, element)| substituted(element, item, item_root, external, &format!("{pointer}/{i}"), stand_ins)).collect::<CelList>())
        }
        CelValue::Record(record) => {
            let members = members_slot_of(resolved);
            let member_schemas = members.as_ref().map(member_slot_schemas);
            let mut out = CelRecord::new();
            for (key, value) in record.iter() {
                let declared = match &member_schemas {
                    Some(schemas) => {
                        let member = schemas.get(key).filter(|child| !child.is_null()).or_else(|| undeclared_key_schema(resolved, key));
                        member.map(|member| (Cow::Borrowed(member), member))
                    }
                    None => {
                        conjoined_child(resolved, root, data, external, &|part| declared_child(part, key))
                    }
                };
                let (child, child_root) = declared.as_ref().map_or((&UNDESCRIBED, root), |(child, root)| (child.as_ref(), *root));
                let at = format!("{pointer}/{}", key.replace('~', "~0").replace('/', "~1"));
                out.insert(key, substituted(value, child, child_root, external, &at, stand_ins));
            }
            // An object of members holding an expression stands in as the value its members build,
            // so a literal member that cannot stand is still the slot's refusal.
            let Some(slot) = members else { return CelValue::Record(out) };
            let stood_in: HashSet<String> =
                record.iter().map(|(key, _)| key).filter(|key| stand_ins.contains_key(&format!("{pointer}/{}", key.replace('~', "~0").replace('/', "~1")))).map(str::to_string).collect();
            compose_stood_in(&slot, &out, &stood_in).unwrap_or(CelValue::Record(out))
        }
        other => other.clone(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn sqlite_file() -> Value {
        json!({ "anyOf": [{ "const": ":memory:" }, { "type": "string", "x-telo-type": "Telo.HostPath" }] })
    }

    /// `Two` is admitted beneath `One` for as long as `One` is, and on its own refused with it.
    #[test]
    fn a_definition_of_a_cycle_is_asked_again_where_the_cycle_is_not_open() {
        let to = |definition: &str| json!({ "$ref": format!("#/$defs/{definition}") });
        let schema = json!({ "anyOf": [{ "anyOf": [to("One"), to("Two")] }], "$defs": {
            "One": { "allOf": [to("Two"), { "required": ["a"] }] },
            "Two": { "anyOf": [to("One")] }
        } });
        let fits = |value: Value| fitting_union_branches(&schema, &value, &schema, None).expect("a union").len();
        assert_eq!([fits(json!({ "a": 1 })), fits(json!({}))], [1, 0]);
    }

    /// A stand-in larger than any built is a value not known.
    #[test]
    fn stands_a_value_too_large_to_build_in_as_unknown() {
        let nested = (0..4).fold(json!({ "type": "string" }), |items, _| json!({ "type": "array", "minItems": 100, "items": items }));
        for schema in [
            json!({ "type": "string", "minLength": 100000000000000000u64 }),
            json!({ "type": "array", "minItems": 100000000000u64, "items": { "type": "string" } }),
            json!({ "type": "object", "required": ["a"], "properties": { "a": { "type": "string", "minLength": 1e300 } } }),
            nested,
        ] {
            assert!(crate::schema_opaque_value::is_not_known_yet(&cel_placeholder_for_schema(&schema, None, None)), "{schema}");
        }
        let held = cel_placeholder_for_schema(&json!({ "type": "string", "minLength": 5000 }), None, None);
        assert!(held == CelValue::String("x".repeat(5000).into()));
    }

    /// A definition named twice in place is folded once, and counted once per way to it.
    #[test]
    fn a_definition_folded_again_takes_its_parts_again() {
        let stands_in = |levels: usize| {
            let schema = crate::reference_chains::diamond("allOf", levels, json!({ "type": "object" }));
            cel_placeholder_for_schema(&schema["properties"]["v"], Some(&schema), None)
        };
        assert!(stands_in(12) == plain(&json!({})));
        assert!(crate::schema_opaque_value::is_not_known_yet(&stands_in(13)));
    }

    /// What stands in at the definition `name` of `definitions`.
    fn stand_in_at(definitions: Value, name: &str) -> Value {
        let schema = json!({ "$defs": definitions });
        shown(&cel_placeholder_for_schema(&schema["$defs"][name], Some(&schema), None))
    }

    /// A chain of references whose end leads back to it ends at the first link met open, never at its
    /// end again.
    #[test]
    fn a_chain_its_end_leads_back_to_is_followed_link_by_link() {
        let definitions = json!({
            "D0": { "$ref": "#/$defs/D1" },
            "D1": { "$ref": "#/$defs/D2" },
            "D2": { "type": "object", "required": ["next"], "properties": { "next": { "$ref": "#/$defs/D0" } } }
        });
        assert_eq!(stand_in_at(definitions, "D0"), json!({ "next": null }));
    }

    /// `Item` refuses its default by what `Record` is, but beneath a reference to `Record`, where that
    /// one is undescribed, takes it: what it answered in one place is not its answer in the other.
    #[test]
    fn a_default_is_judged_again_where_other_references_are_open() {
        let definitions = json!({
            "Outer": { "allOf": [{ "$ref": "#/$defs/Held" }], "properties": { "b": { "$ref": "#/$defs/Record" } } },
            "Held": { "$ref": "#/$defs/Record" },
            "Record": { "type": "object", "required": ["a", "b"], "properties": { "a": { "$ref": "#/$defs/Item" } } },
            "Item": { "anyOf": [{ "allOf": [{ "$ref": "#/$defs/Held" }] }], "default": [] }
        });
        assert_eq!(stand_in_at(definitions, "Outer"), json!({ "a": { "a": null, "b": null }, "b": { "a": [], "b": null } }));
    }

    /// Such a value is infinite; Node's stand-in for one overflows its stack.
    #[test]
    fn a_shape_requiring_itself_through_a_conjunct_stands_in_undescribed_beneath() {
        let schema = json!({
            "type": "object",
            "required": ["next"],
            "properties": { "next": { "allOf": [{ "$ref": "#" }] } }
        });
        let next = |value: CelValue| match value {
            CelValue::Record(record) => record.get("next").cloned().expect("the required member"),
            other => panic!("a record, not {other:?}"),
        };
        assert!(next(next(cel_placeholder_for_schema(&schema, None, None))) == CelValue::Null);
    }

    #[test]
    fn selects_the_one_branch_a_scalar_fits() {
        let schema = sqlite_file();
        let chosen = select_union_branch(&schema, &json!("/srv/app.db"), &schema, None);
        assert_eq!(chosen.as_ref(), &json!({ "type": "string", "x-telo-type": "Telo.HostPath" }));
    }

    #[test]
    fn reads_a_union_of_encodings_by_the_one_that_reads_the_value() {
        let after = json!({ "anyOf": [{ "x-telo-type": "Telo.Duration" }, { "x-telo-type": "Telo.Timestamp" }] });
        let root = after.clone();
        let chosen = |data: Value| select_union_branch(&after, &data, &root, None)["x-telo-type"].clone();
        assert_eq!(chosen(json!("2s")), json!("Telo.Duration"));
        assert_eq!(chosen(json!("2026-01-01T00:00:00Z")), json!("Telo.Timestamp"));
        assert_eq!(chosen(json!(1500)), json!("Telo.Duration"));
    }

    #[test]
    fn leaves_an_ambiguous_union_as_it_is() {
        let schema = sqlite_file();
        let chosen = select_union_branch(&schema, &json!(":memory:"), &schema, None);
        assert_eq!(chosen.as_ref(), &schema);
    }

    #[test]
    fn merges_a_branch_over_a_shared_base() {
        let schema = json!({
            "type": "object",
            "properties": { "name": { "type": "string" } },
            "oneOf": [{ "required": ["a"], "properties": { "a": { "type": "string" } } }]
        });
        let chosen = select_union_branch(&schema, &json!({ "a": "x" }), &schema, None);
        assert_eq!(
            chosen.as_ref(),
            &json!({
                "type": "object",
                "properties": { "name": { "type": "string" }, "a": { "type": "string" } },
                "required": ["a"]
            })
        );
    }

    #[test]
    fn follows_a_local_reference_keeping_its_root() {
        let root = json!({ "$defs": { "P": { "type": "string" } } });
        let node = json!({ "$ref": "#/$defs/P" });
        let (resolved, _) = resolve_ref_in(&node, &root, None);
        assert_eq!(resolved, &json!({ "type": "string" }));
    }

    #[test]
    fn intersects_all_of_and_adds_union_only_properties() {
        let schema = json!({
            "properties": { "score": { "type": "integer" } },
            "allOf": [{ "properties": { "score": { "minimum": 10 } } }],
            "anyOf": [{ "properties": { "score": { "type": "string" }, "extra": { "type": "boolean" } } }]
        });
        let properties = collect_properties(&schema);
        assert_eq!(properties["score"], json!({ "type": "integer", "minimum": 10 }));
        assert_eq!(properties["extra"], json!({ "type": "boolean" }));
    }

    // Twins of `../../nodejs/tests/union-branch-pins.test.ts`.
    fn titles_of(schema: &Value, data: &Value, external: Option<&ExternalSchemaResolver<'_>>) -> Vec<String> {
        fitting_union_branches(schema, data, schema, external)
            .unwrap_or_default()
            .iter()
            .map(|branch| branch["title"].as_str().unwrap_or_default().to_string())
            .collect()
    }

    fn cel(source: &str) -> Value {
        json!({ "__tagged": true, "engine": "cel", "source": source })
    }

    fn node() -> Value {
        json!({
            "type": "object",
            "oneOf": [
                { "title": "text", "required": ["type", "text"], "properties": { "type": { "enum": ["text", "badge"] } } },
                { "title": "link", "required": ["type", "text", "href"], "properties": { "type": { "const": "link" } } },
                { "title": "command", "required": ["type", "command", "text"], "properties": { "type": { "const": "command" } } },
                { "title": "bar", "required": ["type"], "properties": { "type": { "const": "bar" } } }
            ]
        })
    }

    #[test]
    fn selects_the_one_branch_a_const_tag_names() {
        let schema = json!({
            "oneOf": [
                { "title": "a", "required": ["type"], "properties": { "type": { "const": "a" } } },
                { "title": "b", "required": ["type"], "properties": { "type": { "const": "b" } } }
            ]
        });
        assert_eq!(titles_of(&schema, &json!({ "type": "b" }), None), ["b"]);
    }

    #[test]
    fn selects_the_one_branch_an_enum_tag_holds() {
        assert_eq!(titles_of(&node(), &json!({ "type": "badge", "text": "New" }), None), ["text"]);
    }

    #[test]
    fn fits_a_link_or_a_command_node_to_its_own_branch_only() {
        assert_eq!(titles_of(&node(), &json!({ "type": "link", "text": "Home", "href": "/" }), None), ["link"]);
        let command = json!({ "type": "command", "text": "Stop", "command": cel("chat.stop") });
        assert_eq!(titles_of(&node(), &command, None), ["command"]);
    }

    #[test]
    fn reads_a_branch_level_enum_for_a_scalar() {
        let schema = json!({ "anyOf": [{ "title": "mode", "enum": ["a", "b"] }, { "title": "other", "type": "string" }] });
        assert_eq!(titles_of(&schema, &json!("c"), None), ["other"]);
    }

    #[test]
    fn reads_a_tag_declared_through_a_reference() {
        let shape = json!({ "$id": "telo:M/Tag", "const": "one" });
        let schema = json!({
            "$defs": { "Two": { "const": "two" } },
            "oneOf": [
                { "title": "one", "required": ["type"], "properties": { "type": { "$ref": "telo:M/Tag" } } },
                { "title": "two", "required": ["type"], "properties": { "type": { "$ref": "#/$defs/Two" } } }
            ]
        });
        let external = |reference: &str| (reference == "telo:M/Tag").then_some(&shape);
        assert_eq!(titles_of(&schema, &json!({ "type": "two" }), Some(&external)), ["two"]);
        assert_eq!(titles_of(&schema, &json!({ "type": "one" }), Some(&external)), ["one"]);
    }

    #[test]
    fn reads_a_tag_declared_as_an_any_of_of_constants() {
        let schema = json!({
            "oneOf": [
                { "title": "ab", "required": ["type"], "properties": { "type": { "anyOf": [{ "const": "a" }, { "const": "b" }] } } },
                { "title": "c", "required": ["type"], "properties": { "type": { "const": "c" } } }
            ]
        });
        assert_eq!(titles_of(&schema, &json!({ "type": "b" }), None), ["ab"]);
    }

    #[test]
    fn fits_a_branch_that_is_itself_a_union_when_one_of_its_branches_fits() {
        let schema = json!({
            "oneOf": [
                {
                    "title": "shapes",
                    "oneOf": [
                        { "required": ["type"], "properties": { "type": { "const": "circle" } } },
                        { "required": ["type"], "properties": { "type": { "const": "square" } } }
                    ]
                },
                { "title": "line", "required": ["type"], "properties": { "type": { "const": "line" } } }
            ]
        });
        assert_eq!(titles_of(&schema, &json!({ "type": "square" }), None), ["shapes"]);
        assert_eq!(titles_of(&schema, &json!({ "type": "line" }), None), ["line"]);
    }

    #[test]
    fn reads_a_pin_in_a_branch_all_of_part() {
        let schema = json!({
            "oneOf": [
                { "title": "a", "allOf": [{ "required": ["type"] }, { "properties": { "type": { "const": "a" } } }] },
                { "title": "b", "allOf": [{ "required": ["type"] }, { "properties": { "type": { "const": "b" } } }] }
            ]
        });
        assert_eq!(titles_of(&schema, &json!({ "type": "b" }), None), ["b"]);
    }

    #[test]
    fn reads_a_pin_on_the_shared_base_under_the_branch_own() {
        let schema = json!({
            "type": "object",
            "properties": { "mode": { "enum": ["fast", "safe"] } },
            "oneOf": [
                { "title": "fast", "required": ["mode"], "properties": { "mode": { "const": "fast" } } },
                { "title": "safe", "required": ["mode"], "properties": { "mode": { "const": "safe" } } }
            ]
        });
        assert_eq!(titles_of(&schema, &json!({ "mode": "safe" }), None), ["safe"]);
    }

    #[test]
    fn compares_by_json_schema_equality() {
        let schema = json!({
            "oneOf": [
                { "title": "string", "required": ["v"], "properties": { "v": { "const": "true" } } },
                { "title": "boolean", "required": ["v"], "properties": { "v": { "const": true } } },
                { "title": "number", "required": ["v"], "properties": { "v": { "const": 1.0 } } }
            ]
        });
        assert_eq!(titles_of(&schema, &json!({ "v": true }), None), ["boolean"]);
        assert_eq!(titles_of(&schema, &json!({ "v": 1 }), None), ["number"]);
    }

    #[test]
    fn leaves_the_union_ambiguous_when_the_tag_is_an_expression() {
        assert_eq!(titles_of(&node(), &json!({ "type": cel("'bar'"), "text": "x" }), None), ["text", "bar"]);
    }

    // The stand-ins below are what `celPlaceholderForSchema` and `substituteCelFields` of
    // `../../nodejs/src/schema-compat.ts` answer for the same schemas and values.

    /// A value as JSON, an instance as text naming it.
    fn shown(value: &CelValue) -> Value {
        match value {
            CelValue::Record(record) => record.iter().map(|(key, member)| (key.to_string(), shown(member))).collect(),
            CelValue::List(items) => items.iter().map(shown).collect(),
            CelValue::Double(number) if number.fract() == 0.0 => json!(*number as i64),
            CelValue::Bytes(_) => json!("<bytes>"),
            CelValue::Duration(held) => json!(format!("<duration {}>", telorun_cel_value::duration_nanos(*held))),
            CelValue::Timestamp(held) => json!(format!("<timestamp {}>", telorun_cel_value::timestamp_nanos(*held))),
            CelValue::Host(host) => match host.payload().downcast_ref::<telorun_sdk_core::plain_encoding::url_text::Url>() {
                Some(url) => json!(format!("<url {}>", url.text)),
                None => json!(format!("<{}>", host.type_name().unwrap_or_default())),
            },
            scalar => plain_json(scalar).expect("a scalar"),
        }
    }

    fn stand_in_of(schema: Value) -> Value {
        shown(&cel_placeholder_for_schema(&schema, None, None))
    }

    #[test]
    fn stands_a_number_in_inside_its_bounds() {
        assert_eq!(stand_in_of(json!({ "type": "integer" })), json!(0));
        assert_eq!(stand_in_of(json!({ "type": "number", "maximum": 5 })), json!(0));
        assert_eq!(stand_in_of(json!({ "type": "integer", "minimum": 3 })), json!(3));
        assert_eq!(stand_in_of(json!({ "type": "number", "exclusiveMinimum": 0 })), json!(1));
        assert_eq!(stand_in_of(json!({ "type": "number", "exclusiveMinimum": 0, "maximum": 0.5 })), json!(0.25));
        assert_eq!(stand_in_of(json!({ "type": "integer", "exclusiveMinimum": 0, "maximum": 0.5 })), json!(0.5));
        assert_eq!(stand_in_of(json!({ "type": "number", "maximum": -2 })), json!(-2));
        assert_eq!(stand_in_of(json!({ "type": "number", "exclusiveMaximum": 0 })), json!(-1));
        // `multipleOf` constrains no stand-in: a finding of it is excused at one.
        assert_eq!(stand_in_of(json!({ "type": "integer", "minimum": 3, "multipleOf": 2 })), json!(3));
    }

    #[test]
    fn folds_the_tightest_constraint_of_every_all_of_branch() {
        assert_eq!(stand_in_of(json!({ "type": "integer", "minimum": 1, "allOf": [{ "minimum": 10 }, { "minimum": 4 }] })), json!(10));
        assert_eq!(stand_in_of(json!({ "type": "integer", "maximum": -1, "allOf": [{ "maximum": -7 }] })), json!(-7));
    }

    #[test]
    fn stands_in_as_the_first_enum_member_or_the_constant() {
        assert_eq!(stand_in_of(json!({ "type": "string", "enum": ["a", "b"] })), json!("a"));
        assert_eq!(stand_in_of(json!({ "const": "c" })), json!("c"));
        assert_eq!(stand_in_of(json!({ "enum": [] })), json!(null));
    }

    #[test]
    fn stands_text_in_by_its_length_or_its_telo_format() {
        assert_eq!(stand_in_of(json!({ "type": "string", "minLength": 3 })), json!("xxx"));
        assert_eq!(stand_in_of(json!({ "type": "string", "format": "css-selector" })), json!("*"));
        assert_eq!(stand_in_of(json!({ "type": "string", "minLength": 9, "format": "time-zone" })), json!("UTC"));
        // JSON Schema's own formats keep the plain string.
        assert_eq!(stand_in_of(json!({ "type": "string", "format": "email" })), json!(""));
    }

    #[test]
    fn stands_a_value_type_in_as_a_value_of_it() {
        assert_eq!(stand_in_of(json!({ "x-telo-type": "Telo.Bytes" })), json!("<bytes>"));
        assert_eq!(stand_in_of(json!({ "x-telo-type": "Telo.Duration" })), json!("<duration 0>"));
        assert_eq!(stand_in_of(json!({ "x-telo-type": "Telo.Timestamp" })), json!("<timestamp 0>"));
        assert_eq!(stand_in_of(json!({ "x-telo-type": "Telo.Stream" })), json!("<Stream>"));
        assert_eq!(stand_in_of(json!({ "x-telo-type": "Telo.HostPath", "type": "string" })), json!("/"));
        // A `json` type written without a `type:` stands in as its base.
        assert_eq!(stand_in_of(json!({ "x-telo-type": "Telo.TcpPort" })), json!(0));
        assert_eq!(stand_in_of(json!({ "x-telo-type": "Telo.Uint64", "minimum": 4 })), json!(4));
    }

    #[test]
    fn stands_a_value_with_members_in_as_its_arguments_admit() {
        let url = |arguments: Value| {
            let mut annotation = json!({ "name": "Telo.Url" });
            annotation.as_object_mut().unwrap().extend(arguments.as_object().unwrap().clone());
            stand_in_of(json!({ "x-telo-type": annotation }))
        };
        assert_eq!(url(json!({})), json!("<url x://x>"));
        assert_eq!(url(json!({ "scheme": { "enum": ["postgres", "mysql"] } })), json!("<url postgres://x>"));
        assert_eq!(url(json!({ "password": { "const": "p" }, "user": { "minLength": 2 } })), json!("<url x://xx:p@x>"));
        // A member its argument refuses every value of is left out.
        assert_eq!(url(json!({ "user": { "not": {} }, "path": { "const": "/x" } })), json!("<url x://x/x>"));
    }

    #[test]
    fn stands_a_union_in_as_its_first_branch_that_yields_a_value() {
        let schema = json!({ "anyOf": [{ "type": "null" }, { "type": "array", "minItems": 1, "items": { "type": "integer", "minimum": 2 } }, { "type": "boolean" }] });
        assert_eq!(stand_in_of(schema), json!([2]));
        assert_eq!(stand_in_of(json!({ "oneOf": [{ "type": "null" }] })), json!(null));
        assert_eq!(stand_in_of(json!({ "type": ["string", "null"] })), json!(null));
    }

    #[test]
    fn stands_in_as_a_default_that_fits() {
        assert_eq!(stand_in_of(json!({ "type": "string", "default": "d" })), json!("d"));
        // A `pattern` is not judged, so it never passes over a default a validator accepts.
        assert_eq!(stand_in_of(json!({ "type": "string", "pattern": "^a$", "default": "zz" })), json!("zz"));
        let turn = |fallback: Value| json!({ "type": "object", "default": fallback, "allOf": [{ "$ref": "#/$defs/Turn" }], "$defs": { "Turn": { "type": "object", "required": ["id"], "properties": { "id": { "type": "string" } } } } });
        assert_eq!(stand_in_of(turn(json!({ "id": "t0" }))), json!({ "id": "t0" }));
    }

    #[test]
    fn passes_over_a_default_that_does_not_fit() {
        assert_eq!(stand_in_of(json!({ "type": "integer", "default": "d" })), json!(0));
        assert_eq!(stand_in_of(json!({ "type": "string", "minLength": 3, "default": "ab" })), json!("xxx"));
        assert_eq!(stand_in_of(json!({ "type": "integer", "default": 0, "allOf": [{ "minimum": 10 }] })), json!(10));
        assert_eq!(stand_in_of(json!({ "type": "array", "minItems": 2, "items": { "type": "string" }, "default": ["a", 1] })), json!(["", ""]));
        assert_eq!(stand_in_of(json!({ "anyOf": [{ "type": "string" }, { "type": "boolean" }], "default": 3 })), json!(""));
        let mode = json!({ "type": "object", "default": { "mode": "sideways" }, "allOf": [{ "required": ["mode"], "properties": { "mode": { "enum": ["up", "down"] } } }] });
        assert_eq!(stand_in_of(mode), json!({ "mode": "up" }));
        let lacking = json!({ "type": "object", "default": {}, "allOf": [{ "$ref": "#/$defs/Turn" }], "$defs": { "Turn": { "required": ["id"], "properties": { "id": { "type": "string" } } } } });
        assert_eq!(stand_in_of(lacking), json!({ "id": "" }));
    }

    #[test]
    fn fills_every_required_member_through_references() {
        let nested = json!({ "type": "object", "required": ["a", "b"], "properties": { "a": { "type": "object", "required": ["c"], "properties": { "c": { "type": "boolean" } } } } });
        assert_eq!(stand_in_of(nested), json!({ "a": { "c": false }, "b": null }));
        // A shape requiring itself ends where it closes.
        let node = json!({ "$ref": "#/$defs/N", "$defs": { "N": { "type": "object", "required": ["next"], "properties": { "next": { "$ref": "#/$defs/N" } } } } });
        assert_eq!(stand_in_of(node), json!({ "next": null }));
    }

    /// A member folded in from a named shape, and one reached through a pointer into it, resolve
    /// their local references in that shape, never in the referring document.
    #[test]
    fn resolves_a_named_shapes_local_references_in_the_shape() {
        let shape = json!({
            "type": "object",
            "required": ["head"],
            "properties": { "head": { "$ref": "#/$defs/Head" } },
            "$defs": { "Head": { "type": "object", "required": ["title"], "properties": { "title": { "$ref": "#/$defs/Title" } } }, "Title": { "type": "string", "minLength": 2 } }
        });
        let external = |id: &str| (id == "telo:M/Doc").then_some(&shape);
        let of = |schema: Value| shown(&cel_placeholder_for_schema(&schema, None, Some(&external)));
        let own = json!({ "Head": { "type": "integer" } });
        assert_eq!(of(json!({ "type": "array", "minItems": 1, "items": { "$ref": "telo:M/Doc" }, "$defs": own })), json!([{ "head": { "title": "xx" } }]));
        assert_eq!(of(json!({ "allOf": [{ "$ref": "telo:M/Doc" }], "$defs": own })), json!({ "head": { "title": "xx" } }));
        assert_eq!(of(json!({ "$ref": "telo:M/Doc#/$defs/Head", "$defs": own })), json!({ "title": "xx" }));
    }

    fn tag(engine: &str, source: &str) -> CelValue {
        plain(&telo_templating::make_tagged_sentinel(engine, source))
    }

    fn record(members: Vec<(&str, CelValue)>) -> CelValue {
        CelValue::Record(members.into_iter().collect())
    }

    /// The substituted value, and each stand-in's class by its pointer.
    fn substituted_as(data: &CelValue, schema: Value) -> (Value, Vec<(String, StandInClass)>) {
        let mut stand_ins = StandIns::new();
        let value = shown(&substitute_cel_fields(data, &schema, None, None, &mut stand_ins));
        let mut classes: Vec<_> = stand_ins.into_iter().map(|(pointer, stand_in)| (pointer, stand_in.class)).collect();
        classes.sort_by(|a, b| a.0.cmp(&b.0));
        (value, classes)
    }

    #[test]
    fn substitutes_each_expression_by_the_slot_it_sits_at() {
        use StandInClass::Computed;
        let schema = json!({
            "properties": { "a": { "type": "boolean" }, "b": { "items": { "type": "integer", "minimum": 2 } } },
            "patternProperties": { "^b": { "type": "string", "minLength": 2 } },
            "additionalProperties": { "type": "number", "minimum": 7 }
        });
        let list = CelValue::List([tag("cel", "x"), CelValue::Double(1.0)].into_iter().collect());
        let data = record(vec![("a", tag("cel", "x")), ("b", list), ("bx", tag("cel", "x")), ("z", tag("cel", "x")), ("t", tag("literal", "${{"))]);
        assert_eq!(
            substituted_as(&data, schema),
            (
                json!({ "a": false, "b": [2, 1], "bx": "xx", "z": 7, "t": "${{" }),
                vec![("/a".into(), Computed), ("/b/0".into(), Computed), ("/bx".into(), Computed), ("/z".into(), Computed)]
            )
        );
        // A reference is an identity marker, left as written.
        let reference = tag("ref", "thing");
        let mut stand_ins = StandIns::new();
        assert!(substitute_cel_fields(&reference, &json!({ "type": "string" }), None, None, &mut stand_ins) == reference && stand_ins.is_empty());
    }

    /// Members a contract declares through a conjoined reference: a union of named shapes, a list
    /// of them, and a literal beside an expression.
    #[test]
    fn substitutes_an_expression_at_a_member_a_conjoined_reference_declares() {
        let schema = json!({
            "allOf": [{ "$ref": "#/$defs/Route" }],
            "$defs": {
                "Letter": { "type": "object", "required": ["type", "to"], "properties": { "type": { "const": "letter" }, "to": { "type": "string" } } },
                "Hook": { "type": "object", "required": ["type"], "properties": { "type": { "const": "hook" } } },
                "Channel": { "anyOf": [{ "$ref": "#/$defs/Letter" }, { "$ref": "#/$defs/Hook" }] },
                "Route": { "properties": { "channel": { "$ref": "#/$defs/Channel" }, "copies": { "allOf": [{ "minItems": 1, "items": { "$ref": "#/$defs/Channel" } }] } } }
            }
        });
        let copies = CelValue::List([tag("cel", "x")].into_iter().collect());
        let (value, _) = substituted_as(&record(vec![("channel", tag("cel", "x")), ("copies", copies)]), schema);
        let letter = json!({ "type": "letter", "to": "" });
        assert_eq!(value, json!({ "channel": letter, "copies": [letter] }));
    }

    #[test]
    fn stands_in_by_what_a_conjoined_branch_alone_says() {
        assert_eq!(shown(&cel_placeholder_for_schema(&json!({ "allOf": [{ "const": "a" }] }), None, None)), json!("a"));
        assert_eq!(shown(&cel_placeholder_for_schema(&json!({ "allOf": [{ "type": "array", "minItems": 1, "items": { "type": "string" } }] }), None, None)), json!([""]));
        assert_eq!(shown(&cel_placeholder_for_schema(&json!({ "allOf": [{ "anyOf": [{ "type": "boolean" }] }] }), None, None)), json!(false));
    }

    #[test]
    fn substitutes_a_produced_tag_as_the_type_it_produces() {
        use StandInClass::Produced;
        let text = || tag("interpolate", "a ${{ x }}");
        let schema = json!({ "properties": { "n": { "type": "integer" }, "u": { "x-telo-type": "Telo.Url" }, "s": { "format": "css-selector" }, "x": { "type": "string" } } });
        let data = record(vec![("n", text()), ("u", text()), ("s", text()), ("x", tag("include-bytes", "./a"))]);
        assert_eq!(
            substituted_as(&data, schema),
            (
                json!({ "n": "", "u": "<url x://x>", "s": "*", "x": "<bytes>" }),
                vec![("/n".into(), Produced), ("/s".into(), Produced), ("/u".into(), Produced), ("/x".into(), Produced)]
            )
        );
    }

    #[test]
    fn substitutes_an_expression_beneath_the_branch_its_value_is_written_against() {
        let schema = json!({ "oneOf": [
            { "properties": { "kind": { "const": "a" }, "w": { "type": "string" } } },
            { "properties": { "kind": { "const": "b" }, "w": { "type": "number", "minimum": 5 } } }
        ] });
        let data = record(vec![("kind", CelValue::String("b".into())), ("w", tag("cel", "x"))]);
        assert_eq!(substituted_as(&data, schema).0, json!({ "kind": "b", "w": 5 }));
    }

    #[test]
    fn builds_an_object_of_members_holding_expressions() {
        let text = |text: &str| CelValue::String(text.into());
        let schema = json!({ "x-telo-type": "Telo.Url" });
        let built = record(vec![("scheme", text("amqp")), ("host", tag("cel", "x")), ("port", tag("cel", "x"))]);
        assert_eq!(substituted_as(&built, schema.clone()).0, json!("<url amqp://x:0>"));
        // A literal member that cannot stand is still the slot's refusal.
        let refused = record(vec![("scheme", text("1x")), ("host", tag("cel", "x"))]);
        assert_eq!(substituted_as(&refused, schema).0, json!({ "scheme": "1x", "host": "" }));
        let bound = record(vec![("scheme", text("amqp")), ("host", text("h")), ("user", tag("cel", "x"))]);
        assert_eq!(substituted_as(&bound, json!({ "x-telo-type": { "name": "Telo.Url", "user": { "const": "me" } } })).0, json!("<url amqp://me@h>"));
    }
}
