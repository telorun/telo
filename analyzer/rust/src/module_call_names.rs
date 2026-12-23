//! The names a module's CEL calls resolve through: its own `imports:` aliases, `Self`, its
//! `metadata.name` and `Telo`. A PARTIAL twin of `../../nodejs/src/module-call-names.ts`:
//! `moduleCallNamesOfFile`, the set for one module's documents, which flatten reads. The set per
//! declaring module over a flattened set (`moduleCallNamesByModule`, `moduleCallNamesOf`) is owed
//! to 3c-11 with the module functions.

use std::collections::HashSet;

use serde_json::Value;

use crate::module_imports::module_imports;
use crate::system_kinds::is_module_document;
use crate::types::{kind_of, name_of};

/// The built-in namespace, ungated and available with no `imports:` entry.
pub const TELO_MODULE_NAME: &str = "Telo";

/// The alias a module always has for itself.
pub const SELF_ALIAS: &str = "Self";

fn base_names(module_name: Option<&str>) -> HashSet<String> {
    let mut names = HashSet::from([SELF_ALIAS.to_string(), TELO_MODULE_NAME.to_string()]);
    if let Some(name) = module_name.filter(|name| !name.is_empty()) {
        names.insert(name.to_string());
    }
    names
}

/// The names for the documents of one file, or of one module's files; `inherited` is the
/// including module's set, for a partial declaring no module document.
pub fn module_call_names_of_file<'m>(manifests: &'m [Value], inherited: Option<&HashSet<String>>) -> HashSet<String> {
    let Some(module_doc) = manifests.iter().find(|m| kind_of(m).is_some_and(is_module_document)) else {
        return inherited.cloned().unwrap_or_else(|| base_names(None));
    };
    let mut names = base_names(name_of(module_doc));
    names.extend(module_imports(manifests).into_iter().map(|import| import.alias.to_string()));
    names
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn names_self_telo_the_module_and_its_imports() {
        let docs = [json!({ "kind": "Telo.Library", "metadata": { "name": "Billing" }, "imports": { "Money": "./money" } })];
        let mut names: Vec<String> = module_call_names_of_file(&docs, None).into_iter().collect();
        names.sort();
        assert_eq!(names, ["Billing", "Money", "Self", "Telo"]);
        let inherited = HashSet::from(["Outer".to_string()]);
        assert_eq!(module_call_names_of_file(&[], Some(&inherited)), inherited);
    }
}
