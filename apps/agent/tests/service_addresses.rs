//! Where an environment's one address leads, held by real packets in network namespaces of the test's own: a
//! machine, two instances of one application, another application, and a machine beside it. The machine's own
//! network is never touched.

#![cfg(target_os = "linux")]

mod support;

use std::collections::BTreeMap;
use std::io::{BufRead, BufReader, ErrorKind, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::process::Command;
use std::rc::Rc;
use std::time::{Duration, Instant};

use support::{as_network_admin, docker_tests, on_thread, AsNetworkAdmin};
use telo_agent::machine::instances::Closed;
use telo_agent::machine::netfilter::{Attributes, Batch, Connection, DELETE_RULE, DELETE_TABLE};
use telo_agent::machine::nf_table::{NfTable, TABLE};
use telo_agent::machine::packet_filter::{Filtered, Filtering, PacketFilter, Service};

const ADDRESS: Ipv4Addr = Ipv4Addr::new(10, 214, 0, 30);
const ONE: &str = "10.214.0.2:9000";
const TWO: &str = "10.214.0.3:9000";

fn closed() -> Closed {
    Closed {
        pool: Some("10.214.0.0/16".parse().unwrap()),
        networks: Vec::new(),
        ports: vec![8080],
        admitted: vec![0, 65_530],
        forwarding: None,
    }
}

fn service(endpoints: &[&str]) -> Service {
    let endpoints = endpoints.iter().map(|endpoint| endpoint.parse().unwrap()).collect();
    Service { address: ADDRESS, ports: BTreeMap::from([(8080, endpoints)]) }
}

/// A connection, and who is at its other end.
struct Open(BufReader<TcpStream>);

impl Open {
    fn new() -> std::io::Result<Self> {
        let stream = TcpStream::connect_timeout(&SocketAddr::new(ADDRESS.into(), 8080), Duration::from_secs(2))?;
        stream.set_read_timeout(Some(Duration::from_secs(2)))?;
        Ok(Self(BufReader::new(stream)))
    }

    /// Its name, and from where it is asked.
    fn says(&mut self) -> String {
        self.0.get_mut().write_all(b"who\n").unwrap();
        let mut line = String::new();
        self.0.read_line(&mut line).unwrap();
        line.trim().to_owned()
    }
}

fn reaches(from: &str, to: &str) -> bool {
    let script =
        "import socket, sys\ns = socket.socket(); s.settimeout(1.5)\ns.connect((sys.argv[1], int(sys.argv[2])))";
    let (host, port) = to.split_once(':').unwrap();
    let done = Command::new("ip").args(["netns", "exec", from, "python3", "-c", script, host, port]).output().unwrap();
    done.status.success()
}

/// Run by the other test, in the namespace it makes.
#[test]
#[ignore = "is run by the other test, in a namespace of its own"]
fn within() {
    on_thread(|| async {
        let table = Rc::new(NfTable::named(TABLE));
        let mut filtered = Filtered { closed: closed(), ..Filtered::default() };
        let mut wants = |endpoints: &[&str]| {
            filtered.services.insert("env".to_owned(), service(endpoints));
            filtered.clone()
        };

        // With nowhere to lead it refuses, at once.
        table.put(&wants(&[])).await.unwrap();
        assert!(table.holds(&wants(&[])).await.unwrap());
        let began = Instant::now();
        assert_eq!(Open::new().err().unwrap().kind(), ErrorKind::ConnectionRefused);
        assert!(began.elapsed() < Duration::from_millis(500));

        // Whoever is asked is asked by the machine, and goes on being whoever it was.
        table.switch(Some(&service(&[])), Some(&service(&[ONE]))).await.unwrap();
        let mut first = Open::new().unwrap();
        assert_eq!(first.says(), "one 10.214.0.1");
        table.switch(Some(&service(&[ONE])), Some(&service(&[TWO]))).await.unwrap();
        assert!(table.holds(&wants(&[TWO])).await.unwrap() && !table.holds(&wants(&[ONE])).await.unwrap());
        let mut second = Open::new().unwrap();
        assert_eq!((first.says(), second.says()), ("one 10.214.0.1".into(), "two 10.214.0.1".into()));
        table.switch(Some(&service(&[TWO])), Some(&service(&[ONE, TWO]))).await.unwrap();
        let mut reached: Vec<_> = (0..40).map(|_| Open::new().unwrap().says()).collect();
        reached.sort_unstable();
        reached.dedup();
        assert_eq!(reached, ["one 10.214.0.1", "two 10.214.0.1"]);
        table.put(&wants(&[])).await.unwrap();
        assert_eq!((first.says(), second.says()), ("one 10.214.0.1".into(), "two 10.214.0.1".into()));

        // It is the machine's own alone: neither an instance's, its own application's included, nor another
        // machine's, whom its network would reach.
        table.put(&wants(&[ONE, TWO])).await.unwrap();
        for from in ["one", "other", "lan"] {
            assert!(!reaches(from, "10.214.0.30:8080"), "{from}");
        }
        assert!(reaches("one", TWO));

        // Put back at once by its owner, whatever somebody else did, while connections go on.
        let filtering = Rc::new(Filtering::new(Rc::clone(&table) as Rc<dyn PacketFilter>));
        filtering.resume("env", service(&[ONE]));
        filtering.close(closed()).await.unwrap();
        let keeper = Rc::clone(&filtering);
        tokio::task::spawn_local(async move {
            loop {
                keeper.touched().await.unwrap();
                keeper.restore().await.unwrap();
            }
        });
        tokio::time::sleep(Duration::from_millis(50)).await;
        let named = Attributes::default().text(1, TABLE);
        let rules = named.clone().text(2, "closed");
        for (operation, attributes) in
            [(DELETE_TABLE, &Attributes::default()), (DELETE_TABLE, &named), (DELETE_RULE, &rules)]
        {
            let mut batch = Batch::begun();
            batch.ask(operation, 0, attributes, "");
            Connection::open().unwrap().commit(batch).unwrap();
            assert!(!table.holds(&wants(&[ONE])).await.unwrap());
            let began = Instant::now();
            while !table.holds(&wants(&[ONE])).await.unwrap() {
                assert!(began.elapsed() < Duration::from_secs(1));
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
            assert_eq!(Open::new().unwrap().says(), "one 10.214.0.1");
            assert_eq!(first.says(), "one 10.214.0.1");
        }

        // Nothing of one that is gone is left.
        filtering.lead("env", None).await.unwrap();
        assert!(table.holds(&Filtered { closed: closed(), ..Filtered::default() }).await.unwrap());
        filtering.remove().await.unwrap();
        assert!(Open::new().is_err());
    });
}

/// Instances on one bridge, as an application's are; every machine here passes packets on.
const SCRIPT: &str = r#"
set -e
mount -t tmpfs none /run
mkdir /run/netns
ip link set lo up
echo 1 > /proc/sys/net/ipv4/ip_forward
ip link add br0 type bridge && ip addr add 10.214.0.1/27 dev br0 && ip link set br0 up
for at in one:2 two:3; do
  name=${at%:*}
  ip netns add $name
  ip link add $name type veth peer name eth0 netns $name
  ip link set $name master br0 up
  ip netns exec $name sh -c "ip link set lo up; ip addr add 10.214.0.${at#*:}/27 dev eth0; ip link set eth0 up; ip route add default via 10.214.0.1"
done
for at in other:10.214.0.33:10.214.0.34 lan:192.0.2.1:192.0.2.2; do
  name=${at%%:*} rest=${at#*:}
  ip netns add $name
  ip link add $name type veth peer name eth0 netns $name
  ip addr add ${rest%:*}/27 dev $name && ip link set $name up
  ip netns exec $name sh -c "ip addr add ${rest#*:}/27 dev eth0; ip link set eth0 up; ip route add default via ${rest%:*}"
done
served=
for name in one two; do
  ip netns exec $name python3 - $name <<'PY' &
import socket, sys, threading
s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
s.bind(("0.0.0.0", 9000)); s.listen(64)
def serve(c, peer):
    for _ in c.makefile("r"):
        c.sendall(f"{sys.argv[1]} {peer[0]}\n".encode())
while True:
    threading.Thread(target=serve, args=s.accept(), daemon=True).start()
PY
  served="$served $!"
done
trap 'kill $served' EXIT
for name in one two; do
  for at in 1 2 3 4 5 6 7 8 9 10; do
    ip netns exec $name python3 -c 'import socket; socket.create_connection(("127.0.0.1", 9000), 1)' 2>/dev/null && break
    sleep 0.2
  done
done
"$TEST" --ignored --exact within --quiet --nocapture >&2
"#;

#[test]
fn an_address_leads_where_it_is_told_for_new_connections_of_the_machine_alone() {
    if !docker_tests() {
        return;
    }
    let output = Command::new("unshare")
        .args(["--user", "--map-root-user", "--net", "--mount", "sh", "-c", SCRIPT])
        .env("TEST", std::env::current_exe().unwrap())
        .output()
        .unwrap();
    assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
}

/// Whether a program of the machine's, run as `uid`, reaches an application's address.
fn reaches_as(uid: u32, to: &str) -> bool {
    let script = "import os, socket, sys\nos.setgid(int(sys.argv[1])); os.setuid(int(sys.argv[1]))\n\
                  s = socket.socket(); s.settimeout(1.5)\ns.connect((sys.argv[2], int(sys.argv[3])))";
    let (host, port) = to.split_once(':').unwrap();
    let done = Command::new("python3").args(["-c", script, &uid.to_string(), host, port]).output().unwrap();
    done.status.success()
}

#[test]
fn of_the_machine_s_own_programs_root_s_and_the_edge_s_alone_reach_an_application() {
    if !docker_tests() {
        return;
    }
    const TEST: &str = "of_the_machine_s_own_programs_root_s_and_the_edge_s_alone_reach_an_application";
    if let AsNetworkAdmin::Outside = as_network_admin(TEST, "none", &[]) {
        return;
    }
    let added = Command::new("ip").args(["addr", "add", "10.214.0.2/32", "dev", "lo"]).status().unwrap();
    assert!(added.success());
    let listener = std::net::TcpListener::bind("10.214.0.2:9000").unwrap();
    std::thread::spawn(move || listener.incoming().for_each(drop));
    on_thread(|| async {
        let table = NfTable::named(TABLE);
        table.put(&Filtered { closed: closed(), ..Filtered::default() }).await.unwrap();
        assert!(reaches_as(0, ONE) && reaches_as(65_530, ONE));
        let began = Instant::now();
        assert!(!reaches_as(1000, ONE));
        assert!(began.elapsed() < Duration::from_secs(1), "refused at once");
        table.remove().await.unwrap();
        assert!(reaches_as(1000, ONE));
    });
}

#[test]
fn a_thousand_environments_make_a_switch_no_slower() {
    if !docker_tests() {
        return;
    }
    const TEST: &str = "a_thousand_environments_make_a_switch_no_slower";
    // A network of its own with nothing on it, and the right to send as much at once as it takes.
    if let AsNetworkAdmin::Outside = as_network_admin(TEST, "none", &[]) {
        return;
    }
    on_thread(|| async {
        let table = NfTable::named(TABLE);
        let mut medians = Vec::new();
        for count in [10u32, 1000] {
            let mut filtered = Filtered { closed: closed(), ..Filtered::default() };
            let pool = u32::from(Ipv4Addr::new(10, 214, 0, 0));
            for at in 0..count {
                let address = Ipv4Addr::from(pool + at * 32 + 30);
                let endpoint = Ipv4Addr::from(pool + at * 32 + 2);
                let ports = BTreeMap::from([(8080, vec![format!("{endpoint}:8080").parse().unwrap()])]);
                filtered.services.insert(format!("env_{at}"), Service { address, ports });
            }
            table.put(&filtered).await.unwrap();
            let (one, two) = (service(&[ONE]), service(&[TWO]));
            table.switch(filtered.services.get("env_0"), Some(&two)).await.unwrap();
            let mut took = Vec::new();
            for at in 0..40 {
                let (from, to) = if at % 2 == 0 { (&two, &one) } else { (&one, &two) };
                let began = Instant::now();
                table.switch(Some(from), Some(to)).await.unwrap();
                took.push(began.elapsed());
            }
            took.sort_unstable();
            let began = Instant::now();
            filtered.services.insert("env_0".to_owned(), two);
            assert!(table.holds(&filtered).await.unwrap());
            eprintln!("{count}: a switch in {:?}, all of it read in {:?}", took[20], began.elapsed());
            medians.push(took[20]);
        }
        assert!(medians[1] <= medians[0] * 2 + Duration::from_millis(5), "{medians:?}");
    });
}
