//! What a union's branches say about WHICH of them a value is: its candidates, its tags
//! and its selectors, read from the schema and the value's JSON type at the union's node
//! alone. Mirrors `../../nodejs/src/union-tags.ts`.
//!
//! A branch is a CANDIDATE when its own schema does not refuse the value's JSON type at
//! the node. A TAG is a place below the node every candidate constrains by `const` /
//! `enum` in its own schema — reached through `$ref`, `allOf` and `properties` — read only
//! with at least two candidates. A SELECTOR is a member one step below the node that is
//! required at the node and constrained by `const` / `enum` in a candidate's own schema
//! without being a tag.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use indexmap::IndexSet;
use telorun_cel::JsonValue;
use telorun_cel_value::CelValue;

use crate::schema_reference::{count_walk_steps, Mark, MetNodes, PathId, SharedPaths, Visit};

/// What a `$ref` written in a node names: the node it resolves to, through the reader the
/// validator compiles with, or `None`.
pub type ReferenceReader<'a> = dyn Fn(&Arc<JsonValue>, &str) -> Option<Arc<JsonValue>> + 'a;

/// A `$ref` the reader could not follow: the union cannot be read.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct UnreadableReference(pub String);

/// The JSON type of a value: an integral number is `integer`, which also satisfies
/// `number`, and an instance value is an object.
pub fn json_type_of(value: Option<&CelValue>) -> &'static str {
    match value {
        None | Some(CelValue::Null) => "null",
        Some(CelValue::List(_)) => "array",
        Some(CelValue::Int(_)) | Some(CelValue::Uint(_)) => "integer",
        Some(CelValue::Double(d)) => {
            if d.is_finite() && d.trunc() == *d {
                "integer"
            } else {
                "number"
            }
        }
        Some(CelValue::String(_)) => "string",
        Some(CelValue::Bool(_)) => "boolean",
        Some(_) => "object",
    }
}

fn id(node: &Arc<JsonValue>) -> usize {
    Arc::as_ptr(node) as usize
}

fn object(node: &JsonValue) -> Option<&telorun_cel_value::PropertyMap<Arc<JsonValue>>> {
    match node {
        JsonValue::Object(map) => Some(map),
        _ => None,
    }
}

fn admits(declared: &JsonValue, json_type: &str) -> bool {
    let names: Vec<&JsonValue> = match declared {
        JsonValue::Array(items) => items.iter().map(|item| &**item).collect(),
        other => vec![other],
    };
    names.iter().any(|name| matches!(name, JsonValue::String(n) if n == json_type || (n == "number" && json_type == "integer")))
}

fn followed(node: &Arc<JsonValue>, read: &ReferenceReader<'_>) -> Result<Option<Arc<JsonValue>>, UnreadableReference> {
    let Some(JsonValue::String(reference)) = object(node).and_then(|map| map.get("$ref")).map(|r| &**r) else { return Ok(None) };
    match read(node, reference) {
        Some(target) if object(&target).is_some() => Ok(Some(target)),
        _ => Err(UnreadableReference(reference.clone())),
    }
}

fn list<'n>(node: &'n Arc<JsonValue>, keyword: &str) -> Option<&'n Vec<Arc<JsonValue>>> {
    match object(node)?.get(keyword).map(|v| &**v) {
        Some(JsonValue::Array(items)) => Some(items),
        _ => None,
    }
}

/// Whether `branch`'s own schema refuses a value of JSON type `json_type` at its node. A node met
/// again refuses nothing more, and what one alternative meets the next one does not know of.
pub fn refuses_json_type(branch: &Arc<JsonValue>, json_type: &str, read: &ReferenceReader<'_>) -> Result<bool, UnreadableReference> {
    /// A node waiting on what it holds.
    struct Waiting {
        node: usize,
        /// Any of these refusing refuses: a part of the node, or every one of a union's alternatives.
        left: std::vec::IntoIter<Part>,
        /// The alternatives left of the union asked about, and what was met before it.
        union: Option<(std::vec::IntoIter<Arc<JsonValue>>, Mark)>,
    }
    enum Part {
        Conjunct(Arc<JsonValue>),
        Union(Vec<Arc<JsonValue>>),
    }
    let mut met: MetNodes<usize> = MetNodes::new();
    let mut answered: HashMap<usize, (Visit, bool)> = HashMap::new();
    let mut waiting: Vec<Waiting> = Vec::new();
    let mut asked = branch.clone();
    loop {
        count_walk_steps(1);
        let node = id(&asked);
        let mut answer = match object(&asked) {
            None => Some(matches!(*asked, JsonValue::Bool(false))),
            Some(_) if met.stops(node) => Some(false),
            Some(map) => match answered.get(&node).filter(|(visit, _)| met.repeats(visit)) {
                Some((_, refuses)) => Some(*refuses),
                None => {
                    met.begin();
                    met.meet(node);
                    let mut left = Vec::new();
                    if map.get("type").is_some_and(|declared| !admits(declared, json_type)) {
                        left.push(Part::Conjunct(Arc::new(JsonValue::Bool(false))));
                    } else {
                        left.extend(followed(&asked, read)?.map(Part::Conjunct));
                        left.extend(list(&asked, "allOf").into_iter().flatten().cloned().map(Part::Conjunct));
                        let unions = ["anyOf", "oneOf"].into_iter().filter_map(|keyword| list(&asked, keyword).filter(|union| !union.is_empty()));
                        left.extend(unions.cloned().map(Part::Union));
                    }
                    waiting.push(Waiting { node, left: left.into_iter(), union: None });
                    None
                }
            },
        };
        asked = loop {
            let Some(at) = waiting.last_mut() else { return Ok(answer.expect("a node answered")) };
            let refused = match (answer.take(), &mut at.union) {
                // Every alternative refusing, or one part, refuses.
                (Some(refused), Some((alternatives, mark))) => {
                    met.forget(*mark);
                    match alternatives.next().filter(|_| refused) {
                        Some(next) => break next,
                        None => {
                            at.union = None;
                            refused
                        }
                    }
                }
                (refused, _) => refused.unwrap_or(false),
            };
            let next = if refused { None } else { at.left.next() };
            match next {
                Some(Part::Conjunct(part)) => break part,
                Some(Part::Union(alternatives)) => {
                    let mut alternatives = alternatives.into_iter();
                    let first = alternatives.next().expect("a union of some alternatives");
                    at.union = Some((alternatives, met.mark()));
                    break first;
                }
                None => {
                    let done = waiting.pop().expect("the node answering");
                    answered.insert(done.node, (met.end(), refused));
                    answer = Some(refused);
                }
            }
        };
    }
}

fn escape_segment(key: &str) -> String {
    key.replace('~', "~0").replace('/', "~1")
}

/// The places below its node that `branch`'s own schema constrains by `const` / `enum`, as
/// JSON Pointers relative to the node, in the order first met. A node met on the way to a member is
/// not read again beneath it, and what one member meets the next one does not know of.
pub fn constrained_places(branch: &Arc<JsonValue>, read: &ReferenceReader<'_>) -> Result<Vec<String>, UnreadableReference> {
    enum Step {
        Visit(Arc<JsonValue>, PathId),
        Member(Arc<JsonValue>, PathId),
        LeaveMember(Mark),
        Left(usize, PathId),
    }
    let mut paths: SharedPaths<String> = SharedPaths::default();
    let mut places: IndexSet<PathId> = IndexSet::new();
    let mut met: MetNodes<usize> = MetNodes::new();
    let mut visited: HashMap<(usize, PathId), Visit> = HashMap::new();
    let mut pending = vec![Step::Visit(branch.clone(), PathId::ROOT)];
    while let Some(step) = pending.pop() {
        count_walk_steps(1);
        let (node, at) = match step {
            Step::Visit(node, at) => (node, at),
            Step::Member(node, at) => {
                pending.push(Step::LeaveMember(met.mark()));
                (node, at)
            }
            Step::LeaveMember(mark) => {
                met.forget(mark);
                continue;
            }
            Step::Left(node, at) => {
                visited.insert((node, at), met.end());
                continue;
            }
        };
        let Some(map) = object(&node) else { continue };
        if met.stops(id(&node)) || visited.get(&(id(&node), at)).is_some_and(|visit| met.repeats(visit)) {
            continue;
        }
        met.begin();
        met.meet(id(&node));
        pending.push(Step::Left(id(&node), at));
        let enumerated = matches!(map.get("enum").map(|e| &**e), Some(JsonValue::Array(_)));
        if !at.is_root() && (map.contains_key("const") || enumerated) {
            places.insert(at);
        }
        let mut next: Vec<Step> = followed(&node, read)?.map(|target| Step::Visit(target, at)).into_iter().collect();
        next.extend(list(&node, "allOf").into_iter().flatten().map(|member| Step::Visit(member.clone(), at)));
        for (key, child) in map.get("properties").and_then(|properties| object(properties)).into_iter().flat_map(|properties| properties.iter()) {
            next.push(Step::Member(child.clone(), paths.extend(at, escape_segment(key))));
        }
        pending.extend(next.into_iter().rev());
    }
    Ok(places.into_iter().map(|place| paths.segments(place).iter().map(|segment| format!("/{segment}")).collect()).collect())
}

/// The members one step below its node that `branch`'s own schema constrains by `const` /
/// `enum` AND requires, with `holder`'s own `required` counted as the branch's.
fn selected_members(branch: &Arc<JsonValue>, holder: Option<&Arc<JsonValue>>, read: &ReferenceReader<'_>) -> Result<Vec<String>, UnreadableReference> {
    let mut required: HashSet<String> = HashSet::new();
    let mut require = |node: &Arc<JsonValue>| {
        let names = list(node, "required").into_iter().flatten();
        required.extend(names.filter_map(|name| if let JsonValue::String(name) = &**name { Some(name.clone()) } else { None }));
    };
    let mut seen: HashSet<usize> = HashSet::new();
    let mut pending = vec![branch.clone()];
    while let Some(node) = pending.pop() {
        count_walk_steps(1);
        if object(&node).is_none() || !seen.insert(id(&node)) {
            continue;
        }
        require(&node);
        pending.extend(list(&node, "allOf").into_iter().flatten().rev().cloned());
        pending.extend(followed(&node, read)?);
    }
    holder.into_iter().for_each(require);
    let mut members = Vec::new();
    for place in constrained_places(branch, read)? {
        let segments: Vec<&str> = place.split('/').collect();
        if segments.len() != 2 {
            continue;
        }
        let name = segments[1].replace("~1", "/").replace("~0", "~");
        if required.contains(&name) && !members.contains(&place) {
            members.push(place);
        }
    }
    Ok(members)
}

/// What a union's branches say of a value of one JSON type.
#[derive(Clone, Debug, Default)]
pub struct UnionReading {
    /// Per branch, whether it is a candidate.
    pub candidate: Vec<bool>,
    /// The tags, relative to the union's node, in the first candidate's order.
    pub tags: Vec<String>,
    /// The selectors, relative to the union's node: never a tag.
    pub selectors: Vec<String>,
}

/// The candidates, tags and selectors of the union `branches`, held by `holder`, for a
/// value of JSON type `json_type`.
pub fn read_union(
    branches: &[Arc<JsonValue>],
    json_type: &str,
    read: &ReferenceReader<'_>,
    holder: Option<&Arc<JsonValue>>,
) -> Result<UnionReading, UnreadableReference> {
    let candidate = branches.iter().map(|branch| refuses_json_type(branch, json_type, read).map(|r| !r)).collect::<Result<Vec<_>, _>>()?;
    let open: Vec<&Arc<JsonValue>> = branches.iter().zip(&candidate).filter(|(_, c)| **c).map(|(b, _)| b).collect();
    if open.len() < 2 {
        return Ok(UnionReading { candidate, tags: Vec::new(), selectors: Vec::new() });
    }
    let places = open.iter().map(|branch| constrained_places(branch, read)).collect::<Result<Vec<_>, _>>()?;
    let others: Vec<HashSet<&String>> = places[1..].iter().map(|other| other.iter().collect()).collect();
    let tags: IndexSet<String> = places[0].iter().filter(|place| others.iter().all(|other| other.contains(place))).cloned().collect();
    let mut selectors = Vec::new();
    for branch in open {
        for place in selected_members(branch, holder, read)? {
            if !tags.contains(&place) && !selectors.contains(&place) {
                selectors.push(place);
            }
        }
    }
    Ok(UnionReading { candidate, tags: tags.into_iter().collect(), selectors })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// `Tag` is read at `b` twice, the second time finding nothing new, and is met beneath it all
    /// the same: `c` reads nothing of it.
    #[test]
    fn a_node_read_before_at_its_place_is_met_beneath_it() {
        let definitions = crate::schema_validation::json_value_of(&json!({
            "Tag": { "properties": { "a": { "const": 1 } } },
            "Four": {
                "allOf": [{ "properties": { "b": { "$ref": "#/$defs/Tag" } } }],
                "properties": { "b": { "allOf": [{ "$ref": "#/$defs/Tag" }], "properties": { "c": { "$ref": "#/$defs/Tag" } } } }
            }
        }));
        let read = |_: &Arc<JsonValue>, reference: &str| object(&definitions)?.get(reference.strip_prefix("#/$defs/")?).cloned();
        let four = object(&definitions).and_then(|all| all.get("Four")).expect("the schema");
        assert_eq!(constrained_places(four, &read).ok(), Some(vec!["/b/a".to_string()]));
    }

    /// What one member meets, the next one reads again.
    #[test]
    fn a_node_two_members_name_is_read_at_each() {
        let tag = crate::schema_validation::json_value_of(&json!({ "const": 1 }));
        let branch = crate::schema_validation::json_value_of(&json!({ "allOf": [{ "properties": { "a": { "$ref": "#Tag" } } }], "properties": { "b": { "$ref": "#Tag" } } }));
        assert_eq!(constrained_places(&branch, &|_, _| Some(tag.clone())).ok(), Some(vec!["/a".to_string(), "/b".to_string()]));
    }
}
