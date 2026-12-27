//! A `default:` at a slot whose value type is held as an instance, filled decoded before
//! a validator fills defaults of its own. Mirrors `../../nodejs/src/value-type-defaults.ts`
//! (`valueTypeDefaultFiller`'s test, whether a schema declares such a default), the decoding
//! walk of `plain-literal-decoding.ts` a default is read through (`decodePlainLiterals`), and
//! the members half of that file's `mapTextLeaves`, which the kernel builds a value of a type
//! with members through.
//!
//! A validator writes a `default:` as the JSON it is, which the value type's assertion refuses
//! (a duration's `"5s"` is text). So where a schema declares such a default at any position the
//! one default rule fills (`schema_defaults.rs`), the rule fills every default of the value
//! first, decoded, and the validator finds each member present — every one, so an `if` is judged
//! on the value as the validator would have filled it. A schema declaring none is left to the
//! validator whole.
//!
//! What a value's nodes say through their references and `allOf` members is read on a work list, so
//! a walk here nests only as deep as the value.

use std::borrow::Cow;
use std::collections::{HashMap, HashSet};
use std::hash::{BuildHasher, RandomState};

use serde_json::{Map, Value};
use telo_templating::is_tagged_sentinel;
use telorun_cel_value::{CelHostValue, CelList, CelRecord, CelValue};
use telorun_sdk_core::plain_encoding::{base64url, cel_duration, rfc3339, url_text, PLAIN_ENCODINGS};
use telorun_sdk_core::value_type::{is_instance_slot, value_type_of};

use crate::members_value_slot::{members_slot_of, settles_at, MembersSlot};
use crate::schema_compat::{collected_property, resolve_ref_in, select_union_branch, ExternalSchemaResolver};
use crate::schema_defaults::{schema_defaults, LeadsToMarked, SchemaDefaultsOptions, SchemaPart};
use crate::schema_opaque_value::is_safe_integer;
use crate::schema_reference::{count_walk_steps, resolve_schema_reference};

/// Whether `schema` declares a default of a value type held as an instance at a position the
/// default rule fills — read once per schema, so a caller holding the answer pays nothing per
/// value.
pub fn declares_value_type_default(schema: &Value, external: Option<&ExternalSchemaResolver<'_>>) -> bool {
    let answers = LeadsToMarked::default();
    let holds_instance = |part: SchemaPart<'_>| holds_instance(part, external, &answers);
    schema_defaults(schema, SchemaDefaultsOptions { external, admits: Some(&holds_instance), ..Default::default() }).fills_any()
}

/// Whether a node's subtree holds a value type held as an instance, anywhere a decoding walk
/// reaches: a default there has something to decode. Remembered per node in `answers`.
fn holds_instance<'s: 'a, 'a>(start: SchemaPart<'a>, external: Option<&ExternalSchemaResolver<'s>>, answers: &LeadsToMarked) -> bool {
    answers.answer(start, |part, next| {
        let s = part.schema;
        if is_instance_slot(s) {
            return true;
        }
        let maps = ["properties", "patternProperties", "dependencies"].iter().filter_map(|key| s.get(key)?.as_object()).flat_map(Map::values);
        let lists = ["items", "allOf", "anyOf", "oneOf"].iter().filter_map(|key| s.get(key)?.as_array()).flatten();
        let singles = ["items", "additionalItems", "additionalProperties", "then", "else"].iter().filter_map(|key| s.get(key));
        next.extend(maps.chain(lists).chain(singles).filter(|child| child.is_object()).map(|schema| SchemaPart { schema, root: part.root }));
        let (schema, root) = resolve_ref_in(s, part.root, external);
        if !std::ptr::eq(schema, s) {
            next.push(SchemaPart { schema, root });
        }
        false
    })
}

/// A schema node with the document its references resolve against; owned where a union's branch
/// was merged over its shared base.
#[derive(Clone)]
pub(crate) struct Part<'a> {
    pub(crate) schema: Cow<'a, Value>,
    pub(crate) root: &'a Value,
}

impl<'a> Part<'a> {
    pub(crate) fn of(schema: &'a Value, root: &'a Value) -> Self {
        Self { schema: Cow::Borrowed(schema), root }
    }
}

/// `schema` with the reference it is followed, a node of its document kept a borrow of it.
fn entered<'s: 'a, 'a>(schema: Cow<'a, Value>, root: &'a Value, external: Option<&ExternalSchemaResolver<'s>>) -> Part<'a> {
    match schema {
        Cow::Borrowed(schema) => {
            let (schema, root) = resolve_ref_in(schema, root, external);
            Part::of(schema, root)
        }
        Cow::Owned(schema) => {
            let lookup = |id: &str| external.and_then(|resolve| resolve(id));
            let target = schema.get("$ref").and_then(Value::as_str).and_then(|reference| resolve_schema_reference(reference, Some(root), Some(&lookup)));
            match target {
                Some((schema, root)) => Part::of(schema, root),
                None => Part { schema: Cow::Owned(schema), root },
            }
        }
    }
}

fn expand_for<'s: 'a, 'a>(node: &Value, raw: &'a Part<'_>, external: Option<&ExternalSchemaResolver<'s>>) -> Vec<Part<'a>> {
    let (schema, root) = resolve_ref_in(&raw.schema, raw.root, external);
    let here = entered(select_union_branch(schema, node, root, external), root, external);
    conjuncts(Part::of(schema, root), here.clone(), node, external).unwrap_or_else(|| vec![here])
}

/// What `raw` say of `node`, each once: a part said again adds nothing, every reader taking the
/// first that answers it.
pub(crate) fn parts_for<'s: 'a, 'a>(node: &Value, raw: &'a [Part<'_>], external: Option<&ExternalSchemaResolver<'s>>) -> Vec<Part<'a>> {
    let mut met = MetParts::default();
    raw.iter().flat_map(|part| expand_for(node, part, external)).filter(|part| met.first_time(part)).collect()
}

/// The parts read at one value. A node of a document is told by its address, a merged branch by its
/// content — and so is any node set against one.
#[derive(Default)]
struct MetParts<'a> {
    nodes: HashSet<(*const Value, *const Value)>,
    /// The nodes no merged branch has been set against yet.
    unread: Vec<Part<'a>>,
    /// The other parts, by their document and content.
    by_content: HashMap<(*const Value, u64), Vec<Part<'a>>>,
    hasher: RandomState,
    holds_merged: bool,
}

impl<'a> MetParts<'a> {
    /// Adds `part`; whether it was not met before.
    fn first_time(&mut self, part: &Part<'a>) -> bool {
        count_walk_steps(1);
        let merged = matches!(part.schema, Cow::Owned(_));
        if !merged && !self.nodes.insert((part.root, &*part.schema)) {
            return false;
        }
        if !merged && !self.holds_merged {
            self.unread.push(part.clone());
            return true;
        }
        self.holds_merged = true;
        for known in std::mem::take(&mut self.unread) {
            self.by_content.entry((known.root, self.hasher.hash_one(&*known.schema))).or_default().push(known);
        }
        let alike = self.by_content.entry((part.root, self.hasher.hash_one(&*part.schema))).or_default();
        let met = alike.iter().any(|known| (merged || matches!(known.schema, Cow::Owned(_))) && known.schema == part.schema);
        if !met {
            alike.push(part.clone());
        }
        !met
    }
}

/// `schemaConjuncts`: `here` — what `written` is for `node` — and each `allOf` member, theirs
/// included, every member read in its parent's context through its references and union — or
/// `None` when a member cannot be read. One read at this value already says nothing more of it:
/// what ends the reading of a schema recursing in place, refused where it is declared.
fn conjuncts<'s: 'a, 'a>(written: Part<'a>, here: Part<'a>, node: &Value, external: Option<&ExternalSchemaResolver<'s>>) -> Option<Vec<Part<'a>>> {
    let mut met = MetParts::default();
    met.first_time(&written);
    met.first_time(&here);
    let mut pending = members_of(&here);
    let mut out = vec![here];
    while let Some((member, root)) = pending.pop() {
        if !member.is_object() {
            return None;
        }
        let read = entered(member, root, external);
        if read.schema.get("$ref").is_some_and(Value::is_string) {
            return None;
        }
        if !met.first_time(&read) {
            continue;
        }
        let branch = match read.schema {
            Cow::Borrowed(schema) => select_union_branch(schema, node, read.root, external),
            Cow::Owned(schema) => Cow::Owned(select_union_branch(&schema, node, read.root, external).into_owned()),
        };
        let part = entered(branch, read.root, external);
        pending.extend(members_of(&part));
        out.push(part);
    }
    Some(out)
}

/// The `allOf` members of `part` with the document they are written in, the first last.
fn members_of<'a>(part: &Part<'a>) -> Vec<(Cow<'a, Value>, &'a Value)> {
    match &part.schema {
        Cow::Borrowed(schema) => {
            let members = schema.get("allOf").and_then(Value::as_array).into_iter().flatten();
            members.rev().map(|member| (Cow::Borrowed(member), part.root)).collect()
        }
        Cow::Owned(schema) => {
            let members = schema.get("allOf").and_then(Value::as_array).into_iter().flatten();
            members.rev().map(|member| (Cow::Owned(member.clone()), part.root)).collect()
        }
    }
}

fn decode_text(schema: &Value, text: &str) -> CelValue {
    let decoded = value_type_of(schema).filter(|entry| !entry.live).and_then(|entry| {
        let encoding = PLAIN_ENCODINGS.iter().find(|e| Some(e.name) == entry.encoding.as_deref())?;
        Some(match encoding.name {
            "base64url" => CelValue::Bytes(base64url::decode(text)?.into()),
            "rfc3339" => CelValue::Timestamp(rfc3339::decode(text)?.into()),
            "cel-duration" => CelValue::Duration(cel_duration::decode(text)?.into()),
            "url-text" => CelValue::Host(CelHostValue::named(url_text::URL_TYPE_KEY, std::sync::Arc::new(url_text::read(text).ok()?)).ok()?),
            _ => return None,
        })
    });
    decoded.unwrap_or_else(|| CelValue::String(text.into()))
}

fn decode_integer(schema: &Value, value: f64) -> CelValue {
    let decoded = value_type_of(schema).filter(|entry| entry.integer_unit.is_some() && is_safe_integer(value)).and_then(|entry| {
        let text = format!("{}{}", telorun_cel_value::es_number(value), entry.integer_unit.as_deref()?);
        match decode_text(schema, &text) {
            CelValue::String(_) => None,
            decoded => Some(decoded),
        }
    });
    decoded.unwrap_or(CelValue::Double(value))
}

/// `composeLiteralMembers`: an object of a members type's members, built.
fn compose_members(schema: &Value, record: &Map<String, Value>) -> Option<CelValue> {
    let entry = value_type_of(schema)?;
    entry.members.as_ref()?;
    if entry.encoding.as_deref() != Some("url-text") || entry.binding.is_none() {
        return None;
    }
    let url = url_text::compose(record).ok()?;
    Some(CelValue::Host(CelHostValue::named(url_text::URL_TYPE_KEY, std::sync::Arc::new(url)).ok()?))
}

/// `decodePlainLiterals(value, schema)`: a written literal with every leaf at an instance
/// slot decoded, a tagged value left as written, read against `schema` as its own root.
pub fn decode_plain_literal(value: &Value, schema: &Value) -> CelValue {
    decode_plain_literal_in(value, schema, schema, None)
}

/// [`decode_plain_literal`], a reference out of `schema` read through `external`.
pub fn decode_plain_literal_with(value: &Value, schema: &Value, external: &ExternalSchemaResolver<'_>) -> CelValue {
    decode_plain_literal_in(value, schema, schema, Some(external))
}

/// `decodePlainLiterals`: a written literal with every leaf at an instance slot decoded,
/// `schema`'s own references resolving in `root`.
pub(crate) fn decode_plain_literal_in(value: &Value, schema: &Value, root: &Value, external: Option<&ExternalSchemaResolver<'_>>) -> CelValue {
    decode_plain_literals(value, &[Part::of(schema, root)], external)
}

const NOTHING: &Value = &Value::Null;

/// The part saying what the value IS — a value type's — else the first.
pub(crate) fn slot_of<'p, 'a>(parts: &'p [Part<'a>]) -> &'p Part<'a> {
    parts.iter().find(|part| value_type_of(&part.schema).is_some()).unwrap_or(&parts[0])
}

/// What `parts` say of a list's items; nothing, where none says it.
pub(crate) fn item_parts<'p>(parts: &'p [Part<'_>]) -> Vec<Part<'p>> {
    let mut each: Vec<Part<'p>> =
        parts.iter().filter_map(|part| Some(Part::of(part.schema.get("items").filter(|items| items.is_object())?, part.root))).collect();
    if each.is_empty() {
        each.push(Part::of(NOTHING, slot_of(parts).root));
    }
    each
}

/// What `parts` say of the member `key`.
pub(crate) fn member_parts<'p>(parts: &'p [Part<'_>], key: &str) -> Vec<Part<'p>> {
    parts
        .iter()
        .filter_map(|part| {
            let additional = || part.schema.get("additionalProperties").filter(|additional| additional.is_object()).map(Cow::Borrowed);
            Some(Part { schema: collected_property(&part.schema, key).or_else(additional)?, root: part.root })
        })
        .collect()
}

fn decode_plain_literals(node: &Value, raw: &[Part<'_>], external: Option<&ExternalSchemaResolver<'_>>) -> CelValue {
    let parts = parts_for(node, raw, external);
    let slot = slot_of(&parts);
    match node {
        Value::String(text) => return decode_text(&slot.schema, text),
        Value::Number(n) => return decode_integer(&slot.schema, n.as_f64().unwrap_or(f64::NAN)),
        Value::Null => return CelValue::Null,
        Value::Bool(b) => return CelValue::Bool(*b),
        _ => {}
    }
    // A reference slot holds a reference, and a tagged value is no literal.
    if parts.iter().any(|part| part.schema.get("x-telo-ref").is_some()) || is_tagged_sentinel(node) {
        return plain(node);
    }
    match node {
        Value::Array(items) => {
            let each = item_parts(&parts);
            CelValue::List(items.iter().map(|item| decode_plain_literals(item, &each, external)).collect::<CelList>())
        }
        Value::Object(entries) => {
            if let Some(built) = compose_members(&slot.schema, entries) {
                return built;
            }
            let mut record = CelRecord::new();
            for (key, item) in entries {
                let children = member_parts(&parts, key);
                let value = if children.is_empty() { plain(item) } else { decode_plain_literals(item, &children, external) };
                record.insert(key.as_str(), value);
            }
            CelValue::Record(record)
        }
        _ => plain(node),
    }
}

/// The members half of `mapTextLeaves`, as `buildMembersValues` walks a value: `settle` is
/// handed each value a slot whose value type declares members holds — text, a record of
/// members or a value of the type — with the slot's schema node and the value's JSON
/// Pointer, and answers what stands there instead. `written` is the value as plain JSON,
/// which chooses each union's branch; the walk stops at a reference slot.
pub fn map_members_slots(
    written: &Value,
    value: &CelValue,
    schema: &Value,
    settle: &mut dyn FnMut(&Value, &MembersSlot, &CelValue, &str) -> CelValue,
) -> CelValue {
    walk_members(written, value, &[Part::of(schema, schema)], "", settle)
}

fn walk_members(
    written: &Value,
    value: &CelValue,
    raw: &[Part<'_>],
    pointer: &str,
    settle: &mut dyn FnMut(&Value, &MembersSlot, &CelValue, &str) -> CelValue,
) -> CelValue {
    let parts = parts_for(written, raw, None);
    let slot = slot_of(&parts);
    if let Some(members) = members_slot_of(&slot.schema).filter(|members| settles_at(members, value)) {
        return settle(&slot.schema, &members, value, pointer);
    }
    if parts.iter().any(|part| part.schema.get("x-telo-ref").is_some()) {
        return value.clone();
    }
    match value {
        CelValue::List(items) => {
            let each = item_parts(&parts);
            let held = written.as_array();
            CelValue::List(
                items
                    .iter()
                    .enumerate()
                    .map(|(i, item)| {
                        let written = held.and_then(|held| held.get(i)).unwrap_or(&Value::Null);
                        walk_members(written, item, &each, &format!("{pointer}/{i}"), settle)
                    })
                    .collect::<CelList>(),
            )
        }
        CelValue::Record(record) => {
            let mut out = record.clone();
            for (key, item) in record.iter() {
                let children = member_parts(&parts, key);
                if children.is_empty() {
                    continue;
                }
                let written = written.get(key).unwrap_or(&Value::Null);
                let escaped = key.replace('~', "~0").replace('/', "~1");
                out.insert(key, walk_members(written, item, &children, &format!("{pointer}/{escaped}"), settle));
            }
            CelValue::Record(out)
        }
        other => other.clone(),
    }
}

/// A JSON literal as the plain value JavaScript holds: every number a double.
pub(crate) fn plain(node: &Value) -> CelValue {
    match node {
        Value::Null => CelValue::Null,
        Value::Bool(b) => CelValue::Bool(*b),
        Value::Number(n) => CelValue::Double(n.as_f64().unwrap_or(f64::NAN)),
        Value::String(s) => CelValue::String(s.as_str().into()),
        Value::Array(items) => CelValue::List(items.iter().map(plain).collect::<CelList>()),
        Value::Object(map) => {
            let mut record = CelRecord::new();
            for (k, v) in map {
                record.insert(k.as_str(), plain(v));
            }
            CelValue::Record(record)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// A member two `allOf` members give one definition is read against it once, so a value nested
    /// through it costs what its levels do.
    #[test]
    fn a_member_said_twice_is_read_once() {
        let next = json!({ "$ref": "#" });
        let schema = json!({ "allOf": [
            { "properties": { "next": next, "at": { "x-telo-type": "Telo.Duration" } } },
            { "properties": { "next": next } }
        ] });
        let read = |levels: usize| {
            let value = (0..levels).fold(json!({ "at": "5s" }), |value, _| json!({ "next": value }));
            let before = crate::schema_reference::walk_steps();
            let mut decoded = decode_plain_literal(&value, &schema);
            for key in std::iter::repeat_n("next", levels).chain(["at"]) {
                let CelValue::Record(record) = &decoded else { panic!("a record") };
                decoded = record.get(key).cloned().expect("the member written");
            }
            assert!(matches!(decoded, CelValue::Duration(_)));
            crate::schema_reference::walk_steps() - before
        };
        let counted = [16, 32, 64].map(read);
        assert!(counted.windows(2).all(|pair| 2 * pair[1] <= 5 * pair[0]), "{counted:?}");
    }

    /// A schema recursing in place is refused where it is declared.
    #[test]
    fn a_literal_at_a_schema_recursing_in_place_is_read_by_each_node_once() {
        let after = json!({ "properties": { "after": { "x-telo-type": "Telo.Duration" } } });
        let referenced = json!({ "allOf": [{ "$ref": "#" }, after] });
        // Each branch merged over its base is a node of its own, never met twice.
        let merged = json!({
            "type": "object",
            "properties": { "after": { "x-telo-type": "Telo.Duration" } },
            "allOf": [{ "type": "object", "oneOf": [{ "$ref": "#" }] }]
        });
        for schema in [referenced, merged] {
            let CelValue::Record(value) = decode_plain_literal(&json!({ "after": "5s", "other": 1 }), &schema) else { panic!("a record") };
            assert!(matches!(value.get("after"), Some(CelValue::Duration(_))), "{schema}");
            assert!(value.get("other") == Some(&CelValue::Double(1.0)), "{schema}");
        }
    }
}
