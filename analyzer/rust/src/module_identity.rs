//! A loaded module's identity: what every table keyed by a module holds it under, carried by the
//! `metadata.module` stamp, an import's `resolvedModule` stamp and an import edge's
//! `target_module`. It comes from the canonical source of the module's main file — the key the
//! load graph holds it under once version reconciliation repointed the import edges — and is
//! spelled as the module's `metadata.name` when no other module holds that name, else
//! `<name>-<first 12 lowercase hex of SHA-256 of the portable spelling of the canonical source>`:
//! a file source as its URL path relative to the directory of the entry's, any other source as its
//! canonical URL ([`portable_module_source`]), so the suffix is the same on every machine.
//!
//! The bare name goes to the first claimant: the entry module, then every other module the
//! repointed edges reach in code-unit order of canonical source, then any module a host reads
//! after the load ([`ModuleIdentities::claim`]). A module's name, which every printed surface
//! shows, is read from the record ([`ModuleIdentities::name_of`]), never by stripping the suffix.
//!
//! Mirrors `../../nodejs/src/module-identity.ts`. The digest is computed in place here, so
//! Node's split of a claim into `claim` and `claimWith` (an asynchronous digest supplied
//! beforehand) is one [`ModuleIdentities::claim`], and a graph built by hand is assigned its
//! record with [`assign_module_identities`] where Node's `moduleIdentitiesOf` assigns one on first
//! read. A record read through another graph's reconciliation (`through`) and the claims of a
//! graph loaded after the load (`claimModuleIdentities`) have no twin: the Rust kernel reads no
//! library after the load. This loader walks no scoped import, so only the `imports:` edges
//! decide what is reached. A document's identity reader (`moduleIdentityOfDocument`) is
//! `StampedDocument::module_identity`, since the stamps are held beside the documents here.

use std::collections::{HashMap, HashSet};

use indexmap::IndexMap;
use sha2::{Digest, Sha256};

use crate::loaded_types::{ImportEdge, LoadedGraph, LoadedModule};
use crate::sources::source_failure::location_of;
use crate::system_kinds::is_module_document;
use crate::types::{kind_of, name_of};

/// Hex digits of the source digest an identity carries.
const DIGEST_LENGTH: usize = 12;

/// The first [`DIGEST_LENGTH`] lowercase hex digits of the SHA-256 of `text`.
pub fn module_source_digest(text: &str) -> String {
    let digest = Sha256::digest(text.as_bytes());
    digest.iter().take(DIGEST_LENGTH / 2).map(|byte| format!("{byte:02x}")).collect()
}

/// The path of a `file:` URL, or `None` for any other location.
fn file_url_path(url: &str) -> Option<&str> {
    let rest = url.strip_prefix("file:")?;
    // `file:///p` has an empty host; a `file:/p` names the path directly.
    Some(rest.strip_prefix("//").map(|rest| &rest[rest.find('/').unwrap_or(rest.len())..]).unwrap_or(rest))
}

/// The spelling of canonical `source` an identity's digest reads: a file source as its URL path
/// relative to the directory of the entry's canonical source `entry`, segment by segment on the
/// URL paths as the canonical URLs spell them (`..` once per remaining base segment); any other
/// source — and a file source read from a non-file entry — as its canonical URL.
pub fn portable_module_source(source: &str, entry: &str) -> String {
    let (source_url, entry_url) = (location_of(source), location_of(entry));
    let (Some(path), Some(base)) = (file_url_path(&source_url), file_url_path(&entry_url)) else { return source_url };
    let target: Vec<&str> = path.split('/').collect();
    let mut directory: Vec<&str> = base.split('/').collect();
    directory.pop();
    let common = directory.iter().zip(&target).take_while(|(a, b)| a == b).count();
    let mut out: Vec<&str> = vec![".."; directory.len() - common];
    out.extend(&target[common..]);
    out.join("/")
}

/// Every module identity of one load, and the name each one carries.
#[derive(Debug, Clone, Default)]
pub struct ModuleIdentities {
    /// The entry's canonical source, which a file source's digest is read relative to.
    entry: String,
    /// Version reconciliation's loser → winner sources: a loser has its winner's identity and
    /// claims none of its own.
    overrides: IndexMap<String, String>,
    by_source: HashMap<String, String>,
    /// Each identity to the name it carries, in claim order.
    names: IndexMap<String, String>,
}

impl ModuleIdentities {
    /// An empty record of the load whose entry is at canonical `entry`.
    pub fn new(entry: &str, overrides: IndexMap<String, String>) -> Self {
        ModuleIdentities { entry: entry.to_string(), overrides, by_source: HashMap::new(), names: IndexMap::new() }
    }

    /// The identity of the module at canonical `source`, once it has claimed one.
    pub fn identity_of(&self, source: &str) -> Option<&str> {
        let source = self.overrides.get(source).map(String::as_str).unwrap_or(source);
        self.by_source.get(source).map(String::as_str)
    }

    /// The name `identity` carries; an identity the record never assigned is a name no other
    /// module shares, so it is its own name.
    pub fn name_of<'a>(&'a self, identity: &'a str) -> &'a str {
        self.names.get(identity).map(String::as_str).unwrap_or(identity)
    }

    /// Every identity assigned, with the name it carries, in claim order.
    pub fn entries(&self) -> impl Iterator<Item = (&str, &str)> {
        self.names.iter().map(|(identity, name)| (identity.as_str(), name.as_str()))
    }

    /// The module at canonical `source`, named `name`, claims an identity after everything the
    /// record holds. A source that claimed already keeps its identity.
    pub fn claim(&mut self, source: &str, name: &str) -> String {
        if let Some(known) = self.identity_of(source) {
            return known.to_string();
        }
        let identity = if self.names.contains_key(name) {
            format!("{name}-{}", module_source_digest(&portable_module_source(source, &self.entry)))
        } else {
            name.to_string()
        };
        self.by_source.insert(source.to_string(), identity.clone());
        self.names.insert(identity.clone(), name.to_string());
        identity
    }
}

/// A module's written `metadata.name`, when its main file declares one.
pub fn declared_module_name(module: &LoadedModule) -> Option<&str> {
    module
        .owner
        .manifests
        .iter()
        .flatten()
        .find(|manifest| kind_of(manifest).is_some_and(is_module_document))
        .and_then(name_of)
        .filter(|name| !name.is_empty())
}

/// What identity assignment reads of a graph.
pub struct ModuleIdentityGraph<'a> {
    pub root_source: &'a str,
    pub modules: &'a IndexMap<String, LoadedModule>,
    pub import_edges: &'a IndexMap<String, IndexMap<String, ImportEdge>>,
    pub overrides: &'a IndexMap<String, String>,
}

impl<'a> ModuleIdentityGraph<'a> {
    pub fn of(graph: &'a LoadedGraph) -> Self {
        ModuleIdentityGraph {
            root_source: &graph.root_source,
            modules: &graph.modules,
            import_edges: &graph.import_edges,
            overrides: &graph.overrides,
        }
    }
}

/// JavaScript's string order: by UTF-16 code unit.
fn by_code_unit(a: &&str, b: &&str) -> std::cmp::Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

/// Every module `graph` holds, in claim order: the entry, every module the repointed edges reach
/// by code-unit order of source, then the rest — a reconciled loser never among them.
fn claimants<'a>(graph: &ModuleIdentityGraph<'a>) -> Vec<&'a str> {
    let mut reached: HashSet<&'a str> = HashSet::new();
    let mut stack: Vec<&'a str> = vec![graph.root_source];
    while let Some(source) = stack.pop() {
        let Some((key, module)) = graph.modules.get_key_value(source) else { continue };
        if !reached.insert(key.as_str()) {
            continue;
        }
        for file in module.files() {
            for edge in graph.import_edges.get(&file.source).into_iter().flat_map(IndexMap::values) {
                let target = graph.overrides.get(&edge.target_source).unwrap_or(&edge.target_source);
                stack.push(target.as_str());
            }
        }
    }
    let mut rest: Vec<&'a str> = graph
        .modules
        .keys()
        .map(String::as_str)
        .filter(|source| !reached.contains(source) && !graph.overrides.contains_key(*source))
        .collect();
    rest.sort_by(by_code_unit);
    reached.remove(graph.root_source);
    let mut reached: Vec<&'a str> = reached.into_iter().collect();
    reached.sort_by(by_code_unit);
    let entry = graph.modules.get_key_value(graph.root_source).map(|(key, _)| key.as_str());
    entry.into_iter().chain(reached).chain(rest).collect()
}

/// The loader's assignment: every module of a freshly loaded graph claims, in claim order.
pub fn assign_module_identities(graph: &ModuleIdentityGraph) -> ModuleIdentities {
    let mut identities = ModuleIdentities::new(graph.root_source, graph.overrides.clone());
    for source in claimants(graph) {
        if let Some(name) = declared_module_name(&graph.modules[source]) {
            identities.claim(source, name);
        }
    }
    identities
}

/// The identity of the module at canonical `source` in `graph`; none for a module declaring no
/// name.
pub fn module_identity_of<'g>(graph: &'g LoadedGraph, source: &str) -> Option<&'g str> {
    graph.module_identities.identity_of(source)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::{LoadError, ManifestSource, ReadManifest};
    use crate::{load_graph, ManifestLoader};

    /// Files by location; a directory is read as its `telo.yaml`, an `oci://` ref as itself.
    struct Files(HashMap<String, String>);

    impl ManifestSource for Files {
        fn supports(&self, _: &str) -> bool {
            true
        }

        fn read(&self, path: &str) -> Result<ReadManifest, LoadError> {
            let file = if path.ends_with(".yaml") || path.starts_with("oci://") { path.to_string() } else { format!("{path}/telo.yaml") };
            let text = self.0.get(&file).ok_or_else(|| LoadError::Io { path: file.clone(), message: "missing".into() })?;
            Ok(ReadManifest { text: text.clone(), source: file })
        }
    }

    fn load(files: &[(&str, &str)], entry: &str) -> LoadedGraph {
        let files = Files(files.iter().map(|(path, text)| (path.to_string(), text.to_string())).collect());
        load_graph(&ManifestLoader::new(vec![Box::new(files)]), entry).expect("graph loads")
    }

    fn library(name: &str, version: &str) -> String {
        format!("kind: Telo.Library\nmetadata: {{ name: {name}, version: {version} }}\n")
    }

    #[test]
    fn digests_a_source_as_twelve_lowercase_hex_digits() {
        // SHA-256 of "abc" begins ba7816bf8f01.
        assert_eq!(module_source_digest("abc"), "ba7816bf8f01");
    }

    #[test]
    fn spells_a_file_source_relative_to_the_entrys_directory_and_any_other_as_its_url() {
        assert_eq!(portable_module_source("/app/b/telo.yaml", "/app/telo.yaml"), "b/telo.yaml");
        assert_eq!(portable_module_source("/ws/lib/b/telo.yaml", "/ws/app/telo.yaml"), "../lib/b/telo.yaml");
        assert_eq!(portable_module_source("/app/a b/telo.yaml", "/app/telo.yaml"), "a%20b/telo.yaml");
        assert_eq!(portable_module_source("oci://y.example/dup@1.0.0", "/app/telo.yaml"), "oci://y.example/dup@1.0.0");
        assert_eq!(portable_module_source("/app/b/telo.yaml", "oci://y.example/app@1.0.0"), "file:///app/b/telo.yaml");
    }

    #[test]
    fn suffixes_the_later_of_two_same_named_libraries_by_its_portable_source() {
        let shared = library("Shared", "1.0.0");
        let app = "kind: Telo.Application\nmetadata: { name: Acme, version: 1.0.0 }\nimports: { A: ./a, B: ./b }\n";
        let graph = load(&[("/app/telo.yaml", app), ("/app/a/telo.yaml", &shared), ("/app/b/telo.yaml", &shared)], "/app/telo.yaml");
        assert_eq!(graph.module_identities.identity_of("/app/a/telo.yaml"), Some("Shared"));
        // SHA-256 of `b/telo.yaml`, the same wherever the application is checked out.
        assert_eq!(graph.module_identities.identity_of("/app/b/telo.yaml"), Some("Shared-a5a2cdfd6264"));
    }

    #[test]
    fn gives_the_bare_name_to_the_entry_then_to_reached_modules_by_source_never_to_a_reconciled_version() {
        let app = "kind: Telo.Application\nmetadata: { name: Shared, version: 1.0.0 }\nimports:\n  Lib: /a/telo.yaml\n  Old: oci://x.example/dup@0.1.0\n  New: oci://x.example/dup@0.2.0\n  Other: oci://y.example/dup@1.0.0\n";
        let (shared, dup_old, dup_new, dup_other) =
            (library("Shared", "1.0.0"), library("Dup", "0.1.0"), library("Dup", "0.2.0"), library("Dup", "1.0.0"));
        let graph = load(
            &[
                ("/ws/telo.yaml", app),
                ("/a/telo.yaml", &shared),
                ("oci://x.example/dup@0.1.0", &dup_old),
                ("oci://x.example/dup@0.2.0", &dup_new),
                ("oci://y.example/dup@1.0.0", &dup_other),
            ],
            "/ws/telo.yaml",
        );
        let identities = &graph.module_identities;
        let suffixed = |name: &str, source: &str| format!("{name}-{}", module_source_digest(&portable_module_source(source, "/ws/telo.yaml")));
        // `/a` sorts before `/ws`, yet the entry claims first.
        assert_eq!(identities.identity_of("/ws/telo.yaml"), Some("Shared"));
        assert_eq!(identities.identity_of("/a/telo.yaml"), Some(suffixed("Shared", "/a/telo.yaml").as_str()));
        // The 0.1.0 source sorts first but lost reconciliation: it is its winner's.
        assert_eq!(identities.identity_of("oci://x.example/dup@0.2.0"), Some("Dup"));
        assert_eq!(identities.identity_of("oci://x.example/dup@0.1.0"), Some("Dup"));
        let other = suffixed("Dup", "oci://y.example/dup@1.0.0");
        assert_eq!(identities.identity_of("oci://y.example/dup@1.0.0"), Some(other.as_str()));
        assert_eq!(identities.name_of(&other), "Dup");
        // Every edge names its target by its identity.
        let edges = &graph.import_edges["/ws/telo.yaml"];
        assert_eq!(edges["Old"].target_module, "Dup");
        assert_eq!(edges["Lib"].target_module, suffixed("Shared", "/a/telo.yaml"));
    }

    #[test]
    fn orders_reached_sources_by_utf16_code_unit() {
        // U+FF5E sorts after U+1F600 by UTF-8 byte, before it by UTF-16 code unit.
        let app = "kind: Telo.Application\nmetadata: { name: App, version: 1.0.0 }\nimports:\n  A: \"/\u{1F600}/telo.yaml\"\n  B: \"/\u{FF5E}/telo.yaml\"\n";
        let shared = library("Shared", "1.0.0");
        let graph = load(&[("/app/telo.yaml", app), ("/\u{1F600}/telo.yaml", &shared), ("/\u{FF5E}/telo.yaml", &shared)], "/app/telo.yaml");
        assert_eq!(graph.module_identities.identity_of("/\u{1F600}/telo.yaml"), Some("Shared"));
        let suffixed = format!("Shared-{}", module_source_digest(&portable_module_source("/\u{FF5E}/telo.yaml", "/app/telo.yaml")));
        assert_eq!(graph.module_identities.identity_of("/\u{FF5E}/telo.yaml"), Some(suffixed.as_str()));
    }

    #[test]
    fn a_late_claim_comes_after_everything_the_record_holds() {
        let mut identities = ModuleIdentities::new("/app/telo.yaml", IndexMap::new());
        assert_eq!(identities.claim("/app/telo.yaml", "Acme"), "Acme");
        assert_eq!(identities.claim("/s/telo.yaml", "Shared"), "Shared");
        let late = identities.claim("/late/telo.yaml", "Shared");
        assert_eq!(late, format!("Shared-{}", module_source_digest("../late/telo.yaml")));
        assert_eq!(identities.claim("/late/telo.yaml", "Shared"), late, "a source keeps its identity");
        let entries: Vec<(&str, &str)> = identities.entries().collect();
        assert_eq!(entries, [("Acme", "Acme"), ("Shared", "Shared"), (late.as_str(), "Shared")]);
    }
}
