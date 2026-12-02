//! A library's `resources:` block — the instances it requires from whoever imports it. A
//! PARTIAL twin of `../../nodejs/src/resource-input.ts`: only the marker a synthesized
//! kind-only declaration standing in for an entry carries, and its test, which the
//! declared-definition reader asks. The block's reader and the stand-ins are owed to the slice
//! porting library resource inputs, with the rest of that file.

use serde_json::Value;

/// The `metadata` key marking a stand-in for a `resources:` entry.
pub const INJECTED: &str = "xTeloInjected";

/// True when `manifest` is a synthesized declaration standing in for a library's
/// `resources:` entry rather than a resource the author declared.
pub fn is_injected_declaration(manifest: &Value) -> bool {
    manifest.get("metadata").and_then(|metadata| metadata.get(INJECTED)) == Some(&Value::Bool(true))
}
