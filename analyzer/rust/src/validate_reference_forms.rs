//! The objects an author wrote at a reference slot as a reference: the legacy
//! `{ kind, name }` form and the `__ref` key. Mirrors the object-form half of
//! `../../nodejs/src/validate-reference-forms.ts`, worded as it is, and the
//! legacy reading of `../../nodejs/src/normalize-inline-resources.ts`: a
//! dependency's `{ kind, name }` is marked as the reference it means
//! ([`mark_legacy_references`]).
//!
//! [`validate_reference_forms`] reports them for the entry module as Node's analysis does.
//!
//! Only reference slots are judged — the nodes a kind's schema marks
//! `x-telo-ref`, found through `properties`, `additionalProperties`, `items`,
//! local `$ref`s and union and `allOf` branches — never a whole document: a
//! resource whose own kind declares a `name` field carries `kind` and `name` at
//! its root. Where a union gives a slot value branches beside its reference
//! branch, an object one of them accepts is a value, not a reference, and one
//! whose validation could not finish is the slot's `SCHEMA_NESTING_EXCEEDED`,
//! with no reference-form finding beside it.

use std::collections::HashSet;
use std::rc::Rc;

use serde_json::Value;
use telorun_sdk_core::manifest_path::append_concrete_key;

use telo_templating::is_tagged_sentinel;

use crate::module_identity::module_identity_of;
use crate::loaded_types::LoadedGraph;
use crate::definition_registration::DefinitionRegistration;
use crate::module_alias_scope::definition_in_scope;
use crate::quoted_place::with_quoted_path;
use crate::reference_field_map::{value_branches_accept, ValueBranchOutcome};
use crate::resolved_reference::{carries_reference_marker, declares_name_field, RESOLVED_REFERENCE_MARKER};
use crate::schema_compat::{collected_property, resolve_ref_in, union_branches};
use crate::schema_reference::{count_walk_steps, ComposedSchema, ComposedSchemas};
use crate::schema_validation::{schema_nesting_exceeded_message, ValidationUnfinished, SCHEMA_NESTING_EXCEEDED};
use crate::system_kinds::{is_module_document, skips_reference_forms};
use crate::types::{kind_of, name_of, AnalysisDiagnostic, DiagnosticData, DiagnosticResource};
use crate::kind_spelling::printed_kind_in;

const CODE: &str = "INVALID_REFERENCE_FORM";

/// Which spelling an author wrote.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReferenceForm {
    /// `{ kind, name }` for a kind whose schema declares no `name` field.
    Object,
    /// An object holding the `__ref` key.
    Marker,
}

/// One refused object, located for the message.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InvalidReferenceForm {
    /// The slot's path in the resource, `mounts[0].mount`.
    pub path: String,
    /// The same place as a JSON Pointer into the resource.
    pub pointer: String,
    pub form: ReferenceForm,
    /// The name it holds — the `!ref` repair names it.
    pub name: Option<String>,
}

/// A reference slot whose value branch could not finish validating the value it holds.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UnfinishedSlot {
    /// The slot's path in the resource, `mounts[0].mount`.
    pub path: String,
    /// The same place as a JSON Pointer into the resource.
    pub pointer: String,
    /// Why the validation could not finish.
    pub unfinished: ValidationUnfinished,
}

/// What the reference slots of one resource hold that is refused: the objects written as a
/// reference, and the slots whose value no validation could finish over.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ReferenceFormFindings {
    pub forms: Vec<InvalidReferenceForm>,
    pub unfinished: Vec<UnfinishedSlot>,
}

/// The sentence of a slot whose value branch could not finish validating its value.
pub fn nesting_exceeded_slot_message(label: &str, slot: &UnfinishedSlot) -> String {
    schema_nesting_exceeded_message(label, &format!("the value at '{}'", slot.path), slot.unfinished)
}

/// The reference spelling an author wrote, or `None` for an inline
/// declaration. `kind_declares_name` answers for the object's own `kind`, `None`
/// when that kind does not resolve — a `name` beside a misspelled kind is no
/// evidence of a reference.
pub fn authored_object_form(
    value: &Value,
    kind_declares_name: &dyn Fn(&str) -> Option<bool>,
) -> Option<(ReferenceForm, Option<String>)> {
    let object = value.as_object()?;
    let name = object.get("name").and_then(Value::as_str).map(str::to_string);
    if carries_reference_marker(value) {
        return Some((ReferenceForm::Marker, name));
    }
    let kind = object.get("kind").and_then(Value::as_str)?;
    let name = name?;
    (kind_declares_name(kind) == Some(false)).then_some((ReferenceForm::Object, Some(name)))
}

/// Every refused object at a reference slot of `resource`, its kind's author
/// schema being `schema`, and every slot whose value branch could not finish.
pub fn find_invalid_reference_forms(
    resource: &Value,
    schema: &Value,
    kind_declares_name: &dyn Fn(&str) -> Option<bool>,
) -> ReferenceFormFindings {
    let first = ComposedSchema::default();
    let mut walk = Walk { kind_declares_name, found: ReferenceFormFindings::default(), met: HashSet::new(), schemas: ComposedSchemas::from(&first), pending: Vec::new() };
    let root = Rc::new(Place { path: String::new(), pointer: String::new() });
    let fields = resource.as_object().into_iter().flatten().filter(|(key, _)| *key != "kind" && *key != "metadata");
    let fields = walk.members(fields, schema, schema, &root);
    walk.pending.extend(fields.into_iter().rev());
    while let Some(held) = walk.pending.pop() {
        walk.visit(held);
    }
    walk.found
}

/// Mark every legacy `{ kind, name }` at a reference slot of `resource` as the
/// resolved reference it means, in place, and return what is left refused: an
/// author-written `__ref` key, which only resolution may write. How a
/// dependency's documents are read — the entry's own refuse both spellings.
pub fn mark_legacy_references(
    resource: &mut Value,
    schema: &Value,
    kind_declares_name: &dyn Fn(&str) -> Option<bool>,
) -> Vec<InvalidReferenceForm> {
    let found = find_invalid_reference_forms(resource, schema, kind_declares_name);
    let mut refused = Vec::new();
    for form in found.forms {
        match form.form {
            ReferenceForm::Object => {
                if let Some(Value::Object(object)) = resource.pointer_mut(&form.pointer) {
                    // As the Node half marks one: the marker first, every key it
                    // holds kept, and the empty indexes every resolved reference carries.
                    let mut marked = serde_json::Map::with_capacity(object.len() + 2);
                    marked.insert(RESOLVED_REFERENCE_MARKER.to_string(), Value::Bool(true));
                    marked.extend(std::mem::take(object));
                    marked.insert("indexes".to_string(), Value::Array(Vec::new()));
                    *object = marked;
                }
            }
            ReferenceForm::Marker => refused.push(form),
        }
    }
    refused
}

/// The refusal, after the resource label — the Node analyzer's sentence.
pub fn reference_form_message(form: &InvalidReferenceForm) -> String {
    match form.form {
        ReferenceForm::Marker => format!(
            "'{RESOLVED_REFERENCE_MARKER}' at '{}' is not supported — it marks a reference the loader resolved; write a reference as '!ref {}'",
            form.path,
            form.name.as_deref().unwrap_or("<name>")
        ),
        ReferenceForm::Object => format!(
            "object reference '{{ kind, name }}' at '{}' is not supported; write it as '!ref {}'",
            form.path,
            form.name.as_deref().unwrap_or_default()
        ),
    }
}

/// Where a value sits: its path for the message and its JSON Pointer.
struct Place {
    path: String,
    pointer: String,
}

impl Place {
    fn index(&self, index: usize) -> Place {
        Place { path: format!("{}[{index}]", self.path), pointer: format!("{}/{index}", self.pointer) }
    }

    fn key(&self, key: &str) -> Place {
        Place { path: append_concrete_key(&self.path, key), pointer: format!("{}/{}", self.pointer, escape_pointer(key)) }
    }
}

fn escape_pointer(key: &str) -> String {
    key.replace('~', "~0").replace('/', "~1")
}

/// A value to read, with a schema node typing it and the document that node is written in.
struct Held<'a> {
    value: &'a Value,
    schema: &'a Value,
    root: &'a Value,
    at: Rc<Place>,
}

struct Walk<'a, 'k> {
    kind_declares_name: &'k dyn Fn(&str) -> Option<bool>,
    found: ReferenceFormFindings,
    /// Each value with the nodes read at it: one met again says nothing more, which is what ends a
    /// schema recursing in place, refused where it is declared.
    met: HashSet<(*const Value, *const Value)>,
    schemas: ComposedSchemas<'a>,
    pending: Vec<Held<'a>>,
}

impl<'a> Walk<'a, '_> {
    /// The `entries` of an object `schema` types, each with what the schema declares of it.
    fn members(&self, entries: impl Iterator<Item = (&'a String, &'a Value)>, schema: &'a Value, root: &'a Value, at: &Rc<Place>) -> Vec<Held<'a>> {
        let additional = schema.get("additionalProperties").filter(|additional| additional.is_object());
        let member = |(key, value): (&'a String, &'a Value)| {
            let schema = collected_property(schema, key).map(|declared| self.schemas.hold(declared)).or(additional)?;
            Some(Held { value, schema, root, at: Rc::new(at.key(key)) })
        };
        entries.filter_map(member).collect()
    }

    fn visit(&mut self, Held { value, schema, root, at }: Held<'a>) {
        count_walk_steps(1);
        let (here, root) = resolve_ref_in(schema, root, None);
        if !self.met.insert((value, here)) {
            return;
        }
        let found = &mut self.found;
        if here.get("x-telo-ref").is_some() {
            if let Some((form, name)) = authored_object_form(value, self.kind_declares_name) {
                if !found.forms.iter().any(|existing| existing.path == at.path) {
                    found.forms.push(InvalidReferenceForm { path: at.path.clone(), pointer: at.pointer.clone(), form, name });
                }
            }
            return;
        }
        let branches = union_branches(here).unwrap_or_default();
        // A union delegating its reference constraint to a branch: an object a
        // value branch accepts is that value, so the reference branches beside
        // it are not asked about it; one no branch could finish validating is
        // the slot's own finding.
        let outcome = if branches.iter().any(|branch| branch.get("x-telo-ref").is_some())
            && value.is_object()
            && !is_tagged_sentinel(value)
        {
            value_branches_accept(branches.iter().copied().filter(|branch| branch.get("x-telo-ref").is_none()), root, value)
        } else {
            ValueBranchOutcome::Refuses
        };
        if let ValueBranchOutcome::Unfinished(unfinished) = outcome {
            if !found.unfinished.iter().any(|slot| slot.path == at.path) {
                found.unfinished.push(UnfinishedSlot { path: at.path.clone(), pointer: at.pointer.clone(), unfinished });
            }
            return;
        }
        let as_value = outcome == ValueBranchOutcome::Accepts;
        let members = here.get("allOf").and_then(Value::as_array).into_iter().flatten();
        let parts = branches.into_iter().filter(|branch| !(as_value && branch.get("x-telo-ref").is_some())).chain(members);
        let mut next: Vec<Held> = parts.map(|schema| Held { value, schema, root, at: at.clone() }).collect();
        match value {
            Value::Array(items) => {
                let item = here.get("items");
                next.extend(items.iter().enumerate().filter_map(|(index, value)| Some(Held { value, schema: item?, root, at: Rc::new(at.index(index)) })));
            }
            Value::Object(entries) => next.extend(self.members(entries.iter(), here, root, &at)),
            _ => {}
        }
        self.pending.extend(next.into_iter().rev());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn forms(resource: Value) -> Vec<(String, ReferenceForm)> {
        let schema = json!({
            "type": "object",
            "properties": {
                "label": { "type": "object" },
                "mounts": {
                    "type": "array",
                    "items": { "$ref": "#/$defs/Mount" }
                }
            },
            "$defs": { "Mount": { "type": "object", "properties": { "mount": { "x-telo-ref": "Self.Api" } } } }
        });
        let declares = |kind: &str| match kind {
            "Self.Api" => Some(false),
            "Self.Named" => Some(true),
            _ => None,
        };
        find_invalid_reference_forms(&resource, &schema, &declares)
            .forms
            .into_iter()
            .map(|form| (form.path, form.form))
            .collect()
    }

    #[test]
    fn refuses_the_object_form_of_a_kind_without_a_name_field() {
        let resource = json!({ "mounts": [{ "mount": { "kind": "Self.Api", "name": "usersApi" } }] });
        assert_eq!(forms(resource), vec![("mounts[0].mount".to_string(), ReferenceForm::Object)]);
    }

    #[test]
    fn reads_a_kind_declaring_a_name_field_as_a_declaration() {
        let resource = json!({ "mounts": [{ "mount": { "kind": "Self.Named", "name": "house" } }] });
        assert!(forms(resource).is_empty());
    }

    #[test]
    fn refuses_an_authored_marker() {
        let resource = json!({ "mounts": [{ "mount": { "__ref": true, "kind": "Self.Named", "name": "house" } }] });
        assert_eq!(forms(resource), vec![("mounts[0].mount".to_string(), ReferenceForm::Marker)]);
    }

    /// Only a reference slot is judged — plain data holding `kind` and `name`,
    /// and the resource's own root, are not.
    #[test]
    fn judges_no_place_but_a_reference_slot() {
        let resource = json!({
            "kind": "Self.Named",
            "name": "house",
            "label": { "kind": "Self.Api", "name": "data" }
        });
        assert!(forms(resource).is_empty());
    }

    #[test]
    fn marks_the_legacy_form_and_leaves_the_marker_refused() {
        let schema = json!({
            "type": "object",
            "properties": {
                "a": { "x-telo-ref": "Self.Api" },
                "b": { "x-telo-ref": "Self.Api" },
                "c": { "x-telo-ref": "Self.Api" }
            }
        });
        let declares = |kind: &str| match kind {
            "Self.Api" => Some(false),
            "Self.Named" => Some(true),
            _ => None,
        };
        let mut resource = json!({
            "a": { "kind": "Self.Api", "name": "usersApi" },
            "b": { "kind": "Self.Named", "name": "house" },
            "c": { "__ref": true, "kind": "Self.Api", "name": "usersApi" }
        });
        let refused = mark_legacy_references(&mut resource, &schema, &declares);
        assert_eq!(
            resource["a"],
            json!({ "__ref": true, "kind": "Self.Api", "name": "usersApi", "indexes": [] })
        );
        assert_eq!(resource["b"], json!({ "kind": "Self.Named", "name": "house" }));
        assert_eq!(
            refused.into_iter().map(|form| (form.pointer, form.form)).collect::<Vec<_>>(),
            vec![("/c".to_string(), ReferenceForm::Marker)]
        );
    }

    /// Where a union gives a slot a value branch beside its reference branch,
    /// an object the value branch accepts is a value.
    #[test]
    fn leaves_an_object_a_value_branch_accepts() {
        let schema = json!({
            "type": "object",
            "properties": {
                "type": {
                    "anyOf": [
                        { "type": "object", "required": ["kind", "name", "length"] },
                        { "x-telo-ref": "Self.Api" }
                    ]
                }
            }
        });
        let declares = |_: &str| Some(false);
        let value = json!({ "type": { "kind": "Self.Api", "name": "text", "length": 3 } });
        let reference = json!({ "type": { "kind": "Self.Api", "name": "usersApi" } });
        assert!(find_invalid_reference_forms(&value, &schema, &declares).forms.is_empty());
        assert_eq!(find_invalid_reference_forms(&reference, &schema, &declares).forms.len(), 1);
    }
}

/// The objects written as a reference among a module document's `targets:` — an entry
/// that is itself a reference, or an inline step's `invoke:`.
pub fn target_reference_forms(
    document: &Value,
    kind_declares_name: &dyn Fn(&str) -> Option<bool>,
) -> Vec<InvalidReferenceForm> {
    let Some(targets) = document.get("targets").and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut found = Vec::new();
    for (index, target) in targets.iter().enumerate() {
        let (value, path, pointer) = match target.get("invoke") {
            Some(invoke) if target.get("kind").is_none() => {
                (invoke, format!("targets[{index}].invoke"), format!("/targets/{index}/invoke"))
            }
            _ => (target, format!("targets[{index}]"), format!("/targets/{index}")),
        };
        if let Some((form, name)) = authored_object_form(value, kind_declares_name) {
            found.push(InvalidReferenceForm { path, pointer, form, name });
        }
    }
    found
}

/// `INVALID_REFERENCE_FORM` for every object an author wrote as a reference in the entry
/// module, and `SCHEMA_NESTING_EXCEEDED` for every slot whose value branch could not finish
/// validating its value — a dependency's are not the consumer's to fix, and the kernel
/// refuses only an author-written `__ref` key and such a slot there, when an import loads the
/// library. A resource is judged against the definition its kind names in the entry module's
/// scope (`definition_in_scope`), by that definition's own schema; one whose kind resolves to
/// nothing, or to a definition with no schema here, is not judged.
pub fn validate_reference_forms(graph: &LoadedGraph, registration: &DefinitionRegistration) -> Vec<AnalysisDiagnostic> {
    let file = &graph.entry().owner;
    let module = module_identity_of(graph, &graph.root_source);
    let DefinitionRegistration { registry, aliases, aliases_by_module, .. } = registration;
    let definition = |kind: &str| definition_in_scope(registry, kind, module, aliases, aliases_by_module);
    let declares_name = |kind: &str| {
        // A kind specializing another may declare `name` through its chain: undecided.
        definition(kind)
            .filter(|definition| !definition.specializes_a_kind())
            .map(|definition| declares_name_field(definition.schema().unwrap_or(&Value::Null)))
    };
    let mut diagnostics = Vec::new();
    for document in file.documents() {
        let Some(kind) = kind_of(document) else { continue };
        if skips_reference_forms(kind) {
            continue;
        }
        let found = if is_module_document(kind) {
            ReferenceFormFindings { forms: target_reference_forms(document, &declares_name), unfinished: Vec::new() }
        } else {
            let Some(schema) = definition(kind).and_then(|definition| definition.schema()) else {
                continue;
            };
            find_invalid_reference_forms(document, schema, &declares_name)
        };
        let name = name_of(document).unwrap_or_default();
        let at = |path: &str| DiagnosticData {
            resource: Some(DiagnosticResource { kind: kind.to_string(), name: name.to_string() }),
            file_path: Some(file.source.clone()),
            path: Some(path.to_string()),
            ..Default::default()
        };
        for slot in &found.unfinished {
            let diagnostic = AnalysisDiagnostic::error(
                SCHEMA_NESTING_EXCEEDED,
                nesting_exceeded_slot_message(&format!("{}/{name}", printed_kind_in(kind, None)), slot),
                at(&slot.path),
            );
            diagnostics.push(with_quoted_path(diagnostic, &slot.path));
        }
        for form in found.forms {
            let diagnostic = AnalysisDiagnostic::error(
                CODE,
                format!("{}/{name}: {}", printed_kind_in(kind, None), reference_form_message(&form)),
                DiagnosticData {
                    resource: Some(DiagnosticResource { kind: kind.to_string(), name: name.to_string() }),
                    file_path: Some(file.source.clone()),
                    path: Some(form.path.clone()),
                    ..Default::default()
                },
            );
            diagnostics.push(with_quoted_path(diagnostic, &form.path));
        }
    }
    diagnostics
}
