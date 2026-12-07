//! The desired state of a target as a paged change log: the rows changed after a cursor, in the order they
//! changed, or a listing from the start; held until something changes. No Node twin.

use std::sync::Arc;

use serde_json::{json, Value};
use telo_agent_protocol::bounds::{DESIRED_BYTES, DESIRED_HOLD, DESIRED_ITEMS};
use telo_agent_protocol::{
    AgentRelease, Protocol, UpdatePolicy, CONTROL_PLANE_HOSTS_FEATURE, DESKTOP_HOST_FEATURE, DIAGNOSTIC_LOCATIONS_FEATURE, EDGE_INTERMEDIATE_FEATURE, GENERATION, PUBLIC_LISTENER_FEATURE, SESSIONS_FEATURE,
    SHARES_FEATURE,
};
use telorun_deploy_protocol::shapes::TargetUpdate;
use telorun_http_transport::http::header::CONTENT_TYPE;
use tokio::time::Instant;

use super::{agent_of, AgentRow};
use crate::certificate_authority::certificates_in_effect;
use crate::error::Failure;
use crate::host::Host;
use crate::agents::RELEASES;
use crate::model::desired_items::{revision_of, target_topic, with_generation, ItemKind, ItemRow};
use crate::model::placements::any_target_by_id;
use crate::model::rows::TargetRow;
use crate::protocol::dispatch::unauthorized;
use crate::protocol::message::{Incoming, Outgoing};
use crate::sealing::sealing_key::sealing_key;
use crate::store::records::select;
use crate::store::Tx;
use crate::{in_read, values, VERSION};

/// The target, to an agent that is still its agent.
async fn target_of(tx: &Tx<'_>, agent: &AgentRow) -> Result<TargetRow, Failure> {
    agent_of(tx, &agent.id, &agent.secret_hash).await?.ok_or_else(unauthorized)?;
    // A deleted one is still its agent's, to be told to tear down.
    Ok(any_target_by_id(tx, &agent.target_id).await?.ok_or_else(unauthorized)?)
}

pub async fn poll(host: &Arc<Host>, incoming: Incoming, agent: AgentRow) -> Result<Outgoing, Failure> {
    let after = incoming.query().into_iter().find(|(name, _)| name == "after").map(|(_, value)| value);
    // Nothing of the request is kept while it waits.
    drop(incoming);
    let turn = host.polls.begin(&agent.id);
    let spoken = Spoken::of(&agent)?;
    let until = Instant::now() + DESIRED_HOLD;
    let topic = target_topic(&agent.target_id);
    loop {
        let mut waiter = host.store.wake().listen();
        let answer = in_read!(&host.store, tx => {
            let target = target_of(&tx, &agent).await?;
            let from = Cursor::read(&tx, after.as_deref(), &target).await?;
            answer(&tx, host, &target, &from, spoken).await
        })?;
        if let Some(body) = answer {
            return Ok(Outgoing::empty(200).header(CONTENT_TYPE, "application/json").body(body));
        }
        let left = until.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return Ok(Outgoing::empty(204));
        }
        tokio::select! {
            () = waiter.wait(&topic, left) => {}
            () = host.stopped() => return Ok(Outgoing::empty(204)),
            // Another poll of the same agent took its place.
            () = turn.replaced() => return Ok(Outgoing::empty(204)),
        }
    }
}

/// Where an answer begins, as the agent's `after` says.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Cursor {
    /// The rows changed after `counter`; `released` where it was read from another release, whose answer
    /// carries the new one at once.
    Delta { counter: i64, released: bool },
    /// The scan from the start, past `position`, begun at `start`: a marker before that is of nothing named.
    Listing { position: i64, start: i64 },
}

impl Cursor {
    async fn read(tx: &Tx<'_>, after: Option<&str>, target: &TargetRow) -> Result<Self, Failure> {
        let fresh = Self::Listing { position: 0, start: target.desired_revision };
        let epoch = crate::store::host_state::read::<String>(tx, "desired_epoch").await?.unwrap_or_default();
        let rest = after.and_then(|after| after.strip_prefix(&epoch)).and_then(|rest| rest.strip_prefix('.'));
        let Some((version, last)) = rest.and_then(|rest| rest.rsplit_once('.')) else { return Ok(fresh) };
        if let Some((position, start)) = last.split_once('~') {
            return Ok(match (position.parse(), start.parse()) {
                (Ok(position), Ok(start)) if version == VERSION && start >= target.desired_horizon => {
                    Self::Listing { position, start }
                }
                _ => fresh,
            });
        }
        Ok(match last.parse::<i64>() {
            Ok(counter) if counter >= target.desired_horizon && counter <= target.desired_revision => {
                Self::Delta { counter, released: version != VERSION }
            }
            _ => fresh,
        })
    }
}

fn items(of: ItemKind) -> &'static str {
    match of {
        ItemKind::Environment => "deployments",
        ItemKind::Volume => "volumes",
        ItemKind::Preparation => "preparations",
        ItemKind::LogTail => "logTails",
        ItemKind::Check => "checks",
        ItemKind::Forward => "forwards",
        ItemKind::Session => "sessions",
        ItemKind::Share => "shares",
    }
}

const KINDS: [ItemKind; 8] = [
    ItemKind::Environment,
    ItemKind::Volume,
    ItemKind::Preparation,
    ItemKind::LogTail,
    ItemKind::Check,
    ItemKind::Forward,
    ItemKind::Session,
    ItemKind::Share,
];

/// What a page is chosen by, before any content is read.
struct Chosen {
    kind: ItemKind,
    id: String,
    changed_at_revision: i64,
    listed: bool,
}

/// Room for the cursor, which is written once the page is chosen.
const CURSOR_ROOM: usize = 256;

/// Which words of `features` an agent speaks of those an answer depends on (§9).
#[derive(Debug, Clone, Copy, Default)]
pub struct Spoken {
    pub sessions: bool,
    pub shares: bool,
    pub edge_intermediate: bool,
    pub public_listener: bool,
    pub diagnostic_locations: bool,
    pub control_plane_hosts: bool,
}

impl Spoken {
    pub fn of(agent: &AgentRow) -> Result<Self, Failure> {
        Ok(Self::in_features(&serde_json::from_str::<Vec<String>>(&agent.features_json)?))
    }

    pub fn in_features(features: &[String]) -> Self {
        let speaks = |word: &str| features.iter().any(|feature| feature == word);
        Self {
            sessions: speaks(SESSIONS_FEATURE),
            shares: speaks(SHARES_FEATURE),
            edge_intermediate: speaks(EDGE_INTERMEDIATE_FEATURE),
            public_listener: speaks(PUBLIC_LISTENER_FEATURE),
            diagnostic_locations: speaks(DIAGNOSTIC_LOCATIONS_FEATURE),
            control_plane_hosts: speaks(CONTROL_PLANE_HOSTS_FEATURE),
        }
    }

    /// Whether an agent reads items of `kind`: sessions and shares only where it speaks their words.
    fn reads(self, kind: ItemKind) -> bool {
        match kind {
            ItemKind::Session => self.sessions,
            ItemKind::Share => self.shares,
            _ => true,
        }
    }
}

/// The words of `features` this control plane answers: `desktopHost` always, since it reads the state `finished`,
/// and each other word an answer depends on to an agent that speaks it (§9).
pub fn features_answered(spoken: Spoken) -> Vec<&'static str> {
    let mut features = vec![DESKTOP_HOST_FEATURE];
    if spoken.sessions {
        features.push(SESSIONS_FEATURE);
    }
    if spoken.shares {
        features.push(SHARES_FEATURE);
    }
    if spoken.edge_intermediate {
        features.push(EDGE_INTERMEDIATE_FEATURE);
    }
    if spoken.public_listener {
        features.push(PUBLIC_LISTENER_FEATURE);
    }
    if spoken.diagnostic_locations {
        features.push(DIAGNOSTIC_LOCATIONS_FEATURE);
    }
    if spoken.control_plane_hosts {
        features.push(CONTROL_PLANE_HOSTS_FEATURE);
    }
    features
}

/// The answer to a poll from `from`, or `None` where there is nothing to say yet.
async fn answer(
    tx: &Tx<'_>,
    host: &Host,
    target: &TargetRow,
    from: &Cursor,
    spoken: Spoken,
) -> Result<Option<String>, Failure> {
    let (filter, bound) = match *from {
        Cursor::Delta { counter, .. } => ("changed_at_revision > ? AND changed_at_revision > ?", [counter, counter]),
        Cursor::Listing { position, start } => {
            ("changed_at_revision > ? AND (listed = 1 OR changed_at_revision > ?)", [position, start])
        }
    };
    let sql = format!(
        "SELECT kind, id, changed_at_revision, listed, item_bytes FROM desired_items WHERE target_id = ? AND {filter} \
         ORDER BY changed_at_revision LIMIT ?"
    );
    let rows = tx.all(&sql, values![&target.id, bound[0], bound[1], (DESIRED_ITEMS + 1) as i64]).await?;
    if let Cursor::Delta { counter, released } = *from {
        if rows.is_empty() && counter == target.desired_revision && !released {
            return Ok(None);
        }
    }
    let empty = head(tx, host, target, from, "", false, spoken).await?;
    let mut bytes = empty.len() + CURSOR_ROOM;
    let mut chosen = Vec::new();
    let mut more = false;
    for mut row in rows {
        let kind: String = row.take("kind")?;
        let kind = ItemKind::from_str(&kind).ok_or_else(|| Failure::internal("a desired item of no kind"))?;
        // An agent that reads no sessions or shares is never sent one, nor told one is gone.
        if !spoken.reads(kind) {
            continue;
        }
        let id: String = row.take("id")?;
        let listed: bool = row.take::<i64>("listed")? == 1;
        let length = if listed {
            usize::try_from(row.take::<i64>("item_bytes")?).unwrap_or(usize::MAX)
        } else {
            removal(kind, &id).len()
        };
        if chosen.len() == DESIRED_ITEMS || (!chosen.is_empty() && bytes + length + 1 > DESIRED_BYTES) {
            more = true;
            break;
        }
        bytes += length + 1;
        let changed_at_revision = row.take("changed_at_revision")?;
        chosen.push(Chosen { kind, id, changed_at_revision, listed });
    }
    if bytes > DESIRED_BYTES {
        tracing::error!(target = target.id, bytes, "an answer of the desired state is larger than an agent reads");
    }
    let cursor = match (*from, chosen.last()) {
        (Cursor::Listing { start, .. }, Some(last)) if more => format!("{}~{start}", last.changed_at_revision),
        (_, Some(last)) if more => last.changed_at_revision.to_string(),
        _ => target.desired_revision.to_string(),
    };
    let cursor = revision_of(tx, &cursor).await?;
    let mut text = head(tx, host, target, from, &cursor, more, spoken).await?;
    text.pop();
    let mut contents: Vec<ItemRow> = Vec::new();
    if let (Some(first), Some(last)) = (chosen.first(), chosen.last()) {
        let rest = "WHERE target_id = ? AND listed = 1 AND changed_at_revision >= ? AND changed_at_revision <= ? \
                    ORDER BY changed_at_revision";
        let range = values![&target.id, first.changed_at_revision, last.changed_at_revision];
        contents = select(tx, rest, range).await?;
    }
    for kind in KINDS.into_iter().filter(|kind| spoken.reads(*kind)) {
        text.push_str(&format!(",\"{}\":[", items(kind)));
        let of_kind = contents.iter().filter(|row| row.kind == kind.as_str());
        for (at, row) in of_kind.enumerate() {
            if at > 0 {
                text.push(',');
            }
            text.push_str(&with_generation(&row.item_json, row.generation)?);
        }
        text.push(']');
    }
    text.push_str(",\"removed\":[");
    for (at, removed) in chosen.iter().filter(|chosen| !chosen.listed).enumerate() {
        if at > 0 {
            text.push(',');
        }
        text.push_str(&removal(removed.kind, &removed.id));
    }
    text.push_str("]}");
    Ok(Some(text))
}

/// A removal as it is sent.
fn removal(kind: ItemKind, id: &str) -> String {
    json!({ "kind": kind.desired(), "id": id }).to_string()
}

/// What every answer carries, with no item yet.
async fn head(
    tx: &Tx<'_>,
    host: &Host,
    target: &TargetRow,
    from: &Cursor,
    cursor: &str,
    more: bool,
    spoken: Spoken,
) -> Result<String, Failure> {
    let settings = json!({
        "generation": target.settings_generation,
        "values": serde_json::from_str::<Value>(&target.settings_json)?,
        "grants": serde_json::from_str::<Value>(&target.grants_json)?,
    });
    let update = match TargetUpdate::from(target.update_mode.as_str()) {
        TargetUpdate::Manual => UpdatePolicy::Manual,
        _ => UpdatePolicy::Automatic,
    };
    let release = AgentRelease { version: VERSION.to_owned(), reference: format!("{RELEASES}:{VERSION}"), update };
    let listing = match from {
        Cursor::Listing { .. } => json!({ "complete": !more }),
        Cursor::Delta { .. } => Value::Null,
    };
    let head = json!({
        "protocol": Protocol::TeloAgent,
        "generation": GENERATION,
        "cursor": cursor,
        "more": more,
        "listing": listing,
        "features": features_answered(spoken),
        "controlPlaneCa": certificates_in_effect(tx, host.tokens.vouched).await?,
        "controlPlaneSealingKey": sealing_key(tx).await?,
        "release": release,
        "settings": settings,
        "teardown": target.teardown_purge.map(|purge| json!({ "purge": purge == 1 })),
    });
    let mut head = head;
    if let (true, Some(domain)) = (spoken.sessions || spoken.shares, &target.default_base_domain) {
        head["sessionBaseDomain"] = json!(domain);
    }
    if let Some(edge_host) = crate::model::edge_hosts::edge_host(tx, target).await? {
        head["edgeHost"] = json!(edge_host);
    }
    if spoken.edge_intermediate {
        if let Some(intermediate) = crate::edge_intermediates::of_target(tx, host, &target.id).await? {
            head["edgeIntermediate"] = intermediate;
        }
    }
    if spoken.control_plane_hosts && target.local == 1 {
        head["controlPlaneHosts"] = json!(control_plane_hosts(host));
    }
    Ok(head.to_string())
}

/// The hosts the control plane itself is answered at: its own address's, and its Studio's where that is another.
fn control_plane_hosts(host: &Host) -> Vec<String> {
    let host_of = |address: &str| {
        let url = url::Url::parse(address).ok()?;
        Some(match url.host()? {
            url::Host::Domain(name) => name.to_ascii_lowercase(),
            url::Host::Ipv4(address) => address.to_string(),
            url::Host::Ipv6(address) => address.to_string(),
        })
    };
    let studio = host.studio.url.as_deref().filter(|_| host.studio.enabled);
    std::iter::once(host.address.as_str()).chain(studio).filter_map(host_of).collect()
}
