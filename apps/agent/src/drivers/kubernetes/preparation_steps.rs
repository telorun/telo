//! What a preparation's Job runs, one emptyDir between its three containers (`/work`; `<dir>` is its `telo`,
//! which `prepare` sees at `/telo` and which holds only `app` and an empty `cache` before it runs):
//!
//! - `stage` (the agent's image): waits until the agent knows its pod at the relay, places this static executable
//!   at `/work/bin/telo-agent`, and for an archive
//!   version fetches that preparation's own application archive through the relay and unpacks it into
//!   `<dir>/app`, verified by the archive's own unpack; for a source, that preparation's own source archive, unpacked
//!   into `<dir>/source`, which `prepare` (named `build` there) builds with `telo deploy build` into `<dir>/out`;
//! - `prepare` (the runtime image) runs that executable's `run-prepare`, which runs `telo deploy prepare` with its
//!   document captured to a file (bounded, with a cut flag) and the end of its progress kept, records how it
//!   ended and exits 0 whatever it was;
//! - `pack` (the agent's image) reads that, packs `<dir>` following nothing where the document says `ok`, and
//!   uploads one result to the relay: a framing line, a head naming what follows, the document, the progress and
//!   the archive — for a source (`--build`), the application archive the document names, read below `<dir>/out`
//!   with nothing followed.
//!
//! None of them holds a credential of the agent's. `stage` and `pack` are given the preparation's own token
//! (`TOKEN_FILE`, the Secret named as its Job), which the relay asks of the archive's read and of the result;
//! `prepare`, which runs what the application brought, is not. Hidden commands of the program. No Node twin.

use std::io;
use std::os::unix::fs::PermissionsExt;
use std::os::unix::process::ExitStatusExt;
use std::path::Path;
use std::process::Stdio;

use bytes::Bytes;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use telorun_application_archive::APPLICATION_BOUNDS;
use telorun_http_transport::http::header::{AUTHORIZATION, CONTENT_LENGTH};
use telorun_http_transport::http::{Method, StatusCode};
use telorun_http_transport::{Body, Deadlines, EgressPolicy, HttpClient, IncomingBody, Request};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWriteExt};

use super::cluster_relay::{ADMITTED_PATH, RESULT_PATH};
use crate::bounds::{
    PREPARATION_ADMITTED_PAUSE, PREPARATION_ADMITTED_WITHIN, PREPARATION_DOCUMENT_BYTES, PREPARATION_PROGRESS_BYTES,
    PREPARATION_RESULT_HEAD_BYTES, UPLOAD_IDLE,
};
use crate::files::{blocking, remove_file, remove_tree};
use crate::machine::environment::CLOSURE_ROOT;
use crate::machine::tree::{open_below, open_root, pack as pack_tree, unpack, unpack_source, TreeError};

/// The first line of a result.
pub const RESULT_FRAMING: &str = "telo-preparation-result-1";
/// The emptyDir's mount, the executable `stage` places, `<dir>` within it, and where `run-prepare` writes.
pub const WORK: &str = "/work";
pub const PROGRAM: &str = "bin/telo-agent";
pub const TREE: &str = "telo";
/// Where `stage` and `pack` read the preparation's token: the key `token` of its Secret, mounted read-only.
pub const TOKEN_DIRECTORY: &str = "/var/run/telo/preparation";
pub const TOKEN_FILE: &str = "/var/run/telo/preparation/token";
const OUT: &str = "out";
const SCRATCH: &str = "scratch";
const CHUNK: usize = 64 * 1024;

/// Why a step did not do it: its exit status tells the agent which.
#[derive(Debug)]
pub enum StepError {
    /// Another try meets the same: the preparation is refused, naming it.
    Refused(String),
    /// It may go better another time, in a new Job.
    Unavailable(String),
}

impl StepError {
    /// 1 for a refusal, 75 (`EX_TEMPFAIL`) for what may go better.
    pub fn status(&self) -> u8 {
        match self {
            Self::Refused(_) => 1,
            Self::Unavailable(_) => 75,
        }
    }
}

impl std::fmt::Display for StepError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Refused(why) | Self::Unavailable(why) => f.write_str(why),
        }
    }
}

fn unavailable(error: impl std::fmt::Display) -> StepError {
    StepError::Unavailable(error.to_string())
}

/// How `telo deploy prepare` ended, as `run-prepare` recorded it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Ended {
    pub code: Option<i32>,
    pub signal: Option<i32>,
    pub document_cut: bool,
}

/// What a result says of the rest of it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ResultHead {
    pub ended: Ended,
    pub document_bytes: u64,
    pub progress_bytes: u64,
    /// The closure, where the document says `ok`.
    pub archive: Option<ArchiveHead>,
    /// Why its tree could not be packed.
    pub refused: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ArchiveHead {
    pub digest: String,
    pub bytes: u64,
}

/// An archive version's: what `stage` asks the relay for, and what it must be.
pub struct StagedArchive {
    pub path: String,
    pub digest: String,
    /// A source archive, which must hold this entry; otherwise an application archive.
    pub source_entry: Option<String>,
}

/// Where a build is written, below `<dir>`, and where a source is unpacked.
pub const BUILT: &str = "out";
pub const SOURCE: &str = "source";

/// The preparation's token, as its Secret holds it.
pub async fn read_token(file: &Path) -> Result<String, StepError> {
    let read = tokio::fs::read_to_string(file).await;
    let token = read.map_err(|error| StepError::Refused(format!("the preparation's token at {} cannot be read: {error}", file.display())))?;
    let token = token.trim().to_owned();
    match token.is_empty() {
        true => Err(StepError::Refused(format!("the preparation's token at {} is empty", file.display()))),
        false => Ok(token),
    }
}

/// Waits until the agent knows this pod at the relay, so nothing the steps after it ask is answered nothing.
pub(super) async fn admitted(relay: &str) -> Result<(), StepError> {
    let http = HttpClient::tcp(None, EgressPolicy::open());
    let until = tokio::time::Instant::now() + PREPARATION_ADMITTED_WITHIN;
    loop {
        let request = Request::builder().uri(format!("http://{relay}{ADMITTED_PATH}")).body(Body::empty());
        let request = request.map_err(|error| StepError::Refused(error.to_string()))?;
        let said = match http.send(request, Deadlines::default()).await {
            Ok(answer) if answer.status() == StatusCode::NO_CONTENT => return Ok(()),
            Ok(answer) => format!("the relay answered {}", answer.status()),
            Err(error) => format!("the relay is not reached: {}", error.message),
        };
        if tokio::time::Instant::now() > until {
            return Err(unavailable(format!("the agent did not know this preparation's pod in time: {said}")));
        }
        tokio::time::sleep(PREPARATION_ADMITTED_PAUSE).await;
    }
}

/// `telo-agent stage`: waits for the agent to know this pod, makes `<dir>`, places `program` beside it, and
/// unpacks the application archive into it.
pub async fn stage(
    work: &Path,
    program: &Path,
    relay: &str,
    archive: Option<StagedArchive>,
    token: &str,
) -> Result<(), StepError> {
    admitted(relay).await?;
    let (made, program) = (work.to_owned(), program.to_owned());
    blocking(move || {
        let work = made;
        for directory in
            [work.join("bin"), work.join(TREE), work.join(TREE).join("cache"), work.join(OUT), work.join(SCRATCH)]
        {
            std::fs::create_dir_all(&directory)?;
            std::fs::set_permissions(&directory, std::fs::Permissions::from_mode(0o755))?;
        }
        let placed = work.join(PROGRAM);
        let beside = placed.with_extension("new");
        std::fs::copy(&program, &beside)?;
        std::fs::set_permissions(&beside, std::fs::Permissions::from_mode(0o755))?;
        std::fs::rename(&beside, &placed)
    })
    .await
    .map_err(|error| unavailable(format!("the preparation's directory cannot be made: {error}")))?;
    let Some(archive) = archive else { return Ok(()) };
    let scratch = work.join(SCRATCH);
    let file = scratch.join("archive.tar.gz");
    fetch_archive(relay, &archive, &file, token).await?;
    if let Some(entry) = &archive.source_entry {
        let (into, digest) = (work.join(TREE).join(SOURCE), archive.digest.clone());
        let done = blocking(move || {
            let done = unpack_source(&mut std::fs::File::open(&file)?, &digest, &into);
            remove_file(&file)?;
            Ok(done)
        })
        .await
        .map_err(unavailable)?;
        return match done {
            Ok(unpacked) if unpacked.source.as_ref().is_some_and(|index| index.entry == *entry) => Ok(()),
            Ok(_) => Err(StepError::Refused("its source archive's entry is not the preparation's".to_owned())),
            Err(TreeError::Refused(why)) => Err(StepError::Refused(format!("its source archive is refused: {why}"))),
            Err(TreeError::Io(error)) => Err(unavailable(error)),
        };
    }
    let (unpacked, into, digest) = (scratch.join("unpacked"), work.join(TREE).join("app"), archive.digest.clone());
    let done = blocking(move || {
        let done = unpack(&mut std::fs::File::open(&file)?, &digest, false, &unpacked);
        if done.is_ok() {
            // Everything of an application lies below `app/`; its index beside it is of no use here.
            std::fs::rename(unpacked.join("app"), &into)?;
        }
        remove_tree(&unpacked)?;
        remove_file(&file)?;
        Ok(done)
    })
    .await
    .map_err(unavailable)?;
    match done {
        Ok(_) => Ok(()),
        Err(TreeError::Refused(why)) => Err(StepError::Refused(format!("its application archive is refused: {why}"))),
        Err(TreeError::Io(error)) => Err(unavailable(error)),
    }
}

/// One read of the archive, which the relay answers once.
async fn fetch_archive(relay: &str, archive: &StagedArchive, file: &Path, token: &str) -> Result<(), StepError> {
    let request = Request::builder()
        .uri(format!("http://{relay}{}", archive.path))
        .header(AUTHORIZATION, format!("Bearer {token}"))
        .body(Body::empty());
    let request = request.map_err(|error| StepError::Refused(error.to_string()))?;
    let answer = HttpClient::tcp(None, EgressPolicy::open()).send(request, Deadlines::default()).await;
    let answer = answer.map_err(|error| unavailable(format!("the relay is not reached: {}", error.message)))?;
    match answer.status() {
        StatusCode::OK => {}
        StatusCode::NOT_FOUND => return Err(StepError::Refused("its application archive is not there".to_owned())),
        status => return Err(unavailable(format!("the relay answered {status} for its application archive"))),
    }
    let most = APPLICATION_BOUNDS.max_compressed_bytes;
    let mut out = tokio::fs::File::create(file).await.map_err(unavailable)?;
    let (mut body, mut held) = (answer.into_body(), 0u64);
    while let Some(chunk) = body.chunk().await.map_err(|error| unavailable(error.message))? {
        held += chunk.len() as u64;
        if held > most {
            return Err(StepError::Refused(format!(
                "its application archive is larger than {most} bytes (ERR_DEPLOY_SOURCE_TOO_LARGE)"
            )));
        }
        out.write_all(&chunk).await.map_err(unavailable)?;
    }
    out.flush().await.map_err(unavailable)
}

/// `telo-agent run-prepare --out <dir> -- <program> <arguments…>`: runs it, its standard output into
/// `<dir>/document` (up to `PREPARATION_DOCUMENT_BYTES`, the rest counted as cut), the end of its standard error
/// into `<dir>/progress`, and how it ended into `<dir>/end`.
pub async fn run_prepare(out: &Path, command: &[String]) -> io::Result<()> {
    let (program, arguments) = command.split_first().ok_or_else(|| io::Error::other("no program is named"))?;
    let spawned = tokio::process::Command::new(program)
        .args(arguments)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn();
    let mut child = match spawned {
        Ok(child) => child,
        Err(error) => {
            let ended = Ended { code: Some(127), signal: None, document_cut: false };
            return record(out, &[], format!("{program} cannot be started: {error}").as_bytes(), &ended).await;
        }
    };
    let (stdout, stderr) = (child.stdout.take(), child.stderr.take());
    let document = async {
        match stdout {
            Some(stdout) => bounded_head(stdout, PREPARATION_DOCUMENT_BYTES).await,
            None => Ok((Vec::new(), false)),
        }
    };
    let progress = async {
        match stderr {
            Some(stderr) => bounded_tail(stderr, PREPARATION_PROGRESS_BYTES).await,
            None => Ok(Vec::new()),
        }
    };
    let ((document, cut), progress) = tokio::try_join!(document, progress)?;
    let status = child.wait().await?;
    let ended = Ended { code: status.code(), signal: status.signal(), document_cut: cut };
    record(out, &document, &progress, &ended).await
}

async fn record(out: &Path, document: &[u8], progress: &[u8], ended: &Ended) -> io::Result<()> {
    tokio::fs::write(out.join("document"), document).await?;
    tokio::fs::write(out.join("progress"), progress).await?;
    let ended = serde_json::to_vec(ended).map_err(io::Error::other)?;
    // The end last: a step that sees it sees the rest.
    let beside = out.join("end.new");
    tokio::fs::write(&beside, ended).await?;
    tokio::fs::rename(beside, out.join("end")).await
}

/// The first `most` bytes, and whether there was more; all of it read.
async fn bounded_head(mut from: impl AsyncRead + Unpin, most: usize) -> io::Result<(Vec<u8>, bool)> {
    let (mut held, mut cut, mut chunk) = (Vec::new(), false, vec![0; CHUNK]);
    loop {
        let read = from.read(&mut chunk).await?;
        if read == 0 {
            return Ok((held, cut));
        }
        let room = most - held.len();
        held.extend_from_slice(&chunk[..read.min(room)]);
        cut |= read > room;
    }
}

/// The last `most` bytes; all of it read.
async fn bounded_tail(mut from: impl AsyncRead + Unpin, most: usize) -> io::Result<Vec<u8>> {
    let (mut held, mut chunk) = (Vec::new(), vec![0; CHUNK]);
    loop {
        let read = from.read(&mut chunk).await?;
        if read == 0 {
            return Ok(held);
        }
        held.extend_from_slice(&chunk[..read]);
        if held.len() > most {
            held.drain(..held.len() - most);
        }
    }
}

/// Whether a document says the preparation is good.
fn says_ok(ended: &Ended, document: &[u8]) -> bool {
    let read: Value = serde_json::from_slice(document).unwrap_or_default();
    ended.code == Some(0) && !ended.document_cut && read["ok"] == true
}

/// The archive a build's document names, opened below `<dir>/out` with nothing followed: it, its digest as the
/// document says it and its size, or why it cannot be had.
async fn built_archive(work: &Path, document: &[u8]) -> Result<Result<(std::fs::File, ArchiveHead), String>, StepError> {
    #[derive(Deserialize)]
    struct Said {
        archive: Option<Named>,
    }
    #[derive(Deserialize)]
    struct Named {
        file: String,
        digest: String,
    }
    let Some(named) = serde_json::from_slice::<Said>(document).ok().and_then(|said| said.archive) else {
        return Ok(Err("its document names no archive".to_owned()));
    };
    let prefix = format!("{CLOSURE_ROOT}/{BUILT}/");
    let Some(below) = named.file.strip_prefix(&prefix).filter(|below| !below.is_empty()) else {
        return Ok(Err(format!("its archive is not below {CLOSURE_ROOT}/{BUILT}")));
    };
    let (tree, path) = (work.join(TREE), format!("{BUILT}/{below}"));
    let opened = blocking(move || {
        let file = match open_below(&open_root(&tree)?, &path) {
            Ok(file) => file,
            Err(error) => return Ok(Err(format!("its archive cannot be read: {error}"))),
        };
        let bytes = file.metadata()?.len();
        Ok(Ok((file, bytes)))
    })
    .await
    .map_err(unavailable)?;
    Ok(opened.and_then(|(file, bytes)| match bytes > APPLICATION_BOUNDS.max_compressed_bytes {
        true => Err(format!("its archive is larger than {} bytes", APPLICATION_BOUNDS.max_compressed_bytes)),
        false => Ok((file, ArchiveHead { digest: named.digest, bytes })),
    }))
}

/// `telo-agent pack --work <work> --relay <address:port> --token-file <path> [--build]`: uploads the one result.
pub async fn pack(work: &Path, relay: &str, token: &str, build: bool) -> Result<(), StepError> {
    let out = work.join(OUT);
    let ended = tokio::fs::read(out.join("end"))
        .await
        .map_err(|error| unavailable(format!("prepare recorded no end: {error}")))?;
    let ended: Ended =
        serde_json::from_slice(&ended).map_err(|error| unavailable(format!("prepare's end does not read: {error}")))?;
    let read = |name: &str, most: usize| {
        let path = out.join(name);
        async move {
            let bytes = tokio::fs::read(&path).await.map_err(unavailable)?;
            if bytes.len() > most {
                return Err(unavailable(format!("{} is larger than it may be", path.display())));
            }
            Ok(bytes)
        }
    };
    let document = read("document", PREPARATION_DOCUMENT_BYTES).await?;
    let progress = read("progress", PREPARATION_PROGRESS_BYTES).await?;
    let mut head = ResultHead {
        ended: ended.clone(),
        document_bytes: document.len() as u64,
        progress_bytes: progress.len() as u64,
        archive: None,
        refused: None,
    };
    let packed = work.join(SCRATCH).join("closure.tar.gz");
    let mut archive_file = None;
    if says_ok(&ended, &document) && build {
        match built_archive(work, &document).await? {
            Ok((file, archive)) => (archive_file, head.archive) = (Some(tokio::fs::File::from_std(file)), Some(archive)),
            Err(why) => head.refused = Some(why),
        }
    } else if says_ok(&ended, &document) {
        let (tree, file) = (work.join(TREE), packed.clone());
        let made = blocking(move || {
            let mut out = io::BufWriter::new(std::fs::File::create(&file)?);
            let made = pack_tree(&tree, &mut out);
            io::Write::flush(&mut out)?;
            Ok(made)
        });
        match made.await.map_err(unavailable)? {
            Ok(result) => {
                head.archive = Some(ArchiveHead { digest: result.digest, bytes: result.compressed_bytes });
                archive_file = Some(tokio::fs::File::open(&packed).await.map_err(unavailable)?);
            }
            Err(TreeError::Refused(why)) => head.refused = Some(why),
            Err(TreeError::Io(error)) => return Err(unavailable(format!("its tree cannot be packed: {error}"))),
        }
    }
    let mut first = format!("{RESULT_FRAMING}\n").into_bytes();
    first.extend(serde_json::to_vec(&head).map_err(unavailable)?);
    first.push(b'\n');
    let archive_bytes = head.archive.as_ref().map_or(0, |archive| archive.bytes);
    let total = first.len() as u64 + document.len() as u64 + progress.len() as u64 + archive_bytes;
    let (mut sender, body) = Body::channel(Some(total));
    let sending = async move {
        for piece in [first, document, progress] {
            if !sender.send(piece).await {
                return;
            }
        }
        if let Some(mut file) = archive_file {
            loop {
                let mut chunk = vec![0; CHUNK];
                match file.read(&mut chunk).await {
                    Ok(0) => break,
                    Ok(read) => {
                        chunk.truncate(read);
                        if !sender.send(Bytes::from(chunk)).await {
                            return;
                        }
                    }
                    Err(error) => return sender.fail(error).await,
                }
            }
        }
        sender.finish().await;
    };
    let request = Request::builder()
        .method(Method::PUT)
        .uri(format!("http://{relay}{RESULT_PATH}"))
        .header(CONTENT_LENGTH, total)
        .header(AUTHORIZATION, format!("Bearer {token}"))
        .body(body)
        .map_err(|error| StepError::Refused(error.to_string()))?;
    let http = HttpClient::tcp(None, EgressPolicy::open());
    let sent = async { http.send(request, Deadlines { idle: UPLOAD_IDLE, ..Deadlines::default() }).await };
    let (answer, ()) = tokio::join!(sent, sending);
    let answer = answer.map_err(|error| unavailable(format!("the relay is not reached: {}", error.message)))?;
    match answer.status() {
        StatusCode::OK => Ok(()),
        status => Err(unavailable(format!("the agent answered {status} for the result"))),
    }
}

// ---------------------------------------------------------------------------------------------------------------
// The agent's side of a result.

/// What a result's bytes arrive by.
pub(crate) trait Chunks {
    async fn next_chunk(&mut self) -> Result<Option<Bytes>, String>;
}

impl Chunks for IncomingBody {
    async fn next_chunk(&mut self) -> Result<Option<Bytes>, String> {
        self.chunk().await.map_err(|error| error.message)
    }
}

/// A result read in its parts, each bounded.
pub(crate) struct Framed<C> {
    chunks: C,
    held: Vec<u8>,
}

impl<C: Chunks> Framed<C> {
    pub(crate) fn new(chunks: C) -> Self {
        Self { chunks, held: Vec::new() }
    }

    async fn fill(&mut self) -> Result<bool, String> {
        match self.chunks.next_chunk().await? {
            Some(chunk) => {
                self.held.extend_from_slice(&chunk);
                Ok(true)
            }
            None => Ok(false),
        }
    }

    /// A line, within `most` bytes.
    async fn line(&mut self, most: usize) -> Result<Vec<u8>, String> {
        loop {
            if let Some(end) = self.held.iter().position(|byte| *byte == b'\n') {
                let rest = self.held.split_off(end + 1);
                let mut line = std::mem::replace(&mut self.held, rest);
                line.pop();
                return Ok(line);
            }
            if self.held.len() > most {
                return Err("its head is longer than any of ours".to_owned());
            }
            if !self.fill().await? {
                return Err("it ended within its head".to_owned());
            }
        }
    }

    /// Exactly `bytes`.
    async fn exactly(&mut self, bytes: usize) -> Result<Vec<u8>, String> {
        while self.held.len() < bytes {
            if !self.fill().await? {
                return Err("it ended before what its head says".to_owned());
            }
        }
        let rest = self.held.split_off(bytes);
        Ok(std::mem::replace(&mut self.held, rest))
    }

    /// The head, the document and the progress, each held to its bound.
    pub(crate) async fn parts(&mut self) -> Result<(ResultHead, Vec<u8>, Vec<u8>), String> {
        if self.line(RESULT_FRAMING.len() + 1).await? != RESULT_FRAMING.as_bytes() {
            return Err("it is no result of a preparation".to_owned());
        }
        let head = self.line(PREPARATION_RESULT_HEAD_BYTES).await?;
        let head: ResultHead =
            serde_json::from_slice(&head).map_err(|error| format!("its head does not read: {error}"))?;
        if head.document_bytes > PREPARATION_DOCUMENT_BYTES as u64
            || head.progress_bytes > PREPARATION_PROGRESS_BYTES as u64
        {
            return Err("its document or its progress is larger than it may be".to_owned());
        }
        let document = self.exactly(head.document_bytes as usize).await?;
        let progress = self.exactly(head.progress_bytes as usize).await?;
        Ok((head, document, progress))
    }

    /// The rest, a chunk at a time: what was read past the progress first.
    pub(crate) async fn rest(&mut self) -> Result<Option<Bytes>, String> {
        if !self.held.is_empty() {
            return Ok(Some(Bytes::from(std::mem::take(&mut self.held))));
        }
        self.chunks.next_chunk().await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn what_prepare_says_is_kept_within_bounds_and_how_it_ended_whatever_it_was() {
        let out = tempfile::tempdir().unwrap();
        let script =
            format!("head -c {} /dev/zero | tr '\\0' x; echo progress >&2; exit 3", PREPARATION_DOCUMENT_BYTES + 10);
        run_prepare(out.path(), &["/bin/sh".into(), "-c".into(), script]).await.unwrap();
        let ended: Ended = serde_json::from_slice(&std::fs::read(out.path().join("end")).unwrap()).unwrap();
        assert_eq!(ended, Ended { code: Some(3), signal: None, document_cut: true });
        assert_eq!(std::fs::read(out.path().join("document")).unwrap().len(), PREPARATION_DOCUMENT_BYTES);
        assert_eq!(std::fs::read(out.path().join("progress")).unwrap(), b"progress\n");
        run_prepare(out.path(), &["/bin/sh".into(), "-c".into(), "kill -9 $$".into()]).await.unwrap();
        let ended: Ended = serde_json::from_slice(&std::fs::read(out.path().join("end")).unwrap()).unwrap();
        assert_eq!(ended, Ended { code: None, signal: Some(9), document_cut: false });
        run_prepare(out.path(), &["/nonexistent/telo".into()]).await.unwrap();
        let ended: Ended = serde_json::from_slice(&std::fs::read(out.path().join("end")).unwrap()).unwrap();
        assert_eq!(ended.code, Some(127));
    }
}
