//! `analyzer/xpath-conformance/`: every row as this crate's reader answers it — the twin
//! of `analyzer/nodejs/tests/xpath-conformance.test.ts`.

use std::path::Path;

use serde_json::{json, Value};
use telo_analyzer::xpath_reading::{read_xpath, read_xslt_pattern, undeclared_prefixes, PrefixUse, XPathReading};

fn uses(prefixes: &[PrefixUse]) -> Value {
    Value::Array(prefixes.iter().map(|used| json!({ "prefix": used.prefix, "offset": used.offset })).collect())
}

#[test]
fn every_row_is_answered_as_the_vectors_say() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../xpath-conformance/vectors.json");
    let vectors: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    let mut wrong = Vec::new();
    for row in vectors["rows"].as_array().unwrap() {
        let selector = row["selector"].as_str().unwrap();
        let reading = match row["format"].as_str().unwrap() {
            "xpath" => read_xpath(selector),
            "xslt-pattern" => read_xslt_pattern(selector),
            other => panic!("unknown format {other}"),
        };
        let answer = match reading {
            XPathReading::Invalid { reason, offset } => json!({ "invalid": { "reason": reason, "offset": offset } }),
            XPathReading::Prefixes(prefixes) => {
                let declared: Vec<String> = row["declared"]
                    .as_array()
                    .map(|list| list.iter().map(|p| p.as_str().unwrap().to_string()).collect())
                    .unwrap_or_default();
                json!({ "prefixes": uses(&prefixes), "undeclared": uses(&undeclared_prefixes(&prefixes, &declared)) })
            }
        };
        if answer != row["expect"] {
            wrong.push(format!("{}: {answer}", row["id"].as_str().unwrap()));
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}
