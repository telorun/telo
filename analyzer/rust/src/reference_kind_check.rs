//! Whether a referent's kind fits what a reference slot accepts — the registry's one acceptance
//! rule, a function standing where a callable abstract is named included — and the sentences a
//! mismatch is worded in. A PARTIAL twin of `../../nodejs/src/reference-kind-check.ts`:
//! `nominalKindErrors` is owed to 3d-18 with the base mappings reading it, `referentKindErrors` to
//! 3b-7c with the values an import supplies.

use indexmap::IndexSet;
use serde_json::Value;

use crate::alias_resolver::{AliasResolver, KindResolution};
use crate::callable_slot::{callable_slot_verdict, SignatureUnread};
use crate::definition_registry::DefinitionRegistry;
use crate::extends_resolution::role_of;
use crate::kind_declaration::ABSTRACT_KIND;
use crate::kind_spelling::{print_kind_in, quote_kind, quote_kind_in};
use crate::module_function_index::ModuleFunctionIndex;
use crate::role_roster::{is_roster_entry, roles_under};

/// Whether `resolved`, a canonical kind, is accepted where `target_kind` is required. Identity
/// satisfies an abstract only for `is_declaration`, a kind-only stand-in no kernel creates.
pub fn kind_satisfies(resolved: &str, target_kind: &str, registry: &DefinitionRegistry, is_declaration: bool) -> bool {
    let target = registry.resolve_ref(target_kind);
    registry.is_assignable(resolved, target.as_deref().unwrap_or(target_kind), is_declaration)
}

/// `a 'Telo.Operation' or a 'Telo.Task'` — the roles under roster entry `entry`, as `quote` writes
/// each.
fn taken_roles(entry: &str, quote: &dyn Fn(&str) -> String) -> String {
    let roles: Vec<String> = roles_under(entry).iter().map(|role| format!("a {}", quote(role))).collect();
    match roles.split_last() {
        None => String::new(),
        Some((last, [])) => last.clone(),
        Some((last, rest)) => format!("{} or {last}", rest.join(", ")),
    }
}

/// Why a referent of role `role`, its kind shown as `referent`, fits no slot naming roster entries
/// `targets`: one sentence however many the slot names.
pub fn role_slot_mismatch(referent: &str, role: Option<&str>, targets: &[&str], quote: &dyn Fn(&str) -> String) -> String {
    let named = targets.iter().map(|target| quote(target)).collect::<Vec<_>>().join(" or ");
    let what = match role {
        None => format!("{referent} reaches no role"),
        Some(role) => format!("{referent} extends {}", quote(role)),
    };
    let stands_for_others = |target: &&&str| {
        let roles = roles_under(target);
        roles.len() > 1 || !roles.iter().any(|role| role == **target)
    };
    let takes: Vec<String> =
        targets.iter().filter(stands_for_others).map(|target| format!("{} takes {}", quote(target), taken_roles(target, quote))).collect();
    let takes = if takes.is_empty() { String::new() } else { format!(" — {}", takes.join("; ")) };
    format!("{what}, not {named}{takes}")
}

/// Why `kind`, spelled in `aliases`, satisfies none of the kinds `refs` a slot accepts; empty when
/// it satisfies one, or when one of them names no registered kind. The kinds are spelled for a
/// reader of a file of `reader`, `referent_shown` standing for the referent's where the caller
/// holds it.
pub fn check_kind(
    kind: &str,
    refs: &[String],
    registry: &DefinitionRegistry,
    aliases: &AliasResolver,
    is_declaration: bool,
    reader: Option<&str>,
    referent_shown: Option<String>,
) -> Vec<String> {
    let resolved = aliases.resolve_kind(kind).unwrap_or_else(|| kind.to_string());
    let referent_kind = referent_shown.unwrap_or_else(|| quote_kind(&resolved, Some(aliases), Some(kind)));
    // A prefix naming no import is a bad name rather than a bad type, unless the kind is written
    // canonically; this check is the only place it surfaces.
    let unknown_alias =
        kind.contains('.') && aliases.resolve_kind_result(kind) == KindResolution::Unknown && registry.resolve(&resolved).is_none();
    let mut targets: Vec<String> = Vec::new();
    for written in refs {
        let Some(target) = registry.resolve_ref(written).filter(|target| registry.resolve(target).is_some()) else { return Vec::new() };
        if !unknown_alias && kind_satisfies(&resolved, &target, registry, is_declaration) {
            return Vec::new();
        }
        targets.push(target);
    }
    let role = role_of(registry.resolve(&resolved), registry);
    if !unknown_alias && targets.iter().all(|target| is_roster_entry(target)) {
        let targets: Vec<&str> = targets.iter().map(String::as_str).collect();
        return vec![role_slot_mismatch(&referent_kind, role.as_deref(), &targets, &|kind| quote_kind_in(kind, reader))];
    }
    let own_role = role.map(|role| format!(" (role '{role}')")).unwrap_or_default();
    let spelled = |kinds: &IndexSet<String>| kinds.iter().map(|kind| print_kind_in(kind, reader)).collect::<Vec<_>>().join(", ");
    targets
        .iter()
        .map(|target| {
            let subtypes: Vec<_> = registry.assignable_kinds(target).into_iter().filter(|subtype| subtype.key() != *target).collect();
            let all: IndexSet<String> = subtypes.iter().map(|subtype| subtype.key()).collect();
            let quoted = quote_kind_in(target, reader);
            if registry.resolve(target).is_some_and(|definition| definition.kind() == ABSTRACT_KIND) {
                // An abstract among them is no repair: nothing instantiates it.
                let concrete: IndexSet<String> = subtypes.iter().filter(|subtype| subtype.kind() != ABSTRACT_KIND).map(|subtype| subtype.key()).collect();
                let options = if concrete.is_empty() { &all } else { &concrete };
                let known = if options.is_empty() { String::new() } else { format!(" (known implementations: {})", spelled(options)) };
                format!("{referent_kind}{own_role} does not implement {quoted}{known}")
            } else {
                let options = if all.is_empty() { String::new() } else { format!(" or a subtype ({})", spelled(&all)) };
                format!("{referent_kind} does not match required {quoted}{options}")
            }
        })
        .collect()
}

/// The nominal verdict at a slot of `refs`, not read where a function stands there and may fit a
/// callable abstract by its signature.
pub fn callable_kind_verdict(
    kind_errors: Vec<String>,
    referent: Option<&Value>,
    refs: &[String],
    functions: &ModuleFunctionIndex,
) -> Result<Vec<String>, SignatureUnread> {
    if let Some(referent) = referent.filter(|_| !kind_errors.is_empty()) {
        callable_slot_verdict(referent, refs, functions)?;
    }
    Ok(kind_errors)
}
