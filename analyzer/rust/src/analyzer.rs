//! The static analysis of a loaded graph, mirroring the passes of
//! `../../nodejs/src/analyzer.ts` this analyzer has: the declared runtime requirements of the
//! entry's module documents and of every library its imports reach (`validate_requires`), the
//! graph's registration (`graph_registration`, once per analysed root) with an alias repeated in
//! one module scope, a name two of the entry library's `reexport: true` imports both bring, and
//! the capability roster over every kind document it registers (a
//! dependency's reported at the entry's import reaching it), the entry module's reference forms
//! read through the registry, its own name, and a plain
//! string left holding `${{` — the entry's own, and an imported library's at the entry's import
//! reaching it, and the module documents' own blocks (`native:`, `sources:`, a library's
//! `variables:` / `exports:`, the placement of file embeds, `reexport` on an Application's
//! import), and the schemas a module input
//! or a kind document declares that recurse in place (a dependency's at the entry's import), and
//! what each top-level declaration of the entry module says by its `kind:` — Node's
//! `declarationKindFindings` — with a named type colliding with a kind's schema id and, for a
//! module document, a `Telo.Import` and a kind document, the half of `ownSchemaChecks` holding it
//! to its built-in kind's schema, and the kind-document stages (`document_findings`: `extends:`
//! and a provider's implementation, and what each `use: call` slot's call passes —
//! `kind_annotation_findings`, a dependency's at the entry's import reaching it), the strict half
//! of `x-telo-known-values` over the entry's kind documents and named shapes
//! (`annotation_declarations`), the strict half of a referrer rule's `resolveInputs:` and `in:`
//! over the entry's kind documents (`validate_referrer_rules`) and the literals of the entry's
//! top-level declarations it refuses (`known_values`). Each is a refusal the Rust kernel
//! makes; Node's other passes have no twin yet,
//! so an analysis here reports a subset of Node's and never a diagnostic Node does not make.
//!
//! Every finding is placed and finished as Node's are (`placement`, `finishing_pipeline`): a
//! gate finding covers the other findings of the files of the module it gates
//! (`requires_gate`), and so does a module the gate leaves undecided, whose held errors the
//! analysis hands back ([`Analysis::undecided`]). The result is in Node's order, the finding
//! order (`finding_order`), whatever order the passes run in.
//!
//! Hosts present the result through `graph_diagnostics::assemble_graph_diagnostics`.

use std::collections::HashSet;

use serde_json::Value;
use telo_templating::{expansion_tag_of, is_tagged_sentinel, SPLICE_KEY};

use crate::holder_members::unwrap_input_contract;
use crate::alias_resolver::scope_resolver_for_module;
use crate::annotation_declarations::annotation_declaration_findings;
use crate::known_values::value_unknown_findings;
use crate::builtin_vocabulary::{builtin_kind_schema, BUILTIN_VOCABULARY_NOT_A_MODULE};
use crate::builtins::BUILTIN_MODULE;
use crate::definition_schema_store::validate_resource_config;
use crate::entry_ownership::is_entry_owned;
use crate::document_findings::{kind_document_findings, KindDocumentScope};
use crate::own_value_positions::module_input_value_positions;
use crate::manifest_schemas::{expand_manifest_fragments, manifest_fragment};
use crate::plain_literal_decoding::substitute_decoded_cel_fields;
use crate::quoted_place::quoting_issue;
use crate::schema_error_report::{value_type_refusal_code, SchemaIssue};
use crate::schema_validation::{schema_nesting_exceeded_message, ValidationUnfinished, SCHEMA_NESTING_EXCEEDED};
use crate::stand_in_findings::{StandInClass, StandIns};
use crate::validate_extends::KindDocument;
use crate::validate_input_defaults::is_null_port_default_finding;
use telorun_sdk_core::value_type::value_types;
use crate::capability_roster::CapabilityProblem;
use crate::declared_definition::{declared_definition_of, importers_by_module_of, DeclaredDefinition, DeclaredDefinitionScope};
use crate::definition_kind_map::canonical_type_schema_id;
use crate::deprecation::read_deprecation;
use crate::extends_resolution::{effective_contract_field, inherited_capability, DefResolver};
use crate::kind_annotation_findings::own_effective_schema;
use crate::kind_declaration::{kind_declaration_of, ABSTRACT_KIND, DEFINITION_KIND};
use crate::module_alias_scope::definition_in_scope;
use crate::named_shape_reading::NamedShapes;
use crate::validate_referrer_rules::{
    validate_referrer_rule_declarations, InputTypeReading, ReferrerRuleDeclarationContext, REFERRER_RULE_INVALID,
};
use crate::validate_resource_rules::{rule_collection_problem, rule_pointer_reaches, Place, Reach};
use crate::graph_registration::RegisteredGraph;
use crate::kind_spelling::{printed_kind_in, quote_kind, quote_kind_in, quoted_kind_in, with_kind_scopes, KindScopes};
use crate::inline_imports::IMPORT;
use crate::instantiable_kind::user_facing_implementations_of;
use crate::kind_suggest::compute_suggest_kind;
use crate::module_alias_scope::declaring_module_scope;
use crate::system_kinds::LIBRARY;
use crate::types::{DiagnosticFix, DiagnosticSeverity, DiagnosticTag, ANALYZER_SOURCE};
use crate::undeclared_kind::{removed_kind_reason, undeclared_kind_message};
use crate::definition_registration::{DefinitionRegistration, RegisteredDefinition};
use crate::finding_order::FindingOrder;
use crate::finishing_pipeline::finish_findings;
use crate::graph_registration::register_loaded_graph;
use crate::loaded_types::LoadedGraph;
use crate::placement::{Placement, PlacementWorld};
use crate::schema_in_place_cycle_findings::module_input_cycle_diagnostics;
use crate::requires_gate::{
    files_of_unreadable_modules, hold_undecided, requires_gate_input, unreadable_module_refusals, UndecidedHold,
};
use crate::system_kinds::is_module_document;
use crate::reaching_import::{import_anchored_diagnostic, import_reach, ImportReach};
use crate::types::{kind_of, name_of, AnalysisDiagnostic, DiagnosticData, DiagnosticResource, WrittenAt};
use crate::untagged_interpolation::validate_untagged_interpolation;
use crate::validate_identifier_names::validate_identifier_names;
use crate::validate_reference_forms::validate_reference_forms;
use crate::validate_include_placement::validate_include_placement;
use crate::validate_input_defaults::validate_input_defaults;
use crate::validate_library_blocks::library_block_diagnostics;
use crate::reexport_selection::application_reexport_diagnostics;
use crate::validate_native_entries::validate_native_entries;
use crate::validate_requires::{judge_requires, SourcedDocument, UndecidedModule, ValidateRequiresOptions};
use crate::validate_source_entries::validate_source_entries;

/// What an analysis of a graph found: its diagnostics, and each module the requires gate left
/// undecided with the errors the cover over its files held.
#[derive(Debug, Clone, Default)]
pub struct Analysis {
    pub diagnostics: Vec<AnalysisDiagnostic>,
    pub undecided: Vec<UndecidedHold>,
}

/// Every diagnostic the analysis makes of `graph`, before any host's presentation.
pub fn analyze(graph: &LoadedGraph) -> Vec<AnalysisDiagnostic> {
    analysis(graph).diagnostics
}

/// [`analyze`]'s diagnostics, with the modules the requires gate left undecided.
pub fn analysis(graph: &LoadedGraph) -> Analysis {
    let documents = analysed_documents(graph);
    let root_modules = root_modules(&documents);
    // Declared runtime requirements first: a module this runtime cannot read also yields the
    // vocabulary findings its newer syntax causes here, each true and each blaming its author
    // for a version skew, so the gate covers them.
    let judgement = judge_requires(
        &requires_gate_input(&documents, graph),
        &ValidateRequiresOptions { entry_modules: Some(&root_modules), ..Default::default() },
    );
    let diagnostics = judgement.diagnostics;
    let unreadable_files = files_of_unreadable_modules(&documents, &diagnostics);
    let registered = register_loaded_graph(graph);
    let registration = &registered.registration;
    let scopes = KindScopes {
        aliases: registration.aliases.clone(),
        aliases_by_module: registration.aliases_by_module.clone(),
        root_modules: registration.root_modules.clone(),
    };
    let undecided = judgement.undecided;
    with_kind_scopes(scopes, || {
        registered_analysis(graph, &documents, &root_modules, &registered, diagnostics, undecided, unreadable_files)
    })
}

/// [`analysis`] once the graph is registered, inside the analysis's kind scopes.
fn registered_analysis(
    graph: &LoadedGraph,
    documents: &[SourcedDocument],
    root_modules: &HashSet<String>,
    registered: &RegisteredGraph,
    mut diagnostics: Vec<AnalysisDiagnostic>,
    undecided: Vec<UndecidedModule>,
    unreadable_files: HashSet<String>,
) -> Analysis {
    let registration = &registered.registration;
    // An alias repeated in one module scope, and a name two `reexport: true` imports both bring,
    // are the registration's, judged once.
    diagnostics.extend(registration.duplicate_aliases.iter().cloned());
    diagnostics.extend(registration.reexport_duplicates.iter().cloned());
    diagnostics.extend(capability_diagnostics(graph, registration));
    diagnostics.extend(validate_reference_forms(graph, registration));
    diagnostics.extend(declaration_kind_findings(graph, registered));
    diagnostics.extend(duplicate_schema_id_findings(graph, registration));
    diagnostics.extend(validate_identifier_names(graph));
    diagnostics.extend(validate_untagged_interpolation(graph));
    // The module documents' own blocks, in Node's order: native files, staged sources, the
    // inputs' defaults, the placement of file embeds, a library's variable and export blocks.
    diagnostics.extend(validate_native_entries(documents, Some(root_modules)));
    diagnostics.extend(validate_source_entries(documents, Some(root_modules)));
    diagnostics.extend(validate_input_defaults(documents, root_modules));
    diagnostics.extend(module_input_cycle_diagnostics(graph));
    let kinds: Vec<KindDocument> = registration
        .definitions
        .iter()
        .map(|registered| KindDocument { manifest: registered.manifest, module: registered.module, source: registered.source })
        .collect();
    let kind_scope = KindDocumentScope {
        defs: &registration.registry,
        aliases: &registration.aliases,
        aliases_by_module: &registration.aliases_by_module,
        root_modules: &registration.root_modules,
    };
    diagnostics.extend(kind_document_findings(graph, &kinds, &kind_scope));
    diagnostics.extend(annotation_declaration_findings(graph, registration));
    diagnostics.extend(referrer_rule_declaration_findings(graph, registration));
    diagnostics.extend(value_unknown_findings(graph, registered));
    diagnostics.extend(validate_include_placement(documents));
    diagnostics.extend(library_block_diagnostics(documents));
    diagnostics.extend(application_reexport_diagnostics(documents));
    let refusals = unreadable_module_refusals(unreadable_files);
    let placement = Placement::new(PlacementWorld { refusals: Some(&refusals) });
    let (placed, undecided) = hold_undecided(placement.place(diagnostics), documents, undecided);
    let order = FindingOrder::new(graph);
    Analysis {
        diagnostics: order.sort(finish_findings(placed)),
        undecided: undecided
            .into_iter()
            .map(|hold| UndecidedHold { hidden_errors: order.sort(hold.hidden_errors), ..hold })
            .collect(),
    }
}

/// The documents the analysis judges as the entry's: every document of the entry module's
/// files, each with the module it is declared in — none for a module document.
fn analysed_documents(graph: &LoadedGraph) -> Vec<SourcedDocument<'_>> {
    let entry = graph.entry();
    let module = entry.owner.module_document().and_then(name_of);
    entry
        .files()
        .flat_map(|file| {
            file.documents().map(move |manifest| SourcedDocument {
                manifest,
                module: if kind_of(manifest).is_some_and(is_module_document) { None } else { module },
                source: &file.source,
            })
        })
        .collect()
}

/// The names of the entry's own modules: its module documents'.
fn root_modules(documents: &[SourcedDocument]) -> HashSet<String> {
    documents
        .iter()
        .filter(|document| kind_of(document.manifest).is_some_and(is_module_document))
        .filter_map(|document| name_of(document.manifest).map(str::to_string))
        .collect()
}

/// The closed roster: a `capability:` names a lifecycle role, or the kernel refuses the
/// definition. Every definition the registration registered is judged — a dependency's too, at
/// the entry's `imports:` entry reaching it, since the manifest importing it cannot start.
fn capability_diagnostics(graph: &LoadedGraph, registration: &DefinitionRegistration) -> Vec<AnalysisDiagnostic> {
    let reach = import_reach(graph);
    registration
        .definitions
        .iter()
        .filter_map(|registered| registered.capability.as_ref().map(|problem| capability_diagnostic(registered, problem, &reach)))
        .collect()
}

/// A refused `capability:`, at the declaration for the entry's own modules and at the entry's
/// `imports:` entry reaching a dependency's.
fn capability_diagnostic(registered: &RegisteredDefinition, problem: &CapabilityProblem, reach: &ImportReach) -> AnalysisDiagnostic {
    let kind = kind_of(registered.manifest).unwrap_or_default();
    let name = name_of(registered.manifest).unwrap_or_default();
    let message = format!("{} '{name}': {}", printed_kind_in(kind, registered.module), problem.message);
    let written = DiagnosticData {
        resource: Some(DiagnosticResource { kind: kind.to_string(), name: name.to_string() }),
        file_path: Some(registered.source.to_string()),
        path: Some("capability".to_string()),
        ..Default::default()
    };
    match registered.module.and_then(|module| reach.of(module).map(|via| (module, via))) {
        Some((module, via)) => import_anchored_diagnostic(problem.code, module, via, &message, Some(WrittenAt::of(&written))),
        None => AnalysisDiagnostic::error(problem.code, message, written),
    }
}

/// A top-level declaration of the entry module, as the kind findings read it.
struct EntryDeclaration<'g> {
    manifest: &'g Value,
    /// The module declaring it; none for a module document.
    module: Option<&'g str>,
    source: &'g str,
}

/// The entry module's declarations as written — partials included, the inline imports' synthetic
/// documents left out — or none when a choice or a repeat is written anywhere in them: Node judges
/// such a module once per configuration, which this analysis has no twin of.
fn entry_declarations(graph: &LoadedGraph) -> Vec<EntryDeclaration<'_>> {
    let entry = graph.entry();
    let module = entry.owner.module_document().and_then(name_of);
    let declarations: Vec<EntryDeclaration> = entry
        .files()
        .flat_map(|file| {
            file.written_documents().map(move |manifest| EntryDeclaration {
                manifest,
                module: if kind_of(manifest).is_some_and(is_module_document) { None } else { module },
                source: &file.source,
            })
        })
        .collect();
    if declarations.iter().any(|declaration| holds_expansion(declaration.manifest)) {
        return Vec::new();
    }
    declarations
}

fn holds_expansion(value: &Value) -> bool {
    match value {
        Value::Object(map) => expansion_tag_of(value).is_some() || map.values().any(holds_expansion),
        Value::Array(items) => items.iter().any(holds_expansion),
        _ => false,
    }
}

/// Whether the declaration's identity is written as this analysis can read it: a mapping whose
/// `kind:` and `metadata.name` are text (or absent, which Node reports as missing), with no splice
/// key beside them and no tag in their place.
fn identity_readable(manifest: &Value) -> bool {
    let Some(map) = manifest.as_object() else { return false };
    if is_tagged_sentinel(manifest) || map.contains_key(SPLICE_KEY) {
        return false;
    }
    let text_or_absent = |value: Option<&Value>| matches!(value, None | Some(Value::Null) | Some(Value::String(_)));
    let metadata = map.get("metadata");
    let metadata_readable = match metadata {
        None | Some(Value::Null) => true,
        Some(Value::Object(metadata)) => !metadata.contains_key(SPLICE_KEY) && text_or_absent(metadata.get("name")),
        Some(_) => false,
    };
    text_or_absent(map.get("kind")) && metadata_readable
}

/// Whether a `Telo.Import` named `alias` is declared beneath the top level of any of
/// `declarations` — a scope member whose kinds Node words its own way.
fn scoped_import_named(declarations: &[EntryDeclaration], alias: &str) -> bool {
    fn beneath(value: &Value, alias: &str, top: bool) -> bool {
        match value {
            Value::Object(map) => {
                let named = !top
                    && kind_of(value) == Some(IMPORT)
                    && map.get("metadata").and_then(|metadata| metadata.get("name")).and_then(Value::as_str) == Some(alias);
                named || map.values().any(|child| beneath(child, alias, false))
            }
            Value::Array(items) => items.iter().any(|child| beneath(child, alias, false)),
            _ => false,
        }
    }
    declarations.iter().any(|declaration| beneath(declaration.manifest, alias, true))
}

/// The library document of the module named `module`, as the loaded graph holds it.
fn library_document<'g>(graph: &'g LoadedGraph, module: &str) -> Option<&'g Value> {
    graph
        .modules
        .values()
        .filter_map(|loaded| loaded.owner.module_document())
        .find(|document| kind_of(document) == Some(LIBRARY) && name_of(document) == Some(module))
}

/// What each top-level declaration of the entry module says by its `kind:` — Node's
/// `declarationKindFindings`: no kind or name, a kind its import's module does not declare or
/// does not export, one spelled through a module this module does not import, one nothing
/// declares, an abstract one, a deprecated one — and, for a declaration-plane document and a
/// dependency's kind document, what its built-in kind's schema refuses in it. The nested-inline, scope-member and template-body sites
/// are not judged here, nor a resource's own schema.
fn declaration_kind_findings(graph: &LoadedGraph, registered: &RegisteredGraph) -> Vec<AnalysisDiagnostic> {
    let registration = &registered.registration;
    let declarations = entry_declarations(graph);
    let importers = importers_by_module_of(&registered.plane.manifests, &registration.root_modules);
    let never = |_: &Value| false;
    let scope = DeclaredDefinitionScope {
        defs: &registration.registry,
        aliases: &registration.aliases,
        aliases_by_module: &registration.aliases_by_module,
        root_modules: &registration.root_modules,
        importers_by_module: &importers,
        analysis_only: &never,
    };
    let mut findings = Vec::new();
    for declaration in &declarations {
        if !identity_readable(declaration.manifest) {
            continue;
        }
        let declared = declared_definition_of(declaration.manifest, declaration.module, &scope);
        if let Some(finding) = declaration_kind_finding(graph, declaration, &declarations, &declared, &scope) {
            findings.push(finding);
        }
        findings.extend(own_schema_checks(declaration, &declared));
    }
    // A dependency's kind document is a definition the analysis registers, held to its built-in
    // schema where it is written, as Node holds every definition it flattens.
    for registered in &registration.definitions {
        if is_entry_owned(registered.module, &registration.root_modules) || holds_expansion(registered.manifest) {
            continue;
        }
        let declaration = EntryDeclaration { manifest: registered.manifest, module: registered.module, source: registered.source };
        if !identity_readable(declaration.manifest) {
            continue;
        }
        let declared = declared_definition_of(declaration.manifest, declaration.module, &scope);
        findings.extend(own_schema_checks(&declaration, &declared));
    }
    findings
}

/// The built-in kinds of the declaration plane, whose documents are held to their built-in
/// schema here; every other declaration's own schema check has no twin yet.
const DECLARATION_PLANE_KINDS: [&str; 5] = ["Telo.Application", "Telo.Library", "Telo.Import", "Telo.Definition", "Telo.Abstract"];

/// `kindDocumentFindingReportedElsewhere`: a kind document's schema finding another pass
/// reports by name — `capability:` the roster's, `extends:` the extends stage's, a
/// `throws.inherit` / `throws.passthrough` on a capability that dispatches nothing rule 8's.
fn kind_document_finding_reported_elsewhere(issue: &SchemaIssue) -> bool {
    if issue.path == "capability" || issue.path == "extends" {
        return true;
    }
    if (issue.path == "throws.inherit" || issue.path == "throws.passthrough") && issue.keyword.as_deref() == Some("false schema") {
        return true;
    }
    issue.path.is_empty() && issue.keyword.as_deref() == Some("if")
}

/// `validationSchemaFor`: a kind's author schema as a resource is validated against it —
/// `kind` and `metadata` admitted beneath `additionalProperties: false`.
fn validation_schema_for(author: &Value) -> Value {
    if author.get("additionalProperties") != Some(&Value::Bool(false)) {
        return author.clone();
    }
    let mut schema = author.clone();
    let mut properties = serde_json::Map::new();
    properties.insert("kind".into(), serde_json::json!({ "type": "string" }));
    properties.insert("metadata".into(), serde_json::json!({ "type": "object" }));
    if let Some(own) = author.get("properties").and_then(Value::as_object) {
        for (key, value) in own {
            properties.insert(key.clone(), value.clone());
        }
    }
    schema["properties"] = Value::Object(properties);
    schema
}

/// Keywords judging a value as a whole that a stand-in beneath it may decide, which the
/// stand-in rule leaves standing: a finding of one raised above a stand-in is not judged here.
const WHOLE_VALUE_KEYWORDS: [&str; 4] = ["if", "not", "contains", "dependencies"];

/// Whether a stand-in could decide `issue`: one judging the whole value above a stand-in, or
/// one at or beneath a computed stand-in — a union the stand-in's `null` fits no branch of,
/// where Node's typed placeholder may fit one.
fn raised_above_stand_in(issue: &SchemaIssue, stand_ins: &StandIns) -> bool {
    let at = issue.pointer.as_deref().unwrap_or("");
    let mut place = Some(at);
    while let Some(prefix) = place {
        if stand_ins.get(prefix).is_some_and(|stand_in| stand_in.class == StandInClass::Computed) {
            return true;
        }
        place = prefix.rfind('/').map(|slash| &prefix[..slash]);
    }
    issue.keyword.as_deref().is_some_and(|keyword| WHOLE_VALUE_KEYWORDS.contains(&keyword))
        && stand_ins.keys().any(|pointer| pointer.len() > at.len() && pointer.starts_with(at) && pointer[at.len()..].starts_with('/'))
}

/// `nestingDiagnostic`: a validation of `place` that could not finish.
fn nesting_diagnostic(declaration: &EntryDeclaration, place: &str, error: &str) -> AnalysisDiagnostic {
    let kind = kind_of(declaration.manifest).unwrap_or_default();
    let name = name_of(declaration.manifest).unwrap_or_default();
    AnalysisDiagnostic::error(
        SCHEMA_NESTING_EXCEEDED,
        schema_nesting_exceeded_message(&format!("{}/{name}", printed_kind_in(kind, None)), place, ValidationUnfinished::of(error)),
        DiagnosticData {
            resource: Some(DiagnosticResource { kind: kind.to_string(), name: name.to_string() }),
            file_path: Some(declaration.source.to_string()),
            ..Default::default()
        },
    )
}

/// The declaration-plane half of `ownSchemaChecks`: a module document, a `Telo.Import` and a
/// kind document held to the built-in schema of its kind (a `Telo.Abstract` to `Telo.Abstract`'s,
/// its `throws:` left to rule 8). A value written as a tag is a stand-in, and a finding it could
/// decide is not reported.
fn own_schema_checks(declaration: &EntryDeclaration, declared: &DeclaredDefinition) -> Vec<AnalysisDiagnostic> {
    let m = declaration.manifest;
    let kind = kind_of(m).unwrap_or_default();
    if !DECLARATION_PLANE_KINDS.contains(&kind) {
        return Vec::new();
    }
    let (schema, place, abstract_document) = match declared {
        DeclaredDefinition::AbstractDocument => match builtin_kind_schema("Telo.Abstract") {
            Some(schema) => (validation_schema_for(&expand_manifest_fragments(schema)), "the document", true),
            None => return Vec::new(),
        },
        DeclaredDefinition::Ok { definition, .. } if definition.module() == Some(BUILTIN_MODULE) => {
            match definition.name().and_then(|name| builtin_kind_schema(&format!("{BUILTIN_MODULE}.{name}"))) {
                Some(schema) => (validation_schema_for(&expand_manifest_fragments(schema)), "the resource", false),
                None => return Vec::new(),
            }
        }
        _ => return Vec::new(),
    };
    if schema.as_object().is_none_or(|schema| schema.is_empty()) {
        return Vec::new();
    }
    let (value, stand_ins) = substitute_decoded_cel_fields(m, &schema, &manifest_fragment);
    // A resource's values validated on their own are leaves of its depth: its module inputs
    // here, and in Node also the values at its reference slots and steps, which this analysis
    // cannot find — so only an abstract, validated whole, reports a validation it cannot finish.
    let own_values = if abstract_document { Vec::new() } else { module_input_value_positions(m) };
    let issues = match validate_resource_config(&value, &schema, stand_ins.clone(), &own_values) {
        Ok(issues) => issues,
        Err(error) if abstract_document => return vec![nesting_diagnostic(declaration, place, &error)],
        Err(_) => return Vec::new(),
    };
    let name = name_of(m).unwrap_or_default();
    let label = format!("{}/{name}: ", printed_kind_in(kind, None));
    let mut out = Vec::new();
    for issue in issues {
        if raised_above_stand_in(&issue, &stand_ins) {
            continue;
        }
        if abstract_document {
            if kind_document_finding_reported_elsewhere(&issue) || issue.path == "throws" || issue.path.starts_with("throws.") {
                continue;
            }
        } else {
            if kind == "Telo.Definition" && kind_document_finding_reported_elsewhere(&issue) {
                continue;
            }
            if is_null_port_default_finding(m, &issue.path) {
                continue;
            }
        }
        let code = if abstract_document { None } else { value_type_refusal_code(&issue) };
        // A host path is the host-path pass's to word; no built-in schema of this plane holds one.
        if code.is_none() && !abstract_document && issue.value_type.as_deref().and_then(|name| value_types().get(name)).is_some_and(|entry| entry.from_host.is_some()) {
            continue;
        }
        let (message, quoted_place) = quoting_issue(&label, &issue, &issue.path, "", 0);
        out.push(AnalysisDiagnostic::error(
            code.as_deref().unwrap_or("SCHEMA_VIOLATION"),
            message,
            DiagnosticData {
                resource: Some(DiagnosticResource { kind: kind.to_string(), name: name.to_string() }),
                file_path: Some(declaration.source.to_string()),
                path: Some(issue.path.clone()),
                quoted_place,
                ..Default::default()
            },
        ));
    }
    out
}

fn declaration_kind_finding(
    graph: &LoadedGraph,
    declaration: &EntryDeclaration,
    declarations: &[EntryDeclaration],
    declared: &DeclaredDefinition,
    scope: &DeclaredDefinitionScope,
) -> Option<AnalysisDiagnostic> {
    let m = declaration.manifest;
    let kind = kind_of(m).unwrap_or_default();
    let at_kind = || DiagnosticData {
        resource: Some(DiagnosticResource { kind: kind.to_string(), name: name_of(m).unwrap_or_default().to_string() }),
        file_path: Some(declaration.source.to_string()),
        path: Some("kind".to_string()),
        ..Default::default()
    };
    let undefined = |message: String| AnalysisDiagnostic::error("UNDEFINED_KIND", message, at_kind());
    match declared {
        DeclaredDefinition::Missing { path } => Some(AnalysisDiagnostic::error(
            "MISSING_KIND_OR_NAME",
            "Resource is missing required 'kind' or 'metadata.name' field.",
            DiagnosticData { file_path: Some(declaration.source.to_string()), path: Some(path.to_string()), ..Default::default() },
        )),
        DeclaredDefinition::Gated { module, exported } => {
            let suffix = kind.split_once('.').map_or(kind, |(_, suffix)| suffix);
            let exported = if exported.is_empty() { "(none)".to_string() } else { exported.join(", ") };
            let quoted = quote_kind(&format!("{module}.{suffix}"), None, Some(kind));
            Some(AnalysisDiagnostic::error(
                "KIND_NOT_EXPORTED",
                format!(
                    "Kind {quoted} is not exported by module '{module}'. Add '{suffix}' to that module's exports.kinds to make it importable. Exported kinds: {exported}."
                ),
                at_kind(),
            ))
        }
        DeclaredDefinition::Undeclared { module, name } => {
            let reason = removed_kind_reason(library_document(graph, module), name);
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
            // A kind spelled through a scoped import is worded by the scoped-import index, which
            // this analysis has no twin of.
            if let Some((prefix, _)) = kind.split_once('.').filter(|(prefix, _)| !prefix.is_empty()) {
                if scoped_import_named(declarations, prefix) {
                    return None;
                }
            }
            let suggested = compute_suggest_kind(kind, scope.aliases, scope.defs);
            let hint = suggested.as_ref().map(|s| format!(" Did you mean '{s}'?")).unwrap_or_default();
            let mut data = at_kind();
            if let Some(suggested) = suggested {
                data.fix = Some(DiagnosticFix { replacement: suggested.clone(), tag: None });
                data.suggested_kind = Some(suggested);
            }
            Some(AnalysisDiagnostic::error("UNDEFINED_KIND", format!("No Telo.Definition found for kind '{kind}'.{hint}"), data))
        }
        DeclaredDefinition::NotInstantiable { resolved_kind, scope_resolver, .. } => {
            let canonical = resolved_kind.as_deref().unwrap_or(kind);
            let implementations = user_facing_implementations_of(canonical, scope_resolver.unwrap_or(scope.aliases), scope.defs);
            let kind_info = quote_kind(canonical, None, Some(kind));
            let hint = if implementations.is_empty() {
                "no concrete implementations are registered — import a module that provides one".to_string()
            } else {
                format!("instantiate a concrete implementation: {}", implementations.join(", "))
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
                quote_kind_in(&declaring.resolve_kind(replaced_by).unwrap_or_else(|| replaced_by.to_string()), declaration.module)
            });
            let instead = replacement.map(|replacement| format!(" Use {replacement} instead.")).unwrap_or_default();
            Some(AnalysisDiagnostic {
                range: None,
                severity: Some(DiagnosticSeverity::Warning),
                code: Some("DEPRECATED_KIND".to_string()),
                source: Some(ANALYZER_SOURCE.to_string()),
                message: format!("Kind {} is deprecated: {}{instead}", quoted_kind_in(kind, declaration.module), deprecation.reason),
                tags: Some(vec![DiagnosticTag::Deprecated]),
                data: Some(at_kind()),
            })
        }
        DeclaredDefinition::Skip | DeclaredDefinition::AbstractDocument => None,
    }
}

/// A named type of the entry module sharing its module-scoped schema id with a kind: every
/// `$ref` to the id would resolve to the kind's schema.
fn duplicate_schema_id_findings(graph: &LoadedGraph, registration: &DefinitionRegistration) -> Vec<AnalysisDiagnostic> {
    let defs = &registration.registry;
    entry_declarations(graph)
        .into_iter()
        .filter(|declaration| identity_readable(declaration.manifest))
        .filter_map(|declaration| {
            let m = declaration.manifest;
            let own_module = declaration.module.filter(|module| !module.is_empty())?;
            let type_name = name_of(m).filter(|name| !name.is_empty())?;
            if !m.get("schema").is_some_and(|schema| schema.is_object() || schema.is_array()) {
                return None;
            }
            let kind = kind_of(m)?;
            let scope = declaring_module_scope(Some(own_module), &registration.aliases, &registration.aliases_by_module, &registration.root_modules);
            let canonical = scope.resolve_kind(kind).unwrap_or_else(|| kind.to_string());
            if !inherited_capability(defs.resolve(&canonical), defs).is_some_and(|capability| capability.is("Telo.Type")) {
                return None;
            }
            let id = canonical_type_schema_id(own_module, type_name);
            if !defs.claims_schema_id(&id) {
                return None;
            }
            Some(AnalysisDiagnostic::error(
                "DUPLICATE_SCHEMA_ID",
                format!(
                    "Type '{type_name}' collides with the kind '{own_module}.{type_name}': both claim the schema id '{id}'. A '$ref' to it would resolve to the kind's schema. Rename one of them."
                ),
                DiagnosticData {
                    resource: Some(DiagnosticResource { kind: kind.to_string(), name: type_name.to_string() }),
                    file_path: Some(declaration.source.to_string()),
                    path: Some("metadata.name".to_string()),
                    ..Default::default()
                },
            ))
        })
        .collect()
}

/// The strict half of the entry's own referrer rules (`validate_referrer_rules`), each kind's
/// `resolveInputs:` held to its input contract along `extends` and its `in:` to its effective
/// schema — Node's `referrerRuleSelfContext`.
fn referrer_rule_declaration_findings(graph: &LoadedGraph, registration: &DefinitionRegistration) -> Vec<AnalysisDiagnostic> {
    let shapes = NamedShapes::new(graph);
    let empty = Value::Object(Default::default());
    let defs = &registration.registry;
    let mut out = Vec::new();
    for registered in &registration.definitions {
        let m = registered.manifest;
        let kind = kind_of(m).unwrap_or_default();
        if ![DEFINITION_KIND, ABSTRACT_KIND].contains(&kind) || !is_entry_owned(registered.module, &registration.root_modules) {
            continue;
        }
        let name = name_of(m).unwrap_or_default();
        let module = registered.module;
        let written;
        let own = match module.and_then(|module| defs.resolve(&format!("{module}.{name}"))) {
            Some(own) => own,
            None => {
                let Some(declared) = kind_declaration_of(m) else { continue };
                written = declared.declared_in(module, Some(registered.source));
                &written
            }
        };
        let resolve: &DefResolver =
            &|kind: &str| definition_in_scope(defs, kind, module, &registration.aliases, &registration.aliases_by_module);
        let declared = effective_contract_field(own, resolve, "inputType");
        let contract = declared.and_then(unwrap_input_contract);
        let input_type = match (declared, contract) {
            (None, _) => InputTypeReading::None,
            (Some(_), Some(value)) if value.is_object() => InputTypeReading::Declared,
            _ => InputTypeReading::Unread,
        };
        let inputs_declare = |pointer: &str| match contract.filter(|value| value.is_object() && !is_tagged_sentinel(value)) {
            Some(schema) => rule_pointer_reaches(Place::root_of(schema, module), pointer, None, &shapes),
            None => Reach::Unknown,
        };
        let self_collection = |pointer: &str| match own_effective_schema(own) {
            Some(schema) => rule_collection_problem(Place::root_of(schema.unwrap_or(&empty), module), pointer, &shapes),
            None => None,
        };
        let context = ReferrerRuleDeclarationContext { input_type, inputs_declare: &inputs_declare, self_collection: &self_collection };
        for issue in validate_referrer_rule_declarations(m, &context) {
            out.push(AnalysisDiagnostic::error(
                REFERRER_RULE_INVALID,
                issue.message,
                DiagnosticData {
                    resource: Some(DiagnosticResource { kind: kind.to_string(), name: name.to_string() }),
                    file_path: Some(registered.source.to_string()),
                    path: Some(issue.path),
                    ..Default::default()
                },
            ));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::*;
    use crate::types::{LoadError, ManifestSource, ReadManifest};
    use crate::{load_graph, ManifestLoader};

    /// Files by path; a directory reads its `telo.yaml`.
    struct Files(HashMap<&'static str, &'static str>);

    impl ManifestSource for Files {
        fn supports(&self, _: &str) -> bool {
            true
        }

        fn read(&self, path: &str) -> Result<ReadManifest, LoadError> {
            let source = if self.0.contains_key(path) { path.to_string() } else { format!("{path}/telo.yaml") };
            let text = self.0.get(source.as_str()).ok_or_else(|| LoadError::Failed(format!("{path}: not found")))?;
            Ok(ReadManifest { text: text.to_string(), source })
        }
    }

    /// Every finding of `code` the analysis of `/app/telo.yaml` makes, as (message, path).
    fn findings(files: &[(&'static str, &'static str)], code: &str) -> Vec<AnalysisDiagnostic> {
        let loader = ManifestLoader::new(vec![Box::new(Files(files.iter().copied().collect()))]);
        let graph = load_graph(&loader, "/app/telo.yaml").expect("graph loads");
        analyze(&graph).into_iter().filter(|d| d.code.as_deref() == Some(code)).collect()
    }

    fn messages(files: &[(&'static str, &'static str)], code: &str) -> Vec<String> {
        findings(files, code).into_iter().map(|d| d.message).collect()
    }

    const DEPRECATED_LIB: &str = "kind: Telo.Library\nmetadata: { name: LegacyLib }\n---\nkind: Telo.Definition\nmetadata: { name: Gone, deprecated: { reason: Superseded., replacedBy: Absent.Thing } }\ncapability: Telo.Invocable\n---\nkind: Telo.Definition\nmetadata: { name: Blank, deprecated: { reason: '   ' } }\ncapability: Telo.Invocable\n---\nkind: Telo.Definition\nmetadata: { name: Flag, deprecated: true }\ncapability: Telo.Invocable\n";

    /// `replacedBy` is resolved in the declaring module's scope, and one that resolves to nothing
    /// is quoted as written; a block with no usable reason is read as absent.
    #[test]
    fn quotes_an_unresolvable_successor_verbatim_and_ignores_a_malformed_block() {
        let app = "kind: Telo.Application\nmetadata: { name: App }\nimports: { Lib: ../lib }\n---\nkind: Lib.Gone\nmetadata: { name: gone }\n---\nkind: Lib.Blank\nmetadata: { name: blank }\n---\nkind: Lib.Flag\nmetadata: { name: flag }\n";
        let found = findings(&[("/app/telo.yaml", app), ("/lib/telo.yaml", DEPRECATED_LIB)], "DEPRECATED_KIND");
        let [warning] = found.as_slice() else { panic!("{found:?}") };
        assert_eq!(warning.message, "Kind 'Lib.Gone' (LegacyLib.Gone) is deprecated: Superseded. Use 'Absent.Thing' instead.");
        assert_eq!((warning.severity, warning.tags.as_deref()), (Some(DiagnosticSeverity::Warning), Some(&[DiagnosticTag::Deprecated][..])));
    }

    /// A kind and a named type of one module share the `telo:<module>/<Name>` id space.
    #[test]
    fn refuses_a_named_type_claiming_a_kinds_schema_id() {
        let app = "kind: Telo.Application\nmetadata: { name: App }\n---\nkind: Telo.Definition\nmetadata: { name: Shape }\ncapability: Telo.Invocable\nschema: { type: object }\n---\nkind: Telo.JsonSchema\nmetadata: { name: Shape }\nschema: { type: string }\n---\nkind: Telo.JsonSchema\nmetadata: { name: Free }\nschema: { type: string }\n";
        let found = findings(&[("/app/telo.yaml", app)], "DUPLICATE_SCHEMA_ID");
        let [duplicate] = found.as_slice() else { panic!("{found:?}") };
        assert_eq!(
            duplicate.message,
            "Type 'Shape' collides with the kind 'App.Shape': both claim the schema id 'telo:App/Shape'. A '$ref' to it would resolve to the kind's schema. Rename one of them."
        );
        let data = duplicate.data.as_ref().unwrap();
        assert_eq!((data.resource.as_ref().map(|r| r.kind.as_str()), data.path.as_deref()), (Some("Telo.JsonSchema"), Some("metadata.name")));
    }

    const STORE_CONTRACT: &str = "kind: Telo.Library\nmetadata: { name: AcmeStore }\nexports: { kinds: [Store, Put] }\n---\nkind: Telo.Abstract\nmetadata: { name: Store }\ncapability: Telo.Invocable\n---\nkind: Telo.Definition\nmetadata: { name: Put }\ncapability: Telo.Invocable\nschema: { type: object, properties: { store: { x-telo-ref: { kind: Self.Store, use: dependency } } } }\n";
    const STORE_BACKEND: &str = "kind: Telo.Library\nmetadata: { name: AcmeMemory }\nimports: { Store: { source: ../contract, reexport: true } }\nexports: { kinds: [MemoryStore] }\n---\nkind: Telo.Definition\nmetadata: { name: MemoryStore }\ncapability: Telo.Invocable\nextends: Store.Store\n";

    /// A kind a marked import brings resolves under the importing library's alias, past its
    /// `exports.kinds` gate.
    #[test]
    fn resolves_a_kind_a_marked_import_brings_under_the_librarys_alias() {
        let app = "kind: Telo.Application\nmetadata: { name: App }\nimports: { Memory: ../backend }\n---\nkind: Memory.Put\nmetadata: { name: put }\n";
        let files = [("/app/telo.yaml", app), ("/backend/telo.yaml", STORE_BACKEND), ("/contract/telo.yaml", STORE_CONTRACT)];
        assert_eq!(messages(&files, "UNDEFINED_KIND"), Vec::<String>::new());
        assert_eq!(messages(&files, "KIND_NOT_EXPORTED"), Vec::<String>::new());
    }

    /// A name two marked imports both bring is refused at the later import, naming both owners.
    #[test]
    fn refuses_a_name_two_marked_imports_bring_at_the_later_one() {
        let outbox = "kind: Telo.Library\nmetadata: { name: AcmeOutbox }\nexports: { kinds: [Log, Put] }\n---\nkind: Telo.Abstract\nmetadata: { name: Log }\ncapability: Telo.Invocable\n---\nkind: Telo.Definition\nmetadata: { name: Put }\ncapability: Telo.Invocable\nschema: { type: object, properties: { log: { x-telo-ref: { kind: Self.Log, use: dependency } } } }\n";
        let library = "kind: Telo.Library\nmetadata: { name: AcmeBoth }\nimports:\n  Store: { source: ../contract, reexport: true }\n  Outbox: { source: ../outbox, reexport: true }\n---\nkind: Telo.Definition\nmetadata: { name: MemoryStore }\ncapability: Telo.Invocable\nextends: Store.Store\n---\nkind: Telo.Definition\nmetadata: { name: MemoryLog }\ncapability: Telo.Invocable\nextends: Outbox.Log\n";
        let found = findings(&[("/app/telo.yaml", library), ("/contract/telo.yaml", STORE_CONTRACT), ("/outbox/telo.yaml", outbox)], "EXPORT_KIND_DUPLICATE");
        let [duplicate] = found.as_slice() else { panic!("{found:?}") };
        assert_eq!(
            duplicate.message,
            "Telo.Library imports.Outbox: 'Put' is re-exported from both AcmeStore (import Store) and AcmeOutbox (import Outbox). An importer names a kind by its exported name alone, so each name is exported once — remove 'reexport: true' from one of the imports, or rename one of the two."
        );
        let data = duplicate.data.as_ref().unwrap();
        assert_eq!((data.file_path.as_deref(), data.path.as_deref()), (Some("/app/telo.yaml"), Some("imports.Outbox")));
    }

    /// An Application exports nothing, so its import takes no `reexport` key.
    #[test]
    fn refuses_reexport_on_an_application_import() {
        let app = "kind: Telo.Application\nmetadata: { name: App }\nimports: { Memory: { source: ../backend, reexport: true } }\n";
        let files = [("/app/telo.yaml", app), ("/backend/telo.yaml", STORE_BACKEND), ("/contract/telo.yaml", STORE_CONTRACT)];
        let found = findings(&files, "SCHEMA_VIOLATION");
        let [violation] = found.as_slice() else { panic!("{found:?}") };
        assert_eq!(violation.message, "imports.Memory: property 'reexport' is not allowed on an Application import");
        assert_eq!(violation.data.as_ref().unwrap().path.as_deref(), Some("imports.Memory.reexport"));
    }

    /// A kind a definition declares with neither a schema nor a parent claims no id.
    #[test]
    fn a_kind_with_no_schema_claims_no_id() {
        let app = "kind: Telo.Application\nmetadata: { name: App }\n---\nkind: Telo.Definition\nmetadata: { name: Shape }\ncapability: Telo.Invocable\n---\nkind: Telo.JsonSchema\nmetadata: { name: Shape }\nschema: { type: string }\n";
        assert!(messages(&[("/app/telo.yaml", app)], "DUPLICATE_SCHEMA_ID").is_empty());
    }

    /// What this analysis cannot read as Node does is left unjudged: a module writing a choice
    /// (judged per configuration), a kind a scoped import may name (worded by its index), and an
    /// identity that is not text.
    #[test]
    fn leaves_unjudged_what_it_cannot_read_as_node_does() {
        let choice = "kind: Telo.Application\nmetadata: { name: App }\n---\nkind: Nope.Thing\nmetadata: { name: thing }\n---\nkind: Telo.Sequence\nmetadata: { name: main }\nsteps: !if { if: true, then: [], else: [] }\n";
        assert!(messages(&[("/app/telo.yaml", choice)], "UNDEFINED_KIND").is_empty());
        let scoped = "kind: Telo.Application\nmetadata: { name: App }\n---\nkind: Inner.Thing\nmetadata: { name: thing }\n---\nkind: Telo.Sequence\nmetadata: { name: main }\nwith:\n  - kind: Telo.Import\n    metadata: { name: Inner }\n    source: ../inner\nsteps: []\n";
        assert!(messages(&[("/app/telo.yaml", scoped)], "UNDEFINED_KIND").is_empty());
        let numeric = "kind: Telo.Application\nmetadata: { name: App }\n---\nkind: Nope.Thing\nmetadata: { name: 7 }\n";
        assert!(messages(&[("/app/telo.yaml", numeric)], "UNDEFINED_KIND").is_empty());
        assert!(messages(&[("/app/telo.yaml", numeric)], "MISSING_KIND_OR_NAME").is_empty());
    }
}
