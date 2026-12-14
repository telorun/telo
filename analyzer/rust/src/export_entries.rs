//! Export entries: the `Alias.Name` grammar of `exports.resources` / `exports.kinds`, the
//! per-module table of exported kinds resolved through re-exports, and the stamps carrying them
//! onto each `Telo.Import`, and the owner of every instance or named shape a library exports. A
//! PARTIAL twin of `../../nodejs/src/export-entries.ts`: the
//! exported evaluation environments (`resolveExportedEnvironments`,
//! `stampExportedEnvironments`) are not ported, since nothing here registers an environment.

use std::collections::{HashMap, HashSet};

use indexmap::IndexMap;

use serde_json::Value;

use crate::import_stamps::ImportStamps;

/// One parsed export entry: the exported name or kind suffix, and the alias of the library's
/// own import it re-exports from.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedExportEntry<'a> {
    pub name: &'a str,
    pub alias: Option<&'a str>,
}

/// `Alias.Name` → name `Name`, alias `Alias`; a bare `Name` → name alone. A leading dot has no
/// alias, since the empty prefix is no alias.
pub fn parse_export_entry(entry: &str) -> ParsedExportEntry<'_> {
    match entry.find('.') {
        Some(dot) if dot > 0 => ParsedExportEntry { name: &entry[dot + 1..], alias: Some(&entry[..dot]) },
        _ => ParsedExportEntry { name: entry, alias: None },
    }
}

/// One library's name and its raw `exports.kinds` — `None` when it declares none, which exports
/// every kind it defines — and the `Alias.Kind` entries its `reexport: true` imports bring, which
/// join the table without making an ungated module gated.
pub struct KindModule<'a> {
    pub module: &'a str,
    pub exports_kinds: Option<Vec<&'a str>>,
    pub reexported_kinds: Vec<String>,
}

/// Every library's `exports.kinds` as `suffix → canonical <owningModule>.<Kind>`, re-exports
/// followed transitively to a fixpoint. `alias_to_module(module, alias)` names the module one of
/// that module's import aliases loads.
pub fn resolve_exported_kinds(
    modules: &[KindModule],
    alias_to_module: &dyn Fn(&str, &str) -> Option<String>,
) -> HashMap<String, IndexMap<String, String>> {
    let mut out: HashMap<String, IndexMap<String, String>> = HashMap::new();
    // A module declaring no `exports.kinds` has no table to look a re-exported suffix up in;
    // `[]` is a real gate exporting nothing.
    let ungated: HashSet<&str> = modules.iter().filter(|m| m.exports_kinds.is_none()).map(|m| m.module).collect();
    for _ in 0..=modules.len() {
        let mut changed = false;
        for KindModule { module, exports_kinds, reexported_kinds } in modules {
            out.entry(module.to_string()).or_default();
            for entry in exports_kinds.iter().flatten().copied().chain(reexported_kinds.iter().map(String::as_str)) {
                let ParsedExportEntry { name: suffix, alias } = parse_export_entry(entry);
                if out[*module].contains_key(suffix) {
                    continue;
                }
                let Some(alias) = alias else {
                    out.get_mut(*module).expect("the table exists").insert(suffix.to_string(), format!("{module}.{suffix}"));
                    changed = true;
                    continue;
                };
                // Re-exporting from an ungated module resolves straight to it, as the kernel
                // derives the gate from the raw entry list.
                let canonical = alias_to_module(module, alias).and_then(|source| {
                    out.get(&source)
                        .and_then(|table| table.get(suffix).cloned())
                        .or_else(|| ungated.contains(source.as_str()).then(|| format!("{source}.{suffix}")))
                });
                if let Some(canonical) = canonical {
                    out.get_mut(*module).expect("the table exists").insert(suffix.to_string(), canonical);
                    changed = true;
                }
            }
        }
        if !changed {
            break;
        }
    }
    out
}

/// One library's name and its `exports.resources` entries, its `reexport: true` imports' joined.
pub struct ResourceModule<'a> {
    pub module: &'a str,
    pub exported: Vec<&'a Value>,
}

/// Every library's exported instances and named shapes, `name → owning module`: a bare
/// `exports.resources` entry is the library's own, an `Alias.Name` entry is followed through each
/// re-exporting hop to the module that declares it — the one rule a named shape's canonical id is
/// derived by (`AliasResolver::declaring_module`).
pub fn resolve_exported_resource_owners(
    modules: &[ResourceModule],
    alias_to_module: &dyn Fn(&str, &str) -> Option<String>,
) -> HashMap<String, IndexMap<String, String>> {
    let mut out: HashMap<String, IndexMap<String, String>> =
        modules.iter().map(|module| (module.module.to_string(), IndexMap::new())).collect();
    for _ in 0..=modules.len() {
        let mut changed = false;
        for ResourceModule { module, exported } in modules {
            for entry in exported.iter().filter_map(|entry| entry.as_str()) {
                let ParsedExportEntry { name, alias } = parse_export_entry(entry);
                if out[*module].contains_key(name) {
                    continue;
                }
                let owner = match alias.filter(|alias| *alias != "Self") {
                    Some(alias) => alias_to_module(module, alias).and_then(|target| out.get(&target)?.get(name).cloned()),
                    None => Some(module.to_string()),
                };
                let Some(owner) = owner else { continue };
                out.get_mut(*module).expect("the table exists").insert(name.to_string(), owner);
                changed = true;
            }
        }
        if !changed {
            break;
        }
    }
    out
}

/// Stamps each import's `reExportedResources`: the instances and shapes its target re-exports
/// from a module other than itself, by owner.
pub fn stamp_re_exported_resources(
    imports: &mut [(&mut ImportStamps, &str)],
    owners: &HashMap<String, IndexMap<String, String>>,
) {
    for (stamps, target) in imports.iter_mut() {
        let Some(table) = owners.get(*target) else { continue };
        let re_exported: IndexMap<String, String> =
            table.iter().filter(|(_, owner)| owner.as_str() != *target).map(|(name, owner)| (name.clone(), owner.clone())).collect();
        if !re_exported.is_empty() {
            stamps.re_exported_resources = re_exported;
        }
    }
}

/// Stamps each import's `reExportedKinds`: the suffixes its target exports from a module other
/// than itself.
pub fn stamp_re_exported_kinds(
    imports: &mut [(&mut ImportStamps, &str)],
    exported_kinds: &HashMap<String, IndexMap<String, String>>,
) {
    for (stamps, target) in imports.iter_mut() {
        let Some(table) = exported_kinds.get(*target) else { continue };
        let re_exported: IndexMap<String, String> = table
            .iter()
            .filter(|(suffix, canonical)| **canonical != format!("{target}.{suffix}"))
            .map(|(suffix, canonical)| (suffix.clone(), canonical.clone()))
            .collect();
        if !re_exported.is_empty() {
            stamps.re_exported_kinds = re_exported;
        }
    }
}

/// Stamps each import's `exportedKinds`: its target's declared gate as bare suffixes, parsed as
/// the kernel parses them; a target declaring none goes unstamped, read as unrestricted.
pub fn stamp_exported_kinds(imports: &mut [(&mut ImportStamps, &str)], declared_kinds: &HashMap<String, Vec<String>>) {
    for (stamps, target) in imports.iter_mut() {
        if let Some(declared) = declared_kinds.get(*target) {
            stamps.exported_kinds = Some(declared.clone());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_an_entry_and_its_alias() {
        assert_eq!(parse_export_entry("Db.pool"), ParsedExportEntry { name: "pool", alias: Some("Db") });
        assert_eq!(parse_export_entry("pool"), ParsedExportEntry { name: "pool", alias: None });
        assert_eq!(parse_export_entry(".pool"), ParsedExportEntry { name: ".pool", alias: None });
    }

    /// A re-exported instance or shape is owned by the module declaring it, through every hop.
    #[test]
    fn follows_a_re_exported_resource_to_the_module_declaring_it() {
        let (outer, mid, base) = (serde_json::json!(["Mid.Row", "own"]), serde_json::json!(["Base.Row"]), serde_json::json!(["Row"]));
        fn entries(list: &serde_json::Value) -> Vec<&serde_json::Value> {
            list.as_array().unwrap().iter().collect()
        }
        let modules = [
            ResourceModule { module: "outer", exported: entries(&outer) },
            ResourceModule { module: "mid", exported: entries(&mid) },
            ResourceModule { module: "base", exported: entries(&base) },
        ];
        let aliases: HashMap<(&str, &str), &str> = [(("outer", "Mid"), "mid"), (("mid", "Base"), "base")].into();
        let resolve = |module: &str, alias: &str| aliases.get(&(module, alias)).map(|m| m.to_string());
        let owners = resolve_exported_resource_owners(&modules, &resolve);
        assert_eq!((owners["outer"]["Row"].as_str(), owners["outer"]["own"].as_str()), ("base", "outer"));
        let mut stamps = ImportStamps::default();
        stamp_re_exported_resources(&mut [(&mut stamps, "outer")], &owners);
        assert_eq!(stamps.re_exported_resources.into_iter().collect::<Vec<_>>(), [("Row".to_string(), "base".to_string())]);
    }

    #[test]
    fn follows_re_exports_to_their_owner_whatever_the_order() {
        let modules = [
            KindModule { module: "outer", exports_kinds: Some(vec!["Mid.Thing", "Own"]), reexported_kinds: Vec::new() },
            KindModule { module: "mid", exports_kinds: Some(vec!["Base.Thing"]), reexported_kinds: Vec::new() },
            KindModule { module: "base", exports_kinds: Some(vec!["Thing"]), reexported_kinds: Vec::new() },
            KindModule { module: "legacy", exports_kinds: None, reexported_kinds: Vec::new() },
            KindModule { module: "wrapper", exports_kinds: Some(vec!["Old.Widget", "Gone.Missing"]), reexported_kinds: Vec::new() },
        ];
        let aliases: HashMap<(&str, &str), &str> =
            [(("outer", "Mid"), "mid"), (("mid", "Base"), "base"), (("wrapper", "Old"), "legacy")].into();
        let resolve = |module: &str, alias: &str| aliases.get(&(module, alias)).map(|m| m.to_string());
        let tables = resolve_exported_kinds(&modules, &resolve);
        assert_eq!(tables["outer"]["Thing"], "base.Thing");
        assert_eq!(tables["outer"]["Own"], "outer.Own");
        assert_eq!(tables["wrapper"]["Widget"], "legacy.Widget");
        assert!(!tables["wrapper"].contains_key("Missing"));
        assert!(tables["legacy"].is_empty());

        let mut outer = ImportStamps::default();
        let mut base = ImportStamps::default();
        let mut imports = [(&mut outer, "outer"), (&mut base, "base")];
        stamp_re_exported_kinds(&mut imports, &tables);
        stamp_exported_kinds(&mut imports, &[("outer".to_string(), vec!["Thing".to_string(), "Own".to_string()])].into());
        assert_eq!(outer.re_exported_kinds, IndexMap::from([("Thing".to_string(), "base.Thing".to_string())]));
        assert_eq!(outer.exported_kinds.as_deref(), Some(&["Thing".to_string(), "Own".to_string()][..]));
        assert!(base.re_exported_kinds.is_empty() && base.exported_kinds.is_none());
    }
}
