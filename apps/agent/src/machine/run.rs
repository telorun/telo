//! What the machine did of one environment: the record a restarted agent goes on from. It is written before
//! what it says is done, so a kill leaves at most something the record knows of. No Node twin.

use std::collections::BTreeMap;
use std::net::{Ipv4Addr, SocketAddr, SocketAddrV4};
use std::time::Duration;

use aws_lc_rs::digest::{digest, SHA256};
use serde::{Deserialize, Serialize};
use telo_agent_protocol::{
    ApplicationPort, Deployment, InstanceExit, ObservedDeployment, PresentEnvironment, Runtime, VolumeAccess,
};

use super::edge::{EdgeRoute, Upstreams};
use super::health::Asked;
use super::packet_filter::Service;
use super::ports::LOOPBACK;
use super::subnets::Subnet;
use crate::bounds::{HEALTH_PORT, ROUTE_HOLD};

/// A deployment, and since when it is what it is.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Version {
    pub deployment: Deployment,
    /// Milliseconds since the epoch.
    pub since: i64,
}

/// A desktop app: its root declares a `Telo.DesktopHost` need. It runs one instance, stopped before the next
/// starts, and the port its windows show is the desktop host's own.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Desktop {
    /// The root's port the need names (`suppliedBy: host`): never routed, and given no number.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub port: Option<String>,
}

/// What a contract's needs report says of a desktop app: its root's `Telo.DesktopHost` need, and the port that
/// names; `None` for an app that opens no windows.
pub fn desktop(report: &serde_json::Map<String, serde_json::Value>) -> Option<Desktop> {
    let needs = report.get("needs")?.as_array()?;
    let desktop = |need: &&serde_json::Value| {
        need.pointer("/type/module").and_then(|of| of.as_str()) == Some("Telo")
            && need.pointer("/type/name").and_then(|of| of.as_str()) == Some("DesktopHost")
    };
    let need = needs.iter().find(desktop)?;
    let port = need.pointer("/parameters/port").and_then(|port| port.as_str()).map(str::to_owned);
    Some(Desktop { port })
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstanceRun {
    /// Random; its label as well.
    pub id: String,
    pub deployment_id: String,
    /// Its address in the environment's range.
    pub slot: u8,
    pub run: u64,
    pub started_at: Option<i64>,
    /// When it last became healthy; `None` before the first time.
    pub ready_at: Option<i64>,
    pub last_exit: Option<InstanceExit>,
    /// It takes no new connection any more.
    pub leaves: bool,
    /// Since when none was: it ends once it is drained.
    pub draining: Option<i64>,
    /// Ends by itself in a row, and when it is started again after the last.
    pub ends: u32,
    pub restart_at: Option<i64>,
    /// The uid it is made as, chosen before it exists and let go of once it does, so a kill repeats the choice.
    #[serde(default)]
    pub user: Option<u32>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Run {
    pub subnet: Option<Subnet>,
    /// The port each routed port is asked at, for the life of its name: what is told of it stays the same where
    /// another version has it at another.
    pub service_ports: BTreeMap<String, u16>,
    pub serving: Option<Version>,
    /// What is being made to serve.
    pub rolling: Option<Version>,
    /// What was made to serve last, or is, and how that went.
    pub last: Option<ObservedDeployment>,
    pub instances: Vec<InstanceRun>,
    /// Versions of which instances are still there, to be gone.
    pub leaving: Vec<Version>,
    /// How many instances there is room for.
    pub admitted: u32,
    /// Since when none of its instances listens, where none does: from the end of the last that did, or from
    /// just before it is stopped, until its address has led to one that listens for the edge's retry window.
    /// Requests for it are held meanwhile, for its hold at most.
    pub unanswered_since: Option<i64>,
    /// What its routes last put in force were ([`fingerprint`]): believed by a restarted agent until it put a
    /// table in force itself.
    pub routed: Option<String>,
    /// Since when its requests are held for a final round of a volume it receives: from when its item named one
    /// until its address has led to an instance that listens for the edge's retry window, whatever its item says
    /// meanwhile.
    pub receiving: Option<i64>,
    /// The volumes being given whole to the environment's user, in the record before the first is touched: one a
    /// kill left half given is given again, whoever it looks to belong to.
    pub reowning: Vec<String>,
    /// On a machine whose workloads share its loopback, the ports each version's instance in a slot listens on
    /// (by [`ports_key`]), for as long as an instance of that version has that slot: given by the machine's one
    /// allocator, and given up for others when another program holds one.
    pub ports: BTreeMap<String, InstancePorts>,
    /// The deployment of a desktop app whose instance ended by itself with status 0 (its user closed it): nothing
    /// of it is started again, and it is reported `finished`, until another deployment is wanted.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub finished: Option<String>,
    /// Of each version that is a desktop app, what its contract's needs report says of that, by deployment id:
    /// known once its closure is had, before any instance of it is made.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub desktops: BTreeMap<String, Desktop>,
}

/// The loopback ports of one version's instance in one slot.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct InstancePorts {
    pub health: u16,
    /// By the name of each port the version declares.
    pub ports: BTreeMap<String, u16>,
}

/// What [`Run::ports`] keeps one version's slot under.
pub fn ports_key(deployment_id: &str, slot: u8) -> String {
    format!("{deployment_id}/{slot}")
}

/// Where a route leads: to the service address, or, where the machine has none, to the instances themselves, of
/// which `up` says whether one runs and answers for its health.
#[derive(Clone, Copy)]
pub enum Leads<'a> {
    Service,
    Instances(&'a dyn Fn(&str) -> bool),
}

/// When a request held reached an instance `window` ago: what lets go of it.
pub fn released(reached: Option<i64>, window: Duration) -> Option<i64> {
    let window = i64::try_from(window.as_millis()).unwrap_or(i64::MAX);
    reached.map(|reached| reached.saturating_add(window))
}

/// Whether a deployment's instances write alone: one at a time, always at the same address.
pub fn alone(deployment: &Deployment) -> bool {
    deployment.mounts.iter().any(|mount| mount.access == VolumeAccess::SingleWriter)
}

/// How many instances a deployment is wanted in.
pub fn replicas(environment: &PresentEnvironment, deployment: &Deployment) -> u32 {
    match alone(deployment) {
        true => 1,
        false => environment.replicas,
    }
}

/// What a list of routes is, to tell whether it is the one in force.
pub fn fingerprint(routes: &[EdgeRoute]) -> String {
    let made = digest(&SHA256, format!("{routes:?}").as_bytes());
    made.as_ref().iter().map(|byte| format!("{byte:02x}")).collect()
}

/// Where an instance answers for its health: a port its application has not itself.
pub fn health_port(ports: &[ApplicationPort]) -> u16 {
    (HEALTH_PORT..u16::MAX).find(|port| ports.iter().all(|of| of.port != *port)).unwrap_or(HEALTH_PORT)
}

/// The first telo version whose root kernel reads `TELO_HOST_HEALTH_LISTEN` as a host-less `:<port>`.
pub const HOST_LESS_HEALTH_LISTEN_FROM: (u64, u64, u64) = (0, 144, 0);

/// The `TELO_HOST_HEALTH_LISTEN` of an instance listening on every address of its pod: `:<port>` for a runtime
/// that reads it (a `+unreleased` build always does), `0.0.0.0:<port>` for an older one (or one whose version is not
/// `major.minor.patch`).
pub fn pod_health_listen(runtime: &Runtime, port: u16) -> String {
    let mut parts = runtime.telo.split(|c: char| !c.is_ascii_digit()).map(|part| part.parse::<u64>());
    let version = match (parts.next(), parts.next(), parts.next()) {
        (Some(Ok(major)), Some(Ok(minor)), Some(Ok(patch))) => Some((major, minor, patch)),
        _ => None,
    };
    // A runtime that is this tree's own build is the newest there is, whatever the version it reports.
    let unreleased = runtime.telo.ends_with("+unreleased");
    match version {
        Some(version) if unreleased || version >= HOST_LESS_HEALTH_LISTEN_FROM => format!(":{port}"),
        _ => format!("0.0.0.0:{port}"),
    }
}

pub fn port_of(deployment: &Deployment, name: &str) -> Option<u16> {
    deployment.ports.iter().find(|port| port.name == name).map(|port| port.port)
}

/// What is asked of an instance to know whether it is healthy.
pub fn asked(deployment: &Deployment, address: Ipv4Addr) -> Asked {
    let main = deployment.main_port.as_ref().and_then(|name| port_of(deployment, name));
    Asked {
        ready: SocketAddr::new(address.into(), health_port(&deployment.ports)),
        main: main.map(|port| SocketAddr::new(address.into(), port)),
    }
}

impl Run {
    /// Notes whether a version is a desktop app, and forgets what is noted of versions there are no more.
    pub fn note_desktop(&mut self, deployment_id: &str, desktop: Option<Desktop>) {
        match desktop {
            Some(desktop) => drop(self.desktops.insert(deployment_id.to_owned(), desktop)),
            None => drop(self.desktops.remove(deployment_id)),
        }
        let there: std::collections::BTreeSet<String> =
            self.wanted().chain(&self.leaving).map(|version| version.deployment.id.clone()).collect();
        self.desktops.retain(|id, _| there.contains(id));
    }

    /// Whether a version is a desktop app.
    pub fn desktop(&self, version: &Version) -> Option<&Desktop> {
        self.desktops.get(&version.deployment.id)
    }

    /// Whether a version's instances run one at a time, always in slot 0: one writes alone, or it is a desktop app.
    pub fn alone(&self, version: &Version) -> bool {
        alone(&version.deployment) || self.desktop(version).is_some()
    }

    /// How many instances a version is wanted in.
    pub fn replicas(&self, version: &Version, environment: &PresentEnvironment) -> u32 {
        if self.alone(version) { 1 } else { environment.replicas }
    }

    /// Whether `port` is the one a version's windows show.
    pub fn shows(&self, version: &Version, port: &str) -> bool {
        self.desktop(version).and_then(|desktop| desktop.port.as_deref()) == Some(port)
    }

    /// The versions something may run of.
    pub fn version(&self, deployment_id: &str) -> Option<&Version> {
        let running = [&self.serving, &self.rolling].into_iter().flatten();
        running.chain(&self.leaving).find(|version| version.deployment.id == deployment_id)
    }

    /// The version being made to serve is given up: what is there of it is to be gone.
    pub fn give_up(&mut self) {
        self.leaving.extend(self.rolling.take());
    }

    /// The version being made to serve serves, and the one before it is to be gone.
    pub fn switch(&mut self, at: i64) {
        self.leaving.extend(self.serving.take());
        self.serving = self.rolling.take().map(|version| Version { since: at, ..version });
        let serving = self.serving.as_ref().map(|version| version.deployment.id.clone());
        for instance in &mut self.instances {
            if Some(&instance.deployment_id) != serving.as_ref() {
                instance.leaves = true;
            }
        }
    }

    pub fn instance(&mut self, id: &str) -> Option<&mut InstanceRun> {
        self.instances.iter_mut().find(|instance| instance.id == id)
    }

    /// A slot no instance has, of `slots`.
    pub fn free_slot(&self, slots: Option<u8>) -> Option<u8> {
        (0..slots?).find(|slot| self.instances.iter().all(|instance| instance.slot != *slot))
    }

    /// Where an instance of `version` in `slot` takes `port`: its address in the range, or its own loopback port.
    fn endpoint(&self, version: &Version, slot: u8, port: &str) -> Option<SocketAddrV4> {
        match self.subnet {
            Some(subnet) => Some(SocketAddrV4::new(subnet.slot(slot)?, port_of(&version.deployment, port)?)),
            None => {
                let ports = self.ports.get(&ports_key(&version.deployment.id, slot))?;
                Some(SocketAddrV4::new(LOOPBACK, *ports.ports.get(port)?))
            }
        }
    }

    /// What is asked of an instance to know whether it is healthy, at its address or its loopback ports.
    pub fn asked(&self, deployment: &Deployment, slot: u8) -> Option<Asked> {
        match self.subnet {
            Some(subnet) => Some(asked(deployment, subnet.slot(slot)?)),
            None => {
                let ports = self.ports.get(&ports_key(&deployment.id, slot))?;
                let main = deployment.main_port.as_ref().and_then(|name| ports.ports.get(name));
                Some(Asked {
                    ready: SocketAddr::new(LOOPBACK.into(), ports.health),
                    main: main.map(|port| SocketAddr::new(LOOPBACK.into(), *port)),
                })
            }
        }
    }

    /// Gives up the loopback ports of slots no instance of their version has any more; those given up, by holder.
    pub fn prune_ports(&mut self) -> Vec<String> {
        let held: std::collections::BTreeSet<String> =
            self.instances.iter().map(|instance| ports_key(&instance.deployment_id, instance.slot)).collect();
        let gone: Vec<String> = self.ports.keys().filter(|key| !held.contains(*key)).cloned().collect();
        for key in &gone {
            self.ports.remove(key);
        }
        gone
    }

    /// The versions whose instances answer: what serves, and what is made to once an instance of it is ready.
    fn answering(&self) -> impl Iterator<Item = &Version> {
        let ready = |version: &&Version| {
            let of =
                |instance: &InstanceRun| instance.deployment_id == version.deployment.id && instance.ready_at.is_some();
            self.instances.iter().any(of)
        };
        self.serving.iter().chain(self.rolling.iter().filter(ready))
    }

    /// Whether an instance of a deployment became healthy.
    pub fn ready(&self, deployment_id: &str) -> bool {
        self.instances.iter().any(|instance| instance.deployment_id == deployment_id && instance.ready_at.is_some())
    }

    /// What serves and what is made to, ready or not.
    fn wanted(&self) -> impl Iterator<Item = &Version> {
        self.serving.iter().chain(self.rolling.iter())
    }

    /// Whether an instance takes requests: healthy since it was started last, and staying.
    fn listens(&self, instance: &InstanceRun) -> bool {
        instance.ready_at.is_some()
            && !instance.leaves
            && instance.restart_at.is_none()
            && instance.started_at <= instance.ready_at
            && self.answering().any(|version| version.deployment.id == instance.deployment_id)
    }

    /// When a request held for it since `since` first reaches an instance: once every routed port's address leads,
    /// in force, to an instance that listens and became healthy at `since` or later — for each port the soonest
    /// such instance, at the later of when its endpoint was led to (`led_since`, by service port and endpoint) and
    /// when it became healthy. `None` while a port leads to none.
    pub fn reached(&self, since: i64, led_since: impl Fn(u16, SocketAddrV4) -> Option<i64>) -> Option<i64> {
        let served = |name: &str| {
            !self.window_port(name) && self.answering().any(|version| port_of(&version.deployment, name).is_some())
        };
        let mut reached = None;
        for (name, port) in self.service_ports.iter().filter(|(name, _)| served(name)) {
            let soonest = self.instances.iter().filter(|instance| self.listens(instance)).filter_map(|instance| {
                let ready_at = instance.ready_at.filter(|ready_at| *ready_at >= since)?;
                let version = self.answering().find(|version| version.deployment.id == instance.deployment_id)?;
                let endpoint = self.endpoint(version, instance.slot, name)?;
                Some(led_since(*port, endpoint)?.max(ready_at))
            });
            let soonest = soonest.min()?;
            reached = Some(reached.map_or(soonest, |reached: i64| reached.max(soonest)));
        }
        reached
    }

    /// Notes that none of its instances listens since `at`, where none does and it served, or that a request held
    /// since then reached one `window` ago at `now` (`reached`, [`Self::reached`] of `unanswered_since`), or that
    /// one listens and its `hold` passed; whether that is another than before.
    pub fn note_unanswered(
        &mut self,
        at: i64,
        now: i64,
        reached: Option<i64>,
        window: Duration,
        hold: Duration,
    ) -> bool {
        let hold = i64::try_from(hold.as_millis()).unwrap_or(i64::MAX);
        let listens = self.instances.iter().any(|instance| self.listens(instance));
        let since = match self.unanswered_since {
            Some(_) if released(reached, window).is_some_and(|released| released <= now) => None,
            Some(since) if listens && since.saturating_add(hold) <= now => None,
            Some(since) => Some(since),
            None if self.serving.is_some() && !listens => Some(at),
            None => None,
        };
        let other = since != self.unanswered_since;
        self.unanswered_since = since;
        other
    }

    /// Until when requests for it may be held, in milliseconds since the epoch, where they may be at `now`: none of
    /// its instances listened since `unanswered_since`, or its address led to one less than `window` ago
    /// (`reached`, [`Self::reached`] of `unanswered_since`), and its hold has not passed since. One that is
    /// suspended, or never served, holds none.
    pub fn holding_until(
        &self,
        environment: &PresentEnvironment,
        now: i64,
        reached: Option<i64>,
        window: Duration,
    ) -> Option<i64> {
        if environment.suspended || self.finished.is_some() || self.serving.is_none() || self.service_ports.is_empty() {
            return None;
        }
        let since = self.unanswered_since?;
        let hold = i64::try_from(self.hold(environment).as_millis()).unwrap_or(i64::MAX);
        let until = since.saturating_add(hold);
        let until = released(reached, window).map_or(until, |released| released.min(until));
        Some(until).filter(|until| *until > now)
    }

    /// Notes that its requests are held for a final round from `now`, where `named` (its item names one to receive)
    /// and no instance was reached, or that a request held for it reached one `window` ago (`reached`,
    /// [`Self::reached`] since 0); whether that is another than before.
    pub fn note_receiving(&mut self, named: bool, now: i64, reached: Option<i64>, window: Duration) -> bool {
        let released = released(reached, window).is_some_and(|released| released <= now);
        let receiving = match self.receiving {
            Some(_) if released => None,
            Some(since) => Some(since),
            None if named && !released => Some(now),
            None => None,
        };
        let other = receiving != self.receiving;
        self.receiving = receiving;
        other
    }

    /// Whether requests for it are held at `now` for a final round it receives: its item names one (`named`), or
    /// named one since [`Self::receiving`], and its address did not lead to an instance `window` ago (`reached`,
    /// [`Self::reached`] since 0). One that is suspended holds none.
    pub fn holding_received(
        &self,
        environment: &PresentEnvironment,
        named: bool,
        now: i64,
        reached: Option<i64>,
        window: Duration,
    ) -> bool {
        let waiting = named || self.receiving.is_some();
        !environment.suspended && waiting && released(reached, window).is_none_or(|released| released > now)
    }

    /// How long a request waits for an instance that takes it.
    pub fn hold(&self, environment: &PresentEnvironment) -> Duration {
        match self.wanted().next() {
            Some(version) if self.alone(version) => Duration::from_secs(environment.hold_seconds),
            _ => ROUTE_HOLD,
        }
    }

    /// Gives each routed port that has none the one it is asked at; whether there was any.
    pub fn name_ports(&mut self, environment: &PresentEnvironment) -> bool {
        let mut named = false;
        for route in &environment.routes {
            if self.service_ports.contains_key(&route.port) || self.window_port(&route.port) {
                continue;
            }
            let Some(port) = self.wanted().find_map(|of| port_of(&of.deployment, &route.port)) else { continue };
            let free = |port: &u16| !self.service_ports.values().any(|taken| taken == port);
            let Some(port) = (port..=u16::MAX).chain(1..port).find(free) else { continue };
            self.service_ports.insert(route.port.clone(), port);
            named = true;
        }
        named
    }

    /// The environment's one address, and where each port of it leads: `None` before anything is asked there.
    /// `up` is whether an instance runs and answers for its health.
    pub fn service(&self, environment: &PresentEnvironment, up: impl Fn(&str) -> bool) -> Option<Service> {
        let subnet = self.subnet.filter(|_| !self.service_ports.is_empty())?;
        let ports = self.service_ports.iter().map(|(name, port)| {
            let endpoints = if environment.suspended { Vec::new() } else { self.endpoints(name, &up) };
            (*port, endpoints)
        });
        Some(Service { address: subnet.service(), ports: ports.collect() })
    }

    /// Those that are ready and stay, or slot 0 of a version that writes alone. One that ended leaves at once where
    /// another is left, and comes back once it is healthy; the last of all stays, and is reached as soon as it
    /// listens again.
    fn endpoints(&self, port: &str, up: &dyn Fn(&str) -> bool) -> Vec<SocketAddrV4> {
        let at = |version: &Version, slot: u8| self.endpoint(version, slot, port);
        // Whoever writes alone is there, whether or not it listens yet: what serves, else what is made to, so that a
        // request held for a first version reaches it as soon as it listens.
        let first = self.answering().next().or_else(|| self.wanted().next());
        if let Some(version) = first.filter(|version| self.alone(version)) {
            return at(version, 0).into_iter().collect();
        }
        let stays = self.instances.iter().filter(|instance| instance.ready_at.is_some() && !instance.leaves);
        let stays = stays.filter_map(|instance| {
            let mut versions = self.answering();
            let version = versions.find(|version| version.deployment.id == instance.deployment_id)?;
            let answers = instance.restart_at.is_none() && instance.started_at <= instance.ready_at && up(&instance.id);
            Some((at(version, instance.slot)?, answers))
        });
        let mut stays: Vec<_> = stays.collect();
        stays.sort_unstable();
        let any = stays.iter().any(|(_, answers)| *answers);
        stays.into_iter().filter(|(_, answers)| *answers || !any).map(|(endpoint, _)| endpoint).collect()
    }

    /// Where a route to a port leads, which no rollout changes: the service address from the first load of a
    /// version that has the port, whether or not anything answers there yet. Where the machine has no service
    /// address, the endpoints that take requests, or, while none does, every instance of the first version that
    /// has the port, so that a request held for it reaches one as soon as it listens.
    fn upstreams(&self, environment: &PresentEnvironment, port: &str, leads: Leads<'_>) -> Upstreams {
        if environment.suspended || self.finished.is_some() {
            return Upstreams::Suspended;
        }
        let has = |version: &Version| port_of(&version.deployment, port).is_some();
        if let Leads::Instances(up) = leads {
            let Some(first) = self.wanted().find(|version| has(version)) else { return Upstreams::None };
            let mut endpoints = self.endpoints(port, up);
            if endpoints.is_empty() {
                let of_first = self.instances.iter().filter(|instance| instance.deployment_id == first.deployment.id);
                endpoints = of_first.filter_map(|instance| self.endpoint(first, instance.slot, port)).collect();
                endpoints.sort_unstable();
            }
            let endpoints = endpoints.into_iter().map(SocketAddr::V4).collect();
            return Upstreams::Instances { endpoints, hold: self.hold(environment) };
        }
        let (Some(subnet), Some(asked)) = (self.subnet, self.service_ports.get(port)) else { return Upstreams::None };
        if !self.wanted().any(has) {
            return Upstreams::None;
        }
        Upstreams::Service { address: SocketAddr::new(subnet.service().into(), *asked), hold: self.hold(environment) }
    }

    /// Whether `port` is the one a desktop app's windows show, which nothing routes.
    pub fn window_port(&self, port: &str) -> bool {
        self.wanted().any(|version| self.shows(version, port))
    }

    /// Its routes but those to a desktop app's window port.
    pub fn routes(&self, environment: &PresentEnvironment, leads: Leads<'_>) -> Vec<EdgeRoute> {
        let routed = environment.routes.iter().filter(|route| !self.window_port(&route.port));
        let routes = routed.map(|route| EdgeRoute {
            environment_id: environment.environment_id.clone(),
            need: route.need.clone(),
            port: route.port.clone(),
            at: route.at.clone(),
            r#use: route.r#use.clone(),
            certificate: route.certificate.clone(),
            upstreams: self.upstreams(environment, &route.port, leads),
            forwarded_from: route.forwarded_from.clone(),
            certificate_attempt: route.certificate_attempt,
        });
        routes.collect()
    }
}

#[cfg(test)]
mod tests {
    use telo_agent_protocol::{
        ClosurePlatform, ClosureReference, DeployedApplication, EnvironmentNames, HostValues, ImageArtifact,
        PortProtocol, Resources, Runtime, RuntimeArtifact, Timeouts, Trigger, VolumeMount,
    };

    use super::*;

    const CLOSURE: &str = "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const HOLD: i64 = 45_000;

    #[test]
    fn a_pod_listens_host_less_only_for_a_runtime_that_reads_it() {
        let runtime = |telo: &str| Runtime { telo: telo.into(), kernel: "node".into(), artifacts: Vec::new() };
        assert_eq!(pod_health_listen(&runtime("0.143.1"), 9180), "0.0.0.0:9180");
        assert_eq!(pod_health_listen(&runtime("0.144.0"), 9180), ":9180");
        assert_eq!(pod_health_listen(&runtime("0.144.0+unreleased"), 9180), ":9180");
        assert_eq!(pod_health_listen(&runtime("0.143.1+unreleased"), 9180), ":9180");
        assert_eq!(pod_health_listen(&runtime("1.0.0"), 9180), ":9180");
        assert_eq!(pod_health_listen(&runtime("latest"), 9180), "0.0.0.0:9180");
    }

    fn deployment(alone: bool) -> Deployment {
        Deployment {
            id: "dpl_aaaaaaaaaaaaaaaaaaaaaa".into(),
            trigger: Trigger::Deploy,
            application: DeployedApplication { name: "Shop".into(), version: None },
            closure: ClosureReference { key: CLOSURE.into(), digest: CLOSURE.into(), bytes: 1, missing: false },
            version: telo_agent_protocol::PreparedVersion::Archive(telo_agent_protocol::ArchiveVersion {
                digest: CLOSURE.into(),
            }),
            provenance: None,
            origin: None,
            platform: ClosurePlatform {
                os: "linux".into(),
                arch: "amd64".into(),
                libc: Some("gnu".into()),
                abi: "node-24".into(),
            },
            runtime: Runtime {
                telo: "0.150.0".into(),
                kernel: "node".into(),
                artifacts: vec![RuntimeArtifact::Image(ImageArtifact {
                    reference: "a/b:c".into(),
                    digest: CLOSURE.into(),
                })],
            },
            entry: "app/telo.yaml".into(),
            ports: vec![ApplicationPort { name: "http".into(), port: 8080, protocol: PortProtocol::Tcp }],
            main_port: Some("http".into()),
            environment: Vec::new(),
            inputs: None,
            host_values: HostValues { public_url_template: None, public_url_secondary_template: None },
            mounts: match alone {
                true => vec![VolumeMount {
                    volume_id: "vol_aaaaaaaaaaaaaaaaaaaaaa".into(),
                    at: "needs/data".into(),
                    access: VolumeAccess::SingleWriter,
                }],
                false => Vec::new(),
            },
            resources: Resources { cpu_millicores: 1000, memory_mib: 512 },
            timeouts: Timeouts { start_seconds: 2, drain_seconds: 0, stop_seconds: 1 },
        }
    }

    fn environment(suspended: bool) -> PresentEnvironment {
        PresentEnvironment {
            environment_id: "env_aaaaaaaaaaaaaaaaaaaaaa".into(),
            generation: 1,
            names: EnvironmentNames {
                project: "acme".into(),
                stage: "production".into(),
                app: "shop".into(),
                label: "shop-production-a1b2c3".into(),
            },
            deployment: None,
            retained: Vec::new(),
            replicas: 1,
            suspended,
            routes: Vec::new(),
            hold_seconds: 45,
        }
    }

    fn instance(id: &str, started_at: i64, ready_at: Option<i64>) -> InstanceRun {
        InstanceRun {
            id: id.into(),
            deployment_id: "dpl_aaaaaaaaaaaaaaaaaaaaaa".into(),
            slot: 0,
            run: 0,
            started_at: Some(started_at),
            ready_at,
            last_exit: None,
            leaves: false,
            draining: None,
            ends: 0,
            restart_at: None,
            user: None,
        }
    }

    const WINDOW: Duration = Duration::from_millis(1100);

    fn subnet() -> Subnet {
        "10.231.45.0/27".parse().unwrap()
    }

    /// What serves, in one instance that listens since 500.
    fn serving(alone: bool) -> Run {
        Run {
            subnet: Some(subnet()),
            service_ports: [("http".to_owned(), 8080)].into(),
            serving: Some(Version { deployment: deployment(alone), since: 0 }),
            instances: vec![instance("old", 400, Some(500))],
            ..Run::default()
        }
    }

    /// Every endpoint led to since `at`.
    fn led_since(at: i64) -> impl Fn(u16, SocketAddrV4) -> Option<i64> + Copy {
        move |_, _| Some(at)
    }

    /// Notes and judges at `now` as a machine does, every endpoint led to since `led`.
    fn noted(run: &mut Run, at: i64, now: i64, led: i64) -> (bool, Option<i64>) {
        let present = environment(false);
        let reached = run.unanswered_since.and_then(|since| run.reached(since, led_since(led)));
        let other = run.note_unanswered(at, now, reached, WINDOW, run.hold(&present));
        let reached = run.unanswered_since.and_then(|since| run.reached(since, led_since(led)));
        (other, run.holding_until(&present, now, reached, WINDOW))
    }

    #[test]
    fn a_desktop_app_runs_alone_and_its_window_port_is_neither_routed_nor_waited_for() {
        let report = serde_json::json!({ "needs": [
            { "path": "data", "type": { "module": "Telo", "name": "DurableDirectory" }, "parameters": {} },
            { "path": "window", "type": { "module": "Telo", "name": "DesktopHost" }, "parameters": { "identifier": "run.telo.notes", "port": "ui" } },
        ] });
        let desktop = desktop(report.as_object().unwrap());
        assert_eq!(desktop, Some(Desktop { port: Some("ui".into()) }));
        let plain = serde_json::json!({ "needs": [{ "path": "data", "type": { "module": "Telo", "name": "DurableDirectory" } }] });
        assert_eq!(super::desktop(plain.as_object().unwrap()), None);
        let mut deployment = deployment(false);
        deployment.ports.push(ApplicationPort { name: "ui".into(), port: 7000, protocol: PortProtocol::Tcp });
        let version = Version { deployment, since: 0 };
        let mut run = Run { serving: Some(version.clone()), ..Run::default() };
        run.note_desktop(&version.deployment.id, desktop);
        let present = PresentEnvironment { replicas: 3, ..environment(false) };
        assert!(run.alone(&version) && run.replicas(&version, &present) == 1);
        let route = |port: &str| telo_agent_protocol::Route {
            need: port.into(),
            at: telo_agent_protocol::RouteAddress::Host(telo_agent_protocol::HostAddress { host: format!("{port}.localhost") }),
            port: port.into(),
            r#use: telo_agent_protocol::RouteUse::Address,
            certificate: telo_agent_protocol::CertificatePolicy::Acme,
            forwarded_from: Vec::new(),
            certificate_attempt: 0,
        };
        let present = PresentEnvironment { routes: vec![route("http"), route("ui")], ..present };
        run.name_ports(&present);
        assert_eq!(run.service_ports.keys().collect::<Vec<_>>(), ["http"]);
        let routes = run.routes(&present, Leads::Instances(&|_| true));
        assert_eq!(routes.iter().map(|route| route.port.as_str()).collect::<Vec<_>>(), ["http"]);
    }

    #[test]
    fn a_planned_stop_holds_until_the_next_one_was_reached_for_the_window_or_the_hold_passed() {
        let mut run = serving(true);
        assert_eq!(noted(&mut run, 1000, 1000, 0), (false, None));
        // Recorded before the stop: it listens still, and holds already.
        run.unanswered_since = Some(1000);
        assert_eq!(noted(&mut run, 1100, 1100, 0), (false, Some(1000 + HOLD)));
        run.instances = vec![instance("new", 1200, None)];
        assert_eq!(noted(&mut run, 1300, 1300, 0), (false, Some(1000 + HOLD)));
        assert_eq!(noted(&mut run, 1000 + HOLD, 1000 + HOLD, 0).1, None);
        // Healthy at 1400, where slot 0 led all along: held for the window after.
        run.instances = vec![instance("new", 1200, Some(1400))];
        assert_eq!(noted(&mut run, 1500, 1500, 0), (false, Some(2500)));
        assert_eq!(noted(&mut run, 2500, 2500, 0), (true, None));
        assert_eq!(run.unanswered_since, None);
    }

    #[test]
    fn the_last_instance_that_ended_holds_from_its_end_until_it_was_reached_for_the_window() {
        let mut run = serving(false);
        run.instances[0].restart_at = Some(1700);
        assert_eq!(noted(&mut run, 700, 800, 100), (true, Some(700 + 30_000)));
        // Started again, and not healthy yet.
        (run.instances[0].restart_at, run.instances[0].started_at) = (None, Some(1700));
        assert_eq!(noted(&mut run, 1800, 1800, 100), (false, Some(700 + 30_000)));
        // Healthy, and led to before it ended, as the last of all is: held until the window passed.
        run.instances[0].ready_at = Some(1900);
        assert_eq!(noted(&mut run, 1900, 1900, 100), (false, Some(3000)));
        assert_eq!(noted(&mut run, 3000, 3000, 100), (true, None));
    }

    #[test]
    fn one_that_listens_and_is_never_led_to_holds_no_longer_than_its_hold() {
        let mut run = serving(false);
        run.instances[0].restart_at = Some(1700);
        noted(&mut run, 700, 800, 100);
        (run.instances[0].restart_at, run.instances[0].started_at, run.instances[0].ready_at) =
            (None, Some(1700), Some(1900));
        let present = environment(false);
        let never = |_, _| None;
        assert_eq!(run.holding_until(&present, 2000, run.reached(700, never), WINDOW), Some(700 + 30_000));
        assert!(run.note_unanswered(700 + 30_000, 700 + 30_000, run.reached(700, never), WINDOW, run.hold(&present)));
        assert_eq!(run.unanswered_since, None);
    }

    #[test]
    fn a_receiver_holds_from_its_final_round_until_it_was_reached_for_the_window_whatever_its_item_says_after() {
        let present = environment(false);
        let mut run = Run {
            subnet: Some(subnet()),
            service_ports: [("http".to_owned(), 8080)].into(),
            rolling: Some(Version { deployment: deployment(false), since: 0 }),
            ..Run::default()
        };
        let reached = |run: &Run| run.reached(0, led_since(2000));
        assert!(run.note_receiving(true, 1000, reached(&run), WINDOW));
        assert!(run.holding_received(&present, true, 1000, reached(&run), WINDOW));
        // Healthy at 1500, led to from 2000; it serves, and its item names the copy no more.
        run.instances = vec![instance("new", 1200, Some(1500))];
        run.switch(1600);
        assert_eq!(reached(&run), Some(2000));
        assert!(!run.note_receiving(false, 2500, reached(&run), WINDOW));
        assert!(run.holding_received(&present, false, 2500, reached(&run), WINDOW), "held for the window");
        assert!(!run.holding_received(&environment(true), false, 2500, reached(&run), WINDOW));
        assert!(run.note_receiving(false, 3100, reached(&run), WINDOW));
        assert!(!run.holding_received(&present, false, 3100, reached(&run), WINDOW));
    }

    #[test]
    fn a_held_request_reaches_an_instance_once_its_endpoint_leads_there_and_it_is_healthy() {
        // Writing alone, slot 0 was led to from the first version on: it is reached as it becomes healthy.
        let mut alone = serving(true);
        alone.instances = vec![instance("new", 1200, Some(1400))];
        assert_eq!(alone.reached(1000, led_since(0)), Some(1400));
        // An instance healthy before its unanswered stretch began reaches nothing held since.
        assert_eq!(alone.reached(1500, led_since(0)), None);
        // Of several, each port is reached at the soonest instance its address leads to, each at the later of when
        // it was led to and when it became healthy.
        let mut several = serving(false);
        several.instances = vec![instance("one", 1000, Some(1400)), instance("two", 1000, Some(1600))];
        several.instances[1].slot = 1;
        let (one, two) = (subnet().slot(0).unwrap(), subnet().slot(1).unwrap());
        let led = move |_, endpoint: SocketAddrV4| match *endpoint.ip() {
            ip if ip == one => Some(2000),
            ip if ip == two => Some(1700),
            _ => None,
        };
        assert_eq!(several.reached(1000, led), Some(1700));
        assert_eq!(several.reached(1000, |_, _| None), None, "led nowhere, nothing is reached");
        // Every routed port leads to one, or none is reached.
        several.service_ports.insert("admin".to_owned(), 9090);
        several.serving.as_mut().unwrap().deployment.ports.push(ApplicationPort {
            name: "admin".into(),
            port: 9090,
            protocol: PortProtocol::Tcp,
        });
        let http_only = move |port, endpoint| (port == 8080).then(|| led(port, endpoint)).flatten();
        assert_eq!(several.reached(1000, http_only), None);
        assert_eq!(several.reached(1000, led), Some(1700));
    }

    #[test]
    fn a_first_version_that_writes_alone_is_led_to_before_it_listens() {
        let subnet = subnet();
        let rolling = Run {
            subnet: Some(subnet),
            service_ports: [("http".to_owned(), 8080)].into(),
            rolling: Some(Version { deployment: deployment(true), since: 0 }),
            ..Run::default()
        };
        let led = |run: &Run| run.service(&environment(false), |_| true).unwrap().ports[&8080].clone();
        assert_eq!(led(&rolling), [SocketAddrV4::new(subnet.slot(0).unwrap(), 8080)]);
        // One of several replicas is led to once it is ready.
        let shared = Run { rolling: Some(Version { deployment: deployment(false), since: 0 }), ..rolling };
        assert_eq!(led(&shared), Vec::new());
    }

    #[test]
    fn what_is_suspended_or_never_served_holds_nothing() {
        let mut run = serving(true);
        run.unanswered_since = Some(1000);
        assert_eq!(run.holding_until(&environment(true), 1100, None, WINDOW), None);
        let mut never = Run { serving: None, instances: Vec::new(), unanswered_since: None, ..run };
        assert_eq!(noted(&mut never, 1100, 1100, 0), (false, None));
        assert_eq!(never.unanswered_since, None);
    }
}
