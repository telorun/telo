//! How a deployment ends. No Node twin.

use telorun_deploy_protocol::shapes::{DeploymentError, DeploymentStatus, Trigger};

use crate::error::Failure;
use crate::model::addresses::rollout_error;
use crate::model::copy_moves;
use crate::model::deployments::{self, finish, parsed};
use crate::model::drains::cut_over;
use crate::model::environments::environment_by_id;
use crate::model::forwards;
use crate::model::publication::{drop_seals, is_applied, publish_environment, RecordedMount};
use crate::model::rows::DeploymentRow;
use crate::model::volumes::settle_volumes;
use crate::sealing::data_keys::DataKeys;
use crate::store::Tx;
use crate::values;

/// Ends a deployment that cannot be made to serve. What served before it is wanted again.
pub async fn fail(tx: &Tx<'_>, keys: &DataKeys, row: &DeploymentRow, error: &DeploymentError) -> Result<(), Failure> {
    finish(tx, &row.id, DeploymentStatus::Failed, &error.message, Some(error)).await?;
    if row.trigger_name == Trigger::Addresses.as_str() {
        let told = serde_json::to_string(&rollout_error(error))?;
        let sql = "UPDATE environments SET address_error_json = ? WHERE id = ?";
        tx.run(sql, values![told, &row.environment_id]).await?;
    }
    if is_applied(&row.status) {
        let environment = environment_by_id(tx, &row.environment_id).await?;
        drop_seals(tx, &environment).await?;
        publish_environment(tx, keys, &row.environment_id).await?;
    }
    Ok(())
}

/// A deployment whose instances are healthy. A move whose source forwards the environment's addresses ends once
/// the source says it forwards them all: until then its forward is given its routes, and it waits.
pub async fn healthy(tx: &Tx<'_>, keys: &DataKeys, row: &DeploymentRow) -> Result<(), Failure> {
    // A move with volumes forwards its addresses before its source stops.
    if row.trigger_name == Trigger::Drain.as_str() && copy_moves::carries_volumes(tx, &row.id).await? {
        return succeed(tx, keys, row).await;
    }
    if row.trigger_name == Trigger::Drain.as_str() {
        if let Some(forward) = forwards::of_move(tx, &row.id).await? {
            if forward.routes_written {
                return Ok(());
            }
            return match forwards::write_routes(tx, row, &forward).await? {
                Ok(()) => {
                    let message = "The addresses are being handed to the destination.";
                    deployments::set_status(tx, row, DeploymentStatus::Progressing, message).await
                }
                Err(why) => fail(tx, keys, row, &forwards::unavailable(why)).await,
            };
        }
    }
    succeed(tx, keys, row).await
}

/// A move whose source says it forwards its addresses: one with volumes has the source stop it now, and any other
/// serves where it moved.
pub async fn forwarded(tx: &Tx<'_>, host: &crate::host::Host, row: &DeploymentRow) -> Result<(), Failure> {
    match copy_moves::carries_volumes(tx, &row.id).await? {
        true => copy_moves::stop_source(tx, host, row).await,
        false => succeed(tx, &host.keys, row).await,
    }
}

/// Ends a deployment that serves: it is the environment's from now on.
pub async fn succeed(tx: &Tx<'_>, keys: &DataKeys, row: &DeploymentRow) -> Result<(), Failure> {
    finish(tx, &row.id, DeploymentStatus::Healthy, "The version serves.", None).await?;
    if row.trigger_name == Trigger::Drain.as_str() {
        copy_moves::bind_volumes(tx, row).await?;
        cut_over(tx, row).await?;
    }
    tx.run(
        "UPDATE environments SET current_deployment_id = ?, address_error_json = NULL WHERE id = ?",
        values![&row.id, &row.environment_id],
    )
    .await?;
    let environment = environment_by_id(tx, &row.environment_id).await?;
    let mounts: Vec<RecordedMount> = parsed(row.mounts_json.as_deref())?.unwrap_or_default();
    settle_volumes(tx, &environment, &mounts).await?;
    drop_seals(tx, &environment).await?;
    publish_environment(tx, keys, &row.environment_id).await
}
