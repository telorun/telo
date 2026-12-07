//! Why the program does not go on: a code where a script or the desktop shell tells it apart, and text for a
//! person. No Node twin.

use std::fmt;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Refusal {
    pub code: Option<&'static str>,
    pub message: String,
}

impl Refusal {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self { code: Some(code), message: message.into() }
    }

    pub fn other(message: impl Into<String>) -> Self {
        Self { code: None, message: message.into() }
    }

    /// One JSON line: `{"error":{"code":…,"message":…}}`.
    pub fn json(&self) -> String {
        serde_json::json!({ "error": { "code": self.code, "message": self.message } }).to_string()
    }
}

impl fmt::Display for Refusal {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self.code {
            Some(code) => write!(formatter, "error {code}: {}", self.message),
            None => formatter.write_str(&self.message),
        }
    }
}

impl From<telo_control_plane::error::StartRefusal> for Refusal {
    fn from(refusal: telo_control_plane::error::StartRefusal) -> Self {
        Self { code: refusal.code, message: refusal.message }
    }
}

impl From<telo_agent::error::Refusal> for Refusal {
    fn from(refusal: telo_agent::error::Refusal) -> Self {
        Self { code: refusal.code, message: refusal.message }
    }
}
