//! What a `FakeAgent` copies: a volume as a tree in memory, written into chunks and read out of them by the
//! format's own machines, with the manifest digest an agent's walk of the same tree gives.

use std::collections::{BTreeMap, BTreeSet};

use crate::bounds::VOLUME_COPY_BLOCK_BYTES;
use crate::{ChunkEvent, ChunkReader, ChunkWriter, CopyEnd, CopyEntry, EntryBody, ManifestDigest, ManifestKind, Mtime};

/// The bytes one range entry carries, as an agent writes them.
const RANGE_BYTES: u64 = 16 * VOLUME_COPY_BLOCK_BYTES;
const DIRECTORY_MODE: u32 = 0o755;
const FILE_MODE: u32 = 0o644;
/// Every time a fake tree has: what a manifest reads is whole seconds.
const MTIME: Mtime = Mtime { seconds: 1_700_000_000, nanos: 0 };

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FakeEntry {
    Directory { mode: u32, mtime: Mtime },
    File { mode: u32, mtime: Mtime, bytes: Vec<u8> },
    Symlink { target: Vec<u8>, mtime: Mtime },
}

/// A volume's files, by their paths below it.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct FakeTree {
    pub entries: BTreeMap<Vec<u8>, FakeEntry>,
}

impl FakeTree {
    /// Writes a file, and the directories above it that are not there.
    pub fn write(&mut self, path: &str, bytes: &[u8]) {
        let mut above = Vec::new();
        for segment in path.split('/').take(path.split('/').count() - 1) {
            if !above.is_empty() {
                above.push(b'/');
            }
            above.extend_from_slice(segment.as_bytes());
            self.entries.entry(above.clone()).or_insert(FakeEntry::Directory { mode: DIRECTORY_MODE, mtime: MTIME });
        }
        let file = FakeEntry::File { mode: FILE_MODE, mtime: MTIME, bytes: bytes.to_vec() };
        self.entries.insert(path.as_bytes().to_vec(), file);
    }

    pub fn read(&self, path: &str) -> Option<&[u8]> {
        match self.entries.get(path.as_bytes()) {
            Some(FakeEntry::File { bytes, .. }) => Some(bytes),
            _ => None,
        }
    }

    /// Bytes of its regular files.
    pub fn bytes(&self) -> u64 {
        let size = |entry: &FakeEntry| match entry {
            FakeEntry::File { bytes, .. } => bytes.len() as u64,
            _ => 0,
        };
        self.entries.values().map(size).sum()
    }

    /// What an agent's walk of the same tree says it is.
    pub fn manifest(&self) -> String {
        let mut manifest = ManifestDigest::default();
        for (path, entry) in &self.entries {
            let (kind, mode, mtime) = match entry {
                FakeEntry::Directory { mode, mtime } => (ManifestKind::Directory, *mode, mtime),
                FakeEntry::File { mode, mtime, bytes } => {
                    (ManifestKind::File { size: bytes.len() as u64 }, *mode, mtime)
                }
                FakeEntry::Symlink { target, mtime } => (ManifestKind::Symlink { target }, 0o777, mtime),
            };
            // Its paths are in order and each once.
            let added = manifest.add(path, kind, mode, mtime.seconds);
            debug_assert!(added.is_ok());
        }
        manifest.finish()
    }

    /// Round `round` as chunks: every entry the tree holds, the removal of each path of `gone` it does not, and the
    /// end.
    pub fn chunks(&self, gone: &BTreeSet<Vec<u8>>, round: u64) -> Result<Vec<Vec<u8>>, &'static str> {
        let mut written = Written { chunks: Vec::new(), writer: ChunkWriter::new(), out: Vec::new() };
        let removed = gone.iter().filter(|path| !self.entries.contains_key(*path)).map(|path| (path, None));
        let mut all: Vec<(&Vec<u8>, Option<&FakeEntry>)> =
            self.entries.iter().map(|(path, entry)| (path, Some(entry))).chain(removed).collect();
        all.sort_by(|one, other| one.0.cmp(other.0));
        let (mut entries, mut files, mut bytes) = (0, 0, 0);
        for (path, entry) in all {
            let mut put = |body: EntryBody, data: &[u8]| {
                entries += 1;
                written.entry(&CopyEntry { path: path.clone(), body }, data)
            };
            match entry {
                None => put(EntryBody::Removed, &[])?,
                Some(FakeEntry::Directory { mode, mtime }) => {
                    put(EntryBody::Directory { mode: *mode, mtime: *mtime }, &[])?
                }
                Some(FakeEntry::Symlink { target, mtime }) => {
                    put(EntryBody::Symlink { target: target.clone(), mtime: *mtime }, &[])?
                }
                Some(FakeEntry::File { mode, mtime, bytes: content }) => {
                    files += 1;
                    let size = content.len() as u64;
                    let mut offset = 0;
                    loop {
                        let length = (size - offset).min(RANGE_BYTES);
                        let range = &content[offset as usize..(offset + length) as usize];
                        put(EntryBody::File { mode: *mode, mtime: *mtime, offset, length, size }, range)?;
                        bytes += length;
                        offset += length;
                        if offset >= size {
                            break;
                        }
                    }
                }
            }
        }
        let end = CopyEnd { round, entries, files, bytes, skipped: 0, manifest: self.manifest() };
        if written.writer.end(&end, &mut written.out).is_err() {
            written.cut()?;
            written.writer.end(&end, &mut written.out)?;
        }
        written.cut()?;
        Ok(written.chunks)
    }

    /// Applies one chunk of a round; its end, where it holds it.
    pub fn apply(&mut self, chunk: &[u8]) -> Result<Option<CopyEnd>, String> {
        let mut reader = ChunkReader::new();
        let mut input = chunk;
        let (mut end, mut file): (Option<CopyEnd>, Option<(Vec<u8>, u64)>) = (None, None);
        loop {
            let event =
                reader.next_event(&mut input).map_err(|error| format!("{} ({})", error.message, error.reason))?;
            match event {
                ChunkEvent::NeedInput if input.is_empty() => break,
                ChunkEvent::NeedInput => {}
                ChunkEvent::Entry(entry) => {
                    let path = entry.path;
                    match entry.body {
                        EntryBody::Removed => {
                            let below =
                                |other: &Vec<u8>| other.starts_with(&path) && other.get(path.len()) == Some(&b'/');
                            self.entries.retain(|other, _| *other != path && !below(other));
                        }
                        EntryBody::Directory { mode, mtime } => {
                            self.entries.insert(path, FakeEntry::Directory { mode, mtime });
                        }
                        EntryBody::Symlink { target, mtime } => {
                            self.entries.insert(path, FakeEntry::Symlink { target, mtime });
                        }
                        EntryBody::File { mode, mtime, offset, size, .. } => {
                            let mut bytes = match self.entries.remove(&path) {
                                Some(FakeEntry::File { bytes, .. }) => bytes,
                                _ => Vec::new(),
                            };
                            bytes.resize(size as usize, 0);
                            self.entries.insert(path.clone(), FakeEntry::File { mode, mtime, bytes });
                            file = Some((path, offset));
                        }
                    }
                }
                ChunkEvent::Data(data) => {
                    let Some((path, at)) = &mut file else { return Err("data of no file".to_owned()) };
                    if let Some(FakeEntry::File { bytes, .. }) = self.entries.get_mut(path.as_slice()) {
                        let from = *at as usize;
                        let until = (from + data.len()).min(bytes.len());
                        bytes[from..until].copy_from_slice(&data[..until - from]);
                    }
                    *at += data.len() as u64;
                }
                ChunkEvent::EntryEnd => file = None,
                ChunkEvent::End(read) => end = Some(read),
            }
        }
        reader.finish().map_err(|error| format!("{} ({})", error.message, error.reason))?;
        Ok(end)
    }
}

/// Chunks as they are written, one at a time.
struct Written {
    chunks: Vec<Vec<u8>>,
    writer: ChunkWriter,
    out: Vec<u8>,
}

impl Written {
    fn cut(&mut self) -> Result<(), &'static str> {
        std::mem::take(&mut self.writer).finish(&mut self.out)?;
        self.chunks.push(std::mem::take(&mut self.out));
        Ok(())
    }

    fn entry(&mut self, entry: &CopyEntry, data: &[u8]) -> Result<(), &'static str> {
        if self.writer.room(entry).is_none_or(|room| room < data.len() as u64) {
            self.cut()?;
        }
        self.writer.entry(entry, &mut self.out)?;
        if !data.is_empty() {
            self.writer.data(data, &mut self.out)?;
        }
        Ok(())
    }
}
