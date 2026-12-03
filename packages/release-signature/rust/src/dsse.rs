use ed25519_dalek::{Signature, VerifyingKey};
use serde::Serialize;
use serde_json::Value;

use crate::base64url::decode_base64_url;
use crate::errors::{invalid, ReleaseSignatureError};
use crate::keys::{raw_public_key, sha256_hex};
use crate::payloads::quoted;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct DsseSignature {
    pub keyid: String,
    /// Unpadded base64url.
    pub sig: String,
}

/// A DSSE envelope; `payload` is unpadded base64url of the exact signed bytes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DsseEnvelope {
    pub payload_type: String,
    pub payload: String,
    pub signatures: Vec<DsseSignature>,
}

/// DSSE v1 pre-authentication encoding: `DSSEv1 <len(type)> <type> <len(body)> <body>`.
pub fn pae(payload_type: &str, payload: &[u8]) -> Vec<u8> {
    let mut out = format!("DSSEv1 {} {payload_type} {} ", payload_type.len(), payload.len()).into_bytes();
    out.extend_from_slice(payload);
    out
}

/// An envelope file's text or bytes, the JSON already parsed, or an envelope.
#[derive(Debug, Clone, Copy)]
pub enum EnvelopeInput<'a> {
    Text(&'a str),
    Bytes(&'a [u8]),
    Json(&'a Value),
    Envelope(&'a DsseEnvelope),
}

pub(crate) fn envelope_of(input: EnvelopeInput<'_>, what: &str) -> Result<DsseEnvelope, ReleaseSignatureError> {
    let text = match input {
        EnvelopeInput::Envelope(envelope) => return Ok(envelope.clone()),
        EnvelopeInput::Json(value) => return parse_envelope(value),
        EnvelopeInput::Text(text) => Some(text),
        EnvelopeInput::Bytes(bytes) => decode_text(bytes),
    };
    let value = text.and_then(|text| serde_json::from_str(text).ok());
    parse_envelope(&value.ok_or_else(|| invalid(format!("{what} is not JSON.")))?)
}

/// UTF-8, less the byte order mark a file may start with.
fn decode_text(bytes: &[u8]) -> Option<&str> {
    std::str::from_utf8(bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes)).ok()
}

/// The payload as JSON, held to `payload_type`.
pub(crate) fn payload_json(
    envelope: &DsseEnvelope,
    payload_type: &str,
    what: &str,
) -> Result<Value, ReleaseSignatureError> {
    if envelope.payload_type != payload_type {
        let given = quoted(&envelope.payload_type);
        return Err(invalid(format!("{what} has payload type {given}, not {payload_type}.")));
    }
    let payload = envelope_payload(envelope)?;
    decode_text(&payload)
        .and_then(|text| serde_json::from_str(text).ok())
        .ok_or_else(|| invalid(format!("{what}'s payload is not JSON.")))
}

/// `sha256:<hex>` over the exact payload bytes: how a closed key lists a release.
pub fn payload_digest(envelope: &DsseEnvelope) -> Result<String, ReleaseSignatureError> {
    Ok(format!("sha256:{}", sha256_hex(&envelope_payload(envelope)?)))
}

/// The envelope's shape, checked, and nothing else about it.
pub fn parse_envelope(value: &Value) -> Result<DsseEnvelope, ReleaseSignatureError> {
    let object = value.as_object().ok_or_else(|| invalid("An envelope is not an object."))?;
    let text = |name: &str| object.get(name).and_then(Value::as_str).map(str::to_owned);
    let (Some(payload_type), Some(payload)) = (text("payloadType"), text("payload")) else {
        return Err(invalid("An envelope lacks its payloadType or payload."));
    };
    let Some(signatures) = object.get("signatures").and_then(Value::as_array) else {
        return Err(invalid("An envelope lacks its signatures."));
    };
    let signature = |raw: &Value| match (raw["keyid"].as_str(), raw["sig"].as_str()) {
        (Some(keyid), Some(sig)) => Ok(DsseSignature { keyid: keyid.to_owned(), sig: sig.to_owned() }),
        _ => Err(invalid("A signature lacks its keyid or sig.")),
    };
    let signatures = signatures.iter().map(signature).collect::<Result<_, _>>()?;
    Ok(DsseEnvelope { payload_type, payload, signatures })
}

pub(crate) fn envelope_payload(envelope: &DsseEnvelope) -> Result<Vec<u8>, ReleaseSignatureError> {
    decode_base64_url(&envelope.payload, "An envelope's payload")
}

/// The `keyid` of the first signature by one of `keys` (`keyid`, public key) that verifies over the PAE
/// of the payload type and payload. Signatures of unknown keys are skipped; one valid suffices.
pub fn verified_by<'a>(
    envelope: &DsseEnvelope,
    keys: impl Fn(&str) -> Option<&'a str>,
) -> Result<Option<String>, ReleaseSignatureError> {
    let message = pae(&envelope.payload_type, &envelope_payload(envelope)?);
    for signature in &envelope.signatures {
        let Some(public_key) = keys(&signature.keyid) else { continue };
        let Ok(sig) = decode_base64_url(&signature.sig, "A signature") else { continue };
        let Ok(sig) = Signature::from_slice(&sig) else { continue };
        let Ok(key) = VerifyingKey::from_bytes(&raw_public_key(public_key)?) else { continue };
        if key.verify_strict(&message, &sig).is_ok() {
            return Ok(Some(signature.keyid.clone()));
        }
    }
    Ok(None)
}
