//! What a deployment needs next, told by the store. No Node twin.

use telorun_deploy_protocol::shapes::{DeploymentError, DeploymentStatus, Trigger, Version};
use telorun_deploy_protocol::OutcomeCode;

use super::resolve::Resolved;
use super::{apply, building, outcome, preparation, seconds_since};
use crate::bounds::{AGENT_CONNECTED, APPLYING_SECONDS, ROLLOUT_SPARE_SECONDS, TARGET_GONE_SECONDS};
use crate::error::Failure;
use crate::host::Host;
use crate::model::copy_moves;
use crate::model::deployments::{self, set_status};
use crate::model::forwards::{self, Gate};
use crate::model::rows::{ClosureRow, DeploymentRow, EnvironmentRow};
use crate::store::records::{by_id, select_one};
use crate::store::Tx;
use crate::values;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Step {
    /// There is another step to take now.
    Again,
    /// The network has to be asked.
    Resolve,
    /// Something else comes first: another deployment, an agent, time.
    Waiting,
}

/// Takes the next step there is.
pub async fn advance(tx: &Tx<'_>, host: &Host, id: &str) -> Result<Step, Failure> {
    let Some(row) = by_id::<DeploymentRow>(tx, id).await? else { return Ok(Step::Waiting) };
    if row.finished_at.is_some() {
        return Ok(Step::Waiting);
    }
    match row.status.as_str() {
        "queued" => {
            let running = "SELECT 1 AS found FROM deployments WHERE environment_id = ? AND finished_at IS NULL AND \
                           status <> 'queued'";
            if tx.exists(running, values![&row.environment_id]).await? {
                return Ok(Step::Waiting);
            }
            // It runs where its environment does now, unless it is what moves it elsewhere.
            if row.trigger_name != Trigger::Drain.as_str() {
                let sql = "UPDATE deployments SET target_id = (SELECT target_id FROM environments WHERE id = ?) \
                           WHERE id = ?";
                tx.run(sql, values![&row.environment_id, &row.id]).await?;
            }
            let message = "The version and the runtime are being found.";
            set_status(tx, &row, DeploymentStatus::Resolving, message).await?;
            Ok(Step::Again)
        }
        "resolving" if row.resolved_at.is_some() => {
            let message = "The version is being checked and prepared.";
            set_status(tx, &row, DeploymentStatus::Preparing, message).await?;
            Ok(Step::Again)
        }
        "resolving" if row.worker_until.is_some_and(|until| until > tx.now) => Ok(Step::Waiting),
        "resolving" => Ok(Step::Resolve),
        "preparing" => Box::pin(prepare(tx, host, &row)).await,
        _ => watch(tx, host, &row).await,
    }
}

async fn prepare(tx: &Tx<'_>, host: &Host, row: &DeploymentRow) -> Result<Step, Failure> {
    // A source names its closure once it is built.
    let Some(key) = row.closure_key.as_deref() else { return building::advance(tx, host, row).await };
    let closure = select_one::<ClosureRow>(tx, "WHERE closure_key = ?", values![key]).await?;
    // A move with addresses is put in place once its source says it reaches the destination's edge.
    if let (true, Some(forward)) = (closure.is_some(), forwards::of_move(tx, &row.id).await?) {
        match forwards::gate(tx, host, &forward).await? {
            Gate::Ready => host.faults.reached("forward.reached")?,
            Gate::Waiting => return Ok(Step::Waiting),
            Gate::Failed(why) => {
                outcome::fail(tx, &host.keys, row, &forwards::unavailable(why)).await?;
                return Ok(Step::Waiting);
            }
        }
    }
    // A move with volumes is put in place once each is copied a first time.
    match copy_moves::gate_apply(tx, row).await? {
        copy_moves::Gate::Ready => {}
        copy_moves::Gate::Waiting => return Ok(Step::Waiting),
        copy_moves::Gate::Failed(error) => {
            outcome::fail(tx, &host.keys, row, &error).await?;
            return Ok(Step::Waiting);
        }
    }
    let failed = match closure {
        Some(closure) => match apply::apply(tx, host, row, &closure).await? {
            apply::Applied::Done => return Ok(Step::Again),
            apply::Applied::Waiting => return Ok(Step::Waiting),
            apply::Applied::Refused(error) => error,
        },
        None => match preparation::ensure(tx, host, row).await? {
            None => return Ok(Step::Waiting),
            Some(error) => error,
        },
    };
    outcome::fail(tx, &host.keys, row, &failed).await?;
    Ok(Step::Waiting)
}

/// Ends a deployment whose target does not answer, or never says what became of it. A move whose source is to
/// forward its addresses ends with what its source says, or does not.
async fn watch(tx: &Tx<'_>, host: &Host, row: &DeploymentRow) -> Result<Step, Failure> {
    if let Some(forward) = forwards::waits_for_source(tx, row).await? {
        match forwards::gate(tx, host, &forward).await? {
            Gate::Ready => {
                host.faults.reached("forward.in_force")?;
                outcome::forwarded(tx, host, row).await?;
            }
            Gate::Waiting => {}
            Gate::Failed(why) => outcome::fail(tx, &host.keys, row, &forwards::unavailable(why)).await?,
        }
        return Ok(Step::Waiting);
    }
    let environment: Option<EnvironmentRow> = by_id(tx, &row.environment_id).await?;
    let environment = environment.ok_or_else(|| Failure::internal("a deployment's environment is not there"))?;
    let sql = "SELECT coalesce(last_seen_at, enrolled_at) AS seen_at FROM agents WHERE target_id = ?";
    let seen: Option<i64> = match tx.get(sql, values![&row.target_id]).await? {
        Some(mut seen) => Some(seen.take("seen_at")?),
        None => None,
    };
    let patience = copy_moves::patience_from(tx, row).await?;
    let heard = seen.unwrap_or(0).max(row.status_at).max(host.started_at);
    let connected = seen.is_some_and(|seen| tx.now - seen < AGENT_CONNECTED);
    let error = if !connected && seconds_since(tx.now, heard) > TARGET_GONE_SECONDS {
        let detail = match seen {
            Some(_) => format!("the target's agent was not heard from for {} seconds", seconds_since(tx.now, heard)),
            None => "the target has no agent".to_owned(),
        };
        deployments::outcome(OutcomeCode::TargetUnreachable, detail)
    } else {
        let instance = row.start_seconds + row.drain_seconds + row.stop_seconds;
        let most = match row.status == DeploymentStatus::Applying.as_str() {
            true => APPLYING_SECONDS,
            false => instance * (environment.replicas + 1) + ROLLOUT_SPARE_SECONDS,
        };
        // A move waits for its volumes as long as their copies take, and counts from the last.
        let since = match patience {
            Some(None) => return Ok(Step::Waiting),
            Some(Some(verified)) => row.status_at.max(verified),
            None => row.status_at,
        };
        if !connected || seconds_since(tx.now, since) <= most {
            return Ok(Step::Waiting);
        }
        let detail = format!("the target's agent reported no end of it for {most} seconds");
        match row.status == DeploymentStatus::Applying.as_str() {
            true => deployments::outcome(OutcomeCode::ApplyFailed, detail),
            false => deployments::outcome(OutcomeCode::RolloutTimeout, detail),
        }
    };
    outcome::fail(tx, &host.keys, row, &error).await?;
    Ok(Step::Waiting)
}

/// A deployment whose network work is this replica's, and the token it writes under.
pub struct Claim {
    pub row: DeploymentRow,
    pub target_id: String,
}

/// Claims the network work of a deployment; `None` where another has it, or there is none.
pub async fn claim(tx: &Tx<'_>, worker: &str, id: &str, until: i64) -> Result<Option<Claim>, Failure> {
    let sql = "UPDATE deployments SET worker = ?, worker_until = ?, fencing_token = fencing_token + 1 \
               WHERE id = ? AND status = 'resolving' AND resolved_at IS NULL AND finished_at IS NULL \
               AND (worker_until IS NULL OR worker_until <= ?)";
    if tx.run(sql, values![worker, until, id, tx.now]).await? == 0 {
        return Ok(None);
    }
    let Some(row) = by_id::<DeploymentRow>(tx, id).await? else { return Ok(None) };
    let target_id = row.target_id.clone();
    Ok(Some(Claim { row, target_id }))
}

/// Keeps a claim for longer, unless it is another's by now.
pub async fn renew(tx: &Tx<'_>, claim: &Claim, until: i64) -> Result<(), Failure> {
    let sql = "UPDATE deployments SET worker_until = ? WHERE id = ? AND fencing_token = ? AND finished_at IS NULL";
    tx.run(sql, values![until, &claim.row.id, claim.row.fencing_token]).await?;
    Ok(())
}

/// Writes what the network answered, unless the deployment was ended or claimed by another meanwhile.
pub async fn write_resolved(
    tx: &Tx<'_>,
    host: &Host,
    claim: &Claim,
    resolved: &Result<Resolved, DeploymentError>,
) -> Result<(), Failure> {
    let held = "WHERE id = ? AND fencing_token = ? AND finished_at IS NULL";
    let row: Option<DeploymentRow> = select_one(tx, held, values![&claim.row.id, claim.row.fencing_token]).await?;
    let Some(row) = row else { return Ok(()) };
    let resolved = match resolved {
        Ok(resolved) => resolved,
        Err(error) => return outcome::fail(tx, &host.keys, &row, error).await,
    };
    tx.run(
        "UPDATE deployments SET runtime_json = ?, version_json = ?, archive_digest = ?, platform_json = ?, \
         closure_key = ?, runtime_digest = ?, resolved_at = ?, worker = NULL, worker_until = NULL WHERE id = ?",
        values![
            serde_json::to_string(&resolved.runtime)?,
            serde_json::to_string(&resolved.version)?,
            deployments::archive_digest_of(&resolved.version),
            serde_json::to_string(&resolved.platform)?,
            resolved.closure_key.clone(),
            &resolved.runtime_digest,
            tx.now,
            &row.id,
        ],
    )
    .await?;
    tx.wake(deployments::DEPLOYMENTS_TOPIC);
    Ok(())
}

/// What a deployment's version is prepared from, and what `telo run` is later given.
/// What a resolved version is prepared from, as an agent is told; `None` for one not resolved.
pub fn prepared_version(version: &Version) -> Option<telo_agent_protocol::PreparedVersion> {
    use telo_agent_protocol::{ArchiveVersion, OciVersion, PreparedVersion};
    match version {
        Version::Archive(version) => Some(PreparedVersion::Archive(ArchiveVersion { digest: version.digest.clone() })),
        // Deployed as the archive it was built into.
        Version::Source(version) => {
            Some(PreparedVersion::Archive(ArchiveVersion { digest: version.archive.clone()? }))
        }
        Version::Oci(version) => Some(PreparedVersion::Oci(OciVersion {
            r#ref: format!("oci://{}", version.r#ref),
            digest: version.digest.clone()?,
            pin: version.integrity.clone()?,
        })),
        Version::Other(_) => None,
    }
}

/// The version an agent says a deployment was prepared from; a published one is named by its digest.
pub fn version_of_prepared(prepared: &telo_agent_protocol::PreparedVersion) -> Version {
    use telo_agent_protocol::PreparedVersion;
    use telorun_deploy_protocol::shapes::{ArchiveVersion, OciVersion, SourceVersion};
    match prepared {
        PreparedVersion::Archive(archive) => Version::Archive(ArchiveVersion { digest: archive.digest.clone() }),
        PreparedVersion::Source(source) => Version::Source(SourceVersion { digest: source.digest.clone(), archive: None }),
        PreparedVersion::Oci(oci) => Version::Oci(OciVersion {
            r#ref: oci.r#ref.strip_prefix("oci://").unwrap_or(&oci.r#ref).to_owned(),
            version: oci.digest.clone(),
            digest: Some(oci.digest.clone()),
            integrity: Some(oci.pin.clone()),
        }),
    }
}

pub async fn prepared_of(
    tx: &Tx<'_>,
    row: &DeploymentRow,
) -> Result<Option<(telo_agent_protocol::PreparedVersion, String)>, Failure> {
    use telo_agent_protocol::{ArchiveVersion, OciVersion, PreparedVersion};
    let version: Version = serde_json::from_str(&row.version_json)?;
    let archive = |digest: String| async move {
        let archive = crate::model::archives::archive_of(tx, &row.project_id, &digest).await?;
        Ok::<_, Failure>(archive.map(|archive| (PreparedVersion::Archive(ArchiveVersion { digest }), archive.entry)))
    };
    Ok(match version {
        Version::Archive(version) => archive(version.digest).await?,
        Version::Source(version) => match version.archive {
            Some(digest) => archive(digest).await?,
            None => None,
        },
        Version::Oci(version) => match (version.digest, version.integrity) {
            (Some(digest), Some(pin)) => {
                let oci = OciVersion { r#ref: format!("oci://{}", version.r#ref), digest, pin };
                let entry = oci.reference().ok_or_else(|| {
                    Failure::internal(format!("the recorded pin '{}' is not sha256- and 64 hex digits", oci.pin))
                })?;
                Some((PreparedVersion::Oci(oci), entry))
            }
            _ => None,
        },
        Version::Other(_) => None,
    })
}
