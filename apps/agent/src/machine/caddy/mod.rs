//! The edge that is Caddy, unmodified: one process that answers the machine's public addresses, configured
//! whole over its socket and going on by itself with what it was configured with last. What it promises is
//! `machine/edge.rs`'s. No Node twin.

mod admin;
pub mod authority;
mod certificate_facts;
pub mod certificates;
pub mod configuration;
pub mod dns_challenge;
mod drains;
mod handshake;
mod on_demand;
pub mod host;
pub mod proxy_files;
mod tls_log;

use std::cell::{Cell, OnceCell, RefCell};
use std::collections::{BTreeMap, BTreeSet};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, UdpSocket};
use std::path::{Path, PathBuf};
use std::rc::{Rc, Weak};
use std::sync::{Arc, Mutex as Shared, PoisonError};
use std::time::Duration;

use aws_lc_rs::digest::{digest, SHA256};
use serde_json::Value;
use telo_agent_protocol::{ObservedCertificate, RouteAddress, RoutingState, TlsState};
use tokio::sync::{Mutex, Notify};
use tokio::task::spawn_local;
use tokio::time::{sleep, sleep_until, Instant};

use self::admin::{Admin, LoadError};
use self::authority::Kept;
use self::certificate_facts::CertificateFacts;
use self::configuration::{
    admin_address, bootstrap, drained, plan, AdminAt, Asked, EdgeOptions, Plan, RouteKey, Site, Tls,
    ADMIN_DIRECTORY, AUTHORITY,
    BOOTSTRAP, CERTIFICATES, CONTROL_PLANE_DIRECTORY, LOG_DIRECTORY, TLS_LOG,
};
use self::drains::{Drains, Found};
use self::handshake::Handshakes;
use self::host::{Given, ProxyHost, ProxySpec, SeenProxy, Upstream};
use self::proxy_files::{hex, proxy_user, ProxyFiles};
use super::edge::{Edge, EdgeContext, EdgeError, EdgeFacts, EdgeRoute, Holder, RouteStatus, RouteTable};
use super::instances::EngineError;
use crate::bounds::{
    CERTIFICATE_BYTES, CERTIFICATE_LONGEST_PAUSE, CERTIFICATE_PAUSE, CERTIFICATE_READY_PAUSE, CERTIFICATE_TRIES,
    LOAD_WAIT, LOAD_WAIT_PAUSE, PROXY_ANSWERS_WITHIN, PROXY_PAUSE, PROXY_REPLACED_PAUSE,
};
use crate::config::Config;
use crate::driver::Faults;
use crate::files::{blocking, read_bounded, remove_file, remove_tree};
use crate::instants::{instant, this_instant};
use crate::random::random_hex;
use crate::Work;

/// How a site's certificate was last found.
#[derive(Debug, Clone, PartialEq)]
struct Looked {
    tls: TlsState,
    certificate: Option<ObservedCertificate>,
    message: Option<String>,
    at: Option<String>,
    next: Instant,
    tries: u32,
}

impl Looked {
    fn not_yet() -> Self {
        Self { tls: TlsState::Issuing, certificate: None, message: None, at: None, next: Instant::now(), tries: 0 }
    }
}

#[derive(Default)]
struct State {
    /// What is in force of the table, and how each is answered.
    routed: BTreeMap<RouteKey, Option<(Site, Tls)>>,
    in_force: BTreeMap<RouteKey, EdgeRoute>,
    /// Whether `in_force` is known: nothing is, before the first table this program put in force.
    known: bool,
    refused: BTreeMap<RouteKey, String>,
    pending: BTreeMap<RouteKey, String>,
    sites: BTreeMap<Site, (Tls, Looked)>,
    authorities: authority::Held,
    certificate_hosts: Vec<String>,
    /// Why nothing is answered, where that is so.
    unavailable: Option<String>,
    /// What of the configuration is not in force.
    faults: Vec<String>,
    /// When another proxy is tried in place of the one that runs.
    replaced_at: Option<Instant>,
}

pub struct CaddyEdge {
    host: Rc<dyn ProxyHost>,
    files: ProxyFiles,
    config: Rc<Config>,
    options: EdgeOptions,
    faults: Faults,
    kept: Kept,
    /// Where the proxy asks whether a host's certificate may be issued on demand, once it is answered there.
    ask: RefCell<Option<String>>,
    admitted: Arc<Shared<on_demand::Admitted>>,
    context: OnceCell<EdgeContext>,
    /// The hosts the control plane of this machine's own target is answered at, as the last table said.
    control_plane_hosts: RefCell<Vec<String>>,
    state: RefCell<State>,
    /// One configuration at a time.
    turn: Mutex<()>,
    /// The ones in force whose earlier proxies are being stopped.
    retiring: RefCell<BTreeSet<String>>,
    drains: RefCell<Drains>,
    /// The configuration a proxy was given last, by its generation.
    loaded: RefCell<Option<(String, Value)>>,
    underway: Rc<Underway>,
    sites_changed: Notify,
    me: Weak<CaddyEdge>,
}

/// Loads under way, with the drains of earlier proxies they make: what cuts the requests a proxy holds.
#[derive(Default)]
struct Underway {
    count: Cell<u32>,
    ended: Notify,
}

/// One of them, for as long as it is held.
struct Cutting(Rc<Underway>);

impl Cutting {
    fn begin(underway: &Rc<Underway>) -> Self {
        underway.count.set(underway.count.get() + 1);
        Self(Rc::clone(underway))
    }
}

impl Drop for Cutting {
    fn drop(&mut self) {
        let count = self.0.count.get().saturating_sub(1);
        self.0.count.set(count);
        if count == 0 {
            self.0.ended.notify_waiters();
        }
    }
}

/// Whether two configurations are one, a number of either however it is written.
fn same(found: &Value, made: &Value) -> bool {
    match (found, made) {
        (Value::Number(found), Value::Number(made)) => found.as_f64() == made.as_f64(),
        (Value::Array(found), Value::Array(made)) => {
            found.len() == made.len() && found.iter().zip(made).all(|(found, made)| same(found, made))
        }
        (Value::Object(found), Value::Object(made)) => {
            found.len() == made.len()
                && found.iter().all(|(key, found)| made.get(key).is_some_and(|made| same(found, made)))
        }
        (found, made) => found == made,
    }
}

fn unreachable(why: impl std::fmt::Display) -> EdgeError {
    EdgeError::Unreachable(why.to_string())
}

fn of_engine(error: EngineError) -> EdgeError {
    // Whatever it was, it is tried again: no route is at fault.
    EdgeError::Unreachable(error.why().to_owned())
}

fn files_failed(error: std::io::Error) -> EdgeError {
    unreachable(format!("the proxy's files cannot be written: {error}"))
}

/// What is read of the machine each time.
struct Surroundings {
    authorities: authority::Held,
    held: certificates::Held,
    acme_authority: Option<String>,
}

impl CaddyEdge {
    pub fn new(
        host: Rc<dyn ProxyHost>,
        state: &Path,
        config: Rc<Config>,
        options: EdgeOptions,
        faults: Faults,
    ) -> Rc<Self> {
        let kept = match config.control_plane.as_ref().and_then(|local| local.authority()) {
            Some(directory) => Kept::ByControlPlane(directory),
            None => Kept::ByAgent(state.join("ca")),
        };
        Rc::new_cyclic(|me| Self {
            host,
            files: ProxyFiles::new(state),
            config,
            options,
            faults,
            kept,
            ask: RefCell::default(),
            admitted: Arc::default(),
            context: OnceCell::new(),
            control_plane_hosts: RefCell::default(),
            state: RefCell::default(),
            turn: Mutex::default(),
            retiring: RefCell::default(),
            drains: RefCell::default(),
            loaded: RefCell::default(),
            underway: Rc::default(),
            sites_changed: Notify::new(),
            me: Weak::clone(me),
        })
    }

    fn changed(&self) {
        if let Some(context) = self.context.get() {
            context.changed.notify_one();
        }
    }

    fn behind(&self) -> bool {
        self.config.proxy.behind.is_some()
    }

    /// Reads what of the machine the configuration is made of, and places it where the proxy reads it.
    async fn surroundings(&self) -> Result<Surroundings, EdgeError> {
        let (files, kept, behind) = (self.files.clone(), self.kept.clone(), self.behind());
        let proxy = self.config.proxy.clone();
        let started_by = bootstrap(&self.options.paths).to_string();
        let read = move || -> std::io::Result<Surroundings> {
            files.prepare()?;
            files.place(&files.bootstrap(), started_by.as_bytes())?;
            if behind {
                let held = certificates::Held::default();
                return Ok(Surroundings { authorities: authority::Held::default(), held, acme_authority: None });
            }
            let mut held = certificates::read(&proxy.certificates, &files)?;
            let authorities = match authority::current(&kept, &files) {
                Ok(mut authorities) => {
                    held.faults.extend(authorities.fault.take());
                    authorities
                }
                Err(error) => {
                    held.faults.push(format!("The machine's own authority: {error}."));
                    authority::Held::default()
                }
            };
            let acme_authority = match &proxy.acme.ca_file {
                None => None,
                Some(file) => match read_bounded(file, CERTIFICATE_BYTES) {
                    Ok(Some(content)) => {
                        let name = format!("{}.ca.pem", hex(digest(&SHA256, &content).as_ref()));
                        files.place(&files.certificates().join(&name), &content)?;
                        Some(name)
                    }
                    Ok(None) => {
                        held.faults.push(format!("{} is not there.", file.display()));
                        None
                    }
                    Err(error) => {
                        held.faults.push(format!("{}: {error}.", file.display()));
                        None
                    }
                },
            };
            Ok(Surroundings { authorities, held, acme_authority })
        };
        blocking(read).await.map_err(files_failed)
    }

    // ---- the process

    fn given(&self, generation: &str) -> Vec<Given> {
        let given = |from: PathBuf, at: &str, writable| Given { from, at: at.to_owned(), writable };
        let files = &self.files;
        let mut all = vec![
            given(files.bootstrap(), BOOTSTRAP, false),
            given(files.certificates(), CERTIFICATES, false),
            given(files.authority(), AUTHORITY, false),
            given(files.data(), "/data", true),
            given(files.config(), "/config", true),
            given(files.log(), LOG_DIRECTORY, true),
            given(files.run(generation), ADMIN_DIRECTORY, true),
        ];
        let local = self.config.control_plane.as_ref();
        if let Some(directory) = local.and_then(|local| local.socket_directory()) {
            all.push(given(directory.to_owned(), CONTROL_PLANE_DIRECTORY, false));
        }
        // The session router's listener, at the path the wildcard route names.
        let router = files.router().0;
        let at = router.display().to_string();
        all.push(given(router, &at, false));
        all
    }

    fn spec(&self, program: &str) -> Result<ProxySpec, EdgeError> {
        let generation = random_hex::<6>().map_err(|refusal| unreachable(refusal.message))?;
        let (user, group) = proxy_user();
        let mut spec = ProxySpec {
            generation: generation.clone(),
            settings: String::new(),
            program: program.to_owned(),
            arguments: ["caddy", "run", "--resume", "--config", BOOTSTRAP].map(str::to_owned).to_vec(),
            environment: vec![("CADDY_ADMIN".to_owned(), admin_address(&self.options.paths))],
            user,
            group,
            given: self.given("generation"),
            memory_mib: self.config.proxy.memory_mib,
        };
        // All of it but which generation it is.
        let written = format!(
            "{:?} {:?} {:?} {:?} {} {}",
            spec.program, spec.arguments, spec.environment, spec.given, spec.user, spec.memory_mib
        );
        spec.settings = hex(&digest(&SHA256, written.as_bytes()).as_ref()[..8]);
        spec.given = self.given(&generation);
        Ok(spec)
    }

    fn admin(&self, generation: &str) -> Admin {
        match &self.options.paths.admin {
            AdminAt::Generation => self.generation_admin(generation),
            #[cfg(unix)]
            AdminAt::Directory(directory) => Admin::at(directory),
            #[cfg(not(unix))]
            AdminAt::Directory(directory) => Admin::absent(format!("{} is a socket's, and there are none here", directory.display())),
            AdminAt::Loopback(port) => Admin::loopback(*port),
        }
    }

    #[cfg(unix)]
    fn generation_admin(&self, generation: &str) -> Admin {
        Admin::at(&self.files.run(generation))
    }

    /// Where there is no Unix socket the proxy listens on a loopback port, which its host writes to `admin.port`
    /// in the generation's run directory before it starts it.
    #[cfg(not(unix))]
    fn generation_admin(&self, generation: &str) -> Admin {
        let file = self.files.run(generation).join("admin.port");
        match std::fs::read_to_string(&file) {
            Ok(text) => match text.trim().parse() {
                Ok(port) => Admin::loopback(port),
                Err(_) => Admin::absent(format!("{} names no port", file.display())),
            },
            Err(error) => Admin::absent(format!("{}: {error}", file.display())),
        }
    }

    async fn answers(&self, generation: &str, within: Duration) -> bool {
        let until = Instant::now() + within;
        loop {
            if self.admin(generation).answers().await {
                return true;
            }
            if Instant::now() >= until {
                return false;
            }
            sleep(PROXY_PAUSE).await;
        }
    }

    /// Makes and starts a proxy, and answers it once it can be configured.
    async fn begin(&self, spec: &ProxySpec, named: bool) -> Result<SeenProxy, EdgeError> {
        let (files, generation) = (self.files.clone(), spec.generation.clone());
        blocking(move || files.prepare_run(&generation)).await.map_err(files_failed)?;
        self.faults.reached("proxy.making").await;
        self.host.start(spec, named).await.map_err(of_engine)?;
        self.faults.reached("proxy.started").await;
        if self.answers(&spec.generation, PROXY_ANSWERS_WITHIN).await {
            let seen = self.host.seen().await.map_err(of_engine)?;
            let found = seen.into_iter().find(|proxy| proxy.generation == spec.generation);
            return found.ok_or_else(|| unreachable("the proxy was removed by somebody else"));
        }
        let seen = self.host.seen().await.map_err(of_engine)?;
        let mut said = String::new();
        if let Some(proxy) = seen.iter().find(|proxy| proxy.generation == spec.generation) {
            said = self.host.said(&proxy.id).await.unwrap_or_default();
            self.host.remove(&proxy.id).await.map_err(of_engine)?;
        }
        Err(unreachable(format!("the proxy does not answer: {said}")))
    }

    /// The proxy that is to run, and those beside it.
    async fn ensure(&self) -> Result<(SeenProxy, Vec<SeenProxy>), EdgeError> {
        let Some(context) = self.context.get() else { return Err(unreachable("the agent is nobody's yet")) };
        let seen = self.host.seen().await.map_err(of_engine)?;
        // One that is being stopped is none of them.
        let seen: Vec<_> = seen.into_iter().filter(|proxy| !self.drains.borrow().is_stopping(&proxy.id)).collect();
        let loaded = self.host.load(&context.session, Upstream::Proxy).await;
        let (running, ended): (Vec<_>, Vec<_>) = seen.into_iter().partition(|proxy| proxy.running);
        let spec = match loaded {
            Ok(program) => self.spec(&program)?,
            // The one that runs goes on until another can be had.
            Err(error) => match self.usable(&running).await {
                Some(proxy) => return Ok(split(proxy, &running)),
                None => return Err(unreachable(format!("the proxy cannot be had: {}", error.why()))),
            },
        };
        for proxy in ended {
            self.host.remove(&proxy.id).await.map_err(of_engine)?;
        }
        let wanted = running.iter().filter(|proxy| proxy.settings == spec.settings);
        // One that has its name was there first.
        if let Some(proxy) = wanted.max_by_key(|proxy| proxy.named).cloned() {
            if self.answers(&proxy.generation, PROXY_ANSWERS_WITHIN).await {
                return Ok(split(proxy, &running));
            }
            // It starts again and again: what it resumes may be at fault.
            tracing::error!("the proxy does not answer, and is made anew with nothing to resume");
            self.host.remove(&proxy.id).await.map_err(of_engine)?;
            let autosave = self.files.autosave();
            blocking(move || remove_file(&autosave)).await.map_err(files_failed)?;
            let rest: Vec<_> = running.iter().filter(|other| other.id != proxy.id).cloned().collect();
            let begun = self.begin(&spec, !rest.iter().any(|other| other.named)).await?;
            return Ok((begun, rest));
        }
        let Some(current) = self.usable(&running).await else {
            for proxy in &running {
                self.host.remove(&proxy.id).await.map_err(of_engine)?;
            }
            return match self.begin(&spec, true).await {
                Ok(begun) => Ok((begun, Vec::new())),
                Err(error) => {
                    // What was kept of an earlier one may be what it fails by.
                    let autosave = self.files.autosave();
                    if !autosave.exists() {
                        return Err(error);
                    }
                    blocking(move || remove_file(&autosave)).await.map_err(files_failed)?;
                    let spec = self.spec(&spec.program)?;
                    Ok((self.begin(&spec, true).await?, Vec::new()))
                }
            };
        };
        if self.state.borrow().replaced_at.is_some_and(|at| at > Instant::now()) {
            return Ok(split(current, &running));
        }
        // Both listen on the same ports until the one before was told to end.
        match self.begin(&spec, false).await {
            Ok(begun) => {
                self.state.borrow_mut().replaced_at = None;
                Ok((begun, running))
            }
            Err(error) => {
                tracing::error!(why = error.why(), "the proxy is not replaced, and the one before goes on");
                self.state.borrow_mut().replaced_at = Some(Instant::now() + PROXY_REPLACED_PAUSE);
                Ok(split(current, &running))
            }
        }
    }

    /// One of those that run which answers, one that listens before one that was drained.
    async fn usable(&self, running: &[SeenProxy]) -> Option<SeenProxy> {
        let mut candidates: Vec<_> = running.iter().collect();
        candidates.sort_by_key(|proxy| (self.drains.borrow().since(&proxy.id).is_some(), !proxy.named));
        for proxy in candidates {
            if self.answers(&proxy.generation, PROXY_PAUSE * 10).await {
                return Some(proxy.clone());
            }
        }
        None
    }

    /// What one beside the one in force says of its configuration.
    async fn found(&self, proxy: &SeenProxy) -> Found {
        match self.admin(&proxy.generation).configuration().await {
            Ok(configuration) if same(&configuration, &drained(&self.options.paths)) => Found::Drained,
            Ok(_) => Found::Listens,
            Err(_) => Found::Silent,
        }
    }

    /// Whether draining those beside the one in force cuts what one of them holds.
    async fn drain_cuts(&self, others: &[SeenProxy]) -> bool {
        for other in others {
            if self.found(other).await.cuts() {
                return true;
            }
        }
        false
    }

    /// Has those beside the one in force listen on nothing, so that what they hold goes on and nothing new
    /// reaches them, and notes when each was seen so.
    async fn drain(&self, others: &[SeenProxy]) {
        let mut told = false;
        for other in others {
            if self.found(other).await == Found::Listens {
                if !told {
                    self.faults.reached("proxy.retiring").await;
                    told = true;
                }
                match self.admin(&other.generation).load(&drained(&self.options.paths)).await {
                    // Drained now, whatever it was seen as before: started again by the engine, it holds what came since.
                    Ok(()) => self.drains.borrow_mut().in_force(&other.id),
                    // Stopped all the same, it ends over its own grace then.
                    Err(LoadError::Unreachable(why) | LoadError::Refused(why)) => {
                        tracing::warn!(why, "an earlier proxy does not stop listening");
                    }
                }
            }
            self.drains.borrow_mut().drained(&other.id, Instant::now());
        }
    }

    /// Stops those beside the one in force a grace after each was drained, and gives it the name then.
    fn retire(&self, current: &SeenProxy, others: Vec<SeenProxy>) {
        if others.is_empty() && current.named {
            return;
        }
        let key = current.id.clone();
        if !self.retiring.borrow_mut().insert(key.clone()) {
            return;
        }
        let Some(me) = self.me.upgrade() else { return };
        let current = current.clone();
        spawn_local(async move {
            let done = async {
                if !others.is_empty() {
                    me.faults.reached("proxy.drained").await;
                }
                for other in &others {
                    me.stop_drained(other).await?;
                }
                me.faults.reached("proxy.retired").await;
                // One drained meanwhile is in force no more.
                if !current.named && me.drains.borrow().since(&current.id).is_none() {
                    me.host.name(&current.id).await?;
                }
                Ok::<(), EngineError>(())
            };
            if let Err(error) = done.await {
                tracing::warn!(why = error.why(), "an earlier proxy is there still");
            }
            me.retiring.borrow_mut().remove(&key);
        });
    }

    /// Stops one a grace after it was drained, unless it was taken into force again meanwhile.
    async fn stop_drained(&self, other: &SeenProxy) -> Result<(), EngineError> {
        let Some(since) = self.drains.borrow().since(&other.id) else { return Ok(()) };
        let grace = self.options.grace;
        sleep_until(since + grace).await;
        // Between loads, so that no load takes it into force while it ends.
        let turn = self.turn.lock().await;
        let claimed = self.drains.borrow_mut().claim(&other.id, since, grace, Instant::now());
        drop(turn);
        if !claimed {
            return Ok(());
        }
        let stopped = self.host.retire(&other.id).await;
        self.drains.borrow_mut().stopped(&other.id);
        stopped
    }

    // ---- a configuration

    /// The table as it is now, where it is another than `own`.
    fn newest(&self, own: &RouteTable) -> Option<RouteTable> {
        let newest = self.context.get().and_then(|context| context.holders.newest());
        newest.filter(|newest| newest != own)
    }

    /// Whether another environment's requests may be held, of those whose routes `table` leaves as they are.
    async fn holding(&self, table: &RouteTable) -> bool {
        let Some(context) = self.context.get() else { return false };
        let holding = context.holders.holding().await;
        held_elsewhere(&self.state.borrow(), table, &holding)
    }

    /// Whether the proxy has this configuration already.
    async fn is_loaded(&self, current: &SeenProxy, configuration: &Value) -> bool {
        let known = self
            .loaded
            .borrow()
            .as_ref()
            .filter(|(generation, _)| *generation == current.generation)
            .map(|(_, loaded)| loaded == configuration);
        if let Some(known) = known {
            return known;
        }
        match self.admin(&current.generation).configuration().await {
            Ok(found) if same(&found, configuration) => {
                *self.loaded.borrow_mut() = Some((current.generation.clone(), configuration.clone()));
                true
            }
            _ => false,
        }
    }

    async fn planned(&self, table: &RouteTable) -> Result<(Plan, Surroundings), EdgeError> {
        let surroundings = self.surroundings().await?;
        let machine = self.addresses().into_iter().next();
        let planned = plan(&Asked {
            table,
            config: &self.config,
            options: &self.options,
            provided: &surroundings.held.provided,
            authority: surroundings.authorities.authority.as_ref(),
            intermediate: surroundings.authorities.intermediate.as_ref(),
            ask: self.ask.borrow().as_deref(),
            acme_authority: surroundings.acme_authority.as_deref(),
            machine,
        });
        Ok((planned, surroundings))
    }

    /// Puts a table in force, waiting first while what that cuts holds another environment's requests: for
    /// [`LOAD_WAIT`] from when `own` came at most. After a wait it is the newest table that is put in force.
    async fn put_in_force(&self, own: &RouteTable, came: Instant) -> Result<(), EdgeError> {
        let until = came + LOAD_WAIT;
        let mut waited = false;
        loop {
            let newest = if waited { self.newest(own) } else { None };
            let table = newest.as_ref().unwrap_or(own);
            let (planned, surroundings) = self.planned(table).await?;
            if planned.nothing {
                return self.end(table, planned, surroundings).await;
            }
            let (current, others) = self.ensure().await?;
            // Under way before it is asked who holds, so that nobody stops what it holds meanwhile.
            let cutting = Cutting::begin(&self.underway);
            let cuts = self.drain_cuts(&others).await || !self.is_loaded(&current, &planned.configuration).await;
            if cuts && Instant::now() < until && self.holding(table).await {
                drop(cutting);
                if !waited {
                    self.faults.reached("proxy.waiting").await;
                }
                waited = true;
                loop {
                    sleep(LOAD_WAIT_PAUSE.min(until.saturating_duration_since(Instant::now()))).await;
                    let table = self.newest(own).unwrap_or_else(|| own.clone());
                    if Instant::now() >= until || !self.holding(&table).await {
                        break;
                    }
                }
                continue;
            }
            if waited {
                if let Some(context) = self.context.get() {
                    context.holders.waited();
                }
            }
            let done = self.load(table, planned, surroundings, (current, others), cutting).await;
            return match (done, newest) {
                // What another table changes is no reason to refuse this one.
                (Err(EdgeError::Refused(_)), Some(_)) => {
                    let (planned, surroundings) = self.planned(own).await?;
                    if planned.nothing {
                        return self.end(own, planned, surroundings).await;
                    }
                    let proxies = self.ensure().await?;
                    self.load(own, planned, surroundings, proxies, Cutting::begin(&self.underway)).await
                }
                (done, _) => done,
            };
        }
    }

    async fn load(
        &self,
        table: &RouteTable,
        planned: Plan,
        surroundings: Surroundings,
        (current, others): (SeenProxy, Vec<SeenProxy>),
        cutting: Cutting,
    ) -> Result<(), EdgeError> {
        self.faults.reached("proxy.configuring").await;
        match self.admin(&current.generation).load(&planned.configuration).await {
            Ok(()) => *self.loaded.borrow_mut() = Some((current.generation.clone(), planned.configuration.clone())),
            Err(LoadError::Unreachable(why)) => {
                *self.loaded.borrow_mut() = None;
                return Err(unreachable(format!("the proxy does not answer: {why}")));
            }
            Err(LoadError::Refused(why)) => {
                self.refuse(table, &why);
                return Err(EdgeError::Refused(format!("the proxy refused the routes: {why}")));
            }
        }
        self.faults.reached("proxy.configured").await;
        self.drains.borrow_mut().in_force(&current.id);
        self.drain(&others).await;
        drop(cutting);
        let files = self.files.clone();
        let keep = certificates::in_force(&surroundings.held, surroundings.acme_authority.as_deref());
        let authorities = &surroundings.authorities;
        let fingerprints: Vec<String> = [
            authorities.authority.as_ref().map(|authority| authority.fingerprint.clone()),
            authorities.intermediate.as_ref().map(|intermediate| intermediate.fingerprint.clone()),
        ]
        .into_iter()
        .flatten()
        .collect();
        // Of proxies that are there still, each has its own.
        let runs = others.iter().chain([&current]).map(|proxy| proxy.generation.clone()).collect();
        self.retire(&current, others);
        blocking(move || {
            files.retain_certificates(&keep)?;
            files.retain_authority(&fingerprints)?;
            files.retain_runs(&runs)
        })
        .await
        .map_err(files_failed)?;
        self.took(table, planned, surroundings);
        Ok(())
    }

    /// Nothing is answered, so nothing runs.
    async fn end(&self, table: &RouteTable, planned: Plan, surroundings: Surroundings) -> Result<(), EdgeError> {
        for proxy in self.host.seen().await.map_err(of_engine)? {
            self.host.retire(&proxy.id).await.map_err(of_engine)?;
        }
        // Nothing is resumed that is answered no more.
        let autosave = self.files.autosave();
        blocking(move || remove_file(&autosave)).await.map_err(files_failed)?;
        self.took(table, planned, surroundings);
        Ok(())
    }

    fn took(&self, table: &RouteTable, planned: Plan, surroundings: Surroundings) {
        {
            let mut admitted = self.admitted.lock().unwrap_or_else(PoisonError::into_inner);
            admitted.families = planned.on_demand.clone();
            admitted.session_family = planned.session_family.clone();
        }
        let mut state = self.state.borrow_mut();
        let before = std::mem::take(&mut state.sites);
        for (site, tls) in planned.sites {
            let looked = before.get(&site).filter(|(of, _)| *of == tls).map(|(_, looked)| looked.clone());
            state.sites.insert(site, (tls, looked.unwrap_or_else(Looked::not_yet)));
        }
        state.in_force = table.routes.iter().map(|route| (RouteKey::of(route), route.clone())).collect();
        state.known = true;
        state.routed = planned.routed;
        state.refused = planned.refused;
        state.pending = planned.pending;
        state.authorities = surroundings.authorities;
        state.certificate_hosts = surroundings.held.provided.into_iter().flat_map(|of| of.hosts).collect();
        state.unavailable = None;
        let mut faults = surroundings.held.faults;
        faults.extend(planned.sessions_left_out);
        if state.faults != faults {
            for fault in &faults {
                tracing::warn!(fault, "the proxy's configuration is not all in force");
            }
            state.faults = faults;
        }
        drop(state);
        self.sites_changed.notify_one();
    }

    /// Notes what a table holds beyond the one in force: it was refused for that.
    fn refuse(&self, table: &RouteTable, why: &str) {
        let mut state = self.state.borrow_mut();
        for route in &table.routes {
            let key = RouteKey::of(route);
            if state.in_force.get(&key) != Some(route) {
                state.refused.insert(key, why.to_owned());
            }
        }
        if state.routed.is_empty() {
            state.unavailable = Some(why.to_owned());
        }
    }

    // ---- certificates

    /// Looks at the certificates that are not ready, and now and then at those that are.
    async fn look(self: Rc<Self>) {
        let handshakes = match Handshakes::new() {
            Ok(handshakes) => handshakes,
            Err(error) => {
                tracing::error!(%error, "certificates cannot be looked at");
                return;
            }
        };
        loop {
            let due: Vec<(Site, Tls)> = {
                let state = self.state.borrow();
                let due = state.sites.iter().filter(|(_, (_, looked))| looked.next <= Instant::now());
                due.map(|(site, (tls, _))| (site.clone(), *tls)).collect()
            };
            for (site, tls) in due {
                let shown = handshakes.shown(&site, self.options.bind).await;
                self.looked(site, tls, shown).await;
            }
            let next = {
                let state = self.state.borrow();
                state.sites.values().map(|(_, looked)| looked.next).min()
            };
            tokio::select! {
                () = self.sites_changed.notified() => {}
                () = async {
                    match next {
                        Some(next) => tokio::time::sleep_until(next).await,
                        None => std::future::pending().await,
                    }
                } => {}
            }
        }
    }

    async fn looked(&self, site: Site, tls: Tls, shown: Result<CertificateFacts, String>) {
        let found = match &shown {
            Ok(facts) => (
                TlsState::Ready,
                Some(ObservedCertificate {
                    issuer: facts.issuer.clone(),
                    not_after: instant(facts.not_after.saturating_mul(1000)),
                }),
                None,
            ),
            Err(why) => {
                let tries = self.state.borrow().sites.get(&site).map_or(0, |(_, looked)| looked.tries);
                let why = match tls {
                    Tls::Acme => self.not_obtained(&site).await,
                    // It is made while it is first asked for.
                    _ if tries < CERTIFICATE_TRIES => None,
                    _ => Some(format!("The certificate for {} is not shown: {why}.", site.server_name())),
                };
                (if why.is_some() { TlsState::Failed } else { TlsState::Issuing }, None, why)
            }
        };
        let mut state = self.state.borrow_mut();
        let Some((_, looked)) = state.sites.get_mut(&site) else { return };
        let before = (looked.tls.clone(), looked.certificate.clone(), looked.message.clone());
        looked.tries = if shown.is_ok() { 0 } else { looked.tries.saturating_add(1) };
        let pause = match &shown {
            Ok(_) => CERTIFICATE_READY_PAUSE,
            Err(_) => CERTIFICATE_PAUSE.saturating_mul(looked.tries).min(CERTIFICATE_LONGEST_PAUSE),
        };
        looked.next = Instant::now() + pause;
        looked.at = Some(this_instant());
        (looked.tls, looked.certificate, looked.message) = found.clone();
        drop(state);
        if before != found {
            self.changed();
        }
    }

    async fn not_obtained(&self, site: &Site) -> Option<String> {
        let (log, host) = (self.files.log().join(TLS_LOG), site.server_name());
        let read = {
            let host = host.clone();
            blocking(move || tls_log::last_failure(&log, &host)).await
        };
        match read {
            Ok(why) => why.map(|why| tls_log::explained(&host, &why)),
            Err(error) => Some(format!("Why there is no certificate for {host} cannot be read: {error}.")),
        }
    }

    // ---- addresses

    /// Where the machine is reached: the address the control plane of its own target is answered at, where that is
    /// one, then what it goes out by.
    fn addresses(&self) -> Vec<IpAddr> {
        let named = self.control_plane_hosts.borrow().iter().find_map(|host| host.parse::<IpAddr>().ok());
        let mut addresses: Vec<IpAddr> = Vec::new();
        for address in named.into_iter().chain(outgoing()) {
            if !addresses.contains(&address) {
                addresses.push(address);
            }
        }
        addresses
    }
}

/// Whether one of `holding` keeps its routes under `table`: a load's own environments do not count. Before
/// this program put a table in force, an environment's record says what its routes in force are.
fn held_elsewhere(state: &State, table: &RouteTable, holding: &[Holder]) -> bool {
    holding.iter().any(|holder| {
        let id = &holder.environment_id;
        let mine: Vec<EdgeRoute> = table.routes.iter().filter(|route| route.environment_id == *id).cloned().collect();
        if !state.known {
            return holder.routed_as(&mine);
        }
        let in_force = state.in_force.values().filter(|route| route.environment_id == *id).count();
        mine.len() == in_force && mine.iter().all(|route| state.in_force.get(&RouteKey::of(route)) == Some(route))
    })
}

/// The one that is in force, and the rest.
fn split(current: SeenProxy, running: &[SeenProxy]) -> (SeenProxy, Vec<SeenProxy>) {
    let rest = running.iter().filter(|proxy| proxy.id != current.id).cloned().collect();
    (current, rest)
}

/// The addresses the machine sends from. Nothing is sent: the routing table alone is asked.
fn outgoing() -> Vec<IpAddr> {
    // Addresses of documentation, which are on no machine.
    let asked: [(SocketAddr, SocketAddr); 2] = [
        (SocketAddr::from((Ipv4Addr::UNSPECIFIED, 0)), SocketAddr::from(([192, 0, 2, 1], 9))),
        (SocketAddr::from((Ipv6Addr::UNSPECIFIED, 0)), SocketAddr::from(([0x2001, 0xdb8, 0, 0, 0, 0, 0, 1], 9))),
    ];
    let of = |(from, to): (SocketAddr, SocketAddr)| {
        let socket = UdpSocket::bind(from).ok()?;
        socket.connect(to).ok()?;
        let address = socket.local_addr().ok()?.ip();
        let local = match address {
            IpAddr::V4(address) => address.is_link_local(),
            IpAddr::V6(address) => address.is_unicast_link_local() || address.is_unique_local(),
        };
        (!local && !address.is_loopback() && !address.is_unspecified()).then_some(address)
    };
    asked.into_iter().filter_map(of).collect()
}

impl Edge for CaddyEdge {
    fn start(&self, context: EdgeContext) {
        // It is started once.
        drop(self.context.set(context));
        let Some(me) = self.me.upgrade() else { return };
        if self.behind() {
            return;
        }
        match on_demand::answer(&self.files.ask_port(), Arc::clone(&self.admitted)) {
            Ok(port) => *self.ask.borrow_mut() = Some(on_demand::endpoint(port)),
            Err(error) => tracing::error!(
                why = %error,
                "the proxy cannot be answered whose host a certificate is for: families of hosts under the machine's own \
                 authority are not served"
            ),
        }
        spawn_local(Rc::clone(&me).look());
        if self.config.proxy.certificates.iter().any(|entry| entry.dns.is_some()) {
            spawn_local(dns_challenge::renew(me));
        }
    }

    fn apply<'a>(&'a self, table: &'a RouteTable) -> Work<'a, Result<(), EdgeError>> {
        Box::pin(async move {
            let came = Instant::now();
            *self.control_plane_hosts.borrow_mut() = table.control_plane.clone();
            let turn = self.turn.lock().await;
            let done = self.put_in_force(table, came).await;
            drop(turn);
            let mut state = self.state.borrow_mut();
            match &done {
                // Something is answered still, as it was configured last.
                Err(EdgeError::Unreachable(why)) if state.routed.is_empty() => state.unavailable = Some(why.clone()),
                _ => {}
            }
            drop(state);
            done
        })
    }

    fn retry_window(&self) -> Duration {
        configuration::retry_window()
    }

    fn between_loads(&self) -> Work<'_, ()> {
        Box::pin(async {
            loop {
                let ended = self.underway.ended.notified();
                if self.underway.count.get() == 0 {
                    return;
                }
                ended.await;
            }
        })
    }

    fn status(&self, environment_id: &str, need: &str, at: &RouteAddress) -> Option<RouteStatus> {
        let key = RouteKey::new(environment_id, need, at);
        let state = self.state.borrow();
        let status = |routing, message: Option<&String>| RouteStatus {
            routing,
            tls: TlsState::Unknown,
            certificate: None,
            message: message.cloned(),
            checked_at: None,
        };
        if let Some(why) = state.refused.get(&key) {
            return Some(status(RoutingState::Refused, Some(why)));
        }
        match state.routed.get(&key) {
            Some(None) => Some(status(RoutingState::Routed, None)),
            Some(Some((site, _))) => {
                let looked = state.sites.get(site).map(|(_, looked)| looked.clone());
                let looked = looked.unwrap_or_else(Looked::not_yet);
                Some(RouteStatus {
                    routing: RoutingState::Routed,
                    tls: looked.tls,
                    certificate: looked.certificate,
                    message: looked.message,
                    checked_at: looked.at,
                })
            }
            None => state
                .pending
                .get(&key)
                .or(state.unavailable.as_ref())
                .map(|why| status(RoutingState::Pending, Some(why))),
        }
    }

    fn session_hosts(&self, hosts: BTreeSet<String>) {
        self.admitted.lock().unwrap_or_else(PoisonError::into_inner).session_hosts = hosts;
    }

    fn facts(&self) -> EdgeFacts {
        let state = self.state.borrow();
        let addresses = || self.addresses().iter().map(IpAddr::to_string).collect();
        EdgeFacts {
            routing_addresses: (!self.behind()).then(addresses),
            ca_sha256: state.authorities.authority.as_ref().map(|authority| authority.fingerprint.clone()),
            chained: state.authorities.chained.clone(),
            intermediate_csr: state.authorities.request.clone(),
            certificate_hosts: state.certificate_hosts.clone(),
            refused_hosts: Vec::new(),
            edge: configuration::edge_endpoint(
                &self.config,
                &self.options,
                state.authorities.authority.as_ref(),
                self.addresses().into_iter().next(),
            ),
            unavailable: state.unavailable.clone(),
            faults: state.faults.clone(),
        }
    }

    fn teardown(&self) -> Work<'_, Result<(), EdgeError>> {
        Box::pin(async {
            for proxy in self.host.seen().await.map_err(of_engine)? {
                self.host.remove(&proxy.id).await.map_err(of_engine)?;
            }
            self.host.clear_clients().await.map_err(of_engine)?;
            let root = self.files.root().to_owned();
            blocking(move || remove_tree(&root)).await.map_err(files_failed)
        })
    }
}

#[cfg(test)]
mod tests {
    use telo_agent_protocol::{CertificatePolicy, HostAddress, RouteUse};

    use super::*;
    use crate::machine::edge::Upstreams;
    use crate::machine::run::fingerprint;

    fn route(environment: &str, host: &str) -> EdgeRoute {
        let address = SocketAddr::from(([127, 0, 0, 30], 8080));
        EdgeRoute {
            environment_id: environment.to_owned(),
            need: "site".to_owned(),
            port: "http".to_owned(),
            at: RouteAddress::Host(HostAddress { host: host.to_owned() }),
            r#use: RouteUse::Address,
            certificate: CertificatePolicy::Internal,
            upstreams: Upstreams::Service { address, hold: Duration::from_secs(30) },
            forwarded_from: Vec::new(),
            certificate_attempt: 0,
        }
    }

    #[test]
    fn a_first_load_after_a_start_waits_for_another_environment_and_never_for_its_own() {
        // A restarted agent has put nothing in force: each record says what its environment's routes were.
        let state = State::default();
        let (changing, before, other) =
            (route("env_a", "new.example.com"), route("env_a", "old.example.com"), route("env_b", "b.example.com"));
        let table = RouteTable { routes: vec![changing, other.clone()], sessions: None, control_plane: Vec::new() };
        let holder = |id: &str, routed: &EdgeRoute| Holder {
            environment_id: id.to_owned(),
            routed: Some(fingerprint(std::slice::from_ref(routed))),
        };
        assert!(!held_elsewhere(&state, &table, &[holder("env_a", &before)]));
        assert!(held_elsewhere(&state, &table, &[holder("env_a", &before), holder("env_b", &other)]));
        // One that never recorded routes in force has none this load could keep.
        let unrecorded = Holder { environment_id: "env_b".to_owned(), routed: None };
        assert!(!held_elsewhere(&state, &table, &[unrecorded]));
    }
}
