//! JSON Schema validation, as Telo configures it: one options factory and its seven
//! named configurations — Node's eighth, `standalone`, writes a validator cache no Rust
//! host keeps. Mirrors `../../nodejs/src/schema-validation.ts` (`createAjv`,
//! `schemaPatternRefusalIn`, the compile wrapper); AJV's own behaviour is the flat
//! `ajv_*` files, the value a validation reads is `schema_opaque_value`'s view, and a
//! schema declaring a value type's default has every default filled decoded first
//! (`value_type_defaults`, by the one rule of `schema_defaults`).
//!
//! Every configuration is draft-07, `strict: false`, with JSON Schema's formats and
//! Telo's, every Telo keyword, and RE2 as the pattern language. They differ only in
//! what a validation reports and writes:
//!
//! - `analysis` — every error, no default filled; a `live` value type is asserted;
//! - `analysis-verbose` — `analysis`, each error naming its schema node;
//! - `analysis-defaults` — `analysis` filling defaults, a value type's decoded first;
//! - `primary` — the first error, defaults filled;
//! - `filling` — `primary` run to completion;
//! - `locating` — every error, each naming its schema node, no default filled;
//! - `schema-validate` — the first error, undeclared members removed, no default filled.
//!
//! A schema compiles only after every pattern it holds has been read: at every place the
//! draft-07 meta-schema declares `format: regex`, whether or not the validator would
//! compile that place, a pattern RE2 refuses fails the compile with the seam's sentence.
//!
//! A validation answers three ways — valid, invalid, or an error: it could not finish. An
//! entry point refuses a value nested past the shared limit unvalidated
//! ([`value_depth_exceeded_error`]); the engine's own stop (`ajv_runtime`, where AJV's
//! code throws) is the backstop. No caller reads the error as invalid: each reports
//! `SCHEMA_NESTING_EXCEEDED` where its mismatch would go, worded by
//! [`schema_nesting_exceeded_message`] for the [`ValidationUnfinished`] the error stands for.
//!
//! [`cel_value_of`] has no Node twin: JavaScript holds a parsed JSON document as values
//! already, where Rust converts `serde_json` to the value domain once.

use std::cell::OnceCell;
use std::collections::HashMap;
use std::sync::{Arc, OnceLock};

use serde_json::Value;
use telorun_cel::JsonValue;
use telorun_cel_value::{CelValue, PropertyMap};
use telorun_sdk_core::manifest_path::ConcretePathKey;

use crate::ajv_core::{draft_07, Ajv, AjvOptions, Validator};
use crate::ajv_keywords::js_of;
use crate::ajv_runtime::SchemaError;
use crate::manifest_schemas::{expand_manifest_fragments, manifest_document, manifest_root_schema};
use crate::schema_compat::ExternalSchemaResolver;
use crate::schema_defaults::{schema_defaults, SchemaDefaultsOptions, SchemaPart};
use crate::schema_if_judgement::SchemaIfJudgement;
use crate::schema_opaque_value::{schema_view, value_of_view, value_of_view_keeping_holes, JsValue};
use crate::schema_pattern::schema_pattern_refusal;
use crate::schema_reference::ReachedShapes;
use crate::schema_error_report::{schema_issues, SchemaIssue};
use crate::schema_findings_judge::{judge_schema_findings, SchemaJudgment};
use crate::schema_node_validator::{NodeValidatorOptions, SchemaNodeValidator};
use crate::stand_in_findings::StandIns;
use crate::value_depth::{max_value_depth, nests_past_value_depth};
use crate::value_type_defaults::declares_value_type_default;

/// The named configurations, in the order the factory documents them.
pub const SCHEMA_VALIDATION_CONFIGURATIONS: [&str; 7] =
    ["analysis", "analysis-verbose", "analysis-defaults", "primary", "filling", "locating", "schema-validate"];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SchemaValidationConfiguration {
    Analysis,
    AnalysisVerbose,
    AnalysisDefaults,
    Primary,
    Filling,
    Locating,
    SchemaValidate,
}

impl SchemaValidationConfiguration {
    pub fn read(name: &str) -> Option<Self> {
        Some(match name {
            "analysis" => Self::Analysis,
            "analysis-verbose" => Self::AnalysisVerbose,
            "analysis-defaults" => Self::AnalysisDefaults,
            "primary" => Self::Primary,
            "filling" => Self::Filling,
            "locating" => Self::Locating,
            "schema-validate" => Self::SchemaValidate,
            _ => return None,
        })
    }

    fn options(self) -> AjvOptions {
        let (all_errors, verbose, use_defaults, remove_additional, assert_live) = match self {
            Self::Analysis => (true, false, false, false, true),
            Self::AnalysisVerbose => (true, true, false, false, true),
            Self::AnalysisDefaults => (true, false, true, false, true),
            Self::Primary => (false, false, true, false, false),
            Self::Filling => (true, false, true, false, false),
            Self::Locating => (true, true, false, false, false),
            Self::SchemaValidate => (false, false, false, true, false),
        };
        AjvOptions { all_errors, verbose, use_defaults, remove_additional, validate_formats: true, assert_live, telo: true }
    }

    /// The configuration the `if`s of a schema are judged on while a value type's defaults are
    /// filled, decoded, before the validator fills its own.
    ///
    /// The kernel's `primary` has none, as Node's: its judge holds a stripped copy of the schema
    /// it is asked about, finds no node of the schema in it and leaves every `if` written as a
    /// schema undecided.
    fn judges_defaults_on(self) -> Option<Self> {
        match self {
            Self::AnalysisDefaults => Some(Self::AnalysisVerbose),
            Self::Filling => Some(Self::Locating),
            _ => None,
        }
    }

    /// Whether the value type defaults read the documents registered beside the schema —
    /// the kernel's filler does, the analyzer's reads the schema alone.
    fn reads_documents(self) -> bool {
        matches!(self, Self::Primary | Self::Filling)
    }
}

/// The draft-07 meta-schema with `format: regex` alone asserted, through the pattern
/// seam — compiled once, on an instance knowing no Telo keyword and only the formats the
/// meta-schema names.
fn regex_meta_validator() -> &'static Validator {
    static META: OnceLock<Validator> = OnceLock::new();
    META.get_or_init(|| {
        let options = AjvOptions {
            all_errors: true,
            verbose: false,
            use_defaults: false,
            remove_additional: false,
            validate_formats: true,
            assert_live: false,
            telo: false,
        };
        let mut ajv = Ajv::new(options);
        let JsonValue::Object(draft) = &*draft_07() else { unreachable!("the meta-schema is an object") };
        let renamed: PropertyMap<Arc<JsonValue>> = draft
            .iter()
            .map(|(key, value)| {
                let value = if key == "$id" { Arc::new(JsonValue::String("telo:schema-pattern-meta".into())) } else { value.clone() };
                (key, value)
            })
            .collect();
        ajv.compile(Arc::new(JsonValue::Object(renamed))).expect("the pattern meta-schema compiles")
    })
}

fn value_at(document: &JsonValue, pointer: &str) -> Option<String> {
    let mut at = document;
    for raw in pointer.split('/').skip(1) {
        let key = raw.replace("~1", "/").replace("~0", "~");
        at = match at {
            JsonValue::Object(map) => map.get(&key)?,
            JsonValue::Array(items) => items.get(key.parse::<usize>().ok()?)?,
            _ => return None,
        };
    }
    match at {
        JsonValue::String(text) => Some(text.clone()),
        _ => None,
    }
}

/// The first pattern in `schema` RE2 refuses, at any place the draft-07 meta-schema reads
/// a pattern, as the seam's sentence; `None` when there is none.
pub fn schema_pattern_refusal_in(schema: &JsonValue) -> Option<String> {
    if !matches!(schema, JsonValue::Object(_) | JsonValue::Array(_)) {
        return None;
    }
    let errors = match regex_meta_validator().validate(&mut js_of(schema)) {
        Ok(errors) => errors,
        Err(overflow) => return Some(overflow),
    };
    errors.iter().find_map(|error| {
        if error.keyword != "format" || error.params.get("format").and_then(Value::as_str) != Some("regex") {
            return None;
        }
        let pattern = match &error.property_name {
            Some(key) => key.clone(),
            None => value_at(schema, &error.instance_path)?,
        };
        schema_pattern_refusal(&pattern, "")
    })
}

/// The code a static check reports a validation that could not finish under.
pub const SCHEMA_NESTING_EXCEEDED: &str = "SCHEMA_NESTING_EXCEEDED";

/// Why a validation could not finish: its value nests past [`max_value_depth`], or — the
/// backstop — validating it nested past the engine's bound.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ValidationUnfinished {
    ValueDepth,
    EngineDepth,
}

impl ValidationUnfinished {
    /// The cause a validation's error stands for: the limit's own refusal, or the engine's.
    pub fn of(error: &str) -> Self {
        if error == value_depth_exceeded_error() {
            Self::ValueDepth
        } else {
            Self::EngineDepth
        }
    }
}

/// The error an entry point answers a value nested past [`max_value_depth`] with — the twin of
/// Node's `ValueDepthExceededError` message.
pub fn value_depth_exceeded_error() -> String {
    schema_nesting_exceeded_sentence("the value", ValidationUnfinished::ValueDepth)
}

/// `Err` of [`value_depth_exceeded_error`] when `value` nests past [`max_value_depth`].
pub fn check_value_depth(value: &CelValue) -> Result<(), String> {
    if nests_past_value_depth(value) {
        Err(value_depth_exceeded_error())
    } else {
        Ok(())
    }
}

/// The sentence of a validation that could not finish: `label` is the declaration
/// (`<Kind>/<name>`), `place` the value it validated (`the value at 'handler'`), `unfinished`
/// why.
pub fn schema_nesting_exceeded_message(label: &str, place: &str, unfinished: ValidationUnfinished) -> String {
    format!("{label}: {}", schema_nesting_exceeded_sentence(place, unfinished))
}

/// [`schema_nesting_exceeded_message`] without its label, for a message that names the
/// declaration itself.
pub fn schema_nesting_exceeded_sentence(place: &str, unfinished: ValidationUnfinished) -> String {
    match unfinished {
        ValidationUnfinished::ValueDepth => format!(
            "{place} cannot be validated — it is nested deeper than the {} levels a validation follows: nest it less deeply.",
            max_value_depth()
        ),
        ValidationUnfinished::EngineDepth => {
            format!("{place} cannot be validated — validating it nests past what this engine can follow: nest it less deeply.")
        }
    }
}

/// A JSON value as a value: an integer as an int64 (a uint past its range), so a value
/// that passes validation reaches its reader with the integers it was written with. Built
/// without recursion, so no depth of nesting exhausts the stack.
pub fn cel_value_of(value: &Value) -> CelValue {
    enum Step<'v> {
        Enter(&'v Value),
        List(usize),
        Record(&'v serde_json::Map<String, Value>),
    }
    let mut work = vec![Step::Enter(value)];
    let mut done: Vec<CelValue> = Vec::new();
    while let Some(step) = work.pop() {
        match step {
            Step::Enter(Value::Array(items)) => {
                work.push(Step::List(items.len()));
                work.extend(items.iter().rev().map(Step::Enter));
            }
            Step::Enter(Value::Object(map)) => {
                work.push(Step::Record(map));
                work.extend(map.values().rev().map(Step::Enter));
            }
            Step::Enter(scalar) => done.push(match scalar {
                Value::Null => CelValue::Null,
                Value::Bool(b) => CelValue::Bool(*b),
                Value::Number(n) => match (n.as_i64(), n.as_u64()) {
                    (Some(i), _) => CelValue::Int(i),
                    (None, Some(u)) => CelValue::Uint(u),
                    _ => CelValue::Double(n.as_f64().unwrap_or(f64::NAN)),
                },
                Value::String(text) => CelValue::String(text.as_str().into()),
                Value::Array(_) | Value::Object(_) => unreachable!("containers are entered above"),
            }),
            Step::List(len) => {
                let items = done.split_off(done.len() - len);
                done.push(CelValue::List(items.into_iter().collect::<telorun_cel_value::CelList>()));
            }
            Step::Record(map) => {
                let items = done.split_off(done.len() - map.len());
                let mut record = telorun_cel_value::CelRecord::new();
                for (key, item) in map.keys().zip(items) {
                    record.insert(key, item);
                }
                done.push(CelValue::Record(record));
            }
        }
    }
    done.pop().expect("one value was built")
}

/// A JSON value as JavaScript reads one: every number a double, every object in
/// ECMAScript's own-property order. Built without recursion, so no depth of nesting
/// exhausts the stack.
pub fn json_value_of(value: &Value) -> Arc<JsonValue> {
    enum Step<'v> {
        Enter(&'v Value),
        Array(usize),
        Object(&'v serde_json::Map<String, Value>),
    }
    let mut work = vec![Step::Enter(value)];
    let mut done: Vec<Arc<JsonValue>> = Vec::new();
    while let Some(step) = work.pop() {
        match step {
            Step::Enter(Value::Array(items)) => {
                work.push(Step::Array(items.len()));
                work.extend(items.iter().rev().map(Step::Enter));
            }
            Step::Enter(Value::Object(map)) => {
                work.push(Step::Object(map));
                work.extend(map.values().rev().map(Step::Enter));
            }
            Step::Enter(scalar) => done.push(Arc::new(match scalar {
                Value::Null => JsonValue::Null,
                Value::Bool(b) => JsonValue::Bool(*b),
                Value::Number(n) => JsonValue::Number(n.as_f64().unwrap_or(f64::NAN)),
                Value::String(s) => JsonValue::String(s.clone()),
                Value::Array(_) | Value::Object(_) => unreachable!("containers are entered above"),
            })),
            Step::Array(len) => {
                let items = done.split_off(done.len() - len);
                done.push(Arc::new(JsonValue::Array(items)));
            }
            Step::Object(map) => {
                let items = done.split_off(done.len() - map.len());
                done.push(Arc::new(JsonValue::Object(map.keys().map(String::as_str).zip(items).collect())));
            }
        }
    }
    done.pop().expect("one value was built")
}

/// A validator instance of one configuration, holding the documents registered on it.
pub struct SchemaValidation {
    configuration: SchemaValidationConfiguration,
    ajv: Ajv,
    documents: HashMap<String, Value>,
}

/// What one validation answers: whether the value is valid, every error recorded, and
/// the value after defaults were filled and undeclared members removed.
#[derive(Clone, Debug)]
pub struct Validation {
    pub valid: bool,
    pub errors: Vec<SchemaError>,
    pub value: CelValue,
}

/// A compiled schema of one configuration.
pub struct CompiledSchema {
    configuration: SchemaValidationConfiguration,
    validator: Validator,
    schema: Value,
    /// The registered documents, held where the configuration fills defaults, which reads them.
    documents: HashMap<String, Value>,
    /// Whether a value type's default is filled, decoded, before the validator fills its own.
    prefills: bool,
}

impl SchemaValidation {
    /// An instance of `configuration` with the manifest root registered.
    pub fn new(configuration: SchemaValidationConfiguration) -> Self {
        let mut validation = Self::without_manifest_root(configuration);
        validation.ajv.add_schema(manifest_root_schema(), None, false).expect("the manifest root registers");
        validation
    }

    /// An instance that leaves the manifest root out — for a caller judging another copy
    /// of its fragments.
    pub fn without_manifest_root(configuration: SchemaValidationConfiguration) -> Self {
        Self { configuration, ajv: Ajv::new(configuration.options()), documents: HashMap::new() }
    }

    pub fn configuration(&self) -> SchemaValidationConfiguration {
        self.configuration
    }

    /// Whether a validation fills `default:`s.
    pub fn fills_defaults(&self) -> bool {
        self.configuration.options().use_defaults
    }

    pub(crate) fn ajv(&self) -> &Ajv {
        &self.ajv
    }

    pub(crate) fn ajv_mut(&mut self) -> &mut Ajv {
        &mut self.ajv
    }

    /// Register a document already read as JavaScript reads it, unchecked against the
    /// meta-schema — `addSchema(schema, key, undefined, false)`.
    pub(crate) fn add_document(&mut self, schema: Arc<JsonValue>, key: &str) -> Result<(), String> {
        self.ajv.add_schema(schema.clone(), Some(key), false)?;
        self.documents.insert(key.to_string(), crate::ajv_runtime::json_of(&schema));
        Ok(())
    }

    /// The document `id` names on this instance, read and never compiled.
    pub fn registered_document(&self, id: &str) -> Option<Arc<JsonValue>> {
        self.ajv.registered_document(id)
    }

    /// `addSchema(schema, key, undefined, validate)` over a document already read as JavaScript
    /// reads it: held to the meta-schema only when `validate`.
    pub(crate) fn add_json(&mut self, schema: Arc<JsonValue>, key: &str, validate: bool) -> Result<(), String> {
        self.ajv.add_schema(schema.clone(), Some(key), validate)?;
        self.documents.insert(key.to_string(), crate::ajv_runtime::json_of(&schema));
        Ok(())
    }

    /// Whether a schema is registered under `key`, by key or by id.
    pub(crate) fn holds_key(&self, key: &str) -> bool {
        self.ajv.holds_key(key)
    }

    /// `removeSchema(key)`.
    pub(crate) fn remove_schema(&mut self, key: &str) {
        self.ajv.remove_schema(key);
        self.documents.remove(key);
    }

    /// The schema id the last failed compile could not resolve — a `MissingRefError`'s
    /// `missingSchema` — taken.
    pub(crate) fn take_missing_schema(&mut self) -> Option<String> {
        self.ajv.take_missing_schema()
    }

    /// Register `schema` under `key` (AJV's `addSchema`), held to the meta-schema first.
    pub fn add_schema(&mut self, schema: &Value, key: &str) -> Result<(), String> {
        self.ajv.add_schema(json_value_of(schema), Some(key), true)?;
        self.documents.insert(key.to_string(), schema.clone());
        Ok(())
    }

    /// Compile `schema`: every pattern it holds judged, then AJV's own compile — its
    /// meta-schema check and its reference resolution — the refusal as AJV's message.
    pub fn compile(&mut self, schema: &Value) -> Result<CompiledSchema, String> {
        self.compile_json(json_value_of(schema))
    }

    /// [`compile`](Self::compile) over a schema already read as JavaScript reads it. AJV
    /// knows a schema by its object: compiling the same `Arc` again reuses what the first
    /// compile registered, where an equal copy declaring an `$id` is refused as a second
    /// schema of that id.
    pub fn compile_json(&mut self, schema: Arc<JsonValue>) -> Result<CompiledSchema, String> {
        if let Some(refusal) = schema_pattern_refusal_in(&schema) {
            return Err(refusal);
        }
        let validator = self.ajv.compile(schema.clone())?;
        let schema = crate::ajv_runtime::json_of(&schema);
        let documents = if self.fills_defaults() { self.documents.clone() } else { HashMap::new() };
        let mut compiled = CompiledSchema { configuration: self.configuration, validator, schema, documents, prefills: false };
        compiled.prefills = self.fills_defaults() && declares_value_type_default(&compiled.schema, compiled.default_documents(&|id| compiled.document(id)));
        Ok(compiled)
    }
}

impl CompiledSchema {
    /// Validate `value`; a schema whose subschemas nest without end over it fails with
    /// [`NESTING_OVERFLOW`](crate::ajv_runtime::NESTING_OVERFLOW), where AJV's code throws.
    pub fn validate(&self, value: &CelValue) -> Result<Validation, String> {
        let mut view = schema_view(value);
        if self.prefills {
            view = self.with_defaults(view)?;
        }
        let errors = self.validator.validate(&mut view)?;
        let keep_exact = self.configuration != SchemaValidationConfiguration::SchemaValidate;
        Ok(Validation { valid: errors.is_empty(), errors, value: value_of_view(&view, keep_exact) })
    }

    /// `view` with every default filled, each read as its literal is.
    fn with_defaults(&self, view: JsValue) -> Result<JsValue, String> {
        let document = |id: &str| self.document(id);
        let judgement = OnceCell::new();
        let decide = |part: SchemaPart<'_>, value: &JsValue| {
            let configuration = self.configuration.judges_defaults_on()?;
            let judge = judgement.get_or_init(|| {
                let resolve_reference = Box::new(|id: &str| self.document(id).map(json_value_of));
                let options = NodeValidatorOptions { resolve_reference, canonical: None, fill_defaults: None };
                SchemaIfJudgement::new(SchemaNodeValidator::new(SchemaValidation::new(configuration), options))
            });
            judge.decide(part, value)
        };
        let options = SchemaDefaultsOptions { external: self.default_documents(&document), decide: Some(&decide), ..Default::default() };
        schema_defaults(&self.schema, options).fill(view)
    }

    fn document(&self, id: &str) -> Option<&Value> {
        self.documents.get(id).or_else(|| manifest_document(id))
    }

    /// The documents a reference out of the schema is read from while defaults are filled.
    fn default_documents<'d>(&self, document: &'d ExternalSchemaResolver<'d>) -> Option<&'d ExternalSchemaResolver<'d>> {
        self.configuration.reads_documents().then_some(document)
    }

    /// Validate the validator's view of a value directly, in place, no value type's default
    /// filled first.
    pub fn validate_view(&self, view: &mut JsValue) -> Result<Vec<SchemaError>, String> {
        self.validator.validate(view)
    }
}

/// `judgedSchemaIssues`: issues for `errors`, raised by `host` validating `data` against
/// `schema`, each union decided by the judge on a verbose twin of the host and each finding
/// about a stand-in in `stand_ins` excused. `schema` is the `Arc` the host compiled. An
/// error is a validation that could not finish.
pub fn judged_schema_issues(
    host: &SchemaValidation,
    errors: &[SchemaError],
    data: &CelValue,
    schema: &Arc<JsonValue>,
    stand_ins: StandIns,
) -> Result<Vec<SchemaIssue>, String> {
    Ok(schema_issues(&judged_schema_findings(host, errors, data, schema, stand_ins)?, Some(data)))
}

/// [`judged_schema_issues`]'s findings, before they are read as issues.
pub fn judged_schema_findings(
    host: &SchemaValidation,
    errors: &[SchemaError],
    data: &CelValue,
    schema: &Arc<JsonValue>,
    stand_ins: StandIns,
) -> Result<Vec<SchemaError>, String> {
    let twin = std::cell::RefCell::new(SchemaNodeValidator::new(
        SchemaValidation::new(SchemaValidationConfiguration::AnalysisVerbose),
        NodeValidatorOptions { resolve_reference: Box::new(|id| host.registered_document(id)), canonical: None, fill_defaults: None },
    ));
    let validate = |node: &Arc<JsonValue>, value: &mut CelValue| twin.borrow_mut().findings(schema, node, value);
    let reference = |node: &Arc<JsonValue>, reference: &str| twin.borrow_mut().reference(node, reference);
    let mut judgment = SchemaJudgment { value: data.clone(), schema: schema.clone(), stand_ins, validate: &validate, reference: &reference };
    judge_schema_findings(errors, &mut judgment)
}

/// `validateAgainstSchema`: a value validated under `analysis`, an instance value opaque —
/// the issues, each union judged, or none. A schema that does not compile is its author's,
/// reported where it is declared, so it yields none here. An error is a validation that
/// could not finish: a value nested past [`max_value_depth`], or the engine's bound. A schema
/// recursing in place is validated against by nothing: its declaration is refused
/// (`SCHEMA_IN_PLACE_CYCLE`).
pub fn validate_against_schema(data: &CelValue, schema: &Value) -> Result<Vec<SchemaIssue>, String> {
    if crate::schema_in_place_cycle::recurses_in_place(schema, &|_| None) {
        return Ok(Vec::new());
    }
    check_value_depth(data)?;
    let mut host = SchemaValidation::new(SchemaValidationConfiguration::Analysis);
    let arc = json_value_of(schema);
    let Ok(compiled) = host.compile_json(arc.clone()) else { return Ok(Vec::new()) };
    let errors = compiled.validate(data)?.errors;
    if errors.is_empty() {
        return Ok(Vec::new());
    }
    judged_schema_issues(&host, &errors, data, &arc, StandIns::new())
}

/// A schema `default:` that filled a value, at the keys of the member it filled.
pub struct FilledDefault<'a> {
    pub keys: Vec<ConcretePathKey>,
    pub part: SchemaPart<'a>,
    /// The named shape writing it, by canonical id; none for the schema validated against.
    pub shape: Option<&'a str>,
}

/// The value `root` holds at `keys`.
fn member_at_mut<'v>(root: &'v mut JsValue, keys: &[ConcretePathKey]) -> Option<&'v mut JsValue> {
    keys.iter().try_fold(root, |at, key| match (at, key) {
        (JsValue::Array(items), ConcretePathKey::Index(index)) => items.get_mut(*index),
        (JsValue::Object(object), ConcretePathKey::Key(name)) => object.get_mut(name),
        _ => None,
    })
}

/// `validateAgainstSchemaWithShapes`: [`validate_against_schema`] for a value the kernel binds with
/// its defaults filled — by the one default rule, an `if` judged as the kernel's validator judges
/// it — where `schema` may reference named shapes by canonical id, each read through `shape_of` and
/// registered on a fresh instance under its id. The value's depth is its own, measured before it is
/// filled; a default whose own members fill it again never finishes. A reference
/// `shape_of` does not answer, or a schema recursing in place, leaves the value unjudged.
/// Each shared fragment is judged where it is written, as Node's loader expands it: a finding's
/// place in the schema is what tells which node raised it.
/// `replaced` answers the values judged in place of ones the filled value holds, by their keys,
/// given each default that filled it.
pub fn validate_against_schema_with_shapes(
    data: &CelValue,
    schema: &Value,
    shape_of: &dyn Fn(&str) -> Option<Value>,
    replaced: &dyn Fn(&[FilledDefault]) -> Vec<(Vec<ConcretePathKey>, CelValue)>,
) -> Result<Vec<SchemaIssue>, String> {
    let reached = ReachedShapes::of(schema, shape_of);
    let Some(shapes) = reached.ids().map(|id| Some((id, reached.shape(id)?))).collect::<Option<Vec<_>>>() else { return Ok(Vec::new()) };
    if crate::schema_in_place_cycle::recurses_in_place(schema, &|id| reached.shape(id).cloned()) {
        return Ok(Vec::new());
    }
    check_value_depth(data)?;
    let mut host = SchemaValidation::new(SchemaValidationConfiguration::Analysis);
    for (id, shape) in &shapes {
        // A shape that does not register is its author's, reported where it is declared.
        if host.add_json(json_value_of(&expand_manifest_fragments(shape)), id, false).is_err() {
            return Ok(Vec::new());
        }
    }
    let arc = json_value_of(&expand_manifest_fragments(schema));
    let Ok(compiled) = host.compile_json(arc.clone()) else { return Ok(Vec::new()) };
    let judge = OnceCell::new();
    let decide = |part: SchemaPart<'_>, value: &JsValue| {
        let judge = judge.get_or_init(|| {
            let resolve_reference = Box::new(|id: &str| host.registered_document(id));
            let options = NodeValidatorOptions { resolve_reference, canonical: None, fill_defaults: None };
            SchemaIfJudgement::new(SchemaNodeValidator::new(SchemaValidation::new(SchemaValidationConfiguration::AnalysisVerbose), options))
        });
        judge.decide(part, value)
    };
    let external = |id: &str| reached.shape(id).or_else(|| manifest_document(id));
    let id_of: HashMap<*const Value, &str> = shapes.iter().map(|(id, shape)| (*shape as *const Value, *id)).collect();
    let filled = std::cell::RefCell::new(Vec::new());
    let options = SchemaDefaultsOptions { external: Some(&external), decide: Some(&decide), ..Default::default() };
    let mut view = schema_defaults(
        schema,
        SchemaDefaultsOptions {
            filled: Some(&|keys, part| {
                let shape = id_of.get(&(part.root as *const Value)).copied();
                filled.borrow_mut().push(FilledDefault { keys, part, shape });
            }),
            ..options
        },
    )
    .fill(schema_view(data))?;
    for (keys, value) in replaced(&filled.borrow()) {
        if let Some(place) = member_at_mut(&mut view, &keys) {
            *place = schema_view(&value);
        }
    }
    let bound = value_of_view_keeping_holes(&view);
    let errors = compiled.validate(&bound)?.errors;
    if errors.is_empty() {
        return Ok(Vec::new());
    }
    judged_schema_issues(&host, &errors, &bound, &arc, StandIns::new())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ajv_runtime::NESTING_OVERFLOW;

    #[test]
    fn a_schema_nesting_without_end_does_not_finish() {
        let mut validation = SchemaValidation::new(SchemaValidationConfiguration::Analysis);
        let schema = serde_json::json!({ "type": "object", "$ref": "#" });
        let compiled = validation.compile(&schema).expect("the schema compiles");
        let mut value = telorun_cel_value::CelRecord::new();
        value.insert("leaf", CelValue::Double(1.0));
        let value = CelValue::Record(value);
        // The walk nests on the heap, so a thread whose stack holds a few native frames
        // reaches the bound and answers that the validation could not finish.
        let answer = std::thread::scope(|scope| {
            std::thread::Builder::new()
                .stack_size(64 << 10)
                .spawn_scoped(scope, || compiled.validate(&value).map(|validation| validation.valid))
                .expect("the thread starts")
                .join()
                .expect("the validation returns")
        });
        assert_eq!(answer, Err(NESTING_OVERFLOW.to_string()));
        // The backstop is worded as such, never as the value-depth limit.
        let cause = ValidationUnfinished::of(answer.as_ref().unwrap_err());
        assert_eq!(
            schema_nesting_exceeded_sentence("the value", cause),
            "the value cannot be validated — validating it nests past what this engine can follow: nest it less deeply."
        );
    }

    /// A walk entering a function again over one value ends because its changes run out, each
    /// configuration making one kind of them.
    #[test]
    fn no_configuration_both_fills_and_removes() {
        let schema = serde_json::json!({
            "allOf": [{ "properties": { "a": { "default": 1 } } }, { "additionalProperties": false, "properties": { "a": {} } }]
        });
        for name in SCHEMA_VALIDATION_CONFIGURATIONS {
            let mut validation = SchemaValidation::new(SchemaValidationConfiguration::read(name).expect("a named configuration"));
            let compiled = validation.compile(&schema).expect("the schema compiles");
            let answer = compiled.validate(&cel_value_of(&serde_json::json!({ "b": 2 }))).expect("the validation finishes");
            let CelValue::Record(value) = answer.value else { panic!("a record") };
            assert!(
                value.get("a").is_none() || value.get("b").is_some(),
                "'{name}' both fills defaults and removes members: an in-place walk could fill and remove one member forever, so ajv_runtime's repeat rule would not end it"
            );
        }
    }

    /// Nothing filled or removed since a function was entered over a value ends the walk entering
    /// it again there — what was removed from a copy the walk made for itself included.
    #[test]
    fn a_function_entered_again_over_an_unchanged_value_does_not_finish() {
        let unfilled = serde_json::json!({ "if": { "required": ["a"] }, "else": { "allOf": [{ "properties": { "a": {} } }, { "$ref": "#" }] } });
        let mut primary = SchemaValidation::new(SchemaValidationConfiguration::Primary);
        let compiled = primary.compile(&unfilled).expect("the schema compiles");
        assert_eq!(compiled.validate(&cel_value_of(&serde_json::json!({}))).err().as_deref(), Some(NESTING_OVERFLOW));

        let member = serde_json::json!({ "name": "Telo.Url", "query": { "additionalProperties": false } });
        let mut removing = SchemaValidation::new(SchemaValidationConfiguration::SchemaValidate);
        let compiled = removing.compile(&serde_json::json!({ "allOf": [{ "x-telo-type": member }, { "$ref": "#" }] })).expect("the schema compiles");
        let url = crate::value_type_defaults::decode_plain_literal(&"acme://a?b=1".into(), &serde_json::json!({ "x-telo-type": "Telo.Url" }));
        assert!(matches!(url, CelValue::Host(_)));
        assert_eq!(compiled.validate(&url).err().as_deref(), Some(NESTING_OVERFLOW));
    }

    /// References naming the next one down compile and validate on a small stack, however many;
    /// ones closing on themselves do not compile.
    #[test]
    fn a_long_chain_of_references_is_followed_on_the_heap() {
        const LINKS: usize = 10_000;
        let chain = |links: usize, last: &str, link: &dyn Fn(String) -> Value| {
            let mut defs: serde_json::Map<String, Value> = (0..links).map(|i| (format!("D{i}"), link(format!("#/$defs/D{}", i + 1)))).collect();
            defs.insert(format!("D{links}"), serde_json::from_str(last).expect("a schema"));
            serde_json::json!({ "$ref": "#/$defs/D0", "$defs": defs })
        };
        let bare = |to: String| serde_json::json!({ "$ref": to });
        let within = |to: String| serde_json::json!({ "allOf": [{ "$ref": to }] });
        let text = r#"{ "type": "string" }"#;
        std::thread::scope(|scope| {
            std::thread::Builder::new()
                .stack_size(256 << 10)
                .spawn_scoped(scope, || {
                    let mut validation = SchemaValidation::new(SchemaValidationConfiguration::Analysis);
                    let number = CelValue::Double(1.0);
                    let compiled = validation.compile(&chain(LINKS, text, &bare)).expect("the schema compiles");
                    assert!(!compiled.validate(&number).expect("the validation finishes").valid);
                    let compiled = validation.compile(&chain(LINKS, text, &within)).expect("the schema compiles");
                    assert!(!compiled.validate(&number).expect("the validation finishes").valid);
                    let missing = validation.compile(&chain(LINKS, r##"{ "$ref": "#/$defs/Gone" }"##, &within)).err();
                    assert_eq!(missing.as_deref(), Some("can't resolve reference #/$defs/Gone from id #"));
                    let closed = validation.compile(&chain(LINKS, r##"{ "$ref": "#/$defs/D0" }"##, &bare)).err();
                    assert_eq!(closed.as_deref(), Some(NESTING_OVERFLOW));
                })
                .expect("the thread starts")
                .join()
                .expect("the compiles return")
        });
    }

    /// A list nested `depth` deep around `leaf`, built without recursion.
    fn nested(depth: usize, leaf: CelValue) -> CelValue {
        (0..depth).fold(leaf, |inner, _| CelValue::List(vec![inner].into_iter().collect::<telorun_cel_value::CelList>()))
    }

    #[test]
    fn a_value_of_any_depth_is_validated_on_a_small_stack() {
        const DEPTH: usize = 5_000;
        let mut locating = SchemaValidation::new(SchemaValidationConfiguration::Locating);
        let unique = locating.compile(&serde_json::json!({ "uniqueItems": true })).expect("the schema compiles");
        let twins = CelValue::List(vec![nested(DEPTH, CelValue::Double(1.0)), nested(DEPTH, CelValue::Double(1.0))].into_iter().collect());
        let mut primary = SchemaValidation::new(SchemaValidationConfiguration::Primary);
        let chain_schema = serde_json::json!({
            "type": "object",
            "properties": { "next": { "$ref": "#" }, "after": { "x-telo-type": "Telo.Duration", "default": "1s" } }
        });
        let chain = primary.compile(&chain_schema).expect("the schema compiles");
        let mut linked = CelValue::Record(telorun_cel_value::CelRecord::new());
        for _ in 0..DEPTH {
            let mut record = telorun_cel_value::CelRecord::new();
            record.insert("next", linked);
            linked = CelValue::Record(record);
        }
        // Nothing is held per level on the native stack: a debug build's constant frames
        // need under 96 KiB, where a recursive walk five thousand deep needs megabytes.
        std::thread::scope(|scope| {
            std::thread::Builder::new()
                .stack_size(128 << 10)
                .spawn_scoped(scope, || {
                    // Deep equality, the verbose error's copy of the value, the value read
                    // back and the view released.
                    let judged = unique.validate(&twins).expect("the validation finishes");
                    assert!(!judged.valid);
                    assert_eq!(judged.errors.len(), 1);
                    assert_eq!(judged.errors[0].message, "must NOT have duplicate items (items ## 0 and 1 are identical)");
                    assert!(judged.errors[0].data.is_some());
                    assert!(judged.value == twins);
                    // Filling each level's decoded default reaches the walk's bound.
                    assert_eq!(chain.validate(&linked).map(|validation| validation.valid), Err(NESTING_OVERFLOW.to_string()));
                })
                .expect("the thread starts")
                .join()
                .expect("the validations return")
        });
    }
}
