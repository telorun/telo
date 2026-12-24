//! Reading a layer's gzipped tar. Mirrors `../../../nodejs/src/bundle/tar.ts`.
//!
//! Read side only: `makeTarGz` frames layers for `telo publish`, and this kernel
//! publishes nothing. A layer's entries decode straight to [`PayloadFile`]s, the
//! step the Node transports run after `readTarGz` (`toPayloadFiles`).

use std::io::Read;

use flate2::read::GzDecoder;
use tar::{Archive, EntryType};

use crate::bundle::files_integrity::PayloadFile;

/// An entry of an upstream archive: what a layer holds, plus what one never does.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ArchiveEntry {
    Payload(PayloadFile),
    /// `target` is the archive path of an earlier entry.
    HardLink { name: String, target: String },
    /// Anything else; `kind` names its tar entry type as the Node reader does.
    Other { name: String, kind: &'static str },
}

impl ArchiveEntry {
    pub fn name(&self) -> &str {
        match self {
            ArchiveEntry::Payload(file) => file.name(),
            ArchiveEntry::HardLink { name, .. } | ArchiveEntry::Other { name, .. } => name,
        }
    }
}

/// The tar entry type of an entry that is neither a file nor a link.
fn other_kind(kind: EntryType) -> &'static str {
    match kind {
        EntryType::Directory => "directory",
        EntryType::Fifo => "fifo",
        EntryType::Char => "character-device",
        EntryType::Block => "block-device",
        EntryType::Continuous => "contiguous-file",
        _ => "unknown",
    }
}

/// Decompress and untar `bytes` into their regular-file and symbolic-link
/// entries; any other entry type is skipped, as the Node reader skips it.
pub fn read_tar_gz(bytes: &[u8]) -> std::io::Result<Vec<PayloadFile>> {
    let entries = read_entries(GzDecoder::new(bytes))?;
    Ok(entries
        .into_iter()
        .filter_map(|entry| match entry {
            ArchiveEntry::Payload(file) => Some(file),
            _ => None,
        })
        .collect())
}

/// Every entry of an archive, skipping none, refusing one that decompresses to
/// more than `max_bytes` — for an archive whose origin is not trusted to be small.
pub fn read_archive_entries(bytes: &[u8], max_bytes: u64) -> std::io::Result<Vec<ArchiveEntry>> {
    let mut tar = Vec::new();
    GzDecoder::new(bytes).take(max_bytes + 1).read_to_end(&mut tar)?;
    if tar.len() as u64 > max_bytes {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            format!("it decompresses to more than the {max_bytes}-byte limit"),
        ));
    }
    read_entries(tar.as_slice())
}

fn read_entries(reader: impl Read) -> std::io::Result<Vec<ArchiveEntry>> {
    let mut archive = Archive::new(reader);
    let mut files = Vec::new();
    for entry in archive.entries()? {
        let mut entry = entry?;
        let kind = entry.header().entry_type();
        let name = utf8(entry.path_bytes().into_owned(), "entry name")?;
        if kind == EntryType::Symlink || kind == EntryType::Link {
            let link = match entry.link_name_bytes() {
                Some(link) => utf8(link.into_owned(), "link target")?,
                None => String::new(),
            };
            files.push(if kind == EntryType::Symlink {
                ArchiveEntry::Payload(PayloadFile::Link { name, link })
            } else {
                ArchiveEntry::HardLink { name, target: link }
            });
            continue;
        }
        if kind.is_pax_global_extensions() {
            continue;
        }
        if kind != EntryType::Regular {
            files.push(ArchiveEntry::Other { name, kind: other_kind(kind) });
            continue;
        }
        let executable = entry.header().mode()? & 0o111 != 0;
        let mut content = Vec::new();
        entry.read_to_end(&mut content)?;
        files.push(ArchiveEntry::Payload(PayloadFile::Regular {
            name,
            content,
            executable,
        }));
    }
    Ok(files)
}

/// A name that is not UTF-8 cannot match the index or a candidate's `path=`,
/// both of which are YAML text, so it is refused rather than mangled.
fn utf8(bytes: Vec<u8>, what: &str) -> std::io::Result<String> {
    String::from_utf8(bytes).map_err(|err| {
        std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            format!("tar {what} is not UTF-8: {err}"),
        )
    })
}
