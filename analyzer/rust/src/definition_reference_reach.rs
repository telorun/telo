//! Reference reach: where a resource's kind reaches. A PARTIAL twin of
//! `../../nodejs/src/definition-reference-reach.ts`: the plain `referenceSites` — every concrete
//! reference, step, scope and schema-from site of a resource, over its kind's
//! inheritance-resolved schema as the kind's own module reads it, static `x-telo-schema-from`
//! anchors and the named shapes of one configuration (`NamedShapeReader::answer`) expanded — and
//! the schema-from anchor resolution. The positions above a slot, the conditioned and decided
//! reach and `declaredReachOf` are owed to 3b-7b Part B.
//!
//! Where the reach cannot read what Node reads, the answer is UNREAD for the whole resource,
//! never a shorter list: a named shape the reader does not read (its reasons), a kind whose
//! schema is synthesized along its author chain or that a slot's value branch reaches through
//! the schema store (a need type, 3e-20; a keyed translations declaration, 3d-16), and a value at
//! a slot holding an expression, which only Node's typed placeholders judge (3b-7b Part A).
//!
//! Every schema is read with its manifest fragments expanded, as Node's loader expands it.

use std::cell::RefCell;
use std::collections::HashMap;

use indexmap::IndexMap;
use serde_json::Value;

use telorun_sdk_core::{canonical_type_schema_id, parse_canonical_type_schema_id, parse_telo_type_ref};

use crate::alias_resolver::AliasResolver;
use crate::definition_registry::DefinitionRegistry;
use crate::extends_resolution::author_schema_chain;
use crate::kind_declaration::{Definition, Synthesized};
use crate::manifest_schemas::expanded_for_reach;
use crate::module_alias_scope::module_alias_scope;
use crate::named_shape_reader::{NamedShapeReader, ShapeAnswer, Unread};
use crate::reach_sites::{reach_sites, site_ref_entry};
use crate::reference_field_map::{value_at_slot, SlotValueBranches, SlotValueUnread, ValueBranchOutcome};
use crate::resolved_reference::is_inline_declaration;
use crate::step_slot::StepSlot;
use crate::value_schema_walk::PathSegment;

/// Why a resource's reach is not read.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReachUnread {
    /// A named shape the reader does not read.
    Shape(Unread),
    /// A kind along the author chain, or one a slot's value branch reaches, is synthesized, its
    /// schema not derived here (a need type, 3e-20; a keyed translations declaration, 3d-16).
    SynthesizedKind(Synthesized),
    /// An inline declaration at a slot holding an expression, which only Node's typed
    /// placeholders judge (3b-7b Part A).
    SlotValue,
}

/// What a value at a reference site is, as `isValueAtSlot` judges it; asked only of an inline
/// declaration.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ValueAtSlot {
    NotAsked,
    Judged(ValueBranchOutcome),
}

/// One concrete site of a resource, owned.
#[derive(Debug, Clone)]
pub struct Site {
    /// The dotted display path (`routes[0].handler`).
    pub path: String,
    pub keys: Vec<PathSegment>,
    /// The value at the site, as enumerated.
    pub data: Value,
    /// Whether a value holds the site — false for the resource root.
    pub held: bool,
    /// How many reference slots meet here.
    pub refs: usize,
    /// The first slot's `x-telo-context`.
    pub context: Option<Value>,
    /// Whether any slot opts a system kind's inline declaration in.
    pub inline: bool,
    pub steps: Vec<StepSlot>,
    pub scopes: Vec<Value>,
    pub schema_from: Vec<Value>,
    pub value: ValueAtSlot,
}

/// The sites of a resource, or why they are not read.
pub type ReferenceSites = Result<Vec<Site>, ReachUnread>;

/// A schema the reach reads, expanded, with the module it is written in.
struct Document {
    schema: Value,
    module: Option<String>,
}

enum KindDocument {
    Schema(Document),
    /// The kind declares no schema along its author chain.
    None { module: Option<String> },
    Synthesized(Synthesized),
}

enum ShapeDocument {
    Present(Document),
    Absent,
    NotRead(Unread),
}

#[derive(Clone, PartialEq, Eq)]
enum DocumentKey {
    Kind(String),
    Shape(String),
}

#[derive(Default)]
struct Documents {
    kinds: HashMap<String, KindDocument>,
    shapes: HashMap<String, ShapeDocument>,
}

/// The reach of one analysis: the registry, the alias tables and the named shapes it reads.
pub struct DefinitionReferenceReach<'w, 'd> {
    defs: &'w DefinitionRegistry<'d>,
    aliases: &'w AliasResolver,
    aliases_by_module: &'w IndexMap<String, AliasResolver>,
    shapes: &'w NamedShapeReader<'w, 'w, 'd>,
    documents: RefCell<Documents>,
}


impl<'w, 'd> DefinitionReferenceReach<'w, 'd> {
    pub fn new(
        defs: &'w DefinitionRegistry<'d>,
        aliases: &'w AliasResolver,
        aliases_by_module: &'w IndexMap<String, AliasResolver>,
        shapes: &'w NamedShapeReader<'w, 'w, 'd>,
    ) -> Self {
        DefinitionReferenceReach { defs, aliases, aliases_by_module, shapes, documents: RefCell::default() }
    }

    /// Every concrete site of `resource`, declared in `module`; none when its kind resolves to no
    /// definition.
    pub fn reference_sites(&self, resource: &Value, module: Option<&str>) -> ReferenceSites {
        let Some(kind) = resource.get("kind").and_then(Value::as_str) else { return Ok(Vec::new()) };
        let scope = module_alias_scope(module, self.aliases, self.aliases_by_module);
        let Some(key) = self.defs.kind_key_of(kind, Some(scope)) else { return Ok(Vec::new()) };
        loop {
            let misses: RefCell<Vec<DocumentKey>> = RefCell::default();
            let found = {
                let documents = self.documents.borrow();
                self.enumerate(&documents, &key, resource, &misses)
            };
            let misses = misses.into_inner();
            if misses.is_empty() {
                return found;
            }
            self.fill(misses);
        }
    }

    /// The effective author schema of `definition` as the reach reads it, expanded; `None` for
    /// one that declares none.
    pub fn effective_schema(&self, definition: &Definition<'d>) -> Result<Option<Value>, ReachUnread> {
        let key = definition.key();
        if !self.documents.borrow().kinds.contains_key(&key) {
            self.fill(vec![DocumentKey::Kind(key.clone())]);
        }
        match self.documents.borrow().kinds.get(&key) {
            Some(KindDocument::Schema(document)) => Ok(Some(document.schema.clone())),
            Some(KindDocument::Synthesized(why)) => Err(ReachUnread::SynthesizedKind(*why)),
            _ => Ok(None),
        }
    }

    fn fill(&self, misses: Vec<DocumentKey>) {
        let mut documents = self.documents.borrow_mut();
        for miss in misses {
            match miss {
                DocumentKey::Kind(key) => {
                    let document = self.kind_document(&key);
                    documents.kinds.insert(key, document);
                }
                DocumentKey::Shape(id) => {
                    let document = match self.shapes.answer(&id) {
                        ShapeAnswer::Present(classes) => match classes.first() {
                            Some(class) => ShapeDocument::Present(Document {
                                schema: expanded_for_reach(&class.schema),
                                module: parse_canonical_type_schema_id(&id).map(|(module, _)| module.to_string()),
                            }),
                            None => ShapeDocument::Absent,
                        },
                        ShapeAnswer::Absent => ShapeDocument::Absent,
                        ShapeAnswer::NotRead(why) => ShapeDocument::NotRead(why),
                    };
                    documents.shapes.insert(id, document);
                }
            }
        }
    }

    fn kind_document(&self, key: &str) -> KindDocument {
        let Some(definition) = self.defs.resolve(key) else { return KindDocument::None { module: None } };
        let module = definition.module().map(str::to_string);
        let resolve = |kind: &str| self.defs.resolve(kind);
        if let Some(why) = author_schema_chain(definition, &resolve).iter().find_map(|link| link.synthesized()) {
            return KindDocument::Synthesized(why);
        }
        match self.defs.effective_schema_of(definition) {
            Some(schema) => KindDocument::Schema(Document { schema: expanded_for_reach(&schema), module }),
            None => KindDocument::None { module },
        }
    }

    fn enumerate(&self, documents: &Documents, key: &str, resource: &Value, misses: &RefCell<Vec<DocumentKey>>) -> ReferenceSites {
        let empty = Value::Object(Default::default());
        let (root, root_module) = match documents.kinds.get(key) {
            None => {
                misses.borrow_mut().push(DocumentKey::Kind(key.to_string()));
                return Ok(Vec::new());
            }
            Some(KindDocument::Synthesized(why)) => return Err(ReachUnread::SynthesizedKind(*why)),
            Some(KindDocument::None { module }) => (&empty, module.clone()),
            Some(KindDocument::Schema(document)) => (&document.schema, document.module.clone()),
        };
        // The module each document reached is written in: what `telo://Self/<Type>` names there,
        // and whose alias table names the rest.
        let mut modules: Vec<(*const Value, Option<String>)> = vec![(root as *const Value, root_module)];
        for document in documents.kinds.values() {
            if let KindDocument::Schema(document) = document {
                modules.push((&document.schema as *const Value, document.module.clone()));
            }
        }
        for document in documents.shapes.values() {
            if let ShapeDocument::Present(document) = document {
                modules.push((&document.schema as *const Value, document.module.clone()));
            }
        }
        let module_of = |document: &Value| -> Option<Option<String>> {
            modules.iter().find(|(at, _)| std::ptr::eq(*at, document)).map(|(_, module)| module.clone())
        };
        let unread: RefCell<Option<ReachUnread>> = RefCell::new(None);
        let schema_from = |expression: &Value, document: &Value| -> Option<(&Value, &Value)> {
            let expression = expression.as_str()?;
            let module = module_of(document)?;
            let (anchor, pointer) = static_anchor(expression)?;
            let scope = module_alias_scope(module.as_deref(), self.aliases, self.aliases_by_module);
            let definition = self.defs.resolve(&scope.resolve_kind(anchor)?)?;
            let anchor_document = match documents.kinds.get(&definition.key()) {
                None => {
                    misses.borrow_mut().push(DocumentKey::Kind(definition.key()));
                    return None;
                }
                Some(KindDocument::Synthesized(why)) => {
                    *unread.borrow_mut() = Some(ReachUnread::SynthesizedKind(*why));
                    return None;
                }
                Some(KindDocument::None { .. }) => return None,
                Some(KindDocument::Schema(document)) => &document.schema,
            };
            let node = navigate_json_pointer(anchor_document, &pointer).filter(|node| node.is_object() || node.is_array())?;
            Some((anchor_document, node))
        };
        let shapes = |reference: &str, document: &Value| -> Option<&Value> {
            let module = module_of(document)?;
            let scope = module_alias_scope(module.as_deref(), self.aliases, self.aliases_by_module);
            let id = shape_id(reference, module.as_deref(), scope)?;
            match documents.shapes.get(&id) {
                None => {
                    misses.borrow_mut().push(DocumentKey::Shape(id));
                    None
                }
                Some(ShapeDocument::Present(document)) => Some(&document.schema),
                Some(ShapeDocument::Absent) => None,
                Some(ShapeDocument::NotRead(why)) => {
                    *unread.borrow_mut() = Some(ReachUnread::Shape(why.clone()));
                    None
                }
            }
        };
        let sites = reach_sites(root, resource, &schema_from, &shapes);
        if !misses.borrow().is_empty() {
            return Ok(Vec::new());
        }
        if let Some(why) = unread.borrow_mut().take() {
            return Err(why);
        }
        let mut out = Vec::with_capacity(sites.len());
        for site in sites {
            let value = if site.refs.is_empty() || !is_inline_declaration(site.data) {
                ValueAtSlot::NotAsked
            } else {
                let slots: Vec<SlotValueBranches> = site
                    .refs
                    .iter()
                    .map(|r| SlotValueBranches { own: r.branches.own.clone(), alternatives: r.branches.alternatives.clone(), document: r.branches.document })
                    .collect();
                match value_at_slot(site.data, &slots, self.defs) {
                    Ok(outcome) => ValueAtSlot::Judged(outcome),
                    Err(SlotValueUnread::Expression) => return Err(ReachUnread::SlotValue),
                    Err(SlotValueUnread::Synthesized(why)) => return Err(ReachUnread::SynthesizedKind(why)),
                }
            };
            let entry = site_ref_entry(&site);
            out.push(Site {
                path: site.path.clone(),
                keys: site.keys.clone(),
                data: site.data.clone(),
                held: site.held,
                refs: site.refs.len(),
                context: entry.context.cloned(),
                inline: entry.inline,
                steps: site.steps.clone(),
                scopes: site.scopes.clone(),
                schema_from: site.schema_from.iter().map(|each| each.schema_from.clone()).collect(),
                value,
            });
        }
        Ok(out)
    }
}

/// A static `x-telo-schema-from` anchor — an alias-qualified kind and a pointer into its schema
/// (`Acme.Outcomes/$defs/Returns`); a relative or single-segment anchor is per resource.
fn static_anchor(expression: &str) -> Option<(&str, String)> {
    let expression = expression.strip_prefix('/').unwrap_or(expression);
    let (anchor, rest) = expression.split_once('/')?;
    anchor.contains('.').then(|| (anchor, format!("/{rest}")))
}

/// `navigateJsonPointer`: each segment as written, through objects and lists alike.
fn navigate_json_pointer<'a>(schema: &'a Value, pointer: &str) -> Option<&'a Value> {
    let mut current = schema;
    for segment in pointer.split('/').skip(1) {
        current = match current {
            Value::Object(map) => map.get(segment)?,
            Value::Array(items) => items.get(segment.parse::<usize>().ok().filter(|i| i.to_string() == segment)?)?,
            _ => return None,
        };
    }
    Some(current)
}

/// `shapeId`: the canonical id of the named shape a non-local `$ref` written in `module` names —
/// the id itself once canonical, an authored `telo://<authority>/<Type>` resolved through `scope`.
pub fn shape_id(reference: &str, module: Option<&str>, scope: &AliasResolver) -> Option<String> {
    if parse_canonical_type_schema_id(reference).is_some() {
        return Some(reference.to_string());
    }
    let (authority, type_name) = parse_telo_type_ref(reference)?;
    let owner = if authority == "Self" { module? } else { scope.declaring_module(authority, type_name)? };
    Some(canonical_type_schema_id(owner, type_name))
}

