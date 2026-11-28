//! Whether a text names a time zone — `time-zone-name.ts`.
//!
//! A time zone is a name of IANA tzdata 2026c, the release the bundled database is
//! (`zone_database.rs`): every `Zone` and `Link` name that is `UTC` or holds a `/`, backward
//! links included, matched byte for byte. The names are data, Node's own file
//! `cel/nodejs/src/signatures/time-zone-names.json`, read here in place at build time and
//! parsed once per process; a file this engine cannot read is a defect of the engine and
//! panics.
//!
//! Node items with no twin: none.

use std::collections::{HashMap, HashSet};
use std::sync::LazyLock;

use crate::json_text_scan::read_json_text;
use crate::json_value::JsonValue;

const NAMES_TEXT: &str = include_str!("../../nodejs/src/signatures/time-zone-names.json");

/// Why a text is not a time zone, from a closed set.
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub enum TimeZoneNameRefusal {
    /// A sign followed by a digit: a fixed offset.
    Offset,
    /// No `/`: an abbreviation or a single-segment link.
    SingleSegment,
    /// Anything else no listed name matches.
    Unknown,
    /// A listed name in another letter case, carrying its own spelling.
    Case { suggestion: &'static str },
}

impl TimeZoneNameRefusal {
    /// The reason as Node writes it.
    pub fn as_str(&self) -> &'static str {
        match self {
            TimeZoneNameRefusal::Offset => "offset",
            TimeZoneNameRefusal::SingleSegment => "single-segment",
            TimeZoneNameRefusal::Unknown => "unknown",
            TimeZoneNameRefusal::Case { .. } => "case",
        }
    }
}

struct Names {
    /// The tzdata release the names are of.
    release: String,
    listed: HashSet<String>,
    by_lower_case: HashMap<String, String>,
    /// The longest name's length, past which no text can match one in any case.
    longest: usize,
}

static NAMES: LazyLock<Names> = LazyLock::new(|| {
    let data = read_json_text(NAMES_TEXT).unwrap_or_else(|_| panic!("the time zone names are not JSON"));
    let JsonValue::Object(fields) = &*data else { panic!("the time zone names are not an object") };
    let Some(JsonValue::Array(items)) = fields.get("names").map(|value| &**value) else {
        panic!("the time zone names have no names")
    };
    let Some(JsonValue::String(release)) = fields.get("tzdata").map(|value| &**value) else {
        panic!("the time zone names have no tzdata release")
    };
    let names: Vec<String> = items
        .iter()
        .map(|item| match &**item {
            JsonValue::String(name) => name.clone(),
            other => panic!("a time zone name is not a string: {other:?}"),
        })
        .collect();
    Names {
        release: release.clone(),
        longest: names.iter().map(String::len).max().unwrap_or(0),
        by_lower_case: names.iter().map(|name| (name.to_ascii_lowercase(), name.clone())).collect(),
        listed: names.into_iter().collect(),
    }
});

/// The tzdata release the names are of (`2026c`), read from the data.
pub fn tzdata_release() -> &'static str {
    let names: &'static Names = &NAMES;
    names.release.as_str()
}

/// Nothing for a time zone, else why the text is not one.
pub fn time_zone_name_refusal(text: &str) -> Option<TimeZoneNameRefusal> {
    let names: &'static Names = &NAMES;
    if names.listed.contains(text) {
        return None;
    }
    if text.len() <= names.longest {
        if let Some(suggestion) = names.by_lower_case.get(&text.to_ascii_lowercase()) {
            return Some(TimeZoneNameRefusal::Case { suggestion: suggestion.as_str() });
        }
    }
    let bytes = text.as_bytes();
    if matches!(bytes.first(), Some(b'+' | b'-')) && bytes.get(1).is_some_and(u8::is_ascii_digit) {
        return Some(TimeZoneNameRefusal::Offset);
    }
    if !text.contains('/') {
        return Some(TimeZoneNameRefusal::SingleSegment);
    }
    Some(TimeZoneNameRefusal::Unknown)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The names are the bundled database's release, and exactly its names the rule keeps:
    /// moving `jiff-tzdb` without regenerating the file turns this red.
    #[test]
    fn the_names_are_the_bundled_database_s_under_the_rule() {
        let data = read_json_text(NAMES_TEXT).expect("JSON");
        let JsonValue::Object(fields) = &*data else { panic!("an object") };
        let Some(JsonValue::String(release)) = fields.get("tzdata").map(|value| &**value) else { panic!("a release") };
        assert_eq!(jiff_tzdb::VERSION, Some(release.as_str()));
        for name in &NAMES.listed {
            assert_eq!(jiff_tzdb::get(name).map(|(canonical, _)| canonical), Some(name.as_str()), "{name}");
        }
        let kept: HashSet<String> =
            jiff_tzdb::available().filter(|name| *name == "UTC" || name.contains('/')).map(str::to_owned).collect();
        assert_eq!(kept, NAMES.listed);
        assert_eq!(NAMES.listed.len(), 554);
    }
}
