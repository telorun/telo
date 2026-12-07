//! The host another machine's edge reaches a target's at where that edge is a routing layer (`edgeHost`):
//! `<label>.<default base domain>`, its label minted once from `labels` and kept for the target's life, so no
//! environment, session or share host is ever it. No Node twin.

use super::rows::TargetRow;
use super::slugs::label_random;
use crate::bounds::MAX_HOST;
use crate::error::Failure;
use crate::store::{Store, Tx};
use crate::{in_write, values};

/// What an edge's label begins with, so it reads apart from an environment's.
const PREFIX: &str = "edge-";

/// The target's edge label, minted where it has none: a label never given before.
pub async fn ensure(tx: &Tx<'_>, target: &str) -> Result<String, Failure> {
    if let Some(label) = label_of(tx, target).await? {
        return Ok(label);
    }
    loop {
        let label = format!("{PREFIX}{}", label_random()?);
        let sql = "INSERT INTO labels (label, created_at) VALUES (?, ?) ON CONFLICT (label) DO NOTHING";
        if tx.run(sql, values![&label, tx.now]).await? == 1 {
            let sql = "INSERT INTO edge_labels (target_id, label, created_at) VALUES (?, ?, ?)";
            tx.run(sql, values![target, &label, tx.now]).await?;
            return Ok(label);
        }
    }
}

pub async fn label_of(tx: &Tx<'_>, target: &str) -> Result<Option<String>, Failure> {
    match tx.get("SELECT label FROM edge_labels WHERE target_id = ?", values![target]).await? {
        Some(mut row) => Ok(Some(row.take("label")?)),
        None => Ok(None),
    }
}

/// The desired state's `edgeHost`; none where the target has no default base domain, or one too long for the
/// label to go before it.
pub async fn edge_host(tx: &Tx<'_>, target: &TargetRow) -> Result<Option<String>, Failure> {
    let Some(base) = &target.default_base_domain else { return Ok(None) };
    Ok(label_of(tx, &target.id).await?.and_then(|label| host_of(&label, base)))
}

fn host_of(label: &str, base: &str) -> Option<String> {
    let host = format!("{label}.{base}");
    (host.len() <= MAX_HOST).then_some(host)
}

/// Gives every live target that has no label one: those made before labels were given.
pub async fn ensure_every(store: &Store) -> Result<(), Failure> {
    in_write!(store, tx => {
        let sql = "SELECT id FROM targets WHERE deleted_at IS NULL AND id NOT IN (SELECT target_id FROM edge_labels) \
                   ORDER BY id";
        for mut row in tx.all(sql, values![]).await? {
            let id: String = row.take("id")?;
            ensure(&tx, &id).await?;
        }
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_edge_host_is_left_out_where_the_dns_holds_no_name_that_long() {
        assert_eq!(host_of("edge-k3x9a2", "apps.example.com").as_deref(), Some("edge-k3x9a2.apps.example.com"));
        // A base domain the DNS holds, 247 characters, with no room for the label.
        let long = format!("{}.com", vec!["a".repeat(60); 4].join("."));
        assert_eq!(host_of("edge-k3x9a2", &long), None);
    }
}
