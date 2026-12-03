//! What this machine runs, as its ledger has it: read beside a running agent, with nothing asked of anybody.
//! No Node twin.

use std::path::Path;

use serde::Serialize;
use telo_deploy_agent_protocol::{DeploymentProgress, DesiredEnvironment, DesiredVolume};

use crate::error::Refusal;
use crate::identity::Identity;
use crate::ledger::{read_document, Held, Kind, Ledger, LedgerError};
use crate::machine::file_ledger::FileLedger;
use crate::machine::run::Run;
use crate::state_lock::StateLock;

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

fn failed(error: LedgerError) -> Refusal {
    Refusal::other(error.to_string())
}

pub async fn status(state: &Path) -> Result<Status, Refusal> {
    let identity = Identity::read(state)?;
    let running = match state.is_dir() {
        true => {
            let held = StateLock::try_acquire(state);
            held.map_err(|error| Refusal::other(format!("{}: {error}", state.display())))?.is_none()
        }
        false => false,
    };
    let target = identity.and_then(|identity| identity.enrolled).map(|enrolled| Target {
        id: enrolled.target_id,
        name: enrolled.target_name,
        agent_id: enrolled.agent_id,
        control_plane: enrolled.control_plane,
    });
    let ledger = FileLedger::new(state);
    let mut environments = Vec::new();
    for id in ledger.ids(Kind::Environment).await.map_err(failed)? {
        let held: Option<Held<DesiredEnvironment>> =
            read_document(&ledger, Kind::Environment, &id).await.map_err(failed)?;
        let Some(DesiredEnvironment::Present(environment)) = held.map(|held| held.item) else { continue };
        let run: Option<Run> = read_document(&ledger, Kind::Run, &id).await.map_err(failed)?;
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
        let held: Option<Held<DesiredVolume>> = read_document(&ledger, Kind::Volume, &id).await.map_err(failed)?;
        let Some(DesiredVolume::Present(volume)) = held.map(|held| held.item) else { continue };
        let directory = state.join("volumes").join(&id).display().to_string();
        volumes.push(VolumeStatus { id, environment_id: volume.environment_id, need: volume.need, directory });
    }
    Ok(Status { version: crate::version(), running, target, environments, volumes })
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
            lines.push(format!("volume {} {}", volume.id, volume.directory));
        }
    }
    lines.push(String::new());
    lines.join("\n")
}
