//! The connections a client keeps. No Node twin.

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, Weak};

use hyper::client::conn::{http1, http2};
use tokio::task::AbortHandle;
use tokio::time::{sleep_until, Instant};

use crate::body::Body;
use crate::bounds::{IDLE_CONNECTIONS, IDLE_CONNECTIONS_PER_HOST, IDLE_CONNECTION_LIFETIME};
use crate::connector::Destination;

/// The task reading and writing a connection, which ends with it.
#[derive(Debug)]
pub(crate) struct Driver(Option<AbortHandle>);

impl Driver {
    pub(crate) fn new(task: AbortHandle) -> Self {
        Self(Some(task))
    }

    pub(crate) fn ended(&self) -> bool {
        self.0.as_ref().is_none_or(AbortHandle::is_finished)
    }

    /// Left to end by itself: a connection switched to another protocol ends its task as it hands the
    /// connection over.
    pub(crate) fn let_go(mut self) {
        self.0 = None;
    }
}

impl Drop for Driver {
    fn drop(&mut self) {
        if let Some(task) = self.0.take() {
            task.abort();
        }
    }
}

/// A connection one request has to itself.
#[derive(Debug)]
pub(crate) struct Http1Connection {
    pub(crate) sender: http1::SendRequest<Body>,
    pub(crate) driver: Driver,
}

/// A connection requests share; it stays open while one of them holds it.
#[derive(Debug, Clone)]
pub(crate) struct Http2Connection {
    pub(crate) sender: http2::SendRequest<Body>,
    pub(crate) driver: Arc<Driver>,
}

#[derive(Debug, Default)]
pub(crate) struct ConnectionPool(Mutex<Connections>);

#[derive(Debug, Default)]
struct Connections {
    /// Oldest first.
    idle: VecDeque<(Destination, Http1Connection, Instant)>,
    shared: HashMap<Destination, (Http2Connection, Instant)>,
    reaping: bool,
}

impl ConnectionPool {
    fn connections(&self) -> MutexGuard<'_, Connections> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The newest idle connection, which is the least likely to have been closed.
    pub(crate) fn idle(&self, to: &Destination) -> Option<Http1Connection> {
        let mut connections = self.connections();
        let at = connections.idle.iter().rposition(|(destination, ..)| destination == to)?;
        connections.idle.remove(at).map(|(_, connection, _)| connection)
    }

    pub(crate) fn shared(&self, to: &Destination) -> Option<Http2Connection> {
        let mut connections = self.connections();
        if connections.shared.get(to).is_some_and(|(connection, _)| connection.sender.is_closed()) {
            connections.shared.remove(to);
        }
        let (connection, used) = connections.shared.get_mut(to)?;
        *used = Instant::now();
        Some(connection.clone())
    }

    pub(crate) fn keep(self: &Arc<Self>, to: Destination, connection: Http1Connection) {
        if connection.driver.ended() {
            return;
        }
        let mut connections = self.connections();
        let at_host = connections.idle.iter().filter(|(destination, ..)| *destination == to).count();
        if at_host >= IDLE_CONNECTIONS_PER_HOST {
            connections.drop_oldest(Some(&to));
        } else if connections.idle.len() >= IDLE_CONNECTIONS {
            connections.drop_oldest(None);
        }
        connections.idle.push_back((to, connection, Instant::now()));
        self.reap(&mut connections);
    }

    pub(crate) fn share(self: &Arc<Self>, to: Destination, connection: Http2Connection) {
        let mut connections = self.connections();
        if connections.shared.len() >= IDLE_CONNECTIONS && !connections.shared.contains_key(&to) {
            let oldest = connections.shared.iter().min_by_key(|(_, (_, used))| *used).map(|(to, _)| to.clone());
            if let Some(oldest) = oldest {
                connections.shared.remove(&oldest);
            }
        }
        connections.shared.insert(to, (connection, Instant::now()));
        self.reap(&mut connections);
    }

    /// No longer handed out; the requests on it keep it until they are done.
    pub(crate) fn forget(&self, to: &Destination, connection: &Http2Connection) {
        let mut connections = self.connections();
        if connections.shared.get(to).is_some_and(|(held, _)| Arc::ptr_eq(&held.driver, &connection.driver)) {
            connections.shared.remove(to);
        }
    }

    /// Closes what has been idle too long, for as long as there is something to close.
    fn reap(self: &Arc<Self>, connections: &mut Connections) {
        if std::mem::replace(&mut connections.reaping, true) {
            return;
        }
        let pool = Arc::downgrade(self);
        let next = Instant::now() + IDLE_CONNECTION_LIFETIME;
        tokio::spawn(async move {
            let mut next = next;
            loop {
                sleep_until(next).await;
                match Self::reaped(&pool) {
                    Some(later) => next = later,
                    None => return,
                }
            }
        });
    }

    fn reaped(pool: &Weak<Self>) -> Option<Instant> {
        let pool = pool.upgrade()?;
        let mut connections = pool.connections();
        let now = Instant::now();
        connections.idle.retain(|(_, _, since)| *since + IDLE_CONNECTION_LIFETIME > now);
        connections.shared.retain(|_, (connection, used)| {
            if Arc::strong_count(&connection.driver) > 1 {
                *used = now;
            }
            *used + IDLE_CONNECTION_LIFETIME > now
        });
        let oldest = connections.idle.iter().map(|(_, _, since)| *since);
        let oldest = oldest.chain(connections.shared.values().map(|(_, used)| *used)).min();
        connections.reaping = oldest.is_some();
        oldest.map(|since| since + IDLE_CONNECTION_LIFETIME)
    }
}

impl Connections {
    fn drop_oldest(&mut self, to: Option<&Destination>) {
        let at = self.idle.iter().position(|(destination, ..)| to.is_none_or(|to| destination == to));
        if let Some(at) = at {
            self.idle.remove(at);
        }
    }
}
