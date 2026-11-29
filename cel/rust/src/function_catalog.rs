//! Loading the function catalog into an environment — `function-catalog.ts`.
//!
//! The catalog is the dialect: the functions a manifest may call beside CEL's own library.
//! It is data — `cel/nodejs/src/signatures/function-catalog.json`, the file the Node engine
//! reads, read here in place at build time and parsed once per process — registered
//! through the public [`CelEnvironment::register_function`], so a host may leave it out,
//! replace a signature or remove a name, and nothing in the engine behaves differently for
//! it. What each function does is `catalog_runtime.rs`, keyed by the same dispatch key.
//!
//! A declared signature with no implementation, a guard the data claims and the runtime
//! lacks, a signature the environment refuses and a file this engine cannot read are
//! defects of the engine, never of an input, and panic naming the entry, as the standard
//! library's do. Recorded against `@telorun/cel` 0.129.0 at `2ee5ef49` under Node v24.21.0
//! (V8 13.6.233.17-node.53, ICU 78.3, tz 2026c), with d3-format 3.1.2, `uuid` 14.0.1 and
//! re2js 2.8.3.
//!
//! Node items with no twin: none.

use std::sync::{Arc, LazyLock};

use telorun_cel_value::json_quote;

use crate::catalog_libraries::{catalog_function_supply, CatalogFunctionSupply, CatalogLibrary};
use crate::catalog_runtime::{catalog_implementation, catalog_literal_check, CelCatalogHandlers};
use crate::environment::CelEnvironment;
use crate::cel_expression::{parse_expression, ParseExpressionOptions};
use crate::cel_type::{assignable, format_type, CelType};
use crate::function_deprecation::{deprecation_refusal, replace_idents, FunctionDeprecation};
use crate::root_references::root_references;
use crate::serializer::serialize_tree;
use crate::syntax_tree::CelNode;
use crate::json_text_scan::read_json_text;
use crate::json_value::JsonValue;
use crate::signature::{parse_signature, signature_key, FunctionMetadata};

const CATALOG_TEXT: &str = include_str!("../../nodejs/src/signatures/function-catalog.json");

/// The generation of the catalog's data, which the file itself declares.
pub const FUNCTION_CATALOG_GENERATION: u32 = 1;

const ORIGIN: &str = "function-catalog";

/// One function of the catalog, as a listing prints it.
#[derive(Clone, PartialEq, Eq, Debug)]
pub struct CatalogFunction {
    pub name: String,
    /// The signature a human reads: an optional parameter is written `fn(string?)` and
    /// registers one signature per arity.
    pub signature: String,
    /// Every signature the function registers, in registration order.
    pub signatures: Vec<String>,
    pub category: String,
    pub summary: String,
    /// False where two calls with the same arguments may answer differently.
    pub deterministic: bool,
    /// Whether the implementation is the host's rather than the engine's.
    pub host_backed: bool,
    /// The versioned library a host-backed or non-deterministic function belongs to, and the
    /// version it joined at; `None` on a pure function.
    pub library: Option<CatalogLibrary>,
    /// Whether the function refuses an argument written as a literal, at check.
    pub checks_literal_arguments: bool,
    /// Present on a function that should no longer be written.
    pub deprecated: Option<CatalogDeprecation>,
}

/// A deprecated catalog function: why, and per signature the CEL written in its place, in
/// which `_0`, `_1`, … are the call's values and a named placeholder (`_now`) a value the
/// host supplies an expression for at registration.
#[derive(Clone, PartialEq, Eq, Debug)]
pub struct CatalogDeprecation {
    pub reason: String,
    /// Each of the entry's signatures with its replacement, in the data's order.
    pub replaced_by: Vec<(String, String)>,
}

/// A named placeholder the catalog's replacements may read: its type and what it stands for.
#[derive(Clone, PartialEq, Eq, Debug)]
pub struct CatalogPlaceholder {
    pub name: String,
    pub r#type: String,
    pub summary: String,
}

struct CatalogData {
    categories: Vec<String>,
    placeholders: Vec<CatalogPlaceholder>,
    /// Every function as listed with no placeholder supplied: no deprecation.
    functions: Vec<CatalogFunction>,
    /// Beside each function, its deprecation as the data writes it.
    deprecations: Vec<Option<CatalogDeprecation>>,
}

/// Reads one member of the data, naming where it stands when it is not there.
struct Field<'a> {
    value: &'a JsonValue,
    path: String,
}

impl<'a> Field<'a> {
    fn get(&self, key: &str) -> Field<'a> {
        self.find(key).unwrap_or_else(|| panic!("the function catalog's {} has no {key:?}", self.path))
    }

    fn find(&self, key: &str) -> Option<Field<'a>> {
        match self.value {
            JsonValue::Object(entries) => {
                entries.get(key).map(|value| Field { value: &**value, path: format!("{}.{key}", self.path) })
            }
            _ => panic!("the function catalog's {} is not an object", self.path),
        }
    }

    fn items(&self) -> Vec<Field<'a>> {
        match self.value {
            JsonValue::Array(items) => items
                .iter()
                .enumerate()
                .map(|(at, value)| Field { value: &**value, path: format!("{}[{at}]", self.path) })
                .collect(),
            _ => panic!("the function catalog's {} is not an array", self.path),
        }
    }

    fn keys(&self) -> Vec<String> {
        match self.value {
            JsonValue::Object(entries) => entries.iter().map(|(key, _)| key.to_string()).collect(),
            _ => panic!("the function catalog's {} is not an object", self.path),
        }
    }

    fn entries(&self) -> Vec<(String, String)> {
        match self.value {
            JsonValue::Object(entries) => entries
                .iter()
                .map(|(key, _)| (key.to_string(), self.get(key).text()))
                .collect(),
            _ => panic!("the function catalog's {} is not an object", self.path),
        }
    }

    fn text(&self) -> String {
        match self.value {
            JsonValue::String(text) => text.clone(),
            _ => panic!("the function catalog's {} is not a string", self.path),
        }
    }

    fn flag(&self) -> bool {
        match self.value {
            JsonValue::Bool(flag) => *flag,
            _ => panic!("the function catalog's {} is not a boolean", self.path),
        }
    }
}

fn read_catalog() -> CatalogData {
    let root_value = read_json_text(CATALOG_TEXT).unwrap_or_else(|cause| panic!("the function catalog is not JSON: {cause}"));
    let root = Field { value: &root_value, path: "file".into() };
    match root.get("generation").value {
        JsonValue::Number(generation) if *generation == f64::from(FUNCTION_CATALOG_GENERATION) => {}
        _ => panic!("the function catalog's generation is not {FUNCTION_CATALOG_GENERATION}"),
    }
    // Nothing in the file is cel-spec's, declared once for the whole file, with its reason.
    assert!(!root.get("spec").flag(), "the function catalog declares itself cel-spec's");
    assert!(!root.get("reason").text().is_empty(), "the function catalog gives no reason for its spec flag");
    let functions = root
        .get("functions")
        .items()
        .iter()
        .map(|entry| CatalogFunction {
            name: entry.get("name").text(),
            signature: entry.get("signature").text(),
            signatures: entry.get("signatures").items().iter().map(Field::text).collect(),
            category: entry.get("category").text(),
            summary: entry.get("summary").text(),
            deterministic: entry.get("deterministic").flag(),
            host_backed: entry.get("hostBacked").flag(),
            library: entry.find("library").map(|library| CatalogLibrary {
                name: library.get("name").text(),
                version: match library.get("version").value {
                    JsonValue::Number(version) if *version >= 1.0 && version.fract() == 0.0 => *version as u32,
                    _ => panic!("the function catalog's {} is not a positive integer", library.get("version").path),
                },
            }),
            checks_literal_arguments: entry.find("checksLiteralArguments").is_some_and(|flag| flag.flag()),
            deprecated: None,
        })
        .collect();
    let deprecations = root
        .get("functions")
        .items()
        .iter()
        .map(|entry| {
            entry.find("deprecated").map(|deprecated| CatalogDeprecation {
                reason: deprecated.get("reason").text(),
                replaced_by: deprecated.get("replacedBy").entries(),
            })
        })
        .collect();
    let placeholders = root
        .get("placeholders")
        .keys()
        .into_iter()
        .map(|name| {
            let declared = root.get("placeholders").get(&name);
            CatalogPlaceholder { r#type: declared.get("type").text(), summary: declared.get("summary").text(), name }
        })
        .collect();
    CatalogData { categories: root.get("categories").items().iter().map(Field::text).collect(), placeholders, functions, deprecations }
}

static CATALOG: LazyLock<CatalogData> = LazyLock::new(read_catalog);

/// The categories the catalog groups its functions under, for a grouped listing.
pub fn catalog_categories() -> &'static [String] {
    &CATALOG.categories
}

/// The catalog, as the one surface a listing reads, with no placeholder supplied: so no
/// deprecation is listed — Node's `functionCatalog()`.
pub fn function_catalog() -> &'static [CatalogFunction] {
    &CATALOG.functions
}

/// The catalog listed with the host's placeholders — Node's `functionCatalog({ placeholders })`:
/// each deprecation substituted, listed only for the signatures whose placeholders it supplies.
pub fn function_catalog_with(placeholders: &[(String, String)]) -> Vec<CatalogFunction> {
    let supplied = supplied_placeholders(placeholders);
    CATALOG
        .functions
        .iter()
        .zip(&CATALOG.deprecations)
        .map(|(entry, deprecation)| CatalogFunction {
            deprecated: deprecation.as_ref().and_then(|deprecation| {
                let replaced_by: Vec<(String, String)> = deprecation
                    .replaced_by
                    .iter()
                    .filter_map(|(signature, template)| {
                        substituted_replacement(template, &supplied).map(|replacement| (signature.clone(), replacement))
                    })
                    .collect();
                (!replaced_by.is_empty()).then(|| CatalogDeprecation { reason: deprecation.reason.clone(), replaced_by })
            }),
            ..entry.clone()
        })
        .collect()
}

/// The named placeholders the catalog's replacements may read.
pub fn catalog_placeholders() -> &'static [CatalogPlaceholder] {
    &CATALOG.placeholders
}

/// Named placeholders are `_` and a lowercase letter; `_0`, `_1`, … are the call's values.
fn is_named_placeholder(name: &str) -> bool {
    let mut chars = name.chars();
    chars.next() == Some('_')
        && chars.next().is_some_and(|first| first.is_ascii_lowercase())
        && name.chars().all(|ch| ch.is_ascii_alphanumeric() || ch == '_')
}

fn parsed(source: &str) -> Result<Arc<CelNode>, String> {
    let read = parse_expression(source, &ParseExpressionOptions::default()).map_err(|cause| cause.to_string())?;
    match read.diagnostic {
        Some(diagnostic) => Err(diagnostic.message),
        None => Ok(read.root),
    }
}

/// The host's expressions, read; one that does not read is a host defect and panics.
fn supplied_placeholders(placeholders: &[(String, String)]) -> Vec<(String, Arc<CelNode>)> {
    placeholders
        .iter()
        .map(|(name, source)| {
            let root = parsed(source).unwrap_or_else(|message| {
                panic!("the catalog placeholder {name}'s expression {} does not read: {message}", json_quote(source))
            });
            (name.clone(), root)
        })
        .collect()
}

fn named_placeholders_of(root: &CelNode) -> Vec<String> {
    root_references(root).into_iter().filter(|name| is_named_placeholder(name)).collect()
}

/// A replacement with the host's expressions in place of its named placeholders, or `None`
/// when the host supplies not every one it reads.
fn substituted_replacement(template: &str, supplied: &[(String, Arc<CelNode>)]) -> Option<String> {
    let root = parsed(template).expect("a catalog replacement reads");
    let lookup = |name: &str| supplied.iter().find(|(held, _)| held == name).map(|(_, node)| node.clone());
    if !named_placeholders_of(&root).iter().all(|name| lookup(name).is_some()) {
        return None;
    }
    let replaced = replace_idents(&root, &|ident| if ident.absolute { None } else { lookup(&ident.name) });
    Some(serialize_tree(&replaced).expect("a substituted catalog replacement writes"))
}

static REPLACEMENT_PROBLEMS: LazyLock<Vec<String>> =
    LazyLock::new(|| replacement_problems_of(&CATALOG.deprecations, &CATALOG.placeholders));

/// What is wrong with the catalog's replacements, as data — Node's `catalogReplacementProblems`:
/// each must read, name only declared named placeholders and the call's own values, and
/// type-check — the call's values as the signature's parameter types, a named placeholder as
/// its declared type — to a type the signature's return admits.
pub fn catalog_replacement_problems() -> &'static [String] {
    &REPLACEMENT_PROBLEMS
}

/// [`catalog_replacement_problems`] over the entries, deprecations and declarations given.
pub fn replacement_problems_of(
    deprecations: &[Option<CatalogDeprecation>],
    placeholders: &[CatalogPlaceholder],
) -> Vec<String> {
    let mut problems = Vec::new();
    let mut scratch = CelEnvironment::default();
    register_function_catalog(&mut scratch, RegisterCatalogOptions::default());
    for deprecation in deprecations.iter().flatten() {
        for (signature, template) in &deprecation.replaced_by {
            let read = parse_signature(signature, None).expect("a catalog signature reads");
            let as_function = FunctionDeprecation { reason: deprecation.reason.clone(), replaced_by: template.clone() };
            if let Some(refusal) = deprecation_refusal(&read, &as_function) {
                problems.push(format!("the catalog's {signature}: {refusal}"));
                continue;
            }
            let root = parsed(template).expect("a replacement the refusal admitted reads");
            let named = named_placeholders_of(&root);
            let undeclared: Vec<&str> =
                named.iter().filter(|name| !placeholders.iter().any(|held| &held.name == *name)).map(String::as_str).collect();
            if !undeclared.is_empty() {
                problems.push(format!(
                    "the catalog's {signature}: its replacement names {}, which the catalog does not declare",
                    undeclared.join(", ")
                ));
                continue;
            }
            let mut site = scratch.clone();
            let values: Vec<CelType> = read.receiver.iter().cloned().chain(read.parameters.iter().cloned()).collect();
            for (at, ty) in values.into_iter().enumerate() {
                site.register_variable(&format!("_{at}"), ty, None).expect("a value's type registers");
            }
            for name in &named {
                let declared = placeholders.iter().find(|held| &held.name == name).expect("declared");
                site.register_variable(name, declared.r#type.as_str(), None).expect("a placeholder's type registers");
            }
            let checked = site.check(template);
            if !checked.valid {
                let first = checked.diagnostics.iter().find(|diagnostic| !diagnostic.warning).expect("an error");
                problems.push(format!("the catalog's {signature}: its replacement does not check: {}", first.message));
            } else if !assignable(&checked.ty, &read.returns) {
                problems.push(format!(
                    "the catalog's {signature}: its replacement is {}, and the call answers {}",
                    checked.type_name,
                    format_type(&read.returns, false)
                ));
            }
        }
    }
    problems
}

/// Every signature the catalog registers, in registration order.
pub fn catalog_signatures() -> Vec<String> {
    CATALOG.functions.iter().flat_map(|entry| entry.signatures.iter().cloned()).collect()
}

/// What [`register_function_catalog`] registers with.
#[derive(Clone, Default, Debug)]
pub struct RegisterCatalogOptions {
    /// The host's implementations of its nine functions. One left out still registers, so
    /// a call to it type-checks, and evaluating it answers `unbound_function` naming it.
    pub handlers: CelCatalogHandlers,
    /// CEL source per named placeholder (`_now`, …): a deprecated signature registers
    /// deprecated only where every named placeholder its replacement reads is here.
    pub placeholders: Vec<(String, String)>,
    /// The libraries the environment supplies, `name` at `version`: a function of a library
    /// not named, or named at an earlier version than the function joined at, is not
    /// registered. `None` registers every function.
    pub libraries: Option<Vec<(String, u32)>>,
}

/// Registers the catalog onto an environment through its public registration surface,
/// each signature with its determinism, whether the host backs it, its summary as its
/// description, the origin `function-catalog`, and its literal guard where it declares one.
pub fn register_function_catalog(environment: &mut CelEnvironment, options: RegisterCatalogOptions) {
    let supplied = supplied_placeholders(&options.placeholders);
    if !supplied.is_empty() {
        if let Some(problem) = catalog_replacement_problems().first() {
            panic!("{problem}");
        }
    }
    for (entry, deprecation) in CATALOG.functions.iter().zip(&CATALOG.deprecations) {
        if let Some(libraries) = &options.libraries {
            if catalog_function_supply(&entry.name, libraries, &CATALOG.functions) != CatalogFunctionSupply::Supplied {
                continue;
            }
        }
        let check = if entry.checks_literal_arguments {
            Some(catalog_literal_check(&entry.name).unwrap_or_else(|| {
                panic!("the catalog declares that {} checks its literal arguments, and no guard answers for it", entry.name)
            }))
        } else {
            None
        };
        for signature in &entry.signatures {
            let parsed = parse_signature(signature, None)
                .unwrap_or_else(|cause| panic!("the catalog's {signature:?} does not read: {cause}"));
            let key = signature_key(&parsed);
            let implementation = catalog_implementation(&key, &options.handlers)
                .unwrap_or_else(|| panic!("the catalog declares {signature} and nothing implements {key}"));
            let metadata = FunctionMetadata {
                implementation: Some(implementation),
                check_arguments: check.clone(),
                deterministic: entry.deterministic,
                host_backed: entry.host_backed,
                description: Some(entry.summary.clone()),
                origin: Some(ORIGIN.into()),
                deprecated: deprecation.as_ref().and_then(|deprecated| {
                    let template = deprecated
                        .replaced_by
                        .iter()
                        .find(|(written, _)| written == signature)
                        .map(|(_, replacement)| replacement.as_str())
                        .unwrap_or_else(|| {
                            panic!("the catalog deprecates {} and names no replacement for {signature}", entry.name)
                        });
                    substituted_replacement(template, &supplied)
                        .map(|replaced_by| FunctionDeprecation { reason: deprecated.reason.clone(), replaced_by })
                }),
                ..FunctionMetadata::default()
            };
            environment
                .register_function(signature.as_str(), metadata)
                .unwrap_or_else(|cause| panic!("the catalog's {signature:?} is refused: {cause}"));
        }
    }
}
