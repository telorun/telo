//! Deployments, from being asked for to serving: one step at a time, each one transaction. No Node twin.
//!
//! What a deployment needs next is told by the store alone, so any replica takes any step, and one that is
//! gone in the middle leaves either all of a step or nothing of it. What has to ask the network is claimed
//! first, with a token that grows, and what it answers is written under that token.

pub mod apply;
pub mod building;
pub mod contract_check;
pub mod outcome;
pub mod preparation;
pub mod resolve;
pub mod steps;

use std::sync::Arc;

use tokio::task::JoinSet;

use telorun_deploy_protocol::shapes::DeploymentError;

use crate::bounds::{ENGINE_EVERY, ENGINE_FAILED_PAUSE, ENGINE_TASKS, RESOLVE_LEASE, RESOLVE_RENEW, SECOND};
use crate::error::Failure;
use crate::host::Host;
use crate::model::deployments::DEPLOYMENTS_TOPIC;
use crate::random::random_hex;
use crate::{in_read, in_write, values};
use steps::Step;

pub struct Engine {
    host: Arc<Host>,
    /// This replica, as it claims work.
    worker: String,
}

impl Engine {
    pub fn new(host: Arc<Host>) -> Result<Self, Failure> {
        Ok(Self { host, worker: random_hex()? })
    }

    /// Rounds, until it is dropped: one whenever something was asked for, and one every few seconds.
    pub async fn run(&self) {
        loop {
            // Listening before asking: what is written meanwhile is not missed.
            let mut waiter = self.host.store.wake().listen();
            if let Err(failure) = self.round().await {
                tracing::error!(error = %failure, "working on deployments failed");
                tokio::time::sleep(ENGINE_FAILED_PAUSE).await;
            }
            waiter.wait(DEPLOYMENTS_TOPIC, ENGINE_EVERY).await;
        }
    }

    /// Takes every deployment that is not over as far as it goes now.
    pub async fn round(&self) -> Result<(), Failure> {
        let store = &self.host.store;
        let unfinished = in_read!(store, tx => {
            tx.all("SELECT id FROM deployments WHERE finished_at IS NULL ORDER BY created_at, id", values![]).await
        })?;
        let mut working = JoinSet::new();
        for mut row in unfinished {
            let id: String = row.take("id")?;
            while working.len() >= ENGINE_TASKS {
                working.join_next().await;
            }
            let (host, worker) = (Arc::clone(&self.host), self.worker.clone());
            working.spawn(async move {
                // One deployment's failure leaves the others to be worked on.
                if let Err(failure) = Box::pin(work(&host, &worker, &id)).await {
                    tracing::error!(deployment = id, error = %failure, "a deployment could not be worked on");
                }
            });
        }
        while working.join_next().await.is_some() {}
        // Each is tended whatever another's failure: it is logged, and the round goes on.
        if let Err(failure) = Box::pin(crate::model::drains::tend(&self.host)).await {
            tracing::error!(error = %failure, "tending the drains failed");
        }
        if let Err(failure) = Box::pin(crate::model::copy_moves::tend(&self.host)).await {
            tracing::error!(error = %failure, "tending the volume copies failed");
        }
        if let Err(failure) = Box::pin(preparation::tend(&self.host)).await {
            tracing::error!(error = %failure, "tending the preparations failed");
        }
        Box::pin(self.roll_out_addresses()).await
    }

    /// Addresses that changed while something else was being deployed.
    async fn roll_out_addresses(&self) -> Result<(), Failure> {
        let store = &self.host.store;
        let pending = in_read!(store, tx => {
            let sql = "SELECT id FROM environments WHERE address_change_by_json IS NOT NULL AND deleted_at IS NULL";
            tx.all(sql, values![]).await
        })?;
        for mut row in pending {
            let id: String = row.take("id")?;
            in_write!(store, tx => crate::model::domains::roll_out_addresses(&tx, &self.host.keys, &id).await)?;
        }
        Ok(())
    }
}

/// Takes one deployment as far as it goes now.
async fn work(host: &Host, worker: &str, id: &str) -> Result<(), Failure> {
    loop {
        let step = in_write!(&host.store, tx => {
            let step = steps::advance(&tx, host, id).await?;
            host.faults.reached("engine.advanced")?;
            Ok(step)
        })?;
        host.faults.reached("engine.committed")?;
        match step {
            Step::Again => {}
            Step::Waiting => return Ok(()),
            Step::Resolve => {
                let claimed = in_write!(&host.store, tx => {
                    steps::claim(&tx, worker, id, tx.now + RESOLVE_LEASE).await
                })?;
                let Some(claim) = claimed else { return Ok(()) };
                host.faults.reached("engine.claimed")?;
                let resolved = resolved(host, &claim).await;
                host.faults.reached("engine.resolved")?;
                in_write!(&host.store, tx => {
                    steps::write_resolved(&tx, host, &claim, &resolved).await?;
                    host.faults.reached("engine.resolving")
                })?;
            }
        }
    }
}

/// Asks the network, keeping the claim meanwhile.
async fn resolved(host: &Host, claim: &steps::Claim) -> Result<resolve::Resolved, DeploymentError> {
    let mut resolving = std::pin::pin!(resolve::resolve(host, claim));
    loop {
        tokio::select! {
            resolved = resolving.as_mut() => return resolved,
            () = tokio::time::sleep(RESOLVE_RENEW) => {
                let kept = in_write!(&host.store, tx => steps::renew(&tx, claim, tx.now + RESOLVE_LEASE).await);
                if let Err(failure) = kept {
                    tracing::warn!(deployment = claim.row.id, error = %failure, "a claim could not be kept");
                }
            }
        }
    }
}

/// How long ago something came to where it is, in seconds.
pub fn seconds_since(now: i64, at: i64) -> i64 {
    (now - at) / SECOND
}
