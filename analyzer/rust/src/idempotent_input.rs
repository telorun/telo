//! `x-telo-idempotent-input: true | { enum, defaultAt? }` — the annotation's single reader;
//! `defaultAt` is one pointer or an ordered list of them. A twin of `../../nodejs/src/idempotent-input.ts`, held to it by
//! `analyzer/repeat-safety-conformance/vectors.json`.
//!
//! On a member of a kind's input contract: supplying it discharges the kind's `repeated`
//! violation. `true` — any stable value does; `{ enum }` — a literal the list holds does, and
//! `defaultAt` names the fields a call leaving the member out falls back to, highest precedence
//! first: distinct RFC 6901 pointers from the callee's root, a single one written alone. A member
//! with a `default:` of its own takes none. It sits on a top-level member of the contract, or on a member of the
//! items of a top-level list; anywhere else it is read by nothing.
//!
//! Lenient here: a malformed value reads as no mark, and [`idempotent_input_problems`] and
//! [`idempotent_contract_problems`] are the strict half. It names no kind.

use std::collections::{HashMap, HashSet};

use serde::Serialize;
use serde_json::{Map, Value};

use crate::known_values::{pointer_segments, pointer_targets, KindPointerReach};
use crate::schema_compat::{resolve_ref_in, ExternalSchemaResolver};
use crate::value_schema_walk::{render_value_path, PathSegment};

pub const IDEMPOTENT_INPUT_ANNOTATION: &str = "x-telo-idempotent-input";

const MARK_KEYS: [&str; 2] = ["enum", "defaultAt"];

/// The annotation, read.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct IdempotentInputMark {
    /// The literals that discharge the violation; absent, any stable value does.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub values: Option<Vec<Value>>,
    /// Where the callee keeps the value a call leaving the member out sends, each place's
    /// segments, highest precedence first.
    #[serde(rename = "defaultAt", skip_serializing_if = "Option::is_none")]
    pub default_at: Option<Vec<Vec<String>>>,
}

/// A marked member of an input contract.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct IdempotentInput {
    /// The top-level member: the marked one, or the list whose items hold it.
    pub member: String,
    /// The marked member of each item, for a mark on a list's items.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub item: Option<String>,
    pub mark: IdempotentInputMark,
}

/// One malformed mark, where it is written and why.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IdempotentInputProblem {
    pub path: String,
    pub message: String,
}

fn is_scalar(value: &Value) -> bool {
    matches!(value, Value::String(_) | Value::Number(_) | Value::Bool(_))
}

/// A non-empty RFC 6901 pointer's segments, or `None`.
fn pointer_of(raw: &Value) -> Option<Vec<String>> {
    if raw.as_str() == Some("") {
        return None;
    }
    pointer_segments(raw)
}

/// `defaultAt` as a list: one pointer is a list of one.
fn places_of(raw: &Value) -> &[Value] {
    match raw {
        Value::Array(places) => places,
        one => std::slice::from_ref(one),
    }
}

/// What is wrong with a `defaultAt`, or `None` when nothing is.
fn default_at_problem(raw: &Value) -> Option<String> {
    let places = places_of(raw);
    if places.is_empty() {
        return Some("has an empty 'defaultAt', which names no place".to_string());
    }
    if places.iter().any(|place| pointer_of(place).is_none()) {
        return Some(
            "has a 'defaultAt' that is no JSON Pointer naming a member of the resource ('/defaults/verb'), nor a list of them"
                .to_string(),
        );
    }
    let repeated = places.iter().enumerate().find(|(index, place)| places[..*index].contains(place))?.1;
    Some(format!("names '{}' twice in its 'defaultAt'", repeated.as_str().unwrap_or_default()))
}

/// The annotation as written on a node, or `None` when it is malformed.
pub fn read_idempotent_input(raw: &Value) -> Option<IdempotentInputMark> {
    if raw == &Value::Bool(true) {
        return Some(IdempotentInputMark { values: None, default_at: None });
    }
    let map = raw.as_object()?;
    if map.keys().any(|key| !MARK_KEYS.contains(&key.as_str())) {
        return None;
    }
    let values = map.get("enum")?.as_array().filter(|list| !list.is_empty() && list.iter().all(is_scalar))?;
    match map.get("defaultAt") {
        None => Some(IdempotentInputMark { values: Some(values.clone()), default_at: None }),
        Some(default_at) if default_at_problem(default_at).is_none() => Some(IdempotentInputMark {
            values: Some(values.clone()),
            default_at: Some(places_of(default_at).iter().filter_map(pointer_of).collect()),
        }),
        Some(_) => None,
    }
}

type Part<'a> = (&'a Value, &'a Value);

/// The nodes `node` is, each with the document its local references resolve against: itself,
/// what its `$ref` names and its `allOf` parts — never a union's branch.
fn parts_of<'a>(node: &'a Value, root: &'a Value, external: Option<&ExternalSchemaResolver<'a>>) -> Vec<Part<'a>> {
    fn visit<'a>(
        each: &'a Value,
        document: &'a Value,
        external: Option<&ExternalSchemaResolver<'a>>,
        seen: &mut HashSet<*const Value>,
        out: &mut Vec<Part<'a>>,
    ) {
        if !each.is_object() || !seen.insert(each as *const Value) {
            return;
        }
        out.push((each, document));
        if each.get("$ref").is_some_and(Value::is_string) {
            let (target, target_root) = resolve_ref_in(each, document, external);
            if !std::ptr::eq(target, each) {
                visit(target, target_root, external, seen, out);
            }
        }
        if let Some(parts) = each.get("allOf").and_then(Value::as_array) {
            for part in parts {
                visit(part, document, external, seen, out);
            }
        }
    }
    let mut out = Vec::new();
    visit(node, root, external, &mut HashSet::new(), &mut out);
    out
}

/// The top-level members an object schema declares, each with the nodes it is, in declaration
/// order.
fn members_of<'a>(
    node: &'a Value,
    root: &'a Value,
    external: Option<&ExternalSchemaResolver<'a>>,
) -> Vec<(&'a str, Vec<Part<'a>>)> {
    let mut out: Vec<(&'a str, Vec<Part<'a>>)> = Vec::new();
    for (part, document) in parts_of(node, root, external) {
        let Some(properties) = part.get("properties").and_then(Value::as_object) else { continue };
        for (name, child) in properties {
            let found = parts_of(child, document, external);
            match out.iter_mut().find(|(each, _)| *each == name.as_str()) {
                Some((_, parts)) => parts.extend(found),
                None => out.push((name.as_str(), found)),
            }
        }
    }
    out
}

/// A marked member with the nodes it is, and the one writing the mark.
struct MarkedMember<'a> {
    input: IdempotentInput,
    parts: Vec<Part<'a>>,
    at: &'a Value,
}

fn mark_of<'a>(parts: &[Part<'a>]) -> Option<(IdempotentInputMark, &'a Value)> {
    parts
        .iter()
        .find_map(|(node, _)| Some((node.get(IDEMPOTENT_INPUT_ANNOTATION).and_then(read_idempotent_input)?, *node)))
}

/// Every marked member of an input contract, in the order the contract declares them.
pub fn idempotent_inputs_of<'a>(
    contract: &'a Value,
    external: Option<&ExternalSchemaResolver<'a>>,
) -> Vec<IdempotentInput> {
    marked_members(contract, external).into_iter().map(|marked| marked.input).collect()
}

fn marked_members<'a>(contract: &'a Value, external: Option<&ExternalSchemaResolver<'a>>) -> Vec<MarkedMember<'a>> {
    let mut out: Vec<MarkedMember<'a>> = Vec::new();
    if !contract.is_object() {
        return out;
    }
    for (member, parts) in members_of(contract, contract, external) {
        if let Some((mark, at)) = mark_of(&parts) {
            out.push(MarkedMember { input: IdempotentInput { member: member.to_string(), item: None, mark }, parts: parts.clone(), at });
        }
        for (part, document) in &parts {
            let Some(items) = part.get("items").filter(|items| items.is_object()) else { continue };
            for (item, item_parts) in members_of(items, document, external) {
                let Some((mark, at)) = mark_of(&item_parts) else { continue };
                if !out.iter().any(|each| each.input.member == member && each.input.item.as_deref() == Some(item)) {
                    let input = IdempotentInput { member: member.to_string(), item: Some(item.to_string()), mark };
                    out.push(MarkedMember { input, parts: item_parts, at });
                }
            }
        }
    }
    out
}

const BESIDE_DEFAULT: &str =
    "has a 'defaultAt' on a member with a 'default:' of its own, which decides before any place it names: keep one of the two";

/// Why the annotation on `node` is malformed, or `None` when it is not. `place` is where it is
/// written.
pub fn idempotent_input_problem(node: &Map<String, Value>, place: &str) -> Option<String> {
    let raw = node.get(IDEMPOTENT_INPUT_ANNOTATION)?;
    if let Some(mark) = read_idempotent_input(raw) {
        return (mark.default_at.is_some() && node.contains_key("default")).then(|| format!("'{place}' {BESIDE_DEFAULT}."));
    }
    let shape = "`x-telo-idempotent-input` is `true` or `{ enum, defaultAt? }`";
    let Some(map) = raw.as_object() else { return Some(format!("'{place}' marks nothing: {shape}.")) };
    if let Some(other) = map.keys().find(|key| !MARK_KEYS.contains(&key.as_str())) {
        return Some(format!("'{place}' declares '{other}', which it does not take: {shape}."));
    }
    Some(match map.get("enum") {
        None => format!("'{place}' declares no 'enum': {shape}."),
        Some(Value::Array(list)) if list.is_empty() => {
            format!("'{place}' has an empty 'enum', which no value satisfies: {shape}.")
        }
        Some(Value::Array(list)) if !list.iter().all(is_scalar) => {
            format!("'{place}' has an 'enum' holding something other than strings, numbers and booleans: {shape}.")
        }
        Some(Value::Array(_)) => {
            format!("'{place}' {}: {shape}.", map.get("defaultAt").and_then(default_at_problem).unwrap_or_default())
        }
        Some(_) => format!("'{place}' has an 'enum' that is not a list: {shape}."),
    })
}

/// Every malformed annotation in `schema`, written at `at` of its document.
pub fn idempotent_input_problems(schema: &Value, at: &[PathSegment]) -> Vec<IdempotentInputProblem> {
    let mut out = Vec::new();
    mark_places(schema, &mut at.to_vec(), &mut HashSet::new(), &mut |node, place| {
        if let Some(message) = node.as_object().and_then(|map| idempotent_input_problem(map, &place)) {
            out.push(IdempotentInputProblem { path: place, message });
        }
    });
    out
}

/// What is wrong with the marks of the input contract a kind declares or takes, beside the form of
/// each one written in it ([`idempotent_input_problems`]): a `defaultAt` on a member whose
/// `default:` another part of it declares, and one naming no member the kind's own schema
/// declares, a reference slot never crossed. A mark is reported where it is written in the contract
/// at `at`, and one a named shape writes — `named` says the contract is one — at `at` itself: the
/// shape knows no kind.
pub fn idempotent_contract_problems<'a>(
    contract: &'a Value,
    at: &[PathSegment],
    named: bool,
    external: Option<&ExternalSchemaResolver<'a>>,
    reach: Option<&KindPointerReach>,
) -> Vec<IdempotentInputProblem> {
    let mut places: HashMap<*const Value, String> = HashMap::new();
    if !named {
        mark_places(contract, &mut at.to_vec(), &mut HashSet::new(), &mut |node, place| {
            places.insert(node as *const Value, place);
        });
    }
    let mut out = Vec::new();
    for MarkedMember { input, parts, at: node } in marked_members(contract, external) {
        let Some(default_at) = &input.mark.default_at else { continue };
        let own = places.get(&(node as *const Value));
        let path = own.cloned().unwrap_or_else(|| render_value_path(at));
        let what = if own.is_some() {
            format!("'{path}'")
        } else {
            let member = &input.member;
            let marked = input.item.as_ref().map_or_else(|| member.clone(), |item| format!("{member}[].{item}"));
            format!("The mark on '{marked}' of '{path}'")
        };
        if node.get("default").is_none() && parts.iter().any(|(part, _)| part.get("default").is_some()) {
            out.push(IdempotentInputProblem { path: path.clone(), message: format!("{what} {BESIDE_DEFAULT}.") });
        }
        let Some(reach) = reach else { continue };
        let written = places_of(&node[IDEMPOTENT_INPUT_ANNOTATION]["defaultAt"]);
        for (segments, pointer) in default_at.iter().zip(written) {
            if pointer_targets(segments, reach, false).is_some_and(|targets| targets.is_empty()) {
                let pointer = pointer.as_str().unwrap_or_default();
                out.push(IdempotentInputProblem {
                    path: path.clone(),
                    message: format!(
                        "{what} has a 'defaultAt' naming '{pointer}', which no member the kind's 'schema:' declares: declare the field the controller falls back to, or name another."
                    ),
                });
            }
        }
    }
    out
}

/// Each node of `node` writing the annotation, with where it is written.
fn mark_places(
    node: &Value,
    path: &mut Vec<PathSegment>,
    seen: &mut HashSet<*const Value>,
    found: &mut dyn FnMut(&Value, String),
) {
    let Some(map) = node.as_object() else { return };
    if !seen.insert(node as *const Value) {
        return;
    }
    if map.contains_key(IDEMPOTENT_INPUT_ANNOTATION) {
        path.push(PathSegment::Key(IDEMPOTENT_INPUT_ANNOTATION.to_string()));
        let place = render_value_path(path);
        path.pop();
        found(node, place);
    }
    for_each_subschema(map, &mut |child, keys| {
        let depth = keys.len();
        path.extend(keys);
        mark_places(child, path, seen, found);
        path.truncate(path.len() - depth);
    });
}

/// Each subschema `node` nests, with the keys it sits under.
fn for_each_subschema(node: &Map<String, Value>, visit: &mut dyn FnMut(&Value, Vec<PathSegment>)) {
    let key = |text: &str| PathSegment::Key(text.to_string());
    for group in ["properties", "patternProperties", "$defs", "definitions"] {
        if let Some(children) = node.get(group).and_then(Value::as_object) {
            for (name, child) in children {
                visit(child, vec![key(group), key(name)]);
            }
        }
    }
    for single in ["additionalProperties", "not", "if", "then", "else", "contains"] {
        if let Some(child) = node.get(single) {
            visit(child, vec![key(single)]);
        }
    }
    match node.get("items") {
        Some(Value::Array(items)) => {
            for (index, item) in items.iter().enumerate() {
                visit(item, vec![key("items"), PathSegment::Index(index)]);
            }
        }
        Some(item) => visit(item, vec![key("items")]),
        None => {}
    }
    for group in ["oneOf", "anyOf", "allOf"] {
        if let Some(branches) = node.get(group).and_then(Value::as_array) {
            for (index, branch) in branches.iter().enumerate() {
                visit(branch, vec![key(group), PathSegment::Index(index)]);
            }
        }
    }
}
