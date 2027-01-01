//! Reference reach: where a resource's kind reaches. A PARTIAL twin of
//! `../../nodejs/src/definition-reference-reach.ts`: the plain `referenceSites` — every concrete
//! reference, step, scope and schema-from site of a resource, over its kind's
//! inheritance-resolved schema as the kind's own module reads it, static `x-telo-schema-from`
//! anchors and the named shapes of one configuration (`NamedShapeReader::answer`) expanded — the
//! patterns its kind declares, expanded the same way (`declaredReachOf`), and the schema-from anchor
//! resolution. The positions above a slot (`reachPositions`) are owed to 3c-9, the conditioned and
//! decided reach to 3e-19.
//!
//! The reach answers sites only: whether a value at a site is one of its slots' value branches is
//! the caller's judgement (`reference_field_map::value_at_slot`), each site carrying what that
//! judgement reads of its slots. Where the reach cannot read what Node reads, the answer is UNREAD
//! for the whole resource, never a shorter list: a named shape the reader does not read (its
//! reasons), and a kind whose schema is synthesized along its author chain (a need type, 3e-20; a
//! keyed translations declaration, 3d-16).
//!
//! Every schema is read with its manifest fragments expanded, as Node's loader expands it.

use std::cell::{OnceCell, RefCell};
use std::collections::HashMap;
use std::rc::Rc;

use indexmap::IndexMap;
use serde_json::Value;

use telorun_sdk_core::{canonical_type_schema_id, parse_canonical_type_schema_id, parse_telo_type_ref};

use crate::alias_resolver::AliasResolver;
use crate::declared_reach::{declared_reach, DeclaredReach};
use crate::definition_registry::DefinitionRegistry;
use crate::extends_resolution::author_schema_chain;
use crate::kind_declaration::{Definition, Synthesized};
use crate::manifest_schemas::expanded_for_reach;
use crate::module_alias_scope::module_alias_scope;
use crate::named_shape_reader::{NamedShapeReader, ShapeAnswer, Unread};
use crate::reach_sites::{drives_sites, reach_sites, site_ref_entry, EnclosingDefault};
use crate::ref_slot::RefSlotUses;
use crate::reference_field_map::SlotValueBranches;
use crate::reference_reach::pattern_text;
use crate::schema_from_sites::read_schema_from;
use crate::step_slot::StepSlot;
use crate::value_schema_walk::PathSegment;

/// Why a resource's reach is not read.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReachUnread {
    /// A named shape the reader does not read.
    Shape(Unread),
    /// A kind along the author chain, or a static schema-from anchor's, is synthesized, its
    /// schema not derived here (a need type, 3e-20; a keyed translations declaration, 3d-16).
    SynthesizedKind(Synthesized),
}

/// One reference slot at a site, owned: what `isValueAtSlot` reads of it.
#[derive(Debug, Clone)]
pub struct SiteSlot {
    pub own: Vec<Value>,
    pub alternatives: Vec<(Value, Option<Vec<(Value, Value)>>)>,
    pub document: Rc<Value>,
}

impl SiteSlot {
    /// The slot as `value_at_slot` reads it.
    pub fn branches(&self) -> SlotValueBranches<'_, '_> {
        SlotValueBranches {
            own: self.own.iter().collect(),
            alternatives: self
                .alternatives
                .iter()
                .map(|(node, members)| (node, members.as_ref().map(|members| members.iter().map(|(member, at)| (member, at)).collect())))
                .collect(),
            document: &self.document,
        }
    }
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
    /// The reference slots meeting here.
    pub slots: Vec<SiteSlot>,
    /// Every kind they declare, each once.
    pub kinds: Vec<String>,
    /// The first slot's `x-telo-context`.
    pub context: Option<Value>,
    /// Whether any slot opts a system kind's inline declaration in.
    pub inline: bool,
    /// The first `inputs:` pointer a slot here writes.
    pub inputs: Option<String>,
    /// What the slots here do with the target.
    pub uses: RefSlotUses,
    /// The default the schema declares for the selector of [`uses`](Self::uses)' case map.
    pub selector_default: EnclosingDefault,
    pub steps: Vec<StepSlot>,
    pub scopes: Vec<Value>,
    pub schema_from: Vec<SiteSchemaFrom>,
}

/// An `x-telo-schema-from` slot at a site, owned.
#[derive(Debug, Clone)]
pub struct SiteSchemaFrom {
    pub schema_from: Value,
    /// The declared pattern of the slot, as a message names it.
    pub field_path: String,
    /// True when a schema-from anchor's schema writes it.
    pub via_anchor: bool,
}

impl Site {
    /// Every non-reference alternative of the slots here: the branches each slot's own node unions,
    /// then the slot's alternatives at its pattern.
    pub fn value_branches(&self) -> impl Iterator<Item = &Value> {
        self.slots.iter().flat_map(|slot| slot.own.iter().chain(slot.alternatives.iter().map(|(node, _)| node)))
    }
}

/// The sites of a resource, or why they are not read.
pub type ReferenceSites = Result<Vec<Site>, ReachUnread>;

/// A schema the reach reads, expanded, with the module it is written in.
struct Document {
    schema: Rc<Value>,
    module: Option<String>,
    /// Whether a resource of it can hold a site, told once for all of them.
    drives: OnceCell<bool>,
}

impl Document {
    fn new(schema: &Value, module: Option<String>) -> Self {
        Document { schema: Rc::new(expanded_for_reach(schema)), module, drives: OnceCell::new() }
    }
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
    /// Each schema held, by where it stands, with the module it is written in: what
    /// `telo://Self/<Type>` names there, and whose alias table names the rest.
    held: HashMap<*const Value, (Rc<Value>, Option<String>)>,
}

impl Documents {
    fn hold(&mut self, document: &Document) {
        self.held.insert(Rc::as_ptr(&document.schema), (document.schema.clone(), document.module.clone()));
    }
}

/// The reach of one analysis: the registry, the alias tables and the named shapes it reads.
pub struct DefinitionReferenceReach<'w, 'd> {
    defs: &'w DefinitionRegistry<'d>,
    aliases: &'w AliasResolver,
    aliases_by_module: &'w IndexMap<String, AliasResolver>,
    shapes: &'w NamedShapeReader<'w, 'w, 'd>,
    documents: RefCell<Documents>,
    /// What each kind declares, by its key.
    declared: RefCell<HashMap<String, Result<Rc<DeclaredReach>, ReachUnread>>>,
}

impl<'w, 'd> DefinitionReferenceReach<'w, 'd> {
    pub fn new(
        defs: &'w DefinitionRegistry<'d>,
        aliases: &'w AliasResolver,
        aliases_by_module: &'w IndexMap<String, AliasResolver>,
        shapes: &'w NamedShapeReader<'w, 'w, 'd>,
    ) -> Self {
        DefinitionReferenceReach { defs, aliases, aliases_by_module, shapes, documents: RefCell::default(), declared: RefCell::default() }
    }

    /// Every concrete site of `resource`, declared in `module`; none when its kind resolves to no
    /// definition.
    pub fn reference_sites(&self, resource: &Value, module: Option<&str>) -> ReferenceSites {
        let Some(key) = self.kind_key(resource, module) else { return Ok(Vec::new()) };
        self.reading(|documents, misses| self.enumerate(documents, &key, resource, misses))
    }

    /// The patterns the kind of `resource`, declared in `module`, declares, schema-from slots expanded;
    /// none when it resolves to no definition.
    pub fn declared_reach_of(&self, resource: &Value, module: Option<&str>) -> Result<Option<Rc<DeclaredReach>>, ReachUnread> {
        let Some(key) = self.kind_key(resource, module) else { return Ok(None) };
        if let Some(known) = self.declared.borrow().get(&key) {
            return known.clone().map(Some);
        }
        let read = self.reading(|documents, misses| self.declared_by(documents, &key, misses)).map(Rc::new);
        self.declared.borrow_mut().insert(key, read.clone());
        read.map(Some)
    }

    /// The key of the kind `resource` writes, read in `module`'s scope.
    fn kind_key(&self, resource: &Value, module: Option<&str>) -> Option<String> {
        let kind = resource.get("kind").and_then(Value::as_str)?;
        self.defs.kind_key_of(kind, Some(module_alias_scope(module, self.aliases, self.aliases_by_module)))
    }

    /// What `read` answers once it misses no document, each miss read before it is asked again.
    fn reading<T>(&self, read: impl Fn(&Documents, &RefCell<Vec<DocumentKey>>) -> T) -> T {
        loop {
            let misses: RefCell<Vec<DocumentKey>> = RefCell::default();
            let answer = read(&self.documents.borrow(), &misses);
            let misses = misses.into_inner();
            if misses.is_empty() {
                return answer;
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
            Some(KindDocument::Schema(document)) => Ok(Some(Value::clone(&document.schema))),
            Some(KindDocument::Synthesized(why)) => Err(ReachUnread::SynthesizedKind(*why)),
            _ => Ok(None),
        }
    }

    /// Reads the documents missed, and every shape one of them names on the way, so a reach asks
    /// again once for a chain of them.
    fn fill(&self, misses: Vec<DocumentKey>) {
        let mut documents = self.documents.borrow_mut();
        let mut pending = misses;
        while let Some(miss) = pending.pop() {
            match miss {
                DocumentKey::Kind(key) => {
                    let document = self.kind_document(&key);
                    if let KindDocument::Schema(document) = &document {
                        documents.hold(document);
                    }
                    documents.kinds.insert(key, document);
                }
                DocumentKey::Shape(id) if documents.shapes.contains_key(&id) => {}
                DocumentKey::Shape(id) => {
                    let document = match self.shapes.answer(&id) {
                        ShapeAnswer::Present([class, ..]) => {
                            pending.extend(self.shapes.edges(&class.schema).into_iter().map(|edge| DocumentKey::Shape(edge.target)));
                            let module = parse_canonical_type_schema_id(&id).map(|(module, _)| module.to_string());
                            let document = Document::new(&class.schema, module);
                            documents.hold(&document);
                            ShapeDocument::Present(document)
                        }
                        ShapeAnswer::Present([]) | ShapeAnswer::Absent => ShapeDocument::Absent,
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
            Some(schema) => KindDocument::Schema(Document::new(&schema, module)),
            None => KindDocument::None { module },
        }
    }

    /// The patterns the kind `key` declares, over `documents`.
    fn declared_by(&self, documents: &Documents, key: &str, misses: &RefCell<Vec<DocumentKey>>) -> Result<DeclaredReach, ReachUnread> {
        let empty = Value::Object(Default::default());
        let Some(root) = self.root_document(documents, key, &empty, misses)? else { return Ok(DeclaredReach { references: Vec::new(), stops: Vec::new() }) };
        let expansions = Expansions { reach: self, documents, root, misses, unread: RefCell::new(None) };
        let declared = declared_reach(root.schema, Some(&|expression, document| expansions.schema_from(expression, document)), Some(&|reference, document| expansions.shape(reference, document)));
        expansions.unread.into_inner().map_or(Ok(declared), Err)
    }

    /// The document the kind `key` is read from, `empty` for one declaring no schema; none while it is
    /// missed.
    fn root_document<'a>(
        &self,
        documents: &'a Documents,
        key: &str,
        empty: &'a Value,
        misses: &RefCell<Vec<DocumentKey>>,
    ) -> Result<Option<RootDocument<'a>>, ReachUnread> {
        match documents.kinds.get(key) {
            None => {
                misses.borrow_mut().push(DocumentKey::Kind(key.to_string()));
                Ok(None)
            }
            Some(KindDocument::Synthesized(why)) => Err(ReachUnread::SynthesizedKind(*why)),
            Some(KindDocument::None { module }) => Ok(Some(RootDocument { schema: empty, module: module.as_deref() })),
            Some(KindDocument::Schema(document)) => Ok(Some(RootDocument { schema: &document.schema, module: document.module.as_deref() })),
        }
    }

    fn enumerate(&self, documents: &Documents, key: &str, resource: &Value, misses: &RefCell<Vec<DocumentKey>>) -> ReferenceSites {
        let empty = Value::Object(Default::default());
        if let Some(KindDocument::Schema(document)) = documents.kinds.get(key) {
            if !document.drives.get_or_init(|| drives_sites(&document.schema)) {
                return Ok(Vec::new());
            }
        }
        let Some(root) = self.root_document(documents, key, &empty, misses)? else { return Ok(Vec::new()) };
        let expansions = Expansions { reach: self, documents, root, misses, unread: RefCell::new(None) };
        let sites = reach_sites(root.schema, resource, &|expression, document| expansions.schema_from(expression, document), &|reference, document| expansions.shape(reference, document));
        if !misses.borrow().is_empty() {
            return Ok(Vec::new());
        }
        if let Some(why) = expansions.unread.borrow_mut().take() {
            return Err(why);
        }
        let document_of = |at: &Value| -> Rc<Value> {
            documents.held.get(&(at as *const Value)).map(|(held, _)| held.clone()).unwrap_or_else(|| Rc::new(at.clone()))
        };
        let mut out = Vec::with_capacity(sites.len());
        for site in sites {
            let entry = site_ref_entry(&site);
            let slots = site
                .refs
                .iter()
                .map(|r| SiteSlot {
                    own: r.branches.own.iter().map(|branch| (*branch).clone()).collect(),
                    alternatives: r
                        .branches
                        .alternatives
                        .iter()
                        .map(|(node, members)| {
                            ((*node).clone(), members.as_ref().map(|members| members.iter().map(|(member, at)| ((*member).clone(), (*at).clone())).collect()))
                        })
                        .collect(),
                    document: document_of(r.branches.document),
                })
                .collect();
            out.push(Site {
                path: site.path.clone(),
                keys: site.keys.clone(),
                data: site.data.clone(),
                held: site.held,
                slots,
                kinds: entry.kinds.iter().map(|kind| kind.to_string()).collect(),
                context: entry.context.cloned(),
                inline: entry.inline,
                inputs: entry.inputs.map(str::to_string),
                uses: entry.uses,
                selector_default: entry.selector_default,
                steps: site.steps.clone(),
                scopes: site.scopes.clone(),
                schema_from: site
                    .schema_from
                    .iter()
                    .map(|each| SiteSchemaFrom { schema_from: each.schema_from.clone(), field_path: pattern_text(&each.field_keys), via_anchor: each.via_anchor })
                    .collect(),
            });
        }
        Ok(out)
    }
}

/// The document a kind's reach is entered at, with the module it is written in.
#[derive(Clone, Copy)]
struct RootDocument<'a> {
    schema: &'a Value,
    module: Option<&'a str>,
}

/// What the stops of one kind's reach hand off to, over the documents read so far: a document missed is
/// recorded, and one that cannot be read leaves the whole reach unread.
struct Expansions<'a, 'w, 'd> {
    reach: &'a DefinitionReferenceReach<'w, 'd>,
    documents: &'a Documents,
    root: RootDocument<'a>,
    misses: &'a RefCell<Vec<DocumentKey>>,
    unread: RefCell<Option<ReachUnread>>,
}

impl<'a> Expansions<'a, '_, '_> {
    /// The alias scope of the module `document` is written in, and that module.
    fn scope_of(&self, document: &Value) -> Option<(&AliasResolver, Option<&'a str>)> {
        let module = match std::ptr::eq(document, self.root.schema) {
            true => self.root.module,
            false => self.documents.held.get(&(document as *const Value)).map(|(_, module)| module.as_deref())?,
        };
        Some((module_alias_scope(module, self.reach.aliases, self.reach.aliases_by_module), module))
    }

    /// The document and node a static schema-from anchor written in `document` names.
    fn schema_from(&self, expression: &Value, document: &Value) -> Option<(&'a Value, &'a Value)> {
        let (scope, _) = self.scope_of(document)?;
        let (anchor, pointer) = static_anchor(expression.as_str()?)?;
        let definition = self.reach.defs.resolve(&scope.resolve_kind(anchor)?)?;
        let anchor_document = match self.documents.kinds.get(&definition.key()) {
            None => {
                self.misses.borrow_mut().push(DocumentKey::Kind(definition.key()));
                return None;
            }
            Some(KindDocument::Synthesized(why)) => {
                *self.unread.borrow_mut() = Some(ReachUnread::SynthesizedKind(*why));
                return None;
            }
            Some(KindDocument::None { .. }) => return None,
            Some(KindDocument::Schema(document)) => &*document.schema,
        };
        let node = navigate_json_pointer(anchor_document, &pointer).filter(|node| node.is_object() || node.is_array())?;
        Some((anchor_document, node))
    }

    /// The schema of the named shape `reference`, written in `document`, names.
    fn shape(&self, reference: &str, document: &Value) -> Option<&'a Value> {
        let (scope, module) = self.scope_of(document)?;
        let id = shape_id(reference, module, scope)?;
        match self.documents.shapes.get(&id) {
            None => {
                self.misses.borrow_mut().push(DocumentKey::Shape(id));
                None
            }
            Some(ShapeDocument::Present(document)) => Some(&*document.schema),
            Some(ShapeDocument::Absent) => None,
            Some(ShapeDocument::NotRead(why)) => {
                *self.unread.borrow_mut() = Some(ReachUnread::Shape(why.clone()));
                None
            }
        }
    }
}

/// A static `x-telo-schema-from` anchor — an alias-qualified kind and a pointer into its schema
/// (`Acme.Outcomes/$defs/Returns`); a relative or single-segment anchor is per resource.
fn static_anchor(expression: &str) -> Option<(&str, String)> {
    read_schema_from(expression).filter(|read| read.anchor.contains('.')).map(|read| (read.anchor, read.pointer))
}

/// `navigateJsonPointer`: each segment as written, through objects and lists alike.
pub fn navigate_json_pointer<'a>(schema: &'a Value, pointer: &str) -> Option<&'a Value> {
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

