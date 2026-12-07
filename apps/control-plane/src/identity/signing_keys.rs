//! The keys access tokens are signed by: sealed in the store, replaced every `SIGNING_KEY_LIFE`, the one in use
//! and the one before published. No Node twin.

use aws_lc_rs::rand::SystemRandom;
use aws_lc_rs::signature::{
    EcdsaKeyPair, KeyPair, UnparsedPublicKey, ECDSA_P256_SHA256_FIXED, ECDSA_P256_SHA256_FIXED_SIGNING,
};
use serde_json::{json, Value};
use telorun_deploy_protocol::{decode_base64url, encode_base64url};

use crate::bounds::SIGNING_KEY_LIFE;
use crate::error::Failure;
use crate::random::new_own_id;
use crate::record;
use crate::sealing::data_keys::{DataKeys, SealedField};
use crate::store::records::{insert, select};
use crate::store::Tx;
use crate::values;

record! {
    pub struct SigningKeyRow of "signing_keys" {
        id: String,
        public_jwk: String,
        sealed_private_key: Vec<u8>,
        created_at: i64,
    }
}

fn private_key_field(id: &str) -> SealedField {
    SealedField { of: "signing_key", id: id.to_owned(), field: "private_key" }
}

fn unusable() -> Failure {
    Failure::internal("a signing key cannot be used")
}

/// The key to sign with, in a write: a new one where none is younger than `SIGNING_KEY_LIFE`, and only it and the
/// one before kept.
pub async fn signing_key(tx: &Tx<'_>, keys: &DataKeys) -> Result<(String, EcdsaKeyPair), Failure> {
    let newest = select::<SigningKeyRow>(tx, "ORDER BY created_at DESC, id DESC LIMIT 1", values![]).await?;
    let row = match newest.into_iter().next() {
        Some(row) if row.created_at > tx.now - SIGNING_KEY_LIFE => row,
        _ => made(tx, keys).await?,
    };
    let pkcs8 = keys.system(tx).await?.unseal(&row.sealed_private_key, &private_key_field(&row.id))?;
    let pkcs8 = decode_base64url(&pkcs8).ok_or_else(unusable)?;
    let pair = EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, &pkcs8).map_err(|_| unusable())?;
    Ok((row.id, pair))
}

async fn made(tx: &Tx<'_>, keys: &DataKeys) -> Result<SigningKeyRow, Failure> {
    let pair = EcdsaKeyPair::generate(&ECDSA_P256_SHA256_FIXED_SIGNING).map_err(|_| unusable())?;
    let pkcs8 = pair.to_pkcs8v1().map_err(|_| unusable())?;
    let id = new_own_id("key")?;
    let (x, y) = pair.public_key().as_ref()[1..].split_at(32);
    let jwk = json!({
        "kty": "EC", "crv": "P-256", "x": encode_base64url(x), "y": encode_base64url(y),
        "kid": id, "alg": "ES256", "use": "sig",
    });
    let sealed = keys.system(tx).await?.seal(&encode_base64url(pkcs8.as_ref()), &private_key_field(&id))?;
    let row = SigningKeyRow { id, public_jwk: jwk.to_string(), sealed_private_key: sealed, created_at: tx.now };
    insert(tx, &row, "").await?;
    let kept = "SELECT id FROM signing_keys ORDER BY created_at DESC, id DESC LIMIT 2";
    tx.run(&format!("DELETE FROM signing_keys WHERE id NOT IN ({kept})"), values![]).await?;
    Ok(row)
}

/// The keys tokens are verified by: the one in use and the one before.
pub async fn published(tx: &Tx<'_>) -> Result<Vec<Value>, Failure> {
    let rows = select::<SigningKeyRow>(tx, "ORDER BY created_at DESC, id DESC LIMIT 2", values![]).await?;
    rows.iter().map(|row| Ok(serde_json::from_str(&row.public_jwk)?)).collect()
}

/// A compact JWS of `claims`, its header naming the key and `typ`.
pub fn sign(id: &str, pair: &EcdsaKeyPair, typ: &str, claims: &Value) -> Result<String, Failure> {
    let part = |value: &Value| encode_base64url(value.to_string().as_bytes());
    let header = json!({ "alg": "ES256", "typ": typ, "kid": id });
    let signed = format!("{}.{}", part(&header), part(claims));
    let signature = pair.sign(&SystemRandom::new(), signed.as_bytes()).map_err(|_| unusable())?;
    Ok(format!("{signed}.{}", encode_base64url(signature.as_ref())))
}

/// The claims of a JWS of `typ` signed by one of `published`; `None` for anything else.
pub fn verified(token: &str, typ: &str, published: &[Value]) -> Option<serde_json::Map<String, Value>> {
    let mut parts = token.split('.');
    let (header, claims, signature) = (parts.next()?, parts.next()?, parts.next()?);
    if parts.next().is_some() {
        return None;
    }
    let object = |part: &str| match serde_json::from_slice(&decode_base64url(part)?) {
        Ok(Value::Object(members)) => Some(members),
        _ => None,
    };
    let header_members = object(header)?;
    let text = |name: &str| header_members.get(name).and_then(Value::as_str);
    if text("alg")? != "ES256" || text("typ")? != typ || header_members.contains_key("crit") {
        return None;
    }
    let id = text("kid")?;
    let key = published.iter().find(|key| key["kid"] == id)?;
    let mut point = vec![0x04];
    point.extend(decode_base64url(key["x"].as_str()?)?);
    point.extend(decode_base64url(key["y"].as_str()?)?);
    let signed = &token[..header.len() + 1 + claims.len()];
    UnparsedPublicKey::new(&ECDSA_P256_SHA256_FIXED, &point)
        .verify(signed.as_bytes(), &decode_base64url(signature)?)
        .ok()?;
    object(claims)
}
