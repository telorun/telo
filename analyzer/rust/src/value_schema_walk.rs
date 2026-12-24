//! The value/schema positional co-walk: a value and the schema typing it walked in tandem,
//! each schema node reaching each position reported to a reader. A PARTIAL twin of
//! `../../nodejs/src/value-schema-walk.ts`, reading only what it can decide:
//!
//! - a position is read through `$ref` (a `#…` pointer against the node's document, a named
//!   shape or a shared fragment through [`NamedShapes`]), every `allOf` member, and the one
//!   `oneOf` / `anyOf` branch whose `type` admits the written value — where several do, a
//!   reference does not resolve, or a node is an `x-telo-scope`, derives its schema from
//!   elsewhere or projects one, the position is [`Reading::opaque`], and Node's excluded
//!   branches are never visited;
//! - a node carrying `x-telo-ref` is a reference slot: reported, never descended;
//! - an object's member is typed by each node's `properties` entry, else its matching
//!   `patternProperties`, else its object `additionalProperties`, and a list's item by `items`;
//! - a value written as a tag is a boundary: its nodes are reported, nothing beneath it.

use std::borrow::Cow;

use serde_json::Value;
use telo_templating::is_tagged_sentinel;
use telorun_sdk_core::manifest_path::{concrete_path_of, ConcretePathKey};

use crate::manifest_navigation::resolve_schema_pointer;
use crate::named_shape_reading::NamedShapes;
use crate::ref_slot::ref_slot_kinds;
use crate::schema_pattern::schema_pattern;

/// One segment of a path into a value: a property name or a list index.
pub type PathSegment = ConcretePathKey;

/// `a.b[0].c`, `tokens["font.body"]` — the concrete path `data.path` and every kernel message use.
pub fn render_value_path(path: &[PathSegment]) -> String {
    concrete_path_of(path)
}

/// A schema node at a position: the node, the document its `#…` references resolve against,
/// and the module whose names it is written in.
#[derive(Debug, Clone)]
pub struct SchemaPlace<'s> {
    pub node: Cow<'s, Value>,
    pub root: &'s Value,
    pub module: Option<&'s str>,
    /// Read through a union branch, here or above: no `default:` here fills a value.
    pub beneath_union: bool,
}

impl<'s> SchemaPlace<'s> {
    /// A document's root, read in `module`.
    pub fn root_of(document: &'s Value, module: Option<&'s str>) -> Self {
        SchemaPlace { node: Cow::Borrowed(document), root: document, module, beneath_union: false }
    }

    /// The node at `keys` beneath this one, in the same document.
    pub fn at(&self, keys: &[&str]) -> Option<SchemaPlace<'s>> {
        let node = match &self.node {
            Cow::Borrowed(node) => Cow::Borrowed(navigate(node, keys)?),
            Cow::Owned(node) => Cow::Owned(navigate(node, keys)?.clone()),
        };
        Some(SchemaPlace { node, root: self.root, module: self.module, beneath_union: self.beneath_union })
    }
}

fn navigate<'v>(value: &'v Value, keys: &[&str]) -> Option<&'v Value> {
    keys.iter().try_fold(value, |node, key| match node {
        Value::Object(map) => map.get(*key),
        Value::Array(items) => items.get(key.parse::<usize>().ok()?),
        _ => None,
    })
}

/// The nodes reaching one position.
#[derive(Debug, Default)]
pub struct Reading<'s> {
    /// Every node read, the position's own first.
    pub nodes: Vec<SchemaPlace<'s>>,
    /// The reference slots among them.
    pub slots: Vec<SchemaPlace<'s>>,
    /// Some node could not be read: a union the value does not decide, a reference naming
    /// nothing readable, a scope, a schema derived from elsewhere.
    pub opaque: bool,
}

const OPAQUE_KEYS: [&str; 5] = [
    "x-telo-scope",
    "x-telo-schema-from",
    "x-telo-value-schema-from",
    "x-telo-schema-projection-from",
    "x-telo-schema-projection",
];

/// The nodes `places` reach for `value`, each once.
pub fn read_position<'s>(places: &[SchemaPlace<'s>], value: &Value, shapes: &NamedShapes<'s>) -> Reading<'s> {
    let mut reading = Reading::default();
    for place in places {
        expand(place.clone(), value, shapes, &mut reading);
    }
    reading
}

/// Whether two places are one schema node, read alike; a copied node is told by its content.
fn same_place(a: &SchemaPlace<'_>, b: &SchemaPlace<'_>) -> bool {
    a.beneath_union == b.beneath_union
        && std::ptr::eq(a.root, b.root)
        && match (&a.node, &b.node) {
            (Cow::Borrowed(a), Cow::Borrowed(b)) => std::ptr::eq(*a, *b),
            (a, b) => a == b,
        }
}

/// Reads `place` and every node of the same value it reaches. One met again says nothing more,
/// which is what ends a schema recursing in place, refused where it is declared.
fn expand<'s>(place: SchemaPlace<'s>, value: &Value, shapes: &NamedShapes<'s>, out: &mut Reading<'s>) {
    let Some(node) = place.node.as_object() else { return };
    if out.nodes.iter().chain(&out.slots).any(|met| same_place(met, &place)) {
        return;
    }
    if ref_slot_kinds(&place.node).is_some() {
        out.slots.push(place);
        return;
    }
    if OPAQUE_KEYS.iter().any(|key| node.contains_key(*key)) {
        out.opaque = true;
        return;
    }
    let reference = node.get("$ref").and_then(Value::as_str).map(str::to_string);
    let all_of = node.get("allOf").and_then(Value::as_array).map_or(0, Vec::len);
    let unions: Vec<(&'static str, usize)> = ["anyOf", "oneOf"]
        .into_iter()
        .filter_map(|key| node.get(key).and_then(Value::as_array).map(|branches| (key, branches.len())))
        .collect();
    out.nodes.push(place.clone());
    if let Some(reference) = reference {
        match follow_reference(&place, &reference, shapes) {
            Some(target) => expand(target, value, shapes, out),
            None => out.opaque = true,
        }
    }
    for index in 0..all_of {
        if let Some(member) = place.at(&["allOf", &index.to_string()]) {
            expand(member, value, shapes, out);
        }
    }
    for (key, count) in unions {
        match admitted_branch(&place, key, count, value, shapes) {
            Admitted::One(branch) => expand(branch, value, shapes, out),
            Admitted::None => {}
            Admitted::Undecided => out.opaque = true,
        }
    }
}

/// What `reference`, written at `place`, names.
pub fn follow_reference<'s>(place: &SchemaPlace<'s>, reference: &str, shapes: &NamedShapes<'s>) -> Option<SchemaPlace<'s>> {
    let beneath_union = place.beneath_union;
    if reference.starts_with('#') {
        let target = resolve_schema_pointer(place.root, reference).filter(|target| target.is_object())?;
        return Some(SchemaPlace { node: Cow::Borrowed(target), root: place.root, module: place.module, beneath_union });
    }
    let (node, root) = shapes.reference(reference, place.module)?;
    Some(SchemaPlace { node: Cow::Borrowed(node), root, module: place.module, beneath_union })
}

enum Admitted<'s> {
    One(SchemaPlace<'s>),
    None,
    Undecided,
}

/// The branch of the union under `key` at `place` whose `type`, past its own `$ref`, admits
/// the written `value` — Node's rule; where several do, nothing is read here, since Node
/// enters them only where their annotated sites agree.
fn admitted_branch<'s>(place: &SchemaPlace<'s>, key: &str, count: usize, value: &Value, shapes: &NamedShapes<'s>) -> Admitted<'s> {
    if is_tagged_sentinel(value) {
        return Admitted::Undecided;
    }
    let mut admitted = Vec::new();
    for index in 0..count {
        let Some(mut branch) = place.at(&[key, &index.to_string()]).filter(|branch| branch.node.is_object()) else { continue };
        branch.beneath_union = true;
        let typed = match branch.node.get("$ref").and_then(Value::as_str) {
            Some(reference) => match follow_reference(&branch, reference, shapes) {
                Some(target) => target.node.get("type").cloned(),
                None => return Admitted::Undecided,
            },
            None => branch.node.get("type").cloned(),
        };
        if admits(typed.as_ref(), value) {
            admitted.push(branch);
        }
    }
    match admitted.len() {
        0 => Admitted::None,
        1 => Admitted::One(admitted.remove(0)),
        _ => Admitted::Undecided,
    }
}

/// Whether a `type` admits `value`, an integer being a number too; no `type` admits all.
fn admits(types: Option<&Value>, value: &Value) -> bool {
    let actual = match value {
        Value::Null => "null",
        Value::Bool(_) => "boolean",
        Value::String(_) => "string",
        Value::Array(_) => "array",
        Value::Object(_) => "object",
        Value::Number(number) if number.as_f64().is_some_and(|n| n.fract() == 0.0) => "integer",
        Value::Number(_) => "number",
    };
    let named = |name: &Value| name.as_str().is_some_and(|name| name == actual || (name == "number" && actual == "integer"));
    match types {
        Some(Value::String(_)) => named(types.expect("a type")),
        Some(Value::Array(names)) => names.iter().any(named),
        _ => true,
    }
}

/// The nodes typing member `key` of an object the `nodes` reach — each node's `properties`
/// entry, else every pattern of its `patternProperties` matching the key, else its object
/// `additionalProperties` — and whether some node's pattern could not be read.
pub fn member_places<'s>(nodes: &[SchemaPlace<'s>], key: &str) -> (Vec<SchemaPlace<'s>>, bool) {
    let mut out = Vec::new();
    let mut opaque = false;
    for place in nodes {
        if place.node.get("properties").and_then(Value::as_object).is_some_and(|properties| properties.contains_key(key)) {
            out.extend(place.at(&["properties", key]).filter(|member| member.node.is_object()));
            continue;
        }
        let mut matched = false;
        if let Some(patterns) = place.node.get("patternProperties").and_then(Value::as_object) {
            for source in patterns.keys() {
                match schema_pattern(source, "u") {
                    Ok(pattern) if pattern.is_match(key) => {
                        matched = true;
                        out.extend(place.at(&["patternProperties", source]).filter(|member| member.node.is_object()));
                    }
                    Ok(_) => {}
                    Err(_) => opaque = true,
                }
            }
        }
        if !matched {
            out.extend(place.at(&["additionalProperties"]).filter(|additional| additional.node.is_object()));
        }
    }
    (out, opaque)
}

/// The nodes typing item `index` of a list the `nodes` reach, and whether some node types it
/// in a way this walk does not read (a tuple's `additionalItems`).
pub fn item_places<'s>(nodes: &[SchemaPlace<'s>], index: usize) -> (Vec<SchemaPlace<'s>>, bool) {
    let mut out = Vec::new();
    let mut opaque = false;
    for place in nodes {
        match place.node.get("items") {
            Some(Value::Object(_)) => out.extend(place.at(&["items"])),
            Some(Value::Array(_)) => match place.at(&["items", &index.to_string()]).filter(|item| item.node.is_object()) {
                Some(item) => out.push(item),
                None => opaque = true,
            },
            _ => {}
        }
    }
    (out, opaque)
}

/// What a walk reports: each node at each position, and each reference slot.
pub trait ValueSchemaReader<'s, 'v> {
    fn node(&mut self, value: &'v Value, path: &[PathSegment], place: &SchemaPlace<'s>);
    fn reference_slot(&mut self, value: &'v Value, path: &[PathSegment], slot: &SchemaPlace<'s>);
}

/// Walks `value`, at `path`, against `places`. At a resource's root (`resource_root`) `kind`
/// and `metadata` are not walked.
pub fn walk_value_schema<'s, 'v>(
    value: &'v Value,
    places: &[SchemaPlace<'s>],
    path: &mut Vec<PathSegment>,
    resource_root: bool,
    shapes: &NamedShapes<'s>,
    reader: &mut dyn ValueSchemaReader<'s, 'v>,
) {
    let reading = read_position(places, value, shapes);
    for place in &reading.nodes {
        reader.node(value, path, place);
    }
    if !reading.slots.is_empty() {
        for slot in &reading.slots {
            reader.reference_slot(value, path, slot);
        }
        return;
    }
    if is_tagged_sentinel(value) {
        return;
    }
    match value {
        Value::Object(members) => {
            for (key, member) in members {
                if resource_root && (key == "kind" || key == "metadata") {
                    continue;
                }
                let (typing, _) = member_places(&reading.nodes, key);
                if typing.is_empty() {
                    continue;
                }
                path.push(PathSegment::Key(key.clone()));
                walk_value_schema(member, &typing, path, false, shapes, reader);
                path.pop();
            }
        }
        Value::Array(items) => {
            for (index, item) in items.iter().enumerate() {
                let (typing, _) = item_places(&reading.nodes, index);
                if typing.is_empty() {
                    continue;
                }
                path.push(PathSegment::Index(index));
                walk_value_schema(item, &typing, path, false, shapes, reader);
                path.pop();
            }
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[derive(Default)]
    struct Recorded {
        nodes: Vec<(String, String)>,
        slots: Vec<String>,
    }

    impl<'s, 'v> ValueSchemaReader<'s, 'v> for Recorded {
        fn node(&mut self, _: &'v Value, path: &[PathSegment], place: &SchemaPlace<'s>) {
            if let Some(mark) = place.node.get("x-mark").and_then(Value::as_str) {
                self.nodes.push((render_value_path(path), mark.to_string()));
            }
        }
        fn reference_slot(&mut self, _: &'v Value, path: &[PathSegment], _: &SchemaPlace<'s>) {
            self.slots.push(render_value_path(path));
        }
    }

    fn walk(value: &Value, schema: &Value) -> Recorded {
        let shapes = NamedShapes::of_modules(std::iter::empty());
        let mut recorded = Recorded::default();
        walk_value_schema(value, &[SchemaPlace::root_of(schema, None)], &mut Vec::new(), true, &shapes, &mut recorded);
        recorded
    }

    /// Each position is read through `$ref`, `allOf` and the union branch the value decides;
    /// a slot is reported and never descended, and an undecided union reads no branch.
    #[test]
    fn reads_each_position_through_what_the_value_decides() {
        let schema = json!({
            "type": "object",
            "properties": {
                "one": { "$ref": "#/$defs/One" },
                "both": { "allOf": [{ "x-mark": "first" }, { "x-mark": "second" }] },
                "either": { "anyOf": [{ "type": "string", "x-mark": "text" }, { "type": "number", "x-mark": "number" }] },
                "open": { "anyOf": [{ "type": "string", "x-mark": "a" }, { "type": "string", "x-mark": "b" }] },
                "list": { "type": "array", "items": { "x-mark": "item" } },
                "map": { "additionalProperties": { "x-mark": "member" } },
                "slot": { "x-telo-ref": "A.B", "properties": { "inner": { "x-mark": "never" } } }
            },
            "$defs": { "One": { "x-mark": "one" } }
        });
        let value = json!({
            "kind": "A.Kind", "metadata": { "name": "a" },
            "one": "x", "both": 1, "either": 2, "open": "x", "list": ["a", "b"], "map": { "k": 1 },
            "slot": { "inner": "x" }
        });
        let recorded = walk(&value, &schema);
        let nodes: Vec<(&str, &str)> = recorded.nodes.iter().map(|(path, mark)| (path.as_str(), mark.as_str())).collect();
        assert_eq!(
            nodes,
            [("one", "one"), ("both", "first"), ("both", "second"), ("either", "number"), ("list[0]", "item"), ("list[1]", "item"), ("map.k", "member")]
        );
        assert_eq!(recorded.slots, ["slot"]);
    }

    /// A node met again at one value is read once, so a union or an `allOf` naming itself twice
    /// ends — two branches a hop deep into 64 would be 2^64 readings.
    #[test]
    fn reads_a_schema_naming_itself_twice_in_place_once() {
        for keyword in ["allOf", "anyOf", "oneOf"] {
            let schema = json!({
                "properties": { "b": { "$ref": "#/$defs/D" } },
                "$defs": { "D": { "x-mark": "d", keyword: [{ "$ref": "#/$defs/D" }, { "$ref": "#/$defs/D" }] } }
            });
            assert_eq!(walk(&json!({ "b": {} }), &schema).nodes, [("b".to_string(), "d".to_string())], "{keyword}");
        }
    }

    #[test]
    fn renders_a_path_as_messages_spell_it() {
        let path = [PathSegment::Key("a".into()), PathSegment::Index(0), PathSegment::Key("b".into())];
        assert_eq!(render_value_path(&path), "a[0].b");
    }
}
