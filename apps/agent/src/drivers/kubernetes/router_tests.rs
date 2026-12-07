//! Session and share hosts on the kubernetes driver against `FakeCluster`: the router's objects in `<prefix>-edge`
//! while capability `sessions` is available, and the table handed to every router pod over TCP, each pod a control
//! listener of the test's own on a loopback address of its own. No Node twin.

use std::borrow::Cow;
use std::cell::Cell;
use std::rc::Rc;
use std::time::Duration;

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use serde_json::{json, Value};
use telo_agent_protocol::{DesiredShare, PresentShare, SessionRouteState};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpListener;
use tokio::task::{spawn_local, LocalSet};
use tokio::time::sleep;

use super::api::Resource;
use super::driver_tests::{agent_of, desired, parts_of, take, until, world};
use super::preparation::tests::AGENT_IMAGE;
use super::session_objects::FRONT;
use super::sessions::ClusterSessions;
use crate::driver::Driver;
use crate::machine::router::RouterProgram;
use crate::sessions::routes::{SessionRoute, SessionRouter};
use crate::sessions::{SessionWorkloads, WorkloadSpec};

const EDGE: &str = "telo-edge";
const BASE: &str = "apps.example.com";
const SHARE: &str = "k3x9q2share1";

/// A router pod's control listener: the token first, then `hello`, then `applied` for every table and change once
/// `held` lets it.
async fn router_pod(listener: TcpListener, token: Rc<std::cell::RefCell<String>>, held: Rc<Cell<bool>>) {
    loop {
        let Ok((stream, _)) = listener.accept().await else { return };
        let (token, held) = (Rc::clone(&token), Rc::clone(&held));
        spawn_local(async move {
            let (reader, mut writer) = stream.into_split();
            let mut lines = BufReader::new(reader).lines();
            let Ok(Some(first)) = lines.next_line().await else { return };
            if first != *token.borrow() {
                return;
            }
            if writer.write_all(b"{\"type\":\"hello\",\"generation\":1}\n").await.is_err() {
                return;
            }
            while let Ok(Some(line)) = lines.next_line().await {
                let message: Value = serde_json::from_str(&line).unwrap();
                while held.get() {
                    sleep(Duration::from_millis(20)).await;
                }
                let answer = json!({ "type": "applied", "revision": message["revision"] });
                if writer.write_all(format!("{answer}\n").as_bytes()).await.is_err() {
                    return;
                }
            }
        });
    }
}

/// The cluster's part in sessions' namespaces: each pod running at an address.
async fn session_kubelet(fake: Rc<super::fake_cluster::FakeCluster>) {
    let pods = Resource::pods();
    loop {
        for namespace in fake.names(&Resource::namespaces(), None).iter().filter(|name| name.starts_with("telo-session-")) {
            for name in fake.names(&pods, Some(namespace)) {
                let unplaced = fake.object(&pods, Some(namespace), &name).is_some_and(|pod| !pod["status"]["phase"].is_string());
                if unplaced {
                    let status = json!({ "phase": "Running", "podIP": "10.1.0.10",
                        "containerStatuses": [{ "name": FRONT, "state": { "running": {} } }] });
                    fake.set_status(&pods, Some(namespace), &name, status);
                }
            }
        }
        sleep(Duration::from_millis(20)).await;
    }
}

fn share_state(driver: &super::driver::Kubernetes) -> Option<(SessionRouteState, Option<String>)> {
    let observed = driver.share(SHARE)?;
    observed.routes.first().map(|route| (route.state.clone(), route.reason.clone()))
}

#[tokio::test]
async fn session_and_share_hosts_reach_every_router_pod_through_one_wildcard_route_that_no_session_writes() {
    let world = world(true).await;
    let local = LocalSet::new();
    local
        .run_until(async {
            // Two router pods, each controlled on its own loopback address at one port.
            let first = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let port = first.local_addr().unwrap().port();
            let second = TcpListener::bind(("127.0.0.2", port)).await.unwrap();
            let token = Rc::new(std::cell::RefCell::new(String::new()));
            let held = Rc::new(Cell::new(true));
            spawn_local(router_pod(first, Rc::clone(&token), Rc::new(Cell::new(false))));
            spawn_local(router_pod(second, Rc::clone(&token), Rc::clone(&held)));

            let mut parts = parts_of(&world, AGENT_IMAGE, "{ dns01Issuer: letsencrypt-dns }").await;
            let sha256 = "7".repeat(64);
            parts.router = Some(RouterProgram::named(Cow::Borrowed(b"telo-router"), &sha256));
            parts.router_control_port = port;
            let (driver, context) = agent_of(&world, parts).await;
            let fake = &world.fake;
            until("the network check passed", || matches!(driver.gate(), super::driver::Gate::Passed(_))).await;
            *context.session_base_domain.borrow_mut() = Some(BASE.into());
            driver.reconcile();
            // The Service is applied last of them.
            until("the router's objects made", || fake.object(&Resource::services(), Some(EDGE), "router").is_some()).await;

            // Only the router is wanted: the edge holds it and no proxy.
            assert!(fake.object(&Resource::deployments(), Some(EDGE), "proxy").is_none());
            let deployment = fake.object(&Resource::deployments(), Some(EDGE), "router").unwrap();
            assert_eq!(deployment["spec"]["replicas"], 2);
            let template = &deployment["spec"]["template"];
            assert_eq!(template["metadata"]["annotations"]["deploy.telo.run/router"], sha256.as_str());
            assert_eq!(template["spec"]["containers"][0]["image"], AGENT_IMAGE);
            let service = fake.object(&Resource::services(), Some(EDGE), "router").unwrap();
            assert_eq!(service["spec"]["ports"][0]["targetPort"], 8080);
            let ingress = fake.object(&Resource::ingresses(), Some(EDGE), "router").unwrap();
            assert_eq!(ingress["spec"]["rules"], json!([{ "host": format!("*.{BASE}"), "http": { "paths": [{
                "path": "/", "pathType": "Prefix", "backend": { "service": { "name": "router", "port": { "number": 80 } } } }] } }]));
            assert_eq!(ingress["spec"]["tls"].as_array().unwrap().len(), 1);
            assert_eq!(ingress["metadata"]["annotations"]["cert-manager.io/cluster-issuer"], "letsencrypt-dns");
            let secret = fake.object(&Resource::secrets(), Some(EDGE), "router").unwrap();
            *token.borrow_mut() = String::from_utf8(STANDARD.decode(secret["data"]["token"].as_str().unwrap()).unwrap()).unwrap();
            for (name, address) in [("router-a", "127.0.0.1"), ("router-b", "127.0.0.2")] {
                let pod = json!({
                    "apiVersion": "v1", "kind": "Pod",
                    "metadata": { "name": name, "namespace": EDGE, "labels": { "deploy.telo.run/role": "router" } },
                    "status": { "phase": "Running", "podIP": address, "conditions": [{ "type": "Ready", "status": "True" }] },
                });
                fake.put(&Resource::pods(), Some(EDGE), pod);
            }

            // A share's hosts lead to its relay, which the router pods reach alone; programmed once both applied.
            let mut asked = desired(1, None, false);
            asked.deployments.clear();
            asked.shares = Some(vec![DesiredShare::Present(PresentShare {
                share_id: SHARE.into(),
                generation: 1,
                hosts: vec![format!("{SHARE}.{BASE}")],
                upstream: "10.9.8.7:8095".into(),
            })]);
            take(&driver, &context, &asked).await;
            until("the share pending on the pod that has not applied it", || {
                share_state(&driver).is_some_and(|(state, why)| {
                    state == SessionRouteState::Pending && why.is_some_and(|why| why.starts_with("Session router pod router-b"))
                })
            })
            .await;
            until("the router pods reach the share's relay", || {
                let policy = fake.object(&Resource::network_policies(), Some(EDGE), "router");
                policy.is_some_and(|policy| {
                    policy["spec"]["egress"].as_array().unwrap().iter().any(|rule| {
                        rule == &json!({ "to": [{ "ipBlock": { "cidr": "10.9.8.7/32" } }], "ports": [{ "protocol": "TCP", "port": 8095 }] })
                    })
                })
            })
            .await;
            held.set(false);
            until("the share programmed", || share_state(&driver).is_some_and(|(state, _)| state == SessionRouteState::Programmed)).await;

            // A third pod that is not Ready is sent no request, so it keeps no host pending; once Ready, it does.
            let third = |ready: &str| json!({
                "apiVersion": "v1", "kind": "Pod",
                "metadata": { "name": "router-c", "namespace": EDGE, "labels": { "deploy.telo.run/role": "router" } },
                "status": { "phase": "Running", "podIP": "127.0.0.3", "conditions": [{ "type": "Ready", "status": ready }] },
            });
            fake.put(&Resource::pods(), Some(EDGE), third("False"));
            sleep(Duration::from_millis(300)).await;
            assert_eq!(share_state(&driver).map(|(state, _)| state), Some(SessionRouteState::Programmed));
            fake.put(&Resource::pods(), Some(EDGE), third("True"));
            until("the share pending on the Ready pod that has not applied it", || {
                share_state(&driver).is_some_and(|(state, why)| {
                    state == SessionRouteState::Pending && why.is_some_and(|why| why.starts_with("Session router pod router-c"))
                })
            })
            .await;
            fake.remove(&Resource::pods(), Some(EDGE), "router-c");
            until("the share programmed again", || share_state(&driver).is_some_and(|(state, _)| state == SessionRouteState::Programmed)).await;

            // Sessions come and go: no route object, Service, EndpointSlice or Certificate is written for them.
            spawn_local(session_kubelet(Rc::clone(&world.fake)));
            fake.clear_writes();
            let sessions = ClusterSessions(Rc::downgrade(&driver));
            for (id, at) in [("s1aaaaaaaaaa", 10), ("s2aaaaaaaaaa", 11)] {
                let spec = WorkloadSpec { session_id: id, created_at: "2026-12-07T10:00:00Z", token: "front-token" };
                sessions.start(&spec).await.unwrap();
                let route = SessionRoute {
                    host: format!("{id}.{BASE}"),
                    upstream: format!("10.1.0.{at}:61001").parse().unwrap(),
                    session_id: id.into(),
                    port: None,
                };
                driver.shares.apply(&[route]);
                until("the session's host programmed", || driver.shares.status(&format!("{id}.{BASE}")).0 == SessionRouteState::Programmed).await;
                sessions.stop(id).await.unwrap();
                sessions.remove(id).await.unwrap();
                driver.shares.apply(&[]);
            }
            driver.reconcile();
            sleep(Duration::from_millis(300)).await;
            let routed: Vec<String> = fake
                .writes()
                .into_iter()
                .filter(|write| ["/ingresses", "/httproutes", "/services", "/endpointslices", "/certificates"].iter().any(|kind| write.contains(kind)))
                .collect();
            assert!(routed.is_empty(), "session churn wrote {routed:#?}");

            // No base domain: neither capability holds, and nothing of the edge is left.
            *context.session_base_domain.borrow_mut() = None;
            driver.reconcile();
            until("the edge forgotten", || fake.object(&Resource::namespaces(), None, EDGE).is_none()).await;
            assert_eq!(share_state(&driver).map(|(state, _)| state), Some(SessionRouteState::Pending));
        })
        .await;
}
