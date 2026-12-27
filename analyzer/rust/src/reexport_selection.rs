//! The one reader of what a `Telo.Library` re-exports through the imports it marks
//! `reexport: true`. Mirrors `../../nodejs/src/reexport-selection.ts`, held to the same vectors
//! (`analyzer/reexport-selection-conformance/`).
//!
//! A CONTRACT of the library is a module declaring an abstract on the `extends` chain of a
//! selected kind; the SELECTION starts with the library's own concrete kinds and grows until
//! nothing more joins, a contract's concrete kind joining by one of three steps:
//!
//! 1. operation — a single-valued reference slot (no list item, no map value) whose declared
//!    kind is a contract kind a selected kind is or extends; a `Telo.*` kind never counts;
//! 2. closed variant — it extends a contract abstract that types a reference slot of a
//!    selected kind, and no kind of the library extends that abstract;
//! 3. zone — a zone requirement (at the schema root or a field) names a kind a selected kind
//!    is or extends.
//!
//! A kind's reference slots are its chain's, and those inside every named shape its schema
//! reaches through a non-local `$ref`, transitively, each kind read in the shape's own module; a
//! slot is single-valued when its whole path is.
//!
//! Re-exported, under the marked import whose target declares each and only where its owner
//! exports it: every selected kind; every concrete kind a selected kind's slot declares, and in
//! turn every concrete kind the slots of one so brought from a marked import declare; every named
//! shape or instance a selected or brought kind's document names (`$ref` or `!ref` in its schema,
//! status, contract and template bodies); every instance of a selected or brought kind; then what
//! each brought shape or instance names, transitively. A name taken by an own kind, a written
//! `exports` entry or an earlier marked import is a duplicate, reported at the later import.
//!
//! Read over a loaded graph, as written: a kind spelled through an import resolves through that
//! import's own re-exports, computed ones included. A kind and a shape are keyed by the source of
//! the module declaring them, since two modules may share a name, and a written canonical id
//! `telo:<Module>/<Shape>` names the module the written-id rule answers (`written_schema_id`).

use std::collections::{HashMap, HashSet};
use std::rc::Rc;

use indexmap::{IndexMap, IndexSet};
use serde::Serialize;
use serde_json::Value;

use telo_templating::{is_tagged_sentinel, ref_sentinel_source};

use crate::contract_shapes::KIND_SHAPE_FIELDS;
use telorun_sdk_core::{parse_canonical_type_schema_id, parse_telo_type_ref};
use crate::export_entries::parse_export_entry;
use crate::kind_declaration::{ABSTRACT_KIND, DEFINITION_KIND};
use crate::loaded_kind_scope::{export_owner, import_target, kind_document_in, module_name_of, LoadedKindScope};
use crate::loaded_types::{LoadedGraph, LoadedModule};
use crate::manifest_navigation::resolve_schema_pointer;
use crate::ref_sentinel_target::ref_sentinel_target;
use crate::reference_reach::{reach_of_node, reach_of_schema, SchemaReach};
use crate::resolved_reference::is_resolved_reference;
use crate::schema_reference::schema_reference_parts;
use crate::system_kinds::{APPLICATION, LIBRARY};
use crate::template_body::TEMPLATE_BODY_FIELDS;
use crate::types::{kind_of, name_of, AnalysisDiagnostic, DiagnosticData, DiagnosticResource};
use crate::validate_requires::SourcedDocument;
use crate::written_schema_id::{loaded_written_modules, written_module_of, LoadedWrittenModules, WrittenModuleGraph};
use crate::zone_slot::required_zone_kind;

const KINDS: &str = "kinds";
const RESOURCES: &str = "resources";


/// One name a marked import brings into the library's export tables.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ComputedReexport {
    /// `kinds` or `resources`.
    pub list: &'static str,
    pub name: String,
    /// The marked import it is re-exported through.
    pub alias: String,
    /// The module declaring it.
    pub owner: String,
}

/// What first took a name a computed entry would export.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "by", rename_all = "lowercase")]
pub enum ReexportHolder {
    Own { owner: String },
    Entry { owner: String, index: usize, entry: String },
    Import { owner: String, alias: String },
}

/// A computed entry refused because its name is already exported.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ReexportDuplicate {
    pub entry: ComputedReexport,
    pub first: ReexportHolder,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct LibraryReexports {
    /// In `imports:` order of the marked imports; kinds before resources, each by name.
    pub entries: Vec<ComputedReexport>,
    pub duplicates: Vec<ReexportDuplicate>,
}

/// The aliases a library document marks `reexport: true`, in `imports:` order.
pub fn marked_imports(library_document: Option<&Value>) -> Vec<&str> {
    let Some(imports) = library_document.and_then(|document| document.get("imports")).and_then(Value::as_object) else {
        return Vec::new();
    };
    imports
        .iter()
        .filter(|(_, value)| value.get("reexport") == Some(&Value::Bool(true)))
        .map(|(alias, _)| alias.as_str())
        .collect()
}

/// What `library`, a module of `graph`, re-exports through its marked imports.
pub fn library_reexports<'g>(graph: impl Into<LoadedKindScope<'g>>, library: &LoadedModule) -> LibraryReexports {
    let graph = graph.into();
    let Some(library) = graph.modules.get(&library.owner.source) else { return LibraryReexports::default() };
    ReexportReader::new(graph).of(library).as_ref().clone()
}

/// Every library of `graph` that marks an import, by its canonical source, with what it
/// re-exports.
pub fn graph_reexports(graph: &LoadedGraph) -> IndexMap<String, LibraryReexports> {
    let mut reader = ReexportReader::new(graph.into());
    let mut out = IndexMap::new();
    for (source, module) in &graph.modules {
        if !marked_imports(module.owner.module_document()).is_empty() {
            out.insert(source.clone(), reader.of(module).as_ref().clone());
        }
    }
    out
}

/// `Alias.Name` export entries of one list, as a written `exports` block would hold them.
pub fn reexport_entry_texts(reexports: &LibraryReexports, list: &str) -> Vec<String> {
    reexports.entries.iter().filter(|entry| entry.list == list).map(|entry| format!("{}.{}", entry.alias, entry.name)).collect()
}

/// The diagnostic code of a duplicate; the kernels raise it `ERR_`-prefixed.
pub fn reexport_duplicate_code(duplicate: &ReexportDuplicate) -> &'static str {
    if duplicate.entry.list == KINDS {
        "EXPORT_KIND_DUPLICATE"
    } else {
        "EXPORT_RESOURCE_DUPLICATE"
    }
}

/// What is wrong with a duplicate, after the place it is reported: `imports.<Alias>: `.
pub fn reexport_duplicate_sentence(duplicate: &ReexportDuplicate) -> String {
    let entry = &duplicate.entry;
    let other = match &duplicate.first {
        ReexportHolder::Import { owner, alias } => format!("{owner} (import {alias})"),
        ReexportHolder::Own { owner } => format!("{owner} (declared here)"),
        ReexportHolder::Entry { owner, index, entry: text } => format!("{owner} (exports.{}[{index}] '{text}')", entry.list),
    };
    let what = if entry.list == KINDS { "a kind" } else { "an instance or a shape" };
    format!(
        "'{}' is re-exported from both {other} and {} (import {}). An importer names {what} by its exported name alone, so each name is exported once — remove 'reexport: true' from one of the imports, or rename one of the two.",
        entry.name, entry.owner, entry.alias
    )
}

/// The library's own duplicates, reported at the import bringing each.
pub fn reexport_duplicate_diagnostics(graph: &LoadedGraph, library: &LoadedModule) -> Vec<AnalysisDiagnostic> {
    let Some(document) = library.owner.module_document().filter(|document| kind_of(document) == Some(LIBRARY)) else {
        return Vec::new();
    };
    let name = name_of(document).filter(|name| !name.is_empty());
    library_reexports(graph, library)
        .duplicates
        .iter()
        .map(|duplicate| {
            AnalysisDiagnostic::error(
                reexport_duplicate_code(duplicate),
                format!("Telo.Library imports.{}: {}", duplicate.entry.alias, reexport_duplicate_sentence(duplicate)),
                DiagnosticData {
                    resource: name.map(|name| DiagnosticResource { kind: LIBRARY.to_string(), name: name.to_string() }),
                    file_path: Some(library.owner.source.clone()),
                    path: Some(format!("imports.{}", duplicate.entry.alias)),
                    ..Default::default()
                },
            )
        })
        .collect()
}

/// `reexport` on an Application's import, which re-exports nothing: one per entry.
pub fn application_reexport_diagnostics(documents: &[SourcedDocument]) -> Vec<AnalysisDiagnostic> {
    let mut out = Vec::new();
    for document in documents {
        let manifest = document.manifest;
        if kind_of(manifest) != Some(APPLICATION) {
            continue;
        }
        let Some(imports) = manifest.get("imports").and_then(Value::as_object) else { continue };
        for (alias, value) in imports {
            if !value.as_object().is_some_and(|entry| entry.contains_key("reexport")) {
                continue;
            }
            out.push(AnalysisDiagnostic::error(
                "SCHEMA_VIOLATION",
                format!("imports.{alias}: property 'reexport' is not allowed on an Application import"),
                DiagnosticData {
                    resource: name_of(manifest)
                        .filter(|name| !name.is_empty())
                        .map(|name| DiagnosticResource { kind: APPLICATION.to_string(), name: name.to_string() }),
                    file_path: Some(document.source.to_string()),
                    path: Some(format!("imports.{alias}.reexport")),
                    ..Default::default()
                },
            ));
        }
    }
    out
}

/// A kind document resolved, with the module declaring it.
#[derive(Clone)]
struct KindNode<'g> {
    key: String,
    module: &'g LoadedModule,
    module_name: &'g str,
    document: &'g Value,
    is_abstract: bool,
}

impl<'g> KindNode<'g> {
    fn of(module: &'g LoadedModule, module_name: &'g str, document: &'g Value) -> Self {
        Self {
            // Keyed by the declaring module's source: two modules may share a name.
            key: format!("{}\0{}", module.owner.source, name_of(document).unwrap_or_default()),
            module,
            module_name,
            document,
            is_abstract: kind_of(document) == Some(ABSTRACT_KIND),
        }
    }

    fn name(&self) -> &'g str {
        name_of(self.document).unwrap_or_default()
    }

    /// The module's identity: its canonical source.
    fn source(&self) -> &'g str {
        &self.module.owner.source
    }
}

/// A reference slot of a kind: what it declares, and whether it holds one value.
#[derive(Clone)]
struct SlotKind<'g> {
    node: Option<KindNode<'g>>,
    single: bool,
}

/// A named shape or instance a kind names, with the module declaring it.
#[derive(Clone)]
struct Shape<'g> {
    owner: &'g LoadedModule,
    owner_name: &'g str,
    name: String,
}

impl Shape<'_> {
    /// The shape's key: its declaring module's source and its name.
    fn key(&self) -> String {
        format!("{}\0{}", self.owner.owner.source, self.name)
    }
}

fn is_kind_doc(document: &Value) -> bool {
    matches!(kind_of(document), Some(DEFINITION_KIND | ABSTRACT_KIND))
}

fn is_module_doc(document: &Value) -> bool {
    matches!(kind_of(document), Some(LIBRARY | APPLICATION))
}

/// The names a kind's template declares in its own `resources:`, which its bodies' `!ref`s name.
fn template_locals(document: &Value) -> HashSet<&str> {
    document
        .get("resources")
        .and_then(Value::as_array)
        .map(|items| items.iter().filter_map(|item| item.get("metadata").and_then(|metadata| metadata.get("name")).and_then(Value::as_str)).collect())
        .unwrap_or_default()
}

/// A named shape a reach hands off to: its reference as written in `module`, and whether every
/// value on the way there is one.
struct NamedShape<'g> {
    module: &'g LoadedModule,
    reference: String,
    single: bool,
}

/// What every library of one graph re-exports, each read once.
pub struct ReexportReader<'g> {
    graph: LoadedKindScope<'g>,
    memo: HashMap<&'g str, Rc<LibraryReexports>>,
    pending: HashSet<&'g str>,
    chains: HashMap<String, Rc<Vec<KindNode<'g>>>>,
    slots: HashMap<String, Rc<Vec<SlotKind<'g>>>>,
    zones: HashMap<String, Rc<Vec<KindNode<'g>>>>,
    /// Per module read, its shape and instance documents by name.
    declared: HashMap<&'g str, HashMap<&'g str, Vec<&'g Value>>>,
    /// The written-id rule's reading of the graph, read on the first written id.
    written: Option<LoadedWrittenModules>,
}

impl<'g> ReexportReader<'g> {
    pub fn new(graph: LoadedKindScope<'g>) -> Self {
        Self {
            graph,
            memo: HashMap::new(),
            pending: HashSet::new(),
            chains: HashMap::new(),
            slots: HashMap::new(),
            zones: HashMap::new(),
            declared: HashMap::new(),
            written: None,
        }
    }

    pub fn of(&mut self, library: &'g LoadedModule) -> Rc<LibraryReexports> {
        let source = library.owner.source.as_str();
        if let Some(known) = self.memo.get(source) {
            return known.clone();
        }
        // An import cycle reaching back here reads no computed entries for it.
        if !self.pending.insert(source) {
            return Rc::default();
        }
        let result = Rc::new(self.compute(library));
        self.pending.remove(source);
        self.memo.insert(source, result.clone());
        result
    }

    fn compute(&mut self, library: &'g LoadedModule) -> LibraryReexports {
        let document = library.owner.module_document();
        let (Some(document), Some(library_name)) = (document.filter(|d| kind_of(d) == Some(LIBRARY)), module_name_of(library).filter(|name| !name.is_empty()))
        else {
            return LibraryReexports::default();
        };
        let marked = marked_imports(Some(document));
        if marked.is_empty() {
            return LibraryReexports::default();
        }

        // The marked imports by the module each reaches, keyed by its source: the first marking
        // wins.
        let library_source = library.owner.source.as_str();
        let mut alias_of_owner: HashMap<&str, &str> = HashMap::new();
        for alias in &marked {
            let Some(target) = import_target(self.graph, library, alias) else { continue };
            if module_name_of(target).is_some() && target.owner.source != library_source {
                alias_of_owner.entry(target.owner.source.as_str()).or_insert(alias);
            }
        }

        let own = self.kinds_of(library);
        let selected = self.selection(&own);

        // Every selected kind, then each concrete kind a slot declares; one brought from a marked
        // import brings its own slots' kinds in turn.
        let mut reached: Vec<KindNode<'g>> = selected.values().cloned().collect();
        let mut seen: HashSet<String> = reached.iter().map(|node| node.key.clone()).collect();
        let mut kinds: IndexMap<String, KindNode<'g>> = IndexMap::new();
        let mut resources: IndexMap<String, Shape<'g>> = IndexMap::new();
        let mut index = 0;
        while index < reached.len() {
            let node = reached[index].clone();
            index += 1;
            if !node.is_abstract && node.source() != library_source {
                kinds.insert(node.key.clone(), node.clone());
            }
            for shape in self.shapes_named_by(&node) {
                resources.insert(shape.key(), shape);
            }
            if !selected.contains_key(&node.key) && !alias_of_owner.contains_key(node.source()) {
                continue;
            }
            for slot in self.slots_of(&node).iter() {
                let Some(target) = slot.node.as_ref() else { continue };
                if target.is_abstract || target.source() == library_source || !seen.insert(target.key.clone()) {
                    continue;
                }
                reached.push(target.clone());
            }
        }
        // An instance a marked import's module declares comes with its selected or brought kind.
        let marked_aliases: IndexSet<&str> = alias_of_owner.values().copied().collect();
        for alias in marked_aliases {
            let Some(target) = import_target(self.graph, library, alias) else { continue };
            for (shape, kind) in self.instances_of(target) {
                if seen.contains(&kind.key) {
                    resources.insert(shape.key(), shape);
                }
            }
        }
        // A brought shape brings the shapes it names, transitively; each owner exports its own.
        let mut index = 0;
        while index < resources.len() {
            let shape = resources[index].clone();
            for next in self.shapes_named_by_shape(&shape) {
                resources.entry(next.key()).or_insert(next);
            }
            index += 1;
        }

        let mut candidates: Vec<ComputedReexport> = Vec::new();
        for node in kinds.values() {
            if let Some(alias) = alias_of_owner.get(node.source()) {
                if exports_kind(node.module, node.name()) {
                    candidates.push(ComputedReexport {
                        list: KINDS,
                        name: node.name().to_string(),
                        alias: alias.to_string(),
                        owner: node.module_name.to_string(),
                    });
                }
            }
        }
        for shape in resources.values() {
            if let Some(alias) = alias_of_owner.get(shape.owner.owner.source.as_str()) {
                if exports_resource(shape.owner, &shape.name) {
                    candidates.push(ComputedReexport {
                        list: RESOURCES,
                        name: shape.name.clone(),
                        alias: alias.to_string(),
                        owner: shape.owner_name.to_string(),
                    });
                }
            }
        }
        let order: HashMap<&str, usize> = marked.iter().enumerate().map(|(index, alias)| (*alias, index)).collect();
        candidates.sort_by(|a, b| {
            order[a.alias.as_str()]
                .cmp(&order[b.alias.as_str()])
                .then_with(|| (a.list != KINDS).cmp(&(b.list != KINDS)))
                .then_with(|| a.name.cmp(&b.name))
        });
        self.admit(library, library_name, document, &own, candidates)
    }

    /// The candidates the library's export tables take, and the duplicates refused.
    fn admit(
        &mut self,
        library: &'g LoadedModule,
        library_name: &str,
        document: &Value,
        own: &[KindNode<'g>],
        candidates: Vec<ComputedReexport>,
    ) -> LibraryReexports {
        let exports = document.get("exports");
        let mut taken: HashMap<&str, HashMap<String, ReexportHolder>> = HashMap::from([(KINDS, HashMap::new()), (RESOURCES, HashMap::new())]);
        let mut written: HashSet<(&str, String)> = HashSet::new();
        for node in own {
            taken.get_mut(KINDS).expect("the kinds table").insert(node.name().to_string(), ReexportHolder::Own { owner: library_name.to_string() });
        }
        for list in [KINDS, RESOURCES] {
            let Some(entries) = exports.and_then(|exports| exports.get(list)).and_then(Value::as_array) else { continue };
            for (index, entry) in entries.iter().enumerate() {
                let Some(entry) = entry.as_str() else { continue };
                let parsed = parse_export_entry(entry);
                let alias = parsed.alias.filter(|alias| *alias != "Self");
                if let Some(alias) = alias {
                    written.insert((list, format!("{alias}.{}", parsed.name)));
                }
                if taken[list].contains_key(parsed.name) {
                    continue;
                }
                let owner = match alias {
                    Some(alias) => self.entry_owner(library, list, alias, parsed.name).unwrap_or_else(|| alias.to_string()),
                    None => library_name.to_string(),
                };
                taken
                    .get_mut(list)
                    .expect("the list's table")
                    .insert(parsed.name.to_string(), ReexportHolder::Entry { owner, index, entry: entry.to_string() });
            }
        }
        let mut out = LibraryReexports::default();
        for candidate in candidates {
            if written.contains(&(candidate.list, format!("{}.{}", candidate.alias, candidate.name))) {
                continue;
            }
            let table = taken.get_mut(candidate.list).expect("the list's table");
            if let Some(first) = table.get(&candidate.name) {
                if matches!(first, ReexportHolder::Import { alias, .. } if *alias == candidate.alias) {
                    continue;
                }
                out.duplicates.push(ReexportDuplicate { entry: candidate, first: first.clone() });
                continue;
            }
            table.insert(
                candidate.name.clone(),
                ReexportHolder::Import { owner: candidate.owner.clone(), alias: candidate.alias.clone() },
            );
            out.entries.push(candidate);
        }
        out
    }

    /// The module a written `exports` re-export entry leads to, for naming it.
    fn entry_owner(&mut self, library: &'g LoadedModule, list: &str, alias: &str, name: &str) -> Option<String> {
        if list == KINDS {
            return self.resolve(library, &format!("{alias}.{name}")).map(|node| node.module_name.to_string());
        }
        let graph = self.graph;
        export_owner(graph, library, alias, name, &mut |module| self.of(module)).and_then(module_name_of).map(str::to_string)
    }

    /// The library's selection: its own concrete kinds, grown to a fixpoint.
    fn selection(&mut self, own: &[KindNode<'g>]) -> IndexMap<String, KindNode<'g>> {
        let mut selected: IndexMap<String, KindNode<'g>> =
            own.iter().filter(|node| !node.is_abstract).map(|node| (node.key.clone(), node.clone())).collect();
        let own_keys: HashSet<&str> = own.iter().map(|node| node.key.as_str()).collect();
        // An abstract some kind of the library extends: its variants are the library's own.
        let mut extended_by_own: HashSet<String> = HashSet::new();
        for node in own {
            for ancestor in self.chain_of(node).iter() {
                if ancestor.key != node.key {
                    extended_by_own.insert(ancestor.key.clone());
                }
            }
        }

        let mut grew = true;
        while grew {
            grew = false;
            let mut reached: HashSet<String> = HashSet::new();
            let mut contracts: IndexMap<&'g str, &'g LoadedModule> = IndexMap::new();
            let mut slot_types: HashSet<String> = HashSet::new();
            let snapshot: Vec<KindNode<'g>> = selected.values().cloned().collect();
            for node in &snapshot {
                for ancestor in self.chain_of(node).iter() {
                    reached.insert(ancestor.key.clone());
                    if ancestor.is_abstract {
                        contracts.entry(ancestor.source()).or_insert(ancestor.module);
                    }
                }
                for slot in self.slots_of(node).iter() {
                    if let Some(target) = &slot.node {
                        slot_types.insert(target.key.clone());
                    }
                }
            }
            let contract_sources: IndexSet<&str> = contracts.keys().copied().collect();
            for contract in contracts.values() {
                for candidate in self.kinds_of(contract) {
                    if candidate.is_abstract || selected.contains_key(&candidate.key) || own_keys.contains(candidate.key.as_str()) {
                        continue;
                    }
                    let operation = self.slots_of(&candidate).iter().any(|slot| {
                        slot.single
                            && slot.node.as_ref().is_some_and(|target| {
                                contract_sources.contains(target.source()) && reached.contains(&target.key)
                            })
                    });
                    let closed_variant = self.chain_of(&candidate).iter().any(|ancestor| {
                        ancestor.key != candidate.key
                            && ancestor.is_abstract
                            && contract_sources.contains(ancestor.source())
                            && slot_types.contains(&ancestor.key)
                            && !extended_by_own.contains(&ancestor.key)
                    });
                    let zone = self.zones_of(&candidate).iter().any(|zone| reached.contains(&zone.key));
                    if operation || closed_variant || zone {
                        selected.insert(candidate.key.clone(), candidate);
                        grew = true;
                    }
                }
            }
        }
        selected
    }

    /// Every kind document a module declares.
    fn kinds_of(&self, module: &'g LoadedModule) -> Vec<KindNode<'g>> {
        let Some(module_name) = module_name_of(module) else { return Vec::new() };
        module
            .files()
            .flat_map(|file| file.documents())
            .filter(|document| is_kind_doc(document) && name_of(document).is_some())
            .map(|document| KindNode::of(module, module_name, document))
            .collect()
    }

    /// The documents a shape's name stands for in the module declaring it, in written order.
    fn documents_of(&mut self, shape: &Shape<'g>) -> &[&'g Value] {
        let module = shape.owner;
        let by_name = self.declared.entry(&module.owner.source).or_insert_with(|| {
            let mut by_name: HashMap<&'g str, Vec<&'g Value>> = HashMap::new();
            for document in module.files().flat_map(|file| file.documents()).filter(|document| !is_kind_doc(document) && !is_module_doc(document)) {
                if let Some(name) = name_of(document) {
                    by_name.entry(name).or_default().push(document);
                }
            }
            by_name
        });
        by_name.get(shape.name.as_str()).map(Vec::as_slice).unwrap_or_default()
    }

    /// A named shape's schema, the document its pointers and local `$ref`s resolve against.
    fn shape_schema_of(&mut self, shape: &Shape<'g>) -> Option<&'g Value> {
        self.documents_of(shape).iter().find_map(|document| document.get("schema").filter(|schema| schema.is_object()))
    }

    /// The kind `written`, spelled in `module`, resolves to; `None` for a built-in or nothing.
    fn resolve(&mut self, module: &'g LoadedModule, written: &str) -> Option<KindNode<'g>> {
        if written.starts_with("Telo.") {
            return None;
        }
        let graph = self.graph;
        if let Some(found) = kind_document_in(graph, module, written, &mut |module| self.of(module)).filter(|found| is_kind_doc(found.document)) {
            return Some(KindNode::of(found.module, found.module_name, found.document));
        }
        let (prefix, name) = written.split_once('.').filter(|(prefix, _)| !prefix.is_empty())?;
        let target = import_target(self.graph, module, prefix)?;
        let alias = self.of(target).entries.iter().find(|entry| entry.list == KINDS && entry.name == name).map(|entry| entry.alias.clone())?;
        self.resolve(target, &format!("{alias}.{name}"))
    }

    /// The kind and every kind it extends, nearest first.
    fn chain_of(&mut self, node: &KindNode<'g>) -> Rc<Vec<KindNode<'g>>> {
        if let Some(known) = self.chains.get(&node.key) {
            return known.clone();
        }
        let mut chain = vec![node.clone()];
        let mut seen: HashSet<String> = HashSet::from([node.key.clone()]);
        let mut current = node.clone();
        while let Some(written) = current.document.get("extends").and_then(Value::as_str) {
            let Some(parent) = self.resolve(current.module, written) else { break };
            if !seen.insert(parent.key.clone()) {
                break;
            }
            chain.push(parent.clone());
            current = parent;
        }
        let chain = Rc::new(chain);
        self.chains.insert(node.key.clone(), chain.clone());
        chain
    }

    /// The reference slots a kind declares, its ancestors' included, and those of every named
    /// shape its schema reaches, transitively.
    fn slots_of(&mut self, node: &KindNode<'g>) -> Rc<Vec<SlotKind<'g>>> {
        if let Some(known) = self.slots.get(&node.key) {
            return known.clone();
        }
        let mut out = Vec::new();
        // The shapes to enter, the next last: each once per singleness.
        let mut pending: Vec<NamedShape<'g>> = Vec::new();
        let mut entered: HashSet<String> = HashSet::new();
        let mut kinds: HashMap<(&'g str, String), Option<KindNode<'g>>> = HashMap::new();
        for declaring in self.chain_of(node).iter() {
            let Some(schema) = declaring.document.get("schema").filter(|schema| schema.is_object()) else { continue };
            self.add_slots(&mut out, &mut pending, &mut kinds, declaring.module, &reach_of_schema(schema), true);
            while let Some(NamedShape { module, reference, single }) = pending.pop() {
                let parts = schema_reference_parts(&reference);
                let Some(named) = parts.shape.and_then(|id| self.shape_of_id(module, id)) else { continue };
                let Some(schema) = self.shape_schema_of(&named) else { continue };
                if !entered.insert(format!("{}\0{}\0{single}", named.key(), parts.pointer)) {
                    continue;
                }
                let Some(target) = resolve_schema_pointer(schema, parts.pointer).filter(|target| target.is_object()) else { continue };
                self.add_slots(&mut out, &mut pending, &mut kinds, named.owner, &reach_of_node(schema, target), single);
            }
        }
        let out = Rc::new(out);
        self.slots.insert(node.key.clone(), out.clone());
        out
    }

    /// The slots of one reach read in `module`, single only where `single` holds on the way in, each
    /// kind resolved once in `kinds`, and the named shapes its stops name put before those pending.
    fn add_slots(
        &mut self,
        out: &mut Vec<SlotKind<'g>>,
        pending: &mut Vec<NamedShape<'g>>,
        kinds: &mut HashMap<(&'g str, String), Option<KindNode<'g>>>,
        module: &'g LoadedModule,
        reach: &SchemaReach,
        single: bool,
    ) {
        for path in &reach.paths {
            let one = single && path.single_valued;
            for kind in path.refs.iter().flat_map(|entry| &entry.kinds) {
                let node = kinds.entry((&module.owner.source, kind.clone())).or_insert_with(|| self.resolve(module, kind)).clone();
                out.push(SlotKind { node, single: one });
            }
        }
        for stop in reach.stops.iter().rev() {
            let single = single && stop.single_valued;
            pending.extend(stop.shapes.iter().rev().map(|reference| NamedShape { module, reference: reference.clone(), single }));
        }
    }

    /// Every top-level instance a module declares, with the kind it resolves to.
    fn instances_of(&mut self, module: &'g LoadedModule) -> Vec<(Shape<'g>, KindNode<'g>)> {
        let Some(owner_name) = module_name_of(module) else { return Vec::new() };
        let mut out = Vec::new();
        for document in module.files().flat_map(|file| file.documents()) {
            if is_kind_doc(document) || is_module_doc(document) {
                continue;
            }
            let (Some(name), Some(kind)) = (name_of(document), kind_of(document)) else { continue };
            if let Some(node) = self.resolve(module, kind) {
                out.push((Shape { owner: module, owner_name, name: name.to_string() }, node));
            }
        }
        out
    }

    /// The kinds a kind's zone requirements name, its ancestors' included.
    fn zones_of(&mut self, node: &KindNode<'g>) -> Rc<Vec<KindNode<'g>>> {
        if let Some(known) = self.zones.get(&node.key) {
            return known.clone();
        }
        let mut out = Vec::new();
        for declaring in self.chain_of(node).iter() {
            let Some(schema) = declaring.document.get("schema").filter(|schema| schema.is_object()) else { continue };
            let fields: Vec<&Value> = match schema.get("properties") {
                Some(Value::Object(properties)) => properties.values().collect(),
                Some(Value::Array(properties)) => properties.iter().collect(),
                _ => Vec::new(),
            };
            for place in std::iter::once(schema).chain(fields) {
                if let Some(resolved) = required_zone_kind(place).and_then(|zone| self.resolve(declaring.module, zone)) {
                    out.push(resolved);
                }
            }
        }
        let out = Rc::new(out);
        self.zones.insert(node.key.clone(), out.clone());
        out
    }

    /// The named shapes and instances a kind's document names, by `$ref` or `!ref`: its own or an
    /// ancestor's `schema`, `status` and template bodies, and its contract and signature as the
    /// nearest kind on its chain declares them.
    fn shapes_named_by(&mut self, node: &KindNode<'g>) -> Vec<Shape<'g>> {
        let mut out = Vec::new();
        let chain = self.chain_of(node);
        let none = HashSet::new();
        for declaring in chain.iter() {
            for field in ["schema", "status"] {
                self.add_names(declaring.module, declaring.document.get(field), &none, &mut out);
            }
            let locals = template_locals(declaring.document);
            for field in TEMPLATE_BODY_FIELDS {
                self.add_names(declaring.module, declaring.document.get(field), &locals, &mut out);
            }
        }
        for field in KIND_SHAPE_FIELDS {
            let Some(declaring) = chain.iter().find(|ancestor| ancestor.document.get(field).is_some()) else { continue };
            let value = &declaring.document[field];
            if let Some(name) = value.as_str() {
                self.add(declaring.module, None, name, &mut out);
            } else if is_resolved_reference(value) {
                self.add(declaring.module, None, value["name"].as_str().unwrap_or_default(), &mut out);
            }
            self.add_names(declaring.module, Some(value), &none, &mut out);
        }
        out
    }

    /// The shapes a named shape or instance names in turn: a `$ref` or `!ref` anywhere in its document.
    fn shapes_named_by_shape(&mut self, shape: &Shape<'g>) -> Vec<Shape<'g>> {
        let mut out = Vec::new();
        let none = HashSet::new();
        for document in self.documents_of(shape).to_vec() {
            let Some(map) = document.as_object() else { continue };
            for value in map.iter().filter(|(key, _)| !matches!(key.as_str(), "kind" | "metadata")).map(|(_, value)| value) {
                self.add_names(shape.owner, Some(value), &none, &mut out);
            }
        }
        out
    }

    /// The shape or instance `name` written through `alias` in `module`, with the module declaring it.
    fn shape_owned_by(&mut self, module: &'g LoadedModule, alias: Option<&str>, name: &str) -> Option<Shape<'g>> {
        let graph = self.graph;
        let owner = match alias {
            None | Some("Self") => Some(module),
            Some(alias) if module_name_of(module) == Some(alias) => Some(module),
            Some(alias) => export_owner(graph, module, alias, name, &mut |module| self.of(module)),
        };
        owner.and_then(|owner| module_name_of(owner).map(|owner_name| Shape { owner, owner_name, name: name.to_string() }))
    }

    fn add(&mut self, module: &'g LoadedModule, alias: Option<&str>, name: &str, out: &mut Vec<Shape<'g>>) {
        if let Some(shape) = self.shape_owned_by(module, alias, name) {
            out.push(shape);
        }
    }

    /// The shape a non-local `$ref`'s id names in `module`: authored `telo://<Alias>/<Shape>`
    /// through `module`'s imports, a written `telo:<Module>/<Shape>` by the written-id rule.
    fn shape_of_id(&mut self, module: &'g LoadedModule, id: &str) -> Option<Shape<'g>> {
        if let Some((authority, type_name)) = parse_telo_type_ref(id) {
            return self.shape_owned_by(module, Some(authority), type_name);
        }
        let (module_name, type_name) = parse_canonical_type_schema_id(id)?;
        let graph = self.graph;
        let written = self.written.get_or_insert_with(|| loaded_written_modules(graph));
        let answer = written_module_of(module_name, written.key_of(&module.owner.source), written)?;
        let source = written.source_of(answer.identity()?)?.to_string();
        let owner = graph.modules.get(&source)?;
        let owner_name = module_name_of(owner)?;
        Some(Shape { owner, owner_name, name: type_name.to_string() })
    }

    /// Each shape or instance a `$ref` or plain `!ref` under `value` names; a `!ref` to a name in
    /// `locals` names a template's own resource instead.
    fn add_names(&mut self, module: &'g LoadedModule, value: Option<&Value>, locals: &HashSet<&str>, out: &mut Vec<Shape<'g>>) {
        let Some(value) = value else { return };
        if ref_sentinel_source(value).is_some() {
            if let Some(target) = ref_sentinel_target(value).filter(|target| target.indexes.is_empty()) {
                if target.alias.is_some() || !locals.contains(target.name.as_str()) {
                    self.add(module, target.alias.as_deref(), &target.name, out);
                }
            }
            return;
        }
        if is_tagged_sentinel(value) {
            return;
        }
        match value {
            Value::Array(items) => items.iter().for_each(|item| self.add_names(module, Some(item), locals, out)),
            Value::Object(map) => {
                if let Some(id) = map.get("$ref").and_then(Value::as_str).and_then(|reference| schema_reference_parts(reference).shape) {
                    if let Some(shape) = self.shape_of_id(module, id) {
                        out.push(shape);
                    }
                }
                map.values().for_each(|child| self.add_names(module, Some(child), locals, out));
            }
            _ => {}
        }
    }

}

/// The string entries of a module's own `exports.<list>`, or `None` when it declares no list.
fn exported_list<'g>(module: &'g LoadedModule, list: &str) -> Option<Vec<&'g str>> {
    let entries = module.owner.module_document()?.get("exports")?.get(list)?.as_array()?;
    Some(entries.iter().filter_map(Value::as_str).collect())
}

fn is_own_entry(entry: &str, name: &str) -> bool {
    let parsed = parse_export_entry(entry);
    parsed.name == name && matches!(parsed.alias, None | Some("Self"))
}

/// Whether `module` exports its own kind `name`: it gates nothing, or lists it bare.
fn exports_kind(module: &LoadedModule, name: &str) -> bool {
    exported_list(module, KINDS).is_none_or(|entries| entries.iter().any(|entry| is_own_entry(entry, name)))
}

/// Whether `module` exports its own instance or shape `name`.
fn exports_resource(module: &LoadedModule, name: &str) -> bool {
    exported_list(module, RESOURCES).is_some_and(|entries| entries.iter().any(|entry| is_own_entry(entry, name)))
}
