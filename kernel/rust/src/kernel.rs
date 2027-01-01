//! Boot sequence: load the entry manifest, declare every module of its graph,
//! create their resources, run its `targets`. Mirrors `../../nodejs/src/kernel.ts`.
//!
//! Each module is created along the order the analyzer computes over its own
//! documents (`telo_analyzer::prepare`), as the Node kernel creates it. What the
//! Node kernel does beside that is to pass over the order again: CEL lets a
//! resource read a value another one publishes, so an init can defer and be
//! retried. Nothing in this kernel's vocabulary can defer — every module is
//! declared and every `!ref` resolved before any resource is created — so the
//! order is walked once, and the retries belong here the moment CEL lands.

use std::cell::RefCell;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::rc::Rc;

use serde_json::{json, Value};
use telo_analyzer::analyzer::written_shape_reader;
use telo_analyzer::graph_registration::register_graph_declarations;
use telo_analyzer::prepare::CreationOrders;
use telo_analyzer::load_refusal::{entry_failure_refusal, MANIFEST_READ_FAILED};
use telo_analyzer::sources::oci_ref::is_oci_ref;
use telo_analyzer::value_schema_walk::PathSegment;
use telo_analyzer::{
    analysis, as_resolved_ref, load_graph, load_refusal, Analysis, ImportTargetPort, LoadError,
    LoadRefusalHost, LoadedFile, LoadedGraph, LoadedModule as TargetModule, ManifestLoader, ManifestSource,
};

use crate::bundle::module_artifact::{
    module_artifact_for, module_directory_for, LayerFetcher, ModuleArtifacts,
};
use crate::bundle::module_manifest::read_owner_manifest;
use crate::controller_loader::ControllerLoader;
use crate::controllers::module::import_controller::refuse_unreadable_import;
use crate::controllers::module::module_controller::{create_module, declare_module};
use crate::controllers::module::module_references::{refuse_unresolved_references, ReferenceWorld};
use crate::error::KernelError;
use crate::evaluation_context::ResourceInstance;
use crate::sentinel_pass::{compile_sentinels_at, Owner};
use crate::invoke_dispatch;
use telorun_sdk_core::FailureFrame;
use crate::lexical_path;
use crate::manifest_sources::local_file_source::LocalFileSource;
use crate::manifest_sources::local_manifest_cache_source::{
    legacy_manifests_dir_fallback, resolve_cache_root, LocalManifestCacheSource,
};
use crate::manifest_sources::oci_source::OciSource;
use crate::bundle::source_mirror::SourceMirror;
use crate::module_context::{DeclaredModule, ModuleContext};
use crate::transports::oci::oci_mirrors::OciMirrors;
use crate::runtime_registry::ControllerPolicy;

/// The analyzer's manifest loader, the port the load's graph walk reads and
/// resolves through, plus what the Node kernel's `buildModuleArtifacts` does
/// after a load: a module whose manifest carries a `layers:` index gets its
/// artifact registered under its canonical source, one fetched from a registry
/// without one is recorded as unlocatable, and every module's `sources:` block
/// is kept for the staged-file check.
pub struct ArtifactManifestLoader {
    manifests: SourcesImportPort,
    layer_fetcher: Rc<dyn LayerFetcher>,
    /// What a read by tag was served, which places a module whose manifest the
    /// cache holds under the digest its tag reached.
    oci: OciSource,
    artifacts: Rc<ModuleArtifacts>,
    manifests_dir: PathBuf,
    legacy_manifests_dir: Option<PathBuf>,
}

/// The import-target port over a list of manifest sources: an import this kernel cannot read
/// (`refuse_unreadable_import`: a transport or a nested library) is a host refusal, any other
/// is resolved and read through the loader's sources, each module with its partials. The
/// load walks it, and a host that reads a graph without creating anything — `telo check` —
/// walks the same one.
pub struct SourcesImportPort {
    manifests: ManifestLoader,
}

impl SourcesImportPort {
    pub fn new(sources: Vec<Box<dyn ManifestSource>>) -> Self {
        Self { manifests: ManifestLoader::new(sources) }
    }
}

impl ImportTargetPort for SourcesImportPort {
    fn resolve(&self, from: &LoadedFile, alias: &str, source: &str) -> Result<String, LoadError> {
        let from_artifact = is_oci_ref(&from.requested_url) || is_oci_ref(&from.source);
        refuse_unreadable_import(alias, source, from_artifact).map_err(|refusal| LoadError::Unsupported(refusal.message))?;
        self.manifests.resolve_import_url(&from.source, source)
    }

    fn load(&self, url: &str) -> Result<TargetModule, LoadError> {
        self.manifests.load_module(url)
    }

    fn source_for(&self, url: &str) -> Option<&dyn ManifestSource> {
        self.manifests.source_for(url)
    }
}

impl ImportTargetPort for ArtifactManifestLoader {
    fn resolve(&self, from: &LoadedFile, alias: &str, source: &str) -> Result<String, LoadError> {
        self.manifests.resolve(from, alias, source)
    }

    fn load(&self, url: &str) -> Result<TargetModule, LoadError> {
        self.manifests.load(url)
    }

    fn source_for(&self, url: &str) -> Option<&dyn ManifestSource> {
        self.manifests.source_for(url)
    }
}

impl ArtifactManifestLoader {
    /// Register every module of `graph`'s artifact and its `native:` and `sources:` blocks — between the
    /// load refusal rule's parse group and its version conflicts, as the Node kernel
    /// builds them, so a manifest that does not parse is refused before its owner
    /// fields are read.
    fn build_module_artifacts(&self, graph: &LoadedGraph) -> Result<(), KernelError> {
        for module in graph.modules.values() {
            let loaded = &module.owner;
            let owner = read_owner_manifest(loaded.documents())
                .map_err(|err| KernelError::new(err.code(), format!("'{}': {err}", loaded.source)))?;
            let module_dir = module_directory_for(
                &loaded.requested_url,
                &loaded.source,
                &self.manifests_dir,
                self.legacy_manifests_dir.as_deref(),
                &|reference| self.oci.served_digest(reference),
            );
            match module_artifact_for(
                &loaded.requested_url,
                owner.layers,
                owner.native_directories,
                module_dir,
                Rc::clone(&self.layer_fetcher),
            )? {
                Some(artifact) => self.artifacts.register(&loaded.source, Rc::new(artifact)),
                None if loaded.requested_url.contains("://") => {
                    self.artifacts.register_unlocatable(&loaded.source)
                }
                None => {}
            }
            self.artifacts.register_native(&loaded.source, owner.native);
            self.artifacts.register_sources(&loaded.source, owner.sources);
        }
        Ok(())
    }

    /// Where the files of every module this load read are.
    pub fn module_artifacts(&self) -> &ModuleArtifacts {
        &self.artifacts
    }
}

/// Everything a module load needs, shared by every module in one run.
pub struct LoadEnv {
    pub loader: ArtifactManifestLoader,
    /// The entry and every library its imports reach, read once, before anything
    /// is created: every module the load creates is read from here.
    pub graph: LoadedGraph,
    pub controllers: ControllerLoader,
    /// Declared modules by (the graph's canonical source, policy): what a library's documents, kinds
    /// and controllers are is one answer for every import of it, while each import creates resources
    /// of its own. The key includes the policy because two imports may select different controllers
    /// for the same kinds, as the Node registry's policy fingerprint tells them apart.
    modules: RefCell<HashMap<String, Rc<DeclaredModule>>>,
}

impl LoadEnv {
    /// The module the graph's import edge reached at `target_source`, declared once per policy.
    pub fn declare_import(
        &self,
        references: &ReferenceWorld,
        target_source: &str,
        policy: ControllerPolicy,
    ) -> Result<Rc<DeclaredModule>, KernelError> {
        let cache_key = format!("{target_source}\0{}", policy.load.join(","));
        if let Some(cached) = self.modules.borrow().get(&cache_key) {
            return Ok(Rc::clone(cached));
        }
        let declared = Rc::new(declare_module(self, references, target_source, policy)?);
        self.modules.borrow_mut().insert(cache_key, Rc::clone(&declared));
        Ok(declared)
    }

    /// The module the load's graph read for `path_or_url`: its owner file and its partials.
    pub fn module(&self, path_or_url: &str) -> Result<&TargetModule, KernelError> {
        self.graph.module(path_or_url).ok_or_else(|| {
            KernelError::runtime_invalid(format!(
                "'{path_or_url}' is loaded by a module, but the load's import graph never reached it"
            ))
        })
    }
}

/// What a load does once its entry's graph is read and nothing refused it.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct LoadOptions {
    /// Stop after the static pre-flight — the graph, the load refusal rule, the module
    /// artifacts — before any module is created. The twin of the Node kernel's `analyzeOnly`.
    pub analyze_only: bool,
}

/// The environment for one run from `entry`: the `.telo` cache root anchored on
/// it, and the source chain local file → manifest cache → OCI registry, so a
/// cached manifest never reaches the network. The entry's whole import graph is
/// read and refused by the load refusal rule before anything else.
fn load_env(entry: &str) -> Result<LoadEnv, KernelError> {
    let entry_dir = entry_dir(entry)?;
    let manifests_dir = resolve_cache_root(&entry_dir)
        .map_err(|err| cwd_unreadable("the TELO_CACHE_DIR cache root", err))?
        .join("manifests");
    let oci = OciSource::default();
    let artifacts = Rc::new(ModuleArtifacts::default());
    let loader = ArtifactManifestLoader {
        manifests: SourcesImportPort::new(vec![
            Box::new(LocalFileSource),
            Box::new(LocalManifestCacheSource::new(&entry_dir, manifests_dir.clone())),
            Box::new(oci.clone()),
        ]),
        layer_fetcher: Rc::new(oci.clone()),
        oci,
        artifacts: Rc::clone(&artifacts),
        legacy_manifests_dir: legacy_manifests_dir_fallback(&entry_dir, &manifests_dir),
        manifests_dir,
    };
    let graph = load_graph(&loader, entry).map_err(|err| entry_failure_refusal(&err))?;
    let refusal = load_refusal(&graph, entry, &mut StaticPreflight { loader: &loader, graph: &graph })?;
    if let Some(refusal) = refusal {
        return Err(refusal.into());
    }
    Ok(LoadEnv {
        loader,
        graph,
        controllers: ControllerLoader::new(artifacts),
        modules: RefCell::new(HashMap::new()),
    })
}

/// What the load refusal rule asks of this kernel between its groups.
struct StaticPreflight<'a> {
    loader: &'a ArtifactManifestLoader,
    graph: &'a LoadedGraph,
}

impl LoadRefusalHost for StaticPreflight<'_> {
    type Error = KernelError;

    fn build_module_artifacts(&mut self) -> Result<(), KernelError> {
        self.loader.build_module_artifacts(self.graph)
    }

    fn analyze(&mut self) -> Analysis {
        analysis(self.graph)
    }
}

fn cwd_unreadable(what: &str, err: std::io::Error) -> KernelError {
    KernelError::new(
        MANIFEST_READ_FAILED,
        format!("Cannot resolve {what}: the working directory cannot be read: {err}"),
    )
}

/// The directory an entry manifest anchors its cache on: the directory itself,
/// or the one holding the file, absolute either way.
fn entry_dir(entry: &str) -> Result<PathBuf, KernelError> {
    let absolute = lexical_path::absolute(Path::new(entry))
        .map_err(|err| cwd_unreadable(&format!("the entry manifest '{entry}'"), err))?;
    if absolute.is_dir() {
        return Ok(absolute);
    }
    Ok(absolute.parent().map(Path::to_path_buf).unwrap_or(absolute))
}

/// The entry's module, declared and created.
struct LoadedApplication {
    declared: DeclaredModule,
    context: Rc<ModuleContext>,
}

impl LoadedApplication {
    /// Declares every module of the load's graph, then creates the application at `path`, each module
    /// along its own order.
    fn load(env: &LoadEnv, path: &str) -> Result<Self, KernelError> {
        // Registered once for the load: every module reads its reference sites and its order off it.
        let declarations = register_graph_declarations(&env.graph);
        let shapes = written_shape_reader(&env.graph, &declarations.registration);
        let references = ReferenceWorld { graph: &env.graph, registration: &declarations.registration, shapes: &shapes };
        let declared = declare_module(env, &references, path, ControllerPolicy::default())?;
        let orders = CreationOrders::new(&env.graph, &declarations.registration, &shapes);
        let context = create_module(env, &references, &declared, &|module| orders.of(&module.context.source))?;
        Ok(Self { declared, context })
    }
}

pub struct Kernel {
    /// Built by `load`, because the `.telo` cache the sources read is anchored
    /// on the entry manifest.
    env: Option<LoadEnv>,
    root: Option<LoadedApplication>,
}

impl Default for Kernel {
    fn default() -> Self {
        Self::new()
    }
}

impl Kernel {
    pub fn new() -> Self {
        crate::host_paths::verify_host_entry_queries();
        Self {
            env: None,
            root: None,
        }
    }

    /// Load the entry manifest and initialise every resource it declares.
    pub fn load(&mut self, path: &str) -> Result<(), KernelError> {
        self.load_with(path, LoadOptions::default())
    }

    /// Load the entry manifest as `options` say: with `analyze_only`, refuse what the
    /// static pre-flight refuses and create nothing.
    pub fn load_with(&mut self, path: &str, options: LoadOptions) -> Result<(), KernelError> {
        OciMirrors::of_process()?;
        SourceMirror::of_process()?;
        let env = self.env.insert(load_env(path)?);
        if options.analyze_only {
            return Ok(());
        }
        crate::kernel_clock::refuse_clock_start(
            std::env::var_os(crate::kernel_clock::CLOCK_START_HOST_VALUE).as_deref(),
        )?;
        crate::kernel_clock::refuse_health_listen(
            std::env::var_os(crate::kernel_clock::HEALTH_LISTEN_HOST_VALUE).as_deref(),
        )?;
        self.root = Some(LoadedApplication::load(env, path)?);
        Ok(())
    }

    /// Run the application's `targets`, returning each inline invoke step's result in order; a bare
    /// entry's answer is discarded.
    pub fn run_targets(&self) -> Result<Vec<Value>, KernelError> {
        let root = self.root.as_ref().ok_or_else(|| {
            KernelError::new("ERR_KERNEL_NOT_LOADED", "run_targets called before load")
        })?;
        let application = &root.declared.documents[0];
        let Some(targets) = application.get("targets").and_then(Value::as_array) else {
            return Ok(Vec::new());
        };

        let mut results = Vec::with_capacity(targets.len());
        for (index, target) in targets.iter().enumerate() {
            results.extend(self.run_target(root, target, index)?);
        }
        Ok(results)
    }

    fn run_target(
        &self,
        root: &LoadedApplication,
        target: &Value,
        index: usize,
    ) -> Result<Option<Value>, KernelError> {
        // The entry is consumed now, so it takes the pass a resource takes when its module is
        // declared. Its embeds are not resolved: the analysis refuses a file embed on the Application.
        let label = format!("Telo.Application/{}", root.context.name);
        let mut target = target.clone();
        compile_sentinels_at(
            Owner { label: &label, source: &root.context.source },
            &mut target,
            &format!("targets[{index}]"),
        )?;
        let at = [PathSegment::Key("targets".to_string()), PathSegment::Index(index)];
        refuse_unresolved_references(&root.context, (0, &root.declared.documents[0]), &target, &at, &root.declared.unread_references)?;
        let target = &target;
        if target.get("when").is_some() {
            return Err(KernelError::new(
                "ERR_UNSUPPORTED_MANIFEST_FEATURE",
                format!("targets[{index}] declares `when:`, which needs an expression engine this kernel does not have yet"),
            ));
        }

        let application = FailureFrame::new(
            "Telo.Application",
            root.context.name.clone(),
            Some(root.context.source.clone()),
        );
        // A bare entry — `!ref <name>` or `{ ref }` — is dispatched through its role's entry point.
        // Every resource this kernel created is an operation, entered by `invoke`: invoked once with
        // `{}`, its answer discarded.
        let Some(invoke) = target.get("invoke") else {
            let instance = self.resolve_target_ref(root, target.get("ref").unwrap_or(target), index)?;
            invoke_dispatch::invoke(&instance, &json!({}), Some(&application))?;
            return Ok(None);
        };

        // A declaration written there is the resource drawn from it.
        let [entries, entry] = at;
        let instance = match root.declared.boot_declarations.get([entries, entry, PathSegment::Key("invoke".to_string())].as_slice()) {
            Some(name) => root.context.resources.require_resource(name)?,
            None => self.resolve_target_ref(root, invoke, index)?,
        };
        let inputs = target.get("inputs").cloned().unwrap_or_else(|| json!({}));
        invoke_dispatch::invoke(&instance, &inputs, Some(&application)).map(Some)
    }

    /// Resolve a step's `invoke:` to a live instance — local by name, or through
    /// the import alias a cross-module reference carries.
    fn resolve_target_ref(
        &self,
        root: &LoadedApplication,
        invoke: &Value,
        index: usize,
    ) -> Result<Rc<ResourceInstance>, KernelError> {
        let Some(reference) = as_resolved_ref(invoke) else {
            return Err(KernelError::resource_not_found(format!(
                "targets[{index}] did not resolve to a declared resource. Check the name in the `!ref`."
            )));
        };
        match reference.alias {
            Some(alias) => {
                let import = root.context.imports.get(alias).ok_or_else(|| {
                    KernelError::resource_not_found(format!(
                        "targets[{index}] references import alias '{alias}', which is not declared"
                    ))
                })?;
                import.exported_resource(reference.name)
            }
            None => root.context.resources.require_resource(reference.name),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use telo_analyzer::node_identity::NodeId;
    use telo_analyzer::prepare::CreationOrder;
    use telo_analyzer::types::{AnalysisDiagnostic, DiagnosticData};

    fn fixture(name: &str) -> String {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures").join(name).join("telo.yaml").display().to_string()
    }

    /// Asked of the create phase itself: no manifest states an order. Nothing the fixture declares can
    /// be created, so the failure names what was created first.
    #[test]
    fn creates_a_modules_resources_and_imports_along_the_order_it_is_given() {
        let path = fixture("creation-order");
        let env = load_env(&path).expect("the graph loads");
        let declarations = register_graph_declarations(&env.graph);
        let shapes = written_shape_reader(&env.graph, &declarations.registration);
        let references = ReferenceWorld { graph: &env.graph, registration: &declarations.registration, shapes: &shapes };
        let application = declare_module(&env, &references, &path, ControllerPolicy::default()).expect("the modules are declared");
        let named = |name: &str| -> NodeId { application.nodes.iter().find(|node| node.id.name == name).expect("a declared node").id.clone() };
        let cases: [(&[&str], &str); 4] = [
            (&["early", "North", "late", "South"], "CreationOrder.Early"),
            (&["late", "early", "North", "South"], "CreationOrder.Late"),
            (&["South", "late", "North", "early"], "South.Greet"),
            (&["late"], "CreationOrder.Late"),
        ];
        for (names, first) in cases {
            let order = |module: &DeclaredModule| {
                Rc::new(match module.context.name.as_str() {
                    "CreationOrder" => CreationOrder::Ordered { nodes: names.iter().map(|name| named(name)).collect(), undecided: Vec::new() },
                    _ => CreationOrder::Written { refused: Vec::new(), undecided: Vec::new() },
                })
            };
            let err = create_module(&env, &references, &application, &order).err().expect("nothing can be created");
            assert_eq!(err.code, "ERR_CONTROLLER_NOT_FOUND", "{err}");
            assert!(err.message.starts_with(&format!("kind '{first}': ")), "{names:?}: {err}");
        }

        // A refused reference stops the entry's own module alone: a library given one still reaches
        // its first creation.
        let finding = AnalysisDiagnostic::error("UNRESOLVED_REFERENCE", "resource 'nowhere' not found", DiagnosticData::default());
        let written = || Rc::new(CreationOrder::Written { refused: vec![finding.clone()], undecided: Vec::new() });
        let err = create_module(&env, &references, &application, &|_| written()).err().expect("the entry is refused");
        assert_eq!((err.code.as_str(), err.message.as_str()), ("ERR_MANIFEST_VALIDATION_FAILED", "Manifest validation failed"));
        assert_eq!(err.diagnostics, [finding.clone()]);
        let south = named("South");
        let order = |module: &DeclaredModule| match module.context.name.as_str() {
            "CreationOrder" => Rc::new(CreationOrder::Ordered { nodes: vec![south.clone()], undecided: Vec::new() }),
            _ => written(),
        };
        let err = create_module(&env, &references, &application, &order).err().expect("nothing can be created");
        assert_eq!(err.code, "ERR_CONTROLLER_NOT_FOUND", "{err}");
        assert!(err.message.starts_with("kind 'South.Greet': "), "{err}");
    }

    /// Asked of the instances: no run tells two of one operation apart.
    #[test]
    fn each_import_of_one_library_creates_its_own_instance() {
        let mut kernel = Kernel::new();
        kernel.load(&fixture("same-library-twice")).expect("manifest loads");
        let imports = &kernel.root.as_ref().expect("loaded").context.imports;
        let client = |alias: &str| imports[alias].exported_resource("client").expect("exported");
        assert!(!Rc::ptr_eq(&client("A"), &client("B")));
    }
}
