use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

/// The addresses sharing the first `prefix` bits of `network`.
#[derive(Debug, Clone, Copy)]
pub(crate) struct AddressRange {
    pub(crate) network: IpAddr,
    pub(crate) prefix: u8,
}

const fn v4(a: u8, b: u8, c: u8, d: u8, prefix: u8) -> AddressRange {
    AddressRange { network: IpAddr::V4(Ipv4Addr::new(a, b, c, d)), prefix }
}

const fn v6(first: u16, second: u16, prefix: u8) -> AddressRange {
    AddressRange { network: IpAddr::V6(Ipv6Addr::new(first, second, 0, 0, 0, 0, 0, 0)), prefix }
}

/// The IPv4 ranges that are not public, 168.63.129.16 being Azure's host endpoint.
const NOT_PUBLIC_IPV4: [AddressRange; 16] = [
    v4(0, 0, 0, 0, 8),
    v4(10, 0, 0, 0, 8),
    v4(100, 64, 0, 0, 10),
    v4(127, 0, 0, 0, 8),
    v4(168, 63, 129, 16, 32),
    v4(169, 254, 0, 0, 16),
    v4(172, 16, 0, 0, 12),
    v4(192, 0, 0, 0, 24),
    v4(192, 0, 2, 0, 24),
    v4(192, 88, 99, 0, 24),
    v4(192, 168, 0, 0, 16),
    v4(198, 18, 0, 0, 15),
    v4(198, 51, 100, 0, 24),
    v4(203, 0, 113, 0, 24),
    v4(224, 0, 0, 0, 4),
    v4(240, 0, 0, 0, 4),
];

/// The only IPv6 block holding public addresses, and the ranges of it that are not.
const GLOBAL_UNICAST: AddressRange = v6(0x2000, 0, 3);
const NOT_PUBLIC_IPV6: [AddressRange; 3] = [v6(0x2001, 0, 23), v6(0x2001, 0xdb8, 32), v6(0x3fff, 0, 20)];

/// Whether `address` is on the public internet.
pub fn is_public_address(address: IpAddr) -> bool {
    let address = carried(address);
    match address {
        IpAddr::V4(_) => !NOT_PUBLIC_IPV4.iter().any(|range| range.holds(address)),
        IpAddr::V6(_) => GLOBAL_UNICAST.holds(address) && !NOT_PUBLIC_IPV6.iter().any(|range| range.holds(address)),
    }
}

impl AddressRange {
    /// The addresses sharing the first `prefix` bits of `address`; one inside a block that carries
    /// IPv4 addresses is the IPv4 range it carries. `None` for more bits than the address has.
    pub(crate) fn new(address: IpAddr, prefix: u8) -> Option<Self> {
        if prefix > if address.is_ipv4() { 32 } else { 128 } {
            return None;
        }
        Some(match embedded(address) {
            Some((carried, bits)) if prefix >= bits => Self { network: IpAddr::V4(carried), prefix: (prefix - bits).min(32) },
            _ => Self { network: address, prefix },
        })
    }

    pub(crate) fn single(address: IpAddr) -> Self {
        let network = carried(address);
        Self { network, prefix: if network.is_ipv4() { 32 } else { 128 } }
    }

    pub(crate) fn holds(&self, address: IpAddr) -> bool {
        let prefix = u32::from(self.prefix);
        match (self.network, carried(address)) {
            (IpAddr::V4(network), IpAddr::V4(address)) => {
                (network.to_bits() ^ address.to_bits()).checked_shr(32 - prefix).unwrap_or(0) == 0
            }
            (IpAddr::V6(network), IpAddr::V6(address)) => {
                (network.to_bits() ^ address.to_bits()).checked_shr(128 - prefix).unwrap_or(0) == 0
            }
            _ => false,
        }
    }
}

/// The address `address` is judged by: the IPv4 one where an IPv6 one carries it.
fn carried(address: IpAddr) -> IpAddr {
    embedded(address).map_or(address, |(carried, _)| IpAddr::V4(carried))
}

/// The IPv4 address in `::ffff:0:0/96`, `64:ff9b::/96` and `2002::/16`, and how many bits stand before it.
fn embedded(address: IpAddr) -> Option<(Ipv4Addr, u8)> {
    let IpAddr::V6(address) = address else { return None };
    let (first, second) = match address.segments() {
        [0, 0, 0, 0, 0, 0xffff, first, second] | [0x64, 0xff9b, 0, 0, 0, 0, first, second] => (first, second),
        [0x2002, first, second, ..] => return Some((Ipv4Addr::from_bits(u32::from(first) << 16 | u32::from(second)), 16)),
        _ => return None,
    };
    Some((Ipv4Addr::from_bits(u32::from(first) << 16 | u32::from(second)), 96))
}

/// The address `text` spells, its zone left out; `None` when it is no address.
pub fn read_address(text: &str) -> Option<IpAddr> {
    let address = match text.split_once('%') {
        Some((address, _)) if address.contains(':') => address,
        _ => text,
    };
    address.parse().ok()
}

/// The address a host is written as, or `None` for a name. The IPv4 forms a resolver reads as an
/// address are addresses too: `2130706433`, `0x7f.1`, `0177.0.0.1`.
pub fn literal_address(host: &str) -> Option<IpAddr> {
    let bracketed = host.strip_prefix('[').and_then(|rest| rest.strip_suffix(']')).filter(|inner| inner.contains(':'));
    read_address(bracketed.unwrap_or(host)).or_else(|| ipv4_number(host).map(IpAddr::V4))
}

/// An IPv4 address as a URL reads one: up to four parts, decimal, octal or hexadecimal, the last
/// filling the bytes that are left.
fn ipv4_number(host: &str) -> Option<Ipv4Addr> {
    let parts = host.strip_suffix('.').unwrap_or(host).split('.').map(number).collect::<Option<Vec<u64>>>()?;
    let (last, leading) = parts.split_last()?;
    if leading.len() > 3 || leading.iter().any(|part| *part > 255) || *last >= 256u64.pow(4 - leading.len() as u32) {
        return None;
    }
    let leading = leading.iter().enumerate().map(|(at, part)| part << (24 - 8 * at)).sum::<u64>();
    u32::try_from(leading + last).ok().map(Ipv4Addr::from_bits)
}

fn number(part: &str) -> Option<u64> {
    let (digits, radix) = match part.strip_prefix("0x").or_else(|| part.strip_prefix("0X")) {
        Some("") => return Some(0),
        Some(digits) => (digits, 16),
        None if part.len() > 1 && part.starts_with('0') => (&part[1..], 8),
        None => (part, 10),
    };
    // `from_str_radix` also reads a sign.
    digits.bytes().all(|byte| byte.is_ascii_hexdigit()).then(|| u64::from_str_radix(digits, radix).ok())?
}
