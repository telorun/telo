//! What instances may not reach, held by real packets in network namespaces of the test's own: a machine, and
//! an instance behind it. The machine's own network is never touched.

#![cfg(target_os = "linux")]

use std::process::Command;

use telo_agent::machine::instances::{Closed, Forwarding};
use telo_agent::machine::nf_table::{ForwardSwitch, NfTable, IP_FORWARD, TABLE};
use telo_agent::machine::packet_filter::{Filtered, PacketFilter};

const REQUIRED: &str = "TELO_REQUIRE_DOCKER_TESTS";

/// Puts the rule in place, or takes it away, in the namespace it is run in. The other test runs it.
#[test]
#[ignore = "is run by the other test, in a namespace of its own"]
fn within() {
    let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    runtime.block_on(async {
        let switch = ForwardSwitch { setting: IP_FORWARD.into(), record: "/run/ip-forward".into() };
        let table = NfTable::named(TABLE).switching(switch);
        match std::env::var("CLOSED_ADDRESSES").as_deref() {
            Ok("close") => {
                let closed = Closed {
                    pool: Some("10.214.0.0/16".parse().unwrap()),
                    networks: vec!["172.30.0.0/24".parse().unwrap()],
                    ports: vec![8080],
                    admitted: vec![0, 65_530],
                    forwarding: Some(Forwarding {
                        networks: "app-".to_owned(),
                        interfaces: ["app-a", "app-b", "app-one", "app-two"].map(str::to_owned).to_vec(),
                    }),
                };
                let filtered = Filtered { closed, ..Filtered::default() };
                // Again is the same: it is put in place whole.
                table.put(&filtered).await.unwrap();
                table.put(&filtered).await.unwrap();
                // Forwarding switched off by somebody else is not what is in force, and is put back.
                std::fs::write(IP_FORWARD, "0\n").unwrap();
                assert!(!table.holds(&filtered).await.unwrap());
                table.put(&filtered).await.unwrap();
                assert!(table.holds(&filtered).await.unwrap());
            }
            Ok("open") => table.remove().await.unwrap(),
            _ => panic!("it is run by the other test"),
        }
    });
}

/// The machine answers at a link-local address, at the control plane's and at its own; it forwards for two
/// applications' networks, a machine beside it and a network farther on, and nothing else does.
const SCRIPT: &str = r#"
set -e
mount -t tmpfs none /run
mkdir /run/netns
ip link set lo up
echo 0 > /proc/sys/net/ipv4/ip_forward
for name in app beside other far; do
  ip netns add $name
done
link() {
  ip link add $1 type veth peer name eth0 netns $2
  ip addr add $3 dev $1 && ip link set $1 up
  ip netns exec $2 sh -c "ip link set lo up; ip addr add $4 dev eth0; ip link set eth0 up; ip route add default via ${3%/*}"
}
link app-a app 10.214.0.1/27 10.214.0.2/27
link app-b beside 10.214.0.33/27 10.214.0.34/27
link m1 other 10.99.0.1/24 10.99.0.2/24
link m2 far 10.98.0.1/24 10.98.0.2/24
ip addr add 169.254.169.254/32 dev lo
ip addr add 172.30.0.5/32 dev lo
ip addr add 203.0.113.5/32 dev lo
cat > /run/serve.py <<'PY'
import socket, sys, threading
def serve(port):
    s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    s.bind(("0.0.0.0", port)); s.listen(16)
    while True:
        c, peer = s.accept(); c.sendall(f"{peer[0]}\n".encode()); c.close()
for port in sys.argv[1:]:
    threading.Thread(target=serve, args=(int(port),)).start()
PY
python3 /run/serve.py 80 53 8080 &
served=$!
for name in app beside other far; do
  ip netns exec $name python3 /run/serve.py 80 &
  served="$served $!"
done
trap 'kill $served' EXIT
ask() {
  ip netns exec $1 python3 - $2 $3 <<'PY'
import socket, sys
s = socket.socket(); s.settimeout(1.5)
try:
    s.connect((sys.argv[1], int(sys.argv[2]))); print("reached", s.makefile().readline().strip())
except OSError:
    print("closed")
PY
}
for at in 1 2 3 4 5 6 7 8 9 10; do [ "$(ask other 203.0.113.5 80)" != closed ] && break; sleep 0.2; done
all() {
  echo "$1 app metadata $(ask app 169.254.169.254 80)"
  echo "$1 app resolver $(ask app 169.254.169.254 53)"
  echo "$1 app controlplane $(ask app 172.30.0.5 80)"
  echo "$1 app machine $(ask app 203.0.113.5 80)"
  echo "$1 app listener $(ask app 203.0.113.5 8080)"
  echo "$1 other metadata $(ask other 169.254.169.254 80)"
  echo "$1 other listener $(ask other 203.0.113.5 8080)"
  echo "$1 app beyond $(ask app 10.99.0.2 80)"
  echo "$1 app beside $(ask app 10.214.0.34 80)"
  echo "$1 other app $(ask other 10.214.0.2 80)"
  echo "$1 other far $(ask other 10.98.0.2 80)"
  echo "$1 forwarding $(cat /proc/sys/net/ipv4/ip_forward)"
}
all before
CLOSED_ADDRESSES=close "$TEST" --ignored --exact within --quiet >&2
all closed
CLOSED_ADDRESSES=open "$TEST" --ignored --exact within --quiet >&2
all opened
"#;

#[test]
fn link_local_addresses_and_the_control_planes_are_closed_to_instances_alone() {
    if std::env::var(REQUIRED).as_deref() != Ok("1") {
        eprintln!("skipped: {REQUIRED}=1 runs the tests that make network namespaces");
        return;
    }
    let output = Command::new("unshare")
        .args(["--user", "--map-root-user", "--net", "--mount", "sh", "-c", SCRIPT])
        .env("TEST", std::env::current_exe().unwrap())
        .output()
        .unwrap();
    let text = |bytes: &[u8]| String::from_utf8_lossy(bytes).into_owned();
    let said = text(&output.stdout);
    assert!(output.status.success(), "{said}{}", text(&output.stderr));
    let answer = |when: &str, what: &str| {
        let line = said.lines().find(|line| line.starts_with(&format!("{when} {what} ")));
        let line = line.unwrap_or_else(|| panic!("{when} {what} of {said}"));
        line[when.len() + what.len() + 2..].to_owned()
    };
    let reached = |when: &str, what: &str| answer(when, what).starts_with("reached");
    for what in [
        "app metadata",
        "app resolver",
        "app controlplane",
        "app machine",
        "app listener",
        "other metadata",
        "other listener",
    ] {
        assert!(reached("before", what) && reached("opened", what), "{what}: {said}");
    }
    assert!(!reached("closed", "app metadata") && !reached("closed", "app controlplane"), "{said}");
    // A cloud's resolver is at a link-local address.
    assert!(reached("closed", "app resolver") && reached("closed", "app machine"), "{said}");
    assert!(reached("closed", "other metadata"), "{said}");
    // The listener that believes a proxy in front is closed to instances alone.
    assert!(!reached("closed", "app listener") && reached("closed", "other listener"), "{said}");
    // Forwarded for while the table is in force, as the machine, and for nothing else.
    assert_eq!((answer("before", "forwarding"), answer("closed", "forwarding")), ("0".into(), "1".into()));
    assert_eq!(answer("opened", "forwarding"), "0");
    assert_eq!(answer("closed", "app beyond"), "reached 10.99.0.1", "{said}");
    assert!(!reached("before", "app beyond") && !reached("opened", "app beyond"), "{said}");
    for what in ["app beside", "other app", "other far"] {
        assert!(!reached("closed", what), "{what}: {said}");
    }
}

/// Two networks of applications, each a bridge with two instances, and the table closed over them, with the
/// kernel showing bridged traffic to the packet filter (`br_netfilter`, where this machine has it) and not.
const BRIDGES: &str = r#"
set -e
mount -t tmpfs none /run
mkdir /run/netns
ip link set lo up
echo 0 > /proc/sys/net/ipv4/ip_forward
for name in a1 a2 b1 b2; do ip netns add $name; done
network() {
  ip link add $1 type bridge && ip addr add $2 dev $1 && ip link set $1 up
}
instance() {
  ip link add v-$1 type veth peer name eth0 netns $1
  ip link set v-$1 master $2 up
  ip netns exec $1 sh -c "ip link set lo up; ip addr add $3 dev eth0; ip link set eth0 up; ip route add default via $4"
}
network app-one 10.214.0.1/27
network app-two 10.214.0.33/27
instance a1 app-one 10.214.0.2/27 10.214.0.1
instance a2 app-one 10.214.0.3/27 10.214.0.1
instance b1 app-two 10.214.0.34/27 10.214.0.33
instance b2 app-two 10.214.0.35/27 10.214.0.33
cat > /run/serve.py <<'PY'
import socket, threading
s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
s.bind(("0.0.0.0", 80)); s.listen(16)
while True:
    c, peer = s.accept(); c.sendall(f"{peer[0]}\n".encode()); c.close()
PY
served=
for name in a1 a2 b1 b2; do
  ip netns exec $name python3 /run/serve.py &
  served="$served $!"
done
trap 'kill $served' EXIT
ask() {
  ip netns exec $1 python3 - $2 <<'PY'
import socket, sys
s = socket.socket(); s.settimeout(1.5)
try:
    s.connect((sys.argv[1], 80)); print("reached", s.makefile().readline().strip())
except OSError:
    print("closed")
PY
}
for at in 1 2 3 4 5 6 7 8 9 10; do [ "$(ask a1 10.214.0.3)" != closed ] && break; sleep 0.2; done
all() {
  echo "$1 within $(ask a1 10.214.0.3)"
  echo "$1 within-other $(ask b2 10.214.0.34)"
  echo "$1 between $(ask a1 10.214.0.34)"
  echo "$1 between-other $(ask b1 10.214.0.2)"
}
for call in 0 1; do
  if [ -e /proc/sys/net/bridge/bridge-nf-call-iptables ]; then
    echo $call > /proc/sys/net/bridge/bridge-nf-call-iptables
  elif [ $call = 1 ]; then
    continue
  fi
  CLOSED_ADDRESSES=close "$TEST" --ignored --exact within --quiet >&2
  all "call$call"
  CLOSED_ADDRESSES=open "$TEST" --ignored --exact within --quiet >&2
done
"#;

/// What passes within one application's network is neither translated nor dropped, whether or not the kernel
/// shows bridged traffic to the packet filter, and what passes between two applications' networks is dropped.
#[test]
fn traffic_within_one_applications_network_passes_and_between_two_is_dropped() {
    if std::env::var(REQUIRED).as_deref() != Ok("1") {
        eprintln!("skipped: {REQUIRED}=1 runs the tests that make network namespaces");
        return;
    }
    let output = Command::new("unshare")
        .args(["--user", "--map-root-user", "--net", "--mount", "sh", "-c", BRIDGES])
        .env("TEST", std::env::current_exe().unwrap())
        .output()
        .unwrap();
    let text = |bytes: &[u8]| String::from_utf8_lossy(bytes).into_owned();
    let said = text(&output.stdout);
    assert!(output.status.success(), "{said}{}", text(&output.stderr));
    let answers = |when: &str, what: &str| -> String {
        let line = said.lines().find(|line| line.starts_with(&format!("{when} {what} ")));
        line.unwrap_or_else(|| panic!("{when} {what} of {said}"))[when.len() + what.len() + 2..].to_owned()
    };
    // Without the kernel showing bridged traffic to the filter, always; with it, where this machine has it.
    let phases: Vec<&str> = ["call0", "call1"].into_iter().filter(|when| said.contains(&format!("{when} within "))).collect();
    assert!(phases.contains(&"call0"), "{said}");
    if !phases.contains(&"call1") {
        eprintln!("br_netfilter is not loaded here: only traffic the filter is not shown was tried");
    }
    for when in phases {
        // From its own address: nothing translated it.
        assert_eq!(answers(when, "within"), "reached 10.214.0.2", "{when}: {said}");
        assert_eq!(answers(when, "within-other"), "reached 10.214.0.35", "{when}: {said}");
        assert_eq!(answers(when, "between"), "closed", "{when}: {said}");
        assert_eq!(answers(when, "between-other"), "closed", "{when}: {said}");
    }
}
