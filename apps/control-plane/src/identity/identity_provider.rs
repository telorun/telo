//! The OpenID Connect provider sign-in may be federated to: its settings, its client secret sealed under the
//! control plane's own key, and the authorization code flow with it. No Node twin.

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use telorun_deploy_protocol::{decode_base64url, encode_base64url};
use telorun_http_transport::http::{Method, StatusCode};
use telorun_http_transport::{Body, Deadlines, HttpClient, Request};
use url::Url;

use super::accounts::audited_host;
use super::issuer_keys::{IssuerKeys, IssuerSource, VerificationFailure};
use super::jwt::{TokenRefusal, UnverifiedToken};
use crate::bounds::{IDENTITY_PROVIDER_ANSWER_BYTES, IDENTITY_PROVIDER_TIMEOUT, ISSUER_CLOCK_SKEW, SECOND};
use crate::error::Failure;
use crate::sealing::data_keys::{DataKeys, SealedField};
use crate::store::{host_state, Tx};

const SETTING: &str = "identity_provider";
/// Where the provider sends a person back, below the address.
pub const CALLBACK_PATH: &str = "/oauth/callback";
const DEADLINES: Deadlines = Deadlines {
    connect: IDENTITY_PROVIDER_TIMEOUT,
    idle: IDENTITY_PROVIDER_TIMEOUT,
    overall: Some(IDENTITY_PROVIDER_TIMEOUT),
};

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Kept {
    issuer: String,
    client_id: String,
    /// Sealed, then unpadded base64url.
    client_secret: String,
}

pub struct IdentityProvider {
    pub issuer: String,
    pub client_id: String,
    pub client_secret: String,
}

fn secret_field() -> SealedField {
    SealedField { of: "identity_provider", id: "1".to_owned(), field: "client_secret" }
}

pub async fn identity_provider(tx: &Tx<'_>, keys: &DataKeys) -> Result<Option<IdentityProvider>, Failure> {
    let Some(kept) = host_state::read::<Kept>(tx, SETTING).await? else { return Ok(None) };
    let sealed =
        decode_base64url(&kept.client_secret).ok_or_else(|| Failure::internal("the client secret does not read"))?;
    let client_secret = keys.system(tx).await?.unseal(&sealed, &secret_field())?;
    Ok(Some(IdentityProvider { issuer: kept.issuer, client_id: kept.client_id, client_secret }))
}

/// The issuer and client sign-in is federated to, without the secret.
pub async fn identity_provider_shown(tx: &Tx<'_>) -> Result<Option<(String, String)>, Failure> {
    Ok(host_state::read::<Kept>(tx, SETTING).await?.map(|kept| (kept.issuer, kept.client_id)))
}

pub async fn set_identity_provider(tx: &Tx<'_>, keys: &DataKeys, provider: &IdentityProvider) -> Result<(), Failure> {
    let sealed = keys.system(tx).await?.seal(&provider.client_secret, &secret_field())?;
    let kept = Kept {
        issuer: provider.issuer.clone(),
        client_id: provider.client_id.clone(),
        client_secret: encode_base64url(&sealed),
    };
    host_state::write(tx, SETTING, &kept).await?;
    audited_host(tx, "identity_provider.set", json!({ "issuer": provider.issuer, "clientId": provider.client_id }))
        .await
}

/// Whether one was set.
pub async fn unset_identity_provider(tx: &Tx<'_>) -> Result<Option<String>, Failure> {
    let Some(kept) = host_state::read::<Kept>(tx, SETTING).await? else { return Ok(None) };
    tx.run("DELETE FROM host_state WHERE name = ?", crate::values![SETTING]).await?;
    audited_host(tx, "identity_provider.unset", json!({ "issuer": kept.issuer })).await?;
    Ok(Some(kept.issuer))
}

/// An issuer as it may be set: an https URL.
pub fn issuer_refusal(issuer: &str) -> Option<String> {
    match Url::parse(issuer) {
        Ok(url) if url.scheme() == "https" && url.query().is_none() && url.fragment().is_none() => None,
        _ => Some(format!("{issuer} is not an issuer: it is an https URL, as https://login.example.com")),
    }
}

/// The provider's endpoints, from its OpenID Connect discovery document.
pub struct Endpoints {
    pub authorization: String,
    pub token: String,
}

pub async fn endpoints(http: &HttpClient, issuer: &str) -> Result<Endpoints, String> {
    let url = format!("{}/.well-known/openid-configuration", issuer.trim_end_matches('/'));
    let request = Request::builder().method(Method::GET).uri(&url).header("accept", "application/json");
    let request = request.body(Body::empty()).map_err(|_| format!("{url} is not a URL"))?;
    let (status, document) = answered(http, request, &url).await?;
    if status != StatusCode::OK {
        return Err(format!("{url} answered {}", status.as_u16()));
    }
    let Some(Value::Object(document)) = document else { return Err(format!("{url} is not a JSON object")) };
    if document.get("issuer").and_then(Value::as_str) != Some(issuer) {
        return Err(format!("{url} names another issuer"));
    }
    let endpoint = |name: &str| {
        let value = document.get(name).and_then(Value::as_str).filter(|value| value.starts_with("https://"));
        value.map(str::to_owned).ok_or_else(|| format!("{url} carries no https '{name}'"))
    };
    Ok(Endpoints { authorization: endpoint("authorization_endpoint")?, token: endpoint("token_endpoint")? })
}

/// Where a person is sent to sign in at the provider.
pub fn authorization_url(
    endpoints: &Endpoints,
    provider: &IdentityProvider,
    redirect_uri: &str,
    state: &str,
    nonce: &str,
    challenge: &str,
) -> Result<String, String> {
    let mut url =
        Url::parse(&endpoints.authorization).map_err(|_| "its authorization endpoint is not a URL".to_owned())?;
    url.query_pairs_mut()
        .append_pair("response_type", "code")
        .append_pair("client_id", &provider.client_id)
        .append_pair("redirect_uri", redirect_uri)
        .append_pair("scope", "openid email profile")
        .append_pair("state", state)
        .append_pair("nonce", nonce)
        .append_pair("code_challenge", challenge)
        .append_pair("code_challenge_method", "S256");
    Ok(url.into())
}

/// The ID token a code is worth, asked of the provider as its client (`client_secret_basic`).
pub async fn exchange_code(
    http: &HttpClient,
    endpoints: &Endpoints,
    provider: &IdentityProvider,
    code: &str,
    redirect_uri: &str,
    verifier: &str,
) -> Result<String, String> {
    let form = url::form_urlencoded::Serializer::new(String::new())
        .append_pair("grant_type", "authorization_code")
        .append_pair("code", code)
        .append_pair("redirect_uri", redirect_uri)
        .append_pair("code_verifier", verifier)
        .finish();
    let encode = |text: &str| url::form_urlencoded::byte_serialize(text.as_bytes()).collect::<String>();
    let basic = base64_standard(&format!("{}:{}", encode(&provider.client_id), encode(&provider.client_secret)));
    let request = Request::builder()
        .method(Method::POST)
        .uri(&endpoints.token)
        .header("accept", "application/json")
        .header("content-type", "application/x-www-form-urlencoded")
        .header("authorization", format!("Basic {basic}"));
    let request = request.body(Body::from(form)).map_err(|_| "its token endpoint is not a URL".to_owned())?;
    let (status, answer) = answered(http, request, &endpoints.token).await?;
    let error = answer.as_ref().and_then(|answer| answer.get("error")).and_then(Value::as_str).map(str::to_owned);
    if status != StatusCode::OK {
        return Err(format!("its token endpoint answered {} {}", status.as_u16(), error.unwrap_or_default()));
    }
    let token = answer.as_ref().and_then(|answer| answer.get("id_token")).and_then(Value::as_str);
    token.map(str::to_owned).ok_or_else(|| "its token endpoint gave no ID token".to_owned())
}

fn base64_standard(text: &str) -> String {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD.encode(text)
}

/// An ID token's claims, once its signature, issuer, audience, time and nonce hold.
pub async fn verified_claims(
    issuers: &IssuerKeys,
    provider: &IdentityProvider,
    id_token: &str,
    nonce: &str,
    now: i64,
) -> Result<Map<String, Value>, String> {
    let token = UnverifiedToken::read(id_token).map_err(|TokenRefusal(why)| why)?;
    let source = IssuerSource { issuer: provider.issuer.clone(), jwks: None, ca: None };
    match issuers.verify(&source, &token, now).await {
        Ok(()) => {}
        Err(VerificationFailure::Refused(TokenRefusal(why))) => return Err(why),
        Err(VerificationFailure::Unavailable(unavailable)) => return Err(unavailable.reason),
    }
    let claims = token.claims;
    let text = |name: &str| claims.get(name).and_then(Value::as_str);
    if text("iss") != Some(provider.issuer.as_str()) {
        return Err("the ID token is of another issuer".to_owned());
    }
    let for_us = match claims.get("aud") {
        Some(Value::String(one)) => one == &provider.client_id,
        Some(Value::Array(several)) => several.iter().any(|one| one.as_str() == Some(provider.client_id.as_str())),
        _ => false,
    };
    if !for_us {
        return Err("the ID token is for another client".to_owned());
    }
    let expires_at = claims.get("exp").and_then(Value::as_f64).map(|seconds| (seconds * SECOND as f64) as i64);
    if !expires_at.is_some_and(|at| at > now - ISSUER_CLOCK_SKEW) {
        return Err("the ID token is over".to_owned());
    }
    if text("nonce") != Some(nonce) {
        return Err("the ID token is not the answer to this sign-in".to_owned());
    }
    if !text("sub").is_some_and(|subject| !subject.is_empty()) {
        return Err("the ID token carries no 'sub'".to_owned());
    }
    Ok(claims)
}

/// The status, and the JSON it answered. A redirect is answered as it is, not followed.
async fn answered(http: &HttpClient, request: Request<Body>, url: &str) -> Result<(StatusCode, Option<Value>), String> {
    let response = http.send(request, DEADLINES).await.map_err(|error| format!("{url}: {}", error.message))?;
    let status = response.status();
    let body = response.into_body().read_to_end(IDENTITY_PROVIDER_ANSWER_BYTES).await;
    let body = body.map_err(|error| format!("{url}: {}", error.message))?;
    Ok((status, serde_json::from_slice(&body).ok()))
}
