//! Closures: one of each, made by an agent that holds the grant. No Node twin.

use serde_json::Value;
use telo_deploy_agent_protocol::{
    AbsentItem, ClosurePlatform, Outcome, Preparation, PreparationRefusal, PreparedVersion, PresentPreparation,
    Runtime, PREPARATION_ID_PREFIX,
};
use telorun_deploy_protocol::shapes::{DeploymentError, Diagnostic, TargetGrant};
use telorun_deploy_protocol::OutcomeCode;

use super::steps::prepared_of;
use super::{outcome, seconds_since};
use crate::bounds::{AGENT_CONNECTED, DEPLOY_CONTRACT, PREPARATION_SECONDS, PREPARER_WAIT_SECONDS};
use crate::error::Failure;
use crate::host::Host;
use crate::model::deployments::{self, DEPLOYMENTS_TOPIC};
use crate::model::desired_items::{put_item, Item, ItemKind};
use crate::model::placements::facts_of;
use crate::model::rows::{DeploymentRow, PreparationRow, TargetRow};
use crate::model::targets::AGENT_GENERATIONS;
use crate::random::new_own_id;
use crate::sealing::data_keys::DataKeys;
use crate::store::records::{insert, select, select_one};
use crate::store::Tx;
use crate::{in_read, in_write, values};

/// The deployments that wait for a closure.
async fn waiting(tx: &Tx<'_>, key: &str) -> Result<Vec<DeploymentRow>, Failure> {
    let rest = "WHERE closure_key = ? AND status = 'preparing' AND finished_at IS NULL";
    select(tx, rest, values![key]).await
}

async fn of_key(tx: &Tx<'_>, key: &str) -> Result<Option<PreparationRow>, Failure> {
    select_one(tx, "WHERE closure_key = ?", values![key]).await
}

/// Has the closure of a deployment made; why nobody can.
pub async fn ensure(tx: &Tx<'_>, host: &Host, row: &DeploymentRow) -> Result<Option<DeploymentError>, Failure> {
    let lacking = || Failure::internal("a resolved deployment is incomplete");
    let key = row.closure_key.as_deref().ok_or_else(lacking)?;
    let preparation = match of_key(tx, key).await? {
        Some(preparation) => preparation,
        None => {
            let Some((version, entry)) = prepared_of(tx, row).await? else {
                let detail = "the archive is no longer kept";
                return Ok(Some(deployments::outcome(OutcomeCode::PreparationFailed, detail)));
            };
            let archive = matches!(version, PreparedVersion::Archive(_));
            let preparation = PreparationRow {
                id: new_own_id(PREPARATION_ID_PREFIX)?,
                closure_key: key.to_owned(),
                archive_project_id: archive.then(|| row.project_id.clone()),
                archive_digest: row.archive_digest.clone(),
                version_json: serde_json::to_string(&version)?,
                runtime_json: row.runtime_json.clone().ok_or_else(lacking)?,
                platform_json: row.platform_json.clone().ok_or_else(lacking)?,
                contract: DEPLOY_CONTRACT,
                entry,
                target_id: None,
                agent_id: None,
                fencing_token: 0,
                assigned_at: None,
                created_at: tx.now,
            };
            insert(tx, &preparation, "").await?;
            preparation
        }
    };
    if assign(tx, &preparation).await? {
        return Ok(None);
    }
    let missing = |detail: &str| Some(deployments::outcome(OutcomeCode::PreparerMissing, detail));
    if preparers(tx).await?.is_empty() {
        return Ok(missing("no target's agent holds the grant to prepare versions"));
    }
    // One that is restarting is waited for.
    let patience = seconds_since(tx.now, row.status_at.max(host.started_at)) <= PREPARER_WAIT_SECONDS;
    Ok(if patience { None } else { missing("no agent holding the grant to prepare versions is connected") })
}

/// An agent that may prepare, on its target.
struct Preparer {
    target_id: String,
    agent_id: String,
    connected: bool,
}

/// The agents that hold the grant, connected or not.
async fn preparers(tx: &Tx<'_>) -> Result<Vec<Preparer>, Failure> {
    let mut found = Vec::new();
    for target in select::<TargetRow>(tx, "WHERE deleted_at IS NULL ORDER BY id", values![]).await? {
        let grants: Vec<TargetGrant> = serde_json::from_str(&target.grants_json)?;
        let honoured = facts_of(&target)?.is_none_or(|facts| facts.honours(TargetGrant::Prepare.as_str()));
        if !grants.contains(&TargetGrant::Prepare) || !honoured {
            continue;
        }
        let sql =
            "SELECT id, generation, coalesce(last_seen_at, enrolled_at) AS seen_at FROM agents WHERE target_id = ?";
        let Some(mut agent) = tx.get(sql, values![&target.id]).await? else { continue };
        if AGENT_GENERATIONS.contains(&agent.take::<i64>("generation")?) {
            found.push(Preparer {
                target_id: target.id,
                agent_id: agent.take("id")?,
                connected: tx.now - agent.take::<i64>("seen_at")? < AGENT_CONNECTED,
            });
        }
    }
    Ok(found)
}

/// Whether a connected agent has the preparation, giving it to one where none has.
async fn assign(tx: &Tx<'_>, row: &PreparationRow) -> Result<bool, Failure> {
    let preparers = preparers(tx).await?;
    let connected = || preparers.iter().filter(|preparer| preparer.connected);
    if connected().any(|preparer| Some(&preparer.agent_id) == row.agent_id.as_ref()) {
        return Ok(true);
    }
    // The least busy one.
    let mut chosen: Option<(i64, &Preparer)> = None;
    for preparer in connected() {
        let sql = "SELECT CAST(count(*) AS bigint) AS held FROM preparations WHERE target_id = ?";
        let held = match tx.get(sql, values![&preparer.target_id]).await? {
            Some(mut row) => row.take("held")?,
            None => 0,
        };
        if chosen.as_ref().is_none_or(|(least, _)| held < *least) {
            chosen = Some((held, preparer));
        }
    }
    let Some((_, chosen)) = chosen else { return Ok(false) };
    withdraw(tx, row).await?;
    let sql = "INSERT INTO preparation_tokens (closure_key, fencing_token) VALUES (?, 1) ON CONFLICT (closure_key) \
               DO UPDATE SET fencing_token = preparation_tokens.fencing_token + 1 RETURNING fencing_token";
    let token: i64 = match tx.get(sql, values![&row.closure_key]).await? {
        Some(mut row) => row.take("fencing_token")?,
        None => return Err(Failure::internal("a preparation's token was not counted")),
    };
    tx.run(
        "UPDATE preparations SET target_id = ?, agent_id = ?, fencing_token = ?, assigned_at = ? WHERE id = ?",
        values![&chosen.target_id, &chosen.agent_id, token, tx.now, &row.id],
    )
    .await?;
    let present = PresentPreparation {
        id: row.id.clone(),
        generation: 1,
        key: row.closure_key.clone(),
        fencing_token: u64::try_from(token).unwrap_or(1),
        version: serde_json::from_str::<PreparedVersion>(&row.version_json)?,
        runtime: serde_json::from_str::<Runtime>(&row.runtime_json)?,
        platform: serde_json::from_str::<ClosurePlatform>(&row.platform_json)?,
        contract: u64::try_from(row.contract).unwrap_or(1),
        entry: row.entry.clone(),
    };
    let item = Item { target: &chosen.target_id, kind: ItemKind::Preparation, id: &row.id };
    put_item(tx, &item, true, &Preparation::Present(present), above(token)).await?;
    Ok(true)
}

/// The generation an item given out with a token stays above: it, and its absence, are never an earlier
/// one's, which an agent's ledger may still hold when the store does not.
fn above(token: i64) -> i64 {
    2 * token
}

/// Tells the agent a preparation was given to that it is not wanted of it any more.
async fn withdraw(tx: &Tx<'_>, row: &PreparationRow) -> Result<(), Failure> {
    if let Some(target) = &row.target_id {
        let absent = AbsentItem { id: row.id.clone(), generation: 1 };
        let item = Item { target, kind: ItemKind::Preparation, id: &row.id };
        put_item(tx, &item, false, &Preparation::Absent(absent), above(row.fencing_token)).await?;
    }
    Ok(())
}

/// Ends a preparation: nobody is asked for it any more.
async fn end(tx: &Tx<'_>, row: &PreparationRow) -> Result<(), Failure> {
    withdraw(tx, row).await?;
    tx.run("DELETE FROM preparations WHERE id = ?", values![&row.id]).await?;
    Ok(())
}

/// The closure is stored: whoever waits for it goes on.
pub async fn complete(tx: &Tx<'_>, key: &str) -> Result<(), Failure> {
    if let Some(row) = of_key(tx, key).await? {
        end(tx, &row).await?;
    }
    tx.wake(DEPLOYMENTS_TOPIC);
    Ok(())
}

/// The closure cannot be made: every deployment that waits for it fails.
async fn give_up(tx: &Tx<'_>, keys: &DataKeys, row: &PreparationRow, error: &DeploymentError) -> Result<(), Failure> {
    for deployment in waiting(tx, &row.closure_key).await? {
        outcome::fail(tx, keys, &deployment, error).await?;
    }
    end(tx, row).await
}

/// What an agent reported of a preparation it was given.
pub struct Reported<'a> {
    pub id: &'a str,
    pub target_id: &'a str,
    pub fencing_token: u64,
    pub outcome: Option<&'a Outcome>,
    pub diagnostics: &'a [telo_deploy_agent_protocol::Diagnostic],
    pub refusals: &'a [PreparationRefusal],
}

/// A preparation its agent failed, by the token it is held to.
pub async fn failed(tx: &Tx<'_>, keys: &DataKeys, reported: &Reported<'_>) -> Result<(), Failure> {
    let rest = "WHERE id = ? AND target_id = ? AND fencing_token = ?";
    let token = i64::try_from(reported.fencing_token).unwrap_or(0);
    let row = select_one(tx, rest, values![reported.id, reported.target_id, token]).await?;
    let Some(row): Option<PreparationRow> = row else { return Ok(()) };
    let mut error = match reported.outcome {
        Some(outcome) => DeploymentError {
            code: outcome.code.clone(),
            message: outcome.message.clone(),
            detail: outcome.detail.clone(),
            diagnostics: None,
        },
        None => deployments::outcome(OutcomeCode::PreparationFailed, "the agent gave no reason"),
    };
    let found = reported.diagnostics.iter().map(|diagnostic| Diagnostic {
        severity: diagnostic.severity.clone(),
        code: diagnostic.code.clone(),
        message: diagnostic.message.clone(),
    });
    let refused = reported.refusals.iter().map(|refusal| Diagnostic {
        severity: Some("error".to_owned()),
        code: Some(refusal.code.clone()),
        message: refusal.message.clone(),
    });
    let diagnostics: Vec<Diagnostic> = found.chain(refused).collect();
    error.diagnostics = (!diagnostics.is_empty()).then_some(diagnostics);
    give_up(tx, keys, &row, &error).await
}

/// A preparation its agent stopped though it is still wanted of it: it is given out again.
pub async fn dropped(tx: &Tx<'_>, reported: &Reported<'_>) -> Result<(), Failure> {
    let token = i64::try_from(reported.fencing_token).unwrap_or(0);
    let sql = "UPDATE preparations SET agent_id = NULL WHERE id = ? AND target_id = ? AND fencing_token = ?";
    tx.run(sql, values![reported.id, reported.target_id, token]).await?;
    tx.wake(DEPLOYMENTS_TOPIC);
    Ok(())
}

/// Gives what an agent that is gone had to another, gives up what takes too long, and ends what nobody
/// waits for any more.
pub async fn tend(host: &Host) -> Result<(), Failure> {
    let rows: Vec<PreparationRow> = in_read!(&host.store, tx => select(&tx, "ORDER BY id", values![]).await)?;
    for PreparationRow { id, .. } in rows {
        in_write!(&host.store, tx => {
            let row: Option<PreparationRow> = select_one(&tx, "WHERE id = ?", values![&id]).await?;
            let Some(row) = row else { return Ok(()) };
            if waiting(&tx, &row.closure_key).await?.is_empty() {
                return end(&tx, &row).await;
            }
            if seconds_since(tx.now, row.assigned_at.unwrap_or(tx.now)) > PREPARATION_SECONDS {
                let detail = format!("it was not prepared within {PREPARATION_SECONDS} seconds");
                let error = deployments::outcome(OutcomeCode::PreparationFailed, detail);
                return give_up(&tx, &host.keys, &row, &error).await;
            }
            assign(&tx, &row).await?;
            Ok(())
        })?;
    }
    Ok(())
}

/// Whether an archive is one a target's agent was given to prepare.
pub async fn names_archive(tx: &Tx<'_>, target: &str, digest: &str) -> Result<Option<String>, Failure> {
    let sql = "SELECT archive_project_id FROM preparations WHERE target_id = ? AND archive_digest = ? LIMIT 1";
    let row = tx.get(sql, values![target, digest]).await?;
    Ok(row.map(|mut row| row.take::<Option<String>>("archive_project_id")).transpose()?.flatten())
}

pub fn warnings_of(closure: &Value) -> Value {
    closure.get("warnings").filter(|warnings| warnings.is_array()).cloned().unwrap_or_else(|| Value::Array(Vec::new()))
}
