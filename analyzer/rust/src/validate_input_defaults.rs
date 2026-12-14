//! A module input's `default:` checked against the input's own declaration — the static
//! twin of the kernel's resolution, which refuses the whole application at boot when the
//! default it falls back to does not fit. Mirrors `../../nodejs/src/validate-input-defaults.ts`.
//!
//! A default is read the way the kernel reads it: decoded through each instance type's
//! plain encoding — an Application binding's default against the residual schema, a
//! Library's against the rest of its entry — with a host path standing as the anchor it is
//! resolved against. Entry-module-scoped: a dependency's inputs are its author's to fix.
//!
//! A named shape an entry references is read by its canonical id, the entry made canonical in
//! the declaring module first, through `shape_of` — the plain shape reader's class of it
//! (`document_findings::input_shape_lookup`). A shape it does not answer, absent or not read,
//! leaves the default unjudged.

use std::collections::HashSet;

use indexmap::IndexMap;
use serde_json::Value;
use telo_templating::is_tagged_sentinel;

use crate::alias_resolver::AliasResolver;
use crate::host_path_slot::host_anchor_for;
use crate::manifest_navigation::resolve_schema_pointer;
use crate::module_alias_scope::declaring_module_scope;
use crate::plain_literal_decoding::walk_text_leaves;
use crate::residual_schema::residual_entry_schema;
use crate::resolve_schema_type_refs::{canonical_shape_schema, with_canonical_ref_sentinels};
use crate::schema_error_report::value_type_refusal_code;
use crate::schema_validation::{schema_nesting_exceeded_message, validate_against_schema_with_shapes, ValidationUnfinished, SCHEMA_NESTING_EXCEEDED};
use crate::types::{AnalysisDiagnostic, DiagnosticData, DiagnosticResource};
use crate::validate_requires::SourcedDocument;
use crate::value_type_defaults::decode_plain_literal_with;
use crate::kind_spelling::printed_kind_in;

/// The alias scopes a module document's entries are read in.
pub struct InputDefaultsScope<'a> {
    pub aliases: &'a AliasResolver,
    pub aliases_by_module: &'a IndexMap<String, AliasResolver>,
    pub root_modules: &'a HashSet<String>,
}

/// `canonicalInModule`: `schema` with every named-shape reference made canonical in `module`.
pub fn canonical_in_module(schema: &Value, module: &str, scope: &InputDefaultsScope) -> Value {
    let table = declaring_module_scope(Some(module), scope.aliases, scope.aliases_by_module, scope.root_modules);
    let declaring = |alias: &str, name: &str| table.declaring_module(alias, name).map(str::to_string);
    canonical_shape_schema(&with_canonical_ref_sentinels(schema, Some(module), &declaring), module, &declaring)
}

const APPLICATION: &str = "Telo.Application";
const LIBRARY: &str = "Telo.Library";

/// Stands in for a host path, which is anchored rather than refused here.
const ANCHORED: &str = "/";

fn holds_tag(value: &Value) -> bool {
    if is_tagged_sentinel(value) {
        return true;
    }
    match value {
        Value::Array(items) => items.iter().any(holds_tag),
        Value::Object(map) => map.values().any(holds_tag),
        _ => false,
    }
}

/// `fallback` with every text at a host-path slot replaced by the anchor.
fn anchored<'s>(fallback: &Value, schema: &'s Value, external: &crate::schema_compat::ExternalSchemaResolver<'s>) -> Value {
    let mut pointers = Vec::new();
    walk_text_leaves::<()>(
        fallback,
        schema,
        &mut |slot, text, pointer| {
            if host_anchor_for(slot, text).is_some() {
                pointers.push(pointer.to_string());
            }
            Ok(())
        },
        Some(external),
    )
    .expect("the walk raises nothing");
    let mut out = fallback.clone();
    for pointer in pointers {
        if let Some(leaf) = out.pointer_mut(&pointer) {
            *leaf = Value::String(ANCHORED.into());
        }
    }
    out
}

/// Each shape a schema reaches by canonical id, read once through `shape_of`, for the decoding's
/// references: the node a reference names, in its shape.
struct ReachedShapes {
    shapes: IndexMap<String, Option<Value>>,
}

impl ReachedShapes {
    fn of(schema: &Value, shape_of: &dyn Fn(&str) -> Option<Value>) -> Self {
        fn visit(node: &Value, shape_of: &dyn Fn(&str) -> Option<Value>, shapes: &mut IndexMap<String, Option<Value>>) {
            match node {
                Value::Array(items) => items.iter().for_each(|item| visit(item, shape_of, shapes)),
                Value::Object(map) => {
                    for (key, value) in map {
                        if key != "$ref" {
                            if !key.starts_with("x-telo-") {
                                visit(value, shape_of, shapes);
                            }
                            continue;
                        }
                        let Some(id) = value.as_str().and_then(|reference| reference.split('#').next()) else { continue };
                        if telorun_sdk_core::parse_canonical_type_schema_id(id).is_none() || shapes.contains_key(id) {
                            continue;
                        }
                        let shape = shape_of(id);
                        shapes.insert(id.to_string(), shape.clone());
                        if let Some(shape) = shape {
                            visit(&shape, shape_of, shapes);
                        }
                    }
                }
                _ => {}
            }
        }
        let mut shapes = IndexMap::new();
        visit(schema, shape_of, &mut shapes);
        ReachedShapes { shapes }
    }

    fn resolve(&self, reference: &str) -> Option<&Value> {
        let (id, pointer) = reference.split_once('#').map(|(id, pointer)| (id, format!("#{pointer}"))).unwrap_or((reference, "#".to_string()));
        resolve_schema_pointer(self.shapes.get(id)?.as_ref()?, &pointer)
    }
}

pub fn validate_input_defaults(
    documents: &[SourcedDocument],
    root_modules: &HashSet<String>,
    scope: &InputDefaultsScope,
    shape_of: &dyn Fn(&str) -> Option<Value>,
) -> Vec<AnalysisDiagnostic> {
    let mut out = Vec::new();
    for document in documents {
        let manifest = document.manifest;
        let Some(kind) = manifest.get("kind").and_then(Value::as_str).filter(|k| *k == APPLICATION || *k == LIBRARY) else { continue };
        let name = manifest.pointer("/metadata/name").and_then(Value::as_str).unwrap_or("");
        let shown = printed_kind_in(kind, None);
        if !root_modules.contains(name) {
            continue;
        }
        let at = |path: String| DiagnosticData {
            resource: Some(DiagnosticResource { kind: kind.to_string(), name: name.to_string() }),
            file_path: Some(document.source.to_string()),
            path: Some(path),
            ..Default::default()
        };
        for block in ["variables", "secrets"] {
            let Some(entries) = manifest.get(block).and_then(Value::as_object) else { continue };
            for (key, raw) in entries {
                let Some(entry) = raw.as_object() else { continue };
                // `default: null` declares that the input may be absent, whatever its type;
                // a default holding a tag is never read as a value.
                let Some(fallback) = entry.get("default").filter(|d| !d.is_null() && !holds_tag(d)) else { continue };
                let written = if entry.contains_key("env") || entry.contains_key("arg") {
                    residual_entry_schema(raw)
                } else {
                    let mut rest = entry.clone();
                    rest.remove("default");
                    Value::Object(rest)
                };
                let schema = canonical_in_module(&written, name, scope);
                let reached = ReachedShapes::of(&schema, shape_of);
                let external = |reference: &str| reached.resolve(reference);
                let value = decode_plain_literal_with(&anchored(fallback, &schema, &external), &schema, &external);
                // A validation that could not finish is the schema's own finding.
                let issues = match validate_against_schema_with_shapes(&value, &schema, &|id| reached.shapes.get(id).cloned().flatten()) {
                    Ok(issues) => issues,
                    Err(error) => {
                        out.push(AnalysisDiagnostic::error(
                            SCHEMA_NESTING_EXCEEDED,
                            schema_nesting_exceeded_message(
                                &format!("{}/{name}", printed_kind_in(kind, None)),
                                &format!("the default of {block}.{key}"),
                                ValidationUnfinished::of(&error),
                            ),
                            at(format!("{block}.{key}.default")),
                        ));
                        continue;
                    }
                };
                for issue in issues {
                    let text = issue.message.strip_prefix("/ ").unwrap_or(&issue.message).to_string();
                    out.push(AnalysisDiagnostic::error(
                        value_type_refusal_code(&issue).as_deref().unwrap_or("DEFAULT_INVALID"),
                        format!(
                            "{shown}/{name}: the default of {block}.{key} {text}. A default is the value the input holds when nothing supplies one, so it must satisfy the input's own declaration."
                        ),
                        at(format!("{block}.{key}.default")),
                    ));
                }
            }
        }
        // Every declared port is assigned under a runner, so none may be absent.
        if kind != APPLICATION {
            continue;
        }
        let Some(ports) = manifest.get("ports").and_then(Value::as_object) else { continue };
        for (key, entry) in ports {
            if !entry.as_object().is_some_and(|entry| entry.get("default").is_some_and(Value::is_null)) {
                continue;
            }
            out.push(AnalysisDiagnostic::error(
                "DEFAULT_INVALID",
                format!(
                    "{shown}/{name}: the default of ports.{key} is null, but a port never admits absence — every declared port is assigned wherever the application runs. Give it a port number, or leave 'default:' out to require one."
                ),
                at(format!("ports.{key}.default")),
            ));
        }
    }
    out
}

/// `isNullPortDefaultFinding`: whether a schema finding at `path` is a port's `default: null`,
/// which `DEFAULT_INVALID` reports once.
pub fn is_null_port_default_finding(manifest: &Value, path: &str) -> bool {
    if manifest.get("kind").and_then(Value::as_str) != Some(APPLICATION) {
        return false;
    }
    let Some(port) = path.strip_prefix("ports.").and_then(|rest| rest.strip_suffix(".default")) else { return false };
    !port.is_empty() && !port.contains('.') && manifest.get("ports").and_then(|ports| ports.get(port)).and_then(|entry| entry.get("default")).is_some_and(Value::is_null)
}
