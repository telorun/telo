//! The `time-zone` Telo format: an IANA zone name, asked of `telorun-cel`'s one predicate.
//! Mirrors `../../nodejs/src/time-zone-format.ts` word for word and runs the same
//! conformance set, `sdk/formats/time-zone.json`.

use telorun_cel::{time_zone_name_refusal, TimeZoneNameRefusal, tzdata_release};

use crate::telo_format::{fail, FormatFailure};

/// Why a text is not a time zone, as every refusal of one words it.
pub fn time_zone_refusal_reason(refusal: &TimeZoneNameRefusal) -> String {
    match refusal {
        TimeZoneNameRefusal::Case { suggestion } => {
            format!("zone names are matched in exact case: write {suggestion}")
        }
        TimeZoneNameRefusal::Offset => "a fixed UTC offset is not a time zone: write an IANA zone name in Area/Location form (Europe/Warsaw) or UTC".to_string(),
        TimeZoneNameRefusal::SingleSegment => "an abbreviation or one-segment name is not a time zone: write an IANA zone name in Area/Location form (Europe/Warsaw) or UTC".to_string(),
        TimeZoneNameRefusal::Unknown => format!("IANA tzdata {} has no zone of this name", tzdata_release()),
    }
}

pub fn check(value: &str) -> Option<FormatFailure> {
    let refusal = time_zone_name_refusal(value)?;
    fail(time_zone_refusal_reason(&refusal), 0)
}

#[cfg(test)]
mod tests {
    #[test]
    fn holds_the_entry_s_conformance_set() {
        crate::telo_format::assert_conformance("time-zone", include_str!("../../../sdk/formats/time-zone.json"));
    }

    #[test]
    fn names_the_spelling_of_a_name_in_another_case() {
        assert_eq!(
            super::check("europe/warsaw").map(|failure| failure.reason),
            Some("zone names are matched in exact case: write Europe/Warsaw".to_string())
        );
    }
}
