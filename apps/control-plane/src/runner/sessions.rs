//! The session routes of the runner protocol: create, list, read, delete, the app set, the agent, runs, reloads,
//! suspension and resumption. The owner is the account an access token stands for; another account's session
//! answers as one that does not exist. No Node twin.

use std::sync::Arc;

use serde_json::{json, Value};
use telo_sessions::directory::apps::resolve_apps;
use telo_sessions::directory::placement::missing_message;
use telo_sessions::directory::requests::{
    read_create_session, read_run_app, read_set_agent, read_set_apps,
};
use telorun_http_transport::http::Method;

use super::runtimes::{resolve, resolve_agent};
use super::{body, events, not_found, refused};
use crate::bounds::{RUN_ENV_BYTES, SESSION_RETRY_SECONDS};
use crate::error::Failure;
use crate::host::Host;
use crate::identity::caller::{still_works, Caller};
use crate::instants::instant;
use crate::model::placements::target_by_id;
use crate::model::sessions::{
    agent_status_before, apps_of, ask_reload, ask_run, ask_stop, create, place, resumable, resume,
    running_of_owner, session_by_id, session_document, session_of_workspace, set_agent, set_apps, stop,
    suspend, tell_agent_change, touch, NewSession, SessionRow, Unresumable, FAILED, RUNNING, SUSPENDED,
};
use crate::protocol::message::{Incoming, Outgoing};
use crate::protocol::refusal::Refusal;
use crate::store::records::select;
use crate::store::Tx;
use crate::{in_read, in_write, values};

pub async fn route(
    host: &Arc<Host>,
    incoming: Incoming,
    caller: Caller,
    method: &Method,
    segments: &[&str],
) -> Result<Outgoing, Failure> {
    match (method, segments) {
        (&Method::POST, []) => create_session(host, incoming, &caller).await,
        (&Method::GET, []) => list(host, incoming, &caller).await,
        (&Method::GET, [id]) => read(host, &caller, id).await,
        (&Method::DELETE, [id]) => delete(host, &caller, id).await,
        (&Method::GET, [id, "events"]) => events::follow(host, incoming, caller, id).await,
        (&Method::PUT, [id, "apps"]) => put_apps(host, incoming, &caller, id).await,
        (&Method::PUT, [id, "agent"]) => put_agent(host, incoming, &caller, id).await,
        (&Method::POST, [id, "apps", app, "run"]) => run(host, incoming, &caller, id, app).await,
        (&Method::POST, [id, "apps", app, "stop"]) => stop_run(host, &caller, id, app).await,
        (&Method::POST, [id, "reload"]) => reload(host, incoming, &caller, id).await,
        (&Method::POST, [id, "suspend"]) => suspend_session(host, &caller, id).await,
        (&Method::POST, [id, "resume"]) => resume_session(host, &caller, id).await,
        _ => Err(refused(
            404,
            "not_found",
            "The runner protocol has no such route.",
        )),
    }
}

pub(super) fn owner(caller: &Caller) -> &str {
    &caller.principal.id
}

/// The caller's session `id`, in a transaction: another's is none.
pub(crate) async fn owned(tx: &Tx<'_>, caller: &Caller, id: &str) -> Result<SessionRow, Failure> {
    match session_by_id(tx, id).await? {
        Some(row) if row.owner_id == owner(caller) => Ok(row),
        _ => Err(not_found()),
    }
}

/// A write is made only while the credential it is made with still works.
pub(super) async fn living(tx: &Tx<'_>, caller: &Caller) -> Result<(), Failure> {
    match still_works(tx, caller.credential, &caller.token_id).await? {
        true => Ok(()),
        false => Err(refused(
            401,
            "invalid_token",
            "The access token is not valid here: sign in again.",
        )),
    }
}

fn session_url_of(host: &Host, id: &str) -> String {
    format!(
        "{}{}/sessions/{id}/events",
        host.address,
        crate::protocol::discovery::RUNNER_PATH
    )
}

/// The agent a session asks for, as this control plane offers it. An app declaring its port is no refusal: the app
/// wins, and the agent waits (`agent_port_conflict`) until none does.
fn admit_agent(host: &Host, asked: Option<&str>) -> Result<Option<String>, Failure> {
    let Some(asked) = asked else {
        return Ok(None);
    };
    let Some(offered) = host
        .sessions
        .agent
        .as_ref()
        .filter(|offered| offered.name == asked)
    else {
        let offered = host
            .sessions
            .agent
            .as_ref()
            .map(|offered| format!(" It offers {}.", offered.name))
            .unwrap_or_default();
        return Err(refused(
            400,
            "unknown_agent",
            format!("This control plane offers no agent '{asked}'.{offered}"),
        ));
    };
    Ok(Some(offered.name.clone()))
}

fn reserved(host: &Host) -> Option<&str> {
    host.sessions
        .agent
        .as_ref()
        .map(|agent| agent.name.as_str())
}

async fn create_session(
    host: &Arc<Host>,
    incoming: Incoming,
    caller: &Caller,
) -> Result<Outgoing, Failure> {
    let request = read_create_session(&body(incoming).await?)?;
    if !request.config.is_empty() {
        return Err(refused(
            400,
            "invalid_config",
            "A session of this control plane takes no config.",
        ));
    }
    let apps = resolve_apps(request.apps, reserved(host))?;
    let agent = admit_agent(host, request.agent.as_deref())?;
    let runtimes = resolve(host, &apps).await??;
    // The agent's telo not had is its own state: the session is made, the agent asked for once it is had.
    let agent_runtime = match &agent {
        Some(_) => resolve_agent(host).await?,
        None => Err(String::new()),
    };
    let row = in_write!(&host.store, tx => {
        living(&tx, caller).await?;
        if let Some(held) = session_of_workspace(&tx, owner(caller), &request.workspace).await? {
            let message = format!("You have a session of {} already.", request.workspace);
            return Err(Refusal::runner(telo_sessions::directory::Refusal::new(409, "session_exists", message).with("sessionId", held.id)).into());
        }
        refuse_past_owner_cap(&tx, host, caller).await?;
        let target = match place(&tx).await? {
            Ok(target) => target,
            Err(skipped) => return Err(refused(409, "session_target_missing", missing_message(&skipped))),
        };
        let new = NewSession {
            owner: owner(caller).to_owned(),
            workspace: request.workspace.clone(),
            apps: apps.clone(),
            runtimes: runtimes.clone(),
            agent: agent.clone(),
            agent_runtime: agent_runtime.clone(),
            config: request.config.clone(),
        };
        create(&tx, host, &target, new).await
    })?;
    let answer = json!({ "sessionId": row.id, "streamUrl": session_url_of(host, &row.id), "createdAt": instant(row.created_at) });
    Outgoing::json(201, &answer)
}

/// `429 too_many_sessions` for an owner running as many sessions as the control plane allows.
async fn refuse_past_owner_cap(tx: &Tx<'_>, host: &Host, caller: &Caller) -> Result<(), Failure> {
    let Some(cap) = host.sessions.max_per_owner else {
        return Ok(());
    };
    let running = running_of_owner(tx, owner(caller)).await?;
    if u64::try_from(running).unwrap_or(0) >= cap {
        let message =
            format!("You have {running} running sessions, the most this control plane allows. Suspend one first.");
        return Err(refused(429, "too_many_sessions", message));
    }
    Ok(())
}

async fn list(host: &Host, incoming: Incoming, caller: &Caller) -> Result<Outgoing, Failure> {
    let workspace = incoming
        .query()
        .into_iter()
        .find(|(name, _)| name == "workspace")
        .map(|(_, value)| value);
    let rows: Vec<SessionRow> = in_read!(&host.store, tx => {
        let (mut rest, mut values) = ("WHERE owner_id = ? AND status <> 'stopped'".to_owned(), values![owner(caller)]);
        if let Some(workspace) = &workspace {
            rest.push_str(" AND workspace = ?");
            values.push(workspace.as_str().into());
        }
        rest.push_str(" ORDER BY last_active_at DESC, id");
        select(&tx, &rest, values).await
    })?;
    let sessions: Vec<Value> = rows
        .iter()
        .map(|row| {
            json!({ "sessionId": row.id, "workspace": row.workspace, "status": row.status, "lastActiveAt": instant(row.last_active_at) })
        })
        .collect();
    Outgoing::json(200, &json!({ "sessions": sessions }))
}

async fn read(host: &Host, caller: &Caller, id: &str) -> Result<Outgoing, Failure> {
    let document = in_read!(&host.store, tx => {
        let row = owned(&tx, caller, id).await?;
        let listener = crate::model::addresses::listener_of_target(&tx, &row.target_id).await?;
        session_document(&row, &apps_of(&tx, &row.id).await?, &listener)
    })?;
    Outgoing::json(200, &document)
}

async fn delete(host: &Host, caller: &Caller, id: &str) -> Result<Outgoing, Failure> {
    in_write!(&host.store, tx => {
        living(&tx, caller).await?;
        let row = owned(&tx, caller, id).await?;
        stop(&tx, &row).await
    })?;
    Ok(Outgoing::empty(204))
}

async fn put_apps(
    host: &Arc<Host>,
    incoming: Incoming,
    caller: &Caller,
    id: &str,
) -> Result<Outgoing, Failure> {
    // An app may declare the agent's port: it wins, and the agent waits until none does.
    let apps = resolve_apps(read_set_apps(&body(incoming).await?)?, reserved(host))?;
    let runtimes = resolve(host, &apps).await??;
    let names: Vec<String> = apps.iter().map(|app| app.name.clone()).collect();
    in_write!(&host.store, tx => {
        living(&tx, caller).await?;
        let row = owned(&tx, caller, id).await?;
        let before = agent_status_before(&tx, host, &row.id).await?;
        set_apps(&tx, &row.id, &apps, &runtimes).await?;
        touch(&tx, &row.id).await?;
        tell_agent_change(&tx, host, &row.id, before).await?;
        crate::model::sessions::publish(&tx, host, &row).await
    })?;
    Outgoing::json(202, &json!({ "apps": names }))
}

async fn put_agent(
    host: &Arc<Host>,
    incoming: Incoming,
    caller: &Caller,
    id: &str,
) -> Result<Outgoing, Failure> {
    // The name it has already starts it afresh. An app declaring its port, or its telo not had, is the agent's
    // state, never a refusal.
    let asked = read_set_agent(&body(incoming).await?)?.name;
    in_read!(&host.store, tx => owned(&tx, caller, id).await.map(drop))?;
    let agent = admit_agent(host, asked.as_deref())?;
    let runtime = match &agent {
        Some(_) => Some(resolve_agent(host).await?),
        None => None,
    };
    in_write!(&host.store, tx => {
        living(&tx, caller).await?;
        let row = owned(&tx, caller, id).await?;
        let runtime = runtime.as_ref().map(|had| had.as_deref().map_err(String::as_str));
        set_agent(&tx, host, &row, agent.as_deref(), runtime).await
    })?;
    Outgoing::json(202, &json!({ "agent": agent }))
}

/// The session runs, or its routes that need its workload answer `409 not_running`.
fn running(row: &SessionRow) -> Result<(), Failure> {
    match row.status.as_str() {
        RUNNING => Ok(()),
        _ => Err(refused(
            409,
            "not_running",
            format!("The session is {}: resume it first.", row.status),
        )),
    }
}

async fn run(
    host: &Arc<Host>,
    incoming: Incoming,
    caller: &Caller,
    id: &str,
    app: &str,
) -> Result<Outgoing, Failure> {
    let request = read_run_app(&body(incoming).await?)?;
    let env_bytes = serde_json::to_vec(&request.env)?.len();
    if env_bytes > RUN_ENV_BYTES {
        return Err(refused(
            413,
            "payload_too_large",
            format!("A run's env is at most {RUN_ENV_BYTES} bytes of JSON."),
        ));
    }
    let run_id = in_write!(&host.store, tx => {
        living(&tx, caller).await?;
        let row = owned(&tx, caller, id).await?;
        let held = apps_of(&tx, &row.id).await?.into_iter().find(|held| held.name == app);
        let held = held.ok_or_else(|| refused(404, "unknown_app", format!("The session has no app '{app}'.")))?;
        running(&row)?;
        if held.slot == "pending" {
            return Err(refused(409, "app_not_ready", format!("App '{app}' is not ready yet.")));
        }
        if held.run_wanted.as_deref() == Some(RUNNING) && held.run_state.as_deref() != Some("ended") {
            return Err(refused(409, "run_active", format!("App '{app}' runs already: stop it first.")));
        }
        ask_run(&tx, host, &row, app, &request).await
    })?;
    Outgoing::json(202, &json!({ "runId": run_id }))
}

async fn stop_run(
    host: &Arc<Host>,
    caller: &Caller,
    id: &str,
    app: &str,
) -> Result<Outgoing, Failure> {
    let run_id = in_write!(&host.store, tx => {
        living(&tx, caller).await?;
        let row = owned(&tx, caller, id).await?;
        let held = apps_of(&tx, &row.id).await?.into_iter().find(|held| held.name == app);
        let held = held.ok_or_else(|| refused(404, "unknown_app", format!("The session has no app '{app}'.")))?;
        ask_stop(&tx, host, &row, &held).await
    })?;
    Outgoing::json(202, &json!({ "runId": run_id }))
}

async fn reload(
    host: &Arc<Host>,
    incoming: Incoming,
    caller: &Caller,
    id: &str,
) -> Result<Outgoing, Failure> {
    let only = incoming
        .query()
        .into_iter()
        .find(|(name, _)| name == "app")
        .map(|(_, value)| value);
    let reloaded = in_write!(&host.store, tx => {
        living(&tx, caller).await?;
        let row = owned(&tx, caller, id).await?;
        running(&row)?;
        let apps: Vec<String> = apps_of(&tx, &row.id).await?.into_iter().map(|app| app.name).collect();
        let chosen = match &only {
            Some(app) if !apps.contains(app) => {
                return Err(refused(404, "unknown_app", format!("The session has no app '{app}'.")));
            }
            Some(app) => vec![app.clone()],
            None => apps,
        };
        ask_reload(&tx, host, &row, &chosen).await?;
        Ok(chosen)
    })?;
    Outgoing::json(202, &json!({ "reloaded": reloaded }))
}

async fn suspend_session(host: &Arc<Host>, caller: &Caller, id: &str) -> Result<Outgoing, Failure> {
    in_write!(&host.store, tx => {
        living(&tx, caller).await?;
        let row = owned(&tx, caller, id).await?;
        if !row.is_live() {
            return Err(refused(409, "not_running", format!("The session is {} already.", row.status)));
        }
        suspend(&tx, host, &row, "the session was suspended").await
    })?;
    Outgoing::json(202, &json!({ "sessionId": id }))
}

async fn resume_session(host: &Arc<Host>, caller: &Caller, id: &str) -> Result<Outgoing, Failure> {
    let answered = in_write!(&host.store, tx => {
        living(&tx, caller).await?;
        let row = owned(&tx, caller, id).await?;
        if !matches!(row.status.as_str(), SUSPENDED | FAILED) {
            return Err(refused(409, "not_suspended", format!("The session is {}.", row.status)));
        }
        let target = target_by_id(&tx, &row.target_id).await?;
        let Some(target) = target else {
            return Err(refused(409, "session_target_unavailable", "Its target is gone. Start this workspace's session anew; its app data and agent conversation are lost."));
        };
        match resumable(&tx, &target).await? {
            Err(Unresumable::Unavailable) => {
                let message = format!(
                    "{} no longer takes sessions. Start this workspace's session anew; its app data and agent conversation are lost.",
                    target.name
                );
                return Err(refused(409, "session_target_unavailable", message));
            }
            Err(Unresumable::Full { running, max }) => {
                refuse_past_owner_cap(&tx, host, caller).await?;
                let message = format!("{} runs {running} of {max} sessions. Try again shortly.", target.name);
                let refusal = Refusal::runner(telo_sessions::directory::Refusal::new(503, "overloaded", message));
                return Err(refusal.retry(SESSION_RETRY_SECONDS).into());
            }
            Ok(()) => {}
        }
        refuse_past_owner_cap(&tx, host, caller).await?;
        resume(&tx, host, &row).await
    });
    answered?;
    Outgoing::json(202, &json!({ "sessionId": id }))
}

/// Whether a session would be placed now: `ready`, or why not.
pub async fn probe(host: &Host) -> Result<Outgoing, Failure> {
    let placed = in_read!(&host.store, tx => place(&tx).await)?;
    match placed {
        Ok(_) => Outgoing::json(200, &json!({ "status": "ready" })),
        Err(skipped) => Outgoing::json(
            200,
            &json!({ "status": "unavailable", "message": missing_message(&skipped) }),
        ),
    }
}
