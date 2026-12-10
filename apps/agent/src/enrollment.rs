//! How this machine becomes a target's agent. No Node twin.

use std::path::{Path, PathBuf};

use aws_lc_rs::digest::{digest, SHA256};
use telo_agent_protocol::{EnrollRequest, Facts, SealingKeyPair};
use telorun_application_archive::to_hex;
use telorun_deploy_protocol::{decode_token, TokenContent, TokenKind};
use tokio::time::sleep;

use crate::agent_state::AgentState;
use crate::bounds::{TOKEN_BYTES, TOKEN_PAUSE};
use crate::config::Config;
use crate::control_plane::{connector, enroll, Backoff, CallError};
use crate::error::Refusal;
use crate::files::read_bounded;
use crate::identity::{Enrolled, Enrolling, Identity};
use crate::outbound::Trust;
use crate::reporting::software;
use crate::unverified_fetch::pinned_certificate;

pub const TOKEN_VARIABLE: &str = "TELO_AGENT_TOKEN";
pub const DRIVER_VARIABLE: &str = "TELO_AGENT_DRIVER";
pub const TOKEN_FILE_VARIABLE: &str = "TELO_AGENT_TOKEN_FILE";

/// Where an enrollment token comes from.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub enum TokenSource {
    #[default]
    None,
    Given(String),
    /// Read again while it holds none that is taken: whoever writes it writes another.
    File(PathBuf),
}

impl TokenSource {
    /// Of what the environment holds.
    pub fn of(given: Option<String>, file: Option<String>) -> Self {
        let filled = |text: Option<String>| text.map(|text| text.trim().to_owned()).filter(|text| !text.is_empty());
        match (filled(given), filled(file)) {
            (Some(token), _) => Self::Given(token),
            (None, Some(file)) => Self::File(PathBuf::from(file)),
            (None, None) => Self::None,
        }
    }

    fn read(&self) -> Result<Option<String>, Refusal> {
        match self {
            Self::None => Ok(None),
            Self::Given(token) => Ok(Some(token.clone())),
            Self::File(file) => {
                let failed = |why: String| Refusal::other(format!("{}: {why}", file.display()));
                let bytes = read_bounded(file, TOKEN_BYTES).map_err(|error| failed(error.to_string()))?;
                let Some(bytes) = bytes else { return Ok(None) };
                let text = String::from_utf8(bytes).map_err(|_| failed("is not UTF-8".to_owned()))?;
                Ok(Some(text.trim().to_owned()).filter(|text| !text.is_empty()))
            }
        }
    }
}

fn fingerprint(token: &str) -> String {
    to_hex(digest(&SHA256, token.as_bytes()).as_ref())
}

/// Whether `enrolled` was made with `token`.
pub fn took(enrolled: &Enrolled, token: &str) -> bool {
    enrolled.token == fingerprint(token)
}

/// The identity this machine has, enrolled with a token that is new to it. Without one it is as it was; one
/// that is not taken changes nothing.
pub async fn enrolled(
    state: &AgentState,
    identity: &mut Identity,
    tokens: &TokenSource,
    config: &Config,
    certificates: Option<&Path>,
    facts: Facts,
    driver: &str,
) -> Result<Enrolled, Refusal> {
    let mut backoff = Backoff::default();
    let mut told: Option<String> = None;
    loop {
        let token = tokens.read()?;
        let known =
            |token: &str| identity.enrolled.as_ref().is_some_and(|enrolled| enrolled.token == fingerprint(token));
        let failure = match token.filter(|token| !known(token)) {
            None => None,
            Some(token) => match attempt(state, identity, &token, config, certificates, &facts, driver).await {
                Ok(enrolled) => return Ok(enrolled),
                Err(Attempt::Refusal(refusal)) => return Err(refusal),
                Err(Attempt::NotTaken(why)) => Some((why, None)),
                Err(Attempt::Again(why, pause)) => Some((why, Some(backoff.next(pause)))),
            },
        };
        if identity.enrolled.is_some() {
            if let Some(enrolled) = identity.enrolled.as_mut().filter(|enrolled| enrolled.driver.is_none()) {
                // Enrolled before drivers were recorded: it is the one it runs with.
                enrolled.driver = Some(driver.to_owned());
                identity.store(state).await?;
            }
            if let Some((why, _)) = failure {
                tracing::warn!(why, "this machine stays the agent it is: the enrollment token was not taken");
            }
            return identity.enrolled.clone().ok_or_else(|| Refusal::other("the identity holds no enrollment"));
        }
        match (tokens, failure) {
            (TokenSource::None, _) => {
                return Err(Refusal::other(format!(
                    "this machine is no target's agent yet. {TOKEN_VARIABLE} or {TOKEN_FILE_VARIABLE} holds the \
                     enrollment token `telo deploy targets enroll` prints."
                )));
            }
            (_, Some((why, Some(pause)))) => {
                tracing::warn!(why, "enrolling is tried again");
                sleep(pause).await;
            }
            (TokenSource::Given(_), Some((why, None))) => {
                return Err(Refusal::other(format!("the enrollment token was not taken: {why}")));
            }
            (_, failure) => {
                // Each new reason is told once, so a token the control plane does not take is never silent.
                let why = failure.map_or_else(|| "its file holds none".to_owned(), |(why, _)| why);
                if told.as_deref() != Some(why.as_str()) {
                    tracing::info!(why, "an enrollment token is waited for");
                    told = Some(why);
                }
                sleep(TOKEN_PAUSE).await;
            }
        }
    }
}

enum Attempt {
    Refusal(Refusal),
    NotTaken(String),
    Again(String, Option<std::time::Duration>),
}

impl From<Refusal> for Attempt {
    fn from(refusal: Refusal) -> Self {
        Self::Refusal(refusal)
    }
}

async fn attempt(
    state: &AgentState,
    identity: &mut Identity,
    token: &str,
    config: &Config,
    certificates: Option<&Path>,
    facts: &Facts,
    driver: &str,
) -> Result<Enrolled, Attempt> {
    let content = decode_token(token).map_err(|error| Attempt::NotTaken(error.to_string()))?;
    if content.kind != TokenKind::Enrollment {
        return Err(Attempt::NotTaken("it is no enrollment token".to_owned()));
    }
    let TokenContent { address, ca, .. } = content;
    let keys = sealing_keys(state, identity, token).await?;
    let local = config.control_plane.as_ref();
    let pinned = match &ca {
        // At its own upstream, inside this machine or cluster, there is nothing to verify.
        Some(fingerprint) if local.is_none() => {
            Some(pinned_certificate(&address, fingerprint).await.map_err(|why| Attempt::Again(why, None))?)
        }
        _ => None,
    };
    let trust = match &pinned {
        Some(pem) => Trust::Pinned(pem.clone()),
        None => Trust::Public(certificates.map(Path::to_owned)),
    };
    let failed = |error: CallError| match error.again() {
        Some(pause) => Attempt::Again(error.to_string(), pause),
        None => Attempt::NotTaken(error.to_string()),
    };
    let http = connector(local, &trust).map_err(failed)?;
    let request = EnrollRequest {
        agent: software(),
        sealing_key: keys.sealing_key(),
        facts: crate::reporting::without_gated_facts(facts),
        previous_agent_id: identity.enrolled.as_ref().map(|enrolled| enrolled.agent_id.clone()),
    };
    let answer = enroll(&http, &address, token, &request).await.map_err(failed)?;
    let sealing_key = keys.private_key().map_err(|error| Attempt::Refusal(Refusal::other(error.to_string())))?;
    let enrolled = Enrolled {
        agent_id: answer.agent_id,
        secret: answer.secret.to_string(),
        target_id: answer.target.id,
        target_name: answer.target.name,
        control_plane: address,
        certificates: pinned,
        sealing_key,
        token: fingerprint(token),
        driver: Some(driver.to_owned()),
    };
    tracing::info!(target = enrolled.target_name, agent = enrolled.agent_id, "enrolled");
    identity.enrolled = Some(enrolled.clone());
    identity.enrolling = None;
    identity.store(state).await?;
    Ok(enrolled)
}

/// The key an enrollment is asked with. It is kept first: one whose answer was lost is asked again with it,
/// and is the same agent.
async fn sealing_keys(state: &AgentState, identity: &mut Identity, token: &str) -> Result<SealingKeyPair, Refusal> {
    let failed = |error: telo_agent_protocol::SealingError| Refusal::other(error.to_string());
    let of = fingerprint(token);
    if let Some(enrolling) = identity.enrolling.as_ref().filter(|enrolling| enrolling.token == of) {
        return SealingKeyPair::from_private_key(&enrolling.sealing_key).map_err(failed);
    }
    let keys = SealingKeyPair::generate().map_err(failed)?;
    let sealing_key = keys.private_key().map_err(failed)?;
    identity.enrolling = Some(Enrolling { token: of, sealing_key });
    identity.store(state).await?;
    Ok(keys)
}
