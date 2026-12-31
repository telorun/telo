//! The one spelling of a service's address. The twin of `@telorun/service-address`, whose README is
//! the specification and whose vectors both run.

mod address;

pub use address::{normalize_address, same_address, InvalidAddressError};
