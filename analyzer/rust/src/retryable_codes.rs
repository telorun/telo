//! `throws.codes.<CODE>.retryable: true` — the single reader. A twin of
//! `../../nodejs/src/retryable-codes.ts`, held to it by
//! `analyzer/repeat-safety-conformance/vectors.json`.
//!
//! The mark promises that after this failure nothing took effect, so calling again is safe. It is
//! read per code along `extends`: a code marked on an ancestor stays marked whatever `throws:`
//! block replaces the ancestor's. The marks count on a kind whose chain declares `repeated`
//! (`x-telo-violates-zone`), and on any other mean nothing; an abstract may mark its codes
//! whatever its hazard. `THROWS_RETRYABLE_INVALID` is reported by no pass here yet: the
//! kind-contract stage that raises it for Node (with `THROWS_NOT_SUBSTITUTABLE`) has no twin.

use indexmap::IndexSet;

use crate::extends_resolution::{ancestors_from, kind_role, DefResolver};
use crate::kind_declaration::{Definition, DEFINITION_KIND};
use crate::throws_ceiling::{code_entries, throws_declarer_name, throws_of};
use crate::zone_slot::kind_violations;

const REPEATED: &str = "repeated";

/// The codes a definition's own `throws:` marks, in the order it lists them.
fn own_marks(definition: &Definition) -> Vec<String> {
    let Some(codes) = throws_of(definition).and_then(|block| block.get("codes")) else { return Vec::new() };
    code_entries(codes)
        .into_iter()
        .filter(|(_, entry)| entry.get("retryable").and_then(|mark| mark.as_bool()) == Some(true))
        .map(|(code, _)| code)
        .collect()
}

/// The codes after which an instance of `definition` proves that nothing took effect: every one
/// marked along `extends`, nearest first; none on a chain that declares no `repeated`.
pub fn retryable_codes<'r, 'd>(definition: &'r Definition<'d>, resolve: &DefResolver<'_, 'r, 'd>) -> Vec<String> {
    let mut marked: IndexSet<String> = own_marks(definition).into_iter().collect();
    for ancestor in ancestors_from(definition.extends(), resolve) {
        marked.extend(own_marks(ancestor));
    }
    if marked.is_empty() || !kind_violations(Some(definition), resolve).contains_key(REPEATED) {
        return Vec::new();
    }
    marked.into_iter().collect()
}

/// The codes `definition` marks with no `repeated` on its chain; none for an abstract, or where
/// the chain reaches no role and so says nothing.
pub fn misplaced_retryable_codes<'r, 'd>(definition: &'r Definition<'d>, resolve: &DefResolver<'_, 'r, 'd>) -> Vec<String> {
    if definition.kind() != DEFINITION_KIND {
        return Vec::new();
    }
    let marked = own_marks(definition);
    if marked.is_empty() || kind_role(Some(definition), resolve).is_none() {
        return Vec::new();
    }
    if kind_violations(Some(definition), resolve).contains_key(REPEATED) {
        Vec::new()
    } else {
        marked
    }
}

/// The sentence `THROWS_RETRYABLE_INVALID` carries.
pub fn throws_retryable_invalid_message(definition: &Definition, codes: &[String]) -> String {
    let named: Vec<String> = codes.iter().map(|code| format!("'{code}'")).collect();
    format!(
        "{} '{}': marks {} `retryable: true`, but neither '{}' nor a kind it extends declares `x-telo-violates-zone: {{ repeated: <reason> }}`, so a retry already repeats every failure of it. Declare the hazard where a repeated call may take effect twice, or remove the mark.",
        definition.kind(),
        definition.name().unwrap_or("undefined"),
        named.join(", "),
        throws_declarer_name(definition),
    )
}
