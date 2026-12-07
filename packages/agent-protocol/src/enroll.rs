//! How a machine becomes a target's agent. No Node twin.

use crate::common::{base64url_key, features, id};
use crate::facts::Facts;
use crate::secret_text::{secret, SecretText};
use crate::shape::{integer, nullable, objects, of, text, word, words, MAX_SAFE_INTEGER};

words! {
    pub enum KeyType {
        Okp = "OKP",
    }

    pub enum KeyCurve {
        X25519 = "X25519",
    }
}

objects! {
    /// The public half of the key application inputs are sealed to (RFC 8037).
    pub struct SealingKey {
        kty: KeyType = "kty", word();
        crv: KeyCurve = "crv", word();
        /// The raw 32-byte key, unpadded base64url.
        x: String = "x", base64url_key();
    }

    pub struct AgentSoftware {
        version: String = "version", text(1, 128);
        generation: u64 = "generation", integer(1, MAX_SAFE_INTEGER);
        /// What it reads in an answer beyond the generation.
        features: Vec<String> = "features", features();
    }

    /// `POST /agent/v1/enroll`, with the enrollment token as `Bearer`.
    pub struct EnrollRequest {
        agent: AgentSoftware = "agent", of();
        sealing_key: SealingKey = "sealingKey", of();
        facts: Facts = "facts", of();
        /// The identity this machine had before, so its records stay one target's; null for a machine
        /// without one.
        previous_agent_id: Option<String> = "previousAgentId", nullable(id());
    }

    pub struct EnrolledTarget {
        id: String = "id", id();
        name: String = "name", text(1, 128);
    }

    pub struct Generations {
        highest: u64 = "highest", integer(1, MAX_SAFE_INTEGER);
        lowest: u64 = "lowest", integer(1, MAX_SAFE_INTEGER);
    }

    pub struct EnrollResponse {
        agent_id: String = "agentId", id();
        /// 32 random bytes, unpadded base64url; shown this once.
        secret: SecretText = "secret", secret(base64url_key());
        target: EnrolledTarget = "target", of();
        /// The control plane's address, as a token spells it.
        control_plane: String = "controlPlane", text(1, 2048);
        generations: Generations = "generations", of();
        features: Vec<String> = "features", features();
    }
}
