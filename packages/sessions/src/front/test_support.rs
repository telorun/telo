//! A front's peers, for tests: `FakeAgent` speaks the front protocol from the
//! agent's side over a real connection, `TestIssuer` signs access tokens as a
//! control plane does, and `TestHolder` is a DPoP key holder that signs proofs as
//! Studio does. No Node twin — the crate runs where no runtime is.

use std::net::SocketAddr;
use std::time::Duration;

use base64::Engine;
use futures_util::{SinkExt, StreamExt};
use aws_lc_rs::digest::{digest, SHA256};
use aws_lc_rs::rand::SystemRandom;
use aws_lc_rs::signature::{EcdsaKeyPair, KeyPair, ECDSA_P256_SHA256_FIXED_SIGNING};
use serde_json::{json, Value};
use tokio::net::TcpStream;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::WebSocketStream;

use crate::front::identity::thumbprint;
use crate::front::protocol::{GENERATION, PATH};

fn b64(bytes: &[u8]) -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}

fn new_key() -> EcdsaKeyPair {
    EcdsaKeyPair::generate(&ECDSA_P256_SHA256_FIXED_SIGNING).expect("a P-256 key pair")
}

fn public_jwk(key: &EcdsaKeyPair) -> Value {
    let point = key.public_key().as_ref();
    json!({ "kty": "EC", "crv": "P-256", "x": b64(&point[1..33]), "y": b64(&point[33..65]) })
}

fn sign(key: &EcdsaKeyPair, header: &Value, claims: &Value) -> String {
    let input = format!("{}.{}", b64(header.to_string().as_bytes()), b64(claims.to_string().as_bytes()));
    let signature = key.sign(&SystemRandom::new(), input.as_bytes()).expect("signing");
    format!("{input}.{}", b64(signature.as_ref()))
}

pub fn now() -> i64 {
    time::OffsetDateTime::now_utc().unix_timestamp()
}

/// A control plane's signing key.
pub struct TestIssuer {
    pub issuer: String,
    pub kid: String,
    key: EcdsaKeyPair,
}

impl TestIssuer {
    pub fn new(issuer: &str) -> Self {
        TestIssuer { issuer: issuer.to_string(), kid: crate::platform::random::hex_id().expect("random"), key: new_key() }
    }

    /// The keys delivered in the desired state.
    pub fn jwks(&self) -> Vec<Value> {
        let mut jwk = public_jwk(&self.key);
        jwk["kid"] = json!(self.kid);
        jwk["alg"] = json!("ES256");
        vec![jwk]
    }

    /// An access token valid for 300 s; `claims` overrides or adds members.
    pub fn access_token(&self, sub: &str, aud: &str, jkt: &str, claims: Value) -> String {
        let mut body = json!({ "iss": self.issuer, "sub": sub, "aud": aud, "iat": now(), "exp": now() + 300, "cnf": { "jkt": jkt } });
        if let (Value::Object(body), Value::Object(extra)) = (&mut body, claims) {
            body.extend(extra);
        }
        sign(&self.key, &json!({ "typ": "at+jwt", "alg": "ES256", "kid": self.kid }), &body)
    }
}

/// A client's DPoP key.
pub struct TestHolder {
    key: EcdsaKeyPair,
}

impl Default for TestHolder {
    fn default() -> Self {
        Self::new()
    }
}

impl TestHolder {
    pub fn new() -> Self {
        TestHolder { key: new_key() }
    }

    pub fn jkt(&self) -> String {
        thumbprint(&public_jwk(&self.key)).expect("an EC JWK has a thumbprint")
    }

    /// A proof for `method` `htu` accompanying `token`; `header` and `claims` override.
    pub fn proof(&self, method: &str, htu: &str, token: &str, nonce: Option<&str>, header: Value, claims: Value) -> String {
        let mut head = json!({ "typ": "dpop+jwt", "alg": "ES256", "jwk": public_jwk(&self.key) });
        let mut body = json!({
            "jti": crate::platform::random::hex_id().expect("random"),
            "htm": method,
            "htu": htu,
            "iat": now(),
            "ath": b64(digest(&SHA256, token.as_bytes()).as_ref()),
        });
        if let Some(nonce) = nonce {
            body["nonce"] = json!(nonce);
        }
        for (target, extra) in [(&mut head, header), (&mut body, claims)] {
            if let (Value::Object(target), Value::Object(extra)) = (target, extra) {
                for (name, value) in extra {
                    if value.is_null() {
                        target.remove(&name);
                    } else {
                        target.insert(name, value);
                    }
                }
            }
        }
        sign(&self.key, &head, &body)
    }
}

/// The agent's side of one control connection.
pub struct FakeAgent {
    socket: WebSocketStream<TcpStream>,
    /// The front's `hello`.
    pub hello: Value,
}

pub const RECEIVE_WITHIN: Duration = Duration::from_secs(10);

impl FakeAgent {
    /// Connects with `token` and reads the front's `hello`.
    pub async fn connect(control: SocketAddr, token: &str) -> FakeAgent {
        let mut agent = FakeAgent::open(control, Some(token)).await;
        agent.hello = agent.receive().await;
        agent
    }

    /// Connects without reading anything; `None` presents no token.
    pub async fn open(control: SocketAddr, token: Option<&str>) -> FakeAgent {
        let stream = TcpStream::connect(control).await.expect("the control listener accepts");
        let mut request = format!("ws://{control}{PATH}").into_client_request().expect("a request");
        if let Some(token) = token {
            request.headers_mut().insert("authorization", HeaderValue::from_str(&format!("Bearer {token}")).expect("a header"));
        }
        let (socket, _) = tokio_tungstenite::client_async(request, stream).await.expect("the upgrade succeeds");
        FakeAgent { socket, hello: Value::Null }
    }

    pub async fn send(&mut self, message: Value) {
        self.socket.send(Message::Text(message.to_string().into())).await.expect("the front reads");
    }

    pub async fn send_text(&mut self, text: &str) {
        self.socket.send(Message::Text(text.to_string().into())).await.expect("the front reads");
    }

    pub async fn attach(&mut self, last_seq: u64) {
        self.send(json!({ "type": "attach", "generation": GENERATION, "lastSeq": last_seq })).await;
    }

    /// The next text message; panics on a close or after `RECEIVE_WITHIN`.
    pub async fn receive(&mut self) -> Value {
        loop {
            let next = tokio::time::timeout(RECEIVE_WITHIN, self.socket.next()).await.expect("a message within the window");
            match next {
                Some(Ok(Message::Text(text))) => return serde_json::from_str(&text).expect("JSON"),
                Some(Ok(Message::Close(frame))) => panic!("the front closed the connection: {frame:?}"),
                Some(Ok(_)) => continue,
                other => panic!("the connection ended: {other:?}"),
            }
        }
    }

    /// The next event whose inner event satisfies `wanted`, skipping others.
    pub async fn event(&mut self, wanted: impl Fn(&Value) -> bool) -> Value {
        loop {
            let message = self.receive().await;
            if message["type"] == "event" && wanted(&message["event"]) {
                return message;
            }
        }
    }

    /// The close code the front ends the connection with.
    pub async fn closed(&mut self) -> Option<u16> {
        loop {
            match tokio::time::timeout(RECEIVE_WITHIN, self.socket.next()).await.expect("a close within the window") {
                Some(Ok(Message::Close(frame))) => return frame.map(|frame| u16::from(frame.code)),
                Some(Ok(_)) => continue,
                _ => return None,
            }
        }
    }
}

/// A front serving in this process on two free loopback ports, with its
/// children reaped as the executable reaps them and contained by a keeper run
/// from `keeper` (the `supervisor` executable: this process is a test's).
/// Returns the front, the session-origin address and the control address.
pub async fn start_front(
    workspace: std::path::PathBuf,
    token: &str,
    keeper: impl Into<std::path::PathBuf>,
) -> (std::sync::Arc<crate::front::Front>, SocketAddr, SocketAddr) {
    let containment = telo_process_containment::Owner::new(telo_process_containment::Settings {
        stop_grace: crate::front::serve::STOP_GRACE,
        keeper: telo_process_containment::Keeper::Program(keeper.into()),
        report: std::sync::Arc::new(crate::log::warn),
    })
    .expect("a keeper");
    let front = crate::front::Front::new(workspace, time::OffsetDateTime::now_utc(), containment).expect("a front");
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("a port");
    let control = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("a port");
    let (origin_address, control_address) = (listener.local_addr().expect("bound"), control.local_addr().expect("bound"));
    tokio::spawn(crate::front::http::serve(std::sync::Arc::clone(&front), listener));
    tokio::spawn(crate::front::control::serve(std::sync::Arc::clone(&front), control, token.as_bytes().into()));
    #[cfg(unix)]
    {
        let reaper = std::sync::Arc::downgrade(&front);
        let mut children = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::child()).expect("SIGCHLD");
        tokio::spawn(async move {
            while children.recv().await.is_some() {
                match reaper.upgrade() {
                    Some(front) => front.reap(),
                    None => return,
                }
            }
        });
    }
    (front, origin_address, control_address)
}
