//! Re-export forwarding: the specs read off a library's dotted `exports.resources` entries, and
//! the fixpoint forwarding each re-exported instance under the re-exporting module, so a
//! consumer's `!ref <Alias>.<name>` resolves through any number of hops. Mirrors
//! `../../nodejs/src/re-export-forwarding.ts`.

use std::collections::HashMap;

use serde_json::{Map, Value};
use telo_templating::expansion_tag_of;

use crate::export_entries::parse_export_entry;

/// A re-export a library declares as a dotted `Alias.Name`: `module` re-exports the instance
/// `name` reached through its own import aliased `alias`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReExportSpec {
    pub module: String,
    pub alias: String,
    pub name: String,
}

/// The re-export specs of a library's `exports.resources`: its dotted entries, `Self.` excepted.
pub fn re_export_specs_from_exports(module_name: &str, exports_resources: &[Value]) -> Vec<ReExportSpec> {
    exports_resources
        .iter()
        .filter_map(Value::as_str)
        .filter_map(|entry| {
            let parsed = parse_export_entry(entry);
            let alias = parsed.alias.filter(|alias| *alias != "Self")?;
            Some(ReExportSpec { module: module_name.to_string(), alias: alias.to_string(), name: parsed.name.to_string() })
        })
        .collect()
}

fn metadata_str<'v>(manifest: &'v Value, key: &str) -> Option<&'v str> {
    manifest.get("metadata")?.get(key)?.as_str()
}

fn string_path(value: Option<&Value>) -> Option<Vec<String>> {
    Some(value?.as_array()?.iter().filter_map(Value::as_str).map(str::to_string).collect())
}

/// Forwards every re-exported instance of `result`, in place: a copy of the owning instance
/// stamped under each re-exporting module, per instance of it, to a fixpoint. `alias_to_module`
/// maps a module's import alias to the module it imports; `instance_paths` the import paths the
/// re-exporting module's own instances are reached by; `is_shared` says a `lifecycle: shared`
/// source is one instance named by its module.
pub fn forward_re_export_manifests(
    result: &mut Vec<Value>,
    specs: &[ReExportSpec],
    alias_to_module: &dyn Fn(&str, &str) -> Option<String>,
    instance_paths: &dyn Fn(&str) -> Option<Vec<Vec<String>>>,
    is_shared: &dyn Fn(&str) -> bool,
) {
    // The forwarded instances, by `module\0name`, as indexes into `result`.
    let mut forwarded: HashMap<String, Vec<usize>> = HashMap::new();
    for (index, m) in result.iter().enumerate() {
        let export = m.get("metadata").and_then(|metadata| metadata.get("forwardedExport")).and_then(Value::as_bool).unwrap_or(false);
        if let (true, Some(module), Some(name)) = (export, metadata_str(m, "module"), metadata_str(m, "name")) {
            forwarded.entry(format!("{module}\0{name}")).or_default().push(index);
        }
    }
    // An authored kind made `<module>.<Kind>` in the owning module's scope; idempotent.
    let canonical_kind = |kind: &str, owner: &str| -> String {
        if let Some(suffix) = kind.strip_prefix("Self.") {
            return format!("{owner}.{suffix}");
        }
        match kind.find('.') {
            Some(dot) if dot > 0 => match alias_to_module(owner, &kind[..dot]) {
                Some(target) => format!("{target}.{}", &kind[dot + 1..]),
                None => kind.to_string(),
            },
            _ => kind.to_string(),
        }
    };
    for _ in 0..=specs.len() {
        let mut added = false;
        for spec in specs {
            let key = format!("{}\0{}", spec.module, spec.name);
            if forwarded.contains_key(&key) {
                continue;
            }
            let Some(source_module) = alias_to_module(&spec.module, &spec.alias) else { continue };
            let owner_paths = instance_paths(&spec.module);
            let Some(sources) = forwarded.get(&format!("{source_module}\0{}", spec.name)).cloned() else { continue };
            for source in sources {
                let src = result[source].clone();
                let metadata = src.get("metadata");
                let re_export = metadata.and_then(|metadata| metadata.get("reExport"));
                // A re-exported choice keeps its own stamps for deciding; the path its instance is
                // reached by is the re-export's.
                let source_path = match re_export {
                    Some(re_export) => string_path(re_export.get("importPath")),
                    None => string_path(metadata.and_then(|metadata| metadata.get("importPath"))),
                };
                let reached: Option<Vec<String>> = match &source_path {
                    Some(path) if is_shared(&source_module) => Some(path[..path.len().saturating_sub(1)].to_vec()),
                    Some(path) => {
                        if path.last().map(String::as_str) != Some(spec.alias.as_str()) {
                            continue;
                        }
                        let own = &path[..path.len() - 1];
                        if owner_paths.as_ref().is_some_and(|paths| !paths.iter().any(|p| p.as_slice() == own)) {
                            continue;
                        }
                        Some(own.to_vec())
                    }
                    None => None,
                };
                let manifest = if expansion_tag_of(&src).is_some() {
                    re_exported_choice(&src, spec, &source_module, reached.as_deref(), &canonical_kind)
                } else {
                    let mut copy = src.as_object().cloned().unwrap_or_default();
                    if let Some(kind) = src.get("kind").and_then(Value::as_str) {
                        copy.insert("kind".into(), Value::String(canonical_kind(kind, &source_module)));
                    }
                    let mut meta = metadata.and_then(Value::as_object).cloned().unwrap_or_default();
                    meta.insert("name".into(), Value::String(spec.name.clone()));
                    meta.insert("module".into(), Value::String(spec.module.clone()));
                    meta.insert("forwardedExport".into(), Value::Bool(true));
                    let declaring = metadata_str(&src, "declaringModule").unwrap_or(&source_module).to_string();
                    meta.insert("declaringModule".into(), Value::String(declaring));
                    if let Some(path) = &reached {
                        meta.insert("importPath".into(), path_value(path));
                    }
                    copy.insert("metadata".into(), Value::Object(meta));
                    Value::Object(copy)
                };
                result.push(manifest);
                forwarded.entry(key.clone()).or_default().push(result.len() - 1);
                added = true;
            }
        }
        if !added {
            break;
        }
    }
}

fn path_value(path: &[String]) -> Value {
    Value::Array(path.iter().cloned().map(Value::String).collect())
}

/// A re-export of a declaration written behind `!if` / `!switch`: the source's own document, each
/// branch's kind made canonical, with `metadata.reExport` carrying the stamps the expansion puts
/// on the declaration it yields.
fn re_exported_choice(
    src: &Value,
    spec: &ReExportSpec,
    source_module: &str,
    import_path: Option<&[String]>,
    canonical_kind: &dyn Fn(&str, &str) -> String,
) -> Value {
    let metadata = src.get("metadata");
    let previous = metadata.and_then(|metadata| metadata.get("reExport"));
    let body = if previous.is_some() { src.clone() } else { canonical_branches(src, source_module, canonical_kind) };
    let declaring = previous
        .and_then(|previous| previous.get("declaringModule"))
        .and_then(Value::as_str)
        .or_else(|| metadata_str(src, "declaringModule"))
        .unwrap_or(source_module);
    let mut re_export = Map::new();
    re_export.insert("name".into(), Value::String(spec.name.clone()));
    re_export.insert("module".into(), Value::String(spec.module.clone()));
    re_export.insert("declaringModule".into(), Value::String(declaring.to_string()));
    if let Some(path) = import_path {
        re_export.insert("importPath".into(), path_value(path));
    }
    let mut meta = metadata.and_then(Value::as_object).cloned().unwrap_or_default();
    meta.insert("reExport".into(), Value::Object(re_export));
    let mut out = body.as_object().cloned().unwrap_or_default();
    out.insert("metadata".into(), Value::Object(meta));
    Value::Object(out)
}

fn canonical_branches(value: &Value, source_module: &str, canonical_kind: &dyn Fn(&str, &str) -> String) -> Value {
    let Value::Object(record) = value else { return value.clone() };
    if expansion_tag_of(value).is_some() {
        let mut out = record.clone();
        for key in ["then", "else", "default"] {
            if let Some(branch) = record.get(key) {
                out.insert(key.into(), canonical_branches(branch, source_module, canonical_kind));
            }
        }
        if let Some(Value::Object(cases)) = record.get("cases") {
            out.insert(
                "cases".into(),
                Value::Object(cases.iter().map(|(key, case)| (key.clone(), canonical_branches(case, source_module, canonical_kind))).collect()),
            );
        }
        return Value::Object(out);
    }
    match record.get("kind").and_then(Value::as_str) {
        Some(kind) => {
            let mut out = record.clone();
            out.insert("kind".into(), Value::String(canonical_kind(kind, source_module)));
            Value::Object(out)
        }
        None => value.clone(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reads_the_dotted_entries_only() {
        let specs = re_export_specs_from_exports("Api", &[json!("Domain.store"), json!("local"), json!("Self.own"), json!(5)]);
        assert_eq!(specs, [ReExportSpec { module: "Api".into(), alias: "Domain".into(), name: "store".into() }]);
    }

    #[test]
    fn forwards_a_re_export_through_two_hops_from_the_instance_its_alias_reaches() {
        let mut result = vec![
            json!({ "kind": "Self.Store", "metadata": { "name": "store", "module": "Domain", "forwardedExport": true, "importPath": ["E", "Api", "Domain"] } }),
            json!({ "kind": "Self.Store", "metadata": { "name": "store", "module": "Domain", "forwardedExport": true, "importPath": ["X", "Domain"] } }),
        ];
        let specs = [
            ReExportSpec { module: "Edge".into(), alias: "Api".into(), name: "store".into() },
            ReExportSpec { module: "Api".into(), alias: "Domain".into(), name: "store".into() },
        ];
        let alias_to_module = |module: &str, alias: &str| match (module, alias) {
            ("Api", "Domain") => Some("Domain".to_string()),
            ("Edge", "Api") => Some("Api".to_string()),
            _ => None,
        };
        let paths = |module: &str| match module {
            "Api" => Some(vec![vec!["E".to_string(), "Api".to_string()]]),
            "Edge" => Some(vec![vec!["E".to_string()]]),
            _ => None,
        };
        forward_re_export_manifests(&mut result, &specs, &alias_to_module, &paths, &|_| false);
        let copies: Vec<(String, String, Value)> = result[2..]
            .iter()
            .map(|m| (m["kind"].as_str().unwrap().into(), m["metadata"]["module"].as_str().unwrap().into(), m["metadata"]["importPath"].clone()))
            .collect();
        assert_eq!(copies, [("Domain.Store".into(), "Api".into(), json!(["E", "Api"])), ("Domain.Store".into(), "Edge".into(), json!(["E"]))]);
        assert_eq!(result[3]["metadata"]["declaringModule"], "Domain");
    }

    #[test]
    fn forwards_a_choice_as_itself_with_the_re_exports_stamps() {
        let mut result = vec![json!({
            "__expand": "if", "if": true, "then": { "kind": "Self.Store" },
            "metadata": { "name": "store", "module": "Domain", "forwardedExport": true }
        })];
        let specs = [ReExportSpec { module: "Api".into(), alias: "Domain".into(), name: "store".into() }];
        forward_re_export_manifests(&mut result, &specs, &|_, alias| (alias == "Domain").then(|| "Domain".to_string()), &|_| None, &|_| false);
        assert_eq!(result[1]["then"]["kind"], "Domain.Store");
        assert_eq!(result[1]["metadata"]["module"], "Domain");
        assert_eq!(result[1]["metadata"]["reExport"], json!({ "name": "store", "module": "Api", "declaringModule": "Domain" }));
    }
}
