//! What an omitted argument map is judged as — the one reader of an argument map's `default:`.
//! Mirrors `../../nodejs/src/argument-map-default.ts`.
//!
//! A call's argument map is paired with its target by a reference slot's `x-telo-ref` `inputs:`
//! pointer, or by a step item's property marked `x-telo-topology-role: inputs`. Where the author
//! writes none, the dispatcher sends exactly the `default:` that property declares, so the call site
//! is judged as that literal. A property that may be omitted therefore declares one, as a literal
//! object; a required one is never omitted and needs none.
//!
//! Schemas are read with their manifest fragments expanded, as Node's loader hands them over.

use serde_json::Value;
use telo_templating::{expansion_tag_of, is_tagged_sentinel};

use crate::manifest_schemas::{localized_fragment_body, localized_fragment_name};
use crate::reach_sites::{declared_argument_maps, EnclosedProperty};
use crate::schema_error_report::json_stringify;
use crate::schema_walk::{resolve_local_ref, topology_role_of};
use crate::step_slot::read_step_slot;

/// What a paired argument-map property says about an omitted map.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum ArgumentMapDefault<'s> {
    NeverOmitted,
    Literal(&'s Value),
    Refused(DefaultRefusal<'s>),
}

/// Why a property that may be omitted has no literal to be judged as.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum DefaultRefusal<'s> {
    Undeclared,
    Missing,
    NotLiteral(&'s Value),
}

/// True for a JSON object made of literals alone: no tag anywhere inside it.
pub fn is_literal_object(value: &Value) -> bool {
    value.is_object() && is_literal(value)
}

fn is_literal(value: &Value) -> bool {
    match value {
        Value::Array(items) => items.iter().all(is_literal),
        Value::Object(map) => !is_tagged_sentinel(value) && expansion_tag_of(value).is_none() && map.values().all(is_literal),
        _ => true,
    }
}

/// How an omitted map at a property is judged.
pub fn read_argument_map_default<'s>(property: &EnclosedProperty<'s>) -> ArgumentMapDefault<'s> {
    match property.default {
        _ if property.required => ArgumentMapDefault::NeverOmitted,
        _ if !property.declared => ArgumentMapDefault::Refused(DefaultRefusal::Undeclared),
        None => ArgumentMapDefault::Refused(DefaultRefusal::Missing),
        Some(written) if !is_literal_object(written) => ArgumentMapDefault::Refused(DefaultRefusal::NotLiteral(written)),
        Some(default) => ArgumentMapDefault::Literal(default),
    }
}

/// A step item's argument-map field, and the property it declares.
pub struct StepArgumentMap<'s> {
    pub field: &'s str,
    pub property: EnclosedProperty<'s>,
    /// Where the property is written, relative to the root, when it is written in it.
    pub location: Option<String>,
}

/// The field of a step item marked `x-telo-topology-role: inputs`, with what its declarations say: the
/// item itself, written at `item_location`, and each `oneOf` / `anyOf` / `allOf` branch, local and
/// built-in references followed against `root`. The last field marked is the one a step's arguments
/// are read from.
pub fn step_argument_map_of<'s>(item_schema: &'s Value, root: &'s Value, item_location: Option<&str>) -> Option<StepArgumentMap<'s>> {
    let enter = |raw: &'s Value, location: Option<String>| -> (&'s Value, Option<String>) {
        if let Some((name, body)) = localized_fragment_name(raw).and_then(|name| Some((name, localized_fragment_body(name)?))) {
            return (body, Some(format!("$defs.telo:{name}")));
        }
        let location = match raw.get("$ref").and_then(Value::as_str) {
            Some(reference) => reference.strip_prefix("#/").map(|pointer| pointer.replace('/', ".")),
            None => location,
        };
        (resolve_local_ref(raw, root), location)
    };
    let mut candidates = vec![enter(item_schema, item_location.map(str::to_string))];
    let (base, base_location) = candidates[0].clone();
    for key in ["oneOf", "anyOf", "allOf"] {
        let variants = base.get(key).and_then(Value::as_array).into_iter().flatten().enumerate();
        candidates.extend(variants.filter(|(_, variant)| variant.is_object()).map(|(i, variant)| {
            enter(variant, base_location.as_ref().map(|at| format!("{at}.{key}[{i}]")))
        }));
    }
    let marked = candidates.iter().filter_map(|(node, _)| node.get("properties")?.as_object()).flatten();
    let field = marked.filter(|(_, property)| topology_role_of(property) == Some("inputs")).map(|(key, _)| key.as_str()).last()?;
    let mut property = EnclosedProperty::default();
    let mut location = None;
    for (node, at) in &candidates {
        property.required |= node.get("required").and_then(Value::as_array).is_some_and(|required| required.iter().any(|each| each == field));
        let Some(written) = node.get("properties").and_then(|properties| properties.get(field)).filter(|written| written.is_object()) else { continue };
        if !property.declared {
            property.declared = true;
            property.node = Some(written);
            location = at.as_ref().map(|at| format!("{at}.properties.{field}"));
        }
        property.default = property.default.or_else(|| written.get("default")).or_else(|| enter(written, None).0.get("default"));
    }
    Some(StepArgumentMap { field, property, location })
}

/// An argument-map property a kind may let be omitted without declaring the literal it is judged as.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ArgumentMapDefaultProblem {
    /// Where, in the kind's `schema`, the property — or the slot pairing it — is written.
    pub location: String,
    pub message: String,
}

/// Every paired argument-map property of a kind's own `schema` that may be omitted and declares no
/// literal object `default:`.
pub fn argument_map_default_problems(schema: &Value) -> Vec<ArgumentMapDefaultProblem> {
    let mut out = Vec::new();
    let mut judge = |property: &EnclosedProperty, location: String, pairing: String| {
        if let ArgumentMapDefault::Refused(refusal) = read_argument_map_default(property) {
            out.push(ArgumentMapDefaultProblem { location, message: problem_message(&pairing, refusal) });
        }
    };
    for map in declared_argument_maps(schema) {
        let pairing = format!("The argument map of the reference slot at '{}' (its 'inputs: {}')", map.slot_location, map.pointer);
        judge(&map.property, map.property_location.unwrap_or(map.slot_location), pairing);
    }
    for (field_name, field_schema) in schema.get("properties").and_then(Value::as_object).into_iter().flatten() {
        let Some(items) = field_schema.get("items").filter(|items| items.is_object() && read_step_slot(field_schema).is_some()) else { continue };
        let at = format!("properties.{field_name}.items");
        let Some(map) = step_argument_map_of(items, schema, Some(&at)) else { continue };
        judge(&map.property, map.location.unwrap_or(at), format!("The argument map of each step in '{field_name}' (its '{}')", map.field));
    }
    out
}

fn problem_message(pairing: &str, refusal: DefaultRefusal) -> String {
    let what = match refusal {
        DefaultRefusal::Undeclared => "names no property the enclosing object declares, so an omitted map has no default to be judged as.".to_string(),
        DefaultRefusal::Missing => "may be omitted but declares no 'default:'.".to_string(),
        DefaultRefusal::NotLiteral(written) => format!("declares 'default: {}', which is not a literal object.", describe_written(written)),
    };
    format!(
        "{pairing} {what} An omitted argument map is dispatched — and judged — as the default its property declares, so a property that may be omitted declares one, as a literal object (usually 'default: {{}}'), or lists itself in 'required'."
    )
}

fn describe_written(value: &Value) -> String {
    match is_tagged_sentinel(value) {
        true => format!("!{} {}", value["engine"].as_str().unwrap_or_default(), json_stringify(value.get("source"))),
        false => json_stringify(Some(value)),
    }
}
