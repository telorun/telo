//! One Telo Cloud authorization-code request over a loopback redirect (RFC
//! 8252): the PKCE pair, the authorize URL, and the wait for the callback
//! (`loopback_redirect`). Redeeming the code is `cloud_auth`'s — this module
//! never sees a token.

use url::Url;

use crate::cloud_error::CloudError;
use crate::loopback_redirect::{code_challenge, random_token, LoopbackRedirect};

pub const CLIENT_ID: &str = "telo-studio-desktop";
/// What Studio does in Telo Cloud: act in the user's projects (`cloud:projects.admin`), create one
/// (`cloud:projects.create`) and claim the organization's registry namespace, which a first
/// project needs (`cloud:registry.manage`). A token carries only those the user's role holds.
pub const SCOPE: &str = "openid profile email offline_access cloud:access cloud:projects.admin \
     cloud:projects.create cloud:registry.manage";

pub struct AuthorizationRequest {
    /// Where the system browser is sent.
    pub url: String,
    pub redirect_uri: String,
    pub code_verifier: String,
    state: String,
    issuer: String,
    redirect: LoopbackRedirect,
}

impl AuthorizationRequest {
    /// Binds the loopback port first: the redirect URI names it. `prompt` is
    /// `none` for an authorization that must not ask the user anything.
    pub async fn bind(
        accounts_url: &str,
        resource: &str,
        scope: &str,
        prompt: Option<&str>,
    ) -> Result<Self, CloudError> {
        let redirect = LoopbackRedirect::bind().await?;
        let redirect_uri = redirect.redirect_uri.clone();
        let code_verifier = random_token()?;
        let state = random_token()?;
        let nonce = random_token()?;

        let mut url = Url::parse(&format!("{accounts_url}/oauth2/authorize")).map_err(|error| {
            CloudError::authorization_failed(format!("The identity provider URL is invalid: {error}"))
        })?;
        url.query_pairs_mut()
            .append_pair("response_type", "code")
            .append_pair("client_id", CLIENT_ID)
            .append_pair("redirect_uri", &redirect_uri)
            .append_pair("scope", scope)
            .append_pair("state", &state)
            .append_pair("nonce", &nonce)
            .append_pair("code_challenge", &code_challenge(&code_verifier))
            .append_pair("code_challenge_method", "S256")
            .append_pair("resource", resource);
        if let Some(prompt) = prompt {
            url.query_pairs_mut().append_pair("prompt", prompt);
        }

        Ok(Self {
            url: url.into(),
            redirect_uri,
            code_verifier,
            state,
            issuer: accounts_url.to_string(),
            redirect,
        })
    }

    /// Resolves with the authorization code of the one callback that carries
    /// this request's `state`. The listener closes when this returns.
    pub async fn wait_for_code(self) -> Result<String, CloudError> {
        self.redirect.wait_for_code(self.state, self.issuer).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn the_authorize_url_names_its_loopback_redirect_and_challenge() {
        let request = AuthorizationRequest::bind(
            "https://accounts.telo.run",
            "https://console.telo.cloud/api",
            SCOPE,
            Some("none"),
        )
        .await
        .unwrap();
        let authorize = Url::parse(&request.url).unwrap();
        assert_eq!(authorize.path(), "/oauth2/authorize");
        let parameter =
            |name: &str| authorize.query_pairs().find(|(key, _)| key == name).unwrap().1.into_owned();
        assert_eq!(parameter("redirect_uri"), request.redirect_uri);
        assert_eq!(parameter("client_id"), CLIENT_ID);
        assert_eq!(parameter("prompt"), "none");
        assert_eq!(parameter("code_challenge"), code_challenge(&request.code_verifier));
    }
}
