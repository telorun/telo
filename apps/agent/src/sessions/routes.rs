//! The session route table: each session host (`<session id>.<base>` to its front's session-origin listener,
//! `<port>-<session id>.<base>` to that port of its apps) and each share host (to the share relay holding the
//! share's tunnel), and where it leads, handed whole to whatever routes those hosts on the machine. No Node twin.

use std::cell::RefCell;
use std::collections::BTreeMap;
use std::net::SocketAddr;
use std::rc::Rc;

use telo_agent_protocol::{DesiredShare, ObservedShare, ObservedShareRoute, PresentShare, SessionRouteState};

use crate::holdings::Holdings;

/// One host of a session or a share, and where it leads.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
pub struct SessionRoute {
    pub host: String,
    pub upstream: SocketAddr,
    /// The session whose host it is, or the share: what a router keeps whole. Sessions and shares draw their ids
    /// from one namespace, so neither is the other.
    pub session_id: String,
    /// The app port it leads to; `None` for the session origin.
    pub port: Option<u16>,
}

/// What leads session hosts to their upstreams on the machine: handed the whole table whenever it changes.
pub trait SessionRouter {
    fn apply(&self, table: &[SessionRoute]);

    /// How a host stands in it, and why where it is not programmed.
    fn status(&self, host: &str) -> (SessionRouteState, Option<String>);
}

/// Where no router runs: the table is kept, and every host is pending, for why.
#[derive(Default)]
pub struct Unrouted {
    table: RefCell<Vec<SessionRoute>>,
    why: Option<String>,
}

impl Unrouted {
    pub fn because(why: &str) -> Self {
        Self { table: RefCell::default(), why: Some(why.to_owned()) }
    }

    pub fn table(&self) -> Vec<SessionRoute> {
        self.table.borrow().clone()
    }
}

impl SessionRouter for Unrouted {
    fn apply(&self, table: &[SessionRoute]) {
        *self.table.borrow_mut() = table.to_vec();
    }

    fn status(&self, _: &str) -> (SessionRouteState, Option<String>) {
        let why = self.why.as_deref().unwrap_or("No session router runs on this machine.");
        (SessionRouteState::Pending, Some(why.to_owned()))
    }
}

/// The session table and every share's hosts beside it, handed whole to the router it wraps: the sessions' as their
/// substrate hands them, the shares' as their items say.
pub struct WithShares {
    router: Rc<dyn SessionRouter>,
    sessions: RefCell<Vec<SessionRoute>>,
    shares: RefCell<Vec<SessionRoute>>,
    /// Each present share as its item says, by its id; with why it is not routed, where it is not.
    items: RefCell<BTreeMap<String, (PresentShare, Option<String>)>>,
}

impl WithShares {
    pub fn new(router: Rc<dyn SessionRouter>) -> Rc<Self> {
        Rc::new(Self { router, sessions: RefCell::default(), shares: RefCell::default(), items: RefCell::default() })
    }

    /// Makes the shares' hosts those of every present share the ledger holds.
    pub async fn take(&self, holdings: &Holdings) -> Result<(), String> {
        let mut items = BTreeMap::new();
        for (id, head) in holdings.shares.all() {
            if !head.present {
                continue;
            }
            if let Some(DesiredShare::Present(item)) = holdings.share(&id).await.map_err(|error| error.to_string())? {
                items.insert(id, item);
            }
        }
        self.hold(items);
        Ok(())
    }

    /// Makes the shares' hosts those of `items`, every present share by its id.
    pub fn hold(&self, items: BTreeMap<String, PresentShare>) {
        let mut routes = Vec::new();
        let mut held = BTreeMap::new();
        for (id, item) in items {
            let why = match item.upstream.parse::<SocketAddr>() {
                Ok(upstream) => {
                    routes.extend(item.hosts.iter().map(|host| SessionRoute {
                        host: host.clone(),
                        upstream,
                        session_id: id.clone(),
                        port: None,
                    }));
                    None
                }
                Err(_) => Some(format!("Its relay's address, {}, is no IP address and port.", item.upstream)),
            };
            held.insert(id, (item, why));
        }
        routes.sort();
        *self.items.borrow_mut() = held;
        if *self.shares.borrow() != routes {
            *self.shares.borrow_mut() = routes;
            self.hand_on();
        }
    }

    fn hand_on(&self) {
        let mut table = self.sessions.borrow().clone();
        table.extend(self.shares.borrow().iter().cloned());
        table.sort();
        self.router.apply(&table);
    }

    /// The relay of every present share whose hosts are handed on: what the router reaches for them.
    pub fn upstreams(&self) -> Vec<SocketAddr> {
        let mut upstreams: Vec<SocketAddr> = self.shares.borrow().iter().map(|route| route.upstream).collect();
        upstreams.sort_unstable();
        upstreams.dedup();
        upstreams
    }

    /// How a present share's hosts stand in the router; `None` for one the ledger holds absent or not at all.
    pub fn share(&self, id: &str) -> Option<ObservedShare> {
        let items = self.items.borrow();
        let (item, why) = items.get(id)?;
        let routes = item.hosts.iter().map(|host| {
            let (state, reason) = match why {
                Some(why) => (SessionRouteState::Unprogrammed, Some(why.clone())),
                None => self.router.status(host),
            };
            ObservedShareRoute { host: host.clone(), state, reason }
        });
        Some(ObservedShare { share_id: id.to_owned(), generation: item.generation, routes: routes.collect() })
    }
}

impl SessionRouter for WithShares {
    fn apply(&self, table: &[SessionRoute]) {
        *self.sessions.borrow_mut() = table.to_vec();
        self.hand_on();
    }

    fn status(&self, host: &str) -> (SessionRouteState, Option<String>) {
        self.router.status(host)
    }
}
