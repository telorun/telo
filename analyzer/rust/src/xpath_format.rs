//! The `xpath` Telo format: an XPath 1.0 expression with the core function library and
//! no variables, read by `xpath_reading`. Mirrors `../../nodejs/src/xpath-format.ts` and
//! runs the same conformance set, `sdk/formats/xpath.json`.

use crate::telo_format::{fail, FormatFailure};
use crate::xpath_reading::{read_xpath, XPathReading};

pub(crate) fn check(value: &str) -> Option<FormatFailure> {
    match read_xpath(value) {
        XPathReading::Invalid { reason, offset } => fail(reason, offset),
        XPathReading::Prefixes(_) => None,
    }
}

#[cfg(test)]
mod tests {
    use crate::telo_format::assert_conformance;

    #[test]
    fn agrees_with_the_shared_conformance_set() {
        assert_conformance("xpath", include_str!("../../../sdk/formats/xpath.json"));
    }
}
