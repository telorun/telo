//! The addresses environments are given. One has the same from its first instance to its last, so whoever
//! routes to it needs to learn no other. No Node twin.

use std::collections::BTreeMap;
use std::fmt;
use std::net::Ipv4Addr;
use std::str::FromStr;

use serde::{Deserialize, Serialize};

use crate::bounds::SUBNET_BITS;

/// An IPv4 range.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(into = "String", try_from = "String")]
pub struct Subnet {
    network: u32,
    bits: u8,
}

impl Subnet {
    pub fn new(address: Ipv4Addr, bits: u8) -> Result<Self, String> {
        if bits > 32 {
            return Err("is no IPv4 range".to_owned());
        }
        Ok(Self { network: u32::from(address) & mask(bits), bits })
    }

    pub fn bits(&self) -> u8 {
        self.bits
    }

    pub fn network(&self) -> Ipv4Addr {
        self.network.into()
    }

    pub fn mask(&self) -> Ipv4Addr {
        mask(self.bits).into()
    }

    /// The machine's own address in it.
    pub fn gateway(&self) -> Ipv4Addr {
        (self.network + 1).into()
    }

    /// The address of a slot; `None` past the last.
    pub fn slot(&self, slot: u8) -> Option<Ipv4Addr> {
        (slot < self.slots()).then(|| (self.network + 2 + u32::from(slot)).into())
    }

    /// How many instances it has addresses for: but for its first and last, the machine's and the service's.
    pub fn slots(&self) -> u8 {
        u8::try_from(self.addresses().saturating_sub(4)).unwrap_or(u8::MAX)
    }

    /// Where an environment is asked, whichever of its instances answer: the last address that is usable.
    pub fn service(&self) -> Ipv4Addr {
        (self.network + u32::try_from(self.addresses().saturating_sub(2)).unwrap_or(0)).into()
    }

    fn addresses(&self) -> u64 {
        1 << (32 - u32::from(self.bits))
    }

    pub fn overlaps(&self, other: &Self) -> bool {
        let wider = mask(self.bits.min(other.bits));
        self.network & wider == other.network & wider
    }

    pub fn contains(&self, address: Ipv4Addr) -> bool {
        u32::from(address) & mask(self.bits) == self.network
    }

    /// The ranges of `bits` in it, in order.
    fn parts(self, bits: u8) -> impl Iterator<Item = Self> {
        let step = 1u64 << (32 - u32::from(bits));
        let count = 1u64 << u32::from(bits.saturating_sub(self.bits));
        (0..count).filter_map(move |part| {
            let network = u32::try_from(u64::from(self.network) + part * step).ok()?;
            Some(Self { network, bits })
        })
    }
}

fn mask(bits: u8) -> u32 {
    u32::MAX.checked_shl(32 - u32::from(bits)).unwrap_or(0)
}

impl fmt::Display for Subnet {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}/{}", self.network(), self.bits)
    }
}

impl FromStr for Subnet {
    type Err = String;

    fn from_str(text: &str) -> Result<Self, String> {
        let (address, bits) = text.split_once('/').ok_or("is no IPv4 range")?;
        let address: Ipv4Addr = address.parse().map_err(|_| "is no IPv4 range")?;
        Self::new(address, bits.parse().map_err(|_| "is no IPv4 range")?)
    }
}

impl From<Subnet> for String {
    fn from(subnet: Subnet) -> Self {
        subnet.to_string()
    }
}

impl TryFrom<String> for Subnet {
    type Error = String;

    fn try_from(text: String) -> Result<Self, String> {
        text.parse()
    }
}

/// Who has which range.
#[derive(Debug, Default)]
pub struct Allocator {
    given: BTreeMap<String, Subnet>,
}

impl Allocator {
    /// A range a record holds.
    pub fn hold(&mut self, of: &str, subnet: Subnet) {
        self.given.insert(of.to_owned(), subnet);
    }

    pub fn release(&mut self, of: &str) {
        self.given.remove(of);
    }

    /// The range `of` holds.
    pub fn of(&self, of: &str) -> Option<Subnet> {
        self.given.get(of).copied()
    }

    pub fn held(&self) -> impl Iterator<Item = Subnet> + '_ {
        self.given.values().copied()
    }

    /// The range of `of`: the one it has, unless the machine routes it elsewhere, or the first one free.
    /// `elsewhere` is what the machine routes that is not this agent's.
    pub fn give(&mut self, of: &str, pool: Subnet, elsewhere: &[Subnet]) -> Option<Subnet> {
        let usable = |subnet: &Subnet| !elsewhere.iter().any(|other| other.overlaps(subnet));
        if let Some(held) = self.given.get(of).filter(|held| pool.overlaps(held) && usable(held)) {
            return Some(*held);
        }
        let others: Vec<_> = self.given.iter().filter(|(id, _)| *id != of).map(|(_, subnet)| *subnet).collect();
        let free = |subnet: &Subnet| !others.iter().any(|other| other.overlaps(subnet));
        let subnet = pool.parts(SUBNET_BITS).find(|subnet| free(subnet) && usable(subnet))?;
        self.given.insert(of.to_owned(), subnet);
        Some(subnet)
    }
}

/// The ranges a routing table (`/proc/net/route`) leads somewhere, the default route apart.
pub fn routed(table: &str) -> Vec<Subnet> {
    let mut found = Vec::new();
    for line in table.lines().skip(1) {
        let fields: Vec<_> = line.split_whitespace().collect();
        let number = |at: usize| fields.get(at).and_then(|field| u32::from_str_radix(field, 16).ok());
        let (Some(destination), Some(mask)) = (number(1), number(7)) else { continue };
        // Both are written as the machine keeps them in memory, so the first byte is the lowest.
        let (destination, mask) =
            (u32::from_le_bytes(destination.to_be_bytes()), u32::from_le_bytes(mask.to_be_bytes()));
        let bits = u8::try_from(mask.leading_ones()).unwrap_or(32);
        if bits == 0 {
            continue;
        }
        if let Ok(subnet) = Subnet::new(destination.into(), bits) {
            found.push(subnet);
        }
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    fn subnet(text: &str) -> Subnet {
        text.parse().unwrap()
    }

    #[test]
    fn an_environment_keeps_its_addresses_and_leaves_what_is_routed_elsewhere() {
        let pool = subnet("10.214.0.0/16");
        let mut allocator = Allocator::default();
        let first = allocator.give("a", pool, &[]).unwrap();
        assert_eq!(
            (first.to_string(), first.slot(0).unwrap().to_string()),
            ("10.214.0.0/27".into(), "10.214.0.2".into())
        );
        assert_eq!((first.gateway().to_string(), first.slots(), first.slot(28)), ("10.214.0.1".into(), 28, None));
        // No instance has the service's.
        assert_eq!(
            (first.slot(27).unwrap().to_string(), first.service().to_string()),
            ("10.214.0.29".into(), "10.214.0.30".into())
        );
        let elsewhere = [subnet("10.214.0.64/26")];
        assert_eq!(allocator.give("b", pool, &elsewhere).unwrap(), subnet("10.214.0.32/27"));
        assert_eq!(allocator.give("c", pool, &elsewhere).unwrap(), subnet("10.214.0.128/27"));
        assert_eq!(allocator.give("a", pool, &elsewhere).unwrap(), first);
        // A route that came since moves it.
        assert_eq!(allocator.give("a", pool, &[subnet("10.214.0.0/26")]).unwrap(), subnet("10.214.0.64/27"));
        assert_eq!(allocator.give("d", subnet("10.9.0.0/27"), &[subnet("10.0.0.0/8")]), None);
    }

    #[test]
    fn a_routing_table_is_read_as_the_kernel_writes_it() {
        let table = "Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\n\
                     eth0\t00000000\t0100A8C0\t0003\t0\t0\t0\t00000000\n\
                     br-1\t0000D60A\t00000000\t0001\t0\t0\t0\tE0FFFFFF\n";
        assert_eq!(routed(table), [subnet("10.214.0.0/27")]);
    }
}
