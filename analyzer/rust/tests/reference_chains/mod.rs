//! Schemas whose references form a chain, a ring or a diamond, and manifests declaring them, for
//! this crate's unit tests and its runners. No Node twin: Node's walks still recurse per reference.

use std::collections::HashMap;

use indexmap::IndexMap;
use serde_json::{json, Map, Value};
use telo_analyzer::alias_resolver::AliasResolver;
use telo_analyzer::configured_named_shapes::LibraryNamedShapes;
use telo_analyzer::definition_reference_reach::DefinitionReferenceReach;
use telo_analyzer::definition_registry::DefinitionRegistry;
use telo_analyzer::kind_declaration::kind_declaration_of;
use telo_analyzer::loaded_kind_scope::LoadedKindScope;
use telo_analyzer::loaded_types::{ImportEdge, LoadedFile, LoadedModule};
use telo_analyzer::named_shape_extends::NamedShapeDeclaration;
use telo_analyzer::named_shape_reader::NamedShapeReader;
use telo_analyzer::reexport_selection::{library_reexports, LibraryReexports};
use telo_analyzer::types::{LoadError, ManifestSource, ReadManifest};
use telo_analyzer::validate_reference_forms::validate_instance_reference_forms;
use telo_analyzer::{analyze, load_graph, ManifestLoader};

/// How each definition of a chain names the next.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ChainForm {
    Bare,
    AllOf,
    TypedAllOf,
    Property,
    Items,
    AnyOf,
}

pub const CHAIN_FORMS: [ChainForm; 6] =
    [ChainForm::Bare, ChainForm::AllOf, ChainForm::TypedAllOf, ChainForm::Property, ChainForm::Items, ChainForm::AnyOf];

impl ChainForm {
    fn link(self, next: Value) -> Value {
        match self {
            ChainForm::Bare => next,
            ChainForm::AllOf => json!({ "allOf": [next] }),
            ChainForm::TypedAllOf => json!({ "type": "object", "allOf": [next] }),
            ChainForm::Property => json!({ "type": "object", "properties": { "next": next } }),
            ChainForm::Items => json!({ "type": "array", "items": next }),
            ChainForm::AnyOf => json!({ "anyOf": [next, { "type": "string" }] }),
        }
    }

    /// Whether every definition of the chain applies to the value its first one does.
    pub fn in_place(self) -> bool {
        !matches!(self, ChainForm::Property | ChainForm::Items)
    }

    /// A value nested `levels` deep through the form's own descent, `leaf` at the bottom.
    pub fn nested(self, levels: usize, leaf: Value) -> Value {
        (0..levels).fold(leaf, |value, _| if self == ChainForm::Items { json!([value]) } else { json!({ "next": value }) })
    }
}

fn reference(definition: usize) -> Value {
    json!({ "$ref": format!("#/$defs/D{definition}") })
}

fn entered(definitions: Map<String, Value>) -> Value {
    json!({ "type": "object", "properties": { "v": reference(0) }, "$defs": definitions })
}

/// A schema whose property `v` names the first of `links` definitions each naming the next, the
/// last being `last`.
pub fn chain(form: ChainForm, links: usize, last: Value) -> Value {
    let mut definitions: Map<String, Value> = (0..links).map(|i| (format!("D{i}"), form.link(reference(i + 1)))).collect();
    definitions.insert(format!("D{links}"), last);
    entered(definitions)
}

/// A schema whose property `v` names the first of `types` object types, each holding the next at
/// `next` — the last, the first — and `own` at `own`.
pub fn ring(types: usize, own: &Value) -> Value {
    entered(
        (0..types)
            .map(|i| (format!("D{i}"), json!({ "type": "object", "properties": { "next": reference((i + 1) % types), "own": own } })))
            .collect(),
    )
}

/// A schema whose property `v` names the first of `levels` definitions, two members of the
/// `keyword` of each naming the next, the last being `last`: 2^`levels` ways to it, all of one value.
pub fn diamond(keyword: &str, levels: usize, last: Value) -> Value {
    let mut definitions: Map<String, Value> =
        (0..levels).map(|i| (format!("D{i}"), json!({ keyword: [reference(i + 1), reference(i + 1)] }))).collect();
    definitions.insert(format!("D{levels}"), last);
    entered(definitions)
}

/// [`diamond`] of two definitions a level, each declaring the member `own` for itself and naming both
/// of the next, the last two being `last`.
pub fn lattice(keyword: &str, levels: usize, last: Value) -> Value {
    let level = |i: usize| json!({ keyword: [reference(2 * i + 2), reference(2 * i + 3)], "properties": { "own": { "type": "string" } } });
    let mut definitions: Map<String, Value> = (0..2 * levels).map(|at| (format!("D{at}"), level(at / 2))).collect();
    definitions.extend([2 * levels, 2 * levels + 1].map(|at| (format!("D{at}"), last.clone())));
    entered(definitions)
}

/// `schema`, one of the schemas above, with each definition requiring what it holds of the next: a
/// value of the first is as deep as the chain is long.
pub fn demanding(schema: &Value) -> Value {
    let mut schema = schema.clone();
    for definition in schema["$defs"].as_object_mut().into_iter().flatten().map(|(_, definition)| definition) {
        if definition["properties"].get("next").is_some() {
            definition["required"] = json!(["next"]);
        } else if definition.get("items").is_some() {
            definition["minItems"] = json!(1);
        }
    }
    schema
}

/// The shapes of [`as_shapes`] as a library declares them, each extending the next where `extending`.
pub fn library_of(shapes: &HashMap<String, Value>, extending: bool) -> LibraryNamedShapes {
    let declared = (0..shapes.len()).map(|at| NamedShapeDeclaration {
        module: "acme".into(),
        name: format!("D{at}"),
        schema: shapes[&format!("telo:acme/D{at}")].clone(),
        extends: extending.then(|| json!(format!("D{}", at + 1))),
    });
    LibraryNamedShapes { shapes: declared.collect(), expansion_ids: Default::default(), choice_identity_modules: Default::default() }
}

/// `node` with each reference to a definition naming a shape instead.
pub fn across(node: &Value) -> Value {
    serde_json::from_str(&node.to_string().replace("#/$defs/", "telo:acme/")).expect("a schema")
}

/// `schema`, one of the schemas above, with each of its definitions a named shape of its own.
pub fn as_shapes(schema: &Value) -> (Value, HashMap<String, Value>) {
    let definitions = schema["$defs"].as_object().expect("the definitions");
    let root = json!({ "type": "object", "properties": across(&schema["properties"]) });
    (root, definitions.iter().map(|(name, definition)| (format!("telo:acme/{name}"), across(definition))).collect())
}

/// What a library re-exports from `Dep`, whose one kind is `Store`, its own one kind reaching the
/// definitions of `schema` as shapes the library declares.
pub fn reexports_of(schema: &Value) -> LibraryReexports {
    let (root, shapes) = as_shapes(schema);
    let written = |schema: &Value| -> Value { serde_json::from_str(&schema.to_string().replace("telo:acme/", "telo://Self/")).expect("a schema") };
    let module = |source: &str, documents: Vec<Value>| {
        let owner = LoadedFile {
            source: source.to_string(),
            requested_url: source.to_string(),
            text: String::new(),
            manifests: documents.into_iter().map(Some).collect(),
            ast_documents: Vec::new(),
            positions: Vec::new(),
            parse_errors: Vec::new(),
            migrations: Default::default(),
        };
        (source.to_string(), LoadedModule { owner, partials: Vec::new() })
    };
    let mut documents = vec![
        json!({ "kind": "Telo.Library", "metadata": { "name": "Acme" }, "imports": { "Dep": { "source": "/dep", "reexport": true } } }),
        json!({ "kind": "Telo.Definition", "metadata": { "name": "Kind" }, "schema": written(&root) }),
    ];
    documents.extend(shapes.iter().map(|(id, shape)| {
        json!({ "kind": "Telo.JsonSchema", "metadata": { "name": id["telo:acme/".len()..] }, "schema": written(shape) })
    }));
    let store = json!({ "kind": "Telo.Definition", "metadata": { "name": "Store" }, "schema": {} });
    let modules = IndexMap::from([
        module("/acme", documents),
        module("/dep", vec![json!({ "kind": "Telo.Library", "metadata": { "name": "Dep" } }), store]),
    ]);
    let edge = ImportEdge { target_source: "/dep".into(), target_ref: "/dep".into(), target_module: "Dep".into() };
    let import_edges = IndexMap::from([("/acme".to_string(), IndexMap::from([("Dep".to_string(), edge)]))]);
    let scope = LoadedKindScope { modules: &modules, import_edges: &import_edges, scoped_import_edges: None, module_identities: None };
    library_reexports(scope, &modules["/acme"])
}

/// An application declaring the kind `Chain` with `schema` — each of its definitions a named shape
/// of its own where `across_shapes` — and one resource of it holding `value`.
pub fn application_of(schema: &Value, across_shapes: bool, value: &Value) -> String {
    let (own, shapes) = if across_shapes { as_shapes(schema) } else { (schema.clone(), HashMap::new()) };
    let mut documents = vec![
        json!({ "kind": "Telo.Application", "metadata": { "name": "Deep" } }),
        json!({ "kind": "Telo.Definition", "metadata": { "name": "Chain" }, "extends": "Telo.Provider", "schema": own }),
    ];
    documents.extend((0..shapes.len()).map(|at| {
        let name = format!("D{at}");
        json!({ "kind": "Telo.JsonSchema", "metadata": { "name": name }, "schema": shapes[&format!("telo:acme/{name}")] })
    }));
    let mut resource = json!({ "kind": "Deep.Chain", "metadata": { "name": "one" } });
    resource.as_object_mut().expect("a resource").extend(value.as_object().expect("the fields").clone());
    documents.push(resource);
    documents.iter().map(|document| document.to_string().replace("telo:acme/", "telo://Self/")).collect::<Vec<_>>().join("\n---\n")
}

/// Each slot of a resource of a kind with `schema`, holding `value`, at which the check of reference
/// forms refuses the legacy form of a reference to an `Acme.Store`.
pub fn refused_slots_of(schema: &Value, value: &Value) -> Vec<String> {
    let kind = |name: &str, schema: &Value| json!({ "kind": "Telo.Definition", "metadata": { "name": name }, "extends": "Telo.Provider", "schema": schema });
    let (chain, store) = (kind("Chain", schema), kind("Store", &json!({ "type": "object" })));
    let mut registry = DefinitionRegistry::new();
    registry.register(kind_declaration_of(&chain).expect("a kind").declared_in(Some("Deep"), None));
    registry.register(kind_declaration_of(&store).expect("a kind").declared_in(Some("Acme"), None));
    let (aliases, aliases_by_module) = (AliasResolver::default(), IndexMap::new());
    let shapes = NamedShapeReader::new(&registry, Vec::new(), library_of(&HashMap::new(), false));
    let reach = DefinitionReferenceReach::new(&registry, &aliases, &aliases_by_module, &shapes);
    let mut resource = json!({ "kind": "Deep.Chain", "metadata": { "name": "one" } });
    resource.as_object_mut().expect("a resource").extend(value.as_object().expect("the fields").clone());
    let forms = validate_instance_reference_forms(&[resource], &registry, &aliases, &aliases_by_module, &reach);
    assert!(forms.unread.is_empty());
    forms.findings.into_iter().filter_map(|finding| Some(finding.site?.path)).collect()
}

/// The one file of an application.
struct Entry(String);

impl ManifestSource for Entry {
    fn supports(&self, _: &str) -> bool {
        true
    }

    fn read(&self, path: &str) -> Result<ReadManifest, LoadError> {
        match path {
            "/app/telo.yaml" => Ok(ReadManifest { text: self.0.clone(), source: path.to_string() }),
            _ => Err(LoadError::Failed(format!("{path}: not found"))),
        }
    }
}

/// What the whole analysis of `application` finds: each diagnostic's code, path and message.
pub fn findings_of(application: String) -> Vec<(String, String, String)> {
    let loader = ManifestLoader::new(vec![Box::new(Entry(application))]);
    let graph = load_graph(&loader, "/app/telo.yaml").expect("the application loads");
    analyze(&graph)
        .into_iter()
        .map(|found| (found.code.unwrap_or_default(), found.data.and_then(|data| data.path).unwrap_or_default(), found.message))
        .collect()
}

/// Runs `work` on a thread of the default 2 MiB stack, whatever `RUST_MIN_STACK` says.
pub fn on_a_default_stack(work: impl FnOnce() + Send + 'static) {
    each_on_a_default_stack([work]);
}

/// Runs each of `works` beside the others, each on a thread of its own as [`on_a_default_stack`].
pub fn each_on_a_default_stack<W: FnOnce() + Send + 'static>(works: impl IntoIterator<Item = W>) {
    let start = |work| std::thread::Builder::new().stack_size(2 << 20).spawn(work).expect("the thread starts");
    let threads: Vec<_> = works.into_iter().map(start).collect();
    threads.into_iter().for_each(|thread| thread.join().expect("the work ran to its end"));
}
