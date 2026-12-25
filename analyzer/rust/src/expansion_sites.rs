//! PARTIAL twin of `../../nodejs/src/expansion-sites.ts`: `expansionCovers` over the entry's own
//! documents. Node refuses an expansion construct (`!if`, `!switch`, `!for-each`, a `...` splice)
//! written where nothing expands it — anywhere in a kind document but its template body — and that
//! refusal is the one report of what is found at or beneath the construct, the template body of a
//! definition whose `schema:` holds one included. The refusals themselves
//! (`BRANCH_POSITION_INVALID` and the shapes a position asks for) are owed by 3e-19 "choices,
//! configurations and expansion"; until then every construct covers here, one that stands where it
//! is expanded too, since only that slice tells the two apart.

use std::collections::HashMap;

use serde_json::Value;
use telo_templating::{expansion_tag_of, is_tagged_sentinel, SPLICE_KEY};
use telorun_sdk_core::append_concrete_key;

use crate::finishing_pipeline::cover_key;
use crate::kind_declaration::DEFINITION_KIND;
use crate::placement::PlacedDiagnostic;
use crate::system_kinds::is_module_document;
use crate::template_body::TEMPLATE_BODY_FIELDS;
use crate::types::{kind_of, name_of};
use crate::validate_requires::SourcedDocument;

/// The path of each outermost expansion construct beneath `value`, below no other tagged value.
fn construct_paths(value: &Value, path: &str, out: &mut Vec<String>) {
    if expansion_tag_of(value).is_some() {
        out.push(path.to_string());
        return;
    }
    match value {
        Value::Object(map) if !is_tagged_sentinel(value) => {
            for (key, member) in map {
                let at = append_concrete_key(path, key);
                if key == SPLICE_KEY {
                    out.push(at);
                } else {
                    construct_paths(member, &at, out);
                }
            }
        }
        Value::Array(items) => items.iter().enumerate().for_each(|(index, item)| construct_paths(item, &format!("{path}[{index}]"), out)),
        _ => {}
    }
}

/// Every place of `document` a finding is not made at or beneath.
fn covered_paths(document: &Value) -> Vec<String> {
    let mut paths = Vec::new();
    construct_paths(document, "", &mut paths);
    if kind_of(document) == Some(DEFINITION_KIND) && paths.iter().any(|path| is_at_or_under(path, "schema")) {
        paths.extend(TEMPLATE_BODY_FIELDS.iter().map(|field| field.to_string()));
    }
    paths
}

fn is_at_or_under(path: &str, prefix: &str) -> bool {
    path.strip_prefix(prefix).is_some_and(|rest| prefix.is_empty() || rest.is_empty() || rest.starts_with(['.', '[']))
}

/// `placed` parted into the findings standing outside every expansion construct of the document of
/// `documents` they are about — a module document's own entries, which name no resource, included —
/// and those at or beneath one.
pub fn outside_expansions(
    placed: Vec<PlacedDiagnostic>,
    documents: &[SourcedDocument],
) -> (Vec<PlacedDiagnostic>, Vec<PlacedDiagnostic>) {
    let mut covered: HashMap<String, Vec<String>> = HashMap::new();
    for document in documents {
        // A choice of whole documents is named by its tag, and holds everything found in it.
        if let (None, Some(tag)) = (kind_of(document.manifest), expansion_tag_of(document.manifest)) {
            covered.entry(cover_key(Some(&format!("!{tag}")), name_of(document.manifest), Some(document.source))).or_default().push(String::new());
        }
        let Some(kind) = kind_of(document.manifest) else { continue };
        let paths = covered_paths(document.manifest);
        if paths.is_empty() {
            continue;
        }
        if is_module_document(kind) {
            covered.entry(cover_key(None, None, Some(document.source))).or_default().extend(paths.iter().cloned());
        }
        covered.entry(cover_key(Some(kind), name_of(document.manifest), Some(document.source))).or_default().extend(paths);
    }
    if covered.is_empty() {
        return (placed, Vec::new());
    }
    placed
        .into_iter()
        .partition(|finding| {
            let Some(data) = finding.diagnostic.data.as_ref() else { return true };
            let resource = data.resource.as_ref();
            let key = cover_key(resource.map(|r| r.kind.as_str()), resource.map(|r| r.name.as_str()), data.file_path.as_deref());
            let Some((path, prefixes)) = data.path.as_deref().zip(covered.get(&key)) else { return true };
            !prefixes.iter().any(|prefix| is_at_or_under(path, prefix))
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// The places a refused construct covers: its own, wherever it is written but beneath a
    /// computed value, and a definition's whole template body where its `schema:` holds one.
    #[test]
    fn a_construct_covers_its_place_and_one_in_a_schema_the_body() {
        let body = ["resources", "invoke", "run", "provide", "mount", "targets"];
        let choice = json!({ "__expand": "if", "if": true, "then": {} });
        let covered = |field: &str, value: Value| {
            let mut document = json!({ "kind": "Telo.Definition", "metadata": { "name": "K" } });
            document[field] = value;
            covered_paths(&document)
        };
        let with_body = |path: &str| std::iter::once(path).chain(body).map(str::to_string).collect::<Vec<_>>();
        assert_eq!(covered("schema", json!({ "properties": { "a": choice } })), with_body("schema.properties.a"));
        assert_eq!(covered("schema", json!({ "properties": { "...": [] } })), with_body("schema.properties...."));
        assert_eq!(covered("schema", json!({ "x": { "__tagged": true, "engine": "cel", "source": "1" } })), Vec::<String>::new());
        assert_eq!(covered("base", json!({ "a": [1, choice] })), ["base.a[1]"]);
    }
}
