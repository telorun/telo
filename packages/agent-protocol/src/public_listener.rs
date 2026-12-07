//! Where a machine's edge answers the public: the scheme and port every address of its target is written with.
//! No Node twin.

use crate::shape::{integer, objects, word, words};

/// The word of `features` both sides announce (§9): an agent says `facts.publicListener` only once an answer holds
/// it, and a control plane answers it to an agent whose features hold it.
pub const PUBLIC_LISTENER_FEATURE: &str = "publicListener";

words! {
    pub enum ListenerScheme {
        Https = "https",
        Http = "http",
    }
}

objects! {
    /// Where the edge answers the public; an agent that says nothing of it answers at `https` on 443.
    pub struct PublicListener {
        scheme: ListenerScheme = "scheme", word();
        port: u16 = "port", integer(1, 65_535);
    }
}

impl PublicListener {
    /// What an agent that leaves the member out answers at.
    pub fn https() -> Self {
        Self { scheme: ListenerScheme::Https, port: 443 }
    }
}
