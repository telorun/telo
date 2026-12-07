//! Addresses, custom domains and volumes, as deployments take them.

mod support;

use serde_json::{json, Value};
use support::dns::Dns;
use support::{contract, eventually, storage, text, Options, Running, Stepped};
use telo_control_plane::bounds::{DAY, MINUTE};
use telo_control_plane::model::domains::tend;
use telo_agent_protocol::fake_agent::FakeAgentOptions;
use telo_agent_protocol::{
    Capability, CapabilityStatus, CertificatePolicy, ListenerScheme, PublicListener, Route, RouteAddress, RouteUse,
};
use telo_control_plane::{in_read, in_write, values};
use telorun_http_transport::http::Method;

fn need(path: &str, kind: &str, parameters: Value) -> Value {
    let field = if kind == "PublicUrl" { "url" } else { "pattern" };
    let env = format!("TELO_NEED_{}__{}", path.to_uppercase(), field.to_uppercase());
    json!({
        "path": path, "type": { "module": "Telo", "name": kind }, "parameters": parameters,
        "fields": { field: { "env": env, "required": true } },
    })
}

fn declaring(of: &Stepped, needs: Vec<Value>) {
    let ports = json!({ "ports": [{ "name": "http", "env": "PORT", "default": 8080, "protocol": "http", "transport": "tcp", "exposure": "network" }] });
    of.agent.script().lock().unwrap().contract = contract(ports, json!({ "needs": needs }));
}

fn site() -> Value {
    need("site", "PublicUrl", json!({ "port": "http", "primary": true, "customDomains": true }))
}

fn admin_need() -> Value {
    need("admin_api", "PublicUrl", json!({ "port": "http" }))
}

async fn started(options: Options) -> Running {
    Running::start(options).await.unwrap_or_else(|refusal| panic!("{refusal}"))
}

async fn base_domains(of: &Stepped, domains: Value) {
    let path = format!("targets/{}", of.agent.target_id());
    let version = of.admin.get(&path).await.ok()["version"].to_string();
    let headers = [("if-match", format!("\"{version}\""))];
    let headers = headers.each_ref().map(|(name, value)| (*name, value.as_str()));
    of.admin.json(Method::PATCH, &path, &headers, json!({ "baseDomains": domains })).await.ok();
}

async fn addresses(of: &Stepped) -> Vec<Value> {
    let path = format!("environments/{}/addresses", of.of.environment);
    of.admin.get(&path).await.ok()["items"].as_array().unwrap().clone()
}

fn hosts(routes: &[Route]) -> Vec<(String, RouteUse, CertificatePolicy)> {
    let at = |route: &Route| match &route.at {
        RouteAddress::Host(at) => at.host.clone(),
        RouteAddress::Port(at) => at.port.to_string(),
        RouteAddress::Other(other) => panic!("{other:?}"),
    };
    let mut found: Vec<_> =
        routes.iter().map(|route| (at(route), route.r#use.clone(), route.certificate.clone())).collect();
    found.sort_by(|left, right| left.0.cmp(&right.0));
    found
}

fn routed(host: &str, r#use: RouteUse, certificate: CertificatePolicy) -> (String, RouteUse, CertificatePolicy) {
    (host.to_owned(), r#use, certificate)
}

#[tokio::test]
async fn every_public_need_has_an_address_of_the_target_s_base_domain() {
    let running = Running::sqlite().await;
    let mut facts = FakeAgentOptions::default();
    facts.facts.certificate_hosts = vec!["*.machine.example.com".into()];
    facts.facts.refused_hosts = vec!["*.forbidden.example.com".into()];
    let mut of = Stepped::start(&running, facts).await;
    declaring(&of, vec![site(), admin_need()]);
    let made = of.deploy("one").await;
    assert_eq!(text(&made, "status"), "healthy", "{made}");
    let label = text(&of.environment().await, "label");
    let base = "machine.example.com";
    assert_eq!(
        hosts(&of.present().routes),
        [
            routed(&format!("{label}--admin-api.{base}"), RouteUse::Address, CertificatePolicy::Acme),
            routed(&format!("{label}.{base}"), RouteUse::Address, CertificatePolicy::Acme),
        ]
    );
    let sent = of.present().deployment.as_ref().unwrap();
    let url = sent.environment.iter().find(|variable| variable.name == "TELO_NEED_SITE__URL").unwrap();
    assert!(format!("{url:?}").contains(&format!("https://{label}.{base}")), "{url:?}");
    let shown = addresses(&of).await;
    assert_eq!(
        (&shown[1]["need"], &shown[1]["value"], &shown[1]["wanted"]["value"], &shown[1]["routing"]),
        (
            &json!("site"),
            &json!(format!("https://{label}.{base}")),
            &json!(format!("https://{label}.{base}")),
            &json!("routed")
        )
    );
    assert_eq!(of.environment().await["url"], format!("https://{label}.{base}"));
    // A family of hosts where no certificate can cover it is said before anything changes.
    declaring(&of, vec![site(), need("tenants", "PublicHostPattern", json!({ "port": "http" }))]);
    let refused = of.deploy("two").await;
    assert_eq!((text(&refused, "status"), &refused["error"]["code"]), ("failed".into(), &json!("routing_unavailable")));
    assert_eq!(of.environment().await["currentDeploymentId"], made["id"]);
}

#[tokio::test]
async fn addresses_are_written_as_the_edge_answers_and_rolled_out_when_it_answers_elsewhere() {
    let running = Running::sqlite().await;
    let mut facts = FakeAgentOptions::default();
    // A loopback edge, as on one computer: plain HTTP on its own port.
    facts.facts.routing_addresses = None;
    facts.facts.public_listener = Some(PublicListener { scheme: ListenerScheme::Http, port: 7700 });
    let mut of = Stepped::start(&running, facts).await;
    base_domains(&of, json!(["apps.localhost"])).await;
    declaring(&of, vec![site()]);
    let one = of.deploy("one").await;
    assert_eq!(text(&one, "status"), "healthy", "{one}");
    let label = text(&of.environment().await, "label");
    let sent = of.present().deployment.as_ref().unwrap();
    let url = sent.environment.iter().find(|variable| variable.name == "TELO_NEED_SITE__URL").unwrap();
    assert!(format!("{url:?}").contains(&format!("\"http://{label}.apps.localhost:7700\"")), "{url:?}");
    assert_eq!(addresses(&of).await[0]["value"], format!("http://{label}.apps.localhost:7700"));

    // Started again on another edge port: every address is rolled out to it.
    of.agent.facts.public_listener = Some(PublicListener { scheme: ListenerScheme::Http, port: 8700 });
    of.agent.step().await.unwrap();
    let path = format!("environments/{}", of.of.environment);
    let latest = text(&of.admin.get(&path).await.ok(), "latestDeploymentId");
    assert_ne!(latest, text(&one, "id"));
    let carried = of.admin.get(&format!("deployments/{latest}")).await.ok();
    assert_eq!((&carried["trigger"], &carried["version"]), (&json!("addresses"), &one["version"]));
    let carried = of.settle(&carried).await;
    assert_eq!(text(&carried, "status"), "healthy", "{carried}");
    assert_eq!(addresses(&of).await[0]["value"], format!("http://{label}.apps.localhost:8700"));
}

#[tokio::test]
async fn without_a_base_domain_an_address_is_a_port_of_the_machine() {
    let running = Running::sqlite().await;
    let mut facts = FakeAgentOptions::default();
    facts.facts.routing_addresses = Some(vec!["203.0.113.7".into()]);
    let mut of = Stepped::start(&running, facts).await;
    base_domains(&of, json!([])).await;
    declaring(&of, vec![site(), admin_need()]);
    let made = of.deploy("one").await;
    assert_eq!(text(&made, "status"), "healthy", "{made}");
    let first = hosts(&of.present().routes);
    assert_eq!(
        first,
        [
            routed("20000", RouteUse::Address, CertificatePolicy::Internal),
            routed("20001", RouteUse::Address, CertificatePolicy::Internal),
        ]
    );
    let shown = addresses(&of).await;
    assert!(shown.iter().all(|address| text(address, "value").starts_with("https://203.0.113.7:2000")), "{shown:?}");
    // They are the environment's for its life.
    declaring(&of, vec![admin_need()]);
    of.deploy("two").await;
    declaring(&of, vec![site(), admin_need()]);
    of.deploy("three").await;
    assert_eq!(hosts(&of.present().routes), first);
    let mut unrouted = of.agent.facts.clone();
    unrouted.routing_addresses = None;
    of.agent.facts = unrouted;
    of.agent.step().await.unwrap();
    // Behind the operator's own proxy there is no address to give.
    declaring(&of, vec![site(), admin_need()]);
    let refused = of.deploy("four").await;
    assert_eq!(refused["error"]["code"], "routing_unavailable", "{refused}");
}

#[tokio::test]
async fn a_target_that_answers_hosts_only_gives_no_port_of_the_machine() {
    let running = Running::sqlite().await;
    let mut facts = FakeAgentOptions::default();
    facts.facts.routing_addresses = Some(vec!["203.0.113.7".into()]);
    let hosts_only = "A cluster answers hosts only: give the target a base domain.";
    let unavailable = Capability {
        status: CapabilityStatus::Unavailable,
        code: Some("routing_unavailable".into()),
        message: hosts_only.into(),
    };
    facts.facts.capabilities.insert("machinePorts".into(), unavailable);
    let mut of = Stepped::start(&running, facts).await;
    base_domains(&of, json!([])).await;
    declaring(&of, vec![site(), admin_need()]);
    let refused = of.deploy("one").await;
    // Both steps that address it are named: no failed deployment is tried again.
    let detail = format!("{hosts_only} Give the target a base domain, then deploy again.");
    assert_eq!(refused["error"]["code"], "routing_unavailable", "{refused}");
    assert_eq!(refused["error"]["detail"], format!("site: {detail}"), "{refused}");
    let shown = addresses(&of).await;
    assert!(shown.iter().all(|address| address["wanted"]["error"]["detail"] == detail), "{shown:?}");
    let store = &running.host.store;
    let count = move |table: &'static str| async move {
        let counted: Result<i64, telo_control_plane::error::Failure> = in_read!(store, tx => {
            tx.get(&format!("SELECT count(*) AS found FROM {table}"), values![]).await?.unwrap().take("found")
        });
        counted.unwrap()
    };
    assert_eq!(count("address_ports").await, 0);
    let deployments = count("deployments").await;
    // A base domain gives each need its host at once, as the address the next deployment is given: none is made by
    // itself, and the host is shown given to none and not routed.
    base_domains(&of, json!(["apps.example.com"])).await;
    let label = text(&of.environment().await, "label");
    let shown = addresses(&of).await;
    assert_eq!(shown[1]["wanted"], json!({ "value": format!("https://{label}.apps.example.com"), "error": null }));
    assert_eq!((&shown[1]["value"], &shown[1]["routing"]), (&json!(null), &json!("unknown")), "{shown:?}");
    assert_eq!(count("deployments").await, deployments);
    let made = of.deploy("two").await;
    assert_eq!(text(&made, "status"), "healthy", "{made}");
}

#[tokio::test]
async fn a_domain_is_proven_assigned_and_rolled_out() {
    let dns = Dns::start().await;
    let running = started(Options { resolver: Some(dns.resolver.clone()), ..Options::default() }).await;
    let mut facts = FakeAgentOptions::default();
    facts.facts.routing_addresses = Some(vec!["203.0.113.7".into(), "2001:db8::1".into()]);
    let mut of = Stepped::start(&running, facts).await;
    let client = of.admin.clone();
    declaring(&of, vec![site(), admin_need()]);
    let one = of.deploy("one").await;
    let label = text(&of.environment().await, "label");
    let path = format!("environments/{}", of.of.environment);
    let domain = |name: &str, assign: Value| {
        let (admin, path) = (client.clone(), format!("{path}/domains"));
        let body = json!({ "domain": name, "assign": assign });
        async move { admin.post(&path, body).await }
    };
    for (name, code) in [
        ("shop.machine.example.com", "address_in_use"),
        ("localhost", "validation_failed"),
        ("203.0.113.7", "validation_failed"),
    ] {
        assert_eq!(domain(name, json!({ "use": "address" })).await.refused().1, code, "{name}");
    }
    let shop = domain("shop.example.org", json!({ "use": "address" })).await.ok();
    assert_eq!(domain("shop.example.org", json!({ "use": "address" })).await.refused(), (409, "address_in_use"));
    assert_eq!((&shop["verified"], &shop["assignment"]["need"]), (&json!(false), &json!("site")));
    let named = format!("{path}/domains/{}", text(&shop, "id"));
    let connect = of.admin.get(&format!("{named}/connect")).await.ok();
    let records: Vec<_> = connect["records"].as_array().unwrap().iter().map(|record| text(record, "type")).collect();
    // Checked before it was answered: no zone's apex, so a CNAME follows the app wherever it runs.
    assert_eq!(records, ["TXT", "CNAME"]);
    assert_eq!(connect["records"][1]["value"], json!(format!("{label}.machine.example.com")));
    let checked = of.admin.post(&format!("{named}/verify"), json!({})).await.ok();
    assert_eq!((&checked["verified"], &checked["lastCheck"]["code"]), (&json!(false), &json!("record_missing")));
    dns.prove(&json!({ "challenge": { "name": shop["challenge"]["name"], "value": "telo-verify=another" } }));
    let checked = of.admin.post(&format!("{named}/verify"), json!({})).await.ok();
    assert_eq!(checked["lastCheck"]["code"], "record_mismatch");
    // Nobody asks: it is found by itself, and its address rolled out.
    dns.prove(&shop);
    running.forward(MINUTE);
    tend(&running.host, "a test").await.unwrap();
    let current = || {
        let (admin, path) = (client.clone(), path.clone());
        async move { text(&admin.get(&path).await.ok(), "latestDeploymentId") }
    };
    eventually("the domain is proven", || {
        let current = current();
        let one = text(&one, "id");
        async move { current.await != one }
    })
    .await;
    let carried = of.admin.get(&format!("deployments/{}", current().await)).await.ok();
    assert_eq!((&carried["trigger"], &carried["version"]), (&json!("addresses"), &one["version"]));
    let carried = of.settle(&carried).await;
    assert_eq!(text(&carried, "status"), "healthy", "{carried}");
    assert_eq!(addresses(&of).await[1]["value"], "https://shop.example.org");
    let routes = hosts(&of.present().routes);
    assert!(routes.contains(&routed("shop.example.org", RouteUse::Address, CertificatePolicy::Acme)), "{routes:?}");

    // One more domain of the need is routed in place: no rollout.
    let www = domain("www.example.org", json!({ "use": "extra", "need": "site" })).await.ok();
    let refused = domain("no.example.org", json!({ "use": "extra", "need": "admin_api" })).await;
    assert_eq!(refused.refused(), (422, "domain_not_assignable"));
    assert_eq!(refused.body["errors"][0]["code"], "custom_domains_not_declared");
    dns.prove(&www);
    of.admin.post(&format!("{path}/domains/{}/verify", text(&www, "id")), json!({})).await.ok();
    of.catch_up().await;
    let present = of.present();
    assert_eq!(present.deployment.as_ref().unwrap().id, text(&carried, "id"));
    let routes = hosts(&present.routes);
    assert!(routes.contains(&routed("www.example.org", RouteUse::Extra, CertificatePolicy::Acme)), "{routes:?}");

    // A need's names by hand: what is not the environment's is refused, a free name of the base domain is not.
    let put = |body: Value| {
        let (admin, path) = (client.clone(), format!("{path}/addresses/site"));
        async move { admin.json(Method::PUT, &path, &[], body).await }
    };
    let refused = put(json!({ "domain": "elsewhere.example.org", "extraDomains": [] })).await;
    assert_eq!(
        (refused.refused(), &refused.body["errors"][0]["pointer"]),
        ((422, "domain_not_assignable"), &json!("/body/domain"))
    );
    let other = client.post(&format!("{path}/domains"), json!({ "domain": "other.example.org" })).await.ok();
    let refused = put(json!({ "domain": other["domain"], "extraDomains": [] })).await;
    assert_eq!(refused.body["errors"][0]["code"], "domain_unverified");
    // A label an operator reserved, as a runner's id is: none of its hosts is a name to claim, its port hosts included.
    in_write!(&running.host.store, tx => {
        telo_control_plane::model::labels::reserve(&tx, &["q7m2x9k4p1z8".to_owned()]).await
    })
    .unwrap();
    for taken in ["q7m2x9k4p1z8", "8080-q7m2x9k4p1z8", "admin--8080-q7m2x9k4p1z8"] {
        let refused = put(json!({ "domain": format!("{taken}.machine.example.com"), "extraDomains": [] })).await;
        assert_eq!(refused.refused(), (409, "address_in_use"), "{taken}");
    }
    put(json!({ "domain": "fresh.machine.example.com", "extraDomains": ["www.example.org"] })).await.ok();
    let fresh = of.admin.get(&format!("deployments/{}", current().await)).await.ok();
    assert_eq!(text(&of.settle(&fresh).await, "status"), "healthy");
    assert_eq!(addresses(&of).await[1]["value"], "https://fresh.machine.example.com");
    assert_eq!(of.admin.delete(&named).await.status, 204);
    // Back to its own.
    put(json!({ "domain": null, "extraDomains": [] })).await.ok();
    let back = of.admin.get(&format!("deployments/{}", current().await)).await.ok();
    of.settle(&back).await;
    assert_eq!(addresses(&of).await[1]["value"], format!("https://{label}.machine.example.com"));
    // One nobody proves is gone after a week.
    running.forward(8 * DAY);
    tend(&running.host, "a test").await.unwrap();
    eventually("the unproven domain is gone", || {
        let (admin, path) = (client.clone(), format!("{path}/domains/{}", text(&other, "id")));
        async move { admin.get(&path).await.status == 404 }
    })
    .await;
}

#[tokio::test]
async fn a_base_domain_is_one_target_s_and_stays_while_anything_is_under_it() {
    let running = Running::sqlite().await;
    let mut of = Stepped::start(&running, FakeAgentOptions::default()).await;
    let client = of.admin.clone();
    declaring(&of, vec![site()]);
    of.deploy("one").await;
    let base = of.admin.get("base-domains").await.ok()["items"][0].clone();
    assert_eq!((&base["domain"], &base["targetIds"][0]), (&json!("machine.example.com"), &json!(of.agent.target_id())));
    let post = |domain: &str| {
        let (admin, body) = (client.clone(), json!({ "domain": domain }));
        async move { admin.post("base-domains", body).await }
    };
    assert_eq!(post("machine.example.com").await.refused(), (409, "base_domain_in_use"));
    assert_eq!(post("deeper.machine.example.com").await.refused(), (409, "base_domain_in_use"));
    let free = post("apps.example.net").await.ok();
    let of_base = format!("base-domains/{}", text(&base, "id"));
    assert_eq!(of.admin.delete(&of_base).await.refused(), (409, "base_domain_in_use"));
    base_domains(&of, json!(["apps.example.net"])).await;
    // What runs keeps the address it was given.
    assert_eq!(of.admin.delete(&of_base).await.refused(), (409, "base_domain_in_use"));
    let two = of.deploy("two").await;
    assert_eq!(text(&two, "status"), "healthy", "{two}");
    let given = of.agent.observed().unwrap().environments[0].routes.clone();
    assert!(format!("{given:?}").contains(".apps.example.net"), "{given:?}");
    assert_eq!(of.admin.delete(&of_base).await.status, 204);
    assert_eq!(
        of.admin.delete(&format!("base-domains/{}", text(&free, "id"))).await.refused(),
        (409, "base_domain_in_use")
    );
}

fn directory(path: &str, access: &str) -> Value {
    json!({ "path": path, "type": { "module": "Telo", "name": "DurableDirectory" }, "parameters": { "access": access, "size": "512Mi" }, "fields": {} })
}

#[tokio::test]
async fn a_volume_outlives_the_version_that_made_it() {
    let running = Running::sqlite().await;
    let mut facts = FakeAgentOptions::default();
    facts.facts.storage_offerings = storage();
    let mut of = Stepped::start(&running, facts).await;
    let client = of.admin.clone();
    let path = format!("environments/{}/volumes", of.of.environment);
    let volumes = || {
        let (admin, path) = (client.clone(), path.clone());
        async move { admin.get(&path).await.ok()["items"].as_array().unwrap().clone() }
    };
    declaring(&of, vec![directory("data", "single-writer")]);
    let one = of.deploy("one").await;
    assert_eq!(text(&one, "status"), "healthy", "{one}");
    let first = volumes().await[0].clone();
    assert_eq!(
        (&first["need"], &first["sizeGib"], &first["state"], &first["offering"]["id"], first["directory"].is_string()),
        (&json!("data"), &json!(1), &json!("ready"), &json!("directory"), true)
    );
    let mounted = of.present().deployment.as_ref().unwrap().mounts.clone();
    assert_eq!((mounted[0].at.as_str(), mounted[0].volume_id.as_str()), ("needs/data", text(&first, "id").as_str()));
    // A directory only one instance writes to is one instance's.
    let scale = format!("environments/{}/scale", of.of.environment);
    assert_eq!(of.admin.post(&scale, json!({ "replicas": 2 })).await.refused().1, "storage_single_writer");

    // Renaming it is refused, for its data would be left behind.
    declaring(&of, vec![directory("files", "single-writer")]);
    let renamed = of.deploy("two").await;
    assert_eq!(renamed["error"]["code"], "volume_need_renamed", "{renamed}");
    let named = format!("{path}/{}", text(&first, "id"));
    let moved = of.admin.post(&format!("{named}/move"), json!({ "need": "files" })).await.ok();
    assert_eq!(moved["need"], "files");
    let two = of.deploy("two again").await;
    assert_eq!(text(&two, "status"), "healthy", "{two}");
    assert_eq!(of.present().deployment.as_ref().unwrap().mounts[0].volume_id, text(&first, "id"));
    let refused = of.admin.delete(&named).await;
    assert_eq!((refused.refused(), &refused.body["need"]), ((409, "volume_attached"), &json!("files")));

    // A version without it leaves it detached, and one with it takes it back.
    declaring(&of, vec![]);
    of.deploy("three").await;
    let detached = volumes().await[0].clone();
    assert_eq!(
        (&detached["need"], &detached["detachedFrom"], detached["deletesAt"].is_string()),
        (&Value::Null, &json!("files"), true)
    );
    declaring(&of, vec![directory("files", "single-writer")]);
    of.deploy("four").await;
    assert_eq!((volumes().await[0]["need"].clone(), volumes().await.len()), (json!("files"), 1));

    // Chosen before its first version: its size only grows, and its storage never changes.
    let put = |need: &str, body: Value| {
        let (admin, path) = (client.clone(), format!("{path}/by-need/{need}"));
        async move { admin.json(Method::PUT, &path, &[], body).await }
    };
    assert_eq!(put("logs", json!({ "sizeGib": 5 })).await.ok()["sizeGib"], 5);
    assert_eq!(put("logs", json!({ "sizeGib": 2 })).await.refused().0, 422);
    assert_eq!(put("logs", json!({ "offering": "tape" })).await.refused().0, 422);

    // One nothing takes back is deleted with its data, once its agent says so.
    declaring(&of, vec![]);
    of.deploy("five").await;
    assert_eq!(text(&of.admin.delete(&named).await.ok(), "state"), "deleting");
    for _ in 0..3 {
        of.catch_up().await;
    }
    assert!(volumes().await.iter().all(|volume| volume["id"] != first["id"]));
    assert_eq!(
        of.admin.get(&format!("projects/{}/volumes", of.of.project)).await.ok()["items"].as_array().unwrap().len(),
        1
    );
    assert!(of.desired().volumes.is_empty());
}

/// The records a domain's DNS provider is asked to hold, by type, beside the note of each.
async fn connection(of: &Stepped, domain: &Value) -> Vec<(String, String)> {
    let path = format!("environments/{}/domains/{}/connect", of.of.environment, text(domain, "id"));
    let records = of.admin.get(&path).await.ok()["records"].as_array().unwrap().clone();
    records
        .iter()
        .map(|record| (text(record, "type"), record["note"].as_str().unwrap_or_default().to_owned()))
        .collect()
}

fn types(records: &[(String, String)]) -> Vec<&str> {
    records.iter().map(|(r#type, _)| r#type.as_str()).collect()
}

#[tokio::test]
async fn a_domain_is_checked_before_it_is_answered_and_given_one_record_set() {
    let dns = Dns::start().await;
    dns.change(|zones| zones.apexes = vec!["example.com".into(), "shop.example.com".into()]);
    let running = started(Options { resolver: Some(dns.resolver.clone()), ..Options::default() }).await;
    let mut facts = FakeAgentOptions::default();
    facts.facts.routing_addresses = Some(vec!["203.0.113.7".into(), "2001:db8::1".into()]);
    let mut of = Stepped::start(&running, facts).await;
    declaring(&of, vec![site(), admin_need()]);
    of.deploy("one").await;
    let label = text(&of.environment().await, "label");
    let path = format!("environments/{}/domains", of.of.environment);
    let key = "the-same-key";
    let add = |domain: &str, key: &str| {
        let (admin, path) = (of.admin.clone(), path.clone());
        let body = json!({ "domain": domain, "assign": { "use": "extra", "need": "site" } });
        let key = key.to_owned();
        async move { admin.json(Method::POST, &path, &[("idempotency-key", &key)], body).await }
    };

    // Below a zone's apex: the CNAME alone, which follows the app.
    let www = add("www.example.com", key).await.ok();
    assert_eq!(www["lastCheck"]["code"], "record_missing", "{www}");
    let records = connection(&of, &www).await;
    assert_eq!(types(&records), ["TXT", "CNAME"]);
    assert_eq!(records[1].1, "Leads to wherever the app runs.");
    // The same key is the same domain, and nothing more.
    let again = add("www.example.com", key).await;
    assert_eq!((again.status, &again.body["id"]), (201, &www["id"]));
    let listed = of.admin.get(&path).await.ok();
    assert_eq!(listed["items"].as_array().unwrap().len(), 1);

    // A zone's apex holds no CNAME: where the app runs now, and the alias that would follow it.
    let apex = add("example.com", "another-key").await.ok();
    let records = connection(&of, &apex).await;
    assert_eq!(types(&records), ["TXT", "A", "AAAA"]);
    assert!(
        records[1].1.ends_with(&format!("an alias to {label}.machine.example.com instead follows the app.")),
        "{records:?}"
    );
    // A zone of its own below another is an apex too.
    let delegated = add("shop.example.com", "a-third-key").await.ok();
    assert_eq!(types(&connection(&of, &delegated).await), ["TXT", "A", "AAAA"]);

    // One whose proof is published already is answered verified, and assigned.
    dns.change(|zones| zones.proving = Some(running.host.clone()));
    let proven = add("blog.example.com", "a-fourth-key").await.ok();
    assert_eq!((&proven["verified"], &proven["lastCheck"]["code"]), (&json!(true), &json!("verified")), "{proven}");
    assert_eq!(proven["assignment"], json!({ "need": "site", "use": "extra" }));
}

#[tokio::test]
async fn a_domain_no_dns_server_answers_for_is_added_within_one_lookup_and_told_both_records() {
    use telo_control_plane::bounds::DNS_TIMEOUT;
    let dns = Dns::start().await;
    let running = started(Options { resolver: Some(dns.resolver.clone()), ..Options::default() }).await;
    let mut facts = FakeAgentOptions::default();
    facts.facts.routing_addresses = Some(vec!["203.0.113.7".into()]);
    let mut of = Stepped::start(&running, facts).await;
    declaring(&of, vec![site()]);
    of.deploy("one").await;
    dns.change(|zones| zones.silent = true);
    let path = format!("environments/{}/domains", of.of.environment);
    let started_at = std::time::Instant::now();
    let added = of.admin.post(&path, json!({ "domain": "www.example.net" })).await;
    let took = started_at.elapsed();
    assert_eq!(added.status, 201, "{}", added.body);
    // The two questions were asked at once.
    assert!(took < DNS_TIMEOUT + DNS_TIMEOUT / 2, "{took:?}");
    assert_eq!(added.body["lastCheck"]["code"], "dns_unavailable");
    let records = connection(&of, &added.body).await;
    assert_eq!(types(&records), ["TXT", "CNAME", "A"]);
    assert!(records[1].1.contains("the records below instead"), "{records:?}");
    // Once a server answers, the next check tells which set applies.
    dns.change(|zones| zones.silent = false);
    of.admin.post(&format!("{path}/{}/verify", text(&added.body, "id")), json!({})).await.ok();
    assert_eq!(types(&connection(&of, &added.body).await), ["TXT", "CNAME"]);
}
