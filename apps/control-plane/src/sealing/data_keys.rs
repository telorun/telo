//! A key for each environment, and one for the control plane's own secrets, wrapped in the store. No Node
//! twin.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};

use aws_lc_rs::hkdf::{Salt, HKDF_SHA256};
use aws_lc_rs::hmac;
use telorun_deploy_protocol::encode_base64url;

use super::encryption_keys::{EncryptionKey, EncryptionKeys};
use super::{seal, unseal};
use crate::bounds::DATA_KEYS;
use crate::error::{Failure, StartRefusal};
use crate::random::{hex, random};
use crate::store::records::{by_id, insert, select, select_one};
use crate::store::{Store, Tx};
use crate::{in_read, in_write, record, values};

/// What a sealed value belongs to: it opens nowhere else.
#[derive(Debug, Clone)]
pub struct SealedField {
    pub of: &'static str,
    pub id: String,
    pub field: &'static str,
}

impl SealedField {
    fn associated_data(&self) -> String {
        format!("telo-control-plane/1\n{}\n{}\n{}", self.of, self.id, self.field)
    }
}

fn key_data(data_key: &str, encryption_key: &str) -> String {
    format!("telo-control-plane/1\nkey\n{data_key}\n{encryption_key}")
}

/// The key of one environment's values, or of the control plane's own secrets.
pub struct DataKey {
    pub id: String,
    bytes: [u8; 32],
    fingerprints: hmac::Key,
}

impl DataKey {
    fn new(id: String, bytes: [u8; 32]) -> Result<Self, Failure> {
        let mut derived = [0; 32];
        let salt = Salt::new(HKDF_SHA256, &[]);
        salt.extract(&bytes)
            .expand(&[b"telo-control-plane/1\nfingerprint"], HKDF_SHA256)
            .and_then(|okm| okm.fill(&mut derived))
            .map_err(|_| Failure::internal("a key cannot be derived"))?;
        Ok(Self { id, bytes, fingerprints: hmac::Key::new(hmac::HMAC_SHA256, &derived) })
    }

    pub fn seal(&self, text: &str, field: &SealedField) -> Result<Vec<u8>, Failure> {
        seal(&self.bytes, text.as_bytes(), &field.associated_data())
    }

    pub fn unseal(&self, sealed: &[u8], field: &SealedField) -> Result<String, Failure> {
        let text = unseal(&self.bytes, sealed, &field.associated_data())?;
        String::from_utf8(text).map_err(|_| Failure::internal("a sealed value is not text"))
    }

    /// Equal exactly for equal parts, and says nothing of one to whoever has no key.
    pub fn fingerprint(&self, parts: &[&str]) -> String {
        let mut context = hmac::Context::with_key(&self.fingerprints);
        for part in parts {
            context.update(&(part.len() as u64).to_be_bytes());
            context.update(part.as_bytes());
        }
        encode_base64url(context.sign().as_ref())
    }
}

record! {
    /// A data key as the store holds it.
    pub struct DataKeyRow of "data_keys" {
        id: String,
        kind: String,
        encryption_key_id: String,
        wrapped: Vec<u8>,
        created_at: i64,
    }
}

const ENVIRONMENT: &str = "environment";
const SYSTEM: &str = "system";

pub struct DataKeys {
    encryption: EncryptionKeys,
    /// Unwrapped keys never change, so a replica keeps some.
    unwrapped: Mutex<HashMap<String, Arc<DataKey>>>,
}

impl DataKeys {
    pub fn new(encryption: EncryptionKeys) -> Self {
        Self { encryption, unwrapped: Mutex::default() }
    }

    /// A new environment's key.
    pub async fn create(&self, tx: &Tx<'_>) -> Result<Arc<DataKey>, Failure> {
        self.make(tx, ENVIRONMENT).await
    }

    async fn make(&self, tx: &Tx<'_>, kind: &str) -> Result<Arc<DataKey>, Failure> {
        let id = format!("key_{}", hex(&random::<16>()?));
        let bytes = random()?;
        let first = self.encryption.first();
        let row = DataKeyRow {
            wrapped: wrap(first, &id, &bytes)?,
            id,
            kind: kind.to_owned(),
            encryption_key_id: first.id.clone(),
            created_at: tx.now,
        };
        insert(tx, &row, "").await?;
        // Not kept: the transaction may not commit.
        Ok(Arc::new(DataKey::new(row.id, bytes)?))
    }

    pub async fn open(&self, tx: &Tx<'_>, id: &str) -> Result<Arc<DataKey>, Failure> {
        if let Some(key) = self.kept().get(id) {
            return Ok(Arc::clone(key));
        }
        let row = by_id::<DataKeyRow>(tx, id).await?;
        self.unwrap(row.ok_or_else(|| Failure::internal(format!("there is no data key {id}")))?)
    }

    /// The key of the control plane's own secrets.
    pub async fn system(&self, tx: &Tx<'_>) -> Result<Arc<DataKey>, Failure> {
        match select_one::<DataKeyRow>(tx, "WHERE kind = ?", values![SYSTEM]).await? {
            Some(row) => self.unwrap(row),
            None => self.make(tx, SYSTEM).await,
        }
    }

    /// At start: refuses a store under a key this one does not have, and rewraps with the first key what
    /// another wraps. Answers how many.
    pub async fn prepare(&self, store: &Store) -> Result<u64, StartRefusal> {
        keys_known(store, &self.encryption).await?;
        let first = self.encryption.first();
        let stale = in_read!(store, tx => {
            select::<DataKeyRow>(&tx, "WHERE encryption_key_id <> ?", values![&first.id]).await
        })?;
        let mut rewrapped = 0;
        for row in stale {
            let wrapped = wrap(first, &row.id, &self.plain(&row)?)?;
            rewrapped += in_write!(store, tx => {
                let values = values![&first.id, &wrapped, &row.id, &row.encryption_key_id];
                let sql = "UPDATE data_keys SET encryption_key_id = ?, wrapped = ? WHERE id = ? AND encryption_key_id = ?";
                tx.run(sql, values).await
            })?;
        }
        // Made here, so that a store is held to its encryption key from its first start on.
        in_write!(store, tx => self.system(&tx).await)?;
        Ok(rewrapped)
    }

    fn kept(&self) -> std::sync::MutexGuard<'_, HashMap<String, Arc<DataKey>>> {
        self.unwrapped.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn plain(&self, row: &DataKeyRow) -> Result<[u8; 32], Failure> {
        let key = self.encryption.by_id(&row.encryption_key_id).ok_or_else(|| {
            Failure::internal(format!("a data key is wrapped by the unknown encryption key {}", row.encryption_key_id))
        })?;
        let bytes = unseal(&key.bytes, &row.wrapped, &key_data(&row.id, &key.id))?;
        bytes.try_into().map_err(|_| Failure::internal("a data key is not 32 bytes"))
    }

    fn unwrap(&self, row: DataKeyRow) -> Result<Arc<DataKey>, Failure> {
        let bytes = self.plain(&row)?;
        let key = Arc::new(DataKey::new(row.id, bytes)?);
        let mut kept = self.kept();
        if kept.len() >= DATA_KEYS {
            kept.clear();
        }
        kept.insert(key.id.clone(), Arc::clone(&key));
        Ok(key)
    }
}

fn wrap(key: &EncryptionKey, id: &str, bytes: &[u8; 32]) -> Result<Vec<u8>, Failure> {
    seal(&key.bytes, bytes, &key_data(id, &key.id))
}

/// Whether a store holds anything sealed.
pub async fn is_sealed(store: &Store) -> Result<bool, Failure> {
    in_read!(store, tx => tx.exists("SELECT 1 AS found FROM data_keys LIMIT 1", values![]).await)
}

/// Refuses a store some of whose data keys none of `keys` wraps.
pub async fn keys_known(store: &Store, keys: &EncryptionKeys) -> Result<(), StartRefusal> {
    let used = in_read!(store, tx => {
        tx.all("SELECT DISTINCT encryption_key_id FROM data_keys", values![]).await
    })?;
    for mut row in used {
        let id: String = row.take("encryption_key_id")?;
        if keys.by_id(&id).is_none() {
            return Err(StartRefusal::new(
                "encryption_key_mismatch",
                format!(
                    "the store is encrypted under the key {id}, and the keys given are {}. Set the key it was \
                     encrypted under, after a newer one when rotating.",
                    keys.ids()
                ),
            ));
        }
    }
    Ok(())
}
