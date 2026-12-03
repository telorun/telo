use std::time::{Duration, SystemTime};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::generated::codes::{ProblemCode, PROBLEM_MEDIA_TYPE};
use crate::generated::shapes::{Problem, ProblemError};

/// The statuses a request may be sent again after; every other one is terminal.
pub const RETRYABLE_STATUSES: [u16; 4] = [429, 502, 503, 504];

pub fn is_retryable(status: u16) -> bool {
    RETRYABLE_STATUSES.contains(&status)
}

/// What a host may ask to be waited for, so what it says can be added to any instant.
pub const MAX_RETRY_AFTER: Duration = Duration::from_secs(24 * 60 * 60);

/// How long to wait: `Retry-After` as seconds or an HTTP date with a day's name. `None` without one
/// that reads.
pub fn retry_after(header: Option<&str>, now: SystemTime) -> Option<Duration> {
    let text = header?.trim();
    if !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit()) {
        return Some(text.parse().map_or(MAX_RETRY_AFTER, Duration::from_secs).min(MAX_RETRY_AFTER));
    }
    let at = httpdate::parse_http_date(text).ok().filter(|_| text.contains(", "))?;
    Some(at.duration_since(now).unwrap_or(Duration::ZERO).min(MAX_RETRY_AFTER))
}

/// A problem with its extension members.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ProblemDocument {
    #[serde(flatten)]
    pub problem: Problem,
    #[serde(flatten)]
    pub extensions: Map<String, Value>,
}

/// The problem of an answer, or `None` when it is none of the protocol's: another content type, text
/// that is not JSON, no `code`. Whatever the body says, the status is the answer's.
pub fn parse_problem(status: u16, content_type: Option<&str>, body: &[u8]) -> Option<ProblemDocument> {
    let media_type = content_type?.split(';').next()?.trim();
    if !media_type.eq_ignore_ascii_case(PROBLEM_MEDIA_TYPE) {
        return None;
    }
    let Ok(Value::Object(mut members)) = serde_json::from_slice(body) else { return None };
    let mut text = |name: &str| match members.remove(name) {
        Some(Value::String(text)) => Some(text),
        _ => None,
    };
    let code = text("code")?;
    let r#type = text("type").unwrap_or_else(|| "about:blank".to_owned());
    let title = text("title").unwrap_or_else(|| code.clone());
    let detail = text("detail");
    let errors = match members.remove("errors") {
        Some(Value::Array(errors)) => {
            Some(errors.into_iter().filter_map(|error| serde_json::from_value::<ProblemError>(error).ok()).collect())
        }
        _ => None,
    };
    members.remove("status");
    let problem = Problem { r#type, title, status: status.into(), code, detail, errors };
    Some(ProblemDocument { problem, extensions: members })
}

/// The problem a host answers with `code`, at the first of its statuses; its `with_…` say the rest.
pub fn problem(code: ProblemCode) -> ProblemDocument {
    let status = code.info().status.first().copied().unwrap_or(500);
    ProblemDocument {
        problem: Problem {
            r#type: "about:blank".to_owned(),
            title: code.as_str().replace('_', " "),
            status: status.into(),
            code: code.as_str().to_owned(),
            detail: None,
            errors: None,
        },
        extensions: Map::new(),
    }
}

impl ProblemDocument {
    /// Another of the code's statuses; `None` for one it is not answered with.
    pub fn with_status(mut self, status: u16) -> Option<Self> {
        let code: ProblemCode = self.problem.code.parse().ok()?;
        if !code.info().status.contains(&status) {
            return None;
        }
        self.problem.status = status.into();
        Some(self)
    }

    pub fn with_detail(mut self, detail: impl Into<String>) -> Self {
        self.problem.detail = Some(detail.into());
        self
    }

    pub fn with_errors(mut self, errors: Vec<ProblemError>) -> Self {
        self.problem.errors = Some(errors);
        self
    }

    pub fn with_extension(mut self, name: &str, value: impl Into<Value>) -> Self {
        self.extensions.insert(name.to_owned(), value.into());
        self
    }
}
