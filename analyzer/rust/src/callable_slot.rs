//! A function in a slot constrained to a callable abstract. A PARTIAL twin of
//! `../../nodejs/src/callable-slot.ts`: when the question of a structural fit arises. Its answer —
//! the function's signature and determinism held to the abstract's — is owed to 3c-11, so where it
//! arises the nominal mismatch it may overrule is not judged.

use serde_json::Value;

use crate::callable_signature::is_callable_kind;
use crate::kind_declaration::ABSTRACT_KIND;
use crate::module_function_index::ModuleFunctionIndex;

/// A function stands where a callable abstract is named: whether its signature fits is not read
/// here (3c-11).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SignatureUnread;

/// Whether `referent` satisfies a slot of `target_kinds` by structure: `Ok` when the question does
/// not arise — no constraint is a callable abstract, or the referent is no function — and the
/// nominal verdict stands.
pub fn callable_slot_verdict(referent: &Value, target_kinds: &[String], functions: &ModuleFunctionIndex) -> Result<(), SignatureUnread> {
    let defs = functions.defs;
    let callable_abstract = |kind: &String| {
        let target = defs.resolve(&defs.resolve_ref(kind).unwrap_or_else(|| kind.clone()));
        target.is_some_and(|target| target.kind() == ABSTRACT_KIND) && is_callable_kind(target, &|kind| defs.resolve(kind))
    };
    if target_kinds.iter().any(callable_abstract) && functions.is_function(referent) {
        return Err(SignatureUnread);
    }
    Ok(())
}
