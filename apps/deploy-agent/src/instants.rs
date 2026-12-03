//! Instants as the wire writes them, and as records keep them: milliseconds since the epoch. No Node twin.

use std::time::{Duration, SystemTime, UNIX_EPOCH};

use time::format_description::well_known::Rfc3339;
use time::macros::format_description;
use time::OffsetDateTime;

pub fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |since| i64::try_from(since.as_millis()).unwrap_or(i64::MAX))
}

pub fn instant(millis: i64) -> String {
    const FORM: &[time::format_description::FormatItem<'_>] =
        format_description!("[year]-[month]-[day]T[hour]:[minute]:[second].[subsecond digits:3]Z");
    let at = OffsetDateTime::from_unix_timestamp_nanos(i128::from(millis) * 1_000_000);
    at.unwrap_or(OffsetDateTime::UNIX_EPOCH).format(FORM).unwrap_or_default()
}

/// Now, as the wire writes it.
pub fn this_instant() -> String {
    instant(now())
}

/// Milliseconds of an RFC 3339 instant; `None` for anything else.
pub fn parse(text: &str) -> Option<i64> {
    let at = OffsetDateTime::parse(text, &Rfc3339).ok()?;
    i64::try_from(at.unix_timestamp_nanos().div_euclid(1_000_000)).ok()
}

/// An instant with nanoseconds, as an engine takes it: `<seconds>.<nanoseconds>` since the epoch.
pub fn epoch_text(text: &str) -> Option<String> {
    let at = OffsetDateTime::parse(text, &Rfc3339).ok()?;
    let nanos = at.unix_timestamp_nanos();
    Some(format!("{}.{:09}", nanos.div_euclid(1_000_000_000), nanos.rem_euclid(1_000_000_000)))
}

/// What is left of `for_` since an instant a record holds; none once it has passed.
pub fn left(since: i64, for_: Duration) -> Option<Duration> {
    let passed = now().saturating_sub(since);
    let of = i64::try_from(for_.as_millis()).unwrap_or(i64::MAX);
    u64::try_from(of.saturating_sub(passed)).ok().filter(|left| *left > 0).map(Duration::from_millis)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn instants_are_read_and_written_as_the_wire_has_them() {
        assert_eq!(instant(parse("2026-12-01T10:00:00.5Z").unwrap()), "2026-12-01T10:00:00.500Z");
        assert_eq!(epoch_text("1970-01-01T00:00:01.000000007Z").unwrap(), "1.000000007");
        assert_eq!((parse("yesterday"), left(0, Duration::from_secs(1))), (None, None));
    }
}
