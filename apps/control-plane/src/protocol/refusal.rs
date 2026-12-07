//! What a request is refused with. No Node twin.

use serde_json::Value;
use telorun_deploy_protocol::shapes::ProblemError;
use telorun_deploy_protocol::{problem, OutcomeCode, ProblemCode, ProblemDocument, Violation};

use crate::bounds::{BUSY_RETRY_SECONDS, DETAIL_CHARACTERS, REFUSAL_ERRORS};

#[derive(Debug, Clone)]
pub struct Refusal(Box<Content>);

#[derive(Debug, Clone)]
struct Content {
    problem: ProblemDocument,
    /// Seconds.
    retry_after: Option<u64>,
    /// The challenge a 401 carries in place of its route's: what was wrong with a credential of that scheme.
    challenge: Option<String>,
    headers: Vec<(&'static str, String)>,
}

impl Refusal {
    pub fn new(code: ProblemCode) -> Self {
        Self(Box::new(Content { problem: problem(code), retry_after: None, challenge: None, headers: Vec::new() }))
    }

    /// An outcome known before anything starts.
    pub fn outcome(code: OutcomeCode) -> Self {
        let mut refusal = Self::new(ProblemCode::ValidationFailed);
        refusal.0.problem.problem.code = code.as_str().to_owned();
        refusal.0.problem.problem.title = code.as_str().replace('_', " ");
        refusal.0.problem.problem.status = 409;
        refusal
    }

    /// A refusal of the runner protocol (`/runner/v1`), in the same Problem shape: its own code and status.
    pub fn runner(refused: telo_sessions::directory::Refusal) -> Self {
        let mut refusal = Self::new(ProblemCode::ValidationFailed).status(refused.status).detail(refused.message);
        refusal.0.problem.problem.code = refused.code.to_owned();
        refusal.0.problem.problem.title = refused.code.replace('_', " ");
        for (pointer, message) in refused.errors.into_iter().take(REFUSAL_ERRORS) {
            refusal = refusal.error(&pointer, "invalid", &message);
        }
        for (name, value) in refused.extensions {
            refusal.0.problem.extensions.insert(name, value);
        }
        refusal
    }

    /// Malformed: 400.
    pub fn malformed(pointer: &str, message: &str) -> Self {
        Self::new(ProblemCode::ValidationFailed)
            .status(400)
            .detail("The request is malformed.")
            .error(pointer, "invalid", message)
    }

    /// Malformed in several places.
    pub fn violations(found: Vec<Violation>, below: &str) -> Self {
        let errors = found.into_iter().take(REFUSAL_ERRORS);
        errors.fold(
            Self::new(ProblemCode::ValidationFailed).status(400).detail("The request is malformed."),
            |refusal, Violation { pointer, message }| refusal.error(&format!("{below}{pointer}"), "invalid", &message),
        )
    }

    /// Well formed, and refused for what it says: 422.
    pub fn unprocessable(pointer: &str, message: &str) -> Self {
        Self::new(ProblemCode::ValidationFailed)
            .status(422)
            .detail("The request is refused for what it says.")
            .error(pointer, "invalid", message)
    }

    /// The host has no room for another just now, whoever sends it.
    pub fn busy() -> Self {
        Self::new(ProblemCode::Overloaded)
            .detail("The control plane has no room for another request just now.")
            .retry(BUSY_RETRY_SECONDS)
    }

    /// The store, or what keeps content, is not there now.
    pub fn unavailable(detail: &str) -> Self {
        Self::new(ProblemCode::InternalError).status(503).detail(detail).retry(BUSY_RETRY_SECONDS)
    }

    pub fn status(mut self, status: u16) -> Self {
        self.0.problem.problem.status = status.into();
        self
    }

    pub fn detail(mut self, detail: impl Into<String>) -> Self {
        let detail: String = detail.into();
        self.0.problem.problem.detail = Some(detail.chars().take(DETAIL_CHARACTERS).collect());
        self
    }

    pub fn error(mut self, pointer: &str, code: &str, message: &str) -> Self {
        let error = ProblemError { pointer: pointer.to_owned(), code: code.to_owned(), message: message.to_owned() };
        self.0.problem.problem.errors.get_or_insert_with(Vec::new).push(error);
        self
    }

    pub fn with(mut self, extension: &str, value: impl Into<Value>) -> Self {
        self.0.problem.extensions.insert(extension.to_owned(), value.into());
        self
    }

    pub fn retry(mut self, seconds: u64) -> Self {
        self.0.retry_after = Some(seconds);
        self
    }

    pub fn challenge(mut self, challenge: impl Into<String>) -> Self {
        self.0.challenge = Some(challenge.into());
        self
    }

    /// A header of this program's own words the refusal is sent with.
    pub fn header(mut self, name: &'static str, value: impl Into<String>) -> Self {
        self.0.headers.push((name, value.into()));
        self
    }

    pub fn challenge_given(&self) -> Option<&str> {
        self.0.challenge.as_deref()
    }

    pub fn headers(&self) -> &[(&'static str, String)] {
        &self.0.headers
    }

    pub fn code(&self) -> &str {
        &self.0.problem.problem.code
    }

    pub fn status_code(&self) -> u16 {
        u16::try_from(self.0.problem.problem.status).unwrap_or(500)
    }

    pub fn retry_after(&self) -> Option<u64> {
        let retried = matches!(self.status_code(), 429 | 503);
        retried.then(|| self.0.retry_after.unwrap_or(BUSY_RETRY_SECONDS))
    }

    pub fn document(&self) -> &ProblemDocument {
        &self.0.problem
    }
}

impl From<ProblemCode> for Refusal {
    fn from(code: ProblemCode) -> Self {
        Self::new(code)
    }
}
