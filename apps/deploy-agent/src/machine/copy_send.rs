//! One round of a volume copy's sending side: the volume walked in its paths' order beside the base the receiver
//! holds, what differs written into chunks one at a time, each spooled on disk and handed on before the next is
//! made. Runs on a blocking thread; nothing of the tree is held in memory beyond what its walk is bounded to and
//! one range. No Node twin.

use std::fs::File;
use std::io::{self, BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use telo_deploy_agent_protocol::bounds::VOLUME_COPY_BLOCK_BYTES;
use telo_deploy_agent_protocol::{block_digest, ChunkWriter, CopyEnd, CopyEntry, EntryBody, ManifestDigest};

use super::copy_tree::{Head, Kind, PathAppender, PathLog, RecordReader, RecordWriter, Spill, Walk};
use crate::bounds::{VOLUME_COPY_MERGE_RUNS, VOLUME_COPY_RANGE_BYTES, VOLUME_COPY_WALK_BYTES};

/// What a copy's work on files is bounded by.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CopyLimits {
    /// What a walk holds of the entries it read, and the sorted runs merged at once.
    pub walk_bytes: u64,
    pub merge_runs: usize,
    /// File data a chunk takes before the next is begun, within the protocol's bounds: unbounded but in tests.
    pub chunk_data_bytes: u64,
}

impl Default for CopyLimits {
    fn default() -> Self {
        Self { walk_bytes: VOLUME_COPY_WALK_BYTES, merge_runs: VOLUME_COPY_MERGE_RUNS, chunk_data_bytes: u64::MAX }
    }
}

/// Where a copy keeps what it knows on its side, and what its work there is bounded by.
#[derive(Debug, Clone)]
pub struct CopyFiles {
    pub directory: PathBuf,
    pub limits: CopyLimits,
}

impl CopyFiles {
    pub fn new(directory: &Path, limits: CopyLimits) -> Self {
        Self { directory: directory.to_owned(), limits }
    }

    /// The records of the tree the receiver is certain to hold.
    pub fn base(&self) -> PathBuf {
        self.directory.join("base")
    }

    /// The records of the tree the last round that ended on this side walked.
    pub fn walked(&self) -> PathBuf {
        self.directory.join("walked")
    }

    /// What was sent since the base, and what a round received touched.
    pub fn sent(&self) -> PathLog {
        PathLog::new(&self.directory, "sent", self.limits.merge_runs)
    }

    pub fn chunk(&self) -> PathBuf {
        self.directory.join("chunk")
    }

    /// Where its walks sort what does not fit.
    pub fn spill(&self) -> Spill {
        Spill { bytes: self.limits.walk_bytes, runs: self.limits.merge_runs, directory: self.directory.join("walk") }
    }

    /// The round walked last is what the receiver holds now: it is the base.
    pub fn advance(&self) -> io::Result<()> {
        match std::fs::rename(self.walked(), self.base()) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error),
            _ => {}
        }
        self.sent().clear()
    }
}

/// Bytes of a volume's regular files, as a walk finds them.
pub fn measure(root: &Path, files: &CopyFiles) -> io::Result<u64> {
    let mut walk = Walk::open(root, &files.spill())?;
    let mut bytes = 0u64;
    while let Some(found) = walk.next()? {
        bytes = bytes.saturating_add(found.size);
    }
    Ok(bytes)
}

/// Chunks written to one file at a time; `sink` stores each, and an error of it ends the round.
struct Spool<'l, 's, F: FnMut(&Path) -> io::Result<()>> {
    files: &'l CopyFiles,
    writer: ChunkWriter,
    file: BufWriter<File>,
    out: Vec<u8>,
    sink: &'s mut F,
    sent: PathAppender<'l>,
    /// File data in the chunk being made.
    data: u64,
}

impl<'l, 's, F: FnMut(&Path) -> io::Result<()>> Spool<'l, 's, F> {
    fn open(files: &'l CopyFiles, sink: &'s mut F, sent: PathAppender<'l>) -> io::Result<Self> {
        Ok(Self {
            files,
            writer: ChunkWriter::new(),
            file: BufWriter::new(File::create(files.chunk())?),
            out: Vec::new(),
            sink,
            sent,
            data: 0,
        })
    }

    fn drain(&mut self) -> io::Result<()> {
        self.file.write_all(&self.out)?;
        self.out.clear();
        Ok(())
    }

    /// Finishes the chunk and hands it on once what it holds is noted as sent.
    fn cut(&mut self) -> io::Result<()> {
        let writer = std::mem::take(&mut self.writer);
        writer.finish(&mut self.out).map_err(io::Error::other)?;
        self.drain()?;
        self.file.flush()?;
        self.file.get_ref().sync_data()?;
        self.sent.flush()?;
        (self.sink)(&self.files.chunk())?;
        self.file = BufWriter::new(File::create(self.files.chunk())?);
        self.data = 0;
        Ok(())
    }

    /// One entry and its data, in a chunk with room for both.
    fn entry(&mut self, entry: &CopyEntry, data: &[u8]) -> io::Result<()> {
        let length = data.len() as u64;
        let past = self.writer.entries() > 0 && self.data.saturating_add(length) > self.files.limits.chunk_data_bytes;
        if past || self.writer.room(entry).is_none_or(|room| room < length) {
            self.cut()?;
        }
        self.data += length;
        self.sent.add(&entry.path)?;
        self.writer.entry(entry, &mut self.out).map_err(io::Error::other)?;
        if !data.is_empty() {
            self.writer.data(data, &mut self.out).map_err(io::Error::other)?;
        }
        self.drain()
    }

    fn end(mut self, end: &CopyEnd) -> io::Result<()> {
        if self.writer.end(end, &mut self.out).is_err() {
            self.cut()?;
            self.writer.end(end, &mut self.out).map_err(io::Error::other)?;
        }
        self.cut()?;
        std::fs::remove_file(self.files.chunk())
    }
}

/// What a round sent.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Sent {
    pub entries: u64,
    pub files: u64,
    pub bytes: u64,
}

/// A path known before the round: in the base, or sent since it.
struct Before {
    base: Option<RecordReader>,
    head: Option<Head>,
    unknown: super::copy_tree::PathMerge,
}

impl Before {
    /// The least path of either, and whether it is the base's.
    fn least(&self) -> Option<Vec<u8>> {
        let base = self.head.as_ref().map(|head| head.found.path.as_slice());
        match (base, self.unknown.peek()) {
            (Some(base), Some(unknown)) => Some(base.min(unknown).to_vec()),
            (one, other) => one.or(other).map(<[u8]>::to_vec),
        }
    }

    fn next_head(&mut self) -> io::Result<()> {
        self.head = match &mut self.base {
            Some(base) => base.head()?,
            None => None,
        };
        Ok(())
    }

    /// Passes over `path` in both; what the base says of it, and whether it was sent since.
    fn take(&mut self, path: &[u8]) -> io::Result<(Option<Head>, bool)> {
        let base = match &self.head {
            Some(head) if head.found.path == path => {
                let head = self.head.take();
                Ok::<_, io::Error>(head)
            }
            _ => Ok(None),
        }?;
        let unknown = self.unknown.holds(path)?;
        if unknown {
            self.unknown.next()?;
        }
        Ok((base, unknown))
    }
}

fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |since| since.as_secs() as i64)
}

/// A file's blocks, read up to the size it was found with: what is not there any more reads as zeros.
fn read_block(file: &mut File, length: usize, block: &mut [u8]) -> io::Result<bool> {
    let mut read = 0;
    while read < length {
        match file.read(&mut block[read..length])? {
            0 => break,
            more => read += more,
        }
    }
    block[read..length].fill(0);
    Ok(read == length)
}

fn base_block(before: &mut Before) -> io::Result<[u8; 32]> {
    before.base.as_mut().ok_or_else(|| io::Error::other("the base holds no such block"))?.block()
}

/// A file below the volume, reached following nothing.
pub fn open_beneath(root: &File, path: &[u8], flags: rustix::fs::OFlags) -> io::Result<File> {
    let path: &std::ffi::OsStr = std::os::unix::ffi::OsStrExt::from_bytes(path);
    let flags = flags | rustix::fs::OFlags::NOFOLLOW | rustix::fs::OFlags::CLOEXEC;
    let opened = rustix::fs::openat2(root, path, flags, rustix::fs::Mode::empty(), super::tree::confined())?;
    Ok(File::from(opened))
}

fn open_file(root: &File, path: &[u8]) -> io::Result<Option<File>> {
    match open_beneath(root, path, rustix::fs::OFlags::RDONLY | rustix::fs::OFlags::NONBLOCK) {
        Ok(file) if file.metadata()?.is_file() => Ok(Some(file)),
        // Gone since it was found, or another thing now: zeros are sent, and the next round sends what is there.
        Ok(_) => Ok(None),
        Err(error) if matches!(error.raw_os_error(), Some(2 | 20 | 40)) => Ok(None),
        Err(error) => Err(error),
    }
}

/// Sends round `round` of a copy: what differs from the base, what was sent since it again, and the end.
pub fn send_round<F: FnMut(&Path) -> io::Result<()>>(
    root: &Path,
    files: &CopyFiles,
    round: u64,
    sink: &mut F,
) -> io::Result<Sent> {
    let started = now();
    let log = files.sent();
    let unknown = log.read()?;
    let mut before = Before { base: RecordReader::open(&files.base())?, head: None, unknown };
    before.next_head()?;
    let mut record = RecordWriter::create(&files.walked())?;
    let mut manifest = ManifestDigest::default();
    let mut walk = Walk::open(root, &files.spill())?;
    let root_dir = super::tree::open_root(root)?;
    let mut sent = Sent::default();
    let mut spool = Spool::open(files, sink, log.append()?)?;
    let mut removed_below: Option<Vec<u8>> = None;
    let mut block = vec![0u8; VOLUME_COPY_BLOCK_BYTES as usize];
    let mut range: Vec<u8> = Vec::with_capacity(VOLUME_COPY_RANGE_BYTES as usize);
    loop {
        let found = walk.next()?;
        // What was before and is not now goes, a directory with what is beneath it.
        while let Some(path) = before.least() {
            if found.as_ref().is_some_and(|found| found.path.as_slice() <= path.as_slice()) {
                break;
            }
            let (head, _) = before.take(&path)?;
            if head.is_some() {
                before.next_head()?;
            }
            let covered =
                removed_below.as_ref().is_some_and(|dir| path.starts_with(dir) && path.get(dir.len()) == Some(&b'/'));
            if !covered {
                spool.entry(&CopyEntry { path: path.clone(), body: EntryBody::Removed }, &[])?;
                sent.entries += 1;
                removed_below = Some(path);
            }
        }
        let Some(found) = found else { break };
        let (base, unknown) = before.take(&found.path)?;
        let held = base.as_ref().filter(|_| !unknown);
        found.manifest(&mut manifest)?;
        let racy = found.mtime.seconds >= started - 2;
        record.head(&Head { found: found.clone(), racy })?;
        match &found.kind {
            Kind::Directory => {
                let same = held.is_some_and(|base| {
                    base.found.kind == Kind::Directory
                        && base.found.mode == found.mode
                        && base.found.mtime == found.mtime
                });
                if !same {
                    let body = EntryBody::Directory { mode: found.mode, mtime: found.mtime };
                    spool.entry(&CopyEntry { path: found.path.clone(), body }, &[])?;
                    sent.entries += 1;
                }
            }
            Kind::Symlink(target) => {
                let same = held.is_some_and(|base| base.found.kind == found.kind && base.found.mtime == found.mtime);
                if !same {
                    let body = EntryBody::Symlink { target: target.clone(), mtime: found.mtime };
                    spool.entry(&CopyEntry { path: found.path.clone(), body }, &[])?;
                    sent.entries += 1;
                }
            }
            Kind::File => {
                let base_file = held.filter(|base| base.found.kind == Kind::File);
                if base_file.is_some_and(|base| base.found.same_as(&found) && !base.racy) {
                    // Unchanged: its blocks are the base's.
                    for _ in 0..found.blocks() {
                        record.block(&base_block(&mut before)?)?;
                    }
                    before.next_head()?;
                    continue;
                }
                let base_blocks = base_file.map_or(0, |base| base.found.blocks());
                let fresh = base.is_none() && !unknown;
                let mut file = open_file(&root_dir, &found.path)?;
                let (mut any, mut start) = (false, 0u64);
                range.clear();
                let mut flush = |spool: &mut Spool<'_, '_, F>, range: &mut Vec<u8>, start: u64| -> io::Result<bool> {
                    if range.is_empty() {
                        return Ok(false);
                    }
                    let length = range.len() as u64;
                    let body = EntryBody::File {
                        mode: found.mode,
                        mtime: found.mtime,
                        offset: start,
                        length,
                        size: found.size,
                    };
                    spool.entry(&CopyEntry { path: found.path.clone(), body }, range)?;
                    sent.entries += 1;
                    sent.bytes += length;
                    range.clear();
                    Ok(true)
                };
                for index in 0..found.blocks() {
                    let offset = index * VOLUME_COPY_BLOCK_BYTES;
                    let length = (found.size - offset).min(VOLUME_COPY_BLOCK_BYTES) as usize;
                    match &mut file {
                        Some(file) => read_block(file, length, &mut block)?,
                        None => {
                            block[..length].fill(0);
                            false
                        }
                    };
                    let digest = block_digest(&block[..length]);
                    record.block(&digest)?;
                    let was = if index < base_blocks { Some(base_block(&mut before)?) } else { None };
                    let zero = fresh && block[..length].iter().all(|byte| *byte == 0);
                    let changed = was != Some(digest) && !zero;
                    if !changed || (!range.is_empty() && start + range.len() as u64 != offset) {
                        any |= flush(&mut spool, &mut range, start)?;
                    }
                    if changed {
                        if range.is_empty() {
                            start = offset;
                        }
                        range.extend_from_slice(&block[..length]);
                        if range.len() as u64 >= VOLUME_COPY_RANGE_BYTES {
                            any |= flush(&mut spool, &mut range, start)?;
                        }
                    }
                }
                any |= flush(&mut spool, &mut range, start)?;
                let same_metadata = base_file.is_some_and(|base| {
                    base.found.size == found.size && base.found.mode == found.mode && base.found.mtime == found.mtime
                });
                if !any && !same_metadata {
                    let body = EntryBody::File {
                        mode: found.mode,
                        mtime: found.mtime,
                        offset: 0,
                        length: 0,
                        size: found.size,
                    };
                    spool.entry(&CopyEntry { path: found.path.clone(), body }, &[])?;
                    sent.entries += 1;
                }
                sent.files += 1;
            }
        }
        if base.is_some() {
            before.next_head()?;
        }
    }
    let end = CopyEnd {
        round,
        entries: sent.entries,
        files: sent.files,
        bytes: sent.bytes,
        skipped: walk.skipped(),
        manifest: manifest.finish(),
    };
    spool.end(&end)?;
    record.finish()?;
    Ok(sent)
}
