//! The schema store: the validator instance, the named shapes, the registration of kind and type
//! schemas, validation with references and compiling. A PARTIAL twin of
//! `../../nodejs/src/definition-schema-store.ts`, whole over one configuration, which the
//! registry facade delegates to: named-type registration, kind-id materialization, id lookup,
//! validation with references, the compile-error answer and the stand-in compiler. The named-shape
//! layer of a keyed run, the withheld shapes, the union plan and the carves are owed to 3e-19;
//! every answer is asked of [`StoreState::answering`] — the open layer's store, once one exists,
//! else the shared one — so a layer joins without changing a caller.
//!
//! A schema here references the manifest fragments (`telo://manifest#/$defs/…`) rather than
//! holding them hoisted, as Node's loader holds them, so a pointer `$ref`'s base needs no hoisted
//! fragment beside it: `withReachedFragmentDefs` has nothing to add.
//!
//! A kind whose effective schema this analysis does not derive (a synthesized kind along its
//! author chain, [`EffectiveSchema::NotDerived`]) is registered under its id by nothing, and a
//! verdict reaching that id answers NOT READ — never a missing reference.

use std::borrow::Cow;
use std::cell::{OnceCell, RefCell};
use std::collections::{HashMap, HashSet};
use std::rc::Rc;
use std::sync::Arc;

use indexmap::IndexMap;
use serde_json::Value;
use telorun_cel::JsonValue;
use telorun_cel_value::CelValue;

use telorun_sdk_core::{canonical_type_schema_id, parse_canonical_type_schema_id, parse_telo_type_ref};

use crate::ajv_runtime::SchemaError;
use crate::alias_resolver::AliasResolver;
use crate::definition_ancestry::EffectiveSchema;
use crate::definition_registry::DefinitionRegistry;
use crate::kind_declaration::Synthesized;
use crate::schema_at_pointer::schema_at_pointer;
use crate::schema_compat::ExternalSchemaResolver;
use crate::schema_defaults::fill_creation_defaults;
use crate::schema_error_report::{explained_format_messages, schema_issues, SchemaIssue};
use crate::schema_in_place_cycle::recurses_in_place;
use crate::schema_opaque_value::{schema_view, value_of_view_keeping_holes};
use crate::schema_tag_text::schema_with_tags_as_text;
use crate::schema_validation::{
    json_value_of, judged_schema_findings, value_depth_exceeded_error, CompiledSchema, SchemaValidation,
    SchemaValidationConfiguration,
};
use crate::stand_in_findings::StandIns;
use crate::value_depth::{nests_past_value_depth, nests_past_value_depth_beside};

/// What a validation through the store answers.
#[derive(Debug, Clone, PartialEq)]
pub enum StoreValidation<T> {
    Finished(T),
    /// The validation could not finish: the error stands for why.
    Unfinished(String),
    /// The schema reaches a kind whose schema is not derived here, synthesized as this says.
    NotRead(Synthesized),
}

/// Which defaults a validation fills into its value first — a value comparison's `defaults:`.
#[derive(Clone, Copy)]
pub enum ValueDefaults<'e, 's> {
    None,
    /// Every one the schema declares, as a resource is created; a reference out of the schema is
    /// read through `external`.
    Creation { external: Option<&'e ExternalSchemaResolver<'s>> },
}

/// Where a value holds each value validated on its own, as keys from its root.
pub type OwnValuePositions<'p> = dyn Fn() -> Vec<Vec<String>> + 'p;

/// What compiling a schema through the store answers.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CompileAnswer {
    Compiles,
    /// AJV's refusal.
    Error(String),
    /// The schema reaches a kind whose schema is not derived here, synthesized as this says.
    NotRead(Synthesized),
}

/// What looking a kind id up registers.
enum Materialized {
    /// The id names no pending kind: claimed by none, or registered already.
    NotPending,
    /// Registered now: held, or its kind declares no schema.
    Registered,
    /// Its kind's schema is not derived here.
    NotDerived(Synthesized),
}

/// The shared validator instance and what was compiled on it.
struct SchemaStore {
    validation: SchemaValidation,
    /// Per schema that compiled, by its text: the document compiled and its validator.
    compiled: HashMap<String, KeptValidator>,
}

/// A schema this store compiled: its document and the validator it compiled to.
#[derive(Clone)]
pub struct KeptValidator {
    document: Arc<JsonValue>,
    validator: Rc<CompiledSchema>,
    /// Whether the schema recurses in place, once asked.
    recurses: Rc<OnceCell<bool>>,
}

/// A schema a value is validated against, with the validator it compiled to, so that a caller
/// validating many values against one schema has it looked up once.
#[derive(Clone, Copy)]
pub struct CompiledValueSchema<'k> {
    pub schema: &'k Value,
    pub validator: &'k KeptValidator,
}

struct StoreState {
    shared: SchemaStore,
    registered_schema_ids: HashSet<String>,
    /// Every schema the shared instance holds by id, as registered.
    registered_schemas: Vec<(Arc<JsonValue>, String)>,
    /// Each named shape's schema, announced or registered, by canonical id.
    named_shapes: HashMap<String, Value>,
    /// Each kind id looked up, with whether its schema was held.
    materialized_kind_ids: HashMap<String, bool>,
    /// Each kind id looked up whose schema is not derived here.
    not_derived_kind_ids: HashMap<String, Synthesized>,
}

impl StoreState {
    /// The store answering now: the open layer's, else the shared one. No layer opens over one
    /// configuration (3e-19).
    fn answering(&mut self) -> &mut SchemaStore {
        &mut self.shared
    }
}

pub struct DefinitionSchemaStore {
    state: RefCell<StoreState>,
}

impl Default for DefinitionSchemaStore {
    fn default() -> Self {
        DefinitionSchemaStore {
            state: RefCell::new(StoreState {
                shared: SchemaStore { validation: SchemaValidation::new(SchemaValidationConfiguration::Analysis), compiled: HashMap::new() },
                registered_schema_ids: HashSet::new(),
                registered_schemas: Vec::new(),
                named_shapes: HashMap::new(),
                materialized_kind_ids: HashMap::new(),
                not_derived_kind_ids: HashMap::new(),
            }),
        }
    }
}

impl std::fmt::Debug for DefinitionSchemaStore {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let state = self.state.borrow();
        f.debug_struct("DefinitionSchemaStore").field("registered_schema_ids", &state.registered_schema_ids).finish()
    }
}

/// `shapeId`: the canonical id of the named shape a non-local `$ref` written in `module` names —
/// the id itself once canonical, an authored `telo://<authority>/<Type>` resolved through `scope`.
pub fn shape_id(reference: &str, module: Option<&str>, scope: Option<&AliasResolver>) -> Option<String> {
    if parse_canonical_type_schema_id(reference).is_some() {
        return Some(reference.to_string());
    }
    let (authority, type_name) = parse_telo_type_ref(reference)?;
    let owner = if authority == "Self" { module?.to_string() } else { scope?.declaring_module(authority, type_name)?.to_string() };
    Some(canonical_type_schema_id(&owner, type_name))
}

/// The document a schema is compiled and registered as: every tagged value its source text.
fn authored(schema: &Value) -> Arc<JsonValue> {
    json_value_of(&schema_with_tags_as_text(schema))
}

/// `addSchemaOrPlaceholder`: `schema` added under `id`, or, where the meta-schema refuses it, a
/// schema accepting anything in its place — the document now registered, or `None` when `id` was
/// held already.
fn add_schema_or_placeholder(validation: &mut SchemaValidation, schema: Arc<JsonValue>, id: &str, validate: bool) -> Option<Arc<JsonValue>> {
    if validation.holds_key(id) {
        return None;
    }
    if validation.add_json(schema.clone(), id, validate).is_ok() {
        return Some(schema);
    }
    validation.remove_schema(id);
    let placeholder = Arc::new(JsonValue::Object(Default::default()));
    validation.add_json(placeholder.clone(), id, false).expect("an empty schema registers");
    Some(placeholder)
}

impl DefinitionSchemaStore {
    /// Whether a named type or a kind schema is registered under `id`.
    pub fn is_registered_schema_id(&self, id: &str) -> bool {
        self.state.borrow().registered_schema_ids.contains(id)
    }

    /// Whether the shared instance holds a schema under `id`.
    pub fn is_shared_schema_held(&self, id: &str) -> bool {
        self.state.borrow().shared.validation.holds_key(id)
    }

    /// Registers a named type's schema under its canonical id; `false` when a kind of its module
    /// claims the id, which the caller reports — nothing is overwritten.
    pub fn register_named_type_schema(&self, defs: &DefinitionRegistry, id: &str, schema: &Value) -> bool {
        if defs.claims_schema_id(id) {
            return false;
        }
        let mut state = self.state.borrow_mut();
        if state.registered_schema_ids.contains(id) || state.shared.validation.holds_key(id) {
            return true;
        }
        let Some(held) = try_add_schema(&mut state, schema, id, false) else { return true };
        state.registered_schema_ids.insert(id.to_string());
        // The registered document supersedes the one announced.
        state.named_shapes.insert(id.to_string(), held);
        true
    }

    /// Announces a named shape's schema ahead of its registration; a shape registered already,
    /// and a kind's own id, are left alone.
    pub fn announce_named_shape(&self, defs: &DefinitionRegistry, id: &str, schema: &Value) {
        let mut state = self.state.borrow_mut();
        if defs.claims_schema_id(id) || state.registered_schema_ids.contains(id) {
            return;
        }
        state.named_shapes.insert(id.to_string(), schema.clone());
    }

    /// The shape registered at `id` — what a kind's effective schema reads, never one announced
    /// ahead of its registration.
    pub fn registered_shape_for(&self, id: &str) -> Option<Value> {
        registered_shape(&self.state.borrow(), id)
    }

    /// The announced or registered shape at `id`.
    pub fn named_shape_for(&self, id: &str) -> Option<Value> {
        self.state.borrow().named_shapes.get(id).cloned()
    }

    /// The named shape a non-local `$ref` written in `module` names — announced or registered —
    /// with the module declaring it; `scope` resolves an authored `telo://<Alias>/<Type>`.
    pub fn named_shape_at(&self, defs: &DefinitionRegistry, reference: &str, module: Option<&str>, scope: Option<&AliasResolver>) -> Option<(Value, String)> {
        let id = shape_id(reference, module, scope)?;
        let schema = self.named_shape_for(&id).or_else(|| self.schema_for_id(defs, &id))?;
        Some((schema, parse_canonical_type_schema_id(&id)?.0.to_string()))
    }

    /// The ids of the named shapes the shared registry holds.
    pub fn shared_named_shape_ids(&self, defs: &DefinitionRegistry) -> HashSet<String> {
        self.state.borrow().registered_schema_ids.iter().filter(|id| !defs.claims_schema_id(id)).cloned().collect()
    }

    /// Whether a schema is registered under `id` — a kind id registered on this lookup — or the
    /// instance resolves `id`; an error is a schema held there that does not compile.
    pub fn has_schema_id(&self, defs: &DefinitionRegistry, id: &str) -> Result<bool, String> {
        let mut state = self.state.borrow_mut();
        materialize_kind_schema(&mut state, defs, id);
        if state.registered_schema_ids.contains(id) {
            return Ok(true);
        }
        Ok(state.answering().validation.ajv_mut().get_schema(id)?.is_some())
    }

    /// The schema registered under `id`, read and never compiled — a kind id registered on this
    /// lookup — or the node a JSON Pointer fragment of it names.
    pub fn schema_for_id(&self, defs: &DefinitionRegistry, id: &str) -> Option<Value> {
        let mut state = self.state.borrow_mut();
        materialize_kind_schema(&mut state, defs, id);
        let validation = &state.answering().validation;
        let found = validation.registered_document(id).map(|document| crate::ajv_runtime::json_of(&document)).or_else(|| {
            let (base, pointer) = id.split_once('#')?;
            let document = validation.registered_document(base)?;
            pointer_node(&crate::ajv_runtime::json_of(&document), pointer)
        });
        let schema = match found {
            Some(document) if document.is_object() || document.is_array() => document,
            _ => return None,
        };
        Some(schema)
    }

    /// Whether `id` is a kind id whose schema is not derived here — registered on this lookup.
    pub fn is_not_derived_kind_id(&self, defs: &DefinitionRegistry, id: &str) -> bool {
        let mut state = self.state.borrow_mut();
        matches!(materialize_kind_schema(&mut state, defs, id), Materialized::NotDerived(_))
    }

    /// `validateWithRefs`: `data` validated against `schema` and judged, each finding worded as
    /// a sentence — none for a schema that does not compile.
    pub fn validate_with_refs(&self, defs: &DefinitionRegistry, data: &CelValue, schema: &Value, stand_ins: StandIns) -> StoreValidation<Vec<String>> {
        let validator = match self.kept_validator(defs, schema) {
            Err(why) => return StoreValidation::NotRead(why),
            Ok(None) => return StoreValidation::Finished(Vec::new()),
            Ok(Some(validator)) => validator,
        };
        match self.judged_validation(data, CompiledValueSchema { schema, validator: &validator }, stand_ins, &Vec::new, ValueDefaults::None) {
            StoreValidation::Finished((findings, data)) => StoreValidation::Finished(explained_format_messages(&findings, &data)),
            StoreValidation::Unfinished(error) => StoreValidation::Unfinished(error),
            StoreValidation::NotRead(why) => StoreValidation::NotRead(why),
        }
    }

    /// [`validate_with_refs`](Self::validate_with_refs) for the node at `keys` of `document`,
    /// read where it sits there.
    pub fn validate_at_pointer(
        &self,
        defs: &DefinitionRegistry,
        data: &CelValue,
        document: &Value,
        keys: &[&str],
        stand_ins: StandIns,
    ) -> StoreValidation<Vec<String>> {
        self.validate_with_refs(defs, data, &schema_at_pointer(document, keys), stand_ins)
    }

    /// `validateResourceConfig`: the issues of `data` against `schema`, each anchored at its
    /// path; `defaults` are filled first. `own_values` answers where each value validated on its own
    /// stands, a leaf of the depth limit; it is asked only of a value nesting past the limit.
    pub fn validate_resource_config(
        &self,
        data: &CelValue,
        schema: CompiledValueSchema<'_>,
        stand_ins: StandIns,
        own_values: &OwnValuePositions,
        defaults: ValueDefaults<'_, '_>,
    ) -> StoreValidation<Vec<SchemaIssue>> {
        match self.judged_validation(data, schema, stand_ins, own_values, defaults) {
            StoreValidation::Finished((findings, data)) => StoreValidation::Finished(schema_issues(&findings, Some(&data))),
            StoreValidation::Unfinished(error) => StoreValidation::Unfinished(error),
            StoreValidation::NotRead(why) => StoreValidation::NotRead(why),
        }
    }

    /// `data` validated against `schema` and every finding judged, beside the value they are about.
    fn judged_validation<'d>(
        &self,
        data: &'d CelValue,
        schema: CompiledValueSchema<'_>,
        stand_ins: StandIns,
        own_values: &OwnValuePositions,
        defaults: ValueDefaults<'_, '_>,
    ) -> StoreValidation<(Vec<SchemaError>, Cow<'d, CelValue>)> {
        let filled = match defaults {
            ValueDefaults::None => Ok(None),
            ValueDefaults::Creation { external } => fill_creation_defaults(data, schema.schema, external),
        };
        let (mut view, data) = match filled {
            Ok(Some(filled)) => {
                let data = value_of_view_keeping_holes(&filled);
                (filled, Cow::Owned(data))
            }
            Ok(None) => (schema_view(data), Cow::Borrowed(data)),
            Err(error) => return StoreValidation::Unfinished(error),
        };
        if nests_past_value_depth(&data) && nests_past_value_depth_beside(&data, &own_values()) {
            return StoreValidation::Unfinished(value_depth_exceeded_error());
        }
        let KeptValidator { document, validator, .. } = schema.validator;
        let errors = match validator.validate_view(&mut view) {
            Ok(errors) => errors,
            Err(error) => return StoreValidation::Unfinished(error),
        };
        if errors.is_empty() {
            return StoreValidation::Finished((Vec::new(), data));
        }
        let mut state = self.state.borrow_mut();
        match judged_schema_findings(&state.answering().validation, &errors, &data, document, stand_ins) {
            Ok(findings) => StoreValidation::Finished((findings, data)),
            Err(error) => StoreValidation::Unfinished(error),
        }
    }

    /// The validator `schema` compiles to on the answering instance — none for a schema that does
    /// not compile, reported where it is declared, or that recurses in place, whose declaration is
    /// refused; `Err` for one reaching a kind not derived here.
    pub fn kept_validator(&self, defs: &DefinitionRegistry, schema: &Value) -> Result<Option<KeptValidator>, Synthesized> {
        let compiled = match self.compiled(defs, schema)? {
            Ok(compiled) => compiled,
            Err(_) => return Ok(None),
        };
        if *compiled.recurses.get_or_init(|| recurses_in_place(schema, &|id| self.schema_for_id(defs, id))) {
            return Ok(None);
        }
        Ok(Some(compiled))
    }

    /// `schema` compiled on the answering instance, every kind id it reaches registered on the
    /// way: its document and validator, kept by its text — AJV knows a schema by its document, so
    /// one compiled twice is compiled once — or AJV's refusal; `Err` for one reaching a kind not
    /// derived here.
    fn compiled(&self, defs: &DefinitionRegistry, schema: &Value) -> Result<Result<KeptValidator, String>, Synthesized> {
        let document = authored(schema);
        let text = serde_json::to_string(&crate::ajv_runtime::json_of(&document)).expect("a schema serializes");
        let mut state = self.state.borrow_mut();
        if let Some(known) = state.answering().compiled.get(&text) {
            return Ok(Ok(known.clone()));
        }
        match compile_resolving_kinds(&mut state, defs, &document) {
            CompileOutcome::Compiled(compiled) => {
                let compiled = KeptValidator { document, validator: Rc::new(compiled), recurses: Rc::default() };
                state.answering().compiled.insert(text, compiled.clone());
                Ok(Ok(compiled))
            }
            CompileOutcome::Refused(error) => Ok(Err(error)),
            CompileOutcome::NotRead(why) => Err(why),
        }
    }

    /// `schemaCompileError`: AJV's refusal of `schema` on the answering instance, every kind id
    /// it reaches registered on the way.
    pub fn schema_compile_error(&self, defs: &DefinitionRegistry, schema: &Value) -> CompileAnswer {
        match self.compiled(defs, schema) {
            Ok(Ok(_)) => CompileAnswer::Compiles,
            Ok(Err(error)) => CompileAnswer::Error(error),
            Err(why) => CompileAnswer::NotRead(why),
        }
    }

    /// A compiler over this store's registrations with each id of `stand_ins` held by its
    /// stand-in document instead: what a schema compiles to with every named shape it references
    /// read as a document that always compiles. Given `as`, the schema is compiled under that id
    /// in place of its stand-in. The compiler answers while `body` runs, on an instance of its
    /// own.
    pub fn with_stand_in_compiler<T>(
        &self,
        defs: &DefinitionRegistry,
        stand_ins: &IndexMap<String, Value>,
        body: impl FnOnce(&mut dyn FnMut(&Value, Option<&str>) -> CompileAnswer) -> T,
    ) -> T {
        let mut validation = SchemaValidation::new(SchemaValidationConfiguration::Analysis);
        let mut held: HashSet<String> = HashSet::new();
        let hold = |validation: &mut SchemaValidation, held: &mut HashSet<String>, schema: Arc<JsonValue>, id: &str| {
            if held.insert(id.to_string()) {
                validation.add_json(schema, id, false).expect("a stand-in or a registered schema registers");
            }
        };
        let documents: IndexMap<String, Arc<JsonValue>> = stand_ins.iter().map(|(id, document)| (id.clone(), json_value_of(document))).collect();
        for (id, document) in &documents {
            hold(&mut validation, &mut held, document.clone(), id);
        }
        let registered = self.state.borrow().registered_schemas.clone();
        for (schema, id) in registered {
            if !documents.contains_key(&id) {
                hold(&mut validation, &mut held, schema, &id);
            }
        }
        let mut compile = |schema: &Value, as_id: Option<&str>| -> CompileAnswer {
            let mut root = schema_with_tags_as_text(schema);
            if let (Some(as_id), Value::Object(map)) = (as_id, &mut root) {
                map.insert("$id".to_string(), Value::String(as_id.to_string()));
                if held.contains(as_id) {
                    validation.remove_schema(as_id);
                }
            }
            let compiled = json_value_of(&root);
            let answer = loop {
                validation.take_missing_schema();
                let error = match validation.compile_json(compiled.clone()) {
                    Ok(_) => break CompileAnswer::Compiles,
                    Err(error) => error,
                };
                let Some(missing) = validation.take_missing_schema().filter(|missing| !missing.is_empty() && !held.contains(missing)) else {
                    break CompileAnswer::Error(error);
                };
                let mut state = self.state.borrow_mut();
                match materialize_kind_schema(&mut state, defs, &missing) {
                    Materialized::NotPending => break CompileAnswer::Error(error),
                    Materialized::NotDerived(why) => break CompileAnswer::NotRead(why),
                    Materialized::Registered => {}
                }
                let Some((entry, _)) = state.registered_schemas.iter().find(|(_, id)| *id == missing).cloned() else {
                    break CompileAnswer::Error(error);
                };
                drop(state);
                hold(&mut validation, &mut held, entry, &missing);
            };
            if let Some(as_id) = as_id {
                validation.remove_schema(as_id);
                if let Some(stand_in) = documents.get(as_id) {
                    validation.add_json(stand_in.clone(), as_id, false).expect("a stand-in registers");
                }
            }
            answer
        };
        body(&mut compile)
    }
}

/// What one compile on the answering instance gave.
enum CompileOutcome {
    Compiled(CompiledSchema),
    Refused(String),
    NotRead(Synthesized),
}

/// `compileResolvingKinds`: `document` compiled on the answering instance, registering each
/// claimed kind id it misses and compiling again.
fn compile_resolving_kinds(state: &mut StoreState, defs: &DefinitionRegistry, document: &Arc<JsonValue>) -> CompileOutcome {
    loop {
        state.answering().validation.take_missing_schema();
        let error = match state.answering().validation.compile_json(document.clone()) {
            Ok(compiled) => return CompileOutcome::Compiled(compiled),
            Err(error) => error,
        };
        let missing = state.answering().validation.take_missing_schema().unwrap_or_default();
        match materialize_kind_schema(state, defs, &missing) {
            Materialized::NotPending => return CompileOutcome::Refused(error),
            Materialized::NotDerived(why) => return CompileOutcome::NotRead(why),
            Materialized::Registered => {}
        }
    }
}

/// `tryAddSchema`: `schema` registered under `id` on the shared instance, meta-validated unless
/// `trusted` — a refused one standing as the placeholder — and the document now held, or `None`
/// when `id` was held already.
fn try_add_schema(state: &mut StoreState, schema: &Value, id: &str, trusted: bool) -> Option<Value> {
    let document = authored(schema);
    let registered = add_schema_or_placeholder(&mut state.shared.validation, document.clone(), id, !trusted)?;
    state.registered_schemas.push((registered.clone(), id.to_string()));
    Some(if Arc::ptr_eq(&registered, &document) { schema.clone() } else { crate::ajv_runtime::json_of(&registered) })
}

fn registered_shape(state: &StoreState, id: &str) -> Option<Value> {
    state.registered_schema_ids.contains(id).then(|| state.named_shapes.get(id).cloned()).flatten()
}

/// `materializeKindSchema`: a claimed kind id's effective schema registered, once it is looked
/// up; one the meta-schema refuses stands as the placeholder, and the id stays claimed either way.
fn materialize_kind_schema(state: &mut StoreState, defs: &DefinitionRegistry, id: &str) -> Materialized {
    if let Some(why) = state.not_derived_kind_ids.get(id) {
        return Materialized::NotDerived(*why);
    }
    let Some(key) = defs.kind_of_schema_id(id) else { return Materialized::NotPending };
    if state.materialized_kind_ids.contains_key(id) {
        return Materialized::NotPending;
    }
    let schema = match defs.effective_kind_over(&key, &|id| registered_shape(state, id)).map(|kind| kind.schema) {
        Some(EffectiveSchema::NotDerived(why)) => {
            state.not_derived_kind_ids.insert(id.to_string(), why);
            return Materialized::NotDerived(why);
        }
        Some(EffectiveSchema::Declared(schema)) => Some(schema),
        _ => None,
    };
    let added = schema.is_some_and(|schema| try_add_schema(state, &schema, id, defs.is_trusted(&key)).is_some());
    state.materialized_kind_ids.insert(id.to_string(), added);
    if added {
        state.registered_schema_ids.insert(id.to_string());
    }
    Materialized::Registered
}

/// `getJsonPointer`: the node a JSON Pointer fragment names in `document`, each segment
/// URI-decoded and unescaped.
fn pointer_node(document: &Value, pointer: &str) -> Option<Value> {
    let mut node = document;
    if pointer.is_empty() || pointer == "/" {
        return Some(node.clone());
    }
    for segment in pointer.strip_prefix('/')?.split('/') {
        let key = crate::schema_error_report::unescape_segment(segment);
        node = match node {
            Value::Object(map) => map.get(&key)?,
            Value::Array(items) => items.get(key.parse::<usize>().ok()?)?,
            _ => return None,
        };
    }
    Some(node.clone())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::kind_declaration::kind_declaration_of;
    use serde_json::json;

    /// A kind's id registers its effective schema on its first lookup; a schema the meta-schema
    /// refuses stands as one accepting anything, so a schema referencing it still compiles.
    #[test]
    fn registers_a_kind_id_on_its_first_lookup() {
        let refused = json!({ "kind": "Telo.Definition", "metadata": { "name": "Refused" }, "extends": "Telo.Operation", "schema": { "type": 5 } });
        let row = json!({ "kind": "Telo.Definition", "metadata": { "name": "Row" }, "extends": "Telo.Type", "schema": { "type": "object" } });
        let mut defs = DefinitionRegistry::new();
        for doc in [&refused, &row] {
            defs.register(kind_declaration_of(doc).expect("a kind").declared_in(Some("m"), None));
        }
        assert!(!defs.is_registered_schema_id("telo:m/Row"));
        assert_eq!(defs.schema_for_id("telo:m/Row"), Some(json!({ "type": "object" })));
        assert!(defs.is_registered_schema_id("telo:m/Row"));
        let holder = json!({ "properties": { "a": { "$ref": "telo:m/Refused" }, "b": { "$ref": "telo:m/Row" } } });
        assert_eq!(defs.schema_compile_error(&holder), CompileAnswer::Compiles);
        assert_eq!(defs.schema_for_id("telo:m/Refused"), Some(json!({})));
        assert_eq!(
            defs.schema_compile_error(&json!({ "$ref": "telo:m/Absent" })),
            CompileAnswer::Error("can't resolve reference telo:m/Absent from id #".to_string())
        );
    }

    /// A member a default supplies is present to a resource's own validation.
    #[test]
    fn validates_a_created_value_with_its_defaults_filled() {
        let defs = DefinitionRegistry::new();
        let schema = json!({ "type": "object", "required": ["size"], "properties": { "size": { "type": "integer", "default": 1 } } });
        let value = CelValue::Record(Default::default());
        let validator = defs.kept_validator(&schema).expect("a derived schema").expect("a schema that compiles");
        let compiled = CompiledValueSchema { schema: &schema, validator: &validator };
        let missing = |defaults| match defs.validate_resource_config(&value, compiled, StandIns::new(), &Vec::new, defaults) {
            StoreValidation::Finished(issues) => issues.into_iter().filter_map(|issue| issue.missing_property).collect::<Vec<_>>(),
            other => panic!("a finished validation, not {other:?}"),
        };
        assert_eq!(missing(ValueDefaults::None), ["size"]);
        assert_eq!(missing(ValueDefaults::Creation { external: None }), Vec::<String>::new());
    }

    /// A list position the default after it leaves empty holds nothing, which a union refuses as any
    /// other value of no branch — a `null` branch included.
    #[test]
    fn refuses_a_position_a_later_default_leaves_empty() {
        let defs = DefinitionRegistry::new();
        for (position, refusal) in [
            (json!({ "type": "string" }), Some("must be string")),
            (json!({ "anyOf": [{ "type": "string" }, { "type": "null" }] }), Some("matches no alternative — expected a string, or a null")),
            (json!({}), None),
        ] {
            let schema = json!({ "type": "array", "items": [position, { "type": "integer", "default": 2 }] });
            let validator = defs.kept_validator(&schema).expect("a derived schema").expect("a schema that compiles");
            let compiled = CompiledValueSchema { schema: &schema, validator: &validator };
            let value = CelValue::List(Default::default());
            let StoreValidation::Finished(issues) = defs.validate_resource_config(&value, compiled, StandIns::new(), &Vec::new, ValueDefaults::Creation { external: None })
            else {
                panic!("a finished validation");
            };
            assert_eq!(issues.iter().map(|issue| issue.message.as_str()).collect::<Vec<_>>(), refusal.map(|text| format!("/0 {text}")).iter().map(String::as_str).collect::<Vec<_>>());
        }
    }

    /// Compiled under a shape's id, a schema names it in its own errors, and the shape's stand-in
    /// answers again after.
    #[test]
    fn compiles_a_shape_under_its_id_in_place_of_its_stand_in() {
        let defs = DefinitionRegistry::new();
        let stand_ins: IndexMap<String, Value> = [("telo:m/Shape".to_string(), json!({}))].into_iter().collect();
        defs.with_stand_in_compiler(&stand_ins, |compile| {
            let shape = json!({ "properties": { "next": { "$ref": "#/$defs/missing" } } });
            assert_eq!(compile(&shape, Some("telo:m/Shape")), CompileAnswer::Error("can't resolve reference #/$defs/missing from id telo:m/Shape".to_string()));
            assert_eq!(compile(&json!({ "$ref": "telo:m/Shape" }), None), CompileAnswer::Compiles);
        });
    }
}
