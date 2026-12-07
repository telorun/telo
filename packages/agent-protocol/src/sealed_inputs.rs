//! Application inputs, sealed to a target's agent, and back to the control plane for a report. No Node twin.

use std::collections::BTreeMap;
use std::fmt;

use aws_lc_rs::agreement::PrivateKey;
use aws_lc_rs::encoding::{AsBigEndian, Curve25519SeedBin};
use telorun_deploy_protocol::{decode_base64url, encode_base64url};

use crate::bounds::{SEALED_VALUE_CHARACTERS, VARIABLES};
use crate::common::environment_name;
use crate::desired::SealedInputs;
use crate::enroll::{KeyCurve, KeyType, SealingKey};
use crate::hpke::{check_public_key, generate, open, private_key, public_key, seal, SealingError, KEY_BYTES};
use crate::secret_text::{secret, SecretText};
use crate::shape::{map, objects, of, read, text, Boolean, Mode};

/// Whose values an envelope holds. Another place's envelope does not open here.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SealedFor<'a> {
    pub target_id: &'a str,
    pub environment_id: &'a str,
    pub deployment_id: &'a str,
}

impl SealedFor<'_> {
    fn associated_data(&self) -> Vec<u8> {
        let Self { target_id, environment_id, deployment_id } = self;
        format!("telo-deploy-agent/1\n{target_id}\n{environment_id}\n{deployment_id}").into_bytes()
    }
}

/// Whose held values an envelope to the control plane holds: what an agent reports of a deployment.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HeldFor<'a> {
    pub target_id: &'a str,
    pub environment_id: &'a str,
    pub deployment_id: &'a str,
}

impl HeldFor<'_> {
    fn associated_data(&self) -> Vec<u8> {
        let Self { target_id, environment_id, deployment_id } = self;
        format!("telo-deploy-agent/1\nheld\n{target_id}\n{environment_id}\n{deployment_id}").into_bytes()
    }
}

/// Whose session values an envelope holds: one run's environment, or the session agent's secrets and token.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SessionSealedFor<'a> {
    pub target_id: &'a str,
    pub session_id: &'a str,
    what: SessionSealed<'a>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SessionSealed<'a> {
    Run(&'a str),
    Agent,
}

impl<'a> SessionSealedFor<'a> {
    /// A run's environment, by its id.
    pub fn run(target_id: &'a str, session_id: &'a str, run_id: &'a str) -> Self {
        Self { target_id, session_id, what: SessionSealed::Run(run_id) }
    }

    /// The session agent's secrets and token.
    pub fn agent(target_id: &'a str, session_id: &'a str) -> Self {
        Self { target_id, session_id, what: SessionSealed::Agent }
    }

    fn associated_data(&self) -> Vec<u8> {
        let Self { target_id, session_id, what } = self;
        let what = match what {
            SessionSealed::Run(run_id) => format!("run\n{run_id}"),
            SessionSealed::Agent => "agent".to_owned(),
        };
        format!("telo-deploy-agent/1\nsession\n{target_id}\n{session_id}\n{what}").into_bytes()
    }
}

objects! {
    pub struct Input {
        value: SecretText = "value", secret(text(0, SEALED_VALUE_CHARACTERS));
        /// Kept out of what the machine sends of its output.
        secret: bool = "secret", Boolean;
    }

    /// The values of a deployment's variables whose source is `sealed`, by name.
    pub struct Inputs {
        values: BTreeMap<String, Input> = "values", map(VARIABLES, environment_name(), of());
    }
}

/// An agent's key pair, made before it enrolls.
pub struct SealingKeyPair {
    key: PrivateKey,
    public: [u8; KEY_BYTES],
}

impl fmt::Debug for SealingKeyPair {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("SealingKeyPair").field("public", &encode_base64url(&self.public)).finish_non_exhaustive()
    }
}

impl SealingKeyPair {
    pub fn generate() -> Result<Self, SealingError> {
        Self::of(generate()?)
    }

    /// The pair of a private key, unpadded base64url, which never leaves the machine.
    pub fn from_private_key(encoded: &str) -> Result<Self, SealingError> {
        Self::of(private_key(&bytes(encoded, "the private key is not unpadded base64url")?)?)
    }

    fn of(key: PrivateKey) -> Result<Self, SealingError> {
        let public = public_key(&key)?;
        Ok(Self { key, public })
    }

    /// For the machine's own identity file.
    pub fn private_key(&self) -> Result<String, SealingError> {
        let raw: Curve25519SeedBin = self.key.as_be_bytes().map_err(|_| SealingError("the key cannot be written"))?;
        Ok(encode_base64url(raw.as_ref()))
    }

    pub fn sealing_key(&self) -> SealingKey {
        SealingKey { kty: KeyType::Okp, crv: KeyCurve::X25519, x: encode_base64url(&self.public) }
    }

    pub fn open_inputs(&self, sealed_for: &SealedFor<'_>, envelope: &SealedInputs) -> Result<Inputs, SealingError> {
        self.opened(&sealed_for.associated_data(), envelope)
    }

    /// A session's values, sealed to this key, the agent's.
    pub fn open_session_inputs(
        &self,
        sealed_for: &SessionSealedFor<'_>,
        envelope: &SealedInputs,
    ) -> Result<Inputs, SealingError> {
        self.opened(&sealed_for.associated_data(), envelope)
    }

    /// What an agent held, sealed to this key, the control plane's.
    pub fn open_held_inputs(&self, held_for: &HeldFor<'_>, envelope: &SealedInputs) -> Result<Inputs, SealingError> {
        self.opened(&held_for.associated_data(), envelope)
    }

    fn opened(&self, associated_data: &[u8], envelope: &SealedInputs) -> Result<Inputs, SealingError> {
        let enc = bytes(&envelope.enc, "the envelope's enc is not unpadded base64url")?;
        let ciphertext = bytes(&envelope.ciphertext, "the envelope's ciphertext is not unpadded base64url")?;
        let plaintext = open(&self.key, associated_data, &enc, ciphertext)?;
        // What a parser says of it may quote a value.
        read(&plaintext, Mode::Open, "the inputs")
            .map_err(|_| SealingError("what the envelope holds is no inputs document"))
    }
}

/// Refuses a key nothing may be sealed to. A control plane asks at enrollment.
pub fn check_sealing_key(key: &SealingKey) -> Result<(), SealingError> {
    check_public_key(&bytes(&key.x, "the sealing key is not unpadded base64url")?)
}

pub fn seal_inputs(
    key: &SealingKey,
    sealed_for: &SealedFor<'_>,
    inputs: &Inputs,
) -> Result<SealedInputs, SealingError> {
    sealed(key, &sealed_for.associated_data(), inputs)
}

/// A session's values (a run's environment, the session agent's secrets and token), sealed to an agent's key.
pub fn seal_session_inputs(
    key: &SealingKey,
    sealed_for: &SessionSealedFor<'_>,
    inputs: &Inputs,
) -> Result<SealedInputs, SealingError> {
    sealed(key, &sealed_for.associated_data(), inputs)
}

/// What an agent holds of a deployment, sealed to the control plane's key for its report.
pub fn seal_held_inputs(
    key: &SealingKey,
    held_for: &HeldFor<'_>,
    inputs: &Inputs,
) -> Result<SealedInputs, SealingError> {
    sealed(key, &held_for.associated_data(), inputs)
}

fn sealed(key: &SealingKey, associated_data: &[u8], inputs: &Inputs) -> Result<SealedInputs, SealingError> {
    let recipient = bytes(&key.x, "the sealing key is not unpadded base64url")?;
    let plaintext = serde_json::to_vec(inputs).map_err(|_| SealingError("the inputs cannot be written"))?;
    // An agent would refuse them where nobody sees why.
    read::<Inputs>(&plaintext, Mode::Closed, "the inputs")
        .map_err(|_| SealingError("an input's name or value is out of its bounds"))?;
    let (enc, ciphertext) = seal(&recipient, associated_data, plaintext)?;
    Ok(SealedInputs { enc: encode_base64url(&enc), ciphertext: encode_base64url(&ciphertext) })
}

fn bytes(encoded: &str, refusal: &'static str) -> Result<Vec<u8>, SealingError> {
    decode_base64url(encoded).ok_or(SealingError(refusal))
}
