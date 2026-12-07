//! What this machine runs, as its ledger has it: read beside a running agent, with nothing asked of anybody.
//! No Node twin.

use serde::Serialize;
use telo_agent_protocol::{DeploymentProgress, DesiredEnvironment, DesiredSession, DesiredVolume};

use crate::agent_state::AgentState;
use crate::error::Refusal;
use crate::identity::Identity;
use crate::ledger::{read_document, Held, Kind, Ledger, LedgerError};
use crate::machine::run::Run;
use crate::sessions::{recorded, WorkloadRecord, Why};

/// `status --json`. No value, secret or key is in it.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub version: &'static str,
    /// Whether an agent runs on this machine now.
    pub running: bool,
    /// Null for a machine that is no target's agent.
    pub target: Option<Target>,
    pub environments: Vec<EnvironmentStatus>,
    pub volumes: Vec<VolumeStatus>,
    pub sessions: Vec<SessionStatus>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Target {
    pub id: String,
    pub name: String,
    pub agent_id: String,
    pub control_plane: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnvironmentStatus {
    pub id: String,
    pub project: String,
    pub stage: String,
    pub app: String,
    pub suspended: bool,
    pub serving: Option<String>,
    /// What is being made to serve, or could not be.
    pub deployment: Option<String>,
    pub status: Option<String>,
    pub message: Option<String>,
    pub instances: usize,
    pub subnet: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VolumeStatus {
    pub id: String,
    pub environment_id: String,
    pub need: Option<String>,
    pub directory: String,
}

/// A session as the ledger has it: nothing was asked of its front.
#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SessionStatus {
    pub id: String,
    /// Of the item held.
    pub generation: u64,
    /// `starting` until its workload is made, `running` once it is and nothing ended it, `suspended`, `failed`.
    pub state: &'static str,
    pub message: Option<String>,
    pub origin: String,
    /// The front's session listener, where its workload was made; null before.
    pub front: Option<String>,
    pub apps: Vec<SessionAppStatus>,
    /// The session agent's name; null for none.
    pub agent: Option<String>,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SessionAppStatus {
    pub name: String,
    /// The run the item names and the state it wants it in; null before the first.
    pub run: Option<SessionRunStatus>,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SessionRunStatus {
    pub id: String,
    pub wanted: String,
    /// Whether the front was asked to run it; null where it was not asked about this run.
    pub asked_to_run: Option<bool>,
}

fn failed(error: LedgerError) -> Refusal {
    Refusal::other(error.to_string())
}

pub async fn status(state: &AgentState) -> Result<Status, Refusal> {
    let identity = Identity::load(state).await?;
    let running = state.running().await?;
    let target = identity.and_then(|identity| identity.enrolled).map(|enrolled| Target {
        id: enrolled.target_id,
        name: enrolled.target_name,
        agent_id: enrolled.agent_id,
        control_plane: enrolled.control_plane,
    });
    let ledger = state.ledger().await?;
    let ledger = &*ledger;
    let mut environments = Vec::new();
    for id in ledger.ids(Kind::Environment).await.map_err(failed)? {
        let held: Option<Held<DesiredEnvironment>> =
            read_document(ledger, Kind::Environment, &id).await.map_err(failed)?;
        let Some(DesiredEnvironment::Present(environment)) = held.map(|held| held.item) else { continue };
        let run: Option<Run> = read_document(ledger, Kind::Run, &id).await.map_err(failed)?;
        let run = run.unwrap_or_default();
        let last = run.last.as_ref().filter(|last| last.status != DeploymentProgress::Healthy);
        environments.push(EnvironmentStatus {
            id,
            project: environment.names.project,
            stage: environment.names.stage,
            app: environment.names.app,
            suspended: environment.suspended,
            serving: run.serving.map(|version| version.deployment.id),
            deployment: last.map(|last| last.deployment_id.clone()),
            status: last.map(|last| last.status.as_str().to_owned()),
            message: last.and_then(|last| last.outcome.as_ref()).map(|outcome| outcome.message.clone()),
            instances: run.instances.len(),
            subnet: run.subnet.map(|subnet| subnet.to_string()),
        });
    }
    let mut volumes = Vec::new();
    for id in ledger.ids(Kind::Volume).await.map_err(failed)? {
        let held: Option<Held<DesiredVolume>> = read_document(ledger, Kind::Volume, &id).await.map_err(failed)?;
        let Some(DesiredVolume::Present(volume)) = held.map(|held| held.item) else { continue };
        // A cluster's volume is no directory.
        let directory = match state.is_cluster() {
            false => state.path().join("volumes").join(&id).display().to_string(),
            true => String::new(),
        };
        volumes.push(VolumeStatus { id, environment_id: volume.environment_id, need: volume.need, directory });
    }
    let sessions = sessions(ledger).await?;
    Ok(Status { version: crate::version(), running, target, environments, volumes, sessions })
}

/// The present sessions the ledger holds, judged as the substrate judges them but from the records alone.
async fn sessions(ledger: &dyn Ledger) -> Result<Vec<SessionStatus>, Refusal> {
    let mut sessions = Vec::new();
    for id in ledger.ids(Kind::Session).await.map_err(failed)? {
        let held: Option<Held<DesiredSession>> = read_document(ledger, Kind::Session, &id).await.map_err(failed)?;
        let Some(DesiredSession::Present(present)) = held.map(|held| held.item) else { continue };
        let record = recorded(ledger, &id).await.map_err(Refusal::other)?.unwrap_or_default();
        let (state, message) = judged(&record, present.suspended, &present.created_at, present.generation);
        let apps = present
            .apps
            .iter()
            .map(|app| SessionAppStatus {
                name: app.name.clone(),
                run: app.run.as_ref().map(|run| SessionRunStatus {
                    id: run.run_id.clone(),
                    wanted: run.state.as_str().to_owned(),
                    asked_to_run: record
                        .asked
                        .get(&app.name)
                        .and_then(|asked| asked.run.as_ref())
                        .filter(|(asked, _)| *asked == run.run_id)
                        .map(|(_, running)| *running),
                }),
            })
            .collect();
        sessions.push(SessionStatus {
            id,
            generation: present.generation,
            state,
            message,
            origin: present.origin.clone(),
            front: record.made.as_ref().map(|made| made.front.session.to_string()),
            apps,
            agent: present.agent.as_ref().map(|agent| agent.name.clone()),
        });
    }
    Ok(sessions)
}

fn judged(record: &WorkloadRecord, suspended: bool, created_at: &str, generation: u64) -> (&'static str, Option<String>) {
    if suspended {
        return ("suspended", None);
    }
    let ended = record.ended.as_ref().filter(|ended| {
        ended.created_at == created_at && (!matches!(ended.why, Why::Failed(_)) || ended.generation >= generation)
    });
    match ended.map(|ended| &ended.why) {
        Some(Why::Failed(message)) => ("failed", Some(message.clone())),
        Some(Why::Lifetime | Why::Generation(_)) => ("suspended", None),
        None => match &record.made {
            Some(made) if made.created_at == created_at => ("running", None),
            _ => ("starting", None),
        },
    }
}

/// For a person.
pub fn text(status: &Status) -> String {
    let mut lines = Vec::new();
    lines.push(match &status.target {
        Some(target) => format!("{} of {}", target.name, target.control_plane),
        None => "This machine is no target's agent.".to_owned(),
    });
    lines.push(format!(
        "agent {} {}",
        status.version,
        if status.running { "runs" } else { "does not run; what it started goes on running" }
    ));
    for environment in &status.environments {
        let EnvironmentStatus { project, stage, app, .. } = environment;
        lines.push(String::new());
        lines.push(format!("{app} · {stage} · {project}"));
        let serving = match (&environment.serving, environment.suspended) {
            (_, true) => "suspended".to_owned(),
            (Some(serving), _) => format!("{serving} serves, {} instances", environment.instances),
            (None, _) => "nothing serves".to_owned(),
        };
        lines.push(format!("  {serving}"));
        if let (Some(deployment), Some(of)) = (&environment.deployment, &environment.status) {
            let message = environment.message.as_deref().unwrap_or_default();
            lines.push(format!("  {deployment} {of} {message}").trim_end().to_owned());
        }
    }
    if !status.volumes.is_empty() {
        lines.push(String::new());
        for volume in &status.volumes {
            lines.push(format!("volume {} {}", volume.id, volume.directory).trim_end().to_owned());
        }
    }
    for session in &status.sessions {
        lines.push(String::new());
        lines.push(format!("session {} · {}", session.id, session.origin));
        let front = session.front.as_deref().map(|front| format!(", front {front}")).unwrap_or_default();
        let message = session.message.as_deref().map(|message| format!(" {message}")).unwrap_or_default();
        lines.push(format!("  {}{message}, generation {}{front}", session.state, session.generation));
        for app in &session.apps {
            lines.push(match &app.run {
                Some(run) => format!("  {} runs {} wanted {}", app.name, run.id, run.wanted),
                None => format!("  {} has no run", app.name),
            });
        }
    }
    lines.push(String::new());
    lines.join("\n")
}

#[cfg(test)]
mod tests {
    use serde_json::{json, Value};

    use super::*;
    use crate::ledger::{write_document, MemoryLedger};

    fn item(id: &str, generation: u64, suspended: bool, run: Option<Value>) -> Held<Value> {
        let item = json!({
            "state": "present", "sessionId": id, "generation": generation, "owner": "acc_0000000001",
            "origin": format!("https://{id}.apps.example.com"), "host": format!("{id}.apps.example.com"),
            "createdAt": "2026-12-06T10:00:00Z", "suspended": suspended,
            "authority": { "issuer": "https://telo.apps.example.com", "keys": [], "origins": [] },
            "reloadsPerMinute": 120,
            "apps": [{
                "name": "shop", "entry": "telo.yaml", "ports": [], "run": run, "reloads": 0,
                "runtime": { "telo": "0.150.0", "kernel": "node", "artifacts": [{ "type": "binary",
                    "file": "telo-0.150.0-linux-amd64-gnu.tar.gz", "os": "linux", "arch": "amd64", "libc": "gnu",
                    "sha256": "d".repeat(64) }] },
            }],
            "agent": null,
        });
        Held { generation, fingerprint: "f".repeat(64), item, names: None }
    }

    fn made(ended: Value) -> Value {
        json!({
            "made": { "createdAt": "2026-12-06T10:00:00Z", "token": "t",
                      "front": { "control": "127.0.0.1:4001", "session": "127.0.0.1:4000", "ports": "127.0.0.1" } },
            "ended": ended, "instance": null, "answered": 0,
            "asked": { "shop": { "run": ["run_1", true], "reloads": 0 } }, "inspect": {},
        })
    }

    #[tokio::test]
    async fn the_sessions_are_listed_from_the_ledger_with_their_apps_runs_and_front() {
        let ledger = MemoryLedger::default();
        let run = json!({ "runId": "run_1", "state": "running", "io": "streams", "cols": null, "rows": null,
                          "env": null, "graceMs": 2000 });
        write_document(&ledger, Kind::Session, "aaaaaa", &item("aaaaaa", 3, false, Some(run))).await.unwrap();
        write_document(&ledger, Kind::SessionWorkload, "aaaaaa", &made(Value::Null)).await.unwrap();
        write_document(&ledger, Kind::Session, "bbbbbb", &item("bbbbbb", 1, false, None)).await.unwrap();
        let ended = json!({ "createdAt": "2026-12-06T10:00:00Z", "generation": 1, "why": { "failed": "Its front ended by itself." } });
        write_document(&ledger, Kind::Session, "cccccc", &item("cccccc", 1, false, None)).await.unwrap();
        write_document(&ledger, Kind::SessionWorkload, "cccccc", &made(ended)).await.unwrap();
        write_document(&ledger, Kind::Session, "dddddd", &item("dddddd", 1, true, None)).await.unwrap();
        let sessions = sessions(&ledger).await.unwrap();
        let seen: Vec<_> = sessions.iter().map(|session| (session.id.as_str(), session.state, session.front.as_deref())).collect();
        assert_eq!(
            seen,
            [
                ("aaaaaa", "running", Some("127.0.0.1:4000")),
                ("bbbbbb", "starting", None),
                ("cccccc", "failed", Some("127.0.0.1:4000")),
                ("dddddd", "suspended", None),
            ]
        );
        assert_eq!(sessions[2].message.as_deref(), Some("Its front ended by itself."));
        let run = sessions[0].apps[0].run.as_ref().unwrap();
        assert_eq!((run.id.as_str(), run.wanted.as_str(), run.asked_to_run), ("run_1", "running", Some(true)));
        let text = text(&Status {
            version: "0",
            running: true,
            target: None,
            environments: Vec::new(),
            volumes: Vec::new(),
            sessions,
        });
        assert!(text.contains("session aaaaaa · https://aaaaaa.apps.example.com\n  running, generation 3, front 127.0.0.1:4000\n  shop runs run_1 wanted running"));
    }
}
