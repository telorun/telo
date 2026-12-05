//! `analyzer/application-contract-conformance/`: every row read by this crate's
//! `read_application_contract` — the twin of
//! `analyzer/nodejs/tests/application-contract-conformance.test.ts`.

use std::path::Path;

use serde_json::Value;
use telo_analyzer::application_contract::{read_application_contract, ContractRequirements};

#[test]
fn every_row_reads_as_node_reads_it() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../application-contract-conformance/vectors.json");
    let vectors: Value = serde_json::from_str(&std::fs::read_to_string(&path).expect("vectors read")).expect("vectors parse");
    let rows = vectors["rows"].as_array().expect("rows");
    assert!(!rows.is_empty());
    for row in rows {
        let name = row["name"].as_str().expect("name");
        let requirements: ContractRequirements =
            serde_json::from_value(row["requirements"].clone()).unwrap_or_else(|err| panic!("{name}: {err}"));
        let contract = read_application_contract(&row["document"], &requirements);
        let actual = serde_json::to_value(&contract).expect("contract serializes");
        assert_eq!(actual, row["contract"], "{name}");
    }
}
