use std::collections::HashSet;
use std::io::{self, Read, Write};

use crate::bounds::{bounds_for, ArchiveBounds};
use crate::errors::{malformed, too_large, ArchiveError, TransferError};
use crate::index_file::{
    assert_index_size, below_app_root, serialize_archive_index, validate_archive_index, ArchiveIndex, APP_ROOT, INDEX_PATH,
};
use crate::links::LinkTargets;
use crate::listing::{ListingDigest, ListingMode};
use crate::paths::{assert_path, link_target_violation, quoted, PathRegistry};
use crate::sha256::{sha256, Sha256Hasher, Sha2Sha256};
use crate::streams::{Gzip, CHUNK};
use crate::tar_format::{
    encode_header, encode_pax_record, padding, split_ustar_name, BLOCK, MAX_ENTRY_BYTES, TYPE_FILE, TYPE_LINK,
    TYPE_PAX,
};

/// A regular file: its size is declared up front and checked against the bytes written for it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ArchiveFile {
    pub path: String,
    pub executable: bool,
    pub size: u64,
}

/// A link, allowed only in a tree.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ArchiveLink {
    pub path: String,
    /// Relative text, resolved from the link's directory.
    pub target: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ArchiveInput {
    File(ArchiveFile),
    Link(ArchiveLink),
}

impl ArchiveInput {
    pub fn path(&self) -> &str {
        match self {
            Self::File(file) => &file.path,
            Self::Link(link) => &link.path,
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct PackOptions {
    pub files: Vec<ArchiveInput>,
    /// The application's `telo-archive.json`; required unless `links` is set, which packs a plain tree.
    pub index: Option<ArchiveIndex>,
    pub links: bool,
    /// The profile's own when left out.
    pub bounds: Option<ArchiveBounds>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PackResult {
    /// `sha256:<hex>` of the content listing.
    pub digest: String,
    /// Entries in the listing, the index included.
    pub entries: u64,
    pub unpacked_bytes: u64,
    pub compressed_bytes: u64,
}

/// What a step of the builder came to.
#[derive(Debug, PartialEq, Eq)]
pub enum PackStep<'a> {
    /// An entry was written; step again.
    Entry,
    /// [`write`](ArchiveBuilder::write) this file's bytes, all of them, then step again.
    File(&'a ArchiveFile),
    /// The archive is whole.
    Done(PackResult),
}

enum State {
    Index(Vec<u8>),
    Next,
    Content { written: u64 },
    Done,
}

/// Packs a tree into a gzipped tar and the digest of its listing. Each call appends the bytes it makes
/// to the caller's buffer, which the caller drains whenever it likes: a step makes one entry's
/// headers, a write what the chunk compresses to. It holds the entries' metadata, whatever the sizes.
///
/// A refusal is final: every later call answers it again.
pub struct ArchiveBuilder<H = Sha2Sha256> {
    inputs: Vec<ArchiveInput>,
    next: usize,
    bounds: ArchiveBounds,
    gzip: Gzip,
    listing: ListingDigest<H>,
    hasher: H,
    state: State,
    entries: u64,
    unpacked: u64,
    compressed: u64,
    failure: Option<ArchiveError>,
}

impl<H: Sha256Hasher> ArchiveBuilder<H> {
    /// Validates everything a reader would, before a byte is made.
    pub fn new(options: PackOptions) -> Result<Self, ArchiveError> {
        let PackOptions { mut files, index, links, bounds } = options;
        let bounds = bounds_for(links, bounds);
        if !links && index.is_none() {
            return Err(malformed(
                "index-missing",
                "An application archive needs its index; set `links` to pack a plain tree.",
            ));
        }
        if links && index.is_some() {
            return Err(malformed("index-unexpected", "A tree packed with `links` has no index."));
        }
        files.sort_by(|a, b| a.path().cmp(b.path()));
        let mut registry = PathRegistry::<H>::new(&bounds);
        let index = match index {
            None => None,
            Some(mut index) => {
                index.modules.sort_by(|a, b| a.path.cmp(&b.path));
                validate_archive_index(&index)?;
                registry.add(INDEX_PATH)?;
                Some(index)
            }
        };
        let entries = files.len() as u64 + u64::from(index.is_some());
        if entries > bounds.max_entries {
            let bound = bounds.max_entries;
            return Err(too_large(
                "too-many-entries",
                format!("The archive holds {entries} entries; the bound is {bound}."),
            ));
        }

        let mut unpacked = 0u64;
        let mut link_targets = LinkTargets::new(&bounds);
        let mut previous = None;
        for input in &files {
            let path = input.path();
            assert_path(path)?;
            if previous == Some(path) || (index.is_some() && path == INDEX_PATH) {
                return Err(malformed("path-duplicate", format!("The path {} appears twice.", quoted(path))));
            }
            previous = Some(path);
            registry.add(path)?;
            if !links && !below_app_root(path) {
                return Err(malformed(
                    "path-outside-app",
                    format!("The path {} is not below {APP_ROOT}/.", quoted(path)),
                ));
            }
            let bytes = match input {
                ArchiveInput::File(file) if file.size > MAX_ENTRY_BYTES => {
                    let path = quoted(path);
                    return Err(malformed("size-invalid", format!("The size of {path} is not a valid file size.")));
                }
                ArchiveInput::File(file) => file.size,
                ArchiveInput::Link(link) => {
                    check_link(link, links)?;
                    link_targets.add(path, &link.target)?;
                    link.target.len() as u64
                }
            };
            unpacked += bytes;
        }
        let index_bytes = index.as_ref().map(serialize_archive_index);
        if let Some(bytes) = &index_bytes {
            assert_index_size(bytes.len() as u64, INDEX_PATH)?;
            unpacked += bytes.len() as u64;
        }
        if unpacked > bounds.max_unpacked_bytes {
            let bound = bounds.max_unpacked_bytes;
            return Err(too_large(
                "too-much-content",
                format!("The archive holds {unpacked} bytes of content; the bound is {bound}."),
            ));
        }
        link_targets.check_confinement::<H>()?;
        if let Some(index) = &index {
            let present: HashSet<&str> = files.iter().map(ArchiveInput::path).collect();
            if let Some(module) = index.modules.iter().find(|module| !present.contains(module.path.as_str())) {
                let path = quoted(&module.path);
                return Err(malformed(
                    "index-invalid",
                    format!("{INDEX_PATH}: the module {path} is not a file of the archive."),
                ));
            }
        }
        Ok(Self {
            inputs: files,
            next: 0,
            bounds,
            gzip: Gzip::new(),
            listing: ListingDigest::new(),
            hasher: H::new(),
            state: index_bytes.map_or(State::Next, State::Index),
            entries,
            unpacked,
            compressed: 0,
            failure: None,
        })
    }

    /// Makes the next entry, appending to `out`.
    pub fn step(&mut self, out: &mut Vec<u8>) -> Result<PackStep<'_>, ArchiveError> {
        match self.guarded(out, Self::advance)? {
            Made::Entry => Ok(PackStep::Entry),
            Made::File(at) => match &self.inputs[at] {
                ArchiveInput::File(file) => Ok(PackStep::File(file)),
                ArchiveInput::Link(_) => Ok(PackStep::Entry),
            },
            Made::Whole(digest) => Ok(PackStep::Done(PackResult {
                digest,
                entries: self.entries,
                unpacked_bytes: self.unpacked,
                compressed_bytes: self.compressed,
            })),
        }
    }

    /// Bytes of the file the last step named, appending what they compress to.
    pub fn write(&mut self, chunk: &[u8], out: &mut Vec<u8>) -> Result<(), ArchiveError> {
        self.guarded(out, |builder, out| builder.content(chunk, out))
    }

    fn guarded<T>(
        &mut self,
        out: &mut Vec<u8>,
        made: impl FnOnce(&mut Self, &mut Vec<u8>) -> Result<T, ArchiveError>,
    ) -> Result<T, ArchiveError> {
        if let Some(failure) = &self.failure {
            return Err(failure.clone());
        }
        let before = out.len();
        let mut result = made(self, out);
        self.compressed += (out.len() - before) as u64;
        if result.is_ok() && self.compressed > self.bounds.max_compressed_bytes {
            let bound = self.bounds.max_compressed_bytes;
            result = Err(too_large(
                "compressed-too-large",
                format!("The compressed archive exceeds {bound} bytes."),
            ));
        }
        if let Err(error) = &result {
            self.failure = Some(error.clone());
        }
        result
    }

    fn advance(&mut self, out: &mut Vec<u8>) -> Result<Made, ArchiveError> {
        match std::mem::replace(&mut self.state, State::Next) {
            State::Index(bytes) => {
                let size = bytes.len() as u64;
                self.listing.hold(INDEX_PATH, ListingMode::Plain, size, &sha256::<H>(&bytes));
                entry_headers(&mut self.gzip, INDEX_PATH, TYPE_FILE, size, false, "", out);
                self.gzip.write(&bytes, out);
                pad(&mut self.gzip, size, out);
                return Ok(Made::Entry);
            }
            State::Content { written } => self.file_written(written, out)?,
            State::Next => {}
            State::Done => {
                self.state = State::Done;
                return Err(malformed("archive-finished", "The archive is already whole."));
            }
        }
        let at = self.next;
        match self.inputs.get(at) {
            None => {
                self.gzip.write(&[0; 2 * BLOCK], out);
                self.gzip.finish(out);
                self.state = State::Done;
                let listing = std::mem::replace(&mut self.listing, ListingDigest::new());
                Ok(Made::Whole(listing.finish()))
            }
            Some(ArchiveInput::Link(ArchiveLink { path, target })) => {
                let digest = sha256::<H>(target.as_bytes());
                self.listing.add(path, ListingMode::Link, target.len() as u64, &digest);
                entry_headers(&mut self.gzip, path, TYPE_LINK, 0, false, target, out);
                self.next += 1;
                Ok(Made::Entry)
            }
            Some(ArchiveInput::File(ArchiveFile { path, executable, size })) => {
                entry_headers(&mut self.gzip, path, TYPE_FILE, *size, *executable, "", out);
                self.hasher = H::new();
                self.state = State::Content { written: 0 };
                Ok(Made::File(at))
            }
        }
    }

    fn content(&mut self, chunk: &[u8], out: &mut Vec<u8>) -> Result<(), ArchiveError> {
        let (State::Content { written }, Some(ArchiveInput::File(file))) =
            (&mut self.state, self.inputs.get(self.next))
        else {
            return Err(malformed("source-size-mismatch", "Bytes were written where no file is open."));
        };
        *written += chunk.len() as u64;
        if *written > file.size {
            let (path, size) = (quoted(&file.path), file.size);
            return Err(malformed(
                "source-size-mismatch",
                format!("{path} holds more than its declared {size} bytes."),
            ));
        }
        self.hasher.update(chunk);
        self.gzip.write(chunk, out);
        Ok(())
    }

    fn file_written(&mut self, written: u64, out: &mut Vec<u8>) -> Result<(), ArchiveError> {
        let Some(ArchiveInput::File(file)) = self.inputs.get(self.next) else { return Ok(()) };
        if written != file.size {
            let (path, size) = (quoted(&file.path), file.size);
            return Err(malformed(
                "source-size-mismatch",
                format!("{path} holds {written} bytes, not its declared {size}."),
            ));
        }
        pad(&mut self.gzip, file.size, out);
        let sha256 = std::mem::replace(&mut self.hasher, H::new()).finish();
        self.listing.add(&file.path, ListingMode::of(file.executable), file.size, &sha256);
        self.next += 1;
        Ok(())
    }
}

enum Made {
    Entry,
    /// The input at this place is a file, its headers made.
    File(usize),
    Whole(String),
}

fn check_link(link: &ArchiveLink, links: bool) -> Result<(), ArchiveError> {
    let path = quoted(&link.path);
    if !links {
        return Err(malformed(
            "link-not-allowed",
            format!("The path {path} is a link; an application archive holds regular files only."),
        ));
    }
    match link_target_violation(&link.target) {
        None => Ok(()),
        Some(violation) => Err(malformed(
            violation,
            format!("The link {path} has a target that is refused ({violation})."),
        )),
    }
}

/// One tar entry's leading blocks: a pax header when ustar cannot hold the path or link, then the header.
fn entry_headers(
    gzip: &mut Gzip,
    path: &str,
    kind: u8,
    size: u64,
    executable: bool,
    target: &str,
    out: &mut Vec<u8>,
) {
    let split = split_ustar_name(path.as_bytes());
    let long_target = target.len() > 100;
    if split.is_none() || long_target {
        let mut records = Vec::new();
        if split.is_none() {
            encode_pax_record(&mut records, "path", path.as_bytes());
        }
        if long_target {
            encode_pax_record(&mut records, "linkpath", target.as_bytes());
        }
        let size = records.len() as u64;
        gzip.write(&encode_header((b"", b"PaxHeader"), TYPE_PAX, size, false, b""), out);
        gzip.write(&records, out);
        pad(gzip, size, out);
    }
    let target: &[u8] = if long_target { b"" } else { target.as_bytes() };
    gzip.write(&encode_header(split.unwrap_or((b"", b"pax")), kind, size, executable, target), out);
}

fn pad(gzip: &mut Gzip, size: u64, out: &mut Vec<u8>) {
    gzip.write(&[0; BLOCK][..padding(size)], out);
}

/// Packs a tree into `out`, reading each file from what `open` answers for it.
pub fn pack_archive<H: Sha256Hasher, R: Read>(
    options: PackOptions,
    mut open: impl FnMut(&ArchiveFile) -> io::Result<R>,
    out: &mut impl Write,
) -> Result<PackResult, TransferError> {
    let mut builder = ArchiveBuilder::<H>::new(options)?;
    let mut made = Vec::new();
    let mut buffer = vec![0; CHUNK];
    loop {
        let mut source = match builder.step(&mut made)? {
            PackStep::Entry => None,
            PackStep::File(file) => Some(open(file)?),
            PackStep::Done(result) => {
                out.write_all(&made)?;
                return Ok(result);
            }
        };
        out.write_all(&made)?;
        made.clear();
        while let Some(reader) = &mut source {
            let read = match reader.read(&mut buffer) {
                Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
                read => read?,
            };
            if read == 0 {
                break;
            }
            builder.write(&buffer[..read], &mut made)?;
            out.write_all(&made)?;
            made.clear();
        }
    }
}
