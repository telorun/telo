//! Reading a body as its shape. No Node twin: there a shape is a type and a value is cast to it.

use serde::de::{DeserializeOwned, Deserializer};
use serde::Deserialize;
use serde_json::Value;

use crate::schema_validator::{SchemaNode, Violation};

/// A definition of the schema that is an object.
pub trait Shape: DeserializeOwned {
    const SCHEMA: &'static SchemaNode;
}

/// The value as its shape, or what is wrong with it by the schema. What a request sends is closed and
/// what it is answered open, as the definition says.
pub fn read_shape<T: Shape>(mut value: Value) -> Result<T, Vec<Violation>> {
    let found = T::SCHEMA.violations(&value);
    if !found.is_empty() {
        return Err(found);
    }
    whole_numbers(&mut value);
    // Unreachable while the shapes are rendered from the schema that was just held to; the message
    // quotes no value.
    T::deserialize(value).map_err(|_| vec![Violation { pointer: String::new(), message: "is not of its shape".into() }])
}

/// `1.0` is the integer 1 in JSON Schema and in JavaScript, and a float to serde.
fn whole_numbers(value: &mut Value) {
    match value {
        Value::Number(number) if number.is_f64() => {
            if let Some(whole) = number.as_f64().and_then(safe_integer) {
                *number = whole.into();
            }
        }
        Value::Array(items) => items.iter_mut().for_each(whole_numbers),
        Value::Object(members) => members.values_mut().for_each(whole_numbers),
        _ => {}
    }
}

/// The integer a number is, where JavaScript holds it exactly.
pub(crate) fn safe_integer(number: f64) -> Option<i64> {
    const MAX: f64 = 9_007_199_254_740_991.0;
    (number.fract() == 0.0 && number.abs() <= MAX).then_some(number as i64)
}

/// A member that may be left out and may be null: left out is `None`, null is `Some(None)`.
pub(crate) fn present<'de, T, D>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: Deserializer<'de>,
{
    Option::deserialize(deserializer).map(Some)
}
