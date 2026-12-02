//! Which definition a declaration's own checks are judged against: its kind resolved through the
//! scope that declared it, exactly as the kernel resolves it — or why it has none. Mirrors
//! `../../nodejs/src/declared-definition.ts`.

use std::collections::HashSet;

use indexmap::IndexMap;
use serde_json::Value;

use crate::alias_resolver::{scope_resolver_for_module, AliasResolver, KindResolution};
use crate::builtin_vocabulary::BUILTIN_VOCABULARY_KIND;
use crate::choice_expansion::is_stand_in_declaration;
use crate::definition_registry::DefinitionRegistry;
use crate::forwarded_declaration::is_forwarded_declaration;
use crate::inline_imports::IMPORT;
use crate::instantiable_kind::is_instantiable_definition;
use crate::kind_declaration::{Definition, ABSTRACT_KIND};
use crate::module_documents::StampedDocument;
use crate::resource_input::is_injected_declaration;
use crate::types::{kind_of, name_of};

/// One import of a set, as the module it loads sees it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Importer {
    pub alias: String,
    /// Whether the import is the entry's own.
    pub entry_scoped: bool,
}

/// Every import of a set, by the module it loads.
pub type ImportersByModule = IndexMap<String, Vec<Importer>>;

/// What the kind of a declaration resolves to, or why its own checks do not run.
#[derive(Debug)]
pub enum DeclaredDefinition<'r, 'd> {
    /// A stand-in, a forwarded export or an injected input: nothing of its own to judge.
    Skip,
    Missing { path: &'static str },
    /// A `Telo.Abstract`, held to the built-in schema alone.
    AbstractDocument,
    Gated { module: String, exported: Vec<String> },
    /// A kind spelled through an import whose module declares no such kind.
    Undeclared { module: String, name: String },
    /// A kind spelled by the canonical name of a module only an import loads.
    Unimported { prefix: String, own_aliases: Vec<String> },
    BuiltinVocabulary,
    Undefined,
    NotInstantiable {
        definition: &'r Definition<'d>,
        resolved_kind: Option<String>,
        scope_resolver: Option<&'r AliasResolver>,
    },
    Ok {
        definition: &'r Definition<'d>,
        resolved_kind: Option<String>,
        own_module: Option<String>,
        /// Whether the declaration is the entry's own, not an analysis-only view.
        entry_scoped: bool,
        scope_resolver: Option<&'r AliasResolver>,
    },
}

pub struct DeclaredDefinitionScope<'r, 'd> {
    pub defs: &'r DefinitionRegistry<'d>,
    pub aliases: &'r AliasResolver,
    pub aliases_by_module: &'r IndexMap<String, AliasResolver>,
    pub root_modules: &'r HashSet<String>,
    pub importers_by_module: &'r ImportersByModule,
    /// Whether a declaration is an analysis-only view (a forward view).
    pub analysis_only: &'r dyn Fn(&Value) -> bool,
}

/// The text before a kind's first dot, as Node slices it — the kind less its last character
/// when it holds none.
fn prefix_of(kind: &str) -> &str {
    match kind.find('.') {
        Some(dot) => &kind[..dot],
        None => kind.char_indices().last().map_or("", |(last, _)| &kind[..last]),
    }
}

/// The definition `manifest`'s own checks are judged against, read in the scope of
/// `own_module`, the module declaring it.
pub fn declared_definition_of<'r, 'd>(
    manifest: &Value,
    own_module: Option<&str>,
    scope: &DeclaredDefinitionScope<'r, 'd>,
) -> DeclaredDefinition<'r, 'd> {
    let defs = scope.defs;
    if is_stand_in_declaration(manifest) {
        return DeclaredDefinition::Skip;
    }
    let Some(kind) = kind_of(manifest).filter(|kind| !kind.is_empty()) else {
        return DeclaredDefinition::Missing { path: "kind" };
    };
    if name_of(manifest).is_none_or(str::is_empty) {
        return DeclaredDefinition::Missing { path: "metadata.name" };
    }
    if kind == ABSTRACT_KIND {
        return DeclaredDefinition::AbstractDocument;
    }
    if is_forwarded_declaration(manifest) || is_injected_declaration(manifest) {
        return DeclaredDefinition::Skip;
    }
    let scope_resolver = scope_resolver_for_module(own_module, scope.root_modules, scope.aliases_by_module);
    // Either scope resolving it wins; otherwise a gate rejection is more specific than an
    // unknown alias.
    let scoped = scope_resolver.map(|resolver| resolver.resolve_kind_result(kind));
    let rooted = scope.aliases.resolve_kind_result(kind);
    let result = match (scoped, rooted) {
        (Some(scoped @ KindResolution::Ok(_)), _) => scoped,
        (_, rooted @ KindResolution::Ok(_)) => rooted,
        (Some(scoped @ KindResolution::Gated { .. }), _) => scoped,
        (_, rooted) => rooted,
    };
    // Whether the module declares the kind is asked first, of its resolved identity; the gate
    // then, before any definition lookup.
    if let KindResolution::Gated { module, exported } = result {
        let name = kind.split_once('.').map_or(kind, |(_, name)| name).to_string();
        if defs.resolve(&format!("{module}.{name}")).is_none() {
            return DeclaredDefinition::Undeclared { module, name };
        }
        return DeclaredDefinition::Gated { module, exported };
    }
    let resolved_kind = match &result {
        KindResolution::Ok(kind) => Some(kind.clone()),
        _ => None,
    };
    let analysis_only = (scope.analysis_only)(manifest);
    let entry_scoped = !analysis_only && own_module.is_none_or(|module| scope.root_modules.contains(module));
    if entry_scoped && result == KindResolution::Unknown {
        let prefix = prefix_of(kind);
        if let Some(importers) = scope.importers_by_module.get(prefix) {
            if defs.resolve(kind).is_some() {
                return DeclaredDefinition::Unimported {
                    prefix: prefix.to_string(),
                    own_aliases: importers.iter().filter(|i| i.entry_scoped).map(|i| i.alias.clone()).collect(),
                };
            }
        }
    }
    // An alias that resolved names the one kind the kernel will look up.
    let definition = if analysis_only {
        defs.resolve(kind).or_else(|| resolved_kind.as_deref().and_then(|resolved| defs.resolve(resolved)))
    } else {
        match &resolved_kind {
            Some(resolved) => defs.resolve(resolved),
            None => defs.resolve(kind),
        }
    };
    let Some(definition) = definition else {
        return if kind == BUILTIN_VOCABULARY_KIND { DeclaredDefinition::BuiltinVocabulary } else { DeclaredDefinition::Undefined };
    };
    if !is_instantiable_definition(Some(definition)) {
        return DeclaredDefinition::NotInstantiable { definition, resolved_kind, scope_resolver };
    }
    DeclaredDefinition::Ok {
        definition,
        resolved_kind,
        own_module: own_module.map(str::to_string),
        entry_scoped,
        scope_resolver,
    }
}

/// Every import of `manifests` naming the module it loads, by that module.
pub fn importers_by_module_of(manifests: &[StampedDocument], root_modules: &HashSet<String>) -> ImportersByModule {
    let mut out = ImportersByModule::new();
    for document in manifests {
        if document.kind() != Some(IMPORT) {
            continue;
        }
        let (Some(alias), Some(module)) = (document.name().filter(|a| !a.is_empty()), document.import.resolved_module_name.as_deref())
        else {
            continue;
        };
        out.entry(module.to_string()).or_default().push(Importer {
            alias: alias.to_string(),
            entry_scoped: document.module.is_none_or(|own| root_modules.contains(own)),
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::kind_declaration::kind_declaration_of;
    use serde_json::json;

    struct World<'d> {
        defs: DefinitionRegistry<'d>,
        aliases: AliasResolver,
        by_module: IndexMap<String, AliasResolver>,
        roots: HashSet<String>,
        importers: ImportersByModule,
    }

    impl<'d> World<'d> {
        fn new(definitions: &'d [(Value, &str)]) -> Self {
            let mut defs = DefinitionRegistry::new();
            for (doc, module) in definitions {
                defs.register(kind_declaration_of(doc).unwrap().declared_in(Some(module), None));
            }
            let mut aliases = AliasResolver::new();
            aliases.register_ungated_alias("Telo", "Telo");
            aliases.register_import("Kv", "kv", Some(&["Store".to_string(), "Memory".to_string()]));
            let mut importers = ImportersByModule::new();
            importers.insert("cache".to_string(), vec![Importer { alias: "Caching".to_string(), entry_scoped: false }]);
            World { defs, aliases, by_module: IndexMap::new(), roots: ["App".to_string()].into(), importers }
        }

        fn of(&self, manifest: &Value) -> DeclaredDefinition<'_, 'd> {
            fn never(_: &Value) -> bool {
                false
            }
            let scope = DeclaredDefinitionScope {
                defs: &self.defs,
                aliases: &self.aliases,
                aliases_by_module: &self.by_module,
                root_modules: &self.roots,
                importers_by_module: &self.importers,
                analysis_only: &never,
            };
            declared_definition_of(manifest, Some("App"), &scope)
        }
    }

    fn definitions() -> Vec<(Value, &'static str)> {
        vec![
            (json!({ "kind": "Telo.Abstract", "metadata": { "name": "Store" }, "capability": "Telo.Invocable" }), "kv"),
            (json!({ "kind": "Telo.Definition", "metadata": { "name": "Memory" }, "capability": "Telo.Invocable" }), "kv"),
            (json!({ "kind": "Telo.Definition", "metadata": { "name": "Private" }, "capability": "Telo.Invocable" }), "kv"),
            (json!({ "kind": "Telo.Definition", "metadata": { "name": "Lru" }, "capability": "Telo.Invocable" }), "cache"),
        ]
    }

    fn resource(kind: &str) -> Value {
        json!({ "kind": kind, "metadata": { "name": "r" } })
    }

    #[test]
    fn resolves_an_instantiable_kind_through_the_entrys_scope() {
        let definitions = definitions();
        let world = World::new(&definitions);
        let DeclaredDefinition::Ok { definition, resolved_kind, entry_scoped, .. } = world.of(&resource("Kv.Memory")) else { panic!() };
        assert_eq!((definition.key(), resolved_kind.as_deref(), entry_scoped), ("kv.Memory".to_string(), Some("kv.Memory"), true));
        assert!(matches!(world.of(&resource("Telo.Sequence")), DeclaredDefinition::Ok { .. }));
    }

    #[test]
    fn tells_each_refusal_apart() {
        let definitions = definitions();
        let world = World::new(&definitions);
        assert!(matches!(world.of(&resource("Kv.Store")), DeclaredDefinition::NotInstantiable { .. }));
        assert!(matches!(world.of(&resource("Kv.Private")), DeclaredDefinition::Gated { ref module, .. } if module == "kv"));
        assert!(matches!(world.of(&resource("Kv.Nothing")), DeclaredDefinition::Undeclared { ref name, .. } if name == "Nothing"));
        assert!(matches!(
            world.of(&resource("cache.Lru")),
            DeclaredDefinition::Unimported { ref prefix, ref own_aliases } if prefix == "cache" && own_aliases.is_empty()
        ));
        assert!(matches!(world.of(&resource("Acme.Thing")), DeclaredDefinition::Undefined));
        assert!(matches!(world.of(&resource("Telo.Builtins")), DeclaredDefinition::BuiltinVocabulary));
        assert!(matches!(world.of(&resource("Telo.Abstract")), DeclaredDefinition::AbstractDocument));
        assert!(matches!(world.of(&json!({ "metadata": { "name": "r" } })), DeclaredDefinition::Missing { path: "kind" }));
        assert!(matches!(world.of(&json!({ "kind": "Kv.Memory", "metadata": {} })), DeclaredDefinition::Missing { path: "metadata.name" }));
        let forwarded = json!({ "kind": "Kv.Memory", "metadata": { "name": "r", "forwardedExport": true } });
        assert!(matches!(world.of(&forwarded), DeclaredDefinition::Skip));
    }

    #[test]
    fn lists_each_import_by_the_module_it_loads() {
        let a = json!({ "kind": "Telo.Import", "metadata": { "name": "Kv" }, "source": "./kv" });
        let b = json!({ "kind": "Telo.Import", "metadata": { "name": "Store" }, "source": "../kv" });
        let mut entry = StampedDocument { manifest: &a, source: "/app/telo.yaml", module: Some("App"), import: Default::default() };
        entry.import.resolved_module_name = Some("kv".to_string());
        let mut library = StampedDocument { manifest: &b, source: "/lib/telo.yaml", module: Some("lib"), import: Default::default() };
        library.import.resolved_module_name = Some("kv".to_string());
        let importers = importers_by_module_of(&[entry, library], &["App".to_string()].into());
        assert_eq!(
            importers["kv"],
            [Importer { alias: "Kv".to_string(), entry_scoped: true }, Importer { alias: "Store".to_string(), entry_scoped: false }]
        );
    }
}
