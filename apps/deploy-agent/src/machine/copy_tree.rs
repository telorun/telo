//! What both sides of a volume copy know of a volume's tree, on disk: a walk in the order of its paths' bytes,
//! following nothing, and records of what it found — each file's stat and a SHA-256 of every 64 KiB block — read
//! and written one at a time. A walk holds a bounded number of bytes of the entries it read, across every
//! directory it is in: a directory with more is read in sorted runs on disk and merged. No Node twin.

use std::collections::VecDeque;
use std::ffi::CStr;
use std::fs::File;
use std::io::{self, BufReader, BufWriter, Read, Write};
use std::os::fd::AsFd;
use std::path::{Path, PathBuf};

use rustix::fs::{openat, readlinkat, statat, AtFlags, Dir, FileType, Mode, OFlags, Stat};
use telo_deploy_agent_protocol::bounds::VOLUME_COPY_BLOCK_BYTES;
use telo_deploy_agent_protocol::{copy_path_violation, link_target_violation, ManifestDigest, ManifestKind, Mtime};

use crate::bounds::TREE_DEPTH;

/// What a path is, as the walk found it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Kind {
    Directory,
    File,
    Symlink(Vec<u8>),
}

/// One path of a tree and its stat.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Found {
    pub path: Vec<u8>,
    pub kind: Kind,
    pub mode: u32,
    pub size: u64,
    pub mtime: Mtime,
    pub ctime: Mtime,
    pub inode: u64,
}

impl Found {
    /// Blocks of 64 KiB a file of its size holds.
    pub fn blocks(&self) -> u64 {
        match self.kind {
            Kind::File => self.size.div_ceil(VOLUME_COPY_BLOCK_BYTES),
            _ => 0,
        }
    }

    /// Whether another stat of the same path says it is unchanged.
    pub fn same_as(&self, other: &Found) -> bool {
        self.kind == other.kind
            && self.mode == other.mode
            && self.size == other.size
            && self.mtime == other.mtime
            && self.ctime == other.ctime
            && self.inode == other.inode
    }

    /// Adds it to a manifest.
    pub fn manifest(&self, manifest: &mut ManifestDigest) -> io::Result<()> {
        let kind = match &self.kind {
            Kind::Directory => ManifestKind::Directory,
            Kind::File => ManifestKind::File { size: self.size },
            Kind::Symlink(target) => ManifestKind::Symlink { target },
        };
        manifest.add(&self.path, kind, self.mode, self.mtime.seconds).map_err(io::Error::other)
    }
}

fn time(seconds: i64, nanos: i64) -> Mtime {
    Mtime { seconds, nanos: u32::try_from(nanos).unwrap_or(0) }
}

// ---- sorted runs

/// What a sorted run on disk holds, one after the other, in the order of their keys.
trait RunRecord: Sized {
    fn key(&self) -> &[u8];
    /// Bytes it holds in memory.
    fn held(&self) -> u64;
    fn write(&self, out: &mut impl Write) -> io::Result<()>;
    /// The next one; `None` at the run's end.
    fn read(input: &mut impl Read) -> io::Result<Option<Self>>;
}

/// Merges sorted runs into one at `into`, the least first, a key once where `once`; answers the most bytes the
/// runs' heads held at once.
fn merge_runs<R: RunRecord>(runs: &[PathBuf], into: &Path, once: bool) -> io::Result<u64> {
    let mut heads = Vec::with_capacity(runs.len());
    for run in runs {
        let mut input = BufReader::new(File::open(run)?);
        let head = R::read(&mut input)?;
        heads.push((head, input));
    }
    let mut out = BufWriter::new(File::create(into)?);
    let mut most = 0u64;
    let mut last: Option<Vec<u8>> = None;
    loop {
        most = most.max(heads.iter().filter_map(|(head, _)| head.as_ref().map(R::held)).sum());
        let least = heads
            .iter()
            .enumerate()
            .filter_map(|(at, (head, _))| head.as_ref().map(|head| (head.key(), at)))
            .min()
            .map(|(_, at)| at);
        let Some(least) = least else { break };
        let (head, input) = &mut heads[least];
        let Some(record) = std::mem::replace(head, R::read(input)?) else { break };
        if once {
            if last.as_deref() == Some(record.key()) {
                continue;
            }
            last = Some(record.key().to_vec());
        }
        record.write(&mut out)?;
    }
    let file = out.into_inner().map_err(|error| error.into_error())?;
    file.sync_data()?;
    Ok(most)
}

/// Merges runs, `fan_in` at once, in passes, until one is left: its path. `fresh` names each file a pass writes,
/// and every run merged is removed. Answers the most bytes the heads of a merge held at once.
fn merge_passes<R: RunRecord>(
    mut runs: Vec<PathBuf>,
    fan_in: usize,
    once: bool,
    fresh: &mut impl FnMut() -> PathBuf,
) -> io::Result<(Option<PathBuf>, u64)> {
    let mut most = 0;
    while runs.len() > 1 {
        let mut next = Vec::with_capacity(runs.len().div_ceil(fan_in.max(2)));
        for group in runs.chunks(fan_in.max(2)) {
            if let [only] = group {
                next.push(only.clone());
                continue;
            }
            let into = fresh();
            most = most.max(merge_runs::<R>(group, &into, once)?);
            for run in group {
                std::fs::remove_file(run)?;
            }
            next.push(into);
        }
        runs = next;
    }
    Ok((runs.pop(), most))
}

fn put_bytes(out: &mut impl Write, bytes: &[u8]) -> io::Result<()> {
    out.write_all(&(bytes.len() as u32).to_le_bytes())?;
    out.write_all(bytes)
}

fn take<const N: usize>(input: &mut impl Read) -> io::Result<[u8; N]> {
    let mut bytes = [0; N];
    input.read_exact(&mut bytes)?;
    Ok(bytes)
}

fn take_bytes(input: &mut impl Read) -> io::Result<Vec<u8>> {
    let length = u32::from_le_bytes(take(input)?) as usize;
    if length > 2 * telo_deploy_agent_protocol::PATH_BYTES {
        return Err(io::Error::other("a record does not read"));
    }
    let mut bytes = vec![0; length];
    input.read_exact(&mut bytes)?;
    Ok(bytes)
}

/// The next length-prefixed bytes; `None` where the input ends before them.
fn next_bytes(input: &mut impl Read) -> io::Result<Option<Vec<u8>>> {
    match take_bytes(input) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(error) if error.kind() == io::ErrorKind::UnexpectedEof => Ok(None),
        Err(error) => Err(error),
    }
}

// ---- a walk

/// Where a walk and a copy's path log sort what does not fit: what a walk holds of its entries at most, the runs
/// merged at once, and the directory a walk's runs are written in, emptied whenever a walk begins there.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Spill {
    pub bytes: u64,
    pub runs: usize,
    pub directory: PathBuf,
}

/// The stat of a path one directory's entry names.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Entry {
    kind: Kind,
    mode: u32,
    size: u64,
    mtime: Mtime,
    ctime: Mtime,
    inode: u64,
}

/// What one directory's entry holds next: itself, or, with no entry, its subtree, which sorts as its name and a
/// `/`.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Item {
    key: Vec<u8>,
    entry: Option<Entry>,
}

impl RunRecord for Item {
    fn key(&self) -> &[u8] {
        &self.key
    }

    fn held(&self) -> u64 {
        let target = match &self.entry {
            Some(Entry { kind: Kind::Symlink(target), .. }) => target.len(),
            _ => 0,
        };
        (std::mem::size_of::<Item>() + self.key.len() + target) as u64
    }

    fn write(&self, out: &mut impl Write) -> io::Result<()> {
        put_bytes(out, &self.key)?;
        let Some(entry) = &self.entry else { return out.write_all(&[0]) };
        let (kind, target): (u8, &[u8]) = match &entry.kind {
            Kind::Directory => (b'd', b""),
            Kind::File => (b'f', b""),
            Kind::Symlink(target) => (b'l', target),
        };
        out.write_all(&[kind])?;
        put_bytes(out, target)?;
        for number in [u64::from(entry.mode), entry.size, entry.inode] {
            out.write_all(&number.to_le_bytes())?;
        }
        for time in [entry.mtime, entry.ctime] {
            out.write_all(&time.seconds.to_le_bytes())?;
            out.write_all(&time.nanos.to_le_bytes())?;
        }
        Ok(())
    }

    fn read(input: &mut impl Read) -> io::Result<Option<Self>> {
        let Some(key) = next_bytes(input)? else { return Ok(None) };
        let [kind] = take::<1>(input)?;
        if kind == 0 {
            return Ok(Some(Self { key, entry: None }));
        }
        let target = take_bytes(input)?;
        let kind = match kind {
            b'd' => Kind::Directory,
            b'f' => Kind::File,
            b'l' => Kind::Symlink(target),
            _ => return Err(io::Error::other("a walk's run does not read")),
        };
        let mut number = || Ok::<_, io::Error>(u64::from_le_bytes(take(input)?));
        let (mode, size, inode) = (number()?, number()?, number()?);
        let mut times = [Mtime::default(); 2];
        for time in &mut times {
            time.seconds = i64::from_le_bytes(take(input)?);
            time.nanos = u32::from_le_bytes(take(input)?);
        }
        let entry = Entry { kind, mode: mode as u32, size, mtime: times[0], ctime: times[1], inode };
        Ok(Some(Self { key, entry: Some(entry) }))
    }
}

/// A directory's items: held, or sorted into a file on disk read through one buffer.
enum Items {
    Held(VecDeque<Item>),
    Spilled { input: BufReader<File>, path: PathBuf },
}

struct Frame {
    dir: File,
    prefix: Vec<u8>,
    items: Items,
}

/// A tree's paths in the order of their bytes, below its root and following no link. What is neither a file, a
/// directory nor a link leading inside is counted and left out.
pub struct Walk {
    stack: Vec<Frame>,
    skipped: u64,
    spill: Spill,
    /// Bytes of the items held now, and the most held at once.
    held: u64,
    peak: u64,
    runs: u64,
}

fn opened_dir(dir: &impl AsFd, name: &[u8]) -> io::Result<File> {
    let flags = OFlags::RDONLY | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC;
    let name: &std::ffi::OsStr = std::os::unix::ffi::OsStrExt::from_bytes(name);
    Ok(File::from(openat(dir, name, flags, Mode::empty())?))
}

/// What a directory's entry is now, a link with its target; `None` where it is gone since it was read, or its
/// directory is.
fn entry_at(dir: &impl AsFd, name: &CStr) -> io::Result<Option<(Stat, Option<Vec<u8>>)>> {
    let gone = |error: rustix::io::Errno| matches!(error, rustix::io::Errno::NOENT | rustix::io::Errno::NOTDIR);
    let stat = match statat(dir, name, AtFlags::SYMLINK_NOFOLLOW) {
        Ok(stat) => stat,
        Err(error) if gone(error) => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    if FileType::from_raw_mode(stat.st_mode) != FileType::Symlink {
        return Ok(Some((stat, None)));
    }
    match readlinkat(dir, name, Vec::new()) {
        Ok(target) => Ok(Some((stat, Some(target.into_bytes())))),
        Err(error) if gone(error) => Ok(None),
        Err(error) => Err(error.into()),
    }
}

impl Walk {
    /// Begins a walk of `root`, its runs in `spill.directory`, which is emptied.
    pub fn open(root: &Path, spill: &Spill) -> io::Result<Self> {
        match std::fs::remove_dir_all(&spill.directory) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error),
            _ => {}
        }
        std::fs::create_dir_all(&spill.directory)?;
        let flags = OFlags::RDONLY | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC;
        let dir = File::from(openat(rustix::fs::CWD, root, flags, Mode::empty())?);
        let mut walk = Self { stack: Vec::new(), skipped: 0, spill: spill.clone(), held: 0, peak: 0, runs: 0 };
        let frame = walk.frame(dir, Vec::new())?;
        walk.stack.push(frame);
        Ok(walk)
    }

    /// What was left out.
    pub fn skipped(&self) -> u64 {
        self.skipped
    }

    /// The most bytes of entries it held at once.
    pub fn peak(&self) -> u64 {
        self.peak
    }

    fn hold(&mut self, bytes: u64) {
        self.held += bytes;
        self.peak = self.peak.max(self.held);
    }

    fn fresh(&mut self) -> PathBuf {
        self.runs += 1;
        self.spill.directory.join(format!("run.{}", self.runs))
    }

    /// Writes held items, in their order, as a run.
    fn write_run(&mut self, items: impl IntoIterator<Item = Item>) -> io::Result<PathBuf> {
        let path = self.fresh();
        let mut out = BufWriter::new(File::create(&path)?);
        for item in items {
            self.held -= item.held();
            item.write(&mut out)?;
        }
        out.flush()?;
        Ok(path)
    }

    /// Puts what every directory being walked holds on disk, so that the one being read has all there is.
    fn spill_frames(&mut self) -> io::Result<()> {
        for at in 0..self.stack.len() {
            let Items::Held(items) = &mut self.stack[at].items else { continue };
            if items.is_empty() {
                continue;
            }
            let items = std::mem::take(items);
            let path = self.write_run(items)?;
            let input = BufReader::new(File::open(&path)?);
            self.stack[at].items = Items::Spilled { input, path };
        }
        Ok(())
    }

    fn frame(&mut self, dir: File, prefix: Vec<u8>) -> io::Result<Frame> {
        let (mut batch, mut runs, mut spilled) = (Vec::new(), Vec::new(), false);
        for entry in Dir::read_from(&dir)? {
            let entry = entry?;
            let name = entry.file_name().to_bytes();
            if name == b"." || name == b".." {
                continue;
            }
            let path = if prefix.is_empty() { name.to_vec() } else { [&prefix[..], b"/", name].concat() };
            if copy_path_violation(&path).is_some() {
                self.skipped += 1;
                continue;
            }
            // One gone since it was read is no part of the tree.
            let Some((stat, target)) = entry_at(&dir, entry.file_name())? else { continue };
            let kind = match (FileType::from_raw_mode(stat.st_mode), target) {
                (FileType::Directory, _) => Kind::Directory,
                (FileType::RegularFile, _) => Kind::File,
                (FileType::Symlink, Some(target)) if link_target_violation(&path, &target).is_none() => {
                    Kind::Symlink(target)
                }
                _ => {
                    self.skipped += 1;
                    continue;
                }
            };
            let mut items = vec![Item { key: name.to_vec(), entry: Some(entry_of(kind, &stat)) }];
            if items[0].entry.as_ref().is_some_and(|entry| entry.kind == Kind::Directory) {
                if self.stack.len() < TREE_DEPTH {
                    items.push(Item { key: [name, b"/"].concat(), entry: None });
                } else {
                    self.skipped += 1;
                    continue;
                }
            }
            for item in items {
                let bytes = item.held();
                if self.held + bytes > self.spill.bytes {
                    if !spilled {
                        spilled = true;
                        self.spill_frames()?;
                    }
                    if self.held + bytes > self.spill.bytes && !batch.is_empty() {
                        batch.sort_unstable_by(|one: &Item, other| one.key.cmp(&other.key));
                        runs.push(self.write_run(std::mem::take(&mut batch))?);
                    }
                }
                self.hold(bytes);
                batch.push(item);
            }
        }
        batch.sort_unstable_by(|one, other| one.key.cmp(&other.key));
        if runs.is_empty() {
            return Ok(Frame { dir, prefix, items: Items::Held(batch.into()) });
        }
        if !batch.is_empty() {
            runs.push(self.write_run(batch)?);
        }
        let fan_in = self.spill.runs;
        let (merged, heads) = merge_passes::<Item>(runs, fan_in, false, &mut || self.fresh())?;
        self.peak = self.peak.max(self.held + heads);
        let path = merged.ok_or_else(|| io::Error::other("a directory's runs merged to none"))?;
        let input = BufReader::new(File::open(&path)?);
        Ok(Frame { dir, prefix, items: Items::Spilled { input, path } })
    }

    /// The next path, or `None` once the tree is walked.
    pub fn next(&mut self) -> io::Result<Option<Found>> {
        loop {
            let Some(frame) = self.stack.last_mut() else { return Ok(None) };
            let item = match &mut frame.items {
                Items::Held(items) => items.pop_front().inspect(|item| self.held -= item.held()),
                Items::Spilled { input, .. } => Item::read(input)?,
            };
            let Some(item) = item else {
                if let Some(Frame { items: Items::Spilled { path, .. }, .. }) = self.stack.pop() {
                    std::fs::remove_file(path)?;
                }
                continue;
            };
            let frame = self.stack.last().ok_or_else(|| io::Error::other("a walk lost its directory"))?;
            let path = |name: &[u8]| match frame.prefix.is_empty() {
                true => name.to_vec(),
                false => [&frame.prefix[..], b"/", name].concat(),
            };
            if let Some(entry) = item.entry {
                let path = path(&item.key);
                return Ok(Some(Found {
                    path,
                    kind: entry.kind,
                    mode: entry.mode,
                    size: entry.size,
                    mtime: entry.mtime,
                    ctime: entry.ctime,
                    inode: entry.inode,
                }));
            }
            let name = &item.key[..item.key.len() - 1];
            let path = path(name);
            // One that is gone, or is no directory now, was found as it was.
            let dir = match opened_dir(&frame.dir, name) {
                Ok(dir) => dir,
                Err(error) if matches!(error.raw_os_error(), Some(2 | 20 | 40)) => continue,
                Err(error) => return Err(error),
            };
            let next = self.frame(dir, path)?;
            self.stack.push(next);
        }
    }
}

impl Drop for Walk {
    /// What an unfinished walk sorted is removed; what cannot be is emptied by the next walk there.
    fn drop(&mut self) {
        for frame in self.stack.drain(..) {
            if let Items::Spilled { path, .. } = frame.items {
                if let Err(error) = std::fs::remove_file(&path) {
                    tracing::warn!(path = %path.display(), %error, "a walk's sorted run is left");
                }
            }
        }
    }
}

fn entry_of(kind: Kind, stat: &Stat) -> Entry {
    let size = match kind {
        Kind::File => stat.st_size as u64,
        _ => 0,
    };
    Entry {
        kind,
        mode: stat.st_mode & 0o7777,
        size,
        mtime: time(stat.st_mtime, stat.st_mtime_nsec as i64),
        ctime: time(stat.st_ctime, stat.st_ctime_nsec as i64),
        inode: stat.st_ino,
    }
}

// ---- records

/// What a record says of a path beyond its stat: whether its blocks are to be read again whatever the stat says.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Head {
    pub found: Found,
    pub racy: bool,
}

/// A tree's records, written in the walk's order: each a head, then one digest per block of a file.
pub struct RecordWriter {
    out: BufWriter<File>,
    path: PathBuf,
    blocks_left: u64,
}

impl RecordWriter {
    /// Writes to `path` beside its end, made the file's by [`finish`](Self::finish).
    pub fn create(path: &Path) -> io::Result<Self> {
        let writing = path.with_extension("writing");
        Ok(Self { out: BufWriter::new(File::create(&writing)?), path: path.to_owned(), blocks_left: 0 })
    }

    pub fn head(&mut self, head: &Head) -> io::Result<()> {
        if self.blocks_left > 0 {
            return Err(io::Error::other("a record's blocks are not all written"));
        }
        let found = &head.found;
        put_bytes(&mut self.out, &found.path)?;
        let (kind, target): (u8, &[u8]) = match &found.kind {
            Kind::Directory => (b'd', b""),
            Kind::File => (b'f', b""),
            Kind::Symlink(target) => (b'l', target),
        };
        self.out.write_all(&[kind, u8::from(head.racy)])?;
        put_bytes(&mut self.out, target)?;
        for number in [u64::from(found.mode), found.size, found.inode] {
            self.out.write_all(&number.to_le_bytes())?;
        }
        for time in [found.mtime, found.ctime] {
            self.out.write_all(&time.seconds.to_le_bytes())?;
            self.out.write_all(&time.nanos.to_le_bytes())?;
        }
        self.blocks_left = found.blocks();
        Ok(())
    }

    pub fn block(&mut self, digest: &[u8; 32]) -> io::Result<()> {
        if self.blocks_left == 0 {
            return Err(io::Error::other("a record holds more blocks than its file"));
        }
        self.blocks_left -= 1;
        self.out.write_all(digest)
    }

    pub fn finish(self) -> io::Result<()> {
        if self.blocks_left > 0 {
            return Err(io::Error::other("a record's blocks are not all written"));
        }
        let file = self.out.into_inner().map_err(|error| error.into_error())?;
        file.sync_all()?;
        std::fs::rename(self.path.with_extension("writing"), &self.path)
    }
}

/// Records read back in their order: a head, then its blocks, which are passed over where they are not read.
pub struct RecordReader {
    input: BufReader<File>,
    blocks_left: u64,
}

impl RecordReader {
    /// The records at `path`; none where there are none.
    pub fn open(path: &Path) -> io::Result<Option<Self>> {
        match File::open(path) {
            Ok(file) => Ok(Some(Self { input: BufReader::new(file), blocks_left: 0 })),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error),
        }
    }

    pub fn head(&mut self) -> io::Result<Option<Head>> {
        while self.blocks_left > 0 {
            self.block()?;
        }
        let path = match take_bytes(&mut self.input) {
            Ok(path) => path,
            Err(error) if error.kind() == io::ErrorKind::UnexpectedEof => return Ok(None),
            Err(error) => return Err(error),
        };
        let [kind, racy] = take::<2>(&mut self.input)?;
        let target = take_bytes(&mut self.input)?;
        let number = |input: &mut BufReader<File>| Ok::<_, io::Error>(u64::from_le_bytes(take(input)?));
        let (mode, size, inode) = (number(&mut self.input)?, number(&mut self.input)?, number(&mut self.input)?);
        let mut times = [Mtime::default(); 2];
        for time in &mut times {
            time.seconds = i64::from_le_bytes(take(&mut self.input)?);
            time.nanos = u32::from_le_bytes(take(&mut self.input)?);
        }
        let kind = match kind {
            b'd' => Kind::Directory,
            b'f' => Kind::File,
            b'l' => Kind::Symlink(target),
            _ => return Err(io::Error::other("a record does not read")),
        };
        let found = Found { path, kind, mode: mode as u32, size, mtime: times[0], ctime: times[1], inode };
        self.blocks_left = found.blocks();
        Ok(Some(Head { found, racy: racy == 1 }))
    }

    /// The next block's digest of the record read last.
    pub fn block(&mut self) -> io::Result<[u8; 32]> {
        if self.blocks_left == 0 {
            return Err(io::Error::other("a record holds no more blocks"));
        }
        self.blocks_left -= 1;
        take(&mut self.input)
    }
}

// ---- paths sent since a base

/// A path of a log's run.
struct LoggedPath(Vec<u8>);

impl RunRecord for LoggedPath {
    fn key(&self) -> &[u8] {
        &self.0
    }

    fn held(&self) -> u64 {
        (std::mem::size_of::<Self>() + self.0.len()) as u64
    }

    fn write(&self, out: &mut impl Write) -> io::Result<()> {
        put_bytes(out, &self.0)
    }

    fn read(input: &mut impl Read) -> io::Result<Option<Self>> {
        Ok(next_bytes(input)?.map(Self))
    }
}

/// Paths written in runs, each in order, read back merged in order once each: what was sent since the base, or
/// what a round touched. A run begins wherever a path is not after the one before; before there would be more
/// than `runs` of them, they are merged into one.
pub struct PathLog {
    directory: PathBuf,
    stem: String,
    runs: usize,
}

impl PathLog {
    pub fn new(directory: &Path, stem: &str, runs: usize) -> Self {
        Self { directory: directory.to_owned(), stem: stem.to_owned(), runs: runs.max(2) }
    }

    /// Its runs, by their numbers.
    fn runs(&self) -> io::Result<Vec<(u64, PathBuf)>> {
        let mut runs: Vec<(u64, PathBuf)> = Vec::new();
        let prefix = format!("{}.", self.stem);
        let entries = match std::fs::read_dir(&self.directory) {
            Ok(entries) => entries,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(error) => return Err(error),
        };
        for entry in entries {
            let name = entry?.file_name().to_string_lossy().into_owned();
            if let Some(number) = name.strip_prefix(&prefix).and_then(|rest| rest.parse::<u64>().ok()) {
                runs.push((number, self.directory.join(name)));
            }
        }
        runs.sort();
        Ok(runs)
    }

    fn run(&self, number: u64) -> PathBuf {
        self.directory.join(format!("{}.{number}", self.stem))
    }

    /// Merges every run into one, numbered 0. A kill anywhere leaves every path in some run.
    fn compact(&self, runs: Vec<(u64, PathBuf)>) -> io::Result<Vec<(u64, PathBuf)>> {
        if runs.len() < 2 {
            return Ok(runs);
        }
        let paths: Vec<PathBuf> = runs.iter().map(|(_, path)| path.clone()).collect();
        let mut passes = 0u64;
        let mut fresh = || {
            passes += 1;
            self.directory.join(format!("{}.merging-{passes}", self.stem))
        };
        let into = self.directory.join(format!("{}.merged", self.stem));
        // The runs themselves are kept until the merge is in their place.
        let mut groups: Vec<PathBuf> = Vec::new();
        for group in paths.chunks(self.runs) {
            let merged = fresh();
            merge_runs::<LoggedPath>(group, &merged, true)?;
            groups.push(merged);
        }
        if let [only] = groups.as_slice() {
            std::fs::rename(only, &into)?;
        } else {
            let (merged, _) = merge_passes::<LoggedPath>(groups, self.runs, true, &mut fresh)?;
            let merged = merged.ok_or_else(|| io::Error::other("a path log merged to none"))?;
            std::fs::rename(merged, &into)?;
        }
        std::fs::rename(&into, self.run(0))?;
        for (number, path) in runs.iter().rev() {
            if *number != 0 {
                std::fs::remove_file(path)?;
            }
        }
        Ok(vec![(0, self.run(0))])
    }

    /// Begins a run; what it is written goes after every run before it.
    pub fn append(&self) -> io::Result<PathAppender<'_>> {
        let mut runs = self.runs()?;
        if runs.len() >= self.runs {
            runs = self.compact(runs)?;
        }
        let next = runs.last().map_or(0, |(number, _)| number + 1);
        let file = std::fs::OpenOptions::new().create(true).append(true).open(self.run(next))?;
        Ok(PathAppender { log: self, out: Some(BufWriter::new(file)), last: None, count: runs.len() + 1, next })
    }

    /// Forgets every run, and whatever a merge of them left.
    pub fn clear(&self) -> io::Result<()> {
        let prefix = format!("{}.", self.stem);
        let entries = match std::fs::read_dir(&self.directory) {
            Ok(entries) => entries,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
            Err(error) => return Err(error),
        };
        for entry in entries {
            let entry = entry?;
            if entry.file_name().to_string_lossy().starts_with(&prefix) {
                std::fs::remove_file(entry.path())?;
            }
        }
        Ok(())
    }

    /// Every path once, in order, read from at most its bound of runs at once.
    pub fn read(&self) -> io::Result<PathMerge> {
        let mut runs = self.runs()?;
        if runs.len() > self.runs {
            runs = self.compact(runs)?;
        }
        let mut readers = Vec::new();
        for (_, run) in runs {
            let mut reader = BufReader::new(File::open(run)?);
            let first = next_bytes(&mut reader)?;
            readers.push((first, reader));
        }
        Ok(PathMerge { readers, last: None })
    }
}

pub struct PathAppender<'a> {
    log: &'a PathLog,
    out: Option<BufWriter<File>>,
    last: Option<Vec<u8>>,
    /// The runs there are, this one's included, and this one's number.
    count: usize,
    next: u64,
}

impl PathAppender<'_> {
    pub fn add(&mut self, path: &[u8]) -> io::Result<()> {
        if self.last.as_deref() == Some(path) {
            return Ok(());
        }
        if self.last.as_deref().is_some_and(|last| last > path) {
            self.flush()?;
            if self.count >= self.log.runs {
                drop(self.out.take());
                let runs = self.log.compact(self.log.runs()?)?;
                self.count = runs.len();
                self.next = runs.last().map_or(0, |(number, _)| *number);
            }
            self.next += 1;
            self.count += 1;
            self.out = Some(BufWriter::new(File::create(self.log.run(self.next))?));
        }
        if let Some(out) = &mut self.out {
            put_bytes(out, path)?;
        }
        self.last = Some(path.to_vec());
        Ok(())
    }

    /// Has what was added on disk.
    pub fn flush(&mut self) -> io::Result<()> {
        if let Some(out) = &mut self.out {
            out.flush()?;
            out.get_ref().sync_data()?;
        }
        Ok(())
    }
}

pub struct PathMerge {
    readers: Vec<(Option<Vec<u8>>, BufReader<File>)>,
    last: Option<Vec<u8>>,
}

impl PathMerge {
    /// The runs it reads from at once.
    pub fn readers(&self) -> usize {
        self.readers.len()
    }

    /// The least path not read yet.
    pub fn peek(&self) -> Option<&[u8]> {
        self.readers.iter().filter_map(|(head, _)| head.as_deref()).min()
    }

    pub fn next(&mut self) -> io::Result<Option<Vec<u8>>> {
        loop {
            let Some(least) = self.peek().map(<[u8]>::to_vec) else { return Ok(None) };
            for (head, reader) in &mut self.readers {
                while head.as_deref() == Some(least.as_slice()) {
                    *head = next_bytes(reader)?;
                }
            }
            if self.last.as_deref() != Some(least.as_slice()) {
                self.last = Some(least.clone());
                return Ok(Some(least));
            }
        }
    }

    /// Passes over every path before `path`; whether `path` itself is one.
    pub fn holds(&mut self, path: &[u8]) -> io::Result<bool> {
        while self.peek().is_some_and(|least| least < path) {
            self.next()?;
        }
        Ok(self.peek() == Some(path))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!("telo-copy-tree-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&path);
        std::fs::create_dir_all(&path).unwrap();
        path
    }

    fn spill(bytes: u64, runs: usize, directory: PathBuf) -> Spill {
        Spill { bytes, runs, directory }
    }

    /// Every path a walk finds, the most bytes it held, and the runs it wrote.
    fn paths(root: &Path, spill: &Spill) -> (Vec<Vec<u8>>, u64, u64) {
        let mut walk = Walk::open(root, spill).unwrap();
        let mut paths = Vec::new();
        while let Some(found) = walk.next().unwrap() {
            paths.push(found.path);
        }
        (paths, walk.peak(), walk.runs)
    }

    #[test]
    fn a_walk_is_in_the_order_of_the_paths_bytes_and_follows_nothing() {
        let root = scratch("walk");
        for dir in ["a", "a/z", "b"] {
            std::fs::create_dir(root.join(dir)).unwrap();
        }
        for file in ["a-c", "a.b", "a/z/f", "a0", "b/x"] {
            std::fs::write(root.join(file), b"x").unwrap();
        }
        std::os::unix::fs::symlink("../a0", root.join("b/in")).unwrap();
        std::os::unix::fs::symlink("../../etc", root.join("b/out")).unwrap();
        std::os::unix::net::UnixListener::bind(root.join("sock")).unwrap();
        let sorting = scratch("walk-spill");
        let mut walk = Walk::open(&root, &spill(1 << 20, 16, sorting.clone())).unwrap();
        let mut paths = Vec::new();
        while let Some(found) = walk.next().unwrap() {
            paths.push(String::from_utf8(found.path).unwrap());
        }
        let mut sorted = paths.clone();
        sorted.sort();
        assert_eq!(paths, sorted);
        assert_eq!(paths, ["a", "a-c", "a.b", "a/z", "a/z/f", "a0", "b", "b/in", "b/x"]);
        assert_eq!(walk.skipped(), 2, "a link leading out and a socket");
        std::fs::remove_dir_all(&root).unwrap();
        std::fs::remove_dir_all(&sorting).unwrap();
    }

    #[test]
    fn a_walk_within_its_bound_sorts_on_disk_in_the_order_it_holds_in_memory() {
        let root = scratch("bounded");
        let sorting = scratch("bounded-spill");
        for dir in ["a", "big", "big/nested", "big/nested/deeper", "c", "c/d"] {
            std::fs::create_dir(root.join(dir)).unwrap();
        }
        for at in 0..20_000u32 {
            // Names whose order is not the order they are made in.
            std::fs::write(root.join(format!("big/{:05}-{}", (at * 7919) % 20_000, at % 3)), b"").unwrap();
        }
        for file in ["a/x", "a0", "big-", "big.", "big/nested/deeper/f", "big/nested/g", "c/d/e", "z"] {
            std::fs::write(root.join(file), b"x").unwrap();
        }
        let (held, _, none) = paths(&root, &spill(u64::MAX, 16, sorting.clone()));
        assert_eq!(none, 0);
        let bound = spill(4096, 3, sorting.clone());
        let (sorted, peak, runs) = paths(&root, &bound);
        assert!(runs > 100, "it sorted on disk in {runs} runs");
        assert_eq!(sorted.len(), held.len());
        assert!(sorted == held, "the same order either way");
        assert!(peak <= 4096, "it held {peak} bytes");
        let left: Vec<_> = std::fs::read_dir(&sorting).unwrap().collect();
        assert!(left.is_empty(), "no run is left: {left:?}");
        std::fs::remove_dir_all(&root).unwrap();
        std::fs::remove_dir_all(&sorting).unwrap();
    }

    #[test]
    fn an_entry_gone_since_its_directory_was_read_is_none() {
        let root = scratch("gone");
        std::fs::write(root.join("file"), b"x").unwrap();
        let dir = File::open(&root).unwrap();
        assert!(entry_at(&dir, c"missing").unwrap().is_none());
        assert!(entry_at(&dir, c"file/below").unwrap().is_none(), "its directory is no directory now");
        assert!(entry_at(&dir, c"file").unwrap().is_some());
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn a_path_log_of_many_runs_reads_back_each_path_once_from_few_runs_at_once() {
        let root = scratch("runs");
        let log = PathLog::new(&root, "sent", 3);
        let mut appender = log.append().unwrap();
        // Each path before the one added last begins a run: forty of them.
        for at in (0..40u32).rev() {
            appender.add(format!("p{at:02}").as_bytes()).unwrap();
            appender.add(format!("p{:02}", (at + 7) % 40).as_bytes()).unwrap();
        }
        appender.flush().unwrap();
        drop(appender);
        let mut merged = log.read().unwrap();
        assert!(merged.readers() <= 3, "{} runs read at once", merged.readers());
        let mut read = Vec::new();
        while let Some(path) = merged.next().unwrap() {
            read.push(String::from_utf8(path).unwrap());
        }
        let expected: Vec<String> = (0..40u32).map(|at| format!("p{at:02}")).collect();
        assert_eq!(read, expected);
        log.clear().unwrap();
        assert!(std::fs::read_dir(&root).unwrap().next().is_none(), "nothing of it is left");
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn records_and_path_logs_read_back_in_order() {
        let root = scratch("records");
        let at = root.join("base");
        let mut writer = RecordWriter::create(&at).unwrap();
        let found = |path: &str, kind: Kind, size: u64| Found {
            path: path.as_bytes().to_vec(),
            kind,
            mode: 0o640,
            size,
            mtime: Mtime { seconds: 5, nanos: 6 },
            ctime: Mtime { seconds: -7, nanos: 8 },
            inode: 9,
        };
        let heads = [
            Head { found: found("a", Kind::Directory, 0), racy: false },
            Head { found: found("a/f", Kind::File, 65_537), racy: true },
            Head { found: found("l", Kind::Symlink(b"a/f".to_vec()), 0), racy: false },
        ];
        for head in &heads {
            writer.head(head).unwrap();
            for block in 0..head.found.blocks() {
                writer.block(&[block as u8; 32]).unwrap();
            }
        }
        writer.finish().unwrap();
        let mut reader = RecordReader::open(&at).unwrap().unwrap();
        assert_eq!(reader.head().unwrap().unwrap(), heads[0]);
        assert_eq!(reader.head().unwrap().unwrap(), heads[1]);
        assert_eq!(reader.block().unwrap(), [0; 32]);
        // The second block is passed over.
        assert_eq!(reader.head().unwrap().unwrap(), heads[2]);
        assert_eq!(reader.head().unwrap(), None);

        let log = PathLog::new(&root, "sent", 16);
        let mut appender = log.append().unwrap();
        for path in ["b", "d", "a", "c", "d"] {
            appender.add(path.as_bytes()).unwrap();
        }
        appender.flush().unwrap();
        drop(appender);
        let mut appender = log.append().unwrap();
        appender.add(b"e").unwrap();
        appender.flush().unwrap();
        let mut merged = log.read().unwrap();
        assert!(merged.holds(b"c").unwrap() && !merged.holds(b"cc").unwrap());
        let mut rest = Vec::new();
        while let Some(path) = merged.next().unwrap() {
            rest.push(String::from_utf8(path).unwrap());
        }
        assert_eq!(rest, ["d", "e"]);
        log.clear().unwrap();
        assert_eq!(log.read().unwrap().next().unwrap(), None);
        std::fs::remove_dir_all(&root).unwrap();
    }
}
