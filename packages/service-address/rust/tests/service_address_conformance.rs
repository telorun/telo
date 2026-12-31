//! The language-neutral conformance suite (`packages/service-address/conformance/service-address.json`),
//! answered here as `packages/service-address/nodejs/tests/service-address-conformance.test.ts`
//! answers it in Node.

use serde_json::Value;
use telorun_service_address::{normalize_address, same_address};

fn rows<'a>(suite: &'a Value, name: &str) -> &'a [Value] {
    let rows = suite[name].as_array().unwrap_or_else(|| panic!("a list of {name}"));
    assert!(!rows.is_empty(), "no {name}");
    rows
}

fn text<'a>(row: &'a Value, member: &str) -> &'a str {
    row[member].as_str().unwrap_or_else(|| panic!("a text {member} in {row}"))
}

#[test]
fn the_address_vectors_are_spelled_as_recorded() {
    let suite: Value = serde_json::from_str(include_str!("../../conformance/service-address.json")).expect("vectors");
    for row in rows(&suite, "addresses") {
        let address = text(row, "text");
        if row["refused"] == true {
            assert!(normalize_address(address).is_err(), "{address}");
            continue;
        }
        assert_eq!(normalize_address(address).expect(address), text(row, "normalized"));
    }
    for row in rows(&suite, "same") {
        assert_eq!(same_address(text(row, "left"), text(row, "right")), row["same"] == true, "{row}");
    }
}
