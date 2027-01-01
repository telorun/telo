//! The kernel's side of a resource's construction: resolve the kind, load its
//! controller, validate the document against the kind's schema, refuse one whose
//! references are not all read, refuse a host path it holds that is relative or
//! names the wrong kind of entry, bind the invocation contract, and hand the
//! manifest to the controller.
//! Mirrors `../../nodejs/src/resource-context.ts`.
//!
//! The Node `ResourceContext` is also the object a controller calls back into.
//! Here those callbacks cross the C ABI instead, so the controller-facing half
//! is `controller_loaders/native_abi.rs`'s host vtable and this file is the
//! kernel-facing half.

use std::rc::Rc;

use serde_json::Value;
use telo_analyzer::builtins::is_supported_role;
use telo_analyzer::definition_reference_reach::ReachUnread;
use telo_analyzer::role_roster::{entry_point_of, EntryPoint};
use telo_analyzer::kind_spelling::print_kind;
use telo_analyzer::schema_error_report::value_type_refusal_code;
use telo_analyzer::schema_validation::{schema_nesting_exceeded_message, ValidationUnfinished, SCHEMA_NESTING_EXCEEDED};
use telo_analyzer::runtime_code_of;
use telo_analyzer::value_depth::{max_value_depth, nests_past_value_depth};

use crate::controller_loader::ControllerLoader;
use crate::controller_loaders::native_abi::host_vtable;
use crate::controller_registry::Definition;
use crate::controllers::module::module_references::{undecided_holder, ModuleReach, OwnValues};
use crate::error::KernelError;
use crate::evaluation_context::ResourceInstance;
use crate::host_paths::{refuse_mismatched_host_paths, refuse_relative_host_paths};
use crate::invocation_contract_binding::InvocationContract;

/// Build one resource instance from its document; `undecided` is why its references are not all read,
/// where they are not.
pub fn create_resource(
    definition: Rc<Definition>,
    manifest: &Value,
    name: &str,
    module: &str,
    loader: &ControllerLoader,
    reach: &ModuleReach,
    undecided: Option<&str>,
) -> Result<Rc<ResourceInstance>, KernelError> {
    refuse_unhosted_role(&definition, name)?;

    refuse_text_fields(&definition, name)?;
    refuse_relative_host_path_literals(&definition, manifest, name)?;
    validate_against_kind_schema(&definition, manifest, name, reach)?;
    if let Some(reason) = undecided {
        return Err(undecided_holder(&resource_label(&definition, manifest, name), reason));
    }
    refuse_misplaced_host_paths(&definition, manifest, name)?;

    let contract = InvocationContract::resolve(&definition.manifest, manifest)?;
    let controller = definition.controller(loader)?;
    let shown_kind = print_kind(&definition.kind, None, manifest.get("kind").and_then(Value::as_str));
    refuse_missing_entry_point(&definition, &shown_kind, name, controller.is_invocable())?;
    let host = host_vtable();
    let handle = controller.create(manifest, &host)?;

    Ok(Rc::new(ResourceInstance {
        name: name.to_string(),
        module: module.to_string(),
        kind: definition.kind.clone(),
        shown_kind,
        definition,
        contract,
        handle,
    }))
}

/// A kind whose role this kernel does not host — its entry point is one it does not implement — is
/// refused before anything of the resource is built.
fn refuse_unhosted_role(definition: &Definition, name: &str) -> Result<(), KernelError> {
    if is_supported_role(&definition.role) {
        return Ok(());
    }
    Err(KernelError::new(
        "ERR_ROLE_UNSUPPORTED",
        format!(
            "resource '{name}' has kind '{}', whose role '{}' this kernel does not host yet. It hosts Telo.Operation resources only; run it on the Node kernel.",
            definition.kind, definition.role
        ),
    ))
}

/// A controller that does not implement the entry point its kind's role is entered through is
/// refused when the instance is created. `invoke` is the one entry point this kernel hosts.
fn refuse_missing_entry_point(definition: &Definition, shown_kind: &str, name: &str, invocable: bool) -> Result<(), KernelError> {
    if entry_point_of(Some(&definition.role)) != Some(EntryPoint::Invoke) || invocable {
        return Ok(());
    }
    let role = &definition.role;
    Err(KernelError::new(
        "ERR_CONTROLLER_ENTRY_POINT_MISSING",
        format!(
            "{shown_kind}/{name}: a '{role}' is entered through invoke(), but its controller's instance has no invoke(). Implement invoke() in the controller, or extend the role whose entry point the controller implements."
        ),
    ))
}

/// The `Text` fragment a kind's field or parameter is typed by.
const TEXT_FRAGMENT_REF: &str = "telo://manifest#/$defs/Text";

/// A kind whose schema or parameters reach the `Text` fragment: this kernel builds
/// no text records, so a controller of such a kind would be handed a raw message
/// where every other runtime hands `{ text, context, lang, computed }`.
fn refuse_text_fields(definition: &Definition, name: &str) -> Result<(), KernelError> {
    let params = definition.manifest.get("params").and_then(Value::as_array);
    let reaches = definition.manifest.get("schema").is_some_and(reaches_text)
        || params.is_some_and(|params| {
            params
                .iter()
                .any(|param| param.get("schema").is_some_and(reaches_text))
        });
    if !reaches {
        return Ok(());
    }
    Err(KernelError::new(
        "ERR_UNSUPPORTED_MANIFEST_FEATURE",
        format!(
            "resource '{name}' has kind '{}', which holds a `Text` — a text shown to a person, handed to its controller as a text record — and this kernel does not build text records yet",
            definition.kind
        ),
    ))
}

fn reaches_text(schema: &Value) -> bool {
    match schema {
        Value::Object(object) => {
            object.get("$ref").and_then(Value::as_str) == Some(TEXT_FRAGMENT_REF)
                || object.values().any(reaches_text)
        }
        Value::Array(items) => items.iter().any(reaches_text),
        _ => false,
    }
}

/// A resource as a message names it: its kind as written, its canonical name where they differ.
fn resource_label(definition: &Definition, manifest: &Value, name: &str) -> String {
    format!("{}/{name}", print_kind(&definition.kind, None, manifest.get("kind").and_then(Value::as_str)))
}

/// A relative host path written in the document — what Node's load refuses as
/// `HOST_PATH_RELATIVE` before anything is created, refused here before the schema,
/// whose `x-telo-type` would otherwise word it, since this kernel's analysis reads no
/// host path a resource writes.
fn refuse_relative_host_path_literals(definition: &Definition, manifest: &Value, name: &str) -> Result<(), KernelError> {
    let Some(schema) = definition.manifest.get("schema").filter(|_| definition.declares_host_path()) else {
        return Ok(());
    };
    refuse_relative_host_paths(manifest, schema, &resource_label(definition, manifest, name))
}

/// A host path that exists as the other kind of entry than its slot names, or that
/// cannot be read — checked after the schema, as the Node kernel checks it at creation.
fn refuse_misplaced_host_paths(definition: &Definition, manifest: &Value, name: &str) -> Result<(), KernelError> {
    let Some(schema) = definition.manifest.get("schema").filter(|_| definition.declares_host_path()) else {
        return Ok(());
    };
    refuse_mismatched_host_paths(manifest, schema, &resource_label(definition, manifest, name))
}

/// Check the document against the kind's author-facing schema, compiled once per kind by
/// [`Definition::author_schema`], as Node's creation does: a copy validated, every literal
/// at an instance slot decoded first; a value type's own refusal under its own code, naming
/// the field and the reason, never the value. Each value validated on its own is a leaf of the
/// resource's depth; which ones those are matters only to a resource nested past the limit whole.
fn validate_against_kind_schema(
    definition: &Definition,
    manifest: &Value,
    name: &str,
    reach: &ModuleReach,
) -> Result<(), KernelError> {
    let written_kind = print_kind(&definition.kind, None, manifest.get("kind").and_then(Value::as_str));
    let refused = |reason: String| {
        KernelError::new(
            "ERR_RESOURCE_SCHEMA_VALIDATION_FAILED",
            format!("Resource does not match schema for kind {written_kind}: {reason}"),
        )
    };
    let validator = match definition.author_schema() {
        Ok(Some(validator)) => validator,
        Ok(None) => return Ok(()),
        Err(message) => return Err(refused(message)),
    };
    let value = validator.decoded(manifest);
    let own_values = if nests_past_value_depth(&value) { reach.own_values(manifest) } else { OwnValues::default() };
    let Err(refusal) = validator.check_beside(&value, &own_values.positions) else { return Ok(()) };
    // A validation that could not finish holds no verdict on the resource.
    if refusal.issues.is_none() {
        let label = resource_label(definition, manifest, name);
        let unfinished = ValidationUnfinished::of(&refusal.message);
        if let Some(why) = own_values.unread.filter(|_| unfinished == ValidationUnfinished::ValueDepth) {
            return Err(unread_own_values(&label, &why));
        }
        return Err(KernelError::new(
            runtime_code_of(SCHEMA_NESTING_EXCEEDED),
            schema_nesting_exceeded_message(&label, "the resource", unfinished),
        ));
    }
    if let Some((issue, code)) = refusal.issues.iter().flatten().find_map(|issue| value_type_refusal_code(issue).map(|code| (issue, code))) {
        return Err(KernelError::new(format!("ERR_{code}"), format!("{}: {}", resource_label(definition, manifest, name), issue.message)));
    }
    Err(refused(refusal.message))
}

/// A resource nested past the limit whose reach this kernel cannot read: some value of it may be
/// validated on its own, so whether the resource nests too deeply is not known.
fn unread_own_values(label: &str, why: &ReachUnread) -> KernelError {
    let reason = match why {
        ReachUnread::SynthesizedKind(_) => "its kind's schema reaches a kind whose schema this kernel does not derive",
        ReachUnread::Shape(_) => "its kind's schema reaches a named shape this kernel does not read",
    };
    KernelError::new(
        "ERR_UNSUPPORTED_MANIFEST_FEATURE",
        format!(
            "`{label}`: nests past the {} levels a validation follows, and this kernel cannot tell which of its values are validated on their own: {reason}",
            max_value_depth()
        ),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runtime_registry::ControllerPolicy;

    fn operation() -> Definition {
        Definition::new(
            "Acme".into(),
            "Greet".into(),
            "Telo.Operation".into(),
            serde_json::json!({ "kind": "Telo.Definition", "metadata": { "name": "Greet" }, "extends": "Telo.Operation" }),
            Vec::new(),
            "telo.yaml".into(),
            ControllerPolicy::default(),
        )
    }

    /// An operation's controller lacking `invoke` is refused at creation.
    #[test]
    fn refuses_a_controller_lacking_its_roles_entry_point() {
        let refused = refuse_missing_entry_point(&operation(), "Acme.Greet", "greet", false).expect_err("no invoke");
        assert_eq!(refused.code, "ERR_CONTROLLER_ENTRY_POINT_MISSING");
        assert_eq!(
            refused.message,
            "Acme.Greet/greet: a 'Telo.Operation' is entered through invoke(), but its controller's instance has no invoke(). Implement invoke() in the controller, or extend the role whose entry point the controller implements."
        );
        assert!(refuse_missing_entry_point(&operation(), "Acme.Greet", "greet", true).is_ok());
    }
}
