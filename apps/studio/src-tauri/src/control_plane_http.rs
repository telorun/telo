//! What the shell asks a control plane over the network (deploy protocol §2,
//! §3.2 and §3.4): its discovery, its authorization server's metadata, token
//! and revocation requests carrying the webview's proof, the redemption of a
//! sign-in code, and a private CA's file. A pinned control plane is reached by
//! a client whose only root is the pinned certificate; nothing else is sent to
//! it before that certificate is found. No redirect is ever followed by the
//! client itself. No Tauri: compiled and tested without the shell.

use std::time::Duration;

use serde::Deserialize;
use url::Url;

use crate::cloud_error::CloudError;
use crate::control_plane_rules::{
    ca_fingerprint, hop, normalize_address, pem_certificates, pinned_root, Hop, CA_FILE_LIMIT,
};
use crate::loopback_redirect::{denial, read_callback, Callback};

pub const CLIENT_ID: &str = "studio";
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(20);
/// Redirects a sign-in code's redemption follows before it gives up.
const HOPS: usize = 5;

/// A client for one control plane: public roots, or one pinned root.
#[derive(Clone)]
pub struct ControlPlaneHttp {
    client: reqwest::Client,
}

/// The control plane as its discovery names it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Discovered {
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AuthorizationServer {
    pub authorization_endpoint: String,
    pub token_endpoint: String,
    pub revocation_endpoint: String,
}

#[derive(Debug, Deserialize)]
pub struct IssuedToken {
    pub access_token: String,
    pub token_type: Option<String>,
    pub expires_in: u64,
    pub refresh_token: Option<String>,
}

#[derive(Debug)]
pub enum TokenFailure {
    /// An OAuth error code (RFC 6749 §5.2); its body is never echoed.
    Refused(String),
    Unreachable(String),
}

/// One token request's outcome, and the nonce the answer handed out.
pub struct TokenOutcome {
    pub result: Result<IssuedToken, TokenFailure>,
    pub nonce: Option<String>,
}

#[derive(Deserialize)]
struct OAuthRefusal {
    error: String,
}

pub(crate) fn install_provider() {
    // reqwest is built without a TLS provider of its own; an `Err` only means
    // another component installed one first.
    let _ = rustls::crypto::ring::default_provider().install_default();
}

fn builder() -> reqwest::ClientBuilder {
    install_provider();
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(CONNECT_TIMEOUT)
        .timeout(REQUEST_TIMEOUT)
}

fn built(builder: reqwest::ClientBuilder) -> Result<reqwest::Client, CloudError> {
    builder.build().map_err(|error| {
        CloudError::control_plane_unreachable(format!("The HTTP client could not be built: {error}"))
    })
}

/// reqwest's own text names the URL; the cause chain explains the failure.
pub fn transport_reason(error: &reqwest::Error) -> String {
    let mut reason = error.to_string();
    let mut source = std::error::Error::source(error);
    while let Some(cause) = source {
        reason.push_str(&format!(": {cause}"));
        source = cause.source();
    }
    reason
}

/// Where a document of the address is read: the well-known segment inserted
/// before the address's path (RFC 8615, as RFC 9728 does it).
pub fn well_known_url(address: &str, name: &str) -> String {
    let url = Url::parse(address).expect("a normalized address parses");
    let origin = url.origin().ascii_serialization();
    let path = if url.path() == "/" { "" } else { url.path() };
    format!("{origin}/.well-known/{name}{path}")
}

/// What a discovery document says of `address`: a control plane that is its
/// own authorization server for client `studio` (§3.4), or a refusal.
pub fn classify_discovery(address: &str, body: &serde_json::Value) -> Result<Discovered, CloudError> {
    if body.get("protocol").and_then(|v| v.as_str()) != Some("telo-deploy") {
        return Err(CloudError::not_a_control_plane(format!(
            "{address} is not a Telo server: it answers no discovery."
        )));
    }
    let answered = body.get("address").and_then(|v| v.as_str()).and_then(normalize_address);
    if answered.as_deref() != Some(address) {
        return Err(CloudError::not_a_control_plane(format!(
            "{address} answered a discovery for another address; Studio sends it nothing."
        )));
    }
    let own_oauth = body.get("authorization").and_then(|v| v.as_array()).into_iter().flatten().any(|way| {
        way.get("type").and_then(|v| v.as_str()) == Some("oauth")
            && way.get("issuer").and_then(|v| v.as_str()).and_then(normalize_address).as_deref()
                == Some(address)
            && way.get("clientId").and_then(|v| v.as_str()) == Some(CLIENT_ID)
    });
    if !own_oauth {
        return Err(CloudError::not_a_control_plane(format!(
            "{address} is a deploy host Studio cannot sign in to: it is not its own authorization server."
        )));
    }
    let host =
        Url::parse(address).ok().and_then(|url| url.host_str().map(str::to_string)).unwrap_or_default();
    let name = body
        .get("name")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .map(str::to_string)
        .unwrap_or(host);
    Ok(Discovered { name })
}

/// The authorization server's endpoints from its RFC 8414 metadata, each of
/// the issuer's own origin.
pub fn read_metadata(issuer: &str, body: &serde_json::Value) -> Result<AuthorizationServer, CloudError> {
    let refuse =
        |what: String| CloudError::not_a_control_plane(format!("{issuer}'s sign-in metadata {what}."));
    if body.get("issuer").and_then(|v| v.as_str()).and_then(normalize_address).as_deref() != Some(issuer) {
        return Err(refuse("names another issuer".to_string()));
    }
    if let Some(methods) = body.get("code_challenge_methods_supported").and_then(|v| v.as_array()) {
        if !methods.iter().any(|m| m.as_str() == Some("S256")) {
            return Err(refuse("does not offer PKCE with S256".to_string()));
        }
    }
    let origin =
        Url::parse(issuer).map(|url| url.origin()).map_err(|_| refuse("has no origin".to_string()))?;
    let endpoint = |name: &str| -> Result<String, CloudError> {
        let value = body.get(name).and_then(|v| v.as_str()).unwrap_or("");
        match Url::parse(value) {
            Ok(url) if url.origin() == origin => Ok(value.to_string()),
            _ => Err(refuse(format!("names no {name} of its own"))),
        }
    };
    Ok(AuthorizationServer {
        authorization_endpoint: endpoint("authorization_endpoint")?,
        token_endpoint: endpoint("token_endpoint")?,
        revocation_endpoint: endpoint("revocation_endpoint")?,
    })
}

/// An authorization-code request (§3.4): PKCE S256, the control plane as the
/// one resource, bound to the webview's key (`dpop_jkt`).
pub fn authorize_url(
    server: &AuthorizationServer,
    address: &str,
    redirect_uri: &str,
    state: &str,
    challenge: &str,
    jkt: &str,
) -> Result<String, CloudError> {
    let mut url = Url::parse(&server.authorization_endpoint).map_err(|_| {
        CloudError::not_a_control_plane(format!("{address} names no usable authorization endpoint."))
    })?;
    url.query_pairs_mut()
        .append_pair("response_type", "code")
        .append_pair("client_id", CLIENT_ID)
        .append_pair("redirect_uri", redirect_uri)
        .append_pair("state", state)
        .append_pair("code_challenge", challenge)
        .append_pair("code_challenge_method", "S256")
        .append_pair("resource", address)
        .append_pair("dpop_jkt", jkt);
    Ok(url.into())
}

impl ControlPlaneHttp {
    pub fn public() -> Result<Self, CloudError> {
        Ok(Self { client: built(builder())? })
    }

    /// Verified against `root` alone, the host's name and the certificate's
    /// times as ever.
    pub fn pinned(root: &[u8]) -> Result<Self, CloudError> {
        let certificate = reqwest::Certificate::from_der(root).map_err(|error| {
            CloudError::control_plane_unreachable(format!("The pinned certificate does not read: {error}"))
        })?;
        Ok(Self { client: built(builder().tls_certs_only([certificate]))? })
    }

    async fn json(&self, url: &str, address: &str) -> Result<serde_json::Value, CloudError> {
        let response =
            self.client.get(url).header(reqwest::header::ACCEPT, "application/json").send().await.map_err(
                |error| {
                    CloudError::control_plane_unreachable(format!(
                        "{address} could not be reached: {}",
                        transport_reason(&error)
                    ))
                },
            )?;
        let status = response.status();
        let json = response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .is_some_and(|v| v.contains("application/json"));
        if !status.is_success() || !json {
            return Err(CloudError::not_a_control_plane(format!("{address} answered {status} at {url}.")));
        }
        response.json().await.map_err(|_| {
            CloudError::not_a_control_plane(format!("{address} answered {url} with no JSON document."))
        })
    }

    pub async fn discover(&self, address: &str) -> Result<Discovered, CloudError> {
        let body = self.json(&well_known_url(address, "telo-deploy"), address).await?;
        classify_discovery(address, &body)
    }

    pub async fn authorization_server(&self, issuer: &str) -> Result<AuthorizationServer, CloudError> {
        let body = self.json(&well_known_url(issuer, "oauth-authorization-server"), issuer).await?;
        read_metadata(issuer, &body)
    }

    /// One token request, `proof` sent as `DPoP` so the token is bound to the
    /// webview's key.
    pub async fn token(&self, endpoint: &str, form: &[(&str, &str)], proof: &str) -> TokenOutcome {
        let sent = self
            .client
            .post(endpoint)
            .header(reqwest::header::ACCEPT, "application/json")
            .header("DPoP", proof)
            .form(form)
            .send()
            .await;
        let response = match sent {
            Ok(response) => response,
            Err(error) => {
                return TokenOutcome {
                    result: Err(TokenFailure::Unreachable(transport_reason(&error))),
                    nonce: None,
                }
            }
        };
        let status = response.status();
        let nonce = response.headers().get("dpop-nonce").and_then(|v| v.to_str().ok()).map(str::to_string);
        let body = match response.bytes().await {
            Ok(body) => body,
            Err(error) => {
                return TokenOutcome {
                    result: Err(TokenFailure::Unreachable(transport_reason(&error))),
                    nonce,
                }
            }
        };
        let result = if status.is_success() {
            match serde_json::from_slice::<IssuedToken>(&body) {
                Ok(token) if token.expires_in > 0 && !token.access_token.is_empty() => Ok(token),
                _ => Err(TokenFailure::Unreachable("the token response is malformed".to_string())),
            }
        } else if status.is_server_error() {
            Err(TokenFailure::Unreachable(format!("the token endpoint answered {status}")))
        } else {
            match serde_json::from_slice::<OAuthRefusal>(&body) {
                Ok(refusal) => Err(TokenFailure::Refused(refusal.error)),
                Err(_) => Err(TokenFailure::Unreachable(format!("the token endpoint answered {status}"))),
            }
        };
        TokenOutcome { result, nonce }
    }

    /// RFC 7009.
    pub async fn revoke(&self, endpoint: &str, token: &str) -> Result<(), String> {
        let form = [("token", token), ("token_type_hint", "refresh_token"), ("client_id", CLIENT_ID)];
        let response =
            self.client.post(endpoint).form(&form).send().await.map_err(|error| transport_reason(&error))?;
        if response.status().is_success() {
            Ok(())
        } else {
            Err(format!("the revocation endpoint answered {}", response.status()))
        }
    }

    /// The authorization code a sign-in code buys with no browser: the
    /// authorization is started, the code posted to the sign-in page it waits
    /// at, and the loopback redirect it answers read without being followed.
    pub async fn authorization_code_for(
        &self,
        address: &str,
        authorize_url: &str,
        redirect_uri: &str,
        state: &str,
        sign_in_code: &str,
    ) -> Result<String, CloudError> {
        let redirect = Url::parse(redirect_uri)
            .map_err(|_| CloudError::authorization_failed("The sign-in's loopback redirect is not a URL."))?;
        let unreachable = |error: reqwest::Error| {
            CloudError::control_plane_unreachable(format!(
                "{address} could not be reached: {}",
                transport_reason(&error)
            ))
        };
        // To the sign-in page the authorization waits at.
        let mut page = Url::parse(authorize_url)
            .map_err(|_| CloudError::authorization_failed("The authorization request is not a URL."))?;
        let mut hops = 0;
        let response = loop {
            let response = self.client.get(page.clone()).send().await.map_err(unreachable)?;
            if !response.status().is_redirection() {
                break response;
            }
            hops += 1;
            let location = location_of(&response).unwrap_or_default();
            match hop(&page, &location, address, &redirect) {
                Hop::Follow(next) if hops <= HOPS => page = next,
                Hop::Callback(target) => return code_of(&target, state, address),
                _ => return Err(refused_sign_in(address, None)),
            }
        };
        let request = page.query_pairs().find(|(key, _)| key == "request").map(|(_, v)| v.into_owned());
        let Some(request) = request.filter(|_| response.status().is_success()) else {
            return Err(refused_sign_in(address, Some(response.status())));
        };
        let mut action = page.clone();
        action.set_query(None);
        let posted = self
            .client
            .post(action.clone())
            .form(&[("request", request.as_str()), ("code", sign_in_code)])
            .send()
            .await
            .map_err(unreachable)?;
        let location = location_of(&posted).unwrap_or_default();
        match hop(&action, &location, address, &redirect) {
            Hop::Callback(target) if posted.status().is_redirection() => code_of(&target, state, address),
            _ => Err(CloudError::sign_in_required(format!(
                "{address} did not take the local sign-in code: it is used or over. Print another with `telo-studio-server sign-in`."
            ))),
        }
    }
}

fn location_of(response: &reqwest::Response) -> Option<String> {
    response.headers().get(reqwest::header::LOCATION).and_then(|v| v.to_str().ok()).map(str::to_string)
}

fn refused_sign_in(address: &str, status: Option<reqwest::StatusCode>) -> CloudError {
    let answered = status.map(|status| format!(" (it answered {status})")).unwrap_or_default();
    CloudError::authorization_failed(format!("{address} refused to start the sign-in{answered}."))
}

fn code_of(target: &str, state: &str, address: &str) -> Result<String, CloudError> {
    match read_callback(target, state, address) {
        Callback::Code(code) => Ok(code),
        Callback::Denied { error, description } => Err(denial(&error, description.as_deref())),
        _ => Err(CloudError::authorization_failed(format!(
            "{address} answered the sign-in with no code of this request."
        ))),
    }
}

/// `GET /.well-known/telo-ca.pem` at the address's origin, verifying nothing
/// and sending no credential (§3.2). None when the host answers 404: its
/// certificates are a public CA's.
pub async fn fetch_ca_file(address: &str) -> Result<Option<Vec<u8>>, CloudError> {
    let client = built(builder().tls_danger_accept_invalid_certs(true))?;
    let origin = Url::parse(address).map(|url| url.origin().ascii_serialization()).unwrap_or_default();
    let url = format!("{origin}/.well-known/telo-ca.pem");
    let unreachable = |reason: String| {
        CloudError::control_plane_unreachable(format!("{address}'s CA file could not be read: {reason}"))
    };
    let mut response =
        client.get(&url).send().await.map_err(|error| unreachable(transport_reason(&error)))?;
    if response.status() == reqwest::StatusCode::NOT_FOUND {
        return Ok(None);
    }
    if !response.status().is_success() {
        return Err(unreachable(format!("it answered {}", response.status())));
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|error| unreachable(transport_reason(&error)))? {
        bytes.extend_from_slice(&chunk);
        if bytes.len() > CA_FILE_LIMIT {
            return Err(unreachable("it is larger than 64 KiB".to_string()));
        }
    }
    Ok(Some(bytes))
}

/// The DER of the certificate a control plane is pinned to: its CA file
/// fetched unverified, the one certificate whose fingerprint is `ca`.
pub async fn pinned_root_of(address: &str, ca: &str) -> Result<Vec<u8>, CloudError> {
    let pem = fetch_ca_file(address).await?.ok_or_else(|| {
        CloudError::control_plane_unreachable(format!(
            "{address} offers no CA file, so the CA Studio pinned for it cannot be checked; it is sent nothing."
        ))
    })?;
    pinned_root(&pem, ca).map_err(|reason| CloudError::control_plane_unreachable(format!("{address}: {reason}")))
}

/// The client for a control plane pinned to `ca`: the pinned certificate made
/// the only root, and nothing sent until it is.
pub async fn pinned_client(address: &str, ca: &str) -> Result<ControlPlaneHttp, CloudError> {
    ControlPlaneHttp::pinned(&pinned_root_of(address, ca).await?)
}

/// What the Add control plane window shows before anything is signed in to:
/// the control plane's name and, for one no public CA vouches for, the
/// fingerprint of the CA in its CA file that does.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Inspected {
    pub address: String,
    pub name: String,
    pub ca: Option<String>,
}

pub async fn inspect(address: &str) -> Result<Inspected, CloudError> {
    let public = ControlPlaneHttp::public()?.discover(address).await;
    let failure = match public {
        Ok(found) => return Ok(Inspected { address: address.to_string(), name: found.name, ca: None }),
        // A refusal by a host that answered is final; only a connection that
        // failed (an unknown issuer among the reasons) is worth a CA file.
        Err(failure) if failure.code != "control_plane_unreachable" || !address.starts_with("https://") => {
            return Err(failure)
        }
        Err(failure) => failure,
    };
    let Some(pem) = fetch_ca_file(address).await? else {
        return Err(failure);
    };
    let certificates = pem_certificates(&pem)
        .map_err(|reason| CloudError::control_plane_unreachable(format!("{address}: {reason}")))?;
    for der in certificates {
        // The certificate shown is the one the host's own chain verifies to.
        if let Ok(found) = ControlPlaneHttp::pinned(&der)?.discover(address).await {
            return Ok(Inspected {
                address: address.to_string(),
                name: found.name,
                ca: Some(ca_fingerprint(&der)),
            });
        }
    }
    Err(CloudError::control_plane_unreachable(format!(
        "{} No certificate in its CA file vouches for it either.",
        failure.message
    )))
}

#[cfg(test)]
mod tests {
    use super::*;

    const ADDRESS: &str = "https://telo.example.com/acme";

    #[test]
    fn reads_documents_at_the_well_known_segment_before_the_path() {
        assert_eq!(
            well_known_url(ADDRESS, "telo-deploy"),
            "https://telo.example.com/.well-known/telo-deploy/acme"
        );
        assert_eq!(
            well_known_url("http://127.0.0.1:7600", "telo-deploy"),
            "http://127.0.0.1:7600/.well-known/telo-deploy"
        );
    }

    #[test]
    fn a_control_plane_is_its_own_authorization_server_for_studio() {
        let body = serde_json::json!({
            "protocol": "telo-deploy", "address": ADDRESS, "name": "Acme",
            "authorization": [{ "type": "token" }, { "type": "oauth", "issuer": ADDRESS, "clientId": "studio", "resource": ADDRESS, "scopes": [] }]
        });
        assert_eq!(classify_discovery(ADDRESS, &body), Ok(Discovered { name: "Acme".into() }));
        let mut other = body.clone();
        other["authorization"][1]["issuer"] = "https://accounts.example".into();
        assert_eq!(classify_discovery(ADDRESS, &other).unwrap_err().code, "not_a_control_plane");
        let mut mismatch = body.clone();
        mismatch["address"] = "https://telo.example.com".into();
        assert!(classify_discovery(ADDRESS, &mismatch).unwrap_err().message.contains("another address"));
        let mut unnamed = body;
        unnamed["name"] = serde_json::Value::Null;
        assert_eq!(classify_discovery(ADDRESS, &unnamed).unwrap().name, "telo.example.com");
    }

    #[test]
    fn takes_endpoints_only_of_the_issuers_own_origin() {
        let body = serde_json::json!({
            "issuer": ADDRESS,
            "authorization_endpoint": "https://telo.example.com/acme/oauth/authorize",
            "token_endpoint": "https://telo.example.com/acme/oauth/token",
            "revocation_endpoint": "https://telo.example.com/acme/oauth/revoke",
            "code_challenge_methods_supported": ["S256"]
        });
        let server = read_metadata(ADDRESS, &body).unwrap();
        assert_eq!(server.token_endpoint, "https://telo.example.com/acme/oauth/token");
        let url = Url::parse(
            &authorize_url(&server, ADDRESS, "http://127.0.0.1:5000/callback", "s", "c", "j").unwrap(),
        )
        .unwrap();
        let parameter = |name: &str| url.query_pairs().find(|(k, _)| k == name).unwrap().1.into_owned();
        assert_eq!(parameter("client_id"), "studio");
        assert_eq!(parameter("resource"), ADDRESS);
        assert_eq!(parameter("dpop_jkt"), "j");
        assert_eq!(parameter("code_challenge_method"), "S256");
        let mut foreign = body.clone();
        foreign["token_endpoint"] = "https://evil.example/token".into();
        assert!(read_metadata(ADDRESS, &foreign).is_err());
        let mut plain = body;
        plain["code_challenge_methods_supported"] = serde_json::json!(["plain"]);
        assert!(read_metadata(ADDRESS, &plain).is_err());
    }

    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    /// A control plane's sign-in pages, one request per connection: the
    /// authorization waits at `/sign-in?request=r1`, and a post of the right
    /// sign-in code there is answered with the loopback redirect.
    async fn fake_sign_in_pages(code_taken: &'static str) -> String {
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let address = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
        let issuer = address.clone();
        tokio::spawn(async move {
            let mut state = String::new();
            let mut redirect = String::new();
            loop {
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut request = Vec::new();
                let mut chunk = [0u8; 4096];
                loop {
                    let read = stream.read(&mut chunk).await.unwrap();
                    request.extend_from_slice(&chunk[..read]);
                    let text = String::from_utf8_lossy(&request).to_string();
                    if let Some((head, body)) = text.split_once("\r\n\r\n") {
                        let length = head
                            .lines()
                            .find_map(|line| {
                                line.to_ascii_lowercase()
                                    .strip_prefix("content-length: ")
                                    .map(|n| n.trim().parse::<usize>().unwrap())
                            })
                            .unwrap_or(0);
                        if body.len() >= length {
                            break;
                        }
                    }
                }
                let text = String::from_utf8_lossy(&request).to_string();
                let (head, body) = text.split_once("\r\n\r\n").unwrap();
                let target = Url::parse(&format!("{issuer}{}", head.split(' ').nth(1).unwrap())).unwrap();
                let parameter = |url: &Url, name: &str| {
                    url.query_pairs().find(|(k, _)| k == name).map(|(_, v)| v.into_owned())
                };
                let answer = match (head.split(' ').next().unwrap(), target.path()) {
                    ("GET", "/oauth/authorize") => {
                        state = parameter(&target, "state").unwrap();
                        redirect = parameter(&target, "redirect_uri").unwrap();
                        "HTTP/1.1 303 See Other\r\nLocation: /sign-in?request=r1\r\n".to_string()
                    }
                    ("GET", "/sign-in") => "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\n".to_string(),
                    ("POST", "/sign-in") => {
                        let form: Vec<(String, String)> =
                            url::form_urlencoded::parse(body.as_bytes()).into_owned().collect();
                        let code = form.iter().find(|(k, _)| k == "code").map(|(_, v)| v.as_str());
                        if code == Some(code_taken) && form.iter().any(|(k, v)| k == "request" && v == "r1") {
                            let iss: String =
                                url::form_urlencoded::byte_serialize(issuer.as_bytes()).collect();
                            format!("HTTP/1.1 303 See Other\r\nLocation: {redirect}?code=c1&state={state}&iss={iss}\r\n")
                        } else {
                            "HTTP/1.1 400 Bad Request\r\nContent-Type: text/html\r\n".to_string()
                        }
                    }
                    _ => "HTTP/1.1 404 Not Found\r\n".to_string(),
                };
                let _ = stream
                    .write_all(format!("{answer}Content-Length: 0\r\nConnection: close\r\n\r\n").as_bytes())
                    .await;
            }
        });
        address
    }

    fn server_of(address: &str) -> AuthorizationServer {
        AuthorizationServer {
            authorization_endpoint: format!("{address}/oauth/authorize"),
            token_endpoint: format!("{address}/oauth/token"),
            revocation_endpoint: format!("{address}/oauth/revoke"),
        }
    }

    #[tokio::test]
    async fn a_sign_in_code_buys_the_authorization_code_without_a_browser() {
        let address = fake_sign_in_pages("tsc_good").await;
        let http = ControlPlaneHttp::public().unwrap();
        let redirect_uri = "http://127.0.0.1:5999/callback";
        let authorize = authorize_url(&server_of(&address), &address, redirect_uri, "s1", "c", "j").unwrap();
        assert_eq!(
            http.authorization_code_for(&address, &authorize, redirect_uri, "s1", "tsc_good").await,
            Ok("c1".to_string())
        );
        let refused = http
            .authorization_code_for(&address, &authorize, redirect_uri, "s1", "tsc_used")
            .await
            .unwrap_err();
        assert_eq!(refused.code, "sign_in_required");
    }
}
