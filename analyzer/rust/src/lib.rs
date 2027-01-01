//! Telo manifest loading and reference resolution for the Rust kernel.
//!
//! Mirrors the part of `analyzer/nodejs` the kernel depends on at runtime:
//! reading a manifest file, parsing its documents (through `telo-templating`'s YAML
//! composer, with each document's position index beside the tree), applying the manifest
//! migrations of `analyzer/migrations/` to them, walking an entry's module graph — inline
//! imports desugared, `include:` partials read, scoped imports followed (`scoped_imports`), the
//! version of each module it loads chosen and what else was read kept apart (`module_graph_read`),
//! each module given its identity — its name unless another module of the graph holds it
//! (`module_identity`) — which every table keys by while every message prints the name, each
//! import's failure and each file's module-declaration and partial refusal coded as Node codes them —
//! rewriting `!ref` sentinels, and reading what a schema node says of the value at it (the
//! host-path slot readers and the walk pairing each text leaf with its node). Its static
//! analysis is Node's `AnalysisDiagnostic` for the deprecations the migrations report and
//! the refusals the Rust kernel makes — a YAML parse failure, the loader's expansion and
//! file refusals, an import's failure, a version conflict, a reserved kind prefix, a module's
//! declared runtime requirements against the surface this build implements (`telo_version`,
//! read from the built-in vocabulary archive it embeds) with the gate's cover, an import alias
//! repeated in one module scope, the role roster, the reference forms, a plain string left
//! holding `${{`, a kind document's `extends:`, its `base:` mapping, its role, its implementation and
//! the kinds its slot constraints name (`document_findings`, the kind stages), a schema recursing in place — through the named shapes it reaches, read by the
//! one-configuration twin of the named-shape reader (`named_shape_reader`) — or holding a local
//! reference that names nothing (`schema_in_place_cycle_findings`), a kind document's schema the
//! validator cannot compile, its named shapes read as stand-ins (`schema_compile_findings`), a named
//! shape claiming a kind's schema id as the analyzed set registers it (`assemble_analyzed_set`),
//! `x-telo-known-values` — its declaration (`annotation_declarations`) and the
//! literals it refuses (`known_values`, over the value/schema walk, a declaration's calls and the
//! callee's input contract) — what a template body's dispatch key names (`validate_template_body`),
//! an argument map passed to a task (`validate_step_inputs`), when each field of a resource is evaluated
//! (`eval_paths`, `kind_eval_sites`) — an expression nothing evaluates (`cel_judge`), a union giving one
//! property two eval meanings (`eval_mode_branch_findings`) —, the declarations that wait for each other
//! (`call_graph`, `dependency_graph`), whose order a kernel creates each module in (`prepare`), what the
//! schema of its kind refuses in a
//! module document, a kind document or a resource, one written inline or as a scope member included
//! (`own_checks::own_schema_checks`), and the module documents' own
//! blocks (a library's `env:` / `arg:` keys and exported names, the `native:` and `sources:` blocks
//! and the module files they and the manifest claim, the placement of file embeds), and whether
//! each module file claim of the entry and its path imports names something, asked of the
//! module's own source (`module_file_existence`) — located by Node's fallback chain. `telo check` and the kernel read them through one entry assembly
//! (`entry_diagnostics`, which also names the constructs this build cannot read and holds back
//! the files they name); `telo check` adds the dependency verdict (`graph_analysis`: each
//! imported library judged by its own entry assembly, reported by its origin, memoized by a
//! digest of its closure), and the kernel refuses a load by the twin of Node's load refusal rule
//! (`load_refusal`), group for group, raising each static code under the rule's one mapping
//! (`load_refusal_code`). Each pass is wrapped in its family (`analysis_families`), stamped only
//! while a test observes families. A library's `migrations:` block is read and its `match` twinned, but the
//! consumer stage applying it is not: where one may apply, the hosts refuse the import
//! reaching the library instead (`library_migrations`). The analysis reads one registration of
//! the graph's declaration plane (`graph_registration`): the kind registry with the built-in
//! definitions, each kind's effective kind and the schema store (`definition_registry`,
//! `definition_ancestry`, `definition_schema_store`), every module scope's alias table (`alias_resolver`,
//! `module_alias_scope`, each reading a written canonical id by the written-id rule,
//! `written_schema_id`) and the plane's flatten stamps (`flatten_for_analyzer`, each re-exported
//! instance or shape's owner among them), joined by what
//! each library's `reexport: true` imports bring (`reexport_selection`, which the kernel reads
//! too). Node's other
//! passes have no counterpart yet, and this crate is where they belong when they arrive.
//!
//! The artifact model — selectors, the layer index, the OCI ref grammar and
//! inline integrity — lives here for the same reason it lives in the Node
//! analyzer: every reader of a published module must agree on it.

// The in-memory source and the reference chains of this crate's own tests are the runners' under
// `tests/`.
#[cfg(test)]
extern crate self as telo_analyzer;
#[cfg(test)]
#[path = "../tests/in_memory_manifest_source/mod.rs"]
mod in_memory_manifest_source;
#[cfg(test)]
#[path = "../tests/reference_chains/mod.rs"]
mod reference_chains;

pub mod ajv_core;
pub mod ajv_equal;
pub mod ajv_formats;
pub mod ajv_keywords;
pub mod ajv_runtime;
pub mod ajv_uri_resolver;
pub mod alias_resolver;
pub mod analyzer;
pub mod assemble_analyzed_set;
pub mod definition_reference_reach;
pub mod normalize_inline_resources;
pub mod own_checks;
pub mod reach_sites;
pub mod rewrite_synthetic_origins;
pub mod role_roster;
pub mod template_dispatch_role;
pub mod schema_compile_findings;
pub mod schema_projection;
pub mod scope_declarations;
pub mod scope_members;
pub mod template_body;
pub mod scoped_name_resolver;
pub mod scoped_imports;
pub mod scoped_import_stamps;
pub mod scoped_import_identity;
pub mod scoped_import_index;
pub mod analysis_families;
pub mod annotation_declarations;
pub mod application_arguments;
pub mod argument_map_default;
pub mod application_contract;
pub mod artifact_layer_index;
pub mod artifact_selector;
pub mod boot_entry_refusals;
pub mod builtin_vocabulary;
pub mod builtin_vocabulary_slices;
pub mod builtins;
pub mod call_graph;
pub mod callable_signature;
pub mod callable_slot;
pub mod canonical_json;
pub mod cel_environment_document;
pub mod cel_judge;
pub mod choice_expansion;
pub mod co_referrer_slot;
pub mod completed_when_slot;
pub mod configured_named_shapes;
pub mod cpe_format;
pub mod context_withheld;
pub mod contract_shapes;
pub mod css_selector_format;
pub mod declaration_requests;
pub mod cel_access_chains;
pub mod declared_definition;
pub mod declared_reach;
pub mod definition_ancestry;
pub mod definition_kind_map;
pub mod definition_registration;
pub mod definition_registry;
pub mod definition_schema_store;
pub mod dependency_graph;
pub mod deprecation;
pub mod derived_slots;
pub mod dependency_configurations;
pub mod dependency_verdicts;
pub mod diagnostic_identity;
pub mod diagnostic_location;
pub mod document_findings;
pub mod document_kind_refusal;
pub mod document_name_refusal;
pub mod document_schema_depth_refusal;
pub mod document_tag_refusal;
pub mod duplicate_names;
pub mod entry_diagnostics;
pub mod entry_ownership;
pub mod eval_mode;
pub mod eval_mode_branch_conflict;
pub mod eval_mode_branch_findings;
pub mod eval_paths;
pub mod export_duplicates;
pub mod export_entries;
pub mod expansion_sites;
pub mod extends_resolution;
pub mod finding_order;
pub mod finishing_pipeline;
pub mod flatten_for_analyzer;
pub mod forwarded_declaration;
pub mod graph_analysis;
pub mod graph_diagnostics;
pub mod graph_registration;
pub mod holder_members;
pub mod host_path_slot;
pub mod idempotent_input;
pub mod import_input_values;
pub mod import_resolution_diagnostics;
pub mod import_stamps;
pub mod inline_imports;
pub mod instantiable_kind;
pub mod invocation_contract;
pub mod keyed_translations;
pub mod kind_annotation_findings;
pub mod kind_contract_findings;
pub mod kind_declaration;
pub mod kind_name_positions;
pub mod kind_document_problem;
pub mod kind_eval_sites;
pub mod kind_shape_walk;
pub mod kind_spelling;
pub mod kind_suggest;
pub mod known_values;
pub mod language_tag_format;
pub mod levenshtein;
pub mod library_migrations;
pub mod load_refusal;
pub mod load_refusal_code;
pub mod library_declarations;
pub mod loaded_kind_scope;
pub mod loaded_types;
pub mod loader_expansion_refusals;
pub mod manifest_loader;
pub mod manifest_navigation;
pub mod manifest_schemas;
pub mod manifest_visitor;
pub mod members_value_slot;
pub mod message_pattern_format;
pub mod metadata_stamp_refusals;
pub mod metadata_stamps;
pub mod migrations;
pub mod module_alias_scope;
pub mod module_browser;
pub mod module_declaration_refusals;
pub mod module_documents;
pub mod module_file_claims;
pub mod module_file_existence;
pub mod module_graph_read;
pub mod module_identity;
pub mod module_library;
pub mod module_named_files;
pub mod module_origin;
pub mod module_relative_path;
pub mod module_version_order;
pub mod modules_read;
pub mod named_shape_extends;
pub mod named_shape_reader;
pub mod named_inline_documents;
pub mod named_shape_references;
pub mod native_entries;
pub mod named_shape_reading;
pub mod nearest_name;
pub mod need_type;
pub mod node_identity;
pub mod observing_slot;
pub mod output_to_slot;
pub mod package_url_format;
pub mod own_value_positions;
pub mod parse_loaded_file;
pub mod path_template_format;
pub mod path_template_reading;
pub mod passes_slot;
pub mod placement;
pub mod plain_literal_decoding;
pub mod position_metadata;
pub mod prepare;
pub mod purl;
pub mod quoted_place;
pub mod re2_pattern_format;
pub mod reaching_import;
pub mod reconcile_module_versions;
pub mod reexport_selection;
pub mod ref_sentinel_target;
pub mod ref_slot;
pub mod ref_slot_computed;
pub mod reference_field_map;
pub mod reference_resolution;
pub mod reference_site_diagnostics;
pub mod re_export_forwarding;
pub mod module_call_names;
pub mod module_function_index;
pub mod module_globals;
pub mod module_imports;
pub mod reference_kind_check;
pub mod reference_reach;
pub mod release;
pub mod requires_block;
pub mod retry_for_slot;
pub mod retryable_codes;
pub mod requires_gate;
pub mod reserved_kind_prefix;
pub mod residual_schema;
pub mod resolve_ref_sentinels;
pub mod resolve_schema_ref_kinds;
pub mod resolve_schema_type_refs;
pub mod resolved_reference;
pub mod resource_input;
pub mod resource_rule;
pub mod restrictions;
pub mod root_context_inheritance;
pub mod rule_inheritance;
pub mod runtime_range;
pub mod schema_at_pointer;
pub mod schema_annotation_diagnostics;
pub mod schema_compat;
pub mod schema_defaults;
pub mod schema_error_report;
pub mod schema_findings_judge;
pub mod schema_if_judgement;
pub mod schema_from_diagnostics;
pub mod schema_from_sites;
pub mod schema_in_place_cycle;
pub mod schema_in_place_cycle_findings;
pub mod schema_node_validator;
pub mod schema_opaque_value;
pub mod schema_pattern;
pub mod schema_reference;
pub mod schema_region;
pub mod schema_tag_text;
pub mod schema_validation;
pub mod schema_verdict;
pub mod schema_walk;
pub mod scope_address;
pub mod scope_annotation;
pub mod shape_schema_depth_refusal;
pub mod source_entries;
pub mod sources;
pub mod stand_in_findings;
pub mod step_bodies;
pub mod step_invoke_diagnostics;
pub mod step_slot;
pub mod strongly_connected;
pub mod system_kinds;
pub mod telo_format;
pub mod template_self_forward;
pub mod telo_version;
pub mod throws_ceiling;
pub mod time_zone_format;
pub mod type_field_schema;
pub mod types;
pub mod undeclared_kind;
pub mod undrawn_names;
pub mod union_outcome;
pub mod union_tags;
pub mod untagged_interpolation;
pub mod upgrade_clause;
pub mod validate_base_mapping;
pub mod validate_extends;
pub mod validate_nested_inline;
pub mod validate_observed_state;
pub mod validate_scoped_kind_documents;
pub mod validate_host_path_defaults;
pub mod validate_identifier_names;
pub mod validate_include_placement;
pub mod validate_input_defaults;
pub mod validate_library_blocks;
pub mod validate_native_entries;
pub mod validate_native_paths;
pub mod validate_kind_implementation;
pub mod validate_ref_slots;
pub mod validate_reference_forms;
pub mod validate_references;
pub mod validate_referrer_rules;
pub mod validate_requires;
pub mod validate_resource_rules;
pub mod validate_scope_reach;
pub mod validate_scope_slots;
pub mod validate_source_entries;
pub mod validate_step_inputs;
pub mod validate_template_body;
pub mod validate_zone_slots;
pub mod value_schema_slot;
pub mod validated_schemas;
pub mod validation_schema;
pub mod value_depth;
pub mod value_schema_walk;
pub mod value_type_defaults;
pub mod value_type_keyword;
pub mod vcs_revision_format;
pub mod vcs_url_format;
pub mod version_range;
pub mod written_schema_id;
pub mod xpath_format;
pub mod xpath_reading;
pub mod xslt_pattern_format;
pub mod yaml_ast;
pub mod zone_slot;

pub use analyzer::{analysis, analyze, Analysis};
pub use requires_gate::UndecidedHold;
pub use validate_requires::UndecidedModule;
pub use dependency_verdicts::{
    analyze_dependencies, dependency_verdict_key, library_graph, DependencyAnalysis, DependencyAnalysisOptions,
    DependencyVerdict, DependencyVerdictMemo, DependencyVerdictRecord, DependencyVerdictStore, VERDICT_FORMAT,
};
pub use diagnostic_identity::{defect_identity, diagnostic_identity, union_diagnostics, written_place_of};
pub use diagnostic_location::{find_positions, locate_diagnostic, resolve_range, LocatedDiagnostic};
pub use entry_diagnostics::{assemble_entry_diagnostics, host_refusals, EntryDiagnostics, HostRefusal};
pub use finding_order::FindingOrder;
pub use graph_analysis::{analyze_loaded_graph, GraphAnalysis};
pub use graph_diagnostics::{assemble_graph_diagnostics, compromised_files, AssembledDiagnostics};
pub use import_resolution_diagnostics::{import_failure_code, import_failure_diagnostics};
pub use load_refusal::{load_refusal, LoadRefusal, LoadRefusalHost, UNSUPPORTED_MANIFEST_FEATURE};
pub use load_refusal_code::runtime_code_of;
pub use library_migrations::{unapplied_library_migrations, UnappliedLibraryMigration};
pub use loaded_types::{
    GraphLoadError, ImportEdge, ImportFailureReason, ImportFailureScope, LoadedFile, LoadedGraph, LoadedModule, ParseError,
    ParseErrorOrigin, ScopeHolderStep, ScopedImportEdge, ScopedImportOption, UnloadedModules,
};
pub use module_identity::{module_source_digest, ModuleIdentities};
pub use modules_read::{files_read, modules_read};
pub use module_origin::{module_origins, reached_module_sources, ModuleOrigin};
pub use manifest_loader::{
    import_target_identity, is_local_path_source, load_graph, resolve_source, ImportTargetPort, ManifestLoader,
};
pub use migrations::{core_migrations, migrate_manifests, remap_migrated_paths, FileMigrations, MigrationRewrite};
pub use parse_loaded_file::{parse_error_kind, parse_error_message, parse_loaded_file, YamlErrorKind};
pub use position_metadata::DocumentPosition;
pub use release::WORKSPACE_FILENAME;
pub use telo_version::{TELO_RUNNING_SURFACE, TELO_SURFACE_VERSION};
pub use resolve_ref_sentinels::{as_resolved_ref, ResolvedRef};
pub use types::{
    kind_of, name_of, AnalysisDiagnostic, DiagnosticData, DiagnosticFix, DiagnosticFixTag, DiagnosticMigration, DiagnosticResource,
    DiagnosticSeverity, DiagnosticTag, HostEntryKind, join_relative, LoadError, ManifestSource, Position, PositionIndex, Range, ReadManifest,
    ResourceManifest, ANALYZER_SOURCE, DEFAULT_MANIFEST_FILENAME,
};
