//! Each issuer's signing keys: given with its trust, or found by discovery and kept a while. No Node twin.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};

use serde_json::Value;
use telorun_http_transport::http::{Method, StatusCode};
use telorun_http_transport::{Body, ClientTls, Deadlines, EgressPolicy, HttpClient, Request, Roots};
use url::Url;

use super::jwt::{verify_signature, KeySet, Signature, TokenRefusal, UnverifiedToken};
use crate::bounds::{
    ISSUERS, ISSUER_ANSWER_BYTES, ISSUER_FAILED_RETRY, ISSUER_KEYS_AGE, ISSUER_TIMEOUT, ISSUER_UNKNOWN_KEY_REFETCH,
};
use crate::outbound::provider;

/// An issuer, and where its keys are when discovery is not how they are found.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct IssuerSource {
    /// Exactly the token's `iss`.
    pub issuer: String,
    /// Its key set itself, as JSON, for an issuer that cannot be reached.
    pub jwks: Option<String>,
    /// PEM certificates its servers' chains must end in, and no other.
    pub ca: Option<String>,
}

/// An issuer whose keys cannot be obtained, with none kept.
#[derive(Debug, Clone)]
pub struct IssuerUnavailable {
    pub issuer: String,
    pub reason: String,
}

#[derive(Debug)]
pub enum VerificationFailure {
    Refused(TokenRefusal),
    Unavailable(IssuerUnavailable),
}

impl From<TokenRefusal> for VerificationFailure {
    fn from(refusal: TokenRefusal) -> Self {
        Self::Refused(refusal)
    }
}

#[derive(Default)]
struct Kept {
    keys: Option<(KeySet, i64)>,
    attempted_at: Option<i64>,
    failure: Option<IssuerUnavailable>,
}

/// A stale set is refreshed on use; when the refresh fails the stale one keeps answering, and only an
/// issuer with no set at all is unavailable.
pub struct IssuerKeys {
    http: HttpClient,
    egress: EgressPolicy,
    issuers: Mutex<HashMap<IssuerSource, Arc<tokio::sync::Mutex<Kept>>>>,
}

const DEADLINES: Deadlines = Deadlines { connect: ISSUER_TIMEOUT, idle: ISSUER_TIMEOUT, overall: Some(ISSUER_TIMEOUT) };

impl IssuerKeys {
    /// Every connection is judged by `egress`; an issuer without certificates of its own is held to `tls`.
    pub fn new(tls: ClientTls, egress: EgressPolicy) -> Self {
        Self { http: HttpClient::tcp(Some(tls), egress.clone()), egress, issuers: Mutex::default() }
    }

    /// Holds a token to the keys of the issuer it states, which the caller knows to be `source`.
    pub async fn verify(
        &self,
        source: &IssuerSource,
        token: &UnverifiedToken<'_>,
        now: i64,
    ) -> Result<(), VerificationFailure> {
        // Judged before anything is fetched.
        token.algorithm()?;
        let unknown = || TokenRefusal("the identity token is signed by a key its issuer does not publish".to_owned());
        if let Some(jwks) = &source.jwks {
            let keys = serde_json::from_str(jwks).ok().and_then(|value| KeySet::read(&value));
            let keys = keys.ok_or_else(|| {
                VerificationFailure::Unavailable(IssuerUnavailable {
                    issuer: source.issuer.clone(),
                    reason: "the key set given for it is none".to_owned(),
                })
            })?;
            return match verify_signature(token, &keys)? {
                Signature::Holds => Ok(()),
                Signature::UnknownKey => Err(unknown().into()),
            };
        }
        let state = self.state(source);
        // One at a time asks an issuer; who waits finds what was fetched.
        let mut kept = state.lock().await;
        let fresh = kept.keys.as_ref().is_some_and(|(_, at)| now - at < ISSUER_KEYS_AGE);
        let backing_off = kept.failure.is_some() && kept.attempted_at.is_some_and(|at| now - at < ISSUER_FAILED_RETRY);
        if !fresh && !backing_off {
            self.refresh(source, &mut kept, now).await;
        }
        if let Signature::Holds = verify_signature(token, kept.usable()?)? {
            return Ok(());
        }
        if kept.attempted_at.is_some_and(|at| now - at < ISSUER_UNKNOWN_KEY_REFETCH) {
            return Err(unknown().into());
        }
        self.refresh(source, &mut kept, now).await;
        if let Some(failure) = &kept.failure {
            // The set in hand cannot decide the token.
            return Err(VerificationFailure::Unavailable(failure.clone()));
        }
        match verify_signature(token, kept.usable()?)? {
            Signature::Holds => Ok(()),
            Signature::UnknownKey => Err(unknown().into()),
        }
    }

    fn state(&self, source: &IssuerSource) -> Arc<tokio::sync::Mutex<Kept>> {
        let mut issuers = self.issuers.lock().unwrap_or_else(PoisonError::into_inner);
        if issuers.len() >= ISSUERS && !issuers.contains_key(source) {
            issuers.clear();
        }
        Arc::clone(issuers.entry(source.clone()).or_default())
    }

    async fn refresh(&self, source: &IssuerSource, kept: &mut Kept, now: i64) {
        kept.attempted_at = Some(now);
        match self.fetch(source).await {
            Ok(keys) => {
                kept.keys = Some((keys, now));
                kept.failure = None;
            }
            Err(reason) => {
                let cached = kept.keys.is_some();
                tracing::warn!(issuer = %source.issuer, reason, cached, "an issuer's keys could not be fetched");
                kept.failure = Some(IssuerUnavailable { issuer: source.issuer.clone(), reason });
            }
        }
    }

    async fn fetch(&self, source: &IssuerSource) -> Result<KeySet, String> {
        let http = match &source.ca {
            None => self.http.clone(),
            Some(ca) => {
                let tls = Roots::pinned(ca.as_bytes()).and_then(|roots| ClientTls::new(provider(), roots));
                HttpClient::tcp(Some(tls.map_err(|error| error.message)?), self.egress.clone())
            }
        };
        let url = self.key_set_url(&http, source).await?;
        match get(&http, &url).await? {
            (StatusCode::OK, Some(value)) => {
                KeySet::read(&value).ok_or_else(|| format!("{url} is not a JSON Web Key Set"))
            }
            (StatusCode::OK, None) => Err(format!("{url} answered no JSON")),
            (status, _) => Err(format!("{url} answered {}", status.as_u16())),
        }
    }

    /// RFC 8414 metadata, else the OpenID Connect discovery document, whose issuer must be the one asked.
    async fn key_set_url(&self, http: &HttpClient, source: &IssuerSource) -> Result<String, String> {
        let issuer = &source.issuer;
        let parsed = Url::parse(issuer).map_err(|_| "its issuer is not a URL".to_owned())?;
        if parsed.scheme() != "https" {
            return Err("its issuer is not an https URL".to_owned());
        }
        let origin = parsed.origin().ascii_serialization();
        let path = parsed.path().trim_end_matches('/');
        let candidates = [
            format!("{origin}/.well-known/oauth-authorization-server{path}"),
            format!("{}/.well-known/openid-configuration", issuer.trim_end_matches('/')),
        ];
        let mut answers = Vec::new();
        for candidate in candidates {
            let (status, value) = get(http, &candidate).await?;
            if status != StatusCode::OK {
                answers.push(format!("{candidate} answered {}", status.as_u16()));
                continue;
            }
            let Some(Value::Object(metadata)) = value else { return Err(format!("{candidate} is not a JSON object")) };
            if metadata.get("issuer").and_then(Value::as_str) != Some(issuer) {
                return Err(format!("{candidate} names another issuer"));
            }
            let url = metadata.get("jwks_uri").and_then(Value::as_str).filter(|url| url.starts_with("https://"));
            return url.map(str::to_owned).ok_or_else(|| format!("{candidate} carries no https 'jwks_uri'"));
        }
        Err(format!("no authorization server metadata: {}", answers.join("; ")))
    }
}

impl Kept {
    fn usable(&self) -> Result<&KeySet, VerificationFailure> {
        match (&self.keys, &self.failure) {
            (Some((keys, _)), _) => Ok(keys),
            (None, Some(failure)) => Err(VerificationFailure::Unavailable(failure.clone())),
            (None, None) => Err(VerificationFailure::Unavailable(IssuerUnavailable {
                issuer: String::new(),
                reason: "its keys were not fetched".to_owned(),
            })),
        }
    }
}

/// The status, and the JSON of a success. A redirect is answered as it is, not followed.
async fn get(http: &HttpClient, url: &str) -> Result<(StatusCode, Option<Value>), String> {
    let request = Request::builder().method(Method::GET).uri(url).header("accept", "application/json");
    let request = request.body(Body::empty()).map_err(|_| format!("{url} is not a URL"))?;
    let response = http.send(request, DEADLINES).await.map_err(|error| error.message)?;
    let status = response.status();
    if status != StatusCode::OK {
        return Ok((status, None));
    }
    let body = response.into_body().read_to_end(ISSUER_ANSWER_BYTES).await.map_err(|error| error.message)?;
    Ok((status, serde_json::from_slice(&body).ok()))
}
