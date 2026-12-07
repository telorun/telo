//! Passwords: PBKDF2-HMAC-SHA256 with a salt of their own, the derived value sealed under the control plane's own
//! key, a few hashed at once off the request's thread, and a growing wait after failures, per account. No Node
//! twin.

use std::num::NonZeroU32;
use std::sync::Arc;

use aws_lc_rs::pbkdf2::{self, PBKDF2_HMAC_SHA256};
use tokio::sync::Semaphore;

use crate::bounds::{FAILURES_FREE, FAILURE_WAIT_MOST, PASSWORD_BYTES, PASSWORD_CHARACTERS_LEAST, SECOND};
use crate::error::Failure;
use crate::protocol::refusal::Refusal;
use crate::random::random;
use crate::sealing::data_keys::SealedField;

const DERIVED_BYTES: usize = 32;
pub const SALT_BYTES: usize = 16;

/// What sealed an account's derived password.
pub fn password_field(account_id: &str) -> SealedField {
    SealedField { of: "account", id: account_id.to_owned(), field: "password" }
}

pub fn new_salt() -> Result<Vec<u8>, Failure> {
    Ok(random::<SALT_BYTES>()?.to_vec())
}

/// Why a new password is refused; `None` for one that will do.
pub fn refused_password(password: &str) -> Option<String> {
    if password.chars().count() < PASSWORD_CHARACTERS_LEAST {
        return Some(format!("A password has at least {PASSWORD_CHARACTERS_LEAST} characters."));
    }
    if password.len() > PASSWORD_BYTES {
        return Some(format!("A password has at most {PASSWORD_BYTES} bytes."));
    }
    None
}

fn iterations_of(iterations: u32) -> Result<NonZeroU32, Failure> {
    NonZeroU32::new(iterations).ok_or_else(|| Failure::internal("a password's iterations are none"))
}

/// The derived value of `password`, made off the request's thread; `overloaded` when as many as may are under way.
pub async fn derive(hashes: &Arc<Semaphore>, password: &str, salt: &[u8], iterations: u32) -> Result<Vec<u8>, Failure> {
    let iterations = iterations_of(iterations)?;
    let permit = Arc::clone(hashes).try_acquire_owned().map_err(|_| Refusal::busy())?;
    let (password, salt) = (password.as_bytes().to_vec(), salt.to_vec());
    let derived = tokio::task::spawn_blocking(move || {
        let mut out = vec![0; DERIVED_BYTES];
        pbkdf2::derive(PBKDF2_HMAC_SHA256, iterations, &salt, &password, &mut out);
        drop(permit);
        out
    });
    derived.await.map_err(|_| Failure::internal("a password could not be hashed"))
}

/// Whether `password` derives to `derived`, compared in constant time; as `derive` is bounded.
pub async fn verify(
    hashes: &Arc<Semaphore>,
    password: &str,
    salt: &[u8],
    iterations: u32,
    derived: Vec<u8>,
) -> Result<bool, Failure> {
    let iterations = iterations_of(iterations)?;
    let permit = Arc::clone(hashes).try_acquire_owned().map_err(|_| Refusal::busy())?;
    let (password, salt) = (password.as_bytes().to_vec(), salt.to_vec());
    let held = tokio::task::spawn_blocking(move || {
        let held = pbkdf2::verify(PBKDF2_HMAC_SHA256, iterations, &salt, &password, &derived).is_ok();
        drop(permit);
        held
    });
    held.await.map_err(|_| Failure::internal("a password could not be hashed"))
}

/// Until when an account waits after its `failures`th failure in a row.
pub fn wait_after(failures: i64, now: i64) -> Option<i64> {
    let over = failures - FAILURES_FREE;
    if over <= 0 {
        return None;
    }
    let wait = SECOND.saturating_mul(1 << over.min(20)).min(FAILURE_WAIT_MOST);
    Some(now + wait)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bounds::MINUTE;

    #[tokio::test]
    async fn a_password_verifies_by_its_salt_and_iterations_and_hashing_is_bounded() {
        let hashes = Arc::new(Semaphore::new(1));
        let salt = new_salt().unwrap();
        // codeql[rust/hard-coded-cryptographic-value] a test's password.
        let password = "correct horse battery";
        // codeql[rust/hard-coded-cryptographic-value] a test's wrong password.
        let wrong = "correct horse batterY";
        let derived = derive(&hashes, password, &salt, 1000).await.unwrap();
        assert!(verify(&hashes, password, &salt, 1000, derived.clone()).await.unwrap());
        assert!(!verify(&hashes, wrong, &salt, 1000, derived.clone()).await.unwrap());
        assert!(!verify(&hashes, password, &salt, 1001, derived.clone()).await.unwrap());
        let _held = Arc::clone(&hashes).try_acquire_owned().unwrap();
        let busy = derive(&hashes, password, &salt, 1000).await.unwrap_err();
        assert!(matches!(busy, Failure::Refused(refusal) if refusal.code() == "overloaded"));
    }

    #[test]
    fn failures_wait_longer_each_time_up_to_the_most() {
        assert_eq!(wait_after(FAILURES_FREE, 0), None);
        assert_eq!(wait_after(FAILURES_FREE + 1, 0), Some(2 * SECOND));
        assert_eq!(wait_after(FAILURES_FREE + 2, 0), Some(4 * SECOND));
        assert_eq!(wait_after(FAILURES_FREE + 40, 0), Some(15 * MINUTE));
        // codeql[rust/hard-coded-cryptographic-value] a test of the length rule.
        assert!(refused_password("short").is_some());
        // codeql[rust/hard-coded-cryptographic-value] a test of the length rule.
        assert!(refused_password("long enough password").is_none());
    }
}
