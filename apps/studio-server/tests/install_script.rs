//! `install/studio.sh` against a release server of its own, a root of its own (`--state-dir`) and a fake `uname` and
//! `ldd`: the machines it refuses, the build it picks, what it verifies, and that a second run downloads only a newer
//! release. POSIX `sh`: Unix's.

#![cfg(unix)]

use std::collections::HashMap;
use std::fs;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};
use std::sync::{Arc, Mutex};

use aws_lc_rs::digest;

fn sha256(bytes: &[u8]) -> String {
    digest::digest(&digest::SHA256, bytes).as_ref().iter().map(|byte| format!("{byte:02x}")).collect()
}

/// A release's files over HTTP, and the paths asked of it.
struct Release {
    url: String,
    asked: Arc<Mutex<Vec<String>>>,
}

impl Release {
    fn serve(files: HashMap<String, Vec<u8>>) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let asked = Arc::new(Mutex::new(Vec::new()));
        let log = asked.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let mut stream = stream.unwrap();
                let mut request = [0u8; 4096];
                let read = stream.read(&mut request).unwrap_or(0);
                let path = String::from_utf8_lossy(&request[..read]).split_whitespace().nth(1).unwrap_or("").to_owned();
                log.lock().unwrap().push(path.clone());
                let (status, body) = match files.get(path.trim_start_matches('/')) {
                    Some(body) => ("200 OK", body.clone()),
                    None => ("404 Not Found", Vec::new()),
                };
                let head = format!("HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len());
                let _ = stream.write_all(head.as_bytes());
                let _ = stream.write_all(&body);
            }
        });
        Self { url, asked }
    }

    fn downloads(&self) -> usize {
        self.asked.lock().unwrap().iter().filter(|path| path.contains("telo-studio-server-")).count()
    }
}

/// The executable of `version`: it answers `version` and otherwise says how it was started.
fn program(version: &str) -> Vec<u8> {
    format!("#!/bin/sh\nif [ \"$1\" = version ]; then echo {version}; exit 0; fi\necho \"started $*\"\n").into_bytes()
}

/// A release of `version` for `asset`, its `checksums.txt` listing `listed` bytes under the asset's name.
fn release_of(asset: &str, bytes: &[u8], listed: &[u8]) -> Release {
    let checksums = format!("{}  {asset}\n", sha256(listed)).into_bytes();
    Release::serve(HashMap::from([(asset.to_owned(), bytes.to_vec()), ("checksums.txt".to_owned(), checksums)]))
}

struct Machine {
    directory: tempfile::TempDir,
}

impl Machine {
    /// A machine whose `uname` answers `system` and `machine`, and whose `ldd` is glibc's.
    fn new(system: &str, machine: &str) -> Self {
        Self::with_ldd(system, machine, "ldd (GNU libc) 2.36")
    }

    /// The same, with `ldd --version` saying `ldd`.
    fn with_ldd(system: &str, machine: &str, ldd: &str) -> Self {
        let directory = tempfile::tempdir().unwrap();
        let tools = directory.path().join("tools");
        fs::create_dir_all(&tools).unwrap();
        fs::create_dir_all(directory.path().join("home")).unwrap();
        let uname = format!("#!/bin/sh\nif [ \"$1\" = -s ]; then echo {system}; else echo {machine}; fi\n");
        for (name, body) in [("uname", uname.as_str()), ("ldd", format!("#!/bin/sh\necho '{ldd}'\n").as_str())] {
            fs::write(tools.join(name), body).unwrap();
            fs::set_permissions(tools.join(name), fs::Permissions::from_mode(0o755)).unwrap();
        }
        Self { directory }
    }

    fn root(&self) -> PathBuf {
        self.directory.path().join("root")
    }

    fn script(&self, version: &str, url: &str) -> PathBuf {
        let template = fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("install/studio.sh")).unwrap();
        let script = self.directory.path().join(format!("studio-{version}.sh"));
        fs::write(&script, template.replace("@TELO_STUDIO_SERVER_VERSION@", version).replace("@TELO_STUDIO_SERVER_RELEASE_URL@", url)).unwrap();
        script
    }

    /// The script as the release renders it, run with `--state-dir <root>` and then `arguments`.
    fn run(&self, version: &str, url: &str, arguments: &[&str]) -> Output {
        let root = self.root();
        let mut all = vec!["--state-dir", root.to_str().unwrap()];
        all.extend_from_slice(arguments);
        self.run_with(version, url, &all)
    }

    /// The script run with `arguments` alone, in a home of its own.
    fn run_with(&self, version: &str, url: &str, arguments: &[&str]) -> Output {
        let path = format!("{}:{}", self.directory.path().join("tools").display(), std::env::var("PATH").unwrap());
        Command::new("sh")
            .arg(self.script(version, url))
            .args(arguments)
            .env("PATH", path)
            .env("HOME", self.directory.path().join("home"))
            .env_remove("XDG_DATA_HOME")
            .output()
            .unwrap()
    }
}

fn said(output: &Output) -> (String, String) {
    (String::from_utf8_lossy(&output.stdout).into_owned(), String::from_utf8_lossy(&output.stderr).into_owned())
}

#[test]
fn a_machine_with_no_build_is_refused_and_nothing_is_written() {
    let machine = Machine::new("FreeBSD", "amd64");
    let output = machine.run("0.144.0", "http://127.0.0.1:9", &[]);
    let (out, error) = said(&output);
    assert_eq!(output.status.code(), Some(1));
    assert_eq!(out, "");
    assert_eq!(
        error,
        "studio.sh: no telo-studio-server for freebsd-amd64. Builds exist for linux, darwin and windows on amd64 and arm64.\n"
    );
    assert!(!machine.root().exists());

    let machine = Machine::new("Linux", "armv7l");
    assert!(said(&machine.run("0.144.0", "http://127.0.0.1:9", &[])).1.contains("no telo-studio-server for linux-armv7l."));
}

#[test]
fn it_installs_the_verified_executable_and_starts_it_with_the_arguments() {
    let machine = Machine::new("Darwin", "arm64");
    let asset = "telo-studio-server-0.144.0-darwin-arm64";
    let bytes = program("0.144.0");
    let release = release_of(asset, &bytes, &bytes);
    let output = machine.run("0.144.0", &release.url, &["--no-open"]);
    let (out, error) = said(&output);
    assert_eq!(output.status.code(), Some(0), "{error}");
    assert_eq!(
        out,
        format!(
            "Downloading telo-studio-server 0.144.0 (darwin-arm64)… verified against checksums.txt\nInstalled in {}\nstarted --state-dir {} --no-open\n",
            machine.root().display(),
            machine.root().display()
        )
    );
    let installed = machine.root().join("bin/telo-studio-server");
    assert_eq!(fs::read(&installed).unwrap(), bytes);
    assert_eq!(fs::metadata(&installed).unwrap().permissions().mode() & 0o111, 0o111);
    let mut written: Vec<_> = fs::read_dir(machine.root().join("bin")).unwrap().map(|entry| entry.unwrap().file_name()).collect();
    written.sort();
    assert_eq!(written, ["telo-studio-server"]);
}

#[test]
fn a_download_that_does_not_match_checksums_txt_installs_nothing() {
    let machine = Machine::new("Linux", "x86_64");
    let asset = "telo-studio-server-0.144.0-linux-amd64-gnu";
    let release = release_of(asset, &program("0.144.0"), b"some other bytes");
    let output = machine.run("0.144.0", &release.url, &[]);
    let (_, error) = said(&output);
    assert_eq!(output.status.code(), Some(1));
    assert!(
        error.ends_with("studio.sh: telo-studio-server-0.144.0-linux-amd64-gnu does not match checksums.txt; nothing was installed.\n"),
        "{error}"
    );
    assert_eq!(fs::read_dir(machine.root().join("bin")).unwrap().count(), 0);
}

#[test]
fn a_second_run_downloads_only_a_newer_release() {
    let machine = Machine::new("Linux", "aarch64");
    let old = program("0.144.0");
    let first = release_of("telo-studio-server-0.144.0-linux-arm64-gnu", &old, &old);
    assert_eq!(machine.run("0.144.0", &first.url, &[]).status.code(), Some(0));
    assert_eq!(first.downloads(), 1);

    // The same release again, and an older one: the installed executable is kept and started.
    for version in ["0.144.0", "0.143.9"] {
        let output = machine.run(version, &first.url, &["--no-open"]);
        let (out, error) = said(&output);
        assert_eq!(output.status.code(), Some(0), "{error}");
        assert_eq!(out, format!("started --state-dir {} --no-open\n", machine.root().display()));
    }
    assert_eq!(first.downloads(), 1);

    let new = program("0.145.0");
    let second = release_of("telo-studio-server-0.145.0-linux-arm64-gnu", &new, &new);
    let output = machine.run("0.145.0", &second.url, &[]);
    assert_eq!(output.status.code(), Some(0), "{}", said(&output).1);
    assert_eq!(second.downloads(), 1);
    assert_eq!(fs::read(machine.root().join("bin/telo-studio-server")).unwrap(), new);
}

#[test]
fn a_linux_system_gets_the_build_of_its_libc() {
    let bytes = program("0.144.0");
    for (ldd, asset) in [
        ("musl libc (x86_64)", "telo-studio-server-0.144.0-linux-amd64-musl"),
        ("ldd (Debian GLIBC 2.36-9) 2.36", "telo-studio-server-0.144.0-linux-amd64-gnu"),
    ] {
        let machine = Machine::with_ldd("Linux", "x86_64", ldd);
        let release = release_of(asset, &bytes, &bytes);
        let output = machine.run("0.144.0", &release.url, &[]);
        assert_eq!(output.status.code(), Some(0), "{}", said(&output).1);
        let suffix = asset.rsplit('-').next().unwrap();
        assert!(said(&output).0.starts_with(&format!("Downloading telo-studio-server 0.144.0 (linux-amd64-{suffix})")));
    }
}

#[test]
fn state_dir_is_the_root_in_either_spelling_and_nothing_is_written_outside_it() {
    let machine = Machine::new("Darwin", "arm64");
    let bytes = program("0.144.0");
    let release = release_of("telo-studio-server-0.144.0-darwin-arm64", &bytes, &bytes);
    let spelled = format!("--state-dir={}", machine.root().display());
    let output = machine.run_with("0.144.0", &release.url, &[&spelled, "--no-open"]);
    assert_eq!(output.status.code(), Some(0), "{}", said(&output).1);
    assert_eq!(said(&output).0.lines().last(), Some(format!("started {spelled} --no-open").as_str()));
    assert!(machine.root().join("bin/telo-studio-server").exists());
    assert_eq!(fs::read_dir(machine.directory.path().join("home")).unwrap().count(), 0);
}

#[test]
fn a_missing_root_names_state_dir_and_installs_nothing() {
    let machine = Machine::new("Linux", "x86_64");
    let output = machine.run_with("0.144.0", "http://127.0.0.1:9", &["--state-dir"]);
    assert_eq!(output.status.code(), Some(1));
    assert_eq!(said(&output).1, "studio.sh: --state-dir needs a directory; nothing was installed.\n");

    let path = format!("{}:{}", machine.directory.path().join("tools").display(), std::env::var("PATH").unwrap());
    let output = Command::new("sh")
        .arg(machine.script("0.144.0", "http://127.0.0.1:9"))
        .env("PATH", path)
        .env_remove("HOME")
        .env_remove("XDG_DATA_HOME")
        .output()
        .unwrap();
    assert_eq!(said(&output).1, "studio.sh: HOME is not set; pass --state-dir <directory> to install in.\n");
}

#[test]
fn a_copy_that_is_still_a_template_is_refused() {
    let machine = Machine::new("Linux", "x86_64");
    let script = machine.directory.path().join("template.sh");
    fs::copy(Path::new(env!("CARGO_MANIFEST_DIR")).join("install/studio.sh"), &script).unwrap();
    let output = Command::new("sh").arg(&script).output().unwrap();
    assert_eq!(said(&output).1, "studio.sh: this copy is a template; run the one at https://telo.sh/studio.sh\n");
}
