//! The strict half of `x-telo-ref`'s `callsCoReferrers: { kind, slot }` —
//! `X_TELO_REF_INVALID_CALLS_CO_REFERRERS`: a value that is no `{ kind, slot }`, a `kind` that
//! does not resolve, a `slot` that is no reference slot of that kind, or one whose kinds cannot
//! hold this slot's target. A PARTIAL twin of `../../nodejs/src/co-referrer-slot.ts`, read the way
//! `telo check` reads it, holding every kind (`complete`): a kind not yet loaded is not collected
//! as pending.

use std::collections::HashSet;

use serde_json::Value;

use crate::capability_roster::{is_roster_entry, roles_under};
use crate::declared_reach::declared_reach;
use crate::extends_resolution::{effective_author_schema, inherited_capability_by, DefResolver};
use crate::kind_declaration::Definition;
use crate::kind_spelling::{print_kind_in, quote_kind_in};
use crate::ref_slot::ref_slot_kinds;
use crate::resource_rule::pointer_to_path;
use crate::schema_error_report::json_stringify;
use crate::validate_ref_slots::for_each_ref_slot_node;

pub const CO_REFERRER_CALL_CODE: &str = "X_TELO_REF_INVALID_CALLS_CO_REFERRERS";

/// One refusal of `callsCoReferrers`: the schema path of the key, and why.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CoReferrerCallProblem {
    pub path: String,
    pub message: String,
}

/// The canonical `<module>.<Kind>` a definition registers, or its bare name.
pub fn canonical_kind_of(definition: &Definition) -> String {
    definition.key()
}

/// Whether `kind` is `ancestor` or is accepted where it is required — by the role it plays for
/// a roster entry, else along `extends` — the acceptance every reference slot applies.
pub fn kind_is_a<'r, 'd>(kind: &str, ancestor: &str, resolve: &DefResolver<'_, 'r, 'd>) -> bool {
    if kind == ancestor {
        return true;
    }
    let definition = resolve(kind);
    if is_roster_entry(ancestor) {
        return inherited_capability_by(definition, resolve)
            .is_some_and(|capability| roles_under(ancestor).iter().any(|role| capability.is(role)));
    }
    let Some(definition) = definition else { return false };
    let mut seen = HashSet::new();
    let mut current = definition.extends().map(str::to_string);
    while let Some(written) = current.filter(|written| seen.insert(written.clone())) {
        let parent = resolve(&written);
        if parent.map_or(written, canonical_kind_of) == ancestor {
            return true;
        }
        current = parent.and_then(|parent| parent.extends()).map(str::to_string);
    }
    false
}

/// The kinds a co-referrer kind's slot at `pointer` accepts, read off its merged author schema,
/// or `None` when no reference slot is there.
pub fn co_referrer_slot_kinds<'r, 'd>(
    definition: &Definition<'d>,
    pointer: &str,
    resolve: &DefResolver<'_, 'r, 'd>,
    schema_of: &dyn Fn(&Definition<'d>) -> Option<Value>,
) -> Option<Vec<String>> {
    let path = pointer_to_path(pointer);
    let schema = effective_author_schema(definition, resolve, schema_of);
    declared_reach(&schema, None, None).references.into_iter().find(|reference| reference.path == path).map(|reference| reference.kinds)
}

/// `/^\/./`: a `/` followed by a character that is no line terminator.
fn is_slot_pointer(slot: &str) -> bool {
    let mut chars = slot.chars();
    chars.next() == Some('/') && chars.next().is_some_and(|c| !matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}'))
}

/// Every refusal of `callsCoReferrers` on the slots `own_schema` declares — a slot is judged
/// once, at the kind writing it. `definition` is the registered copy, its kinds canonical.
pub fn co_referrer_call_problems<'r, 'd>(
    definition: &Definition<'d>,
    own_schema: Option<&Value>,
    resolve: &DefResolver<'_, 'r, 'd>,
    schema_of: &dyn Fn(&Definition<'d>) -> Option<Value>,
) -> Vec<CoReferrerCallProblem> {
    let mut problems = Vec::new();
    let Some(own_schema) = own_schema else { return problems };
    let name = format!("'{}'", definition.name().unwrap_or("undefined"));
    let module = definition.module();
    for_each_ref_slot_node(own_schema, "schema", &mut |node, slot_path| {
        let mut refuse = |at: &str, why: String| {
            problems.push(CoReferrerCallProblem {
                path: format!("{at}.callsCoReferrers"),
                message: format!(
                    "{name}: x-telo-ref at '{slot_path}' declares 'callsCoReferrers', {why} It is '{{ kind: <Alias>.<Kind>, slot: /<pointer> }}': the kind whose declarations this dispatch calls, and the reference slot of that kind naming this slot's target."
                ),
            });
        };
        let mut carriers = Vec::new();
        if let Some(own) = node.get("x-telo-ref").and_then(Value::as_object) {
            carriers.push((own, format!("{slot_path}.x-telo-ref")));
        }
        for key in ["anyOf", "oneOf"] {
            for (i, branch) in node.get(key).and_then(Value::as_array).into_iter().flatten().enumerate() {
                if let Some(annotation) = branch.get("x-telo-ref").and_then(Value::as_object) {
                    carriers.push((annotation, format!("{slot_path}.{key}[{i}].x-telo-ref")));
                }
            }
        }
        for (annotation, at) in carriers {
            let Some(raw) = annotation.get("callsCoReferrers") else { continue };
            let call = raw.as_object();
            let kind = call.and_then(|call| call.get("kind")).and_then(Value::as_str).filter(|kind| !kind.is_empty());
            let slot = call.and_then(|call| call.get("slot")).and_then(Value::as_str).filter(|slot| is_slot_pointer(slot));
            let (Some(kind), Some(slot)) = (kind, slot) else {
                refuse(&at, format!("whose value {} is not an object with a kind and a slot pointer.", json_stringify(Some(raw))));
                continue;
            };
            let Some(target) = resolve(kind) else {
                refuse(&at, format!("and its kind '{kind}' does not resolve."));
                continue;
            };
            let shown = canonical_kind_of(target);
            let Some(slot_kinds) = co_referrer_slot_kinds(target, slot, resolve, schema_of) else {
                refuse(&at, format!("and {} declares no reference slot at '{slot}'.", quote_kind_in(&shown, module)));
                continue;
            };
            let own_kinds = ref_slot_kinds(node).unwrap_or_default();
            // A kind neither half can resolve is another check's to report.
            if own_kinds.iter().chain(&slot_kinds).any(|kind| resolve(kind).is_none()) {
                continue;
            }
            let holds = own_kinds
                .iter()
                .any(|mine| slot_kinds.iter().any(|theirs| kind_is_a(mine, theirs, resolve) || kind_is_a(theirs, mine, resolve)));
            if !holds {
                let print = |kinds: &[String]| kinds.iter().map(|kind| print_kind_in(kind, module)).collect::<Vec<_>>().join(", ");
                refuse(
                    &at,
                    format!(
                        "but the slot of {} at '{slot}' takes {}, which cannot hold this slot's target ({}).",
                        quote_kind_in(&shown, module),
                        print(&slot_kinds),
                        print(&own_kinds)
                    ),
                );
            }
        }
    });
    problems
}
