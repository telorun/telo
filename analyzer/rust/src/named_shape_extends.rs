//! A named shape's schema as the kernel registers it: its `extends` parents folded in, each
//! parent resolved the way the kernel's type controller looks it up — `<Module>.<Name>` names
//! that module's shape, and a bare name the declaring module's own shape, else the one shape of
//! that name any module declares. Mirrors `../../nodejs/src/named-shape-extends.ts`.

use std::collections::{HashMap, HashSet};

use indexmap::{IndexMap, IndexSet};
use serde_json::Value;

use telorun_sdk_core::canonical_type_schema_id;
use crate::validate_cel_context::fold_type_extends;

/// One named shape: the module that declares it, its name, its own schema and its `extends`
/// field as written.
#[derive(Debug, Clone)]
pub struct NamedShapeDeclaration {
    pub module: String,
    pub name: String,
    pub schema: Value,
    pub extends: Option<Value>,
}

/// Each shape of `declarations` by canonical id, the first of an id winning, and the modules
/// declaring each name.
struct ShapeIndex {
    by_id: IndexMap<String, NamedShapeDeclaration>,
    modules_by_name: HashMap<String, IndexSet<String>>,
}

impl ShapeIndex {
    fn new(declarations: impl IntoIterator<Item = NamedShapeDeclaration>) -> Self {
        let mut by_id = IndexMap::new();
        let mut modules_by_name: HashMap<String, IndexSet<String>> = HashMap::new();
        for declaration in declarations {
            let id = canonical_type_schema_id(&declaration.module, &declaration.name);
            if by_id.contains_key(&id) {
                continue;
            }
            modules_by_name.entry(declaration.name.clone()).or_default().insert(declaration.module.clone());
            by_id.insert(id, declaration);
        }
        ShapeIndex { by_id, modules_by_name }
    }

    /// How a parent written in `own_module` resolves.
    fn parent_id(&self, parent: &Value, own_module: &str) -> Option<String> {
        let parent = parent.as_str()?;
        if let Some((module, name)) = parent.split_once('.') {
            return Some(canonical_type_schema_id(module, name));
        }
        let own = canonical_type_schema_id(own_module, parent);
        if self.by_id.contains_key(&own) {
            return Some(own);
        }
        let modules = self.modules_by_name.get(parent)?;
        (modules.len() == 1).then(|| canonical_type_schema_id(&modules[0], parent))
    }
}

/// The folded schema of each shape in `declarations`, by module and name — the shape's own
/// schema itself when it extends nothing that resolves. A parent that resolves to nothing, or one
/// already on the resolution path, is left out.
pub struct FoldedNamedShapes {
    index: ShapeIndex,
    folded: HashMap<String, Value>,
}

impl FoldedNamedShapes {
    pub fn new(declarations: impl IntoIterator<Item = NamedShapeDeclaration>) -> Self {
        FoldedNamedShapes { index: ShapeIndex::new(declarations), folded: HashMap::new() }
    }

    pub fn get(&mut self, module: &str, name: &str) -> Option<Value> {
        self.fold(&canonical_type_schema_id(module, name), &HashSet::new())
    }

    fn fold(&mut self, id: &str, ancestry: &HashSet<String>) -> Option<Value> {
        if let Some(known) = self.folded.get(id) {
            return Some(known.clone());
        }
        let declaration = self.index.by_id.get(id)?.clone();
        if ancestry.contains(id) {
            return None;
        }
        let mut path = ancestry.clone();
        path.insert(id.to_string());
        let schema = fold_type_extends(&declaration.schema, declaration.extends.as_ref(), &mut |parent| {
            let target = self.index.parent_id(parent, &declaration.module)?;
            self.fold(&target, &path)
        });
        self.folded.insert(id.to_string(), schema.clone());
        Some(schema)
    }
}

/// The ids of the shapes the fold of each shape in `declarations` reads — its own and every
/// parent it folds, transitively — resolved as [`FoldedNamedShapes`] resolves them.
pub struct FoldedNamedShapeReads {
    index: ShapeIndex,
}

impl FoldedNamedShapeReads {
    pub fn new(declarations: impl IntoIterator<Item = NamedShapeDeclaration>) -> Self {
        FoldedNamedShapeReads { index: ShapeIndex::new(declarations) }
    }

    pub fn reads(&self, module: &str, name: &str) -> IndexSet<String> {
        let mut out = IndexSet::new();
        let mut queue = vec![canonical_type_schema_id(module, name)];
        while let Some(id) = queue.pop() {
            if !out.insert(id.clone()) {
                continue;
            }
            let Some(extends) = self.index.by_id.get(&id).and_then(|declaration| declaration.extends.as_ref()) else { continue };
            if !truthy_extends(extends) {
                continue;
            }
            let declaring = &self.index.by_id[&id].module;
            let parents: Vec<&Value> = match extends {
                Value::Array(items) => items.iter().collect(),
                single => vec![single],
            };
            for parent in parents {
                if let Some(target) = self.index.parent_id(parent, declaring) {
                    queue.push(target);
                }
            }
        }
        out
    }
}

/// JavaScript's truthiness of an `extends` field.
fn truthy_extends(value: &Value) -> bool {
    !matches!(value, Value::Null | Value::Bool(false)) && value.as_str() != Some("") && value.as_f64() != Some(0.0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn shape(module: &str, name: &str, schema: Value, extends: Option<Value>) -> NamedShapeDeclaration {
        NamedShapeDeclaration { module: module.into(), name: name.into(), schema, extends }
    }

    /// A parent is resolved in the declaring module, then as the one shape of its name, and a
    /// cycle on the way is left out of the fold.
    #[test]
    fn folds_parents_first_and_leaves_a_cycle_out() {
        let declarations = vec![
            shape("app", "Child", json!({ "properties": { "b": { "type": "string" } }, "required": ["b"] }), Some(json!("Base"))),
            shape("lib", "Base", json!({ "properties": { "a": { "type": "integer" } }, "required": ["a"] }), None),
            shape("app", "Loop", json!({ "properties": { "c": {} } }), Some(json!("Loop"))),
        ];
        let mut folded = FoldedNamedShapes::new(declarations.clone());
        assert_eq!(
            folded.get("app", "Child"),
            Some(json!({ "properties": { "a": { "type": "integer" }, "b": { "type": "string" } }, "required": ["a", "b"], "type": "object" }))
        );
        assert_eq!(folded.get("app", "Loop"), Some(json!({ "properties": { "c": {} } })));
        let reads = FoldedNamedShapeReads::new(declarations);
        assert_eq!(reads.reads("app", "Child").into_iter().collect::<Vec<_>>(), ["telo:app/Child", "telo:lib/Base"]);
    }
}
