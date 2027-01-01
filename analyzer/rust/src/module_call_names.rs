//! The names a module's CEL calls resolve through: its own `imports:` aliases, `Self`, its
//! `metadata.name` and `Telo`. Mirrors `../../nodejs/src/module-call-names.ts`: the set for one
//! module's documents, which flatten reads, and the sets per declaring module over a flattened set,
//! which the call graph reads.

use std::collections::{HashMap, HashSet};

use serde_json::Value;

use crate::kind_spelling::printed_module_name;
use crate::module_identity::module_identity_of_document;
use crate::module_imports::{declaring_module_key, module_imports, ROOT_MODULE_KEY};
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

/// The names per declaring module, over a flattened set.
pub struct ModuleCallNames(HashMap<String, HashSet<String>>);

impl ModuleCallNames {
    /// The entry's own modules share one scope, kept under [`ROOT_MODULE_KEY`] too: what a manifest
    /// carrying no module stamp is read in.
    pub fn of<'m>(manifests: impl IntoIterator<Item = &'m Value> + Clone) -> Self {
        let mut by_module: HashMap<String, HashSet<String>> = HashMap::new();
        fn names_for<'n>(by_module: &'n mut HashMap<String, HashSet<String>>, module: &str) -> &'n mut HashSet<String> {
            // A module calls itself by the name it writes, which its identity carries.
            by_module.entry(module.to_string()).or_insert_with(|| base_names(Some(&printed_module_name(module))))
        }
        let mut root_modules: HashSet<&str> = HashSet::new();
        for m in manifests.clone().into_iter().filter(|m| kind_of(m).is_some_and(is_module_document)) {
            let Some(module) = module_identity_of_document(m).filter(|module| !module.is_empty()) else { continue };
            root_modules.insert(module);
            names_for(&mut by_module, module);
        }
        for import in module_imports(manifests.clone()) {
            if let Some(module) = import.module {
                names_for(&mut by_module, &module).insert(import.alias.to_string());
            }
        }
        for owner in manifests.into_iter().map(declaring_module_key).filter(|owner| *owner != ROOT_MODULE_KEY) {
            names_for(&mut by_module, owner);
        }
        let mut root = names_for(&mut by_module, ROOT_MODULE_KEY).clone();
        root.extend(root_modules.iter().flat_map(|module| by_module[*module].iter().cloned()).collect::<Vec<_>>());
        for module in root_modules {
            names_for(&mut by_module, module).extend(root.iter().cloned());
        }
        by_module.insert(ROOT_MODULE_KEY.to_string(), root);
        ModuleCallNames(by_module)
    }

    /// The names in force for `manifest`, one of the set.
    pub fn in_force(&self, manifest: &Value) -> &HashSet<String> {
        self.0.get(declaring_module_key(manifest)).unwrap_or_else(|| &self.0[ROOT_MODULE_KEY])
    }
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
        let set = [
            docs[0].clone(),
            json!({ "kind": "Telo.Import", "metadata": { "name": "Lib", "module": "Other" } }),
            json!({ "kind": "Lib.Thing", "metadata": { "name": "thing" } }),
        ];
        let by_module = ModuleCallNames::of(&set);
        assert!(by_module.in_force(&set[2]).contains("Money") && !by_module.in_force(&set[2]).contains("Lib"));
        assert!(by_module.in_force(&set[1]).contains("Lib") && !by_module.in_force(&set[1]).contains("Money"));
        let inherited = HashSet::from(["Outer".to_string()]);
        assert_eq!(module_call_names_of_file(&[], Some(&inherited)), inherited);
    }
}
