//! The schema readers a walk over a value shares: union branches, reference
//! resolution and the properties an object node declares; and the stand-in for a value
//! only known at runtime ([`cel_placeholder_for_schema`], [`substitute_cel_fields`]).
//! Mirrors those readers in `../../nodejs/src/schema-compat.ts`; the compatibility check
//! itself has no Rust counterpart yet (3d-15).

use std::borrow::Cow;
use std::cell::Cell;
use std::collections::HashSet;
use std::rc::Rc;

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
use crate::schema_reference::resolve_schema_reference;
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
    let shared: Vec<Declared<'a>> = match schema.get("properties") {
        Some(properties @ Value::Object(_)) => vec![Declared { properties, root }],
        _ => Vec::new(),
    };
    let fits: Vec<&'a Value> = branches
        .iter()
        .map(|branch| resolve_ref_in(branch, root, external))
        .filter(|(branch, branch_root)| branch_fits(branch, branch_root, data, kind, &shared, external, &[]))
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
/// A branch that is itself a union fits when one of its branches does. `chain`
/// holds the nodes judged above this one, so a recursive shape is admitted rather
/// than walked again.
fn branch_fits<'s: 'a, 'a>(
    branch: &'a Value,
    root: &'a Value,
    data: &Value,
    kind: &str,
    shared: &[Declared<'a>],
    external: Option<&ExternalSchemaResolver<'s>>,
    chain: &[*const Value],
) -> bool {
    let identity = branch as *const Value;
    if chain.contains(&identity) {
        return true;
    }
    let inner: Vec<*const Value> = chain.iter().copied().chain([identity]).collect();
    let types: Vec<&str> = match branch.get("type") {
        Some(Value::Array(types)) => types.iter().filter_map(Value::as_str).collect(),
        Some(Value::String(t)) => vec![t.as_str()],
        _ => Vec::new(),
    };
    if !types.is_empty() && !types.contains(&kind) {
        return false;
    }
    // The branch's own declaration of a member replaces an inherited one, and a
    // nearer inherited one a further one: the last entry declaring it wins.
    let mut declaring: Vec<Declared<'a>> = shared.to_vec();
    if let Some(properties @ Value::Object(_)) = branch.get("properties") {
        declaring.push(Declared { properties, root });
    }
    if let Value::Object(members) = data {
        if let Some(Value::Array(required)) = branch.get("required") {
            if !required.iter().filter_map(Value::as_str).all(|key| members.contains_key(key)) {
                return false;
            }
        }
        for (key, value) in members {
            if !is_literal_scalar(value) {
                continue;
            }
            let at = declaring.iter().rev().find_map(|entry| {
                entry.properties.get(key).filter(|member| member.is_object()).map(|member| (member, entry.root))
            });
            if let Some((member, member_root)) = at {
                if literal_refused(member, member_root, value, external, &[]) {
                    return false;
                }
            }
        }
    } else if kind != "array" && pin_refuses(branch, data) {
        return false;
    }
    for part in branch.get("allOf").and_then(Value::as_array).into_iter().flatten() {
        if !part.is_object() {
            continue;
        }
        let (entered, entered_root) = resolve_ref_in(part, root, external);
        if !branch_fits(entered, entered_root, data, kind, &[], external, &inner) {
            return false;
        }
    }
    let nested = branch.get("oneOf").filter(|n| !n.is_null()).or_else(|| branch.get("anyOf"));
    let Some(nested) = nested.and_then(Value::as_array).filter(|n| !n.is_empty()) else {
        return true;
    };
    nested.iter().any(|sub| {
        if !sub.is_object() {
            return true;
        }
        let (entered, entered_root) = resolve_ref_in(sub, root, external);
        branch_fits(entered, entered_root, data, kind, &declaring, external, &inner)
    })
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
fn literal_refused<'s: 'a, 'a>(
    written: &'a Value,
    root: &'a Value,
    literal: &Value,
    external: Option<&ExternalSchemaResolver<'s>>,
    chain: &[*const Value],
) -> bool {
    let (schema, at) = resolve_ref_in(written, root, external);
    let identity = schema as *const Value;
    if chain.contains(&identity) {
        return false;
    }
    let inner: Vec<*const Value> = chain.iter().copied().chain([identity]).collect();
    if pin_refuses(schema, literal) {
        return true;
    }
    let refused_by = |sub: &'a Value| sub.is_object() && literal_refused(sub, at, literal, external, &inner);
    if schema.get("allOf").and_then(Value::as_array).is_some_and(|parts| parts.iter().any(refused_by)) {
        return true;
    }
    let union = schema.get("oneOf").filter(|u| !u.is_null()).or_else(|| schema.get("anyOf"));
    union.and_then(Value::as_array).is_some_and(|branches| !branches.is_empty() && branches.iter().all(refused_by))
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

/// What is open on a descent.
#[derive(Clone, Default)]
struct OpenReferences<'a> {
    /// Each reference followed, with the document a local one is relative to.
    references: Vec<(Option<*const Value>, &'a str)>,
    /// Each node being answered: the node, its document, how many references were open there and
    /// the value it is asked about. One met again never ends, where Node's walk overflows.
    nodes: Vec<(*const Value, *const Value, usize, *const Value)>,
    /// The parts built so far, over the whole placeholder.
    parts: Rc<Cell<usize>>,
}

impl OpenReferences<'_> {
    /// This descent within the node `raw` asked about `value`, or `None` when it is open already.
    fn within(&self, raw: &Value, base: &Value, value: *const Value) -> Option<Self> {
        let node = (raw as *const Value, base as *const Value, self.references.len(), value);
        if self.nodes.contains(&node) {
            return None;
        }
        let mut within = self.clone();
        within.nodes.push(node);
        Some(within)
    }

    /// Counts `parts` more; whether the placeholder still keeps within [`MAX_PLACEHOLDER_PARTS`].
    fn spend(&self, parts: usize) -> bool {
        self.parts.set(self.parts.get().saturating_add(parts));
        self.parts.get() <= MAX_PLACEHOLDER_PARTS
    }
}

/// The node a stand-in is built from: its schema with its reference followed, and the document
/// the result's own `#/…` references resolve against.
#[derive(Clone)]
struct StandInNode<'a> {
    schema: &'a Value,
    root: &'a Value,
    open: OpenReferences<'a>,
}

/// `enterStandInNode`: `schema` with every reference it is followed. A reference already open on
/// this descent stands in as undescribed, which is what ends a shape that contains itself.
fn enter_stand_in_node<'s: 'a, 'a>(
    schema: &'a Value,
    root: &'a Value,
    external: Option<&ExternalSchemaResolver<'s>>,
    open: &OpenReferences<'a>,
) -> StandInNode<'a> {
    let mut node = StandInNode { schema, root, open: open.clone() };
    while let Some(reference) = node.schema.get("$ref").and_then(Value::as_str) {
        let (target, target_root) = resolve_ref_in(node.schema, node.root, external);
        if std::ptr::eq(target, node.schema) {
            break;
        }
        let key = (reference.starts_with('#').then_some(node.root as *const Value), reference);
        if node.open.references.contains(&key) {
            return StandInNode { schema: &UNDESCRIBED, ..node };
        }
        node.open.references.push(key);
        node.schema = target;
        node.root = target_root;
    }
    node
}

/// A node with the constraints a placeholder must satisfy folded in from its `allOf` branches,
/// the tightest bound winning. Each member keeps the document it was declared in.
struct FoldedConstraints<'a> {
    own: &'a Value,
    /// Keywords a branch adds or tightens.
    folded: Vec<(&'static str, &'a Value)>,
    required: Vec<&'a str>,
    /// Each `properties` map with its document, the first naming a member winning.
    properties: Vec<Declared<'a>>,
}

fn tighter(key: &str, candidate: f64, than: f64) -> bool {
    match key {
        "maximum" | "exclusiveMaximum" => candidate < than,
        _ => candidate > than,
    }
}

impl<'a> FoldedConstraints<'a> {
    /// `foldedConstraints`.
    fn of<'s: 'a>(schema: &'a Value, root: &'a Value, external: Option<&ExternalSchemaResolver<'s>>, open: &OpenReferences<'a>) -> Self {
        let mut out = FoldedConstraints {
            own: schema,
            folded: Vec::new(),
            required: schema.get("required").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).collect(),
            properties: schema.get("properties").filter(|map| map.is_object()).map(|properties| Declared { properties, root }).into_iter().collect(),
        };
        for branch in schema.get("allOf").and_then(Value::as_array).into_iter().flatten().filter(|branch| branch.is_object()) {
            if !open.spend(1) {
                break;
            }
            let entered = enter_stand_in_node(branch, root, external, open);
            let branch = FoldedConstraints::of(entered.schema, entered.root, external, &entered.open);
            for key in ["minimum", "exclusiveMinimum", "minLength", "minItems", "maximum", "exclusiveMaximum"] {
                if let (Some(value), Some(bound)) = (branch.get(key), branch.number(key)) {
                    if out.number(key).is_none_or(|held| tighter(key, bound, held)) {
                        out.set(key, value);
                    }
                }
            }
            for key in ["type", "enum", "format", "default"] {
                if let (None, Some(value)) = (out.get(key), branch.get(key)) {
                    out.set(key, value);
                }
            }
            for key in branch.required {
                if !out.required.contains(&key) {
                    out.required.push(key);
                }
            }
            out.properties.extend(branch.properties);
        }
        out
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
    fn member(&self, key: &str) -> Option<(&'a Value, &'a Value)> {
        self.properties.iter().find_map(|declared| Some((declared.properties.get(key)?, declared.root)))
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
    stand_in(schema, root.unwrap_or(schema), external, &OpenReferences::default()).unwrap_or_else(not_known_yet)
}

/// [`cel_placeholder_for_schema`] on one descent, or `None` once the placeholder is too large.
fn stand_in<'s: 'a, 'a>(raw: &'a Value, base: &'a Value, external: Option<&ExternalSchemaResolver<'s>>, open: &OpenReferences<'a>) -> Option<CelValue> {
    let Some(open) = open.within(raw, base, std::ptr::null()) else { return Some(CelValue::Null) };
    let node = enter_stand_in_node(raw, base, external, &open);
    let schema = FoldedConstraints::of(node.schema, node.root, external, &node.open);
    if !open.spend(1) {
        return None;
    }
    let descend = |child: &'a Value, root: &'a Value| stand_in(child, root, external, &node.open);
    // An instance-typed slot is asserted statically as at dispatch, so its stand-in is one.
    if let Some(placeholder) = instance_placeholder(schema.own) {
        return Some(placeholder);
    }
    if host_anchor_of(schema.own).is_some() {
        return Some(CelValue::String("/".into()));
    }
    if let Some(format) = schema.format() {
        return Some(CelValue::String(format.stand_in.as_str().into()));
    }
    let written_type = schema.get("type");
    // A `json` value type written without a `type:` stands in as its base.
    if let (Some(base), None, Value::Object(own)) = (value_type_of(schema.own).and_then(|entry| entry.base.as_deref()), written_type, node.schema) {
        let mut typed = own.clone();
        typed.insert("type".into(), base.into());
        return stand_in(&Value::Object(typed), node.root, external, &node.open);
    }
    // A default stands in only when it fits what this node resolves to: a conjoined type may
    // require what it lacks.
    if let Some(default) = schema.get("default").filter(|default| fits_stand_in_constraints(default, &schema, &node, external)) {
        return Some(plain(default));
    }
    if let Some(first) = schema.get("enum").and_then(Value::as_array).and_then(|values| values.first()) {
        return Some(plain(first));
    }
    if let Some(constant) = schema.own.get("const") {
        return Some(plain(constant));
    }
    // A union with no type of its own: the first branch that yields a placeholder.
    let Some(written_type) = written_type else {
        let branches = union_branches(schema.own).unwrap_or_default();
        for branch in branches {
            let value = descend(branch, node.root)?;
            if value != CelValue::Null {
                return Some(value);
            }
        }
        return Some(CelValue::Null);
    };
    Some(match written_type.as_str() {
        Some("integer" | "number") => CelValue::Double(numeric_placeholder(&schema)),
        Some("string") => {
            let length = schema.number("minLength").unwrap_or(0.0) as usize;
            open.spend(length).then(|| CelValue::String("x".repeat(length).into()))?
        }
        Some("boolean") => CelValue::Bool(false),
        Some("array") => {
            let items = schema.own.get("items").filter(|items| !items.is_null()).unwrap_or(&UNDESCRIBED);
            let length = schema.number("minItems").unwrap_or(0.0) as usize;
            if !open.spend(length) {
                return None;
            }
            CelValue::List((0..length).map(|_| descend(items, node.root)).collect::<Option<CelList>>()?)
        }
        // An object satisfying the schema's `required` list, its members filled by the same rule.
        Some("object") => {
            let member = |key: &str| schema.member(key).filter(|(child, _)| !child.is_null()).unwrap_or((&UNDESCRIBED, node.root));
            CelValue::Record(
                schema
                    .required
                    .iter()
                    .map(|key| {
                        let (child, root) = member(key);
                        Some((key.to_string(), descend(child, root)?))
                    })
                    .collect::<Option<CelRecord>>()?,
            )
        }
        _ => CelValue::Null,
    })
}

/// Whether `value` fits the node `raw` names, entered and folded as a stand-in is built from
/// it — a reference already open reads as undescribed.
fn default_fits<'s: 'a, 'a>(
    value: &Value,
    raw: &'a Value,
    base: &'a Value,
    external: Option<&ExternalSchemaResolver<'s>>,
    open: &OpenReferences<'a>,
) -> bool {
    let Some(open) = open.within(raw, base, value) else { return true };
    let node = enter_stand_in_node(raw, base, external, &open);
    let schema = FoldedConstraints::of(node.schema, node.root, external, &node.open);
    fits_stand_in_constraints(value, &schema, &node, external)
}

/// Whether `value` satisfies the constraints a stand-in is built for at a folded node: its JSON
/// type, `enum` / `const`, numeric bounds, `minLength`, `minItems` and each item, an object's
/// required members and the members its `properties` describe, and — with no `type` — at least one
/// union branch. Anything else is not judged, so it never refuses what a validator accepts.
fn fits_stand_in_constraints<'s: 'a, 'a>(
    value: &Value,
    schema: &FoldedConstraints<'a>,
    node: &StandInNode<'a>,
    external: Option<&ExternalSchemaResolver<'s>>,
) -> bool {
    let fits = |member: &Value, child: &'a Value, root: &'a Value| default_fits(member, child, root, external, &node.open);
    let types: Vec<&Value> = match schema.get("type") {
        None => Vec::new(),
        Some(Value::Array(types)) => types.iter().collect(),
        Some(one) => vec![one],
    };
    if !types.is_empty() && !types.iter().any(|written| is_of_json_type(value, written)) {
        return false;
    }
    if let Some(Value::Array(allowed)) = schema.get("enum") {
        if !allowed.iter().any(|member| deep_equals(member, value)) {
            return false;
        }
    }
    if schema.own.get("const").is_some_and(|constant| !deep_equals(constant, value)) {
        return false;
    }
    if types.is_empty() {
        if let Some(branches) = union_branches(schema.own) {
            if !branches.into_iter().any(|branch| fits(value, branch, node.root)) {
                return false;
            }
        }
    }
    match value {
        Value::Number(number) => {
            let held = number.as_f64().unwrap_or(f64::NAN);
            let within = |key: &str, holds: &dyn Fn(f64) -> bool| schema.number(key).is_none_or(holds);
            within("minimum", &|bound| held >= bound)
                && within("exclusiveMinimum", &|bound| held > bound)
                && within("maximum", &|bound| held <= bound)
                && within("exclusiveMaximum", &|bound| held < bound)
        }
        Value::String(text) => schema.number("minLength").is_none_or(|length| text.chars().count() as f64 >= length),
        Value::Array(items) => {
            schema.number("minItems").is_none_or(|length| items.len() as f64 >= length)
                && match schema.own.get("items").filter(|item| item.is_object()) {
                    Some(item) => items.iter().all(|held| fits(held, item, node.root)),
                    None => true,
                }
        }
        Value::Object(held) => {
            schema.required.iter().all(|key| held.contains_key(*key))
                && held.iter().all(|(key, member)| match schema.member(key).filter(|(child, _)| child.is_object() || child.is_array()) {
                    Some((child, root)) => fits(member, child, root),
                    None => true,
                })
        }
        _ => true,
    }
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
        let folded = FoldedConstraints::of(slot, root.unwrap_or(slot), external, &OpenReferences::default());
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
            let (item, item_root) = resolve_ref_in(resolved.get("items").unwrap_or(&UNDESCRIBED), root, external);
            let each = items.iter().enumerate();
            CelValue::List(each.map(|(i, element)| substituted(element, item, item_root, external, &format!("{pointer}/{i}"), stand_ins)).collect::<CelList>())
        }
        CelValue::Record(record) => {
            let members = members_slot_of(resolved);
            let member_schemas = members.as_ref().map(member_slot_schemas);
            let mut out = CelRecord::new();
            for (key, value) in record.iter() {
                let declared = match &member_schemas {
                    Some(schemas) => schemas.get(key).map(Cow::Borrowed),
                    None => collected_property(resolved, key),
                };
                let declared = declared.filter(|child| !child.is_null());
                let child = declared.as_deref().or_else(|| undeclared_key_schema(resolved, key)).unwrap_or(&UNDESCRIBED);
                let child_root = if members.is_some() { child } else { root };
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
