//! What a `Telo.Definition`'s role says of how it is implemented: the template body keys its role
//! writes (`TEMPLATE_DISPATCH_ROLE_MISMATCH`), that a concrete kind has a controller, an inherited
//! one or a body (`KIND_IMPLEMENTATION_MISSING`), and which kinds a dispatch key's target may be
//! (`REFERENCE_KIND_MISMATCH`). Read from the role's `dispatchTargets`, never a role's name: a key
//! accepts its target by kind, as a reference slot does. Mirrors
//! `../../nodejs/src/template-dispatch-role.ts`, the reader `telo check` and the kernel's
//! definition registration share.

use serde_json::Value;

use crate::role_roster::{
    accepts_role, declarable_roles, dispatch_keys_of, dispatch_targets_of, entry_point_of, quoted_kind_list, EntryPoint,
    TEMPLATE_DISPATCH_KEYS,
};

/// One template body key a role does not dispatch through.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TemplateDispatchRoleProblem {
    /// `TEMPLATE_DISPATCH_ROLE_MISMATCH`.
    pub code: &'static str,
    /// The body key written, the path the problem is reported at.
    pub path: &'static str,
    pub message: String,
}

fn written(definition: &Value, key: &str) -> bool {
    definition.get(key).is_some_and(|value| !value.is_null())
}

/// `'provide:'`, `'run:' or 'targets:'` — the keys a role's kinds write.
fn key_list(keys: &[&str]) -> String {
    let quoted: Vec<String> = keys.iter().map(|key| format!("'{key}:'")).collect();
    match quoted.split_last() {
        None => String::new(),
        Some((last, [])) => last.clone(),
        Some((last, rest)) => format!("{} or {last}", rest.join(", ")),
    }
}

/// Every template body key `definition` writes that its role `role` does not list in its
/// `dispatchTargets`, naming the keys it does and the declarable roles whose kinds write the key.
/// A role not yet known (an unresolved ancestor) is not judged.
pub fn template_dispatch_role_problems(definition: &Value, role: Option<&str>) -> Vec<TemplateDispatchRoleProblem> {
    let Some(role) = role else { return Vec::new() };
    let allowed = dispatch_keys_of(Some(role));
    TEMPLATE_DISPATCH_KEYS
        .into_iter()
        .filter(|key| written(definition, key) && !allowed.contains(key))
        .map(|key| {
            let dispatching: Vec<String> =
                declarable_roles().into_iter().filter(|other| dispatch_keys_of(Some(other)).contains(&key)).collect();
            TemplateDispatchRoleProblem {
                code: "TEMPLATE_DISPATCH_ROLE_MISMATCH",
                path: key,
                message: format!(
                    "'{key}:' is not how a '{role}' is dispatched — {}{}",
                    if !allowed.is_empty() {
                        format!("write {}", key_list(&allowed))
                    } else if entry_point_of(Some(role)) == Some(EntryPoint::None) {
                        format!("a '{role}' is never entered, so its kinds write no body key")
                    } else {
                        format!("a '{role}' is implemented by 'controllers:'")
                    },
                    if dispatching.is_empty() { String::new() } else { format!(", or extend {}", quoted_kind_list(&dispatching)) }
                ),
            }
        })
        .collect()
}

/// Why a concrete kind of role `role` has no implementation, or none when it has one: its own
/// `controllers:`, a body key its role writes, or a controller it inherits along `extends`
/// (`inherits`). A role never entered (entry point `none`) needs none; a role not yet known is
/// not judged.
pub fn kind_implementation_missing(definition: &Value, role: Option<&str>, inherits: bool) -> Option<String> {
    // A role no module kind may take is refused where it is extended.
    let role = role.filter(|role| {
        declarable_roles().iter().any(|declarable| declarable == role) && entry_point_of(Some(role)) != Some(EntryPoint::None)
    })?;
    // A malformed `controllers:` is the schema's to report.
    match definition.get("controllers") {
        None | Some(Value::Null) => {}
        Some(Value::Array(items)) if items.is_empty() => {}
        Some(_) => return None,
    }
    let keys = dispatch_keys_of(Some(role));
    if inherits || keys.iter().any(|key| written(definition, key)) {
        return None;
    }
    Some(if keys.is_empty() {
        "has no controller and no inherited controller".to_string()
    } else {
        format!("has no controller, no inherited controller and no {}", key_list(&keys))
    })
}

/// What is wrong with a template body's `invoke:` / `run:` / `provide:` / `mount:` naming an
/// entry of role `role` (`source` the reference as written) under a definition of role
/// `defining_role`, or none: the entry's kind must be one the defining role's `dispatchTargets`
/// lists for the key — and a provider at `provide:` must declare an `outputType`
/// (`provides_output`), since only then does its `provide()` answer. A role not yet known, and a
/// key the defining role does not write, are not judged. Reported as `REFERENCE_KIND_MISMATCH`.
pub fn body_target_problem(
    slot: &str,
    source: &str,
    defining_role: Option<&str>,
    role: Option<&str>,
    provides_output: bool,
) -> Option<String> {
    let accepted = dispatch_targets_of(defining_role, slot)?;
    let role = role?;
    if !accepts_role(accepted, role) {
        return Some(format!(
            "'{slot}: !ref {source}' names an entry whose kind extends '{role}', which '{slot}:' cannot enter — it enters a kind extending {}.",
            quoted_kind_list(accepted)
        ));
    }
    (slot == "provide" && entry_point_of(Some(role)) == Some(EntryPoint::Provide) && !provides_output).then(|| {
        format!(
            "'{slot}: !ref {source}' names a provider whose kind declares no 'outputType', so its 'provide()' answers nothing — declare an 'outputType' on its kind, or provide through an operation."
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn refuses_a_body_key_the_role_does_not_dispatch_through() {
        let problems = template_dispatch_role_problems(&json!({ "invoke": "one", "provide": "two" }), Some("Telo.Provider"));
        let found: Vec<(&str, &str)> = problems.iter().map(|problem| (problem.path, problem.message.as_str())).collect();
        assert_eq!(found, [("invoke", "'invoke:' is not how a 'Telo.Provider' is dispatched — write 'provide:', or extend 'Telo.Component' or 'Telo.Operation'")]);
        let sink = template_dispatch_role_problems(&json!({ "run": "x" }), Some("Telo.Sink"));
        assert_eq!(
            sink[0].message,
            "'run:' is not how a 'Telo.Sink' is dispatched — a 'Telo.Sink' is implemented by 'controllers:', or extend 'Telo.Service' or 'Telo.Task'"
        );
        let shape = template_dispatch_role_problems(&json!({ "mount": "x" }), Some("Telo.Type"));
        assert_eq!(
            shape[0].message,
            "'mount:' is not how a 'Telo.Type' is dispatched — a 'Telo.Type' is never entered, so its kinds write no body key, or extend 'Telo.Mount'"
        );
        let task = template_dispatch_role_problems(&json!({ "invoke": "x" }), Some("Telo.Task"));
        assert_eq!(task[0].message, "'invoke:' is not how a 'Telo.Task' is dispatched — write 'run:' or 'targets:', or extend 'Telo.Component' or 'Telo.Operation'");
        assert!(template_dispatch_role_problems(&json!({ "invoke": "x" }), None).is_empty());
    }

    #[test]
    fn names_what_a_concrete_kind_lacks() {
        assert_eq!(
            kind_implementation_missing(&json!({}), Some("Telo.Provider"), false).as_deref(),
            Some("has no controller, no inherited controller and no 'provide:'")
        );
        assert_eq!(kind_implementation_missing(&json!({}), Some("Telo.Sink"), false).as_deref(), Some("has no controller and no inherited controller"));
        assert_eq!(kind_implementation_missing(&json!({ "controllers": [] }), Some("Telo.Task"), true), None);
        assert_eq!(kind_implementation_missing(&json!({ "run": "x" }), Some("Telo.Task"), false), None);
        assert_eq!(kind_implementation_missing(&json!({}), Some("Telo.Type"), false), None);
        assert_eq!(kind_implementation_missing(&json!({}), Some("Telo.Template"), false), None);
    }
}
