//! Which calls bind a name, and where that name is in scope — `comprehension-bindings.ts`.
//!
//! The comprehension macros and `cel.bind` introduce identifiers that are written as
//! ordinary arguments: in `xs.map(i, i + 1)` the first `i` declares a name and the second
//! reads it, and `m.all(k, v, v > 0)` declares two. Nothing expands these calls in the
//! front end, so the names an expression reads from its environment cannot be found without
//! knowing this.
//!
//! It is data — the macro catalog, `cel/nodejs/src/signatures/macros.json`, the file the
//! Node engine reads, read here in place at build time and parsed once per process — so
//! every consumer accounts for exactly the same forms. An arity the catalog does not list
//! binds nothing. A file this engine cannot read is a defect of the engine, and panics
//! naming the entry.

use std::sync::LazyLock;

use crate::json_text_scan::read_json_text;
use crate::json_value::JsonValue;
use crate::syntax_tree::CelNode;

const MACROS_TEXT: &str = include_str!("../../nodejs/src/signatures/macros.json");

/// The generation of the macro catalog, which the file itself declares.
pub const MACRO_CATALOG_GENERATION: u32 = 1;

/// Where a macro's call form is written.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum MacroForm {
    /// On a value: `xs.all(e, p)`.
    Receiver,
    /// As a global: `has(a.b)`.
    Global,
    /// On a reserved namespace: `cel.bind(n, v, b)`.
    Namespace,
}

/// What a receiver macro is written on.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum MacroReceiver {
    List,
    Map,
    Optional,
}

/// The library a macro comes from; every one is always on but `Optional`.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum MacroLibrary {
    CelSpec,
    Optional,
    Bindings,
    TwoVariableComprehensions,
}

/// One macro form of the catalog, by name and arity.
#[derive(Clone, PartialEq, Eq, Debug)]
pub struct MacroDefinition {
    pub name: String,
    pub form: MacroForm,
    /// The reserved namespace a `Namespace` form is written on.
    pub namespace: Option<String>,
    pub arity: usize,
    /// The argument positions that declare a name.
    pub variables: Vec<usize>,
    /// The argument positions evaluated with those names in scope.
    pub scoped: Vec<usize>,
    pub receivers: Vec<MacroReceiver>,
    /// How each receiver's form reads, for display.
    pub signatures: Vec<String>,
    pub library: MacroLibrary,
    pub summary: String,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct ComprehensionBinding {
    /// The arguments that are the bound names, in order.
    pub variables: &'static [usize],
    /// The arguments evaluated with those names in scope.
    pub scoped_arguments: &'static [usize],
}

/// Every macro the engines expand, in the catalog's order.
pub static MACRO_DEFINITIONS: LazyLock<Vec<MacroDefinition>> = LazyLock::new(read_catalog);

/// Every form that binds a value into a body, as the table keys them — the receiver macros,
/// then `cel.bind`. The catalog is the only enumeration of them there is.
pub static BINDING_FORMS: LazyLock<Vec<String>> = LazyLock::new(|| {
    let binding = |form: MacroForm| {
        MACRO_DEFINITIONS.iter().filter(move |macro_| macro_.form == form && !macro_.variables.is_empty())
    };
    binding(MacroForm::Receiver)
        .map(|macro_| format!("{}/{}", macro_.name, macro_.arity))
        .chain(binding(MacroForm::Namespace).map(|macro_| {
            format!("{}.{}/{}", macro_.namespace.as_deref().unwrap_or_default(), macro_.name, macro_.arity)
        }))
        .collect()
});

fn binding_of(macro_: &'static MacroDefinition) -> Option<ComprehensionBinding> {
    (!macro_.variables.is_empty())
        .then_some(ComprehensionBinding { variables: &macro_.variables, scoped_arguments: &macro_.scoped })
}

pub fn receiver_macro_binding(name: &str, arity: usize) -> Option<ComprehensionBinding> {
    MACRO_DEFINITIONS
        .iter()
        .find(|macro_| macro_.form == MacroForm::Receiver && macro_.name == name && macro_.arity == arity)
        .and_then(binding_of)
}

pub fn namespace_macro_binding(namespace: &str, name: &str, arity: usize) -> Option<ComprehensionBinding> {
    MACRO_DEFINITIONS
        .iter()
        .find(|macro_| {
            macro_.form == MacroForm::Namespace
                && macro_.namespace.as_deref() == Some(namespace)
                && macro_.name == name
                && macro_.arity == arity
        })
        .and_then(binding_of)
}

/// The names a binding call declares, in order — or nothing when an argument at a binding
/// position is not a name, which the macro-shape pass reports.
pub fn bound_names(args: &[std::sync::Arc<CelNode>], binding: ComprehensionBinding) -> Option<Vec<&str>> {
    binding
        .variables
        .iter()
        .map(|at| match args.get(*at).map(|argument| &**argument) {
            Some(CelNode::Ident(ident)) => Some(ident.name.as_str()),
            _ => None,
        })
        .collect()
}

fn read_catalog() -> Vec<MacroDefinition> {
    let root = read_json_text(MACROS_TEXT).unwrap_or_else(|cause| panic!("the macro catalog is not JSON: {cause}"));
    match field(&root, "generation", "file") {
        JsonValue::Number(generation) if *generation == f64::from(MACRO_CATALOG_GENERATION) => {}
        _ => panic!("the macro catalog's generation is not {MACRO_CATALOG_GENERATION}"),
    }
    let JsonValue::Array(entries) = field(&root, "macros", "file") else { panic!("the macro catalog's macros is not an array") };
    entries.iter().enumerate().map(|(at, entry)| macro_definition(entry, &format!("macros[{at}]"))).collect()
}

fn field<'v>(value: &'v JsonValue, key: &str, at: &str) -> &'v JsonValue {
    match value {
        JsonValue::Object(entries) => entries.get(key).unwrap_or_else(|| panic!("the macro catalog's {at} has no {key:?}")),
        _ => panic!("the macro catalog's {at} is not an object"),
    }
}

fn text(value: &JsonValue, at: &str) -> String {
    match value {
        JsonValue::String(text) => text.clone(),
        _ => panic!("the macro catalog's {at} is not a string"),
    }
}

fn items<'v>(value: &'v JsonValue, at: &str) -> &'v [std::sync::Arc<JsonValue>] {
    match value {
        JsonValue::Array(items) => items,
        _ => panic!("the macro catalog's {at} is not an array"),
    }
}

fn position(value: &JsonValue, at: &str) -> usize {
    match value {
        JsonValue::Number(number) if number.fract() == 0.0 && *number >= 0.0 => *number as usize,
        _ => panic!("the macro catalog's {at} is not a position"),
    }
}

fn macro_definition(entry: &JsonValue, at: &str) -> MacroDefinition {
    let positions =
        |key: &str| items(field(entry, key, at), at).iter().map(|value| position(value, &format!("{at}.{key}"))).collect();
    let form = match text(field(entry, "form", at), at).as_str() {
        "receiver" => MacroForm::Receiver,
        "global" => MacroForm::Global,
        "namespace" => MacroForm::Namespace,
        other => panic!("the macro catalog's {at} has the form {other:?}"),
    };
    let receivers = items(field(entry, "receivers", at), at)
        .iter()
        .map(|value| match text(value, at).as_str() {
            "list" => MacroReceiver::List,
            "map" => MacroReceiver::Map,
            "optional" => MacroReceiver::Optional,
            other => panic!("the macro catalog's {at} is written on {other:?}"),
        })
        .collect();
    let library = match text(field(entry, "library", at), at).as_str() {
        "cel-spec" => MacroLibrary::CelSpec,
        "optional" => MacroLibrary::Optional,
        "bindings" => MacroLibrary::Bindings,
        "two-variable-comprehensions" => MacroLibrary::TwoVariableComprehensions,
        other => panic!("the macro catalog's {at} is of the library {other:?}"),
    };
    let namespace = match entry {
        JsonValue::Object(entries) => entries.get("namespace").map(|value| text(value, at)),
        _ => None,
    };
    MacroDefinition {
        name: text(field(entry, "name", at), at),
        form,
        namespace,
        arity: position(field(entry, "arity", at), at),
        variables: positions("variables"),
        scoped: positions("scoped"),
        receivers,
        signatures: items(field(entry, "signatures", at), at).iter().map(|value| text(value, at)).collect(),
        library,
        summary: text(field(entry, "summary", at), at),
    }
}
