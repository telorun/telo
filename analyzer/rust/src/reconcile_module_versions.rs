//! Which version of each module location an application loads, mirroring
//! `../../nodejs/src/reconcile-module-versions.ts`: the highest version the modules it loads ask
//! for, whatever the majors, and the finding at an import naming a version replaced by one of
//! another major, or by another content under the same version.

use std::collections::{HashMap, HashSet};

use indexmap::{IndexMap, IndexSet};

use crate::loaded_types::{ImportEdge, LoadedModule, ScopedImportEdge};
use crate::module_version_order::{compare_parsed_module_versions, parse_module_version, ParsedModuleVersion};
use crate::scoped_imports::scoped_member_path;
use crate::sources::source_failure::location_of;
use crate::strongly_connected::strongly_connected;
use crate::types::{AnalysisDiagnostic, DiagnosticData, DiagnosticSeverity};

/// Every module a load read, with its imports as written.
#[derive(Clone, Copy)]
pub struct ReadModules<'g> {
    pub root_source: &'g str,
    pub modules: &'g IndexMap<String, LoadedModule>,
    pub import_edges: &'g IndexMap<String, IndexMap<String, ImportEdge>>,
    pub scoped_import_edges: &'g IndexMap<String, Vec<ScopedImportEdge>>,
}

/// Which version of each module location is loaded.
#[derive(Debug, Default)]
pub struct VersionReconciliation {
    /// Each replaced version's canonical source, to that of the version loaded in its place. Only
    /// versions that competed are listed.
    pub overrides: IndexMap<String, String>,
    /// What each replaced version lost to, keyed as `overrides` is.
    replaced: HashMap<String, ReplacedVersion>,
}

#[derive(Debug)]
struct ReplacedVersion {
    location: String,
    /// The version and canonical source of each.
    loser: (String, String),
    winner: (String, String),
    same_text: bool,
    /// Whether the versions of the location disagree on their major, or one cannot be read.
    conflict: bool,
}

struct VersionedModule<'g> {
    /// The module's index in what was read.
    index: usize,
    module: &'g LoadedModule,
    version: &'g str,
    /// `None` for a version that cannot be read, which makes its location a conflict: nothing
    /// says it is compatible with any other.
    parsed: Option<ParsedModuleVersion>,
}

impl VersionedModule<'_> {
    fn source(&self) -> &str {
        &self.module.owner.source
    }

    fn printed(&self) -> (String, String) {
        (self.version.to_string(), self.source().to_string())
    }
}

/// The location of an import ref: the ref without its version. Two refs share one when they
/// address the same module at different versions, whatever transport owns them. `None` for a
/// path, which addresses one file: two local libraries that agree on `metadata.name` are distinct
/// modules.
fn ref_location(reference: &str) -> Option<&str> {
    let base = reference.split('#').next().unwrap_or("");
    if base.is_empty() || base.starts_with('.') || base.starts_with('/') || base.starts_with("file:") {
        return None;
    }
    let last_slash = base.rfind('/');
    match base.rfind('@') {
        Some(at) if at > 0 && last_slash.is_none_or(|slash| at > slash) => Some(&base[..at]),
        _ => Some(base),
    }
}

fn versioned_module(index: usize, module: &LoadedModule) -> VersionedModule<'_> {
    let version = module
        .owner
        .module_document()
        .and_then(|document| document.get("metadata"))
        .and_then(|metadata| metadata.get("version"))
        .and_then(|version| version.as_str())
        .unwrap_or("");
    VersionedModule { index, module, version, parsed: parse_module_version(version) }
}

/// Every import `module` writes, under `imports:` and in its scopes.
fn imports_of<'g>(read: ReadModules<'g>, module: &'g LoadedModule) -> Vec<&'g ImportEdge> {
    module
        .files()
        .flat_map(|file| {
            let imports = read.import_edges.get(&file.source).into_iter().flat_map(IndexMap::values);
            imports.chain(read.scoped_import_edges.get(&file.source).into_iter().flatten().map(|scoped| &scoped.edge))
        })
        .collect()
}

/// JavaScript's string order: by UTF-16 code unit.
fn precedes(a: &str, b: &str) -> bool {
    a.encode_utf16().lt(b.encode_utf16())
}

/// Whether `member` wins over `best`: the higher version, the lower source of two equal ones, and
/// any version over one that cannot be read.
fn wins(member: &VersionedModule, best: &VersionedModule) -> bool {
    let order = match (&member.parsed, &best.parsed) {
        (Some(member), Some(best)) => compare_parsed_module_versions(member, best),
        (member, best) => member.is_some().cmp(&best.is_some()),
    };
    order.is_gt() || (order.is_eq() && precedes(&location_of(member.source()), &location_of(best.source())))
}

/// Choose one version for every module location (an import ref without its version) an application
/// loads, over everything its load read.
///
/// Only imports written in modules the application loads ask for a version. So locations are
/// settled after every location that can import them — one leads to another when any version of it
/// read imports the other — and a location no loaded module imports is not loaded at all. Among
/// locations that import each other in a cycle every version requested inside the cycle counts,
/// its requester replaced or not: only a set that never shrinks settles there.
///
/// The highest version asked for wins, whatever the majors; the entry wins its location at any
/// version. Everything is read as a set, so the order imports are written in decides nothing.
pub fn reconcile_module_versions(read: ReadModules) -> VersionReconciliation {
    let mut location_of_source: HashMap<&str, &str> = HashMap::new();
    let mut targets_of: Vec<Vec<usize>> = Vec::with_capacity(read.modules.len());
    let imports: Vec<Vec<&ImportEdge>> = read.modules.values().map(|module| imports_of(read, module)).collect();
    for edges in &imports {
        targets_of.push(edges.iter().filter_map(|edge| read.modules.get_index_of(&edge.target_source)).collect());
        for edge in edges {
            let Some(location) = ref_location(&edge.target_ref) else { continue };
            let known = location_of_source.entry(&edge.target_source).or_insert(location);
            if precedes(location, known) {
                *known = location;
            }
        }
    }

    // Each module's location, by the module's index.
    let mut locations: IndexSet<&str> = IndexSet::new();
    let location_at: Vec<usize> = read
        .modules
        .keys()
        .map(|source| locations.insert_full(location_of_source.get(source.as_str()).copied().unwrap_or(source)).0)
        .collect();
    let mut leads_to: Vec<IndexSet<usize>> = vec![IndexSet::new(); locations.len()];
    for (module, targets) in targets_of.iter().enumerate() {
        leads_to[location_at[module]].extend(targets.iter().map(|target| location_at[*target]));
    }
    let leads_to: Vec<Vec<usize>> = leads_to.into_iter().map(|targets| targets.into_iter().collect()).collect();
    let component_of_location = strongly_connected(&leads_to);
    let component_of = |module: usize| component_of_location[location_at[module]];

    let mut result = VersionReconciliation::default();
    let Some(root) = read.modules.get_index_of(read.root_source) else { return result };
    let components = component_of_location.iter().max().map_or(0, |last| last + 1);
    let mut asked: Vec<IndexSet<usize>> = vec![IndexSet::new(); components];
    asked[component_of(root)].insert(root);

    // A component is numbered after every one it leads to, so the last is settled first.
    for component in (0..components).rev() {
        let mut requested = std::mem::take(&mut asked[component]);
        let entered = requested.clone();
        let mut next = 0;
        while let Some(&module) = requested.get_index(next) {
            requested.extend(targets_of[module].iter().copied().filter(|target| component_of(*target) == component));
            next += 1;
        }

        let mut versions: IndexMap<usize, Vec<VersionedModule>> = IndexMap::new();
        for &module in &requested {
            versions.entry(location_at[module]).or_default().push(versioned_module(module, &read.modules[module]));
        }
        let winner_of: HashMap<usize, &VersionedModule> = versions
            .iter()
            .filter_map(|(location, members)| {
                let entry = members.iter().find(|member| member.index == root);
                let winner = entry.or_else(|| members.iter().reduce(|best, member| if wins(member, best) { member } else { best }))?;
                Some((*location, winner))
            })
            .collect();
        let winner_at = |module: usize| winner_of.get(&location_at[module]).map(|winner| winner.index);

        let mut loaded: IndexSet<usize> = entered.iter().filter_map(|module| winner_at(*module)).collect();
        let mut next = 0;
        while let Some(&module) = loaded.get_index(next) {
            for &target in &targets_of[module] {
                if component_of(target) == component {
                    loaded.extend(winner_at(target));
                } else {
                    asked[component_of(target)].insert(target);
                }
            }
            next += 1;
        }

        for (location, members) in &versions {
            let Some(winner) = winner_of.get(location).filter(|winner| loaded.contains(&winner.index)) else { continue };
            let majors: HashSet<Option<u64>> = members.iter().map(|member| member.parsed.as_ref().map(|parsed| parsed.major)).collect();
            let conflict = majors.len() > 1 || majors.contains(&None);
            for loser in members.iter().filter(|member| member.index != winner.index) {
                result.overrides.insert(loser.source().to_string(), winner.source().to_string());
                result.replaced.insert(
                    loser.source().to_string(),
                    ReplacedVersion {
                        location: locations.get_index(*location).copied().unwrap_or_default().to_string(),
                        loser: loser.printed(),
                        winner: winner.printed(),
                        same_text: loser.module.owner.text == winner.module.owner.text,
                        conflict,
                    },
                );
            }
        }
    }
    result
}

/// An import naming a module, where it is written.
#[derive(Clone, Copy)]
pub enum WrittenImport<'e> {
    /// The `imports:` entry aliased `alias`.
    Entry { alias: &'e str, edge: &'e ImportEdge },
    Scoped(&'e ScopedImportEdge),
}

/// The finding at an import, written in `file`, naming a replaced version. None where the version
/// loaded instead is one of the same major — an additive change, chosen as a package manager
/// chooses — or the same version with the same content.
pub fn replaced_import_finding(
    reconciliation: &VersionReconciliation,
    file: &str,
    import: WrittenImport,
) -> Option<AnalysisDiagnostic> {
    let target = match import {
        WrittenImport::Entry { edge, .. } => &edge.target_source,
        WrittenImport::Scoped(scoped) => &scoped.edge.target_source,
    };
    let ReplacedVersion { location, loser: (loser_version, loser), winner: (winner_version, winner), same_text, conflict } =
        reconciliation.replaced.get(target)?;
    let file_path = Some(file.to_string());
    let data = match import {
        WrittenImport::Entry { alias, .. } => DiagnosticData { file_path, path: Some(format!("imports.{alias}")), ..Default::default() },
        WrittenImport::Scoped(scoped) => DiagnosticData {
            file_path,
            resource: Some(scoped.holder()),
            path: Some(scoped_member_path(&scoped.place)),
            ..Default::default()
        },
    };
    if *conflict {
        let printed = |version: &str| if version.is_empty() { "<unknown>".to_string() } else { version.to_string() };
        return Some(AnalysisDiagnostic::error(
            "MODULE_VERSION_CONFLICT",
            format!(
                "Module '{location}' is imported at incompatible major versions: {} here and {} elsewhere in the same graph. Major versions can carry breaking changes and cannot be reconciled automatically — align every importer on one major.",
                printed(loser_version),
                printed(winner_version)
            ),
            data,
        ));
    }
    if loser_version != winner_version || *same_text {
        return None;
    }
    let (loser_at, winner_at) = (location_of(loser), location_of(winner));
    let mut warning = AnalysisDiagnostic::error(
        "MODULE_VERSION_HOISTED",
        format!(
            "Module '{location}@{}' is imported from two sources whose contents differ ('{loser_at}' and '{winner_at}'). Using '{winner_at}' for every importer — pin a single source to remove the ambiguity.",
            winner_version
        ),
        data,
    );
    warning.severity = Some(DiagnosticSeverity::Warning);
    Some(warning)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::parse_loaded_file::parse_loaded_file;

    fn module(source: &str, version: &str, extra: &str) -> LoadedModule {
        let text = format!("kind: Telo.Library\nmetadata: {{ name: Acme, version: \"{version}\" }}\n{extra}");
        LoadedModule { owner: parse_loaded_file(source, source, &text), partials: Vec::new() }
    }

    fn edge(target: &str, reference: &str) -> ImportEdge {
        ImportEdge { target_source: target.into(), target_ref: reference.into(), target_module: "Acme".into() }
    }

    fn reconcile(importer: LoadedModule, versions: [(&str, &str, &str); 2]) -> (VersionReconciliation, Vec<AnalysisDiagnostic>) {
        let root = importer.owner.source.clone();
        let edges = IndexMap::from([(
            root.clone(),
            IndexMap::from([
                ("A".to_string(), edge(versions[0].0, &format!("oci://r.test/acme@{}", versions[0].1))),
                ("B".to_string(), edge(versions[1].0, &format!("oci://r.test/acme@v{}", versions[1].1))),
            ]),
        )]);
        let mut modules = IndexMap::from([(root.clone(), importer)]);
        modules.extend(versions.iter().map(|(source, version, extra)| (source.to_string(), module(source, version, extra))));
        let read = ReadModules { root_source: &root, modules: &modules, import_edges: &edges, scoped_import_edges: &IndexMap::new() };
        let result = reconcile_module_versions(read);
        let findings = edges[&root]
            .iter()
            .filter_map(|(alias, edge)| replaced_import_finding(&result, &root, WrittenImport::Entry { alias, edge }))
            .collect();
        (result, findings)
    }

    fn application() -> LoadedModule {
        let text = "kind: Telo.Application\nmetadata: { name: App }\n";
        LoadedModule { owner: parse_loaded_file("/app/telo.yaml", "/app/telo.yaml", text), partials: Vec::new() }
    }

    #[test]
    fn hoists_within_a_major_silently() {
        let (result, findings) =
            reconcile(application(), [("oci://r.test/acme@1.2.0", "1.2.0", ""), ("oci://r.test/acme@1.3.0", "1.3.0", "")]);
        assert!(findings.is_empty());
        assert_eq!(result.overrides["oci://r.test/acme@1.2.0"], "oci://r.test/acme@1.3.0");
    }

    #[test]
    fn reports_a_major_conflict_at_the_losing_import() {
        let (_, findings) =
            reconcile(application(), [("oci://r.test/acme@1.0.0", "1.0.0", ""), ("oci://r.test/acme@2.0.0", "2.0.0", "")]);
        let [conflict] = findings.as_slice() else { panic!("{findings:?}") };
        assert_eq!(conflict.code.as_deref(), Some("MODULE_VERSION_CONFLICT"));
        assert_eq!(conflict.data.as_ref().and_then(|d| d.path.as_deref()), Some("imports.A"));
        assert_eq!(
            conflict.message,
            "Module 'oci://r.test/acme' is imported at incompatible major versions: 1.0.0 here and 2.0.0 elsewhere in the same graph. Major versions can carry breaking changes and cannot be reconciled automatically — align every importer on one major."
        );
    }

    #[test]
    fn warns_when_one_version_is_served_with_two_contents() {
        let (result, findings) = reconcile(
            application(),
            [("/cache/a/telo.yaml", "1.0.0", ""), ("/cache/b/telo.yaml", "1.0.0", "description: other\n")],
        );
        assert_eq!(result.overrides["/cache/b/telo.yaml"], "/cache/a/telo.yaml");
        let [hoisted] = findings.as_slice() else { panic!("{findings:?}") };
        assert_eq!(hoisted.code.as_deref(), Some("MODULE_VERSION_HOISTED"));
        assert_eq!(hoisted.severity, Some(DiagnosticSeverity::Warning));
        assert_eq!(hoisted.data.as_ref().and_then(|data| data.path.as_deref()), Some("imports.B"));
        assert_eq!(
            hoisted.message,
            "Module 'oci://r.test/acme@1.0.0' is imported from two sources whose contents differ ('file:///cache/b/telo.yaml' and 'file:///cache/a/telo.yaml'). Using 'file:///cache/a/telo.yaml' for every importer — pin a single source to remove the ambiguity."
        );
    }

    /// One source written as `b` and as `a` is the location `a`, whichever import is written first.
    #[test]
    fn takes_the_lower_spelling_of_a_source_whichever_import_is_first() {
        for spellings in [["b", "a"], ["a", "b"]] {
            let root = application();
            let source = root.owner.source.clone();
            let edges = IndexMap::from([(
                source.clone(),
                IndexMap::from([
                    ("A".to_string(), edge("oci://r.test/acme@1.0.0", &format!("oci://r.test/{}@1.0.0", spellings[0]))),
                    ("B".to_string(), edge("oci://r.test/acme@1.0.0", &format!("oci://r.test/{}@1.0.0", spellings[1]))),
                    ("C".to_string(), edge("oci://r.test/acme@2.0.0", "oci://r.test/a@2.0.0")),
                ]),
            )]);
            let modules = IndexMap::from([
                (source.clone(), root),
                ("oci://r.test/acme@1.0.0".to_string(), module("oci://r.test/acme@1.0.0", "1.0.0", "")),
                ("oci://r.test/acme@2.0.0".to_string(), module("oci://r.test/acme@2.0.0", "2.0.0", "")),
            ]);
            let read = ReadModules { root_source: &source, modules: &modules, import_edges: &edges, scoped_import_edges: &IndexMap::new() };
            let result = reconcile_module_versions(read);
            let finding = replaced_import_finding(&result, &source, WrittenImport::Entry { alias: "A", edge: &edges[&source]["A"] });
            let finding = finding.unwrap_or_else(|| panic!("no conflict written first as {spellings:?}"));
            assert!(finding.message.starts_with("Module 'oci://r.test/a' is imported"), "{}", finding.message);
        }
    }
}
