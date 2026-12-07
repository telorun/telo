//! The authorization endpoint: a request redirecting to an admitted place is kept and sent to the sign-in page;
//! one redirecting anywhere else is answered with a page, never a redirect. No Node twin.

use telorun_http_transport::http::header::LOCATION;
use url::Url;

use super::html::{page, text};
use super::sign_in_page::identity_begin;
use super::{endpoint, Fields, CLIENT_ID, SIGN_IN_PAGE_PATH};
use crate::error::Failure;
use crate::host::Host;
use crate::identity::access_tokens::vouches_for;
use crate::identity::accounts::password_sign_in_exists;
use crate::identity::identity_provider::identity_provider_shown;
use crate::identity::sign_in_codes::live_code_exists;
use crate::identity::authorizations::{begin_request, NewRequest, AUTHORIZE};
use crate::identity::origins::{admitted, is_loopback_redirect, origin_of};
use crate::protocol::message::Outgoing;
use crate::{in_read, in_write};

/// Whether a client may be redirected to `redirect`: the control plane's own origin, a listed one, Studio
/// desktop's, or an RFC 8252 loopback.
pub async fn admitted_redirect(host: &Host, redirect: &str) -> Result<bool, Failure> {
    let Ok(url) = Url::parse(redirect) else { return Ok(false) };
    if url.fragment().is_some() || !url.username().is_empty() || url.password().is_some() {
        return Ok(false);
    }
    if is_loopback_redirect(&url) {
        return Ok(true);
    }
    let Some(origin) = origin_of(redirect) else { return Ok(false) };
    in_read!(&host.store, tx => admitted(&tx, &host.origins, &origin).await)
}

/// The redirect of an error (RFC 6749 §4.1.2.1), with the issuer (RFC 9207).
pub fn redirected(
    host: &Host,
    redirect: &str,
    answer: &[(&str, &str)],
    state: Option<&str>,
) -> Result<Outgoing, Failure> {
    let mut url = Url::parse(redirect).map_err(|_| Failure::internal("an admitted redirect is not a URL"))?;
    {
        let mut pairs = url.query_pairs_mut();
        for (name, value) in answer {
            pairs.append_pair(name, value);
        }
        if let Some(state) = state {
            pairs.append_pair("state", state);
        }
        pairs.append_pair("iss", &host.address);
    }
    Ok(Outgoing::empty(303).header(LOCATION, String::from(url)))
}

/// With an identity provider and nothing to type at the page — no account signs in with a password and no
/// sign-in code waits to be redeemed — the page would only offer the provider, so the request goes there at once.
async fn goes_straight_to_the_identity_provider(host: &Host) -> Result<bool, Failure> {
    in_read!(&host.store, tx => {
        Ok(identity_provider_shown(&tx).await?.is_some()
            && !password_sign_in_exists(&tx).await?
            && !live_code_exists(&tx).await?)
    })
}

pub async fn authorize(host: &Host, query: Vec<(String, String)>) -> Result<Outgoing, Failure> {
    let refused = |why: &str| Ok(page(400, "Sign-in refused", &text(why)));
    let fields = match Fields::new(query) {
        Ok(fields) => fields,
        Err(why) => return refused(&format!("The sign-in request is malformed: {why}.")),
    };
    if fields.get("client_id") != Some(CLIENT_ID) {
        return refused("The sign-in request names no client this control plane knows.");
    }
    let Some(redirect) = fields.get("redirect_uri").map(str::to_owned) else {
        return refused("The sign-in request names no redirect.");
    };
    if !admitted_redirect(host, &redirect).await? {
        return refused(
            "The sign-in request would send you to a page this control plane does not admit. Its operator lists \
             origins with telo-control-plane origins add.",
        );
    }
    let state = fields.get("state").map(str::to_owned);
    let error = |error: &str, why: &str| {
        redirected(host, &redirect, &[("error", error), ("error_description", why)], state.as_deref())
    };
    if fields.get("response_type") != Some("code") {
        return error("unsupported_response_type", "Only the authorization code is served.");
    }
    let Some(challenge) = fields.get("code_challenge").map(str::to_owned) else {
        return error("invalid_request", "PKCE is required: send code_challenge with S256.");
    };
    if fields.get("code_challenge_method") != Some("S256") {
        return error("invalid_request", "PKCE with S256 only.");
    }
    if fields.get("scope").is_some_and(|scope| !scope.trim().is_empty()) {
        return error("invalid_scope", "This control plane has no scopes.");
    }
    let resources = fields.all("resource");
    if resources.iter().any(|resource| !vouches_for(&host.address, resource)) {
        return error("invalid_target", "The control plane does not vouch for that resource.");
    }
    let request = NewRequest {
        kind: AUTHORIZE,
        client_id: CLIENT_ID.to_owned(),
        redirect_uri: Some(redirect.clone()),
        state: state.clone(),
        code_challenge: Some(challenge),
        dpop_jkt: fields.get("dpop_jkt").map(str::to_owned),
        resources,
        user_code: None,
    };
    let begun = in_write!(&host.store, tx => begin_request(&tx, request.clone()).await);
    let row = match begun {
        Ok(row) => row,
        Err(Failure::Refused(refusal)) if refusal.code() == "overloaded" => {
            return error("temporarily_unavailable", "Too many sign-ins are under way; try again shortly.");
        }
        Err(failure) => return Err(failure),
    };
    if goes_straight_to_the_identity_provider(host).await? {
        return identity_begin(host, &row).await;
    }
    let mut sign_in = Url::parse(&endpoint(host, SIGN_IN_PAGE_PATH))
        .map_err(|_| Failure::internal("the sign-in page is not a URL"))?;
    sign_in.query_pairs_mut().append_pair("request", &row.id);
    Ok(Outgoing::empty(303).header(LOCATION, String::from(sign_in)))
}
