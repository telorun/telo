//! The control plane as the authorization server of its own accounts: sign-in, DPoP-bound tokens, their ends,
//! origins, the identity provider and devices.

mod support;

use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};

use aws_lc_rs::digest::{digest, SHA256};
use aws_lc_rs::rand::SystemRandom;
use aws_lc_rs::signature::{EcdsaKeyPair, KeyPair, ECDSA_P256_SHA256_FIXED_SIGNING};
use serde_json::{json, Value};
use support::{Answered, Client, Options, Running};
use telo_control_plane::bounds::{DAY, MINUTE};
use telo_control_plane::identity::identity_provider::IdentityProvider;
use telo_control_plane::identity::sign_in_codes::create_sign_in_code;
use telo_control_plane::sign_in_commands::{add_user, listed_users, remove_user, set_provider, UserArguments};
use telorun_deploy_protocol::encode_base64url;
use telorun_http_transport::http::{Method, Request};
use telorun_http_transport::{Body, EgressPolicy, HttpClient};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use url::Url;

const VERIFIER: &str = "a-code-verifier-of-at-least-forty-three-characters";

fn challenge() -> String {
    encode_base64url(digest(&SHA256, VERIFIER.as_bytes()).as_ref())
}

fn form(fields: &[(&str, &str)]) -> String {
    let mut text = url::form_urlencoded::Serializer::new(String::new());
    for (name, value) in fields {
        text.append_pair(name, value);
    }
    text.finish()
}

/// A browser page of Studio, or the CLI: a DPoP key of its own and the nonce last given.
struct Studio<'a> {
    running: &'a Running,
    client: Client,
    key: EcdsaKeyPair,
    nonce: Mutex<Option<String>>,
}

/// What a sign-in gives.
struct Tokens {
    access: String,
    refresh: String,
}

impl<'a> Studio<'a> {
    fn new(running: &'a Running) -> Self {
        let key = EcdsaKeyPair::generate(&ECDSA_P256_SHA256_FIXED_SIGNING).unwrap();
        Self { running, client: Client::of(&running.address), key, nonce: Mutex::new(None) }
    }

    fn url(&self, path: &str) -> String {
        format!("{}{path}", self.running.address)
    }

    /// A proof made now, by the store's clock.
    fn proof(&self, method: &str, url: &str, token: Option<&str>) -> String {
        let point = self.key.public_key().as_ref();
        let jwk = json!({ "kty": "EC", "crv": "P-256", "x": encode_base64url(&point[1..33]), "y": encode_base64url(&point[33..]) });
        let now = (telo_control_plane::instants::now() + self.running.ahead.load(Ordering::SeqCst)) / 1000;
        let mut claims =
            json!({ "htm": method, "htu": url, "iat": now, "jti": telo_control_plane::random::random_hex().unwrap() });
        if let Some(token) = token {
            claims["ath"] = json!(encode_base64url(digest(&SHA256, token.as_bytes()).as_ref()));
        }
        if let Some(nonce) = self.nonce.lock().unwrap().clone() {
            claims["nonce"] = json!(nonce);
        }
        let part = |value: Value| encode_base64url(value.to_string().as_bytes());
        let signed = format!("{}.{}", part(json!({ "typ": "dpop+jwt", "alg": "ES256", "jwk": jwk })), part(claims));
        let signature = self.key.sign(&SystemRandom::new(), signed.as_bytes()).unwrap();
        format!("{signed}.{}", encode_base64url(signature.as_ref()))
    }

    fn noted(&self, answer: &Answered) {
        if let Some(nonce) = answer.headers.get("dpop-nonce").and_then(|value| value.to_str().ok()) {
            *self.nonce.lock().unwrap() = Some(nonce.to_owned());
        }
    }

    async fn post(&self, path: &str, fields: &[(&str, &str)], headers: &[(&str, String)]) -> Answered {
        let mut request = Request::post(self.url(path)).header("content-type", "application/x-www-form-urlencoded");
        for (name, value) in headers {
            request = request.header(*name, value);
        }
        self.client.send(request.body(form(fields).into()).unwrap()).await
    }

    async fn get(&self, path: &str, headers: &[(&str, String)]) -> Answered {
        let mut request = Request::get(self.url(path));
        for (name, value) in headers {
            request = request.header(*name, value);
        }
        self.client.send(request.body(Body::empty()).unwrap()).await
    }

    /// A token request with a proof, made again once with the nonce a refusal gives.
    async fn token(&self, fields: &[(&str, &str)]) -> Answered {
        for _ in 0..2 {
            let proof = self.proof("POST", &self.url("/oauth/token"), None);
            let answer = self.post("/oauth/token", fields, &[("dpop", proof)]).await;
            self.noted(&answer);
            if answer.body["error"] != "use_dpop_nonce" {
                return answer;
            }
        }
        panic!("the nonce given was refused");
    }

    async fn refresh(&self, refresh: &str) -> Answered {
        let address = self.running.address.clone();
        self.token(&[
            ("grant_type", "refresh_token"),
            ("client_id", "studio"),
            ("refresh_token", refresh),
            ("resource", &address),
        ])
        .await
    }

    /// A deploy request with an access token and its proof, made again once with the nonce a refusal gives.
    async fn call(&self, path: &str, access: &str) -> Answered {
        for _ in 0..2 {
            let url = self.url(&format!("/deploy/v1/{path}"));
            let proof = self.proof("GET", &url, Some(access));
            let answer = self
                .get(&format!("/deploy/v1/{path}"), &[("authorization", format!("DPoP {access}")), ("dpop", proof)])
                .await;
            let retry = answer.status == 401 && answer.headers.contains_key("dpop-nonce");
            self.noted(&answer);
            if !retry {
                return answer;
            }
        }
        panic!("the nonce given was refused");
    }

    fn authorize_path(&self, redirect: &str, more: &[(&str, &str)]) -> String {
        let challenge = challenge();
        let mut fields = vec![
            ("response_type", "code"),
            ("client_id", "studio"),
            ("redirect_uri", redirect),
            ("state", "s1"),
            ("code_challenge", &challenge),
            ("code_challenge_method", "S256"),
        ];
        for (name, value) in more {
            fields.retain(|(known, _)| known != name);
            fields.push((name, value));
        }
        fields.retain(|(_, value)| !value.is_empty());
        format!("/oauth/authorize?{}", form(&fields))
    }

    /// The authorization request kept for the sign-in page, by its id.
    async fn begun(&self, redirect: &str) -> String {
        let answer = self.get(&self.authorize_path(redirect, &[]), &[]).await;
        assert_eq!(answer.status, 303, "{}", String::from_utf8_lossy(&answer.bytes));
        let location = Url::parse(&location(&answer)).unwrap();
        assert_eq!(location.path(), "/sign-in");
        query(&location, "request").unwrap()
    }

    async fn exchange(&self, code: &str, redirect: &str) -> Answered {
        let address = self.running.address.clone();
        let fields = [
            ("grant_type", "authorization_code"),
            ("client_id", "studio"),
            ("code", code),
            ("redirect_uri", redirect),
            ("code_verifier", VERIFIER),
            ("resource", &address),
        ];
        self.token(&fields).await
    }

    /// Signed in on the page by `fields` (a sign-in code, or an email and a password), and the code exchanged.
    async fn signed_in(&self, fields: &[(&str, &str)]) -> Tokens {
        let redirect = self.url("/studio/callback");
        let request = self.begun(&redirect).await;
        let mut posted = vec![("request", request.as_str())];
        posted.extend_from_slice(fields);
        let answer = self.post("/sign-in", &posted, &[]).await;
        assert_eq!(answer.status, 303, "{}", String::from_utf8_lossy(&answer.bytes));
        let code = query(&Url::parse(&location(&answer)).unwrap(), "code").unwrap();
        let issued = self.exchange(&code, &redirect).await.ok();
        assert_eq!(issued["token_type"], "DPoP");
        assert_eq!(issued["expires_in"], 300);
        Tokens { access: text(&issued, "access_token"), refresh: text(&issued, "refresh_token") }
    }

    async fn owner(&self) -> Tokens {
        let code = create_sign_in_code(&self.running.host.store, &self.running.host.tokens).await.unwrap().code;
        self.signed_in(&[("code", &code)]).await
    }
}

fn text(value: &Value, member: &str) -> String {
    value[member].as_str().unwrap_or_else(|| panic!("no {member} in {value}")).to_owned()
}

fn location(answer: &Answered) -> String {
    answer.headers.get("location").and_then(|value| value.to_str().ok()).unwrap_or_default().to_owned()
}

fn query(url: &Url, name: &str) -> Option<String> {
    url.query_pairs().find(|(known, _)| known == name).map(|(_, value)| value.into_owned())
}

fn page_text(answer: &Answered) -> String {
    String::from_utf8_lossy(&answer.bytes).into_owned()
}

#[tokio::test]
async fn discovery_offers_the_authorization_server_first_and_its_metadata_says_how() {
    let running = Running::sqlite().await;
    let studio = Studio::new(&running);
    let address = running.address.clone();
    let discovery = studio.get("/.well-known/telo-deploy", &[("origin", "https://anyone.example".to_owned())]).await;
    assert_eq!(discovery.headers["access-control-allow-origin"], "*");
    let ways: Vec<&str> =
        discovery.body["authorization"].as_array().unwrap().iter().map(|way| way["type"].as_str().unwrap()).collect();
    assert_eq!(ways, ["oauth", "sign-in-code", "token", "id-token"]);
    let expected =
        json!({ "type": "oauth", "issuer": address, "clientId": "studio", "resource": address, "scopes": [] });
    assert_eq!(discovery.body["authorization"][0], expected);
    let metadata = studio.get("/.well-known/oauth-authorization-server", &[]).await.ok();
    assert_eq!(metadata["issuer"], json!(address));
    for (member, path) in [
        ("authorization_endpoint", "/oauth/authorize"),
        ("token_endpoint", "/oauth/token"),
        ("revocation_endpoint", "/oauth/revoke"),
        ("device_authorization_endpoint", "/oauth/device/code"),
        ("jwks_uri", "/oauth/jwks"),
    ] {
        assert_eq!(metadata[member], json!(format!("{address}{path}")), "{member}");
    }
    assert_eq!(metadata["code_challenge_methods_supported"], json!(["S256"]));
    assert_eq!(
        metadata["grant_types_supported"],
        json!(["authorization_code", "refresh_token", "urn:ietf:params:oauth:grant-type:device_code"])
    );
    assert_eq!(metadata["dpop_signing_alg_values_supported"], json!(["ES256"]));
}

#[tokio::test]
async fn pkce_is_s256_only_and_a_code_works_once() {
    let running = Running::sqlite().await;
    let studio = Studio::new(&running);
    let redirect = studio.url("/studio/callback");
    for (more, error) in [
        (&[("code_challenge_method", "plain")][..], "invalid_request"),
        (&[("code_challenge", ""), ("code_challenge_method", "")][..], "invalid_request"),
        (&[("response_type", "token")][..], "unsupported_response_type"),
        (&[("resource", "https://elsewhere.example")][..], "invalid_target"),
    ] {
        let answer = studio.get(&studio.authorize_path(&redirect, more), &[]).await;
        assert_eq!(answer.status, 303, "{more:?}");
        let back = Url::parse(&location(&answer)).unwrap();
        assert_eq!(query(&back, "error").as_deref(), Some(error), "{more:?}");
        assert_eq!(query(&back, "state").as_deref(), Some("s1"));
        assert_eq!(query(&back, "iss"), Some(running.address.clone()));
    }
    let code = create_sign_in_code(&running.host.store, &running.host.tokens).await.unwrap().code;
    let request = studio.begun(&redirect).await;
    let answer = studio.post("/sign-in", &[("request", &request), ("code", &code)], &[]).await;
    let issued = query(&Url::parse(&location(&answer)).unwrap(), "code").unwrap();
    let address = running.address.clone();
    let wrong = [
        ("grant_type", "authorization_code"),
        ("client_id", "studio"),
        ("code", issued.as_str()),
        ("redirect_uri", redirect.as_str()),
        ("code_verifier", "another-verifier-of-at-least-forty-three-characters"),
        ("resource", address.as_str()),
    ];
    assert_eq!(studio.token(&wrong).await.body["error"], "invalid_grant");
    // Taken by the try that failed.
    assert_eq!(studio.exchange(&issued, &redirect).await.body["error"], "invalid_grant");
}

#[tokio::test]
async fn every_token_is_bound_to_its_key() {
    let running = Running::sqlite().await;
    let studio = Studio::new(&running);
    let address = running.address.clone();
    let fields = [
        ("grant_type", "refresh_token"),
        ("client_id", "studio"),
        ("refresh_token", "trt_x"),
        ("resource", address.as_str()),
    ];
    let unproved = studio.post("/oauth/token", &fields, &[]).await;
    assert_eq!(unproved.body["error"], "invalid_dpop_proof");
    let unnonced = studio
        .post("/oauth/token", &fields, &[("dpop", studio.proof("POST", &studio.url("/oauth/token"), None))])
        .await;
    assert_eq!(unnonced.body["error"], "use_dpop_nonce");
    assert!(unnonced.headers.contains_key("dpop-nonce"));
    let tokens = studio.owner().await;
    let access = studio.call("access", &tokens.access).await.ok();
    assert_eq!(access["principal"]["type"], "user");
    assert_eq!(access["role"], "admin");
    let thief = Studio::new(&running);
    *thief.nonce.lock().unwrap() = studio.nonce.lock().unwrap().clone();
    assert_eq!(thief.refresh(&tokens.refresh).await.body["error"], "invalid_grant");
    let stolen = thief.call("access", &tokens.access).await;
    assert_eq!(stolen.refused(), (401, "unauthorized"));
    assert!(stolen.headers["www-authenticate"].to_str().unwrap().contains("invalid_token"));
    let bearer = studio.client.with_token(&tokens.access).get("access").await;
    assert_eq!(bearer.refused(), (401, "unauthorized"));
    let as_bearer = studio.client.with_token(&tokens.refresh).get("access").await;
    assert_eq!(as_bearer.refused(), (401, "unauthorized"));
}

#[tokio::test]
async fn a_refresh_token_is_never_rotated_so_concurrent_refreshes_both_succeed() {
    let running = Running::sqlite().await;
    let studio = Studio::new(&running);
    let tokens = studio.owner().await;
    studio.refresh(&tokens.refresh).await.ok();
    let (one, other) = tokio::join!(studio.refresh(&tokens.refresh), studio.refresh(&tokens.refresh));
    for answer in [one, other] {
        let answer = answer.ok();
        assert!(answer.get("refresh_token").is_none(), "{answer}");
        studio.call("access", &text(&answer, "access_token")).await.ok();
    }
}

#[tokio::test]
async fn a_refresh_token_ends_14_days_after_its_last_use_and_90_after_its_sign_in() {
    let running = Running::sqlite().await;
    let studio = Studio::new(&running);
    let kept = studio.owner().await;
    let idle = studio.owner().await;
    running.forward(13 * DAY);
    studio.refresh(&kept.refresh).await.ok();
    running.forward(DAY);
    assert_eq!(studio.refresh(&idle.refresh).await.body["error"], "invalid_grant");
    for days in [12, 13, 13, 13, 13] {
        running.forward(days * DAY);
        studio.refresh(&kept.refresh).await.ok();
    }
    running.forward(12 * DAY);
    assert_eq!(studio.refresh(&kept.refresh).await.body["error"], "invalid_grant");
}

#[tokio::test]
async fn signing_out_ends_the_sign_in_and_its_access_tokens_at_once() {
    let running = Running::sqlite().await;
    let studio = Studio::new(&running);
    let by_refresh = studio.owner().await;
    let by_access = studio.owner().await;
    for (token, tokens) in [(&by_refresh.refresh, &by_refresh), (&by_access.access, &by_access)] {
        studio.call("access", &tokens.access).await.ok();
        let revoked = studio.post("/oauth/revoke", &[("token", token), ("client_id", "studio")], &[]).await;
        assert_eq!(revoked.status, 200);
        assert_eq!(studio.call("access", &tokens.access).await.refused(), (401, "unauthorized"));
        assert_eq!(studio.refresh(&tokens.refresh).await.body["error"], "invalid_grant");
    }
    let unknown = studio.post("/oauth/revoke", &[("token", "anything"), ("client_id", "studio")], &[]).await;
    assert_eq!(unknown.status, 200);
}

#[tokio::test]
async fn studio_desktops_origins_are_admitted_with_no_origin_listed_and_cannot_be_listed() {
    let running = Running::sqlite().await;
    let studio = Studio::new(&running);
    for desktop in ["tauri://localhost", "http://tauri.localhost", "https://tauri.localhost"] {
        let preflight = Request::builder()
            .method(Method::OPTIONS)
            .uri(studio.url("/oauth/token"))
            .header("origin", desktop)
            .header("access-control-request-method", "POST")
            .body(Body::empty())
            .unwrap();
        let preflight = studio.client.send(preflight).await;
        assert_eq!(preflight.status, 204, "{desktop}");
        assert_eq!(preflight.headers["access-control-allow-origin"], desktop);
        let credentialed = studio.get("/deploy/v1/access", &[("origin", desktop.to_owned())]).await;
        assert_ne!(credentialed.status, 403, "{desktop}");
        assert_eq!(credentialed.headers["access-control-allow-origin"], desktop);
        let state = tempfile::tempdir().unwrap();
        let config = telo_control_plane::config::Config::from_env(|name| match name {
            "TELO_CONTROL_PLANE_STATE_DIR" => Some(state.path().display().to_string()),
            "TELO_CONTROL_PLANE_PUBLIC_URL" => Some(running.address.clone()),
            _ => None,
        })
        .map_err(|error| error.0)
        .unwrap();
        let added = telo_control_plane::sign_in_commands::origins_add(&config, desktop).await.unwrap_err();
        assert_eq!(added.message, format!("{desktop} is Studio desktop's origin, which always may"));
        let removed = telo_control_plane::sign_in_commands::origins_remove(&config, desktop).await.unwrap_err();
        assert!(removed.message.contains("cannot be removed"), "{}", removed.message);
    }
}

#[tokio::test]
async fn an_unlisted_origin_gets_no_redirect_and_no_token_and_removing_one_ends_its_sign_ins() {
    let running = Running::sqlite().await;
    let studio = Studio::new(&running);
    let attacker = "https://studio.attacker.example";
    let refused = studio.get(&studio.authorize_path(&format!("{attacker}/callback"), &[]), &[]).await;
    assert_eq!(refused.status, 400);
    assert!(!refused.headers.contains_key("location"));
    assert_eq!(refused.headers["content-security-policy"].to_str().unwrap().contains("frame-ancestors 'none'"), true);
    let from_attacker =
        studio.post("/oauth/token", &[("client_id", "studio")], &[("origin", attacker.to_owned())]).await;
    assert_eq!(from_attacker.refused(), (403, "origin_not_allowed"));
    assert!(!from_attacker.headers.contains_key("access-control-allow-origin"));
    let deploy = studio.get("/deploy/v1/access", &[("origin", attacker.to_owned())]).await;
    assert_eq!(deploy.refused(), (403, "origin_not_allowed"));

    let listed = "https://studio.example.org";
    telo_control_plane::in_write!(&running.host.store, tx => {
        telo_control_plane::identity::origins::add_origin(&tx, listed).await.map(drop)
    })
    .unwrap();
    let preflight = Request::builder()
        .method(Method::OPTIONS)
        .uri(studio.url("/oauth/token"))
        .header("origin", listed)
        .header("access-control-request-method", "POST")
        .body(Body::empty())
        .unwrap();
    let preflight = studio.client.send(preflight).await;
    assert_eq!(preflight.status, 204);
    assert_eq!(preflight.headers["access-control-allow-origin"], listed);
    assert!(preflight.headers["access-control-allow-headers"].to_str().unwrap().contains("DPoP"));
    assert!(preflight.headers["access-control-allow-headers"].to_str().unwrap().contains("Last-Event-ID"));
    assert!(!preflight.headers.contains_key("access-control-allow-credentials"));
    let redirect = format!("{listed}/callback");
    let request = studio.begun(&redirect).await;
    let code = create_sign_in_code(&running.host.store, &running.host.tokens).await.unwrap().code;
    let answer = studio.post("/sign-in", &[("request", &request), ("code", &code)], &[]).await;
    assert!(location(&answer).starts_with(&redirect), "{}", location(&answer));
    let code = query(&Url::parse(&location(&answer)).unwrap(), "code").unwrap();
    let issued = studio.exchange(&code, &redirect).await.ok();
    let (access, refresh) = (text(&issued, "access_token"), text(&issued, "refresh_token"));
    telo_control_plane::in_write!(&running.host.store, tx => {
        telo_control_plane::identity::origins::remove_origin(&tx, listed).await.map(drop)
    })
    .unwrap();
    assert_eq!(studio.call("access", &access).await.refused(), (401, "unauthorized"));
    assert_eq!(studio.refresh(&refresh).await.body["error"], "invalid_grant");
}

/// A password account's link, used to set its password.
async fn with_password(running: &Running, studio: &Studio<'_>, email: &str, role: &str, password: &str) -> String {
    let arguments = UserArguments { email: email.to_owned(), role: Some(role.to_owned()), ..UserArguments::default() };
    let invited = add_user(&running.host.store, &running.host.tokens, &arguments).await.unwrap().unwrap();
    let invite = query(&Url::parse(&invited.link).unwrap(), "invite").unwrap();
    let set = studio
        .post("/sign-in", &[("invite", &invite), ("password", password), ("password_again", password)], &[])
        .await;
    assert_eq!(set.status, 200, "{}", page_text(&set));
    invite
}

#[tokio::test]
async fn an_invite_works_once_for_15_minutes_and_removing_the_user_ends_every_sign_in() {
    let running = Running::sqlite().await;
    let studio = Studio::new(&running);
    // codeql[rust/hard-coded-cryptographic-value] a test's password.
    let password = "correct horse battery staple";
    let invite = with_password(&running, &studio, "Ana@Example.com", "deployer", password).await;
    let again = studio
        .post("/sign-in", &[("invite", &invite), ("password", password), ("password_again", password)], &[])
        .await;
    assert_eq!(again.status, 410);
    let late = UserArguments {
        email: "bo@example.com".to_owned(),
        role: Some("viewer".to_owned()),
        ..UserArguments::default()
    };
    let invited = add_user(&running.host.store, &running.host.tokens, &late).await.unwrap().unwrap();
    running.forward(15 * MINUTE);
    let link = invited.link.strip_prefix(&running.address).unwrap();
    assert_eq!(studio.get(link, &[]).await.status, 410);
    let lines = listed_users(&running.host.store).await.unwrap();
    assert_eq!(lines.len(), 2, "{lines:?}");
    assert!(
        lines[0].starts_with("ana@example.com") && lines[0].contains("deployer") && lines[0].ends_with("password set")
    );
    assert!(
        lines[1].starts_with("bo@example.com")
            && lines[1].contains("all projects")
            && lines[1].ends_with("invited, link expired")
    );
    let tokens = studio.signed_in(&[("email", "ana@example.com"), ("password", password)]).await;
    let access = studio.call("access", &tokens.access).await.ok();
    assert_eq!(
        (access["role"].as_str(), access["principal"]["name"].as_str()),
        (Some("deployer"), Some("ana@example.com"))
    );
    assert!(remove_user(&running.host.store, "ana@example.com").await.unwrap());
    assert_eq!(studio.call("access", &tokens.access).await.refused(), (401, "unauthorized"));
    assert_eq!(studio.refresh(&tokens.refresh).await.body["error"], "invalid_grant");
}

#[tokio::test]
async fn failed_passwords_of_an_account_wait_longer_each_time() {
    let running = Running::sqlite().await;
    let studio = Studio::new(&running);
    // codeql[rust/hard-coded-cryptographic-value] a test's password.
    let password = "correct horse battery staple";
    with_password(&running, &studio, "ana@example.com", "viewer", password).await;
    let redirect = studio.url("/studio/callback");
    let request = studio.begun(&redirect).await;
    let attempt = |password: &'static str| {
        let request = request.clone();
        let studio = &studio;
        async move {
            studio
                .post("/sign-in", &[("request", &request), ("email", "ana@example.com"), ("password", password)], &[])
                .await
        }
    };
    for _ in 0..4 {
        assert_eq!(attempt("wrong password!!").await.status, 401);
    }
    let waiting = attempt("correct horse battery staple").await;
    assert!(page_text(&waiting).contains("Try again in 2 seconds"), "{}", page_text(&waiting));
    running.forward(2000);
    assert_eq!(attempt("correct horse battery staple").await.status, 303);
}

/// An OpenID Connect provider of the test's own, over TLS by its own authority.
struct Provider {
    issuer: String,
    key: EcdsaKeyPair,
    ca: String,
    /// The claims the next ID token carries.
    claims: Arc<Mutex<Value>>,
}

impl Provider {
    async fn start() -> Arc<Self> {
        let certificate_key = rcgen::KeyPair::generate_for(&rcgen::PKCS_ECDSA_P256_SHA256).unwrap();
        let certificate =
            rcgen::CertificateParams::new(vec!["localhost".to_owned()]).unwrap().self_signed(&certificate_key).unwrap();
        let der = rustls::pki_types::PrivateKeyDer::try_from(certificate_key.serialize_der()).unwrap();
        let config = rustls::ServerConfig::builder_with_provider(telo_control_plane::outbound::provider())
            .with_safe_default_protocol_versions()
            .unwrap()
            .with_no_client_auth()
            .with_single_cert(vec![certificate.der().clone()], der)
            .unwrap();
        let acceptor = tokio_rustls::TlsAcceptor::from(Arc::new(config));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let issuer = format!("https://localhost:{}", listener.local_addr().unwrap().port());
        let provider = Arc::new(Self {
            issuer,
            key: EcdsaKeyPair::generate(&ECDSA_P256_SHA256_FIXED_SIGNING).unwrap(),
            ca: certificate.pem(),
            claims: Arc::new(Mutex::new(json!({}))),
        });
        let serving = Arc::clone(&provider);
        tokio::spawn(async move {
            loop {
                let (stream, _) = listener.accept().await.unwrap();
                let Ok(mut stream) = acceptor.accept(stream).await else { continue };
                let mut head = vec![0; 16384];
                let read = stream.read(&mut head).await.unwrap_or(0);
                let path = String::from_utf8_lossy(&head[..read]).split(' ').nth(1).unwrap_or("").to_owned();
                let issuer = &serving.issuer;
                let (status, body) = match path.as_str() {
                    "/.well-known/openid-configuration" => ("200 OK", json!({
                        "issuer": issuer, "jwks_uri": format!("{issuer}/keys"),
                        "authorization_endpoint": format!("{issuer}/authorize"), "token_endpoint": format!("{issuer}/token"),
                    }).to_string()),
                    "/keys" => ("200 OK", serving.jwks().to_string()),
                    "/token" => ("200 OK", json!({ "id_token": serving.id_token(), "token_type": "Bearer" }).to_string()),
                    _ => ("404 Not Found", String::new()),
                };
                let answer =
                    format!("HTTP/1.1 {status}\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
                let _ = stream.write_all(answer.as_bytes()).await;
                let _ = stream.shutdown().await;
            }
        });
        provider
    }

    fn jwks(&self) -> Value {
        let point = self.key.public_key().as_ref();
        json!({ "keys": [{ "kty": "EC", "crv": "P-256", "kid": "k", "x": encode_base64url(&point[1..33]), "y": encode_base64url(&point[33..]) }] })
    }

    fn id_token(&self) -> String {
        let now = telo_control_plane::instants::now() / 1000;
        let mut claims = json!({ "iss": self.issuer, "aud": "telo", "exp": now + 300, "iat": now });
        claims.as_object_mut().unwrap().extend(self.claims.lock().unwrap().as_object().unwrap().clone());
        let part = |value: Value| encode_base64url(value.to_string().as_bytes());
        let signed = format!("{}.{}", part(json!({ "alg": "ES256", "kid": "k" })), part(claims));
        let signature = self.key.sign(&SystemRandom::new(), signed.as_bytes()).unwrap();
        format!("{signed}.{}", encode_base64url(signature.as_ref()))
    }
}

/// Where `/oauth/authorize` sends a browser now.
async fn authorized_to(studio: &Studio<'_>) -> Url {
    let answer = studio.get(&studio.authorize_path(&studio.url("/studio/callback"), &[]), &[]).await;
    assert_eq!(answer.status, 303, "{}", page_text(&answer));
    Url::parse(&location(&answer)).unwrap()
}

/// A sign-in through the provider, its answer as the control plane's callback gives it: straight from the
/// authorization request, or by the page's button where the page is shown.
async fn through_provider(studio: &Studio<'_>, provider: &Provider, claims: Value) -> Answered {
    let mut at = authorized_to(studio).await;
    if at.path() == "/sign-in" {
        let request = query(&at, "request").unwrap();
        let begun = studio.post("/sign-in", &[("request", &request), ("identity_provider", "1")], &[]).await;
        assert_eq!(begun.status, 303, "{}", page_text(&begun));
        at = Url::parse(&location(&begun)).unwrap();
    }
    assert_eq!(at.as_str().split('?').next().unwrap(), format!("{}/authorize", provider.issuer));
    let mut claims = claims;
    claims["nonce"] = json!(query(&at, "nonce").unwrap());
    *provider.claims.lock().unwrap() = claims;
    let state = query(&at, "state").unwrap();
    studio.get(&format!("/oauth/callback?{}", form(&[("state", &state), ("code", "c")])), &[]).await
}

#[tokio::test]
async fn an_identity_provider_s_user_signs_in_only_by_a_trust_and_loses_it_with_the_trust() {
    let provider = Provider::start().await;
    let authorities = support::state_dir();
    let file = authorities.path().join("provider.pem");
    std::fs::write(&file, &provider.ca).unwrap();
    let mut options = Options { issuer_egress: Some(EgressPolicy::open()), ..Options::default() };
    options.variables.push(("SSL_CERT_FILE", file.display().to_string()));
    let running = Running::start(options).await.unwrap_or_else(|refusal| panic!("{refusal}"));
    let roots = telorun_http_transport::Roots::pinned(provider.ca.as_bytes()).unwrap();
    let tls = telorun_http_transport::ClientTls::new(telo_control_plane::outbound::provider(), roots).unwrap();
    let http = HttpClient::tcp(Some(tls), EgressPolicy::open());
    let set = IdentityProvider {
        issuer: provider.issuer.clone(),
        client_id: "telo".to_owned(),
        client_secret: "s".to_owned(),
    };
    set_provider(&running.host.store, &running.host.keys, &http, set).await.unwrap().unwrap();
    let studio = Studio::new(&running);
    // No account signs in with a password and no code waits: the request goes to the provider at once.
    assert_eq!(authorized_to(&studio).await.as_str().split('?').next().unwrap(), format!("{}/authorize", provider.issuer));
    // A code waiting to be redeemed shows the page, and redeeming it signs the owner in; then it is straight again.
    let code = create_sign_in_code(&running.host.store, &running.host.tokens).await.unwrap().code;
    assert_eq!(authorized_to(&studio).await.path(), "/sign-in");
    studio.signed_in(&[("code", &code)]).await;
    assert_eq!(authorized_to(&studio).await.path(), "/authorize");
    let editor = json!({ "sub": "u-1", "groups": "telo-editors", "email": "cy@example.com", "email_verified": true });
    let nobody = through_provider(&studio, &provider, editor.clone()).await;
    assert_eq!(nobody.status, 403, "{}", page_text(&nobody));
    assert!(page_text(&nobody).contains("No trust"));

    let admin = running.admin().await;
    let trust = json!({ "type": "oidc", "name": "Editors", "issuer": provider.issuer, "claims": { "groups": ["telo-editors"] }, "role": "deployer", "projects": [] });
    let trust = text(&admin.post("trusts", trust).await.ok(), "id");
    let other = through_provider(&studio, &provider, json!({ "sub": "u-2", "groups": "others" })).await;
    assert_eq!(other.status, 403);
    let admitted = through_provider(&studio, &provider, editor.clone()).await;
    assert_eq!(admitted.status, 303, "{}", page_text(&admitted));
    let code = query(&Url::parse(&location(&admitted)).unwrap(), "code").unwrap();
    let issued = studio.exchange(&code, &studio.url("/studio/callback")).await.ok();
    let (access, refresh) = (text(&issued, "access_token"), text(&issued, "refresh_token"));
    let granted = studio.call("access", &access).await.ok();
    assert_eq!((granted["role"].as_str(), granted["projects"].clone()), (Some("deployer"), json!([])));
    assert_eq!(studio.call("projects", &access).await.ok()["items"], json!([]));

    // A viewer trust with no projects: signed in, it reaches nothing and may deploy nothing.
    let viewers = json!({ "type": "oidc", "name": "Viewers", "issuer": provider.issuer, "claims": { "groups": ["viewers"] }, "role": "viewer", "projects": [] });
    admin.post("trusts", viewers).await.ok();
    let viewer = through_provider(&studio, &provider, json!({ "sub": "u-4", "groups": "viewers" })).await;
    let code = query(&Url::parse(&location(&viewer)).unwrap(), "code").unwrap();
    let viewer = text(&studio.exchange(&code, &studio.url("/studio/callback")).await.ok(), "access_token");
    let reach = studio.call("access", &viewer).await.ok();
    assert_eq!((reach["role"].as_str(), reach["projects"].clone()), (Some("viewer"), json!([])));

    // A user `users add` made is matched by their verified email and keeps their own grant.
    // codeql[rust/hard-coded-cryptographic-value] a test's password.
    let password = "correct horse battery staple";
    with_password(&running, &studio, "dee@example.com", "admin", password).await;
    // A password account is a sign-in the page serves, so the page is shown.
    assert_eq!(authorized_to(&studio).await.path(), "/sign-in");
    let dee = through_provider(
        &studio,
        &provider,
        json!({ "sub": "u-3", "email": "Dee@example.com", "email_verified": true }),
    )
    .await;
    let code = query(&Url::parse(&location(&dee)).unwrap(), "code").unwrap();
    let dee = text(&studio.exchange(&code, &studio.url("/studio/callback")).await.ok(), "access_token");
    assert_eq!(studio.call("access", &dee).await.ok()["role"], "admin");

    admin.delete(&format!("trusts/{trust}")).await.ok();
    assert_eq!(studio.call("access", &access).await.refused(), (401, "unauthorized"));
    assert_eq!(studio.refresh(&refresh).await.body["error"], "invalid_grant");
    assert_eq!(through_provider(&studio, &provider, editor).await.status, 403);
}

#[tokio::test]
async fn a_device_is_signed_in_once_its_person_approves_its_code() {
    let running = Running::sqlite().await;
    let studio = Studio::new(&running);
    let address = running.address.clone();
    let asked = studio.post("/oauth/device/code", &[("client_id", "studio"), ("resource", &address)], &[]).await.ok();
    assert_eq!(asked["verification_uri"], json!(format!("{address}/sign-in")));
    assert_eq!(asked["interval"], 5);
    let (device_code, user_code) = (text(&asked, "device_code"), text(&asked, "user_code"));
    let poll = [
        ("grant_type", "urn:ietf:params:oauth:grant-type:device_code"),
        ("client_id", "studio"),
        ("device_code", device_code.as_str()),
        ("resource", address.as_str()),
    ];
    assert_eq!(studio.token(&poll).await.body["error"], "authorization_pending");
    assert_eq!(studio.token(&poll).await.body["error"], "slow_down");
    let complete = text(&asked, "verification_uri_complete");
    let page = studio.get(complete.strip_prefix(&address).unwrap(), &[]).await;
    assert_eq!(page.status, 200);
    let request =
        page_text(&page).split("name=\"request\" value=\"").nth(1).unwrap().split('"').next().unwrap().to_owned();
    let code = create_sign_in_code(&running.host.store, &running.host.tokens).await.unwrap().code;
    let approve = studio.post("/sign-in", &[("request", &request), ("code", &code)], &[]).await;
    assert!(page_text(&approve).contains(&user_code), "{}", page_text(&approve));
    let consent =
        page_text(&approve).split("name=\"consent\" value=\"").nth(1).unwrap().split('"').next().unwrap().to_owned();
    let wrong =
        studio.post("/sign-in", &[("request", &request), ("consent", &consent), ("user_code", "BCDF-BCDF")], &[]).await;
    assert!(page_text(&wrong).contains("not one a device waits with"));
    let fields = [
        ("request", request.as_str()),
        ("consent", consent.as_str()),
        ("user_code", user_code.as_str()),
        ("decision", "approve"),
    ];
    assert_eq!(studio.post("/sign-in", &fields, &[]).await.status, 200);
    running.forward(5000);
    let issued = studio.token(&poll).await.ok();
    studio.call("access", &text(&issued, "access_token")).await.ok();
    assert_eq!(studio.token(&poll).await.body["error"], "invalid_grant");
}

#[tokio::test]
async fn a_sign_in_code_without_an_authorization_is_handed_to_the_page_by_the_fragment() {
    let running = Running::sqlite().await;
    let studio = Studio::new(&running);
    let code = create_sign_in_code(&running.host.store, &running.host.tokens).await.unwrap().code;
    let answer = studio.get(&format!("/sign-in?{}", form(&[("code", &code)])), &[]).await;
    assert_eq!(answer.status, 303);
    assert_eq!(location(&answer), format!("{}/#sign-in-code={code}", running.address));
    assert_eq!(answer.headers["referrer-policy"], "no-referrer");
    assert_eq!(answer.headers["cache-control"], "no-store");
    // Nothing was used up.
    studio.signed_in(&[("code", &code)]).await;
}

#[tokio::test]
async fn signing_keys_are_sealed_and_replaced_with_the_one_before_published() {
    let running = Running::sqlite().await;
    let studio = Studio::new(&running);
    let tokens = studio.owner().await;
    let sealed = telo_control_plane::in_read!(&running.host.store, tx => {
        let row = tx.get("SELECT sealed_private_key FROM signing_keys", telo_control_plane::values![]).await?.unwrap();
        let mut row = row;
        row.take::<Vec<u8>>("sealed_private_key")
    })
    .unwrap();
    assert_eq!(sealed[0], 0x01);
    let kid =
        |answer: &Value| answer["keys"].as_array().unwrap().iter().map(|key| text(key, "kid")).collect::<Vec<_>>();
    let first = kid(&studio.get("/oauth/jwks", &[]).await.ok());
    assert_eq!(first.len(), 1);
    // Refreshed within 14 days each time, so that the sign-in lives on while keys are replaced.
    let past = |days: [i64; 3]| {
        let (studio, running, refresh) = (&studio, &running, tokens.refresh.clone());
        async move {
            let mut access = String::new();
            for days in days {
                running.forward(days * DAY);
                access = text(&studio.refresh(&refresh).await.ok(), "access_token");
            }
            access
        }
    };
    let next = past([13, 13, 5]).await;
    let both = kid(&studio.get("/oauth/jwks", &[]).await.ok());
    assert_eq!((both.len(), &both[1]), (2, &first[0]));
    studio.call("access", &next).await.ok();
    past([13, 13, 5]).await;
    let later = kid(&studio.get("/oauth/jwks", &[]).await.ok());
    assert_eq!((later.len(), later.contains(&first[0]), &later[1]), (2, false, &both[0]));
}

#[tokio::test]
async fn origins_listed_stop_where_a_session_front_can_still_be_sent_every_admitted_one() {
    use telo_control_plane::bounds::ORIGINS;
    let running = Running::sqlite().await;
    let mut refusal = None;
    for at in 0..=ORIGINS {
        let origin = format!("https://studio-{at}.example.org");
        refusal = telo_control_plane::in_write!(&running.host.store, tx => {
            telo_control_plane::identity::origins::add_origin(&tx, &origin).await
        })
        .unwrap()
        .err();
    }
    assert_eq!(refusal.unwrap(), format!("{ORIGINS} origins are listed, the most there may be; remove one first"));
}
