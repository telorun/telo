//! A dialect row driven through its tag engine's own seams — the twin of
//! `templating/nodejs/tests/cel-conformance-dialect.ts`: `analyze` in the dialect
//! environment plus the row's declarations, functions and module names; then `compile` and
//! evaluation without the declarations, the row's bindings as the activation and its module
//! functions as the dispatch table.
//!
//! A module name is a namespace on the environment, declared open with what the row says
//! the host knows about each qualified function, because whether such a call reaches a
//! function at all is the analyzer's verdict and never this engine's.
//!
//! The rows are read as JSON values and the answer is built as one, so a row compares with
//! the deep equality of `serde_json`'s map, which ignores key order.
//!
//! Node items with no twin: `AsyncLocalStorage` — a row is evaluated on one thread, and the
//! handler refusals it meets are kept per thread.

#![allow(dead_code)]

use std::cell::RefCell;
use std::collections::HashSet;
use std::sync::{Arc, Mutex};

use serde_json::{json, Map, Value};
use telo_templating::cel::value_types::register_value_types;
use telo_templating::{
    build_cel_environment, build_cel_language_environment, AnalyzeEnv, CallError, CelEngine, CelHandlers, CompileEnv,
    CompileOutcome, InterpolateEngine, ModuleCallDispatch, ModuleCallFlagValues, ModuleFunction, SqlEngine,
    TemplatingEngine,
};
use telorun_cel::{
    read_json_text, catalog_implementation, catalog_literal_check, function_catalog, parse_signature, signature_key, CatalogRefusal,
    CelCallContext, CelEnvironment, FieldDeclaration, FunctionMetadata, JsonSchemaDocument, NamespaceFunctionDeclaration,
    NamespaceOptions, NominalTypeDefinition, PropertyMap, SchemaTypeAnswer, SchemaTypeResolver, TypeDeclaration,
    WithheldReturns,
};
use telorun_sdk_core::value_type::{cel_type_of_value_type, value_type_of, value_types_in_order, Representation};
use telorun_cel_value::{cel_error, es_number, json_quote, CelEvaluationCode, CelValue};

use super::cel_conformance_value::{decode, encode, typed_frame_text};

/// The tags a dialect row may name.
pub const DIALECT_TAGS: [&str; 3] = ["cel", "interpolate", "sql"];

thread_local! {
    /// The typed frame's refusals of handler arguments, kept by the row evaluation they
    /// happened in.
    static HANDLER_REFUSALS: RefCell<Vec<String>> = const { RefCell::new(Vec::new()) };
}

fn frame_args(name: &str, args: &[CelValue]) -> Result<String, CatalogRefusal> {
    let mut texts = Vec::with_capacity(args.len());
    for arg in args {
        match typed_frame_text(arg) {
            Ok(text) => texts.push(text),
            Err(message) => {
                HANDLER_REFUSALS.with(|refusals| {
                    refusals.borrow_mut().push(format!(
                        "the handler '{name}' was handed a value the typed frame cannot write ({message})"
                    ))
                });
                return Err(CatalogRefusal::new(message));
            }
        }
    }
    Ok(format!("{name}({})", texts.join(", ")))
}

fn text(value: &str) -> CelValue {
    CelValue::String(value.into())
}

/// The conformance handler set, by each handler's declared result: one returning `string`
/// answers its own name and the typed-frame text of every argument it was handed (defined
/// only over values the typed frame writes), one returning `map` the one-entry map of its
/// name to the list of its arguments as it received them.
pub fn conformance_handlers() -> CelHandlers {
    let one = |name: &'static str| -> Option<Arc<dyn Fn(&str) -> Result<String, CatalogRefusal> + Send + Sync>> {
        Some(Arc::new(move |value: &str| frame_args(name, &[text(value)])))
    };
    CelHandlers {
        sha256: one("sha256"),
        md5: one("md5"),
        sha1: one("sha1"),
        sha512: one("sha512"),
        hmac: Some(Arc::new(|algorithm: &str, key: &str, message: &str| {
            frame_args("hmac", &[text(algorithm), text(key), text(message)])
        })),
        base64_encode: one("base64Encode"),
        base64_decode: one("base64Decode"),
        json: Some(Arc::new(|value: &CelValue| frame_args("json", std::slice::from_ref(value)))),
        join_path: Some(Arc::new(|base: &str, relative: &str| frame_args("joinPath", &[text(base), text(relative)]))),
        plain_schema: Some(Arc::new(|schema: &CelValue| {
            Ok(CelValue::Record([("plainSchema", CelValue::List(vec![schema.clone()].into()))].into_iter().collect()))
        })),
    }
}

/// A JSON value as ECMAScript's `JSON.stringify` writes it, where serde_json's writer
/// differs in number text (`1e21`, `123456789012345680000`).
pub fn json_text(node: &Value) -> String {
    let mut out = String::new();
    write_json(node, &mut out);
    out
}

fn write_json(node: &Value, out: &mut String) {
    match node {
        Value::Null => out.push_str("null"),
        Value::Bool(held) => out.push_str(if *held { "true" } else { "false" }),
        Value::Number(number) => out.push_str(&es_number(number.as_f64().expect("a JSON number reads as a double"))),
        Value::String(text) => out.push_str(&json_quote(text)),
        Value::Array(items) => {
            out.push('[');
            for (at, item) in items.iter().enumerate() {
                if at > 0 {
                    out.push(',');
                }
                write_json(item, out);
            }
            out.push(']');
        }
        Value::Object(object) => {
            out.push('{');
            for (at, (key, item)) in object.iter().enumerate() {
                if at > 0 {
                    out.push(',');
                }
                out.push_str(&json_quote(key));
                out.push(':');
                write_json(item, out);
            }
            out.push('}');
        }
    }
}

/// The conformance handler rule applied to the conversion each value type with members
/// implements: `string(<value>)` answers `string(<conformance text of the value>)`, so a row
/// pins what the engine hands the host's encoder rather than the encoder's text. Read off the
/// value-type entries; no type is named here.
pub fn with_conformance_conversions(mut env: CelEnvironment) -> CelEnvironment {
    for entry in value_types_in_order().filter(|entry| entry.members.is_some() && entry.representation == Representation::Instance) {
        let name = cel_type_of_value_type(entry);
        let implementation = Arc::new(|context: &CelCallContext, args: &[CelValue]| match args {
            [value] => match encode(value) {
                Ok(written) => CelValue::String(format!("string({})", json_text(&written)).into()),
                Err(message) => cel_error(CelEvaluationCode::InvalidArgument, message, context.range).into(),
            },
            _ => cel_error(CelEvaluationCode::NoMatchingOverload, "string: expected one value", context.range).into(),
        });
        env.register_function(
            format!("string({name}): string"),
            FunctionMetadata { implementation: Some(implementation), ..FunctionMetadata::default() },
        )
        .unwrap_or_else(|refusal| panic!("string({name}) cannot be bound: {refusal}"));
    }
    env
}

/// The dialect environment the rows run against, its handlers and conversions the conformance set.
pub fn conformance_environment() -> CelEnvironment {
    with_conformance_conversions(build_cel_environment(conformance_handlers()))
}

/// Every overload the catalog registers, by the signature it registers under.
pub fn catalog_overloads() -> Vec<(String, String)> {
    function_catalog()
        .iter()
        .flat_map(|entry| entry.signatures.iter().map(|signature| (entry.name.clone(), signature.clone())))
        .collect()
}

/// The dialect environment registered overload by overload, each reporting its own dispatch
/// — how a runner learns which overload a row reached. It reproduces what
/// `register_function_catalog` does through the same public registration surface, and the
/// runner holds its listing to the dialect environment's so the two cannot drift.
pub fn dispatch_tracing_environment(handlers: &CelHandlers, dispatched: Arc<Mutex<Vec<String>>>) -> CelEnvironment {
    let mut env = build_cel_language_environment();
    for entry in function_catalog() {
        let check = entry.checks_literal_arguments.then(|| {
            catalog_literal_check(&entry.name).unwrap_or_else(|| panic!("no guard answers for {}", entry.name))
        });
        for signature in &entry.signatures {
            let parsed = parse_signature(signature, None).unwrap_or_else(|cause| panic!("{signature}: {cause}"));
            let key = signature_key(&parsed);
            let implementation = catalog_implementation(&key, handlers)
                .unwrap_or_else(|| panic!("nothing implements {signature}"));
            let record = Arc::clone(&dispatched);
            let named = signature.clone();
            let traced = Arc::new(move |context: &CelCallContext, args: &[CelValue]| {
                record.lock().unwrap().push(named.clone());
                implementation(context, args)
            });
            env.register_function(
                signature.as_str(),
                FunctionMetadata {
                    implementation: Some(traced),
                    check_arguments: check.clone(),
                    deterministic: entry.deterministic,
                    host_backed: entry.host_backed,
                    description: Some(entry.summary.clone()),
                    origin: Some("function-catalog".into()),
                    ..FunctionMetadata::default()
                },
            )
            .unwrap_or_else(|refusal| panic!("{signature}: {refusal}"));
        }
    }
    register_value_types(&mut env);
    env.register_type(NominalTypeDefinition { name: "Stream".into(), base: "dyn".into(), ..Default::default() })
        .unwrap_or_else(|refusal| panic!("Stream: {refusal}"));
    env
}

/// The engine driving a tag — the one place a dialect tag is tied to an engine.
fn engine_of(tag: &str) -> &'static dyn TemplatingEngine {
    match tag {
        "cel" => &CelEngine,
        "interpolate" => &InterpolateEngine,
        "sql" => &SqlEngine,
        other => panic!("No dialect engine drives the tag '{other}'"),
    }
}

fn declaration_of(declaration: &Value) -> TypeDeclaration {
    match declaration {
        Value::String(text) => TypeDeclaration::Text(text.clone()),
        Value::Object(object) => TypeDeclaration::Fields(fields_of(object)),
        other => panic!("a declaration is a type or a field map, not {other}"),
    }
}

fn fields_of(object: &Map<String, Value>) -> PropertyMap<FieldDeclaration> {
    let Some(Value::Object(fields)) = object.get("fields") else { panic!("a record declaration carries its fields") };
    fields
        .iter()
        .map(|(name, held)| {
            let field = match held {
                Value::String(text) => FieldDeclaration::Type(text.clone()),
                Value::Object(nested) => FieldDeclaration::Fields(fields_of(nested)),
                other => panic!("a field is a type or a field map, not {other}"),
            };
            (name.as_str(), field)
        })
        .collect()
}

#[allow(unused_variables)]
fn with_functions(env: &CelEnvironment, row: &Value) -> CelEnvironment {
    let mut cloned = env.clone();
    for function in row.get("functions").and_then(Value::as_array).into_iter().flatten() {
        let signature = function["signature"].as_str().expect("a function names its signature");
        let answer: Result<CelValue, String> = match function.get("error").and_then(Value::as_str) {
            Some(message) => Err(message.into()),
            None => Ok(decode(&function["result"]).unwrap_or_else(|refusal| panic!("{signature}: {refusal}"))),
        };
        let implementation = Arc::new(move |context: &CelCallContext, args: &[CelValue]| {
            match &answer {
                Ok(value) => value.clone(),
                Err(message) => cel_error(CelEvaluationCode::InvalidArgument, message.clone(), context.range).into(),
            }
        });
        cloned
            .register_function(signature, FunctionMetadata { implementation: Some(implementation), ..FunctionMetadata::default() })
            .unwrap_or_else(|refusal| panic!("{signature}: {refusal}"));
    }
    cloned
}

/// A row's module names as open namespaces, carrying the result type and flags of every
/// qualified function the row says the host knows.
fn with_module_names(mut env: CelEnvironment, modules: Option<&Value>) -> CelEnvironment {
    let Some(modules) = modules else { return env };
    let functions = modules.get("functions").and_then(Value::as_object);
    for name in modules["names"].as_array().expect("a row's modules name some").iter().filter_map(Value::as_str) {
        let prefix = format!("{name}.");
        let declared = functions
            .into_iter()
            .flatten()
            .filter_map(|(qualified, function)| {
                let member = qualified.strip_prefix(&prefix)?;
                // A result declared as a schema is read to full depth through the
                // environment's resolver, as a context binding is.
                let returns: WithheldReturns = match function.get("resultSchema") {
                    Some(schema) => JsonSchemaDocument { node: json_value(schema), root: None }.into(),
                    None => function["returns"].as_str().expect("returns").into(),
                };
                let mut declaration = NamespaceFunctionDeclaration::withheld(member, returns);
                declaration.deterministic = function["deterministic"].as_bool().expect("deterministic");
                declaration.host_backed = function["hostBacked"].as_bool().expect("hostBacked");
                Some(declaration)
            })
            .collect();
        env.register_namespace(name, declared, NamespaceOptions { open: true })
            .unwrap_or_else(|refusal| panic!("{name}: {refusal}"));
    }
    env
}

/// The conformance host's resolver: a node declaring a value type reads as the CEL type it
/// registers in the dialect environment.
fn value_type_resolver(env: &CelEnvironment) -> SchemaTypeResolver {
    let registered: HashSet<String> = env.definitions().types.into_iter().map(|listing| listing.name).collect();
    Arc::new(move |document: &JsonSchemaDocument| {
        let telorun_cel::JsonValue::Object(node) = &*document.node else { return None };
        let declared = match node.get("x-telo-type").map(|held| &**held)? {
            telorun_cel::JsonValue::String(name) => json!({ "x-telo-type": name }),
            telorun_cel::JsonValue::Object(form) => match form.get("name").map(|held| &**held)? {
                telorun_cel::JsonValue::String(name) => json!({ "x-telo-type": { "name": name } }),
                _ => return None,
            },
            _ => return None,
        };
        let entry = value_type_of(&declared)?;
        let name = cel_type_of_value_type(entry);
        registered.contains(name).then(|| SchemaTypeAnswer::Named { name: name.to_owned(), args: Vec::new() })
    })
}

fn static_environment(env: &CelEnvironment, row: &Value) -> CelEnvironment {
    let mut options = env.options().clone();
    options.resolve_schema_type = Some(value_type_resolver(env));
    let mut cloned = env.clone_with_options(options);
    for (name, declaration) in row.get("declarations").and_then(Value::as_object).into_iter().flatten() {
        cloned
            .register_variable(name, declaration_of(declaration), None)
            .unwrap_or_else(|refusal| panic!("{name}: {refusal}"));
    }
    // Each binding of the site's context is a variable declared as its schema.
    let context = row.get("context").and_then(|context| context.get("properties")).and_then(Value::as_object);
    for (name, schema) in context.into_iter().flatten() {
        let document = JsonSchemaDocument { node: json_value(schema), root: None };
        cloned
            .register_variable(name, TypeDeclaration::Schema(document), None)
            .unwrap_or_else(|refusal| panic!("{name}: {refusal}"));
    }
    with_module_names(with_functions(&cloned, row), row.get("modules"))
}

fn module_names_of(row: &Value) -> Option<HashSet<String>> {
    row.get("modules").map(|modules| {
        modules["names"].as_array().into_iter().flatten().filter_map(Value::as_str).map(str::to_owned).collect()
    })
}

fn module_function<'r>(row: &'r Value, qualified: &str) -> Option<&'r Value> {
    row.get("modules")?.get("functions")?.get(qualified)
}

/// The static half: what the tag engine's `analyze` answers, plus the regions it reports.
pub fn analyze_dialect_row(env: &CelEnvironment, row: &Value) -> Map<String, Value> {
    let engine = engine_of(row["tag"].as_str().expect("a row names its tag"));
    let source = row["source"].as_str().expect("a row holds its source");
    let site = static_environment(env, row);
    let module_names = module_names_of(row);
    let could_name: Option<Vec<String>> = row.get("couldNameModule").map(|names| {
        names.as_array().into_iter().flatten().filter_map(Value::as_str).map(str::to_owned).collect()
    });
    let flags = |qualified: &str| {
        module_function(row, qualified).map(|function| ModuleCallFlagValues {
            deterministic: function["deterministic"].as_bool().expect("deterministic"),
            host_backed: function["hostBacked"].as_bool().expect("hostBacked"),
        })
    };
    let could_name_module = |name: &str| could_name.as_ref().is_some_and(|names| names.iter().any(|held| held == name));
    let has_modules = module_names.is_some();
    let analysis = AnalyzeEnv {
        cel_env: &site,
        roots_declared: row.get("rootsDeclared") == Some(&Value::Bool(true)),
        module_names: module_names.as_ref(),
        module_call_flags: has_modules.then_some(&flags as &dyn Fn(&str) -> Option<ModuleCallFlagValues>),
        could_name_module: could_name.is_some().then_some(&could_name_module as &dyn Fn(&str) -> bool),
    };
    let result = engine.analyze(source, &analysis);
    let mut check = Map::new();
    check.insert(
        "diagnostics".into(),
        result
            .diagnostics
            .iter()
            .map(|diagnostic| {
                let mut out = Map::new();
                out.insert("code".into(), diagnostic.code.clone().map_or(Value::Null, Value::String));
                out.insert("message".into(), Value::String(diagnostic.message.clone()));
                if let Some(fix) = &diagnostic.fix {
                    out.insert("fix".into(), json!({ "replacement": fix.replacement }));
                }
                if diagnostic.warning {
                    out.insert("severity".into(), Value::String("warning".into()));
                }
                Value::Object(out)
            })
            .collect(),
    );
    if let Some(type_name) = &result.type_name {
        check.insert("type".into(), Value::String(type_name.clone()));
    }
    check.insert(
        "calls".into(),
        result
            .calls
            .iter()
            .map(|call| {
                let mut out = Map::new();
                out.insert("name".into(), Value::String(call.name.clone()));
                out.insert("form".into(), Value::String(call.form.as_str().into()));
                if call.module_call {
                    out.insert("moduleCall".into(), Value::Bool(true));
                }
                out.insert("arity".into(), json!(call.arity));
                if let Some(arguments) = &call.arguments {
                    let arguments: Vec<Value> = arguments
                        .iter()
                        .map(|argument| {
                            let mut held = Map::new();
                            if let Some(type_name) = &argument.type_name {
                                held.insert("typeName".into(), Value::String(type_name.clone()));
                            }
                            if let Some(chain) = &argument.chain {
                                held.insert("chain".into(), json!(chain));
                            }
                            Value::Object(held)
                        })
                        .collect();
                    out.insert("arguments".into(), Value::Array(arguments));
                }
                out.insert("start".into(), json!(call.start));
                out.insert("end".into(), json!(call.end));
                if let Some(deterministic) = call.deterministic {
                    out.insert("deterministic".into(), Value::Bool(deterministic));
                }
                if let Some(host_backed) = call.host_backed {
                    out.insert("hostBacked".into(), Value::Bool(host_backed));
                }
                Value::Object(out)
            })
            .collect(),
    );
    if let Some(literal) = &result.string_literal {
        check.insert("stringLiteral".into(), Value::String(literal.clone()));
    }
    if let Some(read_types) = &result.read_types {
        check.insert("readTypes".into(), json!(read_types));
    }
    check.insert(
        "regions".into(),
        engine
            .expression_regions(source)
            .iter()
            .map(|region| json!({ "start": region.start, "end": region.end }))
            .collect(),
    );
    check
}

/// A module function's scripted failure, or the codec's refusal inside one.
#[derive(Debug)]
pub struct RowFailure {
    pub code: Option<String>,
    pub message: String,
}

/// An error as a row records it, read from the error that left the seam: its Telo code as
/// `code`, the engine's own as `celCode`, at most one of them. A code that is not a Telo
/// error code is one the format cannot record, so the row fails.
fn conformance_error(code: Option<&str>, cel_code: Option<&str>, message: &str) -> Result<Value, String> {
    if let Some(code) = code {
        let telo = code.strip_prefix("ERR_").is_some_and(|rest| {
            !rest.is_empty() && rest.bytes().all(|byte| byte.is_ascii_uppercase() || byte.is_ascii_digit() || byte == b'_')
        });
        if !telo {
            return Err(format!("the error carries the code {code:?}, which is neither a Telo error code nor the engine's own: {message}"));
        }
    }
    if code.is_some() && cel_code.is_some() {
        return Err(format!("the error carries both a Telo code and the engine's: {message}"));
    }
    Ok(json!({ "code": code, "celCode": cel_code, "message": message }))
}

/// The row's module functions as the dispatch table, each recording the call it was handed
/// before it answers as scripted.
fn dispatch_table_of(modules: &Value, dispatched: &Arc<Mutex<Vec<Value>>>) -> ModuleCallDispatch<RowFailure> {
    modules
        .get("functions")
        .and_then(Value::as_object)
        .into_iter()
        .flatten()
        .map(|(qualified, function)| {
            let name = qualified.clone();
            let function = function.clone();
            let record = Arc::clone(dispatched);
            let bound: ModuleFunction<RowFailure> = Arc::new(move |args: &[CelValue]| {
                let mut written = Vec::with_capacity(args.len());
                for arg in args {
                    written.push(encode(arg).map_err(|message| RowFailure { code: None, message })?);
                }
                record.lock().unwrap().push(json!({ "name": name, "arguments": written }));
                if let Some(error) = function.get("error") {
                    return Err(RowFailure {
                        code: error["code"].as_str().map(str::to_owned),
                        message: error["message"].as_str().expect("a scripted error has a message").into(),
                    });
                }
                let result = function
                    .get("result")
                    .unwrap_or_else(|| panic!("The module function '{name}' scripts neither a result nor an error"));
                decode(result).map_err(|message| RowFailure { code: None, message })
            });
            (qualified.clone(), bound)
        })
        .collect()
}

/// What evaluating a row answered.
pub struct Evaluation {
    /// `refs`, sorted, and `volatile` — absent where compiling failed.
    pub compiled: Option<(Vec<String>, bool)>,
    pub dispatched: Option<Vec<Value>>,
    pub outcome: Result<CelValue, Value>,
}

/// The runtime half: `compile` without declarations, then evaluation with the bindings as
/// the activation and the row's module functions as the dispatch table. A row whose
/// evaluation hands a handler a value the typed frame refuses is malformed: `Err`.
pub fn evaluate_dialect_row(env: &CelEnvironment, row: &Value) -> Result<Evaluation, String> {
    let id = row["id"].as_str().unwrap_or("?");
    let engine = engine_of(row["tag"].as_str().expect("a row names its tag"));
    let source = row["source"].as_str().expect("a row holds its source");
    let modules = row.get("modules");
    let dispatched: Arc<Mutex<Vec<Value>>> = Arc::default();
    let module_names = module_names_of(row);
    let compile_env = with_functions(env, row);
    let compiled = match engine.compile(source, &CompileEnv { cel_env: &compile_env, module_names: module_names.as_ref() }) {
        Ok(CompileOutcome::Compiled(compiled)) => compiled,
        Ok(other) => panic!("the '{}' engine compiled to {other:?}, not a compiled value", engine.name()),
        Err(error) => {
            return Ok(Evaluation {
                compiled: None,
                dispatched: modules.map(|_| Vec::new()),
                outcome: Err(conformance_error(error.code.as_deref(), error.cel_code.as_deref(), &error.message)
                    .map_err(|refusal| format!("The row '{id}' is malformed: {refusal}"))?),
            });
        }
    };
    let mut refs = compiled.refs().to_vec();
    refs.sort();
    let activation: PropertyMap<CelValue> = row
        .get("bindings")
        .and_then(Value::as_object)
        .into_iter()
        .flatten()
        .map(|(name, value)| (name.as_str(), decode(value).unwrap_or_else(|refusal| panic!("{id}: {name}: {refusal}"))))
        .collect();
    let table = modules.map(|modules| dispatch_table_of(modules, &dispatched));
    HANDLER_REFUSALS.with(|refusals| refusals.borrow_mut().clear());
    let now = row.get("now").map(|node| match decode(node) {
        Ok(CelValue::Timestamp(at)) => at,
        Ok(other) => panic!("{id}: now is {other:?}, not a timestamp"),
        Err(refusal) => panic!("{id}: now: {refusal}"),
    });
    let answered = compiled.call(&activation, table.as_ref(), now);
    let refusals = HANDLER_REFUSALS.with(|refusals| std::mem::take(&mut *refusals.borrow_mut()));
    // Read off the handler, not off what evaluation answered: an operator may absorb it.
    if let Some(refusal) = refusals.first() {
        return Err(format!("The row '{id}' is malformed: {refusal}"));
    }
    let outcome = match answered {
        Ok(value) => Ok(value),
        Err(error) => Err(match error {
            CallError::Templating(error) => conformance_error(error.code.as_deref(), error.cel_code.as_deref(), &error.message),
            CallError::Module(failure) => conformance_error(failure.code.as_deref(), None, &failure.message),
        }
        .map_err(|refusal| format!("The row '{id}' is malformed: {refusal}"))?),
    };
    let dispatched = modules.map(|_| std::mem::take(&mut *dispatched.lock().unwrap()));
    Ok(Evaluation { compiled: Some((refs, compiled.volatile())), dispatched, outcome })
}

/// What a row answers, in the shape of its `expect`.
pub fn run_dialect_row(env: &CelEnvironment, row: &Value) -> Result<Value, String> {
    let mut check = analyze_dialect_row(env, row);
    let evaluation = evaluate_dialect_row(env, row)?;
    if let Some((refs, volatile)) = evaluation.compiled {
        check.insert("refs".into(), json!(refs));
        check.insert("volatile".into(), Value::Bool(volatile));
    }
    let mut answer = Map::new();
    answer.insert("check".into(), Value::Object(check));
    if let Some(dispatched) = evaluation.dispatched {
        answer.insert("dispatched".into(), Value::Array(dispatched));
    }
    match evaluation.outcome {
        Ok(value) => {
            answer.insert("value".into(), encode(&value)?);
        }
        Err(error) => {
            answer.insert("error".into(), error);
        }
    }
    Ok(Value::Object(answer))
}

/// A JSON value as the engine holds one.
fn json_value(value: &serde_json::Value) -> Arc<telorun_cel::JsonValue> {
    read_json_text(&value.to_string()).expect("a JSON value reads as JSON text")
}
