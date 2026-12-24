//! The registry of Telo validating formats, binding each format name of
//! `sdk/formats/*.json` to its checker. Mirrors `../../nodejs/src/telo-format.ts`: the
//! JSON Schema validator (`schema_validation`) checks every one, and the readers of a
//! `sources:` entry's identity ask the same checkers.

use std::sync::OnceLock;

use serde_json::Value;

use crate::{
    cpe_format, css_selector_format, language_tag_format, message_pattern_format, package_url_format, path_template_format,
    re2_pattern_format, time_zone_format, vcs_revision_format, vcs_url_format, xpath_format, xslt_pattern_format,
};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FormatFailure {
    pub reason: String,
    /// Zero-based character offset into the value where the checker stopped.
    pub offset: usize,
}

pub(crate) fn text(chars: &[char]) -> String {
    chars.iter().collect()
}

pub(crate) fn fail(reason: impl Into<String>, offset: usize) -> Option<FormatFailure> {
    Some(FormatFailure { reason: reason.into(), offset })
}

/// The sentence a refusal prints, after the value's path, as Node's
/// `describeTeloFormatFailure` words it.
pub fn describe_failure(name: &str, value: &str, failure: &FormatFailure) -> String {
    format!(
        "must be a {name}: {} at offset {} of {}",
        failure.reason,
        failure.offset,
        serde_json::to_string(value).unwrap_or_default()
    )
}

/// Every Telo format, lexically by name — the vocabulary `sdk/formats/` declares.
pub const TELO_FORMATS: [&str; 12] = [
    "cpe",
    "css-selector",
    "language-tag",
    "message-pattern",
    "package-url",
    "path-template",
    "re2-pattern",
    "time-zone",
    "vcs-revision",
    "vcs-url",
    "xpath",
    "xslt-pattern",
];

const ENTRY_FILES: [(&str, &str); 12] = [
    ("cpe", include_str!("../../../sdk/formats/cpe.json")),
    ("css-selector", include_str!("../../../sdk/formats/css-selector.json")),
    ("language-tag", include_str!("../../../sdk/formats/language-tag.json")),
    ("message-pattern", include_str!("../../../sdk/formats/message-pattern.json")),
    ("package-url", include_str!("../../../sdk/formats/package-url.json")),
    ("path-template", include_str!("../../../sdk/formats/path-template.json")),
    ("re2-pattern", include_str!("../../../sdk/formats/re2-pattern.json")),
    ("time-zone", include_str!("../../../sdk/formats/time-zone.json")),
    ("vcs-revision", include_str!("../../../sdk/formats/vcs-revision.json")),
    ("vcs-url", include_str!("../../../sdk/formats/vcs-url.json")),
    ("xpath", include_str!("../../../sdk/formats/xpath.json")),
    ("xslt-pattern", include_str!("../../../sdk/formats/xslt-pattern.json")),
];

/// A Telo format as its entry declares it: its name, and a value of its grammar standing in
/// for one only known at runtime.
#[derive(Debug)]
pub struct TeloFormatEntry {
    pub name: &'static str,
    pub stand_in: String,
}

fn entries() -> &'static [TeloFormatEntry] {
    static ENTRIES: OnceLock<Vec<TeloFormatEntry>> = OnceLock::new();
    ENTRIES.get_or_init(|| {
        ENTRY_FILES
            .iter()
            .map(|(name, text)| {
                let entry: Value = serde_json::from_str(text).unwrap_or_else(|_| panic!("sdk/formats/{name}.json: an entry is JSON"));
                let stand_in = entry["standIn"].as_str().unwrap_or_else(|| panic!("sdk/formats/{name}.json: 'standIn' is text"));
                TeloFormatEntry { name, stand_in: stand_in.to_string() }
            })
            .collect()
    })
}

/// The Telo format named `name`, or `None` for any other `format:` — a JSON Schema one such
/// as `email` included.
pub fn telo_format_named(name: &str) -> Option<&'static TeloFormatEntry> {
    entries().iter().find(|entry| entry.name == name)
}

/// Whether `name` is a Telo format.
pub fn is_telo_format(name: &str) -> bool {
    TELO_FORMATS.contains(&name)
}

/// Why `value` is not in the grammar of the Telo format `name`, or `None` when it is
/// (or when `name` is not a Telo format).
pub fn format_failure(name: &str, value: &str) -> Option<FormatFailure> {
    match name {
        "cpe" => cpe_format::check(value),
        "css-selector" => css_selector_format::check(value),
        "language-tag" => language_tag_format::check(value),
        "message-pattern" => message_pattern_format::check(value),
        "package-url" => package_url_format::check(value),
        "path-template" => path_template_format::check(value),
        "re2-pattern" => re2_pattern_format::check(value),
        "time-zone" => time_zone_format::check(value),
        "vcs-revision" => vcs_revision_format::check(value),
        "vcs-url" => vcs_url_format::check(value),
        "xpath" => xpath_format::check(value),
        "xslt-pattern" => xslt_pattern_format::check(value),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn checks_every_format_the_vocabulary_declares() {
        let directory = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../sdk/formats");
        let mut declared: Vec<String> = std::fs::read_dir(directory)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .filter_map(|name| name.strip_suffix(".json").map(str::to_string))
            .collect();
        declared.sort();
        assert_eq!(declared, super::TELO_FORMATS);
        assert_eq!(super::entries().iter().map(|entry| entry.name).collect::<Vec<_>>(), super::TELO_FORMATS);
    }
}

#[cfg(test)]
pub(crate) fn assert_conformance(name: &str, text: &str) {
    let entry: serde_json::Value = serde_json::from_str(text).unwrap();
    let list = |key: &str| -> Vec<String> {
        entry["conformance"][key]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap().to_string())
            .collect()
    };
    let accepted: Vec<String> =
        list("valid").into_iter().filter(|v| format_failure(name, v).is_some()).collect();
    let refused: Vec<String> =
        list("invalid").into_iter().filter(|v| format_failure(name, v).is_none()).collect();
    assert_eq!((accepted, refused), (vec![], vec![]));
    let stand_in = entry["standIn"].as_str().unwrap();
    assert_eq!(format_failure(name, stand_in), None);
}
