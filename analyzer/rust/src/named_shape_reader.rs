//! The one reader of named shapes. A PARTIAL twin of `../../nodejs/src/named-shape-reader.ts`,
//! over one configuration — Node's plain analysis's reader (`plainShapeReader`), every condition
//! true: each shape has one class, its content folded and canonical as the registry holds it,
//! the named-shape references a document writes (`edges`), every reference pair they reach
//! (`reach`) and the stand-in of every shape a document may reference (`standIns`). A verdict over
//! one class is computed once by its reader; the instances of a library imported more than once,
//! the reach beneath a pointer and the comparisons have no reader here.
//!
//! Every declaration is read canonical in its declaring module before it is folded: the
//! analysis's own — the analyzed set's, the copy of each library shape flatten forwards into it
//! included — and every imported library's from its full documents beside.
//!
//! Four skips make an answer "not read", never "no such shape": every verdict reading the
//! reader is silent for it, whole analysis or one id.
//!   (a) an entry module writing a choice or a repeat — whole analysis; lifted by 3e-19;
//!   (b) a `Telo.KeyedTranslations` synthesized schema — that id only; lifted by 3d-16;
//!   (c) a library shape whose declaration writes a choice or a repeat anywhere in its document
//!       (`extends:` included), which Node reads once per configuration of its importer, every
//!       shape whose fold reads one, and every id of a library whose shape identity a choice
//!       writes (a whole-document `!if` / `!switch` / `!for-each`, a tag at `kind:` /
//!       `metadata.name`) — never Absent there, since a choice may declare it — those ids only;
//!       lifted by 3e-19;
//!   (d) every id the reader does not hold of a module declaring a holder the analyzed set
//!       skipped whole (`HolderReach`, `AnalyzedSet::holder_reach`): the holder's inline
//!       declarations and scope members, which Node extracts and collects, may declare it — that
//!       module's ids only, an id the reader holds still Present; lifted by the reach reason's
//!       owner;
//!   (e) a library shape only a version reconciliation replaced declares, and every shape whose
//!       fold reads one: Node resolves a reference to it and validates no value against it, though
//!       the kernel holds no such shape — those ids only.
//!
//! A shape's classes are read only through [`NamedShapeReader::answer`], so an id not read never
//! answers an empty list, and a walk crossing one records it as not read (`kind_shape_walk`).

use indexmap::{IndexMap, IndexSet};
use serde_json::Value;

use telorun_sdk_core::{canonical_type_schema_id, parse_canonical_type_schema_id};
use crate::configured_named_shapes::{configured_named_shapes, LibraryNamedShapes};
use crate::assemble_analyzed_set::HolderUnread;
use crate::definition_registry::DefinitionRegistry;
use crate::kind_declaration::Synthesized;
use crate::named_shape_extends::{FoldedNamedShapeReads, NamedShapeDeclaration};
use crate::schema_reference::schema_reference_parts;

/// One content a shape takes: canonical in its module, its `extends` parents folded.
#[derive(Debug, Clone)]
pub struct ShapeClass {
    pub id: String,
    pub index: usize,
    pub schema: Value,
}

/// One declaration of a named shape the analysis holds, as written.
#[derive(Debug, Clone)]
pub struct NamedShapeDeclarationAt<'g> {
    pub manifest: &'g Value,
    /// Its `metadata.source`: the file it is written in, a scope member's token, or none for an
    /// extraction.
    pub source: Option<&'g str>,
    /// It canonical in its declaring module.
    pub configured: NamedShapeDeclaration,
}

/// Why a reader, or one id, is not read.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Unread {
    /// The entry module writes a choice or a repeat (3e-19).
    EntryExpansion,
    /// The id is a keyed translations kind's synthesized schema (3d-16).
    KeyedTranslations,
    /// The id's fold reads a library shape writing a choice or a repeat (3e-19).
    LibraryExpansion,
    /// The id's fold reads a library shape only a version reconciliation replaced declares.
    ReplacedVersion,
    /// The id's module declares a holder the analyzed set skipped whole, so a declaration
    /// beneath it may declare the id (the reason's owner).
    HolderReach(Box<HolderUnread>),
}

/// What the reader says of an id.
#[derive(Debug, Clone)]
pub enum ShapeAnswer<'a> {
    /// The shape's classes.
    Present(&'a [ShapeClass]),
    /// Nothing declares it as a shape.
    Absent,
    /// The reader cannot say; a verdict reading it stays silent.
    NotRead(Unread),
}

pub struct NamedShapeReader<'r, 'g, 'd> {
    unread: Option<Unread>,
    defs: &'r DefinitionRegistry<'d>,
    by_id: IndexMap<String, Vec<NamedShapeDeclarationAt<'g>>>,
    library_ids: IndexSet<String>,
    /// The imported libraries' own shapes, canonical in the modules declaring them.
    libraries: Vec<NamedShapeDeclaration>,
    /// The shapes each shape's fold reads.
    reads: FoldedNamedShapeReads,
    classes: IndexMap<String, Vec<ShapeClass>>,
    /// The ids whose fold reads a library shape that is not read, each with the reason.
    unread_ids: IndexMap<String, Unread>,
    /// The libraries whose shape identity a choice writes: none of their ids is read.
    choice_identity_modules: IndexSet<String>,
    /// The modules declaring a holder whose reach is not read, each with the reason: none of
    /// their ids the reader does not hold is read.
    holder_reach: IndexMap<String, HolderUnread>,
}

impl<'r, 'g, 'd> NamedShapeReader<'r, 'g, 'd> {
    /// The reader of `declarations` — the analysis's own — and `libraries`' shapes.
    pub fn new(defs: &'r DefinitionRegistry<'d>, declarations: Vec<NamedShapeDeclarationAt<'g>>, library_shapes: LibraryNamedShapes) -> Self {
        let LibraryNamedShapes { shapes: libraries, expansion_ids: written_expansions, choice_identity_modules, replaced_ids } = library_shapes;
        let mut by_id: IndexMap<String, Vec<NamedShapeDeclarationAt<'g>>> = IndexMap::new();
        for declaration in declarations {
            let id = canonical_type_schema_id(&declaration.configured.module, &declaration.configured.name);
            by_id.entry(id).or_default().push(declaration);
        }
        let library_ids: IndexSet<String> =
            libraries.iter().map(|library| canonical_type_schema_id(&library.module, &library.name)).collect();
        let unread_id = |id: &String| {
            let expansion = written_expansions.contains(id)
                || parse_canonical_type_schema_id(id).is_some_and(|(module, _)| choice_identity_modules.contains(module));
            if expansion {
                return Some(Unread::LibraryExpansion);
            }
            replaced_ids.contains(id).then_some(Unread::ReplacedVersion)
        };
        let mut reader = NamedShapeReader {
            unread: None,
            defs,
            by_id,
            library_ids,
            libraries: Vec::new(),
            reads: FoldedNamedShapeReads::new([]),
            classes: IndexMap::new(),
            unread_ids: IndexMap::new(),
            choice_identity_modules: choice_identity_modules.clone(),
            holder_reach: IndexMap::new(),
        };
        let configured: Vec<NamedShapeDeclaration> =
            reader.by_id.values().flatten().map(|declaration| declaration.configured.clone()).collect();
        let reads = FoldedNamedShapeReads::new(configured.iter().chain(&libraries).cloned());
        for id in reader.declared_ids() {
            let mut classes = Vec::new();
            if let Some((module, name)) = parse_canonical_type_schema_id(&id).filter(|_| reader.is_shape_id(&id)) {
                if let Some(why) = reads.reads(module, name).iter().find_map(unread_id) {
                    reader.unread_ids.insert(id.clone(), why);
                    reader.classes.insert(id, classes);
                    continue;
                }
                // Folded over the declarations of the shapes its fold reads, the libraries' beside.
                let relevant: Vec<NamedShapeDeclaration> = reads
                    .reads(module, name)
                    .iter()
                    .flat_map(|each| reader.declarations_of(each))
                    .map(|declaration| declaration.configured.clone())
                    .collect();
                if let Some(schema) = configured_named_shapes(&relevant, &libraries).get(module, name) {
                    classes.push(ShapeClass { id: id.clone(), index: 0, schema });
                }
            }
            reader.classes.insert(id, classes);
        }
        reader.libraries = libraries;
        reader.reads = reads;
        reader
    }

    /// A reader of an analysis whose entry module writes a choice or a repeat: nothing is read.
    pub fn unread(defs: &'r DefinitionRegistry<'d>, why: Unread) -> Self {
        NamedShapeReader {
            unread: Some(why),
            defs,
            by_id: IndexMap::new(),
            library_ids: IndexSet::new(),
            libraries: Vec::new(),
            reads: FoldedNamedShapeReads::new([]),
            classes: IndexMap::new(),
            unread_ids: IndexMap::new(),
            choice_identity_modules: IndexSet::new(),
            holder_reach: IndexMap::new(),
        }
    }

    /// This reader, each module of `holder_reach` declaring a holder whose reach is not read: an
    /// id of one that the reader does not hold is not read, for that holder's reason.
    pub fn with_holder_reach(mut self, holder_reach: IndexMap<String, HolderUnread>) -> Self {
        self.holder_reach = holder_reach;
        self
    }

    /// Why the whole reader is not read; none when it is.
    pub fn unread_reason(&self) -> Option<Unread> {
        self.unread.clone()
    }

    /// Whether `id` names a named shape rather than a kind's schema.
    pub fn is_shape_id(&self, id: &str) -> bool {
        parse_canonical_type_schema_id(id).is_some() && !self.defs.claims_schema_id(id)
    }

    /// Every named-shape id some declaration or library declares.
    pub fn declared_ids(&self) -> Vec<String> {
        let mut out: IndexSet<String> = self.by_id.keys().cloned().collect();
        out.extend(self.library_ids.iter().cloned());
        out.into_iter().collect()
    }

    /// What the reader says of `id`.
    pub fn answer(&self, id: &str) -> ShapeAnswer<'_> {
        if let Some(why) = &self.unread {
            return ShapeAnswer::NotRead(why.clone());
        }
        if let Some((module, name)) = parse_canonical_type_schema_id(id) {
            let keyed = self.defs.resolve(&format!("{module}.{name}")).and_then(|definition| definition.synthesized());
            if keyed == Some(Synthesized::KeyedTranslations) {
                return ShapeAnswer::NotRead(Unread::KeyedTranslations);
            }
        }
        if let Some(why) = self.unread_ids.get(id) {
            return ShapeAnswer::NotRead(why.clone());
        }
        if parse_canonical_type_schema_id(id).is_some_and(|(module, _)| self.choice_identity_modules.contains(module)) {
            return ShapeAnswer::NotRead(Unread::LibraryExpansion);
        }
        match self.classes.get(id) {
            Some(classes) if !classes.is_empty() => ShapeAnswer::Present(classes),
            _ => match parse_canonical_type_schema_id(id).filter(|_| self.is_shape_id(id)).and_then(|(module, _)| self.holder_reach.get(module)) {
                Some(why) => ShapeAnswer::NotRead(Unread::HolderReach(Box::new(why.clone()))),
                None => ShapeAnswer::Absent,
            },
        }
    }

    /// The shapes `id`'s content is folded from, the one whose own content wins first: the shape
    /// itself, then its `extends` parents, the last folded first.
    pub fn folded_from(&self, id: &str) -> IndexSet<String> {
        parse_canonical_type_schema_id(id).map(|(module, name)| self.reads.reads(module, name)).unwrap_or_default()
    }

    /// What the declaration of `id` writes as its own `schema:`, canonical in its module.
    pub fn written_schema_of(&self, id: &str) -> Option<&Value> {
        let library = || self.libraries.iter().find(|each| canonical_type_schema_id(&each.module, &each.name) == id);
        self.declarations_of(id).first().map(|declaration| &declaration.configured).or_else(library).map(|declared| &declared.schema)
    }

    /// The declarations of `id`, as written.
    pub fn declarations_of(&self, id: &str) -> &[NamedShapeDeclarationAt<'g>] {
        self.by_id.get(id).map(Vec::as_slice).unwrap_or_default()
    }
}

/// A reference to a named shape a document writes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShapeEdge {
    /// The reference as written there, canonical.
    pub reference: String,
    pub target: String,
    /// `#`, or the pointer into the target.
    pub pointer: String,
}

/// A reference pair a reach holds: the shape writing the reference — none for the root — and the
/// reference.
#[derive(Debug, Clone)]
pub struct ShapePair {
    pub edge: ShapeEdge,
    pub writer: Option<String>,
}

impl NamedShapeReader<'_, '_, '_> {
    /// The classes of `id` where [`answer`](Self::answer) reads it Present, else none.
    fn classes(&self, id: &str) -> &[ShapeClass] {
        match self.answer(id) {
            ShapeAnswer::Present(classes) => classes,
            ShapeAnswer::Absent | ShapeAnswer::NotRead(_) => &[],
        }
    }

    /// The named-shape references `document` writes, in written order.
    pub fn edges(&self, document: &Value) -> Vec<ShapeEdge> {
        fn visit(reader: &NamedShapeReader, node: &Value, out: &mut Vec<ShapeEdge>) {
            match node {
                Value::Array(items) => items.iter().for_each(|item| visit(reader, item, out)),
                Value::Object(map) => {
                    if let Some(reference) = map.get("$ref").and_then(Value::as_str) {
                        let parts = schema_reference_parts(reference);
                        if let Some(shape) = parts.shape.filter(|shape| reader.is_shape_id(shape)) {
                            out.push(ShapeEdge { reference: reference.to_string(), target: shape.to_string(), pointer: parts.pointer.to_string() });
                        }
                    }
                    for (key, child) in map {
                        if key != "$ref" {
                            visit(reader, child, out);
                        }
                    }
                }
                _ => {}
            }
        }
        let mut out = Vec::new();
        visit(self, document, &mut out);
        out
    }

    /// Every reference pair reached from `roots` — references a root document writes — through
    /// the classes of the shapes they name, each pair once.
    pub fn reach(&self, roots: &[ShapeEdge]) -> Vec<ShapePair> {
        let mut pairs: IndexMap<(Option<String>, String), ShapePair> = IndexMap::new();
        for edge in roots {
            pairs.entry((None, edge.reference.clone())).or_insert_with(|| ShapePair { edge: edge.clone(), writer: None });
        }
        let mut reached: IndexSet<String> = IndexSet::new();
        let mut pending: Vec<String> = Vec::new();
        for edge in roots {
            if reached.insert(edge.target.clone()) {
                pending.push(edge.target.clone());
            }
        }
        while let Some(target) = pending.pop() {
            for class in self.classes(&target) {
                for next in self.edges(&class.schema) {
                    pairs.entry((Some(target.clone()), next.reference.clone())).or_insert_with(|| ShapePair { edge: next.clone(), writer: Some(target.clone()) });
                    if reached.insert(next.target.clone()) {
                        pending.push(next.target.clone());
                    }
                }
            }
        }
        pairs.into_values().collect()
    }

    /// The stand-in of every named shape a document may reference: a document that always compiles
    /// and says nothing, holding each pointer path `roots` and the shapes' own classes name into it,
    /// an empty schema at each.
    pub fn stand_ins<'e>(&self, roots: impl IntoIterator<Item = &'e [ShapeEdge]>) -> IndexMap<String, Value> {
        let mut out: IndexMap<String, Value> = IndexMap::new();
        let hold = |out: &mut IndexMap<String, Value>, edge: &ShapeEdge| {
            let document = out.entry(edge.target.clone()).or_insert_with(|| Value::Object(Default::default()));
            let segments = pointer_segments(&edge.pointer);
            let mut node = document;
            for (i, segment) in segments.iter().enumerate() {
                // A numeric segment indexes a list (`anyOf/0`), every other one a map.
                let list = segments.get(i + 1).is_some_and(|next| !next.is_empty() && next.bytes().all(|b| b.is_ascii_digit()));
                let fresh = || if list { Value::Array(Vec::new()) } else { Value::Object(Default::default()) };
                node = match node {
                    Value::Array(items) => {
                        let index: usize = segment.parse().unwrap_or(0);
                        while items.len() <= index {
                            items.push(Value::Object(Default::default()));
                        }
                        if list && !items[index].is_array() {
                            items[index] = Value::Array(Vec::new());
                        }
                        &mut items[index]
                    }
                    Value::Object(map) => {
                        let child = map.entry(segment.clone()).or_insert_with(fresh);
                        if (list && !child.is_array()) || (!list && !child.is_object()) {
                            *child = fresh();
                        }
                        child
                    }
                    _ => return,
                };
            }
        };
        for id in self.declared_ids() {
            out.entry(id).or_insert_with(|| Value::Object(Default::default()));
        }
        for list in roots {
            for edge in list {
                hold(&mut out, edge);
            }
        }
        for id in self.declared_ids() {
            for class in self.classes(&id) {
                for edge in self.edges(&class.schema) {
                    hold(&mut out, &edge);
                }
            }
        }
        out
    }
}

/// The decoded segments of a JSON Pointer fragment (`#/a/b~1c`).
fn pointer_segments(pointer: &str) -> Vec<String> {
    let body = pointer.strip_prefix('#').unwrap_or(pointer);
    if body.is_empty() || body == "/" {
        return Vec::new();
    }
    body.split('/').skip(1).map(|segment| decode_uri_component(segment).replace("~1", "/").replace("~0", "~")).collect()
}

/// `decodeURIComponent`, a malformed escape kept as written.
fn decode_uri_component(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() && bytes[i + 1].is_ascii_hexdigit() && bytes[i + 2].is_ascii_hexdigit() {
            let hex = |b: u8| (b as char).to_digit(16).expect("a hex digit") as u8;
            out.push(hex(bytes[i + 1]) * 16 + hex(bytes[i + 2]));
            i += 3;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8(out).unwrap_or_else(|_| text.to_string())
}

/// `nodeAtPointer`: the node a pointer names in `document`.
pub fn node_at_pointer<'v>(document: &'v Value, pointer: &str) -> Option<&'v Value> {
    let mut node = document;
    for segment in pointer_segments(pointer) {
        node = match node {
            Value::Object(map) => map.get(&segment)?,
            Value::Array(items) => items.get(segment.parse::<usize>().ok().filter(|i| i.to_string() == segment)?)?,
            _ => return None,
        };
    }
    Some(node)
}
