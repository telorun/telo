//! Instants as the store keeps them, milliseconds since the epoch, and as the protocol writes them. No
//! Node twin.

use std::time::{SystemTime, UNIX_EPOCH};

use time::format_description::well_known::Rfc3339;
use time::macros::format_description;
use time::OffsetDateTime;

pub fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |since| i64::try_from(since.as_millis()).unwrap_or(i64::MAX))
}

fn of(millis: i64) -> OffsetDateTime {
    OffsetDateTime::from_unix_timestamp_nanos(i128::from(millis) * 1_000_000).unwrap_or(OffsetDateTime::UNIX_EPOCH)
}

pub fn instant(millis: i64) -> String {
    const FORM: &[time::format_description::FormatItem<'_>] =
        format_description!("[year]-[month]-[day]T[hour]:[minute]:[second].[subsecond digits:3]Z");
    of(millis).format(FORM).unwrap_or_default()
}

pub fn instant_or_null(millis: Option<i64>) -> Option<String> {
    millis.map(instant)
}

pub fn date(millis: i64) -> String {
    const FORM: &[time::format_description::FormatItem<'_>] = format_description!("[year]-[month]-[day]");
    of(millis).format(FORM).unwrap_or_default()
}

/// `20251130T101500Z`, as request signatures write it.
pub fn basic(millis: i64) -> String {
    const FORM: &[time::format_description::FormatItem<'_>] =
        format_description!("[year][month][day]T[hour][minute][second]Z");
    of(millis).format(FORM).unwrap_or_default()
}

/// Milliseconds of an RFC 3339 instant; `None` for anything else.
pub fn parse(text: &str) -> Option<i64> {
    let at = OffsetDateTime::parse(text, &Rfc3339).ok()?;
    i64::try_from(at.unix_timestamp_nanos().div_euclid(1_000_000)).ok()
}
