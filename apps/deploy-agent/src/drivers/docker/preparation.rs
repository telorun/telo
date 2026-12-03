//! A preparation, in a container that shares a network with its relay and with nothing else. No Node twin.

use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;
use std::rc::Weak;
use std::time::Duration;

use serde_json::{json, Map, Value};
use tokio::sync::mpsc;
use tokio::time::sleep;

use super::engine::{encoded, filters, unless_gone, Called};
use super::{bind, confined, Docker, Sweep, MACHINE_LABEL, PREPARATION_LABEL, ROLE_LABEL};
use crate::bounds::{
    ENGINE_STREAM_IDLE, PREPARATION_DOCUMENT_BYTES, PREPARATION_PROCESSES, PREPARATION_PROGRESS_BYTES,
};
use crate::files::{blocking, private_directory, remove_tree};
use crate::machine::instances::{EngineError, PreparationEnd, PreparationSpec};
use crate::machine::INSTANCE_USER;
use crate::relay::LISTENING;

/// What a relay takes: it copies bytes.
const RELAY_MEMORY_MIB: u64 = 64;
const RELAY_CPU_MILLICORES: u64 = 1000;
const RELAY_PROCESSES: u64 = 16;
/// Until it listens.
const RELAY_PAUSE: Duration = Duration::from_millis(50);
const RELAY_TRIES: u32 = 200;
const RELAY_PROGRAM: &str = "/telo-deploy-agent";
const WAY_OUT: &str = "/way-out";

/// Removes what is over, one after the other, for as long as the driver is there.
pub async fn sweep(docker: Weak<Docker>, mut sweeps: mpsc::UnboundedReceiver<Sweep>) {
    while let Some(of) = sweeps.recv().await {
        let Some(docker) = docker.upgrade() else { return };
        let done = match of {
            Sweep::Preparation(id) => docker.clear(Some(&id)).await,
            Sweep::Container(name) => docker.engine.remove_container(&name).await,
        };
        if let Err(error) = done {
            tracing::warn!(why = EngineError::from(error).why(), "something that is over is there still");
        }
    }
}

/// Has what one preparation made removed, however it ends.
struct Swept<'a> {
    docker: &'a Docker,
    id: &'a str,
}

impl Drop for Swept<'_> {
    fn drop(&mut self) {
        // Nobody to sweep is an agent that ends; the next one clears as it starts.
        let _ = self.docker.swept.send(Sweep::Preparation(self.id.to_owned()));
    }
}

impl Docker {
    /// This program, where whatever runs containers finds it: the agent's own may be in an image.
    async fn relay_program(&self) -> Result<PathBuf, EngineError> {
        if let Some(relay) = &self.relay {
            return Ok(relay.clone());
        }
        let (directory, program) = (self.state.join("relay"), self.state.join("relay").join(crate::version()));
        let placed = program.clone();
        let done = blocking(move || {
            // An earlier version's.
            remove_tree(&directory)?;
            private_directory(&directory)?;
            let beside = placed.with_extension("new");
            std::fs::copy("/proc/self/exe", &beside)?;
            std::fs::set_permissions(&beside, std::fs::Permissions::from_mode(0o755))?;
            std::fs::rename(&beside, &placed)
        });
        done.await.map_err(|error| EngineError::Unavailable(format!("the relay cannot be placed: {error}")))?;
        Ok(program)
    }

    fn prepared_name(&self, what: &str, id: &str) -> String {
        format!("telo-{}-{what}-{id}", self.machine)
    }

    pub async fn run_preparation(&self, spec: &PreparationSpec) -> Result<PreparationEnd, EngineError> {
        // Of a try before this one.
        self.clear(Some(&spec.id)).await?;
        let program = self.relay_program().await?;
        let _swept = Swept { docker: self, id: &spec.id };
        let network = self.prepared_name("preparation", &spec.id);
        self.make_network(&network, spec.subnet, true, &spec.id, "preparation-network").await?;
        let (Some(relay_address), Some(address)) = (spec.subnet.slot(0), spec.subnet.slot(1)) else {
            return Err(EngineError::Refused("a preparation has no addresses".to_owned()));
        };

        let mut host = confined(RELAY_MEMORY_MIB, RELAY_CPU_MILLICORES, RELAY_PROCESSES);
        let way_out = spec.way_out.parent().unwrap_or(&spec.way_out);
        host["Mounts"] = json!([bind(&program, RELAY_PROGRAM, false), bind(way_out, WAY_OUT, false)]);
        let socket = spec.way_out.file_name().unwrap_or_default().to_string_lossy().into_owned();
        let relay = json!({
            "Image": spec.runtime,
            "Entrypoint": [RELAY_PROGRAM],
            "Cmd": [
                "relay", "--listen", format!("0.0.0.0:{}", spec.way_out_port), "--socket", format!("{WAY_OUT}/{socket}"),
            ],
        });
        let relay = self.make(relay, "relay", spec, &network, &relay_address.to_string(), host).await?;
        self.engine.post(&format!("/containers/{relay}/start"), None).await?;
        self.listening(&relay).await?;

        let mut host = confined(spec.memory_mib, spec.cpu_millicores, PREPARATION_PROCESSES);
        host["Mounts"] = json!([bind(&spec.tree, crate::machine::environment::CLOSURE_ROOT, true)]);
        host["ExtraHosts"] = json!([format!("{}:{relay_address}", spec.way_out_host)]);
        // Names are for the relay alone; nothing is resolved for it.
        host["Dns"] = json!(["127.0.0.1"]);
        let environment: Vec<_> = spec.environment.iter().map(|(name, value)| format!("{name}={value}")).collect();
        let prepares = json!({
            "Image": spec.runtime,
            "Entrypoint": ["telo"],
            "Cmd": spec.arguments,
            "Env": environment,
        });
        let prepares = self.make(prepares, "preparation", spec, &network, &address.to_string(), host).await?;
        let waited = format!("/containers/{prepares}/wait?condition=next-exit");
        let wait = self.engine.post_within(&waited, None, ENGINE_STREAM_IDLE);
        let start = async {
            // So that its end is not missed.
            tokio::task::yield_now().await;
            self.engine.post(&format!("/containers/{prepares}/start"), None).await
        };
        tokio::pin!(wait);
        let started = async {
            tokio::select! {
                biased;
                ended = &mut wait => ended.map(Some),
                started = start => started.map(|_| None),
            }
        };
        let answer = match started.await? {
            Some(answer) => answer,
            None => wait.await?,
        };
        let answer: Value = serde_json::from_slice(&answer).unwrap_or_default();
        let inspected: Value = self.engine.get(&format!("/containers/{prepares}/json")).await?;
        let (document, document_cut) = self.written(&prepares, "stdout", PREPARATION_DOCUMENT_BYTES).await?;
        let (progress, _) = self.written(&prepares, "stderr", PREPARATION_PROGRESS_BYTES).await?;
        Ok(PreparationEnd {
            code: answer["StatusCode"].as_i64().unwrap_or(-1),
            out_of_memory: inspected["State"]["OOMKilled"] == true,
            document,
            document_cut,
            progress: String::from_utf8_lossy(&progress).into_owned(),
        })
    }

    /// Makes a container on the preparation's network, and answers its id.
    async fn make(
        &self,
        mut container: Value,
        role: &str,
        spec: &PreparationSpec,
        network: &str,
        address: &str,
        mut host: Value,
    ) -> Called<String> {
        host["NetworkMode"] = network.into();
        host["LogConfig"] = json!({ "Type": "local", "Config": { "max-size": "20m", "max-file": "2" } });
        let mut endpoints = Map::new();
        endpoints.insert(network.to_owned(), json!({ "IPAMConfig": { "IPv4Address": address } }));
        container["User"] = format!("{INSTANCE_USER}:{INSTANCE_USER}").into();
        container["WorkingDir"] = "/tmp".into();
        container["Healthcheck"] = json!({ "Test": ["NONE"] });
        container["HostConfig"] = host;
        container["NetworkingConfig"] = json!({ "EndpointsConfig": endpoints });
        container["Labels"] = json!({ MACHINE_LABEL: self.machine, ROLE_LABEL: role, PREPARATION_LABEL: spec.id });
        let path = format!("/containers/create?name={}", encoded(&self.prepared_name(role, &spec.id)));
        let made = self.engine.post(&path, Some(&container)).await?;
        let made: Value = serde_json::from_slice(&made).unwrap_or_default();
        Ok(made["Id"].as_str().unwrap_or_default().to_owned())
    }

    /// Waits until a relay says that it listens.
    async fn listening(&self, relay: &str) -> Result<(), EngineError> {
        for _ in 0..RELAY_TRIES {
            let (said, _) = self.written(relay, "stdout", PREPARATION_PROGRESS_BYTES).await?;
            if String::from_utf8_lossy(&said).contains(LISTENING) {
                return Ok(());
            }
            let inspected: Value = self.engine.get(&format!("/containers/{relay}/json")).await?;
            if inspected["State"]["Running"] == false {
                let (said, _) = self.written(relay, "stderr", PREPARATION_PROGRESS_BYTES).await?;
                let said = String::from_utf8_lossy(&said).trim().to_owned();
                return Err(EngineError::Unavailable(format!("the relay ended: {said}")));
            }
            sleep(RELAY_PAUSE).await;
        }
        Err(EngineError::Unavailable("the relay does not listen".to_owned()))
    }

    /// What a container wrote to one of its streams, up to a bound.
    pub async fn written(&self, container: &str, stream: &str, most: usize) -> Called<(Vec<u8>, bool)> {
        // Of what it says of itself the end is worth the most.
        let tail = if stream == "stderr" { "40" } else { "all" };
        let path = format!("/containers/{container}/logs?{stream}=1&tail={tail}");
        let mut body = self.engine.stream(&path, crate::bounds::ENGINE_IDLE).await?;
        let (mut held, mut written) = (Vec::new(), Vec::new());
        while let Ok(Some(chunk)) = body.chunk().await {
            held.extend_from_slice(&chunk);
            while let Some(head) = held.get(..8) {
                let length = head[4..].iter().fold(0usize, |length, byte| length << 8 | usize::from(*byte));
                let Some(content) = held.get(8..8 + length) else { break };
                written.extend_from_slice(content);
                held.drain(..8 + length);
            }
            if written.len() > most || held.len() > most {
                written.truncate(most);
                return Ok((written, true));
            }
        }
        Ok((written, false))
    }

    /// Removes the containers and the network of one preparation, or of all.
    pub async fn clear(&self, id: Option<&str>) -> Called<()> {
        let label = match id {
            Some(id) => format!("{PREPARATION_LABEL}={id}"),
            None => PREPARATION_LABEL.to_owned(),
        };
        let of_it = filters(&json!({ "label": [format!("{MACHINE_LABEL}={}", self.machine), label] }));
        let containers: Vec<Value> = self.engine.get(&format!("/containers/json?all=1&filters={of_it}")).await?;
        for container in containers.iter().filter_map(|container| container["Id"].as_str()) {
            self.engine.remove_container(container).await?;
        }
        let networks: Vec<Value> = self.engine.get(&format!("/networks?filters={of_it}")).await?;
        for network in networks.iter().filter_map(|network| network["Id"].as_str()) {
            unless_gone(self.engine.delete(&format!("/networks/{network}")).await)?;
        }
        Ok(())
    }
}
