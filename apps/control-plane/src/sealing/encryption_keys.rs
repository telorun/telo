//! The keys data keys are wrapped with, and where they come from. No Node twin.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use aws_lc_rs::digest::{Context, SHA256};
use telorun_deploy_protocol::decode_base64url;
use telorun_secret_seed::read_or_create_secret_seed_file;

use crate::error::{ConfigError, StartRefusal};
use crate::random::hex;
use crate::store::private_directory;

#[derive(Clone)]
pub struct EncryptionKey {
    /// The first 16 hex characters of SHA-256 over `telo-encryption-key\n` and the key.
    pub id: String,
    pub(super) bytes: [u8; 32],
}

/// One key or several, newest first: the first wraps, and any of them unwraps.
#[derive(Clone)]
pub struct EncryptionKeys(Vec<EncryptionKey>);

impl EncryptionKeys {
    /// Keys as a variable or a file holds them: 32 bytes of unpadded base64url each, by whitespace.
    pub fn read(text: &str, source: &str) -> Result<Self, ConfigError> {
        let mut keys = Vec::new();
        for word in text.split_whitespace() {
            let bytes: Option<[u8; 32]> = decode_base64url(word).and_then(|bytes| bytes.try_into().ok());
            let Some(bytes) = bytes else {
                return Err(ConfigError(format!(
                    "{source} must hold one encryption key or several, newest first, separated by whitespace, each 32 \
                     bytes of unpadded base64url"
                )));
            };
            keys.push(EncryptionKey { id: key_id(&bytes), bytes });
        }
        if keys.is_empty() {
            return Err(ConfigError(format!("{source} holds no encryption key")));
        }
        Ok(Self(keys))
    }

    pub fn first(&self) -> &EncryptionKey {
        &self.0[0]
    }

    pub fn by_id(&self, id: &str) -> Option<&EncryptionKey> {
        self.0.iter().find(|key| key.id == id)
    }

    pub fn ids(&self) -> String {
        self.0.iter().map(|key| key.id.as_str()).collect::<Vec<_>>().join(", ")
    }
}

fn key_id(bytes: &[u8; 32]) -> String {
    let mut context = Context::new(&SHA256);
    context.update(b"telo-encryption-key\n");
    context.update(bytes);
    hex(&context.finish().as_ref()[..8])
}

pub struct EncryptionKeySettings {
    pub state_dir: PathBuf,
    pub key: Option<String>,
    pub key_file: Option<PathBuf>,
    pub postgres: bool,
}

/// The file a generated key is kept in.
pub fn generated_key_file(state_dir: &Path) -> PathBuf {
    state_dir.join("secrets").join("encryption-key")
}

/// The keys that were given; `None` where a SQLite store keeps a generated one.
pub fn given_keys(settings: &EncryptionKeySettings) -> Result<Option<EncryptionKeys>, StartRefusal> {
    if let Some(text) = &settings.key {
        return Ok(Some(EncryptionKeys::read(text, "TELO_CONTROL_PLANE_ENCRYPTION_KEY")?));
    }
    if let Some(file) = &settings.key_file {
        let text = fs::read_to_string(file)
            .map_err(|error| StartRefusal::other(format!("{} cannot be read: {error}", file.display())))?;
        return Ok(Some(EncryptionKeys::read(&text, &file.display().to_string())?));
    }
    if settings.postgres {
        let file = generated_key_file(&settings.state_dir);
        return Err(StartRefusal::new(
            "encryption_key_required",
            format!(
                "a control plane on PostgreSQL needs its encryption key: set TELO_CONTROL_PLANE_ENCRYPTION_KEY or \
                 TELO_CONTROL_PLANE_ENCRYPTION_KEY_FILE, the same on every replica. A store moved from SQLite keeps \
                 the key of {}.",
                file.display()
            ),
        ));
    }
    Ok(None)
}

/// The generated key, made where the store holds nothing sealed yet.
pub fn generated_keys(state_dir: &Path, store_is_sealed: bool) -> Result<EncryptionKeys, StartRefusal> {
    let file = generated_key_file(state_dir);
    let shown = file.display();
    match fs::read_to_string(&file) {
        Ok(text) => return Ok(EncryptionKeys::read(&text, &shown.to_string())?),
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(StartRefusal::other(format!("{shown} cannot be read: {error}"))),
    }
    if store_is_sealed {
        return Err(StartRefusal::new(
            "encryption_key_required",
            format!(
                "the store is encrypted and {shown} is gone. Put it back from a backup, or set \
                 TELO_CONTROL_PLANE_ENCRYPTION_KEY."
            ),
        ));
    }
    private_directory(file.parent().unwrap_or(state_dir))
        .map_err(|error| StartRefusal::other(format!("{shown} cannot be made: {error}")))?;
    read_or_create_secret_seed_file(&file)
        .map_err(|error| StartRefusal::other(format!("{shown} cannot be made: {error}")))?;
    let text =
        fs::read_to_string(&file).map_err(|error| StartRefusal::other(format!("{shown} cannot be read: {error}")))?;
    Ok(EncryptionKeys::read(&text, &shown.to_string())?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_key_is_named_by_its_digest() {
        let keys = EncryptionKeys::read("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA\n", "the test").unwrap();
        // SHA-256 of "telo-encryption-key\n" and 32 zero bytes, by another implementation.
        assert_eq!(keys.first().id, "53f40acc04c37121");
    }

    #[test]
    fn only_whole_keys_read() {
        for text in
            ["", "short", "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=", "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAB"]
        {
            assert!(EncryptionKeys::read(text, "the test").is_err(), "{text}");
        }
    }
}
