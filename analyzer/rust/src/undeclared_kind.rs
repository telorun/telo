//! A kind spelled through an import whose module does not declare it. Mirrors
//! `../../nodejs/src/undeclared-kind.ts`: kind resolution asks whether the target module declares
//! the kind before it asks whether the module exports it, so an undeclared one is
//! `UNDEFINED_KIND` and `KIND_NOT_EXPORTED` is only for a kind the module declares and withholds.
//! Shared by the analyzer's emitter and the kernel's resolution, so both word the refusal alike.

use serde_json::Value;

use crate::kind_spelling::printed_module_name;
use crate::library_migrations::declaration::{read_library_migrations, root_kind_written};

/// The reason of the target library's migration that removes `name` — one of its rules
/// rewriting the type writes `kind:` at its root — or `None`.
pub fn removed_kind_reason(module_doc: Option<&Value>, name: &str) -> Option<String> {
    let module_doc = module_doc?;
    read_library_migrations(module_doc)
        .into_iter()
        .find(|migration| migration.rules.iter().any(|rule| rule.rewrite == name && root_kind_written(rule).is_some()))
        .map(|migration| migration.reason)
}

/// The refusal of `kind`, written as the author spelled it, whose module `module` declares no
/// kind `name`.
pub fn undeclared_kind_message(kind: &str, module: &str, name: &str, reason: Option<&str>) -> String {
    let removed = reason.map(|reason| format!(" It was removed: {reason}")).unwrap_or_default();
    format!("No Telo.Definition found for kind '{kind}': module '{}' declares no kind '{name}'.{removed}", printed_module_name(module))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn names_the_module_and_the_missing_kind() {
        assert_eq!(
            undeclared_kind_message("Lib.Gone", "GatedLib", "Gone", None),
            "No Telo.Definition found for kind 'Lib.Gone': module 'GatedLib' declares no kind 'Gone'."
        );
        assert_eq!(
            undeclared_kind_message("Lib.Gone", "GatedLib", "Gone", Some("Use Lib.New.")),
            "No Telo.Definition found for kind 'Lib.Gone': module 'GatedLib' declares no kind 'Gone'. It was removed: Use Lib.New."
        );
    }

    #[test]
    fn reads_the_reason_of_the_migration_removing_the_kind() {
        let library = json!({
            "kind": "Telo.Library",
            "metadata": { "name": "Lib" },
            "migrations": {
                "LIB_GONE_REMOVED": {
                    "severity": "warning",
                    "reason": "Gone is now New.",
                    "rules": [{ "rewrite": "Self.Gone", "match": {}, "set": { "kind": "Self.New" } }]
                },
                "LIB_OLD_FIELD": {
                    "severity": "warning",
                    "reason": "A field moved.",
                    "rules": [{ "rewrite": "Self.Old", "match": {}, "remove": ["/legacy"] }]
                }
            }
        });
        assert_eq!(removed_kind_reason(Some(&library), "Gone").as_deref(), Some("Gone is now New."));
        assert_eq!(removed_kind_reason(Some(&library), "Old"), None, "a rule writing no kind removes nothing");
        assert_eq!(removed_kind_reason(None, "Gone"), None);
    }
}
