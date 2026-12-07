//! What a machine has for the systemd driver, and the one judgement of it that `enroll` lists and
//! `telo deploy targets test` checks. No Node twin.

use std::path::{Path, PathBuf};

use telo_agent_protocol::{CheckResult, CheckStatus};

use super::commands::{output_of, Tools};
use crate::driver::Replaced;
use crate::drivers::Place;
use crate::files::blocking;
use crate::machine::netfilter::{Attributes, Connection, GET_CHAIN};

/// The least systemd this driver runs on: `LogNamespace=` with `NetworkNamespacePath=` and the
/// `--stderr-priority` of `systemd-cat` as 252 has them.
pub const LEAST_SYSTEMD: u32 = 252;

/// What was found.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Found {
    /// Its version, where `systemctl` answers and systemd runs as the machine's init.
    pub systemd: Option<u32>,
    pub cgroup2: bool,
    /// Why nf_tables cannot be asked, where it cannot.
    pub nf_tables: Result<(), String>,
    /// `glibc 2.36`, where the C library is glibc.
    pub glibc: Option<String>,
    pub musl: bool,
    /// `uname -m`.
    pub machine: String,
    pub iproute2: bool,
    pub root: bool,
    pub place: Place,
}

/// `amd64` or `arm64`, as releases name them.
pub fn architecture(machine: &str) -> Option<&'static str> {
    match machine {
        "x86_64" | "amd64" => Some("amd64"),
        "aarch64" | "arm64" => Some("arm64"),
        _ => None,
    }
}

/// The version `systemctl --version` says first: `systemd 255 (255.4-1ubuntu8)`.
pub fn systemd_version(said: &str) -> Option<u32> {
    let first = said.lines().next()?;
    first.strip_prefix("systemd ")?.split_whitespace().next()?.parse().ok()
}

impl Found {
    /// What the machine lacks, each as a sentence's end; none where it has it all.
    pub fn lacks(&self) -> Vec<String> {
        let mut lacks = Vec::new();
        if self.place.container {
            lacks.push("running in a container, where only docker is usable".to_owned());
        }
        match self.systemd {
            None => lacks.push("systemd is not the machine's init".to_owned()),
            Some(version) if version < LEAST_SYSTEMD => {
                lacks.push(format!("systemd {version} runs here, and {LEAST_SYSTEMD} is the least that is needed"))
            }
            Some(_) => {}
        }
        if !self.cgroup2 {
            lacks.push("the machine has no cgroup v2".to_owned());
        }
        if self.musl {
            lacks.push("the machine's C library is musl, and telo's native release needs glibc".to_owned());
        } else if self.glibc.is_none() {
            lacks.push("the machine's C library is not glibc".to_owned());
        }
        if architecture(&self.machine).is_none() {
            lacks.push(format!("the machine is {}, and only amd64 and arm64 are run", self.machine));
        }
        if !self.iproute2 {
            lacks.push("there is no `ip` (iproute2)".to_owned());
        }
        if let Err(why) = &self.nf_tables {
            lacks.push(format!("nf_tables cannot be asked: {why}"));
        }
        if !self.root {
            lacks.push("the agent does not run as root".to_owned());
        }
        lacks
    }

    /// The line `enroll` shows: what was found where it is usable, the first thing lacking where not.
    pub fn judged(&self) -> Result<String, String> {
        match self.lacks().into_iter().next() {
            Some(lacking) => Err(lacking),
            None => Ok(format!(
                "systemd {}, cgroup v2, nf_tables, {}",
                self.systemd.unwrap_or_default(),
                self.glibc.as_deref().unwrap_or_default()
            )),
        }
    }

    /// Each requirement as a check of the target.
    pub fn checks(&self) -> Vec<CheckResult> {
        let result = |code: &str, lacking: Option<String>, has: &str| CheckResult {
            code: code.to_owned(),
            status: if lacking.is_some() { CheckStatus::Fail } else { CheckStatus::Pass },
            message: lacking.unwrap_or_else(|| has.to_owned()),
        };
        let sentence = |text: String| {
            let mut characters = text.chars();
            let first = characters.next().map(|first| first.to_uppercase().collect::<String>()).unwrap_or_default();
            format!("{first}{}.", characters.as_str())
        };
        let systemd = match self.systemd {
            Some(version) if version >= LEAST_SYSTEMD => None,
            Some(version) => Some(format!("systemd {version} runs here, and {LEAST_SYSTEMD} is the least that is needed")),
            None => Some("systemd is not the machine's init".to_owned()),
        };
        let libc = match (self.musl, &self.glibc) {
            (false, Some(_)) => None,
            (true, _) => Some("the machine's C library is musl, and telo's native release needs glibc".to_owned()),
            (false, None) => Some("the machine's C library is not glibc".to_owned()),
        };
        let architecture = architecture(&self.machine)
            .is_none()
            .then(|| format!("the machine is {}, and only amd64 and arm64 are run", self.machine));
        vec![
            result("systemd_version", systemd.map(sentence), "systemd is new enough."),
            result("systemd_cgroups", (!self.cgroup2).then(|| "The machine has no cgroup v2.".to_owned()), "The machine has cgroup v2."),
            result("systemd_libc", libc.map(sentence), "The machine's C library is glibc."),
            result("systemd_architecture", architecture.map(sentence), "The machine is amd64 or arm64."),
            result("systemd_iproute2", (!self.iproute2).then(|| "There is no `ip` (iproute2).".to_owned()), "`ip` is there."),
            result(
                "systemd_nf_tables",
                self.nf_tables.as_ref().err().map(|why| format!("nf_tables cannot be asked: {why}.")),
                "nf_tables answers.",
            ),
            result("systemd_root", (!self.root).then(|| "The agent does not run as root.".to_owned()), "The agent runs as root."),
            result(
                "systemd_place",
                self.place.container.then(|| "The agent runs in a container, where only docker is usable.".to_owned()),
                "The agent runs on the machine itself.",
            ),
        ]
    }
}

/// Looks at the machine: what systemd, cgroups, C library, `ip` and nf_tables it has.
pub async fn look(tools: &Tools, replaced: &Replaced) -> Found {
    let booted = Path::new("/run/systemd/system").is_dir();
    let said = output_of(&tools.systemctl, &["--version".to_owned()]).await.ok();
    let systemd = said.as_deref().and_then(systemd_version).filter(|_| booted);
    let glibc = output_of(Path::new("getconf"), &["GNU_LIBC_VERSION".to_owned()]).await.ok();
    let glibc = glibc.map(|said| said.trim().to_owned()).filter(|said| said.starts_with("glibc "));
    let musl = blocking(|| Ok(musl_loader())).await.unwrap_or(false);
    let nf_tables = blocking(|| Ok(nf_tables())).await.unwrap_or_else(|error| Err(error.to_string()));
    Found {
        systemd,
        cgroup2: Path::new("/sys/fs/cgroup/cgroup.controllers").is_file(),
        nf_tables,
        glibc,
        musl,
        machine: rustix::system::uname().machine().to_string_lossy().into_owned(),
        iproute2: tools.ip.is_some(),
        root: rustix::process::geteuid().is_root(),
        place: replaced.place.unwrap_or_else(Place::detect),
    }
}

/// Whether the machine's programs are loaded by musl's loader.
fn musl_loader() -> bool {
    let named = |directory: &str| {
        std::fs::read_dir(directory).into_iter().flatten().flatten().any(|entry| {
            entry.file_name().to_string_lossy().starts_with("ld-musl-")
        })
    };
    named("/lib") && !Path::new("/lib64/ld-linux-x86-64.so.2").exists() && !Path::new("/lib/ld-linux-aarch64.so.1").exists()
}

/// Whether the kernel's nf_tables answers this program.
fn nf_tables() -> Result<(), String> {
    let mut connection = Connection::open().map_err(|error| error.to_string())?;
    let named = Attributes::default().text(1, crate::machine::nf_table::TABLE);
    connection.dump(GET_CHAIN, &named).map(drop).map_err(|error| error.to_string())
}

/// Where a program is on the machine's usual path.
pub fn located(name: &str) -> Option<PathBuf> {
    ["/usr/local/sbin", "/usr/local/bin", "/usr/sbin", "/usr/bin", "/sbin", "/bin"]
        .iter()
        .map(|directory| Path::new(directory).join(name))
        .find(|path| path.is_file())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn usable() -> Found {
        Found {
            systemd: Some(255),
            cgroup2: true,
            nf_tables: Ok(()),
            glibc: Some("glibc 2.39".to_owned()),
            musl: false,
            machine: "x86_64".to_owned(),
            iproute2: true,
            root: true,
            place: Place::default(),
        }
    }

    #[test]
    fn a_machine_is_usable_with_all_of_it_and_otherwise_says_what_it_lacks_first() {
        assert_eq!(usable().judged().unwrap(), "systemd 255, cgroup v2, nf_tables, glibc 2.39");
        assert!(usable().checks().iter().all(|check| check.status == CheckStatus::Pass));
        let lacking = [
            (Found { systemd: Some(249), ..usable() }, "systemd 249 runs here, and 252 is the least that is needed"),
            (Found { systemd: None, ..usable() }, "systemd is not the machine's init"),
            (Found { cgroup2: false, ..usable() }, "the machine has no cgroup v2"),
            (Found { glibc: None, musl: true, ..usable() }, "the machine's C library is musl, and telo's native release needs glibc"),
            (Found { machine: "riscv64".to_owned(), ..usable() }, "the machine is riscv64, and only amd64 and arm64 are run"),
            (Found { iproute2: false, ..usable() }, "there is no `ip` (iproute2)"),
            (Found { nf_tables: Err("Operation not permitted".to_owned()), ..usable() }, "nf_tables cannot be asked: Operation not permitted"),
            (Found { root: false, ..usable() }, "the agent does not run as root"),
            (Found { place: Place { container: true, pod: false }, ..usable() }, "running in a container, where only docker is usable"),
        ];
        for (found, why) in lacking {
            assert_eq!(found.judged().unwrap_err(), why);
            assert_eq!(found.checks().iter().filter(|check| check.status == CheckStatus::Fail).count(), 1, "{why}");
        }
        assert_eq!(systemd_version("systemd 252 (252.31-1~deb12u1)\n+PAM +AUDIT"), Some(252));
        assert_eq!(architecture("aarch64"), Some("arm64"));
    }
}
