//! The Telo SDK for Rust without a controller backend — every `sdk` file except
//! the backends.
//!
//! A Rust packaging boundary, not a second package: this crate is the `sdk`
//! package split so a runtime (the Rust kernel) can hold CEL values, typed
//! frames, plain encodings, the value-type reader and the log record model
//! without linking a controller backend. `telorun-sdk` re-exports all of it at
//! the same paths; controller authors depend on `telorun-sdk` only.
//!
//! The CEL value domain itself is not declared here. It is `telorun-cel-value`'s
//! (`cel/rust/value`), which this crate depends on and re-exports by name: the
//! union `CelValue`, the types its variants hold, and their constructors, readers
//! and writers. What this crate adds over it is how a value crosses a boundary —
//! the four serde-facing types (`Timestamp`, `Duration`, `Bytes`, `Uint64`), the
//! plain encodings and the typed frame.
//!
//! File twins stay keyed by name within the `sdk` package:
//!
//! * `cel_host_value.rs` — `sdk/nodejs/src/cel-host-value.ts`
//! * `cel_value_identity.rs` — `sdk/nodejs/src/cel-value-identity.ts`
//! * `compiled_value.rs` — `sdk/nodejs/src/compiled-value.ts` (its data half)
//! * `controller_protocol.rs` — `sdk/nodejs/tests/controller-protocol.test.ts`
//! * `effect.rs` — `sdk/nodejs/src/effect.ts`
//! * `failure_trace.rs` — `sdk/nodejs/src/failure-trace.ts`
//! * `function_controller.rs` — `sdk/nodejs/src/function-controller.ts`
//! * `host_listener.rs` — `sdk/nodejs/src/host-listener.ts`
//! * `logging.rs` — `sdk/nodejs/src/{logger,log-record,log-severity,log-sink}.ts`
//! * `manifest_path.rs` — `sdk/nodejs/src/manifest-path.ts`
//! * `meter.rs` — `sdk/nodejs/src/meter.ts` (its recording half)
//! * `plain_encoding.rs` — `sdk/nodejs/src/plain-encoding.ts`
//! * `text_record.rs` — `sdk/nodejs/src/text-record.ts`
//! * `type_schema_ref.rs` — `sdk/nodejs/src/type-schema-ref.ts`
//! * `typed_frame.rs` (+ `typed_frame/`) — `sdk/nodejs/src/typed-frame.ts`
//! * `value_type.rs` — `sdk/nodejs/src/value-type.ts`
//! * `zone_attribute.rs` — `sdk/nodejs/src/zone-attribute.ts`
//!
//! `error.rs`, `invoke_context.rs` and `traits.rs` are the Rust controller
//! contract, which the Node SDK states through its own context and error types
//! rather than file for file.

pub use serde_json::Value;

mod cel_host_value;
mod cel_value_identity;
pub mod clock;
pub mod compiled_value;
mod controller_protocol;
pub mod effect;
mod error;
pub mod failure_trace;
pub mod function_controller;
pub mod host_listener;
mod invoke_context;
pub mod logging;
pub mod manifest_path;
pub mod meter;
pub mod plain_encoding;
pub mod plain_json;
pub mod text_record;
pub mod text_values;
mod traits;
pub mod type_schema_ref;
pub mod typed_frame;
pub mod value_type;
pub mod zone_attribute;

pub use cel_host_value::host_value_of;
pub use cel_value_identity::{Bytes, Duration, Timestamp, Uint64};
pub use compiled_value::{is_parameterized_sql, ParameterizedSql};
pub use plain_json::plain_schema_of;
// The CEL value domain, re-exported by name from `telorun-cel-value`.
pub use cel_value_identity::{
    cel_duration_from_nanos, cel_map_from_entries, cel_map_keys, cel_none, cel_some, cel_timestamp,
    cel_timestamp_from_millis, cel_type_value, duration_nanos, duration_nanos_from_text, format_duration, format_timestamp, parse_duration,
    parse_timestamp, timestamp_nanos, CelDuration, CelError, CelEvaluationCode, CelHostValue, CelList, CelMap,
    CelMapKey, CelOptional, CelRecord, CelTimestamp, CelTypeValue, CelValue, PropertyMap, ReservedTypeName, SourceRange,
};
pub use clock::{Clock, Disarm, Fire, ScheduleOptions};
pub use effect::{inverse, EffectBody, EffectChain, Inverse};
pub use function_controller::{Function, FunctionContext};
pub use host_listener::{
    listener_claim_answer_form, read_peer, ClaimedDatagramListener, ClaimedListener, CloseError, HandedConnection,
    HandedDatagram, ListenerClaimForm, ListenerSupplier, ListenerTransport, Peer, MAX_DATAGRAM_BYTES,
};
pub use manifest_path::{
    append_concrete_key, assign_concrete_path, concrete_path_below, concrete_path_of, field_path_of, join_concrete_path,
    navigate_concrete_path, parse_concrete_path, parse_field_path, AssignConcretePathError, ConcretePathKey, FieldPathSegment,
    FieldPathWildcard,
};
pub use text_record::{MessageSource, TextRecord};
pub use text_values::text_values_from_sources;
pub use type_schema_ref::{
    canonical_type_schema_id, merge_type_schemas, parse_canonical_type_schema_id, parse_telo_type_ref, TELO_TYPE_SCHEME,
};

pub use error::ControllerError;
pub use failure_trace::{failure_frame_line, FailureFrame, FailureTrace, FramePosition, FAILURE_FRAME_LIMIT};
pub use logging::{
    format_span_counter, format_span_id, format_trace_id, salt_span_id, severity, severity_floor,
    severity_text, ErrorValue, LogOptions, LogRecord, LogSink, Logger, ResourceRef, SeverityNumber,
    ThresholdCache,
};
pub use invoke_context::{CancellationToken, InvokeContext};
pub use meter::{
    Counter, Gauge, Histogram, InstrumentAdvice, InstrumentOptions, Meter, MetricAttributes,
    ObservableCallback, ObservableRegistration, ObservableResult, Observation, UpDownCounter,
};
pub use traits::{Controller, ControllerContext, DataValidator, ResourceContext, Result, RunContext};

// The backends' panic boundary; public only so `telorun-sdk` can reach it.
#[doc(hidden)]
pub use error::guard;
