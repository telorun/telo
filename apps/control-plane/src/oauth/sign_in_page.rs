//! The sign-in page and the identity provider's callback: a password, a sign-in code or the identity provider
//! completes an authorization request; a device's user code is verified once its person signed in; a set-password
//! link sets a password. Everything a later form needs travels in the form, never in a cookie. No Node twin.

use telorun_deploy_protocol::{decode_base64url, encode_base64url, TokenKind};
use telorun_http_transport::http::header::LOCATION;

use super::authorize::redirected;
use super::html::{error, form, page, text, Field};
use super::{endpoint, form as read_form, header_name, Fields, CLIENT_ID, SIGN_IN_PAGE_PATH};
use crate::bounds::{PASSWORD_ITERATIONS, SECOND};
use crate::error::Failure;
use crate::host::Host;
use crate::identity::accounts::{
    account_by_email, account_by_id, audited, federated_account, grant_of, invited, normalized_email, use_invite,
    AccountRow,
};
use crate::identity::authorizations::{
    begin_request, decide_device, end_request, issue_code, new_secret, normalized_user_code, note_identity_round,
    request_by_id, request_by_identity_state, s256, secret_hash, shown_user_code, signed_in, waiting_device,
    NewRequest, RequestRow, AUTHORIZE, DEVICE,
};
use crate::identity::identity_provider::{
    authorization_url, endpoints, exchange_code, identity_provider, verified_claims, CALLBACK_PATH,
};
use crate::identity::passwords::{derive, new_salt, password_field, refused_password, verify, wait_after};
use crate::identity::sign_in_codes::redeem_for_owner;
use crate::identity::tokens::hash_of_ours;
use crate::instants::instant;
use crate::protocol::message::{Incoming, Outgoing};
use crate::store::Tx;
use crate::{in_read, in_write, values};

const OVER: &str = "This sign-in is over. Start it again from Studio or the CLI.";

fn action(host: &Host) -> String {
    endpoint(host, SIGN_IN_PAGE_PATH)
}

/// A sign-in code is never written into a query: the page that started the sign-in reads it from the fragment.
fn to_studio_with_code(host: &Host, code: &str) -> Outgoing {
    let location = format!("{}/#sign-in-code={}", host.address, encode_component(code));
    Outgoing::empty(303).header(LOCATION, location).header(header_name("referrer-policy"), "no-referrer")
}

fn encode_component(text: &str) -> String {
    url::form_urlencoded::byte_serialize(text.as_bytes()).collect()
}

fn is_sign_in_code(text: &str) -> bool {
    text.starts_with(TokenKind::SignInCode.prefix())
}

pub async fn shown(host: &Host, query: Vec<(String, String)>) -> Result<Outgoing, Failure> {
    let Ok(fields) = Fields::new(query) else {
        return Ok(page(400, "Sign in", &text("The sign-in address is malformed.")));
    };
    if let Some(invite) = fields.get("invite") {
        return invite_page(host, invite, None).await;
    }
    if let Some(id) = fields.get("request") {
        let request = in_read!(&host.store, tx => request_by_id(&tx, id).await)?;
        return match request {
            Some(request) if request.account_id.is_none() => sign_in_page(host, &request, None).await,
            _ => Ok(page(410, "Sign in", &text(OVER))),
        };
    }
    if let Some(code) = fields.get("user_code").or_else(|| fields.get("code").filter(|code| !is_sign_in_code(code))) {
        return device_sign_in(host, code).await;
    }
    if let Some(code) = fields.get("code") {
        return Ok(to_studio_with_code(host, code));
    }
    Ok(code_page(host, None))
}

pub async fn posted(host: &Host, incoming: Incoming) -> Result<Outgoing, Failure> {
    let Ok(fields) = Fields::new(read_form(host, incoming).await?) else {
        return Ok(page(400, "Sign in", &text("The form is malformed.")));
    };
    if let Some(invite) = fields.get("invite") {
        return set_password(
            host,
            invite,
            // codeql[rust/hard-coded-cryptographic-value] an absent field is the empty password, which `refused_password` refuses.
            fields.get("password").unwrap_or(""),
            fields.get("password_again").unwrap_or(""),
        )
        .await;
    }
    let Some(id) = fields.get("request") else {
        return match fields.get("code") {
            Some(code) if is_sign_in_code(code) => Ok(to_studio_with_code(host, code)),
            Some(code) => device_sign_in(host, code).await,
            None => Ok(code_page(host, Some("Enter a code."))),
        };
    };
    if let Some(consent) = fields.get("consent") {
        return device_verification(host, id, consent, fields.get("user_code"), fields.get("decision")).await;
    }
    let request = in_read!(&host.store, tx => request_by_id(&tx, id).await)?;
    let Some(request) = request.filter(|request| request.account_id.is_none()) else {
        return Ok(page(410, "Sign in", &text(OVER)));
    };
    if fields.get("identity_provider").is_some() {
        return identity_begin(host, &request).await;
    }
    if let Some(code) = fields.get("code") {
        return owner_sign_in(host, &request, code).await;
    }
    match (fields.get("email"), fields.get("password")) {
        (Some(email), Some(password)) => password_sign_in(host, &request, email, password).await,
        _ => sign_in_page(host, &request, Some("Enter your email and password.")).await,
    }
}

/// The page that starts with nothing: a code from a terminal, a sign-in code or a device's.
fn code_page(host: &Host, problem: Option<&str>) -> Outgoing {
    let field =
        Field::Text { name: "code", label: "Code from a terminal", value: "", kind: "text", autocomplete: "off" };
    let body = format!(
        "{}{}",
        problem.map(error).unwrap_or_default(),
        form(&action(host), &[field], &[("go", "1", "Continue")])
    );
    page(if problem.is_some() { 400 } else { 200 }, "Sign in", &body)
}

async fn sign_in_page(host: &Host, request: &RequestRow, problem: Option<&str>) -> Result<Outgoing, Failure> {
    let provider = in_read!(&host.store, tx => {
        crate::identity::identity_provider::identity_provider_shown(&tx).await
    })?;
    let id = request.id.as_str();
    let mut body = problem.map(error).unwrap_or_default();
    if request.kind == DEVICE {
        body.push_str(&text("Sign in, then approve the device that asked."));
    }
    body.push_str(&form(
        &action(host),
        &[
            Field::Hidden("request", id),
            Field::Text { name: "email", label: "Email", value: "", kind: "email", autocomplete: "username" },
            Field::Text {
                name: "password",
                label: "Password",
                value: "",
                kind: "password",
                autocomplete: "current-password",
            },
        ],
        &[("sign_in", "1", "Sign in")],
    ));
    if let Some((issuer, _)) = provider {
        let label = format!("Sign in with {issuer}");
        body.push_str(&form(&action(host), &[Field::Hidden("request", id)], &[("identity_provider", "1", &label)]));
    }
    let code = Field::Text { name: "code", label: "Sign-in code", value: "", kind: "text", autocomplete: "off" };
    body.push_str(&form(
        &action(host),
        &[Field::Hidden("request", id), code],
        &[("sign_in_code", "1", "Sign in with a code")],
    ));
    Ok(page(if problem.is_some() { 401 } else { 200 }, "Sign in", &body))
}

/// A device's user code: verified once its person signed in, so it is carried along until then.
async fn device_sign_in(host: &Host, code: &str) -> Result<Outgoing, Failure> {
    let Some(user_code) = normalized_user_code(code) else {
        return Ok(code_page(host, Some("That is no code of this control plane.")));
    };
    let request = NewRequest {
        kind: DEVICE,
        client_id: CLIENT_ID.to_owned(),
        redirect_uri: None,
        state: None,
        code_challenge: None,
        dpop_jkt: None,
        resources: Vec::new(),
        user_code: Some(user_code),
    };
    let request = in_write!(&host.store, tx => begin_request(&tx, request.clone()).await)?;
    sign_in_page(host, &request, None).await
}

/// The person signed in as `account`: an authorization request is answered at its redirect, a device's goes on to
/// its user code.
async fn complete(host: &Host, request: &RequestRow, account: &AccountRow) -> Result<Outgoing, Failure> {
    let (id, account_id) = (request.id.clone(), account.id.clone());
    let done: Option<Option<String>> = in_write!(&host.store, tx => {
        if request_by_id(&tx, &id).await?.is_none_or(|request| request.account_id.is_some()) {
            return Ok(None);
        }
        let Some(account) = account_by_id(&tx, &account_id).await? else { return Ok(None) };
        if grant_of(&tx, &account).await?.is_none() {
            return Ok(Some(None));
        }
        let consent = signed_in(&tx, &id, &account.id).await?;
        Ok(Some(Some(match request.kind.as_str() {
            AUTHORIZE => issue_code(&tx, &id).await?,
            _ => consent,
        })))
    })?;
    let Some(done) = done else { return Ok(page(410, "Sign in", &text(OVER))) };
    let Some(secret) = done else {
        return Ok(page(403, "Sign in", &text("Your account may do nothing on this control plane.")));
    };
    if request.kind == AUTHORIZE {
        let redirect =
            request.redirect_uri.as_deref().ok_or_else(|| Failure::internal("an authorization has no redirect"))?;
        return redirected(host, redirect, &[("code", &secret)], request.state.as_deref());
    }
    device_verification(host, &request.id, &secret, request.user_code.as_deref(), None).await
}

async fn owner_sign_in(host: &Host, request: &RequestRow, code: &str) -> Result<Outgoing, Failure> {
    let Some(hash) = hash_of_ours(code.trim(), TokenKind::SignInCode, &host.address) else {
        return sign_in_page(host, request, Some("That is no sign-in code of this control plane.")).await;
    };
    let owner = in_write!(&host.store, tx => redeem_for_owner(&tx, &hash).await)?;
    match owner {
        Some(owner) => complete(host, request, &owner).await,
        None => sign_in_page(host, request, Some("That sign-in code is used or over; print another.")).await,
    }
}

struct Stored {
    account: AccountRow,
    derived: Vec<u8>,
    salt: Vec<u8>,
    iterations: u32,
}

async fn password_sign_in(host: &Host, request: &RequestRow, email: &str, password: &str) -> Result<Outgoing, Failure> {
    let wrong = "The email or password is wrong.";
    let found: Option<Stored> = match normalized_email(email) {
        None => None,
        Some(email) => in_read!(&host.store, tx => stored_password(&tx, host, &email).await)?,
    };
    let Some(stored) = found else {
        // As long as a password that is wrong: nothing tells which emails have an account.
        // codeql[rust/hard-coded-cryptographic-value] a derivation whose result is discarded, run only so a missing account takes as long as a wrong password.
        derive(&host.limits.password_hashes, password, &[0; 16], PASSWORD_ITERATIONS).await?;
        return sign_in_page(host, request, Some(wrong)).await;
    };
    let now = host.store.now();
    if let Some(until) = stored.account.sign_in_wait_until.filter(|until| *until > now) {
        let seconds = (until - now + SECOND - 1) / SECOND;
        let why = format!("Too many failed sign-ins for this account. Try again in {seconds} seconds.");
        return sign_in_page(host, request, Some(&why)).await;
    }
    let hashes = &host.limits.password_hashes;
    let held = verify(hashes, password, &stored.salt, stored.iterations, stored.derived).await?;
    let rehashed = match held && stored.iterations < PASSWORD_ITERATIONS {
        true => {
            let salt = new_salt()?;
            let derived = derive(hashes, password, &salt, PASSWORD_ITERATIONS).await?;
            Some((salt, derived))
        }
        false => None,
    };
    let id = stored.account.id.clone();
    in_write!(&host.store, tx => {
        if held {
            tx.run("UPDATE accounts SET failed_sign_ins = 0, sign_in_wait_until = NULL WHERE id = ?", values![&id]).await?;
            if let Some((salt, derived)) = &rehashed {
                write_password(&tx, host, &id, salt, derived).await?;
            }
            return Ok(());
        }
        let failures = match tx.get("SELECT failed_sign_ins FROM accounts WHERE id = ?", values![&id]).await? {
            Some(mut row) => row.take::<i64>("failed_sign_ins")? + 1,
            None => return Ok(()),
        };
        let sql = "UPDATE accounts SET failed_sign_ins = ?, sign_in_wait_until = ? WHERE id = ?";
        tx.run(sql, values![failures, wait_after(failures, tx.now), &id]).await?;
        Ok(())
    })?;
    if held {
        complete(host, request, &stored.account).await
    } else {
        sign_in_page(host, request, Some(wrong)).await
    }
}

async fn stored_password(tx: &Tx<'_>, host: &Host, email: &str) -> Result<Option<Stored>, Failure> {
    let Some(account) = account_by_email(tx, email).await? else { return Ok(None) };
    let (Some(sealed), Some(salt), Some(iterations)) =
        (account.password_sealed.clone(), account.password_salt.clone(), account.password_iterations)
    else {
        return Ok(None);
    };
    let derived = host.keys.system(tx).await?.unseal(&sealed, &password_field(&account.id))?;
    let derived = decode_base64url(&derived).ok_or_else(|| Failure::internal("a password does not read"))?;
    let iterations = u32::try_from(iterations).map_err(|_| Failure::internal("a password's iterations do not read"))?;
    Ok(Some(Stored { account, derived, salt, iterations }))
}

async fn write_password(tx: &Tx<'_>, host: &Host, id: &str, salt: &[u8], derived: &[u8]) -> Result<(), Failure> {
    let sealed = host.keys.system(tx).await?.seal(&encode_base64url(derived), &password_field(id))?;
    let sql = "UPDATE accounts SET password_sealed = ?, password_salt = ?, password_iterations = ?, \
               password_set_at = ?, failed_sign_ins = 0, sign_in_wait_until = NULL WHERE id = ?";
    tx.run(sql, values![sealed, salt.to_vec(), i64::from(PASSWORD_ITERATIONS), tx.now, id]).await?;
    Ok(())
}

async fn invite_page(host: &Host, invite: &str, problem: Option<&str>) -> Result<Outgoing, Failure> {
    let account = match hash_of_ours(invite, TokenKind::Invite, &host.address) {
        Some(hash) => in_read!(&host.store, tx => invited(&tx, &hash).await)?,
        None => None,
    };
    let Some(account) = account else {
        let why = "This set-password link is used or over. Ask for another: telo-control-plane users reset <email>.";
        return Ok(page(410, "Set your password", &text(why)));
    };
    let mut body = problem.map(error).unwrap_or_default();
    body.push_str(&text(&format!("Choose the password {} signs in with.", account.name())));
    body.push_str(&form(
        &action(host),
        &[
            Field::Hidden("invite", invite),
            Field::Text {
                name: "password",
                label: "Password",
                value: "",
                kind: "password",
                autocomplete: "new-password",
            },
            Field::Text {
                name: "password_again",
                label: "Password again",
                value: "",
                kind: "password",
                autocomplete: "new-password",
            },
        ],
        &[("set", "1", "Set password")],
    ));
    Ok(page(if problem.is_some() { 400 } else { 200 }, "Set your password", &body))
}

async fn set_password(host: &Host, invite: &str, password: &str, again: &str) -> Result<Outgoing, Failure> {
    let Some(hash) = hash_of_ours(invite, TokenKind::Invite, &host.address) else {
        return invite_page(host, invite, None).await;
    };
    if password != again {
        return invite_page(host, invite, Some("The two passwords differ.")).await;
    }
    if let Some(why) = refused_password(password) {
        return invite_page(host, invite, Some(&why)).await;
    }
    let Some(account) = in_read!(&host.store, tx => invited(&tx, &hash).await)? else {
        return invite_page(host, invite, None).await;
    };
    let salt = new_salt()?;
    let derived = derive(&host.limits.password_hashes, password, &salt, PASSWORD_ITERATIONS).await?;
    let set = in_write!(&host.store, tx => {
        if !use_invite(&tx, &hash).await? {
            return Ok(false);
        }
        write_password(&tx, host, &account.id, &salt, &derived).await?;
        audited(&tx, "account.password_set", &account, serde_json::json!({})).await?;
        Ok(true)
    })?;
    if !set {
        return invite_page(host, invite, None).await;
    }
    let next = format!("Sign in from Studio at {}, or with telo auth login {}.", host.address, host.address);
    Ok(page(200, "Your password is set", &text(&next)))
}

pub(super) async fn identity_begin(host: &Host, request: &RequestRow) -> Result<Outgoing, Failure> {
    let Some(provider) = in_read!(&host.store, tx => identity_provider(&tx, &host.keys).await)? else {
        return sign_in_page(host, request, Some("Sign-in through an identity provider is off.")).await;
    };
    let endpoints = match endpoints(&host.identity_http, &provider.issuer).await {
        Ok(endpoints) => endpoints,
        Err(why) => {
            tracing::warn!(issuer = %provider.issuer, reason = %why, "the identity provider could not be asked");
            return Ok(page(502, "Sign in", &text(&format!("{} cannot be reached now: {why}.", provider.issuer))));
        }
    };
    let ((state, _), (nonce, _), (verifier, _)) = (new_secret()?, new_secret()?, new_secret()?);
    let id = request.id.clone();
    in_write!(&host.store, tx => note_identity_round(&tx, &id, &state, &nonce, &verifier).await)?;
    let redirect = endpoint(host, CALLBACK_PATH);
    let url = authorization_url(&endpoints, &provider, &redirect, &state, &nonce, &s256(&verifier))
        .map_err(|why| Failure::internal(format!("the identity provider's authorization endpoint: {why}")))?;
    Ok(Outgoing::empty(303).header(LOCATION, url).header(header_name("referrer-policy"), "no-referrer"))
}

pub async fn callback(host: &Host, query: Vec<(String, String)>) -> Result<Outgoing, Failure> {
    let refused = |status: u16, why: &str| Ok(page(status, "Sign in", &text(why)));
    let Ok(fields) = Fields::new(query) else { return refused(400, "The answer is malformed.") };
    let Some(state) = fields.get("state") else { return refused(400, "The answer names no sign-in.") };
    let found = in_read!(&host.store, tx => {
        let Some(request) = request_by_identity_state(&tx, state).await? else { return Ok(None) };
        Ok(identity_provider(&tx, &host.keys).await?.map(|provider| (request, provider)))
    })?;
    let Some((request, provider)) = found.filter(|(request, _)| request.account_id.is_none()) else {
        return refused(410, OVER);
    };
    if let Some(error) = fields.get("error") {
        return refused(401, &format!("{} did not sign you in ({error}).", provider.issuer));
    }
    let (Some(code), Some(nonce), Some(verifier)) =
        (fields.get("code"), request.identity_nonce.as_deref(), request.identity_verifier.as_deref())
    else {
        return refused(400, "The answer carries no code.");
    };
    let redirect = endpoint(host, CALLBACK_PATH);
    let asked = async {
        let endpoints = endpoints(&host.identity_http, &provider.issuer).await?;
        let id_token = exchange_code(&host.identity_http, &endpoints, &provider, code, &redirect, verifier).await?;
        verified_claims(&host.issuers, &provider, &id_token, nonce, host.store.now()).await
    };
    let claims = match asked.await {
        Ok(claims) => claims,
        Err(why) => {
            tracing::warn!(issuer = %provider.issuer, reason = %why, "a sign-in through the identity provider failed");
            return refused(502, &format!("The sign-in through {} did not complete: {why}.", provider.issuer));
        }
    };
    let account = in_write!(&host.store, tx => federated_account(&tx, &provider.issuer, &claims).await)?;
    let Some(account) = account else {
        let why = format!(
            "No trust of this control plane admits your account at {}. Its operator adds one with telo deploy trusts \
             add oidc --issuer {}.",
            provider.issuer, provider.issuer
        );
        return refused(403, &why);
    };
    complete(host, &request, &account).await
}

/// A device's user code, once its person signed in: the code is checked (failures counted per account), then the
/// device is approved or denied.
async fn device_verification(
    host: &Host,
    id: &str,
    consent: &str,
    user_code: Option<&str>,
    decision: Option<&str>,
) -> Result<Outgoing, Failure> {
    let held = in_read!(&host.store, tx => {
        let Some(request) = request_by_id(&tx, id).await? else { return Ok(None) };
        if request.kind != DEVICE || request.consent_hash.as_deref() != Some(secret_hash(consent).as_str()) {
            return Ok(None);
        }
        let Some(account_id) = &request.account_id else { return Ok(None) };
        account_by_id(&tx, account_id).await
    })?;
    let Some(account) = held else { return Ok(page(410, "Approve a device", &text(OVER))) };
    let now = host.store.now();
    if let Some(until) = account.user_code_wait_until.filter(|until| *until > now) {
        let seconds = (until - now + SECOND - 1) / SECOND;
        let why = format!("Too many codes that are none. Try again in {seconds} seconds.");
        return Ok(device_code_page(host, id, consent, Some(&why)));
    }
    let Some(text_code) = user_code else { return Ok(device_code_page(host, id, consent, None)) };
    let device = match normalized_user_code(text_code) {
        Some(code) => in_read!(&host.store, tx => waiting_device(&tx, &code).await)?,
        None => None,
    };
    let Some(device) = device else {
        let account_id = account.id.clone();
        in_write!(&host.store, tx => {
            let failures = match tx.get("SELECT failed_user_codes FROM accounts WHERE id = ?", values![&account_id]).await? {
                Some(mut row) => row.take::<i64>("failed_user_codes")? + 1,
                None => return Ok(()),
            };
            let sql = "UPDATE accounts SET failed_user_codes = ?, user_code_wait_until = ? WHERE id = ?";
            tx.run(sql, values![failures, wait_after(failures, tx.now), &account_id]).await?;
            Ok(())
        })?;
        return Ok(device_code_page(host, id, consent, Some("That code is not one a device waits with.")));
    };
    let approved = match decision {
        Some("approve") => true,
        Some("deny") => false,
        _ => return Ok(approve_page(host, id, consent, &device.user_code, device.created_at)),
    };
    let (account_id, code, request_id) = (account.id.clone(), device.user_code.clone(), id.to_owned());
    let decided = in_write!(&host.store, tx => {
        let decided = decide_device(&tx, &code, &account_id, approved).await?;
        let reset = "UPDATE accounts SET failed_user_codes = 0, user_code_wait_until = NULL WHERE id = ?";
        tx.run(reset, values![&account_id]).await?;
        end_request(&tx, &request_id).await?;
        Ok(decided)
    })?;
    Ok(match (decided, approved) {
        (false, _) => page(410, "Approve a device", &text("That device stopped waiting.")),
        (true, true) => page(200, "Device approved", &text("Return to your device; it is signed in.")),
        (true, false) => page(200, "Device denied", &text("The device is not signed in.")),
    })
}

fn device_code_page(host: &Host, id: &str, consent: &str, problem: Option<&str>) -> Outgoing {
    let mut body = problem.map(error).unwrap_or_default();
    body.push_str(&form(
        &action(host),
        &[
            Field::Hidden("request", id),
            Field::Hidden("consent", consent),
            Field::Text {
                name: "user_code",
                label: "Code the device shows",
                value: "",
                kind: "text",
                autocomplete: "off",
            },
        ],
        &[("check", "1", "Continue")],
    ));
    page(if problem.is_some() { 400 } else { 200 }, "Approve a device", &body)
}

fn approve_page(host: &Host, id: &str, consent: &str, user_code: &str, asked_at: i64) -> Outgoing {
    let shown = shown_user_code(user_code);
    let mut body = text(&format!(
        "Telo (client {CLIENT_ID}) asked at {} to sign in to {} as you, showing the code {shown}. Approve it only if \
         you started this sign-in yourself.",
        instant(asked_at),
        host.address
    ));
    body.push_str(&form(
        &action(host),
        &[Field::Hidden("request", id), Field::Hidden("consent", consent), Field::Hidden("user_code", &shown)],
        &[("decision", "approve", "Approve"), ("decision", "deny", "Deny")],
    ));
    page(200, "Approve a device", &body)
}
