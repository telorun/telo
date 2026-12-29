//! Reads manifests through the registered sources and walks an entry's module graph.
//! Mirrors `../../nodejs/src/manifest-loader.ts`.
//!
//! The walk is Node's `loadGraph` (`module_graph_read`): every module's `imports:` (desugared to
//! `Telo.Import` documents) and authored module-level `Telo.Import` documents, each module read
//! with the partials its `include:` list names, and the imports declared as scope members, with
//! the version of each module chosen. A child application is not walked: the Rust hosts read none.
//! A host reads and resolves through an [`ImportTargetPort`], so the kernel's own transports are
//! the walk's: a source failure is that import's failure and the walk goes on, and a construct
//! this build cannot read ([`LoadError::Unsupported`]) is a host refusal on the file naming it.
//! The Node loader's caches and its editor entry points (`loadGraphForFile`, `forget`) serve
//! hosts this build does not have.

use std::collections::{HashMap, HashSet};

use indexmap::IndexMap;
use serde_json::Value;

use crate::builtin_vocabulary::{builtin_vocabulary_import_message, BUILTIN_VOCABULARY_KIND, BUILTIN_VOCABULARY_NOT_A_MODULE};
use crate::inline_imports::desugar_loaded_file;
use crate::loaded_types::{
    GraphLoadError, ImportFailureReason, LoadedFile, LoadedGraph, LoadedModule, ParseError, ParseErrorOrigin, UnloadedModules,
};
use crate::metadata_stamp_refusals::metadata_stamp_diagnostics;
use crate::module_file_existence::collect_local_module_file_diagnostics;
use crate::module_graph_read::{file_at, read_module_graph, ModuleGraphRead};
use crate::module_identity::{assign_module_identities, ModuleIdentities, ModuleIdentityGraph};
use crate::boot_entry_refusals::boot_entry_refusals;
use crate::module_declaration_refusals::{
    duplicate_module_target_message, module_declaration_errors, module_document_kinds, partial_failure_reason,
    partial_glob_unsupported_error, partial_kind_errors, partial_not_found_error,
};
use crate::parse_loaded_file::parse_loaded_file;
use crate::reserved_kind_prefix::{is_reserved_kind_prefix, reserved_import_alias_message, reserved_library_name_message};
use crate::shape_schema_depth_refusal::refuse_deep_shape_schemas;
use crate::sources::module_reference::is_malformed_schemed_reference;
use crate::sources::source_failure::location_of;
use crate::system_kinds::{is_module_document, APPLICATION, LIBRARY};
use crate::types::{join_relative, kind_of, AnalysisDiagnostic, DiagnosticData, LoadError, ManifestSource, Range};

pub struct ManifestLoader {
    sources: Vec<Box<dyn ManifestSource>>,
}

/// One `include:` entry: its pattern and its index in the list.
#[derive(Clone)]
struct IncludeEntry {
    pattern: String,
    index: usize,
}

/// The files an `include:` list names — each with the entry naming it by path, none for a
/// file a glob reached — and the globs the source cannot expand.
struct ResolvedIncludes {
    files: Vec<(String, Option<IncludeEntry>)>,
    unexpanded: Vec<IncludeEntry>,
}

impl ManifestLoader {
    /// Sources are tried in order; the first whose `supports` matches reads.
    pub fn new(sources: Vec<Box<dyn ManifestSource>>) -> Self {
        Self { sources }
    }

    fn pick(&self, url: &str) -> Result<&dyn ManifestSource, LoadError> {
        self.sources
            .iter()
            .find(|source| source.supports(url))
            .map(Box::as_ref)
            .ok_or_else(|| LoadError::UnsupportedSource(url.to_string()))
    }

    /// Read `path_or_url` through the first source supporting it, parse it and desugar its
    /// inline imports. A file that does not parse still loads: its errors are on the result.
    pub fn load(&self, path_or_url: &str) -> Result<LoadedFile, LoadError> {
        let read = self.pick(path_or_url)?.read(path_or_url)?;
        Ok(desugar_loaded_file(parse_loaded_file(&read.source, path_or_url, &read.text)))
    }

    /// An owner file and every partial its `include:` list names, globs expanded by the
    /// owner's source. What the loader refuses about the files is a coded parse error on the
    /// file writing it: the owner's module-declaration rule, a glob its source cannot expand
    /// or a partial it cannot read (on the owner), a module-only kind in a partial.
    pub fn load_module(&self, url: &str) -> Result<LoadedModule, LoadError> {
        let mut owner = self.load(url)?;
        let mut owner_errors = module_declaration_errors(&owner);
        owner_errors.extend(boot_entry_refusals(&owner));
        let module_index =
            owner.manifests.iter().position(|m| m.as_ref().and_then(kind_of).is_some_and(is_module_document));
        // An entry that is not a string — an expansion tag, which the parse refused — names no file.
        let entries: Vec<IncludeEntry> = module_index
            .and_then(|index| owner.manifests[index].as_ref())
            .and_then(|module| module.get("include"))
            .and_then(Value::as_array)
            .map(|items| {
                items
                    .iter()
                    .enumerate()
                    .filter_map(|(index, item)| Some(IncludeEntry { pattern: item.as_str()?.to_string(), index }))
                    .collect()
            })
            .unwrap_or_default();
        let Some(module_index) = module_index.filter(|_| !entries.is_empty()) else {
            owner.parse_errors.extend(owner_errors);
            return Ok(LoadedModule { owner, partials: Vec::new() });
        };

        let positions = owner.positions.get(module_index).map(|p| p.position_index.clone()).unwrap_or_default();
        let range_of = |index: Option<usize>| -> Option<Range> {
            match index {
                None => positions.get("include").copied(),
                Some(index) => positions.get(&format!("include[{index}]")).copied(),
            }
        };
        let host_refusal = |message: String| ParseError {
            document_index: module_index,
            origin: ParseErrorOrigin::HostRefusal(message),
            range: range_of(None),
        };
        let picked = self.pick(&owner.source)?;
        let includes = match self.resolve_includes(&owner.source, &entries, picked) {
            Ok(includes) => includes,
            Err(LoadError::Unsupported(message)) => {
                owner_errors.push(host_refusal(message));
                owner.parse_errors.extend(owner_errors);
                return Ok(LoadedModule { owner, partials: Vec::new() });
            }
            Err(err) => return Err(err),
        };
        for glob in &includes.unexpanded {
            owner_errors.push(partial_glob_unsupported_error(&glob.pattern, module_index, range_of(Some(glob.index))));
        }
        let mut partials = Vec::new();
        for (included_url, entry) in includes.files {
            match self.load(&included_url) {
                Ok(mut partial) => {
                    let errors = partial_kind_errors(&partial);
                    partial.parse_errors.extend(errors);
                    partials.push(partial);
                }
                Err(LoadError::Source(failure)) => owner_errors.push(partial_not_found_error(
                    entry.as_ref().map_or(included_url.as_str(), |entry| entry.pattern.as_str()),
                    &partial_failure_reason(&failure),
                    module_index,
                    range_of(entry.as_ref().map(|entry| entry.index)),
                )),
                Err(LoadError::Unsupported(message)) => owner_errors.push(host_refusal(message)),
                Err(err) => return Err(err),
            }
        }
        owner.parse_errors.extend(owner_errors);
        Ok(LoadedModule { owner, partials })
    }

    /// Resolve an import's `source` against the file declaring it: a relative or absolute
    /// path through the source serving that file, any other ref unchanged.
    pub fn resolve_import_url(&self, from_source: &str, import_source: &str) -> Result<String, LoadError> {
        if !is_local_path_source(import_source) {
            return Ok(import_source.to_string());
        }
        self.pick(from_source)?.resolve_relative(from_source, import_source)
    }

    /// What an `include:` list names. A path entry the expansion did not reach keeps its own
    /// read; a `!` entry beside a glob is an exclusion, never a path.
    fn resolve_includes(
        &self,
        owner_source: &str,
        entries: &[IncludeEntry],
        source: &dyn ManifestSource,
    ) -> Result<ResolvedIncludes, LoadError> {
        let is_glob = |pattern: &str| pattern.contains(['*', '?', '{', '}', '[', ']']);
        let mut by_url: IndexMap<String, IncludeEntry> = IndexMap::new();
        for entry in entries.iter().filter(|entry| !is_glob(&entry.pattern)) {
            let url = source.resolve_relative(owner_source, &entry.pattern)?;
            by_url.entry(url).or_insert_with(|| entry.clone());
        }
        let globs: Vec<IncludeEntry> = entries.iter().filter(|entry| is_glob(&entry.pattern)).cloned().collect();
        let by_path = |by_url: IndexMap<String, IncludeEntry>| by_url.into_iter().map(|(url, entry)| (url, Some(entry))).collect();
        if globs.is_empty() {
            return Ok(ResolvedIncludes { files: by_path(by_url), unexpanded: Vec::new() });
        }
        let patterns: Vec<String> = entries.iter().map(|entry| entry.pattern.clone()).collect();
        match source.expand_glob(owner_source, &patterns) {
            None => Ok(ResolvedIncludes { files: by_path(by_url), unexpanded: globs }),
            Some(urls) => {
                let urls = urls?;
                let expanded: HashSet<&String> = urls.iter().collect();
                let unreached: Vec<(String, Option<IncludeEntry>)> = by_url
                    .iter()
                    .filter(|(url, entry)| !expanded.contains(url) && !entry.pattern.starts_with('!'))
                    .map(|(url, entry)| (url.clone(), Some(entry.clone())))
                    .collect();
                let mut files: Vec<(String, Option<IncludeEntry>)> = urls
                    .iter()
                    .map(|url| (url.clone(), by_url.get(url).cloned()))
                    .collect();
                files.extend(unreached);
                Ok(ResolvedIncludes { files, unexpanded: Vec::new() })
            }
        }
    }
}

/// True when `source` names an on-disk sibling manifest — a relative or absolute path —
/// rather than a transport-owned remote ref (`local-path-ref.ts`).
pub fn is_local_path_source(source: &str) -> bool {
    source.starts_with('.') || source.starts_with('/')
}

/// How a host resolves and reads an import target. An error is that import's failure, except
/// [`LoadError::Unsupported`], which is a host refusal on the file declaring the import.
pub trait ImportTargetPort {
    /// The location the import `source`, written under `alias` in `from`, names.
    fn resolve(&self, from: &LoadedFile, alias: &str, source: &str) -> Result<String, LoadError>;
    fn load(&self, url: &str) -> Result<LoadedModule, LoadError>;

    /// The source reading `url` — the first that supports it — which the module-file walk asks
    /// what a claim names; `None` for a host with none, which asks nothing.
    fn source_for(&self, url: &str) -> Option<&dyn ManifestSource> {
        let _ = url;
        None
    }
}

impl ImportTargetPort for ManifestLoader {
    fn resolve(&self, from: &LoadedFile, _alias: &str, source: &str) -> Result<String, LoadError> {
        self.resolve_import_url(&from.source, source)
    }

    fn load(&self, url: &str) -> Result<LoadedModule, LoadError> {
        self.load_module(url)
    }

    fn source_for(&self, url: &str) -> Option<&dyn ManifestSource> {
        self.pick(url).ok()
    }
}

/// Every file's parse errors as diagnostics, each carrying the file it is in. A construct
/// only this build cannot read is no diagnostic: the Rust hosts refuse it.
pub fn collect_parse_diagnostics<'a>(files: impl IntoIterator<Item = &'a LoadedFile>) -> Vec<AnalysisDiagnostic> {
    let mut diagnostics = Vec::new();
    for file in files {
        diagnostics.extend(file.parse_errors.iter().filter_map(|error| parse_error_diagnostic(file, error)));
    }
    diagnostics
}

/// `error`, a refusal of `file` read as one file, as the diagnostic reporting it.
pub fn parse_error_diagnostic(file: &LoadedFile, error: &ParseError) -> Option<AnalysisDiagnostic> {
    let (code, path) = match &error.origin {
        ParseErrorOrigin::Yaml(_) => ("MANIFEST_PARSE_FAILED", None),
        ParseErrorOrigin::Loader { code, path, .. } => (*code, path.clone()),
        ParseErrorOrigin::Unsupported(_) | ParseErrorOrigin::HostRefusal(_) => return None,
    };
    let data = DiagnosticData { file_path: Some(file.source.clone()), path, ..Default::default() };
    let mut diagnostic = AnalysisDiagnostic::error(code, error.message(), data);
    diagnostic.range = error.range;
    Some(diagnostic)
}

/// The refusal of an entry whose first document is the built-in vocabulary archive: one
/// `UNDEFINED_KIND` at its `kind:` value, since `Telo.Builtins` is registered nowhere.
fn builtin_vocabulary_entry_refusal(file: &LoadedFile) -> AnalysisDiagnostic {
    let mut diagnostic = AnalysisDiagnostic::error(
        "UNDEFINED_KIND",
        BUILTIN_VOCABULARY_NOT_A_MODULE.to_string(),
        DiagnosticData { file_path: Some(file.source.clone()), ..Default::default() },
    );
    diagnostic.range = file.positions.first().and_then(|position| position.position_index.get("kind")).copied();
    diagnostic
}

fn is_builtin_vocabulary_root(file: &LoadedFile) -> bool {
    file.manifests.first().and_then(Option::as_ref).and_then(kind_of) == Some(BUILTIN_VOCABULARY_KIND)
}

/// The identity an import target contributes to its importer — its library's
/// `metadata.name` — or why it contributes none, judged per import.
pub fn import_target_identity(
    target: &LoadedModule,
    import_source: &str,
) -> Result<String, (ImportFailureReason, String)> {
    let unusable = |message: String| Err((ImportFailureReason::UnusableTarget, message));
    let owner = &target.owner;
    let first = owner.manifests.first().and_then(Option::as_ref);
    if is_builtin_vocabulary_root(owner) {
        let version = first
            .and_then(|root| root.get("metadata"))
            .and_then(|metadata| metadata.get("version"))
            .and_then(Value::as_str);
        return unusable(builtin_vocabulary_import_message(import_source, version));
    }
    // A file holding several module documents is refused at the file itself; no import may
    // take one of them for it.
    let module_kinds = module_document_kinds(owner);
    if module_kinds.len() > 1 {
        return unusable(duplicate_module_target_message(&module_kinds));
    }
    let library = owner.documents().find(|m| kind_of(m) == Some(LIBRARY));
    let application = owner.documents().find(|m| kind_of(m) == Some(APPLICATION));
    let name = library
        .and_then(|library| library.get("metadata"))
        .and_then(|metadata| metadata.get("name"))
        .and_then(Value::as_str)
        .filter(|name| !name.is_empty());
    // A file that does not parse is not what its author wrote: that it holds no library, or one
    // without a name, says nothing until it does.
    // An application that was read and no library is the wrong target whether or not it parses.
    if name.is_none() && !(application.is_some() && library.is_none()) {
        if let Some(unparsed) = owner.parse_errors.iter().find(|error| matches!(error.origin, ParseErrorOrigin::Yaml(_))) {
            let place = unparsed
                .range
                .map(|range| format!(", line {}, column {}", range.start.line + 1, range.start.character + 1))
                .unwrap_or_default();
            return unusable(format!(
                "Telo.Import target '{import_source}' names no library until it parses: {}{place}: {}",
                location_of(&owner.source),
                unparsed.message()
            ));
        }
    }
    if library.is_none() {
        if application.is_some() {
            return unusable(format!(
                "Telo.Import target '{import_source}' is a Telo.Application. Only Telo.Library modules may be imported. Applications are run directly, not imported. Point this import at a library, or drop it and run that application on its own."
            ));
        }
        let kinds: Vec<&str> = owner.documents().filter_map(kind_of).collect();
        let detail = if kinds.is_empty() {
            "Fetched manifest contained no recognizable Telo documents — check that the source serves a Telo.Library manifest and not an upstream error page.".to_string()
        } else {
            format!("Fetched {} document(s) with kinds [{}].", owner.manifests.len(), kinds.join(", "))
        };
        return unusable(format!(
            "Telo.Import target '{import_source}' did not resolve to a Telo.Library. Fetched from: {}. {detail}",
            location_of(&owner.source)
        ));
    };
    let Some(name) = name else {
        return unusable(format!(
            "Telo.Import target '{import_source}' resolved to a Telo.Library that declares no 'metadata.name'. Fetched from: {}. A library's name is the kind prefix its importers reference, so it cannot be imported until the target declares one.",
            location_of(&owner.source)
        ));
    };
    if is_reserved_kind_prefix(name) {
        return Err((ImportFailureReason::ReservedPrefix, reserved_library_name_message(import_source, name)));
    }
    Ok(name.to_string())
}

/// One import declaration, as the per-import load step reads it.
pub struct ImportRequest {
    /// The file declaring the import.
    pub from_source: String,
    pub source: String,
    pub alias: String,
    /// Line of the declaring `Telo.Import` document, or of a scope member's top-level holder.
    pub source_line: Option<usize>,
}

/// What one import came to.
pub enum ImportTargetLoad {
    Loaded { canonical: String, name: String },
    Failed(GraphLoadError),
    /// A construct this build cannot read, refused on the importing file.
    Refused(String),
}

/// Load the module at `entry_url` and every library its imports reach. A failure to read
/// the entry is the error; every import that cannot be obtained or identified is recorded
/// against itself and contributes no edge, and the rest of the graph still loads.
pub fn load_graph<P: ImportTargetPort>(port: &P, entry_url: &str) -> Result<LoadedGraph, LoadError> {
    let entry = port.load(entry_url)?;
    let root_source = entry.owner.source.clone();
    let mut requested =
        HashMap::from([(entry_url.to_string(), root_source.clone()), (root_source.clone(), root_source.clone())]);
    // The built-in vocabulary is read, never run or checked as a module: nothing it holds is walked.
    let builtin_vocabulary = is_builtin_vocabulary_root(&entry.owner).then(|| builtin_vocabulary_entry_refusal(&entry.owner));
    let read = if builtin_vocabulary.is_some() {
        ModuleGraphRead {
            modules: IndexMap::from([(root_source.clone(), entry)]),
            import_edges: IndexMap::new(),
            scoped_import_edges: IndexMap::new(),
            unloaded: UnloadedModules::default(),
            overrides: IndexMap::new(),
            version_diagnostics: Vec::new(),
            errors: Vec::new(),
            reported: vec![root_source.clone()],
        }
    } else {
        read_module_graph(entry, |request, modules| load_import_target(port, request, modules, &mut requested))
    };
    let mut graph = LoadedGraph {
        root_source,
        modules: read.modules,
        requested,
        import_edges: read.import_edges,
        scoped_import_edges: read.scoped_import_edges,
        unloaded: read.unloaded,
        overrides: read.overrides,
        module_identities: ModuleIdentities::default(),
        parse_diagnostics: Vec::new(),
        deep_shape_diagnostics: Vec::new(),
        version_diagnostics: read.version_diagnostics,
        migration_diagnostics: Vec::new(),
        module_file_diagnostics: Vec::new(),
        metadata_diagnostics: Vec::new(),
        errors: read.errors,
    };
    graph.module_identities = assign_module_identities(&ModuleIdentityGraph::of(&graph));
    let reported = read.reported.iter().filter_map(|source| graph.modules.get(source).or_else(|| graph.unloaded.modules.get(source)));
    graph.parse_diagnostics = collect_parse_diagnostics(reported.flat_map(LoadedModule::files));
    if let Some(refusal) = builtin_vocabulary {
        graph.parse_diagnostics.push(refusal);
        return Ok(graph);
    }
    // Every edge names its target by the identity assigned to it.
    let scoped = graph.scoped_import_edges.values_mut().flatten().map(|scoped| &mut scoped.edge);
    for edge in graph.import_edges.values_mut().flat_map(IndexMap::values_mut).chain(scoped) {
        edge.target_module = graph
            .module_identities
            .identity_of(&edge.target_source)
            .unwrap_or_else(|| panic!("No module identity was assigned to import target '{}'.", edge.target_source))
            .to_string();
    }
    // Rewrite always, report locally: every file was migrated, and only the entry's own report.
    graph.migration_diagnostics =
        graph.entry().files().flat_map(|file| file.migrations.diagnostics.iter().cloned()).collect();
    graph.module_file_diagnostics = collect_local_module_file_diagnostics(&mut graph, &|url| port.source_for(url))?;
    graph.metadata_diagnostics = metadata_stamp_diagnostics(&graph);
    refuse_deep_shape_schemas(&mut graph);
    Ok(graph)
}

/// The per-import load step: the reserved-alias check, resolution, the load and the
/// target's identity, each failure returned as the graph load error it is. The target is kept in
/// `modules` by its canonical source, and each location it was requested by in `requested`.
fn load_import_target<P: ImportTargetPort>(
    port: &P,
    request: &ImportRequest,
    modules: &mut IndexMap<String, LoadedModule>,
    requested: &mut HashMap<String, String>,
) -> ImportTargetLoad {
    let failure = |url: &str, reason: ImportFailureReason, message: String, source_failure, refused_target: Option<&str>| {
        ImportTargetLoad::Failed(GraphLoadError {
            url: url.to_string(),
            source: Some(request.source.clone()),
            from_source: request.from_source.clone(),
            alias: Some(request.alias.clone()),
            source_line: request.source_line,
            reason,
            source_failure,
            scope: None,
            refused_target: refused_target.map(str::to_string),
            message,
        })
    };
    let unobtained = |url: &str, err: LoadError| match err {
        LoadError::Unsupported(message) => ImportTargetLoad::Refused(message),
        LoadError::Source(source) => failure(url, ImportFailureReason::Unresolved, source.sentence(), Some(source.kind), None),
        other => failure(url, ImportFailureReason::Unresolved, other.to_string(), None, None),
    };
    // Refused before the target is fetched: the alias alone decides it.
    if is_reserved_kind_prefix(&request.alias) {
        let message = reserved_import_alias_message(&request.alias);
        return failure(&request.source, ImportFailureReason::ReservedPrefix, message, None, None);
    }
    // Refused before any source is asked, a host refusal included: a reference its
    // scheme's grammar refuses names no module.
    if is_malformed_schemed_reference(&request.source) {
        let message = LoadError::UnsupportedSource(request.source.clone()).to_string();
        return failure(&request.source, ImportFailureReason::Unresolved, message, None, None);
    }
    let from = file_at(modules, &request.from_source).expect("the file declaring the import was read");
    let url = match port.resolve(from, &request.alias, &request.source) {
        Ok(url) => url,
        Err(err) => return unobtained(&request.source, err),
    };
    let canonical = match requested.get(&url) {
        Some(known) => known.clone(),
        None => match port.load(&url) {
            Err(err) => return unobtained(&url, err),
            Ok(target) => {
                let canonical = target.owner.source.clone();
                requested.insert(url, canonical.clone());
                requested.insert(canonical.clone(), canonical.clone());
                modules.entry(canonical.clone()).or_insert(target);
                canonical
            }
        },
    };
    match import_target_identity(&modules[&canonical], &request.source) {
        Err((reason, message)) => failure(&canonical, reason, message, None, Some(&canonical)),
        Ok(name) => ImportTargetLoad::Loaded { canonical, name },
    }
}

/// Resolve an import's `source` against the manifest that declared it: a relative or
/// absolute path is joined to the importing file's directory — never to the process working
/// directory — and normalized, as the local file source resolves it.
pub fn resolve_source(base_source: &str, spec: &str) -> String {
    if !is_local_path_source(spec) {
        return spec.to_string();
    }
    join_relative(base_source, spec)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::in_memory_manifest_source::{in_memory_loader, load_in_memory};

    #[test]
    fn refuses_a_glob_its_source_cannot_expand_at_the_include_entry() {
        let graph = load_in_memory([(
            "/app/telo.yaml",
            "kind: Telo.Application\nmetadata: { name: App }\ninclude: [./named.yaml, \"./parts/*.yaml\"]\n",
        ), ("/app/named.yaml", "kind: Self.Thing\nmetadata: { name: named }\n")], "/app/telo.yaml");
        let [refusal] = graph.parse_diagnostics.as_slice() else { panic!("{:?}", graph.parse_diagnostics) };
        assert_eq!(refusal.code.as_deref(), Some("PARTIAL_GLOB_UNSUPPORTED"));
        assert_eq!(
            refusal.message,
            "'./parts/*.yaml' is a glob, and the source this module is read from cannot list files to expand it; name each partial by its path instead."
        );
        let range = refusal.range.expect("at the entry");
        assert_eq!((range.start.line, range.start.character), (2, 24));
        assert_eq!(graph.entry().partials.iter().map(|p| p.source.as_str()).collect::<Vec<_>>(), ["/app/named.yaml"]);
    }

    /// A port refusing what this build cannot read holds the importing file back and walks on.
    struct RefusingPort(ManifestLoader);

    impl ImportTargetPort for RefusingPort {
        fn resolve(&self, from: &LoadedFile, alias: &str, source: &str) -> Result<String, LoadError> {
            if source.starts_with("https://") {
                return Err(LoadError::Unsupported(format!("import '{alias}' needs a transport this build lacks")));
            }
            self.0.resolve(from, alias, source)
        }

        fn load(&self, url: &str) -> Result<LoadedModule, LoadError> {
            self.0.load_module(url)
        }
    }

    #[test]
    fn holds_back_an_import_it_cannot_read_and_walks_the_rest() {
        let port = RefusingPort(in_memory_loader([
            ("/app/telo.yaml", "kind: Telo.Application\nmetadata: { name: App }\nimports: { Web: \"https://x.test/lib\", Lib: ../lib, Gone: ../gone }\n"),
            ("/lib/telo.yaml", "kind: Telo.Library\nmetadata: { name: Lib }\n"),
        ]));
        let graph = load_graph(&port, "/app/telo.yaml").expect("the entry loads");
        let refusals: Vec<String> =
            graph.entry().owner.parse_errors.iter().filter(|e| e.is_host_refusal()).map(ParseError::message).collect();
        assert_eq!(refusals, ["import 'Web' needs a transport this build lacks"]);
        assert!(graph.parse_diagnostics.is_empty(), "{:?}", graph.parse_diagnostics);
        assert_eq!(graph.import_edges["/app/telo.yaml"].keys().collect::<Vec<_>>(), ["Lib"]);
        let [gone] = graph.errors.as_slice() else { panic!("{:?}", graph.errors) };
        assert_eq!((gone.alias.as_deref(), gone.message.as_str()), (Some("Gone"), "nothing exists at file:///gone/telo.yaml."));
    }

    /// `with` of a sequence named `job`, beside the libraries `Lib` and `Telo` and an application.
    fn scoped(with: &str) -> LoadedGraph {
        let app = format!("kind: Telo.Application\nmetadata: {{ name: App }}\n---\nkind: Telo.Sequence\nmetadata: {{ name: job }}\nsteps: []\nwith: {with}\n");
        let port = RefusingPort(in_memory_loader([
            ("/app/telo.yaml", app.as_str()),
            ("/lib/telo.yaml", "kind: Telo.Library\nmetadata: { name: Lib }\n"),
            ("/telo/telo.yaml", "kind: Telo.Library\nmetadata: { name: Telo }\n"),
            ("/other/telo.yaml", "kind: Telo.Application\nmetadata: { name: Other }\n"),
        ]));
        load_graph(&port, "/app/telo.yaml").expect("the entry loads")
    }

    fn import(alias: &str, source: &str) -> String {
        format!("{{ kind: Telo.Import, metadata: {{ name: {alias} }}, source: '{source}' }}")
    }

    /// Where each scoped import of `graph` that fails is reported, and what as.
    fn scoped_failures(graph: &LoadedGraph) -> Vec<(String, String)> {
        let found = crate::import_resolution_diagnostics::import_resolution_diagnostics(graph);
        let place = |d: AnalysisDiagnostic| {
            let data = d.data.expect("data");
            assert_eq!(data.resource.map(|holder| (holder.kind, holder.name)), Some(("Telo.Sequence".to_string(), "job".to_string())));
            (d.code.expect("a code"), data.path.expect("a path"))
        };
        found.into_iter().map(place).collect()
    }

    #[test]
    fn reports_each_scoped_import_s_failure_at_its_member() {
        let members = [
            import("Gone", "../gone"),
            import("Bad", "oci://host"),
            import("App", "../other"),
            import("Self", "../lib"),
            import("Named", "../telo"),
            "{ kind: Telo.Import, metadata: { name: Chosen }, source: !if { if: true, then: ../lib, else: ../other } }".to_string(),
        ];
        let failures = scoped_failures(&scoped(&format!("[{}]", members.join(", "))));
        let failures: Vec<(&str, &str)> = failures.iter().map(|(code, path)| (code.as_str(), path.as_str())).collect();
        assert_eq!(
            failures,
            [
                ("IMPORT_UNRESOLVED", "with[0]"),
                ("INVALID_IMPORT_SOURCE", "with[1]"),
                ("INVALID_IMPORT_TARGET", "with[2]"),
                ("KIND_PREFIX_RESERVED", "with[3]"),
                ("KIND_PREFIX_RESERVED", "with[4]"),
                ("BRANCH_POSITION_INVALID", "with[5].source"),
            ]
        );
    }

    #[test]
    fn follows_a_scoped_import_in_every_option_a_choice_writes() {
        let chosen = format!("!if {{ if: true, then: [{}], else: [{}] }}", import("Lib", "../lib"), import("Gone", "../gone"));
        let graph = scoped(&chosen);
        assert_eq!(scoped_failures(&graph), [("IMPORT_UNRESOLVED".to_string(), "with.else[0]".to_string())]);
        let [followed] = graph.scoped_import_edges["/app/telo.yaml"].as_slice() else { panic!("one edge") };
        assert_eq!((followed.alias.as_str(), followed.edge.target_source.as_str()), ("Lib", "/lib/telo.yaml"));
        assert_eq!(followed.options.iter().map(|option| option.branch.as_str()).collect::<Vec<_>>(), ["then"]);
    }

    /// Which fields of a holder are scopes is its kind's to say: the inherited ones too, but for a
    /// child that maps itself onto its parent, whose fields are its own.
    #[test]
    fn reads_the_scopes_a_holder_s_kind_declares_or_inherits() {
        let field = |name: &str| format!("properties: {{ {name}: {{ type: array, x-telo-scope: /run }} }}");
        let library = format!(
            "kind: Telo.Library\nmetadata: {{ name: Pools }}\n---\nkind: Telo.Definition\nmetadata: {{ name: Pool }}\nextends: Telo.Provider\nschema: {{ type: object, {} }}\n---\nkind: Telo.Definition\nmetadata: {{ name: Wider }}\nextends: Self.Pool\nschema: {{ type: object, {} }}\n---\nkind: Telo.Definition\nmetadata: {{ name: Mapped }}\nextends: Self.Pool\nbase: {{}}\nschema: {{ type: object, properties: {{ members: {{ type: array }} }} }}\n",
            field("members"),
            field("extras")
        );
        let holder = |kind: &str, fields: &str| format!("---\nkind: Pools.{kind}\nmetadata: {{ name: {} }}\n{fields}", kind.to_lowercase());
        let of = |field: &str, alias: &str| format!("{field}: [{}]\n", import(alias, "../lib"));
        let app = format!(
            "kind: Telo.Application\nmetadata: {{ name: App }}\nimports: {{ Pools: ../pools }}\n{}{}",
            holder("Wider", &format!("{}{}{}", of("plain", "A"), of("extras", "B"), of("members", "C"))),
            holder("Mapped", &of("members", "D"))
        );
        let graph = load_in_memory(
            [("/app/telo.yaml", app.as_str()), ("/pools/telo.yaml", library.as_str()), ("/lib/telo.yaml", "kind: Telo.Library\nmetadata: { name: Lib }\n")],
            "/app/telo.yaml",
        );
        let followed: Vec<&str> = graph.scoped_import_edges["/app/telo.yaml"].iter().map(|scoped| scoped.alias.as_str()).collect();
        assert_eq!(followed, ["B", "C"]);
    }

    #[test]
    fn holds_back_a_scoped_import_it_cannot_read_at_its_source() {
        let graph = scoped(&format!("[{}]", import("Web", "https://x.test/lib")));
        let [refusal] = graph.entry().owner.parse_errors.as_slice() else { panic!("{:?}", graph.entry().owner.parse_errors) };
        assert_eq!((refusal.is_host_refusal(), refusal.message()), (true, "import 'Web' needs a transport this build lacks".to_string()));
        let range = refusal.range.expect("at the source");
        assert_eq!((range.start.line, range.start.character), (6, 61));
        assert!(graph.errors.is_empty(), "{:?}", graph.errors);
    }

    #[test]
    fn refuses_a_source_its_scheme_grammar_refuses_before_the_port_is_asked() {
        let port = RefusingPort(in_memory_loader([(
            "/app/telo.yaml",
            "kind: Telo.Application\nmetadata: { name: App }\nimports: { Http: \"http://[bad/x\", Oci: oci://host, Web: \"https://[bad/x\" }\n",
        )]));
        let graph = load_graph(&port, "/app/telo.yaml").expect("the entry loads");
        assert!(graph.entry().owner.parse_errors.is_empty(), "{:?}", graph.entry().owner.parse_errors);
        let failures: Vec<(Option<&str>, &str, &str)> = graph
            .errors
            .iter()
            .map(|e| (e.alias.as_deref(), crate::import_resolution_diagnostics::import_failure_code(e), e.message.as_str()))
            .collect();
        assert_eq!(
            failures,
            [
                (Some("Http"), "INVALID_IMPORT_SOURCE", "No source found for: http://[bad/x"),
                (Some("Oci"), "INVALID_IMPORT_SOURCE", "No source found for: oci://host"),
                (Some("Web"), "INVALID_IMPORT_SOURCE", "No source found for: https://[bad/x"),
            ]
        );
    }
}
