//! A named shape's schema as the kernel registers it: its `extends` parents folded in, each
//! parent resolved the way the kernel's type controller looks it up — `<Module>.<Name>` names
//! that module's shape, and a bare name the declaring module's own shape, else the one shape of
//! that name any module declares. Mirrors `../../nodejs/src/named-shape-extends.ts`; the shapes
//! whose fold reads a marked one ([`FoldedNamedShapeReads::reading`]) and an index beside another
//! ([`ShapeIndex::beside`]) are what one reader of every shape needs, and have no twin.

use std::collections::{HashMap, HashSet};

use indexmap::{IndexMap, IndexSet};
use serde_json::Value;

use telorun_sdk_core::canonical_type_schema_id;
use crate::schema_reference::{count_walk_steps, ReferenceGraph};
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

/// Each shape of some declarations by canonical id, the first of an id winning, and the modules
/// declaring each name.
#[derive(Default)]
pub(crate) struct ShapeIndex<'d> {
    by_id: IndexMap<String, &'d NamedShapeDeclaration>,
    modules_by_name: HashMap<&'d str, IndexSet<&'d str>>,
    /// The shapes standing beside these, one of these winning.
    beside: Option<&'d ShapeIndex<'d>>,
}

impl<'d> ShapeIndex<'d> {
    pub(crate) fn new(declarations: impl IntoIterator<Item = &'d NamedShapeDeclaration>) -> Self {
        let mut index = ShapeIndex::default();
        for declaration in declarations {
            count_walk_steps(1);
            index.modules_by_name.entry(&declaration.name).or_default().insert(&declaration.module);
            index.by_id.entry(canonical_type_schema_id(&declaration.module, &declaration.name)).or_insert(declaration);
        }
        index
    }

    pub(crate) fn beside(declarations: impl IntoIterator<Item = &'d NamedShapeDeclaration>, others: &'d ShapeIndex<'d>) -> Self {
        ShapeIndex { beside: Some(others), ..ShapeIndex::new(declarations) }
    }

    fn declaration(&self, id: &str) -> Option<&'d NamedShapeDeclaration> {
        self.by_id.get(id).copied().or_else(|| self.beside?.declaration(id))
    }

    /// The modules declaring `name`, one declaring it here and beside named twice.
    fn modules_declaring<'i>(&'i self, name: &'i str) -> impl Iterator<Item = &'d str> + 'i {
        let indexes = std::iter::successors(Some(self), |index| index.beside);
        indexes.filter_map(move |index| index.modules_by_name.get(name)).flatten().copied()
    }

    /// The one module declaring `name`; none where several do, or none does.
    fn sole_module(&self, name: &str) -> Option<&'d str> {
        let mut modules = self.modules_declaring(name);
        let first = modules.next()?;
        modules.all(|module| module == first).then_some(first)
    }

    /// How a parent written in `own_module` resolves.
    fn parent_id(&self, parent: &Value, own_module: &str) -> Option<String> {
        let parent = parent.as_str()?;
        if let Some((module, name)) = parent.split_once('.') {
            return Some(canonical_type_schema_id(module, name));
        }
        let own = canonical_type_schema_id(own_module, parent);
        if self.declaration(&own).is_some() {
            return Some(own);
        }
        Some(canonical_type_schema_id(self.sole_module(parent)?, parent))
    }

    /// The parents of `declaration` that resolve, in written order.
    fn parent_ids(&self, declaration: &NamedShapeDeclaration) -> Vec<String> {
        written_parents(declaration).iter().filter_map(|parent| self.parent_id(parent, &declaration.module)).collect()
    }

    /// Whether a parent of the shape `id` names several modules' shapes here and fewer beside
    /// alone, so it may resolve where only some of these stand.
    pub(crate) fn names_a_contested_parent(&self, id: &str) -> bool {
        let Some(declaration) = self.declaration(id) else { return false };
        written_parents(declaration).iter().filter_map(Value::as_str).any(|parent| {
            let declared = |index: &ShapeIndex| index.modules_declaring(parent).next().is_some();
            declared(self)
                && self.parent_id(&Value::from(parent), &declaration.module).is_none()
                && self.beside.is_some_and(|others| !declared(others) || others.sole_module(parent).is_some())
        })
    }
}

fn written_parents(declaration: &NamedShapeDeclaration) -> &[Value] {
    match &declaration.extends {
        Some(Value::Array(parents)) => parents,
        Some(single) if truthy_extends(single) => std::slice::from_ref(single),
        _ => &[],
    }
}

/// The folded schema of each shape in `declarations`, by module and name — the shape's own
/// schema itself when it extends nothing that resolves. A parent that resolves to nothing is left
/// out. A shape is merged over what each of its parents folds to, in written order.
///
/// The shapes of an `extends` cycle each hold what every one of them declares or inherits, so one
/// of them is a single merge over a walk from it, its last written parent first: each shape of the
/// cycle enters it once, as its own schema, and a parent outside the cycle as what it folds to.
/// Where two declare one member or keyword the shape met first wins, the shape itself before any.
/// So an answer is the same whichever is read first, and costs the shapes and the `extends` entries
/// it reads; reading each shape of a cycle walks the cycle once per shape.
pub struct FoldedNamedShapes<'d> {
    index: ShapeIndex<'d>,
    /// Two shapes are of one group exactly when each extends the other, at any distance.
    groups: HashMap<ShapeKey, usize>,
    known: HashMap<ShapeKey, Value>,
}

type ShapeKey = *const NamedShapeDeclaration;

fn key(shape: &NamedShapeDeclaration) -> ShapeKey {
    shape
}

impl<'d> FoldedNamedShapes<'d> {
    pub fn new(declarations: impl IntoIterator<Item = &'d NamedShapeDeclaration>) -> Self {
        Self::over(ShapeIndex::new(declarations))
    }

    pub(crate) fn over(index: ShapeIndex<'d>) -> Self {
        FoldedNamedShapes { index, groups: HashMap::new(), known: HashMap::new() }
    }

    pub fn get(&mut self, module: &str, name: &str) -> Option<Value> {
        let start = self.index.declaration(&canonical_type_schema_id(module, name))?;
        self.group(start);
        let mut open = vec![(start, None)];
        while let Some((shape, over)) = open.pop() {
            if self.known.contains_key(&key(shape)) {
                continue;
            }
            let over = over.unwrap_or_else(|| self.merged_over(shape));
            let in_cycle = |other| self.groups[&key(other)] == self.groups[&key(shape)];
            let unread: Vec<_> = over.iter().copied().filter(|other| !in_cycle(other) && !self.known.contains_key(&key(other))).collect();
            if !unread.is_empty() {
                open.push((shape, Some(over)));
                open.extend(unread.into_iter().map(|other| (other, None)));
                continue;
            }
            let schemas: Vec<&Value> = over.iter().map(|other| if in_cycle(other) { &other.schema } else { &self.known[&key(other)] }).collect();
            let folded = fold_type_extends(&shape.schema, &schemas);
            self.known.insert(key(shape), folded);
        }
        self.known.get(&key(start)).cloned()
    }

    fn parents(&self, shape: &NamedShapeDeclaration) -> Vec<&'d NamedShapeDeclaration> {
        let parents: Vec<_> = self.index.parent_ids(shape).iter().filter_map(|id| self.index.declaration(id)).collect();
        count_walk_steps(parents.len());
        parents
    }

    /// Groups `start` and every shape it extends.
    fn group(&mut self, start: &'d NamedShapeDeclaration) {
        if self.groups.contains_key(&key(start)) {
            return;
        }
        // A shape grouped already extends none that is not.
        let graph = ReferenceGraph::reached(start, key, |shape, extended| {
            extended.extend(self.parents(shape).into_iter().filter(|parent| !self.groups.contains_key(&key(parent))));
        });
        let numbered = self.groups.len();
        self.groups.extend(graph.groups().map(|(shape, group)| (shape, numbered + group)));
    }

    /// The shapes the fold of `shape` is merged over, the last winning.
    fn merged_over(&self, shape: &'d NamedShapeDeclaration) -> Vec<&'d NamedShapeDeclaration> {
        let parents = self.parents(shape);
        let in_cycle = |other: &NamedShapeDeclaration| self.groups[&key(other)] == self.groups[&key(shape)];
        if !parents.iter().any(|parent| in_cycle(parent)) {
            return parents;
        }
        let mut met = HashSet::from([key(shape)]);
        let mut over = Vec::new();
        let mut queue = parents;
        while let Some(at) = queue.pop() {
            count_walk_steps(1);
            if !met.insert(key(at)) {
                continue;
            }
            over.push(at);
            if in_cycle(at) {
                queue.extend(self.parents(at));
            }
        }
        over.reverse();
        over
    }
}

/// The ids of the shapes the fold of each shape in `declarations` reads — its own and every
/// parent it folds, transitively — resolved as [`FoldedNamedShapes`] resolves them.
#[derive(Default)]
pub struct FoldedNamedShapeReads {
    parents: IndexMap<String, Vec<String>>,
}

impl FoldedNamedShapeReads {
    pub fn new<'d>(declarations: impl IntoIterator<Item = &'d NamedShapeDeclaration>) -> Self {
        Self::over(&ShapeIndex::new(declarations))
    }

    pub(crate) fn over(index: &ShapeIndex) -> Self {
        let mut parents: IndexMap<String, Vec<String>> = IndexMap::new();
        for index_of in std::iter::successors(Some(index), |index| index.beside) {
            for (id, declaration) in &index_of.by_id {
                parents.entry(id.clone()).or_insert_with(|| index.parent_ids(declaration));
            }
        }
        FoldedNamedShapeReads { parents }
    }

    pub fn reads(&self, module: &str, name: &str) -> IndexSet<String> {
        let mut out = IndexSet::new();
        let mut queue = vec![canonical_type_schema_id(module, name)];
        while let Some(id) = queue.pop() {
            count_walk_steps(1);
            let parents = self.parents.get(&id);
            if out.insert(id) {
                queue.extend(parents.into_iter().flatten().cloned());
            }
        }
        out
    }

    /// The ids whose fold reads one `marked` holds of.
    pub(crate) fn reading(&self, marked: impl Fn(&str) -> bool) -> HashSet<String> {
        let mut read_by: HashMap<&str, Vec<&str>> = HashMap::new();
        for (id, parents) in &self.parents {
            read_by.entry(id).or_default();
            for parent in parents {
                read_by.entry(parent).or_default().push(id);
            }
        }
        let mut pending: Vec<&str> = read_by.keys().copied().filter(|id| marked(id)).collect();
        let mut out = HashSet::new();
        while let Some(id) = pending.pop() {
            count_walk_steps(1);
            if out.insert(id.to_string()) {
                pending.extend(&read_by[id]);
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
    use crate::schema_reference::walk_steps;
    use serde_json::json;

    fn shape(module: &str, name: &str, schema: Value, extends: Option<Value>) -> NamedShapeDeclaration {
        NamedShapeDeclaration { module: module.into(), name: name.into(), schema, extends }
    }

    /// A parent is resolved in the declaring module, then as the one shape of its name, and a
    /// shape extending itself alone stays as written.
    #[test]
    fn folds_parents_first_and_leaves_itself_out() {
        let declarations = vec![
            shape("app", "Child", json!({ "properties": { "b": { "type": "string" } }, "required": ["b"] }), Some(json!("Base"))),
            shape("lib", "Base", json!({ "properties": { "a": { "type": "integer" } }, "required": ["a"] }), None),
            shape("app", "Loop", json!({ "properties": { "c": {} } }), Some(json!("Loop"))),
        ];
        let mut folded = FoldedNamedShapes::new(&declarations);
        assert_eq!(
            folded.get("app", "Child"),
            Some(json!({ "properties": { "a": { "type": "integer" }, "b": { "type": "string" } }, "required": ["a", "b"], "type": "object" }))
        );
        assert_eq!(folded.get("app", "Loop"), Some(json!({ "properties": { "c": {} } })));
        let reads = FoldedNamedShapeReads::new(&declarations);
        assert_eq!(reads.reads("app", "Child").into_iter().collect::<Vec<_>>(), ["telo:app/Child", "telo:lib/Base"]);
    }

    /// The orders `names` can be read in.
    fn orders(names: &[&'static str]) -> Vec<Vec<&'static str>> {
        if names.is_empty() {
            return vec![Vec::new()];
        }
        let without = |at: usize| names.iter().enumerate().filter(|(i, _)| *i != at).map(|(_, name)| *name).collect::<Vec<_>>();
        (0..names.len()).flat_map(|at| orders(&without(at)).into_iter().map(move |rest| [vec![names[at]], rest].concat())).collect()
    }

    /// Shapes of `Acme`, each requiring its own name and conjoined with a constraint of its own.
    fn extending(extends: &Value) -> Vec<NamedShapeDeclaration> {
        let shapes = extends.as_object().expect("the shapes").iter();
        shapes.map(|(name, parents)| shape("Acme", name, json!({ "required": [name], "allOf": [name] }), Some(parents.clone()))).collect()
    }

    /// Twin of `../../nodejs/tests/named-shape-extends.test.ts`: a fold lists the shapes it is
    /// merged from, each once, the one that wins last.
    #[test]
    fn a_shape_of_a_cycle_folds_alike_whichever_is_read_first() {
        let cycles: [(&[&'static str], Value, Value); 4] = [
            (&["A", "B"], json!({ "A": ["B"], "B": ["A"] }), json!({ "A": ["B", "A"], "B": ["A", "B"] })),
            (&["A", "B", "C"], json!({ "A": ["B"], "B": ["C"], "C": ["A"] }), json!({ "A": ["C", "B", "A"], "B": ["A", "C", "B"], "C": ["B", "A", "C"] })),
            (&["A", "B", "C"], json!({ "A": ["B", "C"], "B": ["C"], "C": ["A"] }), json!({ "A": ["B", "C", "A"], "B": ["A", "C", "B"], "C": ["B", "A", "C"] })),
            (
                &["A", "B", "Base", "Child"],
                json!({ "A": ["B", "Base"], "B": ["A"], "Base": [], "Child": ["A"] }),
                json!({ "A": ["B", "Base", "A"], "B": ["Base", "A", "B"], "Base": ["Base"], "Child": ["B", "Base", "A", "Child"] }),
            ),
        ];
        for (names, extends, expected) in cycles {
            let declarations = extending(&extends);
            for order in orders(names) {
                let mut folded = FoldedNamedShapes::new(&declarations);
                for name in &order {
                    let schema = folded.get("Acme", name).expect("declared");
                    assert_eq!([&schema["required"], &schema["allOf"]], [&expected[name]; 2], "{name} of {extends} read in the order {order:?}");
                }
            }
        }
    }

    /// Reading one shape of a group in which each extends every other costs what it writes in
    /// `extends`.
    #[test]
    fn a_shape_of_a_cycle_is_folded_in_one_walk() {
        let mut before = None;
        for shapes in [6, 9, 13, 19] {
            let names: Vec<String> = (0..shapes).map(|at| format!("S{at}")).collect();
            let others = |name: &String| names.iter().filter(|other| *other != name).cloned().collect::<Vec<_>>();
            let declarations = extending(&names.iter().map(|name| (name.clone(), json!(others(name)))).collect());
            let started = walk_steps();
            assert_eq!(FoldedNamedShapes::new(&declarations).get("Acme", "S0").expect("declared")["allOf"].as_array().map(Vec::len), Some(shapes));
            // The written entries a little more than double at each size.
            let steps = walk_steps() - started;
            assert!(before.is_none_or(|before| 2 * steps <= 5 * before), "{before:?} steps, then {steps} for {shapes} shapes");
            before = Some(steps);
        }
    }
}
