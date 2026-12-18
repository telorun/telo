//! What an operator does on the machine: backups, the address's authority, tokens, and what becomes of a
//! database that is away.
#![cfg(unix)]

mod support;

use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::time::Duration;

use serde_json::{json, Value};
use support::{eventually, free_port, postgres, text, Client, Options, Program, Running, ENCRYPTION_KEY};
use telo_control_plane::backups::{restore, write_backup};
use telo_control_plane::bounds::{BACKUPS_KEPT, DAY};
use telo_control_plane::certificate_authority::{
    set_address_certificates, unset_address_certificates, CERTIFICATE_FILE,
};
use telo_agent_protocol::fake_agent::{FakeAgent, FakeAgentOptions};
use telorun_deploy_protocol::{decode_token, read_certificates};
use telorun_http_transport::http::Method;
use telorun_http_transport::{Body, EgressPolicy, HttpClient, Request};

const PRIVATE: &str = "https://deploy.internal";

fn fingerprint(der: &[u8]) -> String {
    telo_control_plane::random::hex(aws_lc_rs::digest::digest(&aws_lc_rs::digest::SHA256, der).as_ref())
}

async fn started(options: Options) -> Running {
    Running::start(options).await.unwrap_or_else(|refusal| panic!("{refusal}"))
}

/// Until it has let go of its store.
async fn stopped(running: Running) {
    running.killed().await;
}

async fn ca(admin: &Client) -> Option<String> {
    let token = admin.post("tokens", json!({ "name": "t", "role": "viewer" })).await.ok();
    decode_token(&text(&token, "token")).unwrap().ca
}

async fn served(address: &str) -> (u16, Vec<u8>) {
    let request = Request::get(format!("{address}/.well-known/telo-ca.pem")).body(Body::empty()).unwrap();
    let answer = Client::of(address).send(request).await;
    (answer.status, answer.bytes)
}

#[tokio::test]
async fn every_replica_s_tokens_name_one_authority_wherever_the_store_is() {
    let directory = support::state_dir();
    let options = |database: Option<String>, state: Option<&Path>| Options {
        public_url: Some(PRIVATE),
        state: state.map(Path::to_owned),
        ..Options::on(database)
    };
    let mut sqlite = options(None, Some(directory.path()));
    sqlite.variables.push(("TELO_CONTROL_PLANE_ENCRYPTION_KEY", ENCRYPTION_KEY.to_owned()));
    let running = started(sqlite).await;
    let admin = running.admin().await;
    let one = ca(&admin).await.unwrap();
    let (status, pem) = served(&running.address).await;
    let der = read_certificates(std::str::from_utf8(&pem).unwrap()).unwrap();
    assert_eq!((status, fingerprint(&der[0])), (200, one.clone()));
    assert_eq!(std::fs::read(directory.path().join("ca").join(CERTIFICATE_FILE)).unwrap(), pem);
    let file = directory.path().join("backup.sqlite");
    let config = options(None, Some(directory.path())).config(&running.address, directory.path());
    write_backup(&config, &file).await.unwrap_or_else(|refusal| panic!("{refusal}"));
    stopped(running).await;

    // Restored on another machine, by its key.
    let other = support::state_dir();
    let mut restoring = options(None, Some(other.path()));
    restoring.variables.push(("TELO_CONTROL_PLANE_ENCRYPTION_KEY", ENCRYPTION_KEY.to_owned()));
    restore(&restoring.config(PRIVATE, other.path()), &file).await.unwrap_or_else(|refusal| panic!("{refusal}"));
    let restored = started(restoring).await;
    assert_eq!(ca(&restored.admin().await).await.unwrap(), one);
    drop(restored);

    let Some(database) = postgres().await else { return };
    let moved = started(options(Some(database.clone()), Some(directory.path()))).await;
    let replica = started(options(Some(database), None)).await;
    let (left, right) = (moved.admin().await, replica.admin().await);
    assert_eq!((ca(&left).await.unwrap(), ca(&right).await.unwrap()), (one.clone(), one.clone()));
    assert_eq!(std::fs::read(replica.state.join("ca").join(CERTIFICATE_FILE)).unwrap(), pem);
    // Another, named on one of them.
    let another = started(options(None, None)).await;
    let (_, theirs) = served(&another.address).await;
    let theirs = String::from_utf8(theirs).unwrap();
    set_address_certificates(&moved.host.store, &theirs).await.unwrap_or_else(|refusal| panic!("{refusal}"));
    let other = fingerprint(&read_certificates(&theirs).unwrap()[0]);
    assert_eq!(ca(&right).await.unwrap(), other);
    assert_eq!(served(&replica.address).await, (200, theirs.into_bytes()));
    unset_address_certificates(&replica.host.store, &replica.host.tokens, replica.host.studio.url.as_deref()).await.unwrap_or_else(|refusal| panic!("{refusal}"));
    assert_eq!(ca(&left).await.unwrap(), one);
}

#[tokio::test]
async fn two_replicas_that_begin_at_once_make_one_authority() {
    let Some(database) = postgres().await else { return };
    let options = || Options { public_url: Some(PRIVATE), ..Options::on(Some(database.clone())) };
    let (left, right) = tokio::join!(started(options()), started(options()));
    let names = (ca(&left.admin().await).await.unwrap(), ca(&right.admin().await).await.unwrap());
    assert_eq!(names.0, names.1);
}

#[tokio::test]
async fn an_agent_learns_a_new_authority_before_the_old_one_goes() {
    let running = Running::sqlite().await;
    let admin = running.admin().await;
    assert_eq!((ca(&admin).await, served(&running.address).await.0), (None, 404));
    let pem = |name: &'static str| {
        let options = Options { public_url: Some(PRIVATE), ..Options::default() };
        async move {
            let made = started(options).await;
            let (status, pem) = served(&made.address).await;
            assert_eq!(status, 200, "{name}");
            String::from_utf8(pem).unwrap()
        }
    };
    let (old, new) = (pem("old").await, pem("new").await);
    let store = &running.host.store;
    set_address_certificates(store, &old).await.unwrap_or_else(|refusal| panic!("{refusal}"));
    // It enrolls by the token that names the old one.
    let target = text(&admin.post("targets", json!({ "name": "eu-1" })).await.ok(), "id");
    let token = text(&admin.post(&format!("targets/{target}/enrollments"), json!({})).await.ok(), "token");
    assert!(decode_token(&token).unwrap().ca.is_some());
    let http = HttpClient::tcp(None, EgressPolicy::open());
    let mut agent = FakeAgent::enroll(http, &token, FakeAgentOptions::default()).await.unwrap();
    agent.poll().await.unwrap();
    assert_eq!(agent.desired().unwrap().control_plane_ca.as_ref(), Some(&old));
    // Both, then the new one alone: it is told of each, by the credential it has.
    for named in [format!("{old}{new}"), new.clone()] {
        set_address_certificates(store, &named).await.unwrap_or_else(|refusal| panic!("{refusal}"));
        agent.poll().await.unwrap();
        assert_eq!(agent.desired().unwrap().control_plane_ca.as_ref(), Some(&named));
        agent.report().await.unwrap();
    }
    unset_address_certificates(store, &running.host.tokens, running.host.studio.url.as_deref()).await.unwrap_or_else(|refusal| panic!("{refusal}"));
    agent.poll().await.unwrap();
    assert_eq!(agent.desired().unwrap().control_plane_ca, None);
    for refused in
        ["", "nothing", "-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----\n", &format!("{old}{old}")]
    {
        assert!(set_address_certificates(store, refused).await.is_err(), "{refused}");
    }
}

/// A report of the agent of `target` on another machine, asking for an intermediate for `key`.
fn asking(key: &rcgen::KeyPair) -> telo_agent_protocol::Observed {
    let documents: Value =
        serde_json::from_str(include_str!("../../../packages/agent-protocol/conformance/documents.json")).unwrap();
    let mut observed = documents["documents"]["observed"].clone();
    let request = rcgen::CertificateParams::default().serialize_request(key).unwrap().pem().unwrap();
    observed["agent"]["features"] = json!([telo_agent_protocol::EDGE_INTERMEDIATE_FEATURE]);
    observed["facts"]["edgeIntermediateCsr"] = json!(request);
    telo_agent_protocol::read_observed(&serde_json::to_vec(&observed).unwrap()).unwrap()
}

#[tokio::test]
async fn an_edge_on_another_machine_issues_from_an_intermediate_of_the_pinned_authority() {
    use telo_control_plane::bounds::{EDGE_INTERMEDIATE_LIFE, EDGE_INTERMEDIATE_RENEWED_WITHIN};
    use telo_control_plane::edge_intermediates::{of_target, take_request, tend};
    use telo_control_plane::model::placements::any_target_by_id;
    use telo_control_plane::{in_read, in_write};

    let running = started(Options { public_url: Some(PRIVATE), ..Options::default() }).await;
    let (admin, host, store) = (running.admin().await, &running.host, &running.host.store);
    let root = String::from_utf8(served(&running.address).await.1).unwrap();
    let made = |name: &'static str, domains: Value| {
        let admin = &admin;
        async move { text(&admin.post("targets", json!({ "name": name, "baseDomains": domains })).await.ok(), "id") }
    };
    let (remote, local) = (made("eu-1", json!(["lab.internal"])).await, made("local", json!(["home.internal"])).await);
    let marked: Result<u64, telo_control_plane::error::Failure> =
        in_write!(store, tx => tx.run("UPDATE targets SET local = 1 WHERE id = ?", telo_control_plane::values![&local]).await);
    assert_eq!(marked.unwrap(), 1);
    let key = rcgen::KeyPair::generate().unwrap();
    let report = asking(&key);
    let reported = |target: String| {
        let report = &report;
        async move {
            let taken: Result<(), telo_control_plane::error::Failure> = in_write!(store, tx => {
                let target = any_target_by_id(&tx, &target).await?.unwrap();
                take_request(&tx, host, &target, report).await
            });
            taken.unwrap();
        }
    };
    let head = |target: String| async move {
        let read: Result<Option<Value>, telo_control_plane::error::Failure> =
            in_read!(store, tx => of_target(&tx, host, &target).await);
        read.unwrap()
    };
    let tended = || async { tend(host, "test").await.unwrap() };

    // Asked for once, signed at once by the authority tokens name, for the target's base domains alone.
    reported(remote.clone()).await;
    let first = head(remote.clone()).await.expect("an intermediate");
    assert_eq!((&first["issuer"], &first["domains"]), (&json!(root), &json!(["lab.internal"])));
    let certificate = text(&first, "certificate");
    // The control plane's own machine keeps the authority it has.
    reported(local.clone()).await;
    assert_eq!(head(local.clone()).await, None);

    // Another base domain is another intermediate, for exactly those.
    let path = format!("targets/{remote}");
    let version = admin.get(&path).await.ok()["version"].to_string();
    let headers = [("if-match", format!("\"{version}\""))];
    let headers = headers.each_ref().map(|(name, value)| (*name, value.as_str()));
    let domains = json!(["lab.internal", "shop.internal"]);
    admin.json(Method::PATCH, &path, &headers, json!({ "baseDomains": domains })).await.ok();
    eventually("the intermediate follows the base domains", || async {
        tended().await;
        head(remote.clone()).await.is_some_and(|now| now["domains"] == domains && text(&now, "certificate") != certificate)
    })
    .await;
    let second = text(&head(remote.clone()).await.unwrap(), "certificate");

    // Signed again before it ends, and only then.
    running.forward(EDGE_INTERMEDIATE_LIFE - EDGE_INTERMEDIATE_RENEWED_WITHIN - DAY);
    tended().await;
    assert_eq!(text(&head(remote.clone()).await.unwrap(), "certificate"), second);
    running.forward(2 * DAY);
    eventually("the intermediate is signed again before it ends", || async {
        tended().await;
        head(remote.clone()).await.is_some_and(|now| text(&now, "certificate") != second)
    })
    .await;

    // An authority whose key the store does not hold signs none, and the agent is told so.
    let theirs = started(Options { public_url: Some(PRIVATE), ..Options::default() }).await;
    let theirs = String::from_utf8(served(&theirs.address).await.1).unwrap();
    set_address_certificates(store, &theirs).await.unwrap_or_else(|refusal| panic!("{refusal}"));
    assert_eq!(head(remote.clone()).await, None);
    eventually("the intermediate is withdrawn", || async {
        tended().await;
        let held: Result<bool, telo_control_plane::error::Failure> = in_read!(store, tx => {
            tx.exists("SELECT 1 AS found FROM edge_intermediates WHERE certificate IS NOT NULL", telo_control_plane::values![]).await
        });
        !held.unwrap()
    })
    .await;
    unset_address_certificates(store, &running.host.tokens, running.host.studio.url.as_deref()).await.unwrap_or_else(|refusal| panic!("{refusal}"));
    eventually("it is signed again by the installation's own", || async {
        tended().await;
        head(remote.clone()).await.is_some()
    })
    .await;
}

#[tokio::test]
async fn no_target_of_another_machine_holds_the_control_plane_s_host_while_its_authority_signs() {
    use telo_control_plane::{in_write, values};
    let running = started(Options { public_url: Some(PRIVATE), ..Options::default() }).await;
    let (admin, store) = (running.admin().await, &running.host.store);
    let own = PRIVATE.strip_prefix("https://").unwrap();
    let pointer = |answer: &support::Answered| (answer.refused().0, answer.body["errors"][0]["pointer"].clone());
    let made = admin.post("targets", json!({ "name": "eu-0", "baseDomains": ["eu0.internal", own] })).await;
    assert_eq!(pointer(&made), (422, json!("/body/baseDomains/1")));
    assert!(made.body["errors"][0]["message"].as_str().unwrap().contains(own));
    let patch = |target: String, body: Value| {
        let admin = &admin;
        async move {
            let path = format!("targets/{target}");
            let version = admin.get(&path).await.ok()["version"].to_string();
            let headers = [("if-match", format!("\"{version}\""))];
            let headers = headers.each_ref().map(|(name, value)| (*name, value.as_str()));
            admin.json(Method::PATCH, &path, &headers, body).await
        }
    };
    let remote = support::enrolled(store, &admin, "eu-1").await;
    assert_eq!(pointer(&patch(remote.clone(), json!({ "baseDomains": [own] })).await), (422, json!("/body/baseDomains/0")));
    // The control plane's own machine holds it, and gives it to no other by a drain.
    let local = support::enrolled(store, &admin, "local").await;
    let marked: Result<u64, telo_control_plane::error::Failure> =
        in_write!(store, tx => tx.run("UPDATE targets SET local = 1 WHERE id = ?", values![&local]).await);
    assert_eq!(marked.unwrap(), 1);
    patch(local.clone(), json!({ "baseDomains": [own] })).await.ok();
    let drained = admin.json(Method::PUT, &format!("targets/{local}/drain"), &[], json!({ "toTargetId": remote })).await;
    assert_eq!(pointer(&drained), (422, json!("/body/toTargetId")));
    assert!(drained.body["errors"][0]["message"].as_str().unwrap().contains(own), "{}", drained.body);
    patch(local, json!({ "baseDomains": ["home.internal"] })).await.ok();
    // Under an authority named by `ca set` it may; going back to the installation's own is refused while it does.
    let theirs = started(Options { public_url: Some(PRIVATE), ..Options::default() }).await;
    let theirs = String::from_utf8(served(&theirs.address).await.1).unwrap();
    set_address_certificates(store, &theirs).await.unwrap_or_else(|refusal| panic!("{refusal}"));
    patch(remote.clone(), json!({ "baseDomains": [own] })).await.ok();
    let refused = unset_address_certificates(store, &running.host.tokens, running.host.studio.url.as_deref()).await.unwrap_err().to_string();
    assert!(refused.contains(own), "{refused}");
    patch(remote, json!({ "baseDomains": ["eu.internal"] })).await.ok();
    unset_address_certificates(store, &running.host.tokens, running.host.studio.url.as_deref()).await.unwrap_or_else(|refusal| panic!("{refusal}"));
}

async fn program(variables: Vec<(&'static str, String)>) -> (Program, Client) {
    let port = free_port();
    let address = format!("http://localhost:{port}");
    let mut program = Program::start(&address, port, variables);
    program.ready().await;
    let admin = program.command(&["tokens", "create", "--name", "ops", "--role", "admin", "--expires", "30d"]);
    (program, Client::of(&address).with_token(admin.trim()))
}

#[tokio::test]
async fn the_machine_makes_lists_and_ends_tokens() {
    let (program, admin) = program(Vec::new()).await;
    let project = text(&admin.post("projects", json!({ "name": "Acme" })).await.ok(), "id");
    let made = program.command(&["tokens", "create", "--name", "ci", "--role", "deployer", "--project", &project]);
    let ci = admin.with_token(made.trim());
    let whoami = ci.get("access").await.ok();
    assert_eq!((&whoami["role"], &whoami["projects"][0]), (&json!("deployer"), &json!(project)), "{whoami}");
    let listed = program.command(&["tokens", "list"]);
    let line = listed.lines().find(|line| line.contains("ci")).unwrap();
    program.command(&["tokens", "revoke", line.split(' ').next().unwrap()]);
    assert_eq!(ci.get("access").await.status, 401);
    for refused in [
        &["tokens", "create", "--name", "x", "--role", "owner"][..],
        &["tokens", "create", "--name", "x", "--role", "viewer", "--project", "acme"],
        &["tokens", "create", "--name", "x", "--role", "viewer", "--expires", "2020-01-01T00:00:00Z"],
        &["tokens", "revoke", "tok_0000000000000000000000"],
        &["tokens", "create", "--nobody", "x"],
        &["ca", "set", "--input", "/nowhere.pem"],
    ] {
        assert!(!program.run(refused).0, "{refused:?}");
    }
    let (shown, output, said) = program.run(&["ca", "show"]);
    assert!(shown && output.is_empty() && said.contains("Public authorities"), "{said}");
}

#[tokio::test]
async fn labels_are_reserved_beside_a_serving_control_plane_and_never_twice() {
    let (mut program, _) = program(Vec::new()).await;
    let uuid = "550e8400-e29b-41d4-a716-446655440000";
    let file = format!("q7m2x9k4p1z8\n{uuid}\n\r\n");
    let (done, output, said) = program.run_with_input(&["labels", "reserve", "--input", "-"], file.as_bytes());
    assert!(done && output.is_empty(), "{said}");
    assert_eq!(said.trim(), "Reserved 2 labels; 0 were held already.");
    let (done, _, said) = program.run_with_input(&["labels", "reserve", "--input", "-"], file.as_bytes());
    assert!(done, "{said}");
    assert_eq!(said.trim(), "Reserved 0 labels; 2 were held already.");

    let store = program.store().await;
    let held: Result<i64, telo_control_plane::error::Failure> = telo_control_plane::in_read!(&store, tx => {
        let sql = "SELECT CAST(count(*) AS bigint) AS found FROM labels WHERE label IN ('q7m2x9k4p1z8', ?)";
        tx.get(sql, telo_control_plane::values![uuid]).await?.unwrap().take("found")
    });
    assert_eq!(held.unwrap(), 2);
    let audited: Result<Vec<String>, telo_control_plane::error::Failure> = telo_control_plane::in_read!(&store, tx => {
        let sql = "SELECT metadata_json FROM audit_entries WHERE action = 'label.reserved'";
        let mut found = Vec::new();
        for mut row in tx.all(sql, telo_control_plane::values![]).await? {
            found.push(row.take::<String>("metadata_json")?);
        }
        Ok(found)
    });
    assert_eq!(audited.unwrap(), [json!({ "count": 2 }).to_string()]);
    store.close().await;

    // A line that is no label stops it, after the lines before it were reserved.
    let (done, _, said) = program.run_with_input(&["labels", "reserve", "--input", "-"], b"aaa1\nbbb2\nBad_Id\nccc3\n");
    assert!(!done);
    assert!(said.contains("line 3: \"Bad_Id\" is no label"), "{said}");
    assert!(said.contains("0 labels before it were reserved"), "{said}");
    // A chunk is written whole or not at all: the lines of the chunks before the bad one are kept.
    let many: String = (0..telo_control_plane::bounds::RESERVED_LABELS_PER_WRITE).map(|at| format!("n{at}\n")).collect();
    let (done, _, said) = program.run_with_input(&["labels", "reserve", "--input", "-"], format!("{many}Bad_Id\n").as_bytes());
    assert!(!done && said.contains("line 1001: \"Bad_Id\"") && said.contains("1000 labels before it"), "{said}");
    let (done, _, said) = program.run_with_input(&["labels", "reserve", "a--b"], b"");
    assert!(!done && said.contains("argument 1: \"a--b\" is no label"), "{said}");
    let (done, _, said) = program.run(&["labels", "reserve", "ddd4", "eee5"]);
    assert!(done && said.trim() == "Reserved 2 labels; 0 were held already.", "{said}");
    program.stop();
}

#[tokio::test]
async fn a_backup_is_taken_while_it_serves_and_brought_back_whole() {
    let (mut one, admin) = program(Vec::new()).await;
    support::enrolled(&one.store().await, &admin, "eu-1").await;
    let project = text(&admin.post("projects", json!({ "name": "Acme" })).await.ok(), "id");
    let shop = support::archive("Shop", b"kept");
    admin.put_archive(&project, &shop.digest, shop.bytes).await.ok();
    let source = json!({ "type": "workspace", "path": "apps/shop", "name": "Shop" });
    admin.post(&format!("projects/{project}/apps"), json!({ "name": "Shop", "source": source })).await.ok();
    let file = one.state.path().join("out.sqlite");
    let (made, _, said) = one.run(&["backup", "--output", &file.display().to_string()]);
    assert!(made && said.contains("It holds the encryption key"), "{said}");
    assert_eq!(std::fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);
    // Never over another.
    assert!(!one.run(&["backup", "--output", &file.display().to_string()]).0);
    // Never under one that serves.
    assert!(!one.run(&["restore", "--input", &file.display().to_string()]).0);
    admin.post("projects", json!({ "name": "Later" })).await.ok();
    assert!(one.stop().success());

    // On an empty machine: the store, its key, and what content is not there.
    let empty = support::state_dir();
    let restore_into = |state: &Path, variables: &[(&str, &str)]| {
        std::process::Command::new(env!("CARGO_BIN_EXE_telo-control-plane"))
            .args(["restore", "--input", &file.display().to_string()])
            .env("TELO_CONTROL_PLANE_STATE_DIR", state)
            .envs(variables.iter().copied())
            .output()
            .unwrap()
    };
    let output = restore_into(empty.path(), &[]);
    let said = String::from_utf8(output.stderr).unwrap();
    // The control plane mirrors its own release in the background, so the count holds the shop archive and
    // whatever of that release was kept by then.
    let dropped = said.split(" archives, closures and mirrored files").next().and_then(|head| head.rsplit(char::is_whitespace).next());
    let dropped: u32 = dropped.and_then(|number| number.parse().ok()).unwrap_or(0);
    assert!(output.status.success() && dropped >= 1, "{said}");
    let state = Options { state: Some(empty.path().to_owned()), ..Options::default() };
    let running = started(state).await;
    let names = running.admin().await.get("projects").await.ok();
    assert_eq!((names["items"].as_array().unwrap().len(), &names["items"][0]["id"]), (1, &json!(project)));
    let missing = json!({ "version": { "type": "archive", "digest": shop.digest }, "runtime": { "telo": "0.150.0" } });
    let admin = running.admin().await;
    let environment = text(&admin.get("lookup?project=acme&app=shop").await.ok()["environment"], "id");
    let path = format!("environments/{environment}/deployments");
    let refused = admin.json(Method::POST, &path, &[("idempotency-key", "k")], missing).await;
    assert_eq!(refused.refused().1, "archive_missing");
    drop(running);

    // Into a PostgreSQL that is empty, and no other.
    let Some(database) = postgres().await else { return };
    let third = support::state_dir();
    let given = [("TELO_CONTROL_PLANE_DATABASE_URL", database.as_str())];
    let output = restore_into(third.path(), &given);
    let said = String::from_utf8(output.stderr).unwrap();
    assert!(output.status.success() && said.contains("TELO_CONTROL_PLANE_ENCRYPTION_KEY_FILE"), "{said}");
    assert!(!restore_into(third.path(), &given).status.success());
    let key = third.path().join("secrets/encryption-key").display().to_string();
    let running = started(Options {
        database: Some(database),
        variables: vec![("TELO_CONTROL_PLANE_ENCRYPTION_KEY_FILE", key)],
        ..Options::default()
    })
    .await;
    assert_eq!(running.admin().await.get("projects").await.ok()["items"].as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn a_key_the_operator_supplies_is_in_no_backup() {
    let database = postgres().await;
    let mut variables = vec![("TELO_CONTROL_PLANE_ENCRYPTION_KEY", ENCRYPTION_KEY.to_owned())];
    variables.extend(database.map(|url| ("TELO_CONTROL_PLANE_DATABASE_URL", url)));
    let (program, admin) = program(variables).await;
    admin.post("projects", json!({ "name": "Acme" })).await.ok();
    let file = program.state.path().join("out.sqlite");
    let (made, _, said) = program.run(&["backup", "--output", &file.display().to_string()]);
    assert!(made && said.contains("does not hold the encryption key"), "{said}");
    let bytes = std::fs::read(&file).unwrap();
    assert!(!bytes.windows(ENCRYPTION_KEY.len()).any(|window| window == ENCRYPTION_KEY.as_bytes()));
}

#[tokio::test]
async fn a_day_s_backup_is_put_where_they_are_kept_and_the_oldest_go() {
    let backups = support::state_dir();
    let variables = vec![("TELO_CONTROL_PLANE_BACKUP_URL", format!("file://{}", backups.path().display()))];
    // Its maintenance is the test's alone, so each round has ended when the files are counted.
    let running = started(Options { variables, unserved: true, ..Options::default() }).await;
    let maintained = || async {
        let round = telo_control_plane::maintenance::Maintenance::new(running.host.clone(), running.releases.clone());
        round.unwrap().round().await.unwrap();
    };
    maintained().await;
    assert_eq!(support::files(backups.path()), 1);
    maintained().await;
    assert_eq!(support::files(backups.path()), 1);
    for _ in 0..BACKUPS_KEPT + 2 {
        running.forward(DAY + 1);
        maintained().await;
    }
    assert_eq!(support::files(backups.path()), BACKUPS_KEPT as usize);
}

/// Connections to a server, until it is cut off.
struct Link {
    port: u16,
    tasks: std::sync::Arc<std::sync::Mutex<Vec<tokio::task::JoinHandle<()>>>>,
}

impl Link {
    async fn to(address: String) -> Self {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let tasks = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let linked = std::sync::Arc::clone(&tasks);
        let accepting = tokio::spawn(async move {
            loop {
                let (mut near, _) = listener.accept().await.unwrap();
                let address = address.clone();
                linked.lock().unwrap().push(tokio::spawn(async move {
                    let mut far = tokio::net::TcpStream::connect(address).await.unwrap();
                    let _ = tokio::io::copy_bidirectional(&mut near, &mut far).await;
                }));
            }
        });
        tasks.lock().unwrap().push(accepting);
        Self { port, tasks }
    }

    fn cut(&self) {
        for task in self.tasks.lock().unwrap().drain(..) {
            task.abort();
        }
    }
}

#[tokio::test]
async fn a_database_that_is_away_is_the_host_s_failure_and_no_caller_s() {
    let Some(database) = postgres().await else { return };
    let mut url = url::Url::parse(&database).unwrap();
    let link = Link::to(format!("{}:{}", url.host_str().unwrap(), url.port().unwrap_or(5432))).await;
    url.set_host(Some("127.0.0.1")).unwrap();
    url.set_port(Some(link.port)).unwrap();
    let running = started(Options::on(Some(url.into()))).await;
    let admin = running.admin().await;
    admin.get("projects").await.ok();
    link.cut();
    let refused: Value = {
        let answer = tokio::time::timeout(Duration::from_secs(60), admin.get("projects")).await.unwrap();
        assert_eq!(answer.refused(), (503, "internal_error"));
        answer.body
    };
    assert!(!refused.to_string().contains("127.0.0.1"), "{refused}");
}

#[tokio::test]
async fn the_machine_s_own_agent_enrolls_by_a_token_kept_in_a_file_until_it_works() {
    use telo_control_plane::local_target::{create_local, enrollment_token_file, keep_enrollment_token, CreatedLocal};
    let running = started(Options::on(None)).await;
    let (store, tokens, state) = (&running.host.store, &running.host.tokens, running.state.clone());
    let keep = || keep_enrollment_token(store, tokens, &state);
    let file = enrollment_token_file(&state);
    let held = || std::fs::read_to_string(&file).unwrap();
    keep().await.unwrap();
    assert!(!file.exists(), "no target is local yet");
    let CreatedLocal::Created { id } = create_local(store, "box", Some("box.example.com")).await.unwrap() else {
        panic!("a target was local already")
    };
    let again = create_local(store, "other", None).await.unwrap();
    assert_eq!(again, CreatedLocal::There { id: id.clone(), name: "box".to_owned() });
    let admin = running.admin().await;
    let target = admin.get(&format!("targets/{id}")).await.ok();
    assert_eq!((&target["grants"], &target["baseDomains"]), (&json!(["prepare"]), &json!(["box.example.com"])));
    keep().await.unwrap();
    let first = held();
    assert_eq!(std::fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);
    keep().await.unwrap();
    assert_eq!(held(), first, "a token with time left is kept");
    running.forward(11 * 60 * 1000);
    keep().await.unwrap();
    let renewed = held();
    assert_ne!(renewed, first, "a token about to end is made anew");
    let client = HttpClient::tcp(None, EgressPolicy::open());
    let agent = FakeAgent::enroll(client, renewed.trim(), FakeAgentOptions::default()).await.unwrap();
    assert_eq!(agent.target_id(), id);
    let _working = support::Working::start(agent);
    eventually("the file is emptied once the agent works", || async {
        keep().await.unwrap();
        held().is_empty()
    })
    .await;
    let emptied = std::fs::metadata(&file).unwrap().modified().unwrap();
    keep().await.unwrap();
    assert_eq!(std::fs::metadata(&file).unwrap().modified().unwrap(), emptied, "an emptied file is not written again");
}

#[tokio::test]
async fn a_control_plane_told_its_local_target_makes_it_at_start_and_tells_its_agent_where_it_is_answered() {
    use telo_control_plane::local_target::enrollment_token_file;
    let mut options = Options::on(None);
    options.variables.extend([
        ("TELO_CONTROL_PLANE_LOCAL_TARGET", "box".to_owned()),
        ("TELO_CONTROL_PLANE_LOCAL_TARGET_BASE_DOMAIN", "box.example.com".to_owned()),
        ("TELO_CONTROL_PLANE_STUDIO_URL", "https://studio.example.org".to_owned()),
    ]);
    let running = started(options).await;
    let admin = running.admin().await;
    let targets = admin.get("targets").await.ok();
    let target = &targets["items"][0];
    assert_eq!((text(target, "name"), &target["baseDomains"]), ("box".to_owned(), &json!(["box.example.com"])));
    let file = enrollment_token_file(&running.state);
    eventually("serve keeps the local agent's token", || async { file.exists() }).await;
    let token = std::fs::read_to_string(&file).unwrap();
    let options = FakeAgentOptions { features: vec!["controlPlaneHosts".to_owned()], ..FakeAgentOptions::default() };
    let mut agent = FakeAgent::enroll(HttpClient::tcp(None, EgressPolicy::open()), token.trim(), options).await.unwrap();
    agent.poll().await.unwrap();
    let hosts = agent.desired().unwrap().control_plane_hosts.clone();
    assert_eq!(hosts, Some(vec!["localhost".to_owned(), "studio.example.org".to_owned()]));
    // Another target's agent is told none.
    let mut other = support::enrolled_agent(&admin, "eu-1", FakeAgentOptions { features: vec!["controlPlaneHosts".to_owned()], ..FakeAgentOptions::default() }).await;
    other.poll().await.unwrap();
    assert_eq!(other.desired().unwrap().control_plane_hosts, None);
    // Started again with another name, it makes none: one target is local.
    let state = running.state.clone();
    let kept = running.killed().await;
    let mut again = Options::on(None);
    again.state = Some(state);
    again.variables.push(("TELO_CONTROL_PLANE_LOCAL_TARGET", "other".to_owned()));
    let running = started(again).await;
    let listed = running.admin().await.get("targets").await.ok();
    let mut names: Vec<String> = listed["items"].as_array().unwrap().iter().map(|item| text(item, "name")).collect();
    names.sort();
    assert_eq!(names, ["box", "eu-1"]);
    drop(kept);
}

/// A plain ustar archive, as a bundle is.
fn ustar(entries: &[(String, Vec<u8>)]) -> Vec<u8> {
    let mut tar = Vec::new();
    for (name, content) in entries {
        let mut header = [0u8; 512];
        header[..name.len()].copy_from_slice(name.as_bytes());
        header[100..107].copy_from_slice(b"0000644");
        header[124..135].copy_from_slice(format!("{:011o}", content.len()).as_bytes());
        header[136..147].copy_from_slice(b"00000000000");
        header[156] = b'0';
        header[257..263].copy_from_slice(b"ustar\0");
        header[263..265].copy_from_slice(b"00");
        header[148..156].copy_from_slice(b"        ");
        let sum: u32 = header.iter().map(|byte| u32::from(*byte)).sum();
        header[148..155].copy_from_slice(format!("{sum:06o}\0").as_bytes());
        tar.extend_from_slice(&header);
        tar.extend_from_slice(content);
        tar.resize(tar.len().div_ceil(512) * 512, 0);
    }
    tar.resize(tar.len() + 1024, 0);
    tar
}

fn sha256(bytes: &[u8]) -> String {
    fingerprint(bytes)
}

const COMPOSE: &[u8] = b"name: telo-control-plane\n";
const WRAPPER: &[u8] = b"#!/bin/sh\n";
const NOTICES: &[u8] = b"Telo control plane: third-party software\n";

/// A bundle holding the control plane's release `version`, whose Compose file is `compose` while the signed one
/// is [`COMPOSE`].
fn bundle(directory: &Path, version: &str, compose: &[u8]) -> std::path::PathBuf {
    use telo_control_plane::release_files::{RELEASE_ARTIFACT_TYPE, TITLE_ANNOTATION};
    let image = format!("sha256:{}", sha256(version.as_bytes()));
    let file =
        |name: &str, bytes: &[u8]| json!({ "name": name, "role": name, "bytes": bytes.len(), "sha256": sha256(bytes) });
    let payload = json!({
        "release": 1, "product": "control-plane", "version": version, "publishedAt": "2026-12-01T10:00:00Z",
        "images": [{
            "role": "control-plane", "repository": "docker.io/telorun/control-plane", "tag": version, "digest": image,
            "platforms": [{ "os": "linux", "arch": "amd64", "libc": "musl", "digest": image }],
        }],
        "files": [file("compose.yaml", COMPOSE), file("telo-control-plane", WRAPPER), file("THIRD_PARTY_NOTICES", NOTICES)],
        "agentGenerations": [1],
    });
    let release = support::sign_release_payload(&payload.to_string()).into_bytes();
    let keys = support::release_keys();
    let mut blobs: Vec<Vec<u8>> = vec![release, keys, compose.to_vec(), WRAPPER.to_vec(), NOTICES.to_vec()];
    let layer = |bytes: &Vec<u8>, title: Option<&str>| {
        let mut layer = json!({ "mediaType": "application/octet-stream", "digest": format!("sha256:{}", sha256(bytes)), "size": bytes.len() });
        if let Some(title) = title {
            layer["annotations"] = json!({ TITLE_ANNOTATION: title });
        }
        layer
    };
    let layers = vec![
        layer(&blobs[0], None),
        layer(&blobs[1], None),
        layer(&blobs[2], Some("compose.yaml")),
        layer(&blobs[3], Some("telo-control-plane")),
        layer(&blobs[4], Some("THIRD_PARTY_NOTICES")),
    ];
    let artifact = json!({
        "schemaVersion": 2, "mediaType": "application/vnd.oci.image.manifest.v1+json",
        "artifactType": RELEASE_ARTIFACT_TYPE, "layers": layers,
        "config": { "mediaType": "application/vnd.oci.empty.v1+json", "digest": "sha256:44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a", "size": 2 },
    })
    .to_string()
    .into_bytes();
    // An image beside it, which is not read.
    let other = json!({ "schemaVersion": 2, "mediaType": "application/vnd.oci.image.manifest.v1+json", "layers": [] })
        .to_string()
        .into_bytes();
    let index = json!({ "schemaVersion": 2, "manifests": [
        { "digest": format!("sha256:{}", sha256(&other)), "size": other.len() },
        { "digest": format!("sha256:{}", sha256(&artifact)), "size": artifact.len() },
    ]});
    blobs.push(artifact);
    blobs.push(other);
    let mut entries = vec![
        ("oci-layout".to_owned(), br#"{"imageLayoutVersion":"1.0.0"}"#.to_vec()),
        ("index.json".to_owned(), index.to_string().into_bytes()),
    ];
    for blob in blobs {
        entries.push((format!("blobs/sha256/{}", sha256(&blob)), blob));
    }
    let path = directory.join(format!("telo-control-plane-{version}-linux-amd64.tar"));
    std::fs::write(&path, ustar(&entries)).unwrap();
    path
}

#[test]
fn a_release_is_laid_down_only_as_its_signature_says_and_one_rename_makes_it_current() {
    use telo_control_plane::release_files::{activate, from_bundle, lay_down, remove, Fetched};
    use telo_control_plane::VERSION;
    let directory = tempfile::tempdir().unwrap();
    let into = directory.path().join("opt");
    let refused = |version: &str, compose: &[u8]| {
        let (found, published) = from_bundle(&bundle(directory.path(), version, compose)).unwrap();
        assert_eq!(found, version);
        lay_down(&into, version, published).unwrap_err().code
    };
    assert_eq!(refused("0.0.1", COMPOSE), Some("release_older"));
    assert_eq!(refused("98.0.0", b"name: altered\n"), Some("release_signature_invalid"));
    assert!(!into.join("releases/98.0.0").exists(), "a refused release lays nothing down");
    for version in [VERSION, "98.0.0", "99.0.0"] {
        let (_, published) = from_bundle(&bundle(directory.path(), version, COMPOSE)).unwrap();
        let fetched = lay_down(&into, version, published).unwrap();
        let image = format!("docker.io/telorun/control-plane@sha256:{}", sha256(version.as_bytes()));
        assert_eq!(fetched, Fetched { version: version.to_owned(), images: vec![image] });
    }
    let laid = into.join("releases/99.0.0");
    assert_eq!(std::fs::read(laid.join("compose.yaml")).unwrap(), COMPOSE);
    assert_eq!(std::fs::metadata(laid.join("telo-control-plane")).unwrap().permissions().mode() & 0o777, 0o755);
    assert_eq!(std::fs::read(laid.join("THIRD_PARTY_NOTICES")).unwrap(), NOTICES);
    for name in ["release.dsse.json", "release-keys.dsse.json"] {
        assert!(laid.join(name).is_file(), "{name}");
    }
    assert_eq!(activate(&into, VERSION).unwrap(), None);
    assert_eq!(activate(&into, "98.0.0").unwrap().as_deref(), Some(VERSION));
    assert_eq!(activate(&into, "99.0.0").unwrap().as_deref(), Some("98.0.0"));
    assert_eq!(std::fs::read_link(into.join("current")).unwrap(), Path::new("releases/99.0.0"));
    let mut kept: Vec<String> = std::fs::read_dir(into.join("releases"))
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect();
    kept.sort();
    assert_eq!(kept, ["98.0.0", "99.0.0"], "the two newest are kept");
    // Putting an upgrade back.
    assert_eq!(activate(&into, "98.0.0").unwrap().as_deref(), Some("99.0.0"));
    assert!(activate(&into, "97.0.0").is_err(), "a release not laid down is not made current");
    let state = directory.path().join("state");
    std::fs::create_dir_all(state.join("db")).unwrap();
    remove(&into, Some(&state)).unwrap();
    assert_eq!(std::fs::read_dir(&into).unwrap().count() + std::fs::read_dir(&state).unwrap().count(), 0);
}

#[tokio::test]
async fn no_target_of_another_machine_holds_the_studio_host_while_the_installation_authority_signs() {
    let studio = "studio.apps.lab.internal";
    let variables = vec![("TELO_CONTROL_PLANE_STUDIO_URL", format!("https://{studio}"))];
    let running = started(Options { public_url: Some(PRIVATE), variables, ..Options::default() }).await;
    let (admin, store) = (running.admin().await, &running.host.store);
    let made = admin.post("targets", json!({ "name": "eu-0", "baseDomains": ["eu0.internal", studio] })).await;
    assert_eq!(made.refused().0, 422);
    assert_eq!(made.body["errors"][0]["pointer"], json!("/body/baseDomains/1"));
    assert!(made.body["errors"][0]["message"].as_str().unwrap().contains(studio));
    // Held under a named authority, going back to the installation's own is refused.
    let remote = support::enrolled(store, &admin, "eu-1").await;
    let theirs = started(Options { public_url: Some(PRIVATE), ..Options::default() }).await;
    let theirs = String::from_utf8(served(&theirs.address).await.1).unwrap();
    set_address_certificates(store, &theirs).await.unwrap_or_else(|refusal| panic!("{refusal}"));
    let path = format!("targets/{remote}");
    let version = admin.get(&path).await.ok()["version"].to_string();
    let headers = [("if-match", format!("\"{version}\""))];
    let headers = headers.each_ref().map(|(name, value)| (*name, value.as_str()));
    admin.json(Method::PATCH, &path, &headers, json!({ "baseDomains": [studio] })).await.ok();
    let refused = unset_address_certificates(store, &running.host.tokens, running.host.studio.url.as_deref()).await.unwrap_err();
    assert!(refused.to_string().contains(studio), "{refused}");
}

fn restarted(state: &Path, studio: &str) -> Options {
    let variables =
        vec![("TELO_CONTROL_PLANE_ENCRYPTION_KEY", ENCRYPTION_KEY.to_owned()), ("TELO_CONTROL_PLANE_STUDIO_URL", studio.to_owned())];
    Options { public_url: Some(PRIVATE), state: Some(state.to_owned()), variables, ..Options::default() }
}

fn with_key(state: &Path) -> Options {
    let variables = vec![("TELO_CONTROL_PLANE_ENCRYPTION_KEY", ENCRYPTION_KEY.to_owned())];
    Options { public_url: Some(PRIVATE), state: Some(state.to_owned()), variables, ..Options::default() }
}

#[tokio::test]
async fn a_studio_url_named_after_a_target_holds_its_host_or_a_label_refuses_the_start() {
    use telo_control_plane::{in_write, values};
    let studio = "studio.apps.lab.internal";
    let url = format!("https://{studio}");

    // A target of another machine already holds the Studio's host as a base domain.
    let directory = support::state_dir();
    let running = started(with_key(directory.path())).await;
    let admin = running.admin().await;
    let made = admin.post("targets", json!({ "name": "eu-1", "baseDomains": [studio] })).await;
    assert_eq!(made.status, 201, "{}", made.body);
    stopped(running).await;
    let refused = Running::start(restarted(directory.path(), &url)).await.err().expect("the start is refused");
    assert!(refused.to_string().contains(studio), "{refused}");

    // An environment, session, share or edge already holds the Studio host's first label.
    let directory = support::state_dir();
    let running = started(with_key(directory.path())).await;
    let admin = running.admin().await;
    let target = text(&admin.post("targets", json!({ "name": "eu-2" })).await.ok(), "id");
    let kept: Result<u64, telo_control_plane::error::Failure> = in_write!(&running.host.store, tx => {
        tx.run("INSERT INTO labels (label, created_at) VALUES ('studio', 1) ON CONFLICT (label) DO NOTHING", values![]).await?;
        tx.run("DELETE FROM edge_labels WHERE target_id = ?", values![&target]).await?;
        tx.run("INSERT INTO edge_labels (target_id, label, created_at) VALUES (?, 'studio', 1)", values![&target]).await
    });
    assert_eq!(kept.unwrap(), 1);
    stopped(running).await;
    let refused = Running::start(restarted(directory.path(), &url)).await.err().expect("the start is refused");
    let refused = refused.to_string();
    assert!(refused.contains("studio") && refused.contains("a target's edge"), "{refused}");
}

#[tokio::test]
async fn an_intermediate_is_signed_again_when_the_studio_url_makes_it_exclude_another_host() {
    use telo_control_plane::edge_intermediates::{of_target, take_request, tend};
    use telo_control_plane::model::placements::any_target_by_id;
    use telo_control_plane::{in_read, in_write};

    let directory = support::state_dir();
    let running = started(with_key(directory.path())).await;
    let (admin, host) = (running.admin().await, &running.host);
    let remote = text(&admin.post("targets", json!({ "name": "eu-1", "baseDomains": ["apps.lab.internal"] })).await.ok(), "id");
    let report = asking(&rcgen::KeyPair::generate().unwrap());
    let taken: Result<(), telo_control_plane::error::Failure> = in_write!(&host.store, tx => {
        let target = any_target_by_id(&tx, &remote).await?.unwrap();
        take_request(&tx, host, &target, &report).await
    });
    taken.unwrap();
    let head = |running: &Running| {
        let (host, remote) = (std::sync::Arc::clone(&running.host), remote.clone());
        async move {
            let read: Result<Option<Value>, telo_control_plane::error::Failure> =
                in_read!(&host.store, tx => of_target(&tx, &host, &remote).await);
            text(&read.unwrap().expect("an intermediate"), "certificate")
        }
    };
    let before = head(&running).await;
    stopped(running).await;

    // Restarted with a Studio below the base domain: nothing is signed for it, the next tend signs again.
    let running = started(restarted(directory.path(), &format!("https://studio.apps.lab.internal"))).await;
    assert_eq!(head(&running).await, before);
    tend(&running.host, "test").await.unwrap();
    assert_ne!(head(&running).await, before);
}
