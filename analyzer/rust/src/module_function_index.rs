//! What a module call names. A PARTIAL twin of `../../nodejs/src/module-function-index.ts`: the
//! index's definition resolver, `definitionOf` and `isFunction`. The declarations it is built over,
//! a call's resolution, a callable's flags and its body are owed to 3c-11.

use indexmap::IndexMap;
use serde_json::Value;

use crate::alias_resolver::AliasResolver;
use crate::callable_signature::is_callable_kind;
use crate::definition_registry::DefinitionRegistry;
use crate::kind_declaration::Definition;
use crate::module_alias_scope::module_alias_scope;

pub struct ModuleFunctionIndex<'a, 'd> {
    pub defs: &'a DefinitionRegistry<'d>,
    pub aliases: &'a AliasResolver,
    pub aliases_by_module: &'a IndexMap<String, AliasResolver>,
}

impl<'a, 'd> ModuleFunctionIndex<'a, 'd> {
    /// `kind` as registered, else read in the table of `module`.
    fn resolve_def(&self, kind: &str, module: Option<&str>) -> Option<&'a Definition<'d>> {
        self.defs.resolve(kind).or_else(|| {
            let scope = module_alias_scope(module, self.aliases, self.aliases_by_module);
            self.defs.resolve(&scope.resolve_kind(kind)?)
        })
    }

    /// The kind a resource is declared as, resolved in its declaring module.
    pub fn definition_of(&self, manifest: &Value) -> Option<&'a Definition<'d>> {
        let module = manifest.pointer("/metadata/module").and_then(Value::as_str);
        self.resolve_def(manifest.get("kind")?.as_str()?, module)
    }

    /// Whether `manifest` is a function: a resource whose kind is callable.
    pub fn is_function(&self, manifest: &Value) -> bool {
        is_callable_kind(self.definition_of(manifest), &|kind| self.defs.resolve(kind))
    }
}
