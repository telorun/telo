//! An environment's field-map and schema declarations: the type each declares, as
//! listed; the schema reports, by name; the schema resolver option and the environment's
//! named types behind a resolver's answer; every refusal with its class; and what a check
//! reads at each of two nodes meeting the same types past the union expansion limit.
//!
//! No Node test file is the twin of this one — `json-schema-type.test.ts` and
//! `environment.test.ts` check expressions in every case, and arrive with the checker.
//! Every expected value is the Node build's answer, executed: `@telorun/cel 0.118.0 at
//! 63c81d00`, and at `@telorun/cel 0.150.0 at ecfb7984d` where two nodes meet past the limit;
//! the two tests of a read that names no node expect the answer both engines give since, where
//! that build named a node. What is this crate's own: the variant of `CelRegistrationError` each
//! refusal is, the Rust spelling of Node's error class.

mod schema_support;

use std::sync::Arc;

use schema_support::{described, json, recursive_line, unjudged_line};
use telorun_cel::{
    CelEnvironment, CelEnvironmentOptions, CelRegistrationError, CheckOptions, FieldDeclaration, JsonSchemaDocument, JsonValue,
    NamespaceFunctionDeclaration, NamespaceOptions, NominalTypeDefinition, SchemaTypeAnswer, SchemaTypeResolver,
    TypeDeclaration,
};
use telorun_cel_value::PropertyMap;

fn schema(text: &str) -> TypeDeclaration {
    TypeDeclaration::Schema(JsonSchemaDocument { node: json(text), root: None })
}

/// `(name, every report line)` per registration, as `schemaReports` lists them.
fn reports(environment: &CelEnvironment) -> Vec<(String, Vec<String>)> {
    environment
        .schema_reports()
        .iter()
        .map(|report| {
            let lines = report.unjudged.iter().map(unjudged_line).chain(report.recursive.iter().map(recursive_line));
            (report.name.clone(), lines.collect())
        })
        .collect()
}

/// `(name, the type written out, its listed name, constant, description)`.
fn listed(environment: &CelEnvironment, names: &[&str]) -> Vec<(String, String, String, bool, Option<String>)> {
    environment
        .definitions()
        .variables
        .into_iter()
        .filter(|variable| names.contains(&variable.name.as_str()))
        .map(|variable| {
            (variable.name, described(&variable.ty), variable.type_name, variable.constant, variable.description)
        })
        .collect()
}

fn entry(name: &str, written: &str, listed: &str, constant: bool, description: Option<&str>) -> (String, String, String, bool, Option<String>) {
    (name.into(), written.into(), listed.into(), constant, description.map(Into::into))
}

fn lines(name: &str, reported: &[&str]) -> (String, Vec<String>) {
    (name.into(), reported.iter().map(|line| line.to_string()).collect())
}

fn class(error: &CelRegistrationError) -> &'static str {
    match error {
        CelRegistrationError::Expression(_) => "CelTypeExpressionError",
        CelRegistrationError::UnknownName(_) => "CelUnknownTypeNameError",
        CelRegistrationError::Registration(_) => "CelTypeRegistrationError",
        CelRegistrationError::Engine(_) => "CelEngineError",
        CelRegistrationError::Namespace(_) => "CelNamespaceError",
    }
}

fn refusal(answer: Result<(), CelRegistrationError>) -> (&'static str, String) {
    let error = answer.expect_err("refused");
    (class(&error), error.to_string())
}

/// A named type for a node carrying `brand`, with `args` as its type arguments.
fn branded() -> SchemaTypeResolver {
    Arc::new(|document: &JsonSchemaDocument| {
        let JsonValue::Object(entries) = &*document.node else { return None };
        let Some(JsonValue::String(brand)) = entries.get("brand").map(|value| &**value) else { return None };
        let args = match entries.get("args").map(|value| &**value) {
            Some(JsonValue::Array(items)) => items
                .iter()
                .map(|item| match &**item {
                    JsonValue::String(text) => text.clone(),
                    _ => panic!("a type argument is text"),
                })
                .collect(),
            _ => Vec::new(),
        };
        Some(SchemaTypeAnswer::Named { name: brand.clone(), args })
    })
}

fn named(name: &str, base: &str, parameters: &[&str]) -> NominalTypeDefinition {
    NominalTypeDefinition {
        name: name.into(),
        base: base.into(),
        parameters: parameters.iter().map(|parameter| parameter.to_string()).collect(),
        ..Default::default()
    }
}

fn with_named_types(options: CelEnvironmentOptions) -> CelEnvironment {
    let mut environment = CelEnvironment::new(options);
    environment.register_type(named("Money", "int", &[])).expect("registers");
    environment.register_type(named("Pair", "list<A>", &["A", "B"])).expect("registers");
    environment
}

#[test]
fn declares_a_schema_and_lists_what_it_could_not_judge_by_name() {
    let mut environment = CelEnvironment::default();
    assert_eq!(environment.schema_reports(), []);
    environment.register_variable("zeta", schema(r#"{"properties":{"a":{"unevaluatedProperties":{}}}}"#), None).expect("registers");
    environment.register_variable("\u{e9}", schema(r##"{"$ref":"#"}"##), None).expect("registers");
    environment.register_variable("Alpha", schema(r#"{"type":"string"}"#), None).expect("registers");
    environment
        .register_constant(
            "beta",
            schema(r##"{"properties":{"x":{"$ref":"#/$defs/S"}},"$defs":{"S":{"type":"strng"}}}"##),
            Some("a constant".into()),
        )
        .expect("registers");
    environment
        .register_variable(
            "doc",
            TypeDeclaration::Schema(JsonSchemaDocument {
                node: json(r##"{"$ref":"#/$defs/S"}"##),
                root: Some(json(r#"{"$defs":{"S":{"type":"integer","unevaluatedProperties":{}}}}"#)),
            }),
            None,
        )
        .expect("registers");
    environment.register_variable("plain", "int", None).expect("registers");
    assert_eq!(
        reports(&environment),
        [
            lines("beta", &["shape-not-read pointer=/$defs/S keywords=type"]),
            lines("doc", &["keyword-not-read pointer=/$defs/S keywords=unevaluatedProperties"]),
            lines("zeta", &["keyword-not-read pointer=/properties/a keywords=unevaluatedProperties"]),
            lines("\u{e9}", &["recursive pointer= reference=#"]),
        ]
    );
    assert_eq!(
        listed(&environment, &["zeta", "\u{e9}", "Alpha", "beta", "doc", "plain"]),
        [
            entry("Alpha", "string", "string", false, None),
            entry("beta", "{x: dyn}", "map", true, Some("a constant")),
            entry("doc", "int", "int", false, None),
            entry("plain", "int", "int", false, None),
            entry("zeta", "{a: dyn}", "map", false, None),
            entry("\u{e9}", "dyn", "dyn", false, None),
        ]
    );
}

#[test]
fn replaces_a_report_with_its_registration_and_a_clone_diverges() {
    let mut environment = CelEnvironment::default();
    environment.register_variable("v", schema(r#"{"unevaluatedProperties":{}}"#), None).expect("registers");
    let mut child = environment.clone();
    child.register_variable("w", schema(r#"{"unevaluatedProperties":{}}"#), None).expect("registers");
    environment.register_variable("v", schema(r#"{"type":"string"}"#), None).expect("registers");
    assert_eq!(reports(&environment), []);
    assert_eq!(
        reports(&child),
        [lines("v", &["keyword-not-read pointer= keywords=unevaluatedProperties"]), lines("w", &["keyword-not-read pointer= keywords=unevaluatedProperties"])]
    );
}

#[test]
fn reports_a_namespaced_result_schema_under_its_qualified_name() {
    let mut environment = CelEnvironment::default();
    environment.register_variable("zeta", schema(r#"{"unevaluatedProperties":{}}"#), None).expect("registers");
    environment.register_variable("Alpha", schema(r#"{"unevaluatedProperties":{}}"#), None).expect("registers");
    let result = |text: &str| JsonSchemaDocument { node: json(text), root: None };
    environment
        .register_namespace(
            "Ns",
            vec![
                NamespaceFunctionDeclaration::withheld("item", result(r#"{"type":"object","properties":{"a":{"unevaluatedProperties":{}}}}"#)),
                NamespaceFunctionDeclaration::withheld("plain", result(r#"{"type":"string"}"#)),
            ],
            NamespaceOptions::default(),
        )
        .expect("registers");
    assert_eq!(environment.check("Ns.item().a").type_name, "dyn");
    assert_eq!(
        reports(&environment),
        [
            lines("Alpha", &["keyword-not-read pointer= keywords=unevaluatedProperties"]),
            lines("Ns.item", &["keyword-not-read pointer=/properties/a keywords=unevaluatedProperties"]),
            lines("zeta", &["keyword-not-read pointer= keywords=unevaluatedProperties"]),
        ]
    );
}

fn fields(entries: Vec<(&str, FieldDeclaration)>) -> PropertyMap<FieldDeclaration> {
    entries.into_iter().collect()
}

#[test]
fn declares_a_field_map_and_refuses_one_it_cannot_read() {
    let mut environment = CelEnvironment::default();
    environment.register_type(named("Money", "int", &[])).expect("registers");
    let row = fields(vec![
        ("b", "Money".into()),
        ("10", "list<int>".into()),
        ("a", FieldDeclaration::Fields(fields(vec![("y", "string".into())]))),
    ]);
    environment.register_variable("row", row, None).expect("registers");
    assert_eq!(listed(&environment, &["row"]), [entry("row", "{10: list<int>, b: Money, a: {y: string}}", "map", false, None)]);
    assert_eq!(environment.schema_reports(), []);

    // `(field map, the class and text Node throws)`.
    let node_refused = [
        (fields(vec![("a", "Nope".into())]), "CelUnknownTypeNameError", "no type is registered under the name \"Nope\""),
        (
            fields(vec![("a", FieldDeclaration::Fields(fields(vec![("b", "map<int".into())])))]),
            "CelTypeExpressionError",
            "\"map<int\" has no closing '>' for its type arguments",
        ),
        (fields(vec![("a", "Money<int>".into())]), "CelTypeRegistrationError", "Money takes 0 type arguments"),
    ];
    for (map, class, message) in node_refused {
        let answer = environment.register_variable("refused", map, None);
        assert_eq!(refusal(answer), (class, message.to_string()));
        assert!(!environment.has_variable("refused"));
    }
}

#[test]
fn types_a_named_node_by_the_environment_s_own_types() {
    let mut environment =
        with_named_types(CelEnvironmentOptions { resolve_schema_type: Some(branded()), ..Default::default() });
    environment
        .register_variable(
            "m",
            schema(
                r#"{"properties":{"price":{"brand":"Money","type":"integer"},"pair":{"brand":"Pair","args":["string","Money"]},"plain":{"brand":"Pair"},"other":{"brand":"Nope","type":"string"}}}"#,
            ),
            None,
        )
        .expect("registers");
    assert_eq!(
        listed(&environment, &["m"]),
        [entry("m", "{price: Money, pair: Pair<string, Money>, plain: Pair<A, B>, other: string}", "map", false, None)]
    );
    assert_eq!(reports(&environment), [lines("m", &["named-type-unregistered pointer=/properties/other keywords= type=Nope"])]);

    // `(schema, the class and text Node throws)`.
    const NODE_REFUSED: [(&str, &str, &str); 5] = [
        (r#"{"brand":"Pair","args":["int"]}"#, "CelTypeRegistrationError", "Pair takes 2 type arguments"),
        (r#"{"brand":"Pair","args":["int","list<"]}"#, "CelTypeExpressionError", "\"list<\" names no type at offset 5"),
        (
            r#"{"brand":"Pair","args":["Nope","int"]}"#,
            "CelUnknownTypeNameError",
            "no type is registered under the name \"Nope\"",
        ),
        (r#"{"brand":"Nope","args":["list<"]}"#, "CelTypeExpressionError", "\"list<\" names no type at offset 5"),
        (r#"{"brand":"Money","args":["int"]}"#, "CelTypeRegistrationError", "Money takes 0 type arguments"),
    ];
    for (text, class, message) in NODE_REFUSED {
        assert_eq!(refusal(environment.register_variable("v", schema(text), None)), (class, message.to_string()), "{text}");
        assert!(!environment.has_variable("v"));
    }
}

#[test]
fn reads_a_schema_with_no_resolver_by_its_structure_and_a_clone_takes_the_resolver_it_is_given() {
    let mut bare = with_named_types(CelEnvironmentOptions::default());
    bare.register_variable("v", schema(r#"{"brand":"Money","type":"integer"}"#), None).expect("registers");
    assert_eq!(listed(&bare, &["v"]), [entry("v", "int", "int", false, None)]);
    assert_eq!(bare.schema_reports(), []);

    let parent = with_named_types(CelEnvironmentOptions { resolve_schema_type: Some(branded()), ..Default::default() });
    let declines: SchemaTypeResolver = Arc::new(|_: &JsonSchemaDocument| None);
    let mut child = parent
        .clone_with_options(CelEnvironmentOptions { resolve_schema_type: Some(declines), ..parent.options().clone() });
    child.register_variable("v", schema(r#"{"brand":"Money","type":"integer"}"#), None).expect("registers");
    assert_eq!(listed(&child, &["v"]), [entry("v", "int", "int", false, None)]);
    let mut same = parent.clone();
    same.register_variable("v", schema(r#"{"brand":"Money","type":"integer"}"#), None).expect("registers");
    assert_eq!(listed(&same, &["v"]), [entry("v", "Money", "Money", false, None)]);
    assert_eq!(same.options(), parent.options());
    assert_ne!(child.options(), parent.options());
}

/// Reading a list by a member's name is refused without reading its element, so it names no
/// node; by an index it reads the element, and names it.
#[test]
fn names_only_a_node_it_read_where_a_list_is_read_by_a_member_s_name() {
    let list = r#"{"type":"array","items":{"type":"string"}}"#;
    let mut environment = CelEnvironment::new(CelEnvironmentOptions { enable_optional_types: true, ..Default::default() });
    let text = format!(r#"{{"properties":{{"l":{list},"u":{{"anyOf":[{list},{{"properties":{{"a":{{"type":"integer"}}}}}}]}}}}}}"#);
    environment.register_variable("x", schema(&text), None).expect("registers");
    environment.register_variable("a.b", schema(list), None).expect("registers");
    let cases: [(&str, &[Option<&str>], &[Option<&str>]); 4] = [
        ("x.u.a", &[None, Some("/properties/u/anyOf/1/properties/a")], &[Some("/properties/u/anyOf/0")]),
        ("x.?l.a + 1", &[None], &[Some("/properties/l"), None]),
        ("a.b.c", &[None], &[Some("")]),
        ("x.l['a']", &[Some("/properties/l/items")], &[None]),
    ];
    for (source, located, judged) in cases {
        let checked = environment.check_with(source, CheckOptions { schema_nodes: true, ..Default::default() }).expect("it checks");
        let origins = checked.result_origins.expect("the origins");
        assert_eq!(origins.iter().map(|origin| origin.schema_node.as_ref().map(|node| &*node.pointer)).collect::<Vec<_>>(), located, "{source}");
        let nodes = checked.diagnostics.iter().map(|diagnostic| diagnostic.schema_node.as_ref().map(|node| &*node.pointer));
        assert_eq!(nodes.collect::<Vec<_>>(), judged, "{source}");
    }
}

/// A part of the one normal form stands on every source it was met from, so a member two parts of
/// the composition type is read from neither's node alone.
#[test]
fn names_no_node_for_a_member_of_pattern_parts_a_record_met_with_a_map_was_grouped_into() {
    let text = concat!(
        r#"{"allOf":[{"patternProperties":{"^a":{"type":"integer"}},"additionalProperties":{"type":"string"}},"#,
        r#"{"patternProperties":{"^b":{"type":"integer"}}},{"additionalProperties":{"type":"integer"}}]}"#
    );
    let mut environment = CelEnvironment::new(CelEnvironmentOptions::default());
    environment.register_variable("x", schema(text), None).expect("registers");
    let options = || CheckOptions { schema_nodes: true, ..Default::default() };
    let read = environment.check_with("x.b1", options()).expect("it checks");
    assert!(read.diagnostics.is_empty());
    let origins = read.result_origins.expect("the origins");
    assert_eq!(origins.iter().map(|origin| origin.schema_node.as_ref().map(|node| &*node.pointer)).collect::<Vec<_>>(), [None]);
    let refused = environment.check_with("x.b1 + 'a'", options()).expect("it checks");
    let nodes = refused.diagnostics.iter().map(|diagnostic| diagnostic.schema_node.as_ref().map(|node| &*node.pointer));
    assert_eq!(nodes.collect::<Vec<_>>(), [None]);

    // Grouping moves a part: each member stands on the sources it was met from, not on whatever
    // the record held where the grouped entry now is.
    let text = concat!(
        r#"{"allOf":[{"patternProperties":{"^c":{}}},"#,
        r#"{"patternProperties":{"^c":{"type":"integer"},"^b":{}},"additionalProperties":{"type":"string"}},"#,
        r#"{"additionalProperties":{"type":"integer"}}]}"#
    );
    environment.register_variable("y", schema(text), None).expect("registers");
    for (source, pointer) in [("y.b1", Some("/allOf/2/additionalProperties")), ("y.c1", None)] {
        let origins = environment.check_with(source, options()).expect("it checks").result_origins.expect("the origins");
        assert_eq!(origins.iter().map(|origin| origin.schema_node.as_ref().map(|node| &*node.pointer)).collect::<Vec<_>>(), [pointer], "{source}");
    }
}

/// A node meeting two unions of nine shapes and a null, which pass the union expansion limit, and
/// a shape: it stands as the join of them all, `map<string, string>|null`.
const PAST_THE_LIMIT: &str = r##"{"allOf":[{"$ref":"#/$defs/u"},{"$ref":"#/$defs/v"},{"$ref":"#/$defs/w"}]}"##;

fn holding_two_sites(keyword: &str, sites: &str) -> CelEnvironment {
    let union = |name: &str| {
        let shapes: Vec<String> =
            (0..9).map(|at| format!(r#"{{"properties":{{"a":{{"type":"string"}},"{name}{at}":{{"type":"string"}}}}}}"#)).collect();
        format!(r#""{name}":{{"anyOf":[{},{{"type":"null"}}]}}"#, shapes.join(","))
    };
    let mut environment = CelEnvironment::new(CelEnvironmentOptions::default());
    let text = format!(
        r#"{{"$defs":{{{},{},"w":{{"properties":{{"a":{{"type":"string"}}}}}}}},"{keyword}":{sites}}}"#,
        union("u"),
        union("v")
    );
    environment.register_variable("x", schema(&text), None).expect("registers");
    environment
}

#[test]
fn locates_each_of_two_nodes_joining_the_same_types_past_the_limit_at_its_own_node() {
    let environment = holding_two_sites("properties", &format!(r#"{{"p":{PAST_THE_LIMIT},"q":{PAST_THE_LIMIT}}}"#));
    for (source, pointer) in [("x.p != null ? x.p : {}", "/properties/p"), ("x.q != null ? x.q : {}", "/properties/q")] {
        let checked = environment.check_with(source, CheckOptions { schema_nodes: true, ..Default::default() }).expect("it checks");
        let origins = checked.result_origins.expect("the origins");
        let read = origins.iter().map(|origin| (origin.type_name.as_str(), origin.schema_node.as_ref().map(|node| node.pointer.as_str())));
        assert_eq!(read.collect::<Vec<_>>(), [("map<string, string>", Some(pointer)), ("map", None)], "{source}");
    }
}

/// Two unions of nine shapes met past the limit stand as the map their eighteen members join as. A
/// union its value was joined from is one operand of eighteen, so no node gave the value; a
/// container handed in whole keeps the nodes its members were read from, each listed.
#[test]
fn names_no_node_for_a_union_beneath_the_container_a_join_past_the_limit_built() {
    let nine = |name: &str, held: &str, last: &str| {
        let shape = |at: usize| format!(r#"{{"properties":{{"{name}{at}":{}}}}}"#, if at == 8 { last } else { held });
        let shapes: Vec<String> = (0..9).map(shape).collect();
        format!(r#"{{"anyOf":[{}]}}"#, shapes.join(","))
    };
    let either = r#"{"type":["string","integer"]}"#;
    let list = |types: &str| format!(r#"{{"type":"array","items":{{"type":[{types}]}}}}"#);
    let (narrow, wide) = (list(r#""string","integer""#), list(r#""string","integer","boolean""#));
    // The last of the eighteen is the one the join answers where all hold one type.
    let cases = [
        ("a map's value", either, either, "x.l.a + 1", None),
        ("an element of a list the join built", &*narrow, &*wide, "x.l.a[0] + 1", None),
        ("an element of a list handed in whole", &*narrow, &*narrow, "x.l.a[0] + 1", Some("/properties/l/allOf/1/anyOf/8/properties/b8/items")),
    ];
    for (place, held, last, source, pointer) in cases {
        let mut environment = CelEnvironment::new(CelEnvironmentOptions::default());
        let text = format!(r#"{{"properties":{{"l":{{"allOf":[{},{}]}}}}}}"#, nine("a", held, held), nine("b", held, last));
        environment.register_variable("x", schema(&text), None).expect("registers");
        let options = CheckOptions { schema_nodes: true, schema_dependencies: true, ..Default::default() };
        let checked = environment.check_with(source, options).expect("it checks");
        let [refused] = &checked.diagnostics[..] else { panic!("{place}: one refusal") };
        assert_eq!((refused.code.as_str(), refused.schema_node.as_ref().map(|node| &*node.pointer)), ("CEL_TYPE_ERROR", pointer), "{place}");
        let listed = checked.schema_dependencies.expect("the nodes read");
        assert!(pointer.is_none_or(|pointer| listed.iter().any(|node| &*node.pointer == pointer)), "{place}");
    }
}

/// A branch a union drops as equal to another is read whole, after it: two branches joining the
/// same types past the limit are two types, however the join is answered.
#[test]
fn reads_a_dropped_branch_joining_the_same_types_past_the_limit_whole() {
    let environment = holding_two_sites("anyOf", &format!("[{PAST_THE_LIMIT},{PAST_THE_LIMIT}]"));
    let checked = environment.check_with("x", CheckOptions { schema_dependencies: true, ..Default::default() }).expect("it checks");
    let read = checked.schema_dependencies.expect("the nodes read");
    let branches: Vec<&str> = read.iter().map(|node| node.pointer.as_str()).filter(|pointer| pointer.starts_with("/anyOf")).collect();
    assert_eq!(
        branches,
        [
            "/anyOf/0",
            "/anyOf/0/allOf/0",
            "/anyOf/0/allOf/1",
            "/anyOf/0/allOf/2",
            "/anyOf/1",
            "/anyOf/1/allOf/0",
            "/anyOf/1/allOf/1",
            "/anyOf/1/allOf/2"
        ]
    );
}
