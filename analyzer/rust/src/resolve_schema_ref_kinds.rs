//! A definition with the kinds its annotations name canonical in the scope of the module that
//! declares it. A PARTIAL twin of `../../nodejs/src/resolve-schema-ref-kinds.ts`:
//! `withCanonicalAnnotationKinds` over the two annotations a reader here compares canonical — an
//! `x-telo-ref` constraint and the kind its `callsCoReferrers` names. The zone, rule, text-keys
//! and evaluation-environment names the walk also maps, and `refConstraintIssues`, have no reader
//! here.

use serde_json::{Map, Value};
use telo_templating::is_tagged_sentinel;

use crate::alias_resolver::{AliasResolver, KindResolution};

const REF_ANNOTATION: &str = "x-telo-ref";

/// True for the legacy identity form, which is split on `#` by the identity table.
pub fn is_legacy_ref_identity(reference: &str) -> bool {
    reference.contains('#')
}

/// `definition` with every kind its `x-telo-ref` constraints and `callsCoReferrers` name
/// canonical in `resolver`, the scope of the module that declares it — `None` when no name
/// changes. A name that does not resolve keeps the text its author wrote.
pub fn with_canonical_annotation_kinds(definition: &Value, resolver: &AliasResolver) -> Option<Value> {
    let canonical = |kind: &str, legacy_kept: bool| {
        if legacy_kept && is_legacy_ref_identity(kind) {
            return None;
        }
        match resolver.resolve_kind_result(kind) {
            KindResolution::Ok(canonical) => Some(canonical),
            _ => None,
        }
    };
    let mut copy = definition.clone();
    map_annotation_kinds(&mut copy, &|kind| canonical(kind, true), &|kind| canonical(kind, false));
    (copy != *definition).then_some(copy)
}

/// Every annotation kind beneath `value` mapped in place; a mapping returning `None` keeps the
/// name as written.
fn map_annotation_kinds(value: &mut Value, reference: &dyn Fn(&str) -> Option<String>, co_referrer: &dyn Fn(&str) -> Option<String>) {
    if is_tagged_sentinel(value) {
        return;
    }
    match value {
        Value::Array(items) => {
            for item in items {
                map_annotation_kinds(item, reference, co_referrer);
            }
        }
        Value::Object(node) => {
            if node.contains_key(REF_ANNOTATION) {
                with_ref_slot_kinds(node, reference);
                with_co_referrer_kinds(node, co_referrer);
            }
            for child in node.values_mut() {
                map_annotation_kinds(child, reference, co_referrer);
            }
        }
        _ => {}
    }
}

/// `withRefSlotKinds`: the kind names the node's own `x-telo-ref` declares, in either shape.
fn with_ref_slot_kinds(node: &mut Map<String, Value>, map: &dyn Fn(&str) -> Option<String>) {
    match node.get_mut(REF_ANNOTATION) {
        Some(Value::String(kind)) => {
            if let Some(next) = map(kind) {
                *kind = next;
            }
        }
        Some(Value::Object(annotation)) => match annotation.get_mut("kind") {
            Some(Value::String(kind)) => {
                if let Some(next) = map(kind) {
                    *kind = next;
                }
            }
            Some(Value::Array(kinds)) => {
                for kind in kinds {
                    if let Value::String(text) = kind {
                        if let Some(next) = map(text) {
                            *text = next;
                        }
                    }
                }
            }
            _ => {}
        },
        _ => {}
    }
}

/// `withCoReferrerKinds`: the kind the node's own `x-telo-ref`'s `callsCoReferrers` names.
fn with_co_referrer_kinds(node: &mut Map<String, Value>, map: &dyn Fn(&str) -> Option<String>) {
    let Some(Value::Object(annotation)) = node.get_mut(REF_ANNOTATION) else { return };
    let Some(Value::Object(call)) = annotation.get_mut("callsCoReferrers") else { return };
    if let Some(Value::String(kind)) = call.get_mut("kind") {
        if let Some(next) = map(kind) {
            *kind = next;
        }
    }
}
