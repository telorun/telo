//! The same with a real telo release, by hand, where the stand-in of the other tests proves nothing of it:
//!
//! ```text
//! pnpm --filter=@telorun/cli --prod deploy --legacy <release>
//! telo deploy build <application> --contract 1 --output <archive>
//! TELO_REQUIRE_DOCKER_TESTS=1 TELO_DEPLOY_AGENT_TEST_RELEASE=<release> \
//!   TELO_DEPLOY_AGENT_TEST_RELEASE_VERSION=<its version> TELO_DEPLOY_AGENT_TEST_ARCHIVE=<archive>/application.tar.gz \
//!   TELO_DEPLOY_AGENT_TEST_DIGEST=<its digest> TELO_DEPLOY_AGENT_TEST_NAME=<its name> \
//!   cargo test -p telo-deploy-agent --test release -- --ignored --nocapture
//! ```

mod support;

use support::*;

#[test]
#[ignore = "takes a deployed release and an application's archive, by hand"]
fn a_real_release_prepares_and_runs_an_application() {
    if !docker_tests() {
        return;
    }
    let given = |name: &str| std::env::var(format!("TELO_DEPLOY_AGENT_TEST_{name}")).unwrap();
    let archive = Archive { digest: given("DIGEST"), bytes: std::fs::read(given("ARCHIVE")).unwrap() };
    let name = given("NAME");
    on_thread(|| async {
        let control_plane = ControlPlane::start().await;
        let of = Deploying::start(&control_plane, 6).await;
        let environment = of.another_app(&name).await;
        let made = of.deploy_to(&environment, &archive).await;
        let settled = of.settled(&made).await;
        assert_eq!(settled["status"], "healthy", "{settled:#}");
        let instance = &of.machine.instances()[0];
        let port = settled["spec"]["ports"][0]["port"].as_u64().unwrap();
        let shown = fetch(&format!("http://{}:{port}/", of.machine.address(instance))).await.unwrap();
        println!("{} bytes of {name}; {}", shown.len(), docker(&["logs", instance]));
    });
}
