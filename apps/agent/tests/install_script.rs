//! `install/install.sh` over a root directory of its own and a fake `systemctl`: what it refuses, where it
//! sends a machine that cannot run the native agent, and what `--uninstall --purge` removes. POSIX `sh`: Unix's.

#![cfg(unix)]

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};

struct Machine {
    root: tempfile::TempDir,
    tools: PathBuf,
}

impl Machine {
    fn new() -> Self {
        let root = tempfile::tempdir().unwrap();
        let tools = root.path().join("tools");
        fs::create_dir_all(&tools).unwrap();
        // Three app units, one session unit and one router unit are loaded; nothing else is.
        let systemctl = "#!/bin/sh\nloaded=\"$(dirname \"$0\")/loaded\"\nif [ \"$1\" = stop ]; then rm -f \"$loaded\"; fi\nif [ \"$1\" = list-units ] && [ -f \"$loaded\" ]; then\n  case \"$*\" in\n    *telo-app-*) printf 'telo-app-a.service\\ntelo-app-b.service\\ntelo-app-c.service\\n' ;;\n    *telo-session-*) printf 'telo-session-x.service\\n' ;;\n    *telo-router-*) printf 'telo-router-ab12.service\\n' ;;\n  esac\nfi\nexit 0\n";
        fs::write(tools.join("systemctl"), systemctl).unwrap();
        fs::write(tools.join("loaded"), "").unwrap();
        fs::set_permissions(tools.join("systemctl"), fs::Permissions::from_mode(0o755)).unwrap();
        Self { root, tools }
    }

    fn at(&self, path: &str) -> PathBuf {
        self.root.path().join(path)
    }

    fn touch(&self, path: &str) {
        let file = self.at(path);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, "x").unwrap();
    }

    fn run(&self, arguments: &[&str]) -> Output {
        self.run_script(&Path::new(env!("CARGO_MANIFEST_DIR")).join("install/install.sh"), arguments)
    }

    /// The script as a control plane at `address` serves it.
    fn run_rendered(&self, address: &str, arguments: &[&str]) -> Output {
        let template = fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("install/install.sh")).unwrap();
        let rendered = template.replace("@TELO_CONTROL_PLANE_ADDRESS@", address).replace("@TELO_CONTROL_PLANE_CA@", "");
        let script = self.at("install.sh");
        fs::write(&script, rendered).unwrap();
        self.run_script(&script, arguments)
    }

    fn run_script(&self, script: &Path, arguments: &[&str]) -> Output {
        let path = format!("{}:{}", self.tools.display(), std::env::var("PATH").unwrap());
        Command::new("sh")
            .arg(script)
            .args(arguments)
            .env("PATH", path)
            .env("TELO_AGENT_INSTALL_ROOT", self.root.path().join("root"))
            .output()
            .unwrap()
    }
}

fn said(output: &Output) -> (String, String) {
    (String::from_utf8_lossy(&output.stdout).into_owned(), String::from_utf8_lossy(&output.stderr).into_owned())
}

#[test]
fn what_it_cannot_do_changes_nothing_and_says_so() {
    let machine = Machine::new();
    for (arguments, why) in [
        (&["--purge"][..], "--purge is for --uninstall"),
        (&["--trusted-proxies", "192.0.2.7/32"][..], "--trusted-proxies is for --behind-proxy"),
        (&["--behind-proxy=0.0.0.0:80"][..], "reached from other machines"),
        (&["--sideways"][..], "--sideways is no option"),
    ] {
        let output = machine.run(arguments);
        let (_, error) = said(&output);
        assert_eq!(output.status.code(), Some(1), "{arguments:?}");
        assert!(error.contains(why) && error.contains("Nothing was changed."), "{error}");
    }
}

#[test]
fn without_systemd_it_prints_the_line_of_the_container_agent() {
    let machine = Machine::new();
    let output = machine.run(&["--behind-proxy"]);
    let (_, error) = said(&output);
    assert_eq!(output.status.code(), Some(1));
    assert!(error.contains("systemd does not run here"), "{error}");
    assert!(error.contains("/agent/docker.sh -o docker.sh && echo '@TELO_DOCKER_SCRIPT_SHA256@  docker.sh' | sha256sum -c - && sudo sh docker.sh"), "{error}");
}

#[test]
fn uninstalling_with_purge_removes_what_it_lists() {
    let machine = Machine::new();
    for file in [
        "root/etc/systemd/system/telo-agent.service",
        "root/etc/systemd/system/telo-edge@.service",
        "root/var/lib/telo-agent/router/edge.sock",
        "root/var/lib/telo-agent/ledger",
        "root/etc/telo-agent/config.yaml",
    ] {
        machine.touch(file);
    }
    let output = machine.run(&["--uninstall", "--purge"]);
    let (out, error) = said(&output);
    assert_eq!(output.status.code(), Some(0), "{error}");
    assert_eq!(
        out,
        "Removed telo-agent.service, telo-edge@.service, 3 app units, 1 session unit, 1 router unit, \
         /var/lib/telo-agent and /etc/telo-agent.\n"
    );
    for gone in ["root/etc/systemd/system/telo-agent.service", "root/var/lib/telo-agent", "root/etc/telo-agent"] {
        assert!(!machine.at(gone).exists(), "{gone}");
    }
    // Again: nothing is left.
    assert_eq!(said(&machine.run(&["--uninstall"])).0, "Nothing of the agent is installed here.\n");
}

#[test]
fn a_machine_enrolled_with_another_control_plane_is_refused_naming_both() {
    let machine = Machine::new();
    fs::create_dir_all(machine.at("root/run/systemd/system")).unwrap();
    fs::create_dir_all(machine.at("root/var/lib/telo-agent")).unwrap();
    fs::write(
        machine.at("root/var/lib/telo-agent/identity.json"),
        "{\n  \"agentId\": \"agt_1\",\n  \"controlPlane\": \"https://old.example.com/\"\n}\n",
    )
    .unwrap();
    let output = machine.run_rendered("https://telo.apps.example.com", &[]);
    let (_, error) = said(&output);
    assert_eq!(output.status.code(), Some(1));
    assert!(error.contains("https://old.example.com") && error.contains("https://telo.apps.example.com"), "{error}");
    assert!(error.contains("Nothing was changed."), "{error}");
}
