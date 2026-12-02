//! Whether a document is the entry's own to report. Mirrors `../../nodejs/src/entry-ownership.ts`:
//! it carries no module stamp, or its stamp names a module whose module document is in the
//! analysed set; a dependency's documents are stamped with a module whose document is not.

use std::collections::HashSet;

pub fn is_entry_owned(module: Option<&str>, root_modules: &HashSet<String>) -> bool {
    module.is_none_or(|module| root_modules.contains(module))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn owns_the_root_modules_documents_and_unstamped_ones() {
        let roots: HashSet<String> = ["App".to_string()].into();
        assert!(is_entry_owned(None, &roots) && is_entry_owned(Some("App"), &roots));
        assert!(!is_entry_owned(Some("Lib"), &roots));
    }
}
