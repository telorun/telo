//! `x-telo-known-values: { keysOf, description? }` — a literal written at an annotated node must
//! be one of the member names of the map `keysOf` reaches, an RFC 6901 pointer from the root of
//! the declaration holding the annotation: the resource for a node of its kind's schema (a named
//! shape that schema reaches included), the callee for a node of an input contract, crossing
//! reference slots on the way. A PARTIAL twin of `../../nodejs/src/known-values.ts`, worded as
//! it is: a literal naming no member is `VALUE_UNKNOWN` at the literal, a computed value is never
//! refused, and the strict half is [`known_values_annotation_problem`]; the editor's query
//! (`knownValuesAt`) has no reader here.
//!
//! Read over a sound subset, never reporting outside it: the entry module's top-level
//! declarations, nothing when a choice or a repeat is written in the module; a declaration's
//! own fields through the value/schema walk (`value_schema_walk`), and its calls
//! (`derived_slots`) against the callee's input contract (`invocation_contract`); a pointer
//! crossing an inline declaration or a `!ref` to one of the module's own top-level
//! declarations. Anything the walk cannot decide — several union branches admitting a value, a
//! kind inheriting its schema by merge, a reference to an imported instance, a default this
//! reading cannot be sure of — checks nothing. The pass reporting the strict half is
//! `annotation_declarations`.

use std::borrow::Cow;
use std::cell::RefCell;
use std::collections::HashMap;

use indexmap::IndexMap;
use serde_json::Value;
use telo_templating::{is_tagged_sentinel, ref_sentinel_source};

use crate::module_identity::module_identity_of;
use crate::alias_resolver::AliasResolver;
use crate::definition_registration::truthy;
use crate::definition_registry::DefinitionRegistry;
use crate::derived_slots::{slot_call_sites, step_call_sites};
use crate::graph_registration::RegisteredGraph;
use crate::inline_imports::IMPORT;
use crate::invocation_contract::{input_contract, InputContract};
use crate::kind_declaration::{is_kind_document, Definition, DEFINITION_KIND};
use crate::kind_spelling::printed_kind_in;
use crate::loaded_types::LoadedGraph;
use crate::module_alias_scope::definition_in_scope;
use crate::named_shape_reading::{holds_expansion, NamedShapes};
use crate::ref_sentinel_target::ref_sentinel_target;
use crate::ref_slot::ref_slot_kinds;
use crate::requires_block::object_keys;
use crate::system_kinds::is_module_document;
use crate::types::{kind_of, name_of, AnalysisDiagnostic, DiagnosticData, DiagnosticResource};
use crate::schema_pattern::schema_pattern;
use crate::value_schema_walk::{
    follow_reference, member_places, read_position, render_value_path, walk_value_schema, PathSegment,
    SchemaPlace, ValueSchemaReader,
};

/// The annotation.
pub const KNOWN_VALUES: &str = "x-telo-known-values";

/// A literal naming no member of its node's known values.
pub const VALUE_UNKNOWN: &str = "VALUE_UNKNOWN";

/// A well-formed annotation: each pointer's segments, and `keysOf` as written.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KnownValues {
    pub keys_of: Vec<String>,
    pub pointer: String,
    pub description: Option<Vec<String>>,
}

const ANNOTATION_KEYS: [&str; 2] = ["keysOf", "description"];

/// A non-empty pointer's segments, read as Node's `pointerSegments` reads one: a string starting
/// with `/`, each segment's `~1` then `~0` unescaped.
pub fn pointer_segments(raw: &Value) -> Option<Vec<String>> {
    let rest = raw.as_str()?.strip_prefix('/')?;
    Some(rest.split('/').map(|segment| segment.replace("~1", "/").replace("~0", "~")).collect())
}

/// The annotation as written on a node, or `None` when it is malformed.
pub fn read_known_values(raw: &Value) -> Option<KnownValues> {
    let entries = raw.as_object()?;
    if entries.keys().any(|key| !ANNOTATION_KEYS.contains(&key.as_str())) {
        return None;
    }
    let keys_of = pointer_segments(entries.get("keysOf")?)?;
    let pointer = entries["keysOf"].as_str()?.to_string();
    let description = match entries.get("description") {
        None => None,
        Some(description) => Some(pointer_segments(description)?),
    };
    Some(KnownValues { keys_of, pointer, description })
}

/// The sentence `VALUE_UNKNOWN` carries.
pub fn value_unknown_message(literal: &str, names: &[String]) -> String {
    let quoted = serde_json::to_string(literal).unwrap_or_default();
    if names.is_empty() {
        format!("{quoted} is not a known value: the map it is checked against declares no names.")
    } else {
        format!("{quoted} is not one of {}.", names.join(", "))
    }
}

/// A kind's effective schema, where it is its own: a definition's or an abstract's own schema —
/// a `base:` child's included — and none for a synthesized kind and a merge-form child, whose
/// schema folds its parent's.
pub fn effective_schema_of<'r, 'g: 'r>(definition: &'r Definition<'g>) -> Option<SchemaPlace<'r>> {
    if definition.specializes_a_kind() && !truthy(definition.document().get("base")) {
        return None;
    }
    let schema = definition.schema().filter(|schema| schema.is_object())?;
    Some(SchemaPlace::root_of(schema, definition.module()))
}

/// A declaration a pointer is read from, and the top-level declaration it is written in.
#[derive(Debug, Clone, Copy)]
struct Declaration<'g> {
    value: &'g Value,
    holder: &'g Value,
}

/// What reading the entry module's values needs.
struct Scope<'r, 'g> {
    registry: &'r DefinitionRegistry<'g>,
    aliases: &'r AliasResolver,
    aliases_by_module: &'r IndexMap<String, AliasResolver>,
    module: Option<&'g str>,
    /// The module's top-level declarations by name; `None` where one name is declared twice.
    declarations: HashMap<&'g str, Option<&'g Value>>,
    shapes: NamedShapes<'g>,
    /// Whether each schema walked so far declares the annotation anywhere it reaches.
    declaring: RefCell<HashMap<*const Value, bool>>,
}

impl<'r, 'g: 'r> Scope<'r, 'g> {
    fn definition(&self, kind: &str) -> Option<&'r Definition<'g>> {
        definition_in_scope(self.registry, kind, self.module, self.aliases, self.aliases_by_module)
    }

    /// Whether `place`'s schema writes the annotation anywhere it reaches, named shapes and
    /// shared fragments followed — asked before a value is walked, since almost no schema does.
    fn declares_known_values(&self, place: &SchemaPlace<'r>) -> bool {
        let key: *const Value = &*place.node;
        if let Some(known) = self.declaring.borrow().get(&key) {
            return *known;
        }
        let mut seen = std::collections::HashSet::new();
        let found = writes_known_values(&place.node, place.module, &self.shapes, &mut seen);
        self.declaring.borrow_mut().insert(key, found);
        found
    }

    fn schema_of(&self, declaration: &Value) -> Option<SchemaPlace<'r>> {
        effective_schema_of(self.definition(kind_of(declaration)?)?)
    }

    /// The declaration a reference slot's value names: an inline declaration, or a `!ref` to
    /// one of the module's top-level declarations that no declaration nested in `holder` may
    /// shadow.
    fn target(&self, written: &'g Value, holder: &'g Value) -> Option<Declaration<'g>> {
        if ref_sentinel_source(written).is_some() {
            let target = ref_sentinel_target(written).filter(|target| target.indexes.is_empty())?;
            match target.alias.as_deref() {
                None | Some("Self") => {}
                Some(alias) if Some(alias) == self.module => {}
                Some(_) => return None,
            }
            if declares_nested(holder, &target.name, true) {
                return None;
            }
            let found = (*self.declarations.get(target.name.as_str())?)?;
            return Some(Declaration { value: found, holder: found });
        }
        if is_tagged_sentinel(written) || !written.get("kind").is_some_and(Value::is_string) {
            return None;
        }
        Some(Declaration { value: written, holder })
    }

    /// The member names of the map `keys_of` reaches from `root`, in `Object.keys` order;
    /// `None` where the pointer cannot be followed, or reaches no map written out.
    fn names_at(&self, root: Declaration<'g>, keys_of: &[String]) -> Option<Vec<String>> {
        let mut places = vec![self.schema_of(root.value)?];
        let mut value: Cow<'g, Value> = Cow::Borrowed(root.value);
        let mut holder = root.holder;
        for (index, token) in keys_of.iter().enumerate() {
            if is_tagged_sentinel(&value) {
                return None;
            }
            let reading = read_position(&places, &value, &self.shapes);
            if reading.opaque || !reading.slots.is_empty() {
                return None;
            }
            let (member, typing) = match &value {
                Cow::Borrowed(Value::Object(members)) => {
                    let (typing, opaque) = member_places(&reading.nodes, token);
                    if opaque {
                        return None;
                    }
                    match members.get(token) {
                        Some(member) => (Cow::Borrowed(member), typing),
                        None => (Cow::Owned(member_default(&reading.nodes, token)?), typing),
                    }
                }
                Cow::Owned(Value::Object(members)) => {
                    let (typing, opaque) = member_places(&reading.nodes, token);
                    if opaque {
                        return None;
                    }
                    match members.get(token) {
                        Some(member) => (Cow::Owned(member.clone()), typing),
                        None => (Cow::Owned(member_default(&reading.nodes, token)?), typing),
                    }
                }
                _ => return None,
            };
            let at_member = read_position(&typing, &member, &self.shapes);
            if at_member.slots.is_empty() {
                value = member;
                places = typing;
                continue;
            }
            // A pointer ending at a reference slot names the reference, not a map.
            if index + 1 == keys_of.len() {
                return None;
            }
            let Cow::Borrowed(written) = member else { return None };
            let target = self.target(written, holder)?;
            places = vec![self.schema_of(target.value)?];
            value = Cow::Borrowed(target.value);
            holder = target.holder;
        }
        if is_tagged_sentinel(&value) {
            return None;
        }
        let reading = read_position(&places, &value, &self.shapes);
        if !reading.slots.is_empty() {
            return None;
        }
        let members = value.as_object()?;
        // A node this reading cannot see may hold the place's slot, or a default adding a member;
        // a declared default of a member left out adds it, as the fill does.
        if reading.opaque || reading.nodes.iter().any(|place| fills_a_member(&place.node, members)) {
            return None;
        }
        Some(object_keys(members).into_iter().map(str::to_string).collect())
    }
}

/// Whether the defaults `node` declares may add a member `members` leaves out: a `properties`
/// entry's own `default:`, or an `if` or a `dependencies` schema whose defaults may apply.
fn fills_a_member(node: &Value, members: &serde_json::Map<String, Value>) -> bool {
    node.get("if").is_some()
        || node.get("dependencies").is_some()
        || node
            .get("properties")
            .and_then(Value::as_object)
            .is_some_and(|properties| properties.iter().any(|(key, member)| member.get("default").is_some() && !members.contains_key(key)))
}

/// The `default:` an absent member `token` of an object the `nodes` reach is filled with — the
/// one default rule's `properties` position: an entry's own, on no node beneath a union —
/// `None` where none is declared, two disagree, or an `if` may fill one first.
fn member_default(nodes: &[SchemaPlace], token: &str) -> Option<Value> {
    let mut found: Option<&Value> = None;
    for place in nodes.iter().filter(|place| !place.beneath_union) {
        if place.node.get("if").is_some() {
            return None;
        }
        let Some(default) = place.node.get("properties").and_then(|properties| properties.get(token)).and_then(|member| member.get("default"))
        else {
            continue;
        };
        match found {
            None => found = Some(default),
            Some(earlier) if earlier == default => {}
            Some(_) => return None,
        }
    }
    found.cloned()
}

fn writes_known_values(node: &Value, module: Option<&str>, shapes: &NamedShapes, seen: &mut std::collections::HashSet<*const Value>) -> bool {
    match node {
        Value::Object(map) => {
            if !seen.insert(node as *const Value) {
                return false;
            }
            if map.contains_key(KNOWN_VALUES) {
                return true;
            }
            let named = map
                .get("$ref")
                .and_then(Value::as_str)
                .filter(|reference| !reference.starts_with('#'))
                .and_then(|reference| shapes.reference(reference, module));
            named.is_some_and(|(target, _)| writes_known_values(target, module, shapes, seen))
                || map.values().any(|child| writes_known_values(child, module, shapes, seen))
        }
        Value::Array(items) => items.iter().any(|item| writes_known_values(item, module, shapes, seen)),
        _ => false,
    }
}

/// Whether a declaration named `name` is written beneath `value`'s top level.
pub(crate) fn declares_nested(value: &Value, name: &str, top: bool) -> bool {
    match value {
        Value::Object(map) => {
            let named = !top
                && map.get("kind").is_some_and(Value::is_string)
                && map.get("metadata").and_then(|metadata| metadata.get("name")).and_then(Value::as_str) == Some(name);
            named || map.values().any(|child| declares_nested(child, name, false))
        }
        Value::Array(items) => items.iter().any(|child| declares_nested(child, name, false)),
        _ => false,
    }
}

/// A literal at an annotated node, and why it is refused.
struct Refusal {
    path: Vec<PathSegment>,
    message: String,
}

/// Judges each literal the walk meets against its node's known values.
struct LiteralReader<'a, 'r, 'g> {
    scope: &'a Scope<'r, 'g>,
    /// The declaration the node's pointer is read from.
    root: Declaration<'g>,
    /// Where the walked value sits in the declaration written at the top level.
    prefix: &'a [PathSegment],
    refused: &'a mut Vec<Refusal>,
}

impl<'r, 'g: 'r> ValueSchemaReader<'r, 'g> for LiteralReader<'_, 'r, 'g> {
    fn node(&mut self, value: &'g Value, path: &[PathSegment], place: &SchemaPlace<'r>) {
        let Some(literal) = value.as_str() else { return };
        let Some(known) = place.node.get(KNOWN_VALUES).and_then(read_known_values) else { return };
        let Some(names) = self.scope.names_at(self.root, &known.keys_of) else { return };
        if names.iter().any(|name| name == literal) {
            return;
        }
        let full: Vec<PathSegment> = self.prefix.iter().chain(path).cloned().collect();
        if !self.refused.iter().any(|refusal| refusal.path == full) {
            self.refused.push(Refusal { path: full, message: value_unknown_message(literal, &names) });
        }
    }

    fn reference_slot(&mut self, _: &'g Value, _: &[PathSegment], _: &SchemaPlace<'r>) {}
}

/// `VALUE_UNKNOWN` for every literal of the entry module's top-level declarations naming no
/// member of its node's known values: at the declaration's own fields, and at each argument
/// map it writes for a call.
pub fn value_unknown_findings(graph: &LoadedGraph, registered: &RegisteredGraph) -> Vec<AnalysisDiagnostic> {
    let entry = graph.entry();
    let documents: Vec<(&Value, &str)> = entry
        .files()
        .flat_map(|file| file.written_documents().map(move |document| (document, file.source.as_str())))
        .collect();
    if documents.iter().any(|(document, _)| holds_expansion(document)) {
        return Vec::new();
    }
    let instances: Vec<(&Value, &str)> = documents
        .into_iter()
        .filter(|(document, _)| {
            kind_of(document).is_some_and(|kind| !is_module_document(kind) && kind != IMPORT) && !is_kind_document(document)
        })
        .collect();
    let mut declarations: HashMap<&str, Option<&Value>> = HashMap::new();
    for (document, _) in &instances {
        if let Some(name) = name_of(document) {
            declarations.entry(name).and_modify(|seen| *seen = None).or_insert(Some(*document));
        }
    }
    let registration = &registered.registration;
    let scope = Scope {
        registry: &registration.registry,
        aliases: &registration.aliases,
        aliases_by_module: &registration.aliases_by_module,
        module: module_identity_of(graph, &graph.root_source),
        declarations,
        shapes: NamedShapes::new(graph),
        declaring: RefCell::new(HashMap::new()),
    };
    let mut diagnostics = Vec::new();
    for (document, source) in instances {
        let (Some(kind), Some(name)) = (kind_of(document), name_of(document)) else { continue };
        let Some(definition) = scope.definition(kind).filter(|definition| definition.kind() == DEFINITION_KIND) else { continue };
        let Some(place) = effective_schema_of(definition) else { continue };
        let label = format!("{}/{name}: ", printed_kind_in(kind, scope.module));
        let mut refused = Vec::new();
        let own = Declaration { value: document, holder: document };
        if scope.declares_known_values(&place) {
            let mut reader = LiteralReader { scope: &scope, root: own, prefix: &[], refused: &mut refused };
            walk_value_schema(document, std::slice::from_ref(&place), &mut Vec::new(), true, &scope.shapes, &mut reader);
        }
        let schema: &Value = &place.node;
        let calls = slot_call_sites(document, schema).into_iter().chain(step_call_sites(document, schema));
        for call in calls {
            let Some(callee) = scope.target(call.invoke, document) else { continue };
            let Some(callee_definition) = kind_of(callee.value).and_then(|kind| scope.definition(kind)) else { continue };
            if callee_definition.kind() != DEFINITION_KIND {
                continue;
            }
            let InputContract::Declared(contract) =
                input_contract(callee.value, callee_definition, scope.registry, scope.module, &scope.shapes)
            else {
                continue;
            };
            if !scope.declares_known_values(&contract) {
                continue;
            }
            let mut reader = LiteralReader { scope: &scope, root: callee, prefix: &call.inputs_path, refused: &mut refused };
            walk_value_schema(call.values, &[contract], &mut Vec::new(), false, &scope.shapes, &mut reader);
        }
        diagnostics.extend(refused.into_iter().map(|refusal| {
            AnalysisDiagnostic::error(
                VALUE_UNKNOWN,
                format!("{label}{}", refusal.message),
                DiagnosticData {
                    resource: Some(DiagnosticResource { kind: kind.to_string(), name: name.to_string() }),
                    file_path: Some(source.to_string()),
                    path: Some(render_value_path(&refusal.path)),
                    ..Default::default()
                },
            )
        }));
    }
    diagnostics
}

/// How a pointer of an annotation is followed through a kind's schema: from the kind's effective
/// schema, across each reference slot into what the kinds it names, and those assignable to them,
/// declare.
pub struct KindPointerReach<'a, 's> {
    pub root: SchemaPlace<'s>,
    /// The effective schemas of each kind a slot names and every kind assignable to it, or `None`
    /// when one is not read here.
    pub slot_schemas: &'a dyn Fn(&[String]) -> Option<Vec<SchemaPlace<'s>>>,
    pub shapes: &'a NamedShapes<'s>,
}

const ANNOTATION_SHAPE: &str =
    "The annotation is { keysOf: <JSON Pointer from the declaration's root to the map>, description?: <JSON Pointer from each member's value> }.";

/// What the pointer `segments` names in the kind's schema: every node of the property it ends at,
/// none where nothing declares one. `crosses` says whether it goes on through a reference slot into
/// what the kinds the slot names declare; `None` where this analysis cannot follow it.
pub fn pointer_targets<'s>(segments: &[String], reach: &KindPointerReach<'_, 's>, crosses: bool) -> Option<Vec<SchemaPlace<'s>>> {
    let mut current = vec![reach.root.clone()];
    for segment in segments {
        let mut next = Vec::new();
        for holder in &current {
            for alternative in alternatives_of(holder, reach.shapes)? {
                if let Some(kinds) = ref_slot_kinds(&alternative.node) {
                    if !crosses {
                        continue;
                    }
                    for schema in (reach.slot_schemas)(&kinds)? {
                        for child in alternatives_of(&schema, reach.shapes)? {
                            next.extend(members_of(&child, segment)?);
                        }
                    }
                    continue;
                }
                next.extend(members_of(&alternative, segment)?);
            }
        }
        current = next;
    }
    let mut targets = Vec::new();
    for target in &current {
        targets.extend(alternatives_of(target, reach.shapes)?);
    }
    Some(targets)
}

/// Why the annotation `raw`, written at `at`, is malformed or misplaced, or `None` when it is
/// not. `reach`, given for a kind's schema or a contract the kind declares, also holds `keysOf`
/// to the kind: a property declared on its path — crossing a reference slot into what any kind
/// the slot names, or one assignable to it, declares — that may hold a map and is no reference slot. A reference this
/// analysis cannot read, or a kind whose schema it does not hold, decides nothing.
pub fn known_values_annotation_problem(raw: &Value, at: &str, reach: Option<&KindPointerReach>) -> Option<String> {
    let Some(entries) = raw.as_object() else { return Some(format!("'{at}' must be an object. {ANNOTATION_SHAPE}")) };
    if let Some(other) = entries.keys().find(|key| !ANNOTATION_KEYS.contains(&key.as_str())) {
        return Some(format!("'{at}' declares '{other}', which it does not take. {ANNOTATION_SHAPE}"));
    }
    let Some(segments) = entries.get("keysOf").and_then(pointer_segments) else {
        return Some(format!("'{at}' has a 'keysOf' that is no JSON Pointer naming a member ('/names'). {ANNOTATION_SHAPE}"));
    };
    if entries.get("description").is_some_and(|description| pointer_segments(description).is_none()) {
        return Some(format!("'{at}' has a 'description' that is no JSON Pointer naming a member ('/description'). {ANNOTATION_SHAPE}"));
    }
    let reach = reach?;
    let written = entries["keysOf"].as_str().unwrap_or_default();
    let targets = pointer_targets(&segments, reach, true)?;
    if targets.is_empty() {
        return Some(format!(
            "'{at}: {{ keysOf: {written} }}' names no property the declaration declares; point it at the map whose member names are the known values."
        ));
    }
    if targets.iter().any(|target| ref_slot_kinds(&target.node).is_some()) {
        return Some(format!(
            "'{at}: {{ keysOf: {written} }}' names a reference slot, not a map; point it at the map inside the declaration it references ('{written}/<field>')."
        ));
    }
    if targets.iter().all(|target| holds_no_object(&target.node)) {
        return Some(format!(
            "'{at}: {{ keysOf: {written} }}' names a property that holds no map; point it at the map whose member names are the known values."
        ));
    }
    None
}

fn holds_no_object(node: &Value) -> bool {
    match node.get("type") {
        Some(Value::String(name)) => name != "object",
        Some(Value::Array(names)) => !names.iter().any(|name| name.as_str() == Some("object")),
        _ => false,
    }
}

/// The schema nodes a property schema is, through references and every union and `allOf`
/// branch; `None` where a reference names nothing this analysis reads.
fn alternatives_of<'s>(place: &SchemaPlace<'s>, shapes: &NamedShapes<'s>) -> Option<Vec<SchemaPlace<'s>>> {
    let mut out: Vec<SchemaPlace<'s>> = Vec::new();
    let mut pending = vec![place.clone()];
    while let Some(next) = pending.pop() {
        if !next.node.is_object() || out.iter().any(|seen| std::ptr::eq(&*seen.node, &*next.node)) {
            continue;
        }
        if let Some(reference) = next.node.get("$ref").and_then(Value::as_str) {
            pending.push(follow_reference(&next, reference, shapes)?);
        }
        for key in ["oneOf", "anyOf", "allOf"] {
            let count = next.node.get(key).and_then(Value::as_array).map_or(0, Vec::len);
            for index in (0..count).rev() {
                pending.extend(next.at(&[key, &index.to_string()]));
            }
        }
        out.push(next);
    }
    Some(out)
}

/// The members `segment` names in an object schema: its `properties` entry, else every
/// matching `patternProperties` entry, else its object `additionalProperties`; `None` where a
/// pattern cannot be read.
fn members_of<'s>(alternative: &SchemaPlace<'s>, segment: &str) -> Option<Vec<SchemaPlace<'s>>> {
    let node = &alternative.node;
    if node.get("properties").and_then(Value::as_object).is_some_and(|properties| properties.contains_key(segment)) {
        return Some(alternative.at(&["properties", segment]).filter(|member| member.node.is_object()).into_iter().collect());
    }
    let mut out = Vec::new();
    let mut matched = false;
    if let Some(patterns) = node.get("patternProperties").and_then(Value::as_object) {
        for source in patterns.keys() {
            if schema_pattern(source, "u").ok()?.is_match(segment) {
                matched = true;
                out.extend(alternative.at(&["patternProperties", source]).filter(|member| member.node.is_object()));
            }
        }
    }
    if !matched {
        out.extend(alternative.at(&["additionalProperties"]).filter(|additional| additional.node.is_object()));
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap as Files;

    use crate::types::{LoadError, ManifestSource, ReadManifest};
    use crate::{analyze, load_graph, ManifestLoader};

    struct Source(Files<&'static str, &'static str>);

    impl ManifestSource for Source {
        fn supports(&self, _: &str) -> bool {
            true
        }

        fn read(&self, path: &str) -> Result<ReadManifest, LoadError> {
            let source = if self.0.contains_key(path) { path.to_string() } else { format!("{path}/telo.yaml") };
            let text = self.0.get(source.as_str()).ok_or_else(|| LoadError::Failed(format!("{path}: not found")))?;
            Ok(ReadManifest { text: text.to_string(), source })
        }
    }

    /// Every `VALUE_UNKNOWN` the analysis of `/app/telo.yaml` makes, as (path, message).
    fn refused(app: &'static str) -> Vec<(String, String)> {
        let loader = ManifestLoader::new(vec![Box::new(Source([("/app/telo.yaml", app), ("/lib/telo.yaml", LIBRARY)].into_iter().collect()))]);
        let graph = load_graph(&loader, "/app/telo.yaml").expect("graph loads");
        analyze(&graph)
            .into_iter()
            .filter(|diagnostic| diagnostic.code.as_deref() == Some(VALUE_UNKNOWN))
            .map(|diagnostic| (diagnostic.data.and_then(|data| data.path).unwrap_or_default(), diagnostic.message))
            .collect()
    }

    /// A catalog, a policy pointing across its slot into the catalog's map, and a route calling a
    /// policy through a slot with `inputs:`.
    const LIBRARY: &str = r#"kind: Telo.Library
metadata: { name: Acme }
---
kind: Telo.Definition
metadata: { name: Catalog }
extends: Telo.Provider
controllers: [pkg:npm/acme-catalog]
schema:
  type: object
  properties:
    entries: { type: object, default: { "7": {}, beta: {}, alpha: {} } }
---
kind: Telo.Definition
metadata: { name: Policy }
extends: Telo.Operation
controllers: [pkg:npm/acme-policy]
schema:
  type: object
  properties:
    catalog: { x-telo-ref: { kind: Self.Catalog, use: dependency } }
    fallback:
      type: string
      x-telo-known-values: { keysOf: /catalog/entries }
inputType:
  type: object
  properties:
    action:
      type: string
      x-telo-known-values: { keysOf: /catalog/entries }
---
kind: Telo.Definition
metadata: { name: Route }
extends: Telo.Service
controllers: [pkg:npm/acme-route]
schema:
  type: object
  properties:
    policy: { x-telo-ref: { kind: Self.Policy, use: call, inputs: /inputs } }
    inputs: { type: object }
"#;

    /// The map's default fills an absent one, names listed in `Object.keys` order; an inline
    /// callee and a `!ref` crossing both lead to it, and a computed value is never refused.
    #[test]
    fn refuses_a_literal_naming_no_member_of_the_map_its_pointer_reaches() {
        let app = r#"kind: Telo.Application
metadata: { name: App }
imports: { Acme: ../lib }
---
kind: Acme.Catalog
metadata: { name: catalog }
---
kind: Acme.Policy
metadata: { name: policy }
catalog: !ref catalog
fallback: gamma
---
kind: Acme.Route
metadata: { name: byRef }
policy: !ref policy
inputs: { action: alpha }
---
kind: Acme.Route
metadata: { name: inline }
policy:
  kind: Acme.Policy
  catalog: { kind: Acme.Catalog, entries: { read: {} } }
inputs: { action: write }
---
kind: Acme.Route
metadata: { name: computed }
policy: !ref policy
inputs: { action: !cel "'del' + 'ta'" }
"#;
        assert_eq!(
            refused(app),
            [
                ("fallback".to_string(), "Acme.Policy/policy: \"gamma\" is not one of 7, beta, alpha.".to_string()),
                ("inputs.action".to_string(), "Acme.Route/inline: \"write\" is not one of read.".to_string()),
            ]
        );
    }

    /// An empty map refuses every literal; a pointer it cannot follow — an imported instance —
    /// and a module writing a choice check nothing.
    #[test]
    fn words_an_empty_map_and_checks_nothing_it_cannot_follow() {
        let empty = r#"kind: Telo.Application
metadata: { name: App }
imports: { Acme: ../lib }
---
kind: Acme.Route
metadata: { name: route }
policy:
  kind: Acme.Policy
  catalog: { kind: Acme.Catalog, entries: {} }
inputs: { action: read }
---
kind: Acme.Route
metadata: { name: imported }
policy: { kind: Acme.Policy, catalog: !ref Acme.catalog }
inputs: { action: read }
"#;
        assert_eq!(
            refused(empty),
            [("inputs.action".to_string(), "Acme.Route/route: \"read\" is not a known value: the map it is checked against declares no names.".to_string())]
        );
        let choice = r#"kind: Telo.Application
metadata: { name: App }
imports: { Acme: ../lib }
---
kind: Acme.Route
metadata: { name: route }
policy:
  kind: Acme.Policy
  catalog: { kind: Acme.Catalog, entries: !if { if: true, then: {}, else: {} } }
inputs: { action: read }
"#;
        assert!(refused(choice).is_empty());
    }

    /// A step's argument map is judged against its target's contract like a slot's.
    #[test]
    fn judges_a_step_argument_map_against_the_target_contract() {
        let app = r#"kind: Telo.Application
metadata: { name: App }
imports: { Acme: ../lib }
---
kind: Acme.Catalog
metadata: { name: catalog }
entries: { read: {} }
---
kind: Acme.Policy
metadata: { name: policy }
catalog: !ref catalog
---
kind: Telo.Sequence
metadata: { name: main }
steps:
  - name: check
    invoke: !ref policy
    inputs: { action: raed }
"#;
        assert_eq!(refused(app), [("steps[0].inputs.action".to_string(), "Telo.Sequence/main: \"raed\" is not one of read.".to_string())]);
    }

    #[test]
    fn reads_a_well_formed_annotation_and_names_what_is_wrong_with_another() {
        let read = |text: &str| read_known_values(&serde_json::from_str(text).unwrap());
        assert_eq!(
            read(r#"{ "keysOf": "/a~1b/c~0", "description": "/description" }"#),
            Some(KnownValues {
                keys_of: vec!["a/b".into(), "c~".into()],
                pointer: "/a~1b/c~0".into(),
                description: Some(vec!["description".into()])
            })
        );
        let problem = |text: &str| known_values_annotation_problem(&serde_json::from_str(text).unwrap(), "at", None);
        let shape = ANNOTATION_SHAPE;
        assert_eq!(problem(r#"{ "keysOf": "" }"#), Some(format!("'at' has a 'keysOf' that is no JSON Pointer naming a member ('/names'). {shape}")));
        assert_eq!(
            problem(r#"{ "keysOf": "/a", "description": "d" }"#),
            Some(format!("'at' has a 'description' that is no JSON Pointer naming a member ('/description'). {shape}"))
        );
        assert_eq!(problem(r#"{ "keysOf": "/a", "values": "/b" }"#), Some(format!("'at' declares 'values', which it does not take. {shape}")));
        assert_eq!(problem(r#""/a""#), Some(format!("'at' must be an object. {shape}")));
        assert_eq!(problem(r#"{ "keysOf": "/a" }"#), None);
    }
}
