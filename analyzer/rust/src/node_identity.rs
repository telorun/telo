//! The identity of a module-level declaration, whichever graph holds it: its module, the import path
//! of its module's instance, its kind and its name. A PARTIAL twin of
//! `../../nodejs/src/node-identity.ts`: a node here is its parts, where Node joins them into one text,
//! and a scope member is known by its holder (`call_graph`); its id over every configuration
//! (`scopedMemberId`) is owed to 3e-19.

use serde_json::Value;

use crate::scoped_name_resolver::import_path_of;
use crate::types::{kind_of, name_of};

/// One module-level declaration.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct NodeId {
    /// The identity of the module declaring it, as its `metadata.module` carries it: empty for the
    /// entry's own module document, which writes none where its name is its identity.
    pub module: String,
    /// The import aliases reaching its module's instance; empty for a declaration of the ordered
    /// module's own, and for one of a library imported once.
    pub import_path: Vec<String>,
    /// Its kind as its document spells it.
    pub kind: String,
    /// Its name; an import's is its alias.
    pub name: String,
}

/// `nodeIdFor`: a resource name is module-scoped, so the module, and its instance where it has
/// several, are part of what a declaration is.
pub fn node_id_for(manifest: &Value) -> NodeId {
    NodeId {
        module: manifest.pointer("/metadata/module").and_then(Value::as_str).unwrap_or_default().to_string(),
        import_path: import_path_of(Some(manifest)).unwrap_or_default(),
        kind: kind_of(manifest).unwrap_or_default().to_string(),
        name: name_of(manifest).unwrap_or_default().to_string(),
    }
}
