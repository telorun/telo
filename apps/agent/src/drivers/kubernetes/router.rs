//! The session router in a cluster: the pods of Deployment `router` of `<prefix>-edge` (`edge_objects.rs`), each a
//! `telo-router` the agent controls over TCP behind the token of Secret `router`. The whole table is handed to every
//! pod, one control connection each (`SessionRouting::remote`), and a host is programmed once every Ready pod — what
//! the router Service sends requests to, and at least one — applied a table holding it. The pods are watched while the router's objects are wanted; a pod that goes, or is replaced at
//! another address, has its connection ended. No Node twin.

use std::cell::RefCell;
use std::collections::BTreeMap;
use std::net::{IpAddr, SocketAddr};
use std::rc::{Rc, Weak};

use serde_json::Value;
use telo_agent_protocol::SessionRouteState;
use tokio::sync::Notify;
use tokio::task::{spawn_local, JoinHandle};

use super::api::Cluster;
use super::bindings::Bindings;
use super::pods::{self, Pods};
use super::session_objects::ROUTER_ROLE;
use super::sessions::NO_SESSION_ROUTES;
use super::watches::WatchConnections;
use super::ROLE_LABEL;
use crate::driver::Faults;
use crate::machine::instances::{Done, EngineError};
use crate::machine::router::{ControlStream, RouterHost, RouterProgram, RouterSpec, SeenRouter, SessionRouting, TcpControl};
use crate::sessions::routes::{SessionRoute, SessionRouter};

/// The name of the router's Deployment, Service, Secret, container and route object.
pub const ROUTER: &str = "router";
/// Where a router pod listens for requests, and is controlled.
pub const ROUTER_LISTEN_PORT: u16 = 8080;
pub const ROUTER_CONTROL_PORT: u16 = 8081;
/// The entry of Secret `router` holding the control token.
pub const TOKEN_ENTRY: &str = "token";
/// On the router's pod template: the SHA-256 of the router build its image carries.
pub const ROUTER_ANNOTATION: &str = "deploy.telo.run/router";

/// One router pod, reached at its address: its Deployment runs it, so nothing but connecting is asked of it.
struct PodHost(TcpControl);

fn run_by_its_deployment<T: 'static>() -> Done<'static, T> {
    Box::pin(std::future::ready(Err(EngineError::Refused("a cluster's router pods are run by their Deployment".to_owned()))))
}

impl RouterHost for PodHost {
    fn seen(&self) -> Done<'_, Vec<SeenRouter>> {
        run_by_its_deployment()
    }

    fn start<'a>(&'a self, _: &'a RouterProgram, _: &'a RouterSpec, _: bool) -> Done<'a, ()> {
        run_by_its_deployment()
    }

    fn said<'a>(&'a self, _: &'a str) -> Done<'a, String> {
        run_by_its_deployment()
    }

    fn retire<'a>(&'a self, _: &'a str) -> Done<'a, ()> {
        run_by_its_deployment()
    }

    fn remove<'a>(&'a self, _: &'a str) -> Done<'a, ()> {
        run_by_its_deployment()
    }

    fn name<'a>(&'a self, _: &'a str) -> Done<'a, ()> {
        run_by_its_deployment()
    }

    fn remove_everything(&self) -> Done<'_, ()> {
        run_by_its_deployment()
    }

    fn control_address(&self) -> Option<TcpControl> {
        Some(self.0.clone())
    }

    fn control<'a>(&'a self, _: &'a str) -> Done<'a, ControlStream> {
        run_by_its_deployment()
    }
}

/// The control connection to one pod, the address it was made for, and whether the pod is Ready.
struct Link {
    address: IpAddr,
    ready: bool,
    routing: Rc<SessionRouting>,
}

/// The pods watched, and what forwards each change.
struct Watched {
    pods: Rc<Pods>,
    forward: JoinHandle<()>,
}

impl Drop for Watched {
    fn drop(&mut self) {
        self.forward.abort();
    }
}

/// The address of a router pod that runs and is not going; `None` for any other.
fn running_at(pod: &Value) -> Option<IpAddr> {
    if pod["metadata"]["deletionTimestamp"].is_string() || matches!(pod["status"]["phase"].as_str(), Some("Succeeded" | "Failed")) {
        return None;
    }
    pod["status"]["podIP"].as_str()?.parse().ok()
}

/// Whether the router Service sends a pod requests: its condition `Ready`.
fn is_ready(pod: &Value) -> bool {
    let mut conditions = pod["status"]["conditions"].as_array().into_iter().flatten();
    conditions.any(|condition| condition["type"] == "Ready" && condition["status"] == "True")
}

/// The session router of a cluster: the one client of every router pod.
pub struct ClusterRouter {
    program: Option<RouterProgram>,
    faults: Faults,
    control_port: u16,
    token: RefCell<Option<String>>,
    table: RefCell<Vec<SessionRoute>>,
    links: RefCell<BTreeMap<String, Link>>,
    watched: RefCell<Option<Watched>>,
    changed: RefCell<Option<Rc<Notify>>>,
    me: Weak<ClusterRouter>,
}

impl ClusterRouter {
    /// `program` is the router build this agent carries, `None` for a build that carries none; `control_port` where
    /// each pod is controlled (`ROUTER_CONTROL_PORT`, a test's own).
    pub fn new(program: Option<RouterProgram>, faults: Faults, control_port: u16) -> Rc<Self> {
        Rc::new_cyclic(|me| Self {
            program,
            faults,
            control_port,
            token: RefCell::default(),
            table: RefCell::default(),
            links: RefCell::default(),
            watched: RefCell::default(),
            changed: RefCell::default(),
            me: Weak::clone(me),
        })
    }

    pub fn program(&self) -> Option<&RouterProgram> {
        self.program.as_ref()
    }

    /// `changed` is told whenever how a host stands changes.
    pub fn start(&self, changed: Rc<Notify>) {
        *self.changed.borrow_mut() = Some(changed);
    }

    fn told(&self) {
        if let Some(changed) = self.changed.borrow().as_ref() {
            changed.notify_one();
        }
    }

    pub fn token(&self) -> Option<String> {
        self.token.borrow().clone()
    }

    /// The token every pod is controlled with, as Secret `router` holds it or is to.
    pub fn set_token(&self, token: String) {
        if self.token.borrow().as_deref() == Some(token.as_str()) {
            return;
        }
        *self.token.borrow_mut() = Some(token);
        // Connections made with another token are made again.
        self.links.borrow_mut().values().for_each(|link| link.routing.stop());
        self.links.borrow_mut().clear();
        self.follow();
    }

    /// Watches the router pods of `namespace`, where they are not watched yet.
    pub fn watch(&self, cluster: Rc<Cluster>, watches: &WatchConnections, bindings: Rc<Bindings>, namespace: &str) {
        if self.watched.borrow().is_some() {
            return;
        }
        let woken = Rc::new(Notify::new());
        let selector = format!("{ROLE_LABEL}={ROUTER_ROLE}");
        let pods = Pods::watch_selected(cluster, watches, bindings, namespace, selector, false, Rc::clone(&woken));
        let me = Weak::clone(&self.me);
        let forward = spawn_local(async move {
            loop {
                woken.notified().await;
                let Some(me) = me.upgrade() else { return };
                me.follow();
            }
        });
        *self.watched.borrow_mut() = Some(Watched { pods, forward });
    }

    /// Watches no pod and controls none: the router's objects are not wanted.
    pub fn unwatch(&self) {
        let watched = self.watched.borrow_mut().take();
        let links = std::mem::take(&mut *self.links.borrow_mut());
        links.values().for_each(|link| link.routing.stop());
        if watched.is_some() || !links.is_empty() {
            self.told();
        }
    }

    /// A control connection to every router pod that runs, and none to any other.
    fn follow(&self) {
        let (Some(program), Some(token)) = (self.program.clone(), self.token()) else { return };
        let running: BTreeMap<String, (IpAddr, bool)> = match self.watched.borrow().as_ref() {
            Some(watched) => watched
                .pods
                .all()
                .iter()
                .filter_map(|pod| Some((pods::name_of(pod).to_owned(), (running_at(pod)?, is_ready(pod)))))
                .collect(),
            None => BTreeMap::new(),
        };
        let mut links = self.links.borrow_mut();
        let going: Vec<String> = links
            .iter()
            .filter(|(name, link)| running.get(*name).map(|(address, _)| address) != Some(&link.address))
            .map(|(name, _)| name.clone())
            .collect();
        let mut moved = !going.is_empty();
        for name in going {
            if let Some(link) = links.remove(&name) {
                link.routing.stop();
            }
        }
        let changed = self.changed.borrow().clone().unwrap_or_default();
        for (name, (address, ready)) in running {
            if let Some(link) = links.get_mut(&name) {
                moved |= link.ready != ready;
                link.ready = ready;
                continue;
            }
            let control = TcpControl { address: SocketAddr::new(address, self.control_port), token: token.clone() };
            let routing = SessionRouting::remote(Rc::new(PodHost(control)), program.clone(), self.faults.clone());
            routing.apply(&self.table.borrow());
            routing.start(Rc::clone(&changed));
            links.insert(name, Link { address, ready, routing });
            moved = true;
        }
        drop(links);
        if moved {
            self.told();
        }
    }
}

impl SessionRouter for ClusterRouter {
    fn apply(&self, table: &[SessionRoute]) {
        *self.table.borrow_mut() = table.to_vec();
        for link in self.links.borrow().values() {
            link.routing.apply(table);
        }
    }

    fn status(&self, host: &str) -> (SessionRouteState, Option<String>) {
        if self.program.is_none() {
            return (SessionRouteState::Pending, Some(NO_SESSION_ROUTES.to_owned()));
        }
        let links = self.links.borrow();
        if links.is_empty() {
            return (SessionRouteState::Pending, Some("No session router pod runs yet.".to_owned()));
        }
        // A pod that is not Ready is sent no request, so how it stands decides nothing.
        let ready: Vec<(&String, &Link)> = links.iter().filter(|(_, link)| link.ready).collect();
        if ready.is_empty() {
            return (SessionRouteState::Pending, Some("No session router pod is ready yet.".to_owned()));
        }
        let mut pending = None;
        for (name, link) in ready {
            match link.routing.status(host) {
                (SessionRouteState::Programmed, _) => {}
                (SessionRouteState::Pending, why) => {
                    let why = why.unwrap_or_else(|| "it has not applied it yet".to_owned());
                    pending.get_or_insert_with(|| format!("Session router pod {name}: {why}"));
                }
                refused => return refused,
            }
        }
        match pending {
            Some(why) => (SessionRouteState::Pending, Some(why)),
            None => (SessionRouteState::Programmed, None),
        }
    }
}
