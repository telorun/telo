//! Registered kinds and their controllers.
//! Mirrors `../../nodejs/src/controller-registry.ts`.
//!
//! Each module context holds the definitions it declares, resolved through its own aliases
//! (`module_context.rs`); which kind a declaration names is the load's analysis's to judge
//! first, through the analyzer's registry, so this kernel refuses nothing about a second
//! definition of one canonical kind — as Node's registry, whose second registration replaces
//! the first.
//!
//! A kind's controller is resolved on the kind's **first instantiation**, not at
//! registration. That is what lets this kernel load an unmodified standard-library
//! manifest whose other kinds ship only a JavaScript controller: those
//! definitions register fine and fail — precisely, naming the kind — only if a
//! resource of one is declared.

use std::cell::{OnceCell, RefCell};
use std::collections::BTreeMap;
use std::rc::Rc;

use serde_json::Value;

use crate::controller_loader::ControllerLoader;
use crate::controller_loaders::native_abi::LoadedController;
use crate::declared_display_messages::DeclaredDisplayMessage;
use crate::error::KernelError;
use crate::runtime_registry::ControllerPolicy;
use crate::schema_validator::SchemaValidator;

/// A registered kind: everything `Telo.Definition` declared about it, plus the
/// controller slot filled on first use.
pub struct Definition {
    /// Owning module's `metadata.name`.
    pub module: String,
    /// Kind suffix, e.g. `WriteLine`.
    pub name: String,
    /// Canonical `<module>.<Name>` — how the kind is keyed and printed.
    pub kind: String,
    /// The role its `extends:` names.
    pub role: String,
    /// The whole `Telo.Definition` document; the invocation contract and the
    /// author-facing schema are read from it.
    pub manifest: Value,
    pub controllers: Vec<String>,
    /// Where the declaring manifest lives — a controller's `local_path` resolves
    /// against this, never against the importing manifest.
    pub source: String,
    /// Selection policy of the import this kind's module was reached through.
    pub policy: ControllerPolicy,
    controller: RefCell<Option<Rc<LoadedController>>>,
    /// Author-facing schema, compiled once. Every resource of a kind validates
    /// against the same schema, so recompiling per resource pays a JSON Schema
    /// build for something that cannot have changed.
    author_schema: OnceCell<Result<Option<Rc<SchemaValidator>>, String>>,
    /// Whether the schema declares a host path anywhere, read once.
    declares_host_path: OnceCell<bool>,
    /// The display message each code declares, read and judged at registration.
    pub declared_display_messages: BTreeMap<String, DeclaredDisplayMessage>,
}

impl Definition {
    pub fn new(
        module: String,
        name: String,
        role: String,
        manifest: Value,
        controllers: Vec<String>,
        source: String,
        policy: ControllerPolicy,
    ) -> Self {
        let kind = format!("{module}.{name}");
        Self {
            module,
            name,
            kind,
            role,
            manifest,
            controllers,
            source,
            policy,
            controller: RefCell::new(None),
            author_schema: OnceCell::new(),
            declares_host_path: OnceCell::new(),
            declared_display_messages: BTreeMap::new(),
        }
    }

    /// Whether a resource of this kind can hold a host path, so one that cannot
    /// walks nothing at creation.
    pub fn declares_host_path(&self) -> bool {
        *self.declares_host_path.get_or_init(|| {
            self.manifest
                .get("schema")
                .is_some_and(crate::host_paths::declares_host_path)
        })
    }

    /// The compiled author-facing schema, or `None` when the kind declares none; a schema
    /// that does not compile is the validator's message. The implicit `kind` / `metadata`
    /// beside a closed schema are the validator's canonical form's.
    pub fn author_schema(&self) -> Result<Option<Rc<SchemaValidator>>, String> {
        self.author_schema
            .get_or_init(|| match self.manifest.get("schema") {
                None => Ok(None),
                Some(schema) => SchemaValidator::compile(schema).map(|validator| Some(Rc::new(validator))),
            })
            .clone()
    }

    /// The loaded controller, resolving (and building) it on first use.
    pub fn policy_fingerprint(&self) -> String {
        policy_fingerprint(&self.policy)
    }

    pub fn controller(&self, loader: &ControllerLoader) -> Result<Rc<LoadedController>, KernelError> {
        if let Some(loaded) = self.controller.borrow().as_ref() {
            return Ok(Rc::clone(loaded));
        }
        if self.controllers.is_empty() {
            return Err(KernelError::controller_not_found(format!(
                "kind '{}' declares no controllers",
                self.kind
            )));
        }
        let loaded = loader
            .resolve(&self.controllers, &self.source, &self.policy)
            .map_err(|err| {
                KernelError::new(
                    err.code.clone(),
                    format!("kind '{}': {}", self.kind, err.message),
                )
            })?;
        *self.controller.borrow_mut() = Some(Rc::clone(&loaded));
        Ok(loaded)
    }
}

/// Stable short identity for a resolved policy, mirroring the Node registry's
/// `policyFingerprint`. The default policy and an explicit `runtime: auto`
/// normalise to the same shape and must share one entry.
pub fn policy_fingerprint(policy: &ControllerPolicy) -> String {
    if *policy == ControllerPolicy::default() {
        return "default".to_string();
    }
    policy.load.join(",")
}
