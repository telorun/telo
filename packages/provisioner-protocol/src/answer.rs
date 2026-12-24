use crate::backoff::delay_after;
use crate::bounds::{CALL_TIMEOUT, MAX_BODY_BYTES};
use crate::shapes::{ClaimValues, Offering, Pending};
use crate::json_reader::{member, object, parse, string};
use std::fmt;
use std::time::Duration;

/// Which call an answer is to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Call {
    GetOffering,
    PutClaim,
    DeleteClaim,
}

impl fmt::Display for Call {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::GetOffering => "GET /v1/offering",
            Self::PutClaim => "PUT /v1/claims/{claimId}",
            Self::DeleteClaim => "DELETE /v1/claims/{claimId}",
        })
    }
}

/// A whole answer: the status, the two headers a reader looks at, and the body.
#[derive(Debug, Clone, Copy)]
pub struct Answer<'a> {
    pub status: u16,
    pub retry_after: Option<&'a str>,
    pub content_type: Option<&'a str>,
    pub body: &'a [u8],
}

/// Why a call leaves the claim pending.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PendingReason {
    /// A 202: the work is running.
    Accepted,
    /// 408, 429, 5xx, a refused or reset connection or a timeout.
    Transient,
    /// A status or a body that is no answer to the call; the message says what is wrong.
    Malformed,
}

/// What the host acts on. Pending always carries the wait before the call is sent again.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Outcome {
    /// `GET /v1/offering` answered.
    Offering(Offering),
    /// `PUT` answered 200.
    Ready(ClaimValues),
    /// `DELETE` answered 204: the claim is gone, or was never there.
    Gone,
    /// Try again after `delay`, the claim staying `pending`, or `deleting` for a `DELETE`.
    Pending { reason: PendingReason, message: String, delay: Duration },
    /// Any other 4xx: a claim being made is `failing` with `message`; the host sends the call again at
    /// a changed request, the next deployment of the offering's environment, else every 10 minutes.
    Refused { message: String },
}

/// A failure before an answer; the three the protocol tells apart. Anything else (a name that does
/// not resolve, a certificate) is the host's to name.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TransportFailure {
    Refused,
    Reset,
    TimedOut,
}

/// The outcome of a call that got no answer. `attempt` counts the failures in a row before this one.
pub fn classify_transport(failure: TransportFailure, attempt: u32) -> Outcome {
    let message = match failure {
        TransportFailure::Refused => "the provisioner refused the connection".to_owned(),
        TransportFailure::Reset => "the provisioner reset the connection".to_owned(),
        TransportFailure::TimedOut => format!("the provisioner gave no answer within {} seconds", CALL_TIMEOUT.as_secs()),
    };
    Outcome::Pending { reason: PendingReason::Transient, message, delay: delay_after(None, attempt) }
}

/// Classifies the answer to `call`. `attempt` counts the pending outcomes in a row before this one.
pub fn classify(call: Call, answer: &Answer<'_>, attempt: u32) -> Outcome {
    let status = answer.status;
    let pending = |reason, message: String| Outcome::Pending {
        reason,
        message,
        delay: delay_after(answer.retry_after, attempt),
    };
    let malformed = |what: String| pending(PendingReason::Malformed, format!("the provisioner's answer to {call} is malformed: {what}"));
    match (call, status) {
        (Call::GetOffering, 200) => match Offering::from_slice(answer.body) {
            Ok(offering) => Outcome::Offering(offering),
            Err(e) => malformed(e.to_string()),
        },
        (Call::PutClaim, 200) => match ClaimValues::from_slice(answer.body) {
            Ok(values) => Outcome::Ready(values),
            Err(e) => malformed(e.to_string()),
        },
        (Call::DeleteClaim, 204) => Outcome::Gone,
        (Call::PutClaim | Call::DeleteClaim, 202) => match Pending::from_slice(answer.body) {
            Ok(body) => pending(PendingReason::Accepted, body.message),
            Err(e) => malformed(e.to_string()),
        },
        (_, 408 | 429 | 500..=599) => pending(PendingReason::Transient, status_message(answer)),
        (_, 400..=499) => Outcome::Refused { message: status_message(answer) },
        _ => malformed(format!("status {status} is not an answer to it")),
    }
}

/// The `detail` of an `application/problem+json` body, else a message naming the status.
fn status_message(answer: &Answer<'_>) -> String {
    problem_detail(answer).unwrap_or_else(|| format!("the provisioner answered {}", answer.status))
}

fn problem_detail(answer: &Answer<'_>) -> Option<String> {
    let media = answer.content_type?.split(';').next()?.trim();
    if !media.eq_ignore_ascii_case("application/problem+json") || answer.body.len() > MAX_BODY_BYTES {
        return None;
    }
    let value = parse(answer.body).ok()?;
    let detail = string(member(object(&value, "").ok()?, "detail", "").ok()?, "/detail").ok()?;
    (!detail.is_empty()).then_some(detail)
}
