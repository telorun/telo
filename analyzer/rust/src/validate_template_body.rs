//! What a template body's dispatch keys name. A PARTIAL twin of
//! `../../nodejs/src/validate-template-body.ts`: only the target a `!ref` dispatch key names
//! among the body's literally named `resources:` entries, held to the kinds the definition's role
//! lists for the key (`body_target_problem`, the reader the kernel's registration shares) and reported as
//! `REFERENCE_KIND_MISMATCH` at the key. The entries' names and kinds, the legacy dispatch
//! spellings, an unknown target and `targets:` have no reader here. Entry-module-scoped, as
//! Node's is: a dependency's body is judged by its own check and by the kernel's registration.
//! A definition whose `schema:` holds an expansion construct writes it outside a template body,
//! which is refused there; that refusal covers the body (`expansionCovers`,
//! `expansion_sites`), so the body is not judged.

use serde_json::Value;
use telo_templating::is_tagged_sentinel;

use crate::definition_registration::DefinitionRegistration;
use crate::entry_ownership::is_entry_owned;
use crate::expansion_sites::definition_schema_covers_body;
use crate::extends_resolution::{effective_contract_field, kind_role, role_of, DefResolver};
use crate::kind_spelling::printed_kind_in;
use crate::module_alias_scope::definition_in_scope;
use crate::ref_sentinel_target::ref_sentinel_target;
use crate::template_dispatch_role::body_target_problem;
use crate::types::{kind_of, name_of, AnalysisDiagnostic, DiagnosticData, DiagnosticResource};
use telo_templating::ref_sentinel_source;

/// The keys a `Telo.Definition` names its dispatch target in.
const DISPATCH_SLOTS: [&str; 4] = ["invoke", "run", "provide", "mount"];

/// `REFERENCE_KIND_MISMATCH` at each dispatch key of the entry's own definitions whose target
/// its key cannot enter.
pub fn body_target_findings(registration: &DefinitionRegistration) -> Vec<AnalysisDiagnostic> {
    let registry = &registration.registry;
    let resolve: &DefResolver = &|kind: &str| registry.resolve(kind);
    let mut out = Vec::new();
    for registered in &registration.definitions {
        let m = registered.manifest;
        if kind_of(m) != Some("Telo.Definition") || !is_entry_owned(registered.module, &registration.root_modules) {
            continue;
        }
        let Some(name) = name_of(m).filter(|name| !name.is_empty()) else { continue };
        if m.get("schema").is_some_and(definition_schema_covers_body) {
            continue;
        }
        let definition_of = |kind: &str| {
            definition_in_scope(registry, kind, registered.module, &registration.aliases, &registration.aliases_by_module)
        };
        let key = match registered.module.filter(|module| !module.is_empty()) {
            Some(module) => format!("{module}.{name}"),
            None => name.to_string(),
        };
        let defining_role = role_of(registry.resolve(&key), registry);
        let entries = m.get("resources").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default();
        for slot in DISPATCH_SLOTS {
            let Some(value) = m.get(slot).filter(|value| !value.is_null()) else { continue };
            let Some(source) = ref_sentinel_source(value) else { continue };
            let target = local_ref_name(value, source);
            // Only an entry named by a literal is a sibling a `!ref` reaches.
            let Some(entry) = entries.iter().find(|entry| entry.pointer("/metadata/name").and_then(Value::as_str) == Some(target.as_str()))
            else {
                continue;
            };
            let kind = entry.get("kind").and_then(Value::as_str);
            let target_definition = kind.and_then(definition_of);
            let role = target_definition.and_then(|definition| kind_role(Some(definition), resolve));
            let provides_output = target_definition.is_some_and(|definition| effective_contract_field(definition, resolve, "outputType").is_some());
            let Some(problem) = body_target_problem(slot, source, defining_role.as_deref(), role.as_deref(), provides_output) else { continue };
            out.push(AnalysisDiagnostic::error(
                "REFERENCE_KIND_MISMATCH",
                format!("{}/{name}: {problem}", printed_kind_in("Telo.Definition", registered.module)),
                DiagnosticData {
                    resource: Some(DiagnosticResource { kind: "Telo.Definition".into(), name: name.to_string() }),
                    file_path: Some(registered.source.to_string()),
                    path: Some(slot.to_string()),
                    ..Default::default()
                },
            ));
        }
    }
    out
}

/// The local name a `!ref` sentinel names — its name for `<name>` and `Self.<name>` — or its
/// text as written for anything else, which names no local declaration.
fn local_ref_name(value: &Value, source: &str) -> String {
    match ref_sentinel_target(value) {
        Some(target) if matches!(target.alias.as_deref(), None | Some("Self")) => target.name,
        _ if is_tagged_sentinel(value) => source.to_string(),
        _ => String::new(),
    }
}
