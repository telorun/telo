//! What `time_zone_name_refusal` answers — the table `cel/nodejs/tests/time-zone-name.test.ts`
//! holds Node's `timeZoneNameRefusal` to, case for case.

use telorun_cel::{time_zone_name_refusal, TimeZoneNameRefusal};
use TimeZoneNameRefusal::{Case, Offset, SingleSegment, Unknown};

const ADMITTED: &[&str] = &[
    "UTC",
    "Etc/UTC",
    "Etc/GMT+5",
    "Etc/GMT-14",
    "Asia/Calcutta",
    "US/Pacific",
    "Europe/Warsaw",
    "America/Argentina/Buenos_Aires",
    "America/Argentina/ComodRivadavia",
];

#[test]
fn admits_a_listed_name_spelled_as_listed() {
    for name in ADMITTED {
        assert_eq!(time_zone_name_refusal(name), None, "{name}");
    }
}

#[test]
fn refuses_every_other_text_with_its_reason() {
    let long = "x".repeat(65);
    let refused: &[(&str, TimeZoneNameRefusal)] = &[
        ("CET", SingleSegment),
        ("cet", SingleSegment),
        ("GMT", SingleSegment),
        ("EST", SingleSegment),
        ("EST5EDT", SingleSegment),
        ("Japan", SingleSegment),
        ("Factory", SingleSegment),
        ("Zulu", SingleSegment),
        ("Z", SingleSegment),
        ("", SingleSegment),
        (" UTC", SingleSegment),
        ("+", SingleSegment),
        (&long, SingleSegment),
        ("+02:00", Offset),
        ("-05", Offset),
        ("+0530", Offset),
        ("-23:59", Offset),
        ("europe/warsaw", Case { suggestion: "Europe/Warsaw" }),
        ("EUROPE/WARSAW", Case { suggestion: "Europe/Warsaw" }),
        ("utc", Case { suggestion: "UTC" }),
        ("etc/gmt+5", Case { suggestion: "Etc/GMT+5" }),
        ("us/pacific", Case { suggestion: "US/Pacific" }),
        ("Europe/Nowhere", Unknown),
        ("Mars/Olympus", Unknown),
        ("Etc/GMT+15", Unknown),
        ("US/Pacific-New", Unknown),
        ("Europe/Warsaw ", Unknown),
        ("/UTC", Unknown),
        ("+ab/cd", Unknown),
        ("Europe/W\u{0430}rsaw", Unknown),
    ];
    for &(text, reason) in refused {
        assert_eq!(time_zone_name_refusal(text), Some(reason), "{text:?}");
    }
    let written: Vec<&str> = [Offset, SingleSegment, Unknown, Case { suggestion: "UTC" }].iter().map(|reason| reason.as_str()).collect();
    assert_eq!(written, ["offset", "single-segment", "unknown", "case"]);
}
