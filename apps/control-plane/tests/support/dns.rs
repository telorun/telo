//! A DNS server of the test's own: TXT records, zones' apexes and where names lead.

use std::collections::BTreeMap;
use std::net::IpAddr;
use std::sync::{Arc, Mutex};

use serde_json::Value;
use telo_control_plane::dns::Resolver;

use super::text;

/// What a test's DNS server knows.
#[derive(Default)]
pub struct Zones {
    /// TXT records, by name.
    pub records: BTreeMap<String, String>,
    /// The apex of each zone it answers the SOA record of.
    pub apexes: Vec<String>,
    /// Answers nothing at all.
    pub silent: bool,
    /// Proves every domain the control plane holds, as its challenge says.
    pub proving: Option<Arc<telo_control_plane::host::Host>>,
    /// Where each name leads, and the time to live it is answered with.
    pub addresses: BTreeMap<String, (Vec<IpAddr>, u32)>,
}

/// A DNS server that knows the TXT records and zones it is told.
pub struct Dns {
    zones: Arc<Mutex<Zones>>,
    pub resolver: Resolver,
    task: tokio::task::JoinHandle<()>,
}

/// A name as a message spells it.
fn encoded(name: &str) -> Vec<u8> {
    let mut bytes: Vec<u8> = name
        .split('.')
        .flat_map(|label| [&[label.len() as u8][..], label.as_bytes()].concat())
        .collect();
    bytes.push(0);
    bytes
}

impl Dns {
    pub async fn start() -> Self {
        let socket = tokio::net::UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let resolver = Resolver::of(vec![socket.local_addr().unwrap()]);
        let zones: Arc<Mutex<Zones>> = Arc::default();
        let known = Arc::clone(&zones);
        let task = tokio::spawn(async move {
            let mut message = [0; 1500];
            loop {
                let (read, from) = socket.recv_from(&mut message).await.unwrap();
                let (mut at, mut labels) = (12, Vec::new());
                while message[at] != 0 {
                    let length = usize::from(message[at]);
                    labels.push(
                        String::from_utf8(message[at + 1..at + 1 + length].to_vec()).unwrap(),
                    );
                    at += length + 1;
                }
                assert!(at < read);
                let name = labels.join(".");
                let kind = u16::from_be_bytes([message[at + 1], message[at + 2]]);
                let soa = kind == 6;
                if kind == 1 || kind == 28 {
                    let found = known.lock().unwrap().addresses.get(&name).cloned();
                    let (silent, (addresses, ttl)) =
                        (known.lock().unwrap().silent, found.unwrap_or_default());
                    if silent {
                        continue;
                    }
                    let of_kind: Vec<Vec<u8>> = addresses
                        .iter()
                        .filter_map(|address| match (address, kind) {
                            (IpAddr::V4(four), 1) => Some(four.octets().to_vec()),
                            (IpAddr::V6(six), 28) => Some(six.octets().to_vec()),
                            _ => None,
                        })
                        .collect();
                    let mut reply = message[..2].to_vec();
                    reply.extend([0x81, 0x80, 0, 1, 0, of_kind.len() as u8, 0, 0, 0, 0]);
                    reply.extend(&message[12..at + 5]);
                    for content in of_kind {
                        reply.extend([0xc0, 12]);
                        reply.extend(kind.to_be_bytes());
                        reply.extend([0, 1]);
                        reply.extend(ttl.to_be_bytes());
                        reply.extend((content.len() as u16).to_be_bytes());
                        reply.extend(content);
                    }
                    socket.send_to(&reply, from).await.unwrap();
                    continue;
                }
                let (silent, text, apex, proving) = {
                    let zones = known.lock().unwrap();
                    let apex = zones
                        .apexes
                        .iter()
                        .filter(|apex| name == **apex || name.ends_with(&format!(".{apex}")))
                        .max_by_key(|apex| apex.len())
                        .cloned();
                    (
                        zones.silent,
                        zones.records.get(&name).cloned(),
                        apex,
                        zones.proving.clone(),
                    )
                };
                if silent {
                    continue;
                }
                let text = match (text, proving) {
                    (None, Some(host)) if !soa => {
                        let domain = name.strip_prefix("_telo.").unwrap_or_default().to_owned();
                        let found: Result<Option<String>, telo_control_plane::error::Failure> = telo_control_plane::in_read!(&host.store, tx => {
                            let sql = "SELECT challenge_value FROM domains WHERE domain = ?";
                            tx.get(sql, telo_control_plane::values![&domain]).await?.map(|mut row| row.take("challenge_value")).transpose()
                        });
                        found.unwrap()
                    }
                    (text, _) => text.filter(|_| !soa),
                };
                let answers = u8::from(if soa { apex.is_some() } else { text.is_some() });
                let mut reply = message[..2].to_vec();
                reply.extend([0x81, 0x80, 0, 1, 0, answers, 0, 0, 0, 0]);
                reply.extend(&message[12..at + 5]);
                match (soa, text, apex) {
                    (true, _, Some(apex)) => {
                        reply.extend(encoded(&apex));
                        reply.extend([0, 6, 0, 1, 0, 0, 0, 60, 0, 2, 0, 0]);
                    }
                    (false, Some(text), _) => {
                        reply.extend([
                            0xc0,
                            12,
                            0,
                            16,
                            0,
                            1,
                            0,
                            0,
                            0,
                            60,
                            0,
                            text.len() as u8 + 1,
                            text.len() as u8,
                        ]);
                        reply.extend(text.as_bytes());
                    }
                    _ => {}
                }
                socket.send_to(&reply, from).await.unwrap();
            }
        });
        Self {
            zones,
            resolver,
            task,
        }
    }

    pub fn change(&self, change: impl FnOnce(&mut Zones)) {
        change(&mut self.zones.lock().unwrap());
    }

    pub fn prove(&self, domain: &Value) {
        let challenge = &domain["challenge"];
        self.change(|zones| {
            drop(
                zones
                    .records
                    .insert(text(challenge, "name"), text(challenge, "value")),
            )
        });
    }
}

impl Drop for Dns {
    fn drop(&mut self) {
        self.task.abort();
    }
}
