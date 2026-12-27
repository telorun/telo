use std::error::Error;
use std::fmt;
use std::net::IpAddr;

use crate::address::literal_address;

/// A connection refused because of the address it would have reached.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EgressDeniedError {
    /// The host as the caller named it.
    pub host: String,
    /// The address that is not admitted: one `host` resolves to, or the one it is written as.
    pub address: IpAddr,
}

impl fmt::Display for EgressDeniedError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let Self { host, address } = self;
        match literal_address(host) {
            None => write!(
                f,
                "Connection to '{host}' refused: it resolves to {address}, which the egress policy does not admit."
            ),
            Some(_) => write!(f, "Connection to {address} refused: the egress policy does not admit this address."),
        }
    }
}

impl Error for EgressDeniedError {}
