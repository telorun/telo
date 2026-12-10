//! Sessions in a cluster: the session workloads port over the session's namespace (`session_objects.rs`). Its
//! namespace, claim, policies and pull Secrets are wanted under the scope `session-<id>`; its pods are made and
//! deleted here, never applied, and watched per namespace, so a restarted agent finds its front and slots as they
//! run — their tokens are in their own spec — and touches no run. The claim outlives a stopped workload and goes
//! with the namespace when the session is removed. What the cluster says of sessions (`facts.sessions`, the
//! capabilities `sessions`, `shares` and `desktopHost`) is judged here too, from the routing layer and its
//! certificates, never from a driver's name. No Node twin.

use std::collections::{BTreeMap, BTreeSet};
use std::net::{IpAddr, SocketAddr};
use std::ops::RangeInclusive;
use std::rc::{Rc, Weak};
use std::time::Duration;

use base64::engine::general_purpose::STANDARD;
use base64::Engine as _;
use serde_json::Value;
use telo_agent_protocol::{
    Capability, CapabilityStatus, Resources, Runtime, SessionAgent, SessionApp, SessionContainers as ContainersSetting,
    SessionFacts,
};
use telo_sessions::front::config as front_config;
use tokio::sync::Notify;
use tokio::task::{spawn_local, JoinHandle};
use tokio::time::Instant;

use super::api::Resource;
use super::driver::{Gate, Kubernetes};
use super::objects::INSTANCE_USER;
use super::pods::{self, Pods};
use super::routing::{serves_tls_below, Layer, Listener, EDGE_TLS_SECRET};
use super::session_objects::{
    front_pod, image_of, scope, session_kinds, session_objects, share_of, slot_pod, slot_port, variable, FrontPod,
    SessionPlace, SessionPorts, Share, SlotPod, FRONT, SESSION_LABEL, SLOT, SLOT_ROLE,
};
use super::settings::Settings;
use super::{MACHINE_LABEL, ROLE_LABEL};
use crate::bounds::{
    FRONT_CONTROL_PORT, FRONT_PORT, INSPECT_PORTS, SESSION_CPU_MILLICORES, SESSION_MEMORY_MIB, SESSION_PODS_GONE_WITHIN,
    SESSION_POD_PLACED_WITHIN, SLOT_PORTS,
};
use crate::config::SessionSettings;
use crate::driver::Session;
use crate::machine::caddy::configuration::is_publicly_certifiable;
use crate::machine::instances::SESSION_STATE_AT;
use crate::machine::sessions::shares;
use crate::sessions::capability::no_desktop_host;
use crate::sessions::{Done, FrontAt, SessionWorkloads, SlotAt, SlotMade, SlotWanted, WorkloadError, WorkloadSeen, WorkloadSpec};

/// Why no session host is routed by a build that carries no session router, which makes capabilities `sessions`
/// and `shares` unavailable.
pub const NO_SESSION_ROUTES: &str = "This build of the agent carries no session router, so it routes no session host.";

/// A session's pods, as a watch of its namespace shows them.
pub struct SessionWatch {
    pub(super) pods: Rc<Pods>,
    /// Notified of every change the watch shows.
    changed: Rc<Notify>,
    forward: JoinHandle<()>,
}

impl Drop for SessionWatch {
    fn drop(&mut self) {
        self.forward.abort();
    }
}

impl SessionWatch {
    /// Waits for `look` to say something of the pods, `within` at most.
    async fn until<T>(&self, within: Duration, mut look: impl FnMut(&Pods) -> Option<T>) -> Option<T> {
        let deadline = Instant::now() + within;
        loop {
            let changed = self.changed.notified();
            tokio::pin!(changed);
            changed.as_mut().enable();
            if let Some(said) = look(&self.pods) {
                return Some(said);
            }
            tokio::select! {
                () = changed => {}
                () = tokio::time::sleep_until(deadline) => return None,
            }
        }
    }

    async fn synced(&self) -> Result<(), WorkloadError> {
        let synced = self.until(SESSION_PODS_GONE_WITHIN, |pods| pods.synced().then_some(())).await;
        synced.ok_or_else(|| WorkloadError::Unavailable("its pods cannot be listed yet".to_owned()))
    }
}

/// How a pod ended: `Some` once it did, with its container's exit status where one is known.
fn ended(pod: &Value, container: &str) -> Option<Option<i64>> {
    let terminated = pods::container(pod, container, false).map(|status| &status["state"]["terminated"]);
    let code = terminated.and_then(|terminated| terminated["exitCode"].as_i64());
    let phase = pod["status"]["phase"].as_str().unwrap_or_default();
    if matches!(phase, "Succeeded" | "Failed") || code.is_some() {
        return Some(code);
    }
    pod["metadata"]["deletionTimestamp"].is_string().then_some(None)
}

/// Why a pod's container, or its init container, waits for what never comes (an image that is not had, a
/// configuration it cannot start with), as its status says.
fn cannot_start(pod: &Value) -> Option<String> {
    let statuses = ["initContainerStatuses", "containerStatuses"];
    statuses.iter().filter_map(|of| pod["status"][of].as_array()).flatten().find_map(|status| {
        let waiting = &status["state"]["waiting"];
        let reason = waiting["reason"].as_str().filter(|reason| super::session_containers::CANNOT_START.contains(reason))?;
        Some(match waiting["message"].as_str() {
            Some(message) => format!("{reason} ({message})"),
            None => reason.to_owned(),
        })
    })
}

fn address_of(pod: &Value) -> Option<IpAddr> {
    pod["status"]["podIP"].as_str()?.parse().ok()
}

fn unavailable(error: super::api::ApiError) -> WorkloadError {
    WorkloadError::Unavailable(error.why())
}

/// What a slot is told by to a person: its app, or the session agent.
fn slot_said(name: &str) -> String {
    match name.strip_prefix("app-") {
        Some(app) => format!("Its app {app}'s pod {name}"),
        None => format!("Its session agent's pod {name}"),
    }
}

/// The session workloads port of a cluster.
pub struct ClusterSessions(pub Weak<Kubernetes>);

impl ClusterSessions {
    fn driver(&self) -> Result<Rc<Kubernetes>, WorkloadError> {
        self.0.upgrade().ok_or_else(|| WorkloadError::Unavailable("the driver is gone".to_owned()))
    }
}

impl Kubernetes {
    /// The machine's `sessions` settings in force.
    pub(super) fn session_settings(&self) -> SessionSettings {
        self.session_settings.borrow().clone().unwrap_or_default()
    }

    /// Who a session's processes run as: `sessions.user`, else the instances' user.
    pub(super) fn session_user(&self) -> (u32, u32) {
        let user = self.session_settings().user;
        user.map_or((INSTANCE_USER as u32, INSTANCE_USER as u32), |user| (user.uid, user.gid))
    }

    pub(super) fn session_resources(&self) -> Resources {
        let given = self.session_settings().resources;
        given.unwrap_or(Resources { memory_mib: SESSION_MEMORY_MIB, cpu_millicores: SESSION_CPU_MILLICORES })
    }

    pub(super) fn session_containers_max(&self) -> u64 {
        self.session_settings().containers.map_or(0, |containers| containers.max)
    }

    /// What `facts.sessions` says: a cluster honours every `sessions` setting.
    pub(super) fn session_facts(&self) -> SessionFacts {
        let settings = self.session_settings();
        SessionFacts {
            resources: Some(self.session_resources()),
            containers: Some(settings.containers.unwrap_or(ContainersSetting { max: 0 })),
            user: settings.user,
        }
    }

    /// Wants the session's namespace, claim, policies and pull Secrets, its ports open as `ports` says.
    async fn want_session(&self, id: &str, ports: &SessionPorts) -> Result<(), WorkloadError> {
        let settings = self.session_settings();
        let names = self.settings.pull_secrets(true, true);
        let place = SessionPlace {
            settings: &self.settings,
            machine: &self.machine,
            session_id: id,
            user: self.session_user(),
            pull_secrets: &names,
            storage_class: settings.storage_class.as_deref(),
            size: settings.size.as_deref(),
        };
        let namespace = place.namespace();
        if let Some(why) = self.another_installs(&namespace).await.map_err(unavailable)? {
            return Err(WorkloadError::Refused(why));
        }
        let objects = session_objects(&place, &self.agent_place(), &self.copied_pull_secrets(), ports);
        self.applier.want(&scope(id), &session_kinds(), objects).await.map(drop).map_err(unavailable)
    }

    /// The watch of a session's pods, begun where there is none — where its namespace is there, or `made` says it
    /// was just made; `None` where it is not.
    async fn session_watch(&self, id: &str, made: bool) -> Result<Option<Rc<SessionWatch>>, WorkloadError> {
        if let Some(watch) = self.session_watches.borrow().get(id) {
            return Ok(Some(Rc::clone(watch)));
        }
        let namespace = self.settings.session_namespace(id);
        if !made && self.cluster.read(&Resource::namespaces(), None, &namespace).await.map_err(unavailable)?.is_none() {
            return Ok(None);
        }
        self.bindings.ensure(&namespace).await.map_err(unavailable)?;
        if let Some(watch) = self.session_watches.borrow().get(id) {
            return Ok(Some(Rc::clone(watch)));
        }
        let woken = Rc::new(Notify::new());
        let selector = format!("{MACHINE_LABEL}={},{SESSION_LABEL}={id}", self.machine);
        let pods =
            Pods::watch_selected(Rc::clone(&self.cluster), &self.watches, Rc::clone(&self.bindings), &namespace, selector, true, Rc::clone(&woken));
        let changed = Rc::new(Notify::new());
        let forward = spawn_local({
            let (changed, me, id) = (Rc::clone(&changed), self.me().map(|me| Rc::downgrade(&me)), id.to_owned());
            async move {
                loop {
                    woken.notified().await;
                    changed.notify_waiters();
                    if let Some(me) = me.as_ref().and_then(Weak::upgrade) {
                        me.admit_session_slots(&id);
                        me.sessions.wake(&id);
                    }
                }
            }
        });
        let watch = Rc::new(SessionWatch { pods, changed, forward });
        self.session_watches.borrow_mut().insert(id.to_owned(), Rc::clone(&watch));
        Ok(Some(watch))
    }

    /// Deletes a session's pods that `chosen` chooses, the front first, and waits until they are gone.
    async fn delete_pods(&self, id: &str, watch: &SessionWatch, chosen: impl Fn(&Value) -> bool) -> Result<(), WorkloadError> {
        let namespace = self.settings.session_namespace(id);
        let mut going: Vec<Value> = watch.pods.all().into_iter().filter(|pod| chosen(pod)).collect();
        going.sort_by_key(|pod| pods::name_of(pod) != FRONT);
        let names: BTreeSet<String> = going.iter().map(|pod| pods::name_of(pod).to_owned()).collect();
        for pod in going.iter().filter(|pod| !pod["metadata"]["deletionTimestamp"].is_string()) {
            self.cluster.delete(&Resource::pods(), Some(&namespace), pods::name_of(pod), None).await.map_err(unavailable)?;
        }
        let gone = watch.until(SESSION_PODS_GONE_WITHIN, |pods| names.iter().all(|name| pods.get(name).is_none()).then_some(()));
        gone.await.ok_or_else(|| WorkloadError::Unavailable("its pods are not gone yet".to_owned()))
    }

    async fn start_session(&self, spec: &WorkloadSpec<'_>) -> Result<FrontAt, WorkloadError> {
        match self.gate() {
            Gate::Passed(_) => {}
            Gate::Unknown => return Err(WorkloadError::Unavailable("the cluster's network is not checked yet".to_owned())),
            Gate::Failed(why) => return Err(WorkloadError::Unavailable(format!("nothing is scheduled on this cluster: {why}"))),
        }
        let id = spec.session_id;
        let image = self.settings.agent_image().map_err(WorkloadError::Refused)?.to_owned();
        let ports = self.session_ports.borrow().get(id).cloned().unwrap_or_default();
        self.want_session(id, &ports).await?;
        let watch = self.session_watch(id, true).await?.ok_or_else(|| WorkloadError::Unavailable("its namespace is not there".to_owned()))?;
        watch.synced().await?;
        let ours = |pod: &Value| {
            variable(pod, FRONT, front_config::TOKEN_VARIABLE) == Some(spec.token)
                && variable(pod, FRONT, front_config::CREATED_AT_VARIABLE) == Some(spec.created_at)
                && ended(pod, FRONT).is_none()
        };
        if watch.pods.get(FRONT).is_some_and(|pod| !ours(&pod)) {
            // A front of another token or lifetime goes first, and every slot and container it drove with it.
            self.delete_pods(id, &watch, |_| true).await?;
            self.end_containers(id).await?;
        }
        if watch.pods.get(FRONT).is_none() {
            let settings = self.session_settings();
            let names = self.settings.pull_secrets(true, true);
            let place = SessionPlace {
                settings: &self.settings,
                machine: &self.machine,
                session_id: id,
                user: self.session_user(),
                pull_secrets: &names,
                storage_class: settings.storage_class.as_deref(),
                size: settings.size.as_deref(),
            };
            let (front, _) = shares(&self.session_resources(), 1);
            let share = Share { memory_mib: front.memory_mib, cpu_millicores: front.cpu_millicores };
            let pod = front_pod(&place, &FrontPod { image: &image, token: spec.token, created_at: spec.created_at, share });
            let namespace = place.namespace();
            match self.cluster.create(&Resource::pods(), Some(&namespace), &pod).await {
                Ok(_) => {}
                Err(error) if error.is_conflict() => {
                    return Err(WorkloadError::Unavailable("its front pod of before is still there, being removed".to_owned()));
                }
                Err(error) => return Err(unavailable(error)),
            }
        }
        let placed = watch.until(SESSION_POD_PLACED_WITHIN, |pods| {
            let pod = pods.get(FRONT)?;
            if let Some(code) = ended(&pod, FRONT) {
                return Some(Err(code));
            }
            address_of(&pod).map(Ok)
        });
        match placed.await {
            Some(Ok(address)) => Ok(FrontAt {
                control: SocketAddr::new(address, FRONT_CONTROL_PORT),
                session: SocketAddr::new(address, FRONT_PORT),
                ports: address,
            }),
            Some(Err(code)) => {
                let status = code.map_or_else(String::new, |code| format!(", with status {code}"));
                Err(WorkloadError::Unavailable(format!("its front pod ended before it was given an address{status}")))
            }
            None => {
                let pod = watch.pods.get(FRONT);
                let why = pod.as_ref().and_then(pods::unschedulable).map_or_else(
                    || "its front pod was given no address yet".to_owned(),
                    |why| format!("its front pod cannot be placed: {why}"),
                );
                Err(WorkloadError::Unavailable(why))
            }
        }
    }

    async fn seen_session(&self, id: &str) -> Result<WorkloadSeen, WorkloadError> {
        let Some(watch) = self.session_watch(id, false).await? else { return Ok(WorkloadSeen::Missing) };
        watch.synced().await?;
        Ok(match watch.pods.get(FRONT) {
            None => WorkloadSeen::Missing,
            Some(pod) => match ended(&pod, FRONT) {
                Some(code) => WorkloadSeen::Ended(code),
                None => WorkloadSeen::Running,
            },
        })
    }

    async fn stop_session(&self, id: &str) -> Result<(), WorkloadError> {
        let Some(watch) = self.session_watch(id, false).await? else { return Ok(()) };
        watch.synced().await?;
        self.delete_pods(id, &watch, |_| true).await?;
        self.end_containers(id).await
    }

    async fn remove_session(&self, id: &str) -> Result<(), WorkloadError> {
        self.end_containers(id).await?;
        self.session_watches.borrow_mut().remove(id);
        self.session_ports.borrow_mut().remove(id);
        self.applier.forget(&scope(id)).await.map(drop).map_err(unavailable)
    }

    /// Each slot is answered apart: one that cannot be made, placed or started holds no other back.
    async fn session_slots(&self, id: &str, wanted: &[SlotWanted<'_>]) -> Result<BTreeMap<String, SlotMade>, WorkloadError> {
        let (mut images, mut made) = (BTreeMap::new(), BTreeMap::new());
        for slot in wanted {
            let refused = |why: String| SlotMade::Failed(WorkloadError::Refused(why));
            if slot.name.len() > 63 {
                let why = format!("{} is longer than a label of the cluster takes: name the app in at most 59 characters", slot.name);
                made.insert(slot.name.clone(), refused(why));
                continue;
            }
            match self.runtime_image(slot.runtime) {
                Some(image) => drop(images.insert(slot.name.clone(), image)),
                None => drop(made.insert(slot.name.clone(), refused("its runtime is had in no form this target runs".to_owned()))),
            }
        }
        let wanted: Vec<&SlotWanted<'_>> = wanted.iter().filter(|slot| !made.contains_key(&slot.name)).collect();
        // The ports the session router reaches: each port a slot's runs listen on for a host, never a debug stream.
        let mut routed: Vec<u16> = wanted.iter().flat_map(|slot| slot.ports.iter().copied()).filter(|port| !INSPECT_PORTS.contains(port)).collect();
        routed.sort_unstable();
        routed.dedup();
        // The agent's port, which the front tries in its slot.
        let probed = wanted.iter().filter(|slot| slot.name == crate::sessions::AGENT_SLOT).flat_map(|slot| slot.ports.iter().copied()).collect();
        let ports = SessionPorts { routed, probed };
        self.session_ports.borrow_mut().insert(id.to_owned(), ports.clone());
        self.want_session(id, &ports).await?;
        let watch = self.session_watch(id, false).await?.ok_or_else(|| WorkloadError::Unavailable("its namespace is not there".to_owned()))?;
        watch.synced().await?;
        let front = watch.pods.get(FRONT).ok_or_else(|| WorkloadError::Unavailable("its front pod is not there".to_owned()))?;
        let supervisor = image_of(&front, FRONT, false).unwrap_or_default().to_owned();
        let node = front["spec"]["nodeName"].as_str().unwrap_or("not chosen yet").to_owned();
        let user = self.session_user();
        let count = wanted.len().saturating_add(usize::try_from(self.session_containers_max()).unwrap_or(usize::MAX));
        let (_, each) = shares(&self.session_resources(), count);
        let share = Share { memory_mib: each.memory_mib, cpu_millicores: each.cpu_millicores };
        let namespace = self.settings.session_namespace(id);
        // A slot is kept while it runs the wanted runtime, the front's supervisor, as the session's user, on a port
        // none of its runs takes; its share is what it was made with, since a pod's cannot change.
        let kept = |pod: &Value, slot: &&SlotWanted<'_>| {
            ended(pod, SLOT).is_none()
                && image_of(pod, SLOT, false) == images.get(&slot.name).map(String::as_str)
                && image_of(pod, "supervisor", true) == Some(supervisor.as_str())
                && pod["spec"]["securityContext"]["runAsUser"].as_u64() == Some(u64::from(user.0))
                && slot_port(pod).is_some_and(|port| !slot.ports.contains(&port))
        };
        let slot_pods = watch.pods.all().into_iter().filter(|pod| pod["metadata"]["labels"][ROLE_LABEL] == SLOT_ROLE);
        let mut going = BTreeSet::new();
        for pod in slot_pods {
            let name = pods::name_of(&pod).to_owned();
            if !wanted.iter().any(|slot| slot.name == name && kept(&pod, slot)) {
                going.insert(name);
            }
        }
        for name in &going {
            let deleting = watch.pods.get(name).is_some_and(|pod| pod["metadata"]["deletionTimestamp"].is_string());
            if deleting {
                continue;
            }
            if let Err(error) = self.cluster.delete(&Resource::pods(), Some(&namespace), name, None).await {
                let error = unavailable(error);
                match wanted.iter().any(|slot| slot.name == *name) {
                    true => drop(made.insert(name.clone(), SlotMade::Failed(error))),
                    // A slot nobody wants any more is deleted at the next look.
                    false => tracing::warn!(session = %id, slot = %name, why = error.why(), "a session's slot pod is not deleted yet"),
                }
            }
        }
        let settings = self.session_settings();
        let names = self.settings.pull_secrets(true, true);
        let place = SessionPlace {
            settings: &self.settings,
            machine: &self.machine,
            session_id: id,
            user,
            pull_secrets: &names,
            storage_class: settings.storage_class.as_deref(),
            size: settings.size.as_deref(),
        };
        // Before an app slot is made, and before a run is given where the engine is.
        self.serve_containers(id, &place, wanted.len()).await?;
        for slot in wanted {
            if made.contains_key(&slot.name) {
                continue;
            }
            let pending = |what: &str| SlotMade::Pending(format!("{} {what}", slot_said(&slot.name)));
            match watch.pods.get(&slot.name) {
                Some(_) if going.contains(&slot.name) => drop(made.insert(slot.name.clone(), pending("is being replaced"))),
                Some(pod) if cannot_start(&pod).is_some() => {
                    let why = cannot_start(&pod).unwrap_or_default();
                    let said = format!("{} cannot start: {why}", slot_said(&slot.name));
                    made.insert(slot.name.clone(), SlotMade::Failed(WorkloadError::Unavailable(said)));
                }
                Some(pod) => match (address_of(&pod), slot_port(&pod), variable(&pod, SLOT, telo_sessions::slot::supervisor_config::TOKEN_VARIABLE)) {
                    (Some(address), Some(port), Some(token)) => {
                        let at = SlotAt { address: SocketAddr::new(address, port), token: token.to_owned() };
                        made.insert(slot.name.clone(), SlotMade::At(at));
                    }
                    _ => match pods::unschedulable(&pod) {
                        Some(why) => {
                            let asked = share_of(&pod, SLOT).unwrap_or(share);
                            // Every app of the session waits for it: said where an operator looks, not at the
                            // substrate's level for a step that is merely not done yet.
                            tracing::warn!(
                                session = %id,
                                slot = %slot.name,
                                node = %node,
                                memory_mib = asked.memory_mib,
                                cpu_millicores = asked.cpu_millicores,
                                why = %why,
                                "a session's slot pod cannot be placed on the node of the session's storage"
                            );
                            let said = format!(
                                "{} cannot be placed on node {node}, where the session's storage is: {why} It asks {} MiB and {} millicores.",
                                slot_said(&slot.name),
                                asked.memory_mib,
                                asked.cpu_millicores
                            );
                            made.insert(slot.name.clone(), SlotMade::Failed(WorkloadError::Unavailable(said)));
                        }
                        None => drop(made.insert(slot.name.clone(), pending("is not placed yet"))),
                    },
                },
                None => {
                    let Some(port) = SLOT_PORTS.clone().find(|port| !slot.ports.contains(port)) else {
                        let why = "no port is left for a slot's listener".to_owned();
                        made.insert(slot.name.clone(), SlotMade::Failed(WorkloadError::Refused(why)));
                        continue;
                    };
                    let token = crate::random::random_hex::<16>().map_err(|refusal| WorkloadError::Unavailable(refusal.message))?;
                    let pod = slot_pod(
                        &place,
                        &SlotPod { name: &slot.name, runtime_image: &images[&slot.name], supervisor_image: &supervisor, port, token: &token, share },
                    );
                    let answer = match self.cluster.create(&Resource::pods(), Some(&namespace), &pod).await {
                        Ok(_) => pending("is made"),
                        Err(error) if error.is_conflict() => pending("is made"),
                        Err(error) => SlotMade::Failed(unavailable(error)),
                    };
                    made.insert(slot.name.clone(), answer);
                }
            }
        }
        // Registered at the relay before the front is sent where any slot is.
        self.admit_session_slots(id);
        Ok(made)
    }

    /// Reads the machine's `sessions` settings again where the configuration file changed.
    pub(super) async fn reread_session_settings(&self) {
        let config = crate::config::Config::clone(&self.config);
        let Ok(Some(read)) = crate::files::blocking(move || Ok(config.sessions_now())).await else { return };
        match read {
            Ok(settings) => {
                if *self.session_settings.borrow() != settings {
                    tracing::info!("the agent's sessions settings changed");
                    *self.session_settings.borrow_mut() = settings;
                    self.changed();
                }
            }
            Err(refusal) => tracing::error!(why = %refusal, "the agent's configuration changed, and does not read"),
        }
    }

    /// Capabilities `sessions`, `shares` and `desktopHost`.
    pub(super) fn session_capabilities(&self) -> [(String, Capability); 3] {
        let base = self.base_domain();
        let wildcard = base.as_deref().map(|base| format!("*.{base}"));
        let tls_covers = match (&self.settings.routing.ingress_tls_secret, &wildcard) {
            (Some(_), Some(wildcard)) => Some(self.copied_tls_covers(wildcard)),
            _ => None,
        };
        let environment_routes = wildcard.as_deref().is_some_and(|wildcard| self.environment_routes(wildcard));
        let judge = |hosts: &str, code: &str, loopback: bool| {
            let judged = self.routes_session_hosts().and_then(|()| {
                let base = base.as_deref().ok_or_else(|| format!("This target has no base domain, which {hosts} are made under."))?;
                if loopback && (base == "localhost" || base.ends_with(".localhost")) {
                    return Err(format!("{base} is answered on a machine's loopback alone: a share needs a public address."));
                }
                let pins = self.pins_authority.get();
                let listeners = self.gateway_listeners.borrow();
                let judged = Judged { pins, tls_covers, environment_routes, gateway_listeners: listeners.as_ref() };
                wildcard_route(&self.settings, &self.layer, base, &judged)
            });
            match judged {
                Ok(message) => Capability { status: CapabilityStatus::Available, code: None, message },
                Err(message) => Capability { status: CapabilityStatus::Unavailable, code: Some(code.to_owned()), message },
            }
        };
        [
            ("sessions".to_owned(), judge("session hosts", "sessions_unavailable", false)),
            (telo_agent_protocol::SHARES_FEATURE.to_owned(), judge("share hosts", "shares_unavailable", true)),
            ("desktopHost".to_owned(), no_desktop_host()),
        ]
    }

    /// Whether session and share hosts reach a router in this cluster, or why not.
    fn routes_session_hosts(&self) -> Result<(), String> {
        self.router.program().map(drop).ok_or_else(|| NO_SESSION_ROUTES.to_owned())
    }

    /// Whether the copy of `routing.ingressTlsSecret` holds a certificate for `host`.
    fn copied_tls_covers(&self, host: &str) -> bool {
        let copied = self.copied_into_applications();
        let Some(secret) = copied.iter().find(|copied| copied.name == EDGE_TLS_SECRET) else { return false };
        let Some(encoded) = secret.data["tls.crt"].as_str() else { return false };
        let Ok(pem) = STANDARD.decode(encoded) else { return false };
        crate::machine::caddy::certificates::covers(&pem, host)
    }
}

/// What the session hosts' route is judged by, beside the settings and the layer.
pub struct Judged<'a> {
    /// Whether the control plane's clients pin an authority of its own, which a cluster's issuer does not issue from.
    pub pins: bool,
    /// Whether `routing.ingressTlsSecret`'s certificate covers `*.<base>`, where that Secret is named.
    pub tls_covers: Option<bool>,
    /// Whether an environment of the target routes `*.<base>` itself.
    pub environment_routes: bool,
    /// The Gateway's listeners as last read, on a Gateway.
    pub gateway_listeners: Option<&'a Result<Vec<Listener>, String>>,
}

/// Whether the routing layer routes `*.<base>` to the session router without a certificate per host, and how; or
/// what to set in the chart's values.
pub fn wildcard_route(settings: &Settings, layer: &Layer, base: &str, judged: &Judged<'_>) -> Result<String, String> {
    let Judged { pins, tls_covers, environment_routes, gateway_listeners } = *judged;
    let certificates = &settings.certificates;
    match layer {
        Layer::None => Err("routing.mode is none: nothing routes this cluster's hosts. Set routing.mode in the telo-agent chart's values.".to_owned()),
        _ if environment_routes => Err(format!(
            "An environment of this target routes *.{base} itself, so no session host below {base} reaches a session. Give that environment another host."
        )),
        Layer::Gateway { name, namespace, .. } => match gateway_listeners {
            Some(Ok(listeners)) if serves_tls_below(listeners, base) => {
                Ok(format!("certificates held outside Telo (Gateway {namespace}/{name})"))
            }
            Some(Ok(_)) => Err(format!(
                "Gateway {namespace}/{name} has no HTTPS listener for *.{base}, so a session host would be answered without TLS. Give it one whose hostname is *.{base} or none, holding a certificate for *.{base}. The Gateway the telo-agent chart makes (gateway.create) listens on HTTP alone: make the Gateway yourself and name it with gateway.name and gateway.namespace."
            )),
            Some(Err(why)) => Err(format!("{why}, so whether it answers *.{base} over TLS is not known.")),
            None => Err(format!("Gateway {namespace}/{name} has not been read yet.")),
        },
        Layer::Ingress { .. } if certificates.external => match (&settings.routing.ingress_tls_secret, tls_covers) {
            (Some(secret), Some(false)) => Err(format!(
                "routing.ingressTlsSecret {secret} holds no certificate for *.{base}. Put a wildcard certificate for *.{base} in it, or set certificates.dns01Issuer in the telo-agent chart's values."
            )),
            _ => Ok("certificates held outside Telo".to_owned()),
        },
        Layer::Ingress { .. } if is_publicly_certifiable(base) => match &certificates.dns01_issuer {
            Some(_) => Ok(format!("wildcard *.{base}")),
            None => Err(format!(
                "{base} gets certificates per host (HTTP-01). Give *.{base} a wildcard certificate: set certificates.dns01Issuer in the telo-agent chart's values, or certificates.external with routing.ingressTlsSecret naming a Secret that holds one."
            )),
        },
        Layer::Ingress { .. } => match &certificates.internal_issuer {
            Some(_) if pins => Err(format!(
                "The control plane's address is verified by an authority its clients pin, which certificates.internalIssuer does not issue from, so they would not verify session hosts below {base}. Set certificates.external with routing.ingressTlsSecret naming a Secret that holds a certificate for *.{base}."
            )),
            Some(_) => Ok(format!("this cluster's issuer certificates.internalIssuer for {base}")),
            None => Err(format!(
                "No public authority vouches for {base}, and certificates.internalIssuer names no issuer. Set certificates.internalIssuer in the telo-agent chart's values, or certificates.external with routing.ingressTlsSecret."
            )),
        },
    }
}

impl SessionWorkloads for ClusterSessions {
    fn start<'a>(&'a self, spec: &'a WorkloadSpec<'a>) -> Done<'a, FrontAt> {
        Box::pin(async move { self.driver()?.start_session(spec).await })
    }

    fn seen<'a>(&'a self, session_id: &'a str) -> Done<'a, WorkloadSeen> {
        Box::pin(async move { self.driver()?.seen_session(session_id).await })
    }

    fn stop<'a>(&'a self, session_id: &'a str) -> Done<'a, ()> {
        Box::pin(async move { self.driver()?.stop_session(session_id).await })
    }

    fn remove<'a>(&'a self, session_id: &'a str) -> Done<'a, ()> {
        Box::pin(async move { self.driver()?.remove_session(session_id).await })
    }

    fn app_command<'a>(&'a self, _session: &'a Session, runtime: &'a Runtime) -> Done<'a, Vec<String>> {
        Box::pin(async move {
            let driver = self.driver()?;
            driver.runtime_image(runtime).ok_or_else(|| WorkloadError::Refused("its runtime is had in no form this target runs".to_owned()))?;
            Ok(vec!["telo".to_owned()])
        })
    }

    fn host_values(&self, session_id: &str, app: &SessionApp) -> Vec<(String, String)> {
        let mut values = vec![
            ("TELO_CACHE_DIR".to_owned(), format!("{SESSION_STATE_AT}/cache")),
            ("TELO_HOST_STATE_DIR".to_owned(), format!("{SESSION_STATE_AT}/apps/{}", app.name)),
        ];
        // Each slot is a pod of its own: a declared port is its own number there.
        values.extend(app.ports.iter().map(|port| (port.env.clone(), port.port.to_string())));
        // Its session's container engine, only while it is served.
        if let Ok(driver) = self.driver() {
            values.extend(driver.container_values(session_id));
        }
        values
    }

    fn agent_values(&self, _session_id: &str, agent: &SessionAgent) -> Vec<(String, String)> {
        vec![
            ("TELO_CACHE_DIR".to_owned(), format!("{SESSION_STATE_AT}/cache")),
            ("TELO_HOST_STATE_DIR".to_owned(), format!("{SESSION_STATE_AT}/agent")),
            (agent.port_env.clone(), agent.port.to_string()),
        ]
    }

    fn inspect_ports(&self) -> RangeInclusive<u16> {
        INSPECT_PORTS
    }

    fn slots<'a>(
        &'a self,
        _session: &'a Session,
        session_id: &'a str,
        wanted: &'a [SlotWanted<'a>],
    ) -> Done<'a, Option<BTreeMap<String, SlotMade>>> {
        Box::pin(async move { self.driver()?.session_slots(session_id, wanted).await.map(Some) })
    }
}

