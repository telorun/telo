//! Who did what, recorded in the transaction that did it. No Node twin.

use serde_json::Value;
use telorun_deploy_protocol::shapes::Principal;

use super::caller::Origin;
use crate::error::Failure;
use crate::random::new_own_id;
use crate::record;
use crate::store::records::insert;
use crate::store::Tx;

record! {
    pub struct AuditRow of "audit_entries" {
        id: String,
        recorded_at: i64,
        actor_id: String,
        actor_json: String,
        action: String,
        target_type: Option<String>,
        target_id: Option<String>,
        project_id: Option<String>,
        client_address: Option<String>,
        user_agent: Option<String>,
        metadata_json: String,
    }
}

pub struct Audited<'a> {
    pub actor: &'a Principal,
    /// `<resource>.<verb>`.
    pub action: &'static str,
    pub target: Option<(&'static str, &'a str)>,
    pub project: Option<&'a str>,
    /// Names and choices; never a value or a secret.
    pub metadata: Value,
}

pub async fn audit(tx: &Tx<'_>, entry: Audited<'_>, origin: &Origin) -> Result<(), Failure> {
    let row = AuditRow {
        id: new_own_id("aud")?,
        recorded_at: tx.now,
        actor_id: entry.actor.id.clone(),
        actor_json: serde_json::to_string(entry.actor)?,
        action: entry.action.to_owned(),
        target_type: entry.target.map(|(of, _)| of.to_owned()),
        target_id: entry.target.map(|(_, id)| id.to_owned()),
        project_id: entry.project.map(str::to_owned),
        client_address: origin.client_address.clone(),
        user_agent: origin.user_agent.clone(),
        metadata_json: entry.metadata.to_string(),
    };
    insert(tx, &row, "").await?;
    Ok(())
}
