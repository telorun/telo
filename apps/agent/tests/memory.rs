//! What an agent of twenty applications takes while nothing happens: a number to look at, which nothing fails
//! on. By hand: `TELO_REQUIRE_DOCKER_TESTS=1 cargo test --release -p telo-agent --test memory twenty -- --ignored --nocapture`.
//! And what a volume's copy takes beyond that, for a directory of two million files (`VOLUME_COPY_FILES` another
//! number): `cargo test --release -p telo-agent --test memory a_copy -- --ignored --exact --nocapture`.

#![cfg(target_os = "linux")]

mod support;

use std::path::PathBuf;
use std::process::{Child, Command};
use std::rc::Rc;
use std::time::Duration;

use support::*;
use telo_agent::agent::{Agent, Opening, Options};
use telo_agent::config::Config;
use telo_agent::driver::Replaced;
use telo_agent::enrollment::TokenSource;

const APPLICATIONS: usize = 20;

/// An agent in a process of its own, which the other test starts.
#[test]
#[ignore = "is started by the other test"]
fn agent() {
    let given = |name: &str| std::env::var(name).unwrap();
    let options = Options {
        state: PathBuf::from(given("AGENT_STATE")),
        tokens: TokenSource::of(Some(given("AGENT_TOKEN")), None),
        driver: Some("docker".to_owned()),
        config: Rc::new(Config::load(Some(&format!("network: {{ pool: {} }}", given("AGENT_POOL")))).unwrap()),
        certificates: None,
        replaced: Replaced {
            open_network: true,
            shared_engine: true,
            healthy_for: Some(Duration::from_millis(300)),
            relay: Some(PathBuf::from(given("AGENT_RELAY"))),
            ..Replaced::default()
        },
        host: None,
    };
    on_thread(|| async {
        let opened = Agent::open(options, None).await.unwrap_or_else(|refusal| panic!("{refusal}"));
        let Opening::Agent(agent) = opened else { panic!("the ledger holds a teardown") };
        agent.run(std::future::pending()).await.unwrap_or_else(|refusal| panic!("{refusal}"));
    });
}

struct Process(Child);

impl Drop for Process {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn kib(pid: u32, what: &str) -> u64 {
    let rollup = std::fs::read_to_string(format!("/proc/{pid}/smaps_rollup")).unwrap();
    let line = rollup.lines().find(|line| line.starts_with(what)).unwrap();
    line.split_whitespace().nth(1).unwrap().parse().unwrap()
}

#[test]
#[ignore = "measures, by hand"]
fn twenty_applications() {
    if !docker_tests() {
        return;
    }
    on_thread(|| async {
        let control_plane = ControlPlane::start().await;
        let of = Deploying::ready(&control_plane, 0).await;
        let relay = of.machine.replaced(Default::default()).relay.unwrap();
        let process = Process(
            Command::new(std::env::current_exe().unwrap())
                .args(["--ignored", "--exact", "agent"])
                .env("AGENT_STATE", of.machine.state.path())
                .env("AGENT_TOKEN", of.machine.token.borrow().as_deref().unwrap())
                .env("AGENT_POOL", &of.machine.pool)
                .env("AGENT_RELAY", relay)
                .spawn()
                .unwrap(),
        );
        let pid = process.0.id();
        let of = of.app().await;
        println!("enrolled: anonymous {} KiB, resident {} KiB", kib(pid, "Anonymous:"), kib(pid, "Rss:"));
        of.healthy(&server("one", NO_NEEDS)).await;
        let mut made = Vec::new();
        for at in 1..APPLICATIONS {
            let name = format!("App{at}");
            let environment = of.another_app(&name).await;
            made.push(of.deploy_to(&environment, &server_of(&name)).await);
        }
        for deployment in &made {
            assert_eq!(of.settled(deployment).await["status"], "healthy");
        }
        of.until_instances(APPLICATIONS).await;
        println!("just after: anonymous {} KiB, resident {} KiB", kib(pid, "Anonymous:"), kib(pid, "Rss:"));
        tokio::time::sleep(Duration::from_secs(60)).await;
        println!("idle: anonymous {} KiB, resident {} KiB", kib(pid, "Anonymous:"), kib(pid, "Rss:"));
        drop(process);
    });
}

fn status_kib(what: &str) -> u64 {
    let status = std::fs::read_to_string("/proc/self/status").unwrap();
    let line = status.lines().find(|line| line.starts_with(what)).unwrap();
    line.split_whitespace().nth(1).unwrap().parse().unwrap()
}

/// Copies `source` into `destination` in one round, as both sides of a copy do.
fn copied(source: &std::path::Path, destination: &std::path::Path, work: &std::path::Path) {
    use std::path::Path;
    use telo_agent::machine::copy_receive::{apply_chunk, verify, Holding};
    use telo_agent::machine::copy_send::{send_round, CopyFiles, CopyLimits};

    let (sending, receiving) = (work.join("sending"), work.join("receiving"));
    for path in [destination, &sending, &receiving] {
        std::fs::create_dir_all(path).unwrap();
    }
    let (from, to) =
        (CopyFiles::new(&sending, CopyLimits::default()), CopyFiles::new(&receiving, CopyLimits::default()));
    let (mut used, mut end) = (0, None);
    send_round(source, &from, 1, &mut |chunk: &Path| {
        let holding = Holding::of(destination, used)?;
        let applied = apply_chunk(destination, &to, chunk, holding, rustix::process::geteuid().as_raw())
            .map_err(|error| std::io::Error::other(format!("{error:?}")))?;
        used = applied.used;
        end = applied.end.or(end.take());
        Ok(())
    })
    .unwrap();
    verify(destination, &to, &end.unwrap()).unwrap();
}

#[test]
#[ignore = "measures, by hand"]
fn a_copy_of_a_directory_of_two_million_files_holds_little_more_than_it_did_before() {
    let files: u64 = std::env::var("VOLUME_COPY_FILES").map_or(2_000_000, |files| files.parse().unwrap());
    let dir = tempfile::tempdir().unwrap();
    // A copy of a few files first, so that what is measured is no first use.
    let few = dir.path().join("few");
    std::fs::create_dir_all(few.join("a")).unwrap();
    std::fs::write(few.join("a/b"), b"x").unwrap();
    copied(&few, &dir.path().join("few-copied"), &dir.path().join("few-work"));
    let source = dir.path().join("source");
    std::fs::create_dir_all(source.join("many")).unwrap();
    for at in 0..files {
        std::fs::File::create(source.join("many").join(format!("{at:08x}"))).unwrap();
    }
    // The most it held from here on is what the copy took.
    std::fs::write("/proc/self/clear_refs", "5").unwrap();
    let (idle, anonymous) = (status_kib("VmRSS:"), status_kib("RssAnon:"));
    copied(&source, &dir.path().join("destination"), &dir.path().join("work"));
    let most = status_kib("VmHWM:");
    println!(
        "{files} files: resident {idle} KiB ({anonymous} KiB anonymous) before the copy, {most} KiB at most during it, \
         {} KiB anonymous after",
        status_kib("RssAnon:")
    );
    assert!(most <= idle + 4 * 1024, "the copy held {} KiB more", most - idle);
}
