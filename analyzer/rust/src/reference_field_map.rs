//! Whether a value at a reference slot is one of the slot's VALUE branches — a storage class
//! beside a `!ref`, so it is a value and not a malformed reference. Mirrors the value-branch half
//! of `../../nodejs/src/reference-field-map.ts` (`satisfiesValueBranch`, `isValueAtSlot`); the
//! rest of that file, the reference field map itself, has no twin here yet. A slot's value is
//! judged through the registry's schema store; [`value_branch_accepts`], a branch judged on an
//! instance holding no registration, is the reference-form pass's. As in Node, the reach reader
//! never asks it: inline extraction does, at each site holding an inline declaration. A tag in a
//! value stands in as its slot's typed placeholder, a `!ref` as written.

use serde_json::Value;

use crate::schema_at_pointer::schema_within_document;
use crate::schema_compat::substitute_cel_fields;
use crate::schema_in_place_cycle::{recurses_in_place, written_references};
use crate::definition_registry::DefinitionRegistry;
use crate::definition_schema_store::{CompileAnswer, StoreValidation};
use crate::kind_declaration::Synthesized;
use crate::schema_validation::{cel_value_of, check_value_depth, SchemaValidation, SchemaValidationConfiguration, ValidationUnfinished};
use crate::stand_in_findings::StandIns;
use crate::value_type_defaults::plain;

/// Whether a value branch takes a value: it accepts it, refuses it, or the validation could not
/// finish and holds no verdict either way.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ValueBranchOutcome {
    Accepts,
    Refuses,
    Unfinished(ValidationUnfinished),
}

/// Whether one value branch of a union accepts `value`, the branch read where it sits in
/// `root`, the document it was written in, so a `#` or `#/$defs/…` it writes names that
/// document's node (`schema_at_pointer`). A branch that does not compile accepts nothing; its
/// compile failure is reported where the schema is declared. A branch recursing in place
/// accepts the value: its declaration is refused (`SCHEMA_IN_PLACE_CYCLE`), and nothing is
/// validated against it.
pub fn value_branch_accepts(branch: &Value, root: &Value, value: &Value) -> ValueBranchOutcome {
    let local = written_references(branch).iter().any(|written| written.reference == "#" || written.reference.starts_with("#/"));
    let schema = if local { schema_within_document(branch, root) } else { branch.clone() };
    if recurses_in_place(&schema, &|_| None) {
        return ValueBranchOutcome::Accepts;
    }
    let mut validation = SchemaValidation::new(SchemaValidationConfiguration::Analysis);
    let Ok(compiled) = validation.compile(&schema) else { return ValueBranchOutcome::Refuses };
    let value = cel_value_of(value);
    match check_value_depth(&value).and_then(|()| compiled.validate(&value)) {
        Ok(result) if result.valid => ValueBranchOutcome::Accepts,
        Ok(_) => ValueBranchOutcome::Refuses,
        Err(error) => ValueBranchOutcome::Unfinished(ValidationUnfinished::of(&error)),
    }
}

/// Any of several branches: accepts when one accepts, else unfinished when one could not finish,
/// else refuses — each asked in order, none after the first that accepts.
pub fn value_branches_accept<'b>(
    branches: impl IntoIterator<Item = &'b Value>,
    root: &Value,
    value: &Value,
) -> ValueBranchOutcome {
    let mut unfinished = None;
    for branch in branches {
        match value_branch_accepts(branch, root, value) {
            ValueBranchOutcome::Accepts => return ValueBranchOutcome::Accepts,
            ValueBranchOutcome::Unfinished(cause) => unfinished = unfinished.or(Some(cause)),
            ValueBranchOutcome::Refuses => {}
        }
    }
    unfinished.map_or(ValueBranchOutcome::Refuses, ValueBranchOutcome::Unfinished)
}

/// One slot at a concrete site, as `isValueAtSlot` reads it: the value branches its own node
/// unions, each value alternative with the union members it diverged through and the value at
/// each member's position (none where the site has no such position), and the document they are
/// written in.
pub struct SlotValueBranches<'s, 'v> {
    pub own: Vec<&'s Value>,
    pub alternatives: Vec<(&'s Value, Option<Vec<(&'s Value, &'v Value)>>)>,
    pub document: &'s Value,
}

/// What a branch leaf stands the tags of its value in for, as Node's plan names it.
#[derive(Clone, Copy)]
enum Substitutes {
    /// Nothing: the value is judged as written.
    AsWritten,
    /// What the branch, as it is validated, asks — a slot node's own branch (`valueBranchSchema`).
    AsValidated,
    /// What the branch, as it is declared, asks — a union member an alternative diverged through.
    AsDeclared,
}

/// One value branch held to a value through the registry's schema store, as Node's plan judges a
/// branch leaf: compiled first, a branch that does not compile refusing it, and only whether it
/// accepts read. The branch is read where it sits in `root`, the document it was written in.
/// `substitutes` says how each tag in the value stands in, reading through no named shape and
/// decoding no literal, references of either schema resolving in `root`.
/// `Err` where the store cannot judge it: it reaches a kind whose schema is not derived here,
/// synthesized as the error says.
fn value_branch_judged(defs: &DefinitionRegistry, branch: &Value, root: &Value, value: &Value, substitutes: Substitutes) -> Result<ValueBranchOutcome, Synthesized> {
    let local = written_references(branch).iter().any(|written| written.reference == "#" || written.reference.starts_with("#/"));
    let schema = if local { schema_within_document(branch, root) } else { branch.clone() };
    match defs.schema_compile_error(&schema) {
        CompileAnswer::Error(_) => return Ok(ValueBranchOutcome::Refuses),
        CompileAnswer::NotRead(why) => return Err(why),
        CompileAnswer::Compiles => {}
    }
    let mut stand_ins = StandIns::new();
    let written = plain(value);
    let value = match substitutes {
        Substitutes::AsWritten => written,
        Substitutes::AsValidated => substitute_cel_fields(&written, &schema, Some(root), None, &mut stand_ins),
        Substitutes::AsDeclared => substitute_cel_fields(&written, branch, Some(root), None, &mut stand_ins),
    };
    match defs.validate_with_refs(&value, &schema, stand_ins) {
        StoreValidation::Finished(issues) if issues.is_empty() => Ok(ValueBranchOutcome::Accepts),
        StoreValidation::Finished(_) => Ok(ValueBranchOutcome::Refuses),
        StoreValidation::Unfinished(error) => Ok(ValueBranchOutcome::Unfinished(ValidationUnfinished::of(&error))),
        StoreValidation::NotRead(why) => Err(why),
    }
}

/// `isValueAtSlot`: whether the value at a reference site is one of its slots' value branches —
/// a branch of a slot node's own union, or a pattern-level alternative whose union members all
/// accept the value at their union's position — each branch judged through the registry's schema
/// store. `Err` where a branch reaches a kind whose schema is not derived here, synthesized as the
/// error says (a need type, 3e-20; a keyed translations declaration, 3d-16).
pub fn value_at_slot(value: &Value, slots: &[SlotValueBranches], defs: &DefinitionRegistry) -> Result<ValueBranchOutcome, Synthesized> {
    let node_unions_value = slots.iter().any(|slot| !slot.own.is_empty());
    if node_unions_value && !matches!(value, Value::Object(_) | Value::Array(_) | Value::Null) {
        return Ok(ValueBranchOutcome::Accepts);
    }
    let unread: std::cell::Cell<Option<Synthesized>> = std::cell::Cell::new(None);
    let leaf = |branch: &Value, at: &Value, document: &Value, substitutes: Substitutes| match value_branch_judged(defs, branch, document, at, substitutes) {
        Ok(outcome) => outcome,
        Err(why) => {
            unread.set(unread.get().or(Some(why)));
            ValueBranchOutcome::Refuses
        }
    };
    let verdict = any(slots.iter().map(|slot| {
        let own = any(slot.own.iter().map(|branch| leaf(branch, value, slot.document, Substitutes::AsValidated)));
        let alternatives = any(slot.alternatives.iter().map(|(node, members)| match members {
            None => ValueBranchOutcome::Refuses,
            Some(members) => all([leaf(node, value, slot.document, Substitutes::AsWritten), all(members.iter().map(|(member, at)| leaf(member, at, slot.document, Substitutes::AsDeclared)))]),
        }));
        any([own, alternatives])
    }));
    match unread.get() {
        Some(why) => Err(why),
        None => Ok(verdict),
    }
}

/// `judgePlan`'s `any`: accepts at the first that accepts, else the first unfinished, else refuses.
fn any(verdicts: impl IntoIterator<Item = ValueBranchOutcome>) -> ValueBranchOutcome {
    let mut unfinished = None;
    for verdict in verdicts {
        match verdict {
            ValueBranchOutcome::Accepts => return ValueBranchOutcome::Accepts,
            ValueBranchOutcome::Unfinished(cause) => unfinished = unfinished.or(Some(cause)),
            ValueBranchOutcome::Refuses => {}
        }
    }
    unfinished.map_or(ValueBranchOutcome::Refuses, ValueBranchOutcome::Unfinished)
}

/// `judgePlan`'s `all`: refuses at the first that refuses, else the first unfinished, else accepts.
fn all(verdicts: impl IntoIterator<Item = ValueBranchOutcome>) -> ValueBranchOutcome {
    let mut unfinished = None;
    for verdict in verdicts {
        match verdict {
            ValueBranchOutcome::Refuses => return ValueBranchOutcome::Refuses,
            ValueBranchOutcome::Unfinished(cause) => unfinished = unfinished.or(Some(cause)),
            ValueBranchOutcome::Accepts => {}
        }
    }
    unfinished.map_or(ValueBranchOutcome::Accepts, ValueBranchOutcome::Unfinished)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// A value branch naming a kind's id is judged through the registry, which registers the
    /// kind's schema on its first lookup; one naming a kind whose schema is not derived here is
    /// not judged.
    #[test]
    fn judges_a_slot_value_through_the_registrys_kinds() {
        use crate::kind_declaration::kind_declaration_of;
        let row = json!({ "kind": "Telo.Definition", "metadata": { "name": "Row" }, "extends": "Telo.Type", "schema": { "type": "object", "required": ["id"] } });
        let texts = json!({ "kind": "Telo.KeyedTranslations", "metadata": { "name": "Texts" }, "keys": {} });
        let mut defs = DefinitionRegistry::new();
        for doc in [&row, &texts] {
            defs.register(kind_declaration_of(doc).expect("a kind").declared_in(Some("m"), None));
        }
        let document = json!({});
        let slot = |branch: &'static Value| SlotValueBranches { own: vec![branch], alternatives: Vec::new(), document: &document };
        let by_kind: &'static Value = Box::leak(Box::new(json!({ "$ref": "telo:m/Row" })));
        let by_texts: &'static Value = Box::leak(Box::new(json!({ "$ref": "telo:m/Texts" })));
        assert_eq!(value_at_slot(&json!({ "id": "a" }), &[slot(by_kind)], &defs), Ok(ValueBranchOutcome::Accepts));
        assert_eq!(value_at_slot(&json!({ "name": "a" }), &[slot(by_kind)], &defs), Ok(ValueBranchOutcome::Refuses));
        assert_eq!(value_at_slot(&json!({ "id": "a" }), &[slot(by_texts)], &defs), Err(Synthesized::KeyedTranslations));
    }

    #[test]
    fn answers_each_of_the_three_outcomes() {
        // A tree whose every level descends, read through the document it was written in.
        let root = json!({ "$defs": { "Tree": { "type": "object", "properties": { "tree": { "$ref": "#/$defs/Tree" } } } } });
        let tree = |depth: usize| (0..depth).fold(json!({ "leaf": 1 }), |inner, _| json!({ "tree": inner }));
        let refusing = json!({ "type": "object", "required": ["other"] });
        let looping = json!({ "$ref": "#/$defs/Tree" });
        assert_eq!(value_branches_accept([&refusing], &root, &tree(50)), ValueBranchOutcome::Refuses);
        assert_eq!(value_branches_accept([&refusing, &looping], &root, &tree(50)), ValueBranchOutcome::Accepts);
        // Nested past the limit, no branch is asked.
        assert_eq!(
            value_branches_accept([&refusing, &looping], &root, &tree(600)),
            ValueBranchOutcome::Unfinished(ValidationUnfinished::ValueDepth)
        );
    }
}
