//! The proxy and the ACME client as units of the machine's systemd, behind the port every edge is run by
//! (`machine/caddy/host.rs`). A proxy is an instance of the persistent template `telo-edge@.service` (`Restart=always`,
//! enabled, so it goes on with neither the agent nor a boot), made what it is by a drop-in of its generation's
//! own: its program, command, user, root and binds. The ACME client is a transient `telo-acme-<id>.service` run to
//! its end. Both run as systemd's sandboxing lets a program of its kind be, on the machine's own network. No Node
//! twin.

use std::io;
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use std::process::Stdio;

use super::commands::{listed, output_of, run, shown, Tools};
use super::programs::Programs;
use super::units::{environment_file, word};
use super::{not_loaded, running};
use crate::bounds::{
    ACME_CLIENT_CPU_MILLICORES, ACME_CLIENT_MEMORY_MIB, ACME_CLIENT_PROCESSES, ACME_CLIENT_SAID_BYTES, PROXY_FILES,
    PROXY_PROCESSES,
};
use crate::driver::Session;
use crate::files::{blocking, private_directory, remove_file, remove_tree, write_private};
use crate::machine::caddy::configuration::EdgeOptions;
use crate::machine::caddy::host::{
    end_of, ClientEnd, ClientSpec, Given, ProxyHost, ProxySpec, SeenProxy, Upstream, CLIENT_ROLE, PROXY_ROLE,
};
use crate::machine::closures::MaterialError;
use crate::machine::instances::{Done, EngineError};
use crate::random::random_hex;
use crate::Work;

/// What every proxy's unit is called after: `telo-edge@<generation>.service`.
pub const EDGE_PREFIX: &str = "telo-edge@";
pub const TEMPLATE: &str = "telo-edge@.service";
/// What every ACME client run's unit is called after.
pub const ACME_PREFIX: &str = "telo-acme-";
const SYSTEM_UNITS: &str = "/etc/systemd/system";
const DROP_IN: &str = "telo.conf";
/// Where a program is in the root of the unit that runs it.
const PROXY_AT: &str = "/caddy";
const CLIENT_AT: &str = "/lego";
const MACHINE_LABEL: &str = "deploy.telo.run/machine";
const ROLE_LABEL: &str = "deploy.telo.run/role";
const GENERATION_LABEL: &str = "deploy.telo.run/generation";
const SETTINGS_LABEL: &str = "deploy.telo.run/settings";
/// What the stock Caddy image sets, and what its configuration and data are kept by.
const STOCK_ENVIRONMENT: [(&str, &str); 2] = [("XDG_CONFIG_HOME", "/config"), ("XDG_DATA_HOME", "/data")];

/// What the host has that a program here reads, read-only: what names certificates, time zones, services and
/// resolvers. One that is not there is left out. Neither program is linked against anything.
const FROM_HOST: [&str; 9] = [
    "-/etc/ssl",
    "-/etc/ca-certificates",
    "-/etc/pki",
    "-/etc/localtime",
    "-/etc/nsswitch.conf",
    "-/etc/services",
    "-/etc/protocols",
    "-/etc/resolv.conf",
    "-/etc/hosts",
];

pub fn edge_unit(generation: &str) -> String {
    format!("{EDGE_PREFIX}{generation}.service")
}

fn generation_of(unit: &str) -> Option<&str> {
    unit.strip_prefix(EDGE_PREFIX)?.strip_suffix(".service")
}

/// The one template every proxy's unit is an instance of.
pub fn template() -> String {
    "[Unit]\n\
     Description=Telo edge proxy %i\n\
     After=network-online.target\n\
     Wants=network-online.target\n\
     StartLimitIntervalSec=0\n\
     \n\
     [Service]\n\
     Type=simple\n\
     Restart=always\n\
     RestartSec=1\n\
     KillMode=control-group\n\
     KillSignal=SIGTERM\n\
     SyslogIdentifier=telo-edge\n\
     \n\
     [Install]\n\
     WantedBy=multi-user.target\n"
        .to_owned()
}

/// What a unit's description says of it, as a container's labels do.
fn description(machine: &str, role: &str, more: &[(&str, &str)]) -> String {
    let mut text = format!("{MACHINE_LABEL}={machine} {ROLE_LABEL}={role}");
    for (label, value) in more {
        text.push_str(&format!(" {label}={value}"));
    }
    text
}

fn label<'a>(description: &'a str, label: &str) -> Option<&'a str> {
    description.split_whitespace().find_map(|word| word.strip_prefix(label)?.strip_prefix('='))
}

/// A proxy's drop-in as it was written: whose it is, and what it was made of.
#[derive(Debug, PartialEq, Eq)]
struct Made {
    machine: String,
    generation: String,
    settings: String,
}

fn made_of(drop_in: &str) -> Option<Made> {
    let text = drop_in.lines().find_map(|line| line.strip_prefix("Description="))?;
    if label(text, ROLE_LABEL)? != PROXY_ROLE {
        return None;
    }
    Some(Made {
        machine: label(text, MACHINE_LABEL)?.to_owned(),
        generation: label(text, GENERATION_LABEL)?.to_owned(),
        settings: label(text, SETTINGS_LABEL)?.to_owned(),
    })
}

/// What both programs are confined by: no more of the machine than the program needs, with the capabilities
/// named by the caller.
pub(super) fn sandbox(capability: &str) -> Vec<String> {
    let mut lines = vec![
        "MountAPIVFS=yes",
        "TemporaryFileSystem=/tmp:mode=1777,nosuid,nodev",
        "ProtectSystem=strict",
        "ProtectHome=yes",
        "PrivateDevices=yes",
        "PrivateIPC=yes",
        "ProtectKernelTunables=yes",
        "ProtectKernelModules=yes",
        "ProtectKernelLogs=yes",
        "ProtectControlGroups=yes",
        "ProtectClock=yes",
        "ProtectHostname=yes",
        "ProtectProc=invisible",
        "NoNewPrivileges=yes",
        "RestrictSUIDSGID=yes",
        "RestrictNamespaces=yes",
        "RestrictRealtime=yes",
        "LockPersonality=yes",
        "KeyringMode=private",
        "SystemCallArchitectures=native",
        "SystemCallFilter=@system-service",
        "SystemCallErrorNumber=EPERM",
        "RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6 AF_NETLINK",
        "MemorySwapMax=0",
    ]
    .into_iter()
    .map(str::to_owned)
    .collect::<Vec<_>>();
    lines.push(format!("CapabilityBoundingSet={capability}"));
    lines.push(format!("AmbientCapabilities={capability}"));
    lines
}

/// A path a unit can name: systemd splits a bind on spaces and `:` and reads `%` and quotes in it.
pub(super) fn nameable(path: &str) -> bool {
    !path.chars().any(|character| character.is_whitespace() || ":%\"\\".contains(character))
}

/// What a root is given: the host's files it reads, the program, and what the program is given.
fn binds(program: (&Path, &str), given: &[Given]) -> Result<Vec<String>, EngineError> {
    let (from, at) = program;
    let mut lines = vec![format!("BindReadOnlyPaths={}", FROM_HOST.join(" "))];
    let mut bind = |kind: &str, from: &Path, at: &str| {
        let from = from.display().to_string();
        match nameable(&from) && nameable(at) {
            true => {
                lines.push(format!("{kind}={from}:{at}"));
                Ok(())
            }
            false => Err(EngineError::Refused(format!(
                "{from} (at {at}) holds a space, `:`, `%`, `\"` or `\\`, which no unit can name"
            ))),
        }
    };
    bind("BindReadOnlyPaths", from, at)?;
    for of in given {
        bind(if of.writable { "BindPaths" } else { "BindReadOnlyPaths" }, &of.from, &of.at)?;
    }
    Ok(lines)
}

/// A word of a command line, quoted: systemd reads `$` there.
fn argument(text: &str) -> String {
    word(&text.replace('$', "$$"))
}

/// What differs between where each unit is rooted and what it is made of.
struct Hosting<'a> {
    machine: &'a str,
    /// Its root: nothing but the mount points systemd makes in it.
    root: &'a Path,
    environment: &'a Path,
}

/// A proxy's drop-in: what makes one instance of the template this generation's.
fn proxy_drop_in(spec: &ProxySpec, hosting: &Hosting, grace_seconds: u64) -> Result<String, EngineError> {
    let more = [(GENERATION_LABEL, spec.generation.as_str()), (SETTINGS_LABEL, spec.settings.as_str())];
    let mut lines = vec![
        "[Unit]".to_owned(),
        format!("Description={}", description(hosting.machine, PROXY_ROLE, &more)),
        String::new(),
        "[Service]".to_owned(),
        format!("User={}", spec.user),
        format!("Group={}", spec.group),
        format!("RootDirectory={}", hosting.root.display()),
    ];
    lines.extend(binds((Path::new(&spec.program), PROXY_AT), &spec.given)?);
    // What binds 80 and 443 is the capability; the user is none of root's.
    lines.extend(sandbox("CAP_NET_BIND_SERVICE"));
    lines.extend([
        "WorkingDirectory=/".to_owned(),
        format!("MemoryMax={}M", spec.memory_mib),
        format!("TasksMax={PROXY_PROCESSES}"),
        format!("LimitNOFILE={PROXY_FILES}"),
        format!("TimeoutStopSec={grace_seconds}"),
        format!("EnvironmentFile={}", hosting.environment.display()),
    ]);
    let words = spec.arguments.iter().skip(1).map(|text| argument(text));
    let command: Vec<String> = [argument(PROXY_AT)].into_iter().chain(words).collect();
    lines.push(format!("ExecStart={}", command.join(" ")));
    Ok(lines.join("\n") + "\n")
}

/// `systemd-run`'s arguments for one run of the client to its end, its output coming back through the pipe.
fn client_arguments(
    spec: &ClientSpec,
    unit: &str,
    hosting: &Hosting,
    (user, group): (u32, u32),
) -> Result<Vec<String>, EngineError> {
    let mut properties = vec![
        format!("Description={}", description(hosting.machine, CLIENT_ROLE, &[])),
        // Whoever may read the credential's file.
        format!("User={user}"),
        format!("Group={group}"),
        format!("RootDirectory={}", hosting.root.display()),
    ];
    properties.extend(binds((Path::new(&spec.program), CLIENT_AT), &spec.given)?);
    properties.extend(sandbox(""));
    properties.extend([
        "WorkingDirectory=/tmp".to_owned(),
        format!("MemoryMax={ACME_CLIENT_MEMORY_MIB}M"),
        format!("CPUQuota={}%", ACME_CLIENT_CPU_MILLICORES.div_ceil(10).max(1)),
        format!("TasksMax={ACME_CLIENT_PROCESSES}"),
        format!("EnvironmentFile={}", hosting.environment.display()),
    ]);
    let mut arguments = vec![
        format!("--unit={unit}"),
        "--wait".to_owned(),
        "--pipe".to_owned(),
        "--collect".to_owned(),
        "--quiet".to_owned(),
    ];
    arguments.extend(properties.into_iter().map(|property| format!("--property={property}")));
    arguments.push("--".to_owned());
    arguments.push(CLIENT_AT.to_owned());
    arguments.extend(spec.arguments.iter().cloned());
    Ok(arguments)
}

/// Who made a program's environment file go, however its run ends: the unit still running if it was given up,
/// and the file, which holds values.
struct Finished {
    systemctl: PathBuf,
    unit: String,
    environment: PathBuf,
    ended: bool,
}

impl Drop for Finished {
    fn drop(&mut self) {
        if let Err(error) = remove_file(&self.environment) {
            tracing::warn!(file = %self.environment.display(), %error, "the ACME client's environment is there still");
        }
        if !self.ended {
            let stopped = std::process::Command::new(&self.systemctl)
                .args(["stop", "--no-block", &self.unit])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .status();
            if !stopped.is_ok_and(|status| status.success()) {
                tracing::warn!(unit = self.unit, "an ACME client that was given up is running still");
            }
        }
    }
}

pub struct SystemdProxy {
    machine: String,
    /// What this keeps below the proxy's directory of the state.
    files: PathBuf,
    /// Where systemd reads units the machine's administrator owns.
    units: PathBuf,
    tools: Tools,
    options: EdgeOptions,
    programs: Programs,
}

fn failed(what: &str) -> impl FnOnce(io::Error) -> EngineError + '_ {
    move |error| EngineError::Unavailable(format!("{what}: {error}"))
}

/// Whether what a program said is that the unit was never there.
fn absent(error: &EngineError) -> bool {
    not_loaded(error) || error.why().contains("does not exist")
}

fn ignoring_absent(done: Result<String, EngineError>) -> Result<(), EngineError> {
    match done {
        Err(error) if !absent(&error) => Err(error),
        _ => Ok(()),
    }
}

/// Puts a file where systemd reads it, whole or not at all.
fn place(path: &Path, text: &str) -> io::Result<()> {
    let mut name = path.file_name().unwrap_or_default().to_owned();
    name.push(".new");
    let beside = path.with_file_name(name);
    let mut file = std::fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o644).open(&beside)?;
    io::Write::write_all(&mut file, text.as_bytes())?;
    file.sync_all()?;
    drop(file);
    std::fs::rename(&beside, path)
}

impl SystemdProxy {
    pub fn new(machine: &str, state: &Path, tools: Tools, architecture: &str, options: EdgeOptions) -> Self {
        let files = state.join("proxy").join("systemd");
        Self {
            machine: machine.to_owned(),
            programs: Programs::new(files.join("programs"), architecture),
            files,
            units: PathBuf::from(SYSTEM_UNITS),
            tools,
            options,
        }
    }

    fn drop_in_directory(&self, generation: &str) -> PathBuf {
        self.units.join(format!("{}.d", edge_unit(generation)))
    }

    fn root(&self, role: &str) -> PathBuf {
        self.files.join("root").join(role)
    }

    fn environment(&self, name: &str) -> PathBuf {
        self.files.join("environment").join(name)
    }

    /// Which proxy has the name a person looks for.
    fn named(&self) -> PathBuf {
        self.files.join("named")
    }

    /// The edge's grace, which systemd gives a proxy it stops: whole seconds, none shorter.
    fn grace_seconds(&self) -> u64 {
        let grace = self.options.grace;
        grace.as_secs() + u64::from(grace.subsec_nanos() > 0)
    }

    /// The drop-ins of this machine's proxies there are, by generation.
    async fn made(&self) -> Result<Vec<(Made, String)>, EngineError> {
        let units = self.units.clone();
        let read = blocking(move || {
            let mut found = Vec::new();
            for entry in std::fs::read_dir(&units)? {
                let name = entry?.file_name();
                let Some(unit) = name.to_str().and_then(|name| name.strip_suffix(".d")) else { continue };
                if generation_of(unit).is_none() {
                    continue;
                }
                match std::fs::read_to_string(units.join(&name).join(DROP_IN)) {
                    Ok(text) => found.extend(made_of(&text).map(|made| (made, text))),
                    Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                    Err(error) => return Err(error),
                }
            }
            Ok(found)
        });
        let found = read.await.map_err(failed("the proxies' units cannot be read"))?;
        Ok(found.into_iter().filter(|(made, _)| made.machine == self.machine).collect())
    }

    async fn proxies(&self) -> Result<Vec<SeenProxy>, EngineError> {
        let made = self.made().await?;
        let units: Vec<String> = made.iter().map(|(made, _)| edge_unit(&made.generation)).collect();
        let states = shown(&self.tools, &units, &["ActiveState"]).await?;
        let named = std::fs::read_to_string(self.named()).unwrap_or_default();
        let seen = made.into_iter().map(|(made, _)| {
            let active = states.get(&edge_unit(&made.generation)).and_then(|values| values.get("ActiveState"));
            SeenProxy {
                named: named.trim() == made.generation,
                running: active.is_some_and(|state| running(state)),
                id: made.generation.clone(),
                generation: made.generation,
                settings: made.settings,
            }
        });
        Ok(seen.collect())
    }

    async fn reload(&self) -> Result<(), EngineError> {
        run(&self.tools.systemctl, &["daemon-reload"]).await.map(drop)
    }

    async fn start_proxy(&self, spec: &ProxySpec, named: bool) -> Result<(), EngineError> {
        let (root, environment) = (self.root("proxy"), self.environment(&spec.generation));
        let hosting = Hosting { machine: &self.machine, root: &root, environment: &environment };
        let drop_in = proxy_drop_in(spec, &hosting, self.grace_seconds())?;
        let mut variables: Vec<(String, String)> =
            STOCK_ENVIRONMENT.iter().map(|(name, value)| ((*name).to_owned(), (*value).to_owned())).collect();
        variables.extend(spec.environment.iter().cloned());
        let variables = environment_file(&variables);
        let directory = self.drop_in_directory(&spec.generation);
        let (units, marker) = (self.units.clone(), self.named());
        let generation = spec.generation.clone();
        let writing = blocking(move || {
            use std::os::unix::fs::PermissionsExt;
            place(&units.join(TEMPLATE), &template())?;
            private_directory(&root)?;
            std::fs::set_permissions(&root, std::fs::Permissions::from_mode(0o755))?;
            write_private(&environment, variables.as_bytes())?;
            std::fs::create_dir_all(&directory)?;
            place(&directory.join(DROP_IN), &drop_in)?;
            if named {
                write_private(&marker, generation.as_bytes())?;
            }
            Ok(())
        });
        writing.await.map_err(failed("a proxy's unit cannot be written"))?;
        self.reload().await?;
        let unit = edge_unit(&spec.generation);
        match run(&self.tools.systemctl, &["enable", "--now", &unit]).await {
            Ok(_) => Ok(()),
            Err(error) => {
                // What does not start has no part in the next try.
                self.forget(&spec.generation).await?;
                Err(error)
            }
        }
    }

    /// Stops a proxy, which systemd ends after the edge's grace at the latest, and removes everything of it.
    async fn forget(&self, generation: &str) -> Result<(), EngineError> {
        let unit = edge_unit(generation);
        ignoring_absent(run(&self.tools.systemctl, &["stop", &unit]).await)?;
        ignoring_absent(run(&self.tools.systemctl, &["disable", &unit]).await)?;
        let (directory, environment, marker) =
            (self.drop_in_directory(generation), self.environment(generation), self.named());
        let named = generation.to_owned();
        let removing = blocking(move || {
            remove_tree(&directory)?;
            remove_file(&environment)?;
            if std::fs::read_to_string(&marker).is_ok_and(|held| held.trim() == named) {
                remove_file(&marker)?;
            }
            Ok(())
        });
        removing.await.map_err(failed("a proxy's unit cannot be removed"))?;
        self.reload().await?;
        ignoring_absent(run(&self.tools.systemctl, &["reset-failed", &unit]).await)?;
        // What the units left do not name is no program's.
        let left: String = self.made().await?.into_iter().map(|(_, text)| text).collect();
        self.programs.retain(&left).await
    }

    async fn kill(&self, generation: &str) -> Result<(), EngineError> {
        let unit = edge_unit(generation);
        let killed = run(&self.tools.systemctl, &["kill", "--kill-who=all", "--signal=SIGKILL", &unit]).await;
        ignoring_absent(killed)?;
        self.forget(generation).await
    }

    async fn said_of(&self, generation: &str) -> Result<String, EngineError> {
        let unit = edge_unit(generation);
        let arguments = ["--unit", &unit, "--lines=200", "--no-pager", "--output=cat"].map(str::to_owned);
        let said = output_of(&self.tools.journalctl, &arguments).await?;
        let skipped = said.len().saturating_sub(ACME_CLIENT_SAID_BYTES * 4);
        Ok(end_of(&String::from_utf8_lossy(&said.as_bytes()[skipped..])))
    }

    async fn run_acme_client(&self, spec: &ClientSpec) -> Result<ClientEnd, EngineError> {
        let id = random_hex::<6>().map_err(|refusal| EngineError::Unavailable(refusal.message))?;
        let unit = format!("{ACME_PREFIX}{id}.service");
        let (root, environment) = (self.root("acme-client"), self.environment(&format!("acme-{id}")));
        let hosting = Hosting { machine: &self.machine, root: &root, environment: &environment };
        let user = (rustix::process::geteuid().as_raw(), rustix::process::getegid().as_raw());
        let arguments = client_arguments(spec, &unit, &hosting, user)?;
        let variables = environment_file(&spec.environment);
        let (made, file) = (root.clone(), environment.clone());
        let writing = blocking(move || {
            use std::os::unix::fs::PermissionsExt;
            private_directory(&made)?;
            std::fs::set_permissions(&made, std::fs::Permissions::from_mode(0o755))?;
            write_private(&file, variables.as_bytes())
        });
        writing.await.map_err(failed("the ACME client's files cannot be written"))?;
        let mut finished = Finished { systemctl: self.tools.systemctl.clone(), unit, environment, ended: false };
        let mut command = tokio::process::Command::new(&self.tools.systemd_run);
        command.args(&arguments).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
        let output = command.output().await;
        finished.ended = true;
        let output = output.map_err(|error| {
            EngineError::Unavailable(format!("{} cannot be run: {error}", self.tools.systemd_run.display()))
        })?;
        let mut said = output.stdout;
        said.extend(output.stderr);
        let skipped = said.len().saturating_sub(ACME_CLIENT_SAID_BYTES);
        let said = end_of(&String::from_utf8_lossy(&said[skipped..]));
        Ok(ClientEnd { code: output.status.code().map_or(-1, i64::from), said })
    }

    /// Everything of the proxies and the ACME client: their units and the template, and what they were given.
    pub async fn remove_everything(&self) -> Result<(), EngineError> {
        for (made, _) in self.made().await? {
            self.kill(&made.generation).await?;
        }
        self.clear_clients_of().await?;
        let (units, files) = (self.units.clone(), self.files.clone());
        let removing = blocking(move || {
            remove_file(&units.join(TEMPLATE))?;
            remove_tree(&files)
        });
        removing.await.map_err(failed("the proxies' files cannot be removed"))?;
        self.reload().await
    }

    /// Stops what an earlier run of the ACME client left, and the files it was given.
    async fn clear_clients_of(&self) -> Result<(), EngineError> {
        let found = listed(&self.tools, &format!("{ACME_PREFIX}*")).await?;
        let ours = shown(&self.tools, &found, &["Description"]).await?;
        for (unit, values) in &ours {
            let described = values.get("Description").is_some_and(|text| label(text, MACHINE_LABEL) == Some(&self.machine));
            if described {
                ignoring_absent(run(&self.tools.systemctl, &["stop", unit]).await)?;
            }
        }
        let directory = self.files.join("environment");
        let removing = blocking(move || {
            let entries = match std::fs::read_dir(&directory) {
                Ok(entries) => entries,
                Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
                Err(error) => return Err(error),
            };
            for entry in entries {
                let entry = entry?;
                if entry.file_name().to_str().is_some_and(|name| name.starts_with("acme-")) {
                    remove_file(&entry.path())?;
                }
            }
            Ok(())
        });
        removing.await.map_err(failed("the ACME client's files cannot be removed"))
    }
}

impl ProxyHost for SystemdProxy {
    fn load<'a>(&'a self, session: &'a Session, which: Upstream) -> Work<'a, Result<String, MaterialError>> {
        Box::pin(async move {
            let replaced = match which {
                Upstream::Proxy => &self.options.image,
                Upstream::AcmeClient => &self.options.acme_client_image,
            };
            match replaced {
                Some(program) => Ok(program.clone()),
                None => self.programs.load(session, which).await,
            }
        })
    }

    fn seen(&self) -> Done<'_, Vec<SeenProxy>> {
        Box::pin(self.proxies())
    }

    fn start<'a>(&'a self, spec: &'a ProxySpec, named: bool) -> Done<'a, ()> {
        Box::pin(self.start_proxy(spec, named))
    }

    fn said<'a>(&'a self, id: &'a str) -> Done<'a, String> {
        Box::pin(self.said_of(id))
    }

    fn retire<'a>(&'a self, id: &'a str) -> Done<'a, ()> {
        Box::pin(self.forget(id))
    }

    fn remove<'a>(&'a self, id: &'a str) -> Done<'a, ()> {
        Box::pin(self.kill(id))
    }

    fn name<'a>(&'a self, id: &'a str) -> Done<'a, ()> {
        Box::pin(async move {
            let (marker, id) = (self.named(), id.to_owned());
            blocking(move || write_private(&marker, id.as_bytes())).await.map_err(failed("the proxy's name cannot be kept"))
        })
    }

    fn run_client<'a>(&'a self, spec: &'a ClientSpec) -> Done<'a, ClientEnd> {
        Box::pin(self.run_acme_client(spec))
    }

    fn clear_clients(&self) -> Done<'_, ()> {
        Box::pin(self.clear_clients_of())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::machine::caddy::configuration::EdgeOptions;

    fn spec() -> ProxySpec {
        ProxySpec {
            generation: "a1b2c3d4e5f6".to_owned(),
            settings: "0123456789abcdef".to_owned(),
            program: "/var/lib/telo-agent/proxy/systemd/programs/abc/caddy".to_owned(),
            arguments: ["caddy", "run", "--resume", "--config", "/bootstrap.json"].map(str::to_owned).to_vec(),
            environment: vec![("CADDY_ADMIN".to_owned(), "unix//admin/admin.sock".to_owned())],
            user: 65_530,
            group: 0,
            given: vec![
                Given { from: "/var/lib/telo-agent/proxy/data".into(), at: "/data".to_owned(), writable: true },
                Given { from: "/var/lib/telo-agent/proxy/ca".into(), at: "/ca".to_owned(), writable: false },
            ],
            memory_mib: 256,
        }
    }

    fn hosting() -> Hosting<'static> {
        Hosting {
            machine: "m_1",
            root: Path::new("/var/lib/telo-agent/proxy/systemd/root/proxy"),
            environment: Path::new("/var/lib/telo-agent/proxy/systemd/environment/a1b2c3d4e5f6"),
        }
    }

    #[test]
    fn the_template_goes_on_by_itself_and_a_proxy_is_one_instance_of_it() {
        let template = template();
        for line in ["Restart=always", "StartLimitIntervalSec=0", "WantedBy=multi-user.target", "KillSignal=SIGTERM"] {
            assert!(template.lines().any(|found| found == line), "{line}");
        }
        assert!(!template.contains("ExecStart"));
        assert_eq!(edge_unit("a1b2c3d4e5f6"), "telo-edge@a1b2c3d4e5f6.service");
        assert_eq!(generation_of("telo-edge@a1b2c3d4e5f6.service"), Some("a1b2c3d4e5f6"));
        assert_eq!(generation_of("telo-app-x.service"), None);
    }

    #[test]
    fn a_proxys_drop_in_runs_it_as_its_user_with_the_one_capability_and_what_it_is_given() {
        let text = proxy_drop_in(&spec(), &hosting(), 60).unwrap();
        let has = |line: &str| text.lines().any(|found| found == line);
        for line in [
            "User=65530",
            "Group=0",
            "RootDirectory=/var/lib/telo-agent/proxy/systemd/root/proxy",
            "CapabilityBoundingSet=CAP_NET_BIND_SERVICE",
            "AmbientCapabilities=CAP_NET_BIND_SERVICE",
            "NoNewPrivileges=yes",
            "ProtectSystem=strict",
            "BindReadOnlyPaths=/var/lib/telo-agent/proxy/systemd/programs/abc/caddy:/caddy",
            "BindPaths=/var/lib/telo-agent/proxy/data:/data",
            "BindReadOnlyPaths=/var/lib/telo-agent/proxy/ca:/ca",
            "MemoryMax=256M",
            "TimeoutStopSec=60",
            "EnvironmentFile=/var/lib/telo-agent/proxy/systemd/environment/a1b2c3d4e5f6",
            "ExecStart=\"/caddy\" \"run\" \"--resume\" \"--config\" \"/bootstrap.json\"",
            "Description=deploy.telo.run/machine=m_1 deploy.telo.run/role=deploy-proxy \
             deploy.telo.run/generation=a1b2c3d4e5f6 deploy.telo.run/settings=0123456789abcdef",
        ] {
            assert!(has(line), "{line} in\n{text}");
        }
        // On the machine's own network, and holding no value.
        assert!(!text.contains("NetworkNamespacePath") && !text.contains("PrivateNetwork") && !text.contains("CADDY_ADMIN"));
        let made = made_of(&text).unwrap();
        assert_eq!(made, Made { machine: "m_1".into(), generation: "a1b2c3d4e5f6".into(), settings: "0123456789abcdef".into() });
    }

    #[test]
    fn what_no_unit_can_name_is_refused_and_a_dollar_is_not_expanded() {
        let mut spec = spec();
        spec.given.push(Given { from: "/srv/with space".into(), at: "/x".to_owned(), writable: false });
        assert!(proxy_drop_in(&spec, &hosting(), 60).unwrap_err().why().contains("which no unit can name"));
        assert_eq!(argument("a$b"), "\"a$$b\"");
    }

    #[test]
    fn the_acme_client_is_a_transient_unit_with_no_capability_and_its_values_in_a_file() {
        let spec = ClientSpec {
            program: "/var/lib/telo-agent/proxy/systemd/programs/def/lego".to_owned(),
            arguments: vec!["run".to_owned(), "--domains".to_owned(), "*.apps.example.com".to_owned()],
            environment: vec![("CF_DNS_API_TOKEN".to_owned(), "secret".to_owned())],
            given: vec![Given { from: "/var/lib/telo-agent/proxy/acme-client".into(), at: "/acme".to_owned(), writable: true }],
        };
        let hosting = Hosting {
            machine: "m_1",
            root: Path::new("/var/lib/telo-agent/proxy/systemd/root/acme-client"),
            environment: Path::new("/var/lib/telo-agent/proxy/systemd/environment/acme-x"),
        };
        let arguments = client_arguments(&spec, "telo-acme-x.service", &hosting, (0, 0)).unwrap();
        assert_eq!(arguments[..5], ["--unit=telo-acme-x.service", "--wait", "--pipe", "--collect", "--quiet"]);
        let property = |wanted: &str| arguments.iter().any(|argument| argument == &format!("--property={wanted}"));
        for wanted in [
            "User=0",
            "CapabilityBoundingSet=",
            "AmbientCapabilities=",
            "BindPaths=/var/lib/telo-agent/proxy/acme-client:/acme",
            "BindReadOnlyPaths=/var/lib/telo-agent/proxy/systemd/programs/def/lego:/lego",
            "EnvironmentFile=/var/lib/telo-agent/proxy/systemd/environment/acme-x",
            "MemoryMax=256M",
            "CPUQuota=100%",
        ] {
            assert!(property(wanted), "{wanted} in {arguments:#?}");
        }
        let command = &arguments[arguments.iter().position(|argument| argument == "--").unwrap() + 1..];
        assert_eq!(command, ["/lego", "run", "--domains", "*.apps.example.com"]);
        assert!(!arguments.iter().any(|argument| argument.contains("secret")));
    }

    const REQUIRED: &str = "TELO_REQUIRE_SYSTEMD_TESTS";

    fn answer_of(port: u16) -> Option<String> {
        use std::io::{Read, Write};
        let mut stream = std::net::TcpStream::connect(("127.0.0.1", port)).ok()?;
        stream.set_read_timeout(Some(std::time::Duration::from_secs(2))).ok()?;
        stream.write_all(b"GET / HTTP/1.0\r\n\r\n").ok()?;
        let mut said = String::new();
        stream.read_to_string(&mut said).ok()?;
        Some(said)
    }

    async fn answers(port: u16) -> bool {
        for _ in 0..100 {
            if answer_of(port).is_some_and(|said| said.ends_with("routed")) {
                return true;
            }
            tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        }
        false
    }

    /// The proxy on this machine's systemd, as root and with a Caddy of its own (`TELO_TEST_CADDY`, else the
    /// one `install.sh` leaves): a request is routed through it as its user with one capability, the next
    /// generation runs beside it and takes the name, the one before is retired, and nothing is left after.
    #[test]
    fn a_proxy_unit_routes_a_request_runs_beside_its_successor_and_leaves_nothing() {
        if std::env::var(REQUIRED).as_deref() != Ok("1") {
            eprintln!("skipped: {REQUIRED}=1 runs the tests that start units of this machine's systemd, as root");
            return;
        }
        let caddy = std::env::var("TELO_TEST_CADDY").unwrap_or_else(|_| "/usr/local/lib/telo-agent/caddy".to_owned());
        assert!(Path::new(&caddy).is_file(), "{caddy} is not there: TELO_TEST_CADDY names a Caddy");
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        runtime.block_on(tokio::task::LocalSet::new().run_until(async {
            let state = tempfile::tempdir_in("/var/tmp").unwrap();
            let configurations = state.path().join("configurations");
            std::fs::create_dir(&configurations).unwrap();
            let tools = Tools::find();
            let found = super::super::probe::look(&tools, &crate::driver::Replaced::default()).await;
            found.judged().unwrap();
            let machine = format!("test{}", random_hex::<4>().unwrap());
            let architecture = super::super::probe::architecture(&found.machine).unwrap();
            let proxy = SystemdProxy::new(&machine, state.path(), tools.clone(), architecture, EdgeOptions::default());
            let (first, second) = (random_hex::<6>().unwrap(), random_hex::<6>().unwrap());
            let (ports, mut specs) = ([18_480u16, 18_481], Vec::new());
            for (generation, port) in [&first, &second].into_iter().zip(ports) {
                let configuration = serde_json::json!({
                    "admin": { "disabled": true },
                    "apps": { "http": { "servers": { "s": {
                        "listen": [format!("127.0.0.1:{port}")],
                        "automatic_https": { "disable": true },
                        "routes": [{ "handle": [{ "handler": "static_response", "body": "routed" }] }],
                    } } } },
                });
                std::fs::write(configurations.join(format!("{generation}.json")), configuration.to_string()).unwrap();
                specs.push(ProxySpec {
                    generation: generation.clone(),
                    settings: "t".to_owned(),
                    program: caddy.clone(),
                    arguments: ["caddy", "run", "--config", &format!("/c/{generation}.json")].map(str::to_owned).to_vec(),
                    environment: Vec::new(),
                    user: 65_530,
                    group: 0,
                    given: vec![Given { from: configurations.clone(), at: "/c".to_owned(), writable: false }],
                    memory_mib: 256,
                });
            }
            std::fs::set_permissions(&configurations, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
            proxy.start(&specs[0], true).await.unwrap();
            assert!(answers(ports[0]).await, "{}", proxy.said(&first).await.unwrap());
            // Its user and its one capability.
            let unit = edge_unit(&first);
            let pid = run(&tools.systemctl, &["show", "--property=MainPID", "--value", &unit]).await.unwrap();
            let status = std::fs::read_to_string(format!("/proc/{}/status", pid.trim())).unwrap();
            let field = |name: &str| status.lines().find_map(|line| line.strip_prefix(name)).unwrap().trim().to_owned();
            assert!(field("Uid:").starts_with("65530"), "{status}");
            assert_eq!(field("CapEff:"), "0000000000000400");
            // Beside it, the next.
            proxy.start(&specs[1], false).await.unwrap();
            assert!(answers(ports[1]).await, "{}", proxy.said(&second).await.unwrap());
            let seen = proxy.seen().await.unwrap();
            assert_eq!(seen.iter().filter(|one| one.running).count(), 2, "{seen:?}");
            assert!(seen.iter().find(|one| one.id == first).unwrap().named);
            proxy.name(&second).await.unwrap();
            let seen = proxy.seen().await.unwrap();
            assert!(seen.iter().find(|one| one.id == second).unwrap().named);
            assert!(!seen.iter().find(|one| one.id == first).unwrap().named);
            proxy.retire(&first).await.unwrap();
            assert!(answer_of(ports[0]).is_none());
            assert!(answers(ports[1]).await);
            assert_eq!(proxy.seen().await.unwrap().len(), 1);
            assert!(!proxy.drop_in_directory(&first).exists());
            proxy.remove_everything().await.unwrap();
            assert!(proxy.seen().await.unwrap().is_empty());
            assert!(answer_of(ports[1]).is_none());
            assert!(!proxy.units.join(TEMPLATE).exists() && !proxy.drop_in_directory(&second).exists());
        }));
    }
}
