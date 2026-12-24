//! The concrete-site enumeration of a kind's reach: the reference, step, scope and schema-from
//! sites of one resource's data. A PARTIAL twin of `../../nodejs/src/reach-sites.ts`: `reachSites`
//! over one configuration — schema and data in tandem, recursion unrolled as deep as the data
//! goes, static schema-from anchors and named shapes expanded — each reference site with what
//! `isValueAtSlot` reads of its slots; `siteRefEntry` as far as inline extraction and own-value
//! positions read it. The positions above a slot (`reachPositions`), a slot's enclosing
//! declarations and the declared argument maps are owed to 3b-7b3, `drivenSites` to 3c-12 and the
//! reach conditioned on varying shapes to 3e-19.

use std::collections::{HashMap, HashSet};

use indexmap::IndexMap;
use serde_json::Value;

use crate::reference_reach::{
    expansions_at, join_key, reach_of_schema, BranchChoice, PatternSegment, SchemaFromResolver, SchemaReach,
    ShapeResolver,
};
use crate::reference_field_map::SlotValueBranches;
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

/// One entry standing for every slot at a site, as inline extraction and own-value positions read
/// it: the first `x-telo-context` and the first `inputs:` pointer a slot declares, and whether any
/// slot opts a system kind's inline declaration in.
pub struct SiteRefEntry<'a> {
    pub context: Option<&'a Value>,
    pub inline: bool,
    pub inputs: Option<&'a str>,
}

/// `siteRefEntry`, as far as it is read here.
pub fn site_ref_entry<'a>(site: &'a ReachSite) -> SiteRefEntry<'a> {
    SiteRefEntry {
        context: site.refs.iter().find_map(|r| r.context),
        inline: site.refs.iter().any(|r| r.inline),
        inputs: site.refs.iter().find_map(|r| r.inputs),
    }
}

/// A value found below a start, its path and keys relative to it.
#[derive(Clone)]
struct Found<'v> {
    value: &'v Value,
    path: String,
    keys: Vec<PathSegment>,
    held: bool,
}

/// What one walk keeps of a site while it is enumerated.
struct Building<'s, 'v> {
    site: ReachSite<'s, 'v>,
    /// Each item already recorded here: one reached twice is one item.
    from: HashSet<(usize, usize, Vec<PatternSegment>, &'static str, usize)>,
}

/// Every concrete site of one resource, schema and data in tandem, each visited once in
/// first-reached order. A `{}` pattern applies only to keys its schema does not declare, and never
/// to the envelope at the resource root; a back-edge is followed as deep as the data goes, guarded
/// against data that aliases one of its own ancestors; the anchor of a static schema-from stop
/// and a named shape are walked at each concrete site of the stop, over the same data, each not
/// again while it is entered with the same value on the current descent.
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
    if !root.drives && root.stops.is_empty() {
        return Vec::new();
    }
    let mut walk = SiteWalk {
        schema_from,
        shapes,
        sites: IndexMap::new(),
        on_data: HashSet::from([data as *const Value]),
        expanded: HashMap::new(),
    };
    let start = Found { value: data, path: String::new(), keys: Vec::new(), held: false };
    walk.walk(&root, &[], &start, "", &[], &[], false);
    walk.sites.into_values().map(|building| building.site).collect()
}

struct SiteWalk<'w, 's, 'v> {
    schema_from: &'w SchemaFromResolver<'s>,
    shapes: &'w ShapeResolver<'s>,
    sites: IndexMap<Vec<PathSegment>, Building<'s, 'v>>,
    on_data: HashSet<*const Value>,
    /// Per data value, the reaches entered at it on the current descent.
    expanded: HashMap<*const Value, HashSet<(usize, usize)>>,
}

fn reach_identity(reach: &SchemaReach) -> (usize, usize) {
    (reach.document as *const Value as usize, reach.node as *const Value as usize)
}

impl<'s, 'v> SiteWalk<'_, 's, 'v> {
    fn site_at(&mut self, path: String, keys: Vec<PathSegment>, found: &Found<'v>) -> &mut Building<'s, 'v> {
        self.sites.entry(keys.clone()).or_insert_with(|| Building {
            site: ReachSite {
                path,
                keys,
                data: found.value,
                held: found.held,
                refs: Vec::new(),
                steps: Vec::new(),
                scopes: Vec::new(),
                schema_from: Vec::new(),
            },
            from: HashSet::new(),
        })
    }

    #[allow(clippy::too_many_arguments)]
    fn walk(
        &mut self,
        reach: &SchemaReach<'s>,
        prefix: &[PatternSegment],
        at0: &Found<'v>,
        base: &str,
        base_keys: &[PathSegment],
        pattern_base: &[PatternSegment],
        anchored: bool,
    ) {
        let identity = reach_identity(reach);
        for at in &reach.paths {
            let Some(rel) = relative_field_path(&at.pattern, prefix) else { continue };
            for found in resolve_sites(at0, &rel, prefix, reach) {
                let path = join_concrete(base, &found.path);
                let keys: Vec<PathSegment> = base_keys.iter().chain(&found.keys).cloned().collect();
                if !at.steps.is_empty() || !at.refs.is_empty() {
                    let building = self.site_at(path.clone(), keys.clone(), &found);
                    for (index, step) in at.steps.iter().enumerate() {
                        if building.from.insert((identity.0, identity.1, at.pattern.clone(), "step", index)) {
                            building.site.steps.push(step.clone());
                        }
                    }
                    for entry in &at.refs {
                        let item = (identity.0, identity.1, at.pattern.clone(), "ref", entry.node as *const Value as usize);
                        if !building.from.insert(item) {
                            continue;
                        }
                        let alternatives = entry
                            .alternatives
                            .iter()
                            .map(|alternative| (alternative.node, site_alternative(&alternative.diverging, reach, prefix, at0, &found)))
                            .collect();
                        building.site.refs.push(ReachRef {
                            kinds: entry.kinds.clone(),
                            field_keys: pattern_base.iter().chain(&at.pattern).cloned().collect(),
                            context: entry.context,
                            inline: entry.inline,
                            inputs: entry.inputs,
                            branches: SlotValueBranches { own: entry.own_value_branches.clone(), alternatives, document: reach.document },
                        });
                    }
                }
                if at.recurse.is_empty() || !(found.value.is_object() || found.value.is_array()) {
                    continue;
                }
                let value = found.value as *const Value;
                if !self.on_data.insert(value) {
                    continue;
                }
                for to in &at.recurse {
                    self.walk(reach, to, &found, &path, &keys, pattern_base, anchored);
                }
                self.on_data.remove(&value);
            }
        }
        for stop in &reach.stops {
            let Some(rel) = relative_field_path(&stop.pattern, prefix) else { continue };
            for found in resolve_sites(at0, &rel, prefix, reach) {
                let path = join_concrete(base, &found.path);
                let keys: Vec<PathSegment> = base_keys.iter().chain(&found.keys).cloned().collect();
                let stop_keys: Vec<PatternSegment> = pattern_base.iter().chain(&stop.pattern).cloned().collect();
                if !stop.scopes.is_empty() || !stop.schema_from.is_empty() {
                    let building = self.site_at(path.clone(), keys.clone(), &found);
                    for (index, scope) in stop.scopes.iter().enumerate() {
                        if building.from.insert((identity.0, identity.1, stop.pattern.clone(), "scope", index)) {
                            building.site.scopes.push(scope.clone());
                        }
                    }
                    for (index, schema_from) in stop.schema_from.iter().enumerate() {
                        if building.from.insert((identity.0, identity.1, stop.pattern.clone(), "schemaFrom", index)) {
                            building.site.schema_from.push(ReachSchemaFrom {
                                schema_from: schema_from.clone(),
                                field_keys: stop_keys.clone(),
                                document: reach.document,
                                via_anchor: anchored,
                            });
                        }
                    }
                }
                for expansion in expansions_at(stop, reach, Some(self.schema_from), Some(self.shapes)) {
                    let entered = reach_identity(&expansion.reach);
                    let value = found.value as *const Value;
                    if !self.expanded.entry(value).or_default().insert(entered) {
                        continue;
                    }
                    self.walk(&expansion.reach, &[], &found, &path, &keys, &stop_keys, anchored || expansion.anchor);
                    if let Some(set) = self.expanded.get_mut(&value) {
                        set.remove(&entered);
                    }
                }
            }
        }
    }
}

/// An alternative's union members at one concrete site `found` below `start`, each with the value
/// at the union's position — the site's own ancestor there; none where the site has no such
/// position.
fn site_alternative<'s, 'v>(
    diverging: &[BranchChoice<'s>],
    reach: &SchemaReach<'s>,
    prefix: &[PatternSegment],
    start: &Found<'v>,
    found: &Found<'v>,
) -> Option<Vec<(&'s Value, &'v Value)>> {
    let mut members = Vec::new();
    for choice in diverging {
        let rel = if choice.path.as_slice() == prefix { Some(Vec::new()) } else { relative_field_path(&choice.path, prefix) };
        let position = rel.and_then(|rel| {
            resolve_sites(start, &rel, prefix, reach)
                .into_iter()
                .find(|site| site.keys.len() <= found.keys.len() && site.keys.iter().zip(&found.keys).all(|(a, b)| a == b))
        })?;
        members.push((choice.member, position.value));
    }
    Some(members)
}

/// The values at `rel` below `start`, `rel` relative to the pattern `prefix`. A `{}` segment
/// skips the keys the reach records as declared for that pattern; each `[]` iterates one array
/// level; any other segment is one property name, read as written. Paths are relative to `start`.
fn resolve_sites<'v>(start: &Found<'v>, rel: &[PatternSegment], prefix: &[PatternSegment], reach: &SchemaReach) -> Vec<Found<'v>> {
    let mut sites = vec![Found { path: String::new(), keys: Vec::new(), ..start.clone() }];
    let mut field: Vec<PatternSegment> = prefix.to_vec();
    for segment in rel {
        field.push(segment.clone());
        let mut next = Vec::new();
        match segment {
            PatternSegment::Key(key) => {
                for site in &sites {
                    let entry = match site.value {
                        Value::Object(map) => map.get(key),
                        Value::Array(items) => key.parse::<usize>().ok().filter(|i| i.to_string() == *key).and_then(|i| items.get(i)),
                        _ => None,
                    };
                    let Some(entry) = entry.filter(|entry| !entry.is_null()) else { continue };
                    let mut keys = site.keys.clone();
                    keys.push(PathSegment::Key(key.clone()));
                    next.push(Found { value: entry, path: join_key(&site.path, key), keys, held: true });
                }
            }
            PatternSegment::MapValues => {
                let declared = reach.declared_keys.get(&field);
                for site in &sites {
                    let Value::Object(map) = site.value else { continue };
                    for (key, entry) in map {
                        if entry.is_null() || declared.is_some_and(|declared| declared.contains(key)) {
                            continue;
                        }
                        let mut keys = site.keys.clone();
                        keys.push(PathSegment::Key(key.clone()));
                        next.push(Found { value: entry, path: join_key(&site.path, key), keys, held: true });
                    }
                }
            }
            PatternSegment::Items => {
                for site in &sites {
                    let Value::Array(items) = site.value else { continue };
                    for (index, item) in items.iter().enumerate() {
                        if item.is_null() {
                            continue;
                        }
                        let mut keys = site.keys.clone();
                        keys.push(PathSegment::Index(index));
                        next.push(Found { value: item, path: format!("{}[{index}]", site.path), keys, held: true });
                    }
                }
            }
        }
        sites = next;
    }
    sites
}

/// `pattern` relative to `prefix`, or `None` when it is not strictly below it.
fn relative_field_path(pattern: &[PatternSegment], prefix: &[PatternSegment]) -> Option<Vec<PatternSegment>> {
    if prefix.is_empty() {
        return Some(pattern.to_vec());
    }
    if pattern.len() <= prefix.len() || pattern[..prefix.len()] != *prefix {
        return None;
    }
    Some(pattern[prefix.len()..].to_vec())
}

/// A concrete path `rel` below `base`, in the dotted display spelling.
fn join_concrete(base: &str, rel: &str) -> String {
    if base.is_empty() {
        return rel.to_string();
    }
    if rel.is_empty() {
        return base.to_string();
    }
    if rel.starts_with('[') { format!("{base}{rel}") } else { format!("{base}.{rel}") }
}
