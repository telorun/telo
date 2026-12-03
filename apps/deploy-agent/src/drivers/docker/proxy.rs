//! The proxy and the ACME client, as containers on the machine's own network. The proxy alone is started by
//! the engine again: it goes on with neither the agent nor a network. No Node twin.

use serde_json::{json, Value};
use telorun_http_transport::http::StatusCode;

use super::engine::{encoded, filters, unless_gone, Called};
use super::{bind, confined, Docker, Sweep, MACHINE_LABEL, ROLE_LABEL};
use crate::bounds::{
    ACME_CLIENT_CPU_MILLICORES, ACME_CLIENT_MEMORY_MIB, ACME_CLIENT_PROCESSES, ACME_CLIENT_SAID_BYTES, ENGINE_IDLE,
    ENGINE_STREAM_IDLE, PROXY_FILES, PROXY_LOG_FILES, PROXY_LOG_FILE_MIB, PROXY_PROCESSES,
};
use crate::driver::Session;
use crate::machine::caddy::host::{ClientEnd, ClientSpec, Given, ProxyHost, ProxySpec, SeenProxy, Upstream};
use crate::machine::closures::MaterialError;
use crate::machine::instances::{Done, EngineError};
use crate::random::random_hex;
use crate::upstream_releases::upstream_releases;
use crate::Work;

const PROXY_ROLE: &str = "deploy-proxy";
const CLIENT_ROLE: &str = "acme-client";
const GENERATION_LABEL: &str = "deploy.telo.run/generation";
const SETTINGS_LABEL: &str = "deploy.telo.run/settings";
/// Of what it said, where it does not answer.
const SAID_CHARACTERS: usize = 600;

impl Upstream {
    fn role(self) -> &'static str {
        match self {
            Self::Proxy => PROXY_ROLE,
            Self::AcmeClient => CLIENT_ROLE,
        }
    }
}

fn mounts(given: &[Given]) -> Value {
    given.iter().map(|of| bind(&of.from, &of.at, of.writable)).collect()
}

impl Docker {
    /// The names of the images this release is pinned to, which are kept whatever runs.
    pub fn pinned_names(&self) -> Vec<String> {
        let pinned = upstream_releases().unwrap_or_default();
        pinned.iter().filter_map(|of| self.images.name_of(&of.digest)).collect()
    }

    /// The edge's grace, which the engine gives a proxy it stops: whole seconds, none shorter.
    fn grace_seconds(&self) -> u64 {
        let grace = self.edge.grace;
        grace.as_secs() + u64::from(grace.subsec_nanos() > 0)
    }

    async fn proxies(&self) -> Called<Vec<SeenProxy>> {
        let of_ours = filters(&self.of_ours(Some(PROXY_ROLE)));
        let containers: Vec<Value> = self.engine.get(&format!("/containers/json?all=1&filters={of_ours}")).await?;
        let text = |value: &Value| value.as_str().unwrap_or_default().to_owned();
        let name = format!("/{}", self.edge.name);
        let of = |container: &Value| SeenProxy {
            id: text(&container["Id"]),
            generation: text(&container["Labels"][GENERATION_LABEL]),
            settings: text(&container["Labels"][SETTINGS_LABEL]),
            running: matches!(container["State"].as_str(), Some("running" | "restarting")),
            named: container["Names"].as_array().is_some_and(|names| names.iter().any(|of| *of == name)),
        };
        Ok(containers.iter().map(of).collect())
    }

    async fn start_proxy(&self, spec: &ProxySpec, named: bool) -> Called<()> {
        let memory = spec.memory_mib.saturating_mul(1024 * 1024);
        let body = json!({
            "Image": spec.program,
            "Entrypoint": [],
            "Cmd": spec.arguments,
            "Env": spec.environment.iter().map(|(name, value)| format!("{name}={value}")).collect::<Vec<_>>(),
            "User": format!("{}:{}", spec.user, spec.group),
            "WorkingDir": "/",
            "StopSignal": "SIGTERM",
            "StopTimeout": self.grace_seconds(),
            "Healthcheck": { "Test": ["NONE"] },
            "Labels": {
                MACHINE_LABEL: self.machine,
                ROLE_LABEL: PROXY_ROLE,
                GENERATION_LABEL: spec.generation,
                SETTINGS_LABEL: spec.settings,
            },
            "HostConfig": {
                "NetworkMode": "host",
                "ReadonlyRootfs": true,
                "CapDrop": ["ALL"],
                // The image's executable carries it as a file's capability, which no-new-privileges would take away.
                "CapAdd": ["NET_BIND_SERVICE"],
                "Privileged": false,
                "Mounts": mounts(&spec.given),
                "Memory": memory,
                "MemorySwap": memory,
                "PidsLimit": PROXY_PROCESSES,
                "Ulimits": [{ "Name": "nofile", "Soft": PROXY_FILES, "Hard": PROXY_FILES }],
                "RestartPolicy": { "Name": "unless-stopped" },
                "Init": false,
                "IpcMode": "private",
                "LogConfig": {
                    "Type": "local",
                    "Config": { "max-size": format!("{PROXY_LOG_FILE_MIB}m"), "max-file": PROXY_LOG_FILES.to_string() },
                },
            },
        });
        let name = match named {
            true => self.edge.name.clone(),
            false => format!("{}-{}", self.edge.name, spec.generation),
        };
        let made = self.engine.post(&format!("/containers/create?name={}", encoded(&name)), Some(&body)).await?;
        let made: Value = serde_json::from_slice(&made).unwrap_or_default();
        let id = made["Id"].as_str().unwrap_or_default();
        match self.engine.post(&format!("/containers/{id}/start"), None).await {
            Ok(_) => Ok(()),
            Err(error) => {
                // What does not start has no part in the next try.
                self.engine.remove_container(id).await?;
                Err(error)
            }
        }
    }

    async fn run_acme_client(&self, spec: &ClientSpec) -> Result<ClientEnd, EngineError> {
        let name = random_hex::<6>().map_err(|refusal| EngineError::Unavailable(refusal.message))?;
        let name = format!("telo-{}-{CLIENT_ROLE}-{name}", self.machine);
        let mut host = confined(ACME_CLIENT_MEMORY_MIB, ACME_CLIENT_CPU_MILLICORES, ACME_CLIENT_PROCESSES);
        // It reaches what the machine reaches, a resolver and an authority of its own network included.
        host["NetworkMode"] = "host".into();
        host["Mounts"] = mounts(&spec.given);
        host["LogConfig"] = json!({ "Type": "local", "Config": { "max-size": "1m", "max-file": "2" } });
        let (user, group) = (rustix::process::geteuid().as_raw(), rustix::process::getegid().as_raw());
        let body = json!({
            "Image": spec.program,
            "Entrypoint": ["/lego"],
            "Cmd": spec.arguments,
            "Env": spec.environment.iter().map(|(name, value)| format!("{name}={value}")).collect::<Vec<_>>(),
            // Whoever may read the credential's file.
            "User": format!("{user}:{group}"),
            "WorkingDir": "/tmp",
            "Healthcheck": { "Test": ["NONE"] },
            "Labels": { MACHINE_LABEL: self.machine, ROLE_LABEL: CLIENT_ROLE },
            "HostConfig": host,
        });
        let _removed = Removed { docker: self, name: &name };
        self.engine.post(&format!("/containers/create?name={}", encoded(&name)), Some(&body)).await?;
        self.engine.post(&format!("/containers/{name}/start"), None).await?;
        // One that ended already is answered for at once.
        let waited = format!("/containers/{name}/wait?condition=not-running");
        let answer = self.engine.post_within(&waited, None, ENGINE_STREAM_IDLE).await?;
        let answer: Value = serde_json::from_slice(&answer).unwrap_or_default();
        let mut said = Vec::new();
        for stream in ["stdout", "stderr"] {
            said.extend(self.written(&name, stream, ACME_CLIENT_SAID_BYTES).await?.0);
        }
        let said = end_of(&String::from_utf8_lossy(&said));
        Ok(ClientEnd { code: answer["StatusCode"].as_i64().unwrap_or(-1), said })
    }
}

/// The end of a text, on one line.
fn end_of(text: &str) -> String {
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let skipped = text.chars().count().saturating_sub(SAID_CHARACTERS);
    text.chars().skip(skipped).collect()
}

/// Has a container removed, however its use ends.
struct Removed<'a> {
    docker: &'a Docker,
    name: &'a str,
}

impl Drop for Removed<'_> {
    fn drop(&mut self) {
        // Nobody to sweep is an agent that ends; the next one clears as it starts.
        let _ = self.docker.swept.send(Sweep::Container(self.name.to_owned()));
    }
}

impl ProxyHost for Docker {
    fn load<'a>(&'a self, session: &'a Session, which: Upstream) -> Work<'a, Result<String, MaterialError>> {
        Box::pin(async move {
            let replaced = match which {
                Upstream::Proxy => &self.edge.image,
                Upstream::AcmeClient => &self.edge.acme_client_image,
            };
            if let Some(image) = replaced {
                return Ok(image.clone());
            }
            let pinned = upstream_releases().map_err(|error| MaterialError::Refused(error.to_string()))?;
            let pinned = pinned.iter().find(|of| of.role == which.role());
            let pinned = pinned.ok_or_else(|| MaterialError::Refused(format!("{} is pinned nowhere", which.role())))?;
            self.images.load_image(session, &pinned.image()).await
        })
    }

    fn seen(&self) -> Done<'_, Vec<SeenProxy>> {
        Box::pin(async { Ok(self.proxies().await?) })
    }

    fn start<'a>(&'a self, spec: &'a ProxySpec, named: bool) -> Done<'a, ()> {
        Box::pin(async move { Ok(self.start_proxy(spec, named).await?) })
    }

    fn said<'a>(&'a self, id: &'a str) -> Done<'a, String> {
        Box::pin(async move {
            let (said, _) = self.written(id, "stderr", ACME_CLIENT_SAID_BYTES * 4).await?;
            Ok(end_of(&String::from_utf8_lossy(&said)))
        })
    }

    fn retire<'a>(&'a self, id: &'a str) -> Done<'a, ()> {
        Box::pin(async move {
            let seconds = self.grace_seconds();
            let path = format!("/containers/{id}/stop?t={seconds}");
            let within = ENGINE_IDLE + std::time::Duration::from_secs(seconds);
            unless_gone(self.engine.post_within(&path, None, within).await.map(drop))?;
            Ok(self.engine.remove_container(id).await?)
        })
    }

    fn remove<'a>(&'a self, id: &'a str) -> Done<'a, ()> {
        Box::pin(async move { Ok(self.engine.remove_container(id).await?) })
    }

    fn name<'a>(&'a self, id: &'a str) -> Done<'a, ()> {
        Box::pin(async move {
            let path = format!("/containers/{id}/rename?name={}", encoded(&self.edge.name));
            match self.engine.post(&path, None).await {
                Ok(_) => Ok(()),
                // It has it already.
                Err(error) if error.is(StatusCode::CONFLICT) || error.is(StatusCode::BAD_REQUEST) => Ok(()),
                Err(error) => Err(error.into()),
            }
        })
    }

    fn run_client<'a>(&'a self, spec: &'a ClientSpec) -> Done<'a, ClientEnd> {
        Box::pin(self.run_acme_client(spec))
    }

    fn clear_clients(&self) -> Done<'_, ()> {
        Box::pin(async {
            let of_ours = filters(&self.of_ours(Some(CLIENT_ROLE)));
            let containers: Vec<Value> = self.engine.get(&format!("/containers/json?all=1&filters={of_ours}")).await?;
            for id in containers.iter().filter_map(|container| container["Id"].as_str()) {
                self.engine.remove_container(id).await?;
            }
            Ok(())
        })
    }
}
