//! The install and the host command, as `sh` runs them, over a root directory of the test's own and a
//! `docker` that records what it is asked and answers as an engine would. Nothing of the machine is touched.
#![cfg(unix)]

use std::collections::BTreeMap;
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

const VERSION: &str = telo_control_plane::VERSION;
const CONTROL_PLANE_IMAGE: &str =
    "docker.io/telorun/control-plane@sha256:1111111111111111111111111111111111111111111111111111111111111111";
const AGENT_IMAGE: &str =
    "docker.io/telorun/telo-agent@sha256:2222222222222222222222222222222222222222222222222222222222222222";

/// A `docker` that writes each call to `$FAKE_LOG`, lays a release down for `release fetch` and links it for
/// `release activate`, as the control plane's image does.
const FAKE_DOCKER: &str = r#"#!/bin/sh
printf '%s\n' "$*" >> "$FAKE_LOG"
case "$1" in
  version) printf '%s\n' "${FAKE_API:-1.45}" ;;
  ps)
    case "$*" in
      *telo-deploy-agent*) [ -z "${FAKE_LEGACY_EXISTS:-}" ] || echo 0123456789ab ;;
      *telo-agent*) [ -z "${FAKE_AGENT_EXISTS:-}" ] || echo 0123456789ab ;;
    esac
    ;;
  image) [ -z "${FAKE_IMAGES_ABSENT:-}" ] || exit 1 ;;
  load)
    [ "$2" != --input ] || cp "$3" "$FAKE_DIR/loaded"
    printf 'Loaded image: %s\n' "${FAKE_LOADED:-docker.io/telorun/telo-agent:0.1.0}"
    ;;
  pull | stop | rm) ;;
  inspect) ;;
  compose)
    shift
    while [ $# -gt 0 ]; do
      case "$1" in
        --project-name | --project-directory | -f) shift 2 ;;
        *) break ;;
      esac
    done
    case "$1" in
      exec)
        shift 3
        case "$*" in
          *sign-in*) echo 'telo auth login tsc_fake' ;;
          *'ca show'*) [ ! -f "$FAKE_DIR/ca" ] || cat "$FAKE_DIR/ca" ;;
          *'identity-provider set'*) cat > "$FAKE_DIR/secret" ;;
          *'labels reserve'*) cat > "$FAKE_DIR/labels" ;;
          *'targets teardown --list'*)
            [ -z "${FAKE_UNASKED:-}" ] || exit 1
            printf '%b' "${FAKE_OTHERS:-}"
            ;;
          *'targets teardown'*) printf 'eu-1: removed everything\neu-2: did not answer; on it run: the command\n' ;;
          *backup*) [ -z "${FAKE_BACKUP_FAILS:-}" ] || { echo 'the store is busy' >&2; exit 1; } ;;
          *'release import'*)
            cat > "$FAKE_DIR/imported"
            printf '%s\n' "${FAKE_IMPORTED:-release telo 0.150.0}"
            ;;
        esac
        ;;
      config) printf '%s\n%s\n' "$FAKE_CONTROL_PLANE_IMAGE" "$FAKE_AGENT_IMAGE" ;;
    esac
    ;;
  run)
    opt=''
    state=''
    for word in "$@"; do
      case "$word" in
        *:/opt/telo-control-plane) opt="${word%:/opt/telo-control-plane}" ;;
        *:/var/lib/telo-control-plane) state="${word%:/var/lib/telo-control-plane}" ;;
      esac
    done
    case "$*" in
      *'release fetch'*)
        version="${FAKE_FETCHED:-}"
        set -- "$@"
        while [ $# -gt 0 ]; do [ "$1" = --version ] && version="$2"; shift; done
        mkdir -p "$opt/releases/$version"
        printf 'name: telo-control-plane\n' > "$opt/releases/$version/compose.yaml"
        printf '#!/bin/sh\n' > "$opt/releases/$version/telo-control-plane"
        chmod 755 "$opt/releases/$version/telo-control-plane"
        printf 'notices\n' > "$opt/releases/$version/THIRD_PARTY_NOTICES"
        printf 'version %s\nimage %s\n' "$version" "$FAKE_CONTROL_PLANE_IMAGE"
        ;;
      *'uninstall --into'*)
        find "$opt" -mindepth 1 -delete
        case "$*" in *--purge*) [ -z "$state" ] || find "$state" -mindepth 1 -delete ;; esac
        ;;
      *'release activate'*)
        shift
        while [ "$1" != activate ]; do shift; done
        ln -sfn "releases/$2" "$opt/current"
        ;;
    esac
    ;;
  *) echo "the fake docker knows no $1" >&2; exit 3 ;;
esac
"#;

/// A `curl` that writes each call to `$FAKE_CURL_LOG` and answers as a control plane would: its authorities
/// from `$FAKE_DIR/authorities.pem`, the agent's image from `$FAKE_DIR/image.tar` with `$FAKE_IMAGE_STATUS`,
/// keeping the authority and the credential it was asked with.
const FAKE_CURL: &str = r#"#!/bin/sh
printf '%s\n' "$*" >> "$FAKE_CURL_LOG"
out='' cacert='' headers='' written='' url=''
while [ $# -gt 0 ]; do
  case "$1" in
    -o) out="$2"; shift 2 ;;
    --cacert) cacert="$2"; shift 2 ;;
    -H) headers="${2#@}"; shift 2 ;;
    -w) written="$2"; shift 2 ;;
    --max-filesize | --proto) shift 2 ;;
    -*) shift ;;
    *) url="$1"; shift ;;
  esac
done
case "$url" in
  */.well-known/telo-ca.pem) body="$FAKE_DIR/authorities.pem" status=200 ;;
  */agent/download/telo-agent-*-linux-*.tar)
    [ -z "$cacert" ] || cp "$cacert" "$FAKE_DIR/trusted.pem"
    [ -z "$headers" ] || cp "$headers" "$FAKE_DIR/authorization"
    body="$FAKE_DIR/image.tar" status="${FAKE_IMAGE_STATUS:-200}"
    ;;
  *) echo "the fake curl knows no $url" >&2; exit 6 ;;
esac
if [ -n "$out" ]; then cp "$body" "$out"; else cat "$body"; fi
[ -z "$written" ] || printf '%s' "$status"
"#;

struct Machine {
    directory: tempfile::TempDir,
}

struct Ran {
    status: i32,
    stdout: String,
    stderr: String,
    /// What `docker` was asked, one call a line.
    calls: String,
    /// What `curl` was asked.
    curled: String,
}

impl Machine {
    fn new() -> Self {
        let machine = Self { directory: tempfile::tempdir().unwrap() };
        let bin = machine.path("bin");
        fs::create_dir_all(&bin).unwrap();
        for (name, text) in [("docker", FAKE_DOCKER), ("curl", FAKE_CURL)] {
            fs::write(bin.join(name), text).unwrap();
            fs::set_permissions(bin.join(name), fs::Permissions::from_mode(0o755)).unwrap();
        }
        fs::create_dir_all(machine.root()).unwrap();
        machine
    }

    fn path(&self, relative: &str) -> PathBuf {
        self.directory.path().join(relative)
    }

    fn root(&self) -> PathBuf {
        self.path("root")
    }

    /// One of the release's files, as it is published: its words filled in.
    fn script(&self, file: &str) -> PathBuf {
        let source = Path::new(env!("CARGO_MANIFEST_DIR")).join("..").join(file);
        let text = fs::read_to_string(source).unwrap();
        let text = text
            .replace("@TELO_CONTROL_PLANE_VERSION@", VERSION)
            .replace("@TELO_CONTROL_PLANE_IMAGE@", CONTROL_PLANE_IMAGE)
            .replace("@TELO_AGENT_IMAGE@", AGENT_IMAGE);
        let rendered = self.path(Path::new(file).file_name().unwrap().to_str().unwrap());
        fs::write(&rendered, text).unwrap();
        rendered
    }

    fn run(&self, file: &str, arguments: &[&str], environment: &[(&str, &str)]) -> Ran {
        let log = self.path("calls");
        let _ = fs::remove_file(&log);
        let _ = fs::remove_file(self.path("curled"));
        let mut command = Command::new("sh");
        command
            .arg(self.script(file))
            .args(arguments)
            .env_clear()
            .env("PATH", format!("{}:/usr/bin:/bin", self.path("bin").display()))
            .env("TELO_CONTROL_PLANE_TEST_ROOT", self.root())
            .env("FAKE_LOG", &log)
            .env("FAKE_CURL_LOG", self.path("curled"))
            .env("FAKE_DIR", self.directory.path())
            .env("FAKE_CONTROL_PLANE_IMAGE", CONTROL_PLANE_IMAGE)
            .env("FAKE_AGENT_IMAGE", AGENT_IMAGE)
            .stdin(Stdio::null());
        for (name, value) in environment {
            command.env(name, value);
        }
        let output = command.output().unwrap();
        Ran {
            status: output.status.code().unwrap_or(-1),
            stdout: String::from_utf8_lossy(&output.stdout).into_owned(),
            stderr: String::from_utf8_lossy(&output.stderr).into_owned(),
            calls: fs::read_to_string(&log).unwrap_or_default(),
            curled: fs::read_to_string(self.path("curled")).unwrap_or_default(),
        }
    }

    fn install(&self, arguments: &[&str]) -> Ran {
        self.run("control-plane/install/control-plane.sh", arguments, &[])
    }

    /// Every path below the root with its mode and content, or where it links to.
    fn snapshot(&self) -> BTreeMap<String, String> {
        fn walk(root: &Path, at: &Path, into: &mut BTreeMap<String, String>) {
            for entry in fs::read_dir(at).unwrap() {
                let path = entry.unwrap().path();
                let found = fs::symlink_metadata(&path).unwrap();
                let name = path.strip_prefix(root).unwrap().display().to_string();
                let mode = found.permissions().mode() & 0o7777;
                if found.file_type().is_symlink() {
                    into.insert(name, format!("-> {}", fs::read_link(&path).unwrap().display()));
                } else if found.is_dir() {
                    into.insert(name, format!("{mode:o} directory"));
                    walk(root, &path, into);
                } else {
                    into.insert(name, format!("{mode:o} {}", fs::read_to_string(&path).unwrap_or_default()));
                }
            }
        }
        let mut found = BTreeMap::new();
        walk(&self.root(), &self.root(), &mut found);
        found
    }

    fn env_file(&self) -> String {
        fs::read_to_string(self.root().join("opt/telo-control-plane/.env")).unwrap()
    }
}

fn changes_something(calls: &str) -> bool {
    let changing = ["run", "pull", "load", "up", "rm", "stop", "exec", "down"];
    calls.lines().any(|call| call.split_whitespace().any(|word| changing.contains(&word)))
}

#[track_caller]
fn refused(machine: &Machine, ran: &Ran, said: &str) {
    assert_eq!(ran.status, 1, "{}", ran.stderr);
    assert!(ran.stderr.contains(said), "{said:?} is not in {}", ran.stderr);
    assert!(ran.stderr.contains("Nothing was changed."), "{}", ran.stderr);
    assert!(!changes_something(&ran.calls), "{}", ran.calls);
    let _ = machine;
}

#[test]
fn every_refusal_of_the_install_changes_nothing() {
    let machine = Machine::new();
    let empty = machine.snapshot();
    for (arguments, said) in [
        (&[][..], "name the domain or the IP address"),
        (&["a.example.com", "b.example.com"][..], "are two"),
        (&["not_a_domain"][..], "neither a domain nor an IP address"),
        (&["apps.example.com", "--color"][..], "--color is no option"),
        (&["203.0.113.7", "--behind-proxy"][..], "needs a domain"),
        (&["apps.example.com", "--behind-proxy=0.0.0.0:8080"][..], "--trusted-proxies"),
        (&["apps.example.com", "--behind-proxy=8080"][..], "names no port"),
        (&["apps.example.com", "--behind-proxy=127.0.0.1:65536"][..], "is no <address:port>"),
        (&["apps.example.com", "--behind-proxy=127.0.0.1:80'x"][..], "is no <address:port>"),
        (
            &["apps.example.com", "--behind-proxy=my proxy:8080", "--trusted-proxies", "10.0.0.1"][..],
            "is no <address:port>",
        ),
        (&["apps.example.com", "--behind-proxy=::1:8080"][..], "is no <address:port>"),
        (&["apps.example.com", "--trusted-proxies", "10.0.0.1"][..], "is for --behind-proxy"),
        (&["apps.example.com", "--behind-proxy", "--trusted-proxies", "a b"][..], "addresses or CIDRs"),
        (&["apps.internal", "--behind-proxy"][..], "--ca <file>"),
        (&["apps.example.com", "--ca", "/nowhere.pem"][..], "cannot be read"),
        (&["apps.example.com", "--bundle", "/nowhere.tar"][..], "cannot be read"),
    ] {
        refused(&machine, &machine.install(arguments), said);
    }
    let old = machine.run("control-plane/install/control-plane.sh", &["apps.example.com"], &[("FAKE_API", "1.44")]);
    refused(&machine, &old, "1.45 (Docker 26) or newer");
    // 443 is listened on, by nobody the machine's proxy is.
    let tables = machine.root().join("proc/net");
    fs::create_dir_all(&tables).unwrap();
    let header = "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n";
    let listening = "   0: 00000000:01BB 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 4242\n";
    fs::write(tables.join("tcp"), format!("{header}{listening}")).unwrap();
    let busy = machine.install(&["apps.example.com"]);
    refused(&machine, &busy, "port 443 is held by a process of this machine");
    assert!(busy.stderr.contains("sudo sh -s -- apps.example.com --behind-proxy"), "{}", busy.stderr);
    fs::remove_dir_all(machine.root().join("proc")).unwrap();
    assert_eq!(machine.snapshot(), empty);
}

#[test]
fn an_install_lays_down_its_release_and_running_it_again_changes_nothing() {
    let machine = Machine::new();
    let installed = machine.install(&["Apps.Example.com"]);
    assert_eq!(installed.status, 0, "{}", installed.stderr);
    assert_eq!(installed.stdout.lines().last(), Some("telo auth login tsc_fake"));
    let env = machine.env_file();
    assert!(env.contains("TELO_CONTROL_PLANE_PUBLIC_URL='https://telo.apps.example.com'"), "{env}");
    assert!(env.contains("TELO_CONTROL_PLANE_TRUSTED_PROXIES=''"), "{env}");
    assert!(
        env.contains(
            "TELO_AGENT_CONFIG='{controlPlane: {upstream: /var/lib/telo-control-plane/run/control-plane.sock}, \
             update: manual}'"
        ),
        "{env}"
    );
    let snapshot = machine.snapshot();
    assert!(snapshot["opt/telo-control-plane/.env"].starts_with("600 "));
    assert_eq!(snapshot["opt/telo-control-plane/current"], format!("-> releases/{VERSION}"));
    assert_eq!(snapshot["usr/local/bin/telo-control-plane"], "-> /opt/telo-control-plane/current/telo-control-plane");
    for (directory, mode) in [
        ("var/lib/telo-control-plane", "700"),
        ("var/lib/telo-control-plane/run", "750"),
        ("var/lib/telo-control-plane/ca", "700"),
        ("var/lib/telo-agent", "700"),
    ] {
        assert_eq!(snapshot[directory], format!("{mode} directory"));
    }
    assert!(!machine.root().join("etc").exists(), "the agent's configuration directory is never written");
    let calls = installed.calls;
    let fetch = format!("release fetch --version {VERSION} --into /opt/telo-control-plane");
    assert!(calls.contains(&fetch), "{calls}");
    assert!(!calls.contains("create-local"), "{calls}");
    assert!(env.contains("TELO_CONTROL_PLANE_LOCAL_TARGET='"), "{env}");
    assert!(env.contains("TELO_CONTROL_PLANE_LOCAL_TARGET_BASE_DOMAIN='apps.example.com'"), "{env}");
    let order: Vec<usize> =
        ["up --detach --quiet-pull control-plane", "up --detach --quiet-pull relay", "up --detach --quiet-pull agent", "sign-in"]
            .iter()
            .map(|step| calls.find(step).unwrap_or_else(|| panic!("{step} was not run: {calls}")))
            .collect();
    assert!(order.windows(2).all(|pair| pair[0] < pair[1]), "{calls}");

    let again = machine.install(&["apps.example.com"]);
    assert_eq!(again.status, 0, "{}", again.stderr);
    assert!(!again.calls.contains("release "), "a release laid down is not fetched again: {}", again.calls);
    assert_eq!(machine.snapshot(), snapshot);
    let moved = machine.install(&["other.example.com"]);
    refused(&machine, &moved, "installed for apps.example.com");
    assert_eq!(machine.snapshot(), snapshot);
}

#[test]
fn what_the_operator_set_in_env_stays_through_an_install_and_reaches_the_control_plane() {
    let machine = Machine::new();
    assert_eq!(machine.install(&["apps.example.com"]).status, 0);
    let file = machine.root().join("opt/telo-control-plane/.env");
    let mut env = fs::read_to_string(&file).unwrap();
    env.push_str("TELO_CONTROL_PLANE_MAX_SESSIONS_PER_OWNER='3'\nTELO_CONTROL_PLANE_PACKAGE_UPSTREAM='https://nexus.corp/npm'\n");
    env.push_str("TELO_CONTROL_PLANE_SESSION_AGENT_FILE='/etc/telo-control-plane/session-agent.yaml'\n");
    fs::write(&file, &env).unwrap();
    let again = machine.install(&["apps.example.com"]);
    assert_eq!(again.status, 0, "{}", again.stderr);
    assert_eq!(fs::read_to_string(&file).unwrap(), env, "lines the install did not write are kept, in place");
    let kept = machine.install(&["apps.example.com", "--behind-proxy"]);
    assert_eq!(kept.status, 0, "{}", kept.stderr);
    let after = machine.env_file();
    assert!(after.contains("TELO_CONTROL_PLANE_PACKAGE_UPSTREAM='https://nexus.corp/npm'"), "{after}");
    assert!(after.contains("INSTALL_BEHIND_PROXY="), "{after}");

    // Compose hands each to the control plane that serves, the session agent's file mounted where it reads it.
    let compose = include_str!("../install/compose.yaml");
    for name in [
        "TELO_CONTROL_PLANE_MAX_SESSIONS_PER_OWNER: ${TELO_CONTROL_PLANE_MAX_SESSIONS_PER_OWNER:-}",
        "TELO_CONTROL_PLANE_PACKAGE_UPSTREAM: ${TELO_CONTROL_PLANE_PACKAGE_UPSTREAM:-}",
        "TELO_CONTROL_PLANE_STUDIO_ENABLED: ${TELO_CONTROL_PLANE_STUDIO_ENABLED:-}",
        "TELO_CONTROL_PLANE_STUDIO_URL: ${TELO_CONTROL_PLANE_STUDIO_URL:-}",
        "TELO_CONTROL_PLANE_LOCAL_TARGET: ${TELO_CONTROL_PLANE_LOCAL_TARGET:-}",
        "TELO_CONTROL_PLANE_LOCAL_TARGET_BASE_DOMAIN: ${TELO_CONTROL_PLANE_LOCAL_TARGET_BASE_DOMAIN:-}",
        "TELO_CONTROL_PLANE_SESSION_AGENT_FILE: ${TELO_CONTROL_PLANE_SESSION_AGENT_FILE:+/etc/telo-control-plane/session-agent}",
        "${TELO_CONTROL_PLANE_SESSION_AGENT_FILE:-/dev/null}:/etc/telo-control-plane/session-agent:ro",
        "path: /opt/telo-control-plane/session-agent.env",
    ] {
        assert!(compose.contains(name), "{name}");
    }
}

#[test]
fn an_ip_address_is_no_domain() {
    let machine = Machine::new();
    let installed = machine.install(&["2001:db8::7"]);
    assert_eq!(installed.status, 0, "{}", installed.stderr);
    assert!(machine.env_file().contains("TELO_CONTROL_PLANE_PUBLIC_URL='https://[2001:db8::7]'"));
    assert!(machine.env_file().contains("TELO_CONTROL_PLANE_LOCAL_TARGET_BASE_DOMAIN=''"));
    assert!(installed.stderr.contains("20000-29999"), "{}", installed.stderr);
}

#[test]
fn behind_a_proxy_is_kept_until_it_is_turned_off() {
    let machine = Machine::new();
    let installed = machine.install(&["apps.example.com", "--behind-proxy"]);
    assert_eq!(installed.status, 0, "{}", installed.stderr);
    let env = machine.env_file();
    assert!(env.contains("TELO_CONTROL_PLANE_TRUSTED_PROXIES='127.0.0.0/8,::1/128'"), "{env}");
    assert!(env.contains("proxy: {behind: {listen: \"127.0.0.1:8080\", trustedProxies: []}}"), "{env}");
    let snapshot = machine.snapshot();
    assert_eq!(machine.install(&["apps.example.com"]).status, 0);
    assert_eq!(machine.snapshot(), snapshot, "a run without the flag keeps the mode");
    let named = machine.install(&[
        "apps.example.com",
        "--behind-proxy=10.0.0.2:8080",
        "--trusted-proxies",
        "10.0.0.1,10.1.0.0/16",
    ]);
    assert_eq!(named.status, 0, "{}", named.stderr);
    assert!(machine.env_file().contains("trustedProxies: [\"10.0.0.1\", \"10.1.0.0/16\"]"));
    let off = machine.install(&["apps.example.com", "--behind-proxy=off"]);
    assert_eq!(off.status, 0, "{}", off.stderr);
    assert!(off.calls.contains("ca unset"), "{}", off.calls);
    assert!(machine.env_file().contains("INSTALL_BEHIND_PROXY=''"));
}

#[test]
fn the_host_command_refuses_what_it_cannot_do_and_asks_before_it_removes() {
    let machine = Machine::new();
    assert_eq!(machine.install(&["apps.example.com"]).status, 0);
    let wrapper = "control-plane/install/telo-control-plane";
    let host = |arguments: &[&str]| machine.run(wrapper, arguments, &[]);
    for arguments in [&[][..], &["deploy"][..], &["backup"][..], &["tokens"][..], &["uninstall", "--force"][..]] {
        let ran = host(arguments);
        assert_eq!(ran.status, 2, "{arguments:?}: {}", ran.stderr);
        assert!(!changes_something(&ran.calls), "{}", ran.calls);
    }
    let there = machine.path("there.sqlite");
    fs::write(&there, "kept").unwrap();
    let over = host(&["backup", "--output", there.to_str().unwrap()]);
    assert!(over.status == 1 && over.stderr.contains("never written over"), "{}", over.stderr);
    assert_eq!(fs::read_to_string(&there).unwrap(), "kept");
    let unasked = host(&["uninstall", "--purge"]);
    assert!(unasked.status == 1 && unasked.stderr.contains("--yes"), "{}", unasked.stderr);
    assert!(!changes_something(&unasked.calls), "{}", unasked.calls);
    let newest = machine.run(wrapper, &["upgrade"], &[("FAKE_FETCHED", VERSION)]);
    assert_eq!(newest.status, 0, "{}", newest.stderr);
    assert!(newest.stderr.contains("nothing was changed"), "{}", newest.stderr);
    assert!(!newest.calls.contains("activate"), "{}", newest.calls);
    assert!(host(&["sign-in"]).stdout.contains("telo auth login tsc_fake"));
}

#[test]
fn the_host_command_hands_a_client_secret_to_the_control_plane_on_standard_input() {
    let machine = Machine::new();
    assert_eq!(machine.install(&["apps.example.com"]).status, 0);
    let secret = machine.path("telo-oidc-secret");
    fs::write(&secret, "s3cret\n").unwrap();
    let wrapper = "control-plane/install/telo-control-plane";
    let set = ["identity-provider", "set", "--issuer", "https://login.example.com", "--client-id", "telo"];
    let ran = machine.run(wrapper, &[&set[..], &["--client-secret-file", secret.to_str().unwrap()]].concat(), &[]);
    assert_eq!(ran.status, 0, "{}", ran.stderr);
    assert!(ran.calls.contains("--client-secret-file -"), "{}", ran.calls);
    assert!(!ran.calls.contains(secret.to_str().unwrap()), "{}", ran.calls);
    assert_eq!(fs::read_to_string(machine.path("secret")).unwrap(), "s3cret\n");
    let missing = machine.path("missing");
    let unread = machine.run(wrapper, &[&set[..], &["--client-secret-file", missing.to_str().unwrap()]].concat(), &[]);
    assert!(unread.status == 1 && unread.stderr.contains("cannot be read"), "{}", unread.stderr);
    assert!(!changes_something(&unread.calls), "{}", unread.calls);
}

#[test]
fn the_host_command_hands_a_file_of_labels_to_the_control_plane_on_standard_input() {
    let machine = Machine::new();
    assert_eq!(machine.install(&["apps.example.com"]).status, 0);
    let labels = machine.path("runner-ids.txt");
    fs::write(&labels, "q7m2x9k4p1z8\n").unwrap();
    let wrapper = "control-plane/install/telo-control-plane";
    let ran = machine.run(wrapper, &["labels", "reserve", "--input", labels.to_str().unwrap()], &[]);
    assert_eq!(ran.status, 0, "{}", ran.stderr);
    assert!(ran.calls.contains("labels reserve --input -"), "{}", ran.calls);
    assert!(!ran.calls.contains(labels.to_str().unwrap()), "{}", ran.calls);
    assert_eq!(fs::read_to_string(machine.path("labels")).unwrap(), "q7m2x9k4p1z8\n");
    let missing = machine.path("missing");
    let unread = machine.run(wrapper, &["labels", "reserve", "--input", missing.to_str().unwrap()], &[]);
    assert!(unread.status == 1 && unread.stderr.contains("cannot be read"), "{}", unread.stderr);
    assert_eq!(machine.run(wrapper, &["labels", "reserve", "--input"], &[]).status, 2);
}

#[test]
fn an_install_from_a_bundle_serves_it_before_the_agent_starts() {
    let machine = Machine::new();
    let bundle = machine.path("bundle.tar");
    fs::write(&bundle, "the bundle").unwrap();
    let installed = machine.install(&["apps.example.com", "--bundle", bundle.to_str().unwrap()]);
    assert_eq!(installed.status, 0, "{}", installed.stderr);
    assert_eq!(fs::read_to_string(machine.path("imported")).unwrap(), "the bundle");
    let calls = installed.calls;
    let order: Vec<usize> = ["load --input", "up --detach --quiet-pull control-plane", "release import --bundle -", "up --detach --quiet-pull agent"]
        .iter()
        .map(|step| calls.find(step).unwrap_or_else(|| panic!("{step} was not run: {calls}")))
        .collect();
    assert!(order.windows(2).all(|pair| pair[0] < pair[1]), "{calls}");
    let tags = format!(
        "TELO_CONTROL_PLANE_IMAGE='docker.io/telorun/control-plane:{VERSION}'\nTELO_AGENT_IMAGE='docker.io/telorun/telo-agent:{VERSION}'"
    );
    assert!(machine.env_file().contains(&tags), "{}", machine.env_file());

    // Run again without the bundle, its images are named as it named them while they are there.
    let snapshot = machine.snapshot();
    let again = machine.install(&["apps.example.com"]);
    assert_eq!(again.status, 0, "{}", again.stderr);
    assert!(!again.calls.lines().any(|call| call.starts_with("pull ")), "{}", again.calls);
    assert_eq!(machine.snapshot(), snapshot);
    let gone =
        machine.run("control-plane/install/control-plane.sh", &["apps.example.com"], &[("FAKE_IMAGES_ABSENT", "1")]);
    assert_eq!(gone.status, 0, "{}", gone.stderr);
    assert!(machine.env_file().contains("TELO_CONTROL_PLANE_IMAGE=''\nTELO_AGENT_IMAGE=''"));
    assert!(gone.calls.contains(&format!("pull --quiet {CONTROL_PLANE_IMAGE}")), "{}", gone.calls);
}

#[test]
fn an_upgrade_whose_backup_fails_changes_nothing() {
    let machine = Machine::new();
    assert_eq!(machine.install(&["apps.example.com"]).status, 0);
    let env = machine.env_file();
    let bundle = machine.path("telo-control-plane-9.9.9-linux-amd64.tar");
    fs::write(&bundle, "the next release").unwrap();
    let upgraded = machine.run(
        "control-plane/install/telo-control-plane",
        &["upgrade", "--bundle", bundle.to_str().unwrap()],
        &[("FAKE_IMPORTED", "release control-plane 9.9.9"), ("FAKE_FETCHED", "9.9.9"), ("FAKE_BACKUP_FAILS", "1")],
    );
    assert_eq!(upgraded.status, 1, "{}", upgraded.stderr);
    assert!(upgraded.stderr.contains("no backup was taken") && upgraded.stderr.contains("the store is busy"));
    assert!(!upgraded.calls.contains("activate") && !upgraded.calls.contains(" up "), "{}", upgraded.calls);
    assert_eq!(machine.env_file(), env);
    assert!(!machine.root().join("opt/telo-control-plane/.env.before").exists());
    assert_eq!(machine.snapshot()["opt/telo-control-plane/current"], format!("-> releases/{VERSION}"));
}

#[test]
fn a_telo_bundle_is_only_brought_into_the_mirror() {
    let machine = Machine::new();
    assert_eq!(machine.install(&["apps.example.com"]).status, 0);
    let snapshot = machine.snapshot();
    let bundle = machine.path("telo-0.150.0-bundle-linux-amd64.tar");
    fs::write(&bundle, "the telo bundle").unwrap();
    let upgraded = machine.run("control-plane/install/telo-control-plane", &["upgrade", "--bundle", bundle.to_str().unwrap()], &[]);
    assert_eq!(upgraded.status, 0, "{}", upgraded.stderr);
    assert!(upgraded.stderr.contains("nothing was restarted"), "{}", upgraded.stderr);
    assert_eq!(fs::read_to_string(machine.path("imported")).unwrap(), "the telo bundle");
    let calls: Vec<&str> = upgraded.calls.lines().filter(|call| !call.contains("config --images")).collect();
    assert_eq!(calls.len(), 1, "{calls:?}");
    assert!(calls[0].contains("exec -T control-plane /telo-control-plane release import --bundle -"), "{calls:?}");
    assert_eq!(machine.snapshot(), snapshot);
}

#[test]
fn the_agent_of_another_machine_is_installed_once() {
    let machine = Machine::new();
    let agent = |arguments: &[&str], environment: &[(&str, &str)]| {
        machine.run("agent/install/docker.sh", arguments, environment)
    };
    refused(&machine, &agent(&["--trusted-proxies", "10.0.0.1"], &[]), "is for --behind-proxy");
    refused(&machine, &agent(&["--behind-proxy=0.0.0.0:8080"], &[]), "--trusted-proxies");
    refused(&machine, &agent(&["--behind-proxy=127.0.0.1:0"], &[]), "is no <address:port>");
    let config = machine.root().join("etc/telo-agent");
    fs::create_dir_all(&config).unwrap();
    fs::write(config.join("config.yaml"), "update: manual\n").unwrap();
    refused(&machine, &agent(&["--behind-proxy"], &[]), "write proxy.behind there");
    let there = agent(&[], &[("FAKE_AGENT_EXISTS", "1")]);
    assert_eq!(there.status, 0, "{}", there.stderr);
    assert!(there.stderr.contains("nothing was changed"), "{}", there.stderr);
    assert!(!changes_something(&there.calls), "{}", there.calls);
}

/// A PEM certificate of `bytes`: the script reads no more of one than its DER.
fn pem(bytes: &[u8]) -> String {
    use base64::Engine;
    let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
    format!("-----BEGIN CERTIFICATE-----\n{encoded}\n-----END CERTIFICATE-----\n")
}

fn sha256_hex(bytes: &[u8]) -> String {
    telo_control_plane::random::hex(aws_lc_rs::digest::digest(&aws_lc_rs::digest::SHA256, bytes).as_ref())
}

const OURS: &[u8] = b"the control plane's authority";
const ADDRESS: &str = "https://telo.apps.example.com";

impl Machine {
    /// An enrollment token of [`ADDRESS`], pinning [`OURS`], left where the agent reads it.
    fn given_token(&self) -> String {
        use telorun_deploy_protocol::{encode_base64url, encode_token, TokenContent, TokenKind};
        let content = TokenContent {
            kind: TokenKind::Enrollment,
            address: ADDRESS.to_owned(),
            ca: Some(sha256_hex(OURS)),
            secret: encode_base64url(&[7; 32]),
        };
        let token = encode_token(&content).unwrap();
        let state = self.root().join("var/lib/telo-agent");
        fs::create_dir_all(&state).unwrap();
        fs::write(state.join("enrollment-token"), format!("{token}\n")).unwrap();
        token
    }

    fn agent(&self, environment: &[(&str, &str)]) -> Ran {
        fs::write(self.path("image.tar"), "the agent's image").unwrap();
        self.run("agent/install/docker.sh", &[], environment)
    }
}

fn image_url() -> String {
    let architecture = match std::env::consts::ARCH {
        "x86_64" => "amd64",
        "aarch64" => "arm64",
        other => other,
    };
    format!("{ADDRESS}/agent/download/telo-agent-{VERSION}-linux-{architecture}.tar")
}

#[test]
fn the_agent_of_another_machine_comes_from_its_control_plane_by_the_authority_its_token_pins() {
    let machine = Machine::new();
    let token = machine.given_token();
    fs::write(machine.path("authorities.pem"), format!("{}{}", pem(b"another authority"), pem(OURS))).unwrap();
    let installed = machine.agent(&[]);
    assert_eq!(installed.status, 0, "{}", installed.stderr);
    let curled: Vec<&str> = installed.curled.lines().collect();
    assert_eq!(curled.len(), 2, "{curled:?}");
    assert!(curled[0].ends_with(&format!("{ADDRESS}/.well-known/telo-ca.pem")), "{curled:?}");
    assert!(curled[1].ends_with(&image_url()) && curled[1].contains("--cacert"), "{curled:?}");
    assert!(!installed.curled.contains(&token), "the token is in no command line");
    assert_eq!(fs::read_to_string(machine.path("trusted.pem")).unwrap(), pem(OURS), "only the pinned authority");
    assert_eq!(fs::read_to_string(machine.path("authorization")).unwrap(), format!("Authorization: Bearer {token}\n"));
    // Loaded from what the control plane sent, and never pulled.
    assert_eq!(fs::read_to_string(machine.path("loaded")).unwrap(), "the agent's image");
    assert!(!installed.calls.lines().any(|call| call.starts_with("pull ")), "{}", installed.calls);
    let run = installed.calls.lines().find(|call| call.starts_with("run ")).unwrap();
    assert!(run.ends_with("docker.io/telorun/telo-agent:0.1.0 run"), "{run}");
    // Docker's own configuration is not touched.
    assert!(!machine.root().join("etc").exists());
}

#[test]
fn a_substituted_authority_is_refused_before_the_image_is_asked_for() {
    let machine = Machine::new();
    machine.given_token();
    fs::write(machine.path("authorities.pem"), pem(b"another authority")).unwrap();
    let substituted = machine.agent(&[]);
    refused(&machine, &substituted, "no authority the token names");
    assert_eq!(substituted.curled.lines().count(), 1, "{}", substituted.curled);
    assert!(!machine.path("loaded").exists());
}

#[test]
fn a_machine_enrolled_before_fetches_the_agent_by_its_own_credential() {
    let machine = Machine::new();
    let state = machine.root().join("var/lib/telo-agent");
    fs::create_dir_all(&state).unwrap();
    let certificates = serde_json::to_string(&pem(OURS)).unwrap();
    let identity = format!(
        "{{\n  \"format\": 1,\n  \"machine\": \"0123456789abcdef\",\n  \"enrolled\": {{\n    \"agentId\": \"agt_0000000001\",\n    \
         \"secret\": \"s3cret\",\n    \"targetId\": \"tgt_0000000001\",\n    \"targetName\": \"eu-1\",\n    \
         \"controlPlane\": \"{ADDRESS}\",\n    \"certificates\": {certificates},\n    \"sealingKey\": \"k\",\n    \
         \"token\": \"t\"\n  }},\n  \"enrolling\": null\n}}"
    );
    fs::write(state.join("identity.json"), identity).unwrap();
    let installed = machine.agent(&[]);
    assert_eq!(installed.status, 0, "{}", installed.stderr);
    assert_eq!(installed.curled.lines().count(), 1, "no authority is fetched: {}", installed.curled);
    assert!(installed.curled.ends_with(&format!("{}\n", image_url())), "{}", installed.curled);
    use base64::Engine;
    let basic = base64::engine::general_purpose::STANDARD.encode("agt_0000000001:s3cret");
    assert_eq!(fs::read_to_string(machine.path("authorization")).unwrap(), format!("Authorization: Basic {basic}\n"));
    assert_eq!(fs::read_to_string(machine.path("trusted.pem")).unwrap(), pem(OURS));
}

#[test]
fn a_control_plane_without_the_agent_for_this_machine_says_what_brings_it_in() {
    let machine = Machine::new();
    machine.given_token();
    fs::write(machine.path("authorities.pem"), pem(OURS)).unwrap();
    let detail = "The control plane holds no agent for linux/arm64, and cannot fetch it. On its machine, \
                  bring it in: sudo telo-control-plane upgrade --bundle telo-control-plane-0.2.0-linux-arm64.tar";
    let problem = serde_json::json!({ "code": "not_found", "detail": detail });
    // What the fake answers for the image, the problem here.
    fs::write(machine.path("image.tar"), problem.to_string()).unwrap();
    let missing = machine.run("agent/install/docker.sh", &[], &[("FAKE_IMAGE_STATUS", "404")]);
    refused(&machine, &missing, detail);
    assert!(missing.stderr.contains("HTTP 404"), "{}", missing.stderr);
    assert!(!machine.path("loaded").exists());
}

#[test]
fn uninstall_cleans_the_other_machines_first_and_this_one_last() {
    let machine = Machine::new();
    assert_eq!(machine.install(&["apps.example.com"]).status, 0);
    let wrapper = "control-plane/install/telo-control-plane";
    let others = [("FAKE_OTHERS", "eu-1 (connected)\\neu-2 (last seen 2026-12-01T10:00:00.000Z)\\n")];
    let ran = machine.run(wrapper, &["uninstall", "--yes"], &others);
    assert_eq!(ran.status, 0, "{}", ran.stderr);
    let calls: Vec<&str> = ran.calls.lines().collect();
    let at =
        |what: &str| calls.iter().position(|call| call.contains(what)).unwrap_or_else(|| panic!("{what}: {calls:?}"));
    let asked = calls.iter().position(|call| call.ends_with("targets teardown")).unwrap();
    let down = calls.iter().position(|call| call.ends_with(" down")).unwrap();
    assert!(asked < at("stop agent") && at("stop agent") < down, "{calls:?}");
    assert!(ran.stdout.contains("eu-1: removed everything") && ran.stdout.contains("eu-2: did not answer"));
    assert!(ran.stderr.contains("run the install line again on each other machine"), "{}", ran.stderr);

    // One that cannot be asked says what each machine is to run, and this one is removed all the same.
    let machine = Machine::new();
    assert_eq!(machine.install(&["apps.example.com"]).status, 0);
    let ran = machine.run(wrapper, &["uninstall", "--purge", "--yes"], &[("FAKE_UNASKED", "1")]);
    assert!(ran.stderr.contains("teardown --yes --purge"), "{}", ran.stderr);
    assert!(!ran.calls.lines().any(|call| call.ends_with("targets teardown --purge")), "{}", ran.calls);
    assert!(ran.calls.contains("teardown --purge --yes"), "{}", ran.calls);
}

#[test]
fn uninstall_with_purge_removes_the_agent_s_state_directory_and_says_when_it_cannot() {
    let wrapper = "control-plane/install/telo-control-plane";
    let machine = Machine::new();
    assert_eq!(machine.install(&["apps.example.com"]).status, 0);
    let state = machine.root().join("var/lib/telo-agent");
    assert!(state.is_dir());
    let ran = machine.run(wrapper, &["uninstall", "--purge", "--yes"], &[]);
    assert_eq!(ran.status, 0, "{}", ran.stderr);
    assert!(!state.exists());

    // What is not the agent's is never removed: it stays, and so does the directory, named with what is in it.
    let machine = Machine::new();
    assert_eq!(machine.install(&["apps.example.com"]).status, 0);
    let state = machine.root().join("var/lib/telo-agent");
    fs::write(state.join("notes.txt"), "kept").unwrap();
    let ran = machine.run(wrapper, &["uninstall", "--purge", "--yes"], &[]);
    assert_eq!(ran.status, 1, "{}", ran.stderr);
    assert!(
        ran.stderr.contains("/var/lib/telo-agent stays") && ran.stderr.contains("  notes.txt"),
        "{}",
        ran.stderr
    );
    assert!(state.join("notes.txt").exists());
}

#[test]
fn a_machine_installed_before_the_agent_was_called_so_keeps_its_agent_where_it_is() {
    let machine = Machine::new();
    let state = machine.root().join("var/lib/telo-deploy-agent");
    fs::create_dir_all(&state).unwrap();
    fs::write(state.join("identity.json"), "its identity").unwrap();
    // Installing again: the agent of the install before gives its place to this one, on the state it left.
    let installed = machine.run("control-plane/install/control-plane.sh", &["apps.example.com"], &[("FAKE_LEGACY_EXISTS", "1")]);
    assert_eq!(installed.status, 0, "{}", installed.stderr);
    assert!(machine.env_file().contains("TELO_AGENT_STATE='/var/lib/telo-deploy-agent'"), "{}", machine.env_file());
    assert!(!machine.root().join("var/lib/telo-agent").exists());
    assert_eq!(fs::read_to_string(state.join("identity.json")).unwrap(), "its identity");
    let order: Vec<usize> = ["stop --time 30 telo-deploy-agent", "rm telo-deploy-agent", "up --detach --quiet-pull agent"]
        .iter()
        .map(|step| installed.calls.find(step).unwrap_or_else(|| panic!("{step} was not run: {}", installed.calls)))
        .collect();
    assert!(order.windows(2).all(|pair| pair[0] < pair[1]), "{}", installed.calls);

    // An upgrade of such an install reads its environment under the new names, and finds the state where it is.
    // Its agent's configuration named the control plane's host as well, which the agent is told now.
    let env = machine.env_file().replace("TELO_AGENT_", "TELO_DEPLOY_AGENT_").replace("TELO_DEPLOY_AGENT_STATE=", "UNUSED_STATE=");
    let env = env.replace("controlPlane: {upstream: ", "controlPlane: {host: \"telo.apps.example.com\", upstream: ");
    fs::write(machine.root().join("opt/telo-control-plane/.env"), env).unwrap();
    let bundle = machine.path("telo-control-plane-9.9.9-linux-amd64.tar");
    fs::write(&bundle, "the next release").unwrap();
    let upgraded = machine.run(
        "control-plane/install/telo-control-plane",
        &["upgrade", "--bundle", bundle.to_str().unwrap()],
        &[("FAKE_IMPORTED", "release control-plane 9.9.9"), ("FAKE_FETCHED", "9.9.9"), ("FAKE_LEGACY_EXISTS", "1")],
    );
    assert_eq!(upgraded.status, 0, "{}", upgraded.stderr);
    let env = machine.env_file();
    assert!(!env.contains("TELO_DEPLOY_AGENT_") && env.contains("TELO_AGENT_CONFIG=") && env.contains("TELO_AGENT_STATE='/var/lib/telo-deploy-agent'"), "{env}");
    assert!(env.contains("TELO_AGENT_CONFIG='{controlPlane: {upstream: /var/lib/telo-control-plane/run/control-plane.sock}"), "{env}");
    let retired = upgraded.calls.find("stop --time 30 telo-deploy-agent").unwrap();
    assert!(retired < upgraded.calls.rfind("up --detach --quiet-pull agent").unwrap(), "{}", upgraded.calls);
}

#[test]
fn a_host_name_cut_to_the_longest_a_target_has_never_ends_in_a_hyphen() {
    let machine = Machine::new();
    // Its 63rd character is a hyphen: 62 letters, a hyphen, more.
    let uname = format!(
        "#!/bin/sh\ncase \"$1\" in -n) echo {}-{} ;; *) exec /usr/bin/uname \"$@\" ;; esac\n",
        "a".repeat(62),
        "b".repeat(8)
    );
    let path = machine.path("bin/uname");
    fs::write(&path, uname).unwrap();
    fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
    let installed = machine.install(&["Apps.Example.com"]);
    assert_eq!(installed.status, 0, "{}", installed.stderr);
    let env = machine.env_file();
    assert!(env.contains(&format!("TELO_CONTROL_PLANE_LOCAL_TARGET='{}'", "a".repeat(62))), "{env}");
}
