//! What stops a piece of work inside the program. No Node twin.

use std::fmt;

use crate::protocol::refusal::Refusal;
use crate::store::StoreError;

pub type Result<T, E = Failure> = std::result::Result<T, E>;

/// Nothing of a store, a socket or a file crosses into an answer: only a refusal is told as it is.
#[derive(Debug)]
pub enum Failure {
    Refused(Refusal),
    Store(StoreError),
    /// The lease the work was done under is another's, or over.
    LeaseLost(String),
    /// Something that should not be. The message is for the log and holds no value or secret.
    Internal(String),
}

impl Failure {
    pub fn internal(message: impl Into<String>) -> Self {
        Self::Internal(message.into())
    }
}

impl From<Refusal> for Failure {
    fn from(refusal: Refusal) -> Self {
        Self::Refused(refusal)
    }
}

impl From<StoreError> for Failure {
    fn from(error: StoreError) -> Self {
        Self::Store(error)
    }
}

impl From<serde_json::Error> for Failure {
    /// What is read back here was written here; serde quotes no value in these messages but a word.
    fn from(error: serde_json::Error) -> Self {
        Self::Internal(format!("a document of the store does not read (line {})", error.line()))
    }
}

impl fmt::Display for Failure {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Refused(refusal) => write!(f, "refused: {}", refusal.code()),
            Self::Store(error) => error.fmt(f),
            Self::LeaseLost(name) => write!(f, "the lease {name} is not held any more"),
            Self::Internal(message) => f.write_str(message),
        }
    }
}

impl std::error::Error for Failure {}

/// A configuration the program does not start with.
#[derive(Debug)]
pub struct ConfigError(pub String);

/// Why the program does not start: a code an operator can look up, where there is one, and a sentence.
#[derive(Debug)]
pub struct StartRefusal {
    pub code: Option<&'static str>,
    pub message: String,
}

impl StartRefusal {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self { code: Some(code), message: message.into() }
    }

    pub fn other(message: impl Into<String>) -> Self {
        Self { code: None, message: message.into() }
    }
}

impl From<ConfigError> for StartRefusal {
    fn from(ConfigError(message): ConfigError) -> Self {
        Self::other(message)
    }
}

impl From<Failure> for StartRefusal {
    fn from(failure: Failure) -> Self {
        Self::other(failure.to_string())
    }
}

impl From<StoreError> for StartRefusal {
    fn from(error: StoreError) -> Self {
        Self::other(error.to_string())
    }
}

impl fmt::Display for StartRefusal {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self.code {
            Some(code) => write!(f, "{code}: {}", self.message),
            None => f.write_str(&self.message),
        }
    }
}
