//! The kind an author most likely meant, offered beside `UNDEFINED_KIND`. Mirrors
//! `../../nodejs/src/kind-suggest.ts`.

use indexmap::IndexSet;

use crate::alias_resolver::AliasResolver;
use crate::definition_registry::DefinitionRegistry;
use crate::instantiable_kind::is_instantiable_definition;
use crate::levenshtein::distance_utf16;

/// User-facing root kinds that are always legal regardless of imports.
const ROOT_KINDS: [&str; 4] = ["Telo.Application", "Telo.Library", "Telo.Import", "Telo.Definition"];

/// The kinds an author can write in this scope: the root kinds, and `<alias>.<Name>` for every
/// instantiable registered definition and every alias naming its module — never the canonical
/// form, which nobody types.
pub fn compute_valid_user_facing_kinds(aliases: &AliasResolver, defs: &DefinitionRegistry) -> Vec<String> {
    let mut out: IndexSet<String> = ROOT_KINDS.iter().map(|kind| kind.to_string()).collect();
    for kind in defs.kinds() {
        if !is_instantiable_definition(defs.resolve(kind)) {
            continue;
        }
        let Some((module, type_name)) = kind.split_once('.') else { continue };
        for alias in aliases.aliases_for(module) {
            out.insert(format!("{alias}.{type_name}"));
        }
    }
    out.into_iter().collect()
}

/// The closest user-facing kind to `bad_kind` within an edit-distance threshold, or `None` when
/// nothing is close enough or two candidates tie. Case-sensitive; lengths and distances count
/// UTF-16 code units, as Node's do.
pub fn compute_suggest_kind(bad_kind: &str, aliases: &AliasResolver, defs: &DefinitionRegistry) -> Option<String> {
    if bad_kind.is_empty() {
        return None;
    }
    let threshold = 3.min(bad_kind.encode_utf16().count() / 3);
    if threshold < 1 {
        return None;
    }
    let mut best: Option<String> = None;
    let mut best_distance = threshold + 1;
    let mut tied = false;
    for candidate in compute_valid_user_facing_kinds(aliases, defs) {
        let d = distance_utf16(bad_kind, &candidate);
        if d < best_distance {
            best = Some(candidate);
            best_distance = d;
            tied = false;
        } else if d == best_distance {
            tied = true;
        }
    }
    if tied || best_distance > threshold {
        return None;
    }
    best
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::kind_declaration::kind_declaration_of;
    use serde_json::json;

    #[test]
    fn suggests_the_one_close_kind_in_the_authors_spelling() {
        let thing = json!({ "kind": "Telo.Definition", "metadata": { "name": "Thing" }, "capability": "Telo.Invocable" });
        let store = json!({ "kind": "Telo.Abstract", "metadata": { "name": "Thong" }, "capability": "Telo.Invocable" });
        let mut defs = DefinitionRegistry::new();
        defs.register(kind_declaration_of(&thing).unwrap().declared_in(Some("app"), None));
        defs.register(kind_declaration_of(&store).unwrap().declared_in(Some("app"), None));
        let mut aliases = AliasResolver::new();
        aliases.register_ungated_alias("Self", "app");
        // The abstract `Self.Thong` is no candidate, so `Self.Thing` stands alone.
        assert_eq!(compute_suggest_kind("Self.Thng", &aliases, &defs).as_deref(), Some("Self.Thing"));
        assert_eq!(compute_suggest_kind("Telo.Libary", &aliases, &defs).as_deref(), Some("Telo.Library"));
        assert_eq!(compute_suggest_kind("Nope.Thing", &aliases, &defs), None);
        // Too short to measure.
        assert_eq!(compute_suggest_kind("Ab", &aliases, &defs), None);
    }

    #[test]
    fn suggests_nothing_on_a_tie() {
        let a = json!({ "kind": "Telo.Definition", "metadata": { "name": "Ab1" }, "capability": "Telo.Invocable" });
        let b = json!({ "kind": "Telo.Definition", "metadata": { "name": "Ab2" }, "capability": "Telo.Invocable" });
        let mut defs = DefinitionRegistry::new();
        defs.register(kind_declaration_of(&a).unwrap().declared_in(Some("m"), None));
        defs.register(kind_declaration_of(&b).unwrap().declared_in(Some("m"), None));
        let mut aliases = AliasResolver::new();
        aliases.register_ungated_alias("Self", "m");
        assert_eq!(compute_suggest_kind("Self.Ab3", &aliases, &defs), None);
    }
}
