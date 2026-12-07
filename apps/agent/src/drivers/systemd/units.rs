//! An instance as a transient unit: what it is started with, what it leaves of its end, and what tells it as
//! this agent's. Pure, but for nothing. No Node twin.

use std::path::{Path, PathBuf};

use telo_agent_protocol::ExitReason;

use crate::bounds::UNIT_TASKS;
use crate::machine::instances::{End, InstanceSpec};

/// What every instance unit is called after.
pub const APP_PREFIX: &str = "telo-app-";
/// The slice every workload's unit is in.
pub const SLICE: &str = "telo-apps.slice";
/// Where an instance finds the telo release it runs by.
pub const RUNTIME_AT: &str = "/runtime/telo";
/// What a unit's description is told by, as a container's labels are.
const MACHINE_LABEL: &str = "deploy.telo.run/machine";
const ENVIRONMENT_LABEL: &str = "deploy.telo.run/environment";
const INSTANCE_LABEL: &str = "deploy.telo.run/instance";

/// The host's directories an instance's root has, read-only: the programs and libraries telo's release is
/// linked against, and what names certificates, time zones and services. One that is not there is left out.
pub const FROM_HOST: [&str; 13] = [
    "/usr",
    "-/lib",
    "-/lib64",
    "-/lib32",
    "-/bin",
    "-/sbin",
    "-/etc/ssl",
    "-/etc/ca-certificates",
    "-/etc/pki",
    "-/etc/localtime",
    "-/etc/nsswitch.conf",
    "-/etc/services",
    "-/etc/protocols",
];

pub fn instance_unit(id: &str) -> String {
    format!("{APP_PREFIX}{id}.service")
}

/// The journal namespace of an environment's instances.
pub fn namespace(environment_id: &str) -> String {
    format!("{APP_PREFIX}{environment_id}")
}

/// What a unit of this agent's says of itself.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Labels {
    pub machine: String,
    pub environment: String,
    pub instance: String,
}

impl Labels {
    pub fn description(&self) -> String {
        format!(
            "{MACHINE_LABEL}={} {ENVIRONMENT_LABEL}={} {INSTANCE_LABEL}={}",
            self.machine, self.environment, self.instance
        )
    }

    pub fn of(description: &str) -> Option<Self> {
        let value = |label: &str| {
            description.split_whitespace().find_map(|word| word.strip_prefix(label)?.strip_prefix('=')).map(str::to_owned)
        };
        Some(Self { machine: value(MACHINE_LABEL)?, environment: value(ENVIRONMENT_LABEL)?, instance: value(INSTANCE_LABEL)? })
    }
}

/// Where an instance's files are, beside the instance's own state: `<state>/units/<id>`.
#[derive(Debug, Clone)]
pub struct UnitFiles(pub PathBuf);

impl UnitFiles {
    /// What its root is made of: nothing but the mount points systemd makes in it.
    pub fn root(&self) -> PathBuf {
        self.0.join("root")
    }

    /// Its variables, for root alone.
    pub fn environment(&self) -> PathBuf {
        self.0.join("environment")
    }

    pub fn resolver(&self) -> PathBuf {
        self.0.join("resolv.conf")
    }

    pub fn hosts(&self) -> PathBuf {
        self.0.join("hosts")
    }

    /// What it was started with.
    pub fn record(&self) -> PathBuf {
        self.0.join("unit.json")
    }

    /// There once it was started.
    pub fn started(&self) -> PathBuf {
        self.0.join("started")
    }

    /// How it ended, written as it does.
    pub fn ended(&self) -> PathBuf {
        self.0.join("ended")
    }

    /// What writes that.
    pub fn ending(&self) -> PathBuf {
        self.0.join("ended.sh")
    }
}

/// An instance's unit.
pub struct Unit<'a> {
    pub spec: &'a InstanceSpec,
    pub machine: &'a str,
    pub files: &'a UnitFiles,
    /// The runtime's executable on the machine.
    pub runtime: &'a Path,
    pub systemd_cat: &'a Path,
    pub shell: &'a Path,
    /// Its network namespace, made before.
    pub network: &'a Path,
}

fn path(path: &Path) -> String {
    path.display().to_string()
}

/// A word of a unit's command line, quoted.
pub fn word(text: &str) -> String {
    format!("\"{}\"", text.replace('\\', "\\\\").replace('"', "\\\"").replace('%', "%%"))
}

impl Unit<'_> {
    /// `systemd-run`'s arguments: the unit's properties, then its command.
    pub fn arguments(&self) -> Vec<String> {
        let spec = self.spec;
        let files = self.files;
        let labels = Labels {
            machine: self.machine.to_owned(),
            environment: spec.names.environment_id.clone(),
            instance: spec.id.clone(),
        };
        let mut properties = vec![
            format!("Description={}", labels.description()),
            format!("Slice={SLICE}"),
            format!("User={}", spec.user),
            format!("Group={}", spec.user),
            "PrivateUsers=yes".to_owned(),
            format!("NetworkNamespacePath={}", path(self.network)),
            format!("RootDirectory={}", path(&files.root())),
            "MountAPIVFS=yes".to_owned(),
            format!("BindReadOnlyPaths={}", FROM_HOST.join(" ")),
            format!("BindReadOnlyPaths={}:/etc/resolv.conf", path(&files.resolver())),
            format!("BindReadOnlyPaths={}:/etc/hosts", path(&files.hosts())),
            format!("BindReadOnlyPaths={}:{RUNTIME_AT}", path(self.runtime)),
            "TemporaryFileSystem=/tmp:mode=1777,nosuid,nodev".to_owned(),
            "WorkingDirectory=/tmp".to_owned(),
            "ProtectSystem=strict".to_owned(),
            "ProtectHome=yes".to_owned(),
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
            format!("LogNamespace={}", namespace(&spec.names.environment_id)),
            format!("EnvironmentFile={}", path(&files.environment())),
            "KillMode=control-group".to_owned(),
            "KillSignal=SIGTERM".to_owned(),
            format!("TimeoutStopSec={}", spec.stop_seconds),
            format!("ExecStopPost=+{} {}", word(&path(self.shell)), word(&path(&files.ending()))),
        ];
        for mount in &spec.mounts {
            let kind = if mount.writable { "BindPaths" } else { "BindReadOnlyPaths" };
            properties.push(format!("{kind}={}:{}", path(&mount.from), mount.at));
        }
        let mut arguments = vec![
            format!("--unit={}", instance_unit(&spec.id)),
            "--no-block".to_owned(),
            "--collect".to_owned(),
            "--quiet".to_owned(),
        ];
        arguments.extend(properties.into_iter().map(|property| format!("--property={property}")));
        arguments.push("--".to_owned());
        arguments.extend([
            path(self.systemd_cat),
            format!("--identifier={}", spec.id),
            "--priority=info".to_owned(),
            "--stderr-priority=err".to_owned(),
            "--level-prefix=false".to_owned(),
            RUNTIME_AT.to_owned(),
        ]);
        arguments.extend(spec.arguments.iter().cloned());
        arguments
    }
}

/// What writes how a unit ended, run by systemd as root once its processes are gone: the result systemd
/// gives, how its main process ended, and when.
pub fn ending_script(ended: &Path) -> String {
    let ended = ended.display().to_string().replace('\'', "'\\''");
    format!(
        "#!/bin/sh\nprintf '%s %s %s %s\\n' \"$SERVICE_RESULT\" \"$EXIT_CODE\" \"$EXIT_STATUS\" \"$(date +%s%3N)\" \
         > '{ended}.new' && mv '{ended}.new' '{ended}'\n"
    )
}

/// Its variables as `EnvironmentFile=` reads them, each value quoted whole.
pub fn environment_file(variables: &[(String, String)]) -> String {
    let mut text = String::new();
    for (name, value) in variables {
        let quoted = value.replace('\\', "\\\\").replace('"', "\\\"").replace('$', "\\$").replace('`', "\\`");
        text.push_str(&format!("{name}=\"{quoted}\"\n"));
    }
    text
}

/// How a unit ended, from what its ending wrote; `None` for what does not read.
pub fn end_of(written: &str) -> Option<End> {
    let mut words = written.split_whitespace();
    let (result, code, status, at) = (words.next()?, words.next()?, words.next()?, words.next()?);
    let at = at.parse().ok()?;
    let signal = matches!(code, "killed" | "dumped").then(|| signal_number(status)).flatten();
    let exit = match code {
        "exited" => status.parse::<i64>().ok(),
        _ => signal.map(|(number, _)| 128 + number),
    };
    let reason = match (result, code, status) {
        ("oom-kill", ..) => ExitReason::OutOfMemory,
        (_, "exited", "0") => ExitReason::Finished,
        (_, "killed", "KILL") => ExitReason::Killed,
        (_, "exited" | "killed" | "dumped", _) => ExitReason::Failed,
        _ => ExitReason::Unknown,
    };
    Some(End { at, code: exit, signal: signal.map(|(_, name)| name.to_owned()), reason })
}

fn signal_number(name: &str) -> Option<(i64, &'static str)> {
    const SIGNALS: [(&str, i64, &str); 15] = [
        ("HUP", 1, "SIGHUP"),
        ("INT", 2, "SIGINT"),
        ("QUIT", 3, "SIGQUIT"),
        ("ILL", 4, "SIGILL"),
        ("TRAP", 5, "SIGTRAP"),
        ("ABRT", 6, "SIGABRT"),
        ("BUS", 7, "SIGBUS"),
        ("FPE", 8, "SIGFPE"),
        ("KILL", 9, "SIGKILL"),
        ("USR1", 10, "SIGUSR1"),
        ("SEGV", 11, "SIGSEGV"),
        ("USR2", 12, "SIGUSR2"),
        ("PIPE", 13, "SIGPIPE"),
        ("ALRM", 14, "SIGALRM"),
        ("TERM", 15, "SIGTERM"),
    ];
    SIGNALS.iter().find(|(short, ..)| *short == name).map(|(_, number, long)| (*number, *long))
}

#[cfg(test)]
mod tests {
    use std::net::Ipv4Addr;

    use super::*;
    use crate::machine::instances::{Mount, Names};

    fn spec() -> InstanceSpec {
        InstanceSpec {
            id: "a1b2c3d4e5f6".to_owned(),
            deployment_id: "dep_1".to_owned(),
            names: Names {
                environment_id: "env_1".to_owned(),
                project: "shop".to_owned(),
                stage: "production".to_owned(),
                app: "shop".to_owned(),
                label: "shop-1".to_owned(),
            },
            runtime: "/var/lib/telo-agent/runtimes/abc/telo".to_owned(),
            arguments: vec!["run".to_owned(), "--no-input".to_owned(), "/telo/telo.yaml".to_owned()],
            environment: vec![("SHOP_KEY".to_owned(), "secret".to_owned())],
            mounts: vec![
                Mount { from: "/var/lib/telo-agent/closures/abc".into(), at: "/telo".to_owned(), writable: false },
                Mount { from: "/var/lib/telo-agent/volumes/vol_1".into(), at: "/state/data".to_owned(), writable: true },
            ],
            user: 1_879_048_200,
            address: Ipv4Addr::new(10, 214, 0, 2),
            memory_mib: 512,
            cpu_millicores: 1500,
            stop_seconds: 10,
        }
    }

    #[test]
    fn an_instance_unit_is_confined_has_its_own_user_network_and_journal_and_holds_no_value() {
        let spec = spec();
        let files = UnitFiles("/var/lib/telo-agent/units/a1b2c3d4e5f6".into());
        let unit = Unit {
            spec: &spec,
            machine: "m_1",
            files: &files,
            runtime: Path::new("/var/lib/telo-agent/runtimes/abc/telo"),
            systemd_cat: Path::new("/usr/bin/systemd-cat"),
            shell: Path::new("/bin/sh"),
            network: Path::new("/run/netns/telo-a1b2c3d4e5f6"),
        };
        let arguments = unit.arguments();
        let property = |wanted: &str| arguments.iter().any(|argument| argument == &format!("--property={wanted}"));
        assert_eq!(arguments[0], "--unit=telo-app-a1b2c3d4e5f6.service");
        for wanted in [
            "User=1879048200",
            "Group=1879048200",
            "PrivateUsers=yes",
            "NetworkNamespacePath=/run/netns/telo-a1b2c3d4e5f6",
            "ProtectSystem=strict",
            "NoNewPrivileges=yes",
            "CapabilityBoundingSet=",
            "AmbientCapabilities=",
            "SystemCallFilter=@system-service",
            "CPUQuota=150%",
            "MemoryMax=512M",
            "MemorySwapMax=0",
            "TasksMax=512",
            "LogNamespace=telo-app-env_1",
            "Slice=telo-apps.slice",
            "EnvironmentFile=/var/lib/telo-agent/units/a1b2c3d4e5f6/environment",
            "BindReadOnlyPaths=/var/lib/telo-agent/closures/abc:/telo",
            "BindPaths=/var/lib/telo-agent/volumes/vol_1:/state/data",
            "ExecStopPost=+\"/bin/sh\" \"/var/lib/telo-agent/units/a1b2c3d4e5f6/ended.sh\"",
            "Description=deploy.telo.run/machine=m_1 deploy.telo.run/environment=env_1 deploy.telo.run/instance=a1b2c3d4e5f6",
        ] {
            assert!(property(wanted), "{wanted} in {arguments:#?}");
        }
        let command = &arguments[arguments.iter().position(|argument| argument == "--").unwrap() + 1..];
        assert_eq!(
            command,
            [
                "/usr/bin/systemd-cat",
                "--identifier=a1b2c3d4e5f6",
                "--priority=info",
                "--stderr-priority=err",
                "--level-prefix=false",
                "/runtime/telo",
                "run",
                "--no-input",
                "/telo/telo.yaml"
            ]
        );
        assert!(!arguments.iter().any(|argument| argument.contains("secret")));
        let labels = Labels::of("deploy.telo.run/machine=m_1 deploy.telo.run/environment=env_1 deploy.telo.run/instance=x");
        assert_eq!(labels.map(|labels| labels.environment), Some("env_1".to_owned()));
    }

    #[test]
    fn values_are_written_whole_and_an_end_reads_as_the_engine_s_would() {
        let variables = [("A".to_owned(), "say \"$HOME\" `x` \\ and\nmore".to_owned())];
        assert_eq!(environment_file(&variables), "A=\"say \\\"\\$HOME\\\" \\`x\\` \\\\ and\nmore\"\n");
        let end = |text: &str| end_of(text).unwrap();
        assert_eq!(end("success exited 0 1700000000123").reason, ExitReason::Finished);
        assert_eq!(end("success exited 0 1700000000123").at, 1_700_000_000_123);
        let failed = end("exit-code exited 3 1");
        assert_eq!((failed.reason, failed.code), (ExitReason::Failed, Some(3)));
        let killed = end("signal killed KILL 1");
        assert_eq!((killed.reason, killed.code, killed.signal.as_deref()), (ExitReason::Killed, Some(137), Some("SIGKILL")));
        let stopped = end("success killed TERM 1");
        assert_eq!((stopped.code, stopped.signal.as_deref()), (Some(143), Some("SIGTERM")));
        assert_eq!(end("oom-kill killed KILL 1").reason, ExitReason::OutOfMemory);
        assert_eq!(end_of("success"), None);
    }
}
