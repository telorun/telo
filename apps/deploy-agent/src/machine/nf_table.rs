//! The packet filter that is the kernel's: one table of nf_tables, changed in place. No Node twin.
//!
//! `closed` and `ports` drop what instances send, before any address is translated and whoever it is to: `53`
//! to a link-local address passes, since a cloud's resolver is at one, and everything else to a link-local
//! address, or to a network of the control plane, is dropped; so is what the machine itself would be given at
//! a closed port. `services` translates where the machine sends to a service address, by one chain for each
//! address and port, and `unserved` refuses what led nowhere.

use std::cell::RefCell;
use std::collections::{BTreeMap, BTreeSet};
use std::net::Ipv4Addr;
use std::rc::Rc;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex, PoisonError};

use super::netfilter::{
    attribute, listed, says, text_of, Attributes, Batch, Changes, Connection, Failed, ACCEPT, APPEND, CREATE,
    DELETE_CHAIN, DELETE_ELEMENT, DELETE_RULE, DELETE_TABLE, DESTINATION, DROP, GET_CHAIN, GET_ELEMENT, GET_RULE,
    GET_SET, LOCAL_IN, LOCAL_OUT, NEW_CHAIN, NEW_ELEMENT, NEW_RULE, NEW_SET, NEW_TABLE, PRE_ROUTING, PRIORITY_FILTER,
    PRIORITY_RAW, PRIORITY_TRANSLATED, SOURCE, TCP, UDP,
};
use super::packet_filter::{Filtered, PacketFilter, Service};
use super::subnets::Subnet;
use crate::files::blocking;
use crate::Work;

pub const TABLE: &str = "telo-deploy-agent";
const CLOSED: &str = "closed";
const PORTS: &str = "ports";
const SERVICES: &str = "services";
const UNSERVED: &str = "unserved";
/// The set of service addresses, and the map from each with a port to the chain it leads by.
const ADDRESSES: &str = "addresses";
const LEADS: &str = "leads";
const LINK_LOCAL: (Ipv4Addr, u8) = (Ipv4Addr::new(169, 254, 0, 0), 16);
const DNS: u16 = 53;

/// What a message that is refused is named by.
const OF_TABLE: &str = "a table";
const OF_CLOSED: &str = "a rule on what instances send";
const OF_NAT: &str = "address translation (NAT)";
const OF_REJECT: &str = "refusing connections (reject)";

/// What there is of a table, each chain and set by its name.
#[derive(Debug, Default)]
struct Content {
    chains: BTreeMap<String, Chain>,
    sets: BTreeMap<&'static str, Set>,
}

#[derive(Debug)]
struct Chain {
    attributes: Attributes,
    rules: Vec<Attributes>,
    what: &'static str,
}

#[derive(Debug)]
struct Set {
    attributes: Attributes,
    /// By their keys.
    elements: BTreeMap<Vec<u8>, Attributes>,
}

impl Content {
    fn of(filtered: &Filtered) -> Result<Self, String> {
        let mut content = Self::base();
        content.close(filtered)?;
        for service in filtered.services.values() {
            content.serve(service);
        }
        Ok(content)
    }

    fn base() -> Self {
        let chain = |attributes, rules, what| Chain { attributes, rules, what };
        let set = |attributes| Set { attributes, elements: BTreeMap::new() };
        let leads = Attributes::default().of_protocol(TCP).goes_by(LEADS);
        let refuses = Attributes::default().of_protocol(TCP).is_to(ADDRESSES).refused();
        Self {
            chains: BTreeMap::from([
                (SERVICES.to_owned(), {
                    chain(Attributes::hooked("nat", LOCAL_OUT, PRIORITY_TRANSLATED), vec![leads], OF_NAT)
                }),
                (UNSERVED.to_owned(), {
                    chain(Attributes::hooked("filter", LOCAL_OUT, PRIORITY_FILTER), vec![refuses], OF_REJECT)
                }),
            ]),
            sets: BTreeMap::from([(ADDRESSES, set(Attributes::addresses())), (LEADS, set(Attributes::verdicts()))]),
        }
    }

    fn close(&mut self, filtered: &Filtered) -> Result<(), String> {
        let Some(pool) = filtered.closed.pool else { return Ok(()) };
        let link_local = Subnet::new(LINK_LOCAL.0, LINK_LOCAL.1)?;
        let from_pool = || Attributes::default().within(SOURCE, &pool);
        let resolver = |protocol| from_pool().within(DESTINATION, &link_local).at_port(protocol, DNS).verdict(ACCEPT);
        let networks = std::iter::once(&link_local).chain(&filtered.closed.networks);
        let networks = networks.map(|network| from_pool().within(DESTINATION, network).verdict(DROP));
        let ports = filtered.closed.ports.iter().map(|port| from_pool().at_port(TCP, *port).verdict(DROP));
        let closed = Chain {
            attributes: Attributes::hooked("filter", PRE_ROUTING, PRIORITY_RAW),
            rules: [UDP, TCP].map(resolver).into_iter().chain(networks).collect(),
            what: OF_CLOSED,
        };
        let ports = Chain {
            attributes: Attributes::hooked("filter", LOCAL_IN, PRIORITY_FILTER),
            rules: ports.collect(),
            what: OF_CLOSED,
        };
        self.chains.extend([(CLOSED.to_owned(), closed), (PORTS.to_owned(), ports)]);
        Ok(())
    }

    fn serve(&mut self, service: &Service) {
        let address = service.address;
        let mut element = |set: &str, key: Vec<u8>, chain: Option<&str>| {
            if let Some(set) = self.sets.get_mut(set) {
                let element = Attributes::element(&key, chain);
                set.elements.insert(key, element);
            }
        };
        element(ADDRESSES, address.octets().to_vec(), None);
        for (port, endpoints) in &service.ports {
            let name = format!("service-{}-{port}", address.to_string().replace('.', "-"));
            // As wide as a register.
            let key = [&address.octets()[..], &port.to_be_bytes(), &[0, 0]].concat();
            element(LEADS, key, Some(&name));
            let rules = endpoints.iter().zip((1..=endpoints.len()).rev()).map(|(endpoint, left)| {
                let rule = match u32::try_from(left) {
                    Ok(left) if left > 1 => Attributes::default().one_of(left),
                    _ => Attributes::default(),
                };
                rule.leads_to(*endpoint.ip(), endpoint.port())
            });
            let chain = Chain { attributes: Attributes::default(), rules: rules.collect(), what: OF_NAT };
            self.chains.insert(name, chain);
        }
    }
}

/// One table's messages.
struct Asking<'a> {
    table: &'a str,
    batch: Batch,
}

impl<'a> Asking<'a> {
    fn of(table: &'a str) -> Self {
        Self { table, batch: Batch::begun() }
    }

    fn named(&self) -> Attributes {
        Attributes::default().text(1, self.table)
    }

    /// The table, emptied whether or not it was there.
    fn emptied(&mut self, kept: bool) {
        self.batch.ask(NEW_TABLE, CREATE, &self.named(), OF_TABLE);
        self.batch.ask(DELETE_TABLE, 0, &self.named(), OF_TABLE);
        if kept {
            self.batch.ask(NEW_TABLE, CREATE, &self.named(), OF_TABLE);
        }
    }

    fn chain(&mut self, name: &str, chain: &Chain) {
        let attributes = self.named().text(3, name).and(&chain.attributes);
        self.batch.ask(NEW_CHAIN, CREATE, &attributes, chain.what);
    }

    fn rules(&mut self, name: &str, chain: &Chain) {
        for rule in &chain.rules {
            let attributes = self.named().text(2, name).nested(4, rule);
            self.batch.ask(NEW_RULE, CREATE | APPEND, &attributes, chain.what);
        }
    }

    fn no_rules(&mut self, name: &str) {
        self.batch.ask(DELETE_RULE, 0, &self.named().text(2, name), OF_NAT);
    }

    fn set(&mut self, name: &str, set: &Set, number: u32) {
        let attributes = self.named().text(2, name).and(&set.attributes).number(10, number);
        self.batch.ask(NEW_SET, CREATE, &attributes, OF_NAT);
    }

    fn element(&mut self, operation: u16, set: &str, element: &Attributes) {
        let elements = Attributes::default().nested(1, element);
        let flags = if operation == NEW_ELEMENT { CREATE } else { 0 };
        self.batch.ask(operation, flags, &self.named().text(2, set).nested(3, &elements), OF_NAT);
    }
}

fn put(connection: &mut Connection, table: &str, content: &Content) -> Result<(), Failed> {
    let mut asking = Asking::of(table);
    asking.emptied(true);
    for (name, chain) in &content.chains {
        asking.chain(name, chain);
    }
    for ((name, set), number) in content.sets.iter().zip(1..) {
        asking.set(name, set, number);
        for element in set.elements.values() {
            asking.element(NEW_ELEMENT, name, element);
        }
    }
    for (name, chain) in &content.chains {
        asking.rules(name, chain);
    }
    connection.commit(asking.batch)
}

/// Only what is of the two services is changed, and of that what differs.
fn switch(
    connection: &mut Connection,
    table: &str,
    before: Option<&Service>,
    after: Option<&Service>,
) -> Result<(), Failed> {
    let of = |service: Option<&Service>| {
        let mut content = Content::base();
        content.chains.clear();
        service.into_iter().for_each(|service| content.serve(service));
        content
    };
    let (before, after) = (of(before), of(after));
    let mut asking = Asking::of(table);
    let (mut asked, mut gone) = (false, Vec::new());
    for (name, chain) in &after.chains {
        match before.chains.get(name) {
            Some(known) if known.rules == chain.rules => continue,
            Some(_) => asking.no_rules(name),
            None => asking.chain(name, chain),
        }
        asking.rules(name, chain);
        asked = true;
    }
    for (name, set) in &after.sets {
        let known = &before.sets[name].elements;
        for (_, element) in known.iter().filter(|(key, _)| !set.elements.contains_key(*key)) {
            asking.element(DELETE_ELEMENT, name, element);
            asked = true;
        }
        for (_, element) in set.elements.iter().filter(|(key, _)| !known.contains_key(*key)) {
            asking.element(NEW_ELEMENT, name, element);
            asked = true;
        }
    }
    gone.extend(before.chains.keys().filter(|name| !after.chains.contains_key(*name)));
    for name in gone {
        asking.no_rules(name);
        asking.batch.ask(DELETE_CHAIN, 0, &asking.named().text(3, name), OF_NAT);
        asked = true;
    }
    match asked {
        true => connection.commit(asking.batch),
        false => Ok(()),
    }
}

fn holds(connection: &mut Connection, table: &str, content: &Content) -> std::io::Result<bool> {
    let named = Attributes::default().text(1, table);
    let ours = |seen: &Vec<u8>| text_of(seen, 1) == Some(table);
    let chains = connection.dump(GET_CHAIN, &named)?;
    let mut chains: BTreeMap<_, _> =
        chains.iter().filter(|seen| ours(seen)).filter_map(|seen| Some((text_of(seen, 3)?, seen))).collect();
    let mut sets = connection.dump(GET_SET, &named)?;
    sets.retain(ours);
    let sets: BTreeMap<_, _> = sets.iter().filter_map(|seen| Some((text_of(seen, 2)?, seen))).collect();
    let seen_rules = connection.dump(GET_RULE, &named)?;
    let mut rules: BTreeMap<_, Vec<_>> = BTreeMap::new();
    for seen in seen_rules.iter().filter(|seen| ours(seen)) {
        rules.entry(text_of(seen, 2).unwrap_or_default()).or_default().push(attribute(seen, 4).unwrap_or_default());
    }
    for (name, chain) in &content.chains {
        let Some(seen) = chains.remove(name.as_str()) else { return Ok(false) };
        let rules = rules.remove(name.as_str()).unwrap_or_default();
        let same = rules.len() == chain.rules.len()
            && rules.iter().zip(&chain.rules).all(|(seen, rule)| says(rule.bytes(), seen));
        if !same || !says(chain.attributes.bytes(), seen) {
            return Ok(false);
        }
    }
    if !chains.is_empty() || sets.len() != content.sets.len() {
        return Ok(false);
    }
    for (name, set) in &content.sets {
        let same = sets.get(name).is_some_and(|seen| says(set.attributes.bytes(), seen));
        if !same {
            return Ok(false);
        }
        let seen = connection.dump(GET_ELEMENT, &named.clone().text(2, name))?;
        let mut left: BTreeSet<&[u8]> = set.elements.keys().map(Vec::as_slice).collect();
        for element in seen.iter().flat_map(|seen| listed(seen, 3)) {
            let key = attribute(element, 1).and_then(|key| attribute(key, 1)).unwrap_or_default();
            let known = set.elements.get(key).is_some_and(|of| says(of.bytes(), element));
            if !known || !left.remove(key) {
                return Ok(false);
            }
        }
        if !left.is_empty() {
            return Ok(false);
        }
    }
    Ok(true)
}

/// A refusal, by what the kernel lacks where it says that.
fn why(failed: &Failed) -> String {
    let Failed { error, at } = failed;
    let missing = rustix::io::Errno::NOENT.raw_os_error();
    let unsupported = rustix::io::Errno::OPNOTSUPP.raw_os_error();
    match error.raw_os_error() {
        Some(code) if !at.is_empty() && (code == missing || code == unsupported) => {
            format!("the kernel's nf_tables has not all of {at} ({error})")
        }
        _ => error.to_string(),
    }
}

/// The table of the kernel's own.
pub struct NfTable {
    name: String,
    connection: Arc<Mutex<Option<Connection>>>,
    /// What the connection's own changes are told by.
    own: Arc<AtomicU32>,
    changes: RefCell<Option<Rc<Changes>>>,
}

impl NfTable {
    pub fn named(name: &str) -> Self {
        Self { name: name.to_owned(), connection: Arc::default(), own: Arc::default(), changes: RefCell::default() }
    }

    /// Does it on the one connection, made anew where it broke.
    async fn with<T: Send + 'static>(
        &self,
        work: impl FnOnce(&mut Connection, &str) -> Result<T, String> + Send + 'static,
    ) -> Result<T, String> {
        let (connection, own, name) = (Arc::clone(&self.connection), Arc::clone(&self.own), self.name.clone());
        let done = blocking(move || {
            let mut held = connection.lock().unwrap_or_else(PoisonError::into_inner);
            let mut connection = match held.take() {
                Some(connection) => connection,
                None => {
                    let opened = Connection::open()?;
                    own.store(opened.id(), Ordering::Relaxed);
                    opened
                }
            };
            let done = work(&mut connection, &name);
            if done.is_ok() {
                *held = Some(connection);
            }
            Ok(done)
        });
        done.await.map_err(|error| error.to_string())?
    }
}

impl PacketFilter for NfTable {
    fn put<'a>(&'a self, filtered: &'a Filtered) -> Work<'a, Result<(), String>> {
        Box::pin(async {
            let content = Content::of(filtered)?;
            self.with(move |connection, name| put(connection, name, &content).map_err(|failed| why(&failed))).await
        })
    }

    fn switch<'a>(&'a self, before: Option<&'a Service>, after: Option<&'a Service>) -> Work<'a, Result<(), String>> {
        let (before, after) = (before.cloned(), after.cloned());
        Box::pin(self.with(move |connection, name| {
            switch(connection, name, before.as_ref(), after.as_ref()).map_err(|failed| why(&failed))
        }))
    }

    fn holds<'a>(&'a self, filtered: &'a Filtered) -> Work<'a, Result<bool, String>> {
        Box::pin(async {
            let content = Content::of(filtered)?;
            self.with(move |connection, name| holds(connection, name, &content).map_err(|error| error.to_string()))
                .await
        })
    }

    fn touched(&self) -> Work<'_, Result<(), String>> {
        Box::pin(async {
            let changes = self.changes.borrow().clone();
            let changes = match changes {
                Some(changes) => changes,
                None => {
                    let heard = Rc::new(Changes::heard().map_err(|error| error.to_string())?);
                    *self.changes.borrow_mut() = Some(Rc::clone(&heard));
                    heard
                }
            };
            changes.of(&self.name, || self.own.load(Ordering::Relaxed)).await.map_err(|error| error.to_string())
        })
    }

    fn remove(&self) -> Work<'_, Result<(), String>> {
        Box::pin(self.with(|connection, name| {
            let mut asking = Asking::of(name);
            asking.emptied(false);
            connection.commit(asking.batch).map_err(|failed| why(&failed))
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_the_kernel_lacks_is_named() {
        let failed = |code, at| Failed { error: std::io::Error::from_raw_os_error(code), at };
        let missing = rustix::io::Errno::NOENT.raw_os_error();
        assert!(why(&failed(missing, OF_NAT)).contains("has not all of address translation (NAT)"));
        assert!(!why(&failed(rustix::io::Errno::PERM.raw_os_error(), OF_NAT)).contains("NAT"));
    }
}
