//! `extends:` on the entry's own kind documents. Mirrors `../../nodejs/src/validate-extends.ts`:
//! `BASE_WITH_TEMPLATE_BODY`, `EXTENDS_MALFORMED` and `EXTENDS_UNKNOWN_TARGET` (for a
//! `Telo.Abstract` too, since the kernel never registers one naming nothing), and for a
//! `Telo.Definition` naming a registered target `EXTENDS_CAPABILITY_MISMATCH` and
//! `EXTENDS_CLOSED_PARENT_ADDS_FIELD`. `extends` is read as written and resolved through the
//! entry's alias table; a dependency's kind documents are its own check's.

use std::collections::HashSet;

use serde_json::Value;

use crate::alias_resolver::AliasResolver;
use crate::capability_roster::{is_capability_role, is_roster_entry};
use crate::definition_registry::DefinitionRegistry;
use crate::entry_ownership::is_entry_owned;
use crate::extends_resolution::{
    controller_bearing_ancestor, effective_author_closure, has_own_controller_or_template, inherited_capability_by,
    is_inherited_delegation, CapabilityReading, DefResolver,
};
use crate::kind_declaration::Definition;
use crate::types::{kind_of, name_of, AnalysisDiagnostic, DiagnosticData, DiagnosticResource};
use crate::kind_spelling::{printed_kind_in, quote_kind, quote_kind_in, quote_written_kind};

/// One kind document the kind stages judge, with the module declaring it.
#[derive(Debug, Clone, Copy)]
pub struct KindDocument<'g> {
    pub manifest: &'g Value,
    pub module: Option<&'g str>,
    /// The file it is written in.
    pub source: &'g str,
}

/// The built-in namespace, resolvable without an import.
const TELO_BUILTIN_ALIAS: &str = "Telo";

/// `^[A-Z][A-Za-z0-9_]*\.[A-Z][A-Za-z0-9_]*$`: two PascalCase segments.
fn is_alias_form(text: &str) -> bool {
    let Some((alias, name)) = text.split_once('.') else { return false };
    let segment = |part: &str| {
        let mut chars = part.chars();
        chars.next().is_some_and(|c| c.is_ascii_uppercase()) && chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
    };
    segment(alias) && segment(name)
}

/// The body keys whose presence names the offending one, in Node's order.
const BODY_KEYS: [&str; 7] = ["resources", "controllers", "invoke", "run", "targets", "provide", "mount"];

pub fn validate_extends(kinds: &[KindDocument], registry: &DefinitionRegistry, aliases: &AliasResolver, root_modules: &HashSet<String>) -> Vec<AnalysisDiagnostic> {
    let mut out = Vec::new();
    let resolve_def: &DefResolver = &|kind: &str| {
        aliases.resolve_kind(kind).and_then(|canonical| registry.resolve(&canonical)).or_else(|| registry.resolve(kind))
    };
    for document in kinds {
        let m = document.manifest;
        let Some(kind) = kind_of(m).filter(|kind| *kind == "Telo.Definition" || *kind == "Telo.Abstract") else { continue };
        let is_definition = kind == "Telo.Definition";
        let Some(name) = name_of(m).filter(|name| !name.is_empty()) else { continue };
        if !is_entry_owned(document.module, root_modules) {
            continue;
        }
        let label = format!("{}/{name}", printed_kind_in(kind, None));
        let at = |path: String| DiagnosticData {
            resource: Some(DiagnosticResource { kind: kind.to_string(), name: name.to_string() }),
            file_path: Some(document.source.to_string()),
            path: Some(path),
            ..Default::default()
        };
        let extends = m.get("extends");

        // `base:` is read only on the inherited-controller path, which a body of the
        // definition's own replaces.
        if is_definition && m.get("base").is_some_and(|base| !base.is_null()) && has_own_controller_or_template(m) {
            let body_key = BODY_KEYS.iter().find(|key| m.get(**key).is_some()).copied().unwrap_or("resources");
            let parent = extends.and_then(Value::as_str).map_or_else(|| "'<no extends>'".to_string(), |parent| quote_written_kind(parent, Some(aliases)));
            out.push(AnalysisDiagnostic::error(
                "BASE_WITH_TEMPLATE_BODY",
                format!(
                    "{label}: 'base:' maps this kind's config onto the inherited controller of {parent}, so the definition may not also declare '{body_key}:'. With '{body_key}:' the kind is a template and 'base:' is never evaluated. Either drop 'base:' and dispatch to a 'resources:' entry with '!ref', or drop '{body_key}:' and build the parent's config in 'base:' alone."
                ),
                at(body_key.to_string()),
            ));
        }

        let Some(extends) = extends else { continue };
        // A roster entry named here is the registration pass's one `EXTENDS_ROLE`.
        if extends.as_str().is_some_and(is_roster_entry) {
            continue;
        }
        let Some(written) = extends.as_str() else {
            out.push(AnalysisDiagnostic::error(
                "EXTENDS_MALFORMED",
                format!("{label}: 'extends' must be a string in alias form \"<Alias>.<Name>\""),
                at("extends".into()),
            ));
            continue;
        };
        if !is_alias_form(written) {
            out.push(AnalysisDiagnostic::error(
                "EXTENDS_MALFORMED",
                format!(
                    "{label}: 'extends: {written}' must be in alias form \"<Alias>.<Name>\" (e.g. \"Acme.Model\"), resolved via this file's Telo.Import declarations."
                ),
                at("extends".into()),
            ));
            continue;
        }
        let prefix = &written[..written.find('.').unwrap_or(written.len())];
        if prefix != TELO_BUILTIN_ALIAS && !aliases.has_alias(prefix) {
            out.push(AnalysisDiagnostic::error(
                "EXTENDS_MALFORMED",
                format!(
                    "{label}: 'extends: {written}' — alias '{prefix}' is not a Telo.Import in this file's scope. Declare the import or correct the alias."
                ),
                at("extends".into()),
            ));
            continue;
        }
        let Some(canonical) = aliases.resolve_kind(written) else {
            out.push(AnalysisDiagnostic::error(
                "EXTENDS_UNKNOWN_TARGET",
                format!("{label}: 'extends' target '{written}' is not an exported kind of alias '{prefix}'."),
                at("extends".into()),
            ));
            continue;
        };
        let Some(target) = registry.resolve(&canonical) else {
            out.push(AnalysisDiagnostic::error(
                "EXTENDS_UNKNOWN_TARGET",
                format!("{label}: 'extends' target {} is not a registered definition.", quote_kind(&canonical, None, Some(written))),
                at("extends".into()),
            ));
            continue;
        };
        if !is_definition {
            continue;
        }
        // Only a roster role is compared: any other value is the roster's one finding.
        let own_role = m.get("capability").and_then(Value::as_str).filter(|capability| is_capability_role(capability));
        if let (Some(own), Some(CapabilityReading::Named(ancestor))) = (own_role, inherited_capability_by(Some(target), resolve_def)) {
            if own != ancestor {
                out.push(AnalysisDiagnostic::error(
                    "EXTENDS_CAPABILITY_MISMATCH",
                    format!(
                        "{label}: declares 'capability: {own}' but extends {} whose inherited capability is '{ancestor}'. Capability is inherited and immutable — omit 'capability' or restate it identically.",
                        quote_written_kind(written, Some(aliases))
                    ),
                    at("capability".into()),
                ));
            }
        }
        // A merge-form child forwards its whole config as its controller-bearing ancestor's,
        // so a field that ancestor's closed schema lacks is refused when the resource is made.
        if m.get("base").is_none_or(Value::is_null) && is_inherited_delegation(m, resolve_def) {
            let Some(ancestor) = controller_bearing_ancestor(Some(written), resolve_def) else { continue };
            out.extend(closed_parent_findings(m, ancestor, resolve_def, &label, &at));
        }
    }
    out
}

/// `EXTENDS_CLOSED_PARENT_ADDS_FIELD` at each own property `ancestor`'s closed schema lacks.
fn closed_parent_findings(
    m: &Value,
    ancestor: &Definition,
    resolve: &DefResolver,
    label: &str,
    at: &dyn Fn(String) -> DiagnosticData,
) -> Vec<AnalysisDiagnostic> {
    let (inherited, additional) = effective_author_closure(ancestor, resolve);
    if additional != Some(Value::Bool(false)) {
        return Vec::new();
    }
    let ancestor_kind = quote_kind_in(&format!("{}.{}", ancestor.module().unwrap_or("undefined"), ancestor.name().unwrap_or("undefined")), None);
    let own = m.pointer("/schema/properties").and_then(Value::as_object);
    own.into_iter()
        .flat_map(|own| own.keys())
        .filter(|prop| !inherited.contains(prop))
        .map(|prop| {
            AnalysisDiagnostic::error(
                "EXTENDS_CLOSED_PARENT_ADDS_FIELD",
                format!(
                    "{label}: declares '{prop}', but {ancestor_kind} closes its schema (additionalProperties: false) and a child without 'base:' forwards its whole config as that kind's config — so '{prop}' is rejected when the resource is created. Add a 'base:' mapping, which makes this kind's fields construction inputs and builds the parent's config explicitly."
                ),
                at(format!("schema.properties.{prop}")),
            )
        })
        .collect()
}
