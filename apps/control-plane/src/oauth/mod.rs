//! The control plane as an OAuth 2.1 authorization server for its own accounts: metadata (RFC 8414), the
//! authorization, token, revocation (RFC 7009) and device (RFC 8628) endpoints, its keys, the identity provider's
//! callback and the sign-in page. Every token is DPoP-bound (RFC 9449), every audience a resource indicator
//! (RFC 8707). No cookie is set. No Node twin.

pub mod authorize;
pub mod cors;
pub mod endpoints;
pub mod html;
pub mod sign_in_page;

use std::sync::Arc;

use serde_json::json;
use telorun_http_transport::http::header::CONTENT_TYPE;
use telorun_http_transport::http::{HeaderName, Method};
use url::form_urlencoded;

use crate::bounds::FORM_BYTES;
use crate::error::Failure;
use crate::host::Host;
use crate::identity::identity_provider::CALLBACK_PATH;
use crate::protocol::message::{body_failure, Incoming, Outgoing};
use crate::protocol::refusal::Refusal;

/// RFC 8414's metadata, the segment inserted before the address's path.
pub const METADATA_PATH: &str = "/.well-known/oauth-authorization-server";
/// Below the address.
pub const AUTHORIZE_PATH: &str = "/oauth/authorize";
pub const TOKEN_PATH: &str = "/oauth/token";
pub const REVOKE_PATH: &str = "/oauth/revoke";
pub const DEVICE_PATH: &str = "/oauth/device/code";
pub const JWKS_PATH: &str = "/oauth/jwks";
pub const SIGN_IN_PAGE_PATH: &str = "/sign-in";
/// The one client: Studio, and the CLI acting as it.
pub const CLIENT_ID: &str = "studio";

/// Answers a request below the address that is the authorization server's; `None` for any other.
pub async fn serve(host: &Arc<Host>, incoming: Incoming, below: &str) -> Result<Option<Outgoing>, Failure> {
    let method = incoming.head.method.clone();
    let query = incoming.query();
    let answer = match (below, method) {
        (AUTHORIZE_PATH, Method::GET) => authorize::authorize(host, query).await?,
        (TOKEN_PATH, Method::POST) => endpoints::token(host, incoming).await?,
        (REVOKE_PATH, Method::POST) => endpoints::revoke(host, incoming).await?,
        (DEVICE_PATH, Method::POST) => endpoints::device(host, incoming).await?,
        (JWKS_PATH, Method::GET | Method::HEAD) => endpoints::jwks(host).await?,
        (CALLBACK_PATH, Method::GET) => sign_in_page::callback(host, query).await?,
        (SIGN_IN_PAGE_PATH, Method::GET) => sign_in_page::shown(host, query).await?,
        (SIGN_IN_PAGE_PATH, Method::POST) => sign_in_page::posted(host, incoming).await?,
        _ => return Ok(None),
    };
    Ok(Some(answer))
}

/// An endpoint's URL, as the address spells it.
pub fn endpoint(host: &Host, path: &str) -> String {
    format!("{}{path}", host.address)
}

/// A form's fields, in order; its body read within `FORM_BYTES`, among the exchanges' bodies in flight.
pub async fn form(host: &Host, incoming: Incoming) -> Result<Vec<(String, String)>, Failure> {
    let declared = incoming.body.size().unwrap_or(FORM_BYTES);
    if declared > FORM_BYTES {
        return Err(Refusal::malformed("/body", &format!("The body is larger than {FORM_BYTES} bytes.")).into());
    }
    let room = u32::try_from(declared.max(1)).unwrap_or(u32::MAX);
    let permit = Arc::clone(&host.limits.exchange_bytes).try_acquire_many_owned(room).map_err(|_| Refusal::busy())?;
    let urlencoded = incoming.header("content-type").is_some_and(|of| {
        of.split(';').next().is_some_and(|of| of.trim().eq_ignore_ascii_case("application/x-www-form-urlencoded"))
    });
    let bytes = incoming.body.read_to_end(FORM_BYTES).await.map_err(|error| body_failure(error.failure, FORM_BYTES))?;
    drop(permit);
    if !urlencoded && !bytes.is_empty() {
        return Err(Refusal::malformed("/body", "The body is not application/x-www-form-urlencoded.").into());
    }
    Ok(form_urlencoded::parse(&bytes).map(|(name, value)| (name.into_owned(), value.into_owned())).collect())
}

/// The fields of a form or a query, each at most once (RFC 6749 §3.1), but `resource` (RFC 8707).
pub struct Fields(Vec<(String, String)>);

impl Fields {
    pub fn new(fields: Vec<(String, String)>) -> Result<Self, String> {
        for (at, (name, _)) in fields.iter().enumerate() {
            if name != "resource" && fields[..at].iter().any(|(earlier, _)| earlier == name) {
                return Err(format!("'{name}' is sent twice"));
            }
        }
        Ok(Self(fields))
    }

    /// A field, `None` where it is left out or empty.
    pub fn get(&self, name: &str) -> Option<&str> {
        self.0
            .iter()
            .find(|(known, _)| known == name)
            .map(|(_, value)| value.as_str())
            .filter(|value| !value.is_empty())
    }

    pub fn all(&self, name: &str) -> Vec<String> {
        self.0.iter().filter(|(known, _)| known == name).map(|(_, value)| value.clone()).collect()
    }
}

/// An error of RFC 6749 §5.2, as the token, revocation and device endpoints answer one.
#[derive(Debug, Clone)]
pub struct OAuthError {
    status: u16,
    error: &'static str,
    description: String,
}

impl OAuthError {
    pub fn new(error: &'static str, description: impl Into<String>) -> Self {
        let status = if error == "invalid_client" { 401 } else { 400 };
        Self { status, error, description: description.into() }
    }

    pub fn error(&self) -> &'static str {
        self.error
    }

    pub fn outgoing(&self) -> Outgoing {
        let body = json!({ "error": self.error, "error_description": self.description });
        Outgoing::empty(self.status).header(CONTENT_TYPE, "application/json").body(body.to_string())
    }
}

/// A header this program writes.
pub fn header_name(name: &'static str) -> HeaderName {
    HeaderName::from_static(name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_field_is_sent_once_but_a_resource() {
        let fields = |pairs: &[(&str, &str)]| {
            Fields::new(pairs.iter().map(|(name, value)| ((*name).to_owned(), (*value).to_owned())).collect())
        };
        assert!(fields(&[("code", "a"), ("code", "b")]).is_err());
        let held = fields(&[("resource", "a"), ("resource", "b"), ("scope", "")]).unwrap();
        assert_eq!(held.all("resource"), ["a", "b"]);
        assert_eq!(held.get("scope"), None);
    }
}
