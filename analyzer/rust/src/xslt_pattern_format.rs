//! The `xslt-pattern` Telo format: an XSLT pattern in the streamable profile, read by
//! `xpath_reading`. Mirrors `../../nodejs/src/xslt-pattern-format.ts` and runs the same
//! conformance set, `sdk/formats/xslt-pattern.json`.

use crate::telo_format::{fail, FormatFailure};
use crate::xpath_reading::{read_xslt_pattern, XPathReading};

pub(crate) fn check(value: &str) -> Option<FormatFailure> {
    match read_xslt_pattern(value) {
        XPathReading::Invalid { reason, offset } => fail(reason, offset),
        XPathReading::Prefixes(_) => None,
    }
}

#[cfg(test)]
mod tests {
    use crate::telo_format::assert_conformance;

    #[test]
    fn agrees_with_the_shared_conformance_set() {
        assert_conformance("xslt-pattern", include_str!("../../../sdk/formats/xslt-pattern.json"));
    }
}
