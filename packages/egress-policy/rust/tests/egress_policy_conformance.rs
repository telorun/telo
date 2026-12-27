//! The language-neutral conformance suite (`packages/egress-policy/conformance/egress-policy.json`),
//! answered here as `packages/egress-policy/nodejs/tests/egress-policy-conformance.test.ts` answers
//! it in Node.

use std::fs;
use std::net::IpAddr;
use std::path::PathBuf;

use serde_json::Value;
use telorun_egress_policy::{
    is_public_address, literal_address, localhost_addresses, read_address, DestinationEntryError, DestinationList,
    WrittenVerdict,
};

fn suite(path: &str) -> Value {
    let file = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(path);
    serde_json::from_str(&fs::read_to_string(&file).unwrap_or_else(|err| panic!("{}: {err}", file.display()))).unwrap()
}

fn rows<'a>(suite: &'a Value, section: &str) -> &'a [Value] {
    let rows = suite[section].as_array().unwrap_or_else(|| panic!("no {section}"));
    assert!(!rows.is_empty(), "{section} holds no rows");
    rows
}

fn text(value: &Value) -> &str {
    value.as_str().unwrap_or_else(|| panic!("a string, not {value}"))
}

fn address(value: &Value) -> Option<IpAddr> {
    value.as_str().map(|address| address.parse().unwrap())
}

fn list(row: &Value) -> DestinationList {
    DestinationList::new(row["entries"].as_array().unwrap().iter().map(text)).unwrap_or_else(|err| panic!("{row}: {err}"))
}

fn port(row: &Value) -> u16 {
    u16::try_from(row["port"].as_u64().unwrap()).unwrap()
}

#[test]
fn addresses_are_public_as_recorded() {
    for row in rows(&suite("../conformance/egress-policy.json"), "addresses") {
        let public = read_address(text(&row["address"])).is_some_and(is_public_address);
        assert_eq!(Value::Bool(public), row["public"], "{row}");
    }
}

#[test]
fn hosts_are_written_as_recorded() {
    for row in rows(&suite("../conformance/egress-policy.json"), "hosts") {
        assert_eq!(literal_address(text(&row["host"])), address(&row["address"]), "{row}");
    }
}

#[test]
fn destinations_are_judged_as_recorded() {
    for row in rows(&suite("../conformance/egress-policy.json"), "destinations") {
        let addresses: Vec<Option<IpAddr>> =
            row["addresses"].as_array().unwrap().iter().map(|address| read_address(text(address))).collect();
        // A resolver answers this crate with addresses alone, so one that is none cannot reach it.
        let Some(addresses) = addresses.into_iter().collect::<Option<Vec<IpAddr>>>() else { continue };
        let refused = list(row).judge(text(&row["host"]), port(row), &addresses).err();
        assert_eq!(refused.map(|refused| refused.address), address(&row["refused"]), "{row}");
    }
}

#[test]
fn hosts_are_judged_as_written() {
    for row in rows(&suite("../conformance/egress-policy.json"), "written") {
        let expected = match text(&row["verdict"]) {
            "admitted" => WrittenVerdict::Admitted,
            "refused" => WrittenVerdict::Refused(address(&row["address"]).unwrap()),
            "unresolved" => WrittenVerdict::Unresolved,
            other => panic!("no verdict {other}"),
        };
        assert_eq!(list(row).judge_written(text(&row["host"]), port(row)), expected, "{row}");
    }
}

#[test]
fn entries_outside_the_grammar_are_refused() {
    for entry in rows(&suite("../conformance/egress-policy.json"), "refusedEntries") {
        let refused = DestinationList::new(["public", text(entry)]).err();
        assert_eq!(refused, Some(DestinationEntryError::Unreadable(text(entry).to_string())), "{entry}");
    }
    assert_eq!(DestinationList::new([""; 0]).err(), Some(DestinationEntryError::NoEntry));
}

#[test]
fn localhost_names_are_loopback() {
    for row in rows(&suite("../../../kernel/localhost-resolution-conformance/vectors.json"), "rows") {
        let answered = localhost_addresses(text(&row["name"])).map(|addresses| addresses.map(|ip| ip.to_string()));
        assert_eq!(serde_json::json!(answered), row["addresses"], "{}", row["id"]);
    }
}
