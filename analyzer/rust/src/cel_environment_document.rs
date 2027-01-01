//! The `Telo.CelEnvironment` document. A PARTIAL twin of
//! `../../nodejs/src/cel-environment-document.ts`: only the document's kind and its test, which
//! the kind-declaration reader asks. Reading the environment it declares, with the rest of that file, is
//! owed to slice 47, which types the fields delegated to one.

use serde_json::Value;

/// The document kind declaring an evaluator outside the kernel.
pub const CEL_ENVIRONMENT_KIND: &str = "Telo.CelEnvironment";

pub fn is_cel_environment_doc(doc: &Value) -> bool {
    doc.get("kind").and_then(Value::as_str) == Some(CEL_ENVIRONMENT_KIND)
}
