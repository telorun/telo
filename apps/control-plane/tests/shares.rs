//! Shares: the runner protocol's `/runner/v1/shares` and its refusals, held to the protocol's schema; when shares
//! are offered; where a share's hosts lead and how they move off a relay that went; and the retention.

mod support;

use std::time::Duration;

use serde_json::{json, Value};
use support::holder::Holder;
use support::runner_schema::conforms;
use support::{enrolled_agent, released, text, Client, Options, Running};
use telo_agent_protocol::fake_agent::{FakeAgent, FakeAgentOptions};
use telo_agent_protocol::{Capability, CapabilityStatus, DesiredShare, SessionRouteState};
use telo_control_plane::bounds::{SECOND, SHARE_RETENTION_SECONDS};
use telo_control_plane::model::shares::{connect, register_relay, take_ports, tend, Connect, Connected, SharedPort};
use telo_control_plane::{in_read, in_write, values};
use telorun_http_transport::http::{Method, Request};
use telorun_http_transport::Body;

/// A fake agent whose machine routes shares.
fn sharing_agent() -> FakeAgentOptions {
    let mut options = FakeAgentOptions { features: vec!["shares".into()], ..FakeAgentOptions::default() };
    let available = Capability { status: CapabilityStatus::Available, code: None, message: "wildcard".into() };
    options.facts.capabilities.insert("shares".into(), available);
    options
}

async fn started(options: Options) -> Running {
    let running = Running::start(options).await.unwrap_or_else(|refusal| panic!("{refusal}"));
    released(&running.host.store, "0.150.0").await;
    running
}

/// A relay replica of `target` at `address`, as one registers itself; its id.
async fn relay(running: &Running, target: &str, address: &str) -> String {
    let address = address.parse().unwrap();
    in_write!(&running.host.store, tx => register_relay(&tx, address, target).await).unwrap()
}

async fn capabilities(running: &Running) -> Value {
    let url = format!("{}/runner/v1/capabilities", running.address);
    Client::of(&running.address).send(Request::get(url).body(Body::empty()).unwrap()).await.ok()
}

async fn share(holder: &Holder, name: &str) -> support::Answered {
    let answered = holder.call(Method::POST, "shares", Some(json!({ "name": name, "application": "Shop" }))).await;
    conforms("POST /v1/shares", &answered);
    answered
}

fn shared(port: u16) -> SharedPort {
    SharedPort { port, hosts: Vec::new() }
}

/// Reads what is wanted, and reports.
async fn step(agent: &mut FakeAgent) {
    tokio::time::timeout(Duration::from_secs(10), agent.poll()).await.expect("a poll").unwrap();
    agent.report().await.unwrap();
}

fn upstream_of(agent: &FakeAgent, id: &str) -> (String, Vec<String>) {
    match agent.share(id) {
        Some(DesiredShare::Present(present)) => (present.upstream.clone(), present.hosts.clone()),
        other => panic!("{other:?}"),
    }
}

/// The shares' round, once no other holder has its lease.
async fn tended(running: &Running) {
    for _ in 0..200 {
        let held = in_read!(&running.host.store, tx => {
            tx.exists("SELECT 1 AS found FROM leases WHERE name = 'shares' AND expires_at > ?", values![tx.now]).await
        })
        .unwrap();
        if !held {
            return tend(&running.host, "a test").await.unwrap();
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("the shares' lease stayed held");
}

#[tokio::test]
async fn shares_are_offered_only_while_a_live_relay_serves_a_target_that_routes_them() {
    let mut options = Options::default();
    options.variables.push(("TELO_CONTROL_PLANE_MAX_CONNECTED_SHARES_PER_OWNER", "3".into()));
    let running = started(options).await;
    let admin = running.admin().await;
    let agent = enrolled_agent(&admin, "eu-1", sharing_agent()).await;
    let ana = Holder::of(&running, "ana@example.com").await;
    assert_eq!(capabilities(&running).await["features"].get("shares"), None);
    let refused = share(&ana, "shop").await;
    assert_eq!(refused.refused(), (404, "feature_unsupported"));
    assert_eq!(
        refused.body["detail"],
        "No share relay runs for this control plane. Its operator starts one with `telo-control-plane relay`."
    );
    let listed = ana.call(Method::GET, "shares", None).await;
    conforms("GET /v1/shares", &listed);
    assert_eq!(listed.refused(), (404, "feature_unsupported"));
    relay(&running, agent.target_id(), "10.0.3.7:8443").await;
    assert_eq!(
        capabilities(&running).await["features"]["shares"],
        json!({ "maxPerOwner": 10, "maxConnectedPerOwner": 3, "retentionSeconds": SHARE_RETENTION_SECONDS })
    );
    // A relay's lease lapses with nobody renewing it.
    running.forward(16 * SECOND);
    assert_eq!(capabilities(&running).await["features"].get("shares"), None);
}

#[tokio::test]
async fn a_share_is_got_or_made_by_name_listed_and_deleted_and_each_refusal_says_what_to_do() {
    let running = started(Options::default()).await;
    let admin = running.admin().await;
    let mut agent = enrolled_agent(&admin, "eu-1", sharing_agent()).await;
    let target = agent.target_id().to_owned();
    relay(&running, &target, "10.0.3.7:8443").await;
    let (ana, bo) = (Holder::of(&running, "ana@example.com").await, Holder::of(&running, "bo@example.com").await);

    let url = format!("{}/runner/v1/shares", running.address);
    let none = Client::of(&running.address).send(Request::get(&url).body(Body::empty()).unwrap()).await;
    conforms("GET /v1/shares", &none);
    assert_eq!(none.refused(), (401, "session_auth_required"));
    let shaped = ana.call(Method::POST, "shares", Some(json!({ "name": "shop", "extra": 1 }))).await;
    conforms("POST /v1/shares", &shaped);
    assert_eq!(shaped.refused(), (400, "validation_failed"));
    let pointers: Vec<&Value> = shaped.body["errors"].as_array().unwrap().iter().map(|error| &error["pointer"]).collect();
    assert_eq!(pointers, [&json!("/body/application"), &json!("/body/extra")]);

    let made = share(&ana, "shop").await;
    assert_eq!(made.status, 201);
    let id = text(&made.body, "id");
    assert!(id.len() == 12 && id.bytes().all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit()), "{id}");
    assert_eq!(
        made.body,
        json!({
            "id": id, "name": "shop", "application": "Shop",
            "publicUrlTemplate": format!("https://{{port}}-{id}.eu-1.example.com"),
            "publicUrlSecondaryTemplate": format!("https://{{label}}--{{port}}-{id}.eu-1.example.com"),
            "tunnelUrl": format!("wss://{id}.eu-1.example.com/v1/shares/{id}/tunnel"),
        })
    );
    let again = share(&ana, "shop").await;
    assert_eq!((again.status, &again.body), (200, &made.body));
    let labelled = in_read!(&running.host.store, tx => {
        tx.exists("SELECT 1 AS found FROM labels WHERE label = ?", values![&id]).await
    });
    assert!(labelled.unwrap());
    // Its target's agent is sent its tunnel's host, to the relay.
    step(&mut agent).await;
    assert_eq!(upstream_of(&agent, &id), ("10.0.3.7:8443".into(), vec![format!("{id}.eu-1.example.com")]));

    let listed = ana.call(Method::GET, "shares", None).await;
    conforms("GET /v1/shares", &listed);
    assert_eq!(listed.body["shares"][0]["id"], json!(id));
    assert_eq!(listed.body["shares"][0]["connected"], json!(false));
    let foreign = bo.call(Method::DELETE, &format!("shares/{id}"), None).await;
    conforms("DELETE /v1/shares/{id}", &foreign);
    assert_eq!(foreign.refused(), (404, "not_found"));
    assert_eq!(bo.call(Method::GET, "shares", None).await.body["shares"], json!([]));

    for at in 1..10 {
        assert_eq!(share(&ana, &format!("app-{at}")).await.status, 201);
    }
    let full = share(&ana, "one-more").await;
    assert_eq!(full.refused(), (429, "too_many_shares"));
    assert_eq!(
        full.body["detail"],
        "You keep 10 shares, the most this control plane allows. Delete one with `telo shares delete <id>`."
    );

    let deleted = ana.call(Method::DELETE, &format!("shares/{id}"), None).await;
    conforms("DELETE /v1/shares/{id}", &deleted);
    assert_eq!(deleted.status, 204);
    assert_eq!(ana.call(Method::DELETE, &format!("shares/{id}"), None).await.refused(), (404, "not_found"));
    step(&mut agent).await;
    assert!(matches!(agent.share(&id), Some(DesiredShare::Absent(_))), "{:?}", agent.share(&id));
    // Its id is never given again.
    let remade = share(&ana, "shop").await;
    assert_eq!(remade.status, 201);
    assert_ne!(text(&remade.body, "id"), id);

    // Its target serves shares no more while another does: an existing one says so, a new one is made elsewhere.
    let other = enrolled_agent(&admin, "eu-2", sharing_agent()).await;
    running.forward(16 * SECOND);
    relay(&running, other.target_id(), "10.0.4.7:8443").await;
    let gone = share(&ana, "app-1").await;
    assert_eq!(gone.refused(), (409, "share_target_unavailable"));
    let detail = text(&gone.body, "detail");
    assert!(detail.starts_with("eu-1, the target this share is served by, serves shares no more: no share relay serves eu-1."), "{detail}");
    assert!(detail.ends_with("and share again for new addresses."), "{detail}");
    ana.call(Method::DELETE, &format!("shares/{}", text(&remade.body, "id")), None).await;
    let elsewhere = share(&ana, "fresh").await;
    assert!(text(&elsewhere.body, "tunnelUrl").contains(".eu-2.example.com/"), "{}", elsewhere.body);
}

#[tokio::test]
async fn a_share_leads_to_the_least_loaded_relay_and_moves_off_one_whose_lease_lapsed() {
    let running = started(Options::default()).await;
    let admin = running.admin().await;
    let mut agent = enrolled_agent(&admin, "eu-1", sharing_agent()).await;
    let target = agent.target_id().to_owned();
    let ids = [relay(&running, &target, "10.0.3.1:8443").await, relay(&running, &target, "10.0.3.2:8443").await];
    let (first, second) = if ids[0] < ids[1] { (&ids[0], &ids[1]) } else { (&ids[1], &ids[0]) };
    let address = |relay: &String| if relay == &ids[0] { "10.0.3.1:8443" } else { "10.0.3.2:8443" };
    let ana = Holder::of(&running, "ana@example.com").await;
    // Both hold none connected: the first by id; once it holds one, the other.
    let one = text(&share(&ana, "one").await.body, "id");
    let connected = in_write!(&running.host.store, tx => {
        connect(&tx, &running.host.shares, &Connect { share_id: &one, epoch: None, relay_id: first }).await
    });
    assert_eq!(connected.unwrap(), Connected::Connected { epoch: 1 });
    let two = text(&share(&ana, "two").await.body, "id");
    let ported = in_write!(&running.host.store, tx => take_ports(&tx, &one, 1, &[shared(8080), shared(3000)]).await).unwrap();
    assert_eq!(ported, telo_control_plane::model::shares::PortsTaken::Recorded);
    step(&mut agent).await;
    let hosts = vec![format!("{one}.eu-1.example.com"), format!("3000-{one}.eu-1.example.com"), format!("8080-{one}.eu-1.example.com")];
    assert_eq!(upstream_of(&agent, &one), (address(first).to_owned(), hosts.clone()));
    assert_eq!(upstream_of(&agent, &two).0, address(second));

    // The first relay goes; the second renews. The round moves the share's hosts to the second.
    running.forward(16 * SECOND);
    in_write!(&running.host.store, tx => {
        telo_control_plane::model::shares::renew(&tx, second, &[]).await
    })
    .unwrap();
    tended(&running).await;
    step(&mut agent).await;
    assert_eq!(upstream_of(&agent, &one), (address(second).to_owned(), hosts));

    // What its router says of each host is kept on the share.
    agent.script().lock().unwrap().share_routes = SessionRouteState::Unprogrammed;
    agent.report().await.unwrap();
    let routes: String = in_read!(&running.host.store, tx => {
        tx.get("SELECT routes_json FROM shares WHERE id = ?", values![&one]).await?.unwrap().take("routes_json")
    })
    .unwrap();
    let routes: Value = serde_json::from_str(&routes).unwrap();
    assert_eq!(routes[1]["state"], "unprogrammed", "{routes}");
}

#[tokio::test]
async fn a_share_not_connected_for_its_retention_is_deleted_with_its_item_and_its_id_kept() {
    let running = started(Options::default()).await;
    let admin = running.admin().await;
    let mut agent = enrolled_agent(&admin, "eu-1", sharing_agent()).await;
    let target = agent.target_id().to_owned();
    relay(&running, &target, "10.0.3.7:8443").await;
    let ana = Holder::of(&running, "ana@example.com").await;
    let id = text(&share(&ana, "shop").await.body, "id");
    step(&mut agent).await;
    running.forward(SHARE_RETENTION_SECONDS * SECOND - 60 * SECOND);
    tended(&running).await;
    assert!(in_read!(&running.host.store, tx => tx.exists("SELECT 1 AS found FROM shares", values![]).await).unwrap());
    running.forward(60 * SECOND);
    tended(&running).await;
    assert!(!in_read!(&running.host.store, tx => tx.exists("SELECT 1 AS found FROM shares", values![]).await).unwrap());
    step(&mut agent).await;
    assert!(matches!(agent.share(&id), Some(DesiredShare::Absent(_))));
    // Once its agent read the removal, the item goes; the label stays.
    step(&mut agent).await;
    let (item, label) = in_read!(&running.host.store, tx => {
        let item = tx.exists("SELECT 1 AS found FROM desired_items WHERE kind = 'share' AND listed = 1", values![]).await?;
        Ok((item, tx.exists("SELECT 1 AS found FROM labels WHERE label = ?", values![&id]).await?))
    })
    .unwrap();
    assert_eq!((item, label), (false, true));
}
