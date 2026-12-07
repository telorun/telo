//! Random bytes from the operating system, for tokens, tickets, nonces and the
//! instance id. No Node twin — the crate runs where no runtime is.

use base64::Engine;

pub fn bytes<const N: usize>() -> std::io::Result<[u8; N]> {
    let mut out = [0u8; N];
    getrandom::getrandom(&mut out)
        .map_err(|error| std::io::Error::other(format!("the system's random source failed: {error}")))?;
    Ok(out)
}

/// 32 hex digits.
pub fn hex_id() -> std::io::Result<String> {
    Ok(bytes::<16>()?.iter().map(|byte| format!("{byte:02x}")).collect())
}

/// 256 bits, base64url without padding.
pub fn token() -> std::io::Result<String> {
    Ok(base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes::<32>()?))
}
