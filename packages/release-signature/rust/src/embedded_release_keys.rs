use std::sync::LazyLock;

use crate::dsse::{envelope_of, DsseEnvelope, EnvelopeInput};

#[cfg(not(feature = "test-roots"))]
const FILE: (&str, &str) = (include_str!("../../release-keys.dsse.json"), "release-keys.dsse.json");
#[cfg(feature = "test-roots")]
const FILE: (&str, &str) = (include_str!("../../test-release-keys.dsse.json"), "test-release-keys.dsse.json");

static EMBEDDED: LazyLock<DsseEnvelope> = LazyLock::new(|| {
    envelope_of(EnvelopeInput::Text(FILE.0), FILE.1)
        .expect("the embedded keys file is an envelope, which a test of this crate holds it to")
});

/// The release keys set this build was cut with; the test one under the `test-roots` feature.
pub fn embedded_release_keys() -> &'static DsseEnvelope {
    &EMBEDDED
}
