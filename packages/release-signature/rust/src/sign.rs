use crate::dsse::DsseEnvelope;

/// The text of an envelope file, `release.dsse.json` or `release-keys.dsse.json`.
pub fn serialize_envelope(envelope: &DsseEnvelope) -> String {
    let text = serde_json::to_string_pretty(envelope).expect("an envelope holds nothing but text");
    format!("{text}\n")
}
