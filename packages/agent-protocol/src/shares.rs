//! Shares (`telo run --share`), gated by the feature `shares` both ways: the hosts of each share a target's router
//! leads to the share relay replica holding its tunnel (the desired item `share`), and how each host stands in
//! that router (`ObservedShare`). No Node twin.

use crate::bounds::{SHARE_HOSTS, SHARE_UPSTREAM_CHARACTERS};
use crate::common::{detail, item_generation};
use crate::sessions::SessionRouteState;
use crate::shape::{list, nullable, objects, of, text_of, unions, word, Text};

/// The word of `features` both sides gate what this module adds by, and the target capability of the same name.
pub const SHARES_FEATURE: &str = "shares";

/// A share's id: 12 of `a-z` and `0-9`, the first label of its hosts.
pub(crate) fn share_id() -> Text {
    text_of("12 of a-z and 0-9", 12, |text| {
        text.len() == 12 && text.bytes().all(|byte| matches!(byte, b'a'..=b'z' | b'0'..=b'9'))
    })
}

/// A host name, never a wildcard.
fn host() -> Text {
    text_of("a lowercase host name", 255, |text| {
        text.split('.').all(|label| {
            (1..=63).contains(&label.len())
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label.bytes().all(|byte| matches!(byte, b'a'..=b'z' | b'0'..=b'9' | b'-'))
        })
    })
}

/// An IP literal and a port, `a.b.c.d:port` or `[v6]:port`, the port not 0: never a name.
fn upstream() -> Text {
    text_of("an IP address and a port above 0", SHARE_UPSTREAM_CHARACTERS, |text| {
        text.parse::<std::net::SocketAddr>().is_ok_and(|address| address.port() != 0)
    })
}

objects! {
    pub struct PresentShare {
        share_id: String = "shareId", share_id();
        generation: u64 = "generation", item_generation();
        /// Every host of the share: `<share id>.<base domain>` (its tunnel's) and `<port>-<share id>.<base
        /// domain>` for each port its run shares, under the target's default base domain.
        hosts: Vec<String> = "hosts", list(SHARE_HOSTS, host());
        /// The share relay replica every host leads to.
        upstream: String = "upstream", upstream();
    }

    /// Its hosts are let go.
    pub struct AbsentShare {
        share_id: String = "shareId", share_id();
        generation: u64 = "generation", item_generation();
    }

    /// A host of the share in the machine's router.
    pub struct ObservedShareRoute {
        host: String = "host", host();
        state: SessionRouteState = "state", word();
        /// Why it is not `programmed`; null otherwise.
        reason: Option<String> = "reason", nullable(detail());
    }

    /// A present share as its agent holds it; an absent one is not reported.
    pub struct ObservedShare {
        share_id: String = "shareId", share_id();
        /// Of the item it acted on last.
        generation: u64 = "generation", item_generation();
        routes: Vec<ObservedShareRoute> = "routes", list(SHARE_HOSTS, of());
    }
}

unions! {
    /// A share of the target. Strict: a guess is wrong.
    pub enum DesiredShare by "state" {
        Present(PresentShare) = "present",
        Absent(AbsentShare) = "absent",
    }
}

impl DesiredShare {
    pub fn id(&self) -> &str {
        match self {
            Self::Present(present) => &present.share_id,
            Self::Absent(absent) => &absent.share_id,
        }
    }

    pub fn generation(&self) -> u64 {
        match self {
            Self::Present(present) => present.generation,
            Self::Absent(absent) => absent.generation,
        }
    }
}
