//! Authorizations in progress: an authorization code request on its way through the sign-in page, a device's
//! user code being verified there, and the devices that wait. All bounded by `AUTHORIZATIONS`. No Node twin.

use aws_lc_rs::digest::{digest, SHA256};
use telorun_deploy_protocol::encode_base64url;

use crate::bounds::{AUTHORIZATIONS, AUTHORIZATION_CODE_LIFE, AUTHORIZATION_LIFE, DEVICE_CODE_LIFE};
use crate::error::Failure;
use crate::protocol::refusal::Refusal;
use crate::random::{hex, new_own_id, random};
use crate::store::records::{insert, select_one};
use crate::store::Tx;
use crate::{record, values};

pub const AUTHORIZE: &str = "authorize";
pub const DEVICE: &str = "device";

record! {
    pub struct RequestRow of "oauth_requests" {
        id: String,
        kind: String,
        client_id: String,
        redirect_uri: Option<String>,
        state: Option<String>,
        code_challenge: Option<String>,
        dpop_jkt: Option<String>,
        resources_json: String,
        user_code: Option<String>,
        identity_state: Option<String>,
        identity_nonce: Option<String>,
        identity_verifier: Option<String>,
        account_id: Option<String>,
        consent_hash: Option<String>,
        code_hash: Option<String>,
        code_expires_at: Option<i64>,
        created_at: i64,
        expires_at: i64,
    }
}

record! {
    pub struct DeviceRow of "device_authorizations" {
        device_code_hash: String,
        user_code: String,
        client_id: String,
        resources_json: String,
        created_at: i64,
        expires_at: i64,
        polled_at: Option<i64>,
        account_id: Option<String>,
        approved_at: Option<i64>,
        denied_at: Option<i64>,
    }
}

/// A secret of 256 bits, unpadded base64url, and what is kept of it.
pub fn new_secret() -> Result<(String, String), Failure> {
    let secret = encode_base64url(&random::<32>()?);
    let hash = secret_hash(&secret);
    Ok((secret, hash))
}

pub fn secret_hash(secret: &str) -> String {
    hex(digest(&SHA256, secret.as_bytes()).as_ref())
}

/// PKCE's `S256`: the verifier's SHA-256, unpadded base64url.
pub fn s256(verifier: &str) -> String {
    encode_base64url(digest(&SHA256, verifier.as_bytes()).as_ref())
}

/// `overloaded` once the store holds as many authorizations in progress as it may.
async fn room(tx: &Tx<'_>) -> Result<(), Failure> {
    let sql = "SELECT (SELECT count(*) FROM oauth_requests WHERE expires_at > ?) + \
               (SELECT count(*) FROM device_authorizations WHERE expires_at > ?) AS held";
    let held: i64 = match tx.get(sql, values![tx.now, tx.now]).await? {
        Some(mut row) => row.take("held")?,
        None => 0,
    };
    if held >= AUTHORIZATIONS {
        return Err(Refusal::busy().into());
    }
    Ok(())
}

#[derive(Clone)]
pub struct NewRequest {
    pub kind: &'static str,
    pub client_id: String,
    pub redirect_uri: Option<String>,
    pub state: Option<String>,
    pub code_challenge: Option<String>,
    pub dpop_jkt: Option<String>,
    pub resources: Vec<String>,
    pub user_code: Option<String>,
}

pub async fn begin_request(tx: &Tx<'_>, request: NewRequest) -> Result<RequestRow, Failure> {
    room(tx).await?;
    let row = RequestRow {
        id: new_own_id("oar")?,
        kind: request.kind.to_owned(),
        client_id: request.client_id,
        redirect_uri: request.redirect_uri,
        state: request.state,
        code_challenge: request.code_challenge,
        dpop_jkt: request.dpop_jkt,
        resources_json: serde_json::to_string(&request.resources)?,
        user_code: request.user_code,
        identity_state: None,
        identity_nonce: None,
        identity_verifier: None,
        account_id: None,
        consent_hash: None,
        code_hash: None,
        code_expires_at: None,
        created_at: tx.now,
        expires_at: tx.now + AUTHORIZATION_LIFE,
    };
    insert(tx, &row, "").await?;
    Ok(row)
}

/// A request in progress whose code was not given yet.
pub async fn request_by_id(tx: &Tx<'_>, id: &str) -> Result<Option<RequestRow>, Failure> {
    select_one(tx, "WHERE id = ? AND expires_at > ? AND code_hash IS NULL", values![id, tx.now]).await
}

pub async fn request_by_identity_state(tx: &Tx<'_>, state: &str) -> Result<Option<RequestRow>, Failure> {
    select_one(tx, "WHERE identity_state = ? AND expires_at > ? AND code_hash IS NULL", values![state, tx.now]).await
}

pub async fn note_identity_round(
    tx: &Tx<'_>,
    id: &str,
    state: &str,
    nonce: &str,
    verifier: &str,
) -> Result<(), Failure> {
    let sql = "UPDATE oauth_requests SET identity_state = ?, identity_nonce = ?, identity_verifier = ? WHERE id = ?";
    tx.run(sql, values![state, nonce, verifier, id]).await?;
    Ok(())
}

/// The account signed in for a request; for a device's, the consent secret its later forms carry.
pub async fn signed_in(tx: &Tx<'_>, id: &str, account_id: &str) -> Result<String, Failure> {
    let (consent, hash) = new_secret()?;
    let sql = "UPDATE oauth_requests SET account_id = ?, consent_hash = ? WHERE id = ?";
    tx.run(sql, values![account_id, &hash, id]).await?;
    Ok(consent)
}

/// The authorization code of a request whose account signed in, good once for `AUTHORIZATION_CODE_LIFE`.
pub async fn issue_code(tx: &Tx<'_>, id: &str) -> Result<String, Failure> {
    let (code, hash) = new_secret()?;
    let sql = "UPDATE oauth_requests SET code_hash = ?, code_expires_at = ? WHERE id = ?";
    tx.run(sql, values![&hash, tx.now + AUTHORIZATION_CODE_LIFE, id]).await?;
    Ok(code)
}

/// The request a code was given for, taken: a code works once.
pub async fn take_code(tx: &Tx<'_>, code: &str) -> Result<Option<RequestRow>, Failure> {
    let hash = secret_hash(code);
    let row: Option<RequestRow> = select_one(tx, "WHERE code_hash = ?", values![&hash]).await?;
    let Some(row) = row else { return Ok(None) };
    tx.run("DELETE FROM oauth_requests WHERE id = ?", values![&row.id]).await?;
    Ok(row.code_expires_at.is_some_and(|at| at > tx.now).then_some(row))
}

pub async fn end_request(tx: &Tx<'_>, id: &str) -> Result<(), Failure> {
    tx.run("DELETE FROM oauth_requests WHERE id = ?", values![id]).await?;
    Ok(())
}

/// Letters of a user code: no vowel, so it spells nothing, and none mistaken for another.
const USER_CODE_LETTERS: &[u8] = b"BCDFGHJKLMNPQRSTVWXZ";

/// A user code as a person writes it: its letters, uppercase, without what separates them.
pub fn normalized_user_code(text: &str) -> Option<String> {
    let code: String = text.chars().filter(|letter| !matches!(letter, '-' | ' ')).collect::<String>().to_uppercase();
    (code.len() == 8 && code.bytes().all(|letter| USER_CODE_LETTERS.contains(&letter))).then_some(code)
}

pub fn shown_user_code(code: &str) -> String {
    format!("{}-{}", &code[..4.min(code.len())], &code[4.min(code.len())..])
}

/// A device's authorization: the device code (shown once) and the user code.
pub async fn begin_device(tx: &Tx<'_>, client_id: &str, resources: &[String]) -> Result<(String, DeviceRow), Failure> {
    room(tx).await?;
    let (device_code, hash) = new_secret()?;
    let letters = random::<8>()?;
    let user_code: String = letters
        .iter()
        .map(|byte| char::from(USER_CODE_LETTERS[usize::from(*byte) % USER_CODE_LETTERS.len()]))
        .collect();
    let row = DeviceRow {
        device_code_hash: hash,
        user_code,
        client_id: client_id.to_owned(),
        resources_json: serde_json::to_string(resources)?,
        created_at: tx.now,
        expires_at: tx.now + DEVICE_CODE_LIFE,
        polled_at: None,
        account_id: None,
        approved_at: None,
        denied_at: None,
    };
    insert(tx, &row, "").await?;
    Ok((device_code, row))
}

pub async fn device_by_code(tx: &Tx<'_>, device_code: &str) -> Result<Option<DeviceRow>, Failure> {
    select_one(tx, "WHERE device_code_hash = ?", values![secret_hash(device_code)]).await
}

/// A device that waits for its user code, by that code.
pub async fn waiting_device(tx: &Tx<'_>, user_code: &str) -> Result<Option<DeviceRow>, Failure> {
    let of = "WHERE user_code = ? AND expires_at > ? AND approved_at IS NULL AND denied_at IS NULL";
    select_one(tx, of, values![user_code, tx.now]).await
}

pub async fn decide_device(tx: &Tx<'_>, user_code: &str, account_id: &str, approved: bool) -> Result<bool, Failure> {
    let column = if approved { "approved_at" } else { "denied_at" };
    let sql = format!(
        "UPDATE device_authorizations SET account_id = ?, {column} = ? WHERE user_code = ? AND expires_at > ? \
         AND approved_at IS NULL AND denied_at IS NULL"
    );
    Ok(tx.run(&sql, values![account_id, tx.now, user_code, tx.now]).await? == 1)
}

pub async fn note_poll(tx: &Tx<'_>, hash: &str) -> Result<(), Failure> {
    tx.run("UPDATE device_authorizations SET polled_at = ? WHERE device_code_hash = ?", values![tx.now, hash]).await?;
    Ok(())
}

pub async fn end_device(tx: &Tx<'_>, hash: &str) -> Result<(), Failure> {
    tx.run("DELETE FROM device_authorizations WHERE device_code_hash = ?", values![hash]).await?;
    Ok(())
}

/// What maintenance forgets: authorizations whose time is over, and set-password links nobody can use.
pub async fn forget_ended(tx: &Tx<'_>) -> Result<(), Failure> {
    tx.run("DELETE FROM oauth_requests WHERE expires_at <= ?", values![tx.now]).await?;
    tx.run("DELETE FROM device_authorizations WHERE expires_at <= ?", values![tx.now]).await?;
    tx.run("DELETE FROM account_invites WHERE expires_at <= ?", values![tx.now]).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_user_code_is_read_however_it_is_written() {
        assert_eq!(normalized_user_code("bcdf-ghjk"), Some("BCDFGHJK".to_owned()));
        assert_eq!(normalized_user_code("BCDF GHJK"), Some("BCDFGHJK".to_owned()));
        assert_eq!(normalized_user_code("BCDF-GHJA"), None);
        assert_eq!(normalized_user_code("BCDF"), None);
        assert_eq!(shown_user_code("BCDFGHJK"), "BCDF-GHJK");
        // RFC 7636, appendix B.
        assert_eq!(s256("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
    }
}
