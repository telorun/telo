//! Accounts of people: the owner a sign-in code signs in as, those `users add` made, and those a trust admitted at
//! a sign-in through the identity provider. No Node twin.

use serde_json::{json, Map, Value};
use telorun_deploy_protocol::shapes::{Principal, PrincipalType, Role};
use telorun_deploy_protocol::TokenKind;

use super::audit::{audit, Audited};
use super::caller::{system, Origin};
use super::refresh_grants::revoke_account_grants;
use super::tokens::{ids_json, ids_of, issue_secret, role_of, Grant, TokenHost};
use super::trusts::{matching_trust, trust_grant};
use crate::bounds::{EMAIL_BYTES, INVITE_LIFE};
use crate::error::Failure;
use crate::random::new_own_id;
use crate::record;
use crate::store::records::{by_id, insert, select, select_one};
use crate::store::Tx;
use crate::values;

pub const OWNER: &str = "owner";
pub const PASSWORD: &str = "password";
pub const FEDERATED: &str = "federated";

record! {
    pub struct AccountRow of "accounts" {
        id: String,
        kind: String,
        email: Option<String>,
        role: String,
        project_ids_json: Option<String>,
        stage_ids_json: Option<String>,
        password_sealed: Option<Vec<u8>>,
        password_salt: Option<Vec<u8>>,
        password_iterations: Option<i64>,
        password_set_at: Option<i64>,
        issuer: Option<String>,
        subject: Option<String>,
        claims_json: Option<String>,
        failed_sign_ins: i64,
        sign_in_wait_until: Option<i64>,
        failed_user_codes: i64,
        user_code_wait_until: Option<i64>,
        created_at: i64,
        last_sign_in_at: Option<i64>,
    }
}

impl AccountRow {
    fn new(id: String, kind: &str, role: Role, now: i64) -> Self {
        Self {
            id,
            kind: kind.to_owned(),
            email: None,
            role: role.as_str().to_owned(),
            project_ids_json: None,
            stage_ids_json: None,
            password_sealed: None,
            password_salt: None,
            password_iterations: None,
            password_set_at: None,
            issuer: None,
            subject: None,
            claims_json: None,
            failed_sign_ins: 0,
            sign_in_wait_until: None,
            failed_user_codes: 0,
            user_code_wait_until: None,
            created_at: now,
            last_sign_in_at: None,
        }
    }

    /// What it is called: its email, the owner, or whom the identity provider named.
    pub fn name(&self) -> String {
        match (&self.email, self.kind.as_str()) {
            (Some(email), _) => email.clone(),
            (None, OWNER) => OWNER.to_owned(),
            (None, _) => self.subject.clone().unwrap_or_default(),
        }
    }

    pub fn principal(&self) -> Principal {
        Principal { r#type: PrincipalType::User, id: self.id.clone(), name: Some(self.name()) }
    }
}

/// An email as accounts are told by: trimmed and lowercase; `None` for what is no email.
pub fn normalized_email(text: &str) -> Option<String> {
    let email = text.trim().to_lowercase();
    let (local, domain) = email.split_once('@')?;
    let fits = !local.is_empty()
        && domain.contains('.')
        && !domain.starts_with('.')
        && !domain.ends_with('.')
        && !domain.contains('@')
        && email.len() <= EMAIL_BYTES
        && !email.chars().any(|letter| letter.is_whitespace() || letter.is_control());
    fits.then_some(email)
}

pub async fn account_by_email(tx: &Tx<'_>, email: &str) -> Result<Option<AccountRow>, Failure> {
    select_one(tx, "WHERE email = ?", values![email]).await
}

pub async fn account_by_id(tx: &Tx<'_>, id: &str) -> Result<Option<AccountRow>, Failure> {
    by_id(tx, id).await
}

/// What an account may do now: the owner everything, an account `users add` made its own grant, one a trust
/// admitted that trust's while its claims still meet one; `None` for none.
pub async fn grant_of(tx: &Tx<'_>, account: &AccountRow) -> Result<Option<Grant>, Failure> {
    match account.kind.as_str() {
        OWNER => Ok(Some(Grant { role: Role::Admin, projects: None, stages: None })),
        FEDERATED => {
            let (Some(issuer), Some(claims)) = (&account.issuer, &account.claims_json) else { return Ok(None) };
            let claims: Map<String, Value> = serde_json::from_str(claims)?;
            matching_trust(tx, issuer, &claims).await?.as_ref().map(trust_grant).transpose()
        }
        _ => Ok(Some(Grant {
            role: role_of(&account.role)?,
            projects: ids_of(account.project_ids_json.as_deref())?,
            stages: ids_of(account.stage_ids_json.as_deref())?,
        })),
    }
}

/// Whether anyone may sign in with a password: an account `users add` made, whose link may still be unused. The
/// owner (made by a sign-in code) and a federated account have none.
pub async fn password_sign_in_exists(tx: &Tx<'_>) -> Result<bool, Failure> {
    tx.exists("SELECT 1 FROM accounts WHERE kind = ?", values![PASSWORD]).await
}

/// The owner, made by the first transaction that asks: replicas agree on one.
pub async fn owner(tx: &Tx<'_>) -> Result<AccountRow, Failure> {
    if let Some(owner) = select_one::<AccountRow>(tx, "WHERE kind = ?", values![OWNER]).await? {
        return Ok(owner);
    }
    let row = AccountRow::new(new_own_id("acc")?, OWNER, Role::Admin, tx.now);
    insert(tx, &row, "").await?;
    Ok(row)
}

/// A new account of `users add`; `Err` naming why it is not made.
pub async fn add_account(tx: &Tx<'_>, email: &str, grant: &Grant) -> Result<Result<AccountRow, String>, Failure> {
    if account_by_email(tx, email).await?.is_some() {
        return Ok(Err(format!(
            "{email} has an account already; `telo-control-plane users reset {email}` prints another set-password link"
        )));
    }
    let mut row = AccountRow::new(new_own_id("acc")?, PASSWORD, grant.role, tx.now);
    row.email = Some(email.to_owned());
    row.project_ids_json = ids_json(grant.projects.as_deref())?;
    row.stage_ids_json = ids_json(grant.stages.as_deref())?;
    insert(tx, &row, "").await?;
    audited(tx, "account.created", &row, json!({ "role": row.role })).await?;
    Ok(Ok(row))
}

/// A single-use set-password link's token, good for `INVITE_LIFE`; any link before it no longer works.
pub async fn invite(tx: &Tx<'_>, host: &TokenHost, account: &AccountRow) -> Result<(String, i64), Failure> {
    tx.run("DELETE FROM account_invites WHERE account_id = ?", values![&account.id]).await?;
    let secret = issue_secret(tx, TokenKind::Invite, host).await?;
    let expires_at = tx.now + INVITE_LIFE;
    let sql = "INSERT INTO account_invites (secret_hash, account_id, created_at, expires_at) VALUES (?, ?, ?, ?)";
    tx.run(sql, values![&secret.hash, &account.id, tx.now, expires_at]).await?;
    audited(tx, "account.invited", account, json!({})).await?;
    Ok((secret.token, expires_at))
}

/// The account a link is for, while it is unused and young; it is used by the write that sets the password.
pub async fn invited(tx: &Tx<'_>, secret_hash: &str) -> Result<Option<AccountRow>, Failure> {
    let row = tx
        .get(
            "SELECT account_id FROM account_invites WHERE secret_hash = ? AND used_at IS NULL AND expires_at > ?",
            values![secret_hash, tx.now],
        )
        .await?;
    let Some(mut row) = row else { return Ok(None) };
    account_by_id(tx, &row.take::<String>("account_id")?).await
}

/// Uses a link: whether it was still unused and young.
pub async fn use_invite(tx: &Tx<'_>, secret_hash: &str) -> Result<bool, Failure> {
    let sql = "UPDATE account_invites SET used_at = ? WHERE secret_hash = ? AND used_at IS NULL AND expires_at > ?";
    Ok(tx.run(sql, values![tx.now, secret_hash, tx.now]).await? == 1)
}

/// Removes an account, the sign-ins it holds with it. Sessions and shares it owns are deleted first.
pub async fn remove_account(tx: &Tx<'_>, account: &AccountRow) -> Result<(), Failure> {
    crate::model::sessions::stop_all_of_owner(tx, &account.id).await?;
    crate::model::shares::delete_all_of_owner(tx, &account.id).await?;
    tx.run("DELETE FROM accounts WHERE id = ?", values![&account.id]).await?;
    audited(tx, "account.removed", account, json!({})).await
}

/// How an account signs in, for `users list`.
pub async fn sign_in_state(tx: &Tx<'_>, account: &AccountRow) -> Result<String, Failure> {
    if account.kind == OWNER {
        return Ok("sign-in code".to_owned());
    }
    if account.password_set_at.is_some() {
        return Ok("password set".to_owned());
    }
    if let (FEDERATED, Some(issuer)) = (account.kind.as_str(), &account.issuer) {
        return Ok(format!("signs in through {issuer}"));
    }
    let live = "SELECT 1 AS live FROM account_invites WHERE account_id = ? AND used_at IS NULL AND expires_at > ?";
    Ok(match tx.exists(live, values![&account.id, tx.now]).await? {
        true => "invited".to_owned(),
        false => "invited, link expired".to_owned(),
    })
}

pub async fn list_accounts(tx: &Tx<'_>) -> Result<Vec<AccountRow>, Failure> {
    select(tx, "ORDER BY kind = 'owner' DESC, email, created_at, id", values![]).await
}

pub async fn audited(tx: &Tx<'_>, action: &'static str, account: &AccountRow, metadata: Value) -> Result<(), Failure> {
    let actor = system();
    let entry = Audited { actor: &actor, action, target: Some(("account", &account.id)), project: None, metadata };
    audit(tx, entry, &Origin::default()).await
}

/// The account an identity provider's user signs in as: the one bound to their `(iss, sub)` (a trust's account
/// while a trust still matches its claims), else the account `users add` made for their verified email, else a
/// new one when a trust matches; `None` when nobody of this control plane is them.
pub async fn federated_account(
    tx: &Tx<'_>,
    issuer: &str,
    claims: &Map<String, Value>,
) -> Result<Option<AccountRow>, Failure> {
    let Some(subject) = claims.get("sub").and_then(Value::as_str) else { return Ok(None) };
    let claims_json = serde_json::to_string(claims)?;
    let bound = select_one::<AccountRow>(tx, "WHERE issuer = ? AND subject = ?", values![issuer, subject]).await?;
    if let Some(mut account) = bound {
        if account.kind == FEDERATED {
            tx.run("UPDATE accounts SET claims_json = ? WHERE id = ?", values![&claims_json, &account.id]).await?;
            account.claims_json = Some(claims_json);
            if grant_of(tx, &account).await?.is_none() {
                revoke_account_grants(tx, &account.id).await?;
                return Ok(None);
            }
        }
        return Ok(Some(account));
    }
    let verified = claims.get("email_verified").and_then(Value::as_bool) == Some(true);
    let email = claims.get("email").and_then(Value::as_str).filter(|_| verified).and_then(normalized_email);
    if let Some(email) = &email {
        if let Some(mut account) = account_by_email(tx, email).await? {
            if account.kind == PASSWORD && account.issuer.is_none() {
                let sql = "UPDATE accounts SET issuer = ?, subject = ? WHERE id = ?";
                tx.run(sql, values![issuer, subject, &account.id]).await?;
                (account.issuer, account.subject) = (Some(issuer.to_owned()), Some(subject.to_owned()));
                return Ok(Some(account));
            }
        }
    }
    let Some(trust) = matching_trust(tx, issuer, claims).await? else { return Ok(None) };
    let mut row = AccountRow::new(new_own_id("acc")?, FEDERATED, role_of(&trust.role)?, tx.now);
    if let Some(email) = email {
        if account_by_email(tx, &email).await?.is_none() {
            row.email = Some(email);
        }
    }
    (row.issuer, row.subject, row.claims_json) = (Some(issuer.to_owned()), Some(subject.to_owned()), Some(claims_json));
    insert(tx, &row, "").await?;
    audited(tx, "account.created", &row, json!({ "issuer": issuer, "trustId": trust.id })).await?;
    Ok(Some(row))
}

/// A change of the host's own, made on its machine.
pub async fn audited_host(tx: &Tx<'_>, action: &'static str, metadata: Value) -> Result<(), Failure> {
    let actor = system();
    audit(tx, Audited { actor: &actor, action, target: None, project: None, metadata }, &Origin::default()).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_email_is_told_by_its_lowercase_form() {
        assert_eq!(normalized_email(" Ana@Example.com "), Some("ana@example.com".to_owned()));
        for not in ["ana", "@example.com", "ana@example", "ana@.com", "a na@example.com", "ana@example.com."] {
            assert_eq!(normalized_email(not), None, "{not}");
        }
    }
}
