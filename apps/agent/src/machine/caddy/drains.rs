//! Proxies beside the one in force, drained before they end: each that listens is loaded with a configuration
//! that listens on nothing, so that what it holds goes on and nothing new reaches it, and is stopped one grace
//! after this program saw it so. Only this program knows when: one started again sees it drained anew and
//! waits a whole grace, so a kill makes the cut later and never sooner, whatever the clock does. Pure. No Node
//! twin.

use std::collections::{BTreeMap, BTreeSet};
use std::time::Duration;

use tokio::time::Instant;

/// What one beside the one in force says of its configuration.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Found {
    Listens,
    Drained,
    /// It does not answer: nothing is loaded, and it ends over its own grace once it is stopped.
    Silent,
}

impl Found {
    /// Whether draining it cuts what it holds: requests it holds for an instance end with what it listens by.
    pub fn cuts(self) -> bool {
        self == Self::Listens
    }
}

#[derive(Debug, Default)]
pub struct Drains {
    /// By proxy: when this program loaded it with nothing to listen on, or found it so.
    seen: BTreeMap<String, Instant>,
    /// Being stopped: none of them is taken into force again.
    stopping: BTreeSet<String>,
}

impl Drains {
    /// Notes it drained now, where it was not seen so before.
    pub fn drained(&mut self, id: &str, now: Instant) {
        self.seen.entry(id.to_owned()).or_insert(now);
    }

    /// When it was seen drained.
    pub fn since(&self, id: &str) -> Option<Instant> {
        self.seen.get(id).copied()
    }

    /// It listened again, as the one in force or by itself: what it was seen as is forgotten.
    pub fn in_force(&mut self, id: &str) {
        self.seen.remove(id);
    }

    /// Takes it to be stopped: only where it has been drained since `since` and a grace has passed since.
    pub fn claim(&mut self, id: &str, since: Instant, grace: Duration, now: Instant) -> bool {
        if self.seen.get(id) != Some(&since) || now < since + grace {
            return false;
        }
        self.seen.remove(id);
        self.stopping.insert(id.to_owned());
        true
    }

    pub fn is_stopping(&self, id: &str) -> bool {
        self.stopping.contains(id)
    }

    /// It ended, or ending it failed and it is seen anew.
    pub fn stopped(&mut self, id: &str) {
        self.stopping.remove(id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const GRACE: Duration = Duration::from_secs(60);

    #[test]
    fn one_that_listens_is_drained_once_and_stopped_a_grace_after() {
        assert!(Found::Listens.cuts() && !Found::Silent.cuts() && !Found::Drained.cuts());
        let (mut drains, at) = (Drains::default(), Instant::now());
        assert!(drains.since("a").is_none());
        drains.drained("a", at);
        // Found drained again at the next reconcile, it was drained when it was first.
        drains.drained("a", at + Duration::from_secs(30));
        assert_eq!(drains.since("a"), Some(at));
        assert!(!drains.claim("a", at, GRACE, at + GRACE - Duration::from_millis(1)));
        assert!(drains.claim("a", at, GRACE, at + GRACE));
        assert!(drains.is_stopping("a") && drains.since("a").is_none());
        // Claimed once.
        assert!(!drains.claim("a", at, GRACE, at + GRACE));
        drains.stopped("a");
        assert!(!drains.is_stopping("a"));
    }

    #[test]
    fn a_program_started_mid_drain_never_stops_sooner() {
        let killed = Instant::now();
        // What the program before saw is gone with it: the one it drained is drained still, and seen so now.
        let started = killed + Duration::from_secs(20);
        let mut drains = Drains::default();
        assert!(!Found::Drained.cuts());
        drains.drained("a", started);
        assert!(!drains.claim("a", started, GRACE, killed + GRACE));
        assert!(drains.claim("a", started, GRACE, started + GRACE));
    }

    #[test]
    fn one_that_listens_again_is_stopped_a_grace_after_it_was_drained_again() {
        let (mut drains, at) = (Drains::default(), Instant::now());
        drains.drained("a", at);
        drains.in_force("a");
        assert!(!drains.claim("a", at, GRACE, at + GRACE));
        // Drained again later, as one the engine started again is, it is stopped a grace after that, and not by
        // what waited for the first.
        let again = at + Duration::from_secs(10);
        drains.drained("a", again);
        assert!(!drains.claim("a", at, GRACE, again + GRACE));
        assert!(drains.claim("a", again, GRACE, again + GRACE));
    }
}
