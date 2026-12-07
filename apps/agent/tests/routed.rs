//! Applications behind a real stock Caddy, deployed by a real control plane in this process and an agent that
//! is killed and comes again. Run with `TELO_REQUIRE_DOCKER_TESTS=1`.

#![cfg(target_os = "linux")]

mod support;

use std::cell::{Cell, RefCell};
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::rc::Rc;
use std::time::{Duration, Instant};

use support::edge::{edge_options, free_port, get, machine_address, pem_of, secure};
use support::*;
use telo_agent::driver::Faults;
use telo_agent::machine::nf_table::NfTable;
use telo_agent::machine::packet_filter::PacketFilter;
use telorun_http_transport::http::Method;

/// Run by the others, in a container that has the right to the machine's network.
#[test]
#[ignore = "is run by the other tests"]
fn the_table_is_removed() {
    let table = with_own_table("the_table_is_removed", "").unwrap();
    on_thread(|| async move { NfTable::named(&table).remove().await.unwrap() });
}

/// How curl ends where its connection was reset before it was answered over it; 16 is over HTTP/2.
const RESET: &[&str] = &["failed 7", "failed 16", "failed 35", "failed 52", "failed 56"];

/// The proxy's grace, short enough for a test and long enough to tell an early cut from a late one.
const GRACE: Duration = Duration::from_secs(15);

#[test]
fn a_rollout_is_one_effect_wherever_it_is_killed_and_fails_no_request() {
    if !docker_tests() {
        return;
    }
    const TEST: &str = "a_rollout_is_one_effect_wherever_it_is_killed_and_fails_no_request";
    let Some(table) = with_own_table(TEST, "the_table_is_removed") else { return };
    on_thread(|| async {
        let control_plane = ControlPlane::start().await;
        let mut of = Deploying::ready_local(&control_plane, 40).await;
        of.machine.table = Some(table);
        of.machine.edge_options = Some(edge_options(&telo_agent::random::random_hex::<6>().unwrap()));
        // The control plane's own host (its address's, `localhost`) is answered beside the applications', and
        // dialled over its socket.
        let socket = control_plane.socket.display().to_string();
        *of.machine.config.borrow_mut() = format!("controlPlane: {{ upstream: \"{socket}\" }}");
        let https = of.machine.edge_options.as_ref().unwrap().https;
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
        of.healthy(&server("first", ONE_ADDRESS)).await;
        let addresses = of.admin.get(&format!("environments/{}/addresses", of.environment)).await;
        let address = text(&addresses["items"][0], "value");
        let (host, port) = address.strip_prefix("https://").unwrap().rsplit_once(':').unwrap();
        assert_eq!(host, machine_address().to_string(), "{addresses:#}");
        let port: u16 = port.parse().unwrap();
        let root = pem_of(control_plane.socket.parent().unwrap().parent().unwrap().join("ca/root.crt"));
        eventually("the control plane", || async {
            secure(https, "localhost", &root, &get("localhost", "/healthz"))
                .await
                .is_ok_and(|of| of.status == 200)
        })
        .await;
        // Asked on loopback, which names no server: the certificate of the address it came to is shown, the edge's.
        let name = "127.0.0.1".to_owned();
        let version = || async { secure(port, &name, &root, &get(&name, "/version")).await.map(|answer| answer.body) };
        eventually("the address", || async { version().await.is_ok_and(|answer| answer == "first\n") }).await;
        let path = format!("environments/{}/addresses", of.environment);
        eventually("it is told", || async {
            let told = of.admin.get(&path).await;
            told["items"][0]["routing"] == "routed" && told["items"][0]["tls"] == "ready"
        })
        .await;

        seen.borrow_mut().clear();
        of.healthy(&server("second", ONE_ADDRESS)).await;
        of.until_instances(1).await;
        let points = seen.take();
        for point in ["service.switching", "service.switched", "deployment.switched", "drain.begun", "instance.stopped"]
        {
            assert!(points.iter().any(|known| known == point), "{point} of {points:?}");
        }
        let before = loaded(of.machine.state.path());
        let load = Load::start(of.machine.state.path(), &[Asked::secure("the app", port)]);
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
            let made = of.deploy(&server(&format!("killed {at}"), ONE_ADDRESS)).await;
            eventually(point, || async { reached.get() }).await;
            of.machine.kill().await;
            of.machine.start(Faults::default()).await;
            let settled = of.settled(&made).await;
            assert_eq!(settled["status"], "healthy", "{point}: {settled:#}");
            eventually(&format!("one instance after {point}"), || async { of.machine.instances().len() == 1 }).await;
            assert_eq!(version().await.unwrap(), format!("killed {at}\n"), "{point}");
        }
        // Nothing of it changed what answers, so nothing failed.
        assert_eq!(load.failed(), Vec::<String>::new());
        assert_eq!(loaded(of.machine.state.path()), before);

        of.operate(&of.environment, "suspend", serde_json::json!({})).await;
        eventually("suspended", || async {
            secure(port, &name, &root, &get(&name, "/version")).await.is_ok_and(|answer| answer.status == 503)
        })
        .await;
        // Taken off the machine, with everything of it.
        of.machine.kill().await;
        let machine = &of.machine;
        let replaced = machine.replaced(Faults::default());
        telo_agent::teardown::teardown(machine.state.path(), machine.configuration(), false, replaced)
            .await
            .unwrap_or_else(|refusal| panic!("{refusal}"));
        assert_eq!(machine.everything(), Vec::<String>::new());
        assert!(!machine.state.path().join("proxy").exists());
    });
}

/// Whether more arrives in the file a response is written to.
async fn flows(file: &Path) -> bool {
    let size = || std::fs::metadata(file).map_or(0, |metadata| metadata.len());
    let before = size();
    tokio::time::sleep(Duration::from_millis(500)).await;
    size() > before
}

/// When the proxy last took another configuration, which it keeps.
fn loaded(state: &Path) -> std::time::SystemTime {
    std::fs::metadata(state.join("proxy/config/caddy/autosave.json")).unwrap().modified().unwrap()
}

/// An application as it is asked: by whom, and how over the one protocol and the other.
struct Asked {
    name: &'static str,
    url: String,
    protocols: [String; 2],
}

impl Asked {
    fn secure(name: &'static str, port: u16) -> Self {
        let protocols = ["-k --http1.1", "-k --http2"].map(str::to_owned);
        Self { name, url: format!("https://127.0.0.1:{port}/version"), protocols }
    }

    fn plain(name: &'static str, port: u16, host: &str) -> Self {
        let protocols = ["--http1.1", "--http2-prior-knowledge"].map(|protocol| format!("{protocol} -H host:{host}"));
        Self { name, url: format!("http://127.0.0.1:{port}/version"), protocols }
    }
}

/// Requests without a pause, over new connections and over kept ones.
struct Load {
    stop: std::path::PathBuf,
    asking: Vec<(String, Child)>,
}

impl Load {
    fn start(state: &Path, asked: &[Asked]) -> Self {
        let stop = state.join(format!("stop-{}", telo_agent::random::random_hex::<4>().unwrap()));
        let mut asking = Vec::new();
        for Asked { name, url, protocols } in asked {
            for protocol in protocols {
                for path in ["", "?[1-40]"] {
                    let script = format!(
                        "while [ ! -e {} ]; do curl -s {protocol} -o /dev/null -w '%{{http_code}}\\n' '{url}{path}' || echo failed $?; done",
                        stop.display()
                    );
                    let child = Command::new("sh").arg("-c").arg(script).stdout(Stdio::piped()).spawn().unwrap();
                    asking.push((format!("{name} {protocol} {path}"), child));
                }
            }
        }
        Self { stop, asking }
    }

    /// What was not answered 200, by whom it was asked of.
    fn failed(self) -> Vec<String> {
        std::fs::write(&self.stop, "").unwrap();
        let mut failed = Vec::new();
        for (name, child) in self.asking {
            let answers = String::from_utf8(child.wait_with_output().unwrap().stdout).unwrap();
            assert!(answers.lines().count() > 50, "{name}: {answers}");
            // What says how it failed is in the line after it.
            let of = answers.lines().filter(|answer| !matches!(*answer, "200" | "000"));
            failed.extend(of.map(|answer| format!("{name}: {answer}")));
        }
        failed
    }
}

/// What a command prints, with the agent going on meanwhile.
async fn said(command: &str) -> String {
    let command = command.to_owned();
    let output = tokio::task::spawn_blocking(move || Command::new("sh").arg("-c").arg(command).output().unwrap());
    String::from_utf8(output.await.unwrap().stdout).unwrap()
}

/// How an application is asked at its address, once it answers there: behind the proxy listening at `behind`,
/// or at the address itself.
async fn answering(of: &Deploying, environment: &str, name: &'static str, behind: Option<u16>) -> Asked {
    let address = address_of(of, environment).await;
    let host = address.strip_prefix("https://").unwrap().to_owned();
    let asked = || match behind {
        Some(listen) => Asked::plain(name, listen, &host),
        None => Asked::secure(name, host.rsplit_once(':').unwrap().1.parse().unwrap()),
    };
    let Asked { url, protocols, .. } = asked();
    eventually("an answer", || async {
        let curl = format!("curl -s {} -o /dev/null -w '%{{http_code}}' '{url}'", protocols[0]);
        said(&curl).await == "200"
    })
    .await;
    asked()
}

/// The address of an environment, as it is or is to be.
async fn address_of(of: &Deploying, environment: &str) -> String {
    let found = RefCell::new(None);
    eventually("its address", || async {
        let addresses = of.admin.get(&format!("environments/{environment}/addresses")).await;
        let item = &addresses["items"][0];
        *found.borrow_mut() = item["value"].as_str().or(item["wanted"]["value"].as_str()).map(str::to_owned);
        found.borrow().is_some()
    })
    .await;
    found.into_inner().unwrap()
}

/// The instances of one environment, running or not.
fn instances_of(environment: &str) -> Vec<String> {
    docker_lines(&["ps", "-aq", "--filter", &format!("label=deploy.telo.run/environment={environment}")])
}

/// A host whose certificate is a file of the operator's, which no application has.
const SPARE: &str = "spare.example.com";

/// Writes another certificate for it; where its files are.
fn spare_certificate(directory: &Path) -> (std::path::PathBuf, std::path::PathBuf) {
    let (certificate, key) = (directory.join("spare.pem"), directory.join("spare.key"));
    let pair = rcgen::KeyPair::generate().unwrap();
    let made = rcgen::CertificateParams::new(vec![SPARE.to_owned()]).unwrap().self_signed(&pair).unwrap();
    std::fs::write(&key, pair.serialize_pem()).unwrap();
    std::fs::write(&certificate, made.pem()).unwrap();
    (certificate, key)
}

/// Its address and a directory only one instance may write to.
const ADDRESS_AND_DIRECTORY: &str = r#"{"needs":[{"path":"site","type":{"module":"Telo","name":"PublicUrl"},"parameters":{"port":"http","primary":true},"fields":{"url":{"env":"TELO_NEED_SITE__URL"}}},{"path":"data","type":{"module":"Telo","name":"DurableDirectory"},"parameters":{"size":"1Gi","access":"single-writer"},"fields":{"path":{"env":"TELO_NEED_DATA__PATH"}}}],"applications":[]}"#;

/// A server that writes alone, and listens once it is let: its requests are held until then. Told to end, it
/// stops listening and ends after a moment, so that what it was answering is answered, as a server does.
fn writing(name: &str, version: &str) -> Archive {
    let finishing = "trap 'kill $(jobs -p) 2>/dev/null || true; sleep 1; exit 0' TERM\nwait";
    let script = held_back_script(&SERVER.replace("VERSION", version).replace("trap 'exit 0' TERM\nwait", finishing));
    archive_of(name, &[("run.sh", &script), ("inputs.json", PORT_INPUT), ("needs.json", ADDRESS_AND_DIRECTORY)])
}

fn held_back_script(script: &str) -> String {
    script.replacen("set -e\n", "set -e\nuntil [ -e /state/go ]; do sleep 0.1; done\n", 1)
}

/// Lets the instance of an environment that is none of `before` listen, once there is one.
async fn let_go(environment: &str, before: &[String]) {
    tell(environment, before, "go").await;
}

/// Writes `file` in the state directory of the instance of an environment that is none of `before`.
async fn tell(environment: &str, before: &[String], file: &str) {
    let mut instance = None;
    eventually("an instance to tell", || {
        instance = instances_of(environment).into_iter().find(|instance| !before.contains(instance));
        std::future::ready(instance.is_some())
    })
    .await;
    let found: serde_json::Value = serde_json::from_str(&docker(&["inspect", &instance.unwrap()])).unwrap();
    let mounts = found[0]["Mounts"].as_array().unwrap();
    let state = mounts.iter().find(|mount| mount["Destination"] == "/state").unwrap();
    std::fs::write(Path::new(state["Source"].as_str().unwrap()).join(file), "").unwrap();
}

/// A server whose `/cgi-bin/endless` never ends, and whose `/cgi-bin/slow` answers once it is let.
fn serving(name: &str, version: &str) -> Archive {
    archive_of(name, &[("run.sh", &endless(version)), ("inputs.json", PORT_INPUT), ("needs.json", ONE_ADDRESS)])
}

/// The same, listening once it is let.
fn held_back(name: &str, version: &str) -> Archive {
    let script = held_back_script(&endless(version));
    archive_of(name, &[("run.sh", &script), ("inputs.json", PORT_INPUT), ("needs.json", ONE_ADDRESS)])
}

fn endless(version: &str) -> String {
    let endless = "mkdir -p /tmp/www/cgi-bin\n\
                   printf '#!/bin/sh\\necho; while :; do echo .; sleep 0.1; done\\n' > /tmp/www/cgi-bin/endless\n\
                   chmod +x /tmp/www/cgi-bin/endless\n\
                   printf '#!/bin/sh\\nuntil [ -e /state/finish ]; do sleep 0.1; done; echo; echo whole\\n' > /tmp/www/cgi-bin/slow\n\
                   chmod +x /tmp/www/cgi-bin/slow\necho ready";
    SERVER.replace("VERSION", version).replacen("echo ready", endless, 1)
}

/// One WebSocket connection on standard input and output, as busybox's `nc -e` hands it over: text frames
/// shorter than 126 bytes are sent back, and anything else ends it.
const ECHO: &str = r#"key=
while IFS= read -r line; do
  line=${line%?}
  [ -n "$line" ] || break
  case "$line" in [Ss]ec-[Ww]eb[Ss]ocket-[Kk]ey:*) key=${line#*: } ;; esac
done
[ -n "$key" ] || exit 0
accept=$(printf '%s258EAFA5-E914-47DA-95CA-C5AB0DC85B11' "$key" | sha1sum | cut -c1-40 | xxd -r -p | base64)
printf 'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: %s\r\n\r\n' "$accept"
while :; do
  set -- $(dd bs=1 count=6 2>/dev/null | od -An -tu1)
  [ $# = 6 ] && [ $(($1 & 15)) = 1 ] && [ $(($2 & 127)) -lt 126 ] || exit 0
  length=$(($2 & 127)) mask="$3 $4 $5 $6" at=0
  out=$(printf '\\%03o\\%03o' 129 $length)
  for byte in $(dd bs=1 count=$length 2>/dev/null | od -An -tu1); do
    set -- $mask
    shift $((at % 4))
    out="$out$(printf '\\%03o' $((byte ^ $1)))"
    at=$((at + 1))
  done
  printf "$out"
done
"#;

/// A server whose port echoes WebSocket text frames, and nothing else.
fn echoing(name: &str) -> Archive {
    let script = format!(
        "set -e\nmkdir -p /tmp/www\necho ready > /tmp/www/readyz\ncat > /tmp/echo.sh <<'END'\n{ECHO}END\n\
         httpd -f -p \"${{TELO_HOST_HEALTH_LISTEN##*:}}\" -h /tmp/www &\nnc -lk -p \"$PORT\" -e sh /tmp/echo.sh &\n\
         trap 'exit 0' TERM\nwait\n"
    );
    archive_of(name, &[("run.sh", &script), ("inputs.json", PORT_INPUT), ("needs.json", ONE_ADDRESS)])
}

/// Opens a WebSocket at `host` and has a frame echoed every 100 ms, ending at the first that is not; says
/// `open` once it echoed one, and why it ended on standard error.
const CLIENT: &str = r#"
import base64, os, socket, ssl, sys, time
port, host, secure = int(sys.argv[1]), sys.argv[2], sys.argv[3] == "tls"
def exactly(stream, count):
    read = b""
    while len(read) < count:
        more = stream.recv(count - len(read))
        if not more:
            raise EOFError("closed")
        read += more
    return read
def opened():
    stream = socket.create_connection(("127.0.0.1", port), timeout=5)
    if secure:
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        context.check_hostname, context.verify_mode = False, ssl.CERT_NONE
        stream = context.wrap_socket(stream)
    key = base64.b64encode(os.urandom(16)).decode()
    stream.sendall(f"GET / HTTP/1.1\r\nHost: {host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n".encode())
    head = b""
    while not head.endswith(b"\r\n\r\n"):
        head += exactly(stream, 1)
    if b" 101 " not in head.split(b"\r\n")[0]:
        raise ValueError(head.split(b"\r\n")[0])
    return stream
until = time.time() + 30
while True:
    try:
        stream = opened()
        break
    except Exception as error:
        if time.time() > until:
            print(f"never opened: {error}", file=sys.stderr)
            sys.exit(1)
        time.sleep(0.2)
echoed = 0
while True:
    text, mask = f"echo {echoed}".encode(), os.urandom(4)
    try:
        stream.sendall(bytes([0x81, 0x80 | len(text)]) + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(text)))
        head = exactly(stream, 2)
        body = exactly(stream, head[1] & 127)
    except Exception as error:
        print(f"the WebSocket closed after {echoed} echoes: {error!r}", file=sys.stderr)
        sys.exit(1)
    if head[0] != 0x81 or body != text:
        print(f"the WebSocket echoed {body!r} for {text!r}", file=sys.stderr)
        sys.exit(1)
    if echoed == 0:
        print("open", flush=True)
    echoed += 1
    time.sleep(0.1)
"#;

/// A WebSocket to an environment's address, echoing once it says so.
async fn websocket(of: &Deploying, environment: &str, behind: Option<u16>) -> Child {
    let address = address_of(of, environment).await;
    let host = address.strip_prefix("https://").unwrap().to_owned();
    let (port, secure) = match behind {
        Some(listen) => (listen, "plain"),
        None => (host.rsplit_once(':').unwrap().1.parse().unwrap(), "tls"),
    };
    let mut command = Command::new("python3");
    command.args(["-c", CLIENT, &port.to_string(), &host, secure]).stdout(Stdio::piped());
    let mut client = command.spawn().unwrap();
    let mut said = std::io::BufReader::new(client.stdout.take().unwrap());
    let said = tokio::task::spawn_blocking(move || {
        let mut line = String::new();
        std::io::BufRead::read_line(&mut said, &mut line).unwrap();
        line
    });
    assert_eq!(said.await.unwrap(), "open\n", "the WebSocket");
    client
}

#[test]
fn a_rollout_loads_nothing_and_fails_nobody() {
    nobody_fails("a_rollout_loads_nothing_and_fails_nobody", false, 42);
}

#[test]
fn a_rollout_behind_a_proxy_loads_nothing_and_fails_nobody() {
    nobody_fails("a_rollout_behind_a_proxy_loads_nothing_and_fails_nobody", true, 43);
}

fn nobody_fails(test: &str, behind: bool, pool: u8) {
    if !docker_tests() {
        return;
    }
    let Some(table) = with_own_table(test, "the_table_is_removed") else { return };
    on_thread(|| async move {
        let control_plane = ControlPlane::start().await;
        let mut of = Deploying::ready(&control_plane, pool).await;
        of.machine.table = Some(table.clone());
        let mut options = edge_options(&telo_agent::random::random_hex::<6>().unwrap());
        options.grace = GRACE;
        of.machine.edge_options = Some(options);
        let listen = free_port();
        *of.machine.config.borrow_mut() = match behind {
            true => format!("proxy: {{ behind: {{ listen: \"127.0.0.1:{listen}\" }} }}"),
            false => {
                let (certificate, key) = spare_certificate(of.machine.state.path());
                format!(
                    "proxy: {{ certificates: [{{ hosts: [{SPARE}], files: {{ certificate: \"{}\", key: \"{}\" }} }}] }}",
                    certificate.display(),
                    key.display()
                )
            }
        };
        let waits = Rc::new(Cell::new(0));
        let counted = Rc::clone(&waits);
        of.machine
            .start(Faults::at(move |point| {
                counted.set(counted.get() + u32::from(point == "proxy.waiting"));
                false
            }))
            .await;
        let of = of.app().await;
        if behind {
            let path = format!("targets/{}", of.target);
            let version = format!("\"{}\"", of.admin.get(&path).await["version"]);
            let domains = serde_json::json!({ "baseDomains": ["apps.example.com"] });
            of.admin.json(Method::PATCH, &path, &[("if-match", &version)], domains).await;
        }
        let state = of.machine.state.path().to_owned();
        let other = of.another_app("Other").await;
        of.operate(&other, "scale", serde_json::json!({ "replicas": 2 })).await;
        assert_eq!(of.settled(&of.deploy(&serving("Shop", "a")).await).await["status"], "healthy");
        assert_eq!(of.settled(&of.deploy_to(&other, &serving("Other", "first")).await).await["status"], "healthy");
        let mut all = Vec::new();
        for (name, environment) in [("a", &of.environment), ("b", &other)] {
            all.push(answering(&of, environment, name, behind.then_some(listen)).await);
        }
        let Asked { url, protocols, .. } = &all[0];
        let streamed = state.join("endless");
        let script = format!(
            "exec curl -sN {} '{}' > {}",
            protocols[0],
            url.replace("version", "cgi-bin/endless"),
            streamed.display()
        );
        let mut endless = Command::new("sh").arg("-c").arg(script).spawn().unwrap();
        let sockets = of.another_app("Sockets").await;
        assert_eq!(of.settled(&of.deploy_to(&sockets, &echoing("Sockets")).await).await["status"], "healthy");
        let mut socket = websocket(&of, &sockets, behind.then_some(listen)).await;
        let before = loaded(&state);

        // Deployed fifty times, scaled, started anew, and the packet filter taken from under it.
        let load = Load::start(&state, &all);
        for at in 0..50 {
            let made = of.deploy_to(&other, &serving("Other", &format!("again {at}"))).await;
            assert_eq!(of.settled(&made).await["status"], "healthy");
        }
        of.operate(&other, "scale", serde_json::json!({ "replicas": 3 })).await;
        of.until_instances(5).await;
        of.operate(&other, "scale", serde_json::json!({ "replicas": 2 })).await;
        of.until_instances(4).await;
        let restart = of.operate(&other, "restart", serde_json::json!({})).await;
        assert_eq!(of.settled(&restart).await["status"], "healthy");
        NfTable::named(&table).remove().await.unwrap();
        let began = Instant::now();
        let url = &all[1];
        let curl = format!("curl -s -m 10 {} -o /dev/null -w '%{{http_code}}' '{}'", url.protocols[0], url.url);
        let answer = said(&curl).await;
        assert_eq!((answer.as_str(), began.elapsed() < Duration::from_secs(2)), ("200", true), "{:?}", began.elapsed());
        of.until_instances(4).await;
        assert_eq!(load.failed(), Vec::<String>::new());

        // What was sent to the instance that is killed is lost, and nothing else.
        let load = Load::start(&state, &all);
        tokio::time::sleep(Duration::from_millis(500)).await;
        let label = format!("label=deploy.telo.run/environment={other}");
        let instances = docker_lines(&["ps", "-q", "--filter", &label]);
        docker(&["kill", &instances[0]]);
        eventually("it runs again", || async { docker_lines(&["ps", "-q", "--filter", &label]).len() == 2 }).await;
        tokio::time::sleep(Duration::from_secs(2)).await;
        let failed = load.failed();
        assert!(failed.len() <= 4 && failed.iter().all(|of| of.starts_with("b ")), "{failed:?}");
        assert_eq!(loaded(&state), before);

        let proxy = of.machine.edge_options.as_ref().unwrap().name.clone();
        // Every kind of load, while one that writes alone is replaced: it waits for what that one holds, so no
        // request that reached an instance or was held fails.
        let writer = of.another_app("Writer").await;
        let made = of.deploy_to(&writer, &writing("Writer", "w 0")).await;
        let_go(&writer, &[]).await;
        assert_eq!(of.settled(&made).await["status"], "healthy");
        all.push(answering(&of, &writer, "w", behind.then_some(listen)).await);
        let third = of.another_app("Third").await;
        let load = Load::start(&state, &all);
        let mut kinds = vec!["an address", "a suspension", "a resumption", "no address"];
        if !behind {
            kinds.insert(3, "another certificate file");
        }
        for (at, kind) in kinds.into_iter().enumerate() {
            let replaced = instances_of(&writer);
            let made = of.deploy_to(&writer, &writing("Writer", &format!("w {}", at + 1))).await;
            eventually(&format!("{kind}: the one that writes alone is stopped"), || async {
                !instances_of(&writer).contains(&replaced[0])
            })
            .await;
            let (before, waited) = (loaded(&state), waits.get());
            match kind {
                // Loaded with its first version, before anything listens there.
                "an address" => drop(of.deploy_to(&third, &held_back("Third", "c")).await),
                "a suspension" => drop(of.operate(&third, "suspend", serde_json::json!({})).await),
                "a resumption" => drop(of.operate(&third, "resume", serde_json::json!({})).await),
                "another certificate file" => {
                    spare_certificate(&state);
                    drop(of.admin.post(&format!("targets/{}/test", of.target), serde_json::json!({})).await);
                }
                _ => drop(of.admin.delete(&format!("environments/{third}")).await),
            }
            eventually(&format!("{kind} waits"), || async { waits.get() > waited }).await;
            assert_eq!(loaded(&state), before, "{kind}");
            let_go(&writer, &replaced).await;
            eventually(&format!("{kind} is loaded"), || async { loaded(&state) != before }).await;
            assert_eq!(of.settled(&made).await["status"], "healthy", "{kind}");
            if matches!(kind, "an address" | "a resumption") {
                // Started once its routes are in force, and holding nothing after.
                let_go(&third, &[]).await;
            }
        }
        eventually("nothing of the third", || async { instances_of(&third).is_empty() }).await;
        let (reset, failed): (Vec<_>, Vec<_>) =
            load.failed().into_iter().partition(|of| RESET.iter().any(|reset| of.ends_with(reset)));
        eprintln!("loads beside a replacement: {} connections reset while being opened", reset.len());
        assert_eq!(failed, Vec::<String>::new(), "{}", said(&format!("docker logs {proxy} 2>&1 | tail -20")).await);
        assert!(endless.try_wait().unwrap().is_none(), "what does not end ended");
        assert!(flows(&streamed).await, "what does not end stopped");
        assert!(socket.try_wait().unwrap().is_none(), "the WebSocket closed");
        endless.kill().unwrap();
        endless.wait().unwrap();

        // Another proxy: what the one before holds goes on until it ends or the grace does, and nothing new fails.
        of.machine.kill().await;
        let earlier = docker(&["inspect", "-f", "{{.Id}}", &proxy]);
        let mut open = Open::start(&all[0], &state, "1", false);
        let slow = open.slow.take().unwrap();
        replace_proxy(&of, 300);
        let drained = Rc::new(Cell::new(None));
        let noted = Rc::clone(&drained);
        of.machine
            .start(Faults::at(move |point| {
                if point == "proxy.drained" && noted.get().is_none() {
                    noted.set(Some(Instant::now()));
                }
                false
            }))
            .await;
        let switched = when(&drained).await;
        let later = other_proxy(&of, &earlier);
        assert!(!listens(&earlier) && listens(&later), "the earlier proxy listens still");
        let load = Load::start(&state, &all);
        tell(&of.environment, &[], "finish").await;
        let slow = tokio::task::spawn_blocking(move || slow.wait_with_output().unwrap());
        assert_eq!(String::from_utf8(slow.await.unwrap().stdout).unwrap(), "whole\n", "the slow request");
        open.goes_on(&mut socket, &earlier, switched + GRACE - Duration::from_secs(2)).await;
        open.ends(&mut socket, &earlier, switched, switched + GRACE + Duration::from_secs(15)).await;
        assert_eq!(load.failed(), Vec::<String>::new());
        eventually("the name for the other proxy", || async {
            docker_lines(&["inspect", "-f", "{{.Id}}", &proxy]).first().is_some_and(|id| *id == later)
        })
        .await;

        // Killed while the one before drains, the next agent drains it again and cuts nothing before the grace.
        of.machine.kill().await;
        let earlier = later;
        let mut socket = websocket(&of, &sockets, behind.then_some(listen)).await;
        let mut open = Open::start(&all[0], &state, "2", true);
        replace_proxy(&of, 320);
        let drained = Rc::new(Cell::new(None));
        let noted = Rc::clone(&drained);
        of.machine
            .start(Faults::at(move |point| {
                if point == "proxy.drained" && noted.get().is_none() {
                    noted.set(Some(Instant::now()));
                }
                noted.get().is_some()
            }))
            .await;
        let switched = when(&drained).await;
        of.machine.kill().await;
        tokio::time::sleep(Duration::from_secs(3)).await;
        let restarted = Instant::now();
        of.machine.start(Faults::default()).await;
        assert!(!listens(&earlier), "the earlier proxy listens again");
        open.goes_on(&mut socket, &earlier, switched + GRACE - Duration::from_secs(2)).await;
        open.ends(&mut socket, &earlier, switched, restarted + GRACE + Duration::from_secs(15)).await;
        let later = other_proxy(&of, &earlier);
        eventually("the name for the last proxy", || async {
            docker_lines(&["inspect", "-f", "{{.Id}}", &proxy]).first().is_some_and(|id| *id == later)
        })
        .await;

        // With the agent away the proxy starts again by itself, and what it dials leads where it did.
        of.machine.kill().await;
        let answers = |within: u32| {
            let Asked { url, protocols, .. } = &all[1];
            format!("curl -s -m {within} {} -o /dev/null -w '%{{http_code}}' '{url}'", protocols[0])
        };
        docker(&["restart", "-t", "1", &proxy]);
        eventually("it serves", || async { said(&answers(5)).await == "200" }).await;
        // The machine starts again: nothing of the agent's is in force, no instance runs, and the proxy is there
        // before the agent. What is asked meanwhile waits.
        NfTable::named(&table).remove().await.unwrap();
        for instance in of.machine.running_instances() {
            docker(&["kill", &instance]);
        }
        docker(&["restart", "-t", "1", &proxy]);
        let waits = tokio::task::spawn_local({
            // Once it listens.
            let listens =
                format!("until curl -sk -m 1 -o /dev/null '{}' || [ $? = 28 ]; do sleep 0.1; done", all[1].url);
            let asks = format!("{listens}; {}", answers(30));
            async move { said(&asks).await }
        });
        tokio::time::sleep(Duration::from_secs(2)).await;
        assert!(!waits.is_finished());
        of.machine.start(Faults::default()).await;
        assert_eq!(waits.await.unwrap(), "200");
        eventually("both", || async { docker_lines(&["ps", "-q", "--filter", &label]).len() == 2 }).await;
        eventually("the other one", || async {
            let Asked { url, protocols, .. } = &all[0];
            said(&format!("curl -s -m 5 {} -o /dev/null -w '%{{http_code}}' '{url}'", protocols[0])).await == "200"
        })
        .await;
    });
}

/// What is open through the proxy in force while another takes its place: a response that never ends, and one
/// that is slow to come.
struct Open {
    endless: Child,
    streamed: std::path::PathBuf,
    slow: Option<Child>,
}

impl Open {
    fn start(asked: &Asked, state: &Path, name: &str, quick: bool) -> Self {
        let Asked { url, protocols, .. } = asked;
        let streamed = state.join(format!("endless-{name}"));
        let endless = format!(
            "exec curl -sN {} '{}' > {}",
            protocols[0],
            url.replace("version", "cgi-bin/endless"),
            streamed.display()
        );
        let endless = Command::new("sh").arg("-c").arg(endless).spawn().unwrap();
        let slow = (!quick).then(|| {
            let slow = format!("exec curl -s {} '{}'", protocols[0], url.replace("version", "cgi-bin/slow"));
            Command::new("sh").arg("-c").arg(slow).stdout(Stdio::piped()).spawn().unwrap()
        });
        Self { endless, streamed, slow }
    }

    /// Until `until`, the WebSocket echoes, the response goes on, and the earlier proxy is there.
    async fn goes_on(&mut self, socket: &mut Child, earlier: &str, until: Instant) {
        let began = Instant::now();
        assert!(began < until, "too late to look");
        while Instant::now() < until {
            assert!(socket.try_wait().unwrap().is_none(), "the WebSocket closed after {:?}", began.elapsed());
            assert!(self.endless.try_wait().unwrap().is_none(), "the response ended after {:?}", began.elapsed());
            assert!(flows(&self.streamed).await, "the response stopped after {:?}", began.elapsed());
        }
        assert!(!docker_lines(&["inspect", "-f", "{{.Id}}", earlier]).is_empty(), "the earlier proxy ended early");
    }

    /// By `until`, both are closed and the earlier proxy is gone.
    async fn ends(&mut self, socket: &mut Child, earlier: &str, switched: Instant, until: Instant) {
        loop {
            let closed = socket.try_wait().unwrap().is_some() && self.endless.try_wait().unwrap().is_some();
            if closed && docker_lines(&["inspect", "-f", "{{.Id}}", earlier]).is_empty() {
                eprintln!("what the earlier proxy held was closed {:?} after the switch", switched.elapsed());
                return;
            }
            assert!(Instant::now() < until, "what the earlier proxy held outlived its grace");
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    }
}

/// Changes the pinned proxy's settings, which makes another proxy.
fn replace_proxy(of: &Deploying, memory_mib: u64) {
    let config = of.machine.config.borrow().clone();
    let replaced = match config.contains("memoryMiB: ") {
        true => {
            let at = config.find("memoryMiB: ").unwrap() + "memoryMiB: ".len();
            let end = at + config[at..].find(',').unwrap();
            format!("{}{memory_mib}{}", &config[..at], &config[end..])
        }
        false => config.replacen("proxy: {", &format!("proxy: {{ memoryMiB: {memory_mib},"), 1),
    };
    *of.machine.config.borrow_mut() = replaced;
}

/// When a point was reached.
async fn when(reached: &Cell<Option<Instant>>) -> Instant {
    let began = Instant::now();
    loop {
        if let Some(at) = reached.get() {
            return at;
        }
        assert!(began.elapsed() < Duration::from_secs(90), "the proxy is never replaced");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

/// The proxy of the machine that is not `earlier`.
fn other_proxy(of: &Deploying, earlier: &str) -> String {
    let filters = ["--filter", &format!("label=deploy.telo.run/machine={}", of.machine.id())];
    let role = ["--filter", "label=deploy.telo.run/role=deploy-proxy"];
    let all = docker_lines(&[&["ps", "-q", "--no-trunc"][..], &filters, &role].concat());
    let others: Vec<_> = all.into_iter().filter(|id| id != earlier).collect();
    assert_eq!(others.len(), 1, "{others:?}");
    others[0].clone()
}

/// Whether a proxy listens on a port, by what its own processes show: as root with every right, since an
/// executable with a file's capability hides its descriptors from its own user.
fn listens(proxy: &str) -> bool {
    let netstat = docker(&["exec", "--privileged", "--user", "0", proxy, "netstat", "-ltnp"]);
    netstat.lines().any(|line| line.contains("/caddy"))
}

#[test]
fn a_load_that_waits_is_done_wherever_it_is_killed_and_waits_no_longer_than_its_bound() {
    if !docker_tests() {
        return;
    }
    const TEST: &str = "a_load_that_waits_is_done_wherever_it_is_killed_and_waits_no_longer_than_its_bound";
    let Some(table) = with_own_table(TEST, "the_table_is_removed") else { return };
    on_thread(|| async {
        let control_plane = ControlPlane::start().await;
        let mut of = Deploying::ready(&control_plane, 44).await;
        of.machine.table = Some(table);
        of.machine.edge_options = Some(edge_options(&telo_agent::random::random_hex::<6>().unwrap()));
        let waiting = Rc::new(Cell::new(false));
        let noted = Rc::clone(&waiting);
        of.machine
            .start(Faults::at(move |point| {
                noted.set(noted.get() || point == "proxy.waiting");
                noted.get()
            }))
            .await;
        let of = of.app().await;
        let writer = of.environment.clone();
        let made = of.deploy(&writing("Shop", "w 0")).await;
        let_go(&writer, &[]).await;
        assert_eq!(of.settled(&made).await["status"], "healthy");
        answering(&of, &writer, "w", None).await;

        // Killed while it waits for the one that writes alone, it is loaded by the next agent. A new address is
        // loaded with its environment's first version, before anything answers there.
        let second = of.another_app("Second").await;
        let replaced = instances_of(&writer);
        let made = of.deploy(&writing("Shop", "w 1")).await;
        eventually("the one that writes alone is stopped", || async { !instances_of(&writer).contains(&replaced[0]) })
            .await;
        let before = loaded(of.machine.state.path());
        let deployed = of.deploy_to(&second, &held_back("Second", "b")).await;
        eventually("a load waits", || async { waiting.get() }).await;
        of.machine.kill().await;
        assert_eq!(loaded(of.machine.state.path()), before);
        let waits: Rc<RefCell<Vec<Instant>>> = Rc::default();
        let noted = Rc::clone(&waits);
        of.machine
            .start(Faults::at(move |point| {
                if point == "proxy.waiting" {
                    noted.borrow_mut().push(Instant::now());
                }
                false
            }))
            .await;
        let_go(&writer, &replaced).await;
        assert_eq!(of.settled(&made).await["status"], "healthy");
        let_go(&second, &[]).await;
        assert_eq!(of.settled(&deployed).await["status"], "healthy");
        answering(&of, &second, "b", None).await;
        assert_ne!(loaded(of.machine.state.path()), before);

        // Beside one that keeps ending, another's new address is loaded after a wait no longer than its bound, and
        // answers once it is ready.
        let crashing = of.another_app("Crashing").await;
        let first = SERVER.replace("VERSION", "c").replacen(
            "set -e\n",
            "set -e\n[ ! -e /state/served ] || exit 3\ntouch /state/served\n",
            1,
        );
        let script = first.replace("trap 'exit 0' TERM\nwait", "sleep 3\nexit 3");
        let ends =
            archive_of("Crashing", &[("run.sh", &script), ("inputs.json", PORT_INPUT), ("needs.json", ONE_ADDRESS)]);
        assert_eq!(of.settled(&of.deploy_to(&crashing, &ends).await).await["status"], "healthy");
        let crashed = || async {
            let state = docker_lines(&["inspect", "-f", "{{.State.Status}}", &instances_of(&crashing)[0]]);
            state.first().is_some_and(|state| state != "running")
        };
        eventually("it ends", crashed).await;
        let fourth = of.another_app("Fourth").await;
        let (before, waited) = (loaded(of.machine.state.path()), waits.borrow().len());
        let deployed = of.deploy_to(&fourth, &serving("Fourth", "d")).await;
        let began = Instant::now();
        while loaded(of.machine.state.path()) == before {
            assert!(began.elapsed() < Duration::from_secs(90), "its address is never loaded");
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        if let Some(wait) = waits.borrow().get(waited) {
            let bound = telo_agent::bounds::LOAD_WAIT + Duration::from_secs(2);
            assert!(wait.elapsed() <= bound, "the load waited {:?}", wait.elapsed());
        }
        let ready = async {
            loop {
                if let Some(instance) = instances_of(&fourth).first() {
                    let address = of.machine.address(instance);
                    if fetch(&format!("http://{address}:8080/version")).await.is_some() {
                        return Instant::now();
                    }
                }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        };
        let ready = tokio::time::timeout(Duration::from_secs(60), ready).await.unwrap();
        let port = address_of(&of, &fourth).await.rsplit_once(':').unwrap().1.to_owned();
        let asked = format!("curl -sk -m 2 -o /dev/null -w '%{{http_code}}' 'https://127.0.0.1:{port}/version'");
        while said(&asked).await != "200" {
            assert!(ready.elapsed() < Duration::from_secs(30), "the address does not answer");
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        assert_eq!(of.settled(&deployed).await["status"], "healthy");
    });
}

/// By hand, with `TELO_AGENT_TEST_OPEN_MIRROR=1`: it fetches from the registry the images are published at.
#[test]
#[ignore = "fetches from the public registry"]
fn the_pinned_images_are_had_through_the_control_plane_unmodified() {
    if !docker_tests() {
        return;
    }
    on_thread(|| async {
        assert!(std::env::var(OPEN_MIRROR).is_ok(), "{OPEN_MIRROR} is not set");
        let control_plane = ControlPlane::start().await;
        let mut of = Deploying::ready(&control_plane, 41).await;
        let mut options = edge_options(&telo_agent::random::random_hex::<6>().unwrap());
        options.image = None;
        let name = options.name.clone();
        of.machine.edge_options = Some(options);
        of.machine.start(Faults::default()).await;
        let of = of.app().await;
        of.healthy(&server("first", ONE_ADDRESS)).await;
        let image = docker(&["inspect", "-f", "{{.Config.Image}}", &name]);
        assert!(image.starts_with(&format!("telo-agent/{}:", of.machine.id())), "{image}");
        // What lets it listen below 1024 came with it.
        assert!(docker(&["exec", &name, "getcap", "/usr/bin/caddy"]).contains("cap_net_bind_service"));
    });
}

// ---- one proxy handing a host to another

/// A stock Caddy of the pinned release on the machine's own network, configured whole over an admin address of
/// loopback, as two machines' proxies are.
struct Peer {
    name: String,
    admin: u16,
}

impl Peer {
    fn start(machine: &str) -> Self {
        let name = format!("telo-routed-peer-{}", telo_agent::random::random_hex::<6>().unwrap());
        let admin = free_port();
        let label = format!("deploy.telo.run/machine={machine}");
        let caddy = support::edge::pulled(support::edge::CADDY);
        let admin_at = format!("CADDY_ADMIN=127.0.0.1:{admin}");
        docker(&[
            "run",
            "-d",
            "--name",
            &name,
            "--label",
            &label,
            "--network",
            "host",
            "-e",
            &admin_at,
            &caddy,
            "caddy",
            "run",
        ]);
        Self { name, admin }
    }

    async fn load(&self, configuration: &serde_json::Value) {
        let mut configuration = configuration.clone();
        configuration["admin"] = serde_json::json!({ "listen": format!("127.0.0.1:{}", self.admin) });
        let file = tempfile::NamedTempFile::new().unwrap();
        std::fs::write(file.path(), configuration.to_string()).unwrap();
        let path = file.path().display().to_string();
        let post = format!(
            "curl -sS -m 30 -o /dev/null -w '%{{http_code}}' -H 'Content-Type: application/json' --data-binary @{path} \
             http://127.0.0.1:{}/load",
            self.admin
        );
        eventually("the proxy takes the configuration", || async { said(&post).await == "200" }).await;
    }

    async fn get(&self, path: &str) -> String {
        said(&format!("curl -sS -m 5 http://127.0.0.1:{}{path}", self.admin)).await
    }
}

impl Drop for Peer {
    fn drop(&mut self) {
        docker_lines(&["rm", "-f", "-v", &self.name]);
    }
}

/// An ACME directory that is never there: it counts how often it was asked, and answers 500.
fn failing_directory() -> (u16, std::sync::Arc<std::sync::atomic::AtomicUsize>) {
    use std::io::{BufRead, BufReader, Write};
    let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let port = listener.local_addr().unwrap().port();
    let asked = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let counted = std::sync::Arc::clone(&asked);
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let mut line = String::new();
            if BufReader::new(&stream).read_line(&mut line).is_ok() && line.contains("/directory") {
                counted.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            }
            let answer = "HTTP/1.1 500 Internal Server Error\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
            drop((&stream).write_all(answer.as_bytes()));
        }
    });
    (port, asked)
}

/// What the forwarding rests on, of the pinned Caddy as it is: a proxy reaches another at the address it reports
/// (`https://<address>`), verified by that machine's own authority given inline, with the original host set again
/// (Caddy otherwise sends the upstream's), and its client's address put in place of any it was told; the other
/// routes by that host where the connection names no server, and believes the address from that proxy alone; and a
/// configuration that differs by a certificate's attempt alone tries the certificate again within that load.
#[test]
fn a_proxy_hands_a_host_to_another_proxy_as_it_was_asked() {
    if !docker_tests() {
        return;
    }
    on_thread(|| async {
        let machine = telo_agent::random::random_hex::<6>().unwrap();
        let (destination, source) = (Peer::start(&machine), Peer::start(&machine));
        let (edge, front) = (free_port(), free_port());
        let (directory, asked) = failing_directory();
        let answer = "dst client={http.vars.client_ip} xff={http.request.header.X-Forwarded-For} \
                      proto={http.request.header.X-Forwarded-Proto} fhost={http.request.header.X-Forwarded-Host} \
                      host={http.request.host} sni={http.request.tls.server_name}";
        let destination_with = |attempt: u32| {
            serde_json::json!({
                "apps": {
                    "pki": { "certificate_authorities": { "telo-test": { "name": "Telo", "install_trust": false } } },
                    "tls": {
                        "automation": { "policies": [
                            { "subjects": ["127.0.0.1"], "issuers": [{ "module": "internal", "ca": "telo-test" }] },
                            { "subjects": ["c.example.com"], "issuers": [{
                                "module": "acme", "ca": format!("http://127.0.0.1:{directory}/directory")
                            }] },
                        ] },
                        "certificates": { "automate": ["127.0.0.1", "c.example.com"] },
                    },
                    "http": { "servers": { "edge": {
                        "listen": [format!("127.0.0.1:{edge}")],
                        "tls_connection_policies": [{ "default_sni": "127.0.0.1" }],
                        "automatic_https": { "disable_redirects": true },
                        "trusted_proxies": { "source": "static", "ranges": ["127.0.0.1/32"] },
                        "routes": [
                            { "match": [{ "host": ["a.example.com"] }],
                              "handle": [{ "handler": "static_response", "body": answer }], "terminal": true },
                            { "@id": format!("telo-attempt-c.example.com-{attempt}"),
                              "match": [{ "host": ["c.example.com"] }],
                              "handle": [{ "handler": "static_response", "body": "c" }], "terminal": true },
                            { "handle": [{ "handler": "static_response", "status_code": 404,
                                           "body": "none host={http.request.host}" }] },
                        ],
                    } } },
                },
            })
        };
        destination.load(&destination_with(0)).await;
        let authority: serde_json::Value = serde_json::from_str(&destination.get("/pki/ca/telo-test").await).unwrap();
        let root = authority["root_certificate"].as_str().unwrap().to_owned();
        let inline: String = root.lines().filter(|line| !line.starts_with("-----")).collect();
        let root_file = tempfile::NamedTempFile::new().unwrap();
        std::fs::write(root_file.path(), &root).unwrap();
        let root_path = root_file.path().display().to_string();

        // The other machine's own address: no name is sent, its certificate is the address's, its routes by host.
        let direct = format!("curl -sS -m 5 --cacert {root_path} -H 'Host: a.example.com' https://127.0.0.1:{edge}/");
        eventually("the edge answers its address", || async { said(&direct).await.starts_with("dst ") }).await;
        assert!(said(&direct).await.contains("host=a.example.com sni="), "{}", said(&direct).await);

        let forwarded = |set_host: bool| {
            let mut headers = serde_json::json!({
                "X-Forwarded-For": ["{http.vars.client_ip}"],
                "X-Forwarded-Proto": ["{http.request.scheme}"],
                "X-Forwarded-Host": ["{http.request.hostport}"],
            });
            if set_host {
                headers["Host"] = serde_json::json!(["{http.request.hostport}"]);
            }
            serde_json::json!({ "apps": { "http": { "servers": { "front": {
                "listen": [format!("127.0.0.1:{front}")],
                "automatic_https": { "disable": true },
                // Its own client, a proxy in front of it, is believed: what it adds is its client's address.
                "trusted_proxies": { "source": "static", "ranges": ["127.0.0.1/32"] },
                "routes": [{ "match": [{ "host": ["a.example.com"] }], "handle": [{
                    "handler": "reverse_proxy",
                    "upstreams": [{ "dial": format!("127.0.0.1:{edge}") }],
                    "headers": { "request": { "set": headers } },
                    "transport": {
                        "protocol": "http",
                        "versions": ["1.1"],
                        "keep_alive": { "enabled": false },
                        "tls": { "ca": { "provider": "inline", "trusted_ca_certs": [inline] } },
                    },
                }], "terminal": true }],
            } } } } })
        };
        let through = "curl -sS -m 5 -H 'Host: a.example.com' -H 'X-Forwarded-For: 203.0.113.9' \
                       http://127.0.0.1:{front}/"
            .replace("{front}", &front.to_string());
        // Without the host set again, the other is asked for the upstream's.
        source.load(&forwarded(false)).await;
        eventually("the front answers", || async { said(&through).await.starts_with("none host=127.0.0.1") }).await;
        source.load(&forwarded(true)).await;
        eventually("the host is handed over", || async { said(&through).await.starts_with("dst ") }).await;
        let seen = said(&through).await;
        // What the front set is what arrives, not what it would have added after it ("203.0.113.9, 127.0.0.1").
        assert!(seen.contains("client=203.0.113.9 xff=203.0.113.9 "), "{seen}");
        assert!(seen.contains("proto=http fhost=a.example.com host=a.example.com"), "{seen}");

        // A certificate that failed is tried again by a configuration that differs by its attempt alone.
        let settled = || asked.load(std::sync::atomic::Ordering::SeqCst);
        eventually("the certificate is tried", || async { settled() > 0 }).await;
        let mut before = settled();
        loop {
            tokio::time::sleep(Duration::from_secs(5)).await;
            if settled() == before {
                break;
            }
            before = settled();
        }
        destination.load(&destination_with(1)).await;
        eventually("the certificate is tried again", || async { settled() > before }).await;
        drop((destination, source));
        assert!(
            docker_lines(&["ps", "-aq", "--filter", &format!("label=deploy.telo.run/machine={machine}")]).is_empty()
        );
    });
}

/// A machine of its own on a network of the test's own: a stock Caddy of the pinned release, configured whole over
/// an admin address of its own network, with an address no other machine of the test has.
struct Bridged {
    name: String,
    address: String,
}

impl Bridged {
    fn start(machine: &str, network: &str) -> Self {
        let name = format!("telo-routed-edge-{}", telo_agent::random::random_hex::<6>().unwrap());
        let label = format!("deploy.telo.run/machine={machine}");
        let caddy = support::edge::pulled(support::edge::CADDY);
        docker(&[
            "run",
            "-d",
            "--name",
            &name,
            "--label",
            &label,
            "--network",
            network,
            "-e",
            "CADDY_ADMIN=0.0.0.0:2019",
            &caddy,
            "caddy",
            "run",
        ]);
        let address = docker(&["inspect", "-f", "{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}", &name]);
        Self { name, address }
    }

    /// Loads what the agent's own configuration makes of `table` behind a plain listener, with an instance of
    /// its own beside it that says who it is and the `X-Forwarded-For` it was sent.
    async fn load(&self, table: Vec<telo_agent::machine::edge::EdgeRoute>) {
        use telo_agent::machine::caddy::configuration::{plan, Asked, EdgeOptions};
        let config = telo_agent::config::Config::load(Some(
            "proxy: { behind: { listen: \"0.0.0.0:8080\", trustedProxies: [192.0.2.1] } }\n#",
        ))
        .unwrap();
        let options = EdgeOptions::default();
        let table = telo_agent::machine::edge::RouteTable { routes: table, sessions: None, control_plane: Vec::new() };
        let asked = Asked {
            table: &table,
            config: &config,
            options: &options,
            provided: &[],
            authority: None,
            intermediate: None,
            ask: None,
            acme_authority: None,
            machine: Some(self.address.parse().unwrap()),
        };
        let planned = plan(&asked);
        assert!(
            planned.refused.is_empty() && planned.pending.is_empty(),
            "{:?} {:?}",
            planned.refused,
            planned.pending
        );
        let mut configuration = planned.configuration;
        configuration["admin"] = serde_json::json!({ "listen": "0.0.0.0:2019" });
        configuration.as_object_mut().unwrap().remove("logging");
        configuration["apps"]["http"]["servers"]["instance"] = serde_json::json!({
            "listen": ["127.0.0.1:9000"],
            "routes": [{ "handle": [{
                "handler": "static_response",
                "body": format!("{} xff={{http.request.header.X-Forwarded-For}}", self.address),
            }] }],
        });
        let file = tempfile::NamedTempFile::new().unwrap();
        std::fs::write(file.path(), configuration.to_string()).unwrap();
        let post = format!(
            "curl -sS -m 30 -o /dev/null -w '%{{http_code}}' -H 'Content-Type: application/json' --data-binary @{} \
             http://{}:2019/load",
            file.path().display(),
            self.address
        );
        eventually("the edge takes its configuration", || async { said(&post).await == "200" }).await;
    }
}

impl Drop for Bridged {
    fn drop(&mut self) {
        docker_lines(&["rm", "-f", "-v", &self.name]);
    }
}

/// Requests `host` of the plain listener at `address` `count` times, each on a connection of its own, telling
/// `forwarded` as its `X-Forwarded-For`: the status line and body of each.
async fn asked_many(address: &str, host: &str, forwarded: &str, count: usize) -> Vec<(String, String)> {
    let (address, request) = (
        format!("{address}:8080"),
        format!("GET / HTTP/1.1\r\nHost: {host}\r\nX-Forwarded-For: {forwarded}\r\nConnection: close\r\n\r\n"),
    );
    tokio::task::spawn_blocking(move || {
        use std::io::{Read, Write};
        (0..count)
            .map(|_| {
                let mut stream = std::net::TcpStream::connect(&address).unwrap();
                stream.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
                stream.write_all(request.as_bytes()).unwrap();
                let mut answer = String::new();
                drop(stream.read_to_string(&mut answer));
                let (head, body) = answer.split_once("\r\n\r\n").unwrap_or((&answer, ""));
                (head.lines().next().unwrap_or_default().to_owned(), body.to_owned())
            })
            .collect()
    })
    .await
    .unwrap()
}

/// Two machines that each forward a host to the other, and each answer it themselves for the other: each one's
/// clients are answered by the other's instance, with one address in `X-Forwarded-For`, the client's — never
/// handed back and forth until a header is too large or a hop fails. An application moved back to a machine that
/// still forwards it is this. A host answered where it is, whatever its client claims, is told the client too.
#[test]
fn two_edges_forwarding_a_host_to_each_other_answer_it_for_each_other_with_the_client_s_one_address() {
    if !docker_tests() {
        return;
    }
    use telo_agent::machine::edge::{EdgeRoute, ForwardTo, Upstreams};
    use telo_agent_protocol::{CertificatePolicy, EdgeEndpoint, HostAddress, RouteAddress, RouteUse};
    on_thread(|| async {
        let machine = telo_agent::random::random_hex::<6>().unwrap();
        let network = format!("telo-routed-{machine}");
        let label = format!("deploy.telo.run/machine={machine}");
        docker(&["network", "create", "--label", &label, &network]);
        struct Removed(String);
        impl Drop for Removed {
            fn drop(&mut self) {
                docker_lines(&["network", "rm", &self.0]);
            }
        }
        let removed = Removed(network.clone());
        let (one, other) = (Bridged::start(&machine, &network), Bridged::start(&machine, &network));
        let client = docker(&["network", "inspect", "-f", "{{range .IPAM.Config}}{{.Gateway}}{{end}}", &network]);
        let at = |host: &str| RouteAddress::Host(HostAddress { host: host.to_owned() });
        let own = |host: &str, believed: &str| EdgeRoute {
            environment_id: "env_aaaaaaaaaaaaaaaaaaaaaa".into(),
            need: "site".into(),
            port: "http".into(),
            at: at(host),
            r#use: RouteUse::Address,
            certificate: CertificatePolicy::External,
            upstreams: Upstreams::Service { address: "127.0.0.1:9000".parse().unwrap(), hold: Duration::from_secs(5) },
            forwarded_from: [believed].into_iter().filter(|peer| !peer.is_empty()).map(str::to_owned).collect(),
            certificate_attempt: 0,
        };
        let forward = |to: &Bridged| EdgeRoute {
            need: String::new(),
            port: String::new(),
            upstreams: Upstreams::Forward(Box::new(ForwardTo {
                edge: EdgeEndpoint { url: format!("http://{}:8080", to.address), ca: None },
                to: at("h.example.com"),
            })),
            forwarded_from: Vec::new(),
            ..own("h.example.com", "")
        };
        let table = |peer: &Bridged| vec![forward(peer), own("h.example.com", &peer.address), own("g.example.com", "")];
        one.load(table(&other)).await;
        other.load(table(&one)).await;
        for (asked, answering) in [(&one, &other), (&other, &one)] {
            let answers = asked_many(&asked.address, "h.example.com", "203.0.113.9", 500).await;
            let wanted = ("HTTP/1.1 200 OK".to_owned(), format!("{} xff={client}", answering.address));
            let wrong: Vec<_> = answers.iter().filter(|answer| **answer != wanted).collect();
            assert!(
                wrong.is_empty(),
                "{} of 500 at {}: {:?}",
                wrong.len(),
                asked.address,
                &wrong[..wrong.len().min(5)]
            );
            // Answered here: what the client claimed is not passed on, its own address is.
            let direct = asked_many(&asked.address, "g.example.com", "203.0.113.9", 1).await;
            assert_eq!(direct[0].1, format!("{} xff={client}", asked.address));
        }
        drop((one, other, removed));
        assert!(docker_lines(&["ps", "-aq", "--filter", &label]).is_empty());
        assert!(docker_lines(&["network", "ls", "-q", "--filter", &label]).is_empty());
    });
}

/// One turn of a fake agent driven by hand: what is wanted now, if anything changed, then a step of its work.
async fn turned(agent: &mut telo_agent_protocol::fake_agent::FakeAgent) {
    if let Ok(read) = tokio::time::timeout(Duration::from_millis(200), agent.poll()).await {
        read.unwrap();
    }
    agent.step().await.unwrap();
}

/// The first column of each row a query of the control plane's store answers, as text.
async fn rows(control_plane: &ControlPlane, sql: &str, values: &[&str]) -> Vec<String> {
    let read: Result<Vec<String>, telo_control_plane::error::Failure> = telo_control_plane::in_read!(&control_plane.host.store, tx => {
        let mut found = Vec::new();
        let given: Vec<String> = values.iter().map(|value| (*value).to_owned()).collect();
        for mut row in tx.all(sql, telo_control_plane::store::texts(&given)).await? {
            found.push(row.take::<String>("found")?);
        }
        Ok(found)
    });
    read.unwrap()
}

/// An application moved here with its volume, from a machine of a fake agent: from when it was told the final round
/// until it starts here on it, its requests are held, and another application's load waits for them, so a request
/// held meanwhile is answered by the app, not ended by the load.
#[test]
fn a_load_beside_an_app_waiting_for_its_final_round_ends_no_request_it_holds() {
    const TEST: &str = "a_load_beside_an_app_waiting_for_its_final_round_ends_no_request_it_holds";
    held_across_a_final_round(TEST, ADDRESS_AND_DIRECTORY, 1);
}

/// The same with a volume others may write beside it, whose first instance is led to only once it is ready: the load
/// waits through that, for the edge's retry window after its address leads there. Twenty times, for the race it was.
#[test]
fn a_load_beside_an_app_waiting_for_its_final_round_of_a_shared_volume_ends_no_request_it_holds() {
    const TEST: &str = "a_load_beside_an_app_waiting_for_its_final_round_of_a_shared_volume_ends_no_request_it_holds";
    held_across_a_final_round(TEST, &ADDRESS_AND_DIRECTORY.replace("single-writer", "shared"), 20);
}

/// When the fault point at `point` was reached last, as the clock that times a proxy's configuration has it.
type Reached = Rc<RefCell<Vec<(std::time::SystemTime, String)>>>;

fn last_before(reached: &Reached, point: &str, before: std::time::SystemTime) -> Option<std::time::SystemTime> {
    let reached = reached.borrow();
    reached.iter().filter(|(at, of)| of == point && *at <= before).map(|(at, _)| *at).max()
}

fn held_across_a_final_round(test: &str, needs: &str, runs: u32) {
    use telo_agent_protocol::fake_agent::{FakeAgent, FakeAgentOptions};
    use telorun_http_transport::{EgressPolicy, HttpClient};

    if !docker_tests() {
        return;
    }
    let Some(table) = with_own_table(test, "the_table_is_removed") else { return };
    for run in 0..runs {
        let (table, needs) = (table.clone(), needs.to_owned());
        on_thread(|| async move {
            let control_plane = ControlPlane::start().await;
            let mut of = Deploying::ready(&control_plane, 45).await;
            of.machine.table = Some(table);
            of.machine.edge_options = Some(edge_options(&telo_agent::random::random_hex::<6>().unwrap()));
            let waits = Rc::new(Cell::new(0));
            let counted = Rc::clone(&waits);
            let points: Reached = Rc::default();
            let noted = Rc::clone(&points);
            of.machine
                .start(Faults::at(move |point| {
                    counted.set(counted.get() + u32::from(point == "proxy.waiting"));
                    noted.borrow_mut().push((std::time::SystemTime::now(), point.to_owned()));
                    false
                }))
                .await;
            let of = of.app().await;
            let state = of.machine.state.path().to_owned();
            // Another application with an address, whose suspension is a load.
            let shop = SERVER.replace("VERSION", "shop");
            let shop =
                archive_of("Shop", &[("run.sh", &shop), ("inputs.json", PORT_INPUT), ("needs.json", ONE_ADDRESS)]);
            assert_eq!(of.settled(&of.deploy(&shop).await).await["status"], "healthy");

            // The machine it comes from: a fake agent's, of this machine's platform and storage, preparing nothing.
            let facts = of.admin.get(&format!("targets/{}", of.target)).await["facts"].clone();
            let mut options = FakeAgentOptions::default();
            options.facts.platform = serde_json::from_value(facts["platform"].clone()).unwrap();
            options.facts.storage_offerings = serde_json::from_value(facts["storageOfferings"].clone()).unwrap();
            let elsewhere = text(&of.admin.post("targets", serde_json::json!({ "name": "elsewhere" })).await, "id");
            let enrollment = of.admin.post(&format!("targets/{elsewhere}/enrollments"), serde_json::json!({})).await;
            let client = HttpClient::tcp(None, EgressPolicy::open());
            let mut source = FakeAgent::enroll(client, &text(&enrollment, "token"), options).await.unwrap();
            // Its app is created where the project's stage then places it.
            let stage = text(&of.admin.get(&format!("projects/{}/stages", of.project)).await["items"][0], "id");
            let place = |target: String| {
                let (admin, stage) = (&of.admin, stage.clone());
                async move {
                    let version = format!("\"{}\"", admin.get(&format!("stages/{stage}")).await["version"]);
                    let placed = serde_json::json!({ "placement": { "kind": "target", "targetId": target } });
                    admin.json(Method::PATCH, &format!("stages/{stage}"), &[("if-match", &version)], placed).await;
                }
            };
            place(elsewhere.clone()).await;
            let moving = of.another_app("Moving").await;
            place(of.target.clone()).await;
            let script = SERVER.replace("VERSION", "moved");
            let files = [("run.sh", script.as_str()), ("inputs.json", PORT_INPUT), ("needs.json", needs.as_str())];
            // Prepared by this machine, run by the other.
            let made = of.deploy_to(&moving, &archive_of("Moving", &files)).await;
            let path = format!("deployments/{}", text(&made, "id"));
            for _ in 0..1200 {
                if of.admin.get(&path).await["finishedAt"].is_string() {
                    break;
                }
                turned(&mut source).await;
            }
            assert_eq!(of.admin.get(&path).await["status"], "healthy");
            let volume =
                rows(&control_plane, "SELECT id AS found FROM volumes WHERE environment_id = ?", &[&moving]).await;
            source.trees().lock().unwrap().entry(volume[0].clone()).or_default().write("notes", b"from elsewhere");

            // Drained here: the other machine is told to stop the app for the final round, and sends nothing yet.
            let drained = serde_json::json!({ "toTargetId": of.target });
            of.admin.json(Method::PUT, &format!("targets/{elsewhere}/drain"), &[], drained).await;
            let stopped = "SELECT id AS found FROM volume_copies WHERE environment_id = ? AND final_round = 1 \
                           AND stopped_at IS NOT NULL";
            for _ in 0..1200 {
                if !rows(&control_plane, stopped, &[&moving]).await.is_empty() {
                    break;
                }
                turned(&mut source).await;
            }
            let events = "SELECT d.status || ': ' || e.message || ' ' || coalesce(e.detail, '') AS found FROM \
                          deployment_events e JOIN deployments d ON d.id = e.deployment_id WHERE d.environment_id = ? \
                          ORDER BY e.recorded_at, e.seq";
            let told = rows(&control_plane, stopped, &[&moving]).await;
            assert!(!told.is_empty(), "never told to stop: {:#?}", rows(&control_plane, events, &[&moving]).await);
            let port =
                "SELECT CAST(port AS text) AS found FROM address_ports WHERE environment_id = ? AND target_id = ?";
            let port = rows(&control_plane, port, &[&moving, &of.target]).await.remove(0);
            // Held here: nothing listens yet, and the request waits.
            let mut held = Command::new("sh")
                .arg("-c")
                .arg(format!("curl -sk -m 45 -w ' %{{http_code}}' https://127.0.0.1:{port}/version"))
                .stdout(Stdio::piped())
                .spawn()
                .unwrap();
            tokio::time::sleep(Duration::from_secs(2)).await;
            assert!(held.try_wait().unwrap().is_none(), "the request was answered before the app started");
            let (before, waited) = (loaded(&state), waits.get());
            of.operate(&of.environment, "suspend", serde_json::json!({})).await;
            for _ in 0..300 {
                if waits.get() > waited {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
            assert!(waits.get() > waited, "the suspension waits never: {:#?}", points.borrow());
            assert_eq!(loaded(&state), before);
            assert!(held.try_wait().unwrap().is_none(), "the load ended the held request");

            // The final round is sent: the app starts here on it, answers what was held, and the load follows.
            for _ in 0..200 {
                if held.try_wait().unwrap().is_some() {
                    break;
                }
                turned(&mut source).await;
            }
            let answered = held.wait_with_output().unwrap();
            assert_eq!(String::from_utf8(answered.stdout).unwrap(), "moved\n 200", "run {run}");
            eventually("the suspension is loaded", || async { loaded(&state) != before }).await;
            // It was loaded no sooner than the edge's window after its address last led anywhere new.
            let load = loaded(&state);
            let led = last_before(&points, "service.switched", load).unwrap();
            let after = load.duration_since(led).unwrap_or_default();
            let near: Vec<String> = points
                .borrow()
                .iter()
                .rev()
                .take(16)
                .map(|(at, point)| match at.duration_since(load) {
                    Ok(later) => format!("+{later:?} {point}"),
                    Err(sooner) => format!("-{:?} {point}", sooner.duration()),
                })
                .collect();
            assert!(after >= Duration::from_millis(1100), "run {run}: loaded {after:?} after the last lead: {near:#?}");
            let move_made = "SELECT id AS found FROM deployments WHERE environment_id = ? AND trigger_name = 'drain'";
            let move_made = rows(&control_plane, move_made, &[&moving]).await.remove(0);
            for _ in 0..600 {
                if of.admin.get(&format!("deployments/{move_made}")).await["finishedAt"].is_string() {
                    break;
                }
                turned(&mut source).await;
            }
            assert_eq!(of.admin.get(&format!("deployments/{move_made}")).await["status"], "healthy");
            assert_eq!(of.admin.get(&format!("environments/{moving}")).await["placement"]["targetId"], of.target);
        });
    }
}

/// A server that listens only a while after it is started, each time.
fn slow_to_listen(name: &str, version: &str) -> Archive {
    let script = SERVER.replace("VERSION", version).replacen("set -e\n", "set -e\nsleep 4\n", 1);
    archive_of(name, &[("run.sh", &script), ("inputs.json", PORT_INPUT), ("needs.json", ONE_ADDRESS)])
}

/// An application of two instances, both killed: its requests are held until they are started again, and another
/// application's load waits through the first one becoming ready, for the edge's window after, so a request held
/// meanwhile is answered by it.
#[test]
fn a_load_across_the_first_ready_of_an_app_whose_every_instance_was_killed_ends_no_request_it_holds() {
    if !docker_tests() {
        return;
    }
    const TEST: &str =
        "a_load_across_the_first_ready_of_an_app_whose_every_instance_was_killed_ends_no_request_it_holds";
    let Some(table) = with_own_table(TEST, "the_table_is_removed") else { return };
    on_thread(|| async {
        let control_plane = ControlPlane::start().await;
        let mut of = Deploying::ready(&control_plane, 46).await;
        of.machine.table = Some(table);
        of.machine.edge_options = Some(edge_options(&telo_agent::random::random_hex::<6>().unwrap()));
        let waits = Rc::new(Cell::new(0));
        let counted = Rc::clone(&waits);
        of.machine
            .start(Faults::at(move |point| {
                counted.set(counted.get() + u32::from(point == "proxy.waiting"));
                false
            }))
            .await;
        let of = of.app().await;
        let state = of.machine.state.path().to_owned();
        let shop = SERVER.replace("VERSION", "shop");
        let shop = archive_of("Shop", &[("run.sh", &shop), ("inputs.json", PORT_INPUT), ("needs.json", ONE_ADDRESS)]);
        assert_eq!(of.settled(&of.deploy(&shop).await).await["status"], "healthy");
        let many = of.another_app("Many").await;
        of.operate(&many, "scale", serde_json::json!({ "replicas": 2 })).await;
        assert_eq!(of.settled(&of.deploy_to(&many, &slow_to_listen("Many", "many")).await).await["status"], "healthy");
        let Asked { url, protocols, .. } = answering(&of, &many, "many", None).await;

        // Both are killed: started again a second later, they listen four seconds after that.
        let label = format!("label=deploy.telo.run/environment={many}");
        for instance in docker_lines(&["ps", "-q", "--filter", &label]) {
            docker(&["kill", &instance]);
        }
        let held = Command::new("sh")
            .arg("-c")
            .arg(format!("curl -s {} -m 45 -w ' %{{http_code}}' '{url}'", protocols[0]))
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let (before, waited) = (loaded(&state), waits.get());
        of.operate(&of.environment, "suspend", serde_json::json!({})).await;
        eventually("the suspension waits", || std::future::ready(waits.get() > waited)).await;
        assert_eq!(loaded(&state), before, "the load waits while nothing listens");
        let answered = tokio::task::spawn_blocking(move || held.wait_with_output().unwrap()).await.unwrap();
        assert_eq!(String::from_utf8(answered.stdout).unwrap(), "many\n 200");
        eventually("the suspension is loaded", || async { loaded(&state) != before }).await;
    });
}

/// Another machine's edge as far as a forward toward it goes: it says what address a request came from, at
/// `PEER_ADDRESS_PATH`, and answers nothing else.
async fn peer_edge() -> (u16, tokio::task::JoinHandle<()>) {
    use telo_agent::machine::edge::PEER_ADDRESS_PATH;
    use tokio::io::AsyncWriteExt;

    let listener = tokio::net::TcpListener::bind((machine_address(), 0)).await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let task = tokio::task::spawn_local(async move {
        loop {
            let Ok((mut stream, from)) = listener.accept().await else { continue };
            tokio::task::spawn_local(async move {
                let head = support::edge::read_head(&mut stream).await?;
                let (status, body) = match head.starts_with(&format!("GET {PEER_ADDRESS_PATH} ")) {
                    true => ("200 OK", from.ip().to_string()),
                    false => ("404 Not Found", String::new()),
                };
                let answer =
                    format!("HTTP/1.1 {status}\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
                stream.write_all(answer.as_bytes()).await.ok()
            });
        }
    });
    (port, task)
}

/// A request over TLS at `port` of loopback until it is answered: one closed or reset before any byte of an answer
/// never reached an instance, and is sent again on a new connection. What was so, beside the answer.
async fn answered_again(port: u16, root: &str, request: &str) -> (support::edge::Answer, Vec<String>) {
    use support::edge::{exchange, handshaken};

    let mut unanswered = Vec::new();
    loop {
        let outcome = match handshaken(port, "127.0.0.1", root).await {
            Ok(mut stream) => exchange(&mut stream, request).await,
            Err(failed) => Err(failed),
        };
        match outcome {
            Ok(answer) => return (answer, unanswered),
            Err(failed) => {
                assert!(failed.before_any_byte() && matches!(failed.during, "write" | "read"), "{failed}");
                unanswered.push(failed.to_string());
                assert!(unanswered.len() < 10, "{unanswered:?}");
            }
        }
    }
}

/// Whether a file of that name holding `content` is anywhere below `directory`.
fn holds_file(directory: &Path, name: &str, content: &[u8]) -> bool {
    let Ok(entries) = std::fs::read_dir(directory) else { return false };
    entries.flatten().any(|entry| {
        let path = entry.path();
        match entry.file_type() {
            Ok(kind) if kind.is_dir() => holds_file(&path, name, content),
            Ok(kind) if kind.is_file() => {
                entry.file_name() == name && std::fs::read(&path).is_ok_and(|read| read == content)
            }
            _ => false,
        }
    })
}

/// A move whose destination fails after its instance started on the final round: the source, which forwarded the
/// app's address there, holds the app again, present and waiting while what the destination wrote is copied back.
/// Its address completes every TLS handshake throughout, its own route taking the forward's place in one load, and a
/// request sent meanwhile is held and answered by its own instance once it verified the copy back.
#[test]
fn a_source_taking_its_app_back_completes_every_handshake_and_answers_what_it_held_once_the_copy_back_is_verified() {
    use telo_agent_protocol::fake_agent::{FakeAgent, FakeAgentOptions, Scripted};
    use telo_agent_protocol::{EdgeEndpoint, Outcome};
    use telorun_http_transport::{EgressPolicy, HttpClient};

    const TEST: &str =
        "a_source_taking_its_app_back_completes_every_handshake_and_answers_what_it_held_once_the_copy_back_is_verified";
    if !docker_tests() {
        return;
    }
    let Some(table) = with_own_table(TEST, "the_table_is_removed") else { return };
    on_thread(|| async move {
        let control_plane = ControlPlane::start().await;
        let mut of = Deploying::ready(&control_plane, 47).await;
        of.machine.table = Some(table);
        of.machine.edge_options = Some(edge_options(&telo_agent::random::random_hex::<6>().unwrap()));
        of.machine.start(Faults::default()).await;
        let of = of.app().await;
        let state = of.machine.state.path().to_owned();
        let script = SERVER.replace("VERSION", "here");
        let files = [("run.sh", script.as_str()), ("inputs.json", PORT_INPUT), ("needs.json", ADDRESS_AND_DIRECTORY)];
        let served = of.deploy(&archive_of("Shop", &files)).await;
        assert_eq!(of.settled(&served).await["status"], "healthy");
        let port_of =
            "SELECT CAST(port AS text) AS found FROM address_ports WHERE environment_id = ? AND target_id = ?";
        let port: u16 = rows(&control_plane, port_of, &[&of.environment, &of.target]).await[0].parse().unwrap();
        let root = pem_of(state.join("ca/root.crt"));
        let request = format!("GET /version HTTP/1.1\r\nhost: 127.0.0.1:{port}\r\nconnection: close\r\n\r\n");
        eventually("it answers here", || async { support::edge::handshaken(port, "127.0.0.1", &root).await.is_ok() })
            .await;
        assert_eq!(answered_again(port, &root, &request).await.0.body, "here\n");

        // The machine it moves to: a fake agent's, of this machine's platform and storage, whose edge says who asks.
        let (peer, _peer) = peer_edge().await;
        let facts = of.admin.get(&format!("targets/{}", of.target)).await["facts"].clone();
        let mut options = FakeAgentOptions::default();
        options.facts.platform = serde_json::from_value(facts["platform"].clone()).unwrap();
        options.facts.storage_offerings = serde_json::from_value(facts["storageOfferings"].clone()).unwrap();
        options.facts.routing_addresses = Some(vec![machine_address().to_string()]);
        options.facts.edge = Some(EdgeEndpoint { url: format!("http://{}:{peer}", machine_address()), ca: None });
        let elsewhere = text(&of.admin.post("targets", serde_json::json!({ "name": "elsewhere" })).await, "id");
        let enrollment = of.admin.post(&format!("targets/{elsewhere}/enrollments"), serde_json::json!({})).await;
        let client = HttpClient::tcp(None, EgressPolicy::open());
        let mut there = FakeAgent::enroll(client, &text(&enrollment, "token"), options).await.unwrap();
        there.script().lock().unwrap().deployment.insert(of.environment.clone(), Scripted::Waits);
        turned(&mut there).await;
        let volume =
            rows(&control_plane, "SELECT id AS found FROM volumes WHERE environment_id = ?", &[&of.environment]).await;
        let volume = volume[0].clone();

        // Drained there: rounds, the forward, the final round once this machine stopped the app, verified there.
        let drained = serde_json::json!({ "toTargetId": elsewhere });
        of.admin.json(Method::PUT, &format!("targets/{}/drain", of.target), &[], drained).await;
        let verified = "SELECT id AS found FROM volume_copies WHERE environment_id = ? AND final_round = 1 \
                        AND verified_round >= round";
        for _ in 0..1200 {
            if !rows(&control_plane, verified, &[&of.environment]).await.is_empty() {
                break;
            }
            turned(&mut there).await;
        }
        let events = "SELECT d.status || ': ' || e.message || ' ' || coalesce(e.detail, '') AS found FROM \
                      deployment_events e JOIN deployments d ON d.id = e.deployment_id WHERE d.environment_id = ? \
                      ORDER BY e.recorded_at, e.seq";
        let done = rows(&control_plane, verified, &[&of.environment]).await;
        assert!(
            !done.is_empty(),
            "never verified there: {:#?}",
            rows(&control_plane, events, &[&of.environment]).await
        );
        assert!(of.machine.running_instances().is_empty(), "the app still runs here");
        let forwarded: u16 = rows(&control_plane, port_of, &[&of.environment, &elsewhere]).await[0].parse().unwrap();
        let forward = format!("\"{}:{forwarded}\"", machine_address());
        let autosave = state.join("proxy/config/caddy/autosave.json");
        let configured = || std::fs::read_to_string(&autosave).unwrap_or_default();
        assert!(configured().contains(&forward), "the address is not forwarded");

        // From here on every handshake at the app's address here completes.
        let stop = Rc::new(Cell::new(false));
        let handshakes = tokio::task::spawn_local({
            let (stop, root) = (Rc::clone(&stop), root.clone());
            async move {
                let mut shaken = Vec::new();
                while !stop.get() {
                    shaken.push(support::edge::handshaken(port, "127.0.0.1", &root).await.map(drop));
                    tokio::time::sleep(Duration::from_millis(20)).await;
                }
                shaken
            }
        });
        tokio::time::sleep(Duration::from_millis(500)).await;

        // It started there, wrote, and failed: this machine holds the app again, its own route in the forward's place.
        there.trees().lock().unwrap().get_mut(&volume).unwrap().write("written-there", b"after the start");
        let broken = Outcome { code: "rollout_failed".into(), message: "It ended.".into(), detail: None };
        there.script().lock().unwrap().deployment.insert(of.environment.clone(), Scripted::Fails(broken));
        turned(&mut there).await;
        eventually("its own route here", || async { !configured().contains(&forward) }).await;

        // Held until it starts on what was copied back.
        let held = tokio::task::spawn_local({
            let (root, request) = (root.clone(), request.clone());
            async move { answered_again(port, &root, &request).await }
        });
        tokio::time::sleep(Duration::from_secs(2)).await;
        assert!(!held.is_finished(), "answered before the copy back was verified");
        assert!(of.machine.running_instances().is_empty(), "started before the copy back was verified");
        for _ in 0..300 {
            if held.is_finished() {
                break;
            }
            turned(&mut there).await;
        }
        let (answer, unanswered) = held.await.unwrap();
        assert_eq!((answer.status, answer.body.as_str()), (200, "here\n"), "{}", answer.head);
        eprintln!("held across the copy back: {} closed unanswered and sent again {unanswered:?}", unanswered.len());
        tokio::time::sleep(Duration::from_secs(1)).await;
        stop.set(true);
        let shaken = handshakes.await.unwrap();
        let failed: Vec<String> = shaken.iter().filter_map(|of| of.as_ref().err()).map(ToString::to_string).collect();
        assert!(shaken.len() > 50 && failed.is_empty(), "{} handshakes: {failed:?}", shaken.len());

        // The copy back ends: what was written there is here, and the app stays.
        let live = "SELECT id AS found FROM volume_copies WHERE environment_id = ? AND ended_at IS NULL";
        for _ in 0..600 {
            if rows(&control_plane, live, &[&of.environment]).await.is_empty() {
                break;
            }
            turned(&mut there).await;
        }
        assert_eq!(rows(&control_plane, live, &[&of.environment]).await, Vec::<String>::new());
        assert!(holds_file(&state, "written-there", b"after the start"), "what was written there is not here");
        let placed = of.admin.get(&format!("environments/{}", of.environment)).await;
        assert_eq!(placed["placement"]["targetId"], of.target.as_str());
    });
}

/// A server that writes its shared directory in a loop, and says so on its output where it may not.
fn looping(name: &str, version: &str) -> Archive {
    let writes = "(while :; do date +%s%N >> /state/needs/data/ticks || echo \"denied VERSION\"; sleep 0.05; done) &\n\
                  trap 'exit 0' TERM\nwait";
    let script = SERVER.replace("trap 'exit 0' TERM\nwait", writes).replace("VERSION", version);
    let needs = ADDRESS_AND_DIRECTORY.replace("single-writer", "shared");
    archive_of(name, &[("run.sh", &script), ("inputs.json", PORT_INPUT), ("needs.json", &needs)])
}

/// What an instance has said, as long as it is there.
async fn said_by(container: String, heard: Rc<RefCell<String>>, stop: Rc<Cell<bool>>) {
    while !stop.get() {
        let output = said(&format!("docker logs {container}")).await;
        if output.is_empty() && docker_lines(&["ps", "-aq", "--filter", &format!("id={container}")]).is_empty() {
            return;
        }
        *heard.borrow_mut() = output;
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

/// An environment run by an agent before each had a user of its own — as user 1000, writing a volume that is
/// 1000's, in a loop — is rolled out after the upgrade: its old instance never meets a volume that changed owner
/// under it, the next instance runs as an environment's own user in Telo's range, the volume ends that user's,
/// and every request held meanwhile is answered.
#[test]
fn a_volume_written_as_user_1000_is_given_to_the_environment_once_its_instance_has_ended_and_holds_every_request() {
    use std::os::unix::fs::MetadataExt;
    use telo_agent::ledger::{Kind, Ledger};
    use telo_agent::machine::file_ledger::FileLedger;
    use telo_agent::machine::owners::{key, Workload, OWNERS_DOCUMENT};

    const TEST: &str =
        "a_volume_written_as_user_1000_is_given_to_the_environment_once_its_instance_has_ended_and_holds_every_request";
    if !docker_tests() {
        return;
    }
    let Some(table) = with_own_table(TEST, "the_table_is_removed") else { return };
    on_thread(|| async {
        let control_plane = ControlPlane::start().await;
        let mut of = Deploying::ready(&control_plane, 48).await;
        of.machine.table = Some(table);
        of.machine.edge_options = Some(edge_options(&telo_agent::random::random_hex::<6>().unwrap()));
        of.machine.start(Faults::default()).await;
        let of = of.app().await;
        let owners = FileLedger::new(of.machine.state.path());
        let held = |uid: Option<u32>| {
            let held: serde_json::Map<String, serde_json::Value> =
                uid.into_iter().map(|uid| (key(Workload::Environment, &of.environment), uid.into())).collect();
            serde_json::to_vec(&serde_json::json!({ "held": held, "released": [] })).unwrap()
        };
        of.healthy(&looping("Shop", "before")).await;
        let at_data = |instance: &str| {
            let mounts = of.machine.inspect(instance)["Mounts"].clone();
            let data = mounts.as_array().unwrap().iter().find(|mount| mount["Destination"] == "/state/needs/data");
            std::path::PathBuf::from(text(data.unwrap(), "Source"))
        };
        let volume = at_data(&of.machine.running_instances()[0]);
        // As the agent before ran it: the environment's user is 1000, and so is the volume.
        of.machine.kill().await;
        owners.write(Kind::Owners, OWNERS_DOCUMENT, held(Some(1000))).await.unwrap();
        assert!(Command::new("chown").arg("-R").arg("1000:1000").arg(&volume).status().unwrap().success());
        for instance in of.machine.instances() {
            docker(&["rm", "-f", "-v", &instance]);
        }
        of.machine.start(Faults::default()).await;
        eventually("an instance of user 1000", || async {
            let running = of.machine.running_instances();
            running.len() == 1 && text(&of.machine.inspect(&running[0])["Config"], "User") == "1000:1000"
        })
        .await;
        let before = of.machine.running_instances();
        assert_eq!(std::fs::metadata(&volume).unwrap().uid(), 1000);

        // The upgrade: the agent gives the environment a user of its own.
        of.machine.kill().await;
        owners.write(Kind::Owners, OWNERS_DOCUMENT, held(None)).await.unwrap();
        of.machine.start(Faults::default()).await;
        let asked = answering(&of, &of.environment, "the app", None).await;
        let load = Load::start(of.machine.state.path(), &[asked]);
        let (heard, stop) = (Rc::new(RefCell::new(String::new())), Rc::new(Cell::new(false)));
        let reading = tokio::task::spawn_local(said_by(before[0].clone(), Rc::clone(&heard), Rc::clone(&stop)));
        let most = Rc::new(Cell::new(0));
        let counting = {
            let (most, stop) = (Rc::clone(&most), Rc::clone(&stop));
            let label = format!("label=deploy.telo.run/machine={}", of.machine.id());
            tokio::task::spawn_local(async move {
                let role = "label=deploy.telo.run/role=instance";
                while !stop.get() {
                    most.set(most.get().max(docker_lines(&["ps", "-q", "--filter", &label, "--filter", role]).len()));
                    tokio::time::sleep(Duration::from_millis(50)).await;
                }
            })
        };
        of.healthy(&looping("Shop", "after")).await;
        let after = of.until_instances(1).await;
        assert_ne!(after[0], before[0]);
        tokio::time::sleep(Duration::from_secs(1)).await;
        stop.set(true);
        reading.await.unwrap();
        counting.await.unwrap();

        let old = heard.borrow().clone();
        assert!(old.contains("version: before") && !old.contains("denied"), "the old instance said: {old}");
        // A handover: nothing ran beside the one it replaced.
        assert_eq!(most.get(), 1);
        let user = text(&of.machine.inspect(&after[0])["Config"], "User");
        let uid: u32 = user.split(':').next().unwrap().parse().unwrap();
        assert!(telo_agent::machine::owners::TELO_UIDS.holds(uid), "the next instance runs as {user}");
        assert_eq!(std::fs::metadata(&at_data(&after[0])).unwrap().uid(), uid);
        let new = said(&format!("docker logs {}", after[0])).await;
        assert!(new.contains("version: after") && !new.contains("denied"), "the next instance said: {new}");
        // Every request held meanwhile was answered.
        assert_eq!(load.failed(), Vec::<String>::new());
    });
}
