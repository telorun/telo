//! What of the machine's packets this agent decides: where each environment's one address leads, and what no
//! instance may reach. One owner of all of it, over a port that puts it in force. No Node twin.
//!
//! A service address is the machine's own programs' alone: it is on no interface and is translated where the
//! machine sends, so what an instance or another machine sends there leads nowhere.

use std::cell::{Cell, RefCell};
use std::collections::BTreeMap;
use std::net::{Ipv4Addr, SocketAddrV4};
use std::rc::Rc;

use tokio::sync::Mutex;

use super::instances::Closed;
use crate::Work;

/// One environment's address, for its life, and where each port of it leads now.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Service {
    pub address: Ipv4Addr,
    /// A port that leads nowhere refuses.
    pub ports: BTreeMap<u16, Vec<SocketAddrV4>>,
}

/// All of it.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Filtered {
    pub closed: Closed,
    /// By their environments.
    pub services: BTreeMap<String, Service>,
}

/// What an implementation promises: each change is in force at once and whole, for connections opened from
/// then on; one that is open keeps where it leads. A failure changes nothing.
pub trait PacketFilter {
    fn put<'a>(&'a self, filtered: &'a Filtered) -> Work<'a, Result<(), String>>;

    /// Puts one service in place of another, and touches nothing else.
    fn switch<'a>(&'a self, before: Option<&'a Service>, after: Option<&'a Service>) -> Work<'a, Result<(), String>>;

    /// Whether exactly this is in force.
    fn holds<'a>(&'a self, filtered: &'a Filtered) -> Work<'a, Result<bool, String>>;

    /// Resolves once somebody else changed it.
    fn touched(&self) -> Work<'_, Result<(), String>>;

    fn remove(&self) -> Work<'_, Result<(), String>>;
}

/// None at all: a test that has no right to the machine's network, and a host that has no packet filter to program
/// (a machine where only this program's own children listen).
pub struct Unfiltered;

impl PacketFilter for Unfiltered {
    fn put<'a>(&'a self, _: &'a Filtered) -> Work<'a, Result<(), String>> {
        Box::pin(std::future::ready(Ok(())))
    }

    fn switch<'a>(&'a self, _: Option<&'a Service>, _: Option<&'a Service>) -> Work<'a, Result<(), String>> {
        Box::pin(std::future::ready(Ok(())))
    }

    fn holds<'a>(&'a self, _: &'a Filtered) -> Work<'a, Result<bool, String>> {
        Box::pin(std::future::ready(Ok(true)))
    }

    fn touched(&self) -> Work<'_, Result<(), String>> {
        Box::pin(std::future::pending())
    }

    fn remove(&self) -> Work<'_, Result<(), String>> {
        Box::pin(std::future::ready(Ok(())))
    }
}

/// Since when, in milliseconds since the epoch, each port of an environment's address has led to each endpoint.
type LedSince = BTreeMap<String, BTreeMap<(u16, SocketAddrV4), i64>>;

/// The one owner.
pub struct Filtering {
    filter: Rc<dyn PacketFilter>,
    wanted: RefCell<Filtered>,
    /// What is wanted was put in force, and nobody else was heard of since.
    in_force: Cell<bool>,
    /// Since when each endpoint has been in force without a break, as this program confirmed it: from the first
    /// time after its start that it found or put it so.
    led_since: RefCell<LedSince>,
    /// One change at a time.
    turn: Mutex<()>,
}

impl Filtering {
    pub fn new(filter: Rc<dyn PacketFilter>) -> Self {
        Self {
            filter,
            wanted: RefCell::default(),
            in_force: Cell::new(false),
            led_since: RefCell::default(),
            turn: Mutex::default(),
        }
    }

    /// Since when the port `port` of the environment's address has led to `endpoint` in force, without a break.
    pub fn led_since(&self, environment_id: &str, port: u16, endpoint: SocketAddrV4) -> Option<i64> {
        self.led_since.borrow().get(environment_id)?.get(&(port, endpoint)).copied()
    }

    /// Notes that what is wanted of `environment_id`, or of all where `None`, is in force now; `anew` where it was
    /// put in place whole, so that nothing of it was in force without a break.
    fn confirmed(&self, environment_id: Option<&str>, anew: bool) {
        let at = crate::instants::now();
        let wanted = self.wanted.borrow();
        let mut led_since = self.led_since.borrow_mut();
        if environment_id.is_none() {
            led_since.retain(|id, _| wanted.services.contains_key(id));
        }
        for (id, service) in &wanted.services {
            if environment_id.is_some_and(|only| only != id) {
                continue;
            }
            let before = match anew {
                true => BTreeMap::new(),
                false => led_since.remove(id).unwrap_or_default(),
            };
            let endpoints = service.ports.iter().flat_map(|(port, to)| to.iter().map(move |to| (*port, *to)));
            let led: BTreeMap<_, _> =
                endpoints.map(|endpoint| (endpoint, before.get(&endpoint).copied().unwrap_or(at))).collect();
            led_since.insert(id.clone(), led);
        }
        if let Some(id) = environment_id.filter(|id| !wanted.services.contains_key(*id)) {
            led_since.remove(id);
        }
    }

    /// What is to be in force from the first [`Self::close`] on.
    pub fn resume(&self, environment_id: &str, service: Service) {
        self.wanted.borrow_mut().services.insert(environment_id.to_owned(), service);
    }

    /// Closes what is to be closed, and puts in force whatever is not.
    pub async fn close(&self, closed: Closed) -> Result<(), String> {
        let _turn = self.turn.lock().await;
        self.wanted.borrow_mut().closed = closed;
        self.make_true().await
    }

    /// Puts in force what somebody else undid.
    pub async fn restore(&self) -> Result<(), String> {
        let _turn = self.turn.lock().await;
        self.make_true().await
    }

    async fn make_true(&self) -> Result<(), String> {
        let wanted = self.wanted.borrow().clone();
        self.in_force.set(false);
        if !self.knows_closed() {
            // What an earlier run closed stays closed.
            return Err("what is to be closed is not known yet".to_owned());
        }
        let anew = !self.filter.holds(&wanted).await?;
        if anew {
            self.filter.put(&wanted).await?;
        }
        self.in_force.set(true);
        self.confirmed(None, anew);
        Ok(())
    }

    /// Whether what is to be closed is known: nothing is put in force before.
    pub fn knows_closed(&self) -> bool {
        self.wanted.borrow().closed.pool.is_some()
    }

    /// Whether the environment's address leads there already.
    pub fn leads(&self, environment_id: &str, service: Option<&Service>) -> bool {
        (self.in_force.get() || service.is_none()) && self.wanted.borrow().services.get(environment_id) == service
    }

    /// Has the environment's address lead there, and answers once it does.
    pub async fn lead(&self, environment_id: &str, service: Option<Service>) -> Result<(), String> {
        let _turn = self.turn.lock().await;
        let before = {
            let services = &mut self.wanted.borrow_mut().services;
            match service.clone() {
                Some(service) => services.insert(environment_id.to_owned(), service),
                None => services.remove(environment_id),
            }
        };
        if self.in_force.get() {
            if before == service {
                return Ok(());
            }
            match self.filter.switch(before.as_ref(), service.as_ref()).await {
                Ok(()) => {
                    self.confirmed(Some(environment_id), false);
                    return Ok(());
                }
                // It was not as it was left: all of it is put in place.
                Err(why) => tracing::warn!(why, "the packet filter is not as it was left"),
            }
        }
        self.make_true().await
    }

    pub async fn touched(&self) -> Result<(), String> {
        self.filter.touched().await
    }

    pub async fn remove(&self) -> Result<(), String> {
        let _turn = self.turn.lock().await;
        self.in_force.set(false);
        self.led_since.borrow_mut().clear();
        self.filter.remove().await
    }
}
