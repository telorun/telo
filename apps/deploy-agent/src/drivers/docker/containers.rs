//! Instances, as containers. They are started and started again by the agent alone, so what it records of
//! them is all there is to know. No Node twin.

use std::time::Duration;

use serde_json::{json, Map, Value};
use telo_deploy_agent_protocol::ExitReason;
use telorun_http_transport::http::StatusCode;

use super::engine::{encoded, filters, unless_gone, Called};
use super::{bind, confined, Docker, DEPLOYMENT_LABEL, ENVIRONMENT_LABEL, INSTANCE_LABEL, MACHINE_LABEL, ROLE_LABEL};
use crate::bounds::{ENGINE_IDLE, INSTANCE_PROCESSES, OUTPUT_FILES, OUTPUT_FILE_MIB};
use crate::instants::{now, parse};
use crate::machine::instances::{End, InstanceSpec, Seen, SeenState};
use crate::machine::INSTANCE_USER;

impl Docker {
    /// A container's name; its instance's id is random, so nothing else has it.
    fn container(&self, id: &str) -> String {
        format!("telo-{}-{id}", self.machine)
    }

    pub async fn create_instance(&self, spec: &InstanceSpec) -> Called<()> {
        let names = &spec.names;
        let mut host = confined(spec.memory_mib, spec.cpu_millicores, INSTANCE_PROCESSES);
        host["NetworkMode"] = self.network_name(&names.environment_id).into();
        host["Mounts"] = spec.mounts.iter().map(|mount| bind(&mount.from, &mount.at, mount.writable)).collect();
        host["LogConfig"] = json!({
            "Type": "local",
            "Config": { "max-size": format!("{OUTPUT_FILE_MIB}m"), "max-file": OUTPUT_FILES.to_string() },
        });
        let mut endpoints = Map::new();
        let address = json!({ "IPAMConfig": { "IPv4Address": spec.address.to_string() } });
        endpoints.insert(self.network_name(&names.environment_id), address);
        let body = json!({
            "Image": spec.runtime,
            "Entrypoint": ["telo"],
            "Cmd": spec.arguments,
            "Env": spec.environment.iter().map(|(name, value)| format!("{name}={value}")).collect::<Vec<_>>(),
            "User": format!("{INSTANCE_USER}:{INSTANCE_USER}"),
            "WorkingDir": "/tmp",
            "Hostname": names.label,
            "StopTimeout": spec.stop_seconds,
            "Healthcheck": { "Test": ["NONE"] },
            "Labels": {
                MACHINE_LABEL: self.machine,
                ROLE_LABEL: "instance",
                ENVIRONMENT_LABEL: names.environment_id,
                DEPLOYMENT_LABEL: spec.deployment_id,
                INSTANCE_LABEL: spec.id,
                "deploy.telo.run/project": names.project,
                "deploy.telo.run/stage": names.stage,
                "deploy.telo.run/app": names.app,
            },
            "HostConfig": host,
            "NetworkingConfig": { "EndpointsConfig": endpoints },
        });
        let path = format!("/containers/create?name={}", encoded(&self.container(&spec.id)));
        match self.engine.post(&path, Some(&body)).await {
            Ok(_) => Ok(()),
            // Made by a try before this one.
            Err(error) if error.is(StatusCode::CONFLICT) => Ok(()),
            Err(error) => Err(error),
        }
    }

    pub async fn start_instance(&self, id: &str) -> Called<()> {
        self.engine.post(&format!("/containers/{}/start", self.container(id)), None).await.map(drop)
    }

    pub async fn stop_instance(&self, id: &str, seconds: u64) -> Called<()> {
        let path = format!("/containers/{}/stop?t={seconds}", self.container(id));
        let within = ENGINE_IDLE + Duration::from_secs(seconds);
        unless_gone(self.engine.post_within(&path, None, within).await.map(drop))
    }

    pub async fn remove_instance(&self, id: &str) -> Called<()> {
        self.engine.remove_container(&self.container(id)).await
    }

    pub async fn instances_seen(&self, environment_id: Option<&str>) -> Called<Vec<Seen>> {
        let mut of_ours = self.of_ours(Some("instance"));
        if let (Some(id), Some(labels)) = (environment_id, of_ours["label"].as_array_mut()) {
            labels.push(format!("{ENVIRONMENT_LABEL}={id}").into());
        }
        let path = format!("/containers/json?all=1&filters={}", filters(&of_ours));
        let containers: Vec<Value> = self.engine.get(&path).await?;
        let mut seen = Vec::new();
        for container in containers {
            let labels = &container["Labels"];
            let (Some(id), Some(environment)) = (labels[INSTANCE_LABEL].as_str(), labels[ENVIRONMENT_LABEL].as_str())
            else {
                continue;
            };
            let state = match container["State"].as_str() {
                Some("created") => SeenState::Made,
                Some("running" | "restarting" | "paused") => SeenState::Running,
                _ => {
                    let path = format!("/containers/{}/json", container["Id"].as_str().unwrap_or_default());
                    let inspected: Called<Value> = self.engine.get(&path).await;
                    match inspected {
                        // It may run again by the time it is looked at.
                        Ok(inspected) if inspected["State"]["Running"] == true => SeenState::Running,
                        Ok(inspected) => SeenState::Ended(end_of(&inspected["State"])),
                        Err(error) if error.is(StatusCode::NOT_FOUND) => continue,
                        Err(error) => return Err(error),
                    }
                }
            };
            seen.push(Seen { id: id.to_owned(), environment_id: environment.to_owned(), state });
        }
        Ok(seen)
    }
}

fn end_of(state: &Value) -> End {
    let code = state["ExitCode"].as_i64();
    let signal = code.and_then(signal_of);
    let reason = match (state["OOMKilled"].as_bool(), code) {
        (Some(true), _) => ExitReason::OutOfMemory,
        (_, Some(0)) => ExitReason::Finished,
        (_, Some(137)) => ExitReason::Killed,
        (_, Some(_)) => ExitReason::Failed,
        _ => ExitReason::Unknown,
    };
    let at = state["FinishedAt"].as_str().and_then(parse).filter(|at| *at > 0).unwrap_or_else(now);
    End { at, code, signal: signal.map(str::to_owned), reason }
}

/// The signal a status says something was ended by.
fn signal_of(code: i64) -> Option<&'static str> {
    Some(match code {
        129 => "SIGHUP",
        130 => "SIGINT",
        131 => "SIGQUIT",
        132 => "SIGILL",
        134 => "SIGABRT",
        135 => "SIGBUS",
        136 => "SIGFPE",
        137 => "SIGKILL",
        139 => "SIGSEGV",
        141 => "SIGPIPE",
        143 => "SIGTERM",
        _ => return None,
    })
}
