//! Making a closure on a machine: what is prepared is fetched and verified, prepared by its own release
//! where it can reach nothing but the mirror, packed as something nobody vouches for, and stored. No Node
//! twin.

use std::fs::File;
use std::io::{self, BufWriter, Write};
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};

use bytes::Bytes;
use serde::Deserialize;
use serde_json::{Map, Value};
use telo_deploy_agent_protocol::bounds::{CLOSURE_BYTES, DIAGNOSTICS, DIAGNOSTIC_CHARACTERS};
use telo_deploy_agent_protocol::{
    ApplicationContract, ClosureReference, Diagnostic, Outcome, PreparationRefusal, PreparedVersion,
    PresentPreparation, StoredClosure,
};
use telorun_application_archive::{PackResult, APPLICATION_BOUNDS};
use telorun_deploy_protocol::OutcomeCode;
use telorun_http_transport::Body;
use tokio::time::{sleep, timeout};

use super::closures::{contract_of, download, MaterialError, Named};
use super::environment::CLOSURE_ROOT;
use super::instances::{EngineError, PreparationEnd, PreparationSpec};
use super::subnets::Subnet;
use super::tree::{give, pack, unpack, TreeError};
use super::{Machine, INSTANCE_USER};
use crate::bounds::TRANSFER_TRIES;
use crate::control_plane::{Backoff, CallError};
use crate::driver::{outcome, PreparationFailure, Prepared, Session};
use crate::files::{blocking, private_directory, remove_tree};
use crate::relay::{Onward, Serving};

/// The generation of the deploy contract this agent asks by.
const CONTRACT: u64 = 1;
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

/// `telo deploy prepare`'s document.
#[derive(Debug, Deserialize)]
struct Document {
    contract: u64,
    ok: bool,
    #[serde(default)]
    diagnostics: Vec<Map<String, Value>>,
    #[serde(default)]
    refusals: Vec<Map<String, Value>>,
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
    if item.contract != CONTRACT {
        let detail = format!("this agent prepares by generation {CONTRACT} of the deploy contract");
        return Err(PreparationFailure::refused(detail));
    }
    let session = machine.session()?;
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
    let _fetching = machine.fetches();
    let runtime = machine.instances.load_runtime(&session, &item.runtime).await?;
    let entry = fetch(&session, item, &directory, &tree).await?;
    machine.faults.reached("preparation.fetched").await;
    let given = tree.clone();
    blocking(move || give(&given, INSTANCE_USER)).await?;
    let end = run(machine, &session, item, runtime, entry, &directory, &tree).await?;
    machine.faults.reached("preparation.run").await;
    read_end(&end)?;
    let contract = read_closure(&tree, item).await?;
    let packed = directory.join("closure.tar.gz");
    let result = packed_into(&tree, &packed).await?;
    machine.faults.reached("preparation.packed").await;
    let closure = store(machine, &session, item, &packed, &result).await?;
    drop(room);
    Ok(Prepared { closure, contract })
}

/// A directory another user may look into.
fn make_open(path: &Path) -> io::Result<()> {
    std::fs::create_dir(path)?;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755))
}

/// Fetches what is prepared, and answers its entry as the release is given it.
async fn fetch(
    session: &Session,
    item: &PresentPreparation,
    directory: &Path,
    tree: &Path,
) -> Result<String, PreparationFailure> {
    let archive = match &item.version {
        PreparedVersion::Oci(oci) => {
            return oci
                .reference()
                .ok_or_else(|| PreparationFailure::refused("its pin is not sha256- and 64 hex digits"));
        }
        PreparedVersion::Archive(archive) => archive.digest.clone(),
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
    Ok(format!("{CLOSURE_ROOT}/{}", item.entry))
}

/// Runs the release where it reaches its one way out and nothing else.
async fn run(
    machine: &Machine,
    session: &Session,
    item: &PresentPreparation,
    runtime: String,
    entry: String,
    directory: &Path,
    tree: &Path,
) -> Result<PreparationEnd, PreparationFailure> {
    let way_out = directory.join("way-out");
    make_open(&way_out)?;
    let socket = way_out.join("agent.sock");
    let serving = Serving::at(&socket, Onward::to(&session.control_plane))?;
    let mut platform = format!("{}/{}", item.platform.os, item.platform.arch);
    if let Some(libc) = &item.platform.libc {
        platform.push('/');
        platform.push_str(libc);
    }
    let (within, memory_mib, cpu_millicores) = machine.preparation_bounds();
    let arguments = [
        "deploy",
        "prepare",
        "--contract",
        &CONTRACT.to_string(),
        "--entry",
        &entry,
        "--platform",
        &platform,
        "--abi",
        &item.platform.abi,
        "--output",
        CLOSURE_ROOT,
    ];
    let mirror = format!("http://{WAY_OUT_HOST}:{WAY_OUT_PORT}");
    let environment = [
        ("TELO_CACHE_DIR", format!("{CLOSURE_ROOT}/cache")),
        ("TELO_OCI_MIRRORS", format!("*={mirror}")),
        ("TELO_SOURCE_MIRROR", format!("{mirror}/sources")),
    ];
    let spec = PreparationSpec {
        id: item.id.clone(),
        runtime,
        arguments: arguments.iter().map(|argument| (*argument).to_owned()).collect(),
        environment: environment.into_iter().map(|(name, value)| (name.to_owned(), value)).collect(),
        tree: tree.to_owned(),
        way_out: socket,
        way_out_host: WAY_OUT_HOST,
        way_out_port: WAY_OUT_PORT,
        subnet: subnet(machine, &item.id).await?,
        memory_mib,
        cpu_millicores,
    };
    let ran = timeout(within, machine.instances.prepare(&spec)).await;
    drop(serving);
    match ran {
        Ok(ran) => Ok(ran?),
        Err(_) => Err(PreparationFailure::new(
            "The version was not prepared in time.",
            format!("it took longer than {} seconds", within.as_secs()),
            false,
        )),
    }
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

/// What the release answered, as a success or why it is none.
fn read_end(end: &PreparationEnd) -> Result<(), PreparationFailure> {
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
    if document.contract != CONTRACT {
        return Err(PreparationFailure::refused("its answer is of another generation of the deploy contract"));
    }
    if document.ok && end.code == 0 {
        return Ok(());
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
        })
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
        let out = std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(&file)?;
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
    let mut backoff = Backoff::default();
    let mut tries = 0;
    let stored = loop {
        let (body, sending) = file_body(packed, result.compressed_bytes).await?;
        let sent = session.control_plane.store_closure(&item.key, Some(item.fencing_token), &result.digest, body).await;
        sending.abort();
        let error = match sent {
            Ok(stored) => break stored,
            Err(error) => error,
        };
        tries += 1;
        match error.again() {
            Some(pause) if tries < TRANSFER_TRIES => sleep(backoff.next(pause)).await,
            Some(_) => return Err(PreparationFailure::later(error.to_string())),
            None => return Err(not_stored(&error)),
        }
    };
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
