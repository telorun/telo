//! What replicas agree on and no table of its own holds. No Node twin.

use serde::de::DeserializeOwned;
use serde::Serialize;

use super::Tx;
use crate::error::Failure;
use crate::values;

pub async fn read<T: DeserializeOwned>(tx: &Tx<'_>, name: &str) -> Result<Option<T>, Failure> {
    let row = tx.get("SELECT value_json FROM host_state WHERE name = ?", values![name]).await?;
    let Some(mut row) = row else { return Ok(None) };
    Ok(Some(serde_json::from_str(&row.take::<String>("value_json")?)?))
}

pub async fn write(tx: &Tx<'_>, name: &str, value: &impl Serialize) -> Result<(), Failure> {
    let sql = "INSERT INTO host_state (name, value_json) VALUES (?, ?) \
               ON CONFLICT (name) DO UPDATE SET value_json = excluded.value_json";
    tx.run(sql, values![name, serde_json::to_string(value)?]).await?;
    Ok(())
}
