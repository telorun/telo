//! `analyzer/eval-mode-conformance/`: every `modes` row through the one reader of when the value at a
//! place is evaluated.

use std::path::Path;

use serde_json::{Map, Value};
use telo_analyzer::eval_paths::{cel_eval_mode_at, CelEvalSites, DelegatedSite};

fn texts(sites: &Value, field: &str) -> Vec<String> {
    let paths = sites.get(field).and_then(Value::as_array).into_iter().flatten();
    paths.map(|path| path.as_str().expect("a path is text").to_string()).collect()
}

fn sites_of(row: &Value) -> CelEvalSites {
    let sites = &row["sites"];
    let text = |site: &Value, field: &str| site[field].as_str().expect("text").to_string();
    CelEvalSites {
        compile: texts(sites, "compile"),
        runtime: texts(sites, "runtime"),
        regions: texts(sites, "regions"),
        accessor: texts(sites, "accessor"),
        delegated: sites
            .get("delegated")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .map(|site| DelegatedSite { path: text(site, "path"), environment: text(site, "environment") })
            .collect(),
        ..Default::default()
    }
}

#[test]
fn every_place_is_evaluated_when_its_row_says() {
    let vectors = Path::new(env!("CARGO_MANIFEST_DIR")).join("../eval-mode-conformance/vectors.json");
    let vectors: Value = serde_json::from_str(&std::fs::read_to_string(vectors).expect("the vectors")).expect("the vectors are JSON");
    let rows = vectors["modes"].as_array().expect("the modes rows");
    assert!(!rows.is_empty());
    for row in rows {
        let sites = sites_of(row);
        let places = row["places"].as_object().expect("a row's places");
        let answered: Map<String, Value> =
            places.keys().map(|place| (place.clone(), cel_eval_mode_at(&sites, place).map_or(Value::Null, |mode| mode.as_str().into()))).collect();
        assert_eq!(&answered, places, "{}", row["id"]);
    }
}
