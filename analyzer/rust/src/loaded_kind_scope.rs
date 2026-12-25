//! A written kind resolved over a LOADED graph, before any registry exists: the prefix through
//! the declaring module's own import edges (`Self` and the module's own name naming the module
//! itself), the name to the kind document the target declares — or, for a library re-exporting
//! it (`exports.kinds: [<Alias>.<Kind>]`, or a computed entry of a `reexport: true` import), the
//! one its own import reaches. A built-in `Telo.<Kind>` is in no loaded module and resolves to
//! nothing here. Mirrors `../../nodejs/src/loaded-kind-scope.ts`.
//!
//! A library's computed re-exports are asked of `reexports_of`, which a caller holding a reader
//! answers from its memo.

use std::collections::HashSet;
use std::rc::Rc;

use indexmap::IndexMap;
use serde_json::Value;

use crate::export_entries::parse_export_entry;
use crate::kind_declaration::is_kind_document;
use crate::loaded_types::{ImportEdge, LoadedGraph, LoadedModule, ScopedImportEdge};
use crate::module_identity::ModuleIdentities;
use crate::reexport_selection::{marked_imports, LibraryReexports};
use crate::types::name_of;

/// What resolving a kind reads of a graph, before or after the graph is one.
#[derive(Clone, Copy)]
pub struct LoadedKindScope<'g> {
    pub modules: &'g IndexMap<String, LoadedModule>,
    pub import_edges: &'g IndexMap<String, IndexMap<String, ImportEdge>>,
    /// Absent while the load is still reading them.
    pub scoped_import_edges: Option<&'g IndexMap<String, Vec<ScopedImportEdge>>>,
    /// Absent before the load assigned them.
    pub module_identities: Option<&'g ModuleIdentities>,
}

impl<'g> From<&'g LoadedGraph> for LoadedKindScope<'g> {
    fn from(graph: &'g LoadedGraph) -> Self {
        LoadedKindScope {
            modules: &graph.modules,
            import_edges: &graph.import_edges,
            scoped_import_edges: Some(&graph.scoped_import_edges),
            module_identities: Some(&graph.module_identities),
        }
    }
}

/// Answers what a library's `reexport: true` imports bring into its export tables.
pub type ReexportsOf<'f, 'g> = dyn FnMut(&'g LoadedModule) -> Rc<LibraryReexports> + 'f;

/// What `module`'s `reexport: true` imports bring into its export tables.
pub fn computed_reexports_of<'g>(module: &'g LoadedModule, reexports_of: &mut ReexportsOf<'_, 'g>) -> Rc<LibraryReexports> {
    if marked_imports(module.owner.module_document()).is_empty() {
        return Rc::default();
    }
    reexports_of(module)
}

/// The module's name: its module document's `metadata.name`.
pub fn module_name_of(module: &LoadedModule) -> Option<&str> {
    module.owner.module_document().and_then(name_of)
}

/// The import aliased `alias` in one of `module`'s files, as the graph resolved it.
pub fn import_target<'g>(graph: LoadedKindScope<'g>, module: &LoadedModule, alias: &str) -> Option<&'g LoadedModule> {
    for file in module.files() {
        if let Some(edge) = graph.import_edges.get(&file.source).and_then(|edges| edges.get(alias)) {
            return graph.modules.get(&edge.target_source);
        }
    }
    None
}

/// The list `exports.<list>` of a module's own document, its string entries only.
fn exported_entries<'g>(module: &'g LoadedModule, list: &str) -> Vec<&'g str> {
    module
        .owner
        .module_document()
        .and_then(|document| document.get("exports"))
        .and_then(|exports| exports.get(list))
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect()
}

/// The module declaring the instance or named shape `name` that `module` reaches through its
/// import `alias`: the import's target, or — where its `exports.resources` re-exports the name
/// (`<Alias>.<name>`, written or computed) — the module that entry leads to, followed through
/// every hop.
pub fn export_owner<'g>(
    graph: LoadedKindScope<'g>,
    module: &LoadedModule,
    alias: &str,
    name: &str,
    reexports_of: &mut ReexportsOf<'_, 'g>,
) -> Option<&'g LoadedModule> {
    let mut seen: HashSet<&str> = HashSet::new();
    let mut target = import_target(graph, module, alias);
    while let Some(current) = target {
        if !seen.insert(current.owner.source.as_str()) {
            break;
        }
        let computed = computed_reexports_of(current, reexports_of);
        let written = exported_entries(current, "resources").into_iter().map(parse_export_entry).find(|entry| entry.name == name);
        let next = match written {
            Some(entry) => entry.alias.map(str::to_string),
            None => computed.entries.iter().find(|entry| entry.list == "resources" && entry.name == name).map(|entry| entry.alias.clone()),
        };
        match next.as_deref() {
            None | Some("Self") => return Some(current),
            Some(next) => target = import_target(graph, current, next),
        }
    }
    None
}

/// A kind document a module declares, found by its name.
fn kind_document_named<'g>(module: &'g LoadedModule, name: &str) -> Option<&'g Value> {
    module.files().flat_map(|file| file.documents()).find(|document| is_kind_document(document) && name_of(document) == Some(name))
}

/// A kind document, with the module declaring it.
#[derive(Clone, Copy)]
pub struct KindDocumentIn<'g> {
    pub module: &'g LoadedModule,
    pub module_name: &'g str,
    pub document: &'g Value,
}

/// The kind document `kind`, written in `module`, names — with the module declaring it.
pub fn kind_document_in<'g>(
    graph: LoadedKindScope<'g>,
    module: &'g LoadedModule,
    kind: &str,
    reexports_of: &mut ReexportsOf<'_, 'g>,
) -> Option<KindDocumentIn<'g>> {
    kind_document_in_seen(graph, module, kind, &mut HashSet::new(), reexports_of)
}

fn kind_document_in_seen<'g>(
    graph: LoadedKindScope<'g>,
    module: &'g LoadedModule,
    kind: &str,
    seen: &mut HashSet<String>,
    reexports_of: &mut ReexportsOf<'_, 'g>,
) -> Option<KindDocumentIn<'g>> {
    let (prefix, name) = kind.split_once('.').filter(|(prefix, _)| !prefix.is_empty())?;
    let own = prefix == "Self" || module_name_of(module) == Some(prefix);
    let target = if own { Some(module) } else { import_target(graph, module, prefix) }?;
    let module_name = module_name_of(target)?;
    if !seen.insert(format!("{}\0{name}", target.owner.source)) {
        return None;
    }
    if let Some(document) = kind_document_named(target, name) {
        return Some(KindDocumentIn { module: target, module_name, document });
    }
    if own {
        return None;
    }
    let written = exported_entries(target, "kinds")
        .into_iter()
        .find(|entry| entry.split_once('.').is_some_and(|(alias, suffix)| !alias.is_empty() && suffix == name));
    if let Some(entry) = written {
        return kind_document_in_seen(graph, target, entry, seen, reexports_of);
    }
    let computed = computed_reexports_of(target, reexports_of);
    let alias = computed.entries.iter().find(|entry| entry.list == "kinds" && entry.name == name).map(|entry| entry.alias.clone())?;
    kind_document_in_seen(graph, target, &format!("{alias}.{name}"), seen, reexports_of)
}
