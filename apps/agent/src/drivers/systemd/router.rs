//! The session router as the transient unit `telo-router-<sha256>.service`: the executable the agent carries,
//! written to `<state>/router/programs/<sha256>/telo-router`, run as the edge's user with the agent's group in an
//! empty root of its own (`<state>/router/root`, the program bound at `/telo-router` and `<state>/router` at its
//! own path), on the machine's own network, `Restart=always` but after a clean exit (a handover's, a stop's), so it
//! outlives the agent; after a boot the agent starts it again. No Node twin.

use std::path::Path;

use super::commands::{output_of, run};
use super::edge::{nameable, sandbox};
use super::{not_loaded, running, Systemd};
use crate::bounds::{ACME_CLIENT_SAID_BYTES, PROXY_FILES, ROUTER_RESTART_SECONDS};
use crate::files::blocking;
use crate::machine::caddy::host::end_of;
use crate::machine::instances::{Done, EngineError};
use crate::machine::router::{RouterFiles, RouterHost, RouterProgram, RouterSpec, SeenRouter};

/// What every router unit is called after.
pub const ROUTER_PREFIX: &str = "telo-router-";
/// Where its root has the program.
const PROGRAM_AT: &str = "/telo-router";
const MACHINE_LABEL: &str = "deploy.telo.run/machine";
const ROLE_LABEL: &str = "deploy.telo.run/role";
const ROUTER_ROLE: &str = "session-router";
const ROUTER_LABEL: &str = "deploy.telo.run/router";

pub fn router_unit(sha256: &str) -> String {
    format!("{ROUTER_PREFIX}{sha256}.service")
}

/// `systemd-run`'s arguments for a router: the unit's properties, then its command.
pub fn router_arguments(spec: &RouterSpec, machine: &str, program: &Path, root: &Path) -> Result<Vec<String>, EngineError> {
    let directory = spec.directory.display().to_string();
    for path in [directory.as_str(), &program.display().to_string(), &root.display().to_string()] {
        if !nameable(path) {
            return Err(EngineError::Refused(format!("{path} holds a space, `:`, `%`, `\"` or `\\`, which no unit can name")));
        }
    }
    let mut properties = vec![
        format!("Description={MACHINE_LABEL}={machine} {ROLE_LABEL}={ROUTER_ROLE} {ROUTER_LABEL}={}", spec.sha256),
        format!("User={}", spec.user),
        format!("Group={}", spec.group),
        format!("RootDirectory={}", root.display()),
        format!("BindReadOnlyPaths={}:{PROGRAM_AT}", program.display()),
        format!("BindPaths={directory}:{directory}"),
        "WorkingDirectory=/".to_owned(),
        format!("LimitNOFILE={PROXY_FILES}"),
        // Started again whenever it ends, but after the clean exit of a handover or a stop.
        "Restart=always".to_owned(),
        format!("RestartSec={ROUTER_RESTART_SECONDS}"),
        "RestartPreventExitStatus=0".to_owned(),
        "StartLimitIntervalSec=0".to_owned(),
        "KillSignal=SIGTERM".to_owned(),
        format!("TimeoutStopSec={}", spec.stop_seconds),
    ];
    properties.extend(sandbox(""));
    let mut arguments = vec![format!("--unit={}", router_unit(&spec.sha256)), "--no-block".to_owned(), "--quiet".to_owned()];
    arguments.extend(properties.into_iter().map(|property| format!("--property={property}")));
    arguments.push("--".to_owned());
    arguments.push(PROGRAM_AT.to_owned());
    arguments.extend(spec.arguments.iter().cloned());
    Ok(arguments)
}

/// The build a unit's description tells, where it is this machine's router.
fn build_of(description: &str, machine: &str) -> Option<String> {
    let value = |label: &str| description.split_whitespace().find_map(|word| word.strip_prefix(label)?.strip_prefix('='));
    (value(MACHINE_LABEL)? == machine && value(ROLE_LABEL)? == ROUTER_ROLE).then(|| value(ROUTER_LABEL).map(str::to_owned))?
}

impl Systemd {
    fn router_files(&self) -> RouterFiles {
        RouterFiles::new(&self.state)
    }

    async fn routers(&self) -> Result<Vec<SeenRouter>, EngineError> {
        let listed = self.listed(&format!("{ROUTER_PREFIX}*")).await?;
        let shown = self.shown(&listed, &["Description", "ActiveState"]).await?;
        let mut seen = Vec::new();
        for (unit, values) in shown {
            let Some(sha256) = values.get("Description").and_then(|description| build_of(description, &self.machine)) else { continue };
            let active = values.get("ActiveState").map_or("", String::as_str);
            seen.push(SeenRouter { id: unit, sha256, running: running(active), named: true });
        }
        Ok(seen)
    }

    /// Writes the build's executable where its unit reads it, unless it is there.
    async fn place_router(&self, program: &RouterProgram) -> Result<std::path::PathBuf, EngineError> {
        let files = self.router_files();
        let path = files.program(&program.sha256);
        let (bytes, written) = (std::sync::Arc::<[u8]>::from(&program.bytes[..]), path.clone());
        blocking(move || {
            use std::os::unix::fs::PermissionsExt;
            if std::fs::metadata(&written).is_ok_and(|found| found.len() == bytes.len() as u64) {
                return Ok(());
            }
            let directory = written.parent().unwrap_or(Path::new("/"));
            std::fs::create_dir_all(directory)?;
            for each in [directory, directory.parent().unwrap_or(directory)] {
                std::fs::set_permissions(each, std::fs::Permissions::from_mode(0o755))?;
            }
            let part = directory.join(".part");
            std::fs::write(&part, &bytes)?;
            std::fs::set_permissions(&part, std::fs::Permissions::from_mode(0o755))?;
            std::fs::rename(&part, &written)?;
            let root = files.root();
            std::fs::create_dir_all(&root)?;
            std::fs::set_permissions(&root, std::fs::Permissions::from_mode(0o755))
        })
        .await
        .map_err(|error| EngineError::Unavailable(format!("the session router cannot be written: {error}")))?;
        Ok(path)
    }

    async fn start_router(&self, program: &RouterProgram, spec: &RouterSpec) -> Result<(), EngineError> {
        let path = self.place_router(program).await?;
        let unit = router_unit(&spec.sha256);
        // What a router of this build that ended left.
        match run(&self.tools.systemctl, &["reset-failed", &unit]).await {
            Err(error) if !not_loaded(&error) => return Err(error),
            _ => {}
        }
        let arguments = router_arguments(spec, &self.machine, &path, &self.router_files().root())?;
        output_of(&self.tools.systemd_run, &arguments).await.map(drop)
    }

    async fn stop_router(&self, unit: &str, signal: Option<&str>) -> Result<(), EngineError> {
        if let Some(signal) = signal {
            match run(&self.tools.systemctl, &["kill", &format!("--signal={signal}"), unit]).await {
                Err(error) if !not_loaded(&error) => return Err(error),
                _ => {}
            }
        }
        for asked in [&["stop", unit][..], &["reset-failed", unit][..]] {
            match run(&self.tools.systemctl, asked).await {
                Err(error) if !not_loaded(&error) => return Err(error),
                _ => {}
            }
        }
        Ok(())
    }
}

impl RouterHost for Systemd {
    fn seen(&self) -> Done<'_, Vec<SeenRouter>> {
        Box::pin(self.routers())
    }

    fn start<'a>(&'a self, program: &'a RouterProgram, spec: &'a RouterSpec, _: bool) -> Done<'a, ()> {
        Box::pin(self.start_router(program, spec))
    }

    fn said<'a>(&'a self, id: &'a str) -> Done<'a, String> {
        Box::pin(async move {
            let arguments = ["--unit", id, "--lines=200", "--no-pager", "--output=cat"].map(str::to_owned);
            let said = output_of(&self.tools.journalctl, &arguments).await?;
            let skipped = said.len().saturating_sub(ACME_CLIENT_SAID_BYTES * 4);
            Ok(end_of(&String::from_utf8_lossy(&said.as_bytes()[skipped..])))
        })
    }

    fn retire<'a>(&'a self, id: &'a str) -> Done<'a, ()> {
        // Its grace is its own `TimeoutStopSec`.
        Box::pin(self.stop_router(id, None))
    }

    fn remove<'a>(&'a self, id: &'a str) -> Done<'a, ()> {
        Box::pin(self.stop_router(id, Some("SIGKILL")))
    }

    fn name<'a>(&'a self, _: &'a str) -> Done<'a, ()> {
        // A unit is named by its build.
        Box::pin(std::future::ready(Ok(())))
    }

    fn remove_everything(&self) -> Done<'_, ()> {
        Box::pin(async {
            for router in self.routers().await? {
                self.stop_router(&router.id, Some("SIGKILL")).await?;
            }
            Ok(())
        })
    }
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;
    use std::time::Duration;

    use super::*;

    #[test]
    fn a_router_is_a_unit_of_its_build_started_again_but_after_a_clean_exit() {
        let files = RouterFiles(PathBuf::from("/var/lib/telo-agent/router"));
        let spec = RouterSpec::new(&files, "ab12", Some("cd34"), Duration::from_secs(60));
        let program = files.program("ab12");
        let arguments = router_arguments(&spec, "m1", &program, &files.root()).unwrap();
        let property = |text: &str| arguments.contains(&format!("--property={text}"));
        assert_eq!(arguments[0], "--unit=telo-router-ab12.service");
        assert!(property("Description=deploy.telo.run/machine=m1 deploy.telo.run/role=session-router deploy.telo.run/router=ab12"));
        for each in ["Restart=always", "RestartPreventExitStatus=0", "StartLimitIntervalSec=0", "TimeoutStopSec=65", "NoNewPrivileges=yes", "CapabilityBoundingSet="] {
            assert!(property(each), "{each}: {arguments:?}");
        }
        assert!(property(&format!("User={}", spec.user)));
        assert!(property("RootDirectory=/var/lib/telo-agent/router/root"));
        assert!(property("BindReadOnlyPaths=/var/lib/telo-agent/router/programs/ab12/telo-router:/telo-router"));
        assert!(property("BindPaths=/var/lib/telo-agent/router:/var/lib/telo-agent/router"));
        assert!(!arguments.iter().any(|argument| argument == "--collect"), "a unit that ended is started again");
        let command: Vec<&str> = arguments.iter().skip_while(|argument| *argument != "--").skip(1).map(String::as_str).collect();
        assert_eq!(
            command,
            [
                "/telo-router",
                "--listen",
                "/var/lib/telo-agent/router/edge.sock",
                "--control",
                "/var/lib/telo-agent/router/ab12/control.sock",
                "--handover",
                "/var/lib/telo-agent/router/ab12/handover.sock",
                "--take-over",
                "/var/lib/telo-agent/router/cd34/handover.sock",
                "--grace",
                "60",
            ]
        );
        assert_eq!(build_of("deploy.telo.run/machine=m1 deploy.telo.run/role=session-router deploy.telo.run/router=ab12", "m1").as_deref(), Some("ab12"));
        assert_eq!(build_of("deploy.telo.run/machine=m2 deploy.telo.run/role=session-router deploy.telo.run/router=ab12", "m1"), None);
    }
}
