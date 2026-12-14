//! The dispatch entry points a `Telo.Definition` may declare beside its capability, and the
//! implementation a provider must have. Mirrors `../../nodejs/src/validate-provider-coherence.ts`:
//! `PROVIDE_ON_NON_PROVIDER`, `PROVIDE_DISPATCHER_CONFLICT`, `MOUNT_ON_NON_MOUNT`,
//! `MOUNT_DISPATCHER_CONFLICT` and `PROVIDER_MISSING_IMPLEMENTATION`, over the entry's own
//! definitions, the capability read as inherited.

use std::collections::HashSet;

use serde_json::Value;

use crate::alias_resolver::AliasResolver;
use crate::definition_registry::DefinitionRegistry;
use crate::entry_ownership::is_entry_owned;
use crate::extends_resolution::{controller_bearing_ancestor, inherited_capability_by, CapabilityReading, DefResolver};
use crate::kind_declaration::kind_declaration_of;
use crate::types::{kind_of, name_of, AnalysisDiagnostic, DiagnosticData, DiagnosticResource};
use crate::validate_extends::KindDocument;

/// How a capability prints where Node interpolates it: `<unset>` when none is declared.
fn capability_text(capability: Option<CapabilityReading>, m: &Value) -> String {
    match capability {
        None => "<unset>".into(),
        Some(CapabilityReading::Named(name)) => name.to_string(),
        Some(CapabilityReading::NotText(_)) => crate::schema_error_report::js_string(m.get("capability").unwrap_or(&Value::Null)),
    }
}

pub fn validate_provider_coherence(
    kinds: &[KindDocument],
    registry: &DefinitionRegistry,
    aliases: &AliasResolver,
    root_modules: &HashSet<String>,
) -> Vec<AnalysisDiagnostic> {
    let mut out = Vec::new();
    let resolve_def: &DefResolver = &|kind: &str| {
        aliases.resolve_kind(kind).and_then(|canonical| registry.resolve(&canonical)).or_else(|| registry.resolve(kind))
    };
    for document in kinds {
        let m = document.manifest;
        if kind_of(m) != Some("Telo.Definition") {
            continue;
        }
        let Some(name) = name_of(m).filter(|name| !name.is_empty()) else { continue };
        if !is_entry_owned(document.module, root_modules) {
            continue;
        }
        let label = format!("Telo.Definition/{name}");
        let at = |path: &str| DiagnosticData {
            resource: Some(DiagnosticResource { kind: "Telo.Definition".into(), name: name.to_string() }),
            file_path: Some(document.source.to_string()),
            path: Some(path.to_string()),
            ..Default::default()
        };
        // The document read as itself, so its `extends` is the one written.
        let own = kind_declaration_of(m);
        let capability = inherited_capability_by(own.as_ref(), resolve_def);
        let present = |key: &str| m.get(key).is_some_and(|value| !value.is_null());
        let (has_provide, has_invoke, has_run, has_mount) = (present("provide"), present("invoke"), present("run"), present("mount"));
        let has_controllers = m.get("controllers").and_then(Value::as_array).is_some_and(|items| !items.is_empty());

        if has_provide && !capability.is_some_and(|c| c.is("Telo.Provider")) {
            out.push(AnalysisDiagnostic::error(
                "PROVIDE_ON_NON_PROVIDER",
                format!(
                    "{label}: 'provide:' is only valid on definitions with 'capability: Telo.Provider' (found '{}'). Use 'invoke:' or 'run:' for other capabilities.",
                    capability_text(capability, m)
                ),
                at("provide"),
            ));
        }
        if has_provide && (has_invoke || has_run) {
            let conflict = if has_invoke { "invoke" } else { "run" };
            out.push(AnalysisDiagnostic::error(
                "PROVIDE_DISPATCHER_CONFLICT",
                format!("{label}: 'provide:' cannot co-exist with '{conflict}:'. A definition declares exactly one dispatch entry-point."),
                at("provide"),
            ));
        }
        if has_mount && !capability.is_some_and(|c| c.is("Telo.Mount")) {
            out.push(AnalysisDiagnostic::error(
                "MOUNT_ON_NON_MOUNT",
                format!(
                    "{label}: 'mount:' is only valid on definitions with 'capability: Telo.Mount' (found '{}'). Use 'invoke:' / 'run:' / 'provide:' for other capabilities.",
                    capability_text(capability, m)
                ),
                at("mount"),
            ));
        }
        if has_mount && (has_invoke || has_run || has_provide) {
            let conflict = if has_invoke {
                "invoke"
            } else if has_run {
                "run"
            } else {
                "provide"
            };
            out.push(AnalysisDiagnostic::error(
                "MOUNT_DISPATCHER_CONFLICT",
                format!("{label}: 'mount:' cannot co-exist with '{conflict}:'. A definition declares exactly one dispatch entry-point."),
                at("mount"),
            ));
        }
        // A definition inheriting a controller by delegation is implemented through its parent.
        let written = m.get("extends").and_then(Value::as_str);
        let inherits_controller = written.is_some() && controller_bearing_ancestor(written, resolve_def).is_some();
        if capability.is_some_and(|c| c.is("Telo.Provider")) && !has_controllers && !has_provide && !inherits_controller {
            out.push(AnalysisDiagnostic::error(
                "PROVIDER_MISSING_IMPLEMENTATION",
                format!(
                    "{label}: 'capability: Telo.Provider' requires either 'controllers:' (TS-backed) or 'provide:' (template-backed) to declare an implementation."
                ),
                at("capability"),
            ));
        }
    }
    out
}
