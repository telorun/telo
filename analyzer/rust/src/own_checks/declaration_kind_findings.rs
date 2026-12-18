//! What a declaration's `kind` says of it: missing, not exported, unimported, undeclared,
//! abstract or deprecated, each as the diagnostic it earns. Mirrors
//! `../../../nodejs/src/own-checks/declaration-kind-findings.ts`.

use serde_json::Value;

use crate::alias_resolver::scope_resolver_for_module;
use crate::analysis_families::stamped_in;
use crate::builtin_vocabulary::BUILTIN_VOCABULARY_NOT_A_MODULE;
use crate::declared_definition::DeclaredDefinition;
use crate::deprecation::read_deprecation;
use crate::instantiable_kind::user_facing_implementations_of;
use crate::kind_spelling::{canonical_kind_name, printed_module_name, quote_kind, quote_kind_in, quoted_kind_in};
use crate::kind_suggest::compute_suggest_kind;
use crate::own_checks::own_check_world::OwnCheckWorld;
use crate::scoped_import_identity::scoped_import_kind_message;
use crate::scoped_import_index::ScopedImportReading;
use crate::types::{kind_of, name_of, AnalysisDiagnostic, DiagnosticData, DiagnosticFix, DiagnosticResource, DiagnosticSeverity, DiagnosticTag, ANALYZER_SOURCE};
use crate::undeclared_kind::{removed_kind_reason, undeclared_kind_message};

/// The finding the `kind` of `m`, declared in `module` and stamped with `source`, earns: no kind
/// or name, a kind its module does not export or does not import, one nothing declares, an
/// abstract one, a deprecated one.
pub fn declaration_kind_findings(
    world: &OwnCheckWorld,
    m: &Value,
    module: Option<&str>,
    source: Option<&str>,
    declared: &DeclaredDefinition,
) -> Option<AnalysisDiagnostic> {
    let scope = world.declared_scope;
    let kind = kind_of(m).unwrap_or_default();
    let at_kind = || DiagnosticData {
        resource: Some(DiagnosticResource { kind: kind.to_string(), name: name_of(m).unwrap_or_default().to_string() }),
        file_path: source.map(str::to_string),
        path: Some("kind".to_string()),
        ..Default::default()
    };
    let undefined = |message: String| AnalysisDiagnostic::error("UNDEFINED_KIND", message, at_kind());
    match declared {
        DeclaredDefinition::Missing { path } => Some(AnalysisDiagnostic::error(
            "MISSING_KIND_OR_NAME",
            "Resource is missing required 'kind' or 'metadata.name' field.",
            DiagnosticData { file_path: source.map(str::to_string), path: Some(path.to_string()), ..Default::default() },
        )),
        DeclaredDefinition::Gated { module, exported } => {
            let suffix = kind.split_once('.').map_or(kind, |(_, suffix)| suffix);
            let exported = if exported.is_empty() { "(none)".to_string() } else { exported.join(", ") };
            let quoted = quote_kind(&format!("{module}.{suffix}"), None, Some(kind));
            let printed = printed_module_name(module);
            Some(AnalysisDiagnostic::error(
                "KIND_NOT_EXPORTED",
                format!(
                    "Kind {quoted} is not exported by module '{printed}'. Add '{suffix}' to that module's exports.kinds to make it importable. Exported kinds: {exported}."
                ),
                at_kind(),
            ))
        }
        DeclaredDefinition::Undeclared { module, name } => {
            let reason = removed_kind_reason((world.library_document)(module), name);
            Some(undefined(undeclared_kind_message(kind, module, name, reason.as_deref())))
        }
        DeclaredDefinition::Unimported { prefix, own_aliases } => {
            let suffix = kind.get(prefix.len() + 1..).unwrap_or_default();
            let repair = match own_aliases.first() {
                Some(alias) => format!("This module imports it as '{alias}' — write '{alias}.{suffix}'."),
                None => "It is loaded through another module's imports, which does not make its kinds available here — add it to this module's 'imports:'.".to_string(),
            };
            let known = scope.aliases.known_aliases();
            let known = if known.is_empty() { "(none)".to_string() } else { known.join(", ") };
            let mut data = at_kind();
            if let Some(alias) = own_aliases.first() {
                let replacement = format!("{alias}.{suffix}");
                data.suggested_kind = Some(replacement.clone());
                data.fix = Some(DiagnosticFix { replacement, tag: None });
            }
            Some(AnalysisDiagnostic::error(
                "UNDEFINED_KIND",
                format!("Kind '{kind}': no module imported with alias '{prefix}' in this module. {repair} Known aliases: {known}."),
                data,
            ))
        }
        DeclaredDefinition::BuiltinVocabulary => Some(undefined(BUILTIN_VOCABULARY_NOT_A_MODULE.to_string())),
        DeclaredDefinition::Undefined => {
            // Worded by the scoped-import index's reader, which decides where each wording holds.
            let worded = |diagnostic: AnalysisDiagnostic| Some(stamped_in("scopedImportKinds", diagnostic));
            match (world.scoped_import_named)(m, module) {
                Some(ScopedImportReading::Named(place)) => return worded(undefined(scoped_import_kind_message(kind, &place))),
                Some(ScopedImportReading::Unread(_) | ScopedImportReading::HolderReach(_)) => return None,
                None => {}
            }
            let suggested = compute_suggest_kind(kind, scope.aliases, scope.defs);
            let hint = suggested.as_ref().map(|s| format!(" Did you mean '{s}'?")).unwrap_or_default();
            let mut data = at_kind();
            if let Some(suggested) = suggested {
                data.fix = Some(DiagnosticFix { replacement: suggested.clone(), tag: None });
                data.suggested_kind = Some(suggested);
            }
            worded(AnalysisDiagnostic::error("UNDEFINED_KIND", format!("No Telo.Definition found for kind '{kind}'.{hint}"), data))
        }
        DeclaredDefinition::NotInstantiable { resolved_kind, scope_resolver, .. } => {
            let canonical = resolved_kind.as_deref().unwrap_or(kind);
            let implementations = user_facing_implementations_of(canonical, scope_resolver.unwrap_or(scope.aliases), scope.defs);
            let kind_info = quote_kind(canonical, None, Some(kind));
            let hint = if implementations.is_empty() {
                "no concrete implementations are registered — import a module that provides one".to_string()
            } else {
                let named: Vec<String> = implementations.iter().map(|kind| canonical_kind_name(kind)).collect();
                format!("instantiate a concrete implementation: {}", named.join(", "))
            };
            Some(AnalysisDiagnostic::error(
                "ABSTRACT_KIND_INSTANTIATED",
                format!("Kind {kind_info} is abstract and cannot be instantiated directly; {hint}."),
                at_kind(),
            ))
        }
        DeclaredDefinition::Ok { definition, own_module, .. } => {
            // A warning at the line that has to change, for the entry's own uses only.
            let deprecation = read_deprecation(definition.document().get("metadata"))?;
            if own_module.as_deref().is_some_and(|module| !scope.root_modules.contains(module)) {
                return None;
            }
            // Resolved in the declaring library's scope, then spelled for the file the warning
            // lands in: `Self.Thing` means nothing there.
            let declaring = scope_resolver_for_module(definition.module(), scope.root_modules, scope.aliases_by_module)
                .unwrap_or(scope.aliases);
            let replacement = deprecation.replaced_by.as_deref().map(|replaced_by| {
                quote_kind_in(&declaring.resolve_kind(replaced_by).unwrap_or_else(|| replaced_by.to_string()), module)
            });
            let instead = replacement.map(|replacement| format!(" Use {replacement} instead.")).unwrap_or_default();
            Some(AnalysisDiagnostic {
                range: None,
                severity: Some(DiagnosticSeverity::Warning),
                code: Some("DEPRECATED_KIND".to_string()),
                source: Some(ANALYZER_SOURCE.to_string()),
                message: format!("Kind {} is deprecated: {}{instead}", quoted_kind_in(kind, module), deprecation.reason),
                tags: Some(vec![DiagnosticTag::Deprecated]),
                data: Some(at_kind()),
            })
        }
        DeclaredDefinition::Skip | DeclaredDefinition::AbstractDocument => None,
    }
}
