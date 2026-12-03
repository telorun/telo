//! Exchanges of something for a deploy token, shown once. They take no credential. No Node twin.

use telorun_deploy_protocol::shapes::{IdTokenExchange, IssuedToken, SignInCodeExchange};
use telorun_deploy_protocol::{read_shape, Shape, TokenKind};

use super::dispatch::{json_body, unauthorized};
use super::message::{Incoming, Outgoing};
use super::refusal::Refusal;
use crate::bounds::EXCHANGE_BODY_BYTES;
use crate::error::Failure;
use crate::host::Host;
use crate::identity::caller::Origin;
use crate::identity::sign_in_codes::exchange_sign_in_code;
use crate::identity::tokens::hash_of_ours;
use crate::identity::trusts::{issue_workload_token, match_trust, TrustFailure};
use crate::in_write;
use crate::instants::instant;

/// A whole, valid body. Nothing limits how often an address may ask: addresses are shared by those who have
/// nothing to do with each other, a secret is 32 random bytes, and these bodies have a budget of their own.
async fn asked<T: Shape>(host: &Host, incoming: Incoming) -> Result<(T, Origin), Failure> {
    let origin = incoming.origin.clone();
    let (body, _) = json_body(incoming, EXCHANGE_BODY_BYTES, &host.limits.exchange_bytes).await?;
    Ok((read_shape(body).map_err(|found| Refusal::violations(found, "/body"))?, origin))
}

fn answered(issued: Option<IssuedToken>) -> Result<Outgoing, Failure> {
    Outgoing::json(200, &issued.ok_or_else(unauthorized)?)
}

pub async fn sign_in(host: &Host, incoming: Incoming) -> Result<Outgoing, Failure> {
    let (SignInCodeExchange { code }, origin) = asked(host, incoming).await?;
    let token = match hash_of_ours(&code, TokenKind::SignInCode, &host.address) {
        Some(hash) => in_write!(&host.store, tx => exchange_sign_in_code(&tx, &host.tokens, &hash, &origin).await)?,
        None => None,
    };
    answered(token.map(|token| IssuedToken { token, expires_at: None }))
}

pub async fn id_token(host: &Host, incoming: Incoming) -> Result<Outgoing, Failure> {
    let (IdTokenExchange { token }, origin) = asked(host, incoming).await?;
    let matched = match match_trust(&host.store, &host.issuers, &host.address, &token, host.store.now()).await {
        Ok(matched) => matched,
        Err(TrustFailure::Failure(failure)) => return Err(failure),
        Err(TrustFailure::Unavailable(unavailable)) => {
            tracing::warn!(issuer = %unavailable.issuer, reason = %unavailable.reason, "an issuer could not be asked");
            let refusal = Refusal::unavailable("The identity token's issuer could not be asked for its keys.");
            return Err(refusal.into());
        }
    };
    let issued = match matched {
        Some(matched) => {
            in_write!(&host.store, tx => issue_workload_token(&tx, &host.tokens, &matched, &origin).await)?
        }
        None => None,
    };
    let issued = issued.map(|(token, expires_at)| IssuedToken { token, expires_at: Some(instant(expires_at)) });
    answered(issued)
}
