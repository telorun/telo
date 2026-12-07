//! Certificates as the edge has them: from an ACME authority of the test's own (Pebble, with its DNS server),
//! from files and by DNS-01 with the stock lego. Run with `TELO_REQUIRE_DOCKER_TESTS=1`.

#![cfg(target_os = "linux")]

mod support;

use std::cell::RefCell;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::time::Duration;

use rcgen::{CertificateParams, KeyPair};
use serde_json::{json, Value};
use support::edge::*;
use support::{docker, docker_tests, eventually, on_thread};
use telo_agent::driver::Faults;
use telo_agent::machine::edge::Edge;
use telo_agent_protocol::{CertificatePolicy, RoutingState, TlsState};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::task::spawn_local;

const PEBBLE: &str =
    "ghcr.io/letsencrypt/pebble@sha256:0c81f05db371f436c97fb894bd6d2ab8fc9c8e2ce40f8bef8a8e15941bcd75ef";
const DNS: &str =
    "ghcr.io/letsencrypt/pebble-challtestsrv@sha256:0152c8cb506e2ecba2900ed47d23932e27e3e6575a7d2c8ef93c7719ee3dea4c";

/// An authority, and a DNS server that answers every name with loopback. Both go with the edge they are for.
struct Pebble {
    directory: u16,
    management: u16,
    dns: u16,
    dns_management: u16,
    /// Whom its own addresses are verified by.
    authority: PathBuf,
}

impl Pebble {
    /// It asks for what proves a host at these two ports.
    fn start(of: &TestEdge, http: u16, https: u16) -> Self {
        let [directory, management, dns, dns_management] = [(); 4].map(|()| free_port());
        let config = json!({ "pebble": {
            "listenAddress": format!("127.0.0.1:{directory}"), "managementListenAddress": format!("127.0.0.1:{management}"),
            "certificate": "test/certs/localhost/cert.pem", "privateKey": "test/certs/localhost/key.pem",
            "httpPort": http, "tlsPort": https, "ocspResponderURL": "", "externalAccountBindingRequired": false,
            "keyAlgorithm": "ecdsa", "retryAfter": { "authz": 1, "order": 1 },
            "profiles": { "default": { "description": "", "validityPeriod": 7_776_000 } },
        } });
        let file = of.state.path().join(format!("pebble-{directory}.json"));
        std::fs::write(&file, config.to_string()).unwrap();
        let label = format!("deploy.telo.run/machine={}", of.machine);
        let run = |image: &str, options: &[&str], arguments: &[&str]| {
            let common = ["run", "-d", "--network", "host", "--label", &label];
            docker(&[&common[..], options, &[&pulled(image)], arguments].concat())
        };
        let (dns_at, dns_management_at) = (format!("127.0.0.1:{dns}"), format!("127.0.0.1:{dns_management}"));
        let nothing = ["-http01", "", "-https01", "", "-tlsalpn01", "", "-doh", "", "-defaultIPv6", ""];
        run(DNS, &[], &[&nothing[..], &["-dnsserver", &dns_at, "-management", &dns_management_at]].concat());
        let mounted = format!("{}:/pebble.json:ro", file.display());
        let options = ["-e", "PEBBLE_VA_NOSLEEP=1", "-e", "PEBBLE_WFE_NONCEREJECT=0", "-v", &mounted];
        let pebble = run(PEBBLE, &options, &["-config", "/pebble.json", "-dnsserver", &dns_at]);
        let authority = of.state.path().join(format!("pebble-{directory}.pem"));
        docker(&["cp", &format!("{pebble}:/test/certs/pebble.minica.pem"), authority.to_str().unwrap()]);
        Self { directory, management, dns, dns_management, authority }
    }

    fn acme(&self) -> String {
        format!(
            "acme: {{ directory: \"https://localhost:{}/dir\", caFile: \"{}\" }}",
            self.directory,
            self.authority.display()
        )
    }

    /// The root it signs by.
    async fn root(&self) -> String {
        let authority = pem_of(self.authority.clone());
        let found: RefCell<String> = RefCell::default();
        eventually("pebble", || async {
            let answer = secure(self.management, "localhost", &authority, &get("localhost", "/roots/0")).await;
            let Ok(answer) = answer else { return false };
            *found.borrow_mut() = answer.body;
            true
        })
        .await;
        found.take()
    }
}

#[test]
fn a_host_is_proven_over_http_and_over_tls() {
    if !docker_tests() {
        return;
    }
    on_thread(|| async {
        let server = Server::start("a").await;
        for over_http in [true, false] {
            let of = TestEdge::new("");
            let nowhere = free_port();
            let (http, https) = if over_http { (of.options.http, nowhere) } else { (nowhere, of.options.https) };
            let pebble = Pebble::start(&of, http, https);
            let root = pebble.root().await;
            *of.config.borrow_mut() = format!("proxy: {{ {} }}", pebble.acme());
            let edge = of.open(Faults::default()).await;
            let shop = route("env_a", "shop.example.com", CertificatePolicy::Acme, service(server.address));
            let family = route("env_b", "*.many.example.com", CertificatePolicy::Acme, service(server.address));
            edge.apply(&table(&[&shop, &family])).await.unwrap();
            eventually("a certificate", || async { status(&edge, &shop).is_some_and(|of| of.tls == TlsState::Ready) })
                .await;
            assert!(status(&edge, &shop).unwrap().certificate.unwrap().issuer.contains("Pebble"));
            let answer = secure(of.options.https, "shop.example.com", &root, &get("shop.example.com", "/")).await;
            assert_eq!(answer.unwrap().body, "a GET ");
            // A family of hosts is none an authority proves so.
            let told = status(&edge, &family).unwrap();
            assert_eq!(told.routing, RoutingState::Refused);
            assert!(told.message.unwrap().contains("proxy.certificates"));
            // One that cannot be proven says why.
            let nobody = route("env_c", "blocked.example.com", CertificatePolicy::Acme, service(server.address));
            let block = json!({ "host": "blocked.example.com", "addresses": ["127.0.0.99"] }).to_string();
            let request = format!(
                "POST /add-a HTTP/1.1\r\nhost: x\r\nconnection: close\r\ncontent-length: {}\r\n\r\n{block}",
                block.len()
            );
            assert_eq!(plain(pebble.dns_management, &request).await.unwrap().status, 200);
            edge.apply(&table(&[&shop, &nobody])).await.unwrap();
            eventually("why not", || async { status(&edge, &nobody).is_some_and(|of| of.tls == TlsState::Failed) })
                .await;
            let why = status(&edge, &nobody).unwrap().message.unwrap();
            assert!(why.contains("The certificate for blocked.example.com could not be obtained"), "{why}");
        }
    });
}

#[test]
fn files_are_replaced_with_no_command_and_serve_every_host_they_cover() {
    if !docker_tests() {
        return;
    }
    on_thread(|| async {
        let server = Server::start("a").await;
        let of = TestEdge::new("");
        let (certificate, key) = (of.state.path().join("corp.pem"), of.state.path().join("corp.key"));
        let put = || {
            let pair = KeyPair::generate().unwrap();
            let params = CertificateParams::new(vec!["*.apps.example.com".to_owned()]).unwrap();
            let made = params.self_signed(&pair).unwrap();
            std::fs::write(&certificate, made.pem()).unwrap();
            std::fs::write(&key, pair.serialize_pem()).unwrap();
            made.pem()
        };
        *of.config.borrow_mut() = format!(
            "proxy: {{ certificates: [{{ hosts: [\"*.apps.example.com\"], files: {{ certificate: \"{}\", key: \"{}\" }} }}] }}",
            certificate.display(),
            key.display()
        );
        let edge = of.open(Faults::default()).await;
        let routes: Vec<_> = (0..60)
            .map(|at| {
                route(
                    &format!("env_{at}"),
                    &format!("app-{at}.apps.example.com"),
                    CertificatePolicy::Acme,
                    service(server.address),
                )
            })
            .collect();
        let all = table(&routes.iter().collect::<Vec<_>>());
        let first = put();
        edge.apply(&all).await.unwrap();
        let shown = |root: String, name: &'static str| {
            let port = of.options.https;
            async move { secure(port, name, &root, &get(name, "/")).await }
        };
        assert_eq!(shown(first.clone(), "app-59.apps.example.com").await.unwrap().body, "a GET ");
        assert_eq!(edge.facts().certificate_hosts, ["*.apps.example.com"]);
        let second = put();
        // What every reconcile does.
        edge.apply(&all).await.unwrap();
        assert_eq!(shown(second.clone(), "app-0.apps.example.com").await.unwrap().body, "a GET ");
        assert!(shown(first, "app-0.apps.example.com").await.is_err());
        // One that does not hold leaves it, and is told.
        std::fs::write(&key, KeyPair::generate().unwrap().serialize_pem()).unwrap();
        edge.apply(&all).await.unwrap();
        assert!(edge.facts().faults[0].contains("its key is another's"));
        assert_eq!(shown(second, "app-1.apps.example.com").await.unwrap().body, "a GET ");
        // Nothing was obtained for any of them.
        assert_eq!(obtained(&of), 0);
    });
}

/// How many certificates the proxy obtained itself for a host, beside its edge's own address's, which the machine's
/// own authority signs for another machine's edge to be sent to.
fn obtained(of: &TestEdge) -> usize {
    fn count(directory: &Path) -> usize {
        let Ok(entries) = std::fs::read_dir(directory) else { return 0 };
        let of = |path: PathBuf| {
            let address = path
                .file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| name.parse::<std::net::IpAddr>().is_ok());
            if address {
                0
            } else if path.is_dir() {
                count(&path)
            } else {
                usize::from(path.extension().is_some_and(|of| of == "crt"))
            }
        };
        entries.map(|entry| of(entry.unwrap().path())).sum()
    }
    count(&of.state.path().join("proxy/data/caddy/certificates"))
}

/// What a DNS provider's API is here: it hands a record on to the authority's DNS server, and notes who asked.
async fn provider(dns_management: u16, asked: Rc<RefCell<Vec<String>>>) -> u16 {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    spawn_local(async move {
        loop {
            let Ok((mut stream, _)) = listener.accept().await else { continue };
            let asked = Rc::clone(&asked);
            spawn_local(async move {
                let head = read_head(&mut stream).await?;
                let lower = head.to_lowercase();
                let length =
                    lower.lines().find_map(|line| line.strip_prefix("content-length:")?.trim().parse().ok())?;
                let mut body = vec![0; length];
                stream.read_exact(&mut body).await.ok()?;
                let record: Value = serde_json::from_slice(&body).ok()?;
                let authorization = head.lines().find(|line| line.to_lowercase().starts_with("authorization:"));
                asked.borrow_mut().push(authorization.unwrap_or_default().to_owned());
                let (path, sent) = match lower.starts_with("post /present") {
                    true => ("/set-txt", json!({ "host": record["fqdn"], "value": record["value"] })),
                    false => ("/clear-txt", json!({ "host": record["fqdn"] })),
                };
                let sent = sent.to_string();
                let request = format!(
                    "POST {path} HTTP/1.1\r\nhost: x\r\nconnection: close\r\ncontent-length: {}\r\n\r\n{sent}",
                    sent.len()
                );
                plain(dns_management, &request).await.ok()?;
                stream.write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 2\r\n\r\n{}").await.ok()
            });
        }
    });
    port
}

#[test]
fn a_family_of_hosts_is_proven_by_dns_with_the_credential_alone() {
    if !docker_tests() {
        return;
    }
    on_thread(|| async {
        let server = Server::start("a").await;
        let mut of = TestEdge::new("");
        of.options.acme_client_image = Some(pulled(LEGO));
        let nowhere = free_port();
        let pebble = Pebble::start(&of, nowhere, nowhere);
        let root = pebble.root().await;
        let asked = Rc::default();
        let api = provider(pebble.dns_management, Rc::clone(&asked)).await;
        let credential = of.state.path().join("credential");
        std::fs::write(&credential, "hunter2").unwrap();
        *of.config.borrow_mut() = format!(
            "proxy: {{ {}, certificates: [{{ hosts: [\"*.apps.example.com\"], dns: {{ provider: httpreq, environment: {{ \
             HTTPREQ_ENDPOINT: \"http://127.0.0.1:{api}\", HTTPREQ_USERNAME: telo, HTTPREQ_PASSWORD_FILE: \"{}\", \
             LEGO_DNS_RESOLVERS: \"127.0.0.1:{}\", LEGO_DNS_PROPAGATION_DISABLE_ANS: \"true\", \
             LEGO_DNS_PROPAGATION_DISABLE_RNS: \"true\" }} }} }}] }}",
            pebble.acme(),
            credential.display(),
            pebble.dns
        );
        let edge = of.open(Faults::default()).await;
        let family = route("env_a", "*.apps.example.com", CertificatePolicy::Acme, service(server.address));
        let one = route("env_b", "shop.apps.example.com", CertificatePolicy::Acme, service(server.address));
        let all = table(&[&one, &family]);
        eventually("a certificate by DNS", || async {
            edge.apply(&all).await.unwrap();
            edge.facts().certificate_hosts == ["*.apps.example.com"]
        })
        .await;
        for name in ["shop.apps.example.com", "any.apps.example.com"] {
            let answer = secure(of.options.https, name, &root, &get(name, "/")).await.unwrap();
            assert_eq!(answer.body, "a GET ");
        }
        assert!(!asked.borrow().is_empty());
        assert!(asked.borrow().iter().all(|line| line.ends_with("dGVsbzpodW50ZXIy")), "{asked:?}");
        assert_eq!(obtained(&of), 0);
        // It ran to its end, and is gone. A start later there is nothing to obtain.
        let clients = || {
            let role = "label=deploy.telo.run/role=acme-client";
            let machine = format!("label=deploy.telo.run/machine={}", of.machine);
            support::docker_lines(&["ps", "-aq", "--filter", role, "--filter", &machine])
        };
        eventually("no client", || async { clients().is_empty() }).await;
        let before = asked.borrow().len();
        let again = of.open(Faults::default()).await;
        again.apply(&all).await.unwrap();
        tokio::time::sleep(Duration::from_secs(4)).await;
        assert_eq!((asked.borrow().len(), clients().len()), (before, 0));
    });
}
