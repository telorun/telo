//! Per-module scope: the kinds a module declares, the imports it reached them
//! through, and the resources it owns.
//! Mirrors `../../nodejs/src/module-context.ts`.
//!
//! A kind is resolved in the module context of the document writing it, through
//! that module's own aliases ([`ModuleContext::resolve_kind`]), never through one
//! registry keyed by canonical `<module>.<Kind>`: two libraries sharing a
//! `metadata.name` each keep their own kinds, and one library imported at two
//! isolated sites resolves to equal definitions at both. Node's process-wide
//! canonical registry is not a parity target.
//!
//! A module is declared once per controller policy ([`DeclaredModule`]) and created once per
//! import ([`ModuleContext::created`]), each import holding resources of its own.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::rc::Rc;

use serde_json::Value;
use telo_analyzer::node_identity::NodeId;
use telo_analyzer::resolve_ref_sentinels::UnreadReference;
use telo_analyzer::undeclared_kind::{removed_kind_reason, undeclared_kind_message};
use telo_analyzer::value_schema_walk::PathSegment;

use crate::controller_registry::Definition;
use crate::error::KernelError;
use crate::evaluation_context::EvaluationContext;
use crate::runtime_registry::ControllerPolicy;

/// One module as its documents declare it, nothing of it created: what every import of it under
/// one controller policy shares.
pub struct DeclaredModule {
    /// Its scope, holding no resource: what its kinds and references resolve through, and what each
    /// import's own context is made from.
    pub context: Rc<ModuleContext>,
    /// The module document, every other in file order, then each declaration drawn from an inline
    /// value: each `!ref` sentinel that names something resolved, each resource past its checks.
    pub documents: Vec<Value>,
    /// The sentinels of `documents` resolution left unread: in the module document, each refused
    /// where the boot entry holding it runs.
    pub unread_references: Vec<UnreadReference>,
    /// Where the module document writes a declaration inline → the resource drawn from it.
    pub boot_declarations: HashMap<Vec<PathSegment>, String>,
    /// Each instance an importer may reference → its canonical kind.
    pub exported_instances: BTreeMap<String, String>,
    /// What is created, in written order: the imports, then the resources as `documents` holds them.
    pub nodes: Vec<DeclaredNode>,
}

/// One declaration of a module that creating the module creates.
pub struct DeclaredNode {
    pub id: NodeId,
    pub declares: Declares,
}

pub enum Declares {
    /// A `Telo.Import`, under its alias: the module it reaches.
    Import(Rc<DeclaredModule>),
    /// The resource at this index of the module's documents, and its kind.
    Resource { document: usize, definition: Rc<Definition> },
}

pub struct ModuleContext {
    /// `metadata.name` of the module's `Telo.Application` / `Telo.Library` doc —
    /// the canonical kind prefix, not a locator.
    pub name: String,
    /// Canonical path of the manifest file.
    pub source: String,
    /// The module's `Telo.Application` / `Telo.Library` document as written, which a library's
    /// `migrations:` are read from.
    pub document: Value,
    /// Import alias → the module it resolved to.
    pub imports: HashMap<String, Rc<ModuleContext>>,
    /// Kind suffix → definition, for kinds this module declares.
    pub definitions: HashMap<String, Rc<Definition>>,
    /// The kind names `exports.kinds` exports, a re-export by its exported name, joined by
    /// those its `reexport: true` imports bring. `None` means the module declared no list and
    /// is therefore ungated — the same "declaring the block opts into the gate" rule the Node
    /// kernel applies; a computed entry gates nothing.
    pub exported_kinds: Option<HashSet<String>>,
    /// Exported name → the owner's definition, for each kind the module re-exports: an
    /// `exports.kinds` entry `<Alias>.<Kind>`, or one a `reexport: true` import brings.
    pub re_exported_kinds: HashMap<String, Rc<Definition>>,
    /// `exports.resources` — the instance names importers may reference.
    pub exported_resources: HashSet<String>,
    /// The resources this import of the module created.
    pub resources: EvaluationContext,
    /// Controller selection policy inherited from the import that reached this
    /// module; the root application's is the default.
    pub policy: ControllerPolicy,
}

impl ModuleContext {
    /// This scope as one import of its module created it: `resources`, and each import's own context.
    pub fn created(&self, imports: HashMap<String, Rc<ModuleContext>>, resources: EvaluationContext) -> Self {
        Self {
            name: self.name.clone(),
            source: self.source.clone(),
            document: self.document.clone(),
            imports,
            definitions: self.definitions.clone(),
            exported_kinds: self.exported_kinds.clone(),
            re_exported_kinds: self.re_exported_kinds.clone(),
            exported_resources: self.exported_resources.clone(),
            resources,
            policy: self.policy.clone(),
        }
    }

    /// Resolve a `kind:` string written in this module's scope to its
    /// definition. Handles the three prefix forms: `Self.<Kind>` for a kind this
    /// module declares, `<Alias>.<Kind>` for an import's, and the canonical
    /// `<module>.<Kind>` a resolved reference carries.
    pub fn resolve_kind(&self, kind: &str) -> Result<Rc<Definition>, KernelError> {
        let Some((prefix, suffix)) = kind.split_once('.') else {
            return Err(KernelError::undefined_kind(format!(
                "kind '{kind}' is not qualified. Write `<Alias>.<Kind>`, or `Self.<Kind>` for a kind this module declares."
            )));
        };

        if prefix == "Self" || prefix == self.name {
            // Self-resolution is ungated: `exports.kinds` gates importers, not
            // the declaring module's own use.
            return self.definitions.get(suffix).cloned().ok_or_else(|| {
                KernelError::undefined_kind(format!(
                    "module '{}' declares no kind '{suffix}'",
                    self.name
                ))
            });
        }

        let import = self.imports.get(prefix).ok_or_else(|| {
            KernelError::undefined_kind(format!(
                "kind '{kind}' names import alias '{prefix}', which is not declared in '{}'. Declared aliases: {}",
                self.name,
                self.alias_list()
            ))
        })?;

        // Existence before the gate: a kind the import's module neither declares nor
        // re-exports is undefined, and the gate speaks only of a kind it declares and
        // withholds. Worded by the analyzer, as the Node kernel words it. A re-exported
        // kind resolves to its owner's definition.
        let Some(definition) = import.re_exported_kinds.get(suffix).or_else(|| import.definitions.get(suffix)) else {
            let reason = removed_kind_reason(Some(&import.document), suffix);
            return Err(KernelError::undefined_kind(undeclared_kind_message(kind, &import.name, suffix, reason.as_deref())));
        };

        if let Some(exported) = &import.exported_kinds {
            if !exported.contains(suffix) {
                let mut kinds: Vec<&str> = exported.iter().map(String::as_str).collect();
                kinds.sort_unstable();
                return Err(KernelError::new(
                    "ERR_KIND_NOT_EXPORTED",
                    format!(
                        "module '{}' does not export kind '{suffix}'. It exports: {}",
                        import.name,
                        kinds.join(", ")
                    ),
                ));
            }
        }

        Ok(Rc::clone(definition))
    }

    /// The owner's definition of the kind this module exports as `name` — its own or one it
    /// re-exports — or `None` when it exports none by that name.
    pub fn exported_kind(&self, name: &str) -> Option<Rc<Definition>> {
        if self.exported_kinds.as_ref().is_some_and(|exported| !exported.contains(name)) {
            return None;
        }
        self.re_exported_kinds.get(name).or_else(|| self.definitions.get(name)).cloned()
    }

    /// The instance an importer reaches as `!ref <Alias>.<name>`, gated by
    /// `exports.resources`.
    pub fn exported_resource(
        &self,
        name: &str,
    ) -> Result<Rc<crate::evaluation_context::ResourceInstance>, KernelError> {
        if !self.exported_resources.contains(name) {
            return Err(KernelError::resource_not_found(format!(
                "module '{}' does not export resource '{name}'. It exports: {}",
                self.name,
                self.exported_resource_list()
            )));
        }
        self.resources.require_resource(name)
    }

    /// The instance names an importer may reference, as a message lists them.
    pub fn exported_resource_list(&self) -> String {
        let mut names: Vec<&str> = self.exported_resources.iter().map(String::as_str).collect();
        names.sort_unstable();
        if names.is_empty() {
            return "(nothing)".to_string();
        }
        names.join(", ")
    }

    fn alias_list(&self) -> String {
        let mut aliases: Vec<&str> = self.imports.keys().map(String::as_str).collect();
        aliases.sort_unstable();
        if aliases.is_empty() {
            return "(none)".to_string();
        }
        aliases.join(", ")
    }
}
