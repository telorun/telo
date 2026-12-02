//! Choices (`!if` / `!switch`) expanded per configuration. A PARTIAL twin of
//! `../../nodejs/src/choice-expansion.ts`: only the mark a stand-in declaration carries — the
//! name of a declaration a choice nothing decides stands in for — and its test, which the
//! declared-definition reader asks. This analysis expands no choice, so it makes no stand-in;
//! the expansion is owed to the slice porting configurations, with the rest of that file.

use serde_json::Value;

/// The `metadata` key marking a stand-in declaration.
pub const STAND_IN_MARK: &str = "xTeloStandIn";

/// A declaration a choice nothing decides stands in for: its name, no kind.
pub fn is_stand_in_declaration(manifest: &Value) -> bool {
    manifest.get("metadata").and_then(|metadata| metadata.get(STAND_IN_MARK)) == Some(&Value::Bool(true))
}
