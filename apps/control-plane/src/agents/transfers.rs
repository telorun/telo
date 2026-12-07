//! Archives to prepare and sources to build from, closures and built archives: read by the agents they are for,
//! stored by whoever was given the work first. No Node twin.

use std::sync::Arc;

use serde_json::Value;
use telo_agent_protocol::{
    parse_fencing_token, BuildStored, ClosurePlatform, ClosureStored, PreparedVersion, Runtime, ARCHIVE_DIGEST_HEADER,
    CLOSURE_DIGEST_HEADER, CLOSURE_MEDIA_TYPE, FENCING_TOKEN_HEADER,
};
use telorun_application_archive::{ArchiveEvent, ArchiveReader, UnpackOptions, APPLICATION_BOUNDS, CLOSURE_BOUNDS};
use telorun_deploy_protocol::shapes::{Role, TargetGrant};
use telorun_deploy_protocol::{ProblemCode, ARCHIVE_MEDIA_TYPE, SOURCE_MEDIA_TYPE};
use telorun_http_transport::http::header::{ACCEPT_RANGES, CONTENT_LENGTH, CONTENT_RANGE, CONTENT_TYPE};
use telorun_http_transport::IncomingBody;

use super::AgentRow;
use crate::blobs::{BlobWriter, ByteRange};
use crate::bounds::{ARCHIVE_KEPT, CLOSURE_DOCUMENT_BYTES};
use crate::engine::preparation::{complete, names_archive, warnings_of};
use crate::error::Failure;
use crate::host::Host;
use crate::model::application::Application;
use crate::model::archives::{
    archive_of, archive_refusal, blob_failure, blob_key_of, cut_off, discard_blob, keep_until_named, record,
    source_archive_of, verified as verified_archive, Hasher, Profile,
};
use crate::model::builds::{built, record_build, Build};
use crate::model::placements::target_by_id;
use crate::model::publication::{previous_healthy, publish_environment, wanted_deployment};
use crate::model::rows::{ClosureRow, DeploymentRow, EnvironmentRow, PreparationRow};
use crate::protocol::message::{held, Incoming, Outgoing};
use crate::protocol::range::range_of;
use crate::protocol::refusal::Refusal;
use crate::random::random_hex;
use crate::sealing::data_keys::DataKeys;
use crate::store::records::{by_id, insert, select, select_one};
use crate::store::Tx;
use crate::{in_read, in_write, values};

fn not_found() -> Refusal {
    Refusal::new(ProblemCode::NotFound)
}

/// Sends a blob, or the one range asked for.
async fn sent(
    host: &Host,
    range: Option<&str>,
    blob_key: &str,
    bytes: i64,
    media_type: &'static str,
) -> Result<Outgoing, Failure> {
    let download = Arc::clone(&host.limits.downloads).try_acquire_owned().map_err(|_| Refusal::busy())?;
    let size = u64::try_from(bytes).unwrap_or(0);
    let range = range.and_then(|header| range_of(header, size));
    let body = host.blobs.get(blob_key, range).await.map_err(blob_failure)?;
    let body = body.ok_or_else(|| Failure::internal(format!("the blob {blob_key} is gone")))?;
    let answer = Outgoing::empty(if range.is_some() { 206 } else { 200 })
        .header(CONTENT_TYPE, media_type)
        .header(ACCEPT_RANGES, "bytes")
        .header(CONTENT_LENGTH, range.map_or(size, ByteRange::length).to_string())
        .body(held(body, download));
    Ok(match range {
        Some(ByteRange { start, end }) => answer.header(CONTENT_RANGE, format!("bytes {start}-{end}/{size}")),
        None => answer,
    })
}

/// The bytes of an archive a preparation of the agent's names.
pub async fn archive(host: &Arc<Host>, incoming: Incoming, agent: AgentRow, digest: &str) -> Result<Outgoing, Failure> {
    let range = incoming.header("range").map(str::to_owned);
    drop(incoming);
    let archive = in_read!(&host.store, tx => {
        let project = names_archive(&tx, &agent.target_id, digest).await?.ok_or_else(not_found)?;
        if let Some(archive) = archive_of(&tx, &project, digest).await? {
            return Ok(Some((archive.blob_key, archive.bytes, ARCHIVE_MEDIA_TYPE)));
        }
        let source = source_archive_of(&tx, &project, digest).await?;
        Ok(source.map(|source| (source.blob_key, source.bytes, SOURCE_MEDIA_TYPE)))
    })?;
    let (blob_key, bytes, media_type) = archive.ok_or_else(not_found)?;
    sent(host, range.as_deref(), &blob_key, bytes, media_type).await
}

fn built_answer(key: &str, digest: &str, is_this: bool) -> Result<Outgoing, Failure> {
    let answer = BuildStored { key: key.to_owned(), digest: digest.to_owned(), stored: is_this };
    Outgoing::json(if is_this { 201 } else { 200 }, &answer)
}

/// What a build preparation builds, for whom and by what.
struct Building {
    project: String,
    source: String,
    telo: String,
    kernel: String,
}

impl Building {
    fn of(row: &PreparationRow) -> Result<Self, Failure> {
        let not_a_build = || not_found().detail("The key names no build of a source.");
        let PreparedVersion::Source(source) = serde_json::from_str(&row.version_json)? else {
            return Err(not_a_build().into());
        };
        let runtime: Runtime = serde_json::from_str(&row.runtime_json)?;
        let project = row.archive_project_id.clone().ok_or_else(not_a_build)?;
        Ok(Self { project, source: source.digest, telo: runtime.telo, kernel: runtime.kernel })
    }

    fn build(&self) -> Build<'_> {
        Build { project: &self.project, source: &self.source, telo: &self.telo, kernel: &self.kernel }
    }
}

/// Stores the application archive a source was built into, by the agent the build was given to: the project
/// keeps it as an archive, and every deployment of that source on that release takes it from then on.
pub async fn store_build(host: &Arc<Host>, incoming: Incoming, agent: AgentRow, key: &str) -> Result<Outgoing, Failure> {
    let _upload = Arc::clone(&host.limits.uploads).try_acquire_owned().map_err(|_| Refusal::busy())?;
    let token = parse_fencing_token(incoming.header(FENCING_TOKEN_HEADER))
        .and_then(|token| i64::try_from(token).ok())
        .ok_or_else(|| Refusal::malformed("/header/telo-fencing-token", "is no fencing token"))?;
    let digest = incoming.header(ARCHIVE_DIGEST_HEADER).map(str::to_owned).unwrap_or_default();
    if !is_digest(&digest) {
        let message = "is not sha256: and 64 lowercase hex digits";
        return Err(Refusal::malformed("/header/telo-archive-digest", message).into());
    }
    let building = in_read!(&host.store, tx => {
        let preparation = given(&tx, &agent, key, token).await?;
        let building = Building::of(&preparation)?;
        let held = built(&tx, &building.build()).await?;
        Ok((building, held))
    })?;
    // One built already is the source's: this one is discarded.
    let (building, held) = building;
    if let Some(held) = held {
        return built_answer(key, &held, false);
    }
    let source = incoming.body.limited(APPLICATION_BOUNDS.max_compressed_bytes);
    let blob_key = blob_key_of(&building.project, &digest)?;
    keep_until_named(&host.store, &blob_key).await?;
    let mut writer = host.blobs.begin(&blob_key, source.size()).await.map_err(blob_failure)?;
    let result = verified_archive(&digest, source, Some(&mut writer), Profile::Application).await?;
    let bytes = writer.finish().await.map_err(blob_failure)?;
    let (stored, is_this) = in_write!(&host.store, tx => {
        if let Some(held) = built(&tx, &building.build()).await? {
            discard_blob(&tx, &blob_key).await?;
            return Ok((held, false));
        }
        drop(given(&tx, &agent, key, token).await?);
        // The project may hold that archive already, uploaded or built by another release.
        if !record(&tx, (&building.project, &digest), &blob_key, bytes, &result).await? {
            discard_blob(&tx, &blob_key).await?;
        }
        record_build(&tx, &building.build(), &digest).await?;
        complete(&tx, key).await?;
        Ok((digest.clone(), true))
    })?;
    built_answer(key, &stored, is_this)
}

fn is_digest(text: &str) -> bool {
    text.strip_prefix("sha256:")
        .is_some_and(|hex| hex.len() == 64 && hex.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f')))
}

/// Whether what a target is wanted to hold names a closure.
async fn names_closure(tx: &Tx<'_>, target: &str, key: &str) -> Result<bool, Failure> {
    let prepared = "SELECT 1 AS found FROM preparations WHERE target_id = ? AND closure_key = ?";
    Ok(tx.exists(prepared, values![target, key]).await? || !deployed_with(tx, target, key).await?.is_empty())
}

/// The deployments of a target, wanted, serving or retained, whose closure is that of `key`.
async fn deployed_with(tx: &Tx<'_>, target: &str, key: &str) -> Result<Vec<DeploymentRow>, Failure> {
    let rest = "WHERE target_id = ? AND deleted_at IS NULL AND id IN \
                (SELECT environment_id FROM deployments WHERE closure_key = ?) ORDER BY id";
    let mut found = Vec::new();
    for environment in select::<EnvironmentRow>(tx, rest, values![target, key]).await? {
        let wanted = wanted_deployment(tx, &environment).await?;
        let previous = previous_healthy(tx, &environment).await?;
        let current = match &environment.current_deployment_id {
            Some(id) => by_id::<DeploymentRow>(tx, id).await?,
            None => None,
        };
        let named = [wanted, previous, current].into_iter().flatten();
        found.extend(named.filter(|row| row.closure_key.as_deref() == Some(key)));
    }
    // What moves an environment here from another target.
    let moving = "WHERE target_id = ? AND closure_key = ? AND finished_at IS NULL AND environment_id IN \
                  (SELECT id FROM environments WHERE target_id <> ?) ORDER BY id";
    found.extend(select::<DeploymentRow>(tx, moving, values![target, key, target]).await?);
    Ok(found)
}

pub async fn closure(host: &Arc<Host>, incoming: Incoming, agent: AgentRow, key: &str) -> Result<Outgoing, Failure> {
    let range = incoming.header("range").map(str::to_owned);
    drop(incoming);
    let closure = in_read!(&host.store, tx => {
        if !names_closure(&tx, &agent.target_id, key).await? {
            return Err(not_found().into());
        }
        select_one::<ClosureRow>(&tx, "WHERE closure_key = ?", values![key]).await
    })?;
    let closure = closure.ok_or_else(not_found)?;
    sent(host, range.as_deref(), &closure.blob_key, closure.bytes, CLOSURE_MEDIA_TYPE).await
}

fn fenced(current: Option<i64>) -> Refusal {
    Refusal::new(ProblemCode::VersionMismatch)
        .detail("The preparation is not this agent's by this token.")
        .with("currentVersion", current)
}

/// The preparation of a key, given to this agent by this token.
async fn given(tx: &Tx<'_>, agent: &AgentRow, key: &str, token: i64) -> Result<PreparationRow, Failure> {
    let target = target_by_id(tx, &agent.target_id).await?.ok_or_else(not_found)?;
    let grants: Vec<TargetGrant> = serde_json::from_str(&target.grants_json)?;
    if !grants.contains(&TargetGrant::Prepare) {
        let refusal =
            Refusal::new(ProblemCode::InsufficientRole).detail("The agent holds no grant to prepare versions.");
        return Err(refusal.with("requiredRole", Role::Admin.as_str()).with("stageId", Value::Null).into());
    }
    let row: Option<PreparationRow> = select_one(tx, "WHERE closure_key = ?", values![key]).await?;
    let row = row.ok_or_else(|| fenced(None))?;
    if row.agent_id.as_ref() != Some(&agent.id) || row.fencing_token != token {
        return Err(fenced(Some(row.fencing_token)).into());
    }
    Ok(row)
}

async fn stored(tx: &Tx<'_>, key: &str) -> Result<Option<ClosureRow>, Failure> {
    select_one(tx, "WHERE closure_key = ?", values![key]).await
}

fn answer(closure: &ClosureRow, is_this: bool) -> Result<Outgoing, Failure> {
    let status = if is_this { 201 } else { 200 };
    let answer = ClosureStored { key: closure.closure_key.clone(), digest: closure.digest.clone(), stored: is_this };
    Outgoing::json(status, &answer)
}

/// What a closure is held to: a preparation's, or what a deployment recorded of the closure it lacks.
enum Asked {
    Preparation(i64, Box<PreparationRow>),
    Missing(Box<DeploymentRow>),
}

/// The deployment of the agent's that names a closure the store lacks, held to the digest it names.
async fn missing(tx: &Tx<'_>, agent: &AgentRow, key: &str, digest: &str) -> Result<DeploymentRow, Failure> {
    let named = deployed_with(tx, &agent.target_id, key).await?;
    let Some(row) = named.into_iter().find(|row| row.deployed_json.is_some()) else {
        let refusal = Refusal::new(ProblemCode::VersionMismatch)
            .detail("Nothing this agent runs or keeps names that closure.")
            .with("currentVersion", Value::Null);
        return Err(refusal.into());
    };
    if row.closure_digest.as_deref() != Some(digest) {
        let refusal = Refusal::new(ProblemCode::ArchiveDigestMismatch)
            .detail("The closure is not the one its deployment names.")
            .error("/header/telo-closure-digest", ProblemCode::ArchiveDigestMismatch.as_str(), "is another digest");
        return Err(refusal.into());
    }
    Ok(row)
}

pub async fn store(host: &Arc<Host>, incoming: Incoming, agent: AgentRow, key: &str) -> Result<Outgoing, Failure> {
    let _upload = Arc::clone(&host.limits.uploads).try_acquire_owned().map_err(|_| Refusal::busy())?;
    // Without one, it is a closure one of the agent's deployments names and the store lacks.
    let token = match incoming.header(FENCING_TOKEN_HEADER) {
        None => None,
        given => Some(
            parse_fencing_token(given)
                .and_then(|token| i64::try_from(token).ok())
                .ok_or_else(|| Refusal::malformed("/header/telo-fencing-token", "is no fencing token"))?,
        ),
    };
    let digest = incoming.header(CLOSURE_DIGEST_HEADER).map(str::to_owned).unwrap_or_default();
    let is_digest = digest
        .strip_prefix("sha256:")
        .is_some_and(|hex| hex.len() == 64 && hex.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f')));
    if !is_digest {
        let message = "is not sha256: and 64 lowercase hex digits";
        return Err(Refusal::malformed("/header/telo-closure-digest", message).into());
    }
    // One stored already answers even a token that is not this agent's any more: it is the key's.
    let held = in_read!(&host.store, tx => stored(&tx, key).await)?;
    if let Some(held) = held {
        return answer(&held, false);
    }
    let asked = in_read!(&host.store, tx => match token {
        Some(token) => {
            let preparation = given(&tx, &agent, key, token).await?;
            // A build stores an archive, at its own route.
            if matches!(serde_json::from_str(&preparation.version_json)?, PreparedVersion::Source(_)) {
                return Err(not_found().detail("The key names the build of a source, not a closure.").into());
            }
            Ok(Asked::Preparation(token, Box::new(preparation)))
        }
        None => Ok(Asked::Missing(Box::new(missing(&tx, &agent, key, &digest).await?))),
    })?;
    let source = incoming.body.limited(CLOSURE_BOUNDS.max_compressed_bytes);
    let blob_key = format!("closures/{}", random_hex()?);
    in_write!(&host.store, tx => {
        let garbage = values![&blob_key, tx.now + ARCHIVE_KEPT];
        tx.run("INSERT INTO blob_garbage (blob_key, delete_after) VALUES (?, ?)", garbage).await
    })?;
    let mut writer = host.blobs.begin(&blob_key, source.size()).await.map_err(blob_failure)?;
    let upload = verified(&digest, source, &mut writer).await?;
    let bytes = writer.finish().await.map_err(blob_failure)?;
    host.faults.reached("closure.kept")?;
    let document = match &asked {
        Asked::Preparation(_, preparation) => {
            let wanted = Wanted {
                runtime_json: &preparation.runtime_json,
                platform_json: &preparation.platform_json,
                entry: &preparation.entry,
            };
            document_of(&upload.document, &wanted)?
        }
        Asked::Missing(row) => recorded_document(&upload.document, row)?,
    };
    let platform_json = match &asked {
        Asked::Preparation(_, preparation) => preparation.platform_json.clone(),
        Asked::Missing(row) => row.platform_json.clone().unwrap_or_default(),
    };
    let count = |number: u64| i64::try_from(number).unwrap_or(i64::MAX);
    let outcome = in_write!(&host.store, tx => {
        if let Some(held) = stored(&tx, key).await? {
            // Another agent's was first: this one is discarded, and the one stored is used.
            discard_blob(&tx, &blob_key).await?;
            return Ok((held, false));
        }
        match &asked {
            Asked::Preparation(token, _) => drop(given(&tx, &agent, key, *token).await?),
            Asked::Missing(_) => drop(missing(&tx, &agent, key, &digest).await?),
        }
        let row = ClosureRow {
            closure_key: key.to_owned(),
            digest: digest.clone(),
            blob_key: blob_key.clone(),
            bytes: count(bytes),
            unpacked_bytes: count(upload.unpacked_bytes),
            files: count(upload.entries),
            telo: document.telo.clone(),
            kernel: document.kernel.clone(),
            platform_json: platform_json.clone(),
            entry: document.entry.clone(),
            application_json: document.application.clone(),
            inputs_json: document.inputs.clone(),
            needs_json: document.needs.clone(),
            warnings_json: document.warnings.clone(),
            stored_at: tx.now,
        };
        insert(&tx, &row, "").await?;
        tx.run("DELETE FROM blob_garbage WHERE blob_key = ?", values![&blob_key]).await?;
        complete(&tx, key).await?;
        publish_holders(&tx, &host.keys, key).await?;
        Ok((row, true))
    })?;
    answer(&outcome.0, outcome.1)
}

struct Upload {
    document: Vec<u8>,
    entries: u64,
    unpacked_bytes: u64,
}

/// Reads a closure to its end, handing its bytes on while they are verified, the last only once the whole is
/// known good. Of its files `closure.json` alone is looked at.
async fn verified(digest: &str, mut source: IncomingBody, writer: &mut BlobWriter) -> Result<Upload, Failure> {
    let options = UnpackOptions { expected_digest: digest.to_owned(), links: true, bounds: None };
    let mut reader = ArchiveReader::<Hasher>::new(options);
    let mut document = DocumentReader::default();
    let mut held_back: Option<bytes::Bytes> = None;
    while let Some(chunk) = source.chunk().await.map_err(|error| cut_off(error.failure))? {
        document.read(&mut reader, &chunk)?;
        if let Some(before) = held_back.replace(chunk) {
            writer.write(before).await.map_err(blob_failure)?;
        }
        // Verifying is work of this thread; the others get their turns between two pieces.
        tokio::task::yield_now().await;
    }
    let result = reader.finish().map_err(archive_refusal)?;
    if let Some(last) = held_back {
        writer.write(last).await.map_err(blob_failure)?;
    }
    Ok(Upload { document: document.bytes, entries: result.entries, unpacked_bytes: result.unpacked_bytes })
}

/// `closure.json`, as it passes.
#[derive(Default)]
struct DocumentReader {
    inside: bool,
    bytes: Vec<u8>,
}

impl DocumentReader {
    fn read(&mut self, reader: &mut ArchiveReader<Hasher>, chunk: &[u8]) -> Result<(), Failure> {
        let mut input = chunk;
        loop {
            match reader.next_event(&mut input).map_err(archive_refusal)? {
                ArchiveEvent::NeedInput {} => return Ok(()),
                ArchiveEvent::File { path, .. } => self.inside = path == "closure.json",
                ArchiveEvent::Data(bytes) if self.inside => {
                    if self.bytes.len() + bytes.len() > CLOSURE_DOCUMENT_BYTES {
                        return Err(no_closure("its closure.json is too large").into());
                    }
                    self.bytes.extend_from_slice(bytes);
                }
                ArchiveEvent::FileEnd => self.inside = false,
                ArchiveEvent::Data(_) | ArchiveEvent::Link { .. } => {}
            }
        }
    }
}

fn no_closure(why: &str) -> Refusal {
    Refusal::unprocessable("/body", &format!("is not the closure that was asked for: {why}"))
}

struct Document {
    telo: String,
    kernel: String,
    entry: String,
    application: String,
    inputs: String,
    needs: String,
    warnings: String,
}

/// What a closure was asked for: by a preparation, or as a deployment recorded it.
struct Wanted<'a> {
    runtime_json: &'a str,
    platform_json: &'a str,
    entry: &'a str,
}

/// What `closure.json` says, held to what a deployment recorded of the closure, its contract included.
fn recorded_document(bytes: &[u8], row: &DeploymentRow) -> Result<Document, Failure> {
    let lacking = || Failure::internal("a deployment that names a closure recorded nothing of it");
    let deployed: Deployed = serde_json::from_str(row.deployed_json.as_deref().ok_or_else(lacking)?)?;
    let wanted = Wanted {
        runtime_json: row.runtime_json.as_deref().ok_or_else(lacking)?,
        platform_json: row.platform_json.as_deref().ok_or_else(lacking)?,
        entry: &deployed.entry,
    };
    let document = document_of(bytes, &wanted)?;
    let recorded = |json: Option<&str>| json.map(serde_json::from_str::<Value>).transpose();
    let same = [
        (&document.application, row.application_json.as_deref()),
        (&document.inputs, row.inputs_json.as_deref()),
        (&document.needs, row.needs_json.as_deref()),
    ]
    .into_iter()
    .map(|(told, was)| Ok::<_, Failure>(Some(serde_json::from_str::<Value>(told)?) == recorded(was)?))
    .collect::<Result<Vec<bool>, Failure>>()?;
    if same.contains(&false) {
        return Err(no_closure("its closure.json declares another application than its deployment recorded").into());
    }
    Ok(document)
}

/// What a recorded deployment says of its closure's entry.
#[derive(serde::Deserialize)]
struct Deployed {
    entry: String,
}

/// Sends again every environment that names a closure now stored, so that its agents learn it is there.
async fn publish_holders(tx: &Tx<'_>, keys: &DataKeys, key: &str) -> Result<(), Failure> {
    let sql = "SELECT id FROM environments WHERE deleted_at IS NULL AND desired_generation > 0 AND id IN \
               (SELECT environment_id FROM deployments WHERE closure_key = ?) ORDER BY id";
    for mut row in tx.all(sql, values![key]).await? {
        publish_environment(tx, keys, &row.take::<String>("id")?).await?;
    }
    Ok(())
}

/// What `closure.json` says, held to what was asked for.
fn document_of(bytes: &[u8], wanted: &Wanted<'_>) -> Result<Document, Failure> {
    let document: Value =
        serde_json::from_slice(bytes).map_err(|_| no_closure("it holds no closure.json that reads"))?;
    if document["format"] != 1 {
        return Err(no_closure("its closure.json is of another format").into());
    }
    let platform: ClosurePlatform = serde_json::from_value(document["platform"].clone())
        .map_err(|_| no_closure("its closure.json names no platform"))?;
    let runtime: Value = serde_json::from_str(wanted.runtime_json)?;
    let platform_wanted: ClosurePlatform = serde_json::from_str(wanted.platform_json)?;
    // An unreleased image that is not the build its deployment names prepares as itself.
    if document["telo"] != runtime["telo"] {
        let telo = |value: &Value| value.as_str().map_or_else(|| value.to_string(), str::to_owned);
        let (prepared, deployed) = (telo(&document["telo"]), telo(&runtime["telo"]));
        let why = format!("its closure.json is of telo {prepared}, and its deployment of telo {deployed}");
        return Err(no_closure(&why).into());
    }
    let same = document["kernel"] == runtime["kernel"] && platform == platform_wanted && document["entry"] == wanted.entry;
    if !same {
        return Err(no_closure("its closure.json is of another kernel, platform or entry").into());
    }
    let application = &document["application"];
    let named = application["name"].as_str().is_some_and(|name| (1..=256).contains(&name.chars().count()));
    if !named {
        return Err(no_closure("its closure.json names no application").into());
    }
    Application::read(document["inputs"].clone(), document["needs"].clone())
        .map_err(|why| no_closure(&format!("in its closure.json, {why}")))?;
    let text = |member: &str| document[member].as_str().unwrap_or_default().to_owned();
    Ok(Document {
        telo: text("telo"),
        kernel: text("kernel"),
        entry: text("entry"),
        application: application.to_string(),
        inputs: document["inputs"].to_string(),
        needs: document["needs"].to_string(),
        warnings: warnings_of(&document).to_string(),
    })
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn a_closure_of_another_telo_than_its_deployment_s_is_refused_naming_both() {
        let platform = json!({ "os": "linux", "arch": "amd64", "libc": "gnu", "abi": "node-137" });
        let closure = |telo: &str| {
            json!({
                "format": 1, "telo": telo, "kernel": "node", "platform": platform, "entry": "app/telo.yaml",
                "application": { "name": "Shop" },
                "inputs": { "variables": [], "secrets": [], "ports": [] },
                "needs": { "needs": [], "applications": [] },
                "warnings": [],
            })
            .to_string()
        };
        let runtime =
            json!({ "telo": "0.150.0+unreleased", "kernel": "node", "artifacts": [] }).to_string();
        let platform = platform.to_string();
        let wanted = Wanted {
            runtime_json: &runtime,
            platform_json: &platform,
            entry: "app/telo.yaml",
        };
        assert!(document_of(closure("0.150.0+unreleased").as_bytes(), &wanted).is_ok());
        let Err(Failure::Refused(refusal)) =
            document_of(closure("0.151.0+unreleased").as_bytes(), &wanted)
        else {
            panic!("a closure of another telo is taken");
        };
        let errors = refusal
            .document()
            .problem
            .errors
            .clone()
            .unwrap_or_default();
        let said = errors
            .first()
            .map(|error| error.message.as_str())
            .unwrap_or_default();
        assert!(
            said.contains("its closure.json is of telo 0.151.0+unreleased, and its deployment of telo 0.150.0+unreleased"),
            "{said}"
        );
    }
}
