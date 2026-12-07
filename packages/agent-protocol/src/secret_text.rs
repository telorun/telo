//! Text that is written on the wire and nowhere else. No Node twin.

use std::fmt;
use std::ops::Deref;

use serde::{Deserializer, Serialize};

use crate::shape::{Reading, Shape, Text};

/// Text no `Debug` shows.
#[derive(Clone, PartialEq, Eq, Serialize)]
#[serde(transparent)]
pub struct SecretText(String);

impl From<String> for SecretText {
    fn from(text: String) -> Self {
        Self(text)
    }
}

impl From<&str> for SecretText {
    fn from(text: &str) -> Self {
        Self(text.to_owned())
    }
}

impl Deref for SecretText {
    type Target = str;

    fn deref(&self) -> &str {
        &self.0
    }
}

impl fmt::Debug for SecretText {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("SecretText")
    }
}

pub(crate) struct Secret(Text);

pub(crate) fn secret(text: Text) -> Secret {
    Secret(text)
}

impl Shape for Secret {
    type Value = SecretText;

    fn read<'de, D: Deserializer<'de>>(&self, source: D, reading: &Reading) -> Result<SecretText, D::Error> {
        self.0.read(source, reading).map(SecretText)
    }
}
