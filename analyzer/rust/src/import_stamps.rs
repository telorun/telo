//! What flatten writes onto each `Telo.Import` about the library it reaches. A PARTIAL twin of
//! `../../nodejs/src/import-stamps.ts`: Node writes each stamp onto the import's `metadata`;
//! here the stamps registration reads are held beside the written document ([`ImportStamps`]),
//! filled by `flatten_for_analyzer` and `export_entries`. The declared resources, resolved source,
//! shared lifecycle, required resources and required needs stamps are not written — no pass
//! here reads them — and `stamped_need_parameters_paths` reads a `metadata.requiredNeeds` an
//! import carries, which this flatten never writes, so it finds none and can only under-report.

use indexmap::IndexMap;
use serde_json::Value;

/// The stamps an import carries about its target.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ImportStamps {
    /// `metadata.resolvedModule`: the target library's module identity (`module_identity`), when
    /// the import resolved.
    pub resolved_module: Option<String>,
    /// `metadata.resolvedNamespace`: the target library's `metadata.namespace`.
    pub resolved_namespace: Option<String>,
    /// `metadata.exportedKinds`: the target's `exports.kinds` gate as bare suffixes; `None` for a
    /// target declaring none.
    pub exported_kinds: Option<Vec<String>>,
    /// `metadata.reExportedKinds`: each suffix the target re-exports, to the true owner's
    /// canonical kind.
    pub re_exported_kinds: IndexMap<String, String>,
    /// `metadata.reExportedResources`: each instance or named shape the target re-exports, to
    /// the module that declares it.
    pub re_exported_resources: IndexMap<String, String>,
}

/// The dotted path of every `parameters:` the `metadata.requiredNeeds` stamp on an import
/// carries — the target's own, copied, never authored here.
pub fn stamped_need_parameters_paths(manifest: &Value) -> Vec<String> {
    let Some(stamp) = manifest.get("metadata").and_then(|metadata| metadata.get("requiredNeeds")).and_then(Value::as_object)
    else {
        return Vec::new();
    };
    stamp
        .iter()
        .filter(|(_, need)| need.get("parameters").is_some())
        .map(|(name, _)| format!("metadata.requiredNeeds.{name}.parameters"))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn names_each_stamped_needs_parameters() {
        let import = json!({ "metadata": { "requiredNeeds": { "dir": { "parameters": {} }, "plain": {} } } });
        assert_eq!(stamped_need_parameters_paths(&import), ["metadata.requiredNeeds.dir.parameters"]);
        assert!(stamped_need_parameters_paths(&json!({ "metadata": {} })).is_empty());
    }
}
