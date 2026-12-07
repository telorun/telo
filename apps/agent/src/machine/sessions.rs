//! Sessions on a machine: the session workloads port over the driver's session units, with what every machine
//! driver gives a session's workload — its own uid, a range of the pool for a network of its own, the packet
//! filter put in force again around it, its storage, and the agent's own executable as its front — and what the
//! machine says of sessions (`facts.sessions`, `isolated`, capabilities `sessions` and `desktopHost`). The
//! machine's `sessions` settings are read again when the configuration file changes. No Node twin.

use std::collections::{BTreeMap, BTreeSet};
use std::net::{Ipv4Addr, SocketAddr};
use std::ops::RangeInclusive;
use std::path::PathBuf;
use std::rc::{Rc, Weak};

use telo_agent_protocol::{Capability, CapabilityStatus, Resources, Runtime, SessionAgent, SessionApp, SessionContainers, SessionFacts};
use telo_sessions::front::config::{CONTROL_LISTEN_VARIABLE, CREATED_AT_VARIABLE, LISTEN_VARIABLE, TOKEN_VARIABLE};

use super::caddy::configuration::is_publicly_certifiable;
use super::closures::MaterialError;
use super::instances::{
    ContainersWanted, EngineError, SeenState, SessionUnitSpec, SessionUnits, SessionsHonoured, SlotUnitSpec,
    SESSION_STATE_AT,
};
use super::owners::Workload;
use super::tree;
use super::Machine;
use crate::bounds::{
    FRONT_CONTROL_PORT, FRONT_PORT, INSPECT_PORTS, SESSION_CPU_MILLICORES, SESSION_FRONT_CPU_MILLICORES,
    SESSION_FRONT_MEMORY_MIB, SESSION_MEMORY_MIB, SESSION_SLOT_ADDRESSES, SLOT_PORTS,
};
use crate::config::SessionSettings;
use crate::driver::Session;
use crate::files::{blocking, private_directory, remove_tree};
use crate::platform;
use crate::sessions::capability::{self, Edge};
use crate::sessions::{Done, FrontAt, SessionWorkloads, SlotAt, SlotMade, SlotWanted, WorkloadError, WorkloadSeen, WorkloadSpec};

fn engine(error: EngineError) -> WorkloadError {
    match error {
        EngineError::Unavailable(why) => WorkloadError::Unavailable(why),
        EngineError::Refused(why) => WorkloadError::Refused(why),
    }
}

fn material(error: MaterialError) -> WorkloadError {
    match error {
        MaterialError::Unavailable(why) => WorkloadError::Unavailable(why),
        MaterialError::Refused(why) | MaterialError::Unsupported(why) => WorkloadError::Refused(why),
    }
}

fn files(error: std::io::Error) -> EngineError {
    EngineError::Unavailable(format!("a session's files cannot be written: {error}"))
}

fn material_engine(error: MaterialError) -> EngineError {
    match error {
        MaterialError::Unavailable(why) => EngineError::Unavailable(why),
        MaterialError::Refused(why) | MaterialError::Unsupported(why) => EngineError::Refused(why),
    }
}

/// What a session's front and each of its shares are given of the session's resources, where its runs are in
/// slots apart from the front: the front a small part, the rest alike to each of its slots and of the containers it
/// may hold (`sessions.containers.max`), so the whole session takes what one session is given and no more.
pub(crate) fn shares(session: &Resources, shares: usize) -> (Resources, Resources) {
    let front = Resources {
        memory_mib: SESSION_FRONT_MEMORY_MIB.min(session.memory_mib / 4),
        cpu_millicores: SESSION_FRONT_CPU_MILLICORES.min(session.cpu_millicores / 4),
    };
    let count = u64::try_from(shares.max(1)).unwrap_or(u64::MAX);
    let each = Resources {
        memory_mib: (session.memory_mib - front.memory_mib) / count,
        cpu_millicores: (session.cpu_millicores - front.cpu_millicores) / count,
    };
    (front, each)
}

impl Machine {
    pub(super) fn session_units(&self) -> Result<&dyn SessionUnits, EngineError> {
        let (name, ..) = self.instances.describe();
        self.instances.sessions().ok_or_else(|| EngineError::Refused(format!("the {name} driver runs no sessions")))
    }

    /// Where a session's storage is: what it keeps while suspended, and loses only when it is absent.
    fn session_storage(&self, id: &str) -> PathBuf {
        self.state.join("sessions").join(id)
    }

    /// The sessions something is there of: a workload, or storage.
    pub(super) async fn session_ids(&self) -> Result<BTreeSet<String>, EngineError> {
        let mut ids: BTreeSet<String> = match self.instances.sessions() {
            Some(units) => units.all().await?.into_iter().map(|(id, _)| id).collect(),
            None => BTreeSet::new(),
        };
        let directory = self.state.join("sessions");
        let stored = blocking(move || {
            let entries = match std::fs::read_dir(&directory) {
                Ok(entries) => entries,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
                Err(error) => return Err(error),
            };
            Ok(entries.flatten().filter_map(|entry| entry.file_name().to_str().map(str::to_owned)).collect::<Vec<_>>())
        });
        ids.extend(stored.await.map_err(files)?);
        Ok(ids)
    }

    /// The owner of a session's storage kept from before the ledger kept its uid.
    pub(super) async fn kept_session_owner(&self, id: &str) -> Option<u32> {
        let storage = self.session_storage(id);
        let found = blocking(move || {
            Ok(std::fs::symlink_metadata(storage).ok().filter(|found| found.is_dir()).map(|found| platform::owner_of(&found).0))
        });
        found.await.ok().flatten()
    }

    /// Holds the ranges of the sessions' networks there are, before any environment is given one.
    pub(super) async fn resume_sessions(&self) -> Result<(), EngineError> {
        let Some(units) = self.instances.sessions() else { return Ok(()) };
        if self.host {
            // On loopback a session has no range: its records hold the ports it listens on.
            let holdings = self.holdings()?;
            let recorded = crate::sessions::recorded_ports(holdings.ledger()).await.map_err(EngineError::Unavailable)?;
            let mut ports = self.ports.borrow_mut();
            let mut fronts = self.front_ports.borrow_mut();
            for (id, front, runs) in recorded {
                front.iter().for_each(|port| ports.hold(&front_holder(&id), *port));
                if let [session, control] = front[..] {
                    fronts.insert(id.clone(), BTreeMap::from([(FRONT_SESSION.to_owned(), session), (FRONT_CONTROL.to_owned(), control)]));
                }
                runs.into_iter().for_each(|port| ports.hold(&runs_holder(&id), port));
            }
            return Ok(());
        }
        for (id, subnet) in units.all().await? {
            self.allocator.borrow_mut().hold(&id, subnet);
        }
        Ok(())
    }

    /// The agent's own executable, which a session's front runs: a copy of this release's, where units find it
    /// while this program's own file is replaced.
    async fn supervisor_program(&self) -> Result<PathBuf, EngineError> {
        if let Some(given) = &self.supervisor {
            return Ok(given.clone());
        }
        let directory = self.state.join("supervisor");
        let program = directory.join(crate::version());
        if program.is_file() {
            return Ok(program);
        }
        let placed = program.clone();
        let done = blocking(move || {
            // An earlier release's: a front that runs it has it already.
            remove_tree(&directory)?;
            private_directory(&directory)?;
            let beside = placed.with_extension("new");
            std::fs::copy(platform::current_executable()?, &beside)?;
            platform::set_mode(&beside, 0o755)?;
            std::fs::rename(&beside, &placed)
        });
        done.await.map_err(|error| EngineError::Unavailable(format!("the session supervisor cannot be placed: {error}")))?;
        Ok(program)
    }

    /// A session's storage, its user's: made where it is not there, and given to its user whole where it is
    /// another's (the machine's `sessions.user` changed while nothing of it ran).
    async fn session_storage_of(&self, id: &str, user: u32, group: u32) -> Result<PathBuf, EngineError> {
        let storage = self.session_storage(id).join("storage");
        let made = storage.clone();
        blocking(move || {
            private_directory(&made)?;
            for below in ["workspace", "state"] {
                let path = made.join(below);
                if !path.exists() {
                    private_directory(&path)?;
                }
            }
            let found = std::fs::symlink_metadata(&made)?;
            if platform::owner_of(&found) != (user, group) {
                tree::reown_as(&made, user, group)?;
            }
            Ok(())
        })
        .await
        .map_err(files)?;
        Ok(storage)
    }

    /// Who a session's processes run as: the machine's `sessions.user` where the driver honours it, otherwise
    /// the session's own uid, with the gid of the same number.
    fn session_user(&self, owner: u32) -> (u32, u32) {
        let honoured = self.instances.sessions_honoured().user;
        let named = self.session_settings.borrow().as_ref().and_then(|settings| settings.user.clone());
        match named {
            Some(user) if honoured => (user.uid, user.gid),
            // Nothing is given to anyone but the agent's own user, whose group is the agent's own.
            _ if owner == platform::effective_user() => (owner, platform::effective_group()),
            _ => (owner, owner),
        }
    }

    /// Who a session's storage belongs to: who its workload runs as, since it was made.
    async fn session_storage_owner(&self, id: &str) -> Result<(u32, u32), EngineError> {
        let storage = self.session_storage(id).join("storage");
        let found = blocking(move || std::fs::symlink_metadata(storage)).await;
        let found = found.map_err(|error| EngineError::Unavailable(format!("a session's storage is not there: {error}")))?;
        Ok(platform::owner_of(&found))
    }

    async fn start_session(&self, spec: &WorkloadSpec<'_>) -> Result<FrontAt, EngineError> {
        let units = self.session_units()?;
        let id = spec.session_id;
        let (user, group) = self.session_user(self.owner(Workload::Session, id).await?);
        let (subnet, address, listen, control) = match self.host {
            // On loopback a session's range is loopback itself, and its front listens on ports it is given.
            true => {
                let names = [FRONT_SESSION.to_owned(), FRONT_CONTROL.to_owned()];
                let had = self.front_ports.borrow().get(id).cloned().unwrap_or_default();
                let given = self.ports.borrow_mut().keep(&front_holder(id), &had, &names, super::ports::start(), super::ports::free);
                let given = given.ok_or_else(|| EngineError::Refused("no loopback port is left for a session's front".to_owned()))?;
                self.front_ports.borrow_mut().insert(id.to_owned(), given.clone());
                let at = |name: &str| SocketAddr::new(super::ports::LOOPBACK.into(), given[name]);
                let subnet = super::subnets::Subnet::new(super::ports::LOOPBACK, 32).map_err(EngineError::Refused)?;
                (subnet, super::ports::LOOPBACK, at("session"), at("control"))
            }
            false => {
                let (pool, elsewhere) = (self.pool()?, self.elsewhere().await?);
                let subnet = self.allocator.borrow_mut().give(id, pool, &elsewhere);
                let subnet = subnet.ok_or_else(|| EngineError::Refused(format!("{pool} has no range left for a session")))?;
                let address = subnet.slot(0).ok_or_else(|| EngineError::Refused("a session's range has no address".to_owned()))?;
                (subnet, address, SocketAddr::new(address.into(), FRONT_PORT), SocketAddr::new(address.into(), FRONT_CONTROL_PORT))
            }
        };
        let storage = self.session_storage_of(id, user, group).await?;
        let resources = match units.slots() {
            Some(_) => shares(&self.session_resources(), 1).0,
            None => self.session_resources(),
        };
        let unit = SessionUnitSpec {
            id: id.to_owned(),
            user,
            group,
            subnet,
            address,
            storage,
            supervisor: self.supervisor_program().await?,
            environment: vec![
                (LISTEN_VARIABLE.to_owned(), listen.to_string()),
                (CONTROL_LISTEN_VARIABLE.to_owned(), control.to_string()),
                (TOKEN_VARIABLE.to_owned(), spec.token.to_owned()),
                (CREATED_AT_VARIABLE.to_owned(), spec.created_at.to_owned()),
            ],
            memory_mib: resources.memory_mib,
            cpu_millicores: resources.cpu_millicores,
        };
        units.start(&unit).await?;
        // Its network is one of the applications' networks the packet filter keeps apart.
        self.close_addresses().await?;
        Ok(FrontAt { control, session: listen, ports: address.into() })
    }

    /// A session's slots apart from its front as `wanted` says: one that runs as wanted is kept, given its
    /// share where that changed; any other is removed, and a wanted one that is not kept is made anew, with a
    /// token of its own, so its front takes it for another slot.
    async fn session_slots(
        &self,
        session: &Session,
        id: &str,
        wanted: &[SlotWanted<'_>],
    ) -> Result<Option<BTreeMap<String, SlotMade>>, EngineError> {
        let units = self.session_units()?;
        let Some(slots) = units.slots() else { return Ok(None) };
        let subnet = self.allocator.borrow().of(id);
        let subnet = subnet.ok_or_else(|| EngineError::Unavailable("a session's network is not known yet".to_owned()))?;
        let (user, group) = self.session_storage_owner(id).await?;
        let max = self.session_containers_max();
        let count = wanted.len().saturating_add(usize::try_from(max).unwrap_or(usize::MAX));
        let (_, each) = shares(&self.session_resources(), count);
        // Before an app slot is made with where the engine is reached, and before a run is given it.
        let containers = ContainersWanted {
            max,
            subnet,
            user,
            group,
            memory_mib: each.memory_mib,
            cpu_millicores: each.cpu_millicores,
        };
        slots.containers(id, &containers).await?;
        let addresses: Vec<Ipv4Addr> = SESSION_SLOT_ADDRESSES.filter_map(|slot| subnet.slot(slot)).collect();
        // Each slot is answered apart: one whose runtime or unit cannot be had holds no other back.
        let mut made: BTreeMap<String, SlotMade> = BTreeMap::new();
        let mut runtimes = BTreeMap::new();
        for slot in wanted {
            let _fetching = self.fetches();
            match self.instances.load_runtime(session, slot.runtime).await.map_err(material_engine) {
                Ok(held) => drop(runtimes.insert(slot.name.as_str(), held)),
                Err(error) => drop(made.insert(slot.name.clone(), SlotMade::Failed(engine(error)))),
            }
        }
        let (mut at, mut taken, mut gone) = (BTreeMap::new(), BTreeSet::new(), Vec::new());
        for seen in slots.seen(id).await? {
            let kept = wanted.iter().find(|slot| slot.name == seen.name).is_some_and(|slot| {
                seen.state == SeenState::Running
                    && runtimes.get(slot.name.as_str()) == Some(&seen.runtime)
                    && (seen.user, seen.group) == (user, group)
                    && !slot.ports.contains(&seen.port)
                    && addresses.contains(&seen.address)
                    && seen.engine == slot.engine
            });
            if !kept {
                gone.push(seen.name);
                continue;
            }
            taken.insert(seen.address);
            if (seen.memory_mib, seen.cpu_millicores) != (each.memory_mib, each.cpu_millicores) {
                if let Err(error) = slots.resize(id, &seen.name, each.memory_mib, each.cpu_millicores).await {
                    made.insert(seen.name, SlotMade::Failed(engine(error)));
                    continue;
                }
            }
            at.insert(seen.name, SlotAt { address: SocketAddr::new(seen.address.into(), seen.port), token: seen.token });
        }
        for name in gone {
            if let Err(error) = slots.remove(id, &name).await {
                let error = engine(error);
                match wanted.iter().any(|slot| slot.name == name) {
                    true => drop(made.insert(name, SlotMade::Failed(error))),
                    // A slot nobody wants any more is removed at the next look.
                    false => tracing::warn!(session = id, slot = name, why = error.why(), "a session's slot is not removed yet"),
                }
            }
        }
        let storage = self.session_storage(id).join("storage");
        // The front has the range's first address, and the session's containers those after the slots'.
        let mut free = addresses.iter().copied().filter(|address| !taken.contains(address));
        let missing: Vec<&SlotWanted<'_>> =
            wanted.iter().filter(|slot| !at.contains_key(&slot.name) && !made.contains_key(&slot.name)).collect();
        for slot in missing {
            let refused = |why: &str| SlotMade::Failed(WorkloadError::Refused(why.to_owned()));
            let Some(address) = free.next() else {
                made.insert(slot.name.clone(), refused("a session's range has no address left for another of its slots"));
                continue;
            };
            let Some(port) = SLOT_PORTS.clone().find(|port| !slot.ports.contains(port)) else {
                made.insert(slot.name.clone(), refused("no port is left for a slot's listener"));
                continue;
            };
            let token = crate::random::random_hex::<16>().map_err(|refusal| EngineError::Unavailable(refusal.message))?;
            let spec = SlotUnitSpec {
                session_id: id.to_owned(),
                name: slot.name.clone(),
                runtime: runtimes[slot.name.as_str()].clone(),
                user,
                group,
                address,
                port,
                token: token.clone(),
                storage: storage.clone(),
                memory_mib: each.memory_mib,
                cpu_millicores: each.cpu_millicores,
                engine: slot.engine,
            };
            match slots.start(&spec).await {
                Ok(()) => drop(at.insert(slot.name.clone(), SlotAt { address: SocketAddr::new(address.into(), port), token })),
                Err(error) => drop(made.insert(slot.name.clone(), SlotMade::Failed(engine(error)))),
            }
        }
        made.extend(at.into_iter().map(|(name, at)| (name, SlotMade::At(at))));
        Ok(Some(made))
    }

    async fn stop_session(&self, id: &str) -> Result<(), EngineError> {
        self.session_units()?.stop(id).await?;
        self.allocator.borrow_mut().release(id);
        self.ports.borrow_mut().release(&front_holder(id));
        self.close_addresses().await
    }

    /// The containers one session may hold: the machine's `sessions.containers.max` where the driver honours it.
    fn session_containers_max(&self) -> u64 {
        if !self.instances.sessions_honoured().containers {
            return 0;
        }
        let settings = self.session_settings.borrow();
        settings.as_ref().and_then(|settings| settings.containers.as_ref()).map_or(0, |containers| containers.max)
    }

    /// What one session is given: the machine's `sessions.resources`, or what is given where it says nothing.
    fn session_resources(&self) -> Resources {
        let settings = self.session_settings.borrow();
        let given = settings.as_ref().and_then(|settings| settings.resources.clone());
        given.unwrap_or(Resources { memory_mib: SESSION_MEMORY_MIB, cpu_millicores: SESSION_CPU_MILLICORES })
    }

    /// Why the machine's `sessions` settings are not admitted: a member the driver does not honour.
    pub(super) fn refused_session_settings(&self, settings: &SessionSettings) -> Option<String> {
        let (name, ..) = self.instances.describe();
        refused_settings(settings, self.instances.sessions_honoured(), name)
    }

    /// Reads the machine's `sessions` settings again where the configuration file changed; one the driver does
    /// not admit leaves those in force as they are.
    pub(super) async fn reread_session_settings(&self) {
        let config = crate::config::Config::clone(&self.config);
        let Ok(Some(read)) = blocking(move || Ok(config.sessions_now())).await else { return };
        match read {
            Ok(settings) => {
                if *self.session_settings.borrow() == settings {
                    return;
                }
                if let Some(why) = settings.as_ref().and_then(|settings| self.refused_session_settings(settings)) {
                    tracing::error!(why, "the agent's configuration changed, and its sessions settings are not taken");
                    return;
                }
                tracing::info!("the agent's sessions settings changed");
                *self.session_settings.borrow_mut() = settings;
                self.changed();
            }
            Err(refusal) => tracing::error!(why = %refusal, "the agent's configuration changed, and does not read"),
        }
    }

    /// What `facts.sessions` says: the machine's settings, as far as the driver honours them.
    pub(super) fn session_facts(&self) -> SessionFacts {
        let honoured = self.instances.sessions_honoured();
        let settings = self.session_settings.borrow().clone().unwrap_or_default();
        SessionFacts {
            resources: honoured.resources.then(|| self.session_resources()),
            containers: honoured.containers.then(|| settings.containers.unwrap_or(SessionContainers { max: 0 })),
            user: if honoured.user { settings.user } else { None },
        }
    }

    /// Capabilities `sessions` and `desktopHost`.
    pub(super) fn session_capabilities(&self, edge: &super::edge::EdgeFacts) -> [(String, Capability); 2] {
        let base = self.context.get().and_then(|context| context.session_base_domain.borrow().clone());
        let (_, label, _) = self.instances.describe();
        let runs = match (self.instances.sessions(), &self.router_host, &self.router) {
            (None, ..) => Err(format!("This agent's {label} driver runs no sessions.")),
            (Some(_), Some(_), None) => Err(super::NO_ROUTER.to_owned()),
            (Some(_), ..) => Ok(()),
        };
        let of_edge = Edge {
            behind: self.config.proxy.behind.is_some(),
            certificate_hosts: &edge.certificate_hosts,
            authority: edge.ca_sha256.is_some(),
            chained: edge.chained.as_deref(),
        };
        [
            ("sessions".to_owned(), capability::sessions(base.as_deref(), &of_edge, runs, is_publicly_certifiable)),
            ("desktopHost".to_owned(), self.desktop_capability()),
        ]
    }

    /// Capability `shares`: share hosts go through the session router, judged as session hosts are but never on
    /// loopback.
    pub(super) fn share_capability(&self, edge: &super::edge::EdgeFacts) -> (String, Capability) {
        let base = self.context.get().and_then(|context| context.session_base_domain.borrow().clone());
        let (_, label, _) = self.instances.describe();
        let runs = match (self.instances.sessions(), &self.router_host, &self.router) {
            (None, ..) => Err(format!("This agent's {label} driver runs no session router, which share hosts go through.")),
            (Some(_), Some(_), None) => Err(super::NO_ROUTER.to_owned()),
            (Some(_), ..) => Ok(()),
        };
        let of_edge = Edge {
            behind: self.config.proxy.behind.is_some(),
            certificate_hosts: &edge.certificate_hosts,
            authority: edge.ca_sha256.is_some(),
            chained: edge.chained.as_deref(),
        };
        (telo_agent_protocol::SHARES_FEATURE.to_owned(), capability::shares(base.as_deref(), &of_edge, runs, is_publicly_certifiable))
    }

    /// Capability `desktopHost`: available where the driver runs desktop apps and this machine has a graphical
    /// session for their windows.
    pub(super) fn desktop_capability(&self) -> Capability {
        match self.instances.desktop_host() {
            None => capability::no_desktop_host(),
            Some(Ok(found)) => Capability { status: CapabilityStatus::Available, code: None, message: found },
            Some(Err(why)) => Capability {
                status: CapabilityStatus::Unavailable,
                code: Some("desktop_host_unavailable".to_owned()),
                message: why,
            },
        }
    }
}

/// Who holds a session's front's loopback ports, and its runs', to the machine's one allocator.
/// The names of a front's two listeners, as its loopback ports are kept.
const FRONT_SESSION: &str = "session";
const FRONT_CONTROL: &str = "control";

fn front_holder(id: &str) -> String {
    format!("session:{id}:front")
}

fn runs_holder(id: &str) -> String {
    format!("session:{id}:runs")
}

/// Why `settings` are not admitted by a driver that honours `honoured`: the first member it does not.
fn refused_settings(settings: &SessionSettings, honoured: SessionsHonoured, driver: &str) -> Option<String> {
    let refused = settings.named().into_iter().find(|member| match *member {
        "sessions.user" => !honoured.user,
        "sessions.resources" => !honoured.resources,
        "sessions.containers" => !honoured.containers,
        // A session's storage on a machine is a directory of the agent's state, of no class or size.
        _ => true,
    })?;
    Some(format!(
        "{refused} in the agent's configuration is not honoured by the {driver} driver, which takes {}; remove it",
        honoured_list(honoured)
    ))
}

fn honoured_list(honoured: SessionsHonoured) -> String {
    let names: Vec<&str> = [(honoured.user, "user"), (honoured.resources, "resources"), (honoured.containers, "containers")]
        .into_iter()
        .filter_map(|(honours, name)| honours.then_some(name))
        .collect();
    match names.as_slice() {
        [] => "none of them".to_owned(),
        names => names.join(" and "),
    }
}

/// The session router, telling the edge every session host it is handed: the edge issues a certificate for those
/// alone.
pub struct AdmittingHosts {
    pub router: Rc<dyn crate::sessions::routes::SessionRouter>,
    pub edge: Rc<dyn super::edge::Edge>,
}

impl crate::sessions::routes::SessionRouter for AdmittingHosts {
    fn apply(&self, table: &[crate::sessions::routes::SessionRoute]) {
        self.edge.session_hosts(table.iter().map(|route| route.host.clone()).collect());
        self.router.apply(table);
    }

    fn status(&self, host: &str) -> (telo_agent_protocol::SessionRouteState, Option<String>) {
        self.router.status(host)
    }
}

/// The session workloads port of a machine.
pub struct MachineSessions(pub Weak<Machine>);

impl MachineSessions {
    /// The machine, while it is not stopped with the program: what its quit stopped stays so until the next start.
    fn machine(&self) -> Result<Rc<Machine>, WorkloadError> {
        let machine = self.0.upgrade().ok_or_else(|| WorkloadError::Unavailable("the machine is gone".to_owned()))?;
        match machine.quitting.get() {
            true => Err(WorkloadError::Unavailable("the program is stopping".to_owned())),
            false => Ok(machine),
        }
    }

    /// Where a session's runs keep their state: in its workload's root, or on the machine's own files.
    fn state_at(&self, session_id: &str) -> String {
        match self.0.upgrade().filter(|machine| machine.host) {
            Some(machine) => machine.session_storage(session_id).join("storage").join("state").display().to_string(),
            None => SESSION_STATE_AT.to_owned(),
        }
    }
}

impl SessionWorkloads for MachineSessions {
    fn start<'a>(&'a self, spec: &'a WorkloadSpec<'a>) -> Done<'a, FrontAt> {
        Box::pin(async move { self.machine()?.start_session(spec).await.map_err(engine) })
    }

    fn seen<'a>(&'a self, session_id: &'a str) -> Done<'a, WorkloadSeen> {
        Box::pin(async move {
            let machine = self.machine()?;
            let seen = machine.session_units().map_err(engine)?.seen(session_id).await.map_err(engine)?;
            Ok(match seen {
                None => WorkloadSeen::Missing,
                Some(SeenState::Made | SeenState::Running) => WorkloadSeen::Running,
                Some(SeenState::Ended(end)) => WorkloadSeen::Ended(end.code),
            })
        })
    }

    fn stop<'a>(&'a self, session_id: &'a str) -> Done<'a, ()> {
        Box::pin(async move { self.machine()?.stop_session(session_id).await.map_err(engine) })
    }

    fn remove<'a>(&'a self, session_id: &'a str) -> Done<'a, ()> {
        Box::pin(async move {
            let machine = self.machine()?;
            machine.ports.borrow_mut().release(&runs_holder(session_id));
            machine.front_ports.borrow_mut().remove(session_id);
            let storage = machine.session_storage(session_id);
            blocking(move || remove_tree(&storage)).await.map_err(|error| engine(files(error)))
        })
    }

    fn app_command<'a>(&'a self, session: &'a Session, runtime: &'a Runtime) -> Done<'a, Vec<String>> {
        Box::pin(async move {
            let machine = self.machine()?;
            let _fetching = machine.fetches();
            let held = machine.instances.load_runtime(session, runtime).await.map_err(material)?;
            let units = machine.session_units().map_err(engine)?;
            let inside = units.runtime_inside(&held).await.map_err(engine)?;
            Ok([inside].into_iter().chain(units.runtime_arguments(&held)).collect())
        })
    }

    fn host_values(&self, session_id: &str, app: &SessionApp) -> Vec<(String, String)> {
        let state = self.state_at(session_id);
        let mut values = vec![
            ("TELO_CACHE_DIR".to_owned(), format!("{state}/cache")),
            ("TELO_HOST_STATE_DIR".to_owned(), format!("{state}/apps/{}", app.name)),
        ];
        if let Some(machine) = self.0.upgrade().filter(|machine| machine.host) {
            // Its desktop host's lock, window state and seed are its own, gone with the session.
            let desktop = machine.session_storage(session_id).join("desktop").join(&app.name);
            values.push(("TELO_HOST_DESKTOP_STATE_DIR".to_owned(), desktop.display().to_string()));
        }
        // Each session has a network of its own: a declared port is its own number there.
        values.extend(app.ports.iter().map(|port| (port.env.clone(), port.port.to_string())));
        // Its container engine, only while it is served.
        if let Some(machine) = self.0.upgrade() {
            if let Some(slots) = machine.instances.sessions().and_then(|units| units.slots()) {
                values.extend(slots.container_values(session_id));
            }
        }
        values
    }

    fn agent_values(&self, session_id: &str, agent: &SessionAgent) -> Vec<(String, String)> {
        let state = self.state_at(session_id);
        vec![
            ("TELO_CACHE_DIR".to_owned(), format!("{state}/cache")),
            // In the session's storage, beside its apps' and outside the workspace.
            ("TELO_HOST_STATE_DIR".to_owned(), format!("{state}/agent")),
            (agent.port_env.clone(), agent.port.to_string()),
        ]
    }

    fn inspect_ports(&self) -> RangeInclusive<u16> {
        INSPECT_PORTS
    }

    fn shared_ports(
        &self,
        session_id: &str,
        had: &BTreeMap<String, u16>,
        names: &[String],
    ) -> Option<Result<BTreeMap<String, u16>, WorkloadError>> {
        let machine = self.0.upgrade().filter(|machine| machine.host)?;
        let given = machine.ports.borrow_mut().keep(&runs_holder(session_id), had, names, super::ports::start(), super::ports::free);
        Some(given.ok_or_else(|| WorkloadError::Refused("no loopback port is left for a session's runs".to_owned())))
    }

    fn slots<'a>(
        &'a self,
        session: &'a Session,
        session_id: &'a str,
        wanted: &'a [SlotWanted<'a>],
    ) -> Done<'a, Option<BTreeMap<String, SlotMade>>> {
        Box::pin(async move { self.machine()?.session_slots(session, session_id, wanted).await.map_err(engine) })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_session_whose_runs_are_in_slots_takes_its_resources_and_no_more() {
        let session = Resources { memory_mib: 2048, cpu_millicores: 1000 };
        let (front, each) = shares(&session, 3);
        assert_eq!((front.memory_mib, front.cpu_millicores), (128, 250));
        assert_eq!((each.memory_mib, each.cpu_millicores), (640, 250));
        assert!(front.memory_mib + 3 * each.memory_mib <= 2048 && front.cpu_millicores + 3 * each.cpu_millicores <= 1000);
        // A small session's front takes a quarter at most, and a session of no slot yet is one slot's.
        let (front, each) = shares(&Resources { memory_mib: 256, cpu_millicores: 400 }, 0);
        assert_eq!((front.memory_mib, front.cpu_millicores, each.memory_mib, each.cpu_millicores), (64, 100, 192, 300));
    }

    #[test]
    fn a_driver_admits_only_the_session_settings_it_honours() {
        let settings = SessionSettings {
            user: Some(telo_agent_protocol::SessionUser { uid: 1000, gid: 1000 }),
            resources: Some(Resources { memory_mib: 2048, cpu_millicores: 1000 }),
            containers: None,
            storage_class: None,
            size: None,
        };
        let resources = SessionsHonoured { user: false, resources: true, containers: false };
        let refused = refused_settings(&settings, resources, "systemd").unwrap();
        assert_eq!(
            refused,
            "sessions.user in the agent's configuration is not honoured by the systemd driver, which takes resources; remove it"
        );
        let all = SessionsHonoured { user: true, resources: true, containers: true };
        assert_eq!(refused_settings(&settings, all, "docker"), None);
        assert_eq!(refused_settings(&SessionSettings { user: None, ..settings.clone() }, resources, "systemd"), None);
        let sized = SessionSettings { size: Some("10Gi".to_owned()), ..settings };
        let refused = refused_settings(&sized, all, "docker").unwrap();
        assert_eq!(
            refused,
            "sessions.size in the agent's configuration is not honoured by the docker driver, which takes user and resources and containers; remove it"
        );
    }
}
