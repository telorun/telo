use sha2::{Digest, Sha256};

/// An incremental SHA-256. A host with one of its own (a hardware or FIPS provider) implements this
/// and names it as the type parameter; [`Sha2Sha256`] is the default.
pub trait Sha256Hasher: Sized {
    fn new() -> Self;
    fn update(&mut self, data: &[u8]);
    fn finish(self) -> [u8; 32];
}

#[derive(Debug, Clone)]
pub struct Sha2Sha256(Sha256);

impl Sha256Hasher for Sha2Sha256 {
    fn new() -> Self {
        Self(Sha256::new())
    }

    fn update(&mut self, data: &[u8]) {
        Digest::update(&mut self.0, data);
    }

    fn finish(self) -> [u8; 32] {
        self.0.finalize().into()
    }
}

pub fn to_hex(bytes: &[u8]) -> String {
    const DIGITS: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push(char::from(DIGITS[usize::from(byte >> 4)]));
        out.push(char::from(DIGITS[usize::from(byte & 0xf)]));
    }
    out
}

pub(crate) fn sha256<H: Sha256Hasher>(data: &[u8]) -> [u8; 32] {
    let mut hasher = H::new();
    hasher.update(data);
    hasher.finish()
}
