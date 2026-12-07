//! Source versions: built by an agent into an application archive once per project and release, then deployed
//! as that archive is. No Node twin.

use telo_agent_protocol::{
    closure_key, ArchiveVersion as PreparedArchive, ClosureIdentity, ClosurePlatform, PreparedVersion,
    SourceVersion as PreparedSource,
};
use telorun_deploy_protocol::shapes::{SourceVersion, Version};

use super::steps::Step;
use super::{outcome, preparation};
use crate::bounds::{DEPLOY_CONTRACT, SOURCE_CONTRACT};
use crate::error::Failure;
use crate::host::Host;
use crate::model::builds::{built, Build};
use crate::model::deployments::DEPLOYMENTS_TOPIC;
use crate::model::rows::DeploymentRow;
use crate::store::Tx;
use crate::values;

/// The source a deployment is still to be built from; `None` once it names its archive.
pub fn unbuilt(row: &DeploymentRow) -> Result<Option<SourceVersion>, Failure> {
    Ok(match serde_json::from_str::<Version>(&row.version_json)? {
        Version::Source(source) if source.archive.is_none() => Some(source),
        _ => None,
    })
}

fn platform_of(row: &DeploymentRow) -> Result<(ClosurePlatform, &str), Failure> {
    let lacking = || Failure::internal("a resolved deployment names no platform or runtime");
    let platform = serde_json::from_str(row.platform_json.as_deref().ok_or_else(lacking)?)?;
    Ok((platform, row.runtime_digest.as_deref().ok_or_else(lacking)?))
}

/// The key a deployment's source is built under: a closure's key over the source, by the generation that builds.
pub fn build_key(row: &DeploymentRow, source: &str) -> Result<String, Failure> {
    let (platform, runtime) = platform_of(row)?;
    let version = PreparedVersion::Source(PreparedSource { digest: source.to_owned() });
    Ok(closure_key(&ClosureIdentity { version: &version, runtime, platform: &platform, contract: SOURCE_CONTRACT }))
}

/// Whether a deployment is waiting for the build of `key`.
pub fn waits_for(row: &DeploymentRow, key: &str) -> Result<bool, Failure> {
    Ok(match unbuilt(row)? {
        Some(source) => row.runtime_digest.is_some() && build_key(row, &source.digest)? == key,
        None => false,
    })
}

/// Takes a deployment whose source is not built yet a step on: it is deployed as the archive built from its source
/// where there is one, and has an agent build it where there is not.
pub async fn advance(tx: &Tx<'_>, host: &Host, row: &DeploymentRow) -> Result<Step, Failure> {
    let Some(source) = unbuilt(row)? else {
        return Err(Failure::internal("a resolved deployment names no closure"));
    };
    let build = Build { project: &row.project_id, source: &source.digest, telo: &row.telo, kernel: &row.kernel };
    if let Some(archive) = built(tx, &build).await? {
        take_archive(tx, row, source, archive).await?;
        return Ok(Step::Again);
    }
    let key = build_key(row, &source.digest)?;
    match preparation::ensure_build(tx, host, row, &source.digest, &key).await? {
        None => Ok(Step::Waiting),
        Some(error) => {
            outcome::fail(tx, &host.keys, row, &error).await?;
            Ok(Step::Waiting)
        }
    }
}

/// Records the archive a deployment's source was built into, and the closure that archive is prepared as.
async fn take_archive(tx: &Tx<'_>, row: &DeploymentRow, source: SourceVersion, archive: String) -> Result<(), Failure> {
    let (platform, runtime) = platform_of(row)?;
    let version = PreparedVersion::Archive(PreparedArchive { digest: archive.clone() });
    let contract = u64::try_from(DEPLOY_CONTRACT).unwrap_or(1);
    let key = closure_key(&ClosureIdentity { version: &version, runtime, platform: &platform, contract });
    let version = Version::Source(SourceVersion { archive: Some(archive.clone()), ..source });
    let sql = "UPDATE deployments SET version_json = ?, archive_digest = ?, closure_key = ? WHERE id = ?";
    tx.run(sql, values![serde_json::to_string(&version)?, &archive, &key, &row.id]).await?;
    tx.wake(DEPLOYMENTS_TOPIC);
    Ok(())
}
