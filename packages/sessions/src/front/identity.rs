//! Access tokens and DPoP proofs at the session origin: an ES256 `at+jwt`
//! signed by one of the control plane's keys (delivered with the desired state),
//! for this origin, bound by `cnf.jkt` to the key that
//! signs the request's RFC 9449 proof. A proof is accepted once: what each
//! nonce took is remembered while that nonce is, and outside that window a
//! proof is refused by its nonce. No Node twin — the crate runs where no
//! runtime is (see the crate README).

use std::collections::HashSet;
use std::time::{Duration, Instant};

use base64::Engine;
use aws_lc_rs::digest::{digest, SHA256};
use aws_lc_rs::signature::{ParsedPublicKey, ECDSA_P256_SHA256_FIXED};
use serde_json::{Map, Value};

use crate::platform::random;

/// Skew allowed on `exp`, `nbf` and `iat`.
pub const SKEW_S: i64 = 60;
/// The longest an access token may still be valid: revocation reaches the front within it.
pub const MAX_ACCESS_TOKEN_LIFE_S: i64 = 300;
/// How far a proof's `iat` may be from now, either way.
pub const PROOF_WINDOW_S: i64 = 120;
/// How long a nonce is current; the one before it is still accepted.
pub const NONCE_ROTATION: Duration = Duration::from_secs(60);
const MAX_JTI_LENGTH: usize = 256;
/// The proofs one nonce takes. The nonce is rotated early once it took them, so what is remembered is two such
/// sets at most, however many proofs arrive.
pub const PROOFS_PER_NONCE: usize = 4096;
/// The one signature algorithm verified, for tokens and proofs alike.
pub const ALG: &str = "ES256";

#[derive(Debug, PartialEq, Eq)]
pub enum Refusal {
    /// `401 invalid_token`.
    InvalidToken(String),
    /// `401 invalid_dpop_proof`.
    InvalidProof(String),
    /// `401` with `DPoP error="use_dpop_nonce"`: retry with the current nonce.
    UseNonce,
}

/// One of the control plane's signing keys.
pub struct IssuerKey {
    pub kid: Option<String>,
    key: ParsedPublicKey,
}

/// What a token must say to be accepted here.
pub struct Expectations<'a> {
    pub issuer: &'a str,
    /// This session's origin.
    pub audience: &'a str,
    pub keys: &'a [IssuerKey],
    /// Seconds since the Unix epoch.
    pub now: i64,
}

/// The request a proof must be for.
pub struct ProofRequest<'a> {
    pub method: &'a str,
    /// The origin and path the request was sent to.
    pub htu: &'a str,
    pub access_token: &'a str,
    pub jkt: &'a str,
    pub now: i64,
}

pub struct AccessToken {
    pub sub: String,
    pub jkt: String,
}

fn b64url(text: &str) -> Result<Vec<u8>, ()> {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(text).map_err(|_| ())
}

fn encode(bytes: &[u8]) -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}

struct Jws {
    header: Map<String, Value>,
    claims: Map<String, Value>,
    signing_input: String,
    /// The raw 64-byte `r || s` of JWS ES256.
    signature: Vec<u8>,
}

fn parse_jws(text: &str) -> Result<Jws, String> {
    let mut parts = text.split('.');
    let (Some(header), Some(claims), Some(signature), None) = (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return Err("not a compact JWS of three parts".into());
    };
    let object = |part: &str, what: &str| -> Result<Map<String, Value>, String> {
        let bytes = b64url(part).map_err(|()| format!("its {what} is not base64url"))?;
        match serde_json::from_slice(&bytes) {
            Ok(Value::Object(map)) => Ok(map),
            _ => Err(format!("its {what} is not a JSON object")),
        }
    };
    let signature = b64url(signature).map_err(|()| "its signature is not base64url".to_string())?;
    if signature.len() != 64 {
        return Err("its signature is not an ES256 signature".to_string());
    }
    Ok(Jws {
        header: object(header, "header")?,
        claims: object(claims, "payload")?,
        signing_input: format!("{header}.{claims}"),
        signature,
    })
}

/// `typ` compared without case, with or without `application/` (RFC 7515 §4.1.9).
fn media_type(value: Option<&Value>) -> Option<String> {
    let lower = value?.as_str()?.to_ascii_lowercase();
    Some(lower.strip_prefix("application/").map(str::to_string).unwrap_or(lower))
}

/// An EC P-256 public JWK as a verifying key; a private one is refused.
pub fn verifying_key(jwk: &Value) -> Result<ParsedPublicKey, String> {
    let Value::Object(jwk) = jwk else { return Err("a JWK is a JSON object".into()) };
    if jwk.contains_key("d") {
        return Err("the JWK is a private key".into());
    }
    if jwk.get("kty").and_then(Value::as_str) != Some("EC") || jwk.get("crv").and_then(Value::as_str) != Some("P-256") {
        return Err("the JWK is not an EC P-256 key".into());
    }
    let coordinate = |name: &str| -> Result<[u8; 32], String> {
        let text = jwk.get(name).and_then(Value::as_str).ok_or(format!("the JWK carries no '{name}'"))?;
        b64url(text).ok().and_then(|bytes| bytes.try_into().ok()).ok_or(format!("the JWK's '{name}' is not 32 bytes of base64url"))
    };
    let (x, y) = (coordinate("x")?, coordinate("y")?);
    let mut point = Vec::with_capacity(65);
    point.push(0x04);
    point.extend_from_slice(&x);
    point.extend_from_slice(&y);
    ParsedPublicKey::new(&ECDSA_P256_SHA256_FIXED, point).map_err(|_| "the JWK is not a point on P-256".into())
}

/// The RFC 7638 SHA-256 thumbprint of an EC JWK.
pub fn thumbprint(jwk: &Value) -> Option<String> {
    let field = |name: &str| jwk.get(name).and_then(Value::as_str);
    let canonical = format!(
        r#"{{"crv":"{}","kty":"{}","x":"{}","y":"{}"}}"#,
        field("crv")?,
        field("kty")?,
        field("x")?,
        field("y")?
    );
    Some(encode(digest(&SHA256, canonical.as_bytes()).as_ref()))
}

/// The control plane's keys as delivered: a list of public ES256 JWKs.
pub fn issuer_keys(jwks: &[Value]) -> Result<Vec<IssuerKey>, String> {
    jwks.iter()
        .enumerate()
        .map(|(index, jwk)| {
            if let Some(alg) = jwk.get("alg").and_then(Value::as_str) {
                if alg != ALG {
                    return Err(format!("keys[{index}]: 'alg' is {alg}, not {ALG}"));
                }
            }
            let key = verifying_key(jwk).map_err(|error| format!("keys[{index}]: {error}"))?;
            Ok(IssuerKey { kid: jwk.get("kid").and_then(Value::as_str).map(str::to_string), key })
        })
        .collect()
}

fn int_claim(claims: &Map<String, Value>, name: &str) -> Option<i64> {
    claims.get(name).and_then(Value::as_i64)
}

pub fn verify_access_token(token: &str, expected: &Expectations<'_>) -> Result<AccessToken, Refusal> {
    let refused = |message: String| Refusal::InvalidToken(message);
    let jws = parse_jws(token).map_err(|error| refused(format!("the access token is {error}")))?;
    if media_type(jws.header.get("typ")).as_deref() != Some("at+jwt") {
        return Err(refused("the access token's 'typ' is not 'at+jwt'".into()));
    }
    if jws.header.get("alg").and_then(Value::as_str) != Some(ALG) {
        return Err(refused(format!("the access token's 'alg' is not {ALG}")));
    }
    let kid = jws.header.get("kid").and_then(Value::as_str);
    let signed = expected
        .keys
        .iter()
        .filter(|key| kid.is_none() || key.kid.as_deref() == kid)
        .any(|key| key.key.verify_sig(jws.signing_input.as_bytes(), &jws.signature).is_ok());
    if !signed {
        return Err(refused("the access token is not signed by a key of this session's control plane".into()));
    }
    let claims = &jws.claims;
    if claims.get("iss").and_then(Value::as_str) != Some(expected.issuer) {
        return Err(refused("the access token's issuer is not this session's control plane".into()));
    }
    let audience_holds = match claims.get("aud") {
        Some(Value::String(aud)) => aud == expected.audience,
        Some(Value::Array(list)) => list.iter().any(|aud| aud.as_str() == Some(expected.audience)),
        _ => false,
    };
    if !audience_holds {
        return Err(refused(format!("the access token's audience is not {}", expected.audience)));
    }
    let exp = int_claim(claims, "exp").ok_or_else(|| refused("the access token carries no 'exp'".into()))?;
    if exp + SKEW_S <= expected.now {
        return Err(refused("the access token has expired".into()));
    }
    if exp > expected.now + MAX_ACCESS_TOKEN_LIFE_S + SKEW_S {
        return Err(refused(format!("the access token is valid for more than {MAX_ACCESS_TOKEN_LIFE_S} s")));
    }
    if int_claim(claims, "nbf").is_some_and(|nbf| nbf > expected.now + SKEW_S) {
        return Err(refused("the access token is not valid yet".into()));
    }
    if int_claim(claims, "iat").is_some_and(|iat| iat > expected.now + SKEW_S) {
        return Err(refused("the access token's 'iat' is in the future".into()));
    }
    let sub = match claims.get("sub").and_then(Value::as_str) {
        Some(sub) if !sub.is_empty() => sub.to_string(),
        _ => return Err(refused("the access token carries no 'sub'".into())),
    };
    let jkt = match claims.get("cnf").and_then(|cnf| cnf.get("jkt")).and_then(Value::as_str) {
        Some(jkt) if !jkt.is_empty() => jkt.to_string(),
        _ => return Err(refused("the access token is not DPoP-bound: it carries no 'cnf.jkt'".into())),
    };
    Ok(AccessToken { sub, jkt })
}

pub fn verify_proof(proof: &str, request: &ProofRequest<'_>, nonces: &mut Nonces, monotonic: Instant) -> Result<(), Refusal> {
    let refused = |message: String| Refusal::InvalidProof(message);
    let jws = parse_jws(proof).map_err(|error| refused(format!("the DPoP proof is {error}")))?;
    if media_type(jws.header.get("typ")).as_deref() != Some("dpop+jwt") {
        return Err(refused("the DPoP proof's 'typ' is not 'dpop+jwt'".into()));
    }
    if jws.header.get("alg").and_then(Value::as_str) != Some(ALG) {
        return Err(refused(format!("the DPoP proof's 'alg' is not {ALG}")));
    }
    let jwk = jws.header.get("jwk").ok_or_else(|| refused("the DPoP proof carries no 'jwk'".into()))?;
    let key = verifying_key(jwk).map_err(|error| refused(format!("the DPoP proof's 'jwk': {error}")))?;
    if thumbprint(jwk).as_deref() != Some(request.jkt) {
        return Err(refused("the DPoP proof is signed by a key other than the one the access token is bound to".into()));
    }
    if key.verify_sig(jws.signing_input.as_bytes(), &jws.signature).is_err() {
        return Err(refused("the DPoP proof's signature does not hold".into()));
    }
    let claims = &jws.claims;
    if claims.get("htm").and_then(Value::as_str) != Some(request.method) {
        return Err(refused(format!("the DPoP proof's 'htm' is not {}", request.method)));
    }
    let htu = claims.get("htu").and_then(Value::as_str).and_then(origin_and_path);
    if htu.is_none() || htu != origin_and_path(request.htu) {
        return Err(refused(format!("the DPoP proof's 'htu' is not {}", request.htu)));
    }
    let iat = int_claim(claims, "iat").ok_or_else(|| refused("the DPoP proof carries no 'iat'".into()))?;
    if (request.now - iat).abs() > PROOF_WINDOW_S {
        return Err(refused(format!("the DPoP proof's 'iat' is more than {PROOF_WINDOW_S} s from now")));
    }
    let ath = encode(digest(&SHA256, request.access_token.as_bytes()).as_ref());
    if claims.get("ath").and_then(Value::as_str) != Some(ath.as_str()) {
        return Err(refused("the DPoP proof's 'ath' is not the hash of the access token it accompanies".into()));
    }
    let jti = match claims.get("jti").and_then(Value::as_str) {
        Some(jti) if !jti.is_empty() && jti.len() <= MAX_JTI_LENGTH => jti,
        _ => return Err(refused(format!("the DPoP proof's 'jti' must be a string of 1 to {MAX_JTI_LENGTH} characters"))),
    };
    match claims.get("nonce").and_then(Value::as_str) {
        Some(nonce) => nonces.take(nonce, request.jkt, jti, monotonic),
        None => Err(Refusal::UseNonce),
    }
}

/// An `htu` compared as RFC 9449 §4.3 says: query and fragment ignored, scheme,
/// host and default port normalized.
pub fn origin_and_path(htu: &str) -> Option<String> {
    let url = url::Url::parse(htu).ok()?;
    if !matches!(url.scheme(), "http" | "https") {
        return None;
    }
    Some(format!("{}{}", url.origin().ascii_serialization(), url.path()))
}

/// One server nonce, and the proofs it took, each by its key's thumbprint and its `jti`.
struct Nonce {
    value: String,
    took: HashSet<[u8; 32]>,
}

impl Nonce {
    fn new() -> std::io::Result<Self> {
        Ok(Nonce { value: random::token()?, took: HashSet::new() })
    }
}

/// A proof as a nonce remembers it: the digest of its key's thumbprint and its `jti`, so each is the same size.
fn proof_key(jkt: &str, jti: &str) -> [u8; 32] {
    let mut said = Vec::with_capacity(jkt.len() + 1 + jti.len());
    said.extend_from_slice(jkt.as_bytes());
    said.push(0);
    said.extend_from_slice(jti.as_bytes());
    let mut key = [0u8; 32];
    key.copy_from_slice(digest(&SHA256, &said).as_ref());
    key
}

/// The server nonces a proof must carry: one current, rotated every `NONCE_ROTATION` or once it took
/// `PROOFS_PER_NONCE` proofs, and the one before it; each remembers the proofs it took while it is accepted.
pub struct Nonces {
    current: Nonce,
    previous: Option<Nonce>,
    rotated_at: Instant,
}

impl Nonces {
    pub fn new(now: Instant) -> std::io::Result<Self> {
        Ok(Nonces { current: Nonce::new()?, previous: None, rotated_at: now })
    }

    fn rotate(&mut self, now: Instant) {
        let elapsed = now.saturating_duration_since(self.rotated_at);
        if elapsed >= NONCE_ROTATION {
            // Two rotations' quiet leaves no nonce worth keeping.
            self.replace(now, elapsed < NONCE_ROTATION * 2);
        }
    }

    fn replace(&mut self, now: Instant, keep: bool) {
        match Nonce::new() {
            Ok(next) => {
                let older = std::mem::replace(&mut self.current, next);
                self.previous = keep.then_some(older);
                self.rotated_at = now;
            }
            // The current nonce stays in use; nothing is accepted that should not be.
            Err(error) => crate::log::error(&format!("cannot rotate the DPoP nonce: {error}")),
        }
    }

    /// The nonce a client is told to use.
    pub fn current(&mut self, now: Instant) -> String {
        self.rotate(now);
        self.current.value.clone()
    }

    /// Takes a proof that passed every other check, under the nonce it carries: once, while that nonce is
    /// accepted. A nonce no longer accepted, or one that took all it takes, is `UseNonce`.
    pub fn take(&mut self, nonce: &str, jkt: &str, jti: &str, now: Instant) -> Result<(), Refusal> {
        self.rotate(now);
        let current = nonce == self.current.value;
        let held = match current {
            true => &mut self.current,
            false => match self.previous.as_mut().filter(|previous| previous.value == nonce) {
                Some(previous) => previous,
                None => return Err(Refusal::UseNonce),
            },
        };
        let key = proof_key(jkt, jti);
        if held.took.contains(&key) {
            return Err(Refusal::InvalidProof("the DPoP proof was used before".to_owned()));
        }
        if held.took.len() >= PROOFS_PER_NONCE {
            return Err(Refusal::UseNonce);
        }
        held.took.insert(key);
        if current && self.current.took.len() >= PROOFS_PER_NONCE {
            self.replace(now, true);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rotates_and_accepts_the_previous_nonce_once() {
        let start = Instant::now();
        let mut nonces = Nonces::new(start).unwrap();
        let first = nonces.current(start);
        let later = start + NONCE_ROTATION;
        let second = nonces.current(later);
        assert_ne!(first, second);
        assert_eq!(nonces.take(&first, "k", "1", later), Ok(()));
        assert_eq!(nonces.take(&second, "k", "2", later), Ok(()));
        let much_later = later + NONCE_ROTATION;
        assert_eq!(nonces.take(&first, "k", "3", much_later), Err(Refusal::UseNonce));
        assert_eq!(nonces.take(&second, "k", "4", much_later), Ok(()));
    }

    #[test]
    fn a_proof_is_taken_once_and_a_flood_rotates_the_nonce_early_holding_two_bounded_sets() {
        let start = Instant::now();
        let mut nonces = Nonces::new(start).unwrap();
        let first = nonces.current(start);
        assert_eq!(nonces.take(&first, "k", "a", start), Ok(()));
        let used = Err(Refusal::InvalidProof("the DPoP proof was used before".to_owned()));
        assert_eq!(nonces.take(&first, "k", "a", start), used);
        // Another key's proof of the same jti is another proof.
        assert_eq!(nonces.take(&first, "other", "a", start), Ok(()));
        let mut rotations = 0;
        let mut seen = nonces.current(start);
        for proof in 0..PROOFS_PER_NONCE * 5 {
            let nonce = nonces.current(start);
            if nonce != seen {
                rotations += 1;
                seen = nonce.clone();
            }
            assert_eq!(nonces.take(&nonce, "k", &proof.to_string(), start), Ok(()));
            let held = nonces.current.took.len() + nonces.previous.as_ref().map_or(0, |previous| previous.took.len());
            assert!(held <= 2 * PROOFS_PER_NONCE, "{held} proofs held");
        }
        // Every rotation was an early one: no time passed.
        assert_eq!(rotations, 5);
        // The nonce before took all it takes, so a proof in flight under it is told to retry once, as is one
        // two rotations back.
        let before = nonces.previous.as_ref().unwrap().value.clone();
        assert_eq!(nonces.take(&before, "k", "late", start), Err(Refusal::UseNonce));
        assert_eq!(nonces.take(&first, "k", "late", start), Err(Refusal::UseNonce));
        let current = nonces.current(start);
        assert_eq!(nonces.take(&current, "k", "late", start), Ok(()));
    }

    #[test]
    fn normalizes_an_htu() {
        assert_eq!(origin_and_path("HTTPS://K3.Example.com:443/v1/x?y=1#z").as_deref(), Some("https://k3.example.com/v1/x"));
        assert_eq!(origin_and_path("ftp://a/b"), None);
    }
}
