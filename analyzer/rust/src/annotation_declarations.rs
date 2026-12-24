//! The strict half of the annotations a kind types its value tree with, reported where the
//! annotation is written: a kind document's `schema:` and inline `inputType:`, and a named
//! shape's `schema:`, for the entry's own modules. A PARTIAL twin of
//! `../../nodejs/src/annotation-declarations.ts` and of the `annotations` relation reader of
//! `../../nodejs/src/analyzer.ts`, walking a `schema:` as the former does — `properties`,
//! `patternProperties`, `$defs` / `definitions`, `additionalProperties`, `not` / `if` / `then` /
//! `else` / `contains` / `x-telo-error-context`, `items`, the union and `allOf` branches and an
//! `x-telo-context` — and an input contract through the plain subschema keywords alone, with
//! `x-telo-known-values` its only reader here (`known_values`): a malformed annotation, and on a
//! kind document a `keysOf` naming no map of the kind's resources; and `x-telo-idempotent-input`
//! (`idempotent_input`), whose malformed value is reported the same way and whose `defaultAt` is
//! held to the kind declaring or taking the contract. Node's other
//! annotations of the file have no reader here yet.

use std::collections::HashSet;

use serde_json::Value;
use telo_templating::is_tagged_sentinel;

use crate::definition_registration::DefinitionRegistration;
use crate::entry_ownership::is_entry_owned;
use crate::idempotent_input::{idempotent_contract_problems, idempotent_input_problem, IDEMPOTENT_INPUT_ANNOTATION};
use crate::kind_declaration::{ABSTRACT_KIND, DEFINITION_KIND};
use crate::kind_spelling::printed_kind_in;
use crate::known_values::{effective_schema_of, known_values_annotation_problem, KindPointerReach, KNOWN_VALUES};
use crate::loaded_types::LoadedGraph;
use crate::module_alias_scope::module_alias_scope;
use crate::named_shape_reading::{holds_expansion, NamedShapes};
use crate::system_kinds::JSON_SCHEMA;
use crate::types::{kind_of, name_of, AnalysisDiagnostic, DiagnosticData, DiagnosticResource};
use crate::value_schema_walk::{render_value_path, PathSegment, SchemaPlace};

const SCHEMA_VIOLATION: &str = "SCHEMA_VIOLATION";

/// One misused annotation, at the place it is written from the document root.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AnnotationProblem {
    pub code: &'static str,
    pub path: String,
    pub message: String,
}

/// Which keywords a walk enters: a kind's or a shape's `schema:` also enters the CEL context
/// regions (`x-telo-context`, `x-telo-error-context`), a contract the plain keywords alone.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SchemaDocument {
    Schema,
    Contract,
}

/// Every misuse of the annotations in one schema document written at `at` of its manifest
/// (`["schema"]`); `reach` holds each `keysOf` to the kind whose resources it is read from.
pub fn annotation_declaration_problems(
    schema: &Value,
    at: &[PathSegment],
    document: SchemaDocument,
    reach: Option<&KindPointerReach>,
) -> Vec<AnnotationProblem> {
    let mut problems = Vec::new();
    let mut seen = HashSet::new();
    visit(schema, &mut at.to_vec(), document, reach, &mut seen, &mut problems);
    problems
}

fn visit(
    node: &Value,
    path: &mut Vec<PathSegment>,
    document: SchemaDocument,
    reach: Option<&KindPointerReach>,
    seen: &mut HashSet<*const Value>,
    problems: &mut Vec<AnnotationProblem>,
) {
    let Some(map) = node.as_object() else { return };
    if !seen.insert(node as *const Value) {
        return;
    }
    if let Some(annotation) = map.get(KNOWN_VALUES) {
        path.push(PathSegment::Key(KNOWN_VALUES.to_string()));
        let at = render_value_path(path);
        path.pop();
        if let Some(message) = known_values_annotation_problem(annotation, &at, reach) {
            problems.push(AnnotationProblem { code: SCHEMA_VIOLATION, path: at, message });
        }
    }
    if map.contains_key(IDEMPOTENT_INPUT_ANNOTATION) {
        path.push(PathSegment::Key(IDEMPOTENT_INPUT_ANNOTATION.to_string()));
        let at = render_value_path(path);
        path.pop();
        if let Some(message) = idempotent_input_problem(map, &at) {
            problems.push(AnnotationProblem { code: SCHEMA_VIOLATION, path: at, message });
        }
    }
    let mut enter = |path: &mut Vec<PathSegment>, keys: &[PathSegment], child: &Value| {
        path.extend(keys.iter().cloned());
        visit(child, path, document, reach, seen, problems);
        path.truncate(path.len() - keys.len());
    };
    let key = |text: &str| PathSegment::Key(text.to_string());
    for group in ["properties", "patternProperties", "$defs", "definitions"] {
        if let Some(children) = map.get(group).and_then(Value::as_object) {
            for (name, child) in children {
                enter(path, &[key(group), key(name)], child);
            }
        }
    }
    let singles: &[&str] = match document {
        SchemaDocument::Schema => &["additionalProperties", "not", "if", "then", "else", "contains", "x-telo-error-context"],
        SchemaDocument::Contract => &["additionalProperties", "not", "if", "then", "else", "contains"],
    };
    for single in singles {
        if let Some(child) = map.get(*single) {
            enter(path, &[key(single)], child);
        }
    }
    match map.get("items") {
        Some(Value::Array(items)) => {
            for (index, item) in items.iter().enumerate() {
                enter(path, &[key("items"), PathSegment::Index(index)], item);
            }
        }
        Some(item) => enter(path, &[key("items")], item),
        None => {}
    }
    for group in ["oneOf", "anyOf", "allOf"] {
        if let Some(branches) = map.get(group).and_then(Value::as_array) {
            for (index, branch) in branches.iter().enumerate() {
                enter(path, &[key(group), PathSegment::Index(index)], branch);
            }
        }
    }
    if document == SchemaDocument::Schema {
        if let Some(context) = map.get("x-telo-context") {
            if let Some(bindings) = context.get("properties").and_then(Value::as_object) {
                for (name, binding) in bindings {
                    enter(path, &[key("x-telo-context"), key("properties"), key(name)], binding);
                }
            }
            enter(path, &[key("x-telo-context")], context);
        }
    }
}

/// The annotation problems of the entry's own kind documents and named shapes, each reported at
/// its document: a kind's `schema:` and inline `inputType:` held to the kind's own effective
/// schema, and a named shape's `schema:` to the annotation's form alone — none where the entry
/// module writes a choice or a repeat.
pub fn annotation_declaration_findings(graph: &LoadedGraph, registration: &DefinitionRegistration) -> Vec<AnalysisDiagnostic> {
    // Node judges a module writing a choice or a repeat once per configuration.
    if graph.entry().files().flat_map(|file| file.written_documents()).any(holds_expansion) {
        return Vec::new();
    }
    let shapes = NamedShapes::new(graph);
    let mut findings = Vec::new();
    for registered in &registration.definitions {
        let kind = kind_of(registered.manifest).unwrap_or_default();
        if !is_entry_owned(registered.module, &registration.root_modules)
            || ![DEFINITION_KIND, ABSTRACT_KIND].contains(&kind)
        {
            continue;
        }
        let aliases = module_alias_scope(registered.module, &registration.aliases, &registration.aliases_by_module);
        // Each kind a slot names and every kind assignable to it.
        let slot_schemas = |kinds: &[String]| -> Option<Vec<SchemaPlace>> {
            let mut schemas = Vec::new();
            for kind in kinds {
                let canonical = aliases.resolve_kind(kind).unwrap_or_else(|| kind.clone());
                schemas.push(effective_schema_of(registration.registry.resolve(&canonical)?)?);
                for assignable in registration.registry.assignable_kinds(&canonical) {
                    schemas.push(effective_schema_of(assignable)?);
                }
            }
            Some(schemas)
        };
        let root = match (registered.module, name_of(registered.manifest)) {
            (Some(module), Some(name)) if !module.is_empty() => {
                registration.registry.resolve(&format!("{module}.{name}")).and_then(effective_schema_of)
            }
            _ => None,
        };
        let reach = root.map(|root| KindPointerReach { root, slot_schemas: &slot_schemas, shapes: &shapes });
        let mut found = Vec::new();
        if let Some(schema) = registered.manifest.get("schema") {
            found.extend(annotation_declaration_problems(schema, &[PathSegment::Key("schema".into())], SchemaDocument::Schema, reach.as_ref()));
        }
        if let Some((contract, at)) = registered.manifest.get("inputType").and_then(inline_contract_schema) {
            found.extend(annotation_declaration_problems(contract, &at, SchemaDocument::Contract, reach.as_ref()));
        }
        if let Some(written) = registered.manifest.get("inputType") {
            let shape_of = |reference: &str| shapes.reference(reference, registered.module).map(|(node, _)| node);
            let contract = match inline_contract_schema(written) {
                Some((contract, at)) => Some((contract, at, false)),
                None => shapes.named(written, registered.module).map(|shape| (shape, vec![PathSegment::Key("inputType".into())], true)),
            };
            found.extend(contract.into_iter().flat_map(|(contract, at, named)| {
                idempotent_contract_problems(contract, &at, named, Some(&shape_of), reach.as_ref())
                    .into_iter()
                    .map(|problem| AnnotationProblem { code: SCHEMA_VIOLATION, path: problem.path, message: problem.message })
            }));
        }
        findings.extend(found.into_iter().map(|problem| finding_at(registered.manifest, registered.source, problem)));
    }
    for file in graph.entry().files() {
        for document in file.written_documents() {
            if kind_of(document) != Some(JSON_SCHEMA) {
                continue;
            }
            let Some(schema) = document.get("schema") else { continue };
            for problem in annotation_declaration_problems(schema, &[PathSegment::Key("schema".into())], SchemaDocument::Schema, None) {
                findings.push(finding_at(document, &file.source, problem));
            }
        }
    }
    findings
}

/// An input contract written inline — a schema, or an inline named shape's `schema:` — with
/// where it is written; a reference to a named shape is that shape's to judge.
fn inline_contract_schema(value: &Value) -> Option<(&Value, Vec<PathSegment>)> {
    if !value.is_object() || is_tagged_sentinel(value) {
        return None;
    }
    if kind_of(value) == Some(JSON_SCHEMA) {
        let schema = value.get("schema").filter(|schema| schema.is_object())?;
        return Some((schema, vec![PathSegment::Key("inputType".into()), PathSegment::Key("schema".into())]));
    }
    Some((value, vec![PathSegment::Key("inputType".into())]))
}

fn finding_at(document: &Value, source: &str, problem: AnnotationProblem) -> AnalysisDiagnostic {
    let kind = kind_of(document).unwrap_or_default();
    let name = name_of(document).unwrap_or_default();
    AnalysisDiagnostic::error(
        problem.code,
        format!("{}/{name}: {}", printed_kind_in(kind, None), problem.message),
        DiagnosticData {
            resource: Some(DiagnosticResource { kind: kind.to_string(), name: name.to_string() }),
            file_path: Some(source.to_string()),
            path: Some(problem.path),
            ..Default::default()
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::{LoadError, ManifestSource, ReadManifest};
    use crate::{analyze, load_graph, ManifestLoader};

    struct Source(&'static str);

    impl ManifestSource for Source {
        fn supports(&self, _: &str) -> bool {
            true
        }

        fn read(&self, path: &str) -> Result<ReadManifest, LoadError> {
            match path {
                "/lib/telo.yaml" | "/lib" => Ok(ReadManifest { text: self.0.to_string(), source: "/lib/telo.yaml".to_string() }),
                _ => Err(LoadError::Failed(format!("{path}: not found"))),
            }
        }
    }

    fn violations(library: &'static str) -> Vec<(String, String)> {
        let loader = ManifestLoader::new(vec![Box::new(Source(library))]);
        let graph = load_graph(&loader, "/lib/telo.yaml").expect("graph loads");
        analyze(&graph)
            .into_iter()
            .filter(|diagnostic| diagnostic.code.as_deref() == Some(SCHEMA_VIOLATION))
            .map(|diagnostic| (diagnostic.data.and_then(|data| data.path).unwrap_or_default(), diagnostic.message))
            .collect()
    }

    /// A malformed annotation is refused wherever it is written; a pointer is held to the kind's
    /// own schema, crossing a slot into the schema of the kind it names, on its schema and its
    /// input contract alike, and a named shape walked alone is held to its form only.
    #[test]
    fn refuses_a_malformed_annotation_and_a_pointer_naming_no_map() {
        let library = r#"kind: Telo.Library
metadata: { name: Acme }
---
kind: Telo.Definition
metadata: { name: Catalog }
extends: Telo.Provider
controllers: [pkg:npm/acme-catalog]
schema:
  type: object
  properties:
    entries: { type: object }
    label: { type: string }
---
kind: Telo.Definition
metadata: { name: Policy }
extends: Telo.Operation
controllers: [pkg:npm/acme-policy]
schema:
  type: object
  properties:
    catalog: { x-telo-ref: { kind: Self.Catalog, use: dependency } }
    good: { type: string, x-telo-known-values: { keysOf: /catalog/entries, description: /description } }
    missing: { type: string, x-telo-known-values: { keysOf: /catalog/entires } }
    scalar: { type: string, x-telo-known-values: { keysOf: /catalog/label } }
    slot: { type: string, x-telo-known-values: { keysOf: /catalog } }
    extra: { type: string, x-telo-known-values: { keysOf: /catalog/entries, values: /x } }
inputType:
  type: object
  properties:
    action: { type: string, x-telo-known-values: { keysOf: /nothing } }
---
kind: Telo.JsonSchema
metadata: { name: Shape }
schema:
  type: object
  properties:
    loose: { type: string, x-telo-known-values: { keysOf: /anything } }
    bad: { type: string, x-telo-known-values: { keysOf: "" } }
"#;
        let label = "Telo.Definition/Policy: ";
        let shape = "The annotation is { keysOf: <JSON Pointer from the declaration's root to the map>, description?: <JSON Pointer from each member's value> }.";
        let mut found = violations(library);
        found.sort();
        assert_eq!(
            found,
            [
                (
                    "inputType.properties.action.x-telo-known-values".to_string(),
                    format!("{label}'inputType.properties.action.x-telo-known-values: {{ keysOf: /nothing }}' names no property the declaration declares; point it at the map whose member names are the known values.")
                ),
                (
                    "schema.properties.bad.x-telo-known-values".to_string(),
                    format!("Telo.JsonSchema/Shape: 'schema.properties.bad.x-telo-known-values' has a 'keysOf' that is no JSON Pointer naming a member ('/names'). {shape}")
                ),
                (
                    "schema.properties.extra.x-telo-known-values".to_string(),
                    format!("{label}'schema.properties.extra.x-telo-known-values' declares 'values', which it does not take. {shape}")
                ),
                (
                    "schema.properties.missing.x-telo-known-values".to_string(),
                    format!("{label}'schema.properties.missing.x-telo-known-values: {{ keysOf: /catalog/entires }}' names no property the declaration declares; point it at the map whose member names are the known values.")
                ),
                (
                    "schema.properties.scalar.x-telo-known-values".to_string(),
                    format!("{label}'schema.properties.scalar.x-telo-known-values: {{ keysOf: /catalog/label }}' names a property that holds no map; point it at the map whose member names are the known values.")
                ),
                (
                    "schema.properties.slot.x-telo-known-values".to_string(),
                    format!("{label}'schema.properties.slot.x-telo-known-values: {{ keysOf: /catalog }}' names a reference slot, not a map; point it at the map inside the declaration it references ('/catalog/<field>').")
                ),
            ]
        );
    }

    /// A malformed `x-telo-idempotent-input` is refused where it is written, on a kind's schema
    /// and its input contract alike; a well-formed one is not.
    #[test]
    fn refuses_a_malformed_idempotent_input_mark() {
        let library = r#"kind: Telo.Library
metadata: { name: Acme }
---
kind: Telo.Definition
metadata: { name: Charge }
extends: Telo.Operation
controllers: [pkg:npm/acme-charge]
schema:
  type: object
  properties:
    method: { type: string, x-telo-idempotent-input: { enum: GET } }
inputType:
  type: object
  properties:
    requestKey: { type: string, x-telo-idempotent-input: true }
    verb: { type: string, x-telo-idempotent-input: { enum: [READ], defaultAt: verb } }
"#;
        let label = "Telo.Definition/Charge: ";
        let shape = "`x-telo-idempotent-input` is `true` or `{ enum, defaultAt? }`";
        assert_eq!(
            violations(library),
            [
                (
                    "schema.properties.method.x-telo-idempotent-input".to_string(),
                    format!("{label}'schema.properties.method.x-telo-idempotent-input' has an 'enum' that is not a list: {shape}.")
                ),
                (
                    "inputType.properties.verb.x-telo-idempotent-input".to_string(),
                    format!("{label}'inputType.properties.verb.x-telo-idempotent-input' has a 'defaultAt' that is no JSON Pointer naming a member of the resource ('/defaults/verb'), nor a list of them: {shape}.")
                ),
            ]
        );
    }

    /// Each place a mark names is a member the kind declares, never one across a slot; a mark a
    /// named shape writes is held to the kind taking it, and a default another part of the member
    /// declares leaves it no place.
    #[test]
    fn holds_every_place_of_a_mark_to_the_kind() {
        let library = r#"kind: Telo.Library
metadata: { name: Acme }
---
kind: Telo.Definition
metadata: { name: Client }
extends: Telo.Provider
controllers: [pkg:npm/acme-client]
schema: { type: object, properties: { verb: { type: string } } }
---
kind: Telo.Definition
metadata: { name: Charge }
extends: Telo.Operation
controllers: [pkg:npm/acme-charge]
schema:
  type: object
  properties:
    client: { x-telo-ref: { kind: Self.Client, use: dependency } }
    defaults: { type: object, properties: { verb: { type: string } } }
    extra: { type: object, additionalProperties: { type: string } }
inputType:
  type: object
  properties:
    a: { type: string, x-telo-idempotent-input: { enum: [READ], defaultAt: [/defaults/verb, /extra/any] } }
    b: { type: string, x-telo-idempotent-input: { enum: [READ], defaultAt: [/defaults/verb, /defaults/verbs] } }
    c: { type: string, x-telo-idempotent-input: { enum: [READ], defaultAt: /client/verb } }
    d: { default: READ, allOf: [{ type: string, x-telo-idempotent-input: { enum: [READ], defaultAt: /defaults/verb } }] }
---
kind: Telo.JsonSchema
metadata: { name: Input }
schema: { type: object, properties: { verb: { type: string, x-telo-idempotent-input: { enum: [READ], defaultAt: /verb } } } }
---
kind: Telo.Definition
metadata: { name: Send }
extends: Telo.Operation
controllers: [pkg:npm/acme-send]
inputType: !ref Input
schema: { type: object }
"#;
        let undeclared = |kind: &str, what: String, pointer: &str| {
            format!("Telo.Definition/{kind}: {what} has a 'defaultAt' naming '{pointer}', which no member the kind's 'schema:' declares: declare the field the controller falls back to, or name another.")
        };
        let at = |member: &str| format!("inputType.properties.{member}.x-telo-idempotent-input");
        let beside = "inputType.properties.d.allOf[0].x-telo-idempotent-input";
        assert_eq!(
            violations(library),
            [
                (at("b"), undeclared("Charge", format!("'{}'", at("b")), "/defaults/verbs")),
                (at("c"), undeclared("Charge", format!("'{}'", at("c")), "/client/verb")),
                (
                    beside.to_string(),
                    format!("Telo.Definition/Charge: '{beside}' has a 'defaultAt' on a member with a 'default:' of its own, which decides before any place it names: keep one of the two.")
                ),
                ("inputType".to_string(), undeclared("Send", "The mark on 'verb' of 'inputType'".to_string(), "/verb")),
            ]
        );
    }
}
