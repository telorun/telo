//! Shares (`telo run --share`): an account's stable public addresses for runs on its own machine, in the store. A
//! share is pinned to the target whose share relays serve it, its hosts under that target's default base domain;
//! that target's agent is sent one `share` item per share, leading every host to the relay replica it is assigned
//! to. The relay (`telo-control-plane relay`, another process over the same store) connects, renews and releases
//! shares through the functions here, and registers itself. No Node twin.

use std::collections::BTreeMap;
use std::net::SocketAddr;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use telo_agent_protocol::{
    AbsentShare, DesiredShare, ObservedShare, PresentShare, SessionRouteState, SHARES_FEATURE,
};
use telo_sessions::directory::addresses::Listener;
use telorun_deploy_protocol::shapes::{TargetCapability, TargetCapabilityStatus};

use super::desired_items::{item_of, put_item, Item, ItemKind};
use super::placements::{facts_of, Facts};
use super::rows::TargetRow;
use crate::bounds::{
    SECOND, SHARE_HOSTS, SHARE_LEASE, SHARE_RELAY_KEPT, SHARE_RETENTION_SECONDS, SHARES_PER_OWNER, SHARES_TENDED,
    TUNNELS_PER_RELAY,
};
use crate::error::Failure;
use crate::host::{Host, ShareSettings};
use crate::random::random_hex;
use crate::store::records::{insert, select, select_one};
use crate::store::Tx;
use crate::{record, values};

/// How long a share's id is: 12 of `a-z` and `0-9`.
pub const SHARE_ID_LENGTH: usize = 12;
const LEASE: &str = "shares";

record! {
    pub struct ShareRow of "shares" {
        id: String,
        owner_id: String,
        name: String,
        application: String,
        target_id: String,
        base_domain: String,
        epoch: i64,
        connected_at: Option<i64>,
        lease_expires_at: Option<i64>,
        relay_id: Option<String>,
        ports_json: String,
        routes_json: String,
        created_at: i64,
    }
}

record! {
    pub struct RelayRow of "share_relays" {
        id: String,
        target_id: String,
        address: String,
        lease_expires_at: i64,
        created_at: i64,
    }
}

/// A port a run shares, and the secondary hosts (`<label>--<port>-<id>.<base domain>`) it announced for it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SharedPort {
    pub port: u16,
    pub hosts: Vec<String>,
}

/// Why the ports a tunnel announced cannot be the share's, or nothing where they can: every secondary host is
/// `<label>--<port>-<id>.<base domain>` for a port it is announced with — `label` a DNS label holding no `--` and
/// the whole first label at most 63 characters — and the share has at most `SHARE_HOSTS` hosts, its tunnel's and
/// one per port among them.
pub fn ports_problem(share_id: &str, base_domain: &str, ports: &[SharedPort]) -> Option<String> {
    let mut count = 1 + ports.len();
    for shared in ports {
        if shared.port == 0 {
            return Some("port 0 is no port".to_owned());
        }
        let suffix = format!("--{}-{share_id}.{base_domain}", shared.port);
        for host in &shared.hosts {
            let label = host.strip_suffix(&suffix);
            let fits = label.is_some_and(|label| {
                let first = label.len() + suffix.len() - base_domain.len() - 1;
                !label.is_empty()
                    && first <= 63
                    && !label.contains("--")
                    && !label.starts_with('-')
                    && !label.ends_with('-')
                    && label.bytes().all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
            });
            if !fits {
                return Some(format!(
                    "the host {host} is not a secondary host of this share's port {}: <label>--{}-{share_id}.{base_domain}",
                    shared.port, shared.port
                ));
            }
        }
        count += shared.hosts.len();
    }
    (count > SHARE_HOSTS).then(|| format!("a share has at most {SHARE_HOSTS} hosts, and these ports make {count}"))
}

impl ShareRow {
    /// Its connection's lease is running.
    pub fn connected(&self, now: i64) -> bool {
        self.lease_expires_at.is_some_and(|until| until > now)
    }

    /// The latest of its creation, its last connect and the end of its last connection.
    pub fn last_active_at(&self, now: i64) -> i64 {
        let ended = self.lease_expires_at.filter(|until| *until <= now);
        [Some(self.created_at), self.connected_at, ended].into_iter().flatten().max().unwrap_or(self.created_at)
    }

    /// The ports its last run shares, lowest first, each with the secondary hosts it announced.
    pub fn ports(&self) -> Result<Vec<SharedPort>, Failure> {
        Ok(serde_json::from_str(&self.ports_json)?)
    }

    /// Its tunnel's host, `<id>.<base domain>`.
    pub fn tunnel_host(&self) -> String {
        format!("{}.{}", self.id, self.base_domain)
    }

    /// Every host it has: its tunnel's, then each port's own followed by the secondary hosts announced for it.
    pub fn hosts(&self) -> Result<Vec<String>, Failure> {
        let mut hosts = vec![self.tunnel_host()];
        for shared in self.ports()? {
            hosts.push(format!("{}-{}.{}", shared.port, self.id, self.base_domain));
            hosts.extend(shared.hosts);
        }
        Ok(hosts)
    }

    /// The share's document, as `POST /v1/shares` answers it, its addresses written as its target's edge answers.
    pub fn document(&self, listener: &Listener) -> Value {
        let (id, base) = (&self.id, &self.base_domain);
        json!({
            "id": id,
            "name": self.name,
            "application": self.application,
            "publicUrlTemplate": listener.origin(&format!("{{port}}-{id}.{base}")),
            "publicUrlSecondaryTemplate": listener.origin(&format!("{{label}}--{{port}}-{id}.{base}")),
            "tunnelUrl": format!("{}/v1/shares/{id}/tunnel", listener.origin(&format!("{id}.{base}")).replacen("http", "ws", 1)),
        })
    }
}

// ---- targets

/// Whether a target routes the hosts of shares, as its agent says: only under its default base domain.
pub fn shares_capability(target: &TargetRow, facts: Option<&Facts>) -> TargetCapability {
    let unavailable = |message: &str| TargetCapability {
        status: TargetCapabilityStatus::Unavailable,
        code: Some("shares_unavailable".to_owned()),
        message: message.to_owned(),
    };
    if target.default_base_domain.is_none() {
        return unavailable("no base domain");
    }
    match facts.and_then(|facts| facts.capabilities.get(SHARES_FEATURE)) {
        Some(capability) => capability.clone(),
        None => unavailable("its agent routes no shares"),
    }
}

/// The relays of a target whose lease runs, by id.
async fn live_relays(tx: &Tx<'_>, target: &str) -> Result<Vec<RelayRow>, Failure> {
    select(tx, "WHERE target_id = ? AND lease_expires_at > ? ORDER BY id", values![target, tx.now]).await
}

/// Whether a target's agent reads `share` items.
async fn agent_speaks_shares(tx: &Tx<'_>, target: &str) -> Result<bool, Failure> {
    let Some(mut row) = tx.get("SELECT features_json FROM agents WHERE target_id = ?", values![target]).await? else {
        return Ok(false);
    };
    let features: Vec<String> = serde_json::from_str(&row.take::<String>("features_json")?)?;
    Ok(features.iter().any(|feature| feature == SHARES_FEATURE))
}

/// Why a target serves no shares now, or nothing where it does: a live relay serves it, its capability `shares`
/// is available and its agent reads `share` items.
pub async fn why_not_served(tx: &Tx<'_>, target: &TargetRow) -> Result<Option<String>, Failure> {
    if target.deleted_at.is_some() {
        return Ok(Some(format!("{} is deleted", target.name)));
    }
    if live_relays(tx, &target.id).await?.is_empty() {
        return Ok(Some(format!("no share relay serves {}", target.name)));
    }
    let capability = shares_capability(target, facts_of(target)?.as_ref());
    if capability.status != TargetCapabilityStatus::Available {
        let code = capability.code.unwrap_or_else(|| "shares_unavailable".to_owned());
        return Ok(Some(format!("{} serves no shares ({code}: {})", target.name, capability.message)));
    }
    if !agent_speaks_shares(tx, &target.id).await? {
        return Ok(Some(format!("the agent of {} is of a release that routes no shares; update it", target.name)));
    }
    Ok(None)
}

/// The target a new share is pinned to: of the targets a live relay serves that serve shares, the local one where it
/// is among them, else the oldest. `Err` says why no share can be made now, and what to do.
pub async fn share_target(tx: &Tx<'_>) -> Result<Result<TargetRow, String>, Failure> {
    let served = "WHERE deleted_at IS NULL AND id IN (SELECT target_id FROM share_relays WHERE lease_expires_at > ?) \
                  ORDER BY local DESC, created_at, id";
    let targets: Vec<TargetRow> = select(tx, served, values![tx.now]).await?;
    let mut first_why = None;
    for target in targets {
        match why_not_served(tx, &target).await? {
            None => return Ok(Ok(target)),
            Some(why) => {
                first_why.get_or_insert(why);
            }
        }
    }
    Ok(Err(match first_why {
        None => "No share relay runs for this control plane. Its operator starts one with `telo-control-plane relay`."
            .to_owned(),
        Some(why) => format!("This control plane offers no shares now: {why}. Its operator makes it serve them."),
    }))
}

/// `features.shares` of the runner protocol, present only while a share can be made.
pub async fn feature(tx: &Tx<'_>, host: &Host) -> Result<Option<Value>, Failure> {
    if share_target(tx).await?.is_err() {
        return Ok(None);
    }
    Ok(Some(json!({
        "maxPerOwner": SHARES_PER_OWNER,
        "maxConnectedPerOwner": max_connected_per_owner(&host.shares),
        "retentionSeconds": SHARE_RETENTION_SECONDS,
    })))
}

/// The most shares one account holds connected at once.
pub fn max_connected_per_owner(settings: &ShareSettings) -> u64 {
    settings.max_connected_per_owner.unwrap_or(SHARES_PER_OWNER)
}

// ---- records

pub async fn share_by_id(tx: &Tx<'_>, id: &str) -> Result<Option<ShareRow>, Failure> {
    select_one(tx, "WHERE id = ?", values![id]).await
}

/// The owner's share `id`; another's, a deleted or an unknown one is none.
pub async fn owned(tx: &Tx<'_>, owner: &str, id: &str) -> Result<Option<ShareRow>, Failure> {
    select_one(tx, "WHERE id = ? AND owner_id = ?", values![id, owner]).await
}

pub async fn share_of_name(tx: &Tx<'_>, owner: &str, name: &str) -> Result<Option<ShareRow>, Failure> {
    select_one(tx, "WHERE owner_id = ? AND name = ?", values![owner, name]).await
}

/// The owner's shares, newest activity first, ties by id.
pub async fn shares_of(tx: &Tx<'_>, owner: &str) -> Result<Vec<ShareRow>, Failure> {
    let mut rows: Vec<ShareRow> = select(tx, "WHERE owner_id = ? ORDER BY id", values![owner]).await?;
    rows.sort_by_key(|row| std::cmp::Reverse(row.last_active_at(tx.now)));
    Ok(rows)
}

pub async fn count_of_owner(tx: &Tx<'_>, owner: &str) -> Result<i64, Failure> {
    match tx.get("SELECT count(*) AS held FROM shares WHERE owner_id = ?", values![owner]).await? {
        Some(mut row) => row.take("held"),
        None => Ok(0),
    }
}

/// A new id from the one namespace of hosts: never a session's, share's or environment's before.
async fn new_share_id(tx: &Tx<'_>) -> Result<String, Failure> {
    super::labels::mint(tx, || super::slugs::random_label(SHARE_ID_LENGTH)).await
}

/// Makes the owner's share `name` on `target`, assigned to its least loaded relay, and asks its agent to route it.
pub async fn create(
    tx: &Tx<'_>,
    owner: &str,
    name: &str,
    application: &str,
    target: &TargetRow,
) -> Result<ShareRow, Failure> {
    let base_domain =
        target.default_base_domain.clone().ok_or_else(|| Failure::internal("a share target without a domain"))?;
    let mut row = ShareRow {
        id: new_share_id(tx).await?,
        owner_id: owner.to_owned(),
        name: name.to_owned(),
        application: application.to_owned(),
        target_id: target.id.clone(),
        base_domain,
        epoch: 0,
        connected_at: None,
        lease_expires_at: None,
        relay_id: None,
        ports_json: "[]".to_owned(),
        routes_json: "[]".to_owned(),
        created_at: tx.now,
    };
    row.relay_id = least_loaded(tx, &target.id).await?.map(|relay| relay.id);
    insert(tx, &row, "").await?;
    publish(tx, &row).await?;
    Ok(row)
}

/// The live relay of a target with the fewest connected shares, ties by id.
async fn least_loaded(tx: &Tx<'_>, target: &str) -> Result<Option<RelayRow>, Failure> {
    let relays = live_relays(tx, target).await?;
    let mut loads = BTreeMap::new();
    let sql = "SELECT relay_id, count(*) AS connected FROM shares WHERE target_id = ? AND lease_expires_at > ? \
               AND relay_id IS NOT NULL GROUP BY relay_id";
    for mut row in tx.all(sql, values![target, tx.now]).await? {
        loads.insert(row.take::<String>("relay_id")?, row.take::<i64>("connected")?);
    }
    Ok(relays.into_iter().min_by_key(|relay| (loads.get(&relay.id).copied().unwrap_or(0), relay.id.clone())))
}

/// Renders the share's item from the model: every host of its last ports, to the relay it is assigned to. With no
/// relay to lead to, what its agent holds stays.
pub async fn publish(tx: &Tx<'_>, row: &ShareRow) -> Result<(), Failure> {
    let Some(relay_id) = &row.relay_id else { return Ok(()) };
    let Some(relay) = select_one::<RelayRow>(tx, "WHERE id = ?", values![relay_id]).await? else { return Ok(()) };
    let item = DesiredShare::Present(PresentShare {
        share_id: row.id.clone(),
        generation: 0,
        hosts: row.hosts()?,
        upstream: relay.address,
    });
    put_item(tx, &Item { target: &row.target_id, kind: ItemKind::Share, id: &row.id }, true, &item, 0).await?;
    Ok(())
}

/// Deletes a share: its id stays in `labels`, and its target's agent is asked to let its hosts go.
pub async fn delete(tx: &Tx<'_>, row: &ShareRow) -> Result<(), Failure> {
    tx.run("DELETE FROM shares WHERE id = ?", values![&row.id]).await?;
    if item_of(tx, &row.target_id, ItemKind::Share, &row.id).await?.is_some() {
        let item = DesiredShare::Absent(AbsentShare { share_id: row.id.clone(), generation: 0 });
        put_item(tx, &Item { target: &row.target_id, kind: ItemKind::Share, id: &row.id }, false, &item, 0).await?;
    }
    Ok(())
}

/// Deletes every share of an account, as its removal does.
pub async fn delete_all_of_owner(tx: &Tx<'_>, owner: &str) -> Result<(), Failure> {
    for row in select::<ShareRow>(tx, "WHERE owner_id = ? ORDER BY id", values![owner]).await? {
        delete(tx, &row).await?;
    }
    Ok(())
}

// ---- the relay's half

/// Registers a relay replica at `address` (an IP literal and a port its target's router reaches) for `target`,
/// or renews the one there: its lease runs `SHARE_LEASE` from now. Answers its id.
pub async fn register_relay(tx: &Tx<'_>, address: SocketAddr, target: &str) -> Result<String, Failure> {
    if address.port() == 0 {
        return Err(Failure::internal("a share relay at port 0"));
    }
    let address = address.to_string();
    let held: Option<RelayRow> = select_one(tx, "WHERE address = ?", values![&address]).await?;
    if let Some(held) = held {
        let sql = "UPDATE share_relays SET target_id = ?, lease_expires_at = ? WHERE id = ?";
        tx.run(sql, values![target, tx.now + SHARE_LEASE, &held.id]).await?;
        return Ok(held.id);
    }
    let relay = RelayRow {
        id: format!("rly_{}", random_hex()?),
        target_id: target.to_owned(),
        address,
        lease_expires_at: tx.now + SHARE_LEASE,
        created_at: tx.now,
    };
    insert(tx, &relay, "").await?;
    Ok(relay.id)
}

/// What a tunnel's first message asks for: a share, the epoch it presents (none on a run's first connect), and the
/// relay holding it.
pub struct Connect<'a> {
    pub share_id: &'a str,
    pub epoch: Option<i64>,
    pub relay_id: &'a str,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Connected {
    /// The epoch the tunnel holds now.
    Connected { epoch: i64 },
    /// No such share: unknown or deleted.
    Gone,
    /// The epoch presented is not the share's: another run took it over.
    Superseded,
    /// Its owner holds as many shares connected as allowed.
    OwnerLimit,
    /// The relay holds as many tunnels as it may.
    Capacity,
    /// The relay is not registered, or its lease lapsed.
    RelayUnknown,
}

/// The fence, in one write: moves the epoch (or checks it), sets the connection and its lease, and holds the
/// relay's and the owner's limits of connected shares, the share itself not counted. A relay holding a tunnel of a
/// share assigned elsewhere takes the share's hosts over.
pub async fn connect(tx: &Tx<'_>, settings: &ShareSettings, asked: &Connect<'_>) -> Result<Connected, Failure> {
    let Some(row) = share_by_id(tx, asked.share_id).await? else { return Ok(Connected::Gone) };
    if asked.epoch.is_some_and(|epoch| epoch != row.epoch) {
        return Ok(Connected::Superseded);
    }
    let relay: Option<RelayRow> =
        select_one(tx, "WHERE id = ? AND lease_expires_at > ?", values![asked.relay_id, tx.now]).await?;
    if relay.is_none() {
        return Ok(Connected::RelayUnknown);
    }
    let count = |sql: &'static str, by: &str| {
        let values = values![by, &row.id, tx.now];
        async move {
            match tx.get(sql, values).await? {
                Some(mut row) => row.take::<i64>("connected"),
                None => Ok(0),
            }
        }
    };
    let on_relay = "SELECT count(*) AS connected FROM shares WHERE relay_id = ? AND id <> ? AND lease_expires_at > ?";
    if count(on_relay, asked.relay_id).await? >= TUNNELS_PER_RELAY {
        return Ok(Connected::Capacity);
    }
    let of_owner = "SELECT count(*) AS connected FROM shares WHERE owner_id = ? AND id <> ? AND lease_expires_at > ?";
    let most = i64::try_from(max_connected_per_owner(settings)).unwrap_or(i64::MAX);
    if count(of_owner, &row.owner_id).await? >= most {
        return Ok(Connected::OwnerLimit);
    }
    let epoch = asked.epoch.unwrap_or(row.epoch + 1);
    let sql = "UPDATE shares SET epoch = ?, connected_at = ?, lease_expires_at = ?, relay_id = ? WHERE id = ?";
    tx.run(sql, values![epoch, tx.now, tx.now + SHARE_LEASE, asked.relay_id, &row.id]).await?;
    if row.relay_id.as_deref() != Some(asked.relay_id) {
        publish(tx, &ShareRow { relay_id: Some(asked.relay_id.to_owned()), ..row }).await?;
    }
    Ok(Connected::Connected { epoch })
}

/// A lease a relay holds: a share, at the epoch its tunnel holds.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LeaseHold {
    pub share_id: String,
    pub epoch: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Renewal {
    Renewed,
    /// Deleted: the tunnel ends.
    Gone,
    /// Another run took it over: the tunnel is superseded.
    EpochMoved,
}

/// The batched renewal, in one write: the relay's own lease, and every share lease whose epoch still holds.
pub async fn renew(tx: &Tx<'_>, relay_id: &str, holds: &[LeaseHold]) -> Result<Vec<(LeaseHold, Renewal)>, Failure> {
    tx.run("UPDATE share_relays SET lease_expires_at = ? WHERE id = ?", values![tx.now + SHARE_LEASE, relay_id])
        .await?;
    let mut answered = Vec::with_capacity(holds.len());
    for hold in holds {
        let renewal = match share_by_id(tx, &hold.share_id).await? {
            None => Renewal::Gone,
            Some(row) if row.epoch != hold.epoch => Renewal::EpochMoved,
            Some(row) => {
                tx.run("UPDATE shares SET lease_expires_at = ? WHERE id = ?", values![tx.now + SHARE_LEASE, &row.id])
                    .await?;
                Renewal::Renewed
            }
        };
        answered.push((hold.clone(), renewal));
    }
    Ok(answered)
}

/// A clean close: the lease ends now, where the epoch still holds. True when it held and the share was connected.
pub async fn release(tx: &Tx<'_>, hold: &LeaseHold) -> Result<bool, Failure> {
    let sql = "UPDATE shares SET lease_expires_at = ? WHERE id = ? AND epoch = ? AND lease_expires_at > ?";
    Ok(tx.run(sql, values![tx.now, &hold.share_id, hold.epoch, tx.now]).await? == 1)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PortsTaken {
    Recorded,
    Gone,
    Superseded,
}

/// The ports a run shares, as its tunnel's last `ports` message names them with their secondary hosts, for the
/// tunnel holding `epoch`: the share's item holds their hosts from then on, until the share is deleted. Ports the
/// share cannot hold ([`ports_problem`]) are the caller's to refuse first; given here, they fail.
pub async fn take_ports(tx: &Tx<'_>, share_id: &str, epoch: i64, ports: &[SharedPort]) -> Result<PortsTaken, Failure> {
    let Some(row) = share_by_id(tx, share_id).await? else { return Ok(PortsTaken::Gone) };
    if row.epoch != epoch {
        return Ok(PortsTaken::Superseded);
    }
    if let Some(problem) = ports_problem(&row.id, &row.base_domain, ports) {
        return Err(Failure::internal(format!("ports a share cannot hold were taken: {problem}")));
    }
    let mut kept: Vec<SharedPort> = ports.to_vec();
    kept.sort_by_key(|shared| shared.port);
    let ports_json = serde_json::to_string(&kept)?;
    if ports_json != row.ports_json {
        tx.run("UPDATE shares SET ports_json = ? WHERE id = ?", values![&ports_json, &row.id]).await?;
        publish(tx, &ShareRow { ports_json, ..row }).await?;
    }
    Ok(PortsTaken::Recorded)
}

// ---- what agents say

/// How each host of its shares stands in a target's router: kept on the share, and an unprogrammed host logged with
/// its agent's reason once it becomes so.
pub async fn take_reports(tx: &Tx<'_>, target: &str, shares: &[ObservedShare]) -> Result<(), Failure> {
    for observed in shares {
        let held = "WHERE id = ? AND target_id = ?";
        let Some(row) = select_one::<ShareRow>(tx, held, values![&observed.share_id, target]).await? else {
            continue;
        };
        let before: Vec<Value> = serde_json::from_str(&row.routes_json)?;
        let was = |host: &str| {
            before.iter().find(|route| route["host"] == host).and_then(|route| route["state"].as_str().map(str::to_owned))
        };
        for route in &observed.routes {
            if route.state == SessionRouteState::Unprogrammed && was(&route.host).as_deref() != Some("unprogrammed") {
                let reason = route.reason.as_deref().unwrap_or("its agent says no reason");
                tracing::warn!(target, share = row.id, host = route.host, reason, "a share host is not routed");
            }
        }
        let routes = serde_json::to_string(&observed.routes)?;
        if routes != row.routes_json {
            tx.run("UPDATE shares SET routes_json = ? WHERE id = ?", values![&routes, &row.id]).await?;
        }
    }
    Ok(())
}

// ---- what time does

/// The shares' round, by one replica at a time (lease `shares`): shares assigned to a relay whose lease lapsed go
/// to the least loaded live relay of their target and their items are published again; shares not connected
/// `SHARE_RETENTION_SECONDS` after their last activity are deleted with their items; relays lapsed long ago that
/// hold no share are forgotten.
pub async fn tend(host: &Host, holder: &str) -> Result<(), Failure> {
    use crate::store::leases::{claim, guard, release};
    use crate::{in_read, in_write};
    let store = &host.store;
    let any = in_read!(store, tx => tx.exists("SELECT 1 AS found FROM share_relays LIMIT 1", values![]).await)?;
    let shares = in_read!(store, tx => tx.exists("SELECT 1 AS found FROM shares LIMIT 1", values![]).await)?;
    if !any && !shares {
        return Ok(());
    }
    let Some(lease) = claim(store, LEASE, holder, crate::bounds::FORWARD_LEASE).await? else { return Ok(()) };
    let ids: Vec<String> = in_read!(store, tx => {
        let rows = tx.all("SELECT id FROM shares ORDER BY id LIMIT ?", values![SHARES_TENDED]).await?;
        rows.into_iter().map(|mut row| row.take::<String>("id")).collect::<Result<Vec<_>, Failure>>()
    })?;
    for id in ids {
        in_write!(store, tx => {
            guard(&tx, &lease).await?;
            let Some(row) = share_by_id(&tx, &id).await? else { return Ok(()) };
            tend_one(&tx, row).await
        })?;
    }
    in_write!(store, tx => {
        guard(&tx, &lease).await?;
        let sql = "DELETE FROM share_relays WHERE lease_expires_at <= ? \
                   AND NOT EXISTS (SELECT 1 FROM shares WHERE shares.relay_id = share_relays.id)";
        tx.run(sql, values![tx.now - SHARE_RELAY_KEPT]).await?;
        Ok(())
    })?;
    release(store, &lease).await
}

async fn tend_one(tx: &Tx<'_>, row: ShareRow) -> Result<(), Failure> {
    if !row.connected(tx.now) && tx.now - row.last_active_at(tx.now) >= SHARE_RETENTION_SECONDS * SECOND {
        return delete(tx, &row).await;
    }
    let assigned_live = match &row.relay_id {
        Some(relay) => tx
            .exists("SELECT 1 AS found FROM share_relays WHERE id = ? AND lease_expires_at > ?", values![relay, tx.now])
            .await?,
        None => false,
    };
    if assigned_live {
        return Ok(());
    }
    let Some(relay) = least_loaded(tx, &row.target_id).await? else { return Ok(()) };
    tx.run("UPDATE shares SET relay_id = ? WHERE id = ?", values![&relay.id, &row.id]).await?;
    publish(tx, &ShareRow { relay_id: Some(relay.id), ..row }).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row() -> ShareRow {
        ShareRow {
            id: "q7m2x9k4p1z8".into(),
            owner_id: "acc_1".into(),
            name: "shop".into(),
            application: "Shop".into(),
            target_id: "tgt_1".into(),
            base_domain: "apps.example.com".into(),
            epoch: 3,
            connected_at: Some(5_000),
            lease_expires_at: Some(9_000),
            relay_id: None,
            ports_json: r#"[{"port":3000,"hosts":[]},{"port":8080,"hosts":["admin--8080-q7m2x9k4p1z8.apps.example.com"]}]"#.into(),
            routes_json: "[]".into(),
            created_at: 1_000,
        }
    }

    #[test]
    fn a_shares_activity_is_its_latest_connect_or_the_end_of_its_last_connection() {
        let row = row();
        assert!(row.connected(8_999) && !row.connected(9_000));
        assert_eq!((row.last_active_at(8_000), row.last_active_at(10_000)), (5_000, 9_000));
        let never = ShareRow { connected_at: None, lease_expires_at: None, ..row };
        assert_eq!(never.last_active_at(10_000), 1_000);
    }

    #[test]
    fn a_shares_hosts_are_its_tunnels_then_each_ports_own_and_announced() {
        let base = "apps.example.com";
        assert_eq!(
            row().hosts().unwrap(),
            [
                format!("q7m2x9k4p1z8.{base}"),
                format!("3000-q7m2x9k4p1z8.{base}"),
                format!("8080-q7m2x9k4p1z8.{base}"),
                format!("admin--8080-q7m2x9k4p1z8.{base}"),
            ]
        );
    }

    #[test]
    fn an_announced_hosts_label_is_one_dns_label_holding_no_double_hyphen() {
        // A host of another share, port or base domain, and the count, are the tunnel vectors' relay rows.
        let (id, base) = ("q7m2x9k4p1z8", "apps.example.com");
        let port = |host: String| vec![SharedPort { port: 8080, hosts: vec![host] }];
        assert_eq!(ports_problem(id, base, &port(format!("admin-api--8080-{id}.{base}"))), None);
        for wrong in [
            format!("--8080-{id}.{base}"),
            format!("-admin--8080-{id}.{base}"),
            format!("a--b--8080-{id}.{base}"),
            format!("Admin--8080-{id}.{base}"),
            format!("{}--8080-{id}.{base}", "a".repeat(45)),
        ] {
            assert!(ports_problem(id, base, &port(wrong.clone())).is_some(), "{wrong}");
        }
    }
}
