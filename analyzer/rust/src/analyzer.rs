//! The static analysis of a loaded graph, mirroring the passes of
//! `../../nodejs/src/analyzer.ts` this analyzer has: the declared runtime requirements of the
//! entry's module documents and of every library its imports reach (`validate_requires`), the
//! graph's registration (`graph_registration`, once per analysed root) with an alias repeated in
//! one module scope, a name two of the entry library's `reexport: true` imports both bring, and
//! the role roster over every kind document it registers — an `extends:` no module kind may
//! name, a chain reaching no role (a dependency's reported at the entry's import reaching it), the entry module's reference forms
//! read through the registry, its own name, and a plain
//! string left holding `${{` — the entry's own, and an imported library's at the entry's import
//! reaching it, and the module documents' own blocks (`native:`, `sources:`, a library's
//! `variables:` / `exports:`, the placement of file embeds, `reexport` on an Application's
//! import), and the schemas a module input, a kind document or a named shape declares that
//! recurse in place, or whose local references name nothing (a dependency's at the entry's
//! import), each pass wrapped in its family as Node's `analyzeConfiguration` wraps it, and
//! what each declaration of the analyzed set (`assemble_analyzed_set`: the entry module's
//! top-level declarations, the inline ones Phase 2 extracts and the scope members) says by its
//! `kind:` — Node's `declarationKindFindings` — with a named type colliding with a kind's schema
//! id and, for a
//! module document, a `Telo.Import` and a kind document, the half of `ownSchemaChecks` holding it
//! to its built-in kind's schema, and the kind-document stages (`document_findings`: `extends:`
//! and a kind's implementation, and a co-referrer call, a `completedWhen` or `outputTo`
//! sibling and what each `use: call` slot's call passes — `kind_annotation_findings`, a
//! dependency's at the entry's import reaching it), the slot declarations of the entry's own kind
//! documents (each `x-telo-ref`'s own refusals, `observes`, `x-telo-scope`), the strict half
//! of `x-telo-known-values` over the entry's kind documents and named shapes
//! (`annotation_declarations`), the strict half of a referrer rule's `resolveInputs:` and `in:`
//! over the entry's kind documents (`validate_referrer_rules`), the literals of the entry's
//! top-level declarations it refuses (`known_values`), what the entry's template bodies dispatch
//! to (`validate_template_body`) and the arguments its calls pass a task
//! (`validate_step_inputs`). Each is a refusal the Rust kernel
//! makes; Node's other passes have no twin yet,
//! so an analysis here reports a subset of Node's and never a diagnostic Node does not make.
//!
//! Every finding is placed and finished as Node's are (`placement`, `finishing_pipeline`) — a
//! scope member's moved into its holder, an extraction's to where it was written — and a
//! gate finding covers the other findings of the files of the module it gates
//! (`requires_gate`), and so does a module the gate leaves undecided, whose held errors the
//! analysis hands back ([`Analysis::undecided`]). The result is in Node's order, the finding
//! order (`finding_order`), whatever order the passes run in.
//!
//! Hosts present the result through `graph_diagnostics::assemble_graph_diagnostics`.

use std::cell::OnceCell;
use std::collections::HashSet;

use serde_json::Value;
use telo_templating::{is_tagged_sentinel, SPLICE_KEY};

use crate::analysis_families::in_family;
use crate::configured_named_shapes::{configured_named_shapes, configured_shape_declaration, library_named_shapes, ConfiguredShapeScope, LibraryNamedShapes};
use telorun_sdk_core::canonical_type_schema_id;
use crate::named_shape_extends::NamedShapeDeclaration;
use crate::forwarded_declaration::{is_forwarded_declaration, is_re_exported_copy};
use crate::kind_declaration::is_kind_document;
use crate::named_shape_reader::{NamedShapeDeclarationAt, NamedShapeReader, Unread};
use crate::holder_members::unwrap_input_contract;
use crate::annotation_declarations::annotation_declaration_findings;
use crate::known_values::value_unknown_findings;
use crate::validate_step_inputs::task_argument_findings;
use crate::validate_template_body::body_target_findings;
use crate::builtin_vocabulary::builtin_kind_schema;
use crate::builtins::BUILTIN_MODULE;
use crate::definition_registry::DefinitionRegistry;
use crate::definition_schema_store::StoreValidation;
use crate::entry_ownership::is_entry_owned;
use crate::document_findings::{input_shape_lookup, kind_document_findings, KindDocumentScope};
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
use crate::declared_definition::{declared_definition_of, importers_by_module_of, DeclaredDefinition, DeclaredDefinitionScope};
use crate::extends_resolution::{effective_contract_field, role_of, DefResolver};
use crate::kind_annotation_findings::own_effective_schema;
use crate::kind_declaration::{kind_declaration_of, Definition, ABSTRACT_KIND, DEFINITION_KIND};
use crate::observing_slot::{observes_problems, OBSERVES_CODE};
use crate::module_alias_scope::{definition_in_scope, TELO_BUILTIN_MODULE};
use crate::named_shape_reading::{holds_expansion, NamedShapes};
use crate::validate_referrer_rules::{
    validate_referrer_rule_declarations, InputTypeReading, ReferrerRuleDeclarationContext, REFERRER_RULE_INVALID,
};
use crate::validate_resource_rules::{rule_collection_problem, rule_pointer_reaches, Place, Reach};
use crate::graph_registration::RegisteredGraph;
use crate::kind_spelling::{printed_kind_in, quote_kind_in, quoted_kind_in, with_kind_scopes, KindScopes};
use crate::role_roster::kind_role_missing_message;
use crate::template_dispatch_role::template_dispatch_role_problems;
use crate::module_alias_scope::declaring_module_scope;
use crate::module_identity::module_identity_of;
use crate::system_kinds::LIBRARY;
use crate::definition_registration::{DefinitionRegistration, RegisteredDefinition};
use crate::finding_order::FindingOrder;
use crate::finishing_pipeline::finish_findings;
use crate::graph_registration::register_loaded_graph;
use crate::loaded_types::LoadedGraph;
use crate::placement::{OriginIndex, Placement, PlacementWorld, ScopeMemberIndex};
use crate::assemble_analyzed_set::{assemble_analyzed_set, register_named_shape_schemas, AnalyzedDeclaration, AnalyzedSet, NamedShapeRegistration};
use crate::definition_reference_reach::{DefinitionReferenceReach, ReachUnread};
use crate::scoped_import_index::{scoped_import_index, ScopedImportIndex, ScopedImportReading};
use crate::normalize_inline_resources::NormalizeScope;
use crate::own_checks::declaration_kind_findings::declaration_kind_findings as own_kind_findings;
use crate::own_checks::own_check_world::OwnCheckWorld;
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
use crate::validate_input_defaults::{validate_input_defaults, InputDefaultsScope};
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
    let diagnostics = in_family("moduleDocuments", judgement.diagnostics);
    let unreadable_files = files_of_unreadable_modules(&documents, &diagnostics);
    let registered = register_loaded_graph(graph);
    let registration = &registered.registration;
    let scopes = KindScopes {
        aliases: registration.aliases.clone(),
        aliases_by_module: registration.aliases_by_module.clone(),
        root_modules: registration.root_modules.clone(),
        module_names: registration.registry.module_names().clone(),
        upgrade_clauses: registration.registry.upgrade_clauses().clone(),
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
    let duplicates = registration.duplicate_aliases.iter().chain(&registration.reexport_duplicates).cloned().collect();
    diagnostics.extend(in_family("moduleDocuments", duplicates));
    diagnostics.extend(in_family("kindDocuments", role_diagnostics(graph, registration)));
    diagnostics.extend(in_family("templateBody", body_target_findings(registration)));
    diagnostics.extend(validate_reference_forms(graph, registration));
    let announced = announced_shape_reader(graph, registration, &registered.flattened);
    let reach = DefinitionReferenceReach::new(&registration.registry, &registration.aliases, &registration.aliases_by_module, &announced);
    let analyzed = analyzed_set(graph, registration, &reach, &registered.flattened);
    // Phase 2.6, silent while the named shapes are not read.
    if let (Some(analyzed), None) = (analyzed.as_ref(), announced.unread_reason()) {
        diagnostics.extend(register_named_shape_schemas(&registration.registry, &named_shape_registrations(graph, registration, analyzed)));
    }
    let shapes = plain_shape_reader(graph, registration, analyzed.as_ref());
    diagnostics.extend(declaration_kind_findings(graph, registered, analyzed.as_ref(), &reach));
    diagnostics.extend(validate_identifier_names(graph));
    diagnostics.extend(validate_untagged_interpolation(graph));
    // The module documents' own blocks, in Node's order: native files, staged sources, the
    // inputs' defaults, the placement of file embeds, a library's variable and export blocks.
    diagnostics.extend(in_family("moduleDocuments", validate_native_entries(documents, Some(root_modules))));
    diagnostics.extend(in_family("moduleDocuments", validate_source_entries(documents, Some(root_modules))));
    let input_scope = InputDefaultsScope {
        aliases: &registration.aliases,
        aliases_by_module: &registration.aliases_by_module,
        root_modules: &registration.root_modules,
    };
    let shape_of = input_shape_lookup(&shapes);
    diagnostics.extend(in_family("moduleDocuments", validate_input_defaults(documents, root_modules, &input_scope, &shape_of)));
    diagnostics.extend(in_family("moduleDocuments", module_input_cycle_diagnostics(graph)));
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
        shapes: &shapes,
    };
    let plane_kinds: Vec<KindDocument> = registered
        .plane
        .manifests
        .iter()
        .filter(|document| is_kind_document(document.manifest))
        .map(|document| KindDocument { manifest: document.manifest, module: document.module, source: document.source })
        .collect();
    diagnostics.extend(in_family("kindDocuments", kind_document_findings(graph, &kinds, &plane_kinds, &kind_scope)));
    diagnostics.extend(in_family("kindDocuments", kind_slot_findings(registration)));
    diagnostics.extend(annotation_declaration_findings(graph, registration));
    diagnostics.extend(in_family("kindDocuments", referrer_rule_declaration_findings(graph, registration)));
    diagnostics.extend(value_unknown_findings(graph, registered));
    diagnostics.extend(task_argument_findings(graph, registered));
    diagnostics.extend(validate_include_placement(documents));
    diagnostics.extend(in_family("moduleDocuments", library_block_diagnostics(documents)));
    diagnostics.extend(in_family("moduleDocuments", application_reexport_diagnostics(documents)));
    let refusals = unreadable_module_refusals(unreadable_files);
    let members = analyzed.as_ref().map(AnalyzedSet::scope_members);
    let origins = analyzed.as_ref().map(AnalyzedSet::origins);
    let placement = Placement::new(PlacementWorld {
        scope_members: members.as_ref().map(|members| members as &dyn ScopeMemberIndex),
        origins: origins.as_ref().map(|origins| origins as &dyn OriginIndex),
        refusals: Some(&refusals),
    });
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

/// A named `Telo.Type` declaration, `m` declared in `module`: a document with a name and a schema
/// whose kind, resolved in its declaring module, has the role `Telo.Type`. A re-exported copy is
/// none: the shape is its owner's declaration.
fn named_shape_of(m: &Value, module: Option<&str>, registration: &DefinitionRegistration) -> bool {
    let (Some(module), Some(kind)) = (module.filter(|module| !module.is_empty()), kind_of(m)) else { return false };
    if is_re_exported_copy(m) {
        return false;
    }
    if name_of(m).is_none() || !m.get("schema").is_some_and(|schema| schema.is_object() || schema.is_array()) {
        return false;
    }
    let scope = declaring_module_scope(Some(module), &registration.aliases, &registration.aliases_by_module, &registration.root_modules);
    let canonical = scope.resolve_kind(kind).unwrap_or_else(|| kind.to_string());
    let defs = &registration.registry;
    role_of(defs.resolve(&canonical), defs).as_deref() == Some("Telo.Type")
}

/// The named shapes the reach reads while the analyzed set is assembled: each document of the
/// flattened set as written — a library shape's forwarded copy included — every imported library's
/// beside — Node's `announceNamedShape` over the flattened set before Phase 2. An entry module
/// writing a choice or a repeat is not read (3e-19), since Node reads such a module once per
/// configuration.
fn announced_shape_reader<'r, 'a, 'g>(
    graph: &'g LoadedGraph,
    registration: &'r DefinitionRegistration<'g>,
    flattened: &'a [Value],
) -> NamedShapeReader<'r, 'a, 'g> {
    shape_reader(graph, registration, flattened.iter().map(|manifest| (manifest, metadata_text(manifest, "module"), metadata_text(manifest, "source"))))
}

/// The named shapes of `graph` as written: every declaration of the entry module's files, every
/// imported library's beside — what a host resolving references over the graph's own documents
/// reads, rather than a flattened set. Unread as [`announced_shape_reader`] is.
pub fn written_shape_reader<'r, 'g>(graph: &'g LoadedGraph, registration: &'r DefinitionRegistration<'g>) -> NamedShapeReader<'r, 'g, 'g> {
    let declarations = written_entry_declarations(graph);
    shape_reader(graph, registration, declarations.into_iter().map(|declaration| (declaration.manifest, declaration.module, Some(declaration.source))))
}

fn metadata_text<'v>(manifest: &'v Value, key: &str) -> Option<&'v str> {
    manifest.get("metadata")?.get(key)?.as_str()
}

/// `plainShapeReader(allManifests)`: the named shapes of this one configuration, as the union's
/// reader reads them — every declaration of the analyzed set (extractions and scope members
/// included), every imported library's beside — the reader of the kind-document stages and of the
/// inputs' defaults. Unread as [`announced_shape_reader`] is, and an id it does not hold of a
/// module declaring a holder the set skipped is not read (`AnalyzedSet::holder_reach`).
fn plain_shape_reader<'r, 'a, 'g>(
    graph: &'g LoadedGraph,
    registration: &'r DefinitionRegistration<'g>,
    analyzed: Option<&'a AnalyzedSet>,
) -> NamedShapeReader<'r, 'a, 'g> {
    let declarations = analyzed.map(AnalyzedSet::declarations).unwrap_or_default();
    shape_reader(graph, registration, declarations.into_iter().map(|declaration| (declaration.manifest, declaration.module, declaration.source)))
        .with_holder_reach(analyzed.map(AnalyzedSet::holder_reach).unwrap_or_default())
}

/// The reader of `declarations` — each with its declaring module and file — and the imported
/// libraries' shapes.
fn shape_reader<'r, 'a, 'g>(
    graph: &'g LoadedGraph,
    registration: &'r DefinitionRegistration<'g>,
    declarations: impl Iterator<Item = (&'a Value, Option<&'a str>, Option<&'a str>)>,
) -> NamedShapeReader<'r, 'a, 'g> {
    let scope = ConfiguredShapeScope {
        defs: &registration.registry,
        aliases: &registration.aliases,
        aliases_by_module: &registration.aliases_by_module,
        root_modules: &registration.root_modules,
    };
    if entry_writes_expansion(graph) {
        return NamedShapeReader::unread(&registration.registry, Unread::EntryExpansion);
    }
    let declarations = declarations
        .filter(|(manifest, module, _)| named_shape_of(manifest, *module, registration))
        .filter_map(|(manifest, module, source)| {
            let configured = configured_shape_declaration(manifest, module?, &scope)?;
            Some(NamedShapeDeclarationAt { manifest, source, configured })
        })
        .collect();
    NamedShapeReader::new(&registration.registry, declarations, library_named_shapes(graph, &scope))
}

/// The module a document of the entry's files is declared in, by identity: the entry's, and on a
/// module document only where that is not its name (`collect_module_manifests`).
fn entry_module_of<'g>(manifest: &Value, entry: Option<&'g str>) -> Option<&'g str> {
    if kind_of(manifest).is_some_and(is_module_document) {
        entry.filter(|identity| name_of(manifest) != Some(*identity))
    } else {
        entry
    }
}

/// The documents the analysis judges as the entry's: every document of the entry module's
/// files, each with the identity of the module it is declared in — a module document's only where
/// that is not its name.
fn analysed_documents(graph: &LoadedGraph) -> Vec<SourcedDocument<'_>> {
    let entry = graph.entry();
    let module = module_identity_of(graph, &graph.root_source);
    entry
        .files()
        .flat_map(|file| {
            file.documents().map(move |manifest| SourcedDocument { manifest, module: entry_module_of(manifest, module), source: &file.source })
        })
        .collect()
}

/// The identities of the entry's own modules: its module documents'.
fn root_modules(documents: &[SourcedDocument]) -> HashSet<String> {
    documents
        .iter()
        .filter(|document| kind_of(document.manifest).is_some_and(is_module_document))
        .filter_map(|document| document.module.or_else(|| name_of(document.manifest)).map(str::to_string))
        .collect()
}

/// What a kind's role refuses — an `extends:` naming a roster entry no module kind may extend, a
/// chain reaching no role, a template body key the role does not dispatch. Every definition the
/// registration registered is judged — a dependency's too, at the entry's `imports:` entry
/// reaching it, since the kernel refuses each at registration and the manifest importing it cannot
/// start.
fn role_diagnostics(graph: &LoadedGraph, registration: &DefinitionRegistration) -> Vec<AnalysisDiagnostic> {
    let reach = import_reach(graph);
    registration
        .definitions
        .iter()
        .flat_map(|registered| {
            if let Some(problem) = &registered.extends_role {
                return vec![role_diagnostic(registered, problem.code, &problem.message, "extends", &reach)];
            }
            let name = name_of(registered.manifest).unwrap_or("undefined");
            let key = match registered.module.filter(|module| !module.is_empty()) {
                Some(module) => format!("{module}.{name}"),
                None => name.to_string(),
            };
            if registered.module == Some(TELO_BUILTIN_MODULE) {
                return Vec::new();
            }
            let Some(end) = registration.registry.role_missing_end(&key) else {
                let judged = is_entry_owned(registered.module, &registration.root_modules)
                    || registered.module.is_some_and(|module| reach.of(module).is_some());
                if kind_of(registered.manifest) != Some("Telo.Definition") || !judged {
                    return Vec::new();
                }
                let role = role_of(registration.registry.resolve(&key), &registration.registry);
                return template_dispatch_role_problems(registered.manifest, role.as_deref())
                    .into_iter()
                    .map(|problem| role_diagnostic(registered, problem.code, &problem.message, problem.path, &reach))
                    .collect();
            };
            let quoted = (end != key).then(|| {
                let parent = registration.registry.resolve(&key).and_then(|definition| definition.extends());
                match registered.manifest.get("extends").and_then(Value::as_str).filter(|_| parent == Some(end.as_str())) {
                    Some(written) => quoted_kind_in(written, registered.module),
                    None => quote_kind_in(&end, registered.module),
                }
            });
            vec![role_diagnostic(registered, "KIND_ROLE_MISSING", &kind_role_missing_message(quoted.as_deref()), "", &reach)]
        })
        .collect()
}

/// A refusal of a kind's role, at the declaration for the entry's own modules and at the entry's
/// `imports:` entry reaching a dependency's.
fn role_diagnostic(registered: &RegisteredDefinition, code: &'static str, problem: &str, path: &str, reach: &ImportReach) -> AnalysisDiagnostic {
    let kind = kind_of(registered.manifest).unwrap_or_default();
    let name = name_of(registered.manifest).unwrap_or_default();
    let message = format!("{}/{name}: {problem}", printed_kind_in(kind, registered.module));
    let written = DiagnosticData {
        resource: Some(DiagnosticResource { kind: kind.to_string(), name: name.to_string() }),
        file_path: Some(registered.source.to_string()),
        path: Some(path.to_string()),
        ..Default::default()
    };
    match registered.module.and_then(|module| reach.of(module).map(|via| (module, via))) {
        Some((module, via)) => import_anchored_diagnostic(code, module, via, &message, Some(WrittenAt::of(&written))),
        None => AnalysisDiagnostic::error(code, message, written),
    }
}

/// A top-level declaration of the entry module, as the kind findings read it.
struct EntryDeclaration<'g> {
    manifest: &'g Value,
    /// The identity of the module declaring it; a module document's only where that is not its
    /// name.
    module: Option<&'g str>,
    source: &'g str,
}

/// The entry module's declarations as written — partials included, the inline imports' synthetic
/// documents left out — or none when a choice or a repeat is written anywhere in them: Node judges
/// such a module once per configuration, which this analysis has no twin of.
fn entry_declarations(graph: &LoadedGraph) -> Vec<EntryDeclaration<'_>> {
    if entry_writes_expansion(graph) {
        return Vec::new();
    }
    written_entry_declarations(graph)
}

/// Whether a choice or a repeat is written anywhere in the entry module's declarations.
fn entry_writes_expansion(graph: &LoadedGraph) -> bool {
    written_entry_declarations(graph).iter().any(|declaration| holds_expansion(declaration.manifest))
}

fn written_entry_declarations(graph: &LoadedGraph) -> Vec<EntryDeclaration<'_>> {
    let entry = graph.entry();
    let module = module_identity_of(graph, &graph.root_source);
    entry
        .files()
        .flat_map(|file| {
            file.written_documents().map(move |manifest| EntryDeclaration { manifest, module: entry_module_of(manifest, module), source: &file.source })
        })
        .collect()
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

/// `scopeFieldsOf`: the top-level fields a declaration of `holder`'s kind declares a scope at
/// (`x-telo-scope`), its kind read in `module`, the module declaring it; unread where the kind's
/// effective schema is not derived here.
fn scope_fields_of(holder: &Value, module: Option<&str>, registration: &DefinitionRegistration, reach: &DefinitionReferenceReach) -> Result<Vec<String>, ReachUnread> {
    let Some(kind) = kind_of(holder) else { return Ok(Vec::new()) };
    let Some(definition) = definition_in_scope(&registration.registry, kind, module, &registration.aliases, &registration.aliases_by_module) else {
        return Ok(Vec::new());
    };
    let schema = reach.effective_schema(definition)?;
    let Some(Value::Object(properties)) = schema.as_ref().and_then(|schema| schema.get("properties")) else { return Ok(Vec::new()) };
    Ok(properties.iter().filter(|(_, node)| node.as_object().is_some_and(|node| node.contains_key("x-telo-scope"))).map(|(field, _)| field.clone()).collect())
}

/// The library document of the module `module`, by identity, as the loaded graph holds it.
fn library_document<'g>(graph: &'g LoadedGraph, module: &str) -> Option<&'g Value> {
    graph
        .modules
        .iter()
        .filter(|(source, _)| module_identity_of(graph, source) == Some(module))
        .filter_map(|(_, loaded)| loaded.owner.module_document())
        .find(|document| kind_of(document) == Some(LIBRARY))
}

/// What each declaration of the entry module says by its `kind:` — Node's
/// `declarationKindFindings` over the analyzed set: each top-level declaration, each inline
/// declaration Phase 2 extracted and each scope member — no kind or name, a kind its import's
/// module does not declare or does not export, one spelled through a module this module does not
/// import, one nothing declares, an abstract one, a deprecated one — and, for a declaration-plane
/// document and a dependency's kind document, what its built-in kind's schema refuses in it. The
/// template-body sites are not judged here (3d-18), nor a resource's own schema.
fn declaration_kind_findings(
    graph: &LoadedGraph,
    registered: &RegisteredGraph,
    analyzed: Option<&AnalyzedSet>,
    reach: &DefinitionReferenceReach,
) -> Vec<AnalysisDiagnostic> {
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
    let library = |module: &str| library_document(graph, module);
    // A kind spelled through a scoped `Telo.Import`, which names no module: the index over the
    // analyzed set, built on the first such kind.
    let index: OnceCell<ScopedImportIndex> = OnceCell::new();
    let fields_of = |holder: &Value, module: Option<&str>| scope_fields_of(holder, module, registration, reach);
    let scoped = |m: &Value, module: Option<&str>| -> Option<ScopedImportReading> {
        let (alias, _) = kind_of(m)?.split_once('.').filter(|(alias, _)| !alias.is_empty())?;
        let roots = analyzed.map(|analyzed| analyzed.roots.as_slice()).unwrap_or_default();
        let holder_reach = |holder: &Value| analyzed.and_then(|analyzed| analyzed.holder_reach_of(holder));
        index.get_or_init(|| scoped_import_index(roots, &fields_of, &holder_reach)).named(module.unwrap_or_default(), alias)
    };
    let world = OwnCheckWorld { declared_scope: &scope, library_document: &library, scoped_import_named: &scoped };
    let mut findings = Vec::new();
    for declaration in &declarations {
        if !identity_readable(declaration.manifest) {
            continue;
        }
        let declared = declared_definition_of(declaration.manifest, declaration.module, &scope);
        if let Some(finding) = own_kind_findings(&world, declaration.manifest, declaration.module, Some(declaration.source), &declared) {
            findings.push(finding);
        }
        findings.extend(own_schema_checks(declaration, &declared, &registration.registry));
    }
    for nested in analyzed.map(AnalyzedSet::nested).unwrap_or_default() {
        let declared = declared_definition_of(nested.manifest, nested.module, &scope);
        findings.extend(own_kind_findings(&world, nested.manifest, nested.module, nested.source, &declared));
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
        findings.extend(own_schema_checks(&declaration, &declared, &registration.registry));
    }
    findings
}

/// The analyzed set of the flattened set — none where a choice or a repeat is written in the
/// entry module's declarations, which Node assembles once per configuration (3e-19). Each
/// top-level declaration carries its module and file as flatten stamps them.
fn analyzed_set(graph: &LoadedGraph, registration: &DefinitionRegistration, reach: &DefinitionReferenceReach, flattened: &[Value]) -> Option<AnalyzedSet> {
    if entry_declarations(graph).is_empty() {
        return None;
    }
    let manifests = flattened.to_vec();
    let scope = NormalizeScope {
        defs: &registration.registry,
        aliases: &registration.aliases,
        aliases_by_module: &registration.aliases_by_module,
        reach,
    };
    Some(assemble_analyzed_set(manifests, &scope))
}

/// The built-in kinds of the declaration plane, whose documents are held to their built-in
/// schema here; every other declaration's own schema check has no twin yet.
const DECLARATION_PLANE_KINDS: [&str; 5] = ["Telo.Application", "Telo.Library", "Telo.Import", "Telo.Definition", "Telo.Abstract"];

/// `kindDocumentFindingReportedElsewhere`: a kind document's schema finding another pass
/// reports by name — the `extends:` pattern the extends stage's, and the `throws:` refusals.
fn kind_document_finding_reported_elsewhere(issue: &SchemaIssue) -> bool {
    if issue.path == "extends" {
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
fn own_schema_checks(declaration: &EntryDeclaration, declared: &DeclaredDefinition, defs: &DefinitionRegistry) -> Vec<AnalysisDiagnostic> {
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
    let issues = match defs.validate_resource_config(&value, &schema, stand_ins.clone(), &own_values) {
        StoreValidation::Finished(issues) => issues,
        StoreValidation::Unfinished(error) if abstract_document => return vec![nesting_diagnostic(declaration, place, &error)],
        StoreValidation::Unfinished(_) | StoreValidation::NotRead(_) => return Vec::new(),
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

/// The named shapes of the analyzed set — each declaration canonical in its module, its `extends`
/// parents folded with the imported libraries' shapes beside — then the libraries' own, as Phase
/// 2.6 registers them.
fn named_shape_registrations<'a>(graph: &LoadedGraph, registration: &DefinitionRegistration, analyzed: &'a AnalyzedSet) -> Vec<NamedShapeRegistration<'a>> {
    let scope = ConfiguredShapeScope {
        defs: &registration.registry,
        aliases: &registration.aliases,
        aliases_by_module: &registration.aliases_by_module,
        root_modules: &registration.root_modules,
    };
    // A library's shape is registered from its full documents below, its forwarded copy with it.
    let declared: Vec<(AnalyzedDeclaration, NamedShapeDeclaration)> = analyzed
        .declarations()
        .into_iter()
        .filter(|declaration| !is_forwarded_declaration(declaration.manifest))
        .filter(|declaration| identity_readable(declaration.manifest) && named_shape_of(declaration.manifest, declaration.module, registration))
        .filter_map(|declaration| {
            let configured = configured_shape_declaration(declaration.manifest, declaration.module?, &scope)?;
            Some((declaration, configured))
        })
        .collect();
    let libraries = library_named_shapes(graph, &scope);
    let mut folded = configured_named_shapes(&declared.iter().map(|(_, configured)| configured.clone()).collect::<Vec<_>>(), &libraries.shapes);
    let mut out: Vec<NamedShapeRegistration> = declared
        .into_iter()
        .map(|(declaration, configured)| NamedShapeRegistration {
            schema: folded.get(&configured.module, &configured.name).unwrap_or(configured.schema),
            module: configured.module,
            name: configured.name,
            declared: Some((declaration.manifest, declaration.source)),
        })
        .collect();
    // A library shape whose declaration writes a choice or a repeat, and every shape of a library
    // whose shape identity a choice writes, is read once per configuration of its importer (3e-19):
    // registered by nothing here.
    let LibraryNamedShapes { shapes: libraries, expansion_ids, choice_identity_modules } = libraries;
    let read = |library: &NamedShapeDeclaration| {
        !expansion_ids.contains(&canonical_type_schema_id(&library.module, &library.name)) && !choice_identity_modules.contains(&library.module)
    };
    for library in libraries.into_iter().filter(read) {
        let schema = folded.get(&library.module, &library.name).unwrap_or(library.schema);
        out.push(NamedShapeRegistration { module: library.module, name: library.name, schema, declared: None });
    }
    out
}

/// What the entry's own kind documents declare of their slots: each `x-telo-ref` annotation's own
/// refusals and each misplaced or malformed `x-telo-scope` — read at registration — and each
/// `observes` a slot or its holder cannot honour, judged once every kind is registered.
fn kind_slot_findings(registration: &DefinitionRegistration) -> Vec<AnalysisDiagnostic> {
    let defs = &registration.registry;
    let resolve: &DefResolver = &|kind: &str| {
        defs.resolve(kind).or_else(|| defs.resolve(&registration.aliases.resolve_kind(kind).unwrap_or_else(|| kind.to_string())))
    };
    let registered_schema = |definition: &Definition| defs.registered_schema_of(definition);
    let mut out = Vec::new();
    for registered in &registration.definitions {
        if !is_entry_owned(registered.module, &registration.root_modules) {
            continue;
        }
        let m = registered.manifest;
        let at = |code: &'static str, path: String, message: String| {
            AnalysisDiagnostic::error(
                code,
                message,
                DiagnosticData {
                    resource: Some(DiagnosticResource { kind: kind_of(m).unwrap_or_default().to_string(), name: name_of(m).unwrap_or_default().to_string() }),
                    file_path: Some(registered.source.to_string()),
                    path: Some(path),
                    ..Default::default()
                },
            )
        };
        out.extend(registered.ref_slot_issues.iter().map(|issue| at(issue.code, issue.path.clone(), issue.message.clone())));
        out.extend(registered.slot_diagnostics.iter().cloned());
        let name = name_of(m).unwrap_or_default();
        let written;
        let own: &Definition = match registered.module.and_then(|module| defs.resolve(&format!("{module}.{name}"))) {
            Some(own) => own,
            None => {
                let Some(declared) = kind_declaration_of(m) else { continue };
                written = declared.declared_in(registered.module, Some(registered.source));
                &written
            }
        };
        let merged = defs.effective_schema_of(own);
        let canonical = defs.with_canonical_kinds(own).get("schema");
        for problem in observes_problems(own, canonical, merged.as_ref(), resolve, &registered_schema) {
            out.push(at(OBSERVES_CODE, problem.path, problem.message));
        }
    }
    out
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
    use crate::assemble_analyzed_set::HolderUnread;
    use crate::kind_declaration::Synthesized;
    use crate::named_shape_reader::ShapeAnswer;
    use crate::types::{DiagnosticSeverity, DiagnosticTag, LoadError, ManifestSource, ReadManifest};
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

    /// Two libraries sharing one `metadata.name`, each with its own exported kind.
    const SHARED_CLIENT: &str = "kind: Telo.Library\nmetadata: { name: Shared, version: 1.0.0 }\nexports: { kinds: [Client] }\n---\nkind: Telo.Definition\nmetadata: { name: Client }\nextends: Telo.Operation\n";
    const SHARED_SERVER: &str = "kind: Telo.Library\nmetadata: { name: Shared, version: 1.0.0 }\nexports: { kinds: [Server] }\n---\nkind: Telo.Definition\nmetadata: { name: Server }\nextends: Telo.Operation\n";

    /// Each of two same-named libraries is judged by its own kinds and its own `exports.kinds`,
    /// and every message names it by its name.
    #[test]
    fn judges_two_libraries_sharing_a_name_apart() {
        let libraries = [("/app/a/telo.yaml", SHARED_CLIENT), ("/app/b/telo.yaml", SHARED_SERVER)];
        let own = "kind: Telo.Application\nmetadata: { name: App }\nimports: { A: ./a, B: ./b }\n---\nkind: A.Client\nmetadata: { name: client }\n---\nkind: B.Server\nmetadata: { name: server }\n";
        let loader = ManifestLoader::new(vec![Box::new(Files([("/app/telo.yaml", own), libraries[0], libraries[1]].into_iter().collect()))]);
        let graph = load_graph(&loader, "/app/telo.yaml").expect("graph loads");
        assert_eq!(analyze(&graph), Vec::new());

        let crossed = "kind: Telo.Application\nmetadata: { name: App }\nimports: { A: ./a, B: ./b }\n---\nkind: A.Server\nmetadata: { name: server }\n---\nkind: B.Client\nmetadata: { name: client }\n";
        let found = messages(&[("/app/telo.yaml", crossed), libraries[0], libraries[1]], "UNDEFINED_KIND");
        assert_eq!(
            found,
            [
                "No Telo.Definition found for kind 'A.Server': module 'Shared' declares no kind 'Server'.",
                "No Telo.Definition found for kind 'B.Client': module 'Shared' declares no kind 'Client'.",
            ]
        );
    }

    const DEPRECATED_LIB: &str = "kind: Telo.Library\nmetadata: { name: LegacyLib }\n---\nkind: Telo.Definition\nmetadata: { name: Gone, deprecated: { reason: Superseded., replacedBy: Absent.Thing } }\nextends: Telo.Operation\n---\nkind: Telo.Definition\nmetadata: { name: Blank, deprecated: { reason: '   ' } }\nextends: Telo.Operation\n---\nkind: Telo.Definition\nmetadata: { name: Flag, deprecated: true }\nextends: Telo.Operation\n";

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
        let app = "kind: Telo.Application\nmetadata: { name: App }\n---\nkind: Telo.Definition\nmetadata: { name: Shape }\nextends: Telo.Operation\nschema: { type: object }\n---\nkind: Telo.JsonSchema\nmetadata: { name: Shape }\nschema: { type: string }\n---\nkind: Telo.JsonSchema\nmetadata: { name: Free }\nschema: { type: string }\n";
        let found = findings(&[("/app/telo.yaml", app)], "DUPLICATE_SCHEMA_ID");
        let [duplicate] = found.as_slice() else { panic!("{found:?}") };
        assert_eq!(
            duplicate.message,
            "Type 'Shape' collides with the kind 'App.Shape': both claim the schema id 'telo:App/Shape'. A '$ref' to it would resolve to the kind's schema. Rename one of them."
        );
        let data = duplicate.data.as_ref().unwrap();
        assert_eq!((data.resource.as_ref().map(|r| r.kind.as_str()), data.path.as_deref()), (Some("Telo.JsonSchema"), Some("metadata.name")));
    }

    const STORE_CONTRACT: &str = "kind: Telo.Library\nmetadata: { name: AcmeStore }\nexports: { kinds: [Store, Put] }\n---\nkind: Telo.Abstract\nmetadata: { name: Store }\nextends: Telo.Operation\n---\nkind: Telo.Definition\nmetadata: { name: Put }\nextends: Telo.Operation\nschema: { type: object, properties: { store: { x-telo-ref: { kind: Self.Store, use: dependency } } } }\n";
    const STORE_BACKEND: &str = "kind: Telo.Library\nmetadata: { name: AcmeMemory }\nimports: { Store: { source: ../contract, reexport: true } }\nexports: { kinds: [MemoryStore] }\n---\nkind: Telo.Definition\nmetadata: { name: MemoryStore }\nextends: Store.Store\n";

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
        let outbox = "kind: Telo.Library\nmetadata: { name: AcmeOutbox }\nexports: { kinds: [Log, Put] }\n---\nkind: Telo.Abstract\nmetadata: { name: Log }\nextends: Telo.Operation\n---\nkind: Telo.Definition\nmetadata: { name: Put }\nextends: Telo.Operation\nschema: { type: object, properties: { log: { x-telo-ref: { kind: Self.Log, use: dependency } } } }\n";
        let library = "kind: Telo.Library\nmetadata: { name: AcmeBoth }\nimports:\n  Store: { source: ../contract, reexport: true }\n  Outbox: { source: ../outbox, reexport: true }\n---\nkind: Telo.Definition\nmetadata: { name: MemoryStore }\nextends: Store.Store\n---\nkind: Telo.Definition\nmetadata: { name: MemoryLog }\nextends: Outbox.Log\n";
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
        let app = "kind: Telo.Application\nmetadata: { name: App }\n---\nkind: Telo.Definition\nmetadata: { name: Shape }\n---\nkind: Telo.JsonSchema\nmetadata: { name: Shape }\nschema: { type: string }\n";
        assert!(messages(&[("/app/telo.yaml", app)], "DUPLICATE_SCHEMA_ID").is_empty());
    }

    /// What this analysis cannot read as Node does is left unjudged: a module writing a choice
    /// (judged per configuration), and an identity that is not text.
    #[test]
    fn leaves_unjudged_what_it_cannot_read_as_node_does() {
        let choice = "kind: Telo.Application\nmetadata: { name: App }\n---\nkind: Nope.Thing\nmetadata: { name: thing }\n---\nkind: Telo.Sequence\nmetadata: { name: main }\nsteps: !if { if: true, then: [], else: [] }\n";
        assert!(messages(&[("/app/telo.yaml", choice)], "UNDEFINED_KIND").is_empty());
        let numeric = "kind: Telo.Application\nmetadata: { name: App }\n---\nkind: Nope.Thing\nmetadata: { name: 7 }\n";
        assert!(messages(&[("/app/telo.yaml", numeric)], "UNDEFINED_KIND").is_empty());
        assert!(messages(&[("/app/telo.yaml", numeric)], "MISSING_KIND_OR_NAME").is_empty());
    }

    /// The wording and place of each `UNDEFINED_KIND` of `files`, as (path, message).
    fn undefined_kinds(files: &[(&'static str, &'static str)]) -> Vec<(Option<String>, String)> {
        findings(files, "UNDEFINED_KIND").into_iter().map(|d| (d.data.and_then(|data| data.path), d.message)).collect()
    }

    fn scoped_kind_message(kind: &str) -> String {
        format!(
            "Kind '{kind}': 'Inner' is a Telo.Import declared in the `with:` scope of 'main', which gives that scope its exported instances (`!ref Inner.<name>`, `resources.Inner.<name>`) and no kinds or functions. To use its kinds or functions, import that module under 'imports:'."
        )
    }

    /// A kind spelled through a scoped `Telo.Import` is worded by the scoped-import index — at a
    /// top-level declaration, an inline one at a step and a scope member alike — with no
    /// suggestion.
    #[test]
    fn words_a_kind_spelled_through_a_scoped_import() {
        let app = "kind: Telo.Application\nmetadata: { name: App }\n---\nkind: Inner.Thing\nmetadata: { name: thing }\n---\nkind: Telo.Sequence\nmetadata: { name: main }\nwith:\n  - kind: Telo.Import\n    metadata: { name: Inner }\n    source: ../inner\n  - kind: Inner.Member\n    metadata: { name: member }\nsteps:\n  - name: call\n    invoke: { kind: Inner.Step }\n";
        let found = findings(&[("/app/telo.yaml", app)], "UNDEFINED_KIND");
        let mut placed: Vec<(Option<String>, String)> = found.iter().map(|d| (d.data.as_ref().and_then(|data| data.path.clone()), d.message.clone())).collect();
        placed.sort();
        assert_eq!(
            placed,
            [
                (Some("kind".to_string()), scoped_kind_message("Inner.Thing")),
                (Some("steps[0].invoke.kind".to_string()), scoped_kind_message("Inner.Step")),
                (Some("with[1].kind".to_string()), scoped_kind_message("Inner.Member")),
            ]
        );
        assert!(found.iter().all(|d| d.data.as_ref().is_some_and(|data| data.suggested_kind.is_none() && data.fix.is_none())));
    }

    /// A `Telo.Import` written in a field that declares no scope is no scoped import: the kind
    /// spelled through its name earns the generic sentence.
    #[test]
    fn reads_an_import_outside_every_scope_field_as_no_scoped_import() {
        let app = "kind: Telo.Application\nmetadata: { name: App }\n---\nkind: Telo.Definition\nmetadata: { name: Holder }\nextends: Telo.Operation\nschema: { type: object, properties: { list: { type: array } } }\n---\nkind: Self.Holder\nmetadata: { name: main }\nlist:\n  - kind: Telo.Import\n    metadata: { name: Inner }\n    source: ../inner\n---\nkind: Inner.Thing\nmetadata: { name: thing }\n";
        assert_eq!(undefined_kinds(&[("/app/telo.yaml", app)]), [(Some("kind".to_string()), "No Telo.Definition found for kind 'Inner.Thing'.".to_string())]);
    }

    /// A holder whose kind's schema is synthesized along its chain (3d-16) has scope fields this
    /// analysis cannot read, so a kind whose alias one of them could name is left unjudged.
    #[test]
    fn leaves_a_kind_unjudged_where_a_holders_scope_fields_are_not_read() {
        let holder = "kind: Telo.KeyedTranslations\nmetadata: { name: Texts }\nkeys: {}\n---\nkind: Telo.Definition\nmetadata: { name: Child }\nextends: Self.Texts\n---\nkind: Self.Child\nmetadata: { name: child }\n";
        let app: &'static str =
            Box::leak(format!("kind: Telo.Application\nmetadata: {{ name: App }}\n---\n{holder}---\nkind: Inner.Thing\nmetadata: {{ name: thing }}\n").into_boxed_str());
        assert!(undefined_kinds(&[("/app/telo.yaml", app)]).is_empty());
        let plain = "kind: Telo.Application\nmetadata: { name: App }\n---\nkind: Inner.Thing\nmetadata: { name: thing }\n";
        assert_eq!(undefined_kinds(&[("/app/telo.yaml", plain)]).len(), 1);
    }

    /// A kind whose slot a named shape declares, and a resource writing an inline declaration of
    /// an undefined kind there.
    const SHAPED_SLOT: &str = "kind: Telo.Definition\nmetadata: { name: Router }\nextends: Telo.Operation\nschema: { type: object, properties: { handler: { $ref: 'telo://Self/Slot' } } }\n---\nkind: Telo.JsonSchema\nmetadata: { name: Slot }\nschema: { x-telo-ref: { kind: Telo.Operation, use: call } }\n---\nkind: Self.Router\nmetadata: { name: router }\nhandler: { kind: Nope.Thing }\n";

    fn nested_undefined(files: &[(&'static str, &'static str)]) -> Vec<Option<String>> {
        findings(files, "UNDEFINED_KIND").into_iter().map(|d| d.data.and_then(|data| data.path)).collect()
    }

    /// The baseline the silences below pin a verdict against: a slot a named shape declares is a
    /// site of the reach, and its inline declaration is judged where it is written.
    #[test]
    fn judges_an_inline_declaration_at_a_slot_a_named_shape_declares() {
        let app: &'static str = Box::leak(format!("kind: Telo.Application\nmetadata: {{ name: App }}\n---\n{SHAPED_SLOT}").into_boxed_str());
        assert_eq!(nested_undefined(&[("/app/telo.yaml", app)]), [Some("handler.kind".to_string())]);
    }

    /// Why the reach of the entry's declaration `name` is not read, if it is not.
    fn reach_unread(files: &[(&'static str, &'static str)], name: &str) -> Option<ReachUnread> {
        let loader = ManifestLoader::new(vec![Box::new(Files(files.iter().copied().collect()))]);
        let graph = load_graph(&loader, "/app/telo.yaml").expect("graph loads");
        let registered = register_loaded_graph(&graph);
        let registration = &registered.registration;
        let shapes = announced_shape_reader(&graph, registration, &registered.flattened);
        let reach = DefinitionReferenceReach::new(&registration.registry, &registration.aliases, &registration.aliases_by_module, &shapes);
        let declaration = entry_declarations(&graph).into_iter().find(|declaration| name_of(declaration.manifest) == Some(name)).expect("declared");
        reach.reference_sites(declaration.manifest, declaration.module).err()
    }

    /// Why the analyzed set of `/app/telo.yaml` skipped the entry's declaration `name` whole, if it
    /// did.
    fn holder_unread(files: &[(&'static str, &'static str)], name: &str) -> Option<HolderUnread> {
        let set = analyzed(files);
        set.holder_reach_of(root_named(&set, name))
    }

    /// A value at a slot holding an expression is judged only by Node's typed placeholders
    /// (3b-7b2): the declaration holding it is left whole, where the same value written as a literal
    /// is read as the inline declaration its value branch accepts.
    #[test]
    fn leaves_an_inline_declaration_whole_where_its_slot_value_holds_an_expression() {
        let weighted = |weight: &str| -> &'static str {
            Box::leak(
                format!("kind: Telo.Application\nmetadata: {{ name: App }}\n---\nkind: Telo.Definition\nmetadata: {{ name: Weighted }}\nextends: Telo.Operation\nschema:\n  type: object\n  properties:\n    target:\n      anyOf:\n        - x-telo-ref: {{ kind: Telo.Operation, use: call }}\n        - {{ type: object, required: [weight], properties: {{ kind: {{ type: string }}, weight: {{ type: number }} }} }}\n---\nkind: Self.Weighted\nmetadata: {{ name: w }}\ntarget: {{ kind: Nope.Tagged, weight: {weight} }}\n")
                    .into_boxed_str(),
            )
        };
        assert_eq!(nested_undefined(&[("/app/telo.yaml", weighted("1"))]), [Some("target.kind".to_string())]);
        assert!(nested_undefined(&[("/app/telo.yaml", weighted("!cel \"1\""))]).is_empty());
        assert_eq!(holder_unread(&[("/app/telo.yaml", weighted("!cel \"1\""))], "w"), Some(HolderUnread::StandIn));
    }

    /// A kind extending a keyed translations declaration has a synthesized schema not derived here
    /// (3d-16): its resource's reach is not read, so an inline declaration at its slot is left
    /// whole, where the same slot on a kind extending nothing is judged.
    #[test]
    fn leaves_an_inline_declaration_whole_where_the_kinds_chain_is_keyed_translations() {
        let child = |extends: &str| -> &'static str {
            Box::leak(
                format!("kind: Telo.Application\nmetadata: {{ name: App }}\n---\nkind: Telo.KeyedTranslations\nmetadata: {{ name: Texts }}\nkeys: {{}}\n---\nkind: Telo.Definition\nmetadata: {{ name: Child }}\nextends: Telo.Operation\n{extends}schema: {{ type: object, properties: {{ handler: {{ x-telo-ref: {{ kind: Telo.Operation, use: call }} }} }} }}\n---\nkind: Self.Child\nmetadata: {{ name: c }}\nhandler: {{ kind: Nope.UnderSynth }}\n")
                    .into_boxed_str(),
            )
        };
        assert_eq!(nested_undefined(&[("/app/telo.yaml", child(""))]), [Some("handler.kind".to_string())]);
        assert!(nested_undefined(&[("/app/telo.yaml", child("extends: Self.Texts\n"))]).is_empty());
        assert_eq!(reach_unread(&[("/app/telo.yaml", child("extends: Self.Texts\n"))], "c"), Some(ReachUnread::SynthesizedKind(Synthesized::KeyedTranslations)));
    }

    /// A slot whose value branch names a need type's id reaches a synthesized schema not derived
    /// here (3e-20): the slot's value is not judged, so the declaration holding it is left whole,
    /// where a branch naming a plain kind's id is judged.
    #[test]
    fn leaves_an_inline_declaration_whole_where_a_value_branch_reaches_a_need_type() {
        let routed = |branch: &str| -> &'static str {
            Box::leak(
                format!("kind: Telo.Application\nmetadata: {{ name: App }}\n---\nkind: Telo.NeedType\nmetadata: {{ name: Db }}\nfields: {{ url: {{ type: string }} }}\n---\nkind: Telo.Definition\nmetadata: {{ name: Plain }}\nextends: Telo.Type\nschema: {{ type: object, required: [url] }}\n---\nkind: Telo.Definition\nmetadata: {{ name: Router }}\nextends: Telo.Operation\nschema: {{ type: object, properties: {{ handler: {{ anyOf: [{{ x-telo-ref: {{ kind: Telo.Operation, use: call }} }}, {{ $ref: 'telo://Self/{branch}' }}] }} }} }}\n---\nkind: Self.Router\nmetadata: {{ name: router }}\nhandler: {{ kind: Nope.Thing }}\n")
                    .into_boxed_str(),
            )
        };
        assert_eq!(nested_undefined(&[("/app/telo.yaml", routed("Plain"))]), [Some("handler.kind".to_string())]);
        assert!(nested_undefined(&[("/app/telo.yaml", routed("Db"))]).is_empty());
        assert_eq!(holder_unread(&[("/app/telo.yaml", routed("Db"))], "router"), Some(HolderUnread::ValueBranch(Synthesized::NeedType)));
    }

    /// A legacy `{ kind, name }` reference whose kind's schema is synthesized cannot be told from
    /// an inline declaration here (3d-16): the declaration holding it is left whole, where one
    /// naming a plain kind is marked as the reference it is and the inline beside it judged.
    #[test]
    fn leaves_a_declaration_whole_where_a_legacy_reference_names_a_synthesized_kind() {
        let router = |named: &str| -> &'static str {
            Box::leak(
                format!("kind: Telo.Application\nmetadata: {{ name: App }}\n---\nkind: Telo.KeyedTranslations\nmetadata: {{ name: Texts }}\nkeys: {{}}\n---\nkind: Telo.Definition\nmetadata: {{ name: Plain }}\nextends: Telo.Operation\n---\nkind: Telo.Definition\nmetadata: {{ name: Router }}\nextends: Telo.Operation\nschema: {{ type: object, properties: {{ handler: {{ x-telo-ref: {{ kind: Telo.Operation, use: call }} }}, other: {{ x-telo-ref: {{ kind: Telo.Operation, use: call }} }} }} }}\n---\nkind: Self.Router\nmetadata: {{ name: router }}\nhandler: {{ kind: Self.{named}, name: x }}\nother: {{ kind: Nope.Thing }}\n")
                    .into_boxed_str(),
            )
        };
        assert_eq!(nested_undefined(&[("/app/telo.yaml", router("Plain"))]), [Some("other.kind".to_string())]);
        assert!(nested_undefined(&[("/app/telo.yaml", router("Texts"))]).is_empty());
    }

    /// A library shape with `extends` is read as Node reads it: the reach through the entry's
    /// shape is read, and the inline declaration behind it judged.
    #[test]
    fn judges_an_inline_declaration_behind_a_shape_when_a_library_shape_extends() {
        let app: &'static str =
            Box::leak(format!("kind: Telo.Application\nmetadata: {{ name: App }}\nimports: {{ Lib: ../lib }}\n---\n{SHAPED_SLOT}").into_boxed_str());
        assert_eq!(nested_undefined(&[("/app/telo.yaml", app), ("/lib/telo.yaml", EXTENDING_LIBRARY)]), [Some("handler.kind".to_string())]);
    }

    /// An entry module writing a choice is not read (3e-19): no declaration of it is extracted.
    #[test]
    fn leaves_an_inline_declaration_behind_a_shape_whole_when_the_entry_writes_a_choice() {
        let app: &'static str = Box::leak(
            format!("kind: Telo.Application\nmetadata: {{ name: App }}\n---\n{SHAPED_SLOT}---\nkind: Telo.Sequence\nmetadata: {{ name: main }}\nsteps: !if {{ if: true, then: [], else: [] }}\n")
                .into_boxed_str(),
        );
        assert!(nested_undefined(&[("/app/telo.yaml", app)]).is_empty());
    }

    /// A keyed translations kind's synthesized schema is not derived (3d-16): a slot reached
    /// through it is not read, so the declaration holding it is left whole.
    #[test]
    fn leaves_an_inline_declaration_behind_a_keyed_translations_schema_whole() {
        let app = "kind: Telo.Application\nmetadata: { name: App }\n---\nkind: Telo.KeyedTranslations\nmetadata: { name: Texts }\nkeys: {}\n---\nkind: Telo.Definition\nmetadata: { name: Router }\nextends: Telo.Operation\nschema: { type: object, properties: { texts: { $ref: 'telo://Self/Texts' }, handler: { x-telo-ref: { kind: Telo.Operation, use: call } } } }\n---\nkind: Self.Router\nmetadata: { name: router }\ntexts: {}\nhandler: { kind: Nope.Thing }\n";
        assert!(nested_undefined(&[("/app/telo.yaml", app)]).is_empty());
    }

    const CYCLING_SHAPES: &str = "kind: Telo.JsonSchema\nmetadata: { name: Left }\nschema: { anyOf: [{ $ref: 'telo://Self/Right' }] }\n---\nkind: Telo.JsonSchema\nmetadata: { name: Right }\nschema: { allOf: [{ $ref: 'telo://Self/Left' }] }\n";
    const WIDGET: &str = "kind: Telo.Definition\nmetadata: { name: Widget }\nextends: Telo.Operation\nschema: { type: object, properties: { value: { $ref: 'telo://Self/Left' } } }\n";

    fn in_place_cycles(files: &[(&'static str, &'static str)]) -> Vec<String> {
        messages(files, "SCHEMA_IN_PLACE_CYCLE")
    }

    /// The cycle the baseline reports, so the silences below pin a verdict that would report.
    #[test]
    fn reports_an_in_place_cycle_through_the_entrys_shapes() {
        let app = format!("kind: Telo.Application\nmetadata: {{ name: App }}\n---\n{WIDGET}---\n{CYCLING_SHAPES}");
        let app: &'static str = Box::leak(app.into_boxed_str());
        assert_eq!(in_place_cycles(&[("/app/telo.yaml", app)]).len(), 1);
    }

    /// A library shape with `extends` leaves the entry's shapes read: their cycle is reported.
    #[test]
    fn reports_an_in_place_cycle_when_a_library_shape_extends() {
        let app = format!("kind: Telo.Application\nmetadata: {{ name: App }}\nimports: {{ Lib: ../lib }}\n---\n{WIDGET}---\n{CYCLING_SHAPES}");
        let app: &'static str = Box::leak(app.into_boxed_str());
        assert_eq!(in_place_cycles(&[("/app/telo.yaml", app), ("/lib/telo.yaml", EXTENDING_LIBRARY)]).len(), 1);
    }

    /// An entry module writing a choice is not read (3e-19): the libraries' shapes are not read
    /// either, so a library's cycle is not reported.
    #[test]
    fn stays_silent_when_the_entry_writes_a_choice() {
        let app = "kind: Telo.Application\nmetadata: { name: App }\nimports: { Lib: ../lib }\n---\nkind: Telo.Sequence\nmetadata: { name: main }\nsteps: !if { if: true, then: [], else: [] }\n";
        let lib = "kind: Telo.Library\nmetadata: { name: Lib }\n---\nkind: Telo.JsonSchema\nmetadata: { name: Loop }\nschema: { oneOf: [{ $ref: 'telo://Self/Loop' }] }\n";
        assert!(in_place_cycles(&[("/app/telo.yaml", app), ("/lib/telo.yaml", lib)]).is_empty());
        let plain = "kind: Telo.Application\nmetadata: { name: App }\nimports: { Lib: ../lib }\n";
        assert_eq!(in_place_cycles(&[("/app/telo.yaml", plain), ("/lib/telo.yaml", lib)]).len(), 1);
    }

    /// The kind stages read the named shapes of the analyzed set: a shape extracted from an inline
    /// declaration is one a kind may reference, and its own cycle is reported where it is written.
    #[test]
    fn reads_a_named_shape_extracted_from_an_inline_declaration() {
        let app = "kind: Telo.Application\nmetadata: { name: App }\n---\nkind: Telo.Definition\nmetadata: { name: Holder }\nextends: Telo.Operation\nschema: { type: object, properties: { shape: { x-telo-ref: { kind: Telo.JsonSchema, use: schema } } } }\n---\nkind: Telo.Definition\nmetadata: { name: Uses }\nextends: Telo.Operation\nschema: { type: object, properties: { a: { $ref: 'telo://Self/h_shape' } } }\n---\nkind: Self.Holder\nmetadata: { name: h }\nshape: { kind: Telo.JsonSchema, schema: { oneOf: [{ $ref: 'telo://Self/h_shape' }] } }\n";
        assert!(messages(&[("/app/telo.yaml", app)], "SCHEMA_COMPILE_ERROR").is_empty());
        let cycles = findings(&[("/app/telo.yaml", app)], "SCHEMA_IN_PLACE_CYCLE");
        let [cycle] = cycles.as_slice() else { panic!("{cycles:?}") };
        let data = cycle.data.as_ref().unwrap();
        assert_eq!(
            (data.resource.as_ref().map(|r| (r.kind.as_str(), r.name.as_str())), data.file_path.as_deref(), data.path.as_deref()),
            (Some(("Self.Holder", "h")), Some("/app/telo.yaml"), Some("shape.schema"))
        );
    }

    const INVALID_KIND: &str ="kind: Telo.Definition\nmetadata: { name: Invalid }\nextends: Telo.Operation\nschema: { type: object, properties: { count: { type: 5 } } }\n";
    const EXTENDING_LIBRARY: &str = "kind: Telo.Library\nmetadata: { name: Lib }\n---\nkind: Telo.JsonSchema\nmetadata: { name: Base }\nschema: { type: object }\n---\nkind: Telo.JsonSchema\nmetadata: { name: Child }\nextends: Base\nschema: { type: object }\n";

    /// A library shape with `extends` leaves a kind's schema judged: its compile error is reported.
    #[test]
    fn judges_schema_compile_errors_when_a_library_shape_extends() {
        let app: &'static str =
            Box::leak(format!("kind: Telo.Application\nmetadata: {{ name: App }}\nimports: {{ Lib: ../lib }}\n---\n{INVALID_KIND}").into_boxed_str());
        assert_eq!(messages(&[("/app/telo.yaml", app), ("/lib/telo.yaml", EXTENDING_LIBRARY)], "SCHEMA_COMPILE_ERROR").len(), 1);
    }

    /// An entry module writing a choice is not read (3e-19): no compile verdict is made.
    #[test]
    fn leaves_schema_compile_errors_unjudged_when_the_entry_writes_a_choice() {
        let app: &'static str = Box::leak(
            format!("kind: Telo.Application\nmetadata: {{ name: App }}\n---\n{INVALID_KIND}---\nkind: Telo.Sequence\nmetadata: {{ name: main }}\nsteps: !if {{ if: true, then: [], else: [] }}\n")
                .into_boxed_str(),
        );
        assert!(messages(&[("/app/telo.yaml", app)], "SCHEMA_COMPILE_ERROR").is_empty());
    }

    /// A keyed translations kind's schema is not derived (3d-16): a kind schema referencing its id
    /// is not judged, where Node compiles it against the synthesized schema.
    #[test]
    fn leaves_a_schema_reaching_a_keyed_translations_kind_unjudged() {
        let app = "kind: Telo.Application\nmetadata: { name: App }\n---\nkind: Telo.KeyedTranslations\nmetadata: { name: Texts }\nkeys: {}\n---\nkind: Telo.Definition\nmetadata: { name: Holder }\nextends: Telo.Operation\nschema: { type: object, properties: { texts: { $ref: 'telo://Self/Texts' } } }\n";
        assert!(messages(&[("/app/telo.yaml", app)], "SCHEMA_COMPILE_ERROR").is_empty());
    }

    /// A library shape with `extends` leaves the named shapes registered: a collision is reported.
    #[test]
    fn judges_a_duplicate_schema_id_when_a_library_shape_extends() {
        let app = "kind: Telo.Application\nmetadata: { name: App }\nimports: { Lib: ../lib }\n---\nkind: Telo.Definition\nmetadata: { name: Shape }\nextends: Telo.Operation\nschema: { type: object }\n---\nkind: Telo.JsonSchema\nmetadata: { name: Shape }\nschema: { type: string }\n";
        assert_eq!(messages(&[("/app/telo.yaml", app), ("/lib/telo.yaml", EXTENDING_LIBRARY)], "DUPLICATE_SCHEMA_ID").len(), 1);
    }

    /// A library shape writing a choice is read per configuration of its importer (3e-19): a pair
    /// reaching it is not judged, while one beside it still is.
    #[test]
    fn leaves_a_pair_through_a_library_shape_writing_a_choice_unjudged() {
        let app = "kind: Telo.Application\nmetadata: { name: App }\nimports: { Lib: { source: ../lib, variables: { whole: true } } }\n---\nkind: Telo.Definition\nmetadata: { name: Priced }\nextends: Telo.Operation\nschema: { type: object, properties: { price: { $ref: 'telo://Lib/Price' }, tag: { $ref: 'telo://Lib/Tag#/properties/absent' } } }\n";
        let lib = "kind: Telo.Library\nmetadata: { name: Lib }\nvariables: { whole: { type: boolean } }\nexports: { resources: [Price, Tag] }\n---\nkind: Telo.JsonSchema\nmetadata: { name: Price }\nschema:\n  type: object\n  properties:\n    amount: !if { if: !cel 'variables.whole', then: { type: integer }, else: { type: string } }\n---\nkind: Telo.JsonSchema\nmetadata: { name: Tag }\nschema: { type: object }\n";
        assert_eq!(
            messages(&[("/app/telo.yaml", app), ("/lib/telo.yaml", lib)], "SCHEMA_COMPILE_ERROR"),
            ["Telo.Definition/Priced: definition schema failed to compile: can't resolve reference telo:Lib/Tag#/properties/absent from id #"]
        );
    }

    /// An entry module writing a choice is not read (3e-19): no named shape registers, so no
    /// collision is judged.
    #[test]
    fn leaves_a_duplicate_schema_id_unjudged_when_the_entry_writes_a_choice() {
        let app = "kind: Telo.Application\nmetadata: { name: App }\n---\nkind: Telo.Definition\nmetadata: { name: Shape }\nextends: Telo.Operation\nschema: { type: object }\n---\nkind: Telo.JsonSchema\nmetadata: { name: Shape }\nschema: { type: string }\n---\nkind: Telo.Sequence\nmetadata: { name: main }\nsteps: !if { if: true, then: [], else: [] }\n";
        assert!(messages(&[("/app/telo.yaml", app)], "DUPLICATE_SCHEMA_ID").is_empty());
    }

    /// A keyed translations kind's id is not read (3d-16), that id alone: a shape referring to it
    /// still has its own cycle judged.
    #[test]
    fn judges_the_shapes_beside_a_keyed_translations_id() {
        let app = "kind: Telo.Application\nmetadata: { name: App }\n---\nkind: Telo.KeyedTranslations\nmetadata: { name: Texts }\nkeys: {}\n---\nkind: Telo.JsonSchema\nmetadata: { name: Left }\nschema: { anyOf: [{ $ref: 'telo://Self/Texts' }, { $ref: 'telo://Self/Right' }] }\n---\nkind: Telo.JsonSchema\nmetadata: { name: Right }\nschema: { allOf: [{ $ref: 'telo://Self/Left' }] }\n";
        assert_eq!(in_place_cycles(&[("/app/telo.yaml", app)]).len(), 1);
    }

    const PRICED_KIND: &str = "kind: Telo.Definition\nmetadata: { name: Priced }\nextends: Telo.Operation\nschema: { type: object, properties: { price: { $ref: 'telo://Lib/Price' } } }\n";

    /// A library shape whose only choice is at `extends:` writes a choice in its declaration
    /// (3e-19): its id is not read, and nothing reaching it is judged.
    #[test]
    fn leaves_a_library_shape_writing_a_choice_at_extends_unread() {
        let app: &'static str =
            Box::leak(format!("kind: Telo.Application\nmetadata: {{ name: App }}\nimports: {{ Lib: ../lib }}\n---\n{PRICED_KIND}").into_boxed_str());
        let lib = "kind: Telo.Library\nmetadata: { name: Lib }\nvariables: { wide: { type: boolean } }\nexports: { resources: [Price] }\n---\nkind: Telo.JsonSchema\nmetadata: { name: Base }\nschema: { type: object }\n---\nkind: Telo.JsonSchema\nmetadata: { name: Price }\nextends: !if { if: !cel 'variables.wide', then: Base, else: null }\nschema: { type: object }\n";
        let files = [("/app/telo.yaml", app), ("/lib/telo.yaml", lib)];
        let loader = ManifestLoader::new(vec![Box::new(Files(files.iter().copied().collect()))]);
        let graph = load_graph(&loader, "/app/telo.yaml").expect("graph loads");
        let registered = register_loaded_graph(&graph);
        let registration = &registered.registration;
        let scope = ConfiguredShapeScope {
            defs: &registration.registry,
            aliases: &registration.aliases,
            aliases_by_module: &registration.aliases_by_module,
            root_modules: &registration.root_modules,
        };
        assert!(library_named_shapes(&graph, &scope).expansion_ids.contains("telo:Lib/Price"));
        assert!(messages(&files, "SCHEMA_COMPILE_ERROR").is_empty());
    }

    /// A library whose shape identity a choice writes declares nothing this analysis can deny
    /// (3e-19): a reference to a shape only its choice declares is not judged, where one to a
    /// library declaring no such shape is a missing reference.
    #[test]
    fn leaves_every_id_of_a_library_choosing_its_shapes_unread() {
        let app: &'static str =
            Box::leak(format!("kind: Telo.Application\nmetadata: {{ name: App }}\nimports: {{ Lib: ../lib }}\n---\n{PRICED_KIND}").into_boxed_str());
        let chosen = "kind: Telo.Library\nmetadata: { name: Lib }\nvariables: { whole: { type: boolean } }\nexports: { resources: [Price] }\n---\n!if\nmetadata: { name: Price }\nif: !cel 'variables.whole'\nthen: { kind: Telo.JsonSchema, schema: { type: object } }\n";
        assert!(messages(&[("/app/telo.yaml", app), ("/lib/telo.yaml", chosen)], "SCHEMA_COMPILE_ERROR").is_empty());
        let empty = "kind: Telo.Library\nmetadata: { name: Lib }\n";
        assert_eq!(messages(&[("/app/telo.yaml", app), ("/lib/telo.yaml", empty)], "SCHEMA_COMPILE_ERROR").len(), 1);
    }

    /// The analyzed set of `/app/telo.yaml`.
    fn analyzed(files: &[(&'static str, &'static str)]) -> AnalyzedSet {
        let loader = ManifestLoader::new(vec![Box::new(Files(files.iter().copied().collect()))]);
        let graph = load_graph(&loader, "/app/telo.yaml").expect("graph loads");
        let registered = register_loaded_graph(&graph);
        let registration = &registered.registration;
        let announced = announced_shape_reader(&graph, registration, &registered.flattened);
        let reach = DefinitionReferenceReach::new(&registration.registry, &registration.aliases, &registration.aliases_by_module, &announced);
        analyzed_set(&graph, registration, &reach, &registered.flattened).expect("an analyzed set")
    }

    fn root_named<'s>(set: &'s AnalyzedSet, name: &str) -> &'s Value {
        set.roots.iter().find(|root| name_of(root) == Some(name)).expect("declared")
    }

    const STORE_LIBRARY: &str = "kind: Telo.Library\nmetadata: { name: Store }\nvariables: { region: { type: string } }\nexports: { resources: [store] }\n---\nkind: Telo.Definition\nmetadata: { name: Memory }\nextends: Telo.Operation\nschema: { type: object, properties: { handler: { x-telo-ref: { kind: Telo.Operation, use: call } } } }\n---\nkind: Self.Memory\nmetadata: { name: store }\nhandler: { kind: Telo.Value, value: 1 }\n";

    /// Phase 2.5 reads an aliased name through the import's forwarded export and leaves a name
    /// nothing declares as written.
    #[test]
    fn resolves_an_aliased_reference_to_the_export_its_import_forwards() {
        let app = "kind: Telo.Application\nmetadata: { name: App }\nimports: { Lib: ../lib }\n---\nkind: Telo.Sequence\nmetadata: { name: main }\nsteps:\n  - { name: call, invoke: !ref Lib.store }\n  - { name: miss, invoke: !ref Lib.absent }\n";
        let set = analyzed(&[("/app/telo.yaml", app), ("/lib/telo.yaml", STORE_LIBRARY)]);
        let steps = &root_named(&set, "main")["steps"];
        assert_eq!(steps[0]["invoke"], serde_json::json!({ "__ref": true, "kind": "Store.Memory", "name": "store", "alias": "Lib", "indexes": [] }));
        assert_eq!(steps[1]["invoke"]["source"], "Lib.absent");
        assert!(set.unread_references.is_empty());
    }

    /// An inline declaration extracted from a library's forwarded export is that library's code:
    /// it carries the export's provenance.
    #[test]
    fn stamps_an_extraction_from_a_forwarded_export_as_the_librarys() {
        let app = "kind: Telo.Application\nmetadata: { name: App }\nimports: { Lib: ../lib }\n";
        let set = analyzed(&[("/app/telo.yaml", app), ("/lib/telo.yaml", STORE_LIBRARY)]);
        let extracted = root_named(&set, "store_handler");
        let metadata = &extracted["metadata"];
        assert_eq!((metadata["module"].as_str(), metadata["forwardedInternal"].as_bool()), (Some("Store"), Some(true)));
        assert_eq!(metadata["moduleGlobals"]["variables"], serde_json::json!({ "region": { "type": "string" } }));
        assert_eq!(root_named(&set, "store")["handler"]["name"], "store_handler");
    }

    /// What the plain shape reader of `/app/telo.yaml`'s analysis says of `id` when it does not
    /// read it.
    fn plain_unread(files: &[(&'static str, &'static str)], id: &str) -> Option<Unread> {
        let loader = ManifestLoader::new(vec![Box::new(Files(files.iter().copied().collect()))]);
        let graph = load_graph(&loader, "/app/telo.yaml").expect("graph loads");
        let registered = register_loaded_graph(&graph);
        let registration = &registered.registration;
        let announced = announced_shape_reader(&graph, registration, &registered.flattened);
        let reach = DefinitionReferenceReach::new(&registration.registry, &registration.aliases, &registration.aliases_by_module, &announced);
        let analyzed = analyzed_set(&graph, registration, &reach, &registered.flattened);
        match plain_shape_reader(&graph, registration, analyzed.as_ref()).answer(id) {
            ShapeAnswer::NotRead(why) => Some(why),
            ShapeAnswer::Present(_) | ShapeAnswer::Absent => None,
        }
    }

    /// An application whose `holder`, a `Self.<holder_kind>` declaring `holder_fields`, holds the
    /// shape `Amount` in its `with:` scope, and a kind `Priced` reaching into it at a pointer that
    /// names nothing.
    fn amount_held(prelude: &str, imports: &str, holder_kind: &str, holder_fields: &str) -> &'static str {
        Box::leak(
            format!(
                "kind: Telo.Application\nmetadata: {{ name: App }}\n{imports}---\n{prelude}kind: Self.{holder_kind}\nmetadata: {{ name: holder }}\nwith:\n  - kind: Telo.JsonSchema\n    metadata: {{ name: Amount }}\n    schema: {{ type: object, properties: {{ currency: {{ type: string }} }} }}\n{holder_fields}---\nkind: Telo.Definition\nmetadata: {{ name: Priced }}\nextends: Telo.Operation\nschema: {{ type: object, properties: {{ amount: {{ $ref: 'telo:App/Amount' }}, absent: {{ $ref: 'telo:App/Amount#/properties/absent' }} }} }}\n"
            )
            .into_boxed_str(),
        )
    }

    const AMOUNT_ABSENT: &str = "Telo.Definition/Priced: definition schema failed to compile: can't resolve reference telo:App/Amount#/properties/absent from id #";

    /// A kind `Weighed`, and `Holder`: a `with:` scope beside a slot whose value branch takes a
    /// literal `weight`.
    const WEIGHED_HOLDER: &str = "kind: Telo.Definition\nmetadata: { name: Weighed }\nextends: Telo.Operation\nschema: { type: object, properties: { weight: { type: number, x-telo-eval: compile } } }\n---\nkind: Telo.Definition\nmetadata: { name: Holder }\nextends: Telo.Operation\nschema:\n  type: object\n  properties:\n    with: { type: array, x-telo-scope: /target, items: { type: object } }\n    target:\n      anyOf:\n        - x-telo-ref: { kind: Telo.Operation, use: call }\n        - { type: object, required: [weight], properties: { kind: { type: string }, weight: { type: number } } }\n---\n";

    /// A holder whose slot value holds an expression still has its `with:` scope members
    /// collected: the value is extraction's to judge, not the reach's.
    #[test]
    fn collects_the_scope_members_of_a_holder_whose_slot_value_holds_an_expression() {
        let app = amount_held(WEIGHED_HOLDER, "", "Holder", "target: { kind: Self.Weighed, weight: !cel \"1\" }\n");
        let set = analyzed(&[("/app/telo.yaml", app)]);
        let members: Vec<Option<&str>> = set.members.iter().filter_map(|member| crate::normalize_inline_resources::value_at(&set.roots, &member.at)).map(name_of).collect();
        assert_eq!(members, [Some("Amount")]);
    }

    /// A shape a holder's scope declares is read whether the holder's slot value holds an
    /// expression or a literal, so a kind reaching into it at a pointer naming nothing is refused,
    /// as Node refuses it.
    #[test]
    fn judges_a_shape_a_holder_with_an_unread_slot_value_declares() {
        let skipped = amount_held(WEIGHED_HOLDER, "", "Holder", "target: { kind: Self.Weighed, weight: !cel \"1\" }\n");
        assert_eq!(messages(&[("/app/telo.yaml", skipped)], "SCHEMA_COMPILE_ERROR"), [AMOUNT_ABSENT]);
        let judged = amount_held(WEIGHED_HOLDER, "", "Holder", "target: { kind: Self.Weighed, weight: 1 }\n");
        assert_eq!(messages(&[("/app/telo.yaml", judged)], "SCHEMA_COMPILE_ERROR"), [AMOUNT_ABSENT]);
    }

    /// A holder whose kind extends a keyed translations declaration is skipped whole (3d-16): a
    /// shape its scope declares is not read.
    #[test]
    fn leaves_a_shape_a_holder_of_a_keyed_translations_kind_declares_unread() {
        let prelude = "kind: Telo.KeyedTranslations\nmetadata: { name: Texts }\nkeys: {}\n---\nkind: Telo.Definition\nmetadata: { name: Child }\nextends: Self.Texts\nschema: { type: object, properties: { with: { type: array, x-telo-scope: /handler, items: { type: object } }, handler: { x-telo-ref: { kind: Telo.Operation, use: call } } } }\n---\n";
        let app = amount_held(prelude, "", "Child", "");
        assert!(messages(&[("/app/telo.yaml", app)], "SCHEMA_COMPILE_ERROR").is_empty());
        assert_eq!(
            plain_unread(&[("/app/telo.yaml", app)], "telo:App/Amount"),
            Some(Unread::HolderReach(Box::new(HolderUnread::Reach(ReachUnread::SynthesizedKind(Synthesized::KeyedTranslations)))))
        );
    }

    /// A holder whose slot's value branch reaches a need type is left whole by extraction (3e-20),
    /// yet a shape its scope declares is read, as Node reads it.
    #[test]
    fn judges_a_shape_a_holder_reaching_a_need_type_declares() {
        let prelude = "kind: Telo.NeedType\nmetadata: { name: Db }\nfields: { url: { type: string } }\n---\nkind: Telo.Definition\nmetadata: { name: Router }\nextends: Telo.Operation\nschema: { type: object, properties: { with: { type: array, x-telo-scope: /handler, items: { type: object } }, handler: { anyOf: [{ x-telo-ref: { kind: Telo.Operation, use: call } }, { $ref: 'telo://Self/Db' }] } } }\n---\n";
        let app = amount_held(prelude, "", "Router", "handler: { kind: Nope.Thing }\n");
        assert_eq!(messages(&[("/app/telo.yaml", app)], "SCHEMA_COMPILE_ERROR"), [AMOUNT_ABSENT]);
    }

    /// A holder whose kind reaches a library shape writing a choice is skipped whole (3e-19): a
    /// shape its scope declares is not read.
    #[test]
    fn leaves_a_shape_a_holder_reaching_an_unread_shape_declares_unread() {
        let prelude = "kind: Telo.Definition\nmetadata: { name: Billed }\nextends: Telo.Operation\nschema: { type: object, properties: { with: { type: array, x-telo-scope: /handler, items: { type: object } }, price: { $ref: 'telo://Lib/Price' }, handler: { x-telo-ref: { kind: Telo.Operation, use: call } } } }\n---\n";
        let app = amount_held(prelude, "imports: { Lib: { source: ../lib, variables: { whole: true } } }\n", "Billed", "price: {}\n");
        let lib = "kind: Telo.Library\nmetadata: { name: Lib }\nvariables: { whole: { type: boolean } }\nexports: { resources: [Price] }\n---\nkind: Telo.JsonSchema\nmetadata: { name: Price }\nschema:\n  type: object\n  properties:\n    amount: !if { if: !cel 'variables.whole', then: { type: integer }, else: { type: string } }\n";
        let files = [("/app/telo.yaml", app), ("/lib/telo.yaml", lib)];
        assert!(messages(&files, "SCHEMA_COMPILE_ERROR").is_empty());
        assert_eq!(plain_unread(&files, "telo:App/Amount"), Some(Unread::HolderReach(Box::new(HolderUnread::Reach(ReachUnread::Shape(Unread::LibraryExpansion))))));
    }

    /// Beside a skipped holder of the entry module, the kind `Priced` writing `references`.
    fn beside_a_skipped_holder(references: &str) -> [(&'static str, &'static str); 2] {
        let app = Box::leak(
            format!(
                "kind: Telo.Application\nmetadata: {{ name: App }}\nimports: {{ Lib: ../lib }}\n---\n{WEIGHED_HOLDER}kind: Self.Holder\nmetadata: {{ name: holder }}\ntarget: {{ kind: Self.Weighed, weight: !cel \"1\" }}\n---\nkind: Telo.JsonSchema\nmetadata: {{ name: Other }}\nschema: {{ type: object }}\n---\nkind: Telo.Definition\nmetadata: {{ name: Priced }}\nextends: Telo.Operation\nschema: {{ type: object, properties: {{ {references} }} }}\n"
            )
            .into_boxed_str(),
        );
        [("/app/telo.yaml", app), ("/lib/telo.yaml", "kind: Telo.Library\nmetadata: { name: Lib }\n")]
    }

    /// A holder skipped in the entry module leaves another module's ids read: a reference to a
    /// shape the library does not declare is still refused.
    #[test]
    fn judges_a_reference_into_another_module_beside_a_skipped_holder() {
        assert_eq!(
            messages(&beside_a_skipped_holder("price: { $ref: 'telo://Lib/Price' }"), "SCHEMA_COMPILE_ERROR"),
            ["Telo.Definition/Priced: definition schema failed to compile: can't resolve reference telo:Lib/Price from id #"]
        );
    }

    /// A holder skipped in the entry module leaves the ids the reader holds read: a pointer into a
    /// shape the module declares, naming nothing, is still refused.
    #[test]
    fn judges_a_shape_the_reader_holds_beside_a_skipped_holder() {
        assert_eq!(
            messages(&beside_a_skipped_holder("other: { $ref: 'telo://Self/Other#/properties/absent' }"), "SCHEMA_COMPILE_ERROR"),
            ["Telo.Definition/Priced: definition schema failed to compile: can't resolve reference telo:App/Other#/properties/absent from id #"]
        );
    }

    /// A scoped `Telo.Import` inside a declaration Node extracts from a skipped holder is not
    /// indexed here, so a kind its alias could name is not judged; extracted, it words the kind.
    #[test]
    fn leaves_a_kind_unjudged_where_a_skipped_holder_may_hold_its_scoped_import() {
        let app = |weight: &str| -> &'static str {
            Box::leak(
                format!("kind: Telo.Application\nmetadata: {{ name: App }}\n---\nkind: Telo.Definition\nmetadata: {{ name: Holder }}\nextends: Telo.Operation\nschema:\n  type: object\n  properties:\n    target:\n      anyOf:\n        - x-telo-ref: {{ kind: Telo.Operation, use: call }}\n        - {{ type: object, required: [weight], additionalProperties: false, properties: {{ kind: {{ type: string }}, weight: {{ type: number }} }} }}\n---\nkind: Self.Holder\nmetadata: {{ name: holder }}\ntarget:\n  kind: Telo.Sequence\n  weight: {weight}\n  with:\n    - kind: Telo.Import\n      metadata: {{ name: Lib }}\n      source: ../lib\n  steps: []\n---\nkind: Lib.Thing\nmetadata: {{ name: thing }}\n")
                    .into_boxed_str(),
            )
        };
        assert!(undefined_kinds(&[("/app/telo.yaml", app("!cel \"1\""))]).is_empty());
        assert_eq!(
            undefined_kinds(&[("/app/telo.yaml", app("1"))]),
            [(Some("kind".to_string()), "Kind 'Lib.Thing': 'Lib' is a Telo.Import declared in the `with:` scope of 'holder_target', which gives that scope its exported instances (`!ref Lib.<name>`, `resources.Lib.<name>`) and no kinds or functions. To use its kinds or functions, import that module under 'imports:'.".to_string())]
        );
    }

    /// What a `use: call` slot's call passes is read through the named shapes of the analyzed
    /// set: a member key a scope member's closed contract does not declare is refused.
    #[test]
    fn refuses_a_passes_member_a_scope_member_contract_lacks() {
        let app = "kind: Telo.Application\nmetadata: { name: Passes }\n---\nkind: Telo.Definition\nmetadata: { name: Knob }\nextends: Telo.Type\ninputType: !ref KnobInputs\nschema: { type: object, additionalProperties: false }\n---\nkind: Telo.Definition\nmetadata: { name: Dial }\nextends: Telo.Type\ninputType: !ref KnobInputs\nschema:\n  type: object\n  additionalProperties: false\n  properties:\n    knob: { x-telo-ref: { kind: Self.Knob, use: call, passes: { shape: { inputs: /shape }, shpae: { inputs: /shape } } } }\n---\nkind: Telo.Sequence\nmetadata: { name: main }\nwith:\n  - kind: Telo.JsonSchema\n    metadata: { name: KnobInputs }\n    schema: { type: object, additionalProperties: false, properties: { shape: { type: object } } }\nsteps: []\n";
        assert_eq!(
            messages(&[("/app/telo.yaml", app)], "X_TELO_REF_INVALID_PASSES"),
            ["Telo.Definition 'Dial': x-telo-ref at 'schema.properties.knob' declares 'passes.shpae: { inputs: /shape }', but 'Passes.Knob' takes a closed input contract declaring no member 'shpae'."]
        );
    }

    /// A module input's default is held to a named shape of the analyzed set its entry references.
    #[test]
    fn refuses_a_default_a_scope_member_shape_refuses() {
        let app = "kind: Telo.Application\nmetadata: { name: App }\nvariables:\n  amount: { env: AMOUNT, type: object, $ref: 'telo://Self/Amount', default: { currency: 5 } }\n---\nkind: Telo.Sequence\nmetadata: { name: main }\nwith:\n  - kind: Telo.JsonSchema\n    metadata: { name: Amount }\n    schema: { type: object, properties: { currency: { type: string } } }\nsteps: []\n";
        assert_eq!(
            messages(&[("/app/telo.yaml", app)], "DEFAULT_INVALID"),
            ["Telo.Application/App: the default of variables.amount /currency must be string. A default is the value the input holds when nothing supplies one, so it must satisfy the input's own declaration."]
        );
    }
}
