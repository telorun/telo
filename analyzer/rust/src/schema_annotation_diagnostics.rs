//! The diagnostics of a kind's reference constraints (`x-telo-ref` and its siblings) and of its
//! reference-slot declarations. A PARTIAL twin of
//! `../../nodejs/src/schema-annotation-diagnostics.ts`: `refConstraintDiagnostic` and
//! `refSlotIssueDiagnostic`. The file's `x-telo-type` and projection diagnostics
//! (`valueTypeSlotDiagnostic`, `schemaProjectionDiagnostic`, `schemaAnnotationFindings`) and its
//! `copiedPlain` have no reader here (3d-17).

use serde_json::Value;

use crate::definition_registry::DefinitionRegistry;
use crate::resolve_schema_ref_kinds::{KindAnnotation, RefConstraintIssue, RefConstraintReason};
use crate::types::{kind_of, name_of, AnalysisDiagnostic, DiagnosticData, DiagnosticResource, DiagnosticSeverity};
use crate::undeclared_kind::{removed_kind_reason, undeclared_kind_message};
use crate::validate_ref_slots::RefSlotIssue;

/// The place a declaration's own finding is anchored at: the declaration, its file and `path`.
fn at(manifest: &Value, source: Option<&str>, path: &str) -> DiagnosticData {
    DiagnosticData {
        resource: Some(DiagnosticResource { kind: kind_of(manifest).unwrap_or_default().to_string(), name: name_of(manifest).unwrap_or_default().to_string() }),
        file_path: source.map(str::to_string),
        path: Some(path.to_string()),
        ..Default::default()
    }
}

/// What a name the scope resolved nothing for says of the aliases it knows.
fn known(issue: &RefConstraintIssue) -> String {
    if issue.known_aliases.is_empty() { "(none)".to_string() } else { issue.known_aliases.join(", ") }
}

const WHERE_IT_CAN_BE_WRITTEN: &str =
    "The prefix must be an import alias declared in this file's 'imports:' map, 'Self' for a kind in this library, or 'Telo' for a built-in";

/// A reference constraint a kind's schema writes that names no kind, as a diagnostic. `library` is
/// the `Telo.Library` document of an imported module.
pub fn ref_constraint_diagnostic<'l>(
    issue: &RefConstraintIssue,
    manifest: &Value,
    source: Option<&str>,
    defs: &DefinitionRegistry,
    library: &dyn Fn(&str) -> Option<&'l Value>,
) -> Option<AnalysisDiagnostic> {
    // An `unknown` prefix is also what an ALREADY-CANONICAL value looks like (`acme.Store` names a
    // module, not an alias). Now that every kind is registered, the registry separates the two:
    // anything it resolves was canonical, anything it doesn't names nothing at all.
    if issue.reason == RefConstraintReason::Unknown && defs.resolve(&issue.reference).is_some() {
        return None;
    }
    let data = at(manifest, source, &issue.path);
    let (reference, path, aliases) = (&issue.reference, &issue.path, known(issue));
    let family = |rules: &str, subject: &str, consequence: &str| {
        AnalysisDiagnostic::error(
            if rules == "x-telo-resource-rules" { "RESOURCE_RULE_INVALID" } else { "REFERRER_RULE_INVALID" },
            format!("{rules} {subject} at '{path}' names no kind. {WHERE_IT_CAN_BE_WRITTEN}. {consequence} Known aliases: {aliases}."),
            data.clone(),
        )
    };
    Some(match issue.annotation {
        // A filter naming no kind matches no referrer, so the rule would pass on every manifest
        // while checking nothing — reported at the kind that wrote it.
        KindAnnotation::Referrer => family("x-telo-referrer-rules", &format!("'referrer: {reference}'"), "A filter that matches nothing leaves the rule inert."),
        // A walk finding no reference of a kind that does not exist checks nothing, while every
        // resource reads as passing it.
        KindAnnotation::Reachable => family(
            "x-telo-resource-rules",
            &format!("'reachable.kind: {reference}'"),
            "A walk for a kind that does not exist finds nothing, so the rule checks nothing.",
        ),
        // `satisfies` against a kind that does not exist holds for nothing.
        KindAnnotation::ResourceRuleKinds => family(
            "x-telo-resource-rules",
            &format!("'kinds' entry '{reference}'"),
            "'satisfies' against a kind that does not exist holds for nothing.",
        ),
        KindAnnotation::ReferrerRuleKinds => family(
            "x-telo-referrer-rules",
            &format!("'kinds' entry '{reference}'"),
            "'satisfies' against a kind that does not exist holds for nothing.",
        ),
        // An unresolvable provider kind would leave the requirement silently unenforced.
        KindAnnotation::Zone => AnalysisDiagnostic::error(
            "ZONE_PROVIDER_UNRESOLVED",
            format!(
                "x-telo-requires-zone '{reference}' at '{path}' names no kind. {WHERE_IT_CAN_BE_WRITTEN}. An unresolvable zone would leave the requirement silently unenforced. Known aliases: {aliases}."
            ),
            data,
        ),
        KindAnnotation::Ref | KindAnnotation::CoReferrer => match issue.reason {
            RefConstraintReason::Legacy => {
                let mut warning = AnalysisDiagnostic::error(
                    "X_TELO_REF_LEGACY_IDENTITY",
                    format!(
                        "x-telo-ref '{reference}' at '{path}' uses the deprecated '<namespace>/<module>#<Kind>' form. Write the target as an alias-qualified kind instead — '<Alias>.<Kind>' for a module declared in this file's 'imports:' map, 'Self.<Kind>' for a kind in this library, or 'Telo.<Kind>' for a built-in kind."
                    ),
                    data,
                );
                warning.severity = Some(DiagnosticSeverity::Warning);
                warning
            }
            RefConstraintReason::Gated => {
                let name = reference.split_once('.').map_or(reference.as_str(), |(_, name)| name);
                let (module, exported) = issue.gate.as_ref().map_or(("", &[][..]), |(module, exported)| (module.as_str(), exported.as_slice()));
                // Existence is asked before the gate.
                if !module.is_empty() && defs.resolve(&format!("{module}.{name}")).is_none() {
                    let reason = library(module).and_then(|library| removed_kind_reason(Some(library), name));
                    AnalysisDiagnostic::error(
                        "UNDEFINED_KIND",
                        format!("x-telo-ref at '{path}': {}", undeclared_kind_message(reference, module, name, reason.as_deref())),
                        data,
                    )
                } else {
                    AnalysisDiagnostic::error(
                        "KIND_NOT_EXPORTED",
                        format!(
                            "x-telo-ref '{reference}' at '{path}' targets a kind module '{module}' does not export. Add '{name}' to that module's exports.kinds. Exported kinds: {}.",
                            if exported.is_empty() { "(none)".to_string() } else { exported.join(", ") }
                        ),
                        data,
                    )
                }
            }
            RefConstraintReason::Unknown => AnalysisDiagnostic::error(
                "X_TELO_REF_UNRESOLVED",
                format!(
                    "x-telo-ref '{reference}' at '{path}' names no kind. The prefix must be an import alias declared in this file's 'imports:' map, 'Self' for a kind in this library, or 'Telo' for a built-in kind. An unresolvable constraint would leave the slot accepting any resource. Known aliases: {aliases}."
                ),
                data,
            ),
        },
    })
}

/// One mapping from a ref-slot issue to a diagnostic.
pub fn ref_slot_issue_diagnostic(issue: &RefSlotIssue, manifest: &Value, source: Option<&str>) -> AnalysisDiagnostic {
    AnalysisDiagnostic::error(issue.code, issue.message.clone(), at(manifest, source, &issue.path))
}
