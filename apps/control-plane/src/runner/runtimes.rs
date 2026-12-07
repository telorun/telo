//! The telo a session's apps and agent run on, had like a deployment's runtime through the control plane's mirror:
//! asked of the network with no transaction open. An app's that cannot be had refuses the request; the agent's never
//! does: it is said in the agent's status and asked for again by `tend_agents`. No Node twin.

use std::collections::BTreeMap;

use telo_sessions::directory::requests::AppSpec;
use telo_sessions::directory::Refusal as SessionRefusal;

use crate::engine::resolve::runtime_of;
use crate::error::Failure;
use crate::host::Host;
use crate::in_read;
use crate::mirror::releases::{release, ReleaseFailure};
use crate::mirror::unreleased::{self, is_unreleased};
use crate::model::sessions::{self, SessionRow};
use crate::model::telo_releases::telo_releases;
use crate::store::records::select_one;
use crate::{in_write, values};

/// The kernel a session runs.
const KERNEL: &str = "node";

/// The lease the agents' runtimes are asked for again under.
const LEASE: &str = "session-agents";

fn unavailable(app: &str, version: &str, reason: &str) -> SessionRefusal {
    let message = match version {
        "" => format!("No telo can be had for app '{app}': {reason}."),
        version => format!("telo {version} cannot be run for app '{app}': {reason}."),
    };
    SessionRefusal::new(400, "telo_version_unavailable", message)
        .with("app", app)
        .with("version", version)
        .with("reason", reason)
}

const NO_RELEASE: &str = "no telo release is known to this control plane yet";

async fn newest(host: &Host) -> Result<Option<String>, Failure> {
    in_read!(&host.store, tx => Ok(telo_releases(&tx).await?.into_iter().next().map(|row| row.version)))
}

/// The runtime of `version` as JSON, or why it cannot be had.
async fn runtime_of_version(host: &Host, version: &str) -> Result<Result<String, String>, Failure> {
    // `X+unreleased` is the configured image's, as a deployment's is; any other version a signed release.
    let obtained = match is_unreleased(version) {
        true => unreleased::release(host, version, KERNEL, None).await,
        false => release(host, version).await,
    };
    let payload = match obtained {
        Ok(payload) => payload,
        Err(ReleaseFailure::Unavailable(why)) => return Ok(Err(why)),
        Err(ReleaseFailure::Failure(failure)) => return Err(failure),
    };
    let runtime = runtime_of(&payload, KERNEL);
    if runtime.artifacts.is_empty() {
        return Ok(Err("the release publishes no runtime".to_owned()));
    }
    Ok(Ok(serde_json::to_string(&runtime)?))
}

/// Each app's runtime by its name: the release it names, the newest known for those naming none.
pub async fn resolve(host: &Host, apps: &[AppSpec]) -> Result<Result<BTreeMap<String, String>, SessionRefusal>, Failure> {
    let newest = match apps.iter().all(|app| app.telo.is_some()) {
        true => None,
        false => newest(host).await?,
    };
    let mut resolved: BTreeMap<String, String> = BTreeMap::new();
    let mut runtimes = BTreeMap::new();
    for app in apps {
        let Some(version) = app.telo.clone().or_else(|| newest.clone()) else {
            return Ok(Err(unavailable(&app.name, "", NO_RELEASE)));
        };
        if !resolved.contains_key(&version) {
            match runtime_of_version(host, &version).await? {
                Ok(runtime) => drop(resolved.insert(version.clone(), runtime)),
                Err(why) => return Ok(Err(unavailable(&app.name, &version, &why))),
            }
        }
        runtimes.insert(app.name.clone(), resolved[&version].clone());
    }
    Ok(Ok(runtimes))
}

/// The session agent's runtime, the newest known release; or the sentence saying why it cannot be had.
pub async fn resolve_agent(host: &Host) -> Result<Result<String, String>, Failure> {
    let Some(version) = newest(host).await? else {
        return Ok(Err("The agent's telo cannot be had: no telo release is known yet.".to_owned()));
    };
    Ok(runtime_of_version(host, &version)
        .await?
        .map_err(|why| format!("Telo {version}, which the agent runs on, cannot be had: {}.", why.trim().trim_end_matches('.'))))
}

/// Asks again for each live session's agent's telo that could not be had, once its pause is over; the agent is
/// asked for of its target once it is had. Beside the sessions' tend, under a lease of its own.
pub async fn tend_agents(host: &Host, holder: &str) -> Result<(), Failure> {
    use crate::store::leases::{claim, guard, release};
    let due = in_read!(&host.store, tx => sessions::agent_runtimes_due(&tx).await)?;
    if due.is_empty() {
        return Ok(());
    }
    let Some(lease) = claim(&host.store, LEASE, holder, crate::bounds::FORWARD_LEASE).await? else {
        return Ok(());
    };
    for (id, name) in due {
        let had = resolve_agent(host).await?;
        in_write!(&host.store, tx => {
            guard(&tx, &lease).await?;
            let row: Option<SessionRow> = select_one(&tx, "WHERE id = ?", values![&id]).await?;
            // Asked for anew, or another agent named, meanwhile: that is its own.
            let Some(row) = row.filter(|row| row.agent_name.as_deref() == Some(name.as_str()) && row.agent_runtime_json.is_none()) else {
                return Ok(());
            };
            sessions::agent_runtime_had(&tx, host, &row, had.clone()).await
        })?;
    }
    release(&host.store, &lease).await
}
