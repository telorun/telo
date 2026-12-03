//! Random bytes and the ids made of them. No Node twin.

use aws_lc_rs::rand::{SecureRandom, SystemRandom};
use telorun_deploy_protocol::{id_body, id_from, IdKind};

use crate::error::Failure;

/// The system's random source; a machine without one makes no secret.
pub fn random<const N: usize>() -> Result<[u8; N], Failure> {
    let mut bytes = [0; N];
    SystemRandom::new().fill(&mut bytes).map_err(|_| Failure::internal("the system has no random source"))?;
    Ok(bytes)
}

pub fn new_id(kind: IdKind) -> Result<String, Failure> {
    Ok(id_from(kind, &random()?))
}

/// An id of this program's own kinds, which no request names.
pub fn new_own_id(prefix: &str) -> Result<String, Failure> {
    Ok(format!("{prefix}_{}", id_body(&random()?)))
}

pub fn random_hex() -> Result<String, Failure> {
    Ok(hex(&random::<8>()?))
}

pub fn hex(bytes: &[u8]) -> String {
    telorun_application_archive::to_hex(bytes)
}
