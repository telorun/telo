//! THE CAPABILITY ROSTER — the closed set of lifecycle roles a kind may declare
//! in `capability:`, and the one reader of what a `capability:` value means.
//! Mirrors `../../nodejs/src/capability-roster.ts`, word for word in what it
//! refuses with, so a manifest is refused identically by either kernel.
//!
//! The roster is the built-in `Telo.Abstract` entries carrying `declarable`
//! (`builtins.rs`), read from those entries alone. An entry is a ROLE when its
//! own `capability:` names itself; `Telo.Template` is a role reserved for the
//! built-in document kinds and `Telo.Executable` is a slot constraint, and both
//! carry `declarable: false`. The role hierarchy — which roles a slot naming an
//! entry accepts — is the entries' own `extends:` and nothing else
//! (`roles_under`).

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use serde_json::Value;

use crate::builtins::builtin_entries;
use crate::nearest_name::nearest_name;
use crate::schema_error_report::json_stringify;

/// The built-in module's prefix: `Telo.<Name>`.
const BUILTIN_PREFIX: &str = "Telo.";

/// One roster entry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RosterEntry {
    /// `Telo.<Name>`.
    pub name: String,
    /// The entry's own `capability:` names itself.
    pub role: bool,
    pub declarable: bool,
    /// When a resource of this role reports observed state — `dispatch`, `init`
    /// or `none`; none for an entry that is no role.
    pub observed_state: Option<&'static str>,
    pub description: String,
    /// The roster entry this one sits under (`Telo.Executable` for Invocable and
    /// Runnable); none for every other entry.
    pub parent: Option<String>,
}

/// The values a role's `observedState` takes.
const OBSERVED_STATE_TIMINGS: [&str; 3] = ["dispatch", "init", "none"];

/// The roster, in entry-file order. A role stating no valid `observedState` is a
/// defect in the vocabulary itself, so it panics naming the entry.
pub fn capability_roster() -> Vec<RosterEntry> {
    builtin_entries()
        .iter()
        .filter(|entry| entry.kind == "Telo.Abstract" && entry.declarable.is_some())
        .map(|entry| {
            let role = entry.capability.as_deref() == Some(entry.name.as_str());
            let observed_state = role.then(|| {
                OBSERVED_STATE_TIMINGS
                    .into_iter()
                    .find(|timing| entry.observed_state.as_deref() == Some(*timing))
                    .unwrap_or_else(|| {
                        panic!(
                            "sdk/builtins/{}: a role states 'observedState', one of {}; found {:?}",
                            entry.file,
                            OBSERVED_STATE_TIMINGS.join(", "),
                            entry.observed_state
                        )
                    })
            });
            RosterEntry {
                name: entry.name.clone(),
                role,
                declarable: entry.declarable == Some(true),
                observed_state,
                description: entry.description.clone(),
                parent: entry.data.get("extends").and_then(Value::as_str).map(str::to_string),
            }
        })
        .collect()
}

/// When a resource of capability `name` reports observed state, or none for a
/// name that is no role.
pub fn observed_state_of(name: &str) -> Option<&'static str> {
    capability_roster()
        .into_iter()
        .find(|entry| entry.role && entry.name == name)
        .and_then(|entry| entry.observed_state)
}

/// The names an authored `capability:` may hold, lexically sorted.
pub fn declarable_capabilities() -> Vec<String> {
    let mut names: Vec<String> = capability_roster()
        .into_iter()
        .filter(|entry| entry.role && entry.declarable)
        .map(|entry| entry.name)
        .collect();
    names.sort();
    names
}

/// True when `name` is a lifecycle role of the roster, declarable or not.
pub fn is_capability_role(name: &str) -> bool {
    capability_roster().iter().any(|entry| entry.role && entry.name == name)
}

/// Each roster entry → the roles beneath it: itself when it is a role, and every
/// entry whose roster chain reaches it.
fn roles_under_entries() -> &'static HashMap<String, Vec<String>> {
    static ROLES_UNDER: OnceLock<HashMap<String, Vec<String>>> = OnceLock::new();
    ROLES_UNDER.get_or_init(|| {
        let roster = capability_roster();
        let reaches = |from: &RosterEntry, to: &str| {
            let mut seen = HashSet::new();
            let mut at = Some(from.name.as_str());
            while let Some(current) = at.filter(|current| seen.insert(*current)) {
                if current == to {
                    return true;
                }
                at = roster.iter().find(|entry| entry.name == current).and_then(|entry| entry.parent.as_deref());
            }
            false
        };
        roster
            .iter()
            .map(|entry| {
                let mut under: Vec<String> = roster
                    .iter()
                    .filter(|candidate| candidate.role && reaches(candidate, &entry.name))
                    .map(|candidate| candidate.name.clone())
                    .collect();
                under.sort();
                (entry.name.clone(), under)
            })
            .collect()
    })
}

/// True when `name` is an entry of the roster — a role or the slot constraint.
pub fn is_roster_entry(name: &str) -> bool {
    roles_under_entries().contains_key(name)
}

/// The roles a slot naming roster entry `name` accepts, lexically sorted: `name`
/// itself when it is a role, and every role whose roster chain reaches it. Empty
/// for a name outside the roster.
pub fn roles_under(name: &str) -> &'static [String] {
    roles_under_entries().get(name).map(Vec::as_slice).unwrap_or_default()
}

/// A refusal of a `capability:` value, or of an `extends:` naming a roster entry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CapabilityProblem {
    /// `CAPABILITY_UNKNOWN`, `CAPABILITY_NOT_DECLARABLE` or `EXTENDS_ROLE`.
    pub code: &'static str,
    pub message: String,
}

/// `<Alias>.<Kind>` — the legacy spelling that named a module's kind.
fn is_alias_qualified(value: &str) -> bool {
    let identifier = |segment: &str| {
        let mut chars = segment.chars();
        chars
            .next()
            .is_some_and(|first| first.is_ascii_alphabetic() || first == '_')
            && chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
    };
    value
        .split_once('.')
        .is_some_and(|(alias, kind)| identifier(alias) && identifier(kind))
}

/// What is wrong with a `capability:` value, or none when it names a declarable
/// role (or is absent). `declares_extends` says whether the same document
/// declares `extends:` — a definition has one parent, so a kind named in
/// `capability:` then has nowhere to go.
pub fn capability_problem(value: Option<&Value>, declares_extends: bool) -> Option<CapabilityProblem> {
    let value = value?;
    let declarable = declarable_capabilities();
    let roles = declarable.join(", ");
    let unknown = |message: String| Some(CapabilityProblem { code: "CAPABILITY_UNKNOWN", message });
    let Some(value) = value.as_str() else {
        return unknown(format!("capability must name a lifecycle role — one of: {roles}."));
    };
    let roster = capability_roster();
    if let Some(entry) = roster.iter().find(|entry| entry.name == value) {
        if entry.role && entry.declarable {
            return None;
        }
        return Some(CapabilityProblem {
            code: "CAPABILITY_NOT_DECLARABLE",
            message: format!(
                "'{value}' cannot be declared as a capability: {} Declare one of: {roles}.",
                entry.description
            ),
        });
    }
    if builtin_entries().iter().any(|entry| entry.name == value) {
        return unknown(format!(
            "'{value}' is a built-in kind, not a lifecycle role. To specialize it, write 'extends: {value}'; capability names a role — one of: {roles}."
        ));
    }
    if value.starts_with(BUILTIN_PREFIX) {
        let suggestion = nearest_name(value, declarable.iter().map(String::as_str))
            .map(|name| format!(" Did you mean '{name}'?"))
            .unwrap_or_default();
        return unknown(format!(
            "'{value}' is not a capability.{suggestion} A capability names a lifecycle role — one of: {roles}."
        ));
    }
    if is_alias_qualified(value) {
        return unknown(if declares_extends {
            format!(
                "'{value}' names a kind, not a lifecycle role, and this definition already declares 'extends:' — a definition has one parent, declared in 'extends:'. Remove 'capability: {value}', or declare it in 'extends:' in place of the other. A capability names a role — one of: {roles}."
            )
        } else {
            format!(
                "'{value}' names a kind, not a lifecycle role. A kind this one specializes is declared in 'extends: {value}'; capability names a role — one of: {roles}."
            )
        });
    }
    let short_names: Vec<&str> = declarable
        .iter()
        .map(|name| name.strip_prefix(BUILTIN_PREFIX).unwrap_or(name))
        .collect();
    let suggestion = nearest_name(value, short_names)
        .map(|name| format!(" Did you mean '{BUILTIN_PREFIX}{name}'?"))
        .unwrap_or_default();
    unknown(format!(
        "'{value}' is not a capability: a lifecycle role is written '{BUILTIN_PREFIX}<Role>'.{suggestion} One of: {roles}."
    ))
}

/// What is wrong with an `extends:` naming a roster entry, or none when it names
/// anything else (or is absent). A role is declared in `capability:`; the core
/// migration `extends-role-as-capability` moves a lone one there, so this is the
/// spelling it cannot move — beside a declared `capability:`.
pub fn extends_role_problem(extends: Option<&Value>, capability: Option<&Value>) -> Option<CapabilityProblem> {
    let value = extends?;
    let extends = value.as_str().filter(|extends| is_roster_entry(extends))?;
    // An entry nothing may declare is never offered as the `capability:` to write.
    let undeclarable = capability_problem(Some(value), false);
    let message = match capability {
        Some(capability) => {
            let declared = capability.as_str().map_or_else(|| json_stringify(Some(capability)), str::to_string);
            format!(
                "'extends: {extends}' names a capability, not a kind to specialize, and this definition already declares 'capability: {declared}'. A kind's capability is declared in 'capability:' alone — remove 'extends: {extends}'."
            )
        }
        None => match undeclarable {
            Some(refused) => format!("'extends: {extends}' names no kind to specialize — remove it. {}", refused.message),
            None => format!(
                "'extends: {extends}' names a capability, not a kind to specialize. A kind's capability is declared in 'capability:' — write 'capability: {extends}' in its place."
            ),
        },
    };
    Some(CapabilityProblem { code: "EXTENDS_ROLE", message })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::definition_registry::DefinitionRegistry;
    use crate::kind_declaration::kind_declaration_of;
    use serde_json::json;

    #[test]
    fn names_the_declarable_roles() {
        assert_eq!(
            declarable_capabilities(),
            [
                "Telo.Callable",
                "Telo.Invocable",
                "Telo.Mount",
                "Telo.Provider",
                "Telo.Runnable",
                "Telo.Service",
                "Telo.Sink",
                "Telo.Type"
            ]
        );
    }

    /// The vectors every runtime judging a `capability:` answers identically —
    /// `analyzer/capability-conformance/README.md`.
    const VECTORS: &str = include_str!("../../capability-conformance/vectors.json");

    #[test]
    fn answers_every_capability_conformance_vector() {
        let vectors: Value = serde_json::from_str(VECTORS).expect("vectors parse");
        for row in vectors["rows"].as_array().expect("rows") {
            let id = row["id"].as_str().expect("id");
            let declares_extends = row["extends"].as_bool().expect("extends");
            let answer = capability_problem(row.get("capability"), declares_extends);
            match row["code"].as_str() {
                None => assert_eq!(answer, None, "{id}"),
                Some(code) => {
                    let answer = answer.unwrap_or_else(|| panic!("{id}: accepted"));
                    assert_eq!(answer.code, code, "{id}");
                    assert_eq!(answer.message, row["message"].as_str().expect("message"), "{id}");
                }
            }
        }
    }

    #[test]
    fn states_when_every_role_reports_observed_state() {
        let vectors: Value = serde_json::from_str(VECTORS).expect("vectors parse");
        let expected: Vec<(String, String)> = vectors["roster"]
            .as_array()
            .expect("roster")
            .iter()
            .map(|row| {
                (
                    row["name"].as_str().expect("name").to_string(),
                    row["observedState"].as_str().expect("observedState").to_string(),
                )
            })
            .collect();
        let actual: Vec<(String, String)> = capability_roster()
            .into_iter()
            .filter_map(|entry| entry.observed_state.map(|timing| (entry.name, timing.to_string())))
            .collect();
        assert_eq!(actual, expected);
        for (name, timing) in &expected {
            assert_eq!(observed_state_of(name), Some(timing.as_str()), "{name}");
        }
    }

    #[test]
    fn accepts_at_a_roster_entry_the_roles_every_slot_vector_lists() {
        let vectors: Value = serde_json::from_str(VECTORS).expect("vectors parse");
        let kind_of_role = |role: &str| format!("Acme.{}", role.trim_start_matches(BUILTIN_PREFIX));
        let documents: Vec<Value> = declarable_capabilities()
            .iter()
            .map(|role| json!({ "kind": "Telo.Definition", "metadata": { "name": role.trim_start_matches(BUILTIN_PREFIX) }, "capability": role }))
            .collect();
        let mut registry = DefinitionRegistry::new();
        for document in &documents {
            registry.register(kind_declaration_of(document).expect("a kind").declared_in(Some("Acme"), None));
        }
        let slots = vectors["slots"].as_array().expect("slots");
        let names: Vec<&str> = slots.iter().map(|slot| slot["name"].as_str().expect("name")).collect();
        assert_eq!(names, capability_roster().iter().map(|entry| entry.name.as_str()).collect::<Vec<_>>());
        for slot in slots {
            let name = slot["name"].as_str().expect("name");
            let accepts: Vec<&str> = slot["accepts"].as_array().expect("accepts").iter().map(|role| role.as_str().expect("role")).collect();
            assert_eq!(roles_under(name), accepts, "{name}");
            for role in declarable_capabilities() {
                let kind = kind_of_role(&role);
                assert_eq!(registry.is_assignable(&kind, name, false), accepts.contains(&role.as_str()), "{kind} at {name}");
            }
        }
    }

    #[test]
    fn answers_every_extends_conformance_vector() {
        let vectors: Value = serde_json::from_str(VECTORS).expect("vectors parse");
        for row in vectors["extends"].as_array().expect("extends") {
            let id = row["id"].as_str().expect("id");
            let answer = extends_role_problem(row.get("extends"), row.get("capability"));
            let expected = row["code"].as_str().map(|code| (code, row["message"].as_str().expect("message")));
            assert_eq!(answer.as_ref().map(|problem| (problem.code, problem.message.as_str())), expected, "{id}");
        }
    }

    #[test]
    fn accepts_every_declarable_role() {
        for role in declarable_capabilities() {
            assert_eq!(capability_problem(Some(&json!(role)), false), None);
        }
    }
}
