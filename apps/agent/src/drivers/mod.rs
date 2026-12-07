//! The drivers this executable holds. Privacy keeps every other module from naming one: what they share is
//! the port (`driver.rs`) and, for those that run instances on a machine, `machine`. Docker, systemd and
//! Kubernetes are Linux's: on another platform none is registered, and each way into one answers
//! `driver_unavailable`. The host driver is registered nowhere: `telo-studio-server` opens it by `open_host`, on
//! every platform. No Node twin.

#[cfg(target_os = "linux")]
mod docker;
mod host;
#[cfg(target_os = "linux")]
mod kubernetes;
#[cfg(target_os = "linux")]
mod systemd;

use std::rc::Rc;

use crate::driver::{Opened, Registration, Replaced, Surroundings};
use crate::error::Refusal;
use crate::machine::caddy::host::ProxyHost;

#[cfg(target_os = "linux")]
const REGISTRATIONS: &[Registration] =
    &[docker::REGISTRATION, systemd::REGISTRATION, kubernetes::driver::REGISTRATION];

/// Where the drivers of this executable run is Linux alone.
#[cfg(not(target_os = "linux"))]
const REGISTRATIONS: &[Registration] = &[];

#[cfg(not(target_os = "linux"))]
fn linux_only(what: &str) -> Refusal {
    Refusal::new("driver_unavailable", format!("{what} is Linux's: this platform runs none of the drivers of this executable."))
}

pub use self::host::{HostProgram, HostRuntime, HostSeams, NAME as HOST};

/// The host driver, **This computer**: registered nowhere, so `enroll` never offers it; `telo-studio-server` alone
/// opens it, handing it what it bundles. Linux, macOS and Windows.
pub async fn open_host(surroundings: Surroundings, seams: HostSeams) -> Result<Opened, Refusal> {
    host::open(surroundings, seams).await
}

/// Drivers this agent is to have and has not yet, with why none is usable. A part that registers one removes
/// its line.
const PLANNED: &[(&str, &str)] = &[];

/// The driver an agent enrolled before drivers were recorded is.
pub const ENROLLED_BEFORE: &str = "docker";

/// What the program runs in: only Docker is usable in a container, and only Kubernetes in a pod.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Place {
    pub container: bool,
    pub pod: bool,
}

impl Place {
    pub fn detect() -> Self {
        let pod = std::env::var_os("KUBERNETES_SERVICE_HOST").is_some_and(|host| !host.is_empty());
        let container = pod || ["/.dockerenv", "/run/.containerenv"].iter().any(|file| std::path::Path::new(file).exists());
        Self { container, pod }
    }
}

/// One driver as `enroll` lists it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Found {
    pub name: &'static str,
    pub usable: bool,
    /// What was found where it is usable, why not where it is not.
    pub detail: String,
}

/// The drivers of this program, each with what this machine has for it; the host driver is never one.
pub async fn found(replaced: &Replaced, place: Place) -> Vec<Found> {
    let mut probed = Vec::new();
    for registration in REGISTRATIONS {
        probed.push((registration.name, (registration.probe)(replaced.clone()).await));
    }
    for (name, why) in PLANNED {
        probed.push((name, Err((*why).to_owned())));
    }
    listed(place, probed)
}

/// What a place allows of what was probed.
fn listed(place: Place, probed: Vec<(&'static str, Result<String, String>)>) -> Vec<Found> {
    probed
        .into_iter()
        .map(|(name, probed)| {
            let allowed = match (place.pod, place.container, name) {
                (true, _, "kubernetes") => Ok(()),
                (true, _, _) => Err("running in a Kubernetes pod, where only kubernetes is usable".to_owned()),
                (false, _, "kubernetes") => Err("not running in a Kubernetes pod, where alone kubernetes is usable".to_owned()),
                (false, false, _) | (false, true, "docker") => Ok(()),
                (false, true, _) => Err("running in a container, where only docker is usable".to_owned()),
            };
            match allowed.and(probed) {
                Ok(detail) => Found { name, usable: true, detail },
                Err(detail) => Found { name, usable: false, detail },
            }
        })
        .collect()
}

/// The usable ones, as a sentence's end.
pub fn usable(found: &[Found]) -> String {
    let names: Vec<&str> = found.iter().filter(|one| one.usable).map(|one| one.name).collect();
    if names.is_empty() { "none".to_owned() } else { names.join(", ") }
}

/// The driver an agent runs: the one its identity records (docker for one enrolled before drivers were
/// recorded), else the one named. One that is named and is another is `driver_mismatch`; none of either is
/// `driver_required`.
pub fn chosen(named: Option<&str>, enrolled: Option<(&str, Option<&str>)>, place: Place) -> Result<String, Refusal> {
    match (enrolled, named) {
        (Some((target, recorded)), named) => {
            let recorded = recorded.unwrap_or(ENROLLED_BEFORE);
            match named.filter(|named| *named != recorded) {
                Some(named) => Err(Refusal::new(
                    "driver_mismatch",
                    format!(
                        "TELO_AGENT_DRIVER names {named}, but {target} is enrolled with {recorded}. Another driver is a \
                         new target: run `telo-agent teardown`, then enroll again."
                    ),
                )),
                None => Ok(recorded.to_owned()),
            }
        }
        (None, Some(named)) => Ok(named.to_owned()),
        (None, None) => {
            let how = match (place.pod, place.container) {
                (true, _) => "Set TELO_AGENT_DRIVER=kubernetes, the only driver usable in a pod",
                (false, true) => "Set TELO_AGENT_DRIVER=docker, the only driver usable in a container",
                (false, false) => "Set TELO_AGENT_DRIVER to a driver",
            };
            Err(Refusal::new("driver_required", format!("no identity and no driver named. {how}, or run `telo-agent enroll`.")))
        }
    }
}

/// The driver named `name`, which this machine has what it needs for.
pub async fn open_named(name: &str, surroundings: Surroundings) -> Result<Opened, Refusal> {
    let Some(registration) = REGISTRATIONS.iter().find(|registration| registration.name == name) else {
        let why = match PLANNED.iter().find(|(planned, _)| *planned == name) {
            Some((_, why)) => (*why).to_owned(),
            None => "it is no driver of this agent".to_owned(),
        };
        return Err(Refusal::new("driver_unavailable", format!("{name} is not usable here: {why}.")));
    };
    (registration.open)(surroundings).await
}

/// Opens the driver this machine's identity records, docker where it records none.
pub async fn open(surroundings: Surroundings) -> Result<Opened, Refusal> {
    let identity = crate::identity::Identity::read(&surroundings.state)?;
    let recorded = identity.and_then(|identity| identity.enrolled).and_then(|enrolled| enrolled.driver);
    open_named(recorded.as_deref().unwrap_or(ENROLLED_BEFORE), surroundings).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn probed() -> Vec<(&'static str, Result<String, String>)> {
        vec![("docker", Ok("Docker 27".to_owned())), ("systemd", Ok("systemd 255".to_owned())), ("kubernetes", Err("none".to_owned()))]
    }

    #[test]
    fn a_container_has_docker_alone_and_a_pod_kubernetes() {
        let machine = listed(Place::default(), probed());
        assert_eq!(usable(&machine), "docker, systemd");
        let container = listed(Place { container: true, pod: false }, probed());
        assert_eq!(usable(&container), "docker");
        assert!(container[1].detail.contains("only docker"));
        let pod = listed(Place { container: true, pod: true }, vec![("docker", Ok("x".into())), ("kubernetes", Ok("1.31".into()))]);
        assert_eq!(usable(&pod), "kubernetes");
        // Outside a pod it is never offered, whatever its probe found.
        let outside = listed(Place::default(), vec![("kubernetes", Ok("Kubernetes v1.31.2".into()))]);
        assert_eq!(usable(&outside), "none");
        assert!(outside[0].detail.contains("not running in a Kubernetes pod"));
    }

    #[test]
    fn the_driver_is_named_or_recorded_and_never_two() {
        let machine = Place::default();
        let container = Place { container: true, pod: false };
        let required = chosen(None, None, container).unwrap_err();
        assert_eq!(required.code, Some("driver_required"));
        assert!(required.message.contains("TELO_AGENT_DRIVER=docker, the only driver usable in a container"));
        assert_eq!(chosen(Some("systemd"), None, machine).unwrap(), "systemd");
        // Enrolled before drivers were recorded: docker, named or not.
        assert_eq!(chosen(None, Some(("eu-1", None)), machine).unwrap(), "docker");
        assert_eq!(chosen(Some("docker"), Some(("eu-1", None)), machine).unwrap(), "docker");
        let mismatch = chosen(Some("docker"), Some(("eu-1", Some("systemd"))), machine).unwrap_err();
        assert_eq!(mismatch.code, Some("driver_mismatch"));
        assert_eq!(
            mismatch.message,
            "TELO_AGENT_DRIVER names docker, but eu-1 is enrolled with systemd. Another driver is a new target: run \
             `telo-agent teardown`, then enroll again."
        );
    }
}

/// What a pod of a cluster's network check runs: `listen` on a port, or `connect` to a host's.
#[cfg(target_os = "linux")]
pub async fn network_probe(arguments: &[&str]) -> Result<(), Refusal> {
    let port = |text: &str| text.parse::<u16>().map_err(|_| Refusal::other(format!("{text} is no port")));
    match arguments {
        ["listen", at] => kubernetes::network_probe::listen(port(at)?).await,
        ["connect", host, at] => kubernetes::network_probe::connect(host, port(at)?).await,
        _ => Err(Refusal::other("probe listen <port> | probe connect <host> <port>")),
    }
}

#[cfg(not(target_os = "linux"))]
pub async fn network_probe(_: &[&str]) -> Result<(), Refusal> {
    Err(linux_only("a cluster's network probe"))
}

/// What a cluster's own pods run of this program: the closure store, an instance's `closure` init container, a
/// preparation's steps and a volume copy's; its exit status.
#[cfg(target_os = "linux")]
pub async fn cluster_step(arguments: &[&str]) -> Result<u8, Refusal> {
    kubernetes::step(arguments).await
}

#[cfg(not(target_os = "linux"))]
pub async fn cluster_step(_: &[&str]) -> Result<u8, Refusal> {
    Err(linux_only("a cluster's step"))
}

/// The agent's own state in the cluster this pod runs in: records of `<prefix>-state`, held by its Lease.
#[cfg(target_os = "linux")]
pub async fn cluster_state(config: &crate::config::Config) -> Result<Rc<dyn crate::agent_state::StateStore>, Refusal> {
    kubernetes::state::open(config).await
}

#[cfg(not(target_os = "linux"))]
pub async fn cluster_state(_: &crate::config::Config) -> Result<Rc<dyn crate::agent_state::StateStore>, Refusal> {
    Err(linux_only("a cluster's state"))
}

/// Finishes a purge from outside the agent's container `after`, which is removed, then the state directory at
/// `directory` on the machine, then the container this runs in: what `Replacement::remove_itself` starts.
#[cfg(target_os = "linux")]
pub async fn finish_teardown(after: &str, directory: &std::path::Path, replaced: &Replaced) -> Result<(), Refusal> {
    docker::finish_teardown(after, directory, replaced).await
}

#[cfg(not(target_os = "linux"))]
pub async fn finish_teardown(_: &str, _: &std::path::Path, _: &Replaced) -> Result<(), Refusal> {
    Err(linux_only("finishing a purge from a container"))
}

/// What runs the proxy here, for whoever tries the edge by itself.
#[cfg(target_os = "linux")]
pub async fn open_proxy_host(surroundings: Surroundings) -> Result<Rc<dyn ProxyHost>, Refusal> {
    let identity = crate::identity::Identity::read(&surroundings.state)?;
    let recorded = identity.and_then(|identity| identity.enrolled).and_then(|enrolled| enrolled.driver);
    match recorded.as_deref().unwrap_or(ENROLLED_BEFORE) {
        "docker" => docker::open_proxy_host(surroundings).await,
        "systemd" => systemd::open_proxy_host(surroundings).await,
        other => Err(Refusal::new("driver_unavailable", format!("{other} runs no edge of this agent's here."))),
    }
}

#[cfg(not(target_os = "linux"))]
pub async fn open_proxy_host(_: Surroundings) -> Result<Rc<dyn ProxyHost>, Refusal> {
    Err(linux_only("the proxy of a driver"))
}
