//! The contract between a Telo control plane and its deploy agents. `README.md` is the specification of
//! generation 1 and `conformance/` holds the vectors.
//!
//! Rust only: there is no Node twin, since the two programs that speak it are Rust.

#![forbid(unsafe_code)]

pub mod bounds;
mod closure_key;
mod common;
mod desired;
mod enroll;
mod facts;
#[cfg(feature = "test-support")]
pub mod fake_agent;
#[cfg(feature = "test-support")]
pub mod fake_copies;
mod hpke;
mod log_batches;
mod observed;
mod redaction;
mod requests;
mod sealed_inputs;
mod secret_text;
mod shape;
mod transfers;
mod volume_copy;

pub use closure_key::{closure_key, ClosureIdentity};
pub use common::*;
pub use desired::*;
pub use enroll::*;
pub use facts::*;
pub use hpke::SealingError;
pub use log_batches::*;
pub use observed::*;
pub use redaction::{Redactor, REDACTED};
pub use requests::*;
pub use sealed_inputs::{
    check_sealing_key, seal_held_inputs, seal_inputs, HeldFor, Input, Inputs, SealedFor, SealingKeyPair,
};
pub use secret_text::SecretText;
pub use shape::ShapeError;
pub use transfers::*;
pub use volume_copy::*;
