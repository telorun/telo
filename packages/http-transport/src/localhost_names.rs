//! `localhost` and every name beneath it are loopback, answered without a resolver
//! (RFC 6761 §6.3; `kernel/specs/localhost-names.md`). No Node twin: the Node runtime
//! answers these names in its process-wide lookup. `telorun-oci-client` carries the
//! same rule for the clients below this crate; both run
//! `kernel/localhost-resolution-conformance/vectors.json`.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

const SUFFIX: &str = ".localhost";

/// The loopback addresses `host` resolves to, in order of preference, or `None` when
/// a resolver answers it: `localhost`, or a name ending `.localhost` with a label
/// before it, ASCII case-insensitive, one trailing dot tolerated.
pub(crate) fn localhost_addresses(host: &str) -> Option<[IpAddr; 2]> {
    let name = host.strip_suffix('.').unwrap_or(host);
    let beneath = name.len() > SUFFIX.len()
        && name.is_char_boundary(name.len() - SUFFIX.len())
        && name[name.len() - SUFFIX.len()..].eq_ignore_ascii_case(SUFFIX);
    (name.eq_ignore_ascii_case("localhost") || beneath)
        .then_some([IpAddr::V4(Ipv4Addr::LOCALHOST), IpAddr::V6(Ipv6Addr::LOCALHOST)])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn answers_the_conformance_vectors() {
        let file = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../kernel/localhost-resolution-conformance/vectors.json");
        let suite: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(file).unwrap()).unwrap();
        let rows = suite["rows"].as_array().unwrap();
        assert!(!rows.is_empty());
        for row in rows {
            let answered = localhost_addresses(row["name"].as_str().unwrap())
                .map(|addresses| addresses.iter().map(|ip| serde_json::json!(ip.to_string())).collect::<Vec<_>>());
            assert_eq!(answered.map(serde_json::Value::Array).unwrap_or(serde_json::Value::Null), row["addresses"], "{}", row["id"]);
        }
    }
}
