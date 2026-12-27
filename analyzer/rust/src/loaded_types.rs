//! Result shape of loading one manifest file, mirroring
//! `../../nodejs/src/loaded-types.ts`.
//!
//! The Node `LoadedFile` also carries the `yaml` package's documents, which only the
//! editor's round trip reads; the Rust half writes no YAML back, so it carries the
//! read-only model and the positions alone. The graph carries no child-application half: this
//! loader reads none.

use std::collections::HashMap;

use indexmap::{IndexMap, IndexSet};
use telo_templating::UnsupportedConstruct;
use telorun_sdk_core::manifest_path::ConcretePathKey;

use crate::migrations::FileMigrations;
use crate::module_identity::ModuleIdentities;
use crate::parse_loaded_file::{parse_error_message, YamlErrorKind};
use crate::position_metadata::DocumentPosition;
use crate::sources::source_failure::SourceFailureKind;
use crate::system_kinds::is_module_document;
use crate::types::{kind_of, AnalysisDiagnostic, DiagnosticResource, Range, ResourceManifest};
use crate::yaml_ast::AstDocument;

/// Where a parse error comes from, which decides what it is reported as.
#[derive(Debug, Clone, PartialEq)]
pub enum ParseErrorOrigin {
    /// A YAML error, `MANIFEST_PARSE_FAILED` in the kind's sentence.
    Yaml(YamlErrorKind),
    /// A refusal both loaders name under `code` — an expansion construct the loader
    /// cannot read.
    /// `path` is the refused value's path in its document, for a refusal at an import's
    /// own field.
    Loader { code: &'static str, message: String, path: Option<String> },
    /// A construct this reader cannot hold, which the Node loader reads: never a
    /// diagnostic, a refusal of the Rust kernel's load.
    Unsupported(UnsupportedConstruct),
    /// An import or a partial this file names that this build cannot read (a transport or
    /// a nested artifact the Rust sources lack), in the host's words: as `Unsupported`.
    HostRefusal(String),
}

/// Node's `ParseError` carries `code?` and `message`; here both follow from the origin.
#[derive(Debug, Clone)]
pub struct ParseError {
    pub document_index: usize,
    pub origin: ParseErrorOrigin,
    /// Where the failure is, when the parser or the index places it.
    pub range: Option<Range>,
}

impl ParseError {
    /// What the error says.
    pub fn message(&self) -> String {
        match &self.origin {
            ParseErrorOrigin::Yaml(kind) => parse_error_message(*kind).to_string(),
            ParseErrorOrigin::Loader { message, .. } => message.clone(),
            ParseErrorOrigin::Unsupported(construct) => construct.message(),
            ParseErrorOrigin::HostRefusal(message) => message.clone(),
        }
    }

    /// Whether the error is a refusal of the Rust hosts rather than a diagnostic.
    pub fn is_host_refusal(&self) -> bool {
        matches!(self.origin, ParseErrorOrigin::Unsupported(_) | ParseErrorOrigin::HostRefusal(_))
    }
}

#[derive(Clone)]
pub struct LoadedFile {
    /// Canonical location the text was read from — relative imports inside it
    /// resolve against this, never against the process working directory.
    pub source: String,
    /// The location as the importer wrote it.
    pub requested_url: String,
    pub text: String,
    /// One entry per YAML document; `None` for an empty document. A module document's inline
    /// `imports:` follow as synthetic `Telo.Import` documents (`inline_imports`), which no
    /// `ast_documents` entry backs.
    pub manifests: Vec<Option<ResourceManifest>>,
    /// Per-document read-only node model, aligned to the written prefix of `manifests`.
    pub ast_documents: Vec<AstDocument>,
    /// Per-document start line and position index, aligned to `manifests`.
    pub positions: Vec<DocumentPosition>,
    pub parse_errors: Vec<ParseError>,
    /// What the migration phase rewrote in this file, and the diagnostics for it.
    /// `manifests` are the post-migration tree; the positions are the raw file's.
    pub migrations: FileMigrations,
}

impl LoadedFile {
    /// Non-empty documents, in file order.
    pub fn documents(&self) -> impl Iterator<Item = &ResourceManifest> {
        self.manifests.iter().flatten()
    }

    /// The non-empty documents the file's text holds, without the synthetic imports the
    /// desugaring appends.
    pub fn written_documents(&self) -> impl Iterator<Item = &ResourceManifest> {
        self.manifests.iter().take(self.ast_documents.len()).flatten()
    }

    /// The file's `Telo.Application` / `Telo.Library` document: its first one.
    pub fn module_document(&self) -> Option<&ResourceManifest> {
        self.documents().find(|document| kind_of(document).is_some_and(is_module_document))
    }
}

/// An owner file and every partial its `include:` list names.
#[derive(Clone)]
pub struct LoadedModule {
    pub owner: LoadedFile,
    pub partials: Vec<LoadedFile>,
}

impl LoadedModule {
    /// The owner, then each partial.
    pub fn files(&self) -> impl Iterator<Item = &LoadedFile> {
        std::iter::once(&self.owner).chain(self.partials.iter())
    }

    pub fn files_mut(&mut self) -> impl Iterator<Item = &mut LoadedFile> {
        std::iter::once(&mut self.owner).chain(self.partials.iter_mut())
    }
}

/// A resolved `imports:` entry: the module it points at and the identity it contributes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImportEdge {
    /// Canonical source of the target — a key into [`LoadedGraph::modules`].
    pub target_source: String,
    /// The import's `source` exactly as authored.
    pub target_ref: String,
    /// The target library's module identity (`module_identity`): its `metadata.name` unless
    /// another module of the graph holds that name — the name itself until the load assigns
    /// identities.
    pub target_module: String,
}

/// One holder on the way from a module's top level to a scope member: the holder's name, the
/// scope field and the index of the next step in it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScopeHolderStep {
    pub name: String,
    pub field: String,
    pub index: usize,
}

/// One option on the way to a scoped import a choice writes: the tag's keys in the top-level
/// document and the branch taken there (`then`, `else`, `default`, `case:<key>`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScopedImportOption {
    pub at: Vec<ConcretePathKey>,
    pub branch: String,
}

/// A `Telo.Import` declared as a scope member, resolved as an `imports:` entry is — wherever a
/// choice writes it, so the graph is the union over every configuration. It names a module
/// instance of its own, never a module alias. Node's edge holds the member itself; here it is
/// read at `document` and `place` ([`ScopedImportEdge::member_in`]).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScopedImportEdge {
    pub edge: ImportEdge,
    /// The member's name — its `metadata.name`, or the name the tag declaring it at a
    /// scope-member position gives it.
    pub alias: String,
    /// The holders from the declaring module's top level down to the scope.
    pub holders: Vec<ScopeHolderStep>,
    /// The top-level holder's kind, as written — the tag (`!if`) for a holder a whole-document
    /// choice declares.
    pub holder_kind: String,
    /// The top-level document holding it, by its index in the file.
    pub document: usize,
    /// Where the member is written in that document, option keys included (`with.then[0]`).
    pub place: Vec<ConcretePathKey>,
    /// Every option on the way to it, outermost first — none for a member no choice writes.
    pub options: Vec<ScopedImportOption>,
}

impl ScopedImportEdge {
    /// The member, as `file`, which declares it, holds it.
    pub fn member_in<'f>(&self, file: &'f LoadedFile) -> Option<&'f ResourceManifest> {
        value_at_place(file.manifests.get(self.document)?.as_ref()?, &self.place)
    }

    /// The top-level holder, as a diagnostic names it.
    pub fn holder(&self) -> DiagnosticResource {
        DiagnosticResource {
            kind: self.holder_kind.clone(),
            name: self.holders.first().map(|holder| holder.name.clone()).unwrap_or_default(),
        }
    }
}

/// The value `place` leads to in `document`.
pub fn value_at_place<'v>(document: &'v ResourceManifest, place: &[ConcretePathKey]) -> Option<&'v ResourceManifest> {
    place.iter().try_fold(document, |at, key| match key {
        ConcretePathKey::Key(key) => at.get(key),
        ConcretePathKey::Index(index) => at.get(index),
    })
}

/// Why an import contributes no edge.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ImportFailureReason {
    /// The target was never obtained: an unrecognizable or unreadable source.
    Unresolved,
    /// Aliased `Telo` / `Self`, or reaching a library of either name.
    ReservedPrefix,
    /// Obtained, but not an importable library.
    UnusableTarget,
    /// A scope member writing its alias, kind, source or integrity behind a choice.
    BranchPosition,
    /// The same behind a repeat or a splice.
    RepeatOutsideTemplate,
}

/// Where an import declared as a scope member is: its top-level holder and its place in it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImportFailureScope {
    pub holder: DiagnosticResource,
    pub path: String,
}

/// One import that contributes no edge, recorded against the import and never fatal to the
/// rest of the walk.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GraphLoadError {
    /// The target as far as it was resolved: the authored source, or the target's canonical one.
    pub url: String,
    /// The import's `source` exactly as authored; none for one refused at its own fields.
    pub source: Option<String>,
    /// The file declaring the import.
    pub from_source: String,
    /// None for a refused scope member whose name is not written plainly.
    pub alias: Option<String>,
    /// The line of the `imports:` entry, or of a scope member's top-level holder.
    pub source_line: Option<usize>,
    pub reason: ImportFailureReason,
    /// The kind of source failure that left the target unobtained, when its source named one;
    /// `message` is then that failure's sentence.
    pub source_failure: Option<SourceFailureKind>,
    /// Set for an import declared as a scope member, which has no `imports:` entry.
    pub scope: Option<ImportFailureScope>,
    /// The canonical source of the target, for one obtained and refused, whose file is reported
    /// on (Node's `ImportTargetLoad.refused`).
    pub refused_target: Option<String>,
    pub message: String,
}

/// What a load read and the application does not load: the versions of a module it loads another
/// version of, what only they import, and the target of an import the loader refused. Every edge
/// is as written.
#[derive(Clone, Default)]
pub struct UnloadedModules {
    pub modules: IndexMap<String, LoadedModule>,
    pub import_edges: IndexMap<String, IndexMap<String, ImportEdge>>,
    pub scoped_import_edges: IndexMap<String, Vec<ScopedImportEdge>>,
}

/// An entry module and every library its imports reach, transitively. `modules` and the edges
/// hold exactly what the application loads; `unloaded` holds the rest of what was read.
pub struct LoadedGraph {
    /// Canonical source of the entry — a key into `modules`.
    pub root_source: String,
    /// Every module the application loads — the entry and what it reaches over the edges below,
    /// in the order a load reaches it — by canonical source. What a reader of files needs beside
    /// it is `modules_read`.
    pub modules: IndexMap<String, LoadedModule>,
    /// Each location a module was requested by, to its canonical source.
    pub requested: HashMap<String, String>,
    /// Per importing file, in the order reached, each alias to the module it resolved to. An
    /// import naming a version reconciliation replaced points at the version loaded instead.
    pub import_edges: IndexMap<String, IndexMap<String, ImportEdge>>,
    /// Every `Telo.Import` declared as a scope member, by the file declaring it, in document
    /// order. Kept apart from `import_edges`: such an import gives its scope instance names and
    /// no module alias.
    pub scoped_import_edges: IndexMap<String, Vec<ScopedImportEdge>>,
    /// What was read and is not loaded; empty for a graph built by hand, whose every module is
    /// loaded.
    pub unloaded: UnloadedModules,
    /// Each replaced version's canonical source, to that of the version loaded instead. Holds
    /// only versions that competed.
    pub overrides: IndexMap<String, String>,
    /// Every loaded module's identity and the name it carries, assigned after version
    /// reconciliation; a graph built by hand assigns its own (`assign_module_identities`).
    pub module_identities: ModuleIdentities,
    /// The parse errors, as diagnostics, of every loaded file and of the target a loaded file's
    /// import was refused for.
    pub parse_diagnostics: Vec<AnalysisDiagnostic>,
    /// The named shapes of modules' own kinds whose schema nests past the depth a validation
    /// follows (`shape_schema_depth_refusal`), each read as the empty schema in `modules`. Apart
    /// from the parse errors because a load is refused with them later; Node's registration step
    /// adds them to the parse diagnostics.
    pub deep_shape_diagnostics: Vec<AnalysisDiagnostic>,
    /// What version reconciliation reports at an import of a loaded file: a hoist between
    /// differing sources, a conflict between majors.
    pub version_diagnostics: Vec<AnalysisDiagnostic>,
    /// The deprecations the migration phase reports: the entry module's own file only,
    /// since a published dependency is not the consumer's to fix.
    pub migration_diagnostics: Vec<AnalysisDiagnostic>,
    /// Every module file claim of the entry and of each module it reaches through a path or
    /// http(s) import that names nothing, or that its source could not answer for
    /// (`module_file_existence`).
    pub module_file_diagnostics: Vec<AnalysisDiagnostic>,
    /// Every loader stamp an author wrote on a document of a module the entry runs
    /// (`METADATA_RESERVED_FIELD`): the entry's own where written, a dependency's at the
    /// entry's import first reaching it.
    pub metadata_diagnostics: Vec<AnalysisDiagnostic>,
    /// The failure of every import a loaded file writes.
    pub errors: Vec<GraphLoadError>,
}

impl LoadedGraph {
    pub fn entry(&self) -> &LoadedModule {
        &self.modules[&self.root_source]
    }

    /// The loaded module `url` was requested as, or its canonical source names.
    pub fn module(&self, url: &str) -> Option<&LoadedModule> {
        let source = self.requested.get(url).map(String::as_str).unwrap_or(url);
        self.modules.get(source)
    }

    /// Every file of every loaded module: each owner, then its partials.
    pub fn files(&self) -> impl Iterator<Item = &LoadedFile> {
        self.modules.values().flat_map(LoadedModule::files)
    }

    /// The target of each import a loaded file writes that was obtained and refused, and is
    /// loaded by no other import.
    pub fn refused_targets(&self) -> impl Iterator<Item = &LoadedModule> {
        let refused: IndexSet<&String> = self.errors.iter().filter_map(|error| error.refused_target.as_ref()).collect();
        refused.into_iter().filter_map(|source| self.unloaded.modules.get(source))
    }
}
