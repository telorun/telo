//! Verifying a JWT an issuer signed: the signature by one of its keys, and the claims that always hold. No
//! Node twin.

use aws_lc_rs::signature::{
    RsaParameters, RsaPublicKeyComponents, UnparsedPublicKey, VerificationAlgorithm, ECDSA_P256_SHA256_FIXED,
    ECDSA_P384_SHA384_FIXED, ECDSA_P521_SHA512_FIXED, ED25519, RSA_PKCS1_2048_8192_SHA256, RSA_PKCS1_2048_8192_SHA384,
    RSA_PKCS1_2048_8192_SHA512, RSA_PSS_2048_8192_SHA256, RSA_PSS_2048_8192_SHA384, RSA_PSS_2048_8192_SHA512,
};
use serde_json::{Map, Value};
use telorun_deploy_protocol::{decode_base64url, same_address};

use crate::bounds::{ISSUER_CLOCK_SKEW, ISSUER_KEYS, SECOND};

/// A token that does not hold. The message says which check failed, and quotes no claim's value.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TokenRefusal(pub String);

fn refused<T>(why: impl Into<String>) -> Result<T, TokenRefusal> {
    Err(TokenRefusal(why.into()))
}

/// A token taken apart, with nothing of it verified.
pub struct UnverifiedToken<'a> {
    header: Map<String, Value>,
    pub claims: Map<String, Value>,
    signed: &'a str,
    signature: Vec<u8>,
}

impl<'a> UnverifiedToken<'a> {
    pub fn read(token: &'a str) -> Result<Self, TokenRefusal> {
        let not = || TokenRefusal("the identity token is not a JWT".to_owned());
        let (signed, signature) = token.rsplit_once('.').ok_or_else(not)?;
        let (header, claims) = signed.split_once('.').filter(|(_, claims)| !claims.contains('.')).ok_or_else(not)?;
        let object = |part: &str| match decode_base64url(part).map(|bytes| serde_json::from_slice(&bytes)) {
            Some(Ok(Value::Object(members))) => Ok(members),
            _ => Err(not()),
        };
        let signature = decode_base64url(signature).ok_or_else(not)?;
        Ok(Self { header: object(header)?, claims: object(claims)?, signed, signature })
    }

    /// The `iss` it states.
    pub fn issuer(&self) -> Option<&str> {
        self.claims.get("iss")?.as_str()
    }

    /// The algorithm it names, where that is one with a public key and nothing in the header must be
    /// understood.
    pub fn algorithm(&self) -> Result<Algorithm, TokenRefusal> {
        if self.header.contains_key("crit") {
            return refused("the identity token has a critical header nothing here understands");
        }
        let named = self.header.get("alg").and_then(Value::as_str).and_then(Algorithm::named);
        named.ok_or_else(|| {
            TokenRefusal("the identity token's 'alg' is not an asymmetric signature algorithm".to_owned())
        })
    }

    fn key_id(&self) -> Option<&str> {
        self.header.get("kid")?.as_str()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Algorithm {
    Rs256,
    Rs384,
    Rs512,
    Ps256,
    Ps384,
    Ps512,
    Es256,
    Es384,
    Es512,
    EdDsa,
}

impl Algorithm {
    fn named(name: &str) -> Option<Self> {
        Some(match name {
            "RS256" => Self::Rs256,
            "RS384" => Self::Rs384,
            "RS512" => Self::Rs512,
            "PS256" => Self::Ps256,
            "PS384" => Self::Ps384,
            "PS512" => Self::Ps512,
            "ES256" => Self::Es256,
            "ES384" => Self::Es384,
            "ES512" => Self::Es512,
            "EdDSA" | "Ed25519" => Self::EdDsa,
            _ => return None,
        })
    }

    /// What a key's `alg` says where it is this algorithm's alone.
    fn is_called(self, name: &str) -> bool {
        Self::named(name) == Some(self)
    }

    fn rsa(self) -> Option<&'static RsaParameters> {
        Some(match self {
            Self::Rs256 => &RSA_PKCS1_2048_8192_SHA256,
            Self::Rs384 => &RSA_PKCS1_2048_8192_SHA384,
            Self::Rs512 => &RSA_PKCS1_2048_8192_SHA512,
            Self::Ps256 => &RSA_PSS_2048_8192_SHA256,
            Self::Ps384 => &RSA_PSS_2048_8192_SHA384,
            Self::Ps512 => &RSA_PSS_2048_8192_SHA512,
            _ => return None,
        })
    }

    /// The curve, its coordinates' length and its algorithm.
    fn curve(self) -> Option<(&'static str, usize, &'static dyn VerificationAlgorithm)> {
        Some(match self {
            Self::Es256 => ("P-256", 32, &ECDSA_P256_SHA256_FIXED),
            Self::Es384 => ("P-384", 48, &ECDSA_P384_SHA384_FIXED),
            Self::Es512 => ("P-521", 66, &ECDSA_P521_SHA512_FIXED),
            _ => return None,
        })
    }
}

#[derive(Debug, Clone)]
enum PublicKey {
    Rsa {
        n: Vec<u8>,
        e: Vec<u8>,
    },
    /// An uncompressed point.
    Curve {
        name: String,
        point: Vec<u8>,
    },
    Ed25519(Vec<u8>),
}

/// A key of an issuer (RFC 7517).
#[derive(Debug, Clone)]
pub struct Jwk {
    key: PublicKey,
    id: Option<String>,
    algorithm: Option<String>,
    verifies: bool,
}

impl Jwk {
    /// A public key as it is written; `None` for one that is none, or of a kind nothing here verifies by.
    pub fn read(value: &Value) -> Option<Self> {
        let text = |name: &str| value.get(name).and_then(Value::as_str);
        let bytes = |name: &str| decode_base64url(text(name)?).filter(|bytes| !bytes.is_empty());
        let key = match text("kty")? {
            "RSA" => {
                let unsigned = |bytes: Vec<u8>| {
                    let zeros = bytes.iter().take_while(|byte| **byte == 0).count();
                    bytes[zeros..].to_vec()
                };
                let (n, e) = (unsigned(bytes("n")?), unsigned(bytes("e")?));
                (256..=1024).contains(&n.len()).then_some(PublicKey::Rsa { n, e })?
            }
            "EC" => {
                let name = text("crv")?;
                let length = match name {
                    "P-256" => 32,
                    "P-384" => 48,
                    "P-521" => 66,
                    _ => return None,
                };
                let (x, y) = (bytes("x")?, bytes("y")?);
                let mut point = vec![0x04];
                point.extend((x.len() == length).then_some(x)?);
                point.extend((y.len() == length).then_some(y)?);
                PublicKey::Curve { name: name.to_owned(), point }
            }
            "OKP" if text("crv") == Some("Ed25519") => PublicKey::Ed25519(bytes("x").filter(|x| x.len() == 32)?),
            _ => return None,
        };
        let operations = value.get("key_ops").and_then(Value::as_array);
        let verifies = text("use").is_none_or(|of| of == "sig")
            && operations.is_none_or(|all| all.iter().any(|one| one == "verify"));
        Some(Self { key, id: text("kid").map(str::to_owned), algorithm: text("alg").map(str::to_owned), verifies })
    }

    /// Whether the key may verify a token of `algorithm` that names `key_id`.
    fn is_of(&self, algorithm: Algorithm, key_id: Option<&str>) -> bool {
        let fits = match &self.key {
            PublicKey::Rsa { .. } => algorithm.rsa().is_some(),
            PublicKey::Curve { name, .. } => algorithm.curve().is_some_and(|(curve, ..)| curve == name),
            PublicKey::Ed25519(_) => algorithm == Algorithm::EdDsa,
        };
        fits && self.verifies
            && key_id.is_none_or(|id| self.id.as_deref() == Some(id))
            && self.algorithm.as_deref().is_none_or(|named| algorithm.is_called(named))
    }

    fn verifies(&self, algorithm: Algorithm, signed: &[u8], signature: &[u8]) -> bool {
        match &self.key {
            PublicKey::Rsa { n, e } => {
                let Some(parameters) = algorithm.rsa() else { return false };
                RsaPublicKeyComponents { n, e }.verify(parameters, signed, signature).is_ok()
            }
            PublicKey::Curve { point, .. } => algorithm
                .curve()
                .is_some_and(|(_, _, by)| UnparsedPublicKey::new(by, point).verify(signed, signature).is_ok()),
            PublicKey::Ed25519(x) => UnparsedPublicKey::new(&ED25519, x).verify(signed, signature).is_ok(),
        }
    }
}

/// An issuer's keys.
#[derive(Debug, Clone)]
pub struct KeySet(Vec<Jwk>);

impl KeySet {
    /// A key set (RFC 7517). Keys of a kind nothing here verifies by are left out; `None` for what is no
    /// set, or holds too many.
    pub fn read(value: &Value) -> Option<Self> {
        let keys = value.get("keys")?.as_array().filter(|keys| keys.len() <= ISSUER_KEYS)?;
        keys.iter().all(Value::is_object).then(|| Self(keys.iter().filter_map(Jwk::read).collect()))
    }
}

/// How a token's signature was judged.
pub enum Signature {
    Holds,
    /// The set has no key it may be of: the issuer may have a newer one.
    UnknownKey,
}

/// Holds a token's signature to the one key of the set that it may be of.
pub fn verify_signature(token: &UnverifiedToken<'_>, keys: &KeySet) -> Result<Signature, TokenRefusal> {
    let algorithm = token.algorithm()?;
    let mut of = keys.0.iter().filter(|key| key.is_of(algorithm, token.key_id()));
    let Some(key) = of.next() else { return Ok(Signature::UnknownKey) };
    if of.next().is_some() {
        return refused("the identity token names no key, and its issuer has several it may be of");
    }
    if key.verifies(algorithm, token.signed.as_bytes(), &token.signature) {
        Ok(Signature::Holds)
    } else {
        refused("the identity token's signature does not hold")
    }
}

/// A token whose signature held, held to its time and to whom it is for: its `sub`. One of its `aud` values must be
/// `address`, the host's, compared as addresses are.
pub fn verify_claims(token: &UnverifiedToken<'_>, address: &str, now: i64) -> Result<String, TokenRefusal> {
    let claims = &token.claims;
    let time = |name: &str| match claims.get(name) {
        None => Ok(None),
        // Seconds, with a fraction at most.
        Some(value) => match value.as_f64().filter(|seconds| seconds.is_finite()) {
            Some(seconds) => Ok(Some((seconds * SECOND as f64) as i64)),
            None => Err(TokenRefusal(format!("the identity token's '{name}' is not a number"))),
        },
    };
    let expires_at = time("exp")?.ok_or_else(|| TokenRefusal("the identity token carries no 'exp'".to_owned()))?;
    if expires_at <= now - ISSUER_CLOCK_SKEW {
        return refused("the identity token is over");
    }
    if time("nbf")?.is_some_and(|from| from > now + ISSUER_CLOCK_SKEW) {
        return refused("the identity token is not valid yet");
    }
    if time("iat")?.is_some_and(|at| at > now + ISSUER_CLOCK_SKEW) {
        return refused("the identity token's 'iat' is in the future");
    }
    let is_for = match claims.get("aud") {
        Some(Value::String(one)) => same_address(one, address),
        Some(Value::Array(several)) => several.iter().filter_map(Value::as_str).any(|one| same_address(one, address)),
        _ => false,
    };
    if !is_for {
        return refused("the identity token is for another audience");
    }
    match claims.get("sub").and_then(Value::as_str).filter(|subject| !subject.is_empty()) {
        Some(subject) => Ok(subject.to_owned()),
        None => refused("the identity token carries no 'sub'"),
    }
}

/// Holds each claim named to one of its values, exactly: no pattern, no prefix, and a list is never
/// searched.
pub fn verify_named<'a>(
    claims: &Map<String, Value>,
    named: impl Iterator<Item = (&'a String, &'a Vec<String>)>,
) -> Result<(), TokenRefusal> {
    for (name, allowed) in named {
        match claims.get(name) {
            Some(Value::String(value)) if allowed.iter().any(|one| one == value) => {}
            Some(_) => return refused(format!("the identity token's '{name}' is not one the trust admits")),
            None => return refused(format!("the identity token carries no '{name}'")),
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use aws_lc_rs::rand::SystemRandom;
    use aws_lc_rs::rsa::KeySize;
    use aws_lc_rs::signature::{
        EcdsaKeyPair, Ed25519KeyPair, KeyPair, RsaEncoding, RsaKeyPair, ECDSA_P256_SHA256_FIXED_SIGNING,
        ECDSA_P384_SHA384_FIXED_SIGNING, ECDSA_P521_SHA512_FIXED_SIGNING, RSA_PKCS1_SHA256, RSA_PKCS1_SHA512,
        RSA_PSS_SHA256, RSA_PSS_SHA384,
    };
    use serde_json::json;
    use telorun_deploy_protocol::encode_base64url;

    use super::*;

    type Sign<'a> = Box<dyn Fn(&[u8]) -> Vec<u8> + 'a>;

    fn token(header: Value, sign: &Sign<'_>) -> String {
        let part = |value: Value| encode_base64url(value.to_string().as_bytes());
        let signed = format!("{}.{}", part(header), part(json!({ "iss": "i" })));
        let signature = sign(signed.as_bytes());
        format!("{signed}.{}", encode_base64url(&signature))
    }

    fn judged(token: &str, keys: &Value) -> Result<bool, TokenRefusal> {
        let keys = KeySet::read(&json!({ "keys": keys })).unwrap();
        verify_signature(&UnverifiedToken::read(token)?, &keys).map(|found| matches!(found, Signature::Holds))
    }

    fn curve(name: &str, key: &EcdsaKeyPair) -> Value {
        let (x, y) = key.public_key().as_ref()[1..].split_at(key.public_key().as_ref().len() / 2);
        json!({ "kty": "EC", "crv": name, "x": encode_base64url(x), "y": encode_base64url(y) })
    }

    #[test]
    fn every_algorithm_with_a_public_key_verifies() {
        let random = SystemRandom::new();
        let rsa = RsaKeyPair::generate(KeySize::Rsa2048).unwrap();
        let of_rsa = |by: &'static dyn RsaEncoding| -> Sign<'_> {
            let (rsa, random) = (&rsa, &random);
            Box::new(move |text| {
                let mut signature = vec![0; rsa.public_modulus_len()];
                rsa.sign(by, random, text, &mut signature).unwrap();
                signature
            })
        };
        // An RSAPublicKey of 2048 bits (RFC 8017): the modulus after its header and sign octet, then 65537.
        let n = encode_base64url(&rsa.public_key().as_ref()[9..265]);
        let rsa_key = json!({ "kty": "RSA", "n": n, "e": "AQAB" });
        let p256 = EcdsaKeyPair::generate(&ECDSA_P256_SHA256_FIXED_SIGNING).unwrap();
        let p384 = EcdsaKeyPair::generate(&ECDSA_P384_SHA384_FIXED_SIGNING).unwrap();
        let p521 = EcdsaKeyPair::generate(&ECDSA_P521_SHA512_FIXED_SIGNING).unwrap();
        let of_curve = |key: &EcdsaKeyPair, text: &[u8]| key.sign(&random, text).unwrap().as_ref().to_vec();
        let ed25519 = Ed25519KeyPair::generate().unwrap();
        let ed_key = json!({ "kty": "OKP", "crv": "Ed25519", "x": encode_base64url(ed25519.public_key().as_ref()) });
        let all: Vec<(&str, Value, Sign<'_>)> = vec![
            ("RS256", rsa_key.clone(), of_rsa(&RSA_PKCS1_SHA256)),
            ("RS512", rsa_key.clone(), of_rsa(&RSA_PKCS1_SHA512)),
            ("PS256", rsa_key.clone(), of_rsa(&RSA_PSS_SHA256)),
            ("PS384", rsa_key.clone(), of_rsa(&RSA_PSS_SHA384)),
            ("ES256", curve("P-256", &p256), Box::new(|text| of_curve(&p256, text))),
            ("ES384", curve("P-384", &p384), Box::new(|text| of_curve(&p384, text))),
            ("ES512", curve("P-521", &p521), Box::new(|text| of_curve(&p521, text))),
            ("EdDSA", ed_key.clone(), Box::new(|text| ed25519.sign(text).as_ref().to_vec())),
            ("Ed25519", ed_key, Box::new(|text| ed25519.sign(text).as_ref().to_vec())),
        ];
        for (name, key, sign) in &all {
            let good = token(json!({ "alg": name }), sign);
            assert_eq!(judged(&good, &json!([key])), Ok(true), "{name}");
            let (signed, signature) = good.rsplit_once('.').unwrap();
            let altered = format!("{signed}A.{signature}");
            assert!(judged(&altered, &json!([key])).is_err(), "{name}");
            // A key of another kind is not one it may be of.
            let others: Vec<&Value> =
                all.iter().map(|(_, other, _)| other).filter(|other| other["kty"] != key["kty"]).collect();
            assert_eq!(judged(&good, &json!(others)), Ok(false), "{name}");
        }
        // Signed as one algorithm and said to be another.
        let (_, key, sign) = &all[0];
        assert!(judged(&token(json!({ "alg": "PS256" }), sign), &json!([key])).is_err());
        for header in
            [json!({ "alg": "none" }), json!({ "alg": "HS256" }), json!({}), json!({ "alg": "RS256", "crit": ["b64"] })]
        {
            assert!(judged(&token(header, sign), &json!([key])).is_err());
        }
    }

    #[test]
    fn a_key_is_chosen_by_what_it_says() {
        let key = Ed25519KeyPair::generate().unwrap();
        let sign: Sign<'_> = Box::new(|text| key.sign(text).as_ref().to_vec());
        let of = |more: Value| {
            let mut jwk = json!({ "kty": "OKP", "crv": "Ed25519", "x": encode_base64url(key.public_key().as_ref()) });
            jwk.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
            jwk
        };
        let named = token(json!({ "alg": "EdDSA", "kid": "a" }), &sign);
        assert_eq!(judged(&named, &json!([of(json!({ "kid": "a" })), of(json!({ "kid": "b" }))])), Ok(true));
        assert_eq!(judged(&named, &json!([of(json!({ "kid": "b" }))])), Ok(false));
        for not in [json!({ "use": "enc" }), json!({ "key_ops": ["sign"] }), json!({ "alg": "ES256" })] {
            let mut not = not;
            not["kid"] = json!("a");
            assert_eq!(judged(&named, &json!([of(not)])), Ok(false));
        }
        let unnamed = token(json!({ "alg": "EdDSA" }), &sign);
        assert!(judged(&unnamed, &json!([of(json!({ "kid": "a" })), of(json!({ "kid": "b" }))])).is_err());
        for text in ["", "a.b", "a.b.c", "a.b.c.d", "e30.W10.AA"] {
            assert!(UnverifiedToken::read(text).is_err(), "{text}");
        }
    }
}
