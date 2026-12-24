//! What a schema node says of a host path: whether it holds one, what its path
//! names (`entry: file | directory`), the media type its file holds
//! (`mediaType`), the entries its directory holds (`contains`) and the anchor that applies to a given text. Mirrors the slot readers of `../../nodejs/src/host-path-slot.ts`, and the
//! host-path inputs of a module document (`hostPathInputs`), which flatten stamps on an import;
//! of the static findings built on them only a schema default's (`validate_host_path_defaults.rs`)
//! has a Rust counterpart.

use serde_json::{Map, Value};
use telorun_sdk_core::value_type::{
    host_anchor_of, host_contains_of, host_entry_of, host_media_type_mismatch, host_media_type_of,
    HostMediaTypeMismatch,
};

use crate::schema_compat::union_branches;

/// Whether a schema node holds a `Telo.HostPath` — declared on the node itself,
/// or as a branch of a union beside non-path readings (`anyOf: [{ const:
/// ":memory:" }, { x-telo-type: Telo.HostPath }]`).
pub fn holds_host_path(schema: &Value) -> bool {
    host_anchor_of(schema).is_some()
        || union_branches(schema)
            .unwrap_or_default()
            .into_iter()
            .any(|branch| host_anchor_of(branch).is_some())
}

/// What a host-path node says its path names — the node's own, or a union's
/// host-path branch's — or `None` when it says nothing, which matches either.
pub fn host_entry_at(schema: &Value) -> Option<&'static str> {
    if host_anchor_of(schema).is_some() {
        return host_entry_of(schema);
    }
    union_branches(schema)?
        .into_iter()
        .find(|branch| host_anchor_of(branch).is_some())
        .and_then(host_entry_of)
}

/// A module document's `variables:` / `secrets:` entries holding a host path — what an importer
/// must supply as one — keyed `<block>.<name>`, each with the non-path constants it also
/// accepts and what its path names.
pub fn host_path_inputs(module_doc: &Value) -> Map<String, Value> {
    let mut inputs = Map::new();
    for block in ["variables", "secrets"] {
        let Some(entries) = module_doc.get(block).and_then(Value::as_object) else { continue };
        for (name, entry) in entries {
            if !entry.is_object() || !holds_host_path(entry) {
                continue;
            }
            let mut input = Map::new();
            let constants = union_branches(entry).unwrap_or_default().into_iter().filter_map(|branch| branch.get("const").filter(|value| value.is_string()).cloned());
            input.insert("constants".into(), Value::Array(constants.collect()));
            if let Some(kind) = host_entry_at(entry) {
                input.insert("entry".into(), Value::String(kind.to_string()));
            }
            if let Some(media_type) = host_media_type_at(entry) {
                input.insert("mediaType".into(), Value::String(media_type.to_string()));
            }
            if let Some(contains) = host_contains_at(entry) {
                input.insert("contains".into(), Value::Array(contains.into_iter().map(|name| Value::String(name.to_string())).collect()));
            }
            inputs.insert(format!("{block}.{name}"), Value::Object(input));
        }
    }
    inputs
}

/// The node declaring a host path — the node itself, or a union's host-path branch.
fn host_path_node(schema: &Value) -> Option<&Value> {
    if host_anchor_of(schema).is_some() {
        return Some(schema);
    }
    union_branches(schema)?
        .into_iter()
        .find(|branch| host_anchor_of(branch).is_some())
}

/// The media type a host-path node says its file holds — the node's own, or a
/// union's host-path branch's — or `None` when it says nothing, which matches any.
pub fn host_media_type_at(schema: &Value) -> Option<&'static str> {
    host_path_node(schema).and_then(host_media_type_of)
}

/// A file's leading bytes judged against the media type its host-path node
/// declares, or `None` when it declares none or the head carries it.
pub fn host_media_type_mismatch_at(schema: &Value, head: &[u8]) -> Option<HostMediaTypeMismatch> {
    host_path_node(schema).and_then(|node| host_media_type_mismatch(node, head))
}

/// What a file the content refusal names holds: a media type (`None` when its
/// head carries no known one), or a directory.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HeldContent {
    MediaType(Option<&'static str>),
    Directory,
}

/// How a file's content refusal reads after its subject (`'tray.jpg'`), and the
/// media type the slot takes.
pub fn host_media_type_finding(subject: &str, found: HeldContent, declared: &str) -> String {
    let held = match found {
        HeldContent::Directory => "is a directory".to_string(),
        HeldContent::MediaType(Some(media_type)) => format!("is {media_type}"),
        HeldContent::MediaType(None) => "carries no known media type's signature".to_string(),
    };
    format!("{subject} {held}; this slot takes {declared}")
}

/// The entries a host-path node says its directory holds (`contains: [index.html]`)
/// — the node's own, or a union's host-path branch's — or `None` when it says
/// nothing, which requires none.
pub fn host_contains_at(schema: &Value) -> Option<Vec<&str>> {
    host_path_node(schema).and_then(host_contains_of)
}

/// What is at a path the contained-entries refusal names: a file, or a directory
/// missing some of the entries.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HeldChildren {
    File,
    Missing(Vec<String>),
}

/// How a contained-entries refusal reads after its subject (`'./splash'`), and
/// the entries the slot takes.
pub fn host_child_missing_finding(subject: &str, found: &HeldChildren, declared: &[&str]) -> String {
    let quoted = |entries: &mut dyn Iterator<Item = &str>| entries.map(|entry| format!("'{entry}'")).collect::<Vec<_>>().join(", ");
    let held = match found {
        HeldChildren::File => "is a file".to_string(),
        HeldChildren::Missing(missing) => format!("holds no {}", quoted(&mut missing.iter().map(String::as_str))),
    };
    format!("{subject} {held}; this slot takes a directory holding {}", quoted(&mut declared.iter().copied()))
}

/// How a host entry reads in a message.
pub fn describe_host_entry(entry: &str) -> &'static str {
    if entry == "directory" {
        "a directory"
    } else {
        "a file"
    }
}

/// The `fromHost` anchor that applies to `text` at this node, or `None` when the
/// text is not a host path here: the node's own anchor, or — at a union — the
/// host-path branch's, unless the text is exactly what a constant branch names
/// (`":memory:"` is not a path beside one).
pub fn host_anchor_for(schema: &Value, text: &str) -> Option<&'static str> {
    if let Some(own) = host_anchor_of(schema) {
        return Some(own);
    }
    let branches = union_branches(schema).unwrap_or_default();
    if branches
        .iter()
        .any(|branch| branch.get("const").and_then(Value::as_str) == Some(text))
    {
        return None;
    }
    branches.into_iter().find_map(host_anchor_of)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn sqlite_file() -> Value {
        json!({
            "anyOf": [
                { "const": ":memory:" },
                { "type": "string", "x-telo-type": { "name": "Telo.HostPath", "entry": "file" } }
            ]
        })
    }

    #[test]
    fn names_each_module_input_holding_a_host_path() {
        let library = json!({ "variables": { "db": sqlite_file(), "name": { "type": "string" } }, "secrets": { "dir": { "x-telo-type": { "name": "Telo.HostPath", "entry": "directory" } } } });
        assert_eq!(
            Value::Object(host_path_inputs(&library)),
            json!({ "variables.db": { "constants": [":memory:"], "entry": "file" }, "secrets.dir": { "constants": [], "entry": "directory" } })
        );
    }

    #[test]
    fn reads_a_node_and_a_union_branch_alike() {
        let root = json!({ "type": "string", "x-telo-type": { "name": "Telo.HostPath", "entry": "directory" } });
        assert!(holds_host_path(&root));
        assert_eq!(host_entry_at(&root), Some("directory"));
        assert!(holds_host_path(&sqlite_file()));
        assert_eq!(host_entry_at(&sqlite_file()), Some("file"));
        assert_eq!(host_entry_at(&json!({ "x-telo-type": "Telo.HostPath" })), None);
        assert!(!holds_host_path(&json!({ "type": "string" })));
    }

    #[test]
    fn a_constant_beside_the_path_is_not_a_path() {
        assert_eq!(host_anchor_for(&sqlite_file(), ":memory:"), None);
        assert_eq!(host_anchor_for(&sqlite_file(), "/srv/app.db"), Some("working-directory"));
        assert_eq!(host_anchor_for(&json!({ "type": "string" }), "/srv"), None);
    }

    #[test]
    fn reads_a_media_type_through_a_union_branch() {
        let icon = json!({
            "anyOf": [
                { "const": "none" },
                { "type": "string", "x-telo-type": { "name": "Telo.HostPath", "entry": "file", "mediaType": "image/png" } }
            ]
        });
        assert_eq!(host_media_type_at(&icon), Some("image/png"));
        assert_eq!(host_media_type_at(&sqlite_file()), None);
        assert_eq!(
            host_media_type_mismatch_at(&icon, &[0xff, 0xd8, 0xff]).map(|m| m.found),
            Some(Some("image/jpeg"))
        );
        assert_eq!(
            host_media_type_finding("icon: 'tray.jpg'", HeldContent::MediaType(Some("image/jpeg")), "image/png"),
            "icon: 'tray.jpg' is image/jpeg; this slot takes image/png"
        );
    }

    #[test]
    fn describes_each_entry() {
        assert_eq!(describe_host_entry("directory"), "a directory");
        let page = json!({ "type": "string", "x-telo-type": { "name": "Telo.HostPath", "entry": "directory", "contains": ["index.html"] } });
        assert_eq!(host_contains_at(&page), Some(vec!["index.html"]));
        assert_eq!(host_contains_at(&sqlite_file()), None);
        assert_eq!(
            host_child_missing_finding("page: './splash'", &HeldChildren::Missing(vec!["index.html".into()]), &["index.html"]),
            "page: './splash' holds no 'index.html'; this slot takes a directory holding 'index.html'"
        );
        assert_eq!(describe_host_entry("file"), "a file");
    }
}
