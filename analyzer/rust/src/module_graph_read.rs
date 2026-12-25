//! Reads every module an entry reaches and chooses the versions it loads. Mirrors
//! `../../nodejs/src/module-graph-read.ts`; an import whose target this build cannot read is
//! kept as the refusal of the file writing it, which Node has no case of.

use std::collections::{HashSet, VecDeque};

use indexmap::{IndexMap, IndexSet};
use serde_json::Value;
use telorun_sdk_core::manifest_path::ConcretePathKey;

use crate::import_resolution_diagnostics::reason_of_refusal;
use crate::inline_imports::IMPORT;
use crate::loaded_kind_scope::LoadedKindScope;
use crate::loaded_types::{
    GraphLoadError, ImportEdge, ImportFailureScope, LoadedFile, LoadedModule, ParseError, ParseErrorOrigin, ScopedImportEdge,
    UnloadedModules,
};
use crate::loader_expansion_refusals::is_refused_import;
use crate::manifest_loader::{ImportRequest, ImportTargetLoad};
use crate::module_origin::{module_walk, ModuleEdges, WalkedEdges};
use crate::reconcile_module_versions::{
    reconcile_module_versions, replaced_import_finding, ReadModules, VersionReconciliation, WrittenImport,
};
use crate::reexport_selection::ReexportReader;
use crate::scoped_imports::{scoped_imports_of, scoped_member_path, ScopedImportSite};
use crate::types::{kind_of, name_of, AnalysisDiagnostic, DiagnosticResource};

type ImportEdges = IndexMap<String, IndexMap<String, ImportEdge>>;
type ScopedImportEdges = IndexMap<String, Vec<ScopedImportEdge>>;

/// What an entry loads, chosen from everything read to find it.
pub struct ModuleGraphRead {
    pub modules: IndexMap<String, LoadedModule>,
    pub import_edges: ImportEdges,
    pub scoped_import_edges: ScopedImportEdges,
    pub unloaded: UnloadedModules,
    pub overrides: IndexMap<String, String>,
    pub version_diagnostics: Vec<AnalysisDiagnostic>,
    /// The failure of every import a loaded file writes.
    pub errors: Vec<GraphLoadError>,
    /// The modules whose files are reported on, by source: the loaded ones, and the target an
    /// import of a loaded file was refused for. In the order they were read.
    pub reported: Vec<String>,
}

/// What became of the imports one file writes, under `imports:` or in its scopes.
#[derive(Default)]
struct ImportFailures {
    errors: Vec<GraphLoadError>,
    /// The imports this build cannot read.
    refusals: Vec<ParseError>,
}

/// A scoped import as read, once however often its holder's kind is chosen again.
struct ScopedReading {
    edge: Option<ScopedImportEdge>,
    failures: ImportFailures,
}

/// Where a scoped import is written: its file, its top-level document and its place in it.
type ScopedPlace = (String, usize, Vec<ConcretePathKey>);

/// Read every module `entry` reaches and choose the versions it loads: every module's `imports:`
/// first, so a holder's kind resolves through its module's whole import closure, then the scoped
/// imports, whose targets are read in turn. `read_target` reads an import's target, keeping it
/// among the modules it is handed.
///
/// Which fields of a holder hold scoped imports is its kind's to say, and that kind may itself
/// change version, so scoped imports are read through the versions chosen so far and read again
/// when the choice changes. One found once keeps asking for its version, so this ends.
pub fn read_module_graph(
    entry: LoadedModule,
    read_target: impl FnMut(&ImportRequest, &mut IndexMap<String, LoadedModule>) -> ImportTargetLoad,
) -> ModuleGraphRead {
    let root_source = entry.owner.source.clone();
    ModuleGraphReader {
        read_target,
        modules: IndexMap::from([(root_source.clone(), entry)]),
        import_edges: IndexMap::new(),
        import_failures: IndexMap::new(),
        scoped_readings: IndexMap::new(),
        scoped_by_file: IndexMap::new(),
        walked: IndexSet::from([root_source.clone()]),
        queue: VecDeque::from([root_source.clone()]),
        root_source,
    }
    .read()
}

struct ModuleGraphReader<R> {
    read_target: R,
    root_source: String,
    /// Everything read, in the order it was read; the edges as written.
    modules: IndexMap<String, LoadedModule>,
    import_edges: ImportEdges,
    import_failures: IndexMap<String, ImportFailures>,
    scoped_readings: IndexMap<ScopedPlace, ScopedReading>,
    /// The scoped imports of every file as the current versions read them, by their index in
    /// `scoped_readings`.
    scoped_by_file: IndexMap<String, IndexSet<usize>>,
    walked: IndexSet<String>,
    queue: VecDeque<String>,
}

impl<R: FnMut(&ImportRequest, &mut IndexMap<String, LoadedModule>) -> ImportTargetLoad> ModuleGraphReader<R> {
    fn read(mut self) -> ModuleGraphRead {
        let mut overrides: Option<IndexMap<String, String>> = None;
        let mut scanned: HashSet<String> = HashSet::new();
        loop {
            while let Some(source) = self.queue.pop_front() {
                for (file, requests) in import_requests(&self.modules[&source]) {
                    self.read_imports(file, requests);
                }
            }

            let reconciliation = self.reconcile();
            if overrides.as_ref() != Some(&reconciliation.overrides) {
                scanned.clear();
                self.scoped_by_file.clear();
            }

            let found = self.scoped_readings.len();
            for (file, site, source_line) in self.scoped_sites(&reconciliation.overrides, &mut scanned) {
                self.read_scoped_import(file, site, source_line);
            }
            if self.scoped_readings.len() == found {
                return self.chosen(reconciliation);
            }
            overrides = Some(reconciliation.overrides);
        }
    }

    fn reconcile(&self) -> VersionReconciliation {
        let scoped = scoped_edges_of(self.scoped_readings.iter().map(|((file, ..), reading)| (file, reading)));
        reconcile_module_versions(ReadModules {
            root_source: &self.root_source,
            modules: &self.modules,
            import_edges: &self.import_edges,
            scoped_import_edges: &scoped,
        })
    }

    /// Read the imports of one file's `Telo.Import` documents. A failure is that import's alone,
    /// which gets no edge: the rest of the graph still loads.
    fn read_imports(&mut self, file: String, requests: Vec<(ImportRequest, usize)>) {
        let mut edges = IndexMap::new();
        let mut failures = ImportFailures::default();
        for (request, document) in requests {
            if let Some(edge) = self.read_target_of(&request, &mut failures, document, None) {
                edges.insert(request.alias, edge);
            }
        }
        if !edges.is_empty() {
            self.import_edges.insert(file.clone(), edges);
        }
        self.import_failures.insert(file, failures);
    }

    /// Every scoped import of the modules walked and not scanned yet, each with its file and the
    /// line of its top-level holder, read through the versions chosen so far.
    fn scoped_sites(
        &self,
        overrides: &IndexMap<String, String>,
        scanned: &mut HashSet<String>,
    ) -> Vec<(String, ScopedImportSite, Option<usize>)> {
        let mut import_edges = self.import_edges.clone();
        repoint(import_edges.values_mut().flat_map(IndexMap::values_mut), overrides);
        let scope = LoadedKindScope {
            modules: &self.modules,
            import_edges: &import_edges,
            scoped_import_edges: None,
            module_identities: None,
        };
        let mut reexports = ReexportReader::new(scope);
        let mut out = Vec::new();
        for source in &self.walked {
            if !scanned.insert(source.clone()) {
                continue;
            }
            let module = &self.modules[source];
            for file in module.files() {
                for site in scoped_imports_of(scope, module, &file.manifests, &mut reexports) {
                    let source_line = file.positions.get(site.document).map(|position| position.source_line);
                    out.push((file.source.clone(), site, source_line));
                }
            }
        }
        out
    }

    fn read_scoped_import(&mut self, file: String, site: ScopedImportSite, source_line: Option<usize>) {
        let place = (file.clone(), site.document, site.place.clone());
        let index = match self.scoped_readings.get_index_of(&place) {
            Some(index) => index,
            None => {
                let reading = self.scoped_reading(&file, site, source_line);
                self.scoped_readings.insert_full(place, reading).0
            }
        };
        self.scoped_by_file.entry(file).or_default().insert(index);
    }

    fn scoped_reading(&mut self, file: &str, site: ScopedImportSite, source_line: Option<usize>) -> ScopedReading {
        let mut failures = ImportFailures::default();
        let holder = DiagnosticResource {
            kind: site.holder_kind.clone(),
            name: site.holders.first().map(|holder| holder.name.clone()).unwrap_or_default(),
        };
        let path = scoped_member_path(&site.place);
        for refusal in &site.refusals {
            failures.errors.push(GraphLoadError {
                url: file.to_string(),
                source: None,
                from_source: file.to_string(),
                alias: site.alias.clone(),
                source_line,
                reason: reason_of_refusal(refusal.code),
                source_failure: None,
                scope: Some(ImportFailureScope { holder: holder.clone(), path: format!("{path}.{}", refusal.place) }),
                refused_target: None,
                message: refusal.message.clone(),
            });
        }
        let (Some(alias), Some(source)) = (&site.alias, site.source.as_ref().filter(|source| !source.is_empty())) else {
            return ScopedReading { edge: None, failures };
        };
        if !site.refusals.is_empty() {
            return ScopedReading { edge: None, failures };
        }
        let request = ImportRequest { from_source: file.to_string(), source: source.clone(), alias: alias.clone(), source_line };
        let scope = ImportFailureScope { holder, path };
        let edge = self.read_target_of(&request, &mut failures, site.document, Some(scope)).map(|edge| ScopedImportEdge {
            edge,
            alias: request.alias,
            holders: site.holders,
            holder_kind: site.holder_kind,
            document: site.document,
            place: site.place,
            options: site.options,
        });
        ScopedReading { edge, failures }
    }

    /// The edge of an import, written in the document `document` of its file, whose target is
    /// usable, the target queued to be read in turn; otherwise its failure, recorded in
    /// `failures`.
    fn read_target_of(
        &mut self,
        request: &ImportRequest,
        failures: &mut ImportFailures,
        document: usize,
        scope: Option<ImportFailureScope>,
    ) -> Option<ImportEdge> {
        match (self.read_target)(request, &mut self.modules) {
            ImportTargetLoad::Failed(failure) => {
                failures.errors.push(GraphLoadError { scope, ..failure });
                None
            }
            ImportTargetLoad::Refused(message) => {
                let place = scope.map_or("source".to_string(), |scope| format!("{}.source", scope.path));
                let range = file_at(&self.modules, &request.from_source)
                    .and_then(|file| file.positions.get(document))
                    .and_then(|position| position.position_index.get(&place))
                    .copied();
                failures.refusals.push(ParseError {
                    document_index: document,
                    origin: ParseErrorOrigin::HostRefusal(message),
                    range,
                });
                None
            }
            ImportTargetLoad::Loaded { canonical, name } => {
                if self.walked.insert(canonical.clone()) {
                    self.queue.push_back(canonical.clone());
                }
                Some(ImportEdge { target_source: canonical, target_ref: request.source.clone(), target_module: name })
            }
        }
    }

    /// The scoped imports of `file` as the current versions read them.
    fn scoped_of(&self, file: &str) -> impl Iterator<Item = &ScopedReading> {
        let indices = self.scoped_by_file.get(file).into_iter().flatten();
        indices.filter_map(|index| self.scoped_readings.get_index(*index)).map(|(_, reading)| reading)
    }

    /// Part everything read into what the chosen versions load and the rest.
    fn chosen(self, reconciliation: VersionReconciliation) -> ModuleGraphRead {
        let written_scoped = scoped_edges_of(self.scoped_by_file.keys().flat_map(|file| self.scoped_of(file).map(move |reading| (file, reading))));
        let (mut import_edges, mut scoped_import_edges) = (self.import_edges.clone(), written_scoped.clone());
        repoint(import_edges.values_mut().flat_map(IndexMap::values_mut), &reconciliation.overrides);
        repoint(scoped_import_edges.values_mut().flatten().map(|scoped| &mut scoped.edge), &reconciliation.overrides);
        let reaching =
            ModuleEdges { modules: &self.modules, import_edges: &import_edges, scoped_import_edges: &scoped_import_edges };

        let mut loaded: IndexSet<String> = IndexSet::new();
        let mut errors: Vec<GraphLoadError> = Vec::new();
        let mut version_diagnostics = Vec::new();
        let mut refusals: IndexMap<String, Vec<ParseError>> = IndexMap::new();
        // A partial two modules include is one file.
        let (mut reported_imports, mut reported_scoped) = (IndexSet::new(), IndexSet::new());
        for (source, edges) in module_walk(reaching, &self.root_source) {
            for file in self.modules[&source].files().map(|file| &file.source) {
                let reported = if edges == WalkedEdges::Imports { &mut reported_imports } else { &mut reported_scoped };
                if !reported.insert(file.clone()) {
                    continue;
                }
                let failures: Vec<&ImportFailures> = match edges {
                    WalkedEdges::Imports => self.import_failures.get(file).into_iter().collect(),
                    WalkedEdges::Scoped => self.scoped_of(file).map(|reading| &reading.failures).collect(),
                };
                for failure in failures {
                    errors.extend(failure.errors.iter().cloned());
                    refusals.entry(file.clone()).or_default().extend(failure.refusals.iter().cloned());
                }
                let written: Vec<WrittenImport> = match edges {
                    WalkedEdges::Imports => {
                        let edges = self.import_edges.get(file).into_iter().flatten();
                        edges.map(|(alias, edge)| WrittenImport::Entry { alias, edge }).collect()
                    }
                    WalkedEdges::Scoped => written_scoped.get(file).into_iter().flatten().map(WrittenImport::Scoped).collect(),
                };
                version_diagnostics
                    .extend(written.into_iter().filter_map(|import| replaced_import_finding(&reconciliation, file, import)));
            }
            loaded.insert(source);
        }

        let refused: HashSet<&String> = errors.iter().filter_map(|error| error.refused_target.as_ref()).collect();
        let reported =
            self.modules.keys().filter(|source| loaded.contains(*source) || refused.contains(source)).cloned().collect();
        let (read, unloaded_modules): (IndexMap<_, _>, _) =
            self.modules.into_iter().partition(|(source, _)| loaded.contains(source));
        let mut modules = in_order(read, &loaded);
        for (file, refusals) in refusals {
            if let Some(file) = modules.values_mut().flat_map(LoadedModule::files_mut).find(|read| read.source == file) {
                file.parse_errors.extend(refusals);
            }
        }
        ModuleGraphRead {
            import_edges: in_order(import_edges, &reported_imports),
            scoped_import_edges: in_order(scoped_import_edges, &reported_scoped),
            unloaded: UnloadedModules {
                modules: unloaded_modules,
                import_edges: self.import_edges.into_iter().filter(|(file, _)| !reported_imports.contains(file)).collect(),
                scoped_import_edges: written_scoped.into_iter().filter(|(file, _)| !reported_imports.contains(file)).collect(),
            },
            overrides: reconciliation.overrides.into_iter().filter(|(_, winner)| loaded.contains(winner)).collect(),
            modules,
            version_diagnostics,
            errors,
            reported,
        }
    }
}

/// Every `Telo.Import` document of each file of `module` — desugared or authored — that names a
/// source and an alias, with its index in the file. A source that is no string is no import this
/// loader reads.
fn import_requests(module: &LoadedModule) -> Vec<(String, Vec<(ImportRequest, usize)>)> {
    let request = |file: &LoadedFile, document: usize, manifest: &Value| {
        // Refused by the parse at one of its own fields: read no further.
        if kind_of(manifest) != Some(IMPORT) || is_refused_import(manifest) {
            return None;
        }
        let source = manifest.get("source").and_then(Value::as_str).filter(|source| !source.is_empty())?;
        let alias = name_of(manifest).filter(|alias| !alias.is_empty())?;
        let request = ImportRequest {
            from_source: file.source.clone(),
            source: source.to_string(),
            alias: alias.to_string(),
            source_line: Some(file.positions.get(document).map_or(0, |position| position.source_line)),
        };
        Some((request, document))
    };
    let requests = |file: &LoadedFile| {
        file.manifests.iter().enumerate().filter_map(|(document, manifest)| request(file, document, manifest.as_ref()?)).collect()
    };
    module.files().map(|file| (file.source.clone(), requests(file))).collect()
}

/// The file at `source` — an owner or a partial — among `modules`.
pub fn file_at<'m>(modules: &'m IndexMap<String, LoadedModule>, source: &str) -> Option<&'m LoadedFile> {
    modules.values().flat_map(LoadedModule::files).find(|file| file.source == source)
}

fn scoped_edges_of<'r>(readings: impl Iterator<Item = (&'r String, &'r ScopedReading)>) -> ScopedImportEdges {
    let mut by_file = ScopedImportEdges::new();
    for (file, reading) in readings {
        if let Some(edge) = &reading.edge {
            by_file.entry(file.clone()).or_default().push(edge.clone());
        }
    }
    by_file
}

/// Points every edge naming a replaced version at the version loaded instead.
fn repoint<'e>(edges: impl Iterator<Item = &'e mut ImportEdge>, overrides: &IndexMap<String, String>) {
    for edge in edges {
        if let Some(winner) = overrides.get(&edge.target_source) {
            edge.target_source = winner.clone();
        }
    }
}

/// The entries of `by_file` for `files`, in their order.
fn in_order<V>(mut by_file: IndexMap<String, V>, files: &IndexSet<String>) -> IndexMap<String, V> {
    files.iter().filter_map(|file| by_file.swap_remove_entry(file)).collect()
}
