//! The agent's side of `telo-router`'s control protocol (`apps/router/README.md`, "The control protocol"): the
//! `table` and `change` lines it writes and the `hello`, `applied` and `refused` lines it reads, held to the
//! router's bound on one line. Pure. Pinned by the router's `vectors/control.json`. No Node twin.

use std::collections::BTreeMap;
use std::net::SocketAddr;

use serde_json::{json, Value};

use crate::bounds::ROUTER_MESSAGE_BYTES;

/// The protocol's generation this agent speaks.
pub const GENERATION: u64 = 1;

/// Every host and where it leads.
pub type Table = BTreeMap<String, SocketAddr>;

fn routes(of: &Table) -> Vec<Value> {
    of.iter().map(|(host, upstream)| json!({ "host": host, "upstream": upstream.to_string() })).collect()
}

/// The whole table, as the first message on every connection and whenever a change would be longer.
pub fn table(revision: u64, table: &Table) -> String {
    json!({ "type": "table", "revision": revision, "routes": routes(table) }).to_string()
}

/// What makes `from` into `to`; `None` where nothing changes.
pub fn change(revision: u64, from: &Table, to: &Table) -> Option<String> {
    let set: Table = to.iter().filter(|(host, upstream)| from.get(*host) != Some(upstream)).map(|(host, upstream)| (host.clone(), *upstream)).collect();
    let remove: Vec<&String> = from.keys().filter(|host| !to.contains_key(*host)).collect();
    if set.is_empty() && remove.is_empty() {
        return None;
    }
    Some(json!({ "type": "change", "revision": revision, "set": routes(&set), "remove": remove }).to_string())
}

/// Whether a line fits the router's bound, its newline included.
pub fn fits(line: &str) -> bool {
    line.len() < ROUTER_MESSAGE_BYTES
}

/// The longest prefix of `wanted`'s groups whose table fits one line, groups kept whole: each group is a
/// session's hosts, in the order given. What does not fit is answered as left out.
pub fn within_bound<'a>(groups: impl Iterator<Item = &'a [(String, SocketAddr)]>) -> (Table, Vec<String>) {
    let (mut kept, mut left) = (Table::new(), Vec::new());
    // The envelope, and each route as it is encoded with its separator.
    let mut length = table(u64::MAX, &Table::new()).len();
    for group in groups {
        let more: usize = group.iter().map(|(host, upstream)| host.len() + upstream.to_string().len() + 26).sum();
        if !left.is_empty() || length + more >= ROUTER_MESSAGE_BYTES {
            left.extend(group.iter().map(|(host, _)| host.clone()));
            continue;
        }
        length += more;
        kept.extend(group.iter().cloned());
    }
    (kept, left)
}

/// What the router says.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Said {
    Hello { generation: u64 },
    Applied { revision: u64 },
    Refused { revision: Option<u64>, code: String, message: String, pointer: String },
}

/// One line the router wrote.
pub fn read(line: &[u8]) -> Result<Said, String> {
    let value: Value = serde_json::from_slice(line).map_err(|error| format!("the router wrote no JSON: {error}"))?;
    let number = |name: &str| value.get(name).and_then(Value::as_u64);
    let text = |name: &str| value.get(name).and_then(Value::as_str).unwrap_or_default().to_owned();
    match value.get("type").and_then(Value::as_str) {
        Some("hello") => Ok(Said::Hello { generation: number("generation").ok_or("the router's hello names no generation")? }),
        Some("applied") => Ok(Said::Applied { revision: number("revision").ok_or("the router applied no revision")? }),
        Some("refused") => Ok(Said::Refused {
            revision: number("revision"),
            code: text("code"),
            message: text("message"),
            pointer: text("pointer"),
        }),
        _ => Err(format!("the router wrote what this agent does not read: {}", String::from_utf8_lossy(line))),
    }
}

/// The index of the route a refusal's pointer names, in `routes` of a table or `set` of a change.
pub fn refused_route(pointer: &str) -> Option<usize> {
    let rest = pointer.strip_prefix("/routes/").or_else(|| pointer.strip_prefix("/set/"))?;
    rest.split('/').next()?.parse().ok()
}

/// The host a refusal names: one of `sent`'s routes, or of its removed hosts.
pub fn refused_host(line: &str, pointer: &str) -> Option<String> {
    let sent: Value = serde_json::from_str(line).ok()?;
    if let Some(at) = refused_route(pointer) {
        let list = sent.get("routes").or_else(|| sent.get("set"))?;
        return list.get(at)?.get("host")?.as_str().map(str::to_owned);
    }
    let at: usize = pointer.strip_prefix("/remove/")?.split('/').next()?.parse().ok()?;
    sent.get("remove")?.get(at)?.as_str().map(str::to_owned)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn of(routes: &Value) -> Table {
        let routes = routes.as_array().cloned().unwrap_or_default();
        routes.iter().map(|route| (route["host"].as_str().unwrap().to_owned(), route["upstream"].as_str().unwrap().parse().unwrap())).collect()
    }

    /// A message with its routes and removed hosts in order.
    fn sorted(message: &Value) -> Value {
        let mut message = message.clone();
        for list in ["routes", "set"] {
            if let Some(routes) = message.get_mut(list).and_then(Value::as_array_mut) {
                routes.sort_by(|a, b| a["host"].as_str().cmp(&b["host"].as_str()));
            }
        }
        if let Some(removed) = message.get_mut("remove").and_then(Value::as_array_mut) {
            removed.sort_by(|a, b| a.as_str().cmp(&b.as_str()));
        }
        message
    }

    /// Every `table` and `change` of the router's vectors is what this encoder writes for it, and every answer reads.
    #[test]
    fn writes_and_reads_the_router_vectors() {
        let vectors: Value = serde_json::from_str(include_str!("../../../../router/vectors/control.json")).unwrap();
        assert_eq!(read(vectors["hello"].to_string().as_bytes()), Ok(Said::Hello { generation: GENERATION }));
        let mut written = 0;
        for conversation in vectors["conversations"].as_array().unwrap() {
            for step in conversation["steps"].as_array().unwrap() {
                let Some(answer) = step.get("answer") else { continue };
                let mut answer = answer.clone();
                if answer["type"] == "refused" {
                    answer["message"] = "why".into();
                }
                match (read(answer.to_string().as_bytes()).unwrap(), answer["type"].as_str()) {
                    (Said::Applied { revision }, Some("applied")) => assert_eq!(Some(revision), answer["revision"].as_u64()),
                    (Said::Refused { code, .. }, Some("refused")) => assert_eq!(answer["code"], code.as_str()),
                    other => panic!("{other:?}"),
                }
                // What the router applies is what this encoder writes; what it refuses, this encoder never writes.
                let (Some(send), Some("applied")) = (step.get("send"), answer["type"].as_str()) else { continue };
                let revision = send["revision"].as_u64().unwrap();
                let line = match send["type"].as_str() {
                    Some("table") => table(revision, &of(&send["routes"])),
                    // From a table that holds what is removed and none of what is set.
                    _ => {
                        let removed: Table = send["remove"].as_array().unwrap().iter().map(|host| (host.as_str().unwrap().to_owned(), "127.0.0.1:1".parse().unwrap())).collect();
                        change(revision, &removed, &of(&send["set"])).unwrap()
                    }
                };
                assert_eq!(sorted(&serde_json::from_str(&line).unwrap()), sorted(send), "{}", conversation["name"]);
                written += 1;
            }
        }
        assert!(written >= 5, "the vectors' tables and changes are written: {written}");
    }

    #[test]
    fn a_change_says_what_differs_and_a_refusal_names_its_host() {
        let a: SocketAddr = "10.0.0.2:8080".parse().unwrap();
        let b: SocketAddr = "[fd00::2]:3000".parse().unwrap();
        let from: Table = [("s-1.example".to_owned(), a), ("p-3000-1.example".to_owned(), b)].into();
        let to: Table = [("s-1.example".to_owned(), b), ("s-2.example".to_owned(), a)].into();
        let line = change(9, &from, &to).unwrap();
        let expected = r#"{"type":"change","revision":9,"set":[{"host":"s-1.example","upstream":"[fd00::2]:3000"},{"host":"s-2.example","upstream":"10.0.0.2:8080"}],"remove":["p-3000-1.example"]}"#;
        assert_eq!(serde_json::from_str::<Value>(&line).unwrap(), serde_json::from_str::<Value>(expected).unwrap());
        assert_eq!(change(10, &to, &to), None);
        assert_eq!(refused_host(&line, "/set/1/upstream").as_deref(), Some("s-2.example"));
        assert_eq!(refused_host(&line, "/remove/0").as_deref(), Some("p-3000-1.example"));
        assert_eq!(refused_host(&line, ""), None);
    }

    /// The router README's bound: a route takes at most 340 bytes encoded, so R × 340 + 128 ≤ 16 MiB holds
    /// R ≤ 49 344, and a table longer than one line keeps whole sessions, in order, and leaves out the rest.
    #[test]
    fn a_table_is_held_to_one_line_by_whole_sessions() {
        let longest = format!("{}.{}.{}.{}", "a".repeat(63), "b".repeat(63), "c".repeat(63), "d".repeat(61));
        let upstream: SocketAddr = "[ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff]:65535".parse().unwrap();
        let one = table(u64::MAX, &[(longest.clone(), upstream)].into());
        let envelope = table(u64::MAX, &Table::new()).len();
        assert!(one.len() - envelope <= 340, "{}", one.len() - envelope);
        assert!(envelope <= 128);
        assert!(49_344 * 340 + 128 <= ROUTER_MESSAGE_BYTES);
        // Sessions of 1 + 100 hosts each, longest hosts and upstreams: what fits, by whole sessions.
        let sessions: Vec<Vec<(String, SocketAddr)>> = (0..600)
            .map(|session| (0..101).map(|at| (format!("{at:03}-{session:04}{}", &longest[8..]), upstream)).collect())
            .collect();
        let (kept, left) = within_bound(sessions.iter().map(Vec::as_slice));
        assert!(fits(&table(u64::MAX, &kept)));
        assert_eq!(kept.len() % 101, 0);
        assert_eq!(kept.len() + left.len(), 600 * 101);
        assert!(!left.is_empty() && left.len() % 101 == 0);
        assert_eq!(left[0], sessions[kept.len() / 101][0].0, "the sessions after the last that fits are left out");
    }
}
