//! The table: which upstream each host leads to.

use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::{PoisonError, RwLock, RwLockReadGuard, RwLockWriteGuard};

use crate::bounds::HOST_BYTES;

/// The last table applied, read by every request and changed in place. Kept in memory only.
#[derive(Debug, Default)]
pub struct Routes(RwLock<Table>, tokio::sync::Notify);

#[derive(Debug, Default)]
struct Table {
    revision: Option<u64>,
    /// Keyed by the host in ASCII lower case.
    hosts: HashMap<Box<str>, SocketAddr>,
}

/// One route of a table, its host in lower case.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Route {
    pub host: String,
    pub upstream: SocketAddr,
}

impl Routes {
    fn read(&self) -> RwLockReadGuard<'_, Table> {
        self.0.read().unwrap_or_else(PoisonError::into_inner)
    }

    fn write(&self) -> RwLockWriteGuard<'_, Table> {
        self.0.write().unwrap_or_else(PoisonError::into_inner)
    }

    /// Where `host` leads, matched exactly, ASCII case-insensitive. `host` carries no port.
    pub fn lookup(&self, host: &str) -> Option<SocketAddr> {
        if host.bytes().any(|byte| byte.is_ascii_uppercase()) {
            return self.read().hosts.get(host.to_ascii_lowercase().as_str()).copied();
        }
        self.read().hosts.get(host).copied()
    }

    /// The revision of the table applied last (`None` before any) and every route, in no order.
    pub fn snapshot(&self) -> (Option<u64>, Vec<Route>) {
        let table = self.read();
        let routes = table.hosts.iter().map(|(host, upstream)| Route { host: host.to_string(), upstream: *upstream });
        (table.revision, routes.collect())
    }

    /// Replaces the whole table with `routes`, whose hosts are distinct and in lower case.
    pub(crate) fn replace(&self, revision: Option<u64>, routes: Vec<Route>) {
        let hosts = routes.into_iter().map(|route| (route.host.into_boxed_str(), route.upstream)).collect();
        *self.write() = Table { revision, hosts };
        self.1.notify_one();
    }

    /// Resolves once a table has been applied (a `table` message, or one handed over).
    pub async fn held(&self) {
        // `notify_one` keeps a permit, so a table applied between the look and the wait is not missed.
        while self.read().revision.is_none() {
            self.1.notified().await;
        }
    }

    /// Sets and removes routes in place, at a cost of the change alone.
    pub(crate) fn change(&self, revision: u64, set: Vec<Route>, remove: Vec<String>) {
        let mut table = self.write();
        for host in remove {
            table.hosts.remove(host.as_str());
        }
        for route in set {
            table.hosts.insert(route.host.into_boxed_str(), route.upstream);
        }
        table.revision = Some(revision);
        drop(table);
        self.1.notify_one();
    }
}

/// A host a route may name, in lower case: a DNS name of at most 253 bytes whose labels are 1 to 63
/// letters, digits and hyphens, neither beginning nor ending with a hyphen, with no trailing dot.
pub fn route_host(text: &str) -> Option<String> {
    if text.is_empty() || text.len() > HOST_BYTES {
        return None;
    }
    let label = |label: &str| {
        (1..=63).contains(&label.len())
            && label.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
            && !label.starts_with('-')
            && !label.ends_with('-')
    };
    text.split('.').all(label).then(|| text.to_ascii_lowercase())
}

/// An upstream: an IP literal and a port other than 0 (`a.b.c.d:port` or `[v6]:port`), never a name.
pub fn upstream(text: &str) -> Option<SocketAddr> {
    text.parse::<SocketAddr>().ok().filter(|address| address.port() != 0)
}
