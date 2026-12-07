//! HPKE (RFC 9180), base mode, the single suite DHKEM(X25519, HKDF-SHA256) / HKDF-SHA256 / AES-256-GCM,
//! one message per encapsulation, over aws-lc's primitives. No Node twin.

use std::fmt;

use aws_lc_rs::aead::{Aad, Algorithm, LessSafeKey, Nonce, UnboundKey, AES_256_GCM, NONCE_LEN};
use aws_lc_rs::agreement::{agree, PrivateKey, UnparsedPublicKey, X25519};
use aws_lc_rs::hkdf::{KeyType, Prk, Salt, HKDF_SHA256};
use aws_lc_rs::hmac;

pub(crate) const KEY_BYTES: usize = 32;
const SECRET_BYTES: usize = 32;

/// A key, an envelope or a ciphertext that cannot be used. It says nothing of what was sealed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SealingError(pub(crate) &'static str);

impl fmt::Display for SealingError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.0)
    }
}

impl std::error::Error for SealingError {}

const SMALL_ORDER: SealingError = SealingError("the X25519 public key is of small order");
const UNUSABLE: SealingError = SealingError("the key cannot be used");
const UNOPENED: SealingError = SealingError("the ciphertext does not open with this key for what it is said to be");

/// An AEAD of RFC 9180 by AES-GCM; the contract's is [`AES_256_GCM_SUITE`] alone, another is a vector's.
#[derive(Clone, Copy)]
pub(crate) struct Aead {
    id: u16,
    algorithm: &'static Algorithm,
}

pub(crate) const AES_256_GCM_SUITE: Aead = Aead { id: 0x0002, algorithm: &AES_256_GCM };

const VERSION: &[u8] = b"HPKE-v1";
const KEM_SUITE: &[u8] = b"KEM\x00\x20";

struct Length(usize);

impl KeyType for Length {
    fn len(&self) -> usize {
        self.0
    }
}

fn labeled_extract(suite: &[u8], salt: &[u8], label: &[u8], ikm: &[u8]) -> Prk {
    Salt::new(HKDF_SHA256, salt).extract(&[VERSION, suite, label, ikm].concat())
}

/// [`labeled_extract`] where its bytes are wanted.
fn labeled_hash(suite: &[u8], label: &[u8], ikm: &[u8]) -> hmac::Tag {
    // An empty salt is HMAC's key of zeros.
    hmac::sign(&hmac::Key::new(hmac::HMAC_SHA256, &[0; SECRET_BYTES]), &[VERSION, suite, label, ikm].concat())
}

fn labeled_expand<const N: usize>(suite: &[u8], prk: &Prk, label: &[u8], info: &[u8]) -> Result<[u8; N], SealingError> {
    let mut out = [0; N];
    let length = u16::try_from(N).map_err(|_| UNUSABLE)?.to_be_bytes();
    let info = [&length, VERSION, suite, label, info];
    let expanded = prk.expand(&info, Length(N)).and_then(|okm| okm.fill(&mut out));
    expanded.map(|()| out).map_err(|_| UNUSABLE)
}

pub(crate) fn private_key(raw: &[u8]) -> Result<PrivateKey, SealingError> {
    if raw.len() != KEY_BYTES {
        return Err(SealingError("an X25519 private key is 32 bytes"));
    }
    PrivateKey::from_private_key(&X25519, raw).map_err(|_| UNUSABLE)
}

pub(crate) fn public_key(key: &PrivateKey) -> Result<[u8; KEY_BYTES], SealingError> {
    let public = key.compute_public_key().map_err(|_| UNUSABLE)?;
    public.as_ref().try_into().map_err(|_| UNUSABLE)
}

/// The KEM's secret over the shared point, refused when it is the one every public key of small order
/// gives.
fn kem_secret(
    key: &PrivateKey,
    other: &[u8],
    enc: &[u8],
    recipient: &[u8],
) -> Result<[u8; SECRET_BYTES], SealingError> {
    if other.len() != KEY_BYTES {
        return Err(SealingError("an X25519 public key is 32 bytes"));
    }
    agree(key, &UnparsedPublicKey::new(&X25519, other), SMALL_ORDER, |point| {
        if point.iter().fold(0, |seen, byte| seen | byte) == 0 {
            return Err(SMALL_ORDER);
        }
        let prk = labeled_extract(KEM_SUITE, &[], b"eae_prk", point);
        labeled_expand(KEM_SUITE, &prk, b"shared_secret", &[enc, recipient].concat())
    })
}

fn key_schedule(secret: &[u8], info: &[u8], aead: Aead) -> Result<(LessSafeKey, [u8; NONCE_LEN]), SealingError> {
    let (key, base_nonce) = key_and_nonce(secret, info, aead)?;
    let key = UnboundKey::new(aead.algorithm, &key[..aead.algorithm.key_len()]).map_err(|_| UNUSABLE)?;
    Ok((LessSafeKey::new(key), base_nonce))
}

fn key_and_nonce(secret: &[u8], info: &[u8], aead: Aead) -> Result<([u8; KEY_BYTES], [u8; NONCE_LEN]), SealingError> {
    let suite = [b"HPKE\x00\x20\x00\x01", &aead.id.to_be_bytes()[..]].concat();
    let mode_base = [0];
    let context = [
        &mode_base,
        labeled_hash(&suite, b"psk_id_hash", &[]).as_ref(),
        labeled_hash(&suite, b"info_hash", info).as_ref(),
    ]
    .concat();
    let prk = labeled_extract(&suite, secret, b"secret", &[]);
    // The length is part of what is expanded, so a shorter key is no prefix of a longer one.
    let mut key = [0; KEY_BYTES];
    match aead.algorithm.key_len() {
        KEY_BYTES => key = labeled_expand(&suite, &prk, b"key", &context)?,
        16 => key[..16].copy_from_slice(&labeled_expand::<16>(&suite, &prk, b"key", &context)?),
        _ => return Err(UNUSABLE),
    }
    Ok((key, labeled_expand(&suite, &prk, b"base_nonce", &context)?))
}

/// The nonce of a message: the base, with the sequence in its low bits.
fn nonce(base: [u8; NONCE_LEN], sequence: u32) -> Nonce {
    let mut nonce = base;
    for (byte, of) in nonce[NONCE_LEN - 4..].iter_mut().zip(sequence.to_be_bytes()) {
        *byte ^= of;
    }
    Nonce::assume_unique_for_key(nonce)
}

fn encapsulate(
    recipient: &[u8],
    ephemeral: &PrivateKey,
) -> Result<([u8; KEY_BYTES], [u8; SECRET_BYTES]), SealingError> {
    let enc = public_key(ephemeral)?;
    Ok((enc, kem_secret(ephemeral, recipient, &enc, recipient)?))
}

fn decapsulate(enc: &[u8], key: &PrivateKey) -> Result<[u8; SECRET_BYTES], SealingError> {
    kem_secret(key, enc, enc, &public_key(key)?)
}

pub(crate) fn generate() -> Result<PrivateKey, SealingError> {
    PrivateKey::generate(&X25519).map_err(|_| UNUSABLE)
}

/// Whether a public key may be sealed to: 32 bytes, not of small order.
pub(crate) fn check_public_key(raw: &[u8]) -> Result<(), SealingError> {
    encapsulate(raw, &generate()?).map(drop)
}

/// `enc` and the ciphertext of one message.
pub(crate) fn seal(
    recipient: &[u8],
    associated: &[u8],
    mut message: Vec<u8>,
) -> Result<(Vec<u8>, Vec<u8>), SealingError> {
    let (enc, secret) = encapsulate(recipient, &generate()?)?;
    let (key, base_nonce) = key_schedule(&secret, &[], AES_256_GCM_SUITE)?;
    key.seal_in_place_append_tag(nonce(base_nonce, 0), Aad::from(associated), &mut message).map_err(|_| UNUSABLE)?;
    Ok((enc.to_vec(), message))
}

pub(crate) fn open(
    key: &PrivateKey,
    associated: &[u8],
    enc: &[u8],
    mut sealed: Vec<u8>,
) -> Result<Vec<u8>, SealingError> {
    let (key, base_nonce) = key_schedule(&decapsulate(enc, key)?, &[], AES_256_GCM_SUITE)?;
    let opened = key.open_in_place(nonce(base_nonce, 0), Aad::from(associated), &mut sealed).map_err(|_| UNOPENED)?;
    let length = opened.len();
    sealed.truncate(length);
    Ok(sealed)
}

#[cfg(test)]
mod tests {
    use aws_lc_rs::aead::AES_128_GCM;
    use serde_json::Value;
    use sha3::digest::{ExtendableOutput, Update, XofReader};
    use sha3::Shake128;

    use super::*;

    fn unhex(text: &str) -> Vec<u8> {
        (0..text.len()).step_by(2).map(|at| u8::from_str_radix(&text[at..at + 2], 16).unwrap()).collect()
    }

    /// RFC 9180 §7.1.3, which only vectors need.
    fn derived_key(ikm: &[u8]) -> [u8; KEY_BYTES] {
        labeled_expand(KEM_SUITE, &labeled_extract(KEM_SUITE, &[], b"dkp_prk", ikm), b"sk", &[]).unwrap()
    }

    #[test]
    fn rfc_9180() {
        let vectors: Value = serde_json::from_str(include_str!("../conformance/hpke.json")).unwrap();
        let suites = vectors["suites"].as_array().unwrap();
        assert!(!suites.is_empty());
        for suite in suites {
            let of = |row: &Value, name: &str| unhex(row[name].as_str().unwrap_or_else(|| panic!("{name}")));
            let aead = match suite["aead_id"].as_u64() {
                Some(1) => Aead { id: 1, algorithm: &AES_128_GCM },
                _ => AES_256_GCM_SUITE,
            };
            let recipient = private_key(&of(suite, "skRm")).unwrap();
            assert_eq!(public_key(&recipient).unwrap().to_vec(), of(suite, "pkRm"));
            let ephemeral = private_key(&derived_key(&of(suite, "ikmE"))).unwrap();
            let (enc, secret) = encapsulate(&of(suite, "pkRm"), &ephemeral).unwrap();
            assert_eq!(enc.to_vec(), of(suite, "enc"));
            assert_eq!(decapsulate(&enc, &recipient), Ok(secret));
            let info = of(suite, "info");
            let (key, base_nonce) = key_schedule(&secret, &info, aead).unwrap();
            let seal = |sequence, associated: &[u8], message: &[u8]| {
                let mut sealed = message.to_vec();
                key.seal_in_place_append_tag(nonce(base_nonce, sequence), Aad::from(associated), &mut sealed).unwrap();
                sealed
            };
            if let Some(first) = suite.get("first") {
                let (key, base_nonce) = key_and_nonce(&secret, &info, aead).unwrap();
                assert_eq!(secret.to_vec(), of(first, "shared_secret"));
                assert_eq!(key[..aead.algorithm.key_len()].to_vec(), of(first, "key"));
                assert_eq!(base_nonce.to_vec(), of(first, "base_nonce"));
                assert_eq!(seal(0, &of(first, "aad"), &of(first, "pt")), of(first, "ct"));
            }

            // A thousand messages drawn from one stream, and the digest of what they seal to.
            let mut source = Shake128::default().finalize_xof();
            let mut draw = || {
                let mut length = [0];
                source.read(&mut length);
                let mut drawn = vec![0; usize::from(length[0])];
                source.read(&mut drawn);
                drawn
            };
            let mut sink = Shake128::default();
            for sequence in 0..1000 {
                let (associated, message) = (draw(), draw());
                sink.update(&seal(sequence, &associated, &message));
            }
            let mut accumulated = [0; 16];
            sink.finalize_xof().read(&mut accumulated);
            assert_eq!(accumulated.to_vec(), of(suite, "encryptions_accumulated"), "{}", suite["name"]);
        }
    }
}
