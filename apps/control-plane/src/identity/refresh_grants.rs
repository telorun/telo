//! A sign-in's refresh token: DPoP-bound and never rotated, so concurrent refreshes never race; it ends 14 days
//! after its last use, 90 days after its sign-in, and when it is revoked. No Node twin.

use serde_json::json;
use telorun_deploy_protocol::TokenKind;

use super::accounts::{account_by_id, audited, grant_of, AccountRow};
use super::tokens::{issue_secret, Grant, TokenHost};
use crate::bounds::{REFRESH_ABSOLUTE, REFRESH_IDLE, REFRESH_USE_PRECISION};
use crate::error::Failure;
use crate::random::new_own_id;
use crate::store::records::{insert, select_one};
use crate::store::{Tx, Value};
use crate::{record, values};

record! {
    pub struct RefreshGrantRow of "refresh_grants" {
        id: String,
        account_id: String,
        secret_hash: String,
        client_id: String,
        jkt: String,
        origin: Option<String>,
        created_at: i64,
        last_used_at: i64,
        expires_at: i64,
    }
}

/// What holds of a grant that works, as SQL over `refresh_grants`; its values are [`living_values`].
const LIVING: &str = "expires_at > ? AND last_used_at > ?";

fn living_values(now: i64) -> Vec<Value> {
    values![now, now - REFRESH_IDLE]
}

/// A new sign-in of `account`, bound to the key `jkt` names: its refresh token, shown once.
pub async fn create_grant(
    tx: &Tx<'_>,
    host: &TokenHost,
    account: &AccountRow,
    client_id: &str,
    jkt: &str,
    origin: Option<&str>,
) -> Result<(String, RefreshGrantRow), Failure> {
    let secret = issue_secret(tx, TokenKind::Refresh, host).await?;
    let row = RefreshGrantRow {
        id: new_own_id("grt")?,
        account_id: account.id.clone(),
        secret_hash: secret.hash,
        client_id: client_id.to_owned(),
        jkt: jkt.to_owned(),
        origin: origin.map(str::to_owned),
        created_at: tx.now,
        last_used_at: tx.now,
        expires_at: tx.now + REFRESH_ABSOLUTE,
    };
    insert(tx, &row, "").await?;
    tx.run("UPDATE accounts SET last_sign_in_at = ? WHERE id = ?", values![tx.now, &account.id]).await?;
    audited(tx, "session.created", account, json!({ "grantId": row.id, "clientId": client_id })).await?;
    Ok((secret.token, row))
}

/// The living grant a refresh token is of.
pub async fn grant_by_secret(tx: &Tx<'_>, secret_hash: &str) -> Result<Option<RefreshGrantRow>, Failure> {
    let mut values = values![secret_hash];
    values.extend(living_values(tx.now));
    select_one(tx, &format!("WHERE secret_hash = ? AND {LIVING}"), values).await
}

pub async fn grant_by_id(tx: &Tx<'_>, id: &str) -> Result<Option<RefreshGrantRow>, Failure> {
    let mut values = values![id];
    values.extend(living_values(tx.now));
    select_one(tx, &format!("WHERE id = ? AND {LIVING}"), values).await
}

/// The account of a living sign-in, and what it may do now; `None` where either is gone.
pub async fn grant_of_sign_in(tx: &Tx<'_>, id: &str) -> Result<Option<(AccountRow, Grant)>, Failure> {
    let Some(grant) = grant_by_id(tx, id).await? else { return Ok(None) };
    let Some(account) = account_by_id(tx, &grant.account_id).await? else { return Ok(None) };
    Ok(grant_of(tx, &account).await?.map(|granted| (account, granted)))
}

/// Records a use, as precisely as `REFRESH_USE_PRECISION`; the token stays as it is.
pub async fn record_use(tx: &Tx<'_>, grant: &RefreshGrantRow) -> Result<(), Failure> {
    if tx.now - grant.last_used_at >= REFRESH_USE_PRECISION {
        tx.run("UPDATE refresh_grants SET last_used_at = ? WHERE id = ?", values![tx.now, &grant.id]).await?;
    }
    Ok(())
}

/// Ends a sign-in; whether there was one.
pub async fn revoke_grant(tx: &Tx<'_>, id: &str) -> Result<bool, Failure> {
    Ok(tx.run("DELETE FROM refresh_grants WHERE id = ?", values![id]).await? > 0)
}

/// Ends every sign-in of an account.
pub async fn revoke_account_grants(tx: &Tx<'_>, account_id: &str) -> Result<u64, Failure> {
    tx.run("DELETE FROM refresh_grants WHERE account_id = ?", values![account_id]).await
}

/// Ends every sign-in a page origin was given.
pub async fn revoke_origin_grants(tx: &Tx<'_>, origin: &str) -> Result<u64, Failure> {
    tx.run("DELETE FROM refresh_grants WHERE origin = ?", values![origin]).await
}

/// What maintenance forgets: sign-ins that ended by themselves.
pub async fn forget_ended(tx: &Tx<'_>) -> Result<(), Failure> {
    tx.run(&format!("DELETE FROM refresh_grants WHERE NOT ({LIVING})"), living_values(tx.now)).await?;
    Ok(())
}
