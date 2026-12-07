//! **Loopback ports**, where a driver's workloads share the machine's own loopback (`Instances::host`): one
//! allocator gives every port a workload listens on there — each declared port and the health listener of each
//! instance — so that sessions, overlapping versions and the user's own programs never meet on one. What it gave
//! is kept in the record of whoever holds it (an environment's run record, per version and slot) for as long as
//! that is there; this is the machine-wide view of it, rebuilt from those records at each start. A port is
//! looked at before every start, and one another program holds is given up for another. No Node twin.

use std::collections::BTreeMap;
use std::net::{Ipv4Addr, TcpListener};

use crate::bounds::LOOPBACK_PORTS;

/// Where every workload on loopback listens.
pub const LOOPBACK: Ipv4Addr = Ipv4Addr::LOCALHOST;

/// Which holder has which port.
#[derive(Debug, Default)]
pub struct Ports {
    held: BTreeMap<u16, String>,
}

/// Whether nothing listens on `port` of loopback now.
pub fn free(port: u16) -> bool {
    TcpListener::bind((LOOPBACK, port)).is_ok()
}

impl Ports {
    /// What a record says `holder` has.
    pub fn hold(&mut self, holder: &str, port: u16) {
        self.held.insert(port, holder.to_owned());
    }

    /// Every port of `holder` is given back.
    pub fn release(&mut self, holder: &str) {
        self.held.retain(|_, of| of != holder);
    }

    /// One port of `holder` is given back.
    pub fn release_port(&mut self, holder: &str, port: u16) {
        if self.held.get(&port).is_some_and(|of| of == holder) {
            self.held.remove(&port);
        }
    }

    /// A port no holder has and `free` says nothing else listens on, beginning at `start` (random, so that two
    /// machines on one computer seldom meet); `None` where there is none.
    pub fn give(&mut self, holder: &str, start: u16, free: impl Fn(u16) -> bool) -> Option<u16> {
        let (first, last) = (*LOOPBACK_PORTS.start(), *LOOPBACK_PORTS.end());
        let start = start.clamp(first, last);
        let port = (start..=last).chain(first..start).find(|port| !self.held.contains_key(port) && free(*port))?;
        self.hold(holder, port);
        Some(port)
    }

    /// Ports `holder` keeps, each `free` or given up for another: the same where nothing else listens there,
    /// another for each one held by somebody else, one for each name that has none; `None` where there are no more.
    pub fn keep(
        &mut self,
        holder: &str,
        had: &BTreeMap<String, u16>,
        names: &[String],
        start: u16,
        free: impl Fn(u16) -> bool,
    ) -> Option<BTreeMap<String, u16>> {
        let mut kept = BTreeMap::new();
        for name in names {
            match had.get(name) {
                Some(port) if self.held.get(port).is_none_or(|of| of == holder) && free(*port) => {
                    self.hold(holder, *port);
                    kept.insert(name.clone(), *port);
                }
                held => {
                    if let Some(port) = held {
                        self.release_port(holder, *port);
                    }
                    kept.insert(name.clone(), self.give(holder, start, &free)?);
                }
            }
        }
        for (name, port) in had {
            if !kept.contains_key(name) {
                self.release_port(holder, *port);
            }
        }
        Some(kept)
    }
}

/// A place to begin looking, spread over the range.
pub fn start() -> u16 {
    let spread = u32::from(LOOPBACK_PORTS.end() - LOOPBACK_PORTS.start()) + 1;
    let random = crate::random::random_hex::<2>().ok().and_then(|hex| u32::from_str_radix(&hex, 16).ok()).unwrap_or(0);
    LOOPBACK_PORTS.start() + u16::try_from(random % spread).unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeSet;

    use super::*;

    fn names(of: &[&str]) -> Vec<String> {
        of.iter().map(|name| (*name).to_owned()).collect()
    }

    #[test]
    fn one_allocator_never_gives_one_port_twice_across_holders_and_skips_what_is_not_free() {
        let mut ports = Ports::default();
        let first = *LOOPBACK_PORTS.start();
        let a = ports.keep("a", &BTreeMap::new(), &names(&["http", "health"]), first, |_| true).unwrap();
        // Another session's and another version's apps default to the same declared port; each has its own.
        let b = ports.keep("b", &BTreeMap::new(), &names(&["http", "health"]), first, |port| port != first + 2).unwrap();
        let all: BTreeSet<u16> = a.values().chain(b.values()).copied().collect();
        assert_eq!(all.len(), 4);
        assert!(!all.contains(&(first + 2)), "a port something else listens on is never given");
        // Wrapping around the end of the range.
        let last = *LOOPBACK_PORTS.end();
        assert_eq!(ports.give("c", last, |_| true), Some(last));
        // First of what no holder has, from the range's start: the port that was not free is now.
        assert_eq!(ports.give("d", last, |_| true), Some(first + 2));
    }

    #[test]
    fn what_is_kept_stays_unless_a_foreign_listener_holds_it_and_a_name_gone_is_given_back() {
        let mut ports = Ports::default();
        let first = *LOOPBACK_PORTS.start();
        let had = ports.keep("a", &BTreeMap::new(), &names(&["http", "admin"]), first, |_| true).unwrap();
        let again = ports.keep("a", &had, &names(&["http", "admin"]), first, |_| true).unwrap();
        assert_eq!(again, had);
        let taken = had["http"];
        let moved = ports.keep("a", &had, &names(&["http"]), first, |port| port != taken).unwrap();
        assert_ne!(moved["http"], taken, "a foreign listener's port is given up for another");
        assert!(!moved.contains_key("admin"));
        // What was given up is anyone's again, the foreign one once it is free.
        assert_eq!(ports.give("b", had["admin"], |_| true), Some(had["admin"]));
        ports.release("a");
        assert_eq!(ports.give("c", moved["http"], |_| true), Some(moved["http"]));
    }

    #[test]
    fn a_port_held_on_loopback_is_not_free() {
        let listener = TcpListener::bind((LOOPBACK, 0)).unwrap();
        assert!(!free(listener.local_addr().unwrap().port()));
    }
}
