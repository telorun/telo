//! Registers a `Telo.Definition` document as a kind.
//! Mirrors `../../../nodejs/src/controllers/resource-definition/resource-definition-controller.ts`.
//!
//! The Node controller resolves the kind's controller here, so a broken
//! `controllers:` candidate fails at boot. This one only records the candidate
//! list: a standard-library module ships kinds for several runtimes, and
//! rejecting the module because one of its kinds has no Rust controller would
//! make an unmodified `telo.yaml` unloadable. The resolution happens on first
//! instantiation instead — see `controller_registry::Definition::controller`.

use std::rc::Rc;

use serde_json::Value;

use telo_analyzer::role_roster::{extends_not_declarable_problem, is_role, is_roster_entry, kind_role_missing_message, roles_under};
use telo_analyzer::validate_ref_slots::slot_role_problems;
use telo_analyzer::template_dispatch_role::{kind_implementation_missing, template_dispatch_role_problems};

use crate::controller_registry::Definition;
use crate::declared_display_messages::declared_display_messages;
use crate::error::KernelError;
use crate::runtime_registry::ControllerPolicy;

/// What a kind document's role says of it, refused here by the readers `telo check` reports
/// through, so a dependency's definition — outside the entry-scoped check — is refused for
/// everyone who loads it, as the Node kernel's registration refuses it. Answers the kind's role:
/// the role its `extends:` names. Inheriting another kind is not hosted here yet.
fn refuse_role_problems(document: &Value, name: &str) -> Result<String, KernelError> {
    let label = format!("Telo.Definition '{name}'");
    if let Some(problem) = extends_not_declarable_problem(document.get("extends")) {
        return Err(KernelError::new(format!("ERR_{}", problem.code), format!("{label}: {}", problem.message)));
    }
    let role = match document.get("extends") {
        None => None,
        Some(Value::String(parent)) if is_role(parent) => Some(parent.as_str()),
        Some(_) => {
            return Err(KernelError::new(
                "ERR_UNSUPPORTED_MANIFEST_FEATURE",
                format!("{label}: `extends` naming a kind other than a role is not supported by this kernel yet"),
            ))
        }
    };
    let Some(role) = role else {
        return Err(KernelError::new("ERR_KIND_ROLE_MISSING", format!("{label}: {}", kind_role_missing_message(None))));
    };
    if let Some(problem) = template_dispatch_role_problems(document, Some(role)).into_iter().next() {
        return Err(KernelError::new(format!("ERR_{}", problem.code), format!("{label}: {}", problem.message)));
    }
    if let Some(missing) = kind_implementation_missing(document, Some(role), false) {
        return Err(KernelError::new("ERR_KIND_IMPLEMENTATION_MISSING", format!("{label}: {missing}")));
    }
    Ok(role.to_string())
}

/// A reference slot admitting a task while declaring what the holder passes or what it does with
/// the answer, refused through the reader `telo check` reports through (`X_TELO_REF_INVALID_*`),
/// so a dependency's kind is refused for everyone who loads it, as the Node kernel's registration
/// refuses it. `role_of` answers the role of a module kind a slot names, written in the declaring
/// module's scope; one it cannot resolve is not judged.
pub fn refuse_slot_role_problems(document: &Value, name: &str, role_of: &dyn Fn(&str) -> Option<String>) -> Result<(), KernelError> {
    let Some(schema) = document.get("schema") else { return Ok(()) };
    let roles_of = |kind: &str| -> Option<Vec<String>> {
        if is_roster_entry(kind) {
            return Some(roles_under(kind).to_vec());
        }
        role_of(kind).map(|role| vec![role])
    };
    match slot_role_problems(schema, &format!("Telo.Definition '{name}'"), &roles_of).into_iter().next() {
        Some(problem) => Err(KernelError::new(format!("ERR_{}", problem.code), format!("{} (at '{}')", problem.message, problem.path))),
        None => Ok(()),
    }
}

pub fn register_definition(
    module_name: &str,
    source: &str,
    policy: &ControllerPolicy,
    document: &Value,
    lang: Option<&str>,
) -> Result<Rc<Definition>, KernelError> {
    let name = document
        .get("metadata")
        .and_then(|metadata| metadata.get("name"))
        .and_then(Value::as_str)
        .ok_or_else(|| {
            KernelError::manifest_validation_failed(format!(
                "a Telo.Definition in '{source}' has no metadata.name"
            ))
        })?;

    if name.contains('.') {
        return Err(KernelError::manifest_validation_failed(format!(
            "Telo.Definition '{name}' in '{source}': a kind name must contain no dot — the reference grammar splits on the first one"
        )));
    }

    let role = refuse_role_problems(document, name)?;

    let controllers = match document.get("controllers") {
        None => Vec::new(),
        Some(Value::Array(entries)) => entries
            .iter()
            .map(|entry| {
                entry.as_str().map(str::to_string).ok_or_else(|| {
                    KernelError::manifest_validation_failed(format!(
                        "Telo.Definition '{name}': every `controllers:` entry must be a PURL string, got {entry}"
                    ))
                })
            })
            .collect::<Result<Vec<_>, _>>()?,
        Some(other) => {
            return Err(KernelError::manifest_validation_failed(format!(
                "Telo.Definition '{name}': `controllers:` must be a list of PURL strings, got {other}"
            )))
        }
    };

    let mut definition = Definition::new(
        module_name.to_string(),
        name.to_string(),
        role,
        document.clone(),
        controllers,
        source.to_string(),
        policy.clone(),
    );
    definition.declared_display_messages =
        declared_display_messages(document, &format!("{module_name}.{name}"), lang)?;
    Ok(Rc::new(definition))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A module shipping a function kind must stay loadable here: this kernel
    /// hosts no functions, but refusing the role at registration would refuse
    /// every other kind in the same module.
    #[test]
    fn registers_a_callable_kind() {
        let document = serde_json::json!({
            "kind": "Telo.Definition",
            "metadata": { "name": "Hmac" },
            "extends": "Telo.Callable",
            "controllers": ["pkg:cargo/acme-crypto?local_path=./rust#hmac"],
            "params": [{ "name": "message", "schema": { "type": "string" } }],
            "returns": { "schema": { "type": "string" } },
        });
        let definition = register_definition(
            "Crypto",
            "telo.yaml",
            &ControllerPolicy::default(),
            &document,
            None,
        )
        .expect("a callable kind registers");
        assert_eq!(definition.role, "Telo.Callable");
    }

    /// A dependency's definition no analysis read is refused by the same readers `telo check`
    /// reports through.
    #[test]
    fn refuses_what_a_kinds_role_says_of_it() {
        let cases = [
            (serde_json::json!({ "extends": "Telo.Template" }), "ERR_EXTENDS_NOT_DECLARABLE"),
            (serde_json::json!({}), "ERR_KIND_ROLE_MISSING"),
            (serde_json::json!({ "extends": "Telo.Provider", "invoke": "one" }), "ERR_TEMPLATE_DISPATCH_ROLE_MISMATCH"),
            (serde_json::json!({ "extends": "Telo.Operation" }), "ERR_KIND_IMPLEMENTATION_MISSING"),
        ];
        for (fields, code) in cases {
            let mut document = serde_json::json!({ "kind": "Telo.Definition", "metadata": { "name": "Thing" } });
            document.as_object_mut().unwrap().extend(fields.as_object().unwrap().clone());
            let refused = register_definition("Acme", "telo.yaml", &ControllerPolicy::default(), &document, None)
                .err()
                .unwrap_or_else(|| panic!("{code}: registered"));
            assert_eq!(refused.code, code, "{refused}");
        }
        let missing = register_definition(
            "Acme",
            "telo.yaml",
            &ControllerPolicy::default(),
            &serde_json::json!({ "kind": "Telo.Definition", "metadata": { "name": "Thing" }, "extends": "Telo.Operation" }),
            None,
        )
        .err()
        .expect("refused");
        assert_eq!(missing.message, "Telo.Definition 'Thing': has no controller, no inherited controller and no 'invoke:'");
    }

    /// A slot admitting a task refuses the call keys a task cannot honour, under each key's code.
    #[test]
    fn refuses_a_slot_admitting_a_task_that_declares_a_call() {
        let holder = |slot: Value| {
            serde_json::json!({
                "kind": "Telo.Definition",
                "metadata": { "name": "Holder" },
                "schema": { "type": "object", "properties": { "target": { "x-telo-ref": slot } } }
            })
        };
        let contract = serde_json::json!({ "type": "object", "properties": { "time": { "type": "string" } } });
        let job = |kind: &str| (kind == "Self.Job").then(|| "Telo.Task".to_string());
        let refused = refuse_slot_role_problems(
            &holder(serde_json::json!({ "kind": "Telo.Executable", "use": "call", "inputType": contract })),
            "Holder",
            &job,
        )
        .expect_err("refused");
        assert_eq!(refused.code, "ERR_X_TELO_REF_INVALID_INPUT_TYPE");
        let refused = refuse_slot_role_problems(&holder(serde_json::json!({ "kind": "Self.Job", "use": "call", "outputType": contract })), "Holder", &job)
            .expect_err("refused");
        assert_eq!(refused.code, "ERR_X_TELO_REF_INVALID_OUTPUT_TYPE");
        assert!(refuse_slot_role_problems(&holder(serde_json::json!({ "kind": "Telo.Operation", "use": "call", "inputType": contract })), "Holder", &job).is_ok());
    }
}
