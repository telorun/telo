//! The edge behind a proxy of the operator's own: each stock one by its one documented rule
//! (`front-proxies/`), on ports of loopback. Run with `TELO_REQUIRE_DOCKER_TESTS=1`.

#![cfg(target_os = "linux")]

mod support;

use std::cell::Cell;
use std::path::Path;
use std::rc::Rc;
use std::time::Duration;

use rcgen::{CertificateParams, KeyPair};
use support::edge::*;
use support::{docker, docker_tests, eventually, on_thread};
use telo_agent::driver::Faults;
use telo_agent::machine::edge::Edge;
use telo_agent_protocol::CertificatePolicy;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::task::spawn_local;
use tokio::time::{sleep, timeout};

const NGINX: &str = "nginx@sha256:7fc0fb4af7bf006aeb31aea88069976060f8f0a0a86b667126742cc17f4e31ae";
const TRAEFIK: &str = "traefik@sha256:8301d6f60957a422f98918aacf2b01482abde3e74ead3719aabdb7c64045fe28";
const HAPROXY: &str = "haproxy@sha256:6e68cf7542cc9e23f052ce6bf95af9d3373685fe1f766caa58a6620188f34099";

struct Front {
    name: &'static str,
    image: &'static str,
    /// Its files, and where it has them.
    files: &'static [(&'static str, &'static str)],
    arguments: &'static [&'static str],
}

const FRONTS: [Front; 4] = [
    Front { name: "nginx", image: NGINX, files: &[("nginx.conf", "/etc/nginx/conf.d/default.conf")], arguments: &[] },
    Front {
        name: "caddy",
        image: CADDY,
        files: &[("Caddyfile", "/etc/caddy/Caddyfile")],
        arguments: &["caddy", "run", "--config", "/etc/caddy/Caddyfile"],
    },
    Front {
        name: "traefik",
        image: TRAEFIK,
        files: &[
            ("traefik.yaml", "/etc/traefik/traefik.yaml"),
            ("traefik-rule.yaml", "/etc/traefik/traefik-rule.yaml"),
        ],
        arguments: &[],
    },
    Front {
        name: "haproxy",
        image: HAPROXY,
        files: &[("haproxy.cfg", "/usr/local/etc/haproxy/haproxy.cfg")],
        arguments: &[],
    },
];

/// A documented file, but for the port it listens on and the one it forwards to.
fn rule(file: &str, port: u16, behind: u16) -> String {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/front-proxies").join(file);
    let text = pem_of(path).replace("127.0.0.1:8080", &format!("127.0.0.1:{behind}"));
    match file {
        "nginx.conf" => text.replace("listen 443 ssl", &format!("listen 127.0.0.1:{port} ssl")),
        // It has an administration and redirects of its own, which a test's has not.
        "Caddyfile" => format!("{{\n\tadmin off\n\tauto_https disable_redirects\n\thttps_port {port}\n\tdefault_bind 127.0.0.1\n}}\n{text}"),
        "haproxy.cfg" => text.replace("bind :443", &format!("bind 127.0.0.1:{port}")),
        _ => text.replace("\":443\"", &format!("\"127.0.0.1:{port}\"")),
    }
}

#[test]
fn every_documented_rule_passes_everything_on() {
    if !docker_tests() {
        return;
    }
    on_thread(|| async {
        for front in FRONTS {
            let of = TestEdge::new("proxy: { behind: { listen: \"127.0.0.1:BEHIND\" } }");
            let edge = of.open(Faults::default()).await;
            let (a, b) = (Server::start("a").await, Server::start("b").await);
            let app = |name: &str, to: &Server| {
                route(
                    &format!("env_{name}"),
                    &format!("{name}.apps.example.com"),
                    CertificatePolicy::External,
                    service(to.address),
                )
            };
            edge.apply(&table(&[&app("shop", &a)])).await.unwrap();

            let directory = of.state.path().join("front");
            std::fs::create_dir(&directory).unwrap();
            let pair = KeyPair::generate().unwrap();
            let root = CertificateParams::new(vec!["*.apps.example.com".to_owned()])
                .unwrap()
                .self_signed(&pair)
                .unwrap()
                .pem();
            let key = pair.serialize_pem();
            let port = free_port();
            let mut mounts = Vec::new();
            let mut place = |name: &str, content: String, at: &str| {
                let path = directory.join(name);
                std::fs::write(&path, content).unwrap();
                mounts.extend(["-v".to_owned(), format!("{}:{at}:ro", path.display())]);
            };
            place("cert.pem", root.clone(), "/etc/ssl/apps.example.com.pem");
            place("cert.key", key.clone(), "/etc/ssl/apps.example.com.key");
            place("both.pem", format!("{root}{key}"), "/etc/ssl/apps.example.com.both.pem");
            for (file, at) in front.files {
                place(file, rule(file, port, of.behind), at);
            }
            let label = format!("deploy.telo.run/machine={}", of.machine);
            let image = pulled(front.image);
            let mut arguments = vec!["run", "-d", "--network", "host", "--label", &label];
            // Any user may read a file of the test's.
            arguments.extend(["--user", "0"]);
            arguments.extend(mounts.iter().map(String::as_str));
            arguments.push(&image);
            arguments.extend(front.arguments);
            let container = docker(&arguments);
            let said = || docker(&["logs", &container]);

            let name = "shop.apps.example.com";
            eventually(front.name, || async {
                secure(port, name, &root, &get(name, "/")).await.is_ok_and(|answer| answer.body == "a GET ")
            })
            .await;
            // Who asked is who asked, whatever it wrote of itself, and by what: one address, the client's.
            let forged = format!(
                "GET /head HTTP/1.1\r\nhost: {name}\r\nx-forwarded-for: 192.0.2.66\r\nx-forwarded-proto: gopher\r\n\
                 x-real-ip: 192.0.2.66\r\nconnection: close\r\n\r\n"
            );
            let head = secure(port, name, &root, &forged).await.unwrap().body.to_lowercase();
            assert!(head.contains(&format!("host: {name}\r\n")), "{}: {head}", front.name);
            assert!(head.contains("x-forwarded-for: 127.0.0.1\r\n"), "{}: {head}", front.name);
            assert!(head.contains("x-forwarded-proto: https\r\n"), "{}: {head}", front.name);
            // A large body, a WebSocket and an answer that does not end.
            let body = "x".repeat(8 << 20);
            let post = format!(
                "POST / HTTP/1.1\r\nhost: {name}\r\nconnection: close\r\ncontent-length: {}\r\n\r\n{body}",
                body.len()
            );
            assert_eq!(secure(port, name, &root, &post).await.unwrap().body.len(), body.len() + "a POST ".len());
            let mut websocket = tls(port, name, &root).await.unwrap();
            let upgrade = format!(
                "GET /ws HTTP/1.1\r\nhost: {name}\r\nconnection: Upgrade\r\nupgrade: websocket\r\n\
                 sec-websocket-key: dGhlIHNhbXBsZSBub25jZQ==\r\nsec-websocket-version: 13\r\n\r\n"
            );
            websocket.write_all(upgrade.as_bytes()).await.unwrap();
            let upgraded = read_head(&mut websocket).await.unwrap();
            assert!(upgraded.contains(" 101 "), "{}: {upgraded} {}", front.name, said());
            let mut endless = tls(port, name, &root).await.unwrap();
            endless.write_all(get(name, "/endless").as_bytes()).await.unwrap();
            read_head(&mut endless).await.unwrap();

            // Ten deploys and a new application, and not a byte of its rule is another.
            let kept = |file: &str| std::fs::read(directory.join(file)).unwrap();
            let before: Vec<_> = front.files.iter().map(|(file, _)| kept(file)).collect();
            for at in 0..10 {
                let to = if at % 2 == 0 { &b } else { &a };
                edge.apply(&table(&[&app("shop", &a), &app("blog", to)])).await.unwrap();
                let blog = "blog.apps.example.com";
                let answer = secure(port, blog, &root, &get(blog, "/")).await.unwrap();
                assert_eq!(answer.body, if at % 2 == 0 { "b GET " } else { "a GET " }, "{}", front.name);
            }
            assert_eq!(front.files.iter().map(|(file, _)| kept(file)).collect::<Vec<_>>(), before);
            websocket.write_all(b"ping").await.unwrap();
            let mut back = [0; 4];
            timeout(Duration::from_secs(5), websocket.read_exact(&mut back)).await.unwrap().unwrap();
            assert_eq!(&back, b"ping", "{}", front.name);
            let mut chunk = [0; 1024];
            assert!(timeout(Duration::from_secs(5), endless.read(&mut chunk)).await.unwrap().unwrap() > 0);
            drop((websocket, endless));

            // One that writes alone is replaced under load, and nothing fails.
            let address = b.address;
            let alone = route("env_alone", "alone.apps.example.com", CertificatePolicy::External, service(address));
            edge.apply(&table(&[&alone])).await.unwrap();
            let done = Rc::new(Cell::new(false));
            let load = spawn_local({
                let (done, root) = (Rc::clone(&done), root.clone());
                async move {
                    let name = "alone.apps.example.com";
                    let mut failed = Vec::new();
                    while !done.get() {
                        match secure(port, name, &root, &get(name, "/")).await {
                            Ok(answer) if answer.status == 200 => {}
                            Ok(answer) => failed.push(format!("{} {}", answer.status, answer.body)),
                            Err(why) => failed.push(why),
                        }
                    }
                    failed
                }
            });
            sleep(Duration::from_millis(300)).await;
            b.stop().await;
            sleep(Duration::from_secs(2)).await;
            let _again = Server::at(address, "again").await;
            sleep(Duration::from_millis(500)).await;
            done.set(true);
            assert_eq!(load.await.unwrap(), Vec::<String>::new(), "{}", front.name);
        }
    });
}

#[test]
fn nobody_else_is_believed() {
    if !docker_tests() {
        return;
    }
    on_thread(|| async {
        // The proxy in front is at another address than the one that asks here.
        let of = TestEdge::new("proxy: { behind: { listen: \"127.0.0.1:BEHIND\", trustedProxies: [192.0.2.1] } }");
        let edge = of.open(Faults::default()).await;
        let server = Server::start("a").await;
        let app = route("env_a", "a.example.com", CertificatePolicy::External, service(server.address));
        edge.apply(&table(&[&app])).await.unwrap();
        let forged = "GET /head HTTP/1.1\r\nhost: a.example.com\r\nx-forwarded-for: 192.0.2.66\r\n\
                      x-forwarded-proto: https\r\nx-forwarded-host: evil.example.com\r\nconnection: close\r\n\r\n";
        let head = plain(of.behind, forged).await.unwrap().body.to_lowercase();
        assert!(
            head.contains("x-forwarded-for: 127.0.0.1\r\n") && head.contains("x-forwarded-proto: http\r\n"),
            "{head}"
        );
        assert!(!head.contains("evil"), "{head}");
        assert_eq!(edge.facts().routing_addresses, None);
        assert_eq!((edge.facts().ca_sha256, edge.facts().certificate_hosts.len()), (None, 0));
    });
}
