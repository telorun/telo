//! Who this machine is: its own id, its sealing key, and the agent it became. No Node twin.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use telo_deploy_agent_protocol::SealingKeyPair;

use crate::bounds::IDENTITY_BYTES;
use crate::error::Refusal;
use crate::files::{read_bounded, write_private};
use crate::random::random_hex;

/// `identity.json`, for the agent's user alone. A key or a secret in it leaves the machine never.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Identity {
    pub format: u32,
    /// What everything this agent makes is labelled with: another agent's is told apart by it.
    pub machine: String,
    pub enrolled: Option<Enrolled>,
    /// The key an enrollment was asked with, kept before it is asked: one whose answer was lost is
    /// repeated with it.
    pub enrolling: Option<Enrolling>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Enrolled {
    pub agent_id: String,
    pub secret: String,
    pub target_id: String,
    pub target_name: String,
    /// The control plane's address, as a token spells it.
    pub control_plane: String,
    /// The certificates (PEM) it is verified by; null for the public authorities.
    pub certificates: Option<String>,
    pub sealing_key: String,
    /// SHA-256 of the enrollment token, so that one still in the environment is not asked with again.
    pub token: String,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Enrolling {
    pub token: String,
    pub sealing_key: String,
}

pub fn identity_file(state: &Path) -> PathBuf {
    state.join("identity.json")
}

impl Identity {
    /// What the state directory holds; `None` for a machine that has none yet.
    pub fn read(state: &Path) -> Result<Option<Self>, Refusal> {
        let file = identity_file(state);
        let failed = |why: String| Refusal::other(format!("{}: {why}", file.display()));
        let Some(bytes) = read_bounded(&file, IDENTITY_BYTES).map_err(|error| failed(error.to_string()))? else {
            return Ok(None);
        };
        // What a parser says of it may quote what it holds.
        let identity: Self =
            serde_json::from_slice(&bytes).map_err(|_| failed("is not this agent's identity".to_owned()))?;
        match identity.format {
            1 => Ok(Some(identity)),
            _ => Err(failed("was written by a newer agent".to_owned())),
        }
    }

    pub fn read_or_create(state: &Path) -> Result<Self, Refusal> {
        if let Some(identity) = Self::read(state)? {
            return Ok(identity);
        }
        let identity = Self { format: 1, machine: random_hex::<8>()?, enrolled: None, enrolling: None };
        identity.keep(state)?;
        Ok(identity)
    }

    pub fn keep(&self, state: &Path) -> Result<(), Refusal> {
        let file = identity_file(state);
        let failed = |why: &str| Refusal::other(format!("{} cannot be written: {why}", file.display()));
        let bytes = serde_json::to_vec_pretty(self).map_err(|_| failed("it is no JSON"))?;
        write_private(&file, &bytes).map_err(|error| failed(&error.to_string()))
    }
}

impl Enrolled {
    pub fn keys(&self) -> Result<SealingKeyPair, Refusal> {
        SealingKeyPair::from_private_key(&self.sealing_key)
            .map_err(|error| Refusal::other(format!("the identity's sealing key cannot be used: {error}")))
    }
}
