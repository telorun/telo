//! Work claimed by one holder at a time, across every replica. No Node twin.

use super::{Store, Tx};
use crate::error::Failure;
use crate::{in_write, values};

#[derive(Debug, Clone)]
pub struct Lease {
    pub name: String,
    /// Grows with every claim of the name, and is never given twice.
    pub fencing_token: i64,
}

/// Claims `name` for `life` milliseconds unless another holder has it. Claiming what one holds is a new
/// claim.
pub async fn claim(store: &Store, name: &str, holder: &str, life: i64) -> Result<Option<Lease>, Failure> {
    in_write!(store, tx => {
        let held = tx.get("SELECT holder, fencing_token, expires_at FROM leases WHERE name = ?", values![name]).await?;
        let mut token = 0_i64;
        if let Some(mut row) = held {
            let of: Option<String> = row.take("holder")?;
            let expires_at: i64 = row.take("expires_at")?;
            token = row.take("fencing_token")?;
            if of.is_some_and(|of| of != holder) && expires_at > tx.now {
                return Ok(None);
            }
        }
        token += 1;
        tx.run(
            "INSERT INTO leases (name, holder, fencing_token, expires_at) VALUES (?, ?, ?, ?) ON CONFLICT (name) DO UPDATE \
             SET holder = excluded.holder, fencing_token = excluded.fencing_token, expires_at = excluded.expires_at",
            values![name, holder, token, tx.now + life],
        )
        .await?;
        Ok(Some(Lease { name: name.to_owned(), fencing_token: token }))
    })
}

/// Keeps a lease for another `life` milliseconds.
pub async fn renew(store: &Store, lease: &Lease, life: i64) -> Result<(), Failure> {
    in_write!(store, tx => {
        guard(&tx, lease).await?;
        let values = values![tx.now + life, &lease.name];
        tx.run("UPDATE leases SET expires_at = ? WHERE name = ?", values).await?;
        Ok(())
    })
}

/// Lets the next holder in at once. The row stays, so its token keeps growing.
pub async fn release(store: &Store, lease: &Lease) -> Result<(), Failure> {
    in_write!(store, tx => {
        let values = values![&lease.name, lease.fencing_token];
        tx.run("UPDATE leases SET holder = NULL, expires_at = 0 WHERE name = ? AND fencing_token = ?", values).await?;
        Ok(())
    })
}

/// Holds the rest of the transaction to the lease: a claim made since, or one that ran out, refuses it.
pub async fn guard(tx: &Tx<'_>, lease: &Lease) -> Result<(), Failure> {
    let held = tx
        .exists(
            "SELECT 1 AS held FROM leases WHERE name = ? AND fencing_token = ? AND expires_at > ?",
            values![&lease.name, lease.fencing_token, tx.now],
        )
        .await?;
    if held {
        Ok(())
    } else {
        Err(Failure::LeaseLost(lease.name.clone()))
    }
}
