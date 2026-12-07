//! Access tokens (`at+jwt`, RFC 9068): short-lived, for one audience named by a resource indicator, bound to the
//! key of their sign-in's proofs, and good only while that sign-in lives. No Node twin.

use serde_json::{json, Value};
use telorun_deploy_protocol::same_address;
use url::Url;

use super::caller::{Caller, Credential};
use super::dpop::{verify_proof, Expected, Nonces, ProofRefusal, ALGORITHM};
use super::origins::{is_loopback_host, origin_of};
use super::refresh_grants::grant_of_sign_in;
use super::signing_keys::{published, sign, signing_key, verified};
use crate::bounds::{ACCESS_TOKEN_LIFE, SECOND};
use crate::error::Failure;
use crate::in_read;
use crate::protocol::refusal::Refusal;
use crate::random::new_own_id;
use crate::sealing::data_keys::DataKeys;
use crate::store::Tx;

pub const TYP: &str = "at+jwt";

/// What an access token says.
#[derive(Debug, Clone)]
pub struct AccessClaims {
    pub account_id: String,
    /// The sign-in's refresh grant.
    pub grant_id: String,
    pub jkt: String,
    pub expires_at: i64,
}

/// Whether the control plane vouches for `resource` as an audience of an authorization: its own address. A session's
/// origin is asked for by the token endpoint alone, from a sign-in already made (`may_name`).
pub fn vouches_for(address: &str, resource: &str) -> bool {
    same_address(resource, address)
}

/// Whether a token request may name `resource`: the control plane's own address, or what has the shape of a
/// session's origin — `https://<session id>.<base domain>[:<port>]`, or `http://` on a host of this machine
/// (`localhost`, `*.localhost`, `127.0.0.0/8`, `[::1]`), as an admitted origin may be —, held to the session and
/// its owner by [`audience_admitted`] in the issuing write.
pub fn may_name(address: &str, resource: &str) -> bool {
    vouches_for(address, resource) || is_session_origin(resource)
}

fn is_session_origin(resource: &str) -> bool {
    let Ok(url) = Url::parse(resource) else { return false };
    let Some(host) = url.host_str() else { return false };
    let trustworthy = match url.scheme() {
        "https" => true,
        "http" => is_loopback_host(host),
        _ => false,
    };
    let Some((label, domain)) = host.split_once('.') else { return false };
    trustworthy
        && origin_of(resource).as_deref() == Some(resource)
        && !label.is_empty()
        && label.bytes().all(|byte| matches!(byte, b'a'..=b'z' | b'0'..=b'9'))
        && !domain.is_empty()
}

/// Whether `account` may have a token for `resource`: the control plane's own address, or the origin of a session
/// it owns — a session origin's tokens are issued only to the session's owner.
pub async fn audience_admitted(tx: &Tx<'_>, address: &str, account: &str, resource: &str) -> Result<bool, Failure> {
    if same_address(resource, address) {
        return Ok(true);
    }
    let session = crate::model::sessions::session_of_origin(tx, resource).await?;
    Ok(session.is_some_and(|session| session.owner_id == account))
}

pub struct NewAccessToken<'a> {
    pub issuer: &'a str,
    pub account_id: &'a str,
    pub resource: &'a str,
    pub client_id: &'a str,
    pub grant_id: &'a str,
    pub jkt: &'a str,
}

/// An access token, in a write (its key may be made).
pub async fn issue_access_token(tx: &Tx<'_>, keys: &DataKeys, token: NewAccessToken<'_>) -> Result<String, Failure> {
    let (id, pair) = signing_key(tx, keys).await?;
    let seconds = tx.now / SECOND;
    let claims = json!({
        "iss": token.issuer, "sub": token.account_id, "aud": token.resource, "client_id": token.client_id,
        "iat": seconds, "exp": seconds + ACCESS_TOKEN_LIFE / SECOND, "jti": new_own_id("jti")?,
        "sid": token.grant_id, "cnf": { "jkt": token.jkt },
    });
    sign(&id, &pair, TYP, &claims)
}

/// What a token this control plane issued for `audience` says, while it holds; `None` for anything else.
pub async fn verify_access_token(
    tx: &Tx<'_>,
    issuer: &str,
    audience: &str,
    token: &str,
) -> Result<Option<AccessClaims>, Failure> {
    let keys = published(tx).await?;
    let Some(claims) = verified(token, TYP, &keys) else { return Ok(None) };
    let text = |name: &str| claims.get(name).and_then(Value::as_str).map(str::to_owned);
    let expires_at = claims.get("exp").and_then(Value::as_i64).map(|seconds| seconds.saturating_mul(SECOND));
    let jkt = claims.get("cnf").and_then(|cnf| cnf.get("jkt")).and_then(Value::as_str).map(str::to_owned);
    let held = text("iss").as_deref() == Some(issuer)
        && text("aud").is_some_and(|aud| same_address(&aud, audience))
        && expires_at.is_some_and(|at| at > tx.now);
    match (held, text("sub"), text("sid"), jkt, expires_at) {
        (true, Some(account_id), Some(grant_id), Some(jkt), Some(expires_at)) => {
            Ok(Some(AccessClaims { account_id, grant_id, jkt, expires_at }))
        }
        _ => Ok(None),
    }
}

/// What a request carries to be judged as an account's.
pub struct Presented<'a> {
    pub method: &'a str,
    /// The request's URL as the address spells it, without query or fragment.
    pub url: &'a str,
    pub token: &'a str,
    pub proof: Option<&'a str>,
}

/// The `DPoP` challenge of a refusal, and the nonce a proof is to carry where that is what it lacked.
pub fn proof_refused(refusal: ProofRefusal, nonces: &Nonces, now: i64) -> Refusal {
    let unauthorized = Refusal::new(telorun_deploy_protocol::ProblemCode::Unauthorized);
    match refusal {
        ProofRefusal::Invalid(why) => unauthorized
            .detail(format!("The DPoP proof does not hold: {why}."))
            .challenge(format!("DPoP algs=\"{ALGORITHM}\", error=\"invalid_dpop_proof\"")),
        ProofRefusal::NonceRequired => unauthorized
            .detail("Make the DPoP proof again with the nonce DPoP-Nonce gives.")
            .challenge(format!("DPoP algs=\"{ALGORITHM}\", error=\"use_dpop_nonce\""))
            .header("dpop-nonce", nonces.current(now)),
    }
}

fn invalid_token() -> Refusal {
    Refusal::new(telorun_deploy_protocol::ProblemCode::Unauthorized)
        .detail("The access token is not valid here: sign in again.")
        .challenge(format!("DPoP algs=\"{ALGORITHM}\", error=\"invalid_token\""))
}

/// The account a DPoP-bound access token for the control plane stands for, with what it may do now.
pub async fn account_caller(
    store: &crate::store::Store,
    address: &str,
    nonces: &Nonces,
    presented: Presented<'_>,
) -> Result<Caller, Failure> {
    let now = store.now();
    let proof =
        presented.proof.ok_or_else(|| proof_refused(ProofRefusal::Invalid("none is sent".to_owned()), nonces, now))?;
    let expected = Expected { method: presented.method, url: presented.url, access_token: Some(presented.token), now };
    let jkt = verify_proof(proof, &expected, nonces).map_err(|refusal| proof_refused(refusal, nonces, now))?;
    let found = in_read!(store, tx => {
        let Some(claims) = verify_access_token(&tx, address, address, presented.token).await? else { return Ok(None) };
        if claims.jkt != jkt {
            return Ok(None);
        }
        Ok(grant_of_sign_in(&tx, &claims.grant_id).await?.map(|signed_in| (claims, signed_in)))
    })?;
    let (claims, (account, grant)) = found.ok_or_else(invalid_token)?;
    Ok(Caller {
        token_id: claims.grant_id,
        credential: Credential::SignIn,
        principal: account.principal(),
        role: grant.role,
        projects: grant.projects,
        stages: grant.stages,
        expires_at: Some(claims.expires_at),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_session_origin_is_https_or_http_on_this_machine_alone() {
        let address = "http://127.0.0.1:7600";
        for named in [
            "http://127.0.0.1:7600",
            "https://k3x9q2.apps.example.com",
            "https://k3x9q2.apps.example.com:8443",
            "http://k3x9q2.localhost:7700",
            "http://k3x9q2.localhost",
        ] {
            assert!(may_name(address, named), "{named}");
        }
        for refused in [
            "http://k3x9q2.example.com",
            "http://k3x9q2.example.com:7700",
            "https://k3x9q2.apps.example.com:443",
            "https://k3x9q2.apps.example.com/",
            "http://k3x9q2.localhost:7700/path",
            "https://K3X9Q2.apps.example.com",
            "https://localhost",
        ] {
            assert!(!may_name(address, refused), "{refused}");
        }
    }
}
