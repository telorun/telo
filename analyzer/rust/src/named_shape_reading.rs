//! A named shape as a read across a reference sees it. A PARTIAL twin of
//! `../../nodejs/src/named-shape-reading.ts` and of the named-shape half of
//! `../../nodejs/src/schema-reference.ts`: a `Telo.JsonSchema` with nothing to fold — no
//! `extends:`, no choice or repeat written in it — read in the module that writes the reference
//! (`telo://Self/<Shape>`, `telo://<Module>/<Shape>`, `telo:<Module>/<Shape>`, a bare name or a
//! `!ref <Shape>` in a type field), and the shared manifest fragments. A shape another module
//! exports, one folding parents and a derived shape are not read, so a reader stops there.
//!
//! A module is keyed by its identity (`module_identity`), and `telo://<Module>/…` names it by the
//! name it writes. A reader here meets ids written and ids minted alike, so a `telo:<Module>/…` is
//! read only where `<Module>` is the module's identity: a minted id is that, and so is a written
//! one wherever the module holds its bare name; a written id in a module whose name another holds
//! is not read.

use std::collections::HashMap;

use serde_json::Value;
use telo_templating::{expansion_tag_of, ref_sentinel_source};

use telorun_sdk_core::{parse_canonical_type_schema_id, parse_telo_type_ref};
use crate::loaded_types::{LoadedGraph, LoadedModule};
use crate::manifest_navigation::resolve_schema_pointer;
use crate::manifest_schemas::manifest_fragment;
use crate::ref_sentinel_target::ref_sentinel_target;
use crate::schema_reference::schema_reference_parts;
use crate::system_kinds::JSON_SCHEMA;
use crate::types::{kind_of, name_of};
use crate::validate_resource_rules::{Place, RuleShapeLookup};

/// The named shapes of a loaded graph, by the module declaring them.
pub struct NamedShapes<'g> {
    /// Each loaded module by its identity.
    modules: HashMap<&'g str, ShapeModule<'g>>,
}

struct ShapeModule<'g> {
    /// The name it carries.
    name: &'g str,
    /// Each shape's schema by name, `None` for one that is not read.
    shapes: HashMap<&'g str, Option<&'g Value>>,
}

impl<'g> ShapeModule<'g> {
    fn new(name: &'g str, loaded: &'g LoadedModule) -> Self {
        let mut shapes: HashMap<&'g str, Option<&'g Value>> = HashMap::new();
        let documents = loaded.files().flat_map(|file| file.documents());
        for document in documents.filter(|document| kind_of(document) == Some(JSON_SCHEMA)) {
            let Some(name) = name_of(document) else { continue };
            shapes.entry(name).and_modify(|twice| *twice = None).or_insert(Some(document));
        }
        for shape in shapes.values_mut() {
            let document = shape.filter(|document| document.get("extends").is_none() && !holds_expansion(document));
            *shape = document.and_then(|document| document.get("schema")).filter(|schema| schema.is_object());
        }
        ShapeModule { name, shapes }
    }
}

impl<'g> NamedShapes<'g> {
    pub fn new(graph: &'g LoadedGraph) -> Self {
        let identities = &graph.module_identities;
        Self::of_modules(graph.modules.iter().filter_map(|(source, module)| {
            let identity = identities.identity_of(source)?;
            Some((identity, identities.name_of(identity), module))
        }))
    }

    /// The named shapes `modules` declare, each with its identity and name.
    pub fn of_modules(loaded: impl IntoIterator<Item = (&'g str, &'g str, &'g LoadedModule)>) -> Self {
        NamedShapes { modules: loaded.into_iter().map(|(identity, name, module)| (identity, ShapeModule::new(name, module))).collect() }
    }

    /// The name module `module` writes for itself.
    fn name_of(&self, module: &str) -> Option<&'g str> {
        self.modules.get(module).map(|module| module.name)
    }

    /// The schema the shape `name` declared in `module` is.
    pub fn shape(&self, module: &str, name: &str) -> Option<&'g Value> {
        *self.modules.get(module)?.shapes.get(name)?
    }

    /// What a non-local `$ref` written in `module` names: the node and the document its own
    /// `#…` references resolve against.
    pub fn reference(&self, reference: &str, module: Option<&str>) -> Option<(&'g Value, &'g Value)> {
        if let Some(fragment) = manifest_fragment(reference) {
            return Some((fragment, fragment));
        }
        let parts = schema_reference_parts(reference);
        let id = parts.shape?;
        let module = module?;
        let name = if let Some((authority, name)) = parse_telo_type_ref(id) {
            (authority == "Self" || Some(authority) == self.name_of(module)).then_some(name)?
        } else {
            let (owner, name) = parse_canonical_type_schema_id(id)?;
            (owner == module).then_some(name)?
        };
        let document = self.shape(module, name)?;
        let node = resolve_schema_pointer(document, parts.pointer).filter(|node| node.is_object())?;
        Some((node, document))
    }

    /// The shape a type field written in `module` names by name: a bare name or a `!ref`.
    pub fn named(&self, value: &Value, module: Option<&str>) -> Option<&'g Value> {
        let module = module?;
        if let Some(name) = value.as_str() {
            return self.shape(module, name);
        }
        ref_sentinel_source(value)?;
        let target = ref_sentinel_target(value).filter(|target| target.indexes.is_empty())?;
        match target.alias.as_deref() {
            None | Some("Self") => self.shape(module, &target.name),
            Some(alias) if Some(alias) == self.name_of(module) => self.shape(module, &target.name),
            Some(_) => None,
        }
    }
}

impl<'g> RuleShapeLookup<'g> for NamedShapes<'g> {
    fn referenced(&self, reference: &str, at: &Place<'g>) -> Option<Place<'g>> {
        let (node, root) = self.reference(reference, at.module)?;
        Some(Place { node, root, module: at.module })
    }

    fn named_place(&self, value: &Value, module: Option<&'g str>) -> Option<Place<'g>> {
        self.named(value, module).map(|schema| Place::root_of(schema, module))
    }
}

/// Whether a choice or a repeat is written anywhere in `value`.
pub fn holds_expansion(value: &Value) -> bool {
    match value {
        Value::Object(map) => expansion_tag_of(value).is_some() || map.values().any(holds_expansion),
        Value::Array(items) => items.iter().any(holds_expansion),
        _ => false,
    }
}
