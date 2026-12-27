//! Static validation of a definition's `base:` construction mapping against the parent kind's
//! config schema. Mirrors `../../nodejs/src/validate-base-mapping.ts`: `BASE_MISSING_REQUIRED`
//! (`base:` omits a field the parent schema requires), `BASE_UNKNOWN_FIELD` (a field a closed
//! parent schema does not declare) and `BASE_SCHEMA_MISMATCH` (a CEL-free value violating the
//! parent field's schema). A CEL-bearing value is skipped but counts as present. The entry's own
//! kind documents only; an unresolved `extends:` is `validate_extends`'.
//! The kind of a declaration the mapping writes inline is not judged here: normalization, which
//! draws it out of the mapping, owes it to 3d-18.
//!
//! A parent whose effective schema is synthesized is not judged against, since the fields it
//! derives are not known here: one descending from a need type (3e-20) or from a keyed translations
//! declaration (3d-16).

use std::collections::HashSet;

use serde_json::{Map, Value};
use telo_templating::builtins::cel_expressions_of;
use telo_templating::tagged_sentinel_parts;
use telorun_sdk_core::append_concrete_key;

use crate::alias_resolver::AliasResolver;
use crate::definition_registration::truthy;
use crate::definition_registry::DefinitionRegistry;
use crate::entry_ownership::is_entry_owned;
use crate::extends_resolution::{effective_author_schema, DefResolver};
use crate::kind_spelling::printed_kind_in;
use crate::manifest_schemas::expanded_for_reach;
use crate::schema_validation::{schema_nesting_exceeded_message, ValidationUnfinished, SCHEMA_NESTING_EXCEEDED};
use crate::stand_in_findings::StandIns;
use crate::definition_schema_store::StoreValidation;
use crate::types::{kind_of, name_of, AnalysisDiagnostic, DiagnosticData, DiagnosticResource};
use crate::validate_extends::KindDocument;
use crate::value_type_defaults::plain;

/// Whether a value subtree contains a CEL leaf: such a value can produce anything at runtime, so
/// its type is not statically checkable.
fn contains_cel(value: &Value) -> bool {
    if let Some((engine, source)) = tagged_sentinel_parts(value) {
        if !cel_expressions_of(engine, source).is_empty() {
            return true;
        }
    }
    match value {
        Value::Array(items) => items.iter().any(contains_cel),
        Value::Object(map) => map.values().any(contains_cel),
        _ => false,
    }
}

/// Keys the inherited controller supplies itself when it builds the parent manifest, so `base:`
/// neither has to set them nor may — at the top level only.
const CONTROLLER_SUPPLIED_KEYS: [&str; 2] = ["kind", "metadata"];

/// What the checks of one `base:` read.
struct CheckCtx<'a, 'd> {
    diagnostics: Vec<AnalysisDiagnostic>,
    defs: &'a DefinitionRegistry<'d>,
    label: String,
    resource: DiagnosticResource,
    file_path: String,
    /// The parent's schema: every field is validated where it sits in it, so a `#` reference
    /// names the parent's root.
    document: Value,
}

impl CheckCtx<'_, '_> {
    fn report(&mut self, code: &str, message: String, path: &str) {
        self.diagnostics.push(AnalysisDiagnostic::error(
            code,
            message,
            DiagnosticData {
                resource: Some(self.resource.clone()),
                file_path: Some(self.file_path.clone()),
                path: Some(path.to_string()),
                ..Default::default()
            },
        ));
    }
}

pub fn validate_base_mapping(kinds: &[KindDocument], defs: &DefinitionRegistry, aliases: &AliasResolver, root_modules: &HashSet<String>) -> Vec<AnalysisDiagnostic> {
    let mut diagnostics = Vec::new();
    // A document's `extends:` is read in the importer's scope, a registered definition's by its
    // canonical name, direct first.
    let resolve: &DefResolver = &|kind: &str| defs.resolve(kind).or_else(|| defs.resolve(&aliases.resolve_kind(kind).unwrap_or_else(|| kind.to_string())));
    let schema_of = |definition: &crate::kind_declaration::Definition| defs.registered_schema_of(definition).map(|schema| expanded_for_reach(&schema));
    for document in kinds {
        let m = document.manifest;
        if kind_of(m) != Some("Telo.Definition") {
            continue;
        }
        let Some(Value::Object(base)) = m.get("base").filter(|base| truthy(Some(base))) else { continue };
        let Some(name) = name_of(m).filter(|name| !name.is_empty()) else { continue };
        if !is_entry_owned(document.module, root_modules) {
            continue;
        }
        // Missing / unresolved `extends` is already reported by validate_extends.
        let Some(parent) = m.get("extends").and_then(Value::as_str).filter(|extends| !extends.is_empty()).and_then(resolve) else { continue };
        if defs.not_derived(parent).is_some() {
            continue;
        }
        let parent_schema = effective_author_schema(parent, resolve, &schema_of);
        if !parent_schema.is_object() {
            continue;
        }
        let mut ctx = CheckCtx {
            diagnostics: Vec::new(),
            defs,
            label: format!("{}/{name}", printed_kind_in(kind_of(m).unwrap_or_default(), None)),
            resource: DiagnosticResource { kind: kind_of(m).unwrap_or_default().to_string(), name: name.to_string() },
            file_path: document.source.to_string(),
            document: parent_schema.clone(),
        };
        check_object(base, &parent_schema, "base", &[], &mut ctx);
        diagnostics.append(&mut ctx.diagnostics);
    }
    diagnostics
}

fn check_object(value: &Map<String, Value>, schema: &Value, path: &str, at: &[String], ctx: &mut CheckCtx) {
    let empty = Map::new();
    let properties = schema.get("properties").and_then(Value::as_object).unwrap_or(&empty);
    let is_root = path == "base";
    let required: Vec<&str> = schema
        .get("required")
        .and_then(Value::as_array)
        .map(|names| names.iter().filter_map(Value::as_str).collect::<Vec<_>>())
        .unwrap_or_default()
        .into_iter()
        .filter(|name| !(is_root && CONTROLLER_SUPPLIED_KEYS.contains(name)))
        .collect();
    let additional_false = schema.get("additionalProperties") == Some(&Value::Bool(false));

    for required in required {
        if !value.contains_key(required) {
            let message = format!("{}: '{path}' does not set required parent field '{required}'.", ctx.label);
            ctx.report("BASE_MISSING_REQUIRED", message, path);
        }
    }

    for (key, field_value) in value {
        let field_path = append_concrete_key(path, key);
        let Some(prop_schema) = properties.get(key).filter(|schema| truthy(Some(schema))) else {
            if additional_false {
                let message = format!("{}: '{field_path}' is not a field of the parent kind's schema.", ctx.label);
                ctx.report("BASE_UNKNOWN_FIELD", message, &field_path);
            }
            continue;
        };
        let mut field_at = at.to_vec();
        field_at.extend(["properties".to_string(), key.clone()]);
        // A CEL-bearing value produces its shape at runtime. Recurse into a partially-CEL nested
        // object so its literal sub-fields still get validated.
        if contains_cel(field_value) {
            if let Value::Object(nested) = field_value {
                if prop_schema.get("type").and_then(Value::as_str) == Some("object") && truthy(prop_schema.get("properties")) {
                    check_object(nested, prop_schema, &field_path, &field_at, ctx);
                }
            }
            continue;
        }
        let keys: Vec<&str> = field_at.iter().map(String::as_str).collect();
        match ctx.defs.validate_at_pointer(&plain(field_value), &ctx.document, &keys, StandIns::default()) {
            StoreValidation::Unfinished(error) => {
                let message = schema_nesting_exceeded_message(&ctx.label, &format!("'{field_path}'"), ValidationUnfinished::of(&error));
                ctx.report(SCHEMA_NESTING_EXCEEDED, message, &field_path);
            }
            // A parent whose schema reaches a kind not derived here is not read.
            StoreValidation::NotRead(_) => {}
            StoreValidation::Finished(issues) => {
                // Two keywords refusing one place alike are one mismatch.
                let mut seen = HashSet::new();
                for issue in issues.into_iter().filter(|issue| seen.insert(issue.clone())) {
                    let message = format!("{}: '{field_path}' does not match the parent field's schema: {issue}", ctx.label);
                    ctx.report("BASE_SCHEMA_MISMATCH", message, &field_path);
                }
            }
        }
    }
}
