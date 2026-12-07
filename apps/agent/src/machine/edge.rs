//! **The edge seam**: what answers a machine's public addresses. The rollout hands it a whole table of routes
//! and goes on once it is in force, so nothing it says is ever half there. No Node twin.
//!
//! What an implementation promises:
//!
//! - [`Edge::apply`] resolves once the table, or one handed over after it, is in force. After a failure the
//!   one before it stays in force, and a refusal is of what the table itself changes.
//!   A table equal to the one in force changes nothing, so it is handed over at every reconcile.
//! - A table changes only when a route, its certificate, its suspension or the machine's configuration does —
//!   never with a session: its hosts are the session router's ([`SessionsRoute`]).
//!   Which instances answer is no part of it: a service address leads to them (`packet_filter.rs`), but where
//!   the machine has none ([`Upstreams::Instances`]).
//! - A load waits, boundedly, for requests another environment holds: while [`Holders`] names one whose
//!   routes the load does not change, for `LOAD_WAIT` from when the table came at most. Tables that came
//!   meanwhile are loaded as one, the newest. A configuration equal to the one in force never waits.
//! - [`Edge::between_loads`] resolves once no load is under way; one that waits is none.
//! - Another table cuts no request that reached an instance, stream or WebSocket.
//! - A request for [`Upstreams::Service`] that cannot connect waits for `hold`, at the same address, or until
//!   another table; one for [`Upstreams::Instances`] waits so for any of its endpoints.
//! - Every request the edge holds for an upstream address reaches it within [`Edge::retry_window`] of the
//!   address beginning to accept.
//! - Every request is a connection of its own to the service, so that none reaches an instance that left.
//! - [`Upstreams::None`] answers that nothing serves, at once, and [`Upstreams::Suspended`] that nothing is to.
//! - [`Upstreams::Forward`] hands each request to another machine's edge, verified by its own authority, with the
//!   host the route says and the client's address it determined in place of any it was told.
//! - A route's `forwarded_from` are the only peers whose `X-Forwarded-*` it believes; a rise of its
//!   `certificate_attempt` tries its certificate again within that load.
//! - An edge that reports [`EdgeFacts::edge`] answers there, routes or none, and says there to whoever asks
//!   [`PEER_ADDRESS_PATH`] with its own address as the host what address the request came from.
//! - A route it can never answer, a family of hosts without a certificate for one, is left out of the table:
//!   its status says [`RoutingState::Refused`], and the others are in force.
//! - A range of addresses is given back only after a table without any route to it was applied, so a route
//!   never reaches another environment's instance.

use std::net::SocketAddr;
use std::rc::Rc;
use std::time::Duration;

use telo_agent_protocol::{
    CertificatePolicy, EdgeEndpoint, ObservedCertificate, RouteAddress, RouteUse, RoutingState, TlsState,
};

use tokio::sync::Notify;

use super::run::fingerprint;
use crate::driver::Session;
use crate::Work;

/// Where an edge answers what address a request came from, to whoever names the edge's own address as the host.
pub const PEER_ADDRESS_PATH: &str = "/.well-known/telo-peer-address";

/// Another machine's edge, and where at it a forwarded request is sent.
#[derive(Debug, Clone, PartialEq)]
pub struct ForwardTo {
    pub edge: EdgeEndpoint,
    pub to: RouteAddress,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Upstreams {
    /// The environment's one address, for life: while nothing accepts there, requests wait for `hold`.
    Service {
        address: SocketAddr,
        hold: Duration,
    },
    /// The instances themselves, where no service address leads to them (a machine whose workloads share its
    /// loopback): a table changes as they do. While none accepts, requests wait for `hold`.
    Instances {
        endpoints: Vec<SocketAddr>,
        hold: Duration,
    },
    /// Nothing has served yet.
    None,
    Suspended,
    /// Another machine runs it: each request goes to that machine's edge.
    Forward(Box<ForwardTo>),
}

#[derive(Debug, Clone, PartialEq)]
pub struct EdgeRoute {
    pub environment_id: String,
    pub need: String,
    pub port: String,
    pub at: RouteAddress,
    pub r#use: RouteUse,
    pub certificate: CertificatePolicy,
    pub upstreams: Upstreams,
    /// The peers whose `X-Forwarded-*` is believed at this address.
    pub forwarded_from: Vec<String>,
    /// A rise tries the certificate again now.
    pub certificate_attempt: u64,
}

impl EdgeRoute {
    /// Whether it is a forward's, which no environment's route at the same address is put in force beside.
    pub fn forwards(&self) -> bool {
        matches!(self.upstreams, Upstreams::Forward(_))
    }
}

/// Every route of the machine.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct RouteTable {
    pub routes: Vec<EdgeRoute>,
    /// The one route of every session host, after every other route; `None` where the machine takes no sessions.
    pub sessions: Option<SessionsRoute>,
    /// The hosts the control plane of this machine's own target is answered at, led to its upstream before every
    /// application's route; empty where this machine's configuration names no control plane.
    pub control_plane: Vec<String>,
}

/// Every host below a base domain no other route has, to the session router's listener: no session's coming or
/// going changes it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionsRoute {
    pub base_domain: String,
    pub upstream: RouterListener,
}

/// Where the session router listens: its socket, or, where the router listens on loopback (the host driver), its
/// address there.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RouterListener {
    Socket(std::path::PathBuf),
    Loopback(SocketAddr),
}

impl RouterListener {
    /// As Caddy dials it.
    pub fn dial(&self) -> String {
        match self {
            Self::Socket(path) => format!("unix/{}", path.display()),
            Self::Loopback(address) => address.to_string(),
        }
    }
}

/// How a route is answered now.
#[derive(Debug, Clone, PartialEq)]
pub struct RouteStatus {
    pub routing: RoutingState,
    pub tls: TlsState,
    pub certificate: Option<ObservedCertificate>,
    /// Why it is not routed or has no certificate.
    pub message: Option<String>,
    pub checked_at: Option<String>,
}

/// What of the facts is the edge's.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct EdgeFacts {
    /// Where the target's DNS records point; `None` behind the operator's own proxy.
    pub routing_addresses: Option<Vec<String>>,
    pub ca_sha256: Option<String>,
    /// Where the control plane's tokens pin an authority: the domains of the intermediate of it the edge issues
    /// from, none while it holds none.
    pub chained: Option<Vec<String>>,
    /// The signing request (PEM) for that intermediate, where the edge would issue from one.
    pub intermediate_csr: Option<String>,
    pub certificate_hosts: Vec<String>,
    pub refused_hosts: Vec<String>,
    /// Where another machine's edge reaches this one; `None` where it runs none another machine can be sent to.
    pub edge: Option<EdgeEndpoint>,
    /// Why it answers nothing at all; `None` where it answers.
    pub unavailable: Option<String>,
    /// What of the machine's own configuration of it is not in force, as sentences.
    pub faults: Vec<String>,
}

/// Why a table is not in force.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EdgeError {
    /// It will not be, however often it is handed over.
    Refused(String),
    /// What answers could not be told.
    Unreachable(String),
}

impl EdgeError {
    pub fn why(&self) -> &str {
        match self {
            Self::Refused(why) | Self::Unreachable(why) => why,
        }
    }
}

/// An environment whose requests may be held.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Holder {
    pub environment_id: String,
    /// What its routes last put in force were, as its record says ([`fingerprint`]): what tells, before an
    /// edge put a table in force itself, whether a load changes them.
    pub routed: Option<String>,
}

impl Holder {
    /// Whether `routes`, its own of a table, are those its record says were put in force last.
    pub fn routed_as(&self, routes: &[EdgeRoute]) -> bool {
        self.routed.as_deref() == Some(fingerprint(routes).as_str())
    }
}

/// What an edge asks of whoever hands it tables while a load waits.
pub trait Holders {
    /// The environments whose requests may be held: none of their instances listens, and their hold has not
    /// passed since.
    fn holding(&self) -> Work<'_, Vec<Holder>>;

    /// The table as it is now, which a load that waited puts in force; `None` where only what is handed over
    /// is known.
    fn newest(&self) -> Option<RouteTable>;

    /// A load waited for them, and waits no more.
    fn waited(&self);
}

/// What an edge does its work with, once this machine is somebody's agent.
#[derive(Clone)]
pub struct EdgeContext {
    pub session: Rc<Session>,
    /// Notified of whatever a status or the facts say otherwise than before.
    pub changed: Rc<Notify>,
    pub holders: Rc<dyn Holders>,
}

pub trait Edge {
    /// Begins the work that is nobody's request: an edge without any has none.
    fn start(&self, _: EdgeContext) {}

    fn apply<'a>(&'a self, table: &'a RouteTable) -> Work<'a, Result<(), EdgeError>>;

    /// Every session host served now, whenever that changes: an edge issuing each one's certificate as it is first
    /// asked admits those alone.
    fn session_hosts(&self, hosts: std::collections::BTreeSet<String>) {
        drop(hosts);
    }

    /// Resolves once no load is under way: what is stopped then is not stopped under one.
    fn between_loads(&self) -> Work<'_, ()> {
        Box::pin(std::future::ready(()))
    }

    /// Within how long of an upstream address beginning to accept every request held for it reaches it.
    fn retry_window(&self) -> Duration;

    /// How a route is answered, one of a table that was refused included; `None` for one it knows nothing of.
    fn status(&self, environment_id: &str, need: &str, at: &RouteAddress) -> Option<RouteStatus>;

    fn facts(&self) -> EdgeFacts;

    /// Removes everything it ever made on the machine.
    fn teardown(&self) -> Work<'_, Result<(), EdgeError>>;
}
