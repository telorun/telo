//! A loaded module's artifact: materializing its layers by selector, and the
//! host target they are matched against. Mirrors
//! `../../../nodejs/src/bundle/module-artifact.ts`.
//!
//! Built at module load, where the **pinned** import ref and the verified
//! manifest are both in hand: a controller loader sees only the canonical base
//! URI, which carries no `#sha256-`, so a loader that fetched for itself would
//! trust whatever is on disk instead of the importer's pin.
//!
//! What the Node file has and this one lacks, each for want of a consumer:
//! `materializeLibrary` (a dependent's JS bundle resolving a sibling's
//! specifier) and `materializeAll` / `warmPlan` (`telo install`'s warm). Node's in-flight promise maps and
//! `transferred` progress flag become a completed-tree memo: this kernel is
//! synchronous and reports no download progress. `materializeBrowser` is absent
//! too: a `browser` layer is read off the index like any other and never
//! materialized here, since nothing this kernel hosts serves one.

use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::OnceLock;

use telo_analyzer::artifact_layer_index::{code_layer_for, singleton_layer, ArtifactLayer};
use telo_analyzer::artifact_selector::{
    describe_selector, ArtifactSelector, LayerRole, PlatformAxis, PlatformTarget,
};
use telo_analyzer::native_entries::{NativeDirectory, NativeEntries};
use telo_analyzer::source_entries::ModuleSources;
use telo_analyzer::sources::integrity::split_integrity;

use sha2::{Digest, Sha256};

use crate::bundle::files_integrity::{compute_layer_integrity, list_payload_files, read_payload_file, PayloadFile};
use crate::bundle::layer_entry_rules::{describe_layer_violations, find_layer_violations, LAYER_SCOPE};
use crate::cache_entries::publish_cache_directory;
use crate::error::KernelError;
use crate::lexical_path;
use crate::manifest_sources::local_manifest_cache_source::{cache_path_for_canonical, module_home_for_canonical};
use crate::module_file_resolution::{resolve_native_entry, ResolvedNativeEntry};

/// Where a layer's files come from — the OCI source in production. The fetcher
/// verifies the transfer against `blob`; the artifact verifies the contents.
pub trait LayerFetcher {
    fn fetch_layer(&self, pinned_ref: &str, blob: &str) -> Result<Vec<PayloadFile>, KernelError>;
}

/// The tree a materialization resolved, and every file in it by tree-relative path.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MaterializedLayer {
    pub dir: PathBuf,
    pub files: Vec<String>,
}

/// `std::env::consts::OS` in the OCI/GOOS vocabulary a selector is published in.
fn host_os() -> Option<String> {
    let os = match std::env::consts::OS {
        "macos" => "darwin",
        os @ ("linux" | "windows" | "freebsd" | "openbsd" | "netbsd" | "dragonfly" | "illumos"
        | "solaris" | "android" | "ios" | "aix") => os,
        _ => return None,
    };
    Some(os.to_string())
}

/// `std::env::consts::ARCH` in the OCI/GOARCH vocabulary.
fn host_arch() -> Option<String> {
    let arch = match std::env::consts::ARCH {
        "x86_64" => "amd64",
        "x86" => "386",
        "aarch64" => "arm64",
        "arm" => "arm",
        "powerpc64" if cfg!(target_endian = "little") => "ppc64le",
        "powerpc64" => "ppc64",
        "s390x" => "s390x",
        "riscv64" => "riscv64",
        "loongarch64" => "loong64",
        _ => return None,
    };
    Some(arch.to_string())
}

/// The libc this binary is linked against. Decided at compile time — a Rust
/// binary links exactly one — and undetermined off Linux or for a C library the
/// vocabulary does not name, which is never guessed.
fn host_libc() -> Option<String> {
    if std::env::consts::OS != "linux" {
        return None;
    }
    if cfg!(target_env = "gnu") {
        Some("gnu".to_string())
    } else if cfg!(target_env = "musl") {
        Some("musl".to_string())
    } else {
        None
    }
}

/// The platform this kernel runs on, in the published vocabulary. `abi` is the
/// controller ABI this kernel loads, `telo-<TELO_ABI_VERSION>`.
pub fn host_platform_target() -> &'static PlatformTarget {
    static HOST: OnceLock<PlatformTarget> = OnceLock::new();
    HOST.get_or_init(|| {
        let mut target = PlatformTarget::default();
        for axis in PlatformAxis::ALL {
            // Exhaustive, so an axis added to the vocabulary fails to compile
            // here until this host can answer it.
            let value = match axis {
                PlatformAxis::Os => host_os(),
                PlatformAxis::Arch => host_arch(),
                PlatformAxis::Libc => host_libc(),
                PlatformAxis::Abi => Some(format!("telo-{}", telorun_abi::TELO_ABI_VERSION)),
            };
            target.axes.set(axis, value);
        }
        target
    })
}

/// Where a loaded module's own files are.
#[derive(Clone)]
pub enum ModuleFiles {
    /// Beside its manifest: a module read from a local path.
    OnDisk,
    /// In the layers of its published artifact, materialized on demand.
    Artifact(Rc<ModuleArtifact>),
    /// Nowhere this kernel can reach: a module fetched from a registry whose
    /// manifest carries no layer index — one published before layers.
    Unlocatable,
}

/// What one kernel run learned, at load, about each module's files: its artifact
/// (or why it has none) and its `native:` and `sources:` blocks. Keyed by the
/// canonical `source` a definition's controller resolves against.
#[derive(Default)]
pub struct ModuleArtifacts {
    by_source: RefCell<HashMap<String, Rc<ModuleArtifact>>>,
    unlocatable: RefCell<HashSet<String>>,
    native: RefCell<HashMap<String, Rc<NativeEntries>>>,
    sources: RefCell<HashMap<String, Rc<ModuleSources>>>,
    /// The entries resolved so far, by module source and name.
    resolved_native: RefCell<HashMap<(String, String), Rc<ResolvedNativeEntry>>>,
}

impl ModuleArtifacts {
    pub fn register(&self, source: &str, artifact: Rc<ModuleArtifact>) {
        self.by_source.borrow_mut().insert(source.to_string(), artifact);
    }

    /// Record that the module at `source` came from a registry with no layer
    /// index, so its files cannot be located.
    pub fn register_unlocatable(&self, source: &str) {
        self.unlocatable.borrow_mut().insert(source.to_string());
    }

    pub fn register_sources(&self, source: &str, sources: ModuleSources) {
        self.sources.borrow_mut().insert(source.to_string(), Rc::new(sources));
    }

    pub fn register_native(&self, source: &str, native: NativeEntries) {
        self.native.borrow_mut().insert(source.to_string(), Rc::new(native));
    }

    /// The `native:` entry `name` of the module at `source` for this host, on disk —
    /// resolved once per load, however many tags name it.
    pub fn native_entry(&self, source: &str, name: &str) -> Result<Rc<ResolvedNativeEntry>, KernelError> {
        let key = (source.to_string(), name.to_string());
        if let Some(resolved) = self.resolved_native.borrow().get(&key) {
            return Ok(Rc::clone(resolved));
        }
        let native = self.native.borrow().get(source).cloned().unwrap_or_default();
        let sources = self.sources(source).unwrap_or_default();
        let resolved =
            Rc::new(resolve_native_entry(name, source, &native, &sources, &self.files(source), host_platform_target())?);
        self.resolved_native.borrow_mut().insert(key, Rc::clone(&resolved));
        Ok(resolved)
    }

    /// The artifact of the module whose manifest resolved from `source`, or
    /// `None` for a module with no payload layers.
    pub fn get(&self, source: &str) -> Option<Rc<ModuleArtifact>> {
        self.by_source.borrow().get(source).cloned()
    }

    pub fn files(&self, source: &str) -> ModuleFiles {
        if let Some(artifact) = self.get(source) {
            return ModuleFiles::Artifact(artifact);
        }
        if self.unlocatable.borrow().contains(source) {
            return ModuleFiles::Unlocatable;
        }
        ModuleFiles::OnDisk
    }

    /// The `sources:` block of the module at `source`, as read at load.
    pub fn sources(&self, source: &str) -> Option<Rc<ModuleSources>> {
        self.sources.borrow().get(source).cloned()
    }
}

/// The directory under a module's directory that holds its layer trees.
pub const LAYER_TREES_DIRECTORY: &str = ".trees";

/// The name of the tree holding the layers `blobs` of the module imported as
/// `pinned_ref` (the ref as the importer wrote it, pin included): the first 32 hex
/// of SHA-256 over the UTF-8 of the ref followed, for each distinct blob digest in
/// ascending order, by `\n` and the digest. Both kernels derive it, so a tree
/// either built serves the other.
pub fn layer_tree_name(pinned_ref: &str, blobs: &[&str]) -> String {
    let mut sorted = blobs.to_vec();
    sorted.sort_unstable();
    sorted.dedup();
    let mut input = pinned_ref.to_string();
    for blob in sorted {
        input.push('\n');
        input.push_str(blob);
    }
    Sha256::digest(input.as_bytes()).iter().take(16).map(|byte| format!("{byte:02x}")).collect()
}

/// A module's artifact, scoped to one loaded module.
///
/// **Every set of layers a resolution needs is one tree**, a content entry of the
/// shared cache (`kernel/specs/runtime-seam.md` §9): named by a digest of the
/// pinned ref and the set's blob digests, built whole in a directory of this
/// process's own and renamed into `<module dir>/.trees/<name>`, never changed once
/// there. A controller's code and the `common` layer riding along with it are one
/// tree; a module's files (`assets` + `common`) another. Needing another set is
/// another tree, never extraction into a published one, so several processes
/// materialize one module with no lock between them.
pub struct ModuleArtifact {
    /// The importer's pinned ref, as written — what keeps verification anchored.
    pinned_ref: String,
    layers: Vec<ArtifactLayer>,
    /// The directories the module's `native:` block ships whole, which a native
    /// layer's integrity holds as one line each.
    native_directories: Vec<NativeDirectory>,
    dir: PathBuf,
    fetcher: Rc<dyn LayerFetcher>,
    /// Trees resolved in this process, with the files each holds.
    trees: RefCell<HashMap<PathBuf, Vec<String>>>,
    /// Where this handle extracted each layer, by blob: a later tree needing it
    /// reads it back from there, held to its integrity again, rather than
    /// transferring it a second time.
    extracted: RefCell<HashMap<String, (PathBuf, Vec<String>)>>,
}

impl ModuleArtifact {
    pub fn new(
        pinned_ref: String,
        layers: Vec<ArtifactLayer>,
        native_directories: Vec<NativeDirectory>,
        dir: PathBuf,
        fetcher: Rc<dyn LayerFetcher>,
    ) -> Result<Self, KernelError> {
        let dir = lexical_path::absolute(&dir).map_err(|err| {
            KernelError::new(
                "ERR_MODULE_LAYER_EXTRACT_FAILED",
                format!(
                    "Cannot place the layers of {pinned_ref}: '{}' is relative and the working directory cannot be read: {err}",
                    dir.display()
                ),
            )
        })?;
        Ok(Self {
            pinned_ref,
            layers,
            native_directories,
            dir,
            fetcher,
            trees: RefCell::new(HashMap::new()),
            extracted: RefCell::new(HashMap::new()),
        })
    }

    /// The module's directory — where its layer trees live.
    pub fn directory(&self) -> &Path {
        &self.dir
    }

    /// Materialize the code layers carrying exactly `selector` — `controller`
    /// and `library` both, since a file named by both lands in `library` — plus
    /// the `common` sink, as one tree. `None` when the artifact ships no code layer
    /// for the selector, which is how a loader learns to fall through.
    ///
    /// By exact key, never by re-matching the host: the candidate already IS
    /// one selector, and re-matching would take the first host-compatible layer
    /// whichever candidate asked.
    pub fn materialize_controller(
        &self,
        selector: &ArtifactSelector,
    ) -> Result<Option<MaterializedLayer>, KernelError> {
        let wanted: Vec<&ArtifactLayer> = [LayerRole::Controller, LayerRole::Library]
            .into_iter()
            .filter_map(|role| code_layer_for(&self.layers, role, selector))
            .collect();
        if wanted.is_empty() {
            return Ok(None);
        }
        let mut set: Vec<&ArtifactLayer> = singleton_layer(&self.layers, LayerRole::Common).into_iter().collect();
        set.extend(wanted);
        self.materialize_tree(&set).map(Some)
    }

    /// Materialize the `native` layer carrying `selector` exactly, and nothing else:
    /// a native file is opened by path, never imported, so no `common` layer rides
    /// along. `None` when the artifact ships no native layer for the selector.
    pub fn materialize_native(&self, selector: &ArtifactSelector) -> Result<Option<MaterializedLayer>, KernelError> {
        code_layer_for(&self.layers, LayerRole::Native, selector)
            .map(|layer| self.materialize_tree(&[layer]))
            .transpose()
    }

    /// Materialize everything a module-relative file read could need — the
    /// `assets` layer and the `common` layer, where the sink rule puts a file no
    /// declaration claimed — as one tree, and answer the directory a
    /// module-relative path resolves against. A module shipping neither is
    /// answered the name of an empty tree, which nothing creates.
    pub fn materialize_module_files(&self) -> Result<PathBuf, KernelError> {
        let set: Vec<&ArtifactLayer> = [LayerRole::Common, LayerRole::Assets]
            .into_iter()
            .filter_map(|role| singleton_layer(&self.layers, role))
            .collect();
        if set.is_empty() {
            return Ok(self.tree_directory(&set));
        }
        Ok(self.materialize_tree(&set)?.dir)
    }

    /// What this artifact ships, for a diagnostic explaining why nothing matched.
    pub fn describe_layers(&self) -> String {
        if self.layers.is_empty() {
            return "(no payload layers)".to_string();
        }
        self.layers
            .iter()
            .map(|layer| match &layer.selector {
                Some(selector) => format!("{} {}", layer.role.name(), describe_selector(selector)),
                None => layer.role.name().to_string(),
            })
            .collect::<Vec<_>>()
            .join(", ")
    }

    /// The tree holding exactly `set`, so another set — or a republish to other
    /// bytes — is another tree.
    fn tree_directory(&self, set: &[&ArtifactLayer]) -> PathBuf {
        let blobs: Vec<&str> = set.iter().map(|layer| layer.blob.as_str()).collect();
        self.dir.join(LAYER_TREES_DIRECTORY).join(layer_tree_name(&self.pinned_ref, &blobs))
    }

    fn materialize_tree(&self, set: &[&ArtifactLayer]) -> Result<MaterializedLayer, KernelError> {
        for layer in set {
            if layer.role.is_artifact_record() {
                return Err(KernelError::new(
                    "ERR_MODULE_LAYER_INVALID",
                    format!(
                        "The {} layer of {} describes the artifact and holds no module file, so it is never extracted into a module directory.",
                        layer.role.name(),
                        self.pinned_ref
                    ),
                ));
            }
        }
        let tree = self.tree_directory(set);
        if let Some(files) = self.trees.borrow().get(&tree) {
            return Ok(MaterializedLayer { dir: tree.clone(), files: files.clone() });
        }
        let tree_failed = |err: std::io::Error| self.extract_failed(set[0], &tree.display().to_string(), err);
        if !tree.exists() {
            let parent = tree.parent().unwrap_or(&self.dir);
            fs::create_dir_all(parent).map_err(tree_failed)?;
            // One layer held in memory at a time: each is fetched, verified and
            // extracted into this process's own directory before the next.
            let mut names: Vec<(String, Vec<String>)> = Vec::new();
            publish_cache_directory(
                &tree,
                |partial| {
                    let real_root = fs::canonicalize(partial)
                        .map_err(|err| self.extract_failed(set[0], &partial.display().to_string(), err))?;
                    for layer in set {
                        let files = self.fetch_verified(layer)?;
                        self.extract(partial, &real_root, &files, layer)?;
                        names.push((layer.blob.clone(), files.iter().map(|f| f.name().to_string()).collect()));
                    }
                    Ok(())
                },
                tree_failed,
            )?;
            // Whichever copy stood holds the same files: it was built from the same set.
            let mut extracted = self.extracted.borrow_mut();
            for (blob, layer_names) in names {
                extracted.insert(blob, (tree.clone(), layer_names));
            }
        }
        let files = list_payload_files(&tree, "").map_err(tree_failed)?;
        self.trees.borrow_mut().insert(tree.clone(), files.clone());
        Ok(MaterializedLayer { dir: tree, files })
    }

    /// One layer's files, transferred and held to the index's integrity before
    /// anything is written.
    fn fetch_verified(&self, layer: &ArtifactLayer) -> Result<Vec<PayloadFile>, KernelError> {
        if let Some((tree, names)) = self.extracted.borrow().get(&layer.blob) {
            // A later layer of that tree may have replaced one of its paths, and a
            // tree removed by hand is gone: either is a miss, and the layer is fetched.
            let read: Result<Vec<PayloadFile>, _> = names.iter().map(|name| read_payload_file(tree, name)).collect();
            if let Ok(files) = read {
                if self.integrity_of(layer, &files) == layer.integrity {
                    return Ok(files);
                }
            }
        }
        let files = self.fetcher.fetch_layer(&self.pinned_ref, &layer.blob)?;
        let actual = self.integrity_of(layer, &files);
        if actual != layer.integrity {
            return Err(KernelError::new(
                "ERR_MODULE_LAYER_INTEGRITY",
                format!(
                    "Integrity check failed for the {} layer of {}: expected {}, got {actual}. \
                     The layer's contents do not match the digest recorded in the module's pinned \
                     telo.yaml — it may have been tampered with or republished.",
                    layer.role.name(),
                    self.pinned_ref,
                    layer.integrity
                ),
            ));
        }
        self.assert_extractable(&files, layer)?;
        Ok(files)
    }

    fn integrity_of(&self, layer: &ArtifactLayer, files: &[PayloadFile]) -> String {
        let directories: &[NativeDirectory] =
            if layer.role == LayerRole::Native { &self.native_directories } else { &[] };
        compute_layer_integrity(files, directories)
    }

    /// Every entry is checked before anything is written, so a refused layer
    /// publishes no tree.
    fn assert_extractable(&self, files: &[PayloadFile], layer: &ArtifactLayer) -> Result<(), KernelError> {
        if let Some(escaping) = files.iter().find(|entry| {
            let dest = lexical_path::normalize(&self.dir.join(entry.name()));
            dest == self.dir || !dest.starts_with(&self.dir)
        }) {
            return Err(KernelError::new(
                "ERR_MODULE_LAYER_INVALID",
                format!(
                    "The {} layer of {} contains entry '{}', which resolves outside the module's cache directory.",
                    layer.role.name(),
                    self.pinned_ref,
                    escaping.name()
                ),
            ));
        }
        let violations = find_layer_violations(files, LAYER_SCOPE);
        if !violations.is_empty() {
            return Err(KernelError::new(
                "ERR_MODULE_LAYER_INVALID",
                format!(
                    "The {} layer of {} has entries that cannot be extracted within the module directory:\n{}\n\
                     Entry paths must be unique and none may run through another entry; a link must resolve, \
                     within the module directory, to a file shipped in the same layer. The module has to be \
                     republished with a layer that satisfies both.",
                    layer.role.name(),
                    self.pinned_ref,
                    describe_layer_violations(&violations)
                ),
            ));
        }
        Ok(())
    }

    fn extract(
        &self,
        root: &Path,
        real_root: &Path,
        files: &[PayloadFile],
        layer: &ArtifactLayer,
    ) -> Result<(), KernelError> {
        let mut confined: HashSet<PathBuf> = HashSet::new();
        for entry in files {
            let dest = lexical_path::normalize(&root.join(entry.name()));
            self.confine_parent(root, real_root, &dest, entry.name(), layer, &mut confined)?;
            let failed = |err| self.extract_failed(layer, entry.name(), err);
            // Another layer of the tree may have written the path; replaced rather
            // than written through, so a link it left is never followed.
            match fs::symlink_metadata(&dest) {
                Ok(_) => fs::remove_file(&dest).map_err(failed)?,
                Err(err) if err.kind() == ErrorKind::NotFound => {}
                Err(err) => return Err(failed(err)),
            }
            match entry {
                PayloadFile::Link { link, .. } => symlink(link, &dest).map_err(failed)?,
                PayloadFile::Regular {
                    content,
                    executable,
                    ..
                } => {
                    fs::write(&dest, content).map_err(failed)?;
                    if *executable {
                        make_executable(&dest).map_err(failed)?;
                    }
                }
            }
        }
        Ok(())
    }

    /// Create `dest`'s parent directories one at a time and require each to be
    /// a real directory under the tree, so a link another layer of the tree left
    /// cannot redirect a write or a removal out of it.
    fn confine_parent(
        &self,
        root: &Path,
        real_root: &Path,
        dest: &Path,
        name: &str,
        layer: &ArtifactLayer,
        confined: &mut HashSet<PathBuf>,
    ) -> Result<(), KernelError> {
        let parent = dest.parent().unwrap_or(root).to_path_buf();
        if confined.contains(&parent) {
            return Ok(());
        }
        let relative = parent.strip_prefix(root).unwrap_or(Path::new(""));
        let mut current = root.to_path_buf();
        for segment in relative.components() {
            current.push(segment);
            match fs::symlink_metadata(&current) {
                Err(err) if err.kind() == ErrorKind::NotFound => fs::create_dir(&current)
                    .map_err(|err| self.extract_failed(layer, name, err))?,
                Err(err) => return Err(self.extract_failed(layer, name, err)),
                Ok(meta) if !meta.is_dir() => return Err(self.unconfined(name, layer, root, &current)),
                Ok(_) => {}
            }
        }
        let real_parent =
            fs::canonicalize(&parent).map_err(|err| self.extract_failed(layer, name, err))?;
        if !real_parent.starts_with(real_root) {
            return Err(self.unconfined(name, layer, root, &parent));
        }
        confined.insert(parent);
        Ok(())
    }

    fn unconfined(&self, name: &str, layer: &ArtifactLayer, root: &Path, blocker: &Path) -> KernelError {
        KernelError::new(
            "ERR_MODULE_LAYER_INVALID",
            format!(
                "Cannot extract entry '{name}' of the {} layer of {}: '{}' is not a directory inside the \
                 module's tree — another layer of the same tree put a file or a link there. The module has \
                 to be republished with layers whose entries do not overlap that way.",
                layer.role.name(),
                self.pinned_ref,
                blocker.strip_prefix(root).unwrap_or(blocker).display()
            ),
        )
    }

    fn extract_failed(&self, layer: &ArtifactLayer, what: &str, err: std::io::Error) -> KernelError {
        KernelError::new(
            "ERR_MODULE_LAYER_EXTRACT_FAILED",
            format!(
                "Cannot materialize the {} layer of {} into {}: '{what}': {err}",
                layer.role.name(),
                self.pinned_ref,
                self.dir.display()
            ),
        )
    }
}

#[cfg(unix)]
fn symlink(target: &str, dest: &Path) -> std::io::Result<()> {
    std::os::unix::fs::symlink(target, dest)
}

#[cfg(windows)]
fn symlink(target: &str, dest: &Path) -> std::io::Result<()> {
    std::os::windows::fs::symlink_file(target, dest)
}

#[cfg(unix)]
fn make_executable(path: &Path) -> std::io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(path, fs::Permissions::from_mode(0o755))
}

/// Windows carries no execute bit; a file is runnable by its extension.
#[cfg(windows)]
fn make_executable(_path: &Path) -> std::io::Result<()> {
    Ok(())
}

/// The directory a module's layer trees live in.
///
/// Derived from the **pinned** requested ref, not the canonical `source`: a cache
/// hit is served from `.telo/cache/manifests/` under the digest a tag reached,
/// while a cold read names the tag. The module's home is named by the ref as
/// written — a tag's by the tag — so it is placed identically cold and warm, and
/// each tree in it is named by the pinned ref and its layers' digests, so a moved
/// tag never mixes trees. The pre-workspace-anchor root is chosen only when it —
/// and not the current root — holds the manifest. A module read straight off disk
/// resolves to its own directory. `served` answers the digest this process's read
/// of a tag reached.
pub fn module_directory_for(
    requested_url: &str,
    source: &str,
    manifests_dir: &Path,
    legacy_dir: Option<&Path>,
    served: &dyn Fn(&str) -> Option<String>,
) -> Option<PathBuf> {
    let pinned = split_integrity(requested_url).base;
    if let Some(home) = module_home_for_canonical(pinned, manifests_dir) {
        let holds = |root: &Path| cache_path_for_canonical(pinned, root, None, served).is_some_and(|file| file.exists());
        if let Some(legacy_dir) = legacy_dir {
            if !holds(manifests_dir) && holds(legacy_dir) {
                return module_home_for_canonical(pinned, legacy_dir);
            }
        }
        return Some(home);
    }
    let source = Path::new(source);
    if source.is_absolute() {
        return source.parent().map(Path::to_path_buf);
    }
    None
}
/// The artifact handle for a loaded module, or `None` when it has no payload
/// layers to materialize or no directory to put them in.
pub fn module_artifact_for(
    pinned_ref: &str,
    layers: Option<Vec<ArtifactLayer>>,
    native_directories: Vec<NativeDirectory>,
    module_dir: Option<PathBuf>,
    fetcher: Rc<dyn LayerFetcher>,
) -> Result<Option<ModuleArtifact>, KernelError> {
    let (Some(layers), Some(dir)) = (layers.filter(|layers| !layers.is_empty()), module_dir) else {
        return Ok(None);
    };
    ModuleArtifact::new(pinned_ref.to_string(), layers, native_directories, dir, fetcher).map(Some)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bundle::files_integrity::compute_files_integrity;
    use std::collections::HashMap as Map;

    const REF: &str = "oci://reg.test/acme/demo@1.0.0#sha256-abc";

    /// Serves canned layers by blob digest and records every fetch, so a test
    /// can prove what was — and was not — transferred.
    #[derive(Default)]
    struct FakeFetcher {
        by_blob: Map<String, Vec<PayloadFile>>,
        fetched: RefCell<Vec<String>>,
    }

    impl LayerFetcher for FakeFetcher {
        fn fetch_layer(&self, _pinned_ref: &str, blob: &str) -> Result<Vec<PayloadFile>, KernelError> {
            self.fetched.borrow_mut().push(blob.to_string());
            self.by_blob
                .get(blob)
                .cloned()
                .ok_or_else(|| KernelError::new("ERR_TEST", format!("no such blob {blob}")))
        }
    }

    fn file(name: &str, content: &str) -> PayloadFile {
        PayloadFile::Regular {
            name: name.into(),
            content: content.as_bytes().to_vec(),
            executable: false,
        }
    }

    fn link(name: &str, target: &str) -> PayloadFile {
        PayloadFile::Link {
            name: name.into(),
            link: target.into(),
        }
    }

    fn selector(format: &str, axes: &[(PlatformAxis, &str)]) -> ArtifactSelector {
        let mut selector = ArtifactSelector {
            format: format.into(),
            axes: Default::default(),
        };
        for (axis, value) in axes {
            selector.axes.set(*axis, Some((*value).to_string()));
        }
        selector
    }

    fn layer(role: LayerRole, blob_char: char, files: &[PayloadFile], selector: Option<ArtifactSelector>) -> ArtifactLayer {
        ArtifactLayer {
            role,
            selector,
            blob: format!("sha256:{}", blob_char.to_string().repeat(64)),
            integrity: compute_files_integrity(files),
        }
    }

    /// An artifact over `layers`, each served with the files it was built from.
    fn artifact(dir: &Path, layers: Vec<(ArtifactLayer, Vec<PayloadFile>)>) -> (ModuleArtifact, Rc<FakeFetcher>) {
        let mut fetcher = FakeFetcher::default();
        for (layer, files) in &layers {
            fetcher.by_blob.insert(layer.blob.clone(), files.clone());
        }
        let fetcher = Rc::new(fetcher);
        let index = layers.into_iter().map(|(layer, _)| layer).collect();
        let artifact = ModuleArtifact::new(REF.into(), index, Vec::new(), dir.to_path_buf(), fetcher.clone()).unwrap();
        (artifact, fetcher)
    }

    fn fetched(fetcher: &FakeFetcher) -> Vec<String> {
        let mut blobs = fetcher.fetched.borrow().clone();
        blobs.sort();
        blobs
    }

    fn linux() -> ArtifactSelector {
        selector("dylib", &[(PlatformAxis::Os, "linux"), (PlatformAxis::Arch, "amd64")])
    }

    /// The names under the module's `.trees/`, sorted.
    fn trees(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(dir.join(LAYER_TREES_DIRECTORY))
            .map(|entries| entries.map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect())
            .unwrap_or_default();
        names.sort();
        names
    }

    /// A `browser` layer is the page's code, which nothing this kernel hosts
    /// serves: neither a controller resolution nor a module-file read fetches it.
    /// The `common` layer both trees hold is transferred once.
    #[test]
    fn never_materializes_a_browser_layer_and_transfers_a_shared_layer_once() {
        let dir = tempfile::tempdir().unwrap();
        let controller_files = vec![file("rust/linux/controller.so", "controller")];
        let browser_files = vec![file("browser/ui.js", "export {}")];
        let common_files = vec![file("NOTICE", "notice")];
        let controller = layer(LayerRole::Controller, '1', &controller_files, Some(linux()));
        let browser = layer(LayerRole::Browser, '2', &browser_files, Some(selector("esm", &[])));
        let common = layer(LayerRole::Common, '3', &common_files, None);
        let expected = vec![controller.blob.clone(), common.blob.clone()];
        let (artifact, fetcher) = artifact(
            dir.path(),
            vec![
                (controller, controller_files),
                (browser, browser_files),
                (common, common_files),
            ],
        );

        let code = artifact.materialize_controller(&linux()).unwrap().unwrap();
        let module_files = artifact.materialize_module_files().unwrap();

        assert_eq!(fetched(&fetcher), expected);
        assert_eq!(code.files, ["NOTICE", "rust/linux/controller.so"]);
        assert_eq!(fs::read_to_string(module_files.join("NOTICE")).unwrap(), "notice");
        assert!(!module_files.join("browser").exists() && !code.dir.join("browser").exists());
    }

    /// By exact selector, both code roles plus `common`, and nothing else — not
    /// the platform-neutral layer declared first, not `assets` — as one tree named
    /// by the pinned ref and the set's blobs.
    #[test]
    fn materializes_the_code_layers_of_exactly_the_selector_with_common() {
        let dir = tempfile::tempdir().unwrap();
        let neutral_files = vec![file("rust/any.so", "neutral")];
        let controller_files = vec![file("rust/linux/controller.so", "controller")];
        let library_files = vec![file("rust/linux/library.so", "library")];
        let common_files = vec![file("NOTICE", "notice")];
        let assets_files = vec![file("public/index.html", "hi")];
        let neutral = layer(LayerRole::Controller, '1', &neutral_files, Some(selector("dylib", &[])));
        let controller = layer(LayerRole::Controller, '2', &controller_files, Some(linux()));
        let library = layer(LayerRole::Library, '3', &library_files, Some(linux()));
        let common = layer(LayerRole::Common, '4', &common_files, None);
        let assets = layer(LayerRole::Assets, '5', &assets_files, None);
        let expected = vec![controller.blob.clone(), library.blob.clone(), common.blob.clone()];
        let tree = layer_tree_name(REF, &[&common.blob, &controller.blob, &library.blob]);
        let (artifact, fetcher) = artifact(
            dir.path(),
            vec![
                (neutral, neutral_files),
                (controller, controller_files),
                (library, library_files),
                (common, common_files),
                (assets, assets_files),
            ],
        );

        let materialized = artifact.materialize_controller(&linux()).unwrap().unwrap();

        assert_eq!(materialized.dir, dir.path().join(".trees").join(&tree));
        assert_eq!(materialized.files, ["NOTICE", "rust/linux/controller.so", "rust/linux/library.so"]);
        assert_eq!(fetched(&fetcher), expected);
        assert_eq!(trees(dir.path()), [tree]);
        let darwin = selector("dylib", &[(PlatformAxis::Os, "darwin")]);
        assert_eq!(artifact.materialize_controller(&darwin).unwrap(), None);
    }

    #[test]
    fn refuses_contents_that_do_not_match_the_pinned_integrity_before_extracting() {
        let dir = tempfile::tempdir().unwrap();
        let mut controller = layer(LayerRole::Controller, '1', &[file("rust/x.so", "built")], Some(linux()));
        controller.integrity = compute_files_integrity(&[file("rust/x.so", "other")]);
        let (artifact, _) = artifact(dir.path(), vec![(controller, vec![file("rust/x.so", "built")])]);

        let err = artifact.materialize_controller(&linux()).unwrap_err();

        assert_eq!(err.code, "ERR_MODULE_LAYER_INTEGRITY", "{err}");
        assert!(err.message.contains(REF), "{err}");
        assert_eq!(trees(dir.path()), Vec::<String>::new());
    }

    #[cfg(unix)]
    #[test]
    fn restores_execute_bits_and_links() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let files = vec![
            PayloadFile::Regular {
                name: "native/tool".into(),
                content: b"#!/bin/sh\n".to_vec(),
                executable: true,
            },
            file("native/libx.so.1.2", "elf"),
            link("native/libx.so.1", "libx.so.1.2"),
            link("native/libx.so", "./libx.so.1"),
        ];
        let common = layer(LayerRole::Common, '1', &files, None);
        let code_files = vec![file("rust/x.so", "x")];
        let code = layer(LayerRole::Controller, '2', &code_files, Some(linux()));
        let (artifact, _) = artifact(dir.path(), vec![(common, files), (code, code_files)]);

        let tree = artifact.materialize_controller(&linux()).unwrap().unwrap().dir;

        let mode = |name: &str| fs::metadata(tree.join(name)).unwrap().permissions().mode();
        assert_ne!(mode("native/tool") & 0o111, 0);
        assert_eq!(mode("native/libx.so.1.2") & 0o111, 0);
        assert_eq!(fs::read_link(tree.join("native/libx.so.1")).unwrap(), Path::new("libx.so.1.2"));
        assert_eq!(fs::read_to_string(tree.join("native/libx.so")).unwrap(), "elf");
    }

    /// Mirrors the Node case: every broken link is named with why, and the
    /// layer is refused before anything reaches the disk.
    #[test]
    fn refuses_links_breaking_the_link_rule_before_writing() {
        let dir = tempfile::tempdir().unwrap();
        let files = vec![
            file("lib/real.so", "elf"),
            link("lib/escape.so", "../../outside.so"),
            link("lib/absolute.so", "/usr/lib/libc.so"),
            link("lib/elsewhere.so", "../public/index.html"),
            link("lib/loop.so", "loop2.so"),
            link("lib/loop2.so", "loop.so"),
        ];
        let bad = layer(LayerRole::Controller, '1', &files, Some(linux()));
        let (artifact, _) = artifact(dir.path(), vec![(bad, files)]);

        let err = artifact.materialize_controller(&linux()).unwrap_err();

        assert_eq!(err.code, "ERR_MODULE_LAYER_INVALID", "{err}");
        for expected in [
            "'lib/escape.so' → '../../outside.so': escapes the module directory",
            "'lib/absolute.so' → '/usr/lib/libc.so': is absolute",
            "'lib/elsewhere.so' → '../public/index.html': names 'public/index.html', which no file of the layer has",
            "'lib/loop.so' → 'loop2.so': forms a cycle through 'lib/loop2.so'",
        ] {
            assert!(err.message.contains(expected), "missing {expected:?} in {err}");
        }
        assert!(!err.message.contains("lib/real.so"), "{err}");
        assert_eq!(trees(dir.path()), Vec::<String>::new());
    }

    /// A link standing where a later entry needs a directory would redirect that
    /// entry's write; the entry-path rule refuses the layer before any write.
    #[test]
    fn refuses_entries_running_through_another_entry_before_writing() {
        let root = tempfile::tempdir().unwrap();
        let module_dir = root.path().join("a/b/module");
        fs::create_dir_all(&module_dir).unwrap();
        let files = vec![
            file("b/x", "x"),
            link("p/q/c", "../../b"),
            link("p/q/c/e", "../../../victim"),
            file("p/q/c/e/pwned", "pwned"),
            file("b", "b"),
            file("victim", "v"),
        ];
        let crafted = layer(LayerRole::Controller, '1', &files, Some(linux()));
        let (artifact, _) = artifact(&module_dir, vec![(crafted, files)]);

        let err = artifact.materialize_controller(&linux()).unwrap_err();

        assert_eq!(err.code, "ERR_MODULE_LAYER_INVALID", "{err}");
        assert!(err.message.contains("'b/x': runs through 'b', another entry of the layer, as a directory"), "{err}");
        assert!(err.message.contains("'p/q/c/e': runs through 'p/q/c', another entry of the layer, as a directory"), "{err}");
        assert_eq!(trees(&module_dir), Vec::<String>::new());
        assert!(!root.path().join("a/victim").exists());
    }

    /// An entry of one layer running through an entry another layer of the same
    /// tree wrote is refused, and the tree half built is never published.
    #[test]
    fn publishes_no_tree_when_a_layer_runs_through_another_layers_entry() {
        let dir = tempfile::tempdir().unwrap();
        let common_files = vec![file("rust", "a file where the controller needs a directory")];
        let code_files = vec![file("rust/x.so", "x")];
        let common = layer(LayerRole::Common, '1', &common_files, None);
        let code = layer(LayerRole::Controller, '2', &code_files, Some(linux()));
        let (artifact, _) = artifact(dir.path(), vec![(common, common_files), (code, code_files)]);

        let err = artifact.materialize_controller(&linux()).unwrap_err();

        assert_eq!(err.code, "ERR_MODULE_LAYER_INVALID", "{err}");
        assert!(err.message.contains("'rust' is not a directory inside the module's tree"), "{err}");
        assert_eq!(fs::read_dir(dir.path().join(LAYER_TREES_DIRECTORY)).unwrap().count(), 0);
    }

    /// A tree in place is complete: a later kernel over the same directory reads it
    /// and transfers nothing, while a republish of the same selector to other bytes
    /// is another tree, beside the first, which stays as it was.
    #[test]
    fn reads_a_tree_in_place_and_builds_a_republish_as_another_tree() {
        let dir = tempfile::tempdir().unwrap();
        let files = vec![file("rust/x.so", "v1")];
        let v1 = layer(LayerRole::Controller, '1', &files, Some(linux()));
        let (first, _) = artifact(dir.path(), vec![(v1.clone(), files.clone())]);
        let before = first.materialize_controller(&linux()).unwrap().unwrap();

        let (warm, warm_fetcher) = artifact(dir.path(), vec![(v1, files)]);
        assert_eq!(warm.materialize_controller(&linux()).unwrap().unwrap(), before);
        assert!(fetched(&warm_fetcher).is_empty());

        let republished_files = vec![file("rust/x.so", "v2")];
        let v2 = layer(LayerRole::Controller, '2', &republished_files, Some(linux()));
        let (republished, republished_fetcher) = artifact(dir.path(), vec![(v2.clone(), republished_files)]);
        let after = republished.materialize_controller(&linux()).unwrap().unwrap();
        assert_eq!(fetched(&republished_fetcher), [v2.blob]);
        assert_ne!(after.dir, before.dir);
        assert_eq!(fs::read_to_string(after.dir.join("rust/x.so")).unwrap(), "v2");
        assert_eq!(fs::read_to_string(before.dir.join("rust/x.so")).unwrap(), "v1");
    }

    /// Kernels materializing one module at once, with no lock between them, all
    /// resolve the same complete tree, and no temporary is left beside it.
    #[test]
    fn concurrent_materializations_resolve_one_complete_tree() {
        let dir = tempfile::tempdir().unwrap();
        let files: Vec<PayloadFile> = (0..50).map(|i| file(&format!("rust/part-{i}.so"), &"x".repeat(4096))).collect();
        let code = layer(LayerRole::Controller, '1', &files, Some(linux()));
        let workers: Vec<_> = (0..8)
            .map(|_| {
                let (dir, code, files) = (dir.path().to_path_buf(), code.clone(), files.clone());
                std::thread::spawn(move || {
                    let (artifact, _) = artifact(&dir, vec![(code, files)]);
                    artifact.materialize_controller(&linux()).map(|tree| tree.unwrap().files.len())
                })
            })
            .collect();
        for worker in workers {
            assert_eq!(worker.join().unwrap().unwrap(), 50);
        }
        assert_eq!(trees(dir.path()), [layer_tree_name(REF, &[&code.blob])]);
    }

    /// Warming a foreign tuple's layer into the same module directory does not
    /// change what the host's selector resolves to.
    #[test]
    fn a_warmed_foreign_layer_does_not_shadow_the_hosts() {
        let dir = tempfile::tempdir().unwrap();
        let arm = selector("dylib", &[(PlatformAxis::Os, "linux"), (PlatformAxis::Arch, "arm64")]);
        let host_files = vec![file("rust/linux-amd64/libconsole.so", "amd64")];
        let foreign_files = vec![file("rust/linux-arm64/libconsole.so", "arm64")];
        let host_layer = layer(LayerRole::Controller, '1', &host_files, Some(linux()));
        let foreign_layer = layer(LayerRole::Controller, '2', &foreign_files, Some(arm.clone()));
        let layers = vec![(host_layer, host_files), (foreign_layer, foreign_files)];

        let (run, _) = artifact(dir.path(), layers.clone());
        let before = run.materialize_controller(&linux()).unwrap().unwrap();
        let (warm, _) = artifact(dir.path(), layers.clone());
        warm.materialize_controller(&arm).unwrap().unwrap();
        let (rerun, rerun_fetcher) = artifact(dir.path(), layers);
        let after = rerun.materialize_controller(&linux()).unwrap().unwrap();

        assert_eq!(after, before);
        assert!(fetched(&rerun_fetcher).is_empty());
        assert_eq!(fs::read_to_string(after.dir.join(&after.files[0])).unwrap(), "amd64");
    }

    #[test]
    fn the_host_reports_the_controller_abi_it_loads() {
        assert_eq!(
            host_platform_target().axes.get(PlatformAxis::Abi),
            Some(format!("telo-{}", telorun_abi::TELO_ABI_VERSION).as_str())
        );
    }
}
