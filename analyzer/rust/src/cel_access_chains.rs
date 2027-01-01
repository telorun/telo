//! What a manifest's CEL reads, as opposed to what its slots reference. A PARTIAL twin of
//! `../../nodejs/src/cel-access-chains.ts`: the qualified module calls a manifest's values make
//! (`moduleCallSites`, `moduleCallsInSource`), which flatten and the call graph follow, and the
//! access chains an expression reads (`accessChains`, `celResourceReads`), which order what reads
//! them. `readSourcesOf`, which also reads what a `!path` names, is owed to 3c-11 with the module
//! graph's data edges.

use std::collections::HashSet;

use indexmap::IndexSet;
use serde_json::Value;
use telo_templating::builtins::cel_expressions_of;
use telo_templating::cel::analyze::extract_access_chains;
use telo_templating::cel::module_call::{cel_namespace_names, module_call_names};
use telo_templating::tagged_sentinel_parts;
use telorun_cel::{parse_expression, ParseExpressionOptions};
use telorun_sdk_core::manifest_path::append_concrete_key;

use crate::scope_members::{own_tagged_values, NO_SCOPE_MEMBERS};

/// One qualified module call and the path of the value that makes it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ModuleCallSite {
    /// `routes[0].handler`.
    pub path: String,
    pub call: String,
}

/// The qualified module calls an expression makes, or none when it does not parse. A source that
/// spells none of the names makes none of the calls, so it is not parsed.
pub fn module_calls_in_source(source: &str, module_names: &HashSet<String>) -> Vec<String> {
    if !module_names.iter().any(|name| source.contains(name.as_str())) {
        return Vec::new();
    }
    let mut namespaces: Vec<String> = cel_namespace_names(module_names).into_iter().collect();
    namespaces.sort();
    let Ok(parsed) = parse_expression(source, &ParseExpressionOptions { namespaces, ..Default::default() }) else { return Vec::new() };
    if parsed.diagnostic.is_some() {
        return Vec::new();
    }
    let unique: IndexSet<String> = module_call_names(&parsed.root).into_iter().collect();
    unique.into_iter().collect()
}

/// The access chains an expression reads, or none when it does not parse. No module name is given, so
/// a call through one reads as a chain rooted at it.
pub fn access_chains(source: &str) -> Vec<Vec<String>> {
    match parse_expression(source, &ParseExpressionOptions::default()) {
        Ok(parsed) if parsed.diagnostic.is_none() => extract_access_chains(&parsed.root),
        _ => Vec::new(),
    }
}

/// The bare resource names the expressions of `value` read through `resources.<name>`, each once.
pub fn cel_resource_reads(value: &Value) -> Vec<String> {
    let mut names: IndexSet<String> = IndexSet::new();
    for (_, tagged) in own_tagged_values(value, &NO_SCOPE_MEMBERS, &|_| true) {
        let Some((engine, source)) = tagged_sentinel_parts(tagged) else { continue };
        for chain in cel_expressions_of(engine, source).iter().flat_map(|expression| access_chains(expression)) {
            if let [root, name, ..] = chain.as_slice() {
                if root == "resources" && !name.is_empty() {
                    names.insert(name.clone());
                }
            }
        }
    }
    names.into_iter().collect()
}

/// Every module call a manifest's values make, once per value and qualified name: a compiled
/// value's own `calls`, a `!cel` sentinel's read against `module_names`. A plain string is never
/// an expression.
pub fn module_call_sites(manifest: &Value, module_names: &HashSet<String>) -> Vec<ModuleCallSite> {
    let mut out = Vec::new();
    visit(manifest, String::new(), module_names, &mut out);
    out
}

fn record(path: &str, calls: impl IntoIterator<Item = String>, out: &mut Vec<ModuleCallSite>) {
    let unique: IndexSet<String> = calls.into_iter().collect();
    out.extend(unique.into_iter().map(|call| ModuleCallSite { path: path.to_string(), call }));
}

fn visit(value: &Value, path: String, module_names: &HashSet<String>, out: &mut Vec<ModuleCallSite>) {
    if value.get("__compiled") == Some(&Value::Bool(true)) {
        if let Some(calls) = value.get("calls").and_then(Value::as_array) {
            record(&path, calls.iter().filter_map(Value::as_str).map(str::to_string), out);
        }
        return;
    }
    if let Some((engine, source)) = tagged_sentinel_parts(value) {
        let calls = cel_expressions_of(engine, source).iter().flat_map(|expression| module_calls_in_source(expression, module_names)).collect::<Vec<_>>();
        record(&path, calls, out);
        return;
    }
    match value {
        Value::Array(items) => {
            for (index, item) in items.iter().enumerate() {
                visit(item, format!("{path}[{index}]"), module_names, out);
            }
        }
        Value::Object(map) => {
            for (key, child) in map {
                visit(child, append_concrete_key(&path, key), module_names, out);
            }
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use telo_templating::make_tagged_sentinel;

    #[test]
    fn reads_each_resource_an_expression_names_once() {
        let value = json!({
            "url": make_tagged_sentinel("cel", "resources.db.url + resources.db.name"),
            "text": make_tagged_sentinel("interpolate", "${{ resources.cache.status.port }} ${{ resources }}"),
            "plain": "resources.other.url",
        });
        assert_eq!(cel_resource_reads(&value), ["db", "cache"]);
    }

    #[test]
    fn reads_the_module_calls_of_each_expression_and_compiled_value() {
        let names = HashSet::from(["Self".to_string(), "Billing".to_string()]);
        let manifest = json!({
            "body": make_tagged_sentinel("cel", "Self.total(x) + Billing.tax(x) + Self.total(y)"),
            "other": { "__compiled": true, "calls": ["Billing.round"] },
            "text": "Self.total(x)",
            "method": make_tagged_sentinel("cel", "x.size()"),
        });
        let sites: Vec<(String, String)> = module_call_sites(&manifest, &names).into_iter().map(|site| (site.path, site.call)).collect();
        assert_eq!(
            sites,
            [("body".into(), "Self.total".into()), ("body".into(), "Billing.tax".into()), ("other".into(), "Billing.round".into())]
        );
    }
}
