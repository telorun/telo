//! Deploy tokens: made, recognized, listed and ended. No Node twin.

use aws_lc_rs::digest::{digest, SHA256};
use telorun_deploy_protocol::shapes::{KnownRole, Principal, PrincipalType, Role, Token};
use telorun_deploy_protocol::{
    decode_base64url, decode_token, encode_base64url, encode_token, IdKind, TokenContent, TokenKind,
};

use super::caller::{Caller, Credential};
use crate::bounds::{TOKEN_UNUSED, TOKEN_USE_PRECISION};
use crate::certificate_authority::token_ca;
use crate::error::Failure;
use crate::instants::{instant, instant_or_null};
use crate::random::{hex, new_id, random};
use crate::store::records::{insert, select, select_one, Record};
use crate::store::{Tx, Value};
use crate::{record, values};

/// What every token this host issues carries.
#[derive(Debug, Clone)]
pub struct TokenHost {
    pub address: String,
    /// Whether a public authority can vouch for the address, by its name.
    pub vouched: bool,
}

/// A secret just made: the token is shown once and kept nowhere.
pub struct IssuedSecret {
    pub token: String,
    pub hash: String,
}

/// What is kept of a secret.
fn hash_of(secret: &str) -> Option<String> {
    Some(hex(digest(&SHA256, &decode_base64url(secret)?).as_ref()))
}

/// A token's `ca` is the store's, read at each issue, so that every replica's are one.
pub async fn issue_secret(tx: &Tx<'_>, kind: TokenKind, host: &TokenHost) -> Result<IssuedSecret, Failure> {
    let secret = encode_base64url(&random::<32>()?);
    let hash = hash_of(&secret).ok_or_else(|| Failure::internal("a secret cannot be hashed"))?;
    let content = TokenContent { kind, address: host.address.clone(), ca: token_ca(tx, host.vouched).await?, secret };
    let token = encode_token(&content).map_err(|error| Failure::internal(error.to_string()))?;
    Ok(IssuedSecret { token, hash })
}

/// The hash of a token of this host and kind; `None` for anything else.
pub fn hash_of_ours(text: &str, kind: TokenKind, address: &str) -> Option<String> {
    let content = decode_token(text).ok().filter(|content| content.kind == kind && content.address == address)?;
    hash_of(&content.secret)
}

record! {
    pub struct TokenRow of "tokens" {
        id: String,
        name: String,
        role: String,
        project_ids_json: Option<String>,
        stage_ids_json: Option<String>,
        secret_hash: String,
        principal_json: String,
        trust_id: Option<String>,
        created_by_json: String,
        created_at: i64,
        last_used_at: Option<i64>,
        expires_at: Option<i64>,
    }
}

/// What holds of a token that works, as SQL over `tokens`; its values are [`living_values`].
pub const LIVING: &str = "(expires_at IS NULL OR expires_at > ?) AND coalesce(last_used_at, created_at) > ?";

pub fn living_values(now: i64) -> Vec<Value> {
    values![now, now - TOKEN_UNUSED]
}

/// What a token may reach and do.
#[derive(Debug, Clone)]
pub struct Grant {
    pub role: Role,
    pub projects: Option<Vec<String>>,
    pub stages: Option<Vec<String>>,
}

pub struct NewToken<'a> {
    pub name: &'a str,
    pub grant: Grant,
    pub expires_at: Option<i64>,
    pub created_by: &'a Principal,
    /// Who it stands for, when that is not the token itself.
    pub principal: Option<Principal>,
    pub trust_id: Option<&'a str>,
}

pub async fn create_token(
    tx: &Tx<'_>,
    host: &TokenHost,
    token: NewToken<'_>,
) -> Result<(IssuedSecret, TokenRow), Failure> {
    let secret = issue_secret(tx, TokenKind::Deploy, host).await?;
    let id = new_id(IdKind::Token)?;
    let principal = token.principal.unwrap_or_else(|| Principal {
        r#type: PrincipalType::Token,
        id: id.clone(),
        name: Some(token.name.to_owned()),
    });
    let row = TokenRow {
        id,
        name: token.name.to_owned(),
        role: token.grant.role.as_str().to_owned(),
        project_ids_json: ids_json(token.grant.projects.as_deref())?,
        stage_ids_json: ids_json(token.grant.stages.as_deref())?,
        secret_hash: secret.hash.clone(),
        principal_json: serde_json::to_string(&principal)?,
        trust_id: token.trust_id.map(str::to_owned),
        created_by_json: serde_json::to_string(token.created_by)?,
        created_at: tx.now,
        last_used_at: None,
        expires_at: token.expires_at,
    };
    insert(tx, &row, "").await?;
    Ok((secret, row))
}

pub fn ids_json(ids: Option<&[String]>) -> Result<Option<String>, Failure> {
    Ok(ids.map(serde_json::to_string).transpose()?)
}

pub fn ids_of(json: Option<&str>) -> Result<Option<Vec<String>>, Failure> {
    Ok(json.map(serde_json::from_str).transpose()?)
}

pub fn role_of(text: &str) -> Result<Role, Failure> {
    text.parse().map_err(|_| Failure::internal("a stored role is none"))
}

/// Who a token stands for, and whether its use is to be recorded; `None` for one that does not work.
pub async fn caller_of(tx: &Tx<'_>, secret_hash: &str) -> Result<Option<(Caller, bool)>, Failure> {
    let mut values = values![secret_hash];
    values.extend(living_values(tx.now));
    let row = select_one::<TokenRow>(tx, &format!("WHERE secret_hash = ? AND {LIVING}"), values).await?;
    let Some(row) = row else { return Ok(None) };
    let record_use = row.last_used_at.is_none_or(|at| tx.now - at >= TOKEN_USE_PRECISION);
    let caller = Caller {
        token_id: row.id,
        credential: Credential::Token,
        principal: serde_json::from_str(&row.principal_json)?,
        role: role_of(&row.role)?,
        projects: ids_of(row.project_ids_json.as_deref())?,
        stages: ids_of(row.stage_ids_json.as_deref())?,
        expires_at: row.expires_at,
    };
    Ok(Some((caller, record_use)))
}

/// Whether a token still works, inside the transaction it is about to decide.
pub async fn is_living(tx: &Tx<'_>, id: &str) -> Result<bool, Failure> {
    let mut values = values![id];
    values.extend(living_values(tx.now));
    tx.exists(&format!("SELECT 1 AS living FROM tokens WHERE id = ? AND {LIVING}"), values).await
}

pub async fn record_use(tx: &Tx<'_>, id: &str) -> Result<(), Failure> {
    tx.run("UPDATE tokens SET last_used_at = ? WHERE id = ?", values![tx.now, id]).await?;
    let trusts = "UPDATE trusts SET last_used_at = ? WHERE id = (SELECT trust_id FROM tokens WHERE id = ?)";
    tx.run(trusts, values![tx.now, id]).await?;
    Ok(())
}

/// The tokens people made, newest first; those a trust issued are its own.
pub async fn list_tokens(tx: &Tx<'_>, after: Option<(i64, &str)>, limit: i64) -> Result<Vec<TokenRow>, Failure> {
    let mut values = living_values(tx.now);
    let mut rest = format!("WHERE trust_id IS NULL AND {LIVING}");
    if let Some((created_at, id)) = after {
        rest.push_str(" AND (created_at < ? OR (created_at = ? AND id < ?))");
        values.extend(values![created_at, created_at, id]);
    }
    rest.push_str(" ORDER BY created_at DESC, id DESC LIMIT ?");
    values.push(limit.into());
    select(tx, &rest, values).await
}

/// Ends a token people made; `None` when there is none.
pub async fn revoke_token(tx: &Tx<'_>, id: &str) -> Result<Option<TokenRow>, Failure> {
    let mut values = values![id];
    values.extend(living_values(tx.now));
    let rest = format!("WHERE id = ? AND trust_id IS NULL AND {LIVING}");
    let row = select_one::<TokenRow>(tx, &rest, values).await?;
    if row.is_some() {
        tx.run(&format!("DELETE FROM {} WHERE id = ?", TokenRow::TABLE), values![id]).await?;
    }
    Ok(row)
}

pub fn token_view(row: &TokenRow) -> Result<Token, Failure> {
    Ok(Token {
        id: row.id.clone(),
        name: row.name.clone(),
        role: KnownRole::from(row.role.as_str()),
        projects: ids_of(row.project_ids_json.as_deref())?,
        stages: ids_of(row.stage_ids_json.as_deref())?,
        created_by: serde_json::from_str(&row.created_by_json)?,
        created_at: instant(row.created_at),
        last_used_at: instant_or_null(row.last_used_at),
        expires_at: instant_or_null(row.expires_at),
    })
}
