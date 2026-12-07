//! What time alone does, by one replica at a time. No Node twin.

use std::sync::Arc;
use std::time::Duration;

use tokio::time::Instant;

use crate::backups::daily;
use crate::bounds::{
    CUT_OFF, DELETED_TARGET_KEPT, DOMAINS_EVERY, HOUR, IDEMPOTENCY_KEPT, MAINTENANCE_BATCH, MAINTENANCE_EVERY,
    MAINTENANCE_LEASE,
};
use crate::error::Failure;
use crate::host::Host;
use crate::identity::tokens::{living_values, LIVING};
use crate::mirror::cache::evict;
use crate::mirror::releases::note_stored;
use crate::model::apps::destroy_app;
use crate::model::archives::collect_archives;
use crate::model::domains;
use crate::model::environments::{destroy_environment, environments_where};
use crate::model::retention::{collect_closures, keep_versions, within_budget};
use crate::model::rows::{AppRow, TargetRow, VolumeRow};
use crate::model::targets::remove_deleted;
use crate::model::telo_releases::{record_published, ReleaseIndex};
use crate::model::volumes::delete_volume;
use crate::protocol::requests::logs::end_tail;
use crate::random::{random, random_hex};
use crate::store::leases::{claim, guard, release, renew, Lease};
use crate::store::records::{select, select_one};
use crate::{in_read, in_write, values};

const LEASE: &str = "maintenance";

pub struct Maintenance {
    host: Arc<Host>,
    releases: Arc<dyn ReleaseIndex>,
    holder: String,
}

impl Maintenance {
    pub fn new(host: Arc<Host>, releases: Arc<dyn ReleaseIndex>) -> Result<Self, Failure> {
        Ok(Self { host, releases, holder: random_hex()? })
    }

    /// Rounds, until it is dropped.
    pub async fn run(&self) {
        loop {
            if let Err(failure) = self.round().await {
                tracing::error!(error = %failure, "maintenance failed");
            }
            // Apart from each other, so replicas do not all ask for the lease at once.
            let fifth = u64::from(random::<1>().map_or(0, |[byte]| byte)) * 2 / 5;
            let next = Instant::now() + MAINTENANCE_EVERY * 4 / 5 + Duration::from_secs(fifth);
            // A domain is checked sooner than the rest is looked at.
            while Instant::now() < next {
                tokio::time::sleep(DOMAINS_EVERY).await;
                if let Err(failure) = Box::pin(domains::tend(&self.host, &self.holder)).await {
                    tracing::error!(error = %failure, "domains could not be checked");
                }
                if let Err(failure) = Box::pin(crate::model::forwards::tend(&self.host, &self.holder)).await {
                    tracing::error!(error = %failure, "forwarded names could not be checked");
                }
                if let Err(failure) = Box::pin(crate::model::sessions::tend(&self.host, &self.holder)).await {
                    tracing::error!(error = %failure, "sessions could not be tended");
                }
                if let Err(failure) = Box::pin(crate::runner::runtimes::tend_agents(&self.host, &self.holder)).await {
                    tracing::error!(error = %failure, "sessions' agents' telo could not be asked for again");
                }
                if let Err(failure) = Box::pin(crate::model::shares::tend(&self.host, &self.holder)).await {
                    tracing::error!(error = %failure, "shares could not be tended");
                }
                if let Err(failure) = Box::pin(crate::edge_intermediates::tend(&self.host, &self.holder)).await {
                    tracing::error!(error = %failure, "edges' intermediates could not be tended");
                }
            }
        }
    }

    /// One round; nothing when another replica has it. One task's failure leaves the others to run, and a
    /// lost lease ends the round.
    pub async fn round(&self) -> Result<(), Failure> {
        let store = &self.host.store;
        let Some(lease) = claim(store, LEASE, &self.holder, MAINTENANCE_LEASE).await? else { return Ok(()) };
        let done = self.tasks(&lease).await;
        release(store, &lease).await?;
        match done {
            Err(Failure::LeaseLost(_)) => {
                tracing::info!("another replica took maintenance over");
                Ok(())
            }
            done => done,
        }
    }

    async fn tasks(&self, lease: &Lease) -> Result<(), Failure> {
        macro_rules! task {
            ($name:literal, $work:expr) => {
                renew(&self.host.store, lease, MAINTENANCE_LEASE).await?;
                match Box::pin($work).await {
                    Err(Failure::LeaseLost(name)) => return Err(Failure::LeaseLost(name)),
                    Err(failure) => tracing::error!(task = $name, error = %failure, "a maintenance task failed"),
                    Ok(()) => {}
                }
            };
        }
        task!("destroy deleted", self.destroy_deleted(lease));
        task!("forget", self.forget(lease));
        task!("remove deleted targets", self.remove_deleted_targets(lease));
        task!("end log tails", self.end_log_tails(lease));
        task!("delete volumes", self.delete_volumes(lease));
        task!("keep versions", self.keep_versions(lease));
        task!("collect archives", self.collect_archives(lease));
        task!("collect closures", self.collect_closures(lease));
        task!("evict the mirror", evict(&self.host.store, lease, self.most_mirrored()));
        task!("delete blobs", self.delete_blobs(lease));
        task!("sweep uploads", self.sweep());
        task!("list releases", self.list_releases(lease));
        task!("note stored releases", note_stored(&self.host));
        task!("back up", daily(&self.host, &self.holder));
        Ok(())
    }

    /// What could be restored and was not.
    async fn destroy_deleted(&self, lease: &Lease) -> Result<(), Failure> {
        let store = &self.host.store;
        loop {
            let due = "WHERE deleted_at IS NOT NULL AND deleted_with_app = 0 AND restorable_until <= ? LIMIT 1";
            let destroyed: bool = in_write!(store, tx => {
                guard(&tx, lease).await?;
                let Some(row) = environments_where(&tx, due, values![tx.now]).await?.pop() else { return Ok(false) };
                destroy_environment(&tx, &row).await?;
                Ok(true)
            })?;
            if !destroyed {
                break;
            }
        }
        loop {
            let due = "WHERE deleted_at IS NOT NULL AND restorable_until <= ? LIMIT 1";
            let destroyed: bool = in_write!(store, tx => {
                guard(&tx, lease).await?;
                let Some(row) = select_one::<AppRow>(&tx, due, values![tx.now]).await? else { return Ok(false) };
                destroy_app(&tx, &row).await?;
                Ok(true)
            })?;
            if !destroyed {
                return Ok(());
            }
        }
    }

    async fn forget(&self, lease: &Lease) -> Result<(), Failure> {
        in_write!(&self.host.store, tx => {
            guard(&tx, lease).await?;
            tx.run("DELETE FROM idempotency_keys WHERE created_at <= ?", values![tx.now - IDEMPOTENCY_KEPT]).await?;
            tx.run(&format!("DELETE FROM tokens WHERE NOT ({LIVING})"), living_values(tx.now)).await?;
            tx.run("DELETE FROM sign_in_codes WHERE expires_at <= ?", values![tx.now - HOUR]).await?;
            crate::identity::refresh_grants::forget_ended(&tx).await?;
            crate::identity::authorizations::forget_ended(&tx).await?;
            let unused = "DELETE FROM enrollments WHERE expires_at <= ? AND used_at IS NULL";
            tx.run(unused, values![tx.now - HOUR]).await?;
            Ok(())
        })
    }

    /// Deleted targets whose agent did not say it removed everything in time: it is told it is nobody's from
    /// then on, and goes on running what it ran.
    async fn remove_deleted_targets(&self, lease: &Lease) -> Result<(), Failure> {
        in_write!(&self.host.store, tx => {
            guard(&tx, lease).await?;
            let due = "WHERE deleted_at IS NOT NULL AND deleted_at <= ?";
            for target in select::<TargetRow>(&tx, due, values![tx.now - DELETED_TARGET_KEPT]).await? {
                remove_deleted(&tx, &target, "its machine did not answer").await?;
            }
            Ok(())
        })
    }

    fn most_mirrored(&self) -> i64 {
        i64::try_from(self.host.cache_max_bytes).unwrap_or(i64::MAX)
    }

    /// Tails whose reader went away with its replica.
    async fn end_log_tails(&self, lease: &Lease) -> Result<(), Failure> {
        in_write!(&self.host.store, tx => {
            guard(&tx, lease).await?;
            for mut row in tx.all("SELECT id FROM log_tails WHERE expires_at <= ?", values![tx.now]).await? {
                end_tail(&tx, &row.take::<String>("id")?).await?;
            }
            Ok(())
        })
    }

    /// Detached volumes nothing took back in time.
    async fn delete_volumes(&self, lease: &Lease) -> Result<(), Failure> {
        in_write!(&self.host.store, tx => {
            guard(&tx, lease).await?;
            let due = "WHERE deletes_at <= ? AND need IS NULL AND state <> 'deleting'";
            for row in select::<VolumeRow>(&tx, due, values![tx.now]).await? {
                delete_volume(&tx, &row).await?;
            }
            Ok(())
        })
    }

    async fn keep_versions(&self, lease: &Lease) -> Result<(), Failure> {
        let store = &self.host.store;
        let environments = in_read!(store, tx => {
            tx.all("SELECT id FROM environments WHERE latest_deployment_id IS NOT NULL ORDER BY id", values![]).await
        })?;
        let mut optional = Vec::new();
        for mut row in environments {
            let id: String = row.take("id")?;
            optional.extend(in_write!(store, tx => {
                guard(&tx, lease).await?;
                keep_versions(&tx, &id).await
            })?);
        }
        in_write!(store, tx => {
            guard(&tx, lease).await?;
            within_budget(&tx, optional.clone()).await
        })
    }

    async fn collect_closures(&self, lease: &Lease) -> Result<(), Failure> {
        loop {
            let collected: usize = in_write!(&self.host.store, tx => {
                guard(&tx, lease).await?;
                collect_closures(&tx, MAINTENANCE_BATCH).await
            })?;
            if collected == 0 {
                return Ok(());
            }
        }
    }

    async fn collect_archives(&self, lease: &Lease) -> Result<(), Failure> {
        loop {
            let collected: usize = in_write!(&self.host.store, tx => {
                guard(&tx, lease).await?;
                collect_archives(&tx, MAINTENANCE_BATCH).await
            })?;
            if collected == 0 {
                return Ok(());
            }
        }
    }

    async fn delete_blobs(&self, lease: &Lease) -> Result<(), Failure> {
        let store = &self.host.store;
        loop {
            let due = in_read!(store, tx => {
                let sql = "SELECT blob_key FROM blob_garbage WHERE delete_after <= ? ORDER BY blob_key LIMIT ?";
                tx.all(sql, values![tx.now, MAINTENANCE_BATCH]).await
            })?;
            if due.is_empty() {
                return Ok(());
            }
            renew(store, lease, MAINTENANCE_LEASE).await?;
            for mut row in due {
                let key: String = row.take("blob_key")?;
                self.host.blobs.delete(&key).await.map_err(|error| Failure::Internal(error.to_string()))?;
                in_write!(store, tx => {
                    guard(&tx, lease).await?;
                    tx.run("DELETE FROM blob_garbage WHERE blob_key = ?", values![&key]).await
                })?;
            }
        }
    }

    async fn sweep(&self) -> Result<(), Failure> {
        self.host.blobs.sweep(CUT_OFF).await.map_err(|error| Failure::Internal(error.to_string()))
    }

    async fn list_releases(&self, lease: &Lease) -> Result<(), Failure> {
        match self.releases.versions().await {
            Ok(versions) => record_published(&self.host.store, lease, &versions).await,
            // An air gap never reaches it: what is known stays known.
            Err(reason) => {
                tracing::warn!(reason, "the published telo releases could not be listed");
                Ok(())
            }
        }
    }
}
