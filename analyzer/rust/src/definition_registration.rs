//! One registration of a graph's declaration plane — its module documents, its stamped
//! `Telo.Import`s and its kind documents — into a registry: the module identities, every module
//! scope's aliases and every definition. A PARTIAL twin of
//! `../../nodejs/src/definition-registration.ts`, made once per analysed root into a fresh
//! registry, as every analysis here registers once.
//!
//! Each registered definition carries the capability roster's verdict on it. Node's
//! registration also reads each definition's reference-constraint, reference-slot, zone-slot and
//! scope-slot problems and its referrer rules, registers every evaluation environment, and
//! shares every library's own declarations with the registry; none of those readers is ported,
//! so they are absent here, and the definitions are registered as written with `extends` made
//! canonical — the copy Node registers also holds every kind its annotations name and every
//! named shape it references canonical, which no reader here asks for.

use std::collections::{HashMap, HashSet};

use indexmap::IndexMap;
use serde_json::Value;

use crate::alias_resolver::AliasResolver;
use crate::capability_roster::{capability_problem, CapabilityProblem};
use crate::definition_registry::DefinitionRegistry;
use crate::inline_imports::IMPORT;
use crate::kind_declaration::{is_kind_document, kind_declaration_of};
use crate::module_alias_scope::{declaring_module_scope, TELO_BUILTIN_MODULE};
use crate::module_documents::StampedDocument;
use crate::system_kinds::is_module_document;
use crate::types::{AnalysisDiagnostic, DiagnosticData, DiagnosticResource};

pub const DUPLICATE_IMPORT_ALIAS: &str = "DUPLICATE_IMPORT_ALIAS";

/// What registration found about one `Telo.Definition` / `Telo.Abstract`, tagged with the
/// module declaring it.
#[derive(Debug, Clone)]
pub struct RegisteredDefinition<'g> {
    pub manifest: &'g Value,
    pub module: Option<&'g str>,
    /// The file it is written in.
    pub source: &'g str,
    pub capability: Option<CapabilityProblem>,
}

/// What every analysis of a graph consumes, made once per analysed root.
pub struct DefinitionRegistration<'g> {
    pub registry: DefinitionRegistry<'g>,
    /// The entry's alias table.
    pub aliases: AliasResolver,
    /// Each imported library's own alias table, by module name.
    pub aliases_by_module: IndexMap<String, AliasResolver>,
    /// The modules whose own module documents the plane holds: the entry's.
    pub root_modules: HashSet<String>,
    /// `DUPLICATE_IMPORT_ALIAS`, at each repeat, in the order written.
    pub duplicate_aliases: Vec<AnalysisDiagnostic>,
    /// `EXPORT_KIND_DUPLICATE` / `EXPORT_RESOURCE_DUPLICATE` for a name the entry library's
    /// `reexport: true` imports bring twice, at the later import; read off the loaded graph, so
    /// empty for a registration of a plane alone.
    pub reexport_duplicates: Vec<AnalysisDiagnostic>,
    /// Every definition registered, need types and keyed declarations aside, in the order
    /// written.
    pub definitions: Vec<RegisteredDefinition<'g>>,
}

/// JavaScript's truthiness of a value, for the fields Node tests as written.
pub(crate) fn truthy(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null) | Some(Value::Bool(false)) => false,
        Some(Value::String(text)) => !text.is_empty(),
        Some(Value::Number(number)) => number.as_f64().is_some_and(|n| n != 0.0 && !n.is_nan()),
        Some(_) => true,
    }
}

/// A library's own alias table, which names the built-ins as every module's does.
fn library_table<'t>(tables: &'t mut IndexMap<String, AliasResolver>, module: &str) -> &'t mut AliasResolver {
    tables.entry(module.to_string()).or_insert_with(|| {
        let mut table = AliasResolver::new();
        table.register_ungated_alias(TELO_BUILTIN_MODULE, TELO_BUILTIN_MODULE);
        table
    })
}

fn metadata_text<'g>(manifest: &'g Value, key: &str) -> Option<&'g str> {
    manifest.get("metadata").and_then(|metadata| metadata.get(key)).and_then(Value::as_str)
}

/// Registers the declaration plane `plane`: module documents, imports and kind documents only.
pub fn register_definitions<'g>(plane: &[StampedDocument<'g>]) -> DefinitionRegistration<'g> {
    let mut registry = DefinitionRegistry::new();
    let mut aliases = AliasResolver::new();
    // `Telo` crosses no import boundary: the built-ins resolve with no `imports:` entry.
    aliases.register_ungated_alias(TELO_BUILTIN_MODULE, TELO_BUILTIN_MODULE);
    let mut aliases_by_module: IndexMap<String, AliasResolver> = IndexMap::new();
    let mut duplicate_aliases = Vec::new();

    let root_modules: HashSet<String> = plane
        .iter()
        .filter(|document| document.kind().is_some_and(is_module_document))
        .filter_map(|document| document.name().filter(|name| !name.is_empty()).map(str::to_string))
        .collect();

    // One alias namespace per module scope, across inline `imports:` entries and authored
    // `Telo.Import` documents: a repeat is an error, never a silent last-writer-wins.
    let mut seen_alias_by_scope: HashMap<String, HashSet<&str>> = HashMap::new();
    for document in plane {
        if document.kind().is_some_and(is_module_document) {
            if let Some(module_name) = document.name().filter(|name| !name.is_empty()) {
                registry.register_module_identity(metadata_text(document.manifest, "namespace"), module_name);
                // `Self` and the module's own name resolve its kinds ungated: `exports.kinds`
                // gates importers, not internal use.
                let table = if root_modules.contains(module_name) {
                    &mut aliases
                } else {
                    library_table(&mut aliases_by_module, module_name)
                };
                table.register_ungated_alias("Self", module_name);
                table.register_ungated_alias(module_name, module_name);
            }
        }
        if document.kind() != Some(IMPORT) {
            continue;
        }
        let alias = document.name().filter(|alias| !alias.is_empty());
        let own_module = document.module;
        if let Some(alias) = alias {
            // A module name is not a module instance: each instance's imports are declared in
            // its own file, so the file is folded into the scope.
            let scope_key = own_module.map(|module| format!("{module}\0{}", document.source)).unwrap_or_default();
            let seen = seen_alias_by_scope.entry(scope_key).or_default();
            if !seen.insert(alias) {
                duplicate_aliases.push(AnalysisDiagnostic::error(
                    DUPLICATE_IMPORT_ALIAS,
                    format!(
                        "Duplicate import alias '{alias}'. An alias may be declared once per module — across both inline 'imports:' entries and 'Telo.Import' documents. Rename or remove the duplicate."
                    ),
                    DiagnosticData {
                        resource: Some(DiagnosticResource { kind: IMPORT.to_string(), name: alias.to_string() }),
                        file_path: Some(document.source.to_string()),
                        path: Some("metadata.name".to_string()),
                        ..Default::default()
                    },
                ));
                // The first mapping stays: a later one would shadow it and cascade.
                continue;
            }
        }
        // An import whose target was never identified registers no alias, and the name is
        // never guessed from the source.
        let (Some(alias), true, Some(resolved)) =
            (alias, truthy(document.manifest.get("source")), document.import.resolved_module_name.as_deref())
        else {
            continue;
        };
        registry.register_module_identity(document.import.resolved_namespace.as_deref(), resolved);
        let table = match own_module {
            Some(module) if !root_modules.contains(module) => library_table(&mut aliases_by_module, module),
            _ => &mut aliases,
        };
        table.register_import(alias, resolved, document.import.exported_kinds.as_deref());
        for (suffix, canonical) in &document.import.re_exported_kinds {
            table.register_kind_re_export(alias, suffix, canonical);
        }
    }

    // `Self` for every module contributing kind documents whose module document the plane does
    // not hold — a library's is not forwarded — so a forwarded `extends: Self.X` resolves.
    for document in plane {
        if !is_kind_document(document.manifest) {
            continue;
        }
        let Some(module) = document.module.filter(|module| !root_modules.contains(*module)) else { continue };
        let table = library_table(&mut aliases_by_module, module);
        if !table.has_alias("Self") {
            table.register_ungated_alias("Self", module);
        }
        if !table.has_alias(module) {
            table.register_ungated_alias(module, module);
        }
    }

    // Every kind document, its `extends` canonical in the DECLARING module's scope.
    let mut definitions = Vec::new();
    for document in plane {
        let Some(declared) = kind_declaration_of(document.manifest) else { continue };
        let declared = declared.declared_in(document.module, Some(document.source));
        // A need type registers the provider kind its fulfilments are, and a keyed declaration
        // the translations kind of its keys.
        if declared.synthesized().is_some() {
            registry.register(declared);
            continue;
        }
        let scope = declaring_module_scope(document.module, &aliases, &aliases_by_module, &root_modules);
        let canonical_extends = declared.extends().map(|extends| scope.resolve_kind(extends).unwrap_or_else(|| extends.to_string()));
        registry.register(declared.with_canonical_extends(canonical_extends));
        definitions.push(RegisteredDefinition {
            manifest: document.manifest,
            module: document.module,
            source: document.source,
            // The closed roster: a `capability:` names a lifecycle role a kernel implements.
            capability: capability_problem(document.manifest.get("capability"), document.manifest.get("extends").is_some()),
        });
    }

    DefinitionRegistration {
        registry,
        aliases,
        aliases_by_module,
        root_modules,
        duplicate_aliases,
        reexport_duplicates: Vec::new(),
        definitions,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::kind_declaration::Definition;
    use serde_json::json;

    fn stamped<'g>(manifest: &'g Value, source: &'g str, module: Option<&'g str>) -> StampedDocument<'g> {
        StampedDocument { manifest, source, module, import: Default::default() }
    }

    fn import<'g>(manifest: &'g Value, source: &'g str, module: &'g str, target: Option<&str>) -> StampedDocument<'g> {
        let mut document = stamped(manifest, source, Some(module));
        document.import.resolved_module_name = target.map(str::to_string);
        document
    }

    #[test]
    fn refuses_an_alias_repeated_in_one_module_and_keeps_the_first() {
        let app = json!({ "kind": "Telo.Application", "metadata": { "name": "App" } });
        let first = json!({ "kind": "Telo.Import", "metadata": { "name": "Store" }, "source": "./kv" });
        let again = json!({ "kind": "Telo.Import", "metadata": { "name": "Store" }, "source": "./other" });
        let plane = [
            stamped(&app, "/app/telo.yaml", None),
            import(&first, "/app/telo.yaml", "App", Some("kv")),
            import(&again, "/app/telo.yaml", "App", Some("other")),
        ];
        let registration = register_definitions(&plane);
        let [duplicate] = registration.duplicate_aliases.as_slice() else { panic!("{:?}", registration.duplicate_aliases) };
        assert_eq!(duplicate.code.as_deref(), Some(DUPLICATE_IMPORT_ALIAS));
        assert_eq!(
            duplicate.message,
            "Duplicate import alias 'Store'. An alias may be declared once per module — across both inline 'imports:' entries and 'Telo.Import' documents. Rename or remove the duplicate."
        );
        let data = duplicate.data.as_ref().unwrap();
        assert_eq!((data.file_path.as_deref(), data.path.as_deref()), (Some("/app/telo.yaml"), Some("metadata.name")));
        assert_eq!(registration.aliases.module_for_alias("Store"), Some("kv"));
    }

    #[test]
    fn keys_an_alias_scope_by_module_and_file() {
        let a = json!({ "kind": "Telo.Import", "metadata": { "name": "Dep" }, "source": "./dep" });
        let b = json!({ "kind": "Telo.Import", "metadata": { "name": "Dep" }, "source": "./dep" });
        let c = json!({ "kind": "Telo.Import", "metadata": { "name": "Dep" }, "source": "./dep" });
        let plane = [
            import(&a, "/one/telo.yaml", "Lib", Some("dep")),
            // The same library reached through a second source is a second instance.
            import(&b, "/two/telo.yaml", "Lib", Some("dep")),
            import(&c, "/app/telo.yaml", "App", Some("dep")),
        ];
        assert!(register_definitions(&plane).duplicate_aliases.is_empty());
    }

    #[test]
    fn registers_no_alias_for_an_import_whose_target_is_unknown() {
        let app = json!({ "kind": "Telo.Application", "metadata": { "name": "App" } });
        let unresolved = json!({ "kind": "Telo.Import", "metadata": { "name": "Missing" }, "source": "./missing" });
        let plane = [stamped(&app, "/app/telo.yaml", None), import(&unresolved, "/app/telo.yaml", "App", None)];
        let registration = register_definitions(&plane);
        assert!(!registration.aliases.has_alias("Missing"));
        assert_eq!(registration.aliases.module_for_alias("Self"), Some("App"));
    }

    #[test]
    fn registers_a_librarys_imports_and_kinds_in_its_own_scope() {
        let app = json!({ "kind": "Telo.Application", "metadata": { "name": "App" } });
        let lib_import = json!({ "kind": "Telo.Import", "metadata": { "name": "Lib" }, "source": "./lib" });
        let base_import = json!({ "kind": "Telo.Import", "metadata": { "name": "Base" }, "source": "../base" });
        let store = json!({ "kind": "Telo.Abstract", "metadata": { "name": "Store" }, "capability": "Telo.Invocable" });
        let memory = json!({ "kind": "Telo.Definition", "metadata": { "name": "Memory" }, "capability": "Telo.Invokable", "extends": "Base.Store" });
        let mut gated = import(&lib_import, "/app/telo.yaml", "App", Some("lib"));
        gated.import.exported_kinds = Some(vec!["Memory".to_string()]);
        let plane = [
            stamped(&app, "/app/telo.yaml", None),
            gated,
            import(&base_import, "/lib/telo.yaml", "lib", Some("base")),
            stamped(&store, "/base/telo.yaml", Some("base")),
            stamped(&memory, "/lib/telo.yaml", Some("lib")),
        ];
        let registration = register_definitions(&plane);
        assert_eq!(registration.root_modules, HashSet::from(["App".to_string()]));
        assert_eq!(registration.aliases.resolve_kind("Lib.Memory").as_deref(), Some("lib.Memory"));
        assert_eq!(registration.aliases.resolve_kind("Base.Store"), None, "the library's alias is its own");
        let lib = &registration.aliases_by_module["lib"];
        assert_eq!(lib.resolve_kind("Base.Store").as_deref(), Some("base.Store"));
        assert_eq!(lib.resolve_kind("Self.Memory").as_deref(), Some("lib.Memory"));
        let memory_definition: &Definition = registration.registry.resolve("lib.Memory").expect("registered");
        assert_eq!(memory_definition.extends(), Some("base.Store"));
        assert_eq!(registration.registry.parents_of("lib.Memory"), ["base.Store"]);
        let found: Vec<(&str, Option<&str>)> = registration
            .definitions
            .iter()
            .map(|d| (d.manifest["metadata"]["name"].as_str().unwrap(), d.capability.as_ref().map(|c| c.code)))
            .collect();
        assert_eq!(found, [("Store", None), ("Memory", Some("CAPABILITY_UNKNOWN"))]);
    }

    #[test]
    fn registers_a_need_type_as_a_kind_but_judges_no_capability_on_it() {
        let app = json!({ "kind": "Telo.Application", "metadata": { "name": "App" } });
        let need = json!({ "kind": "Telo.NeedType", "metadata": { "name": "Access" }, "fields": {} });
        let plane = [stamped(&app, "/app/telo.yaml", None), stamped(&need, "/app/telo.yaml", Some("App"))];
        let registration = register_definitions(&plane);
        assert!(registration.definitions.is_empty());
        assert_eq!(registration.registry.resolve("App.Access").and_then(|d| d.capability()), Some("Telo.Provider"));
    }
}
