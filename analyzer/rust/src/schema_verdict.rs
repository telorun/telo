//! Whether a value holding parts not known yet passes a schema node: `Some(true)` where it does
//! and `Some(false)` where it does not whatever those parts turn out to be, `None` where they
//! decide. Mirrors `../../nodejs/src/schema-verdict.ts`.
//!
//! A validator answers about the value it is given, and no placeholder answers for every value:
//! one that satisfies nothing FAILS its keyword, which `not`, an `if`, a `oneOf` or a `contains`
//! reads as a definite failure, and it PASSES every keyword that looks at another type only
//! (`pattern`, `required`). So each keyword applying a schema — `$ref`, `allOf`, `anyOf`,
//! `oneOf`, `not`, `if`, the object and the list ones — combines the verdicts of what it applies,
//! and the validator is asked only about a value known whole and about a node's other keywords
//! over the container holding an unknown part: its type, its key and item counts and its required
//! keys are known, its content is compared as the stand-in rule compares it
//! (`stand_in_findings.rs`).
//!
//! The keywords are those the validator asserts (JSON Schema draft-07 and `x-telo-type`); any
//! other is an annotation, as it is to the validator.
//!
//! The work is kept on the heap where Node's recurses. A node met again beneath itself at one
//! place of the value is left undecided.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use telorun_cel::JsonValue;
use telorun_cel_value::CelValue;

use crate::schema_node_validator::SchemaNodeValidator;
use crate::schema_opaque_value::is_hole;
use crate::schema_pattern::schema_pattern;
use crate::stand_in_findings::{members, strictly_equal, StandInRule, StandIns};

pub type SchemaVerdict = Option<bool>;

/// Keywords whose verdict is combined here from the schemas they apply.
const APPLYING: [&str; 14] = [
    "$ref",
    "allOf",
    "anyOf",
    "oneOf",
    "not",
    "if",
    "properties",
    "patternProperties",
    "additionalProperties",
    "propertyNames",
    "dependencies",
    "items",
    "additionalItems",
    "contains",
];

/// Every other keyword the validator asserts.
const ASSERTING: [&str; 19] = [
    "type",
    "const",
    "enum",
    "multipleOf",
    "minimum",
    "maximum",
    "exclusiveMinimum",
    "exclusiveMaximum",
    "minLength",
    "maxLength",
    "pattern",
    "format",
    "minItems",
    "maxItems",
    "uniqueItems",
    "minProperties",
    "maxProperties",
    "required",
    "x-telo-type",
];

type Node = Arc<JsonValue>;

/// What a schema is applied to: the value held at a place, or one nothing is known of.
#[derive(Clone)]
enum Subject<'d> {
    Held(&'d CelValue, String),
    Unknown,
}

enum Task<'d> {
    /// The verdict of a node on what it describes.
    Judge(Node, Subject<'d>),
    Answer(SchemaVerdict),
    /// The node has been judged at its place.
    Left(usize, Option<String>),
    Every(usize),
    Any(usize),
    ExactlyOne(usize),
    Not,
    /// A passing verdict stands; any other leaves the value open.
    OnlyPass,
    /// The verdicts of `parts`, combined.
    Group(fn(usize) -> Task<'d>, Vec<Task<'d>>),
    /// An `if`: its condition, then [`Task::Branch`].
    Conditional { condition: Node, then: Option<Node>, otherwise: Option<Node>, subject: Subject<'d> },
    /// The node applied to what there may be none of, on nothing known.
    Applied(Node),
    /// An `if`, once its condition is judged: the branch it takes, or what both answer where it
    /// is undecided.
    Branch { then: Option<Node>, otherwise: Option<Node>, subject: Subject<'d> },
    /// What two branches both answer.
    Agree,
}

fn beneath(place: &str, key: &str) -> String {
    format!("{place}/{}", key.replace('~', "~0").replace('/', "~1"))
}

fn object(node: Option<&Node>) -> impl Iterator<Item = (String, Node)> + '_ {
    let map = match node.map(|node| &**node) {
        Some(JsonValue::Object(map)) => Some(map),
        _ => None,
    };
    map.into_iter().flat_map(|map| map.iter().map(|(key, child)| (key.to_string(), child.clone())))
}

/// A branch of an `if`, an absent one passing every value.
fn branch<'d>(node: Option<Node>, subject: Subject<'d>) -> Task<'d> {
    match node {
        Some(node) if !matches!(*node, JsonValue::Null) => Task::Judge(node, subject),
        _ => Task::Answer(Some(true)),
    }
}

/// The verdict of the node `schema`, which lies in `document`, on `value`, in which every part
/// not known yet is the placeholder `stand_ins` lists by its JSON Pointer.
pub fn schema_verdict(
    nodes: &mut SchemaNodeValidator<'_>,
    document: &Node,
    schema: &Node,
    value: &CelValue,
    stand_ins: &StandIns,
) -> SchemaVerdict {
    let mut holders: HashSet<&str> = HashSet::new();
    for pointer in stand_ins.keys() {
        let mut at = pointer.as_str();
        while let Some(cut) = at.rfind('/') {
            at = &at[..cut];
            holders.insert(at);
        }
    }
    let mut judgement = Judgement { nodes, document, value, stand_ins, rule: StandInRule::new(stand_ins.clone()), holders, open: HashSet::new(), unknowns: HashMap::new() };

    let mut work = vec![Task::Judge(schema.clone(), Subject::Held(value, String::new()))];
    let mut done: Vec<SchemaVerdict> = Vec::new();
    while let Some(task) = work.pop() {
        match task {
            Task::Judge(node, subject) => judgement.judge(node, subject, &mut work),
            Task::Answer(verdict) => done.push(verdict),
            Task::Left(node, place) => {
                if place.is_none() {
                    judgement.unknowns.insert(node, *done.last().expect("the node's verdict"));
                }
                judgement.open.remove(&(node, place));
            }
            Task::Every(count) => {
                let verdicts = done.split_off(done.len() - count);
                done.push(every(&verdicts));
            }
            Task::Any(count) => {
                let verdicts = done.split_off(done.len() - count);
                done.push(any(&verdicts));
            }
            Task::ExactlyOne(count) => {
                let verdicts = done.split_off(done.len() - count);
                done.push(exactly_one(&verdicts));
            }
            Task::Not => {
                let verdict = done.pop().expect("a negated verdict");
                done.push(verdict.map(|passes| !passes));
            }
            Task::OnlyPass => {
                let verdict = done.pop().expect("an applied verdict");
                done.push(verdict.filter(|passes| *passes));
            }
            Task::Group(by, parts) => combine(&mut work, by, parts),
            Task::Conditional { condition, then, otherwise, subject } => {
                work.push(Task::Branch { then, otherwise, subject: subject.clone() });
                work.push(Task::Judge(condition, subject));
            }
            Task::Applied(node) => work.extend([Task::OnlyPass, Task::Judge(node, Subject::Unknown)]),
            Task::Branch { then, otherwise, subject } => match done.pop().expect("a condition's verdict") {
                Some(true) => work.push(branch(then, subject)),
                Some(false) => work.push(branch(otherwise, subject)),
                None => work.extend([Task::Agree, branch(then, subject.clone()), branch(otherwise, subject)]),
            },
            Task::Agree => {
                let one = done.pop().expect("a branch's verdict");
                let other = done.pop().expect("a branch's verdict");
                done.push(if one == other { one } else { None });
            }
        }
    }
    done.pop().expect("one verdict was reached")
}

fn every(verdicts: &[SchemaVerdict]) -> SchemaVerdict {
    if verdicts.contains(&Some(false)) {
        Some(false)
    } else if verdicts.contains(&None) {
        None
    } else {
        Some(true)
    }
}

fn any(verdicts: &[SchemaVerdict]) -> SchemaVerdict {
    if verdicts.contains(&Some(true)) {
        Some(true)
    } else if verdicts.contains(&None) {
        None
    } else {
        Some(false)
    }
}

fn exactly_one(verdicts: &[SchemaVerdict]) -> SchemaVerdict {
    let passing = verdicts.iter().filter(|verdict| **verdict == Some(true)).count();
    if passing > 1 {
        Some(false)
    } else if verdicts.contains(&None) {
        None
    } else {
        Some(passing == 1)
    }
}

/// Queues `parts`, each answering one verdict, and what combines them.
fn combine<'d>(work: &mut Vec<Task<'d>>, by: fn(usize) -> Task<'d>, parts: Vec<Task<'d>>) {
    work.push(by(parts.len()));
    work.extend(parts);
}

struct Judgement<'j, 'h, 'd> {
    nodes: &'j mut SchemaNodeValidator<'h>,
    document: &'j Node,
    value: &'d CelValue,
    stand_ins: &'j StandIns,
    rule: StandInRule,
    /// The places holding a value not known yet somewhere beneath them.
    holders: HashSet<&'j str>,
    /// The nodes being judged, each at its place.
    open: HashSet<(usize, Option<String>)>,
    /// The verdict of each node on a value nothing is known of, asked once.
    unknowns: HashMap<usize, SchemaVerdict>,
}

impl<'d> Judgement<'_, '_, 'd> {
    fn judge(&mut self, node: Node, subject: Subject<'d>, work: &mut Vec<Task<'d>>) {
        let map = match &*node {
            JsonValue::Bool(verdict) => return work.push(Task::Answer(Some(*verdict))),
            JsonValue::Object(map) => map,
            _ => return work.push(Task::Answer(None)),
        };
        let subject = match subject {
            Subject::Held(_, place) if self.stand_ins.contains_key(&place) => Subject::Unknown,
            other => other,
        };
        let place = match &subject {
            Subject::Held(_, place) => Some(place.clone()),
            Subject::Unknown => None,
        };
        let entered = (Arc::as_ptr(&node) as usize, place);
        if entered.1.is_none() {
            if let Some(verdict) = self.unknowns.get(&entered.0) {
                return work.push(Task::Answer(*verdict));
            }
        }
        if !self.open.insert(entered.clone()) {
            return work.push(Task::Answer(None));
        }
        work.push(Task::Left(entered.0, entered.1));

        let (held, place) = match &subject {
            Subject::Held(held, place) => (*held, place.clone()),
            Subject::Unknown => {
                let mut parts: Vec<Task<'d>> = Vec::new();
                if map.iter().any(|(key, _)| {
                    let key = key.to_string();
                    key == "contains" || ASSERTING.contains(&key.as_str())
                }) {
                    parts.push(Task::Answer(None));
                }
                self.in_place(&node, &subject, &mut parts);
                // What is applied to a member or an item there may be none of refuses the value
                // in doubt alone, and passes it only by passing every value.
                for keyword in ["properties", "patternProperties", "dependencies"] {
                    parts.extend(object(map.get(keyword)).map(|(_, child)| Task::Applied(child)));
                }
                if let Some(JsonValue::Array(items)) = map.get("items").map(|items| &**items) {
                    parts.extend(items.iter().cloned().map(Task::Applied));
                }
                for keyword in ["additionalProperties", "propertyNames", "items", "additionalItems"] {
                    if let Some(child) = map.get(keyword).filter(|child| !matches!(***child, JsonValue::Array(_))) {
                        parts.push(Task::Applied(child.clone()));
                    }
                }
                return combine(work, Task::Every, parts);
            }
        };

        // In no held document, or a validation that could not finish.
        let Ok(Some(raised)) = self.nodes.findings_within(self.document, &node, held) else {
            return work.push(Task::Answer(None));
        };
        if !self.holders.contains(place.as_str()) {
            return work.push(Task::Answer(Some(raised.is_empty())));
        }
        let mut parts: Vec<Task<'d>> = Vec::new();
        for mut finding in raised {
            let own = finding.parent_schema.as_ref().is_some_and(|parent| Arc::ptr_eq(parent, &node));
            // A shape that holds itself judges a deeper value by the same node: its own findings
            // are at the value itself.
            if !own || !finding.instance_path.is_empty() || APPLYING.contains(&finding.keyword.as_str()) {
                continue;
            }
            finding.instance_path = place.clone();
            let stands = self.rule.standing(&finding, self.value).is_some();
            parts.push(Task::Answer(stands.then_some(false)));
        }
        let unique = matches!(map.get("uniqueItems").map(|unique| &**unique), Some(JsonValue::Bool(true)));
        if let CelValue::List(items) = held {
            if unique && self.may_repeat(&items.iter().collect::<Vec<_>>(), &place) {
                parts.push(Task::Answer(None));
            }
        }
        self.in_place(&node, &subject, &mut parts);
        match held {
            CelValue::List(items) => self.on_items(&node, items.iter().collect(), &place, &mut parts),
            _ => {
                if let Some(entries) = members(held) {
                    self.on_members(&node, &entries, &subject, &place, &mut parts);
                }
            }
        }
        combine(work, Task::Every, parts);
    }

    /// What `node` applies to the value it describes itself.
    fn in_place(&mut self, node: &Node, subject: &Subject<'d>, parts: &mut Vec<Task<'d>>) {
        let JsonValue::Object(map) = &**node else { return };
        if let Some(JsonValue::String(reference)) = map.get("$ref").map(|reference| &**reference) {
            parts.push(match self.nodes.reference(node, reference) {
                Some(target) => Task::Judge(target, subject.clone()),
                None => Task::Answer(None),
            });
        }
        let lists: [(&str, fn(usize) -> Task<'d>); 3] = [("allOf", Task::Every), ("anyOf", Task::Any), ("oneOf", Task::ExactlyOne)];
        for (keyword, by) in lists {
            if let Some(JsonValue::Array(children)) = map.get(keyword).map(|list| &**list) {
                let judged = children.iter().map(|child| Task::Judge(child.clone(), subject.clone())).collect();
                parts.push(Task::Group(by, judged));
            }
        }
        if let Some(child) = map.get("not") {
            parts.push(Task::Group(|_| Task::Not, vec![Task::Judge(child.clone(), subject.clone())]));
        }
        if let Some(condition) = map.get("if") {
            let then = map.get("then").cloned();
            let otherwise = map.get("else").cloned();
            parts.push(Task::Conditional { condition: condition.clone(), then, otherwise, subject: subject.clone() });
        }
    }

    fn on_members(
        &mut self,
        node: &Node,
        entries: &[(String, &'d CelValue)],
        subject: &Subject<'d>,
        place: &str,
        parts: &mut Vec<Task<'d>>,
    ) {
        let JsonValue::Object(map) = &**node else { return };
        let properties = match map.get("properties").map(|properties| &**properties) {
            Some(JsonValue::Object(properties)) => Some(properties),
            _ => None,
        };
        let patterns: Vec<_> = object(map.get("patternProperties"))
            // A node reaches here only once the validator compiled it, patterns and all.
            .map(|(pattern, child)| (schema_pattern(&pattern, "u").expect("a compiled pattern"), child))
            .collect();
        for (key, held) in entries {
            let mut applied: Vec<Node> =
                patterns.iter().filter(|(matcher, _)| matcher.is_match(key)).map(|(_, child)| child.clone()).collect();
            if let Some(child) = properties.and_then(|properties| properties.get(key.as_str())) {
                applied.push(child.clone());
            } else if applied.is_empty() {
                applied.extend(map.get("additionalProperties").cloned());
            }
            parts.extend(applied.into_iter().map(|child| Task::Judge(child, Subject::Held(held, beneath(place, key)))));
            // A key is known whatever its value is.
            if let Some(names) = map.get("propertyNames") {
                parts.push(Task::Answer(self.known(names, &CelValue::String(key.as_str().into()))));
            }
        }
        let holds = |key: &str| entries.iter().any(|(held, _)| held == key);
        for (key, dependency) in object(map.get("dependencies")) {
            if !holds(&key) {
                continue;
            }
            parts.push(match &*dependency {
                JsonValue::Array(others) => Task::Answer(Some(
                    others.iter().all(|other| matches!(&**other, JsonValue::String(other) if holds(&other.to_string()))),
                )),
                _ => Task::Judge(dependency.clone(), subject.clone()),
            });
        }
    }

    fn on_items(&mut self, node: &Node, items: Vec<&'d CelValue>, place: &str, parts: &mut Vec<Task<'d>>) {
        let JsonValue::Object(map) = &**node else { return };
        // A list position holding nothing is judged by nothing.
        let judged = |child: &Node, index: usize| match is_hole(items[index]) {
            true => Task::Answer(None),
            false => Task::Judge(child.clone(), Subject::Held(items[index], beneath(place, &index.to_string()))),
        };
        match map.get("items").map(|declared| (declared, &**declared)) {
            Some((_, JsonValue::Array(tuple))) => {
                parts.extend(tuple.iter().take(items.len()).enumerate().map(|(index, child)| judged(child, index)));
                if let Some(rest) = map.get("additionalItems") {
                    parts.extend((tuple.len()..items.len()).map(|index| judged(rest, index)));
                }
            }
            Some((child, _)) => parts.extend((0..items.len()).map(|index| judged(child, index))),
            None => {}
        }
        if let Some(child) = map.get("contains") {
            let judged = (0..items.len()).map(|index| judged(child, index)).collect();
            parts.push(Task::Group(Task::Any, judged));
        }
    }

    /// The validator's verdict on a value known whole.
    fn known(&mut self, node: &Node, held: &CelValue) -> SchemaVerdict {
        match &**node {
            JsonValue::Bool(verdict) => Some(*verdict),
            JsonValue::Object(_) => match self.nodes.findings_within(self.document, node, held) {
                Ok(Some(raised)) => Some(raised.is_empty()),
                _ => None,
            },
            _ => None,
        }
    }

    /// Whether two items of `items` may turn out equal.
    fn may_repeat(&self, items: &[&CelValue], place: &str) -> bool {
        (0..items.len()).any(|i| {
            (0..i).any(|j| self.may_equal(items[i], items[j], beneath(place, &i.to_string()), beneath(place, &j.to_string())))
        })
    }

    fn may_equal(&self, a: &CelValue, b: &CelValue, place_a: String, place_b: String) -> bool {
        let mut pending = vec![(a, b, place_a, place_b)];
        while let Some((a, b, place_a, place_b)) = pending.pop() {
            if self.stand_ins.contains_key(&place_a) || self.stand_ins.contains_key(&place_b) {
                continue;
            }
            if let (CelValue::List(x), CelValue::List(y)) = (a, b) {
                if x.len() != y.len() {
                    return false;
                }
                for (index, (a, b)) in x.iter().zip(y.iter()).enumerate() {
                    let key = index.to_string();
                    pending.push((a, b, beneath(&place_a, &key), beneath(&place_b, &key)));
                }
                continue;
            }
            match (members(a), members(b)) {
                (Some(x), Some(y)) => {
                    if x.len() != y.len() {
                        return false;
                    }
                    for (key, a) in x {
                        let Some((_, b)) = y.iter().find(|(other, _)| *other == key) else { return false };
                        pending.push((a, b, beneath(&place_a, &key), beneath(&place_b, &key)));
                    }
                }
                _ if strictly_equal(a, b) => {}
                _ => return false,
            }
        }
        true
    }
}
