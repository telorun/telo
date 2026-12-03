//! The one `Range` a transfer honours. No Node twin.

use crate::blobs::ByteRange;

/// The one range a header names within `size` bytes; `None` when all are answered instead.
pub fn range_of(header: &str, size: u64) -> Option<ByteRange> {
    let (from, to) = header.trim().strip_prefix("bytes=")?.split_once('-')?;
    let number = |text: &str| {
        let digits = !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit());
        digits.then(|| text.parse::<u64>().unwrap_or(u64::MAX))
    };
    let last = size.checked_sub(1)?;
    let (start, end) = match (from, to) {
        ("", suffix) => (size.saturating_sub(number(suffix)?), last),
        (from, "") => (number(from)?, last),
        (from, to) => (number(from)?, number(to)?.min(last)),
    };
    (start <= end).then_some(ByteRange { start, end })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_range_is_honoured() {
        let of = |header| range_of(header, 100).map(|range| (range.start, range.end));
        assert_eq!(of("bytes=10-19"), Some((10, 19)));
        assert_eq!(of("bytes=90-"), Some((90, 99)));
        assert_eq!(of("bytes=-10"), Some((90, 99)));
        assert_eq!(of("bytes=-1000"), Some((0, 99)));
        assert_eq!(of("bytes=50-1000"), Some((50, 99)));
        for header in ["bytes=100-", "bytes=20-10", "bytes=0-1,3-4", "items=0-1", "bytes=-", "bytes=-0"] {
            assert_eq!(of(header), None, "{header}");
        }
    }
}
