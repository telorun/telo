//! When each kind of one analysis evaluates its values, answered once per kind. No twin in Node: its
//! registry holds every schema a walk reaches, so `kindCelEvalSites` and `governedCelEvalSites`
//! (`../../nodejs/src/eval-paths.ts`) read it and remember a walk by the schema's identity; here the
//! schemas are read through the named-shape reader and the store, which answer copies, and what they
//! cannot read is said.
//!
//! An eval site this analysis cannot tell is UNREAD for the whole kind, never a shorter list: a named
//! shape the reader does not read (its reasons), and a kind whose schema is synthesized (a need type,
//! 3e-20; a keyed translations declaration, 3d-16).

use std::cell::{Cell, RefCell};
use std::collections::{HashMap, HashSet};
use std::rc::Rc;
use std::sync::OnceLock;

use indexmap::IndexMap;
use serde_json::Value;
use telorun_sdk_core::value_type::structural_shape_schema;

use crate::definition_ancestry::{root_shape_ref, with_root_shape, EffectiveSchema};
use crate::definition_reference_reach::ReachUnread;
use crate::definition_registry::DefinitionRegistry;
use crate::eval_paths::{cel_eval_sites, kind_cel_eval_sites, CelEvalSites};
use crate::kind_declaration::{Definition, Synthesized};
use crate::manifest_schemas::{expanded_for_reach, manifest_document};
use crate::named_shape_reader::{NamedShapeReader, ShapeAnswer};
use crate::schema_reference::{count_walk_steps, schema_reference_parts, NamedShapeLookup};

/// The role of the built-in documents, whose CEL is evaluated by rules of their own.
const TEMPLATE_ROLE: &str = "Telo.Template";

/// A schema an eval-site walk may enter, as the walk reads it.
#[derive(Clone)]
enum ReachedSchema {
    Read { schema: Rc<Value>, references: Rc<Vec<String>> },
    Absent,
    NotRead(ReachUnread),
}

/// The schemas an eval-site walk enters by reference: the named shapes' through the reader, the kinds'
/// through the store, the shared fragments'.
pub struct EvalSiteSchemas<'w, 'd> {
    defs: &'w DefinitionRegistry<'d>,
    shapes: &'w NamedShapeReader<'w, 'w, 'd>,
    reached: RefCell<HashMap<String, ReachedSchema>>,
}

/// The ids every reference in `schema` names.
fn references_of(schema: &Value) -> Vec<String> {
    let mut out: HashSet<&str> = HashSet::new();
    let mut pending = vec![schema];
    while let Some(node) = pending.pop() {
        count_walk_steps(1);
        match node {
            Value::Array(items) => pending.extend(items),
            Value::Object(map) => {
                out.extend(map.get("$ref").and_then(Value::as_str).and_then(|reference| schema_reference_parts(reference).shape));
                pending.extend(map.values());
            }
            _ => {}
        }
    }
    out.into_iter().map(str::to_string).collect()
}

/// A kind's or a shape's schema as Node's registry holds it: each shared fragment expanded, each node
/// naming a structural shape the object its members compose.
pub fn as_registered(schema: &Value) -> Value {
    fn composed(node: Value) -> Value {
        match node {
            Value::Array(items) => Value::Array(items.into_iter().map(composed).collect()),
            Value::Object(_) => {
                let node = structural_shape_schema(&node, None).unwrap_or(node);
                let Value::Object(map) = node else { return node };
                Value::Object(map.into_iter().map(|(key, value)| (key, composed(value))).collect())
            }
            other => other,
        }
    }
    composed(expanded_for_reach(schema))
}

impl<'w, 'd> EvalSiteSchemas<'w, 'd> {
    pub fn new(defs: &'w DefinitionRegistry<'d>, shapes: &'w NamedShapeReader<'w, 'w, 'd>) -> Self {
        EvalSiteSchemas { defs, shapes, reached: RefCell::default() }
    }

    /// Whether `id` names a named shape rather than a kind's schema.
    pub fn is_named_shape(&self, id: &str) -> bool {
        self.shapes.is_shape_id(id)
    }

    fn schema(&self, id: &str) -> ReachedSchema {
        if let Some(known) = self.reached.borrow().get(id) {
            return known.clone();
        }
        let read = self.read(id);
        self.reached.borrow_mut().insert(id.to_string(), read.clone());
        read
    }

    fn read(&self, id: &str) -> ReachedSchema {
        static SHARED: OnceLock<Value> = OnceLock::new();
        let read = |schema: Value| ReachedSchema::Read { references: Rc::new(references_of(&schema)), schema: Rc::new(schema) };
        if let Some(shared) = manifest_document(id) {
            return read(SHARED.get_or_init(|| expanded_for_reach(shared)).clone());
        }
        if self.is_named_shape(id) {
            return match self.shapes.answer(id) {
                ShapeAnswer::Present([class, ..]) => read(as_registered(&class.schema)),
                ShapeAnswer::Present([]) | ShapeAnswer::Absent => ReachedSchema::Absent,
                ShapeAnswer::NotRead(why) => ReachedSchema::NotRead(ReachUnread::Shape(why)),
            };
        }
        if let Some(why) = self.underivable_kind(id) {
            return ReachedSchema::NotRead(ReachUnread::SynthesizedKind(why));
        }
        self.defs.schema_for_id(id).map_or(ReachedSchema::Absent, |schema| read(as_registered(&schema)))
    }

    /// Why the schema of the kind `id` addresses is not derived here.
    fn underivable_kind(&self, id: &str) -> Option<Synthesized> {
        let kind = self.defs.kind_of_schema_id(id)?;
        self.defs.not_derived(self.defs.resolve(&kind)?)
    }

    /// What `walk` answers of `root`, over the lookup of every schema it reaches; why it cannot be told
    /// where it asks for one that is not read.
    pub fn reading<T>(&self, root: &Value, walk: impl for<'a> FnOnce(&'a Value, &NamedShapeLookup<'_, 'a>) -> T) -> Result<T, ReachUnread> {
        let mut reached: IndexMap<String, ReachedSchema> = IndexMap::new();
        let mut pending = references_of(root);
        while let Some(id) = pending.pop() {
            if reached.contains_key(&id) {
                continue;
            }
            let schema = self.schema(&id);
            if let ReachedSchema::Read { references, .. } = &schema {
                pending.extend(references.iter().cloned());
            }
            reached.insert(id, schema);
        }
        let unread: Cell<Option<&ReachUnread>> = Cell::new(None);
        let answer = walk(root, &|id: &str| match reached.get(id)? {
            ReachedSchema::Read { schema, .. } => Some(&**schema),
            ReachedSchema::Absent => None,
            ReachedSchema::NotRead(why) => {
                unread.set(Some(why));
                None
            }
        });
        match unread.get() {
            Some(why) => Err(why.clone()),
            None => Ok(answer),
        }
    }
}

/// When a resource of one kind has its values evaluated.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KindSites {
    pub sites: CelEvalSites,
    /// The kind's role, where its chain reaches one.
    pub role: Option<String>,
    /// Whether the kind declares an effective schema.
    pub declared: bool,
}

/// The eval sites of every kind asked about.
pub struct KindEvalSites<'w, 'd> {
    defs: &'w DefinitionRegistry<'d>,
    pub schemas: EvalSiteSchemas<'w, 'd>,
    kinds: RefCell<HashMap<String, Result<Rc<KindSites>, ReachUnread>>>,
}

impl<'w, 'd> KindEvalSites<'w, 'd> {
    pub fn new(defs: &'w DefinitionRegistry<'d>, shapes: &'w NamedShapeReader<'w, 'w, 'd>) -> Self {
        KindEvalSites { defs, schemas: EvalSiteSchemas::new(defs, shapes), kinds: RefCell::default() }
    }

    /// Every place a resource of the registered kind `definition` has its values evaluated.
    pub fn of(&self, definition: &Definition<'d>) -> Result<Rc<KindSites>, ReachUnread> {
        let key = definition.key();
        if let Some(known) = self.kinds.borrow().get(&key) {
            return known.clone();
        }
        let read = self.read(definition).map(Rc::new);
        self.kinds.borrow_mut().insert(key, read.clone());
        read
    }

    /// The CEL field rule's sites for a resource of `definition`'s kind; none where no such rule governs
    /// the kind: no effective schema, no role, or a built-in document whose CEL is evaluated by other
    /// rules.
    pub fn governed(&self, definition: &Definition<'d>) -> Result<Option<Rc<KindSites>>, ReachUnread> {
        let kind = self.of(definition)?;
        let governed = kind.declared && kind.role.as_deref().is_some_and(|role| role != TEMPLATE_ROLE);
        Ok(governed.then_some(kind))
    }

    fn read(&self, definition: &Definition<'d>) -> Result<KindSites, ReachUnread> {
        let effective = self.defs.effective_kind_of(definition);
        let role = effective.as_ref().and_then(|effective| effective.role.clone());
        let schema = match effective.map(|effective| effective.schema) {
            Some(EffectiveSchema::NotDerived(why)) => return Err(ReachUnread::SynthesizedKind(why)),
            Some(EffectiveSchema::Declared(schema)) => Some(self.with_root_shape_read(schema)?),
            Some(EffectiveSchema::Undeclared) | None => None,
        };
        let role_definition = role.as_deref().and_then(|role| self.defs.resolve(role)).filter(|role| role.key() != definition.key());
        let sites_of = |schema: Option<&Value>| schema.map(|schema| self.schemas.reading(schema, |schema, lookup| cel_eval_sites(schema, lookup)));
        let own = sites_of(schema.as_ref()).transpose()?.unwrap_or_default();
        let role_sites = sites_of(role_definition.and_then(|role| role.schema())).transpose()?.unwrap_or_default();
        Ok(KindSites { sites: kind_cel_eval_sites(definition, own, role_sites), role, declared: schema.is_some() })
    }

    /// A schema whose root is a `$ref` to a named shape, as the shape written in place.
    fn with_root_shape_read(&self, schema: Value) -> Result<Value, ReachUnread> {
        let shape = match root_shape_ref(&schema).map(|id| self.schemas.schema(id)) {
            Some(ReachedSchema::NotRead(why)) => return Err(why),
            Some(ReachedSchema::Read { schema, .. }) => Some(Value::clone(&schema)),
            Some(ReachedSchema::Absent) | None => None,
        };
        Ok(with_root_shape(schema, &|_| shape.clone()))
    }
}
