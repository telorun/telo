//! How an `if` decides a value, for the one default rule (`schema_defaults.rs`): judged as the
//! validator judges it — a validation that fills nothing — with every value not known yet a
//! stand-in committing to nothing (it satisfies no type, constant or format), and its findings
//! held to the stand-in judge (`schema_findings_judge.rs`) as a union branch's are. `if` passing
//! with no finding fills `then`; failing with a finding no stand-in excuses fills `else`;
//! anything else is undecided. A PARTIAL twin of `../../nodejs/src/schema-if-judgement.ts`.
//!
//! Left out: `unknown` and `knownAtCreation`, a caller's own values not known yet and the `held`
//! verdict they lead to, with the forward views reading them (build-order step 3d-18), and
//! `shapeNodeValidator`, the validator memoized per named-shape lookup those views share. A value
//! not known yet is here a tagged expression.

use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::Arc;

use serde_json::Value;
use telo_templating::make_tagged_sentinel;
use telorun_cel::JsonValue;
use telorun_cel_value::{CelList, CelRecord, CelValue};

use crate::schema_defaults::{tagged_parts, SchemaIfVerdict, SchemaPart};
use crate::schema_findings_judge::{judge_schema_findings, SchemaJudgment};
use crate::schema_node_validator::SchemaNodeValidator;
use crate::schema_opaque_value::{not_known_yet, value_of_view, JsValue};
use crate::schema_validation::json_value_of;
use crate::stand_in_findings::{read_stand_in, StandIn, StandInClass, StandInReading, StandIns};
use crate::value_type_defaults::plain;

/// The `decide` seam of `schema_defaults` over a validator applying no default.
pub struct SchemaIfJudgement<'h, 'a> {
    nodes: RefCell<SchemaNodeValidator<'h>>,
    /// The validator's reading of every node of each document asked about, by the node: the
    /// default rule walks a schema as it is written, a validator as JavaScript holds it.
    read: RefCell<HashMap<*const Value, Arc<JsonValue>>>,
    documents: std::marker::PhantomData<&'a Value>,
}

impl<'h, 'a> SchemaIfJudgement<'h, 'a> {
    pub fn new(nodes: SchemaNodeValidator<'h>) -> Self {
        Self { nodes: RefCell::new(nodes), read: RefCell::new(HashMap::new()), documents: std::marker::PhantomData }
    }

    /// How the `if` that `part` is decides `value`.
    pub fn decide(&self, part: SchemaPart<'a>, value: &JsValue) -> SchemaIfVerdict {
        let document = self.reading_of(part.root, part.root);
        let node = self.reading_of(part.root, part.schema);
        let (data, stand_ins) = standing_in(value);
        let raised = self.nodes.borrow_mut().findings_within(&document, &node, &data).ok()??;
        if raised.is_empty() {
            return Some(true);
        }
        if stand_ins.is_empty() {
            return Some(false);
        }
        let mut judgment = SchemaJudgment {
            value: data,
            schema: node,
            stand_ins,
            validate: &|node, value| self.nodes.borrow_mut().findings_within(&document, node, value),
            reference: &|node, reference| self.nodes.borrow_mut().reference(node, reference),
        };
        // A judgement that could not finish decides nothing.
        let issues = judge_schema_findings(&raised, &mut judgment).ok()?;
        (!issues.is_empty()).then_some(false)
    }

    /// The validator's reading of `node`, which lies in `document`.
    fn reading_of(&self, document: &'a Value, node: &'a Value) -> Arc<JsonValue> {
        if let Some(known) = self.read.borrow().get(&(node as *const Value)) {
            return known.clone();
        }
        let mut read = self.read.borrow_mut();
        let mut pending = vec![(document, json_value_of(document))];
        while let Some((written, twin)) = pending.pop() {
            match (written, &*twin) {
                (Value::Object(map), JsonValue::Object(members)) => {
                    pending.extend(map.iter().filter_map(|(key, child)| Some((child, members.get(key)?.clone()))));
                }
                (Value::Array(items), JsonValue::Array(members)) => pending.extend(items.iter().zip(members.iter().cloned())),
                _ => {}
            }
            read.insert(written, twin);
        }
        read[&(node as *const Value)].clone()
    }
}

/// `value` with every value not known yet replaced by a stand-in of its own, recorded by its JSON
/// Pointer. Built without recursion, so no depth of nesting exhausts the stack.
fn standing_in(value: &JsValue) -> (CelValue, StandIns) {
    enum Step<'v> {
        Enter(&'v JsValue, String),
        List(usize),
        Record(Vec<&'v str>),
    }
    let mut stand_ins = StandIns::new();
    let mut work = vec![Step::Enter(value, String::new())];
    let mut done: Vec<CelValue> = Vec::new();
    while let Some(step) = work.pop() {
        match step {
            Step::Enter(JsValue::Array(items), pointer) => {
                work.push(Step::List(items.len()));
                work.extend(items.iter().enumerate().rev().map(|(i, item)| Step::Enter(item, format!("{pointer}/{i}"))));
            }
            Step::Enter(JsValue::Object(object), pointer) => {
                match tagged_parts(object).map(|(engine, source)| read_stand_in(&make_tagged_sentinel(engine, source))) {
                    Some(Ok(Some(StandInReading::Value(resolved)))) => {
                        done.push(plain(&resolved));
                        continue;
                    }
                    Some(Ok(Some(StandInReading::StandIn { .. })) | Err(_)) => {
                        stand_ins.insert(pointer, StandIn { class: StandInClass::Computed, identity: None });
                        done.push(not_known_yet());
                        continue;
                    }
                    Some(Ok(None)) | None => {}
                }
                work.push(Step::Record(object.iter().map(|(key, _)| key).collect()));
                let members: Vec<Step> = object
                    .iter()
                    .map(|(key, item)| Step::Enter(item, format!("{pointer}/{}", key.replace('~', "~0").replace('/', "~1"))))
                    .collect();
                work.extend(members.into_iter().rev());
            }
            Step::Enter(leaf, _) => done.push(value_of_view(leaf, true)),
            Step::List(len) => {
                let items = done.split_off(done.len() - len);
                done.push(CelValue::List(items.into_iter().collect::<CelList>()));
            }
            Step::Record(keys) => {
                let items = done.split_off(done.len() - keys.len());
                let mut record = CelRecord::new();
                for (key, item) in keys.into_iter().zip(items) {
                    record.insert(key, item);
                }
                done.push(CelValue::Record(record));
            }
        }
    }
    (done.pop().expect("one value was built"), stand_ins)
}
