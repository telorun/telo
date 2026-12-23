//! How a builder on the CEL judging path reads OTHER declarations: by request, never by scanning a
//! list. Mirrors `../../nodejs/src/declaration-requests.ts`.
//!
//! Two request forms: **by name** ([`DeclarationRequests::names`], the scoped rule) and **named
//! enumeration** (one method per set a builder needs whole). [`ListRequests`] answers every
//! request from a full list. Node's list may grow while its requests object lives and is
//! memoized per list; here the list is borrowed, so a pass that grows it builds its requests anew.

use std::cell::OnceCell;

use indexmap::IndexMap;
use serde_json::Value;
use telorun_sdk_core::manifest_path::concrete_path_of;

use crate::inline_imports::IMPORT;
use crate::kind_declaration::is_kind_document;
use crate::schema_reference::NamedShapeLookup;
use crate::scope_address::ScopeSite;
use crate::scope_members::DeclarationScopes;
use crate::scoped_name_resolver::{manifest_names, ManifestReading, ScopedNameResolver, ScopedResolution};
use crate::system_kinds::is_module_document;
use crate::value_schema_walk::PathSegment;

/// The by-name form: the scoped rule over the declarations of a set.
pub trait NameRequests<'a> {
    fn resolve(&self, name: &str, from_module: Option<&str>, within: Option<&ScopeSite>, accept: Option<&dyn Fn(&&'a Value) -> bool>) -> Option<&'a Value>;
    fn locate(
        &self,
        name: &str,
        from_module: Option<&str>,
        within: Option<&ScopeSite>,
        accept: Option<&dyn Fn(&&'a Value) -> bool>,
    ) -> Option<ScopedResolution<&'a Value>>;
    fn scope_member(&self, name: &str, within: Option<&ScopeSite>) -> Option<&'a Value>;
    fn declarations_of(&self, name: &str) -> Vec<&'a Value>;
    fn in_module(&self, name: &str, module: Option<&str>, import_path: Option<&[String]>) -> Option<&'a Value>;
}

impl<'a> NameRequests<'a> for ScopedNameResolver<&'a Value, ManifestReading<'a>> {
    fn resolve(&self, name: &str, from_module: Option<&str>, within: Option<&ScopeSite>, accept: Option<&dyn Fn(&&'a Value) -> bool>) -> Option<&'a Value> {
        ScopedNameResolver::resolve(self, name, from_module, within, accept)
    }

    fn locate(
        &self,
        name: &str,
        from_module: Option<&str>,
        within: Option<&ScopeSite>,
        accept: Option<&dyn Fn(&&'a Value) -> bool>,
    ) -> Option<ScopedResolution<&'a Value>> {
        ScopedNameResolver::locate(self, name, from_module, within, accept)
    }

    fn scope_member(&self, name: &str, within: Option<&ScopeSite>) -> Option<&'a Value> {
        ScopedNameResolver::scope_member(self, name, within)
    }

    fn declarations_of(&self, name: &str) -> Vec<&'a Value> {
        ScopedNameResolver::declarations_of(self, name)
    }

    fn in_module(&self, name: &str, module: Option<&str>, import_path: Option<&[String]>) -> Option<&'a Value> {
        ScopedNameResolver::in_module(self, name, module, import_path)
    }
}

/// One slot referencing a declaration: the declaration holding it and the slot's concrete path.
#[derive(Debug, Clone)]
pub struct ReferringSlot<'a> {
    pub manifest: &'a Value,
    pub path: String,
}

/// The body entry a forward view stands for, and the consumer it was built for, as a message
/// names it.
#[derive(Debug, Clone)]
pub struct ForwardEntry<'a> {
    /// The entry's kind as the consumer's file spells it.
    pub entry_kind: String,
    pub entry_name: String,
    /// The declaration its findings are reported at.
    pub consumer: &'a Value,
}

pub trait DeclarationRequests<'a> {
    /// By name.
    fn names(&self) -> &dyn NameRequests<'a>;
    /// The kind documents (`Telo.Definition`, `Telo.Abstract`, need types).
    fn kind_documents(&self) -> Vec<&'a Value>;
    /// The module documents (`Telo.Application`, `Telo.Library`).
    fn module_documents(&self) -> Vec<&'a Value>;
    /// Every declaration a `resources` record and the observed-state index may list.
    fn published(&self) -> Vec<&'a Value>;
    /// Every declaration a module call may reach, and the imports a call reaches an exported
    /// function through.
    fn callables(&self) -> Vec<&'a Value>;
    /// Every declaration a catch ladder reads.
    fn catch_scope(&self) -> Vec<&'a Value>;
    /// The slots referencing `m`.
    fn referrers_of(&self, m: &Value) -> Vec<ReferringSlot<'a>>;
    /// Every declaration of `module` — never a kind document, a module document, an import or an
    /// analysis-only view.
    fn declared_in_module(&self, module: &str) -> Vec<&'a Value>;
    /// The declaration `m` was drawn out of, at the slot holding it; none answered by default.
    #[allow(unused_variables)]
    fn written_in(&self, m: &Value) -> Option<ReferringSlot<'a>> {
        None
    }
    /// The body entry `m` is a forward view of; none answered by default.
    #[allow(unused_variables)]
    fn forward_entry_of(&self, m: &Value) -> Option<ForwardEntry<'a>> {
        None
    }
    /// Whether the content of a declaration `published()` lists is answered; by default every
    /// one's is.
    #[allow(unused_variables)]
    fn holds_content_of(&self, m: &Value) -> bool {
        true
    }
    /// A named shape's folded schema by its canonical id, for a shape no declaration of the set
    /// carries; none by default.
    fn shapes(&self) -> Option<&NamedShapeLookup<'_, 'a>> {
        None
    }
    /// The shape a declaration writing no `schema` stands for, by its canonical id; none by
    /// default.
    fn derived_shapes(&self) -> Option<&NamedShapeLookup<'_, 'a>> {
        None
    }
    /// The shape a declaration writing no `schema` stands for, read off the declaration itself;
    /// none by default.
    #[allow(unused_variables)]
    fn derived_shape_of(&self, declaration: &Value) -> Option<Value> {
        None
    }
}

/// The slots referencing a declaration.
pub type ReferrersOf<'a> = dyn Fn(&Value) -> Vec<ReferringSlot<'a>> + 'a;
/// What reads a derived shape off a declaration of the list, given its requests.
pub type DerivedShapeReader<'a> = dyn Fn(&dyn DeclarationRequests<'a>, &Value) -> Option<Value> + 'a;

/// What the full-list requests need beside the list; each absent answers none.
#[derive(Default)]
pub struct ListRequestOptions<'a> {
    pub referrers_of: Option<Box<ReferrersOf<'a>>>,
    pub shapes: Option<&'a NamedShapeLookup<'a, 'a>>,
    pub derived_shapes: Option<&'a NamedShapeLookup<'a, 'a>>,
    pub derived_shape_reader: Option<Box<DerivedShapeReader<'a>>>,
    /// Whether a declaration of the list is an analysis-only view, which `declared_in_module`
    /// leaves out.
    pub analysis_only: Option<Box<dyn Fn(&Value) -> bool + 'a>>,
    pub forward_entry_of: Option<Box<dyn Fn(&Value) -> Option<ForwardEntry<'a>> + 'a>>,
}

/// Whether `m` is a declaration of its module `declared_in_module` lists, as opposed to a
/// document that declares no instance.
pub fn is_module_instance_declaration(m: &Value) -> bool {
    let Some(kind) = m.get("kind").and_then(Value::as_str) else { return false };
    if !m.get("metadata").and_then(|metadata| metadata.get("name")).is_some_and(Value::is_string) {
        return false;
    }
    !is_kind_document(m) && !is_module_document(kind) && kind != IMPORT
}

/// Every request answered from a list of manifests.
pub struct ListRequests<'a> {
    manifests: Vec<&'a Value>,
    names: ScopedNameResolver<&'a Value, ManifestReading<'a>>,
    options: ListRequestOptions<'a>,
    by_module: OnceCell<IndexMap<&'a str, Vec<&'a Value>>>,
}

impl<'a> ListRequests<'a> {
    pub fn new(manifests: impl IntoIterator<Item = &'a Value>, scopes: &'a dyn DeclarationScopes, options: ListRequestOptions<'a>) -> Self {
        let manifests: Vec<&'a Value> = manifests.into_iter().collect();
        let names = manifest_names(manifests.iter().copied(), scopes);
        ListRequests { manifests, names, options, by_module: OnceCell::new() }
    }

    fn filtered(&self, keep: impl Fn(&Value) -> bool) -> Vec<&'a Value> {
        self.manifests.iter().copied().filter(|m| keep(m)).collect()
    }
}

impl<'a> DeclarationRequests<'a> for ListRequests<'a> {
    fn names(&self) -> &dyn NameRequests<'a> {
        &self.names
    }

    fn kind_documents(&self) -> Vec<&'a Value> {
        self.filtered(is_kind_document)
    }

    fn module_documents(&self) -> Vec<&'a Value> {
        self.filtered(|m| m.get("kind").and_then(Value::as_str).is_some_and(is_module_document))
    }

    fn published(&self) -> Vec<&'a Value> {
        self.manifests.clone()
    }

    fn callables(&self) -> Vec<&'a Value> {
        self.manifests.clone()
    }

    fn catch_scope(&self) -> Vec<&'a Value> {
        self.manifests.clone()
    }

    fn referrers_of(&self, m: &Value) -> Vec<ReferringSlot<'a>> {
        self.options.referrers_of.as_ref().map(|referrers| referrers(m)).unwrap_or_default()
    }

    fn declared_in_module(&self, module: &str) -> Vec<&'a Value> {
        let by_module = self.by_module.get_or_init(|| {
            let mut by_module: IndexMap<&'a str, Vec<&'a Value>> = IndexMap::new();
            for m in self.manifests.iter().copied() {
                if !is_module_instance_declaration(m) || self.options.analysis_only.as_ref().is_some_and(|only| only(m)) {
                    continue;
                }
                let Some(owner) = m["metadata"].get("module").and_then(Value::as_str) else { continue };
                by_module.entry(owner).or_default().push(m);
            }
            by_module
        });
        by_module.get(module).cloned().unwrap_or_default()
    }

    #[allow(unused_variables)]
    fn written_in(&self, m: &Value) -> Option<ReferringSlot<'a>> {
        written_in_list(&self.names, m)
    }

    #[allow(unused_variables)]
    fn forward_entry_of(&self, m: &Value) -> Option<ForwardEntry<'a>> {
        self.options.forward_entry_of.as_ref().and_then(|entry_of| entry_of(m))
    }

    fn shapes(&self) -> Option<&NamedShapeLookup<'_, 'a>> {
        self.options.shapes.map(|shapes| shapes as &NamedShapeLookup<'_, 'a>)
    }

    fn derived_shapes(&self) -> Option<&NamedShapeLookup<'_, 'a>> {
        self.options.derived_shapes.map(|shapes| shapes as &NamedShapeLookup<'_, 'a>)
    }

    #[allow(unused_variables)]
    fn derived_shape_of(&self, declaration: &Value) -> Option<Value> {
        self.options.derived_shape_reader.as_ref().and_then(|reader| reader(self, declaration))
    }
}

/// The declaration of a list `m` was drawn out of, by the origin extraction stamps — never a
/// step's dispatch target, identified by its name.
fn written_in_list<'a>(names: &dyn NameRequests<'a>, m: &Value) -> Option<ReferringSlot<'a>> {
    let origin = m.get("metadata")?.get("xTeloOrigin")?;
    let parent_name = origin.get("parentName").and_then(Value::as_str).filter(|name| !name.is_empty())?;
    let keys = origin.get("keysFromParent")?.as_array()?;
    if origin.get("stepTarget").is_some_and(|target| target == &Value::Bool(true)) {
        return None;
    }
    let keys: Vec<PathSegment> = keys
        .iter()
        .filter_map(|key| match key {
            Value::String(key) => Some(PathSegment::Key(key.clone())),
            Value::Number(index) => index.as_u64().map(|index| PathSegment::Index(index as usize)),
            _ => None,
        })
        .collect();
    let parent_kind = origin.get("parentKind").and_then(Value::as_str);
    let module = m["metadata"].get("module").and_then(Value::as_str);
    let of_kind = |d: &&'a Value| parent_kind.is_some() && d.get("kind").and_then(Value::as_str) == parent_kind;
    let parent = names.resolve(parent_name, module, None, Some(&of_kind))?;
    Some(ReferringSlot { manifest: parent, path: concrete_path_of(&keys) })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scope_members::NO_SCOPE_MEMBERS;
    use serde_json::json;

    fn names_of(list: Vec<&Value>) -> Vec<&str> {
        list.into_iter().filter_map(|m| m["metadata"]["name"].as_str()).collect()
    }

    #[test]
    fn enumerates_kind_and_module_documents_and_each_module_s_instances() {
        let manifests = [
            json!({ "kind": "Telo.Application", "metadata": { "name": "App", "module": "App" } }),
            json!({ "kind": "Telo.Definition", "metadata": { "name": "Store", "module": "App" } }),
            json!({ "kind": "Telo.Import", "metadata": { "name": "Lib", "module": "App" } }),
            json!({ "kind": "Self.Store", "metadata": { "name": "db", "module": "App" } }),
            json!({ "kind": "Self.Store", "metadata": { "name": "view", "module": "App" } }),
            json!({ "kind": "Lib.Store", "metadata": { "name": "other", "module": "Lib" } }),
        ];
        let options = ListRequestOptions { analysis_only: Some(Box::new(|m: &Value| m["metadata"]["name"] == "view")), ..Default::default() };
        let requests = ListRequests::new(manifests.iter(), &NO_SCOPE_MEMBERS, options);
        assert_eq!(names_of(requests.kind_documents()), ["Store"]);
        assert_eq!(names_of(requests.module_documents()), ["App"]);
        assert_eq!(names_of(requests.declared_in_module("App")), ["db"]);
        assert_eq!(names_of(requests.declared_in_module("Lib")), ["other"]);
        assert_eq!(requests.published().len(), manifests.len());
        assert!(requests.referrers_of(&manifests[3]).is_empty());
    }

    #[test]
    fn answers_the_declaration_an_extraction_was_drawn_out_of_never_a_step_target() {
        let manifests = [
            json!({ "kind": "Acme.Router", "metadata": { "name": "router", "module": "App" } }),
            json!({ "kind": "Acme.Other", "metadata": { "name": "router", "module": "App" } }),
            json!({ "kind": "Acme.Handler", "metadata": { "name": "handler", "module": "App",
                "xTeloOrigin": { "parentKind": "Acme.Router", "parentName": "router", "keysFromParent": ["routes", 0, "handler"] } } }),
            json!({ "kind": "Acme.Handler", "metadata": { "name": "target", "module": "App",
                "xTeloOrigin": { "parentKind": "Acme.Router", "parentName": "router", "keysFromParent": ["steps", 0, "invoke"], "stepTarget": true } } }),
        ];
        let requests = ListRequests::new(manifests.iter(), &NO_SCOPE_MEMBERS, ListRequestOptions::default());
        let slot = requests.written_in(&manifests[2]).expect("written in its router");
        assert!(std::ptr::eq(slot.manifest, &manifests[0]));
        assert_eq!(slot.path, "routes[0].handler");
        assert!(requests.written_in(&manifests[3]).is_none());
        assert!(requests.written_in(&manifests[0]).is_none());
    }
}
