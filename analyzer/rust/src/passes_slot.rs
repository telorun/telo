//! `x-telo-ref` `passes` — what a `use: call` slot's call passes its target, by input member: a
//! Relative JSON Pointer from the slot's value (`2/shape`, `1/feed/bin`), or
//! `{ inputs: <JSON Pointer> }`, a member of the inputs the declaring resource is itself called
//! with. Mirrors `../../nodejs/src/passes-slot.ts`: the location grammar
//! ([`read_passes_location`]) and the refusals ([`passes_problems`]) —
//! `X_TELO_REF_INVALID_PASSES`, judged at a kind. A location is walked as a rule's `resolve:`
//! pointer is (`rule_pointer_reaches`), so it may continue past a reference slot into every kind
//! the slot may hold; a typo at any segment is refused.
//!
//! What this analysis cannot read — a reference to a named shape it does not hold, a slot kind
//! whose schema folds a parent's — decides nothing, so such a location is not refused here.

use std::collections::HashSet;

use serde_json::Value;
use telorun_sdk_core::manifest_path::{append_concrete_key, concrete_path_of, ConcretePathKey};

use crate::holder_members::{contract_declares_member, read_input_contract};
use crate::ref_slot::is_json_pointer;
use crate::schema_error_report::json_stringify;
use crate::schema_reference::{count_walk_steps, PathId, SharedPaths};
use crate::validate_resource_rules::{referenced_place, rule_pointer_reaches, KindSchemas, Place, Reach, RuleShapeLookup};

pub const PASSES_CODE: &str = "X_TELO_REF_INVALID_PASSES";

/// Where a call takes one input member.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PassesLocation {
    /// `up` levels above the slot's value, then `pointer` (`""` for the value reached by
    /// climbing alone).
    Relative { up: usize, pointer: String },
    /// A member of the inputs the declaring resource is called with.
    Inputs { pointer: String },
}

/// The location a `passes` entry names, or `None` for anything else.
pub fn read_passes_location(value: &Value) -> Option<PassesLocation> {
    match value {
        Value::String(text) => {
            let digits = text.find(|c: char| !c.is_ascii_digit()).unwrap_or(text.len());
            let (number, pointer) = text.split_at(digits);
            if number.is_empty() || (number.len() > 1 && number.starts_with('0')) || !is_json_pointer(pointer) {
                return None;
            }
            Some(PassesLocation::Relative { up: number.parse().ok()?, pointer: pointer.to_string() })
        }
        Value::Object(map) if map.len() == 1 => {
            let pointer = map.get("inputs")?.as_str().filter(|pointer| is_json_pointer(pointer))?;
            Some(PassesLocation::Inputs { pointer: pointer.to_string() })
        }
        _ => None,
    }
}

/// The text a location is quoted as.
pub fn written_passes_location(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        Value::Object(map) if map.len() == 1 => match map.get("inputs").and_then(Value::as_str) {
            Some(pointer) => format!("{{ inputs: {pointer} }}"),
            None => json_stringify(Some(value)),
        },
        _ => json_stringify(Some(value)),
    }
}

/// One refused `passes` entry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PassesProblem {
    /// Schema path of the `passes` entry in the kind document.
    pub path: String,
    pub message: String,
}

/// What judging a kind's `passes` reads beyond its schema.
pub struct PassesReading<'a, 's> {
    /// The module the kind's schema is written in.
    pub module: Option<&'s str>,
    pub shapes: &'a dyn RuleShapeLookup<'s>,
    /// The schemas a reference slot's kind may hold; a relative location crossing a slot whose
    /// kinds are not read here is not judged past it.
    pub kind_schemas: &'a KindSchemas<'a, 's>,
    /// The kind's own input contract, as its nearest declaration along `extends` writes it —
    /// `None` when it declares none.
    pub input_type: Option<&'s Value>,
    /// A slot kind's input contract along `extends`, as written — `None` when it declares none
    /// or the kind is not read here.
    pub slot_input_type: &'a dyn Fn(&str) -> Option<&'s Value>,
    /// A slot kind as a message names it, quoted.
    pub quote_kind: &'a dyn Fn(&str) -> String,
}

/// A schema node to read: where it sits in the kind document, and its value level.
#[derive(Clone, Copy)]
struct Located<'s> {
    place: Place<'s>,
    /// The path of the annotation it may carry.
    path: PathId,
    /// Once a named shape is entered: where it was, the shape as written and the path within it.
    inside: Option<(PathId, &'s str, PathId)>,
    level: usize,
}

/// One value level of a descent: the node typing it and the level it sits in.
struct Level<'s> {
    place: Place<'s>,
    above: Option<usize>,
    depth: usize,
}

/// Every refused `passes` entry of a kind's schema: a location that is malformed, climbs above
/// the kind document, or reaches nothing the kind's schema declares; an `{ inputs: }` pointer
/// naming nothing the kind's input contract declares; a member key a slot kind's closed input
/// contract does not declare. `schema` is the kind's effective author schema, `name` names the
/// kind in each message.
pub fn passes_problems<'s>(schema: &'s Value, name: &str, reading: &PassesReading<'_, 's>) -> Vec<PassesProblem> {
    if !schema.is_object() {
        return Vec::new();
    }
    let mut walk = PassesWalk { name, reading, problems: Vec::new(), seen: HashSet::new(), paths: SharedPaths::default(), levels: Vec::new(), pending: Vec::new() };
    let place = Place::root_of(schema, reading.module);
    let path = walk.paths.extend(PathId::ROOT, "schema".into());
    walk.levels.push(Level { place, above: None, depth: 0 });
    walk.pending.push(Located { place, path, inside: None, level: 0 });
    while let Some(located) = walk.pending.pop() {
        walk.visit(located);
    }
    walk.problems
}

fn levels(count: usize) -> String {
    format!("{count} level{}", if count == 1 { "" } else { "s" })
}

struct PassesWalk<'a, 'r, 's> {
    name: &'a str,
    reading: &'a PassesReading<'r, 's>,
    problems: Vec<PassesProblem>,
    seen: HashSet<*const Value>,
    paths: SharedPaths<ConcretePathKey>,
    levels: Vec<Level<'s>>,
    pending: Vec<Located<'s>>,
}

impl<'s> PassesWalk<'_, '_, 's> {
    fn text(&self, path: PathId) -> String {
        concrete_path_of(&self.paths.segments(path))
    }

    fn describe(&self, located: &Located) -> String {
        match located.inside {
            Some((entered, shape, path)) => format!("{}' (inside the named shape '{shape}' at '{}')", self.text(entered), self.text(path)),
            None => format!("{}'", self.text(located.path)),
        }
    }

    fn refuse(&mut self, located: &Located, member: Option<&str>, value: &Value, reason: &str) {
        let passes_path = append_concrete_key(&append_concrete_key(&self.text(located.path), "x-telo-ref"), "passes");
        let (quoted, path) = match member {
            None => (format!("passes: {}", json_stringify(Some(value))), passes_path),
            Some(member) => (format!("passes.{member}: {}", written_passes_location(value)), append_concrete_key(&passes_path, member)),
        };
        self.problems.push(PassesProblem {
            path,
            message: format!("{}: x-telo-ref at '{} declares '{quoted}', but {reason}.", self.name, self.describe(located)),
        });
    }

    fn judge(&mut self, annotation: &'s Value, located: &Located<'s>) {
        let Some(passes) = annotation.get("passes") else { return };
        let Some(entries) = passes.as_object() else {
            self.refuse(
                located,
                None,
                passes,
                "'passes' maps each input member the call passes to where it takes it from, as '{ shape: 2/shape }'",
            );
            return;
        };
        let kinds: Vec<&str> = match annotation.get("kind") {
            Some(Value::String(kind)) => vec![kind.as_str()],
            Some(Value::Array(kinds)) => kinds.iter().filter_map(Value::as_str).collect(),
            _ => Vec::new(),
        };
        let reading = self.reading;
        for (member, value) in entries {
            for kind in &kinds {
                let closed = (reading.slot_input_type)(kind)
                    .and_then(|written| read_input_contract(written, reading.module, reading.shapes))
                    .filter(|contract| contract.node.get("additionalProperties") == Some(&Value::Bool(false)));
                if let Some(contract) = closed {
                    if contract_declares_member(contract, member, reading.shapes) == Some(false) {
                        let reason = format!("{} takes a closed input contract declaring no member '{member}'", (reading.quote_kind)(kind));
                        self.refuse(located, Some(member), value, &reason);
                    }
                }
            }
            let Some(location) = read_passes_location(value) else {
                self.refuse(
                    located,
                    Some(member),
                    value,
                    "it is neither a Relative JSON Pointer from the slot's value (as '2/shape') nor '{ inputs: <JSON Pointer> }' \
                     naming a member of the inputs this kind is called with, so the member would be passed from nowhere",
                );
                continue;
            };
            match location {
                PassesLocation::Relative { up, pointer } => {
                    let depth = self.levels[located.level].depth;
                    if up > depth {
                        let reason = format!(
                            "it climbs {} from the slot's value, which sits {} below the kind document, so it names nothing a resource holds",
                            levels(up),
                            levels(depth)
                        );
                        self.refuse(located, Some(member), value, &reason);
                        continue;
                    }
                    let base = (0..up).fold(located.level, |level, _| self.levels[level].above.expect("a level above"));
                    let base = self.levels[base].place;
                    if rule_pointer_reaches(base, &pointer, Some(reading.kind_schemas), reading.shapes) == Reach::Absent {
                        let reason = format!(
                            "'{pointer}' names nothing the schema declares {} above the slot's value, so the call would pass nothing",
                            levels(up)
                        );
                        self.refuse(located, Some(member), value, &reason);
                    }
                }
                PassesLocation::Inputs { pointer } => match reading.input_type {
                    None => self.refuse(
                        located,
                        Some(member),
                        value,
                        "this kind declares no 'inputType', so it is called with no inputs to pass on",
                    ),
                    Some(written) => {
                        let reached = read_input_contract(written, reading.module, reading.shapes)
                            .map(|contract| rule_pointer_reaches(contract, &pointer, None, reading.shapes));
                        if reached == Some(Reach::Absent) {
                            let reason = format!("this kind's 'inputType' declares nothing at '{pointer}', so the call would pass nothing");
                            self.refuse(located, Some(member), value, &reason);
                        }
                    }
                },
            }
        }
    }

    fn visit(&mut self, located: Located<'s>) {
        count_walk_steps(1);
        let Located { place, path, inside, .. } = located;
        let node = place.node;
        if !self.seen.insert(node) {
            return;
        }
        if let Some(annotation) = node.get("x-telo-ref").filter(|annotation| annotation.is_object()) {
            self.judge(annotation, &located);
            return;
        }
        // A reference or a union branch is the same value as the node holding it, a property or an
        // item one level beneath it.
        let mut next = Vec::new();
        if let Some(reference) = node.get("$ref").and_then(Value::as_str) {
            if let Some(target) = referenced_place(reference, &place, self.reading.shapes) {
                let entered = inside.map_or(path, |(entered, _, _)| entered);
                let inside = if reference.starts_with('#') { inside } else { Some((entered, reference, PathId::ROOT)) };
                next.push(Located { place: target, path, inside, level: self.beside(target, located.level) });
            }
        }
        for group in ["properties", "patternProperties"] {
            for (key, child) in node.get(group).and_then(Value::as_object).into_iter().flatten() {
                next.extend(self.nested(&located, child, &[group.into(), key.as_str().into()], true));
            }
        }
        if let Some(additional) = node.get("additionalProperties") {
            next.extend(self.nested(&located, additional, &["additionalProperties".into()], true));
        }
        match node.get("items") {
            Some(Value::Array(items)) => {
                for (i, item) in items.iter().enumerate() {
                    next.extend(self.nested(&located, item, &["items".into(), i.into()], true));
                }
            }
            Some(item) => next.extend(self.nested(&located, item, &["items".into()], true)),
            None => {}
        }
        for key in ["anyOf", "oneOf", "allOf"] {
            for (i, branch) in node.get(key).and_then(Value::as_array).into_iter().flatten().enumerate() {
                next.extend(self.nested(&located, branch, &[key.into(), i.into()], false));
            }
        }
        self.pending.extend(next.into_iter().rev());
    }

    /// The level of `place`, typing the same value as `level` does.
    fn beside(&mut self, place: Place<'s>, level: usize) -> usize {
        let Level { above, depth, .. } = self.levels[level];
        self.levels.push(Level { place, above, depth });
        self.levels.len() - 1
    }

    /// The schema `node` that `holder` holds at `keys`, typing a value one level beneath its own
    /// where `beneath`.
    fn nested(&mut self, holder: &Located<'s>, node: &'s Value, keys: &[ConcretePathKey], beneath: bool) -> Option<Located<'s>> {
        if !node.is_object() {
            return None;
        }
        let place = holder.place.with(node);
        let mut further = |path: PathId| keys.iter().fold(path, |path, key| self.paths.extend(path, key.clone()));
        let path = further(holder.path);
        let inside = holder.inside.map(|(entered, shape, within)| (entered, shape, further(within)));
        let level = if beneath {
            self.levels.push(Level { place, above: Some(holder.level), depth: self.levels[holder.level].depth + 1 });
            self.levels.len() - 1
        } else {
            self.beside(place, holder.level)
        };
        Some(Located { place, path, inside, level })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::{LoadError, ManifestSource, ReadManifest};
    use crate::{analyze, load_graph, ManifestLoader};

    struct Source(String);

    impl ManifestSource for Source {
        fn supports(&self, _: &str) -> bool {
            true
        }

        fn read(&self, path: &str) -> Result<ReadManifest, LoadError> {
            match path {
                "/app/telo.yaml" | "/app" => Ok(ReadManifest { text: self.0.clone(), source: "/app/telo.yaml".to_string() }),
                _ => Err(LoadError::Failed(format!("{path}: not found"))),
            }
        }
    }

    /// The kinds of `passes.test.ts`: a panel passing its rack a shape and a bin, a
    /// rack passing its knob the bin's edit shape, a dial passing its knobs a shape.
    fn kinds(panel: &str, dial: &str) -> String {
        format!(
            r#"kind: Telo.Application
metadata: {{ name: App }}
---
kind: Telo.Definition
metadata: {{ name: Bin }}
extends: Telo.Type
schema:
  type: object
  additionalProperties: false
  properties:
    shape: {{ x-telo-ref: {{ kind: Telo.Type, use: schema }} }}
    shapes:
      type: object
      additionalProperties: false
      properties:
        edit: {{ x-telo-ref: {{ kind: Telo.Type, use: schema }} }}
---
kind: Telo.Definition
metadata: {{ name: Feed }}
extends: Telo.Type
schema:
  type: object
  additionalProperties: false
  properties:
    bin: {{ x-telo-ref: {{ kind: Self.Bin, use: dependency }} }}
---
kind: Telo.Definition
metadata: {{ name: Knob }}
extends: Telo.Type
inputType:
  type: object
  additionalProperties: false
  required: [shape]
  properties: {{ shape: {{ type: object }} }}
schema: {{ type: object, additionalProperties: false, properties: {{ property: {{ type: string }} }} }}
---
kind: Telo.Definition
metadata: {{ name: Rack }}
extends: Telo.Type
inputType:
  type: object
  additionalProperties: false
  required: [shape, bin]
  properties:
    shape: {{ type: object }}
    bin:
      type: object
      additionalProperties: false
      properties:
        shapes:
          type: object
          additionalProperties: false
          properties: {{ edit: {{ type: object }} }}
schema:
  type: object
  additionalProperties: false
  properties:
    slots:
      type: array
      items:
        type: object
        additionalProperties: false
        properties:
          knob: {{ x-telo-ref: {{ kind: Self.Knob, use: call, passes: {{ shape: {{ inputs: /bin/shapes/edit }} }} }} }}
---
kind: Telo.Definition
metadata: {{ name: Panel }}
extends: Telo.Type
schema:
  type: object
  additionalProperties: false
  properties:
    shape: {{ x-telo-ref: {{ kind: Telo.Type, use: schema }} }}
    feed: {{ x-telo-ref: {{ kind: Self.Feed, use: dependency }} }}
    rack: {{ x-telo-ref: {{ kind: Self.Rack, use: call, passes: {panel} }} }}
---
kind: Telo.Definition
metadata: {{ name: Dial }}
extends: Telo.Type
schema:
  type: object
  additionalProperties: false
  properties:
    shape: {{ x-telo-ref: {{ kind: Telo.Type, use: schema }} }}
    knobs:
      type: array
      items:
        anyOf:
          - {{ type: string }}
          - x-telo-ref: {{ kind: Self.Knob, use: call, passes: {dial} }}
"#
        )
    }

    fn refused(panel: &str, dial: &str) -> Vec<(String, String)> {
        let loader = ManifestLoader::new(vec![Box::new(Source(kinds(panel, dial)))]);
        let graph = load_graph(&loader, "/app/telo.yaml").expect("graph loads");
        analyze(&graph)
            .into_iter()
            .filter(|diagnostic| diagnostic.code.as_deref() == Some(PASSES_CODE))
            .map(|diagnostic| (diagnostic.data.and_then(|data| data.path).unwrap_or_default(), diagnostic.message))
            .collect()
    }

    const LISTING: &str = "{ shape: 1/shape, bin: 1/feed/bin }";
    const FORM: &str = "{ shape: 2/shape }";

    /// A location reaching a declared knob passes, a relative one continuing past reference
    /// slots into what the slot's kind declares included. (Each other refusal is a row of
    /// `analyzer/check-conformance/`.)
    #[test]
    fn accepts_a_location_reaching_a_declared_field_past_reference_slots() {
        assert_eq!(refused(LISTING, FORM), []);
        assert_eq!(refused("{ shape: 1/shape, bin: 1/feed/bin/shapes }", FORM), []);
    }

    #[test]
    fn refuses_a_location_of_neither_form() {
        assert_eq!(
            refused(LISTING, "{ shape: shape }"),
            [(
                "schema.properties.knobs.items.anyOf[1].x-telo-ref.passes.shape".to_string(),
                "Telo.Definition 'Dial': x-telo-ref at 'schema.properties.knobs.items.anyOf[1]' declares 'passes.shape: shape', but it is \
                 neither a Relative JSON Pointer from the slot's value (as '2/shape') nor '{ inputs: <JSON Pointer> }' naming a member \
                 of the inputs this kind is called with, so the member would be passed from nowhere."
                    .to_string()
            )]
        );
    }
}
