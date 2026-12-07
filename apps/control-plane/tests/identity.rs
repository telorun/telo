//! Credentials: how they are obtained, limited and ended.

mod support;

use std::sync::{Arc, Mutex};

use aws_lc_rs::rand::SystemRandom;
use aws_lc_rs::signature::{EcdsaKeyPair, KeyPair, ECDSA_P256_SHA256_FIXED_SIGNING};
use serde_json::{json, Value};
use support::{text, workspace, Client, Options, Running};
use telo_control_plane::bounds::{DAY, MINUTE};
#[cfg(unix)]
use telorun_deploy_protocol::decode_token;
use telorun_deploy_protocol::{encode_base64url, encode_token, TokenContent, TokenKind};
use telorun_http_transport::http::Method;
use telorun_http_transport::EgressPolicy;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

#[tokio::test]
async fn a_sign_in_code_works_once_and_for_15_minutes() {
    let running = Running::sqlite().await;
    let client = Client::of(&running.address);
    let code = || async {
        telo_control_plane::identity::sign_in_codes::create_sign_in_code(&running.host.store, &running.host.tokens)
            .await
            .unwrap()
            .code
    };
    let one = code().await;
    client.exchange("sign-in", json!({ "code": one })).await.ok();
    assert_eq!(client.exchange("sign-in", json!({ "code": one })).await.refused(), (401, "unauthorized"));
    let late = code().await;
    running.forward(15 * MINUTE);
    assert_eq!(client.exchange("sign-in", json!({ "code": late })).await.refused(), (401, "unauthorized"));
}

#[tokio::test]
async fn a_token_dies_after_90_days_unused_and_at_its_end() {
    let running = Running::sqlite().await;
    let admin = running.admin().await;
    let at = telo_control_plane::instants::instant(telo_control_plane::instants::now() + DAY);
    let short = admin.post("tokens", json!({ "name": "short", "role": "viewer", "expiresAt": at })).await.ok();
    let short = admin.with_token(&text(&short, "token"));
    short.get("access").await.ok();
    running.forward(DAY);
    assert_eq!(short.get("access").await.refused(), (401, "unauthorized"));
    running.forward(88 * DAY);
    admin.get("access").await.ok();
    running.forward(89 * DAY);
    admin.get("access").await.ok();
    running.forward(90 * DAY);
    assert_eq!(admin.get("access").await.refused(), (401, "unauthorized"));
}

#[tokio::test]
async fn bad_credentials_are_unauthorized_however_many_and_in_nobody_s_way() {
    let running = Running::sqlite().await;
    let admin = running.admin().await;
    let content = |kind| {
        let secret = encode_base64url(&telo_control_plane::random::random::<32>().unwrap());
        let address = running.address.clone();
        encode_token(&TokenContent { kind, address, ca: None, secret }).unwrap()
    };
    for _ in 0..1000 {
        let code = json!({ "code": content(TokenKind::SignInCode) });
        assert_eq!(admin.exchange("sign-in", code).await.refused(), (401, "unauthorized"));
    }
    let guess = admin.with_token(&content(TokenKind::Deploy));
    assert_eq!(guess.get("access").await.refused(), (401, "unauthorized"));
    assert_eq!(guess.exchange("id-token", json!({ "token": "a.b.c" })).await.status, 401);
    running.admin().await.get("access").await.ok();
}

#[tokio::test]
async fn a_credential_limited_to_stages_changes_nothing_of_the_project() {
    let running = Running::sqlite().await;
    let admin = running.admin().await;
    let of = workspace(&running, &admin).await;
    let body = json!({ "name": "ci", "role": "deployer", "projects": [of.project], "stages": [of.stage] });
    let ci = admin.with_token(&text(&admin.post("tokens", body).await.ok(), "token"));
    let app = json!({ "name": "New", "source": { "type": "workspace", "path": "n", "name": "New" } });
    assert_eq!(ci.post(&format!("projects/{}/apps", of.project), app).await.refused(), (403, "insufficient_role"));
    assert_eq!(ci.get(&format!("projects/{}/archives/sha256:{}", of.project, "0".repeat(64))).await.status, 404);
    assert_eq!(admin.post("projects", json!({ "name": "Other" })).await.status, 201);
    assert_eq!(ci.get("lookup?project=other").await.ok()["project"], Value::Null);
    assert_eq!(ci.get("tokens").await.refused(), (403, "insufficient_role"));
}

#[tokio::test]
async fn who_did_what_is_recorded_with_no_value() {
    let running = Running::sqlite().await;
    let admin = running.admin().await;
    let of = workspace(&running, &admin).await;
    let body = json!({ "set": { "S": { "value": "a-secret-value", "secret": true } } });
    let path = format!("environments/{}/variables", of.environment);
    admin.json(Method::PATCH, &path, &[("user-agent", "test/1")], body).await.ok();
    let audit = admin.get("audit?action=variables.written").await.ok();
    let entry = &audit["items"][0];
    assert_eq!((&entry["metadata"]["set"], &entry["userAgent"]), (&json!(["S"]), &json!("test/1")));
    assert_eq!((&entry["clientAddress"], &entry["actor"]["type"]), (&json!("127.0.0.1"), &json!("token")));
    assert!(!admin.get("audit").await.ok().to_string().contains("a-secret-value"));
}

/// An issuer of identity tokens.
struct Issuer {
    key: EcdsaKeyPair,
    name: String,
}

impl Issuer {
    fn new(name: &str) -> Self {
        Self { key: EcdsaKeyPair::generate(&ECDSA_P256_SHA256_FIXED_SIGNING).unwrap(), name: name.to_owned() }
    }

    fn jwks(&self) -> Value {
        let point = self.key.public_key().as_ref();
        let of = |bytes: &[u8]| encode_base64url(bytes);
        json!({ "keys": [{ "kty": "EC", "crv": "P-256", "kid": "k", "x": of(&point[1..33]), "y": of(&point[33..]) }] })
    }

    fn token(&self, audience: &str, more: Value) -> String {
        let now = telo_control_plane::instants::now() / 1000;
        let mut claims = json!({
            "iss": self.name, "aud": audience, "sub": "repo:acme/shop", "exp": now + 300, "iat": now, "repository": "acme/shop",
        });
        claims.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        let part = |value: Value| encode_base64url(value.to_string().as_bytes());
        let signed = format!("{}.{}", part(json!({ "alg": "ES256", "kid": "k" })), part(claims));
        let signature = self.key.sign(&SystemRandom::new(), signed.as_bytes()).unwrap();
        format!("{signed}.{}", encode_base64url(signature.as_ref()))
    }
}

fn trust(issuer: &Issuer, more: Value) -> Value {
    let mut trust = json!({
        "type": "oidc", "name": "CI", "issuer": issuer.name, "claims": { "repository": ["acme/shop"] }, "role": "deployer",
    });
    trust.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
    trust
}

#[tokio::test]
async fn an_identity_token_is_exchanged_by_the_trust_it_meets() {
    let running = Running::sqlite().await;
    let admin = running.admin().await;
    let of = workspace(&running, &admin).await;
    let issuer = Issuer::new("https://ci.example.com");
    let made =
        admin.post("trusts", trust(&issuer, json!({ "jwks": issuer.jwks(), "projects": [of.project] }))).await.ok();
    let audience = running.address.clone();
    let exchange = |token: String| {
        let admin = admin.clone();
        async move { admin.exchange("id-token", json!({ "token": token })).await }
    };
    let issued = exchange(issuer.token(&audience, json!({}))).await.ok();
    assert!(issued["expiresAt"].is_string());
    let job = admin.with_token(&text(&issued, "token"));
    let access = job.get("access").await.ok();
    assert_eq!((&access["principal"]["type"], &access["role"]), (&json!("workload"), &json!("deployer")));
    assert_eq!(access["projects"], json!([of.project]));
    let now = telo_control_plane::instants::now() / 1000;
    for (why, more) in [
        ("another claim", json!({ "repository": "acme/other" })),
        ("a list is not searched", json!({ "repository": ["acme/shop"] })),
        ("no claim", json!({ "repository": null })),
        ("over", json!({ "exp": now - 61 })),
        ("not yet", json!({ "nbf": now + 120 })),
        ("from the future", json!({ "iat": now + 120 })),
        ("no subject", json!({ "sub": "" })),
        ("another issuer", json!({ "iss": "https://ci.example.com/" })),
    ] {
        assert_eq!(exchange(issuer.token(&audience, more)).await.refused(), (401, "unauthorized"), "{why}");
    }
    assert_eq!(exchange(issuer.token("https://other", json!({}))).await.status, 401);
    let impostor = Issuer::new(&issuer.name);
    assert_eq!(exchange(impostor.token(&audience, json!({}))).await.status, 401);
    // Ending the trust ends what was obtained by it.
    admin.delete(&format!("trusts/{}", text(&made, "id"))).await.ok();
    assert_eq!(job.get("access").await.refused(), (401, "unauthorized"));
}

#[tokio::test]
async fn an_identity_token_is_for_the_address_the_host_has_now() {
    let state = support::state_dir();
    let at = |public_url| Options { state: Some(state.path().to_owned()), public_url, ..Options::default() };
    let running = Running::start(at(None)).await.unwrap();
    let admin = running.admin().await;
    let issuer = Issuer::new("https://ci.example.com");
    admin.post("trusts", trust(&issuer, json!({ "jwks": issuer.jwks() }))).await.ok();
    let before = running.address.clone();
    let spelled = format!("{}/", before.replace("localhost", "LOCALHOST"));
    admin.exchange("id-token", json!({ "token": issuer.token(&spelled, json!({})) })).await.ok();
    running.killed().await;
    let moved = Running::start(at(Some("https://telo.moved.test"))).await.unwrap();
    let client = Client::of(&moved.address);
    let refused = client.exchange("id-token", json!({ "token": issuer.token(&before, json!({})) })).await;
    assert_eq!(refused.refused(), (401, "unauthorized"));
    client.exchange("id-token", json!({ "token": issuer.token("https://telo.moved.test", json!({})) })).await.ok();
}

#[tokio::test]
async fn a_trust_that_could_never_verify_is_refused_when_it_is_made() {
    let running = Running::sqlite().await;
    let admin = running.admin().await;
    let issuer = Issuer::new("https://ci.example.com");
    for (more, pointer) in [
        (json!({ "jwks": { "keys": [] } }), "/body/jwks/keys"),
        (json!({ "jwks": { "keys": [{ "kty": "oct", "k": "c2VjcmV0" }] } }), "/body/jwks/keys/0"),
        (json!({ "ca": "not PEM" }), "/body/ca"),
        (json!({ "stages": ["stg_0000000000000000000000"] }), "/body/stages/0"),
    ] {
        let refused = admin.post("trusts", trust(&issuer, more)).await;
        assert_eq!(
            (refused.refused(), &refused.body["errors"][0]["pointer"]),
            ((422, "validation_failed"), &json!(pointer))
        );
    }
}

/// An issuer's own server, over TLS by a certificate of its own authority: what is asked of it.
async fn served(issuer: &mut Issuer) -> (String, Arc<Mutex<Vec<String>>>) {
    let key = rcgen::KeyPair::generate_for(&rcgen::PKCS_ECDSA_P256_SHA256).unwrap();
    let certificate = rcgen::CertificateParams::new(vec!["localhost".to_owned()]).unwrap().self_signed(&key).unwrap();
    let der = rustls::pki_types::PrivateKeyDer::try_from(key.serialize_der()).unwrap();
    let config = rustls::ServerConfig::builder_with_provider(telo_control_plane::outbound::provider())
        .with_safe_default_protocol_versions()
        .unwrap()
        .with_no_client_auth()
        .with_single_cert(vec![certificate.der().clone()], der)
        .unwrap();
    let acceptor = tokio_rustls::TlsAcceptor::from(Arc::new(config));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    issuer.name = format!("https://localhost:{}", listener.local_addr().unwrap().port());
    let (name, jwks, asked) = (issuer.name.clone(), issuer.jwks().to_string(), Arc::new(Mutex::new(Vec::new())));
    let seen = Arc::clone(&asked);
    tokio::spawn(async move {
        loop {
            let (stream, _) = listener.accept().await.unwrap();
            let Ok(mut stream) = acceptor.accept(stream).await else { continue };
            let mut head = vec![0; 8192];
            let read = stream.read(&mut head).await.unwrap_or(0);
            let path = String::from_utf8_lossy(&head[..read]).split(' ').nth(1).unwrap_or("").to_owned();
            seen.lock().unwrap().push(path.clone());
            let metadata = json!({ "issuer": name, "jwks_uri": format!("{name}/keys") }).to_string();
            let (status, body) = match path.as_str() {
                "/.well-known/openid-configuration" => ("200 OK", metadata),
                "/keys" => ("200 OK", jwks.clone()),
                _ => ("404 Not Found", String::new()),
            };
            let answer =
                format!("HTTP/1.1 {status}\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
            let _ = stream.write_all(answer.as_bytes()).await;
            let _ = stream.shutdown().await;
        }
    });
    (certificate.pem(), asked)
}

#[tokio::test]
async fn an_issuer_s_keys_are_discovered_by_its_own_authority_and_kept() {
    let options = Options { issuer_egress: Some(EgressPolicy::open()), ..Options::default() };
    let running = Running::start(options).await.unwrap_or_else(|refusal| panic!("{refusal}"));
    let admin = running.admin().await;
    let mut issuer = Issuer::new("");
    let (ca, asked) = served(&mut issuer).await;
    admin.post("trusts", trust(&issuer, json!({ "ca": ca }))).await.ok();
    for _ in 0..3 {
        let token = issuer.token(&running.address, json!({}));
        admin.exchange("id-token", json!({ "token": token })).await.ok();
    }
    let expected = ["/.well-known/oauth-authorization-server", "/.well-known/openid-configuration", "/keys"];
    assert_eq!(*asked.lock().unwrap(), expected);
}

#[tokio::test]
async fn a_github_trust_names_its_repository_in_any_case_and_is_bound_to_it_at_first_use() {
    let mut issuer = Issuer::new("");
    let (ca, _) = served(&mut issuer).await;
    let authorities = support::state_dir();
    let file = authorities.path().join("issuer.pem");
    std::fs::write(&file, ca).unwrap();
    let mut options = Options { issuer_egress: Some(EgressPolicy::open()), ..Options::default() };
    options.variables.push(("SSL_CERT_FILE", file.display().to_string()));
    let running = Running::start(options).await.unwrap_or_else(|refusal| panic!("{refusal}"));
    let admin = running.admin().await;
    let github = |repository: &str| json!({ "type": "github", "name": "CI", "repository": repository, "issuer": issuer.name, "role": "deployer" });
    let token = |repository: &str, id: &str, owner: &str| {
        let claims = json!({ "repository": repository, "repository_id": id, "repository_owner_id": owner });
        json!({ "token": issuer.token(&running.address, claims) })
    };
    let claims = |admin: Client, id: String| async move {
        let trusts = admin.get("trusts").await.ok();
        let trust = trusts["items"].as_array().unwrap().iter().find(|trust| trust["id"] == json!(id)).unwrap().clone();
        trust["claims"].clone()
    };
    let shop = text(&admin.post("trusts", github("acme/shop")).await.ok(), "id");
    admin.exchange("id-token", token("Acme/Shop", "74", "1")).await.ok();
    let bound = json!({ "repository": ["Acme/Shop"], "repository_id": ["74"], "repository_owner_id": ["1"] });
    assert_eq!(claims(admin.clone(), shop.clone()).await, bound);
    // A repository of the same name made again, or handed to another owner, is another.
    for (id, owner) in [("75", "1"), ("74", "2")] {
        let refused = admin.exchange("id-token", token("acme/shop", id, owner)).await;
        assert_eq!(refused.refused(), (401, "unauthorized"), "{id} {owner}");
    }
    admin.exchange("id-token", token("ACME/SHOP", "74", "1")).await.ok();
    assert_eq!(claims(admin.clone(), shop).await, bound);
    // Two first uses at once: one binds, the other is refused.
    let web = text(&admin.post("trusts", github("acme/web")).await.ok(), "id");
    let (one, other) = tokio::join!(
        admin.exchange("id-token", token("acme/web", "80", "1")),
        admin.exchange("id-token", token("acme/web", "81", "1"))
    );
    let admitted: Vec<&str> = [(&one, "80"), (&other, "81")]
        .into_iter()
        .filter(|(answer, _)| answer.status == 200)
        .map(|(_, id)| id)
        .collect();
    assert_eq!(admitted.len(), 1, "{} {}", one.status, other.status);
    assert!([one.status, other.status].contains(&401));
    assert_eq!(claims(admin.clone(), web).await["repository_id"], json!([admitted[0]]));
}

#[tokio::test]
async fn an_issuer_is_never_asked_on_this_machine() {
    let running = Running::sqlite().await;
    let admin = running.admin().await;
    let mut issuer = Issuer::new("");
    let (ca, asked) = served(&mut issuer).await;
    admin.post("trusts", trust(&issuer, json!({ "ca": ca }))).await.ok();
    let token = issuer.token(&running.address, json!({}));
    let refused = admin.exchange("id-token", json!({ "token": token })).await;
    assert_eq!(refused.refused(), (503, "internal_error"));
    assert!(asked.lock().unwrap().is_empty());
}

#[cfg(unix)]
#[tokio::test]
async fn over_the_machine_s_socket_the_address_it_says_is_believed() {
    let running = Running::sqlite().await;
    let admin = running.admin().await;
    let socket = running.state.join("run/control-plane.sock");
    let over_tcp = [("x-forwarded-for", "203.0.113.9")];
    admin.json(Method::POST, "projects", &over_tcp, json!({ "name": "A" })).await.ok();
    let token = text(&admin.post("tokens", json!({ "name": "t", "role": "admin" })).await.ok(), "token");
    assert_eq!(decode_token(&token).unwrap().address, running.address);
    let client = Client::over_socket(&socket, &running.address).with_token(&token);
    client.json(Method::POST, "projects", &[("x-forwarded-for", "203.0.113.9")], json!({ "name": "B" })).await.ok();
    let audit = admin.get("audit?action=project.created").await.ok();
    let of = |at: usize| audit["items"][at]["clientAddress"].clone();
    assert_eq!((of(0), of(1)), (json!("203.0.113.9"), json!("127.0.0.1")));
}

#[tokio::test]
async fn behind_a_trusted_proxy_the_client_is_whom_it_names() {
    let variables = vec![("TELO_CONTROL_PLANE_TRUSTED_PROXIES", "127.0.0.0/8, ::1".to_owned())];
    let running =
        Running::start(Options { variables, ..Options::default() }).await.unwrap_or_else(|refusal| panic!("{refusal}"));
    let admin = running.admin().await;
    let forwarded = [("x-forwarded-for", "198.51.100.1, 203.0.113.9, 127.0.0.2")];
    admin.json(Method::POST, "projects", &forwarded, json!({ "name": "A" })).await.ok();
    let audit = admin.get("audit?action=project.created").await.ok();
    assert_eq!(audit["items"][0]["clientAddress"], "203.0.113.9");
}
