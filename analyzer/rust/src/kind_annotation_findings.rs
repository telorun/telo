//! The `kindAnnotations` kind-document stage. A PARTIAL twin of
//! `../../nodejs/src/kind-annotation-findings.ts`: of the annotations it judges, a malformed
//! co-referrer call (`X_TELO_REF_INVALID_CALLS_CO_REFERRERS`), a misdirected `completedWhen` or
//! `outputTo` (`X_TELO_REF_INVALID_COMPLETED_WHEN`, `X_TELO_REF_INVALID_OUTPUT_TO`, the sibling
//! path followed through the named shapes on the way) and what each `use: call` slot's call passes
//! (`X_TELO_REF_INVALID_PASSES`), a slot admitting a task while declaring what the holder passes or
//! what it does with the answer (`slotRoleProblems`, under each key's `X_TELO_REF_INVALID_*` code),
//! once per kind, a dependency's at the entry's `imports:` entry
//! first reaching it, and the misdirected `completedWhen` and `outputTo` of every declaration of
//! the entry's named shapes and of each imported library's kinds and named shapes as written, at
//! the entry's `imports:` entry reaching it, and a union of a kind's own schema giving one property
//! two eval meanings (`eval_mode_branch_findings`). The text, path-parameter, browser-export,
//! application-source, expression-annotation and value-schema-from findings have no twin here.
//!
//! What each `use: call` slot's call passes is judged over the kind's effective schema where that
//! is its own — a definition's or an abstract's schema, a `base:` child's included; a merge-form
//! child folds its parent's schema, which this stage does not read, so it is not judged here. A
//! named shape on its way is read through the plain shape reader (Node's `ruleShapes`): where the
//! reader holds one class of it, never where it is absent or not read.

use std::collections::HashSet;

use indexmap::IndexMap;
use serde_json::Value;

use crate::module_identity::module_identity_of;
use crate::co_referrer_slot::{co_referrer_call_problems, CO_REFERRER_CALL_CODE};
use crate::completed_when_slot::{completed_when_problems, FollowSibling, COMPLETED_WHEN_CODE};
use crate::definition_registration::truthy;
use crate::document_findings::KindDocumentScope;
use crate::eval_mode_branch_findings::eval_mode_branch_problems;
use crate::extends_resolution::{effective_contract_field, role_of, DefResolver};
use crate::kind_declaration::{kind_declaration_of, Definition, ABSTRACT_KIND, DEFINITION_KIND};
use crate::kind_document_problem::{kind_document_problem_diagnostic, KindDocumentProblem};
use crate::definition_registry::DefinitionRegistry;
use crate::kind_eval_sites::{as_registered, EvalSiteSchemas};
use crate::kind_shape_walk::{path_ends, KindSchemas};
use crate::kind_spelling::quote_kind_in;
use crate::loaded_types::LoadedGraph;
use crate::module_alias_scope::{declaring_module_scope, definition_in_scope};
use crate::definition_reference_reach::shape_id;
use crate::manifest_navigation::resolve_schema_pointer;
use crate::manifest_schemas::manifest_fragment;
use crate::module_alias_scope::module_alias_scope;
use crate::named_shape_reader::{NamedShapeReader, ShapeAnswer};
use crate::named_shape_reading::holds_expansion;
use crate::ref_sentinel_target::ref_sentinel_target;
use crate::output_to_slot::{output_to_problems, OUTPUT_TO_CODE};
use crate::passes_slot::{passes_problems, PassesReading, PASSES_CODE};
use crate::quoted_place::with_quoted_path;
use crate::reaching_import::{import_reach, ImportReach};
use crate::resolve_schema_type_refs::{canonical_named_shape_schema, canonical_shape_schema};
use crate::schema_error_report::js_string;
use crate::types::{kind_of, name_of, AnalysisDiagnostic};
use crate::role_roster::{is_roster_entry, roles_under};
use crate::validate_ref_slots::slot_role_problems;
use crate::validate_extends::KindDocument;
use crate::validate_resource_rules::{Place, RuleShapeLookup};
use telorun_sdk_core::{canonical_type_schema_id, parse_canonical_type_schema_id};

/// A kind's own schema, or `None` where it folds a parent's (a merge-form child, a synthesized
/// kind) — which this analysis does not read.
pub fn own_effective_schema<'d>(definition: &Definition<'d>) -> Option<Option<&'d Value>> {
    if definition.synthesized().is_some() || (definition.specializes_a_kind() && !truthy(definition.document().get("base"))) {
        return None;
    }
    Some(definition.schema().filter(|schema| schema.is_object()))
}

/// Node's `ruleShapes` over the plain shape reader: a named shape read where the reader holds
/// exactly one class of it, in the module declaring it; a shared fragment as written.
struct PlainRuleShapes<'s, 'g, 'd> {
    scope: &'s KindDocumentScope<'s, 'g, 'd>,
}

impl<'s> PlainRuleShapes<'s, '_, '_> {
    /// The one class of the shape `id`, rooted in its document, with its declaring module.
    fn only_class(&self, id: &str) -> Option<(&'s Value, &'s str)> {
        let shapes: &'s NamedShapeReader = self.scope.shapes;
        let ShapeAnswer::Present([class]) = shapes.answer(id) else { return None };
        let (module, _) = parse_canonical_type_schema_id(&class.id)?;
        Some((&class.schema, module))
    }
}

impl<'s> RuleShapeLookup<'s> for PlainRuleShapes<'s, '_, '_> {
    fn referenced(&self, reference: &str, at: &Place<'s>) -> Option<Place<'s>> {
        if let Some(fragment) = manifest_fragment(reference) {
            return Some(Place { node: fragment, root: fragment, module: at.module });
        }
        let scope = module_alias_scope(at.module, self.scope.aliases, self.scope.aliases_by_module);
        let id = shape_id(reference.split('#').next().unwrap_or_default(), at.module, scope)?;
        let (root, module) = self.only_class(&id)?;
        let pointer = reference.find('#').map(|hash| &reference[hash..]).unwrap_or("#");
        let node = resolve_schema_pointer(root, pointer).filter(|node| node.is_object())?;
        Some(Place { node, root, module: Some(module) })
    }

    fn named_place(&self, value: &Value, module: Option<&'s str>) -> Option<Place<'s>> {
        let target = ref_sentinel_target(value)?;
        let owner = match target.alias.as_deref() {
            None | Some("Self") => module?,
            Some(alias) => module_alias_scope(module, self.scope.aliases, self.scope.aliases_by_module).declaring_module(alias, &target.name)?,
        };
        let (root, module) = self.only_class(&canonical_type_schema_id(owner, &target.name))?;
        Some(Place::root_of(root, Some(module)))
    }
}

/// `canonicalKindSchema`: a kind document's schema, each `telo://<Alias>/<Type>` it writes
/// canonical in `module`.
fn canonical_kind_schema(schema: Option<&Value>, module: Option<&str>, scope: &KindDocumentScope) -> Option<Value> {
    let schema = schema.filter(|schema| schema.is_object() || schema.is_array())?;
    let Some(module) = module else { return Some(schema.clone()) };
    let table = declaring_module_scope(Some(module), scope.aliases, scope.aliases_by_module, scope.root_modules);
    Some(canonical_shape_schema(schema, module, table))
}

/// `canonicalIn`: a named shape's schema with every shape reference it writes — a `!ref` where a
/// schema belongs included — canonical in `module`, as the registry holds a shape's.
fn canonical_in(schema: Option<&Value>, module: &str, scope: &KindDocumentScope) -> Option<Value> {
    let schema = schema.filter(|schema| schema.is_object() || schema.is_array())?;
    let table = declaring_module_scope(Some(module), scope.aliases, scope.aliases_by_module, scope.root_modules);
    Some(canonical_named_shape_schema(schema, module, table))
}

/// A document's misdirected `completedWhen`s and `outputTo`s, its schema read once, each finding
/// once by its text, quoting the slot where it is reported at the place it was found.
fn sibling_annotations(
    out: &mut Vec<AnalysisDiagnostic>,
    m: &Value,
    module: Option<&str>,
    source: Option<&str>,
    schema: Option<&Value>,
    shapes: &NamedShapeReader,
    defs: &DefinitionRegistry,
    reach: &ImportReach,
    kinds: &mut KindSchemas,
) {
    let Some(schema) = schema.filter(|schema| schema.is_object()) else { return };
    kinds.reach(defs, shapes, schema);
    let kinds: &KindSchemas = kinds;
    let name = format!("'{}'", m.get("metadata").and_then(|metadata| metadata.get("name")).map(js_string).unwrap_or_else(|| "undefined".into()));
    let follow: &FollowSibling = &|node, document, segments| path_ends(shapes, kinds, node, document, segments);
    let mut by_text: IndexMap<(&'static str, String, String), String> = IndexMap::new();
    for problem in completed_when_problems(schema, &name, "schema", follow) {
        by_text.entry((COMPLETED_WHEN_CODE, problem.path, problem.message)).or_insert(problem.slot_path);
    }
    for problem in output_to_problems(schema, &name, "schema", follow) {
        by_text.entry((OUTPUT_TO_CODE, problem.path, problem.message)).or_insert(problem.slot_path);
    }
    for ((code, path, message), slot_path) in by_text {
        let problem = KindDocumentProblem { code, message, path };
        let diagnostic = kind_document_problem_diagnostic(m, module, source, &problem, reach);
        let written = diagnostic.data.as_ref().and_then(|data| data.path.as_deref()) == Some(problem.path.as_str());
        out.push(if written { with_quoted_path(diagnostic, &slot_path) } else { diagnostic });
    }
}

/// Every kind document's annotation problems, once per kind, and the sibling annotations of the
/// entry's named shapes.
pub fn kind_annotation_findings(graph: &LoadedGraph, kinds: &[KindDocument], scope: &KindDocumentScope) -> Vec<AnalysisDiagnostic> {
    let reach = import_reach(graph);
    let shapes = PlainRuleShapes { scope };
    let defs = scope.defs;
    let resolve_in = |kind: &str, module: Option<&str>| definition_in_scope(defs, kind, module, scope.aliases, scope.aliases_by_module);
    // The schemas a slot's kind may hold: the kind's own and every assignable kind's; one this
    // analysis cannot read makes the slot unread.
    let kind_schemas = |kind: &str, module: Option<&str>| -> Option<Vec<Place>> {
        let definition = resolve_in(kind, module)?;
        let mut out = Vec::new();
        let key = definition.key();
        let implementations = defs.assignable_kinds(&key).into_iter().filter(|each| each.key() != key);
        for each in std::iter::once(definition).chain(implementations) {
            if let Some(schema) = own_effective_schema(each)? {
                out.push(Place::root_of(schema, each.module()));
            }
        }
        Some(out)
    };
    let registered_schema = |definition: &Definition| defs.registered_schema_of(definition);
    let exact: &DefResolver = &|kind: &str| defs.resolve(kind);
    let mut out = Vec::new();
    let mut judged = HashSet::new();
    let mut read = KindSchemas::default();
    let eval_schemas = EvalSiteSchemas::new(defs, scope.shapes);
    for document in kinds {
        let m = document.manifest;
        if !matches!(kind_of(m), Some(DEFINITION_KIND | ABSTRACT_KIND)) {
            continue;
        }
        let name = name_of(m).unwrap_or_default();
        if !judged.insert(format!("{}\0{name}", document.module.unwrap_or_default())) {
            continue;
        }
        let module = document.module;
        let registered = module.and_then(|module| defs.resolve(&format!("{module}.{name}")));
        let written;
        let own: &Definition = match registered {
            Some(registered) => registered,
            None => {
                let Some(declared) = kind_declaration_of(m) else { continue };
                written = declared.declared_in(module, Some(document.source));
                &written
            }
        };
        // The kinds a co-referrer call names are compared canonical, as the registry's copy
        // holds them.
        let canonical = defs.with_canonical_kinds(own).get("schema");
        for problem in co_referrer_call_problems(own, canonical, exact, &registered_schema) {
            let problem = KindDocumentProblem { code: CO_REFERRER_CALL_CODE, message: problem.message, path: problem.path };
            out.push(kind_document_problem_diagnostic(m, module, Some(document.source), &problem, &reach));
        }
        // What each slot declares about a call, against the roles its kinds admit.
        let roles_of = |kind: &str| -> Option<Vec<String>> {
            if is_roster_entry(kind) {
                return Some(roles_under(kind).to_vec());
            }
            role_of(defs.resolve(kind), defs).map(|role| vec![role])
        };
        for issue in canonical.map(|schema| slot_role_problems(schema, &format!("'{name}'"), &roles_of)).unwrap_or_default() {
            let problem = KindDocumentProblem { code: issue.code, message: issue.message, path: issue.path };
            out.push(with_quoted_path(kind_document_problem_diagnostic(m, module, Some(document.source), &problem, &reach), &problem.path));
        }
        let schema = canonical_kind_schema(m.get("schema"), module, scope);
        sibling_annotations(&mut out, m, module, Some(document.source), schema.as_ref(), scope.shapes, scope.defs, &reach, &mut read);

        // A union giving one property two eval meanings, in the schema the kind declares itself. A
        // document writing a choice is read once per configuration (3e-19).
        let declared = registered.and_then(|registered| defs.registered_schema_of(registered)).or(schema);
        if let Some(declared) = declared.filter(|declared| declared.is_object() && !holds_expansion(m)).map(|declared| as_registered(&declared)) {
            for (problem, union) in eval_mode_branch_problems(name, &declared, &eval_schemas) {
                let diagnostic = kind_document_problem_diagnostic(m, module, Some(document.source), &problem, &reach);
                let written = diagnostic.data.as_ref().and_then(|data| data.path.as_deref()) == Some(problem.path.as_str());
                out.push(if written { with_quoted_path(diagnostic, &union) } else { diagnostic });
            }
        }

        let Some(Some(schema)) = own_effective_schema(own) else { continue };
        let resolve: &DefResolver = &|kind: &str| resolve_in(kind, module);
        let slot_input_type = |kind: &str| resolve_in(kind, module).and_then(|slot| effective_contract_field(slot, resolve, "inputType"));
        let quote_kind = |kind: &str| match resolve_in(kind, module) {
            Some(slot) => quote_kind_in(&slot.key(), module),
            None => format!("'{kind}'"),
        };
        let reading = PassesReading {
            module,
            shapes: &shapes,
            kind_schemas: &kind_schemas,
            input_type: effective_contract_field(own, resolve, "inputType"),
            slot_input_type: &slot_input_type,
            quote_kind: &quote_kind,
        };
        for problem in passes_problems(schema, &format!("'{name}'"), &reading) {
            let problem = KindDocumentProblem { code: PASSES_CODE, message: problem.message, path: problem.path };
            out.push(kind_document_problem_diagnostic(m, module, Some(document.source), &problem, &reach));
        }
    }

    // Every declaration of an entry module's named shape, reached or not: the kernel refuses the
    // shape as it registers it. A reader that is not read declares none, and judges none.
    for id in scope.shapes.declared_ids() {
        for declaration in scope.shapes.declarations_of(&id) {
            let module = declaration.configured.module.as_str();
            if !scope.root_modules.contains(module) {
                continue;
            }
            let schema = canonical_in(declaration.manifest.get("schema"), module, scope);
            sibling_annotations(&mut out, declaration.manifest, Some(module), declaration.source, schema.as_ref(), scope.shapes, scope.defs, &reach, &mut read);
        }
    }

    // An imported library's kinds and named shapes, as written, once, at the `imports:` entry
    // reaching it.
    for (source, loaded) in &graph.modules {
        if *source == graph.root_source {
            continue;
        }
        let Some(identity) = module_identity_of(graph, source) else { continue };
        if scope.root_modules.contains(identity) {
            continue;
        }
        let library_scope = declaring_module_scope(Some(identity), scope.aliases, scope.aliases_by_module, scope.root_modules);
        for file in loaded.files() {
            for m in file.documents() {
                let (Some(name), Some(kind)) = (m.get("metadata").and_then(|metadata| metadata.get("name")).and_then(Value::as_str), kind_of(m)) else {
                    continue;
                };
                let key = format!("{identity}\0{name}");
                if judged.contains(&key) {
                    continue;
                }
                let kind_document = kind == DEFINITION_KIND || kind == ABSTRACT_KIND;
                if !kind_document {
                    let canonical = library_scope.resolve_kind(kind).unwrap_or_else(|| kind.to_string());
                    if role_of(defs.resolve(&canonical), defs).as_deref() != Some("Telo.Type") {
                        continue;
                    }
                }
                judged.insert(key);
                let schema = canonical_in(m.get("schema"), identity, scope);
                sibling_annotations(&mut out, m, Some(identity), Some(&file.source), schema.as_ref(), scope.shapes, scope.defs, &reach, &mut read);
            }
        }
    }
    out
}
