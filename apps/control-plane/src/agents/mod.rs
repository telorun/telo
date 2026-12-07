//! `/agent/v1`: what a target's agent asks and reports, one generation at a time; and, outside every generation,
//! `/agent/docker.sh`, `/agent/install.sh` and `/agent/download/{file}`. No Node twin.

pub mod adoption;
pub mod copies;
pub mod desired;
pub mod enroll;
pub mod install;
pub mod log_batches;
pub mod observed;
pub mod transfers;

use std::sync::Arc;

use aws_lc_rs::digest::{digest, SHA256};
use telo_agent_protocol::{
    match_agent_request, match_frozen_request, parse_agent_authorization, AgentCredential, AgentRequestId,
    FrozenRequestId, ShapeError, Successor, SUCCESSOR_MEMBER,
};
use telorun_deploy_protocol::{decode_base64url, ProblemCode};

use crate::bounds::AGENT_SEEN_PRECISION;
use crate::error::Failure;
use crate::host::Host;
use crate::protocol::dispatch::unauthorized;
use crate::protocol::message::{body_failure, header, Challenge, Incoming, Outgoing};
use crate::protocol::refusal::Refusal;
use crate::random::hex;
use crate::store::records::select_one;
use crate::store::Tx;
use crate::{in_read, in_write, record, values, VERSION};

pub const AGENTS_PATH: &str = "/agent/";
/// The one generation of the agent protocol this control plane serves.
const GENERATION: &str = "v1";
/// Where a release of this control plane is published, as an agent reads it.
pub const RELEASES: &str = "oci://ghcr.io/telorun/releases/control-plane";
/// The first segments of the routes outside every generation.
const FROZEN_ROOTS: [&str; 3] = ["docker.sh", "install.sh", "download"];

record! {
    pub struct AgentRow of "agents" {
        id: String,
        target_id: String,
        secret_hash: String,
        sealing_key_json: String,
        software_version: String,
        generation: i64,
        features_json: String,
        enrollment_id: String,
        enrolled_at: i64,
        first_used_at: Option<i64>,
        last_seen_at: Option<i64>,
        observed_run: Option<String>,
        observed_sequence: Option<i64>,
    }
}

/// What is kept of an agent's secret.
pub fn secret_hash(secret: &str) -> Option<String> {
    Some(hex(digest(&SHA256, &decode_base64url(secret)?).as_ref()))
}

/// The agent a credential is of; `None` for any other, and for one revoked or replaced since.
pub async fn agent_of(tx: &Tx<'_>, id: &str, hash: &str) -> Result<Option<AgentRow>, Failure> {
    select_one(tx, "WHERE id = ? AND secret_hash = ?", values![id, hash]).await
}

/// The agent whose `Basic` credential a request carries, its use noted.
pub async fn authenticated(host: &Host, authorization: Option<&str>) -> Result<Option<AgentRow>, Failure> {
    let Some((id, secret)) = parse_agent_authorization(authorization) else { return Ok(None) };
    let Some(hash) = secret_hash(&secret) else { return Ok(None) };
    let Some(agent) = in_read!(&host.store, tx => agent_of(&tx, &id, &hash).await)? else { return Ok(None) };
    let seen = agent.last_seen_at.is_some_and(|at| host.store.now() - at < AGENT_SEEN_PRECISION);
    if agent.first_used_at.is_none() || !seen {
        in_write!(&host.store, tx => {
            let sql = "UPDATE agents SET first_used_at = coalesce(first_used_at, ?), last_seen_at = ? WHERE id = ?";
            tx.run(sql, values![tx.now, tx.now, &id]).await
        })?;
    }
    Ok(Some(agent))
}

/// What a request below `/agent/` asks for without a credential, `path` beginning after it: the
/// enrollment token where it enrolls, the agent's id and secret everywhere else.
pub fn challenge(method: &str, path: &str) -> Challenge {
    let rest = path.strip_prefix(GENERATION).and_then(|rest| rest.strip_prefix('/'));
    let enrolls = rest
        .and_then(|rest| match_agent_request(method, &format!("/{rest}")))
        .is_some_and(|(request, _)| request.credential == AgentCredential::EnrollmentToken);
    if enrolls {
        Challenge::Bearer
    } else {
        Challenge::Basic
    }
}

/// A body an agent sent that does not read, as the one entry that says where.
pub fn unread(error: ShapeError) -> Failure {
    Refusal::malformed(&error.pointer, &error.message).into()
}

/// A body of JSON, and the room it takes among those in flight.
pub async fn body_of(
    host: &Host,
    incoming: Incoming,
    limit: usize,
) -> Result<(bytes::Bytes, tokio::sync::OwnedSemaphorePermit), Failure> {
    let limit = limit as u64;
    let declared = incoming.body.size().unwrap_or(limit);
    if declared > limit {
        return Err(Refusal::malformed("/body", &format!("The body is larger than {limit} bytes.")).into());
    }
    let room = u32::try_from(declared.max(1)).unwrap_or(u32::MAX);
    let permit = Arc::clone(&host.limits.agent_bytes).try_acquire_many_owned(room).map_err(|_| Refusal::busy())?;
    let bytes = incoming.body.read_to_end(limit).await.map_err(|error| body_failure(error.failure, limit))?;
    Ok((bytes, permit))
}

/// Answers a request below `/agent/`, `path` beginning after it.
pub async fn serve(host: &Arc<Host>, incoming: Incoming, path: &str) -> Result<Outgoing, Failure> {
    let (generation, rest) = path.split_once('/').map_or((path, ""), |(generation, rest)| (generation, rest));
    let not_found = || Failure::from(Refusal::new(ProblemCode::NotFound));
    let method = incoming.head.method.as_str().to_owned();
    if FROZEN_ROOTS.contains(&generation) {
        // Outside every generation: whatever an agent of any generation, or none yet, may read.
        let (request, parameters) = match_frozen_request(&method, &format!("/{path}")).ok_or_else(not_found)?;
        return match request.id {
            FrozenRequestId::DockerScript => Box::pin(install::script(host, install::DOCKER_SCRIPT)).await,
            FrozenRequestId::InstallScript => Box::pin(install::script(host, install::INSTALL_SCRIPT)).await,
            FrozenRequestId::Download => {
                let file = parameters.get("file").cloned().ok_or_else(not_found)?;
                Box::pin(install::download(host, incoming, &file)).await
            }
        };
    }
    if generation != GENERATION {
        // Another generation's path says so, and names the release that serves the one it asked for: an
        // agent too old, or too new, learns where its successor is from it.
        let release = Successor { version: VERSION.to_owned(), reference: format!("{RELEASES}:{VERSION}") };
        let release = serde_json::to_value(release).map_err(|error| Failure::internal(error.to_string()))?;
        let refusal = Refusal::new(ProblemCode::FeatureUnsupported).with("feature", serde_json::Value::Null);
        return Err(refusal.with(SUCCESSOR_MEMBER, release).into());
    }
    let (request, parameters) = match_agent_request(&method, &format!("/{rest}")).ok_or_else(not_found)?;
    let authorization = header(&incoming.head.headers, "authorization").map(str::to_owned);
    match request.credential {
        AgentCredential::EnrollmentToken => {
            return Box::pin(enroll::enroll(host, incoming, authorization.as_deref())).await;
        }
        // The routes outside the generation judge their own.
        AgentCredential::Anonymous | AgentCredential::EnrollmentTokenOrAgent => return Err(not_found()),
        AgentCredential::Agent => {}
    }
    let agent = authenticated(host, authorization.as_deref()).await?.ok_or_else(unauthorized)?;
    let parameter = |name: &str| parameters.get(name).cloned().ok_or_else(not_found);
    match request.id {
        AgentRequestId::Enroll => Err(not_found()),
        AgentRequestId::Desired => Box::pin(desired::poll(host, incoming, agent)).await,
        AgentRequestId::Observed => Box::pin(observed::observe(host, incoming, agent)).await,
        AgentRequestId::LogBatches => Box::pin(log_batches::take(host, incoming, agent)).await,
        AgentRequestId::GetArchive => Box::pin(transfers::archive(host, incoming, agent, &parameter("digest")?)).await,
        AgentRequestId::GetClosure => Box::pin(transfers::closure(host, incoming, agent, &parameter("key")?)).await,
        AgentRequestId::PutClosure => Box::pin(transfers::store(host, incoming, agent, &parameter("key")?)).await,
        AgentRequestId::PutBuild => {
            Box::pin(transfers::store_build(host, incoming, agent, &parameter("key")?)).await
        }
        AgentRequestId::PutVolumeCopyChunk => {
            Box::pin(copies::put(host, incoming, agent, &parameter("copy")?, &parameter("n")?)).await
        }
        AgentRequestId::GetVolumeCopyChunk => {
            Box::pin(copies::get(host, incoming, agent, &parameter("copy")?, &parameter("n")?)).await
        }
    }
}
