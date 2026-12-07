//! The control planes of the desktop build. The shell owns
//! `control-planes.json` (`control_planes_file`), signs in to each through the
//! system browser over a loopback redirect (RFC 8252) — or, for the local
//! stack, by redeeming the sign-in code it announced — and keeps each sign-in's
//! refresh token in the OS credential store (service `com.telo.studio`).
//!
//! The webview holds the DPoP key: every token request carries a proof it
//! signed for `POST <issuer>/oauth/token` with the nonce the shell hands back,
//! so the access token it receives is bound to its key, and the refresh token
//! never reaches it. A sign-in is kept with the thumbprint of the key it was
//! redeemed with, and a proof signed by any other key is refused before
//! anything is sent. A private CA is pinned (`ca`) and every request to that
//! control plane is verified against it alone: the shell's own
//! (`control_plane_http`), and the webview's, which go through the shell's
//! byte transport (`control_plane_transport`).
//!
//! The answer protocol of `control_plane_sign_in` and `control_plane_token` is
//! the runner token's: `proofRequired { tokenEndpoint, nonce }` until a proof
//! is in hand, then `token { accessToken, expiresIn }`.

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder};

use crate::cloud_auth::open_browser;
use crate::cloud_error::CloudError;
use crate::cloud_token_store::TokenStore;
use crate::control_plane_http::{
    authorize_url, inspect, pinned_client, AuthorizationServer, ControlPlaneHttp, IssuedToken, TokenFailure,
    CLIENT_ID,
};
use crate::control_plane_rules::{
    is_dpop_token_type, normalize_address, proof_jkt, read_held_sign_in, refresh_token_address, sign_in_account,
    token_refusal, HeldSignIn, LocalStack, TokenRefusal,
};
use crate::control_planes_file::{self, check_entry, ControlPlaneEntry};
use crate::loopback_redirect::{code_challenge, random_token, LoopbackRedirect};

/// Told to every window whenever the list or a sign-in changes.
pub const CHANGED_EVENT: &str = "control-planes-changed";
pub const ADD_WINDOW: &str = "add-control-plane";
/// Told to an open Add control plane window: the address to fill in.
const PREFILL_EVENT: &str = "add-control-plane-prefill";
/// An authorization code waits this long for the proof that redeems it.
const PENDING_CODE_LIFETIME: Duration = Duration::from_secs(60);
const LOCAL_TITLE: &str = "This computer";

#[derive(Debug, Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum ControlPlaneTokenAnswer {
    #[serde(rename_all = "camelCase")]
    Token { access_token: String, expires_in: u64 },
    /// Sign a proof for `token_endpoint` (with `nonce`) and ask again.
    #[serde(rename_all = "camelCase")]
    ProofRequired { token_endpoint: String, nonce: Option<String> },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ListedControlPlane {
    address: String,
    title: String,
    ca: Option<String>,
    signed_in: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectedControlPlane {
    address: String,
    name: String,
    ca: Option<String>,
}

struct PendingCode {
    code: String,
    redirect_uri: String,
    code_verifier: String,
    received: Instant,
}

/// How a control plane is reached: a client verifying it as its entry says,
/// and its authorization server's endpoints.
struct Connection {
    http: ControlPlaneHttp,
    server: AuthorizationServer,
}

/// Where an authorization code came from: the Add control plane window's
/// sign-in, or the local stack's sign-in code. Kept apart, so a token request
/// of the editor never redeems a code the Add window is about to.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Grant {
    SignIn,
    Local,
}

#[derive(Default)]
struct Inner {
    /// Keyed by address and pin: a changed pin is another connection.
    connections: HashMap<(String, Option<String>), Arc<Connection>>,
    nonces: HashMap<String, String>,
    /// One store per sign-in, kept so a machine without a credential store
    /// still holds it for the life of the process.
    stores: HashMap<String, Arc<TokenStore>>,
    sign_in_codes: HashMap<String, PendingCode>,
    local_codes: HashMap<String, PendingCode>,
    /// Control planes whose sign-in waits in the browser.
    signing_in: HashSet<String>,
    local: Option<LocalStack>,
    prefill: Option<String>,
}

#[derive(Default)]
pub struct ControlPlanesState {
    inner: Mutex<Inner>,
    /// Serializes every read-modify-write of `control-planes.json`.
    file: tokio::sync::Mutex<()>,
}

fn data_dir(app: &AppHandle) -> Result<PathBuf, CloudError> {
    app.path().app_local_data_dir().map_err(|error| {
        CloudError::local_data(format!(
            "The app's data directory, where its servers are listed, is unknown: {error}"
        ))
    })
}

fn file_error(reason: String) -> CloudError {
    CloudError::local_data(reason)
}

fn changed(app: &AppHandle) {
    if let Err(error) = app.emit(CHANGED_EVENT, ()) {
        eprintln!("telo studio: the windows could not be told the control planes changed: {error}");
    }
}

fn sign_in_required(title: &str) -> CloudError {
    CloudError::sign_in_required(format!("Sign in to {title} to deploy and run there."))
}

fn unreachable(title: &str, reason: &str) -> CloudError {
    CloudError::control_plane_unreachable(format!("{title} could not be reached for a token: {reason}"))
}

impl ControlPlanesState {
    async fn entries(&self, app: &AppHandle) -> Result<Vec<ControlPlaneEntry>, CloudError> {
        let _file = self.file.lock().await;
        control_planes_file::read(&data_dir(app)?).map_err(file_error)
    }

    pub(crate) async fn listed(&self, app: &AppHandle, address: &str) -> Result<ControlPlaneEntry, CloudError> {
        self.entries(app).await?.into_iter().find(|entry| entry.address == address).ok_or_else(|| {
            CloudError::invalid_request(format!(
                "{address} is not one of Studio's servers; add it first."
            ))
        })
    }

    async fn change_file(
        &self,
        app: &AppHandle,
        change: impl FnOnce(&[ControlPlaneEntry]) -> Option<Vec<ControlPlaneEntry>>,
    ) -> Result<(), CloudError> {
        let _file = self.file.lock().await;
        let directory = data_dir(app)?;
        let entries = control_planes_file::read(&directory).map_err(file_error)?;
        if let Some(next) = change(&entries) {
            control_planes_file::write(&directory, &next).map_err(file_error)?;
        }
        Ok(())
    }

    fn store(&self, address: &str) -> Arc<TokenStore> {
        self.inner
            .lock()
            .unwrap()
            .stores
            .entry(address.to_string())
            .or_insert_with(|| {
                Arc::new(TokenStore::labelled(sign_in_account(address), "a server's sign-in"))
            })
            .clone()
    }

    async fn connection(&self, entry: &ControlPlaneEntry) -> Result<Arc<Connection>, CloudError> {
        let key = (entry.address.clone(), entry.ca.clone());
        if let Some(known) = self.inner.lock().unwrap().connections.get(&key) {
            return Ok(known.clone());
        }
        let http = match &entry.ca {
            Some(ca) => pinned_client(&entry.address, ca).await?,
            None => ControlPlaneHttp::public()?,
        };
        let server = http.authorization_server(&entry.address).await?;
        let connection = Arc::new(Connection { http, server });
        self.inner.lock().unwrap().connections.insert(key, connection.clone());
        Ok(connection)
    }

    fn proof_required(&self, connection: &Connection, address: &str) -> ControlPlaneTokenAnswer {
        ControlPlaneTokenAnswer::ProofRequired {
            token_endpoint: connection.server.token_endpoint.clone(),
            nonce: self.inner.lock().unwrap().nonces.get(address).cloned(),
        }
    }

    fn keep_nonce(&self, address: &str, nonce: Option<String>) {
        if let Some(nonce) = nonce {
            self.inner.lock().unwrap().nonces.insert(address.to_string(), nonce);
        }
    }

    fn take_code(&self, address: &str, grant: Grant) -> Option<PendingCode> {
        let mut inner = self.inner.lock().unwrap();
        let codes = match grant {
            Grant::SignIn => &mut inner.sign_in_codes,
            Grant::Local => &mut inner.local_codes,
        };
        codes.remove(address).filter(|pending| pending.received.elapsed() < PENDING_CODE_LIFETIME)
    }

    fn put_code(&self, address: &str, grant: Grant, pending: PendingCode) {
        let mut inner = self.inner.lock().unwrap();
        match grant {
            Grant::SignIn => inner.sign_in_codes.insert(address.to_string(), pending),
            Grant::Local => inner.local_codes.insert(address.to_string(), pending),
        };
    }

    /// Keeps a new sign-in, revoking the one it replaces.
    async fn keep(&self, connection: &Connection, address: &str, held: HeldSignIn) -> Result<(), CloudError> {
        let store = self.store(address);
        let previous = read_held_sign_in(store.load().await?.as_deref()).ok().flatten();
        store.save(&serde_json::to_string(&held).expect("a sign-in serializes")).await?;
        if let Some(previous) = previous.filter(|previous| previous.refresh_token != held.refresh_token) {
            if refresh_token_address(&previous.refresh_token).as_deref() == Some(address) {
                if let Err(reason) = connection
                    .http
                    .revoke(&connection.server.revocation_endpoint, &previous.refresh_token)
                    .await
                {
                    eprintln!("telo studio: the previous sign-in to {address} was not revoked: {reason}");
                }
            }
        }
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    async fn redeem(
        &self,
        app: &AppHandle,
        connection: &Connection,
        entry: &ControlPlaneEntry,
        grant: Grant,
        pending: PendingCode,
        proof: &str,
        jkt: &str,
        resource: &str,
    ) -> Result<ControlPlaneTokenAnswer, CloudError> {
        let address = entry.address.as_str();
        let outcome = {
            let form = [
                ("grant_type", "authorization_code"),
                ("code", pending.code.as_str()),
                ("redirect_uri", pending.redirect_uri.as_str()),
                ("code_verifier", pending.code_verifier.as_str()),
                ("client_id", CLIENT_ID),
                ("resource", address),
            ];
            connection.http.token(&connection.server.token_endpoint, &form, proof).await
        };
        self.keep_nonce(address, outcome.nonce.clone());
        let token = match outcome.result {
            Ok(token) => token,
            Err(TokenFailure::Refused(error)) if token_refusal(&error) == TokenRefusal::UseNonce => {
                // The code is still good: it waits for the proof with the nonce.
                self.put_code(address, grant, pending);
                return Ok(self.proof_required(connection, address));
            }
            Err(TokenFailure::Refused(error)) => {
                return Err(CloudError::authorization_failed(format!(
                    "{} refused the sign-in's authorization code: {error}",
                    entry.title
                )))
            }
            Err(TokenFailure::Unreachable(reason)) => return Err(unreachable(&entry.title, &reason)),
        };
        let refresh_token = token
            .refresh_token
            .clone()
            .filter(|refresh| refresh_token_address(refresh).as_deref() == Some(address))
            .ok_or_else(|| {
                CloudError::authorization_failed(format!(
                    "{} answered the sign-in with no refresh token of its own.",
                    entry.title
                ))
            })?;
        let answer = issued(token)?;
        self.keep(connection, address, HeldSignIn { refresh_token, jkt: jkt.to_string() }).await?;
        match grant {
            // The window commits its key, then tells the editor.
            Grant::SignIn => {
                let entry = entry.clone();
                self.change_file(app, move |entries| Some(control_planes_file::upsert(entries, entry)))
                    .await?
            }
            Grant::Local => changed(app),
        }
        if resource == address {
            Ok(answer)
        } else {
            // The first token is the control plane's; another audience is a
            // refresh with the next proof.
            Ok(self.proof_required(connection, address))
        }
    }

    #[allow(clippy::too_many_arguments)]
    async fn refresh(
        &self,
        app: &AppHandle,
        connection: &Connection,
        entry: &ControlPlaneEntry,
        held: HeldSignIn,
        proof: &str,
        jkt: &str,
        resource: &str,
    ) -> Result<ControlPlaneTokenAnswer, CloudError> {
        let address = entry.address.as_str();
        if held.jkt != jkt {
            return Err(CloudError::key_mismatch(format!(
                "Studio's key for {} is not the one its sign-in is bound to; sign in to {} again.",
                entry.title, entry.title
            )));
        }
        let store = self.store(address);
        if refresh_token_address(&held.refresh_token).as_deref() != Some(address) {
            // Never sent to a host it does not name.
            store.delete().await?;
            changed(app);
            return Err(sign_in_required(&entry.title));
        }
        let form = [
            ("grant_type", "refresh_token"),
            ("refresh_token", held.refresh_token.as_str()),
            ("client_id", CLIENT_ID),
            ("resource", resource),
        ];
        let outcome = connection.http.token(&connection.server.token_endpoint, &form, proof).await;
        self.keep_nonce(address, outcome.nonce.clone());
        match outcome.result {
            Ok(token) => issued(token),
            Err(TokenFailure::Refused(error)) => match token_refusal(&error) {
                TokenRefusal::UseNonce => Ok(self.proof_required(connection, address)),
                TokenRefusal::GrantUnusable => {
                    store.delete().await?;
                    changed(app);
                    Err(CloudError::sign_in_required(format!(
                        "Your sign-in to {} has ended ({error}). Sign in again.",
                        entry.title
                    )))
                }
                TokenRefusal::Other => {
                    Err(CloudError::authorization_failed(format!("{} refused a token: {error}", entry.title)))
                }
            },
            Err(TokenFailure::Unreachable(reason)) => Err(unreachable(&entry.title, &reason)),
        }
    }

    /// The local stack's sign-in code, taken once.
    fn take_local_code(&self, address: &str) -> Option<LocalStack> {
        let mut inner = self.inner.lock().unwrap();
        if inner.local.as_ref().is_some_and(|stack| stack.address == address) {
            inner.local.take()
        } else {
            None
        }
    }

    /// Buys an authorization code with the local stack's sign-in code, bound
    /// to the key the webview signed `jkt`'s proof with.
    async fn authorize_local(
        &self,
        connection: &Connection,
        stack: LocalStack,
        jkt: &str,
    ) -> Result<(), CloudError> {
        // Never contacted: the redirect is read, not followed.
        let port = std::net::TcpListener::bind(("127.0.0.1", 0))
            .and_then(|listener| listener.local_addr())
            .map_err(|error| {
                CloudError::authorization_failed(format!("No loopback port for the sign-in: {error}"))
            })?
            .port();
        let redirect_uri = format!("http://127.0.0.1:{port}/callback");
        let code_verifier = random_token()?;
        let state = random_token()?;
        let url = authorize_url(
            &connection.server,
            &stack.address,
            &redirect_uri,
            &state,
            &code_challenge(&code_verifier),
            jkt,
        )?;
        let code = match connection
            .http
            .authorization_code_for(&stack.address, &url, &redirect_uri, &state, &stack.sign_in_code)
            .await
        {
            Ok(code) => code,
            Err(error) => {
                if error.code == "control_plane_unreachable" {
                    // Not spent: the next request tries it again.
                    self.inner.lock().unwrap().local.get_or_insert(stack.clone());
                }
                return Err(error);
            }
        };
        self.put_code(
            &stack.address,
            Grant::Local,
            PendingCode { code, redirect_uri, code_verifier, received: Instant::now() },
        );
        Ok(())
    }

    /// The local stack announced itself: it is listed (as "This computer"
    /// unless the user named it) and its sign-in code is held for the first
    /// token request, unless a sign-in is already kept.
    pub async fn local_stack_announced(&self, app: &AppHandle, stack: LocalStack) -> Result<(), CloudError> {
        let entry =
            ControlPlaneEntry { address: stack.address.clone(), title: LOCAL_TITLE.to_string(), ca: None };
        self.change_file(app, move |entries| {
            (!entries.iter().any(|known| known.address == entry.address))
                .then(|| control_planes_file::upsert(entries, entry))
        })
        .await?;
        if self.store(&stack.address).load().await?.is_none() {
            self.inner.lock().unwrap().local = Some(stack);
        }
        changed(app);
        Ok(())
    }

    /// Ends a sign-in at its control plane and forgets it here — forgotten
    /// even when the control plane could not be told, which is then the error.
    async fn sign_out(&self, app: &AppHandle, entry: &ControlPlaneEntry) -> Result<(), CloudError> {
        let store = self.store(&entry.address);
        let held = read_held_sign_in(store.load().await?.as_deref()).map_err(CloudError::credential_store);
        let mut told = Ok(());
        if let Ok(Some(held)) = &held {
            if refresh_token_address(&held.refresh_token).as_deref() == Some(entry.address.as_str()) {
                told = match self.connection(entry).await {
                    Ok(connection) => connection
                        .http
                        .revoke(&connection.server.revocation_endpoint, &held.refresh_token)
                        .await
                        .map_err(|reason| {
                            CloudError::control_plane_unreachable(format!(
                                "Signed out here, but {} could not be told: {reason}",
                                entry.title
                            ))
                        }),
                    Err(error) => Err(error),
                };
            }
        }
        store.delete().await?;
        {
            let mut inner = self.inner.lock().unwrap();
            inner.nonces.remove(&entry.address);
            inner.local_codes.remove(&entry.address);
        }
        changed(app);
        held?;
        told
    }
}

fn issued(token: IssuedToken) -> Result<ControlPlaneTokenAnswer, CloudError> {
    if !is_dpop_token_type(token.token_type.as_deref()) {
        return Err(CloudError::authorization_failed(
            "The server issued a token that is not bound to Studio's key; it is not used.",
        ));
    }
    Ok(ControlPlaneTokenAnswer::Token { access_token: token.access_token, expires_in: token.expires_in })
}

fn exact_address(address: &str) -> Result<(), CloudError> {
    if normalize_address(address).as_deref() == Some(address) {
        Ok(())
    } else {
        Err(CloudError::invalid_request(format!("{address} is not an address written the one way.")))
    }
}

#[tauri::command]
pub async fn control_planes_list(
    app: AppHandle,
    state: State<'_, ControlPlanesState>,
) -> Result<Vec<ListedControlPlane>, CloudError> {
    let mut listed = Vec::new();
    for entry in state.entries(&app).await? {
        let signed_in = state.store(&entry.address).load().await?.is_some();
        listed.push(ListedControlPlane {
            address: entry.address,
            title: entry.title,
            ca: entry.ca,
            signed_in,
        });
    }
    Ok(listed)
}

/// Asked by the Add control plane window once the user names an address.
#[tauri::command]
pub async fn control_plane_inspect(address: String) -> Result<InspectedControlPlane, CloudError> {
    let address = normalize_address(&address).ok_or_else(|| {
        CloudError::invalid_request(format!(
            "{} is not a server address: https://host[/path], or http on this computer.",
            address.trim()
        ))
    })?;
    let found = inspect(&address).await?;
    Ok(InspectedControlPlane { address: found.address, name: found.name, ca: found.ca })
}

/// The Add control plane window's sign-in: with no proof, the token endpoint
/// to sign one for; with a proof, the authorization in the system browser
/// bound to that proof's key; with the next proof, the code redeemed, the
/// sign-in kept and the entry written.
#[tauri::command]
pub async fn control_plane_sign_in(
    app: AppHandle,
    state: State<'_, ControlPlanesState>,
    address: String,
    title: String,
    ca: Option<String>,
    proof: Option<String>,
) -> Result<ControlPlaneTokenAnswer, CloudError> {
    exact_address(&address)?;
    let entry = ControlPlaneEntry { address: address.clone(), title: title.trim().to_string(), ca };
    check_entry(&entry).map_err(CloudError::invalid_request)?;
    let connection = state.connection(&entry).await?;
    let Some(proof) = proof else {
        connection.http.discover(&address).await?;
        return Ok(state.proof_required(&connection, &address));
    };
    let jkt = proof_jkt(&proof).map_err(CloudError::invalid_request)?;
    if let Some(pending) = state.take_code(&address, Grant::SignIn) {
        return state.redeem(&app, &connection, &entry, Grant::SignIn, pending, &proof, &jkt, &address).await;
    }
    if !state.inner.lock().unwrap().signing_in.insert(address.clone()) {
        return Err(CloudError::authorization_failed(format!(
            "A sign-in to {} is already waiting in the browser.",
            entry.title
        )));
    }
    let authorized = async {
        let redirect = LoopbackRedirect::bind().await?;
        let redirect_uri = redirect.redirect_uri.clone();
        let code_verifier = random_token()?;
        let request_state = random_token()?;
        let url = authorize_url(
            &connection.server,
            &address,
            &redirect_uri,
            &request_state,
            &code_challenge(&code_verifier),
            &jkt,
        )?;
        open_browser(&app, &url)?;
        let code = redirect.wait_for_code(request_state, address.clone()).await?;
        Ok::<_, CloudError>(PendingCode { code, redirect_uri, code_verifier, received: Instant::now() })
    }
    .await;
    state.inner.lock().unwrap().signing_in.remove(&address);
    // The proof in hand is left unspent: the code is redeemed with a fresh one.
    state.put_code(&address, Grant::SignIn, authorized?);
    Ok(state.proof_required(&connection, &address))
}

/// An access token for `resource` (the control plane's address, or a session
/// front it vouches for), refreshed with the webview's proof.
#[tauri::command]
pub async fn control_plane_token(
    app: AppHandle,
    state: State<'_, ControlPlanesState>,
    address: String,
    resource: String,
    proof: Option<String>,
) -> Result<ControlPlaneTokenAnswer, CloudError> {
    let entry = state.listed(&app, &address).await?;
    exact_address(&resource)?;
    let connection = state.connection(&entry).await?;
    let Some(proof) = proof else {
        return Ok(state.proof_required(&connection, &address));
    };
    let jkt = proof_jkt(&proof).map_err(CloudError::invalid_request)?;
    if let Some(pending) = state.take_code(&address, Grant::Local) {
        return state.redeem(&app, &connection, &entry, Grant::Local, pending, &proof, &jkt, &resource).await;
    }
    let held = read_held_sign_in(state.store(&address).load().await?.as_deref())
        .map_err(CloudError::credential_store)?;
    if let Some(held) = held {
        return state.refresh(&app, &connection, &entry, held, &proof, &jkt, &resource).await;
    }
    let Some(stack) = state.take_local_code(&address) else {
        return Err(sign_in_required(&entry.title));
    };
    state.authorize_local(&connection, stack, &jkt).await?;
    Ok(state.proof_required(&connection, &address))
}

#[tauri::command]
pub async fn control_plane_sign_out(
    app: AppHandle,
    state: State<'_, ControlPlanesState>,
    address: String,
) -> Result<(), CloudError> {
    let entry = state.listed(&app, &address).await?;
    state.sign_out(&app, &entry).await
}

/// Signs out and takes the control plane off the list.
#[tauri::command]
pub async fn control_plane_remove(
    app: AppHandle,
    state: State<'_, ControlPlanesState>,
    address: String,
) -> Result<(), CloudError> {
    let entry = state.listed(&app, &address).await?;
    let signed_out = state.sign_out(&app, &entry).await;
    state.change_file(&app, |entries| Some(control_planes_file::without(entries, &address))).await?;
    changed(&app);
    signed_out
}

/// Opens the Add control plane window, or brings it forward, with `address`
/// filled in. Nothing is sent to the address until the user goes on there.
#[tauri::command]
pub async fn control_plane_add_window(
    app: AppHandle,
    state: State<'_, ControlPlanesState>,
    address: Option<String>,
) -> Result<(), CloudError> {
    let address = match address {
        Some(text) => Some(normalize_address(&text).ok_or_else(|| {
            CloudError::invalid_request(format!("{} is not a server address.", text.trim()))
        })?),
        None => None,
    };
    state.inner.lock().unwrap().prefill = address.clone();
    let failed = |error: tauri::Error| {
        CloudError::local_data(format!("The Add a server window could not be opened: {error}"))
    };
    if let Some(window) = app.get_webview_window(ADD_WINDOW) {
        window.emit(PREFILL_EVENT, address).map_err(failed)?;
        window.set_focus().map_err(failed)?;
        return Ok(());
    }
    WebviewWindowBuilder::new(&app, ADD_WINDOW, WebviewUrl::App("index.html#add-control-plane".into()))
        .title("Add a server")
        .inner_size(520.0, 600.0)
        .build()
        .map_err(failed)?;
    Ok(())
}

/// The address the Add control plane window opened for, taken once.
#[tauri::command]
pub fn control_plane_add_prefill(state: State<'_, ControlPlanesState>) -> Option<String> {
    state.inner.lock().unwrap().prefill.take()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_answer_serializes_as_the_webview_reads_it() {
        assert_eq!(
            serde_json::to_value(ControlPlaneTokenAnswer::Token {
                access_token: "at".into(),
                expires_in: 300
            })
            .unwrap(),
            serde_json::json!({ "status": "token", "accessToken": "at", "expiresIn": 300 })
        );
        assert_eq!(
            serde_json::to_value(ControlPlaneTokenAnswer::ProofRequired {
                token_endpoint: "https://telo.example.com/oauth/token".into(),
                nonce: None,
            })
            .unwrap(),
            serde_json::json!({ "status": "proofRequired", "tokenEndpoint": "https://telo.example.com/oauth/token", "nonce": null })
        );
    }
}
