//! The authorization server's endpoints a client calls: metadata, keys, token, revocation and device
//! authorization. No Node twin.

use serde_json::{json, Value};
use telorun_deploy_protocol::TokenKind;
use url::Url;

use super::{endpoint, form, header_name, Fields, OAuthError, CLIENT_ID};
use super::{AUTHORIZE_PATH, DEVICE_PATH, JWKS_PATH, REVOKE_PATH, SIGN_IN_PAGE_PATH, TOKEN_PATH};
use crate::bounds::{ACCESS_TOKEN_LIFE, DEVICE_CODE_LIFE, DEVICE_INTERVAL_SECONDS, SECOND};
use crate::error::Failure;
use crate::host::Host;
use crate::identity::access_tokens::{audience_admitted, issue_access_token, may_name, vouches_for, NewAccessToken, TYP};
use crate::identity::accounts::{account_by_id, audited, grant_of, AccountRow};
use crate::identity::authorizations::{
    begin_device, device_by_code, end_device, note_poll, s256, shown_user_code, take_code,
};
use crate::identity::dpop::{verify_proof, Expected, ProofRefusal, ALGORITHM};
use crate::identity::origins::{is_loopback_redirect, origin_of};
use crate::identity::refresh_grants::{
    create_grant, grant_by_id, grant_by_secret, record_use, revoke_account_grants, revoke_grant,
};
use crate::identity::signing_keys::{published, verified};
use crate::identity::tokens::hash_of_ours;
use crate::protocol::message::{Incoming, Outgoing};
use crate::store::Tx;
use crate::{in_read, in_write};

const DEVICE_GRANT: &str = "urn:ietf:params:oauth:grant-type:device_code";

pub fn metadata(host: &Host) -> Value {
    json!({
        "issuer": host.address,
        "authorization_endpoint": endpoint(host, AUTHORIZE_PATH),
        "token_endpoint": endpoint(host, TOKEN_PATH),
        "revocation_endpoint": endpoint(host, REVOKE_PATH),
        "device_authorization_endpoint": endpoint(host, DEVICE_PATH),
        "jwks_uri": endpoint(host, JWKS_PATH),
        "response_types_supported": ["code"],
        "grant_types_supported": ["authorization_code", "refresh_token", DEVICE_GRANT],
        "code_challenge_methods_supported": ["S256"],
        "token_endpoint_auth_methods_supported": ["none"],
        "revocation_endpoint_auth_methods_supported": ["none"],
        "dpop_signing_alg_values_supported": [ALGORITHM],
        "scopes_supported": [],
        "authorization_response_iss_parameter_supported": true,
    })
}

pub async fn jwks(host: &Host) -> Result<Outgoing, Failure> {
    let keys = in_read!(&host.store, tx => published(&tx).await)?;
    Outgoing::json(200, &json!({ "keys": keys }))
}

fn fields_of(form: Vec<(String, String)>) -> Result<Fields, OAuthError> {
    Fields::new(form).map_err(|why| OAuthError::new("invalid_request", why))
}

fn client(fields: &Fields) -> Result<(), OAuthError> {
    match fields.get("client_id") {
        Some(CLIENT_ID) => Ok(()),
        Some(_) => Err(OAuthError::new("invalid_client", "There is no such client.")),
        None => Err(OAuthError::new("invalid_request", "'client_id' is missing.")),
    }
}

/// The one resource a token request names.
fn resource(host: &Host, fields: &Fields) -> Result<String, OAuthError> {
    match &fields.all("resource")[..] {
        [one] if may_name(&host.address, one) => Ok(one.clone()),
        [_] => Err(OAuthError::new("invalid_target", "The control plane does not vouch for that resource.")),
        [] => Err(OAuthError::new("invalid_target", "Name the resource the token is for.")),
        _ => Err(OAuthError::new("invalid_target", "A token is for one resource.")),
    }
}

/// What a token request is answered.
struct Issued {
    access_token: String,
    refresh_token: Option<String>,
}

pub async fn token(host: &Host, incoming: Incoming) -> Result<Outgoing, Failure> {
    let proof = incoming.header("dpop").map(str::to_owned);
    let form = form(host, incoming).await?;
    let now = host.store.now();
    let answer = match granted(host, form, proof.as_deref(), now).await? {
        Ok(issued) => {
            let mut body = json!({
                "access_token": issued.access_token, "token_type": "DPoP", "expires_in": ACCESS_TOKEN_LIFE / SECOND,
            });
            if let Some(refresh_token) = issued.refresh_token {
                body["refresh_token"] = json!(refresh_token);
            }
            Outgoing::json(200, &body)?
        }
        Err(error) => error.outgoing(),
    };
    Ok(answer.header(header_name("dpop-nonce"), host.nonces.current(now)))
}

async fn granted(
    host: &Host,
    form: Vec<(String, String)>,
    proof: Option<&str>,
    now: i64,
) -> Result<Result<Issued, OAuthError>, Failure> {
    let asked = || -> Result<(Fields, String, String), OAuthError> {
        let fields = fields_of(form)?;
        client(&fields)?;
        let resource = resource(host, &fields)?;
        let proof = proof.ok_or_else(|| OAuthError::new("invalid_dpop_proof", "Send a DPoP proof."))?;
        let url = endpoint(host, TOKEN_PATH);
        let expected = Expected { method: "POST", url: &url, access_token: None, now };
        let jkt = verify_proof(proof, &expected, &host.nonces).map_err(|refusal| match refusal {
            ProofRefusal::Invalid(why) => OAuthError::new("invalid_dpop_proof", why),
            ProofRefusal::NonceRequired => OAuthError::new("use_dpop_nonce", "Make the proof again with DPoP-Nonce."),
        })?;
        Ok((fields, resource, jkt))
    };
    let (fields, resource, jkt) = match asked() {
        Ok(asked) => asked,
        Err(error) => return Ok(Err(error)),
    };
    match fields.get("grant_type") {
        Some("authorization_code") => by_code(host, &fields, &resource, &jkt).await,
        Some("refresh_token") => by_refresh_token(host, &fields, &resource, &jkt).await,
        Some(DEVICE_GRANT) => by_device(host, &fields, &resource, &jkt).await,
        Some(_) => Ok(Err(OAuthError::new("unsupported_grant_type", "That grant is not served."))),
        None => Ok(Err(OAuthError::new("invalid_request", "'grant_type' is missing."))),
    }
}

/// A resource that is neither the control plane nor a session the account owns.
fn not_vouched() -> OAuthError {
    OAuthError::new("invalid_target", "The control plane does not vouch for that resource for this account.")
}

fn invalid_grant(why: &str) -> OAuthError {
    OAuthError::new("invalid_grant", why)
}

fn named<'a>(fields: &'a Fields, name: &str) -> Result<&'a str, OAuthError> {
    fields.get(name).ok_or_else(|| OAuthError::new("invalid_request", format!("'{name}' is missing.")))
}

/// Whether `resource` is one an authorization named, where it named any.
fn among(resources_json: &str, resource: &str) -> Result<bool, Failure> {
    let named: Vec<String> = serde_json::from_str(resources_json)?;
    Ok(named.is_empty() || named.iter().any(|one| one == resource))
}

/// A new sign-in of an account that has a grant, and its first access token.
async fn signed_in(
    tx: &Tx<'_>,
    host: &Host,
    account: &AccountRow,
    resource: &str,
    jkt: &str,
    origin: Option<&str>,
) -> Result<Result<Issued, OAuthError>, Failure> {
    if grant_of(tx, account).await?.is_none() {
        return Ok(Err(invalid_grant("The account may do nothing here.")));
    }
    if !audience_admitted(tx, &host.address, &account.id, resource).await? {
        return Ok(Err(not_vouched()));
    }
    let (refresh_token, grant) = create_grant(tx, &host.tokens, account, CLIENT_ID, jkt, origin).await?;
    let access_token = issued_access(tx, host, account, resource, &grant.id, jkt).await?;
    Ok(Ok(Issued { access_token, refresh_token: Some(refresh_token) }))
}

async fn issued_access(
    tx: &Tx<'_>,
    host: &Host,
    account: &AccountRow,
    resource: &str,
    grant_id: &str,
    jkt: &str,
) -> Result<String, Failure> {
    let token = NewAccessToken {
        issuer: &host.address,
        account_id: &account.id,
        resource,
        client_id: CLIENT_ID,
        grant_id,
        jkt,
    };
    issue_access_token(tx, &host.keys, token).await
}

async fn by_code(
    host: &Host,
    fields: &Fields,
    resource: &str,
    jkt: &str,
) -> Result<Result<Issued, OAuthError>, Failure> {
    let (code, redirect_uri, verifier) =
        match (named(fields, "code"), named(fields, "redirect_uri"), named(fields, "code_verifier")) {
            (Ok(code), Ok(redirect_uri), Ok(verifier)) => (code, redirect_uri, verifier),
            (Err(error), _, _) | (_, Err(error), _) | (_, _, Err(error)) => return Ok(Err(error)),
        };
    in_write!(&host.store, tx => {
        // Taken whatever comes next: a code works once.
        let Some(request) = take_code(&tx, code).await? else { return Ok(Err(invalid_grant("The code is not valid."))) };
        if request.redirect_uri.as_deref() != Some(redirect_uri) || request.client_id != CLIENT_ID {
            return Ok(Err(invalid_grant("The code was given for another redirect.")));
        }
        if request.code_challenge.as_deref() != Some(s256(verifier).as_str()) {
            return Ok(Err(invalid_grant("The code verifier does not match the challenge.")));
        }
        if request.dpop_jkt.as_deref().is_some_and(|bound| bound != jkt) {
            return Ok(Err(invalid_grant("The code is bound to another key.")));
        }
        if !among(&request.resources_json, resource)? {
            return Ok(Err(OAuthError::new("invalid_target", "The authorization did not name that resource.")));
        }
        let account = match &request.account_id {
            Some(id) => account_by_id(&tx, id).await?,
            None => None,
        };
        let Some(account) = account else { return Ok(Err(invalid_grant("The account is gone."))) };
        let redirect = Url::parse(redirect_uri).ok();
        let origin = redirect.filter(|url| !is_loopback_redirect(url)).and_then(|url| origin_of(url.as_str()));
        signed_in(&tx, host, &account, resource, jkt, origin.as_deref()).await
    })
}

async fn by_refresh_token(
    host: &Host,
    fields: &Fields,
    resource: &str,
    jkt: &str,
) -> Result<Result<Issued, OAuthError>, Failure> {
    let token = match named(fields, "refresh_token") {
        Ok(token) => token,
        Err(error) => return Ok(Err(error)),
    };
    let Some(hash) = hash_of_ours(token, TokenKind::Refresh, &host.address) else {
        return Ok(Err(invalid_grant("The refresh token is not valid.")));
    };
    in_write!(&host.store, tx => {
        let Some(grant) = grant_by_secret(&tx, &hash).await? else {
            return Ok(Err(invalid_grant("The refresh token is not valid.")));
        };
        if grant.client_id != CLIENT_ID {
            return Ok(Err(invalid_grant("The refresh token is another client's.")));
        }
        if grant.jkt != jkt {
            return Ok(Err(invalid_grant("The refresh token is bound to another key.")));
        }
        let Some(account) = account_by_id(&tx, &grant.account_id).await? else {
            return Ok(Err(invalid_grant("The account is gone.")));
        };
        if grant_of(&tx, &account).await?.is_none() {
            // A trust that no longer matches ends every sign-in of the account.
            revoke_account_grants(&tx, &account.id).await?;
            return Ok(Err(invalid_grant("The account may do nothing here any more.")));
        }
        if !audience_admitted(&tx, &host.address, &account.id, resource).await? {
            return Ok(Err(not_vouched()));
        }
        record_use(&tx, &grant).await?;
        let access_token = issued_access(&tx, host, &account, resource, &grant.id, jkt).await?;
        Ok(Ok(Issued { access_token, refresh_token: None }))
    })
}

async fn by_device(
    host: &Host,
    fields: &Fields,
    resource: &str,
    jkt: &str,
) -> Result<Result<Issued, OAuthError>, Failure> {
    let device_code = match named(fields, "device_code") {
        Ok(code) => code,
        Err(error) => return Ok(Err(error)),
    };
    in_write!(&host.store, tx => {
        let Some(device) = device_by_code(&tx, device_code).await? else {
            return Ok(Err(invalid_grant("The device code is not valid.")));
        };
        if device.client_id != CLIENT_ID {
            return Ok(Err(invalid_grant("The device code is another client's.")));
        }
        if device.expires_at <= tx.now {
            end_device(&tx, &device.device_code_hash).await?;
            return Ok(Err(OAuthError::new("expired_token", "The device code is over; ask for another.")));
        }
        if device.denied_at.is_some() {
            end_device(&tx, &device.device_code_hash).await?;
            return Ok(Err(OAuthError::new("access_denied", "The sign-in was denied.")));
        }
        if device.approved_at.is_none() {
            let early = device.polled_at.is_some_and(|at| tx.now - at < DEVICE_INTERVAL_SECONDS * SECOND);
            note_poll(&tx, &device.device_code_hash).await?;
            return Ok(Err(match early {
                true => OAuthError::new("slow_down", "Wait longer between two polls."),
                false => OAuthError::new("authorization_pending", "The user code is not approved yet."),
            }));
        }
        if !among(&device.resources_json, resource)? {
            return Ok(Err(OAuthError::new("invalid_target", "The authorization did not name that resource.")));
        }
        end_device(&tx, &device.device_code_hash).await?;
        let account = match &device.account_id {
            Some(id) => account_by_id(&tx, id).await?,
            None => None,
        };
        let Some(account) = account else { return Ok(Err(invalid_grant("The account is gone."))) };
        signed_in(&tx, host, &account, resource, jkt, None).await
    })
}

/// RFC 7009: a refresh token ends its sign-in, an access token of this issuer the sign-in it names; anything else
/// is answered alike.
pub async fn revoke(host: &Host, incoming: Incoming) -> Result<Outgoing, Failure> {
    let form = form(host, incoming).await?;
    let fields = match fields_of(form).and_then(|fields| client(&fields).map(|()| fields)) {
        Ok(fields) => fields,
        Err(error) => return Ok(error.outgoing()),
    };
    let Some(token) = fields.get("token") else {
        return Ok(OAuthError::new("invalid_request", "'token' is missing.").outgoing());
    };
    let hash = hash_of_ours(token, TokenKind::Refresh, &host.address);
    let (token, address) = (token.to_owned(), host.address.clone());
    in_write!(&host.store, tx => {
        let grant = match &hash {
            Some(hash) => grant_by_secret(&tx, hash).await?,
            None => {
                let claims = verified(&token, TYP, &published(&tx).await?);
                let ours = claims.filter(|claims| claims.get("iss").and_then(Value::as_str) == Some(address.as_str()));
                let id = ours.and_then(|claims| claims.get("sid").and_then(Value::as_str).map(str::to_owned));
                match id {
                    Some(id) => grant_by_id(&tx, &id).await?,
                    None => None,
                }
            }
        };
        if let Some(grant) = grant {
            revoke_grant(&tx, &grant.id).await?;
            if let Some(account) = account_by_id(&tx, &grant.account_id).await? {
                audited(&tx, "session.ended", &account, json!({ "grantId": grant.id })).await?;
            }
        }
        Ok(())
    })?;
    Ok(Outgoing::empty(200))
}

/// RFC 8628 §3.1: a device's codes; the device then polls the token endpoint.
pub async fn device(host: &Host, incoming: Incoming) -> Result<Outgoing, Failure> {
    let form = form(host, incoming).await?;
    let fields = match fields_of(form).and_then(|fields| client(&fields).map(|()| fields)) {
        Ok(fields) => fields,
        Err(error) => return Ok(error.outgoing()),
    };
    let resources = fields.all("resource");
    if resources.iter().any(|one| !vouches_for(&host.address, one)) {
        return Ok(OAuthError::new("invalid_target", "The control plane does not vouch for that resource.").outgoing());
    }
    let (device_code, row) = in_write!(&host.store, tx => begin_device(&tx, CLIENT_ID, &resources).await)?;
    let verification = endpoint(host, SIGN_IN_PAGE_PATH);
    let mut complete = Url::parse(&verification).map_err(|_| Failure::internal("the sign-in page is not a URL"))?;
    complete.query_pairs_mut().append_pair("user_code", &shown_user_code(&row.user_code));
    Outgoing::json(
        200,
        &json!({
            "device_code": device_code,
            "user_code": shown_user_code(&row.user_code),
            "verification_uri": verification,
            "verification_uri_complete": String::from(complete),
            "expires_in": DEVICE_CODE_LIFE / SECOND,
            "interval": DEVICE_INTERVAL_SECONDS,
        }),
    )
}
