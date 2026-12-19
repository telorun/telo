//! Whether a `Telo.Definition` of the entry's own modules is implemented, as its role reads it
//! (`template_dispatch_role`, the reader the kernel's registration shares): `KIND_IMPLEMENTATION_MISSING`
//! for a concrete kind with no controller, no inherited controller and no body, at the document.
//! A body key its role does not dispatch is judged with the other role refusals (`analyzer.rs`).
//! Mirrors `../../nodejs/src/validate-kind-implementation.ts`.

use std::collections::HashSet;

use crate::alias_resolver::AliasResolver;
use crate::definition_registry::DefinitionRegistry;
use crate::entry_ownership::is_entry_owned;
use crate::extends_resolution::{is_inherited_delegation, kind_role, DefResolver};
use crate::kind_declaration::kind_declaration_of;
use crate::template_dispatch_role::kind_implementation_missing;
use crate::types::{kind_of, name_of, AnalysisDiagnostic, DiagnosticData, DiagnosticResource};
use crate::validate_extends::KindDocument;

pub fn validate_kind_implementation(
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
        let role = kind_role(own.as_ref(), resolve_def);
        if let Some(missing) = kind_implementation_missing(m, role.as_deref(), is_inherited_delegation(m, resolve_def)) {
            out.push(AnalysisDiagnostic::error("KIND_IMPLEMENTATION_MISSING", format!("{label}: {missing}"), at("")));
        }
    }
    out
}
