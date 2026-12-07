//! Stock registry clients against the mirror: `docker login`, and `ctr` with a containerd of the test's
//! own standing in for `ghcr.io`. With `TELO_REQUIRE_DOCKER_TESTS=1` alone; nothing of an engine's is made.
#![cfg(unix)]

mod support;

use std::io::Write;
use std::path::Path;
use std::process::{Child, Command, Output, Stdio};
use std::time::{Duration, Instant};

use aws_lc_rs::digest::{digest, SHA256};
use serde_json::{json, Value};
use support::{text, Client, Running};
use telo_control_plane::mirror::cache::{replace, taken, Described, EntryRow, Upstream};

const REQUIRED: &str = "TELO_REQUIRE_DOCKER_TESTS";

fn wanted() -> bool {
    let wanted = std::env::var(REQUIRED).is_ok_and(|value| value == "1");
    if !wanted {
        eprintln!("skipped: {REQUIRED}=1 runs the stock registry clients");
    }
    wanted
}

fn sha256(bytes: &[u8]) -> String {
    format!("sha256:{}", telo_control_plane::random::hex(digest(&SHA256, bytes).as_ref()))
}

/// A program given `input` on its standard input, run beside the control plane this thread serves.
async fn ran(mut command: Command, input: &str) -> Output {
    let input = input.to_owned();
    let run = move || {
        let mut child = command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().unwrap();
        child.stdin.take().unwrap().write_all(input.as_bytes()).unwrap();
        child.wait_with_output().unwrap()
    };
    tokio::task::spawn_blocking(run).await.unwrap()
}

async fn deploy_token(admin: &Client, name: &str) -> Value {
    admin.post("tokens", json!({ "name": name, "role": "deployer" })).await.ok()
}

#[tokio::test]
async fn docker_signs_in_with_a_deploy_token_as_the_password() {
    if !wanted() {
        return;
    }
    let running = Running::sqlite().await;
    let admin = running.admin().await;
    let port = running.address.rsplit(':').next().unwrap().to_owned();
    let registry = format!("127.0.0.1:{port}");
    // The user's own sign-ins are left alone.
    let config = tempfile::Builder::new().prefix("docker-config-").tempdir_in("/tmp").unwrap();
    let login = |token: String| {
        let mut command = Command::new("docker");
        command.arg("--config").arg(config.path()).args(["login", &registry, "--username", "token", "--password-stdin"]);
        async move { ran(command, &token).await }
    };
    let valid = deploy_token(&admin, "ci").await;
    let signed_in = login(text(&valid, "token")).await;
    assert!(signed_in.status.success(), "{}", String::from_utf8_lossy(&signed_in.stderr));
    let revoked = deploy_token(&admin, "gone").await;
    admin.delete(&format!("tokens/{}", text(&revoked["record"], "id"))).await.ok();
    assert!(!login(text(&revoked, "token")).await.status.success());
}

/// A containerd of the test's own, in a directory of its own; stopped when dropped.
struct Containerd {
    child: Child,
    socket: String,
    directory: tempfile::TempDir,
}

impl Containerd {
    async fn start() -> Self {
        let directory = tempfile::Builder::new().prefix("containerd-").tempdir_in("/tmp").unwrap();
        let at = directory.path().display().to_string();
        let (user, group) = (rustix::process::getuid().as_raw(), rustix::process::getgid().as_raw());
        let config = format!(
            "version = 2\nroot = \"{at}/root\"\nstate = \"{at}/state\"\n\
             disabled_plugins = [\"io.containerd.grpc.v1.cri\"]\n\
             [grpc]\n  address = \"{at}/c.sock\"\n  uid = {user}\n  gid = {group}\n\
             [ttrpc]\n  address = \"{at}/t.sock\"\n  uid = {user}\n  gid = {group}\n"
        );
        std::fs::write(directory.path().join("config.toml"), config).unwrap();
        let child = Command::new("containerd")
            .arg("--config")
            .arg(directory.path().join("config.toml"))
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let socket = format!("{at}/c.sock");
        let until = Instant::now() + Duration::from_secs(20);
        while !Path::new(&socket).exists() {
            assert!(Instant::now() < until, "containerd did not start");
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        Self { child, socket, directory }
    }

    /// `ctr content fetch` of a reference, through the hosts this test wrote, as `token` with a token.
    async fn fetch(&self, reference: &str, token: &str) -> Output {
        let hosts = self.directory.path().join("hosts");
        let mut command = Command::new("ctr");
        command.args(["--address", &self.socket, "content", "fetch", "--hosts-dir"]).arg(hosts);
        command.args(["--user", &format!("token:{token}"), reference]);
        ran(command, "").await
    }
}

impl Drop for Containerd {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

async fn held(running: &Running, name: String, bytes: &[u8], media_type: Option<&str>) {
    let described = Described {
        name,
        digest: Some(sha256(bytes)),
        media_type: media_type.map(str::to_owned),
        release: true,
        ..Described::default()
    };
    taken(&running.host, Upstream::Whole(Some(bytes.to_vec().into())), described, 1 << 20).await.unwrap();
}

#[tokio::test]
async fn containerd_reads_telo_s_releases_with_a_deploy_token_and_nothing_else() {
    if !wanted() {
        return;
    }
    let running = Running::sqlite().await;
    let admin = running.admin().await;
    // What `ghcr.io` would have; nothing beyond loopback is reached from a test, so it is served as held, and
    // containerd is told of no host but the control plane.
    let repository = "ghcr.io/telorun/releases/telo";
    let (config, layer) = (b"{}".to_vec(), b"the bytes of a release".to_vec());
    let media = "application/vnd.oci.image.manifest.v1+json";
    let manifest = json!({
        "schemaVersion": 2, "mediaType": media,
        "config": { "mediaType": "application/vnd.oci.image.config.v1+json", "digest": sha256(&config), "size": config.len() },
        "layers": [{ "mediaType": "application/vnd.oci.image.layer.v1.tar", "digest": sha256(&layer), "size": layer.len() }],
    })
    .to_string()
    .into_bytes();
    for blob in [&config, &layer] {
        held(&running, format!("{repository}/blobs/{}", sha256(blob)), blob, None).await;
    }
    held(&running, format!("{repository}/manifests/{}", sha256(&manifest)), &manifest, Some(media)).await;
    let pointed: Result<(), telo_control_plane::error::Failure> = telo_control_plane::in_write!(&running.host.store, tx => {
        let row = EntryRow {
            name: format!("{repository}/manifests/0.150.0"), digest: Some(sha256(&manifest)), media_type: None,
            etag: None, blob_key: String::new(), bytes: 0, release: true, verified: false, stored_at: tx.now, last_used_at: tx.now,
        };
        replace(&tx, &row).await
    });
    pointed.unwrap();
    let containerd = Containerd::start().await;
    let hosts = containerd.directory.path().join("hosts/ghcr.io");
    std::fs::create_dir_all(&hosts).unwrap();
    let mirror = running.address.replace("localhost", "127.0.0.1");
    let toml = format!("server = \"{mirror}\"\n\n[host.\"{mirror}\"]\n  capabilities = [\"pull\", \"resolve\"]\n");
    std::fs::write(hosts.join("hosts.toml"), toml).unwrap();
    let token = text(&deploy_token(&admin, "ci").await, "token");
    let fetched = containerd.fetch(&format!("{repository}:0.150.0"), &token).await;
    assert!(fetched.status.success(), "{}", String::from_utf8_lossy(&fetched.stderr));
    let refused = containerd.fetch("ghcr.io/telorun/console:0.1.0", &token).await;
    assert!(!refused.status.success());
    assert!(String::from_utf8_lossy(&refused.stderr).contains("not found"), "{}", String::from_utf8_lossy(&refused.stderr));
}
