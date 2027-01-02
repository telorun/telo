//! The Telo deploy protocol: shapes, codes, the request table, request validation and the pure helpers
//! both sides need. The twin of `@telorun/deploy-protocol`, whose README is the specification, whose
//! schema `generated/` is rendered from and whose `conformance/` both run.
//!
//! It does no I/O and chooses no TLS provider, hasher or runtime.

#![forbid(unsafe_code)]

mod address;
mod authorities;
mod base64url;
mod deployment_status;
mod event_stream;
mod ids;
mod portable_pattern;
mod preconditions;
mod problems;
mod provenance;
mod requests;
mod schema_validator;
mod shape;
mod tokens;
mod words;

#[cfg(test)]
mod shape_vectors;

mod generated {
    pub mod codes;
    pub(crate) mod definitions;
    pub mod request_table;
    pub mod shapes;
}

pub use address::{discovery_url, shares_origin};
pub use telorun_service_address::{normalize_address, same_address, InvalidAddressError};
pub use authorities::{certificates_url, read_certificates, CERTIFICATES_PATH, MAX_CERTIFICATES_BYTES};
pub use base64url::{decode_base64url, encode_base64url};
pub use deployment_status::is_finished;
pub use event_stream::{
    encode_comment, encode_event, EventStreamDecoder, EventStreamError, StreamEvent, KEEPALIVE, MAX_EVENT_BYTES,
};
pub use generated::codes::*;
pub use generated::request_table::{RequestId, MEMBER_FEATURES, REQUESTS};
pub use generated::shapes;
pub use ids::{id_body, id_from, is_id, IdKind, ID_PATTERN};
pub use preconditions::{etag_of, is_idempotency_key, version_of_etag};
pub use problems::{
    is_retryable, parse_problem, problem, retry_after, ProblemDocument, MAX_RETRY_AFTER, RETRYABLE_STATUSES,
};
pub use provenance::without_credentials;
pub use requests::{
    decode_segment, effective_role, encode_segment, is_known_feature, match_request, missing_features, permits,
    request_url, served_requests, Content, IdempotencyKey, IfMatch, MatchedRequest, MemberFeature,
    RequestDefinition, RequestPart, RequestUrlError, RolePlace, RoleSource, Scope,
};
pub use schema_validator::{
    query_violations, violations, SchemaError, SchemaNode, Violation, MAX_COMPILED_PATTERN_BYTES, MAX_KEYWORDS,
    MAX_PATTERN_BYTES, MAX_VIOLATIONS,
};
pub use shape::{read_shape, Shape};
pub use tokens::{decode_token, decode_tokens, encode_token, TokenContent, TokenError, TokenKind, MAX_TOKEN_BYTES};
pub use words::UnknownWord;
