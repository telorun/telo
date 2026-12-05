//! The command-line bindings a root Application's entries declare. Mirrors the
//! `bindings` half of `../../nodejs/src/application-arguments.ts` — the half the
//! application contract reads; the binding issues (`ARG_BINDING_INVALID`,
//! `ARG_BINDING_ON_SECRET`) and the usage notation have no twin here yet.

use serde_json::{Map, Value};

/// The block an `arg:` binding belongs to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ArgBindingBlock {
    Variables,
    Ports,
}

/// How a binding is reached on the command line.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ArgBindingForm {
    Flag { flag: String, short: Option<String> },
    Position(u64),
}

/// One entry's `arg:` binding, read as the runtime reads it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ArgBinding {
    pub block: ArgBindingBlock,
    pub name: String,
    pub form: ArgBindingForm,
}

const SCALAR_TYPES: [&str; 4] = ["string", "integer", "number", "boolean"];
const ARG_NEGATION_PREFIX: &str = "no-";
const RESERVED_ARG_FLAGS: [&str; 1] = ["help"];

/// `^[A-Za-z0-9][A-Za-z0-9-]*$`.
fn is_flag(text: &str) -> bool {
    let mut chars = text.chars();
    chars.next().is_some_and(|c| c.is_ascii_alphanumeric()) && chars.all(|c| c.is_ascii_alphanumeric() || c == '-')
}

/// `^[A-Za-z]$`.
fn is_short(text: &str) -> bool {
    let mut chars = text.chars();
    chars.next().is_some_and(|c| c.is_ascii_alphabetic()) && chars.next().is_none()
}

/// One token's type as `(scalar, repeated)`, or none when the entry's type cannot
/// take a command-line value. A port is implicitly an integer.
fn value_type(block: ArgBindingBlock, entry: &Map<String, Value>) -> Option<(&str, bool)> {
    if block == ArgBindingBlock::Ports {
        return Some(("integer", false));
    }
    match entry.get("type").and_then(Value::as_str) {
        Some(scalar) if SCALAR_TYPES.contains(&scalar) => Some((scalar, false)),
        Some("array") => entry
            .get("items")
            .and_then(Value::as_object)
            .and_then(|items| items.get("type"))
            .and_then(Value::as_str)
            .filter(|scalar| SCALAR_TYPES.contains(scalar))
            .map(|scalar| (scalar, true)),
        _ => None,
    }
}

fn flag_binding(
    block: ArgBindingBlock,
    name: &str,
    (scalar, repeated): (&str, bool),
    flag: &str,
    short: Option<&str>,
) -> Option<ArgBinding> {
    if !is_flag(flag) || flag.starts_with(ARG_NEGATION_PREFIX) || RESERVED_ARG_FLAGS.contains(&flag) {
        return None;
    }
    if repeated && scalar == "boolean" {
        return None;
    }
    Some(ArgBinding {
        block,
        name: name.to_string(),
        form: ArgBindingForm::Flag { flag: flag.to_string(), short: short.map(str::to_string) },
    })
}

fn read_binding(block: ArgBindingBlock, name: &str, entry: &Map<String, Value>) -> Option<ArgBinding> {
    let token = value_type(block, entry)?;
    match entry.get("arg")? {
        Value::String(flag) => flag_binding(block, name, token, flag, None),
        Value::Object(arg) if arg.contains_key("position") => {
            let position = arg.get("position").and_then(Value::as_f64).filter(|p| *p >= 0.0 && p.fract() == 0.0)?;
            if token.0 == "boolean" {
                return None;
            }
            Some(ArgBinding { block, name: name.to_string(), form: ArgBindingForm::Position(position as u64) })
        }
        Value::Object(arg) => {
            let flag = arg.get("flag").and_then(Value::as_str)?;
            let short = match arg.get("short") {
                None => None,
                Some(Value::String(short)) if is_short(short) => Some(short.as_str()),
                Some(_) => return None,
            };
            flag_binding(block, name, token, flag, short)
        }
        _ => None,
    }
}

/// The bindings the entries of a root Application declare: flags in declaration order,
/// then positions in ascending order, the first binding of a position kept. A malformed
/// binding is left out.
pub fn read_application_arguments(module_doc: &Value) -> Vec<ArgBinding> {
    let mut bindings = Vec::new();
    let Some(doc) = module_doc.as_object() else { return bindings };
    for (key, block) in [("variables", ArgBindingBlock::Variables), ("ports", ArgBindingBlock::Ports)] {
        let Some(entries) = doc.get(key).and_then(Value::as_object) else { continue };
        for (name, entry) in entries {
            let Some(entry) = entry.as_object().filter(|entry| entry.contains_key("arg")) else { continue };
            if let Some(binding) = read_binding(block, name, entry) {
                bindings.push(binding);
            }
        }
    }
    let mut positions: Vec<ArgBinding> = Vec::new();
    for binding in &bindings {
        if let ArgBindingForm::Position(at) = binding.form {
            if !positions.iter().any(|kept| kept.form == ArgBindingForm::Position(at)) {
                positions.push(binding.clone());
            }
        }
    }
    positions.sort_by_key(|binding| match binding.form {
        ArgBindingForm::Position(at) => at,
        ArgBindingForm::Flag { .. } => 0,
    });
    bindings.retain(|binding| matches!(binding.form, ArgBindingForm::Flag { .. }));
    bindings.extend(positions);
    bindings
}
