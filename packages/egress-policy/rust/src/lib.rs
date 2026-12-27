//! `telorun-egress-policy` — which addresses a program may connect to.
//!
//! The twin of `@telorun/egress-policy` (`packages/egress-policy/nodejs`): every file twins the
//! Node file of its name, kebab-case becoming snake_case, and this file twins `index.ts`. The spec
//! is `packages/egress-policy/README.md`, and `packages/egress-policy/conformance/egress-policy.json`
//! is run against both halves. The Node package's guarded connections have no twin: this crate does
//! no I/O, and a Rust client hands the addresses it resolved to [`DestinationList::judge`] or
//! [`is_public_address`] before it connects to them.

mod address;
mod destination_list;
mod egress_denied_error;
mod localhost_names;

pub use address::{is_public_address, literal_address, read_address};
pub use destination_list::{DestinationEntryError, DestinationList, WrittenVerdict};
pub use egress_denied_error::EgressDeniedError;
pub use localhost_names::localhost_addresses;
