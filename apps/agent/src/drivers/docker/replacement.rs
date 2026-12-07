//! The agent's own container, and the one of its next release. A container of an agent is told by its id,
//! which it finds in what is mounted into it; one that is made of no container has no successor. No Node twin.

use std::path::Path;
use std::rc::Rc;

use serde_json::{json, Value};
use telorun_http_transport::http::StatusCode;

use super::engine::{encoded, unless_gone, CallError, Engine};
use super::Docker;
use crate::bounds::{ACME_CLIENT_SAID_BYTES, ENGINE_IDLE};
use crate::driver::{Replacement, Session, Successor};
use crate::error::Refusal;
use crate::machine::instances::EngineError;
use crate::Work;

/// What an agent has to end in, where its container says nothing.
const STOP_SECONDS: u64 = 30;
const ID_LETTERS: usize = 64;
const SAID_CHARACTERS: usize = 600;
/// What is named of a directory that is not empty.
const NAMED_ENTRIES: usize = 20;

pub struct OwnContainer {
    docker: Rc<Docker>,
    id: String,
}

/// The id of the container this process is in, as its mounts name it.
fn own_id(mounts: &str) -> Option<String> {
    let after = |line: &str| {
        let (_, rest) = line.split_once("/containers/")?;
        let id = rest.get(..ID_LETTERS)?;
        (id.bytes().all(|byte| byte.is_ascii_hexdigit()) && rest[ID_LETTERS..].starts_with('/')).then(|| id.to_owned())
    };
    mounts.lines().find_map(after)
}

fn told(error: CallError) -> String {
    EngineError::from(error).why().to_owned()
}

impl Docker {
    pub fn own(self: &Rc<Self>) -> Option<OwnContainer> {
        let mounts = std::fs::read_to_string("/proc/self/mountinfo").ok()?;
        Some(OwnContainer { docker: Rc::clone(self), id: own_id(&mounts)? })
    }
}

impl OwnContainer {
    async fn inspect(&self, id: &str) -> Result<Option<Value>, String> {
        match self.docker.engine.get::<Value>(&format!("/containers/{id}/json")).await {
            Ok(found) => Ok(Some(found)),
            Err(error) if error.is(StatusCode::NOT_FOUND) => Ok(None),
            Err(error) => Err(told(error)),
        }
    }

    async fn own(&self) -> Result<Value, String> {
        self.inspect(&self.id).await?.ok_or_else(|| "the agent's own container is not there".to_owned())
    }

    fn name(inspected: &Value) -> String {
        inspected["Name"].as_str().unwrap_or_default().trim_start_matches('/').to_owned()
    }

    /// The name of a successor, before it has its predecessor's.
    async fn successor_name(&self) -> Result<String, String> {
        Ok(format!("{}-next", Self::name(&self.own().await?)))
    }

    async fn said(&self, id: &str) -> String {
        let Ok((said, _)) = self.docker.written(id, "stderr", ACME_CLIENT_SAID_BYTES).await else {
            return String::new();
        };
        let said = String::from_utf8_lossy(&said);
        let line = said.lines().rev().find(|line| !line.trim().is_empty()).unwrap_or_default();
        line.chars().take(SAID_CHARACTERS).collect()
    }
}

/// The source on the machine of what is mounted at `destination` in a container.
fn mounted_from<'a>(inspected: &'a Value, destination: &str) -> Option<&'a str> {
    let mounts = inspected["Mounts"].as_array()?;
    mounts.iter().find(|mount| mount["Destination"] == destination).and_then(|mount| mount["Source"].as_str())
}

/// The container that finishes a purge: this one's program, run with the engine's socket and the directory above
/// the state directory's source, removing this container, the state directory, then itself.
fn finisher_of(inspected: &Value, socket: (&str, &str), source: &str, parent: &str) -> Value {
    let config = &inspected["Config"];
    json!({
        "Image": inspected["Image"],
        "Entrypoint": config["Entrypoint"],
        "Cmd": ["teardown", "--after", inspected["Id"], "--directory", source],
        "Env": config["Env"],
        "User": config["User"],
        "WorkingDir": config["WorkingDir"],
        "Labels": config["Labels"],
        "HostConfig": {
            "Binds": [format!("{}:{}", socket.0, socket.1), format!("{parent}:{parent}")],
            "NetworkMode": "none",
            "RestartPolicy": { "Name": "no" },
        },
    })
}

/// Finishes a purge from outside the agent's container `after`: removes it, then the state directory, which is
/// empty unless something not the agent's is in it, then the container this runs in. A directory that is not
/// empty stays, named with what is in it, and so does this container, whose output says so.
pub async fn finish_teardown(engine: Engine, after: &str, directory: &Path) -> Result<(), Refusal> {
    let failed = |why: String| Refusal::other(format!("{} stays: {why}", directory.display()));
    engine
        .remove_container(after)
        .await
        .map_err(|error| failed(format!("the agent's container stays: {}", told(error))))?;
    let directory_owned = directory.to_owned();
    let removed = crate::files::blocking(move || match std::fs::remove_dir(&directory_owned) {
        Err(error) if error.kind() == std::io::ErrorKind::DirectoryNotEmpty => {
            let mut names: Vec<String> = std::fs::read_dir(&directory_owned)?
                .map(|entry| entry.map(|entry| entry.file_name().to_string_lossy().into_owned()))
                .collect::<std::io::Result<_>>()?;
            names.sort();
            Ok(Some(names))
        }
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error),
        _ => Ok(None),
    });
    match removed.await.map_err(|error| failed(error.to_string()))? {
        None => {}
        Some(names) => {
            let more = names.len().saturating_sub(NAMED_ENTRIES);
            let mut named = names.into_iter().take(NAMED_ENTRIES).collect::<Vec<_>>().join(", ");
            if more > 0 {
                named.push_str(&format!(" and {more} more"));
            }
            return Err(failed(format!("it holds what is not the agent's: {named}")));
        }
    }
    let mounts = std::fs::read_to_string("/proc/self/mountinfo").unwrap_or_default();
    match own_id(&mounts) {
        Some(own) => engine.remove_container(&own).await.map_err(|error| {
            Refusal::other(format!("{} is removed; this container stays: {}", directory.display(), told(error)))
        }),
        // Run in no container, there is nothing more to remove.
        None => Ok(()),
    }
}

/// The successor's container: this one's, but for what is run and how it is started again. Its environment and
/// mounts are this one's, so an agent installed before keeps its identity, its configuration and its volumes.
fn successor_of(inspected: &Value, image: &str) -> Value {
    let config = &inspected["Config"];
    let mut host = inspected["HostConfig"].clone();
    // Until it has the place, whoever is there starts it.
    host["RestartPolicy"] = json!({ "Name": "no" });
    // A successor of one that followed another is given its own to follow.
    let arguments = json!(["run", "--successor-of", inspected["Id"], "--name", OwnContainer::name(inspected)]);
    // Its program is its image's own, whatever the predecessor's image called it.
    let mut body = json!({
        "Image": image,
        "Cmd": arguments,
        "Env": config["Env"],
        "User": config["User"],
        "WorkingDir": config["WorkingDir"],
        "Labels": config["Labels"],
        "StopTimeout": config["StopTimeout"],
        "HostConfig": host,
    });
    if inspected["HostConfig"]["NetworkMode"] != "host" {
        body["Hostname"] = config["Hostname"].clone();
    }
    body
}

impl Replacement for OwnContainer {
    fn start_successor<'a>(&'a self, session: &'a Session, image: &'a Successor) -> Work<'a, Result<(), String>> {
        Box::pin(async move {
            let own = self.own().await?;
            if own["HostConfig"]["AutoRemove"] == true {
                return Err(
                    "the agent's container is removed when it ends (--rm), so nothing could be put back".to_owned()
                );
            }
            let loaded = self.docker.images.load_release(session, image).await;
            let loaded = loaded.map_err(|error| error.why().to_owned())?;
            self.docker.keep_image(&loaded);
            self.remove_successor().await?;
            let body = successor_of(&own, &loaded);
            let name = self.successor_name().await?;
            let path = format!("/containers/create?name={}", encoded(&name));
            self.docker.engine.post(&path, Some(&body)).await.map_err(told)?;
            let started = self.docker.engine.post(&format!("/containers/{name}/start"), None).await;
            started.map(drop).map_err(told)
        })
    }

    fn successor(&self) -> Work<'_, Result<Option<(bool, String)>, String>> {
        Box::pin(async {
            let name = self.successor_name().await?;
            let Some(found) = self.inspect(&name).await? else { return Ok(None) };
            let running = found["State"]["Running"] == true || found["State"]["Status"] == "created";
            Ok(Some((running, self.said(&name).await)))
        })
    }

    fn remove_successor(&self) -> Work<'_, Result<(), String>> {
        Box::pin(async {
            let name = self.successor_name().await?;
            self.docker.engine.remove_container(&name).await.map_err(told)
        })
    }

    fn runs<'a>(&'a self, id: &'a str) -> Work<'a, Result<Option<bool>, String>> {
        Box::pin(async move { Ok(self.inspect(id).await?.map(|found| found["State"]["Running"] == true)) })
    }

    fn persist<'a>(&'a self, as_is: Option<&'a str>) -> Work<'a, Result<(), String>> {
        Box::pin(async move {
            let policy = match as_is {
                None => json!({ "Name": "no" }),
                Some(id) => match self.inspect(id).await? {
                    Some(found) => found["HostConfig"]["RestartPolicy"].clone(),
                    None => return Ok(()),
                },
            };
            let path = format!("/containers/{}/update", self.id);
            let body = json!({ "RestartPolicy": policy });
            self.docker.engine.post(&path, Some(&body)).await.map(drop).map_err(told)
        })
    }

    fn stop<'a>(&'a self, id: &'a str) -> Work<'a, Result<(), String>> {
        Box::pin(async move {
            let path = format!("/containers/{id}/stop?t={STOP_SECONDS}");
            let within = ENGINE_IDLE + std::time::Duration::from_secs(STOP_SECONDS);
            unless_gone(self.docker.engine.post_within(&path, None, within).await.map(drop)).map_err(told)
        })
    }

    fn start<'a>(&'a self, id: &'a str) -> Work<'a, Result<(), String>> {
        Box::pin(async move {
            // One that runs is left as it is.
            self.docker.engine.post(&format!("/containers/{id}/start"), None).await.map(drop).map_err(told)
        })
    }

    fn take_place<'a>(&'a self, id: &'a str, name: &'a str) -> Work<'a, Result<(), String>> {
        Box::pin(async move {
            self.docker.engine.remove_container(id).await.map_err(told)?;
            if Self::name(&self.own().await?) == name {
                return Ok(());
            }
            let path = format!("/containers/{}/rename?name={}", self.id, encoded(name));
            self.docker.engine.post(&path, None).await.map(drop).map_err(told)
        })
    }

    fn remove_itself<'a>(&'a self, state: &'a Path, purge: bool) -> Work<'a, Result<(), String>> {
        Box::pin(async move {
            // Unless-stopped would start a container that ended by itself again; one being removed, never.
            self.persist(None).await?;
            if !purge {
                return self.docker.engine.remove_container(&self.id).await.map_err(told);
            }
            // Its own mount cannot be removed from inside: what is mounted from outside does it.
            let own = self.own().await?;
            let state = state.display().to_string();
            let stays = |why: &str| format!("{state} stays: {why}");
            let source = mounted_from(&own, &state).ok_or_else(|| stays("it is no mount of the agent's container"))?;
            let parent = Path::new(source).parent().and_then(Path::to_str).ok_or_else(|| stays("it has no parent"))?;
            let socket = self.docker.socket.display().to_string();
            let engine = mounted_from(&own, &socket)
                .ok_or_else(|| stays("the engine's socket is no mount of the agent's container"))?;
            let name = format!("{}-teardown", Self::name(&own));
            let body = finisher_of(&own, (engine, &socket), source, parent);
            let started = async {
                self.docker.engine.remove_container(&name).await?;
                self.docker.engine.post(&format!("/containers/create?name={}", encoded(&name)), Some(&body)).await?;
                self.docker.engine.post(&format!("/containers/{}/start", encoded(&name)), None).await.map(drop)
            };
            started.await.map_err(|error| stays(&format!("{name} cannot be started: {}", told(error))))
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_container_finds_itself_in_its_mounts_and_nothing_else_is_one() {
        let id = "f0".repeat(32);
        let mounts = format!(
            "1 0 0:1 / / rw - overlay overlay rw\n\
             2 1 253:2 /var/lib/docker/containers/{id}/resolv.conf /etc/resolv.conf rw - ext4 /dev/x rw\n"
        );
        assert_eq!(own_id(&mounts), Some(id));
        for other in ["", "1 0 0:1 /containers/short/x / rw", "2 1 0:1 /home/containers/plain /x rw"] {
            assert_eq!(own_id(other), None);
        }
    }

    #[test]
    fn a_successor_keeps_its_predecessors_environment_and_mounts_and_runs_its_own_program() {
        let inspected = json!({
            "Id": "abc", "Name": "/telo-deploy-agent",
            "Config": { "Env": ["TELO_DEPLOY_AGENT_CONFIG=/etc/telo-deploy-agent/config.yaml"], "Labels": { "x": "y" }, "Entrypoint": ["/telo-deploy-agent"], "User": "", "Cmd": ["run"] },
            "HostConfig": { "NetworkMode": "host", "CapAdd": ["NET_ADMIN"], "RestartPolicy": { "Name": "unless-stopped" }, "Binds": ["/var/lib/telo-deploy-agent:/var/lib/telo-deploy-agent"] },
        });
        let made = successor_of(&inspected, "next");
        assert_eq!(made["Cmd"], json!(["run", "--successor-of", "abc", "--name", "telo-deploy-agent"]));
        assert_eq!((&made["Image"], &made["Entrypoint"]), (&json!("next"), &Value::Null));
        assert_eq!(made["Env"], json!(["TELO_DEPLOY_AGENT_CONFIG=/etc/telo-deploy-agent/config.yaml"]));
        assert_eq!(made["HostConfig"]["Binds"], json!(["/var/lib/telo-deploy-agent:/var/lib/telo-deploy-agent"]));
        assert_eq!(made["HostConfig"]["CapAdd"], json!(["NET_ADMIN"]));
        assert_eq!(made["HostConfig"]["RestartPolicy"]["Name"], "no");
        assert_eq!(made["Hostname"], Value::Null);
    }
}
