//! A volume copy's chunks: one gzip member each, holding one whole ustar archive with PAX extended headers, and
//! the manifest a round ends with. Two machines that do no I/O: [`ChunkWriter`] takes entries and gives bytes,
//! [`ChunkReader`] takes bytes and gives entries, holding a hostile chunk to every rule. No Node twin.

use aws_lc_rs::digest::{Context, SHA256};
use telorun_application_archive::{to_hex, ArchiveError, ArchiveErrorCode, Gunzip, Gzip};

use crate::bounds::{
    VOLUME_COPY_BLOCK_BYTES, VOLUME_COPY_CHUNK_BYTES, VOLUME_COPY_CHUNK_UNPACKED_BYTES, VOLUME_COPY_HEADER_BYTES,
};

pub const VOLUME_COPY_MEDIA_TYPE: &str = "application/vnd.telo.volume-copy.v1.tar+gzip";
/// Where the files of the volume are in a chunk, and the one control entry a round ends with.
pub const VOLUME_PREFIX: &[u8] = b"volume/";
pub const END_PATH: &[u8] = b"copy/end";
/// Bytes of one path below the volume.
pub const PATH_BYTES: usize = 4096;
/// Bytes of a segment of one.
pub const SEGMENT_BYTES: usize = 255;
/// Bytes of the end's JSON.
const END_BYTES: u64 = 4096;
/// What is kept of each chunk for the entry that ends a round and the archive's end.
const RESERVE: u64 = 16 * 1024;
/// Input compressed before it is flushed, so that what a chunk holds compressed is known closely.
const FLUSH_EVERY: u64 = 1024 * 1024;
const BLOCK: usize = 512;
/// What no offset or size of a file reaches: what a signed 64-bit file offset holds.
pub const RANGE_LIMIT: u64 = 1 << 63;

fn malformed(reason: &'static str, message: impl Into<String>) -> ArchiveError {
    ArchiveError { code: ArchiveErrorCode::Malformed, reason, message: message.into() }
}

fn too_large(reason: &'static str, message: impl Into<String>) -> ArchiveError {
    ArchiveError { code: ArchiveErrorCode::TooLarge, reason, message: message.into() }
}

/// A modification time, as the file system has it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Mtime {
    pub seconds: i64,
    pub nanos: u32,
}

impl Mtime {
    fn text(self) -> String {
        match (self.seconds < 0, self.nanos) {
            (_, 0) => self.seconds.to_string(),
            // A negative time is the whole seconds before and the fraction after, as PAX reads it.
            (false, nanos) => format!("{}.{nanos:09}", self.seconds),
            (true, nanos) => {
                let (seconds, nanos) = (self.seconds + 1, 1_000_000_000 - nanos);
                let sign = if seconds == 0 { "-" } else { "" };
                format!("{sign}{seconds}.{nanos:09}")
            }
        }
    }

    fn parse(text: &[u8]) -> Option<Self> {
        let text = std::str::from_utf8(text).ok()?;
        let (negative, digits) = match text.strip_prefix('-') {
            Some(rest) => (true, rest),
            None => (false, text),
        };
        let (whole, fraction) = digits.split_once('.').unwrap_or((digits, ""));
        let decimal = |text: &str| !text.is_empty() && text.len() <= 18 && text.bytes().all(|b| b.is_ascii_digit());
        if !decimal(whole) || (!fraction.is_empty() && !fraction.bytes().all(|b| b.is_ascii_digit())) {
            return None;
        }
        let seconds: i64 = whole.parse().ok()?;
        let mut nanos: u32 = 0;
        for (at, digit) in fraction.bytes().take(9).enumerate() {
            nanos += u32::from(digit - b'0') * 10u32.pow(8 - at as u32);
        }
        Some(match (negative, nanos) {
            (false, _) => Self { seconds, nanos },
            (true, 0) => Self { seconds: -seconds, nanos: 0 },
            (true, nanos) => Self { seconds: -seconds - 1, nanos: 1_000_000_000 - nanos },
        })
    }
}

/// One entry of a chunk, below the volume.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CopyEntry {
    pub path: Vec<u8>,
    pub body: EntryBody,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EntryBody {
    Directory {
        mode: u32,
        mtime: Mtime,
    },
    Symlink {
        target: Vec<u8>,
        mtime: Mtime,
    },
    /// `length` bytes of the file at `offset`, a multiple of `VOLUME_COPY_BLOCK_BYTES`; `size` is the file's size
    /// after the round, to which the receiver truncates it. Both are below [`RANGE_LIMIT`].
    File {
        mode: u32,
        mtime: Mtime,
        offset: u64,
        length: u64,
        size: u64,
    },
    /// Whatever is at the path goes, a directory with everything beneath it.
    Removed,
}

/// The last entry of a round.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CopyEnd {
    pub round: u64,
    pub entries: u64,
    pub files: u64,
    pub bytes: u64,
    /// What the walk found and the copy holds nothing of: sockets, devices, links leading out.
    pub skipped: u64,
    /// [`ManifestDigest`] of the volume after the round.
    pub manifest: String,
}

/// Why a path below the volume is none.
pub fn copy_path_violation(path: &[u8]) -> Option<&'static str> {
    if path.is_empty() || path.len() > PATH_BYTES {
        return Some("path-length");
    }
    for segment in path.split(|byte| *byte == b'/') {
        if segment.is_empty() || segment.len() > SEGMENT_BYTES {
            return Some("path-segment");
        }
        if segment == b"." || segment == b".." || segment.contains(&0) {
            return Some("path-segment");
        }
    }
    None
}

/// Why a link's target leads outside the volume, read from where the link is.
pub fn link_target_violation(path: &[u8], target: &[u8]) -> Option<&'static str> {
    if target.is_empty() || target.len() > PATH_BYTES || target.contains(&0) {
        return Some("link-target");
    }
    if target.starts_with(b"/") {
        return Some("link-outside");
    }
    let mut depth = path.split(|byte| *byte == b'/').count() as i64 - 1;
    for segment in target.split(|byte| *byte == b'/') {
        match segment {
            b"" | b"." => {}
            b".." => {
                depth -= 1;
                if depth < 0 {
                    return Some("link-outside");
                }
            }
            _ => depth += 1,
        }
    }
    None
}

// ---- the manifest

/// What a manifest says a path is.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ManifestKind<'a> {
    Directory,
    File { size: u64 },
    Symlink { target: &'a [u8] },
}

/// The digest of a volume's tree: one line per path, sorted by its bytes — its type, permission bits, size, mtime in
/// whole seconds, its path in hex and, for a link, the SHA-256 of its target — the volume's own directory left out.
pub struct ManifestDigest {
    hasher: Context,
    last: Option<Vec<u8>>,
    paths: u64,
}

impl Default for ManifestDigest {
    fn default() -> Self {
        Self { hasher: Context::new(&SHA256), last: None, paths: 0 }
    }
}

impl ManifestDigest {
    /// Adds one path; refused out of order or twice.
    pub fn add(&mut self, path: &[u8], kind: ManifestKind<'_>, mode: u32, mtime: i64) -> Result<(), &'static str> {
        if self.last.as_deref().is_some_and(|last| last >= path) {
            return Err("manifest-order");
        }
        let (letter, size, target) = match kind {
            ManifestKind::Directory => ('d', 0, "-".to_owned()),
            ManifestKind::File { size } => ('f', size, "-".to_owned()),
            ManifestKind::Symlink { target } => {
                let mut hasher = Context::new(&SHA256);
                hasher.update(target);
                ('l', target.len() as u64, to_hex(hasher.finish().as_ref()))
            }
        };
        let mode = if letter == 'l' { 0o777 } else { mode & 0o7777 };
        let line = format!("{letter} {mode:04o} {size} {mtime} {} {target}\n", to_hex(path));
        self.hasher.update(line.as_bytes());
        self.last = Some(path.to_vec());
        self.paths += 1;
        Ok(())
    }

    pub fn paths(&self) -> u64 {
        self.paths
    }

    /// `sha256:` and 64 lowercase hex digits.
    pub fn finish(self) -> String {
        format!("sha256:{}", to_hex(self.hasher.finish().as_ref()))
    }
}

/// The SHA-256 of one block of a file, which both sides keep of what they hold.
pub fn block_digest(block: &[u8]) -> [u8; 32] {
    let mut hasher = Context::new(&SHA256);
    hasher.update(block);
    let mut digest = [0; 32];
    digest.copy_from_slice(hasher.finish().as_ref());
    digest
}

// ---- writing

fn octal(field: &mut [u8], value: u64) {
    let digits = field.len() - 1;
    let text = format!("{value:0digits$o}");
    let text = &text.as_bytes()[text.len().saturating_sub(digits)..];
    field[..digits].copy_from_slice(text);
    field[digits] = 0;
}

fn record(records: &mut Vec<u8>, key: &str, value: &[u8]) {
    let rest = key.len() + value.len() + 3;
    let mut length = rest + rest.to_string().len();
    if length.to_string().len() != rest.to_string().len() {
        length = rest + length.to_string().len();
    }
    records.extend_from_slice(length.to_string().as_bytes());
    records.push(b' ');
    records.extend_from_slice(key.as_bytes());
    records.push(b'=');
    records.extend_from_slice(value);
    records.push(b'\n');
}

fn header(name: &[u8], mode: u32, size: u64, mtime: i64, typeflag: u8, link: &[u8]) -> [u8; BLOCK] {
    let mut block = [0u8; BLOCK];
    let name = &name[..name.len().min(100)];
    block[..name.len()].copy_from_slice(name);
    octal(&mut block[100..108], u64::from(mode & 0o7777));
    octal(&mut block[108..116], 0);
    octal(&mut block[116..124], 0);
    octal(&mut block[124..136], size);
    octal(&mut block[136..148], u64::try_from(mtime).unwrap_or(0));
    block[156] = typeflag;
    let link = &link[..link.len().min(100)];
    block[157..157 + link.len()].copy_from_slice(link);
    block[257..263].copy_from_slice(b"ustar\0");
    block[263..265].copy_from_slice(b"00");
    block[148..156].copy_from_slice(b"        ");
    let sum: u64 = block.iter().map(|byte| u64::from(*byte)).sum();
    octal(&mut block[148..155], sum);
    block[155] = b' ';
    block
}

fn padding(length: u64) -> u64 {
    (BLOCK as u64 - length % BLOCK as u64) % BLOCK as u64
}

/// What an entry's headers are, as one run of bytes, and the length of the data that follows them.
fn entry_headers(full: &[u8], entry: &EntryBody) -> Vec<u8> {
    let mut records = Vec::new();
    if std::str::from_utf8(full).is_err() {
        record(&mut records, "hdrcharset", b"BINARY");
    }
    record(&mut records, "path", full);
    let (mode, size, mtime, typeflag, link): (u32, u64, Mtime, u8, &[u8]) = match entry {
        EntryBody::Directory { mode, mtime } => (*mode, 0, *mtime, b'5', b""),
        EntryBody::Symlink { target, mtime } => {
            record(&mut records, "linkpath", target);
            (0o777, 0, *mtime, b'2', target)
        }
        EntryBody::File { mode, mtime, offset, length, size } => {
            record(&mut records, "TELO.offset", offset.to_string().as_bytes());
            record(&mut records, "TELO.size", size.to_string().as_bytes());
            (*mode, *length, *mtime, b'0', b"")
        }
        EntryBody::Removed => {
            record(&mut records, "TELO.removed", b"1");
            (0, 0, Mtime::default(), b'0', b"")
        }
    };
    record(&mut records, "mtime", mtime.text().as_bytes());
    let mut bytes = Vec::with_capacity(3 * BLOCK + records.len());
    bytes.extend_from_slice(&header(b"PaxHeader", 0o644, records.len() as u64, 0, b'x', b""));
    let length = records.len() as u64;
    bytes.extend_from_slice(&records);
    bytes.resize(bytes.len() + padding(length) as usize, 0);
    bytes.extend_from_slice(&header(full, mode, size, mtime.seconds, typeflag, link));
    bytes
}

fn full_path(path: &[u8]) -> Vec<u8> {
    [VOLUME_PREFIX, path].concat()
}

/// Makes one chunk, cut where either bound would be passed: [`room`](Self::room) says what an entry may hold.
pub struct ChunkWriter {
    gzip: Gzip,
    /// Bytes of the archive written, and of gzip given out.
    unpacked: u64,
    compressed: u64,
    /// Bytes given to gzip since it was flushed last.
    pending: u64,
    /// Data the open entry still takes.
    open: u64,
    open_length: u64,
    last: Option<Vec<u8>>,
    entries: u64,
    ended: bool,
}

impl Default for ChunkWriter {
    fn default() -> Self {
        Self {
            gzip: Gzip::new(),
            unpacked: 0,
            compressed: 0,
            pending: 0,
            open: 0,
            open_length: 0,
            last: None,
            entries: 0,
            ended: false,
        }
    }
}

/// What deflate makes of `n` bytes at most.
fn deflate_bound(n: u64) -> u64 {
    n + (n >> 12) + (n >> 14) + (n >> 25) + 64
}

impl ChunkWriter {
    pub fn new() -> Self {
        Self::default()
    }

    /// Entries begun in this chunk.
    pub fn entries(&self) -> u64 {
        self.entries
    }

    fn put(&mut self, bytes: &[u8], out: &mut Vec<u8>) {
        let before = out.len();
        self.gzip.write(bytes, out);
        self.unpacked += bytes.len() as u64;
        self.pending += bytes.len() as u64;
        if self.pending >= FLUSH_EVERY {
            self.gzip.flush(out);
            self.pending = 0;
        }
        self.compressed += (out.len() - before) as u64;
    }

    /// Bytes of data the entry may hold in this chunk; `None` where not even its header fits, and the chunk is to
    /// be finished first.
    pub fn room(&self, entry: &CopyEntry) -> Option<u64> {
        let headers = entry_headers(&full_path(&entry.path), &entry.body).len() as u64;
        let unpacked = VOLUME_COPY_CHUNK_UNPACKED_BYTES.checked_sub(self.unpacked + RESERVE + headers + 512)?;
        let compressed_used = self.compressed + deflate_bound(self.pending + headers);
        let compressed = VOLUME_COPY_CHUNK_BYTES.checked_sub(compressed_used + RESERVE)?;
        // Data is compressed no worse than its bound, flushed every MiB.
        let data = compressed.saturating_sub(compressed / 512 + (compressed / FLUSH_EVERY + 1) * 16);
        Some(unpacked.min(data) / BLOCK as u64 * BLOCK as u64)
    }

    /// Begins an entry: its data, `length` bytes for a file, follows by [`data`](Self::data).
    pub fn entry(&mut self, entry: &CopyEntry, out: &mut Vec<u8>) -> Result<(), &'static str> {
        if self.open > 0 {
            return Err("entry-unfinished");
        }
        if self.ended {
            return Err("chunk-ended");
        }
        if let Some(reason) = copy_path_violation(&entry.path) {
            return Err(reason);
        }
        if self.last.as_deref().is_some_and(|last| last > entry.path.as_slice()) {
            return Err("entry-order");
        }
        let length = match &entry.body {
            EntryBody::File { offset, length, size, .. } => {
                let beyond = offset.checked_add(*length).is_none_or(|end| end > *size);
                if offset % VOLUME_COPY_BLOCK_BYTES != 0 || beyond || *size >= RANGE_LIMIT {
                    return Err("range");
                }
                *length
            }
            EntryBody::Symlink { target, .. } => {
                if let Some(reason) = link_target_violation(&entry.path, target) {
                    return Err(reason);
                }
                0
            }
            _ => 0,
        };
        match self.room(entry) {
            Some(room) if room >= length => {}
            _ => return Err("chunk-full"),
        }
        let bytes = entry_headers(&full_path(&entry.path), &entry.body);
        self.put(&bytes, out);
        (self.open, self.open_length) = (length, length);
        self.last = Some(entry.path.clone());
        self.entries += 1;
        if length == 0 {
            self.close(out);
        }
        Ok(())
    }

    /// The open entry's data, as much as it said it takes, in as many calls as the caller likes.
    pub fn data(&mut self, bytes: &[u8], out: &mut Vec<u8>) -> Result<(), &'static str> {
        if bytes.len() as u64 > self.open {
            return Err("data-past-entry");
        }
        self.put(bytes, out);
        self.open -= bytes.len() as u64;
        if self.open == 0 {
            self.close(out);
        }
        Ok(())
    }

    fn close(&mut self, out: &mut Vec<u8>) {
        let pad = padding(self.open_length) as usize;
        self.open_length = 0;
        if pad > 0 {
            self.put(&[0; BLOCK][..pad], out);
        }
    }

    /// Ends the round: `copy/end`, a regular file of its own JSON, is the chunk's last entry.
    pub fn end(&mut self, end: &CopyEnd, out: &mut Vec<u8>) -> Result<(), &'static str> {
        if self.open > 0 || self.ended {
            return Err("entry-unfinished");
        }
        let json = serde_json::to_vec(end).map_err(|_| "end")?;
        let mut records = Vec::new();
        record(&mut records, "path", END_PATH);
        let length = json.len() as u64;
        let mut bytes = Vec::new();
        bytes.extend_from_slice(&header(b"PaxHeader", 0o644, records.len() as u64, 0, b'x', b""));
        let records_length = records.len() as u64;
        bytes.extend_from_slice(&records);
        bytes.resize(bytes.len() + padding(records_length) as usize, 0);
        bytes.extend_from_slice(&header(END_PATH, 0o644, length, 0, b'0', b""));
        bytes.extend_from_slice(&json);
        bytes.resize(bytes.len() + padding(length) as usize, 0);
        self.put(&bytes, out);
        self.ended = true;
        self.entries += 1;
        Ok(())
    }

    /// The archive's end and gzip's trailer; answers the chunk's compressed bytes.
    pub fn finish(mut self, out: &mut Vec<u8>) -> Result<u64, &'static str> {
        if self.open > 0 {
            return Err("entry-unfinished");
        }
        let before = out.len();
        self.gzip.write(&[0; 2 * BLOCK], out);
        self.gzip.finish(out);
        self.compressed += (out.len() - before) as u64;
        Ok(self.compressed)
    }
}

// ---- reading

/// What a chunk holds, an event at a time.
#[derive(Debug, PartialEq, Eq)]
pub enum ChunkEvent<'a> {
    /// The next entry; a file's data follows as `Data`, then `EntryEnd`.
    Entry(CopyEntry),
    Data(&'a [u8]),
    EntryEnd,
    /// The round's end, the chunk's last entry.
    End(CopyEnd),
    /// More bytes are wanted; with none left, `finish`.
    NeedInput,
}

enum Phase {
    Header,
    Extended {
        left: u64,
        pad: u64,
    },
    Data {
        left: u64,
        pad: u64,
    },
    EndData {
        left: u64,
        pad: u64,
    },
    /// One zero block was read.
    Closing,
    Closed,
}

#[derive(Default)]
struct Extended {
    path: Option<Vec<u8>>,
    linkpath: Option<Vec<u8>>,
    mtime: Option<Mtime>,
    size: Option<u64>,
    offset: Option<u64>,
    file_size: Option<u64>,
    removed: bool,
}

/// Reads one chunk as its bytes arrive. Every refusal is `archive_malformed` or `archive_too_large` with a reason.
pub struct ChunkReader {
    gunzip: Gunzip,
    /// Inflated bytes not read yet: a header's block, a PAX header, or the end's JSON.
    held: Vec<u8>,
    window: (usize, usize),
    phase: Phase,
    extended: Option<Extended>,
    compressed: u64,
    unpacked: u64,
    last: Option<Vec<u8>>,
    ended: bool,
}

impl Default for ChunkReader {
    fn default() -> Self {
        Self {
            gunzip: Gunzip::new(),
            held: Vec::new(),
            window: (0, 0),
            phase: Phase::Header,
            extended: None,
            compressed: 0,
            unpacked: 0,
            last: None,
            ended: false,
        }
    }
}

fn parse_octal(field: &[u8]) -> Option<u64> {
    let text: Vec<u8> = field.iter().copied().filter(|byte| *byte != 0 && *byte != b' ').collect();
    if text.is_empty() {
        return Some(0);
    }
    if !text.iter().all(|byte| (b'0'..=b'7').contains(byte)) {
        return None;
    }
    u64::from_str_radix(std::str::from_utf8(&text).ok()?, 8).ok()
}

fn number(text: &[u8]) -> Option<u64> {
    let ok = !text.is_empty() && text.len() <= 19 && text.iter().all(u8::is_ascii_digit);
    ok.then(|| std::str::from_utf8(text).ok()?.parse().ok()).flatten()
}

fn parse_records(mut records: &[u8]) -> Result<Extended, ArchiveError> {
    let bad = || malformed("pax-record", "An extended header of the chunk does not read.");
    let mut extended = Extended::default();
    while !records.is_empty() {
        let space = records.iter().position(|byte| *byte == b' ').ok_or_else(bad)?;
        let length = number(&records[..space]).ok_or_else(bad)? as usize;
        if length <= space + 1 || length > records.len() || records[length - 1] != b'\n' {
            return Err(bad());
        }
        let body = &records[space + 1..length - 1];
        records = &records[length..];
        let equals = body.iter().position(|byte| *byte == b'=').ok_or_else(bad)?;
        let (key, value) = (&body[..equals], &body[equals + 1..]);
        match key {
            b"path" => extended.path = Some(value.to_vec()),
            b"linkpath" => extended.linkpath = Some(value.to_vec()),
            b"mtime" => extended.mtime = Some(Mtime::parse(value).ok_or_else(bad)?),
            b"size" => extended.size = Some(number(value).ok_or_else(bad)?),
            b"TELO.offset" => extended.offset = Some(number(value).ok_or_else(bad)?),
            b"TELO.size" => extended.file_size = Some(number(value).ok_or_else(bad)?),
            b"TELO.removed" if value == b"1" => extended.removed = true,
            b"hdrcharset" if value == b"BINARY" || value == b"ISO-IR 10646 2000 UTF-8" => {}
            _ => return Err(malformed("pax-key", "An extended header of the chunk names what a copy has not.")),
        }
    }
    Ok(extended)
}

impl ChunkReader {
    pub fn new() -> Self {
        Self::default()
    }

    /// Inflates what `input` holds into the window; whether anything is there to read.
    fn fill(&mut self, input: &mut &[u8]) -> Result<bool, ArchiveError> {
        if self.window.0 < self.window.1 {
            return Ok(true);
        }
        let before = input.len();
        let range = self.gunzip.read(input)?;
        self.compressed += (before - input.len()) as u64;
        if self.compressed > VOLUME_COPY_CHUNK_BYTES {
            return Err(too_large("chunk-too-large", "The chunk holds more than a chunk may."));
        }
        self.unpacked += range.len() as u64;
        if self.unpacked > VOLUME_COPY_CHUNK_UNPACKED_BYTES {
            return Err(too_large("unpacked-too-large", "The chunk unpacks to more than a chunk may."));
        }
        self.window = (range.start, range.end);
        Ok(!range.is_empty())
    }

    /// Takes up to `want` bytes into `held`; whether they are all there.
    fn gather(&mut self, input: &mut &[u8], want: usize) -> Result<bool, ArchiveError> {
        while self.held.len() < want {
            if !self.fill(input)? {
                return Ok(false);
            }
            let take = (want - self.held.len()).min(self.window.1 - self.window.0);
            let (start, _) = self.window;
            self.held.extend_from_slice(&self.gunzip.inflated(start..start + take));
            self.window.0 += take;
        }
        Ok(true)
    }

    /// Passes over `left` bytes; whether they are passed.
    fn skip(&mut self, input: &mut &[u8], left: &mut u64) -> Result<bool, ArchiveError> {
        while *left > 0 {
            if !self.fill(input)? {
                return Ok(false);
            }
            let take = (*left).min((self.window.1 - self.window.0) as u64) as usize;
            let (start, end) = (self.window.0, self.window.0 + take);
            if self.gunzip.inflated(start..end).iter().any(|byte| *byte != 0) {
                return Err(malformed("padding", "The chunk holds something between its entries."));
            }
            self.window.0 = end;
            *left -= take as u64;
        }
        Ok(true)
    }

    /// The next event of the chunk.
    pub fn next_event<'a>(&'a mut self, input: &mut &[u8]) -> Result<ChunkEvent<'a>, ArchiveError> {
        loop {
            match &mut self.phase {
                Phase::Data { left, pad } if *left > 0 => {
                    let (left, pad) = (*left, *pad);
                    if !self.fill(input)? {
                        return Ok(ChunkEvent::NeedInput);
                    }
                    let take = left.min((self.window.1 - self.window.0) as u64) as usize;
                    self.phase = Phase::Data { left: left - take as u64, pad };
                    let (start, end) = (self.window.0, self.window.0 + take);
                    self.window.0 = end;
                    return Ok(ChunkEvent::Data(self.gunzip.inflated(start..end)));
                }
                Phase::Data { pad, .. } => {
                    let mut left = *pad;
                    if !self.skip(input, &mut left)? {
                        self.phase = Phase::Data { left: 0, pad: left };
                        return Ok(ChunkEvent::NeedInput);
                    }
                    self.phase = Phase::Header;
                    return Ok(ChunkEvent::EntryEnd);
                }
                Phase::Extended { left, pad } => {
                    let (left, pad) = (*left, *pad);
                    if !self.gather(input, (left + pad) as usize)? {
                        return Ok(ChunkEvent::NeedInput);
                    }
                    if self.held[left as usize..].iter().any(|byte| *byte != 0) {
                        return Err(malformed("padding", "The chunk holds something between its entries."));
                    }
                    self.extended = Some(parse_records(&self.held[..left as usize])?);
                    self.held.clear();
                    self.phase = Phase::Header;
                }
                Phase::EndData { left, pad } => {
                    let (left, pad) = (*left, *pad);
                    if !self.gather(input, (left + pad) as usize)? {
                        return Ok(ChunkEvent::NeedInput);
                    }
                    let end: CopyEnd = serde_json::from_slice(&self.held[..left as usize])
                        .map_err(|_| malformed("end", "The end of the round does not read."))?;
                    self.held.clear();
                    if copy_manifest_violation(&end.manifest) {
                        return Err(malformed("end", "The end of the round names no manifest."));
                    }
                    self.ended = true;
                    self.phase = Phase::Header;
                    return Ok(ChunkEvent::End(end));
                }
                Phase::Header | Phase::Closing => {
                    if !self.gather(input, BLOCK)? {
                        return Ok(ChunkEvent::NeedInput);
                    }
                    let block: [u8; BLOCK] = self.held[..].try_into().map_err(|_| malformed("header", "?"))?;
                    self.held.clear();
                    if block.iter().all(|byte| *byte == 0) {
                        self.phase = match self.phase {
                            Phase::Header => Phase::Closing,
                            _ => Phase::Closed,
                        };
                        continue;
                    }
                    if matches!(self.phase, Phase::Closing) {
                        return Err(malformed("archive-end", "The chunk holds something after its end."));
                    }
                    if let Some(event) = self.header(&block)? {
                        return Ok(event);
                    }
                }
                Phase::Closed => {
                    // Nothing but the gzip trailer follows.
                    if self.fill(input)? {
                        return Err(malformed("archive-end", "The chunk holds something after its end."));
                    }
                    return Ok(ChunkEvent::NeedInput);
                }
            }
        }
    }

    fn header(&mut self, block: &[u8; BLOCK]) -> Result<Option<ChunkEvent<'static>>, ArchiveError> {
        let checksum = parse_octal(&block[148..156]).ok_or_else(|| malformed("header", "A header does not read."))?;
        let sum: u64 = block
            .iter()
            .enumerate()
            .map(|(at, byte)| if (148..156).contains(&at) { 32 } else { u64::from(*byte) })
            .sum();
        if checksum != sum || &block[257..263] != b"ustar\0" || &block[263..265] != b"00" {
            return Err(malformed("header", "A header of the chunk does not read."));
        }
        if self.ended {
            return Err(malformed("entry-after-end", "The chunk holds an entry after the round's end."));
        }
        let size = parse_octal(&block[124..136]).ok_or_else(|| malformed("header", "A header does not read."))?;
        let typeflag = block[156];
        if typeflag == b'x' {
            if self.extended.is_some() {
                return Err(malformed("pax-record", "Two extended headers precede one entry."));
            }
            if size > VOLUME_COPY_HEADER_BYTES as u64 {
                return Err(too_large("header-too-large", "An extended header of the chunk is too long."));
            }
            self.phase = Phase::Extended { left: size, pad: padding(size) };
            return Ok(None);
        }
        let extended = self.extended.take().unwrap_or_default();
        let size = extended.size.unwrap_or(size);
        if size > VOLUME_COPY_CHUNK_UNPACKED_BYTES.saturating_sub(self.unpacked) {
            return Err(too_large("unpacked-too-large", "The chunk unpacks to more than a chunk may."));
        }
        let full = match extended.path {
            Some(path) => path,
            None => {
                let field = |range: std::ops::Range<usize>| {
                    let bytes = &block[range];
                    bytes[..bytes.iter().position(|byte| *byte == 0).unwrap_or(bytes.len())].to_vec()
                };
                let (prefix, name) = (field(345..500), field(0..100));
                if prefix.is_empty() {
                    name
                } else {
                    [prefix, b"/".to_vec(), name].concat()
                }
            }
        };
        if full == END_PATH {
            if typeflag != b'0' || size > END_BYTES {
                return Err(malformed("end", "The end of the round does not read."));
            }
            self.phase = Phase::EndData { left: size, pad: padding(size) };
            return Ok(None);
        }
        let Some(path) = full.strip_prefix(VOLUME_PREFIX) else {
            return Err(malformed("path-outside", "An entry of the chunk is outside the volume."));
        };
        if let Some(reason) = copy_path_violation(path) {
            return Err(malformed(reason, "An entry's path of the chunk is no path below the volume."));
        }
        if self.last.as_deref().is_some_and(|last| last > path) {
            return Err(malformed("entry-order", "The chunk's entries are out of order."));
        }
        self.last = Some(path.to_vec());
        let mode = parse_octal(&block[100..108]).ok_or_else(|| malformed("header", "A header does not read."))?;
        let mode = (mode & 0o7777) as u32;
        let mtime = match extended.mtime {
            Some(mtime) => mtime,
            None => {
                let seconds = parse_octal(&block[136..148]).ok_or_else(|| malformed("header", "?"))?;
                Mtime { seconds: i64::try_from(seconds).unwrap_or(i64::MAX), nanos: 0 }
            }
        };
        let bare = |size: u64| -> Result<(), ArchiveError> {
            match size {
                0 => Ok(()),
                _ => Err(malformed("entry-size", "A directory, link or removal of the chunk holds data.")),
            }
        };
        let body = match typeflag {
            b'0' | 0 if extended.removed => {
                bare(size)?;
                EntryBody::Removed
            }
            b'0' | 0 => {
                let offset = extended.offset.unwrap_or(0);
                let file_size = extended.file_size.unwrap_or(offset.saturating_add(size));
                let beyond = offset.checked_add(size).is_none_or(|end| end > file_size);
                if offset % VOLUME_COPY_BLOCK_BYTES != 0 || beyond || file_size >= RANGE_LIMIT {
                    return Err(malformed("range", "A file's range in the chunk is not one."));
                }
                EntryBody::File { mode, mtime, offset, length: size, size: file_size }
            }
            b'5' => {
                bare(size)?;
                EntryBody::Directory { mode, mtime }
            }
            b'2' => {
                bare(size)?;
                let target = match extended.linkpath {
                    Some(target) => target,
                    None => {
                        let field = &block[157..257];
                        field[..field.iter().position(|byte| *byte == 0).unwrap_or(field.len())].to_vec()
                    }
                };
                if let Some(reason) = link_target_violation(path, &target) {
                    return Err(malformed(reason, "A link of the chunk leads outside the volume."));
                }
                EntryBody::Symlink { target, mtime }
            }
            _ => return Err(malformed("entry-type", "An entry of the chunk is of a type a copy has not.")),
        };
        self.phase = Phase::Data { left: size, pad: padding(size) };
        Ok(Some(ChunkEvent::Entry(CopyEntry { path: path.to_vec(), body })))
    }

    /// Once the input is spent: the chunk is whole.
    pub fn finish(self) -> Result<(), ArchiveError> {
        if !matches!(self.phase, Phase::Closed) || !self.gunzip.finished() {
            return Err(malformed("truncated", "The chunk ends before its end."));
        }
        Ok(())
    }
}

fn copy_manifest_violation(manifest: &str) -> bool {
    !manifest
        .strip_prefix("sha256:")
        .is_some_and(|hex| hex.len() == 64 && hex.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')))
}
