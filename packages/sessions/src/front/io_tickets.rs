//! Single-use tickets for the byte channel. A browser cannot set a header on a
//! WebSocket upgrade, so `/io` takes a ticket an authenticated request minted —
//! and no credential ever appears in a URL. No Node twin — the crate runs where
//! no runtime is.

use std::collections::HashMap;

use crate::platform::random;

/// How long a ticket admits (the runner protocol's `IO_TICKET_TTL_MS`).
pub const TICKET_TTL_MS: i64 = 30_000;

pub struct IoTickets {
    held: HashMap<String, (String, i64)>,
}

impl Default for IoTickets {
    fn default() -> Self {
        Self::new()
    }
}

impl IoTickets {
    pub fn new() -> Self {
        IoTickets { held: HashMap::new() }
    }

    /// A ticket for `app` and when it expires, in milliseconds since the epoch.
    pub fn mint(&mut self, app: &str, now_ms: i64) -> std::io::Result<(String, i64)> {
        self.held.retain(|_, (_, expires)| *expires > now_ms);
        let ticket = random::token()?;
        let expires = now_ms + TICKET_TTL_MS;
        self.held.insert(ticket.clone(), (app.to_string(), expires));
        Ok((ticket, expires))
    }

    /// The app a ticket admits to. Any presentation consumes it, so the second
    /// one is refused whatever the first answer was.
    pub fn redeem(&mut self, ticket: &str, now_ms: i64) -> Option<String> {
        let (app, expires) = self.held.remove(ticket)?;
        (expires > now_ms).then_some(app)
    }

    /// Drops every ticket of an app that left the session.
    pub fn forget(&mut self, app: &str) {
        self.held.retain(|_, (held, _)| held != app);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_ticket_admits_once() {
        let mut tickets = IoTickets::new();
        let (ticket, _) = tickets.mint("shop", 1_000).unwrap();
        assert_eq!(tickets.redeem(&ticket, 1_001).as_deref(), Some("shop"));
        assert_eq!(tickets.redeem(&ticket, 1_002), None);
    }

    #[test]
    fn a_ticket_expires_after_thirty_seconds() {
        let mut tickets = IoTickets::new();
        let (ticket, expires) = tickets.mint("shop", 1_000).unwrap();
        assert_eq!(expires, 31_000);
        let (fresh, _) = tickets.mint("shop", 1_000).unwrap();
        assert_eq!(tickets.redeem(&fresh, 30_999).as_deref(), Some("shop"));
        assert_eq!(tickets.redeem(&ticket, 31_000), None);
    }
}
