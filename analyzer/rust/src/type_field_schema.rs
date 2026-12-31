//! What shape a type field holds or names: the kind documents read for which kinds are data shapes, a
//! name, reference or inline declaration resolved to its JSON Schema with `extends` folded in, and
//! the declaration a bound reference names. Mirrors `../../nodejs/src/type-field-schema.ts`.
//!
//! An answer has three values ([`TypeField`]): a shape, none — the value names or holds none — and
//! not read, where this analysis cannot tell what Node answers. Only "none" lets a reader fall
//! through to another form.
//!
//! The fold keeps its work on the heap and costs the shapes and the `extends` entries it reads. As in
//! `named_shape_extends`, the shapes of a cycle are each one merge over a walk from it, and a shape is
//! known by its declaration, in whichever spelling a parent names it.

use std::cell::{OnceCell, RefCell};
use std::collections::{HashMap, HashSet};
use std::hash::Hash;

use indexmap::IndexMap;
use serde_json::Value;
use telo_templating::expansion_tag_of;
use telorun_sdk_core::value_type::X_TELO_TYPE;
use telorun_sdk_core::{merge_type_schemas, parse_canonical_type_schema_id};

use crate::assemble_analyzed_set::HolderUnread;
use crate::builtins::{builtin_definitions, BUILTIN_MODULE};
use crate::configured_named_shapes::{written_shape_schema, TYPE_ROLE};
use crate::declaration_requests::DeclarationRequests;
use crate::definition_registration::truthy;
use crate::inline_imports::IMPORT;
use crate::kind_declaration::{kind_declaration_of, Definition};
use crate::named_shape_reading::holds_expansion;
use crate::ref_sentinel_target::ref_sentinel_target;
use crate::resolved_reference::{is_resolved_reference, reference_binding_of};
use crate::role_roster::is_role;
use crate::root_context_inheritance::with_joined_root_context;
use crate::schema_reference::{count_walk_steps, ReferenceGraph};
use crate::scope_address::ScopeSite;
use crate::types::kind_of;

/// The keyword of a kind's schema root deriving the shape a declaration stands for.
const SYNTHESIZED_SCHEMA: &str = "x-telo-synthesized-schema";

/// Why the shape of a type field is not read.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TypeFieldUnread {
    /// The shape its declaration stands for is derived from it, which nothing here computes
    /// (3d-17; a keyed translations kind's, 3d-16).
    DerivedShape,
    /// A choice or a repeat stands in the declaration (3e-19).
    Expansion,
    /// The declaration holds a `!ref` left unread (that reason's owner).
    Reference,
    /// The name misses while a declaration left whole may declare it (that reason's owner).
    UndrawnNames(HolderUnread),
}

/// What a type field holds or names.
#[derive(Debug, Clone, PartialEq)]
pub enum TypeField {
    Shape(Value),
    /// It names or holds no shape.
    None,
    NotRead(TypeFieldUnread),
}

/// What resolving a type field reads of the analysis beside the declarations.
pub struct TypeFieldWorld<'w> {
    /// A field of a declaration as canonicalization leaves it, in its declaring module's scope.
    pub canonical_field: &'w dyn Fn(&Value, &str) -> Option<Value>,
    /// Whether a `!ref` beneath a field of a declaration was left unread.
    pub holds_unread: &'w dyn Fn(&Value, &str) -> bool,
    /// Why a name no declaration answers may still be declared, by one left whole.
    pub undrawn: &'w dyn Fn(&str) -> Option<HolderUnread>,
}

/// The kinds in scope by name, and which of them are data shapes, asked lazily.
struct KindIndex<'a> {
    kinds: Vec<Definition<'a>>,
    by_name: HashMap<&'a str, Vec<usize>>,
    /// `<module>.<name>` → the first kind declared so.
    canonical: HashMap<String, usize>,
    types: RefCell<HashMap<usize, bool>>,
}

/// The type fields of one set of declarations.
pub struct TypeFields<'a, 'w> {
    declarations: &'w dyn DeclarationRequests<'a>,
    world: TypeFieldWorld<'w>,
    kinds: OnceCell<KindIndex<'a>>,
}

/// One shape an `extends` chain reaches: its own schema, and the parents that resolve.
struct Extending {
    own: Value,
    written: Vec<Value>,
    parents: Vec<usize>,
}

/// What a value names, before its `extends` is read.
enum Named<'a> {
    /// A declaration's shape.
    Declared { declaration: &'a Value, own: Value, extends: Option<Value> },
    /// An inline declaration's.
    Inline { own: Value, extends: Option<Value> },
    None,
}

impl<'a, 'w> TypeFields<'a, 'w> {
    pub fn new(declarations: &'w dyn DeclarationRequests<'a>, world: TypeFieldWorld<'w>) -> Self {
        TypeFields { declarations, world, kinds: OnceCell::new() }
    }

    /// The field `field` of `declaration`, canonical in its declaring module's scope.
    pub fn canonical_field(&self, declaration: &Value, field: &str) -> Option<Value> {
        (self.world.canonical_field)(declaration, field)
    }

    /// Whether a `!ref` beneath the field `field` of `declaration` was left unread.
    pub fn holds_unread(&self, declaration: &Value, field: &str) -> bool {
        (self.world.holds_unread)(declaration, field)
    }

    fn kind_index(&self) -> &KindIndex<'a> {
        self.kinds.get_or_init(|| {
            let module = |doc: &'a Value| doc.pointer("/metadata/module").and_then(Value::as_str);
            let declared = self.declarations.kind_documents().into_iter().filter_map(|doc| Some(kind_declaration_of(doc)?.declared_in(module(doc), None)));
            let kinds: Vec<Definition<'a>> = builtin_definitions().iter().cloned().chain(declared).filter(|kind| kind.name().is_some()).collect();
            let mut by_name: HashMap<&'a str, Vec<usize>> = HashMap::new();
            let mut canonical = HashMap::new();
            for (at, kind) in kinds.iter().enumerate() {
                by_name.entry(kind.name().unwrap_or_default()).or_default().push(at);
                if kind.module().is_some() {
                    canonical.entry(kind.key()).or_insert(at);
                }
            }
            KindIndex { kinds, by_name, canonical, types: RefCell::default() }
        })
    }

    /// The kind `extends`, written in `writer`, names: `Self` and its own name, a built-in, an import
    /// alias through that module's `Telo.Import`, else a canonical kind.
    fn parent_of(&self, index: &KindIndex<'a>, extends: &str, writer: Option<&str>) -> Option<usize> {
        let (prefix, name) = extends.rsplit_once('.')?;
        if prefix == "Self" || Some(prefix) == writer {
            return index.canonical.get(&format!("{}.{name}", writer?)).copied();
        }
        if prefix == BUILTIN_MODULE {
            return index.canonical.get(extends).copied();
        }
        let imported = writer.and_then(|writer| self.declarations.names().in_module(prefix, Some(writer), None)).filter(|m| kind_of(m) == Some(IMPORT));
        let target = imported.and_then(|import| import.pointer("/metadata/resolvedModule")).and_then(Value::as_str);
        index.canonical.get(&format!("{}.{name}", target.unwrap_or(prefix))).copied()
    }

    /// Each kind of the chain from `kind` to its role, and whether that is `Telo.Type`.
    fn role_chain(&self, index: &KindIndex<'a>, kind: usize) -> (Vec<usize>, bool) {
        let mut chain = Vec::new();
        let mut at = Some(kind);
        while let Some(current) = at.filter(|current| !chain.contains(current)) {
            chain.push(current);
            let definition = &index.kinds[current];
            let key = definition.key();
            if is_role(&key) {
                return (chain, key == TYPE_ROLE);
            }
            let Some(extends) = definition.extends().filter(|extends| !extends.is_empty()) else { break };
            if is_role(extends) {
                return (chain, extends == TYPE_ROLE);
            }
            at = self.parent_of(index, extends, definition.module());
        }
        (chain, false)
    }

    fn is_type(&self, index: &KindIndex<'a>, kind: usize) -> bool {
        if let Some(known) = index.types.borrow().get(&kind) {
            return *known;
        }
        let (_, is_type) = self.role_chain(index, kind);
        index.types.borrow_mut().insert(kind, is_type);
        is_type
    }

    /// The data shapes among the kinds of the name `kind` writes.
    fn type_kinds(&self, kind: &str) -> Vec<usize> {
        let index = self.kind_index();
        let name = kind.rsplit_once('.').map_or(kind, |(_, name)| name);
        index.by_name.get(name).into_iter().flatten().copied().filter(|at| self.is_type(index, *at)).collect()
    }

    /// Whether a kind is a data shape: some kind of that name in scope has the role `Telo.Type`. Read by
    /// name because a resource writes its kind through whatever alias its file declares.
    pub fn is_type_kind(&self, kind: &str) -> bool {
        !self.type_kinds(kind).is_empty()
    }

    /// Whether a declaration of `kind`, a data shape, writing no `schema` may stand for one its kind
    /// derives: a kind along its chain synthesizes one at its root, or names what may.
    fn derives_shapes(&self, kind: &str) -> bool {
        let index = self.kind_index();
        self.type_kinds(kind).into_iter().flat_map(|at| self.role_chain(index, at).0).any(|at| {
            let definition = &index.kinds[at];
            let root = |key: &str| definition.document().get("schema").is_some_and(|schema| schema.get(key).is_some());
            definition.synthesized().is_some() || root(SYNTHESIZED_SCHEMA) || root("$ref")
        })
    }

    /// The schema `declaration` holds, canonical in its module; none for one that is no shape.
    fn declared_shape(&self, declaration: &Value) -> Result<Option<Value>, TypeFieldUnread> {
        if expansion_tag_of(declaration).is_some() {
            return Err(TypeFieldUnread::Expansion);
        }
        let Some(kind) = kind_of(declaration).filter(|kind| self.is_type_kind(kind)) else { return Ok(None) };
        let Some(written) = declaration.get("schema") else {
            return if self.derives_shapes(kind) { Err(TypeFieldUnread::DerivedShape) } else { Ok(None) };
        };
        if !written.is_object() {
            return Ok(None);
        }
        if ["schema", "extends"].iter().any(|field| declaration.get(*field).is_some_and(holds_expansion)) {
            return Err(TypeFieldUnread::Expansion);
        }
        if (self.world.holds_unread)(declaration, "schema") {
            return Err(TypeFieldUnread::Reference);
        }
        if written_shape_schema(written).as_ref() != written {
            return Ok(Some(Value::Object(Default::default())));
        }
        Ok((self.world.canonical_field)(declaration, "schema"))
    }

    fn declared(&self, declaration: &'a Value) -> Result<Named<'a>, TypeFieldUnread> {
        Ok(match self.declared_shape(declaration)? {
            Some(own) => Named::Declared { declaration, own, extends: (self.world.canonical_field)(declaration, "extends") },
            None => Named::None,
        })
    }

    /// What a name nothing here declares names: nothing, or not read while a declaration left whole
    /// may declare it.
    fn missing(&self, name: &str) -> Result<Named<'a>, TypeFieldUnread> {
        (self.world.undrawn)(name).map_or(Ok(Named::None), |why| Err(TypeFieldUnread::UndrawnNames(why)))
    }

    /// The first shape of `candidates`.
    fn first_shape(&self, candidates: Vec<&'a Value>) -> Result<Named<'a>, TypeFieldUnread> {
        for candidate in candidates {
            count_walk_steps(1);
            match self.declared(candidate)? {
                Named::None => {}
                found => return Ok(found),
            }
        }
        Ok(Named::None)
    }

    fn by_name(&self, name: &str, within: Option<&ScopeSite>) -> Result<Named<'a>, TypeFieldUnread> {
        let names = self.declarations.names();
        match names.scope_member(name, within) {
            Some(member) => self.declared(member),
            None => match self.first_shape(names.declarations_of(name))? {
                Named::None => self.missing(name),
                found => Ok(found),
            },
        }
    }

    /// What `value` names or holds, a name read inside `within`.
    fn named(&self, value: &Value, within: Option<&ScopeSite>) -> Result<Named<'a>, TypeFieldUnread> {
        if !truthy(Some(value)) {
            return Ok(Named::None);
        }
        if let Some(name) = value.as_str() {
            return self.by_name(name, within);
        }
        if !value.is_object() {
            return Ok(Named::None);
        }
        if expansion_tag_of(value).is_some() {
            return Err(TypeFieldUnread::Expansion);
        }
        // A `!ref` naming nothing the analysis holds.
        if let Some(target) = ref_sentinel_target(value) {
            return self.missing(&target.name);
        }
        let names = self.declarations.names();
        let written = is_resolved_reference(value).then(|| value["name"].as_str().unwrap_or_default());
        if let Some(name) = written {
            if reference_binding_of(value).is_some() {
                let bound = bound_declaration(value, self.declarations);
                return bound.map_or_else(|| self.missing(name), |bound| self.declared(bound));
            }
            // It names its scope's member first, whatever module-level id stands beside it.
            let local = value.get("alias").is_none_or(|alias| alias == "Self");
            if local && names.scope_member(name, within).is_some() {
                return self.by_name(name, within);
            }
        }
        let id = value.get("$ref").and_then(Value::as_str);
        if let Some((id, (module, name))) = id.and_then(|id| Some((id, parse_canonical_type_schema_id(id)?))) {
            let owned = |m: &&Value| m.pointer("/metadata/module").and_then(Value::as_str) == Some(module);
            let declared = names.declarations_of(name).into_iter().filter(owned).collect();
            return Ok(match self.first_shape(declared)? {
                Named::None => match self.declarations.shapes().and_then(|shapes| shapes(id)) {
                    Some(registered) => Named::Inline { own: registered.clone(), extends: None },
                    None => self.missing(name)?,
                },
                found => found,
            });
        }
        if let Some(own) = value.get("schema").filter(|schema| schema.is_object() || schema.is_array()) {
            return Ok(Named::Inline { own: own.clone(), extends: value.get("extends").cloned() });
        }
        if truthy(value.get("type")) || truthy(value.get("properties")) || value.get(X_TELO_TYPE).is_some() {
            return Ok(Named::Inline { own: value.clone(), extends: None });
        }
        written.map_or(Ok(Named::None), |name| self.by_name(name, within))
    }

    /// The schema a type field holds or names, `value` canonical in the module writing it. `within` is
    /// the scope the declaration it is written in is a member of: a name reads it first.
    pub fn resolve(&self, value: &Value, within: Option<&ScopeSite>) -> TypeField {
        match self.folded(value, within) {
            Ok(Some(schema)) => TypeField::Shape(schema),
            Ok(None) => TypeField::None,
            Err(why) => TypeField::NotRead(why),
        }
    }

    fn folded(&self, value: &Value, within: Option<&ScopeSite>) -> Result<Option<Value>, TypeFieldUnread> {
        let mut shapes: Vec<Extending> = Vec::new();
        // What each name and id met names, and each declaration's shape.
        let mut by_path: HashMap<String, Option<usize>> = HashMap::new();
        let mut by_declaration: HashMap<*const Value, usize> = HashMap::new();
        let mut enter = |shapes: &mut Vec<Extending>, value: &Value| -> Result<Option<usize>, TypeFieldUnread> {
            count_walk_steps(1);
            let path = value.as_str().or_else(|| value.get("$ref")?.as_str().filter(|_| !is_resolved_reference(value)));
            if let Some(known) = path.and_then(|path| by_path.get(path)) {
                return Ok(*known);
            }
            let next = shapes.len();
            let (at, held) = match self.named(value, within)? {
                Named::Declared { declaration, own, extends } => {
                    let at = *by_declaration.entry(declaration).or_insert(next);
                    (Some(at), Some((own, extends)).filter(|_| at == next))
                }
                Named::Inline { own, extends } => (Some(next), Some((own, extends))),
                Named::None => (None, None),
            };
            if let Some((own, extends)) = held {
                let written = match extends {
                    Some(Value::Array(parents)) => parents,
                    Some(single) if truthy(Some(&single)) => vec![single],
                    _ => Vec::new(),
                };
                shapes.push(Extending { own, written, parents: Vec::new() });
            }
            by_path.extend(path.map(|path| (path.to_string(), at)));
            Ok(at)
        };
        if enter(&mut shapes, value)?.is_none() {
            return Ok(None);
        }
        let mut read = 0;
        while read < shapes.len() {
            for parent in std::mem::take(&mut shapes[read].written) {
                let parent = enter(&mut shapes, &parent)?;
                shapes[read].parents.extend(parent);
            }
            read += 1;
        }
        Ok(Some(fold_extending(&shapes)))
    }
}

/// The fold of the first of `shapes`, which leads to every other.
fn fold_extending(shapes: &[Extending]) -> Value {
    let parents = |at: usize| {
        count_walk_steps(shapes[at].parents.len());
        shapes[at].parents.clone()
    };
    let groups: IndexMap<usize, usize> = ReferenceGraph::reached(0, |at| at, |at, next| next.extend(parents(at))).groups().collect();
    let mut folded: HashMap<usize, Value> = HashMap::new();
    let mut open = vec![(0, None)];
    while let Some((at, over)) = open.pop() {
        if folded.contains_key(&at) {
            continue;
        }
        let in_cycle = |other: usize| groups[&other] == groups[&at];
        let over = over.unwrap_or_else(|| shapes_merged_over(at, |at| at, parents, in_cycle));
        let unread: Vec<usize> = over.iter().copied().filter(|other| !in_cycle(*other) && !folded.contains_key(other)).collect();
        if !unread.is_empty() {
            open.push((at, Some(over)));
            open.extend(unread.into_iter().map(|other| (other, None)));
            continue;
        }
        let schemas: Vec<&Value> = over.iter().map(|other| if in_cycle(*other) { &shapes[*other].own } else { &folded[other] }).collect();
        let schema = fold_type_extends(&shapes[at].own, &schemas);
        folded.insert(at, schema);
    }
    folded.remove(&0).unwrap_or_default()
}

/// The shapes the fold of `shape` is merged over, the last winning: its parents, or, where one of them
/// leads back to it (`in_cycle`), every shape a walk from it meets, its last written parent first,
/// each once and none beyond one outside the cycle.
pub(crate) fn shapes_merged_over<N: Copy, K: Eq + Hash>(
    shape: N,
    key: impl Fn(N) -> K,
    parents: impl Fn(N) -> Vec<N>,
    in_cycle: impl Fn(N) -> bool,
) -> Vec<N> {
    let mut queue = parents(shape);
    if !queue.iter().any(|parent| in_cycle(*parent)) {
        return queue;
    }
    let mut met = HashSet::from([key(shape)]);
    let mut over = Vec::new();
    while let Some(at) = queue.pop() {
        count_walk_steps(1);
        if !met.insert(key(at)) {
            continue;
        }
        over.push(at);
        if in_cycle(at) {
            queue.extend(parents(at));
        }
    }
    over.reverse();
    over
}

/// `own_schema` with the `parents` its `extends` resolved to merged in, parents first; the own
/// schema as written where there are none.
pub fn fold_type_extends(own_schema: &Value, parents: &[&Value]) -> Value {
    if parents.is_empty() {
        return own_schema.clone();
    }
    let chain: Vec<&Value> = parents.iter().copied().chain([own_schema]).collect();
    Value::Object(with_joined_root_context(merge_type_schemas(&chain), &chain))
}

/// The declaration a bound reference names, among every declaration held.
pub fn bound_declaration<'a>(reference: &Value, declarations: &dyn DeclarationRequests<'a>) -> Option<&'a Value> {
    let bound = reference_binding_of(reference)?;
    let name = reference.get("name")?.as_str()?;
    let names = declarations.names();
    match &bound.scope {
        Some(within) => names.resolve(name, bound.module.as_deref(), Some(within), None),
        None => names.in_module(name, bound.module.as_deref(), bound.import_path.as_deref()),
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::declaration_requests::{ListRequestOptions, ListRequests};
    use crate::schema_reference::walk_steps;
    use crate::scope_members::NO_SCOPE_MEMBERS;

    /// What `value` holds or names among `declarations`, each already canonical.
    fn resolved(declarations: &[Value], value: &Value) -> TypeField {
        let requests = ListRequests::new(declarations, &NO_SCOPE_MEMBERS, ListRequestOptions::default());
        let world = TypeFieldWorld { canonical_field: &|m, field| m.get(field).cloned(), holds_unread: &|_, _| false, undrawn: &|_| None };
        TypeFields::new(&requests, world).resolve(value, None)
    }

    fn shape(module: &str, name: &str, extends: Value) -> Value {
        json!({ "kind": "Telo.JsonSchema", "metadata": { "name": name, "module": module }, "extends": extends, "schema": { "required": [format!("{module}{name}")] } })
    }

    fn requires(names: &[&str]) -> TypeField {
        TypeField::Shape(json!({ "required": names }))
    }

    /// A canonical id names the shape of the module it holds, never another's of that type name; a
    /// bare name the first declared; a bound reference its binding's.
    #[test]
    fn reads_a_shape_in_the_module_an_id_or_a_binding_names() {
        let declarations = [shape("Acme", "Order", json!(null)), shape("Lib", "Order", json!(null))];
        assert_eq!(resolved(&declarations, &json!({ "$ref": "telo:Lib/Order" })), requires(&["LibOrder"]));
        assert_eq!(resolved(&declarations, &json!("Order")), requires(&["AcmeOrder"]));
        let bound = json!({ "__ref": true, "kind": "Telo.JsonSchema", "name": "Order", "bound": { "module": "Lib" } });
        assert_eq!(resolved(&declarations, &bound), requires(&["LibOrder"]));
        assert_eq!(resolved(&declarations, &json!({ "$ref": "telo:Other/Order" })), TypeField::None);
    }

    /// An inline declaration folds the parents it names; two shapes extending each other are each
    /// folded once.
    #[test]
    fn folds_what_a_shape_extends() {
        let declarations = [shape("Acme", "A", json!("B")), shape("Acme", "B", json!(["A"]))];
        let folded = |value: Value| match resolved(&declarations, &value) {
            TypeField::Shape(schema) => schema["required"].clone(),
            other => panic!("{other:?}"),
        };
        assert_eq!(folded(json!("A")), json!(["AcmeB", "AcmeA"]));
        assert_eq!(folded(json!({ "kind": "Telo.JsonSchema", "extends": "B", "schema": { "required": ["own"] } })), json!(["AcmeA", "AcmeB", "own"]));
    }

    /// A shape is known by its declaration, in whichever spelling a parent names it.
    #[test]
    fn a_shape_enters_a_cycle_once_however_it_is_named() {
        let titled = |name: &str, extends: Value| json!({ "kind": "Telo.JsonSchema", "metadata": { "name": name, "module": "Acme" }, "extends": extends, "schema": { "allOf": [name] } });
        let id = json!({ "$ref": "telo:Acme/A" });
        let bound = json!({ "__ref": true, "kind": "Telo.JsonSchema", "name": "A", "bound": { "module": "Acme" } });
        for back in [&id, &bound] {
            let declarations = [titled("A", json!(["B"])), titled("B", json!([back]))];
            for start in [&json!("A"), &id, &bound] {
                match resolved(&declarations, start) {
                    TypeField::Shape(schema) => assert_eq!(schema["allOf"], json!(["B", "A"]), "{start} through {back}"),
                    other => panic!("{other:?}"),
                }
            }
        }
    }

    /// A shape its kind derives (3d-17) is not read, where a declaration of another role holds none.
    #[test]
    fn tells_a_shape_it_does_not_read_from_none() {
        let kind = |name: &str, extends: &str, schema: Value| json!({ "kind": "Telo.Definition", "metadata": { "name": name, "module": "Acme" }, "extends": extends, "schema": schema });
        let declarations = [
            kind("Columns", "Telo.Type", json!({ "x-telo-synthesized-schema": { "from": "/columns" } })),
            kind("Store", "Telo.Provider", json!({})),
            json!({ "kind": "Self.Columns", "metadata": { "name": "columns", "module": "Acme" }, "columns": {} }),
            json!({ "kind": "Self.Store", "metadata": { "name": "store", "module": "Acme" } }),
        ];
        assert_eq!(resolved(&declarations, &json!("columns")), TypeField::NotRead(TypeFieldUnread::DerivedShape));
        assert_eq!(resolved(&declarations, &json!("store")), TypeField::None);
    }

    /// A chain costs its length and a group in which each shape extends every other what it writes.
    #[test]
    fn a_fold_costs_what_its_extends_write() {
        let names = |shapes: usize| (0..shapes).map(|at| format!("S{at}")).collect::<Vec<_>>();
        let chain = |shapes: usize| {
            let names = names(shapes);
            (0..shapes).map(|at| shape("Acme", &names[at], json!(names.get(at + 1)))).collect::<Vec<_>>()
        };
        let cycle = |shapes: usize| {
            let names = names(shapes);
            names.iter().map(|name| shape("Acme", name, json!(names.iter().filter(|other| *other != name).collect::<Vec<_>>()))).collect::<Vec<_>>()
        };
        let forms: [(&dyn Fn(usize) -> Vec<Value>, [usize; 3]); 2] = [(&chain, [100, 200, 400]), (&cycle, [9, 13, 19])];
        for (declared, sizes) in forms {
            let mut before = None;
            for size in sizes {
                let declarations = declared(size);
                let started = walk_steps();
                assert!(matches!(resolved(&declarations, &json!("S0")), TypeField::Shape(schema) if schema["required"].as_array().map(Vec::len) == Some(size)));
                // What is written about doubles at each size.
                let steps = walk_steps() - started;
                assert!(before.is_none_or(|before| 2 * steps <= 5 * before), "{before:?} steps, then {steps} for {size} shapes");
                before = Some(steps);
            }
        }
    }
}
