//! Values sealed at rest: `0x01 | IV | tag | ciphertext`, AES-256-GCM, bound to what they belong to. No
//! Node twin.

pub mod data_keys;
pub mod encryption_keys;
pub mod sealing_key;

use aws_lc_rs::aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM, NONCE_LEN};

use crate::error::Failure;
use crate::random::random;

const FORMAT: u8 = 0x01;
const TAG_BYTES: usize = 16;
const HEADER_BYTES: usize = 1 + NONCE_LEN + TAG_BYTES;

fn cipher(key: &[u8; 32]) -> Result<LessSafeKey, Failure> {
    UnboundKey::new(&AES_256_GCM, key).map(LessSafeKey::new).map_err(|_| Failure::internal("a key is not usable"))
}

pub fn seal(key: &[u8; 32], plaintext: &[u8], associated_data: &str) -> Result<Vec<u8>, Failure> {
    let iv = random::<NONCE_LEN>()?;
    let mut content = plaintext.to_vec();
    let tag = cipher(key)?
        .seal_in_place_separate_tag(Nonce::assume_unique_for_key(iv), Aad::from(associated_data), &mut content)
        .map_err(|_| Failure::internal("a value cannot be sealed"))?;
    let mut sealed = Vec::with_capacity(HEADER_BYTES + content.len());
    sealed.push(FORMAT);
    sealed.extend_from_slice(&iv);
    sealed.extend_from_slice(tag.as_ref());
    sealed.append(&mut content);
    Ok(sealed)
}

/// Opens what was sealed; altered, moved or under another key it does not open.
pub fn unseal(key: &[u8; 32], sealed: &[u8], associated_data: &str) -> Result<Vec<u8>, Failure> {
    let refused = || Failure::internal("a sealed value does not open with its key");
    let (header, ciphertext) = sealed.split_at_checked(HEADER_BYTES).ok_or_else(refused)?;
    let (&format, rest) = header.split_first().ok_or_else(refused)?;
    let (iv, tag) = rest.split_at(NONCE_LEN);
    let iv: [u8; NONCE_LEN] = iv.try_into().map_err(|_| refused())?;
    if format != FORMAT {
        return Err(refused());
    }
    let mut content = ciphertext.to_vec();
    let nonce = Nonce::assume_unique_for_key(iv);
    cipher(key)?
        .open_in_place_separate_tag(nonce, Aad::from(associated_data), tag, &mut content)
        .map_err(|_| refused())?;
    Ok(content)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_sealed_value_opens_only_where_it_belongs() {
        let key = [7; 32];
        let sealed = seal(&key, b"secret", "telo-control-plane/1\nvariable\nenv_1/A\nvalue").unwrap();
        assert_eq!(sealed[0], 0x01);
        assert_eq!(sealed.len(), 1 + 12 + 16 + 6);
        let opened = unseal(&key, &sealed, "telo-control-plane/1\nvariable\nenv_1/A\nvalue").unwrap();
        assert_eq!(opened, b"secret");
        assert!(unseal(&key, &sealed, "telo-control-plane/1\nvariable\nenv_2/A\nvalue").is_err());
        assert!(unseal(&[8; 32], &sealed, "telo-control-plane/1\nvariable\nenv_1/A\nvalue").is_err());
        for at in 0..sealed.len() {
            let mut altered = sealed.clone();
            altered[at] ^= 1;
            assert!(unseal(&key, &altered, "telo-control-plane/1\nvariable\nenv_1/A\nvalue").is_err());
        }
        assert!(unseal(&key, &sealed[..20], "").is_err());
    }
}
