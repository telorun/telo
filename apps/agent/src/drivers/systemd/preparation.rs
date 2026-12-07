//! A preparation as two transient units that share a network namespace holding nothing else: a **relay**, which
//! listens at the way out's name and forwards its reads over the agent's Unix socket, and the preparation, run
//! by the telo release as its own workload user, in a root of its own, with systemd's sandboxing and the memory
//! and processor it is given. Neither can reach the machine's network. No Node twin.

use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, BufReader};
use tokio::process::Command;
use tokio::time::timeout;

use super::commands::{listed, run, shown, Tools};
use super::edge::{nameable, sandbox};
use super::units::{environment_file, FROM_HOST, SLICE};
use crate::bounds::{PREPARATION_DOCUMENT_BYTES, PREPARATION_PROCESSES, PREPARATION_PROGRESS_BYTES};
use crate::files::{blocking, private_directory, remove_tree, write_private};
use crate::machine::environment::CLOSURE_ROOT;
use crate::machine::instances::{EngineError, PreparationEnd, PreparationSpec};
use crate::relay::LISTENING;

/// What every unit of a preparation is called after: `telo-prep-<id>.service` and `telo-prep-relay-<id>.service`.
pub const PREP_PREFIX: &str = "telo-prep-";
/// Where a preparation's files are, below the state directory.
const DIRECTORY: &str = "prepare";
const MACHINE_LABEL: &str = "deploy.telo.run/machine";
const ROLE_LABEL: &str = "deploy.telo.run/role";
const PREPARATION_LABEL: &str = "deploy.telo.run/preparation";
/// What a relay takes: it copies bytes.
const RELAY_MEMORY_MIB: u64 = 64;
const RELAY_CPU_PERCENT: u64 = 100;
const RELAY_PROCESSES: u64 = 16;
const RELAY_AT: &str = "/telo-agent";
const WAY_OUT_AT: &str = "/way-out";
const RUNTIME_AT: &str = "/runtime/telo";
/// What a unit of a preparation has to end in once it is asked to.
const STOP_SECONDS: u64 = 5;
/// How long a relay has to listen.
const RELAY_WITHIN: Duration = Duration::from_secs(10);

pub fn preparation_unit(id: &str) -> String {
    format!("{PREP_PREFIX}{id}.service")
}

pub fn relay_unit(id: &str) -> String {
    format!("{PREP_PREFIX}relay-{id}.service")
}

/// What a unit of a preparation says of itself.
fn description(machine: &str, role: &str, id: &str) -> String {
    format!("{MACHINE_LABEL}={machine} {ROLE_LABEL}={role} {PREPARATION_LABEL}={id}")
}

fn label<'a>(description: &'a str, label: &str) -> Option<&'a str> {
    description.split_whitespace().find_map(|word| word.strip_prefix(label)?.strip_prefix('='))
}

/// Where one preparation's files are: `<state>/prepare/<id>`.
pub struct Files(pub PathBuf);

impl Files {
    pub fn of(state: &Path, id: &str) -> Self {
        Self(state.join(DIRECTORY).join(id))
    }

    /// The preparation's root: nothing but the mount points systemd makes in it.
    pub fn root(&self) -> PathBuf {
        self.0.join("root")
    }

    pub fn relay_root(&self) -> PathBuf {
        self.0.join("relay-root")
    }

    pub fn hosts(&self) -> PathBuf {
        self.0.join("hosts")
    }

    pub fn resolver(&self) -> PathBuf {
        self.0.join("resolv.conf")
    }

    /// Its variables, for root alone.
    pub fn environment(&self) -> PathBuf {
        self.0.join("environment")
    }
}

/// What a preparation is told of the way out: the name it reaches it by is the namespace's own.
pub fn hosts_of(way_out_host: &str) -> String {
    format!("127.0.0.1 localhost {way_out_host}\n::1 localhost\n")
}

/// What differs from one preparation to the next.
pub struct Units<'a> {
    pub machine: &'a str,
    pub spec: &'a PreparationSpec,
    pub files: &'a Files,
    /// This program, as the relay runs it.
    pub relay_program: &'a Path,
}

fn path(path: &Path) -> String {
    path.display().to_string()
}

fn bind(kind: &str, from: &Path, at: &str) -> Result<String, EngineError> {
    let from = path(from);
    match nameable(&from) && nameable(at) {
        true => Ok(format!("{kind}={from}:{at}")),
        false => Err(EngineError::Refused(format!(
            "{from} (at {at}) holds a space, `:`, `%`, `\"` or `\\`, which no unit can name"
        ))),
    }
}

/// A word of a command line: systemd reads `$` there.
fn argument(text: &str) -> String {
    text.replace('$', "$$")
}

fn arguments_of(unit: &str, properties: Vec<String>, wait: bool) -> Vec<String> {
    let mut arguments = vec![format!("--unit={unit}"), "--pipe".to_owned(), "--quiet".to_owned()];
    if wait {
        arguments.push("--wait".to_owned());
    }
    arguments.extend(properties.into_iter().map(|property| format!("--property={property}")));
    arguments.push("--".to_owned());
    arguments
}

impl Units<'_> {
    /// The properties both units are given: its own user, a network of nothing, systemd's sandboxing.
    fn common(&self, role: &str, root: &Path, memory_mib: u64, cpu_percent: u64, processes: u64) -> Vec<String> {
        let spec = self.spec;
        let mut properties = vec![
            format!("Description={}", description(self.machine, role, &spec.id)),
            format!("Slice={SLICE}"),
            format!("User={}", spec.user),
            format!("Group={}", spec.user),
            "PrivateUsers=yes".to_owned(),
            "PrivateNetwork=yes".to_owned(),
            format!("RootDirectory={}", path(root)),
            format!("BindReadOnlyPaths={}", FROM_HOST.join(" ")),
        ];
        properties.extend(sandbox(""));
        properties.extend([
            format!("MemoryMax={memory_mib}M"),
            format!("CPUQuota={}%", cpu_percent.max(1)),
            format!("TasksMax={processes}"),
            format!("TimeoutStopSec={STOP_SECONDS}"),
            "KillMode=control-group".to_owned(),
        ]);
        properties
    }

    /// `systemd-run`'s arguments for the relay.
    pub fn relay(&self) -> Result<Vec<String>, EngineError> {
        let spec = self.spec;
        let mut properties = self.common("preparation-relay", &self.files.relay_root(), RELAY_MEMORY_MIB, RELAY_CPU_PERCENT, RELAY_PROCESSES);
        let way_out = spec.way_out.parent().unwrap_or(&spec.way_out);
        properties.push(bind("BindReadOnlyPaths", self.relay_program, RELAY_AT)?);
        properties.push(bind("BindReadOnlyPaths", way_out, WAY_OUT_AT)?);
        properties.push("WorkingDirectory=/".to_owned());
        let socket = spec.way_out.file_name().unwrap_or_default().to_string_lossy().into_owned();
        let mut arguments = arguments_of(&relay_unit(&spec.id), properties, false);
        arguments.extend([
            RELAY_AT.to_owned(),
            "relay".to_owned(),
            "--listen".to_owned(),
            format!("127.0.0.1:{}", spec.way_out_port),
            "--socket".to_owned(),
            format!("{WAY_OUT_AT}/{socket}"),
        ]);
        Ok(arguments)
    }

    /// `systemd-run`'s arguments for the preparation, run to its end with its output coming back through the pipe.
    pub fn preparation(&self, runtime: &Path) -> Result<Vec<String>, EngineError> {
        let spec = self.spec;
        let cpu = spec.cpu_millicores.div_ceil(10);
        let mut properties = self.common("preparation", &self.files.root(), spec.memory_mib, cpu, PREPARATION_PROCESSES);
        let relay = relay_unit(&spec.id);
        properties.extend([
            // The relay's namespace, which it holds, is the only network there is.
            format!("JoinsNamespaceOf={relay}"),
            format!("After={relay}"),
            format!("BindsTo={relay}"),
            "TemporaryFileSystem=/tmp:mode=1777,nosuid,nodev".to_owned(),
            "WorkingDirectory=/tmp".to_owned(),
            format!("EnvironmentFile={}", path(&self.files.environment())),
        ]);
        properties.push(bind("BindReadOnlyPaths", &self.files.resolver(), "/etc/resolv.conf")?);
        properties.push(bind("BindReadOnlyPaths", &self.files.hosts(), "/etc/hosts")?);
        properties.push(bind("BindReadOnlyPaths", runtime, RUNTIME_AT)?);
        properties.push(bind("BindPaths", &spec.tree, CLOSURE_ROOT)?);
        let mut arguments = arguments_of(&preparation_unit(&spec.id), properties, true);
        arguments.push(RUNTIME_AT.to_owned());
        arguments.extend(spec.arguments.iter().map(|text| argument(text)));
        Ok(arguments)
    }
}

/// What a stream says, up to `most` bytes of its start (`tail` false) or of its end; whether more was said.
async fn read_bounded(mut stream: impl AsyncRead + Unpin, most: usize, tail: bool) -> (Vec<u8>, bool) {
    let (mut kept, mut cut, mut chunk) = (Vec::new(), false, vec![0u8; 16 * 1024]);
    while let Ok(read) = stream.read(&mut chunk).await {
        if read == 0 {
            break;
        }
        kept.extend_from_slice(&chunk[..read]);
        if kept.len() > most {
            cut = true;
            match tail {
                true => drop(kept.drain(..kept.len() - most)),
                false => kept.truncate(most),
            }
        }
    }
    (kept, cut)
}

/// What removes a preparation's units and files, however it ends.
pub struct Swept {
    systemctl: PathBuf,
    units: Vec<String>,
    directory: PathBuf,
}

impl Swept {
    pub fn new(tools: &Tools, state: &Path, id: &str) -> Self {
        Self {
            systemctl: tools.systemctl.clone(),
            units: vec![preparation_unit(id), relay_unit(id)],
            directory: Files::of(state, id).0,
        }
    }
}

impl Drop for Swept {
    fn drop(&mut self) {
        let (systemctl, units, directory) = (self.systemctl.clone(), self.units.clone(), self.directory.clone());
        // Nobody to sweep is an agent that ends; the next one clears as it starts.
        tokio::task::spawn_blocking(move || {
            for unit in &units {
                for verb in ["stop", "reset-failed"] {
                    let done = std::process::Command::new(&systemctl)
                        .args([verb, unit.as_str()])
                        .stdin(Stdio::null())
                        .stdout(Stdio::null())
                        .stderr(Stdio::null())
                        .status();
                    if done.is_err() {
                        tracing::warn!(unit, "a unit of a preparation cannot be stopped");
                    }
                }
            }
            if let Err(error) = remove_tree(&directory) {
                tracing::warn!(%error, "what a preparation left cannot be removed");
            }
        });
    }
}

/// Makes the files of a preparation: its root, the relay's, the names it is told and its variables.
async fn prepare_files(files: &Files, spec: &PreparationSpec) -> Result<(), EngineError> {
    let (made, variables) = (Files(files.0.clone()), environment_file(&spec.environment));
    let hosts = hosts_of(spec.way_out_host);
    blocking(move || {
        remove_tree(&made.0)?;
        private_directory(&made.0.parent().map(Path::to_owned).unwrap_or_default())?;
        std::fs::create_dir(&made.0)?;
        for directory in [made.root(), made.relay_root()] {
            std::fs::create_dir(&directory)?;
            std::fs::set_permissions(&directory, std::fs::Permissions::from_mode(0o755))?;
        }
        write_private(&made.environment(), variables.as_bytes())?;
        std::fs::write(made.hosts(), hosts)?;
        std::fs::write(made.resolver(), "nameserver 127.0.0.1\n")
    })
    .await
    .map_err(|error| EngineError::Unavailable(format!("a preparation's files cannot be written: {error}")))
}

/// Waits until the relay says that it listens; what it said where it ended first.
async fn listening(relay: &mut tokio::process::Child) -> Result<(), EngineError> {
    let (Some(stdout), Some(stderr)) = (relay.stdout.take(), relay.stderr.take()) else {
        return Err(EngineError::Unavailable("the relay's output is not read".to_owned()));
    };
    let mut lines = BufReader::new(stdout).lines();
    let heard = async {
        while let Ok(Some(line)) = lines.next_line().await {
            if line.contains(LISTENING) {
                return true;
            }
        }
        false
    };
    match timeout(RELAY_WITHIN, heard).await {
        Ok(true) => Ok(()),
        Ok(false) => {
            let (said, _) = read_bounded(stderr, PREPARATION_PROGRESS_BYTES, true).await;
            Err(EngineError::Unavailable(format!("the relay ended: {}", String::from_utf8_lossy(&said).trim())))
        }
        Err(_) => Err(EngineError::Unavailable("the relay does not listen".to_owned())),
    }
}

/// What the unit of a preparation ended as, where systemd still has it.
async fn result_of(tools: &Tools, unit: &str) -> Option<String> {
    let found = shown(tools, &[unit.to_owned()], &["Result"]).await.ok()?;
    found.get(unit)?.get("Result").cloned()
}

/// Runs a preparation to its end.
pub async fn run_preparation(
    tools: &Tools,
    machine: &str,
    state: &Path,
    relay_program: &Path,
    runtime: &str,
    spec: &PreparationSpec,
) -> Result<PreparationEnd, EngineError> {
    if spec.id.is_empty() || !spec.id.chars().all(|letter| letter.is_ascii_alphanumeric() || letter == '_' || letter == '-') {
        return Err(EngineError::Refused(format!("{} is no name a unit can have", spec.id)));
    }
    let files = Files::of(state, &spec.id);
    // Of a try before this one.
    clear(tools, machine, state, Some(&spec.id)).await?;
    let _swept = Swept::new(tools, state, &spec.id);
    prepare_files(&files, spec).await?;
    let units = Units { machine, spec, files: &files, relay_program };
    let mut relay = Command::new(&tools.systemd_run);
    relay.args(units.relay()?).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    let mut relay = relay
        .spawn()
        .map_err(|error| EngineError::Unavailable(format!("{} cannot be run: {error}", tools.systemd_run.display())))?;
    listening(&mut relay).await?;

    let mut prepares = Command::new(&tools.systemd_run);
    prepares
        .args(units.preparation(Path::new(runtime))?)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let mut prepares = prepares
        .spawn()
        .map_err(|error| EngineError::Unavailable(format!("{} cannot be run: {error}", tools.systemd_run.display())))?;
    let (Some(stdout), Some(stderr)) = (prepares.stdout.take(), prepares.stderr.take()) else {
        return Err(EngineError::Unavailable("the preparation's output is not read".to_owned()));
    };
    let document = read_bounded(stdout, PREPARATION_DOCUMENT_BYTES, false);
    let progress = read_bounded(stderr, PREPARATION_PROGRESS_BYTES, true);
    let ((document, document_cut), (progress, _)) = tokio::join!(document, progress);
    let status = prepares
        .wait()
        .await
        .map_err(|error| EngineError::Unavailable(format!("{} cannot be waited for: {error}", tools.systemd_run.display())))?;
    let out_of_memory = result_of(tools, &preparation_unit(&spec.id)).await.as_deref() == Some("oom-kill");
    drop(relay);
    Ok(PreparationEnd {
        code: status.code().map_or(-1, i64::from),
        out_of_memory,
        document,
        document_cut,
        progress: String::from_utf8_lossy(&progress).into_owned(),
    })
}

/// Stops the units of one preparation, or of all this machine's, and removes their files.
pub async fn clear(tools: &Tools, machine: &str, state: &Path, id: Option<&str>) -> Result<(), EngineError> {
    let found = listed(tools, &format!("{PREP_PREFIX}*")).await?;
    let described = shown(tools, &found, &["Description"]).await?;
    for (unit, values) in &described {
        let text = values.get("Description").map_or("", String::as_str);
        let ours = label(text, MACHINE_LABEL) == Some(machine);
        if ours && id.is_none_or(|id| label(text, PREPARATION_LABEL) == Some(id)) {
            for verb in ["stop", "reset-failed"] {
                match run(&tools.systemctl, &[verb, unit]).await {
                    Err(error) if !super::not_loaded(&error) => return Err(error),
                    _ => {}
                }
            }
        }
    }
    let directory = match id {
        Some(id) => Files::of(state, id).0,
        None => state.join(DIRECTORY),
    };
    blocking(move || remove_tree(&directory))
        .await
        .map_err(|error| EngineError::Unavailable(format!("what a preparation left cannot be removed: {error}")))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::machine::subnets::Subnet;

    fn spec() -> PreparationSpec {
        PreparationSpec {
            id: "prep_1".to_owned(),
            runtime: "/var/lib/telo-agent/runtimes/abc/telo".to_owned(),
            arguments: vec!["deploy".to_owned(), "prepare".to_owned(), "--entry".to_owned(), "/telo/a$b".to_owned()],
            environment: vec![("TELO_OCI_MIRRORS".to_owned(), "*=http://mirror:5000".to_owned())],
            tree: "/var/lib/telo-agent/preparations/prep_1/telo".into(),
            way_out: "/var/lib/telo-agent/preparations/prep_1/way-out/agent.sock".into(),
            way_out_host: "mirror",
            way_out_port: 5000,
            subnet: "10.214.0.0/30".parse::<Subnet>().unwrap(),
            user: 1_879_048_300,
            memory_mib: 1536,
            cpu_millicores: 2000,
        }
    }

    fn rendered() -> (Vec<String>, Vec<String>) {
        let spec = spec();
        let files = Files::of(Path::new("/var/lib/telo-agent"), &spec.id);
        let units = Units { machine: "m_1", spec: &spec, files: &files, relay_program: Path::new("/var/lib/telo-agent/relay/0.9.0") };
        (units.relay().unwrap(), units.preparation(Path::new(&spec.runtime)).unwrap())
    }

    fn has(arguments: &[String], wanted: &str) -> bool {
        arguments.contains(&format!("--property={wanted}"))
    }

    #[test]
    fn a_preparation_is_its_own_user_in_a_root_of_its_own_with_the_relay_for_a_network_and_what_it_is_given() {
        let (_, prepares) = rendered();
        assert_eq!(prepares[0], "--unit=telo-prep-prep_1.service");
        assert!(prepares.contains(&"--wait".to_owned()) && prepares.contains(&"--pipe".to_owned()));
        for wanted in [
            "User=1879048300",
            "Group=1879048300",
            "PrivateUsers=yes",
            "PrivateNetwork=yes",
            "JoinsNamespaceOf=telo-prep-relay-prep_1.service",
            "BindsTo=telo-prep-relay-prep_1.service",
            "RootDirectory=/var/lib/telo-agent/prepare/prep_1/root",
            "BindPaths=/var/lib/telo-agent/preparations/prep_1/telo:/telo",
            "BindReadOnlyPaths=/var/lib/telo-agent/runtimes/abc/telo:/runtime/telo",
            "BindReadOnlyPaths=/var/lib/telo-agent/prepare/prep_1/hosts:/etc/hosts",
            "BindReadOnlyPaths=/var/lib/telo-agent/prepare/prep_1/resolv.conf:/etc/resolv.conf",
            "EnvironmentFile=/var/lib/telo-agent/prepare/prep_1/environment",
            "ProtectSystem=strict",
            "NoNewPrivileges=yes",
            "CapabilityBoundingSet=",
            "SystemCallFilter=@system-service",
            "MemoryMax=1536M",
            "MemorySwapMax=0",
            "CPUQuota=200%",
            "TasksMax=512",
        ] {
            assert!(has(&prepares, wanted), "{wanted} in {prepares:#?}");
        }
        let command = &prepares[prepares.iter().position(|argument| argument == "--").unwrap() + 1..];
        assert_eq!(command, ["/runtime/telo", "deploy", "prepare", "--entry", "/telo/a$$b"]);
        assert!(!prepares.iter().any(|argument| argument.contains("mirror:5000")), "values stay in the file");
    }

    #[test]
    fn the_relay_holds_the_namespace_listens_at_the_way_outs_name_and_is_given_nothing_but_the_socket() {
        let (relay, _) = rendered();
        assert_eq!(relay[0], "--unit=telo-prep-relay-prep_1.service");
        assert!(!relay.contains(&"--wait".to_owned()));
        for wanted in [
            "PrivateNetwork=yes",
            "User=1879048300",
            "RootDirectory=/var/lib/telo-agent/prepare/prep_1/relay-root",
            "BindReadOnlyPaths=/var/lib/telo-agent/relay/0.9.0:/telo-agent",
            "BindReadOnlyPaths=/var/lib/telo-agent/preparations/prep_1/way-out:/way-out",
            "MemoryMax=64M",
            "CapabilityBoundingSet=",
        ] {
            assert!(has(&relay, wanted), "{wanted} in {relay:#?}");
        }
        let command = &relay[relay.iter().position(|argument| argument == "--").unwrap() + 1..];
        assert_eq!(command, ["/telo-agent", "relay", "--listen", "127.0.0.1:5000", "--socket", "/way-out/agent.sock"]);
        assert_eq!(hosts_of("mirror"), "127.0.0.1 localhost mirror\n::1 localhost\n");
    }

    #[test]
    fn a_path_no_unit_can_name_is_refused_and_units_are_told_apart_by_their_description() {
        let mut spec = spec();
        spec.tree = "/var/lib/telo agent/telo".into();
        let files = Files::of(Path::new("/var/lib/telo-agent"), &spec.id);
        let units = Units { machine: "m_1", spec: &spec, files: &files, relay_program: Path::new("/r") };
        assert!(matches!(units.preparation(Path::new("/r")), Err(EngineError::Refused(_))));
        let text = description("m_1", "preparation", "prep_1");
        assert_eq!((label(&text, MACHINE_LABEL), label(&text, PREPARATION_LABEL)), (Some("m_1"), Some("prep_1")));
    }

    #[tokio::test]
    async fn what_is_read_is_held_to_its_bound_at_the_start_or_the_end() {
        let (kept, cut) = read_bounded(&b"0123456789"[..], 4, false).await;
        assert_eq!((kept.as_slice(), cut), (&b"0123"[..], true));
        let (kept, cut) = read_bounded(&b"0123456789"[..], 4, true).await;
        assert_eq!((kept.as_slice(), cut), (&b"6789"[..], true));
        assert_eq!(read_bounded(&b"01"[..], 4, true).await, (b"01".to_vec(), false));
    }
}
