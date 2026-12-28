//! Chains of 10,000 references, a ring of 3,000 types and definitions named twice in place, each
//! read on the default 2 MiB stack of a debug build with the answer three links have. No Node
//! twin: Node's walks still recurse per reference. What a walk costs is counted in the crate
//! (`schema_reference.rs`).

mod reference_chains;

use std::sync::Arc;

use reference_chains::{application_of, as_shapes, chain, demanding, diamond, findings_of, lattice, library_of, on_a_default_stack, reexports_of, refused_slots_of, ring, ChainForm, CHAIN_FORMS};
use serde_json::{json, Value};
use telo_analyzer::argument_map_default::argument_map_default_problems;
use telo_analyzer::configured_named_shapes::LibraryNamedShapes;
use telo_analyzer::declared_reach::declared_reach;
use telo_analyzer::definition_registry::DefinitionRegistry;
use telo_analyzer::derived_slots::slot_call_sites;
use telo_analyzer::holder_members::contract_declares_member;
use telo_analyzer::idempotent_input::idempotent_inputs_of;
use telo_analyzer::kind_shape_walk::{path_ends, KindSchemas};
use telo_analyzer::known_values::{pointer_targets, KindPointerReach};
use telo_analyzer::named_shape_reader::{NamedShapeReader, ShapeAnswer};
use telo_analyzer::named_shape_reading::NamedShapes;
use telo_analyzer::passes_slot::{passes_problems, PassesReading};
use telo_analyzer::plain_literal_decoding::walk_text_leaves;
use telo_analyzer::reach_sites::reach_sites;
use telo_analyzer::reexport_selection::ComputedReexport;
use telo_analyzer::reference_reach::{pattern_text, reach_of_schema};
use telo_analyzer::schema_compat::{cel_placeholder_for_schema, fitting_union_branches};
use telo_analyzer::schema_defaults::fill_creation_defaults;
use telo_analyzer::schema_opaque_value::value_of_view;
use telo_analyzer::schema_reference::{follow_schema_references, PathId, ReachedShapes};
use telo_analyzer::schema_validation::{cel_value_of, json_value_of, validate_against_schema, SchemaValidation, SchemaValidationConfiguration, ValidationUnfinished};
use telo_analyzer::union_tags::read_union;
use telo_analyzer::validate_resource_rules::{rule_collection_problem, rule_pointer_reaches, Place, Reach};
use telo_analyzer::value_schema_walk::{render_value_path, walk_value_schema, PathSegment, SchemaPlace, ValueSchemaReader};
use telo_analyzer::value_type_defaults::{declares_value_type_default, decode_plain_literal, map_members_slots};
use telorun_cel::JsonValue;
use telorun_cel_value::{CelDuration, CelRecord, CelValue};

const LINKS: usize = 10_000;
const TYPES: usize = 3_000;
/// The levels a written value may hold beneath `v`, which bound how far a value follows a chain
/// through its members or items.
const VALUE_LEVELS: usize = 98;

/// The links one placeholder is built through: it is built of 10,000 parts at most, and a list takes
/// two a link.
const BUILT_LINKS: usize = 4_900;

/// Every form at both lengths.
fn each_chain(read: fn(ChainForm, usize)) {
    on_a_default_stack(move || {
        for form in CHAIN_FORMS {
            for links in [3, LINKS] {
                read(form, links);
            }
        }
    });
}

/// The levels a value reaches of a chain, and whether that is its last definition.
fn levels(form: ChainForm, links: usize) -> (usize, bool) {
    match form.in_place() {
        true => (0, true),
        false => (links.min(VALUE_LEVELS), links <= VALUE_LEVELS),
    }
}

#[test]
fn the_reach_records_a_slot_at_the_end_of_a_chain() {
    each_chain(|form, links| {
        let schema = chain(form, links, json!({ "x-telo-ref": "Acme.Store" }));
        let reach = reach_of_schema(&schema);
        assert_eq!(reach.paths.len(), 1, "{form:?}");
        let at = &reach.paths[0];
        let beneath = match form {
            ChainForm::Property => ".next".repeat(links),
            ChainForm::Items => "[]".repeat(links),
            _ => String::new(),
        };
        assert!(pattern_text(&reach.patterns.segments(at.pattern)) == format!("v{beneath}"), "{form:?}");
        assert_eq!((at.single_valued, at.refs.len()), (form != ChainForm::Items, 1), "{form:?}");
        // Each union's other branch is an alternative of the slot, by that one choice.
        let alternatives: Vec<Vec<usize>> = at.refs[0]
            .alternatives
            .iter()
            .map(|alternative| reach.branches.segments(alternative.diverging).iter().map(|choice| choice.index).collect())
            .collect();
        assert!(alternatives == vec![vec![1]; if form == ChainForm::AnyOf { links } else { 0 }], "{form:?}");
    });
}

#[test]
fn the_reach_closes_a_ring_where_it_comes_back() {
    on_a_default_stack(|| {
        for types in [3, TYPES] {
            let schema = ring(types, &json!({ "x-telo-ref": "Acme.Store" }));
            let reach = reach_of_schema(&schema);
            assert_eq!(reach.paths.iter().filter(|at| !at.refs.is_empty()).count(), types);
            let closing: Vec<_> = reach.paths.iter().filter(|at| !at.recurse.is_empty()).collect();
            assert_eq!(closing.len(), 1);
            assert_eq!(reach.patterns.depth(closing[0].pattern), types + 1);
            let entered: Vec<PathId> = closing[0].recurse.iter().copied().collect();
            assert_eq!(entered.iter().map(|to| pattern_text(&reach.patterns.segments(*to))).collect::<Vec<_>>(), ["v"]);
        }
    });
}

#[test]
fn a_slot_is_declared_at_the_end_of_a_chain_of_shapes() {
    each_chain(|form, links| {
        let (root, shapes) = as_shapes(&chain(form, links, json!({ "x-telo-ref": "Acme.Store" })));
        let declared = declared_reach(&root, None, Some(&|id, _| shapes.get(id)));
        let beneath = match form {
            ChainForm::Property => ".next".repeat(links),
            ChainForm::Items => "[]".repeat(links),
            _ => String::new(),
        };
        let found: Vec<_> = declared.references.iter().map(|at| (at.path.clone(), at.entries.clone())).collect();
        assert!(found == [(format!("v{beneath}"), vec![vec!["Acme.Store".to_string()]])], "{form:?}");
        assert!(declared.stops.is_empty());
    });
}

/// The slots of `value` against `schema`, its definitions local and then shapes of their own.
fn slots_at(schema: &Value, value: &Value) -> [Vec<String>; 2] {
    let (root, shapes) = as_shapes(schema);
    [schema, &root].map(|schema| {
        let sites = reach_sites(schema, value, &|_, _| None, &|id, _| shapes.get(id));
        sites.into_iter().filter(|site| !site.refs.is_empty()).map(|site| site.path).collect()
    })
}

#[test]
fn a_value_holds_the_slot_at_the_end_of_a_chain() {
    each_chain(|form, links| {
        let slot = json!({ "properties": { "store": { "x-telo-ref": { "kind": "Acme.Store", "inputs": "/args" } } } });
        let schema = chain(form, links, slot);
        let (levels, reached) = levels(form, links);
        let value = json!({ "v": form.nested(levels, json!({ "store": { "kind": "Acme.Store" }, "args": {} })) });
        let at = format!("v{}", if form == ChainForm::Items { "[0]" } else { ".next" }.repeat(levels));
        let expected = if reached { vec![format!("{at}.store")] } else { vec![] };
        assert_eq!(slots_at(&schema, &value), [expected.clone(), expected], "{form:?}");
        let calls: Vec<_> = slot_call_sites(&value, &schema).iter().map(|call| render_value_path(&call.inputs_path)).collect();
        assert_eq!(calls, if reached { vec![format!("{at}.args")] } else { vec![] }, "{form:?}");
    });
}

#[test]
fn an_argument_map_is_judged_at_the_end_of_a_chain() {
    each_chain(|form, links| {
        let slot = json!({ "properties": { "store": { "x-telo-ref": { "kind": "Acme.Store", "inputs": "/args" } }, "args": { "type": "object" } } });
        let problems = argument_map_default_problems(&chain(form, links, slot));
        assert_eq!(problems.len(), 1, "{form:?}");
        assert!(problems[0].message.contains("declares no 'default:'"), "{form:?}");
    });
}

#[test]
fn a_value_holds_a_slot_of_each_type_of_a_ring_it_reaches() {
    on_a_default_stack(|| {
        let value = json!({ "v": ChainForm::Property.nested(VALUE_LEVELS, json!({ "own": {} })) });
        let expected = vec![format!("v{}.own", ".next".repeat(VALUE_LEVELS))];
        for types in [3, TYPES] {
            assert_eq!(slots_at(&ring(types, &json!({ "x-telo-ref": "Acme.Store" })), &value), [expected.clone(), expected.clone()]);
        }
    });
}

#[test]
fn a_library_reexports_the_kind_a_chain_of_shapes_leads_to() {
    each_chain(|form, links| {
        let reexports = reexports_of(&chain(form, links, json!({ "x-telo-ref": "Dep.Store" })));
        let store = ComputedReexport { list: "kinds", name: "Store".into(), alias: "Dep".into(), owner: "Dep".into() };
        assert_eq!(reexports.entries, [store], "{form:?}");
    });
}

/// Two members naming one definition, or each one of two, 64 levels deep, are 2^64 ways to the last.
#[test]
fn a_definition_named_twice_in_place_is_read_as_one_named_once() {
    on_a_default_stack(|| {
        let forms = [(diamond as fn(&str, usize, Value) -> Value, 1), (lattice, 2)];
        for ((form, ends), levels) in forms.into_iter().flat_map(|form| [1, 3, 64].map(|levels| (form, levels))) {
            let schema = form("allOf", levels, json!({ "required": ["size"], "properties": { "store": { "x-telo-ref": "Acme.Store" }, "size": { "default": "x" } } }));
            let reach = reach_of_schema(&schema);
            let slots: Vec<_> = reach.paths.iter().map(|at| (pattern_text(&reach.patterns.segments(at.pattern)), at.refs.len())).collect();
            assert_eq!(slots, [("v.store".to_string(), ends)]);
            let filled = fill_creation_defaults(&cel_value_of(&json!({ "v": {} })), &schema, None).expect("the walk ends").expect("a default");
            assert!(value_of_view(&filled, true) == cel_value_of(&json!({ "v": { "size": "x" } })));
            let union = json!({ "anyOf": [{ "$ref": "#/$defs/D0" }] });
            let fits = |value: Value| fitting_union_branches(&union, &value, &schema, None).expect("a union").len();
            assert_eq!([fits(json!({ "size": 1 })), fits(json!({}))], [1, 0]);
        }
    });
}

#[derive(Default)]
struct Marked(Vec<(String, u64)>);

impl<'s, 'v> ValueSchemaReader<'s, 'v> for Marked {
    fn node(&mut self, _: &'v Value, path: &[PathSegment], place: &SchemaPlace<'s>) {
        self.0.extend(place.node.get("x-mark").and_then(Value::as_u64).map(|mark| (render_value_path(path), mark)));
    }
    fn reference_slot(&mut self, _: &'v Value, _: &[PathSegment], _: &SchemaPlace<'s>) {}
}

fn marked(value: &Value, schema: &Value) -> Vec<(String, u64)> {
    let shapes = NamedShapes::of_modules(std::iter::empty());
    let mut read = Marked::default();
    walk_value_schema(value, &[SchemaPlace::root_of(schema, None)], &mut Vec::new(), true, &shapes, &mut read);
    read.0
}

#[test]
fn a_value_is_read_against_the_end_of_a_chain() {
    each_chain(|form, links| {
        let (levels, reached) = levels(form, links);
        let value = json!({ "v": form.nested(levels, json!(1)) });
        let expected = if form == ChainForm::Items { format!("v{}", "[0]".repeat(levels)) } else { format!("v{}", ".next".repeat(levels)) };
        assert_eq!(marked(&value, &chain(form, links, json!({ "x-mark": 1 }))), if reached { vec![(expected, 1)] } else { vec![] }, "{form:?}");
    });
}

#[test]
fn a_value_is_read_against_each_type_of_a_ring_it_reaches() {
    on_a_default_stack(|| {
        let value = json!({ "v": ChainForm::Property.nested(VALUE_LEVELS, json!({ "own": 1 })) });
        let read = |types: usize| marked(&value, &ring(types, &json!({ "x-mark": 1 })));
        assert_eq!(read(TYPES), [(format!("v{}.own", ".next".repeat(VALUE_LEVELS)), 1)]);
        assert_eq!(read(3), read(TYPES));
    });
}

#[test]
fn a_path_ends_past_a_chain_of_references() {
    each_chain(|form, links| {
        let schema = chain(form, links, json!({ "x-mark": 1 }));
        let registry = DefinitionRegistry::new();
        let library = LibraryNamedShapes { shapes: Vec::new(), expansion_ids: Default::default(), choice_identity_modules: Default::default() };
        let shapes = NamedShapeReader::new(&registry, Vec::new(), library);
        let kinds = KindSchemas::reached(&registry, &shapes, &[&schema]);
        let mut names = vec!["v".to_string()];
        if form == ChainForm::Property {
            names.extend(vec!["next".to_string(); links]);
        }
        let ends = path_ends(&shapes, &kinds, &schema, Some(&schema), &names).expect("every reference is read");
        // An `allOf`, an `items` or a union holds its reference one node further in.
        let end = if matches!(form, ChainForm::Bare | ChainForm::Property) { links } else { 0 };
        assert_eq!(ends.len(), 1);
        assert!(ends[0].is_some_and(|found| std::ptr::eq(found, &schema["$defs"][format!("D{end}")])), "{form:?}");
        assert!(std::ptr::eq(follow_schema_references(&schema["properties"]["v"], Some(&schema), None).0, &schema["$defs"][format!("D{}", if form == ChainForm::Bare { links } else { 0 })]));
    });
}

#[test]
fn a_chain_of_shapes_is_reached_whole() {
    on_a_default_stack(|| {
        for links in [3, LINKS] {
            let next = |id: &str| -> Option<Value> {
                let at: usize = id.strip_prefix("telo:acme/S")?.parse().ok()?;
                (at < links).then(|| json!({ "allOf": [{ "$ref": format!("telo:acme/S{}", at + 1) }] }))
            };
            let reached = ReachedShapes::of(&json!({ "$ref": "telo:acme/S0" }), &next);
            assert!(reached.ids().map(str::to_string).eq((0..=links).map(|at| format!("telo:acme/S{at}"))));
            assert_eq!(reached.ids().filter(|id| reached.shape(id).is_none()).collect::<Vec<_>>(), [format!("telo:acme/S{links}")]);
        }
    });
}

#[test]
fn a_default_at_the_end_of_a_chain_is_filled() {
    each_chain(|form, links| {
        let schema = chain(form, links, json!({ "properties": { "size": { "default": "x" } } }));
        let (levels, reached) = levels(form, links);
        let created = |leaf: Value| cel_value_of(&json!({ "v": form.nested(levels, leaf) }));
        let filled = fill_creation_defaults(&created(json!({})), &schema, None).expect("the walk ends");
        // A union's branch fills nothing.
        let expected = (form != ChainForm::AnyOf).then(|| created(if reached { json!({ "size": "x" }) } else { json!({}) }));
        assert!(filled.map(|filled| value_of_view(&filled, true)) == expected, "{form:?}");
    });
}

#[test]
fn a_default_of_each_type_of_a_ring_is_filled() {
    on_a_default_stack(|| {
        for types in [3, TYPES] {
            let value = ChainForm::Property.nested(VALUE_LEVELS, json!({}));
            let filled = fill_creation_defaults(&cel_value_of(&json!({ "v": value })), &ring(types, &json!({ "default": "x" })), None);
            let every = (0..VALUE_LEVELS).fold(json!({ "own": "x" }), |value, _| json!({ "next": value, "own": "x" }));
            let filled = filled.expect("the walk ends").expect("a default");
            assert!(value_of_view(&filled, true) == cel_value_of(&json!({ "v": every })));
        }
    });
}

#[test]
fn a_literal_is_decoded_against_the_end_of_a_chain() {
    each_chain(|form, links| {
        let duration = json!({ "x-telo-type": "Telo.Duration", "default": "1s" });
        let schema = chain(form, links, json!({ "properties": { "at": duration, "url": { "x-telo-type": "Telo.Url" } } }));
        // A default under a union fills nothing, so none is declared.
        assert_eq!(declares_value_type_default(&schema, None), form != ChainForm::AnyOf, "{form:?}");
        let (levels, reached) = levels(form, links);
        let value = json!({ "v": form.nested(levels, json!({ "at": "5s", "url": "acme://a" })) });
        // A node is entered through one reference, and its `allOf` members each through theirs.
        let read = reached && !matches!(form, ChainForm::Bare | ChainForm::AnyOf);

        let mut decoded = decode_plain_literal(&value, &schema);
        for key in std::iter::once("v").chain(std::iter::repeat_n("next", levels)).chain(["at"]) {
            decoded = match decoded {
                CelValue::Record(record) => record.get(key).cloned().expect("the member written"),
                CelValue::List(items) => items.iter().next().cloned().expect("the item written"),
                other => other,
            };
        }
        if let CelValue::Record(record) = &decoded {
            decoded = record.get("at").cloned().expect("the member written");
        }
        let five = CelValue::Duration(CelDuration::from_total_nanos(5_000_000_000).expect("a duration"));
        assert!(decoded == if read { five } else { CelValue::String("5s".into()) }, "{form:?}");

        let mut texts = Vec::new();
        let Ok(()) = walk_text_leaves::<std::convert::Infallible>(
            &value,
            &schema,
            &mut |slot, text, _| {
                texts.push((text.to_string(), slot.get("x-telo-type").is_some()));
                Ok(())
            },
            None,
        );
        assert_eq!(texts, if read { vec![("5s".to_string(), true), ("acme://a".to_string(), true)] } else { vec![] }, "{form:?}");

        let mut settled = 0;
        map_members_slots(&value, &cel_value_of(&value), &schema, &mut |_, _, held, _| {
            settled += 1;
            held.clone()
        });
        assert_eq!(settled, usize::from(read), "{form:?}");
    });
}

#[test]
fn a_union_is_decided_through_a_chain() {
    each_chain(|form, links| {
        // Past one reference each, an `allOf` member and a branch are what the value is held to.
        let followed = !matches!(form, ChainForm::Bare | ChainForm::Property | ChainForm::Items);
        let fits = |union: &Value, schema: &Value, value: Value| fitting_union_branches(union, &value, schema, None).expect("a union").len();
        let union = json!({ "anyOf": [{ "$ref": "#/$defs/D0" }, { "type": "number" }] });
        let schema = chain(form, links, json!({ "type": "object", "required": ["size"] }));
        let value = |leaf: Value| if form == ChainForm::Items { json!([leaf]) } else { leaf };
        assert_eq!(fits(&union, &schema, value(json!({ "size": 1 }))), 1, "{form:?}");
        assert_eq!(fits(&union, &schema, value(json!({}))), usize::from(!followed), "{form:?}");
        // A member's literal is held to the `const` its own chain ends at, one every branch refuses.
        let member = json!({ "anyOf": [{ "type": "object", "properties": { "size": { "$ref": "#/$defs/D0" } } }] });
        let schema = chain(form, links, json!({ "const": 1 }));
        assert_eq!(fits(&member, &schema, json!({ "size": 1 })), 1, "{form:?}");
        assert_eq!(fits(&member, &schema, json!({ "size": 2 })), usize::from(!followed || form == ChainForm::AnyOf), "{form:?}");
    });
}

#[test]
fn a_value_is_validated_against_every_link_of_a_chain() {
    each_chain(|form, links| {
        let schema = chain(form, links, json!({ "type": "object", "properties": { "size": { "type": "number" } } }));
        let (levels, reached) = levels(form, links);
        let mut validation = SchemaValidation::new(SchemaValidationConfiguration::Analysis);
        let compiled = validation.compile(&schema).expect("the schema compiles");
        let errors = |leaf: Value| -> Vec<(String, String, String)> {
            let answer = compiled.validate(&cel_value_of(&json!({ "v": form.nested(levels, leaf) }))).expect("the validation finishes");
            assert_eq!(answer.valid, answer.errors.is_empty());
            answer.errors.into_iter().map(|error| (error.instance_path, error.schema_path, error.message)).collect()
        };
        let at = format!("/v{}", if form == ChainForm::Items { "/0" } else { "/next" }.repeat(levels));
        let record = |at: &str, schema: &str, message: &str| (at.to_string(), schema.to_string(), message.to_string());
        assert!(errors(json!(if form == ChainForm::Items && !reached { json!([]) } else { json!({}) })).is_empty(), "{form:?}");

        // The last definition holds no reference, so it is judged in place, named by the reference to
        // it; a bare link is no schema of its own.
        let last = format!("#/$defs/D{}", if form == ChainForm::Bare { 0 } else { links });

        // A wrong member is the last link's one error, each union above it adding its own.
        let member = errors(json!({ "size": "x" }));
        let union = [record(&at, "#/anyOf/1/type", "must be string"), record(&at, "#/anyOf", "must match a schema in anyOf")];
        let mut expected = Vec::new();
        if reached {
            expected.push(record(&format!("{at}/size"), &format!("{last}/properties/size/type"), "must be number"));
        } else if form == ChainForm::Items {
            expected.push(record(&at, "#/type", "must be array"));
        }
        if form == ChainForm::AnyOf {
            expected.extend((0..links).flat_map(|_| union.clone()));
        }
        assert!(member == expected, "{form:?}");

        // A value that is no object is refused by every link saying so, the first link first.
        let refused = errors(json!(5));
        let mut expected = Vec::new();
        if form == ChainForm::TypedAllOf {
            expected.extend((0..links).map(|_| record(&at, "#/type", "must be object")));
        }
        expected.push(match reached {
            true => record(&at, &format!("{last}/type"), "must be object"),
            false => record(&at, "#/type", if form == ChainForm::Items { "must be array" } else { "must be object" }),
        });
        if form == ChainForm::AnyOf {
            expected.extend((0..links).flat_map(|_| union.clone()));
        }
        assert!(refused == expected, "{form:?}");
    });
}

#[test]
fn a_value_is_validated_against_a_ring() {
    on_a_default_stack(|| {
        for types in [3, TYPES] {
            let mut validation = SchemaValidation::new(SchemaValidationConfiguration::Analysis);
            let compiled = validation.compile(&ring(types, &json!({ "type": "string" }))).expect("the schema compiles");
            let value = json!({ "v": ChainForm::Property.nested(VALUE_LEVELS, json!({ "own": 1 })) });
            let errors = compiled.validate(&cel_value_of(&value)).expect("the validation finishes").errors;
            let paths: Vec<&str> = errors.iter().map(|error| error.instance_path.as_str()).collect();
            assert_eq!(paths, [format!("/v{}/own", "/next".repeat(VALUE_LEVELS))]);
        }
    });
}

/// A default whose own members create it again never ends.
#[test]
fn a_default_recreating_itself_stops_the_validation() {
    on_a_default_stack(|| {
        let recreated = json!({ "allOf": [{ "properties": { "a": { "default": {} } } }, { "properties": { "a": { "$ref": "#" } } }] });
        let mut validation = SchemaValidation::new(SchemaValidationConfiguration::Primary);
        let compiled = validation.compile(&recreated).expect("the schema compiles");
        let error = compiled.validate(&cel_value_of(&json!({}))).err().expect("it does not finish");
        assert!(matches!(ValidationUnfinished::of(&error), ValidationUnfinished::EngineDepth), "{error}");
    });
}

/// What stands at the end of the chains a placeholder is built through, and its placeholder.
fn demanded() -> (Value, CelValue) {
    let size = json!({ "type": "integer", "minimum": 7 });
    (json!({ "type": "object", "required": ["size"], "properties": { "size": size } }), literal(&json!({ "size": 7 })))
}

/// A written value as a placeholder holds one.
fn literal(value: &Value) -> CelValue {
    decode_plain_literal(value, &json!({}))
}

/// What stands in for a value of more parts than one placeholder is built of.
fn too_large() -> CelValue {
    cel_placeholder_for_schema(&json!({ "type": "string", "minLength": 1e300 }), None, None)
}

/// Whether both print alike: a value not known equals no other.
fn alike(one: &CelValue, other: &CelValue) -> bool {
    format!("{one:?}") == format!("{other:?}")
}

/// `value` nested `levels` deep, by a member or in a list.
fn nested(value: CelValue, levels: usize, in_a_list: bool) -> CelValue {
    (0..levels).fold(value, |value, _| match in_a_list {
        true => CelValue::List(vec![value].into()),
        false => CelValue::Record(CelRecord::from_iter([("next", value)])),
    })
}

#[test]
fn a_placeholder_is_built_through_a_chain() {
    on_a_default_stack(|| {
        let (last, value) = demanded();
        for form in CHAIN_FORMS {
            for links in [3, BUILT_LINKS, LINKS] {
                let schema = demanding(&chain(form, links, last.clone()));
                let built = cel_placeholder_for_schema(&schema["properties"]["v"], Some(&schema), None);
                // A reference itself is no part of what is built.
                if links == LINKS && form != ChainForm::Bare {
                    assert!(alike(&built, &too_large()), "{form:?}");
                    continue;
                }
                let levels = if form.in_place() { 0 } else { links };
                assert!(built == nested(value.clone(), levels, form == ChainForm::Items), "{form:?} {links}");
            }
        }
    });
}

#[test]
fn a_default_is_judged_against_the_end_of_a_chain() {
    on_a_default_stack(|| {
        for form in CHAIN_FORMS {
            for links in [3, BUILT_LINKS] {
                let schema = chain(form, links, demanded().0);
                let (levels, reached) = levels(form, links);
                let stands_in = |leaf: Value| {
                    let default = form.nested(levels, leaf);
                    let slot = json!({ "anyOf": [{ "$ref": "#/$defs/D0" }], "default": default });
                    cel_placeholder_for_schema(&slot, Some(&schema), None) == literal(&default)
                };
                let empty = if form == ChainForm::Items { json!([]) } else { json!({}) };
                let (fitting, refused) = if reached { (json!({ "size": 7 }), json!({ "size": 1 })) } else { (empty, json!(5)) };
                assert_eq!([stands_in(fitting), stands_in(refused)], [true, false], "{form:?} {links}");
            }
        }
    });
}

/// Two branches naming one definition, 64 definitions deep, the last naming the first again or not.
#[test]
fn a_default_is_judged_by_a_definition_named_twice_once() {
    on_a_default_stack(|| {
        for last in [json!({ "type": "integer" }), json!({ "type": "integer", "allOf": [{ "$ref": "#/$defs/D0" }] })] {
            let definitions: Value = diamond("anyOf", 64, last)["$defs"].clone();
            let slot = json!({ "type": "object", "properties": { "a": { "$ref": "#/$defs/D0" } }, "default": { "a": "x" }, "$defs": definitions });
            assert!(cel_placeholder_for_schema(&slot, None, None) == literal(&json!({})));
        }
    });
}

/// Shapes chained by bare references, through a member and by `extends`, and closing on themselves.
#[test]
fn named_shapes_are_read_and_stood_in_for_through_any_chain() {
    on_a_default_stack(|| {
        let (last, value) = demanded();
        let chained = |form, links| demanding(&chain(form, links, last.clone()));
        let extended = {
            let mut schema = chain(ChainForm::Bare, LINKS, last.clone());
            for at in 0..LINKS {
                schema["$defs"][format!("D{at}")] = json!({});
            }
            schema
        };
        let cases = [
            (chained(ChainForm::Bare, LINKS), false, value.clone()),
            (chained(ChainForm::Property, BUILT_LINKS), false, nested(value.clone(), BUILT_LINKS, false)),
            (chained(ChainForm::Property, LINKS), false, too_large()),
            (extended, true, value.clone()),
            (demanding(&ring(TYPES, &json!({ "type": "string" }))), false, nested(CelValue::Null, TYPES, false)),
        ];
        for (schema, extending, expected) in cases {
            let (root, shapes) = as_shapes(&schema);
            let registry = DefinitionRegistry::new();
            let reader = NamedShapeReader::new(&registry, Vec::new(), library_of(&shapes, extending));
            let external = |id: &str| match reader.answer(id) {
                ShapeAnswer::Present(classes) => Some(&classes[0].schema),
                _ => None,
            };
            let built = cel_placeholder_for_schema(&root["properties"]["v"], Some(&root), Some(&external));
            assert!(alike(&built, &expected));
            let edges = reader.edges(&root);
            let named = shapes.values().filter(|shape| shape.to_string().contains("$ref")).count();
            assert_eq!(reader.reach(&edges).len(), 1 + named);
            assert_eq!(reader.stand_ins([edges.as_slice()]).len(), shapes.len());
            assert_eq!(reader.folded_from("telo:acme/D0").len(), if extending { shapes.len() } else { 1 });
        }
    });
}

/// The names of the members leading from the root to `last` at the end of a chain.
fn names_to(form: ChainForm, links: usize, last: &str) -> Vec<String> {
    let through = if form == ChainForm::Property { links } else { 0 };
    std::iter::once("v").chain(std::iter::repeat_n("next", through)).chain([last]).map(str::to_string).collect()
}

#[test]
fn a_pointer_names_a_member_at_the_end_of_a_chain() {
    each_chain(|form, links| {
        let last = json!({ "properties": { "tools": { "type": "object" } } });
        let schema = chain(form, links, last.clone());
        let shapes = NamedShapes::of_modules(std::iter::empty());
        let reach = KindPointerReach { root: SchemaPlace::root_of(&schema, None), slot_schemas: &|_| None, shapes: &shapes };
        let targets = pointer_targets(&names_to(form, links, "tools"), &reach, false).expect("every reference is read");
        let targets: Vec<&Value> = targets.iter().map(|target| target.node).collect();
        // A rule's pointer enters a list by any name, an annotation's by none.
        assert!(targets == vec![&last["properties"]["tools"]; usize::from(form != ChainForm::Items)], "{form:?}");

        let root = Place::root_of(&schema, None);
        let pointer = |last: &str| format!("/{}", names_to(form, links, last).join("/"));
        let reaches = |last: &str| rule_pointer_reaches(root, &pointer(last), None, &shapes);
        let absent = if form == ChainForm::Items { Reach::Ok } else { Reach::Absent };
        assert_eq!((reaches("tools"), reaches("nothing")), (Reach::Ok, absent), "{form:?}");
        let refused = |last: &str| rule_collection_problem(root, &pointer(last), &shapes).is_some();
        assert_eq!((refused("tools"), refused("nothing")), (false, form != ChainForm::Items), "{form:?}");
    });
}

#[test]
fn a_contract_is_read_at_the_end_of_a_chain() {
    each_chain(|form, links| {
        let last = json!({ "properties": { "key": { "type": "string", "x-telo-idempotent-input": true } } });
        let schema = chain(form, links, last);
        let contract = json!({ "$ref": "#/$defs/D0", "$defs": schema["$defs"] });
        let marked: Vec<String> = idempotent_inputs_of(&contract, None).into_iter().map(|input| input.member).collect();
        // A union's branch is not what the contract is.
        let read = form.in_place() && form != ChainForm::AnyOf;
        assert_eq!(marked, vec!["key"; usize::from(read)], "{form:?}");
        let declares = |name: &str| contract_declares_member(Place::root_of(&contract, None), name, &NamedShapes::of_modules(std::iter::empty()));
        assert_eq!((declares("key"), declares("nothing")), (Some(form.in_place()), Some(false)), "{form:?}");
    });
}

#[test]
fn a_slot_at_the_end_of_a_chain_is_judged() {
    each_chain(|form, links| {
        let slot = json!({ "x-telo-ref": { "kind": "Acme.Store", "use": "call", "passes": { "shape": "1/nothing" } } });
        let schema = chain(form, links, json!({ "properties": { "store": slot } }));
        let reading = PassesReading {
            module: None,
            shapes: &NamedShapes::of_modules(std::iter::empty()),
            kind_schemas: &|_, _| None,
            input_type: None,
            slot_input_type: &|_| None,
            quote_kind: &|kind| kind.to_string(),
        };
        let paths: Vec<String> = passes_problems(&schema, "'Chain'", &reading).into_iter().map(|problem| problem.path).collect();
        let link = match form {
            ChainForm::Bare => "",
            ChainForm::Property => ".properties.next",
            ChainForm::Items => ".items",
            ChainForm::AnyOf => ".anyOf[0]",
            ChainForm::AllOf | ChainForm::TypedAllOf => ".allOf[0]",
        };
        assert!(paths == [format!("schema.properties.v{}.properties.store.x-telo-ref.passes.shape", link.repeat(links))], "{form:?}");

        let (levels, reached) = levels(form, links);
        let value = json!({ "v": form.nested(levels, json!({ "store": { "kind": "Acme.Store", "name": "one" } })) });
        let at = if form == ChainForm::Items { "[0]" } else { ".next" };
        assert_eq!(refused_slots_of(&schema, &value), vec![format!("v{}.store", at.repeat(levels)); usize::from(reached)], "{form:?}");
    });
}

#[test]
fn a_union_is_told_apart_through_a_chain() {
    each_chain(|form, links| {
        let tagged = |tag: &str| json!({ "type": "object", "required": ["kind"], "properties": { "kind": { "const": tag } } });
        let definitions = json_value_of(&chain(form, links, tagged("one"))["$defs"]);
        let read = |_: &Arc<JsonValue>, reference: &str| match &*definitions {
            JsonValue::Object(members) => members.get(reference.strip_prefix("#/$defs/")?).cloned(),
            _ => None,
        };
        let branches = [json!({ "$ref": "#/$defs/D0" }), tagged("two")].map(|branch| json_value_of(&branch));
        let union = |json_type: &str| read_union(&branches, json_type, &read, None).expect("every reference is read");
        let (object, text) = (union("object"), union("string"));
        // A union of its own admits text.
        assert_eq!((object.candidate, text.candidate), (vec![form != ChainForm::Items, true], vec![form == ChainForm::AnyOf, false]), "{form:?}");
        let (tags, selectors): (&[&str], &[&str]) = match form {
            ChainForm::Items => (&[], &[]),
            ChainForm::Property | ChainForm::AnyOf => (&[], &["/kind"]),
            _ => (&["/kind"], &[]),
        };
        assert_eq!((object.tags, object.selectors), (tags.iter().map(|tag| tag.to_string()).collect(), selectors.iter().map(|at| at.to_string()).collect()), "{form:?}");
    });
}

/// A value refused under a chain of unions is reported where its last definition refuses it, each
/// union decided on the heap: what Node reports of it.
#[test]
fn a_refused_chain_of_unions_is_judged_on_a_small_stack() {
    let schema = chain(ChainForm::AnyOf, 300, json!({ "type": "object", "properties": { "size": { "type": "integer" } } }));
    let value = cel_value_of(&json!({ "v": { "size": "text" } }));
    let judged = std::thread::Builder::new().stack_size(256 << 10).spawn(move || validate_against_schema(&value, &schema));
    let issues = judged.expect("the thread starts").join().expect("the judge returns").expect("the validation finishes");
    let issues: Vec<_> = issues.into_iter().map(|issue| (issue.path, issue.message)).collect();
    assert_eq!(issues, [("v.size".to_string(), "/v/size must be integer".to_string())]);
}

/// The levels a resource of the applications below nests its value through a chain of members or
/// items, which leaves the chain unread past them.
const NESTED: usize = 90;

/// The whole analysis of an application whose one resource holds a wrong value at the end of the
/// chain, or as deep as it nests along one read through members or items: Node's answer where the
/// chain is 200 links long.
fn the_analysis_judges(form: ChainForm, across_shapes: bool) {
    on_a_default_stack(move || {
        let schema = chain(form, LINKS, json!({ "type": "object", "properties": { "size": { "type": "integer" } } }));
        let (levels, leaf, path, says) = match form {
            ChainForm::Property => (NESTED, json!(5), ".next".repeat(NESTED), format!("{} must be object", "/next".repeat(NESTED))),
            ChainForm::Items => (NESTED, json!(5), "[0]".repeat(NESTED), format!("{} must be array", "/0".repeat(NESTED))),
            _ => (0, json!({ "size": "text" }), ".size".to_string(), "/size must be integer".to_string()),
        };
        let found = findings_of(application_of(&schema, across_shapes, &json!({ "v": form.nested(levels, leaf) })));
        assert!(found == [no_controller(), ("SCHEMA_VIOLATION".into(), format!("v{path}"), format!("Deep.Chain/one: /v{says}"))], "{form:?}: {found:?}");
    });
}

/// What every application here is told of its kind.
fn no_controller() -> (String, String, String) {
    let message = "Telo.Definition/Chain: has no controller, no inherited controller and no 'provide:'";
    ("KIND_IMPLEMENTATION_MISSING".into(), String::new(), message.into())
}

// One test a chain, so that they run beside each other.

#[test]
fn the_analysis_follows_bare_references() {
    the_analysis_judges(ChainForm::Bare, false);
}

#[test]
fn the_analysis_follows_all_of_members() {
    the_analysis_judges(ChainForm::AllOf, false);
}

#[test]
fn the_analysis_follows_all_of_members_beside_a_type() {
    the_analysis_judges(ChainForm::TypedAllOf, false);
}

#[test]
fn the_analysis_follows_members() {
    the_analysis_judges(ChainForm::Property, false);
}

#[test]
fn the_analysis_follows_items() {
    the_analysis_judges(ChainForm::Items, false);
}

#[test]
fn the_analysis_follows_bare_references_across_shapes() {
    the_analysis_judges(ChainForm::Bare, true);
}

#[test]
fn the_analysis_follows_members_across_shapes() {
    the_analysis_judges(ChainForm::Property, true);
}

/// A value the chain of unions takes: one it refuses has every union's branches validated on their
/// own, whose time grows with the square of the links.
#[test]
fn the_analysis_follows_union_branches() {
    on_a_default_stack(|| {
        let schema = chain(ChainForm::AnyOf, LINKS, json!({ "type": "object", "properties": { "size": { "type": "integer" } } }));
        assert_eq!(findings_of(application_of(&schema, false, &json!({ "v": { "size": 5 } }))), [no_controller()]);
    });
}

#[test]
fn the_analysis_follows_a_ring() {
    on_a_default_stack(|| {
        let value = json!({ "v": ChainForm::Property.nested(NESTED, json!({ "own": 1 })) });
        let (path, at) = (".next".repeat(NESTED), "/next".repeat(NESTED));
        let wrong = ("SCHEMA_VIOLATION".into(), format!("v{path}.own"), format!("Deep.Chain/one: /v{at}/own must be string"));
        assert_eq!(findings_of(application_of(&ring(TYPES, &json!({ "type": "string" })), false, &value)), [no_controller(), wrong]);
    });
}
