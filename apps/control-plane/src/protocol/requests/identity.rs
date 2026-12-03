//! Tokens and trusts. No Node twin.

use rustls::pki_types::pem::PemObject;
use rustls::pki_types::CertificateDer;
use serde_json::{json, Value};
use telorun_deploy_protocol::shapes::{CreateToken, CreateTrust, CreatedToken, TokenPage, TrustPage};
use telorun_deploy_protocol::ProblemCode;
use url::Url;

use crate::error::Failure;
use crate::identity::jwt::{Jwk, KeySet};
use crate::identity::tokens::{
    create_token as make_token, list_tokens as tokens, revoke_token as end_token, token_view, Grant, NewToken,
};
use crate::identity::trusts::{
    create_trust as make_trust, delete_trust as end_trust, list_trusts as trusts, trust_view, TrustRow,
};
use crate::instants::parse;
use crate::model::rows::StageRow;
use crate::model::targets::check_projects;
use crate::protocol::handlers::{Answer, Call};
use crate::protocol::refusal::Refusal;
use crate::store::records::by_id;
use crate::store::Tx;

/// Limits name what is there, and stages of the projects named.
async fn check_limits(tx: &Tx<'_>, projects: Option<&[String]>, stages: Option<&[String]>) -> Result<(), Failure> {
    check_projects(tx, projects, "/body/projects").await?;
    for (at, id) in stages.unwrap_or_default().iter().enumerate() {
        let refused = |message: &str| Failure::from(Refusal::unprocessable(&format!("/body/stages/{at}"), message));
        let stage = by_id::<StageRow>(tx, id).await?.ok_or_else(|| refused("is no stage"))?;
        if projects.is_some_and(|projects| !projects.contains(&stage.project_id)) {
            return Err(refused("is a stage of none of the projects"));
        }
    }
    Ok(())
}

/// Keys and certificates that read, so that a trust is refused when it is made and not when it is used.
fn check_issuer(trust: &CreateTrust) -> Result<(), Refusal> {
    let issuer = match trust {
        CreateTrust::Github(trust) => trust.issuer.as_deref(),
        CreateTrust::Oidc(trust) => Some(trust.issuer.as_str()),
    };
    if issuer.is_some_and(|issuer| Url::parse(issuer).map_or(true, |url| url.host_str().is_none())) {
        return Err(Refusal::unprocessable("/body/issuer", "is not a URL"));
    }
    let CreateTrust::Oidc(trust) = trust else { return Ok(()) };
    if let Some(jwks) = &trust.jwks {
        let keys = jwks.get("keys").and_then(Value::as_array).filter(|keys| !keys.is_empty());
        let keys = keys.ok_or_else(|| Refusal::unprocessable("/body/jwks/keys", "holds no key"))?;
        if let Some(at) = keys.iter().position(|key| Jwk::read(key).is_none()) {
            let message =
                "is not a public key tokens are verified by: RSA of 2048 to 8192 bits, P-256, P-384, P-521 or Ed25519";
            return Err(Refusal::unprocessable(&format!("/body/jwks/keys/{at}"), message));
        }
        if KeySet::read(&Value::Object(jwks.clone())).is_none() {
            return Err(Refusal::unprocessable("/body/jwks/keys", "holds too many keys"));
        }
    }
    if let Some(ca) = &trust.ca {
        let mut certificates = CertificateDer::pem_slice_iter(ca.as_bytes()).peekable();
        let none = certificates.peek().is_none();
        let usable = |certificate: Result<CertificateDer<'_>, _>| {
            certificate.is_ok_and(|certificate| {
                let mut roots = rustls::RootCertStore::empty();
                roots.add(certificate.into_owned()).is_ok()
            })
        };
        if none || !certificates.all(usable) {
            return Err(Refusal::unprocessable("/body/ca", "is not PEM certificates"));
        }
    }
    Ok(())
}

pub async fn list_tokens(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let mut rows = tokens(tx, call.page.after_pair(), call.page.asked()).await?;
    let next_cursor = call.page.cut(&mut rows, |row| vec![row.created_at.into(), row.id.as_str().into()]);
    let items = rows.iter().map(token_view).collect::<Result<_, _>>()?;
    Answer::of(&TokenPage { items, next_cursor })
}

pub async fn create_token(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let body: CreateToken = call.body()?;
    check_limits(tx, body.projects.as_deref(), body.stages.as_deref()).await?;
    let expires_at = match &body.expires_at {
        None => None,
        Some(text) => match parse(text).filter(|at| *at > tx.now) {
            None => return Err(Refusal::unprocessable("/body/expiresAt", "is not in the future").into()),
            at => at,
        },
    };
    let metadata = json!({ "name": body.name, "role": body.role, "projects": body.projects, "stages": body.stages });
    let token = NewToken {
        name: &body.name,
        grant: Grant { role: body.role, projects: body.projects, stages: body.stages },
        expires_at,
        created_by: &call.caller.principal,
        principal: None,
        trust_id: None,
    };
    let (secret, row) = make_token(tx, &call.host.tokens, token).await?;
    call.audited(tx, "token.created", ("token", &row.id), metadata).await?;
    Answer::of(&CreatedToken { token: secret.token, record: token_view(&row)? })
}

pub async fn revoke_token(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let row = end_token(tx, call.parameter("token")?).await?;
    let row = row.ok_or_else(|| Refusal::new(ProblemCode::NotFound))?;
    call.audited(tx, "token.revoked", ("token", &row.id), json!({ "name": row.name })).await?;
    Ok(Answer::none())
}

pub async fn list_trusts(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let mut rows = trusts(tx, call.page.after_pair(), call.page.asked()).await?;
    let next_cursor = call.page.cut(&mut rows, |row| vec![row.created_at.into(), row.id.as_str().into()]);
    let items = rows.iter().map(trust_view).collect::<Result<_, _>>()?;
    Answer::of(&TrustPage { items, next_cursor })
}

pub async fn create_trust(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let body: CreateTrust =
        serde_json::from_value(call.body.clone()).map_err(|_| Refusal::malformed("/body", "is not of its shape"))?;
    check_issuer(&body)?;
    let (projects, stages) = match &body {
        CreateTrust::Github(trust) => (trust.projects.as_deref(), trust.stages.as_deref()),
        CreateTrust::Oidc(trust) => (trust.projects.as_deref(), trust.stages.as_deref()),
    };
    check_limits(tx, projects, stages).await?;
    let row = make_trust(tx, body, &call.caller.principal).await?;
    let claims: Value = serde_json::from_str(&row.claims_json)?;
    let metadata = json!({ "name": row.name, "issuer": row.issuer, "claims": claims, "role": row.role });
    call.audited(tx, "trust.created", ("trust", &row.id), metadata).await?;
    Ok(Answer::of(&trust_view(&row)?)?.created(row.id))
}

pub async fn trust_again(tx: &Tx<'_>, _: &Call<'_>, id: &str) -> Result<Option<Answer>, Failure> {
    match by_id::<TrustRow>(tx, id).await? {
        Some(row) => Ok(Some(Answer::of(&trust_view(&row)?)?)),
        None => Ok(None),
    }
}

pub async fn delete_trust(tx: &Tx<'_>, call: &Call<'_>) -> Result<Answer, Failure> {
    let row = end_trust(tx, call.parameter("trust")?).await?;
    let row = row.ok_or_else(|| Refusal::new(ProblemCode::NotFound))?;
    call.audited(tx, "trust.deleted", ("trust", &row.id), json!({ "name": row.name })).await?;
    Ok(Answer::none())
}
