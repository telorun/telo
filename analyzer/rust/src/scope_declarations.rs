//! The execution scopes one resource declares — the `x-telo-scope` arrays it holds — read off the
//! concrete sites of its kind's reach. A PARTIAL twin of `../../nodejs/src/scope-declarations.ts`:
//! the declared scopes, which place a scope encloses, its members, and the scopes an extracted
//! declaration is written inside and not created in, with what a reader of one's name is told. The
//! CEL scope a read sees (`celScopeHolder`, `celScopeAt`) is owed to 3c-9 and the scope reads,
//! which the annotation-reads table holds, to 3e-19.

use serde_json::{json, Value};
use telo_templating::ref_sentinel_source;

use crate::definition_reference_reach::Site;
use crate::kind_spelling::printed_kind_in;
use crate::resolved_reference::is_inline_declaration;
use crate::resource_rule::pointer_segments;
use crate::scope_annotation::read_scope_annotation;
use crate::value_schema_walk::PathSegment;

/// One declared scope: the array a scope run creates, and where its names resolve.
#[derive(Debug, Clone)]
pub struct DeclaredScope {
    /// Concrete path of the scope slot on its resource (`with`).
    pub path: String,
    pub keys: Vec<PathSegment>,
    /// The declaration array, as the sites were enumerated over.
    pub declarations: Vec<Value>,
    /// Every region its names resolve in, as keys from the resource root.
    pub regions: Vec<Vec<String>>,
    pub opened_by_dispatch: bool,
}

/// Every scope a resource declares, from its concrete sites, in reach order. A scope slot left
/// unset declares nothing.
pub fn declared_scopes(sites: &[Site]) -> Vec<DeclaredScope> {
    let mut out = Vec::new();
    for site in sites {
        let Value::Array(declarations) = &site.data else { continue };
        if site.scopes.is_empty() {
            continue;
        }
        let mut regions: Vec<Vec<String>> = Vec::new();
        let mut opened_by_dispatch = false;
        for scope in &site.scopes {
            let annotation = read_scope_annotation(scope);
            opened_by_dispatch |= annotation.opened_by_dispatch;
            for pointer in &annotation.regions {
                let pointer = if pointer.starts_with('/') { pointer.clone() } else { format!("/{pointer}") };
                if let Some(keys) = pointer_segments(&pointer).filter(|keys| !regions.contains(keys)) {
                    regions.push(keys);
                }
            }
        }
        out.push(DeclaredScope {
            path: site.path.clone(),
            keys: site.keys.clone(),
            declarations: declarations.clone(),
            regions,
            opened_by_dispatch,
        });
    }
    out
}

/// A key as text: an index and the name spelling it are one key.
pub fn key_text(key: &PathSegment) -> String {
    match key {
        PathSegment::Key(key) => key.clone(),
        PathSegment::Index(index) => index.to_string(),
    }
}

/// True when `keys` is `prefix` or lies beneath it; an index matches the segment spelling it.
pub fn keys_under(keys: &[PathSegment], prefix: &[PathSegment]) -> bool {
    prefix.len() <= keys.len() && prefix.iter().zip(keys).all(|(a, b)| key_text(a) == key_text(b))
}

/// True when the concrete place `keys` lies inside one of the scope's regions.
pub fn scope_encloses(scope: &DeclaredScope, keys: &[PathSegment]) -> bool {
    scope.regions.iter().any(|region| region.len() <= keys.len() && region.iter().zip(keys).all(|(a, b)| *a == key_text(b)))
}

/// True when a scope array entry is an inline resource declaration with a name.
pub fn is_scope_member(value: &Value) -> bool {
    value.is_object()
        && ref_sentinel_source(value).is_none()
        && is_inline_declaration(value)
        && value.get("metadata").and_then(|metadata| metadata.get("name")).is_some_and(Value::is_string)
}

/// The names of a scope array's members, in written order.
pub fn member_names(declarations: &[Value]) -> Vec<String> {
    declarations
        .iter()
        .filter(|entry| is_scope_member(entry))
        .filter_map(|entry| entry["metadata"]["name"].as_str().map(str::to_string))
        .collect()
}

/// A scope an extracted declaration is written inside and not created in: its owner, its field
/// and every name it declares, as `xTeloOrigin.outsideScopes` records it.
pub fn outside_scope(owner_kind: &str, owner_name: &str, field: &str, names: Vec<String>) -> Value {
    json!({ "ownerKind": owner_kind, "ownerName": owner_name, "field": field, "names": names })
}

/// Why `name`, declared in `scope` ([`outside_scope`]), is out of reach of a declaration of module
/// `reader`.
pub fn out_of_reach_sentence(name: &str, scope: &Value, reader: Option<&str>) -> String {
    let text = |key: &str| scope.get(key).and_then(Value::as_str).unwrap_or_default();
    let (owner, field) = (text("ownerName"), text("field"));
    format!(
        "'{name}' is declared in '{field}:' of {}/{owner}, but this inline declaration is created where '{owner}' is declared, outside that scope. \
         Declare it under '{field}:' with a name of its own and point at it with '!ref'.",
        printed_kind_in(text("ownerKind"), reader)
    )
}

/// The scopes recorded as out of reach for an extracted declaration.
pub fn outside_scopes_of(manifest: &Value) -> &[Value] {
    manifest.pointer("/metadata/xTeloOrigin/outsideScopes").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default()
}
