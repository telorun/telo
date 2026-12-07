//! Targets: what they are told to be, and what their agents reported. No Node twin.

use std::collections::BTreeMap;

use serde_json::{json, Map, Value};
use telorun_deploy_protocol::shapes::{
    Target, TargetAgent, TargetAgentState, TargetCapability, TargetCapacity, TargetCheck, TargetCheckStatus, TargetDriver,
    TargetDriverConnection, TargetGrant, TargetSessions, TargetStatus, TargetUpdate,
};
use telorun_deploy_protocol::{IdKind, ProblemCode, SchemaNode};

use super::drains::drain_views;
use super::placements::{facts_of, Facts};
use super::rows::{ProjectRow, TargetRow};
use crate::agents::adoption::Orphan;
use crate::bounds::{AGENT_CONNECTED, BASE_DOMAINS};
use crate::error::Failure;
use crate::identity::audit::{audit, Audited};
use crate::identity::caller::{system, Origin};
use crate::identity::tokens::ids_of;
use crate::instants::{instant, instant_or_null};
use crate::model::desired_items::{target_topic, touch_target};
use crate::protocol::refusal::Refusal;
use crate::random::new_id;
use crate::store::records::{by_id, select};
use crate::store::{placeholders, texts, Tx};
use crate::{record, values};

/// The agent protocol's generations served.
pub const AGENT_GENERATIONS: &[i64] = &[1];

/// A driver a target may have; each installs its agent by the control plane's `docker.sh`.
pub struct Driver {
    pub name: &'static str,
    label: &'static str,
    requirements: &'static [&'static str],
}

pub const DRIVERS: &[Driver] = &[Driver {
    name: "docker",
    label: "Docker",
    requirements: &[
        "A Linux machine with a Docker engine of API 1.45 or newer.",
        "Ports 80 and 443 of the machine free, or a proxy of yours in front of it.",
        "The control plane's address reachable from the machine.",
    ],
}];

record! {
    /// What is shown of an agent.
    pub struct AgentRow of "agents" {
        target_id: String,
        software_version: String,
        generation: i64,
        enrolled_at: i64,
        last_seen_at: Option<i64>,
    }
}

/// Every driver, with the settings the newest agent of it reported.
pub async fn drivers(tx: &Tx<'_>) -> Result<Vec<TargetDriver>, Failure> {
    let mut schemas: BTreeMap<String, Option<Map<String, Value>>> = BTreeMap::new();
    let newest = "WHERE facts_json IS NOT NULL ORDER BY updated_at DESC, id";
    for target in select::<TargetRow>(tx, newest, values![]).await? {
        if let Some(Facts { driver, .. }) = facts_of(&target)? {
            schemas.entry(driver.name).or_insert(driver.settings_schema);
        }
    }
    let driver = |driver: &Driver| TargetDriver {
        name: driver.name.to_owned(),
        label: driver.label.to_owned(),
        connection: TargetDriverConnection::Agent,
        settings_schema: schemas.get(driver.name).cloned().flatten(),
        credentials_schema: None,
        requirements: driver.requirements.iter().map(|text| (*text).to_owned()).collect(),
        setup: None,
    };
    Ok(DRIVERS.iter().map(driver).collect())
}

pub async fn target_view(tx: &Tx<'_>, row: &TargetRow) -> Result<Target, Failure> {
    let view = target_views(tx, std::slice::from_ref(row)).await?.pop();
    view.ok_or_else(|| Failure::internal("a target has no view"))
}

pub async fn target_views(tx: &Tx<'_>, rows: &[TargetRow]) -> Result<Vec<Target>, Failure> {
    if rows.is_empty() {
        return Ok(Vec::new());
    }
    let of = format!("target_id IN {}", placeholders(rows.len()));
    let ids = || texts(rows.iter().map(|row| &row.id));
    let agents: Vec<AgentRow> = select(tx, &format!("WHERE {of}"), ids()).await?;
    let mut enrollments = BTreeMap::new();
    let mut values = values![tx.now];
    values.extend(ids());
    let sql =
        format!("SELECT target_id, expires_at FROM enrollments WHERE used_at IS NULL AND expires_at > ? AND {of}");
    for mut row in tx.all(&sql, values).await? {
        enrollments.insert(row.take::<String>("target_id")?, row.take::<i64>("expires_at")?);
    }
    let mut orphans: BTreeMap<String, Vec<Orphan>> = BTreeMap::new();
    // What a target holds of a volume bound to another waits for the environment it is of to be judged.
    let sql = format!(
        "SELECT target_id, kind, id, of_names, why FROM orphans o WHERE {of} AND NOT (o.held_json IS NOT NULL \
         AND EXISTS (SELECT 1 FROM volumes v JOIN environments e ON e.id = v.environment_id WHERE v.id = o.id \
         AND v.target_id <> o.target_id AND (e.awaiting_adoption = 1 OR e.deleted_at IS NOT NULL))) \
         ORDER BY target_id, kind, id"
    );
    for mut row in tx.all(&sql, ids()).await? {
        let orphan =
            Orphan { kind: row.take("kind")?, id: row.take("id")?, of: row.take("of_names")?, why: row.take("why")? };
        orphans.entry(row.take("target_id")?).or_default().push(orphan);
    }
    let mut domains: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let sql = format!("SELECT target_id, domain FROM base_domains WHERE {of} ORDER BY target_ordinal");
    for mut row in tx.all(&sql, ids()).await? {
        domains.entry(row.take("target_id")?).or_default().push(row.take("domain")?);
    }
    let mut drains = drain_views(tx, rows).await?;
    let ids_of_rows: Vec<String> = rows.iter().map(|row| row.id.clone()).collect();
    let mut forwarding = super::forwards::forwarding_counts(tx, &ids_of_rows).await?;
    let mut moved = moved_checks(tx, &ids_of_rows).await?;
    let mut running = super::sessions::running_counts(tx, &ids_of_rows).await?;
    rows.iter()
        .map(|row| {
            let facts = facts_of(row)?;
            let shown: Option<Map<String, Value>> = row.facts_json.as_deref().map(serde_json::from_str).transpose()?;
            let grants: Vec<TargetGrant> = serde_json::from_str(&row.grants_json)?;
            let agent = agents.iter().find(|agent| agent.target_id == row.id);
            Ok(Target {
                id: row.id.clone(),
                name: row.name.clone(),
                driver: row.driver.clone(),
                isolated: facts.as_ref().and_then(|facts| facts.isolated),
                settings: serde_json::from_str(&row.settings_json)?,
                facts: shown.unwrap_or_default(),
                credentials_set_at: None,
                grants,
                update: TargetUpdate::from(row.update_mode.as_str()),
                agent: Some(agent_view(agent, enrollments.get(&row.id).copied(), tx.now)),
                status: TargetStatus::from(row.status.as_str()),
                checked_at: instant_or_null(row.checked_at),
                checks: checks_of(row, orphans.remove(&row.id).unwrap_or_default(), moved.remove(&row.id))?,
                capabilities: capabilities_of(row, facts.as_ref()),
                platform: facts.as_ref().and_then(|facts| facts.platform.clone()),
                allowed_project_ids: ids_of(row.allowed_project_ids_json.as_deref())?,
                allowed_namespaces: None,
                base_domains: domains.remove(&row.id).unwrap_or_default(),
                default_base_domain: row.default_base_domain.clone(),
                routing_addresses: facts.as_ref().and_then(|facts| facts.routing_addresses.clone()),
                storage_offerings: facts.as_ref().map(|facts| facts.storage_offerings.clone()).unwrap_or_default(),
                capacity: facts.as_ref().map(|facts| TargetCapacity {
                    cpu_millicores: facts.capacity.cpu_millicores,
                    memory_mib: facts.capacity.memory_mib,
                }),
                version: row.version,
                created_at: instant(row.created_at),
                updated_at: instant(row.updated_at),
                deleted_at: instant_or_null(row.deleted_at),
                drain: drains.remove(&row.id),
                forwarding: forwarding.remove(&row.id).unwrap_or(0),
                sessions: Some(TargetSessions { max: row.sessions_max, running: running.remove(&row.id).unwrap_or(0) }),
            })
        })
        .collect()
}

/// What it can do beyond deployments, as its agent says, with whether it takes sessions, routes shares and runs
/// desktop apps.
fn capabilities_of(row: &TargetRow, facts: Option<&Facts>) -> BTreeMap<String, TargetCapability> {
    let mut capabilities = facts.map(|facts| facts.capabilities.clone()).unwrap_or_default();
    capabilities.insert("sessions".to_owned(), super::sessions::sessions_capability(row, facts));
    capabilities.insert("shares".to_owned(), super::shares::shares_capability(row, facts));
    capabilities.insert("desktopHost".to_owned(), super::sessions::desktop_capability(facts));
    capabilities
}

/// What its last test found, and what it holds that belongs to nothing here.
fn checks_of(
    row: &TargetRow,
    orphans: Vec<Orphan>,
    moved: Option<Vec<TargetCheck>>,
) -> Result<Option<Vec<TargetCheck>>, Failure> {
    let mut checks: Option<Vec<TargetCheck>> = row.checks_json.as_deref().map(serde_json::from_str).transpose()?;
    for check in moved.unwrap_or_default() {
        checks.get_or_insert_with(Vec::new).push(check);
    }
    for orphan in orphans {
        checks.get_or_insert_with(Vec::new).push(TargetCheck {
            code: format!("orphaned_{}", orphan.kind),
            status: TargetCheckStatus::Fail,
            message: orphan.message(),
        });
    }
    Ok(checks)
}

fn agent_view(agent: Option<&AgentRow>, enrollment_expires_at: Option<i64>, now: i64) -> TargetAgent {
    let seen = agent.map(|agent| agent.last_seen_at.unwrap_or(agent.enrolled_at));
    let state = match seen {
        None => TargetAgentState::Awaiting,
        Some(at) if now - at < AGENT_CONNECTED => TargetAgentState::Connected,
        Some(_) => TargetAgentState::Disconnected,
    };
    TargetAgent {
        state,
        version: agent.map(|agent| agent.software_version.clone()),
        generation: agent.map(|agent| agent.generation),
        supported: agent.is_none_or(|agent| AGENT_GENERATIONS.contains(&agent.generation)),
        enrolled_at: instant_or_null(agent.map(|agent| agent.enrolled_at)),
        last_seen_at: instant_or_null(agent.and_then(|agent| agent.last_seen_at)),
        enrollment_expires_at: instant_or_null(enrollment_expires_at),
    }
}

/// Removes a deleted target for good, with its agent and what it was asked to hold, as the system: its agent
/// said it removed everything, was revoked, or was not heard from for `DELETED_TARGET_KEPT`.
pub async fn remove_deleted(tx: &Tx<'_>, target: &TargetRow, why: &'static str) -> Result<(), Failure> {
    tx.run("DELETE FROM targets WHERE id = ? AND deleted_at IS NOT NULL", values![&target.id]).await?;
    tx.wake(target_topic(&target.id));
    let actor = system();
    let metadata = json!({ "name": target.name, "why": why });
    let entry = Audited {
        actor: &actor,
        action: "target.removed",
        target: Some(("target", &target.id)),
        project: None,
        metadata,
    };
    audit(tx, entry, &Origin::default()).await
}

/// Asks a target's agent to remove everything this control plane put on its machine: a change of what it is
/// wanted to hold, which its held poll learns at once.
pub async fn ask_teardown(tx: &Tx<'_>, target: &str, purge: Option<bool>) -> Result<(), Failure> {
    let sql = "UPDATE targets SET teardown_purge = ?, teardown_answered_at = NULL WHERE id = ?";
    tx.run(sql, values![purge.map(i64::from), target]).await?;
    touch_target(tx, target).await?;
    Ok(())
}

/// Makes `domains` exactly the target's base domains, in that order, adding the ones the host does not have.
/// One of another target, or overlapping another, is refused.
pub async fn set_base_domains(tx: &Tx<'_>, target: &str, domains: &[String]) -> Result<(), Failure> {
    let mut known: BTreeMap<String, (String, Option<String>)> = BTreeMap::new();
    for mut row in tx.all("SELECT id, domain, target_id FROM base_domains", values![]).await? {
        known.insert(row.take("domain")?, (row.take("id")?, row.take("target_id")?));
    }
    let refused = |at: usize, message: &str| {
        let refusal = Refusal::new(ProblemCode::BaseDomainInUse).detail(message);
        refusal.error(&format!("/body/baseDomains/{at}"), "base_domain_in_use", message)
    };
    if domains.len() > BASE_DOMAINS {
        let message = format!("holds {} base domains, and a target holds at most {BASE_DOMAINS}", domains.len());
        return Err(Refusal::unprocessable("/body/baseDomains", &message).into());
    }
    for (at, domain) in domains.iter().enumerate() {
        let of = known.get(domain).and_then(|(_, of)| of.as_deref());
        if of.is_some_and(|of| of != target) {
            return Err(refused(at, "The base domain is another target's.").into());
        }
        if domains[..at].contains(domain) {
            return Err(refused(at, "The base domain is named twice.").into());
        }
        let below = |upper: &str, lower: &str| lower.strip_suffix(upper).is_some_and(|rest| rest.ends_with('.'));
        let overlaps = |other: &String| other != domain && (below(other, domain) || below(domain, other));
        if known.keys().chain(domains).any(overlaps) {
            return Err(refused(at, "The base domain overlaps another.").into());
        }
    }
    tx.run("UPDATE base_domains SET target_id = NULL WHERE target_id = ?", values![target]).await?;
    for (at, domain) in domains.iter().enumerate() {
        match known.get(domain) {
            Some((id, _)) => {
                let values = values![target, at as i64, id];
                tx.run("UPDATE base_domains SET target_id = ?, target_ordinal = ? WHERE id = ?", values).await?;
            }
            None => {
                tx.run(
                    "INSERT INTO base_domains (id, domain, target_id, target_ordinal, created_at) VALUES (?, ?, ?, ?, ?)",
                    values![new_id(IdKind::BaseDomain)?, domain, target, at as i64, tx.now],
                )
                .await?;
            }
        }
    }
    Ok(())
}

/// Settings an administrator writes, held to the limits of the target's machine at their own paths.
pub fn check_limits(facts: Option<&Facts>, written: &Map<String, Value>) -> Result<(), Refusal> {
    let Some((at, limit)) = facts.and_then(|facts| facts.exceeded(written)) else { return Ok(()) };
    let message = format!("is above {limit}, the most the target's machine allows");
    Err(Refusal::unprocessable(&format!("/body/settings{at}"), &message))
}

/// Grants an administrator writes, held to the ones the target's machine honours.
pub fn check_grants<'a>(facts: Option<&Facts>, grants: impl IntoIterator<Item = &'a str>) -> Result<(), Refusal> {
    let Some(facts) = facts else { return Ok(()) };
    match grants.into_iter().position(|grant| !facts.honours(grant)) {
        None => Ok(()),
        Some(at) => {
            Err(Refusal::unprocessable(&format!("/body/grants/{at}"), "is not honoured by the target's machine"))
        }
    }
}

/// Settings a driver takes, by the schema the target's own agent reported.
pub fn check_settings(facts: Option<&Facts>, settings: &Map<String, Value>) -> Result<(), Failure> {
    if settings.is_empty() {
        return Ok(());
    }
    let Some(facts) = facts else {
        return Err(Refusal::unprocessable(
            "/body/settings",
            "cannot be judged before the target's agent has enrolled",
        )
        .into());
    };
    let Some(schema) = &facts.driver.settings_schema else {
        return Err(Refusal::unprocessable("/body/settings", "holds settings, and the target's driver has none").into());
    };
    // Held to the keywords this reads when the agent enrolled.
    let node = SchemaNode::read(&Value::Object(schema.clone()))
        .map_err(|error| Failure::internal(format!("a driver's settings schema does not read: {}", error.message)))?;
    let found = node.violations(&Value::Object(settings.clone()));
    if found.is_empty() {
        return Ok(());
    }
    Err(Refusal::violations(found, "/body/settings").status(422).detail("The driver refuses the settings.").into())
}

pub async fn check_projects(tx: &Tx<'_>, ids: Option<&[String]>, pointer: &str) -> Result<(), Failure> {
    for (at, id) in ids.unwrap_or_default().iter().enumerate() {
        if by_id::<ProjectRow>(tx, id).await?.is_none() {
            return Err(Refusal::unprocessable(&format!("{pointer}/{at}"), "is no project").into());
        }
    }
    Ok(())
}

/// What a target holds bound that its own agent says runs elsewhere since the store was restored, and the target
/// it named has not reported: a check each, by target.
async fn moved_checks(tx: &Tx<'_>, targets: &[String]) -> Result<BTreeMap<String, Vec<TargetCheck>>, Failure> {
    let mut checks: BTreeMap<String, Vec<TargetCheck>> = BTreeMap::new();
    for target in targets {
        let sql = "SELECT e.id AS id, e.label AS label, n.name AS named FROM environments e LEFT JOIN targets n ON \
                   n.id = e.moved_named_target_id WHERE e.target_id = ? AND e.moved_named_target_id IS NOT NULL \
                   ORDER BY e.id";
        for mut row in tx.all(sql, values![target]).await? {
            let (id, label): (String, String) = (row.take("id")?, row.take("label")?);
            let named: Option<String> = row.take("named")?;
            let named = named.unwrap_or_else(|| "a target that is gone".to_owned());
            checks.entry(target.clone()).or_default().push(TargetCheck {
                code: "moved_environment".to_owned(),
                status: TargetCheckStatus::Fail,
                message: format!(
                    "The environment {id} ({label}) is bound to this target, and its machine says it runs on {named} \
                     now, which has not reported it since the store was restored. It stays bound here, keeping its \
                     addresses, until {named} reports it, it is deployed again, or it is deleted."
                ),
            });
        }
    }
    Ok(checks)
}
