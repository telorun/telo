use std::collections::HashSet;
use std::fmt;
use std::io::{self, Read};
use std::ops::Range;

use crate::bounds::{bounds_for, ArchiveBounds};
use crate::errors::{malformed, too_large, ArchiveError, ArchiveErrorCode, TransferError};
use crate::index_file::{
    assert_index_size, below_app_root, parse_archive_index, ArchiveIndex, APP_ROOT, INDEX_PATH,
};
use crate::links::LinkTargets;
use crate::source_index::{
    below_source_root, excluded_source_name, parse_source_index, SourceIndex, SOURCE_INDEX_PATH, SOURCE_ROOT,
};
use crate::listing::{ListingDigest, ListingMode};
use crate::paths::{assert_path, link_target_violation, quoted, PathRegistry};
use crate::sha256::{sha256, Sha256Hasher, Sha2Sha256};
use crate::streams::{Gunzip, CHUNK};
use crate::tar_format::{
    decode_header, decode_pax, is_zero, padding, PaxRecords, TarHeader, BLOCK, MAX_PAX_BYTES, TYPE_FILE,
    TYPE_LINK, TYPE_PAX,
};

#[derive(Debug, Clone)]
pub struct UnpackOptions {
    /// `sha256:<hex>`: what the listing must hash to.
    pub expected_digest: String,
    /// A tree with links, instead of an application archive.
    pub links: bool,
    /// The profile's own when left out.
    pub bounds: Option<ArchiveBounds>,
}

/// What a source archive is read against.
#[derive(Debug, Clone)]
pub struct SourceUnpackOptions {
    /// `sha256:<hex>`: what the listing must hash to.
    pub expected_digest: String,
    /// The application archive's own when left out.
    pub bounds: Option<ArchiveBounds>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UnpackResult {
    pub digest: String,
    /// The application's index; absent for a tree unpacked with links and for a source archive.
    pub index: Option<ArchiveIndex>,
    /// The source archive's index; absent for every other kind.
    pub source: Option<SourceIndex>,
    pub entries: u64,
    pub unpacked_bytes: u64,
    pub compressed_bytes: u64,
}

/// What an archive holds, as it arrives.
#[derive(Debug, PartialEq, Eq)]
pub enum ArchiveEvent<'a> {
    /// The input is spent: feed more, or [`ArchiveReader::finish`].
    NeedInput,
    /// A file follows: its [`Data`](Self::Data), then its [`FileEnd`](Self::FileEnd).
    File { path: &'a str, executable: bool, size: u64 },
    Data(&'a [u8]),
    FileEnd,
    Link { path: &'a str, target: &'a str },
}

enum Step {
    NeedInput,
    File,
    Data(Range<usize>),
    FileEnd,
    Link,
}

enum State {
    /// A header block, or the end marker's first.
    Header,
    SecondZeroBlock,
    /// The end marker was read; nothing may follow.
    End,
    PaxData { left: u64 },
    Content { left: u64 },
    /// What fills an entry to whole blocks; `zero` so far.
    Padding { left: usize, zero: bool, of: Padded },
}

#[derive(Clone, Copy)]
enum Padded {
    Pax,
    File { sha256: [u8; 32] },
}

struct Entry {
    path: String,
    target: String,
    size: u64,
    executable: bool,
    index: bool,
}

/// Reads a gzipped tar as its bytes arrive and refuses everything it does not understand: only
/// regular files (and links, for a tree), only the pax keys `path` / `linkpath`, no trailing data, no
/// path the rules refuse, and the bounds counted as bytes arrive. Every entry is handed over **before
/// the whole is known good**, so nothing may be kept before [`finish`](Self::finish) answers. It holds
/// the links' text, a hash per entry and directory, the index and one chunk, whatever the sizes.
///
/// A refusal is final: every later call answers it again.
pub struct ArchiveReader<H = Sha2Sha256> {
    expected_digest: String,
    profile: Profile,
    links: bool,
    bounds: ArchiveBounds,
    gunzip: Gunzip,
    compressed: u64,
    unread: Range<usize>,
    state: State,
    block: [u8; BLOCK],
    filled: usize,
    /// A pax block or the index, being read.
    held: Vec<u8>,
    pax: Option<PaxRecords>,
    entry: Entry,
    hasher: H,
    registry: PathRegistry<H>,
    listing: ListingDigest<H>,
    link_targets: LinkTargets,
    index: Option<ArchiveIndex>,
    source: Option<SourceIndex>,
    missing_modules: HashSet<String>,
    /// The last path, the index's apart.
    previous: Option<String>,
    entries: u64,
    unpacked: u64,
    failure: Option<ArchiveError>,
}

/// The kinds of archive one reader reads.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Profile {
    Application,
    Tree,
    Source,
}

impl Profile {
    fn index_path(self) -> Option<&'static str> {
        match self {
            Self::Application => Some(INDEX_PATH),
            Self::Source => Some(SOURCE_INDEX_PATH),
            Self::Tree => None,
        }
    }

    fn article(self) -> &'static str {
        match self {
            Self::Source => "a source",
            _ => "an application",
        }
    }

    /// The other indexed kind's index and how it is named, which this reader refuses by name.
    fn other(self) -> Option<(&'static str, &'static str)> {
        match self {
            Self::Application => Some((SOURCE_INDEX_PATH, "a source")),
            Self::Source => Some((INDEX_PATH, "an application")),
            Self::Tree => None,
        }
    }
}

impl<H: Sha256Hasher> ArchiveReader<H> {
    pub fn new(options: UnpackOptions) -> Self {
        let profile = if options.links { Profile::Tree } else { Profile::Application };
        Self::with_profile(profile, options.expected_digest, options.bounds)
    }

    /// A reader of a source archive: `telo-source.json` first, every other entry a regular file below
    /// `src/` and outside `node_modules`, `.telo` and `.git`, under the application archive's bounds.
    pub fn new_source(options: SourceUnpackOptions) -> Self {
        Self::with_profile(Profile::Source, options.expected_digest, options.bounds)
    }

    fn with_profile(profile: Profile, expected_digest: String, bounds: Option<ArchiveBounds>) -> Self {
        let links = profile == Profile::Tree;
        let bounds = bounds_for(links, bounds);
        Self {
            expected_digest,
            profile,
            links,
            registry: PathRegistry::new(&bounds),
            link_targets: LinkTargets::new(&bounds),
            bounds,
            gunzip: Gunzip::new(),
            compressed: 0,
            unread: 0..0,
            state: State::Header,
            block: [0; BLOCK],
            filled: 0,
            held: Vec::new(),
            pax: None,
            entry: Entry { path: String::new(), target: String::new(), size: 0, executable: false, index: false },
            hasher: H::new(),
            listing: ListingDigest::new(),
            index: None,
            source: None,
            missing_modules: HashSet::new(),
            previous: None,
            entries: 0,
            unpacked: 0,
            failure: None,
        }
    }

    /// Takes what it needs from `input`, leaving the rest in it, and answers the next thing read.
    /// [`ArchiveEvent::NeedInput`] means `input` is empty.
    pub fn next_event(&mut self, input: &mut &[u8]) -> Result<ArchiveEvent<'_>, ArchiveError> {
        match self.guarded(input)? {
            Step::NeedInput => Ok(ArchiveEvent::NeedInput),
            Step::File => Ok(ArchiveEvent::File {
                path: &self.entry.path,
                executable: self.entry.executable,
                size: self.entry.size,
            }),
            Step::Data(range) => Ok(ArchiveEvent::Data(self.gunzip.inflated(range))),
            Step::FileEnd => Ok(ArchiveEvent::FileEnd),
            Step::Link => {
                Ok(ArchiveEvent::Link { path: &self.entry.path, target: &self.entry.target })
            }
        }
    }

    /// The whole archive was fed and its events read: what it holds, once its digest is the expected one.
    pub fn finish(mut self) -> Result<UnpackResult, ArchiveError> {
        if !matches!(self.guarded(&mut &[][..])?, Step::NeedInput) {
            return Err(malformed("truncated", "The archive was finished before all of it was read."));
        }
        if !self.gunzip.finished() {
            return Err(malformed("gzip-invalid", "The archive is not valid gzip."));
        }
        match self.state {
            State::End => {}
            State::Header if self.filled == 0 => {
                return Err(malformed("truncated", "The archive ends without its end marker."));
            }
            State::SecondZeroBlock if self.filled == 0 => return Err(end_marker_invalid()),
            _ => return Err(malformed("truncated", "The archive ends inside an entry.")),
        }
        if let Some(index_path) = self.profile.index_path() {
            if self.index.is_none() && self.source.is_none() {
                return Err(malformed("index-missing", format!("The archive holds no {index_path}.")));
            }
        }
        if let Some(path) = self.missing_modules.iter().min() {
            let message = match self.profile {
                Profile::Source => {
                    format!("{SOURCE_INDEX_PATH}: the entry {} is not a file of the archive.", quoted(path))
                }
                _ => format!("{INDEX_PATH}: the module {} is not a file of the archive.", quoted(path)),
            };
            return Err(malformed("index-invalid", message));
        }
        self.link_targets.check_confinement::<H>()?;
        let digest = self.listing.finish();
        if digest != self.expected_digest {
            return Err(ArchiveError {
                code: ArchiveErrorCode::DigestMismatch,
                reason: "digest-mismatch",
                message: format!(
                    "The archive's content digests to {digest}, not the expected {}.",
                    self.expected_digest
                ),
            });
        }
        Ok(UnpackResult {
            digest,
            index: self.index,
            source: self.source,
            entries: self.entries,
            unpacked_bytes: self.unpacked,
            compressed_bytes: self.compressed,
        })
    }

    fn guarded(&mut self, input: &mut &[u8]) -> Result<Step, ArchiveError> {
        if let Some(failure) = &self.failure {
            return Err(failure.clone());
        }
        let step = self.advance(input);
        if let Err(error) = &step {
            self.failure = Some(error.clone());
        }
        step
    }

    fn advance(&mut self, input: &mut &[u8]) -> Result<Step, ArchiveError> {
        if self.compressed + input.len() as u64 > self.bounds.max_compressed_bytes {
            let bound = self.bounds.max_compressed_bytes;
            return Err(too_large(
                "compressed-too-large",
                format!("The archive exceeds {bound} compressed bytes."),
            ));
        }
        loop {
            match self.state {
                State::Content { left: 0 } => {
                    let sha256 = std::mem::replace(&mut self.hasher, H::new()).finish();
                    let left = padding(self.entry.size);
                    self.state = State::Padding { left, zero: true, of: Padded::File { sha256 } };
                    if !self.entry.index {
                        return Ok(Step::FileEnd);
                    }
                    continue;
                }
                State::PaxData { left: 0 } => {
                    let left = padding(self.held.len() as u64);
                    self.state = State::Padding { left, zero: true, of: Padded::Pax };
                    continue;
                }
                State::Padding { left: 0, zero, of } => {
                    self.state = State::Header;
                    if !zero {
                        return Err(malformed("padding-invalid", "An entry's padding is not zero."));
                    }
                    self.padded(of)?;
                    continue;
                }
                _ => {}
            }
            if self.unread.is_empty() {
                let offered = input.len();
                self.unread = self.gunzip.read(input)?;
                self.compressed += (offered - input.len()) as u64;
                if self.unread.is_empty() {
                    return Ok(Step::NeedInput);
                }
            }
            match &mut self.state {
                State::Header | State::SecondZeroBlock => {
                    let taken = take(&mut self.unread, BLOCK - self.filled);
                    let piece = self.gunzip.inflated(taken);
                    self.block[self.filled..self.filled + piece.len()].copy_from_slice(piece);
                    self.filled += piece.len();
                    if self.filled == BLOCK {
                        self.filled = 0;
                        if let Some(step) = self.block_read()? {
                            return Ok(step);
                        }
                    }
                }
                State::End => return Err(malformed("trailing-data", "Data follows the end marker.")),
                State::PaxData { left } => {
                    let taken = take(&mut self.unread, usize::try_from(*left).unwrap_or(usize::MAX));
                    *left -= taken.len() as u64;
                    self.held.extend_from_slice(self.gunzip.inflated(taken));
                }
                State::Content { left } => {
                    let taken = take(&mut self.unread, usize::try_from(*left).unwrap_or(usize::MAX));
                    *left -= taken.len() as u64;
                    self.hasher.update(self.gunzip.inflated(taken.clone()));
                    if !self.entry.index {
                        return Ok(Step::Data(taken));
                    }
                    self.held.extend_from_slice(self.gunzip.inflated(taken));
                }
                State::Padding { left, zero, .. } => {
                    let taken = take(&mut self.unread, *left);
                    *left -= taken.len();
                    *zero &= is_zero(self.gunzip.inflated(taken));
                }
            }
        }
    }

    /// A whole block where a header, or the end marker's second block, stands.
    fn block_read(&mut self) -> Result<Option<Step>, ArchiveError> {
        let zero = is_zero(&self.block);
        if matches!(self.state, State::SecondZeroBlock) {
            if !zero {
                return Err(end_marker_invalid());
            }
            self.state = State::End;
            return Ok(None);
        }
        if zero {
            self.state = State::SecondZeroBlock;
            return Ok(None);
        }
        let header = decode_header(&self.block)?;
        if header.kind == TYPE_PAX {
            if self.pax.is_some() {
                return Err(malformed("pax-invalid", "A pax header follows another."));
            }
            if header.size == 0 || header.size > MAX_PAX_BYTES {
                return Err(malformed("pax-invalid", "A pax header's size is out of range."));
            }
            self.held.clear();
            self.state = State::PaxData { left: header.size };
            return Ok(None);
        }
        let step = self.entry_read(header)?;
        Ok(if self.entry.index { None } else { Some(step) })
    }

    fn entry_read(&mut self, header: TarHeader) -> Result<Step, ArchiveError> {
        if header.kind != TYPE_FILE && header.kind != TYPE_LINK {
            let kind = quoted(&char::from(header.kind).to_string());
            return Err(malformed("entry-type-refused", format!("A tar entry of type {kind} is not read.")));
        }
        let is_link = header.kind == TYPE_LINK;
        if is_link && !self.links {
            let kind = self.profile.article();
            return Err(malformed("link-not-allowed", format!("{kind} archive holds regular files only.")));
        }
        self.entries += 1;
        if self.entries > self.bounds.max_entries {
            let bound = self.bounds.max_entries;
            return Err(too_large("too-many-entries", format!("The archive holds more than {bound} entries.")));
        }

        let pax = self.pax.take().unwrap_or_default();
        let path = decode_text(pax.path.unwrap_or(header.path), "path")?;
        assert_path(&path)?;
        let index_path = self.profile.index_path();
        let is_index = index_path.is_some() && self.entries == 1;
        if let Some(index_path) = index_path.filter(|index_path| is_index && path != *index_path) {
            if let Some((other, kind)) = self.profile.other().filter(|(other, _)| path == *other) {
                let this = self.profile.article();
                return Err(malformed(
                    "archive-kind-mismatch",
                    format!("The archive is {kind} archive (its first entry is {other}), not {this} archive."),
                ));
            }
            return Err(malformed("index-not-first", format!("The first entry must be {index_path}.")));
        }
        if !is_index {
            match self.profile {
                Profile::Application if !below_app_root(&path) => {
                    return Err(malformed(
                        "path-outside-app",
                        format!("The path {} is not below {APP_ROOT}/.", quoted(&path)),
                    ));
                }
                Profile::Source if !below_source_root(&path) => {
                    return Err(malformed(
                        "path-outside-source",
                        format!("The path {} is not below {SOURCE_ROOT}/.", quoted(&path)),
                    ));
                }
                Profile::Source => {
                    if let Some(name) = excluded_source_name(&path) {
                        return Err(malformed(
                            "path-excluded",
                            format!("The path {} lies in {name}, which a source archive never holds.", quoted(&path)),
                        ));
                    }
                }
                _ => {}
            }
            if let Some(previous) = self.previous.as_ref().filter(|previous| **previous >= path) {
                let (path, previous) = (quoted(&path), quoted(previous));
                return Err(malformed(
                    "order-invalid",
                    format!("The path {path} is not after {previous} in path order."),
                ));
            }
            self.previous = Some(path.clone());
        }
        self.registry.add(&path)?;

        if is_link {
            return self.link_read(path, pax.linkpath.unwrap_or(header.linkname), header.size);
        }
        if header.size > self.bounds.max_unpacked_bytes - self.unpacked {
            return Err(self.too_much_content());
        }
        if let Some(index_path) = index_path.filter(|_| is_index) {
            assert_index_size(header.size, index_path)?;
        }
        self.unpacked += header.size;
        self.missing_modules.remove(&path);
        self.held.clear();
        self.state = State::Content { left: header.size };
        self.entry = Entry {
            path,
            target: String::new(),
            size: header.size,
            executable: header.executable,
            index: is_index,
        };
        Ok(Step::File)
    }

    fn link_read(&mut self, path: String, target: Vec<u8>, size: u64) -> Result<Step, ArchiveError> {
        if size != 0 {
            return Err(malformed("link-has-content", "A link entry carries content."));
        }
        let target = decode_text(target, "link target")?;
        if let Some(violation) = link_target_violation(&target) {
            let path = quoted(&path);
            return Err(malformed(
                violation,
                format!("The link {path} has a target that is refused ({violation})."),
            ));
        }
        self.unpacked += target.len() as u64;
        if self.unpacked > self.bounds.max_unpacked_bytes {
            return Err(self.too_much_content());
        }
        self.link_targets.add(&path, &target)?;
        let digest = sha256::<H>(target.as_bytes());
        self.listing.add(&path, ListingMode::Link, target.len() as u64, &digest);
        self.entry = Entry { path, target, size: 0, executable: false, index: false };
        Ok(Step::Link)
    }

    /// An entry's last block is complete: a pax block is read, or a file takes its place in the listing.
    fn padded(&mut self, of: Padded) -> Result<(), ArchiveError> {
        match of {
            Padded::Pax => self.pax = Some(decode_pax(&self.held, self.links)?),
            Padded::File { sha256 } => {
                let Entry { path, size, executable, index, .. } = &self.entry;
                let mode = ListingMode::of(*executable);
                if *index {
                    if self.profile == Profile::Source {
                        let parsed = parse_source_index(&self.held)?;
                        self.missing_modules = HashSet::from([parsed.entry.clone()]);
                        self.source = Some(parsed);
                    } else {
                        let parsed = parse_archive_index(&self.held)?;
                        self.missing_modules = parsed.modules.iter().map(|module| module.path.clone()).collect();
                        self.index = Some(parsed);
                    }
                    self.held = Vec::new();
                    self.listing.hold(path, mode, *size, &sha256);
                } else {
                    self.listing.add(path, mode, *size, &sha256);
                }
            }
        }
        Ok(())
    }

    fn too_much_content(&self) -> ArchiveError {
        let bound = self.bounds.max_unpacked_bytes;
        too_large("too-much-content", format!("The archive holds more than {bound} bytes of content."))
    }
}

fn end_marker_invalid() -> ArchiveError {
    malformed("end-marker-invalid", "The end marker is not two zero blocks.")
}

/// Takes up to `limit` off the front of what is unread.
fn take(unread: &mut Range<usize>, limit: usize) -> Range<usize> {
    let end = unread.end.min(unread.start.saturating_add(limit));
    let taken = unread.start..end;
    unread.start = end;
    taken
}

fn decode_text(bytes: Vec<u8>, what: &str) -> Result<String, ArchiveError> {
    String::from_utf8(bytes).map_err(|_| malformed("not-utf8", format!("A {what} is not UTF-8.")))
}

/// Where an archive lands. Every entry is handed over as it arrives, before the whole is known good,
/// so a sink writes only below a fresh directory (exclusive create, no link following) and makes it
/// visible in `commit`, which runs only after the digest matched; `abort` discards it, the file being
/// written included.
pub trait ArchiveSink {
    fn open_file(&mut self, path: &str, executable: bool, size: u64) -> io::Result<()>;
    fn write(&mut self, chunk: &[u8]) -> io::Result<()>;
    fn close_file(&mut self) -> io::Result<()>;
    fn create_link(&mut self, path: &str, target: &str) -> io::Result<()>;
    fn commit(&mut self) -> io::Result<()>;
    fn abort(&mut self, error: &TransferError) -> io::Result<()>;
}

/// An unpacking that stopped, and the failure to discard what it wrote, if that failed too.
#[derive(Debug)]
pub struct UnpackFailure {
    pub error: TransferError,
    pub abort_failure: Option<io::Error>,
}

impl fmt::Display for UnpackFailure {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.error.fmt(f)?;
        match &self.abort_failure {
            None => Ok(()),
            Some(abort) => write!(f, " (and what was written could not be discarded: {abort})"),
        }
    }
}

impl std::error::Error for UnpackFailure {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        Some(&self.error)
    }
}

/// Unpacks `source` into `sink`, which commits only a whole archive of the expected digest and is
/// aborted otherwise. A source that fails is reported as it failed, never as a malformed archive.
pub fn unpack_archive<H: Sha256Hasher>(
    options: UnpackOptions,
    source: &mut impl Read,
    sink: &mut impl ArchiveSink,
) -> Result<UnpackResult, UnpackFailure> {
    unpack_into(ArchiveReader::<H>::new(options), source, sink).map_err(|error| {
        let abort_failure = sink.abort(&error).err();
        UnpackFailure { error, abort_failure }
    })
}

/// [`unpack_archive`] for a source archive: the result carries its `source` index.
pub fn unpack_source<H: Sha256Hasher>(
    options: SourceUnpackOptions,
    source: &mut impl Read,
    sink: &mut impl ArchiveSink,
) -> Result<UnpackResult, UnpackFailure> {
    unpack_into(ArchiveReader::<H>::new_source(options), source, sink).map_err(|error| {
        let abort_failure = sink.abort(&error).err();
        UnpackFailure { error, abort_failure }
    })
}

fn unpack_into<H: Sha256Hasher>(
    mut reader: ArchiveReader<H>,
    source: &mut impl Read,
    sink: &mut impl ArchiveSink,
) -> Result<UnpackResult, TransferError> {
    let mut buffer = vec![0; CHUNK];
    loop {
        let read = match source.read(&mut buffer) {
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            read => read?,
        };
        if read == 0 {
            break;
        }
        let mut input = &buffer[..read];
        loop {
            match reader.next_event(&mut input)? {
                ArchiveEvent::NeedInput => break,
                ArchiveEvent::File { path, executable, size } => sink.open_file(path, executable, size)?,
                ArchiveEvent::Data(chunk) => sink.write(chunk)?,
                ArchiveEvent::FileEnd => sink.close_file()?,
                ArchiveEvent::Link { path, target } => sink.create_link(path, target)?,
            }
        }
    }
    let result = reader.finish()?;
    sink.commit()?;
    Ok(result)
}
