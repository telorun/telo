//! An account signed in as Studio is, and its requests to the runner protocol.

use std::sync::atomic::Ordering;

use aws_lc_rs::digest::{digest, SHA256};
use aws_lc_rs::rand::SystemRandom;
use aws_lc_rs::signature::{EcdsaKeyPair, KeyPair, ECDSA_P256_SHA256_FIXED_SIGNING};
use serde_json::{json, Value};
use telo_control_plane::identity::access_tokens::{issue_access_token, NewAccessToken};
use telo_control_plane::identity::accounts::account_by_email;
use telo_control_plane::identity::refresh_grants::create_grant;
use telo_control_plane::in_write;
use telo_control_plane::sign_in_commands::{add_user, UserArguments};
use telorun_deploy_protocol::encode_base64url;
use telorun_http_transport::http::{Method, Request};
use telorun_http_transport::Body;

use super::{text, Answered, Client, Running};

/// An account signed in, as Studio is: a DPoP key, a refresh token and an access token for the control plane.
pub struct Holder {
    pub address: String,
    key: EcdsaKeyPair,
    pub account: String,
    access: std::sync::Mutex<String>,
    refresh: String,
    nonce: std::sync::Mutex<Option<String>>,
    ahead: std::sync::Arc<std::sync::atomic::AtomicI64>,
}

impl Holder {
    pub async fn of(running: &Running, email: &str) -> Self {
        let arguments = UserArguments {
            email: email.to_owned(),
            role: Some("viewer".to_owned()),
            ..Default::default()
        };
        add_user(&running.host.store, &running.host.tokens, &arguments)
            .await
            .unwrap()
            .unwrap();
        let key = EcdsaKeyPair::generate(&ECDSA_P256_SHA256_FIXED_SIGNING).unwrap();
        let point = key.public_key().as_ref();
        let thumbprint = json!({ "crv": "P-256", "kty": "EC", "x": encode_base64url(&point[1..33]), "y": encode_base64url(&point[33..]) });
        let jkt = encode_base64url(digest(&SHA256, thumbprint.to_string().as_bytes()).as_ref());
        let host = &running.host;
        let (account, refresh, access) = in_write!(&host.store, tx => {
            let account = account_by_email(&tx, email).await?.unwrap();
            let (refresh, grant) = create_grant(&tx, &host.tokens, &account, "studio", &jkt, None).await?;
            let token = NewAccessToken {
                issuer: &host.address, account_id: &account.id, resource: &host.address, client_id: "studio",
                grant_id: &grant.id, jkt: &jkt,
            };
            let access = issue_access_token(&tx, &host.keys, token).await?;
            Ok((account.id, refresh, access))
        })
        .unwrap();
        Self {
            address: running.address.clone(),
            key,
            account,
            access: std::sync::Mutex::new(access),
            refresh,
            nonce: std::sync::Mutex::new(None),
            ahead: std::sync::Arc::clone(&running.ahead),
        }
    }

    pub fn proof(&self, method: &str, url: &str, token: Option<&str>) -> String {
        let point = self.key.public_key().as_ref();
        let jwk = json!({ "kty": "EC", "crv": "P-256", "x": encode_base64url(&point[1..33]), "y": encode_base64url(&point[33..]) });
        let now = (telo_control_plane::instants::now() + self.ahead.load(Ordering::SeqCst)) / 1000;
        let mut claims = json!({ "htm": method, "htu": url, "iat": now, "jti": telo_control_plane::random::random_hex().unwrap() });
        if let Some(token) = token {
            claims["ath"] = json!(encode_base64url(digest(&SHA256, token.as_bytes()).as_ref()));
        }
        if let Some(nonce) = self.nonce.lock().unwrap().clone() {
            claims["nonce"] = json!(nonce);
        }
        let part = |value: Value| encode_base64url(value.to_string().as_bytes());
        let signed = format!(
            "{}.{}",
            part(json!({ "typ": "dpop+jwt", "alg": "ES256", "jwk": jwk })),
            part(claims)
        );
        let signature = self
            .key
            .sign(&SystemRandom::new(), signed.as_bytes())
            .unwrap();
        format!("{signed}.{}", encode_base64url(signature.as_ref()))
    }

    /// The access token for the control plane it holds.
    pub fn access_token(&self) -> String {
        self.access.lock().unwrap().clone()
    }

    /// The DPoP nonce its proofs carry now.
    pub fn nonce(&self) -> Option<String> {
        self.nonce.lock().unwrap().clone()
    }

    /// The DPoP nonce its next proofs carry; `None` for none.
    pub fn set_nonce(&self, nonce: Option<String>) {
        *self.nonce.lock().unwrap() = nonce;
    }

    pub fn request(
        &self,
        method: &Method,
        path: &str,
    ) -> telorun_http_transport::http::request::Builder {
        let url = format!("{}/runner/v1/{path}", self.address);
        let bare = url.split('?').next().unwrap().to_owned();
        let access = self.access.lock().unwrap().clone();
        Request::builder()
            .method(method.clone())
            .uri(&url)
            .header("authorization", format!("DPoP {access}"))
            .header("dpop", self.proof(method.as_str(), &bare, Some(&access)))
    }

    /// A new access token for the control plane, once the clock moved past the one held.
    pub async fn renew(&self) {
        let address = self.address.clone();
        let issued = self.token_for(&address).await.ok();
        *self.access.lock().unwrap() = text(&issued, "access_token");
    }

    /// A runner request, made again once with the nonce a refusal gives.
    pub async fn call(&self, method: Method, path: &str, body: Option<Value>) -> Answered {
        let client = Client::of(&self.address);
        for _ in 0..2 {
            let mut request = self.request(&method, path);
            let body = match &body {
                Some(body) => {
                    request = request.header("content-type", "application/json");
                    Body::from(body.to_string())
                }
                None => Body::empty(),
            };
            let answer = client.send(request.body(body).unwrap()).await;
            let retry = answer.status == 401
                && answer.headers.contains_key("dpop-nonce")
                && answer.body["code"] == "use_dpop_nonce";
            if let Some(nonce) = answer
                .headers
                .get("dpop-nonce")
                .and_then(|value| value.to_str().ok())
            {
                *self.nonce.lock().unwrap() = Some(nonce.to_owned());
            }
            if !retry {
                return answer;
            }
        }
        panic!("the nonce given was refused");
    }

    /// An access token for `resource`, by the refresh token.
    pub async fn token_for(&self, resource: &str) -> Answered {
        let client = Client::of(&self.address);
        let url = format!("{}/oauth/token", self.address);
        for _ in 0..2 {
            let mut form = url::form_urlencoded::Serializer::new(String::new());
            form.append_pair("grant_type", "refresh_token")
                .append_pair("client_id", "studio");
            form.append_pair("refresh_token", &self.refresh)
                .append_pair("resource", resource);
            let request = Request::post(&url)
                .header("content-type", "application/x-www-form-urlencoded")
                .header("dpop", self.proof("POST", &url, None))
                .body(Body::from(form.finish()))
                .unwrap();
            let answer = client.send(request).await;
            if let Some(nonce) = answer
                .headers
                .get("dpop-nonce")
                .and_then(|value| value.to_str().ok())
            {
                *self.nonce.lock().unwrap() = Some(nonce.to_owned());
            }
            if answer.body["error"] != "use_dpop_nonce" {
                return answer;
            }
        }
        panic!("the nonce given was refused");
    }

    pub async fn create(&self, workspace: &str, apps: Value) -> Answered {
        self.call(
            Method::POST,
            "sessions",
            Some(json!({ "workspace": workspace, "apps": apps })),
        )
        .await
    }
}

