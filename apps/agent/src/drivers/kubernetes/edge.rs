//! The cluster's edge: forwards and the host another machine's edge reaches this one at, both answered by the
//! pinned Caddy as Deployment `proxy` of `<prefix>-edge`, configured by the machine edge's configuration code
//! behind the routing layer (`configuration::RoutingLayer`). The routing layer leads each forwarded host and
//! `edgeHost` to it. Beside it, while capability `sessions` or `shares` is available, the session router
//! (`router.rs`) as Deployment `router`, the routing layer leading `*.<base domain>` to it; the scope is forgotten
//! only while neither the proxy nor the router is wanted. An environment's own route object is withheld at a host a present forward holds, and the
//! proxy answers there what a peer the environment's route believes forwards (`forwarded_here`); a forward whose
//! item went absent stays until the environment's own route object at each of its hosts is programmed
//! (make-before-break). `facts.edge` is said only once `edgeHost`'s route is in force and the peer address is
//! answered through it. No Node twin.

use std::cell::{Cell, RefCell};
use std::collections::{BTreeMap, BTreeSet};
use std::net::SocketAddr;
use std::pin::Pin;
use std::rc::Rc;
use std::time::Duration;

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use serde_json::{json, Value};
use telo_agent_protocol::{
    CapabilityStatus, CertificatePolicy, DesiredEnvironment, EdgeEndpoint, RouteAddress, RoutingState, SHARES_FEATURE,
};
use tokio::sync::Notify;
use tokio::task::spawn_local;
use tokio::time::Instant;

use super::api::{ApiError, Resource};
use super::driver::{Gate, Kubernetes, MACHINE_PORTS_UNAVAILABLE};
use super::edge_objects::{
    edge_namespace_objects, proxy_objects, proxy_routes, router_objects, router_route, RouterPlace, LISTEN_PORT, PROXY, SCOPE,
    SERVICE_PORT,
};
use super::environments::ClusterRun;
use super::objects::APP;
use super::router::{ROUTER, ROUTER_ANNOTATION, TOKEN_ENTRY};
use super::routing::{health, object_routing, tls_secret, verdict, CertificateSource, Layer, Protocol, RoutedPort};
use super::session_objects::image_of;
use crate::bounds::{RECONCILE, ROUTE_PROGRAMMED_WITHIN};
use crate::config::{Behind, Config, Proxy};
use crate::driver::ForwardView;
use crate::ledger::{read_document, Kind};
use crate::machine::caddy::configuration::{is_publicly_certifiable, plan, Asked, EdgeOptions, RouteKey, RoutingLayer};
use crate::machine::edge::{EdgeRoute, RouteTable, Upstreams};
use crate::machine::forwards::{self, present, table_of, Forwarded};
use crate::machine::router::RouterProgram;
use crate::upstream_releases::upstream_releases;

/// Asks an edge what address this agent's requests come from, as `forwards::probe` does.
pub type AskEdge = Rc<dyn Fn(EdgeEndpoint) -> Pin<Box<dyn std::future::Future<Output = Result<Vec<String>, String>>>>>;

/// Asks over the network.
pub fn ask_edge() -> AskEdge {
    Rc::new(|edge| Box::pin(async move { forwards::probe(&edge).await }))
}

/// How the routing layer leads a host to the proxy.
#[derive(Debug, Clone, PartialEq)]
enum HostSlot {
    Object { resource: Resource, name: String },
    Refused(String),
}

/// What the proxy is to be: its objects, none where no route object leads to it; how each host is routed to it; and
/// the forwards' routes its configuration holds.
#[derive(Default)]
struct ProxyWanted {
    objects: Vec<(Resource, Value)>,
    slots: BTreeMap<String, HostSlot>,
    routed: Vec<EdgeRoute>,
}

/// `edgeHost` as this agent answers it.
#[derive(Debug, Default)]
struct Destination {
    host: Option<String>,
    /// What is being asked, or was last.
    asked: Option<EdgeEndpoint>,
    asking: bool,
    /// Said as `facts.edge`: it answered through the routing layer.
    answered: Option<EdgeEndpoint>,
}

pub struct ClusterEdge {
    forwards: RefCell<BTreeMap<String, Forwarded>>,
    /// The forwards' routes of the configuration the proxy has rolled out.
    in_force: RefCell<Vec<EdgeRoute>>,
    /// `edgeHost` as the configuration the proxy has rolled out answers it.
    edge_host_in_force: RefCell<Option<String>>,
    hosts: RefCell<BTreeMap<String, HostSlot>>,
    /// When each host's route object was first wanted, which the layer has `ROUTE_PROGRAMMED_WITHIN` to take.
    routed_since: RefCell<BTreeMap<String, Instant>>,
    /// Hosts a present forward holds: no environment's own route object is made at them.
    withheld: RefCell<BTreeSet<String>>,
    destination: RefCell<Destination>,
    /// The image the session router runs, as recorded with its build or chosen.
    router_image: RefCell<Option<String>>,
    wake: Notify,
    ask_again: Cell<bool>,
    ask: AskEdge,
}

impl ClusterEdge {
    pub fn new(ask: AskEdge) -> Self {
        Self {
            forwards: RefCell::default(),
            in_force: RefCell::default(),
            edge_host_in_force: RefCell::default(),
            hosts: RefCell::default(),
            routed_since: RefCell::default(),
            withheld: RefCell::default(),
            destination: RefCell::default(),
            router_image: RefCell::default(),
            wake: Notify::new(),
            ask_again: Cell::new(false),
            ask,
        }
    }

    pub fn woken(&self) {
        self.wake.notify_one();
    }

    /// Every edge forwards lead to is asked again.
    pub fn reconcile(&self) {
        self.ask_again.set(true);
        self.wake.notify_one();
    }

    pub fn withheld(&self) -> BTreeSet<String> {
        self.withheld.borrow().clone()
    }

    pub fn facts(&self) -> Option<EdgeEndpoint> {
        self.destination.borrow().answered.clone()
    }
}

fn host_of(at: &RouteAddress) -> Option<&str> {
    match at {
        RouteAddress::Host(host) => Some(&host.host),
        _ => None,
    }
}

/// The pinned Caddy, by the digest of its index.
fn proxy_image() -> Result<String, String> {
    let pinned = upstream_releases().map_err(|error| format!("the pinned releases do not read: {error}"))?;
    let caddy = pinned.iter().find(|release| release.role == crate::machine::caddy::host::PROXY_ROLE);
    let caddy = caddy.ok_or_else(|| "this release pins no proxy".to_owned())?;
    Ok(format!("{}@{}", caddy.repository, caddy.digest))
}

impl Kubernetes {
    /// Keeps the edge as the forwards and `edgeHost` ask, whenever woken and every `RECONCILE`.
    pub(super) async fn keep_edge(self: Rc<Self>) {
        loop {
            let woken = self.edge.wake.notified();
            tokio::pin!(woken);
            woken.as_mut().enable();
            if let Err(why) = self.edge_step().await {
                tracing::warn!(why, "the edge is not as it is to be");
            }
            tokio::select! {
                () = woken => {}
                () = tokio::time::sleep(RECONCILE) => {}
            }
        }
    }

    /// How the routing layer takes the route leading `host` to the proxy; `None` while that is not decided.
    pub(super) fn proxy_route_state(&self, host: &str) -> Option<(RoutingState, Option<String>)> {
        let slot = self.edge.hosts.borrow().get(host).cloned()?;
        match slot {
            HostSlot::Refused(why) => Some((RoutingState::Refused, Some(why))),
            HostSlot::Object { resource, name } => {
                let shown = self.applier.shown(&resource, Some(&self.settings.edge_namespace()), &name);
                let object = json!({ "status": shown.map(|shown| shown.status).unwrap_or_default() });
                let since = self.edge.routed_since.borrow().get(host).copied();
                let late = since.is_some_and(|since| since.elapsed() > ROUTE_PROGRAMMED_WITHIN);
                Some(health(&self.layer, &verdict(&self.layer, &object), late))
            }
        }
    }

    /// How a forward the ledger holds stands; `None` while that is not decided.
    pub(super) fn forward_view(&self, id: &str) -> Option<ForwardView> {
        let forward = self.edge.forwards.borrow().get(id).cloned().filter(|forward| !forward.leaving)?;
        let routing = |route: &EdgeRoute| match host_of(&route.at) {
            Some(host) => self.proxy_route_state(host),
            None => Some((RoutingState::Refused, Some(MACHINE_PORTS_UNAVAILABLE.to_owned()))),
        };
        forward.view_by(&routing, &self.edge.in_force.borrow())
    }

    /// One step, told to the report where what a forward or the edge says changed.
    async fn edge_step(self: &Rc<Self>) -> Result<(), String> {
        let before = self.edge_said();
        let stepped = self.edge_once().await;
        if self.edge_said() != before {
            self.changed();
        }
        stepped
    }

    /// What is said of every forward and of the edge.
    fn edge_said(&self) -> (Vec<Option<ForwardView>>, Option<EdgeEndpoint>) {
        let ids: Vec<String> = self.edge.forwards.borrow().keys().cloned().collect();
        (ids.iter().map(|id| self.forward_view(id)).collect(), self.edge.facts())
    }

    async fn edge_once(self: &Rc<Self>) -> Result<(), String> {
        let ask_again = self.edge.ask_again.replace(false);
        self.take_forwards(ask_again).await?;
        let holdings = self.holdings()?;
        let present_environment = |id: &str| holdings.environments.get(id).is_some_and(|head| head.present);
        // A leaving forward goes once the environment's own route object is programmed at each of its hosts.
        let ids: Vec<String> = self.edge.forwards.borrow().keys().cloned().collect();
        for id in ids {
            let own = self.own_routed(&id);
            let own: Vec<&RouteAddress> = own.iter().collect();
            let wanted = self.edge.forwards.borrow().get(&id).is_some_and(|forward| forward.still_wanted_at(present_environment(&id), &own));
            if !wanted {
                self.edge.forwards.borrow_mut().remove(&id);
            }
        }
        let withheld: BTreeSet<String> = self
            .edge
            .forwards
            .borrow()
            .values()
            .filter(|forward| !forward.leaving)
            .flat_map(|forward| forward.routes.iter().filter_map(|route| host_of(&route.at).map(str::to_owned)))
            .collect();
        if *self.edge.withheld.borrow() != withheld {
            *self.edge.withheld.borrow_mut() = withheld;
            self.wake_environments();
        }
        if let Err(why) = self.keep_control_plane_routes().await {
            tracing::warn!(why, "the control plane's hosts are not routed as they are to be");
        }
        if !matches!(self.gate(), Gate::Passed(_)) {
            return Ok(());
        }
        let edge_host = match self.layer {
            Layer::None => None,
            _ => self.edge_host(),
        };
        if self.layer == Layer::None {
            let why = "routing.mode is none: nothing routes this cluster's hosts";
            for forward in self.edge.forwards.borrow_mut().values_mut().filter(|forward| !forward.routes.is_empty()) {
                forward.refusal.get_or_insert_with(|| why.to_owned());
            }
        }
        for forward in self.edge.forwards.borrow_mut().values_mut() {
            if forward.routes.iter().any(|route| host_of(&route.at).is_none()) {
                forward.refusal.get_or_insert_with(|| MACHINE_PORTS_UNAVAILABLE.to_owned());
            }
        }
        let forwarded: Vec<EdgeRoute> = self
            .edge
            .forwards
            .borrow()
            .values()
            .filter(|forward| forward.refusal.is_none())
            .flat_map(|forward| forward.routes.clone())
            .collect();
        let proxy = match forwarded.is_empty() && edge_host.is_none() {
            true => ProxyWanted::default(),
            false => self.proxy_wanted(forwarded, &edge_host).await?,
        };
        let router = self.router_wanted().await?;
        if proxy.objects.is_empty() && router.is_none() {
            // Nothing leads to either: nothing of the edge runs, and each host of the proxy says why.
            self.no_edge().await?;
            *self.edge.hosts.borrow_mut() = proxy.slots;
            return Ok(());
        }
        let namespace = self.settings.edge_namespace();
        if let Some(why) = self.another_installs(&namespace).await.map_err(|error| format!("{namespace} cannot be read: {}", error.why()))? {
            return Err(why);
        }
        let mut objects = edge_namespace_objects(&self.settings, &self.machine, &self.copied_into_applications());
        let proxied = !proxy.objects.is_empty();
        objects.extend(proxy.objects);
        let routes_sessions = router.is_some();
        objects.extend(router.unwrap_or_default());
        let mut kinds = vec![Resource::secrets(), Resource::services(), Resource::deployments(), Resource::network_policies()];
        kinds.extend(self.route_kind());
        self.applier.want(SCOPE, &kinds, objects).await.map_err(|error| format!("the edge's objects are not applied: {}", error.why()))?;
        match routes_sessions {
            true => self.router.watch(Rc::clone(&self.cluster), &self.watches, Rc::clone(&self.bindings), &self.settings.edge_namespace()),
            false => self.router.unwatch(),
        }
        if !proxied {
            self.no_proxy().await;
            *self.edge.hosts.borrow_mut() = proxy.slots;
            return Ok(());
        }
        {
            let mut since = self.edge.routed_since.borrow_mut();
            since.retain(|host, _| matches!(proxy.slots.get(host), Some(HostSlot::Object { .. })));
            for (host, slot) in &proxy.slots {
                if matches!(slot, HostSlot::Object { .. }) {
                    since.entry(host.clone()).or_insert_with(Instant::now);
                }
            }
        }
        *self.edge.hosts.borrow_mut() = proxy.slots;
        if self.proxy_rolled_out() {
            *self.edge.in_force.borrow_mut() = proxy.routed;
            *self.edge.edge_host_in_force.borrow_mut() = edge_host.clone();
        }
        self.tend_destination(edge_host).await;
        Ok(())
    }

    /// The proxy's objects, configured to answer `forwarded` and `edge_host`, each host routed to it; none where no
    /// route object leads to it, each host then saying why.
    async fn proxy_wanted(&self, forwarded: Vec<EdgeRoute>, edge_host: &Option<String>) -> Result<ProxyWanted, String> {
        let mut own = Vec::new();
        for route in &forwarded {
            own.extend(self.own_route(route).await?);
        }
        let table = RouteTable { routes: table_of(&own, &forwarded), sessions: None, control_plane: Vec::new() };
        let behind = Behind { listen: SocketAddr::from(([0, 0, 0, 0], LISTEN_PORT)), ..Behind::default() };
        let config = Config { proxy: Proxy { behind: Some(behind), ..Proxy::default() }, ..Config::default() };
        let options = EdgeOptions { routing_layer: Some(RoutingLayer { edge_host: edge_host.clone() }), ..EdgeOptions::default() };
        let asked = Asked {
            table: &table,
            config: &config,
            options: &options,
            provided: &[],
            authority: None,
            intermediate: None,
            ask: None,
            acme_authority: None,
            machine: None,
        };
        let planned = plan(&asked);
        let (mut hosts, mut unknown) = (Vec::new(), Vec::new());
        {
            let mut forwards = self.edge.forwards.borrow_mut();
            for forward in forwards.values_mut().filter(|forward| forward.refusal.is_none()) {
                for route in &forward.routes {
                    if let Some(why) = planned.refused.get(&RouteKey::of(route)) {
                        forward.refusal.get_or_insert_with(|| why.clone());
                    }
                }
            }
            for forward in forwards.values().filter(|forward| forward.refusal.is_none()) {
                for route in &forward.routes {
                    let Some(host) = host_of(&route.at) else { continue };
                    match source_of(&route.certificate) {
                        Some(certificate) => hosts.push(RoutedPort { host: host.to_owned(), port: SERVICE_PORT, protocol: Protocol::Http, certificate }),
                        None => unknown.push(host.to_owned()),
                    }
                }
            }
        }
        if let Some(host) = edge_host {
            let certificate = if is_publicly_certifiable(host) { CertificateSource::Acme } else { CertificateSource::Internal };
            hosts.push(RoutedPort { host: host.clone(), port: SERVICE_PORT, protocol: Protocol::Http, certificate });
        }
        let routed = proxy_routes(&self.layer, &self.settings, &hosts);
        let mut slots = BTreeMap::new();
        for host in unknown {
            slots.insert(host, HostSlot::Refused("a certificate of a kind this agent does not know".to_owned()));
        }
        for (host, why) in &routed.refused {
            slots.insert(host.clone(), HostSlot::Refused(why.clone()));
        }
        for route in &hosts {
            if let Some((resource, name)) = object_routing(&routed.objects, &route.host) {
                slots.insert(route.host.clone(), HostSlot::Object { resource, name });
            }
        }
        if routed.objects.is_empty() {
            return Ok(ProxyWanted { slots, ..ProxyWanted::default() });
        }
        let mut configuration = planned.configuration;
        // Nobody configures it but its Secret, and what it says goes to its pod's output.
        configuration["admin"] = json!({ "disabled": true, "config": { "persist": false } });
        if let Some(document) = configuration.as_object_mut() {
            document.remove("logging");
        }
        let image = proxy_image()?;
        let mut objects = proxy_objects(&self.settings, &self.layer, &image, &configuration);
        objects.extend(routed.objects);
        let routed = forwarded.into_iter().filter(|route| planned.routed.contains_key(&RouteKey::of(route))).collect();
        Ok(ProxyWanted { objects, slots, routed })
    }

    /// The session router's objects and its route, while capability `sessions` or `shares` is available; `None`
    /// while neither is.
    async fn router_wanted(&self) -> Result<Option<Vec<(Resource, Value)>>, String> {
        let Some(program) = self.router.program().cloned() else { return Ok(None) };
        let available = self.session_capabilities().iter().any(|(name, capability)| {
            (name == "sessions" || name == SHARES_FEATURE) && capability.status == CapabilityStatus::Available
        });
        let Some(base) = self.base_domain().filter(|_| available) else { return Ok(None) };
        let (token, image) = self.router_run(&program).await?;
        let upstreams = self.shares.upstreams();
        let agent = self.agent_place();
        let place = RouterPlace {
            image: &image,
            sha256: &program.sha256,
            token: &token,
            machine: &self.machine,
            agent: &agent,
            share_upstreams: &upstreams,
        };
        let mut objects = router_objects(&self.settings, &self.layer, &place);
        let routed = router_route(&self.layer, &self.settings, &base);
        for (host, why) in &routed.refused {
            tracing::error!(host, why, "the session hosts' route is not made");
        }
        objects.extend(routed.objects);
        Ok(Some(objects))
    }

    /// The router's control token and the image it runs: as Secret and Deployment `router` hold them, where they are
    /// there and of this router build; otherwise a new token and the agent's own image. Read once.
    async fn router_run(&self, program: &RouterProgram) -> Result<(String, String), String> {
        if let (Some(token), Some(image)) = (self.router.token(), self.edge.router_image.borrow().clone()) {
            return Ok((token, image));
        }
        let failed = |error: ApiError| format!("the session router's objects cannot be read: {}", error.why());
        let namespace = self.settings.edge_namespace();
        let (mut token, mut image) = (None, None);
        if let Some(there) = self.cluster.read(&Resource::namespaces(), None, &namespace).await.map_err(failed)? {
            if let Some(why) = self.settings.foreign(&there) {
                return Err(why);
            }
            self.bindings.ensure(&namespace).await.map_err(failed)?;
            let secret = self.cluster.read(&Resource::secrets(), Some(&namespace), ROUTER).await.map_err(failed)?;
            token = secret.and_then(|secret| String::from_utf8(STANDARD.decode(secret["data"][TOKEN_ENTRY].as_str()?).ok()?).ok());
            let deployment = self.cluster.read(&Resource::deployments(), Some(&namespace), ROUTER).await.map_err(failed)?;
            let recorded = deployment.filter(|deployment| deployment["spec"]["template"]["metadata"]["annotations"][ROUTER_ANNOTATION] == program.sha256.as_str());
            image = recorded.and_then(|deployment| image_of(&deployment["spec"]["template"], ROUTER, false).map(str::to_owned));
        }
        let token = match token.filter(|token| !token.is_empty()) {
            Some(token) => token,
            None => crate::random::random_hex::<32>().map_err(|refusal| refusal.message)?,
        };
        let image = image.unwrap_or_else(|| self.agent_image().to_owned());
        self.router.set_token(token.clone());
        *self.edge.router_image.borrow_mut() = Some(image.clone());
        Ok((token, image))
    }

    /// Nothing leads to the proxy or the router: nothing of the edge is there.
    async fn no_edge(self: &Rc<Self>) -> Result<(), String> {
        let forgotten = self.applier.forget(SCOPE).await;
        forgotten.map_err(|error| format!("the edge's objects are not removed: {}", error.why()))?;
        self.router.unwatch();
        self.no_proxy().await;
        Ok(())
    }

    /// No proxy runs: no forward nor `edgeHost` is in force.
    async fn no_proxy(self: &Rc<Self>) {
        self.edge.hosts.borrow_mut().clear();
        self.edge.routed_since.borrow_mut().clear();
        self.edge.in_force.borrow_mut().clear();
        *self.edge.edge_host_in_force.borrow_mut() = None;
        self.tend_destination(None).await;
    }

    fn route_kind(&self) -> Option<Resource> {
        match &self.layer {
            Layer::Ingress { .. } => Some(Resource::ingresses()),
            Layer::Gateway { version, .. } => Some(Resource::http_routes(version)),
            Layer::None => None,
        }
    }

    /// Whether the proxy's pods run the configuration applied last, and are ready.
    fn proxy_rolled_out(&self) -> bool {
        let Some(shown) = self.applier.shown(&Resource::deployments(), Some(&self.settings.edge_namespace()), PROXY) else {
            return false;
        };
        let status = &shown.status;
        let caught_up = shown.generation.is_some_and(|generation| status["observedGeneration"].as_u64().is_some_and(|seen| seen >= generation));
        caught_up
            && status["updatedReplicas"].as_u64() == Some(1)
            && status["availableReplicas"].as_u64().is_some_and(|available| available >= 1)
            && status["unavailableReplicas"].as_u64().unwrap_or(0) == 0
    }

    /// Holds every forward the ledger holds, a forward whose item went absent as leaving, and asks each edge that
    /// was not asked yet, or every one with `again`.
    async fn take_forwards(self: &Rc<Self>, again: bool) -> Result<(), String> {
        let holdings = self.holdings()?;
        let heads = holdings.forwards.all();
        let present_ids: BTreeSet<&String> = heads.iter().filter(|(_, head)| head.present).map(|(id, _)| id).collect();
        for (id, forward) in self.edge.forwards.borrow_mut().iter_mut() {
            forward.leaving |= !present_ids.contains(id);
        }
        for (id, head) in heads.iter().filter(|(_, head)| head.present) {
            let before = self.edge.forwards.borrow().get(id).cloned();
            let same = before.as_ref().is_some_and(|before| before.generation == head.generation && !before.leaving);
            if !same {
                let item = holdings.forward(id).await.map_err(|error| error.to_string())?;
                let Some(item) = present(item) else { continue };
                let forwarded = Forwarded::of(&item, before.as_ref());
                self.edge.forwards.borrow_mut().insert(id.clone(), forwarded);
            }
            if !same || again {
                self.ask_forward_edge(id);
            }
        }
        Ok(())
    }

    /// Asks a forward's edge who this agent is to it, unless that is being asked.
    fn ask_forward_edge(self: &Rc<Self>, id: &str) {
        let edge = {
            let mut forwards = self.edge.forwards.borrow_mut();
            let Some(forward) = forwards.get_mut(id).filter(|forward| !forward.probe.asking) else { return };
            forward.probe.asking = true;
            forward.edge.clone()
        };
        let (me, id, ask) = (Rc::clone(self), id.to_owned(), Rc::clone(&self.edge.ask));
        spawn_local(async move {
            let answered = ask(edge.clone()).await;
            if let Some(forward) = me.edge.forwards.borrow_mut().get_mut(&id).filter(|forward| forward.edge == edge) {
                forward.probe.asking = false;
                match answered {
                    Ok(from) => (forward.probe.from, forward.probe.why) = (Some(from), None),
                    Err(why) => {
                        tracing::warn!(forward = id, why, "a forward's edge does not answer");
                        (forward.probe.from, forward.probe.why) = (None, Some(why));
                    }
                }
            }
            me.changed();
        });
    }

    /// The environment's own route at a forwarded address, as the proxy answers it for the peers it believes: to
    /// the environment's Service. `None` where no version of it serves, or it has no route there.
    async fn own_route(&self, forward: &EdgeRoute) -> Result<Option<EdgeRoute>, String> {
        let holdings = self.holdings()?;
        let unread = |error: crate::ledger::LedgerError| error.to_string();
        let id = &forward.environment_id;
        let Some(DesiredEnvironment::Present(environment)) = holdings.environment(id).await.map_err(unread)? else { return Ok(None) };
        if environment.suspended {
            return Ok(None);
        }
        let run: Option<ClusterRun> = read_document(holdings.ledger(), Kind::Run, id).await.map_err(unread)?;
        let Some(serving) = run.as_ref().and_then(|run| run.serving.clone()) else { return Ok(None) };
        let Some(route) = environment.routes.iter().find(|route| forwards::same_address(&route.at, &forward.at)) else { return Ok(None) };
        let Some(port) = serving.deployment.ports.iter().find(|port| port.name == route.port) else { return Ok(None) };
        let namespace = self.settings.app_namespace(&environment.names.label);
        let service = self.cluster.read(&Resource::services(), Some(&namespace), APP).await.map_err(|error| error.why())?;
        let Some(address) = service.and_then(|service| service["spec"]["clusterIP"].as_str()?.parse().ok()) else { return Ok(None) };
        Ok(Some(EdgeRoute {
            environment_id: id.clone(),
            need: route.need.clone(),
            port: route.port.clone(),
            at: route.at.clone(),
            r#use: route.r#use.clone(),
            certificate: route.certificate.clone(),
            upstreams: Upstreams::Service {
                address: SocketAddr::new(address, port.port),
                hold: Duration::from_secs(environment.hold_seconds),
            },
            forwarded_from: route.forwarded_from.clone(),
            certificate_attempt: 0,
        }))
    }

    /// Says `edgeHost` as `facts.edge` once its route is in force and the peer address is answered through it.
    async fn tend_destination(self: &Rc<Self>, host: Option<String>) {
        {
            let mut destination = self.edge.destination.borrow_mut();
            if destination.host != host {
                let told = destination.answered.is_some();
                *destination = Destination { host: host.clone(), ..Destination::default() };
                if told {
                    self.changed();
                }
            }
        }
        let Some(host) = host else { return };
        if self.edge.edge_host_in_force.borrow().as_deref() != Some(host.as_str()) {
            return;
        }
        if self.proxy_route_state(&host).map(|(state, _)| state) != Some(RoutingState::Routed) {
            return;
        }
        let ca = match self.authority_of(&host).await {
            Ok(ca) => ca,
            Err(why) => {
                tracing::info!(host, why, "where another machine is sent here is not said yet");
                return;
            }
        };
        let endpoint = EdgeEndpoint { url: format!("https://{host}"), ca };
        {
            let mut destination = self.edge.destination.borrow_mut();
            if destination.answered.as_ref() == Some(&endpoint) || (destination.asking && destination.asked.as_ref() == Some(&endpoint)) {
                return;
            }
            destination.asking = true;
            destination.asked = Some(endpoint.clone());
        }
        let (me, ask) = (Rc::clone(self), Rc::clone(&self.edge.ask));
        spawn_local(async move {
            let answered = ask(endpoint.clone()).await;
            let mut destination = me.edge.destination.borrow_mut();
            if destination.asked.as_ref() != Some(&endpoint) {
                return;
            }
            destination.asking = false;
            match answered {
                Ok(_) => {
                    destination.answered = Some(endpoint);
                    drop(destination);
                    me.changed();
                }
                Err(why) => tracing::warn!(why, "the edge another machine is sent to does not answer through the routing layer"),
            }
        });
    }

    /// The authority `host`'s certificate chains to where an issuer of `certificates.internalIssuer` signed it on
    /// an Ingress, read from the Secret it keeps it in; `None` where public roots verify it.
    async fn authority_of(&self, host: &str) -> Result<Option<String>, String> {
        let certificates = &self.settings.certificates;
        let internal = !certificates.external && !is_publicly_certifiable(host) && matches!(self.layer, Layer::Ingress { .. });
        if !internal {
            return Ok(None);
        }
        let name = tls_secret(host);
        let namespace = self.settings.edge_namespace();
        let secret = self.cluster.read(&Resource::secrets(), Some(&namespace), &name).await.map_err(|error| error.why())?;
        let encoded = secret.as_ref().and_then(|secret| secret["data"]["ca.crt"].as_str());
        let encoded = encoded.ok_or_else(|| format!("Secret {name} of {namespace} holds no ca.crt yet"))?;
        let pem = STANDARD.decode(encoded).map_err(|_| format!("ca.crt of Secret {name} of {namespace} is not base64"))?;
        String::from_utf8(pem).map(Some).map_err(|_| format!("ca.crt of Secret {name} of {namespace} is not text"))
    }
}

/// How a forwarded host's certificate is had, as its route says.
fn source_of(certificate: &CertificatePolicy) -> Option<CertificateSource> {
    match certificate {
        CertificatePolicy::Acme => Some(CertificateSource::Acme),
        CertificatePolicy::Internal => Some(CertificateSource::Internal),
        CertificatePolicy::External => Some(CertificateSource::External),
        CertificatePolicy::Other(_) => None,
    }
}
