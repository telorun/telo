//! A module's native files, resolved for this host. Mirrors the native half of
//! `../../nodejs/src/module-file-resolution.ts`; a module-relative file is
//! `resolve_include_sentinels.rs`'s, which alone reads one here. No controller this
//! kernel hosts asks for a native file, so `!native-path` is the one consumer and no
//! linker failure is described.

use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use telo_analyzer::artifact_selector::{describe_selector, selector_matches, PlatformAxis, PlatformTarget};
use telo_analyzer::native_entries::{NativeEntries, NativeEntry};
use telo_analyzer::source_entries::ModuleSources;
use telo_templating::NativePathTarget;

use crate::bundle::module_artifact::{ModuleArtifacts, ModuleFiles};
use crate::bundle::source_staging::{ensure_staged_entry, EnsuredEntryState};
use crate::bundle::staged_directory::directory_problem;
use crate::error::KernelError;
use crate::lexical_path;

const UNAVAILABLE: &str = "ERR_NATIVE_FILE_UNAVAILABLE";

/// Where a `native:` entry is on disk, and the entry it was chosen as.
#[derive(Clone, Debug)]
pub struct ResolvedNativeEntry {
    pub path: PathBuf,
    pub entry: NativeEntry,
}

/// The directory holding the `telo.yaml` at `module_source`.
pub(crate) fn module_root(module_source: &str) -> PathBuf {
    let path = module_source.strip_prefix("file://").unwrap_or(module_source);
    Path::new(path)
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_else(|| PathBuf::from("."))
}

/// Resolve a native file by its logical name against the module that declares it.
///
/// The first `native:` entry of that name, in declaration order, whose selector
/// matches `host` wins (spec §2.4). From a published artifact, that entry's `native`
/// layer alone is materialized, verified before extraction. From a source checkout
/// the file is read where the entry names it: staged on first use and verified
/// against its pin when a `sources:` entry stages it, read as it is when none does.
/// An `entry: directory` answers the directory itself, whole on disk by then.
pub fn resolve_native_entry(
    name: &str,
    source: &str,
    native: &NativeEntries,
    sources: &ModuleSources,
    files: &ModuleFiles,
    host: &PlatformTarget,
) -> Result<ResolvedNativeEntry, KernelError> {
    let unavailable = |cause: String| {
        KernelError::new(
            UNAVAILABLE,
            format!("Cannot resolve native file '{name}' of module '{source}': {cause}{}", unreadable_entries(native)),
        )
    };
    let named: Vec<&NativeEntry> = native.entries.iter().filter(|entry| entry.name == name).collect();
    if named.is_empty() {
        let mut declared: Vec<&str> = Vec::new();
        for entry in &native.entries {
            if !declared.contains(&entry.name.as_str()) {
                declared.push(&entry.name);
            }
        }
        return Err(unavailable(if declared.is_empty() {
            "the module declares no native files.".to_string()
        } else {
            let names: Vec<String> = declared.iter().map(|name| format!("'{name}'")).collect();
            format!("the module declares no native file of that name (it declares {}).", names.join(", "))
        }));
    }
    let Some(entry) = named.iter().copied().find(|candidate| selector_matches(&candidate.selector, host)) else {
        let shipped: Vec<String> = named.iter().map(|candidate| describe_selector(&candidate.selector)).collect();
        return Err(unavailable(format!(
            "no entry matches this host ({}). The module ships it for: {}. A host outside that set needs a \
             release of the module that ships a native layer for it.",
            describe_host(host),
            shipped.join("; ")
        )));
    };

    let dir = match files {
        ModuleFiles::Artifact(artifact) => {
            let layer = artifact.materialize_native(&entry.selector)?;
            let beneath = format!("{}/", entry.path);
            let shipped = |file: &String| if entry.directory { file.starts_with(&beneath) } else { *file == entry.path };
            match layer {
                Some(layer) if layer.files.iter().any(shipped) => layer.dir,
                layer => {
                    let absent = match layer {
                        Some(_) => format!("has no '{}' in its native layer for that selector", entry.path),
                        None => "ships no native layer for that selector".to_string(),
                    };
                    return Err(unavailable(format!(
                        "{} for {} matches this host, but the module's artifact {absent} — the module has to be \
                         republished.",
                        entry.origin,
                        describe_selector(&entry.selector)
                    )));
                }
            }
        }
        ModuleFiles::Unlocatable => {
            return Err(unavailable(
                "the module's artifact carries no layer index, so its native files cannot be located. It was \
                 published by an older Telo that wrote a single-blob artifact — republish the module, or import it \
                 from a local path during development."
                    .to_string(),
            ))
        }
        ModuleFiles::OnDisk => {
            let dir = module_root(source);
            assert_source_checkout_entry(&dir, entry, sources, &unavailable)?;
            dir
        }
    };
    let path = lexical_path::absolute(&dir.join(&entry.path))
        .map_err(|err| unavailable(format!("'{}' has no absolute form ({err}).", entry.path)))?;
    Ok(ResolvedNativeEntry { path, entry: entry.clone() })
}

/// The absolute path a `!native-path` of the module at `source` names: the entry
/// itself, or `target.path` inside a directory entry. What it names is held to be
/// there and to be the entry's own — a link leading out of the entry is refused,
/// since a path is confined as text and a link is followed by whoever opens it.
pub fn resolve_native_path_target(
    target: &NativePathTarget,
    source: &str,
    modules: &ModuleArtifacts,
) -> Result<PathBuf, KernelError> {
    let resolved = modules.native_entry(source, &target.name)?;
    let (root, entry) = (&resolved.path, &resolved.entry);
    let Some(inside) = &target.path else { return Ok(root.clone()) };
    let unavailable = |cause: String| {
        KernelError::new(
            UNAVAILABLE,
            format!("Cannot resolve native path '{}/{inside}' of module '{source}': {cause}", target.name),
        )
    };
    let selector = describe_selector(&entry.selector);
    if !entry.directory {
        return Err(unavailable(format!("{} for {selector} is one file, so nothing lies inside it.", entry.origin)));
    }
    let absolute = lexical_path::normalize(&root.join(inside));
    let unreadable = |path: &Path, err: std::io::Error| unavailable(format!("'{}' could not be read ({err}).", path.display()));
    let real = match fs::canonicalize(&absolute) {
        Ok(real) => real,
        Err(err) if leads_nowhere(&err) => {
            return Err(unavailable(format!(
                "{} for {selector} holds nothing at '{inside}'. The path is relative to the entry's own directory, '{}'.",
                entry.origin, entry.path
            )))
        }
        Err(err) => return Err(unreadable(&absolute, err)),
    };
    let real_root = fs::canonicalize(root).map_err(|err| unreadable(root, err))?;
    if !real.starts_with(&real_root) {
        return Err(unavailable(format!(
            "'{inside}' leads outside {} through a symbolic link, to '{}'.",
            entry.origin,
            real.display()
        )));
    }
    Ok(absolute)
}

fn assert_source_checkout_entry(
    dir: &Path,
    entry: &NativeEntry,
    sources: &ModuleSources,
    unavailable: &impl Fn(String) -> KernelError,
) -> Result<(), KernelError> {
    let (path, origin) = (&entry.path, &entry.origin);
    for source in &sources.sources {
        let Some(staged) = source.entries.iter().find(|candidate| candidate.path() == path) else { continue };
        let by = format!("'{path}' ({origin}) is staged by source '{}'", source.name);
        return match ensure_staged_entry(dir, source, staged) {
            Ok(EnsuredEntryState::Match) => Ok(()),
            Ok(EnsuredEntryState::Unpinned) => Err(unavailable(format!(
                "{by}, which carries no pin to verify it against — run `telo release stage --pin`."
            ))),
            Err(err) => Err(unavailable(format!(
                "{by}, {}",
                err.describe(if entry.directory { "directory" } else { "file" })
            ))),
        };
    }
    // No readable source stages it. A block that could not be read might be the one
    // that does, so the file is not read unverified.
    if !sources.problems.is_empty() {
        let problems: Vec<String> = sources.problems.iter().map(|problem| format!("  {}", problem.message)).collect();
        return Err(unavailable(format!(
            "the module's sources: block cannot be read, so whether '{path}' is staged — and what it must hash to — \
             is unknown:\n{}\nRun `telo check` on the module.",
            problems.join("\n")
        )));
    }
    let abs = dir.join(path);
    let unreadable = |err: std::io::Error| unavailable(format!("'{path}' ({origin}) could not be read ({err})."));
    let metadata = match fs::symlink_metadata(&abs) {
        Ok(metadata) => Some(metadata),
        Err(err) if leads_nowhere(&err) => None,
        Err(err) => return Err(unreadable(err)),
    };
    if entry.directory {
        if !metadata.is_some_and(|metadata| metadata.is_dir()) {
            return Err(unavailable(format!(
                "'{path}' ({origin}) is not a directory on disk, and no sources: entry stages it. Check the directory \
                 in, or declare the archive it comes from under sources: and pin it with `telo release stage --pin`."
            )));
        }
        return match directory_problem(&abs).map_err(unreadable)? {
            Some(problem) => {
                Err(unavailable(format!("the directory '{path}' ({origin}) cannot ship as it is:\n{problem}")))
            }
            None => Ok(()),
        };
    }
    if metadata.as_ref().is_some_and(|metadata| metadata.file_type().is_symlink()) {
        // A checked-in link is read only where publish would ship it: inside the
        // module, ending at a regular file.
        let refuse = |leads: String| {
            Err(unavailable(format!(
                "'{path}' ({origin}) is a symbolic link that {leads}. A native file ships inside its module — point \
                 the link at a file in the module, or declare it as a sources: link entry."
            )))
        };
        let real = match fs::canonicalize(&abs) {
            Ok(real) => real,
            Err(err) if leads_nowhere(&err) => return refuse("leads to no file".to_string()),
            Err(err) => return Err(unreadable(err)),
        };
        let root = fs::canonicalize(dir).map_err(unreadable)?;
        let Ok(relative) = real.strip_prefix(&root) else {
            return refuse(format!("leads outside the module directory, to '{}'", real.display()));
        };
        if !fs::metadata(&real).map_err(unreadable)?.is_file() {
            return Err(unavailable(format!(
                "'{path}' ({origin}) is a symbolic link to '{}', which is not a file.",
                relative.display()
            )));
        }
        return Ok(());
    }
    if !metadata.is_some_and(|metadata| metadata.is_file()) {
        return Err(unavailable(format!(
            "'{path}' ({origin}) is not a file on disk, and no sources: entry stages it. Check the file in, or declare \
             the archive it comes from under sources: and pin it with `telo release stage --pin`."
        )));
    }
    Ok(())
}

/// Whether a path names nothing: absent, through a file, or a loop of links.
fn leads_nowhere(err: &std::io::Error) -> bool {
    #[cfg(unix)]
    {
        // ELOOP; `ErrorKind::FilesystemLoop` is unstable.
        let too_many_links = if cfg!(target_os = "linux") { 40 } else { 62 };
        if err.raw_os_error() == Some(too_many_links) {
            return true;
        }
    }
    matches!(err.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory)
}

/// `os=linux, arch=amd64, libc=gnu, abi=undetermined` — every axis, an absent one named.
fn describe_host(host: &PlatformTarget) -> String {
    let axes: Vec<String> = PlatformAxis::ALL
        .into_iter()
        .map(|axis| format!("{}={}", axis.name(), host.axes.get(axis).unwrap_or("undetermined")))
        .collect();
    axes.join(", ")
}

fn unreadable_entries(native: &NativeEntries) -> String {
    if native.problems.is_empty() {
        return String::new();
    }
    let problems: Vec<String> = native.problems.iter().map(|problem| format!("  {}", problem.message)).collect();
    format!(
        "\nThe module's native: block also has entries that cannot be read, which resolution skipped:\n{}",
        problems.join("\n")
    )
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;
    use std::rc::Rc;

    use serde_json::{json, Value};
    use telo_analyzer::artifact_layer_index::ArtifactLayer;
    use telo_analyzer::artifact_selector::LayerRole;
    use telo_analyzer::native_entries::{native_directories_of, read_native_entries};
    use telo_templating::parse_native_path;

    use super::*;
    use crate::bundle::files_integrity::{compute_layer_integrity, PayloadFile};
    use crate::bundle::module_artifact::{host_platform_target, LayerFetcher, ModuleArtifact};

    fn axis(axis: PlatformAxis) -> &'static str {
        host_platform_target().axes.get(axis).expect("this host's axis")
    }

    /// An owner document whose `tool` is a directory for `os` and whose `addon` is a file.
    fn owner(os: &str) -> Value {
        let arch = axis(PlatformAxis::Arch);
        json!({ "native": [
            { "name": "tool", "format": "program", "os": os, "arch": arch, "entry": "directory", "path": "./native/tool" },
            { "name": "addon", "format": "napi", "os": axis(PlatformAxis::Os), "arch": arch, "path": "./native/addon.node" },
        ] })
    }

    fn checkout(os: &str) -> (tempfile::TempDir, String, ModuleArtifacts) {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir_all(dir.path().join("native/tool/bin")).unwrap();
        fs::write(dir.path().join("native/tool/bin/run"), "run").unwrap();
        fs::write(dir.path().join("native/addon.node"), "elf").unwrap();
        let source = dir.path().join("telo.yaml").display().to_string();
        let modules = ModuleArtifacts::default();
        modules.register_native(&source, read_native_entries(&owner(os)));
        (dir, source, modules)
    }

    fn resolve(written: &str, source: &str, modules: &ModuleArtifacts) -> Result<PathBuf, KernelError> {
        resolve_native_path_target(&parse_native_path(written).unwrap(), source, modules)
    }

    #[test]
    fn answers_what_a_checkout_holds_for_this_host_or_says_why_not() {
        let (dir, source, modules) = checkout(axis(PlatformAxis::Os));
        assert_eq!(resolve("tool", &source, &modules).unwrap(), dir.path().join("native/tool"));
        assert_eq!(resolve("tool/bin/run", &source, &modules).unwrap(), dir.path().join("native/tool/bin/run"));
        assert_eq!(resolve("addon", &source, &modules).unwrap(), dir.path().join("native/addon.node"));

        let elsewhere = checkout(if axis(PlatformAxis::Os) == "linux" { "darwin" } else { "linux" });
        let refusals = [
            (resolve("tool/bin/other", &source, &modules), "holds nothing at 'bin/other'"),
            (resolve("addon/x", &source, &modules), "is one file, so nothing lies inside it"),
            (resolve("other", &source, &modules), "it declares 'tool', 'addon'"),
            (resolve("tool", &elsewhere.1, &elsewhere.2), "no entry matches this host (os="),
        ];
        for (refused, reason) in refusals {
            let err = refused.expect_err(reason);
            assert_eq!(err.code, UNAVAILABLE);
            assert!(err.message.contains(reason), "{err}");
        }
    }

    /// The link is made after the entry resolved: a directory holding one is refused whole before.
    #[cfg(unix)]
    #[test]
    fn follows_no_link_out_of_the_directory() {
        let (dir, source, modules) = checkout(axis(PlatformAxis::Os));
        resolve("tool", &source, &modules).unwrap();
        std::os::unix::fs::symlink("../../addon.node", dir.path().join("native/tool/bin/out")).unwrap();
        let err = resolve("tool/bin/out", &source, &modules).unwrap_err();
        assert_eq!(err.code, UNAVAILABLE);
        assert!(err.message.contains("leads outside native[0] ('tool') through a symbolic link"), "{err}");

        let (dir, source, modules) = checkout(axis(PlatformAxis::Os));
        std::os::unix::fs::symlink("../../addon.node", dir.path().join("native/tool/bin/out")).unwrap();
        let err = resolve("tool", &source, &modules).unwrap_err();
        assert!(err.message.contains("cannot ship as it is:\n  'bin/out' → '../../addon.node': escapes the directory"), "{err}");
    }

    struct OneLayer(Vec<PayloadFile>, RefCell<usize>);

    impl LayerFetcher for OneLayer {
        fn fetch_layer(&self, _pinned_ref: &str, _blob: &str) -> Result<Vec<PayloadFile>, KernelError> {
            *self.1.borrow_mut() += 1;
            Ok(self.0.clone())
        }
    }

    /// The layer's integrity holds the directory as one line, as publish computed it.
    #[test]
    fn answers_a_published_directory_out_of_the_native_layer_fetched_once() {
        let owner = owner(axis(PlatformAxis::Os));
        let native = read_native_entries(&owner);
        let directories = native_directories_of(&owner);
        let files = vec![PayloadFile::Regular { name: "native/tool/bin/run".into(), content: b"run".to_vec(), executable: true }];
        let layer = ArtifactLayer {
            role: LayerRole::Native,
            selector: Some(native.entries[0].selector.clone()),
            blob: format!("sha256:{}", "a".repeat(64)),
            integrity: compute_layer_integrity(&files, &directories),
        };
        let fetcher = Rc::new(OneLayer(files, RefCell::new(0)));
        let dir = tempfile::tempdir().unwrap();
        let source = "oci://reg.test/acme/tools@1.0.0";
        let artifact =
            ModuleArtifact::new(source.into(), vec![layer], directories, dir.path().into(), fetcher.clone()).unwrap();
        let modules = ModuleArtifacts::default();
        modules.register(source, Rc::new(artifact));
        modules.register_native(source, native);

        let run = resolve("tool/bin/run", source, &modules).unwrap();
        assert!(run.starts_with(dir.path()));
        assert_eq!(fs::read(&run).unwrap(), b"run");
        assert!(run.starts_with(resolve("tool", source, &modules).unwrap()));
        assert_eq!(*fetcher.1.borrow(), 1);

        let err = resolve("addon", source, &modules).unwrap_err();
        assert!(err.message.contains("ships no native layer for that selector"), "{err}");
    }
}
