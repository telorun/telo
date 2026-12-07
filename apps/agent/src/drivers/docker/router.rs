//! The session router as a container: an image of one layer built here from the executable the agent carries
//! (nothing in it but the program, no time in it, so one build is one image), run on the machine's own network
//! as the edge's user, `unless-stopped`, labelled with its build. A successor is made beside the one there is and
//! takes the name once that one is removed, as the edge's proxy does. No Node twin.

use serde_json::{json, Value};
use telorun_http_transport::http::StatusCode;

use super::engine::{encoded, filters, unless_gone, Called};
use super::{bind, Docker, MACHINE_LABEL, ROLE_LABEL};
use crate::bounds::{ACME_CLIENT_SAID_BYTES, ENGINE_IDLE, PROXY_FILES};
use crate::machine::caddy::host::end_of;
use crate::machine::instances::{Done, EngineError};
use crate::machine::router::{RouterHost, RouterProgram, RouterSpec, SeenRouter};

/// What a router's container is told by: its role, and its build.
pub const ROUTER_ROLE: &str = "session-router";
pub const ROUTER_LABEL: &str = "deploy.telo.run/router";
/// Where the image has the program.
const PROGRAM_AT: &str = "/telo-router";

/// A regular file's ustar header, owned by root, of no time.
fn header(name: &str, size: u64, mode: u32) -> [u8; 512] {
    let mut header = [0; 512];
    let mut put = |at: usize, text: &str| header[at..at + text.len()].copy_from_slice(text.as_bytes());
    put(0, name);
    put(100, &format!("{mode:07o}"));
    put(108, "0000000");
    put(116, "0000000");
    put(124, &format!("{size:011o}"));
    put(136, "00000000000");
    put(148, "        ");
    put(156, "0");
    put(257, "ustar\u{0}00");
    let sum: u32 = header.iter().map(|byte| u32::from(*byte)).sum();
    header[148..156].copy_from_slice(format!("{sum:06o}\0 ").as_bytes());
    header
}

/// The image of a build: its configuration, its one layer, and that layer's digest. The same bytes are the same
/// image, wherever and whenever it is made.
pub fn image_of(program: &[u8], architecture: &str) -> (Vec<u8>, Vec<u8>, String) {
    let mut layer = Vec::with_capacity(program.len() + 2048);
    layer.extend_from_slice(&header(PROGRAM_AT.trim_start_matches('/'), program.len() as u64, 0o755));
    layer.extend_from_slice(program);
    layer.resize(layer.len().next_multiple_of(512) + 1024, 0);
    let diff_id = format!("sha256:{}", crate::machine::caddy::proxy_files::hex(aws_lc_rs::digest::digest(&aws_lc_rs::digest::SHA256, &layer).as_ref()));
    let config = json!({
        "architecture": architecture,
        "os": "linux",
        "config": { "Entrypoint": [PROGRAM_AT], "WorkingDir": "/" },
        "rootfs": { "type": "layers", "diff_ids": [diff_id] },
    });
    (config.to_string().into_bytes(), layer, diff_id)
}

impl Docker {
    fn router_named(&self, named: bool, sha256: &str) -> String {
        match named {
            true => self.edge.router_name.clone(),
            false => format!("{}-{}", self.edge.router_name, &sha256[..12.min(sha256.len())]),
        }
    }

    /// The container a router of `spec` is made as.
    pub fn router_container(&self, image: &str, spec: &RouterSpec) -> Value {
        let directory = spec.directory.display().to_string();
        json!({
            "Image": image,
            "Cmd": spec.arguments,
            "User": format!("{}:{}", spec.user, spec.group),
            "WorkingDir": "/",
            "StopSignal": "SIGTERM",
            "StopTimeout": spec.stop_seconds,
            "Healthcheck": { "Test": ["NONE"] },
            "Labels": { MACHINE_LABEL: self.machine, ROLE_LABEL: ROUTER_ROLE, ROUTER_LABEL: spec.sha256 },
            "HostConfig": {
                "NetworkMode": "host",
                "ReadonlyRootfs": true,
                "CapDrop": ["ALL"],
                "SecurityOpt": ["no-new-privileges"],
                "Privileged": false,
                "Mounts": [bind(&spec.directory, &directory, true)],
                "Ulimits": [{ "Name": "nofile", "Soft": PROXY_FILES, "Hard": PROXY_FILES }],
                "RestartPolicy": { "Name": "unless-stopped" },
                "Init": false,
                "IpcMode": "private",
                "LogConfig": { "Type": "local", "Config": { "max-size": "1m", "max-file": "2" } },
            },
        })
    }

    async fn routers(&self) -> Called<Vec<SeenRouter>> {
        let of_ours = filters(&self.of_ours(Some(ROUTER_ROLE)));
        let containers: Vec<Value> = self.engine.get(&format!("/containers/json?all=1&filters={of_ours}")).await?;
        let name = format!("/{}", self.edge.router_name);
        let of = |container: &Value| SeenRouter {
            id: container["Id"].as_str().unwrap_or_default().to_owned(),
            sha256: container["Labels"][ROUTER_LABEL].as_str().unwrap_or_default().to_owned(),
            running: matches!(container["State"].as_str(), Some("running" | "restarting")),
            named: container["Names"].as_array().is_some_and(|names| names.iter().any(|of| *of == name)),
        };
        Ok(containers.iter().map(of).collect())
    }

    async fn start_router(&self, program: &RouterProgram, spec: &RouterSpec, named: bool) -> Result<(), EngineError> {
        let (config, layer, diff_id) = image_of(&program.bytes, self.images.architecture());
        let image = self.images.hold_built(config, layer, diff_id).await.map_err(|error| EngineError::Unavailable(error.why().to_owned()))?;
        self.keep_image(&image);
        let body = self.router_container(&image, spec);
        let name = self.router_named(named, &spec.sha256);
        let made = self.engine.post(&format!("/containers/create?name={}", encoded(&name)), Some(&body)).await?;
        let made: Value = serde_json::from_slice(&made).unwrap_or_default();
        let id = made["Id"].as_str().unwrap_or_default();
        match self.engine.post(&format!("/containers/{id}/start"), None).await {
            Ok(_) => Ok(()),
            Err(error) => {
                // What does not start has no part in the next try.
                self.engine.remove_container(id).await?;
                Err(error.into())
            }
        }
    }
}

impl RouterHost for Docker {
    fn seen(&self) -> Done<'_, Vec<SeenRouter>> {
        Box::pin(async { Ok(self.routers().await?) })
    }

    fn start<'a>(&'a self, program: &'a RouterProgram, spec: &'a RouterSpec, named: bool) -> Done<'a, ()> {
        Box::pin(self.start_router(program, spec, named))
    }

    fn said<'a>(&'a self, id: &'a str) -> Done<'a, String> {
        Box::pin(async move {
            let (said, _) = self.written(id, "stderr", ACME_CLIENT_SAID_BYTES * 4).await?;
            Ok(end_of(&String::from_utf8_lossy(&said)))
        })
    }

    fn retire<'a>(&'a self, id: &'a str) -> Done<'a, ()> {
        Box::pin(async move {
            // Stopped by the engine, so it is not started again; it has its grace, its own `StopTimeout`.
            let within = ENGINE_IDLE + self.edge.grace + std::time::Duration::from_secs(5);
            unless_gone(self.engine.post_within(&format!("/containers/{id}/stop"), None, within).await.map(drop))?;
            Ok(self.engine.remove_container(id).await?)
        })
    }

    fn remove<'a>(&'a self, id: &'a str) -> Done<'a, ()> {
        Box::pin(async move { Ok(self.engine.remove_container(id).await?) })
    }

    fn name<'a>(&'a self, id: &'a str) -> Done<'a, ()> {
        Box::pin(async move {
            let path = format!("/containers/{id}/rename?name={}", encoded(&self.edge.router_name));
            match self.engine.post(&path, None).await {
                Ok(_) => Ok(()),
                Err(error) if error.is(StatusCode::CONFLICT) || error.is(StatusCode::BAD_REQUEST) => Ok(()),
                Err(error) => Err(error.into()),
            }
        })
    }

    fn remove_everything(&self) -> Done<'_, ()> {
        Box::pin(async {
            for router in self.routers().await? {
                self.engine.remove_container(&router.id).await?;
            }
            Ok(())
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// With `TELO_REQUIRE_DOCKER_TESTS=1` and `TELO_AGENT_TEST_ROUTER` naming a static router
    /// (`apps/router/scripts/build.sh x86_64-unknown-linux-musl <file>`): the image built here runs as the router,
    /// serves the table it is given, and the engine starts it again when it is killed.
    #[test]
    fn a_router_container_serves_and_is_started_again_by_the_engine() {
        use std::rc::Rc;
        use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
        if std::env::var("TELO_REQUIRE_DOCKER_TESTS").as_deref() != Ok("1") {
            return;
        }
        let program = std::fs::read(std::env::var("TELO_AGENT_TEST_ROUTER").expect("TELO_AGENT_TEST_ROUTER names a router")).unwrap();
        let program = RouterProgram::new(std::borrow::Cow::Owned(program));
        let state = tempfile::tempdir().unwrap();
        let machine = format!("router-test-{}", std::process::id());
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        tokio::task::LocalSet::new().block_on(&runtime, async {
            let mut replaced = crate::driver::Replaced::default();
            replaced.edge_options.router_name = format!("telo-router-{machine}");
            replaced.edge_options.grace = std::time::Duration::from_secs(1);
            let surroundings = crate::driver::Surroundings {
                state: state.path().to_owned(),
                machine: machine.clone(),
                config: Rc::new(crate::config::Config::load(Some("#")).unwrap()),
                replaced,
            };
            let docker = super::super::connect(&surroundings).await.unwrap();
            let files = crate::machine::router::RouterFiles::new(state.path());
            files.prepare(Some(&program.sha256)).unwrap();
            let spec = RouterSpec::new(&files, &program.sha256, None, std::time::Duration::from_secs(1));
            docker.start(&program, &spec, true).await.unwrap();
            let upstream = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let address = upstream.local_addr().unwrap();
            tokio::task::spawn_local(async move {
                loop {
                    let (mut stream, _) = upstream.accept().await.unwrap();
                    let mut head = [0; 1024];
                    let _ = stream.read(&mut head).await;
                    let _ = stream.write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 5\r\nconnection: close\r\n\r\nfront").await;
                }
            });
            let pushed = || async {
                for _ in 0..200 {
                    if let Ok(stream) = tokio::net::UnixStream::connect(files.control_socket(&program.sha256)).await {
                        let (reader, mut writer) = stream.into_split();
                        let mut lines = BufReader::new(reader).lines();
                        assert_eq!(lines.next_line().await.unwrap().unwrap(), r#"{"type":"hello","generation":1}"#);
                        let table = [("s.apps.example.com".to_owned(), address)].into();
                        writer.write_all(format!("{}\n", crate::machine::router::control::table(1, &table)).as_bytes()).await.unwrap();
                        assert_eq!(lines.next_line().await.unwrap().unwrap(), r#"{"type":"applied","revision":1}"#);
                        let mut stream = tokio::net::UnixStream::connect(files.edge_socket()).await.unwrap();
                        stream.write_all(b"GET / HTTP/1.1\r\nhost: s.apps.example.com\r\nconnection: close\r\n\r\n").await.unwrap();
                        let mut answer = String::new();
                        stream.read_to_string(&mut answer).await.unwrap();
                        assert!(answer.ends_with("front"), "{answer}");
                        return;
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
                }
                panic!("the router does not answer");
            };
            pushed().await;
            let seen = RouterHost::seen(&*docker).await.unwrap();
            assert_eq!(seen.len(), 1);
            assert!(seen[0].running && seen[0].named && seen[0].sha256 == program.sha256);
            // Killed as a crash would be: one the engine is told to kill counts as stopped by hand.
            let inspected: serde_json::Value = docker.engine.get(&format!("/containers/{}/json", seen[0].id)).await.unwrap();
            let pid = rustix::process::Pid::from_raw(inspected["State"]["Pid"].as_i64().unwrap() as i32).unwrap();
            rustix::process::kill_process(pid, rustix::process::Signal::KILL).unwrap();
            tokio::time::sleep(std::time::Duration::from_millis(500)).await;
            pushed().await;
            docker.remove_everything().await.unwrap();
            assert!(RouterHost::seen(&*docker).await.unwrap().is_empty());
            docker.images.retain(&Default::default()).await.unwrap();
        });
    }

    #[test]
    fn one_build_is_one_image() {
        let (config, layer, diff_id) = image_of(b"#!program", "amd64");
        assert_eq!(image_of(b"#!program", "amd64"), (config.clone(), layer.clone(), diff_id.clone()));
        assert_ne!(image_of(b"#!another", "amd64").2, diff_id);
        assert_eq!(layer.len() % 512, 0);
        assert_eq!(&layer[..11], b"telo-router");
        assert_eq!(&layer[100..107], b"0000755");
        let config: Value = serde_json::from_slice(&config).unwrap();
        assert_eq!(config["rootfs"]["diff_ids"][0], diff_id.as_str());
        assert_eq!(config["config"]["Entrypoint"][0], PROGRAM_AT);
        assert!(config.get("created").is_none(), "no time is in it");
    }
}
