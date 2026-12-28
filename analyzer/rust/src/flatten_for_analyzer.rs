//! The flattening of a loaded graph into the analyzer's one set of documents. A PARTIAL twin of
//! `../../nodejs/src/flatten-for-analyzer.ts`: the declaration plane registration reads
//! (`declarationPlaneOf`), and the flattened set (`flattenForAnalyzer`) — the entry module's
//! documents, then each library's kind documents and imports as the entry's import edges first
//! reach it, with the instances that cross into the consumer's analysis: its exported instances,
//! the internal declarations a forwarded template body references or an exported expression calls
//! through the library's own names, and the named shapes a forwarded contract, signature or kind
//! schema names — or that a module names through its import by id — each closed over what it names
//! in turn and stamped with the declaring library's globals (`moduleGlobals`). A library imported
//! more than once is one instance per import path: each instance document is forwarded once per
//! path, stamped `metadata.importPath`. Then each re-exported instance is forwarded under every
//! re-exporting module, and every import is stamped with what its target declares and exports.
//!
//! Every module is keyed by its identity (`module_identity`), and a module's own written name
//! names it as an import alias names its target. Node's flatten reuses the plane's objects, so a
//! registry read and the analysis see one document; here the plane borrows the graph's documents
//! and the flattened set is a copy of each, so every copy owns its nodes — choices included, which
//! is what Node's `withOwnChoices` gives each instance — and a node's place is positional, so
//! nothing records one (`inheritSchemaPlace`, `carryAuthoredSchemaRef`). A scoped `Telo.Import` is
//! stamped in every copy of its holder (`scoped_import_stamps`). A library's named inline
//! declarations cross as its documents do (`named_inline_documents`); one in a holder that is not
//! read is handed back with why ([`UnreadInline`]).

use std::collections::{HashMap, HashSet, VecDeque};

use indexmap::IndexMap;
use serde_json::{Map, Value};
use telo_templating::expansion_tag_of;
use telorun_sdk_core::{parse_canonical_type_schema_id, parse_telo_type_ref};

use crate::assemble_analyzed_set::HolderUnread;
use crate::cel_access_chains::module_call_sites;
use crate::cel_environment_document::CEL_ENVIRONMENT_KIND;
use crate::contract_shapes::{forwarded_shape_fields_of, ref_sentinels_in};
use crate::export_entries::{
    parse_export_entry, resolve_exported_environments, resolve_exported_kinds, resolve_exported_resource_owners, stamp_exported_kinds,
    stamp_re_exported_kinds, stamp_re_exported_resources, EnvironmentModule, KindModule, ResourceModule,
};
use crate::forwarded_declaration::is_forwarded_declaration;
use crate::host_path_slot::host_path_inputs;
use crate::import_stamps::ImportStamps;
use crate::inline_imports::IMPORT;
use crate::kind_declaration::{is_kind_document, ABSTRACT_KIND, DEFINITION_KIND};
use crate::loaded_types::{ImportEdge, LoadedGraph, LoadedModule, ScopeHolderStep};
use crate::module_identity::module_identity_of_document;
use crate::module_call_names::{module_call_names_of_file, SELF_ALIAS};
use crate::module_documents::{collect_module_manifests, module_manifest_values, StampedDocument};
use crate::module_globals::read_module_globals;
use crate::named_inline_documents::{named_inline_documents, with_references_to, without_marks, NamedInlineDocuments, UnreadInlines};
use crate::need_type::read_needs;
use crate::normalize_inline_resources::NormalizeScope;
use crate::re_export_forwarding::{forward_re_export_manifests, re_export_specs_from_exports, ReExportSpec};
use crate::ref_sentinel_target::ref_sentinel_target;
use crate::reexport_selection::{graph_reexports, reexport_entry_texts};
use crate::scoped_import_stamps::stamp_scoped_imports_in;
use crate::resource_input::{is_shared_lifecycle, read_resource_inputs};
use crate::system_kinds::{is_module_document, LIBRARY};
use crate::template_body::template_body_entries;
use crate::types::{kind_of, name_of};
use crate::written_schema_id::{loaded_written_modules, written_module_of, StandaloneWrittenModule};

/// The documents registration reads, in the order flatten places them.
pub struct DeclarationPlane<'g> {
    pub manifests: Vec<StampedDocument<'g>>,
}

/// The documents a library's consumer needs whatever it uses: the kinds it declares and its
/// imports.
fn declares_kind_or_import(manifest: &Value) -> bool {
    kind_of(manifest) == Some(IMPORT) || is_kind_document(manifest)
}

fn is_module_kind(manifest: &Value) -> bool {
    kind_of(manifest).is_some_and(is_module_document)
}

/// Whether registration reads `manifest`: a module document, an import or a kind document.
fn is_declaration_plane_document(manifest: &Value) -> bool {
    is_module_kind(manifest) || declares_kind_or_import(manifest)
}

/// An import edge as the walks over a graph read it.
pub struct ModuleEdge<'g> {
    pub alias: &'g str,
    pub edge: &'g ImportEdge,
    /// The holders a scope member's import sits under; none for an `imports:` entry.
    pub holders: &'g [ScopeHolderStep],
}

/// Every import edge of the module at `source`: its `imports:` entries, then the `Telo.Import`
/// documents its files declare as scope members.
pub fn edges_from<'g>(graph: &'g LoadedGraph, source: &str) -> Vec<ModuleEdge<'g>> {
    let imports = graph.import_edges.get(source).into_iter().flatten().map(|(alias, edge)| ModuleEdge { alias, edge, holders: &[] });
    let files = graph.modules.get(source).into_iter().flat_map(LoadedModule::files);
    let scoped = files.filter_map(|file| graph.scoped_import_edges.get(&file.source)).flatten();
    imports.chain(scoped.map(|scoped| ModuleEdge { alias: &scoped.alias, edge: &scoped.edge, holders: &scoped.holders })).collect()
}

/// The library sources the flattened set holds, in the order it holds them: breadth-first over
/// [`edges_from`] from the entry, which is left out.
pub fn flattened_library_sources(graph: &LoadedGraph) -> Vec<&str> {
    let mut seen: HashSet<&str> = HashSet::from([graph.root_source.as_str()]);
    let mut queue: VecDeque<&str> = VecDeque::from([graph.root_source.as_str()]);
    let mut out = Vec::new();
    while let Some(from) = queue.pop_front() {
        for ModuleEdge { edge, .. } in edges_from(graph, from) {
            if seen.insert(&edge.target_source) {
                queue.push_back(&edge.target_source);
                out.push(edge.target_source.as_str());
            }
        }
    }
    out
}

/// The declaration plane of `graph`: the entry module's own documents, then each library's kind
/// documents and imports as the entry's import edges first reach it, every import stamped.
pub fn declaration_plane_of(graph: &LoadedGraph) -> DeclarationPlane<'_> {
    let identities = &graph.module_identities;
    let mut manifests: Vec<StampedDocument<'_>> = collect_module_manifests(graph.entry(), identities.identity_of(&graph.root_source))
        .into_iter()
        .filter(|document| is_declaration_plane_document(document.manifest))
        .collect();
    for source in flattened_library_sources(graph) {
        let Some(target) = graph.modules.get(source) else { continue };
        manifests.extend(
            collect_module_manifests(target, identities.identity_of(source))
                .into_iter()
                .filter(|document| declares_kind_or_import(document.manifest)),
        );
    }
    let tables = ExportTables::of(graph);
    for document in manifests.iter_mut() {
        if document.kind() != Some(IMPORT) {
            continue;
        }
        let Some(alias) = document.name() else { continue };
        let Some(edge) = graph.import_edges.get(document.source).and_then(|edges| edges.get(alias)) else { continue };
        document.import = tables.stamps_of(graph, edge);
    }
    DeclarationPlane { manifests }
}

/// The library document of the module at `source`.
fn library_document<'g>(graph: &'g LoadedGraph, source: &str) -> Option<&'g Value> {
    graph.modules.get(source)?.owner.documents().find(|document| kind_of(document) == Some(LIBRARY))
}

/// The module document of the module at `source`, as loaded.
fn module_document<'g>(graph: &'g LoadedGraph, source: &str) -> Option<&'g Value> {
    graph.modules.get(source)?.owner.documents().find(|document| is_module_kind(document))
}

/// What every library of the graph declares and exports, by module identity: what each import of
/// it is stamped with, and what re-export forwarding reads.
struct ExportTables {
    owner_source_of: HashMap<String, String>,
    specs: Vec<ReExportSpec>,
    declared_kinds: HashMap<String, Vec<String>>,
    exported_kinds: HashMap<String, IndexMap<String, String>>,
    resource_owners: HashMap<String, IndexMap<String, String>>,
    environments: HashMap<String, IndexMap<String, String>>,
    required_resources: HashMap<String, Map<String, Value>>,
    optional_resources: HashMap<String, Vec<String>>,
    required_needs: HashMap<String, Map<String, Value>>,
    shared: HashSet<String>,
    declared_resources: HashMap<String, Vec<String>>,
    host_paths: HashMap<String, Map<String, Value>>,
}

impl ExportTables {
    fn of(graph: &LoadedGraph) -> ExportTables {
        let identities = &graph.module_identities;
        let reexports = graph_reexports(graph);
        let mut owner_source_of = HashMap::new();
        let mut specs = Vec::new();
        let mut declared_kinds = HashMap::new();
        let mut kind_entries: Vec<(String, Option<Vec<String>>, Vec<String>)> = Vec::new();
        let mut exported_entries: Vec<(String, Vec<Value>, HashSet<String>)> = Vec::new();
        let mut inputs = Vec::new();
        let mut needs = Vec::new();
        let mut shared = HashSet::new();
        let mut declared_resources = HashMap::new();
        let mut host_paths = HashMap::new();
        for (source, module) in &graph.modules {
            if *source == graph.root_source {
                continue;
            }
            let (Some(library), Some(identity)) = (module_document(graph, source), identities.identity_of(source)) else { continue };
            let computed = reexports.get(source);
            let computed_kinds = computed.map(|computed| reexport_entry_texts(computed, "kinds")).unwrap_or_default();
            let mut exported: Vec<Value> = library.pointer("/exports/resources").and_then(Value::as_array).cloned().unwrap_or_default();
            exported.extend(computed.map(|computed| reexport_entry_texts(computed, "resources")).unwrap_or_default().into_iter().map(Value::String));
            owner_source_of.insert(identity.to_string(), module.owner.source.clone());
            specs.extend(re_export_specs_from_exports(identity, &exported));
            let written_kinds: Option<Vec<String>> =
                library.pointer("/exports/kinds").and_then(Value::as_array).map(|kinds| kinds.iter().filter_map(Value::as_str).map(str::to_string).collect());
            let documents = module_manifest_values(module, Some(identity));
            let environments: HashSet<String> =
                documents.iter().filter(|m| kind_of(m) == Some(CEL_ENVIRONMENT_KIND)).filter_map(name_of).map(str::to_string).collect();
            exported_entries.push((identity.to_string(), exported, environments));
            inputs.push((identity.to_string(), read_resource_inputs(library)));
            needs.push((identity.to_string(), read_needs(library)));
            let paths = host_path_inputs(library);
            if !paths.is_empty() {
                host_paths.insert(identity.to_string(), paths);
            }
            if is_shared_lifecycle(Some(library)) {
                shared.insert(identity.to_string());
            }
            declared_resources
                .insert(identity.to_string(), documents.iter().filter(|m| !is_module_kind(m)).filter_map(name_of).map(str::to_string).collect::<Vec<_>>());
            if library.pointer("/exports/kinds").is_some() {
                let entries = written_kinds.iter().flatten().cloned().chain(computed_kinds.iter().cloned());
                declared_kinds.insert(identity.to_string(), entries.map(|entry| parse_export_entry(&entry).name.to_string()).collect::<Vec<_>>());
            }
            kind_entries.push((identity.to_string(), written_kinds, computed_kinds));
        }
        let mut tables = ExportTables {
            owner_source_of,
            specs,
            declared_kinds,
            exported_kinds: HashMap::new(),
            resource_owners: HashMap::new(),
            environments: HashMap::new(),
            required_resources: HashMap::new(),
            optional_resources: HashMap::new(),
            required_needs: HashMap::new(),
            shared,
            declared_resources,
            host_paths,
        };
        let alias_to_module = |module: &str, alias: &str| tables.alias_to_module(graph, module, alias);
        let kind_modules: Vec<KindModule> = kind_entries
            .iter()
            .map(|(module, written, computed)| KindModule {
                module,
                exports_kinds: written.as_ref().map(|kinds| kinds.iter().map(String::as_str).collect()),
                reexported_kinds: computed.clone(),
            })
            .collect();
        let exported_kinds = resolve_exported_kinds(&kind_modules, &alias_to_module);
        let resource_modules: Vec<ResourceModule> =
            exported_entries.iter().map(|(module, exported, _)| ResourceModule { module, exported: exported.iter().collect() }).collect();
        let resource_owners = resolve_exported_resource_owners(&resource_modules, &alias_to_module);
        let environment_modules: Vec<EnvironmentModule> = exported_entries
            .iter()
            .map(|(module, exported, declared)| EnvironmentModule { module, exported: exported.iter().collect(), declared: declared.clone() })
            .collect();
        let environments = resolve_exported_environments(&environment_modules, &alias_to_module);
        let mut required_resources = HashMap::new();
        let mut optional_resources = HashMap::new();
        for (module, declared) in &inputs {
            if declared.is_empty() {
                continue;
            }
            let table: Map<String, Value> = declared
                .iter()
                .map(|input| (input.name.clone(), Value::String(canonical_input_kind(&input.kind, module, &alias_to_module))))
                .collect();
            required_resources.insert(module.clone(), table);
            let optional: Vec<String> = declared.iter().filter(|input| input.optional).map(|input| input.name.clone()).collect();
            if !optional.is_empty() {
                optional_resources.insert(module.clone(), optional);
            }
        }
        let mut required_needs = HashMap::new();
        for (module, declared) in needs {
            if declared.is_empty() {
                continue;
            }
            let table: Map<String, Value> = declared
                .into_iter()
                .map(|need| {
                    let mut entry = Map::new();
                    entry.insert("kind".into(), Value::String(need.kind));
                    entry.insert("optional".into(), Value::Bool(need.optional));
                    for (key, value) in [("parameters", need.parameters), ("version", need.version), ("features", need.features)] {
                        if let Some(value) = value {
                            entry.insert(key.into(), value);
                        }
                    }
                    (need.name, Value::Object(entry))
                })
                .collect();
            required_needs.insert(module, table);
        }
        tables.exported_kinds = exported_kinds;
        tables.resource_owners = resource_owners;
        tables.environments = environments;
        tables.required_resources = required_resources;
        tables.optional_resources = optional_resources;
        tables.required_needs = required_needs;
        tables
    }

    /// The module one of `module`'s import aliases loads; a module's own written name names the
    /// module itself.
    fn alias_to_module(&self, graph: &LoadedGraph, module: &str, alias: &str) -> Option<String> {
        if self.owner_source_of.contains_key(module) && alias == graph.module_identities.name_of(module) {
            return Some(module.to_string());
        }
        let owner = self.owner_source_of.get(module)?;
        graph.import_edges.get(owner)?.get(alias).map(|edge| edge.target_module.clone())
    }

    /// What registration reads of an import through `edge`: its target's identity and namespace,
    /// its gate and what it re-exports.
    fn stamps_of(&self, graph: &LoadedGraph, edge: &ImportEdge) -> ImportStamps {
        let mut stamps = ImportStamps {
            resolved_module: Some(edge.target_module.clone()),
            resolved_namespace: target_namespace(graph, edge),
            ..ImportStamps::default()
        };
        let target = edge.target_module.as_str();
        let mut imports = [(&mut stamps, target)];
        stamp_re_exported_kinds(&mut imports, &self.exported_kinds);
        stamp_re_exported_resources(&mut imports, &self.resource_owners);
        stamp_exported_kinds(&mut imports, &self.declared_kinds);
        stamps
    }

    /// Every stamp flatten writes onto an import through `edge`, into its `metadata`.
    fn write_stamps(&self, graph: &LoadedGraph, edge: &ImportEdge, metadata: &mut Map<String, Value>) {
        let target = edge.target_module.as_str();
        let stamps = self.stamps_of(graph, edge);
        metadata.insert("resolvedSource".into(), Value::String(edge.target_source.clone()));
        if !stamps.re_exported_kinds.is_empty() {
            metadata.insert("reExportedKinds".into(), string_map(&stamps.re_exported_kinds));
        }
        if let Some(kinds) = &stamps.exported_kinds {
            metadata.insert("exportedKinds".into(), Value::Array(kinds.iter().cloned().map(Value::String).collect()));
        }
        if let Some(environments) = self.environments.get(target).filter(|table| !table.is_empty()) {
            metadata.insert("exportedEnvironments".into(), string_map(environments));
        }
        if !stamps.re_exported_resources.is_empty() {
            metadata.insert("reExportedResources".into(), string_map(&stamps.re_exported_resources));
        }
        if let Some(table) = self.required_resources.get(target) {
            metadata.insert("requiredResources".into(), Value::Object(table.clone()));
            if let Some(optional) = self.optional_resources.get(target) {
                metadata.insert("optionalResources".into(), Value::Array(optional.iter().cloned().map(Value::String).collect()));
            }
        }
        if let Some(table) = self.required_needs.get(target) {
            metadata.insert("requiredNeeds".into(), Value::Object(table.clone()));
        }
        if self.shared.contains(target) {
            metadata.insert("sharedLibrary".into(), Value::Bool(true));
        }
        if let Some(names) = self.declared_resources.get(target) {
            metadata.insert("declaredResources".into(), Value::Array(names.iter().cloned().map(Value::String).collect()));
        }
        if let Some(inputs) = self.host_paths.get(target) {
            metadata.insert("hostPathInputs".into(), Value::Object(inputs.clone()));
        }
    }
}

fn string_map(table: &IndexMap<String, String>) -> Value {
    Value::Object(table.iter().map(|(key, value)| (key.clone(), Value::String(value.clone()))).collect())
}

/// The target library's `metadata.namespace`, `null` when it declares none.
fn target_namespace(graph: &LoadedGraph, edge: &ImportEdge) -> Option<String> {
    library_document(graph, &edge.target_source)
        .and_then(|library| library.pointer("/metadata/namespace"))
        .and_then(Value::as_str)
        .map(str::to_string)
}

/// `Alias.Kind` → `<owning module>.Kind` in the declaring library's scope; `Self.` names the
/// library and `Telo.` the built-ins, and an unresolvable prefix is kept.
fn canonical_input_kind(kind: &str, own_module: &str, alias_to_module: &dyn Fn(&str, &str) -> Option<String>) -> String {
    let Some(dot) = kind.find('.').filter(|dot| *dot > 0) else { return kind.to_string() };
    let (alias, suffix) = (&kind[..dot], &kind[dot + 1..]);
    match alias {
        "Self" => format!("{own_module}.{suffix}"),
        "Telo" => kind.to_string(),
        _ => alias_to_module(own_module, alias).map(|module| format!("{module}.{suffix}")).unwrap_or_else(|| kind.to_string()),
    }
}

fn metadata_mut(manifest: &mut Value) -> Option<&mut Map<String, Value>> {
    manifest.get_mut("metadata").and_then(Value::as_object_mut)
}

/// `manifest` with `stamps` written into its `metadata`.
fn stamped(manifest: &Value, stamps: &[(&str, Value)]) -> Value {
    let mut copy = manifest.clone();
    if let Value::Object(map) = &mut copy {
        let metadata = map.entry("metadata").or_insert_with(|| Value::Object(Map::new()));
        if let Value::Object(metadata) = metadata {
            for (key, value) in stamps {
                metadata.insert(key.to_string(), value.clone());
            }
        }
    }
    copy
}

fn with_module_globals(manifest: &Value, globals: Option<&Value>) -> Value {
    match globals {
        Some(globals) => stamped(manifest, &[("moduleGlobals", globals.clone())]),
        None => manifest.clone(),
    }
}

/// `stamp: true`, and the declaring module's globals.
fn forwarded_as(manifest: &Value, stamp: &str, globals: Option<&Value>) -> Value {
    let mut stamps = vec![(stamp, Value::Bool(true))];
    if let Some(globals) = globals {
        stamps.push(("moduleGlobals", globals.clone()));
    }
    stamped(manifest, &stamps)
}

/// The names the `exports.resources` of a library's document lists.
fn exported_names(lib_doc: Option<&Value>) -> HashSet<&str> {
    let entries = lib_doc.and_then(|doc| doc.pointer("/exports/resources")).and_then(Value::as_array);
    entries.into_iter().flatten().filter_map(Value::as_str).map(|entry| parse_export_entry(entry).name).collect()
}

/// The import-boundary forwarding rule: every manifest of the root module; of an imported one,
/// its kind documents and imports, the instances its `exports.resources` names (stamped
/// `forwardedExport`), and the internal declarations and shapes those reach.
pub fn select_module_manifests_for_analysis(module_manifests: &[Value], is_root: bool) -> Vec<Value> {
    if is_root {
        return module_manifests.to_vec();
    }
    let lib_doc = module_manifests.iter().find(|m| is_module_kind(m));
    let exported = exported_names(lib_doc);
    let globals = read_module_globals(lib_doc);
    let mut out = Vec::new();
    for m in module_manifests {
        if declares_kind_or_import(m) {
            out.push(with_module_globals(m, globals.as_ref()));
        } else if !is_module_kind(m) && name_of(m).is_some_and(|name| exported.contains(name)) {
            out.push(forwarded_as(m, "forwardedExport", globals.as_ref()));
        }
    }
    let referents = forwarded_body_referents(module_manifests, &out, lib_doc, globals.as_ref());
    out.extend(referents);
    let calls = forwarded_internal_calls(module_manifests, &out, lib_doc, globals.as_ref());
    out.extend(calls);
    // A forwarded manifest's `variables` / `secrets` are read where the library writes them, and
    // the shapes their entries name travel with them.
    let carries_globals = globals.is_some() && !out.is_empty();
    let shapes = forwarded_contract_shapes(module_manifests, &out, lib_doc, carries_globals);
    out.extend(shapes);
    out
}

/// The names a library spells its own resources with: `Self` and its own `metadata.name`.
fn own_module_names(lib_doc: Option<&Value>) -> HashSet<String> {
    let mut names = HashSet::from([SELF_ALIAS.to_string()]);
    if let Some(name) = lib_doc.and_then(name_of) {
        names.insert(name.to_string());
    }
    names
}

/// Whether a written canonical id's module name `name` names the library `lib_doc` declares
/// itself, by the written-id rule.
fn names_own_module(name: &str, lib_doc: Option<&Value>) -> bool {
    let (Some(own), Some(identity)) = (lib_doc.and_then(name_of), lib_doc.and_then(module_identity_of_document)) else { return false };
    let graph = StandaloneWrittenModule { identity, name: own };
    written_module_of(name, Some(identity), &graph).as_ref().and_then(|answer| answer.identity()) == Some(identity)
}

/// The named declarations of a module that are neither kind documents nor imports, by name —
/// a later one of a name winning.
fn declarations_by_name(module_manifests: &[Value]) -> HashMap<&str, &Value> {
    let mut by_name = HashMap::new();
    for m in module_manifests {
        let Some(name) = name_of(m) else { continue };
        if is_module_kind(m) || declares_kind_or_import(m) {
            continue;
        }
        by_name.insert(name, m);
    }
    by_name
}

/// The names of the forwarded documents that are instances: neither module nor kind documents.
fn instance_names(forwarded: &[Value]) -> HashSet<String> {
    forwarded.iter().filter(|m| !is_module_kind(m) && !is_kind_document(m)).filter_map(name_of).map(str::to_string).collect()
}

/// The library's own resources a forwarded declaration's expressions call through `Self` or the
/// library's name, closed over the calls those make, stamped `forwardedInternal`.
fn forwarded_internal_calls(module_manifests: &[Value], forwarded: &[Value], lib_doc: Option<&Value>, globals: Option<&Value>) -> Vec<Value> {
    let own = own_module_names(lib_doc);
    let by_name = declarations_by_name(module_manifests);
    let mut present = instance_names(forwarded);
    let names: HashSet<String> = module_call_names_of_file(module_manifests, None).into_iter().filter(|name| own.contains(name)).collect();
    let mut out = Vec::new();
    let mut queue: VecDeque<Value> = forwarded.iter().cloned().collect();
    while let Some(manifest) = queue.pop_front() {
        for site in module_call_sites(&manifest, &names) {
            let Some((prefix, name)) = site.call.split_once('.') else { continue };
            if !own.contains(prefix) || present.contains(name) {
                continue;
            }
            let Some(target) = by_name.get(name) else { continue };
            present.insert(name.to_string());
            let internal = forwarded_as(target, "forwardedInternal", globals);
            out.push(internal.clone());
            queue.push_back(internal);
        }
    }
    out
}

/// The library's own declarations a forwarded kind's template body references outside its
/// entries, closed over the references those make, stamped `forwardedInternal`.
fn forwarded_body_referents(module_manifests: &[Value], forwarded: &[Value], lib_doc: Option<&Value>, globals: Option<&Value>) -> Vec<Value> {
    let own = own_module_names(lib_doc);
    let by_name = declarations_by_name(module_manifests);
    let mut present = instance_names(forwarded);
    let mut out = Vec::new();
    let mut queue: VecDeque<Value> = VecDeque::new();
    let follow = |value: &Value, siblings: &HashSet<&str>, present: &mut HashSet<String>, out: &mut Vec<Value>, queue: &mut VecDeque<Value>| {
        for at in ref_sentinels_in(value, "") {
            let Some(target) = ref_sentinel_target(at.sentinel) else { continue };
            if target.alias.as_ref().is_some_and(|alias| !own.contains(alias)) {
                continue;
            }
            if siblings.contains(target.name.as_str()) || present.contains(&target.name) {
                continue;
            }
            let Some(declaration) = by_name.get(target.name.as_str()) else { continue };
            present.insert(target.name.clone());
            let internal = forwarded_as(declaration, "forwardedInternal", globals);
            out.push(internal.clone());
            queue.push_back(internal);
        }
    };
    for m in forwarded {
        let entries = template_body_entries(m);
        if entries.is_empty() {
            continue;
        }
        let siblings: HashSet<&str> = entries.iter().filter_map(|entry| name_of(entry.manifest)).collect();
        for field in ["resources", "targets", "inputs"] {
            if let Some(value) = m.get(field) {
                follow(value, &siblings, &mut present, &mut out, &mut queue);
            }
        }
    }
    while let Some(internal) = queue.pop_front() {
        let Value::Object(record) = &internal else { continue };
        for (key, value) in record {
            if key != "metadata" {
                follow(value, &HashSet::new(), &mut present, &mut out, &mut queue);
            }
        }
    }
    out
}

/// A kind document's own schemas, whose `$ref`s name the shapes its configuration and observed
/// state are read through.
const KIND_SCHEMA_FIELDS: [&str; 2] = ["schema", "status"];

fn is_kind_schema_document(m: &Value) -> bool {
    matches!(kind_of(m), Some(DEFINITION_KIND | ABSTRACT_KIND))
}

/// A document whose `fields` name shapes of its module.
struct ShapeWalk {
    manifest: Value,
    fields: Vec<&'static str>,
}

/// The library's own named shapes a forwarded declaration's contract or signature names — or a
/// kind document's `schema:` / `status:` — closed over the shapes those name.
fn forwarded_contract_shapes(module_manifests: &[Value], forwarded: &[Value], lib_doc: Option<&Value>, carries_globals: bool) -> Vec<Value> {
    let mut present: HashSet<String> = forwarded.iter().filter(|m| !is_module_kind(m)).filter_map(name_of).map(str::to_string).collect();
    let mut queue: VecDeque<ShapeWalk> = forwarded
        .iter()
        .map(|manifest| {
            // `schema` is followed only on a named shape: another kind's `schema:` field may name a
            // resource that is no shape at all.
            let fields = if is_kind_schema_document(manifest) {
                forwarded_shape_fields_of(manifest).into_iter().chain(KIND_SCHEMA_FIELDS).collect()
            } else {
                forwarded_shape_fields_of(manifest).into_iter().filter(|field| *field != "schema" || is_shape_document(manifest)).collect()
            };
            ShapeWalk { manifest: manifest.clone(), fields }
        })
        .collect();
    if let (true, Some(doc)) = (carries_globals, lib_doc) {
        queue.push_back(ShapeWalk { manifest: doc.clone(), fields: vec!["variables", "secrets"] });
    }
    let globals = if carries_globals { read_module_globals(lib_doc) } else { None };
    close_over_own_shapes(module_manifests, lib_doc, &mut present, queue, &[], globals.as_ref())
}

/// The module's own named shapes `queue` names — and `seed_ids`, named by id from outside the
/// module — absent from `present`, closed over the shapes those name, each stamped
/// `forwardedShape`.
fn close_over_own_shapes(
    module_manifests: &[Value],
    lib_doc: Option<&Value>,
    present: &mut HashSet<String>,
    mut queue: VecDeque<ShapeWalk>,
    seed_ids: &[String],
    globals: Option<&Value>,
) -> Vec<Value> {
    let own = own_module_names(lib_doc);
    let mut kinds: HashMap<&str, &Value> = HashMap::new();
    for m in module_manifests {
        if let (Some(name), false, true) = (name_of(m), is_module_kind(m), is_kind_document(m)) {
            kinds.insert(name, m);
        }
    }
    let by_name = declarations_by_name(module_manifests);
    let mut out = Vec::new();
    let forward = |names: &[String], by_id: &[String], present: &mut HashSet<String>, queue: &mut VecDeque<ShapeWalk>, out: &mut Vec<Value>| {
        for name in names.iter().chain(by_id) {
            if present.contains(name) {
                continue;
            }
            let Some(shape) = by_name.get(name.as_str()) else { continue };
            // A schema id names a shape only: a resource of that name declaring no schema of its
            // own, nor one its kind's root may derive, is not one.
            if !names.contains(name) && !is_shape_document(shape) && !may_derive_shape(shape, &kinds, &own) {
                continue;
            }
            present.insert(name.clone());
            out.push(forwarded_as(shape, "forwardedShape", globals));
            queue.push_back(ShapeWalk { manifest: (*shape).clone(), fields: vec!["schema"] });
        }
    };
    forward(&[], seed_ids, present, &mut queue, &mut out);
    while let Some(ShapeWalk { manifest, fields }) = queue.pop_front() {
        let mut names: Vec<String> = Vec::new();
        let mut by_id: Vec<String> = Vec::new();
        // A shape extending another by name folds the parent in when it resolves.
        match manifest.get("extends") {
            Some(Value::String(parent)) => names.push(parent.clone()),
            Some(Value::Array(parents)) => names.extend(parents.iter().filter_map(Value::as_str).map(str::to_string)),
            _ => {}
        }
        for field in fields {
            let Some(value) = manifest.get(field) else { continue };
            for at in ref_sentinels_in(value, field) {
                if let Some(target) = ref_sentinel_target(at.sentinel) {
                    if target.alias.as_ref().is_none_or(|alias| own.contains(alias)) {
                        names.push(target.name);
                    }
                }
            }
            for name in own_shape_ids_in(value, &own, lib_doc) {
                if !by_id.contains(&name) {
                    by_id.push(name);
                }
            }
        }
        forward(&names, &by_id, present, &mut queue, &mut out);
    }
    out
}

/// Whether a manifest carries a schema of its own, as a named shape does — or, as a
/// whole-document `!if` / `!switch`, declares one in some branch.
fn is_shape_document(manifest: &Value) -> bool {
    fn holds(value: &Value) -> bool {
        let Value::Object(body) = value else { return false };
        match expansion_tag_of(value) {
            Some("if") => [body.get("then"), body.get("else")].into_iter().flatten().any(holds),
            Some("switch") => {
                let cases = body.get("cases").and_then(Value::as_object).into_iter().flat_map(|cases| cases.values());
                cases.chain(body.get("default")).any(holds)
            }
            Some(_) => false,
            None => body.get("schema").is_some_and(Value::is_object),
        }
    }
    holds(manifest)
}

/// Whether `manifest` writes no `schema` and its kind may be a `Telo.Type`: a kind the module
/// declares whose `extends` chain there reaches `Telo.Type`, or one it spells through an import.
fn may_derive_shape(manifest: &Value, kinds: &HashMap<&str, &Value>, own: &HashSet<String>) -> bool {
    if manifest.get("schema").is_some() {
        return false;
    }
    let mut seen: HashSet<&str> = HashSet::new();
    let mut kind = manifest.get("kind");
    while let Some(Value::String(written)) = kind {
        let Some((prefix, name)) = written.split_once('.') else { return false };
        if prefix == "Telo" {
            return name == "Type";
        }
        if !own.contains(prefix) {
            return true;
        }
        if !seen.insert(name) {
            return false;
        }
        kind = kinds.get(name).and_then(|kind| kind.get("extends"));
    }
    false
}

/// The names of the library's own shapes a `$ref` under `value` names by id — canonical, read by
/// the written-id rule, or authored `telo://Self/<Type>`.
fn own_shape_ids_in(value: &Value, own: &HashSet<String>, lib_doc: Option<&Value>) -> Vec<String> {
    let mut out = Vec::new();
    fn walk(node: &Value, own: &HashSet<String>, lib_doc: Option<&Value>, out: &mut Vec<String>) {
        match node {
            Value::Array(items) => items.iter().for_each(|item| walk(item, own, lib_doc, out)),
            Value::Object(map) => {
                if let Some(reference) = map.get("$ref").and_then(Value::as_str) {
                    if let Some((module, type_name)) = parse_canonical_type_schema_id(reference) {
                        if names_own_module(module, lib_doc) {
                            out.push(type_name.to_string());
                        }
                    }
                    if let Some((authority, type_name)) = parse_telo_type_ref(reference) {
                        if own.contains(authority) {
                            out.push(type_name.to_string());
                        }
                    }
                }
                map.values().for_each(|child| walk(child, own, lib_doc, out));
            }
            _ => {}
        }
    }
    walk(value, own, lib_doc, &mut out);
    out
}

/// A library's documents and what of them crosses into a consumer's analysis.
struct LibrarySelection {
    manifests: Vec<Value>,
    selected: Vec<Value>,
    /// The names of its named inline declarations.
    inlines: Vec<String>,
    unread: UnreadInlines,
}

fn library_selection(written: Vec<Value>, named: Option<&NormalizeScope>) -> LibrarySelection {
    let NamedInlineDocuments { written, documents, mark, unread } = match named {
        Some(scope) => named_inline_documents(written, scope),
        None => NamedInlineDocuments { written, documents: Vec::new(), mark: String::new(), unread: Vec::new() },
    };
    if documents.is_empty() {
        let selected = select_module_manifests_for_analysis(&written, false);
        return LibrarySelection { manifests: written, selected, inlines: Vec::new(), unread };
    }
    let (inlines, drawn): (Vec<String>, Vec<Value>) = documents.into_iter().unzip();
    let manifests: Vec<Value> = written.into_iter().chain(drawn).collect();
    let mut selected = select_module_manifests_for_analysis(&manifests, false);
    // One selected with the declaration it is written in is one declaration: its holder refers to
    // it.
    let crossing: HashSet<String> = selected.iter().filter(|m| is_forwarded_declaration(m)).filter_map(name_of).map(str::to_string).collect();
    let referenced = |mark: usize| inlines.get(mark).filter(|name| crossing.contains(*name)).cloned();
    selected.iter_mut().filter(|m| is_forwarded_declaration(m)).for_each(|m| with_references_to(m, &mark, &referenced));
    LibrarySelection { manifests: manifests.into_iter().map(|manifest| without_marks(manifest, &mark)).collect(), selected, inlines, unread }
}

/// The selections of the graph's libraries, each read once.
struct Selections<'g, 's> {
    graph: &'g LoadedGraph,
    /// What a library's named inline declarations are read through; none reads none.
    named: Option<&'s NormalizeScope<'s, 's, 'g>>,
    by_source: HashMap<String, Option<LibrarySelection>>,
}

impl<'g> Selections<'g, '_> {
    fn of(&mut self, source: &str) -> Option<&LibrarySelection> {
        if !self.by_source.contains_key(source) {
            let selection = self.graph.modules.get(source).map(|module| {
                library_selection(module_manifest_values(module, self.graph.module_identities.identity_of(source)), self.named)
            });
            self.by_source.insert(source.to_string(), selection);
        }
        self.by_source.get(source).and_then(Option::as_ref)
    }
}

/// A module instance's key: its module's source and its import path.
fn instance_key(source: &str, import_path: &[String]) -> String {
    format!("{source}\0{}", import_path.join("/"))
}

/// A name a library writes inline in a declaration that is not read, so whether it declares it is
/// not said.
#[derive(Debug, Clone)]
pub struct UnreadInline {
    /// The library's identity.
    pub module: String,
    pub name: String,
    /// Whether the library's `exports.resources` lists it.
    pub exported: bool,
    pub why: HolderUnread,
}

/// The flattened set of a graph.
#[derive(Default)]
pub struct FlattenedSet {
    pub manifests: Vec<Value>,
    pub unread_inlines: Vec<UnreadInline>,
}

/// The flattened set of `graph`: the entry module's documents, then what each library forwards,
/// as the entry's import edges first reach it, one copy of each instance document per import path
/// of a library imported more than once; then the re-exported instances, and every import stamped
/// with what its target declares and exports. With `named`, a library's named inline declarations
/// cross as its documents do.
pub fn flatten_for_analyzer<'g>(graph: &'g LoadedGraph, named: Option<&NormalizeScope<'_, '_, 'g>>) -> FlattenedSet {
    let identities = &graph.module_identities;
    let root_manifests = module_manifest_values(graph.entry(), identities.identity_of(&graph.root_source));
    let mut result = select_module_manifests_for_analysis(&root_manifests, true);
    let paths = import_paths_of(graph);
    let mut selections = Selections { graph, named, by_source: HashMap::new() };
    let imported = imported_shapes(graph, &paths, &root_manifests, &mut selections);
    let instances = |source: &str| paths.get(source).map_or(0, Vec::len);
    for target in flattened_library_sources(graph) {
        let Some(selection) = selections.of(target) else { continue };
        let reached: &[Vec<String>] = paths.get(target).map_or(&[], Vec::as_slice);
        let imported_at = |path: &[String]| imported.get(&instance_key(target, path)).map_or(&[][..], Vec::as_slice);
        // A library imported more than once is one module instance per import, and a library
        // importing one says which instance its references reach by its own path.
        let stamped_paths = instances(target) > 1 || edges_from(graph, target).iter().any(|child| instances(&child.edge.target_source) > 1);
        if !stamped_paths {
            result.extend(selection.selected.iter().cloned());
            for path in reached {
                result.extend(imported_at(path).iter().cloned());
            }
            continue;
        }
        for m in &selection.selected {
            if !is_forwarded_declaration(m) {
                result.push(m.clone());
                continue;
            }
            for path in reached {
                result.push(stamped(m, &[("importPath", path_value(path))]));
            }
        }
        for path in reached {
            for m in imported_at(path) {
                result.push(stamped(m, &[("importPath", path_value(path))]));
            }
        }
    }
    forward_re_exports(graph, &paths, &mut result, &mut selections);
    // Each import's resolved identity, read off the edge its file and alias key.
    for m in result.iter_mut() {
        if kind_of(m) != Some(IMPORT) {
            continue;
        }
        let (Some(owner), Some(alias)) = (m.pointer("/metadata/source").and_then(Value::as_str), name_of(m)) else { continue };
        let Some(edge) = graph.import_edges.get(owner).and_then(|edges| edges.get(alias)) else { continue };
        if let Some(metadata) = metadata_mut(m) {
            write_identity(graph, edge, metadata);
        }
    }
    let unread_inlines = selections.by_source.iter().flat_map(|(source, selection)| {
        let module = identities.identity_of(source).unwrap_or_default();
        let exported = selection.as_ref().map(|selection| exported_names(selection.manifests.iter().find(|m| is_module_kind(m)))).unwrap_or_default();
        let unread = selection.iter().flat_map(|selection| &selection.unread);
        unread.map(move |(name, why)| UnreadInline {
            module: module.to_string(),
            name: name.clone(),
            exported: exported.contains(name.as_str()),
            why: why.clone(),
        })
    });
    FlattenedSet { unread_inlines: unread_inlines.collect(), manifests: result }
}

/// The identity an import through `edge` resolved to, into its `metadata`.
pub fn write_identity(graph: &LoadedGraph, edge: &ImportEdge, metadata: &mut Map<String, Value>) {
    metadata.insert("resolvedModule".into(), Value::String(edge.target_module.clone()));
    metadata.insert("resolvedNamespace".into(), target_namespace(graph, edge).map_or(Value::Null, Value::String));
}

fn path_value(path: &[String]) -> Value {
    Value::Array(path.iter().cloned().map(Value::String).collect())
}

/// Every import path from the root reaching each library — the aliases from the root down, a scope
/// member's beneath its holders' names. A `lifecycle: shared` library is one instance, named by the
/// library's name whatever reaches it, and the libraries beneath it are reached under its name.
fn import_paths_of(graph: &LoadedGraph) -> IndexMap<String, Vec<Vec<String>>> {
    fn walk(graph: &LoadedGraph, source: &str, path: &[String], stack: &mut Vec<String>, out: &mut IndexMap<String, Vec<Vec<String>>>) {
        for ModuleEdge { alias, edge, holders } in edges_from(graph, source) {
            let target = edge.target_source.as_str();
            if stack.iter().any(|on| on == target) {
                continue;
            }
            let reached = if is_shared_lifecycle(module_document(graph, target)) {
                // One instance, walked once.
                if out.contains_key(target) {
                    continue;
                }
                let reached = vec![graph.module_identities.name_of(&edge.target_module).to_string()];
                out.insert(target.to_string(), vec![reached.clone()]);
                reached
            } else {
                let mut reached = path.to_vec();
                reached.extend(holders.iter().map(|holder| holder.name.clone()));
                reached.push(alias.to_string());
                out.entry(target.to_string()).or_default().push(reached.clone());
                reached
            };
            stack.push(target.to_string());
            walk(graph, target, &reached, stack, out);
            stack.pop();
        }
    }
    let mut out = IndexMap::new();
    walk(graph, &graph.root_source, &[], &mut vec![graph.root_source.clone()], &mut out);
    out
}

/// A `$ref` naming a shape of another module: by an alias (`telo://<Alias>/<Type>`) or by a
/// module's written name (`telo:<Name>/<Type>`).
struct ForeignShapeRef {
    alias: Option<String>,
    module_name: Option<String>,
    type_name: String,
}

/// Per library instance, the named shapes beyond its own selection that the module importing it
/// names through that import — a kind document's `schema:` / `status:`, or a shape it forwards —
/// closed over what those name, each forwarded as that instance's.
fn imported_shapes(
    graph: &LoadedGraph,
    paths: &IndexMap<String, Vec<Vec<String>>>,
    root_manifests: &[Value],
    selections: &mut Selections,
) -> HashMap<String, Vec<Value>> {
    let mut demanded: HashMap<String, Vec<String>> = HashMap::new();
    let mut out: HashMap<String, Vec<Value>> = HashMap::new();
    let mut queue: VecDeque<(String, Vec<String>)> = VecDeque::from([(graph.root_source.clone(), Vec::new())]);
    for (source, reached) in paths {
        for path in reached {
            queue.push_back((source.clone(), path.clone()));
        }
    }
    let written = loaded_written_modules(graph);
    while let Some((source, import_path)) = queue.pop_front() {
        let key = instance_key(&source, &import_path);
        let read: Vec<Value> = if source == graph.root_source && import_path.is_empty() {
            let lib_doc = root_manifests.iter().find(|m| is_module_kind(m));
            let kinds: Vec<Value> = root_manifests.iter().filter(|m| is_kind_schema_document(m)).cloned().collect();
            let shapes = forwarded_contract_shapes(root_manifests, &kinds, lib_doc, false);
            kinds.into_iter().chain(shapes).collect()
        } else {
            let Some(selection) = selections.of(&source) else { continue };
            if let Some(names) = demanded.get(&key) {
                let lib_doc = selection.manifests.iter().find(|m| is_module_kind(m));
                let mut present: HashSet<String> = selection.selected.iter().filter(|m| !is_module_kind(m)).filter_map(name_of).map(str::to_string).collect();
                let globals = read_module_globals(lib_doc);
                let shapes = close_over_own_shapes(&selection.manifests, lib_doc, &mut present, VecDeque::new(), names, globals.as_ref());
                out.insert(key.clone(), shapes);
            }
            selection.selected.iter().chain(out.get(&key).into_iter().flatten()).cloned().collect()
        };
        let refs = foreign_shape_refs(&read);
        if refs.is_empty() {
            continue;
        }
        // A written canonical id names the module the written-id rule answers from `source`.
        let writer = written.key_of(&source);
        let written_targets: Vec<Option<String>> = refs
            .iter()
            .map(|reference| {
                let name = reference.module_name.as_deref()?;
                written_module_of(name, writer, &written)?.identity().map(str::to_string)
            })
            .collect();
        for (alias, edge) in graph.import_edges.get(&source).into_iter().flatten() {
            let named: Vec<String> = refs
                .iter()
                .zip(&written_targets)
                .filter(|(reference, target)| reference.alias.as_deref() == Some(alias.as_str()) || target.as_deref() == Some(edge.target_module.as_str()))
                .map(|(reference, _)| reference.type_name.clone())
                .collect();
            if named.is_empty() {
                continue;
            }
            let child_path: Vec<String> = if is_shared_lifecycle(module_document(graph, &edge.target_source)) {
                vec![graph.module_identities.name_of(&edge.target_module).to_string()]
            } else {
                import_path.iter().cloned().chain([alias.clone()]).collect()
            };
            let child_key = instance_key(&edge.target_source, &child_path);
            if !paths.get(&edge.target_source).is_some_and(|reached| reached.iter().any(|path| instance_key(&edge.target_source, path) == child_key)) {
                continue;
            }
            let set = demanded.entry(child_key).or_default();
            let size = set.len();
            for name in named {
                if !set.contains(&name) {
                    set.push(name);
                }
            }
            if set.len() > size {
                queue.push_back((edge.target_source.clone(), child_path));
            }
        }
    }
    out
}

/// The `$ref`s naming a shape of another module that the kind documents' `schema:` / `status:`
/// and the forwarded shapes' `schema:` of `read` write.
fn foreign_shape_refs(read: &[Value]) -> Vec<ForeignShapeRef> {
    fn walk(node: &Value, out: &mut Vec<ForeignShapeRef>) {
        match node {
            Value::Array(items) => items.iter().for_each(|item| walk(item, out)),
            Value::Object(map) => {
                if let Some(reference) = map.get("$ref").and_then(Value::as_str) {
                    if let Some((authority, type_name)) = parse_telo_type_ref(reference) {
                        out.push(ForeignShapeRef { alias: Some(authority.to_string()), module_name: None, type_name: type_name.to_string() });
                    }
                    if let Some((module, type_name)) = parse_canonical_type_schema_id(reference) {
                        out.push(ForeignShapeRef { alias: None, module_name: Some(module.to_string()), type_name: type_name.to_string() });
                    }
                }
                map.values().for_each(|child| walk(child, out));
            }
            _ => {}
        }
    }
    let mut out = Vec::new();
    for m in read {
        if is_kind_schema_document(m) {
            for field in KIND_SCHEMA_FIELDS {
                if let Some(value) = m.get(field) {
                    walk(value, &mut out);
                }
            }
        } else if m.pointer("/metadata/forwardedShape") == Some(&Value::Bool(true)) {
            if let Some(schema) = m.get("schema") {
                walk(schema, &mut out);
            }
        }
    }
    out
}

/// Each re-exported instance forwarded under every re-exporting module, and every import of
/// `result` stamped with what its target declares and exports.
fn forward_re_exports(graph: &LoadedGraph, paths: &IndexMap<String, Vec<Vec<String>>>, result: &mut Vec<Value>, selections: &mut Selections) {
    let mut tables = ExportTables::of(graph);
    let alias_to_module = |module: &str, alias: &str| tables.alias_to_module(graph, module, alias);
    let instance_paths = |module: &str| tables.owner_source_of.get(module).and_then(|source| paths.get(source)).cloned();
    let is_shared = |module: &str| tables.shared.contains(module);
    forward_re_export_manifests(result, &tables.specs, &alias_to_module, &instance_paths, &is_shared);
    for m in result.iter_mut() {
        if kind_of(m) != Some(IMPORT) {
            continue;
        }
        let (Some(owner), Some(alias)) = (m.pointer("/metadata/source").and_then(Value::as_str), name_of(m)) else { continue };
        let Some(edge) = graph.import_edges.get(owner).and_then(|edges| edges.get(alias)) else { continue };
        if let Some(metadata) = metadata_mut(m) {
            tables.write_stamps(graph, edge, metadata);
        }
    }
    // Node's flattened set holds the plane's own imports, stamped before any inline name is read, so
    // only a scoped import's stamp names them.
    for source in graph.modules.keys().filter(|source| **source != graph.root_source) {
        let Some(names) = graph.module_identities.identity_of(source).and_then(|module| tables.declared_resources.get_mut(module)) else { continue };
        names.extend(selections.of(source).into_iter().flat_map(|selection| selection.inlines.iter().cloned()));
    }
    stamp_scoped_imports_in(graph, result, &|edge, metadata| tables.write_stamps(graph, edge, metadata));
}

#[cfg(test)]
mod tests {
    use std::path::{Path, PathBuf};

    use super::*;
    use crate::types::{LoadError, ManifestSource, ReadManifest};
    use crate::graph_registration::register_loaded_graph;
    use crate::{load_graph, ManifestLoader};

    fn fixtures() -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/flatten")
    }

    /// The files under a fixture directory; a directory reads its `telo.yaml`.
    struct Disk;

    impl ManifestSource for Disk {
        fn supports(&self, path: &str) -> bool {
            path.starts_with('/')
        }

        fn read(&self, path: &str) -> Result<ReadManifest, LoadError> {
            let path = Path::new(path);
            let file = if path.is_dir() { path.join("telo.yaml") } else { path.to_path_buf() };
            let text = std::fs::read_to_string(&file).map_err(|err| LoadError::Failed(format!("{}: {err}", file.display())))?;
            Ok(ReadManifest { text, source: file.display().to_string() })
        }
    }

    /// `value` with keys sorted at every depth and every path under `dir` relative to it — the form
    /// the expectation is recorded in.
    fn canonical(value: &Value, dir: &str) -> Value {
        match value {
            Value::String(text) => Value::String(text.strip_prefix(dir).map_or_else(|| text.clone(), str::to_string)),
            Value::Array(items) => Value::Array(items.iter().map(|item| canonical(item, dir)).collect()),
            Value::Object(map) => {
                let mut keys: Vec<&String> = map.keys().collect();
                keys.sort();
                Value::Object(keys.into_iter().map(|key| (key.clone(), canonical(&map[key], dir))).collect())
            }
            other => other.clone(),
        }
    }

    /// Each fixture's flattened set is Node's, document for document and stamp for stamp: its
    /// `expected.json` is Node's `flattenForAnalyzer` over the same files, paths relative to the
    /// fixture and `metadata.sourceLine` — a position, which this loader keeps in the file — left out.
    #[test]
    fn flattens_each_fixture_as_node_does() {
        for case in ["reexport", "multi-instance", "template-body", "scoped-import", "named-inline"] {
            let dir = fixtures().join(case);
            let loader = ManifestLoader::new(vec![Box::new(Disk)]);
            let graph = load_graph(&loader, &dir.join("telo.yaml").display().to_string()).expect("graph loads");
            let prefix = format!("{}/", dir.display());
            let flattened = canonical(&Value::Array(register_loaded_graph(&graph).flattened), &prefix);
            let expected: Value = serde_json::from_str(&std::fs::read_to_string(dir.join("expected.json")).expect("expectation")).expect("JSON");
            assert_eq!(flattened, expected, "{case}");
        }
    }
}
