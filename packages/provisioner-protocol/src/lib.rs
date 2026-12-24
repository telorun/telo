//! The Telo provisioner protocol: shapes, the claim id, and pure readers.
//!
//! Everything here is a function of its arguments: no HTTP client, no clock,
//! no I/O. The host makes the calls and keeps the time; this crate says what an
//! answer means. The README is the normative spec; `conformance/` holds the
//! vectors every reader here is held to. There is no Node twin: no Node code
//! consumes the protocol.

mod answer;
mod backoff;
mod bounds;
mod claim_id;
mod json_reader;
mod shapes;

pub use answer::{classify, classify_transport, Answer, Call, Outcome, PendingReason, TransportFailure};
pub use backoff::{backoff, delay_after, retry_after, MAX_DELAY, MIN_DELAY, REFUSAL_RETRY_INTERVAL};
pub use bounds::{CALL_TIMEOUT, MAX_BODY_BYTES, MAX_CALLS_PER_CLAIM, MAX_CALLS_PER_OFFERING, MAX_FIELD_VALUE_BYTES};
pub use claim_id::{ClaimId, ClaimIdError, CONTROL_PLANE_ID_PREFIX};
pub use json_reader::ShapeError;
pub use shapes::{Address, ClaimRequest, ClaimValues, Need, NeedType, Offering, Pending};

/// Path of `GET /v1/offering`.
pub const OFFERING_PATH: &str = "/v1/offering";
