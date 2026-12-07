//! Public addresses: what each public need of an environment is given, and how it is routed. No Node twin.

use std::collections::{BTreeMap, BTreeSet};
use std::net::IpAddr;

use aws_lc_rs::digest::{digest, SHA256};
use serde::{Deserialize, Serialize};
use telo_agent_protocol::{CertificatePolicy, HostAddress, ListenerScheme, PortAddress, Route, RouteAddress, RouteUse};
use telo_sessions::directory::addresses::{Listener, Scheme};
use telorun_deploy_protocol::shapes::{AddressError, DeploymentError, TargetCapabilityStatus};
use telorun_deploy_protocol::OutcomeCode;

use super::application::PublicNeed;
use super::placements::{any_target_by_id, facts_of, Facts};
use super::rows::{EnvironmentRow, TargetRow};
use crate::bounds::{ADDRESS_PORTS, DETAIL_CHARACTERS, MAX_HOST_LABEL};
use crate::certificate_authority::is_publicly_certifiable;
use crate::error::Failure;
use crate::random::hex;
use crate::store::Tx;
use crate::{record, values};

record! {
    /// A domain assigned to a need.
    pub struct AssignmentRow of "address_assignments" {
        environment_id: String,
        need: String,
        host: String,
        use_as: String,
        created_at: i64,
    }
}

pub const AS_ADDRESS: &str = "address";
pub const AS_EXTRA: &str = "extra";

/// An address as a deployment was given it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GivenAddress {
    pub need: String,
    pub pattern: bool,
    pub port: String,
    pub primary: bool,
    pub custom_domains: bool,
    pub env: String,
    /// The URL or the pattern.
    pub value: String,
    /// The host, exact or `*.`; none where it is a port of the machine.
    pub host: Option<String>,
    pub machine_port: Option<u16>,
}

/// Why a need has no address, as one sentence of the host's.
pub struct Unaddressed {
    pub need: String,
    pub detail: String,
    /// Nothing is wrong: a port of the machine is given to it once it is deployed.
    pub pending: bool,
}

/// What is said of an address that cannot be routed.
pub const NOT_ROUTABLE: &str = "The address cannot be routed where this environment runs.";
/// What is said of an address that is routed and does not answer.
pub const NOT_CERTIFIED: &str = "The address is routed, and it has no valid certificate.";

/// An address's error of the host's own words, `detail` its reason.
pub fn address_error(code: OutcomeCode, message: &str, detail: Option<&str>) -> AddressError {
    AddressError {
        code: code.as_str().to_owned(),
        message: message.to_owned(),
        detail: detail.map(|detail| detail.chars().take(DETAIL_CHARACTERS).collect()),
    }
}

/// A failed rollout of addresses, as what is told of them.
pub fn rollout_error(error: &DeploymentError) -> AddressError {
    AddressError {
        code: error.code.clone(),
        message: error.message.clone(),
        detail: error.detail.as_deref().map(|detail| detail.chars().take(DETAIL_CHARACTERS).collect()),
    }
}

/// Where a target's edge answers the public, which every address of it is written with: as its agent says
/// (`facts.publicListener`), `https` on 443 where it says nothing.
pub fn public_listener(facts: Option<&Facts>) -> Listener {
    match facts.and_then(|facts| facts.public_listener.as_ref()) {
        Some(listener) => Listener {
            scheme: match listener.scheme {
                ListenerScheme::Https => Scheme::Https,
                ListenerScheme::Http => Scheme::Http,
            },
            port: listener.port,
        },
        None => Listener::HTTPS,
    }
}

/// [`public_listener`] of the target `id`.
pub async fn listener_of_target(tx: &Tx<'_>, id: &str) -> Result<Listener, Failure> {
    let target = any_target_by_id(tx, id).await?;
    Ok(public_listener(target.as_ref().map(facts_of).transpose()?.flatten().as_ref()))
}

/// A machine's address as a host of a URL: an IPv6 one in brackets.
pub fn url_host(machine: &str) -> String {
    match machine.parse() {
        Ok(IpAddr::V6(address)) => format!("[{address}]"),
        _ => machine.to_owned(),
    }
}

pub async fn assignments(tx: &Tx<'_>, environment: &str) -> Result<Vec<AssignmentRow>, Failure> {
    crate::store::records::select(tx, "WHERE environment_id = ? ORDER BY need, host", values![environment]).await
}

/// What each public need is given now on `target`, where the environment runs or is moved to. A port of the
/// machine, and the base domain the environment keeps wherever it runs, are given out where `allocate` says so,
/// and only then.
pub async fn wanted_addresses(
    tx: &Tx<'_>,
    environment: &EnvironmentRow,
    target: &TargetRow,
    needs: &[PublicNeed],
    allocate: bool,
) -> Result<Vec<Result<GivenAddress, Unaddressed>>, Failure> {
    let assigned = assignments(tx, &environment.id).await?;
    let facts = facts_of(target)?;
    let listener = public_listener(facts.as_ref());
    let labels = need_labels(needs, &environment.label);
    let base = base_domain_of(tx, environment, target).await?;
    let mut wanted = Vec::with_capacity(needs.len());
    for need in needs {
        let named = assigned.iter().find(|one| one.need == need.need && one.use_as == AS_ADDRESS);
        let given = |value, host, machine_port| GivenAddress {
            need: need.need.clone(),
            pattern: need.pattern,
            port: need.port.clone(),
            primary: need.primary,
            custom_domains: need.custom_domains,
            env: need.env.clone(),
            value,
            host,
            machine_port,
        };
        if let Some(named) = named {
            wanted.push(Ok(given(listener.origin(&named.host), Some(named.host.clone()), None)));
            continue;
        }
        if let Some(base) = &base {
            if allocate && environment.base_domain.as_ref() != Some(base) {
                let sql = "UPDATE environments SET base_domain = ? WHERE id = ?";
                tx.run(sql, values![base, &environment.id]).await?;
            }
            let host = match (&labels[&need.need], need.pattern) {
                (label, false) => format!("{label}.{base}"),
                (label, true) => format!("*.{label}.{base}"),
            };
            wanted.push(Ok(given(listener.origin(&host), Some(host), None)));
            continue;
        }
        let machine = facts.as_ref().and_then(|facts| facts.routing_addresses.as_ref()?.first());
        let unaddressed =
            |detail: &str| Unaddressed { need: need.need.clone(), detail: detail.to_owned(), pending: false };
        if let Some(why) = facts.as_ref().and_then(machine_ports_unavailable) {
            wanted.push(Err(unaddressed(&format!("{why} {AFTER_A_BASE_DOMAIN}"))));
            continue;
        }
        let machine = match machine {
            None => {
                let why = "the target has no base domain, and its machine states no address of its own";
                wanted.push(Err(unaddressed(why)));
                continue;
            }
            Some(_) if need.pattern => {
                let why = "the target has no base domain, so a family of hosts needs a domain of its own";
                wanted.push(Err(unaddressed(why)));
                continue;
            }
            Some(machine) => machine,
        };
        match machine_port(tx, environment, &target.id, &need.need, allocate).await? {
            Some(port) => wanted.push(Ok(given(listener.origin_at(&url_host(machine), port), None, Some(port)))),
            None if allocate => wanted.push(Err(unaddressed("every port of the machine kept for addresses is taken"))),
            None => wanted.push(Err(Unaddressed {
                pending: true,
                ..unaddressed("no port of the machine has been given to it yet")
            })),
        }
    }
    Ok(wanted)
}

/// Why a target answers no port of its machine, as its capability `machinePorts` says; `None` where it does, or
/// where its agent says nothing of it (one from before the capability gave ports).
fn machine_ports_unavailable(facts: &Facts) -> Option<String> {
    let capability = facts.capabilities.get(MACHINE_PORTS)?;
    (capability.status != TargetCapabilityStatus::Available).then(|| capability.message.clone())
}

/// What follows the capability's own sentence for a need it leaves unaddressed: the two steps that address it, since
/// no failed deployment is tried again.
pub const AFTER_A_BASE_DOMAIN: &str = "Give the target a base domain, then deploy again.";

/// The capability that says whether a route at a port of the machine is answered.
pub const MACHINE_PORTS: &str = "machinePorts";

/// The base domain an environment's default addresses are under on `target`: its own while a target has it,
/// whichever it is now runs on, else the target's default.
pub async fn base_domain_of(
    tx: &Tx<'_>,
    environment: &EnvironmentRow,
    target: &TargetRow,
) -> Result<Option<String>, Failure> {
    if let Some(own) = &environment.base_domain {
        let held = "SELECT 1 AS found FROM base_domains WHERE domain = ? AND target_id IS NOT NULL";
        if tx.exists(held, values![own]).await? {
            return Ok(Some(own.clone()));
        }
    }
    Ok(target.default_base_domain.clone())
}

/// The port of a target's machine given to a need for its environment's life there.
async fn machine_port(
    tx: &Tx<'_>,
    environment: &EnvironmentRow,
    target: &str,
    need: &str,
    allocate: bool,
) -> Result<Option<u16>, Failure> {
    let held = "SELECT port FROM address_ports WHERE environment_id = ? AND need = ? AND target_id = ?";
    if let Some(mut row) = tx.get(held, values![&environment.id, need, target]).await? {
        return Ok(u16::try_from(row.take::<i64>("port")?).ok());
    }
    if !allocate {
        return Ok(None);
    }
    let sql = "SELECT port FROM address_ports WHERE target_id = ? ORDER BY port";
    let mut taken = BTreeSet::new();
    for mut row in tx.all(sql, values![target]).await? {
        taken.insert(row.take::<i64>("port")?);
    }
    let Some(port) = ADDRESS_PORTS.into_iter().find(|port| !taken.contains(&i64::from(*port))) else { return Ok(None) };
    tx.run(
        "INSERT INTO address_ports (target_id, port, environment_id, need) VALUES (?, ?, ?, ?)",
        values![target, i64::from(port), &environment.id, need],
    )
    .await?;
    Ok(Some(port))
}

/// The first label of each need's default host: the environment's for the main need, and one with the
/// need's name behind it for every other.
fn need_labels(needs: &[PublicNeed], label: &str) -> BTreeMap<String, String> {
    let spelled = |need: &str| need.to_ascii_lowercase().replace(['_', '.'], "-");
    let room = MAX_HOST_LABEL - label.len() - 2;
    needs
        .iter()
        .map(|need| {
            if need.primary {
                return (need.need.clone(), label.to_owned());
            }
            let text = spelled(&need.need);
            let alone = needs.iter().filter(|other| !other.primary && spelled(&other.need) == text).count() == 1;
            let plain = alone && text.len() <= room && !text.starts_with('-') && !text.ends_with('-');
            let text = if plain {
                text
            } else {
                let hash = hex(&digest(&SHA256, need.need.as_bytes()).as_ref()[..4]);
                let kept: String = text.trim_matches('-').chars().take(room - hash.len() - 1).collect();
                format!("{}-{hash}", kept.trim_matches('-'))
            };
            (need.need.clone(), format!("{label}--{text}"))
        })
        .collect()
}

/// Whether a host is one, or under one, that `pattern` covers.
fn covers(pattern: &str, host: &str) -> bool {
    if pattern == host {
        return true;
    }
    let Some(suffix) = pattern.strip_prefix("*.") else { return false };
    let one_label = host.strip_suffix(suffix).and_then(|rest| rest.strip_suffix('.'));
    one_label.is_some_and(|label| !label.is_empty() && !label.contains('.') && label != "*")
}

/// How a host's certificate is had on a target; why it cannot be.
fn certificate_policy(facts: Option<&Facts>, host: &str) -> Result<CertificatePolicy, String> {
    let Some(facts) = facts else { return Err("the target's machine reported nothing yet".to_owned()) };
    if facts.refused_hosts.iter().any(|pattern| covers(pattern, host)) {
        return Err(format!("the machine's own configuration forbids the host {host}"));
    }
    if facts.routing_addresses.is_none() {
        return Ok(CertificatePolicy::External);
    }
    if facts.certificate_hosts.iter().any(|pattern| covers(pattern, host)) {
        return Ok(CertificatePolicy::Acme);
    }
    if !is_publicly_certifiable(host.strip_prefix("*.").unwrap_or(host)) {
        return Ok(CertificatePolicy::Internal);
    }
    if host.starts_with("*.") {
        return Err(format!(
            "{host} is a family of hosts, and the machine has no certificate that covers it: its configuration's \
             proxy.certificates names one, from files or by DNS-01"
        ));
    }
    Ok(CertificatePolicy::Acme)
}

/// The route of an address, and why it can have none.
pub fn route_of(target: &TargetRow, address: &GivenAddress) -> Result<Result<Route, String>, Failure> {
    let facts = facts_of(target)?;
    let route = |at, certificate| Route {
        need: address.need.clone(),
        port: address.port.clone(),
        at,
        r#use: RouteUse::Address,
        certificate,
        forwarded_from: Vec::new(),
        certificate_attempt: 0,
    };
    Ok(match (&address.host, address.machine_port) {
        (Some(host), _) => certificate_policy(facts.as_ref(), host)
            .map(|policy| route(RouteAddress::Host(HostAddress { host: host.clone() }), policy)),
        (None, Some(port)) => Ok(route(RouteAddress::Port(PortAddress { port }), CertificatePolicy::Internal)),
        (None, None) => Err("it has neither a host nor a port".to_owned()),
    })
}

/// Every route of an environment that was given `addresses`: those, and the domains routed besides. One
/// that can have none is left out, and is judged where it is assigned or deployed.
pub async fn routes_of(
    tx: &Tx<'_>,
    environment: &EnvironmentRow,
    target: &TargetRow,
    addresses: &[GivenAddress],
) -> Result<Vec<Route>, Failure> {
    let mut routes = Vec::new();
    for address in addresses {
        routes.extend(route_of(target, address)?.ok());
    }
    for extra in assignments(tx, &environment.id).await?.iter().filter(|one| one.use_as == AS_EXTRA) {
        let Some(address) = addresses.iter().find(|address| address.need == extra.need) else { continue };
        let extra = GivenAddress { host: Some(extra.host.clone()), machine_port: None, ..address.clone() };
        if let Ok(route) = route_of(target, &extra)? {
            routes.push(Route { r#use: RouteUse::Extra, ..route });
        }
    }
    Ok(routes)
}

/// Whether a name under a base domain is another's: a host a label of `labels` makes, other than `environment`'s
/// own. A label makes `<label>` and `<label>--<need>` (an environment's), `<port>-<label>` and
/// `<name>--<port>-<label>` (a session's or a share's).
pub async fn reserved_under_base_domain(tx: &Tx<'_>, first_label: &str, environment: &str) -> Result<bool, Failure> {
    for label in labels_making(first_label) {
        if !tx.exists("SELECT 1 AS found FROM labels WHERE label = ?", values![label]).await? {
            continue;
        }
        let own = "SELECT 1 AS found FROM environments WHERE label = ? AND id = ?";
        if !tx.exists(own, values![label, environment]).await? {
            return Ok(true);
        }
    }
    Ok(false)
}

/// Every label of `labels` that would make the first label of a host.
fn labels_making(first_label: &str) -> Vec<&str> {
    let before = first_label.split("--").next().unwrap_or(first_label);
    let after = first_label.rsplit("--").next().unwrap_or(first_label);
    let ported = [first_label, after].into_iter().filter_map(|label| {
        let (port, rest) = label.split_once('-')?;
        (!port.is_empty() && port.bytes().all(|byte| byte.is_ascii_digit()) && !rest.is_empty()).then_some(rest)
    });
    let mut labels: Vec<&str> = std::iter::once(before).chain(ported).collect();
    labels.dedup();
    labels
}

#[cfg(test)]
mod tests {
    use super::*;

    fn need(need: &str, primary: bool) -> PublicNeed {
        PublicNeed {
            need: need.to_owned(),
            pattern: false,
            port: "http".to_owned(),
            primary,
            custom_domains: false,
            env: String::new(),
        }
    }

    #[test]
    fn every_need_has_a_host_of_one_label_and_its_own() {
        let label = "shop-production-abc123";
        let long = "Aa".repeat(60);
        let needs = [
            need("site", true),
            need("admin_api", false),
            need("Orders.site", false),
            need("orders_site", false),
            need(&long, false),
        ];
        let labels = need_labels(&needs, label);
        assert_eq!(labels["site"], label);
        assert_eq!(labels["admin_api"], format!("{label}--admin-api"));
        assert_ne!(labels["Orders.site"], labels["orders_site"]);
        assert_eq!(labels.values().collect::<BTreeSet<_>>().len(), needs.len());
        for label in labels.values() {
            assert!(label.len() <= 63 && !label.ends_with('-'), "{label}");
        }
    }

    #[test]
    fn a_first_label_is_made_by_an_environments_a_sessions_or_a_shares_label() {
        assert_eq!(labels_making("shop-prod-abc123"), ["shop-prod-abc123"]);
        assert_eq!(labels_making("shop-prod-abc123--admin-api"), ["shop-prod-abc123"]);
        assert_eq!(labels_making("8080-q7m2x9k4p1z8"), ["8080-q7m2x9k4p1z8", "q7m2x9k4p1z8"]);
        assert_eq!(labels_making("admin--8080-q7m2x9k4p1z8"), ["admin", "q7m2x9k4p1z8"]);
        assert_eq!(labels_making("2048-prod-abc123"), ["2048-prod-abc123", "prod-abc123"]);
        assert_eq!(labels_making("-k3x9q2"), ["-k3x9q2"]);
    }

    #[test]
    fn a_pattern_covers_one_label() {
        assert!(covers("*.apps.example.com", "shop.apps.example.com") && covers("a.example.com", "a.example.com"));
        for host in ["apps.example.com", "a.b.apps.example.com", "*.apps.example.com", "xapps.example.com"] {
            assert!(!covers("*.apps.example.com", host) || host == "*.apps.example.com", "{host}");
        }
        assert!(covers("*.apps.example.com", "*.apps.example.com"));
    }
}
