//! The static analysis of a loaded graph, mirroring the passes of
//! `../../nodejs/src/analyzer.ts` this analyzer has: the declared runtime requirements of the
//! entry's module documents and of every library its imports reach (`validate_requires`), the
//! graph's registration (`graph_registration`, once per analysed root) with an alias repeated in
//! one module scope, a name two of the entry library's `reexport: true` imports both bring, and
//! the role roster over every kind document it registers — an `extends:` no module kind may
//! name, a chain reaching no role (a dependency's reported at the entry's import reaching it), the entry module's reference forms
//! (`validate_reference_forms`), read over its flattened documents through the shapes announced, its
//! own name, and a plain
//! string left holding `${{` — the entry's own, and an imported library's at the entry's import
//! reaching it, and the module documents' own blocks (`native:`, `sources:`, a library's
//! `variables:` / `exports:`, the placement of file embeds, `reexport` on an Application's
//! import), and the schemas a module input, a kind document or a named shape declares that
//! recurse in place, or whose local references name nothing (a dependency's at the entry's
//! import), each pass wrapped in its family as Node's `analyzeConfiguration` wraps it, and
//! what each declaration of the analyzed set (`assemble_analyzed_set`: the entry module's
//! top-level declarations, the inline ones Phase 2 extracts and the scope members) says by its
//! `kind:` — Node's `declarationKindFindings` — with a named type colliding with a kind's schema
//! id, what the schema of its kind refuses in
//! each of them and in a dependency's kind documents (`own_checks::own_schema_checks`), the inline
//! declarations extraction leaves in place at a step or a slot (`validate_nested_inline`), what
//! stands at each reference slot, scope entry and step `invoke:` of the set's own declarations
//! (`validate_references`), a name read out of its scope's reach (`validate_scope_reach`), what
//! each reference to a named shape names (`named_shape_references`), a kind
//! document declared as a scope member, the entry's and each imported library's
//! (`validate_scoped_kind_documents`), and the
//! kind-document stages (`document_findings`: `extends:`, a `base:` mapping
//! (`validate_base_mapping`)
//! and a kind's implementation, and a co-referrer call, a `completedWhen` or `outputTo`
//! sibling, what each `use: call` slot's call passes and a union giving one property two eval
//! meanings — `kind_annotation_findings`, a
//! dependency's at the entry's import reaching it), the slot declarations of the entry's own kind
//! documents and named shapes (each `x-telo-ref`'s own refusals, a reference constraint naming no
//! kind — `x-telo-ref` and its siblings, `schema_annotation_diagnostics` — `observes`,
//! `x-telo-scope`), the strict half
//! of `x-telo-known-values` over the entry's kind documents and named shapes
//! (`annotation_declarations`), the strict half of a referrer rule's `resolveInputs:` and `in:`
//! over the entry's kind documents (`validate_referrer_rules`), the literals of the entry's
//! top-level declarations it refuses (`known_values`), what the entry's template bodies dispatch
//! to (`validate_template_body`) and the arguments its calls pass a task
//! (`validate_step_inputs`), the expressions of the entry's declarations nothing evaluates
//! (`cel_judge`), and the resources and imports that wait for each other (`dependency_graph`). Each is a refusal the Rust kernel
//! makes; Node's other passes have no twin yet,
//! so an analysis here reports a subset of Node's and never a diagnostic Node does not make.
//!
//! Every finding is placed and finished as Node's are (`placement`, `finishing_pipeline`) — a
//! scope member's moved into its holder, an extraction's to where it was written — one standing at
//! or beneath an expansion construct is dropped (`expansion_sites`), and a
//! gate finding covers the other findings of the files of the module it gates
//! (`requires_gate`), and so does a module the gate leaves undecided, whose held errors the
//! analysis hands back ([`Analysis::undecided`]). The result is in Node's order, the finding
//! order (`finding_order`), whatever order the passes run in.
//!
//! Hosts present the result through `graph_diagnostics::assemble_graph_diagnostics`.

use std::cell::OnceCell;
use std::collections::{HashMap, HashSet, VecDeque};
use std::rc::Rc;

use serde_json::Value;
use telo_templating::{expansion_tag_of, is_tagged_sentinel, SPLICE_KEY};

use crate::analysis_families::in_family;
use crate::configured_named_shapes::{configured_named_shapes, configured_shape_declaration, declares_named_shape, library_named_shapes, shape_schema_past_depth, ConfiguredShapeScope, LibraryNamedShapes};
use telorun_sdk_core::canonical_type_schema_id;
use crate::named_shape_extends::NamedShapeDeclaration;
use crate::forwarded_declaration::{is_forwarded_declaration, is_re_exported_copy};
use crate::kind_declaration::is_kind_document;
use crate::named_shape_reader::{NamedShapeDeclarationAt, NamedShapeReader, Unread};
use crate::holder_members::unwrap_input_contract;
use crate::annotation_declarations::annotation_declaration_findings;
use crate::call_graph::{build_call_graph, CallGraphWorld, ResourceGraphNode};
use crate::cel_judge::{hands_values_on, non_eval_field_findings};
use crate::dependency_graph::{build_dependency_graph, format_cycle, scoped_cycles};
use crate::inline_imports::IMPORT;
use crate::known_values::value_unknown_findings;
use crate::validate_step_inputs::task_argument_findings;
use crate::validate_template_body::body_target_findings;
use crate::dependency_verdicts::is_re_report;
use crate::entry_ownership::is_entry_owned;
use crate::expansion_sites::outside_expansions;
use crate::document_findings::{input_shape_lookup, kind_document_findings, KindDocumentScope};
use crate::validate_extends::KindDocument;
use crate::declared_definition::{declared_definition_of, importers_by_module_of, DeclaredDefinition, DeclaredDefinitionScope};
use crate::extends_resolution::{effective_contract_field, role_of, DefResolver};
use crate::kind_annotation_findings::own_effective_schema;
use crate::kind_eval_sites::KindEvalSites;
use crate::kind_declaration::{kind_declaration_of, Definition, ABSTRACT_KIND, DEFINITION_KIND};
use crate::observing_slot::{observes_problems, OBSERVES_CODE};
use crate::module_alias_scope::{definition_in_scope, TELO_BUILTIN_MODULE};
use crate::library_declarations::LibraryDeclarations;
use crate::named_shape_references::named_shape_reference_findings;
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
use crate::module_documents::loaded_libraries;
use crate::module_identity::module_identity_of;
use crate::system_kinds::LIBRARY;
use crate::definition_registration::{DefinitionRegistration, RegisteredDefinition};
use crate::finding_order::FindingOrder;
use crate::finishing_pipeline::finish_findings;
use crate::graph_registration::register_loaded_graph;
use crate::loaded_types::LoadedGraph;
use crate::placement::{CarriedCover, FindingPlace, OriginIndex, Placement, PlacementWorld, ScopeMemberIndex, WrittenInside};
use crate::assemble_analyzed_set::{assemble_analyzed_set, register_named_shape_schemas, AnalyzedDeclaration, AnalyzedSet, NamedShapeRegistration};
use crate::definition_reference_reach::{DefinitionReferenceReach, ReachUnread};
use crate::scoped_import_index::{scoped_import_index, ScopedImportIndex, ScopedImportReading};
use crate::normalize_inline_resources::{normalize_inline_resources, NormalizeScope};
use crate::own_checks::declaration_kind_findings::declaration_kind_findings as own_kind_findings;
use crate::own_checks::own_check_world::{KindSchema, OwnCheckWorld, OwnSchemaUnread, ValidatedKinds};
use crate::own_checks::own_schema_checks::own_schema_checks;
use crate::validate_nested_inline::{nested_inline_findings, InlineHolder};
use crate::resolve_schema_ref_kinds::ref_constraint_issues;
use crate::schema_annotation_diagnostics::{ref_constraint_diagnostic, ref_slot_issue_diagnostic};
use crate::validate_ref_slots::validate_ref_slot_declarations;
use crate::validate_scoped_kind_documents::{validate_library_scoped_kind_documents, validate_scoped_kind_members, KindDocumentKind};
use crate::schema_in_place_cycle_findings::module_input_cycle_diagnostics;
use crate::requires_gate::{
    files_of_module, files_of_unreadable_modules, module_read_through_refusal, hold_undecided, requires_gate_input, unreadable_module_refusals, UndecidedHold,
};
use crate::system_kinds::{is_kind_document_or_import, is_module_document};
use crate::reaching_import::{import_anchored_diagnostic, import_reach, ImportReach};
use crate::definition_schema_store::{StoreValidation, ValueDefaults};
use crate::manifest_schemas::expanded_document;
use crate::normalize_inline_resources::value_at;
use crate::plain_literal_decoding::substitute_decoded_cel_fields;
use crate::schema_error_report::SchemaIssue;
use crate::schema_validation::SCHEMA_NESTING_EXCEEDED;
use crate::types::{kind_of, name_of, AnalysisDiagnostic, DiagnosticData, DiagnosticResource, WrittenAt};
use crate::untagged_interpolation::validate_untagged_interpolation;
use crate::validate_host_path_defaults::validate_library_host_path_defaults;
use crate::value_depth::{held_values, landing_options};
use crate::document_schema_depth_refusal::written_documents;
use crate::validate_identifier_names::validate_identifier_names;
use crate::duplicate_names::duplicate_name_diagnostics;
use crate::reference_site_diagnostics::{error_at, ReferenceSiteScope};
use crate::validate_reference_forms::{validate_instance_reference_forms, FormPlaces};
use crate::scope_members::ScopeMembers;
use crate::validate_references::{validate_references, ReferenceFindings};
use crate::validate_scope_reach::validate_scope_reach;
use crate::validate_include_placement::validate_include_placement;
use crate::validate_input_defaults::{validate_input_defaults, InputDefaultsScope};
use crate::validate_library_blocks::library_block_diagnostics;
use crate::reexport_selection::application_reexport_diagnostics;
use crate::validate_native_entries::validate_native_entries;
use crate::validate_requires::{judge_requires, SourcedDocument, UndecidedModule, ValidateRequiresOptions};
use crate::validate_source_entries::validate_source_entries;

/// What an analysis of a graph found: its diagnostics, each module the requires gate left
/// undecided with the errors the cover over its files held, and each re-report of a dependency's
/// defect standing beneath a choice, which is held back until choices are read (3e-19) and still
/// covers the dependency's own verdict of it.
#[derive(Debug, Clone, Default)]
pub struct Analysis {
    pub diagnostics: Vec<AnalysisDiagnostic>,
    pub undecided: Vec<UndecidedHold>,
    pub held_re_reports: Vec<AnalysisDiagnostic>,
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
    // and what its `!native-path` tags name are the registration's, judged once.
    let found = [&registration.duplicate_aliases, &registration.reexport_duplicates, &registration.native_path_findings];
    diagnostics.extend(in_family("moduleDocuments", found.into_iter().flatten().cloned().collect()));
    diagnostics.extend(in_family("kindDocuments", role_diagnostics(graph, registration)));
    diagnostics.extend(in_family("templateBody", body_target_findings(registration)));
    let announced = announced_shape_reader(graph, registration, &registered.flattened);
    let reach = DefinitionReferenceReach::new(&registration.registry, &registration.aliases, &registration.aliases_by_module, &announced);
    let forms = validate_instance_reference_forms(
        &registered.flattened,
        &registration.registry,
        &registration.aliases,
        &registration.aliases_by_module,
        &reach,
    );
    let analyzed = analyzed_set(graph, registration, &reach, &registered.flattened);
    let members = analyzed.as_ref().map(AnalyzedSet::scope_members);
    // Phase 2.6, silent while the named shapes are not read.
    if let (Some(analyzed), None) = (analyzed.as_ref(), announced.unread_reason()) {
        diagnostics.extend(register_named_shape_schemas(&registration.registry, &named_shape_registrations(graph, registration, analyzed)));
    }
    let shapes = plain_shape_reader(graph, registered, analyzed.as_ref());
    diagnostics.extend(declaration_kind_findings(graph, registered, analyzed.as_ref(), &reach, &shapes));
    if let (Some(analyzed), Some(members)) = (analyzed.as_ref(), members.as_ref()) {
        diagnostics.extend(reference_findings(graph, registered, analyzed, members, &shapes).diagnostics);
        diagnostics.extend(cel_findings(registered, analyzed, members, &shapes));
        diagnostics.extend(cycle_findings(registered, analyzed, members, &shapes));
    }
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
    diagnostics.extend(in_family("moduleDocuments", validate_input_defaults(documents, root_modules, &input_scope, &shapes, &shape_of)));
    diagnostics.extend(in_family("moduleDocuments", validate_library_host_path_defaults(documents, &input_scope, &shape_of)));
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
    diagnostics.extend(in_family("kindDocuments", kind_slot_findings(graph, registration)));
    diagnostics.extend(named_shape_slot_findings(graph, registered));
    diagnostics.extend(annotation_declaration_findings(graph, registration));
    diagnostics.extend(in_family("kindDocuments", referrer_rule_declaration_findings(graph, registration)));
    diagnostics.extend(value_unknown_findings(graph, registered));
    diagnostics.extend(task_argument_findings(graph, registered));
    diagnostics.extend(include_placement_findings(registered, analyzed.as_ref(), &reach));
    diagnostics.extend(in_family("moduleDocuments", library_block_diagnostics(documents)));
    diagnostics.extend(in_family("moduleDocuments", application_reexport_diagnostics(documents)));
    let gated = unreadable_module_refusals(unreadable_files);
    let deep_shapes = deep_shape_reports(documents, registration, analyzed.as_ref(), members.as_ref().map(|members| members as &dyn ScopeMemberIndex));
    let refusals = |d: &AnalysisDiagnostic, file: Option<&str>| {
        let mut found = gated(d, file).unwrap_or_default();
        found.extend(deep_shapes.iter().find(|report| report.is(d)).map(|report| Rc::clone(&report.refusal)));
        (!found.is_empty()).then_some(found)
    };
    let origins = analyzed.as_ref().map(AnalyzedSet::origins);
    let refused = forms.findings.iter().filter_map(|finding| Some((finding.diagnostic.clone(), finding.site.clone()?))).collect();
    let form_places = FormPlaces::new(refused, analyzed.iter().flat_map(|set| &set.roots));
    diagnostics.extend(forms.findings.into_iter().map(|finding| finding.diagnostic));
    let placement = Placement::new(PlacementWorld {
        scope_members: members.as_ref().map(|members| members as &dyn ScopeMemberIndex),
        origins: origins.as_ref().map(|origins| origins as &dyn OriginIndex),
        forms: Some(&form_places),
        refusals: Some(&refusals),
    });
    let order = FindingOrder::new(graph);
    let duplicates = analyzed.as_ref().map(|set| duplicate_name_diagnostics(set, graph, &registration.root_modules, &order)).unwrap_or_default();
    let mut placed = placement.place(diagnostics);
    placed.extend(placement.as_written(duplicates));
    let (outside, held) = outside_expansions(placed, documents);
    let (mut placed, undecided) = hold_undecided(outside, documents, undecided);
    if let Some(cover) = analyzed.is_none().then(|| written_deep_shape_cover(documents, registration)).flatten() {
        placed.retain(|finding| !(cover.covers)(&finding.diagnostic, &finding.provenance));
    }
    Analysis {
        diagnostics: order.sort(finish_findings(placed)),
        undecided: undecided
            .into_iter()
            .map(|hold| UndecidedHold { hidden_errors: order.sort(hold.hidden_errors), ..hold })
            .collect(),
        held_re_reports: held.into_iter().map(|finding| finding.diagnostic).filter(is_re_report).collect(),
    }
}

/// Phase 3, the names out of a scope's reach and the references to named shapes, over the analyzed
/// set and the shapes it declares.
fn reference_findings<'g>(
    graph: &'g LoadedGraph,
    registered: &RegisteredGraph<'g>,
    analyzed: &AnalyzedSet,
    members: &ScopeMembers,
    shapes: &NamedShapeReader<'_, '_, 'g>,
) -> ReferenceFindings {
    let RegisteredGraph { registration, unread_inlines, .. } = registered;
    let DefinitionRegistration { registry, aliases, aliases_by_module, .. } = registration;
    let reach = DefinitionReferenceReach::new(registry, aliases, aliases_by_module, shapes);
    let scope = ReferenceSiteScope::of(unread_inlines, analyzed, members, registry, aliases, aliases_by_module);
    let mut found = validate_references(&scope, &reach, shapes);
    found.extend(validate_scope_reach(&scope, &reach, &registration.root_modules));
    found.extend(named_shape_reference_findings(&scope, &LibraryDeclarations::of(graph), shapes, &registration.root_modules));
    found
}

/// What is refused of an expression before it is typed, over the analyzed set.
fn cel_findings<'g>(
    registered: &RegisteredGraph<'g>,
    analyzed: &AnalyzedSet,
    members: &ScopeMembers,
    shapes: &NamedShapeReader<'_, '_, 'g>,
) -> Vec<AnalysisDiagnostic> {
    let RegisteredGraph { registration, unread_inlines, .. } = registered;
    let DefinitionRegistration { registry, aliases, aliases_by_module, root_modules, .. } = registration;
    let scope = ReferenceSiteScope::of(unread_inlines, analyzed, members, registry, aliases, aliases_by_module);
    non_eval_field_findings(&scope, &KindEvalSites::new(registry, shapes), root_modules)
}

/// The static half of `ERR_CIRCULAR_DEPENDENCY`: each loop of the graph a load orders its boot by, then
/// each among one scope's members. One with no participant in the entry's own modules is a dependency's,
/// its own verdict's to report.
///
/// Nothing is said where an edge of the set is not read: one anywhere may close a loop of its own or
/// change which loop is found first. Nor of a loop of imports alone where a declaration's kind hands its
/// values on to others: Node's graph holds those, standing before every import (3d-18).
fn cycle_findings<'g>(
    registered: &RegisteredGraph<'g>,
    analyzed: &AnalyzedSet,
    members: &ScopeMembers,
    shapes: &NamedShapeReader<'_, '_, 'g>,
) -> Vec<AnalysisDiagnostic> {
    let RegisteredGraph { registration, unread_inlines, .. } = registered;
    let DefinitionRegistration { registry, aliases, aliases_by_module, root_modules, .. } = registration;
    let scope = ReferenceSiteScope::of(unread_inlines, analyzed, members, registry, aliases, aliases_by_module);
    let reach = DefinitionReferenceReach::new(registry, aliases, aliases_by_module, shapes);
    let world = CallGraphWorld { scope: &scope, reach: &reach };
    let graph = build_call_graph(world);
    let mut gaps = graph.gaps.clone();
    if !gaps.is_empty() {
        return Vec::new();
    }
    let dependencies = build_dependency_graph(world, &graph, &KindEvalSites::new(registry, shapes), &mut gaps);
    if !gaps.is_empty() {
        return Vec::new();
    }
    let is_import = |node: &Value| kind_of(node) == Some(IMPORT);
    let hands_on = |node: &ResourceGraphNode| {
        let kind = kind_of(node.manifest).unwrap_or_default();
        definition_in_scope(registry, kind, metadata_text(node.manifest, "module"), aliases, aliases_by_module)
            .is_some_and(|definition| hands_values_on(definition, registry))
    };
    let imports_alone = |cycle: &[&Value]| cycle.iter().all(|node| is_import(node)) && graph.nodes.iter().any(hands_on);
    let boot = dependencies.cycles.into_iter().filter(|cycle| !imports_alone(cycle));
    let found = boot.chain(scoped_cycles(&graph)).filter_map(|cycle| {
        let own: Vec<&Value> = cycle.iter().copied().filter(|node| is_entry_owned(metadata_text(node, "module"), root_modules)).collect();
        // A loop through an import is reported at the import.
        let anchor = own.iter().find(|node| is_import(node)).or(own.first())?;
        Some(error_at(anchor, "metadata.name", "DEPENDENCY_CYCLE", format_cycle(&cycle)))
    });
    in_family("cycles", found.collect())
}

/// The report of a named shape declared inside another declaration whose schema nests past the depth a
/// validation follows — its own validation's, where placement leaves it in its holder — and the
/// refusal it is: every other finding of its module was read through the empty schema.
struct DeepShapeReport {
    at: WrittenInside,
    refusal: Rc<CarriedCover>,
}

impl DeepShapeReport {
    fn is(&self, d: &AnalysisDiagnostic) -> bool {
        d.code.as_deref() == Some(SCHEMA_NESTING_EXCEEDED)
            && d.data.as_ref().is_some_and(|data| {
                data.resource.as_ref() == Some(&self.at.resource)
                    && data.file_path == self.at.file_path
                    && data.path.as_deref().unwrap_or_default() == self.at.path
            })
    }
}

fn deep_shape_reports(
    documents: &[SourcedDocument],
    registration: &DefinitionRegistration,
    analyzed: Option<&AnalyzedSet>,
    members: Option<&dyn ScopeMemberIndex>,
) -> Vec<DeepShapeReport> {
    let declarations = analyzed.map(AnalyzedSet::declarations).unwrap_or_default();
    declarations
        .into_iter()
        .filter(|declaration| {
            declaration.manifest.get("schema").is_some_and(shape_schema_past_depth)
                && named_shape_of(declaration.manifest, declaration.module, registration)
        })
        .filter_map(|AnalyzedDeclaration { manifest, module, source }| {
            let resource = DiagnosticResource { kind: kind_of(manifest)?.to_string(), name: name_of(manifest)?.to_string() };
            let place = FindingPlace { resource: Some(&resource), file_path: source, path: None };
            let inside = members.and_then(|members| members.member_place(&place));
            Some(DeepShapeReport {
                at: inside.unwrap_or(WrittenInside { file_path: source.map(str::to_string), path: String::new(), resource }),
                refusal: Rc::new(module_read_through_refusal(files_of_module(documents, module))),
            })
        })
        .collect()
}

/// The refusal a [`DeepShapeReport`] is, for an entry module whose analyzed set is not assembled (it
/// writes a choice or a repeat, 3e-19), read off its `documents` as written: some option of them
/// declares such a shape. The report itself is not made. A template body is left out, since Node's
/// report of an entry is no such refusal. A mapping of a type kind counts whether or not a slot holds
/// it: what Node reports beside such data is left unsaid.
fn written_deep_shape_cover(documents: &[SourcedDocument], registration: &DefinitionRegistration) -> Option<CarriedCover> {
    let scope = ConfiguredShapeScope {
        defs: &registration.registry,
        aliases: &registration.aliases,
        aliases_by_module: &registration.aliases_by_module,
        root_modules: &registration.root_modules,
    };
    let holds_deep_shape = |document: &Value, module: Option<&str>| {
        let mut pending = vec![document];
        while let Some(value) = pending.pop() {
            if expansion_tag_of(value).is_some() {
                landing_options(value, &mut |_, option| pending.push(option));
                continue;
            }
            if value.get("schema").is_some_and(shape_schema_past_depth) && declares_named_shape(value, module, &scope) {
                return true;
            }
            held_values(value, &mut |_, held| pending.push(held));
        }
        false
    };
    let holder = documents.iter().find(|document| {
        written_documents(document.manifest).is_ok_and(|written| {
            written.iter().any(|each| {
                !is_kind_document_or_import(each.value) && !is_module_document(each.kind) && holds_deep_shape(each.value, document.module)
            })
        })
    })?;
    Some(module_read_through_refusal(files_of_module(documents, holder.module)))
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
/// inputs' defaults. Unread as [`announced_shape_reader`] is, and so is an id it does not hold that
/// a declaration left whole, of the set or of an imported library, may declare.
fn plain_shape_reader<'r, 'a, 'g>(
    graph: &'g LoadedGraph,
    registered: &'r RegisteredGraph<'g>,
    analyzed: Option<&'a AnalyzedSet>,
) -> NamedShapeReader<'r, 'a, 'g> {
    let mut undrawn = analyzed.map(AnalyzedSet::undrawn_names).unwrap_or_default();
    for inline in &registered.unread_inlines {
        undrawn.entry(inline.module.clone()).or_default().add_name(&inline.name, &inline.why);
    }
    let declarations = analyzed.map(AnalyzedSet::declarations).unwrap_or_default();
    shape_reader(graph, &registered.registration, declarations.into_iter().map(|declaration| (declaration.manifest, declaration.module, declaration.source)))
        .with_undrawn_names(undrawn)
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

/// The library document of the module `module`, by identity, as the application loads it.
fn library_document<'g>(graph: &'g LoadedGraph, module: &str) -> Option<&'g Value> {
    loaded_libraries(graph)
        .into_iter()
        .filter(|library| library.identity == module)
        .filter_map(|library| library.module.owner.module_document())
        .find(|document| kind_of(document) == Some(LIBRARY))
}

/// What each declaration of the entry module says by its `kind:` — Node's
/// `declarationKindFindings` over the analyzed set: each top-level declaration, each inline
/// declaration Phase 2 extracted and each scope member — no kind or name, a kind its import's
/// module does not declare or does not export, one spelled through a module this module does not
/// import, one nothing declares, an abstract one, a deprecated one — and what its kind's own schema
/// refuses in it (`ownSchemaChecks`), a dependency's kind document held to its built-in kind's. The
/// template-body sites are not judged here (3d-18).
fn declaration_kind_findings<'g>(
    graph: &LoadedGraph,
    registered: &RegisteredGraph<'g>,
    analyzed: Option<&AnalyzedSet>,
    reach: &DefinitionReferenceReach<'_, 'g>,
    shapes: &NamedShapeReader<'_, '_, 'g>,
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
    let world = OwnCheckWorld {
        declared_scope: &scope,
        library_document: &library,
        scoped_import_named: &scoped,
        reach,
        shapes,
        validated_kinds: ValidatedKinds::default(),
    };
    // An entry module writing a choice has no analyzed set here (3e-19); a dependency's kind
    // documents are judged whatever the entry writes.
    let dependencies: AnalyzedSet;
    let set = match analyzed {
        Some(analyzed) => analyzed,
        None => {
            let forwarded = registered.flattened.iter().filter(|m| !is_entry_owned(metadata_text(m, "module"), &registration.root_modules));
            dependencies = assembled_set(registration, reach, forwarded.cloned().collect());
            &dependencies
        }
    };
    // What a declaration's own schema refuses; one this analysis cannot judge is silent.
    let own_schema = |judged: &AnalyzedDeclaration, declared: &DeclaredDefinition<'_, 'g>, unread: &[String]| {
        own_schema_checks(&world, judged, declared, unread).unwrap_or_default()
    };
    // Every inline declaration extraction left in place in a resource's step bodies and slots.
    let nested_inline = |judged: &AnalyzedDeclaration, declared: &DeclaredDefinition<'_, 'g>, unread: &[String]| -> Vec<AnalysisDiagnostic> {
        let DeclaredDefinition::Ok { definition, scope_resolver, .. } = declared else { return Vec::new() };
        let Some(schema) = world.validated_kinds.slots_of(definition, &registration.registry) else { return Vec::new() };
        let holder = InlineHolder {
            resource: DiagnosticResource { kind: kind_of(judged.manifest).unwrap_or_default().to_string(), name: name_of(judged.manifest).unwrap_or_default().to_string() },
            file_path: judged.source,
            scope: *scope_resolver,
            unread,
        };
        nested_inline_findings(&world, judged.manifest, &schema, &holder, &registration.aliases)
    };
    let mut assembled = AssembledDocuments::new(set);
    let mut findings = Vec::new();
    for declaration in &declarations {
        if !identity_readable(declaration.manifest) {
            continue;
        }
        let declared = declared_definition_of(declaration.manifest, declaration.module, &scope);
        findings.extend(own_kind_findings(&world, declaration.manifest, declaration.module, Some(declaration.source), &declared));
        if let Some(judged) = assembled.of(declaration) {
            let unread = set.unread_values_of(judged.manifest);
            findings.extend(own_schema(&judged, &declared, &unread));
            findings.extend(nested_inline(&judged, &declared, &unread));
        }
    }
    for nested in analyzed.map(AnalyzedSet::nested).unwrap_or_default() {
        let declared = declared_definition_of(nested.manifest, nested.module, &scope);
        findings.extend(own_kind_findings(&world, nested.manifest, nested.module, nested.source, &declared));
        let unread = set.unread_values_of(nested.manifest);
        findings.extend(own_schema(&nested, &declared, &unread));
        findings.extend(nested_inline(&nested, &declared, &unread));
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
        if let Some(judged) = assembled.of(&declaration) {
            findings.extend(own_schema(&judged, &declared, &set.unread_values_of(judged.manifest)));
        }
    }
    // A kind document declared as a scope member, which no per-resource pass reads, and every
    // imported library's, at the import reaching it.
    let validate = |member: &Value, kind: KindDocumentKind| scoped_kind_document_validation(&world, member, kind);
    if let Some(analyzed) = analyzed {
        let members: Vec<&Value> = analyzed.members.iter().filter(|member| !member.analysed).filter_map(|member| value_at(&analyzed.roots, &member.at)).collect();
        findings.extend(in_family("scopedKindDocuments", validate_scoped_kind_members(&members, &registration.root_modules, &validate)));
    }
    findings.extend(in_family(
        "moduleDocuments",
        validate_library_scoped_kind_documents(&loaded_libraries(graph), reach, &import_reach(graph), &registration.root_modules, &validate),
    ));
    findings
}

/// A kind document's findings against the schema of its built-in entry.
fn scoped_kind_document_validation(world: &OwnCheckWorld<'_, '_, '_>, member: &Value, kind: KindDocumentKind) -> StoreValidation<Vec<SchemaIssue>> {
    let defs = world.declared_scope.defs;
    let Some(definition) = defs.resolve(kind) else { return StoreValidation::Finished(Vec::new()) };
    let kind = world.validated_kinds.of(definition, defs, world.shapes);
    let validated = match &*kind {
        KindSchema::Read(kind) => kind,
        KindSchema::Unvalidated => return StoreValidation::Finished(Vec::new()),
        KindSchema::Unread(OwnSchemaUnread::Kind(why)) => return StoreValidation::NotRead(*why),
        KindSchema::Unread(_) => return StoreValidation::Finished(Vec::new()),
    };
    let external = |id: &str| validated.document(id);
    let (value, stand_ins) = substitute_decoded_cel_fields(&expanded_document(member), &validated.schema, None, Some(&external));
    defs.validate_resource_config(&value, validated.compiled(), stand_ins, &Vec::new, ValueDefaults::None)
}

/// The documents of an analyzed set, each handed out once for the written document it was made of.
struct AssembledDocuments<'a> {
    set: &'a AnalyzedSet,
    /// The roots of each kind, name and file not handed out yet, in the set's order.
    left: HashMap<[Option<&'a str>; 3], VecDeque<usize>>,
}

impl<'a> AssembledDocuments<'a> {
    fn new(set: &'a AnalyzedSet) -> Self {
        let mut left: HashMap<[Option<&str>; 3], VecDeque<usize>> = HashMap::new();
        for (index, root) in set.roots[..set.written].iter().enumerate() {
            left.entry([kind_of(root), name_of(root), metadata_text(root, "source")]).or_default().push_back(index);
        }
        Self { set, left }
    }

    fn of(&mut self, written: &EntryDeclaration<'a>) -> Option<AnalyzedDeclaration<'a>> {
        let index = self.left.get_mut(&[kind_of(written.manifest), name_of(written.manifest), Some(written.source)])?.pop_front()?;
        Some(AnalyzedDeclaration { manifest: &self.set.roots[index], module: written.module, source: Some(written.source) })
    }
}

/// The analyzed set of the flattened set — none where a choice or a repeat is written in the
/// entry module's declarations, which Node assembles once per configuration (3e-19). Each
/// top-level declaration carries its module and file as flatten stamps them.
fn analyzed_set(graph: &LoadedGraph, registration: &DefinitionRegistration, reach: &DefinitionReferenceReach, flattened: &[Value]) -> Option<AnalyzedSet> {
    if entry_declarations(graph).is_empty() {
        return None;
    }
    Some(assembled_set(registration, reach, flattened.to_vec()))
}

/// The placement of file embeds over the analyzed set. Where that is not assembled (a choice or a
/// repeat, 3e-19), Node still judges each configuration with its inline declarations drawn out, so
/// they are drawn out here too; what stands in a construct is covered by `outside_expansions`.
fn include_placement_findings(registered: &RegisteredGraph, analyzed: Option<&AnalyzedSet>, reach: &DefinitionReferenceReach) -> Vec<AnalysisDiagnostic> {
    match analyzed {
        Some(analyzed) => validate_include_placement(&analyzed.roots),
        None => {
            let scope = normalize_scope(&registered.registration, reach);
            validate_include_placement(&normalize_inline_resources(registered.flattened.clone(), &scope).roots)
        }
    }
}

/// The analyzed set of `manifests`, the registration's kinds and aliases reading them.
fn assembled_set(registration: &DefinitionRegistration, reach: &DefinitionReferenceReach, manifests: Vec<Value>) -> AnalyzedSet {
    assemble_analyzed_set(manifests, &normalize_scope(registration, reach))
}

/// What Phase 2 reads an inline declaration's holder with.
fn normalize_scope<'a, 'w, 'd>(registration: &'w DefinitionRegistration<'d>, reach: &'a DefinitionReferenceReach<'w, 'd>) -> NormalizeScope<'a, 'w, 'd> {
    NormalizeScope {
        defs: &registration.registry,
        aliases: &registration.aliases,
        aliases_by_module: &registration.aliases_by_module,
        reach,
    }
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
    let mut folded = configured_named_shapes(declared.iter().map(|(_, configured)| configured), &libraries.shapes);
    let mut fold = |shape: &NamedShapeDeclaration| folded.get(&shape.module, &shape.name).expect("a declared shape");
    let schemas: Vec<Value> = declared.iter().map(|(_, configured)| fold(configured)).collect();
    let library_schemas: Vec<Value> = libraries.shapes.iter().map(fold).collect();
    let mut out: Vec<NamedShapeRegistration> = declared
        .into_iter()
        .zip(schemas)
        .map(|((declaration, configured), schema)| NamedShapeRegistration {
            schema,
            module: configured.module,
            name: configured.name,
            declared: Some((declaration.manifest, declaration.source)),
        })
        .collect();
    // A library shape whose declaration writes a choice or a repeat, and every shape of a library
    // whose shape identity a choice writes, is read once per configuration of its importer (3e-19).
    let LibraryNamedShapes { shapes: libraries, expansion_ids, choice_identity_modules } = libraries;
    let read = |library: &NamedShapeDeclaration| {
        let id = canonical_type_schema_id(&library.module, &library.name);
        !expansion_ids.contains(&id) && !choice_identity_modules.contains(&library.module)
    };
    for (library, schema) in libraries.into_iter().zip(library_schemas).filter(|(library, _)| read(library)) {
        out.push(NamedShapeRegistration { module: library.module, name: library.name, schema, declared: None });
    }
    out
}

/// What the entry's own kind documents declare of their slots: each `x-telo-ref` annotation's own
/// refusals and each misplaced or malformed `x-telo-scope` — read at registration — and each
/// `observes` a slot or its holder cannot honour, judged once every kind is registered.
fn kind_slot_findings(graph: &LoadedGraph, registration: &DefinitionRegistration) -> Vec<AnalysisDiagnostic> {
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
        let library = |module: &str| library_document(graph, module);
        out.extend(
            registered
                .ref_constraint_issues
                .iter()
                .filter_map(|issue| ref_constraint_diagnostic(issue, m, Some(registered.source), defs, &library)),
        );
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

/// What the entry's own named shapes declare of their slots: each reference constraint a shape's
/// schema writes that names no kind, and each `x-telo-ref` annotation's own refusals — read off
/// the flattened set's documents as Node reads them before the shapes are announced. A shape in an
/// entry module writing a choice or a repeat is read once per configuration (3e-19), so none is
/// read.
fn named_shape_slot_findings(graph: &LoadedGraph, registered: &RegisteredGraph) -> Vec<AnalysisDiagnostic> {
    let registration = &registered.registration;
    if entry_writes_expansion(graph) {
        return Vec::new();
    }
    let library = |module: &str| library_document(graph, module);
    let mut out = Vec::new();
    for m in &registered.flattened {
        let module = metadata_text(m, "module");
        if !module.is_some_and(|module| registration.root_modules.contains(module)) || !named_shape_of(m, module, registration) {
            continue;
        }
        let source = metadata_text(m, "source");
        let scope = declaring_module_scope(module, &registration.aliases, &registration.aliases_by_module, &registration.root_modules);
        for issue in ref_constraint_issues(m, scope) {
            out.extend(ref_constraint_diagnostic(&issue, m, source, &registration.registry, &library));
        }
        out.extend(validate_ref_slot_declarations(m).iter().map(|issue| ref_slot_issue_diagnostic(issue, m, source)));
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
    use crate::assemble_analyzed_set::{HolderUnread, SiteReferenceUnread};
    use crate::reference_site_diagnostics::SiteUnread;
    use crate::type_field_schema::TypeFieldUnread;
    use crate::resolve_ref_sentinels::ReferenceUnread;
    use crate::validate_reference_forms::{FormUnread, UnreadForm};
    use crate::kind_declaration::Synthesized;
    use crate::named_shape_reader::ShapeAnswer;
    use crate::own_checks::own_check_world::OwnSchemaUnread;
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

    /// Two resources holding each other, beside one whose kind points a field at a need type's schema,
    /// which is not derived here, so what that one references is not read: `rest` is what it writes besides.
    fn loop_beside_an_unread_holder(rest: &str) -> Vec<String> {
        let app = format!(
            "kind: Telo.Application\nmetadata: {{ name: App }}\n---\nkind: Telo.Definition\nmetadata: {{ name: Link }}\nextends: Telo.Operation\nschema:\n  type: object\n  properties:\n    place: {{ x-telo-schema-from: Telo.DurableDirectory/properties/fields }}\n    note: {{ type: string, x-telo-eval: compile }}\n    next: {{ x-telo-ref: {{ kind: Telo.Operation, use: dependency }} }}\n---\nkind: Telo.Sequence\nmetadata: {{ name: one }}\ntargets: [!ref two]\nsteps: []\n---\nkind: Telo.Sequence\nmetadata: {{ name: two }}\ntargets: [!ref one]\nsteps: []\n---\nkind: Self.Link\nmetadata: {{ name: unread }}\nplace: {{ path: /var/lib/acme }}\n{rest}\n"
        );
        messages(&[("/app/telo.yaml", Box::leak(app.into_boxed_str()))], "DEPENDENCY_CYCLE")
    }

    /// An edge that is not read may change which loop is found, so none is named beside one.
    #[test]
    fn names_no_loop_beside_a_declaration_whose_references_are_not_read() {
        for rest in ["next: !ref one", "next: { kind: Self.Link }", "note: !cel \"string(resources.one.status.count)\""] {
            assert_eq!(loop_beside_an_unread_holder(rest), Vec::<String>::new(), "{rest}");
        }
    }

    #[test]
    fn names_a_loop_beside_an_unread_declaration_that_holds_only_data() {
        let found = loop_beside_an_unread_holder("note: !cel \"resources.one.name\"");
        assert_eq!(found, ["Circular dependency detected:\n  Telo.Sequence \"one\"\n    → Telo.Sequence \"two\"\n    → Telo.Sequence \"one\""]);
    }

    /// Two libraries sharing one `metadata.name`, each with its own exported kind.
    const SHARED_CLIENT: &str = "kind: Telo.Library\nmetadata: { name: Shared, version: 1.0.0 }\nexports: { kinds: [Client] }\n---\nkind: Telo.Definition\nmetadata: { name: Client }\nextends: Telo.Operation\n";
    const SHARED_SERVER: &str = "kind: Telo.Library\nmetadata: { name: Shared, version: 1.0.0 }\nexports: { kinds: [Server] }\n---\nkind: Telo.Definition\nmetadata: { name: Server }\nextends: Telo.Operation\n";

    /// A choice anywhere in the entry module leaves no analyzed set here (3e-19); an inline
    /// declaration is still its own resource.
    #[test]
    fn reads_an_embed_in_an_inline_declaration_beside_a_choice() {
        let own = "kind: Telo.Application\nmetadata: { name: Acme }\ntargets:\n  - invoke: { kind: Self.Read, data: !include-text ./notes.txt }\n    inputs: { output: !include-text ./notes.txt }\n---\nkind: Telo.Definition\nmetadata: { name: Read }\nextends: Telo.Operation\nschema: { type: object, properties: { data: { type: string } } }\n---\nkind: Self.Read\nmetadata: { name: chosen }\ndata: !if { if: true, then: a, else: b }\n";
        let paths: Vec<_> = findings(&[("/app/telo.yaml", own)], "INCLUDE_OUTSIDE_RESOURCE").into_iter().filter_map(|d| d.data?.path).collect();
        assert_eq!(paths, ["targets[0].inputs.output"]);
    }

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

    /// What the own schema of the entry's declaration `name` refuses in it, or why it is not judged.
    fn own_schema_of(files: &[(&'static str, &'static str)], name: &str) -> Result<Vec<String>, OwnSchemaUnread> {
        let loader = ManifestLoader::new(vec![Box::new(Files(files.iter().copied().collect()))]);
        let graph = load_graph(&loader, "/app/telo.yaml").expect("graph loads");
        let registered = register_loaded_graph(&graph);
        let registration = &registered.registration;
        let announced = announced_shape_reader(&graph, registration, &registered.flattened);
        let reach = DefinitionReferenceReach::new(&registration.registry, &registration.aliases, &registration.aliases_by_module, &announced);
        let set = analyzed_set(&graph, registration, &reach, &registered.flattened).expect("an analyzed set");
        register_named_shape_schemas(&registration.registry, &named_shape_registrations(&graph, registration, &set));
        let shapes = plain_shape_reader(&graph, &registered, Some(&set));
        let importers = importers_by_module_of(&registered.plane.manifests, &registration.root_modules);
        let scope = DeclaredDefinitionScope {
            defs: &registration.registry,
            aliases: &registration.aliases,
            aliases_by_module: &registration.aliases_by_module,
            root_modules: &registration.root_modules,
            importers_by_module: &importers,
            analysis_only: &|_| false,
        };
        let world = OwnCheckWorld {
            declared_scope: &scope,
            library_document: &|_| None,
            scoped_import_named: &|_, _| None,
            reach: &reach,
            shapes: &shapes,
            validated_kinds: ValidatedKinds::default(),
        };
        let judged = set.declarations().into_iter().find(|declaration| name_of(declaration.manifest) == Some(name)).expect("declared");
        let declared = declared_definition_of(judged.manifest, judged.module, &scope);
        own_schema_checks(&world, &judged, &declared, &set.unread_values_of(judged.manifest))
            .map(|found| found.into_iter().map(|d| d.message).collect())
    }

    /// A library whose shape `Price` writes a choice, so its id is not read (3e-19), and a kind
    /// referring to it.
    const CHOOSING_LIBRARY: &str = "kind: Telo.Library\nmetadata: { name: Lib }\nvariables: { whole: { type: boolean } }\nexports: { kinds: [Billed], resources: [Price] }\n---\nkind: Telo.JsonSchema\nmetadata: { name: Price }\nschema: { type: object, properties: { amount: !if { if: !cel 'variables.whole', then: { type: integer }, else: { type: string } } } }\n---\nkind: Telo.Definition\nmetadata: { name: Billed }\nextends: Telo.Operation\nschema: { type: object, properties: { price: { $ref: 'telo://Self/Price' } } }\n";

    /// An application whose `parcel` holds `fields`, its kind declaring `count` an integer beside
    /// `properties`.
    fn parcel(properties: &str, fields: &str) -> [(&'static str, &'static str); 2] {
        let app = format!(
            "kind: Telo.Application\nmetadata: {{ name: App }}\nimports: {{ Lib: {{ source: ../lib, variables: {{ whole: true }} }} }}\n---\nkind: Telo.NeedType\nmetadata: {{ name: Db }}\nfields: {{ url: {{ type: string }} }}\n---\nkind: Telo.Definition\nmetadata: {{ name: Parcel }}\nextends: Telo.Operation\nschema: {{ type: object, properties: {{ count: {{ type: integer }}, {properties} }} }}\n---\nkind: Self.Parcel\nmetadata: {{ name: parcel }}\ncount: many\n{fields}\n"
        );
        [("/app/telo.yaml", Box::leak(app.into_boxed_str())), ("/lib/telo.yaml", CHOOSING_LIBRARY)]
    }

    /// Outside a running analysis a kind is printed as written.
    const COUNT_REFUSED: &str = "Self.Parcel/parcel: /count must be integer";

    /// A resource whose reach is not read is held to its kind's schema within the depth limit;
    /// past it, some value may be validated on its own, so nothing is said, for the reach's reason.
    fn assert_judged_within_the_limit_alone(anchor: &str, why: ReachUnread) {
        let nested = |levels: usize| {
            let tree = format!("{}0{}", "[".repeat(levels), "]".repeat(levels));
            parcel(&format!("tree: {{}}, part: {{ x-telo-schema-from: {anchor} }}"), &format!("part: {{}}\ntree: {tree}"))
        };
        assert_eq!(reach_unread(&nested(1), "parcel"), Some(why.clone()));
        assert_eq!(own_schema_of(&nested(99), "parcel"), Ok(vec![COUNT_REFUSED.to_string()]));
        assert_eq!(own_schema_of(&nested(100), "parcel"), Err(OwnSchemaUnread::Reach(why)));
    }

    #[test]
    fn judges_a_resource_whose_reach_crosses_an_unread_shape_within_the_depth_limit() {
        assert_judged_within_the_limit_alone("Lib.Billed/properties/price", ReachUnread::Shape(Unread::LibraryExpansion));
    }

    #[test]
    fn judges_a_resource_whose_reach_crosses_a_synthesized_kind_within_the_depth_limit() {
        assert_judged_within_the_limit_alone("Self.Db/properties/fields", ReachUnread::SynthesizedKind(Synthesized::NeedType));
    }

    /// A kind whose schema this analysis does not read as Node does says nothing of its resources:
    /// a named shape not read, a synthesized kind, a projection resolved per resource. What
    /// `x-telo-value-schema-from` adds leaves the kind's own refusals standing.
    #[test]
    fn leaves_a_resource_unjudged_where_its_kinds_schema_is_not_read() {
        let of = |property: &str| own_schema_of(&parcel(property, "part: {}"), "parcel");
        assert_eq!(of("part: { $ref: 'telo://Lib/Price' }"), Err(OwnSchemaUnread::Shape(Unread::LibraryExpansion)));
        assert_eq!(of("part: { $ref: 'telo://Self/Db' }"), Err(OwnSchemaUnread::Kind(Synthesized::NeedType)));
        assert_eq!(of("part: { type: object, x-telo-schema-projection-from: /source }"), Err(OwnSchemaUnread::Projection));
        assert_eq!(of("part: { type: object, x-telo-value-schema-from: /source }"), Ok(vec![COUNT_REFUSED.to_string()]));
    }

    /// A kind whose own schema is not read says nothing of its resource's own config, and the inline
    /// declarations its steps leave in place are judged all the same.
    #[test]
    fn judges_an_inline_declaration_where_the_holders_own_schema_is_not_read() {
        let app = "kind: Telo.Application\nmetadata: { name: App }\n---\nkind: Telo.Definition\nmetadata: { name: Parcel }\nextends: Telo.Operation\nschema: { type: object, required: [address], properties: { address: { type: string } } }\n---\nkind: Telo.Definition\nmetadata: { name: Flow }\nextends: Telo.Operation\nschema:\n  type: object\n  properties:\n    part: { type: object, x-telo-schema-projection-from: /source }\n    steps: { type: array, items: { $ref: 'telo://manifest#/$defs/Step' } }\n---\nkind: Self.Flow\nmetadata: { name: flow }\npart: 3\nsteps:\n  - invoke: { kind: Self.Parcel, address: 3 }\n";
        assert_eq!(
            messages(&[("/app/telo.yaml", app)], "SCHEMA_VIOLATION"),
            ["Self.Flow (App.Flow)/flow: inline Self.Parcel (App.Parcel) at 'steps[0].invoke': /address must be string"]
        );
    }

    /// An issue at a host-path slot is the host-path reader's (3d-15): nothing is said of it.
    #[test]
    fn leaves_an_issue_at_a_host_path_slot_to_its_own_reader() {
        let paths = "folder: { x-telo-type: Telo.HostPath }, file: { x-telo-type: Telo.HostPath }";
        assert_eq!(own_schema_of(&parcel(paths, "folder: ./assets\nfile: !interpolate \"a\""), "parcel"), Ok(vec![COUNT_REFUSED.to_string()]));
    }

    const PAIR: &str = "$defs: { A: { $ref: '#/$defs/B' }, B: { $ref: '#/$defs/A' } }";

    /// An application declaring `Looping` once per schema, `rest` after it.
    fn looping(schemas: &[&str], rest: &str) -> [(&'static str, &'static str); 1] {
        let kinds: String =
            schemas.iter().map(|schema| format!("---\nkind: Telo.Definition\nmetadata: {{ name: Looping }}\nextends: Telo.Operation\nschema: {schema}\n")).collect();
        [("/app/telo.yaml", Box::leak(format!("kind: Telo.Application\nmetadata: {{ name: App }}\n{kinds}{rest}").into_boxed_str()))]
    }

    /// A kind whose references name only each other is refused once, as the cycle it is, and
    /// no value of its resources is held to its schema.
    #[test]
    fn refuses_a_kind_whose_references_name_only_each_other() {
        let schema = format!("{{ type: object, properties: {{ part: {{ $ref: '#/$defs/A' }}, count: {{ type: integer }} }}, {PAIR} }}");
        let files = looping(&[&schema], "---\nkind: Self.Looping\nmetadata: { name: looping }\npart: !cel \"1\"\ncount: many\n");
        assert!(messages(&files, "SCHEMA_COMPILE_ERROR").is_empty());
        assert_eq!(messages(&files, "SCHEMA_IN_PLACE_CYCLE").len(), 1);
        assert!(messages(&files, "SCHEMA_VIOLATION").is_empty());
    }

    /// Node's words: a union beneath a shared fragment is told from the type refused beside it.
    #[test]
    fn words_a_default_refused_by_a_fragments_union_and_a_type_beside_it() {
        let app = "kind: Telo.Application\nmetadata: { name: App }\nvariables:\n  v: { env: V, allOf: [{ $ref: \"telo://manifest#/$defs/Text\" }], type: integer, default: {} }\n";
        let rest = "A default is the value the input holds when nothing supplies one, so it must satisfy the input's own declaration.";
        assert_eq!(
            messages(&[("/app/telo.yaml", app)], "DEFAULT_INVALID"),
            [
                format!("Telo.Application/App: the default of variables.v matches no alternative — expected a string, or one with 'plural', or one with 'cases', or one with 'text', or one with 'context'. {rest}"),
                format!("Telo.Application/App: the default of variables.v must be integer. {rest}"),
            ]
        );
    }

    /// A schema naming itself through two branches ends every walk of a value held to it: read a
    /// hop at a time, two branches double the readings at each one. An expression there is refused as
    /// well: the recursion declares no place that evaluates it. The wait is a hang guard.
    #[test]
    fn finishes_at_a_schema_recursing_in_place_through_two_branches() {
        let (done, answered) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            for keyword in ["oneOf", "anyOf", "allOf"] {
                for value in ["{}", "[a]", "{ kind: Self.Looping, name: other }", "a", "!cel \"1\""] {
                    let schema = format!(
                        "{{ type: object, properties: {{ b: {{ $ref: '#/$defs/D' }} }}, $defs: {{ D: {{ {keyword}: [{{ $ref: '#/$defs/D' }}, {{ $ref: '#/$defs/D' }}] }} }} }}"
                    );
                    let app = format!("---\nkind: Self.Looping\nmetadata: {{ name: looping }}\nb: {value}\n");
                    let files = looping(&[&schema], Box::leak(app.into_boxed_str()));
                    let codes: Vec<_> = analyze(&load_graph(&ManifestLoader::new(vec![Box::new(Files(files.into_iter().collect()))]), "/app/telo.yaml").expect("graph loads"))
                        .into_iter()
                        .filter_map(|finding| finding.code.filter(|code| code != "KIND_IMPLEMENTATION_MISSING"))
                        .collect();
                    done.send((format!("{keyword}: {value}"), codes)).expect("the test is waiting");
                }
            }
        });
        for _ in 0..15 {
            let (case, codes) = answered.recv_timeout(std::time::Duration::from_secs(120)).expect("the analysis of each case finishes");
            let expected: &[&str] = if case.contains("name: other") {
                &["SCHEMA_IN_PLACE_CYCLE", "INVALID_REFERENCE_FORM"]
            } else if case.contains("!cel") {
                &["SCHEMA_IN_PLACE_CYCLE", "CEL_IN_NON_EVAL_FIELD"]
            } else {
                &["SCHEMA_IN_PLACE_CYCLE"]
            };
            assert_eq!(codes, expected, "{case}");
        }
    }

    /// Another compile failure of a schema recursing in place is no part of its cycle.
    #[test]
    fn keeps_the_compile_error_of_a_reference_naming_nothing_beside_a_cycle() {
        let schema = format!("{{ type: object, properties: {{ gone: {{ $ref: '#/$defs/Gone' }}, part: {{ $ref: '#/$defs/A' }} }}, {PAIR} }}");
        let files = looping(&[&schema], "");
        assert_eq!(
            messages(&files, "SCHEMA_COMPILE_ERROR"),
            ["Telo.Definition/Looping: definition schema failed to compile: can't resolve reference #/$defs/Gone from id #"]
        );
        assert_eq!(messages(&files, "SCHEMA_IN_PLACE_CYCLE").len(), 1);
    }

    /// A cycle is found at the first kind document of a name, so a second one is refused as not
    /// compiling.
    #[test]
    fn refuses_a_second_kind_document_of_one_name_whose_schema_recurses_in_place() {
        let files = looping(&["{ type: object }", &format!("{{ type: object, properties: {{ part: {{ $ref: '#/$defs/A' }} }}, {PAIR} }}")], "");
        assert_eq!(
            messages(&files, "SCHEMA_COMPILE_ERROR"),
            ["Telo.Definition/Looping: definition schema failed to compile: it nests past what this engine can follow: nest it less deeply."]
        );
        assert!(messages(&files, "SCHEMA_IN_PLACE_CYCLE").is_empty());
    }

    /// A `!ref` naming nothing holds no reference its slot accepts; one the grammar refuses, or
    /// indexing a family member, is Node's `REF_MEMBER_INVALID` alone.
    #[test]
    fn judges_an_unresolved_reference_and_leaves_a_refused_one() {
        let app = "kind: Telo.Application\nmetadata: { name: App }\ntargets: [!ref nowhere, !ref \"stores[each.key]\", { ref: !ref \"a b\" }]\n";
        assert_eq!(
            messages(&[("/app/telo.yaml", app)], "SCHEMA_VIOLATION"),
            ["Telo.Application/App: /targets/0 matches no alternative — expected a string, or one with 'kind', or one with 'name', or one with 'ref', or one with 'invoke'"]
        );
    }

    /// An abstract is judged as written: a tag at its schema's keyword is a mapping there, where a
    /// definition's stands in as the type its tag makes.
    #[test]
    fn judges_an_abstract_as_written() {
        let kind = |kind: &str| -> &'static str {
            Box::leak(
                format!("kind: Telo.Library\nmetadata: {{ name: Lib }}\n---\nkind: {kind}\nmetadata: {{ name: A }}\nextends: Telo.Operation\nschema: {{ type: object, title: !interpolate \"t\" }}\n")
                    .into_boxed_str(),
            )
        };
        assert_eq!(messages(&[("/app/telo.yaml", kind("Telo.Abstract"))], "SCHEMA_VIOLATION"), ["Telo.Abstract/A: /schema/title must be string"]);
        assert!(messages(&[("/app/telo.yaml", kind("Telo.Definition"))], "SCHEMA_VIOLATION").is_empty());
    }

    /// An inline declaration at a slot unioning a value branch is judged where the value holds an
    /// expression as where it is all literal: the expression stands in as the branch's own type.
    #[test]
    fn judges_an_inline_declaration_whose_slot_value_holds_an_expression() {
        let weighted = |weight: &str| -> &'static str {
            Box::leak(
                format!("kind: Telo.Application\nmetadata: {{ name: App }}\n---\nkind: Telo.Definition\nmetadata: {{ name: Weighted }}\nextends: Telo.Operation\nschema:\n  type: object\n  properties:\n    target:\n      anyOf:\n        - x-telo-ref: {{ kind: Telo.Operation, use: call }}\n        - {{ type: object, required: [weight], properties: {{ kind: {{ type: string }}, weight: {{ type: number }} }} }}\n---\nkind: Self.Weighted\nmetadata: {{ name: w }}\ntarget: {{ kind: Nope.Tagged, weight: {weight} }}\n")
                    .into_boxed_str(),
            )
        };
        assert_eq!(nested_undefined(&[("/app/telo.yaml", weighted("1"))]), [Some("target.kind".to_string())]);
        assert_eq!(nested_undefined(&[("/app/telo.yaml", weighted("!cel \"1\""))]), [Some("target.kind".to_string())]);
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

    /// A named shape's slots are judged in an entry that writes no choice, and an entry writing one
    /// is not read (3e-19): the shape's own findings are silent there.
    #[test]
    fn judges_the_slots_of_a_named_shape_unless_the_entry_writes_a_choice() {
        let shape = "kind: Telo.JsonSchema\nmetadata: { name: Holder }\nschema: { type: object, properties: { store: { x-telo-ref: { kind: Nowhere.Thing, use: dependency } }, bare: { x-telo-ref: { kind: Telo.Operation } } } }\n";
        let plain = format!("kind: Telo.Application\nmetadata: {{ name: App }}\n---\n{shape}");
        let choosing = format!("{plain}---\nkind: Telo.Sequence\nmetadata: {{ name: main }}\nsteps: !if {{ if: true, then: [], else: [] }}\n");
        let (plain, choosing): (&'static str, &'static str) = (Box::leak(plain.into_boxed_str()), Box::leak(choosing.into_boxed_str()));
        assert_eq!(messages(&[("/app/telo.yaml", plain)], "X_TELO_REF_UNRESOLVED").len(), 1);
        assert_eq!(messages(&[("/app/telo.yaml", plain)], "X_TELO_REF_MISSING_USE").len(), 1);
        assert!(messages(&[("/app/telo.yaml", choosing)], "X_TELO_REF_UNRESOLVED").is_empty());
        assert!(messages(&[("/app/telo.yaml", choosing)], "X_TELO_REF_MISSING_USE").is_empty());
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

    /// The reference verdicts of the entry `/app/telo.yaml`, each as `<path>: <message>`, and each
    /// place none is made of, as its path and why.
    fn references(files: &[(&'static str, &'static str)]) -> (Vec<String>, Vec<(Option<String>, SiteUnread)>) {
        let loader = ManifestLoader::new(vec![Box::new(Files(files.iter().copied().collect()))]);
        let graph = load_graph(&loader, "/app/telo.yaml").expect("graph loads");
        let registered = register_loaded_graph(&graph);
        let registration = &registered.registration;
        let announced = announced_shape_reader(&graph, registration, &registered.flattened);
        let reach = DefinitionReferenceReach::new(&registration.registry, &registration.aliases, &registration.aliases_by_module, &announced);
        let set = analyzed_set(&graph, registration, &reach, &registered.flattened).expect("an analyzed set");
        let members = set.scope_members();
        let shapes = plain_shape_reader(&graph, &registered, Some(&set));
        let found = reference_findings(&graph, &registered, &set, &members, &shapes);
        let message = |d: AnalysisDiagnostic| format!("{}: {}", d.data.and_then(|data| data.path).unwrap_or_default(), d.message);
        (found.diagnostics.into_iter().map(message).collect(), found.unread.into_iter().map(|site| (site.path, site.why)).collect())
    }

    /// An application of a kind `Router` with two operation slots and steps, `rest` after it.
    fn routed(rest: &str) -> &'static str {
        Box::leak(
            format!("kind: Telo.Application\nmetadata: {{ name: App }}\nimports: {{ Lib: ../lib }}\n---\nkind: Telo.Definition\nmetadata: {{ name: Router }}\nextends: Telo.Operation\nschema: {{ type: object, properties: {{ handler: {{ x-telo-ref: {{ kind: Telo.Operation, use: call }} }}, other: {{ x-telo-ref: {{ kind: Telo.Operation, use: call }} }} }} }}\n---\n{rest}").into_boxed_str(),
        )
    }

    const NOTHING_EXPORTED: &str = "kind: Telo.Library\nmetadata: { name: Lib }\n";

    /// A name of a scoped `Telo.Import` is left unread (3b-7c), so nothing is said of it, while a
    /// name nothing declares is a miss.
    #[test]
    fn says_nothing_of_a_reference_resolution_left_unread() {
        let app = routed("kind: Telo.Sequence\nmetadata: { name: main }\nwith:\n  - { kind: Telo.Import, metadata: { name: Inner }, source: ../lib }\n  - { kind: Self.Router, metadata: { name: member }, handler: !ref Inner.gone }\nsteps:\n  - { name: scoped, invoke: !ref Inner.gone }\n  - { name: miss, invoke: !ref gone }\n");
        let (found, unread) = references(&[("/app/telo.yaml", app), ("/lib/telo.yaml", NOTHING_EXPORTED)]);
        assert_eq!(found, ["steps[1].invoke: Telo.Sequence/main: step invoke at 'steps[1].invoke' → resource 'gone' not found"]);
        let scoped = || SiteUnread::Reference(SiteReferenceUnread::Unresolved(ReferenceUnread::ScopedImport));
        assert_eq!(unread, [(Some("handler".to_string()), scoped()), (Some("steps[0].invoke".to_string()), scoped())]);
    }

    /// A name a declaration left whole writes inline is not said to be missing, at a slot and at a
    /// step alike, while any other name is.
    #[test]
    fn says_nothing_of_a_miss_beside_a_declaration_left_whole() {
        let files = |branch: &str| {
            let app = routed(&format!("kind: Telo.NeedType\nmetadata: {{ name: Db }}\nfields: {{ url: {{ type: string }} }}\n---\nkind: Telo.Definition\nmetadata: {{ name: Plain }}\nextends: Telo.Type\nschema: {{ type: object, required: [url] }}\n---\nkind: Telo.Definition\nmetadata: {{ name: Holder }}\nextends: Telo.Operation\nschema: {{ type: object, properties: {{ handler: {{ anyOf: [{{ x-telo-ref: {{ kind: Telo.Operation, use: call }} }}, {{ $ref: 'telo://Self/{branch}' }}] }} }} }}\n---\nkind: Self.Holder\nmetadata: {{ name: holder }}\nhandler: {{ kind: Self.Router, metadata: {{ name: drawn }} }}\n---\nkind: Self.Router\nmetadata: {{ name: router }}\nhandler: !ref drawn\n---\nkind: Telo.Sequence\nmetadata: {{ name: main }}\nsteps: [{{ name: call, invoke: !ref drawn }}, {{ name: miss, invoke: !ref gone }}]\n"));
            [("/app/telo.yaml", app), ("/lib/telo.yaml", NOTHING_EXPORTED)]
        };
        let gone = ["steps[1].invoke: Telo.Sequence/main: step invoke at 'steps[1].invoke' → resource 'gone' not found"];
        let (found, unread) = references(&files("Plain"));
        assert_eq!(found, gone);
        assert_eq!(unread, []);
        let (found, unread) = references(&files("Db"));
        assert_eq!(found, gone);
        let undrawn = |path: &str| (Some(path.to_string()), SiteUnread::UndrawnNames(HolderUnread::ValueBranch(Synthesized::NeedType)));
        let holder = (Some("handler".to_string()), SiteUnread::ValueBranch(Synthesized::NeedType));
        assert_eq!(unread, [holder, undrawn("handler"), undrawn("steps[0].invoke")]);
    }

    /// Node resolves the name it generates for an unnamed declaration as any other, so one of a
    /// declaration left whole (3e-20) is not said to be missing either: a slot's by its keys, a step's
    /// by the kind running the body and the step's path, the body's field ending in digits or not, one
    /// beneath by both.
    #[test]
    fn says_nothing_of_a_name_generated_beneath_a_declaration_left_whole() {
        let app = routed("kind: Telo.NeedType\nmetadata: { name: Db }\nfields: { url: { type: string } }\n---\nkind: Telo.Definition\nmetadata: { name: Holder }\nextends: Telo.Operation\nschema: { type: object, properties: { target: { anyOf: [{ x-telo-ref: { kind: Telo.Operation, use: call } }, { $ref: 'telo://Self/Db' }] } } }\n---\nkind: Self.Holder\nmetadata: { name: holder }\ntarget:\n  kind: Telo.Sequence\n  steps:\n    - name: guarded\n      if: !cel \"true\"\n      then: [{ name: go, invoke: { kind: Self.Router, handler: { kind: Self.Router } } }]\n---\nkind: Telo.Sequence\nmetadata: { name: main }\nsteps:\n  - { name: a, invoke: !ref holder_target }\n  - { name: b, invoke: !ref SequenceHolderTargetSteps0Then0Go }\n  - { name: c, invoke: !ref SequenceHolderTargetSteps0Then0Go_handler }\n  - { name: d, invoke: !ref holder_other }\n  - { name: e, invoke: !ref SequenceHolderTargetSteps1Then0Go }\n  - { name: f, invoke: !ref Steps2QSteps20Stop }\n---\nkind: Telo.Definition\nmetadata: { name: Steps2 }\nextends: Telo.Operation\nschema: { type: object, properties: { steps2: { type: array, items: { $ref: 'telo://manifest#/$defs/Step' } }, handler: { anyOf: [{ x-telo-ref: { kind: Telo.Operation, use: call } }, { $ref: 'telo://Self/Db' }] } } }\n---\nkind: Self.Steps2\nmetadata: { name: q }\nhandler: { kind: Self.Router }\nsteps2: [{ name: stop, invoke: { kind: Self.Router } }]\n");
        let (found, unread) = references(&[("/app/telo.yaml", app), ("/lib/telo.yaml", NOTHING_EXPORTED)]);
        let missing = |step: usize, name: &str| format!("steps[{step}].invoke: Telo.Sequence/main: step invoke at 'steps[{step}].invoke' → resource '{name}' not found");
        assert_eq!(found, [missing(3, "holder_other"), missing(4, "SequenceHolderTargetSteps1Then0Go")]);
        let undrawn = |step: usize| (Some(format!("steps[{step}].invoke")), SiteUnread::UndrawnNames(HolderUnread::ValueBranch(Synthesized::NeedType)));
        let holder = |path: &str| (Some(path.to_string()), SiteUnread::ValueBranch(Synthesized::NeedType));
        assert_eq!(unread, [holder("target"), holder("handler"), undrawn(0), undrawn(1), undrawn(2), undrawn(5)]);
    }

    /// A step is judged, as a slot is, only in a declaration with a name, the empty text included.
    #[test]
    fn judges_no_step_of_a_declaration_with_no_name() {
        let app = routed("kind: Telo.Sequence\nmetadata: {}\nsteps: [{ name: a, invoke: !ref gone }, { name: b, invoke: { x: 1 } }]\n---\nkind: Telo.Sequence\nmetadata: { name: \"\" }\nsteps: [{ name: a, invoke: !ref lost }]\n");
        let (found, unread) = references(&[("/app/telo.yaml", app), ("/lib/telo.yaml", NOTHING_EXPORTED)]);
        assert_eq!(found, ["steps[0].invoke: Telo.Sequence/: step invoke at 'steps[0].invoke' → resource 'lost' not found"]);
        assert_eq!(unread, []);
    }

    /// A shape a declaration left whole (3e-20) writes inline is not read, whatever names it: a
    /// contract the model of a value declares, and a schema reaching it in a library that forwards
    /// nothing. A shape nothing writes is missing beside it.
    #[test]
    fn says_nothing_of_a_shape_written_in_a_declaration_left_whole() {
        const HOLDS_A_SHAPE: &str = "kind: Telo.NeedType\nmetadata: { name: Db }\nfields: { url: { type: string } }\n---\nkind: Telo.Definition\nmetadata: { name: Shaped }\nextends: Telo.Operation\nschema: { type: object, properties: { shape: { x-telo-ref: { kind: Telo.Type, use: schema } }, target: { anyOf: [{ x-telo-ref: { kind: Telo.Operation, use: call } }, { $ref: 'telo://Self/Db' }] } } }\n---\nkind: Self.Shaped\nmetadata: { name: shaped }\ntarget: { kind: Telo.Value, value: 1 }\nshape: { kind: Telo.JsonSchema, metadata: { name: Drawn }, schema: { type: object, required: [url] } }\n";
        let need = || HolderUnread::ValueBranch(Synthesized::NeedType);
        let app = routed(&format!("{HELD_TO_A_MODEL}{HOLDS_A_SHAPE}---\nkind: Telo.Sequence\nmetadata: {{ name: reads }}\ninputType: !ref Drawn\nsteps: []\n---\nkind: Self.Holder\nmetadata: {{ name: holder }}\nmodel: !ref reads\nvalue: {{}}\n"));
        let (found, unread) = references(&[("/app/telo.yaml", app), ("/lib/telo.yaml", NOTHING_EXPORTED)]);
        assert_eq!(found, Vec::<String>::new());
        assert_eq!(unread.last(), Some(&(Some("value".to_string()), SiteUnread::InstanceShape(TypeFieldUnread::UndrawnNames(need())))));

        let library: &'static str = Box::leak(format!("{NOTHING_EXPORTED}---\n{HOLDS_A_SHAPE}").into_boxed_str());
        let app = routed("kind: Telo.Definition\nmetadata: { name: Priced }\nextends: Telo.Operation\ninputType: Drawn\nschema: { type: object, properties: { drawn: { $ref: 'telo://Lib/Drawn' }, gone: { $ref: 'telo://Lib/Gone' } } }\n");
        let files = [("/app/telo.yaml", app), ("/lib/telo.yaml", library)];
        let (found, unread) = references(&files);
        assert_eq!(found, ["schema.properties.gone.$ref: Telo.Definition/Priced: schema $ref 'telo://Lib/Gone' resolves to module 'Lib', which declares no Telo.Type named 'Gone'."]);
        let shape = SiteUnread::Reach(ReachUnread::Shape(Unread::HolderReach(Box::new(need()))));
        assert_eq!(unread, [(Some("schema.properties.drawn.$ref".to_string()), shape), (Some("inputType".to_string()), SiteUnread::UndrawnNames(need()))]);
        assert_eq!(messages(&files, "SCHEMA_COMPILE_ERROR"), ["Telo.Definition/Priced: definition schema failed to compile: can't resolve reference telo:Lib/Gone from id #"]);
    }

    /// An author's own `metadata` key is data, whatever a library's inline declarations are told by
    /// while its documents are selected.
    #[test]
    fn keeps_an_authors_metadata_key_beside_a_named_inline_declaration() {
        let library = "kind: Telo.Library\nmetadata: { name: Lib }\nexports: { resources: [marked, outer, inner] }\n---\nkind: Telo.Definition\nmetadata: { name: Router }\nextends: Telo.Operation\nschema: { type: object, properties: { handler: { x-telo-ref: { kind: Telo.Operation, use: call } } } }\n---\nkind: Self.Router\nmetadata: { name: marked, xTeloNamedInline: 0 }\n---\nkind: Self.Router\nmetadata: { name: outer }\nhandler: { kind: Self.Router, metadata: { name: inner } }\n";
        let app = routed("kind: Self.Router\nmetadata: { name: router }\nhandler: !ref Lib.marked\nother: !ref Lib.inner\n");
        let files = [("/app/telo.yaml", app), ("/lib/telo.yaml", library)];
        assert_eq!(references(&files), (Vec::new(), Vec::new()));
        let set = analyzed(&files);
        assert_eq!(root_named(&set, "marked")["metadata"]["xTeloNamedInline"], 0);
        assert_eq!(root_named(&set, "outer")["handler"]["source"], "inner");
    }

    /// A kind `Holder` whose `value` is held to what `model` declares at its `inputType`.
    const HELD_TO_A_MODEL: &str = "kind: Telo.Definition\nmetadata: { name: Holder }\nextends: Telo.Operation\nschema: { type: object, properties: { model: { x-telo-ref: { kind: Telo.Operation, use: call } }, value: { x-telo-schema-from: model/inputType } } }\n---\n";

    /// A shape named in a scope's member is that scope's own, whatever the module declares under its
    /// name.
    #[test]
    fn holds_a_value_to_the_shape_of_the_scope_its_model_stands_in() {
        let app = routed(&format!("{HELD_TO_A_MODEL}kind: Telo.JsonSchema\nmetadata: {{ name: Order }}\nschema: {{ type: object, required: [outer] }}\n---\nkind: Telo.Sequence\nmetadata: {{ name: main }}\nwith:\n  - {{ kind: Telo.JsonSchema, metadata: {{ name: Order }}, schema: {{ type: object, required: [inner] }} }}\n  - {{ kind: Telo.Sequence, metadata: {{ name: member }}, inputType: !ref Order, steps: [] }}\n  - {{ kind: Self.Holder, metadata: {{ name: inside }}, model: !ref member, value: {{}} }}\nsteps: [{{ name: call, invoke: !ref inside }}]\n"));
        let (found, unread) = references(&[("/app/telo.yaml", app), ("/lib/telo.yaml", NOTHING_EXPORTED)]);
        assert_eq!(found, ["value: Self.Holder/inside: 'value' does not match the schema 'member' declares at '/inputType': / is missing required property 'inner'"]);
        assert_eq!(unread, []);
    }

    /// Where the shape a model declares is not read (3d-17), nothing is said of the value: its kind
    /// is no answer in its place.
    #[test]
    fn says_nothing_of_a_value_held_to_a_shape_that_is_not_read() {
        let app = routed(&format!("{HELD_TO_A_MODEL}kind: Telo.Definition\nmetadata: {{ name: Columns }}\nextends: Telo.Type\nschema: {{ type: object, properties: {{ columns: {{ type: object }} }}, x-telo-synthesized-schema: {{ from: /columns }} }}\n---\nkind: Self.Columns\nmetadata: {{ name: Row }}\ncolumns: {{}}\n---\nkind: Telo.Sequence\nmetadata: {{ name: reads }}\ninputType: !ref Row\nsteps: []\n---\nkind: Self.Holder\nmetadata: {{ name: holder }}\nmodel: !ref reads\nvalue: {{}}\n"));
        let (found, unread) = references(&[("/app/telo.yaml", app), ("/lib/telo.yaml", NOTHING_EXPORTED)]);
        assert_eq!(found, Vec::<String>::new());
        assert_eq!(unread, [(Some("value".to_string()), SiteUnread::InstanceShape(TypeFieldUnread::DerivedShape))]);
    }

    /// A shape a library's choice declares (3e-19) is not said to be missing, while one its documents
    /// do not write is.
    #[test]
    fn says_nothing_of_a_shape_a_library_chooses() {
        let library = "kind: Telo.Library\nmetadata: { name: Lib }\nvariables: { flag: { type: boolean } }\nexports: { resources: [Price] }\n---\n!if\nmetadata: { name: Price }\nif: !cel 'variables.flag'\nthen: { kind: Telo.JsonSchema, schema: { type: object } }\n";
        let app = routed("kind: Telo.Definition\nmetadata: { name: Priced }\nextends: Telo.Operation\nschema: { type: object, properties: { price: { $ref: 'telo://Lib/Price' } } }\n");
        let (found, unread) = references(&[("/app/telo.yaml", app), ("/lib/telo.yaml", library)]);
        let at = Some("schema.properties.price.$ref".to_string());
        assert_eq!((found, unread), (Vec::new(), vec![(at.clone(), SiteUnread::Reference(SiteReferenceUnread::ChosenExport))]));
        let (found, unread) = references(&[("/app/telo.yaml", app), ("/lib/telo.yaml", NOTHING_EXPORTED)]);
        assert_eq!(found, [format!("{}: Telo.Definition/Priced: schema $ref 'telo://Lib/Price' resolves to module 'Lib', which declares no Telo.Type named 'Price'.", at.unwrap())]);
        assert_eq!(unread, []);
    }

    /// A function where a callable abstract is named may fit it by its signature, which is not read
    /// (3c-11); at a slot of another role it is a mismatch.
    #[test]
    fn says_nothing_of_a_function_where_a_callable_abstract_is_named() {
        let app = routed("kind: Telo.Abstract\nmetadata: { name: Judge }\nextends: Telo.Callable\nparams: [{ name: value, schema: { type: string } }]\nreturns: { schema: { type: boolean } }\n---\nkind: Telo.Function\nmetadata: { name: isBlank }\nparams: [{ name: value, schema: { type: string } }]\nreturns: { schema: { type: boolean } }\nbody: !cel \"value == ''\"\n---\nkind: Telo.Definition\nmetadata: { name: Judged }\nextends: Telo.Operation\nschema: { type: object, properties: { judge: { x-telo-ref: { kind: Self.Judge, use: dependency } } } }\n---\nkind: Self.Judged\nmetadata: { name: judged }\njudge: !ref isBlank\n---\nkind: Self.Router\nmetadata: { name: router }\nhandler: !ref isBlank\n");
        let (found, unread) = references(&[("/app/telo.yaml", app), ("/lib/telo.yaml", NOTHING_EXPORTED)]);
        assert_eq!(found, ["handler: Self.Router/router: reference at 'handler' → 'Telo.Function' extends 'Telo.Callable', not 'Telo.Operation'"]);
        assert_eq!(unread, [(Some("judge".to_string()), SiteUnread::Signature)]);
    }

    /// An expression at a slot is not judged (3c-9); a tag no engine evaluates, and a bare
    /// `self.<path>` forward, is held to the slot as any value is.
    #[test]
    fn judges_a_tag_at_a_slot_only_where_no_expression_stands_there() {
        for (value, judged) in [("!cel '1'", false), ("!interpolate 'a'", false), ("!literal 'a'", true), ("!cel 'self.other'", true)] {
            let app = routed(&format!("kind: Self.Router\nmetadata: {{ name: router }}\nhandler: {value}\n"));
            let (found, unread) = references(&[("/app/telo.yaml", app), ("/lib/telo.yaml", NOTHING_EXPORTED)]);
            let refused = "handler: Self.Router/router: the value at 'handler' is not one this slot accepts. It takes !ref <name> naming a resource of a kind extending Telo.Operation; or an inline declaration { kind: <a kind extending Telo.Operation>, … }.";
            let expected = if judged { (vec![refused.to_string()], Vec::new()) } else { (Vec::new(), vec![(Some("handler".to_string()), SiteUnread::Computed)]) };
            assert_eq!((found, unread), expected, "{value}");
        }
    }

    /// An export a library's choice declares (3e-19) is one this analysis does not hold, where one
    /// it writes inline at a slot is an export as any other and one it does not write is a miss.
    #[test]
    fn says_nothing_of_an_export_it_does_not_hold() {
        let library = "kind: Telo.Library\nmetadata: { name: Lib }\nvariables: { flag: { type: boolean } }\nexports: { resources: [chosen, inner, gone] }\n---\nkind: Telo.Definition\nmetadata: { name: Router }\nextends: Telo.Operation\nschema: { type: object, properties: { handler: { x-telo-ref: { kind: Telo.Operation, use: call } } } }\n---\nkind: Self.Router\nmetadata: { name: outer }\nhandler: { kind: Self.Router, metadata: { name: inner } }\n--- !if\nmetadata: { name: chosen }\nif: !cel \"variables.flag\"\nthen: { kind: Self.Router }\nelse: { kind: Self.Router }\n";
        let app = routed("kind: Self.Router\nmetadata: { name: router }\nhandler: !ref Lib.chosen\nother: !ref Lib.inner\n---\nkind: Telo.Sequence\nmetadata: { name: main }\nsteps: [{ name: chosen, invoke: !ref Lib.chosen }, { name: inner, invoke: !ref Lib.inner }, { name: gone, invoke: !ref Lib.gone }]\n");
        let (found, unread) = references(&[("/app/telo.yaml", app), ("/lib/telo.yaml", library)]);
        assert_eq!(found, ["steps[2].invoke: Telo.Sequence/main: step invoke at 'steps[2].invoke' → 'Lib.gone' is not an exported instance of module 'Lib' (reference a declared instance, not a kind)"]);
        let chosen = || SiteUnread::Reference(SiteReferenceUnread::ChosenExport);
        let at = |path: &str, why| (Some(path.to_string()), why);
        assert_eq!(unread, [at("handler", chosen()), at("steps[0].invoke", chosen())]);
    }

    /// What a library exports and writes inline in a declaration left whole (3e-20) may be the export
    /// named, so nothing is said of it, while one it does not write, and one it writes and does not
    /// export, is a miss.
    #[test]
    fn says_nothing_of_an_export_written_in_a_declaration_left_whole() {
        let library = "kind: Telo.Library\nmetadata: { name: Lib }\nexports: { resources: [inner, gone] }\n---\nkind: Telo.NeedType\nmetadata: { name: Db }\nfields: { url: { type: string } }\n---\nkind: Telo.Definition\nmetadata: { name: Holder }\nextends: Telo.Operation\nschema: { type: object, properties: { handler: { anyOf: [{ x-telo-ref: { kind: Telo.Operation, use: call } }, { $ref: 'telo://Self/Db' }] } } }\n---\nkind: Self.Holder\nmetadata: { name: outer }\nhandler: { kind: Telo.Value, metadata: { name: inner }, value: { kind: Telo.Value, metadata: { name: kept }, value: 1 } }\n";
        let app = routed("kind: Self.Router\nmetadata: { name: router }\nhandler: !ref Lib.inner\nother: !ref Lib.gone\n---\nkind: Self.Router\nmetadata: { name: second }\nhandler: !ref Lib.kept\n");
        let (found, unread) = references(&[("/app/telo.yaml", app), ("/lib/telo.yaml", library)]);
        assert_eq!(
            found,
            [
                "other: Self.Router/router: reference at 'other' → 'Lib.gone' is not exported by module 'Lib' (add it to exports.resources)",
                "handler: Self.Router/second: reference at 'handler' → 'Lib.kept' is not exported by module 'Lib' (add it to exports.resources)"
            ]
        );
        assert_eq!(unread, [(Some("handler".to_string()), SiteUnread::InlineExport(HolderUnread::ValueBranch(Synthesized::NeedType)))]);
    }

    /// Hides what a refused `__ref` key causes — at its slot, and in the declaration drawn out of it
    /// — and nothing a refused `{ kind, name }` causes.
    #[test]
    fn hides_what_a_refused_marker_causes_and_nothing_a_legacy_form_does() {
        let codes = |handler: &str| -> Vec<String> {
            let app = routed(&format!("kind: Telo.Definition\nmetadata: {{ name: Store }}\nextends: Telo.Provider\n---\nkind: Self.Router\nmetadata: {{ name: router }}\nhandler: {handler}\n"));
            let loader = ManifestLoader::new(vec![Box::new(Files([("/app/telo.yaml", app), ("/lib/telo.yaml", NOTHING_EXPORTED)].into_iter().collect()))]);
            let found = analyze(&load_graph(&loader, "/app/telo.yaml").expect("graph loads"));
            found.into_iter().filter_map(|d| d.code).filter(|code| code != "KIND_IMPLEMENTATION_MISSING").collect()
        };
        assert_eq!(codes("{ __ref: true, kind: Self.Store, name: gone }"), ["INVALID_REFERENCE_FORM"]);
        assert_eq!(codes("{ __ref: false, kind: Self.Absent }"), ["INVALID_REFERENCE_FORM"]);
        assert_eq!(codes("{ kind: Self.Store, name: gone }"), ["INVALID_REFERENCE_FORM", "REFERENCE_KIND_MISMATCH", "UNRESOLVED_REFERENCE"]);
    }

    /// A resource whose reach is not read (3d-16) is skipped whole by the form check, what no slot
    /// names included, and recorded.
    #[test]
    fn records_a_resource_whose_reference_forms_are_not_read() {
        let forms = |parent: &str| {
            let app = routed(&format!("kind: Telo.KeyedTranslations\nmetadata: {{ name: Texts }}\nkeys: {{}}\n---\nkind: Telo.Definition\nmetadata: {{ name: Child }}\nextends: {parent}\nschema: {{ type: object, properties: {{ handler: {{ x-telo-ref: {{ kind: Telo.Operation, use: call }} }} }} }}\n---\nkind: Self.Child\nmetadata: {{ name: child }}\nhandler: router\ndata: {{ kind: Self.Router, name: router }}\n"));
            let loader = ManifestLoader::new(vec![Box::new(Files([("/app/telo.yaml", app), ("/lib/telo.yaml", NOTHING_EXPORTED)].into_iter().collect()))]);
            let graph = load_graph(&loader, "/app/telo.yaml").expect("graph loads");
            let registered = register_loaded_graph(&graph);
            let DefinitionRegistration { registry, aliases, aliases_by_module, .. } = &registered.registration;
            let shapes = announced_shape_reader(&graph, &registered.registration, &registered.flattened);
            let reach = DefinitionReferenceReach::new(registry, aliases, aliases_by_module, &shapes);
            let found = validate_instance_reference_forms(&registered.flattened, registry, aliases, aliases_by_module, &reach);
            let paths: Vec<_> = found.findings.into_iter().map(|finding| (finding.diagnostic.data.and_then(|data| data.path).unwrap_or_default(), finding.site.is_some())).collect();
            (paths, found.unread)
        };
        assert_eq!(forms("Telo.Operation"), (vec![("handler".to_string(), false), ("data".to_string(), false)], Vec::new()));
        let why = FormUnread::Reach(ReachUnread::SynthesizedKind(Synthesized::KeyedTranslations));
        assert_eq!(forms("Self.Texts"), (Vec::new(), vec![UnreadForm { resource: "Self.Child/child".to_string(), path: None, why }]));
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
        match plain_shape_reader(&graph, &registered, analyzed.as_ref()).answer(id) {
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

    /// A holder whose slot value holds an expression has its `with:` scope members collected, the
    /// declaration extracted from that slot into the scope among them.
    #[test]
    fn collects_the_scope_members_of_a_holder_whose_slot_value_holds_an_expression() {
        let app = amount_held(WEIGHED_HOLDER, "", "Holder", "target: { kind: Self.Weighed, weight: !cel \"1\" }\n");
        let set = analyzed(&[("/app/telo.yaml", app)]);
        let members: Vec<Option<&str>> = set.members.iter().filter_map(|member| crate::normalize_inline_resources::value_at(&set.roots, &member.at)).map(name_of).collect();
        assert_eq!(members, [Some("Amount"), Some("holder_target")]);
    }

    /// A shape a holder's scope declares is read whether the holder's slot value holds an
    /// expression or a literal, so a kind reaching into it at a pointer naming nothing is refused,
    /// as Node refuses it.
    #[test]
    fn judges_a_shape_a_holder_whose_slot_value_holds_an_expression_declares() {
        let computed = amount_held(WEIGHED_HOLDER, "", "Holder", "target: { kind: Self.Weighed, weight: !cel \"1\" }\n");
        assert_eq!(messages(&[("/app/telo.yaml", computed)], "SCHEMA_COMPILE_ERROR"), [AMOUNT_ABSENT]);
        let literal = amount_held(WEIGHED_HOLDER, "", "Holder", "target: { kind: Self.Weighed, weight: 1 }\n");
        assert_eq!(messages(&[("/app/telo.yaml", literal)], "SCHEMA_COMPILE_ERROR"), [AMOUNT_ABSENT]);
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

    /// `Holder`, whose slot `target` unions a reference with `branch`, beside a need type `Db`.
    fn holder_unioning(branch: &str) -> String {
        format!(
            "kind: Telo.NeedType\nmetadata: {{ name: Db }}\nfields: {{ url: {{ type: string }} }}\n---\nkind: Telo.Definition\nmetadata: {{ name: Holder }}\nextends: Telo.Operation\nschema:\n  type: object\n  properties:\n    target:\n      anyOf:\n        - x-telo-ref: {{ kind: Telo.Operation, use: call }}\n        - {branch}\n---\n"
        )
    }

    /// Beside a holder of the entry module skipped for a value branch reaching a need type (3e-20),
    /// the kind `Priced` writing `references`.
    fn beside_a_skipped_holder(references: &str) -> [(&'static str, &'static str); 2] {
        let holder = holder_unioning("$ref: 'telo://Self/Db'");
        let app = Box::leak(
            format!(
                "kind: Telo.Application\nmetadata: {{ name: App }}\nimports: {{ Lib: ../lib }}\n---\n{holder}kind: Self.Holder\nmetadata: {{ name: holder }}\ntarget: {{ kind: Telo.Sequence, steps: [] }}\n---\nkind: Telo.JsonSchema\nmetadata: {{ name: Other }}\nschema: {{ type: object }}\n---\nkind: Telo.Definition\nmetadata: {{ name: Priced }}\nextends: Telo.Operation\nschema: {{ type: object, properties: {{ {references} }} }}\n"
            )
            .into_boxed_str(),
        );
        let files = [("/app/telo.yaml", &*app), ("/lib/telo.yaml", "kind: Telo.Library\nmetadata: { name: Lib }\n")];
        assert_eq!(holder_unread(&files, "holder"), Some(HolderUnread::ValueBranch(Synthesized::NeedType)));
        files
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

    /// A scoped `Telo.Import` inside a declaration extracted from a holder words the kind spelled
    /// through it, an expression beside it standing in; inside a holder skipped whole it is not
    /// indexed, so the kind its alias could name is not judged.
    #[test]
    fn leaves_a_kind_unjudged_where_a_skipped_holder_may_hold_its_scoped_import() {
        const WEIGHTED: &str = "{ type: object, required: [weight], additionalProperties: false, properties: { kind: { type: string }, weight: { type: number } } }";
        let undefined = |branch: &str, weight: &str| {
            let holder = holder_unioning(branch);
            let app: &'static str = Box::leak(
                format!("kind: Telo.Application\nmetadata: {{ name: App }}\n---\n{holder}kind: Self.Holder\nmetadata: {{ name: holder }}\ntarget:\n  kind: Telo.Sequence\n{weight}  with:\n    - kind: Telo.Import\n      metadata: {{ name: Lib }}\n      source: ../lib\n  steps: []\n---\nkind: Lib.Thing\nmetadata: {{ name: thing }}\n")
                    .into_boxed_str(),
            );
            undefined_kinds(&[("/app/telo.yaml", app)])
        };
        let worded = [(Some("kind".to_string()), "Kind 'Lib.Thing': 'Lib' is a Telo.Import declared in the `with:` scope of 'holder_target', which gives that scope its exported instances (`!ref Lib.<name>`, `resources.Lib.<name>`) and no kinds or functions. To use its kinds or functions, import that module under 'imports:'.".to_string())];
        assert_eq!(undefined(WEIGHTED, "  weight: 1\n"), worded);
        assert_eq!(undefined(WEIGHTED, "  weight: !cel \"1\"\n"), worded);
        assert!(undefined("$ref: 'telo://Self/Db'", "").is_empty());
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

    /// The default of a library's own entry is held to its declaration with the defaults beneath it
    /// filled: one that fills itself again never finishes, one that completes a required member
    /// says nothing, and a relative host path a nested one fills is refused where it is written.
    #[test]
    fn fills_the_default_of_a_librarys_entry_before_it_is_judged() {
        let library = "kind: Telo.Library\nmetadata: { name: Lib }\nvariables:\n  tree: { type: object, allOf: [{ properties: { a: { default: {} } } }, { properties: { a: { $ref: '#' } } }], default: {} }\n  server: { type: object, required: [port], properties: { port: { type: integer, default: 80 } }, default: {} }\n  files: { type: object, properties: { root: { type: string, x-telo-type: Telo.HostPath, default: data } }, default: {} }\n";
        let files = [("/app/telo.yaml", library)];
        assert_eq!(
            messages(&files, "SCHEMA_NESTING_EXCEEDED"),
            ["Telo.Library/Lib: the default of variables.tree cannot be validated — validating it nests past what this engine can follow: nest it less deeply."]
        );
        assert_eq!(messages(&files, "DEFAULT_INVALID"), Vec::<String>::new());
    }

    /// A kind descending from a synthesized one has the fields its synthesis gives it, which are not
    /// known here: neither a child's `base:` nor its own fields are held to its closed schema.
    #[test]
    fn judges_nothing_against_the_closed_schema_of_a_synthesized_kinds_child() {
        let need = "kind: Telo.NeedType\nmetadata: { name: Root }\nfields: { url: { type: string } }\nrequired: [url]\n";
        let keyed = "kind: Telo.KeyedTranslations\nmetadata: { name: Root }\nkeys: { title: { type: object } }\n";
        for (root, field) in [(need, "fields"), (keyed, "messages")] {
            let app: &'static str = Box::leak(
                format!("kind: Telo.Application\nmetadata: {{ name: App }}\n---\n{root}---\nkind: Telo.Definition\nmetadata: {{ name: Closed }}\nextends: Self.Root\ncontrollers: ['pkg:npm/closed@1.0.0']\nschema: {{ type: object, additionalProperties: false }}\n---\nkind: Telo.Definition\nmetadata: {{ name: Mapped }}\nextends: Self.Closed\nbase: {{ {field}: {{ url: !cel 'self.url' }} }}\nschema: {{ type: object, properties: {{ url: {{ type: string }} }} }}\n---\nkind: Telo.Definition\nmetadata: {{ name: Merged }}\nextends: Self.Closed\nschema: {{ type: object, properties: {{ {field}: {{ type: object }} }} }}\n").into_boxed_str(),
            );
            let files = [("/app/telo.yaml", app)];
            assert_eq!(messages(&files, "BASE_UNKNOWN_FIELD"), Vec::<String>::new());
            assert_eq!(messages(&files, "EXTENDS_CLOSED_PARENT_ADDS_FIELD"), Vec::<String>::new());
        }
    }

    /// An expression at a slot whose schema asks for a value too large to build is not judged, and
    /// what stands beside it is.
    #[test]
    fn judges_what_stands_beside_an_expression_too_large_to_stand_in_for() {
        let app = "kind: Telo.Application\nmetadata: { name: App }\n---\nkind: Telo.Definition\nmetadata: { name: Holder }\nextends: Telo.Provider\nschema: { type: object, properties: { a: { type: string, minLength: 100000000000000000 }, b: { type: integer } } }\n---\nkind: Self.Holder\nmetadata: { name: held }\na: !cel \"'x'\"\nb: x\n";
        assert_eq!(messages(&[("/app/telo.yaml", app)], "SCHEMA_VIOLATION"), ["Self.Holder (App.Holder)/held: /b must be integer"]);
    }

    /// `<<value>>` of `document`, written plainly and as either branch of a choice.
    fn plain_and_chosen(document: &str) -> [&'static str; 2] {
        let app = |write: &dyn Fn(&str) -> String| -> &'static str {
            let (before, rest) = document.split_once("<<").expect("a marked value");
            let (value, after) = rest.split_once(">>").expect("a marked value");
            Box::leak(
                format!("kind: Telo.Application\nmetadata: {{ name: App }}\nvariables: {{ wide: {{ env: WIDE, type: boolean }} }}\n---\nkind: Telo.Definition\nmetadata: {{ name: Closed }}\nextends: Telo.Operation\ncontrollers: ['pkg:npm/closed@1.0.0']\nschema: {{ type: object, additionalProperties: false, properties: {{ a: {{ type: integer }} }} }}\n---\n{before}{}{after}\n", write(value)).into_boxed_str(),
            )
        };
        [app(&|value| value.to_string()), app(&|value| format!("!if {{ if: !cel 'variables.wide', then: {value}, else: {value} }}"))]
    }

    /// What is found at or beneath a choice is not reported: Node refuses the choice where it
    /// stands, or reads each branch per configuration.
    #[test]
    fn reports_nothing_at_or_beneath_a_choice() {
        let kind = "kind: Telo.Definition\nmetadata: { name: K }\n";
        for (code, document) in [
            ("EXTENDS_MALFORMED", format!("{kind}extends: <<nope>>\nschema: {{ type: object }}")),
            ("BASE_UNKNOWN_FIELD", format!("{kind}extends: Self.Closed\nbase: <<{{ b: 1 }}>>\nschema: {{ type: object }}")),
            ("BASE_SCHEMA_MISMATCH", format!("{kind}extends: Self.Closed\nbase: {{ a: <<x>> }}\nschema: {{ type: object }}")),
            ("X_TELO_REF_UNRESOLVED", format!("{kind}extends: Telo.Provider\nschema: {{ type: object, properties: {{ s: <<{{ x-telo-ref: {{ kind: Nope.X, use: call }} }}>> }} }}")),
            // A choice in the schema covers the body too.
            (
                "X_TELO_REF_UNRESOLVED",
                format!("{kind}extends: Telo.Operation\nschema: <<{{ type: object }}>>\nresources: [{{ kind: Telo.JsonSchema, metadata: {{ name: x }}, schema: {{ properties: {{ s: {{ x-telo-ref: {{ kind: Nope.X, use: call }} }} }} }} }}]\ninvoke: !ref x"),
            ),
            ("SCHEMA_IN_PLACE_CYCLE", format!("{kind}extends: Telo.Provider\nschema: <<{{ allOf: [{{ $ref: '#' }}] }}>>")),
        ] {
            let [plain, chosen] = plain_and_chosen(&document);
            assert_eq!(messages(&[("/app/telo.yaml", plain)], code).len(), 1, "{code}: {document}");
            assert_eq!(messages(&[("/app/telo.yaml", chosen)], code), Vec::<String>::new(), "{document}");
        }
    }

    /// While the entry writes a choice the named shapes are not read: a cycle a document closes
    /// through its own references is still found, one of a document reaching a shape is not.
    #[test]
    fn finds_a_documents_own_cycle_while_the_shapes_are_not_read() {
        let app = "kind: Telo.Application\nmetadata: { name: App }\nvariables: { wide: { env: WIDE, type: boolean } }\n---\nkind: Telo.Value\nmetadata: { name: chosen }\nvalue: !if { if: !cel 'variables.wide', then: 1, else: 2 }\n---\nkind: Telo.JsonSchema\nmetadata: { name: Shape }\nschema: { type: object }\n---\nkind: Telo.Definition\nmetadata: { name: Own }\nextends: Telo.Provider\nschema: { allOf: [{ $ref: '#' }] }\n---\nkind: Telo.Definition\nmetadata: { name: Reaching }\nextends: Telo.Provider\nschema: { anyOf: [{ $ref: 'telo://Self/Shape' }, { $ref: '#' }] }\n";
        let found = findings(&[("/app/telo.yaml", app)], "SCHEMA_IN_PLACE_CYCLE");
        assert_eq!(found.iter().map(|d| d.data.as_ref().unwrap().resource.as_ref().unwrap().name.as_str()).collect::<Vec<_>>(), ["Own"]);
    }

    /// A kind document a library declares in a scope is judged where the library writes it
    /// literally; one writing a choice is read once per configuration of its importer.
    #[test]
    fn leaves_a_librarys_scoped_kind_document_writing_a_choice_unjudged() {
        let app = "kind: Telo.Application\nmetadata: { name: App }\nimports: { Lib: { source: ../lib, variables: { wide: true } } }\n";
        let lib = |extends: &str| -> &'static str {
            Box::leak(format!("kind: Telo.Library\nmetadata: {{ name: Lib }}\nvariables: {{ wide: {{ type: boolean }} }}\n---\nkind: Telo.Sequence\nmetadata: {{ name: main }}\nsteps: []\nwith:\n  - {{ kind: Telo.Definition, metadata: {{ name: Inner }}, extends: {extends}, zz: 1 }}\n").into_boxed_str())
        };
        assert_eq!(messages(&[("/app/telo.yaml", app), ("/lib/telo.yaml", lib("Telo.Operation"))], "SCHEMA_VIOLATION").len(), 1);
        let chosen = lib("!if { if: !cel 'variables.wide', then: Telo.Operation, else: Telo.Task }");
        assert_eq!(messages(&[("/app/telo.yaml", app), ("/lib/telo.yaml", chosen)], "SCHEMA_VIOLATION"), Vec::<String>::new());
    }

    const BAD_SCOPED_KIND: &str = "---\nkind: Telo.Sequence\nmetadata: { name: main }\nsteps: []\nwith: [{ kind: Telo.Definition, metadata: { name: Inner }, extends: Telo.Nope }]\n";

    /// An application importing two versions of one library, the older first, and what each holds.
    fn with_two_versions(app: &str, old: &str, new: &str) -> [(&'static str, &'static str); 3] {
        let leaked = |text: String| -> &'static str { Box::leak(text.into_boxed_str()) };
        [
            ("/app/telo.yaml", leaked(format!("kind: Telo.Application\nmetadata: {{ name: App }}\nimports: {{ Old: 'oci://r.test/acme@1.0.0', New: 'oci://r.test/acme@1.1.0' }}\n{app}"))),
            ("oci://r.test/acme@1.0.0", leaked(format!("kind: Telo.Library\nmetadata: {{ name: Acme, version: 1.0.0 }}\n{old}"))),
            ("oci://r.test/acme@1.1.0", leaked(format!("kind: Telo.Library\nmetadata: {{ name: Acme, version: 1.1.0 }}\n{new}"))),
        ]
    }

    /// Of two versions of a library, the one reconciliation keeps is judged — its scoped kind
    /// documents and its inputs — and nothing of the one it replaced, nor of a library only that one
    /// reaches.
    #[test]
    fn judges_the_version_reconciliation_keeps() {
        let input = "variables: { tree: { allOf: [{ $ref: '#' }] } }\n";
        for (code, bad) in [("EXTENDS_UNKNOWN_TARGET", BAD_SCOPED_KIND), ("SCHEMA_IN_PLACE_CYCLE", input)] {
            assert_eq!(messages(&with_two_versions("", bad, ""), code), Vec::<String>::new());
            assert_eq!(messages(&with_two_versions("", "", bad), code).len(), 1);
        }
        let deep: &'static str = Box::leak(format!("kind: Telo.Library\nmetadata: {{ name: Deep }}\n{BAD_SCOPED_KIND}").into_boxed_str());
        let [app, old, new] = with_two_versions("", "imports: { Deep: 'oci://r.test/deep@1.0.0' }\n", "");
        assert_eq!(messages(&[app, old, new, ("oci://r.test/deep@1.0.0", deep)], "EXTENDS_UNKNOWN_TARGET"), Vec::<String>::new());
    }

    /// Why a kind was removed is quoted from the version reconciliation keeps, whichever is loaded
    /// first, at a `kind:` and at a slot's constraint; never from the one it replaced.
    #[test]
    fn quotes_a_removed_kind_from_the_version_reconciliation_keeps() {
        let library = |migrations: String| format!("exports: {{ kinds: [Here] }}\n{migrations}---\nkind: Telo.Definition\nmetadata: {{ name: Here }}\nextends: Telo.Operation\n");
        let removal = |reason: &str| library(format!("migrations: {{ GONE_REMOVED: {{ reason: {reason}, rules: [{{ rewrite: Self.Gone, match: {{ type: object, required: [legacy] }}, set: {{ kind: Self.Here }} }}] }} }}\n"));
        let at_kind = "---\nkind: New.Gone\nmetadata: { name: gone }\n";
        let at_ref = "---\nkind: Telo.Definition\nmetadata: { name: K }\nextends: Telo.Provider\nschema: { type: object, properties: { s: { x-telo-ref: { kind: New.Gone, use: call } } } }\n";
        let undeclared = "No Telo.Definition found for kind 'New.Gone': module 'Acme' declares no kind 'Gone'.";
        let newer_first = |[(path, app), old, new]: [(&'static str, &'static str); 3]| -> [(&'static str, &'static str); 3] {
            let swapped = app.replace("Old: 'oci://r.test/acme@1.0.0', New: 'oci://r.test/acme@1.1.0'", "New: 'oci://r.test/acme@1.1.0', Old: 'oci://r.test/acme@1.0.0'");
            assert_ne!(swapped, app);
            [(path, Box::leak(swapped.into_boxed_str())), old, new]
        };
        for (app, place) in [(at_kind, ""), (at_ref, "x-telo-ref at 'schema.properties.s': ")] {
            let files = with_two_versions(app, &removal("older"), &removal("newer"));
            let expected = [format!("{place}{undeclared} It was removed: newer")];
            assert_eq!(messages(&files, "UNDEFINED_KIND"), expected);
            assert_eq!(messages(&newer_first(files), "UNDEFINED_KIND"), expected);
        }
        let silent = with_two_versions(at_kind, &removal("older"), &library(String::new()));
        assert_eq!(messages(&silent, "UNDEFINED_KIND"), [undeclared]);
    }

    /// A value is held to a named shape as the version reconciliation keeps declares it; a shape
    /// only the replaced version declares is no shape, as when every import names the loaded one.
    #[test]
    fn holds_a_value_to_the_shape_of_the_version_reconciliation_keeps() {
        let shapes = |amount: &str, more: &str| format!("---\nkind: Telo.JsonSchema\nmetadata: {{ name: Amount }}\nschema: {{ type: {amount} }}\n{more}");
        let holder = |shape: &str| format!("---\nkind: Telo.Definition\nmetadata: {{ name: Holder }}\nextends: Telo.Provider\nschema: {{ type: object, properties: {{ a: {{ $ref: 'telo://New/{shape}' }} }} }}\n---\nkind: Self.Holder\nmetadata: {{ name: text }}\na: x\n---\nkind: Self.Holder\nmetadata: {{ name: number }}\na: 1\n");
        let gone = "---\nkind: Telo.JsonSchema\nmetadata: { name: Gone }\nschema: { type: string }\n";
        let files = |shape: &str| with_two_versions(&holder(shape), &shapes("string", gone), &shapes("integer", ""));
        assert_eq!(messages(&files("Amount"), "SCHEMA_VIOLATION"), ["Self.Holder (App.Holder)/text: /a must be integer"]);
        let gone = files("Gone");
        let rewritten = gone.clone().map(|(path, text)| (path, if path == "/app/telo.yaml" { Box::leak(text.replace("acme@1.0.0", "acme@1.1.0").into_boxed_str()) } else { text }));
        assert_ne!(rewritten, gone);
        assert_eq!(messages(&gone, "SCHEMA_COMPILE_ERROR").len(), 1);
        for code in ["SCHEMA_VIOLATION", "SCHEMA_COMPILE_ERROR"] {
            assert_eq!(messages(&gone, code), messages(&rewritten, code));
        }
        assert_eq!(messages(&gone, "SCHEMA_VIOLATION"), Vec::<String>::new());
    }
}
