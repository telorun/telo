use std::error::Error;
use std::fmt;
use std::net::IpAddr;

use crate::address::{is_public_address, literal_address, AddressRange};
use crate::egress_denied_error::EgressDeniedError;
use crate::localhost_names::localhost_addresses;

/// What a host says before any name is resolved.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WrittenVerdict {
    Admitted,
    Refused(IpAddr),
    /// A name no entry holds.
    Unresolved,
}

/// Why a destination list cannot be made.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DestinationEntryError {
    /// A list needs at least one entry.
    NoEntry,
    /// The entry no list can hold.
    Unreadable(String),
}

impl fmt::Display for DestinationEntryError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NoEntry => f.write_str("A destination list needs at least one entry."),
            Self::Unreadable(entry) => write!(
                f,
                "'{entry}' is not a destination: write 'public', a host, 'host:port', '*.suffix', an IP address or a CIDR range."
            ),
        }
    }
}

impl Error for DestinationEntryError {}

#[derive(Debug, Clone)]
enum Entry {
    Public,
    Name { name: String, port: Option<u16> },
    Beneath { suffix: String },
    Range { range: AddressRange, port: Option<u16> },
}

/// The destinations that may be connected to. A host is admitted when an entry holds its name, or
/// when every address it resolves to is held by some entry.
#[derive(Debug, Clone)]
pub struct DestinationList(Vec<Entry>);

impl DestinationList {
    pub fn new<S: AsRef<str>>(entries: impl IntoIterator<Item = S>) -> Result<Self, DestinationEntryError> {
        let entries = entries.into_iter().map(|entry| read_entry(entry.as_ref())).collect::<Result<Vec<_>, _>>()?;
        if entries.is_empty() {
            return Err(DestinationEntryError::NoEntry);
        }
        Ok(Self(entries))
    }

    /// Every public address, and nothing else.
    pub fn public() -> Self {
        Self(vec![Entry::Public])
    }

    /// Whether `host:port` may be connected to at every one of the `addresses` it resolves to.
    pub fn judge(&self, host: &str, port: u16, addresses: &[IpAddr]) -> Result<(), EgressDeniedError> {
        if self.admits_name(host, port) {
            return Ok(());
        }
        match addresses.iter().find(|address| !self.admits_address(**address, port)) {
            Some(address) => Err(EgressDeniedError { host: host.to_string(), address: *address }),
            None => Ok(()),
        }
    }

    /// The verdict on the host as written, for a destination whose name another host resolves.
    pub fn judge_written(&self, host: &str, port: u16) -> WrittenVerdict {
        let known = match literal_address(host) {
            Some(literal) => Some(vec![literal]),
            None => localhost_addresses(host).map(|loopback| loopback.to_vec()),
        };
        match self.judge(host, port, known.as_deref().unwrap_or_default()) {
            Err(refused) => WrittenVerdict::Refused(refused.address),
            Ok(()) if known.is_some() || self.admits_name(host, port) => WrittenVerdict::Admitted,
            Ok(()) => WrittenVerdict::Unresolved,
        }
    }

    fn admits_name(&self, host: &str, port: u16) -> bool {
        if literal_address(host).is_some() {
            return false;
        }
        let host = host.strip_suffix('.').unwrap_or(host).to_lowercase();
        self.0.iter().any(|entry| match entry {
            Entry::Name { name, port: only } => *name == host && only.is_none_or(|only| only == port),
            Entry::Beneath { suffix } => host.len() > suffix.len() && host.ends_with(suffix.as_str()),
            _ => false,
        })
    }

    fn admits_address(&self, address: IpAddr, port: u16) -> bool {
        self.0.iter().any(|entry| match entry {
            Entry::Public => is_public_address(address),
            Entry::Range { range, port: only } => range.holds(address) && only.is_none_or(|only| only == port),
            _ => false,
        })
    }
}

fn read_entry(written: &str) -> Result<Entry, DestinationEntryError> {
    parse_entry(&written.to_lowercase()).ok_or_else(|| DestinationEntryError::Unreadable(written.to_string()))
}

fn parse_entry(entry: &str) -> Option<Entry> {
    if entry == "public" {
        return Some(Entry::Public);
    }
    if let Some((network, bits)) = entry.split_once('/') {
        let prefix = digits(bits)?;
        return Some(Entry::Range { range: AddressRange::new(network.parse().ok()?, prefix)?, port: None });
    }
    // A zone belongs to one machine's interface, not to an address a list can name.
    if entry.contains('%') {
        return None;
    }

    // An IPv6 address without brackets has no port and stays whole.
    let (host, port) = match entry.rsplit_once(':') {
        Some((host, port)) if !host.contains(':') || host.ends_with(']') => {
            (host, Some(digits::<u16>(port).filter(|port| *port > 0)?))
        }
        _ => (entry, None),
    };
    if let Some(literal) = literal_address(host) {
        return Some(Entry::Range { range: AddressRange::single(literal), port });
    }

    let suffix = host.strip_prefix("*.").filter(|_| port.is_none());
    let name = suffix.unwrap_or(host);
    let name = name.strip_suffix('.').unwrap_or(name);
    if !is_name(name) {
        return None;
    }
    Some(match suffix {
        Some(_) => Entry::Beneath { suffix: format!(".{name}") },
        None => Entry::Name { name: name.to_string(), port },
    })
}

/// Labels of a host name, the last of them not one a URL reads as part of an IPv4 address.
fn is_name(name: &str) -> bool {
    let label = |label: &str| {
        !label.is_empty() && label.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
    };
    let last = name.rsplit('.').next().unwrap_or(name);
    let numeric = match last.strip_prefix("0x") {
        Some(hexadecimal) => hexadecimal.bytes().all(|byte| byte.is_ascii_hexdigit()),
        None => last.bytes().all(|byte| byte.is_ascii_digit()),
    };
    name.split('.').all(label) && !numeric
}

/// A number written in digits alone: `parse` also reads a sign.
fn digits<N: std::str::FromStr>(text: &str) -> Option<N> {
    text.bytes().all(|byte| byte.is_ascii_digit()).then(|| text.parse().ok())?
}
