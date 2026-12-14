//! OBSERVING SLOTS — a reference slot whose `x-telo-ref` lists `observes`: the kind opening the
//! fulfilment there reports what it found, and the kernel compares it with the need. A PARTIAL
//! twin of `../../nodejs/src/observing-slot.ts`: the deadline table and `observesProblems`, the
//! refusals a kind answers for (`X_TELO_REF_INVALID_OBSERVES`). A kind not yet loaded is not
//! collected as pending — every kind is registered before the check runs here.

use std::collections::HashSet;

use indexmap::IndexMap;
use serde_json::Value;

use crate::extends_resolution::{controller_bearing_ancestor, has_own_controller_or_template, inherited_capability_by, DefResolver};
use crate::kind_declaration::{Definition, ABSTRACT_KIND};
use crate::kind_spelling::{printed_kind_in, quoted_kind_in};
use crate::need_type::need_type_of;
use crate::ref_slot::{is_need_constraint, ref_slot_kinds, ref_slot_observes, NEED_CONSTRAINTS};
use crate::schema_error_report::json_stringify;
use crate::validate_ref_slots::for_each_ref_slot_node;

pub const OBSERVES_CODE: &str = "X_TELO_REF_INVALID_OBSERVES";

/// When an observation is due, by the capability whose instances make it.
pub const OBSERVATION_DEADLINES: [(&str, &str); 4] =
    [("Telo.Provider", "init"), ("Telo.Service", "run"), ("Telo.Runnable", "run"), ("Telo.Invocable", "invoke")];

/// When an observation is due for a kind of `capability`.
pub fn observation_deadline(capability: Option<&str>) -> Option<&'static str> {
    let capability = capability?;
    OBSERVATION_DEADLINES.iter().find(|(name, _)| *name == capability).map(|(_, deadline)| *deadline)
}

/// One refusal of `observes`: the schema path of the `observes` key (or `extends`), and why.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ObservesProblem {
    pub path: String,
    pub message: String,
}

/// The `x-telo-ref` annotations of a slot node stating `observes`, each with its path.
fn observing_carriers<'v>(node: &'v Value, path: &str) -> Vec<(&'v serde_json::Map<String, Value>, String)> {
    let mut carriers = Vec::new();
    if let Some(own) = node.get("x-telo-ref").and_then(Value::as_object) {
        carriers.push((own, format!("{path}.x-telo-ref")));
    }
    for key in ["anyOf", "oneOf"] {
        for (i, branch) in node.get(key).and_then(Value::as_array).into_iter().flatten().enumerate() {
            if let Some(annotation) = branch.get("x-telo-ref").and_then(Value::as_object) {
                carriers.push((annotation, format!("{path}.{key}[{i}].x-telo-ref")));
            }
        }
    }
    carriers.retain(|(annotation, _)| annotation.contains_key("observes"));
    carriers
}

/// Schema path of every observing slot of `schema`, mapped to its first observing annotation's
/// path.
fn observing_slots(schema: Option<&Value>) -> IndexMap<String, String> {
    let mut out = IndexMap::new();
    if let Some(schema) = schema {
        for_each_ref_slot_node(schema, "schema", &mut |node, path| {
            if let Some((_, at)) = observing_carriers(node, path).into_iter().next() {
                out.insert(path.to_string(), at);
            }
        });
    }
    out
}

/// Every refusal of `observes` a kind answers for. The SLOT — its tokens, and that its kind is a
/// need type declaring each constraint — is judged on `own_schema`, the slots the kind writes
/// itself; the HOLDER — a deadline for the observation and a controller to make it — on
/// `merged_schema`, the kind's author schema with what it inherits, an inherited slot's refusal
/// naming the ancestor that declares it and anchored at the kind's own `extends`.
pub fn observes_problems<'r, 'd>(
    definition: &Definition<'d>,
    own_schema: Option<&Value>,
    merged_schema: Option<&Value>,
    resolve: &DefResolver<'_, 'r, 'd>,
    schema_of: &dyn Fn(&Definition<'d>) -> Option<Value>,
) -> Vec<ObservesProblem> {
    let mut problems = Vec::new();
    let name = format!("{} '{}'", definition.kind(), definition.name().unwrap_or("undefined"));
    let module = definition.module();
    if let Some(own_schema) = own_schema {
        for_each_ref_slot_node(own_schema, "schema", &mut |node, path| {
            let observing = observing_carriers(node, path);
            let Some((_, first)) = observing.first() else { return };
            for (annotation, at) in &observing {
                let raw = &annotation["observes"];
                let valid = raw.as_array().is_some_and(|tokens| !tokens.is_empty() && tokens.iter().all(is_need_constraint));
                if !valid {
                    problems.push(ObservesProblem {
                        path: format!("{at}.observes"),
                        message: format!(
                            "{name}: x-telo-ref at '{path}' declares 'observes: {}'. It lists the need constraints the kind reports for the fulfilment it opens at this slot — a non-empty list of {}.",
                            json_stringify(Some(raw)),
                            NEED_CONSTRAINTS.join(", ")
                        ),
                    });
                }
            }
            let observes = ref_slot_observes(node);
            for kind in ref_slot_kinds(node).unwrap_or_default() {
                let Some(target) = resolve(&kind) else { continue };
                let Some(shape) = need_type_of(target) else {
                    problems.push(ObservesProblem {
                        path: format!("{first}.observes"),
                        message: format!(
                            "{name}: x-telo-ref at '{path}' declares 'observes', and its kind {} is not a need type. Only a slot holding a need's fulfilment observes one.",
                            quoted_kind_in(&kind, module)
                        ),
                    });
                    continue;
                };
                for constraint in &observes {
                    let declared = if *constraint == "version" { shape.versioned } else { shape.features.as_ref().is_some_and(|features| !features.is_empty()) };
                    if declared {
                        continue;
                    }
                    let lacking = if *constraint == "version" { "it has no 'version: semver'" } else { "it lists no 'features'" };
                    problems.push(ObservesProblem {
                        path: format!("{first}.observes"),
                        message: format!(
                            "{name}: x-telo-ref at '{path}' observes '{constraint}', which need type {} does not declare ({lacking}), so no need of it can state one.",
                            quoted_kind_in(&kind, module)
                        ),
                    });
                }
            }
        });
    }

    let held = observing_slots(merged_schema);
    if held.is_empty() {
        return problems;
    }
    let Some(kind_problem) = observing_kind_problem(definition, resolve) else { return problems };
    let own = observing_slots(own_schema);
    for (path, at) in &held {
        if let Some(own_at) = own.get(path) {
            problems.push(ObservesProblem {
                path: format!("{own_at}.observes"),
                message: format!("{name}: x-telo-ref at '{path}' declares 'observes', but {kind_problem}"),
            });
            continue;
        }
        let declarer = declaring_ancestor(definition, path, resolve, schema_of)
            .map(|declarer| format!("{} '{}'", printed_kind_in(declarer.kind(), declarer.module()), declarer.name().unwrap_or("undefined")))
            .unwrap_or_else(|| "an ancestor".to_string());
        problems.push(ObservesProblem {
            path: if definition.document().get("extends").is_some() { "extends".to_string() } else { format!("{at}.observes") },
            message: format!("{name}: x-telo-ref at '{path}', inherited from {declarer}, declares 'observes', but {kind_problem}"),
        });
    }
    problems
}

/// The farthest ancestor along `extends` whose schema holds an observing slot at `path` — the
/// one that declared it — never past an ancestor whose `base:` makes its own schema the whole of
/// what it hands down.
fn declaring_ancestor<'r, 'd>(
    definition: &Definition<'d>,
    path: &str,
    resolve: &DefResolver<'_, 'r, 'd>,
    schema_of: &dyn Fn(&Definition<'d>) -> Option<Value>,
) -> Option<&'r Definition<'d>> {
    let mut found = None;
    let mut seen = HashSet::from([definition.key()]);
    let mut current_extends = definition.extends().map(str::to_string);
    let mut current_base = definition.document().get("base");
    while let Some(extends) = current_extends.take() {
        if current_base.is_some_and(|base| !base.is_null()) {
            break;
        }
        let Some(parent) = resolve(&extends) else { break };
        if !seen.insert(parent.key()) {
            break;
        }
        if observing_slots(schema_of(parent).as_ref()).contains_key(path) {
            found = Some(parent);
        }
        current_extends = parent.extends().map(str::to_string);
        current_base = parent.document().get("base");
    }
    found
}

/// Why `definition`'s instances cannot be held to an observation, or `None` when they can.
fn observing_kind_problem<'r, 'd>(definition: &Definition<'d>, resolve: &DefResolver<'_, 'r, 'd>) -> Option<String> {
    if definition.kind() == ABSTRACT_KIND {
        return None;
    }
    let capability = inherited_capability_by(Some(definition), resolve).map(|capability| capability.text());
    if observation_deadline(capability.as_deref()).is_none() {
        let kinds: Vec<&str> = OBSERVATION_DEADLINES.iter().map(|(name, _)| *name).collect();
        return Some(format!(
            "kind capability '{}' has no moment the observation is due — only {} kinds observe. Hold a resource of a kind that opens the fulfilment and observes at its own slot (a Telo.Provider) instead.",
            capability.as_deref().unwrap_or("(none)"),
            kinds.join(", ")
        ));
    }
    let bearer = if has_own_controller_or_template(definition.document()) {
        Some(definition.document())
    } else {
        controller_bearing_ancestor(definition.extends(), resolve).map(|ancestor| ancestor.document())
    };
    let controllers = bearer.and_then(|bearer| bearer.get("controllers")).and_then(Value::as_array);
    if controllers.is_none_or(|controllers| controllers.is_empty()) {
        return Some(format!(
            "its instances are served by {}, which has no code to report an observation. Observe in a kind whose controller opens the fulfilment (a Telo.Provider).",
            if bearer.is_some() { "the kernel's template controller" } else { "no controller" }
        ));
    }
    None
}
