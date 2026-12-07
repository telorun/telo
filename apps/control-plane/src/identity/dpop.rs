//! DPoP proofs (RFC 9449): the key a token is bound to, and the nonces that bound a proof's replay. No Node twin.

use aws_lc_rs::digest::{digest, SHA256};
use aws_lc_rs::hmac;
use aws_lc_rs::signature::{UnparsedPublicKey, ECDSA_P256_SHA256_FIXED};
use serde_json::{json, Map, Value};
use telorun_deploy_protocol::{decode_base64url, encode_base64url};
use url::Url;

use crate::bounds::{DPOP_NONCE_WINDOW, DPOP_PROOF_SKEW, SECOND};
use crate::error::{Failure, StartRefusal};
use crate::random::random;
use crate::store::{host_state, Store, Tx};
use crate::{in_read, in_write};

/// The one algorithm a proof is signed with.
pub const ALGORITHM: &str = "ES256";
const PROOF_BYTES: usize = 8 * 1024;
const NONCE_KEY: &str = "dpop_nonce_key";

/// A proof that does not hold. The message says which check failed and quotes nothing of the proof.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ProofRefusal {
    Invalid(String),
    /// It carries no nonce, or one that does not hold now.
    NonceRequired,
}

fn invalid<T>(why: &str) -> Result<T, ProofRefusal> {
    Err(ProofRefusal::Invalid(why.to_owned()))
}

/// What a proof must say of the request it comes with.
pub struct Expected<'a> {
    pub method: &'a str,
    /// The request's URL, without query or fragment.
    pub url: &'a str,
    /// The access token the proof is sent with, which its `ath` hashes; none at the token endpoint.
    pub access_token: Option<&'a str>,
    pub now: i64,
}

/// Holds a proof to its request; the thumbprint (RFC 7638) of the key it is made with.
pub fn verify_proof(proof: &str, expected: &Expected<'_>, nonces: &Nonces) -> Result<String, ProofRefusal> {
    if proof.len() > PROOF_BYTES {
        return invalid("the DPoP proof is too long");
    }
    let mut parts = proof.split('.');
    let (Some(header), Some(claims), Some(signature), None) = (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return invalid("the DPoP proof is not a JWT");
    };
    let object = |part: &str| match decode_base64url(part).map(|bytes| serde_json::from_slice(&bytes)) {
        Some(Ok(Value::Object(members))) => Ok(members),
        _ => invalid("the DPoP proof is not a JWT"),
    };
    let (header_members, claims_members) = (object(header)?, object(claims)?);
    let text = |members: &Map<String, Value>, name: &str| members.get(name).and_then(Value::as_str).map(str::to_owned);
    if text(&header_members, "typ").as_deref() != Some("dpop+jwt") {
        return invalid("the DPoP proof's 'typ' is not dpop+jwt");
    }
    if text(&header_members, "alg").as_deref() != Some(ALGORITHM) || header_members.contains_key("crit") {
        return invalid("the DPoP proof is not signed with ES256");
    }
    let jwk =
        header_members.get("jwk").ok_or_else(|| ProofRefusal::Invalid("the DPoP proof names no key".to_owned()))?;
    let (point, thumbprint) = public_key(jwk)
        .ok_or_else(|| ProofRefusal::Invalid("the DPoP proof's key is not a public P-256 key".to_owned()))?;
    let signature =
        decode_base64url(signature).ok_or_else(|| ProofRefusal::Invalid("the DPoP proof is not a JWT".to_owned()))?;
    let signed = &proof[..header.len() + 1 + claims.len()];
    if UnparsedPublicKey::new(&ECDSA_P256_SHA256_FIXED, &point).verify(signed.as_bytes(), &signature).is_err() {
        return invalid("the DPoP proof's signature does not hold");
    }
    if text(&claims_members, "htm").as_deref() != Some(expected.method) {
        return invalid("the DPoP proof is for another method");
    }
    let htu = text(&claims_members, "htu")
        .ok_or_else(|| ProofRefusal::Invalid("the DPoP proof names no 'htu'".to_owned()))?;
    if !same_target(&htu, expected.url) {
        return invalid("the DPoP proof is for another URL");
    }
    let issued = claims_members.get("iat").and_then(Value::as_f64).filter(|seconds| seconds.is_finite());
    let Some(issued) = issued.map(|seconds| (seconds * SECOND as f64) as i64) else {
        return invalid("the DPoP proof carries no 'iat'");
    };
    if (issued - expected.now).abs() > DPOP_PROOF_SKEW {
        return invalid("the DPoP proof was not made now");
    }
    if !text(&claims_members, "jti").is_some_and(|jti| (1..=256).contains(&jti.len())) {
        return invalid("the DPoP proof carries no 'jti'");
    }
    if let Some(token) = expected.access_token {
        if text(&claims_members, "ath").as_deref() != Some(&token_hash(token)) {
            return invalid("the DPoP proof is not made for the access token it comes with");
        }
    }
    match text(&claims_members, "nonce") {
        Some(nonce) if nonces.holds(&nonce, expected.now) => Ok(thumbprint),
        _ => Err(ProofRefusal::NonceRequired),
    }
}

/// `ath`: the access token's SHA-256, unpadded base64url.
pub fn token_hash(token: &str) -> String {
    encode_base64url(digest(&SHA256, token.as_bytes()).as_ref())
}

/// The uncompressed point and the RFC 7638 thumbprint of a public P-256 key; `None` for anything else.
fn public_key(jwk: &Value) -> Option<(Vec<u8>, String)> {
    let members = jwk.as_object()?;
    if members.contains_key("d") {
        return None;
    }
    let text = |name: &str| members.get(name).and_then(Value::as_str);
    if text("kty")? != "EC" || text("crv")? != "P-256" {
        return None;
    }
    let (x, y) = (text("x")?, text("y")?);
    let (x_bytes, y_bytes) = (decode_base64url(x)?, decode_base64url(y)?);
    if x_bytes.len() != 32 || y_bytes.len() != 32 {
        return None;
    }
    let mut point = vec![0x04];
    point.extend(x_bytes);
    point.extend(y_bytes);
    // The required members, in lexicographic order, with no white space.
    let canonical = json!({ "crv": "P-256", "kty": "EC", "x": x, "y": y }).to_string();
    Some((point, encode_base64url(digest(&SHA256, canonical.as_bytes()).as_ref())))
}

/// Whether `htu` names `url`, its query and fragment left out, scheme and host compared without regard to case.
fn same_target(htu: &str, url: &str) -> bool {
    let (Ok(mut htu), Ok(url)) = (Url::parse(htu), Url::parse(url)) else { return false };
    htu.set_query(None);
    htu.set_fragment(None);
    htu.scheme() == url.scheme()
        && htu.host_str() == url.host_str()
        && htu.port_or_known_default() == url.port_or_known_default()
        && htu.path() == url.path()
}

/// The nonces a proof must carry: one per window, derived from a key the store holds, so that any replica tells
/// one and none writes to judge it.
pub struct Nonces(hmac::Key);

impl Nonces {
    pub fn current(&self, now: i64) -> String {
        self.of(now.div_euclid(DPOP_NONCE_WINDOW))
    }

    /// The window `now` is in; the nonce a tunnel is sent changes when it does.
    pub fn window(now: i64) -> i64 {
        now.div_euclid(DPOP_NONCE_WINDOW)
    }

    /// The window's nonce and the one before.
    pub fn holds(&self, nonce: &str, now: i64) -> bool {
        let window = now.div_euclid(DPOP_NONCE_WINDOW);
        [window, window - 1].into_iter().any(|window| self.of(window) == nonce)
    }

    fn of(&self, window: i64) -> String {
        encode_base64url(hmac::sign(&self.0, &window.to_be_bytes()).as_ref())
    }

    #[cfg(test)]
    pub fn of_key(key: &[u8]) -> Self {
        Self(hmac::Key::new(hmac::HMAC_SHA256, key))
    }
}

/// The nonces' key, made where the store holds none; of several replicas starting at once, one makes it.
pub async fn ensure_nonces(store: &Store) -> Result<Nonces, StartRefusal> {
    let held: Option<String> = in_read!(store, tx => host_state::read(&tx, NONCE_KEY).await)?;
    let text = match held {
        Some(text) => text,
        None => {
            let made = encode_base64url(&random::<32>()?);
            in_write!(store, tx => kept_key(&tx, &made).await)?
        }
    };
    let key = decode_base64url(&text).ok_or_else(|| StartRefusal::other("the store's DPoP nonce key does not read"))?;
    Ok(Nonces(hmac::Key::new(hmac::HMAC_SHA256, &key)))
}

async fn kept_key(tx: &Tx<'_>, made: &str) -> Result<String, Failure> {
    if let Some(text) = host_state::read::<String>(tx, NONCE_KEY).await? {
        return Ok(text);
    }
    host_state::write(tx, NONCE_KEY, &made).await?;
    Ok(made.to_owned())
}

#[cfg(test)]
pub mod tests {
    use aws_lc_rs::rand::SystemRandom;
    use aws_lc_rs::signature::{EcdsaKeyPair, KeyPair, ECDSA_P256_SHA256_FIXED_SIGNING};

    use super::*;

    /// A proof made by `key`, its claims those given.
    pub fn proof(key: &EcdsaKeyPair, header: Value, claims: Value) -> String {
        let public = key.public_key().as_ref();
        let (x, y) = public[1..].split_at(32);
        let mut header = header;
        if header.get("jwk").is_none() {
            header["jwk"] = json!({ "kty": "EC", "crv": "P-256", "x": encode_base64url(x), "y": encode_base64url(y) });
        }
        let part = |value: &Value| encode_base64url(value.to_string().as_bytes());
        let signed = format!("{}.{}", part(&header), part(&claims));
        let signature = key.sign(&SystemRandom::new(), signed.as_bytes()).unwrap();
        format!("{signed}.{}", encode_base64url(signature.as_ref()))
    }

    #[test]
    fn a_proof_holds_only_for_its_request_its_token_its_time_and_a_nonce() {
        let key = EcdsaKeyPair::generate(&ECDSA_P256_SHA256_FIXED_SIGNING).unwrap();
        let nonces = Nonces::of_key(b"key");
        let now = 1_800_000_000_000;
        let header = json!({ "typ": "dpop+jwt", "alg": "ES256" });
        let claims = |more: Value| {
            let mut claims = json!({
                "htm": "GET", "htu": "https://telo.example.com/deploy/v1/access?x=1", "iat": now / 1000, "jti": "j",
                "ath": token_hash("at"), "nonce": nonces.current(now),
            });
            claims.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
            claims
        };
        let expected =
            Expected { method: "GET", url: "https://TELO.example.com/deploy/v1/access", access_token: Some("at"), now };
        let good = verify_proof(&proof(&key, header.clone(), claims(json!({}))), &expected, &nonces).unwrap();
        assert_eq!(good.len(), 43);
        for (why, more) in [
            ("method", json!({ "htm": "POST" })),
            ("url", json!({ "htu": "https://telo.example.com/deploy/v1/other" })),
            ("time", json!({ "iat": now / 1000 - 61 })),
            ("token", json!({ "ath": token_hash("another") })),
            ("jti", json!({ "jti": null })),
        ] {
            let refused = verify_proof(&proof(&key, header.clone(), claims(more)), &expected, &nonces);
            assert!(matches!(refused, Err(ProofRefusal::Invalid(_))), "{why}");
        }
        for nonce in [json!(null), json!("other")] {
            let refused =
                verify_proof(&proof(&key, header.clone(), claims(json!({ "nonce": nonce }))), &expected, &nonces);
            assert_eq!(refused, Err(ProofRefusal::NonceRequired));
        }
        let later = Expected { now: now + DPOP_NONCE_WINDOW, ..expected };
        let fresh = claims(json!({ "iat": later.now / 1000 }));
        assert!(verify_proof(&proof(&key, header.clone(), fresh), &later, &nonces).is_ok());
        let stale = claims(json!({ "iat": (now + 2 * DPOP_NONCE_WINDOW) / 1000 }));
        let latest = Expected { now: now + 2 * DPOP_NONCE_WINDOW, ..later };
        assert_eq!(
            verify_proof(&proof(&key, header.clone(), stale), &latest, &nonces),
            Err(ProofRefusal::NonceRequired)
        );
        for header in [json!({ "typ": "jwt", "alg": "ES256" }), json!({ "typ": "dpop+jwt", "alg": "RS256" })] {
            assert!(verify_proof(&proof(&key, header, claims(json!({}))), &expected, &nonces).is_err());
        }
        let other = EcdsaKeyPair::generate(&ECDSA_P256_SHA256_FIXED_SIGNING).unwrap();
        let signed_by_another = proof(&other, header.clone(), claims(json!({})));
        let (head, rest) = signed_by_another.split_once('.').unwrap();
        let mine = proof(&key, header, claims(json!({})));
        let swapped = format!("{}.{}", mine.split_once('.').unwrap().0, rest);
        assert!(head != mine.split_once('.').unwrap().0);
        assert!(verify_proof(&swapped, &expected, &nonces).is_err());
    }
}
