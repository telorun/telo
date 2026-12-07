//! The connections the driver's watches are carried over. The API server speaks HTTP/2 (ALPN `h2`, which
//! `telorun-http-transport` offers and shares one connection per destination for), so each watch is a stream of a
//! connection, never a connection of its own. Every watch is per namespace and kind, so a cluster of a thousand
//! environments holds thousands: a connection carries at most `CLUSTER_WATCHES_PER_CONNECTION` of them, under what an
//! API server allows one connection, and past it another is opened. Watches go over connections apart from the
//! driver's other requests, which streams waiting for room never hold up. No Node twin.

use std::cell::{Cell, RefCell};
use std::rc::Rc;

use super::api::Cluster;
use crate::bounds::CLUSTER_WATCHES_PER_CONNECTION;

pub struct WatchConnections {
    first: Rc<Cluster>,
    /// Each connection, and how many watches it carries.
    connections: RefCell<Vec<(Rc<Cluster>, Rc<Cell<usize>>)>>,
    per_connection: usize,
}

/// One watch's place on a connection, given back when it is dropped.
pub struct WatchSlot {
    cluster: Rc<Cluster>,
    count: Rc<Cell<usize>>,
}

impl WatchSlot {
    pub fn cluster(&self) -> &Rc<Cluster> {
        &self.cluster
    }
}

impl Drop for WatchSlot {
    fn drop(&mut self) {
        self.count.set(self.count.get().saturating_sub(1));
    }
}

impl WatchConnections {
    pub fn new(cluster: &Cluster) -> Rc<Self> {
        Self::bounded(cluster, CLUSTER_WATCHES_PER_CONNECTION)
    }

    pub fn bounded(cluster: &Cluster, per_connection: usize) -> Rc<Self> {
        Rc::new(Self { first: Rc::new(cluster.sibling()), connections: RefCell::default(), per_connection })
    }

    /// A place for one more watch: on the first connection with room, else on a new one.
    pub fn take(&self) -> WatchSlot {
        let mut connections = self.connections.borrow_mut();
        let room = connections.iter().find(|(_, count)| count.get() < self.per_connection);
        let (cluster, count) = match room {
            Some((cluster, count)) => (Rc::clone(cluster), Rc::clone(count)),
            None => {
                let cluster = match connections.is_empty() {
                    true => Rc::clone(&self.first),
                    false => Rc::new(self.first.sibling()),
                };
                connections.push((Rc::clone(&cluster), Rc::default()));
                (cluster, Rc::clone(&connections[connections.len() - 1].1))
            }
        };
        count.set(count.get() + 1);
        WatchSlot { cluster, count }
    }

    /// The connections watches were ever put on.
    #[cfg(test)]
    pub fn connections(&self) -> usize {
        self.connections.borrow().len()
    }
}

#[cfg(test)]
mod tests {
    use super::super::api::{Endpoint, Token};
    use super::*;

    #[test]
    fn a_thousand_environments_watches_are_carried_by_a_bounded_number_of_connections() {
        let cluster = Cluster::new(Endpoint { base: "http://127.0.0.1:1".into(), token: Token::None, tls: None });
        let watches = WatchConnections::new(&cluster);
        // Each environment's namespace watches its Secrets, Services, Deployments, StatefulSets, NetworkPolicies,
        // routes and pods.
        let mut slots: Vec<WatchSlot> = (0..1000 * 7).map(|_| watches.take()).collect();
        assert_eq!(watches.connections(), (1000 * 7usize).div_ceil(CLUSTER_WATCHES_PER_CONNECTION));
        // A watch that ends gives its place to the next.
        slots.truncate(10);
        drop((0..100).map(|_| watches.take()).collect::<Vec<_>>());
        assert_eq!(watches.connections(), 35);
        let carried = |slot: &WatchSlot| Rc::as_ptr(slot.cluster());
        assert!(slots.iter().all(|slot| carried(slot) == carried(&slots[0])));
    }
}
