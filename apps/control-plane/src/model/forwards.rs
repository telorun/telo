//! Forwards: an environment's addresses a target it ran on answers by handing each request to the edge of the
//! target it runs on now, until DNS leads there. No Node twin.
//!
//! A move of an environment with addresses makes its source a forward before anything else: first only asked
//! whether it reaches the destination's edge, which says who the source is to it (`from`, believed there); once
//! the destination's instances are healthy, with its routes. The move ends when the source says it forwards
//! them, and only then is the source sent the environment absent. A forward always leads to where its environment
//! runs now, and lets go of each name once the host's own DNS checks found it led elsewhere for longer than any
//! answer for it may be kept.

use std::collections::{BTreeMap, BTreeSet};
use std::net::IpAddr;

use telo_agent_protocol::bounds::ROUTING_ADDRESSES;
use telo_agent_protocol::{
    AbsentForward, CertificatePolicy, DesiredEnvironment, DesiredForward, EdgeEndpoint, ForwardRoute, ForwardState,
    ObservedEnvironment, ObservedForward, PresentEnvironment, PresentForward, Relation, Route, RouteAddress, RouteUse,
    TlsState,
};
use telorun_deploy_protocol::shapes::{AddressError, Trigger};
use telorun_deploy_protocol::OutcomeCode;

use super::addresses::address_error;
use super::deployments::{self, DEPLOYMENTS_TOPIC};
use super::desired_items::{item_of, put_item, with_generation, Item, ItemKind, ItemRow};
use super::environments::environment_by_id;
use super::placements::{facts_of, target_by_id};
use super::rows::{DeploymentRow, EnvironmentRow, TargetRow};
use crate::bounds::{
    AGENT_CONNECTED, FORWARD_CHECKS, FORWARD_CHECK_EVERY, FORWARD_LEASE, FORWARD_SETTLE, SECOND, TARGET_GONE_SECONDS,
};
use crate::error::Failure;
use crate::host::Host;
use crate::sealing::data_keys::DataKeys;
use crate::store::leases::{claim, guard, release};
use crate::store::records::{by_id, select, select_one};
use crate::store::Tx;
use crate::{in_read, in_write, record, values};

record! {
    pub struct ForwardRow of "forwards" {
        target_id: String,
        environment_id: String,
        deployment_id: Option<String>,
        routes_written: bool,
        generation: i64,
        written_at: i64,
        reported_generation: Option<i64>,
        reported_state: Option<String>,
        reported_from_json: Option<String>,
        reported_message: Option<String>,
        created_at: i64,
    }
}

record! {
    pub struct ForwardRouteRow of "forward_routes" {
        target_id: String,
        environment_id: String,
        address: String,
        need: String,
        use_as: String,
        at_json: String,
        certificate_json: String,
        resolves_here: Option<i64>,
        checked_at: Option<i64>,
        away_since: Option<i64>,
        longest_ttl: i64,
        seen_there: bool,
    }
}

/// An address as a forward's row names it.
fn address_of(at: &RouteAddress) -> Option<String> {
    match at {
        RouteAddress::Host(at) => Some(format!("host:{}", at.host)),
        RouteAddress::Port(at) => Some(format!("port:{}", at.port)),
        RouteAddress::Other(_) => None,
    }
}

/// Where a target's edge is reached by another machine's, or why it is not.
pub fn edge_of(target: &TargetRow) -> Result<Result<EdgeEndpoint, String>, Failure> {
    let edge = facts_of(target)?.and_then(|facts| facts.edge);
    Ok(reachable(&target.name, edge))
}

/// An edge another machine can be sent to: one the machine runs, not listening on loopback alone.
fn reachable(name: &str, edge: Option<EdgeEndpoint>) -> Result<EdgeEndpoint, String> {
    let Some(edge) = edge else {
        return Err(format!("{name}'s machine runs no proxy another machine can forward to"));
    };
    if let Some(listener) = edge.url.strip_prefix("http://") {
        let host = match listener.strip_prefix('[') {
            Some(rest) => rest.split_once(']').map_or(rest, |(host, _)| host),
            None => listener.split_once(':').map_or(listener, |(host, _)| host),
        };
        if host == "localhost" || host.parse::<IpAddr>().is_ok_and(|address| address.is_loopback()) {
            return Err(format!(
                "{name}'s proxy listens on {listener} only, which another machine cannot reach: run its install again \
                 with `--behind-proxy=<address:port>` on an address the other machines reach"
            ));
        }
    }
    Ok(edge)
}

/// What an environment's item on a target says it is, where it is there present.
async fn present_on(tx: &Tx<'_>, target: &str, environment: &str) -> Result<Option<PresentEnvironment>, Failure> {
    let Some(row) = item_of(tx, target, ItemKind::Environment, environment).await? else { return Ok(None) };
    present_of(&row)
}

fn present_of(row: &ItemRow) -> Result<Option<PresentEnvironment>, Failure> {
    if !row.present {
        return Ok(None);
    }
    match serde_json::from_str(&with_generation(&row.item_json, row.generation)?)? {
        DesiredEnvironment::Present(present) => Ok(Some(present)),
        DesiredEnvironment::Absent(_) => Ok(None),
    }
}

/// The routes a target answers an environment at, as it was last sent them.
pub async fn routes_on(tx: &Tx<'_>, target: &str, environment: &str) -> Result<Vec<Route>, Failure> {
    Ok(present_on(tx, target, environment).await?.map(|present| present.routes).unwrap_or_default())
}

pub async fn forward_of(tx: &Tx<'_>, target: &str, environment: &str) -> Result<Option<ForwardRow>, Failure> {
    select_one(tx, "WHERE target_id = ? AND environment_id = ?", values![target, environment]).await
}

pub async fn forwards_of(tx: &Tx<'_>, environment: &str) -> Result<Vec<ForwardRow>, Failure> {
    select(tx, "WHERE environment_id = ? ORDER BY target_id", values![environment]).await
}

/// The forward that is the cut-over of a move, while the move is on its way.
pub async fn of_move(tx: &Tx<'_>, deployment: &str) -> Result<Option<ForwardRow>, Failure> {
    select_one(tx, "WHERE deployment_id = ?", values![deployment]).await
}

/// Makes `source` a forward for the move `deployment` of an environment with addresses there: it is asked first
/// only whether it reaches the destination's edge. `Some` why that edge cannot be forwarded to, and nothing is
/// made; nothing either where the environment has no address on `source`.
pub async fn begin(
    tx: &Tx<'_>,
    environment: &EnvironmentRow,
    source: &TargetRow,
    destination: &TargetRow,
    deployment: Option<&str>,
) -> Result<Option<String>, Failure> {
    let routes = routes_on(tx, &source.id, &environment.id).await?;
    if routes.is_empty() {
        return Ok(None);
    }
    if let Err(why) = edge_of(destination)? {
        return Ok(Some(why));
    }
    tx.run(
        "DELETE FROM forward_routes WHERE target_id = ? AND environment_id = ?",
        values![&source.id, &environment.id],
    )
    .await?;
    // Its id is its environment's, so it stands above every forward of the environment this target was ever sent,
    // the ones whose markers are forgotten included: a generation is never above the revision it was written at.
    let revision: i64 = match tx.get("SELECT desired_revision FROM targets WHERE id = ?", values![&source.id]).await? {
        Some(mut row) => row.take("desired_revision")?,
        None => 0,
    };
    let generation = item_of(tx, &source.id, ItemKind::Forward, &environment.id)
        .await?
        .map_or(0, |held| held.generation)
        .max(revision);
    tx.run(
        "INSERT INTO forwards (target_id, environment_id, deployment_id, routes_written, generation, written_at, \
         created_at) VALUES (?, ?, ?, 0, ?, ?, ?) ON CONFLICT (target_id, environment_id) DO UPDATE SET \
         deployment_id = excluded.deployment_id, routes_written = 0, reported_generation = NULL, \
         reported_state = NULL, reported_message = NULL",
        values![&source.id, &environment.id, deployment, generation, tx.now, tx.now],
    )
    .await?;
    match deployment {
        // Its routes now; sent with the environment once it is bound where it moves.
        None => write_rows(tx, &source.id, &environment.id, &routes).await?,
        Some(_) => publish_forward(tx, &source.id, &environment.id).await?,
    }
    Ok(None)
}

/// Writes the routes a forward answers: `routes`, as its source last answered them.
async fn write_rows(tx: &Tx<'_>, source: &str, environment: &str, routes: &[Route]) -> Result<(), Failure> {
    for route in routes {
        let Some(address) = address_of(&route.at) else { continue };
        // A port of the machine leads here as long as the target is there; a name is asked of the DNS.
        let (resolves_here, checked_at) = match &route.at {
            RouteAddress::Port(_) => (Some(1_i64), None::<i64>),
            _ => (None, None),
        };
        tx.run(
            "INSERT INTO forward_routes (target_id, environment_id, address, need, use_as, at_json, \
             certificate_json, resolves_here, checked_at, longest_ttl, seen_there) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, \
             0, 0) ON CONFLICT (target_id, environment_id, address) DO NOTHING",
            values![
                source,
                environment,
                address,
                &route.need,
                route.r#use.as_str(),
                serde_json::to_string(&route.at)?,
                serde_json::to_string(&route.certificate)?,
                resolves_here,
                checked_at,
            ],
        )
        .await?;
    }
    tx.run(
        "UPDATE forwards SET routes_written = 1 WHERE target_id = ? AND environment_id = ?",
        values![source, environment],
    )
    .await?;
    Ok(())
}

async fn facts_of_id(tx: &Tx<'_>, target: &str) -> Result<Option<super::placements::Facts>, Failure> {
    match target_by_id(tx, target).await? {
        Some(row) => facts_of(&row),
        None => Ok(None),
    }
}

/// The routes of a move's forward, once the destination's instances are healthy: its source's routes as they
/// were, each led to the address its need has at the destination. Why that cannot be, as a sentence.
pub async fn write_routes(
    tx: &Tx<'_>,
    row: &DeploymentRow,
    forward: &ForwardRow,
) -> Result<Result<(), String>, Failure> {
    let destination = target_by_id(tx, &row.target_id).await?;
    let destination = destination.ok_or_else(|| Failure::internal("a move's destination is not there"))?;
    if let Err(why) = edge_of(&destination)? {
        return Ok(Err(why));
    }
    let routes = routes_on(tx, &forward.target_id, &forward.environment_id).await?;
    let there = routes_on(tx, &destination.id, &forward.environment_id).await?;
    for route in &routes {
        if to_of(route, &there).is_none() {
            return Ok(Err(format!("its need {} has no address on {}", route.need, destination.name)));
        }
    }
    if let Err(why) = within_believed(tx, &forward.environment_id, &destination.id).await? {
        return Ok(Err(why));
    }
    write_rows(tx, &forward.target_id, &forward.environment_id, &routes).await?;
    publish_forward(tx, &forward.target_id, &forward.environment_id).await?;
    Ok(Ok(()))
}

/// Where a route of the source leads at the target the environment runs on: the same host for an extra domain,
/// else the address its need has there.
fn to_of(route: &Route, there: &[Route]) -> Option<RouteAddress> {
    if route.r#use == RouteUse::Extra {
        return there.iter().find(|one| one.at == route.at).map(|one| one.at.clone());
    }
    let address = there.iter().find(|one| one.need == route.need && one.r#use == RouteUse::Address)?;
    Some(address.at.clone())
}

/// Sends a forward as it is now: present with its edge and routes, or absent where it is gone. A forward whose
/// edge cannot be had is left as it was sent.
pub async fn publish_forward(tx: &Tx<'_>, source: &str, environment: &str) -> Result<(), Failure> {
    let item = Item { target: source, kind: ItemKind::Forward, id: environment };
    let Some(row) = forward_of(tx, source, environment).await? else {
        return put_absent(tx, source, environment).await;
    };
    let leading = leading_target(tx, &row).await?;
    let Some(target) = target_by_id(tx, &leading).await? else { return Ok(()) };
    let Ok(edge) = edge_of(&target)? else { return Ok(()) };
    let mut routes = Vec::new();
    if row.routes_written {
        let there = routes_on(tx, &leading, environment).await?;
        let rows: Vec<ForwardRouteRow> =
            select(tx, "WHERE target_id = ? AND environment_id = ? ORDER BY address", values![source, environment])
                .await?;
        for route in rows {
            let at: RouteAddress = serde_json::from_str(&route.at_json)?;
            let certificate: CertificatePolicy = serde_json::from_str(&route.certificate_json)?;
            let asked = Route {
                need: route.need.clone(),
                port: String::new(),
                at: at.clone(),
                r#use: if route.use_as == RouteUse::Extra.as_str() { RouteUse::Extra } else { RouteUse::Address },
                certificate: certificate.clone(),
                forwarded_from: Vec::new(),
                certificate_attempt: 0,
            };
            match to_of(&asked, &there) {
                Some(to) => routes.push(ForwardRoute { at, to, certificate }),
                // Its need has no address where the environment runs now.
                None if row.deployment_id.is_none() => {
                    let sql = "DELETE FROM forward_routes WHERE target_id = ? AND environment_id = ? AND address = ?";
                    tx.run(sql, values![source, environment, &route.address]).await?;
                }
                None => {}
            }
        }
        if routes.is_empty() && row.deployment_id.is_none() {
            return remove(tx, source, environment).await;
        }
    }
    let present = PresentForward { environment_id: environment.to_owned(), generation: 1, edge, routes };
    let generation = put_item(tx, &item, true, &DesiredForward::Present(present), row.generation).await?;
    if generation != row.generation {
        let sql = "UPDATE forwards SET generation = ?, written_at = ? WHERE target_id = ? AND environment_id = ?";
        tx.run(sql, values![generation, tx.now, source, environment]).await?;
    }
    Ok(())
}

/// Sends again every forward that leads to `target`, whose `facts.edge` was `before` and is `after` now: a forward
/// is always sent the edge its destination states.
pub async fn take_edge(
    tx: &Tx<'_>,
    target: &str,
    before: &serde_json::Value,
    after: &serde_json::Value,
) -> Result<(), Failure> {
    if before == after {
        return Ok(());
    }
    let sql = "SELECT f.target_id, f.environment_id FROM forwards f JOIN environments e ON e.id = f.environment_id \
               WHERE e.target_id = ? OR f.deployment_id IN (SELECT id FROM deployments WHERE target_id = ? \
               AND finished_at IS NULL) ORDER BY f.target_id, f.environment_id";
    for mut row in tx.all(sql, values![target, target]).await? {
        let (source, environment): (String, String) = (row.take("target_id")?, row.take("environment_id")?);
        publish_forward(tx, &source, &environment).await?;
    }
    Ok(())
}

/// The target a forward leads to: its move's destination while the move is on its way, else where its
/// environment is bound.
async fn leading_target(tx: &Tx<'_>, row: &ForwardRow) -> Result<String, Failure> {
    if let Some(id) = &row.deployment_id {
        if let Some(deployment) = by_id::<DeploymentRow>(tx, id).await?.filter(|one| one.finished_at.is_none()) {
            return Ok(deployment.target_id);
        }
    }
    Ok(environment_by_id(tx, &row.environment_id).await?.target_id)
}

/// Lets go of a forward: its target is sent it absent.
pub async fn remove(tx: &Tx<'_>, source: &str, environment: &str) -> Result<(), Failure> {
    tx.run("DELETE FROM forward_routes WHERE target_id = ? AND environment_id = ?", values![source, environment])
        .await?;
    tx.run("DELETE FROM forwards WHERE target_id = ? AND environment_id = ?", values![source, environment]).await?;
    put_absent(tx, source, environment).await
}

/// Sends a forward absent where its target was ever told of it present.
async fn put_absent(tx: &Tx<'_>, source: &str, environment: &str) -> Result<(), Failure> {
    let item = Item { target: source, kind: ItemKind::Forward, id: environment };
    if let Some(held) = item_of(tx, source, ItemKind::Forward, environment).await?.filter(|held| held.present) {
        let absent = AbsentForward { environment_id: environment.to_owned(), generation: 1 };
        put_item(tx, &item, false, &DesiredForward::Absent(absent), held.generation).await?;
    }
    Ok(())
}

/// Sends every forward of an environment as it is now: gone with it where it is deleted, gone where it is bound
/// to the forward's own target again with no move of it on its way, and led to where it runs now.
pub async fn publish_forwards_of(tx: &Tx<'_>, environment: &EnvironmentRow) -> Result<(), Failure> {
    for row in forwards_of(tx, &environment.id).await? {
        let bound_back = row.target_id == environment.target_id && row.deployment_id.is_none();
        if environment.deleted_at.is_some() || bound_back {
            remove(tx, &row.target_id, &environment.id).await?;
        } else {
            publish_forward(tx, &row.target_id, &environment.id).await?;
        }
    }
    Ok(())
}

/// A move that ends: a healthy one's forward stays, leading to where the environment runs now; any other's
/// goes.
pub async fn move_ended(tx: &Tx<'_>, deployment: &str, healthy: bool) -> Result<(), Failure> {
    let Some(row) = of_move(tx, deployment).await? else { return Ok(()) };
    if healthy {
        let sql = "UPDATE forwards SET deployment_id = NULL WHERE target_id = ? AND environment_id = ?";
        tx.run(sql, values![&row.target_id, &row.environment_id]).await?;
        return Ok(());
    }
    remove(tx, &row.target_id, &row.environment_id).await
}

/// The addresses whose `X-Forwarded-For` a target running an environment believes: what each forward of it said
/// the edge saw, and its source's routing addresses.
pub async fn believed(tx: &Tx<'_>, environment: &str, running_on: &str) -> Result<BTreeSet<String>, Failure> {
    let mut addresses = BTreeSet::new();
    for row in forwards_of(tx, environment).await?.into_iter().filter(|row| row.target_id != running_on) {
        let from: Vec<String> =
            row.reported_from_json.as_deref().map(serde_json::from_str).transpose()?.unwrap_or_default();
        let routing = facts_of_id(tx, &row.target_id).await?.and_then(|facts| facts.routing_addresses);
        let all = from.into_iter().chain(routing.unwrap_or_default());
        addresses.extend(all.filter_map(|address| address.parse::<IpAddr>().ok().map(|address| address.to_string())));
    }
    Ok(addresses)
}

/// Why the addresses believed for an environment would be more than a route holds.
async fn within_believed(tx: &Tx<'_>, environment: &str, running_on: &str) -> Result<Result<(), String>, Failure> {
    let believed = believed(tx, environment, running_on).await?;
    if believed.len() <= ROUTING_ADDRESSES {
        return Ok(Ok(()));
    }
    let mut names = Vec::new();
    for row in forwards_of(tx, environment).await? {
        if let Some(target) = target_by_id(tx, &row.target_id).await? {
            names.push(target.name);
        }
    }
    Ok(Err(format!(
        "it would be forwarded from {} addresses, more than a route believes ({ROUTING_ADDRESSES}): {} forward it",
        believed.len(),
        names.join(", ")
    )))
}

/// The attempts of an environment's certificates, by host.
pub async fn attempts(tx: &Tx<'_>, environment: &str) -> Result<BTreeMap<String, u64>, Failure> {
    let mut attempts = BTreeMap::new();
    for mut row in
        tx.all("SELECT host, attempt FROM certificate_attempts WHERE environment_id = ?", values![environment]).await?
    {
        attempts.insert(row.take::<String>("host")?, u64::try_from(row.take::<i64>("attempt")?).unwrap_or(0));
    }
    Ok(attempts)
}

/// What a move waits for of its source's forward.
#[derive(Debug, PartialEq, Eq)]
pub enum Gate {
    /// It forwards, or its source is not heard from and is not waited for.
    Ready,
    Waiting,
    /// Why the move cannot go on.
    Failed(String),
}

/// How a move's forward stands at the generation last written: `Ready` once its source says it forwards it.
pub async fn gate(tx: &Tx<'_>, host: &Host, forward: &ForwardRow) -> Result<Gate, Failure> {
    let source = target_by_id(tx, &forward.target_id).await?;
    let name = source.as_ref().map_or(forward.target_id.clone(), |source| source.name.clone());
    if forward.reported_generation.is_some_and(|generation| generation >= forward.generation) {
        match forward.reported_state.as_deref() {
            Some("forwarding") => {
                let destination = leading_target(tx, forward).await?;
                if let Err(why) = within_believed(tx, &forward.environment_id, &destination).await? {
                    return Ok(Gate::Failed(why));
                }
                return Ok(Gate::Ready);
            }
            Some("refused") => {
                let edge = match target_by_id(tx, &leading_target(tx, forward).await?).await? {
                    Some(target) => edge_of(&target)?.map(|edge| edge.url).unwrap_or_default(),
                    None => String::new(),
                };
                let why = forward.reported_message.clone().unwrap_or_default();
                return Ok(Gate::Failed(format!("{name}'s proxy cannot reach {edge}: {why}")));
            }
            _ => {}
        }
    }
    let sql = "SELECT coalesce(last_seen_at, enrolled_at) AS seen_at FROM agents WHERE target_id = ?";
    let seen: Option<i64> = match tx.get(sql, values![&forward.target_id]).await? {
        Some(mut row) => Some(row.take("seen_at")?),
        None => None,
    };
    let since = |at: i64| (tx.now - at.max(host.started_at)) / SECOND;
    let connected = seen.is_some_and(|seen| tx.now - seen < AGENT_CONNECTED);
    // A machine that is gone holds nothing back: it forwards, then stops, when it next connects.
    if !connected && since(seen.unwrap_or(0).max(forward.written_at)) > TARGET_GONE_SECONDS {
        return Ok(Gate::Ready);
    }
    if connected && since(forward.written_at) > TARGET_GONE_SECONDS {
        return Ok(Gate::Failed(format!("{name} did not say whether it forwards")));
    }
    Ok(Gate::Waiting)
}

/// A move's error for a forward that cannot be had.
pub fn unavailable(detail: String) -> telorun_deploy_protocol::shapes::DeploymentError {
    deployments::outcome(OutcomeCode::RoutingUnavailable, detail)
}

/// What a target's agent says of a forward, in the transaction of its report. What the store does not want, or
/// wants below what the agent holds, is sent again above it.
pub async fn take_report(
    tx: &Tx<'_>,
    keys: &DataKeys,
    target: &str,
    observed: &ObservedForward,
) -> Result<Option<DeploymentRow>, Failure> {
    let id = &observed.environment_id;
    let generation = i64::try_from(observed.generation).unwrap_or(i64::MAX - 1);
    let item = Item { target, kind: ItemKind::Forward, id };
    let Some(row) = forward_of(tx, target, id).await? else {
        let held = item_of(tx, target, ItemKind::Forward, id).await?;
        if held.as_ref().is_none_or(|held| held.present || held.generation < generation) {
            let absent = AbsentForward { environment_id: id.clone(), generation: 1 };
            let above = held.map_or(generation, |held| held.generation.max(generation));
            put_item(tx, &item, false, &DesiredForward::Absent(absent), above).await?;
        }
        return Ok(None);
    };
    if generation > row.generation || (observed.relation != Relation::Current && generation >= row.generation) {
        let sql = "UPDATE forwards SET generation = ? WHERE target_id = ? AND environment_id = ?";
        tx.run(sql, values![generation, target, id]).await?;
        // Put again, above what the agent holds.
        publish_forward(tx, target, id).await?;
        return Ok(None);
    }
    if observed.relation != Relation::Current || generation < row.generation {
        return Ok(None);
    }
    let from = serde_json::to_string(&observed.from)?;
    let changed_from = row.reported_from_json.as_deref() != Some(from.as_str());
    tx.run(
        "UPDATE forwards SET reported_generation = ?, reported_state = ?, reported_from_json = ?, \
         reported_message = ? WHERE target_id = ? AND environment_id = ?",
        values![generation, observed.state.as_str(), &from, &observed.message, target, id],
    )
    .await?;
    if changed_from && observed.state == ForwardState::Forwarding {
        // Believed where the environment runs, and where its move puts it.
        super::publication::publish_environment(tx, keys, id).await?;
    }
    tx.wake(DEPLOYMENTS_TOPIC);
    let Some(deployment) = &row.deployment_id else { return Ok(None) };
    let deployment: Option<DeploymentRow> = by_id(tx, deployment).await?;
    Ok(deployment.filter(|one| one.finished_at.is_none() && row.routes_written))
}

/// Whether a target's forward of an environment is refused, as an address's error.
pub fn refusal(row: &ForwardRow) -> Option<AddressError> {
    (row.reported_state.as_deref() == Some("refused")).then(|| {
        let message = "The address cannot be forwarded to where its environment runs now.";
        address_error(OutcomeCode::RoutingUnavailable, message, row.reported_message.as_deref())
    })
}

/// Whether a deployment is a move whose forward has its routes and waits for its source.
pub async fn waits_for_source(tx: &Tx<'_>, row: &DeploymentRow) -> Result<Option<ForwardRow>, Failure> {
    if row.trigger_name != Trigger::Drain.as_str() {
        return Ok(None);
    }
    Ok(of_move(tx, &row.id).await?.filter(|forward| forward.routes_written))
}

// ---- the names, asked of the DNS

const LEASE: &str = "forwards";

/// The name a forwarded host is asked by: one of a family by a label of its own.
fn asked_name(host: &str) -> String {
    match host.strip_prefix("*.") {
        Some(rest) => format!("telo.{rest}"),
        None => host.to_owned(),
    }
}

/// Asks the DNS where each forwarded name that is due leads, and lets go of those that lead elsewhere for long
/// enough; by one replica at a time.
pub async fn tend(host: &Host, holder: &str) -> Result<(), Failure> {
    let store = &host.store;
    let rows = in_read!(store, tx => due(&tx).await)?;
    if rows.is_empty() {
        return Ok(());
    }
    let Some(lease) = claim(store, LEASE, holder, FORWARD_LEASE).await? else { return Ok(()) };
    let rows = in_read!(store, tx => due(&tx).await)?;
    for mut row in rows {
        let (target, environment, address): (String, String, String) =
            (row.take("target_id")?, row.take("environment_id")?, row.take("address")?);
        let name = asked_name(address.strip_prefix("host:").unwrap_or_default());
        let found = host.resolver.addresses(&name).await;
        if let Err(why) = &found {
            tracing::warn!(name, reason = why, "where a forwarded name leads could not be told");
        }
        in_write!(store, tx => {
            guard(&tx, &lease).await?;
            checked(&tx, host, &target, &environment, &address, found.as_ref().ok()).await
        })?;
    }
    release(store, &lease).await
}

/// The forwarded names whose check is due, those never checked first.
async fn due(tx: &Tx<'_>) -> Result<Vec<crate::store::Row>, Failure> {
    let sql = "SELECT r.target_id AS target_id, r.environment_id AS environment_id, r.address AS address FROM \
               forward_routes r JOIN forwards f ON f.target_id = r.target_id AND f.environment_id = r.environment_id \
               WHERE f.routes_written = 1 AND r.address LIKE 'host:%' AND (r.checked_at IS NULL OR r.checked_at <= ?) \
               ORDER BY r.checked_at LIMIT ?";
    tx.all(sql, values![tx.now - FORWARD_CHECK_EVERY, FORWARD_CHECKS]).await
}

/// Writes what a check of a forwarded name found: whether it leads here, since when it has not, and the forward
/// lets go of it once that has lasted longer than any answer for it may be kept.
async fn checked(
    tx: &Tx<'_>,
    host: &Host,
    source: &str,
    environment: &str,
    address: &str,
    found: Option<&(Vec<IpAddr>, u32)>,
) -> Result<(), Failure> {
    let rest = "WHERE target_id = ? AND environment_id = ? AND address = ?";
    let Some(route) = select_one::<ForwardRouteRow>(tx, rest, values![source, environment, address]).await? else {
        return Ok(());
    };
    let Some(forward) = forward_of(tx, source, environment).await? else { return Ok(()) };
    let Some((addresses, ttl)) = found else {
        // A failed lookup changes nothing.
        tx.run(
            "UPDATE forward_routes SET checked_at = ? WHERE target_id = ? AND environment_id = ? AND address = ?",
            values![tx.now, source, environment, address],
        )
        .await?;
        return Ok(());
    };
    let parsed = |of: Option<Vec<String>>| -> BTreeSet<IpAddr> {
        of.unwrap_or_default().iter().filter_map(|one| one.parse().ok()).collect()
    };
    let Some(here) = facts_of_id(tx, source).await?.and_then(|facts| facts.routing_addresses) else {
        // Behind a proxy where its records point is not known: never judged.
        tx.run(
            "UPDATE forward_routes SET checked_at = ?, resolves_here = NULL WHERE target_id = ? AND \
            environment_id = ? AND address = ?",
            values![tx.now, source, environment, address],
        )
        .await?;
        return Ok(());
    };
    let here = parsed(Some(here));
    let leading = leading_target(tx, &forward).await?;
    let there = parsed(facts_of_id(tx, &leading).await?.and_then(|facts| facts.routing_addresses));
    let away = addresses.iter().all(|address| !here.contains(address) || there.contains(address));
    let longest = route.longest_ttl.max(i64::from(*ttl));
    let away_since = if away { Some(route.away_since.unwrap_or(tx.now)) } else { None };
    let arrived = !addresses.is_empty() && addresses.iter().all(|address| there.contains(address));
    tx.run(
        "UPDATE forward_routes SET checked_at = ?, resolves_here = ?, away_since = ?, longest_ttl = ?, seen_there = ? \
         WHERE target_id = ? AND environment_id = ? AND address = ?",
        values![
            tx.now,
            i64::from(!away),
            away_since,
            longest,
            route.seen_there || arrived,
            source,
            environment,
            address
        ],
    )
    .await?;
    if arrived && !route.seen_there {
        try_certificate_again(tx, host, environment, &leading, address).await?;
    }
    let moved = away_since.is_some_and(|since| tx.now - since >= longest * SECOND + FORWARD_SETTLE);
    if moved && forward.deployment_id.is_none() {
        tx.run(
            "DELETE FROM forward_routes WHERE target_id = ? AND environment_id = ? AND address = ?",
            values![source, environment, address],
        )
        .await?;
        let left = "SELECT 1 AS found FROM forward_routes WHERE target_id = ? AND environment_id = ?";
        if !tx.exists(left, values![source, environment]).await? {
            return remove(tx, source, environment).await;
        }
        publish_forward(tx, source, environment).await?;
    }
    Ok(())
}

/// A name that leads to where its environment runs now has its certificate tried again there at once, where it is
/// had from a public authority and is not ready.
async fn try_certificate_again(
    tx: &Tx<'_>,
    host: &Host,
    environment: &str,
    running_on: &str,
    address: &str,
) -> Result<(), Failure> {
    let Some(name) = address.strip_prefix("host:") else { return Ok(()) };
    let routes = routes_on(tx, running_on, environment).await?;
    let acme = routes.iter().any(|route| {
        matches!(&route.at, RouteAddress::Host(at) if at.host == name) && route.certificate == CertificatePolicy::Acme
    });
    if !acme {
        return Ok(());
    }
    let sql = "SELECT observed_json FROM environment_observations WHERE environment_id = ?";
    let ready = match tx.get(sql, values![environment]).await? {
        Some(mut row) => {
            let observed: ObservedEnvironment = serde_json::from_str(&row.take::<String>("observed_json")?)?;
            observed.routes.iter().any(|route| {
                matches!(&route.at, RouteAddress::Host(at) if at.host == name) && route.tls == TlsState::Ready
            })
        }
        None => false,
    };
    if ready {
        return Ok(());
    }
    tx.run(
        "INSERT INTO certificate_attempts (environment_id, host, attempt) VALUES (?, ?, 1) ON CONFLICT \
         (environment_id, host) DO UPDATE SET attempt = certificate_attempts.attempt + 1",
        values![environment, name],
    )
    .await?;
    super::publication::publish_environment(tx, &host.keys, environment).await
}

/// The forwards a target makes, for its view: how many addresses it still forwards, each until it has led elsewhere
/// for longer than its longest answer is kept, plus `FORWARD_SETTLE` — what `listForwards` lists.
pub async fn forwarding_counts(tx: &Tx<'_>, targets: &[String]) -> Result<BTreeMap<String, i64>, Failure> {
    let mut counts = BTreeMap::new();
    for target in targets {
        let sql = "SELECT count(*) AS found FROM forward_routes r JOIN forwards f ON f.target_id = r.target_id AND \
                   f.environment_id = r.environment_id WHERE r.target_id = ? AND f.routes_written = 1";
        let found = match tx.get(sql, values![target]).await? {
            Some(mut row) => row.take::<i64>("found")?,
            None => 0,
        };
        counts.insert(target.clone(), found);
    }
    Ok(counts)
}

/// Every route of a target's forwards, by environment and address, from `after` on; what a page of
/// `listForwards` is made of.
pub async fn routes_of_target(
    tx: &Tx<'_>,
    target: &str,
    after: Option<(&str, &str)>,
    limit: i64,
) -> Result<Vec<(ForwardRow, ForwardRouteRow)>, Failure> {
    let rest = match after {
        Some(_) => {
            "WHERE target_id = ? AND (environment_id > ? OR (environment_id = ? AND address > ?)) \
                    ORDER BY environment_id, address LIMIT ?"
        }
        None => "WHERE target_id = ? ORDER BY environment_id, address LIMIT ?",
    };
    let values = match after {
        Some((environment, address)) => values![target, environment, environment, address, limit],
        None => values![target, limit],
    };
    let routes: Vec<ForwardRouteRow> = select(tx, rest, values).await?;
    let mut rows = Vec::new();
    for route in routes {
        if let Some(forward) = forward_of(tx, target, &route.environment_id).await?.filter(|row| row.routes_written) {
            rows.push((forward, route));
        }
    }
    Ok(rows)
}

/// The forward of a move a store restored after it records what the move would have had: the routes it last
/// published on the source.
pub async fn adopted_elsewhere(tx: &Tx<'_>, environment: &str, source: &str, destination: &str) -> Result<(), Failure> {
    let (Some(source), Some(destination)) = (target_by_id(tx, source).await?, target_by_id(tx, destination).await?)
    else {
        return Ok(());
    };
    let environment = environment_by_id(tx, environment).await?;
    begin(tx, &environment, &source, &destination, None).await.map(drop)
}

/// The routes of a forward, as `routes_of_target` reads them, in the order of their addresses.
pub fn route_address(row: &ForwardRouteRow) -> Result<RouteAddress, Failure> {
    Ok(serde_json::from_str(&row.at_json)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_edge_on_loopback_or_none_is_no_edge_another_machine_is_sent_to() {
        let edge = |url: &str| Some(EdgeEndpoint { url: url.to_owned(), ca: None });
        assert!(reachable("eu-2", None).unwrap_err().contains("eu-2's machine runs no proxy"));
        for loopback in ["http://127.0.0.1:8080", "http://[::1]:8080", "http://localhost:8080"] {
            let why = reachable("eu-2", edge(loopback)).unwrap_err();
            assert!(
                why.contains("only, which another machine cannot reach") && why.contains("--behind-proxy"),
                "{why}"
            );
        }
        assert!(reachable("eu-2", edge("http://10.0.0.5:8080")).is_ok());
        assert!(reachable("eu-2", edge("https://198.51.100.7")).is_ok());
        assert_eq!(asked_name("*.shop.eu.example.com"), "telo.shop.eu.example.com");
    }
}
