//! The agent's own service, and the transient unit of its next release. The next release's executable is
//! downloaded through the agent's credential, held to the size and SHA-256 its signature names while it is
//! written, and run as `telo-agent-next.service` with the service's environment. Once it reached the control
//! plane and holds the ledger it is put in the service's place by an atomic rename, the service is started, and
//! it ends when the service holds the ledger; the service's own executable is kept beside it until then. Units
//! the successor makes are the machine's and go on throughout (`KillMode=process`). No Node twin.

use std::collections::BTreeMap;
use std::io;
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::rc::Rc;

use aws_lc_rs::digest::{Context, SHA256};
use tokio::io::AsyncWriteExt;

use super::commands::{output_of, run, shown, Tools};
use super::units::word;
use super::{not_loaded, running};
use crate::driver::{Replacement, Session, Successor, SuccessorExecutable};
use crate::files::{blocking, private_directory, remove_file, remove_tree};
use crate::machine::instances::EngineError;
use crate::Work;

/// Where the next release is kept while it is had and run, below the state directory.
const DIRECTORY: &str = "update";
const SAID_CHARACTERS: usize = 600;
const SAID_LINES: &str = "40";

fn told(error: EngineError) -> String {
    error.why().to_owned()
}

/// The service a process runs in, from its control group; `None` for one that no service started.
pub fn own_unit(cgroup: &str) -> Option<String> {
    let line = cgroup.lines().find(|line| line.starts_with("0::"))?;
    let last = line.rsplit('/').next()?;
    (last.ends_with(".service") && !last.contains('@')).then(|| last.to_owned())
}

/// The unit of the next release of the service `unit`.
fn successor_of(unit: &str) -> String {
    format!("{}-next.service", unit.strip_suffix(".service").unwrap_or(unit))
}

/// What of a service its successor is made like.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Service {
    /// Where it runs its program from, which the next release is put at.
    pub executable: PathBuf,
    pub environment_files: Vec<String>,
}

/// A service as `systemctl show` says it.
fn service_of(values: &BTreeMap<String, String>) -> Result<Service, String> {
    let exec = values.get("ExecStart").map_or("", String::as_str);
    let executable = exec
        .split("path=")
        .nth(1)
        .and_then(|rest| rest.split(" ;").next())
        .map(str::trim)
        .filter(|path| path.starts_with('/'))
        .ok_or_else(|| "the service names no program it runs".to_owned())?;
    let files = values.get("EnvironmentFiles").map_or("", String::as_str);
    let environment_files = files
        .split_whitespace()
        .filter(|word| word.starts_with('/') || word.starts_with("-/"))
        .map(str::to_owned)
        .collect();
    Ok(Service { executable: PathBuf::from(executable), environment_files })
}

/// `systemd-run`'s arguments for the successor's unit: the service's environment, nothing of its restarts, and
/// the service started again whenever this ends, so that one of the two goes on after a kill at any instant.
fn successor_arguments(
    service: &Service,
    program: &Path,
    systemctl: &Path,
    (predecessor, unit): (&str, &str),
) -> Vec<String> {
    let mut properties = vec!["Description=Telo agent, its next release".to_owned()];
    properties.extend(service.environment_files.iter().map(|file| format!("EnvironmentFile={file}")));
    properties.extend([
        // What it started goes on running if it is stopped.
        "KillMode=process".to_owned(),
        "Restart=no".to_owned(),
        format!("ExecStopPost=-{} start --no-block {}", word(&systemctl.display().to_string()), word(predecessor)),
    ]);
    let mut arguments = vec![format!("--unit={unit}"), "--no-block".to_owned(), "--quiet".to_owned()];
    arguments.extend(properties.into_iter().map(|property| format!("--property={property}")));
    arguments.extend([
        "--".to_owned(),
        program.display().to_string(),
        "run".to_owned(),
        "--successor-of".to_owned(),
        predecessor.to_owned(),
        "--name".to_owned(),
        predecessor.to_owned(),
    ]);
    arguments
}

/// What is written of the next release's executable, held to what its signature says of it.
pub struct Verifying {
    name: String,
    bytes: u64,
    sha256: String,
    had: u64,
    context: Context,
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

impl Verifying {
    pub fn of(executable: &SuccessorExecutable) -> Self {
        Self {
            name: executable.name.clone(),
            bytes: executable.bytes,
            sha256: executable.sha256.clone(),
            had: 0,
            context: Context::new(&SHA256),
        }
    }

    /// Takes the next of its bytes; refuses once there are more than were signed.
    pub fn push(&mut self, chunk: &[u8]) -> Result<(), String> {
        self.had += chunk.len() as u64;
        if self.had > self.bytes {
            return Err(format!("{} is larger than the {} bytes its release signs", self.name, self.bytes));
        }
        self.context.update(chunk);
        Ok(())
    }

    /// Whether all of it came, and is what was signed.
    pub fn finish(self) -> Result<(), String> {
        if self.had != self.bytes {
            return Err(format!("{} is {} bytes, and its release signs {}", self.name, self.had, self.bytes));
        }
        let found = hex(self.context.finish().as_ref());
        match found == self.sha256 {
            true => Ok(()),
            false => Err(format!("{} is sha256:{found}, and its release signs sha256:{}", self.name, self.sha256)),
        }
    }
}

/// A file beside `target`: `<target>.<suffix>`, on the same filesystem, so a rename of it is atomic.
fn beside(target: &Path, suffix: &str) -> PathBuf {
    let mut name = target.file_name().unwrap_or_default().to_owned();
    name.push(".");
    name.push(suffix);
    target.with_file_name(name)
}

fn same_content(a: &Path, b: &Path) -> io::Result<bool> {
    use std::io::Read;
    let (mut a, mut b) = (std::fs::File::open(a)?, std::fs::File::open(b)?);
    if a.metadata()?.len() != b.metadata()?.len() {
        return Ok(false);
    }
    let (mut left, mut right) = ([0u8; 64 * 1024], [0u8; 64 * 1024]);
    loop {
        let read = a.read(&mut left)?;
        if read == 0 {
            return Ok(true);
        }
        b.read_exact(&mut right[..read])?;
        if left[..read] != right[..read] {
            return Ok(false);
        }
    }
}

/// Puts `source` at `target` whole or not at all, keeping what was there at `<target>.previous` until
/// [`release_previous`] or [`restore`]. Done again after a kill, it is the same.
pub fn install(source: &Path, target: &Path) -> io::Result<()> {
    let (previous, next) = (beside(target, "previous"), beside(target, "next"));
    remove_file(&next)?;
    std::fs::copy(source, &next)?;
    std::fs::set_permissions(&next, std::fs::Permissions::from_mode(0o755))?;
    std::fs::File::open(&next)?.sync_all()?;
    // One kept by an earlier try at this is the predecessor's; any other is a stale one.
    let of_this_try = previous.exists() && same_content(&next, target)?;
    if !of_this_try {
        remove_file(&previous)?;
        std::fs::hard_link(target, &previous)?;
    }
    std::fs::rename(&next, target)?;
    if let Some(directory) = target.parent() {
        std::fs::File::open(directory)?.sync_all()?;
    }
    Ok(())
}

/// Puts what [`install`] kept back where it was; nothing kept is nothing to put back.
pub fn restore(target: &Path) -> io::Result<()> {
    let previous = beside(target, "previous");
    match std::fs::rename(&previous, target) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        done => done,
    }
}

/// Lets go of what [`install`] kept.
pub fn release_previous(target: &Path) -> io::Result<()> {
    remove_file(&beside(target, "previous"))
}

/// The unit this program runs as, and its successor.
pub struct OwnService {
    tools: Tools,
    state: PathBuf,
    architecture: String,
    unit: String,
}

impl OwnService {
    /// Where this process runs as a service of its own; `None` where nothing started it as one.
    pub fn of(tools: Tools, state: &Path, architecture: &str) -> Option<Rc<Self>> {
        let cgroup = std::fs::read_to_string("/proc/self/cgroup").ok()?;
        let unit = own_unit(&cgroup)?;
        Some(Rc::new(Self { tools, state: state.to_owned(), architecture: architecture.to_owned(), unit }))
    }

    fn directory(&self) -> PathBuf {
        self.state.join(DIRECTORY)
    }

    fn next(&self) -> String {
        successor_of(&self.unit)
    }

    async fn service(&self, unit: &str) -> Result<Service, String> {
        let units = [unit.to_owned()];
        let found = shown(&self.tools, &units, &["ExecStart", "EnvironmentFiles"]).await.map_err(told)?;
        service_of(found.get(unit).ok_or_else(|| format!("{unit} is not known to systemd"))?)
    }

    /// Has the release's executable, whole and as signed, beside this one's state.
    async fn fetch(&self, session: &Session, executable: &SuccessorExecutable) -> Result<PathBuf, String> {
        if executable.name.is_empty() || executable.name.contains('/') || executable.name.starts_with('.') {
            return Err(format!("{} is no name of a file to download", executable.name));
        }
        let directory = self.directory();
        let (made, fetching) = (directory.clone(), directory.join(format!("{}.fetching", executable.name)));
        let prepared = blocking({
            let (made, fetching) = (made.clone(), fetching.clone());
            move || {
                remove_tree(&made)?;
                private_directory(&made)?;
                std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(&fetching)
            }
        })
        .await
        .map_err(|error| format!("the next release cannot be kept: {error}"))?;
        let done = self.write(session, executable, prepared).await;
        match done {
            Ok(()) => {
                let (from, to) = (fetching, directory.join(&executable.name));
                let placed = to.clone();
                blocking(move || {
                    std::fs::set_permissions(&from, std::fs::Permissions::from_mode(0o700))?;
                    std::fs::rename(&from, &to)
                })
                .await
                .map_err(|error| format!("the next release cannot be kept: {error}"))?;
                Ok(placed)
            }
            Err(why) => {
                // Of what does not verify nothing is kept.
                let _ = blocking(move || remove_tree(&made)).await;
                Err(why)
            }
        }
    }

    async fn write(&self, session: &Session, executable: &SuccessorExecutable, file: std::fs::File) -> Result<(), String> {
        let mut body = session.control_plane.download(&executable.name).await.map_err(|error| error.to_string())?;
        let mut file = tokio::fs::File::from_std(file);
        let mut verifying = Verifying::of(executable);
        while let Some(chunk) = body.chunk().await.map_err(|error| error.message)? {
            verifying.push(&chunk)?;
            file.write_all(&chunk).await.map_err(|error| error.to_string())?;
        }
        verifying.finish()?;
        file.flush().await.map_err(|error| error.to_string())?;
        file.sync_all().await.map_err(|error| error.to_string())
    }

    /// The end of what a unit said: its last line that says anything.
    async fn said(&self, unit: &str) -> String {
        let arguments = ["--unit", unit, "--lines", SAID_LINES, "--no-pager", "--output=cat"].map(str::to_owned);
        let Ok(said) = output_of(&self.tools.journalctl, &arguments).await else { return String::new() };
        let line = said.lines().rev().find(|line| !line.trim().is_empty()).unwrap_or_default();
        line.chars().take(SAID_CHARACTERS).collect()
    }

    async fn state_of(&self, unit: &str) -> Result<Option<String>, String> {
        let units = [unit.to_owned()];
        let found = shown(&self.tools, &units, &["LoadState", "ActiveState"]).await.map_err(told)?;
        let values = found.get(unit);
        let loaded = values.and_then(|values| values.get("LoadState")).is_some_and(|state| state != "not-found");
        Ok(values.filter(|_| loaded).and_then(|values| values.get("ActiveState").cloned()))
    }

    async fn systemctl(&self, arguments: &[&str]) -> Result<(), String> {
        match run(&self.tools.systemctl, arguments).await {
            Err(error) if not_loaded(&error) => Ok(()),
            done => done.map(drop).map_err(told),
        }
    }
}

impl Replacement for OwnService {
    fn start_successor<'a>(&'a self, session: &'a Session, successor: &'a Successor) -> Work<'a, Result<(), String>> {
        Box::pin(async move {
            let executable = successor
                .executable(&self.architecture)
                .ok_or_else(|| format!("the release has no agent executable for linux/{}", self.architecture))?;
            let service = self.service(&self.unit).await?;
            self.remove_successor().await?;
            let program = self.fetch(session, executable).await?;
            let predecessor = &self.unit;
            let arguments = successor_arguments(&service, &program, &self.tools.systemctl, (predecessor, &self.next()));
            output_of(&self.tools.systemd_run, &arguments).await.map(drop).map_err(told)
        })
    }

    fn successor(&self) -> Work<'_, Result<Option<(bool, String)>, String>> {
        Box::pin(async {
            let unit = self.next();
            let Some(active) = self.state_of(&unit).await? else { return Ok(None) };
            Ok(Some((running(&active), self.said(&unit).await)))
        })
    }

    fn remove_successor(&self) -> Work<'_, Result<(), String>> {
        Box::pin(async {
            let unit = self.next();
            self.systemctl(&["stop", &unit]).await?;
            self.systemctl(&["reset-failed", &unit]).await?;
            let directory = self.directory();
            blocking(move || remove_tree(&directory)).await.map_err(|error| error.to_string())
        })
    }

    fn runs<'a>(&'a self, id: &'a str) -> Work<'a, Result<Option<bool>, String>> {
        Box::pin(async move { Ok(self.state_of(id).await?.map(|active| running(&active))) })
    }

    /// The successor's unit starts this one's service again whenever it ends, so it is persistent from its start.
    fn persist<'a>(&'a self, _: Option<&'a str>) -> Work<'a, Result<(), String>> {
        Box::pin(std::future::ready(Ok(())))
    }

    fn stop<'a>(&'a self, id: &'a str) -> Work<'a, Result<(), String>> {
        Box::pin(async move { self.systemctl(&["stop", id]).await })
    }

    fn start<'a>(&'a self, id: &'a str) -> Work<'a, Result<(), String>> {
        Box::pin(async move { self.systemctl(&["start", id]).await })
    }

    fn take_place<'a>(&'a self, id: &'a str, _: &'a str) -> Work<'a, Result<(), String>> {
        Box::pin(async move {
            let target = self.service(id).await?.executable;
            let directory = self.directory();
            let done = blocking(move || {
                release_previous(&target)?;
                remove_tree(&directory)
            });
            done.await.map_err(|error| format!("the service's earlier program is kept still: {error}"))
        })
    }

    fn stays(&self) -> bool {
        false
    }

    fn hand_over<'a>(&'a self, id: &'a str) -> Work<'a, Result<(), String>> {
        Box::pin(async move {
            let target = self.service(id).await?.executable;
            let source = std::env::current_exe().map_err(|error| format!("this program is not found: {error}"))?;
            let done = blocking(move || install(&source, &target));
            done.await.map_err(|error| format!("the service's program cannot be replaced: {error}"))
        })
    }

    fn give_back<'a>(&'a self, id: &'a str) -> Work<'a, Result<(), String>> {
        Box::pin(async move {
            let target = self.service(id).await?.executable;
            let done = blocking(move || restore(&target));
            done.await.map_err(|error| format!("the service's earlier program cannot be put back: {error}"))
        })
    }

    fn remove_itself<'a>(&'a self, state: &'a Path, purge: bool) -> Work<'a, Result<(), String>> {
        Box::pin(async move {
            // Disabled, so that nothing starts it again; stopped, which ends this process.
            let directory = state.to_owned();
            if purge {
                let removed = blocking(move || match std::fs::remove_dir(&directory) {
                    Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
                    _ => Ok(()),
                });
                removed.await.map_err(|error| format!("{} stays: {error}", state.display()))?;
            }
            self.systemctl(&["disable", "--now", "--no-block", &self.unit]).await
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn executable(bytes: &[u8]) -> SuccessorExecutable {
        let mut context = Context::new(&SHA256);
        context.update(bytes);
        SuccessorExecutable {
            name: "telo-agent-0.9.0-linux-amd64".to_owned(),
            arch: "amd64".to_owned(),
            bytes: bytes.len() as u64,
            sha256: hex(context.finish().as_ref()),
        }
    }

    #[test]
    fn a_download_is_taken_only_as_signed() {
        let signed = executable(b"the next release");
        let mut whole = Verifying::of(&signed);
        whole.push(b"the next ").unwrap();
        whole.push(b"release").unwrap();
        whole.finish().unwrap();

        let mut tampered = Verifying::of(&signed);
        tampered.push(b"the next r3lease").unwrap();
        assert!(tampered.finish().unwrap_err().contains("sha256:"));

        let mut short = Verifying::of(&signed);
        short.push(b"the next").unwrap();
        assert!(short.finish().unwrap_err().contains("8 bytes, and its release signs 16"));

        let mut long = Verifying::of(&signed);
        long.push(b"the next release").unwrap();
        assert!(long.push(b"!").unwrap_err().contains("larger than the 16 bytes"));
    }

    #[test]
    fn a_service_started_by_systemd_is_told_by_its_control_group() {
        assert_eq!(own_unit("0::/system.slice/telo-agent.service\n").as_deref(), Some("telo-agent.service"));
        assert_eq!(own_unit("0::/system.slice/telo-agent-next.service\n").as_deref(), Some("telo-agent-next.service"));
        for none in ["0::/user.slice/user-1000.slice/session-3.scope\n", "0::/system.slice/telo-edge@a.service\n", "", "1:name=x:/a.service\n"] {
            assert_eq!(own_unit(none), None, "{none}");
        }
        assert_eq!(successor_of("telo-agent.service"), "telo-agent-next.service");
    }

    #[test]
    fn the_service_s_program_and_environment_are_read_from_what_systemd_shows() {
        let mut values = BTreeMap::new();
        values.insert(
            "ExecStart".to_owned(),
            "{ path=/usr/local/bin/telo-agent ; argv[]=/usr/local/bin/telo-agent run ; ignore_errors=no ; start_time=[n/a] }".to_owned(),
        );
        values.insert("EnvironmentFiles".to_owned(), "/etc/telo-agent/agent.env (ignore_errors=no)".to_owned());
        let service = service_of(&values).unwrap();
        assert_eq!(service.executable, Path::new("/usr/local/bin/telo-agent"));
        assert_eq!(service.environment_files, ["/etc/telo-agent/agent.env"]);
        assert!(service_of(&BTreeMap::new()).is_err());
    }

    #[test]
    fn the_successor_is_a_unit_with_the_service_s_environment_that_starts_the_service_when_it_ends() {
        let service =
            Service { executable: "/usr/local/bin/telo-agent".into(), environment_files: vec!["/etc/telo-agent/agent.env".to_owned()] };
        let program = Path::new("/var/lib/telo-agent/update/telo-agent-0.9.0-linux-amd64");
        let arguments =
            successor_arguments(&service, program, Path::new("/usr/bin/systemctl"), ("telo-agent.service", "telo-agent-next.service"));
        assert_eq!(arguments[0], "--unit=telo-agent-next.service");
        for wanted in [
            "EnvironmentFile=/etc/telo-agent/agent.env",
            "KillMode=process",
            "Restart=no",
            "ExecStopPost=-\"/usr/bin/systemctl\" start --no-block \"telo-agent.service\"",
        ] {
            assert!(arguments.contains(&format!("--property={wanted}")), "{wanted} in {arguments:#?}");
        }
        let command = &arguments[arguments.iter().position(|argument| argument == "--").unwrap() + 1..];
        assert_eq!(
            command,
            [
                "/var/lib/telo-agent/update/telo-agent-0.9.0-linux-amd64",
                "run",
                "--successor-of",
                "telo-agent.service",
                "--name",
                "telo-agent.service"
            ]
        );
    }

    #[test]
    fn the_service_s_program_is_replaced_whole_kept_until_let_go_of_and_put_back_where_wanted() {
        let directory = tempfile::tempdir().unwrap();
        let (source, target) = (directory.path().join("next"), directory.path().join("telo-agent"));
        std::fs::write(&target, b"old").unwrap();
        std::fs::write(&source, b"new").unwrap();

        install(&source, &target).unwrap();
        assert_eq!(std::fs::read(&target).unwrap(), b"new");
        assert_eq!(std::fs::read(beside(&target, "previous")).unwrap(), b"old");
        assert!(!beside(&target, "next").exists());
        // Again after a kill, the one kept is still the service's own.
        install(&source, &target).unwrap();
        assert_eq!(std::fs::read(beside(&target, "previous")).unwrap(), b"old");

        restore(&target).unwrap();
        assert_eq!(std::fs::read(&target).unwrap(), b"old");
        restore(&target).unwrap();

        install(&source, &target).unwrap();
        release_previous(&target).unwrap();
        assert!(!beside(&target, "previous").exists());
        // A later release keeps what is the service's then, not what an earlier kept.
        std::fs::write(&source, b"newer").unwrap();
        install(&source, &target).unwrap();
        assert_eq!(std::fs::read(beside(&target, "previous")).unwrap(), b"new");
    }
}
