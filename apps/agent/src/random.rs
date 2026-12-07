//! Random text. No Node twin.

use aws_lc_rs::rand::{SecureRandom, SystemRandom};
use telorun_application_archive::to_hex;

use crate::error::Refusal;

/// `N` random bytes as lowercase hex; a machine without a random source starts nothing.
pub fn random_hex<const N: usize>() -> Result<String, Refusal> {
    let mut bytes = [0; N];
    SystemRandom::new().fill(&mut bytes).map_err(|_| Refusal::other("the system has no random source"))?;
    Ok(to_hex(&bytes))
}
