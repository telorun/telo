use serde_json::{Map, Value};
use std::fmt;

/// What is wrong with a body: where, and what. Never carries a value, so a secret in a rejected
/// body does not reach a log.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShapeError {
    /// A JSON Pointer into the body; empty for the body itself.
    pub at: String,
    pub problem: String,
}

impl ShapeError {
    pub(crate) fn new(at: &str, problem: impl Into<String>) -> Self {
        Self { at: at.to_owned(), problem: problem.into() }
    }
}

impl fmt::Display for ShapeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        if self.at.is_empty() {
            f.write_str(&self.problem)
        } else {
            write!(f, "{}: {}", self.at, self.problem)
        }
    }
}

impl std::error::Error for ShapeError {}

pub(crate) fn child(at: &str, key: &str) -> String {
    format!("{at}/{}", key.replace('~', "~0").replace('/', "~1"))
}

fn type_name(value: &Value) -> &'static str {
    match value {
        Value::Null => "null",
        Value::Bool(_) => "a boolean",
        Value::Number(_) => "a number",
        Value::String(_) => "a string",
        Value::Array(_) => "an array",
        Value::Object(_) => "an object",
    }
}

pub(crate) fn parse(bytes: &[u8]) -> Result<Value, ShapeError> {
    serde_json::from_slice(bytes)
        .map_err(|e| ShapeError::new("", format!("is not JSON (line {}, column {})", e.line(), e.column())))
}

pub(crate) fn object<'a>(value: &'a Value, at: &str) -> Result<&'a Map<String, Value>, ShapeError> {
    value.as_object().ok_or_else(|| ShapeError::new(at, format!("must be an object, it is {}", type_name(value))))
}

pub(crate) fn member<'a>(map: &'a Map<String, Value>, key: &str, at: &str) -> Result<&'a Value, ShapeError> {
    map.get(key).ok_or_else(|| ShapeError::new(&child(at, key), "is required"))
}

pub(crate) fn string(value: &Value, at: &str) -> Result<String, ShapeError> {
    value
        .as_str()
        .map(str::to_owned)
        .ok_or_else(|| ShapeError::new(at, format!("must be a string, it is {}", type_name(value))))
}

pub(crate) fn non_empty_string(value: &Value, at: &str) -> Result<String, ShapeError> {
    let text = string(value, at)?;
    if text.is_empty() {
        return Err(ShapeError::new(at, "must not be empty"));
    }
    Ok(text)
}

pub(crate) fn string_list(value: &Value, at: &str) -> Result<Vec<String>, ShapeError> {
    let items = value
        .as_array()
        .ok_or_else(|| ShapeError::new(at, format!("must be an array, it is {}", type_name(value))))?;
    items
        .iter()
        .enumerate()
        .map(|(i, item)| non_empty_string(item, &format!("{at}/{i}")))
        .collect()
}

pub(crate) fn boolean(value: &Value, at: &str) -> Result<bool, ShapeError> {
    value.as_bool().ok_or_else(|| ShapeError::new(at, format!("must be a boolean, it is {}", type_name(value))))
}
