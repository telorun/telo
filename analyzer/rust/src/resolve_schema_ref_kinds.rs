//! A definition with the kinds its annotations name canonical in the scope of the module that
//! declares it, and the kind names that do not resolve. Mirrors
//! `../../nodejs/src/resolve-schema-ref-kinds.ts`: one walk finds every kind an annotation names
//! — an `x-telo-ref` constraint, the kind its `callsCoReferrers` names, an `x-telo-requires-zone`
//! provider, an `x-telo-referrer-rules` `referrer:` filter, an `x-telo-resource-rules`
//! `reachable.kind` and the `kinds` of both rule annotations — and `with_canonical_annotation_kinds`
//! and [`ref_constraint_issues`] map or report through it, so they cannot disagree about where an
//! annotation names a kind.
//!
//! Left out, each with no reader here: the `x-telo-text-keys` entries and the evaluation
//! environment an `x-telo-eval` names (3d-16), which the walk would also map; and the canonical copy
//! maps the `x-telo-ref` constraint and `callsCoReferrers` alone, the only names a reader here
//! compares canonical.

use serde_json::{Map, Value};
use telo_templating::is_tagged_sentinel;
use telorun_sdk_core::append_concrete_key;

use crate::alias_resolver::{AliasResolver, KindResolution};

const REF_ANNOTATION: &str = "x-telo-ref";
const REQUIRES_ZONE: &str = "x-telo-requires-zone";
const REFERRER_RULES: &str = "x-telo-referrer-rules";
const RESOURCE_RULES: &str = "x-telo-resource-rules";

/// True for the legacy identity form, which is split on `#` by the identity table.
pub fn is_legacy_ref_identity(reference: &str) -> bool {
    reference.contains('#')
}

/// Which annotation carries a kind name.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KindAnnotation {
    Ref,
    CoReferrer,
    Zone,
    Referrer,
    Reachable,
    ResourceRuleKinds,
    ReferrerRuleKinds,
}

/// What one kind name maps to — `None` keeps it as written. `path` is the dotted path to the
/// name's place in the document.
type KindMap<'a> = dyn FnMut(&str, KindAnnotation, &str) -> Option<String> + 'a;

fn map_name(name: &mut String, map: &mut dyn FnMut(&str) -> Option<String>) {
    if let Some(next) = map(name) {
        *name = next;
    }
}

/// `withAnnotationKinds`: every kind the annotations of `value` name mapped through `map`, at any
/// depth, in place. Each annotation's shape is read here; the walk finds the nodes carrying one.
fn with_annotation_kinds(value: &mut Value, path: &str, map: &mut KindMap) {
    if is_tagged_sentinel(value) {
        return;
    }
    match value {
        Value::Array(items) => {
            for (index, item) in items.iter_mut().enumerate() {
                with_annotation_kinds(item, &format!("{path}[{index}]"), map);
            }
        }
        Value::Object(node) => {
            if node.contains_key(REF_ANNOTATION) {
                with_ref_slot_kinds(node, &mut |kind| map(kind, KindAnnotation::Ref, path));
                with_co_referrer_kinds(node, &mut |kind| map(kind, KindAnnotation::CoReferrer, path));
            }
            if node.contains_key(REQUIRES_ZONE) {
                let at = format!("{path}.{REQUIRES_ZONE}");
                with_requires_zone_kind(node, &mut |kind| map(kind, KindAnnotation::Zone, &at));
            }
            if matches!(node.get(REFERRER_RULES), Some(Value::Array(_))) {
                let at = format!("{path}.{REFERRER_RULES}");
                with_referrer_rule_kinds(node, &mut |kind| map(kind, KindAnnotation::Referrer, &at));
            }
            if matches!(node.get(RESOURCE_RULES), Some(Value::Array(_))) {
                with_reachable_rule_kinds(node, &mut |kind, index| map(kind, KindAnnotation::Reachable, &format!("{path}.{RESOURCE_RULES}[{index}].reachable.kind")));
            }
            for annotation in [RESOURCE_RULES, REFERRER_RULES] {
                let family = if annotation == RESOURCE_RULES { KindAnnotation::ResourceRuleKinds } else { KindAnnotation::ReferrerRuleKinds };
                with_rule_kinds(node, annotation, &mut |kind, at| map(kind, family, &format!("{path}.{annotation}{at}")));
            }
            for (key, child) in node.iter_mut() {
                with_annotation_kinds(child, &append_concrete_key(path, key), map);
            }
        }
        _ => {}
    }
}

/// `withRefSlotKinds`: the kind names the node's own `x-telo-ref` declares, in either shape.
fn with_ref_slot_kinds(node: &mut Map<String, Value>, map: &mut dyn FnMut(&str) -> Option<String>) {
    match node.get_mut(REF_ANNOTATION) {
        Some(Value::String(kind)) => map_name(kind, map),
        Some(Value::Object(annotation)) => match annotation.get_mut("kind") {
            Some(Value::String(kind)) => map_name(kind, map),
            Some(Value::Array(kinds)) => {
                for kind in kinds {
                    if let Value::String(text) = kind {
                        map_name(text, map);
                    }
                }
            }
            _ => {}
        },
        _ => {}
    }
}

/// `withCoReferrerKinds`: the kind the node's own `x-telo-ref`'s `callsCoReferrers` names.
fn with_co_referrer_kinds(node: &mut Map<String, Value>, map: &mut dyn FnMut(&str) -> Option<String>) {
    let Some(Value::Object(annotation)) = node.get_mut(REF_ANNOTATION) else { return };
    let Some(Value::Object(call)) = annotation.get_mut("callsCoReferrers") else { return };
    if let Some(Value::String(kind)) = call.get_mut("kind") {
        map_name(kind, map);
    }
}

/// `withRequiresZoneKind`: the provider kind of `x-telo-requires-zone`, in whichever shape it is
/// written.
fn with_requires_zone_kind(node: &mut Map<String, Value>, map: &mut dyn FnMut(&str) -> Option<String>) {
    match node.get_mut(REQUIRES_ZONE) {
        Some(Value::String(kind)) => map_name(kind, map),
        Some(Value::Object(requirement)) => {
            if let Some(Value::String(zone)) = requirement.get_mut("zone") {
                map_name(zone, map);
            }
        }
        _ => {}
    }
}

/// `withReferrerRuleKinds`: each rule's `referrer:` kind.
fn with_referrer_rule_kinds(node: &mut Map<String, Value>, map: &mut dyn FnMut(&str) -> Option<String>) {
    let Some(Value::Array(rules)) = node.get_mut(REFERRER_RULES) else { return };
    for rule in rules {
        if let Some(Value::String(referrer)) = rule.as_object_mut().and_then(|rule| rule.get_mut("referrer")) {
            map_name(referrer, map);
        }
    }
}

/// `withReachableRuleKinds`: each rule's `reachable.kind`, with the rule's index.
fn with_reachable_rule_kinds(node: &mut Map<String, Value>, map: &mut dyn FnMut(&str, usize) -> Option<String>) {
    let Some(Value::Array(rules)) = node.get_mut(RESOURCE_RULES) else { return };
    for (index, rule) in rules.iter_mut().enumerate() {
        let Some(Value::String(kind)) = rule.as_object_mut().and_then(|rule| rule.get_mut("reachable")).and_then(Value::as_object_mut).and_then(|reachable| reachable.get_mut("kind")) else {
            continue;
        };
        if let Some(next) = map(kind, index) {
            *kind = next;
        }
    }
}

/// `withRuleKinds`: every kind each rule's `kinds:` lists, with its place relative to the
/// annotation (`[0].kinds.names[1]`).
fn with_rule_kinds(node: &mut Map<String, Value>, annotation: &str, map: &mut dyn FnMut(&str, &str) -> Option<String>) {
    let Some(Value::Array(rules)) = node.get_mut(annotation) else { return };
    for (index, rule) in rules.iter_mut().enumerate() {
        let Some(Value::Object(kinds)) = rule.as_object_mut().and_then(|rule| rule.get_mut("kinds")) else { continue };
        for (name, listed) in kinds.iter_mut() {
            match listed {
                Value::String(kind) => {
                    if let Some(next) = map(kind, &format!("[{index}].kinds.{name}")) {
                        *kind = next;
                    }
                }
                Value::Array(list) => {
                    for (i, kind) in list.iter_mut().enumerate() {
                        if let Value::String(kind) = kind {
                            if let Some(next) = map(kind, &format!("[{index}].kinds.{name}[{i}]")) {
                                *kind = next;
                            }
                        }
                    }
                }
                _ => {}
            }
        }
    }
}

/// `definition` with every kind its `x-telo-ref` constraints and `callsCoReferrers` name
/// canonical in `resolver`, the scope of the module that declares it — `None` when no name
/// changes. A name that does not resolve keeps the text its author wrote.
pub fn with_canonical_annotation_kinds(definition: &Value, resolver: &AliasResolver) -> Option<Value> {
    let mut copy = definition.clone();
    with_annotation_kinds(&mut copy, "", &mut |kind, annotation, _| {
        if !matches!(annotation, KindAnnotation::Ref | KindAnnotation::CoReferrer) || (annotation == KindAnnotation::Ref && is_legacy_ref_identity(kind)) {
            return None;
        }
        match resolver.resolve_kind_result(kind) {
            KindResolution::Ok(canonical) => Some(canonical),
            _ => None,
        }
    });
    (copy != *definition).then_some(copy)
}

/// Why an annotation's kind name did not canonicalize.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RefConstraintReason {
    /// The deprecated `<namespace>/<module>#<Kind>` identity form, still resolved through the
    /// identity table.
    Legacy,
    /// The prefix is not an alias in the declaring module's scope: a typo, a missing `imports:`
    /// entry — or a value that was already canonical, which the caller separates by asking the
    /// registry.
    Unknown,
    /// The alias is known and the target owns the kind, but its `exports.kinds` does not list it.
    Gated,
}

/// A kind name an annotation writes that did not canonicalize.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RefConstraintIssue {
    /// The name exactly as authored.
    pub reference: String,
    /// Dotted path to the annotated schema node within the document.
    pub path: String,
    pub reason: RefConstraintReason,
    /// Which annotation carried the unresolved name.
    pub annotation: KindAnnotation,
    /// For `Gated`: the target module and the kinds it does export.
    pub gate: Option<(String, Vec<String>)>,
    /// Aliases the declaring scope does know — the material for an `Unknown` prefix.
    pub known_aliases: Vec<String>,
}

/// Every kind name on one definition document that does not canonicalize in `resolver` — the
/// scope of the module that DECLARES the definition — tagged with why, quoting the name as
/// written. An unreported one would leave a name naming no registered kind, which the reference
/// check treats as partial context and skips, so the slot would accept anything. An `Unknown`
/// result also covers an already-canonical value; the caller drops those by asking the registry
/// once every kind is registered. A co-referrer kind is reported by its own reader, and the legacy
/// identity form is accepted on an `x-telo-ref` constraint alone.
pub fn ref_constraint_issues(definition: &Value, resolver: &AliasResolver) -> Vec<RefConstraintIssue> {
    let mut issues = Vec::new();
    let mut copy = definition.clone();
    with_annotation_kinds(&mut copy, "", &mut |reference, annotation, path| {
        if annotation == KindAnnotation::CoReferrer {
            return None;
        }
        let issue = |reason, gate, known_aliases| RefConstraintIssue { reference: reference.to_string(), path: path.to_string(), reason, annotation, gate, known_aliases };
        if annotation == KindAnnotation::Ref && is_legacy_ref_identity(reference) {
            issues.push(issue(RefConstraintReason::Legacy, None, Vec::new()));
            return None;
        }
        match resolver.resolve_kind_result(reference) {
            KindResolution::Ok(_) => {}
            KindResolution::Gated { module, exported } => issues.push(issue(RefConstraintReason::Gated, Some((module, exported)), Vec::new())),
            KindResolution::Unknown => issues.push(issue(RefConstraintReason::Unknown, None, resolver.known_aliases().into_iter().map(str::to_string).collect())),
        }
        None
    });
    issues
}
