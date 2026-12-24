use std::time::Duration;

/// A response body is at most this many bytes.
pub const MAX_BODY_BYTES: usize = 64 * 1024;
/// One field value of a claim's value sets is at most this many bytes.
pub const MAX_FIELD_VALUE_BYTES: usize = 32 * 1024;
/// Each call is bounded at this long; a timeout is an unknown outcome.
pub const CALL_TIMEOUT: Duration = Duration::from_secs(30);
/// At most this many calls of one claim are in flight.
pub const MAX_CALLS_PER_CLAIM: usize = 1;
/// At most this many calls of one offering are in flight.
pub const MAX_CALLS_PER_OFFERING: usize = 4;
