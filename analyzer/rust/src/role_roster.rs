//! THE ROLE ROSTER — the closed set of lifecycle roles a kind's `extends:` chain reaches, and the
//! one reader of what each role means. Mirrors `../../nodejs/src/role-roster.ts`, word for word in
//! what it refuses with, so a manifest is refused identically by either kernel.
//!
//! The roster is the built-in `Telo.Abstract` entries carrying `declarable` (`builtins.rs`), read
//! from those entries alone. An entry is a ROLE when it states its `entryPoint` — the method the
//! kernel enters a kind of the role through. A kind's role is the nearest role along its
//! `extends:` chain; roles are kinds, so a slot naming one accepts what extends it, by the one
//! acceptance rule. `Telo.Executable` states no entry point: it is the parent of the two roles a
//! flow runs. `Telo.Template` is the role of the built-in document kinds. Both carry
//! `declarable: false`, so no module kind extends them.
//!
//! Everything that would name a role to decide behaviour reads `entryPoint` instead
//! ([`takes_call_inputs`], [`is_dispatched`]). What a role's template body may dispatch to is its
//! `dispatchTargets`: the body keys its kinds write, each accepting its target by kind, as a
//! reference slot does.

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use serde_json::Value;

use crate::builtins::builtin_entries;

/// The method the kernel enters a kind of a role through: `Mount` for a part a holder registers
/// while it starts; `None` for a role that is never entered (a shape, a built-in document).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EntryPoint {
    Invoke,
    Run,
    Start,
    Provide,
    Call,
    Write,
    Mount,
    None,
}

impl EntryPoint {
    const ALL: [EntryPoint; 8] = [
        EntryPoint::Invoke,
        EntryPoint::Run,
        EntryPoint::Start,
        EntryPoint::Provide,
        EntryPoint::Call,
        EntryPoint::Write,
        EntryPoint::Mount,
        EntryPoint::None,
    ];

    /// The entry point as the roster writes it.
    pub fn as_str(self) -> &'static str {
        match self {
            EntryPoint::Invoke => "invoke",
            EntryPoint::Run => "run",
            EntryPoint::Start => "start",
            EntryPoint::Provide => "provide",
            EntryPoint::Call => "call",
            EntryPoint::Write => "write",
            EntryPoint::Mount => "mount",
            EntryPoint::None => "none",
        }
    }

    fn parse(text: &str) -> Option<EntryPoint> {
        EntryPoint::ALL.into_iter().find(|entry_point| entry_point.as_str() == text)
    }
}

/// One roster entry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RosterEntry {
    /// `Telo.<Name>`.
    pub name: String,
    /// The entry states an entry point.
    pub role: bool,
    /// The method the kernel enters it through; none for an entry that is no role.
    pub entry_point: Option<EntryPoint>,
    /// A module kind may extend it.
    pub declarable: bool,
    /// A kind of this role may declare a derived `throws:` union.
    pub throws_allowed: bool,
    /// When a resource of this role reports observed state — `dispatch`, `init` or `none`; none
    /// for an entry that is no role.
    pub observed_state: Option<&'static str>,
    /// A resource of this role may acquire in `init()` what only one instance can hold, so a
    /// second is never built beside a running one; none for an entry that is no role.
    pub acquires_at_init: Option<bool>,
    pub description: String,
    /// The roster entry this one extends (`Telo.Executable` for Operation and Task); none for
    /// every other entry.
    pub parent: Option<String>,
    /// Each template body key a kind of this role may write, in [`TEMPLATE_DISPATCH_KEYS`] order,
    /// with the roster kinds its target may be. Empty for a role whose kinds write no body key.
    pub dispatch_targets: Vec<(&'static str, Vec<String>)>,
}

/// The keys of a template body that name what dispatching the kind enters.
pub const TEMPLATE_DISPATCH_KEYS: [&str; 5] = ["invoke", "run", "targets", "provide", "mount"];

/// A role's `dispatchTargets` as the roster reads it: an object whose keys are template body
/// keys, each a non-empty list of distinct roster entries. Anything else is a defect in the
/// vocabulary itself, so it panics naming the entry.
fn read_dispatch_targets(file: &str, role: bool, value: Option<&Value>, roster_names: &HashSet<String>) -> Vec<(&'static str, Vec<String>)> {
    let Some(value) = value else { return Vec::new() };
    if !role {
        panic!("sdk/builtins/{file}: 'dispatchTargets' is stated only by a role, one stating 'entryPoint'");
    }
    let map = value
        .as_object()
        .unwrap_or_else(|| panic!("sdk/builtins/{file}: 'dispatchTargets' maps template body keys to roster kinds; found {value}"));
    for key in map.keys() {
        if !TEMPLATE_DISPATCH_KEYS.contains(&key.as_str()) {
            panic!("sdk/builtins/{file}: a 'dispatchTargets' key is one of {}; found '{key}'", TEMPLATE_DISPATCH_KEYS.join(", "));
        }
    }
    TEMPLATE_DISPATCH_KEYS
        .into_iter()
        .filter_map(|key| {
            let kinds = map.get(key)?;
            let list: Vec<String> = kinds
                .as_array()
                .filter(|items| !items.is_empty())
                .and_then(|items| items.iter().map(|item| item.as_str().filter(|kind| roster_names.contains(*kind)).map(str::to_string)).collect())
                .filter(|list: &Vec<String>| list.iter().collect::<HashSet<_>>().len() == list.len())
                .unwrap_or_else(|| {
                    panic!("sdk/builtins/{file}: 'dispatchTargets.{key}' is a non-empty list of distinct roster entries; found {kinds}")
                });
            Some((key, list))
        })
        .collect()
}

/// The values a role's `observedState` takes.
const OBSERVED_STATE_TIMINGS: [&str; 3] = ["dispatch", "init", "none"];

/// The roster, in entry-file order. A role stating no valid `entryPoint`, `observedState` or
/// `acquiresAtInit` is a defect in the vocabulary itself, so it panics naming the entry.
pub fn role_roster() -> &'static [RosterEntry] {
    static ROSTER: OnceLock<Vec<RosterEntry>> = OnceLock::new();
    ROSTER.get_or_init(|| {
        let roster_entries = || builtin_entries().iter().filter(|entry| entry.kind == "Telo.Abstract" && entry.declarable.is_some());
        let roster_names: HashSet<String> = roster_entries().map(|entry| entry.name.clone()).collect();
        roster_entries()
            .map(|entry| {
                let role = entry.data.get("entryPoint").is_some();
                let entry_point = role.then(|| {
                    entry.entry_point.as_deref().and_then(EntryPoint::parse).unwrap_or_else(|| {
                        panic!(
                            "sdk/builtins/{}: 'entryPoint' is one of {}; found {:?}",
                            entry.file,
                            EntryPoint::ALL.map(EntryPoint::as_str).join(", "),
                            entry.data.get("entryPoint")
                        )
                    })
                });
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
                let acquires_at_init = role.then(|| {
                    entry.acquires_at_init.unwrap_or_else(|| {
                        panic!(
                            "sdk/builtins/{}: a role states 'acquiresAtInit', true or false; found {:?}",
                            entry.file,
                            entry.data.get("acquiresAtInit")
                        )
                    })
                });
                RosterEntry {
                    name: entry.name.clone(),
                    role,
                    entry_point,
                    declarable: entry.declarable == Some(true),
                    throws_allowed: entry.throws_allowed == Some(true),
                    observed_state,
                    acquires_at_init,
                    description: entry.description.clone(),
                    parent: entry.data.get("extends").and_then(Value::as_str).map(str::to_string),
                    dispatch_targets: read_dispatch_targets(entry.file, role, entry.data.get("dispatchTargets"), &roster_names),
                }
            })
            .collect()
    })
}

fn entry(name: &str) -> Option<&'static RosterEntry> {
    role_roster().iter().find(|entry| entry.name == name)
}

fn sorted_names(keep: impl Fn(&RosterEntry) -> bool) -> Vec<String> {
    let mut names: Vec<String> = role_roster().iter().filter(|entry| keep(entry)).map(|entry| entry.name.clone()).collect();
    names.sort();
    names
}

/// The roles a module kind may extend, lexically sorted.
pub fn declarable_roles() -> Vec<String> {
    sorted_names(|entry| entry.role && entry.declarable)
}

/// The roles whose kinds may declare a derived `throws:` union, lexically sorted.
pub fn throws_allowed_roles() -> Vec<String> {
    sorted_names(|entry| entry.role && entry.throws_allowed)
}

/// True when `name` is a role of the roster, declarable or not.
pub fn is_role(name: &str) -> bool {
    entry(name).is_some_and(|entry| entry.role)
}

/// True when `name` is an entry of the roster — a role or `Telo.Executable`.
pub fn is_roster_entry(name: &str) -> bool {
    entry(name).is_some()
}

/// The entry point of role `name`, or none for a name that is no role.
pub fn entry_point_of(name: Option<&str>) -> Option<EntryPoint> {
    entry(name?).and_then(|entry| entry.entry_point)
}

/// When a resource of role `name` reports observed state, or none for a name that is no role.
pub fn observed_state_of(name: &str) -> Option<&'static str> {
    entry(name).and_then(|entry| entry.observed_state)
}

/// Whether a resource of role `name` may acquire in `init()` what only one instance can hold, or
/// none for a name that is no role.
pub fn acquires_at_init_of(name: &str) -> Option<bool> {
    entry(name).and_then(|entry| entry.acquires_at_init)
}

/// A roster entry's description, or none for a name outside the roster.
pub fn role_description(name: &str) -> Option<&'static str> {
    entry(name).map(|entry| entry.description.as_str())
}

/// Each roster entry → the roles beneath it: itself when it is a role, and every role whose
/// roster chain reaches it.
fn roles_under_entries() -> &'static HashMap<String, Vec<String>> {
    static ROLES_UNDER: OnceLock<HashMap<String, Vec<String>>> = OnceLock::new();
    ROLES_UNDER.get_or_init(|| {
        let roster = role_roster();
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

/// The roles beneath roster entry `name`, lexically sorted: `name` itself when it is a role, and
/// every role whose roster chain reaches it. Empty for a name outside the roster.
pub fn roles_under(name: &str) -> &'static [String] {
    roles_under_entries().get(name).map(Vec::as_slice).unwrap_or_default()
}

/// Whether a kind entered through `entry_point` is called with arguments, so `inputs` is in scope
/// where its call is evaluated.
pub fn takes_call_inputs(entry_point: Option<EntryPoint>) -> bool {
    matches!(entry_point, Some(EntryPoint::Invoke | EntryPoint::Run))
}

/// Whether entering a kind through `entry_point` answers its caller a value.
pub fn answers_caller(entry_point: Option<EntryPoint>) -> bool {
    matches!(entry_point, Some(EntryPoint::Invoke | EntryPoint::Provide | EntryPoint::Call))
}

/// Whether a kind entered through `entry_point` is dispatched by the kernel — invoked, run or
/// started — so a scope can open, and an observation fall due, at that dispatch.
pub fn is_dispatched(entry_point: Option<EntryPoint>) -> bool {
    matches!(entry_point, Some(EntryPoint::Invoke | EntryPoint::Run | EntryPoint::Start))
}

/// The template body keys role `role`'s kinds may write, in [`TEMPLATE_DISPATCH_KEYS`] order: the
/// keys of its `dispatchTargets`. Empty for a name that is no role.
pub fn dispatch_keys_of(role: Option<&str>) -> Vec<&'static str> {
    role.and_then(entry).map(|entry| entry.dispatch_targets.iter().map(|(key, _)| *key).collect()).unwrap_or_default()
}

/// The roster kinds a template body's `key` accepts as its target under role `role`, as written;
/// none where the role's kinds write no such key.
pub fn dispatch_targets_of(role: Option<&str>, key: &str) -> Option<&'static [String]> {
    role.and_then(entry)?.dispatch_targets.iter().find(|(written, _)| *written == key).map(|(_, kinds)| kinds.as_slice())
}

/// Whether a target whose kind reaches role `target_role` stands where `accepted` roster kinds are
/// named — by the one acceptance rule: `target_role` is one of the roles beneath one of them.
pub fn accepts_role(accepted: &[String], target_role: &str) -> bool {
    accepted.iter().any(|kind| roles_under(kind).iter().any(|role| role == target_role))
}

/// `'Telo.Operation'`, `'Telo.Service' or 'Telo.Task'` — kinds a message names, each quoted, the
/// last joined by `or`.
pub fn quoted_kind_list(kinds: &[String]) -> String {
    let quoted: Vec<String> = kinds.iter().map(|kind| format!("'{kind}'")).collect();
    match quoted.split_last() {
        None => String::new(),
        Some((last, [])) => last.clone(),
        Some((last, rest)) => format!("{} or {last}", rest.join(", ")),
    }
}

/// A refusal of an `extends:` naming a roster entry no module kind may extend.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RoleProblem {
    /// `EXTENDS_NOT_DECLARABLE`.
    pub code: &'static str,
    pub message: String,
}

/// What is wrong with an `extends:` naming a roster entry no module kind may extend, or none.
pub fn extends_not_declarable_problem(value: Option<&Value>) -> Option<RoleProblem> {
    let value = value?.as_str()?;
    let entry = entry(value).filter(|entry| !entry.declarable)?;
    Some(RoleProblem {
        code: "EXTENDS_NOT_DECLARABLE",
        message: format!(
            "'extends: {value}' names no role a kind declared in a module can be: {} Extend one of: {}.",
            entry.description,
            declarable_roles().join(", ")
        ),
    })
}

/// `KIND_ROLE_MISSING`'s sentence: `end` is the kind the `extends:` chain ends at, quoted as the
/// reporting file spells it, or none for a kind that itself declares no `extends:`.
pub fn kind_role_missing_message(end: Option<&str>) -> String {
    match end {
        None => "reaches no role — extend one, or make it a named shape".to_string(),
        Some(end) => format!(
            "reaches no role: its `extends:` chain ends at {end}, which extends none — extend a role there, or make it a named shape (`kind: Telo.JsonSchema`) referenced from `schema:` and extend a role here"
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::definition_registry::DefinitionRegistry;
    use crate::kind_declaration::kind_declaration_of;
    use serde_json::json;

    /// The built-in module's prefix: `Telo.<Name>`.
    const BUILTIN_PREFIX: &str = "Telo.";

    /// The vectors every runtime reading a role answers identically —
    /// `analyzer/role-conformance/README.md`.
    const VECTORS: &str = include_str!("../../role-conformance/vectors.json");

    fn vectors() -> Value {
        serde_json::from_str(VECTORS).expect("vectors parse")
    }

    #[test]
    fn names_the_declarable_roles_and_only_those() {
        assert_eq!(
            declarable_roles(),
            ["Telo.Callable", "Telo.Component", "Telo.Mount", "Telo.Operation", "Telo.Provider", "Telo.Service", "Telo.Sink", "Telo.Task", "Telo.Type"]
        );
        assert_eq!(throws_allowed_roles(), ["Telo.Component", "Telo.Operation", "Telo.Task"]);
        let not_declarable: Vec<(&str, bool)> =
            role_roster().iter().filter(|entry| !entry.declarable).map(|entry| (entry.name.as_str(), entry.role)).collect();
        assert_eq!(not_declarable, [("Telo.Executable", false), ("Telo.Template", true)]);
    }

    #[test]
    fn states_what_every_role_body_dispatches_to() {
        for row in vectors()["roster"].as_array().expect("roster") {
            let name = row["name"].as_str().expect("name");
            let expected: Vec<(String, Vec<String>)> = row["dispatchTargets"]
                .as_object()
                .expect("dispatchTargets")
                .iter()
                .map(|(key, kinds)| {
                    (key.clone(), kinds.as_array().expect("kinds").iter().map(|kind| kind.as_str().expect("kind").to_string()).collect())
                })
                .collect();
            let mut stated: Vec<(String, Vec<String>)> = TEMPLATE_DISPATCH_KEYS
                .into_iter()
                .filter_map(|key| dispatch_targets_of(Some(name), key).map(|kinds| (key.to_string(), kinds.to_vec())))
                .collect();
            let mut expected = expected;
            stated.sort();
            expected.sort();
            assert_eq!(stated, expected, "{name}");
        }
    }

    #[test]
    fn states_every_role_entry_point_when_it_reports_observed_state_and_whether_it_acquires_at_init() {
        let expected: Vec<(String, String, String, bool)> = vectors()["roster"]
            .as_array()
            .expect("roster")
            .iter()
            .map(|row| {
                let text = |key: &str| row[key].as_str().expect(key).to_string();
                (text("name"), text("entryPoint"), text("observedState"), row["acquiresAtInit"].as_bool().expect("acquiresAtInit"))
            })
            .collect();
        let stated: Vec<(String, String, String, bool)> = role_roster()
            .iter()
            .filter(|entry| entry.role)
            .map(|entry| {
                (
                    entry.name.clone(),
                    entry.entry_point.expect("a role's").as_str().to_string(),
                    entry.observed_state.expect("a role's").to_string(),
                    entry.acquires_at_init.expect("a role's"),
                )
            })
            .collect();
        assert_eq!(stated, expected);
        for (name, entry_point, observed_state, acquires_at_init) in &expected {
            assert_eq!(entry_point_of(Some(name)).map(EntryPoint::as_str), Some(entry_point.as_str()), "{name}");
            assert_eq!(observed_state_of(name), Some(observed_state.as_str()), "{name}");
            assert_eq!(acquires_at_init_of(name), Some(*acquires_at_init), "{name}");
        }
    }

    #[test]
    fn answers_every_role_conformance_row() {
        for row in vectors()["rows"].as_array().expect("rows") {
            let id = row["id"].as_str().expect("id");
            let answer = extends_not_declarable_problem(row.get("extends"));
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
    fn answers_every_role_missing_vector() {
        for row in vectors()["missing"].as_array().expect("missing") {
            let id = row["id"].as_str().expect("id");
            assert_eq!(kind_role_missing_message(row.get("end").and_then(Value::as_str)), row["message"].as_str().expect("message"), "{id}");
        }
    }

    #[test]
    fn answers_every_dispatch_vector() {
        for row in vectors()["dispatch"].as_array().expect("dispatch") {
            let id = row["id"].as_str().expect("id");
            let key = row["key"].as_str().expect("key");
            let problems = crate::template_dispatch_role::template_dispatch_role_problems(&json!({ key: "entry" }), row["extends"].as_str());
            let found: Vec<(&str, &str, &str)> = problems.iter().map(|problem| (problem.code, problem.path, problem.message.as_str())).collect();
            assert_eq!(found, [("TEMPLATE_DISPATCH_ROLE_MISMATCH", key, row["message"].as_str().expect("message"))], "{id}");
        }
    }

    #[test]
    fn accepts_at_a_roster_entry_the_roles_every_slot_vector_lists() {
        let documents: Vec<Value> = declarable_roles()
            .iter()
            .map(|role| json!({ "kind": "Telo.Definition", "metadata": { "name": role.trim_start_matches(BUILTIN_PREFIX) }, "extends": role }))
            .collect();
        let mut registry = DefinitionRegistry::new();
        for document in &documents {
            registry.register(kind_declaration_of(document).expect("a kind").declared_in(Some("Acme"), None));
        }
        let vectors = vectors();
        let slots = vectors["slots"].as_array().expect("slots");
        let names: Vec<&str> = slots.iter().map(|slot| slot["name"].as_str().expect("name")).collect();
        assert_eq!(names, role_roster().iter().map(|entry| entry.name.as_str()).collect::<Vec<_>>());
        for slot in slots {
            let name = slot["name"].as_str().expect("name");
            let accepts: Vec<&str> = slot["accepts"].as_array().expect("accepts").iter().map(|role| role.as_str().expect("role")).collect();
            assert_eq!(roles_under(name), accepts, "{name}");
            for role in declarable_roles() {
                let kind = format!("Acme.{}", role.trim_start_matches(BUILTIN_PREFIX));
                assert_eq!(registry.is_assignable(&kind, name, false), accepts.contains(&role.as_str()), "{kind} at {name}");
            }
        }
    }
}
