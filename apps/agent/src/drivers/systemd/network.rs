//! An environment's network on a systemd machine: a bridge of its own, held by `telo-net@<environment>.service`
//! (which removes it as it stops), with the machine's address in it; and each instance's own network
//! namespace, joined to that bridge by a pair of virtual interfaces. No Node twin.

use std::net::Ipv4Addr;
use std::path::{Path, PathBuf};

use aws_lc_rs::digest::{digest, SHA256};

use super::commands::{output_of, run, Tools};
use crate::bounds::SUBNET_BITS;
use crate::machine::instances::EngineError;
use crate::machine::subnets::Subnet;

/// What every application's bridge is called after, which the packet filter tells applications' networks by.
pub const BRIDGE_PREFIX: &str = "telo-";
/// What an instance's network namespace is called after, in `/run/netns`.
const NAMESPACE_PREFIX: &str = "telo-";
/// The machine's side of an instance's pair.
const PAIR_PREFIX: &str = "tv-";
const NAMESPACES: &str = "/run/netns";
const INTERFACES: &str = "/sys/class/net";

pub fn net_unit(environment_id: &str) -> String {
    format!("telo-net@{environment_id}.service")
}

/// An environment's bridge: within the 15 bytes an interface's name has.
pub fn bridge(environment_id: &str) -> String {
    let hashed = digest(&SHA256, environment_id.as_bytes());
    let hex: String = hashed.as_ref()[..5].iter().map(|byte| format!("{byte:02x}")).collect();
    format!("{BRIDGE_PREFIX}{hex}")
}

pub fn namespace_path(instance_id: &str) -> PathBuf {
    Path::new(NAMESPACES).join(format!("{NAMESPACE_PREFIX}{instance_id}"))
}

fn namespace(instance_id: &str) -> String {
    format!("{NAMESPACE_PREFIX}{instance_id}")
}

/// Whether what a program said is that what it was asked to make is there already, or to remove is not.
fn already(error: &EngineError) -> bool {
    let why = error.why();
    ["File exists", "exists", "Cannot find device", "No such file", "not loaded", "not found"].iter().any(|said| why.contains(said))
}

fn tolerated(done: Result<String, EngineError>) -> Result<(), EngineError> {
    match done {
        Err(error) if !already(&error) => Err(error),
        _ => Ok(()),
    }
}

/// The description of an environment's network unit: whose it is and which range.
fn described(machine: &str, environment_id: &str, subnet: Subnet) -> String {
    format!("deploy.telo.run/machine={machine} deploy.telo.run/environment={environment_id} range={subnet}")
}

/// What `systemctl show` says of a unit, by property.
pub async fn shown(tools: &Tools, unit: &str, properties: &[&str]) -> Result<Vec<(String, String)>, EngineError> {
    let mut arguments = vec!["show".to_owned(), unit.to_owned()];
    arguments.extend(properties.iter().map(|property| format!("--property={property}")));
    let said = output_of(&tools.systemctl, &arguments).await?;
    Ok(said.lines().filter_map(|line| line.split_once('=')).map(|(name, value)| (name.to_owned(), value.to_owned())).collect())
}

/// The bridge of an environment for `subnet`; one of another range is made anew.
pub async fn ensure(tools: &Tools, machine: &str, environment_id: &str, subnet: Subnet) -> Result<(), EngineError> {
    let ip = tools.ip()?;
    let unit = net_unit(environment_id);
    let wanted = described(machine, environment_id, subnet);
    let seen = shown(tools, &unit, &["ActiveState", "Description"]).await?;
    let value = |name: &str| seen.iter().find(|(of, _)| of == name).map(|(_, value)| value.as_str()).unwrap_or_default();
    if value("ActiveState") == "active" && value("Description") == wanted {
        return Ok(());
    }
    remove(tools, environment_id).await?;
    let bridge = bridge(environment_id);
    let ip = ip.display().to_string();
    let script = format!(
        "{ip} link add {bridge} type bridge 2>/dev/null; {ip} addr replace {}/{} dev {bridge} && {ip} link set {bridge} up",
        subnet.gateway(),
        subnet.bits()
    );
    let arguments = vec![
        format!("--unit={unit}"),
        "--quiet".to_owned(),
        format!("--property=Description={wanted}"),
        "--property=Type=oneshot".to_owned(),
        "--property=RemainAfterExit=yes".to_owned(),
        format!("--property=ExecStop={ip} link delete {bridge}"),
        "--".to_owned(),
        tools.shell.display().to_string(),
        "-c".to_owned(),
        script,
    ];
    output_of(&tools.systemd_run, &arguments).await.map(drop)
}

/// The bridge of each environment's network there is now, by name.
pub fn bridges() -> Vec<String> {
    let entries = std::fs::read_dir(INTERFACES).into_iter().flatten().flatten();
    let mut names: Vec<String> = entries
        .filter(|entry| entry.path().join("bridge").is_dir())
        .filter_map(|entry| entry.file_name().to_str().map(str::to_owned))
        .filter(|name| name.starts_with(BRIDGE_PREFIX))
        .collect();
    names.sort_unstable();
    names
}

/// Removes an environment's bridge, and the unit that holds it.
pub async fn remove(tools: &Tools, environment_id: &str) -> Result<(), EngineError> {
    let unit = net_unit(environment_id);
    tolerated(run(&tools.systemctl, &["stop", &unit]).await)?;
    tolerated(run(&tools.systemctl, &["reset-failed", &unit]).await)?;
    let ip = tools.ip()?;
    tolerated(run(ip, &["link", "delete", &bridge(environment_id)]).await)
}

/// An instance's network namespace, with `address` in its environment's range and the machine's address of that
/// range as its way out.
pub async fn join(tools: &Tools, environment_id: &str, instance_id: &str, address: Ipv4Addr) -> Result<(), EngineError> {
    let ip = tools.ip()?;
    let subnet = Subnet::new(address, SUBNET_BITS).map_err(EngineError::Refused)?;
    let (namespace, pair) = (namespace(instance_id), format!("{PAIR_PREFIX}{instance_id}"));
    let at = format!("{address}/{}", subnet.bits());
    let gateway = subnet.gateway().to_string();
    tolerated(run(ip, &["netns", "add", &namespace]).await)?;
    tolerated(run(ip, &["link", "add", &pair, "type", "veth", "peer", "name", "eth0", "netns", &namespace]).await)?;
    run(ip, &["link", "set", &pair, "master", &bridge(environment_id), "up"]).await?;
    run(ip, &["-n", &namespace, "addr", "replace", &at, "dev", "eth0"]).await?;
    run(ip, &["-n", &namespace, "link", "set", "eth0", "up"]).await?;
    run(ip, &["-n", &namespace, "link", "set", "lo", "up"]).await?;
    run(ip, &["-n", &namespace, "route", "replace", "default", "via", &gateway]).await.map(drop)
}

/// Removes an instance's network namespace, and its pair with it.
pub async fn leave(tools: &Tools, instance_id: &str) -> Result<(), EngineError> {
    let ip = tools.ip()?;
    tolerated(run(ip, &["netns", "delete", &namespace(instance_id)]).await)
}

/// The network namespaces of instances there are, by instance id.
pub fn namespaces() -> Vec<String> {
    let entries = std::fs::read_dir(NAMESPACES).into_iter().flatten().flatten();
    let names = entries.filter_map(|entry| entry.file_name().to_str().map(str::to_owned));
    names.filter_map(|name| name.strip_prefix(NAMESPACE_PREFIX).map(str::to_owned)).collect()
}

/// What an instance resolves names by: the machine's resolvers, those it alone reaches (on loopback, as
/// systemd-resolved's stub is) replaced by what that stub asks.
pub fn resolver(machine: &str, upstream: Option<&str>) -> String {
    let loopback = |line: &str| {
        let address = line.strip_prefix("nameserver").map(str::trim);
        address.is_some_and(|address| address.starts_with("127.") || address == "::1")
    };
    let chosen = match (machine.lines().any(loopback), upstream) {
        (true, Some(upstream)) => upstream,
        _ => machine,
    };
    chosen.lines().filter(|line| !loopback(line)).map(|line| format!("{line}\n")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_fit_an_interface_and_a_stub_resolver_is_replaced_by_what_it_asks() {
        assert_eq!(bridge("env_0123456789abcdef").len(), 15);
        assert!(bridge("env_1").starts_with(BRIDGE_PREFIX));
        assert_eq!(format!("{PAIR_PREFIX}a1b2c3d4e5f6").len(), 15);
        let stub = "nameserver 127.0.0.53\noptions edns0\nsearch lan\n";
        assert_eq!(resolver(stub, Some("nameserver 192.0.2.53\n")), "nameserver 192.0.2.53\n");
        assert_eq!(resolver("nameserver 192.0.2.1\nnameserver ::1\n", None), "nameserver 192.0.2.1\n");
    }
}
