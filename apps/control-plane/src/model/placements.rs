//! Where environments may run: targets whose machine has enrolled. No Node twin.

use serde::Deserialize;
use serde_json::{Map, Value};
use telorun_deploy_protocol::shapes::{
    Limits, Placement, PlacementChoice, PlacementOption, PlacementOptionDefaults, PlacementStorage, Range,
    StorageOffering, TargetCapability, TargetPlacement, TargetPlatform,
};
use telorun_deploy_protocol::ProblemCode;

use super::rows::TargetRow;
use crate::error::Failure;
use crate::identity::tokens::ids_of;
use crate::protocol::refusal::Refusal;
use crate::store::records::{by_id, select, select_one};
use crate::store::Tx;
use crate::values;

/// What a new environment starts with.
const REPLICAS: i64 = 1;
const CPU_MILLICORES: i64 = 1000;
const MEMORY_MIB: i64 = 512;
pub const START_SECONDS: i64 = 300;
pub const DRAIN_SECONDS: i64 = 10;
pub const STOP_SECONDS: i64 = 60;
pub const MAX_TIMEOUT_SECONDS: i64 = 24 * 60 * 60;

const MIN_CPU_MILLICORES: i64 = 50;
const MIN_MEMORY_MIB: i64 = 64;
const MAX_INSTANCES: i64 = 1000;

/// What of an agent's facts the model reads, as the agent's own protocol writes them.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Facts {
    pub driver: FactsDriver,
    pub platform: Option<TargetPlatform>,
    pub capacity: FactsCapacity,
    pub disk: Option<FactsDisk>,
    pub routing_addresses: Option<Vec<String>>,
    #[serde(default)]
    pub certificate_hosts: Vec<String>,
    #[serde(default)]
    pub refused_hosts: Vec<String>,
    pub storage_offerings: Vec<StorageOffering>,
    pub capabilities: std::collections::BTreeMap<String, TargetCapability>,
    /// What the machine does not let the target's settings exceed, each limit at the path of the setting
    /// it caps; read by that rule alone, so it knows no driver.
    pub limits: Option<Map<String, Value>>,
    /// Where another machine's edge reaches this one's; none where it runs none.
    #[serde(default)]
    pub edge: Option<telo_agent_protocol::EdgeEndpoint>,
    /// What environments are given of it now; sessions are not counted in it.
    #[serde(default)]
    pub allocated: Option<FactsAllocated>,
    /// Whether its driver keeps every workload apart; said by an agent with the feature `sessions`.
    #[serde(default)]
    pub isolated: Option<bool>,
    /// What its machine's session settings are, as its driver honours them.
    #[serde(default)]
    pub sessions: Option<telo_agent_protocol::SessionFacts>,
    /// Where its edge answers the public; said by an agent with the feature `publicListener`.
    #[serde(default)]
    pub public_listener: Option<telo_agent_protocol::PublicListener>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FactsAllocated {
    pub cpu_millicores: u64,
    #[serde(rename = "memoryMiB")]
    pub memory_mib: u64,
}

/// The member of `limits` naming the grants a machine honours.
const GRANTS: &str = "grants";

impl Facts {
    /// Whether the machine honours a grant: all of them where its limits name none.
    pub fn honours(&self, grant: &str) -> bool {
        let named = self.limits.as_ref().and_then(|limits| limits.get(GRANTS)).and_then(Value::as_array);
        named.is_none_or(|named| named.iter().any(|one| one.as_str() == Some(grant)))
    }

    /// The first setting of `settings` above the limit at its path: its pointer below them and the limit.
    pub fn exceeded(&self, settings: &Map<String, Value>) -> Option<(String, Value)> {
        let limits = self.limits.as_ref()?;
        let capped = limits.iter().filter(|(name, _)| name.as_str() != GRANTS);
        capped.into_iter().find_map(|(name, limit)| above(limit, settings.get(name)?, &pointer_token(name)))
    }
}

fn pointer_token(name: &str) -> String {
    format!("/{}", name.replace('~', "~0").replace('/', "~1"))
}

fn above(limit: &Value, setting: &Value, at: &str) -> Option<(String, Value)> {
    match (limit, setting) {
        (Value::Object(limits), Value::Object(settings)) => limits
            .iter()
            .find_map(|(name, limit)| above(limit, settings.get(name)?, &format!("{at}{}", pointer_token(name)))),
        (Value::Number(most), Value::Number(asked)) => {
            let exceeds = match (most.as_u64(), asked.as_u64()) {
                (Some(most), Some(asked)) => asked > most,
                _ => asked.as_f64().zip(most.as_f64()).is_some_and(|(asked, most)| asked > most),
            };
            exceeds.then(|| (at.to_owned(), limit.clone()))
        }
        _ => None,
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FactsDriver {
    pub name: String,
    pub settings_schema: Option<Map<String, Value>>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FactsCapacity {
    pub cpu_millicores: i64,
    #[serde(rename = "memoryMiB")]
    pub memory_mib: i64,
    pub instances: Option<i64>,
    /// The most one instance may be given.
    pub instance: FactsInstance,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FactsInstance {
    pub cpu_millicores: i64,
    #[serde(rename = "memoryMiB")]
    pub memory_mib: i64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct FactsDisk {
    #[serde(rename = "totalMiB")]
    pub total_mib: i64,
    #[serde(rename = "freeMiB")]
    pub free_mib: i64,
}

pub fn facts_of(target: &TargetRow) -> Result<Option<Facts>, Failure> {
    Ok(target.facts_json.as_deref().map(serde_json::from_str).transpose()?)
}

pub fn placement_of(target: &TargetRow) -> Placement {
    Placement::Target(TargetPlacement {
        target_id: target.id.clone(),
        namespace: None,
        name: target.name.clone(),
        provider: None,
    })
}

/// What one environment may ask for on a target, from what one instance may be given there.
pub fn limits_of(target: &TargetRow) -> Result<Limits, Failure> {
    let capacity = facts_of(target)?.map(|facts| facts.capacity);
    let of = |read: fn(&FactsCapacity) -> i64, fallback| capacity.as_ref().map_or(fallback, read);
    let instances = capacity.as_ref().and_then(|capacity| capacity.instances).unwrap_or(MAX_INSTANCES);
    let cpu = of(|capacity| capacity.instance.cpu_millicores, CPU_MILLICORES);
    let memory = of(|capacity| capacity.instance.memory_mib, MEMORY_MIB);
    Ok(Limits {
        instances: Range { min: 1, max: instances.clamp(1, MAX_INSTANCES) },
        cpu_millicores: Range { min: MIN_CPU_MILLICORES, max: cpu.max(MIN_CPU_MILLICORES) },
        memory_mib: Range { min: MIN_MEMORY_MIB, max: memory.max(MIN_MEMORY_MIB) },
    })
}

pub fn storage_of(target: &TargetRow) -> Result<PlacementStorage, Failure> {
    let facts = facts_of(target)?;
    let disk = facts.as_ref().and_then(|facts| facts.disk.as_ref()).map_or(0, |disk| disk.total_mib / 1024);
    let offerings = facts.map(|facts| facts.storage_offerings).unwrap_or_default();
    let size_gib = (!offerings.is_empty() && disk >= 1).then_some(Range { min: 1, max: disk });
    Ok(PlacementStorage { offerings, size_gib, total_gib: None })
}

pub fn defaults_of(limits: &Limits) -> PlacementOptionDefaults {
    PlacementOptionDefaults {
        replicas: REPLICAS,
        cpu_millicores: CPU_MILLICORES.min(limits.cpu_millicores.max),
        memory_mib: MEMORY_MIB.min(limits.memory_mib.max),
    }
}

pub fn option_of(target: &TargetRow, default_target: Option<&str>) -> Result<PlacementOption, Failure> {
    let limits = limits_of(target)?;
    Ok(PlacementOption {
        placement: placement_of(target),
        defaults: defaults_of(&limits),
        limits,
        storage: storage_of(target)?,
        allowed_namespaces: Vec::new(),
        is_default: default_target == Some(target.id.as_str()),
    })
}

/// Whether a target takes environments of a project (`None`: of a new one): its machine has enrolled, it
/// admits it, and it is neither deleted nor drained.
pub fn takes(target: &TargetRow, project: Option<&str>) -> Result<bool, Failure> {
    let allowed = ids_of(target.allowed_project_ids_json.as_deref())?;
    let admitted = allowed.is_none_or(|allowed| project.is_some_and(|project| allowed.iter().any(|id| id == project)));
    Ok(admitted && target.facts_json.is_some() && target.deleted_at.is_none() && target.drain_to_target_id.is_none())
}

/// A target that is not deleted.
pub async fn target_by_id(tx: &Tx<'_>, id: &str) -> Result<Option<TargetRow>, Failure> {
    select_one(tx, "WHERE id = ? AND deleted_at IS NULL", values![id]).await
}

/// A target, deleted or not: what its agent and the requests that still reach a deleted one see.
pub async fn any_target_by_id(tx: &Tx<'_>, id: &str) -> Result<Option<TargetRow>, Failure> {
    by_id(tx, id).await
}

pub async fn default_target_id(tx: &Tx<'_>) -> Result<Option<String>, Failure> {
    let row = tx.get("SELECT target_id FROM default_placement WHERE id = 1", values![]).await?;
    row.map(|mut row| row.take("target_id")).transpose()
}

/// The targets a project's stage may name, by id.
pub async fn usable_targets(tx: &Tx<'_>, project: Option<&str>) -> Result<Vec<TargetRow>, Failure> {
    let mut usable = Vec::new();
    for target in select::<TargetRow>(tx, "ORDER BY id", values![]).await? {
        if takes(&target, project)? {
            usable.push(target);
        }
    }
    Ok(usable)
}

pub fn unusable(message: &str) -> Refusal {
    Refusal::new(ProblemCode::PlacementRequired).detail(message)
}

/// The target a request names, held to what a placement may be.
pub async fn chosen_target(tx: &Tx<'_>, choice: &PlacementChoice, project: Option<&str>) -> Result<TargetRow, Failure> {
    let refused = |member: &str, message: &str| {
        Failure::from(unusable(message).error(&format!("/body/placement/{member}"), "unusable", message))
    };
    let PlacementChoice::Target(choice) = choice else {
        return Err(refused("kind", "This control plane has no subscriptions."));
    };
    let target = target_by_id(tx, &choice.target_id).await?;
    let target = target.ok_or_else(|| refused("targetId", "There is no such target."))?;
    if choice.namespace.is_some() {
        return Err(refused("namespace", "The target offers no namespaces."));
    }
    if target.facts_json.is_none() {
        return Err(refused("targetId", "No machine has enrolled as this target yet."));
    }
    if target.drain_to_target_id.is_some() {
        return Err(refused("targetId", "The target is drained: it takes no new environment."));
    }
    if !takes(&target, project)? {
        return Err(refused("targetId", "The target does not admit this project."));
    }
    Ok(target)
}

/// Where a stage runs when its request names no placement: the default, else the only one; `None` where
/// there is none.
pub async fn implied_target(tx: &Tx<'_>, project: Option<&str>) -> Result<Option<TargetRow>, Failure> {
    if let Some(id) = default_target_id(tx).await? {
        if let Some(target) = target_by_id(tx, &id).await? {
            if takes(&target, project)? {
                return Ok(Some(target));
            }
        }
        return Err(unusable("The default placement cannot take this project. Name one.").into());
    }
    let mut usable = usable_targets(tx, project).await?;
    if usable.len() > 1 {
        return Err(unusable("There are several placements and none is the default. Name one.").into());
    }
    Ok(usable.pop())
}
