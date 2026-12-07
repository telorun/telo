//! Codes made on the host: whoever sends one first, within 15 minutes, gets an admin's token. No Node twin.

use serde_json::json;
use telorun_deploy_protocol::shapes::Role;
use telorun_deploy_protocol::TokenKind;

use super::accounts::{owner, AccountRow};
use super::audit::{audit, Audited};
use super::caller::{system, Origin};
use super::tokens::{create_token, issue_secret, Grant, NewToken, TokenHost};
use crate::bounds::SIGN_IN_CODE_LIFE;
use crate::error::Failure;
use crate::instants::date;
use crate::store::{Store, Tx};
use crate::{in_write, values};

pub struct SignInCode {
    /// The whole code, shown once.
    pub code: String,
    pub expires_at: i64,
}

/// Makes a code, for a command on the host's machine.
pub async fn create_sign_in_code(store: &Store, host: &TokenHost) -> Result<SignInCode, Failure> {
    in_write!(store, tx => {
        let secret = issue_secret(&tx, TokenKind::SignInCode, host).await?;
        let expires_at = tx.now + SIGN_IN_CODE_LIFE;
        let values = values![&secret.hash, tx.now, expires_at];
        tx.run("INSERT INTO sign_in_codes (secret_hash, created_at, expires_at) VALUES (?, ?, ?)", values).await?;
        let actor = system();
        let entry = Audited {
            actor: &actor,
            action: "sign_in_code.created",
            target: None,
            project: None,
            metadata: json!({}),
        };
        audit(&tx, entry, &Origin::default()).await?;
        Ok(SignInCode { code: secret.token, expires_at })
    })
}

/// Whether a code could be redeemed now: made, unused and not over.
pub async fn live_code_exists(tx: &Tx<'_>) -> Result<bool, Failure> {
    tx.exists("SELECT 1 FROM sign_in_codes WHERE used_at IS NULL AND expires_at > ?", values![tx.now]).await
}

/// The token a code is worth; `None` for one that is used, old or unknown.
pub async fn exchange_sign_in_code(
    tx: &Tx<'_>,
    host: &TokenHost,
    secret_hash: &str,
    origin: &Origin,
) -> Result<Option<String>, Failure> {
    let sql = "UPDATE sign_in_codes SET used_at = ? WHERE secret_hash = ? AND used_at IS NULL AND expires_at > ?";
    if tx.run(sql, values![tx.now, secret_hash, tx.now]).await? == 0 {
        return Ok(None);
    }
    let created_by = system();
    let name = format!("Signed in {}", date(tx.now));
    let token = NewToken {
        name: &name,
        grant: Grant { role: Role::Admin, projects: None, stages: None },
        expires_at: None,
        created_by: &created_by,
        principal: None,
        trust_id: None,
    };
    let (secret, row) = create_token(tx, host, token).await?;
    let actor = serde_json::from_str(&row.principal_json)?;
    let entry = Audited {
        actor: &actor,
        action: "session.created",
        target: Some(("token", &row.id)),
        project: None,
        metadata: json!({ "by": "sign-in-code" }),
    };
    audit(tx, entry, origin).await?;
    Ok(Some(secret.token))
}

/// The owner a code signs in as at the sign-in page, the code used; `None` for one that is used, old or unknown.
pub async fn redeem_for_owner(tx: &Tx<'_>, secret_hash: &str) -> Result<Option<AccountRow>, Failure> {
    let sql = "UPDATE sign_in_codes SET used_at = ? WHERE secret_hash = ? AND used_at IS NULL AND expires_at > ?";
    if tx.run(sql, values![tx.now, secret_hash, tx.now]).await? == 0 {
        return Ok(None);
    }
    Ok(Some(owner(tx).await?))
}
