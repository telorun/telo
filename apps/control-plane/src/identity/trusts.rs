//! Issuers whose identity tokens are trusted to deploy. No Node twin.

use std::collections::BTreeMap;

use serde_json::json;
use telorun_deploy_protocol::shapes::{CreateTrust, KnownRole, Principal, PrincipalType, Trust, TrustType};
use telorun_deploy_protocol::IdKind;

use super::audit::{audit, Audited};
use super::caller::Origin;
use super::issuer_keys::{IssuerKeys, IssuerSource, IssuerUnavailable, VerificationFailure};
use super::jwt::{verify_claims, verify_named, TokenRefusal, UnverifiedToken};
use super::tokens::{create_token, ids_json, ids_of, role_of, Grant, NewToken, TokenHost};
use crate::bounds::WORKLOAD_TOKEN_LIFE;
use crate::error::Failure;
use crate::instants::{instant, instant_or_null};
use crate::random::new_id;
use crate::store::records::{by_id, insert, select};
use crate::store::{Store, Tx};
use crate::{in_read, record, values};

const GITHUB_ISSUER: &str = "https://token.actions.githubusercontent.com";
/// What a GitHub trust is bound to at its first use: the repository and its owner, which a name of theirs may be
/// handed on from.
const GITHUB_IDS: [&str; 2] = ["repository_id", "repository_owner_id"];

record! {
    pub struct TrustRow of "trusts" {
        id: String,
        name: String,
        /// As `TrustType` writes it.
        kind: String,
        issuer: String,
        claims_json: String,
        jwks_json: Option<String>,
        ca: Option<String>,
        role: String,
        project_ids_json: Option<String>,
        stage_ids_json: Option<String>,
        created_by_json: String,
        created_at: i64,
        last_used_at: Option<i64>,
    }
}

type Claims = BTreeMap<String, Vec<String>>;

pub async fn create_trust(tx: &Tx<'_>, choice: CreateTrust, created_by: &Principal) -> Result<TrustRow, Failure> {
    let id = new_id(IdKind::Trust)?;
    let created_by_json = serde_json::to_string(created_by)?;
    let row = match choice {
        CreateTrust::Github(trust) => {
            let mut claims = Claims::from([("repository".to_owned(), vec![trust.repository])]);
            let optional = [("ref", trust.r#ref), ("environment", trust.environment)];
            claims.extend(optional.into_iter().filter_map(|(name, value)| Some((name.to_owned(), vec![value?]))));
            TrustRow {
                id,
                name: trust.name,
                kind: TrustType::Github.as_str().to_owned(),
                issuer: trust.issuer.unwrap_or_else(|| GITHUB_ISSUER.to_owned()),
                claims_json: serde_json::to_string(&claims)?,
                jwks_json: None,
                ca: None,
                role: trust.role.as_str().to_owned(),
                project_ids_json: ids_json(trust.projects.as_deref())?,
                stage_ids_json: ids_json(trust.stages.as_deref())?,
                created_by_json,
                created_at: tx.now,
                last_used_at: None,
            }
        }
        CreateTrust::Oidc(trust) => TrustRow {
            id,
            name: trust.name,
            kind: TrustType::Oidc.as_str().to_owned(),
            issuer: trust.issuer,
            claims_json: serde_json::to_string(&trust.claims)?,
            jwks_json: trust.jwks.as_ref().map(serde_json::to_string).transpose()?,
            ca: trust.ca,
            role: trust.role.as_str().to_owned(),
            project_ids_json: ids_json(trust.projects.as_deref())?,
            stage_ids_json: ids_json(trust.stages.as_deref())?,
            created_by_json,
            created_at: tx.now,
            last_used_at: None,
        },
    };
    insert(tx, &row, "").await?;
    Ok(row)
}

/// The trusts, newest first.
pub async fn list_trusts(tx: &Tx<'_>, after: Option<(i64, &str)>, limit: i64) -> Result<Vec<TrustRow>, Failure> {
    let (mut rest, mut values) = (String::new(), values![]);
    if let Some((created_at, id)) = after {
        rest.push_str("WHERE created_at < ? OR (created_at = ? AND id < ?) ");
        values.extend(values![created_at, created_at, id]);
    }
    rest.push_str("ORDER BY created_at DESC, id DESC LIMIT ?");
    values.push(limit.into());
    select(tx, &rest, values).await
}

/// Ends a trust, and with it the tokens obtained by it; `None` when there is none.
pub async fn delete_trust(tx: &Tx<'_>, id: &str) -> Result<Option<TrustRow>, Failure> {
    let row = by_id::<TrustRow>(tx, id).await?;
    if row.is_some() {
        tx.run("DELETE FROM trusts WHERE id = ?", values![id]).await?;
    }
    Ok(row)
}

pub fn trust_view(row: &TrustRow) -> Result<Trust, Failure> {
    Ok(Trust {
        id: row.id.clone(),
        name: row.name.clone(),
        r#type: TrustType::from(row.kind.as_str()),
        issuer: row.issuer.clone(),
        claims: serde_json::from_str(&row.claims_json)?,
        role: KnownRole::from(row.role.as_str()),
        projects: ids_of(row.project_ids_json.as_deref())?,
        stages: ids_of(row.stage_ids_json.as_deref())?,
        created_by: serde_json::from_str(&row.created_by_json)?,
        created_at: instant(row.created_at),
        last_used_at: instant_or_null(row.last_used_at),
    })
}

/// The trust an identity token meets, whom the token is of and, for a GitHub trust, what it is bound to.
pub struct Match {
    pub trust_id: String,
    pub subject: String,
    pub github: Option<GithubRepository>,
}

/// A GitHub token's repository: its name as GitHub spells it, and the ids of the repository and its owner.
pub struct GithubRepository {
    name: String,
    ids: [String; 2],
}

pub enum TrustFailure {
    Failure(Failure),
    /// An issuer's keys could not be had, and no trust that could be judged admits the token.
    Unavailable(IssuerUnavailable),
}

impl From<Failure> for TrustFailure {
    fn from(failure: Failure) -> Self {
        Self::Failure(failure)
    }
}

/// The trust a token for `address`, the host's address as it is now, meets: the strongest role first and then the
/// oldest; `None` for none.
pub async fn match_trust(
    store: &Store,
    keys: &IssuerKeys,
    address: &str,
    token: &str,
    now: i64,
) -> Result<Option<Match>, TrustFailure> {
    let Ok(token) = UnverifiedToken::read(token) else { return Ok(None) };
    let Some(issuer) = token.issuer() else { return Ok(None) };
    let mut trusts = in_read!(store, tx => {
        select::<TrustRow>(&tx, "WHERE issuer = ? ORDER BY created_at, id", values![issuer]).await
    })?;
    trusts.sort_by_key(|trust| std::cmp::Reverse(role_of(&trust.role).ok()));
    let mut unavailable = None;
    for trust in trusts {
        match admits(keys, &trust, address, &token, now).await? {
            Ok((subject, github)) => return Ok(Some(Match { trust_id: trust.id, subject, github })),
            Err(VerificationFailure::Refused(TokenRefusal(reason))) => {
                tracing::info!(trust = %trust.id, reason, "an identity token does not meet a trust");
            }
            Err(VerificationFailure::Unavailable(failure)) => unavailable = Some(failure),
        }
    }
    unavailable.map_or(Ok(None), |failure| Err(TrustFailure::Unavailable(failure)))
}

async fn admits(
    keys: &IssuerKeys,
    trust: &TrustRow,
    address: &str,
    token: &UnverifiedToken<'_>,
    now: i64,
) -> Result<Result<(String, Option<GithubRepository>), VerificationFailure>, Failure> {
    let source = IssuerSource { issuer: trust.issuer.clone(), jwks: trust.jwks_json.clone(), ca: trust.ca.clone() };
    let claims: Claims = serde_json::from_str(&trust.claims_json)?;
    let held = async {
        keys.verify(&source, token, now).await?;
        let subject = verify_claims(token, address, now)?;
        if trust.kind != TrustType::Github.as_str() {
            verify_named(&token.claims, claims.iter())?;
            return Ok((subject, None));
        }
        Ok((subject, Some(github_repository(&token.claims, &claims)?)))
    };
    Ok(held.await)
}

/// A GitHub token as a GitHub trust holds it: its `repository` named without regard to case, the ids it was bound
/// to, where it was, and every other claim exactly.
fn github_repository(
    token: &serde_json::Map<String, serde_json::Value>,
    claims: &Claims,
) -> Result<GithubRepository, TokenRefusal> {
    let text = |name: &str| match token.get(name) {
        Some(serde_json::Value::String(value)) => Ok(value.clone()),
        Some(_) => Err(TokenRefusal(format!("the identity token's '{name}' is not one the trust admits"))),
        None => Err(TokenRefusal(format!("the identity token carries no '{name}'"))),
    };
    let name = text("repository")?;
    let named = claims.get("repository").into_iter().flatten();
    if !named.into_iter().any(|one| one.eq_ignore_ascii_case(&name)) {
        return Err(TokenRefusal("the identity token's 'repository' is not one the trust admits".to_owned()));
    }
    let ids = [text(GITHUB_IDS[0])?, text(GITHUB_IDS[1])?];
    bound_to(claims, &ids)?;
    let rest = claims.iter().filter(|(claim, _)| *claim != "repository" && !GITHUB_IDS.contains(&claim.as_str()));
    verify_named(token, rest)?;
    Ok(GithubRepository { name, ids })
}

/// Whether ids are the ones a trust was bound to, where it was.
fn bound_to(claims: &Claims, ids: &[String; 2]) -> Result<(), TokenRefusal> {
    for (claim, id) in GITHUB_IDS.iter().zip(ids) {
        if let Some(bound) = claims.get(*claim).and_then(|bound| bound.first()) {
            if bound != id {
                let why = format!(
                    "the identity token's '{claim}' is {id}, and the trust was bound to {bound} at its first use"
                );
                return Err(TokenRefusal(why));
            }
        }
    }
    Ok(())
}

/// Binds a GitHub trust that is not bound yet to the repository a token is of, compared and set in the exchange's
/// transaction; whether the token is of the repository the trust is bound to.
async fn bind(tx: &Tx<'_>, trust: &TrustRow, repository: &GithubRepository) -> Result<bool, Failure> {
    let mut claims: Claims = serde_json::from_str(&trust.claims_json)?;
    if !meets(trust, &claims, repository) {
        return Ok(false);
    }
    if GITHUB_IDS.iter().all(|claim| claims.contains_key(*claim)) {
        return Ok(true);
    }
    claims.insert("repository".to_owned(), vec![repository.name.clone()]);
    for (claim, id) in GITHUB_IDS.iter().zip(&repository.ids) {
        claims.insert((*claim).to_owned(), vec![id.clone()]);
    }
    let sql = "UPDATE trusts SET claims_json = ? WHERE id = ? AND claims_json = ?";
    let set = tx.run(sql, values![serde_json::to_string(&claims)?, &trust.id, &trust.claims_json]).await?;
    if set == 1 {
        return Ok(true);
    }
    // Bound meanwhile: by the same repository or another.
    match by_id::<TrustRow>(tx, &trust.id).await? {
        Some(now) => Ok(meets(&now, &serde_json::from_str(&now.claims_json)?, repository)),
        None => Ok(false),
    }
}

/// Whether a repository is the one a trust is bound to, where it is, the reason logged where it is not.
fn meets(trust: &TrustRow, claims: &Claims, repository: &GithubRepository) -> bool {
    let Err(TokenRefusal(reason)) = bound_to(claims, &repository.ids) else { return true };
    tracing::info!(trust = %trust.id, reason, "an identity token does not meet a trust");
    false
}

/// A short-lived deploy token of the trust's role and limits; `None` when the trust has ended meanwhile.
pub async fn issue_workload_token(
    tx: &Tx<'_>,
    host: &TokenHost,
    matched: &Match,
    origin: &Origin,
) -> Result<Option<(String, i64)>, Failure> {
    let Some(trust) = by_id::<TrustRow>(tx, &matched.trust_id).await? else { return Ok(None) };
    if let Some(repository) = &matched.github {
        if !bind(tx, &trust, repository).await? {
            return Ok(None);
        }
    }
    let principal = Principal {
        r#type: PrincipalType::Workload,
        id: format!("{}:{}", trust.id, matched.subject),
        name: Some(matched.subject.clone()),
    };
    let expires_at = tx.now + WORKLOAD_TOKEN_LIFE;
    let token = NewToken {
        name: &trust.name,
        grant: Grant {
            role: role_of(&trust.role)?,
            projects: ids_of(trust.project_ids_json.as_deref())?,
            stages: ids_of(trust.stage_ids_json.as_deref())?,
        },
        expires_at: Some(expires_at),
        created_by: &principal,
        principal: Some(principal.clone()),
        trust_id: Some(&trust.id),
    };
    let (secret, row) = create_token(tx, host, token).await?;
    tx.run("UPDATE trusts SET last_used_at = ? WHERE id = ?", values![tx.now, &trust.id]).await?;
    let entry = Audited {
        actor: &principal,
        action: "session.created",
        target: Some(("token", &row.id)),
        project: None,
        metadata: json!({ "by": "id-token", "trustId": trust.id }),
    };
    audit(tx, entry, origin).await?;
    Ok(Some((secret.token, expires_at)))
}

/// The `oidc` trust of `issuer` that claims an identity provider gave at a sign-in meet, the strongest role first
/// and then the oldest; `None` for none. Read again at every sign-in, refresh and request of the account.
pub async fn matching_trust(
    tx: &Tx<'_>,
    issuer: &str,
    claims: &serde_json::Map<String, serde_json::Value>,
) -> Result<Option<TrustRow>, Failure> {
    let of = "WHERE issuer = ? AND kind = ? ORDER BY created_at, id";
    let mut trusts = select::<TrustRow>(tx, of, values![issuer, TrustType::Oidc.as_str()]).await?;
    trusts.sort_by_key(|trust| std::cmp::Reverse(role_of(&trust.role).ok()));
    for trust in trusts {
        let named: Claims = serde_json::from_str(&trust.claims_json)?;
        if verify_named(claims, named.iter()).is_ok() {
            return Ok(Some(trust));
        }
    }
    Ok(None)
}

/// What a trust gives.
pub fn trust_grant(trust: &TrustRow) -> Result<Grant, Failure> {
    Ok(Grant {
        role: role_of(&trust.role)?,
        projects: ids_of(trust.project_ids_json.as_deref())?,
        stages: ids_of(trust.stage_ids_json.as_deref())?,
    })
}
