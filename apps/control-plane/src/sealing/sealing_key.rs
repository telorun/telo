//! The control plane's own sealing key, which agents seal the inputs they hold to when they report a
//! deployment the store does not know. No Node twin.

use telo_deploy_agent_protocol::{KeyCurve, KeyType, SealingKey, SealingKeyPair};

use super::data_keys::{DataKeys, SealedField};
use crate::error::{Failure, StartRefusal};
use crate::store::{Store, Tx};
use crate::{in_read, in_write, values};

fn private_key_field() -> SealedField {
    SealedField { of: "sealing_key", id: "1".to_owned(), field: "private_key" }
}

fn unusable(error: impl std::fmt::Display) -> Failure {
    Failure::internal(format!("the control plane's sealing key cannot be used: {error}"))
}

/// Makes the key where the store holds none. Of several that start at once, one makes it and all read it.
pub async fn ensure_sealing_key(store: &Store, keys: &DataKeys) -> Result<(), StartRefusal> {
    let held = in_read!(store, tx => tx.exists("SELECT 1 AS found FROM sealing_key", values![]).await)?;
    if held {
        return Ok(());
    }
    let pair = SealingKeyPair::generate().map_err(unusable)?;
    let private = pair.private_key().map_err(unusable)?;
    let public = pair.sealing_key().x;
    in_write!(store, tx => {
        let sealed = keys.system(&tx).await?.seal(&private, &private_key_field())?;
        let sql = "INSERT INTO sealing_key (id, public_key, sealed_private_key, created_at) VALUES (1, ?, ?, ?) \
                   ON CONFLICT (id) DO NOTHING";
        tx.run(sql, values![&public, &sealed, tx.now]).await?;
        Ok(())
    })?;
    Ok(())
}

/// What every desired state names.
pub async fn sealing_key(tx: &Tx<'_>) -> Result<SealingKey, Failure> {
    let row = tx.get("SELECT public_key FROM sealing_key WHERE id = 1", values![]).await?;
    let x = row.ok_or_else(|| Failure::internal("the store holds no sealing key"))?.take("public_key")?;
    Ok(SealingKey { kty: KeyType::Okp, crv: KeyCurve::X25519, x })
}

/// The pair, to open what an agent sealed to it.
pub async fn sealing_key_pair(tx: &Tx<'_>, keys: &DataKeys) -> Result<SealingKeyPair, Failure> {
    let row = tx.get("SELECT sealed_private_key FROM sealing_key WHERE id = 1", values![]).await?;
    let sealed: Vec<u8> =
        row.ok_or_else(|| Failure::internal("the store holds no sealing key"))?.take("sealed_private_key")?;
    let private = keys.system(tx).await?.unseal(&sealed, &private_key_field())?;
    SealingKeyPair::from_private_key(&private).map_err(unusable)
}
