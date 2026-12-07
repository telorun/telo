//! Forwards: the addresses of an environment that runs on another machine, answered here and handed to that
//! machine's edge. A forward's route and an environment's at the same address are both in the table: the edge hands
//! a request to the forward unless it comes from a peer the environment's route believes (its `forwarded_from`), so
//! an environment that left keeps answering through its forward until DNS leads elsewhere, and one that came back
//! answers here what another machine still forwards to it. A forward whose item went absent stays until the table
//! holds the environment's own route at each of its addresses (make-before-break). Whether it is in force is said
//! once every route of its generation is loaded and the edge it leads to answered who this machine is to it. A
//! cluster's proxy holds forwards the same way (`drivers/kubernetes/edge.rs`). No Node twin.

use std::net::IpAddr;
use std::time::Duration;

use telo_agent_protocol::{
    DesiredForward, EdgeEndpoint, ForwardState, PresentForward, RouteAddress, RouteUse, RoutingState,
};
use telorun_http_transport::{Body, Deadlines, EgressPolicy, HttpClient, Request};
use tokio::time::Instant;

use super::edge::{Edge, EdgeRoute, ForwardTo, Upstreams, PEER_ADDRESS_PATH};
use crate::bounds::{FORWARD_PROBE_ANSWER, FORWARD_PROBE_BYTES, FORWARD_PROBE_SECONDS};
use crate::driver::ForwardView;
use crate::outbound::Trust;

/// What a forward's routes are called by: no need is one.
pub const FORWARD_NEED: &str = "";

/// A forward as this machine holds it.
#[derive(Debug, Clone)]
pub struct Forwarded {
    pub generation: u64,
    pub edge: EdgeEndpoint,
    pub routes: Vec<EdgeRoute>,
    /// When this generation was taken: what is not decided within `FORWARD_PROBE_SECONDS` of it is refused.
    pub taken: Instant,
    /// Why the edge refused its routes, where it did.
    pub refusal: Option<String>,
    pub probe: Probe,
    /// Its item is absent: its routes stay in the table only until the environment's own are at each of its
    /// addresses, or no item of the environment is present.
    pub leaving: bool,
}

/// What the edge it leads to said last.
#[derive(Debug, Clone, Default)]
pub struct Probe {
    /// The address it saw this machine's requests come from.
    pub from: Option<Vec<String>>,
    pub why: Option<String>,
    pub asking: bool,
}

impl Forwarded {
    pub fn of(item: &PresentForward, before: Option<&Forwarded>) -> Self {
        let same_edge = before.filter(|before| before.edge == item.edge);
        let routes = item
            .routes
            .iter()
            .map(|route| EdgeRoute {
                environment_id: item.environment_id.clone(),
                need: FORWARD_NEED.to_owned(),
                port: String::new(),
                at: route.at.clone(),
                r#use: RouteUse::Address,
                certificate: route.certificate.clone(),
                upstreams: Upstreams::Forward(Box::new(ForwardTo { edge: item.edge.clone(), to: route.to.clone() })),
                forwarded_from: Vec::new(),
                certificate_attempt: 0,
            })
            .collect();
        Self {
            generation: item.generation,
            edge: item.edge.clone(),
            routes,
            taken: match before.filter(|before| before.generation == item.generation) {
                Some(before) => before.taken,
                None => Instant::now(),
            },
            refusal: None,
            // What the same edge said is true of it still, until it is asked again.
            probe: same_edge.map(|before| Probe { asking: false, ..before.probe.clone() }).unwrap_or_default(),
            leaving: false,
        }
    }

    /// Whether a leaving forward's routes are still to be in the table: the environment it is of has a present
    /// item, and its own routes, `own`, are not at each of the forward's addresses yet.
    pub fn still_wanted(&self, present: bool, own: &[EdgeRoute]) -> bool {
        self.still_wanted_at(present, &own.iter().map(|route| &route.at).collect::<Vec<_>>())
    }

    /// The same, by the addresses the environment's own routes are in force at.
    pub fn still_wanted_at(&self, present: bool, own: &[&RouteAddress]) -> bool {
        let covered = self.routes.iter().all(|route| own.iter().any(|own| same_address(own, &route.at)));
        !self.leaving || (present && !self.routes.is_empty() && !covered)
    }

    /// How it stands, its routes as the edge has them now: `None` while that is not decided.
    pub fn view(&self, edge: &dyn Edge, in_force: &[EdgeRoute]) -> Option<ForwardView> {
        self.view_by(&|route: &EdgeRoute| edge.status(&route.environment_id, &route.need, &route.at).map(|status| (status.routing, status.message)), in_force)
    }

    /// The same, each route's routing and why as `routing` says.
    pub fn view_by(&self, routing: &dyn Fn(&EdgeRoute) -> Option<(RoutingState, Option<String>)>, in_force: &[EdgeRoute]) -> Option<ForwardView> {
        let refused = self.routes.iter().find_map(|route| {
            let (state, message) = routing(route)?;
            (state == RoutingState::Refused).then(|| message.unwrap_or_default())
        });
        let loaded = self.routes.iter().all(|route| {
            in_force.contains(route) && routing(route).is_some_and(|(state, _)| state == RoutingState::Routed)
        });
        let view = |state, from, message| ForwardView { generation: self.generation, state, from, message };
        match (&self.probe.from, loaded, &refused, &self.refusal) {
            (Some(from), true, None, None) => Some(view(ForwardState::Forwarding, from.clone(), None)),
            _ if self.taken.elapsed() < FORWARD_PROBE_SECONDS => None,
            _ => {
                let why = refused.or_else(|| self.refusal.clone()).or_else(|| self.probe.why.clone());
                let why = why.unwrap_or_else(|| format!("{} did not answer yet.", self.edge.url));
                Some(view(ForwardState::Refused, Vec::new(), Some(why.chars().take(1000).collect())))
            }
        }
    }
}

/// A present forward's item, or `None`.
pub fn present(item: Option<DesiredForward>) -> Option<PresentForward> {
    match item? {
        DesiredForward::Present(present) => Some(present),
        DesiredForward::Absent(_) => None,
    }
}

/// The routes put in force: every forward's, then every environment's, an address both hold included.
pub fn table_of(environments: &[EdgeRoute], forwards: &[EdgeRoute]) -> Vec<EdgeRoute> {
    forwards.iter().chain(environments).cloned().collect()
}

pub fn same_address(one: &RouteAddress, other: &RouteAddress) -> bool {
    match (one, other) {
        (RouteAddress::Host(one), RouteAddress::Host(other)) => one.host == other.host,
        (RouteAddress::Port(one), RouteAddress::Port(other)) => one.port == other.port,
        _ => false,
    }
}

/// Asks the edge what address this machine's requests come from, again and again for `FORWARD_PROBE_SECONDS` at
/// most.
pub async fn probe(edge: &EdgeEndpoint) -> Result<Vec<String>, String> {
    let until = Instant::now() + FORWARD_PROBE_SECONDS;
    let mut pause = Duration::from_millis(250);
    loop {
        match ask(edge).await {
            Ok(from) => return Ok(from),
            Err(why) if Instant::now() + pause >= until => return Err(why),
            Err(_) => {
                tokio::time::sleep(pause).await;
                pause = (pause * 2).min(Duration::from_secs(4));
            }
        }
    }
}

async fn ask(edge: &EdgeEndpoint) -> Result<Vec<String>, String> {
    let url = format!("{}{PEER_ADDRESS_PATH}", edge.url);
    let client = match &edge.ca {
        Some(pem) => Trust::Pinned(pem.clone()).client().map_err(|error| format!("{}: {error}", edge.url))?,
        // An https edge named with no authority is verified by the public roots.
        None if edge.url.starts_with("https://") => {
            Trust::Public(None).client().map_err(|error| format!("{}: {error}", edge.url))?
        }
        None => HttpClient::tcp(None, EgressPolicy::open()),
    };
    let request = Request::get(&url).body(Body::empty()).map_err(|error| error.to_string())?;
    let deadlines = Deadlines {
        connect: FORWARD_PROBE_ANSWER,
        idle: FORWARD_PROBE_ANSWER,
        overall: Some(FORWARD_PROBE_ANSWER * 2),
    };
    let answer = client.send(request, deadlines).await.map_err(|error| format!("{}: {error}", edge.url))?;
    let status = answer.status();
    let body = answer.into_body().read_to_end(FORWARD_PROBE_BYTES).await.map_err(|error| error.to_string())?;
    if !status.is_success() {
        return Err(format!("{} answered {status}.", edge.url));
    }
    let text = String::from_utf8_lossy(&body);
    let address: IpAddr = text.trim().parse().map_err(|_| format!("{} did not say what address it saw.", edge.url))?;
    let address = match address {
        IpAddr::V6(v6) => v6.to_ipv4_mapped().map_or(IpAddr::V6(v6), IpAddr::V4),
        v4 => v4,
    };
    Ok(vec![address.to_string()])
}
