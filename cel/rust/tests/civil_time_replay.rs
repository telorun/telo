//! Runs the civil-time vectors, `templating/cel-conformance/civil-time.json` —
//! `civil-time-replay.test.ts`: the instant `instant_of_civil_time` answers for a wall clock
//! in a zone.

use std::path::Path;

use telorun_cel::{instant_of_civil_time, iso_text_in, CivilTime};

/// Pinned, so that a deleted row fails the run.
const CIVIL_TIME_ROWS: usize = 19;

#[test]
fn every_civil_time_row_answers_its_instant() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../templating/cel-conformance/civil-time.json");
    let file: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    let rows = file["rows"].as_array().unwrap();
    assert_eq!(rows.len(), CIVIL_TIME_ROWS);
    for row in rows {
        let text = |value: &serde_json::Value| value.as_str().unwrap().to_owned();
        let id = text(&row["id"]);
        let fields: Vec<i64> = text(&row["wall"]).split(['-', 'T', ':']).map(|field| field.parse().unwrap()).collect();
        let [year, month, day, hour, minute, second] = fields[..] else { panic!("{id}: not a wall clock") };
        let wall = CivilTime { year, month, day, hour, minute, second };
        let instant = instant_of_civil_time(&wall, &text(&row["zone"])).unwrap();
        assert_eq!(iso_text_in(instant, "UTC").unwrap(), text(&row["expect"]["instant"]).replace('Z', ".000Z"), "{id}");
    }
}
