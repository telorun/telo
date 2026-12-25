//! A written canonical schema id, `telo:<Name>/<Type>` as a manifest writes it, is a written
//! reference like `telo://<Alias>/<Type>`: `<Name>` is a module NAME, resolved from where the
//! writer stands to the identity of the module it means (`module_identity`) — the id
//! canonicalization mints. The rule reads names and graph structure only, never what a module
//! declares, so it answers alike in every configuration:
//!
//!  1. the writer's own name means the writer;
//!  2. else the targets of the writer's own `imports:` entries and scoped imports carrying
//!     `<Name>` — one is the answer, two or more are ambiguous;
//!  3. else the modules of the graph carrying `<Name>` — one is the answer, two or more are
//!     ambiguous.
//!
//! A minted id is an identity and is never read here. In a graph whose names are unique every
//! answer is the name itself.
//!
//! Mirrors `../../nodejs/src/written-schema-id.ts`. A registration here reads one graph, so
//! [`WrittenModules`] holds the graphs it is given in order without Node's per-graph memo.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use crate::loaded_kind_scope::LoadedKindScope;
use crate::loaded_types::LoadedGraph;
use crate::module_identity::declared_module_name;

/// What the rule reads of a graph.
pub trait WrittenModuleGraph {
    /// The name module identity `identity` carries, when the graph holds it.
    fn name_of(&self, identity: &str) -> Option<&str>;
    /// The distinct identities the `imports:` entries and scoped imports of the module `writer`
    /// reach.
    fn import_targets_of(&self, writer: &str) -> Vec<&str>;
    /// Every identity of the graph carrying `name`, in claim order.
    fn modules_named(&self, name: &str) -> Vec<&str>;
    /// The canonical source of the module `identity`.
    fn source_of(&self, identity: &str) -> Option<&str>;
}

/// One module a written id may mean.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WrittenModuleCandidate {
    pub identity: String,
    pub source: Option<String>,
}

/// The module a written id names, or every module it may name when the rule finds two or more
/// at one step.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WrittenModuleAnswer {
    Identity(String),
    Ambiguous(Vec<WrittenModuleCandidate>),
}

impl WrittenModuleAnswer {
    /// The identity the answer resolves to, when it resolves to one.
    pub fn identity(&self) -> Option<&str> {
        match self {
            WrittenModuleAnswer::Identity(identity) => Some(identity),
            WrittenModuleAnswer::Ambiguous(_) => None,
        }
    }
}

/// The module the name `name`, written in a canonical id by the module `writer`, means; `None`
/// when no module of the graph carries it.
pub fn written_module_of(name: &str, writer: Option<&str>, graph: &dyn WrittenModuleGraph) -> Option<WrittenModuleAnswer> {
    if let Some(writer) = writer.filter(|writer| graph.name_of(writer) == Some(name)) {
        return Some(WrittenModuleAnswer::Identity(writer.to_string()));
    }
    let imported: Vec<&str> = match writer {
        Some(writer) => graph.import_targets_of(writer).into_iter().filter(|target| graph.name_of(target) == Some(name)).collect(),
        None => Vec::new(),
    };
    let step = if imported.is_empty() { graph.modules_named(name) } else { imported };
    match step.as_slice() {
        [] => None,
        [one] => Some(WrittenModuleAnswer::Identity(one.to_string())),
        many => Some(WrittenModuleAnswer::Ambiguous(
            many.iter()
                .map(|identity| WrittenModuleCandidate { identity: identity.to_string(), source: graph.source_of(identity).map(str::to_string) })
                .collect(),
        )),
    }
}

/// A module read with no graph around it: its own name names it, and no other module is known.
/// Enough to ask whether a written id names the writer itself, which rule 1 alone decides — a
/// name rules 2 and 3 answer is never the writer's own.
pub struct StandaloneWrittenModule<'a> {
    pub identity: &'a str,
    pub name: &'a str,
}

impl WrittenModuleGraph for StandaloneWrittenModule<'_> {
    fn name_of(&self, identity: &str) -> Option<&str> {
        (identity == self.identity).then_some(self.name)
    }

    fn import_targets_of(&self, _: &str) -> Vec<&str> {
        Vec::new()
    }

    fn modules_named(&self, _: &str) -> Vec<&str> {
        Vec::new()
    }

    fn source_of(&self, _: &str) -> Option<&str> {
        None
    }
}

/// The rule's reading of a loaded graph, and the key it names each module by: its identity, or its
/// source where the graph carries no identity record.
#[derive(Debug, Default)]
pub struct LoadedWrittenModules {
    keys: HashMap<String, String>,
    names: HashMap<String, String>,
    sources: HashMap<String, String>,
    by_name: HashMap<String, Vec<String>>,
    imports: HashMap<String, Vec<String>>,
}

impl LoadedWrittenModules {
    /// What the module at `source` is keyed by.
    pub fn key_of(&self, source: &str) -> Option<&str> {
        self.keys.get(source).map(String::as_str)
    }
}

impl WrittenModuleGraph for LoadedWrittenModules {
    fn name_of(&self, identity: &str) -> Option<&str> {
        self.names.get(identity).map(String::as_str)
    }

    fn import_targets_of(&self, writer: &str) -> Vec<&str> {
        self.imports.get(writer).into_iter().flatten().map(String::as_str).collect()
    }

    fn modules_named(&self, name: &str) -> Vec<&str> {
        self.by_name.get(name).into_iter().flatten().map(String::as_str).collect()
    }

    fn source_of(&self, identity: &str) -> Option<&str> {
        self.sources.get(identity).map(String::as_str)
    }
}

/// What the rule reads of a loaded graph, over its module identities and its import edges.
pub fn loaded_written_modules<'g>(graph: impl Into<LoadedKindScope<'g>>) -> LoadedWrittenModules {
    let graph = graph.into();
    let mut read = LoadedWrittenModules::default();
    for source in graph.modules.keys() {
        let key = graph.module_identities.map_or(Some(source.as_str()), |identities| identities.identity_of(source));
        if let Some(key) = key {
            read.keys.insert(source.clone(), key.to_string());
        }
    }
    for (source, module) in graph.modules {
        let (Some(key), Some(name)) = (read.key_of(source).map(str::to_string), declared_module_name(module)) else { continue };
        if read.names.contains_key(&key) {
            continue;
        }
        read.names.insert(key.clone(), name.to_string());
        read.sources.insert(key.clone(), source.clone());
        read.by_name.entry(name.to_string()).or_default().push(key.clone());
        let mut seen: HashSet<String> = HashSet::new();
        let mut targets = Vec::new();
        for file in module.files() {
            let imports = graph.import_edges.get(&file.source).into_iter().flat_map(|edges| edges.values());
            let scoped = graph.scoped_import_edges.and_then(|edges| edges.get(&file.source));
            for edge in imports.chain(scoped.into_iter().flatten().map(|scoped| &scoped.edge)) {
                if let Some(target) = read.key_of(&edge.target_source) {
                    if seen.insert(target.to_string()) {
                        targets.push(target.to_string());
                    }
                }
            }
        }
        read.imports.insert(key, targets);
    }
    // Claim order: the record lists identities as they were claimed.
    if let Some(identities) = graph.module_identities {
        let order: HashMap<&str, usize> = identities.entries().enumerate().map(|(index, (identity, _))| (identity, index)).collect();
        for list in read.by_name.values_mut() {
            list.sort_by_key(|identity| order.get(identity.as_str()).copied().unwrap_or(0));
        }
    }
    read
}

/// The written-id answers of every module some registered graph holds, each read in the first
/// graph registered that holds it.
#[derive(Debug, Clone, Default)]
pub struct WrittenModules {
    graphs: Vec<Arc<LoadedWrittenModules>>,
    graph_by_writer: HashMap<String, usize>,
}

impl WrittenModules {
    /// Every module `graph` holds answers through it, unless an earlier graph holds it.
    pub fn register(&mut self, graph: &LoadedGraph) {
        let read = Arc::new(loaded_written_modules(graph));
        let index = self.graphs.len();
        for source in graph.modules.keys() {
            let Some(identity) = read.key_of(source) else { continue };
            if read.name_of(identity).is_some() && !self.graph_by_writer.contains_key(identity) {
                self.graph_by_writer.insert(identity.to_string(), index);
            }
        }
        self.graphs.push(read);
    }

    /// What `name`, written in a canonical id by the module `writer`, means; `None` for a writer
    /// no registered graph holds.
    pub fn answer(&self, name: &str, writer: Option<&str>) -> Option<WrittenModuleAnswer> {
        let graph = &self.graphs[*self.graph_by_writer.get(writer?)?];
        written_module_of(name, writer, graph.as_ref())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Modules by identity: each name, source and import targets.
    struct Graph(Vec<(&'static str, &'static str, &'static str, Vec<&'static str>)>);

    impl WrittenModuleGraph for Graph {
        fn name_of(&self, identity: &str) -> Option<&str> {
            self.0.iter().find(|module| module.0 == identity).map(|module| module.1)
        }

        fn import_targets_of(&self, writer: &str) -> Vec<&str> {
            self.0.iter().find(|module| module.0 == writer).map(|module| module.3.clone()).unwrap_or_default()
        }

        fn modules_named(&self, name: &str) -> Vec<&str> {
            self.0.iter().filter(|module| module.1 == name).map(|module| module.0).collect()
        }

        fn source_of(&self, identity: &str) -> Option<&str> {
            self.0.iter().find(|module| module.0 == identity).map(|module| module.2)
        }
    }

    fn graph() -> Graph {
        Graph(vec![
            ("App", "App", "/app/telo.yaml", vec!["Shared", "Shared-b"]),
            ("Shared", "Shared", "/a/telo.yaml", vec!["Base"]),
            ("Shared-b", "Shared", "/b/telo.yaml", vec![]),
            ("Base", "Base", "/base/telo.yaml", vec![]),
            ("Lone", "Lone", "/lone/telo.yaml", vec!["Shared-b"]),
        ])
    }

    fn identity(answer: Option<WrittenModuleAnswer>) -> Option<String> {
        answer.and_then(|answer| answer.identity().map(str::to_string))
    }

    #[test]
    fn the_writers_own_name_means_the_writer() {
        assert_eq!(identity(written_module_of("Shared", Some("Shared-b"), &graph())).as_deref(), Some("Shared-b"));
        assert_eq!(identity(written_module_of("Shared", Some("Shared"), &graph())).as_deref(), Some("Shared"));
    }

    #[test]
    fn else_the_writers_imports_carrying_the_name_one_answering() {
        assert_eq!(identity(written_module_of("Shared", Some("Lone"), &graph())).as_deref(), Some("Shared-b"));
        assert_eq!(
            written_module_of("Shared", Some("App"), &graph()),
            Some(WrittenModuleAnswer::Ambiguous(vec![
                WrittenModuleCandidate { identity: "Shared".into(), source: Some("/a/telo.yaml".into()) },
                WrittenModuleCandidate { identity: "Shared-b".into(), source: Some("/b/telo.yaml".into()) },
            ]))
        );
    }

    #[test]
    fn else_the_graphs_modules_carrying_the_name_one_answering() {
        assert_eq!(identity(written_module_of("Base", Some("App"), &graph())).as_deref(), Some("Base"));
        assert!(matches!(written_module_of("Shared", Some("Base"), &graph()), Some(WrittenModuleAnswer::Ambiguous(_))));
        assert_eq!(written_module_of("Nothing", Some("App"), &graph()), None);
    }

    #[test]
    fn a_standalone_module_answers_its_own_name_alone() {
        let standalone = StandaloneWrittenModule { identity: "Shared-b", name: "Shared" };
        assert_eq!(identity(written_module_of("Shared", Some("Shared-b"), &standalone)).as_deref(), Some("Shared-b"));
        assert_eq!(written_module_of("Base", Some("Shared-b"), &standalone), None);
    }
}
