//! The whole of it on this machine's own engine: a real control plane in this process, agents that are
//! killed and come again, and containers. Run with `TELO_REQUIRE_DOCKER_TESTS=1`.

#![cfg(target_os = "linux")]

mod support;

use std::cell::{Cell, RefCell};
use std::rc::Rc;

use serde_json::{json, Value};
use support::*;
use telo_agent::driver::Faults;
use telorun_http_transport::http::Method;

#[test]
fn an_app_is_prepared_deployed_confined_and_rolled_back() {
    if !docker_tests() {
        return;
    }
    on_thread(|| async {
        let control_plane = ControlPlane::start().await;
        let of = Deploying::start(&control_plane, 1).await;
        let secret = "correct horse battery staple";
        let path = format!("environments/{}/variables", of.environment);
        of.admin
            .json(Method::PATCH, &path, &[], json!({ "set": { "SHOP_KEY": { "value": secret, "secret": true } } }))
            .await;
        let first = of.healthy(&server("one", NO_NEEDS)).await;
        let instances = of.machine.instances();
        assert_eq!(instances.len(), 1);
        let inspected = of.machine.inspect(&instances[0]);

        let host = &inspected["HostConfig"];
        let user = text(&inspected["Config"], "User");
        let (uid, gid) = user.split_once(':').unwrap();
        assert_eq!(uid, gid);
        assert!(support::is_application_user(uid.parse().unwrap()), "{user}");
        assert_eq!((&host["ReadonlyRootfs"], &host["Privileged"]), (&json!(true), &json!(false)));
        assert_eq!((&host["CapDrop"], &host["CapAdd"]), (&json!(["ALL"]), &Value::Null));
        assert_eq!(host["SecurityOpt"], json!(["no-new-privileges"]));
        assert_eq!(host["Memory"], json!(512 * 1024 * 1024));
        assert_eq!((&host["MemorySwap"], &host["NanoCpus"]), (&host["Memory"], &json!(1_000_000_000)));
        assert_eq!(host["RestartPolicy"]["Name"], "no");
        assert_eq!(host["LogConfig"], json!({ "Type": "local", "Config": { "max-file": "5", "max-size": "20m" } }));
        assert_eq!(host["PortBindings"], Value::Null);
        let mounts: Vec<_> = inspected["Mounts"]
            .as_array()
            .unwrap()
            .iter()
            .map(|mount| (text(mount, "Destination"), mount["RW"] == true))
            .collect();
        assert_eq!(mounts.iter().filter(|(_, writable)| !writable).collect::<Vec<_>>(), [&("/telo".to_owned(), false)]);

        let address = of.machine.address(&instances[0]);
        let shown = fetch(&format!("http://{address}:8080/env")).await.unwrap();
        for line in [
            "TELO_CACHE_DIR=/telo/cache",
            "TELO_HOST_STATE_DIR=/state",
            "TELO_HOST_HEALTH_LISTEN=0.0.0.0:9180",
            "PORT=8080",
            &format!("SHOP_KEY={secret}"),
        ] {
            // codeql[rust/cleartext-logging] the value is one this test generated for this run, printed only when the assertion fails
            assert!(shown.lines().any(|shown| shown == line), "{line} in {shown}");
        }
        assert!(shown.lines().any(|line| line.starts_with("TELO_HOST_SECRET_SEED=") && line.len() > 40));
        let wrote = docker(&["exec", &instances[0], "sh", "-c", "id -u; touch /x 2>/dev/null; touch /telo/x 2>/dev/null; ls /x /telo/x 2>&1 | wc -l; touch /tmp/x /state/x && echo written"]);
        assert_eq!(wrote, format!("{uid}\n2\nwritten"));

        // Its output, without the secret.
        let logs = of.admin.read(&format!("environments/{}/logs?follow=false", of.environment)).await;
        assert!(logs.contains("version: one") && logs.contains("the key is [redacted]"), "{logs}");
        assert!(!logs.contains(secret));

        let second = of.healthy(&server("two", NO_NEEDS)).await;
        of.until_instances(1).await;
        assert_eq!(closures(&of.machine).len(), 2);
        // Back to the first, with no registry to ask.
        let rollback = of.operate(&of.environment, "rollback", json!({})).await;
        let settled = of.settled(&rollback).await;
        assert_eq!(settled["status"], "healthy", "{settled:#}");
        assert_eq!(settled["version"], first["version"]);
        assert_ne!(settled["version"], second["version"]);

        // One that fails leaves what serves, and says why.
        let quits = archive(&[
            ("run.sh", "echo the key was $SHOP_KEY; exit 0"),
            ("inputs.json", PORT_INPUT),
            ("needs.json", NO_NEEDS),
        ]);
        let failed = of.settled(&of.deploy(&quits).await).await;
        assert_eq!((&failed["status"], &failed["error"]["code"]), (&json!("failed"), &json!("rollout_failed")));
        assert!(text(&failed["error"], "message").contains("finished by itself"));
        assert_eq!(failed["error"]["detail"], "the key was [redacted]");
        let refuses = r#"{"contract":1,"telo":"0.150.0","ok":false,"diagnostics":[{"severity":"warning","message":"w"},{"severity":"error","code":"UNDEFINED_KIND","message":"no such kind"}],"refusals":[]}"#;
        let refused = archive(&[("refuse.json", refuses), ("inputs.json", PORT_INPUT), ("needs.json", NO_NEEDS)]);
        let failed = of.settled(&of.deploy(&refused).await).await;
        assert_eq!(failed["error"]["code"], "preparation_failed", "{failed:#}");
        assert_eq!(failed["error"]["diagnostics"][0]["code"], "UNDEFINED_KIND");
        of.until_instances(1).await;
        let all = format!("label=deploy.telo.run/machine={}", of.machine.id());
        eventually("a preparation that left nothing", || async {
            docker_lines(&["ps", "-aq", "--filter", &all]).len() == 1
        })
        .await;

        // What no version is made of any more goes: the failed one's closure is not kept.
        eventually("two closures", || async { closures(&of.machine).len() == 2 }).await;

        // In place, and off.
        of.operate(&of.environment, "scale", json!({ "replicas": 3 })).await;
        of.until_instances(3).await;
        of.operate(&of.environment, "suspend", json!({})).await;
        of.until_instances(0).await;

        of.machine.kill().await;
        let machine = &of.machine;
        let replaced = machine.replaced(Faults::default());
        telo_agent::teardown::teardown(machine.state.path(), machine.configuration(), false, replaced)
            .await
            .unwrap_or_else(|refusal| panic!("{refusal}"));
        assert_eq!(machine.everything(), Vec::<String>::new());
    });
}

#[test]
fn a_kill_at_any_step_leaves_one_effect() {
    if !docker_tests() {
        return;
    }
    on_thread(|| async {
        let control_plane = ControlPlane::start().await;
        let of = Deploying::ready(&control_plane, 2).await;
        let seen: Rc<RefCell<Vec<String>>> = Rc::default();
        let noted = Rc::clone(&seen);
        of.machine
            .start(Faults::at(move |point| {
                let mut noted = noted.borrow_mut();
                if !noted.iter().any(|known| known == point) {
                    noted.push(point.to_owned());
                }
                false
            }))
            .await;
        let of = of.app().await;
        of.healthy(&server("first", NO_NEEDS)).await;
        seen.borrow_mut().clear();
        of.healthy(&server("second", NO_NEEDS)).await;
        let points = seen.take();
        for point in [
            "preparation.run",
            "preparation.packed",
            "preparation.stored",
            "closure.fetched",
            "instance.made",
            "deployment.switched",
        ] {
            assert!(points.iter().any(|known| known == point), "{point} of {points:?}");
        }
        for (at, point) in points.iter().enumerate() {
            of.machine.kill().await;
            let (reached, point_of) = (Rc::new(Cell::new(false)), point.clone());
            let noted = Rc::clone(&reached);
            of.machine
                .start(Faults::at(move |reached| {
                    noted.set(noted.get() || reached == point_of);
                    noted.get()
                }))
                .await;
            let made = of.deploy(&server(&format!("killed {at}"), NO_NEEDS)).await;
            eventually(point, || async { reached.get() }).await;
            of.machine.kill().await;
            of.machine.start(Faults::default()).await;
            let settled = of.settled(&made).await;
            assert_eq!(settled["status"], "healthy", "{point}: {settled:#}");
            eventually(&format!("one instance after {point}"), || async { of.machine.instances().len() == 1 }).await;
            let instance = &of.machine.instances()[0];
            let shown = docker(&["logs", instance]);
            assert!(shown.contains(&format!("version: killed {at}")), "{point}: {shown}");
        }
    });
}

#[test]
fn one_that_writes_alone_keeps_its_address_and_its_files_with_the_control_plane_away() {
    if !docker_tests() {
        return;
    }
    on_thread(|| async {
        let control_plane = ControlPlane::start().await;
        // The one of this machine is asked over its socket, whatever its address leads to.
        let of = Deploying::ready(&control_plane, 3).await;
        let socket = control_plane.socket.display();
        *of.machine.config.borrow_mut() = format!("controlPlane: {{ upstream: \"{socket}\" }}");
        of.machine.start(Faults::default()).await;
        let of = of.app().await;
        of.healthy(&server("one", ONE_DIRECTORY)).await;
        let first = of.machine.instances();
        let address = of.machine.address(&first[0]);
        of.healthy(&server("two", ONE_DIRECTORY)).await;
        let second = of.machine.instances();
        assert_eq!((second.len(), of.machine.address(&second[0])), (1, address.clone()));
        assert_ne!(first, second);
        let starts =
            || async { fetch(&format!("http://{address}:8080/starts")).await.unwrap_or_default().lines().count() };
        assert_eq!(starts().await, 2);

        // The control plane away and the agent new, what ends is started again at its address.
        let gone = control_plane.killed().await;
        of.machine.kill().await;
        docker(&["kill", &second[0]]);
        of.machine.start(Faults::default()).await;
        eventually("again", || async { starts().await == 3 }).await;
        assert_eq!((of.machine.instances(), of.machine.address(&second[0])), (second.clone(), address.clone()));
        // Even one whose container is gone.
        docker(&["rm", "-f", &second[0]]);
        eventually("anew", || async { starts().await == 4 }).await;
        assert_eq!(of.machine.address(&of.machine.instances()[0]), address);

        let _control_plane = gone.back().await;
        let restart = of.operate(&of.environment, "restart", json!({})).await;
        assert_eq!(of.settled(&restart).await["status"], "healthy");
        assert_eq!(starts().await, 5);
        // Deleting keeps the files.
        let volumes = of.machine.state.path().join("volumes");
        of.admin.delete(&format!("environments/{}", of.environment)).await;
        eventually("nothing", || async {
            of.machine.everything().iter().all(|id| of.machine.instances().is_empty() && !id.is_empty())
                && of.machine.instances().is_empty()
        })
        .await;
        let kept = std::fs::read_dir(volumes).unwrap().next().unwrap().unwrap().path().join("starts");
        assert_eq!(std::fs::read_to_string(kept).unwrap().lines().count(), 5);
    });
}

/// What a module could try if it were run while it is prepared, as lines of `<what> <whether>`.
const PROBES: &str = r#"
out=/telo/app/probe.txt
reach() { if timeout 4 nc -w 3 "$2" "$3" </dev/null >/dev/null 2>&1; then echo "$1 reached" >> $out; else echo "$1 closed" >> $out; fi; }
asks() { echo "$1 $(wget -q -T 5 -S -O /dev/null "$2" 2>&1 | grep -o 'HTTP/1.1 [0-9]*' | head -1)" >> $out; }
env > /telo/app/environment.txt
id -u > /telo/app/user.txt
asks registry http://mirror:5000/v2/
asks sources "http://mirror:5000/sources?url=x"
asks agent http://mirror:5000/agent/v1/desired
asks deploy http://mirror:5000/deploy/v1/access
asks climbs "http://mirror:5000/v2/%2e%2e/agent/v1/desired"
reach relay-other mirror 22
gateway=$(ip -4 addr show eth0 | grep -o 'inet [0-9.]*' | cut -d' ' -f2 | sed 's/\.[0-9]*$//').$(( $(ip -4 addr show eth0 | grep -o 'inet [0-9.]*' | sed 's/.*\.//') / 32 * 32 + 1 ))
echo "$gateway" > /telo/app/gateway.txt
reach gateway $gateway HOST_PORT
reach machine MACHINE HOST_PORT
reach internet 1.1.1.1 443
reach metadata 169.254.169.254 80
reach another ANOTHER 8080
nslookup example.com >/dev/null 2>&1 && echo "names resolved" >> $out || echo "names closed" >> $out
ip route | grep -q default && echo "route default" >> $out || echo "route none" >> $out
ls / /run /var/run 2>/dev/null | grep -E 'sock|way-out|docker' >> $out
touch /x 2>/dev/null && echo "root written" >> $out || echo "root readonly" >> $out
grep -E 'CapEff|NoNewPrivs' /proc/self/status >> $out
find / -xdev -name '*.json' -path '*identity*' 2>/dev/null >> $out
exit 0
"#;

#[test]
fn a_preparation_reaches_its_one_way_out_and_holds_no_credential() {
    if !docker_tests() {
        return;
    }
    on_thread(|| async {
        let control_plane = ControlPlane::start().await;
        let of = Deploying::start(&control_plane, 4).await;
        // Another application, and something of the machine's that listens everywhere.
        let other = of.another_app("Other").await;
        assert_eq!(of.settled(&of.deploy_to(&other, &server_of("Other")).await).await["status"], "healthy");
        let another = of.machine.address(&of.machine.instances()[0]);
        let listener = tokio::net::TcpListener::bind("0.0.0.0:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let machine = std::net::UdpSocket::bind("0.0.0.0:0").unwrap();
        machine.connect("203.0.113.1:9").unwrap();
        let machine = machine.local_addr().unwrap().ip().to_string();
        let reached = Rc::new(Cell::new(0));
        let noted = Rc::clone(&reached);
        tokio::task::spawn_local(async move {
            while listener.accept().await.is_ok() {
                noted.set(noted.get() + 1);
            }
        });
        let probes =
            PROBES.replace("HOST_PORT", &port.to_string()).replace("MACHINE", &machine).replace("ANOTHER", &another);
        let script = SERVER.replace("VERSION", "probed");
        let probing = archive(&[
            ("run.sh", &script),
            ("prepare.sh", &probes),
            ("inputs.json", PORT_INPUT),
            ("needs.json", NO_NEEDS),
        ]);
        of.healthy(&probing).await;
        let read = |name: &str| {
            let found = closures(&of.machine)
                .into_iter()
                .map(|closure| closure.join("app").join(name))
                .find(|file| file.exists());
            std::fs::read_to_string(found.unwrap()).unwrap()
        };
        let probed = read("probe.txt");
        for line in [
            "registry HTTP/1.1 200",
            "agent HTTP/1.1 403",
            "deploy HTTP/1.1 403",
            "climbs HTTP/1.1 403",
            "relay-other closed",
            "gateway closed",
            "machine closed",
            "internet closed",
            "metadata closed",
            "another closed",
            "names closed",
            "route none",
            "root readonly",
            "CapEff:\t0000000000000000",
            "NoNewPrivs:\t1",
        ] {
            assert!(probed.lines().any(|probed| probed == line), "{line} in\n{probed}");
        }
        assert_eq!(probed.lines().count(), 16, "{probed}");
        assert!(read("gateway.txt").trim().ends_with(['1', '3', '5', '7', '9']), "{}", read("gateway.txt"));
        assert_eq!(reached.get(), 0);
        assert!(support::is_application_user(read("user.txt").trim().parse().unwrap()), "{}", read("user.txt"));
        let environment = read("environment.txt");
        let mut names: Vec<_> =
            environment.lines().filter_map(|line| line.split_once('=')).map(|(name, _)| name).collect();
        names.sort_unstable();
        // The shell's own beside them.
        names.retain(|name| !matches!(*name, "PWD" | "SHLVL" | "OLDPWD" | "_" | "HOME" | "HOSTNAME" | "PATH"));
        assert_eq!(names, ["TELO_CACHE_DIR", "TELO_OCI_MIRRORS", "TELO_SOURCE_MIRROR"], "{environment}");
        // Neither of the two holds the agent's credential.
        let identity = std::fs::read_to_string(of.machine.state.path().join("identity.json")).unwrap();
        let identity: Value = serde_json::from_str(&identity).unwrap();
        let secret = text(&identity["enrolled"], "secret");
        assert!(!environment.contains(&secret) && !probed.contains(&secret));
    });
}

#[test]
fn an_application_reaches_no_other() {
    if !docker_tests() {
        return;
    }
    on_thread(|| async {
        let control_plane = ControlPlane::start().await;
        let of = Deploying::start(&control_plane, 5).await;
        let other = of.another_app("Other").await;
        let (a, b) = (server("a", NO_NEEDS), server_of("Other"));
        let both = tokio::join!(of.deploy(&a), of.deploy_to(&other, &b));
        for made in [&both.0, &both.1] {
            assert_eq!(of.settled(made).await["status"], "healthy");
        }
        let instances = of.machine.instances();
        let addresses: Vec<_> = instances.iter().map(|id| of.machine.address(id)).collect();
        let reaches = |from: &str, to: &str| {
            let command =
                format!("timeout 4 nc -w 3 {to} 8080 </dev/null >/dev/null 2>&1 && echo reached || echo closed");
            docker(&["exec", from, "sh", "-c", &command])
        };
        assert_eq!(reaches(&instances[0], &addresses[0]), "reached");
        assert_eq!(reaches(&instances[0], &addresses[1]), "closed");
        assert_eq!(reaches(&instances[1], &addresses[0]), "closed");
        // Nobody who is connected to either's network is given the address it is asked at.
        for (id, address) in instances.iter().zip(&addresses) {
            let networks = of.machine.inspect(id)["NetworkSettings"]["Networks"].clone();
            let name = networks.as_object().unwrap().keys().next().unwrap().clone();
            let network: Value = serde_json::from_str(&docker(&["network", "inspect", &name])).unwrap();
            let range = &network[0]["IPAM"]["Config"][0];
            let subnet: telo_agent::machine::subnets::Subnet = text(range, "Subnet").parse().unwrap();
            assert!(subnet.contains(address.parse().unwrap()));
            assert_eq!(range["AuxiliaryAddresses"], json!({ "service": subnet.service().to_string() }));
        }
        // Nothing of either is on a port of the machine's.
        for id in &instances {
            assert_eq!(docker_lines(&["port", id]), Vec::<String>::new());
        }
        // An environment this agent has no record of is told of, and left alone.
        let path = format!("targets/{}", of.target);
        of.admin.post(&format!("{path}/test"), json!({})).await;
        eventually("a check", || async {
            of.admin.get(&path).await["checks"].as_array().is_some_and(|checks| !checks.is_empty())
        })
        .await;
        let checks = of.admin.get(&path).await["checks"].clone();
        let failing: Vec<_> = checks.as_array().unwrap().iter().filter(|check| check["status"] != "pass").collect();
        assert_eq!(failing, Vec::<&Value>::new());

        // One agent on a machine: another on its records, and another's on its engine.
        let second = telo_agent::agent::Agent::open(of.machine.options(Faults::default()), None).await;
        assert_eq!(second.err().unwrap().code, Some("machine_in_use"));
        let mut replaced = of.machine.replaced(Faults::default());
        replaced.shared_engine = false;
        let state = state_dir();
        let another = telo_agent::drivers::open(telo_agent::driver::Surroundings {
            state: state.path().to_owned(),
            machine: "0000000000000000".to_owned(),
            config: of.machine.configuration(),
            replaced,
        });
        assert_eq!(another.await.err().unwrap().code, Some("machine_in_use"));
    });
}

#[test]
fn a_source_is_built_on_the_machine_stored_as_an_archive_and_deployed() {
    if !docker_tests() {
        return;
    }
    on_thread(|| async {
        let control_plane = ControlPlane::start().await;
        let of = Deploying::start(&control_plane, 7).await;
        let source = source_archive(&[
            ("src/apps/shop/telo.yaml", "kind: Telo.Application\n"),
            ("src/package.json", "{\"private\":true}\n"),
        ]);
        let made = of.deploy_source(&source).await;
        let settled = of.settled(&made).await;
        assert_eq!(settled["status"], "healthy", "{settled:#}");
        // The archive the machine built is the one the deployment is of.
        let built = built_by_source();
        assert_eq!(settled["version"]["digest"], json!(source.digest));
        assert_eq!(settled["version"]["archive"], json!(built.digest));
        assert_eq!(of.machine.instances().len(), 1);
    });
}
