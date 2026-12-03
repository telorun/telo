//! What instances may not reach, held by real packets in network namespaces of the test's own: a machine, and
//! an instance behind it. The machine's own network is never touched.

use std::process::Command;

use telo_deploy_agent::machine::instances::Closed;
use telo_deploy_agent::machine::nf_table::{NfTable, TABLE};
use telo_deploy_agent::machine::packet_filter::{Filtered, PacketFilter};

const REQUIRED: &str = "TELO_REQUIRE_DOCKER_TESTS";

/// Puts the rule in place, or takes it away, in the namespace it is run in. The other test runs it.
#[test]
#[ignore = "is run by the other test, in a namespace of its own"]
fn within() {
    let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    runtime.block_on(async {
        let table = NfTable::named(TABLE);
        match std::env::var("CLOSED_ADDRESSES").as_deref() {
            Ok("close") => {
                let closed = Closed {
                    pool: Some("10.214.0.0/16".parse().unwrap()),
                    networks: vec!["172.30.0.0/24".parse().unwrap()],
                    ports: vec![8080],
                };
                let filtered = Filtered { closed, ..Filtered::default() };
                // Again is the same: it is put in place whole.
                table.put(&filtered).await.unwrap();
                table.put(&filtered).await.unwrap();
            }
            Ok("open") => table.remove().await.unwrap(),
            _ => panic!("it is run by the other test"),
        }
    });
}

/// The machine answers at a link-local address, at the control plane's and at its own; the instance is in
/// the pool, and another in none.
const SCRIPT: &str = r#"
set -e
mount -t tmpfs none /run
mkdir /run/netns
ip link set lo up
for name in app other; do
  ip netns add $name
done
ip link add m0 type veth peer name a0 netns app
ip link add m1 type veth peer name o0 netns other
ip addr add 10.214.0.1/27 dev m0 && ip link set m0 up
ip addr add 10.99.0.1/24 dev m1 && ip link set m1 up
ip netns exec app sh -c 'ip addr add 10.214.0.2/27 dev a0; ip link set a0 up; ip route add default via 10.214.0.1'
ip netns exec other sh -c 'ip addr add 10.99.0.2/24 dev o0; ip link set o0 up; ip route add default via 10.99.0.1'
ip addr add 169.254.169.254/32 dev lo
ip addr add 172.30.0.5/32 dev lo
ip addr add 203.0.113.5/32 dev lo
python3 - <<'PY' &
import socket, threading
def serve(port):
    s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    s.bind(("0.0.0.0", port)); s.listen(16)
    while True:
        c, _ = s.accept(); c.close()
for port in (80, 53, 8080):
    threading.Thread(target=serve, args=(port,)).start()
PY
served=$!
trap 'kill $served' EXIT
ask() {
  ip netns exec $1 python3 - $2 $3 <<'PY'
import socket, sys
s = socket.socket(); s.settimeout(1.5)
try:
    s.connect((sys.argv[1], int(sys.argv[2]))); print("reached")
except OSError:
    print("closed")
PY
}
for at in 1 2 3 4 5 6 7 8 9 10; do [ "$(ask other 203.0.113.5 80)" = reached ] && break; sleep 0.2; done
all() {
  echo "$1 app metadata $(ask app 169.254.169.254 80)"
  echo "$1 app resolver $(ask app 169.254.169.254 53)"
  echo "$1 app controlplane $(ask app 172.30.0.5 80)"
  echo "$1 app machine $(ask app 203.0.113.5 80)"
  echo "$1 app listener $(ask app 203.0.113.5 8080)"
  echo "$1 other metadata $(ask other 169.254.169.254 80)"
  echo "$1 other listener $(ask other 203.0.113.5 8080)"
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
    let reached = |when: &str, what: &str| {
        let line = said.lines().find(|line| line.starts_with(&format!("{when} {what} ")));
        line.unwrap_or_else(|| panic!("{when} {what} of {said}")).ends_with(" reached")
    };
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
}
