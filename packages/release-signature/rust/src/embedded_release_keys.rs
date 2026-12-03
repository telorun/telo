use std::sync::LazyLock;

use crate::dsse::{envelope_of, DsseEnvelope, EnvelopeInput};

static EMBEDDED: LazyLock<DsseEnvelope> = LazyLock::new(|| {
    envelope_of(EnvelopeInput::Text(include_str!("../../release-keys.dsse.json")), "release-keys.dsse.json")
        .expect("release-keys.dsse.json is an envelope, which a test of this crate holds it to")
});

/// The release keys set this build was cut with.
pub fn embedded_release_keys() -> &'static DsseEnvelope {
    &EMBEDDED
}
