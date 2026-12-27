//! `throws.codes.<CODE>.retryable` — the single reader. A twin of
//! `../../nodejs/src/retryable-codes.ts`, held to it by
//! `analyzer/repeat-safety-conformance/vectors.json`.
//!
//! `true` promises that after this failure nothing took effect, so calling again is safe. It
//! counts on a kind whose chain declares `repeated` (`x-telo-violates-zone`), and on any other
//! means nothing; an abstract may write it whatever its hazard. `false` promises that calling
//! again with the same inputs fails the same way, and needs no hazard. Both are read per code
//! along `extends`: a code marked on an ancestor stays marked whatever `throws:` block replaces
//! the ancestor's, and one marked both ways is refused.

use indexmap::IndexSet;

use crate::extends_resolution::{ancestors_from, kind_role, DefResolver};
use crate::kind_declaration::{Definition, DEFINITION_KIND};
use crate::throws_ceiling::{code_entries, self_and_ancestors, throws_declarer_name, throws_of};
use crate::zone_slot::kind_violations;

const REPEATED: &str = "repeated";

/// Each code a definition's own `throws:` marks and how, in the order it lists them.
fn marks_of(definition: &Definition) -> Vec<(String, bool)> {
    let Some(codes) = throws_of(definition).and_then(|block| block.get("codes")) else { return Vec::new() };
    code_entries(codes)
        .into_iter()
        .filter_map(|(code, entry)| Some((code, entry.get("retryable")?.as_bool()?)))
        .collect()
}

/// The codes a definition's own `throws:` gives `mark`, in the order it lists them.
fn own_marks(definition: &Definition, mark: bool) -> Vec<String> {
    marks_of(definition).into_iter().filter(|(_, written)| *written == mark).map(|(code, _)| code).collect()
}

/// The codes given `mark` along `extends`, nearest first.
fn marks_along<'r, 'd>(definition: &'r Definition<'d>, resolve: &DefResolver<'_, 'r, 'd>, mark: bool) -> Vec<String> {
    let marked: IndexSet<String> =
        self_and_ancestors(definition, resolve).into_iter().flat_map(|each| own_marks(each, mark)).collect();
    marked.into_iter().collect()
}

/// The codes after which an instance of `definition` proves that nothing took effect: every one
/// marked `true` along `extends`, nearest first; none on a chain that declares no `repeated`.
pub fn retryable_codes<'r, 'd>(definition: &'r Definition<'d>, resolve: &DefResolver<'_, 'r, 'd>) -> Vec<String> {
    let marked = marks_along(definition, resolve, true);
    if marked.is_empty() || !kind_violations(Some(definition), resolve).contains_key(REPEATED) {
        return Vec::new();
    }
    marked
}

/// The codes a repeat of the same call of `definition` fails with again: every one marked `false`
/// along `extends`, nearest first.
pub fn unretryable_codes<'r, 'd>(definition: &'r Definition<'d>, resolve: &DefResolver<'_, 'r, 'd>) -> Vec<String> {
    marks_along(definition, resolve, false)
}

/// The codes `definition` marks `true` with no `repeated` on its chain; none for an abstract, or
/// where the chain reaches no role and so says nothing.
pub fn misplaced_retryable_codes<'r, 'd>(definition: &'r Definition<'d>, resolve: &DefResolver<'_, 'r, 'd>) -> Vec<String> {
    if definition.kind() != DEFINITION_KIND {
        return Vec::new();
    }
    let marked = own_marks(definition, true);
    if marked.is_empty() || kind_role(Some(definition), resolve).is_none() {
        return Vec::new();
    }
    if kind_violations(Some(definition), resolve).contains_key(REPEATED) {
        Vec::new()
    } else {
        marked
    }
}

/// A code a definition marks one way and an ancestor the other.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct ConflictingRetryableMark {
    pub code: String,
    /// What the definition writes.
    pub mark: bool,
    /// `<module>.<Name>` of the nearest ancestor marking it the other way.
    pub declarer: String,
}

/// Each code `definition` itself marks against an ancestor's mark, in the order it lists them.
pub fn conflicting_retryable_marks<'r, 'd>(definition: &'r Definition<'d>, resolve: &DefResolver<'_, 'r, 'd>) -> Vec<ConflictingRetryableMark> {
    let ancestors = ancestors_from(definition.extends(), resolve);
    marks_of(definition)
        .into_iter()
        .filter_map(|(code, mark)| {
            let against = ancestors.iter().find(|ancestor| own_marks(ancestor, !mark).contains(&code))?;
            Some(ConflictingRetryableMark { declarer: throws_declarer_name(against), code, mark })
        })
        .collect()
}

/// One reason a definition's marks are refused, at the first code it is about.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RetryableMarkProblem {
    pub code: String,
    pub message: String,
}

/// Everything `THROWS_RETRYABLE_INVALID` says of `definition`: the marks no hazard gives a
/// meaning, then each one an ancestor marks the other way.
pub fn retryable_mark_problems<'r, 'd>(definition: &'r Definition<'d>, resolve: &DefResolver<'_, 'r, 'd>) -> Vec<RetryableMarkProblem> {
    let mut problems = Vec::new();
    let misplaced = misplaced_retryable_codes(definition, resolve);
    if let Some(first) = misplaced.first() {
        problems.push(RetryableMarkProblem { code: first.clone(), message: misplaced_message(definition, &misplaced) });
    }
    for conflict in conflicting_retryable_marks(definition, resolve) {
        problems.push(RetryableMarkProblem { message: conflict_message(definition, &conflict), code: conflict.code });
    }
    problems
}

fn misplaced_message(definition: &Definition, codes: &[String]) -> String {
    let named: Vec<String> = codes.iter().map(|code| format!("'{code}'")).collect();
    format!(
        "{} '{}': marks {} `retryable: true`, but neither '{}' nor a kind it extends declares `x-telo-violates-zone: {{ repeated: <reason> }}`, so a retry already repeats every failure of it. Declare the hazard where a repeated call may take effect twice, or remove the mark.",
        definition.kind(),
        definition.name().unwrap_or("undefined"),
        named.join(", "),
        throws_declarer_name(definition),
    )
}

fn conflict_message(definition: &Definition, conflict: &ConflictingRetryableMark) -> String {
    format!(
        "{} '{}': marks '{}' `retryable: {}`, but '{}', which it extends, marks it `retryable: {}`. A mark is inherited and cannot be changed: remove this one, or report the failure under another code.",
        definition.kind(),
        definition.name().unwrap_or("undefined"),
        conflict.code,
        conflict.mark,
        conflict.declarer,
        !conflict.mark,
    )
}
