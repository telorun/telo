//! Whether a manifest in a consumer's analysis is a DEPENDENCY's code. Mirrors
//! `../../nodejs/src/forwarded-declaration.ts`: three stamps say so, kept apart on purpose —
//! `forwardedExport` (an imported library's exported instance), `forwardedInternal` (a
//! declaration pulled out of one, or a resource its expressions call through `Self`) and
//! `forwardedShape` (a named shape a forwarded contract names).

use serde_json::Value;

fn stamp(manifest: &Value, key: &str) -> bool {
    manifest.get("metadata").and_then(|metadata| metadata.get(key)) == Some(&Value::Bool(true))
}

pub fn is_forwarded_declaration(manifest: &Value) -> bool {
    stamp(manifest, "forwardedExport") || stamp(manifest, "forwardedInternal") || stamp(manifest, "forwardedShape")
}

/// Only a shape forwarded for a dependency's contract.
pub fn is_forwarded_shape(manifest: &Value) -> bool {
    stamp(manifest, "forwardedShape")
}

/// Only an exported instance.
pub fn is_forwarded_export(manifest: &Value) -> bool {
    stamp(manifest, "forwardedExport")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reads_each_stamp_apart() {
        let shape = json!({ "metadata": { "forwardedShape": true } });
        assert!(is_forwarded_declaration(&shape) && is_forwarded_shape(&shape) && !is_forwarded_export(&shape));
        let export = json!({ "metadata": { "forwardedExport": true } });
        assert!(is_forwarded_declaration(&export) && is_forwarded_export(&export));
        assert!(is_forwarded_declaration(&json!({ "metadata": { "forwardedInternal": true } })));
        assert!(!is_forwarded_declaration(&json!({ "metadata": { "forwardedExport": "yes" } })));
    }
}
