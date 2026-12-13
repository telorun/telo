//! Editor sessions: the session model's directory, in the store. A session is an account's workspace, placed on one
//! target for life; its record, its apps and their runs (desired state keyed by `runId`), its suspension and
//! retention, and its event stream are here; its workload is its target agent's (`session` items). What its front
//! says comes back in its agent's reports and becomes the runner protocol's events. No Node twin.

use std::collections::BTreeMap;

use serde_json::{json, Map, Value};
use telo_agent_protocol::{
    seal_session_inputs, AbsentSession, DesiredSession, Input, Inputs, IoMode, ObservedSession,
    PortExposure, PortProtocol, PresentSession, RunState, SealedInputs, SealingKey, SessionAgent,
    SessionApp, SessionAuthority, SessionPort, SessionRouteState, SessionRun, SessionSealedFor,
    SessionState, SESSIONS_FEATURE,
};
use telo_sessions::directory::addresses::{port_host, port_url, session_host, session_url, Listener};
use telo_sessions::directory::events::{
    app_event, endpoint, open_url_event, read_front_event, route_event, AgentEnding, AgentEvent, Ended, FrontEvent,
};
use telo_sessions::directory::apps::tcp_port_owner;
use telo_sessions::directory::open_url::{classify, parse_open_url, OPEN_URL_MAX_PER_GENERATION};
use telo_sessions::directory::placement::{
    place as choose, Admission, Candidate, Claim, Skipped, Takes,
};
use telo_sessions::directory::requests::{AppSpec, Io, RunApp, Transport};
use telo_sessions::directory::{
    IDLE_SECONDS, RELOADS_PER_MINUTE, RETENTION_SECONDS, ROUTING_WAIT_SECONDS, RUNNING_SECONDS,
    STOP_GRACE_MS,
};
use telorun_deploy_protocol::shapes::{TargetCapability, TargetCapabilityStatus};

use super::addresses::{listener_of_target, public_listener};
use super::desired_items::{drop_item, item_of, put_item, Item, ItemKind};
use super::placements::{facts_of, Facts};
use super::rows::TargetRow;
use crate::agents::AgentRow;
use crate::bounds::{
    AGENT_REASON_BYTES, AGENT_RUNTIME_FIRST, AGENT_RUNTIME_MOST, SECOND, SESSION_EVENTS_KEPT, STOPPED_SESSION_KEPT,
};
use crate::error::Failure;
use crate::host::Host;
use crate::identity::audit::{audit, Audited};
use crate::identity::caller::Origin;
use crate::identity::origins::list_origins;
use crate::identity::signing_keys::published;
use crate::instants::instant;
use crate::random::{hex, random};
use crate::sealing::data_keys::SealedField;
use crate::store::records::{insert, select, select_one};
use crate::store::{placeholders, Tx};
use crate::{record, values};

pub const STARTING: &str = "starting";
pub const RUNNING: &str = "running";
pub const SUSPENDED: &str = "suspended";
pub const FAILED: &str = "failed";
pub const STOPPED: &str = "stopped";

/// What a session runs: starting or running.
const LIVE: &str = "status IN ('starting', 'running')";

record! {
    pub struct SessionRow of "sessions" {
        id: String,
        owner_id: String,
        workspace: String,
        target_id: String,
        base_domain: String,
        status: String,
        status_message: Option<String>,
        agent_name: Option<String>,
        agent_token_sealed: Option<Vec<u8>>,
        agent_sealed_json: Option<String>,
        agent_runtime_json: Option<String>,
        config_json: String,
        workload_created_at: i64,
        front_json: Option<String>,
        front_instance: Option<String>,
        front_seq: i64,
        agent_running: i64,
        agent_state: String,
        agent_front_reason: Option<String>,
        agent_starts: i64,
        agent_ended_json: Option<String>,
        agent_code: Option<String>,
        agent_reason: Option<String>,
        agent_runtime_reason: Option<String>,
        agent_runtime_retry_at: Option<i64>,
        agent_runtime_pause: i64,
        routes_json: String,
        event_seq: i64,
        created_at: i64,
        last_active_at: i64,
        suspended_at: Option<i64>,
        ended_at: Option<i64>,
    }
}

record! {
    pub struct SessionAppRow of "session_apps" {
        session_id: String,
        name: String,
        position: i64,
        spec_json: String,
        runtime_json: Option<String>,
        reloads: i64,
        slot: String,
        run_id: Option<String>,
        run_wanted: Option<String>,
        run_io: Option<String>,
        run_cols: Option<i64>,
        run_rows: Option<i64>,
        run_env_json: Option<String>,
        run_state: Option<String>,
        run_generation: i64,
        lost_reason: Option<String>,
        announced_json: Option<String>,
        open_generation: Option<i64>,
        open_seen_json: String,
    }
}

impl SessionAppRow {
    pub fn spec(&self) -> Result<AppSpec, Failure> {
        AppSpec::from_json(&serde_json::from_str(&self.spec_json)?)
            .ok_or_else(|| Failure::internal("an app spec"))
    }

    /// Its run is live as far as the front said.
    pub fn runs(&self) -> bool {
        self.run_state.as_deref() == Some(RUNNING)
    }
}

impl SessionRow {
    /// `sessionUrl`, written as its target's edge answers.
    pub fn url(&self, listener: &Listener) -> String {
        session_url(&self.id, &self.base_domain, listener)
    }

    pub fn is_live(&self) -> bool {
        matches!(self.status.as_str(), STARTING | RUNNING)
    }
}

pub fn session_topic(id: &str) -> String {
    format!("session:{id}")
}

fn agent_token_field(id: &str) -> SealedField {
    SealedField {
        of: "session",
        id: id.to_owned(),
        field: "agent_token",
    }
}

// ---- targets

/// Whether a target takes sessions now: only under its default base domain, and as its agent says.
pub fn sessions_capability(target: &TargetRow, facts: Option<&Facts>) -> TargetCapability {
    let unavailable = |message: &str| TargetCapability {
        status: TargetCapabilityStatus::Unavailable,
        code: Some("sessions_unavailable".to_owned()),
        message: message.to_owned(),
    };
    if target.default_base_domain.is_none() {
        return unavailable("no base domain");
    }
    match facts.and_then(|facts| facts.capabilities.get(SESSIONS_FEATURE)) {
        Some(capability) => capability.clone(),
        None => unavailable("its agent runs no sessions"),
    }
}

/// Whether a target runs desktop apps, as its agent says.
pub fn desktop_capability(facts: Option<&Facts>) -> TargetCapability {
    match facts.and_then(|facts| facts.capabilities.get("desktopHost")) {
        Some(capability) => capability.clone(),
        None => TargetCapability {
            status: TargetCapabilityStatus::Unavailable,
            code: Some("desktop_host_unavailable".to_owned()),
            message: "Only This computer runs desktop apps.".to_owned(),
        },
    }
}

/// The sessions running or starting on each target named.
pub async fn running_counts(
    tx: &Tx<'_>,
    targets: &[String],
) -> Result<BTreeMap<String, i64>, Failure> {
    if targets.is_empty() {
        return Ok(BTreeMap::new());
    }
    let sql = format!(
        "SELECT target_id, count(*) AS running FROM sessions WHERE {LIVE} AND target_id IN {} GROUP BY target_id",
        placeholders(targets.len())
    );
    let mut counts = BTreeMap::new();
    for mut row in tx
        .all(&sql, targets.iter().map(|id| id.as_str().into()).collect())
        .await?
    {
        counts.insert(row.take("target_id")?, row.take("running")?);
    }
    Ok(counts)
}

async fn running_on(tx: &Tx<'_>, target: &str) -> Result<i64, Failure> {
    Ok(running_counts(tx, &[target.to_owned()])
        .await?
        .remove(target)
        .unwrap_or(0))
}

/// A target as placement and resumption see it.
async fn candidate(tx: &Tx<'_>, target: &TargetRow) -> Result<Candidate, Failure> {
    let facts = facts_of(target)?;
    let capability = sessions_capability(target, facts.as_ref());
    let takes = match capability.status {
        TargetCapabilityStatus::Available => Takes::Yes,
        _ => Takes::No {
            code: capability.code.unwrap_or_default(),
            message: capability.message,
        },
    };
    let claim = facts
        .as_ref()
        .and_then(|facts| facts.sessions.as_ref()?.resources.as_ref())
        .map(|resources| Claim {
            memory_mib: resources.memory_mib,
            cpu_millicores: resources.cpu_millicores,
        });
    let admission = facts.as_ref().map(|facts| Admission {
        capacity: Claim {
            memory_mib: u64::try_from(facts.capacity.memory_mib).unwrap_or(0),
            cpu_millicores: u64::try_from(facts.capacity.cpu_millicores).unwrap_or(0),
        },
        allocated: Claim {
            memory_mib: facts
                .allocated
                .as_ref()
                .map_or(0, |allocated| allocated.memory_mib),
            cpu_millicores: facts
                .allocated
                .as_ref()
                .map_or(0, |allocated| allocated.cpu_millicores),
        },
    });
    Ok(Candidate {
        id: target.id.clone(),
        name: target.name.clone(),
        ready: target.status == "ready",
        drained: target.drain_to_target_id.is_some(),
        takes,
        max: u64::try_from(target.sessions_max).unwrap_or(0),
        running: u64::try_from(running_on(tx, &target.id).await?).unwrap_or(0),
        claim,
        admission,
    })
}

/// The target a new session goes to, or every target and why it took none.
pub async fn place(tx: &Tx<'_>) -> Result<Result<TargetRow, Vec<(String, Skipped)>>, Failure> {
    let targets: Vec<TargetRow> = select(
        tx,
        "WHERE deleted_at IS NULL ORDER BY created_at, id",
        values![],
    )
    .await?;
    let mut candidates = Vec::with_capacity(targets.len());
    for target in &targets {
        candidates.push(candidate(tx, target).await?);
    }
    Ok(choose(&candidates).map(|id| {
        targets
            .into_iter()
            .find(|target| target.id == id)
            .expect("a candidate's target")
    }))
}

/// Why a suspended or failed session cannot be resumed on its target now.
pub enum Unresumable {
    /// Its target takes no sessions any more.
    Unavailable,
    /// Its target runs as many as it takes, or has no room for another's resources.
    Full { running: u64, max: u64 },
}

pub async fn resumable(
    tx: &Tx<'_>,
    target: &TargetRow,
) -> Result<Result<(), Unresumable>, Failure> {
    let candidate = candidate(tx, target).await?;
    if matches!(candidate.takes, Takes::No { .. }) || candidate.max == 0 {
        return Ok(Err(Unresumable::Unavailable));
    }
    // A drained target still resumes what is placed on it.
    let undrained = Candidate {
        drained: false,
        ready: true,
        ..candidate
    };
    match telo_sessions::directory::placement::judge(&undrained) {
        Ok(()) => Ok(Ok(())),
        Err(_) => Ok(Err(Unresumable::Full {
            running: undrained.running,
            max: undrained.max,
        })),
    }
}

/// An account's sessions that run or are starting, across every target.
pub async fn running_of_owner(tx: &Tx<'_>, owner: &str) -> Result<i64, Failure> {
    let sql = format!("SELECT count(*) AS running FROM sessions WHERE owner_id = ? AND {LIVE}");
    match tx.get(&sql, values![owner]).await? {
        Some(mut row) => row.take("running"),
        None => Ok(0),
    }
}

// ---- records

pub async fn session_by_id(tx: &Tx<'_>, id: &str) -> Result<Option<SessionRow>, Failure> {
    select_one(tx, "WHERE id = ? AND status <> 'stopped'", values![id]).await
}

/// The owner's session of a workspace, if any.
pub async fn session_of_workspace(
    tx: &Tx<'_>,
    owner: &str,
    workspace: &str,
) -> Result<Option<SessionRow>, Failure> {
    select_one(
        tx,
        "WHERE owner_id = ? AND workspace = ? AND status <> 'stopped'",
        values![owner, workspace],
    )
    .await
}

/// The live session whose origin is exactly `origin`, as its target's edge answers now.
pub async fn session_of_origin(tx: &Tx<'_>, origin: &str) -> Result<Option<SessionRow>, Failure> {
    let Some((_, rest)) = origin.split_once("://") else {
        return Ok(None);
    };
    let host = rest.split(':').next().unwrap_or(rest);
    let Some((id, base)) = host.split_once('.') else {
        return Ok(None);
    };
    let row: Option<SessionRow> = select_one(
        tx,
        "WHERE id = ? AND base_domain = ? AND status <> 'stopped'",
        values![id, base],
    )
    .await?;
    let Some(row) = row else { return Ok(None) };
    let listener = listener_of_target(tx, &row.target_id).await?;
    Ok((row.url(&listener) == origin).then_some(row))
}

pub async fn apps_of(tx: &Tx<'_>, session: &str) -> Result<Vec<SessionAppRow>, Failure> {
    select(
        tx,
        "WHERE session_id = ? ORDER BY position",
        values![session],
    )
    .await
}

/// A new id from the one namespace of hosts: never a session's, share's or environment's before.
async fn new_session_id(tx: &Tx<'_>) -> Result<String, Failure> {
    super::labels::mint(tx, super::slugs::label_random).await
}

/// What a new session is made of, every check of its request already passed.
pub struct NewSession {
    pub owner: String,
    pub workspace: String,
    pub apps: Vec<AppSpec>,
    /// Each app's runtime as JSON, by its name.
    pub runtimes: BTreeMap<String, String>,
    pub agent: Option<String>,
    /// The agent's runtime as JSON, or why it cannot be had yet.
    pub agent_runtime: Result<String, String>,
    pub config: Map<String, Value>,
}

/// Makes a session on `target`, starting, and asks its agent for it.
pub async fn create(
    tx: &Tx<'_>,
    host: &Host,
    target: &TargetRow,
    new: NewSession,
) -> Result<SessionRow, Failure> {
    let base_domain = target
        .default_base_domain
        .clone()
        .ok_or_else(|| Failure::internal("placed without a domain"))?;
    let row = SessionRow {
        id: new_session_id(tx).await?,
        owner_id: new.owner,
        workspace: new.workspace,
        target_id: target.id.clone(),
        base_domain,
        status: STARTING.to_owned(),
        status_message: None,
        agent_runtime_json: new.agent_runtime.as_ref().ok().filter(|_| new.agent.is_some()).cloned(),
        agent_runtime_reason: new.agent_runtime.as_ref().err().filter(|_| new.agent.is_some()).cloned(),
        agent_runtime_retry_at: new
            .agent_runtime
            .as_ref()
            .err()
            .filter(|_| new.agent.is_some())
            .map(|_| tx.now + AGENT_RUNTIME_FIRST),
        agent_runtime_pause: match (&new.agent, &new.agent_runtime) {
            (Some(_), Err(_)) => AGENT_RUNTIME_FIRST,
            _ => 0,
        },
        agent_name: new.agent,
        agent_token_sealed: None,
        agent_sealed_json: None,
        config_json: Value::Object(new.config).to_string(),
        workload_created_at: tx.now,
        front_json: None,
        front_instance: None,
        front_seq: 0,
        agent_running: 0,
        agent_state: AGENT_STARTING.to_owned(),
        agent_front_reason: None,
        agent_starts: 0,
        agent_ended_json: None,
        agent_code: None,
        agent_reason: None,
        routes_json: "[]".to_owned(),
        event_seq: 0,
        created_at: tx.now,
        last_active_at: tx.now,
        suspended_at: None,
        ended_at: None,
    };
    insert(tx, &row, "").await?;
    set_apps(tx, &row.id, &new.apps, &new.runtimes).await?;
    mint_agent(tx, host, &row.id).await?;
    let actor = owner_principal(tx, &row.owner_id).await?;
    let entry = Audited {
        actor: &actor,
        action: "session.created",
        target: Some(("session", &row.id)),
        project: None,
        metadata: json!({ "targetId": row.target_id }),
    };
    audit(tx, entry, &Origin::default()).await?;
    let listener = public_listener(super::placements::facts_of(target)?.as_ref());
    record_event(tx, &row.id, &status_event(&row, &[], None, &listener)?).await?;
    let row = reread(tx, &row.id).await?;
    publish(tx, host, &row).await?;
    Ok(row)
}

async fn owner_principal(
    tx: &Tx<'_>,
    owner: &str,
) -> Result<telorun_deploy_protocol::shapes::Principal, Failure> {
    let account = crate::identity::accounts::account_by_id(tx, owner).await?;
    Ok(account
        .map(|account| account.principal())
        .unwrap_or_else(crate::identity::caller::system))
}

async fn reread(tx: &Tx<'_>, id: &str) -> Result<SessionRow, Failure> {
    select_one(tx, "WHERE id = ?", values![id])
        .await?
        .ok_or_else(|| Failure::internal("a session is gone"))
}

/// Makes the session's apps exactly `apps`: a kept app keeps its run and slot, a new one is pending.
pub async fn set_apps(
    tx: &Tx<'_>,
    session: &str,
    apps: &[AppSpec],
    runtimes: &BTreeMap<String, String>,
) -> Result<(), Failure> {
    let held = apps_of(tx, session).await?;
    for gone in held
        .iter()
        .filter(|row| !apps.iter().any(|app| app.name == row.name))
    {
        tx.run(
            "DELETE FROM session_apps WHERE session_id = ? AND name = ?",
            values![session, &gone.name],
        )
        .await?;
    }
    for (position, app) in apps.iter().enumerate() {
        let spec = app.to_json().to_string();
        let runtime = runtimes.get(&app.name).cloned();
        if held.iter().any(|row| row.name == app.name) {
            let sql = "UPDATE session_apps SET position = ?, spec_json = ?, runtime_json = ? WHERE session_id = ? AND name = ?";
            tx.run(
                sql,
                values![position as i64, &spec, &runtime, session, &app.name],
            )
            .await?;
            continue;
        }
        let row = SessionAppRow {
            session_id: session.to_owned(),
            name: app.name.clone(),
            position: position as i64,
            spec_json: spec,
            runtime_json: runtime,
            reloads: 0,
            slot: "pending".to_owned(),
            run_id: None,
            run_wanted: None,
            run_io: None,
            run_cols: None,
            run_rows: None,
            run_env_json: None,
            run_state: None,
            run_generation: 0,
            lost_reason: None,
            announced_json: None,
            open_generation: None,
            open_seen_json: "[]".to_owned(),
        };
        insert(tx, &row, "").await?;
    }
    Ok(())
}

/// A new token for the session agent, minted for a workload, and what its agent is sent of it.
async fn mint_agent(tx: &Tx<'_>, host: &Host, session: &str) -> Result<(), Failure> {
    let row = reread(tx, session).await?;
    let (Some(name), Some(agent)) = (&row.agent_name, &host.sessions.agent) else {
        tx.run(
            "UPDATE sessions SET agent_token_sealed = NULL, agent_sealed_json = NULL WHERE id = ?",
            values![session],
        )
        .await?;
        return Ok(());
    };
    debug_assert_eq!(name, &agent.name);
    let token = format!("sat_{}", hex(&random::<32>()?));
    let sealed_token = host
        .keys
        .system(tx)
        .await?
        .seal(&token, &agent_token_field(session))?;
    let mut values = BTreeMap::new();
    for (name, value) in &agent.secrets {
        values.insert(
            name.clone(),
            Input {
                value: value.clone().into(),
                secret: true,
            },
        );
    }
    values.insert(
        agent.token_env.clone(),
        Input {
            value: token.into(),
            secret: true,
        },
    );
    let envelope = seal_session_inputs(
        &agent_key(tx, &row.target_id).await?,
        &SessionSealedFor::agent(&row.target_id, session),
        &Inputs { values },
    )
    .map_err(|error| {
        Failure::internal(format!(
            "the session agent's values cannot be sealed: {error}"
        ))
    })?;
    tx.run(
        "UPDATE sessions SET agent_token_sealed = ?, agent_sealed_json = ? WHERE id = ?",
        values![sealed_token, serde_json::to_string(&envelope)?, session],
    )
    .await?;
    Ok(())
}

/// The key a target's agent opens what it is sealed with.
async fn agent_key(tx: &Tx<'_>, target: &str) -> Result<SealingKey, Failure> {
    let agent: Option<AgentRow> = select_one(tx, "WHERE target_id = ?", values![target]).await?;
    let agent = agent.ok_or_else(|| Failure::internal("a session's target has no agent"))?;
    Ok(serde_json::from_str(&agent.sealing_key_json)?)
}

/// The session agent's token of the workload now, for its owner.
pub async fn agent_token(
    tx: &Tx<'_>,
    host: &Host,
    row: &SessionRow,
) -> Result<Option<String>, Failure> {
    match &row.agent_token_sealed {
        Some(sealed) => Ok(Some(
            host.keys
                .system(tx)
                .await?
                .unseal(sealed, &agent_token_field(&row.id))?,
        )),
        None => Ok(None),
    }
}

/// A run asked for: a new id, its environment sealed to the target's agent alone.
pub async fn ask_run(
    tx: &Tx<'_>,
    host: &Host,
    row: &SessionRow,
    app: &str,
    run: &RunApp,
) -> Result<String, Failure> {
    let run_id = format!("run_{}", hex(&random::<12>()?));
    let env = match run.env.is_empty() {
        true => None,
        false => {
            let values = run.env.iter().map(|(name, value)| {
                (
                    name.clone(),
                    Input {
                        value: value.clone().into(),
                        secret: true,
                    },
                )
            });
            let inputs = Inputs {
                values: values.collect(),
            };
            let sealed_for = SessionSealedFor::run(&row.target_id, &row.id, &run_id);
            let envelope =
                seal_session_inputs(&agent_key(tx, &row.target_id).await?, &sealed_for, &inputs)
                    .map_err(|error| {
                        Failure::internal(format!("a run's environment cannot be sealed: {error}"))
                    })?;
            Some(serde_json::to_string(&envelope)?)
        }
    };
    tx.run(
        "UPDATE session_apps SET run_id = ?, run_wanted = ?, run_io = ?, run_cols = ?, run_rows = ?, run_env_json = ?, \
         run_state = NULL, lost_reason = NULL WHERE session_id = ? AND name = ?",
        values![
            &run_id,
            RUNNING,
            run.io.as_str(),
            run.cols.map(i64::from),
            run.rows.map(i64::from),
            env,
            &row.id,
            app
        ],
    )
    .await?;
    touch(tx, &row.id).await?;
    publish(tx, host, row).await?;
    Ok(run_id)
}

/// Asks the live run of an app to stop; its id, `None` where none is live.
pub async fn ask_stop(
    tx: &Tx<'_>,
    host: &Host,
    row: &SessionRow,
    app: &SessionAppRow,
) -> Result<Option<String>, Failure> {
    if app.run_wanted.as_deref() != Some(RUNNING) {
        return Ok(None);
    }
    let sql = "UPDATE session_apps SET run_wanted = ? WHERE session_id = ? AND name = ?";
    tx.run(sql, values!["stopped", &row.id, &app.name]).await?;
    touch(tx, &row.id).await?;
    publish(tx, host, row).await?;
    Ok(app.run_id.clone())
}

pub async fn ask_reload(
    tx: &Tx<'_>,
    host: &Host,
    row: &SessionRow,
    apps: &[String],
) -> Result<(), Failure> {
    for app in apps {
        let sql = "UPDATE session_apps SET reloads = reloads + 1 WHERE session_id = ? AND name = ?";
        tx.run(sql, values![&row.id, app]).await?;
    }
    touch(tx, &row.id).await?;
    publish(tx, host, row).await
}

/// The session's agent is now `name`, or none, started fresh: a new token, its runtime as just asked for (or why it
/// cannot be had, asked again by the tend), and what was observed of it forgotten. No app's run ends.
pub async fn set_agent(
    tx: &Tx<'_>,
    host: &Host,
    row: &SessionRow,
    name: Option<&str>,
    runtime: Option<Result<&str, &str>>,
) -> Result<(), Failure> {
    let (had, why) = match runtime {
        Some(Ok(runtime)) => (Some(runtime), None),
        Some(Err(why)) => (None, Some(why)),
        None => (None, None),
    };
    let retry_at = why.map(|_| tx.now + AGENT_RUNTIME_FIRST);
    let pause = if why.is_some() { AGENT_RUNTIME_FIRST } else { 0 };
    let sql = format!(
        "UPDATE sessions SET agent_name = ?, agent_runtime_json = ?, agent_runtime_reason = ?, agent_runtime_retry_at = ?, \
         agent_runtime_pause = ?, {FRESH_AGENT} WHERE id = ?"
    );
    tx.run(&sql, values![name, had, why, retry_at, pause, &row.id]).await?;
    mint_agent(tx, host, &row.id).await?;
    touch(tx, &row.id).await?;
    let row = reread(tx, &row.id).await?;
    if row.status == RUNNING {
        record_status(tx, host, &row).await?;
    }
    publish(tx, host, &row).await
}

/// What is observed of an agent, forgotten as it is started fresh.
const FRESH_AGENT: &str = "agent_running = 0, agent_state = 'starting', agent_front_reason = NULL, agent_starts = 0, \
                           agent_ended_json = NULL, agent_code = NULL, agent_reason = NULL";

/// What its front said of the agent last.
const AGENT_STARTING: &str = "starting";
const AGENT_RUNNING: &str = "running";
const AGENT_AVAILABLE: &str = "available";
const AGENT_UNANSWERED: &str = "unanswered";
const AGENT_EXITED: &str = "exited";
const AGENT_START_FAILED: &str = "start_failed";

/// A sentence cut to what `agentStatus.reason` holds, marked `…`.
fn bounded(mut reason: String) -> String {
    if reason.len() > AGENT_REASON_BYTES {
        let mut cut = AGENT_REASON_BYTES - '…'.len_utf8();
        while !reason.is_char_boundary(cut) {
            cut -= 1;
        }
        reason.truncate(cut);
        reason.push('…');
    }
    reason
}

/// The runner protocol's `agentStatus` of a session naming an agent, the layers combined: what keeps the control
/// plane from asking for it (an app declaring its port, its telo not had) wins over what keeps its agent from
/// giving it to the front, which wins over what its front said. `None` where the session names none.
pub fn agent_status(
    row: &SessionRow,
    apps: &[SessionAppRow],
    config: Option<&crate::session_agent::SessionAgentConfig>,
) -> Result<Option<Value>, Failure> {
    if row.agent_name.is_none() {
        return Ok(None);
    }
    let mut status = json!({ "state": AGENT_STARTING, "restarts": (row.agent_starts - 1).max(0) });
    if let Some(ended) = row.agent_ended_json.as_deref() {
        status["ended"] = serde_json::from_str(ended)?;
    }
    let unavailable = |code: &str, reason: String| -> Option<(String, String)> { Some((code.to_owned(), reason)) };
    let mut specs = Vec::with_capacity(apps.len());
    for app in apps {
        specs.push(app.spec()?);
    }
    let problem = match config {
        None => unavailable(
            "agent_start_failed",
            format!("No agent '{}' is offered here any more.", row.agent_name.as_deref().unwrap_or_default()),
        ),
        Some(config) => match (tcp_port_owner(&specs, config.port), &row.agent_runtime_json) {
            (Some(app), _) => unavailable(
                "agent_port_conflict",
                format!("App '{app}' declares port {}, which the agent listens on.", config.port),
            ),
            (None, None) => unavailable(
                "agent_runtime_unavailable",
                row.agent_runtime_reason.clone().unwrap_or_else(|| "Its telo is not had yet.".to_owned()),
            ),
            (None, Some(_)) => match (&row.agent_code, &row.agent_reason) {
                (Some(code), Some(reason)) => unavailable(code, reason.clone()),
                _ => match row.agent_state.as_str() {
                    AGENT_AVAILABLE => {
                        status["state"] = json!("available");
                        None
                    }
                    AGENT_UNANSWERED => unavailable(
                        "agent_unanswered",
                        format!("Its port {} accepted no connection within 60 seconds.", config.port),
                    ),
                    AGENT_EXITED => {
                        let ended = status.get("ended");
                        let reason = match (ended.and_then(|ended| ended.get("code")), ended.and_then(|ended| ended.get("signal"))) {
                            (Some(code), _) => format!("Its process ended with status {code}."),
                            (None, Some(Value::String(signal))) => format!("Its process was ended by {signal}."),
                            _ => "Its process ended.".to_owned(),
                        };
                        unavailable("agent_exited", reason)
                    }
                    AGENT_START_FAILED => unavailable("agent_start_failed", "Its process could not be started.".to_owned()),
                    _ => None,
                },
            },
        },
    };
    if let Some((code, reason)) = problem {
        status["state"] = json!("unavailable");
        status["code"] = json!(code);
        status["reason"] = json!(bounded(reason));
    }
    Ok(Some(status))
}

/// A `running` status as it is recorded: `status_event` and the agent's status.
async fn running_status(tx: &Tx<'_>, host: &Host, row: &SessionRow) -> Result<Value, Failure> {
    let apps = apps_of(tx, &row.id).await?;
    let listener = listener_of_target(tx, &row.target_id).await?;
    let mut event = status_event(row, &apps, None, &listener)?;
    if row.status == RUNNING {
        if let Some(agent) = agent_status(row, &apps, host.sessions.agent.as_ref())? {
            event["status"]["agentStatus"] = agent;
        }
    }
    Ok(event)
}

/// Records the session's status as it is now.
async fn record_status(tx: &Tx<'_>, host: &Host, row: &SessionRow) -> Result<(), Failure> {
    let event = running_status(tx, host, row).await?;
    record_event(tx, &row.id, &event).await.map(drop)
}

/// The agent's status of a session as it is now.
async fn agent_status_now(tx: &Tx<'_>, host: &Host, id: &str) -> Result<Option<Value>, Failure> {
    let row = reread(tx, id).await?;
    agent_status(&row, &apps_of(tx, id).await?, host.sessions.agent.as_ref())
}

/// Each change of the agent's state is one `running` status: recorded where it is not `before` now.
pub async fn tell_agent_change(tx: &Tx<'_>, host: &Host, id: &str, before: Option<Value>) -> Result<(), Failure> {
    let row = reread(tx, id).await?;
    if row.status == RUNNING && agent_status_now(tx, host, id).await? != before {
        record_status(tx, host, &row).await?;
    }
    Ok(())
}

/// The agent's status before a change, for `tell_agent_change`.
pub async fn agent_status_before(tx: &Tx<'_>, host: &Host, id: &str) -> Result<Option<Value>, Failure> {
    agent_status_now(tx, host, id).await
}

/// The sessions whose agent's telo is to be asked for again now.
pub async fn agent_runtimes_due(tx: &Tx<'_>) -> Result<Vec<(String, String)>, Failure> {
    let sql = format!(
        "SELECT id, agent_name FROM sessions WHERE agent_name IS NOT NULL AND agent_runtime_json IS NULL AND {LIVE} \
         AND agent_runtime_retry_at IS NOT NULL AND agent_runtime_retry_at <= ? ORDER BY id LIMIT ?"
    );
    let mut due = Vec::new();
    for mut row in tx.all(&sql, values![tx.now, crate::bounds::SESSIONS_TENDED]).await? {
        due.push((row.take("id")?, row.take("agent_name")?));
    }
    Ok(due)
}

/// What asking for the agent's telo again gave: its runtime, and the agent asked for; or why not, asked again after
/// a pause that doubles.
pub async fn agent_runtime_had(
    tx: &Tx<'_>,
    host: &Host,
    row: &SessionRow,
    had: Result<String, String>,
) -> Result<(), Failure> {
    let before = agent_status_now(tx, host, &row.id).await?;
    match had {
        Ok(runtime) => {
            let sql = "UPDATE sessions SET agent_runtime_json = ?, agent_runtime_reason = NULL, agent_runtime_retry_at = NULL, \
                       agent_runtime_pause = 0 WHERE id = ?";
            tx.run(sql, values![runtime, &row.id]).await?;
        }
        Err(why) => {
            let pause = (row.agent_runtime_pause * 2).clamp(AGENT_RUNTIME_FIRST, AGENT_RUNTIME_MOST);
            let sql = "UPDATE sessions SET agent_runtime_reason = ?, agent_runtime_retry_at = ?, agent_runtime_pause = ? WHERE id = ?";
            tx.run(sql, values![why, tx.now + pause, pause, &row.id]).await?;
        }
    }
    tell_agent_change(tx, host, &row.id, before).await?;
    let row = reread(tx, &row.id).await?;
    publish(tx, host, &row).await
}

/// Someone uses the session: it does not idle.
pub async fn touch(tx: &Tx<'_>, session: &str) -> Result<(), Failure> {
    tx.run(
        "UPDATE sessions SET last_active_at = ? WHERE id = ?",
        values![tx.now, session],
    )
    .await?;
    Ok(())
}

/// Every live run goes away with the workload: each is told ended, with why, when its app is next `ready`.
async fn lose_runs(tx: &Tx<'_>, session: &str, why: &str) -> Result<(), Failure> {
    let sql = "UPDATE session_apps SET lost_reason = CASE WHEN run_state = 'running' THEN ? ELSE lost_reason END, \
               slot = 'pending', run_wanted = CASE WHEN run_wanted = 'running' THEN 'stopped' ELSE run_wanted END \
               WHERE session_id = ?";
    tx.run(sql, values![why, session]).await?;
    Ok(())
}

pub async fn suspend(tx: &Tx<'_>, host: &Host, row: &SessionRow, why: &str) -> Result<(), Failure> {
    lose_runs(tx, &row.id, why).await?;
    let sql = "UPDATE sessions SET status = ?, status_message = NULL, suspended_at = ?, front_json = NULL, agent_running = 0 \
               WHERE id = ?";
    tx.run(sql, values![SUSPENDED, tx.now, &row.id]).await?;
    let row = reread(tx, &row.id).await?;
    record_event(
        tx,
        &row.id,
        &json!({ "type": "status", "status": { "kind": SUSPENDED } }),
    )
    .await?;
    publish(tx, host, &row).await
}

/// A suspended or failed session made again where it is, with every app `ready` once its front says so.
pub async fn resume(tx: &Tx<'_>, host: &Host, row: &SessionRow) -> Result<(), Failure> {
    // A new workload: the agent started fresh, its telo asked for again at the next tend where it was not had.
    let sql = format!(
        "UPDATE sessions SET status = ?, status_message = NULL, suspended_at = NULL, ended_at = NULL, \
         workload_created_at = ?, last_active_at = ?, {FRESH_AGENT}, agent_runtime_pause = 0, \
         agent_runtime_retry_at = CASE WHEN agent_runtime_json IS NULL AND agent_name IS NOT NULL THEN ? ELSE NULL END \
         WHERE id = ?"
    );
    tx.run(&sql, values![STARTING, tx.now, tx.now, tx.now, &row.id])
        .await?;
    mint_agent(tx, host, &row.id).await?;
    let row = reread(tx, &row.id).await?;
    record_event(
        tx,
        &row.id,
        &json!({ "type": "status", "status": { "kind": STARTING } }),
    )
    .await?;
    publish(tx, host, &row).await
}

/// Deletes a session with its workload and storage: it ends `stopped`, and its record goes once its agent removed
/// what it held.
pub async fn stop(tx: &Tx<'_>, row: &SessionRow) -> Result<(), Failure> {
    let sql = "UPDATE sessions SET status = ?, ended_at = ?, agent_token_sealed = NULL, agent_sealed_json = NULL \
               WHERE id = ?";
    tx.run(sql, values![STOPPED, tx.now, &row.id]).await?;
    tx.run(
        "DELETE FROM session_opens WHERE session_id = ?",
        values![&row.id],
    )
    .await?;
    record_event(
        tx,
        &row.id,
        &json!({ "type": "status", "status": { "kind": STOPPED } }),
    )
    .await?;
    let row = reread(tx, &row.id).await?;
    let actor = owner_principal(tx, &row.owner_id).await?;
    let entry = Audited {
        actor: &actor,
        action: "session.deleted",
        target: Some(("session", &row.id)),
        project: None,
        metadata: json!({ "targetId": row.target_id }),
    };
    audit(tx, entry, &Origin::default()).await?;
    publish_absent(tx, &row).await
}

/// Deletes every session of an account: `users remove`. Their records go with the account; what their agents hold
/// is asked absent, and let go of once each says it is.
pub async fn stop_all_of_owner(tx: &Tx<'_>, owner: &str) -> Result<(), Failure> {
    let rows: Vec<SessionRow> = select(
        tx,
        "WHERE owner_id = ? AND status <> 'stopped'",
        values![owner],
    )
    .await?;
    for row in rows {
        stop(tx, &row).await?;
    }
    Ok(())
}

/// The sessions of a target, with each owner's name, for its deletion's confirmation.
pub async fn sessions_of_target(tx: &Tx<'_>, target: &str) -> Result<Vec<SessionRow>, Failure> {
    select(
        tx,
        "WHERE target_id = ? AND status <> 'stopped' ORDER BY created_at, id",
        values![target],
    )
    .await
}

/// Deletes every session of a target that is being deleted: each ends `stopped`.
pub async fn stop_all_on_target(tx: &Tx<'_>, target: &str) -> Result<(), Failure> {
    for row in sessions_of_target(tx, target).await? {
        stop(tx, &row).await?;
    }
    Ok(())
}

// ---- events

/// Writes an event to the session's stream.
pub async fn record_event(tx: &Tx<'_>, session: &str, event: &Value) -> Result<i64, Failure> {
    let sql = "UPDATE sessions SET event_seq = event_seq + 1 WHERE id = ? RETURNING event_seq";
    let seq: i64 = match tx.get(sql, values![session]).await? {
        Some(mut row) => row.take("event_seq")?,
        None => return Err(Failure::internal("an event of a session that is gone")),
    };
    let sql =
        "INSERT INTO session_events (session_id, seq, event_json, created_at) VALUES (?, ?, ?, ?)";
    tx.run(sql, values![session, seq, event.to_string(), tx.now])
        .await?;
    let sql = "DELETE FROM session_events WHERE session_id = ? AND seq <= ?";
    tx.run(sql, values![session, seq - SESSION_EVENTS_KEPT])
        .await?;
    tx.wake(session_topic(session));
    Ok(seq)
}

/// Events after `seq`, oldest first.
pub async fn events_after(
    tx: &Tx<'_>,
    session: &str,
    seq: i64,
    most: i64,
) -> Result<Vec<(i64, String)>, Failure> {
    let sql = "SELECT seq, event_json FROM session_events WHERE session_id = ? AND seq > ? ORDER BY seq LIMIT ?";
    let mut events = Vec::new();
    for mut row in tx.all(sql, values![session, seq, most]).await? {
        events.push((row.take("seq")?, row.take("event_json")?));
    }
    Ok(events)
}

/// The `status` event of a session as it is now; `running` with its origin, its front's features, the ports of its
/// apps and its agent's endpoint. The agent's token is never written into the stream: it is added as it is sent.
pub fn status_event(
    row: &SessionRow,
    apps: &[SessionAppRow],
    front: Option<&Value>,
    listener: &Listener,
) -> Result<Value, Failure> {
    let status = match row.status.as_str() {
        RUNNING => {
            let mut status = json!({ "kind": RUNNING, "sessionUrl": row.url(listener) });
            let front = match front {
                Some(front) => Some(front.clone()),
                None => row
                    .front_json
                    .as_deref()
                    .map(serde_json::from_str)
                    .transpose()?,
            };
            if let Some(features) = front.as_ref().and_then(|front| front.get("features")) {
                status["sessionFeatures"] = features.clone();
            }
            let mut endpoints = Vec::new();
            for app in apps {
                for port in app
                    .spec()?
                    .ports
                    .iter()
                    .filter(|port| port.is_exposed_tcp())
                {
                    let host = port_host(port.port, &row.id, &row.base_domain);
                    let url = port_url(port.port, &row.id, &row.base_domain, listener);
                    endpoints.push(endpoint(&host, port.port, Transport::Tcp, Some(&url), None));
                }
            }
            status["endpoints"] = Value::Array(endpoints);
            status
        }
        FAILED => {
            json!({ "kind": FAILED, "message": row.status_message.clone().unwrap_or_default() })
        }
        other => json!({ "kind": other }),
    };
    Ok(json!({ "type": "status", "status": status }))
}

/// A `status` event as it is sent to its owner: a `running` one whose agent is `available` carries the agent's
/// endpoint and token of now; one whose agent the session names no more says nothing of an agent.
pub fn with_agent(
    mut event: Value,
    row: &SessionRow,
    agent: Option<(&crate::session_agent::SessionAgentConfig, &str)>,
    listener: &Listener,
) -> Value {
    let available = event.pointer("/status/agentStatus/state").and_then(Value::as_str) == Some(AGENT_AVAILABLE);
    match (available, agent) {
        (true, Some((agent, token))) => {
            let host = port_host(agent.port, &row.id, &row.base_domain);
            let url = port_url(agent.port, &row.id, &row.base_domain, listener);
            event["status"]["agent"] = endpoint(&host, agent.port, Transport::Tcp, Some(&url), Some(token));
        }
        (true, None) => {
            if let Some(status) = event.get_mut("status").and_then(Value::as_object_mut) {
                status.remove("agentStatus");
            }
        }
        (false, _) => {}
    }
    event
}

// ---- what a target is wanted to run

/// Renders the session's item for its target: present while it is not deleted, absent once it is.
pub async fn publish(tx: &Tx<'_>, host: &Host, row: &SessionRow) -> Result<(), Failure> {
    if row.status == STOPPED {
        return publish_absent(tx, row).await;
    }
    let item = Item {
        target: &row.target_id,
        kind: ItemKind::Session,
        id: &row.id,
    };
    let present = present_session(tx, host, row).await?;
    put_item(tx, &item, true, &DesiredSession::Present(present), 0).await?;
    Ok(())
}

/// A deleted session's item: absent, until its agent says it removed it.
async fn publish_absent(tx: &Tx<'_>, row: &SessionRow) -> Result<(), Failure> {
    if item_of(tx, &row.target_id, ItemKind::Session, &row.id)
        .await?
        .is_some()
    {
        let item = Item {
            target: &row.target_id,
            kind: ItemKind::Session,
            id: &row.id,
        };
        let absent = DesiredSession::Absent(AbsentSession {
            session_id: row.id.clone(),
            generation: 0,
        });
        put_item(tx, &item, false, &absent, 0).await?;
    }
    Ok(())
}

async fn present_session(
    tx: &Tx<'_>,
    host: &Host,
    row: &SessionRow,
) -> Result<PresentSession, Failure> {
    let mut origins: Vec<String> = host.origins.listed();
    origins.extend(list_origins(tx).await?);
    origins.sort();
    origins.dedup();
    let keys = published(tx)
        .await?
        .into_iter()
        .filter_map(|key| key.as_object().cloned())
        .collect();
    let mut apps = Vec::new();
    let mut specs = Vec::new();
    for app in apps_of(tx, &row.id).await? {
        let spec = app.spec()?;
        specs.push(spec.clone());
        let ports = spec
            .ports
            .iter()
            .map(|port| SessionPort {
                port: port.port,
                protocol: port.protocol.clone(),
                transport: match port.transport {
                    Transport::Tcp => PortProtocol::Tcp,
                    Transport::Udp => PortProtocol::Udp,
                },
                exposure: match port.exposure.as_str() {
                    "network" => PortExposure::Network,
                    _ => PortExposure::Local,
                },
                env: port.env.clone(),
                host: port
                    .is_exposed_tcp()
                    .then(|| port_host(port.port, &row.id, &row.base_domain)),
            })
            .collect();
        let run = match (&app.run_id, &app.run_wanted, &app.run_io) {
            (Some(run_id), Some(wanted), Some(io)) => Some(SessionRun {
                run_id: run_id.clone(),
                state: if wanted == RUNNING {
                    RunState::Running
                } else {
                    RunState::Stopped
                },
                io: if io == Io::Tty.as_str() {
                    IoMode::Tty
                } else {
                    IoMode::Streams
                },
                cols: app.run_cols.and_then(|cols| u16::try_from(cols).ok()),
                rows: app.run_rows.and_then(|rows| u16::try_from(rows).ok()),
                env: app
                    .run_env_json
                    .as_deref()
                    .map(serde_json::from_str::<SealedInputs>)
                    .transpose()?,
                grace_ms: STOP_GRACE_MS,
            }),
            _ => None,
        };
        let runtime = app
            .runtime_json
            .as_deref()
            .ok_or_else(|| Failure::internal("an app with no runtime"))?;
        apps.push(SessionApp {
            name: app.name.clone(),
            entry: spec.entry_relative_path.clone(),
            ports,
            run,
            reloads: u64::try_from(app.reloads).unwrap_or(0),
            runtime: serde_json::from_str(runtime)?,
        });
    }
    let agent = match (
        &row.agent_name,
        &host.sessions.agent,
        &row.agent_sealed_json,
        &row.agent_runtime_json,
    ) {
        // An app declaring its port wins: the agent is asked for once none does.
        (Some(_), Some(agent), Some(sealed), Some(runtime)) if tcp_port_owner(&specs, agent.port).is_none() => Some(SessionAgent {
            name: agent.name.clone(),
            port: agent.port,
            host: port_host(agent.port, &row.id, &row.base_domain),
            token_env: agent.token_env.clone(),
            port_env: agent.port_env.clone(),
            source: agent.source.clone(),
            env: agent.env_json(),
            sealed: serde_json::from_str(sealed)?,
            runtime: serde_json::from_str(runtime)?,
        }),
        _ => None,
    };
    Ok(PresentSession {
        session_id: row.id.clone(),
        generation: 0,
        owner: row.owner_id.clone(),
        origin: row.url(&listener_of_target(tx, &row.target_id).await?),
        host: session_host(&row.id, &row.base_domain),
        created_at: instant(row.workload_created_at),
        suspended: !row.is_live(),
        authority: SessionAuthority {
            issuer: host.address.clone(),
            keys,
            origins,
        },
        reloads_per_minute: RELOADS_PER_MINUTE,
        apps,
        agent,
    })
}

// ---- what a target's agent says

/// What an agent's report says of its sessions, in the report's transaction.
pub async fn take_reports(
    tx: &Tx<'_>,
    host: &Host,
    target: &str,
    sessions: &[ObservedSession],
) -> Result<(), Failure> {
    for observed in sessions {
        let row: Option<SessionRow> = select_one(
            tx,
            "WHERE id = ? AND target_id = ?",
            values![&observed.session_id, target],
        )
        .await?;
        let Some(row) = row else {
            // One deleted with its account or target: its item is let go of once it is gone there.
            let item = item_of(tx, target, ItemKind::Session, &observed.session_id).await?;
            if observed.state == SessionState::Absent && item.is_some_and(|item| !item.present) {
                drop_item(tx, target, ItemKind::Session, &observed.session_id).await?;
            } else if observed.state != SessionState::Absent {
                tracing::warn!(
                    target,
                    session = observed.session_id,
                    "an agent reports a session the store has none of"
                );
            }
            continue;
        };
        take_report(tx, host, row, observed).await?;
    }
    Ok(())
}

async fn take_report(
    tx: &Tx<'_>,
    host: &Host,
    row: SessionRow,
    observed: &ObservedSession,
) -> Result<(), Failure> {
    if row.status == STOPPED {
        if observed.state == SessionState::Absent {
            drop_item(tx, &row.target_id, ItemKind::Session, &row.id).await?;
            tx.run("DELETE FROM sessions WHERE id = ?", values![&row.id])
                .await?;
        }
        return Ok(());
    }
    let listener = listener_of_target(tx, &row.target_id).await?;
    let item = item_of(tx, &row.target_id, ItemKind::Session, &row.id).await?;
    let current = item
        .as_ref()
        .is_some_and(|item| u64::try_from(item.generation).ok() == Some(observed.generation));
    let before = agent_status_now(tx, host, &row.id).await?;
    // A front of its own: its events count from 1.
    let mut front_seq = row.front_seq;
    let front = observed.front.as_ref();
    if let Some(front) = front {
        if row.front_instance.as_deref() != Some(front.instance.as_str()) {
            front_seq = 0;
            // Another front starts the agent fresh: nothing it said yet.
            let sql = format!("UPDATE sessions SET front_instance = ?, front_seq = 0, front_json = ?, {FRESH_AGENT} WHERE id = ?");
            tx.run(
                &sql,
                values![&front.instance, serde_json::to_string(front)?, &row.id],
            )
            .await?;
        }
    }
    // Why its agent does not give the agent to the front, as its report of the item now says.
    if current {
        let said = observed.agent.as_ref().map(|agent| (agent.code.as_str().to_owned(), bounded(agent.reason.clone())));
        let held = reread(tx, &row.id).await?;
        if said.as_ref().map(|(code, reason)| (Some(code), Some(reason))) != Some((held.agent_code.as_ref(), held.agent_reason.as_ref()))
            && !(said.is_none() && held.agent_code.is_none())
        {
            let (code, reason) = said.unzip();
            tx.run("UPDATE sessions SET agent_code = ?, agent_reason = ? WHERE id = ?", values![code, reason, &row.id])
                .await?;
        }
    }
    tell_agent_change(tx, host, &row.id, before).await?;
    take_routes(tx, &row, observed).await?;
    // `running` carries `sessionUrl`: it is told once that origin is routed to the front, never taken back by a route.
    let origin = session_host(&row.id, &row.base_domain);
    let routed = observed
        .routes
        .iter()
        .any(|route| route.host == origin && route.state == SessionRouteState::Programmed);
    if current
        && observed.state == SessionState::Running
        && front.is_some()
        && routed
        && row.status == STARTING
    {
        tx.run(
            "UPDATE sessions SET status = ? WHERE id = ?",
            values![RUNNING, &row.id],
        )
        .await?;
        let row = reread(tx, &row.id).await?;
        record_status(tx, host, &row).await?;
    }
    if front.is_some() {
        let taken = front_seq;
        for event in observed
            .events
            .iter()
            .filter(|event| i64::try_from(event.seq).is_ok_and(|seq| seq > taken))
        {
            match read_front_event(&event.event) {
                Some(read) => take_front_event(tx, host, &row, read).await?,
                None => tracing::warn!(
                    session = row.id,
                    "a front's event is none of this generation's; it is dropped"
                ),
            }
            front_seq = i64::try_from(event.seq).unwrap_or(front_seq);
        }
        tx.run(
            "UPDATE sessions SET front_seq = ? WHERE id = ?",
            values![front_seq, &row.id],
        )
        .await?;
    }
    judge_held_opens(tx, &row, false).await?;
    if !current {
        return Ok(());
    }
    let row = reread(tx, &row.id).await?;
    match observed.state {
        SessionState::Suspended if row.is_live() => {
            suspend(tx, host, &row, "the session's workload ended").await?;
        }
        SessionState::Failed if row.is_live() => {
            let message = observed
                .message
                .clone()
                .unwrap_or_else(|| "The session's workload failed.".to_owned());
            lose_runs(tx, &row.id, &message).await?;
            let sql =
                "UPDATE sessions SET status = ?, status_message = ?, ended_at = ?, front_json = NULL WHERE id = ?";
            tx.run(sql, values![FAILED, &message, tx.now, &row.id])
                .await?;
            let row = reread(tx, &row.id).await?;
            record_event(tx, &row.id, &status_event(&row, &[], None, &listener)?).await?;
            publish(tx, host, &row).await?;
        }
        _ => {}
    }
    Ok(())
}

/// What the router says of the session's hosts: a `route` event for the session origin and for each port host whose
/// state or reason changed.
async fn take_routes(
    tx: &Tx<'_>,
    row: &SessionRow,
    observed: &ObservedSession,
) -> Result<(), Failure> {
    let routes: Vec<Value> = observed
        .routes
        .iter()
        .map(|route| json!({ "host": route.host, "port": route.port, "state": route_state(&route.state), "reason": route.reason }))
        .collect();
    let held: Vec<Value> = serde_json::from_str(&row.routes_json)?;
    if held == routes {
        return Ok(());
    }
    let apps = apps_of(tx, &row.id).await?;
    let origin = session_host(&row.id, &row.base_domain);
    for route in observed.routes.iter() {
        let state = route_state(&route.state);
        let before = held.iter().find(|held| held["host"] == json!(route.host));
        if before.is_some_and(|before| {
            before["state"] == json!(state) && before["reason"] == json!(route.reason)
        }) {
            continue;
        }
        let event = if route.host == origin {
            route_event(None, &route.host, None, state, route.reason.as_deref())
        } else {
            let Some(port) = route.port else { continue };
            let owner = apps.iter().find(|app| {
                app.spec()
                    .is_ok_and(|spec| spec.ports.iter().any(|mapping| mapping.port == port))
            });
            route_event(
                owner.map(|app| app.name.as_str()),
                &route.host,
                Some(port),
                state,
                route.reason.as_deref(),
            )
        };
        record_event(tx, &row.id, &event).await?;
    }
    tx.run(
        "UPDATE sessions SET routes_json = ? WHERE id = ?",
        values![Value::Array(routes).to_string(), &row.id],
    )
    .await?;
    Ok(())
}

fn route_state(state: &SessionRouteState) -> &'static str {
    match state {
        SessionRouteState::Pending => "pending",
        SessionRouteState::Programmed => "programmed",
        SessionRouteState::Unprogrammed => "unprogrammed",
    }
}

async fn take_front_event(tx: &Tx<'_>, host: &Host, row: &SessionRow, event: FrontEvent) -> Result<(), Failure> {
    let listener = listener_of_target(tx, &row.target_id).await?;
    match event {
        FrontEvent::App {
            app,
            running,
            ended,
        } => {
            let Some(held) = apps_of(tx, &row.id)
                .await?
                .into_iter()
                .find(|held| held.name == app)
            else {
                return Ok(());
            };
            match running {
                Some(run_id) => {
                    let state = if held.run_id.as_deref() == Some(run_id.as_str()) {
                        Some(RUNNING)
                    } else {
                        held.run_state.as_deref()
                    };
                    let sql =
                        "UPDATE session_apps SET slot = 'running', run_state = ? WHERE session_id = ? AND name = ?";
                    tx.run(sql, values![state, &row.id, &app]).await?;
                    record_event(tx, &row.id, &app_event(&app, Some(&run_id), None)).await?;
                }
                None => {
                    if let (None, Some(reason), Some(run_id), true) =
                        (&ended, &held.lost_reason, &held.run_id, held.runs())
                    {
                        let lost = Ended {
                            run_id: run_id.clone(),
                            code: None,
                            signal: None,
                            reason: Some(reason.clone()),
                        };
                        record_event(tx, &row.id, &app_event(&app, None, Some(&lost))).await?;
                    }
                    let ended_ours = ended
                        .as_ref()
                        .is_some_and(|ended| held.run_id.as_deref() == Some(ended.run_id.as_str()));
                    let state = if ended_ours || held.lost_reason.is_some() {
                        Some("ended")
                    } else {
                        held.run_state.as_deref()
                    };
                    let sql = "UPDATE session_apps SET slot = 'ready', run_state = ?, lost_reason = NULL \
                               WHERE session_id = ? AND name = ?";
                    tx.run(sql, values![state, &row.id, &app]).await?;
                    record_event(tx, &row.id, &app_event(&app, None, ended.as_ref())).await?;
                }
            }
        }
        FrontEvent::Run { app, event } => {
            if let Some(generation) = event.get("generation").and_then(Value::as_i64) {
                let sql = "UPDATE session_apps SET run_generation = ? WHERE session_id = ? AND name = ? AND run_generation < ?";
                tx.run(sql, values![generation, &row.id, &app, generation])
                    .await?;
            }
            record_event(tx, &row.id, &event).await?;
        }
        FrontEvent::Ports { app, ports } => {
            let Some(held) = apps_of(tx, &row.id)
                .await?
                .into_iter()
                .find(|held| held.name == app)
            else {
                return Ok(());
            };
            let spec = held.spec()?;
            let before: Vec<u16> = held
                .announced_json
                .as_deref()
                .map(serde_json::from_str)
                .transpose()?
                .unwrap_or_default();
            let exposed: Vec<_> = ports
                .iter()
                .filter(|port| {
                    port.transport == Transport::Tcp && port.exposure.as_str() == "network"
                })
                .collect();
            let mut added = Vec::new();
            let mut rejected = Vec::new();
            let mut now = Vec::new();
            for port in &exposed {
                let mapped = spec
                    .ports
                    .iter()
                    .any(|mapping| mapping.port == port.port && mapping.is_exposed_tcp());
                if !mapped {
                    let reason =
                        "the session's app set does not map it; it is routed once the app set does";
                    rejected.push(json!({ "port": port.port, "reason": reason }));
                    continue;
                }
                now.push(port.port);
                if !before.contains(&port.port) {
                    let host = port_host(port.port, &row.id, &row.base_domain);
                    let url = port_url(port.port, &row.id, &row.base_domain, &listener);
                    added.push(endpoint(&host, port.port, Transport::Tcp, Some(&url), None));
                }
            }
            let removed: Vec<Value> = before
                .iter()
                .filter(|port| !now.contains(port))
                .map(|port| {
                    let host = port_host(*port, &row.id, &row.base_domain);
                    endpoint(
                        &host,
                        *port,
                        Transport::Tcp,
                        Some(&port_url(*port, &row.id, &row.base_domain, &listener)),
                        None,
                    )
                })
                .collect();
            let sql =
                "UPDATE session_apps SET announced_json = ? WHERE session_id = ? AND name = ?";
            tx.run(sql, values![serde_json::to_string(&now)?, &row.id, &app])
                .await?;
            if !(added.is_empty() && removed.is_empty() && rejected.is_empty()) {
                let mut event = json!({ "type": "endpoints", "app": app });
                for (name, list) in [
                    ("added", added),
                    ("removed", removed),
                    ("rejected", rejected),
                ] {
                    if !list.is_empty() {
                        event[name] = Value::Array(list);
                    }
                }
                record_event(tx, &row.id, &event).await?;
            }
        }
        FrontEvent::Agent(event) => {
            let before = agent_status_now(tx, host, &row.id).await?;
            match event {
                AgentEvent::Running => {
                    let sql = "UPDATE sessions SET agent_running = 1, agent_state = ?, agent_front_reason = NULL, \
                               agent_starts = agent_starts + 1 WHERE id = ?";
                    tx.run(sql, values![AGENT_RUNNING, &row.id]).await?;
                }
                AgentEvent::Available | AgentEvent::Unavailable { .. } => {
                    let state = if event == AgentEvent::Available { AGENT_AVAILABLE } else { AGENT_UNANSWERED };
                    tx.run("UPDATE sessions SET agent_state = ? WHERE id = ?", values![state, &row.id]).await?;
                }
                AgentEvent::Ended { code, signal, reason } => {
                    tracing::warn!(
                        session = row.id,
                        target = row.target_id,
                        code,
                        signal,
                        reason,
                        "a session's agent ended"
                    );
                    let ended = match (code, &signal) {
                        (Some(code), _) => Some(json!({ "code": code })),
                        (None, Some(signal)) => Some(json!({ "signal": signal })),
                        (None, None) => None,
                    };
                    match (ended, AgentEnding::of_reason(reason.as_deref())) {
                        (Some(ended), _) => {
                            let sql = "UPDATE sessions SET agent_running = 0, agent_state = ?, agent_ended_json = ? WHERE id = ?";
                            tx.run(sql, values![AGENT_EXITED, ended.to_string(), &row.id]).await?;
                        }
                        // A deliberate restart: it is starting again, not failed.
                        (None, AgentEnding::Replaced) => {
                            let sql = "UPDATE sessions SET agent_running = 0, agent_state = ? WHERE id = ?";
                            tx.run(sql, values![AGENT_STARTING, &row.id]).await?;
                        }
                        (None, AgentEnding::Exited) => {
                            let sql = "UPDATE sessions SET agent_running = 0, agent_state = ?, agent_ended_json = NULL WHERE id = ?";
                            tx.run(sql, values![AGENT_EXITED, &row.id]).await?;
                        }
                        (None, AgentEnding::NotStarted) => {
                            let sql = "UPDATE sessions SET agent_running = 0, agent_state = ? WHERE id = ?";
                            tx.run(sql, values![AGENT_START_FAILED, &row.id]).await?;
                        }
                    }
                }
            }
            tell_agent_change(tx, host, &row.id, before).await?;
        }
        FrontEvent::OpenUrl {
            app,
            generation,
            url,
        } => {
            let Some(parsed) = parse_open_url(&url) else {
                return Ok(());
            };
            let Some(held) = apps_of(tx, &row.id)
                .await?
                .into_iter()
                .find(|held| held.name == app)
            else {
                return Ok(());
            };
            let generation = i64::try_from(generation).unwrap_or(i64::MAX);
            let mut seen: Vec<String> = match held.open_generation == Some(generation) {
                true => serde_json::from_str(&held.open_seen_json)?,
                false => Vec::new(),
            };
            let written = parsed.as_str().to_owned();
            if seen.contains(&written) || seen.len() >= OPEN_URL_MAX_PER_GENERATION {
                return Ok(());
            }
            seen.push(written.clone());
            let sql =
                "UPDATE session_apps SET open_generation = ?, open_seen_json = ? WHERE session_id = ? AND name = ?";
            tx.run(
                sql,
                values![generation, serde_json::to_string(&seen)?, &row.id, &app],
            )
            .await?;
            let sql = "INSERT INTO session_opens (session_id, seq, app, generation, url, held_at) VALUES (?, \
                       (SELECT coalesce(max(seq), 0) + 1 FROM session_opens WHERE session_id = ?), ?, ?, ?, ?)";
            tx.run(
                sql,
                values![&row.id, &row.id, &app, generation, &written, tx.now],
            )
            .await?;
        }
    }
    Ok(())
}

/// The tcp ports of the session's apps its target routes now, and whether a host is still pending.
async fn routed_ports(tx: &Tx<'_>, session: &str) -> Result<(Vec<u16>, bool), Failure> {
    let row = reread(tx, session).await?;
    let routes: Vec<Value> = serde_json::from_str(&row.routes_json)?;
    let mut routed = Vec::new();
    let mut pending = false;
    for route in &routes {
        let Some(port) = route["port"]
            .as_u64()
            .and_then(|port| u16::try_from(port).ok())
        else {
            continue;
        };
        match route["state"].as_str() {
            Some("programmed") => routed.push(port),
            Some("pending") => pending = true,
            _ => {}
        }
    }
    Ok((routed, pending))
}

/// Classifies the open requests held behind routing: all of them once nothing is pending, those waiting longer
/// than `ROUTING_WAIT_SECONDS` otherwise (or every one, with `all`), each by what is routed now.
async fn judge_held_opens(tx: &Tx<'_>, row: &SessionRow, all: bool) -> Result<(), Failure> {
    let held = tx
        .all(
            "SELECT seq, app, generation, url, held_at FROM session_opens WHERE session_id = ? ORDER BY seq",
            values![&row.id],
        )
        .await?;
    if held.is_empty() {
        return Ok(());
    }
    let (routed, pending) = routed_ports(tx, &row.id).await?;
    let listener = listener_of_target(tx, &row.target_id).await?;
    for mut open in held {
        let (seq, app, generation, url, held_at): (i64, String, i64, String, i64) = (
            open.take("seq")?,
            open.take("app")?,
            open.take("generation")?,
            open.take("url")?,
            open.take("held_at")?,
        );
        if pending && !all && tx.now - held_at < ROUTING_WAIT_SECONDS * SECOND {
            continue;
        }
        tx.run(
            "DELETE FROM session_opens WHERE session_id = ? AND seq = ?",
            values![&row.id, seq],
        )
        .await?;
        // One whose run ended meanwhile is nothing to open.
        let live = apps_of(tx, &row.id)
            .await?
            .into_iter()
            .any(|held| held.name == app && held.runs());
        let Some(parsed) = parse_open_url(&url).filter(|_| live) else {
            continue;
        };
        let reach = classify(&parsed, &row.id, Some(&row.base_domain), &listener, &routed);
        record_event(
            tx,
            &row.id,
            &open_url_event(&app, u64::try_from(generation).unwrap_or(0), &url, reach),
        )
        .await?;
    }
    Ok(())
}

// ---- tending

const LEASE: &str = "sessions";

/// Suspends what idles or ran its limit, deletes what was kept long enough, classifies the open requests whose wait
/// is over, and renders every session's item again, so a new signing key or admitted origin reaches each front.
pub async fn tend(host: &Host, holder: &str) -> Result<(), Failure> {
    use crate::store::leases::{claim, guard, release};
    use crate::{in_read, in_write};
    let store = &host.store;
    let any = in_read!(store, tx => tx.exists("SELECT 1 AS found FROM sessions LIMIT 1", values![]).await)?;
    if !any {
        return Ok(());
    }
    let Some(lease) = claim(store, LEASE, holder, crate::bounds::FORWARD_LEASE).await? else {
        return Ok(());
    };
    let ids: Vec<String> = in_read!(store, tx => {
        let rows = tx.all("SELECT id FROM sessions ORDER BY id LIMIT ?", values![crate::bounds::SESSIONS_TENDED]).await?;
        rows.into_iter().map(|mut row| row.take::<String>("id")).collect::<Result<Vec<_>, Failure>>()
    })?;
    for id in ids {
        in_write!(store, tx => {
            guard(&tx, &lease).await?;
            let row: Option<SessionRow> = select_one(&tx, "WHERE id = ?", values![&id]).await?;
            let Some(row) = row else { return Ok(()) };
            tend_one(&tx, host, row).await
        })?;
    }
    release(store, &lease).await
}

async fn tend_one(tx: &Tx<'_>, host: &Host, row: SessionRow) -> Result<(), Failure> {
    let since = |at: i64, seconds: i64| tx.now - at >= seconds * SECOND;
    match row.status.as_str() {
        STOPPED => {
            let acknowledged = item_of(tx, &row.target_id, ItemKind::Session, &row.id)
                .await?
                .is_none();
            if acknowledged
                || row
                    .ended_at
                    .is_some_and(|at| tx.now - at >= STOPPED_SESSION_KEPT)
            {
                drop_item(tx, &row.target_id, ItemKind::Session, &row.id).await?;
                tx.run("DELETE FROM sessions WHERE id = ?", values![&row.id])
                    .await?;
            }
            return Ok(());
        }
        STARTING | RUNNING if since(row.last_active_at, IDLE_SECONDS) => {
            return suspend(tx, host, &row, "the session was idle").await;
        }
        STARTING | RUNNING if since(row.workload_created_at, RUNNING_SECONDS) => {
            return suspend(tx, host, &row, "the session ran its 6 hours").await;
        }
        SUSPENDED | FAILED => {
            let at = row
                .suspended_at
                .or(row.ended_at)
                .unwrap_or(row.last_active_at);
            if since(at, RETENTION_SECONDS) {
                return stop(tx, &row).await;
            }
        }
        _ => {}
    }
    judge_held_opens(tx, &row, false).await?;
    publish(tx, host, &row).await
}

/// What a session is shown as on the runner protocol: its document.
pub fn session_document(row: &SessionRow, apps: &[SessionAppRow], listener: &Listener) -> Result<Value, Failure> {
    let mut documents = Vec::with_capacity(apps.len());
    for app in apps {
        let spec = app.spec()?;
        let mut document = spec.to_json();
        document["state"] = json!(app.slot);
        document["generation"] = json!(app.run_generation);
        if app.slot == RUNNING {
            if let Some(run_id) = &app.run_id {
                document["runId"] = json!(run_id);
            }
        }
        if let Some(io) = &app.run_io {
            document["io"] = json!(io);
        }
        documents.push(document);
    }
    let status = status_event(row, apps, None, listener)?["status"].clone();
    Ok(json!({
        "sessionId": row.id,
        "workspace": row.workspace,
        "status": status,
        "agent": row.agent_name,
        "config": serde_json::from_str::<Value>(&row.config_json)?,
        "apps": documents,
        "createdAt": instant(row.created_at),
        "lastActiveAt": instant(row.last_active_at),
        "suspendedAt": row.suspended_at.map(instant),
    }))
}
