//! The concrete-site enumeration of a kind's reach: the reference, step, scope and schema-from
//! sites of one resource's data. A PARTIAL twin of `../../nodejs/src/reach-sites.ts`: `reachSites`
//! over one configuration — schema and data in tandem, recursion unrolled as deep as the data
//! goes, static schema-from anchors and named shapes expanded — each reference site with what
//! `isValueAtSlot` reads of its slots; `siteRefEntry` as far as inline extraction, own-value
//! positions, the reference verdicts and the call graph read it, a use case map's selector default
//! included (`enclosingDefault`) — and the argument maps a kind's own slots pair with
//! the property each pointer names (`declaredArgumentMaps`). The positions above a slot
//! (`reachPositions`) are owed to 3c-9, the object enclosing a concrete slot (`enclosingProperty`,
//! `feedingSlots`, `fedMembers`) to 3c-10, `drivenSites` to 3c-12 and the reach conditioned on varying
//! shapes to 3e-19.
//!
//! The walk keeps its work on the heap and follows only the patterns the data has places for, each
//! place named by its id among the paths it shares ([`ValuePlaces`]), so what it costs is the reaches
//! it enters and the places it finds.

use std::cell::OnceCell;
use std::collections::{HashMap, HashSet};
use std::rc::Rc;

use indexmap::{IndexMap, IndexSet};
use serde_json::Value;
use telorun_sdk_core::manifest_path::concrete_path_of;

use crate::reference_reach::{
    expansions_at, reach_of_schema, Expansion, PatternSegment, BranchChoice, ReachIdentity, SchemaFromResolver, SchemaReach,
    ShapeResolver,
};
use crate::ref_slot::{ref_slot_uses, RefSlotUses};
use crate::reference_field_map::SlotValueBranches;
use crate::manifest_schemas::expanded_manifest_document;
use crate::schema_reference::{count_walk_steps, follow_schema_references, PathId, SharedPaths};
use crate::schema_error_report::unescape_segment;
use crate::step_slot::StepSlot;
use crate::value_schema_walk::PathSegment;

/// A reference slot at a concrete site.
pub struct ReachRef<'s, 'v> {
    pub kinds: Vec<String>,
    /// The declared pattern, relative to the resource root.
    pub field_keys: Vec<PatternSegment>,
    pub context: Option<&'s Value>,
    pub inline: bool,
    /// The slot's `inputs:` pointer.
    pub inputs: Option<&'s str>,
    /// What `isValueAtSlot` reads of the slot here.
    pub branches: SlotValueBranches<'s, 'v>,
    /// The schema node declaring it.
    node: &'s Value,
    /// The reach recording it, and where there: its path and its place among that path's slots.
    entered: Rc<Entered<'s>>,
    recorded: (usize, usize),
}

/// The `default:` a schema declares for a property of the object enclosing a slot.
#[derive(Debug, Clone, PartialEq)]
pub enum EnclosingDefault {
    Declared(Value),
    /// None is declared.
    Absent,
    /// The object, or what the property is, is declared where this reader does not follow: a slot at
    /// the root of a named shape, a property that is a reference (3c-10).
    Unread,
}

impl ReachRef<'_, '_> {
    /// `enclosingDefault`: the default of the property `pointer` names relative to the object
    /// enclosing this slot.
    fn enclosing_default(&self, pointer: &str) -> EnclosingDefault {
        let reach = &self.entered.reach;
        let path = &reach.paths[self.recorded.0];
        let enclosing = reach.enclosing_declarations(path.pattern, &path.refs[self.recorded.1]);
        let Some(property) = property_of_enclosing(&enclosing, reach.document, pointer) else { return EnclosingDefault::Absent };
        let nested = pointer.matches('/').count() > 1;
        match property.default {
            Some(default) => EnclosingDefault::Declared(default.clone()),
            None if enclosing.is_empty() || (nested && !property.declared) => EnclosingDefault::Unread,
            None if property.node.is_some_and(|node| node.get("$ref").is_some()) => EnclosingDefault::Unread,
            None => EnclosingDefault::Absent,
        }
    }
}

/// An `x-telo-schema-from` slot at a concrete site.
pub struct ReachSchemaFrom<'s> {
    pub schema_from: Value,
    pub field_keys: Vec<PatternSegment>,
    pub document: &'s Value,
    /// True when a schema-from anchor's schema writes it.
    pub via_anchor: bool,
}

/// Everything one concrete site of one resource carries.
pub struct ReachSite<'s, 'v> {
    /// The dotted display path (`routes[0].handler`).
    pub path: String,
    pub keys: Vec<PathSegment>,
    pub data: &'v Value,
    /// Whether a value holds `data` — false for the resource root.
    pub held: bool,
    pub refs: Vec<ReachRef<'s, 'v>>,
    pub steps: Vec<StepSlot>,
    pub scopes: Vec<Value>,
    pub schema_from: Vec<ReachSchemaFrom<'s>>,
}

/// One entry standing for every slot at a site, as inline extraction, own-value positions and the
/// reference verdicts read it: the kinds its slots declare, the first `x-telo-context` and the first
/// `inputs:` pointer a slot declares, whether any slot opts a system kind's inline declaration in, and
/// what the slots do with the target.
pub struct SiteRefEntry<'a> {
    pub kinds: IndexSet<&'a str>,
    pub context: Option<&'a Value>,
    pub inline: bool,
    pub inputs: Option<&'a str>,
    /// What its slots do with the target: their uses, and the first case map.
    pub uses: RefSlotUses,
    /// The default of that case map's selector, the first a slot's enclosing object declares.
    pub selector_default: EnclosingDefault,
}

/// `siteRefEntry`, as far as it is read here.
pub fn site_ref_entry<'a>(site: &'a ReachSite) -> SiteRefEntry<'a> {
    let mut uses = RefSlotUses::default();
    for slot in site.refs.iter().filter_map(|r| ref_slot_uses(r.node)) {
        uses.uses.extend(slot.uses.into_iter().filter(|use_| !uses.uses.contains(use_)).collect::<Vec<_>>());
        uses.cases = uses.cases.or(slot.cases);
    }
    let defaults = uses.cases.iter().flat_map(|cases| site.refs.iter().map(|r| r.enclosing_default(&cases.by)));
    let selector_default = defaults.reduce(|found, next| if found == EnclosingDefault::Absent { next } else { found });
    SiteRefEntry {
        uses,
        selector_default: selector_default.unwrap_or(EnclosingDefault::Absent),
        kinds: site.refs.iter().flat_map(|r| &r.kinds).map(String::as_str).collect(),
        context: site.refs.iter().find_map(|r| r.context),
        inline: site.refs.iter().any(|r| r.inline),
        inputs: site.refs.iter().find_map(|r| r.inputs),
    }
}

/// A property a pointer relative to the object enclosing a slot names, read from that object's
/// conjunct declarations.
#[derive(Debug, Clone, Default)]
pub struct EnclosedProperty<'s> {
    /// Some declaration declares it under `properties`.
    pub declared: bool,
    /// Some declaration lists it, at every level of the pointer, as required.
    pub required: bool,
    /// The first `default:` found, in the order the declarations were entered.
    pub default: Option<&'s Value>,
    /// The first declaration of it.
    pub node: Option<&'s Value>,
}

/// The property `pointer` names relative to the object `enclosing` declares, written in `document`;
/// none when it is not a JSON Pointer.
fn property_of_enclosing<'s>(enclosing: &[&'s Value], document: &'s Value, pointer: &str) -> Option<EnclosedProperty<'s>> {
    let segments: Vec<String> = pointer.strip_prefix('/')?.split('/').map(unescape_segment).collect();
    let lists = |node: &Value, key: &str| node.get("required").and_then(Value::as_array).is_some_and(|required| required.iter().any(|each| each == key));
    let mut out = EnclosedProperty::default();
    if let [only] = segments.as_slice() {
        out.required = enclosing.iter().any(|declaration| lists(declaration, only));
    }
    for declaration in enclosing {
        let (mut current, mut within) = (*declaration, Some(document));
        let (mut value, mut declared, mut required) = (None, None, true);
        let found = segments.iter().all(|segment| {
            required &= lists(current, segment);
            let written = current.get("properties").and_then(|properties| properties.get(segment)).filter(|written| written.is_object() || written.is_array());
            let Some(node) = written else { return false };
            let (target, target_document) = follow_schema_references(node, within, Some(&|id| expanded_manifest_document(id)));
            value = node.get("default").or_else(|| target.get("default"));
            declared = Some(node);
            (current, within) = (target, target_document);
            true
        });
        if !found {
            continue;
        }
        out.declared = true;
        out.required |= required;
        out.node = out.node.or(declared);
        out.default = out.default.or(value);
    }
    Some(out)
}

/// A reference slot of a kind's own schema pairing an argument map through its `x-telo-ref` `inputs:`
/// pointer, with the property that pointer names.
#[derive(Debug, Clone)]
pub struct DeclaredArgumentMap<'s> {
    /// Where the slot is written in the schema (`properties.routes.items.properties.handler`).
    pub slot_location: String,
    /// Where the paired property is written, when some declaration declares it.
    pub property_location: Option<String>,
    pub pointer: &'s str,
    pub property: EnclosedProperty<'s>,
}

/// Every reference slot `schema`'s own reach declares with an `inputs:` pointer, each with the
/// property it pairs.
pub fn declared_argument_maps(schema: &Value) -> Vec<DeclaredArgumentMap<'_>> {
    let reach = reach_of_schema(schema);
    let written = OnceCell::new();
    let location = |node: &Value| written.get_or_init(|| WrittenLocations::of(schema)).of_node(node);
    let pairing = reach.paths.iter().flat_map(|at| at.refs.iter().filter_map(move |entry| Some((at, entry, entry.inputs?))));
    pairing
        .filter_map(|(at, entry, pointer)| {
            let property = property_of_enclosing(&reach.enclosing_declarations(at.pattern, entry), schema, pointer)?;
            Some(DeclaredArgumentMap { slot_location: location(entry.node), property_location: property.node.map(location), pointer, property })
        })
        .collect()
}

/// Where every value of a document is written in it.
struct WrittenLocations {
    paths: SharedPaths<PathSegment>,
    by_value: HashMap<*const Value, PathId>,
}

impl WrittenLocations {
    fn of(document: &Value) -> Self {
        let mut out = WrittenLocations { paths: SharedPaths::default(), by_value: HashMap::new() };
        let mut pending = vec![(document, PathId::ROOT)];
        while let Some((value, at)) = pending.pop() {
            out.by_value.insert(value, at);
            match value {
                Value::Array(items) => pending.extend(items.iter().enumerate().map(|(index, item)| (item, out.paths.extend(at, PathSegment::Index(index))))),
                Value::Object(map) => pending.extend(map.iter().map(|(key, item)| (item, out.paths.extend(at, PathSegment::Key(key.clone()))))),
                _ => {}
            }
        }
        out
    }

    /// "" for the root, and for a node written in no place of the document.
    fn of_node(&self, node: &Value) -> String {
        self.by_value.get(&(node as *const Value)).map(|at| concrete_path_of(&self.paths.segments(*at))).unwrap_or_default()
    }
}

/// The places a walk finds in one value, each a path from its root with the value there.
pub(crate) struct ValuePlaces<'v> {
    paths: SharedPaths<PathSegment>,
    /// The value at each path, by its id.
    values: Vec<&'v Value>,
}

impl<'v> ValuePlaces<'v> {
    pub(crate) fn of(root: &'v Value) -> Self {
        ValuePlaces { paths: SharedPaths::default(), values: vec![root] }
    }

    pub(crate) fn beneath(&mut self, at: PathId, segment: PathSegment, value: &'v Value) -> PathId {
        let place = self.paths.extend(at, segment);
        if place.index() == self.values.len() {
            self.values.push(value);
        }
        place
    }

    pub(crate) fn value(&self, at: PathId) -> &'v Value {
        self.values[at.index()]
    }

    pub(crate) fn path(&self, at: PathId) -> Vec<PathSegment> {
        self.paths.segments(at)
    }

    /// The place `levels` above `at`.
    fn above(&self, at: PathId, levels: usize) -> PathId {
        count_walk_steps(levels);
        (0..levels).fold(at, |at, _| self.paths.last(at).map_or(at, |(above, _)| above))
    }
}

/// Each pattern from `prefix` down that has places beneath `start`, with them: `beneath` holds the
/// patterns one segment beneath each, and `step` answers the places a segment leads to from one.
/// The patterns come in no order.
pub(crate) fn places_of_patterns(
    patterns: &SharedPaths<PatternSegment>,
    beneath: &[Vec<PathId>],
    prefix: PathId,
    start: PathId,
    step: &mut dyn FnMut(PathId, PathId, &PatternSegment) -> Vec<PathId>,
) -> Vec<(PathId, Vec<PathId>)> {
    let mut found = vec![(prefix, vec![start])];
    let mut read = 0;
    while let Some((pattern, places)) = found.get(read) {
        let mut next = Vec::new();
        for longer in &beneath[pattern.index()] {
            let (_, segment) = patterns.last(*longer).expect("a pattern beneath another");
            let places: Vec<PathId> = places.iter().flat_map(|place| step(*place, *longer, segment)).collect();
            count_walk_steps(1 + places.len());
            if !places.is_empty() {
                next.push((*longer, places));
            }
        }
        found.append(&mut next);
        read += 1;
    }
    found
}

/// What one walk keeps of a site while it is enumerated.
struct Building<'s, 'v> {
    site: ReachSite<'s, 'v>,
    /// Each item already recorded here: one reached twice is one item.
    from: HashSet<(ReachIdentity, PathId, Item)>,
}

/// What a reach records at one of its patterns: a slot by its node, anything else by its index.
#[derive(PartialEq, Eq, Hash)]
enum Item {
    Step(usize),
    Slot(*const Value),
    Scope(usize),
    SchemaFrom(usize),
}

/// A reach entered at a place: where its patterns stand beneath the resource root, and what it
/// records at each.
struct Entered<'s> {
    reach: SchemaReach<'s>,
    beneath: Vec<Vec<PathId>>,
    /// Per pattern, the index of its path and of its stop.
    recorded: HashMap<PathId, (Option<usize>, Option<usize>)>,
    /// Each pattern beneath the resource root.
    declared: Vec<PathId>,
    anchored: bool,
}

/// What is left of the walk, the next last.
enum Task<'s> {
    /// What the reach has from `prefix` down, over the value at `start`.
    Walk { entered: Rc<Entered<'s>>, prefix: PathId, start: PathId },
    Path { entered: Rc<Entered<'s>>, index: usize, prefix: PathId, at: PathId },
    Stop { entered: Rc<Entered<'s>>, index: usize, at: PathId },
    Expand { expansion: Expansion<'s>, declared: PathId, anchored: bool, at: PathId },
    /// The walk back from a value is over.
    LeaveValue(*const Value),
    /// The walk of a reach entered at a value is over.
    LeaveReach(*const Value, ReachIdentity),
}

fn holds_sites(reach: &SchemaReach) -> bool {
    reach.drives || !reach.stops.is_empty()
}

/// Whether some value of `schema` holds a site: where none does, [`reach_sites`] answers none.
pub fn drives_sites(schema: &Value) -> bool {
    holds_sites(&reach_of_schema(schema))
}

/// Every concrete site of one resource, schema and data in tandem, each visited once in
/// first-reached order. A `{}` pattern applies only to keys its schema does not declare, and never
/// to the envelope at the resource root; a back-edge is followed as deep as the data goes, guarded
/// against data that aliases one of its own ancestors; the anchor of a static schema-from stop
/// and a named shape are walked at each concrete site of the stop, over the same data, each not
/// again once it was entered with the same value.
pub fn reach_sites<'s, 'v>(
    schema: &'s Value,
    data: &'v Value,
    schema_from: &SchemaFromResolver<'s>,
    shapes: &ShapeResolver<'s>,
) -> Vec<ReachSite<'s, 'v>> {
    if data.is_null() {
        return Vec::new();
    }
    let root = reach_of_schema(schema);
    if !holds_sites(&root) {
        return Vec::new();
    }
    let mut walk = SiteWalk {
        schema_from,
        shapes,
        places: ValuePlaces::of(data),
        declared: SharedPaths::default(),
        sites: IndexMap::new(),
        on_data: HashSet::from([data as *const Value]),
        expanded: HashSet::new(),
        finished: HashSet::new(),
        pending: Vec::new(),
    };
    walk.enter(root, PathId::ROOT, false, PathId::ROOT);
    while let Some(task) = walk.pending.pop() {
        walk.take(task);
    }
    walk.sites.into_values().map(|building| building.site).collect()
}

struct SiteWalk<'w, 's, 'v> {
    schema_from: &'w SchemaFromResolver<'s>,
    shapes: &'w ShapeResolver<'s>,
    places: ValuePlaces<'v>,
    /// Every declared pattern, relative to the resource root.
    declared: SharedPaths<PatternSegment>,
    sites: IndexMap<PathId, Building<'s, 'v>>,
    on_data: HashSet<*const Value>,
    /// Each value with the reaches entered at it on the current descent.
    expanded: HashSet<(*const Value, ReachIdentity)>,
    /// Those whose walk is over: what one of them leads to is over too, or entered further out.
    finished: HashSet<(*const Value, ReachIdentity)>,
    pending: Vec<Task<'s>>,
}

impl<'s, 'v> SiteWalk<'_, 's, 'v> {
    fn site_at(&mut self, at: PathId) -> &mut Building<'s, 'v> {
        let places = &self.places;
        self.sites.entry(at).or_insert_with(|| {
            let keys = places.path(at);
            let site = ReachSite {
                path: concrete_path_of(&keys),
                keys,
                data: places.value(at),
                held: !at.is_root(),
                refs: Vec::new(),
                steps: Vec::new(),
                scopes: Vec::new(),
                schema_from: Vec::new(),
            };
            Building { site, from: HashSet::new() }
        })
    }

    /// Walks `reach`, written at the pattern `base`, over the value at `start`.
    fn enter(&mut self, reach: SchemaReach<'s>, base: PathId, anchored: bool, start: PathId) {
        let mut recorded: HashMap<PathId, (Option<usize>, Option<usize>)> = HashMap::new();
        for (index, at) in reach.paths.iter().enumerate() {
            recorded.entry(at.pattern).or_default().0 = Some(index);
        }
        for (index, stop) in reach.stops.iter().enumerate() {
            recorded.entry(stop.pattern).or_default().1 = Some(index);
        }
        let declared = self.declared.graft(base, &reach.patterns);
        let entered = Rc::new(Entered { beneath: reach.patterns.beneath(), recorded, declared, anchored, reach });
        self.pending.push(Task::Walk { entered, prefix: PathId::ROOT, start });
    }

    fn take(&mut self, task: Task<'s>) {
        match task {
            Task::Walk { entered, prefix, start } => self.walk(&entered, prefix, start),
            Task::Path { entered, index, prefix, at } => self.path(entered, index, prefix, at),
            Task::Stop { entered, index, at } => self.stop(&entered, index, at),
            Task::Expand { expansion, declared, anchored, at } => {
                let value: *const Value = self.places.value(at);
                if self.finished.contains(&(value, expansion.identity())) {
                    return;
                }
                if self.expanded.insert((value, expansion.identity())) {
                    self.pending.push(Task::LeaveReach(value, expansion.identity()));
                    self.enter(expansion.reach(), declared, anchored || expansion.anchor, at);
                }
            }
            Task::LeaveValue(value) => {
                self.on_data.remove(&value);
            }
            Task::LeaveReach(value, reach) => {
                self.expanded.remove(&(value, reach));
                self.finished.insert((value, reach));
            }
        }
    }

    /// Every place of the reach's paths, then of its stops, each in the order it records them.
    fn walk(&mut self, entered: &Rc<Entered<'s>>, prefix: PathId, start: PathId) {
        let reach = &entered.reach;
        let places = &mut self.places;
        let found = places_of_patterns(&reach.patterns, &entered.beneath, prefix, start, &mut |at, pattern, segment| {
            places_at(places, at, segment, reach.declared_keys.get(&pattern))
        });
        let (mut paths, mut stops) = (Vec::new(), Vec::new());
        for (pattern, places) in found {
            // Walked again from a pattern, the reach has nothing new at it.
            if pattern == prefix && !prefix.is_root() {
                continue;
            }
            let (path, stop) = entered.recorded.get(&pattern).copied().unwrap_or_default();
            stops.extend(stop.map(|index| (index, places.clone())));
            paths.extend(path.map(|index| (index, places)));
        }
        paths.sort_by_key(|(index, _)| *index);
        stops.sort_by_key(|(index, _)| *index);
        let stops = stops.into_iter().rev().flat_map(|(index, places)| places.into_iter().rev().map(move |at| (index, at)));
        self.pending.extend(stops.map(|(index, at)| Task::Stop { entered: entered.clone(), index, at }));
        let paths = paths.into_iter().rev().flat_map(|(index, places)| places.into_iter().rev().map(move |at| (index, at)));
        self.pending.extend(paths.map(|(index, at)| Task::Path { entered: entered.clone(), index, prefix, at }));
    }

    fn path(&mut self, entered: Rc<Entered<'s>>, index: usize, prefix: PathId, at: PathId) {
        let reach = &entered.reach;
        let path = &reach.paths[index];
        if !path.steps.is_empty() || !path.refs.is_empty() {
            let from = |item: Item| (reach.identity(), path.pattern, item);
            let building = self.site_at(at);
            for (index, step) in path.steps.iter().enumerate() {
                if building.from.insert(from(Item::Step(index))) {
                    building.site.steps.push(step.clone());
                }
            }
            for (slot, entry) in path.refs.iter().enumerate() {
                if !self.site_at(at).from.insert(from(Item::Slot(entry.node))) {
                    continue;
                }
                let alternatives = entry.alternatives.iter().map(|alternative| {
                    (alternative.node, self.members_of(alternative.diverging, reach, path.pattern, prefix, at))
                });
                let slot = ReachRef {
                    node: entry.node,
                    entered: entered.clone(),
                    recorded: (index, slot),
                    kinds: entry.kinds.clone(),
                    field_keys: self.declared.segments(entered.declared[path.pattern.index()]),
                    context: entry.context,
                    inline: entry.inline,
                    inputs: entry.inputs,
                    branches: SlotValueBranches { own: entry.own_value_branches.clone(), alternatives: alternatives.collect(), document: reach.document },
                };
                self.site_at(at).site.refs.push(slot);
            }
        }
        let value = self.places.value(at);
        if path.recurse.is_empty() || !(value.is_object() || value.is_array()) || !self.on_data.insert(value) {
            return;
        }
        self.pending.push(Task::LeaveValue(value));
        self.pending.extend(path.recurse.iter().rev().map(|to| Task::Walk { entered: entered.clone(), prefix: *to, start: at }));
    }

    fn stop(&mut self, entered: &Rc<Entered<'s>>, index: usize, at: PathId) {
        let reach = &entered.reach;
        let stop = &reach.stops[index];
        let declared = entered.declared[stop.pattern.index()];
        if !stop.scopes.is_empty() || !stop.schema_from.is_empty() {
            let field_keys = self.declared.segments(declared);
            let from = |item: Item| (reach.identity(), stop.pattern, item);
            let building = self.site_at(at);
            for (index, scope) in stop.scopes.iter().enumerate() {
                if building.from.insert(from(Item::Scope(index))) {
                    building.site.scopes.push(scope.clone());
                }
            }
            for (index, schema_from) in stop.schema_from.iter().enumerate() {
                if building.from.insert(from(Item::SchemaFrom(index))) {
                    building.site.schema_from.push(ReachSchemaFrom {
                        schema_from: schema_from.clone(),
                        field_keys: field_keys.clone(),
                        document: reach.document,
                        via_anchor: entered.anchored,
                    });
                }
            }
        }
        let expansions = expansions_at(stop, reach, Some(self.schema_from), Some(self.shapes));
        self.pending.extend(expansions.into_iter().rev().map(|expansion| Task::Expand { expansion, declared, anchored: entered.anchored, at }));
    }

    /// An alternative's union members at the site `at` of `pattern`, each with the value at the
    /// union's position — the site's own ancestor there; none where the reach was walked again
    /// from beneath the union.
    fn members_of(&self, diverging: PathId, reach: &SchemaReach<'s>, pattern: PathId, prefix: PathId, at: PathId) -> Option<Vec<(&'s Value, &'v Value)>> {
        let depth = |path: PathId| reach.patterns.depth(path);
        let member = |choice: &BranchChoice<'s>| {
            (depth(choice.path) >= depth(prefix)).then(|| (choice.member, self.places.value(self.places.above(at, depth(pattern) - depth(choice.path)))))
        };
        reach.branches.segments(diverging).iter().map(member).collect()
    }
}

/// The places `segment` leads to from `at`. A `{}` skips the `declared` keys, those the reach
/// records its pattern does not apply to; a `[]` goes through one list; any other segment is one
/// property name, read as written.
fn places_at(places: &mut ValuePlaces, at: PathId, segment: &PatternSegment, declared: Option<&IndexSet<String>>) -> Vec<PathId> {
    match (segment, places.value(at)) {
        (PatternSegment::Key(key), value) => {
            let entry = match value {
                Value::Object(map) => map.get(key),
                Value::Array(items) => key.parse::<usize>().ok().filter(|i| i.to_string() == *key).and_then(|i| items.get(i)),
                _ => None,
            };
            let entry = entry.filter(|entry| !entry.is_null());
            entry.map(|entry| places.beneath(at, PathSegment::Key(key.clone()), entry)).into_iter().collect()
        }
        (PatternSegment::MapValues, Value::Object(map)) => map
            .iter()
            .filter(|(key, entry)| !entry.is_null() && !declared.is_some_and(|declared| declared.contains(*key)))
            .map(|(key, entry)| places.beneath(at, PathSegment::Key(key.clone()), entry))
            .collect(),
        (PatternSegment::Items, Value::Array(items)) => items
            .iter()
            .enumerate()
            .filter(|(_, item)| !item.is_null())
            .map(|(index, item)| places.beneath(at, PathSegment::Index(index), item))
            .collect(),
        _ => Vec::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_site_spells_a_key_a_path_would_read_otherwise_in_quotes() {
        let slot = json!({ "x-telo-ref": { "kind": "Acme.Store" } });
        let schema = json!({ "properties": {
            "a": { "properties": {
                "x.y": slot, "[z": { "type": "array", "items": slot }, "": { "additionalProperties": slot }, "é": slot, "a-b": slot
            } },
            "": slot
        } });
        let value = json!({ "a": { "x.y": 1, "[z": [2], "": { "k.v": 3, "": 4 }, "é": 5, "a-b": 6 }, "": 7 });
        let sites = reach_sites(&schema, &value, &|_, _| None, &|_, _| None);
        let paths: Vec<&str> = sites.iter().map(|site| site.path.as_str()).collect();
        assert_eq!(paths, [r#"a["x.y"]"#, r#"a["[z"][0]"#, r#"a[""]["k.v"]"#, r#"a[""][""]"#, "a.é", "a.a-b", r#"[""]"#]);
    }
}
