//! A machine becomes a target's agent. No Node twin.

use std::sync::Arc;

use serde_json::json;
use telo_agent_protocol::bounds::ENROLL_BYTES;
use telo_agent_protocol::{
    check_sealing_key, read_enroll_request, settings_schema, EnrollRequest, EnrollResponse, EnrolledTarget, Generations,
};
use telorun_deploy_protocol::shapes::{Principal, PrincipalType};
use telorun_deploy_protocol::{encode_base64url, IdKind, TokenKind};

use super::{body_of, secret_hash, unread, AgentRow};
use crate::error::Failure;
use crate::host::Host;
use crate::identity::audit::{audit, Audited};
use crate::identity::caller::Origin;
use crate::identity::tokens::hash_of_ours;
use crate::model::desired_items::{forget_markers, touch_target};
use crate::model::placements::target_by_id;
use crate::model::publication::publish_target;
use crate::model::rows::TargetRow;
use crate::model::targets::AGENT_GENERATIONS;
use crate::protocol::dispatch::unauthorized;
use crate::protocol::message::{Incoming, Outgoing};
use crate::protocol::refusal::Refusal;
use crate::random::{new_id, random};
use crate::store::records::{insert, select_one};
use crate::store::Tx;
use crate::{in_read, in_write, record, values};

record! {
    pub struct EnrollmentRow of "enrollments" {
        id: String,
        target_id: String,
        expires_at: i64,
        used_at: Option<i64>,
    }
}

/// An enrollment that may be used by a machine with a sealing key: one that is not used, or one whose answer
/// was lost on the way to that machine.
async fn usable(
    tx: &Tx<'_>,
    hash: &str,
    sealing_key: Option<&str>,
) -> Result<(EnrollmentRow, Option<AgentRow>), Failure> {
    let row: Option<EnrollmentRow> =
        select_one(tx, "WHERE secret_hash = ? AND expires_at > ?", values![hash, tx.now]).await?;
    let row = row.ok_or_else(unauthorized)?;
    if row.used_at.is_none() {
        return Ok((row, None));
    }
    let rest = "WHERE enrollment_id = ? AND first_used_at IS NULL";
    let agent: Option<AgentRow> = select_one(tx, rest, values![&row.id]).await?;
    let same = agent.filter(|agent| sealing_key.is_none_or(|key| agent.sealing_key_json == key));
    Ok((row, Some(same.ok_or_else(unauthorized)?)))
}

pub async fn enroll(host: &Arc<Host>, incoming: Incoming, authorization: Option<&str>) -> Result<Outgoing, Failure> {
    let hash = authorization
        .and_then(|value| value.split_once(' '))
        .filter(|(scheme, _)| scheme.eq_ignore_ascii_case("bearer"))
        .and_then(|(_, token)| hash_of_ours(token.trim(), TokenKind::Enrollment, &host.address))
        .ok_or_else(unauthorized)?;
    // Before a body is read, whoever sends it is known.
    in_read!(&host.store, tx => usable(&tx, &hash, None).await.map(drop))?;
    let origin = incoming.origin.clone();
    let (bytes, _permit) = body_of(host, incoming, ENROLL_BYTES).await?;
    let request = read_enroll_request(&bytes).map_err(unread)?;
    let generation = i64::try_from(request.agent.generation).unwrap_or(0);
    if !AGENT_GENERATIONS.contains(&generation) {
        let message = "is a generation this control plane does not serve";
        return Err(Refusal::unprocessable("/agent/generation", message).into());
    }
    if let Err(error) = settings_schema(&request.facts) {
        return Err(Refusal::unprocessable(&error.pointer, &error.message).into());
    }
    if let Err(error) = check_sealing_key(&request.sealing_key) {
        return Err(Refusal::unprocessable("/sealingKey", &error.to_string()).into());
    }
    let answer = in_write!(&host.store, tx => enrolled(&tx, host, &hash, &request, &origin).await)?;
    Outgoing::json(201, &answer)
}

async fn enrolled(
    tx: &Tx<'_>,
    host: &Host,
    hash: &str,
    request: &EnrollRequest,
    origin: &Origin,
) -> Result<EnrollResponse, Failure> {
    let sealing_key = serde_json::to_string(&request.sealing_key)?;
    let (enrollment, again) = usable(tx, hash, Some(&sealing_key)).await?;
    let target = target_by_id(tx, &enrollment.target_id).await?.ok_or_else(unauthorized)?;
    let driver = &request.facts.driver.name;
    if target.driver.as_ref().is_some_and(|known| known != driver) {
        let message = "is another driver than the target's";
        return Err(Refusal::unprocessable("/facts/driver/name", message).into());
    }
    let secret = encode_base64url(&random::<32>()?);
    let secret_hash = secret_hash(&secret).ok_or_else(|| Failure::internal("a secret cannot be hashed"))?;
    let agent_id = match again {
        Some(agent) => {
            tx.run("UPDATE agents SET secret_hash = ? WHERE id = ?", values![&secret_hash, &agent.id]).await?;
            agent.id
        }
        None => {
            let id = new_id(IdKind::Agent)?;
            // The one before it, whose credential stops working.
            let replaced = tx.run("DELETE FROM agents WHERE target_id = ?", values![&target.id]).await? > 0;
            let row = AgentRow {
                id: id.clone(),
                target_id: target.id.clone(),
                secret_hash,
                sealing_key_json: sealing_key,
                software_version: request.agent.version.clone(),
                generation: i64::try_from(request.agent.generation).unwrap_or(0),
                features_json: serde_json::to_string(&request.agent.features)?,
                enrollment_id: enrollment.id.clone(),
                enrolled_at: tx.now,
                first_used_at: None,
                last_seen_at: None,
                observed_run: None,
                observed_sequence: None,
            };
            insert(tx, &row, "").await?;
            tx.run("UPDATE enrollments SET used_at = ? WHERE id = ?", values![tx.now, &enrollment.id]).await?;
            take_facts(tx, &target, request).await?;
            let principal = agent_principal(&id, &target.name);
            let entry = Audited {
                actor: &principal,
                action: "agent.enrolled",
                target: Some(("target", &target.id)),
                project: None,
                metadata: json!({ "driver": driver, "version": request.agent.version, "previousAgentId": request.previous_agent_id }),
            };
            audit(tx, entry, origin).await?;
            // What was sealed to the agent before is sealed to this one.
            publish_target(tx, &host.keys, &target.id).await?;
            // It reads the whole of it, so nothing removed before is told; what it holds it proves by a pass.
            let revision = touch_target(tx, &target.id).await?;
            forget_markers(tx, &target.id, revision).await?;
            if replaced {
                let sql =
                    "UPDATE targets SET resend_wanted = 1, resend_run = NULL, resend_sequence = NULL WHERE id = ?";
                tx.run(sql, values![&target.id]).await?;
            }
            id
        }
    };
    let generation = |found: Option<&i64>| found.and_then(|generation| u64::try_from(*generation).ok()).unwrap_or(1);
    Ok(EnrollResponse {
        agent_id,
        secret: secret.into(),
        target: EnrolledTarget { id: target.id, name: target.name },
        control_plane: host.address.clone(),
        generations: Generations {
            highest: generation(AGENT_GENERATIONS.iter().max()),
            lowest: generation(AGENT_GENERATIONS.iter().min()),
        },
        features: Vec::new(),
    })
}

pub fn agent_principal(id: &str, target: &str) -> Principal {
    Principal { r#type: PrincipalType::Agent, id: id.to_owned(), name: Some(target.to_owned()) }
}

async fn take_facts(tx: &Tx<'_>, target: &TargetRow, request: &EnrollRequest) -> Result<(), Failure> {
    let facts = serde_json::to_string(&request.facts)?;
    tx.run(
        "UPDATE targets SET driver = ?, facts_json = ?, status = 'ready', version = version + 1, updated_at = ? \
         WHERE id = ?",
        values![&request.facts.driver.name, facts, tx.now, &target.id],
    )
    .await?;
    let before: serde_json::Value =
        target.facts_json.as_deref().map(serde_json::from_str).transpose()?.unwrap_or_default();
    let after = serde_json::to_value(&request.facts.edge)?;
    crate::model::forwards::take_edge(tx, &target.id, &before["edge"], &after).await
}
