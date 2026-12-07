//! A session's workload on a systemd machine: the transient unit `telo-session-<id>.service`, in
//! `telo-apps.slice`, isolated as an environment's instance is — its session's own uid with `PrivateUsers=yes`,
//! a network namespace of its own on a bridge of its own (`telo-net@<session id>.service`), its own root and
//! systemd's sandboxing — whose one process is the session's front (the agent's own executable, bound at
//! `/runtime/supervisor`), which owns the session's app processes. Its storage is bound at `/workspace` and
//! `/state`, the telo releases its apps run on below `/runtimes`, and what the front says goes to the journal
//! namespace `telo-session-<id>`. No Node twin.

use std::path::{Path, PathBuf};

use aws_lc_rs::digest::{digest, SHA256};
use serde::{Deserialize, Serialize};

use super::commands::{output_of, run};
use super::journal;
use super::network;
use super::units::{end_of, environment_file, word, FROM_HOST, SLICE};
use super::{not_loaded, Systemd, RECORD_BYTES};
use crate::bounds::{ENGINE_IDLE, SESSION_STOP_SECONDS, UNIT_TASKS};
use crate::files::{blocking, private_directory, read_bounded, remove_tree, write_private};
use crate::machine::instances::{
    Done, EngineError, SeenState, SessionUnitSpec, SessionUnits, SESSION_STATE_AT, SESSION_WORKSPACE_AT,
};
use crate::machine::subnets::Subnet;

/// What every session unit is called after; its journal namespace too.
pub const SESSION_PREFIX: &str = "telo-session-";
/// Where a session's front finds its program, and its apps the telo releases they run on.
pub const SUPERVISOR_AT: &str = "/runtime/supervisor";
pub const RUNTIMES_AT: &str = "/runtimes";
const MACHINE_LABEL: &str = "deploy.telo.run/machine";
const SESSION_LABEL: &str = "deploy.telo.run/session";

pub fn session_unit(id: &str) -> String {
    format!("{SESSION_PREFIX}{id}.service")
}

/// The journal namespace of a session's front.
pub fn session_namespace(id: &str) -> String {
    format!("{SESSION_PREFIX}{id}")
}

/// What its network namespace and its pair are named by: an interface's name holds 15 bytes, a session's id up
/// to 32.
pub fn network_id(id: &str) -> String {
    let hashed = digest(&SHA256, id.as_bytes());
    let hex: String = hashed.as_ref().iter().map(|byte| format!("{byte:02x}")).collect();
    format!("s{}", &hex[..11])
}

/// The session whose unit a description tells, where it is this machine's.
fn session_of(description: &str, machine: &str) -> Option<String> {
    let value = |label: &str| description.split_whitespace().find_map(|word| word.strip_prefix(label)?.strip_prefix('='));
    (value(MACHINE_LABEL)? == machine).then(|| value(SESSION_LABEL).map(str::to_owned)).flatten()
}

/// Where a session unit's own files are: `<state>/sessions/<id>/unit`, beside the session's storage.
#[derive(Debug, Clone)]
pub struct SessionFiles(pub PathBuf);

impl SessionFiles {
    pub fn root(&self) -> PathBuf {
        self.0.join("root")
    }

    /// The front's variables, for root alone.
    pub fn environment(&self) -> PathBuf {
        self.0.join("environment")
    }

    pub fn resolver(&self) -> PathBuf {
        self.0.join("resolv.conf")
    }

    pub fn hosts(&self) -> PathBuf {
        self.0.join("hosts")
    }

    /// What it was made with.
    pub fn record(&self) -> PathBuf {
        self.0.join("unit.json")
    }

    pub fn ended(&self) -> PathBuf {
        self.0.join("ended")
    }

    pub fn ending(&self) -> PathBuf {
        self.0.join("ended.sh")
    }
}

/// What was recorded of a session unit before it was started.
#[derive(Debug, Serialize, Deserialize)]
struct Record {
    subnet: Subnet,
}

/// A session's unit.
pub struct SessionUnit<'a> {
    pub spec: &'a SessionUnitSpec,
    pub machine: &'a str,
    pub files: &'a SessionFiles,
    pub systemd_cat: &'a Path,
    pub shell: &'a Path,
    /// Its network namespace, made before.
    pub network: &'a Path,
    /// What is bound at [`RUNTIMES_AT`].
    pub runtimes: &'a Path,
}

fn path(path: &Path) -> String {
    path.display().to_string()
}

impl SessionUnit<'_> {
    /// `systemd-run`'s arguments: the unit's properties, then its command.
    pub fn arguments(&self) -> Vec<String> {
        let (spec, files) = (self.spec, self.files);
        let storage = |below: &str| path(&spec.storage.join(below));
        let mut properties = vec![
            format!("Description={MACHINE_LABEL}={} {SESSION_LABEL}={}", self.machine, spec.id),
            format!("Slice={SLICE}"),
            format!("User={}", spec.user),
            format!("Group={}", spec.group),
            "PrivateUsers=yes".to_owned(),
            format!("NetworkNamespacePath={}", path(self.network)),
            format!("RootDirectory={}", path(&files.root())),
            "MountAPIVFS=yes".to_owned(),
            format!("BindReadOnlyPaths={}", FROM_HOST.join(" ")),
            format!("BindReadOnlyPaths={}:/etc/resolv.conf", path(&files.resolver())),
            format!("BindReadOnlyPaths={}:/etc/hosts", path(&files.hosts())),
            format!("BindReadOnlyPaths={}:{SUPERVISOR_AT}", path(&spec.supervisor)),
            format!("BindReadOnlyPaths={}:{RUNTIMES_AT}", path(self.runtimes)),
            format!("BindPaths={}:{SESSION_WORKSPACE_AT}", storage("workspace")),
            format!("BindPaths={}:{SESSION_STATE_AT}", storage("state")),
            "TemporaryFileSystem=/tmp:mode=1777,nosuid,nodev".to_owned(),
            format!("WorkingDirectory={SESSION_WORKSPACE_AT}"),
            "ProtectSystem=strict".to_owned(),
            "ProtectHome=yes".to_owned(),
            // A minimal /dev, the pseudo terminals a `tty` run is given included.
            "PrivateDevices=yes".to_owned(),
            "PrivateIPC=yes".to_owned(),
            "ProtectKernelTunables=yes".to_owned(),
            "ProtectKernelModules=yes".to_owned(),
            "ProtectKernelLogs=yes".to_owned(),
            "ProtectControlGroups=yes".to_owned(),
            "ProtectClock=yes".to_owned(),
            "ProtectHostname=yes".to_owned(),
            "ProtectProc=invisible".to_owned(),
            "NoNewPrivileges=yes".to_owned(),
            "CapabilityBoundingSet=".to_owned(),
            "AmbientCapabilities=".to_owned(),
            "RestrictSUIDSGID=yes".to_owned(),
            "RestrictNamespaces=yes".to_owned(),
            "RestrictRealtime=yes".to_owned(),
            "LockPersonality=yes".to_owned(),
            "KeyringMode=private".to_owned(),
            "SystemCallArchitectures=native".to_owned(),
            "SystemCallFilter=@system-service".to_owned(),
            "SystemCallErrorNumber=EPERM".to_owned(),
            "RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6 AF_NETLINK".to_owned(),
            format!("MemoryMax={}M", spec.memory_mib),
            "MemorySwapMax=0".to_owned(),
            format!("CPUQuota={}%", spec.cpu_millicores.div_ceil(10).max(1)),
            format!("TasksMax={UNIT_TASKS}"),
            format!("LogNamespace={}", session_namespace(&spec.id)),
            format!("EnvironmentFile={}", path(&files.environment())),
            "KillMode=control-group".to_owned(),
            "KillSignal=SIGTERM".to_owned(),
            format!("TimeoutStopSec={SESSION_STOP_SECONDS}"),
            format!("ExecStopPost=+{} {}", word(&path(self.shell)), word(&path(&files.ending()))),
        ];
        let mut arguments = vec![
            format!("--unit={}", session_unit(&spec.id)),
            "--no-block".to_owned(),
            "--collect".to_owned(),
            "--quiet".to_owned(),
        ];
        arguments.extend(properties.drain(..).map(|property| format!("--property={property}")));
        arguments.push("--".to_owned());
        arguments.extend([
            path(self.systemd_cat),
            "--identifier=front".to_owned(),
            "--priority=info".to_owned(),
            "--stderr-priority=err".to_owned(),
            "--level-prefix=false".to_owned(),
            SUPERVISOR_AT.to_owned(),
            "supervisor".to_owned(),
            "front".to_owned(),
            "--workspace".to_owned(),
            SESSION_WORKSPACE_AT.to_owned(),
        ]);
        arguments
    }
}

impl Systemd {
    fn session_files(&self, id: &str) -> SessionFiles {
        SessionFiles(self.state.join("sessions").join(id).join("unit"))
    }

    /// Where the telo releases sessions' apps run on are linked, so a running unit sees one linked later.
    pub(super) fn session_runtimes(&self) -> PathBuf {
        self.state.join("session-runtimes")
    }

    async fn start_session(&self, spec: &SessionUnitSpec) -> Result<(), EngineError> {
        let unit = session_unit(&spec.id);
        if self.active(&unit).await? {
            return Ok(());
        }
        // What an earlier unit of it left.
        self.forget_session(&spec.id).await?;
        let files = self.session_files(&spec.id);
        let resolver = network::resolver(
            &std::fs::read_to_string("/etc/resolv.conf").unwrap_or_default(),
            std::fs::read_to_string("/run/systemd/resolve/resolv.conf").ok().as_deref(),
        );
        let hosts = format!("127.0.0.1 localhost\n::1 localhost\n{} {}\n", spec.address, spec.id);
        let record = serde_json::to_vec(&Record { subnet: spec.subnet }).map_err(|error| EngineError::Refused(error.to_string()))?;
        let (made, variables, runtimes) = (files.clone(), environment_file(&spec.environment), self.session_runtimes());
        let space = session_namespace(&spec.id);
        let unavailable = |error: std::io::Error| EngineError::Unavailable(format!("a session's files cannot be written: {error}"));
        blocking(move || {
            use std::os::unix::fs::PermissionsExt;
            private_directory(&made.0)?;
            std::fs::create_dir(made.root())?;
            std::fs::set_permissions(made.root(), std::fs::Permissions::from_mode(0o755))?;
            std::fs::create_dir_all(&runtimes)?;
            std::fs::set_permissions(&runtimes, std::fs::Permissions::from_mode(0o755))?;
            write_private(&made.environment(), variables.as_bytes())?;
            std::fs::write(made.resolver(), resolver)?;
            std::fs::write(made.hosts(), hosts)?;
            std::fs::write(made.ending(), super::units::ending_script(&made.ended()))?;
            write_private(&made.record(), &record)?;
            journal::configure(&space)
        })
        .await
        .map_err(unavailable)?;
        network::ensure(&self.tools, &self.machine, &spec.id, spec.subnet).await?;
        network::join(&self.tools, &spec.id, &network_id(&spec.id), spec.address).await?;
        let network = network::namespace_path(&network_id(&spec.id));
        let arguments = SessionUnit {
            spec,
            machine: &self.machine,
            files: &files,
            systemd_cat: &self.tools.systemd_cat,
            shell: &self.tools.shell,
            network: &network,
            runtimes: &self.session_runtimes(),
        }
        .arguments();
        output_of(&self.tools.systemd_run, &arguments).await.map(drop)
    }

    async fn seen_session(&self, id: &str) -> Result<Option<SeenState>, EngineError> {
        if self.active(&session_unit(id)).await? {
            return Ok(Some(SeenState::Running));
        }
        let files = self.session_files(id);
        if let Some(end) = std::fs::read_to_string(files.ended()).ok().as_deref().and_then(end_of) {
            return Ok(Some(SeenState::Ended(end)));
        }
        Ok(files.record().exists().then(|| {
            SeenState::Ended(crate::machine::instances::End {
                at: crate::instants::now(),
                code: None,
                signal: None,
                reason: telo_agent_protocol::ExitReason::Unknown,
            })
        }))
    }

    /// Ends a session's unit, its runs with it, and removes its network and its files; its storage stays.
    async fn forget_session(&self, id: &str) -> Result<(), EngineError> {
        let unit = session_unit(id);
        if self.active(&unit).await? {
            let stopped = self.end(&unit, "SIGTERM", std::time::Duration::from_secs(SESSION_STOP_SECONDS)).await?;
            if !stopped && !self.end(&unit, "SIGKILL", ENGINE_IDLE).await? {
                return Err(EngineError::Unavailable(format!("{unit} did not end")));
            }
        }
        match run(&self.tools.systemctl, &["reset-failed", &unit]).await {
            Err(error) if !not_loaded(&error) => return Err(error),
            _ => {}
        }
        network::leave(&self.tools, &network_id(id)).await?;
        network::remove(&self.tools, id).await?;
        let directory = self.session_files(id).0;
        blocking(move || remove_tree(&directory)).await.map_err(|error| EngineError::Unavailable(error.to_string()))
    }

    /// The sessions there are records of, with their networks' ranges.
    fn recorded_sessions(&self) -> Vec<(String, Subnet)> {
        let entries = std::fs::read_dir(self.state.join("sessions")).into_iter().flatten().flatten();
        let ids = entries.filter_map(|entry| entry.file_name().to_str().map(str::to_owned));
        ids.filter_map(|id| {
            let bytes = read_bounded(&self.session_files(&id).record(), RECORD_BYTES).ok()??;
            let record: Record = serde_json::from_slice(&bytes).ok()?;
            Some((id, record.subnet))
        })
        .collect()
    }

    /// Every session unit of this machine's there is, and every one there is a record of.
    pub(super) async fn session_units_there(&self) -> Result<Vec<String>, EngineError> {
        let mut ids: Vec<String> = self.recorded_sessions().into_iter().map(|(id, _)| id).collect();
        let listed = self.listed(&format!("{SESSION_PREFIX}*")).await?;
        let shown = self.shown(&listed, &["Description"]).await?;
        let described = shown.values().filter_map(|values| values.get("Description"));
        ids.extend(described.filter_map(|description| session_of(description, &self.machine)));
        ids.sort_unstable();
        ids.dedup();
        Ok(ids)
    }

    /// Removes every session unit, its network and its files, and the links of the releases sessions run on.
    pub(super) async fn remove_sessions(&self) -> Result<(), EngineError> {
        for id in self.session_units_there().await? {
            self.forget_session(&id).await?;
        }
        let runtimes = self.session_runtimes();
        blocking(move || remove_tree(&runtimes)).await.map_err(|error| EngineError::Unavailable(error.to_string()))
    }

    /// Links a release this machine holds where sessions' units see it, and answers where they do.
    async fn link_runtime(&self, held: &str) -> Result<String, EngineError> {
        let held = PathBuf::from(held);
        let refused = || EngineError::Refused(format!("{} is no runtime this machine holds", held.display()));
        let hash = held.parent().and_then(Path::file_name).and_then(|name| name.to_str()).ok_or_else(refused)?.to_owned();
        let name = held.file_name().and_then(|name| name.to_str()).ok_or_else(refused)?.to_owned();
        let directory = self.session_runtimes().join(&hash);
        let linked = directory.join(&name);
        let inside = format!("{RUNTIMES_AT}/{hash}/{name}");
        blocking(move || {
            use std::os::unix::fs::PermissionsExt;
            if linked.is_file() {
                return Ok(());
            }
            std::fs::create_dir_all(&directory)?;
            for made in [directory.parent().unwrap_or(&directory), &directory] {
                std::fs::set_permissions(made, std::fs::Permissions::from_mode(0o755))?;
            }
            let beside = linked.with_extension("new");
            crate::files::remove_file(&beside)?;
            std::fs::hard_link(&held, &beside)?;
            std::fs::rename(&beside, &linked)
        })
        .await
        .map_err(|error| EngineError::Unavailable(format!("a runtime cannot be put where sessions find it: {error}")))?;
        Ok(inside)
    }

    /// Removes the links of the releases no runtime of `keep` is.
    pub(super) async fn retain_session_runtimes(&self, keep: &std::collections::BTreeSet<String>) -> Result<(), EngineError> {
        let kept: std::collections::BTreeSet<String> = keep
            .iter()
            .filter_map(|held| Path::new(held).parent()?.file_name()?.to_str().map(str::to_owned))
            .collect();
        let directory = self.session_runtimes();
        let done = blocking(move || {
            for entry in std::fs::read_dir(&directory).into_iter().flatten() {
                let entry = entry?;
                if !entry.file_name().to_str().is_some_and(|name| kept.contains(name)) {
                    remove_tree(&entry.path())?;
                }
            }
            Ok(())
        });
        done.await.map_err(|error| EngineError::Unavailable(format!("a runtime cannot be removed: {error}")))
    }
}

impl SessionUnits for Systemd {
    fn start<'a>(&'a self, spec: &'a SessionUnitSpec) -> Done<'a, ()> {
        Box::pin(self.start_session(spec))
    }

    fn seen<'a>(&'a self, id: &'a str) -> Done<'a, Option<SeenState>> {
        Box::pin(self.seen_session(id))
    }

    fn stop<'a>(&'a self, id: &'a str) -> Done<'a, ()> {
        Box::pin(self.forget_session(id))
    }

    fn all(&self) -> Done<'_, Vec<(String, Subnet)>> {
        Box::pin(std::future::ready(Ok(self.recorded_sessions())))
    }

    fn runtime_inside<'a>(&'a self, runtime: &'a str) -> Done<'a, String> {
        Box::pin(self.link_runtime(runtime))
    }
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;
    use std::net::Ipv4Addr;
    use std::rc::Rc;
    use std::time::{Duration, Instant};

    use super::super::commands::Tools;
    use super::super::edge::SystemdProxy;
    use super::super::probe;
    use crate::machine::runtimes::Runtimes;
    use super::*;
    use crate::driver::Replaced;
    use crate::machine::owners::TELO_UIDS;

    /// A session's unit on this machine's systemd, as root: its front (a script standing for it here) runs as the
    /// session's uid with nothing of root's, on its own network, with its storage and the releases below
    /// `/runtimes`; stopped, nothing of it is left but its storage.
    #[test]
    fn a_session_unit_runs_confined_with_its_storage_and_leaves_nothing_but_it() {
        const REQUIRED: &str = "TELO_REQUIRE_SYSTEMD_TESTS";
        if std::env::var(REQUIRED).as_deref() != Ok("1") {
            eprintln!("skipped: {REQUIRED}=1 runs the tests that start units of this machine's systemd, as root");
            return;
        }
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        runtime.block_on(tokio::task::LocalSet::new().run_until(async {
            use std::os::unix::fs::PermissionsExt;
            let state = tempfile::tempdir_in("/var/tmp").unwrap();
            let tools = Tools::find();
            let found = probe::look(&tools, &Replaced::default()).await;
            found.judged().unwrap();
            let machine = format!("test{}", crate::random::random_hex::<4>().unwrap());
            let systemd = Systemd {
                runtimes: Runtimes::linux_gnu(state.path(), "amd64"),
                machine: machine.clone(),
                state: state.path().to_owned(),
                tools: tools.clone(),
                uids: Some(TELO_UIDS),
                architecture: probe::architecture(&found.machine).unwrap().to_owned(),
                proxy: Rc::new(SystemdProxy::new(&machine, state.path(), tools.clone(), "amd64", Default::default())),
                found,
                relay: None,
                told: RefCell::default(),
            };
            let (id, user) = (format!("s{machine}"), TELO_UIDS.first + 11);
            let front = state.path().join("front");
            std::fs::write(
                &front,
                "#!/bin/sh\n{ id -u; grep -E '^(CapEff|NoNewPrivs)' /proc/self/status; ls /sys/class/net | tr '\\n' ' '; echo; \
                 cat /runtimes/r/telo; echo \"$TELO_FRONT_TOKEN\"; } > /workspace/said\nexec sleep 60\n",
            )
            .unwrap();
            std::fs::set_permissions(&front, std::fs::Permissions::from_mode(0o755)).unwrap();
            let held = state.path().join("runtimes").join("r");
            std::fs::create_dir_all(&held).unwrap();
            std::fs::write(held.join("telo"), "a release\n").unwrap();
            let storage = state.path().join("sessions").join(&id).join("storage");
            for below in ["workspace", "state"] {
                std::fs::create_dir_all(storage.join(below)).unwrap();
                crate::machine::tree::give(&storage.join(below), user).unwrap();
            }
            assert_eq!(systemd.link_runtime(&held.join("telo").display().to_string()).await.unwrap(), "/runtimes/r/telo");
            let spec = SessionUnitSpec {
                id: id.clone(),
                user,
                group: user,
                subnet: "10.214.252.0/27".parse().unwrap(),
                address: Ipv4Addr::new(10, 214, 252, 2),
                storage: storage.clone(),
                supervisor: front,
                environment: vec![("TELO_FRONT_TOKEN".into(), "its-token".into())],
                memory_mib: 256,
                cpu_millicores: 500,
            };
            systemd.start_session(&spec).await.unwrap();
            let said = storage.join("workspace").join("said");
            let until = Instant::now() + Duration::from_secs(20);
            while std::fs::read_to_string(&said).map_or(true, |said| !said.contains("its-token")) && Instant::now() < until {
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
            let said = std::fs::read_to_string(&said).unwrap();
            for wanted in [user.to_string().as_str(), "CapEff:\t0000000000000000", "NoNewPrivs:\t1", "eth0 lo", "a release", "its-token"] {
                assert!(said.contains(wanted), "{wanted} in {said}");
            }
            assert_eq!(systemd.seen_session(&id).await.unwrap(), Some(SeenState::Running));
            assert_eq!(systemd.recorded_sessions(), [(id.clone(), spec.subnet)]);
            systemd.forget_session(&id).await.unwrap();
            assert_eq!(systemd.seen_session(&id).await.unwrap(), None);
            assert!(!network::namespaces().contains(&network_id(&id)) && storage.join("workspace").is_dir());
            assert!(systemd.listed(&format!("telo-net@{id}*")).await.unwrap().is_empty());
            journal::forget(&tools, &session_namespace(&id)).await.unwrap();
        }));
    }

    #[test]
    fn a_session_unit_is_its_front_confined_as_an_instance_with_its_storage_and_journal_and_holds_no_value() {
        let spec = SessionUnitSpec {
            id: "k3x9q2".to_owned(),
            user: 1_879_048_300,
            group: 1_879_048_300,
            subnet: "10.214.0.64/27".parse().unwrap(),
            address: Ipv4Addr::new(10, 214, 0, 66),
            storage: "/var/lib/telo-agent/sessions/k3x9q2/storage".into(),
            supervisor: "/var/lib/telo-agent/supervisor/0.144.0".into(),
            environment: vec![("TELO_FRONT_TOKEN".to_owned(), "a-secret-token".to_owned())],
            memory_mib: 2048,
            cpu_millicores: 1000,
        };
        let files = SessionFiles("/var/lib/telo-agent/sessions/k3x9q2/unit".into());
        let unit = SessionUnit {
            spec: &spec,
            machine: "m_1",
            files: &files,
            systemd_cat: Path::new("/usr/bin/systemd-cat"),
            shell: Path::new("/bin/sh"),
            network: Path::new("/run/netns/telo-s0123456789a"),
            runtimes: Path::new("/var/lib/telo-agent/session-runtimes"),
        };
        let arguments = unit.arguments();
        let property = |wanted: &str| arguments.iter().any(|argument| argument == &format!("--property={wanted}"));
        assert_eq!(arguments[0], "--unit=telo-session-k3x9q2.service");
        for wanted in [
            "Description=deploy.telo.run/machine=m_1 deploy.telo.run/session=k3x9q2",
            "Slice=telo-apps.slice",
            "User=1879048300",
            "Group=1879048300",
            "PrivateUsers=yes",
            "NetworkNamespacePath=/run/netns/telo-s0123456789a",
            "RootDirectory=/var/lib/telo-agent/sessions/k3x9q2/unit/root",
            "BindReadOnlyPaths=/var/lib/telo-agent/supervisor/0.144.0:/runtime/supervisor",
            "BindReadOnlyPaths=/var/lib/telo-agent/session-runtimes:/runtimes",
            "BindPaths=/var/lib/telo-agent/sessions/k3x9q2/storage/workspace:/workspace",
            "BindPaths=/var/lib/telo-agent/sessions/k3x9q2/storage/state:/state",
            "ProtectSystem=strict",
            "PrivateDevices=yes",
            "NoNewPrivileges=yes",
            "CapabilityBoundingSet=",
            "SystemCallFilter=@system-service",
            "MemoryMax=2048M",
            "CPUQuota=100%",
            "TasksMax=512",
            "LogNamespace=telo-session-k3x9q2",
            "EnvironmentFile=/var/lib/telo-agent/sessions/k3x9q2/unit/environment",
            "TimeoutStopSec=15",
            "ExecStopPost=+\"/bin/sh\" \"/var/lib/telo-agent/sessions/k3x9q2/unit/ended.sh\"",
        ] {
            assert!(property(wanted), "{wanted} in {arguments:#?}");
        }
        let command = &arguments[arguments.iter().position(|argument| argument == "--").unwrap() + 1..];
        assert_eq!(
            command,
            [
                "/usr/bin/systemd-cat",
                "--identifier=front",
                "--priority=info",
                "--stderr-priority=err",
                "--level-prefix=false",
                "/runtime/supervisor",
                "supervisor",
                "front",
                "--workspace",
                "/workspace",
            ]
        );
        assert!(!arguments.iter().any(|argument| argument.contains("a-secret-token")));
        // Its network's names fit an interface's, and its unit tells whose it is.
        assert_eq!(format!("tv-{}", network_id("k3x9q2k3x9q2k3x9q2k3x9q2k3x9q2k3")).len(), 15);
        let description = "deploy.telo.run/machine=m_1 deploy.telo.run/session=k3x9q2";
        assert_eq!(session_of(description, "m_1").as_deref(), Some("k3x9q2"));
        assert_eq!(session_of(description, "m_2"), None);
    }
}
