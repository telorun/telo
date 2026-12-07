//! Making a closure on a machine: what is prepared is fetched and verified, prepared by its own release
//! where it can reach nothing but the mirror, packed as something nobody vouches for, and stored. No Node
//! twin.

use std::fs::File;
use std::io::{self, BufWriter, Read, Write};
use std::path::{Path, PathBuf};

use bytes::Bytes;
use serde::Deserialize;
use serde_json::{Map, Value};
use telo_agent_protocol::bounds::{CLOSURE_BYTES, DIAGNOSTICS, DIAGNOSTIC_CHARACTERS};
use telo_agent_protocol::{
    ApplicationContract, ClosureReference, Diagnostic, Outcome, PreparationRefusal, PreparedVersion,
    PresentPreparation, SourceVersion, StoredClosure,
};
use telorun_application_archive::{PackResult, UnpackResult, APPLICATION_BOUNDS};
use telorun_deploy_protocol::OutcomeCode;
use telorun_http_transport::Body;
use tokio::time::{sleep, timeout};

use super::closures::{contract_of, download, MaterialError, Named};
use super::environment::CLOSURE_ROOT;
use super::instances::{EngineError, LoopbackPreparation, PreparationEnd, PreparationSpec};
use super::subnets::Subnet;
use super::tree::{give, open_below, open_root, pack, unpack, unpack_source, verify_application, TreeError};
use super::owners::Workload;
use super::Machine;
use crate::bounds::{PREPARATION_TOKEN_BYTES, TRANSFER_TRIES};
use crate::random::random_hex;
use crate::control_plane::{Backoff, CallError};
use crate::driver::{outcome, PreparationFailure, Prepared, Session};
use crate::files::{blocking, private_directory, remove_file, remove_tree};
use crate::relay::{Onward, Serving};

/// The generation of the deploy contract this agent prepares by, and builds a source by.
const CONTRACT: u64 = 1;
const SOURCE_CONTRACT: u64 = 2;
/// Where a source's build is written, in the preparation's tree.
const BUILT: &str = "out";
/// Where a source is unpacked, in the preparation's tree: its files lie below `src/` there.
const SOURCE: &str = "source";
/// What a preparation reaches its one way out as.
const WAY_OUT_HOST: &str = "mirror";
const WAY_OUT_PORT: u16 = 5000;

impl PreparationFailure {
    fn new(message: &str, detail: impl Into<String>, again: bool) -> Self {
        Self {
            outcome: Box::new(outcome(OutcomeCode::PreparationFailed, message, Some(detail.into()))),
            diagnostics: Vec::new(),
            refusals: Vec::new(),
            again,
        }
    }

    /// It may go better another time.
    fn later(detail: impl Into<String>) -> Self {
        Self::new("The version could not be prepared now.", detail, true)
    }

    fn refused(detail: impl Into<String>) -> Self {
        Self::new("The version could not be prepared.", detail, false)
    }
}

impl From<EngineError> for PreparationFailure {
    fn from(error: EngineError) -> Self {
        match error {
            EngineError::Unavailable(why) => Self::later(why),
            EngineError::Refused(why) => Self::refused(why),
        }
    }
}

impl From<MaterialError> for PreparationFailure {
    fn from(error: MaterialError) -> Self {
        match error {
            MaterialError::Unavailable(why) => Self::later(why),
            MaterialError::Refused(why) | MaterialError::Unsupported(why) => Self::refused(why),
        }
    }
}

impl From<TreeError> for PreparationFailure {
    fn from(error: TreeError) -> Self {
        MaterialError::from(error).into()
    }
}

impl From<io::Error> for PreparationFailure {
    fn from(error: io::Error) -> Self {
        Self::later(error.to_string())
    }
}

/// `telo deploy prepare`'s document, and `telo deploy build`'s.
#[derive(Debug, Deserialize)]
struct Document {
    contract: u64,
    ok: bool,
    #[serde(default)]
    diagnostics: Vec<Map<String, Value>>,
    #[serde(default)]
    refusals: Vec<Map<String, Value>>,
    /// A build's archive.
    #[serde(default)]
    archive: Option<BuiltArchive>,
}

/// The archive a build says it wrote.
#[derive(Debug, Clone, Deserialize)]
pub(crate) struct BuiltArchive {
    pub(crate) file: String,
    pub(crate) digest: String,
}

/// A directory of one preparation, gone with it however it ends, and what goes with it.
struct Room<'a> {
    machine: &'a Machine,
    id: String,
    directory: PathBuf,
}

impl Drop for Room<'_> {
    fn drop(&mut self) {
        self.machine.preparation_subnets.borrow_mut().remove(&self.id);
        let directory = std::mem::take(&mut self.directory);
        // What cannot be removed now is removed as the agent starts again.
        tokio::task::spawn_blocking(move || {
            if let Err(error) = remove_tree(&directory) {
                tracing::warn!(error = %error, "what a preparation left cannot be removed");
            }
        });
    }
}

pub async fn prepare(machine: &Machine, item: &PresentPreparation) -> Result<Prepared, PreparationFailure> {
    let wanted = if matches!(item.version, PreparedVersion::Source(_)) { SOURCE_CONTRACT } else { CONTRACT };
    if item.contract != wanted {
        let detail = format!("this agent asks generation {wanted} of the deploy contract of a version of this kind");
        return Err(PreparationFailure::refused(detail));
    }
    let session = machine.session()?;
    let (room, directory, tree) = workspace(machine, item).await?;
    let root = root_of(machine, &tree);
    let _fetching = machine.fetches();
    let runtime = machine.instances.load_runtime(&session, &item.runtime).await?;
    if let PreparedVersion::Source(source) = &item.version {
        return build(machine, &session, item, source, runtime, (&directory, &tree), &root).await.map(|closure| {
            drop(room);
            Prepared { closure, contract: None }
        });
    }
    let entry = fetch(&session, item, &directory, &tree, &root).await?;
    machine.faults.reached("preparation.fetched").await;
    let user = machine.owner(Workload::Preparation, &item.id).await?;
    let given = tree.clone();
    blocking(move || give(&given, user)).await?;
    let end = run(machine, &session, item, runtime, prepare_arguments(item, &entry, &root), &directory, &tree, user, &root).await?;
    machine.faults.reached("preparation.run").await;
    read_end(&end)?;
    let contract = read_closure(&tree, item).await?;
    let packed = directory.join("closure.tar.gz");
    let result = packed_into(&tree, &packed).await?;
    machine.faults.reached("preparation.packed").await;
    let closure = store(machine, &session, item, &packed, &result).await?;
    drop(room);
    Ok(Prepared { closure, contract: Some(contract) })
}

/// Where the release finds the tree: `/telo` in its own network, the tree's own path where it runs on the machine's
/// files.
fn root_of(machine: &Machine, tree: &Path) -> String {
    if machine.host { tree.display().to_string() } else { CLOSURE_ROOT.to_owned() }
}

/// A path below the tree, as the release is given it.
fn at(root: &str, below: &str) -> String {
    Path::new(root).join(below).display().to_string()
}

/// The preparation's directory, empty, and its tree `telo` with an empty `cache`.
async fn workspace<'a>(
    machine: &'a Machine,
    item: &PresentPreparation,
) -> Result<(Room<'a>, PathBuf, PathBuf), PreparationFailure> {
    let directory = machine.state.join("preparations").join(&item.id);
    let room = Room { machine, id: item.id.clone(), directory: directory.clone() };
    let tree = directory.join("telo");
    blocking({
        let (directory, tree) = (directory.clone(), tree.clone());
        move || {
            remove_tree(&directory)?;
            private_directory(&directory)?;
            make_open(&tree)?;
            make_open(&tree.join("cache"))
        }
    })
    .await?;
    Ok((room, directory, tree))
}

/// Makes a source into an application archive: the source is unpacked, built by its own release where it
/// reaches nothing but the mirror, and what it wrote is read as hostile and stored under the key.
async fn build(
    machine: &Machine,
    session: &Session,
    item: &PresentPreparation,
    source: &SourceVersion,
    runtime: String,
    (directory, tree): (&Path, &Path),
    root: &str,
) -> Result<StoredClosure, PreparationFailure> {
    let entry = stage_source(session, item, source, directory, tree, root).await?;
    machine.faults.reached("preparation.fetched").await;
    let user = machine.owner(Workload::Preparation, &item.id).await?;
    let given = tree.to_owned();
    blocking(move || give(&given, user)).await?;
    let source_root = at(root, &format!("{SOURCE}/src"));
    let arguments = ["deploy", "build", &entry, "--contract", &SOURCE_CONTRACT.to_string(), "--root", &source_root, "--output"]
        .into_iter()
        .map(str::to_owned)
        .chain([at(root, BUILT)])
        .collect();
    let end = run(machine, session, item, runtime, arguments, directory, tree, user, root).await?;
    machine.faults.reached("preparation.run").await;
    let built = read_build(&end)?;
    let kept = directory.join("build.tar.gz");
    let result = take_build(tree, root, &built, &kept).await?;
    machine.faults.reached("preparation.packed").await;
    let stored = uploaded(&kept, result.compressed_bytes, async |body| {
        session.control_plane.store_build(&item.key, item.fencing_token, &built.digest, body).await
    })
    .await?;
    machine.faults.reached("preparation.stored").await;
    // Another agent's was first where the digests differ; builds of one source are one archive, so what is
    // told of its size is this one's.
    Ok(StoredClosure {
        key: stored.key,
        digest: stored.digest,
        bytes: result.compressed_bytes,
        unpacked_bytes: result.unpacked_bytes,
        files: result.entries,
    })
}

/// Fetches the source and unpacks it below `source/` of the tree, held to its digest and its index to the
/// preparation's entry; answers the entry as the release is given it.
async fn stage_source(
    session: &Session,
    item: &PresentPreparation,
    source: &SourceVersion,
    directory: &Path,
    tree: &Path,
    root: &str,
) -> Result<String, PreparationFailure> {
    let file = directory.join("source.tar.gz");
    let most = APPLICATION_BOUNDS.max_compressed_bytes;
    download(&session.control_plane, Named::Archive(&source.digest), most, &file).await?;
    let (digest, into) = (source.digest.clone(), tree.join(SOURCE));
    let unpacked = blocking(move || {
        let unpacked = unpack_source(&mut File::open(&file)?, &digest, &into);
        remove_file(&file)?;
        Ok(unpacked)
    })
    .await??;
    match unpacked.source {
        Some(index) if index.entry == item.entry => Ok(at(root, &format!("{SOURCE}/{}", item.entry))),
        _ => Err(PreparationFailure::refused("the source's entry is not the preparation's")),
    }
}

/// Copies what a build wrote into a file of the agent's own, reading nothing but a file below the build's
/// directory with no link followed, and holds the copy to the digest the document names and to the bounds of an
/// application archive.
async fn take_build(
    tree: &Path,
    root: &str,
    built: &BuiltArchive,
    into: &Path,
) -> Result<UnpackResult, PreparationFailure> {
    let below = at(root, BUILT);
    let named = built.file.strip_prefix(&below).and_then(|name| name.strip_prefix(['/', std::path::MAIN_SEPARATOR]));
    let named = named.filter(|name| !name.is_empty());
    let Some(named) = named.map(|name| format!("{BUILT}/{}", name.replace(std::path::MAIN_SEPARATOR, "/"))) else {
        return Err(PreparationFailure::refused(format!("its archive is not below {below}")));
    };
    let (tree, into, digest) = (tree.to_owned(), into.to_owned(), built.digest.clone());
    let most = APPLICATION_BOUNDS.max_compressed_bytes;
    let read = blocking(move || {
        let from = match open_below(&open_root(&tree)?, &named) {
            Ok(from) => from,
            Err(error) => return Ok(Err(TreeError::Refused(format!("its archive cannot be read: {error}")))),
        };
        let mut out = crate::platform::create_new(&into, 0o600)?;
        let copied = io::copy(&mut from.take(most + 1), &mut out)?;
        out.flush()?;
        if copied > most {
            return Ok(Err(TreeError::Refused(format!("its archive is larger than {most} bytes"))));
        }
        Ok(verify_application(&mut File::open(&into)?, &digest))
    })
    .await?;
    Ok(read?)
}
/// A directory another user may look into.
fn make_open(path: &Path) -> io::Result<()> {
    std::fs::create_dir(path)?;
    crate::platform::set_mode(path, 0o755)
}

/// What `telo deploy prepare` is run with, `entry` as the release is given it.
fn prepare_arguments(item: &PresentPreparation, entry: &str, root: &str) -> Vec<String> {
    let mut platform = format!("{}/{}", item.platform.os, item.platform.arch);
    if let Some(libc) = &item.platform.libc {
        platform.push('/');
        platform.push_str(libc);
    }
    let arguments = [
        "deploy",
        "prepare",
        "--contract",
        &CONTRACT.to_string(),
        "--entry",
        entry,
        "--platform",
        &platform,
        "--abi",
        &item.platform.abi,
        "--output",
        root,
    ];
    arguments.iter().map(|argument| (*argument).to_owned()).collect()
}

/// Fetches what is prepared, and answers its entry as the release is given it.
async fn fetch(
    session: &Session,
    item: &PresentPreparation,
    directory: &Path,
    tree: &Path,
    root: &str,
) -> Result<String, PreparationFailure> {
    let archive = match &item.version {
        PreparedVersion::Oci(oci) => {
            return oci
                .reference()
                .ok_or_else(|| PreparationFailure::refused("its pin is not sha256- and 64 hex digits"));
        }
        PreparedVersion::Archive(archive) => archive.digest.clone(),
        // Built, never prepared: `prepare` takes it to `build`.
        PreparedVersion::Source(_) => return Err(PreparationFailure::refused("a source is built, not prepared")),
    };
    let file = directory.join("archive.tar.gz");
    let most = APPLICATION_BOUNDS.max_compressed_bytes;
    download(&session.control_plane, Named::Archive(&archive), most, &file).await?;
    let (unpacked, into) = (directory.join("unpacked"), tree.join("app"));
    blocking(move || {
        let done = unpack(&mut File::open(&file)?, &archive, false, &unpacked);
        if done.is_ok() {
            // Everything of an application lies below `app/`; its index beside it is of no use here.
            std::fs::rename(unpacked.join("app"), &into)?;
        }
        Ok(done)
    })
    .await??;
    Ok(at(root, &item.entry))
}

/// Runs the release where it reaches its one way out and nothing else.
async fn run(
    machine: &Machine,
    session: &Session,
    item: &PresentPreparation,
    runtime: String,
    arguments: Vec<String>,
    directory: &Path,
    tree: &Path,
    user: u32,
    root: &str,
) -> Result<PreparationEnd, PreparationFailure> {
    let (within, memory_mib, cpu_millicores) = machine.preparation_bounds();
    let timed_out = || {
        PreparationFailure::new(
            "The version was not prepared in time.",
            format!("it took longer than {} seconds", within.as_secs()),
            false,
        )
    };
    if machine.host {
        // On the machine's own loopback: the way out is a port of it, closed to all but this preparation by a
        // token in the mirror's address.
        let token = random_hex::<PREPARATION_TOKEN_BYTES>().map_err(|refusal| PreparationFailure::later(refusal.to_string()))?;
        let (serving, port) = Serving::loopback(Onward::to(&session.control_plane), token.clone()).await?;
        let mirror = format!("http://127.0.0.1:{port}/{token}");
        let spec = LoopbackPreparation {
            id: item.id.clone(),
            runtime,
            arguments,
            environment: environment(root, &mirror),
            tree: tree.to_owned(),
        };
        let ran = timeout(within, machine.instances.prepare_on_loopback(&spec)).await;
        drop(serving);
        return ran.map_err(|_| timed_out())?.map_err(Into::into);
    }
    let way_out = directory.join("way-out");
    make_open(&way_out)?;
    let socket = way_out.join("agent.sock");
    let serving = Serving::at(&socket, Onward::to(&session.control_plane))?;
    let mirror = format!("http://{WAY_OUT_HOST}:{WAY_OUT_PORT}");
    let spec = PreparationSpec {
        id: item.id.clone(),
        runtime,
        arguments,
        environment: environment(root, &mirror),
        tree: tree.to_owned(),
        way_out: socket,
        way_out_host: WAY_OUT_HOST,
        way_out_port: WAY_OUT_PORT,
        subnet: subnet(machine, &item.id).await?,
        user,
        memory_mib,
        cpu_millicores,
    };
    let ran = timeout(within, machine.instances.prepare(&spec)).await;
    drop(serving);
    match ran {
        Ok(ran) => Ok(ran?),
        Err(_) => Err(timed_out()),
    }
}

/// What the release is given besides its arguments: its cache, and the mirror for registries and sources.
fn environment(root: &str, mirror: &str) -> Vec<(String, String)> {
    [
        ("TELO_CACHE_DIR", at(root, "cache")),
        ("TELO_OCI_MIRRORS", format!("*={mirror}")),
        ("TELO_SOURCE_MIRROR", format!("{mirror}/sources")),
    ]
    .into_iter()
    .map(|(name, value)| (name.to_owned(), value))
    .collect()
}

/// Addresses for the time of one preparation.
async fn subnet(machine: &Machine, id: &str) -> Result<Subnet, PreparationFailure> {
    let (pool, mut elsewhere) = (machine.pool()?, machine.elsewhere().await?);
    let of = format!("preparation {id}");
    elsewhere.extend(machine.preparation_subnets.borrow().values().copied());
    let mut allocator = machine.allocator.borrow_mut();
    let given = allocator.give(&of, pool, &elsewhere);
    // It is kept apart from the environments', which have theirs for life.
    allocator.release(&of);
    drop(allocator);
    let subnet = given.ok_or_else(|| PreparationFailure::later(format!("{pool} has no range left")))?;
    machine.preparation_subnets.borrow_mut().insert(id.to_owned(), subnet);
    Ok(subnet)
}

/// What `telo deploy prepare` answered, as a success or why it is none.
pub(crate) fn read_end(end: &PreparationEnd) -> Result<(), PreparationFailure> {
    judged(end, CONTRACT).map(|_| ())
}

/// What `telo deploy build` answered: the archive it wrote, or why it is none.
pub(crate) fn read_build(end: &PreparationEnd) -> Result<BuiltArchive, PreparationFailure> {
    let document = judged(end, SOURCE_CONTRACT)?;
    document.archive.ok_or_else(|| PreparationFailure::refused("its answer names no archive"))
}

/// What the release answered of generation `contract`, as a document that says `ok` or why it does not.
fn judged(end: &PreparationEnd, contract: u64) -> Result<Document, PreparationFailure> {
    if end.out_of_memory {
        return Err(PreparationFailure::refused("it ran out of the memory preparing may take"));
    }
    let progress = || match end.progress.trim() {
        "" => format!("it ended with status {}", end.code),
        said => format!("it ended with status {}: {said}", end.code),
    };
    if end.document_cut {
        return Err(PreparationFailure::refused("its answer is too large"));
    }
    if !matches!(end.code, 0 | 1) {
        return Err(PreparationFailure::refused(progress()));
    }
    let document: Document = serde_json::from_slice(&end.document).map_err(|_| {
        PreparationFailure::refused(format!("its answer is none of the deploy contract's; {}", progress()))
    })?;
    if document.contract != contract {
        return Err(PreparationFailure::refused("its answer is of another generation of the deploy contract"));
    }
    if document.ok && end.code == 0 {
        return Ok(document);
    }
    let text = |members: &Map<String, Value>, name: &str| members.get(name).and_then(Value::as_str).map(str::to_owned);
    let cut = |text: String, most: usize| text.chars().take(most).collect::<String>();
    let mut diagnostics: Vec<Diagnostic> = document
        .diagnostics
        .iter()
        .map(|of| Diagnostic {
            severity: text(of, "severity").map(|severity| cut(severity, 32)),
            code: text(of, "code").map(|code| cut(code, 128)),
            message: cut(text(of, "message").unwrap_or_default(), DIAGNOSTIC_CHARACTERS),
            file: None,
            line: None,
            column: None,
        }
        .located(text(of, "file"), of.get("line").and_then(Value::as_u64), of.get("column").and_then(Value::as_u64)))
        .collect();
    diagnostics.sort_by_key(|diagnostic| diagnostic.severity.as_deref() != Some("error"));
    diagnostics.truncate(DIAGNOSTICS);
    let refusals = document.refusals.iter().take(DIAGNOSTICS).map(|of| PreparationRefusal {
        code: cut(text(of, "code").unwrap_or_default(), 128),
        message: cut(text(of, "message").unwrap_or_default(), DIAGNOSTIC_CHARACTERS),
    });
    let refusals: Vec<_> = refusals.collect();
    let first = diagnostics.iter().find(|of| of.severity.as_deref() == Some("error")).map(|of| of.message.clone());
    let detail = refusals.first().map(|refusal| refusal.message.clone()).or(first);
    let outcome = outcome(OutcomeCode::PreparationFailed, "The version does not pass its check.", detail);
    Err(PreparationFailure { outcome: Box::new(outcome), diagnostics, refusals, again: false })
}

/// What the tree says it is, as the control plane is told of it.
async fn read_closure(tree: &Path, item: &PresentPreparation) -> Result<ApplicationContract, PreparationFailure> {
    let tree = tree.to_owned();
    let contract = blocking(move || Ok(contract_of(&tree))).await;
    let contract = contract
        .map_err(|error| PreparationFailure::refused(format!("its closure.json: {error}")))?
        .map_err(|why| PreparationFailure::refused(format!("its closure.json {why}")))?;
    if contract.entry != item.entry {
        return Err(PreparationFailure::refused("its closure.json is of another entry"));
    }
    Ok(contract)
}

pub(super) async fn packed_into(tree: &Path, file: &Path) -> Result<PackResult, PreparationFailure> {
    let (tree, file) = (tree.to_owned(), file.to_owned());
    let packed = blocking(move || {
        let out = crate::platform::create_new(&file, 0o600)?;
        let mut out = BufWriter::new(out);
        let result = pack(&tree, &mut out);
        out.flush()?;
        Ok(result)
    });
    Ok(packed.await??)
}

/// Stores a closure under its key, whole again after each time it was cut off; the first one stored is
/// the key's, whoever made it.
async fn store(
    machine: &Machine,
    session: &Session,
    item: &PresentPreparation,
    packed: &Path,
    result: &PackResult,
) -> Result<StoredClosure, PreparationFailure> {
    let stored = uploaded(packed, result.compressed_bytes, async |body| {
        session.control_plane.store_closure(&item.key, Some(item.fencing_token), &result.digest, body).await
    })
    .await?;
    machine.faults.reached("preparation.stored").await;
    let of = |bytes, unpacked_bytes, files| StoredClosure {
        key: stored.key.clone(),
        digest: stored.digest.clone(),
        bytes,
        unpacked_bytes,
        files,
    };
    if stored.digest == result.digest {
        return Ok(of(result.compressed_bytes, result.unpacked_bytes, result.entries));
    }
    // Another agent's was first: what is told of it is read off it.
    let reference = ClosureReference {
        key: stored.key.clone(),
        digest: stored.digest.clone(),
        bytes: CLOSURE_BYTES,
        missing: false,
    };
    let (path, unpacked) = machine.closures.fetched(session, &reference).await?;
    match unpacked {
        Some((unpacked, _)) => Ok(of(unpacked.compressed_bytes, unpacked.unpacked_bytes, unpacked.entries)),
        None => {
            let packed = packed.with_extension("stored");
            let again = packed_into(&path, &packed).await?;
            Ok(of(again.compressed_bytes, again.unpacked_bytes, again.entries))
        }
    }
}

/// Sends a file as the body of what `send` asks, whole again after each time it was cut off.
async fn uploaded<T>(
    packed: &Path,
    size: u64,
    send: impl AsyncFn(Body) -> Result<T, CallError>,
) -> Result<T, PreparationFailure> {
    let mut backoff = Backoff::default();
    let mut tries = 0;
    loop {
        let (body, sending) = file_body(packed, size).await?;
        let sent = send(body).await;
        sending.abort();
        let error = match sent {
            Ok(stored) => return Ok(stored),
            Err(error) => error,
        };
        tries += 1;
        match error.again() {
            Some(pause) if tries < TRANSFER_TRIES => sleep(backoff.next(pause)).await,
            Some(_) => return Err(PreparationFailure::later(error.to_string())),
            None => return Err(not_stored(&error)),
        }
    }
}

fn not_stored(error: &CallError) -> PreparationFailure {
    let outcome: Outcome = match error.code() {
        // Another agent has the work now, or nobody wants it.
        Some("version_mismatch" | "not_found") => return PreparationFailure::later(error.to_string()),
        _ => outcome(OutcomeCode::PreparationFailed, "The prepared version was not stored.", Some(error.to_string())),
    };
    PreparationFailure { outcome: Box::new(outcome), diagnostics: Vec::new(), refusals: Vec::new(), again: false }
}

/// A file as a body, read as it is sent.
pub(super) async fn file_body(path: &Path, size: u64) -> io::Result<(Body, tokio::task::JoinHandle<()>)> {
    use tokio::io::AsyncReadExt;
    const CHUNK: usize = 64 * 1024;
    let mut file = tokio::fs::File::open(path).await?;
    let (mut sender, body) = Body::channel(Some(size));
    let sending = tokio::task::spawn_local(async move {
        loop {
            let mut chunk = vec![0; CHUNK];
            match file.read(&mut chunk).await {
                Ok(0) => return sender.finish().await,
                Ok(read) => {
                    chunk.truncate(read);
                    if !sender.send(Bytes::from(chunk)).await {
                        return;
                    }
                }
                Err(error) => return sender.fail(error).await,
            }
        }
    });
    Ok((body, sending))
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn a_diagnostic_keeps_its_location_only_inside_the_tree() {
        let located = |file: Value| json!({ "message": "m", "severity": "error", "file": file, "line": 4, "column": 2 });
        let document = json!({
            "contract": CONTRACT,
            "ok": false,
            "diagnostics": [
                located(json!("app/telo.yaml")),
                located(json!("/home/me/app/telo.yaml")),
                located(json!("a/../../b.yaml")),
                located(json!("C:\\work\\telo.yaml")),
                { "message": "m", "severity": "error", "file": "telo.yaml" },
            ],
        });
        let end = PreparationEnd {
            code: 1,
            out_of_memory: false,
            document: document.to_string().into_bytes(),
            document_cut: false,
            progress: String::new(),
        };
        let Err(failure) = judged(&end, CONTRACT) else { panic!("a document that is not ok is a failure") };
        let found: Vec<_> = failure.diagnostics.iter().map(|of| (of.file.as_deref(), of.line, of.column)).collect();
        assert_eq!(
            found,
            vec![(Some("app/telo.yaml"), Some(4), Some(2)), (None, None, None), (None, None, None), (None, None, None), (None, None, None)]
        );
    }
}
